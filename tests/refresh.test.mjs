// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {planJobs, createRefresher, countMainJobs} from '../app/src/core/refresh.js';
import {HttpError, createHttpClient, hostOf, hostLimits, MAX_IN_FLIGHT} from '../app/src/core/http.js';
import {SourceFormatError} from '../app/src/core/formats.js';
import {createStore, emptyState} from '../app/src/core/store.js';
import {createFakeClock} from './helpers/fake-clock.mjs';
import {createFakeFs} from './helpers/fake-fs.mjs';

const T0 = 1700000000000;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const STATE_FILE = '/data/patch-radar/cache/state.json';

const source = (id, type, fields = {}) => ({id, type, enabled: true, url: `https://example.invalid/${id}`, intervalMinutes: 60, ...fields});
const title = (titleId, fields = {}) => ({titleId, platform: 'ps5', name: `Game ${titleId}`, installedVersion: '01.000.000', versionFileUri: null, ...fields});
const titleIds = count => Array.from({length: count}, (_, i) => `PPSA${String(i + 1).padStart(5, '0')}`);
const release = version => ({version, format: 'PKG', region: null, note: null});
const patch = version => ({version, requiredFirmware: null, isLatest: true});
const health = (fields = {}) => ({lastOk: T0 - 2 * HOUR, lastTry: T0 - 2 * HOUR, etag: null, error: null, ...fields});

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function catalogAdapter(type, answer) {
  const calls = [];
  return {
    type,
    mode: 'catalog',
    kind: 'store',
    calls,
    fetchCatalog(src, http, prev, wantedIds) {
      calls.push({source: src, http, prev, wantedIds});
      return answer(src, http, prev, wantedIds);
    },
  };
}

function titleAdapter(type, answer, {kind = 'store', appliesTo = () => true, needsOfficialNewer} = {}) {
  const calls = [];
  return {
    type,
    mode: 'title',
    kind,
    ...(needsOfficialNewer === undefined ? {} : {needsOfficialNewer}),
    calls,
    appliesTo,
    fetchTitle(src, http, installed, hint) {
      calls.push({source: src, http, title: installed, hint});
      return answer(src, http, installed);
    },
  };
}

const byType = (...list) => Object.fromEntries(list.map(adapter => [adapter.type, adapter]));
const own = (object, key) => (Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined);

// A refresher on a real store over the fake file system. Every state it is given or publishes is
// frozen, so a change in place throws instead of passing unnoticed.
function setup({sources = [], titles = [], adapters = {}, state = emptyState(), getTitles = null, clock = createFakeClock(T0), http = null} = {}) {
  const fs = createFakeFs();
  const realStore = createStore(fs);
  const saved = [];
  const store = {
    ...realStore,
    saveState(next) {
      saved.push(next);
      return realStore.saveState(next);
    },
  };
  // The plain fake has no slowDown: a "slow down" answer gives the source up at once, as it always did.
  if (http === null) http = {resets: 0, resetRun() { this.resets += 1; }};
  let current = deepFreeze(state);
  const published = [];
  const progress = [];
  const mainDone = [];
  const refresher = createRefresher({
    http,
    adapters,
    store,
    now: clock.now,
    getTitles: getTitles || (() => titles),
    getSources: () => sources,
    getState: () => current,
    setState(next) {
      published.push(next);
      current = deepFreeze(next);
    },
    onProgress(done, total) {
      progress.push([done, total]);
    },
    onMainDone(info) {
      mainDone.push(info);
    },
  });
  return {refresher, fs, saved, http, published, progress, mainDone, clock, state: () => current, onDisk: () => JSON.parse(fs.readFile(STATE_FILE))};
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

// ---------------------------------------------------------------- planJobs

test('planJobs: catalog jobs first, then title jobs oldest first, never-checked before all, ties by title then source', () => {
  const adapters = byType(catalogAdapter('cat', () => ({})), titleAdapter('tit', () => ({})));
  const sources = [source('t-b', 'tit'), source('c-2', 'cat'), source('t-a', 'tit'), source('c-1', 'cat')];
  const titles = [title('PPSA00003'), title('PPSA00001'), title('PPSA00002')];
  const state = {
    ...emptyState(),
    titles: {
      PPSA00001: {'t-a': {checkedAt: T0 - 3 * HOUR, releases: []}, 't-b': {checkedAt: T0 - 5 * HOUR, releases: []}},
      PPSA00002: {'t-a': {checkedAt: T0 - 3 * HOUR, releases: []}},
      PPSA00003: {'t-b': {checkedAt: T0 - 3 * HOUR, releases: []}},
    },
  };
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0), [
    {sourceId: 'c-2', mode: 'catalog'},
    {sourceId: 'c-1', mode: 'catalog'},
    {sourceId: 't-b', mode: 'title', titleId: 'PPSA00002'}, // never checked, title ID order
    {sourceId: 't-a', mode: 'title', titleId: 'PPSA00003'}, // never checked
    {sourceId: 't-b', mode: 'title', titleId: 'PPSA00001'}, // oldest
    {sourceId: 't-a', mode: 'title', titleId: 'PPSA00001'}, // same age: title ID, then source ID
    {sourceId: 't-a', mode: 'title', titleId: 'PPSA00002'},
    {sourceId: 't-b', mode: 'title', titleId: 'PPSA00003'},
  ]);
});

test('planJobs: a job is due when now - last >= intervalMinutes x 60000, or with force', () => {
  const adapters = byType(catalogAdapter('cat', () => ({})), titleAdapter('tit', () => ({})));
  const sources = [source('cat-due', 'cat', {intervalMinutes: 30}), source('cat-fresh', 'cat', {intervalMinutes: 30}), source('tit', 'tit', {intervalMinutes: 10})];
  const titles = [title('PPSA00001'), title('PPSA00002'), title('PPSA00003')];
  const state = {
    ...emptyState(),
    sources: {
      // lastTry decides for a catalog, not lastOk: a failing catalog waits for its interval too
      'cat-due': health({lastOk: T0 - 1, lastTry: T0 - 30 * MINUTE}),
      'cat-fresh': health({lastOk: T0 - 9 * HOUR, lastTry: T0 - 30 * MINUTE + 1, error: 'timeout'}),
    },
    titles: {
      PPSA00001: {tit: {checkedAt: T0 - 10 * MINUTE, releases: []}},
      PPSA00002: {tit: {checkedAt: T0 - 10 * MINUTE + 1, releases: []}},
      PPSA00003: {tit: {checkedAt: T0 - 10 * MINUTE + 1, error: 'status 503'}}, // a failed check counts as checked
    },
  };
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0), [
    {sourceId: 'cat-due', mode: 'catalog'},
    {sourceId: 'tit', mode: 'title', titleId: 'PPSA00001'},
  ]);
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0, {force: true}), [
    {sourceId: 'cat-due', mode: 'catalog'},
    {sourceId: 'cat-fresh', mode: 'catalog'},
    {sourceId: 'tit', mode: 'title', titleId: 'PPSA00001'},
    {sourceId: 'tit', mode: 'title', titleId: 'PPSA00002'},
    {sourceId: 'tit', mode: 'title', titleId: 'PPSA00003'},
  ]);
});

test('planJobs: titleId limits title jobs to that title and keeps due catalog jobs', () => {
  const adapters = byType(catalogAdapter('cat', () => ({})), titleAdapter('tit', () => ({})));
  const sources = [source('cat-due', 'cat'), source('cat-fresh', 'cat'), source('tit', 'tit')];
  const titles = [title('PPSA00001'), title('PPSA00002')];
  const state = {
    ...emptyState(),
    sources: {'cat-fresh': health({lastTry: T0 - MINUTE})},
    catalogs: {'cat-fresh': {PPSA00001: [], PPSA00002: []}},
    titles: {PPSA00002: {tit: {checkedAt: T0 - MINUTE, releases: []}}},
  };
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0, {titleId: 'PPSA00001'}), [
    {sourceId: 'cat-due', mode: 'catalog'},
    {sourceId: 'tit', mode: 'title', titleId: 'PPSA00001'},
  ]);
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0, {titleId: 'PPSA00002'}), [{sourceId: 'cat-due', mode: 'catalog'}]);
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0, {force: true, titleId: 'PPSA00002'}), [
    {sourceId: 'cat-due', mode: 'catalog'},
    {sourceId: 'cat-fresh', mode: 'catalog'},
    {sourceId: 'tit', mode: 'title', titleId: 'PPSA00002'},
  ]);
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0, {titleId: 'PPSA99999'}), [{sourceId: 'cat-due', mode: 'catalog'}]);
});

test('planJobs: no job for a disabled source, a type without adapter, or a title the adapter does not apply to', () => {
  const ps4Only = titleAdapter('ps4-only', () => ({}), {appliesTo: installed => installed.platform === 'ps4'});
  const adapters = byType(catalogAdapter('cat', () => ({})), titleAdapter('tit', () => ({})), ps4Only);
  const sources = [
    source('cat-off', 'cat', {enabled: false}),
    source('tit-off', 'tit', {enabled: false}),
    source('unknown', 'no-such-type'),
    source('ps4', 'ps4-only'),
  ];
  const titles = [title('PPSA00001'), title('CUSA00001', {platform: 'ps4'})];
  assert.deepEqual(planJobs(emptyState(), sources, adapters, titles, T0, {force: true}), [{sourceId: 'ps4', mode: 'title', titleId: 'CUSA00001'}]);
});

test('planJobs: odd input never throws; a timestamp from the future counts as due', () => {
  const adapters = byType(catalogAdapter('cat', () => ({})), titleAdapter('tit', () => ({})));
  const sources = [source('cat', 'cat'), source('tit', 'tit')];
  const titles = [title('PPSA00001')];
  const both = [{sourceId: 'cat', mode: 'catalog'}, {sourceId: 'tit', mode: 'title', titleId: 'PPSA00001'}];
  assert.deepEqual(planJobs(null, sources, adapters, titles, T0), both);
  assert.deepEqual(planJobs({sources: 'x', titles: {PPSA00001: {tit: {checkedAt: 'soon'}}}}, sources, adapters, titles, T0), both);
  const ahead = {...emptyState(), sources: {cat: health({lastTry: T0 + HOUR})}, titles: {PPSA00001: {tit: {checkedAt: T0 + HOUR, releases: []}}}};
  assert.deepEqual(planJobs(ahead, sources, adapters, titles, T0), both);
  assert.deepEqual(planJobs(emptyState(), null, adapters, null, T0), []);
  assert.deepEqual(planJobs(emptyState(), [null, 'x', {}], adapters, [null, {}], T0), []);
});

test('planJobs: a cached catalog that lacks an installed title is due inside the interval, unless the source is failing', () => {
  const adapters = byType(catalogAdapter('cat', () => ({})));
  const sources = [source('complete', 'cat'), source('lacking', 'cat'), source('none', 'cat'), source('lacking-failing', 'cat'), source('none-failing', 'cat')];
  const titles = [title('PPSA00001'), title('PPSA00002')];
  const recent = fields => health({lastOk: T0 - MINUTE, lastTry: T0 - MINUTE, etag: 'W/"v1"', ...fields});
  const state = {
    ...emptyState(),
    sources: {
      complete: recent(),
      lacking: recent(),
      none: recent(),
      'lacking-failing': recent({error: 'timeout'}),
      'none-failing': recent({lastOk: 0, error: 'status 503'}),
    },
    catalogs: {
      complete: {PPSA00001: [release('01.000.000')], PPSA00002: []}, // [] is an entry: looked up, not listed
      lacking: {PPSA00001: [release('01.000.000')]},
      'lacking-failing': {PPSA00001: [release('01.000.000')]},
    },
  };
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0), [
    {sourceId: 'lacking', mode: 'catalog'},
    {sourceId: 'none', mode: 'catalog'},
  ]);
  // nothing installed: nothing is missing
  assert.deepEqual(planJobs(state, sources, adapters, [], T0), []);
  // after the interval a failing source is tried again like any other
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0 + HOUR).map(job => job.sourceId), ['complete', 'lacking', 'none', 'lacking-failing', 'none-failing']);
});

test('planJobs: no title jobs for a source given up inside its interval, unless forced', () => {
  const adapters = byType(titleAdapter('tit', () => ({})));
  const sources = [source('dead', 'tit'), source('shaky', 'tit')];
  const titles = [title('PPSA00001'), title('PPSA00002')];
  const state = {
    ...emptyState(),
    sources: {
      dead: health({lastTry: T0 - MINUTE, error: 'timeout', gaveUp: true}),
      shaky: health({lastTry: T0 - MINUTE, error: 'status 503', gaveUp: false}), // failed once, not given up
    },
    titles: {PPSA00001: {dead: {checkedAt: T0 - MINUTE, error: 'timeout'}, shaky: {checkedAt: T0 - MINUTE, error: 'status 503'}}},
  };
  const shakyJob = {sourceId: 'shaky', mode: 'title', titleId: 'PPSA00002'};
  const deadJob = {sourceId: 'dead', mode: 'title', titleId: 'PPSA00002'};
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0), [shakyJob]);
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0, {titleId: 'PPSA00002'}), [shakyJob]);
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0, {force: true, titleId: 'PPSA00002'}), [deadJob, shakyJob]);
  assert.equal(planJobs(state, sources, adapters, titles, T0, {force: true}).length, 4);
  // the interval counts from lastTry: one millisecond short, then due
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0 + 59 * MINUTE - 1), [shakyJob]);
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0 + 59 * MINUTE), [deadJob, shakyJob, {sourceId: 'dead', mode: 'title', titleId: 'PPSA00001'}, {sourceId: 'shaky', mode: 'title', titleId: 'PPSA00001'}]);
});

// ---------------------------------------------------------------- planJobs: patch-notes sources

const notesAdapter = (answer = () => ({notes: []}), options = {}) => titleAdapter('notes', answer, {kind: 'notes', needsOfficialNewer: true, ...options});
const note = (version, text = `Notes of ${version}`, date = '2026-11-03') => ({version, date, text});
const official = (versions, fields = {}) => ({checkedAt: T0 - MINUTE, okAt: T0 - MINUTE, patches: versions.map(version => patch(version)), ...fields});

test('planJobs: a source that needs a newer official patch gets a job only for titles that have one cached', () => {
  const adapters = byType(titleAdapter('official', () => ({}), {kind: 'official'}), notesAdapter());
  const sources = [source('crazy', 'notes'), source('prospero', 'official')];
  const titles = [
    title('PPSA00001'), // official patch newer than installed
    title('PPSA00002'), // official patches, none newer
    title('PPSA00003'), // official source never checked
    title('PPSA00004', {installedVersion: null}), // installed version unknown
    title('PPSA00005', {installedVersion: '01.02'}), // newer one written another way
    title('PPSA00006'), // official check failing, old patches kept
    title('PPSA00007'), // odd cached data
  ];
  const state = {
    ...emptyState(),
    sources: {prospero: health({lastOk: T0 - MINUTE, lastTry: T0 - MINUTE})},
    titles: {
      PPSA00001: {prospero: official(['01.000.000', '01.055.000'])},
      PPSA00002: {prospero: official(['01.000.000', '00.900.000', 'Latest'])},
      PPSA00004: {prospero: official(['01.055.000'])},
      PPSA00005: {prospero: official(['v1.2', '1.02.0.1'])},
      PPSA00006: {prospero: official(['01.001.000'], {error: 'timeout'})},
      PPSA00007: {prospero: {checkedAt: T0 - MINUTE, okAt: T0 - MINUTE, patches: [null, 'x', {version: 7}, {}]}},
    },
  };
  const notesJobs = options => planJobs(state, sources, adapters, titles, T0, options).filter(job => job.sourceId === 'crazy').map(job => job.titleId);

  assert.deepEqual(notesJobs(), ['PPSA00001', 'PPSA00005', 'PPSA00006']);
  // force overrides the waits, not this rule
  assert.deepEqual(notesJobs({force: true}), ['PPSA00001', 'PPSA00005', 'PPSA00006']);
  assert.deepEqual(notesJobs({titleId: 'PPSA00005'}), ['PPSA00005']);
  assert.deepEqual(notesJobs({force: true, titleId: 'PPSA00002'}), []);
  assert.deepEqual(planJobs(null, sources, adapters, titles, T0, {force: true}).filter(job => job.sourceId === 'crazy'), []);
});

test('planJobs: only patches of an enabled official source that applies to the title count', () => {
  const ps5Official = titleAdapter('official', () => ({}), {kind: 'official', appliesTo: installed => installed.platform === 'ps5'});
  const store = titleAdapter('store', () => ({}));
  const adapters = byType(ps5Official, store, notesAdapter());
  const titles = [title('PPSA00001'), title('CUSA00001', {platform: 'ps4'})];
  const state = {
    ...emptyState(),
    titles: {
      PPSA00001: {prospero: official(['01.055.000']), overdrive: {checkedAt: T0, okAt: T0, releases: [release('02.000.000')], patches: [patch('02.000.000')]}},
      CUSA00001: {prospero: official(['01.055.000']), overdrive: {checkedAt: T0, okAt: T0, releases: [release('02.000.000')]}},
    },
  };
  const notesJobs = sources => planJobs(state, sources, adapters, titles, T0).filter(job => job.sourceId === 'crazy').map(job => job.titleId);

  assert.deepEqual(notesJobs([source('crazy', 'notes'), source('prospero', 'official'), source('overdrive', 'store')]), ['PPSA00001']);
  assert.deepEqual(notesJobs([source('crazy', 'notes'), source('prospero', 'official', {enabled: false}), source('overdrive', 'store')]), []);
  assert.deepEqual(notesJobs([source('crazy', 'notes'), source('prospero', 'no-such-type')]), []);
  assert.deepEqual(notesJobs([source('crazy', 'notes'), source('overdrive', 'store')]), []); // a store listing is not an official patch
  assert.deepEqual(notesJobs([source('crazy', 'notes', {enabled: false}), source('prospero', 'official')]), []);
  // the notes adapter's own appliesTo still decides
  const ps4Notes = byType(ps5Official, notesAdapter(undefined, {appliesTo: installed => installed.platform === 'ps4'}));
  assert.deepEqual(planJobs(state, [source('crazy', 'notes'), source('prospero', 'official')], ps4Notes, titles, T0).filter(job => job.sourceId === 'crazy'), []);
  // a source without the flag is planned as always
  const plain = byType(ps5Official, titleAdapter('notes', () => ({}), {kind: 'notes', needsOfficialNewer: 'yes'}));
  assert.deepEqual(planJobs(emptyState(), [source('crazy', 'notes')], plain, titles, T0).map(job => job.titleId), ['CUSA00001', 'PPSA00001']);
});

test('planJobs: jobs that need a newer official patch come after every other title job', () => {
  const adapters = byType(catalogAdapter('cat', () => ({})), titleAdapter('official', () => ({}), {kind: 'official'}), titleAdapter('store', () => ({})), notesAdapter());
  const sources = [source('a-crazy', 'notes'), source('blackbox', 'cat'), source('prospero', 'official'), source('overdrive', 'store')];
  const titles = [title('PPSA00001'), title('PPSA00002'), title('PPSA00003')];
  const state = {
    ...emptyState(),
    titles: {
      PPSA00001: {prospero: official(['01.055.000'], {checkedAt: T0 - 3 * HOUR}), 'a-crazy': {checkedAt: T0 - 5 * HOUR, okAt: T0 - 5 * HOUR, notes: []}},
      PPSA00002: {prospero: official(['01.055.000'], {checkedAt: T0 - 2 * HOUR})}, // notes never checked
      PPSA00003: {prospero: official(['01.055.000'], {checkedAt: T0 - 2 * HOUR}), 'a-crazy': {checkedAt: T0 - 4 * HOUR, okAt: T0 - 4 * HOUR, notes: []}},
    },
  };
  assert.deepEqual(planJobs(state, sources, adapters, titles, T0), [
    {sourceId: 'blackbox', mode: 'catalog'},
    {sourceId: 'overdrive', mode: 'title', titleId: 'PPSA00001'}, // never checked
    {sourceId: 'overdrive', mode: 'title', titleId: 'PPSA00002'},
    {sourceId: 'overdrive', mode: 'title', titleId: 'PPSA00003'},
    {sourceId: 'prospero', mode: 'title', titleId: 'PPSA00001'}, // oldest
    {sourceId: 'prospero', mode: 'title', titleId: 'PPSA00002'},
    {sourceId: 'prospero', mode: 'title', titleId: 'PPSA00003'},
    // the notes jobs, although one was never checked and the others are older than all above
    {sourceId: 'a-crazy', mode: 'title', titleId: 'PPSA00002'},
    {sourceId: 'a-crazy', mode: 'title', titleId: 'PPSA00001'},
    {sourceId: 'a-crazy', mode: 'title', titleId: 'PPSA00003'},
  ]);
});

test('planJobs: interval and give-up hold for a source that needs a newer official patch', () => {
  const adapters = byType(titleAdapter('official', () => ({}), {kind: 'official'}), notesAdapter());
  const sources = [source('crazy', 'notes', {intervalMinutes: 30}), source('prospero', 'official')];
  const titles = [title('PPSA00001'), title('PPSA00002')];
  const patches = official(['01.055.000'], {checkedAt: T0});
  const state = {
    ...emptyState(),
    titles: {
      PPSA00001: {prospero: patches, crazy: {checkedAt: T0 - 30 * MINUTE + 1, okAt: T0 - HOUR, notes: []}},
      PPSA00002: {prospero: patches, crazy: {checkedAt: T0 - 30 * MINUTE, okAt: 0, error: 'status 403'}},
    },
  };
  const notesJobs = (from, at, options) => planJobs(from, sources, adapters, titles, at, options).filter(job => job.sourceId === 'crazy').map(job => job.titleId);

  assert.deepEqual(notesJobs(state, T0), ['PPSA00002']);
  assert.deepEqual(notesJobs(state, T0 + 1), ['PPSA00002', 'PPSA00001']);
  assert.deepEqual(notesJobs(state, T0, {force: true}), ['PPSA00002', 'PPSA00001']);
  const gaveUp = {...state, sources: {crazy: health({lastTry: T0 - MINUTE, error: 'status 429', gaveUp: true})}};
  assert.deepEqual(notesJobs(gaveUp, T0 + 1), []);
  assert.deepEqual(notesJobs(gaveUp, T0 + 1, {force: true}), ['PPSA00002', 'PPSA00001']);
  assert.deepEqual(notesJobs(gaveUp, T0 + 29 * MINUTE), ['PPSA00002', 'PPSA00001']);
});

// ---------------------------------------------------------------- run: results

test('run: a catalog result lands in state.catalogs and the source is marked ok', async () => {
  const catalog = catalogAdapter('cat', () => ({
    etag: 'W/"v2"',
    byTitle: {PPSA00001: [release('01.002.000')], PPSA77777: [release('09.000.000')], PPSA00002: 'not a list'},
  }));
  const sources = [source('blackbox', 'cat')];
  const titles = [title('PPSA00001'), title('PPSA00002')];
  const env = setup({sources, titles, adapters: byType(catalog)});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(catalog.calls.length, 1);
  assert.equal(catalog.calls[0].source, sources[0]);
  assert.equal(catalog.calls[0].http, env.http);
  assert.equal(catalog.calls[0].prev, null); // nothing cached yet
  assert.deepEqual([...catalog.calls[0].wantedIds].sort(), ['PPSA00001', 'PPSA00002']);
  // only installed titles are kept, whatever the adapter hands over
  // and every installed title gets an entry, [] when the catalog does not list it
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.002.000')], PPSA00002: []}});
  assert.deepEqual(env.state().sources, {blackbox: {lastOk: T0, lastTry: T0, etag: 'W/"v2"', error: null, gaveUp: false}});
  assert.deepEqual(env.onDisk(), env.state());
});

test('run: {notModified: true} keeps the old catalog and updates lastOk', async () => {
  const catalog = catalogAdapter('cat', () => ({notModified: true}));
  const state = {
    ...emptyState(),
    sources: {blackbox: health({etag: 'W/"v1"', error: 'timeout'})},
    catalogs: {blackbox: {PPSA00001: [release('01.001.000')]}},
  };
  const env = setup({sources: [source('blackbox', 'cat')], titles: [title('PPSA00001')], adapters: byType(catalog), state});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(catalog.calls[0].prev, {etag: 'W/"v1"'});
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.001.000')]}});
  assert.deepEqual(env.state().sources.blackbox, {lastOk: T0, lastTry: T0, etag: 'W/"v1"', error: null, gaveUp: false});
});

test('run: no previous etag is sent when the catalog itself is not cached', async () => {
  const catalog = catalogAdapter('cat', (src, http, prev) => (prev ? {notModified: true} : {etag: 'W/"v1"', byTitle: {PPSA00001: [release('01.001.000')]}}));
  const state = {...emptyState(), sources: {blackbox: health({etag: 'W/"v1"'})}}; // etag known, catalog wiped
  const env = setup({sources: [source('blackbox', 'cat')], titles: [title('PPSA00001')], adapters: byType(catalog), state});

  await env.refresher.start();

  assert.equal(catalog.calls[0].prev, null);
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.001.000')]}});
});

test('run: "not modified" with nothing cached is a source error, not an empty catalog', async () => {
  const catalog = catalogAdapter('cat', () => ({notModified: true}));
  const env = setup({sources: [source('blackbox', 'cat')], titles: [title('PPSA00001')], adapters: byType(catalog)});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 1, failedSources: ['blackbox'], slowed: [], retried: 0, serial: false});
  assert.equal(env.state().sources.blackbox.lastOk, 0);
  assert.equal(typeof env.state().sources.blackbox.error, 'string');
  assert.deepEqual(env.state().catalogs, {});
});

test('run: a newly installed game makes a cached catalog fetch in full, at once', async () => {
  const catalog = catalogAdapter('cat', (src, http, prev) => (prev ? {notModified: true} : {etag: 'W/"v1"', byTitle: {PPSA00002: [release('02.000.000')]}}));
  const state = {
    ...emptyState(),
    sources: {blackbox: health({lastOk: T0 - MINUTE, lastTry: T0 - MINUTE, etag: 'W/"v1"'})},
    catalogs: {blackbox: {PPSA00001: [release('01.000.000')]}}, // fetched before PPSA00002 and PPSA00003 were installed
  };
  const env = setup({sources: [source('blackbox', 'cat')], titles: titleIds(3).map(id => title(id)), adapters: byType(catalog), state});

  const result = await env.refresher.start(); // not forced, one minute after the last fetch

  assert.deepEqual(result, {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(catalog.calls.length, 1);
  assert.equal(catalog.calls[0].prev, null); // an etag would be answered with "not modified"
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [], PPSA00002: [release('02.000.000')], PPSA00003: []}});
  assert.deepEqual(env.state().sources.blackbox, {lastOk: T0, lastTry: T0, etag: 'W/"v1"', error: null, gaveUp: false});

  // now every installed title has an entry: nothing to do until the interval, then the etag is sent again
  assert.deepEqual(await env.refresher.start(), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(catalog.calls.length, 1);
  await env.clock.advance(HOUR);
  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(catalog.calls[1].prev, {etag: 'W/"v1"'});
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [], PPSA00002: [release('02.000.000')], PPSA00003: []}});
});

test('run: a failing catalog that lacks a new game is not fetched on every run', async () => {
  const catalog = catalogAdapter('cat', () => Promise.reject(new SourceFormatError('status 503')));
  const state = {
    ...emptyState(),
    sources: {blackbox: health({lastOk: T0 - MINUTE, lastTry: T0 - MINUTE, etag: 'W/"v1"'})},
    catalogs: {blackbox: {PPSA00001: [release('01.000.000')]}},
  };
  const env = setup({sources: [source('blackbox', 'cat')], titles: titleIds(2).map(id => title(id)), adapters: byType(catalog), state});

  await env.refresher.start();
  assert.equal(catalog.calls.length, 1);
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.000.000')]}}); // old catalog kept
  await env.clock.advance(MINUTE);
  await env.refresher.start();
  await env.clock.advance(58 * MINUTE);
  await env.refresher.start();
  assert.equal(catalog.calls.length, 1);
  await env.clock.advance(MINUTE);
  await env.refresher.start();
  assert.equal(catalog.calls.length, 2);
  assert.equal(catalog.calls[1].prev, null);
});

test('run: "not modified" to a full fetch is a source error', async () => {
  const catalog = catalogAdapter('cat', () => ({notModified: true}));
  const state = {
    ...emptyState(),
    sources: {blackbox: health({lastOk: T0 - MINUTE, lastTry: T0 - MINUTE, etag: 'W/"v1"'})},
    catalogs: {blackbox: {PPSA00001: [release('01.000.000')]}},
  };
  const env = setup({sources: [source('blackbox', 'cat')], titles: titleIds(2).map(id => title(id)), adapters: byType(catalog), state});

  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: ['blackbox'], slowed: [], retried: 0, serial: false});
  assert.equal(catalog.calls[0].prev, null);
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.000.000')]}});
  assert.equal(env.state().sources.blackbox.lastOk, T0 - MINUTE);
  // marked failing, so the missing title does not make it due on the next run
  assert.deepEqual(await env.refresher.start(), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(catalog.calls.length, 1);
});

test('run: a title result lands in state.titles[titleId][sourceId]', async () => {
  const store = titleAdapter('store', (src, http, installed) => ({releases: [release(installed.titleId === 'PPSA00001' ? '01.005.000' : '02.000.000')]}));
  const official = titleAdapter('official', () => ({patches: [patch('01.006.000')]}), {kind: 'official', appliesTo: installed => installed.titleId === 'PPSA00001'});
  const sources = [source('overdrive', 'store'), source('prospero', 'official')];
  const titles = [title('PPSA00001'), title('PPSA00002')];
  const env = setup({sources, titles, adapters: byType(store, official)});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 3, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(official.calls.length, 1);
  assert.equal(official.calls[0].source, sources[1]);
  assert.equal(official.calls[0].http, env.http);
  assert.equal(official.calls[0].title, titles[0]);
  assert.deepEqual(env.state().titles, {
    PPSA00001: {
      overdrive: {checkedAt: T0, okAt: T0, releases: [release('01.005.000')]},
      prospero: {checkedAt: T0, okAt: T0, patches: [patch('01.006.000')]},
    },
    PPSA00002: {overdrive: {checkedAt: T0, okAt: T0, releases: [release('02.000.000')]}},
  });
  assert.deepEqual(env.state().sources, {
    overdrive: {lastOk: T0, lastTry: T0, etag: null, error: null, gaveUp: false},
    prospero: {lastOk: T0, lastTry: T0, etag: null, error: null, gaveUp: false},
  });
  assert.deepEqual(env.onDisk(), env.state());
});

test('run: a notes result lands in state.titles[titleId][sourceId].notes, well-formed notes only', async () => {
  const crazy = notesAdapter(() => ({
    notes: [
      note('1.055'),
      {version: '1.05.4', date: null, text: 'No date.', url: 'https://example.invalid/n', html: '<a href="x">x</a>'}, // extra fields are not kept
      null, 'x', 7, [],
      {version: 1.055, date: null, text: 'number as version'},
      {version: '1.053', date: null},
      {version: '1.052', date: null, text: 5},
      {version: '1.051', date: 20261103, text: 'odd date'},
      {date: null, text: 'no version'},
      {version: '1.050', text: 'date missing'},
    ],
  }));
  const state = {...emptyState(), titles: {PPSA00001: {prospero: official(['01.055.000'], {checkedAt: T0})}}};
  const env = setup({
    sources: [source('crazy', 'notes'), source('prospero', 'official')],
    titles: [title('PPSA00001')],
    adapters: byType(crazy, titleAdapter('official', () => ({patches: []}), {kind: 'official'})),
    state,
  });

  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});

  assert.equal(crazy.calls.length, 1);
  assert.equal(crazy.calls[0].title.titleId, 'PPSA00001');
  assert.deepEqual(env.state().titles.PPSA00001.crazy, {
    checkedAt: T0,
    okAt: T0,
    notes: [note('1.055'), {version: '1.05.4', date: null, text: 'No date.'}],
  });
  assert.deepEqual(env.state().sources.crazy, {lastOk: T0, lastTry: T0, etag: null, error: null, gaveUp: false});
  assert.ok(!JSON.stringify(env.state()).includes('example.invalid'));
  assert.deepEqual(env.onDisk(), env.state());
});

test('run: a notes source is handed the official versions the cache holds when its job starts', async () => {
  const crazy = notesAdapter();
  const store = titleAdapter('store', () => ({releases: [release('09.000.000')], patches: [patch('09.000.000')]}));
  const prospero = titleAdapter('official', () => ({patches: [{...patch('01.056.000'), date: '2026-11-03'}, patch('01.055.000'), patch('v1.055'), {version: 'Latest'}]}), {kind: 'official'});
  const catalog = catalogAdapter('cat-official', () => ({etag: null, byTitle: {PPSA00001: [patch('01.057.000'), {...patch('01.056.000'), date: '2026-11-04'}, {...patch('01.055.000'), date: '2026-10-01'}]}}));
  catalog.kind = 'official';
  const off = titleAdapter('official-off', () => ({patches: [patch('07.000.000')]}), {kind: 'official'});
  const state = {...emptyState(), titles: {PPSA00001: {prospero: official(['01.050.000'], {checkedAt: T0 - 2 * HOUR})}}};
  const env = setup({
    sources: [source('crazy', 'notes'), source('prospero', 'official'), source('blackbox', 'cat-official'), source('overdrive', 'store'), source('sony', 'official-off', {enabled: false})],
    titles: [title('PPSA00001')],
    adapters: byType(crazy, store, prospero, catalog, off),
    state,
  });

  await env.refresher.start();
  assert.equal(crazy.calls.length, 1);
  // This run's official answers, of every enabled official source, with the first date stated for
  // a version; a store's versions are not official.
  assert.deepEqual(crazy.calls[0].hint, {official: [
    {version: '01.056.000', date: '2026-11-03'}, {version: '01.055.000', date: '2026-10-01'}, {version: 'v1.055', date: null}, {version: '01.057.000', date: null},
  ]});
  assert.equal(store.calls[0].hint, undefined, 'other title sources get no hint');
});

test('run: a failed notes check keeps the old notes; an answer without a notes list is a failure', async () => {
  const clock = createFakeClock(T0);
  const answers = [() => ({notes: [note('1.055')]}), () => Promise.reject(new SourceFormatError('unexpected page')), () => ({notes: 'none'}), () => ({notes: []})];
  const crazy = notesAdapter(() => answers.shift()());
  const state = {...emptyState(), titles: {PPSA00001: {prospero: official(['01.055.000'], {checkedAt: T0})}}};
  const env = setup({
    sources: [source('crazy', 'notes'), source('prospero', 'official', {intervalMinutes: 100000})],
    titles: [title('PPSA00001')],
    adapters: byType(crazy, titleAdapter('official', () => ({patches: []}), {kind: 'official'})),
    state,
    clock,
  });
  const entry = () => env.state().titles.PPSA00001.crazy;

  await env.refresher.start();
  assert.deepEqual(entry(), {checkedAt: T0, okAt: T0, notes: [note('1.055')]});
  await clock.advance(HOUR);
  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: ['crazy'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(entry(), {checkedAt: T0 + HOUR, okAt: T0, notes: [note('1.055')], error: 'unexpected page'});
  await clock.advance(HOUR);
  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: ['crazy'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(entry().notes, [note('1.055')]);
  assert.equal(entry().okAt, T0);
  assert.equal(typeof entry().error, 'string');
  await clock.advance(HOUR);
  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(entry(), {checkedAt: T0 + 3 * HOUR, okAt: T0 + 3 * HOUR, notes: []});
  assert.equal(env.state().titles.PPSA00001.prospero.patches.length, 1); // the official entry is left alone
});

test('run: a notes source backs off on "status 429" and skips a dead host like any other source', async () => {
  const ids = titleIds(4);
  const order = [];
  const store = titleAdapter('store', (src, http, installed) => {
    order.push(`store ${installed.titleId}`);
    return {releases: []};
  });
  const failure = {error: new SourceFormatError('status 429')};
  const crazy = notesAdapter((src, http, installed) => {
    order.push(`notes ${installed.titleId}`);
    throw failure.error;
  });
  const state = {...emptyState(), titles: Object.fromEntries(ids.map(id => [id, {prospero: official(['01.055.000'], {checkedAt: T0})}]))};
  const make = () => setup({
    sources: [source('crazy', 'notes'), source('overdrive', 'store'), source('prospero', 'official')],
    titles: ids.map(id => title(id)),
    adapters: byType(crazy, store, titleAdapter('official', () => ({patches: []}), {kind: 'official'})),
    state,
  });

  let env = make();
  assert.deepEqual(await env.refresher.start(), {done: 5, failedSources: ['crazy'], slowed: [], retried: 0, serial: false});
  // the official source has nothing to ask, so the notes do not wait for the store
  assert.deepEqual(order.filter(step => step.startsWith('store')), ids.map(id => `store ${id}`));
  assert.deepEqual(order.filter(step => step.startsWith('notes')), [`notes ${ids[0]}`]);
  assert.deepEqual(env.state().sources.crazy, {lastOk: 0, lastTry: T0, etag: null, error: 'status 429', gaveUp: true});
  assert.deepEqual(env.state().titles[ids[0]].crazy, {checkedAt: T0, okAt: 0, error: 'status 429'});
  assert.deepEqual(env.progress[env.progress.length - 1], [4, 4]); // the notes job is not part of the progress

  failure.error = new HttpError('timeout', 'gave up');
  order.length = 0;
  env = make();
  assert.deepEqual(await env.refresher.start(), {done: 5, failedSources: ['crazy'], slowed: [], retried: 0, serial: false});
  assert.equal(order.filter(step => step.startsWith('notes')).length, 1);
  assert.equal(env.state().sources.crazy.gaveUp, true);

  failure.error = Object.assign(new HttpError('transport', 'Http.request: response exceeds maxBytes'), {hostAnswered: true});
  order.length = 0;
  env = make();
  assert.deepEqual(await env.refresher.start(), {done: 7, failedSources: ['crazy'], slowed: [], retried: 0, serial: false});
  assert.equal(order.filter(step => step.startsWith('notes')).length, 3); // three in a row, then given up
});

test('run: times are read from now() when a job ends', async () => {
  const clock = createFakeClock(T0);
  const gate = deferred();
  const slow = titleAdapter('slow', () => gate.promise);
  const env = setup({sources: [source('slow', 'slow')], titles: [title('PPSA00001')], adapters: byType(slow), clock});

  const running = env.refresher.start();
  await clock.advance(7000);
  gate.resolve({releases: []});
  await running;

  assert.equal(env.state().titles.PPSA00001.slow.checkedAt, T0 + 7000);
  assert.deepEqual(env.state().sources.slow, {lastOk: T0 + 7000, lastTry: T0 + 7000, etag: null, error: null, gaveUp: false});
});

// ---------------------------------------------------------------- run: failing sources

for (const kind of ['timeout', 'transport', 'dead-host']) {
  test(`run (Review Focus 3): HttpError ${kind} marks the source failing and skips its other jobs in this run`, async () => {
    const ids = titleIds(5);
    const dead = titleAdapter('dead', () => Promise.reject(new HttpError(kind, `GET https://example.invalid/x: ${kind}`)));
    const good = titleAdapter('good', () => ({releases: [release('01.001.000')]}));
    const cached = {checkedAt: T0 - 2 * HOUR, releases: [release('01.000.000')]};
    const state = {
      ...emptyState(),
      sources: {dead: health({lastOk: T0 - 2 * HOUR})},
      titles: Object.fromEntries(ids.map(id => [id, {dead: cached}])),
    };
    const env = setup({sources: [source('dead', 'dead'), source('good', 'good')], titles: ids.map(id => title(id)), adapters: byType(dead, good), state});

    const result = await env.refresher.start();

    assert.equal(dead.calls.length, 1); // 5 planned, 1 tried
    assert.equal(good.calls.length, 5);
    assert.deepEqual(result, {done: 6, failedSources: ['dead'], slowed: [], retried: 0, serial: false});
    assert.deepEqual(env.state().sources.dead, {lastOk: T0 - 2 * HOUR, lastTry: T0, etag: null, error: kind, gaveUp: true});
    assert.deepEqual(env.state().sources.good, {lastOk: T0, lastTry: T0, etag: null, error: null, gaveUp: false});
    // the title that was tried keeps its cached releases; the ones never tried are untouched
    // (its last good check is the time of the cached entry, which was written before okAt existed)
    assert.deepEqual(env.state().titles[ids[0]].dead, {checkedAt: T0, okAt: T0 - 2 * HOUR, releases: [release('01.000.000')], error: kind});
    for (const id of ids.slice(1)) assert.deepEqual(env.state().titles[id].dead, cached);
    for (const id of ids) assert.deepEqual(env.state().titles[id].good, {checkedAt: T0, okAt: T0, releases: [release('01.001.000')]});
    assert.deepEqual(env.onDisk(), env.state());
  });
}

test('run (Review Focus 3): a dead source is skipped even when its jobs are mixed with other sources; progress total shrinks', async () => {
  const ids = titleIds(5);
  const dead = titleAdapter('dead', () => {
    throw new HttpError('timeout', 'gave up');
  });
  const good = titleAdapter('good', () => ({releases: []}));
  const catalog = catalogAdapter('cat', () => ({etag: null, byTitle: {}}));
  const env = setup({
    sources: [source('dead', 'dead'), source('good', 'good'), source('blackbox', 'cat')],
    titles: ids.map(id => title(id)),
    adapters: byType(dead, good, catalog),
  });

  const result = await env.refresher.start();

  assert.equal(dead.calls.length, 1);
  assert.equal(good.calls.length, 5);
  assert.equal(catalog.calls.length, 1);
  assert.deepEqual(result, {done: 7, failedSources: ['dead'], slowed: [], retried: 0, serial: false});
  // 11 planned; the 4 dead jobs left are taken off the total when the source is given up
  assert.deepEqual(env.progress, [[1, 11], [2, 7], [3, 7], [4, 7], [5, 7], [6, 7], [7, 7]]);
  for (const id of ids.slice(1)) assert.equal(env.state().titles[id].dead, undefined);
});

test('run (Review Focus 3): a source given up is left alone until its interval has passed, unless forced', async () => {
  const ids = titleIds(5);
  const clock = createFakeClock(T0);
  let blocked = true;
  const dead = titleAdapter('dead', () => (blocked ? Promise.reject(new HttpError('timeout', 'gave up')) : {releases: [release('01.000.000')]}));
  const env = setup({sources: [source('dead', 'dead')], titles: ids.map(id => title(id)), adapters: byType(dead), clock});

  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: ['dead'], slowed: [], retried: 0, serial: false});
  assert.equal(dead.calls.length, 1);
  assert.equal(env.state().sources.dead.gaveUp, true);
  const afterFirst = env.state();

  await clock.advance(MINUTE); // the next tick: four titles were never checked, still nothing is asked
  assert.deepEqual(await env.refresher.start(), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(await env.refresher.start({titleId: ids[2]}), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(dead.calls.length, 0 + 1);
  assert.equal(env.state(), afterFirst); // nothing published, nothing saved
  assert.equal(env.saved.length, 1);

  assert.deepEqual(await env.refresher.start({force: true, titleId: ids[2]}), {done: 1, failedSources: ['dead'], slowed: [], retried: 0, serial: false});
  assert.equal(dead.calls.length, 2);
  assert.equal(dead.calls[1].title.titleId, ids[2]);
  assert.deepEqual(env.state().sources.dead, {lastOk: 0, lastTry: T0 + MINUTE, etag: null, error: 'timeout', gaveUp: true});

  await clock.advance(59 * MINUTE); // one hour after the first try, 59 minutes after the last
  assert.deepEqual(await env.refresher.start(), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(dead.calls.length, 2);

  await clock.advance(MINUTE); // the interval since the last try has passed: one more try
  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: ['dead'], slowed: [], retried: 0, serial: false});
  assert.equal(dead.calls.length, 3);
  assert.equal(env.state().sources.dead.gaveUp, true);

  blocked = false; // the host answers again
  await clock.advance(HOUR);
  assert.deepEqual(await env.refresher.start(), {done: 5, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(dead.calls.length, 8);
  assert.deepEqual(env.state().sources.dead, {lastOk: T0 + 2 * HOUR + MINUTE, lastTry: T0 + 2 * HOUR + MINUTE, etag: null, error: null, gaveUp: false});
});

test('run (Review Focus 2): three unreadable answers in a row give the source up until its interval has passed', async () => {
  const clock = createFakeClock(T0);
  const broken = titleAdapter('broken', () => Promise.reject(new SourceFormatError('status 403')));
  const env = setup({sources: [source('broken', 'broken')], titles: titleIds(6).map(id => title(id)), adapters: byType(broken), clock});

  assert.deepEqual(await env.refresher.start(), {done: 3, failedSources: ['broken'], slowed: [], retried: 0, serial: false});
  assert.equal(env.state().sources.broken.gaveUp, true);
  await clock.advance(MINUTE);
  assert.deepEqual(await env.refresher.start(), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(broken.calls.length, 3);
  await clock.advance(59 * MINUTE);
  assert.deepEqual(await env.refresher.start(), {done: 3, failedSources: ['broken'], slowed: [], retried: 0, serial: false});
  assert.equal(broken.calls.length, 6);
});

test('run (Review Focus 2): catalog adapter rejects SourceFormatError: source error, old catalog kept', async () => {
  const catalog = catalogAdapter('cat', () => Promise.reject(new SourceFormatError('answer is not JSON')));
  const good = titleAdapter('good', () => ({releases: []}));
  const state = {
    ...emptyState(),
    sources: {blackbox: health({lastOk: T0 - 3 * HOUR, lastTry: T0 - 2 * HOUR, etag: 'W/"v1"'})},
    catalogs: {blackbox: {PPSA00001: [release('01.001.000')]}},
  };
  const env = setup({sources: [source('blackbox', 'cat'), source('good', 'good')], titles: [title('PPSA00001')], adapters: byType(catalog, good), state});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 2, failedSources: ['blackbox'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(env.state().sources.blackbox, {lastOk: T0 - 3 * HOUR, lastTry: T0, etag: 'W/"v1"', error: 'answer is not JSON', gaveUp: false});
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.001.000')]}});
  assert.equal(good.calls.length, 1); // other sources continue
  assert.deepEqual(env.onDisk(), env.state());
});

test('run (Review Focus 2): title adapter rejects SourceFormatError: old releases kept, entry gains error', async () => {
  const flaky = titleAdapter('flaky', (src, http, installed) => {
    if (installed.titleId === 'PPSA00002') throw new SourceFormatError('status 500');
    return {releases: [release('01.002.000')]};
  });
  const official = titleAdapter('official', () => Promise.reject(new SourceFormatError('no page key')), {kind: 'official'});
  const state = {
    ...emptyState(),
    titles: {
      // checked later than PPSA00002, so the failing title comes first and the good ones after it
      PPSA00001: {flaky: {checkedAt: T0 - 90 * MINUTE, releases: []}},
      PPSA00002: {
        flaky: {checkedAt: T0 - 2 * HOUR, releases: [release('01.000.000')]},
        prospero: {checkedAt: T0 - 2 * HOUR, patches: [patch('01.000.000')]},
      },
      PPSA00003: {flaky: {checkedAt: T0 - 90 * MINUTE, releases: []}},
    },
  };
  const env = setup({
    sources: [source('flaky', 'flaky'), source('prospero', 'official')],
    titles: [title('PPSA00001'), title('PPSA00002'), title('PPSA00003')],
    adapters: byType(flaky, official),
    state,
  });

  const result = await env.refresher.start();

  assert.equal(flaky.calls.length, 3); // one failure does not stop the source
  assert.deepEqual(result, {done: 6, failedSources: ['prospero', 'flaky'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(env.state().titles.PPSA00002.flaky, {checkedAt: T0, okAt: T0 - 2 * HOUR, releases: [release('01.000.000')], error: 'status 500'});
  assert.deepEqual(env.state().titles.PPSA00002.prospero, {checkedAt: T0, okAt: T0 - 2 * HOUR, patches: [patch('01.000.000')], error: 'no page key'});
  assert.deepEqual(env.state().titles.PPSA00001.flaky, {checkedAt: T0, okAt: T0, releases: [release('01.002.000')]});
  assert.deepEqual(env.state().titles.PPSA00001.prospero, {checkedAt: T0, okAt: 0, error: 'no page key'}); // nothing cached before
  assert.deepEqual(env.state().titles.PPSA00003.flaky, {checkedAt: T0, okAt: T0, releases: [release('01.002.000')]});
  // the source stays marked for this run although later titles answered
  assert.deepEqual(env.state().sources.flaky, {lastOk: T0, lastTry: T0, etag: null, error: 'status 500', gaveUp: false});
  // three failures in a row: given up
  assert.deepEqual(env.state().sources.prospero, {lastOk: 0, lastTry: T0, etag: null, error: 'no page key', gaveUp: true});
});

test('run (Review Focus 2): after 3 consecutive format failures the rest of that source is skipped', async () => {
  const ids = titleIds(6);
  const broken = titleAdapter('broken', () => Promise.reject(new SourceFormatError('unexpected patches shape')));
  const good = titleAdapter('good', () => ({releases: []}));
  const env = setup({sources: [source('broken', 'broken'), source('good', 'good')], titles: ids.map(id => title(id)), adapters: byType(broken, good)});

  const result = await env.refresher.start();

  assert.equal(broken.calls.length, 3);
  assert.equal(good.calls.length, 6);
  assert.deepEqual(result, {done: 9, failedSources: ['broken'], slowed: [], retried: 0, serial: false});
  for (const id of ids.slice(0, 3)) assert.deepEqual(env.state().titles[id].broken, {checkedAt: T0, okAt: 0, error: 'unexpected patches shape'});
  for (const id of ids.slice(3)) assert.equal(env.state().titles[id].broken, undefined);
  assert.deepEqual(env.progress[env.progress.length - 1], [9, 9]);
  assert.equal(env.state().sources.broken.gaveUp, true);
  assert.equal(env.state().sources.good.gaveUp, false);
});

test('run: a success in between starts the count of consecutive failures again', async () => {
  const ids = titleIds(8);
  const outcome = ['bad', 'bad', 'ok', 'bad', 'bad', 'bad', 'ok', 'ok'];
  const flaky = titleAdapter('flaky', (src, http, installed) => {
    if (outcome[ids.indexOf(installed.titleId)] === 'bad') throw new SourceFormatError('status 403');
    return {releases: []};
  });
  const env = setup({sources: [source('flaky', 'flaky')], titles: ids.map(id => title(id)), adapters: byType(flaky)});

  const result = await env.refresher.start();

  assert.equal(flaky.calls.length, 6); // stops after the 4th to 6th title failed in a row
  assert.deepEqual(result, {done: 6, failedSources: ['flaky'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(Object.keys(env.state().titles), ids.slice(0, 6));
});

test('run: an adapter throwing a plain TypeError is treated like SourceFormatError; the run continues', async () => {
  const long = 'x'.repeat(300);
  const buggy = titleAdapter('buggy', (src, http, installed) => {
    if (installed.titleId === 'PPSA00001') return null.releases; // TypeError
    if (installed.titleId === 'PPSA00002') throw new TypeError(long);
    return {releases: [release('01.000.000')]};
  });
  const catalog = catalogAdapter('cat', () => {
    throw new TypeError('boom');
  });
  const state = {...emptyState(), titles: {PPSA00001: {buggy: {checkedAt: T0 - 2 * HOUR, releases: [release('00.900.000')]}}}};
  const env = setup({
    sources: [source('blackbox', 'cat'), source('buggy', 'buggy')],
    titles: titleIds(3).map(id => title(id)),
    adapters: byType(buggy, catalog),
    state,
  });

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 4, failedSources: ['blackbox', 'buggy'], slowed: [], retried: 0, serial: false});
  assert.equal(env.state().sources.blackbox.error, 'boom');
  assert.deepEqual(env.state().titles.PPSA00002.buggy, {checkedAt: T0, okAt: 0, error: 'x'.repeat(120)});
  assert.deepEqual(env.state().titles.PPSA00003.buggy, {checkedAt: T0, okAt: T0, releases: [release('01.000.000')]});
  const first = env.state().titles.PPSA00001.buggy;
  assert.deepEqual(first.releases, [release('00.900.000')]);
  assert.equal(typeof first.error, 'string');
  assert.ok(first.error.length > 0 && first.error.length <= 120);
  assert.ok(!first.error.includes('\n')); // a message, never a stack
});

test('run: an answer of the wrong shape counts as a failure, cached data stays', async () => {
  const odd = titleAdapter('odd', () => ({something: 'else'}));
  const catalog = catalogAdapter('cat', () => ({etag: 'W/"v9"', byTitle: 'nope'}));
  const state = {
    ...emptyState(),
    catalogs: {blackbox: {PPSA00001: [release('01.000.000')]}},
    titles: {PPSA00001: {odd: {checkedAt: T0 - 2 * HOUR, releases: [release('01.000.000')]}}},
  };
  const env = setup({sources: [source('blackbox', 'cat'), source('odd', 'odd')], titles: [title('PPSA00001')], adapters: byType(odd, catalog), state});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 2, failedSources: ['blackbox', 'odd'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.000.000')]}});
  assert.deepEqual(env.state().titles.PPSA00001.odd.releases, [release('01.000.000')]);
  assert.equal(typeof env.state().titles.PPSA00001.odd.error, 'string');
  assert.equal(typeof env.state().sources.blackbox.error, 'string');
});

test('run: stored error text is short and never carries a link', async () => {
  const errors = {
    PPSA00001: new Error('GET https://example.invalid/secret?key=1 failed'),
    PPSA00002: new Error(''),
    PPSA00003: 'just a string',
  };
  const adapters = byType(
    titleAdapter('a', (src, http, installed) => {
      throw errors[installed.titleId];
    }),
  );
  const env = setup({sources: [source('a', 'a')], titles: titleIds(3).map(id => title(id)), adapters});

  await env.refresher.start();

  const text = JSON.stringify(env.state());
  assert.ok(!text.includes('example.invalid'));
  assert.ok(!text.includes('://'));
  assert.equal(env.state().titles.PPSA00003.a.error, 'just a string');
  for (const id of titleIds(3)) {
    const {error} = env.state().titles[id].a;
    assert.ok(typeof error === 'string' && error.length > 0 && error.length <= 120);
  }
});

test('run: a failed title check is not tried again before the interval; force tries it', async () => {
  const clock = createFakeClock(T0);
  let failing = true;
  const flaky = titleAdapter('flaky', () => {
    if (failing) throw new SourceFormatError('status 503');
    return {releases: [release('01.000.000')]};
  });
  const env = setup({sources: [source('flaky', 'flaky')], titles: [title('PPSA00001')], adapters: byType(flaky), clock});

  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: ['flaky'], slowed: [], retried: 0, serial: false});
  await clock.advance(59 * MINUTE);
  assert.deepEqual(await env.refresher.start(), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(flaky.calls.length, 1);
  assert.equal(env.state().sources.flaky.error, 'status 503'); // still marked: nothing new is known
  assert.equal(env.saved.length, 1); // the idle run wrote nothing
  assert.equal(env.published.length, 1);

  failing = false;
  assert.deepEqual(await env.refresher.start({force: true}), {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(flaky.calls.length, 2);
  assert.deepEqual(env.state().titles.PPSA00001.flaky, {checkedAt: T0 + 59 * MINUTE, okAt: T0 + 59 * MINUTE, releases: [release('01.000.000')]});
  assert.deepEqual(env.state().sources.flaky, {lastOk: T0 + 59 * MINUTE, lastTry: T0 + 59 * MINUTE, etag: null, error: null, gaveUp: false});
});

test('run: a failing catalog is not tried again before its interval', async () => {
  const clock = createFakeClock(T0);
  const catalog = catalogAdapter('cat', () => Promise.reject(new HttpError('dead-host', 'skipped')));
  const env = setup({sources: [source('blackbox', 'cat')], titles: [title('PPSA00001')], adapters: byType(catalog), clock});

  await env.refresher.start();
  await clock.advance(59 * MINUTE);
  await env.refresher.start();
  assert.equal(catalog.calls.length, 1);
  await clock.advance(MINUTE);
  await env.refresher.start();
  assert.equal(catalog.calls.length, 2);
  assert.deepEqual(env.state().sources.blackbox, {lastOk: 0, lastTry: T0 + HOUR, etag: null, error: 'dead-host', gaveUp: true});
});

// An answer over maxBytes: the host answered, the answer was unusable.
function tooBig() {
  const error = new HttpError('transport', 'Http.request: response exceeds maxBytes');
  error.hostAnswered = true;
  return error;
}

test('run: an over-size answer fails that one title, the source carries on (review item 7)', async () => {
  const ids = titleIds(5);
  const store = titleAdapter('store', (src, http, installed) => {
    if (installed.titleId === ids[1]) throw tooBig();
    return {releases: [release('01.001.000')]};
  });
  const state = {...emptyState(), titles: {[ids[1]]: {store: {checkedAt: T0 - 2 * HOUR, okAt: T0 - 3 * HOUR, releases: [release('01.000.000')]}}}};
  const env = setup({sources: [source('store', 'store')], titles: ids.map(id => title(id)), adapters: byType(store), state});

  const result = await env.refresher.start();

  assert.equal(store.calls.length, 5); // every title is asked
  assert.deepEqual(result, {done: 5, failedSources: ['store'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(env.state().titles[ids[1]].store, {checkedAt: T0, okAt: T0 - 3 * HOUR, releases: [release('01.000.000')], error: 'transport'});
  for (const id of ids.filter(id => id !== ids[1])) assert.deepEqual(env.state().titles[id].store, {checkedAt: T0, okAt: T0, releases: [release('01.001.000')]});
  assert.deepEqual(env.state().sources.store, {lastOk: T0, lastTry: T0, etag: null, error: 'transport', gaveUp: false});
  assert.deepEqual(env.progress[env.progress.length - 1], [5, 5]);
});

test('run: over-size answers count toward the three failures in a row; hostAnswered must be true', async () => {
  const ids = titleIds(6);
  const big = titleAdapter('big', () => Promise.reject(tooBig()));
  const env = setup({sources: [source('big', 'big')], titles: ids.map(id => title(id)), adapters: byType(big)});

  assert.deepEqual(await env.refresher.start(), {done: 3, failedSources: ['big'], slowed: [], retried: 0, serial: false});
  assert.equal(big.calls.length, 3);
  assert.deepEqual(env.state().sources.big, {lastOk: 0, lastTry: T0, etag: null, error: 'transport', gaveUp: true});

  // anything but true is a host that did not answer: given up at once
  for (const flag of [false, undefined, 1, 'true']) {
    const dead = titleAdapter('dead', () => {
      const error = new HttpError('transport', 'connection refused');
      if (flag !== undefined) error.hostAnswered = flag;
      throw error;
    });
    const other = setup({sources: [source('dead', 'dead')], titles: ids.map(id => title(id)), adapters: byType(dead)});
    assert.deepEqual(await other.refresher.start(), {done: 1, failedSources: ['dead'], slowed: [], retried: 0, serial: false}, String(flag));
    assert.equal(dead.calls.length, 1);
    assert.equal(other.state().sources.dead.gaveUp, true);
  }
});

test('run: an over-size catalog answer is a source error without giving the source up', async () => {
  const catalog = catalogAdapter('cat', () => Promise.reject(tooBig()));
  const state = {...emptyState(), sources: {blackbox: health({etag: 'W/"v1"'})}, catalogs: {blackbox: {PPSA00001: [release('01.001.000')]}}};
  const env = setup({sources: [source('blackbox', 'cat')], titles: [title('PPSA00001')], adapters: byType(catalog), state});

  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: ['blackbox'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(env.state().sources.blackbox, {lastOk: T0 - 2 * HOUR, lastTry: T0, etag: 'W/"v1"', error: 'transport', gaveUp: false});
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.001.000')]}});
});

for (const status of ['status 429', 'status 503']) {
  test(`run: "${status}" from an adapter gives the source up at once for the run`, async () => {
    const ids = titleIds(5);
    const clock = createFakeClock(T0);
    let throttling = true;
    const busy = titleAdapter('busy', (src, http, installed) => {
      if (throttling && installed.titleId === ids[1]) throw new SourceFormatError(status);
      return {releases: [release('01.001.000')]};
    });
    const good = titleAdapter('good', () => ({releases: []}));
    const state = {...emptyState(), titles: {[ids[1]]: {busy: {checkedAt: T0 - 2 * HOUR, okAt: T0 - 2 * HOUR, releases: [release('01.000.000')]}}}};
    const env = setup({sources: [source('busy', 'busy'), source('good', 'good')], titles: ids.map(id => title(id)), adapters: byType(busy, good), state, clock});

    const result = await env.refresher.start();

    // never-checked titles come first; the cached one is the last busy job to start, so order it explicitly
    assert.deepEqual(busy.calls.map(call => call.title.titleId), [ids[0], ids[2], ids[3], ids[4], ids[1]]);
    assert.deepEqual(result, {done: 10, failedSources: ['busy'], slowed: [], retried: 0, serial: false});
    assert.deepEqual(env.state().sources.busy, {lastOk: T0, lastTry: T0, etag: null, error: status, gaveUp: true});
    assert.deepEqual(env.state().titles[ids[1]].busy, {checkedAt: T0, okAt: T0 - 2 * HOUR, releases: [release('01.000.000')], error: status});
    assert.equal(good.calls.length, 5);

    // left alone until the interval has passed, like a dead host
    await clock.advance(MINUTE);
    assert.deepEqual(await env.refresher.start({titleId: ids[1]}), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
    throttling = false;
    await clock.advance(59 * MINUTE);
    assert.deepEqual(await env.refresher.start(), {done: 10, failedSources: [], slowed: [], retried: 0, serial: false});
    assert.equal(env.state().sources.busy.gaveUp, false);
  });

  test(`run: "${status}" on the first job skips every other job of that source`, async () => {
    const ids = titleIds(5);
    const busy = titleAdapter('busy', () => Promise.reject(new SourceFormatError(status)));
    const catalog = catalogAdapter('cat', () => Promise.reject(new SourceFormatError(status)));
    const env = setup({sources: [source('busy', 'busy'), source('blackbox', 'cat')], titles: ids.map(id => title(id)), adapters: byType(busy, catalog)});

    assert.deepEqual(await env.refresher.start(), {done: 2, failedSources: ['blackbox', 'busy'], slowed: [], retried: 0, serial: false});
    assert.equal(busy.calls.length, 1); // 5 planned, 1 tried
    assert.deepEqual(env.progress, [[1, 6], [2, 2]]);
    assert.deepEqual(env.state().sources.busy, {lastOk: 0, lastTry: T0, etag: null, error: status, gaveUp: true});
    assert.deepEqual(env.state().sources.blackbox, {lastOk: 0, lastTry: T0, etag: null, error: status, gaveUp: true});
    assert.deepEqual(env.state().titles, {[ids[0]]: {busy: {checkedAt: T0, okAt: 0, error: status}}});
  });
}

test('run: only the exact texts "status 429" and "status 503" back off at once', async () => {
  for (const message of ['status 500', 'status 403', 'status 5030', 'status 503 ', 'Status 503', 'got status 429']) {
    const ids = titleIds(5);
    const shaky = titleAdapter('shaky', (src, http, installed) => {
      if (installed.titleId === ids[0]) throw new SourceFormatError(message);
      return {releases: []};
    });
    const env = setup({sources: [source('shaky', 'shaky')], titles: ids.map(id => title(id)), adapters: byType(shaky)});

    assert.deepEqual(await env.refresher.start(), {done: 5, failedSources: ['shaky'], slowed: [], retried: 0, serial: false}, message);
    assert.equal(shaky.calls.length, 5, message);
    assert.equal(env.state().sources.shaky.gaveUp, false, message);
  }
});

test('run: okAt is the time of the last successful check and survives failed ones (review item 4)', async () => {
  const clock = createFakeClock(T0);
  let failing = false;
  const flaky = titleAdapter('flaky', () => {
    if (failing) throw new SourceFormatError('status 403');
    return {releases: [release('01.000.000')]};
  });
  const official = titleAdapter('official', () => {
    if (failing) throw new HttpError('timeout', 'gave up');
    return {patches: [patch('01.000.000')]};
  }, {kind: 'official'});
  const env = setup({sources: [source('flaky', 'flaky'), source('prospero', 'official')], titles: [title('PPSA00001')], adapters: byType(flaky, official), clock});
  const entries = () => env.state().titles.PPSA00001;

  await env.refresher.start();
  assert.deepEqual(entries().flaky, {checkedAt: T0, okAt: T0, releases: [release('01.000.000')]});
  assert.deepEqual(entries().prospero, {checkedAt: T0, okAt: T0, patches: [patch('01.000.000')]});

  failing = true;
  await clock.advance(HOUR);
  await env.refresher.start();
  assert.deepEqual(entries().flaky, {checkedAt: T0 + HOUR, okAt: T0, releases: [release('01.000.000')], error: 'status 403'});
  assert.deepEqual(entries().prospero, {checkedAt: T0 + HOUR, okAt: T0, patches: [patch('01.000.000')], error: 'timeout'});

  await clock.advance(HOUR); // a second failure in a row: still the time of the last good answer
  await env.refresher.start();
  assert.deepEqual(entries().flaky, {checkedAt: T0 + 2 * HOUR, okAt: T0, releases: [release('01.000.000')], error: 'status 403'});
  assert.equal(entries().prospero.okAt, T0);
  assert.deepEqual(env.onDisk(), env.state());

  failing = false;
  await clock.advance(HOUR);
  await env.refresher.start();
  assert.deepEqual(entries().flaky, {checkedAt: T0 + 3 * HOUR, okAt: T0 + 3 * HOUR, releases: [release('01.000.000')]});
  assert.deepEqual(entries().prospero, {checkedAt: T0 + 3 * HOUR, okAt: T0 + 3 * HOUR, patches: [patch('01.000.000')]});
});

test('run: okAt of a failed check for entries written before okAt existed, and for odd ones', async () => {
  const old = [release('01.000.000')];
  const state = {
    ...emptyState(),
    titles: {
      PPSA00001: {a: {checkedAt: T0 - 2 * HOUR, releases: old}}, // old format, good: it succeeded when it was checked
      PPSA00002: {a: {checkedAt: T0 - 2 * HOUR, releases: old, error: 'timeout'}}, // old format, failing: last success unknown
      PPSA00003: {a: {checkedAt: T0 - 2 * HOUR, okAt: 'soon', releases: old, error: 'timeout'}},
      PPSA00004: {b: {checkedAt: T0 - 2 * HOUR, okAt: -5, releases: old}},
      PPSA00005: {b: 'junk'},
    },
  };
  // fails for the cached entries only, so no source is given up before they are tried
  const picky = titleAdapter('picky', (src, http, installed) => {
    if (own(state.titles[installed.titleId], src.id) !== undefined) throw new SourceFormatError('answer is not JSON');
    return {releases: []};
  });
  const env = setup({
    sources: [source('a', 'picky'), source('b', 'picky')],
    titles: titleIds(5).map(id => title(id)),
    adapters: byType(picky),
    state,
  });

  // (source a meets its cached entries first now that both sources are asked at the same time)
  assert.deepEqual(await env.refresher.start({force: true}), {done: 10, failedSources: ['a', 'b'], slowed: [], retried: 0, serial: false});

  const titles = env.state().titles;
  assert.deepEqual(titles.PPSA00001.a, {checkedAt: T0, okAt: T0 - 2 * HOUR, releases: old, error: 'answer is not JSON'});
  assert.deepEqual(titles.PPSA00002.a, {checkedAt: T0, okAt: 0, releases: old, error: 'answer is not JSON'});
  assert.deepEqual(titles.PPSA00003.a, {checkedAt: T0, okAt: 0, releases: old, error: 'answer is not JSON'});
  assert.deepEqual(titles.PPSA00004.b, {checkedAt: T0, okAt: T0 - 2 * HOUR, releases: old, error: 'answer is not JSON'});
  assert.deepEqual(titles.PPSA00005.b, {checkedAt: T0, okAt: 0, error: 'answer is not JSON'});
});

test('run: titleId refreshes one game', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  const env = setup({sources: [source('overdrive', 'store')], titles: titleIds(3).map(id => title(id)), adapters: byType(store)});

  const result = await env.refresher.start({force: true, titleId: 'PPSA00002'});

  assert.deepEqual(result, {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(Object.keys(env.state().titles), ['PPSA00002']);
});

// ---------------------------------------------------------------- run: several jobs at once

// A title adapter whose answers the test gives: every call waits until it is answered or failed.
function gatedAdapter(type, options) {
  const waiting = new Map(); // titleId → deferred
  const adapter = titleAdapter(type, (src, http, installed) => {
    assert.ok(!waiting.has(installed.titleId), `${type}: ${installed.titleId} asked twice at once`);
    const gate = deferred();
    waiting.set(installed.titleId, gate);
    adapter.peak = Math.max(adapter.peak, waiting.size);
    return gate.promise;
  }, options);
  const take = titleId => {
    const gate = waiting.get(titleId);
    assert.ok(gate, `${type}: ${titleId} is not being asked`);
    waiting.delete(titleId);
    return gate;
  };
  adapter.peak = 0;
  adapter.waiting = () => [...waiting.keys()];
  adapter.answer = (titleId, value = {releases: [release('01.001.000')]}) => take(titleId).resolve(value);
  adapter.fail = (titleId, error) => take(titleId).reject(error);
  return adapter;
}

// A fake http that only notes what the refresher asks of it.
function fakeHttp() {
  return {resets: 0, slowed: [], resetRun() { this.resets += 1; }, slowDown(host) { this.slowed.push(host); }};
}

test('lanes: every source works at once, one job first and two at a time once it has answered', async () => {
  const ids = titleIds(6);
  const a = gatedAdapter('a');
  const b = gatedAdapter('b');
  const gate = deferred();
  const catalog = catalogAdapter('cat', () => gate.promise);
  const env = setup({sources: [source('a', 'a'), source('blackbox', 'cat'), source('b', 'b')], titles: ids.map(id => title(id)), adapters: byType(a, b, catalog)});
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await env.clock.advance(0);

  // all three sources are asked at the same time: one job each, to see that the source answers
  assert.equal(catalog.calls.length, 1);
  assert.deepEqual(a.waiting(), [ids[0]]);
  assert.deepEqual(b.waiting(), [ids[0]]);
  assert.deepEqual(env.progress, []);

  a.answer(ids[0]);
  await env.clock.advance(0);
  assert.deepEqual(a.waiting(), [ids[1], ids[2]]); // it answered: two at a time from here on
  assert.deepEqual(b.waiting(), [ids[0]]); // b still waits for its first answer; a does not wait for b
  assert.deepEqual(env.progress, [[1, 13]]);

  a.answer(ids[2]); // answers come in any order: each one makes room for the next job
  await env.clock.advance(0);
  assert.deepEqual(a.waiting(), [ids[1], ids[3]]);
  a.answer(ids[3]);
  a.answer(ids[1]);
  await env.clock.advance(0);
  assert.deepEqual(a.waiting(), [ids[4], ids[5]]);
  a.answer(ids[4]);
  a.answer(ids[5]);
  await env.clock.advance(0);
  assert.deepEqual(a.waiting(), []);
  assert.equal(result, null); // the other lanes are still at work
  assert.deepEqual(Object.keys(env.state().titles).sort(), ids);

  gate.resolve({etag: null, byTitle: {}});
  b.answer(ids[0]);
  await env.clock.advance(0);
  for (const id of ids.slice(1)) {
    assert.ok(b.waiting().length <= 2);
    b.answer(id);
    await env.clock.advance(0);
  }
  assert.deepEqual(result, {done: 13, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(a.peak, 2);
  assert.equal(b.peak, 2);
  assert.equal(a.calls.length, 6);
  assert.deepEqual(env.progress, Array.from({length: 13}, (_, i) => [i + 1, 13]));
  assert.equal(env.published.length, 13);
  for (const id of ids) assert.deepEqual(Object.keys(env.state().titles[id]).sort(), ['a', 'b']);
  assert.deepEqual(env.onDisk(), env.state());
});

test('lanes: answers in any order lose no writes and give the state of a run that takes one job after the other', async () => {
  const ids = titleIds(4);
  const old = [release('00.900.000')];
  // order: which of the waiting answers comes next; null answers every job at once, in the planned order
  async function runWith(order) {
    const waiting = [];
    const log = [];
    const answer = (key, value) => {
      if (order === null) return value();
      return new Promise((resolve, reject) => waiting.push({key, settle() {
        log.push(key);
        try { resolve(value()); } catch (error) { reject(error); }
      }}));
    };
    const overdrive = titleAdapter('store', (src, http, installed) => answer(`overdrive ${installed.titleId}`, () => ({releases: [release('01.005.000')]})));
    const flaky = titleAdapter('flaky', (src, http, installed) => answer(`flaky ${installed.titleId}`, () => {
      if (installed.titleId === ids[1]) throw new SourceFormatError('answer is not JSON');
      return {releases: [release('01.002.000')]};
    }));
    const prospero = titleAdapter('official', (src, http, installed) => answer(`prospero ${installed.titleId}`, () => ({patches: [patch('01.006.000')]})), {kind: 'official'});
    const catalog = catalogAdapter('cat', () => answer('blackbox', () => ({etag: 'W/"v2"', byTitle: Object.fromEntries(ids.map(id => [id, [release('01.004.000')]]))})));
    const state = {
      ...emptyState(),
      sources: {flaky: health()},
      titles: {[ids[1]]: {flaky: {checkedAt: T0 - 2 * HOUR, okAt: T0 - 2 * HOUR, releases: old}}, [ids[2]]: {flaky: {checkedAt: T0 - 3 * HOUR, okAt: T0 - 3 * HOUR, releases: old}}},
    };
    const env = setup({
      sources: [source('overdrive', 'store'), source('blackbox', 'cat'), source('flaky', 'flaky'), source('prospero', 'official')],
      titles: ids.map(id => title(id)),
      adapters: byType(overdrive, flaky, prospero, catalog),
      state,
    });
    let result = null;
    env.refresher.start().then(value => { result = value; });
    await env.clock.advance(0);
    while (result === null) {
      assert.ok(waiting.length > 0, 'the run waits for nothing and is not done');
      order(waiting).settle();
      await env.clock.advance(0);
    }
    return {result, state: env.state(), onDisk: env.onDisk(), log, progress: env.progress};
  }

  const serial = await runWith(null);
  assert.deepEqual(serial.result, {done: 13, failedSources: ['flaky'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(serial.state.titles[ids[1]].flaky, {checkedAt: T0, okAt: T0 - 2 * HOUR, releases: old, error: 'answer is not JSON'});
  assert.deepEqual(serial.state.sources.flaky, {lastOk: T0, lastTry: T0, etag: null, error: 'answer is not JSON', gaveUp: false});

  let seed = 11;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  const orders = {
    'first asked, first answered': waiting => waiting.shift(),
    'last asked, first answered': waiting => waiting.pop(),
    'official before store': waiting => waiting.splice(Math.max(0, waiting.findIndex(job => job.key.startsWith('prospero'))), 1)[0],
    'store before official': waiting => waiting.splice(Math.max(0, waiting.findIndex(job => job.key.startsWith('overdrive'))), 1)[0],
    'catalog last': waiting => waiting.splice(waiting.length > 1 && waiting[0].key === 'blackbox' ? 1 : 0, 1)[0],
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [`random ${n}`, waiting => waiting.splice(random() % waiting.length, 1)[0]])),
  };
  const logs = new Set();
  for (const [name, order] of Object.entries(orders)) {
    const run = await runWith(order);
    assert.deepEqual(run.result, serial.result, name);
    assert.deepEqual(run.state, serial.state, name);
    assert.deepEqual(run.onDisk, serial.state, name);
    assert.deepEqual(run.progress, serial.progress, name);
    logs.add(run.log.join(','));
    // both orders for one title really happened
    const before = (first, second) => run.log.indexOf(first) < run.log.indexOf(second);
    if (name === 'official before store') assert.ok(before(`prospero ${ids[3]}`, `overdrive ${ids[3]}`));
    if (name === 'store before official') assert.ok(before(`overdrive ${ids[3]}`, `prospero ${ids[3]}`));
  }
  assert.ok(logs.size >= 8, `${logs.size} different orders`);
});

test('lanes: a source that is given up with a job under way: nothing more is started, the job under way is recorded', async () => {
  for (const ending of ['answers', 'fails']) {
    const ids = titleIds(7);
    const store = gatedAdapter('store');
    const good = titleAdapter('good', () => ({releases: []}));
    const env = setup({sources: [source('store', 'store'), source('good', 'good')], titles: ids.map(id => title(id)), adapters: byType(store, good)});
    let result = null;
    env.refresher.start().then(value => { result = value; });
    await env.clock.advance(0);
    store.answer(ids[0]);
    await env.clock.advance(0);
    assert.deepEqual(store.waiting(), [ids[1], ids[2]]);
    assert.deepEqual(env.progress[env.progress.length - 1], [8, 14]); // 7 good, 1 store

    await env.clock.advance(5000);
    store.fail(ids[1], new HttpError('timeout', 'no answer'));
    await env.clock.advance(0);
    // given up: the four jobs not started are taken off the total, once; the one under way stays on it
    assert.deepEqual(env.progress[env.progress.length - 1], [9, 10]);
    assert.deepEqual(store.waiting(), [ids[2]]);
    assert.equal(result, null);
    assert.deepEqual(env.state().sources.store, {lastOk: T0, lastTry: T0 + 5000, etag: null, error: 'timeout', gaveUp: true});

    await env.clock.advance(1000);
    if (ending === 'answers') store.answer(ids[2]);
    else store.fail(ids[2], new HttpError('dead-host', 'skipped'));
    await env.clock.advance(0);

    assert.deepEqual(result, {done: 10, failedSources: ['store'], slowed: [], retried: 0, serial: false}, ending);
    assert.deepEqual(env.progress[env.progress.length - 1], [10, 10]);
    assert.equal(store.calls.length, 3);
    assert.deepEqual(env.state().titles[ids[1]].store, {checkedAt: T0 + 5000, okAt: 0, error: 'timeout'});
    // the source stays given up, with the reason it was given up for, whatever the last job brought
    if (ending === 'answers') {
      assert.deepEqual(env.state().titles[ids[2]].store, {checkedAt: T0 + 6000, okAt: T0 + 6000, releases: [release('01.001.000')]});
      assert.deepEqual(env.state().sources.store, {lastOk: T0 + 6000, lastTry: T0 + 6000, etag: null, error: 'timeout', gaveUp: true});
    } else {
      assert.deepEqual(env.state().titles[ids[2]].store, {checkedAt: T0 + 6000, okAt: 0, error: 'dead-host'});
      assert.deepEqual(env.state().sources.store, {lastOk: T0, lastTry: T0 + 6000, etag: null, error: 'timeout', gaveUp: true});
    }
    for (const id of ids.slice(3)) assert.equal(env.state().titles[id].store, undefined);
    assert.deepEqual(env.onDisk(), env.state());
    // left alone on the next run, like any source that was given up
    assert.deepEqual(await env.refresher.start(), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  }
});

test('lanes: three failures in a row are counted in the order the answers come', async () => {
  const ids = titleIds(9);
  const store = gatedAdapter('store');
  const env = setup({sources: [source('store', 'store')], titles: ids.map(id => title(id)), adapters: byType(store)});
  const bad = () => new SourceFormatError('answer is not JSON');
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await env.clock.advance(0);
  store.answer(ids[0]);
  await env.clock.advance(0);
  assert.deepEqual(store.waiting(), [ids[1], ids[2]]);

  store.fail(ids[2], bad()); // one failure
  await env.clock.advance(0);
  assert.deepEqual(store.waiting(), [ids[1]]); // after a failure the source is asked one job at a time
  store.answer(ids[1]); // a good answer after it: the count starts again
  await env.clock.advance(0);
  assert.deepEqual(store.waiting(), [ids[3], ids[4]]);
  store.fail(ids[4], bad());
  store.fail(ids[3], bad());
  await env.clock.advance(0);
  assert.deepEqual(store.waiting(), [ids[5]]); // two in a row: one more decides
  assert.equal(env.state().sources.store.gaveUp, false);
  store.fail(ids[5], bad());
  await env.clock.advance(0);

  assert.deepEqual(result, {done: 6, failedSources: ['store'], slowed: [], retried: 0, serial: false});
  assert.equal(store.calls.length, 6);
  assert.equal(env.state().sources.store.gaveUp, true);
  assert.deepEqual(env.progress[env.progress.length - 1], [6, 6]);
  assert.deepEqual(Object.keys(env.state().titles).sort(), ids.slice(0, 6));
});

for (const status of ['status 429', 'status 503']) {
  test(`back-off: the first "${status}" slows the host down and the job is tried once more`, async () => {
    const ids = titleIds(5);
    const http = fakeHttp();
    const busy = gatedAdapter('busy');
    const env = setup({sources: [source('busy', 'busy', {url: 'https://Busy.example/wp-json?x=1'})], titles: ids.map(id => title(id)), adapters: byType(busy), http});
    let result = null;
    env.refresher.start().then(value => { result = value; });
    await env.clock.advance(0);
    busy.answer(ids[0]);
    await env.clock.advance(0);
    assert.deepEqual(busy.waiting(), [ids[1], ids[2]]);

    busy.fail(ids[1], new SourceFormatError(status));
    await env.clock.advance(0);
    assert.deepEqual(http.slowed, ['busy.example']);
    // nothing is recorded: no failed source, no failed entry, no progress for that job yet
    assert.deepEqual(env.progress, [[1, 5]]);
    assert.deepEqual(env.state().sources.busy, {lastOk: T0, lastTry: T0, etag: null, error: null, gaveUp: false});
    assert.equal(env.state().titles[ids[1]], undefined);
    assert.deepEqual(busy.waiting(), [ids[2], ids[1]]); // asked again
    assert.equal(busy.calls.length, 4);

    busy.answer(ids[1]);
    busy.answer(ids[2]);
    await env.clock.advance(0);
    assert.deepEqual(busy.waiting(), [ids[3]]); // a slowed source is asked one job at a time
    busy.answer(ids[3]);
    await env.clock.advance(0);
    assert.deepEqual(busy.waiting(), [ids[4]]);
    busy.answer(ids[4]);
    await env.clock.advance(0);

    assert.deepEqual(result, {done: 5, failedSources: [], slowed: ['busy.example'], retried: 1, serial: false});
    assert.deepEqual(http.slowed, ['busy.example']);
    assert.equal(busy.calls.length, 6);
    assert.deepEqual(env.progress, [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
    assert.deepEqual(env.state().sources.busy, {lastOk: T0, lastTry: T0, etag: null, error: null, gaveUp: false});
    for (const id of ids) assert.deepEqual(env.state().titles[id].busy, {checkedAt: T0, okAt: T0, releases: [release('01.001.000')]});
  });

  test(`back-off: a second "${status}" after the slow-down gives the source up, as one did before`, async () => {
    const ids = titleIds(5);
    const http = fakeHttp();
    const busy = gatedAdapter('busy');
    const env = setup({sources: [source('busy', 'busy', {url: 'https://busy.example/'})], titles: ids.map(id => title(id)), adapters: byType(busy), http});
    let result = null;
    env.refresher.start().then(value => { result = value; });
    await env.clock.advance(0);
    busy.fail(ids[0], new SourceFormatError(status)); // the very first answer of the run
    await env.clock.advance(0);
    assert.deepEqual(http.slowed, ['busy.example']);
    assert.deepEqual(busy.waiting(), [ids[0]]);
    assert.deepEqual(env.progress, []);

    busy.fail(ids[0], new SourceFormatError(status));
    await env.clock.advance(0);
    assert.deepEqual(result, {done: 1, failedSources: ['busy'], slowed: ['busy.example'], retried: 1, serial: false});
    assert.deepEqual(http.slowed, ['busy.example']); // not asked to slow down twice
    assert.equal(busy.calls.length, 2);
    assert.deepEqual(env.progress, [[1, 1]]);
    assert.deepEqual(env.state().sources.busy, {lastOk: 0, lastTry: T0, etag: null, error: status, gaveUp: true});
    assert.deepEqual(env.state().titles, {[ids[0]]: {busy: {checkedAt: T0, okAt: 0, error: status}}});
  });
}

test('back-off: two jobs under way when the host says "slow down" are both tried again; a later one gives the source up', async () => {
  const ids = titleIds(6);
  const http = fakeHttp();
  const busy = gatedAdapter('busy');
  const env = setup({sources: [source('busy', 'busy', {url: 'https://busy.example/'})], titles: ids.map(id => title(id)), adapters: byType(busy), http});
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await env.clock.advance(0);
  busy.answer(ids[0]);
  await env.clock.advance(0);
  busy.fail(ids[1], new SourceFormatError('status 429'));
  busy.fail(ids[2], new SourceFormatError('status 503')); // sent before the slow-down: part of the same signal
  await env.clock.advance(0);
  assert.deepEqual(http.slowed, ['busy.example']);
  assert.deepEqual(busy.waiting().sort(), [ids[1], ids[2]]);
  assert.deepEqual(env.progress, [[1, 6]]);

  busy.answer(ids[1]);
  busy.answer(ids[2]);
  await env.clock.advance(0);
  assert.deepEqual(busy.waiting(), [ids[3]]);
  busy.fail(ids[3], new SourceFormatError('status 429')); // asked after the slow-down
  await env.clock.advance(0);

  assert.deepEqual(result, {done: 4, failedSources: ['busy'], slowed: ['busy.example'], retried: 2, serial: false});
  assert.equal(busy.calls.length, 6);
  assert.deepEqual(env.progress[env.progress.length - 1], [4, 4]);
  assert.deepEqual(env.state().sources.busy, {lastOk: T0, lastTry: T0, etag: null, error: 'status 429', gaveUp: true});
  assert.deepEqual(env.state().titles[ids[3]].busy, {checkedAt: T0, okAt: 0, error: 'status 429'});
  assert.equal(env.state().titles[ids[4]], undefined);
});

test('back-off: a catalog source is slowed down and asked once more too', async () => {
  const http = fakeHttp();
  const answers = [() => Promise.reject(new SourceFormatError('status 503')), () => ({etag: null, byTitle: {PPSA00001: [release('01.001.000')]}})];
  const catalog = catalogAdapter('cat', () => answers.shift()());
  const env = setup({sources: [source('blackbox', 'cat', {url: 'https://cat.example/catalog.json'})], titles: [title('PPSA00001')], adapters: byType(catalog), http});

  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: [], slowed: ['cat.example'], retried: 1, serial: false});
  assert.deepEqual(http.slowed, ['cat.example']);
  assert.equal(catalog.calls.length, 2);
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.001.000')]}});
  assert.deepEqual(env.progress, [[1, 1]]);
});

test('lanes: a source that needs a newer official patch is asked when the official sources are through; it does not wait for the stores', async () => {
  const ids = titleIds(3);
  const store = gatedAdapter('store');
  const prospero = gatedAdapter('official', {kind: 'official'});
  const crazy = gatedAdapter('notes', {kind: 'notes', needsOfficialNewer: true});
  const state = {...emptyState(), titles: Object.fromEntries(ids.map(id => [id, {prospero: official(['01.055.000'], {checkedAt: T0 - 2 * HOUR})}]))};
  const env = setup({
    sources: [source('crazy', 'notes'), source('overdrive', 'store'), source('prospero', 'official')],
    titles: ids.map(id => title(id)),
    adapters: byType(crazy, store, prospero),
    state,
  });
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await env.clock.advance(0);
  for (const id of ids) {
    assert.deepEqual(crazy.waiting(), []); // an official job is still out
    prospero.answer(id, {patches: [patch('01.055.000')]});
    await env.clock.advance(0);
  }
  // the official source is through: the notes start, though the store has not answered once
  assert.deepEqual(store.waiting(), [ids[0]]);
  assert.deepEqual(crazy.waiting(), [ids[0]]);
  for (const id of ids) {
    crazy.answer(id, {notes: []});
    await env.clock.advance(0);
  }
  assert.equal(result, null, 'the store is still out');
  for (const id of ids) {
    store.answer(id);
    await env.clock.advance(0);
  }
  assert.deepEqual(result, {done: 9, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(crazy.peak, 2);
});

test('lanes: without a job for an official source the notes start with everybody else; an official source given up lets them go', async () => {
  const ids = titleIds(2);
  const store = gatedAdapter('store');
  const crazy = gatedAdapter('notes', {kind: 'notes', needsOfficialNewer: true});
  const cached = Object.fromEntries(ids.map(id => [id, {prospero: official(['01.055.000'], {checkedAt: T0})}]));
  const quiet = setup({
    sources: [source('crazy', 'notes'), source('overdrive', 'store'), source('prospero', 'official')],
    titles: ids.map(id => title(id)),
    adapters: byType(crazy, store, titleAdapter('official', () => ({patches: []}), {kind: 'official'})),
    state: {...emptyState(), titles: cached},
  });
  quiet.refresher.start();
  await quiet.clock.advance(0);
  assert.deepEqual([store.waiting(), crazy.waiting()], [[ids[0]], [ids[0]]]);

  const notes = gatedAdapter('notes', {kind: 'notes', needsOfficialNewer: true});
  const prospero = gatedAdapter('official', {kind: 'official'});
  const old = Object.fromEntries(ids.map(id => [id, {prospero: official(['01.055.000'], {checkedAt: T0 - 2 * HOUR})}]));
  const env = setup({
    sources: [source('crazy', 'notes'), source('prospero', 'official')],
    titles: ids.map(id => title(id)),
    adapters: byType(notes, prospero),
    state: {...emptyState(), titles: old},
  });
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await env.clock.advance(0);
  assert.deepEqual(notes.waiting(), []);
  prospero.fail(ids[0], new HttpError('timeout', 'gave up')); // the official source is given up: its lane is through
  await env.clock.advance(0);
  assert.deepEqual(notes.waiting(), [ids[0]]);
  for (const id of ids) {
    notes.answer(id, {notes: []});
    await env.clock.advance(0);
  }
  assert.deepEqual(result.failedSources, ['prospero']);
  assert.equal(result.done, 3);
});

test('back-off: the host that said "slow down" is the one slowed, also when it is not the host of the source URL', async () => {
  // Like the Sony version files: the source has no URL of its own, every title names its own file.
  // The host refuses whatever comes less than a second after its previous answer.
  const clock = createFakeClock(T0);
  const starts = [];
  let lastAnswer = -Infinity;
  const request = url => {
    const sentAt = clock.now() - T0;
    starts.push({host: hostOf(url), at: sentAt});
    return new Promise(resolve => clock.setTimeout(() => {
      const status = sentAt - lastAnswer < 1000 ? 429 : 200;
      lastAnswer = clock.now() - T0;
      resolve({status, headers: {}, text: async () => 'body'});
    }, 100));
  };
  const http = createHttpClient({request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout});
  const files = titleAdapter('files', async (src, client, installed) => {
    const res = await client.get(installed.versionFileUri);
    if (res.status !== 200) throw new SourceFormatError('status ' + res.status);
    return {patches: [patch('01.020.000')]};
  }, {kind: 'official'});
  const ids = titleIds(4);
  const env = setup({
    sources: [source('official-sony', 'files', {url: ''})],
    titles: ids.map(id => title(id, {versionFileUri: `https://files.example/np/${id}/${id}-ver.xml`})),
    adapters: byType(files),
    http,
    clock,
  });
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await clock.advance(1400);
  // the second request came 150 ms after the first answer and was refused (at 350); from there on
  // the host is asked one request at a time, a full second after its previous answer
  assert.deepEqual(starts.map(start => start.at), [0, 250, 1350]);
  assert.equal(result, null);
  await clock.advance(MINUTE);

  // the run says what happened, by host name: nothing failed, so nothing else would show it
  const {net, ...rest} = result;
  assert.deepEqual(rest, {done: 4, failedSources: [], slowed: ['files.example'], retried: 1, serial: false});
  assert.deepEqual(net, http.stats());
  assert.deepEqual(net, {peakInFlight: 1, requests: 5, busyMs: 500, sumLatencyMs: 500, hosts: {'files.example': {n: 5, avgMs: 100, maxMs: 100, timeouts: 0}}});
  assert.deepEqual(env.state().sources['official-sony'], {lastOk: T0 + 3650, lastTry: T0 + 3650, etag: null, error: null, gaveUp: false});
  for (const id of ids) assert.deepEqual(env.state().titles[id]['official-sony'].patches, [patch('01.020.000')]);
  assert.deepEqual(starts.map(start => start.at), [0, 250, 1350, 2450, 3550]);
  assert.ok(starts.every(start => start.host === 'files.example'));
  assert.deepEqual(http.deadHosts(), []);
});

test('run result: slowed and retried are empty and 0 unless a host said "slow down"; a source without a URL slows no host by name', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  const clean = setup({sources: [source('overdrive', 'store')], titles: titleIds(3).map(id => title(id)), adapters: byType(store), http: fakeHttp()});
  assert.deepEqual(await clean.refresher.start(), {done: 3, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(clean.http.slowed, []);
  assert.deepEqual(await clean.refresher.start(), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});

  // two sources on one host, both told to slow down: the host is named once
  let refuse = 2;
  const busy = titleAdapter('busy', () => {
    if (refuse-- > 0) throw new SourceFormatError('status 429');
    return {releases: []};
  });
  const shared = setup({
    sources: [source('a', 'busy', {url: 'https://Shared.example/a'}), source('b', 'busy', {url: 'https://shared.example/b'})],
    titles: [title('PPSA00001')],
    adapters: byType(busy),
    http: fakeHttp(),
  });
  assert.deepEqual(await shared.refresher.start(), {done: 2, failedSources: [], slowed: ['shared.example'], retried: 2, serial: false});
  // the next run starts from nothing again
  await shared.clock.advance(HOUR);
  assert.deepEqual(await shared.refresher.start(), {done: 2, failedSources: [], slowed: [], retried: 0, serial: false});

  // no URL to take a host from, and a client that does not say which host it was: retried all the same
  refuse = 1;
  const nameless = setup({sources: [source('sony', 'busy', {url: ''})], titles: [title('PPSA00001')], adapters: byType(busy), http: fakeHttp()});
  assert.deepEqual(await nameless.refresher.start(), {done: 1, failedSources: [], slowed: [], retried: 1, serial: false});
  assert.deepEqual(nameless.http.slowed, []);
});

test('a request the http client could not start (kind busy) is one failed title, not a dead source', async () => {
  const ids = titleIds(6);
  const busy = () => new HttpError('busy', 'the request could not be started');
  const store = titleAdapter('store', (src, http, installed) => {
    if (installed.titleId === ids[0]) throw busy();
    return {releases: [release('01.001.000')]};
  });
  const env = setup({sources: [source('store', 'store')], titles: ids.map(id => title(id)), adapters: byType(store)});

  assert.deepEqual(await env.refresher.start(), {done: 6, failedSources: ['store'], slowed: [], retried: 0, serial: false});
  assert.equal(store.calls.length, 6);
  assert.deepEqual(env.state().sources.store, {lastOk: T0, lastTry: T0, etag: null, error: 'busy', gaveUp: false});
  assert.deepEqual(env.state().titles[ids[0]].store, {checkedAt: T0, okAt: 0, error: 'busy'});

  // three in a row give the source up, like any answer that cannot be used
  const never = titleAdapter('never', () => Promise.reject(busy()));
  const other = setup({sources: [source('never', 'never')], titles: ids.map(id => title(id)), adapters: byType(never)});
  assert.deepEqual(await other.refresher.start(), {done: 3, failedSources: ['never'], slowed: [], retried: 0, serial: false});
  assert.equal(never.calls.length, 3);
  assert.equal(other.state().sources.never.gaveUp, true);
});

// ---------------------------------------------------------------- run: a whole cold run over the real http client

// 79 games nobody has checked yet, three sources with the latencies measured on the console:
// a search site at 1400 ms an answer, a patch site with a page and an API call of 230 ms each for
// one game, a file host at 150 ms.
function coldRun(clientOptions) {
  const clock = createFakeClock(T0);
  const ids = titleIds(79);
  const net = {starts: [], inFlight: 0, peak: 0, perHost: new Map(), peakPerHost: new Map(), requests: 0};
  const latency = {'dlps.example': 1400, 'prospero.example': 230, 'overdrive.example': 150};
  const request = url => {
    const host = hostOf(url);
    const count = delta => {
      net.inFlight += delta;
      net.perHost.set(host, (net.perHost.get(host) || 0) + delta);
      net.peak = Math.max(net.peak, net.inFlight);
      net.peakPerHost.set(host, Math.max(net.peakPerHost.get(host) || 0, net.perHost.get(host)));
    };
    net.requests += 1;
    net.starts.push({host, at: clock.now() - T0});
    count(1);
    return new Promise(resolve => clock.setTimeout(() => {
      count(-1);
      resolve({status: 200, headers: {}, text: async () => url});
    }, latency[host]));
  };
  const http = createHttpClient({request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, ...clientOptions});
  const dlps = titleAdapter('dlps', async (src, client, installed) => {
    const res = await client.get(`${src.url}/search?q=${installed.titleId}`);
    return {releases: [{version: 'v01.003', format: 'PKG', region: null, note: res.text.slice(-9)}]};
  });
  const overdrive = titleAdapter('overdrive', async (src, client, installed) => {
    await client.get(`${src.url}/${installed.titleId}.json`);
    return {releases: [release('01.002.000')]};
  });
  const prospero = titleAdapter('prospero', async (src, client, installed) => {
    await client.get(`${src.url}/${installed.titleId}`);
    await client.post(`${src.url}/api/loadpatches`, {body: installed.titleId});
    return {patches: [patch('01.004.000')]};
  }, {kind: 'official'});
  const env = setup({
    sources: [source('dlpsgame', 'dlps', {url: 'https://dlps.example'}), source('official-prospero', 'prospero', {url: 'https://prospero.example'}), source('overdrive', 'overdrive', {url: 'https://overdrive.example'})],
    titles: ids.map(id => title(id)),
    adapters: byType(dlps, overdrive, prospero),
    http,
    clock,
  });
  return {env, clock, net, ids};
}

// A state without its times: what a run found, whenever it found it.
function withoutTimes(state) {
  return JSON.parse(JSON.stringify(state, (key, value) => (['checkedAt', 'okAt', 'lastOk', 'lastTry'].indexOf(key) >= 0 ? 0 : value)));
}

test('cold run, 79 games on three sources: under 75 s instead of over four minutes, and the same state', async () => {
  const {env, clock, net, ids} = coldRun({});
  let took = null;
  let result = null;
  env.refresher.start().then(value => {
    result = value;
    took = clock.now() - T0;
  });
  await clock.advance(10 * MINUTE);

  const {net: wire, ...rest} = result;
  assert.deepEqual(rest, {done: 237, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(net.requests, 4 * 79);
  // the run says what happened on the wire: requests really overlapped
  assert.equal(wire.requests, 4 * 79);
  assert.equal(wire.peakInFlight, 4);
  assert.equal(wire.sumLatencyMs, 79 * (1400 + 230 + 230 + 150));
  assert.ok(wire.busyMs <= took && wire.sumLatencyMs / wire.busyMs > 2.5, `${wire.sumLatencyMs} ms of answers in ${wire.busyMs} ms`);
  assert.deepEqual(wire.hosts['dlps.example'], {n: 79, avgMs: 1400, maxMs: 1400, timeouts: 0});
  assert.ok(took < 75000, `the run took ${took} ms`);
  assert.equal(net.peak, 4);
  assert.equal(net.peakPerHost.get('dlps.example'), 2);
  for (const host of ['dlps.example', 'prospero.example', 'overdrive.example']) {
    assert.ok(net.peakPerHost.get(host) <= 2, host);
    const starts = net.starts.filter(start => start.host === host).map(start => start.at);
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 250, `${host}: starts at ${starts[i - 1]} and ${starts[i]}`);
  }
  assert.deepEqual(env.progress[env.progress.length - 1], [237, 237]);
  assert.equal(env.progress.length, 237);

  // what one request after the other finds (the old client: one in flight, a pause on each host)
  const expected = {
    schema: 1,
    sources: Object.fromEntries(['dlpsgame', 'official-prospero', 'overdrive'].map(id => [id, {lastOk: 0, lastTry: 0, etag: null, error: null, gaveUp: false}])),
    catalogs: {},
    titles: Object.fromEntries(ids.map(id => [id, {
      dlpsgame: {checkedAt: 0, okAt: 0, releases: [{version: 'v01.003', format: 'PKG', region: null, note: id}]},
      'official-prospero': {checkedAt: 0, okAt: 0, patches: [patch('01.004.000')]},
      overdrive: {checkedAt: 0, okAt: 0, releases: [release('01.002.000')]},
    }])),
  };
  assert.deepEqual(withoutTimes(env.state()), expected);
  assert.deepEqual(env.onDisk(), env.state());
  for (const id of ids) {
    for (const entry of Object.values(env.state().titles[id])) assert.ok(entry.checkedAt > T0 && entry.checkedAt <= T0 + took && entry.okAt === entry.checkedAt);
  }

  const serial = coldRun({maxInFlight: 1, maxPerHost: 1, hostStartGapMs: 1000});
  let serialTook = null;
  let serialResult = null;
  serial.env.refresher.start().then(value => {
    serialResult = value;
    serialTook = serial.clock.now() - T0;
  });
  await serial.clock.advance(20 * MINUTE);
  assert.equal(serial.net.peak, 1);
  // made for one at a time: that is not a fall-back, and no two requests overlap
  assert.equal(serialResult.serial, false);
  assert.equal(serialResult.net.peakInFlight, 1);
  assert.equal(serialResult.net.sumLatencyMs, serialResult.net.busyMs);
  assert.deepEqual(withoutTimes(serial.env.state()), expected);
  assert.ok(serialTook > 3 * took, `one at a time: ${serialTook} ms, in lanes: ${took} ms`);
});

for (const W of [4, MAX_IN_FLIGHT]) test(`a native layer that answers one request at a time: no source is lost, the run falls back to one at a time and says so (${W} at once)`, async () => {
  // As seen on the console: W requests "in flight", worked off one by one. A quick request of
  // the official source waits behind slow searches for longer than the client waits for an answer.
  const clock = createFakeClock(T0);
  const latency = {'dlps.example': 8000, 'prospero.example': 230, 'overdrive.example': 150};
  const line = [];
  let serving = null;
  const starts = [];
  const serve = () => {
    if (serving !== null || line.length === 0) return;
    serving = line.shift();
    serving.timer = clock.setTimeout(() => {
      const item = serving;
      serving = null;
      item.resolve({status: 200, headers: {}, text: async () => item.url});
      serve();
    }, latency[hostOf(serving.url)]);
  };
  const request = (url, options) => new Promise((resolve, reject) => {
    const item = {url, resolve, timer: null};
    starts.push({host: hostOf(url), at: clock.now() - T0, alone: serving === null && line.length === 0});
    line.push(item);
    options.signal.addEventListener('abort', () => {
      const at = line.indexOf(item);
      if (at >= 0) line.splice(at, 1);
      else if (serving === item) {
        clock.clearTimeout(item.timer);
        serving = null;
      } else return;
      reject(new Error('Http.request: cancelled'));
      serve();
    });
    serve();
  });
  const http = createHttpClient({request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, maxInFlight: W});
  const dlps = titleAdapter('dlps', async (src, client, installed) => {
    await client.get(`${src.url}/search?q=${installed.titleId}`);
    return {releases: [release('01.003.000')]};
  });
  const overdrive = titleAdapter('overdrive', async (src, client, installed) => {
    await client.get(`${src.url}/${installed.titleId}.json`);
    return {releases: [release('01.002.000')]};
  });
  const prospero = titleAdapter('prospero', async (src, client, installed) => {
    await client.get(`${src.url}/${installed.titleId}`);
    await client.post(`${src.url}/api/loadpatches`, {body: installed.titleId});
    return {patches: [patch('01.004.000')]};
  }, {kind: 'official'});
  const ids = titleIds(5);
  const env = setup({
    sources: [source('dlpsgame', 'dlps', {url: 'https://dlps.example'}), source('official-prospero', 'prospero', {url: 'https://prospero.example'}), source('overdrive', 'overdrive', {url: 'https://overdrive.example'})],
    titles: ids.map(id => title(id)),
    adapters: byType(dlps, overdrive, prospero),
    http,
    clock,
  });
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await clock.advance(10 * MINUTE);

  const {net, ...rest} = result;
  assert.deepEqual(rest, {done: 15, failedSources: [], slowed: [], retried: 0, serial: true});
  assert.deepEqual(http.deadHosts(), []);
  for (const id of ids) {
    assert.deepEqual(env.state().titles[id]['official-prospero'].patches, [patch('01.004.000')], id);
    assert.deepEqual(env.state().titles[id].dlpsgame.releases, [release('01.003.000')], id);
    assert.deepEqual(env.state().titles[id].overdrive.releases, [release('01.002.000')], id);
  }
  for (const id of ['dlpsgame', 'official-prospero', 'overdrive']) assert.equal(env.state().sources[id].error, null, id);
  // some request got no answer in time, and from then on each one is sent alone
  const gaveUp = Object.values(net.hosts).reduce((sum, host) => sum + host.timeouts, 0);
  assert.ok(gaveUp >= 1, JSON.stringify(net));
  assert.equal(net.requests, starts.length);
  assert.equal(net.requests, 4 * 5 + gaveUp);
  assert.equal(net.peakInFlight, Math.min(W, 6)); // three lanes of two
  const firstAlone = starts.findIndex((start, i) => starts.slice(i).every(later => later.alone));
  assert.ok(firstAlone >= 0 && starts.length - firstAlone >= 5, JSON.stringify(starts));
  assert.deepEqual(Object.keys(net.hosts).sort(), ['dlps.example', 'overdrive.example', 'prospero.example']);
});

test('run result: serial and net are what the http client says; a client without them gives serial false and no net', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  const run = extra => {
    const env = setup({sources: [source('overdrive', 'store')], titles: [title('PPSA00001')], adapters: byType(store), http: {...fakeHttp(), ...extra}});
    return env.refresher.start();
  };
  const plain = {done: 1, failedSources: [], slowed: [], retried: 0, serial: false};
  assert.deepEqual(await run({}), plain);
  const net = {peakInFlight: 1, requests: 1, busyMs: 5, sumLatencyMs: 5, hosts: {'a.example': {n: 1, avgMs: 5, maxMs: 5, timeouts: 0}}};
  assert.deepEqual(await run({isSerial: () => true, stats: () => net}), {...plain, serial: true, net});
  assert.deepEqual(await run({isSerial: () => false, stats: () => net}), {...plain, net});
  // odd answers and a client that throws: the run still ends with its own counts
  assert.deepEqual(await run({isSerial: () => 'yes', stats: () => null}), plain);
  assert.deepEqual(await run({isSerial: 'yes', stats: 5}), plain);
  assert.deepEqual(await run({isSerial() { throw new Error('no'); }, stats() { throw new Error('no'); }}), plain);
});

// ---------------------------------------------------------------- run: life cycle

test('start() while running returns the same promise; http.resetRun() once per run', async () => {
  const gate = deferred();
  const slow = titleAdapter('slow', () => gate.promise);
  const env = setup({sources: [source('slow', 'slow')], titles: [title('PPSA00001')], adapters: byType(slow)});

  assert.equal(env.refresher.isRunning(), false);
  const first = env.refresher.start();
  assert.equal(env.refresher.isRunning(), true);
  const second = env.refresher.start({force: true});
  assert.equal(second, first);
  assert.equal(env.http.resets, 1);

  gate.resolve({releases: []});
  assert.deepEqual(await first, {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(env.refresher.isRunning(), false);
  assert.equal(slow.calls.length, 1);
  assert.equal(env.http.resets, 1);

  const third = env.refresher.start({force: true}); // a finished run does not block the next one
  assert.notEqual(third, first);
  assert.deepEqual(await third, {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(env.http.resets, 2);
  assert.equal(slow.calls.length, 2);
  assert.equal(env.refresher.isRunning(), false);
});

test('saveState after every 10 finished jobs and once at the end; onProgress and setState after every job', async () => {
  const ids = titleIds(25);
  const store = titleAdapter('store', () => ({releases: []}));
  const initial = emptyState();
  const env = setup({sources: [source('overdrive', 'store')], titles: ids.map(id => title(id)), adapters: byType(store), state: initial});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 25, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(env.saved.map(state => Object.keys(state.titles).length), [10, 20, 25]);
  assert.deepEqual(env.progress, ids.map((id, i) => [i + 1, 25]));
  // a new top-level object for every job; the state handed in is left alone
  assert.equal(env.published.length, 25);
  assert.equal(new Set(env.published).size, 25);
  assert.ok(!env.published.includes(initial));
  assert.deepEqual(initial, emptyState());
  assert.deepEqual(env.published.map(state => Object.keys(state.titles).length), ids.map((id, i) => i + 1));
  assert.equal(env.state(), env.saved[2]);
  assert.deepEqual(env.onDisk(), env.state());
});

test('saveState: nothing is written twice when the last job was a 10th one', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  const env = setup({sources: [source('overdrive', 'store')], titles: titleIds(20).map(id => title(id)), adapters: byType(store)});

  await env.refresher.start();

  assert.deepEqual(env.saved.map(state => Object.keys(state.titles).length), [10, 20]);
  assert.deepEqual(env.onDisk(), env.state());
});

test('saveState returning false does not stop the run; the end of the run tries once more', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  const env = setup({sources: [source('overdrive', 'store')], titles: titleIds(10).map(id => title(id)), adapters: byType(store)});
  env.fs.failOn('writeFile', `${STATE_FILE}.tmp`);

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 10, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(env.saved.length, 2);
  assert.equal(Object.keys(env.state().titles).length, 10);
});

test('state is pruned to getTitles() before planning', async () => {
  const catalog = catalogAdapter('cat', () => ({notModified: true}));
  const store = titleAdapter('store', () => ({releases: []}));
  const state = {
    ...emptyState(),
    sources: {blackbox: health({etag: 'W/"v1"'})},
    catalogs: {blackbox: {PPSA00001: [release('01.000.000')], PPSA55555: [release('03.000.000')]}},
    titles: {PPSA55555: {overdrive: {checkedAt: T0 - 5 * HOUR, releases: [release('03.000.000')]}}},
  };
  const env = setup({sources: [source('blackbox', 'cat'), source('overdrive', 'store')], titles: [title('PPSA00001')], adapters: byType(catalog, store), state});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 2, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(store.calls.map(call => call.title.titleId), ['PPSA00001']);
  assert.deepEqual(env.state().catalogs, {blackbox: {PPSA00001: [release('01.000.000')]}});
  assert.deepEqual(Object.keys(env.state().titles), ['PPSA00001']);
  for (const published of env.published) assert.ok(!JSON.stringify(published).includes('PPSA55555'));
  assert.ok(!env.fs.readFile(STATE_FILE).includes('PPSA55555'));
});

test('a run with nothing due and nothing to prune writes nothing and publishes nothing', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  const state = {
    ...emptyState(),
    sources: {overdrive: health({lastOk: T0 - MINUTE, lastTry: T0 - MINUTE})},
    titles: {PPSA00001: {overdrive: {checkedAt: T0 - MINUTE, releases: []}}},
  };
  const env = setup({sources: [source('overdrive', 'store')], titles: [title('PPSA00001')], adapters: byType(store), state});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(env.http.resets, 1);
  assert.equal(store.calls.length, 0);
  assert.equal(env.saved.length, 0);
  assert.equal(env.published.length, 0);
  assert.equal(env.progress.length, 0);
  assert.equal(env.state(), state);
});

test('a run that only prunes saves and publishes the pruned state once', async () => {
  const state = {...emptyState(), titles: {PPSA55555: {overdrive: {checkedAt: T0, releases: []}}}};
  const env = setup({titles: [title('PPSA00001')], state});

  const result = await env.refresher.start();

  assert.deepEqual(result, {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(env.published.length, 1);
  assert.equal(env.saved.length, 1);
  assert.deepEqual(env.state(), emptyState());
  assert.deepEqual(env.onDisk(), emptyState());
});

test('an exception outside the adapters ends the run without rejecting; the next start() is a new run', async () => {
  let broken = true;
  const store = titleAdapter('store', () => ({releases: []}));
  const env = setup({
    sources: [source('overdrive', 'store')],
    adapters: byType(store),
    getTitles() {
      if (broken) throw new Error('scan failed');
      return [title('PPSA00001')];
    },
  });

  const first = env.refresher.start();
  assert.deepEqual(await first, {done: 0, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(env.refresher.isRunning(), false);
  assert.equal(env.saved.length, 0);

  assert.deepEqual(await env.refresher.start(null), {done: 0, failedSources: [], slowed: [], retried: 0, serial: false}); // odd arguments do not reject either
  assert.equal(env.refresher.isRunning(), false);

  broken = false;
  assert.deepEqual(await env.refresher.start(), {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(env.http.resets, 3);
  assert.equal(env.refresher.isRunning(), false);
});

test('an exception in the middle of a run keeps and saves what was done', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  const fs = createFakeFs();
  const realStore = createStore(fs);
  let current = emptyState();
  let progressCalls = 0;
  const refresher = createRefresher({
    http: {resetRun() {}},
    adapters: byType(store),
    store: realStore,
    now: () => T0,
    getTitles: () => titleIds(5).map(id => title(id)),
    getSources: () => [source('overdrive', 'store')],
    getState: () => current,
    setState(next) {
      current = next;
    },
    onProgress() {
      progressCalls += 1;
      if (progressCalls === 3) throw new Error('render failed');
    },
  });

  const result = await refresher.start();

  assert.deepEqual(result, {done: 3, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(refresher.isRunning(), false);
  // a fourth job was under way when the third was recorded: its answer is not written any more
  assert.equal(store.calls.length, 4);
  assert.equal(Object.keys(current.titles).length, 3);
  assert.deepEqual(JSON.parse(fs.readFile(STATE_FILE)), current);
});

test('onProgress is optional', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  let current = emptyState();
  const refresher = createRefresher({
    http: {resetRun() {}},
    adapters: byType(store),
    store: createStore(createFakeFs()),
    now: () => T0,
    getTitles: () => [title('PPSA00001')],
    getSources: () => [source('overdrive', 'store')],
    getState: () => current,
    setState(next) {
      current = next;
    },
  });

  assert.deepEqual(await refresher.start(), {done: 1, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(current.titles.PPSA00001.overdrive, {checkedAt: T0, okAt: T0, releases: []});
});

// ---------------------------------------------------------------- review regressions: crawl lanes, switching off

test('crawl: an adapter whose createCrawl throws fails the source for the run; no title is asked and what is stored stays', async () => {
  // Before, the titles were asked without a hint and their stored results and paths were wiped.
  const crawler = titleAdapter('crawler', () => ({releases: []}));
  crawler.createCrawl = () => {
    throw new SourceFormatError('source address must be https and a host name, nothing more');
  };
  const other = titleAdapter('other', () => ({releases: []}));
  const stored = {checkedAt: T0 - 2 * HOUR, okAt: T0 - 2 * HOUR, releases: [release('01.002.000')], path: '/kept/'};
  const state = {...emptyState(), sources: {site: health({seen: {ps5: [1, 2, 3]}})}, titles: {PPSA00001: {site: stored}}};
  const env = setup({
    sources: [source('site', 'crawler'), source('plain', 'other')],
    titles: [title('PPSA00001'), title('PPSA00002')],
    adapters: byType(crawler, other),
    state,
  });
  const result = await env.refresher.start();
  assert.equal(crawler.calls.length, 0);
  assert.deepEqual(result, {done: 2, failedSources: ['site'], slowed: [], retried: 0, serial: false});
  assert.deepEqual(env.progress[env.progress.length - 1], [2, 2]);
  assert.deepEqual(env.state().titles.PPSA00001.site, stored);
  assert.equal('site' in env.state().titles.PPSA00002, false);
  assert.deepEqual(env.state().sources.site, {lastOk: T0 - 2 * HOUR, lastTry: T0, etag: null, error: 'source address must be https and a host name, nothing more', gaveUp: true, seen: {ps5: [1, 2, 3]}});
  assert.deepEqual(env.onDisk().sources.site, env.state().sources.site);
});

test('crawl: a failure about one page does not count towards giving the source up, and leaves the count of the others alone', async () => {
  const ids = titleIds(6);
  const onePage = () => Object.assign(new SourceFormatError('unexpected game page layout'), {onePage: true});
  const crawler = titleAdapter('crawler', (src, http, installed) => {
    if (installed.titleId === ids[5]) return {releases: [release('01.001.000')]};
    throw installed.titleId === ids[4] ? new SourceFormatError('status 500') : onePage();
  });
  const env = setup({sources: [source('site', 'crawler')], titles: ids.map(id => title(id)), adapters: byType(crawler)});
  const result = await env.refresher.start();
  assert.equal(crawler.calls.length, 6, 'four such pages and one real failure in a row: every title was asked');
  assert.deepEqual(result, {done: 6, failedSources: ['site'], slowed: [], retried: 0, serial: false});
  assert.equal(env.state().sources.site.gaveUp, false);
  assert.deepEqual(env.state().titles[ids[0]].site, {checkedAt: T0, okAt: 0, error: 'unexpected game page layout'});
  assert.deepEqual(env.state().titles[ids[5]].site.releases, [release('01.001.000')]);

  // three real failures in a row still give up, with such pages in between or not
  const real = titleAdapter('crawler', (src, http, installed) => {
    throw [ids[1], ids[3]].indexOf(installed.titleId) >= 0 ? onePage() : new SourceFormatError('status 500');
  });
  const second = setup({sources: [source('site', 'crawler')], titles: ids.map(id => title(id)), adapters: byType(real)});
  await second.refresher.start();
  assert.equal(real.calls.length, 5, 'ids 0, 2 and 4 failed for real: given up after the fifth title');
  assert.equal(second.state().sources.site.gaveUp, true);
  assert.equal(second.state().sources.site.error, 'status 500');
});

test('run: a source switched off while the run is under way gets no further job; its lane ends quietly and the others go on', async () => {
  const ids = titleIds(5);
  const a = gatedAdapter('a');
  const b = gatedAdapter('b');
  const sources = [source('one', 'a'), source('two', 'b')];
  const env = setup({sources, titles: ids.map(id => title(id)), adapters: byType(a, b)});
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await env.clock.advance(0);
  a.answer(ids[0]);
  b.answer(ids[0]);
  await env.clock.advance(0);
  assert.deepEqual(a.waiting(), [ids[1], ids[2]]);

  sources[0] = {...sources[0], enabled: false}; // switched off on the Sources screen
  a.answer(ids[1]);
  await env.clock.advance(0);
  assert.deepEqual(a.waiting(), [ids[2]], 'what was under way ends; nothing new is started');
  a.answer(ids[2]);
  await env.clock.advance(0);
  assert.deepEqual(a.waiting(), []);
  while (b.waiting().length > 0) {
    b.answer(b.waiting()[0]);
    await env.clock.advance(0);
  }
  assert.deepEqual(result, {done: 8, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.deepEqual(env.progress[env.progress.length - 1], [8, 8]);
  assert.equal(env.state().sources.one.error, null);
  assert.equal(env.state().sources.one.gaveUp, false);
  assert.deepEqual(Object.keys(env.state().titles).filter(id => 'one' in env.state().titles[id]), ids.slice(0, 3));
});

test('run: a job that was to be asked once more is not, when its source was switched off meanwhile; a source deleted from the list counts as off', async () => {
  const ids = titleIds(3);
  for (const change of [list => { list[0] = {...list[0], enabled: false}; }, list => { list.shift(); }]) {
    const a = gatedAdapter('a');
    const b = gatedAdapter('b');
    const sources = [source('one', 'a'), source('two', 'b')];
    const env = setup({sources, titles: ids.map(id => title(id)), adapters: byType(a, b), http: fakeHttp()});
    let result = null;
    env.refresher.start().then(value => { result = value; });
    await env.clock.advance(0);
    change(sources);
    a.fail(ids[0], new SourceFormatError('status 429')); // "slow down": would be asked again
    await env.clock.advance(0);
    assert.deepEqual(a.waiting(), []);
    while (b.waiting().length > 0) {
      b.answer(b.waiting()[0]);
      await env.clock.advance(0);
    }
    assert.deepEqual({done: result.done, failedSources: result.failedSources}, {done: 3, failedSources: []});
    assert.deepEqual(env.progress[env.progress.length - 1], [3, 3]);
    assert.equal('one' in env.state().sources, false);
  }
});

// ---------------------------------------------------------------- run: host classes and the notes tail

test('lanes: as many jobs at once as the host class allows on its own hosts; the host gets that class for the run', async () => {
  for (const withClient of [true, false]) {
    const ids = titleIds(10);
    const cdn = gatedAdapter('cdn');
    cdn.hostClass = 'cdn';
    const history = gatedAdapter('history');
    history.hostClass = 'patch-history';
    const moved = gatedAdapter('moved');
    moved.hostClass = 'cdn'; // an overdrive source pointed at another site: not a CDN there
    const plain = gatedAdapter('plain');
    const odd = gatedAdapter('odd');
    odd.hostClass = 'no-such-class'; // a class nobody knows: the default
    const paced = gatedAdapter('paced');
    paced.hostClass = 'cdn';
    paced.paceMs = 1000; // a pace wins over any class
    const all = [cdn, history, moved, plain, odd, paced];
    const urls = {
      cdn: 'https://Raw.GitHubUserContent.com/x/{titleId}.json', history: 'https://prosperopatches.com', moved: 'https://mirror.example/{titleId}.json',
      plain: 'https://mirror.example/search?q={titleId}', odd: 'https://odd.example', paced: 'https://raw.githubusercontent.com/paced',
    };
    // the client's answer is what the lane takes; without limitHost the same table decides
    const http = withClient
      ? {...fakeHttp(), limited: [], paced: [], limitHost(host, name) { this.limited.push([host, name]); return hostLimits(name, host); }, pace(host, ms) { this.paced.push([host, ms]); }}
      : fakeHttp();
    const env = setup({
      sources: all.map(adapter => source(adapter.type, adapter.type, {url: urls[adapter.type]})),
      titles: ids.map(id => title(id)),
      adapters: byType(...all),
      http,
    });
    env.refresher.start();
    await env.clock.advance(0);
    for (const adapter of all) assert.equal(adapter.waiting().length, 1, adapter.type);
    for (const adapter of all) adapter.answer(ids[0]);
    await env.clock.advance(0);
    assert.deepEqual(all.map(adapter => adapter.waiting().length), [6, 3, 2, 2, 2, 1], `with limitHost: ${withClient}`);
    if (withClient) {
      assert.deepEqual(http.limited, [['raw.githubusercontent.com', 'cdn'], ['prosperopatches.com', 'patch-history'], ['mirror.example', 'cdn'], ['odd.example', 'no-such-class']]);
      assert.deepEqual(http.paced, [['raw.githubusercontent.com', 1000]]);
    }
    for (const adapter of all) {
      while (adapter.waiting().length > 0) {
        adapter.answer(adapter.waiting()[0]);
        await env.clock.advance(0);
      }
    }
    assert.deepEqual(all.map(adapter => adapter.peak), [6, 3, 2, 2, 2, 1]);
  }
});

test('lanes: the lane takes the width the client gives the host', async () => {
  const ids = titleIds(6);
  const cdn = gatedAdapter('cdn');
  cdn.hostClass = 'cdn';
  const http = {...fakeHttp(), limitHost() { return {inFlight: 4, gapMs: 50}; }};
  const env = setup({sources: [source('cdn', 'cdn', {url: 'https://raw.githubusercontent.com/x'})], titles: ids.map(id => title(id)), adapters: byType(cdn), http});
  env.refresher.start();
  await env.clock.advance(0);
  cdn.answer(ids[0]);
  await env.clock.advance(0);
  assert.equal(cdn.waiting().length, 4);
});

test('a source moved to a site that is not on its class\'s list gets the ordinary limits there, and so does another source on that site', async () => {
  const clock = createFakeClock(T0);
  const net = {starts: [], perHost: new Map(), peakPerHost: new Map()};
  const request = url => {
    const host = hostOf(url);
    const count = delta => {
      net.perHost.set(host, (net.perHost.get(host) || 0) + delta);
      net.peakPerHost.set(host, Math.max(net.peakPerHost.get(host) || 0, net.perHost.get(host)));
    };
    net.starts.push({host, at: clock.now() - T0});
    count(1);
    return new Promise(resolve => clock.setTimeout(() => {
      count(-1);
      resolve({status: 200, headers: {}, text: async () => url});
    }, 1000));
  };
  const http = createHttpClient({request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout});
  const files = type => titleAdapter(type, async (src, client, installed) => {
    await client.get(src.url.split('{titleId}').join(installed.titleId));
    return {releases: []};
  });
  const moved = files('moved');
  moved.hostClass = 'cdn';
  const listed = files('listed');
  listed.hostClass = 'cdn';
  const neighbour = files('neighbour');
  const env = setup({
    sources: [
      source('moved', 'moved', {url: 'https://Mirror.example/releases/{titleId}.json'}),
      source('neighbour', 'neighbour', {url: 'https://mirror.example/other/{titleId}'}),
      source('listed', 'listed', {url: 'https://RAW.githubusercontent.com/x/{titleId}.json'}),
    ],
    titles: titleIds(12).map(id => title(id)),
    adapters: byType(moved, listed, neighbour),
    http,
    clock,
  });
  let result = null;
  env.refresher.start().then(value => { result = value; });
  await clock.advance(10 * MINUTE);
  assert.equal(result.done, 36);
  assert.equal(net.peakPerHost.get('mirror.example'), 2);
  const mirror = net.starts.filter(start => start.host === 'mirror.example').map(start => start.at);
  assert.equal(mirror.length, 24);
  for (let i = 1; i < mirror.length; i++) assert.ok(mirror[i] - mirror[i - 1] >= 250, `${mirror[i - 1]} then ${mirror[i]}`);
  assert.equal(net.peakPerHost.get('raw.githubusercontent.com'), 6);
  assert.deepEqual(http.limits().hosts, {'raw.githubusercontent.com': {inFlight: 6, gapMs: 50}});
});

test('countMainJobs: the planned jobs that count towards the progress are those of sources that are not notes', () => {
  const adapters = byType(titleAdapter('official', () => ({}), {kind: 'official'}), notesAdapter(), titleAdapter('store', () => ({})));
  const sources = [source('crazy', 'notes'), source('prospero', 'official'), source('overdrive', 'store'), source('gone', 'nothing')];
  const jobs = [
    {sourceId: 'prospero', mode: 'title', titleId: 'PPSA00001'},
    {sourceId: 'overdrive', mode: 'title', titleId: 'PPSA00001'},
    {sourceId: 'crazy', mode: 'title', titleId: 'PPSA00001'},
    {sourceId: 'crazy', mode: 'title', titleId: 'PPSA00002'},
  ];
  assert.equal(countMainJobs(jobs, sources, adapters), 2);
  assert.equal(countMainJobs([], sources, adapters), 0);
  assert.equal(countMainJobs(null, null, null), 0);
});

test('run: the progress leaves the notes out; when the rest is through the run says so once, and the notes land after that', async () => {
  const ids = titleIds(3);
  const officialAdapter = gatedAdapter('official', {kind: 'official'});
  const store = gatedAdapter('store');
  const notes = gatedAdapter('notes', {kind: 'notes', needsOfficialNewer: true});
  const state = {...emptyState(), titles: Object.fromEntries(ids.map(id => [id, {prospero: official(['01.055.000'], {checkedAt: T0})}]))};
  const env = setup({
    sources: [source('crazy', 'notes'), source('overdrive', 'store'), source('prospero', 'official', {intervalMinutes: 600})],
    titles: ids.map(id => title(id)),
    adapters: byType(officialAdapter, store, notes),
    state,
    http: fakeHttp(),
  });
  // the official source is fresh: only the store counts, the notes come on top
  let result = null;
  const first = env.refresher.start();
  first.then(value => { result = value; });
  await env.clock.advance(0);
  assert.deepEqual(env.mainDone, []);
  // the store is not through, but the official one has nothing to ask: the notes start already
  assert.deepEqual(notes.waiting(), [ids[0]]);
  store.answer(ids[0]);
  await env.clock.advance(1000);
  notes.answer(ids[0], {notes: [note('01.055.000')]});
  await env.clock.advance(0);
  assert.deepEqual(env.progress, [[1, 3]], 'a notes answer moves no bar');
  while (store.waiting().length > 0) {
    store.answer(store.waiting()[0]);
    await env.clock.advance(0);
  }
  assert.deepEqual(env.progress, [[1, 3], [2, 3], [3, 3]]);
  assert.deepEqual(env.mainDone, [{at: T0 + 1000, notesLeft: true}]);
  // still one run: a second start is that run, and it is not over
  assert.equal(env.refresher.isRunning(), true);
  assert.equal(env.refresher.start({force: true}), first);
  assert.equal(result, null);
  await env.clock.advance(5000);
  while (notes.waiting().length > 0) {
    notes.answer(notes.waiting()[0], {notes: []});
    await env.clock.advance(0);
  }
  assert.deepEqual(result, {done: 6, failedSources: [], slowed: [], retried: 0, serial: false});
  assert.equal(env.refresher.isRunning(), false);
  assert.equal(env.mainDone.length, 1);
  assert.deepEqual(env.progress, [[1, 3], [2, 3], [3, 3]]);
  assert.deepEqual(env.state().titles[ids[0]].crazy.notes, [note('01.055.000')]);
  assert.deepEqual(env.state().titles[ids[2]].crazy, {checkedAt: T0 + 6000, okAt: T0 + 6000, notes: []});
});

test('run: without notes the rest is through when the run is, and a run with notes only is through with the rest at once', async () => {
  const ids = titleIds(2);
  const store = titleAdapter('store', () => ({releases: []}));
  const plain = setup({sources: [source('overdrive', 'store')], titles: ids.map(id => title(id)), adapters: byType(store)});
  let doneAt = null;
  const run = plain.refresher.start().then(value => {
    doneAt = plain.mainDone.length;
    return value;
  });
  assert.deepEqual((await run).done, 2);
  assert.equal(doneAt, 1, 'told before the run resolves');
  assert.deepEqual(plain.mainDone, [{at: T0, notesLeft: false}]);
  // nothing due: told all the same, at once
  await plain.refresher.start();
  assert.deepEqual(plain.mainDone, [{at: T0, notesLeft: false}, {at: T0, notesLeft: false}]);

  const notes = gatedAdapter('notes', {kind: 'notes', needsOfficialNewer: true});
  const state = {...emptyState(), titles: Object.fromEntries(ids.map(id => [id, {prospero: official(['01.055.000'], {checkedAt: T0})}]))};
  const only = setup({
    sources: [source('crazy', 'notes'), source('prospero', 'official', {intervalMinutes: 600})],
    titles: ids.map(id => title(id)),
    adapters: byType(titleAdapter('official', () => ({patches: []}), {kind: 'official'}), notes),
    state,
  });
  only.refresher.start();
  await only.clock.advance(0);
  assert.deepEqual(only.mainDone, [{at: T0, notesLeft: true}]);
  assert.equal(only.refresher.isRunning(), true);
  while (notes.waiting().length > 0) {
    notes.answer(notes.waiting()[0], {notes: []});
    await only.clock.advance(0);
  }
  assert.equal(only.refresher.isRunning(), false);
  assert.deepEqual(only.progress, []);
  assert.equal(only.mainDone.length, 1);
});

test('run: a caller whose onMainDone throws does not stop the run', async () => {
  const store = titleAdapter('store', () => ({releases: []}));
  const fs = createFakeFs();
  let current = emptyState();
  const refresher = createRefresher({
    http: fakeHttp(), adapters: byType(store), store: createStore(fs), now: () => T0,
    getTitles: () => titleIds(2).map(id => title(id)), getSources: () => [source('overdrive', 'store')],
    getState: () => current, setState: next => { current = next; },
    onMainDone() { throw new Error('screen gone'); },
  });
  assert.equal((await refresher.start()).done, 2);
});

// The forced "refresh all" measured on the console: a CDN with a file per title, two patch-history
// sites with a page and a lookup per title (about half a second each), a notes site that takes ten
// seconds an answer, and with `crawl` a site read one page a second (46 pages).
function measuredRun({classes, clientOptions = {}, crawl = false}) {
  const clock = createFakeClock(T0);
  const latency = {'raw.githubusercontent.com': 520, 'prosperopatches.com': 520, 'orbispatches.com': 520, 'notes.example': 10000, 'crawl.example': 170};
  const net = {starts: [], inFlight: 0, peak: 0, perHost: new Map(), peakPerHost: new Map()};
  const request = url => {
    const host = hostOf(url);
    const count = delta => {
      net.inFlight += delta;
      net.perHost.set(host, (net.perHost.get(host) || 0) + delta);
      net.peak = Math.max(net.peak, net.inFlight);
      net.peakPerHost.set(host, Math.max(net.peakPerHost.get(host) || 0, net.perHost.get(host)));
    };
    net.starts.push({host, at: clock.now() - T0});
    count(1);
    return new Promise(resolve => clock.setTimeout(() => {
      count(-1);
      resolve({status: 200, headers: {}, text: async () => url});
    }, latency[host]));
  };
  const http = createHttpClient({request, now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, ...clientOptions});
  const history = (type, appliesTo) => titleAdapter(type, async (src, client, installed) => {
    await client.get(`${src.url}/${installed.titleId}`);
    await client.post(`${src.url}/api/internal/loadpatches`, {body: installed.titleId});
    return {patches: [patch('01.004.000')]};
  }, {kind: 'official', appliesTo});
  // 130 requests to the PS5 site, as measured: 65 of the 72 PS5 games
  const prospero = history('prospero', installed => installed.platform === 'ps5' && installed.titleId <= 'PPSA00065');
  const orbis = history('orbis', installed => installed.platform === 'ps4');
  const overdrive = titleAdapter('overdrive', async (src, client, installed) => {
    await client.get(src.url.split('{titleId}').join(installed.titleId));
    return {releases: [release('01.002.000')]};
  });
  const notes = titleAdapter('notes', async (src, client, installed) => {
    await client.get(src.url.split('{query}').join(installed.titleId));
    return {notes: []};
  }, {kind: 'notes', needsOfficialNewer: true, appliesTo: installed => installed.titleId <= 'PPSA00030'});
  const pages = titleAdapter('pages', async (src, client, installed) => {
    await client.get(`${src.url}/${installed.titleId}`);
    return {releases: []};
  }, {appliesTo: installed => installed.platform === 'ps5' && installed.titleId <= 'PPSA00046'});
  pages.paceMs = 1000;
  if (classes) {
    overdrive.hostClass = 'cdn';
    prospero.hostClass = 'patch-history';
    orbis.hostClass = 'patch-history';
  }
  const ids = titleIds(72);
  const ps4 = Array.from({length: 7}, (_, i) => `CUSA${String(i + 1).padStart(5, '0')}`);
  const titles = ids.map(id => title(id, {installedVersion: '01.000.000'})).concat(ps4.map(id => title(id, {platform: 'ps4', installedVersion: '01.00'})));
  // the cache from the last run: 30 of the games have a newer official patch, so the notes ask about them
  const state = {...emptyState(), titles: Object.fromEntries(ids.slice(0, 30).map(id => [id, {'official-prospero': official(['01.004.000'], {checkedAt: T0})}]))};
  const env = setup({
    sources: [
      source('official-prospero', 'prospero', {url: 'https://prosperopatches.com'}),
      source('official-orbis', 'orbis', {url: 'https://orbispatches.com'}),
      source('overdrive', 'overdrive', {url: 'https://raw.githubusercontent.com/releases/{titleId}.json'}),
      source('notes', 'notes', {url: 'https://notes.example/search?q={query}', intervalMinutes: 1440}),
      source('crawl', 'pages', {url: 'https://crawl.example', enabled: crawl}),
    ],
    titles,
    adapters: byType(prospero, orbis, overdrive, notes, pages),
    state,
    http,
    clock,
  });
  return {env, clock, net, http};
}

test('the measured refresh: the part before the notes takes about 26 s with the host classes instead of 36 s; the notes come after, two at a time', async () => {
  const runOf = async options => {
    const {env, clock, net, http} = measuredRun(options);
    let took = null;
    env.refresher.start({force: true}).then(() => { took = clock.now() - T0; });
    await clock.advance(10 * MINUTE);
    assert.equal(env.mainDone.length, 1);
    return {env, net, http, took, main: env.mainDone[0].at - T0, notesLeft: env.mainDone[0].notesLeft};
  };
  const now = await runOf({classes: true});
  const before = await runOf({classes: false, clientOptions: {maxInFlight: 4}});
  // the same requests either way: 65 + 7 page-and-lookup pairs, 79 files, 30 searches
  assert.equal(now.net.starts.length, 2 * 72 + 79 + 30);
  assert.equal(before.net.starts.length, now.net.starts.length);
  // 130 requests of half a second, three at a time, is 22.5 s at best; the CDN's burst at the
  // start takes six of the eight slots for its first 8 s
  assert.ok(now.main <= 27000, `with classes the rest was through after ${now.main} ms`);
  assert.ok(before.main >= 34000, `with the old limits after ${before.main} ms`);
  assert.equal(now.notesLeft, true);
  assert.ok(now.took > now.main + 10000, `the notes went on until ${now.took} ms`);
  assert.equal(now.env.progress[now.env.progress.length - 1][0], 72 + 79);
  // the limits held: eight at once, six on the CDN, three on a patch-history site, two on the notes site
  assert.equal(now.net.peak, MAX_IN_FLIGHT);
  assert.equal(now.net.peakPerHost.get('raw.githubusercontent.com'), 6);
  assert.equal(now.net.peakPerHost.get('prosperopatches.com'), 3);
  assert.ok(now.net.peakPerHost.get('orbispatches.com') <= 3);
  assert.equal(now.net.peakPerHost.get('notes.example'), 2);
  for (const [host, gap] of [['raw.githubusercontent.com', 50], ['prosperopatches.com', 150], ['orbispatches.com', 150], ['notes.example', 250]]) {
    const starts = now.net.starts.filter(start => start.host === host).map(start => start.at);
    for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= gap, `${host}: ${starts[i - 1]} then ${starts[i]}`);
  }
  assert.deepEqual(now.http.limits(), {
    maxInFlight: 8, perHost: {inFlight: 2, gapMs: 250},
    hosts: {'prosperopatches.com': {inFlight: 3, gapMs: 150}, 'orbispatches.com': {inFlight: 3, gapMs: 150}, 'raw.githubusercontent.com': {inFlight: 6, gapMs: 50}},
  });
});

test('the measured refresh with the paced crawl: the crawl is the floor, one page a second, whatever the other limits', async () => {
  const {env, clock, net} = measuredRun({classes: true, crawl: true});
  env.refresher.start({force: true});
  await clock.advance(10 * MINUTE);
  const crawl = net.starts.filter(start => start.host === 'crawl.example').map(start => start.at);
  assert.equal(crawl.length, 46);
  for (let i = 1; i < crawl.length; i++) assert.ok(crawl[i] - crawl[i - 1] >= 1000, `${crawl[i - 1]} then ${crawl[i]}`);
  assert.equal(net.peakPerHost.get('crawl.example'), 1);
  const main = env.mainDone[0].at - T0;
  // 46 pages a second apart: 45 s and the last answer, and not much more with eight slots to share
  assert.ok(main >= 45170 && main <= 47000, `the rest was through after ${main} ms`);
});

test('run: onMainDone sees the run as running, also when nothing but notes (or nothing at all) is due', async () => {
  const ids = titleIds(2);
  const notes = gatedAdapter('notes', {kind: 'notes', needsOfficialNewer: true});
  const state = {...emptyState(), titles: Object.fromEntries(ids.map(id => [id, {prospero: official(['01.055.000'], {checkedAt: T0})}]))};
  for (const withNotes of [true, false]) {
    let current = state;
    const seen = [];
    let refresher = null;
    let returned = false;
    refresher = createRefresher({
      http: fakeHttp(), store: createStore(createFakeFs()), now: () => T0,
      adapters: byType(titleAdapter('official', () => ({patches: []}), {kind: 'official'}), notes),
      getTitles: () => ids.map(id => title(id)),
      getSources: () => [source('crazy', 'notes', {enabled: withNotes}), source('prospero', 'official', {intervalMinutes: 600})],
      getState: () => current, setState: next => { current = next; },
      onMainDone(info) { seen.push({...info, running: refresher.isRunning(), returned}); },
    });
    let resolved = false;
    refresher.start().then(() => { resolved = true; });
    returned = true;
    assert.deepEqual(seen, [], 'not inside start()');
    await Promise.resolve();
    assert.deepEqual(seen, [{at: T0, notesLeft: withNotes, running: true, returned: true}]);
    assert.equal(resolved, false);
    while (notes.waiting().length > 0) {
      notes.answer(notes.waiting()[0], {notes: []});
      await new Promise(resolve => setImmediate(resolve));
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resolved, true);
    assert.equal(seen.length, 1);
  }
});
