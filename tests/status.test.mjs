// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import { computeGame } from '../app/src/core/status.js';

const TITLE_ID = 'PPSA21704';
const FIRMWARE = '13.60';

const ADAPTERS = {
  blackbox: { mode: 'catalog', kind: 'store' },
  overdrive: { mode: 'title', kind: 'store' },
  'prospero-history': { mode: 'title', kind: 'official' },
  'sony-version': { mode: 'title', kind: 'official' },
};

const BLACKBOX = { id: 'store-blackbox', type: 'blackbox', enabled: true, url: 'http://a.invalid/', intervalMinutes: 720 };
const OVERDRIVE = { id: 'store-overdrive', type: 'overdrive', enabled: true, url: 'http://b.invalid/', intervalMinutes: 720 };
const PROSPERO = { id: 'official-prospero', type: 'prospero-history', enabled: true, url: 'http://c.invalid/', intervalMinutes: 720 };
const SONY = { id: 'official-sony', type: 'sony-version', enabled: true, url: 'http://d.invalid/', intervalMinutes: 720 };
const SOURCES = [BLACKBOX, OVERDRIVE, PROSPERO];

function title(over) {
  return Object.assign(
    { titleId: TITLE_ID, platform: 'ps5', name: 'Some Game', installedVersion: '01.041.000', versionFileUri: null },
    over,
  );
}

function release(version, format, over) {
  return Object.assign({ version, format, region: null, note: null }, over);
}

function patches(fw052) {
  return [
    { version: '01.056.000', requiredFirmware: '13.40.00.02', isLatest: true },
    { version: '01.052.000', requiredFirmware: fw052 || '12.20.00.04', isLatest: false },
    { version: '01.041.000', requiredFirmware: null, isLatest: false },
  ];
}

// blackbox: catalog checked at 1000; overdrive: checked at 2000; prospero: checked at 3000.
function makeState({ blackbox, overdrive, official }) {
  return {
    schema: 1,
    sources: { [BLACKBOX.id]: { lastOk: 1000, lastTry: 1000, etag: null, error: null } },
    catalogs: { [BLACKBOX.id]: blackbox ? { [TITLE_ID]: blackbox } : {} },
    titles: {
      [TITLE_ID]: {
        [OVERDRIVE.id]: { checkedAt: 2000, releases: overdrive || [] },
        [PROSPERO.id]: { checkedAt: 3000, patches: official || [] },
      },
    },
  };
}

function emptyState() {
  return { schema: 1, sources: {}, catalogs: {}, titles: {} };
}

function line(view, source) {
  const found = view.lines.filter((l) => l.sourceId === source.id);
  assert.equal(found.length, 1, 'one line for ' + source.id);
  return found[0];
}

const STORE_052 = [release('v01.052', 'PKG'), release('v01.052', 'exFAT')];

// The update facts of an entry: only official lines fill them.
const NO_FACTS = { size: null, date: null, notes: null, notesChars: null };

test('store lists a newer version: update-listed, formats grouped into one entry', () => {
  const state = makeState({ blackbox: STORE_052, overdrive: [release('01.052.000', 'PKG')], official: patches() });
  const view = computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'update-listed');
  assert.equal(view.bestStoreVersion, 'v01.052');
  assert.deepEqual(line(view, BLACKBOX), {
    sourceId: BLACKBOX.id,
    kind: 'store',
    state: 'ok',
    stale: false,
    entries: [{ version: 'v01.052', listedAs: null, formats: ['PKG', 'exFAT'], regions: [], note: null, newer: true, needsFirmware: null, ...NO_FACTS }],
  });
  assert.deepEqual(line(view, OVERDRIVE).entries, [
    { version: '01.052.000', listedAs: null, formats: ['PKG'], regions: [], note: null, newer: true, needsFirmware: null, ...NO_FACTS },
  ]);
});

test('the view carries the title fields and the summary fields', () => {
  const state = makeState({ blackbox: STORE_052, official: patches() });
  const view = computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.deepEqual(Object.keys(view), [
    'titleId', 'name', 'platform', 'installedVersion', 'status', 'bestStoreVersion', 'latestOfficial',
    'latestOfficialFirmware', 'latestInstallable', 'checkedAt', 'lines',
  ]);
  assert.equal(view.titleId, TITLE_ID);
  assert.equal(view.name, 'Some Game');
  assert.equal(view.platform, 'ps5');
  assert.equal(view.installedVersion, '01.041.000');
  assert.deepEqual(view.lines.map((l) => [l.sourceId, l.kind]), [
    [BLACKBOX.id, 'store'], [OVERDRIVE.id, 'store'], [PROSPERO.id, 'official'],
  ]);
});

test('store version that needs newer firmware: warning on the entry, still update-listed', () => {
  const state = makeState({ blackbox: STORE_052, official: patches('14.00.00.01') });
  const view = computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'update-listed');
  assert.deepEqual(line(view, BLACKBOX).entries, [
    { version: 'v01.052', listedAs: null, formats: ['PKG', 'exFAT'], regions: [], note: null, newer: true, needsFirmware: '14.00', ...NO_FACTS },
  ]);
});

test('official newer and installable, no store lists it: official-not-listed', () => {
  const state = makeState({ blackbox: [release('v01.041', 'PKG')], official: patches() });
  const view = computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'official-not-listed');
  assert.equal(view.latestOfficial, '01.056.000');
  assert.equal(view.latestOfficialFirmware, '13.40');
  assert.equal(view.latestInstallable, '01.056.000');
  assert.equal(view.bestStoreVersion, 'v01.041');
  assert.equal(line(view, BLACKBOX).entries[0].newer, false);
  assert.deepEqual(line(view, PROSPERO).entries, [
    { version: '01.056.000', listedAs: null, formats: [], regions: [], note: null, newer: true, needsFirmware: null, ...NO_FACTS },
    { version: '01.052.000', listedAs: null, formats: [], regions: [], note: null, newer: true, needsFirmware: null, ...NO_FACTS },
    { version: '01.041.000', listedAs: null, formats: [], regions: [], note: null, newer: false, needsFirmware: null, ...NO_FACTS },
  ]);
});

test('only official versions above this firmware are newer: official-needs-fw', () => {
  const official = [
    { version: '01.060.000', requiredFirmware: '14.20.00.00', isLatest: true },
    { version: '01.041.000', requiredFirmware: null, isLatest: false },
  ];
  const view = computeGame(title(), makeState({ official }), SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'official-needs-fw');
  assert.equal(view.latestOfficial, '01.060.000');
  assert.equal(view.latestOfficialFirmware, '14.20');
  assert.equal(view.latestInstallable, '01.041.000');
  assert.equal(line(view, PROSPERO).entries[0].needsFirmware, '14.20');
});

test('latest needs newer firmware but an older newer one fits: official-not-listed', () => {
  const official = [{ version: '01.060.000', requiredFirmware: '14.20.00.00', isLatest: true }].concat(patches());
  const view = computeGame(title(), makeState({ official }), SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'official-not-listed');
  assert.equal(view.latestOfficial, '01.060.000');
  assert.equal(view.latestOfficialFirmware, '14.20');
  assert.equal(view.latestInstallable, '01.056.000');
});

test('installed is the latest and everything was checked: up-to-date', () => {
  const state = makeState({ blackbox: STORE_052, overdrive: [release('01.056.000', 'PKG')], official: patches() });
  const view = computeGame(title({ installedVersion: '01.056.000' }), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'up-to-date');
  assert.equal(view.checkedAt, 1000);
  assert.equal(view.bestStoreVersion, '01.056.000');
  for (const l of view.lines) {
    assert.equal(l.state, 'ok');
    for (const e of l.entries) assert.equal(e.newer, false);
  }
});

test('nothing ever checked: unknown, every line never, no check time', () => {
  const view = computeGame(title(), emptyState(), SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'unknown');
  assert.equal(view.checkedAt, null);
  assert.equal(view.bestStoreVersion, null);
  assert.equal(view.latestOfficial, null);
  assert.equal(view.latestOfficialFirmware, null);
  assert.equal(view.latestInstallable, null);
  assert.deepEqual(view.lines, [
    { sourceId: BLACKBOX.id, kind: 'store', state: 'never', stale: false, entries: [] },
    { sourceId: OVERDRIVE.id, kind: 'store', state: 'never', stale: false, entries: [] },
    { sourceId: PROSPERO.id, kind: 'official', state: 'never', stale: false, entries: [] },
  ]);
});

test('installed version unknown: unknown, lines still populated, nothing newer', () => {
  const state = makeState({ blackbox: STORE_052, official: patches() });
  const view = computeGame(title({ platform: 'ps4', installedVersion: null }), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'unknown');
  assert.equal(view.installedVersion, null);
  assert.equal(view.bestStoreVersion, 'v01.052');
  assert.equal(view.latestOfficial, '01.056.000');
  assert.equal(line(view, BLACKBOX).entries.length, 1);
  assert.equal(line(view, PROSPERO).entries.length, 3);
  for (const l of view.lines) for (const e of l.entries) assert.equal(e.newer, false);
});

test('store entry without a version is listed but never an update', () => {
  const state = makeState({ blackbox: [release(null, 'PKG', { region: 'EU' })], official: patches().slice(2) });
  const view = computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.deepEqual(line(view, BLACKBOX), {
    sourceId: BLACKBOX.id,
    kind: 'store',
    state: 'ok',
    stale: false,
    entries: [{ version: null, listedAs: null, formats: ['PKG'], regions: ['EU'], note: null, newer: false, needsFirmware: null, ...NO_FACTS }],
  });
  assert.equal(view.status, 'up-to-date');
  assert.equal(view.bestStoreVersion, null);
});

test('only version-less listings: nothing to compare, unknown', () => {
  const state = makeState({ blackbox: [release(null, 'PKG'), release('Latest', 'exFAT')] });
  const view = computeGame(title(), state, [BLACKBOX], ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'unknown');
  assert.deepEqual(line(view, BLACKBOX).entries, [
    { version: null, listedAs: null, formats: ['PKG'], regions: [], note: null, newer: false, needsFirmware: null, ...NO_FACTS },
    { version: 'Latest', listedAs: null, formats: ['exFAT'], regions: [], note: null, newer: false, needsFirmware: null, ...NO_FACTS },
  ]);
});

test('console firmware unknown: no installable version, official newer is official-not-listed', () => {
  const official = [
    { version: '01.060.000', requiredFirmware: '14.20.00.00', isLatest: true },
    { version: '01.041.000', requiredFirmware: null, isLatest: false },
  ];
  const view = computeGame(title(), makeState({ blackbox: STORE_052, official }), [PROSPERO], ADAPTERS, null);

  assert.equal(view.status, 'official-not-listed');
  assert.equal(view.latestInstallable, null);
  assert.equal(view.latestOfficial, '01.060.000');
  assert.equal(view.latestOfficialFirmware, '14.20');
  assert.equal(line(view, PROSPERO).entries[0].needsFirmware, null);
});

test('console firmware unknown: store entries carry no firmware warning', () => {
  const state = makeState({ blackbox: STORE_052, official: patches('14.00.00.01') });
  const view = computeGame(title(), state, SOURCES, ADAPTERS, null);

  assert.equal(view.status, 'update-listed');
  assert.equal(line(view, BLACKBOX).entries[0].needsFirmware, null);
});

test('catalog source: ok with an entry, no-data without, error when it never succeeded', () => {
  const other = { id: 'store-other', type: 'blackbox', enabled: true, url: '', intervalMinutes: 720 };
  const broken = { id: 'store-broken', type: 'blackbox', enabled: true, url: '', intervalMinutes: 720 };
  const stale = { id: 'store-stale', type: 'blackbox', enabled: true, url: '', intervalMinutes: 720 };
  const fresh = { id: 'store-fresh', type: 'blackbox', enabled: true, url: '', intervalMinutes: 720 };
  const state = {
    schema: 1,
    sources: {
      [BLACKBOX.id]: { lastOk: 1000, lastTry: 1000, etag: null, error: null },
      [other.id]: { lastOk: 900, lastTry: 900, etag: null, error: null },
      [broken.id]: { lastOk: 0, lastTry: 800, etag: null, error: 'unavailable' },
      [stale.id]: { lastOk: 700, lastTry: 950, etag: null, error: 'timeout' },
    },
    catalogs: {
      [BLACKBOX.id]: { [TITLE_ID]: STORE_052 },
      [other.id]: { PPSA00001: [release('01.000', 'PKG')] },
      [stale.id]: { [TITLE_ID]: [release('01.050', 'PKG')] },
    },
    titles: {},
  };

  const view = computeGame(title(), state, [BLACKBOX, other, broken, stale, fresh], ADAPTERS, FIRMWARE);
  assert.equal(line(view, BLACKBOX).state, 'ok');
  assert.equal(line(view, other).state, 'no-data');
  assert.deepEqual(line(view, other).entries, []);
  assert.equal(line(view, broken).state, 'error');
  assert.equal(line(view, stale).state, 'ok');
  assert.equal(line(view, stale).entries[0].version, '01.050');
  assert.equal(line(view, fresh).state, 'never');
  assert.equal(view.checkedAt, null);
  assert.equal(view.status, 'update-listed');

  assert.equal(computeGame(title(), state, [BLACKBOX, other, stale], ADAPTERS, FIRMWARE).checkedAt, 700);
});

test('per-title source: never, error, no-data and ok', () => {
  const state = emptyState();
  const run = () => line(computeGame(title(), state, [OVERDRIVE], ADAPTERS, FIRMWARE), OVERDRIVE);

  assert.equal(run().state, 'never');
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 500, error: 'unavailable' } };
  assert.equal(run().state, 'error');
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 500, releases: [], error: 'unavailable' } };
  assert.equal(run().state, 'error');
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 500, releases: [] } };
  assert.equal(run().state, 'no-data');
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 500, releases: [release('01.050', 'PKG')], error: 'timeout' } };
  assert.equal(run().state, 'ok');
  assert.equal(run().entries.length, 1);

  const official = emptyState();
  official.titles[TITLE_ID] = { [PROSPERO.id]: { checkedAt: 500, error: 'unavailable' } };
  const view = computeGame(title(), official, [PROSPERO], ADAPTERS, FIRMWARE);
  assert.equal(line(view, PROSPERO).state, 'error');
  assert.equal(view.status, 'unknown');
  assert.equal(view.checkedAt, null); // tried at 500, never answered: there is no data with an age
});

test('disabled sources produce no line and do not count', () => {
  const state = makeState({ blackbox: STORE_052, official: patches() });
  const sources = [Object.assign({}, BLACKBOX, { enabled: false }), OVERDRIVE, Object.assign({}, PROSPERO, { enabled: false })];
  const view = computeGame(title(), state, sources, ADAPTERS, FIRMWARE);

  assert.deepEqual(view.lines, [{ sourceId: OVERDRIVE.id, kind: 'store', state: 'no-data', stale: false, entries: [] }]);
  assert.equal(view.status, 'unknown');
  assert.equal(view.bestStoreVersion, null);
  assert.equal(view.latestOfficial, null);
  assert.equal(view.checkedAt, 2000);
});

test('a source whose type has no adapter produces no line', () => {
  const odd = { id: 'odd', type: 'nope', enabled: true, url: '', intervalMinutes: 720 };
  const view = computeGame(title(), makeState({ blackbox: STORE_052 }), [odd, BLACKBOX], ADAPTERS, FIRMWARE);
  assert.deepEqual(view.lines.map((l) => l.sourceId), [BLACKBOX.id]);
});

test('entries are grouped per version, newest first, with regions and notes merged', () => {
  const blackbox = [
    release('v01.041', 'PKG', { region: 'EU' }),
    release(null, 'Archive'),
    release('01.052.000', 'PKG', { region: 'EU', note: 'Backport 9.00' }),
    release('v01.052', 'exFAT', { region: 'US', note: 'Backport 9.00' }),
    release('v01.052', 'PKG', { region: 'EU', note: 'Fixed' }),
    release('01.056', null),
  ];
  const view = computeGame(title(), makeState({ blackbox }), [BLACKBOX], ADAPTERS, FIRMWARE);

  assert.deepEqual(line(view, BLACKBOX).entries, [
    { version: '01.056', listedAs: null, formats: [], regions: [], note: null, newer: true, needsFirmware: null, ...NO_FACTS },
    { version: '01.052.000', listedAs: null, formats: ['PKG', 'exFAT'], regions: ['EU', 'US'], note: 'Backport 9.00 / Fixed', newer: true, needsFirmware: null, ...NO_FACTS },
    { version: 'v01.041', listedAs: null, formats: ['PKG'], regions: ['EU'], note: null, newer: false, needsFirmware: null, ...NO_FACTS },
    { version: null, listedAs: null, formats: ['Archive'], regions: [], note: null, newer: false, needsFirmware: null, ...NO_FACTS },
  ]);
  assert.equal(view.bestStoreVersion, '01.056');
});

test('firmware warning uses every enabled official source, the highest requirement wins', () => {
  const state = makeState({ blackbox: STORE_052, official: patches() });
  state.titles[TITLE_ID][SONY.id] = {
    checkedAt: 4000,
    patches: [{ version: '01.052', requiredFirmware: '14.00.00.01', isLatest: true }],
  };

  const both = computeGame(title(), state, SOURCES.concat([SONY]), ADAPTERS, FIRMWARE);
  assert.equal(line(both, BLACKBOX).entries[0].needsFirmware, '14.00');
  assert.equal(both.latestInstallable, '01.056.000');

  const sonyOff = computeGame(title(), state, SOURCES.concat([Object.assign({}, SONY, { enabled: false })]), ADAPTERS, FIRMWARE);
  assert.equal(line(sonyOff, BLACKBOX).entries[0].needsFirmware, null);
});

test('missing or odd state does not throw and inputs are left alone', () => {
  for (const bad of [null, undefined, {}, { sources: null, catalogs: 5, titles: 'x' }]) {
    const view = computeGame(title(), bad, SOURCES, ADAPTERS, FIRMWARE);
    assert.equal(view.status, 'unknown');
    assert.equal(view.lines.length, 3);
  }

  const odd = makeState({
    blackbox: [null, 'x', { version: 12, format: 7, region: '', note: '  ' }, release('', 'PKG')],
    official: [null, { version: 'Latest', requiredFirmware: 'n/a' }, { requiredFirmware: '14.00' }],
  });
  const view = computeGame(title(), odd, SOURCES, ADAPTERS, FIRMWARE);
  assert.equal(view.status, 'unknown');
  assert.deepEqual(line(view, BLACKBOX).entries, [
    { version: null, listedAs: null, formats: ['PKG'], regions: [], note: null, newer: false, needsFirmware: null, ...NO_FACTS },
  ]);
  assert.equal(view.latestOfficial, null);

  const state = makeState({ blackbox: STORE_052, official: patches() });
  const before = JSON.stringify(state);
  computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE);
  assert.equal(JSON.stringify(state), before);
});

// ---------------------------------------------------------------- stale data (review item 4)

test('per-title source: a failed check over old data keeps the line ok and marks it stale', () => {
  const state = emptyState();
  const view = () => computeGame(title(), state, [OVERDRIVE], ADAPTERS, FIRMWARE);
  const old = [release('01.050', 'PKG')];

  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 9000, okAt: 2000, releases: old, error: 'status 403' } };
  assert.equal(line(view(), OVERDRIVE).state, 'ok');
  assert.equal(line(view(), OVERDRIVE).stale, true);
  assert.equal(line(view(), OVERDRIVE).entries.length, 1);
  assert.equal(view().status, 'update-listed'); // the old data still counts
  assert.equal(view().checkedAt, 2000); // the age of the data, not of the failed try

  // no data to show: an error, not stale
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 9000, okAt: 2000, releases: [], error: 'status 403' } };
  assert.equal(line(view(), OVERDRIVE).state, 'error');
  assert.equal(line(view(), OVERDRIVE).stale, false);
  assert.equal(view().checkedAt, 2000);
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 9000, okAt: 0, error: 'status 403' } };
  assert.equal(line(view(), OVERDRIVE).state, 'error');
  assert.equal(line(view(), OVERDRIVE).stale, false);
  assert.equal(view().checkedAt, null);

  // a good check: fresh
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 9000, okAt: 9000, releases: old } };
  assert.equal(line(view(), OVERDRIVE).state, 'ok');
  assert.equal(line(view(), OVERDRIVE).stale, false);
  assert.equal(view().checkedAt, 9000);
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 9000, okAt: 9000, releases: [] } };
  assert.equal(line(view(), OVERDRIVE).state, 'no-data');
  assert.equal(line(view(), OVERDRIVE).stale, false);
});

test('per-title source: entries written before okAt existed', () => {
  const state = emptyState();
  const view = () => computeGame(title(), state, [OVERDRIVE], ADAPTERS, FIRMWARE);
  const old = [release('01.050', 'PKG')];

  // no error: the check at checkedAt was the good one
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 500, releases: old } };
  assert.equal(view().checkedAt, 500);
  assert.equal(line(view(), OVERDRIVE).stale, false);
  // with an error checkedAt is the failed try: the age of the data is not known
  state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 500, releases: old, error: 'timeout' } };
  assert.equal(view().checkedAt, null);
  assert.equal(line(view(), OVERDRIVE).state, 'ok');
  assert.equal(line(view(), OVERDRIVE).stale, true);
  // odd okAt values count as missing
  for (const okAt of ['soon', -1, null, NaN]) {
    state.titles[TITLE_ID] = { [OVERDRIVE.id]: { checkedAt: 500, okAt, releases: old } };
    assert.equal(view().checkedAt, 500, String(okAt));
  }
});

test('official line: stale like a store line; the shown age is the oldest good check of all sources', () => {
  const state = makeState({ blackbox: STORE_052, overdrive: [release('01.052.000', 'PKG')], official: patches() });
  state.titles[TITLE_ID][OVERDRIVE.id] = { checkedAt: 9000, okAt: 2000, releases: [release('01.052.000', 'PKG')] };
  state.titles[TITLE_ID][PROSPERO.id] = { checkedAt: 9500, okAt: 600, patches: patches(), error: 'no page key' };
  const view = computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.deepEqual(view.lines.map((l) => [l.sourceId, l.state, l.stale]), [
    [BLACKBOX.id, 'ok', false], [OVERDRIVE.id, 'ok', false], [PROSPERO.id, 'ok', true],
  ]);
  assert.equal(view.checkedAt, 600);
  assert.equal(view.latestOfficial, '01.056.000');
  assert.equal(line(view, PROSPERO).entries.length, 3);

  // the try time of a title source never counts, only the good check does
  state.titles[TITLE_ID][PROSPERO.id] = { checkedAt: 9500, okAt: 5000, patches: patches(), error: 'no page key' };
  assert.equal(computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE).checkedAt, 1000);
  assert.equal(computeGame(title(), state, [OVERDRIVE, PROSPERO], ADAPTERS, FIRMWARE).checkedAt, 2000);
});

test('catalog line: stale while the source reports an error and a catalog is cached', () => {
  const source = (id) => ({ id, type: 'blackbox', enabled: true, url: '', intervalMinutes: 720 });
  const [good, failing, failingOther, broken, wiped, never] = ['good', 'failing', 'failing-other', 'broken', 'wiped', 'never'].map(source);
  const state = {
    schema: 1,
    sources: {
      [good.id]: { lastOk: 1000, lastTry: 1000, etag: null, error: null },
      [failing.id]: { lastOk: 700, lastTry: 950, etag: null, error: 'timeout' },
      [failingOther.id]: { lastOk: 700, lastTry: 950, etag: null, error: 'status 503' },
      [broken.id]: { lastOk: 0, lastTry: 800, etag: null, error: 'unavailable' },
      [wiped.id]: { lastOk: 700, lastTry: 950, etag: null, error: 'timeout' },
    },
    catalogs: {
      [good.id]: { [TITLE_ID]: STORE_052 },
      [failing.id]: { [TITLE_ID]: [release('01.050', 'PKG')] },
      [failingOther.id]: { PPSA00001: [release('01.000', 'PKG')] }, // cached, this title not listed
      [broken.id]: { [TITLE_ID]: STORE_052 }, // never succeeded: whatever is cached is not shown
    },
    titles: {},
  };
  const view = computeGame(title(), state, [good, failing, failingOther, broken, wiped, never], ADAPTERS, FIRMWARE);

  assert.deepEqual(view.lines.map((l) => [l.sourceId, l.state, l.stale]), [
    [good.id, 'ok', false],
    [failing.id, 'ok', true],
    [failingOther.id, 'no-data', true],
    [broken.id, 'error', false],
    [wiped.id, 'no-data', false],
    [never.id, 'never', false],
  ]);
  assert.deepEqual(line(view, broken).entries, []);
  // the age of a catalog is its last good fetch, as before
  assert.equal(computeGame(title(), state, [good, failing], ADAPTERS, FIRMWARE).checkedAt, 700);
});

test('every line carries a boolean stale', () => {
  const state = makeState({ blackbox: STORE_052, official: patches() });
  for (const s of [state, emptyState(), null, { sources: 5, catalogs: 'x', titles: { [TITLE_ID]: { [OVERDRIVE.id]: 'junk' } } }]) {
    const view = computeGame(title(), s, SOURCES.concat([SONY]), ADAPTERS, FIRMWARE);
    assert.equal(view.lines.length, 4);
    for (const l of view.lines) {
      assert.deepEqual(Object.keys(l), ['sourceId', 'kind', 'state', 'stale', 'entries']);
      assert.equal(typeof l.stale, 'boolean');
    }
  }
});

// ---------------------------------------------------------------- appliesTo (review item 9)

test('a source whose adapter does not apply to the title: no line, no part in the age or the status', () => {
  const adapters = Object.assign({}, ADAPTERS, {
    'prospero-history': { mode: 'title', kind: 'official', appliesTo: (t) => t.platform === 'ps5' },
    'orbis-history': { mode: 'title', kind: 'official', appliesTo: (t) => t.platform === 'ps4' },
    'sony-version': { mode: 'title', kind: 'official', appliesTo: (t) => typeof t.versionFileUri === 'string' },
  });
  const ORBIS = { id: 'official-orbis', type: 'orbis-history', enabled: true, url: 'http://e.invalid/', intervalMinutes: 720 };
  const sources = [OVERDRIVE, PROSPERO, ORBIS, SONY];
  const state = emptyState();
  state.titles[TITLE_ID] = {
    [OVERDRIVE.id]: { checkedAt: 2000, okAt: 2000, releases: [release('01.041.000', 'PKG')] },
    [PROSPERO.id]: { checkedAt: 3000, okAt: 3000, patches: patches() },
    // left over from another time: its adapter does not apply, so it is not read
    [ORBIS.id]: { checkedAt: 100, okAt: 100, patches: [{ version: '09.000.000', requiredFirmware: '99.00.00.00', isLatest: true }] },
  };

  const ps5 = computeGame(title(), state, sources, adapters, FIRMWARE);
  assert.deepEqual(ps5.lines.map((l) => [l.sourceId, l.state]), [[OVERDRIVE.id, 'ok'], [PROSPERO.id, 'ok']]);
  assert.equal(ps5.checkedAt, 2000); // neither the never-checked sony source nor the leftover counts
  assert.equal(ps5.latestOfficial, '01.056.000');
  assert.equal(ps5.status, 'official-not-listed');

  const CUSA = 'CUSA07399';
  state.titles[CUSA] = {
    [OVERDRIVE.id]: { checkedAt: 2000, okAt: 2000, releases: [] },
    [PROSPERO.id]: { checkedAt: 50, okAt: 50, patches: patches() },
    [ORBIS.id]: { checkedAt: 4000, okAt: 4000, patches: [{ version: '01.05', requiredFirmware: '9.00', isLatest: true }] },
  };
  const ps4 = computeGame(title({ titleId: CUSA, platform: 'ps4', installedVersion: '01.05' }), state, sources, adapters, FIRMWARE);
  assert.deepEqual(ps4.lines.map((l) => [l.sourceId, l.kind, l.state]), [[OVERDRIVE.id, 'store', 'no-data'], [ORBIS.id, 'official', 'ok']]);
  assert.equal(ps4.checkedAt, 2000);
  assert.equal(ps4.latestOfficial, '01.05');
  assert.equal(ps4.status, 'up-to-date');

  const withFile = computeGame(title({ versionFileUri: 'file:///x' }), state, sources, adapters, FIRMWARE);
  assert.deepEqual(withFile.lines.map((l) => [l.sourceId, l.state]), [[OVERDRIVE.id, 'ok'], [PROSPERO.id, 'ok'], [SONY.id, 'never']]);
  assert.equal(withFile.checkedAt, null);
});

test('appliesTo: only false leaves a source out; one that throws does not apply; catalogs honour it too', () => {
  const state = makeState({ blackbox: STORE_052, official: patches() });
  const lines = (appliesTo) => {
    const adapters = Object.assign({}, ADAPTERS, {
      blackbox: { mode: 'catalog', kind: 'store', appliesTo },
      overdrive: { mode: 'title', kind: 'store', appliesTo },
    });
    return computeGame(title(), state, SOURCES, adapters, FIRMWARE).lines.map((l) => l.sourceId);
  };

  assert.deepEqual(lines(() => false), [PROSPERO.id]);
  assert.deepEqual(lines(() => { throw new Error('boom'); }), [PROSPERO.id]);
  for (const answer of [true, undefined, null, 0, '']) assert.deepEqual(lines(() => answer), [BLACKBOX.id, OVERDRIVE.id, PROSPERO.id], String(answer));
  assert.deepEqual(lines('not a function'), [BLACKBOX.id, OVERDRIVE.id, PROSPERO.id]);
  assert.equal(computeGame(title(), state, SOURCES, Object.assign({}, ADAPTERS, {
    blackbox: { mode: 'catalog', kind: 'store', appliesTo: () => false },
    overdrive: { mode: 'title', kind: 'store', appliesTo: () => false },
    'prospero-history': { mode: 'title', kind: 'official', appliesTo: () => false },
  }), FIRMWARE).checkedAt, null); // no source applies: nothing was checked
});

// ---------------------------------------------------------------- update facts of official entries

test('official entries carry size, date and notes of the patch; a store entry carries only the size its source states', () => {
  const official = [
    { version: '01.056.000', requiredFirmware: '13.40.00.02', isLatest: true, size: '1.2 GB', date: '2026-11-03', notes: 'Stability fixes.', notesChars: 1840 },
    { version: '01.052.000', requiredFirmware: '14.00.00.01', isLatest: false, size: '310 MB', date: null, notes: null, notesChars: null },
    { version: '01.041.000', requiredFirmware: null, isLatest: false }, // cached before the facts existed
  ];
  const state = makeState({ blackbox: [release('v01.052', 'PKG', { size: '9 GB', date: 'x', notes: 'y', notesChars: 3 })], official });
  const view = computeGame(title(), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.deepEqual(line(view, PROSPERO), {
    sourceId: PROSPERO.id,
    kind: 'official',
    state: 'ok',
    stale: false,
    entries: [
      { version: '01.056.000', listedAs: null, formats: [], regions: [], note: null, newer: true, needsFirmware: null, size: '1.2 GB', date: '2026-11-03', notes: 'Stability fixes.', notesChars: 1840 },
      { version: '01.052.000', listedAs: null, formats: [], regions: [], note: null, newer: true, needsFirmware: '14.00', size: '310 MB', date: null, notes: null, notesChars: null },
      { version: '01.041.000', listedAs: null, formats: [], regions: [], note: null, newer: false, needsFirmware: null, size: null, date: null, notes: null, notesChars: null },
    ],
  });
  // a store entry has the same keys: the size when the source states one, the rest always null
  assert.deepEqual(line(view, BLACKBOX).entries, [
    { version: 'v01.052', listedAs: null, formats: ['PKG'], regions: [], note: null, newer: true, needsFirmware: '14.00', size: '9 GB', date: null, notes: null, notesChars: null },
  ]);
  const sizes = makeState({ blackbox: [release('v01.052', 'PKG'), release('v01.052', 'exFAT', { size: '4 GB' }), release('v01.052', null, { size: '5 GB' }), release('v01.041', 'PKG', { size: 7 })], official });
  assert.deepEqual(line(computeGame(title(), sizes, SOURCES, ADAPTERS, FIRMWARE), BLACKBOX).entries.map((e) => [e.version, e.size]), [
    ['v01.052', '4 GB'], // the first size stated for the version
    ['v01.041', null], // not a text: nothing
  ]);
  for (const l of view.lines) {
    for (const e of l.entries) {
      assert.deepEqual(Object.keys(e), ['version', 'listedAs', 'formats', 'regions', 'note', 'newer', 'needsFirmware', 'size', 'date', 'notes', 'notesChars']);
    }
  }
  // the facts change nothing else
  assert.equal(view.status, 'update-listed');
  assert.equal(view.latestOfficial, '01.056.000');
  assert.equal(view.latestInstallable, '01.056.000');
});

test('official facts: each line shows its own source, odd values are null, one version listed twice is one entry', () => {
  const state = makeState({
    official: [
      { version: '01.056.000', requiredFirmware: null, isLatest: true, size: 12, date: '', notes: '   ', notesChars: '40' },
      { version: '01.052.000', requiredFirmware: null, isLatest: false, size: null, date: '2026-01-02', notes: null, notesChars: 7 },
      { version: '01.052', requiredFirmware: null, isLatest: false, size: '2 GB', date: '2026-09-09', notes: 'Second listing.', notesChars: 15 },
      { version: '01.041.000', requiredFirmware: null, isLatest: false, notes: 'Short.', notesChars: -1 },
    ],
  });
  state.titles[TITLE_ID][SONY.id] = {
    checkedAt: 4000,
    okAt: 4000,
    patches: [{ version: '01.056', requiredFirmware: null, isLatest: true, size: '900 MB', date: null, notes: null, notesChars: null }],
  };
  const view = computeGame(title(), state, SOURCES.concat([SONY]), ADAPTERS, FIRMWARE);
  const facts = (e) => [e.version, e.size, e.date, e.notes, e.notesChars];

  assert.deepEqual(line(view, PROSPERO).entries.map(facts), [
    ['01.056.000', null, null, null, null],
    ['01.052.000', '2 GB', '2026-01-02', 'Second listing.', 15], // first stated value; notesChars comes with its notes
    ['01.041.000', null, null, 'Short.', null],
  ]);
  assert.deepEqual(line(view, SONY).entries.map(facts), [['01.056', '900 MB', null, null, null]]);
});

test('required firmware in the long kernel form is shortened to MM.mm as well', () => {
  const official = [
    { version: '01.060.000', requiredFirmware: '14.000.001', isLatest: true },
    { version: '01.052.000', requiredFirmware: '14.00.00.01', isLatest: false },
  ];
  const view = computeGame(title(), makeState({ official }), SOURCES, ADAPTERS, '13.600.001');
  assert.equal(view.latestOfficialFirmware, '14.00');
  assert.deepEqual(line(view, PROSPERO).entries.map((e) => e.needsFirmware), ['14.00', '14.00']);
  assert.equal(view.status, 'official-needs-fw');
  // 13.60 on the console: a 13.60 requirement fits
  const fits = computeGame(title(), makeState({ official: [{ version: '01.060.000', requiredFirmware: '13.60.00.00', isLatest: true }] }), SOURCES, ADAPTERS, '13.600.001');
  assert.equal(fits.latestInstallable, '01.060.000');
  assert.equal(fits.status, 'official-not-listed');
});

// ---------------------------------------------------------------- PS4 titles and firmware

// ---------------------------------------------------------------- two-group store versions
// Stores write a PS5 version short: '1.004' may be 01.004.000 or 01.000.004. The versions known
// for the title (its official patches and the installed one) say which.

const official3 = (...versions) => versions.map((version, i) => ({ version, requiredFirmware: null, isLatest: i === 0 }));
const storeEntry = (version, listedAs, newer, formats = ['PKG'], needsFirmware = null) => (
  { version, listedAs, formats, regions: [], note: null, newer, needsFirmware, ...NO_FACTS }
);

test('two-group store version: 1.004 is the installed and official 01.000.004, so the game is up to date', () => {
  const state = makeState({
    blackbox: [release('1.004', 'PKG')],
    overdrive: [release('v1.004', 'PKG'), release('v1.004', 'exFAT')],
    official: official3('01.000.004', '01.000.003'),
  });
  const view = computeGame(title({ name: 'Resident Evil 3', installedVersion: '01.000.004' }), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'up-to-date');
  assert.equal(view.bestStoreVersion, '01.000.004');
  assert.equal(view.latestOfficial, '01.000.004');
  // the row shows the number of the installed line; what the store wrote is kept beside it
  assert.deepEqual(line(view, BLACKBOX).entries, [storeEntry('01.000.004', '1.004', false)]);
  assert.deepEqual(line(view, OVERDRIVE).entries, [storeEntry('01.000.004', 'v1.004', false, ['PKG', 'exFAT'])]);
  assert.deepEqual(line(view, PROSPERO).entries.map((e) => [e.version, e.listedAs, e.newer]), [
    ['01.000.004', null, false],
    ['01.000.003', null, false],
  ]);
});

test('two-group store version: the short form of a newer official patch is an update, with what that patch needs', () => {
  const state = makeState({
    blackbox: [release('1.005', 'PKG'), release('1.004', 'PKG')],
    official: [
      { version: '01.000.005', requiredFirmware: '14.00.00.01', isLatest: true },
      { version: '01.000.004', requiredFirmware: null, isLatest: false },
    ],
  });
  const view = computeGame(title({ installedVersion: '01.000.004' }), state, SOURCES, ADAPTERS, FIRMWARE);

  assert.equal(view.status, 'update-listed');
  assert.equal(view.bestStoreVersion, '01.000.005');
  assert.deepEqual(line(view, BLACKBOX).entries, [
    storeEntry('01.000.005', '1.005', true, ['PKG'], '14.00'),
    storeEntry('01.000.004', '1.004', false),
  ]);
});

test('two-group store version: the installed version alone settles it; the text shown is the installed one', () => {
  const state = makeState({ blackbox: [release('v1.04', 'PKG')] });
  const view = computeGame(title({ installedVersion: '01.000.004' }), state, SOURCES, ADAPTERS, FIRMWARE);
  assert.equal(view.status, 'up-to-date');
  assert.deepEqual(line(view, BLACKBOX).entries, [storeEntry('01.000.004', 'v1.04', false)]);

  // without the installed version the official patch gives the text, and nothing can be compared
  const official = makeState({ blackbox: [release('1.004', 'PKG')], official: official3('1.0.4') });
  for (const installedVersion of [null, 'unknown', '']) {
    const unknown = computeGame(title({ installedVersion }), official, SOURCES, ADAPTERS, FIRMWARE);
    assert.equal(unknown.status, 'unknown', String(installedVersion));
    assert.equal(unknown.bestStoreVersion, '1.0.4');
    assert.deepEqual(line(unknown, BLACKBOX).entries, [storeEntry('1.0.4', '1.004', false)]);
  }
  const nothing = computeGame(title({ installedVersion: null }), makeState({ blackbox: [release('1.004', 'PKG')] }), SOURCES, ADAPTERS, FIRMWARE);
  assert.deepEqual(line(nothing, BLACKBOX).entries, [storeEntry('1.004', null, false)]);
});

test('two-group store version: read as before when 01.004.000 is known, when both are, and when neither is', () => {
  const cases = [
    // [installed, official patches]
    ['01.003.000', ['01.004.000', '01.003.000']], // A.B.000 is a version of this game
    ['01.000.004', ['01.004.000', '01.000.004']], // both are
    ['01.004.000', ['01.000.004']], // both are: one installed, one official
    ['01.000.003', ['01.000.003']], // neither is
    ['01.000.003', []],
  ];
  for (const [installedVersion, versions] of cases) {
    const state = makeState({ blackbox: [release('1.004', 'PKG')], official: official3(...versions) });
    const view = computeGame(title({ installedVersion }), state, SOURCES, ADAPTERS, FIRMWARE);
    const newer = installedVersion !== '01.004.000';
    assert.deepEqual(line(view, BLACKBOX).entries, [storeEntry('1.004', null, newer)], installedVersion + ' / ' + versions.join(' '));
    assert.equal(view.bestStoreVersion, '1.004');
    assert.equal(view.status, newer ? 'update-listed' : 'up-to-date', installedVersion + ' / ' + versions.join(' '));
  }
});

test('two-group store version: only versions of exactly two groups with a second group above zero are looked at', () => {
  const state = makeState({
    blackbox: [release('1.000', 'PKG'), release('01.004.000', 'PKG'), release('1.0.4.0', 'PKG'), release('1.004 beta', 'PKG'), release('four', 'PKG')],
    official: official3('01.000.004', '01.000.000'),
  });
  const view = computeGame(title({ installedVersion: '01.000.004' }), state, SOURCES, ADAPTERS, FIRMWARE);
  assert.deepEqual(line(view, BLACKBOX).entries.map((e) => [e.version, e.listedAs, e.newer]), [
    ['01.004.000', null, true], // three groups: as written
    ['1.0.4.0', null, false], // four groups: as written; '1.004 beta' is the same version and joins its row
    ['1.000', null, false],
    ['four', null, false],
  ]);
});

test('two-group store version: the short and the long form of one version share a row', () => {
  const state = makeState({
    blackbox: [release('1.004', 'PKG'), release('01.000.004', 'exFAT')],
    overdrive: [release('01.000.004', 'exFAT'), release('1.004', 'PKG')],
    official: official3('01.000.004'),
  });
  const view = computeGame(title({ installedVersion: '01.000.004' }), state, SOURCES, ADAPTERS, FIRMWARE);
  assert.deepEqual(line(view, BLACKBOX).entries, [storeEntry('01.000.004', '1.004', false, ['PKG', 'exFAT'])]);
  // the store's own long form came first: nothing differs from what it wrote
  assert.deepEqual(line(view, OVERDRIVE).entries, [storeEntry('01.000.004', null, false, ['exFAT', 'PKG'])]);
});

test('two-group store version: a PS4 title has two-group versions of its own and is left alone', () => {
  const ps4 = title({ platform: 'ps4', titleId: TITLE_ID, installedVersion: '01.04' });
  const state = makeState({ blackbox: [release('1.04', 'PKG'), release('v1.05', 'PKG')], official: official3('01.05', '01.04') });
  const view = computeGame(ps4, state, SOURCES, ADAPTERS, FIRMWARE);
  assert.equal(view.status, 'update-listed');
  assert.deepEqual(line(view, BLACKBOX).entries, [storeEntry('v1.05', null, true), storeEntry('1.04', null, false)]);

  // even where the rule would apply to a PS5 title
  const odd = computeGame(title({ platform: 'ps4', installedVersion: '01.000.004' }), makeState({ blackbox: [release('1.004', 'PKG')], official: official3('01.000.004') }), SOURCES, ADAPTERS, FIRMWARE);
  assert.deepEqual(line(odd, BLACKBOX).entries, [storeEntry('1.004', null, true)]);
  assert.equal(odd.status, 'update-listed');
});

test('PS4 title: the required firmware of its patches is on another scale and is ignored', () => {
  const CUSA = 'CUSA07399';
  const official = [
    { version: '01.07', requiredFirmware: '11.00', isLatest: true },
    { version: '01.03', requiredFirmware: '6.20', isLatest: false },
    { version: '01.00', requiredFirmware: null, isLatest: false },
  ];
  const stateWith = (overdrive, patchList) => ({
    schema: 1,
    sources: {},
    catalogs: {},
    titles: {
      [CUSA]: {
        [OVERDRIVE.id]: { checkedAt: 2000, okAt: 2000, releases: overdrive },
        [PROSPERO.id]: { checkedAt: 3000, okAt: 3000, patches: patchList },
      },
    },
  });
  const sources = [OVERDRIVE, PROSPERO];
  const game = (platform, overdrive, firmware, patchList = official) =>
    computeGame(title({ titleId: CUSA, platform, installedVersion: '01.00' }), stateWith(overdrive, patchList), sources, ADAPTERS, firmware);
  const onlyHigh = [official[0], official[2]]; // the one newer version asks for 11.00

  const ps4 = game('ps4', [], '9.60');
  assert.equal(ps4.status, 'official-not-listed');
  assert.equal(ps4.latestOfficial, '01.07');
  assert.equal(ps4.latestInstallable, '01.07');
  assert.equal(ps4.latestOfficialFirmware, null);
  assert.deepEqual(line(ps4, PROSPERO).entries.map((e) => [e.version, e.newer, e.needsFirmware]), [
    ['01.07', true, null], ['01.03', true, null], ['01.00', false, null],
  ]);

  // a store that lists the newer version: no firmware warning on its entry either
  const listed = game('ps4', [release('v01.07', 'PKG')], '9.60');
  assert.equal(listed.status, 'update-listed');
  assert.equal(listed.latestInstallable, '01.07');
  assert.deepEqual(line(listed, OVERDRIVE).entries.map((e) => [e.version, e.newer, e.needsFirmware]), [['v01.07', true, null]]);
  assert.equal(line(listed, PROSPERO).entries[0].needsFirmware, null);

  // whatever the console firmware is, known or not
  for (const firmware of ['1.00', '4.03', '13.60', null, 'junk']) {
    const view = game('ps4', [], firmware);
    assert.equal(view.status, 'official-not-listed', String(firmware));
    assert.equal(view.latestInstallable, '01.07', String(firmware));
    assert.equal(view.latestOfficialFirmware, null, String(firmware));
    for (const e of line(view, PROSPERO).entries) assert.equal(e.needsFirmware, null, String(firmware));
  }

  const high = game('ps4', [], '9.60', onlyHigh);
  assert.equal(high.status, 'official-not-listed');
  assert.equal(high.latestInstallable, '01.07');
  assert.equal(line(high, PROSPERO).entries[0].needsFirmware, null);

  // the same data on a PS5 title is compared as before
  const ps5High = game('ps5', [], '9.60', onlyHigh);
  assert.equal(ps5High.status, 'official-needs-fw');
  assert.equal(ps5High.latestInstallable, '01.00');
  assert.equal(line(ps5High, PROSPERO).entries[0].needsFirmware, '11.00');
  const ps5 = game('ps5', [], '9.60');
  assert.equal(ps5.status, 'official-not-listed'); // 01.03 is newer and fits
  assert.equal(ps5.latestInstallable, '01.03');
  assert.equal(ps5.latestOfficialFirmware, '11.00');
  assert.deepEqual(line(ps5, PROSPERO).entries.map((e) => e.needsFirmware), ['11.00', null, null]);
  const ps5Listed = game('ps5', [release('v01.07', 'PKG')], '9.60');
  assert.equal(ps5Listed.status, 'update-listed');
  assert.equal(line(ps5Listed, OVERDRIVE).entries[0].needsFirmware, '11.00');
  assert.equal(game('ps5', [], null).latestInstallable, null);
});

// ---------------------------------------------------------------- patch-notes sources

const NOTES_ADAPTERS = Object.assign({}, ADAPTERS, { 'updatecrazy-notes': { mode: 'title', kind: 'notes', needsOfficialNewer: true, appliesTo: (t) => t.platform === 'ps5' } });
const CRAZY = { id: 'notes-updatecrazy', type: 'updatecrazy-notes', enabled: true, url: 'http://f.invalid/', intervalMinutes: 720 };
const note = (version, text, date) => ({ version, date: date === undefined ? null : date, text: text === undefined ? 'Notes of ' + version : text });
const noteEntry = (version, text, date) => ({
  version, listedAs: null, formats: [], regions: [], note: null, newer: true, needsFirmware: null, size: null, date, notes: text, notesChars: null,
});

// Official patches 01.056, 01.052 and 01.041 (installed: 01.041), notes as given: undefined for a
// source never checked, null for an entry without notes.
function notesState(notes, over) {
  const state = makeState({ blackbox: [release('v01.041', 'PKG')], official: patches() });
  if (notes !== undefined) state.titles[TITLE_ID][CRAZY.id] = Object.assign({ checkedAt: 5000, okAt: 5000 }, notes === null ? {} : { notes }, over);
  return state;
}

test('notes source: a line with the notes of official patches newer than the installed version', () => {
  const state = notesState([
    note('01.041.000', 'Installed already.'),
    note('01.052.000', 'Fixed crashes.', '2026-10-01'),
    note('01.056.000', 'New mode.\nStability.', '2026-11-03'),
    note('1.060', 'No official patch has this version.'),
    note('1.05.6', 'Another way to write it: another version.'),
    note('1.056', 'Equal by value, but not as the official patch writes it.'),
  ]);
  const view = computeGame(title(), state, SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE);

  assert.deepEqual(view.lines.map((l) => [l.sourceId, l.kind]), [
    [BLACKBOX.id, 'store'], [OVERDRIVE.id, 'store'], [PROSPERO.id, 'official'], [CRAZY.id, 'notes'],
  ]);
  assert.deepEqual(line(view, CRAZY), {
    sourceId: CRAZY.id,
    kind: 'notes',
    state: 'ok',
    stale: false,
    entries: [
      // the version is written as the official patch writes it, newest first
      noteEntry('01.056.000', 'New mode.\nStability.', '2026-11-03'),
      noteEntry('01.052.000', 'Fixed crashes.', '2026-10-01'),
    ],
  });
  for (const e of line(view, CRAZY).entries) {
    assert.deepEqual(Object.keys(e), ['version', 'listedAs', 'formats', 'regions', 'note', 'newer', 'needsFirmware', 'size', 'date', 'notes', 'notesChars']);
  }
  // wherever the source stands in the list
  const first = computeGame(title(), state, [CRAZY].concat(SOURCES), NOTES_ADAPTERS, FIRMWARE);
  assert.deepEqual(first.lines.map((l) => l.sourceId), [CRAZY.id, BLACKBOX.id, OVERDRIVE.id, PROSPERO.id]);
  assert.deepEqual(line(first, CRAZY), line(view, CRAZY));
});

test('notes source: a note counts under an official version text as written, one entry per version, odd notes are skipped', () => {
  const state = notesState([
    null, 'x', 7,
    { version: 1.056, date: null, text: 'number as version' },
    note('Latest', 'not a version'),
    note('01.056.000', '   '), // no text
    { version: '01.056.000', date: null, text: 9 },
    // equal by value, written another way: not the official text, not shown
    note('v01.056.000.000', 'Another way to write it.', ''),
    note('1.056', 'Another way to write it.'),
    note('01.056.000', 'First of this version.', ''),
    note('01.056.000', 'Second of this version.', '2026-11-03'),
    note('01.052.000', 'Fixed crashes.', 20261001),
  ]);
  // a needed firmware above the console's is the official line's business
  state.titles[TITLE_ID][PROSPERO.id].patches = patches('14.00.00.01');
  const view = computeGame(title(), state, SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE);

  assert.deepEqual(line(view, CRAZY).entries, [
    noteEntry('01.056.000', 'First of this version.', null),
    noteEntry('01.052.000', 'Fixed crashes.', null),
  ]);
  assert.equal(line(view, PROSPERO).entries[1].needsFirmware, '14.00');
});

test('notes source: never, error, no-data, ok and stale', () => {
  const run = (notes, over) => line(computeGame(title(), notesState(notes, over), SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE), CRAZY);
  const lineState = (l) => [l.state, l.stale, l.entries.length];

  assert.deepEqual(lineState(run(undefined)), ['never', false, 0]);
  assert.deepEqual(lineState(run([])), ['no-data', false, 0]);
  assert.deepEqual(lineState(run([note('01.041.000'), note('1.060')])), ['no-data', false, 0]); // checked, nothing matches
  assert.deepEqual(lineState(run([note('01.056.000')])), ['ok', false, 1]);
  // a failed check
  assert.deepEqual(lineState(run(null, { okAt: 0, error: 'status 403' })), ['error', false, 0]);
  assert.deepEqual(lineState(run([], { error: 'status 403' })), ['error', false, 0]);
  assert.deepEqual(lineState(run([note('01.056.000')], { checkedAt: 9000, error: 'timeout' })), ['ok', true, 1]);
  assert.deepEqual(lineState(run([note('01.041.000')], { checkedAt: 9000, error: 'timeout' })), ['no-data', true, 0]); // old notes, none for a newer patch
  // odd stored data
  const odd = notesState(undefined);
  odd.titles[TITLE_ID][CRAZY.id] = 'junk';
  assert.deepEqual(lineState(line(computeGame(title(), odd, SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE), CRAZY)), ['never', false, 0]);
  odd.titles[TITLE_ID][CRAZY.id] = { checkedAt: 5000, okAt: 5000, notes: 'junk' };
  assert.deepEqual(lineState(line(computeGame(title(), odd, SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE), CRAZY)), ['no-data', false, 0]);
});

test('notes source: no line when the title has no newer official patch', () => {
  const notes = [note('01.041.000'), note('01.052.000'), note('01.056.000'), note('1.060')];
  const sources = SOURCES.concat([CRAZY]);
  const ids = (view) => view.lines.map((l) => l.sourceId);
  const others = [BLACKBOX.id, OVERDRIVE.id, PROSPERO.id];

  assert.deepEqual(ids(computeGame(title(), notesState(notes), sources, NOTES_ADAPTERS, FIRMWARE)), others.concat([CRAZY.id]));
  // installed is the latest official one
  assert.deepEqual(ids(computeGame(title({ installedVersion: '01.056.000' }), notesState(notes), sources, NOTES_ADAPTERS, FIRMWARE)), others);
  // installed version unknown: nothing is newer
  assert.deepEqual(ids(computeGame(title({ installedVersion: null }), notesState(notes), sources, NOTES_ADAPTERS, FIRMWARE)), others);
  // no official patches at all, also for a never-checked or failing notes source
  const none = notesState(notes);
  none.titles[TITLE_ID][PROSPERO.id] = { checkedAt: 3000, okAt: 3000, patches: [] };
  assert.deepEqual(ids(computeGame(title(), none, sources, NOTES_ADAPTERS, FIRMWARE)), others);
  none.titles[TITLE_ID][CRAZY.id] = { checkedAt: 5000, okAt: 0, error: 'timeout' };
  assert.deepEqual(ids(computeGame(title(), none, sources, NOTES_ADAPTERS, FIRMWARE)), others);
  // the official source is off, or does not apply to the title: its patches are not official data for it
  const officialOff = [BLACKBOX, OVERDRIVE, Object.assign({}, PROSPERO, { enabled: false }), CRAZY];
  assert.deepEqual(ids(computeGame(title(), notesState(notes), officialOff, NOTES_ADAPTERS, FIRMWARE)), [BLACKBOX.id, OVERDRIVE.id]);
  const ps4Official = Object.assign({}, NOTES_ADAPTERS, { 'prospero-history': { mode: 'title', kind: 'official', appliesTo: (t) => t.platform === 'ps4' } });
  assert.deepEqual(ids(computeGame(title(), notesState(notes), sources, ps4Official, FIRMWARE)), [BLACKBOX.id, OVERDRIVE.id]);
  // the notes adapter does not apply to the title
  assert.deepEqual(ids(computeGame(title({ platform: 'ps4' }), notesState(notes), sources, NOTES_ADAPTERS, FIRMWARE)), others);
  // a store listing alone is not an official patch
  const storeOnly = notesState(notes);
  storeOnly.catalogs[BLACKBOX.id][TITLE_ID] = [release('v01.056', 'PKG')];
  assert.deepEqual(ids(computeGame(title(), storeOnly, [BLACKBOX, OVERDRIVE, CRAZY], NOTES_ADAPTERS, FIRMWARE)), [BLACKBOX.id, OVERDRIVE.id]);
});

test('notes source: never part of the status, the versions or the age of a game', () => {
  const summary = (view) => {
    const copy = Object.assign({}, view);
    copy.lines = view.lines.filter((l) => l.kind !== 'notes');
    return copy;
  };
  const cases = [
    notesState(undefined), // never checked: must not read as "not all sources checked"
    notesState([note('01.056.000'), note('01.052.000'), note('9.999', 'far ahead')]),
    notesState([note('01.056.000')], { checkedAt: 1, okAt: 1 }), // older than every other source
    notesState([note('01.056.000')], { checkedAt: 9000, okAt: 0, error: 'timeout' }),
    notesState([], { okAt: 0, error: 'timeout' }),
  ];
  for (const installedVersion of ['01.041.000', '01.056.000', '00.900', null]) {
    for (const state of cases) {
      for (const sources of [SOURCES, [OVERDRIVE, PROSPERO], [PROSPERO]]) {
        const without = computeGame(title({ installedVersion }), state, sources, NOTES_ADAPTERS, FIRMWARE);
        const withNotes = computeGame(title({ installedVersion }), state, [CRAZY].concat(sources, [CRAZY]), NOTES_ADAPTERS, FIRMWARE);
        assert.deepEqual(summary(withNotes), without);
        assert.notEqual(without.checkedAt, null);
      }
    }
  }
  // a notes version above every patch is neither an update nor a version to compare with
  const alone = computeGame(title(), notesState([note('9.999')]), [CRAZY], NOTES_ADAPTERS, FIRMWARE);
  assert.deepEqual(alone.lines, []);
  assert.equal(alone.status, 'unknown');
  assert.equal(alone.checkedAt, null);
  assert.equal(alone.bestStoreVersion, null);
  assert.equal(alone.latestOfficial, null);
  assert.equal(alone.latestInstallable, null);
  const view = computeGame(title(), notesState([note('9.999'), note('01.056.000')]), SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE);
  assert.equal(view.status, 'official-not-listed');
  assert.equal(view.bestStoreVersion, 'v01.041');
  assert.equal(view.latestOfficial, '01.056.000');
  assert.equal(view.latestInstallable, '01.056.000');
  assert.equal(view.checkedAt, 1000);
});

// ---------------------------------------------------------------- many versions (review item 2)

// 150 official patches in one source, two in another, 40 store releases in two sources.
function bigState() {
  const pad = (n) => String(n).padStart(3, '0');
  const official = [];
  for (let i = 149; i >= 0; i--) {
    official.push({
      version: '01.' + pad(i) + '.000',
      requiredFirmware: i >= 140 ? '14.00.00.01' : i >= 100 ? '13.40.00.02' : '12.20.00.04',
      isLatest: i === 149,
    });
  }
  const blackbox = [];
  const overdrive = [];
  for (let i = 0; i < 20; i++) {
    blackbox.push(release('v01.' + pad(125 + i), i % 2 ? 'exFAT' : 'PKG', { region: 'EU' }));
    overdrive.push(release('01.' + pad(149 - i) + '.000', 'PKG', { note: i === 0 ? 'Backport' : null }));
  }
  const state = makeState({ blackbox, overdrive, official });
  state.titles[TITLE_ID][SONY.id] = {
    checkedAt: 4000,
    patches: [
      { version: '01.120', requiredFirmware: '14.20.00.00', isLatest: false },
      { version: '01.149.000.000', requiredFirmware: '13.00.00.00', isLatest: true },
    ],
  };
  return state;
}

test('a title with 150 patches and 40 store releases: same answers as before', () => {
  const state = bigState();
  const sources = SOURCES.concat([SONY]);
  const entry = (version, formats, regions, note, newer, needsFirmware) => ({ version, listedAs: null, formats, regions, note, newer, needsFirmware, ...NO_FACTS });

  const view = computeGame(title({ installedVersion: '01.100.000' }), state, sources, ADAPTERS, FIRMWARE);
  assert.equal(view.status, 'update-listed');
  assert.equal(view.bestStoreVersion, '01.149.000');
  assert.equal(view.latestOfficial, '01.149.000');
  assert.equal(view.latestOfficialFirmware, '14.00');
  assert.equal(view.latestInstallable, '01.139.000');
  assert.equal(view.checkedAt, 1000);
  assert.deepEqual(view.lines.map((l) => [l.sourceId, l.state, l.entries.length]), [
    [BLACKBOX.id, 'ok', 20], [OVERDRIVE.id, 'ok', 20], [PROSPERO.id, 'ok', 150], [SONY.id, 'ok', 2],
  ]);
  assert.deepEqual(line(view, BLACKBOX).entries[0], entry('v01.144', ['exFAT'], ['EU'], null, true, '14.00'));
  assert.deepEqual(line(view, BLACKBOX).entries[19], entry('v01.125', ['PKG'], ['EU'], null, true, null));
  assert.deepEqual(line(view, OVERDRIVE).entries[0], entry('01.149.000', ['PKG'], [], 'Backport', true, '14.00'));
  assert.deepEqual(line(view, PROSPERO).entries[0], entry('01.149.000', [], [], null, true, '14.00'));
  assert.deepEqual(line(view, PROSPERO).entries[29], entry('01.120.000', [], [], null, true, '14.20')); // the other source asks for more
  assert.deepEqual(line(view, PROSPERO).entries[49], entry('01.100.000', [], [], null, false, null));
  assert.deepEqual(line(view, PROSPERO).entries[149], entry('01.000.000', [], [], null, false, null));
  assert.deepEqual(line(view, SONY).entries, [
    entry('01.149.000.000', [], [], null, true, '14.00'),
    entry('01.120', [], [], null, true, '14.20'),
  ]);
  assert.deepEqual(line(view, PROSPERO).entries.map((e) => e.version), state.titles[TITLE_ID][PROSPERO.id].patches.map((p) => p.version));

  const latest = computeGame(title({ installedVersion: '01.149.000' }), state, sources, ADAPTERS, FIRMWARE);
  assert.equal(latest.status, 'up-to-date');
  assert.equal(latest.latestInstallable, '01.139.000');
  const newerFirmware = computeGame(title({ installedVersion: '01.139' }), state, [PROSPERO, SONY], ADAPTERS, '14.00');
  assert.equal(newerFirmware.status, 'official-not-listed');
  assert.equal(newerFirmware.latestInstallable, '01.149.000');
  assert.equal(line(newerFirmware, PROSPERO).entries[0].needsFirmware, null);
  assert.equal(line(newerFirmware, PROSPERO).entries[29].needsFirmware, '14.20');
  const unknown = computeGame(title({ installedVersion: null }), state, sources, ADAPTERS, null);
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.latestOfficial, '01.149.000');
  assert.equal(unknown.latestInstallable, null);
});

test('a title with 150 patches and 40 store releases: 200 calls take well under a second', () => {
  const state = bigState();
  const sources = SOURCES.concat([SONY]);
  const installed = title({ installedVersion: '01.100.000' });
  computeGame(installed, state, sources, ADAPTERS, FIRMWARE); // warm-up
  const start = performance.now();
  for (let i = 0; i < 200; i++) computeGame(installed, state, sources, ADAPTERS, FIRMWARE);
  const took = performance.now() - start;
  assert.ok(took < 1000, `200 calls took ${Math.round(took)} ms`);
});

// ---------------------------------------------------------------- two patch-notes sources

const MP1ST = { id: 'notes-mp1st', type: 'mp1st-notes', enabled: true, url: 'http://g.invalid/', intervalMinutes: 1440 };
const TWO_NOTES_ADAPTERS = Object.assign({}, NOTES_ADAPTERS, {
  'mp1st-notes': { mode: 'title', kind: 'notes', needsOfficialNewer: true, appliesTo: (t) => t.platform === 'ps5' || t.platform === 'ps4' },
});

test('notes sources: a version both have a text for is shown once, the longer text, the source listed first among equals', () => {
  const state = notesState([note('01.056.000', 'Short text.'), note('01.052.000', 'Fixed crashes in the second act.')]);
  state.titles[TITLE_ID][MP1ST.id] = { checkedAt: 5000, okAt: 5000, notes: [note('01.056.000', 'A longer text about the new mode.'), note('01.041.000', 'Installed already.')] };
  const view = computeGame(title(), state, SOURCES.concat([CRAZY, MP1ST]), TWO_NOTES_ADAPTERS, FIRMWARE);

  assert.deepEqual(line(view, CRAZY).entries, [noteEntry('01.052.000', 'Fixed crashes in the second act.', null)]);
  assert.deepEqual(line(view, MP1ST), { sourceId: MP1ST.id, kind: 'notes', state: 'ok', stale: false, entries: [noteEntry('01.056.000', 'A longer text about the new mode.', null)] });

  // Texts of one length: the source listed first. A line that loses every note to the other is left out.
  const tie = notesState([note('01.056.000', 'Same length A.')]);
  tie.titles[TITLE_ID][MP1ST.id] = { checkedAt: 5000, okAt: 5000, notes: [note('01.056.000', 'Same length B.')] };
  const ids = (view) => view.lines.filter((l) => l.kind === 'notes').map((l) => [l.sourceId, l.entries.map((e) => e.notes)]);
  assert.deepEqual(ids(computeGame(title(), tie, SOURCES.concat([CRAZY, MP1ST]), TWO_NOTES_ADAPTERS, FIRMWARE)), [[CRAZY.id, ['Same length A.']]]);
  assert.deepEqual(ids(computeGame(title(), tie, SOURCES.concat([MP1ST, CRAZY]), TWO_NOTES_ADAPTERS, FIRMWARE)), [[MP1ST.id, ['Same length B.']]]);

  // A source with nothing for a newer version keeps its own line, as before.
  const one = notesState([]);
  one.titles[TITLE_ID][MP1ST.id] = { checkedAt: 5000, okAt: 5000, notes: [note('01.056.000')] };
  const lines = computeGame(title(), one, SOURCES.concat([CRAZY, MP1ST]), TWO_NOTES_ADAPTERS, FIRMWARE).lines.filter((l) => l.kind === 'notes');
  assert.deepEqual(lines.map((l) => [l.sourceId, l.state, l.entries.length]), [[CRAZY.id, 'no-data', 0], [MP1ST.id, 'ok', 1]]);
  // A switched-off source shows nothing and takes nothing away.
  const off = computeGame(title(), state, SOURCES.concat([CRAZY, Object.assign({}, MP1ST, { enabled: false })]), TWO_NOTES_ADAPTERS, FIRMWARE);
  assert.deepEqual(ids(off), [[CRAZY.id, ['Short text.', 'Fixed crashes in the second act.']]]);
});

test('notes source: a note is never re-read against official versions that came out later', () => {
  // A notes adapter stored a note under 01.000.002 (picked for a post titled "Update 1.02");
  // 01.002.000 comes out later, before the notes are checked again: the note stays with 01.000.002.
  const state = notesState([note('01.000.002', 'Notes of the second patch.')]);
  state.titles[TITLE_ID][PROSPERO.id].patches = [
    { version: '01.002.000', requiredFirmware: null, isLatest: true },
    { version: '01.000.002', requiredFirmware: null, isLatest: false },
    { version: '01.000.001', requiredFirmware: null, isLatest: false },
  ];
  const view = computeGame(title({ installedVersion: '01.000.001' }), state, SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE);
  assert.deepEqual(line(view, CRAZY).entries, [noteEntry('01.000.002', 'Notes of the second patch.', null)]);
  const later = computeGame(title({ installedVersion: '01.000.002' }), state, SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE);
  assert.deepEqual(line(later, CRAZY), { sourceId: CRAZY.id, kind: 'notes', state: 'no-data', stale: false, entries: [] });
});

test('notes source: a note an older version stored under the post\'s own number is not shown, under any version', () => {
  // Old caches hold the number as the post title wrote it ('1.02', '1.31', '1.014'). It may stand
  // for another version than the one it was picked for, so it is shown under none until the next
  // check of the source replaces it.
  const old = [note('1.02', 'Picked for 01.000.002.'), note('1.31', 'Picked for 01.000.031.'), note('1.014', 'Picked for 01.014.000.')];
  for (const failing of [false, true]) {
    const state = notesState(old, failing ? { checkedAt: 9000, error: 'timeout' } : {});
    state.titles[TITLE_ID][PROSPERO.id].patches = ['01.031.000', '01.014.000', '01.002.000', '01.000.031', '01.000.002', '01.000.001']
      .map((version) => ({ version, requiredFirmware: null, isLatest: false }));
    const view = computeGame(title({ installedVersion: '01.000.001' }), state, SOURCES.concat([CRAZY]), NOTES_ADAPTERS, FIRMWARE);
    assert.deepEqual(line(view, CRAZY), { sourceId: CRAZY.id, kind: 'notes', state: 'no-data', stale: failing, entries: [] }, String(failing));
  }
  // A PS4 note in the official form shows, the short one does not.
  const ps4 = notesState([note('01.20', 'PS4 form.'), note('1.19', 'Short.')]);
  ps4.titles[TITLE_ID][PROSPERO.id].patches = ['01.20', '01.19', '01.10'].map((version) => ({ version, requiredFirmware: null, isLatest: false }));
  const both = Object.assign({}, NOTES_ADAPTERS, { 'updatecrazy-notes': Object.assign({}, NOTES_ADAPTERS['updatecrazy-notes'], { appliesTo: () => true }) });
  const view = computeGame(title({ installedVersion: '01.10' }), ps4, SOURCES.concat([CRAZY]), both, FIRMWARE);
  assert.deepEqual(line(view, CRAZY).entries.map((e) => [e.version, e.notes]), [['01.20', 'PS4 form.']]);
});
