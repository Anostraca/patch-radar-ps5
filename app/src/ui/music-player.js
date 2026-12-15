// SPDX-License-Identifier: GPL-3.0-or-later
// The menu music's on/off and rotation logic around a Sound-like API ({loop(name, {volume}), stopLoop()}).
// Pure: no framework import, so it runs in QuickJS on the console and in Node for tests. Never throws.
// The framework loops the clip itself (Sound.loop, patched in by setup-toolchain.sh). Sound.loop
// refuses a start for a few seconds when the music was switched on and off quickly (its two music
// streams still play out the loops that were stopped); the player then tries again, once a second,
// at most RETRIES times, with never more than one timer pending.
//
// Rotation: with several tracks, each plays a whole number of its loops (about PLAY_SECONDS), then the
// next one starts; the order goes round all tracks, and the first track of a session is picked at
// random. The switch is one Sound.loop call for the next clip while the current one plays: the
// framework starts it on its other music stream and fades the old loop out (20 ms) and the new one in
// (10 ms). The timer is set for a loop end, and every track ends on a breath and starts softly, so a
// late timer still lands quietly. A refused switch leaves the current track playing (the framework
// keeps it as it was) and is retried like a refused start; if it is still refused, the current track
// plays another round. Switching the music off, or stopping it, clears the timer; on again restarts
// the track that was playing.

const RETRY_MS = 1000;
const RETRIES = 8;
const PLAY_SECONDS = 150;

/**
 * @param {{sound: object | null | undefined, clip?: string, tracks?: Array<{clip: string, seconds: number}>,
 *   volume?: number, playSeconds?: number, random?: () => number,
 *   setTimer?: (run: () => void, ms: number) => unknown, clearTimer?: (id: unknown) => void,
 *   retryMs?: number, retries?: number}} options
 *   sound: the framework's Sound object (may lack loop/stopLoop on an older framework, or be missing);
 *   tracks: the imported *.loop.wav names with their loop length in seconds, in rotation order; clip: a
 *   single clip instead (it loops until stopped); volume: 0..1, the loop's own gain; playSeconds: about
 *   how long a track plays before the next (rounded to whole loops, at least one); random: picks the
 *   first track (default Math.random); setTimer/clearTimer: the timer functions for retries and switches
 *   (default: the global setTimeout/clearTimeout).
 */
export function createMusicPlayer({
  sound, clip, tracks, volume = 0.45, playSeconds = PLAY_SECONDS, random = Math.random,
  setTimer = (run, ms) => globalThis.setTimeout(run, ms), clearTimer = id => globalThis.clearTimeout(id),
  retryMs = RETRY_MS, retries = RETRIES,
}) {
  const list = Array.isArray(tracks) && tracks.length ? tracks : [{clip, seconds: 0}];
  let enabled = true;    // the user's choice (config.json `music`)
  let requested = false; // the app asked for music (after its first screen)
  let playing = false;   // a start succeeded and nothing stopped it since
  let timer = null;      // the one pending retry or switch
  let tries = 0;         // retries scheduled since the last start or switch request
  let current = -1;      // index into list; picked at the first start

  const call = (method, ...args) => {
    try {
      return sound && typeof sound[method] === 'function' ? sound[method](...args) : false;
    } catch {
      return false;
    }
  };
  const hasLoop = () => {
    try {
      return Boolean(sound) && typeof sound.loop === 'function';
    } catch {
      return false;
    }
  };
  const loopTrack = index => call('loop', list[index].clip, {volume}) === true;

  function pickFirst() {
    if (list.length < 2) return 0;
    let value = 0;
    try {
      value = Number(random());
    } catch {
      value = 0;
    }
    const index = Math.floor((Number.isFinite(value) ? value : 0) * list.length);
    return Math.min(list.length - 1, Math.max(0, index));
  }

  function cancel() {
    if (timer === null) return;
    try {
      clearTimer(timer);
    } catch {
      // nothing to undo
    }
    timer = null;
  }

  function schedule(run, ms) {
    try {
      timer = setTimer(run, ms);
    } catch {
      timer = null;
    }
  }

  // After a start or a switch: the next switch at the end of the current track's last loop.
  function scheduleSwitch() {
    const seconds = Number(list[current].seconds);
    if (list.length < 2 || !(seconds > 0)) return;
    const loops = Math.max(1, Math.round(playSeconds / seconds));
    schedule(advance, loops * seconds * 1000);
  }

  function attempt() {
    timer = null;
    if (playing || !enabled || !requested) return;
    playing = loopTrack(current);
    if (playing) {
      scheduleSwitch();
      return;
    }
    // A missing API never changes, and without an audio output Sound.loop stays false: stop trying.
    if (!hasLoop() || tries >= retries) return;
    tries += 1;
    schedule(attempt, retryMs);
  }

  function advance() {
    timer = null;
    if (!playing || !enabled || !requested) return;
    const next = (current + 1) % list.length;
    if (loopTrack(next)) {
      current = next;
      tries = 0;
      scheduleSwitch();
    } else if (tries < retries && hasLoop()) {
      tries += 1;
      schedule(advance, retryMs);
    } else {
      tries = 0;
      scheduleSwitch(); // the current track plays another round, then the switch is tried again
    }
  }

  function begin() {
    if (playing || !enabled || !requested) return playing;
    cancel();
    tries = 0;
    if (current < 0) current = pickFirst();
    attempt();
    return playing;
  }

  function end() {
    cancel();
    if (playing) call('stopLoop');
    playing = false;
  }

  return {
    /** Starts the music unless it plays already or music is off. @returns {boolean} playing now */
    start() {
      requested = true;
      return begin();
    },
    /** Stops the loop (with the framework's short fade), any retry and the rotation; safe to call any number of times. */
    stop() {
      requested = false;
      end();
    },
    /**
     * Records the user's choice. Off stops the music; on starts it again only if the app had asked
     * for music (so loading the config before the first screen starts nothing).
     * @param {boolean} on
     */
    setEnabled(on) {
      enabled = Boolean(on);
      if (enabled) begin();
      else end();
    },
    /** @returns {boolean} whether a loop plays (false while a start retry is pending) */
    isPlaying: () => playing,
  };
}
