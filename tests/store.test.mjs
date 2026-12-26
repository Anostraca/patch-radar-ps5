// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {DATA_DIR, createStore, defaultSources, emptyState, pruneState} from '../app/src/core/store.js';
import {createFakeFs} from './helpers/fake-fs.mjs';

const DIR = '/data/patch-radar';
const CONFIG = `${DIR}/config.json`;
const SOURCES = `${DIR}/sources.json`;
const STATE = `${DIR}/cache/state.json`;
const TRUNCATED = '{"schema":1,"titles":{';

const source = fields => ({
  id: 'blackbox',
  type: 'blackbox-v2',
  enabled: true,
  url: 'https://example.invalid/catalogue.json',
  intervalMinutes: 60,
  ...fields,
});

const sampleState = () => ({
  schema: 1,
  sources: {blackbox: {lastOk: 1000, lastTry: 2000, etag: 'W/"abc"', error: null}},
  catalogs: {
    blackbox: {
      PPSA21704: [{version: '01.052.000', format: 'PKG', region: 'EU', note: null}],
      PPSA00002: [{version: null, format: null, region: null, note: 'listed'}],
    },
    fpkgi: {PPSA00002: [], CUSA90002: []},
  },
  titles: {
    PPSA21704: {'official-prospero': {checkedAt: 3000, patches: [{version: '01.052.000', requiredFirmware: '10.01', isLatest: true}]}},
    PPSA00002: {overdrive: {checkedAt: 3000, error: 'unavailable'}},
  },
});

const storeWith = files => {
  const fs = createFakeFs(files);
  return {fs, store: createStore(fs)};
};
const writes = fs => fs.calls.filter(call => call.op === 'writeFile');

const DEFAULT_IDS = ['official-prospero', 'official-orbis', 'blackbox', 'overdrive', 'padrino', 'dlpsgame', 'superpsx', 'notes-updatecrazy', 'notes-mp1st'];
// A config that says every default source has been offered: loadSources then adds nothing to the file.
const OFFERED = JSON.stringify({firmware: null, hidden: [], sourceDefaults: DEFAULT_IDS});
// A sources.json of an owner who has seen all defaults (what the tests about the file's entries need).
const storeWithSources = text => storeWith({[SOURCES]: text, [CONFIG]: OFFERED});

test('default sources: the five from the plan, a second list in the overdrive layout, the PS4 patch history, the listing crawl (off) and the two patch-notes sites (the second off)', () => {
  assert.equal(DATA_DIR, '/data/patch-radar');
  assert.deepEqual(defaultSources(), [
    {id: 'official-prospero', type: 'prospero-history', enabled: true, url: 'https://prosperopatches.com', intervalMinutes: 60},
    {id: 'official-orbis', type: 'orbis-history', enabled: true, url: 'https://orbispatches.com', intervalMinutes: 60},
    {id: 'blackbox', type: 'blackbox-v2', enabled: true, url: 'https://raw.githubusercontent.com/D3ATHLY/blackbox/HEAD/catalog/catalogue-v2.json', intervalMinutes: 60},
    {id: 'overdrive', type: 'overdrive-release', enabled: true, url: 'https://raw.githubusercontent.com/MyLuxy/overdrive/HEAD/app/data/releases/{titleId}.json', intervalMinutes: 60},
    {id: 'padrino', type: 'overdrive-release', enabled: true, url: 'https://raw.githubusercontent.com/B4ckd0orl/Padrino-Store/HEAD/app/data/releases/{titleId}.json', intervalMinutes: 60},
    {id: 'dlpsgame', type: 'wordpress-search', enabled: true, url: 'https://dlpsgame.com/wp-json/wp/v2/posts?search={titleId}&per_page=5&_fields=id,title,modified,content', intervalMinutes: 60},
    {id: 'superpsx', type: 'listing-crawl', enabled: true, url: 'https://www.superpsx.com', intervalMinutes: 1440},
    {id: 'notes-updatecrazy', type: 'updatecrazy-notes', enabled: true, url: 'https://updatecrazy.com/wp-json/wp/v2/posts?search={query}&per_page=12&orderby=date&_fields=date,title,excerpt', intervalMinutes: 1440},
    {id: 'notes-mp1st', type: 'mp1st-notes', enabled: true, url: 'https://mp1st.com/wp-json/wp/v2/posts?search={query}&categories=52&orderby=relevance&per_page=20&_fields=date,title,excerpt', intervalMinutes: 1440},
  ]);
  // The crawl source has a base address only: no search, no REST route, nothing robots.txt closes.
  assert.equal(/wp-json|[?&]s=|search|rest_route/.test(defaultSources().find(entry => entry.id === 'superpsx').url), false);
  assert.deepEqual(defaultSources().map(entry => entry.id), DEFAULT_IDS);
  defaultSources()[0].enabled = false;
  assert.equal(defaultSources()[0].enabled, true, 'each call returns a fresh list');
});

test('first run: defaults everywhere and sources.json is created', () => {
  const {fs, store} = storeWith({});

  assert.deepEqual(store.loadSources(), defaultSources());
  assert.equal(fs.exists(SOURCES), true);
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), defaultSources());
  assert.match(fs.readFile(SOURCES), /^\[\n  \{\n    "id"/, 'written pretty for hand editing');

  // The defaults just written are noted in the config as offered.
  assert.deepEqual(store.loadConfig(), {firmware: null, hidden: [], music: true, sourceDefaults: DEFAULT_IDS});
  assert.deepEqual(store.loadState(), emptyState());
  assert.deepEqual(emptyState(), {schema: 1, sources: {}, catalogs: {}, titles: {}});
  assert.equal(fs.exists(`${DIR}/sources.json.bad`), false);
});

test('first run reads back what it wrote on the next start', () => {
  const {fs, store} = storeWith({});
  store.loadSources();
  assert.deepEqual(createStore(fs).loadSources(), defaultSources());
  assert.deepEqual(writes(fs).map(call => call.path), [`${SOURCES}.tmp`, `${CONFIG}.tmp`], 'second start does not rewrite the files');
});

test('a custom dir is used for every file', () => {
  const fs = createFakeFs({});
  const store = createStore(fs, {dir: '/data/elsewhere'});
  store.loadSources();
  assert.equal(store.saveState(emptyState()), true);
  assert.equal(store.saveConfig({firmware: null, hidden: []}), true);
  assert.equal(store.writeDebug('x', {}), true);
  assert.ok(fs.calls.every(call => call.path.startsWith('/data/elsewhere')));
  assert.equal(fs.exists('/data/elsewhere/cache/state.json'), true);
});

test('saveState then loadState round-trips through an atomic, synced write', () => {
  const {fs, store} = storeWith({});
  const state = sampleState();

  assert.equal(store.saveState(state), true);
  assert.deepEqual(store.loadState(), state);
  assert.deepEqual(createStore(fs).loadState(), state);

  const written = writes(fs);
  assert.equal(written.length, 1);
  assert.equal(written[0].path, `${STATE}.tmp`);
  assert.equal(written[0].sync, true);
  assert.equal(written[0].text, JSON.stringify(state), 'state is written compact');

  const ops = fs.calls.map(call => call.op);
  const writeAt = ops.indexOf('writeFile');
  const rename = fs.calls[writeAt + 1];
  assert.deepEqual(rename, {op: 'rename', path: `${STATE}.tmp`, to: STATE});
  assert.equal(fs.exists(`${STATE}.tmp`), false);
  assert.deepEqual(
    fs.calls.slice(0, writeAt).filter(call => call.op === 'mkdir'),
    [
      {op: 'mkdir', path: DIR, recursive: true},
      {op: 'mkdir', path: `${DIR}/cache`, recursive: true},
    ],
  );
});

test('saveState replaces the previous state', () => {
  const {store} = storeWith({});
  store.saveState(sampleState());
  const next = {...emptyState(), sources: {blackbox: {lastOk: 1, lastTry: 2, etag: null, error: 'unavailable'}}};
  assert.equal(store.saveState(next), true);
  assert.deepEqual(store.loadState(), next);
});

test('Review Focus 1: a half-written state.json gives an empty state and is kept as .bad', () => {
  const {fs, store} = storeWith({[STATE]: TRUNCATED});
  assert.deepEqual(store.loadState(), emptyState());
  assert.equal(fs.readFile(`${STATE}.bad`), TRUNCATED);
  assert.equal(fs.exists(STATE), false);
  assert.equal(store.saveState(sampleState()), true);
  assert.deepEqual(store.loadState(), sampleState());
});

test('Review Focus 1: a corrupt sources.json gives the defaults and is kept as .bad', () => {
  const {fs, store} = storeWith({[SOURCES]: '[{"id":"blackbox","type":'});
  assert.deepEqual(store.loadSources(), defaultSources());
  assert.equal(fs.readFile(`${SOURCES}.bad`), '[{"id":"blackbox","type":');
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), defaultSources(), 'a fresh editable file is written');
});

test('Review Focus 1: a corrupt config.json gives the defaults and is kept as .bad', () => {
  const {fs, store} = storeWith({[CONFIG]: '{"firmware":"10.'});
  assert.deepEqual(store.loadConfig(), {firmware: null, hidden: [], music: true});
  assert.equal(fs.readFile(`${CONFIG}.bad`), '{"firmware":"10.');
  assert.equal(fs.exists(CONFIG), false);
});

test('an empty file counts as corrupt', () => {
  const {fs, store} = storeWith({[STATE]: '', [CONFIG]: '', [SOURCES]: ''});
  assert.deepEqual(store.loadState(), emptyState());
  assert.deepEqual(store.loadConfig(), {firmware: null, hidden: [], music: true});
  assert.deepEqual(store.loadSources(), defaultSources());
  for (const file of [STATE, CONFIG, SOURCES]) assert.equal(fs.exists(`${file}.bad`), true, file);
});

test('a newer corrupt file replaces an older .bad', () => {
  const {fs, store} = storeWith({[STATE]: TRUNCATED, [`${STATE}.bad`]: 'older'});
  assert.deepEqual(store.loadState(), emptyState());
  assert.equal(fs.readFile(`${STATE}.bad`), TRUNCATED);
});

test('a corrupt file that cannot be moved aside still gives defaults', () => {
  const {fs, store} = storeWith({[STATE]: TRUNCATED, [SOURCES]: 'nope', [CONFIG]: 'nope'});
  for (const file of [STATE, SOURCES, CONFIG]) fs.failOn('rename', file, 'Read-only file system');
  assert.deepEqual(store.loadState(), emptyState());
  assert.deepEqual(store.loadSources(), defaultSources());
  assert.deepEqual(store.loadConfig(), {firmware: null, hidden: [], music: true});
  assert.equal(fs.readFile(SOURCES), 'nope', 'the unreadable file is not overwritten when it could not be kept');
});

test('no load throws when the file system fails', () => {
  for (const op of ['exists', 'readFile']) {
    const {fs, store} = storeWith({[STATE]: JSON.stringify(sampleState()), [SOURCES]: '[]', [CONFIG]: '{"firmware":"10.01"}'});
    for (const file of [STATE, SOURCES, CONFIG]) fs.failOn(op, file);
    assert.deepEqual(store.loadState(), emptyState(), op);
    assert.deepEqual(store.loadSources(), defaultSources(), op);
    assert.deepEqual(store.loadConfig(), {firmware: null, hidden: [], music: true}, op);
    assert.equal(writes(fs).length, 0, 'a file that could not be read is left alone');
    assert.equal(fs.calls.some(call => call.op === 'rename'), false);
  }
});

test('first run on a read-only file system still returns the defaults', () => {
  const {fs, store} = storeWith({});
  fs.failOn('mkdir', DIR, 'Read-only file system');
  assert.deepEqual(store.loadSources(), defaultSources());
  assert.equal(fs.exists(SOURCES), false);
});

test('state with another schema or the wrong shape gives an empty state', () => {
  const wrong = [
    {...sampleState(), schema: 99},
    {...sampleState(), schema: '1'},
    {schema: 1, sources: {}, catalogs: {}},
    {schema: 1, sources: {}, catalogs: [], titles: {}},
    {schema: 1, sources: null, catalogs: {}, titles: {}},
    {schema: 1, sources: {}, catalogs: {}, titles: 'x'},
    [],
    null,
    7,
  ];
  for (const value of wrong) {
    const {store} = storeWith({[STATE]: JSON.stringify(value)});
    assert.deepEqual(store.loadState(), emptyState(), JSON.stringify(value));
  }
});

test('state entries are not deep-validated', () => {
  const loose = {schema: 1, sources: {blackbox: {}}, catalogs: {blackbox: {PPSA21704: [{}]}}, titles: {PPSA21704: {overdrive: {}}}};
  const {store} = storeWith({[STATE]: JSON.stringify(loose)});
  assert.deepEqual(store.loadState(), loose);
});

test('sources.json: invalid entries are dropped, the others kept', () => {
  const entries = [
    source({id: 'keep-1'}),
    source({id: 'unknown-type', type: 'torrent-index'}),
    {type: 'blackbox-v2', enabled: true, url: 'https://example.invalid/a.json', intervalMinutes: 60},
    source({id: ''}),
    source({id: 42}),
    source({id: 'interval-text', intervalMinutes: '60'}),
    source({id: 'interval-null', intervalMinutes: null}),
    source({id: 'interval-missing', intervalMinutes: undefined}),
    source({id: 'url-missing', url: undefined}),
    source({id: 'url-number', url: 5}),
    null,
    'blackbox',
    [],
    source({id: 'keep-2', type: 'fpkgi-json', enabled: false, url: '', intervalMinutes: 1440}),
  ];
  const text = JSON.stringify(entries);
  const {fs, store} = storeWithSources(text);

  assert.deepEqual(store.loadSources(), [
    source({id: 'keep-1'}),
    source({id: 'keep-2', type: 'fpkgi-json', enabled: false, url: '', intervalMinutes: 1440}),
  ]);
  assert.equal(fs.readFile(SOURCES), text, 'the owner\'s file is not rewritten');
  assert.equal(fs.exists(`${SOURCES}.bad`), false);
});

test('sources.json: a non-finite interval is dropped, an interval below 5 is raised to 5', () => {
  const text = `[${JSON.stringify(source({id: 'low', intervalMinutes: 1}))},${JSON.stringify(source({id: 'zero', intervalMinutes: 0}))},${JSON.stringify(source({id: 'negative', intervalMinutes: -30}))},${JSON.stringify(source({id: 'five', intervalMinutes: 5}))},{"id":"huge","type":"blackbox-v2","enabled":true,"url":"","intervalMinutes":1e999}]`;
  const {store} = storeWithSources(text);
  assert.deepEqual(
    store.loadSources().map(entry => [entry.id, entry.intervalMinutes]),
    [['low', 5], ['zero', 5], ['negative', 5], ['five', 5]],
  );
});

test('sources.json: every known adapter type is accepted', () => {
  const types = ['prospero-history', 'orbis-history', 'blackbox-v2', 'fpkgi-json', 'overdrive-release', 'wordpress-search', 'updatecrazy-notes', 'listing-crawl', 'mp1st-notes'];
  const {store} = storeWithSources(JSON.stringify(types.map(type => source({id: type, type}))));
  assert.deepEqual(store.loadSources().map(entry => entry.type), types);
});

test('sources.json: enabled must be a boolean, anything else counts as off', () => {
  const entries = [true, false, 'true', 1, null, undefined].map((enabled, index) => source({id: `s${index}`, enabled}));
  const {store} = storeWithSources(JSON.stringify(entries));
  assert.deepEqual(store.loadSources().map(entry => entry.enabled), [true, false, false, false, false, false]);
});

test('sources.json: the first of two entries with one id wins, extra fields are not carried', () => {
  const entries = [
    source({id: 'twice', url: 'https://example.invalid/first.json', comment: 'mine'}),
    source({id: 'twice', url: 'https://example.invalid/second.json'}),
    source({id: 'toString', type: 'fpkgi-json'}),
  ];
  const {store} = storeWithSources(JSON.stringify(entries));
  assert.deepEqual(store.loadSources(), [
    source({id: 'twice', url: 'https://example.invalid/first.json'}),
    source({id: 'toString', type: 'fpkgi-json'}),
  ]);
});

test('sources.json: an empty list is valid, anything that is not a list is corrupt', () => {
  const empty = storeWithSources('[]');
  assert.deepEqual(empty.store.loadSources(), []);
  assert.equal(empty.fs.exists(`${SOURCES}.bad`), false);
  assert.equal(writes(empty.fs).length, 0);

  for (const text of ['{"sources":[]}', 'null', '"x"', '5']) {
    const {fs, store} = storeWith({[SOURCES]: text});
    assert.deepEqual(store.loadSources(), defaultSources(), text);
    assert.equal(fs.readFile(`${SOURCES}.bad`), text);
  }
});

test('config: firmware is a string or null, hidden a list of strings', () => {
  const cases = [
    ['{"firmware":"10.01","hidden":["PPSA21704","CUSA90002"]}', {firmware: '10.01', hidden: ['PPSA21704', 'CUSA90002'], music: true}],
    ['{}', {firmware: null, hidden: [], music: true}],
    ['{"firmware":10.01,"hidden":"PPSA21704"}', {firmware: null, hidden: [], music: true}],
    ['{"firmware":null,"hidden":["PPSA21704",7,null,{},"CUSA90002"]}', {firmware: null, hidden: ['PPSA21704', 'CUSA90002'], music: true}],
    ['{"firmware":["10.01"],"hidden":{"0":"PPSA21704"},"other":1}', {firmware: null, hidden: [], music: true}],
    ['﻿{"firmware":"9.60"}', {firmware: '9.60', hidden: [], music: true}],
    ['{"firmware":"9.60","sourceDefaults":["blackbox","overdrive"]}', {firmware: '9.60', hidden: [], music: true, sourceDefaults: ['blackbox', 'overdrive']}],
    ['{"sourceDefaults":[]}', {firmware: null, hidden: [], music: true, sourceDefaults: []}],
    ['{"sourceDefaults":["blackbox",7,null,"blackbox",{},"dlpsgame"]}', {firmware: null, hidden: [], music: true, sourceDefaults: ['blackbox', 'dlpsgame']}],
    ['{"sourceDefaults":"blackbox"}', {firmware: null, hidden: [], music: true}],
    ['{"sourceDefaults":{"0":"blackbox"}}', {firmware: null, hidden: [], music: true}],
  ];
  for (const [text, expected] of cases) {
    const {fs, store} = storeWith({[CONFIG]: text});
    assert.deepEqual(store.loadConfig(), expected, text);
    assert.equal(fs.exists(`${CONFIG}.bad`), false, text);
  }
});

test('config: JSON that is not an object is corrupt', () => {
  for (const text of ['[]', 'null', '"10.01"', '3']) {
    const {fs, store} = storeWith({[CONFIG]: text});
    assert.deepEqual(store.loadConfig(), {firmware: null, hidden: [], music: true}, text);
    assert.equal(fs.readFile(`${CONFIG}.bad`), text);
  }
});

test('saveConfig then loadConfig round-trips, written pretty and atomically', () => {
  const {fs, store} = storeWith({});
  const config = {firmware: '10.01', hidden: ['PPSA21704'], music: true};

  assert.equal(store.saveConfig(config), true);
  assert.deepEqual(store.loadConfig(), config);
  assert.equal(fs.readFile(CONFIG), `${JSON.stringify(config, null, 2)}\n`);

  const written = writes(fs);
  assert.deepEqual(written.map(call => [call.path, call.sync]), [[`${CONFIG}.tmp`, true]]);
  assert.deepEqual(fs.calls.find(call => call.op === 'rename'), {op: 'rename', path: `${CONFIG}.tmp`, to: CONFIG});
});

test('config: music is on unless the file says false, and the choice survives load, save, load', () => {
  for (const [text, music] of [['{}', true], ['{"music":true}', true], ['{"music":false}', false], ['{"music":0}', true], ['{"music":"false"}', true], ['{"music":null}', true]]) {
    assert.equal(storeWith({[CONFIG]: text}).store.loadConfig().music, music, text);
  }
  const file = {firmware: '10.01', hidden: ['PPSA21704'], music: true, sourceDefaults: ['blackbox', 'overdrive']};
  const {fs, store} = storeWith({[CONFIG]: JSON.stringify(file)});
  // What the music switch does: the loaded config with `music` turned, saved.
  assert.equal(store.saveConfig({...store.loadConfig(), music: false}), true);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), {...file, music: false}, 'firmware, hidden and sourceDefaults untouched');
  assert.deepEqual(store.loadConfig(), {...file, music: false});
  assert.equal(store.saveConfig(store.loadConfig()), true);
  assert.equal(store.loadConfig().music, false, 'still off after another save');
  assert.equal(store.saveConfig({...store.loadConfig(), music: true}), true);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), file);
  // A caller that does not know the setting leaves the music on.
  assert.equal(storeWith({}).store.saveConfig({firmware: null, hidden: []}), true);
});

test('saveConfig writes only valid fields', () => {
  const {fs, store} = storeWith({});
  assert.equal(store.saveConfig({firmware: 10, hidden: ['PPSA21704', 3], extra: true}), true);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), {firmware: null, hidden: ['PPSA21704'], music: true});
  assert.equal(store.saveConfig(undefined), true);
  assert.deepEqual(store.loadConfig(), {firmware: null, hidden: [], music: true});
});

test('saveConfig without sourceDefaults keeps the list already in the file', () => {
  const {fs, store} = storeWith({[CONFIG]: JSON.stringify({firmware: '9.00', hidden: [], sourceDefaults: ['blackbox', 'overdrive']})});
  // What the UI does: it saves the two fields it knows.
  assert.equal(store.saveConfig({firmware: '10.01', hidden: ['PPSA21704']}), true);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), {firmware: '10.01', hidden: ['PPSA21704'], music: true, sourceDefaults: ['blackbox', 'overdrive']});
  assert.deepEqual(store.loadConfig(), {firmware: '10.01', hidden: ['PPSA21704'], music: true, sourceDefaults: ['blackbox', 'overdrive']});
  assert.equal(store.saveConfig(undefined), true);
  assert.deepEqual(store.loadConfig(), {firmware: null, hidden: [], music: true, sourceDefaults: ['blackbox', 'overdrive']});
  assert.equal(store.saveConfig({firmware: null, hidden: [], sourceDefaults: 'none'}), true);
  assert.deepEqual(store.loadConfig().sourceDefaults, ['blackbox', 'overdrive']);
});

test('saveConfig with sourceDefaults only ever adds to the list in the file', () => {
  const {store} = storeWith({[CONFIG]: JSON.stringify({firmware: null, hidden: [], sourceDefaults: ['blackbox', 'overdrive']})});
  // A config loaded before the list grew, saved after: the newer ids stay.
  assert.equal(store.saveConfig({firmware: null, hidden: [], sourceDefaults: ['blackbox']}), true);
  assert.deepEqual(store.loadConfig().sourceDefaults, ['blackbox', 'overdrive']);
  assert.equal(store.saveConfig({firmware: null, hidden: [], sourceDefaults: ['dlpsgame', 'blackbox', 7]}), true);
  assert.deepEqual(store.loadConfig().sourceDefaults, ['blackbox', 'overdrive', 'dlpsgame']);
  assert.equal(store.saveConfig({firmware: null, hidden: [], sourceDefaults: []}), true);
  assert.deepEqual(store.loadConfig().sourceDefaults, ['blackbox', 'overdrive', 'dlpsgame']);

  const fresh = storeWith({});
  assert.equal(fresh.store.saveConfig({firmware: null, hidden: [], sourceDefaults: ['blackbox']}), true);
  assert.deepEqual(fresh.store.loadConfig(), {firmware: null, hidden: [], music: true, sourceDefaults: ['blackbox']});
});

// ---------- New default sources reach an existing sources.json once ----------

// sources.json as an older build wrote it (five defaults), then edited by the owner.
const oldFile = () => [
  {id: 'official-prospero', type: 'prospero-history', enabled: true, url: 'https://prosperopatches.com', intervalMinutes: 60},
  {id: 'official-sony', type: 'sony-version-xml', enabled: false, url: '', intervalMinutes: 60},
  {id: 'blackbox', type: 'blackbox-v2', enabled: false, url: 'https://mirror.example.invalid/catalogue-v2.json', intervalMinutes: 720},
  {id: 'overdrive', type: 'overdrive-release', enabled: true, url: 'https://raw.githubusercontent.com/MyLuxy/overdrive/HEAD/app/data/releases/{titleId}.json', intervalMinutes: 60},
  {id: 'dlpsgame', type: 'wordpress-search', enabled: true, url: 'https://dlpsgame.com/wp-json/wp/v2/posts?search={titleId}&per_page=5&_fields=id,title,modified,content', intervalMinutes: 60},
];
const byId = id => defaultSources().find(entry => entry.id === id);
// What the app uses of such a list: official-sony stays in the file, but this build has no adapter for it.
const used = entries => entries.filter(entry => entry.id !== 'official-sony');

test('migration: a file of an older build gets the defaults it never had, appended once', () => {
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(oldFile()), [CONFIG]: '{"firmware":"10.01","hidden":["PPSA21704"]}'});
  const merged = [...oldFile(), byId('official-orbis'), byId('padrino'), byId('superpsx'), byId('notes-updatecrazy'), byId('notes-mp1st')];

  assert.deepEqual(store.loadSources(), used(merged));
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), merged, 'the owner\'s entries are kept as they were, the new ones follow');
  assert.match(fs.readFile(SOURCES), /^\[\n  \{\n    "id"/, 'written pretty for hand editing');
  assert.equal(fs.exists(`${SOURCES}.tmp`), false);
  assert.equal(fs.exists(`${SOURCES}.bad`), false);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), {firmware: '10.01', hidden: ['PPSA21704'], music: true, sourceDefaults: DEFAULT_IDS});
  assert.deepEqual(writes(fs).map(call => [call.path, call.sync]), [[`${SOURCES}.tmp`, true], [`${CONFIG}.tmp`, true]]);

  // Every later start: nothing to add, nothing written.
  assert.deepEqual(createStore(fs).loadSources(), used(merged));
  assert.deepEqual(store.loadSources(), used(merged));
  assert.equal(writes(fs).length, 2);
});

test('migration: a default the owner deleted after it was offered never comes back', () => {
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(oldFile())});
  store.loadSources();
  const trimmed = JSON.parse(fs.readFile(SOURCES)).filter(entry => entry.id !== 'notes-updatecrazy' && entry.id !== 'blackbox');
  fs.writeFile(SOURCES, JSON.stringify(trimmed));
  const before = writes(fs).length;

  assert.deepEqual(createStore(fs).loadSources().map(entry => entry.id), ['official-prospero', 'overdrive', 'dlpsgame', 'official-orbis', 'padrino', 'superpsx', 'notes-mp1st']);
  assert.equal(fs.readFile(SOURCES), JSON.stringify(trimmed));
  assert.equal(writes(fs).length, before);
  // Also after the UI saved its config in between.
  assert.equal(store.saveConfig({firmware: '10.01', hidden: []}), true);
  assert.deepEqual(createStore(fs).loadSources().map(entry => entry.id), ['official-prospero', 'overdrive', 'dlpsgame', 'official-orbis', 'padrino', 'superpsx', 'notes-mp1st']);
});

test('migration: with a list in the config, only defaults in neither the file nor the list are added', () => {
  // Offered before: everything but the patch-notes sites. The owner removed overdrive and kept the rest.
  const notesSites = ['notes-updatecrazy', 'notes-mp1st'];
  const offered = DEFAULT_IDS.filter(id => !notesSites.includes(id));
  const file = defaultSources().filter(entry => !notesSites.includes(entry.id) && entry.id !== 'overdrive');
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(file), [CONFIG]: JSON.stringify({firmware: null, hidden: [], sourceDefaults: offered})});
  const merged = [...file, byId('notes-updatecrazy'), byId('notes-mp1st')];

  assert.deepEqual(store.loadSources(), merged);
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), merged);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)).sourceDefaults, DEFAULT_IDS);
  assert.deepEqual(createStore(fs).loadSources(), merged);
  assert.equal(writes(fs).length, 2);
});

test('migration: a list that knows ids of defaults that no longer exist keeps them', () => {
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(oldFile()), [CONFIG]: JSON.stringify({sourceDefaults: ['retired-source', 'blackbox']})});
  store.loadSources();
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)).sourceDefaults, ['retired-source', 'blackbox', ...DEFAULT_IDS.filter(id => id !== 'blackbox')]);
});

test('migration: the file is appended to, not cleaned; an entry of the owner with a default id is not doubled', () => {
  const file = [
    source({id: 'mine', comment: 'kept by hand'}),
    source({id: 'broken', type: 'torrent-index'}),
    'note to self',
    {id: 'notes-updatecrazy', type: 'updatecrazy-notes', enabled: false, url: 'https://notes.example.invalid/?s={query}', intervalMinutes: 30, comment: 'off'},
    ...DEFAULT_IDS.filter(id => id !== 'notes-updatecrazy' && id !== 'official-orbis').map(byId),
  ];
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(file)});

  const loaded = store.loadSources();
  assert.deepEqual(loaded.map(entry => entry.id), ['mine', 'notes-updatecrazy', 'official-prospero', 'blackbox', 'overdrive', 'padrino', 'dlpsgame', 'superpsx', 'notes-mp1st', 'official-orbis']);
  assert.deepEqual(loaded[1], {id: 'notes-updatecrazy', type: 'updatecrazy-notes', enabled: false, url: 'https://notes.example.invalid/?s={query}', intervalMinutes: 30});
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), [...file, byId('official-orbis')]);
});

test('migration: an install that predates the listing crawl gets it once, switched on; deleted, it stays away', () => {
  const before = defaultSources().filter(entry => entry.id !== 'superpsx').map(entry => (entry.id === 'blackbox' ? {...entry, enabled: false} : entry));
  const offered = DEFAULT_IDS.filter(id => id !== 'superpsx');
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(before), [CONFIG]: JSON.stringify({firmware: '10.01', hidden: [], sourceDefaults: offered})});
  const crawl = {id: 'superpsx', type: 'listing-crawl', enabled: true, url: 'https://www.superpsx.com', intervalMinutes: 1440};

  assert.deepEqual(store.loadSources(), [...before, crawl]);
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), [...before, crawl], 'appended after the owner\'s entries, which stay as they were');
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)).sourceDefaults, [...offered, 'superpsx']);
  assert.equal(writes(fs).length, 2);
  // every later start: nothing more
  assert.deepEqual(createStore(fs).loadSources(), [...before, crawl]);
  assert.equal(writes(fs).length, 2);

  // the owner switches it off: that is kept, and nothing is added again
  assert.equal(store.saveSources([...before, {...crawl, enabled: false}]), true);
  assert.equal(createStore(fs).loadSources().find(entry => entry.id === 'superpsx').enabled, false);
  // the owner deletes it: it never comes back
  fs.writeFile(SOURCES, JSON.stringify(before));
  assert.deepEqual(createStore(fs).loadSources(), before);
  assert.deepEqual(createStore(fs).loadSources(), before);
});

test('migration: an install that predates the second patch-notes site gets it once, switched on; deleted, it stays away', () => {
  // Everything up to the first notes site was offered; the owner switched that one off.
  const before = defaultSources().filter(entry => entry.id !== 'notes-mp1st').map(entry => (entry.id === 'notes-updatecrazy' ? {...entry, enabled: false} : entry));
  const offered = DEFAULT_IDS.filter(id => id !== 'notes-mp1st');
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(before), [CONFIG]: JSON.stringify({firmware: '10.01', hidden: [], sourceDefaults: offered})});
  const mp1st = {id: 'notes-mp1st', type: 'mp1st-notes', enabled: true, url: 'https://mp1st.com/wp-json/wp/v2/posts?search={query}&categories=52&orderby=relevance&per_page=20&_fields=date,title,excerpt', intervalMinutes: 1440};

  assert.deepEqual(store.loadSources(), [...before, mp1st]);
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), [...before, mp1st], 'appended after the owner\'s entries, which stay as they were');
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)).sourceDefaults, DEFAULT_IDS);
  assert.equal(writes(fs).length, 2);
  // every later start: nothing more
  assert.deepEqual(createStore(fs).loadSources(), [...before, mp1st]);
  assert.equal(writes(fs).length, 2);

  // the owner switches it off: that is kept, and nothing is added again
  assert.equal(store.saveSources([...before, {...mp1st, enabled: false}]), true);
  assert.equal(createStore(fs).loadSources().find(entry => entry.id === 'notes-mp1st').enabled, false);
  // the owner deletes it: it never comes back
  fs.writeFile(SOURCES, JSON.stringify(before));
  assert.deepEqual(createStore(fs).loadSources(), before);
  assert.deepEqual(createStore(fs).loadSources(), before);
});

test('migration: an empty or wholly custom list without a record gets every default once', () => {
  const empty = storeWith({[SOURCES]: '[]'});
  assert.deepEqual(empty.store.loadSources(), defaultSources());
  empty.fs.writeFile(SOURCES, '[]');
  assert.deepEqual(createStore(empty.fs).loadSources(), [], 'emptied again by the owner: it stays empty');

  const custom = storeWith({[SOURCES]: JSON.stringify([source({id: 'mine'})])});
  assert.deepEqual(custom.store.loadSources(), [source({id: 'mine'}), ...defaultSources()]);
});

test('migration: a sourceDefaults that is not a list counts as no record', () => {
  for (const odd of ['"all"', '{"0":"blackbox"}', 'null', '7']) {
    const {fs, store} = storeWith({[SOURCES]: JSON.stringify(oldFile()), [CONFIG]: `{"firmware":"10.01","sourceDefaults":${odd}}`});
    assert.deepEqual(store.loadSources().map(entry => entry.id), [...used(oldFile()).map(entry => entry.id), 'official-orbis', 'padrino', 'superpsx', 'notes-updatecrazy', 'notes-mp1st'], odd);
    assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), {firmware: '10.01', hidden: [], music: true, sourceDefaults: DEFAULT_IDS}, odd);
  }
});

test('migration: when sources.json cannot be saved the merged list is still returned, and the next start tries again', () => {
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(oldFile())});
  const merged = [...oldFile(), byId('official-orbis'), byId('padrino'), byId('superpsx'), byId('notes-updatecrazy'), byId('notes-mp1st')];
  for (const [op, path] of [['writeFile', `${SOURCES}.tmp`], ['rename', SOURCES], ['mkdir', DIR]]) {
    fs.failOn(op, path, 'No space left on device');
    let loaded;
    assert.doesNotThrow(() => { loaded = store.loadSources(); });
    assert.deepEqual(loaded, used(merged), op);
    assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), oldFile(), 'the file is as it was');
    assert.equal(fs.exists(CONFIG), false, 'nothing is noted as offered while the file does not have it');
    fs.clearFailures();
  }
  assert.deepEqual(store.loadSources(), used(merged));
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), merged);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)).sourceDefaults, DEFAULT_IDS);
});

test('migration: when config.json cannot be saved the sources are saved, and nothing is doubled later', () => {
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(oldFile()), [CONFIG]: '{"firmware":"10.01"}'});
  const merged = [...oldFile(), byId('official-orbis'), byId('padrino'), byId('superpsx'), byId('notes-updatecrazy'), byId('notes-mp1st')];
  fs.failOn('writeFile', `${CONFIG}.tmp`, 'No space left on device');
  assert.deepEqual(store.loadSources(), used(merged));
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), merged);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), {firmware: '10.01'});
  fs.clearFailures();
  assert.deepEqual(store.loadSources(), used(merged));
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), merged);
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), {firmware: '10.01', hidden: [], music: true, sourceDefaults: DEFAULT_IDS});
});

test('migration: a config that cannot be read means nothing is added this time', () => {
  for (const op of ['exists', 'readFile']) {
    const {fs, store} = storeWith({[SOURCES]: JSON.stringify(oldFile()), [CONFIG]: JSON.stringify({sourceDefaults: DEFAULT_IDS})});
    fs.failOn(op, CONFIG);
    assert.deepEqual(store.loadSources(), used(oldFile()), op);
    assert.equal(writes(fs).length, 0, op);
    fs.clearFailures();
    assert.deepEqual(store.loadSources(), used(oldFile()), 'the record says all were offered');
  }
});

test('migration: a corrupt config counts as no record and is kept as .bad', () => {
  const {fs, store} = storeWith({[SOURCES]: JSON.stringify(oldFile()), [CONFIG]: '{"firmware":"10.'});
  assert.deepEqual(store.loadSources().map(entry => entry.id), [...used(oldFile()).map(entry => entry.id), 'official-orbis', 'padrino', 'superpsx', 'notes-updatecrazy', 'notes-mp1st']);
  assert.equal(fs.readFile(`${CONFIG}.bad`), '{"firmware":"10.');
  assert.deepEqual(JSON.parse(fs.readFile(CONFIG)), {firmware: null, hidden: [], music: true, sourceDefaults: DEFAULT_IDS});
});

test('fresh or replaced sources.json: every default is written and noted as offered', () => {
  const kept = storeWith({[CONFIG]: '{"firmware":"10.01","hidden":["PPSA21704"]}'});
  assert.deepEqual(kept.store.loadSources(), defaultSources());
  assert.deepEqual(JSON.parse(kept.fs.readFile(CONFIG)), {firmware: '10.01', hidden: ['PPSA21704'], music: true, sourceDefaults: DEFAULT_IDS});

  const corrupt = storeWith({[SOURCES]: 'nope', [CONFIG]: JSON.stringify({sourceDefaults: ['blackbox']})});
  assert.deepEqual(corrupt.store.loadSources(), defaultSources());
  assert.deepEqual(JSON.parse(corrupt.fs.readFile(SOURCES)), defaultSources());
  assert.deepEqual(JSON.parse(corrupt.fs.readFile(CONFIG)).sourceDefaults, ['blackbox', ...DEFAULT_IDS.filter(id => id !== 'blackbox')]);
});

test('pruneState drops titles that are not installed from titles and every catalog', () => {
  const state = sampleState();
  const pruned = pruneState(state, ['PPSA21704', 'CUSA90002']);

  assert.deepEqual(pruned, {
    schema: 1,
    sources: sampleState().sources,
    catalogs: {
      blackbox: {PPSA21704: sampleState().catalogs.blackbox.PPSA21704},
      fpkgi: {CUSA90002: []},
    },
    titles: {PPSA21704: sampleState().titles.PPSA21704},
  });
  assert.deepEqual(state, sampleState(), 'the input is not changed');
});

test('pruneState with nothing installed keeps sources and empties the rest', () => {
  assert.deepEqual(pruneState(sampleState(), []), {
    schema: 1,
    sources: sampleState().sources,
    catalogs: {blackbox: {}, fpkgi: {}},
    titles: {},
  });
  assert.deepEqual(pruneState(emptyState(), ['PPSA21704']), emptyState());
});

test('pruneState tolerates a state with missing or odd parts', () => {
  assert.deepEqual(pruneState({schema: 1, catalogs: {blackbox: null, fpkgi: {PPSA21704: []}}}, ['PPSA21704']), {
    schema: 1,
    sources: {},
    catalogs: {blackbox: {}, fpkgi: {PPSA21704: []}},
    titles: {},
  });
  assert.deepEqual(pruneState(null, ['PPSA21704']), emptyState());
  assert.deepEqual(pruneState(sampleState(), undefined).titles, {});
});

test('saveState returns false instead of throwing when the write fails', () => {
  const {fs, store} = storeWith({});
  assert.equal(store.saveState(sampleState()), true);

  fs.failOn('writeFile', `${STATE}.tmp`, 'No space left on device');
  let result;
  assert.doesNotThrow(() => {
    result = store.saveState(emptyState());
  });
  assert.equal(result, false);
  assert.deepEqual(store.loadState(), sampleState(), 'the previous state survives a failed save');
});

test('saves return false when mkdir or rename fails, or the value cannot be serialised', () => {
  const renameFails = storeWith({});
  renameFails.fs.failOn('rename', STATE);
  assert.equal(renameFails.store.saveState(emptyState()), false);

  const mkdirFails = storeWith({});
  mkdirFails.fs.failOn('mkdir', DIR);
  assert.equal(mkdirFails.store.saveState(emptyState()), false);
  assert.equal(mkdirFails.store.saveConfig({firmware: null, hidden: []}), false);
  assert.equal(mkdirFails.store.writeDebug('x', {}), false);

  const cacheFails = storeWith({});
  cacheFails.fs.failOn('mkdir', `${DIR}/cache`);
  assert.equal(cacheFails.store.saveState(emptyState()), false);
  assert.equal(cacheFails.store.saveConfig({firmware: null, hidden: []}), true, 'config does not need the cache folder');

  const nothing = storeWith({});
  assert.equal(nothing.store.saveState(undefined), false);
  assert.equal(nothing.store.writeDebug('x', undefined), false);
  assert.equal(writes(nothing.fs).length, 0);

  const circular = emptyState();
  circular.titles.self = circular;
  const {fs, store} = storeWith({});
  assert.equal(store.saveState(circular), false);
  assert.equal(writes(fs).length, 0);
});

test('writeDebug writes debug-<name>.json under dir and never throws', () => {
  const {fs, store} = storeWith({});
  assert.equal(store.writeDebug('scan', {titles: 3}), true);
  assert.deepEqual(JSON.parse(fs.readFile(`${DIR}/debug-scan.json`)), {titles: 3});

  fs.failOn('writeFile', `${DIR}/debug-http.json.tmp`);
  assert.equal(store.writeDebug('http', {}), false);
});

test('writeDebug cannot write outside dir', () => {
  const {fs, store} = storeWith({});
  assert.equal(store.writeDebug('../../user/app/x', {}), true);
  assert.equal(store.writeDebug('', {}), true);
  assert.equal(store.writeDebug(undefined, {}), true);
  for (const call of fs.calls) {
    assert.ok(call.path === DIR || call.path.startsWith(`${DIR}/`), call.path);
    assert.equal(call.path.includes('..'), false, call.path);
    if (call.to) assert.ok(call.to.startsWith(`${DIR}/debug-`), call.to);
  }
});

test('saveSources changes only `enabled` in the file and keeps every entry as the owner wrote it', () => {
  const file = [
    {...source({enabled: true}), comment: 'mine'},
    {id: 'future', type: 'not-known-yet', enabled: true, url: 'x', intervalMinutes: 60},
    source({id: 'overdrive', type: 'overdrive-release', enabled: true, intervalMinutes: 1}),
    'not an entry',
  ];
  const {fs, store} = storeWithSources(JSON.stringify(file));
  const loaded = store.loadSources();
  const toggled = loaded.map(entry => (entry.id === 'blackbox' ? {...entry, enabled: false} : entry));
  assert.equal(store.saveSources(toggled), true);
  const saved = JSON.parse(fs.readFile(SOURCES));
  assert.deepEqual(saved, [{...file[0], enabled: false}, file[1], file[2], file[3]], 'url, interval and unknown entries untouched');
  assert.equal(fs.readFile(SOURCES).endsWith('\n'), true, 'pretty-printed like the file the app creates');
  assert.deepEqual(store.loadSources().map(entry => [entry.id, entry.enabled]), [['blackbox', false], ['overdrive', true]]);
  assert.equal(store.saveSources(loaded), true);
  assert.deepEqual(JSON.parse(fs.readFile(SOURCES)), file, 'and back on');
});

test('saveSources writes the list when there is no file, and nothing over a file it cannot read', () => {
  const fresh = storeWith({[CONFIG]: OFFERED});
  const list = defaultSources().map(entry => (entry.id === 'overdrive' ? {...entry, enabled: false} : entry));
  assert.equal(fresh.store.saveSources(list), true);
  assert.deepEqual(JSON.parse(fresh.fs.readFile(SOURCES)), list);

  for (const op of ['exists', 'readFile']) {
    const {fs, store} = storeWithSources(JSON.stringify([source()]));
    fs.failOn(op, SOURCES);
    assert.equal(store.saveSources([source({enabled: false})]), false, op);
    assert.equal(writes(fs).length, 0, op);
  }

  const failing = storeWithSources(JSON.stringify([source()]));
  failing.fs.failOn('rename', SOURCES);
  assert.equal(failing.store.saveSources([source({enabled: false})]), false);
  assert.equal(failing.store.saveSources('nonsense'), false, 'not a list: nothing to save');
});
