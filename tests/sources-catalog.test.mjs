// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {SourceFormatError} from '../app/src/core/formats.js';
import * as blackboxModule from '../app/src/core/sources/blackbox.js';
import * as fpkgiModule from '../app/src/core/sources/fpkgi.js';
import {parseBlackboxCatalog, blackbox} from '../app/src/core/sources/blackbox.js';
import {parseFpkgi, fpkgi} from '../app/src/core/sources/fpkgi.js';

const fixtureText = readFileSync(new URL('./fixtures/fpkgi-sample.json', import.meta.url), 'utf8');

const bb = {revision: 53, schemaVersion: 1, releases: [
  {titleId: 'PPSA21704', region: 'EUR', version: '01.052', format: 'PKG', url: 'https://x/y', filename: 'a.pkg', sha256: 'ab'},
  {titleId: 'PPSA21704', region: 'EUR', version: null, format: 'exFAT', url: 'https://x/z'},
  {titleId: 'PPSA21704', region: 'EUR', version: '01.052', format: 'PKG', url: 'https://other'},
  {titleId: 'PPSA00002', version: 'v01.000', format: 'FFPFSC'}]};

// Fake of the Task 5 client: records calls, answers from a queue-less single reply.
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

const bbSource = {id: 'bb', type: 'blackbox-v2', enabled: true, url: 'https://catalog.example.invalid/v2.json', intervalMinutes: 720};
const fpSource = {id: 'fp', type: 'fpkgi-json', enabled: true, url: 'https://list.example.invalid/GAMES.json', intervalMinutes: 720};

test('modules export exactly the agreed names', () => {
  assert.deepEqual(Object.keys(blackboxModule).sort(), ['blackbox', 'parseBlackboxCatalog']);
  assert.deepEqual(Object.keys(fpkgiModule).sort(), ['fpkgi', 'parseFpkgi']);
});

test('adapter descriptors', () => {
  assert.equal(blackbox.type, 'blackbox-v2');
  assert.equal(blackbox.mode, 'catalog');
  assert.equal(blackbox.kind, 'store');
  assert.equal(typeof blackbox.fetchCatalog, 'function');
  assert.equal(fpkgi.type, 'fpkgi-json');
  assert.equal(fpkgi.mode, 'catalog');
  assert.equal(fpkgi.kind, 'store');
  assert.equal(typeof fpkgi.fetchCatalog, 'function');
});

test('parseBlackboxCatalog keeps wanted titles, drops link fields, dedupes', () => {
  const r = parseBlackboxCatalog(bb, new Set(['PPSA21704']));
  assert.deepEqual(r, {PPSA21704: [{version: '01.052', format: 'PKG', region: 'EUR', note: null}, {version: null, format: 'exFAT', region: 'EUR', note: null}]});
  assert.equal(JSON.stringify(r).includes('http'), false);
});

test('parseBlackboxCatalog rejects wrong shapes', () => {
  assert.throws(() => parseBlackboxCatalog({releases: 'x'}, new Set()), SourceFormatError);
  assert.throws(() => parseBlackboxCatalog('<html>', new Set()), SourceFormatError);
  for (const bad of [null, undefined, 5, [], {}, {releases: null}, {releases: {}}, {error: 'x'}]) {
    assert.throws(() => parseBlackboxCatalog(bad, new Set(['PPSA21704'])), SourceFormatError, JSON.stringify(bad));
  }
});

test('parseBlackboxCatalog: non-empty list without one usable title ID is a format error', () => {
  const renamed = {releases: [{title_id: 'PPSA21704', version: '01.000', format: 'PKG'}, {id: 1}]};
  assert.throws(() => parseBlackboxCatalog(renamed, new Set(['PPSA21704'])), SourceFormatError);
  assert.throws(() => parseBlackboxCatalog({releases: ['a', 1, null]}, new Set(['PPSA21704'])), SourceFormatError);
});

test('parseBlackboxCatalog: empty list and no wanted titles give an empty result', () => {
  assert.deepEqual(parseBlackboxCatalog({releases: []}, new Set(['PPSA21704'])), {});
  assert.deepEqual(parseBlackboxCatalog(bb, new Set()), {});
  assert.deepEqual(parseBlackboxCatalog(bb, new Set(['PPSA99999'])), {});
});

test('parseBlackboxCatalog: version kept as written, empty or not a version becomes null, odd entries skipped', () => {
  const json = {releases: [
    {titleId: 'PPSA00002', region: 'USA', version: 'v01.002', format: 'FFPFSC', title: 'Game™', description: 'see https://example.invalid/page', cover: 'https://example.invalid/c.png', hero: 'https://example.invalid/h.png'},
    {titleId: 'PPSA00002', region: null, version: '', format: 'exFAT'},
    {titleId: 'PPSA00002', version: '01.018', format: 'binary'},
    {titleId: 'PPSA00002', region: 'ASIA', version: 'Latest', format: 'pkg'},
    {titleId: 'PPSA00002', region: 7, version: 1.05, format: 3},
    null,
    'text',
    42,
    {version: '09.000', format: 'PKG'},
    {titleId: 12345, version: '09.000', format: 'PKG'},
  ]};
  const r = parseBlackboxCatalog(json, new Set(['PPSA00002']));
  assert.deepEqual(r, {PPSA00002: [
    {version: 'v01.002', format: 'FFPFSC', region: 'USA', note: null},
    {version: null, format: 'exFAT', region: null, note: null},
    {version: '01.018', format: null, region: null, note: null},
    {version: null, format: 'PKG', region: 'ASIA', note: null},
    {version: null, format: null, region: null, note: null},
  ]});
  assert.equal(JSON.stringify(r).includes('http'), false);
});

test('parseBlackboxCatalog: a link placed in a kept field does not survive', () => {
  const json = {releases: [
    {titleId: 'PPSA00002', region: 'https://example.invalid/r', version: 'http://example.invalid/v', format: 'https://example.invalid/f.pkg'},
  ]};
  const r = parseBlackboxCatalog(json, new Set(['PPSA00002']));
  assert.deepEqual(r, {PPSA00002: [{version: null, format: null, region: null, note: null}]});
  assert.equal(JSON.stringify(r).includes('http'), false);

  // without a scheme separator, in any letter case
  const sly = {releases: [
    {titleId: 'PPSA00002', region: 'www.example.invalid', version: 'see HTTP page', format: 'PKG'},
    {titleId: 'PPSA00002', region: 'EUR', version: 'get it at http example', format: 'PKG'},
  ]};
  const r2 = parseBlackboxCatalog(sly, new Set(['PPSA00002']));
  assert.deepEqual(r2, {PPSA00002: [
    {version: null, format: 'PKG', region: null, note: null},
    {version: null, format: 'PKG', region: 'EUR', note: null},
  ]});
  assert.equal(/http|www\./i.test(JSON.stringify(r2)), false);
});

test('a link or secret without a scheme does not survive in a kept field either', () => {
  const sly = [
    {region: 'mega.nz/file/AbCdEf#k3y', version: '1fichier.com/?abc'},
    {region: 'EUR', version: 'magnet:?xt=urn'},
    {region: 'pw: hunter2', version: '01.00 pw hunter2'},
    {region: 'eur', version: ' v01.010 '},
  ];
  const want = [
    {version: null, format: 'PKG', region: null, note: null},
    {version: null, format: 'PKG', region: 'EUR', note: null},
    {version: 'v01.010', format: 'PKG', region: 'EUR', note: null},
  ];
  const fromBlackbox = parseBlackboxCatalog({releases: sly.map(entry => ({titleId: 'PPSA00002', format: 'pkg', ...entry}))}, new Set(['PPSA00002']));
  assert.deepEqual(fromBlackbox, {PPSA00002: want});
  const data = {};
  sly.forEach((entry, i) => { data['https://h.example.invalid/' + i + '.pkg'] = {title_id: 'PPSA00002', ...entry}; });
  const fromFpkgi = parseFpkgi({DATA: data}, new Set(['PPSA00002']));
  assert.deepEqual(fromFpkgi, {PPSA00002: want});
  for (const dump of [JSON.stringify(fromBlackbox), JSON.stringify(fromFpkgi)]) {
    assert.equal(/mega|fichier|magnet|hunter|AbCdEf|k3y|example/i.test(dump), false, dump);
  }
});

test('title IDs match whatever letter case or padding the catalog uses', () => {
  const want = {PPSA00002: [{version: '01.000', format: 'PKG', region: null, note: null}]};
  assert.deepEqual(parseBlackboxCatalog({releases: [{titleId: ' ppsa00002 ', version: '01.000', format: 'PKG'}]}, new Set(['PPSA00002'])), want);
  assert.deepEqual(parseFpkgi({DATA: {'https://h/a.pkg': {title_id: 'ppsa00002', version: '01.000'}}}, new Set(['PPSA00002'])), want);
});

test('parseFpkgi: plan example', () => {
  const json = {DATA: {'https://h/a.pkg': {title_id: 'CUSA90002', region: 'EUR', version: '01.01', name: 'x'}}};
  const r = parseFpkgi(json, new Set(['CUSA90002']));
  assert.deepEqual(r, {CUSA90002: [{version: '01.01', format: 'PKG', region: 'EUR', note: null}]});
  assert.equal(JSON.stringify(r).includes('http'), false);
});

test('parseFpkgi: fixture file, wanted titles only, entry keys never stored', () => {
  const r = parseFpkgi(JSON.parse(fixtureText), new Set(['CUSA90002', 'CUSA11111', 'CUSA00000']));
  assert.deepEqual(r, {
    CUSA90002: [
      {version: '01.00', format: 'PKG', region: 'EUR', note: null},
      {version: '01.01', format: 'PKG', region: 'EUR', note: null},
    ],
    CUSA11111: [{version: null, format: 'PKG', region: 'USA', note: null}],
  });
  const out = JSON.stringify(r);
  assert.equal(out.includes('http'), false);
  assert.equal(out.includes('example.invalid'), false);
  assert.equal(out.includes('.pkg'), false);
});

test('parseFpkgi rejects wrong shapes', () => {
  for (const bad of ['<html>', null, undefined, 3, [], {}, {DATA: null}, {DATA: []}, {DATA: 'x'}, {data: {}}]) {
    assert.throws(() => parseFpkgi(bad, new Set(['CUSA90002'])), SourceFormatError, JSON.stringify(bad));
  }
  // entries present, none with a usable title ID
  assert.throws(() => parseFpkgi({DATA: {'https://h/a.pkg': {titleId: 'CUSA90002'}, 'https://h/b.pkg': null}}, new Set(['CUSA90002'])), SourceFormatError);
});

test('parseFpkgi: empty DATA is an empty result, odd entries skipped', () => {
  assert.deepEqual(parseFpkgi({DATA: {}}, new Set(['CUSA90002'])), {});
  const json = {DATA: {
    'https://h/a.pkg': {title_id: 'CUSA90002', region: '', version: 1.01},
    'https://h/b.pkg': 'text',
    'https://h/c.pkg': null,
    'https://h/d.pkg': {region: 'EUR', version: '01.00'},
    'https://h/e.pkg': {title_id: 'CUSA90002', region: 'https://h/region', version: 'https://h/version'},
  }};
  const r = parseFpkgi(json, new Set(['CUSA90002']));
  assert.deepEqual(r, {CUSA90002: [{version: null, format: 'PKG', region: null, note: null}]});
  assert.equal(JSON.stringify(r).includes('http'), false);
});

const adapters = [
  {
    name: 'blackbox',
    adapter: blackbox,
    source: bbSource,
    body: JSON.stringify(bb),
    wanted: new Set(['PPSA21704']),
    byTitle: {PPSA21704: [{version: '01.052', format: 'PKG', region: 'EUR', note: null}, {version: null, format: 'exFAT', region: 'EUR', note: null}]},
    wrongShape: JSON.stringify({DATA: {}}),
  },
  {
    name: 'fpkgi',
    adapter: fpkgi,
    source: fpSource,
    body: fixtureText,
    wanted: new Set(['CUSA11111']),
    byTitle: {CUSA11111: [{version: null, format: 'PKG', region: 'USA', note: null}]},
    wrongShape: JSON.stringify({releases: []}),
  },
];

for (const a of adapters) {
  test(`${a.name} adapter: 200 valid gives etag and byTitle, asks for the catalog URL with a 4 MiB cap`, async () => {
    const http = fakeHttp({status: 200, headers: {etag: '"rev-53"'}, text: a.body});
    const r = await a.adapter.fetchCatalog(a.source, http, null, a.wanted);
    assert.deepEqual(r, {etag: '"rev-53"', byTitle: a.byTitle});
    assert.equal(http.calls.length, 1);
    assert.equal(http.calls[0].url, a.source.url);
    assert.equal(http.calls[0].opts.maxBytes, 4194304);
    assert.equal(JSON.stringify(r).includes('http'), false);
  });

  test(`${a.name} adapter: the catalog request gets 30 s instead of the client default`, async () => {
    const http = fakeHttp({status: 200, headers: {}, text: a.body});
    await a.adapter.fetchCatalog(a.source, http, null, a.wanted);
    assert.equal(http.calls[0].opts.timeoutMs, 30000);
    const again = fakeHttp({status: 304, headers: {}, text: ''});
    await a.adapter.fetchCatalog(a.source, again, {etag: '"rev-53"'}, a.wanted);
    assert.equal(again.calls[0].opts.timeoutMs, 30000);
  });

  test(`${a.name} adapter: no If-None-Match without a previous etag`, async () => {
    for (const prev of [null, undefined, {}, {etag: null}, {etag: ''}]) {
      const http = fakeHttp({status: 200, headers: {}, text: a.body});
      const r = await a.adapter.fetchCatalog(a.source, http, prev, a.wanted);
      const headers = http.calls[0].opts.headers || {};
      assert.equal('If-None-Match' in headers, false);
      assert.equal(r.etag, null, 'missing etag header gives null');
    }
  });

  test(`${a.name} adapter: sends If-None-Match when prev.etag is set; 304 gives notModified`, async () => {
    const http = fakeHttp({status: 304, headers: {etag: '"rev-53"'}, text: ''});
    const r = await a.adapter.fetchCatalog(a.source, http, {etag: '"rev-53"'}, a.wanted);
    assert.deepEqual(r, {notModified: true});
    assert.equal(http.calls[0].opts.headers['If-None-Match'], '"rev-53"');
    assert.equal(http.calls[0].opts.maxBytes, 4194304);
  });

  test(`${a.name} adapter: an etag header that is not plain text or looks like a link is dropped`, async () => {
    for (const etag of [42, '', '   ', 'https://example.invalid/tag', '"https://example.invalid/tag"', '"mega.nz/file"', 'W/"a b"']) {
      const http = fakeHttp({status: 200, headers: {etag}, text: a.body});
      const r = await a.adapter.fetchCatalog(a.source, http, null, a.wanted);
      assert.equal(r.etag, null, String(etag));
    }
    const noHeaders = fakeHttp({status: 200, text: a.body});
    assert.equal((await a.adapter.fetchCatalog(a.source, noHeaders, null, a.wanted)).etag, null);
  });

  test(`${a.name} adapter: previous etag but 200 gives the new catalog`, async () => {
    const http = fakeHttp({status: 200, headers: {etag: '"rev-54"'}, text: a.body});
    const r = await a.adapter.fetchCatalog(a.source, http, {etag: '"rev-53"'}, a.wanted);
    assert.deepEqual(r, {etag: '"rev-54"', byTitle: a.byTitle});
  });

  test(`${a.name} adapter: 200 with an HTML body rejects SourceFormatError and leaks nothing of the body`, async () => {
    const http = fakeHttp({status: 200, headers: {}, text: '<html>'});
    await assert.rejects(a.adapter.fetchCatalog(a.source, http, null, a.wanted), SourceFormatError);

    const page = fakeHttp({status: 200, headers: {}, text: 'https://challenge.example.invalid/verify <html><a href="https://challenge.example.invalid/x">go</a></html>'});
    await assert.rejects(a.adapter.fetchCatalog(a.source, page, null, a.wanted), (e) => {
      assert.ok(e instanceof SourceFormatError);
      assert.equal(/http|example\.invalid|href/i.test(e.message), false, e.message);
      return true;
    });
  });

  test(`${a.name} adapter: 200 with JSON of another shape rejects SourceFormatError`, async () => {
    for (const text of [a.wrongShape, '[]', 'null', '"text"', '{"error":"nope"}', '']) {
      const http = fakeHttp({status: 200, headers: {}, text});
      await assert.rejects(a.adapter.fetchCatalog(a.source, http, null, a.wanted), SourceFormatError, text);
    }
  });

  test(`${a.name} adapter: 403 rejects SourceFormatError with the status in the message`, async () => {
    for (const status of [403, 404, 429, 500, 503, 204, 301]) {
      const http = fakeHttp({status, headers: {}, text: '<html><a href="https://challenge.example.invalid/x">blocked</a></html>'});
      await assert.rejects(a.adapter.fetchCatalog(a.source, http, null, a.wanted), (e) => {
        assert.ok(e instanceof SourceFormatError);
        assert.ok(e.message.includes(String(status)), e.message);
        assert.equal(/example\.invalid|href|:\/\//i.test(e.message), false, e.message);
        return true;
      });
    }
  });

  test(`${a.name} adapter: a transport error from http passes through untouched`, async () => {
    class HttpError extends Error {}
    const boom = new HttpError('timeout');
    const http = fakeHttp(boom);
    await assert.rejects(a.adapter.fetchCatalog(a.source, http, {etag: '"rev-53"'}, a.wanted), (e) => {
      assert.equal(e, boom);
      assert.equal(e instanceof SourceFormatError, false);
      return true;
    });
  });
}
