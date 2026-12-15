// SPDX-License-Identifier: GPL-3.0-or-later
// Job planning and the refresh run. Decides which source checks are due, runs them through the
// adapters and writes the results into the cached state. Everything it touches is passed in (HTTP
// client, adapters, store, clock, state accessors), so it runs in QuickJS on the console and in
// Node for tests.
//
// The jobs of one source are a lane: they run in the planned order, and all lanes run at the same
// time. A lane has one job under way until its source has answered, and while the last answer was a
// good one as many as the HTTP client lets the source's host have under way: the limits of the
// adapter's hostClass (see HOST_CLASSES in http.js) when the host is on that class's list, which
// the host is given for the run, else the ordinary ones. How many requests really go out at once
// is the HTTP client's business.
// Only the asking overlaps: every answer is written into the state as it is at that moment, in one
// step, so no answer overwrites another.
//
// A failing source never costs cached data: its old catalog and old per-title results stay, the
// source gets an error text, and the other sources carry on. After a connection failure, or three
// answers in a row that cannot be read (in the order they come), the source is given up: the jobs
// it has not started are dropped for the run, and it is left alone until its interval has passed
// (state.sources[id].gaveUp). The jobs under way then still land, so after its last good answer a
// source that turns unreadable mid-run is asked up to max(lane width, 3) more times before it is
// given up: 6 on a cdn host, 3 on an ordinary one (7 and 4 with that last good job). An answer
// over the size limit comes from a host that works, so it counts as one that cannot be read, and
// so does a request the HTTP client could not start (kind 'busy'). On the first "slow down" answer
// (status 429 or 503) the job is asked once more, at the slow pace the HTTP client gives the host
// that answered so; a second one after that gives the source up. The run's result names the hosts slowed down and counts the jobs asked again; it
// also says whether the HTTP client fell back to one request at a time (serial) and carries the
// client's counts of what went over the wire (net), when the client has them.
//
// A title entry is {checkedAt, okAt, releases | patches | notes, path?, error?}: checkedAt is the last try
// and decides when the next one is due, okAt the last try that succeeded (0: never), which is the
// age of the results it holds.
//
// An adapter with needsOfficialNewer (patch notes) is only asked about a title for which an
// official source has a patch newer than the installed version in the cache, and only when every
// other source is through with the run. Such a title job is handed the title's official versions
// as the cache holds them when the job starts (hint: {official: [{version, date}]}), for the
// adapter to tell which of the numbers in a post is the title's version, and from when.
//
// An adapter with createCrawl (a site that can only be read listing page by listing page) gets an
// index phase at the head of its lane: one job per listing page, one after the other, as many as
// the crawl says are left (the count is known after the first page of a listing and grows the
// run's total then). The crawl is given every installed title the source applies to, not only
// the ones due: a title that was not due and got a proposal is asked in this run too. What the
// index finds stays in memory for the run; a title job is handed where the title's page may be
// (hint: the path stored with the title, whether that page was the title's before, and what this
// run's index proposes), and the adapter's answer may carry `path` to be stored with the title's
// entry. That path is for the adapter alone. When a title job fails, a path the index only
// proposed is stored when the page could not be read (so the next run asks it again), and not
// when the page itself was the trouble (error.onePage: such a failure is about one page and
// does not count towards giving the source up). An adapter whose createCrawl throws fails the
// source for the run before anything is asked: what is stored stays. The crawl's markers (state.sources[id].seen) are stored when the lane is through
// without the source being given up, and not before: a run that ends early walks the listing
// again next time instead of missing what it had not asked yet. A crawl with note and diag is
// handed every title answer of its lane, and what diag says then is the source's `diag` in its
// health, replaced in every run that asks the source anything. An adapter with paceMs has one
// job under way at a time, and its host is given that pace in the HTTP client.
//
// An error with givesUp (a challenge page, a refusal) gives the source up at once.
//
// The jobs of notes sources (adapter kind 'notes') are not part of the progress: onProgress counts
// the jobs of the other sources only, and onMainDone({at, notesLeft}) is called once, when those
// are through (when there are none, in a microtask after start() has returned, so isRunning() is
// already true). The notes lanes go on after that, and their answers land in the state as they
// come; the run, and with it isRunning(), ends when they are through too. A run that ends before
// its lanes start (something outside an adapter threw) never calls it.
//
// A source that is switched off while the run is under way gets no further job: its lane ends
// quietly, as if those jobs had never been planned. The lanes of adapters with needsOfficialNewer
// start when the lanes of the official sources are through; they do not wait for the others.
//
// A cached catalog holds an entry for every title that was installed when it was fetched, [] for
// a title the catalog does not list. A title without an entry was installed later: the catalog is
// then fetched again at once and in full, because "not modified" would say nothing about it.

import {HttpError, hostOf, hostLimits} from './http.js';
import {SourceFormatError} from './formats.js';
import {pruneState} from './store.js';
import {parseVersion, compareParts} from './version.js';

const MINUTE_MS = 60000;
const SAVE_EVERY = 10; // finished jobs between two saves, so an interrupted run resumes close to where it stopped
const MAX_FAILURES_IN_A_ROW = 3;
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

// Notes sources run in the run's tail and are not part of its progress.
const isNotes = adapter => isObject(adapter) && adapter.kind === 'notes';

// The enabled sources that have an adapter, with that adapter.
function enabledSources(sources, adapters) {
  const known = [];
  for (const source of list(sources)) {
    if (!isObject(source) || !source.enabled || typeof source.id !== 'string') continue;
    const adapter = own(adapters, source.type);
    if (adapter) known.push({source, adapter});
  }
  return known;
}

// The official patches the cache holds for the title, from the enabled official sources that
// apply to it, as {version, date}: each version text once, in the order found, only those that
// parse; the date is the first one stated for that text ('YYYY-MM-DD'), else null.
function officialVersions(state, officialSources, title) {
  const versions = [];
  const byText = new Map();
  for (const {source, adapter} of officialSources) {
    if (!applies(adapter, title)) continue;
    const cached = adapter.mode === 'catalog'
      ? own(own(own(state, 'catalogs'), source.id), title.titleId)
      : own(own(own(own(state, 'titles'), title.titleId), source.id), 'patches');
    for (const patch of list(cached)) {
      const version = isObject(patch) ? patch.version : null;
      if (parseVersion(version) === null) continue;
      const date = text(patch.date);
      const found = byText.get(version);
      if (found === undefined) {
        const entry = {version, date};
        byText.set(version, entry);
        versions.push(entry);
      } else if (found.date === null) {
        found.date = date;
      }
    }
  }
  return versions;
}

// True when the cache holds, from an enabled official source that applies to the title, a patch
// newer than the installed version. An unknown installed version has nothing newer.
function hasNewerOfficial(state, officialSources, title) {
  const installed = parseVersion(title.installedVersion);
  if (installed === null) return false;
  return officialVersions(state, officialSources, title).some(entry => compareParts(parseVersion(entry.version), installed) > 0);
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
  const known = enabledSources(sources, adapters);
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

/** How many of these planned jobs (see planJobs) count towards a run's progress: those of sources that are not notes. */
export function countMainJobs(jobs, sources, adapters) {
  const notes = new Set();
  for (const {source, adapter} of enabledSources(sources, adapters)) {
    if (isNotes(adapter)) notes.add(source.id);
  }
  return list(jobs).filter(job => isObject(job) && !notes.has(job.sourceId)).length;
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

// The crawl's own part of a source's health (its markers, and the last run's diagnostic) stays
// with it through every change of the rest.
function seenOf(health) {
  const kept = {};
  if (isObject(health) && isObject(health.seen)) kept.seen = health.seen;
  if (isObject(health) && isObject(health.diag)) kept.diag = health.diag;
  return kept;
}

function sourceOk(state, sourceId, at, etag, error) {
  return withSource(state, sourceId, {lastOk: at, lastTry: at, etag, error, gaveUp: false, ...seenOf(own(state.sources, sourceId))});
}

function sourceFailed(state, sourceId, at, error, gaveUp) {
  const health = own(state.sources, sourceId);
  return withSource(state, sourceId, {lastOk: time(health && health.lastOk), lastTry: at, etag: text(health && health.etag), error, gaveUp, ...seenOf(health)});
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
  if (isObject(old) && text(old.path) !== null) entry.path = old.path;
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
  // Where the title's page is on a source that has to be crawled; the adapter asks for it next time.
  if (text(result.path) !== null) entry.path = result.path;
  const health = own(state.sources, source.id);
  return withTitleEntry(sourceOk(state, source.id, at, text(health && health.etag), keptError), titleId, source.id, entry);
}

export function createRefresher({http, adapters, store, now, getTitles, getSources, getState, setState, onProgress, onMainDone}) {
  let current = null; // promise of the run in progress

  // Never rejects: whatever goes wrong outside an adapter ends the run with what was done so far.
  async function run(options) {
    const failedSources = [];
    const slowedHere = []; // hosts this run asked the HTTP client to slow down
    let retried = 0;
    let done = 0;
    let mainDone = 0; // the jobs done that count towards the progress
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
      const officialSources = enabledSources(sources, adapters).filter(entry => entry.adapter.kind === 'official');
      let total = countMainJobs(jobs, sources, adapters); // the jobs that count towards the progress
      // Jobs come and go during the run; only those of a lane that counts change the total.
      const grow = (lane, n) => {
        if (!lane.notes) total += n;
      };
      let stopped = false; // something outside an adapter threw: nothing more is started or recorded
      const givenUp = new Map(); // source given up in this run → the error text it was given up with
      const failuresInARow = new Map();

      // Listing pages the crawl of a lane still has to read, as far as it knows.
      const pagesLeft = lane => {
        const left = lane.crawl.left();
        return typeof left === 'number' && left > 0 && left < Infinity ? Math.floor(left) : 0;
      };

      // Where the page of a title may be on a crawled source. path: stored with the title's entry.
      // confirmed: that entry holds results, so the page was read as the title's own before.
      // proposed: what this run's index found, in the order to try.
      const pageHint = (lane, titleId) => {
        const entry = own(own(state.titles, titleId), lane.source.id);
        let proposed = [];
        try {
          proposed = list(lane.crawl.found(titleId)).filter(path => text(path) !== null);
        } catch {
          // no proposal then
        }
        return {path: text(isObject(entry) ? entry.path : null), confirmed: isObject(entry) && list(entry.releases).length > 0, proposed};
      };

      // Fails a source for the run before any of its jobs was started.
      const failLane = (lane, error) => {
        const sourceId = lane.source.id;
        const message = errorText(error);
        if (failedSources.indexOf(sourceId) < 0) failedSources.push(sourceId);
        givenUp.set(sourceId, message);
        grow(lane, -(lane.jobs.length - lane.next));
        state = sourceFailed(state, sourceId, now(), message, true);
        unsaved = true;
        setState(state);
      };

      // True while the source of a lane is switched on in the list as it is now.
      const stillOn = lane => {
        try {
          for (const source of list(getSources())) {
            if (isObject(source) && source.id === lane.source.id) return source.enabled === true;
          }
          return false;
        } catch {
          return true;
        }
      };

      // The source of a lane was switched off: the jobs not started are dropped, without a word.
      const drop = (lane, also) => {
        lane.off = true;
        grow(lane, -(lane.jobs.length - lane.next + also));
        lane.next = lane.jobs.length;
        if (!lane.notes && mainDone > 0 && typeof onProgress === 'function') onProgress(mainDone, total);
      };

      // After a listing page: the lane gets as many index jobs as the crawl now says are left.
      const planPages = lane => {
        const more = pagesLeft(lane) - lane.pages;
        if (more > 0) {
          for (let i = 0; i < more; i++) lane.jobs.splice(lane.next, 0, {sourceId: lane.source.id, mode: 'index'});
        } else if (more < 0) {
          lane.jobs.splice(lane.next, -more);
        }
        lane.pages += more;
        grow(lane, more);
      };

      // One lane per source, its jobs in the planned order. The lanes of sources that wait for
      // official patches run when all others are through.
      const lanes = new Map();
      for (const job of jobs) {
        let lane = lanes.get(job.sourceId);
        if (lane === undefined) {
          const source = sourcesById.get(job.sourceId);
          // steady: the last answer was a good one. slowed: the host was asked to slow down for.
          // crawl: the index phase of the run, when the adapter has one. pages: its jobs not started yet.
          // indexed: the index is through. off: the source was switched off during the run.
          // lost: a title lost its page in this run.
          // notes: the lane does not count towards the progress.
          const adapter = own(adapters, source.type);
          lane = {source, adapter, jobs: [], next: 0, active: 0, steady: false, slowed: false, crawl: null, pages: 0, indexed: false, off: false, lost: false, notes: isNotes(adapter)};
          lanes.set(job.sourceId, lane);
        }
        lane.jobs.push(job);
      }
      const early = [];
      const late = [];
      for (const lane of lanes.values()) {
        (lane.adapter.needsOfficialNewer === true ? late : early).push(lane);
        const paceMs = lane.adapter.paceMs;
        const paced = typeof paceMs === 'number' && paceMs > 0;
        // As many jobs at once as the host may have requests under way: more would only wait in the
        // client. The client says what it gives the host; without it, the same table says so.
        const host = hostOf(lane.source.url);
        lane.width = paced ? 1 : hostLimits(lane.adapter.hostClass, host).inFlight;
        if (paced && typeof http.pace === 'function') http.pace(host, paceMs);
        if (!paced && typeof lane.adapter.hostClass === 'string' && typeof http.limitHost === 'function') {
          const given = http.limitHost(host, lane.adapter.hostClass);
          if (isObject(given) && Number.isFinite(given.inFlight) && given.inFlight >= 1) lane.width = Math.floor(given.inFlight);
        }
        if (typeof lane.adapter.createCrawl !== 'function') continue;
        // The listing pages come first, as many as are known now; the rest is added as it shows.
        try {
          const sourceId = lane.source.id;
          const asked = lane.jobs.map(job => titlesById.get(job.titleId));
          const installed = titles.filter(title => applies(lane.adapter, title));
          lane.crawl = lane.adapter.createCrawl(lane.source, asked, id => own(own(state.titles, id), sourceId), own(own(state.sources, sourceId), 'seen'), installed);
          lane.pages = pagesLeft(lane);
          for (let i = 0; i < lane.pages; i++) lane.jobs.unshift({sourceId, mode: 'index'});
          grow(lane, lane.pages);
        } catch (error) {
          // Without its index the adapter cannot be asked about any title: nothing is asked, what
          // is stored stays, and the source failed for this run.
          lane.crawl = null;
          lane.pages = 0;
          failLane(lane, error);
        }
      }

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
          } else if (job.mode === 'index') {
            pending = lane.crawl.step(http);
          } else if (lane.crawl !== null) {
            pending = lane.adapter.fetchTitle(lane.source, http, titlesById.get(job.titleId), pageHint(lane, job.titleId));
          } else if (lane.adapter.needsOfficialNewer === true) {
            // The official versions as the cache holds them now: the official lanes are through.
            const title = titlesById.get(job.titleId);
            pending = lane.adapter.fetchTitle(lane.source, http, title, {official: officialVersions(state, officialSources, title)});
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
        const hadPath = lane.crawl !== null && job.mode === 'title' && text(own(own(own(state.titles, job.titleId), sourceId), 'path')) !== null;
        let error = answer;
        if (!failed) {
          try {
            if (job.mode === 'catalog') {
              state = catalogDone(state, lane.source, answer, at, wantedIds);
            } else if (job.mode === 'index') {
              // A listing page was read: nothing of it goes into the state.
            } else {
              const health = own(state.sources, sourceId);
              const keptError = failedSources.indexOf(sourceId) >= 0 ? text(health && health.error) : null;
              state = titleDone(state, lane.source, job.titleId, answer, at, keptError);
              if (lane.crawl !== null && typeof lane.crawl.note === 'function') {
                try {
                  lane.crawl.note(answer);
                } catch {
                  // a diagnostic that fails says nothing; the answer stands
                }
              }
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
          // An answer that says this client is not served (a challenge page, a refusal) ends it too.
          const refused = isObject(error) && error.givesUp === true;
          // A failure that is about one page (it is not what the adapter took it for) says nothing
          // about the source: it does not count.
          const onePage = isObject(error) && error.onePage === true;
          const failures = noAnswer || backOff || refused ? MAX_FAILURES_IN_A_ROW : (failuresInARow.get(sourceId) || 0) + (onePage ? 0 : 1);
          failuresInARow.set(sourceId, failures);
          if (failures >= MAX_FAILURES_IN_A_ROW && !wasGivenUp) {
            givenUp.set(sourceId, message);
            grow(lane, -(lane.jobs.length - lane.next)); // the jobs not started; the ones under way still count
          }
          if (job.mode === 'title') {
            const entry = failedTitleEntry(state, job.titleId, sourceId, at, message);
            if (lane.crawl !== null) {
              const hint = pageHint(lane, job.titleId);
              if (onePage) {
                // The page was the trouble. Only a page that was the title's own before is kept;
                // without a path the next walk compares the title again and may propose another.
                if (!hint.confirmed) delete entry.path;
              } else if (entry.path === undefined && hint.proposed.length > 0) {
                // The page could not be read: what the index found is kept for the next try.
                entry.path = hint.proposed[0];
              }
            }
            state = withTitleEntry(state, job.titleId, sourceId, entry);
          }
          state = sourceFailed(state, sourceId, at, message, givenUp.has(sourceId));
        }
        if (wasGivenUp) {
          // A job that was under way when its source was given up: the source stays given up, for
          // the reason it was given up for.
          state = withSource(state, sourceId, {...own(state.sources, sourceId), error: givenUp.get(sourceId), gaveUp: true});
        }
        if (lane.crawl !== null) {
          if (job.mode === 'index' && !givenUp.has(sourceId)) {
            planPages(lane);
            if (lane.pages === 0 && !lane.indexed && pagesLeft(lane) === 0) {
              // The index is through. Titles that were not due and got a proposal are asked too:
              // the markers move past their posts with this walk.
              lane.indexed = true;
              const planned = new Set(lane.jobs.map(other => other.titleId));
              for (const titleId of list(lane.crawl.extra())) {
                if (!titlesById.has(titleId) || planned.has(titleId)) continue;
                planned.add(titleId);
                lane.jobs.push({sourceId, titleId, mode: 'title'});
                grow(lane, 1);
              }
            }
          }
          // The run's diagnostic, as far as the run has got: it replaces the last run's at the
          // first job that lands, so what is stored is always about one run.
          try {
            const diag = typeof lane.crawl.diag === 'function' ? lane.crawl.diag() : null;
            const now = own(state.sources, sourceId);
            if (isObject(diag) && isObject(now)) state = withSource(state, sourceId, {...now, diag});
          } catch {
            // no diagnostic then
          }
          // A title that had a page and has none now was not compared in this run's walk: the
          // markers stay where they are, so the next walk still reaches the posts it missed.
          if (hadPath && text(own(own(own(state.titles, job.titleId), sourceId), 'path')) === null) lane.lost = true;
          // The lane is through and the source still stands: the crawl's markers are stored now,
          // not earlier, so a run that ends before its titles were asked walks the listing again.
          const health = own(state.sources, sourceId);
          if (lane.next >= lane.jobs.length && lane.active === 0 && !givenUp.has(sourceId) && !lane.off && !lane.lost && isObject(health)) {
            const seen = lane.crawl.seen();
            if (isObject(seen) && Object.keys(seen).length > 0 && !sameJson(seen, health.seen)) state = withSource(state, sourceId, {...health, seen});
          }
        }
        done += 1;
        unsaved = true;
        setState(state);
        if (done % SAVE_EVERY === 0) save();
        if (!lane.notes) {
          mainDone += 1;
          if (typeof onProgress === 'function') onProgress(mainDone, total);
        }
        return false;
      };

      // Works the lanes; resolves when none of them has a job under way or left. The early lanes
      // start at once. The late ones (they wait for official patches) start when the lanes of
      // the official sources are through, whatever the other early lanes are still doing.
      const official = early.filter(lane => lane.adapter.kind === 'official');
      const main = [...lanes.values()].filter(lane => !lane.notes);
      const through = lane => lane.active === 0 && (lane.next >= lane.jobs.length || givenUp.has(lane.source.id));
      await new Promise(resolve => {
        let active = 0;
        let lateStarted = false;
        let mainThrough = false;
        // Once, when the lanes that count towards the progress are through (or the run stopped
        // starting jobs); what is under way then is notes.
        const checkMain = () => {
          if (mainThrough || !main.every(lane => lane.active === 0 && (stopped || through(lane)))) return;
          mainThrough = true;
          if (typeof onMainDone !== 'function') return;
          try {
            onMainDone({at: now(), notesLeft: active > 0});
          } catch {
            // the run goes on without the caller
          }
        };
        const launch = (lane, job) => {
          const askedSlowed = lane.slowed;
          active += 1;
          lane.active += 1;
          const landed = (failed, answer) => {
            active -= 1;
            lane.active -= 1;
            if (!stopped) {
              try {
                if (record(lane, job, failed, answer, askedSlowed)) {
                  // To be asked once more, unless its source was switched off meanwhile.
                  if (stillOn(lane)) launch(lane, job);
                  else drop(lane, 1);
                }
              } catch {
                stopped = true; // the run ends here; what was done is kept
              }
            }
            fill(lane);
            startLate();
            checkMain();
            if (active === 0) resolve();
          };
          ask(lane, job).then(answer => landed(false, answer), error => landed(true, error));
        };
        const fill = lane => {
          while (!stopped && !givenUp.has(lane.source.id) && lane.next < lane.jobs.length && lane.active < (lane.steady && !lane.slowed ? lane.width : 1)) {
            if (!stillOn(lane)) {
              drop(lane, 0);
              break;
            }
            const job = lane.jobs[lane.next++];
            if (job.mode === 'index') lane.pages -= 1;
            launch(lane, job);
          }
        };
        const startLate = () => {
          if (lateStarted || stopped || !official.every(through)) return;
          lateStarted = true;
          for (const lane of late) fill(lane);
        };
        for (const lane of early) fill(lane);
        startLate();
        // Not at once: start() has to have returned, so the caller sees the run as running. Queued
        // before the run can resolve, so it lands first.
        Promise.resolve().then(checkMain);
        if (active === 0) resolve();
      });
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
