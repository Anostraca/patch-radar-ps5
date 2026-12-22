// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FILTERS, buildRows, summary, stepFilter, toggleHidden, toggleSource, countByStatus, buildDebug, createGameCache, EXIT_CLOSED, exitDialogStep,
  progressFraction, ANY_FORMAT, formatKeys, formatOptions, matchesFormat, newestInFormat, stepFormat,
  mergeScan, replaceTitle, focusAfter, progressLabel, queueRefresh, formatWindow, isDpadStep,
} from '../app/src/ui/model.js';
import {computeGame} from '../app/src/core/status.js';
import {
  ageText, displayName, gameLabel, clip, shortVersion, rowStatus, firmwareText, detailView, sourceRows,
  clockText, localOffsetMinutes, msToNextMinute,
  summariseNotes, changelogEntries, fitChangelog,
} from '../app/src/ui/format.js';

const NOW = 1900000000000;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;

const utf8Bytes = text => Buffer.byteLength(text, 'utf8');

function game(over) {
  return {
    titleId: 'PPSA10000', name: 'Some Game', platform: 'ps5', installedVersion: '01.041.000', status: 'unknown',
    bestStoreVersion: null, latestOfficial: null, latestOfficialFirmware: null, latestInstallable: null, checkedAt: null, lines: [],
    ...over,
  };
}

function entry(over) {
  return {version: '01.052.000', formats: [], regions: [], note: null, newer: false, needsFirmware: null, size: null, date: null, notes: null, notesChars: null, ...over};
}

const GAMES = [
  game({titleId: 'PPSA00005', name: 'zebra', status: 'unknown'}),
  game({titleId: 'PPSA00004', name: 'Delta', status: 'up-to-date'}),
  game({titleId: 'PPSA00003', name: 'charlie', status: 'official-needs-fw'}),
  game({titleId: 'PPSA00002', name: 'Bravo', status: 'official-not-listed'}),
  game({titleId: 'PPSA00001', name: 'beta', status: 'update-listed'}),
  game({titleId: 'PPSA00006', name: 'Alpha', status: 'update-listed'}),
  game({titleId: 'PPSA00007', name: 'alpha two', status: 'up-to-date'}),
  game({titleId: 'PPSA00008', name: 'Hidden One', status: 'update-listed'}),
];
const HIDDEN = ['PPSA00008', 'PPSA77777'];
const ids = rows => rows.map(row => row.titleId);

test('FILTERS lists the filter tabs in order', () => {
  assert.deepEqual(FILTERS, ['all', 'updates', 'needsfw', 'current', 'unknown', 'hidden']);
});

test('buildRows orders by status, then by name without regard to case', () => {
  assert.deepEqual(ids(buildRows(GAMES, 'all', [])), [
    'PPSA00006', 'PPSA00001', 'PPSA00008', // update-listed: Alpha, beta, Hidden One
    'PPSA00002', // official-not-listed
    'PPSA00003', // official-needs-fw
    'PPSA00007', 'PPSA00004', // up-to-date: alpha two, Delta
    'PPSA00005', // unknown
  ]);
});

test('buildRows leaves its input alone and breaks name ties by title ID', () => {
  const games = [game({titleId: 'PPSA00002', name: 'Same'}), game({titleId: 'PPSA00001', name: 'same'})];
  const before = ids(games);
  assert.deepEqual(ids(buildRows(games, 'all', [])), ['PPSA00001', 'PPSA00002']);
  assert.deepEqual(ids(games), before);
});

test('buildRows filters: updates, needs FW, current, unknown, hidden', () => {
  assert.deepEqual(ids(buildRows(GAMES, 'all', HIDDEN)), ['PPSA00006', 'PPSA00001', 'PPSA00002', 'PPSA00003', 'PPSA00007', 'PPSA00004', 'PPSA00005']);
  assert.deepEqual(ids(buildRows(GAMES, 'updates', HIDDEN)), ['PPSA00006', 'PPSA00001', 'PPSA00002', 'PPSA00003']);
  assert.deepEqual(ids(buildRows(GAMES, 'needsfw', HIDDEN)), ['PPSA00003']);
  assert.deepEqual(ids(buildRows(GAMES, 'current', HIDDEN)), ['PPSA00007', 'PPSA00004']);
  assert.deepEqual(ids(buildRows(GAMES, 'unknown', HIDDEN)), ['PPSA00005']);
  assert.deepEqual(ids(buildRows(GAMES, 'hidden', HIDDEN)), ['PPSA00008']);
  assert.deepEqual(ids(buildRows(GAMES, 'updates', [])), ['PPSA00006', 'PPSA00001', 'PPSA00008', 'PPSA00002', 'PPSA00003']);
});

test('buildRows copes with odd input', () => {
  assert.deepEqual(buildRows(null, 'all', null), []);
  assert.deepEqual(buildRows(undefined, 'hidden', undefined), []);
  const odd = [null, game({titleId: 'PPSA00001', name: null, status: 'something-new'}), game({titleId: 'PPSA00002', name: 'A', status: 'up-to-date'})];
  assert.deepEqual(ids(buildRows(odd, 'all', [])), ['PPSA00002', 'PPSA00001']);
  assert.deepEqual(ids(buildRows(odd, 'no-such-filter', [])), ['PPSA00002', 'PPSA00001']);
});

test('summary counts the visible games, those with an update in a store and those that need a newer firmware', () => {
  assert.deepEqual(summary(GAMES, HIDDEN), {total: 7, updates: 2, needFirmware: 1});
  assert.deepEqual(summary(GAMES, []), {total: 8, updates: 3, needFirmware: 1});
  assert.deepEqual(summary(GAMES, ['PPSA00003']), {total: 7, updates: 3, needFirmware: 0});
  assert.deepEqual(summary([], []), {total: 0, updates: 0, needFirmware: 0});
  assert.deepEqual(summary(null, null), {total: 0, updates: 0, needFirmware: 0});
});

test('stepFilter walks the tabs and wraps around', () => {
  assert.equal(stepFilter('all', 1), 'updates');
  assert.equal(stepFilter('hidden', 1), 'all');
  assert.equal(stepFilter('all', -1), 'hidden');
  assert.equal(stepFilter('unknown', -1), 'current');
  assert.equal(stepFilter('bogus', 1), 'all');
});

test('toggleHidden adds and removes a title ID without changing its input', () => {
  const hidden = ['PPSA00001'];
  assert.deepEqual(toggleHidden(hidden, 'PPSA00002'), ['PPSA00001', 'PPSA00002']);
  assert.deepEqual(toggleHidden(hidden, 'PPSA00001'), []);
  assert.deepEqual(hidden, ['PPSA00001']);
  assert.deepEqual(toggleHidden(null, 'PPSA00002'), ['PPSA00002']);
  assert.deepEqual(toggleHidden(hidden, null), ['PPSA00001']);
});

test('countByStatus has every status', () => {
  assert.deepEqual(countByStatus(GAMES), {
    'update-listed': 3, 'official-not-listed': 1, 'official-needs-fw': 1, 'up-to-date': 2, unknown: 1,
  });
  assert.deepEqual(countByStatus([]), {
    'update-listed': 0, 'official-not-listed': 0, 'official-needs-fw': 0, 'up-to-date': 0, unknown: 0,
  });
});

test('ageText', () => {
  assert.equal(ageText(null, NOW), 'never');
  assert.equal(ageText(undefined, NOW), 'never');
  assert.equal(ageText(0, NOW), 'never');
  assert.equal(ageText(NOW - 30000, NOW), 'just now');
  assert.equal(ageText(NOW + 5000, NOW), 'just now'); // clock set back
  assert.equal(ageText(NOW - 12 * MINUTE, NOW), '12 min ago');
  assert.equal(ageText(NOW - 59 * MINUTE - 59000, NOW), '59 min ago');
  assert.equal(ageText(NOW - 3 * HOUR, NOW), '3 h ago');
  assert.equal(ageText(NOW - 23 * HOUR, NOW), '23 h ago');
  assert.equal(ageText(NOW - 49 * HOUR, NOW), '2 d ago');
});

test('displayName keeps names drawable (Review Focus 5)', () => {
  assert.equal(displayName('Crash™ Bandicoot® – N. Sane “Trilogy”'), 'Crash Bandicoot - N. Sane "Trilogy"');
  const astro = displayName('ASTRO BOT ゲーム');
  assert.ok(astro.startsWith('ASTRO BOT'));
  for (let i = 0; i < astro.length; i++) assert.ok(astro.charCodeAt(i) <= 0x024f, `char ${i} of ${JSON.stringify(astro)}`);
  assert.equal(displayName('Pokémon – Größe'), 'Pokémon - Größe');
  assert.equal(displayName('It’s…  a\ttest\u0000'), "It's... a test");
  assert.equal(displayName('ＦＩＮＡＬ　ＦＡＮＴＡＳＹ'), 'FINAL FANTASY');
  const emoji = displayName('Game \u{1F3AE}\u{1F3AE} Deluxe');
  for (let i = 0; i < emoji.length; i++) assert.ok(emoji.charCodeAt(i) <= 0x024f);
  for (const odd of [null, undefined, 42, {}, '']) assert.equal(displayName(odd), '');
});

test('gameLabel falls back to the title ID when nothing readable is left', () => {
  assert.equal(gameLabel(game({name: 'Some Game'})), 'Some Game');
  assert.equal(gameLabel(game({titleId: 'PPSA12345', name: 'ゲーム'})), 'PPSA12345');
  assert.equal(gameLabel(game({titleId: 'PPSA12345', name: null})), 'PPSA12345');
  assert.equal(gameLabel(null), '');
});

test('clip keeps text under the byte limit (Review Focus 5)', () => {
  const long = clip('x'.repeat(400));
  assert.ok(long.length <= 200);
  assert.ok(long.endsWith('...'));
  assert.equal(clip('short'), 'short');
  const accents = clip('é'.repeat(100));
  assert.ok(utf8Bytes(accents) <= 200);
  const manyAccents = clip('é'.repeat(300));
  assert.ok(utf8Bytes(manyAccents) <= 200);
  assert.ok(manyAccents.endsWith('...'));
  const cjk = clip('ゲ'.repeat(300), 100);
  assert.ok(utf8Bytes(cjk) <= 100);
  const emoji = clip('\u{1F3AE}'.repeat(100), 50);
  assert.ok(utf8Bytes(emoji) <= 50);
  assert.ok(!/[\ud800-\udbff]$/.test(emoji.slice(0, -3)), 'no cut surrogate pair');
  assert.equal(clip(null), '');
  assert.equal(clip(1234), '1234');
  assert.ok(utf8Bytes(clip('abcdef', 2)) <= 2);
});

test('shortVersion: no leading zero, no all-zero third group', () => {
  assert.equal(shortVersion('01.041.000'), '1.041');
  assert.equal(shortVersion('01.00'), '1.00');
  assert.equal(shortVersion('v01.052'), '1.052');
  assert.equal(shortVersion('03.000.005'), '3.000.005');
  assert.equal(shortVersion('01.800.700'), '1.800.700');
  assert.equal(shortVersion('01.000.000'), '1.000');
  assert.equal(shortVersion('10.020.000'), '10.020');
  assert.equal(shortVersion('00.90'), '0.90');
  assert.equal(shortVersion(' 01.07 '), '1.07');
  assert.equal(shortVersion('01.052.000.001'), '1.052.000.001');
  assert.equal(shortVersion(null), '?');
  assert.equal(shortVersion('Latest'), '?');
});

const parts = segments => segments.map(part => `${part.text}:${part.tone}`).join(' ');

test('rowStatus: something newer reads "-> new", after the installed version when that fits', () => {
  assert.equal(parts(rowStatus(game({status: 'update-listed', bestStoreVersion: 'v01.052'}))), '1.041:dim →:dim 1.052:update');
  assert.equal(parts(rowStatus(game({status: 'official-not-listed', latestOfficial: '01.060.000', latestInstallable: '01.056.000'}))),
    '1.041:dim →:dim 1.056:official official:official');
  assert.equal(parts(rowStatus(game({status: 'official-not-listed', latestOfficial: '01.060.000'}))), '1.041:dim →:dim 1.060:official official:official');
  assert.equal(parts(rowStatus(game({status: 'official-needs-fw', latestOfficial: '01.056.000', latestOfficialFirmware: '14.00'}))),
    '→:dim 1.056:plain needs FW 14.00:warn');
  assert.equal(parts(rowStatus(game({status: 'official-needs-fw', latestOfficialFirmware: '14.00'}))), 'needs FW 14.00:warn');
  assert.equal(parts(rowStatus(game({status: 'official-needs-fw', latestOfficial: '01.056.000'}))), '→:dim 1.056:plain needs newer FW:warn');
  assert.equal(parts(rowStatus(game({status: 'up-to-date'}))), 'up to date:dim');
  assert.equal(parts(rowStatus(game({status: 'unknown'}))), 'unknown:dim');
  assert.equal(parts(rowStatus(game({status: 'something-new'}))), 'unknown:dim');
  assert.equal(parts(rowStatus(null)), 'unknown:dim');
});

test('rowStatus: a store version that needs a newer firmware is not green', () => {
  const warned = game({
    status: 'update-listed', bestStoreVersion: '01.052.000',
    lines: [{sourceId: 'blackbox', kind: 'store', state: 'ok', entries: [entry({version: 'v01.052', newer: true, needsFirmware: '14.20'}), entry({version: '01.050.000', newer: true})]}],
  });
  assert.equal(parts(rowStatus(warned)), '→:dim 1.052:plain needs FW 14.20:warn');
});

test('rowStatus: what does not fit the status column gives way piece by piece, never half a value', () => {
  const long = game({installedVersion: '01.000.000', status: 'official-not-listed', latestOfficial: '03.000.005'});
  assert.equal(parts(rowStatus(long)), '→:dim 3.000.005:official official:official');
  const fits = game({installedVersion: '01.000.001', status: 'update-listed', bestStoreVersion: '03.000.005'});
  assert.equal(parts(rowStatus(fits)), '1.000.001:dim →:dim 3.000.005:update');
  // A long version and the warning: the warning alone.
  const warning = game({status: 'official-needs-fw', latestOfficial: '03.000.005', latestOfficialFirmware: '14.00'});
  assert.equal(parts(rowStatus(warning)), 'needs FW 14.00:warn');
  const views = [long, fits, warning];
  for (const status of ['update-listed', 'official-not-listed', 'official-needs-fw', 'up-to-date', 'unknown']) {
    views.push(game({status, bestStoreVersion: '01.052', latestOfficial: '01.056.000', latestOfficialFirmware: '14.00'}));
    views.push(game({status, installedVersion: '10.041.000', bestStoreVersion: '10.052', latestOfficial: '10.056.000', latestOfficialFirmware: '14.00'}));
  }
  for (const view of views) {
    const segments = rowStatus(view);
    assert.ok(segments.reduce((sum, piece) => sum + piece.text.length, segments.length - 1) <= 23, parts(segments));
  }
});

test('firmwareText: the configured value wins, shown as MM.mm', () => {
  assert.equal(firmwareText('13.60', null), '13.60');
  assert.equal(firmwareText('13.60.00.07', '9.00'), '9.00');
  assert.equal(firmwareText('13.60.00.07', null), '13.60');
  assert.equal(firmwareText(' 13.60 ', null), '13.60');
  assert.equal(firmwareText('macOS 15.1', '13.60'), '13.60');
  assert.equal(firmwareText(null, '13.60'), '13.60');
  // The kernel's long form is never shown raw.
  assert.equal(firmwareText('13.600.001', null), '13.60');
  assert.equal(firmwareText('13.600.001', '12.000.001'), '12.00');
  assert.equal(firmwareText('4.030.001', null), '4.03');
  assert.equal(firmwareText('9.00', 'not a firmware'), '9.00');
  assert.equal(firmwareText(undefined, null), null);
  assert.equal(firmwareText('unknown', 'also unknown'), null);
  assert.equal(firmwareText(1360, null), null);
});

// ---------- detail pane ----------

const notesLine = (entries, over) => ({sourceId: 'notes-updatecrazy', kind: 'notes', state: entries.length ? 'ok' : 'no-data', stale: false, entries, ...over});
const official = (entries, over) => ({sourceId: 'official-prospero', kind: 'official', state: 'ok', stale: false, entries, ...over});
const store = (sourceId, entries, over) => ({sourceId, kind: 'store', state: entries.length ? 'ok' : 'no-data', stale: false, entries, ...over});

const tileTexts = view => view.tiles.map(tile => `${tile.label}|${tile.value}|${tile.tone}${tile.frame ? ' framed' : ''}|${parts(tile.sub)}`);
function rowText(row) {
  const source = `${row.source}${row.mark ? `[${row.mark}]` : ''}`;
  if (row.kind === 'official') return [row.version, row.date, row.size, row.warn].join(' | ');
  if (row.kind === 'store') return [source, `${row.version}:${row.tone}`, row.warn, row.facts, row.note].join(' | ');
  if (row.kind === 'note') return `> ${row.text}`;
  return `${source} | ${row.text}`;
}
const tableTexts = table => (table ? [`# ${table.heading}`].concat(table.rows.map(rowText)) : null);
const changelogTexts = view => (view.changelog ? [`# ${view.changelog.heading}`]
  .concat(view.changelog.entries.flatMap(item => [`${item.version} · ${item.meta}${item.mark ? ` [${item.mark}]` : ''}`].concat(item.items.map(text => `- ${text}`))))
  .concat(view.changelog.note ? [`(${view.changelog.note})`] : []) : null);
const tileOf = (view, label) => tileTexts(view).find(text => text.startsWith(`${label}|`));
// What the pane counts against its room, in table rows: the taller table, and for the changelog its
// heading (a row and a half) and five sixths of a row per version, per line of it and for the line that closes it.
const changelogRows = view => view.changelog.entries.reduce((sum, item) => sum + 1 + item.items.length, 0) + (view.changelog.note ? 1 : 0);
const unitCount = view => Math.max(view.official ? view.official.rows.length : 0, view.stores ? view.stores.rows.length : 0)
  + (view.changelog ? (9 + 5 * changelogRows(view)) / 6 : 0);

test('detailView: three readout tiles say installed, in stores and official latest', () => {
  const view = detailView(game({
    status: 'update-listed', bestStoreVersion: '01.052.000', latestOfficial: '01.056.000', latestInstallable: '01.056.000', checkedAt: NOW - 12 * MINUTE,
    lines: [
      official([entry({version: '01.056.000', newer: true, size: '140.3 GB', date: '2026-06-25'}), entry({newer: true, date: '2026-03-01'})]),
      store('blackbox', [entry({formats: ['PKG', 'FFPFSC'], newer: true})]),
      store('overdrive', [entry({version: 'v01.052', newer: true}), entry({version: '01.041'})]),
      store('dlpsgame', [entry({version: '01.041', formats: ['exFAT']})]),
    ],
  }), NOW);
  assert.deepEqual(tileTexts(view), [
    'Installed|1.041|plain|on this console:dim',
    'In stores|1.052|update framed|blackbox, overdrive:dim',
    'Official latest|1.056|plain|2026-06-25:dim',
  ]);
  assert.deepEqual(view.tiles.map(tile => tile.isVersion), [true, true, true]);
  // A word in place of a version is told apart: it is not drawn in the large size.
  const bare = detailView(game({installedVersion: null, lines: [official([], {state: 'never'}), store('blackbox', [])]}), NOW);
  assert.deepEqual(bare.tiles.map(tile => `${tile.value} ${tile.isVersion}`), ['unknown false', 'not listed false', 'not checked false']);
});

test('detailView tiles, in stores: cyan and framed only when newer and obtainable', () => {
  const stores = (...lines) => tileOf(detailView(game({lines}), NOW), 'In stores');
  assert.equal(stores(store('dlpsgame', [entry({version: '01.041'})])), 'In stores|1.041|plain|dlpsgame:dim');
  assert.equal(stores(store('dlpsgame', [entry({version: '01.030'})]), store('blackbox', [])), 'In stores|1.030|dim|dlpsgame:dim');
  // The one line under the number is the firmware warning then; the table names the stores.
  assert.equal(stores(store('blackbox', [entry({newer: true, needsFirmware: '14.20'})])), 'In stores|1.052|plain|needs FW 14.20:warn');
  assert.equal(stores(store('blackbox', []), store('overdrive', [], {state: 'error'})), 'In stores|not listed|dim|');
  assert.equal(stores(store('blackbox', [], {state: 'never'}), store('overdrive', [], {state: 'error'})), 'In stores|not checked|dim|');
  assert.equal(stores(store('blackbox', [], {state: 'error'})), 'In stores|unavailable|dim|');
  assert.equal(stores(official([entry()])), 'In stores|no sources|dim|');
  assert.equal(stores(store('overdrive', [entry({version: 'Latest', formats: ['PKG']})])), 'In stores|listed|plain|version unknown:dim');
  // A version beats "listed, version unknown"; the names are those of the sources that have it.
  assert.equal(stores(store('overdrive', [entry({version: null})]), store('fpkgi', [entry({newer: true})])), 'In stores|1.052|update framed|fpkgi:dim');
  // Too many names for the line: the first ones and a count.
  const four = ['blackbox', 'overdrive', 'dlpsgame', 'fpkgi'].map(id => store(id, [entry({newer: true})]));
  assert.equal(stores(...four), 'In stores|1.052|update framed|blackbox + 3 more:dim');
  assert.equal(stores(...four.slice(0, 2)), 'In stores|1.052|update framed|blackbox, overdrive:dim');
});

test('detailView tiles, official: violet when only official, the firmware warning, "same as installed"', () => {
  const tile = view => tileOf(detailView(view, NOW), 'Official latest');
  const newest = entry({version: '01.056.000', newer: true, date: '2026-06-25'});
  assert.equal(tile(game({status: 'official-not-listed', lines: [official([newest])]})), 'Official latest|1.056|official|2026-06-25:dim');
  assert.equal(tile(game({status: 'update-listed', lines: [official([newest])]})), 'Official latest|1.056|plain|2026-06-25:dim');
  // One line under the number: the warning takes the place of the date, which the table has.
  assert.equal(tile(game({status: 'official-needs-fw', lines: [official([{...newest, needsFirmware: '14.00'}])]})),
    'Official latest|1.056|plain|needs FW 14.00:warn');
  // The newest needs a newer firmware, an older one does not: the tile is about the newest.
  assert.equal(tile(game({status: 'official-not-listed', lines: [official([{...newest, needsFirmware: '14.00'}, entry({newer: true})])]})),
    'Official latest|1.056|plain|needs FW 14.00:warn');
  assert.equal(tile(game({status: 'up-to-date', lines: [official([entry({version: 'v01.041', date: '2025-01-01'})])]})), 'Official latest|1.041|plain|same as installed:dim');
  assert.equal(tile(game({lines: [official([newest], {stale: true})]})), 'Official latest|1.056|plain|2026-06-25:dim stale:warn');
  assert.equal(tile(game({lines: [official([{...newest, needsFirmware: '14.00'}], {stale: true})]})), 'Official latest|1.056|plain|needs FW 14.00:warn stale:warn');
  assert.equal(tile(game({lines: [official([], {state: 'never'})]})), 'Official latest|not checked|dim|');
  assert.equal(tile(game({lines: [official([], {state: 'error'})]})), 'Official latest|unavailable|dim|');
  assert.equal(tile(game({lines: [official([], {state: 'no-data'})]})), 'Official latest|no patches|dim|');
  assert.equal(tile(game({lines: [official([], {state: 'no-data', stale: true})]})), 'Official latest|no patches|dim|stale:warn');
  assert.equal(tile(game({lines: [store('blackbox', [])]})), 'Official latest|no sources|dim|');
});

test('detailView tiles: a PS4 title whose installed version is not known', () => {
  const view = detailView(game({
    platform: 'ps4', installedVersion: null, status: 'unknown',
    lines: [official([entry({version: '01.07', date: '2019-03-01'})], {sourceId: 'official-orbis'}), store('blackbox', [entry({version: '01.07', formats: ['PKG']})])],
  }), NOW);
  assert.deepEqual(tileTexts(view), ['Installed|unknown|dim|could not be read:dim', 'In stores|1.07|plain|blackbox:dim', 'Official latest|1.07|plain|2019-03-01:dim']);
  assert.equal(view.official, null, 'nothing is known to be newer: the stores have the whole width');
  assert.equal(tileTexts(detailView(game({installedVersion: 'weird'}), NOW))[0], 'Installed|unknown|dim|could not be read:dim');
});

test('detailView: the table of official versions newer than installed, newest first', () => {
  const view = detailView(game({
    status: 'official-not-listed', latestOfficial: '01.060.000', latestInstallable: '01.056.000', checkedAt: NOW - 2 * MINUTE,
    lines: [official([
      entry({version: '01.052.000', newer: true, size: '3.1 GB', date: '2026-03-01'}),
      entry({version: '01.060.000', newer: true, needsFirmware: '14.00', size: '1.2 GB', date: '2026-07-01'}),
      entry({version: '01.056.000', newer: true, date: '2026-06-25'}),
      entry({version: '01.041.000', size: '90 GB', date: '2025-02-04'}),
    ])],
  }), NOW, 40);
  assert.deepEqual(tableTexts(view.official), [
    '# Official, newer than installed',
    '1.060 | 2026-07-01 | 1.2 GB | needs FW 14.00',
    '1.056 | 2026-06-25 |  | ',
    '1.052 | 2026-03-01 | 3.1 GB | ',
  ]);
  // No store source: when it was checked stands alone where the stores table would be.
  assert.deepEqual(tableTexts(view.stores), ['# checked 2 min ago']);
});

test('detailView: official versions that do not fit end in a count of the older ones', () => {
  const entries = [];
  for (let i = 1; i <= 6; i++) entries.push(entry({version: `01.05${i}.000`, newer: true}));
  const rows = units => detailView(game({lines: [official(entries)]}), NOW, units).official.rows.map(rowText);
  assert.equal(rows(6).length, 6);
  assert.deepEqual(rows(5), ['1.056 |  |  | ', '1.055 |  |  | ', '1.054 |  |  | ', '1.053 |  |  | ', ' | + 2 older']);
  assert.deepEqual(rows(2), ['1.056 |  |  | ', ' | + 5 older']);
  assert.deepEqual(rows(1), ['1.056 |  |  | ']);
});

test('detailView: two official sources are one table, the same version once with the facts first stated', () => {
  const view = detailView(game({lines: [
    official([entry({version: '01.056.000', newer: true, date: '2026-06-25'})]),
    official([entry({version: 'v01.056', newer: true, size: '140.3 GB', date: 'other'}), entry({newer: true})], {sourceId: 'official-sony'}),
  ]}), NOW, 40);
  assert.deepEqual(view.official.rows.map(rowText), ['1.056 | 2026-06-25 | 140.3 GB | ', '1.052 |  |  | ']);
});

const LONG_NOTE = 'Fixed a crash when loading a save made in an older version of the game. Improved performance in the capital. Fixed [link] and several quest blockers reported by players.';

function notesView(noteEntries, over) {
  return game({
    status: 'update-listed', bestStoreVersion: '01.052.000', latestOfficial: '01.056.000', latestInstallable: '01.056.000', checkedAt: NOW - 2 * MINUTE,
    lines: [
      official([entry({version: '01.056.000', newer: true, size: '140.3 GB', date: '2026-06-25'}), entry({newer: true})]),
      notesLine(noteEntries, over),
      store('blackbox', [entry({formats: ['PKG'], newer: true})]),
    ],
  });
}

test('detailView: the changelog lists the newer versions that have notes, newest first, each with where its text is from', () => {
  const view = detailView(notesView([
    entry({version: '01.056.000', newer: true, date: '2026-06-26', notes: LONG_NOTE}),
    entry({version: '01.052.000', newer: true, date: '2026-03-02', notes: 'Older text.'}),
  ]), NOW, 40);
  assert.deepEqual(tableTexts(view.official), ['# Official, newer than installed', '1.056 | 2026-06-25 | 140.3 GB | ', '1.052 |  |  | ']);
  assert.deepEqual(tableTexts(view.stores), ['# Stores · checked 2 min ago', 'blackbox | 1.052:update |  | PKG | ']);
  assert.deepEqual(changelogTexts(view), [
    '# Changelog',
    // The day the version came out; the day of the note where that is not known.
    '1.056 · 2026-06-25 · updatecrazy · unofficial',
    '- Fixed a crash when loading a save made in an older version of the game',
    '- Improved performance in the capital',
    '- Fixed [link] and several quest blockers reported by players',
    '1.052 · 2026-03-02 · updatecrazy · unofficial',
    '- Older text',
  ]);
  assert.deepEqual(changelogEntries(notesView([entry({version: '01.056.000', newer: true, notes: 'Text.'})])),
    [{version: '1.056', meta: '2026-06-25 · updatecrazy · unofficial', mark: '', items: ['Text']}]);
  // An entry without text, one whose text only points at the notes, and a note for a version that is not a newer official one: none.
  const second = detailView(notesView([
    entry({version: '01.056.000', newer: true, notes: null}),
    entry({version: '01.060.000', newer: true, notes: 'For no official version.'}),
    entry({newer: true, notes: 'Read the full patch notes below.'}),
  ]), NOW, 40);
  assert.deepEqual(changelogTexts(second), ['# Changelog', '(No notes found for the newer versions.)']);
});

test('detailView: the changelog holds at most four lines of the newest version and two of an older one, each on one row', () => {
  const many = 'Fixed one. Fixed two. Fixed three. Fixed four. Fixed five. Fixed six.';
  const wide = `Fixed ${'a very long description of what went wrong '.repeat(4)}in the garage.`;
  const view = detailView(notesView([
    entry({version: '01.056.000', newer: true, notes: `${wide} ${many}`}),
    entry({version: '01.052.000', newer: true, notes: many}),
  ]), NOW, 40);
  assert.deepEqual(view.changelog.entries.map(item => item.items.length), [4, 2]);
  assert.deepEqual(view.changelog.entries[1].items, ['Fixed one', 'Fixed two']);
  assert.ok(view.changelog.entries[0].items[0].endsWith('...'));
  for (const item of view.changelog.entries) for (const line of item.items) assert.ok(line.length <= 76, line);
});

test('detailView: a changelog without notes says so in one line; the stale mark and other source names', () => {
  const texts = (entries, over) => changelogTexts(detailView(notesView(entries, over), NOW));
  assert.deepEqual(texts([]), ['# Changelog', '(No notes found for the newer versions.)']);
  assert.deepEqual(texts([], {state: 'never'}), ['# Changelog', '(Notes for the newer versions: not checked yet.)']);
  assert.deepEqual(texts([], {state: 'error'}), ['# Changelog', '(Notes for the newer versions: unavailable.)']);
  assert.deepEqual(texts([entry({version: '01.056.000', newer: true, notes: 'Text.'})], {stale: true}),
    ['# Changelog', '1.056 · 2026-06-25 · updatecrazy · unofficial [stale]', '- Text']);
  assert.deepEqual(texts([entry({version: '01.056.000', newer: true, notes: 'Text.'})], {sourceId: 'patch-site'}),
    ['# Changelog', '1.056 · 2026-06-25 · patch-site · unofficial', '- Text']);
  // No notes source and no official preview: no changelog. Nor for a game that is up to date.
  const none = notesView([]);
  assert.equal(detailView({...none, lines: none.lines.filter(line => line.kind !== 'notes')}, NOW).changelog, null);
  assert.equal(detailView(game({lines: [official([entry({version: '01.041.000'})]), notesLine([])]}), NOW).changelog, null);
});

test('detailView: the official patch-notes previews of a PS4 title stand in the changelog as "official"', () => {
  const ps4 = entries => game({
    platform: 'ps4', installedVersion: '01.00', status: 'update-listed', bestStoreVersion: '01.07', checkedAt: NOW,
    lines: [
      official(entries, {sourceId: 'official-orbis'}),
      store('blackbox', [entry({version: '01.07', formats: ['PKG'], regions: ['EUR'], newer: true})]),
    ],
  });
  const view = detailView(ps4([
    entry({version: '01.07', newer: true, date: '2019-03-01', notes: 'Bug fixes.', notesChars: 10}),
    entry({version: '01.06', newer: true, notes: 'Stability.', notesChars: 10}),
    entry({version: '01.03', newer: true, date: '2018-04-05', notes: null, notesChars: 0}),
  ]), NOW, 40);
  assert.deepEqual(tableTexts(view.official), ['# Official, newer than installed', '1.07 | 2019-03-01 |  | ', '1.06 |  |  | ', '1.03 | 2018-04-05 |  | ']);
  assert.deepEqual(changelogTexts(view), ['# Changelog', '1.07 · 2019-03-01 · orbis · official', '- Bug fixes', '1.06 · orbis · official', '- Stability']);
  assert.deepEqual(tableTexts(view.stores), ['# Stores · checked just now', 'blackbox | 1.07:update |  | PKG · EUR | ']);
  // A preview that is the start of a longer text says how much of it this is.
  const preview = "- Fixed an issue in which player wouldn't be able to access the Basement after skipping Tutorial - Fixed an issue";
  const cutShort = detailView(ps4([entry({version: '01.07', newer: true, date: '2019-03-01', notes: preview, notesChars: 280})]), NOW, 40);
  assert.deepEqual(changelogTexts(cutShort), [
    '# Changelog',
    `1.07 · 2019-03-01 · orbis · official · first ${preview.length} of 280 chars`,
    "- Fixed an issue in which player wouldn't be able to access the Basement...",
  ]);
  // No previews at all, and no notes source: nothing to head.
  assert.equal(detailView(ps4([entry({version: '01.07', newer: true})]), NOW, 40).changelog, null);
});

test('detailView: an official preview and an unofficial note for one version: one entry, the longer text, the official one among equals', () => {
  const both = (preview, note) => changelogTexts(detailView(game({installedVersion: '01.041.000', checkedAt: NOW, lines: [
    official([entry({version: '01.056.000', newer: true, notes: preview})], {sourceId: 'official-orbis'}),
    notesLine([entry({version: '01.056.000', newer: true, notes: note})]),
  ]}), NOW, 40));
  assert.deepEqual(both('Bug fixes.', 'Fixed a crash in the garage.'), ['# Changelog', '1.056 · updatecrazy · unofficial', '- Fixed a crash in the garage']);
  assert.deepEqual(both('Fixed a crash in the garage.', 'Bug fixes.'), ['# Changelog', '1.056 · orbis · official', '- Fixed a crash in the garage']);
  assert.deepEqual(both('Bug fixes.', 'Stability.'), ['# Changelog', '1.056 · orbis · official', '- Bug fixes']);
  // A text that says nothing gives way to one that does.
  assert.deepEqual(both('Bug fixes.', 'Read the official patch notes details for PS4 and PS5.'), ['# Changelog', '1.056 · orbis · official', '- Bug fixes']);
});

// ---------- changelog: what a note says, in short lines ----------

test('summariseNotes: the texts of the notes sites lose their openings and fall into lines', () => {
  const wide = {maxChars: 120};
  assert.deepEqual(summariseNotes('The latest KCD2 patch 1.5.6 adds a travelling minstrel with a short side quest, a new controller layout option, '
    + 'fixes a stuck dialogue in a village tavern, ...', wide),
  ['Adds a travelling minstrel with a short side quest, a new controller layout option', 'Fixes a stuck dialogue in a village tavern...']);
  assert.deepEqual(summariseNotes('The latest KCD2 patch 1.5.5 hides a history book in several villages. Players can now read new pages at the crossroads inn, ...', wide),
    ['Hides a history book in several villages', 'Players can now read new pages at the crossroads inn...']);
  assert.deepEqual(summariseNotes('Pitlane Works has pushed out a small Rally Legends 2 update for both consoles, and this fixes the save data issue that some '
    + 'players hit after the last patch. The update is now live on PS4 and PS5, and', {...wide, cut: true}),
  ['Fixes the save data issue that some players hit after the last patch']);
  assert.deepEqual(summariseNotes('As expected, Pitlane Works has released Rally Legends 2 update 1.042 today, and this adds night stages to three countries '
    + 'and fixes the co-driver calls that came late.', wide),
  ['Adds night stages to three countries', 'Fixes the co-driver calls that came late']);
  assert.deepEqual(summariseNotes('According to the official patch notes, this update fixes crashes; improves loading times • adds a photo mode', wide),
    ['Fixes crashes', 'Improves loading times', 'Adds a photo mode']);
  assert.deepEqual(summariseNotes('Rally Legends 2 update 1.042 is now available on PS5 and PS4. It adds night stages.', wide), ['Adds night stages']);
  assert.deepEqual(summariseNotes('Version 1.5.6 brings new maps.\nThe update also fixes two crashes!', wide), ['Brings new maps', 'Fixes two crashes!']);
});

test('summariseNotes: an official preview: its bullets, and a last one that was cut', () => {
  const preview = "- Fixed an issue in which player wouldn't be able to access the Basement after skipping Tutorial - Fixed an issue";
  assert.deepEqual(summariseNotes(preview, {cut: true}), ["Fixed an issue in which player wouldn't be able to access the Basement..."]);
  assert.deepEqual(summariseNotes(preview, {cut: true, maxChars: 120}), ["Fixed an issue in which player wouldn't be able to access the Basement after skipping Tutorial"]);
  assert.deepEqual(summariseNotes('- Fixed the garage - Added two liveries for the', {cut: true}), ['Fixed the garage', 'Added two liveries...']);
  assert.deepEqual(summariseNotes('* Fixed the garage * Added two liveries'), ['Fixed the garage', 'Added two liveries']);
  assert.deepEqual(summariseNotes('Bug fixes.'), ['Bug fixes']);
  assert.deepEqual(summariseNotes('Stability improvements'), ['Stability improvements'], 'short already: as it is');
});

test('summariseNotes: splits only where the text is a list', () => {
  assert.deepEqual(summariseNotes('Fixed a crash in the garage, improved loading times and added two liveries.'),
    ['Fixed a crash in the garage', 'Improved loading times', 'Added two liveries']);
  // Not lists: a clause between commas, "fixes" as a thing, a dash in a name, a number with dots, an abbreviation.
  for (const whole of [
    'Fixed an issue where, after loading, the game crashed',
    'Adds stability improvements and fixes for crashes',
    'Iron Requiem - Complete Edition gets new maps',
    'Players on 1.5.6 keep their saves',
    'New tracks, e.g. Monza and Spa',
  ]) assert.deepEqual(summariseNotes(`${whole}.`, {maxChars: 120}), [whole], whole);
});

test('summariseNotes: nothing invented: lines that say nothing, twice the same and the caps', () => {
  for (const nothing of [
    'Read the official Rally Legends 2 update patch notes details for PS4, PC, PS5 and Xbox Series X.',
    'Rally Legends 2 update 1.042 is now available on PS5 and PS4.',
    'Here are the full patch notes.', 'Check out the details below!', '...', '???? ??', '', '   ', null, undefined, 7,
  ]) assert.deepEqual(summariseNotes(nothing), [], String(nothing));
  assert.deepEqual(summariseNotes('Bug fixes. Bug fixes. BUG FIXES. Stability. Read the full patch notes here.'), ['Bug fixes', 'Stability']);
  assert.deepEqual(summariseNotes('One fix. Two fixes. Three fixes. Four fixes. Five fixes.'), ['One fix', 'Two fixes', 'Three fixes', 'Four fixes']);
  assert.deepEqual(summariseNotes('One fix. Two fixes. Three fixes.', {maxItems: 2}), ['One fix', 'Two fixes']);
  // A long line ends at a word, with "...".
  assert.deepEqual(summariseNotes('Fixed the garage door that would not open after a race in the rain.', {maxChars: 40}), ['Fixed the garage door that would not...']);
  assert.deepEqual(summariseNotes('Supercalifragilisticexpialidocious and more.', {maxChars: 12}), ['Supercali...']);
  // Every word of a line is a word of the text, in its order.
  const text = 'The latest KCD2 patch 1.5.6 adds a travelling minstrel with a short side quest, a new controller layout option, fixes a stuck dialogue in a village tavern, ...';
  for (const line of summariseNotes(text)) {
    const words = line.replace(/\.\.\.$/, '').toLowerCase().split(' ');
    const source = text.toLowerCase().replace(/,(?= fixes)/, '').split(' ');
    const at = source.indexOf(words[0]);
    assert.ok(at >= 0, line);
    assert.deepEqual(source.slice(at, at + words.length - 1), words.slice(0, -1), line);
  }
});

test('summariseNotes: letters beyond ASCII are whole letters, and a line fits a text node', () => {
  const czech = 'úprava přidává nové úrovně. Opravuje pády při načítání. Žluťoučký kůň úpěl ďábelské ódy a tento řádek je tak dlouhý, že se celý nevejde.';
  assert.deepEqual(summariseNotes(czech, {maxChars: 40}), ['Úprava přidává nové úrovně', 'Opravuje pády při načítání', 'Žluťoučký kůň úpěl ďábelské ódy a...']);
  const long = summariseNotes(`${'žluťoučký '.repeat(40)}kůň.`, {maxChars: 400});
  assert.equal(long.length, 1);
  assert.ok(utf8Bytes(long[0]) <= 255, String(utf8Bytes(long[0])));
  assert.ok(long[0].endsWith('...'));
});

test('fitChangelog: the newest versions that fit, and how many are left out', () => {
  const entries = [4, 2, 2, 2, 2, 2].map((count, index) => ({version: `1.0${9 - index}`, meta: 'x', mark: '', items: Array.from({length: count}, (_, i) => `line ${i + 1}`)}));
  const shape = (list, lines) => {
    const fitted = fitChangelog(list, lines);
    return `${fitted.entries.map(item => item.items.length).join('+')} more ${fitted.more}`;
  };
  assert.equal(shape(entries, 40), '4+2+2+2+2+2 more 0');
  assert.equal(shape(entries, 20), '4+2+2+2+2+2 more 0', 'six rows for the versions, fourteen for their lines');
  assert.equal(shape(entries, 19), '4+2+2+2+2+1 more 0');
  assert.equal(shape(entries, 17), '4+2+2+2+1 more 1', 'the line that counts the rest takes a row');
  assert.equal(shape(entries, 8), '4+1 more 4');
  assert.equal(shape(entries, 5), '3 more 5');
  assert.equal(shape(entries, 3), '1 more 5');
  assert.equal(shape(entries, 2), ' more 6', 'no room for a version and a line of it next to the count');
  assert.equal(shape(entries, 0), ' more 6');
  assert.equal(shape(entries.slice(0, 1), 5), '4 more 0');
  assert.equal(shape(entries.slice(0, 1), 3), '2 more 0', 'one version: no count to keep a row for');
  assert.equal(shape(entries.slice(0, 2), 6), '4 more 1', 'the newest version has its lines first');
  assert.equal(shape(entries.slice(0, 2), 7), '4+1 more 0');
  assert.equal(shape(entries.slice(0, 2), 4), '2 more 1');
  assert.equal(shape([], 5), ' more 0');
  // In order, the newest first; what is shown of a version are its first lines.
  const fitted = fitChangelog(entries, 8);
  assert.deepEqual(fitted.entries.map(item => item.version), ['1.09', '1.08']);
  assert.deepEqual(fitted.entries[1].items, ['line 1']);
  assert.equal(entries[1].items.length, 2, 'the entries given are left as they are');
  for (let lines = 0; lines <= 24; lines++) {
    const some = fitChangelog(entries, lines);
    const used = some.entries.reduce((sum, item) => sum + 1 + item.items.length, 0) + (some.more ? 1 : 0);
    assert.ok(used <= Math.max(1, lines), `${lines}: ${used}`);
    assert.equal(some.entries.length + some.more, entries.length);
    for (const item of some.entries) assert.ok(item.items.length >= 1);
  }
});

test('detailView: more versions with notes than the pane holds: the newest, then a count of the older ones', () => {
  const versions = [];
  const notes = [];
  for (let i = 6; i >= 1; i--) {
    versions.push(entry({version: `01.05${i}.000`, newer: true, date: `2026-0${i}-01`}));
    notes.push(entry({version: `01.05${i}.000`, newer: true, notes: `Fixed thing ${i}. Added thing ${i}. Improved thing ${i}.`}));
  }
  const six = game({installedVersion: '01.041.000', checkedAt: NOW, lines: [official(versions), notesLine(notes), store('blackbox', [entry({newer: true})])]});
  const pane = detailView(six, NOW, 11);
  assert.deepEqual(changelogTexts(pane), [
    '# Changelog',
    '1.056 · 2026-06-01 · updatecrazy · unofficial', '- Fixed thing 6', '- Added thing 6',
    '(+ 5 older versions with notes)',
  ]);
  assert.ok(unitCount(pane) > 10 && unitCount(pane) <= 11);
  assert.equal(pane.official.rows.length, 6);
  const roomy = detailView(six, NOW, 16);
  assert.deepEqual(roomy.changelog.entries.map(item => `${item.version}:${item.items.length}`), ['1.056:3', '1.055:2', '1.054:1']);
  assert.equal(roomy.changelog.note, '+ 3 older versions with notes');
  assert.ok(unitCount(roomy) <= 16);
  assert.equal(detailView(six, NOW, 40).changelog.note, '');
  const two = game({installedVersion: '01.041.000', checkedAt: NOW, lines: [official(versions.slice(0, 2)), notesLine(notes.slice(0, 2)), store('blackbox', [entry({newer: true})])]});
  assert.equal(detailView(two, NOW, 7).changelog.note, '+ 1 older version with notes');
  for (let room = 5; room <= 30; room++) assert.ok(unitCount(detailView(six, NOW, room)) <= room, `${room}`);
});

// Five newer official versions, a long unofficial note and three stores with five versions between them.
function fullView() {
  const newer = [];
  for (let i = 6; i >= 2; i--) newer.push(entry({version: `01.05${i}.000`, newer: true, size: '1 GB', date: `2026-0${i}-01`}));
  return game({
    status: 'update-listed', bestStoreVersion: '01.052.000', latestOfficial: '01.056.000', latestInstallable: '01.056.000', checkedAt: NOW - 2 * MINUTE,
    lines: [
      official(newer),
      notesLine([entry({version: '01.056.000', newer: true, notes: LONG_NOTE})]),
      store('blackbox', [entry({formats: ['PKG'], newer: true}), entry({version: null, formats: ['exFAT']})]),
      store('overdrive', [entry({newer: true, note: 'FW 9.xx / FW 4.xx'})]),
      store('dlpsgame', [entry({formats: ['PKG'], newer: true, note: 'Needs the backport for 9.00 to 11.00, Arabic subtitles'}), entry({version: '01.041', formats: ['exFAT']})]),
    ],
  });
}
const sizes = view => `official ${view.official ? view.official.rows.length : '-'}, stores ${view.stores.rows.length}, changelog ${view.changelog.entries.map(item => item.items.length).join('+')}`;

test('detailView budget: the tables stand side by side; what does not fit gives way in turn', () => {
  assert.equal(sizes(detailView(fullView(), NOW, 40)), 'official 5, stores 6, changelog 3');
  // Twelve rows, and eleven, the pane on screen: everything, the three lines of the note.
  assert.equal(sizes(detailView(fullView(), NOW)), 'official 5, stores 6, changelog 3');
  assert.equal(sizes(detailView(fullView(), NOW, 11)), 'official 5, stores 6, changelog 3');
  // The note keeps two lines.
  assert.equal(sizes(detailView(fullView(), NOW, 10)), 'official 5, stores 6, changelog 2');
  // A store's long note goes back on its entry's row.
  const noRow = detailView(fullView(), NOW, 9);
  assert.equal(sizes(noRow), 'official 5, stores 5, changelog 2');
  assert.ok(!noRow.stores.rows.some(row => row.kind === 'note'));
  assert.equal(noRow.stores.rows[3].note, 'Needs the backport for 9.00 to 11.00, Arabic subtitles');
  // blackbox lists a version and something without one: the latter goes; the official table counts its rest.
  const fitted = detailView(fullView(), NOW, 8);
  assert.equal(sizes(fitted), 'official 4, stores 4, changelog 2');
  assert.deepEqual(fitted.stores.rows.map(row => `${row.source}|${row.version}`), ['blackbox|1.052', 'overdrive|1.052', 'dlpsgame|1.052', '|1.041']);
  assert.equal(rowText(fitted.official.rows[3]), ' | + 2 older');
  // Now a store shows fewer versions.
  const tight = detailView(fullView(), NOW, 7);
  assert.equal(sizes(tight), 'official 3, stores 3, changelog 2');
  assert.deepEqual(tight.stores.rows.map(row => row.source), ['blackbox', 'overdrive', 'dlpsgame']);
  // A source that lists nothing with a version keeps saying that it lists the game.
  const onlyUnknown = fullView();
  onlyUnknown.lines[2] = store('blackbox', [entry({version: null, formats: ['exFAT']})]);
  assert.equal(rowText(detailView(onlyUnknown, NOW, 7).stores.rows[0]), 'blackbox | listed, version unknown · exFAT');
  // Every store keeps a row and the tiles are there whatever the room.
  for (let room = 7; room <= 16; room++) {
    const view = detailView(fullView(), NOW, room);
    assert.ok(unitCount(view) <= room, `${room}: ${sizes(view)}`);
    assert.equal(view.tiles.length, 3);
    for (const id of ['blackbox', 'overdrive', 'dlpsgame']) assert.ok(view.stores.rows.some(row => row.source === id), `${room} ${id}`);
  }
});

test('detailView budget: the changelog keeps its heading, the newest version, two lines of it and the count of the rest', () => {
  const view = fullView();
  view.lines[0] = official(view.lines[0].entries.map((item, index) => (index === 1 ? {...item, notes: LONG_NOTE} : item)), {sourceId: 'official-orbis'});
  const roomy = detailView(view, NOW, 14);
  assert.deepEqual(roomy.changelog.entries.map(item => `${item.version} ${item.meta}: ${item.items.length}`),
    ['1.056 2026-06-01 · updatecrazy · unofficial: 3', '1.055 2026-05-01 · orbis · official: 2']);
  assert.equal(roomy.changelog.note, '');
  assert.ok(unitCount(roomy) <= 14);
  const twelve = detailView(view, NOW, 12);
  assert.equal(sizes(twelve), 'official 5, stores 6, changelog 3');
  assert.equal(twelve.changelog.note, '+ 1 older version with notes');
  assert.ok(unitCount(twelve) <= 12);
  const pane = detailView(view, NOW, 11);
  assert.equal(sizes(pane), 'official 5, stores 6, changelog 2');
  assert.equal(pane.changelog.note, '+ 1 older version with notes');
  assert.ok(unitCount(pane) > 10 && unitCount(pane) <= 11);
});

test('detailView budget: stores that cannot fit end in a count, and every text stays under the node limit', () => {
  const many = [];
  for (let i = 0; i < 9; i++) many.push(entry({version: `01.0${i}0.000`, formats: ['PKG'], note: 'n'.repeat(400), listedAs: 'v'.repeat(400)}));
  const sources = [];
  for (let i = 0; i < 14; i++) sources.push(store(`store-${i}`, many));
  const view = detailView(game({lines: sources, checkedAt: NOW}), NOW, 12);
  assert.equal(unitCount(view), 12);
  const rows = view.stores.rows;
  assert.match(rows[rows.length - 1].text, /^\+ \d+ more lines$/);
  for (const row of rows) {
    for (const key of ['source', 'version', 'warn', 'facts', 'note', 'text']) assert.ok(row[key] === undefined || utf8Bytes(row[key]) <= 200, key);
  }
  // Before whole sources drop out, each one shows fewer versions.
  const three = detailView(game({lines: sources.slice(0, 3), checkedAt: NOW}), NOW, 12);
  assert.ok(unitCount(three) <= 12);
  for (let i = 0; i < 3; i++) assert.ok(three.stores.rows.some(row => row.source === `store-${i}` && row.version === '1.000'), `store-${i}`);
  assert.ok(!three.stores.rows.some(row => /more lines/.test(row.text || '')));
});

test('detailView: when it was checked stands on the Stores heading', () => {
  const heading = view => detailView(view, NOW).stores.heading;
  const fresh = notesView([entry({version: '01.056.000', newer: true, notes: 'Text.'})]);
  assert.equal(heading(fresh), 'Stores · checked 2 min ago');
  assert.equal(heading({...fresh, checkedAt: null}), 'Stores · not all checked yet');
  // Everything shown is from an earlier check; a notes source has no say in that.
  const allOld = {...fresh, lines: fresh.lines.map(line => (line.kind === 'notes' ? line : {...line, stale: true}))};
  assert.equal(heading(allOld), 'Stores · last good check 2 min ago');
  assert.equal(heading(notesView([], {state: 'error'})), 'Stores · checked 2 min ago');
  assert.equal(heading(game({lines: [store('blackbox', [], {state: 'error'})]})), 'Stores · last good check never');
  // No store source: the same text alone.
  assert.deepEqual(tableTexts(detailView(game({lines: [official([], {state: 'never'})]}), NOW).stores), ['# not all checked yet']);
});

test('detailView: nothing to show', () => {
  assert.deepEqual(detailView(null, NOW), {tiles: [], official: null, stores: null, changelog: null});
  const none = detailView(game({lines: []}), NOW);
  assert.deepEqual(tileTexts(none), ['Installed|1.041|plain|on this console:dim', 'In stores|no sources|dim|', 'Official latest|no sources|dim|']);
  assert.deepEqual([none.official, none.stores, none.changelog], [null, null, null]);
});

test('a notes line changes neither the row status, the counts, the filters nor the tiles', () => {
  const withNotes = notesView([entry({version: '01.056.000', newer: true, needsFirmware: '99.00', notes: 'Text.'})]);
  const without = {...withNotes, lines: withNotes.lines.filter(line => line.kind !== 'notes')};
  assert.deepEqual(rowStatus(withNotes), rowStatus(without));
  assert.deepEqual(summary([withNotes], []), summary([without], []));
  assert.deepEqual(countByStatus([withNotes]), countByStatus([without]));
  for (const filter of FILTERS) assert.equal(buildRows([withNotes], filter, []).length, buildRows([without], filter, []).length, filter);
  assert.deepEqual(detailView(withNotes, NOW).tiles, detailView(without, NOW).tiles);
});

test('detailView never shows text the font cannot draw', () => {
  const view = detailView(game({lines: [
    official([entry({version: '01.056.000', newer: true, size: '１ GB', date: '日本', notes: 'パッチ “notes” – ok'})]),
    notesLine([entry({version: '01.056.000', newer: true, notes: 'ゲーム “backport” – 9.00 ✓'})]),
    store('dlpsgame', [entry({version: '日本語', formats: ['PKG'], note: 'ゲーム'}), entry({formats: ['ＰＫＧ'], regions: ['日本'], note: 'ゲーム “backport” – 9.00'})]),
  ]}), NOW, 40);
  const seen = [];
  const add = value => {
    if (typeof value === 'string') seen.push(value);
    else if (Array.isArray(value)) value.forEach(add);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(add);
  };
  add(view);
  assert.ok(seen.length > 10);
  for (const text of seen) {
    for (let i = 0; i < text.length; i++) assert.ok(text.charCodeAt(i) <= 0x024f, text);
    assert.ok(utf8Bytes(text) <= 255, text);
  }
});

test('detailView: what is drawn in the numeral face is ASCII, the arrow, the middle dot or "..."', () => {
  const view = detailView(game({installedVersion: '01.000.000', checkedAt: NOW, lines: [
    official([entry({version: '01.056.000', newer: true, size: '1,4 Go · à jour', date: '25 juin 2026 – été', notes: 'Été'})]),
    notesLine([entry({version: '01.056.000', newer: true, notes: 'Texte'})], {sourceId: 'notes-žluťoučký'}),
    store('obchod-žluťoučký', [entry({newer: true, formats: ['PKG', 'Größe'], regions: ['Österreich'], note: 'Čeština'}), entry({version: 'dernière', formats: ['Größe']})]),
    store('über', [], {state: 'error'}),
  ]}), NOW, 40, ['vypnutý']);
  const plain = [];
  for (const tile of view.tiles) plain.push(tile.label, tile.value);
  for (const table of [view.official, view.stores]) {
    plain.push(table.heading);
    for (const row of table.rows) {
      if (row.kind === 'official') plain.push(row.version, row.date, row.size, row.warn);
      else if (row.kind === 'store') plain.push(row.source, row.version, row.mark, row.warn, row.facts);
      else if (row.kind === 'state') plain.push(row.source, row.mark, row.text);
    }
  }
  plain.push(view.changelog.heading, view.changelog.note);
  for (const item of view.changelog.entries) plain.push(item.version, item.meta, item.mark);
  assert.ok(plain.length > 20);
  for (const text of plain) assert.match(text, /^[\x20-\x7e\u00b7\u2192]*$/, text);
  // Text a source wrote keeps its letters: it is drawn in the other face.
  assert.deepEqual(view.stores.rows[1], {kind: 'note', match: null, text: 'Čeština'});
  assert.deepEqual(view.changelog.entries.map(item => [item.meta, item.items]), [['25 juin 2026 - ?t? · ?lu?ou?k? · unofficial', ['Texte']]]);
  assert.equal(view.stores.rows[0].source, 'obchod-?lu?ou?k?');
  assert.equal(view.official.rows[0].date, '25 juin 2026 - ?t?');
});

test('sourceRows: one row per source with state, age and error', () => {
  const sources = [
    {id: 'blackbox', type: 'blackbox-v2', enabled: true, url: 'https://example.invalid/c.json', intervalMinutes: 60},
    {id: 'official-sony', type: 'sony-version-xml', enabled: false, url: '', intervalMinutes: 60},
    {id: 'dlpsgame', type: 'wordpress-search', enabled: true, url: 'https://example.invalid/', intervalMinutes: 60},
  ];
  const state = {schema: 1, catalogs: {}, titles: {}, sources: {
    blackbox: {lastOk: NOW - 12 * MINUTE, lastTry: NOW - 12 * MINUTE, etag: 'x', error: null},
    dlpsgame: {lastOk: 0, lastTry: NOW, etag: null, error: `timeout ${'e'.repeat(400)}`},
  }};
  const rows = sourceRows(sources, state, NOW);
  assert.deepEqual(rows.slice(0, 2), [
    {key: 'blackbox', id: 'blackbox', tag: '', enabled: 'on', lastOk: '12 min ago', error: ''},
    {key: 'official-sony', id: 'official-sony', tag: '', enabled: 'off', lastOk: 'never', error: ''},
  ]);
  assert.equal(rows[2].lastOk, 'never');
  assert.ok(rows[2].error.startsWith('timeout'));
  assert.ok(utf8Bytes(rows[2].error) <= 200);
  assert.ok(!JSON.stringify(rows).includes('example.invalid'));
  assert.deepEqual(sourceRows(null, null, NOW), []);
});

test('sourceRows: the id is drawn in the numeral face, the key stays the id', () => {
  const rows = sourceRows([{id: 'obchod-žluťoučký', type: 'x', enabled: true}], {sources: {}}, NOW);
  assert.deepEqual(rows.map(row => [row.key, row.id]), [['obchod-žluťoučký', 'obchod-?lu?ou?k?']]);
});

test('progressFraction: how much of a run is done, 0 to 1; no bar without a run or without jobs', () => {
  assert.equal(progressFraction(null), null, 'no run');
  assert.equal(progressFraction(undefined), null);
  assert.equal(progressFraction({done: 0, total: 0}), null, 'a run with nothing to do');
  assert.equal(progressFraction({done: 3, total: 0}), null);
  assert.equal(progressFraction({done: 0, total: -2}), null);
  for (const odd of [{}, {done: 1}, {done: 1, total: NaN}, {done: 1, total: Infinity}, {done: 1, total: '3'}, 7, 'x']) {
    assert.equal(progressFraction(odd), null, JSON.stringify(odd));
  }
  // One title (Square): few jobs, and the bar is there from the first to the last.
  assert.deepEqual([0, 1, 2, 3].map(done => progressFraction({done, total: 3})), [0, 1 / 3, 2 / 3, 1]);
  assert.equal(progressFraction({done: 123, total: 271}), 123 / 271);
  assert.equal(progressFraction({done: 271, total: 271}), 1);
  // Never outside the track.
  assert.equal(progressFraction({done: 300, total: 271}), 1);
  assert.equal(progressFraction({done: -1, total: 271}), 0);
  assert.equal(progressFraction({done: NaN, total: 271}), 0);
  assert.equal(progressFraction({done: undefined, total: 271}), 0);
});

// The same instant as Date sees it at an offset of `offset` minutes east of UTC.
const viaDate = (ms, offset) => {
  const iso = new Date(ms + offset * MINUTE).toISOString();
  return `${iso.slice(0, 10)}  ${iso.slice(11, 16)}`;
};

test('clockText: ISO date and 24 h time at an offset from UTC', () => {
  const at = Date.UTC(2026, 11, 6, 18, 42, 30);
  assert.equal(clockText(at, 60), '2026-12-06  19:42');
  assert.equal(clockText(at, 0), '2026-12-06  18:42');
  assert.equal(clockText(at, -300), '2026-12-06  13:42');
  assert.equal(clockText(at, 330), '2026-12-07  00:12', 'a half-hour zone, past midnight');
  assert.equal(clockText(at, 845), null, 'no such zone');
  // Seconds are cut, not rounded.
  assert.equal(clockText(Date.UTC(2026, 11, 6, 18, 42, 59, 999), 60), '2026-12-06  19:42');
  assert.equal(clockText(Date.UTC(2026, 11, 6, 18, 43, 0), 60), '2026-12-06  19:43');
});

test('clockText: midnight, the turn of the year, a leap day', () => {
  assert.equal(clockText(Date.UTC(2026, 11, 6, 23, 0, 0), 60), '2026-12-07  00:00');
  assert.equal(clockText(Date.UTC(2026, 11, 6, 22, 59, 59), 60), '2026-12-06  23:59');
  assert.equal(clockText(Date.UTC(2026, 11, 31, 23, 30), 60), '2027-01-01  00:30', 'the new year comes earlier in the east');
  assert.equal(clockText(Date.UTC(2027, 0, 1, 0, 30), -60), '2026-12-31  23:30', 'and later in the west');
  assert.equal(clockText(Date.UTC(2028, 1, 28, 23, 30), 60), '2028-02-29  00:30', 'a leap day');
  assert.equal(clockText(Date.UTC(2028, 1, 29, 23, 30), 60), '2028-03-01  00:30');
  assert.equal(clockText(Date.UTC(2027, 1, 28, 23, 30), 60), '2027-03-01  00:30', 'no leap day');
  assert.equal(clockText(Date.UTC(2100, 1, 28, 12, 0), 720), '2100-03-01  00:00', '2100 is not a leap year');
  assert.equal(clockText(Date.UTC(2000, 1, 28, 12, 0), 720), '2000-02-29  00:00', '2000 was');
  assert.equal(clockText(0, 0), '1970-01-01  00:00');
  assert.equal(clockText(0, -60), '1969-12-31  23:00');
});

test('clockText: summer time is a change of the offset, nothing else', () => {
  // Central Europe, 2027-03-28: 01:59 at +60, then 03:00 at +120.
  assert.equal(clockText(Date.UTC(2027, 2, 28, 0, 59), 60), '2027-03-28  01:59');
  assert.equal(clockText(Date.UTC(2027, 2, 28, 1, 0), 120), '2027-03-28  03:00');
  // And back, 2027-10-31: 02:59 at +120, then 02:00 at +60.
  assert.equal(clockText(Date.UTC(2027, 9, 31, 0, 59), 120), '2027-10-31  02:59');
  assert.equal(clockText(Date.UTC(2027, 9, 31, 1, 0), 60), '2027-10-31  02:00');
});

test('clockText: the same as Date for many instants and offsets', () => {
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (let i = 0; i < 2000; i++) {
    const ms = (next() % (200 * 365 * 24 * 60)) * MINUTE + (next() % 60000) - 40 * 365 * 24 * 60 * MINUTE; // 1930 to 2130
    const offset = (next() % (1560 / 15 + 1)) * 15 - 720; // -12:00 to +14:00 in quarters of an hour
    assert.equal(clockText(ms, offset), viaDate(ms, offset), `${ms} at ${offset}`);
  }
});

test('clockText: nothing rather than a wrong time', () => {
  const at = Date.UTC(2026, 11, 6, 18, 42);
  for (const offset of [null, undefined, NaN, Infinity, '60', 60.5, -721, 841, {}]) {
    assert.equal(clockText(at, offset), null, String(offset));
  }
  for (const ms of [null, undefined, NaN, Infinity, '0']) assert.equal(clockText(ms, 60), null, String(ms));
});

test('localOffsetMinutes: the offset the host reports, null when it reports none', () => {
  assert.equal(localOffsetMinutes({firmware: '13.60', utcOffsetMinutes: 60}), 60);
  assert.equal(localOffsetMinutes({utcOffsetMinutes: 0}), 0, 'UTC itself is an answer');
  assert.equal(localOffsetMinutes({utcOffsetMinutes: -300}), -300);
  assert.equal(localOffsetMinutes({utcOffsetMinutes: 840}), 840);
  // The framework as it is today reports no offset: no clock.
  assert.equal(localOffsetMinutes({model: 'x', firmware: '13.60', language: 'en-US'}), null);
  for (const odd of [null, undefined, 7, 'x', {utcOffsetMinutes: null}, {utcOffsetMinutes: '60'}, {utcOffsetMinutes: 60.5},
    {utcOffsetMinutes: NaN}, {utcOffsetMinutes: 900}, {utcOffsetMinutes: -800}]) {
    assert.equal(localOffsetMinutes(odd), null, JSON.stringify(odd));
  }
});

test('msToNextMinute: the wait until the minute changes', () => {
  assert.equal(msToNextMinute(Date.UTC(2026, 11, 6, 18, 42, 30)), 30000);
  assert.equal(msToNextMinute(Date.UTC(2026, 11, 6, 18, 42, 59, 999)), 1);
  assert.equal(msToNextMinute(Date.UTC(2026, 11, 6, 18, 42, 0)), 60000, 'on the minute: a whole one');
  assert.equal(msToNextMinute(-1), 1, 'before 1970');
  for (const odd of [NaN, Infinity, null, undefined, 'x']) assert.equal(msToNextMinute(odd), 60000, String(odd));
});

const newer = (version, formats, over) => entry({version, formats, newer: true, ...over});
// A small library: what is newer than installed, and in which formats.
const FORMAT_GAMES = [
  game({titleId: 'PPSA00001', name: 'Both', status: 'update-listed', bestStoreVersion: '01.060.000', lines: [
    store('blackbox', [newer('01.060.000', ['PKG', 'FFPFSC']), entry({version: '01.030.000', formats: ['Folder']})]),
    store('dlpsgame', [newer('01.056.000', ['exFAT']), newer('01.052.000', ['PKG'])]),
  ]}),
  game({titleId: 'PPSA00002', name: 'Exfat only', status: 'update-listed', bestStoreVersion: '01.050.000', lines: [
    store('overdrive', [newer('01.050.000', ['exFAT']), newer('01.048.000', ['exFAT'], {needsFirmware: '14.00'})]),
  ]}),
  game({titleId: 'PPSA00003', name: 'No format', status: 'update-listed', bestStoreVersion: '01.044.000', lines: [
    store('superpsx', [newer('01.044.000', [])]),
  ]}),
  game({titleId: 'PPSA00004', name: 'Current', status: 'up-to-date', lines: [store('blackbox', [entry({version: '01.041.000', formats: ['Archive']})])]}),
  game({titleId: 'PPSA00005', name: 'Official only', status: 'official-not-listed', latestOfficial: '01.070.000', lines: [
    official([newer('01.070.000', ['PKG'])]),
  ]}),
  game({titleId: 'PPSA00006', name: 'Hidden exfat', status: 'update-listed', bestStoreVersion: '01.050.000', lines: [
    store('overdrive', [newer('01.050.000', ['exFAT', 'FFPKG'])]),
  ]}),
];

test('formatKeys: the formats of a store entry as filter values', () => {
  assert.deepEqual(formatKeys(entry({formats: ['PKG', 'FFPFSC']})), ['PKG', 'FFPFSC']);
  assert.deepEqual(formatKeys(entry({formats: ['exFAT']})), ['EXFAT'], 'case is ignored');
  assert.deepEqual(formatKeys(entry({formats: ['Folder', 'Archive', 'FFPKG']})), ['FOLDER', 'ARCHIVE', 'FFPKG']);
  // What a source may write on one row, and its other names for the same thing.
  assert.deepEqual(formatKeys(entry({formats: ['PKG, FFPFSC']})), ['PKG', 'FFPFSC'], 'one text for two');
  assert.deepEqual(formatKeys(entry({formats: ['pkg / exfat', ' ffpfs+fpkg ', 'Pkg']})), ['PKG', 'EXFAT', 'FFPFSC'], 'separators, aliases, no doubles');
  assert.deepEqual(formatKeys(entry({formats: 'exfat; PKG'})), ['EXFAT', 'PKG'], 'a text in place of a list');
  // No format: one group of its own.
  for (const none of [[], null, undefined, [''], ['  '], [null, 7, {}], ['???'], ', ,']) {
    assert.deepEqual(formatKeys(entry({formats: none})), ['OTHER'], JSON.stringify(none));
  }
  assert.deepEqual(formatKeys(entry({formats: ['a very long text that is no format at all', 'PKG']})), ['PKG'], 'odd text beside a format is left out');
  for (const odd of [null, undefined, 7, 'x']) assert.deepEqual(formatKeys(odd), [], String(odd));
});

test('formatOptions: ANY, then every format a store entry states, in a fixed order', () => {
  assert.equal(ANY_FORMAT, 'ANY');
  assert.deepEqual(formatOptions(FORMAT_GAMES), ['ANY', 'PKG', 'EXFAT', 'FFPFSC', 'ARCHIVE', 'FFPKG', 'FOLDER', 'OTHER']);
  // Also from entries that are not newer (Archive at the installed version), not from official sources.
  assert.deepEqual(formatOptions(FORMAT_GAMES.slice(3, 5)), ['ANY', 'ARCHIVE']);
  assert.deepEqual(formatOptions([FORMAT_GAMES[4]]), ['ANY'], 'an official patch is no store entry');
  assert.deepEqual(formatOptions([game({lines: [store('s', [entry({version: '01.030.000', formats: ['Folder']})])]})]), ['ANY', 'FOLDER'],
    'a format no game has a newer version in');
  assert.deepEqual(formatOptions([game({lines: [store('s', [entry({version: '01.041.000', formats: []})])]})]), ['ANY', 'OTHER'],
    'an entry without a format, not newer');
  assert.deepEqual(formatOptions([FORMAT_GAMES[1]]), ['ANY', 'EXFAT']);
  assert.deepEqual(formatOptions([FORMAT_GAMES[2]]), ['ANY', 'OTHER'], 'only entries without a format');
  // The others by name, after the three usual ones; OTHER last.
  const many = game({lines: [store('s', [newer('02.000.000', ['Folder', 'Archive', 'FFPKG', 'FFPFSC', 'exFAT', 'PKG']), newer('01.900.000', [])])]});
  assert.deepEqual(formatOptions([many]), ['ANY', 'PKG', 'EXFAT', 'FFPFSC', 'ARCHIVE', 'FFPKG', 'FOLDER', 'OTHER']);
  for (const odd of [null, undefined, [], [null, 7, {}], [game({lines: null})], [game({lines: [null, {kind: 'store'}, store('s', [null, 7])]})]]) {
    assert.deepEqual(formatOptions(odd), ['ANY'], JSON.stringify(odd));
  }
});

test('matchesFormat: a store entry states that format, at any version; newerOnly: a newer version in it', () => {
  const [both, exfat, none, current, officialOnly] = FORMAT_GAMES;
  for (const each of FORMAT_GAMES) assert.equal(matchesFormat(each, 'ANY'), true, each.name);
  for (const each of FORMAT_GAMES) assert.equal(matchesFormat(each, 'ANY', true), true, each.name);
  assert.deepEqual(FORMAT_GAMES.map(each => matchesFormat(each, 'PKG')), [true, false, false, false, false, false]);
  assert.deepEqual(FORMAT_GAMES.map(each => matchesFormat(each, 'EXFAT')), [true, true, false, false, false, true]);
  assert.deepEqual(FORMAT_GAMES.map(each => matchesFormat(each, 'OTHER')), [false, false, true, false, false, false]);
  assert.equal(matchesFormat(both, 'FOLDER'), true, 'listed, but not newer');
  assert.equal(matchesFormat(both, 'FOLDER', true), false);
  assert.equal(matchesFormat(current, 'ARCHIVE'), true, 'listed at the installed version');
  assert.equal(matchesFormat(current, 'ARCHIVE', true), false);
  assert.equal(matchesFormat(both, 'EXFAT', true), true);
  assert.equal(matchesFormat(exfat, 'PKG', true), false);
  assert.equal(matchesFormat(officialOnly, 'PKG'), false, 'an official patch is no store entry');
  assert.equal(matchesFormat(officialOnly, 'PKG', true), false);
  // Listed in PKG only at the installed version, newer only in exFAT.
  const installedPkg = game({lines: [store('s', [entry({version: '01.041.000', formats: ['PKG']}), newer('01.050.000', ['exFAT'])])]});
  assert.equal(matchesFormat(installedPkg, 'PKG'), true);
  assert.equal(matchesFormat(installedPkg, 'PKG', true), false);
  assert.equal(newestInFormat(installedPkg, 'PKG'), null, 'no newer version in PKG: nothing to show as one');
  // An entry without a format, not newer: OTHER.
  assert.equal(matchesFormat(game({lines: [store('s', [entry({formats: null})])]}), 'OTHER'), true);
  assert.equal(matchesFormat(game({lines: [store('s', [entry({formats: null})])]}), 'OTHER', true), false);
  assert.equal(matchesFormat(exfat, 'exfat'), false, 'values are the ones formatOptions gives');
  // A newer version that needs a newer firmware still counts.
  const needs = game({lines: [store('s', [newer('01.050.000', ['PKG'], {needsFirmware: '14.00'})])]});
  assert.equal(matchesFormat(needs, 'PKG'), true);
  for (const odd of [null, undefined, 7, {}, game({lines: 'x'})]) {
    assert.equal(matchesFormat(odd, 'PKG'), false, String(odd));
    assert.equal(matchesFormat(odd, 'ANY'), true);
  }
  assert.equal(matchesFormat(none, undefined), true, 'no format chosen');
  assert.equal(matchesFormat(none, null), true);
});

test('newestInFormat: the newest newer version a store lists in the format', () => {
  const [both, exfat, none, current] = FORMAT_GAMES;
  assert.equal(newestInFormat(both, 'PKG'), '01.060.000');
  assert.equal(newestInFormat(both, 'FFPFSC'), '01.060.000');
  assert.equal(newestInFormat(both, 'EXFAT'), '01.056.000', 'lower than the newest overall');
  assert.equal(newestInFormat(exfat, 'EXFAT'), '01.050.000');
  assert.equal(newestInFormat(none, 'OTHER'), '01.044.000');
  assert.equal(newestInFormat(both, 'FOLDER'), null);
  assert.equal(newestInFormat(current, 'ARCHIVE'), null);
  assert.equal(newestInFormat(both, 'ANY'), null, 'no format: the row shows what it always shows');
  assert.equal(newestInFormat(both, null), null);
  // Across stores, whatever their order, and by value: '1.9' is older than '1.10'.
  const spread = game({lines: [
    store('a', [newer('01.09', ['PKG'])]), store('b', [newer('01.10', ['PKG']), newer('01.02', ['PKG'])]), store('c', [newer('Latest', ['PKG'])]),
  ]});
  assert.equal(newestInFormat(spread, 'PKG'), '01.10');
  assert.equal(newestInFormat(game({lines: [store('c', [newer('Latest', ['PKG'])])]}), 'PKG'), null, 'no readable version');
  assert.equal(matchesFormat(game({lines: [store('c', [newer('Latest', ['PKG'])])]}), 'PKG'), true, 'but it is listed');
  for (const odd of [null, undefined, 7]) assert.equal(newestInFormat(odd, 'PKG'), null);
  // Asked twice: the same answer (the answer for a game is kept).
  assert.equal(newestInFormat(both, 'EXFAT'), '01.056.000');
});

test('buildRows: the format filter and the tab both hold', () => {
  const hidden = ['PPSA00006'];
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'all', hidden, 'ANY')), ids(buildRows(FORMAT_GAMES, 'all', hidden)));
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'all', hidden, 'EXFAT')), ['PPSA00001', 'PPSA00002']);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'all', hidden, 'PKG')), ['PPSA00001']);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'updates', hidden, 'EXFAT')), ['PPSA00001', 'PPSA00002']);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'updates', hidden, 'OTHER')), ['PPSA00003']);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'current', hidden, 'EXFAT')), [], 'nothing up to date has a newer version');
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'needsfw', hidden, 'EXFAT')), []);
  // Hidden games: out of every tab but their own, where the format holds too.
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'hidden', hidden, 'EXFAT')), ['PPSA00006']);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'hidden', hidden, 'PKG')), []);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'all', [], 'FFPKG')), ['PPSA00006']);
  // Listed only at the installed version: under its format all the same, but not as an update.
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'all', hidden, 'ARCHIVE')), ['PPSA00004']);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'current', hidden, 'ARCHIVE')), ['PPSA00004']);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'all', hidden, 'FOLDER')), ['PPSA00001']);
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'updates', hidden, 'FOLDER')), [], 'listed in FOLDER, but not newer there');
  // A format nothing is listed in: no rows.
  assert.deepEqual(ids(buildRows(FORMAT_GAMES, 'all', hidden, 'NOPE')), []);
});

test('buildRows: UPDATES with a format means a newer version in that format; the other tabs, listed in it', () => {
  // Newer in exFAT only; listed in PKG at the installed version.
  const elsewhere = game({titleId: 'PPSA00011', name: 'Newer elsewhere', status: 'update-listed', bestStoreVersion: '01.050.000', lines: [
    store('blackbox', [entry({version: '01.041.000', formats: ['PKG']})]),
    store('overdrive', [newer('01.050.000', ['exFAT'])]),
  ]});
  // Newer in PKG.
  const inPkg = game({titleId: 'PPSA00012', name: 'Newer in pkg', status: 'update-listed', bestStoreVersion: '01.050.000', lines: [
    store('blackbox', [newer('01.050.000', ['PKG'])]),
  ]});
  // No store entries at all, whatever its status.
  const bare = game({titleId: 'PPSA00013', name: 'No store', status: 'official-not-listed', latestOfficial: '01.060.000', lines: [
    official([newer('01.060.000', ['PKG'])]),
  ]});
  const empty = game({titleId: 'PPSA00014', name: 'Nothing', status: 'unknown', lines: []});
  const games = [elsewhere, inPkg, bare, empty];
  assert.deepEqual(ids(buildRows(games, 'all', [], 'PKG')), ['PPSA00011', 'PPSA00012']);
  assert.deepEqual(ids(buildRows(games, 'updates', [], 'PKG')), ['PPSA00012']);
  assert.deepEqual(ids(buildRows(games, 'updates', [], 'EXFAT')), ['PPSA00011']);
  assert.deepEqual(ids(buildRows(games, 'updates', [], 'ANY')), ['PPSA00011', 'PPSA00012', 'PPSA00013']);
  // A game without store entries is under no format, in no tab.
  for (const format of formatOptions(games).slice(1)) {
    for (const filter of ['all', 'updates', 'needsfw', 'current', 'unknown']) {
      assert.ok(!ids(buildRows(games, filter, [], format)).some(id => id === 'PPSA00013' || id === 'PPSA00014'), `${filter} ${format}`);
    }
    assert.deepEqual(ids(buildRows(games, 'hidden', ['PPSA00013', 'PPSA00014'], format)), [], format);
  }
  // Hidden games: out of every tab but their own; there a format means listed in it.
  assert.deepEqual(ids(buildRows(games, 'all', ['PPSA00011'], 'PKG')), ['PPSA00012']);
  assert.deepEqual(ids(buildRows(games, 'updates', ['PPSA00012'], 'PKG')), []);
  assert.deepEqual(ids(buildRows(games, 'hidden', ['PPSA00011'], 'PKG')), ['PPSA00011']);
  assert.deepEqual(ids(buildRows(games, 'hidden', ['PPSA00011'], 'EXFAT')), ['PPSA00011']);
  // The row: the newer version in the format when there is one, else as under ANY (no arrow to a version that is not newer).
  assert.equal(parts(rowStatus(inPkg, newestInFormat(inPkg, 'PKG'))), '1.041:dim →:dim 1.050:update');
  assert.equal(parts(rowStatus(elsewhere, newestInFormat(elsewhere, 'PKG'))), parts(rowStatus(elsewhere)));
  const current = game({status: 'up-to-date', lines: [store('s', [entry({version: '01.041.000', formats: ['PKG']})])]});
  assert.equal(parts(rowStatus(current, newestInFormat(current, 'PKG'))), 'up to date:dim');
});

test('stepFormat walks the format values and stops at both ends', () => {
  const options = ['ANY', 'PKG', 'EXFAT'];
  assert.equal(stepFormat(options, 'ANY', 1), 'PKG');
  assert.equal(stepFormat(options, 'PKG', 1), 'EXFAT');
  assert.equal(stepFormat(options, 'EXFAT', 1), 'EXFAT', 'the last one: no further');
  assert.equal(stepFormat(options, 'ANY', -1), 'ANY', 'the first one: no further');
  assert.equal(stepFormat(options, 'PKG', -1), 'ANY');
  assert.equal(stepFormat(['ANY'], 'ANY', 1), 'ANY', 'nothing to choose from');
  assert.equal(stepFormat(['ANY'], 'ANY', -1), 'ANY');
  // A value that is not offered: on from ANY.
  assert.equal(stepFormat(options, 'FFPFSC', 1), 'PKG');
  assert.equal(stepFormat(options, 'FFPFSC', -1), 'ANY');
  for (const odd of [null, undefined, [], 'x']) assert.equal(stepFormat(odd, 'PKG', 1), 'ANY', String(odd));
});

test('formatOptions: the chosen format stays among the values when nothing is listed in it any more', () => {
  assert.deepEqual(formatOptions([FORMAT_GAMES[1]], 'FFPFSC'), ['ANY', 'EXFAT', 'FFPFSC']);
  assert.deepEqual(formatOptions([FORMAT_GAMES[1]], 'PKG'), ['ANY', 'PKG', 'EXFAT'], 'in its usual place');
  assert.deepEqual(formatOptions([], 'OTHER'), ['ANY', 'OTHER']);
  assert.deepEqual(formatOptions([FORMAT_GAMES[1]], 'EXFAT'), ['ANY', 'EXFAT']);
  for (const none of ['ANY', null, undefined, 7]) assert.deepEqual(formatOptions([FORMAT_GAMES[1]], none), ['ANY', 'EXFAT'], String(none));
});

test('formatWindow: every value when they fit the row', () => {
  const usual = ['ANY', 'PKG', 'EXFAT', 'FFPFSC', 'ARCHIVE', 'FFPKG', 'FOLDER', 'OTHER'];
  assert.deepEqual(formatWindow(usual, 'ANY'), {chips: usual, before: 0, after: 0});
  assert.deepEqual(formatWindow(usual, 'OTHER'), {chips: usual, before: 0, after: 0});
  assert.deepEqual(formatWindow(['ANY'], 'ANY'), {chips: ['ANY'], before: 0, after: 0});
  for (const odd of [null, undefined, 'x', []]) assert.deepEqual(formatWindow(odd, 'ANY'), {chips: [], before: 0, after: 0}, String(odd));
});

test('formatWindow: more values than fit: a run of them that holds the chosen one, and how many are left out on each side', () => {
  const many = ['ANY', 'PKG', 'EXFAT', 'FFPFSC', 'ALPHAFORMAT1', 'BETAFORMAT22', 'GAMMAFORMAT3', 'DELTAFORMAT4', 'EPSILONFMT55', 'ZETAFORMAT66', 'ETAFORMAT777', 'THETAFORMAT8', 'OTHER'];
  const cost = window => window.chips.reduce((sum, chip) => sum + chip.length + 3, 0) + (window.before ? 5 : 0) + (window.after ? 5 : 0);
  const first = formatWindow(many, 'ANY', 60);
  assert.deepEqual(first, {chips: ['ANY', 'PKG', 'EXFAT', 'FFPFSC', 'ALPHAFORMAT1'], before: 0, after: 8});
  for (const chosen of many) {
    const window = formatWindow(many, chosen, 60);
    assert.ok(window.chips.includes(chosen), chosen);
    assert.equal(window.before + window.chips.length + window.after, many.length, chosen);
    assert.deepEqual(window.chips, many.slice(window.before, window.before + window.chips.length), `${chosen}: a run, in order`);
    assert.ok(cost(window) <= 60, `${chosen}: ${cost(window)} fits`);
  }
  // The window moves only as far as the chosen value needs.
  assert.deepEqual(formatWindow(many, 'BETAFORMAT22', 60), {chips: ['EXFAT', 'FFPFSC', 'ALPHAFORMAT1', 'BETAFORMAT22'], before: 2, after: 7});
  assert.deepEqual(formatWindow(many, 'OTHER', 60), {chips: ['ZETAFORMAT66', 'ETAFORMAT777', 'THETAFORMAT8', 'OTHER'], before: 9, after: 0});
  // A chosen value that is not among them: as for the first.
  assert.deepEqual(formatWindow(many, 'NOPE', 60), first);
  // Room for nothing: the chosen one is shown all the same.
  assert.deepEqual(formatWindow(many, 'EXFAT', 1), {chips: ['EXFAT'], before: 2, after: 10});
});

test('isDpadStep: left and right of the directional pad, not of the stick', () => {
  const pad = over => ({connected: true, leftX: 0, leftY: 0, buttons: [], ...over});
  assert.equal(isDpadStep('left', pad({buttons: ['left']})), true);
  assert.equal(isDpadStep('right', pad({buttons: ['right']})), true);
  assert.equal(isDpadStep('right', pad({leftX: 0.9})), false, 'the stick is pushed that way');
  assert.equal(isDpadStep('left', pad({leftX: -0.4})), false);
  assert.equal(isDpadStep('left', pad({leftX: -0.4, buttons: ['left']})), true, 'the pad is held: that counts');
  assert.equal(isDpadStep('left', pad({leftX: 0.9})), true, 'the stick points the other way: not what moved');
  assert.equal(isDpadStep('right', pad({})), true, 'a tap that is over by now');
  // No controller to ask (a keyboard in the preview): every step counts.
  for (const none of [null, undefined, 7, {connected: false, leftX: 1}, {}]) assert.equal(isDpadStep('right', none), true, JSON.stringify(none));
  assert.equal(isDpadStep('up', pad({buttons: ['up']})), false, 'only sideways');
});

test('rowStatus with a format: the newest version in that format, with its firmware warning', () => {
  const [both, exfat] = FORMAT_GAMES;
  assert.equal(parts(rowStatus(both)), '1.041:dim →:dim 1.060:update');
  assert.equal(parts(rowStatus(both, newestInFormat(both, 'EXFAT'))), '1.041:dim →:dim 1.056:update');
  assert.equal(parts(rowStatus(both, null)), '1.041:dim →:dim 1.060:update');
  const needs = game({status: 'update-listed', bestStoreVersion: '01.060.000', lines: [
    store('s', [newer('01.060.000', ['PKG']), newer('01.050.000', ['exFAT'], {needsFirmware: '14.00'})]),
  ]});
  assert.equal(parts(rowStatus(needs, newestInFormat(needs, 'EXFAT'))), '→:dim 1.050:plain needs FW 14.00:warn', 'as every row with a warning: no room for the installed version');
  assert.equal(parts(rowStatus(exfat, 'not a version')), '1.041:dim →:dim 1.050:update', 'unreadable: as without a format');
});

test('detailView with a format: its store rows are marked, the others too, the tiles say the same', () => {
  const [both, , none] = FORMAT_GAMES;
  const plain = detailView(both, NOW, 12, []);
  const exfat = detailView(both, NOW, 12, [], 'EXFAT');
  assert.deepEqual(tileTexts(exfat), tileTexts(plain));
  const marks = view => view.stores.rows.map(row => `${row.kind} ${row.version || row.text || ''} ${row.match}`);
  assert.deepEqual(marks(plain), ['store 1.060 null', 'store 1.030 null', 'store 1.056 null', 'store 1.052 null']);
  assert.deepEqual(marks(exfat), ['store 1.060 false', 'store 1.030 false', 'store 1.056 true', 'store 1.052 false']);
  assert.deepEqual(marks(detailView(both, NOW, 12, [], 'PKG')), ['store 1.060 true', 'store 1.030 false', 'store 1.056 false', 'store 1.052 true']);
  assert.deepEqual(marks(detailView(both, NOW, 12, [], 'ANY')), marks(plain));
  assert.deepEqual(marks(detailView(none, NOW, 12, [], 'OTHER')), ['store 1.044 true']);
  // Nothing else about a row changes.
  const strip = view => view.stores.rows.map(({match, ...rest}) => rest);
  assert.deepEqual(strip(exfat), strip(plain));
  // A note on a row of its own goes with its entry; a row that only says something has no mark.
  const long = 'Needs the backport for 9.00 to 11.00, Arabic subtitles, and a save made before the previous patch';
  const noted = game({status: 'update-listed', bestStoreVersion: '01.060.000', lines: [
    store('dlpsgame', [newer('01.060.000', ['PKG'], {note: long})]), store('overdrive', []),
  ]});
  assert.deepEqual(marks(detailView(noted, NOW, 12, [], 'EXFAT')).map(text => text.replace(long, 'NOTE')),
    ['store 1.060 false', `note NOTE false`, 'state not listed undefined']);
});

const SHORTCUTS = ['triangle', 'square', 'l1', 'r1', 'l2', 'r2', 'options'];

test('exit dialog: Circle on the main screen asks, Circle again or STAY goes back, nothing exits', () => {
  assert.deepEqual(EXIT_CLOSED, {open: false, exiting: false});
  const asked = exitDialogStep(EXIT_CLOSED, 'circle');
  assert.deepEqual(asked, {dialog: {open: true, exiting: false}, effect: 'open'});
  assert.deepEqual(exitDialogStep(asked.dialog, 'circle'), {dialog: EXIT_CLOSED, effect: 'close'});
  assert.deepEqual(exitDialogStep(asked.dialog, 'stay'), {dialog: EXIT_CLOSED, effect: 'close'});
  // STAY and EXIT are buttons of the dialog: without it they do nothing.
  for (const button of ['stay', 'exit']) {
    assert.deepEqual(exitDialogStep(EXIT_CLOSED, button), {dialog: EXIT_CLOSED, effect: 'ignore'}, button);
  }
  assert.equal(Object.isFrozen(EXIT_CLOSED), true);
});

test('exit dialog: Cross on EXIT exits once', () => {
  const asked = exitDialogStep(EXIT_CLOSED, 'circle').dialog;
  const left = exitDialogStep(asked, 'exit');
  assert.deepEqual(left, {dialog: {open: true, exiting: true}, effect: 'exit'});
  assert.deepEqual(exitDialogStep(left.dialog, 'exit'), {dialog: left.dialog, effect: 'ignore'}, 'a second press');
  for (const button of SHORTCUTS) assert.equal(exitDialogStep(left.dialog, button).effect, 'ignore', button);
  // Should the app still be there, Circle closes the dialog and it can be asked again.
  assert.deepEqual(exitDialogStep(left.dialog, 'circle'), {dialog: EXIT_CLOSED, effect: 'close'});
  const again = exitDialogStep(exitDialogStep(EXIT_CLOSED, 'circle').dialog, 'exit');
  assert.equal(again.effect, 'exit');
});

test('exit dialog: shortcuts do nothing while it is open and pass when it is closed', () => {
  const asked = exitDialogStep(EXIT_CLOSED, 'circle').dialog;
  for (const button of [...SHORTCUTS, 'cross', 'something-new']) {
    assert.deepEqual(exitDialogStep(asked, button), {dialog: asked, effect: 'ignore'}, button);
    assert.deepEqual(exitDialogStep(EXIT_CLOSED, button), {dialog: EXIT_CLOSED, effect: 'pass'}, button);
  }
});

test('exit dialog: the sources screen is unaffected, Circle closes it without asking', () => {
  assert.deepEqual(exitDialogStep(EXIT_CLOSED, 'circle', true), {dialog: EXIT_CLOSED, effect: 'close-sources'});
  for (const button of [...SHORTCUTS, 'stay', 'exit']) {
    assert.deepEqual(exitDialogStep(EXIT_CLOSED, button, true), {dialog: EXIT_CLOSED, effect: 'sources'}, button);
  }
  // Closed first, asked on the next Circle.
  assert.equal(exitDialogStep(EXIT_CLOSED, 'circle', false).effect, 'open');
  // Odd input counts as a closed dialog.
  for (const odd of [undefined, null, 7, {}]) assert.equal(exitDialogStep(odd, 'circle').effect, 'open', String(odd));
});

test('toggleSource: a new list in which that source is used or no longer; the others are the same objects', () => {
  const sources = [{id: 'blackbox', type: 'blackbox-v2', enabled: true, url: 'u', intervalMinutes: 60}, {id: 'overdrive', enabled: false}];
  const off = toggleSource(sources, 'blackbox');
  assert.notEqual(off, sources);
  assert.deepEqual(off[0], {...sources[0], enabled: false});
  assert.equal(off[1], sources[1]);
  assert.equal(sources[0].enabled, true, 'the list given is not changed');
  assert.deepEqual(toggleSource(off, 'blackbox'), sources);
  assert.equal(toggleSource(sources, 'overdrive')[1].enabled, true);
  assert.deepEqual(toggleSource(sources, 'missing'), sources);
  assert.deepEqual(toggleSource(null, 'blackbox'), []);
  assert.deepEqual(toggleSource([null, 'x', {id: 'a'}], 'a'), [null, 'x', {id: 'a', enabled: true}]);
});

test('sourceRows: a source that gave up says so when it has no error text', () => {
  const sources = [{id: 'a', enabled: true}, {id: 'b', enabled: true}, {id: 'c', enabled: true}];
  const state = {sources: {
    a: {lastOk: NOW - HOUR, error: null, gaveUp: true},
    b: {lastOk: 0, error: 'timeout', gaveUp: true},
    c: {lastOk: NOW, error: null, gaveUp: false},
  }};
  assert.deepEqual(sourceRows(sources, state, NOW).map(row => row.error), ['gave up, retry later', 'timeout', '']);
});

test('sourceRows: a notes source carries the "unofficial" tag', () => {
  const sources = [
    {id: 'official-prospero', type: 'history', enabled: true}, {id: 'blackbox', type: 'catalog', enabled: true},
    {id: 'notes-updatecrazy', type: 'relay', enabled: true}, {id: 'odd', type: 'missing', enabled: false},
  ];
  const kinds = {history: {kind: 'official'}, catalog: {kind: 'store'}, relay: {kind: 'notes'}};
  assert.deepEqual(sourceRows(sources, {sources: {}}, NOW, kinds).map(row => `${row.id}|${row.tag}`),
    ['official-prospero|', 'blackbox|', 'notes-updatecrazy|unofficial', 'odd|']);
  assert.deepEqual(sourceRows(sources, {sources: {}}, NOW).map(row => row.tag), ['', '', '', '']);
  assert.deepEqual(sourceRows(sources, {sources: {}}, NOW, null).map(row => row.tag), ['', '', '', '']);
});

test('buildDebug: counts, source health, PS4 titles; no links and no PS5 names', () => {
  const titles = [
    {titleId: 'PPSA00001', platform: 'ps5', name: 'Secret Name', installedVersion: '01.000.000', versionFileUri: 'https://example.invalid/v.xml'},
    {titleId: 'CUSA00001', platform: 'ps4', name: 'Old Game', installedVersion: '01.01', versionFileUri: null},
  ];
  const debug = buildDebug({
    stage: 'ready',
    now: NOW,
    titles,
    games: [game({titleId: 'PPSA00001', status: 'update-listed'}), game({titleId: 'CUSA00001', status: 'unknown'})],
    sources: [{id: 'blackbox', type: 'blackbox-v2', enabled: true, url: 'https://example.invalid/c.json', intervalMinutes: 60}, {id: 'overdrive', type: 'overdrive-release', enabled: true, url: 'https://example.invalid/{titleId}.json', intervalMinutes: 60}],
    state: {schema: 1, catalogs: {}, titles: {}, sources: {blackbox: {lastOk: 5, lastTry: 6, etag: 'W/"abc"', error: 'see https://example.invalid/x for more'}}},
    scanErrors: ['fs.readFile /user/appmeta/PPSA00001/param.json: no such file', 'weird http://example.invalid/a b'],
    firmwareRaw: '13.60.00.07',
    firmwareUsed: '13.60',
    actionsSeen: ['l2', 'r2'],
    lastRun: {startedAt: 1, finishedAt: 2, done: 3, failedSources: ['blackbox'], slowed: ['example.org'], retried: 2, serial: true, net: {peakInFlight: 4}},
    music: {enabled: true, playing: false, clip: 'x'},
  });
  assert.ok(!('scanDebug' in debug));
  assert.deepEqual(debug.music, {enabled: true, playing: false});
  assert.deepEqual(buildDebug({music: {enabled: 1, playing: 'yes'}}).music, {enabled: false, playing: false}, 'only true counts');
  assert.equal(buildDebug({}).music, null, 'not told');
  assert.equal(debug.titles, 2);
  assert.equal(debug.app, 'patch-radar');
  assert.equal(debug.stage, 'ready');
  assert.deepEqual(debug.counts, {'update-listed': 1, 'official-not-listed': 0, 'official-needs-fw': 0, 'up-to-date': 0, unknown: 1});
  assert.deepEqual(debug.sources, {blackbox: {lastOk: 5, error: 'see <link> for more'}, overdrive: {lastOk: 0, error: null}});
  assert.deepEqual(debug.scanErrors, ['fs.readFile /user/appmeta/PPSA00001/param.json: no such file', 'weird <link> b']);
  assert.equal(debug.firmwareRaw, '13.60.00.07');
  assert.equal(debug.firmwareUsed, '13.60');
  assert.deepEqual(debug.ps4, [{titleId: 'CUSA00001', name: 'Old Game', installedVersion: '01.01'}]);
  assert.deepEqual(debug.actionsSeen, ['l2', 'r2']);
  // A record from before the notes tail and the limits: those are null, the rest as it was.
  assert.deepEqual(debug.lastRun, {
    startedAt: 1, finishedAt: 2, done: 3, failedSources: ['blackbox'], slowed: ['example.org'], retried: 2, serial: true, net: {peakInFlight: 4},
    mainDoneAt: null, limits: null,
  });
  const json = JSON.stringify(debug);
  assert.ok(!/:\/\/|example\.invalid|Secret Name|etag|abc/.test(json), json);
});

test('buildDebug: lastRun says when the part before the notes was through, and the client\'s limits', () => {
  const limits = {maxInFlight: 8, perHost: {inFlight: 2, gapMs: 250}, hosts: {'raw.githubusercontent.com': {inFlight: 6, gapMs: 50}, 'www.superpsx.com': {inFlight: 1, gapMs: 1000}}};
  const debug = buildDebug({lastRun: {startedAt: 1000, finishedAt: 176000, mainDoneAt: 22000, done: 333, failedSources: [], slowed: [], retried: 0, serial: false, limits}});
  assert.equal(debug.lastRun.mainDoneAt, 22000);
  assert.deepEqual(debug.lastRun.limits, limits);
  for (const odd of ['22000', undefined, null]) assert.equal(buildDebug({lastRun: {mainDoneAt: odd}}).lastRun.mainDoneAt, null, String(odd));
  assert.equal(buildDebug({lastRun: {limits: 'x'}}).lastRun.limits, null);
});

test('buildDebug: what the scan says about itself goes in as it is, under scanDebug', () => {
  const scanDebug = {ps4: [{titleId: 'CUSA00001', method: 'sfo-scan', sfoLength: 1024, tokens: ['APP_VER'], strings: ['01.01']}]};
  const debug = buildDebug({titles: [{titleId: 'CUSA00002', platform: 'ps4', installedVersion: null}], scanDebug});
  assert.deepEqual(debug.scanDebug, scanDebug);
  assert.deepEqual(debug.ps4, [{titleId: 'CUSA00002', name: null, installedVersion: null}]);
  assert.ok(!('scanDebug' in buildDebug({scanDebug: undefined})));
  assert.deepEqual(buildDebug({scanDebug: {ps4: []}}).scanDebug, {ps4: []});
});

test('buildDebug copes with missing parts', () => {
  const debug = buildDebug({});
  assert.equal(debug.titles, 0);
  assert.deepEqual(debug.sources, {});
  assert.deepEqual(debug.scanErrors, []);
  assert.deepEqual(debug.ps4, []);
  assert.deepEqual(debug.actionsSeen, []);
  assert.equal(debug.lastRun, null);
  assert.equal(debug.firmwareRaw, null);
  assert.equal(debug.firmwareUsed, null);
});

// ---------- createGameCache ----------

const CACHE_ADAPTERS = {
  catalog: {type: 'catalog', mode: 'catalog', kind: 'store'},
  history: {type: 'history', mode: 'title', kind: 'official'},
};
const CACHE_SOURCES = [
  {id: 'cat', type: 'catalog', enabled: true},
  {id: 'hist', type: 'history', enabled: true},
];
const CACHE_TITLES = [
  {titleId: 'PPSA00001', name: 'One', platform: 'ps5', installedVersion: '01.000.000'},
  {titleId: 'PPSA00002', name: 'Two', platform: 'ps5', installedVersion: '01.000.000'},
  {titleId: 'PPSA00003', name: 'Three', platform: 'ps5', installedVersion: '01.000.000'},
];

function cacheState() {
  return {
    schema: 1,
    sources: {cat: {lastOk: NOW, lastTry: NOW, etag: null, error: null, gaveUp: false}},
    catalogs: {cat: {PPSA00001: [{version: '01.000.000', format: 'PKG', region: null, note: null}]}},
    titles: {PPSA00001: {hist: {checkedAt: NOW, okAt: NOW, patches: [{version: '01.000.000', requiredFirmware: null}]}}},
  };
}

function countingCache() {
  const calls = [];
  const cache = createGameCache((title, ...rest) => {
    calls.push(title.titleId);
    return computeGame(title, ...rest);
  });
  const all = (state, sources = CACHE_SOURCES, firmware = '13.60', titles = CACHE_TITLES) =>
    titles.map(title => cache.get(title, state, sources, CACHE_ADAPTERS, firmware));
  return {calls, cache, all};
}

test('createGameCache: the same inputs give the same view without computing again', () => {
  const {calls, all} = countingCache();
  const state = cacheState();
  const first = all(state);
  assert.deepEqual(calls, ['PPSA00001', 'PPSA00002', 'PPSA00003']);
  assert.deepEqual(first[0], computeGame(CACHE_TITLES[0], state, CACHE_SOURCES, CACHE_ADAPTERS, '13.60'));
  assert.equal(first[0].status, 'up-to-date');
  const second = all(state);
  assert.equal(calls.length, 3);
  for (let i = 0; i < 3; i++) assert.equal(second[i], first[i]);
  // A new state object around the same parts (a job of a title source for another title) changes nothing here.
  const third = all({...state, sources: {...state.sources, hist: {lastOk: NOW, lastTry: NOW, etag: null, error: null, gaveUp: false}}});
  assert.equal(calls.length, 3);
  assert.equal(third[1], first[1]);
});

test('createGameCache: a title job recomputes that title only', () => {
  const {calls, all} = countingCache();
  const state = cacheState();
  const before = all(state);
  calls.length = 0;
  const entry = {hist: {checkedAt: NOW, okAt: NOW, patches: [{version: '01.050.000', requiredFirmware: null}]}};
  const next = {...state, titles: {...state.titles, PPSA00002: entry}};
  const after = all(next);
  assert.deepEqual(calls, ['PPSA00002']);
  assert.equal(after[0], before[0]);
  assert.equal(after[2], before[2]);
  assert.equal(after[1].status, 'official-not-listed');
  assert.equal(after[1].latestOfficial, '01.050.000');
});

test('createGameCache: a catalog change, a catalog source failing or recovering recompute every title', () => {
  const {calls, all} = countingCache();
  const state = cacheState();
  all(state);
  calls.length = 0;
  const withCatalog = {...state, catalogs: {cat: {...state.catalogs.cat, PPSA00003: [{version: '01.020.000', format: 'PKG', region: null, note: null}]}}};
  assert.equal(all(withCatalog)[2].status, 'update-listed');
  assert.equal(calls.length, 3);
  calls.length = 0;
  const failing = {...withCatalog, sources: {cat: {...state.sources.cat, error: 'timeout'}}};
  assert.equal(all(failing)[2].lines[0].stale, true);
  assert.equal(calls.length, 3);
  calls.length = 0;
  all({...failing, sources: {cat: {...state.sources.cat, error: 'timeout', lastTry: NOW + 1, gaveUp: true}}});
  assert.equal(calls.length, 0, 'fields the status does not read');
  all({...failing, sources: {cat: {...state.sources.cat, lastOk: NOW + 5}}});
  assert.equal(calls.length, 3);
});

test('createGameCache: the sources list, the firmware, the adapters and the title itself count too', () => {
  const {calls, cache, all} = countingCache();
  const state = cacheState();
  all(state);
  calls.length = 0;
  all(state, CACHE_SOURCES.slice());
  assert.equal(calls.length, 3);
  calls.length = 0;
  all(state, CACHE_SOURCES.slice());
  assert.equal(calls.length, 3, 'a new list each time is a change each time');
  const sources = CACHE_SOURCES.slice();
  all(state, sources);
  calls.length = 0;
  all(state, sources, '9.00');
  assert.equal(calls.length, 3);
  calls.length = 0;
  all(state, sources, null);
  assert.equal(calls.length, 3);
  calls.length = 0;
  const updated = {...CACHE_TITLES[0], installedVersion: '00.900.000'};
  const views = all(state, sources, null, [updated, CACHE_TITLES[1], CACHE_TITLES[2]]);
  assert.deepEqual(calls, ['PPSA00001']);
  assert.equal(views[0].installedVersion, '00.900.000');
  calls.length = 0;
  cache.get(CACHE_TITLES[1], state, sources, {...CACHE_ADAPTERS}, null);
  assert.deepEqual(calls, ['PPSA00002']);
});

test('createGameCache copes with odd input', () => {
  const cache = createGameCache(title => ({titleId: title && title.titleId}));
  assert.deepEqual(cache.get({titleId: 'PPSA00001'}, null, null, null, null), {titleId: 'PPSA00001'});
  assert.deepEqual(cache.get({titleId: 'PPSA00001'}, {titles: 'x', sources: 7, catalogs: null}, [null, {id: 'a'}], {}, undefined), {titleId: 'PPSA00001'});
  assert.deepEqual(cache.get({}, {}, [], {}, null), {titleId: undefined});
  assert.deepEqual(cache.get(null, {}, [], {}, null), {titleId: null});
});

// What the scan of the installed games gives per title.
const installed = (titleId, over) => ({titleId, platform: 'ps5', name: `Game ${titleId}`, installedVersion: '01.000.000', versionFileUri: null, ...over});
const LIBRARY = [installed('PPSA00001'), installed('PPSA00002'), installed('PPSA00003'), installed('CUSA00004', {platform: 'ps4', installedVersion: '01.02'})];
// The same library read again: new objects with the same content.
const rescan = (change = titles => titles) => change(LIBRARY.map(title => ({...title})));

test('mergeScan: nothing changed, so every title and the list itself are the objects they were', () => {
  const merged = mergeScan(LIBRARY, rescan());
  assert.equal(merged.titles, LIBRARY);
  assert.deepEqual({added: merged.added, removed: merged.removed, changed: merged.changed}, {added: [], removed: [], changed: []});
});

test('mergeScan: a new version, a new name, a game installed, a game removed', () => {
  const scanned = rescan(titles => [
    {...titles[0], installedVersion: '01.050.000'},
    titles[2],
    {...titles[3], name: 'Renamed'},
    installed('PPSA00009'),
  ]);
  const merged = mergeScan(LIBRARY, scanned);
  assert.deepEqual(merged.titles.map(title => title.titleId), ['PPSA00001', 'PPSA00003', 'CUSA00004', 'PPSA00009'], 'in the order of the scan');
  assert.deepEqual(merged.changed, ['PPSA00001', 'CUSA00004']);
  assert.deepEqual(merged.added, ['PPSA00009']);
  assert.deepEqual(merged.removed, ['PPSA00002']);
  assert.equal(merged.titles[0], scanned[0], 'a changed title is the new object');
  assert.equal(merged.titles[0].installedVersion, '01.050.000');
  assert.equal(merged.titles[1], LIBRARY[2], 'an unchanged title is the object it was');
  assert.equal(merged.titles[2].name, 'Renamed');
  assert.notEqual(merged.titles, LIBRARY);
  assert.equal(LIBRARY.length, 4, 'the list it was given is left alone');
  // Every field of a title counts.
  for (const field of ['platform', 'name', 'installedVersion', 'versionFileUri']) {
    assert.deepEqual(mergeScan(LIBRARY, rescan(titles => [{...titles[0], [field]: 'x'}, ...titles.slice(1)])).changed, ['PPSA00001'], field);
  }
});

test('mergeScan: a title whose files could not be read this time keeps what was known of it', () => {
  const scanned = rescan(titles => [{...titles[0], name: 'PPSA00001', installedVersion: null}, ...titles.slice(1), installed('PPSA00009', {installedVersion: null})]);
  const merged = mergeScan(LIBRARY, scanned, ['PPSA00001', 'PPSA00009']);
  assert.equal(merged.titles[0], LIBRARY[0]);
  assert.deepEqual(merged.changed, []);
  // One that was not known before is taken as it was read.
  assert.deepEqual(merged.added, ['PPSA00009']);
  assert.equal(merged.titles[4], scanned[4]);
});

test('mergeScan: a scan without titles never empties the list; odd input is left out', () => {
  for (const nothing of [[], null, undefined, 'x']) {
    const merged = mergeScan(LIBRARY, nothing);
    assert.equal(merged.titles, LIBRARY, String(nothing));
    assert.deepEqual({added: merged.added, removed: merged.removed, changed: merged.changed, kept: merged.kept}, {added: [], removed: [], changed: [], kept: true});
  }
  assert.equal(mergeScan(LIBRARY, rescan()).kept, false);
  const merged = mergeScan([null, 7, LIBRARY[0]], [null, {titleId: 5}, {...LIBRARY[0]}, installed('PPSA00009'), installed('PPSA00009', {name: 'twice'})]);
  assert.deepEqual(merged.titles.map(title => title.titleId), ['PPSA00001', 'PPSA00009']);
  assert.equal(merged.titles[0], LIBRARY[0]);
  assert.deepEqual(mergeScan(null, [installed('PPSA00009')]).added, ['PPSA00009']);
});

test('replaceTitle: one title read again takes its place, or leaves the list when it is gone', () => {
  const same = replaceTitle(LIBRARY, 'PPSA00002', {...LIBRARY[1]});
  assert.equal(same.titles, LIBRARY);
  assert.deepEqual({added: same.added, removed: same.removed, changed: same.changed}, {added: [], removed: [], changed: []});
  const newer = {...LIBRARY[1], installedVersion: '01.070.000'};
  const changed = replaceTitle(LIBRARY, 'PPSA00002', newer);
  assert.deepEqual(changed.changed, ['PPSA00002']);
  assert.equal(changed.titles[1], newer);
  assert.equal(changed.titles[0], LIBRARY[0]);
  assert.equal(changed.titles[2], LIBRARY[2]);
  const gone = replaceTitle(LIBRARY, 'PPSA00002', null);
  assert.deepEqual(gone.removed, ['PPSA00002']);
  assert.deepEqual(gone.titles.map(title => title.titleId), ['PPSA00001', 'PPSA00003', 'CUSA00004']);
  // A title that is not in the list, or one read under another ID: nothing happens.
  assert.equal(replaceTitle(LIBRARY, 'PPSA77777', null).titles, LIBRARY);
  assert.equal(replaceTitle(LIBRARY, 'PPSA77777', installed('PPSA77777')).titles, LIBRARY);
  assert.equal(replaceTitle(LIBRARY, 'PPSA00002', installed('PPSA00003')).titles, LIBRARY);
  // The last game goes too: this is what the owner asked about, not a scan that found nothing.
  assert.deepEqual(replaceTitle([LIBRARY[0]], 'PPSA00001', null).titles, []);
});

test('focusAfter: the cursor stays on its game, or goes to the nearest row that is left', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'];
  assert.equal(focusAfter(rows, [], 'c'), 'c');
  assert.equal(focusAfter(rows, ['a', 'e'], 'c'), 'c');
  assert.equal(focusAfter(rows, ['c'], 'c'), 'd', 'the row that moves up into its place');
  assert.equal(focusAfter(rows, ['c', 'd'], 'c'), 'e');
  assert.equal(focusAfter(rows, ['c', 'd', 'e'], 'c'), 'b', 'nothing below: the row above');
  assert.equal(focusAfter(rows, ['e'], 'e'), 'd');
  assert.equal(focusAfter(rows, rows, 'c'), null, 'no row left');
  // The cursor was on no row of the list (another tab hides the game, or nothing was focused).
  assert.equal(focusAfter(rows, ['c'], 'x'), 'x');
  assert.equal(focusAfter(rows, ['x'], 'x'), 'a');
  assert.equal(focusAfter(rows, ['c'], null), null);
  for (const odd of [null, undefined, 'x']) assert.equal(focusAfter(odd, odd, 'c'), 'c', String(odd));
  assert.equal(focusAfter(null, ['c'], 'c'), null);
});

test('progressLabel: which phase of a refresh is running, and how far it is', () => {
  assert.equal(progressLabel({phase: 'scan', done: 34, total: 79}), 'SCANNING 34/79');
  assert.equal(progressLabel({done: 12, total: 271}), 'REFRESHING 12/271');
  assert.equal(progressLabel({phase: 'refresh', done: 0, total: 5}), 'REFRESHING 0/5');
  for (const none of [null, undefined, 7, 'x']) assert.equal(progressLabel(none), null, String(none));
  // The bar is the refresh's: reading the installed games takes a moment and has no bar.
  assert.equal(progressFraction({phase: 'scan', done: 34, total: 79}), null);
  assert.equal(progressFraction({phase: 'refresh', done: 1, total: 4}), 0.25);
  // The rest of the run is through and only notes are still coming: a quiet word, no bar.
  assert.equal(progressLabel({phase: 'notes'}), 'LOADING NOTES');
  assert.equal(progressFraction({phase: 'notes'}), null);
  assert.equal(progressFraction({phase: 'notes', done: 1, total: 4}), null);
});

test('progressLabel: a refresh that waits for its turn is said', () => {
  assert.equal(progressLabel({phase: 'notes'}, true), 'REFRESH QUEUED');
  assert.equal(progressLabel(null, true), 'REFRESH QUEUED');
  assert.equal(progressLabel({done: 12, total: 271}, true), 'QUEUED · 12/271');
  assert.equal(progressLabel({phase: 'scan', done: 34, total: 79}, true), 'QUEUED · 34/79');
  assert.equal(progressLabel({phase: 'notes'}, false), 'LOADING NOTES');
});

test('queueRefresh: a button pressed during a refresh is kept for after it', () => {
  // null is all games. The refresh in progress was not asked for, or only its notes are left.
  assert.deepEqual(queueRefresh([], null, undefined), [null]);
  assert.deepEqual(queueRefresh([], 'PPSA00001', undefined), ['PPSA00001']);
  assert.deepEqual(queueRefresh(['PPSA00001'], 'PPSA00002', undefined), ['PPSA00001', 'PPSA00002'], 'in the order asked');
  assert.deepEqual(queueRefresh(['PPSA00001'], 'PPSA00001', undefined), ['PPSA00001'], 'once each');
  assert.deepEqual(queueRefresh(['PPSA00001', 'PPSA00002'], null, undefined), [null], 'all games covers each of them');
  assert.deepEqual(queueRefresh([null], 'PPSA00001', undefined), [null]);
  assert.deepEqual(queueRefresh([null], null, undefined), [null]);
});

test('queueRefresh: what is being refreshed on request right now is not queued again', () => {
  assert.deepEqual(queueRefresh([], null, null), []);
  assert.deepEqual(queueRefresh([], 'PPSA00001', null), [], 'all games are being refreshed');
  assert.deepEqual(queueRefresh([], 'PPSA00001', 'PPSA00001'), []);
  assert.deepEqual(queueRefresh([], 'PPSA00002', 'PPSA00001'), ['PPSA00002']);
  assert.deepEqual(queueRefresh([], null, 'PPSA00001'), [null]);
});

test('createGameCache: a title the scan read anew is computed again, the others are not', () => {
  const {calls, cache, all} = countingCache();
  const state = cacheState();
  const before = all(state);
  calls.length = 0;
  // The same content read again: the same title objects, nothing computed.
  const same = mergeScan(CACHE_TITLES, CACHE_TITLES.map(title => ({...title}))).titles;
  assert.equal(same, CACHE_TITLES);
  all(state, CACHE_SOURCES, '13.60', same);
  assert.deepEqual(calls, []);
  // One game was updated on the console.
  const merged = mergeScan(CACHE_TITLES, CACHE_TITLES.map((title, index) => (index === 1 ? {...title, installedVersion: '01.050.000'} : {...title})));
  const after = all(state, CACHE_SOURCES, '13.60', merged.titles);
  assert.deepEqual(calls, ['PPSA00002']);
  assert.equal(after[1].installedVersion, '01.050.000');
  assert.notEqual(after[1], before[1]);
  assert.equal(after[0], before[0]);
  assert.equal(after[2], before[2]);
  // A game that was removed is forgotten: installed again, it is computed again.
  calls.length = 0;
  cache.forget(['PPSA00003', 'PPSA77777', null]);
  cache.get(CACHE_TITLES[2], state, CACHE_SOURCES, CACHE_ADAPTERS, '13.60');
  assert.deepEqual(calls, ['PPSA00003']);
  cache.forget(null);
});

test('buildDebug: what the last scan of the installed games did, in numbers', () => {
  const lastScan = {at: 1900000000000, ms: 42, added: 1, removed: 2, changed: 3, kept: false, titles: ['PPSA00001'], name: 'x'};
  assert.deepEqual(buildDebug({lastScan}).lastScan, {at: 1900000000000, ms: 42, added: 1, removed: 2, changed: 3, kept: false});
  assert.deepEqual(buildDebug({lastScan: {at: 5, ms: 'x', added: null, kept: 1}}).lastScan, {at: 5, ms: 0, added: 0, removed: 0, changed: 0, kept: false});
  assert.equal(buildDebug({}).lastScan, null);
  assert.equal(buildDebug({lastScan: 'x'}).lastScan, null);
});
