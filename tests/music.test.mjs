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
