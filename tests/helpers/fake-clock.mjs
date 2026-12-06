// SPDX-License-Identifier: GPL-3.0-or-later
// Deterministic clock for tests: fake now/setTimeout/clearTimeout driven by advance().
import {setImmediate as realSetImmediate} from 'node:timers';

// Every pending microtask (and the ones they queue) runs before a real macrotask does.
function flushMicrotasks() {
  return new Promise(resolve => realSetImmediate(resolve));
}

export function createFakeClock(startMs = 0) {
  let time = startMs;
  let nextId = 1;
  const timers = new Map(); // id → {at, fn, args}

  function now() {
    return time;
  }

  function setTimeout(fn, ms, ...args) {
    const id = nextId++;
    timers.set(id, {at: time + (ms > 0 ? ms : 0), fn, args});
    return id;
  }

  function clearTimeout(id) {
    timers.delete(id);
  }

  // Earliest due timer; equal times run in the order they were set (ids ascend, Map keeps order).
  function nextDue(until) {
    let found = null;
    for (const [id, timer] of timers) {
      if (timer.at <= until && (found === null || timer.at < found.timer.at)) found = {id, timer};
    }
    return found;
  }

  /** Moves time forward by ms, running due timers in time order with microtasks flushed between them. */
  async function advance(ms = 0) {
    const until = time + (ms > 0 ? ms : 0);
    await flushMicrotasks();
    for (let due = nextDue(until); due !== null; due = nextDue(until)) {
      timers.delete(due.id);
      time = due.timer.at;
      due.timer.fn(...due.timer.args);
      await flushMicrotasks();
    }
    time = until;
    await flushMicrotasks();
  }

  return {now, setTimeout, clearTimeout, advance};
}
