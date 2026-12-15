// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {SourceFormatError} from '../app/src/core/formats.js';
import {HttpError} from '../app/src/core/http.js';
import * as prosperoModule from '../app/src/core/sources/prospero.js';
import * as orbisModule from '../app/src/core/sources/orbis.js';
import * as sonyModule from '../app/src/core/sources/sony.js';
import {parseProsperoKey, parseProsperoPatches, prospero} from '../app/src/core/sources/prospero.js';
import {parseOrbisPatches, orbis} from '../app/src/core/sources/orbis.js';
import {parseSonyVersionXml, sony} from '../app/src/core/sources/sony.js';

// Real answers of the two patch-history sites, trimmed. The page key is replaced by "<key>".
const fixture = name => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
const prosperoSample = JSON.parse(fixture('prospero-PPSA21704-loadpatches.json'));
const prosperoSamplePage = fixture('prospero-PPSA21704-page.html');
const orbisSample = JSON.parse(fixture('orbis-CUSA07399-loadpatches.json'));
const orbisLongSample = JSON.parse(fixture('orbis-CUSA19506-loadpatches.json'));
const orbisSamplePage = fixture('orbis-CUSA07399-page.html');

// Fake of the Task 5 client: records calls, answers from a queue (one reply per call).
function fakeHttp(replies) {
  const queue = replies.slice();
  const calls = [];
  function answer(method, url, opts) {
    calls.push({method, url, opts});
    if (queue.length === 0) return Promise.reject(new Error('fake http: no reply queued'));
    const reply = queue.shift();
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve(reply);
  }
  return {
    calls,
    get(url, opts) { return answer('GET', url, opts); },
    post(url, opts) { return answer('POST', url, opts); },
  };
}

function reply(status, text) {
  return {status, headers: {}, text};
}

async function rejection(promise) {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  assert.fail('expected a rejection');
}

// A Patch with the update facts unknown unless given.
function patch(version, requiredFirmware, isLatest, facts = {}) {
  return {version, requiredFirmware, isLatest, size: null, date: null, notes: null, notesChars: null, ...facts};
}

const PATCH_KEYS = ['version', 'requiredFirmware', 'isLatest', 'size', 'date', 'notes', 'notesChars'];

const PAGE_KEY = '9f8e7d6c5b4a39281706f5e4d3c2b1a0';
// Not hex: letters, digits, "_" and "-".
const TOKEN_KEY = 'Zx3_dE-6gH9jK2mN5pQ8rT';
const ps5Page = '<html><body><div id="patches" data-key="' + PAGE_KEY + '" data-x="1"></div></body></html>';
const ps4Page = '<html><body><div id="dynpatch" data-loadparams="{ \'titleid\': \'CUSA00001\', \'key\': \'' + PAGE_KEY + '\' }"></div></body></html>';

const pj = {success: true, titleid: 'PPSA21704', count: 2, patches: [
  {is_latest: true, content_ver: '01.056.000', required_firmware: '13.40.00.02', filesize: '140.3 GB', import_date: '2026-06-25 20:05:32', keyset: {patch: 'k'}},
  {is_latest: false, content_ver: '01.052.000', required_firmware: '12.20.00.05', filesize: 1}]};
const pjPatches = [
  patch('01.056.000', '13.40.00.02', true, {size: '140.3 GB', date: '2026-06-25'}),
  patch('01.052.000', '12.20.00.05', false)];

const oj = {success: true, titleid: 'CUSA00001', name: 'Old Game', count: 2, patches: [
  {is_latest: true, version: '01.05', filesize: '705.6MB', required_firmware: '6.20', creation_date: '2019-01-18',
    changelog_preview: 'Bug fixes &amp; more.', changelog_charcount: 300, keyset: {patch: 'k'}},
  {is_latest: false, version: '01.01', filesize: '126.7MB', required_firmware: '4.70', creation_date: '2017-06-14', changelog_preview: '', changelog_charcount: 0}]};
const ojPatches = [
  patch('01.05', '6.20', true, {size: '705.6 MB', date: '2019-01-18', notes: 'Bug fixes & more.', notesChars: 300}),
  patch('01.01', '4.70', false, {size: '126.7 MB', date: '2017-06-14', notesChars: 0})];

const prosperoSource = {id: 'pp', type: 'prospero-history', enabled: true, url: 'https://patches.example.invalid', intervalMinutes: 720};
const orbisSource = {id: 'op', type: 'orbis-history', enabled: true, url: 'https://oldpatches.example.invalid', intervalMinutes: 720};
const sonySource = {id: 'sony', type: 'sony-version-xml', enabled: true, url: '', intervalMinutes: 720};
const ps5Title = {titleId: 'PPSA21704', platform: 'ps5', name: 'Game', installedVersion: '01.052.000',
  versionFileUri: 'https://version.example.invalid/PPSA21704-version.xml'};
const ps4Title = {titleId: 'CUSA00001', platform: 'ps4', name: 'Old Game', installedVersion: '01.05', versionFileUri: null};

const POST_HEADERS = {'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Accept: 'application/json'};

// The two patch-history adapters share one request flow.
const flows = [
  {name: 'prospero', adapter: prospero, source: prosperoSource, base: 'https://patches.example.invalid', title: ps5Title, otherTitle: ps4Title,
    page: ps5Page, json: pj, patches: pjPatches},
  {name: 'orbis', adapter: orbis, source: orbisSource, base: 'https://oldpatches.example.invalid', title: ps4Title, otherTitle: ps5Title,
    page: ps4Page, json: oj, patches: ojPatches},
];

test('modules export exactly the agreed names', () => {
  // fetchPatchHistory and parsePatchList are the helper the two patch-history adapters share.
  assert.deepEqual(Object.keys(prosperoModule).sort(), ['fetchPatchHistory', 'parsePatchList', 'parseProsperoKey', 'parseProsperoPatches', 'prospero']);
  assert.deepEqual(Object.keys(orbisModule).sort(), ['orbis', 'parseOrbisPatches']);
  assert.deepEqual(Object.keys(sonyModule).sort(), ['parseSonyVersionXml', 'sony']);
});

test('adapter descriptors: prospero is for PS5 titles only, orbis for PS4 titles only', () => {
  assert.equal(prospero.type, 'prospero-history');
  assert.equal(prospero.mode, 'title');
  assert.equal(prospero.kind, 'official');
  assert.equal(typeof prospero.fetchTitle, 'function');
  assert.equal(prospero.appliesTo(ps5Title), true);
  assert.equal(prospero.appliesTo(ps4Title), false);
  assert.equal(orbis.type, 'orbis-history');
  assert.equal(orbis.mode, 'title');
  assert.equal(orbis.kind, 'official');
  assert.equal(typeof orbis.fetchTitle, 'function');
  assert.equal(orbis.appliesTo(ps4Title), true);
  assert.equal(orbis.appliesTo(ps5Title), false);
  for (const platform of [undefined, null, '', 'PS4', 'PS5', 'ps3', 4]) {
    assert.equal(prospero.appliesTo({...ps5Title, platform}), false, String(platform));
    assert.equal(orbis.appliesTo({...ps4Title, platform}), false, String(platform));
  }
  assert.equal(sony.type, 'sony-version-xml');
  assert.equal(sony.mode, 'title');
  assert.equal(sony.kind, 'official');
  assert.equal(typeof sony.fetchTitle, 'function');
  assert.equal(sony.appliesTo(ps5Title), true);
  assert.equal(sony.appliesTo(ps4Title), false);
  assert.equal(sony.appliesTo({...ps5Title, versionFileUri: undefined}), false);
});

test('parseProsperoKey: both page forms, 16 to 256 characters of letters, digits, "_" and "-"', () => {
  assert.equal(parseProsperoKey('<div data-key="abc123abc123abc1" x>'), 'abc123abc123abc1');
  assert.equal(parseProsperoKey("cfg = {'key': 'ff00aaff00aaff00'}"), 'ff00aaff00aaff00');
  assert.equal(parseProsperoKey(ps5Page), PAGE_KEY);
  assert.equal(parseProsperoKey(ps4Page), PAGE_KEY);
  // Not only hex.
  assert.equal(parseProsperoKey('<div data-key="' + TOKEN_KEY + '">'), TOKEN_KEY);
  assert.equal(parseProsperoKey('<div data-loadparams="{ \'titleid\': \'CUSA00001\', \'key\': \'' + TOKEN_KEY + '\' }">'), TOKEN_KEY);
  assert.equal(parseProsperoKey('<div data-key = \'' + TOKEN_KEY + '\'>'), TOKEN_KEY);
  assert.equal(parseProsperoKey('{"key" : "' + TOKEN_KEY + '"}'), TOKEN_KEY);
  const longest = 'a'.repeat(256);
  assert.equal(parseProsperoKey('<div data-key="' + longest + '">'), longest);
  assert.equal(parseProsperoKey("{'key': '" + longest + "'}"), longest);
});

test('parseProsperoKey: no key, a short one, a long one or one with other characters is no key', () => {
  assert.equal(parseProsperoKey('<html>challenge</html>'), null);
  assert.equal(parseProsperoKey('<div data-key="">'), null);
  for (const bad of ['abc123', 'a'.repeat(15), 'a'.repeat(257), 'not a key at all!', 'abc123abc123abc1.x', 'abc123abc123/abc1', 'abc123abc123abc1+', '<key>',
    'https://x.example.invalid/k']) {
    assert.equal(parseProsperoKey('<div data-key="' + bad + '">'), null, bad);
    assert.equal(parseProsperoKey("{ 'titleid': 'CUSA00001', 'key': '" + bad + "' }"), null, bad);
  }
  for (const bad of [null, undefined, 5, {}, []]) assert.equal(parseProsperoKey(bad), null);
  // The placeholder in the fixtures is not a key.
  assert.equal(parseProsperoKey(prosperoSamplePage), null);
  assert.equal(parseProsperoKey(orbisSamplePage), null);
  assert.equal(parseProsperoKey(prosperoSamplePage.split('<key>').join(TOKEN_KEY)), TOKEN_KEY);
  assert.equal(parseProsperoKey(orbisSamplePage.split('<key>').join(TOKEN_KEY)), TOKEN_KEY);
});

test('parseProsperoPatches keeps version metadata and update facts only', () => {
  const r = parseProsperoPatches(pj);
  assert.deepEqual(r, pjPatches);
  for (const p of r) assert.deepEqual(Object.keys(p), PATCH_KEYS);
});

test('parseProsperoPatches: real sample gives size from filesize and the day of import_date', () => {
  const r = parseProsperoPatches(prosperoSample);
  assert.deepEqual(r, [
    patch('01.056.000', '13.40.00.02', true, {size: '140.3 GB', date: '2026-06-25'}),
    patch('01.055.000', '13.00.00.40', false, {size: '140.2 GB', date: '2026-04-20'}),
    patch('01.052.000', '12.20.00.05', false, {size: '140.2 GB', date: '2025-12-02'})]);
  assert.equal(JSON.stringify(r).includes('keyset'), false);
  assert.equal(JSON.stringify(r).includes('64hex'), false);
});

test('parseProsperoPatches accepts is_latest as true, 1 or "1" and version as a fallback field', () => {
  const r = parseProsperoPatches({success: true, patches: [
    {is_latest: 1, content_ver: '01.003.000', required_firmware: '09.00.00.00'},
    {is_latest: '1', version: '01.002.000'},
    {is_latest: 0, content_ver: '01.001.000', required_firmware: ''},
    {is_latest: '0', content_ver: ' 01.000.000 ', required_firmware: 7}]});
  assert.deepEqual(r, [
    patch('01.003.000', '09.00.00.00', true),
    patch('01.002.000', null, true),
    patch('01.001.000', null, false),
    patch('01.000.000', null, false)]);
});

test('parseProsperoPatches: no patches is an empty list, link-like fields are dropped', () => {
  assert.deepEqual(parseProsperoPatches({success: true, patches: [], count: 0}), []);
  const r = parseProsperoPatches({success: true, patches: [
    {content_ver: 'https://x.example.invalid/a.pkg', is_latest: true},
    {content_ver: '1fichier.com/?abc', is_latest: true},
    {content_ver: '01.001.000', required_firmware: 'http://x.example.invalid', filesize: 'https://x.example.invalid/1 GB',
      import_date: '2026-06-25 https://x.example.invalid', is_latest: true},
    {content_ver: '01.000.000', required_firmware: '13.40 mega.nz', filesize: '12 GB mega.nz', import_date: 'magnet:?xt=urn'},
    null, 'x', 7]});
  assert.deepEqual(r, [patch('01.001.000', null, true), patch('01.000.000', null, false)]);
});

test('parseProsperoPatches: odd update facts are unknown, never an error', () => {
  const facts = (filesize, import_date) => parseProsperoPatches({success: true, patches: [{content_ver: '01.000.000', filesize, import_date}]})[0];
  assert.deepEqual(facts('3.9 GB', '2025-12-18 09:45:19'), patch('01.000.000', null, false, {size: '3.9 GB', date: '2025-12-18'}));
  for (const odd of [undefined, null, '', 1, 3.9, {}, [], '3.9', 'big', '3.9 GiB']) {
    assert.equal(facts(odd, '2025-12-18').size, null, String(odd));
  }
  for (const odd of [undefined, null, '', 1750000000, {}, [], 'yesterday', '2025-13-18', '18.12.2025']) {
    assert.equal(facts('3.9 GB', odd).date, null, String(odd));
  }
  // The PS5 site has no patch notes: these stay unknown whatever the answer carries.
  const withNotes = parseProsperoPatches({success: true, patches: [{content_ver: '01.000.000', changelog_preview: 'Bug fixes.', changelog_charcount: 10}]});
  assert.deepEqual(withNotes, [patch('01.000.000', null, false)]);
});

test('parseProsperoPatches rejects wrong shapes', () => {
  assert.throws(() => parseProsperoPatches({success: false}), SourceFormatError);
  for (const bad of [null, undefined, 5, '<html>', [], {}, {success: true}, {success: true, patches: {}},
    {success: false, patches: []}, {patches: []}, {success: true, patches: [{foo: 1}, {bar: 2}]}]) {
    assert.throws(() => parseProsperoPatches(bad), SourceFormatError);
  }
});

test('parseOrbisPatches: real sample, four patches with sizes, dates and notes', () => {
  const r = parseOrbisPatches(orbisSample);
  assert.deepEqual(r, [
    patch('01.07', '6.20', true, {size: '705.6 MB', date: '2019-01-18', notes: 'Bug fixes.', notesChars: 10}),
    patch('01.06', '5.55', false, {size: '705 MB', date: '2018-05-25', notes: 'Bug fixes.', notesChars: 10}),
    patch('01.03', '5.50', false, {size: '296.1 MB', date: '2018-04-05', notes: null, notesChars: 0}),
    patch('01.01', '4.70', false, {size: '126.7 MB', date: '2017-06-14', notes: 'Bug fixes.', notesChars: 10})]);
  for (const p of r) assert.deepEqual(Object.keys(p), PATCH_KEYS);
  const dump = JSON.stringify(r);
  assert.equal(dump.includes('keyset'), false);
  assert.equal(dump.includes('64hex'), false);
  assert.equal(dump.includes('Crash'), false, 'the name is not kept');
});

test('parseOrbisPatches: real sample with a long change log gives a decoded preview and the stated length', () => {
  const r = parseOrbisPatches(orbisLongSample);
  assert.deepEqual(r, [patch('01.01', '7.51', true, {
    size: '63.2 MB',
    date: '2020-06-03',
    notes: "- Fixed an issue in which player wouldn't be able to access the Basement after skipping Tutorial - Fixed an issue",
    notesChars: 280,
  })]);
  assert.equal(r[0].notes.length < r[0].notesChars, true, 'the preview is shorter than the full text');
});

test('parseOrbisPatches reads version, not content_ver, and flags like the PS5 site', () => {
  const r = parseOrbisPatches({success: 1, patches: [
    {is_latest: 1, version: ' 01.02 ', content_ver: '09.999.000', required_firmware: '9.00'},
    {is_latest: '1', version: '01.01', required_firmware: ''},
    {is_latest: 0, content_ver: '01.000.000'},
    null, 'x', 7]});
  assert.deepEqual(r, [patch('01.02', '9.00', true), patch('01.01', null, true)]);
  assert.deepEqual(parseOrbisPatches({success: true, patches: []}), []);
});

test('parseOrbisPatches: a link in the notes becomes [link], odd notes and lengths are unknown', () => {
  const one = (changelog_preview, changelog_charcount) =>
    parseOrbisPatches({success: true, patches: [{version: '01.01', changelog_preview, changelog_charcount}]})[0];
  assert.deepEqual(one('Bug fixes.', 10), patch('01.01', null, false, {notes: 'Bug fixes.', notesChars: 10}));
  for (const [linked, notes] of [['Notes: https://host.example.invalid/n', 'Notes: [link]'], ['see www.host.example', 'see [link]'],
    ['get it on mega.nz/file/AbCdEf', 'get it on [link]'], ['h&#116;tps&#58;//host.example', '[link]'],
    ['x'.repeat(300) + ' https://host.example.invalid/late', 'x'.repeat(200)]]) {
    assert.deepEqual(one(linked, 10), patch('01.01', null, false, {notes, notesChars: 10}), linked);
  }
  for (const bad of ['', '  \n\t ', null, undefined, 7, {}, ['Bug fixes.']]) {
    assert.deepEqual(one(bad, 10), patch('01.01', null, false, {notesChars: 10}), String(bad));
  }
  for (const odd of [undefined, null, '280', -1, 2.5, NaN, {}, []]) {
    assert.equal(one('Bug fixes.', odd).notesChars, null, String(odd));
  }
  const long = one('Fixed &quot;Nightmare&quot; mode. ' + '日本語 '.repeat(100), 1000);
  assert.equal(long.notes.length <= 200, true);
  assert.equal(long.notes.startsWith('Fixed "Nightmare" mode. ??? ???'), true);
  assert.equal(long.notesChars, 1000);
  // Link-like values in the other fields are dropped too.
  const r = parseOrbisPatches({success: true, patches: [
    {version: 'https://x.example.invalid/a.pkg'},
    {version: '01.01', required_firmware: 'http://x.example.invalid', filesize: '1 GB mega.nz', creation_date: '2019-01-18 mega.nz'}]});
  assert.deepEqual(r, [patch('01.01', null, false)]);
});

test('parseOrbisPatches rejects wrong shapes', () => {
  for (const bad of [null, undefined, 5, '<html>', [], {}, {success: true}, {success: true, patches: {}},
    {success: false, patches: []}, {patches: []}, {success: true, patches: [{foo: 1}, {content_ver: '01.000.000'}]}]) {
    assert.throws(() => parseOrbisPatches(bad), SourceFormatError);
  }
});

test('parseSonyVersionXml', () => {
  assert.deepEqual(parseSonyVersionXml('<x><package content_ver="01.056.000" system_ver="0x13400002" manifest_url="https://m"/></x>'),
    [patch('01.056.000', '13.40', true)]);
  assert.throws(() => parseSonyVersionXml('<html>'), SourceFormatError);
});

test('parseSonyVersionXml ignores URL attributes and survives odd input', () => {
  const xml = '<?xml version="1.0"?>\n<titlepatch titleid="PPSA21704"><tag name="t" mandatory="true">\n' +
    "<package manifest_url='https://m.example.invalid/a.json' size=\"1\"\n  content_ver='01.056.000' system_ver=\"0x09600004\" delta_url=\"https://d.example.invalid\">" +
    '<paramsfo><title>Game</title></paramsfo></package></tag></titlepatch>';
  const r = parseSonyVersionXml(xml);
  assert.deepEqual(r, [patch('01.056.000', '09.60', true)]);
  assert.deepEqual(Object.keys(r[0]), PATCH_KEYS);
  assert.equal(JSON.stringify(r).includes('http'), false);

  // system_ver missing, not hex, short, or with non-decimal digit pairs: firmware unknown.
  for (const sv of ['', ' system_ver="318767106"', ' system_ver="0x1340"', ' system_ver="0x0A500000"', ' system_ver="0x134000021"']) {
    assert.deepEqual(parseSonyVersionXml('<package content_ver="01.000.000"' + sv + '/>'), [patch('01.000.000', null, true)]);
  }
  assert.deepEqual(parseSonyVersionXml('<package content_ver=" 01.000.000 " system_ver=" 0x13400002 "/>'), [patch('01.000.000', '13.40', true)]);
  // An attribute whose name merely ends in content_ver is not the version.
  assert.throws(() => parseSonyVersionXml('<package xcontent_ver="01.000.000"/>'), SourceFormatError);
  assert.throws(() => parseSonyVersionXml('<packages content_ver="01.000.000"/>'), SourceFormatError);
  assert.throws(() => parseSonyVersionXml('<package content_ver="https://x.example.invalid"/>'), SourceFormatError);
  assert.throws(() => parseSonyVersionXml('<package content_ver="1fichier.com/?abc"/>'), SourceFormatError);
  for (const bad of [null, undefined, 5, {}, [], '', '{"a":1}', '<x><package/></x>']) {
    assert.throws(() => parseSonyVersionXml(bad), SourceFormatError);
  }
});

test('parseSonyVersionXml marks only the highest of several packages as latest', () => {
  const r = parseSonyVersionXml('<x><package content_ver="01.052.000" system_ver="0x12200005"/>' +
    '<package content_ver="01.056.000" system_ver="0x13400002"/></x>');
  assert.deepEqual(r, [patch('01.052.000', '12.20', false), patch('01.056.000', '13.40', true)]);
});

for (const f of flows) {
  test(`${f.name} fetchTitle: page GET then exactly one POST, both to the source's own url`, async () => {
    const http = fakeHttp([reply(200, f.page), reply(200, JSON.stringify(f.json))]);
    const r = await f.adapter.fetchTitle(f.source, http, f.title);
    assert.deepEqual(r, {patches: f.patches});
    assert.equal(http.calls.length, 2);
    assert.equal(http.calls[0].method, 'GET');
    assert.equal(http.calls[0].url, f.base + '/' + f.title.titleId);
    assert.equal(http.calls[0].opts.maxBytes, 1048576);
    assert.equal(http.calls[0].opts.body, undefined);
    assert.equal(http.calls[1].method, 'POST');
    assert.equal(http.calls[1].url, f.base + '/api/internal/loadpatches');
    assert.deepEqual(http.calls[1].opts, {
      headers: POST_HEADERS,
      body: JSON.stringify({titleid: f.title.titleId, key: PAGE_KEY}),
      maxBytes: 1048576,
    });
  });

  test(`${f.name} fetchTitle tolerates a trailing slash in the source url`, async () => {
    const http = fakeHttp([reply(200, f.page), reply(200, JSON.stringify(f.json))]);
    await f.adapter.fetchTitle({...f.source, url: f.base + '//'}, http, f.title);
    assert.equal(http.calls[0].url, f.base + '/' + f.title.titleId);
    assert.equal(http.calls[1].url, f.base + '/api/internal/loadpatches');
  });

  test(`${f.name} fetchTitle never asks another site, whatever the title's platform`, async () => {
    const http = fakeHttp([reply(200, f.page), reply(200, JSON.stringify(f.json))]);
    await f.adapter.fetchTitle(f.source, http, f.otherTitle);
    assert.equal(http.calls.length, 2);
    for (const call of http.calls) {
      assert.equal(call.url.startsWith(f.base + '/'), true, call.url);
      assert.equal(/orbispatches|prosperopatches/.test(call.url), false, call.url);
    }
  });

  test(`${f.name} fetchTitle: a key that is not hex is sent as found`, async () => {
    const http = fakeHttp([reply(200, f.page.split(PAGE_KEY).join(TOKEN_KEY)), reply(200, JSON.stringify(f.json))]);
    const r = await f.adapter.fetchTitle(f.source, http, f.title);
    assert.deepEqual(r, {patches: f.patches});
    assert.equal(http.calls[1].opts.body, JSON.stringify({titleid: f.title.titleId, key: TOKEN_KEY}));
  });

  test(`${f.name} fetchTitle: page 404 means no patches and no POST`, async () => {
    const http = fakeHttp([reply(404, '<html>not found</html>')]);
    assert.deepEqual(await f.adapter.fetchTitle(f.source, http, f.title), {patches: []});
    assert.equal(http.calls.length, 1);
  });

  test(`${f.name} fetchTitle: a title ID that is not a title ID is never put in a URL`, async () => {
    const http = fakeHttp([]);
    for (const titleId of ['../admin', f.title.titleId + '?x=1', f.title.titleId.toLowerCase(), '', null, undefined]) {
      assert.deepEqual(await f.adapter.fetchTitle(f.source, http, {...f.title, titleId}), {patches: []});
    }
    assert.equal(http.calls.length, 0);
  });

  test(`${f.name} fetchTitle: page without a key, refusals and wrong answers fail the source`, async () => {
    let http = fakeHttp([reply(200, '<html>challenge</html>')]);
    let e = await rejection(f.adapter.fetchTitle(f.source, http, f.title));
    assert.ok(e instanceof SourceFormatError);
    assert.equal(e.message, 'no page key');
    assert.equal(http.calls.length, 1);

    // A key shorter than 16 characters is no key: nothing is posted.
    http = fakeHttp([reply(200, f.page.split(PAGE_KEY).join('abc123abc123abc'))]);
    e = await rejection(f.adapter.fetchTitle(f.source, http, f.title));
    assert.ok(e instanceof SourceFormatError);
    assert.equal(e.message, 'no page key');
    assert.equal(http.calls.length, 1);

    http = fakeHttp([reply(403, '<html>blocked</html>')]);
    e = await rejection(f.adapter.fetchTitle(f.source, http, f.title));
    assert.ok(e instanceof SourceFormatError);
    assert.equal(e.message, 'status 403');
    assert.equal(http.calls.length, 1);

    http = fakeHttp([reply(200, f.page), reply(200, '<html>challenge ' + PAGE_KEY + '</html>')]);
    e = await rejection(f.adapter.fetchTitle(f.source, http, f.title));
    assert.ok(e instanceof SourceFormatError);
    assert.equal(e.message, 'answer is not JSON');

    http = fakeHttp([reply(200, f.page), reply(500, 'oops ' + PAGE_KEY)]);
    e = await rejection(f.adapter.fetchTitle(f.source, http, f.title));
    assert.ok(e instanceof SourceFormatError);
    assert.equal(e.message, 'status 500');

    // The POST has no "not found": 404 there fails the source.
    http = fakeHttp([reply(200, f.page), reply(404, 'gone')]);
    e = await rejection(f.adapter.fetchTitle(f.source, http, f.title));
    assert.ok(e instanceof SourceFormatError);
    assert.equal(e.message, 'status 404');

    http = fakeHttp([reply(200, f.page), reply(200, JSON.stringify({success: false, error: 'bad key ' + PAGE_KEY}))]);
    e = await rejection(f.adapter.fetchTitle(f.source, http, f.title));
    assert.ok(e instanceof SourceFormatError);
    assert.equal(e.message.includes(PAGE_KEY), false);
  });

  test(`${f.name} fetchTitle: transport errors pass through untouched`, async () => {
    const first = new HttpError('timeout', 'no answer from patches.example.invalid in 10000 ms');
    assert.equal(await rejection(f.adapter.fetchTitle(f.source, fakeHttp([first]), f.title)), first);
    const second = new HttpError('transport', 'connection reset');
    assert.equal(await rejection(f.adapter.fetchTitle(f.source, fakeHttp([reply(200, f.page), second]), f.title)), second);
  });

  test(`${f.name}: the page key appears in no returned value and no thrown message`, async () => {
    for (const key of [PAGE_KEY, TOKEN_KEY]) {
      const page = f.page.split(PAGE_KEY).join(key);

      // Normal run.
      let http = fakeHttp([reply(200, page), reply(200, JSON.stringify(f.json))]);
      let r = await f.adapter.fetchTitle(f.source, http, f.title);
      assert.equal(JSON.stringify(r).includes(key), false);
      assert.equal(Object.keys(r).join(), 'patches');

      // A server that echoes the key in every field it can.
      const echo = {success: true, titleid: key, key, lastupdated: key, name: key, count: 4, patches: [
        {is_latest: true, content_ver: key, version: key, required_firmware: '13.40.00.02', keyset: key},
        {is_latest: true, content_ver: '01.056.000', version: '01.056.000', required_firmware: 'fw ' + key, key, filesize: key + ' GB',
          import_date: '2026-06-25 ' + key, creation_date: '2026-06-25 ' + key, changelog_preview: 'Bug fixes. Ref ' + key, changelog_charcount: key},
        {is_latest: false, content_ver: '01.055.000', version: '01.055.000', changelog_preview: key, changelog_charcount: 32},
        {is_latest: false, content_ver: 'v' + key + 'x', version: 'v' + key + 'x', required_firmware: '12.20.00.05'}]};
      http = fakeHttp([reply(200, page), reply(200, JSON.stringify(echo))]);
      r = await f.adapter.fetchTitle(f.source, http, f.title);
      assert.equal(JSON.stringify(r).includes(key), false);
      assert.deepEqual(r, {patches: [
        patch('01.056.000', null, true),
        patch('01.055.000', null, false, f.name === 'orbis' ? {notesChars: 32} : {})]});

      // Every failure path after the key is known.
      const failing = [
        [reply(200, page), reply(200, 'not json ' + key)],
        [reply(200, page), reply(418, key)],
        [reply(200, page), reply(200, JSON.stringify({success: false, key}))],
        [reply(200, page), reply(200, JSON.stringify({success: true, patches: key}))],
        [reply(200, page), reply(200, JSON.stringify({success: true, patches: [{[key]: key}]}))],
        [reply(200, page), reply(200, JSON.stringify({success: true, patches: [{content_ver: key, version: key}]}))],
        [reply(200, page), reply(200, JSON.stringify(key))],
      ];
      for (const replies of failing) {
        const e = await rejection(f.adapter.fetchTitle(f.source, fakeHttp(replies), f.title));
        assert.ok(e instanceof SourceFormatError);
        assert.equal(e.message.includes(key), false);
        assert.equal(String(e.stack).includes(key), false);
        assert.equal(JSON.stringify(Object.assign({}, e)).includes(key), false);
      }

      // Nothing is kept on the adapter between calls.
      assert.equal(JSON.stringify(f.adapter).includes(key), false);
    }
    assert.deepEqual(Object.keys(f.adapter).sort(), ['appliesTo', 'fetchTitle', 'hostClass', 'kind', 'mode', 'type']);
    assert.equal(f.adapter.hostClass, 'patch-history');
  });
}

test('orbis fetchTitle with the real page and answer: key from data-loadparams, facts from the sample', async () => {
  const title = {...ps4Title, titleId: 'CUSA07399'};
  const http = fakeHttp([reply(200, orbisSamplePage.split('<key>').join(TOKEN_KEY)), reply(200, JSON.stringify(orbisSample))]);
  const r = await orbis.fetchTitle({...orbisSource, url: 'https://orbispatches.com'}, http, title);
  assert.deepEqual(r, {patches: parseOrbisPatches(orbisSample)});
  assert.equal(r.patches.length, 4);
  assert.equal(http.calls[0].url, 'https://orbispatches.com/CUSA07399');
  assert.equal(http.calls[1].url, 'https://orbispatches.com/api/internal/loadpatches');
  assert.deepEqual(http.calls[1].opts.headers, POST_HEADERS);
  assert.equal(http.calls[1].opts.body, JSON.stringify({titleid: 'CUSA07399', key: TOKEN_KEY}));
  assert.equal(JSON.stringify(r).includes(TOKEN_KEY), false);

  // The fixture as stored has a placeholder where the key was: that is "no page key".
  const e = await rejection(orbis.fetchTitle(orbisSource, fakeHttp([reply(200, orbisSamplePage)]), title));
  assert.ok(e instanceof SourceFormatError);
  assert.equal(e.message, 'no page key');
});

test('prospero fetchTitle with the real page and answer: key from data-key, facts from the sample', async () => {
  const http = fakeHttp([reply(200, prosperoSamplePage.split('<key>').join(TOKEN_KEY)), reply(200, JSON.stringify(prosperoSample))]);
  const r = await prospero.fetchTitle({...prosperoSource, url: 'https://prosperopatches.com'}, http, ps5Title);
  assert.deepEqual(r, {patches: parseProsperoPatches(prosperoSample)});
  assert.equal(r.patches.length, 3);
  assert.equal(http.calls[0].url, 'https://prosperopatches.com/PPSA21704');
  assert.equal(http.calls[1].url, 'https://prosperopatches.com/api/internal/loadpatches');
  assert.equal(http.calls[1].opts.body, JSON.stringify({titleid: 'PPSA21704', key: TOKEN_KEY}));
  assert.equal(JSON.stringify(r).includes(TOKEN_KEY), false);
});

test('orbis fetchTitle: notes that echo the page key are dropped, the patch stays', async () => {
  const echo = {success: true, patches: [
    {is_latest: true, version: '01.02', filesize: '1.5GB', creation_date: '2020-06-03', changelog_preview: 'Ref ' + TOKEN_KEY + ' fixed', changelog_charcount: 40},
    {is_latest: false, version: '01.01', changelog_preview: 'Bug fixes.', changelog_charcount: 10}]};
  const http = fakeHttp([reply(200, ps4Page.split(PAGE_KEY).join(TOKEN_KEY)), reply(200, JSON.stringify(echo))]);
  const r = await orbis.fetchTitle(orbisSource, http, ps4Title);
  assert.deepEqual(r, {patches: [
    patch('01.02', null, true, {size: '1.5 GB', date: '2020-06-03', notesChars: 40}),
    patch('01.01', null, false, {notes: 'Bug fixes.', notesChars: 10})]});
});

test('sony fetchTitle requests the version file of the title', async () => {
  const xml = '<x><package content_ver="01.056.000" system_ver="0x13400002" manifest_url="https://m.example.invalid/x"/></x>';
  const http = fakeHttp([reply(200, xml)]);
  const r = await sony.fetchTitle(sonySource, http, ps5Title);
  assert.deepEqual(r, {patches: [patch('01.056.000', '13.40', true)]});
  assert.equal(http.calls.length, 1);
  assert.equal(http.calls[0].method, 'GET');
  assert.equal(http.calls[0].url, ps5Title.versionFileUri);
  assert.equal(http.calls[0].opts.maxBytes, 1048576);
  assert.equal(JSON.stringify(r).includes('http'), false);
});

test('sony fetchTitle: 404 means no patches; other answers fail the source', async () => {
  assert.deepEqual(await sony.fetchTitle(sonySource, fakeHttp([reply(404, '<Error/>')]), ps5Title), {patches: []});

  let e = await rejection(sony.fetchTitle(sonySource, fakeHttp([reply(403, '<Error/>')]), ps5Title));
  assert.ok(e instanceof SourceFormatError);
  assert.equal(e.message, 'status 403');

  e = await rejection(sony.fetchTitle(sonySource, fakeHttp([reply(200, '<html>https://secret.example.invalid</html>')]), ps5Title));
  assert.ok(e instanceof SourceFormatError);
  assert.equal(e.message.includes('http'), false);
  assert.equal(e.message.includes('<'), false);

  const transport = new HttpError('dead-host', 'skipped version.example.invalid: it failed earlier in this run');
  assert.equal(await rejection(sony.fetchTitle(sonySource, fakeHttp([transport]), ps5Title)), transport);
});

test('sony fetchTitle: a title without a version file is not requested', async () => {
  const http = fakeHttp([]);
  assert.deepEqual(await sony.fetchTitle(sonySource, http, ps4Title), {patches: []});
  assert.equal(http.calls.length, 0);
});

test('index: the ten adapters keyed by type with the right mode and kind', async () => {
  const {adapters} = await import('../app/src/core/sources/index.js');
  const expected = {
    'blackbox-v2': ['catalog', 'store'],
    'fpkgi-json': ['catalog', 'store'],
    'overdrive-release': ['title', 'store'],
    'wordpress-search': ['title', 'store'],
    'prospero-history': ['title', 'official'],
    'orbis-history': ['title', 'official'],
    'sony-version-xml': ['title', 'official'],
    'updatecrazy-notes': ['title', 'notes'],
    'mp1st-notes': ['title', 'notes'],
    'listing-crawl': ['title', 'store'],
  };
  assert.deepEqual(Object.keys(adapters).sort(), Object.keys(expected).sort());
  for (const type of Object.keys(expected)) {
    const adapter = adapters[type];
    assert.equal(adapter.type, type);
    assert.equal(adapter.mode, expected[type][0]);
    assert.equal(adapter.kind, expected[type][1]);
    if (adapter.mode === 'catalog') {
      assert.equal(typeof adapter.fetchCatalog, 'function');
    } else {
      assert.equal(typeof adapter.fetchTitle, 'function');
      assert.equal(typeof adapter.appliesTo, 'function');
    }
  }
  assert.equal(adapters['prospero-history'], prospero);
  assert.equal(adapters['orbis-history'], orbis);
  assert.equal(adapters['sony-version-xml'], sony);
});

test('index and store agree: every known source type has an adapter and every default source too', async () => {
  const {adapters} = await import('../app/src/core/sources/index.js');
  const {defaultSources} = await import('../app/src/core/store.js');
  for (const source of defaultSources()) assert.equal(typeof adapters[source.type], 'object', source.type);
  // One official patch-history source per platform, so each installed title is asked about at one site only.
  const ps5 = defaultSources().filter(source => adapters[source.type].kind === 'official' && adapters[source.type].appliesTo(ps5Title) && source.enabled);
  const ps4 = defaultSources().filter(source => adapters[source.type].kind === 'official' && adapters[source.type].appliesTo(ps4Title) && source.enabled);
  assert.deepEqual(ps5.map(source => source.id), ['official-prospero']);
  assert.deepEqual(ps4.map(source => source.id), ['official-orbis']);
});
