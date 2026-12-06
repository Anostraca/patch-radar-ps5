// SPDX-License-Identifier: GPL-3.0-or-later
// The menu music's on/off logic around a Sound-like API ({loop(name, {volume}), stopLoop()}).
// Pure: no framework import, so it runs in QuickJS on the console and in Node for tests. Never throws.
// The framework loops the clip itself (Sound.loop, patched in by setup-toolchain.sh). Sound.loop
// refuses a start for a few seconds when the music was switched on and off quickly (its two music
// streams still play out the loops that were stopped); the player then tries again, once a second,
// at most RETRIES times, with never more than one timer pending.

const RETRY_MS = 1000;
const RETRIES = 8;

/**
 * @param {{sound: object | null | undefined, clip: string, volume?: number,
 *   setTimer?: (run: () => void, ms: number) => unknown, clearTimer?: (id: unknown) => void,
 *   retryMs?: number, retries?: number}} options
 *   sound: the framework's Sound object (may lack loop/stopLoop on an older framework, or be missing);
 *   clip: the imported *.loop.wav name; volume: 0..1, the loop's own gain; setTimer/clearTimer: the
 *   timer functions for retries (default: the global setTimeout/clearTimeout).
 */
export function createMusicPlayer({
  sound, clip, volume = 0.45,
  setTimer = (run, ms) => globalThis.setTimeout(run, ms), clearTimer = id => globalThis.clearTimeout(id),
  retryMs = RETRY_MS, retries = RETRIES,
}) {
  let enabled = true;    // the user's choice (config.json `music`)
  let requested = false; // the app asked for music (after its first screen)
  let playing = false;   // a start succeeded and nothing stopped it since
  let timer = null;      // the one pending retry
  let tries = 0;         // retries scheduled since the last start request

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

  function cancel() {
    if (timer === null) return;
    try {
      clearTimer(timer);
    } catch {
      // nothing to undo
    }
    timer = null;
  }

  function attempt() {
    timer = null;
    if (playing || !enabled || !requested) return;
    playing = call('loop', clip, {volume}) === true;
    // A missing API never changes, and without an audio output Sound.loop stays false: stop trying.
    if (playing || !hasLoop() || tries >= retries) return;
    tries += 1;
    try {
      timer = setTimer(attempt, retryMs);
    } catch {
      timer = null;
    }
  }

  function begin() {
    if (playing || !enabled || !requested) return playing;
    cancel();
    tries = 0;
    attempt();
    return playing;
  }

  function end() {
    cancel();
    if (playing) call('stopLoop');
    playing = false;
  }

  return {
    /** Starts the loop unless it plays already or music is off. @returns {boolean} playing now */
    start() {
      requested = true;
      return begin();
    },
    /** Stops the loop (with the framework's short fade) and any retry; safe to call any number of times. */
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
    /** @returns {boolean} whether the loop plays (false while a retry is pending) */
    isPlaying: () => playing,
  };
}
