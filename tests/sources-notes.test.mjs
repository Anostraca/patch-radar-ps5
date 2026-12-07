// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {SourceFormatError} from '../app/src/core/formats.js';
import {HttpError} from '../app/src/core/http.js';
import {defaultSources} from '../app/src/core/store.js';
import * as module from '../app/src/core/sources/updatecrazy.js';
import {updatecrazy, parseUpdatecrazyPosts as parsePosts, searchName} from '../app/src/core/sources/updatecrazy.js';
import {dayNumber} from '../app/src/core/sources/notes-common.js';

// Invented posts in the shape of the site's answers (date, title and excerpt; long excerpts cut).
const fixture = name => JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'));
// search=Kingdom Come Deliverance 2: English and French posts of two games.
const kcd2 = fixture('updatecrazy-kcd2.json');
// search=Kingdom Come Deliverance II: the newest update is missing; Polish posts too.
const kcd2Roman = fixture('updatecrazy-kcd2-roman-query.json');
// search=Cyberpunk 2077: English, French and Japanese posts.
const cyberpunk = fixture('updatecrazy-cyberpunk.json');

const KCD2 = 'Kingdom Come: Deliverance II';
const NOTE_KEYS = ['version', 'date', 'text'];

// Official versions as the official sources give them, with their days. A note is kept only for
// one of the title's official versions (short forms such as '1.9' only when the dates confirm
// them); these cover every version the tests below expect, so the tests of the other rules are
// not about the version. The invented "Some Game" has every version out on its posts' default day.
const dated = (date, ...versions) => versions.map(version => ({version, date}));
const OFFICIAL_BY_NAME = {
  [KCD2]: [...dated('2026-06-25', '01.056.000'), ...dated('2026-04-20', '01.055.000'), ...dated('2025-11-11', '01.050.000'), ...dated('2025-05-15', '01.030.000')],
  'Kingdom Come: Deliverance': [...dated('2026-04-21', '01.003.000'), ...dated('2026-04-14', '01.002.000'), ...dated('2026-02-14', '01.001.000')],
  'Cyberpunk 2077': [...dated('2026-10-27', '02.500.200'), ...dated('2026-10-22', '02.500.100', '02.500.000'), ...dated('2026-04-08', '02.310.100')],
};
const SOME_OFFICIAL = dated('2026-05-01',
  ...Array.from({length: 13}, (_, minor) => '01.' + String(minor).padStart(3, '0') + '.000'), // 1.000 to 1.012
  '01.020.000', '01.021.000', '01.022.000', '01.023.000', '01.030.000', '01.040.000', '01.055.000', '01.056.000',
  '01.005.005', '01.002.005', '02.000.000', '02.500.200');
const officialOf = name => OFFICIAL_BY_NAME[name] || SOME_OFFICIAL;
const parseUpdatecrazyPosts = (posts, name, versions = {official: officialOf(name)}) => parsePosts(posts, name, versions);
const hint = {official: OFFICIAL_BY_NAME[KCD2]};

// Fake of the Task 5 client: records calls, answers with one fixed reply.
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

// One English post about "Some Game" as the site writes them.
function post(fields = {}) {
  const version = fields.version === undefined ? '1.020' : fields.version;
  return {
    date: fields.date === undefined ? '2026-05-01T10:00:00' : fields.date,
    title: {rendered: fields.title === undefined ? 'Some Game Update ' + version + ' Patch Notes' : fields.title},
    excerpt: {rendered: fields.excerpt === undefined
      ? '<p>Some Game update ' + version + ' is now available to download on PS5 and PC. According to the official Some Game patch notes, '
        + 'the latest update ' + version + ' adds a photo mode and fixes crashes. [&hellip;]</p>\n'
      : fields.excerpt, protected: false},
  };
}

const source = defaultSources().find(entry => entry.type === 'updatecrazy-notes');
const ps5Title = {titleId: 'PPSA21704', platform: 'ps5', name: KCD2, installedVersion: '01.052.000', versionFileUri: null};

test('module exports exactly the agreed names', () => {
  assert.deepEqual(Object.keys(module).sort(), ['parseUpdatecrazyPosts', 'plainWords', 'searchName', 'updatecrazy']);
});

test('adapter descriptor: notes for PS5 titles with a usable name, asked after the official sources', () => {
  assert.equal(updatecrazy.type, 'updatecrazy-notes');
  assert.equal(updatecrazy.mode, 'title');
  assert.equal(updatecrazy.kind, 'notes');
  assert.equal(updatecrazy.needsOfficialNewer, true);
  assert.equal(typeof updatecrazy.fetchTitle, 'function');
  assert.deepEqual(Object.keys(updatecrazy).sort(), ['appliesTo', 'fetchTitle', 'kind', 'mode', 'needsOfficialNewer', 'type']);
  assert.equal(updatecrazy.appliesTo(ps5Title), true);
  assert.equal(updatecrazy.appliesTo({...ps5Title, platform: 'ps4'}), false);
  assert.equal(updatecrazy.appliesTo({...ps5Title, platform: undefined}), false);
  for (const name of ['PPSA21704', '', '  ', 'II', null, undefined, 7]) {
    assert.equal(updatecrazy.appliesTo({...ps5Title, name}), false, String(name));
  }
});

test('default source: on, asked once a day, never for the post link', () => {
  assert.deepEqual(source, {
    id: 'notes-updatecrazy',
    type: 'updatecrazy-notes',
    enabled: true,
    url: 'https://updatecrazy.com/wp-json/wp/v2/posts?search={query}&per_page=12&orderby=date&_fields=date,title,excerpt',
    intervalMinutes: 1440,
  });
  assert.equal(/link|guid|content/.test(source.url), false);
});

// ---------- searchName ----------

test('searchName: the query text of a game name', () => {
  for (const [name, query] of [
    ['Kingdom Come: Deliverance II', 'Kingdom Come Deliverance 2'],
    ['Cyberpunk 2077', 'Cyberpunk 2077'],
    ['ASTRO BOT', 'ASTRO BOT'],
    ['ELDEN RING™', 'ELDEN RING'],
    ['  Ghost  of\tYōtei® ', 'Ghost of Yotei'],
    ['Pokémon Legends: Z-A', 'Pokemon Legends Z A'],
    ["Marvel's Spider-Man 2", 'Marvel Spider Man 2'],
    ['Assassin’s Creed Shadows', 'Assassin Creed Shadows'],
    ["Don't Starve Together", 'Don t Starve Together'],
    ['FINAL FANTASY XVI', 'FINAL FANTASY 16'],
    ['Diablo IV', 'Diablo 4'],
    ['V Rising', 'V Rising'],
    ['NBA 2K26', 'NBA 2K26'],
    ['Straße & Æther', 'Strasse AEther'],
  ]) {
    assert.equal(searchName(name), query, name);
  }
});

test('searchName drops trademark signs, brackets and edition or platform suffixes', () => {
  for (const [name, query] of [
    ['Grand Theft Auto V (PlayStation®5)', 'Grand Theft Auto V'],
    ['Returnal [PS4 & PS5]', 'Returnal'],
    ['Some Game (Deluxe Edition) (PS5)', 'Some Game'],
    ['The Witcher 3: Wild Hunt – Complete Edition', 'The Witcher 3 Wild Hunt'],
    ['Hogwarts Legacy Digital Deluxe Edition', 'Hogwarts Legacy'],
    ['Resident Evil Village Gold Edition PS5', 'Resident Evil Village'],
    ['Horizon Forbidden West - Game of the Year Edition', 'Horizon Forbidden West'],
    ['Stray for PlayStation 5', 'Stray'],
    ['Hades© PS4', 'Hades'],
  ]) {
    assert.equal(searchName(name), query, name);
  }
});

test('searchName cuts at a word, at 60 characters', () => {
  const long = searchName('The Legend of Heroes: Trails through Daybreak II and the Very Long Subtitle That Goes On');
  assert.equal(long, 'The Legend of Heroes Trails through Daybreak 2 and the Very');
  assert.equal(long.length <= 60, true);
  assert.equal(searchName('A'.repeat(80)), 'A'.repeat(60));
});

test('searchName: a title ID, too few letters or not a name is unusable', () => {
  for (const bad of ['PPSA12345', 'ppsa12345', ' CUSA00001 ', 'PPSA12345 (PS5)', '', '   ', 'II', 'XIII', 'F1 25', '2077', '™®', '日本語',
    '(PS5)', null, undefined, 7, {}, ['Game']]) {
    assert.equal(searchName(bad), null, String(bad));
  }
});

// ---------- Parser: samples ----------

test('parseUpdatecrazyPosts: sample, English posts of this game only, newest version first', () => {
  const r = parseUpdatecrazyPosts(kcd2, KCD2);
  assert.deepEqual(r, [
    {
      version: '01.056.000',
      date: '2026-06-25',
      text: 'The latest KCD2 patch 1.5.6 adds a travelling minstrel with a short side quest, a new controller layout option, '
        + 'fixes a stuck dialogue in a village tavern, ...',
    },
    {
      version: '01.055.000',
      date: '2026-04-20',
      text: 'The latest KCD2 patch 1.5.5 hides a history book in several villages. '
        + 'Players can now read new pages at the crossroads inn, ...',
    },
  ]);
  for (const note of r) assert.deepEqual(Object.keys(note), NOTE_KEYS);
});

test('parseUpdatecrazyPosts: the other game of the series gets its own posts, not the sequel\'s', () => {
  const r = parseUpdatecrazyPosts(kcd2, 'Kingdom Come: Deliverance');
  assert.deepEqual(r.map(note => [note.version, note.date]), [['01.003.000', '2026-04-20'], ['01.002.000', '2026-04-14'], ['01.001.000', '2026-02-14']]);
  assert.equal(r[0].text, 'The latest update brings smoother menus and a few balance changes for the archery. In addition, KCD update 1.003 also '
    + 'includes crash fixes. KCD update 1.003.000 patch notes - April 21, 2026 Console Ch');
  assert.equal(r[0].text.length >= 195 && r[0].text.length <= 200, true, 'cut at the limit');
  assert.equal(r[2].text.startsWith('The latest adds a 60 FPS mode, a sharper image with 4K output'), true);
  assert.equal(r[2].text.length <= 200, true);
});

test('parseUpdatecrazyPosts: French, Polish and Japanese posts are dropped', () => {
  assert.deepEqual(parseUpdatecrazyPosts(kcd2Roman, KCD2).map(note => [note.version, note.date]), [['01.055.000', '2026-04-20'], ['01.030.000', '2025-05-15']]);
  // Every sample post that is not English, taken alone, gives nothing; every English one gives a note
  // (the English Cyberpunk posts are teasers without content: see the next test).
  const english = title => /^Kingdom Come Deliverance( 2)? (\(\w+\) )?(Update|Version) /.test(title);
  let seen = 0;
  for (const [posts, names] of [[kcd2, [KCD2, 'Kingdom Come: Deliverance']], [kcd2Roman, [KCD2]], [cyberpunk, ['Cyberpunk 2077']]]) {
    for (const one of posts) {
      const notes = names.reduce((sum, name) => sum + parseUpdatecrazyPosts([one], name).length, 0);
      assert.equal(notes, english(one.title.rendered) ? 1 : 0, one.title.rendered);
      seen += 1;
    }
  }
  assert.equal(seen, 24);
});

test('parseUpdatecrazyPosts: sample whose English excerpts are teasers gives no notes', () => {
  // "Read the official Cyberpunk 2077 patch notes for this update on PS5, PS4, PC and Xbox." for every version.
  assert.deepEqual(parseUpdatecrazyPosts(cyberpunk, 'Cyberpunk 2077'), []);
  const teasers = cyberpunk.filter(one => one.excerpt.rendered.includes('Read the official'));
  assert.equal(teasers.length, 3);
  for (const one of teasers) {
    assert.deepEqual(parseUpdatecrazyPosts([one], 'Cyberpunk 2077'), [], one.title.rendered);
    // The same post with an excerpt that says something is a note: title, game and language are fine.
    const told = {...one, excerpt: {rendered: '<p>The latest update fixes the save data issue and is now live for all players.</p>'}};
    assert.equal(parseUpdatecrazyPosts([told], 'Cyberpunk 2077').length, 1, one.title.rendered);
  }
});

test('parseUpdatecrazyPosts: a short "read the patch notes" sentence is not a note', () => {
  const count = excerpt => parseUpdatecrazyPosts([post({excerpt: '<p>' + excerpt + '</p>'})], 'Some Game').length;
  for (const teaser of [
    'Read the official Some Game update patch notes details for PS4, PC, PS5 and Xbox Series X.',
    'read the full Some Game 1.020 patch notes for PS5 and the PC here.',
    'See the official Some Game patch notes and the details for this update.',
    'Check out the Some Game update 1.020 patch notes for PS5 and for the PC.',
    'Find the complete Some Game Patch Notes for this update and the last one below. [&hellip;]',
  ]) {
    assert.equal(count(teaser), 0, teaser);
  }
  // Content that merely starts with such a word, has no "patch notes", or goes on to say something.
  for (const told of [
    'Read on for the new photo mode and the fixes that are now live.',
    'Check the new difficulty: the update adds it and fixes crashes for all.',
    'See the official Some Game patch notes: the update adds a photo mode, fixes the save data issue on PS5 and is now live for all players in every region.',
    'The official Some Game patch notes are here and the update is now live.',
  ]) {
    assert.equal(count(told), 1, told);
  }
});

test('parseUpdatecrazyPosts: the same text for two or more versions says nothing about either and is dropped', () => {
  const same = '<p>The official update is now live and the details are for all players.</p>';
  const r = parseUpdatecrazyPosts([
    post({version: '1.040', excerpt: same}),
    post({version: '1.030'}),
    post({version: '1.020', excerpt: same}),
    post({version: '1.010', excerpt: '<p>The update is now live and fixes the photo mode for all.</p>'}),
    post({version: '1.000', excerpt: same}),
  ], 'Some Game');
  assert.deepEqual(r.map(note => note.version), ['01.030.000', '01.010.000']);
  // Two posts of one version with one text are one note, not a repeat.
  const twice = parseUpdatecrazyPosts([post({version: '1.040', excerpt: same}), post({version: '1.040.000', date: '2026-04-01T10:00:00', excerpt: same})], 'Some Game');
  assert.deepEqual(twice.map(note => note.version), ['01.040.000']);
  // Repeats are dropped before the six newest are taken.
  const many = ['1.9', '1.8', '1.7', '1.6', '1.5', '1.4', '1.3', '1.2', '1.1'].map((version, i) => post(i < 4 ? {version, excerpt: same} : {version}));
  assert.deepEqual(parseUpdatecrazyPosts(many, 'Some Game').map(note => note.version), ['01.005.000', '01.004.000', '01.003.000', '01.002.000', '01.001.000']);
});

test('parseUpdatecrazyPosts: nothing of the samples but version, date and plain text comes out', () => {
  for (const [posts, name] of [[kcd2, KCD2], [kcd2, 'Kingdom Come: Deliverance'], [kcd2Roman, KCD2], [cyberpunk, 'Cyberpunk 2077']]) {
    for (const note of parseUpdatecrazyPosts(posts, name)) {
      assert.deepEqual(Object.keys(note), NOTE_KEYS);
      assert.match(note.version, /^\d{1,3}(\.\d{1,3}){1,3}$/);
      assert.match(note.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(note.text.length >= 1 && note.text.length <= 200, true);
      assert.equal(/[<>&]|:\/\/|www\.|hellip/.test(note.text), false, note.text);
    }
  }
});

// ---------- Parser: rules ----------

test('parseUpdatecrazyPosts: version from the post title', () => {
  const versionOf = title => {
    const r = parseUpdatecrazyPosts([post({title})], 'Some Game');
    return r.length === 0 ? null : r[0].version;
  };
  // The note is stored under the official version's own text, not the title's.
  for (const [title, version] of [
    ['Some Game Update 1.055 Patch Notes', '01.055.000'],
    ['Some Game (SG) Update 1.056 Patch Notes (v1.5.6)', '01.056.000'],
    ['Some Game Patch 1.05 Details', '01.005.000'],
    ['Some Game Version 1.003 Patch Notes Details', '01.003.000'],
    ['Some Game update v1.07 is out', '01.007.000'],
    ['Some Game v1.055 Patch Notes', '01.055.000'],
    ['Some Game 1.05.5 Patch Notes', '01.005.005'],
    ['Some Game Update 2.500.200 Patch Notes (v2.5 Hotfix 1)', '02.500.200'],
    ['Some Game Update 01.056.000 Patch Notes', '01.056.000'],
    ['Patch Notes: Some Game Update 1.10.', '01.010.000'],
    ['Some Game Update 1.055 &#8211; Patch Notes for PS5 &#038; PS5 Pro', '01.055.000'],
    ['<em>Some Game</em> <a href="https://host.example.invalid/x">Update 1.055</a> Patch Notes', '01.055.000'],
    // Any number in the title counts when it is an official version, a bare two-part one too.
    ['Some Game 1.05 Patch Notes', '01.005.000'],
  ]) {
    assert.equal(versionOf(title), version, title);
  }
  // No version, a year, a firmware hint or too many parts: skipped.
  for (const title of ['Some Game Patch Notes', 'Some Game Update Patch Notes for May 2026', 'Some Game Update 9.xx',
    'Some Game Update 1.2.3.4.5', 'Some Game Update 1234.5', 'Some Game Season 4 Update', '']) {
    assert.equal(versionOf(title), null, title);
  }
});

test('parseUpdatecrazyPosts: the version is the number in the title that is an official version of the game', () => {
  // Posts of 2026-05-01 unless said otherwise; official versions as {version, date} or bare texts (no date).
  const versionOf = (title, official, {date = '2026-05-01T10:00:00', installed = null, ps4 = false} = {}) => {
    const r = parsePosts([post({title, date})], 'Some Game', {official, installed, ps4});
    return r.length === 0 ? null : r[0].version;
  };
  const on = (date, ...versions) => versions.map(version => ({version, date}));
  // The game's own release number first, the console update after it: the console one is official.
  assert.equal(versionOf('Some Game Update 1.5.6 Adds a Card Game via Patch 1.056', on('2026-04-30', '01.056.000', '01.055.000')), '01.056.000');
  assert.equal(versionOf('Some Game Update 1.5.6 Adds a Card Game via Patch 1.056', ['01.056.000']), '01.056.000', 'without dates too');
  assert.equal(versionOf('Some Game Hotfix 2.5.1 Released as Update 2.510.100 (v2.5.1)', ['02.510.100']), '02.510.100');
  // The PS4 and the PS5 number in one title: the one in this console's form, also when the other
  // is equal by value to an official version of this console.
  const both = 'Some Game Update 1.26 (PS4) / 1.018.002 (PS5) Fixes Arrows';
  assert.equal(versionOf(both, on('2026-04-30', '01.018.002', '01.026.000')), '01.018.002');
  assert.equal(versionOf(both, on('2026-04-30', '01.26', '01.25'), {ps4: true}), '01.26');
  assert.equal(versionOf('Some Game Patch 1.30/1.000.031 Adds Avatars', ['01.000.031']), '01.000.031');
  // No number of the title is official: the post is dropped.
  assert.equal(versionOf('Some Game Update 1.5.6 via Patch 1.056', ['01.055.000']), null);
  assert.equal(versionOf('Some Game Update 1.056 Patch Notes', []), null);
  assert.equal(parsePosts([post()], 'Some Game').length, 0, 'no official versions given: nothing can be kept');
  assert.equal(parsePosts([post()], 'Some Game', {official: 'all'}).length, 0);
});

test('parseUpdatecrazyPosts: a number written another way counts only when the dates confirm it', () => {
  const versionOf = (title, official, {date = '2026-05-01T10:00:00', installed = null} = {}) => {
    const r = parsePosts([post({title, date})], 'Some Game', {official, installed});
    return r.length === 0 ? null : r[0].version;
  };
  const on = (date, ...versions) => versions.map(version => ({version, date}));
  // A new post with the PS4 number and the game's own patch number, an old PS5 patch of that value:
  // never under the old patch.
  const elden = 'Some Game Update 1.20 Released for Patch 1.14';
  assert.equal(versionOf(elden, [...on('2026-05-01', '01.015.000'), ...on('2026-02-20', '01.014.000')]), null, 'old patch out of the window');
  assert.equal(versionOf(elden, [...on('2026-05-01', '01.015.000'), ...on('2026-04-01', '01.014.000')]), null, 'in the window, but a newer patch is out');
  assert.equal(versionOf(elden, [...on('2026-04-30', '01.020.000'), ...on('2026-04-01', '01.014.000')]), '01.020.000', 'the new patch has that value: under it');
  assert.equal(versionOf(elden, ['01.014.000', '01.015.000']), null, 'no dates: a two-digit minor is not a PS5 version');
  // The same short form, confirmed: the newest patch out by the post's day, in the window.
  assert.equal(versionOf(elden, on('2026-04-28', '01.014.000', '01.013.000')), '01.014.000');
  // A date missing on either side: the console's form still counts by number alone, a short one does not.
  for (const [official, date] of [[['01.014.000'], undefined], [on('2026-04-28', '01.014.000'), null], [on(null, '01.014.000'), undefined]]) {
    assert.equal(versionOf('Some Game Update 1.014 Patch Notes', official, {date}), '01.014.000', JSON.stringify([official, date]));
    assert.equal(versionOf('Some Game Update 1.14 Patch Notes', official, {date}), null, JSON.stringify([official, date]));
  }
  // The window: from 7 days before the official day to 45 days after.
  const at = (date, officialDate) => versionOf('Some Game Update 1.056 Patch Notes', on(officialDate, '01.056.000'), {date});
  assert.equal(at('2026-05-01T10:00:00', '2026-05-03'), '01.056.000', 'two days before: announced early');
  assert.equal(at('2026-05-01T10:00:00', '2026-05-08'), '01.056.000');
  assert.equal(at('2026-05-01T10:00:00', '2026-05-09'), null, 'eight days before');
  assert.equal(at('2026-06-15T10:00:00', '2026-05-01'), '01.056.000', '45 days after');
  assert.equal(at('2026-06-30T10:00:00', '2026-05-01'), null, '60 days after');
  assert.equal(at('2027-01-03T10:00:00', '2026-12-30'), '01.056.000', 'over the turn of the year');
  assert.equal(at('2026-12-25T10:00:00', '2027-01-03'), null, 'nine days before, over the turn of the year');
  assert.equal(at('2028-04-14T10:00:00', '2028-02-29'), '01.056.000', 'a leap day, 45 days before');
  assert.equal(at('2028-04-15T10:00:00', '2028-02-29'), null, 'a leap day, 46 days before');
  // Two official numbers in the window: the closest official day, then the higher version.
  const two = 'Some Game Update 1.040 and 1.041 Patch Notes';
  assert.equal(versionOf(two, [...on('2026-04-01', '01.040.000'), ...on('2026-04-28', '01.041.000')]), '01.041.000');
  assert.equal(versionOf(two, [...on('2026-04-29', '01.040.000'), ...on('2026-04-02', '01.041.000')]), '01.040.000');
  assert.equal(versionOf(two, on('2026-04-28', '01.040.000', '01.041.000')), '01.041.000');
  assert.equal(versionOf(two, ['01.040.000', '01.041.000']), '01.041.000');
  // A short 'A.B' read as A.000.B (as the status reads a store's): only confirmed, and not when A.B.000 is installed or official.
  assert.equal(versionOf('Some Game Update 1.31 Patch Notes', on('2026-04-29', '01.000.031')), '01.000.031');
  assert.equal(versionOf('Some Game Update 1.31 Patch Notes', ['01.000.031']), null);
  assert.equal(versionOf('Some Game Update 1.31 Patch Notes', on('2026-04-29', '01.000.031'), {installed: '01.031.000'}), null);
  assert.equal(versionOf('Some Game Update 1.31 via Patch 1.000.031', on('2026-04-29', '01.000.031', '01.031.000')), '01.000.031', 'the console form first');
});

test('dayNumber: days since 1970-01-01, over month, year and leap-day boundaries', () => {
  assert.equal(dayNumber('1970-01-01'), null, 'before 2000: not a date the cleaner accepts');
  assert.equal(dayNumber('2000-01-01'), 10957);
  assert.equal(dayNumber('2026-05-01T10:00:00'), dayNumber('2026-05-01'));
  assert.equal(dayNumber('2027-01-01') - dayNumber('2026-12-31'), 1);
  assert.equal(dayNumber('2027-01-01') - dayNumber('2026-01-01'), 365);
  assert.equal(dayNumber('2029-01-01') - dayNumber('2028-01-01'), 366);
  assert.equal(dayNumber('2028-03-01') - dayNumber('2028-02-28'), 2);
  assert.equal(dayNumber('2027-03-01') - dayNumber('2027-02-28'), 1);
  assert.equal(dayNumber('2000-03-01') - dayNumber('2000-02-28'), 2);
  for (const bad of ['2027-02-29', '2026-13-01', 'May 1, 2026', '', null, undefined, 7]) assert.equal(dayNumber(bad), null, String(bad));
});

test('parseUpdatecrazyPosts: the post must be about this game', () => {
  const count = (title, name) => parseUpdatecrazyPosts([post({title})], name).length;
  assert.equal(count('Some Game Update 1.020 Patch Notes', 'Some Game'), 1);
  assert.equal(count('SOME GAME (SG) update 1.020 patch notes', 'Some Game™'), 1);
  assert.equal(count('Update 1.020 for Some Great Game is out', 'Some Game'), 1);
  // Every word of three or more letters must be in the title, as a whole word.
  assert.equal(count('Some Update 1.020 Patch Notes', 'Some Game'), 0);
  assert.equal(count('Somewhat Gamey Update 1.020 Patch Notes', 'Some Game'), 0);
  assert.equal(count('Other Title Update 1.020 Patch Notes', 'Some Game'), 0);
  // Short words are not required; accents and apostrophes do not matter.
  assert.equal(count('Ghost of Yotei Update 1.020 Patch Notes', 'Ghost of Yōtei'), 1);
  assert.equal(count('Ghost Yotei Update 1.020 Patch Notes', 'Ghost of Yōtei'), 1);
  assert.equal(count('Marvel&#8217;s Spider-Man 2 Update 1.020 Patch Notes', "Marvel's Spider-Man 2"), 1);
  assert.equal(count('Pokémon Legends Update 1.020 Patch Notes', 'Pokemon Legends'), 1);
  // A number in the name must be there too, as digits or as a Roman numeral.
  assert.equal(count('Some Game 2 Update 1.020 Patch Notes', 'Some Game II'), 1);
  assert.equal(count('Some Game II Update 1.020 Patch Notes', 'Some Game 2'), 1);
  assert.equal(count('Some Game Update 1.020 Patch Notes', 'Some Game II'), 0);
  assert.equal(count('Some Game 3 Update 1.020 Patch Notes', 'Some Game II'), 0);
  assert.equal(count('Some Game Update 1.2 Patch Notes', 'Some Game 2'), 0, 'a digit of the version does not count');
  assert.equal(count('Some Game Update 2.020 Patch Notes for PS5', 'Some Game 2'), 0);
  // A sequel number right after the name means another game.
  assert.equal(count('Some Game 2 Update 1.020 Patch Notes', 'Some Game'), 0);
  assert.equal(count('Some Game III Update 1.020 Patch Notes', 'Some Game'), 0);
  assert.equal(count('Some Game 1.02.5 Patch Notes', 'Some Game'), 1, 'a version right after the name is not a sequel number');
  // A game without a usable name gets nothing.
  for (const name of ['PPSA21704', '', 'II', null, undefined]) assert.equal(count('Some Game Update 1.020 Patch Notes', name), 0, String(name));
});

test('parseUpdatecrazyPosts: only English posts, by common English words and the share of non-ASCII letters', () => {
  const count = excerpt => parseUpdatecrazyPosts([post({excerpt})], 'Some Game').length;
  assert.equal(count('<p>Some Game update 1.020 is now available on PS5 and PC. The latest update fixes crashes.</p>'), 1);
  assert.equal(count('<p>The official Some Game update for PS4, PC, PS5 and Xbox Series X brings fixes.</p>'), 1, 'three of the words are enough');
  assert.equal(count('<p>The new Pokémon update for Some Game is now available to download on PlayStation 5 and PC. According to the official patch notes, '
    + 'the latest update adds new quests and fixes several crashes with save files.</p>'), 1, 'an accent in a name is fine');
  assert.equal(count('<p>The café à la crème is now the naïve façade and more.</p>'), 0, 'more than 1% of the letters are not ASCII');
  // Fewer than three of the common words.
  assert.equal(count('<p>Some Game 1.020 fixes crashes.</p>'), 0);
  assert.equal(count('<p>La Some Game mise à jour 1.020 est maintenant disponible en téléchargement sur PlayStation 5, PC et Xbox Series X/S.</p>'), 0);
  assert.equal(count('<p>Some Game aktualizacja 1.020 jest już dostępna na PlayStation 5. Najnowsza łatka wprowadza DLC (Legacy of The Forge).</p>'), 0);
  assert.equal(count('<p>Some Game アップデート 1.020 は、PS5 Proで展開されています。</p>'), 0);
  // The words are there (names of add-ons) but the text is not English.
  assert.equal(count('<p>Najnowsza łatka już dostępna: Legacy of The Forge and Brushes with Death. Poprawki życia codziennego i walki są obszerne.</p>'), 0);
});

test('parseUpdatecrazyPosts: text is the excerpt as plain text, without the lead sentence, at most 200 characters', () => {
  const textOf = excerpt => {
    const r = parseUpdatecrazyPosts([post({excerpt})], 'Some Game');
    return r.length === 0 ? null : r[0].text;
  };
  assert.equal(textOf(undefined), 'The latest update 1.020 adds a photo mode and fixes crashes. ...');
  // No lead to cut: the whole excerpt.
  assert.equal(textOf('<p>Some Game update 1.020 is now out for PS5 and the PC.</p>\n'), 'Some Game update 1.020 is now out for PS5 and the PC.');
  // Markup, entities and typographic punctuation.
  assert.equal(textOf('<p>The <strong>new</strong> update is for Tom&#8217;s &amp; Ann&rsquo;s &#8220;best&#8221; mode &#8211; now with 4K&nbsp;support…</p>'),
    'The new update is for Tom\'s & Ann\'s "best" mode - now with 4K support...');
  assert.equal(textOf('<p>The update is now live and the notes are <a href="https://host.example.invalid/n">here</a><script>var u = "https://x.example.invalid";</script>.</p>'),
    'The update is now live and the notes are here .');
  const long = textOf('<p>The update is now live and ' + 'fixes many things '.repeat(30) + '</p>');
  assert.equal(long.length <= 200, true);
  assert.equal(long.startsWith('The update is now live and fixes many things fixes'), true);
  // Nothing left: skipped.
  assert.equal(textOf(''), null);
  assert.equal(textOf('<p> </p>'), null);
  assert.equal(textOf('<p>[&hellip;]</p>'), null);
});

test('parseUpdatecrazyPosts: nothing link-like survives', () => {
  const one = fields => parseUpdatecrazyPosts([post(fields)], 'Some Game');
  // A link in the excerpt is replaced by the notes cleaner, wherever and however it is written.
  for (const [excerpt, text] of [
    ['<p>The update is now live and the notes are at https://host.example.invalid/notes for all.</p>', 'The update is now live and the notes are at [link] for all.'],
    ['<p>The update is now live and the notes are on www.host.example for all.</p>', 'The update is now live and the notes are on [link] for all.'],
    ['<p>The update is now live and the file is on mega.nz/file/AbCdEf for all.</p>', 'The update is now live and the file is on [link] for all.'],
    ['<p>The update is now live and the notes are at h&#116;tps&#58;//host.example.invalid for all.</p>', 'The update is now live and the notes are at [link] for all.'],
    ['<p>The update is now live and the notes are <a href="https://host.example.invalid/n">https://host.example.invalid/n</a> for all.</p>',
      'The update is now live and the notes are [link] for all.'],
  ]) {
    assert.deepEqual(one({excerpt}), [{version: '01.020.000', date: '2026-05-01', text}], excerpt);
  }
  const late = one({excerpt: '<p>The update is now live and ' + 'fixes many things '.repeat(20) + 'see https://host.example.invalid/late</p>'});
  assert.equal(late.length, 1);
  assert.equal(late[0].text.length <= 200, true);

  // Link fields of a post, a link in its title or after its date: never read into the note.
  const linky = [
    {...post({version: '1.006'}), link: 'https://host.example.invalid/post', guid: {rendered: 'https://host.example.invalid/?p=1'}, id: 7,
      content: {rendered: '<a href="https://host.example.invalid/dl">get</a>'}},
    post({version: '1.007', title: 'Some Game Update 1.007 Patch Notes <a href="https://host.example.invalid/t">https://host.example.invalid/t</a>'}),
    post({version: '1.008', date: '2026-05-01T10:00:00 https://host.example.invalid'}),
    post({version: '1.009', title: 'Some Game Update 1.009 mega.nz/file Patch Notes'}),
    post({version: '1.010', excerpt: '<p>The update is now live and the file is on mega.nz/file/AbCdEf or at https://host.example.invalid/x for all.</p>'}),
  ];
  const r = parseUpdatecrazyPosts(linky, 'Some Game');
  assert.deepEqual(r.map(note => [note.version, note.date]),
    [['01.010.000', '2026-05-01'], ['01.009.000', '2026-05-01'], ['01.008.000', null], ['01.007.000', '2026-05-01'], ['01.006.000', '2026-05-01']]);
  for (const note of r) assert.deepEqual(Object.keys(note), NOTE_KEYS);
  const dump = JSON.stringify(r.concat(late));
  assert.equal(/http|:\/\/|www\.|host\.example|mega|AbCdEf|href/i.test(dump), false, dump);
});

test('parseUpdatecrazyPosts: one note per version (the newest post), at most six, newest version first', () => {
  const twice = parseUpdatecrazyPosts([
    post({version: '1.020', date: '2026-05-01T10:00:00', excerpt: '<p>The first text is now here and the same for all.</p>'}),
    post({version: '1.020', date: '2026-05-03T09:00:00', excerpt: '<p>The corrected text is now here and the same for all.</p>'}),
    post({version: '1.020', date: '2026-05-02T09:00:00', excerpt: '<p>The middle text is now here and the same for all.</p>'}),
    post({version: '1.020.000', date: '2026-04-30T09:00:00', excerpt: '<p>The oldest text is now here and the same for all.</p>'}),
  ], 'Some Game');
  assert.deepEqual(twice, [{version: '01.020.000', date: '2026-05-03', text: 'The corrected text is now here and the same for all.'}]);
  // Without a usable date the first post (the site lists newest first) stays.
  const undated = parseUpdatecrazyPosts([
    post({version: '1.020', date: null, excerpt: '<p>The first text is now here and the same for all.</p>'}),
    post({version: '1.020', date: 'soon', excerpt: '<p>The second text is now here and the same for all.</p>'}),
  ], 'Some Game');
  assert.deepEqual(undated, [{version: '01.020.000', date: null, text: 'The first text is now here and the same for all.'}]);

  const many = ['1.9', '1.10', '1.2', '1.11', '1.3', '2.0', '1.1', '1.12', '1.4'].map(version => post({version}));
  assert.deepEqual(parseUpdatecrazyPosts(many, 'Some Game').map(note => note.version), ['02.000.000', '01.012.000', '01.011.000', '01.010.000', '01.009.000', '01.004.000']);
});

test('parseUpdatecrazyPosts: odd dates are unknown, odd posts are skipped next to good ones', () => {
  const dateOf = date => parseUpdatecrazyPosts([post({date})], 'Some Game')[0].date;
  assert.equal(dateOf('2026-05-01T10:00:00'), '2026-05-01');
  assert.equal(dateOf('2026-05-01'), '2026-05-01');
  for (const odd of [null, '', 7, 'May 1, 2026', '2026-13-01T10:00:00', {}]) assert.equal(dateOf(odd), null, String(odd));
  const {date, ...undated} = post();
  assert.deepEqual(parseUpdatecrazyPosts([undated], 'Some Game').map(note => note.date), [null]);

  const r = parseUpdatecrazyPosts([null, 'x', 7, [], {id: 1}, {title: {rendered: 'Some Game Update 1.5 Patch Notes'}},
    {excerpt: {rendered: '<p>The update is now live and the same for all.</p>'}}, {title: 'Some Game Update 1.6', excerpt: 'x'}, post()], 'Some Game');
  assert.deepEqual(r.map(note => note.version), ['01.020.000']);
});

test('parseUpdatecrazyPosts: empty list and wrong shapes', () => {
  assert.deepEqual(parseUpdatecrazyPosts([], 'Some Game'), []);
  assert.throws(() => parseUpdatecrazyPosts({code: 'rest_no_route'}, 'Some Game'), SourceFormatError);
  for (const bad of [null, undefined, 5, '<html>', {}]) {
    assert.throws(() => parseUpdatecrazyPosts(bad, 'Some Game'), SourceFormatError, JSON.stringify(bad));
  }
  // Items present but none looks like a post: the layout changed.
  assert.throws(() => parseUpdatecrazyPosts(['a'], 'Some Game'), SourceFormatError);
  assert.throws(() => parseUpdatecrazyPosts([{id: 1, link: 'https://host.example.invalid/x'}], 'Some Game'), SourceFormatError);
  assert.throws(() => parseUpdatecrazyPosts([{title: 'Some Game Update 1.5', excerpt: 'x'}], 'Some Game'), SourceFormatError);
  // Also for a game without a usable name.
  assert.throws(() => parseUpdatecrazyPosts({code: 'rest_no_route'}, 'PPSA21704'), SourceFormatError);
  assert.deepEqual(parseUpdatecrazyPosts([post()], 'PPSA21704'), []);
});

test('parseUpdatecrazyPosts: a hostile body does not stall', () => {
  const started = Date.now();
  const r = parseUpdatecrazyPosts([
    post({excerpt: '<'.repeat(300000)}),
    post({title: 'Some Game Update 1.021 ' + '('.repeat(100000)}),
    post({version: '1.022', excerpt: '<p>The update is now live and ' + '&#8217;'.repeat(50000) + '</p>'}),
    post({version: '1.023', excerpt: '<p>The update is now live and ' + 'According to '.repeat(20000) + '</p>'}),
    post({title: 'Some Game Update ' + '1.'.repeat(100000)}),
  ], 'Some Game');
  assert.equal(Array.isArray(r), true);
  assert.equal(Date.now() - started < 2000, true);
});

// ---------- Adapter ----------

test('fetchTitle: one GET with the game name as the query, 1 MiB cap, 25 s to answer', async () => {
  const http = fakeHttp({status: 200, headers: {'content-type': 'application/json'}, text: JSON.stringify(kcd2)});
  const r = await updatecrazy.fetchTitle(source, http, ps5Title, hint);
  assert.deepEqual(r, {notes: parseUpdatecrazyPosts(kcd2, KCD2)});
  assert.deepEqual(r.notes.map(note => note.version), ['01.056.000', '01.055.000']);
  assert.equal(http.calls.length, 1);
  assert.equal(http.calls[0].url,
    'https://updatecrazy.com/wp-json/wp/v2/posts?search=Kingdom%20Come%20Deliverance%202&per_page=12&orderby=date&_fields=date,title,excerpt');
  assert.deepEqual(http.calls[0].opts, {headers: {}, maxBytes: 1048576, timeoutMs: 25000});
  assert.equal(source.url.includes('{query}'), true, 'source is not modified');
});

test('fetchTitle: the query is URL-encoded and every {query} is replaced', async () => {
  const http = fakeHttp({status: 200, headers: {}, text: '[]'});
  const r = await updatecrazy.fetchTitle({...source, url: 'https://notes.example.invalid/{query}/posts?search={query}'}, http,
    {...ps5Title, name: "Marvel's Spider-Man 2 & Friends? #1/2"}, hint);
  assert.deepEqual(r, {notes: []});
  assert.equal(http.calls[0].url, 'https://notes.example.invalid/Marvel%20Spider%20Man%202%20Friends%201%202/posts?search=Marvel%20Spider%20Man%202%20Friends%201%202');
});

test('fetchTitle: a title without a usable name is not asked about', async () => {
  const http = fakeHttp({status: 200, headers: {}, text: '[]'});
  for (const name of ['PPSA21704', '', 'II', null, undefined]) {
    assert.deepEqual(await updatecrazy.fetchTitle(source, http, {...ps5Title, name}, hint), {notes: []}, String(name));
  }
  assert.equal(http.calls.length, 0);
});

test('fetchTitle: without an official version to read the posts against nothing is asked', async () => {
  const http = fakeHttp({status: 200, headers: {}, text: JSON.stringify(kcd2)});
  for (const without of [undefined, null, {}, {official: []}, {official: ['Latest', null]}, {official: '01.056.000'}]) {
    assert.deepEqual(await updatecrazy.fetchTitle(source, http, ps5Title, without), {notes: []}, JSON.stringify(without));
  }
  assert.equal(http.calls.length, 0);
  // With one: asked once, a note for that version only.
  const r = await updatecrazy.fetchTitle(source, http, ps5Title, {official: ['01.056.000']});
  assert.deepEqual(r.notes.map(note => note.version), ['01.056.000']);
  assert.equal(http.calls.length, 1);
});

test('fetchTitle: 200 with an empty list means no notes', async () => {
  const http = fakeHttp({status: 200, headers: {}, text: '[]'});
  assert.deepEqual(await updatecrazy.fetchTitle(source, http, ps5Title, hint), {notes: []});
});

test('fetchTitle: 404 and other statuses fail the source with the status only', async () => {
  for (const status of [404, 403, 429, 500, 502, 503, 301, 204, 304]) {
    const http = fakeHttp({status, headers: {}, text: '{"code":"rest_no_route","message":"see https://blocked.example.invalid/why"}'});
    await assert.rejects(updatecrazy.fetchTitle(source, http, ps5Title, hint), (e) => {
      assert.equal(e instanceof SourceFormatError, true, String(status));
      assert.equal(e.message, 'status ' + status);
      return true;
    });
  }
});

test('fetchTitle: 200 with an HTML body or JSON of another shape fails the source and leaks nothing', async () => {
  const page = fakeHttp({status: 200, headers: {'content-type': 'text/html'}, text: '<!DOCTYPE html><html><a href="https://challenge.example.invalid/x">Just a moment...</a></html>'});
  await assert.rejects(updatecrazy.fetchTitle(source, page, ps5Title, hint), (e) => {
    assert.equal(e instanceof SourceFormatError, true);
    assert.equal(e.message, 'answer is not JSON');
    return true;
  });
  for (const text of ['{"code":"rest_forbidden","message":"https://x.example.invalid"}', '"text"', '5', 'null', '["https://x.example.invalid"]']) {
    await assert.rejects(updatecrazy.fetchTitle(source, fakeHttp({status: 200, headers: {}, text}), ps5Title, hint), (e) => {
      assert.equal(e instanceof SourceFormatError, true, text);
      assert.equal(/http|example|Kingdom|updatecrazy/i.test(e.message), false, e.message);
      return true;
    });
  }
});

test('fetchTitle: transport errors pass through untouched', async () => {
  const boom = new HttpError('timeout', 'no answer from updatecrazy.com in 20000 ms');
  await assert.rejects(updatecrazy.fetchTitle(source, fakeHttp(boom), ps5Title, hint), (e) => {
    assert.equal(e, boom);
    return true;
  });
});
