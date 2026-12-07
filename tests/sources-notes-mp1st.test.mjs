// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {SourceFormatError} from '../app/src/core/formats.js';
import {defaultSources, emptyState} from '../app/src/core/store.js';
import {createRefresher} from '../app/src/core/refresh.js';
import {computeGame} from '../app/src/core/status.js';
import {adapters} from '../app/src/core/sources/index.js';
import * as module from '../app/src/core/sources/mp1st.js';
import {mp1st, parseMp1stPosts} from '../app/src/core/sources/mp1st.js';

// Invented posts in the shape of the site's answers (date, title and excerpt), for a search of
// "Rally Legends 2" in the category of title updates: posts of this game, of its sequel, of the
// first game of the series and of another game; one in French, one a teaser.
const rally = JSON.parse(readFileSync(new URL('./fixtures/mp1st-rally.json', import.meta.url), 'utf8'));

const NAME = 'Rally Legends 2';
const NOTE_KEYS = ['version', 'date', 'text'];
const PS5_OFFICIAL = ['01.042.000', '01.041.000', '01.040.000', '01.000.000'];
const PS4_OFFICIAL = ['01.11', '01.10', '01.00'];
const ps5Title = {titleId: 'PPSA00001', platform: 'ps5', name: NAME, installedVersion: '01.040.000', versionFileUri: null};
const ps4Title = {titleId: 'CUSA00001', platform: 'ps4', name: NAME, installedVersion: '01.10', versionFileUri: null};
const source = defaultSources().find(entry => entry.type === 'mp1st-notes');

function fakeHttp(reply) {
  const calls = [];
  return {
    calls,
    get(url, opts) {
      calls.push({url, opts});
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve(reply);
    },
  };
}

const ps5 = (official = PS5_OFFICIAL, installed = ps5Title.installedVersion) => ({official, installed, ps4: false});
const ps4 = (official = PS4_OFFICIAL, installed = ps4Title.installedVersion) => ({official, installed, ps4: true});
const one = (title, excerpt) => [{date: '2026-11-01T10:00:00', title: {rendered: title}, excerpt: {rendered: '<p>' + excerpt + '</p>\n', protected: false}}];
const ENGLISH = 'The update is now live for all players, and this fixes the replay camera with the photo mode.';

test('module exports exactly the agreed names', () => {
  assert.deepEqual(Object.keys(module).sort(), ['mp1st', 'parseMp1stPosts']);
});

test('adapter descriptor: notes for PS5 and PS4 titles with a usable name, asked after the official sources, paced like any other', () => {
  assert.deepEqual(Object.keys(mp1st).sort(), ['appliesTo', 'fetchTitle', 'kind', 'mode', 'needsOfficialNewer', 'type']);
  assert.equal(mp1st.type, 'mp1st-notes');
  assert.equal(mp1st.mode, 'title');
  assert.equal(mp1st.kind, 'notes');
  assert.equal(mp1st.needsOfficialNewer, true);
  assert.equal(adapters['mp1st-notes'], mp1st);
  assert.equal(mp1st.appliesTo(ps5Title), true);
  assert.equal(mp1st.appliesTo(ps4Title), true);
  assert.equal(mp1st.appliesTo({...ps5Title, platform: undefined}), false);
  for (const name of ['PPSA21704', '', 'II', null, undefined]) assert.equal(mp1st.appliesTo({...ps4Title, name}), false, String(name));
  // The other notes site stays PS5 only.
  assert.equal(adapters['updatecrazy-notes'].appliesTo(ps4Title), false);
});

test('default source: off, asked once a day, the category of title updates, never for the post link', () => {
  assert.deepEqual(source, {
    id: 'notes-mp1st',
    type: 'mp1st-notes',
    enabled: false,
    url: 'https://mp1st.com/wp-json/wp/v2/posts?search={query}&categories=52&orderby=relevance&per_page=20&_fields=date,title,excerpt',
    intervalMinutes: 1440,
  });
  assert.equal(/link|guid|content|[,=]id\b/.test(source.url), false);
  // After the other notes site: that one is listed first, it wins a tie.
  const ids = defaultSources().map(entry => entry.id);
  assert.equal(ids.indexOf('notes-updatecrazy') < ids.indexOf('notes-mp1st'), true);
});

// ---------- Parser ----------

test('parseMp1stPosts: sample, a PS5 title gets the notes of its official versions only', () => {
  const r = parseMp1stPosts(rally, NAME, ps5());
  assert.deepEqual(r.map(note => [note.version, note.date]), [['01.042.000', '2026-11-20'], ['01.041.000', '2026-11-12']]);
  for (const note of r) assert.deepEqual(Object.keys(note), NOTE_KEYS);
  // The editor's tag before the text is gone, the entity is decoded, the text is cut at the limit.
  assert.equal(r[0].text.startsWith('As expected, Pitlane Works has released Rally Legends 2 update 1.042 today, and this adds night stages'), true, r[0].text);
  assert.equal(r[0].text.length <= 200, true);
  assert.equal(r[1].text, 'Pitlane Works has pushed out a small Rally Legends 2 update for both consoles, and this fixes the save data issue that some players hit after the last patch. The update is now live on PS4 and PS5, and');
  for (const note of r) assert.equal(/summaraize|\[|<|&|:\/\//.test(note.text), false, note.text);
});

test('parseMp1stPosts: sample, a PS4 title gets the PS4 number of a title that has both', () => {
  assert.deepEqual(parseMp1stPosts(rally, NAME, ps4()).map(note => note.version), ['01.11']);
  // The first game of the series: its own post, none of the sequels'.
  assert.deepEqual(parseMp1stPosts(rally, 'Rally Legends', ps4(['01.03', '01.02'], '01.02')).map(note => [note.version, note.date]), [['01.03', '2026-10-20']]);
});

test('parseMp1stPosts: the marketing number before the console number does not count', () => {
  const title = 'Rally Legends 2 Update 1.4.2 Brings Night Stages via Patch 1.042';
  assert.deepEqual(parseMp1stPosts(one(title, ENGLISH), NAME, ps5()).map(note => note.version), ['01.042.000']);
  // Only the marketing number is official: written another way than the console's, it counts
  // only when the dates confirm it.
  assert.deepEqual(parseMp1stPosts(one(title, ENGLISH), NAME, ps5([{version: '01.004.002', date: '2026-10-30'}])).map(note => note.version), ['01.004.002']);
  assert.deepEqual(parseMp1stPosts(one(title, ENGLISH), NAME, ps5(['01.004.002'])), []);
  // Neither is: nothing.
  assert.deepEqual(parseMp1stPosts(one(title, ENGLISH), NAME, ps5(['01.043.000'])), []);
});

test('parseMp1stPosts: PS4 and PS5 numbers in one title', () => {
  const posts = one('Rally Legends 2 Patch 1.30/1.000.031 Adds Random Matches', ENGLISH);
  assert.deepEqual(parseMp1stPosts(posts, NAME, ps5(['01.000.031', '01.000.030'], '01.000.030')).map(note => note.version), ['01.000.031']);
  assert.deepEqual(parseMp1stPosts(posts, NAME, ps4(['01.30', '01.29'], '01.29')).map(note => note.version), ['01.30']);
  // A PS4 version is never read the PS5 short way: '1.31' is not 01.000.031 there.
  const short = one('Rally Legends 2 Update 1.31 Is Out', ENGLISH);
  const confirmed = [{version: '01.000.031', date: '2026-10-30'}];
  assert.deepEqual(parseMp1stPosts(short, NAME, ps5(confirmed)).map(note => note.version), ['01.000.031']);
  assert.deepEqual(parseMp1stPosts(short, NAME, ps4(confirmed)), []);
});

test('parseMp1stPosts: a number tagged for the other platform never counts', () => {
  // dated posts: the short and the other-way forms count only when the dates confirm them
  const dated = (title) => [{...one(title, ENGLISH)[0], date: '2026-11-03T10:00:00'}];
  const ps5New = ps5([{version: '01.000.012', date: '2026-11-01'}, {version: '01.012.000', date: '2026-11-01'}, {version: '01.000.011', date: '2026-10-01'}], '01.000.011');
  const ps4New = ps4([{version: '01.20', date: '2026-11-01'}, {version: '01.19', date: '2026-10-01'}], '01.19');
  const versions = (title, known) => parseMp1stPosts(dated(title), NAME, known).map(note => note.version);
  // PS5 numbers for a PS4 title, PS4 numbers for a PS5 title: nothing, however they are tagged.
  for (const title of ['Rally Legends 2 PS5 Update 1.020 Adds Ray Tracing', 'Rally Legends 2 Update 1.020 (PS5) Adds Ray Tracing',
    'Rally Legends 2 Update 1.020 on PS5 Adds Ray Tracing', 'Rally Legends 2 PS5: 1.020 Adds Ray Tracing', 'Rally Legends 2 PlayStation 5 Patch v1.020 Is Out']) {
    assert.deepEqual(versions(title, ps4New), [], title);
    assert.deepEqual(versions(title.replace('1.020', '1.012'), ps5New), ['01.012.000'], 'its own platform: ' + title);
  }
  for (const title of ['Rally Legends 2 Update 1.12 (PS4) Fixes Saves', 'Rally Legends 2 PS4 Update 1.12 Fixes Saves',
    'Rally Legends 2 Update 1.12 on PlayStation 4 Fixes Saves', 'Rally Legends 2 Version 1.12 (playstation 4) Fixes Saves']) {
    assert.deepEqual(versions(title, ps5New), [], title);
    assert.deepEqual(versions(title.replace('1.12', '1.20'), ps4New), ['01.20'], 'its own platform: ' + title);
  }
  // Both tagged, each its own number.
  const both = 'Rally Legends 2 Update 1.20 (PS4) / 1.012.000 (PS5) Fixes Saves';
  assert.deepEqual(versions(both, ps5New), ['01.012.000']);
  assert.deepEqual(versions(both, ps4New), ['01.20']);
  // Both platforms named, neither attached to one number: as without a tag.
  for (const title of ['Rally Legends 2 Update 1.012 Out Now on PS4 and PS5', 'Rally Legends 2 Update 1.012 on PS4 and PS5',
    'Rally Legends 2 PS4/PS5 Update 1.012 Fixes Saves', 'Rally Legends 2 PS4 and PS5 Update 1.012 Fixes Saves']) {
    assert.deepEqual(versions(title, ps5New), ['01.012.000'], title);
  }
  // A platform word elsewhere tags nothing.
  assert.deepEqual(versions('Rally Legends 2 Update 1.012 Brings PS5 Pro Mode', ps5New), ['01.012.000']);
});

test('parseMp1stPosts and status: a note picked for a version stays with it when another one of that value comes out', () => {
  // "Update 1.02" in October: the newest out is 01.000.002, so that is what the note is about.
  const post = [{date: '2026-10-03T10:00:00', title: {rendered: 'Rally Legends 2 Update 1.02 Fixes Crashes'}, excerpt: {rendered: '<p>' + ENGLISH + '</p>'}}];
  const notes = parseMp1stPosts(post, NAME, ps5([{version: '01.000.002', date: '2026-10-01'}, {version: '01.000.001', date: '2026-09-01'}], '01.000.001'));
  assert.deepEqual(notes.map(note => note.version), ['01.000.002'], 'stored under the official text');
  // Later 01.002.000 is out too; the notes are not checked again yet.
  const sources = defaultSources().map(s => ({...s, enabled: s.id === 'official-prospero' || s.id === 'notes-mp1st'}));
  const patches = ['01.002.000', '01.000.002', '01.000.001'].map(version => ({version, date: null, requiredFirmware: null}));
  const state = {...emptyState(), titles: {PPSA00001: {'official-prospero': {checkedAt: 1, okAt: 1, patches}, 'notes-mp1st': {checkedAt: 1, okAt: 1, notes}}}};
  const shown = installedVersion => computeGame({...ps5Title, installedVersion}, state, sources, adapters, '10.00').lines
    .filter(line => line.kind === 'notes').flatMap(line => line.entries.map(entry => entry.version));
  assert.deepEqual(shown('01.000.001'), ['01.000.002']);
  assert.deepEqual(shown('01.000.002'), [], 'never under 01.002.000');
});

test('parseMp1stPosts: no number of the title is an official version: dropped', () => {
  const r = parseMp1stPosts(rally, NAME, ps5());
  assert.equal(r.some(note => note.version === '01.039.000'), false);
  assert.deepEqual(parseMp1stPosts([rally[2]], NAME, ps5([...PS5_OFFICIAL, '01.039.000'])).map(note => note.version), ['01.039.000'], 'the post is otherwise fine');
  assert.deepEqual(parseMp1stPosts(rally, NAME, ps5([])), []);
  assert.deepEqual(parseMp1stPosts(rally, NAME, undefined), []);
});

test('parseMp1stPosts: a leading bracketed tag is stripped, a bracket later on stays', () => {
  const textOf = excerpt => parseMp1stPosts(one('Rally Legends 2 Update 1.042 Is Out', excerpt), NAME, ps5())[0].text;
  assert.equal(textOf('[summaraize] ' + ENGLISH), ENGLISH);
  assert.equal(textOf('[ai-summary]' + ENGLISH), ENGLISH);
  assert.equal(textOf(ENGLISH + ' [Update: now on PS4 too.]'), ENGLISH + ' [Update: now on PS4 too.]');
  assert.equal(textOf(ENGLISH), ENGLISH);
  // Only the tag: nothing left to show.
  assert.deepEqual(parseMp1stPosts(one('Rally Legends 2 Update 1.042 Is Out for the game and this', '[summaraize]'), NAME, ps5()), []);
});

test('parseMp1stPosts: a teaser, a sequel, another game and a post not in English are dropped', () => {
  const official = ps5([...PS5_OFFICIAL, '01.039.000']);
  const count = post => parseMp1stPosts([post], NAME, official).length;
  assert.equal(count(rally[3]), 0, 'teaser');
  assert.equal(count({...rally[3], excerpt: {rendered: '<p>' + ENGLISH + '</p>'}}), 1, 'the same post with content');
  assert.equal(count(rally[4]), 0, 'the sequel');
  assert.equal(count({...rally[4], title: {rendered: 'Rally Legends 2 Update 1.042 Adds Ranked Mode'}}), 1, 'the same post about this game');
  assert.equal(count(rally[5]), 0, 'French');
  assert.equal(count(rally[6]), 0, 'another game');
  // The first game of the series does not get the sequel's posts.
  assert.deepEqual(parseMp1stPosts(rally, 'Rally Legends', ps5(PS5_OFFICIAL, '01.000.000')), []);
  // Edition and platform words of the installed name do not matter.
  assert.equal(parseMp1stPosts(rally, 'Rally Legends 2 Deluxe Edition PS5', ps5()).length, 2);
});

test('parseMp1stPosts: wrong shapes fail like the other notes site', () => {
  assert.deepEqual(parseMp1stPosts([], NAME, ps5()), []);
  for (const bad of [null, {code: 'rest_no_route'}, '<html>']) assert.throws(() => parseMp1stPosts(bad, NAME, ps5()), SourceFormatError);
  assert.throws(() => parseMp1stPosts([{id: 1}], NAME, ps5()), SourceFormatError);
});

// ---------- Adapter ----------

test('fetchTitle: one GET with the game name and the official versions read against, nothing asked without them', async () => {
  const http = fakeHttp({status: 200, headers: {}, text: JSON.stringify(rally)});
  const r = await mp1st.fetchTitle(source, http, ps4Title, {official: PS4_OFFICIAL});
  assert.deepEqual(r, {notes: parseMp1stPosts(rally, NAME, ps4())});
  assert.deepEqual(r.notes.map(note => note.version), ['01.11']);
  assert.equal(http.calls.length, 1);
  assert.equal(http.calls[0].url, 'https://mp1st.com/wp-json/wp/v2/posts?search=Rally%20Legends%202&categories=52&orderby=relevance&per_page=20&_fields=date,title,excerpt');
  assert.deepEqual(http.calls[0].opts, {headers: {}, maxBytes: 1048576, timeoutMs: 25000});

  for (const hint of [undefined, null, {}, {official: []}, {official: ['Latest', 7]}, {official: '01.11'}]) {
    assert.deepEqual(await mp1st.fetchTitle(source, http, ps4Title, hint), {notes: []}, JSON.stringify(hint));
  }
  assert.deepEqual(await mp1st.fetchTitle(source, http, {...ps4Title, name: 'CUSA00001'}, {official: PS4_OFFICIAL}), {notes: []});
  assert.equal(http.calls.length, 1);
});

test('fetchTitle: other statuses and other answers fail the source', async () => {
  await assert.rejects(mp1st.fetchTitle(source, fakeHttp({status: 403, headers: {}, text: ''}), ps5Title, {official: PS5_OFFICIAL}), {message: 'status 403'});
  await assert.rejects(mp1st.fetchTitle(source, fakeHttp({status: 200, headers: {}, text: '<html>'}), ps5Title, {official: PS5_OFFICIAL}), {message: 'answer is not JSON'});
});

// ---------- With the refresh and the status ----------

const T0 = 1700000000000;
// The official days of the patches the posts are about; the other patches have none.
const OFFICIAL_DAYS = {'01.042.000': '2026-11-19', '01.041.000': '2026-11-11', '01.11': '2026-11-12', '01.03': '2026-10-19'};
const patch = version => ({version, requiredFirmware: null, isLatest: false, date: OFFICIAL_DAYS[version] || null});

// The official sources were checked just now (nothing is due there); both notes sites are asked.
function run({mp1stOn = true} = {}) {
  const titles = [
    ps5Title,
    ps4Title,
    {titleId: 'CUSA00002', platform: 'ps4', name: 'Rally Legends', installedVersion: '01.02', versionFileUri: null},
    {titleId: 'PPSA00002', platform: 'ps5', name: 'Harbor Tycoon', installedVersion: '01.042.000', versionFileUri: null}, // up to date
  ];
  const wanted = ['official-prospero', 'official-orbis', 'notes-updatecrazy', 'notes-mp1st'];
  const sources = defaultSources().filter(entry => wanted.includes(entry.id)).map(entry => (entry.id === 'notes-mp1st' ? {...entry, enabled: mp1stOn} : entry));
  const official = (id, versions) => ({[id]: {checkedAt: T0, okAt: T0, patches: versions.map(patch)}});
  let state = {
    ...emptyState(),
    titles: {
      PPSA00001: official('official-prospero', PS5_OFFICIAL),
      CUSA00001: official('official-orbis', PS4_OFFICIAL),
      CUSA00002: official('official-orbis', ['01.03', '01.02']),
      PPSA00002: official('official-prospero', ['01.042.000']),
    },
  };
  const calls = [];
  const http = {
    resetRun() {},
    get(url) {
      calls.push(url);
      const text = url.startsWith('https://mp1st.com/') ? JSON.stringify(rally) : '[]';
      return Promise.resolve({status: 200, headers: {}, text});
    },
  };
  const refresher = createRefresher({
    http, adapters, store: {saveState: () => true}, now: () => T0,
    getTitles: () => titles, getSources: () => sources, getState: () => state, setState: next => { state = next; },
  });
  return refresher.start().then(result => ({result, calls, state: () => state, titles, sources}));
}

test('refresh: one request per game with a newer official version per notes site; a PS4 game gets notes from this site only', async () => {
  const {result, calls, state, titles, sources} = await run();
  assert.deepEqual(result.failedSources, []);
  const asked = host => calls.filter(url => url.startsWith(host)).map(url => /search=([^&]*)/.exec(url)[1]);
  // Rally Legends 2 on PS5 and on PS4, Rally Legends on PS4; Harbor Tycoon is up to date.
  assert.deepEqual(asked('https://mp1st.com/').sort(), ['Rally%20Legends', 'Rally%20Legends%202', 'Rally%20Legends%202']);
  assert.deepEqual(asked('https://updatecrazy.com/'), ['Rally%20Legends%202']);
  assert.equal(calls.length, 4);

  const notesOf = (titleId, sourceId) => (state().titles[titleId][sourceId] || {notes: null}).notes;
  assert.deepEqual(notesOf('PPSA00001', 'notes-mp1st').map(note => note.version), ['01.042.000', '01.041.000']);
  assert.deepEqual(notesOf('CUSA00001', 'notes-mp1st').map(note => note.version), ['01.11']);
  assert.deepEqual(notesOf('CUSA00002', 'notes-mp1st').map(note => note.version), ['01.03']);
  assert.equal(notesOf('CUSA00001', 'notes-updatecrazy'), null);
  assert.equal(notesOf('PPSA00002', 'notes-mp1st'), null);
  for (const note of notesOf('PPSA00001', 'notes-mp1st')) assert.deepEqual(Object.keys(note), NOTE_KEYS);

  // The status shows the PS4 note under the official patch, from this site.
  const view = computeGame(titles[1], state(), sources, adapters, '12.00');
  const notesLines = view.lines.filter(line => line.kind === 'notes');
  assert.deepEqual(notesLines.map(line => [line.sourceId, line.state, line.entries.map(entry => entry.version)]), [['notes-mp1st', 'ok', ['01.11']]]);
  // The PS5 game: the newer official patches 1.041 and 1.042, each with one note.
  const ps5View = computeGame(titles[0], state(), sources, adapters, '12.00');
  assert.deepEqual(ps5View.lines.filter(line => line.kind === 'notes').map(line => [line.sourceId, line.state, line.entries.map(entry => entry.version)]),
    [['notes-updatecrazy', 'no-data', []], ['notes-mp1st', 'ok', ['01.042.000', '01.041.000']]]);
});

test('refresh: the site switched off is never asked', async () => {
  const {calls, state} = await run({mp1stOn: false});
  assert.equal(calls.filter(url => url.startsWith('https://mp1st.com/')).length, 0);
  assert.deepEqual(calls.filter(url => url.startsWith('https://updatecrazy.com/')).length, 1);
  assert.equal(state().titles.PPSA00001['notes-mp1st'], undefined);
});
