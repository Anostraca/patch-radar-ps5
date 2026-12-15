// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {createMusicPlayer} from '../app/src/ui/music-player.js';

function fakeTimers() {
  const pending = new Map();
  let next = 1;
  return {
    pending,
    setTimer(run, ms) {
      const id = next++;
      pending.set(id, {run, ms});
      return id;
    },
    clearTimer(id) {
      pending.delete(id);
    },
    // Runs the one pending timer, as the event loop would.
    fire() {
      assert.ok(pending.size <= 1, 'never more than one pending timer');
      const [[id, {run}]] = pending;
      pending.delete(id);
      run();
    },
  };
}

// The player with fake timers, so no test leaves a real timer behind.
function makePlayer(options) {
  const timers = options.timers ?? fakeTimers();
  return createMusicPlayer({setTimer: timers.setTimer, clearTimer: timers.clearTimer, ...options});
}

function fakeSound({loopResult = true, throws = false} = {}) {
  const calls = [];
  return {
    calls,
    loop(name, options) {
      calls.push(['loop', name, options]);
      if (throws) throw new Error('boom');
      // A list gives one answer per call (the last one repeats).
      return Array.isArray(loopResult) ? loopResult[Math.min(calls.length, loopResult.length) - 1] : loopResult;
    },
    stopLoop() {
      calls.push(['stopLoop']);
      if (throws) throw new Error('boom');
      return true;
    },
  };
}

test('start loops the clip once at the given volume and is idempotent', () => {
  const sound = fakeSound();
  const player = makePlayer({sound, clip: 'menu.loop', volume: 0.45});
  assert.equal(player.start(), true);
  assert.equal(player.start(), true);
  assert.equal(player.isPlaying(), true);
  assert.deepEqual(sound.calls, [['loop', 'menu.loop', {volume: 0.45}]]);
});

test('disabled never starts; enabling later starts only once the app asked for music', () => {
  const sound = fakeSound();
  const player = makePlayer({sound, clip: 'menu.loop'});
  player.setEnabled(false);
  assert.equal(player.start(), false);
  assert.equal(player.isPlaying(), false);
  assert.deepEqual(sound.calls, []);
  player.setEnabled(true);
  assert.equal(player.isPlaying(), true);
  assert.deepEqual(sound.calls, [['loop', 'menu.loop', {volume: 0.45}]]);
});

test('enabling before startMusic (config load) starts nothing', () => {
  const sound = fakeSound();
  const player = makePlayer({sound, clip: 'menu.loop'});
  player.setEnabled(true);
  assert.deepEqual(sound.calls, []);
  assert.equal(player.isPlaying(), false);
});

test('turning music off stops it, and on again resumes it', () => {
  const sound = fakeSound();
  const player = makePlayer({sound, clip: 'menu.loop'});
  player.start();
  player.setEnabled(false);
  player.setEnabled(false);
  assert.equal(player.isPlaying(), false);
  player.setEnabled(true);
  assert.equal(player.isPlaying(), true);
  assert.deepEqual(sound.calls.map(call => call[0]), ['loop', 'stopLoop', 'loop']);
});

test('stop is safe twice and before any start', () => {
  const sound = fakeSound();
  const player = makePlayer({sound, clip: 'menu.loop'});
  player.stop();
  player.start();
  player.stop();
  player.stop();
  assert.equal(player.isPlaying(), false);
  assert.deepEqual(sound.calls.map(call => call[0]), ['loop', 'stopLoop']);
  // After stop, enabling does not restart: the app no longer asks for music.
  player.setEnabled(true);
  assert.equal(player.isPlaying(), false);
});

test('a missing API is a no-op', () => {
  for (const sound of [undefined, null, {}, {play() { return true; }}]) {
    const player = makePlayer({sound, clip: 'menu.loop'});
    assert.equal(player.start(), false);
    player.setEnabled(false);
    player.setEnabled(true);
    player.stop();
    player.stop();
    assert.equal(player.isPlaying(), false);
  }
});

test('a loop that does not start (no audio output) or throws leaves it stopped, never throws', () => {
  const quiet = fakeSound({loopResult: false});
  const player = makePlayer({sound: quiet, clip: 'menu.loop'});
  assert.equal(player.start(), false);
  assert.equal(player.isPlaying(), false);
  player.stop();
  assert.deepEqual(quiet.calls.map(call => call[0]), ['loop']);

  const broken = fakeSound({throws: true});
  const other = makePlayer({sound: broken, clip: 'menu.loop'});
  assert.doesNotThrow(() => { other.start(); other.setEnabled(false); other.stop(); });
  assert.equal(other.isPlaying(), false);
});

test('a refused start is retried about a second later and then plays', () => {
  const timers = fakeTimers();
  const sound = fakeSound({loopResult: [false, false, true]});
  const player = makePlayer({sound, clip: 'menu.loop', timers});
  assert.equal(player.start(), false);
  assert.equal(player.isPlaying(), false);
  assert.equal(timers.pending.size, 1);
  assert.equal([...timers.pending.values()][0].ms, 1000);
  timers.fire();
  assert.equal(player.isPlaying(), false);
  assert.equal(timers.pending.size, 1);
  timers.fire();
  assert.equal(player.isPlaying(), true);
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(sound.calls.map(call => call[0]), ['loop', 'loop', 'loop']);
});

test('on, off, on in quick succession keeps one pending retry at most', () => {
  const timers = fakeTimers();
  const sound = fakeSound({loopResult: [true, false, false, false, true]});
  const player = makePlayer({sound, clip: 'menu.loop', timers});
  player.start();
  player.setEnabled(false);
  player.setEnabled(true);  // refused: a retry waits
  player.setEnabled(true);  // again: the pending retry is replaced, not added
  assert.equal(timers.pending.size, 1);
  timers.fire();
  assert.equal(player.isPlaying(), true);
  assert.equal(timers.pending.size, 0);
});

test('turning music off while a retry is pending cancels it', () => {
  const timers = fakeTimers();
  const sound = fakeSound({loopResult: false});
  const player = makePlayer({sound, clip: 'menu.loop', timers});
  player.start();
  assert.equal(timers.pending.size, 1);
  player.setEnabled(false);
  assert.equal(timers.pending.size, 0);
  assert.equal(player.isPlaying(), false);
  assert.deepEqual(sound.calls.map(call => call[0]), ['loop']);
});

test('stop twice with a retry pending is safe and leaves no timer', () => {
  const timers = fakeTimers();
  const sound = fakeSound({loopResult: false});
  const player = makePlayer({sound, clip: 'menu.loop', timers});
  player.start();
  player.stop();
  player.stop();
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(sound.calls.map(call => call[0]), ['loop']); // never started, so no stopLoop
});

test('gives up after eight retries (no audio output: Sound.loop stays false)', () => {
  const timers = fakeTimers();
  const sound = fakeSound({loopResult: false});
  const player = makePlayer({sound, clip: 'menu.loop', timers});
  player.start();
  let fired = 0;
  while (timers.pending.size) {
    timers.fire();
    fired += 1;
  }
  assert.equal(fired, 8);
  assert.equal(sound.calls.length, 9);
  assert.equal(player.isPlaying(), false);
  // A later request tries again from the start.
  player.setEnabled(false);
  player.setEnabled(true);
  assert.equal(timers.pending.size, 1);
  player.stop();
});

test('a missing API schedules nothing', () => {
  for (const sound of [undefined, null, {}, {play() { return true; }}]) {
    const timers = fakeTimers();
    const player = makePlayer({sound, clip: 'menu.loop', timers});
    player.start();
    player.setEnabled(false);
    player.setEnabled(true);
    assert.equal(timers.pending.size, 0);
    assert.equal(player.isPlaying(), false);
  }
});

test('the default timers are the global ones', () => {
  const sound = fakeSound({loopResult: [false, true]});
  const saved = [globalThis.setTimeout, globalThis.clearTimeout];
  const scheduled = [];
  globalThis.setTimeout = (run, ms) => { scheduled.push({run, ms}); return 7; };
  globalThis.clearTimeout = id => scheduled.push({cleared: id});
  try {
    const player = createMusicPlayer({sound, clip: 'menu.loop'});
    player.start();
    assert.equal(scheduled[0].ms, 1000);
    player.stop();
    assert.deepEqual(scheduled[1], {cleared: 7});
  } finally {
    [globalThis.setTimeout, globalThis.clearTimeout] = saved;
  }
});

// ---- rotation ------------------------------------------------------------------------------------

const TRACKS = [{clip: 'a.loop', seconds: 30}, {clip: 'b.loop', seconds: 60}, {clip: 'c.loop', seconds: 40}];
const loopsOf = sound => sound.calls.filter(call => call[0] === 'loop').map(call => call[1]);
const onlyTimer = timers => [...timers.pending.values()][0];

test('rotation starts on a random track, plays whole loops of it, then goes round all tracks', () => {
  const timers = fakeTimers();
  const sound = fakeSound();
  const player = makePlayer({sound, tracks: TRACKS, volume: 0.3, playSeconds: 150, random: () => 0.5, timers});
  assert.equal(player.start(), true);
  assert.deepEqual(sound.calls, [['loop', 'b.loop', {volume: 0.3}]]);
  // 150 s of a 60 s loop rounds to 3 loops; then 40 s x 4, 30 s x 5.
  assert.equal(onlyTimer(timers).ms, 180000);
  timers.fire();
  assert.equal(onlyTimer(timers).ms, 160000);
  timers.fire();
  assert.equal(onlyTimer(timers).ms, 150000);
  timers.fire();
  assert.deepEqual(loopsOf(sound), ['b.loop', 'c.loop', 'a.loop', 'b.loop']);
  // A switch is a Sound.loop call over the playing loop: never a stopLoop in between.
  assert.ok(sound.calls.every(call => call[0] === 'loop'));
  assert.equal(player.isPlaying(), true);
  assert.equal(timers.pending.size, 1);
  player.stop();
  assert.equal(timers.pending.size, 0);
});

test('the first track follows the injected random, and a broken random falls back to the first', () => {
  const cases = [[() => 0, 'a.loop'], [() => 0.34, 'b.loop'], [() => 0.999, 'c.loop'], [() => 1, 'c.loop'],
    [() => NaN, 'a.loop'], [() => -3, 'a.loop'], [() => { throw new Error('boom'); }, 'a.loop']];
  for (const [random, first] of cases) {
    const sound = fakeSound();
    const player = makePlayer({sound, tracks: TRACKS, random});
    player.start();
    assert.deepEqual(loopsOf(sound), [first], String(random));
    player.stop();
  }
});

test('turning music off clears the switch timer; on again restarts the same track and its timer', () => {
  const timers = fakeTimers();
  const sound = fakeSound();
  const player = makePlayer({sound, tracks: TRACKS, random: () => 0, timers});
  player.start();
  timers.fire(); // a -> b
  assert.equal(timers.pending.size, 1);
  player.setEnabled(false);
  assert.equal(timers.pending.size, 0);
  assert.equal(player.isPlaying(), false);
  player.setEnabled(true);
  assert.equal(player.isPlaying(), true);
  assert.equal(onlyTimer(timers).ms, 180000);
  assert.deepEqual(sound.calls.map(call => call[0] === 'loop' ? call[1] : call[0]),
    ['a.loop', 'b.loop', 'stopLoop', 'b.loop']);
  player.stop();
  player.stop();
  assert.equal(timers.pending.size, 0);
  player.setEnabled(true); // the app no longer asks for music: nothing starts, no timer
  assert.equal(timers.pending.size, 0);
});

test('a refused switch keeps the current track playing and is retried a second later', () => {
  const timers = fakeTimers();
  const sound = fakeSound({loopResult: [true, false, true]});
  const player = makePlayer({sound, tracks: TRACKS, random: () => 0, timers});
  player.start();
  timers.fire(); // the switch to b is refused
  assert.equal(player.isPlaying(), true);
  assert.equal(onlyTimer(timers).ms, 1000);
  timers.fire(); // retried: b plays
  assert.deepEqual(loopsOf(sound), ['a.loop', 'b.loop', 'b.loop']);
  assert.equal(onlyTimer(timers).ms, 180000);
  assert.ok(sound.calls.every(call => call[0] === 'loop'));
  // Off during a pending switch retry clears it as well.
  const other = fakeTimers();
  const refusing = fakeSound({loopResult: [true, false]});
  const second = makePlayer({sound: refusing, tracks: TRACKS, random: () => 0, timers: other});
  second.start();
  other.fire();
  assert.equal(other.pending.size, 1);
  second.setEnabled(false);
  assert.equal(other.pending.size, 0);
});

test('a switch refused through every retry leaves the track playing another round', () => {
  const timers = fakeTimers();
  const sound = fakeSound({loopResult: [true, false]});
  const player = makePlayer({sound, tracks: TRACKS, random: () => 0, timers});
  player.start();
  timers.fire(); // the switch, refused
  for (let retry = 0; retry < 8; retry += 1) {
    assert.equal(onlyTimer(timers).ms, 1000);
    timers.fire();
  }
  assert.equal(player.isPlaying(), true);
  assert.equal(onlyTimer(timers).ms, 150000); // a plays 5 more loops, then the switch is tried again
  assert.equal(loopsOf(sound).length, 10);
  timers.fire();
  assert.equal(onlyTimer(timers).ms, 1000);
  player.stop();
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(sound.calls.at(-1), ['stopLoop']);
});

test('a refused first start is retried, then the rotation timer is set', () => {
  const timers = fakeTimers();
  const sound = fakeSound({loopResult: [false, true]});
  const player = makePlayer({sound, tracks: TRACKS, random: () => 0.9, timers});
  assert.equal(player.start(), false);
  assert.equal(onlyTimer(timers).ms, 1000);
  timers.fire();
  assert.equal(player.isPlaying(), true);
  assert.deepEqual(loopsOf(sound), ['c.loop', 'c.loop']);
  assert.equal(onlyTimer(timers).ms, 160000);
  player.stop();
});

test('one track (or a single clip) loops on with no rotation timer', () => {
  for (const options of [{tracks: [{clip: 'solo.loop', seconds: 30}]}, {tracks: [], clip: 'solo.loop'},
    {clip: 'solo.loop'}]) {
    const timers = fakeTimers();
    const sound = fakeSound();
    const player = makePlayer({sound, timers, random: () => 0.7, ...options});
    assert.equal(player.start(), true);
    assert.equal(timers.pending.size, 0);
    assert.deepEqual(loopsOf(sound), ['solo.loop']);
    player.stop();
  }
});

test('a missing API or throwing timers never throw with rotation', () => {
  for (const sound of [undefined, null, {}]) {
    const timers = fakeTimers();
    const player = makePlayer({sound, tracks: TRACKS, timers});
    assert.equal(player.start(), false);
    assert.equal(timers.pending.size, 0);
    player.stop();
  }
  const sound = fakeSound();
  const player = createMusicPlayer({sound, tracks: TRACKS, random: () => 0,
    setTimer: () => { throw new Error('no timers'); }, clearTimer: () => { throw new Error('no timers'); }});
  assert.doesNotThrow(() => { player.start(); player.setEnabled(false); player.setEnabled(true); player.stop(); });
  assert.deepEqual(sound.calls.map(call => call[0]), ['loop', 'stopLoop', 'loop', 'stopLoop']);
});
