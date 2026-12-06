// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {FILTERS, buildRows, summary, stepFilter, toggleHidden, toggleSource, countByStatus, buildDebug, createGameCache} from '../app/src/ui/model.js';
import {computeGame} from '../app/src/core/status.js';
import {
  ageText, displayName, gameLabel, clip, shortVersion, rowStatus, firmwareText, detailView, sourceRows,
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
const notesTexts = view => view.notes.flatMap(block => [`# ${block.heading}${block.mark ? ` [${block.mark}]` : ''}`].concat(block.lines));
const tileOf = (view, label) => tileTexts(view).find(text => text.startsWith(`${label}|`));
// What the pane counts against its room: the taller table, and per note its heading (two rows) and lines.
const unitCount = view => Math.max(view.official ? view.official.rows.length : 0, view.stores ? view.stores.rows.length : 0)
  + view.notes.reduce((sum, block) => sum + 2 + block.lines.length, 0);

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

test('detailView: "What\'s new" shows the start of the newest note and where it is from', () => {
  const view = detailView(notesView([
    entry({version: '01.056.000', newer: true, date: '2026-06-26', notes: LONG_NOTE}),
    entry({version: '01.052.000', newer: true, notes: 'Older text.'}),
  ]), NOW, 40);
  assert.deepEqual(tableTexts(view.official), ['# Official, newer than installed', '1.056 | 2026-06-25 | 140.3 GB | ', '1.052 |  |  | ']);
  assert.deepEqual(tableTexts(view.stores), ['# Stores · checked 2 min ago', 'blackbox | 1.052:update |  | PKG | ']);
  assert.deepEqual(notesTexts(view), [
    "# What's new in 1.056 · unofficial notes, updatecrazy",
    'Fixed a crash when loading a save made in an older version of the game. Improved',
    'performance in the capital. Fixed [link] and several quest blockers reported by',
    'players.',
  ]);
  // The first entry without text is passed over.
  const second = detailView(notesView([entry({version: '01.056.000', newer: true, notes: null}), entry({newer: true, notes: 'Older text.'})]), NOW, 40);
  assert.deepEqual(notesTexts(second), ["# What's new in 1.052 · unofficial notes, updatecrazy", 'Older text.']);
});

test('detailView: at most three lines of a note, the last one ends in "..."', () => {
  const lines = detailView(notesView([entry({version: '01.056.000', newer: true, notes: `${LONG_NOTE} ${LONG_NOTE}`})]), NOW, 40).notes[0].lines;
  assert.equal(lines.length, 3);
  assert.ok(lines[2].endsWith('...'));
  for (const line of lines) assert.ok(line.length <= 80, line);
});

test('detailView: notes states are a heading alone; the stale mark and other source names', () => {
  const heading = (entries, over) => notesTexts(detailView(notesView(entries, over), NOW));
  assert.deepEqual(heading([]), ["# What's new · updatecrazy: nothing found"]);
  assert.deepEqual(heading([], {state: 'never'}), ["# What's new · updatecrazy: not checked yet"]);
  assert.deepEqual(heading([], {state: 'error'}), ["# What's new · updatecrazy: unavailable"]);
  assert.deepEqual(heading([entry({version: '01.056.000', newer: true, notes: 'Text.'})], {stale: true}),
    ["# What's new in 1.056 · unofficial notes, updatecrazy [stale]", 'Text.']);
  assert.deepEqual(heading([entry({version: '01.056.000', newer: true, notes: 'Text.'})], {sourceId: 'patch-site'}),
    ["# What's new in 1.056 · unofficial notes, patch-site", 'Text.']);
});

test('detailView: the official patch-notes preview of a PS4 title', () => {
  const view = detailView(game({
    platform: 'ps4', installedVersion: '01.00', status: 'update-listed', bestStoreVersion: '01.07', checkedAt: NOW,
    lines: [
      official([
        entry({version: '01.07', newer: true, date: '2019-03-01', notes: 'Bug fixes.', notesChars: 10}),
        entry({version: '01.06', newer: true, notes: 'Stability.', notesChars: 10}),
      ], {sourceId: 'official-orbis'}),
      store('blackbox', [entry({version: '01.07', formats: ['PKG'], regions: ['EUR'], newer: true})]),
    ],
  }), NOW, 40);
  assert.deepEqual(tableTexts(view.official), ['# Official, newer than installed', '1.07 | 2019-03-01 |  | ', '1.06 |  |  | ']);
  assert.deepEqual(notesTexts(view), ["# What's new in 1.07 · official preview", 'Bug fixes.']);
  assert.deepEqual(tableTexts(view.stores), ['# Stores · checked just now', 'blackbox | 1.07:update |  | PKG · EUR | ']);
});

test('detailView: the stores table, one row per listed version', () => {
  const view = detailView(game({
    status: 'update-listed', bestStoreVersion: '01.052.000', checkedAt: NOW - 12 * MINUTE,
    lines: [
      store('blackbox', [entry({formats: ['PKG', 'FFPFSC'], newer: true})]),
      store('dlpsgame', [
        entry({version: 'v01.052', formats: ['PKG', 'exFAT'], regions: ['EU'], note: 'Arabic / BackPort', newer: true}),
        entry({version: '01.041', formats: ['exFAT']}),
        entry({version: '01.030.000'}),
      ]),
      store('overdrive', [entry({version: null, formats: ['PKG']}), entry({version: 'Latest'})], {stale: true}),
      store('warned', [entry({version: '01.060.000', newer: true, needsFirmware: '14.00', note: 'big'})]),
      store('fpkgi', [], {state: 'error'}),
      store('other', [], {state: 'never'}),
      store('third', []),
    ],
  }), NOW, 40);
  assert.equal(view.official, null);
  assert.deepEqual(tableTexts(view.stores), [
    '# Stores · checked 12 min ago',
    'blackbox | 1.052:update |  | PKG, FFPFSC | ',
    'dlpsgame | 1.052:update |  | PKG, exFAT · EU | Arabic / BackPort',
    ' | 1.041:plain |  | exFAT | ',
    ' | 1.030:dim |  |  | ',
    'overdrive[stale] | listed, version unknown · PKG',
    ' | listed, version unknown · (Latest)',
    'warned | 1.060:plain | needs FW 14.00 |  | big',
    'fpkgi | unavailable',
    'other | not checked',
    'third | not listed',
  ]);
  // Without an installed version nothing is newer or older.
  const unknown = detailView(game({installedVersion: null, lines: [store('blackbox', [entry({version: '01.07'})])]}), NOW);
  assert.deepEqual(unknown.stores.rows.map(rowText), ['blackbox | 1.07:plain |  |  | ']);
});

test('detailView stores: what the source wrote next to an entry stands where there is room', () => {
  const rows = (fields, units = 40, beside = true) => detailView(game({
    lines: (beside ? [official([entry({version: '01.056.000', newer: true})])] : []).concat([store('dlpsgame', [entry({newer: true, ...fields})])]),
  }), NOW, units).stores.rows.map(rowText);
  // "listed as": the version text of the source, when the app read another version out of it.
  assert.deepEqual(rows({listedAs: '1.052'}), ['dlpsgame | 1.052:update |  |  | listed as 1.052']);
  assert.deepEqual(rows({listedAs: '1.52', note: 'EU'}), ['dlpsgame | 1.052:update |  |  | listed as 1.52 · EU']);
  // No room for both beside the official table: the note stays, "listed as" goes; never the version.
  assert.deepEqual(rows({listedAs: '1.052', note: 'Arabic / BackPort'}), ['dlpsgame | 1.052:update |  |  | Arabic / BackPort']);
  assert.deepEqual(rows({listedAs: '1.052', formats: ['PKG', 'exFAT'], regions: ['EUR']}), ['dlpsgame | 1.052:update |  | PKG, exFAT · EUR | ']);
  assert.deepEqual(rows({listedAs: '1.052', formats: ['PKG', 'exFAT'], regions: ['EUR']}, 40, false),
    ['dlpsgame | 1.052:update |  | PKG, exFAT · EUR | listed as 1.052']);
  // A note too long for the row gets one of its own while the pane has rows for it; "listed as"
  // stands with it there when that row holds both.
  const long = 'Needs the backport for 9.00 to 11.00, Arabic subtitles';
  assert.deepEqual(rows({listedAs: '1.052', note: long}), ['dlpsgame | 1.052:update |  |  | ', `> ${long}`]);
  assert.deepEqual(rows({note: long}, 1), [`dlpsgame | 1.052:update |  |  | ${long}`]);
  assert.deepEqual(rows({note: long}, 40, false), [`dlpsgame | 1.052:update |  |  | ${long}`], 'it fits the whole width');
  assert.deepEqual(rows({listedAs: '1.052', note: `${long}, extra`}, 40, false), ['dlpsgame | 1.052:update |  |  | ', `> listed as 1.052 · ${long}, extra`]);
  assert.deepEqual(rows({listedAs: 'x'.repeat(300)}), ['dlpsgame | 1.052:update |  |  | '], 'a version text that is no version text');
});

test('detailView: a store that is turned off keeps a row that says so', () => {
  const lines = [official([entry({version: '01.056.000', newer: true})]), store('overdrive', [entry({newer: true})])];
  const view = detailView(game({lines, checkedAt: NOW}), NOW, 12, ['blackbox', 'dlpsgame']);
  assert.deepEqual(tableTexts(view.stores), ['# Stores · checked just now', 'overdrive | 1.052:update |  |  | ', 'blackbox | off', 'dlpsgame | off']);
  // It says nothing else: the tiles and the age of the check are those of the sources in use.
  assert.deepEqual(view.tiles, detailView(game({lines, checkedAt: NOW}), NOW).tiles);
  const allOff = detailView(game({lines: [lines[0]], checkedAt: NOW}), NOW, 12, ['blackbox']);
  assert.equal(tileOf(allOff, 'In stores'), 'In stores|no sources|dim|');
  assert.deepEqual(tableTexts(allOff.stores), ['# Stores · checked just now', 'blackbox | off']);
  // Tight room: an "off" row counts like any other, and anything but a list of ids is no list.
  assert.ok(unitCount(detailView(fullView(), NOW, 7, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])) <= 7);
  assert.deepEqual(detailView(game({lines, checkedAt: NOW}), NOW, 12, 'blackbox'), detailView(game({lines, checkedAt: NOW}), NOW, 12));
  assert.deepEqual(detailView(game({lines, checkedAt: NOW}), NOW, 12, [null, 7, '']), detailView(game({lines, checkedAt: NOW}), NOW, 12));
});

test('detailView: a source shows three versions at most, then "+ n more"', () => {
  const many = [];
  for (let i = 0; i < 9; i++) many.push(entry({version: `01.0${i}0.000`, formats: ['PKG']}));
  const rows = detailView(game({lines: [store('blackbox', many)], checkedAt: NOW}), NOW, 40).stores.rows.map(rowText);
  assert.equal(rows.length, 4);
  assert.equal(rows[3], ' | + 6 more');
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
const sizes = view => `official ${view.official ? view.official.rows.length : '-'}, stores ${view.stores.rows.length}, notes ${view.notes.map(block => block.lines.length).join('+')}`;

test('detailView budget: the tables stand side by side; what does not fit gives way in turn', () => {
  assert.equal(sizes(detailView(fullView(), NOW, 40)), 'official 5, stores 6, notes 3');
  // Twelve rows, the pane on screen: everything, the note with its third line.
  assert.equal(sizes(detailView(fullView(), NOW)), 'official 5, stores 6, notes 3');
  assert.equal(sizes(detailView(fullView(), NOW, 11)), 'official 5, stores 6, notes 3');
  // The note keeps two lines.
  assert.equal(sizes(detailView(fullView(), NOW, 10)), 'official 5, stores 6, notes 2');
  // A store's long note goes back on its entry's row.
  const noRow = detailView(fullView(), NOW, 9);
  assert.equal(sizes(noRow), 'official 5, stores 5, notes 2');
  assert.ok(!noRow.stores.rows.some(row => row.kind === 'note'));
  assert.equal(noRow.stores.rows[3].note, 'Needs the backport for 9.00 to 11.00, Arabic subtitles');
  // blackbox lists a version and something without one: the latter goes; the official table counts its rest.
  const fitted = detailView(fullView(), NOW, 8);
  assert.equal(sizes(fitted), 'official 4, stores 4, notes 2');
  assert.deepEqual(fitted.stores.rows.map(row => `${row.source}|${row.version}`), ['blackbox|1.052', 'overdrive|1.052', 'dlpsgame|1.052', '|1.041']);
  assert.equal(rowText(fitted.official.rows[3]), ' | + 2 older');
  // Now a store shows fewer versions.
  const tight = detailView(fullView(), NOW, 7);
  assert.equal(sizes(tight), 'official 3, stores 3, notes 2');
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

test('detailView budget: two notes blocks leave the tables what is left', () => {
  const view = fullView();
  view.lines[0] = official(view.lines[0].entries.map((item, index) => (index === 0 ? {...item, notes: LONG_NOTE} : item)));
  const both = detailView(view, NOW, 12);
  assert.deepEqual(both.notes.map(block => block.heading), ["What's new in 1.056 · official preview", "What's new in 1.056 · unofficial notes, updatecrazy"]);
  assert.equal(sizes(both), 'official 4, stores 4, notes 2+2');
  assert.equal(unitCount(both), 12);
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
  assert.deepEqual(detailView(null, NOW), {tiles: [], official: null, stores: null, notes: []});
  const none = detailView(game({lines: []}), NOW);
  assert.deepEqual(tileTexts(none), ['Installed|1.041|plain|on this console:dim', 'In stores|no sources|dim|', 'Official latest|no sources|dim|']);
  assert.deepEqual([none.official, none.stores, none.notes], [null, null, []]);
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
    notesLine([entry({version: 'été', newer: true, notes: 'Texte'})], {sourceId: 'notes-žluťoučký'}),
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
  for (const block of view.notes) plain.push(block.heading, block.mark);
  assert.ok(plain.length > 20);
  for (const text of plain) assert.match(text, /^[\x20-\x7e\u00b7\u2192]*$/, text);
  // Text a source wrote keeps its letters: it is drawn in the other face.
  assert.deepEqual(view.stores.rows[1], {kind: 'note', text: 'Čeština'});
  assert.deepEqual(view.notes.map(block => block.lines[0]), ['Été', 'Texte']);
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
  assert.deepEqual(debug.lastRun, {startedAt: 1, finishedAt: 2, done: 3, failedSources: ['blackbox'], slowed: ['example.org'], retried: 2, serial: true, net: {peakInFlight: 4}});
  const json = JSON.stringify(debug);
  assert.ok(!/:\/\/|example\.invalid|Secret Name|etag|abc/.test(json), json);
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
