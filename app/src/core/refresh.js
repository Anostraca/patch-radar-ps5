// SPDX-License-Identifier: GPL-3.0-or-later
// Job planning and the refresh run. Decides which source checks are due, runs them through the
// adapters and writes the results into the cached state. Everything it touches is passed in (HTTP
// client, adapters, store, clock, state accessors), so it runs in QuickJS on the console and in
// Node for tests.
//
// The jobs of one source are a lane: they run in the planned order, and all lanes run at the same
// time. A lane has one job under way until its source has answered, and LANE_WIDTH while the last
// answer was a good one; how many requests really go out at once is the HTTP client's business.
// Only the asking overlaps: every answer is written into the state as it is at that moment, in one
// step, so no answer overwrites another.
//
// A failing source never costs cached data: its old catalog and old per-title results stay, the
// source gets an error text, and the other sources carry on. After a connection failure, or three
// answers in a row that cannot be read (in the order they come), the source is given up: the jobs
// it has not started are dropped for the run, and it is left alone until its interval has passed
// (state.sources[id].gaveUp). An answer over the size limit comes from a host that works, so it
// counts as one that cannot be read, and so does a request the HTTP client could not start (kind
// 'busy'). On the first "slow down" answer (status 429 or 503) the job is asked once more, at the
// slow pace the HTTP client gives the host that answered so; a second one after that gives the
// source up. The run's result names the hosts slowed down and counts the jobs asked again; it
// also says whether the HTTP client fell back to one request at a time (serial) and carries the
// client's counts of what went over the wire (net), when the client has them.
//
// A title entry is {checkedAt, okAt, releases | patches | notes, error?}: checkedAt is the last try
// and decides when the next one is due, okAt the last try that succeeded (0: never), which is the
// age of the results it holds.
//
// An adapter with needsOfficialNewer (patch notes) is only asked about a title for which an
// official source has a patch newer than the installed version in the cache, and only when every
// other source is through with the run.
//
// A cached catalog holds an entry for every title that was installed when it was fetched, [] for
// a title the catalog does not list. A title without an entry was installed later: the catalog is
// then fetched again at once and in full, because "not modified" would say nothing about it.

import {HttpError, hostOf} from './http.js';
import {SourceFormatError} from './formats.js';
import {pruneState} from './store.js';
import {parseVersion, compareParts} from './version.js';

const MINUTE_MS = 60000;
const SAVE_EVERY = 10; // finished jobs between two saves, so an interrupted run resumes close to where it stopped
const MAX_FAILURES_IN_A_ROW = 3;
const LANE_WIDTH = 2; // jobs of one source under way at once
const ERROR_TEXT_MAX = 120;
const LINK_LIKE = /:\/\/|www\./i;
const BACK_OFF = ['status 429', 'status 503']; // adapter error texts that mean "slow down"

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = value => (Array.isArray(value) ? value : []);
const text = value => (typeof value === 'string' && value !== '' ? value : null);
// A stored time: a positive number, else 0 ("never").
const time = value => (typeof value === 'number' && value > 0 ? value : 0);

function own(object, key) {
  if (!isObject(object)) return undefined;
  return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;
}

// Never tried counts as due, and so does a time ahead of the clock (the console clock was set back).
function isDue(last, intervalMinutes, now, force) {
  if (force || last === 0 || last > now) return true;
  return now - last >= intervalMinutes * MINUTE_MS;
}

// True when the cached catalog has no entry for one of these titles (or there is no catalog).
function lacksTitle(catalog, titleIds) {
  for (const titleId of titleIds) {
    if (!Array.isArray(own(catalog, titleId))) return true;
  }
  return false;
}

function applies(adapter, title) {
  if (typeof adapter.appliesTo !== 'function') return true;
  try {
    return adapter.appliesTo(title) !== false;
  } catch {
    return false;
  }
}

// True when the cache holds, from an enabled official source that applies to the title, a patch
// newer than the installed version. An unknown installed version has nothing newer.
function hasNewerOfficial(state, officialSources, title) {
  const installed = parseVersion(title.installedVersion);
  if (installed === null) return false;
  for (const {source, adapter} of officialSources) {
    if (!applies(adapter, title)) continue;
    const cached = adapter.mode === 'catalog'
      ? own(own(own(state, 'catalogs'), source.id), title.titleId)
      : own(own(own(own(state, 'titles'), title.titleId), source.id), 'patches');
    for (const patch of list(cached)) {
      const version = isObject(patch) ? parseVersion(patch.version) : null;
      if (version !== null && compareParts(version, installed) > 0) return true;
    }
  }
  return false;
}

/**
 * The checks to run now, in running order: catalog jobs in source order, then title jobs with the
 * never-checked ones first and the oldest check next (ties by title ID, then source ID). The title
 * jobs of an adapter with needsOfficialNewer come after all others, in that order among
 * themselves, and exist only for a title with a newer official patch in the cache.
 * `titleId` limits the title jobs to one game; catalog jobs are planned either way.
 * Inside its interval a catalog is still due when it lacks an installed title and the source is
 * not failing; a title source that was given up gets no jobs. `force` overrides every wait,
 * nothing else.
 * @returns {Array<{sourceId: string, mode: 'catalog'} | {sourceId: string, mode: 'title', titleId: string}>}
 */
export function planJobs(state, sources, adapters, titles, now, {force = false, titleId = null} = {}) {
  const catalogJobs = [];
  const titleJobs = [];
  const installed = list(titles).filter(title => isObject(title) && typeof title.titleId === 'string');
  const installedIds = installed.map(title => title.titleId);
  const known = []; // enabled sources with their adapter
  for (const source of list(sources)) {
    if (!isObject(source) || !source.enabled || typeof source.id !== 'string') continue;
    const adapter = own(adapters, source.type);
    if (adapter) known.push({source, adapter});
  }
  const officialSources = known.filter(entry => entry.adapter.kind === 'official');
  for (const {source, adapter} of known) {
    const health = own(own(state, 'sources'), source.id);
    const failing = isObject(health) && text(health.error) !== null;
    const gaveUp = isObject(health) && health.gaveUp === true;
    const triedLately = !isDue(time(health && health.lastTry), source.intervalMinutes, now, force);
    if (adapter.mode === 'catalog') {
      // A newly installed game does not wait for the interval; a failing source does.
      const due = !triedLately || (!failing && lacksTitle(own(own(state, 'catalogs'), source.id), installedIds));
      if (due) catalogJobs.push({sourceId: source.id, mode: 'catalog'});
    } else if (adapter.mode === 'title') {
      if (gaveUp && triedLately) continue;
      const late = adapter.needsOfficialNewer === true;
      for (const title of installed) {
        if (titleId !== null && title.titleId !== titleId) continue;
        if (!applies(adapter, title)) continue;
        const entry = own(own(own(state, 'titles'), title.titleId), source.id);
        const checkedAt = time(entry && entry.checkedAt);
        if (!isDue(checkedAt, source.intervalMinutes, now, force)) continue;
        if (late && !hasNewerOfficial(state, officialSources, title)) continue;
        titleJobs.push({sourceId: source.id, mode: 'title', titleId: title.titleId, checkedAt, late});
      }
    }
  }
  titleJobs.sort((a, b) => {
    if (a.late !== b.late) return a.late ? 1 : -1;
    if (a.checkedAt !== b.checkedAt) return a.checkedAt - b.checkedAt;
    if (a.titleId !== b.titleId) return a.titleId < b.titleId ? -1 : 1;
    if (a.sourceId !== b.sourceId) return a.sourceId < b.sourceId ? -1 : 1;
    return 0;
  });
  return catalogJobs.concat(titleJobs.map(job => ({sourceId: job.sourceId, mode: 'title', titleId: job.titleId})));
}

function messageOf(error) {
  return typeof error === 'string' ? error : error && typeof error.message === 'string' ? error.message : '';
}

// What goes into state for a failure: short, one line, never a stack and never a link.
function errorText(error) {
  if (error instanceof HttpError && text(error.kind)) return error.kind;
  const message = messageOf(error);
  const short = message.trim().slice(0, ERROR_TEXT_MAX);
  return short === '' || LINK_LIKE.test(message) ? 'unreadable answer' : short;
}

// The state changes below return a new state object and leave the one given alone.

function withSource(state, sourceId, health) {
  return {...state, sources: {...state.sources, [sourceId]: health}};
}

function sourceOk(state, sourceId, at, etag, error) {
  return withSource(state, sourceId, {lastOk: at, lastTry: at, etag, error, gaveUp: false});
}

function sourceFailed(state, sourceId, at, error, gaveUp) {
  const health = own(state.sources, sourceId);
  return withSource(state, sourceId, {lastOk: time(health && health.lastOk), lastTry: at, etag: text(health && health.etag), error, gaveUp});
}

function withTitleEntry(state, titleId, sourceId, entry) {
  const bySource = own(state.titles, titleId);
  return {...state, titles: {...state.titles, [titleId]: {...(isObject(bySource) ? bySource : {}), [sourceId]: entry}}};
}

// When a stored title entry last succeeded, 0 for never. An entry written before okAt existed
// succeeded at checkedAt, unless it carries an error: then nobody knows.
function okTime(entry) {
  if (!isObject(entry)) return 0;
  return time(entry.okAt) || (entry.error ? 0 : time(entry.checkedAt));
}

// The notes of an adapter result that have the agreed shape, with those three fields only.
function wellFormedNotes(notes) {
  const kept = [];
  for (const note of notes) {
    if (!isObject(note) || typeof note.version !== 'string' || typeof note.text !== 'string') continue;
    if (note.date !== null && typeof note.date !== 'string') continue;
    kept.push({version: note.version, date: note.date, text: note.text});
  }
  return kept;
}

// The entry of a failed check: checked now (so it waits for its interval), old results kept
// together with the time they are from.
function failedTitleEntry(state, titleId, sourceId, at, error) {
  const old = own(own(state.titles, titleId), sourceId);
  const entry = {checkedAt: at, okAt: okTime(old)};
  if (isObject(old) && Array.isArray(old.releases)) entry.releases = old.releases;
  if (isObject(old) && Array.isArray(old.patches)) entry.patches = old.patches;
  if (isObject(old) && Array.isArray(old.notes)) entry.notes = old.notes;
  entry.error = error;
  return entry;
}

function sameJson(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

// The state after a catalog answer; throws when the answer is not one.
function catalogDone(state, source, answer, at, wantedIds) {
  const {result, prev, etag} = answer;
  if (isObject(result) && result.notModified === true) {
    if (prev === null) throw new SourceFormatError('not modified, but the full catalog was asked for');
    return sourceOk(state, source.id, at, etag, null);
  }
  if (!isObject(result) || !isObject(result.byTitle)) throw new SourceFormatError('unexpected adapter result');
  // One entry per installed title, [] when the catalog does not list it; nothing else is kept.
  const byTitle = {};
  for (const titleId of wantedIds) {
    const listed = own(result.byTitle, titleId);
    byTitle[titleId] = Array.isArray(listed) ? listed : [];
  }
  const next = sourceOk(state, source.id, at, text(result.etag), null);
  return {...next, catalogs: {...next.catalogs, [source.id]: byTitle}};
}

// The state after a title answer; throws when the answer is not one.
// keptError: the source already failed for another title in this run and stays marked.
function titleDone(state, source, titleId, result, at, keptError) {
  const entry = {checkedAt: at, okAt: at};
  if (isObject(result) && Array.isArray(result.releases)) entry.releases = result.releases;
  if (isObject(result) && Array.isArray(result.patches)) entry.patches = result.patches;
  if (isObject(result) && Array.isArray(result.notes)) entry.notes = wellFormedNotes(result.notes);
  if (entry.releases === undefined && entry.patches === undefined && entry.notes === undefined) throw new SourceFormatError('unexpected adapter result');
  const health = own(state.sources, source.id);
  return withTitleEntry(sourceOk(state, source.id, at, text(health && health.etag), keptError), titleId, source.id, entry);
}

export function createRefresher({http, adapters, store, now, getTitles, getSources, getState, setState, onProgress}) {
  let current = null; // promise of the run in progress

  // Never rejects: whatever goes wrong outside an adapter ends the run with what was done so far.
  async function run(options) {
    const failedSources = [];
    const slowedHere = []; // hosts this run asked the HTTP client to slow down
    let retried = 0;
    let done = 0;
    let state = null;
    let unsaved = false;
    const save = () => {
      if (store.saveState(state)) unsaved = false;
    };

    try {
      const force = !!(options && options.force);
      const titleId = options && typeof options.titleId === 'string' ? options.titleId : null;
      http.resetRun();

      const titlesById = new Map();
      for (const title of list(getTitles())) {
        if (isObject(title) && typeof title.titleId === 'string' && !titlesById.has(title.titleId)) titlesById.set(title.titleId, title);
      }
      const titles = [...titlesById.values()];
      const wantedIds = new Set(titlesById.keys());
      const sourcesById = new Map();
      const sources = list(getSources());
      for (const source of sources) {
        if (isObject(source) && typeof source.id === 'string' && !sourcesById.has(source.id)) sourcesById.set(source.id, source);
      }

      const before = getState();
      state = pruneState(before, [...wantedIds]);
      if (!sameJson(before, state)) {
        unsaved = true;
        setState(state);
      }

      const jobs = planJobs(state, sources, adapters, titles, now(), {force, titleId});
      let total = jobs.length;
      let stopped = false; // something outside an adapter threw: nothing more is started or recorded
      const givenUp = new Map(); // source given up in this run → the error text it was given up with
      const failuresInARow = new Map();

      // One lane per source, its jobs in the planned order. The lanes of sources that wait for
      // official patches run when all others are through.
      const lanes = new Map();
      for (const job of jobs) {
        let lane = lanes.get(job.sourceId);
        if (lane === undefined) {
          const source = sourcesById.get(job.sourceId);
          // steady: the last answer was a good one. slowed: the host was asked to slow down for.
          lane = {source, adapter: own(adapters, source.type), jobs: [], next: 0, steady: false, slowed: false};
          lanes.set(job.sourceId, lane);
        }
        lane.jobs.push(job);
      }
      const early = [];
      const late = [];
      for (const lane of lanes.values()) (lane.adapter.needsOfficialNewer === true ? late : early).push(lane);

      // The network part of a job. It reads the state as it is when the job starts and changes
      // nothing. An adapter that answers or throws at once lands like any other, one step later,
      // so such answers come in the order the jobs were started.
      const ask = async (lane, job) => {
        let prev = null;
        let etag = null;
        let pending;
        try {
          if (job.mode === 'catalog') {
            const health = own(state.sources, lane.source.id);
            const cached = own(state.catalogs, lane.source.id);
            etag = text(health && health.etag);
            // "Not modified" is only an answer when the cached catalog covers every installed title.
            if (isObject(cached) && etag !== null && !lacksTitle(cached, wantedIds)) prev = {etag};
            pending = lane.adapter.fetchCatalog(lane.source, http, prev, wantedIds);
          } else {
            pending = lane.adapter.fetchTitle(lane.source, http, titlesById.get(job.titleId));
          }
        } catch (error) {
          pending = Promise.reject(error);
        }
        const result = await pending;
        return job.mode === 'catalog' ? {result, prev, etag} : result;
      };

      // Writes the outcome of a job into the current state, in one go, and tells everybody.
      // Returns true when nothing was written because the job is to be asked once more.
      const record = (lane, job, failed, answer, askedSlowed) => {
        const at = now();
        const sourceId = lane.source.id;
        const wasGivenUp = givenUp.has(sourceId);
        let error = answer;
        if (!failed) {
          try {
            if (job.mode === 'catalog') {
              state = catalogDone(state, lane.source, answer, at, wantedIds);
            } else {
              const health = own(state.sources, sourceId);
              const keptError = failedSources.indexOf(sourceId) >= 0 ? text(health && health.error) : null;
              state = titleDone(state, lane.source, job.titleId, answer, at, keptError);
            }
            failuresInARow.set(sourceId, 0);
            lane.steady = true;
          } catch (invalid) {
            failed = true;
            error = invalid;
          }
        }
        if (failed) {
          const backOff = BACK_OFF.indexOf(messageOf(error)) >= 0;
          // The first "slow down" of a source: the job is asked again, and so is a job that was
          // sent before it. The HTTP client has slowed the host that answered so by itself. The
          // host of the source's URL is slowed here too: the same host as a rule, and the one to
          // slow when the answer did not come through the client.
          if (backOff && !askedSlowed && !wasGivenUp && typeof http.slowDown === 'function') {
            if (!lane.slowed) {
              lane.slowed = true;
              const host = hostOf(lane.source.url);
              if (host !== '') {
                http.slowDown(host);
                if (slowedHere.indexOf(host) < 0) slowedHere.push(host);
              }
            }
            retried += 1;
            return true;
          }
          lane.steady = false;
          const message = errorText(error);
          if (failedSources.indexOf(sourceId) < 0) failedSources.push(sourceId);
          // A host that does not answer, or still asks to slow down, is not asked again in this
          // run. An answer that cannot be read (over-size ones too: the host answered) may be
          // about one title only, so that takes a few in a row; a request that could not be
          // started here says nothing about the host at all.
          const noAnswer = error instanceof HttpError && error.hostAnswered !== true && error.kind !== 'busy';
          const failures = noAnswer || backOff ? MAX_FAILURES_IN_A_ROW : (failuresInARow.get(sourceId) || 0) + 1;
          failuresInARow.set(sourceId, failures);
          if (failures >= MAX_FAILURES_IN_A_ROW && !wasGivenUp) {
            givenUp.set(sourceId, message);
            total -= lane.jobs.length - lane.next; // the jobs not started; the ones under way still count
          }
          if (job.mode === 'title') state = withTitleEntry(state, job.titleId, sourceId, failedTitleEntry(state, job.titleId, sourceId, at, message));
          state = sourceFailed(state, sourceId, at, message, givenUp.has(sourceId));
        }
        if (wasGivenUp) {
          // A job that was under way when its source was given up: the source stays given up, for
          // the reason it was given up for.
          state = withSource(state, sourceId, {...own(state.sources, sourceId), error: givenUp.get(sourceId), gaveUp: true});
        }
        done += 1;
        unsaved = true;
        setState(state);
        if (done % SAVE_EVERY === 0) save();
        if (typeof onProgress === 'function') onProgress(done, total);
        return false;
      };

      // Works a set of lanes at once; resolves when none of them has a job under way or left.
      const work = set => new Promise(resolve => {
        let active = 0;
        const launch = (lane, job) => {
          const askedSlowed = lane.slowed;
          active += 1;
          lane.active += 1;
          const landed = (failed, answer) => {
            active -= 1;
            lane.active -= 1;
            if (!stopped) {
              try {
                if (record(lane, job, failed, answer, askedSlowed)) launch(lane, job);
              } catch {
                stopped = true; // the run ends here; what was done is kept
              }
            }
            fill(lane);
            if (active === 0) resolve();
          };
          ask(lane, job).then(answer => landed(false, answer), error => landed(true, error));
        };
        const fill = lane => {
          while (!stopped && !givenUp.has(lane.source.id) && lane.next < lane.jobs.length && lane.active < (lane.steady && !lane.slowed ? LANE_WIDTH : 1)) {
            launch(lane, lane.jobs[lane.next++]);
          }
        };
        for (const lane of set) {
          lane.active = 0;
          fill(lane);
        }
        if (active === 0) resolve();
      });

      await work(early);
      if (!stopped) await work(late);
    } catch {
      // the run ends here; what was done is kept
    }

    try {
      if (state !== null && unsaved) save();
    } catch {
      // saveState does not throw; a store that does must not turn into a rejection
    }
    // The client knows every host it slowed in this run, the ones it slowed by itself included.
    let slowed = slowedHere;
    try {
      if (typeof http.slowedHosts === 'function') slowed = list(http.slowedHosts()).filter(host => typeof host === 'string' && host !== '');
    } catch {
      // the hosts this run asked for will do
    }
    const result = {done, failedSources, slowed, retried, serial: false};
    try {
      if (typeof http.isSerial === 'function') result.serial = http.isSerial() === true;
      const net = typeof http.stats === 'function' ? http.stats() : null;
      if (net !== null && typeof net === 'object') result.net = net;
    } catch {
      // a run does not fail for its statistics
    }
    return result;
  }

  return {
    /**
     * Starts a run, or returns the promise of the one in progress. Resolves with
     * {done, failedSources, slowed, retried, serial, net?}: slowed are the hosts slowed down in the
     * run (names only), retried the number of jobs asked again after a "slow down", serial says the
     * HTTP client fell back to one request at a time, net is the client's stats() when it has
     * them. Never rejects.
     */
    start(options = {}) {
      if (current !== null) return current;
      const promise = run(options).then(result => {
        current = null;
        return result;
      });
      current = promise;
      return promise;
    },

    isRunning() {
      return current !== null;
    },
  };
}
