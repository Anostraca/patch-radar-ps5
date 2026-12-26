// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {SourceFormatError} from '../app/src/core/formats.js';
import * as overdriveModule from '../app/src/core/sources/overdrive.js';
import * as wordpressModule from '../app/src/core/sources/wordpress.js';
import {parseOverdriveReleases, overdrive} from '../app/src/core/sources/overdrive.js';
import {parseWordpressPosts, wordpress} from '../app/src/core/sources/wordpress.js';

const od = [
  {format: 'exfat', version: '', category: 'game', label: '', url: 'https://a', filename: 'P.exfat'},
  {format: 'binary', version: '', category: 'game', label: 'USA 12.xx Base - Gofile', url: 'https://b'},
  {format: 'binary', version: '', category: 'game', label: 'USA 12.xx Base - 1fichier part 2', url: 'https://c'},
  {format: 'pkg', version: 'v01.011', category: 'game', label: 'EUR v01.011', url: 'https://d'},
  {format: 'pkg', version: '', category: 'dlc', label: 'DLC pack', url: 'https://e'}];

const posts = [{title: {rendered: 'KCD 2'}, content: {rendered:
  '<p>PPSA21704 – EUR (v01.052) <a href="https://l/1">Link</a></p><p>PPSA21704 – EUR (v01.052) (FPKG)</p><p>PPSA21704 – EUR (v01.041) (exFAT)</p><p>PPSA99999 – USA (v09.000)</p><p>PPSA21704 – EUR (Backport 9.xx) (v01.041) (FPKG)</p>'}}];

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

function post(html, title) {
  return {title: {rendered: title === undefined ? 'Some game' : title}, content: {rendered: html}};
}

const title = {titleId: 'PPSA21704', platform: 'ps5', name: 'KCD 2', installedVersion: '01.041'};
const odSource = {id: 'od', type: 'overdrive-release', enabled: true, url: 'https://repo.example.invalid/releases/{titleId}.json', intervalMinutes: 720};
const wpSource = {id: 'wp', type: 'wordpress-search', enabled: true, url: 'https://blog.example.invalid/wp-json/wp/v2/posts?search={titleId}&per_page=5', intervalMinutes: 720};

test('modules export exactly the agreed names', () => {
  assert.deepEqual(Object.keys(overdriveModule).sort(), ['overdrive', 'parseOverdriveReleases']);
  // stripTags is shared with the other WordPress adapter (updatecrazy.js).
  assert.deepEqual(Object.keys(wordpressModule).sort(), ['parseWordpressPosts', 'stripTags', 'wordpress']);
});

test('adapter descriptors', () => {
  assert.equal(overdrive.type, 'overdrive-release');
  assert.equal(overdrive.mode, 'title');
  assert.equal(overdrive.kind, 'store');
  assert.equal(overdrive.appliesTo(title), true);
  assert.equal(overdrive.appliesTo({...title, platform: 'ps4', titleId: 'CUSA00001'}), true);
  assert.equal(typeof overdrive.fetchTitle, 'function');
  assert.equal(wordpress.type, 'wordpress-search');
  assert.equal(wordpress.mode, 'title');
  assert.equal(wordpress.kind, 'store');
  assert.equal(wordpress.appliesTo(title), true);
  assert.equal(wordpress.appliesTo({...title, platform: 'ps4', titleId: 'CUSA00001'}), true);
  assert.equal(typeof wordpress.fetchTitle, 'function');
});

// ---------- Overdrive parser ----------

test('parseOverdriveReleases: plan example', () => {
  const r = parseOverdriveReleases(od);
  assert.deepEqual(r, [
    {version: null, format: 'exFAT', region: null, note: null},
    {version: null, format: null, region: 'USA', note: 'FW 12.xx'},
    {version: 'v01.011', format: 'PKG', region: 'EUR', note: null}]);
  assert.equal(JSON.stringify(r).includes('http'), false);
});

test('parseOverdriveReleases rejects wrong shapes', () => {
  assert.throws(() => parseOverdriveReleases({error: 'x'}), SourceFormatError);
  for (const bad of [null, undefined, 5, '<html>', {}, {releases: []}]) {
    assert.throws(() => parseOverdriveReleases(bad), SourceFormatError, JSON.stringify(bad));
  }
});

test('parseOverdriveReleases: an entry with the extra fields of the padrino list gives the same fixed fields, no link', () => {
  const r = parseOverdriveReleases([
    {id: 'a1', format: 'binary', filename: 'x.bin', url: 'https://host.example/a', requiresBrowser: true, version: '', category: 'game', provider: 'Host', source: 'feed', flow: 'browser',
      label: 'USA Game v1.05 exFAT https://host.example/b', record: 'r', sizeBytes: null, browserUrl: 'https://host.example/c', platform: 'ps5', volume: 1, swap: true, titleId: 'PPSA00001'},
    {id: 'a2', format: 'pkg', url: 'https://host.example/d', version: '01.31', category: 'game', label: 'EUR', health: {status: 404}, unavailableReason: 'gone, see https://host.example/e'},
  ]);
  assert.deepEqual(r, [
    {version: 'v1.05', format: 'exFAT', region: 'USA', note: null},
    {version: '01.31', format: 'PKG', region: 'EUR', note: null},
  ]);
});

test('parseOverdriveReleases: empty list is an empty result', () => {
  assert.deepEqual(parseOverdriveReleases([]), []);
});

test('parseOverdriveReleases: non-empty list without one recognisable entry is a format error', () => {
  assert.throws(() => parseOverdriveReleases(['a', 'b']), SourceFormatError);
  assert.throws(() => parseOverdriveReleases([null, 5, []]), SourceFormatError);
  assert.throws(() => parseOverdriveReleases([{message: 'moved', url: 'https://elsewhere'}]), SourceFormatError);
});

test('parseOverdriveReleases: odd entries are skipped next to good ones', () => {
  const r = parseOverdriveReleases([null, 'x', 7, [], {other: 1}, {format: 'pkg', version: '01.000', category: 'game', label: ''}]);
  assert.deepEqual(r, [{version: '01.000', format: 'PKG', region: null, note: null}]);
});

test('parseOverdriveReleases: category filter', () => {
  const entry = (category) => ({format: 'pkg', version: '01.000', category, label: ''});
  const kept = [{version: '01.000', format: 'PKG', region: null, note: null}];
  for (const category of ['game', 'update', 'patch', 'Game', ' UPDATE ', '', null, undefined]) {
    assert.deepEqual(parseOverdriveReleases([entry(category)]), kept, String(category));
  }
  for (const category of ['dlc', 'theme', 'tool', 'homebrew']) {
    assert.deepEqual(parseOverdriveReleases([entry(category)]), [], category);
  }
});

test('parseOverdriveReleases: version from the field, else a v-prefixed one in the label', () => {
  const one = (version, label) => parseOverdriveReleases([{format: 'pkg', version, category: 'game', label}])[0];
  assert.equal(one('01.052', '').version, '01.052');
  assert.equal(one(' v01.052 ', '').version, 'v01.052');
  assert.equal(one('', 'EUR v01.011 Update - Gofile').version, 'v01.011');
  assert.equal(one('', 'EUR V1.05').version, 'V1.05');
  assert.equal(one('Latest', 'USA v02.000').version, 'v02.000');
  assert.equal(one('01.052', 'EUR v01.011').version, '01.052');
  // A bare number in a label is not a game version: only v-prefixed ones count.
  assert.equal(one('', 'USA 1.05 Base').version, null);
  // A firmware hint is never a game version.
  assert.equal(one('', 'USA 12.xx Base').version, null);
  assert.equal(one('12.xx', 'USA v12.xx Base').version, null);
  assert.equal(one(null, undefined).version, null);
  assert.equal(one(105, {}).version, null);
});

test('parseOverdriveReleases: region is the first label word when it is a known region', () => {
  const one = (label) => parseOverdriveReleases([{format: 'pkg', version: '', category: 'game', label}])[0];
  for (const region of ['USA', 'EUR', 'JPN', 'ASIA', 'UK']) {
    assert.equal(one(region + ' Base').region, region);
  }
  assert.equal(one('eur base').region, 'EUR');
  assert.equal(one('  USA').region, 'USA');
  assert.equal(one('Base USA').region, null);
  assert.equal(one('EURO Base').region, null);
  assert.equal(one('').region, null);
});

test('parseOverdriveReleases: firmware hint becomes the note', () => {
  const one = (label) => parseOverdriveReleases([{format: 'pkg', version: '', category: 'game', label}])[0];
  assert.equal(one('USA 12.xx Base - Gofile').note, 'FW 12.xx');
  assert.equal(one('9.xx backport').note, 'FW 9.xx');
  assert.equal(one('EUR 4.XX').note, 'FW 4.xx');
  assert.equal(one('EUR v01.011').note, null);
  assert.equal(one('USA 123.xx').note, null);
});

test('parseOverdriveReleases: unknown format is null, known ones are normalised', () => {
  const one = (format) => parseOverdriveReleases([{format, version: '01.000', category: 'game', label: ''}])[0];
  assert.equal(one('binary').format, null);
  assert.equal(one('exfat').format, 'exFAT');
  assert.equal(one('PKG').format, 'PKG');
  assert.equal(one('ffpkg').format, 'FFPKG');
  assert.equal(one(undefined).format, null);
});

test('parseOverdriveReleases: an entry without a known format takes a format word of its label', () => {
  const one = (format, label) => parseOverdriveReleases([{format, version: '', category: 'game', label}])[0].format;
  assert.equal(one('binary', 'Fpkg - Host'), 'PKG');
  assert.equal(one('binary', 'EUR exFAT 1.05 Base - Host'), 'exFAT');
  assert.equal(one('binary', 'USA 9.xx Base FFPFSC - Host'), 'FFPFSC');
  assert.equal(one('binary', 'EUR 9.xx BackPort 5.xx ZIP 7.xx - Host'), 'Archive');
  assert.equal(one('binary', 'EUR 9.xx Base RAR #2 - Host'), 'Archive');
  assert.equal(one('binary', 'Folder dump - Host'), 'Folder');
  assert.equal(one(undefined, 'PKG (Host)'), 'PKG');
  // A package or image word wins over an archive word, in either order.
  assert.equal(one('binary', 'RAR exFAT Base'), 'exFAT');
  assert.equal(one('binary', 'exFAT/RAR Base'), 'exFAT');
  assert.equal(one('binary', 'RAR/exFAT Base'), 'exFAT');
  // The entry's own format is not overruled by the label.
  assert.equal(one('exfat', 'Fpkg - Host'), 'exFAT');
  // No format word, or one inside a longer word, a file name or a host name: nothing.
  assert.equal(one('binary', 'USA 12.xx Base - Host'), null);
  assert.equal(one('binary', 'Pkgs - Host'), null);
  assert.equal(one('binary', 'base.rar - Host'), null);
  assert.equal(one('binary', 'USA Base - pkg-host'), null);
  assert.equal(one('binary', 'USA Base - host-zip part 2'), null);
  assert.equal(one('binary', ''), null);
});

test('parseOverdriveReleases: many entries differing only by host or part collapse to one', () => {
  const list = [{format: 'exfat', version: '', category: 'game', label: '', url: 'https://h0/x', browserUrl: 'https://h0/b', filename: 'P.exfat'}];
  const hosts = ['Gofile', '1fichier', 'Akirabox', 'Vikingfile', 'Buzzheavier'];
  for (let i = 0; i < 37; i++) {
    list.push({
      id: 'e' + i, format: 'binary', filename: 'PPSA21704.part' + i + '.rar', url: 'https://h' + i + '/f', browserUrl: 'https://h' + i + '/b',
      sizeBytes: 1000 + i, version: '', category: 'game', provider: 'p', source: 's',
      label: 'USA 12.xx Base - ' + hosts[i % hosts.length] + ' part ' + i, volume: i, archivePassword: 'pw', record: 'r',
    });
  }
  list.push({format: 'pkg', version: '', category: 'game', label: 'EUR v01.011 - Gofile', url: 'https://h/z'});
  const r = parseOverdriveReleases(list);
  assert.deepEqual(r, [
    {version: null, format: 'exFAT', region: null, note: null},
    {version: null, format: null, region: 'USA', note: 'FW 12.xx'},
    {version: 'v01.011', format: 'PKG', region: 'EUR', note: null}]);
});

test('parseOverdriveReleases: only the four Release fields come out, no link survives', () => {
  const r = parseOverdriveReleases([
    {format: 'pkg', version: 'https://x/v01.000', category: 'game', label: 'USA 12.xx https://x/y v01.020', url: 'https://x', browserUrl: 'https://y', filename: 'https://z/a.pkg', archivePassword: 'www.site.example'},
    {format: 'https://f', version: '01.000 www.site.example', category: 'game', label: 'http://only'},
    {format: 'pkg', version: '1.0 see ftp://host/a', category: 'game', label: ''}]);
  for (const release of r) assert.deepEqual(Object.keys(release), ['version', 'format', 'region', 'note']);
  const dump = JSON.stringify(r);
  assert.equal(dump.includes('http'), false);
  assert.equal(/:\/\/|www\./i.test(dump), false);
  assert.deepEqual(r[0], {version: 'v01.020', format: 'PKG', region: 'USA', note: 'FW 12.xx'});
});

test('parseOverdriveReleases: a link or secret without a scheme does not survive either', () => {
  const r = parseOverdriveReleases([
    {format: 'pkg', version: '1fichier.com/?abc', category: 'game', label: 'mega.nz/file/AbCdEf#k3y'},
    {format: 'pkg', version: 'magnet:?xt=urn', category: 'game', label: 'pw: hunter2'},
    {format: 'pkg', version: '01.00 pw hunter2', category: 'game', label: 'EUR 9.xx key AbCdEf'},
    {format: 'pkg', version: 'Latest', category: 'game', label: 'usa'}]);
  assert.deepEqual(r, [
    {version: null, format: 'PKG', region: null, note: null},
    {version: null, format: 'PKG', region: 'EUR', note: 'FW 9.xx'},
    {version: null, format: 'PKG', region: 'USA', note: null}]);
  assert.equal(/mega|fichier|magnet|hunter|AbCdEf|k3y/i.test(JSON.stringify(r)), false);
});

// ---------- WordPress parser ----------

test('parseWordpressPosts: plan example', () => {
  const r = parseWordpressPosts(posts, 'PPSA21704');
  assert.deepEqual(r, [
    {version: 'v01.052', format: null, region: 'EUR', note: null},
    {version: 'v01.052', format: 'PKG', region: 'EUR', note: null},
    {version: 'v01.041', format: 'exFAT', region: 'EUR', note: null},
    {version: 'v01.041', format: 'PKG', region: 'EUR', note: 'Backport 9.xx'}]);
  assert.equal(JSON.stringify(r).includes('http'), false);
});

test('parseWordpressPosts: empty list and wrong shapes', () => {
  assert.deepEqual(parseWordpressPosts([], 'PPSA21704'), []);
  assert.throws(() => parseWordpressPosts({code: 'rest_forbidden'}, 'PPSA21704'), SourceFormatError);
  for (const bad of [null, undefined, 5, '<html>', {}]) {
    assert.throws(() => parseWordpressPosts(bad, 'PPSA21704'), SourceFormatError, JSON.stringify(bad));
  }
});

test('parseWordpressPosts: non-empty list without one post-shaped entry is a format error', () => {
  assert.throws(() => parseWordpressPosts(['a'], 'PPSA21704'), SourceFormatError);
  assert.throws(() => parseWordpressPosts([{id: 1, link: 'https://blog/x'}], 'PPSA21704'), SourceFormatError);
  assert.throws(() => parseWordpressPosts([{title: 'PPSA21704 (v01.000)', content: 'x'}], 'PPSA21704'), SourceFormatError);
});

test('parseWordpressPosts: odd entries are skipped next to good ones', () => {
  const r = parseWordpressPosts([null, 'x', {id: 1}, post('PPSA21704 – USA (v01.000)')], 'PPSA21704');
  assert.deepEqual(r, [{version: 'v01.000', format: null, region: 'USA', note: null}]);
});

test('parseWordpressPosts: posts that do not mention the title give nothing', () => {
  assert.deepEqual(parseWordpressPosts([post('<p>PPSA99999 – USA (v09.000) (FPKG)</p>')], 'PPSA21704'), []);
  assert.deepEqual(parseWordpressPosts([post('<p>No ids here (v01.000)</p>')], 'PPSA21704'), []);
});

test('parseWordpressPosts: real-looking text, en dash as entity, non-ASCII after the links', () => {
  const html = '<h3><strong>PPSA21704 &#8211; EUR (v01.052)</strong></h3>'
    + '<p>Link Download : <a href="https://host1.example/abc">Mediafire</a> &#8211; <a href="https://host2.example/def">1File</a></p>'
    + '<h3>PPSA21704 &ndash; EUR (v01.052) (FPKG)</h3>'
    + '<p>Link Download : <a href="https://host1.example/ghi">Akia</a></p>'
    + '<h3>PPSA21704 – EUR (Arabic) (v01.052) (FPKG)</h3>'
    + '<p>Link Download : <a href="https://host3.example/jkl">Vik</a> ملاحظة: اللغة العربية ™ 日本語</p>'
    + '<p>Also see PPSA01234 &#8211; USA (v03.000) (FPKG)</p>';
  const r = parseWordpressPosts([post(html, 'Kingdom Come: Deliverance II &#8211; PS5')], 'PPSA21704');
  assert.deepEqual(r, [
    {version: 'v01.052', format: null, region: 'EUR', note: null},
    {version: 'v01.052', format: 'PKG', region: 'EUR', note: null},
    {version: 'v01.052', format: 'PKG', region: 'EUR', note: 'Arabic'}]);
  assert.equal(JSON.stringify(r).includes('http'), false);
});

test('parseWordpressPosts: title text is scanned too, and several posts are merged and deduped', () => {
  const r = parseWordpressPosts([
    post('<p>nothing</p>', 'Game PPSA21704 &#8211; USA (v01.010)'),
    post('<p>PPSA21704 – USA (v01.010)</p><p>PPSA21704 – JPN (v01.020) (exfat)</p>'),
  ], 'PPSA21704');
  assert.deepEqual(r, [
    {version: 'v01.010', format: null, region: 'USA', note: null},
    {version: 'v01.020', format: 'exFAT', region: 'JPN', note: null}]);
});

test('parseWordpressPosts: groups without a version give a release with version null; a bare mention is skipped', () => {
  const html = '<p>PPSA21704 – EUR (FPKG)</p><p>PPSA21704 – EUR (Backport 9.xx)</p><p>PPSA21704 – EUR</p><p>PPSA21704 – EUR (12.xx)</p><p>PPSA21704 – EUR ()</p>';
  assert.deepEqual(parseWordpressPosts([post(html)], 'PPSA21704'), [
    {version: null, format: 'PKG', region: 'EUR', note: null},
    {version: null, format: null, region: 'EUR', note: 'Backport 9.xx'},
    {version: null, format: null, region: 'EUR', note: '12.xx'}]);
});

test('parseWordpressPosts: only a v-prefixed group is the game version', () => {
  const one = (text, id) => parseWordpressPosts([post(text)], id === undefined ? 'PPSA21704' : id);
  // PS4 posts carry firmware numbers in brackets: never a game version.
  const both = one('CUSA07399 – EUR (5.05) (v01.01) (FPKG)', 'CUSA07399');
  assert.equal(both.length, 1);
  assert.equal(both[0].version, 'v01.01');
  assert.equal(both[0].note.includes('5.05'), true);
  assert.deepEqual(both, [{version: 'v01.01', format: 'PKG', region: 'EUR', note: '5.05'}]);
  assert.deepEqual(one('CUSA07399 – USA (9.00)', 'CUSA07399'), [{version: null, format: null, region: 'USA', note: '9.00'}]);
  assert.deepEqual(one('PPSA21704 – EUR (1.05)'), [{version: null, format: null, region: 'EUR', note: '1.05'}]);
  assert.deepEqual(one('PPSA21704 – EUR (01.052.000)'), [{version: null, format: null, region: 'EUR', note: '01.052.000'}]);
  // Kept as written, upper-case V included.
  assert.deepEqual(one('PPSA21704 – EUR (V01.052)'), [{version: 'V01.052', format: null, region: 'EUR', note: null}]);
  assert.equal(one('PPSA21704 – EUR (V1.05)')[0].version, 'V1.05');
  // One space after the v is allowed; it is dropped so the version still parses downstream.
  assert.deepEqual(one('PPSA21704 – EUR (v 1.05)'), [{version: 'v1.05', format: null, region: 'EUR', note: null}]);
  // A v that is not followed by a version is a note.
  assert.deepEqual(one('PPSA21704 – EUR (v12.xx)'), [{version: null, format: null, region: 'EUR', note: 'v12.xx'}]);
  assert.deepEqual(one('PPSA21704 – EUR (vv1.05)'), [{version: null, format: null, region: 'EUR', note: 'vv1.05'}]);
  assert.deepEqual(one('PPSA21704 – EUR (Version 1.05)'), [{version: null, format: null, region: 'EUR', note: 'Version 1.05'}]);
  // The first v-prefixed group wins; a later one is a note.
  assert.deepEqual(one('PPSA21704 – EUR (v01.000) (v02.000)'), [{version: 'v01.000', format: null, region: 'EUR', note: 'v02.000'}]);
});

test('parseWordpressPosts: groups of the next title ID are never taken', () => {
  const html = '<p>PPSA21704 – EUR</p><p>PPSA99999 – USA (v09.000) (FPKG)</p>';
  assert.deepEqual(parseWordpressPosts([post(html)], 'PPSA21704'), []);
  const ps4 = '<p>PPSA21704 – EUR</p><p>CUSA12345 – USA (v09.000)</p>';
  assert.deepEqual(parseWordpressPosts([post(ps4)], 'PPSA21704'), []);
});

test('parseWordpressPosts: groups further than 120 characters away are not taken', () => {
  const near = 'PPSA21704 – EUR ' + 'x'.repeat(80) + ' (v01.000)';
  assert.deepEqual(parseWordpressPosts([post(near)], 'PPSA21704'), [{version: 'v01.000', format: null, region: 'EUR', note: null}]);
  const far = 'PPSA21704 – EUR ' + 'x'.repeat(130) + ' (v01.000)';
  assert.deepEqual(parseWordpressPosts([post(far)], 'PPSA21704'), []);
  // Markup between the ID and its groups does not count towards the distance.
  const markup = 'PPSA21704 –' + '<span class="a-long-class-name" style="color:#ff0000">'.repeat(5) + ' EUR ' + '</span>'.repeat(5) + '(v01.000)';
  assert.deepEqual(parseWordpressPosts([post(markup)], 'PPSA21704'), [{version: 'v01.000', format: null, region: 'EUR', note: null}]);
});

test('parseWordpressPosts: only the run of groups right after the ID counts', () => {
  const html = '<p>PPSA21704 – EUR (v01.052) (FPKG) Link Download (Mirror) (v09.999) (exFAT)</p>';
  assert.deepEqual(parseWordpressPosts([post(html)], 'PPSA21704'), [{version: 'v01.052', format: 'PKG', region: 'EUR', note: null}]);
});

test('parseWordpressPosts: region is the word after the dash when known, else null', () => {
  const one = (text) => parseWordpressPosts([post(text)], 'PPSA21704')[0];
  for (const region of ['USA', 'EUR', 'JPN', 'ASIA', 'UK']) {
    assert.equal(one('PPSA21704 – ' + region + ' (v01.000)').region, region);
  }
  assert.equal(one('PPSA21704 - usa (v01.000)').region, 'USA');
  assert.equal(one('PPSA21704 &#8212; EUR (v01.000)').region, 'EUR');
  assert.equal(one('PPSA21704 – Mars (v01.000)').region, null);
  assert.equal(one('PPSA21704 (v01.000)').region, null);
  assert.equal(one('PPSA21704 EUR (v01.000)').region, null);
});

test('parseWordpressPosts: a size in brackets is a note, not a version', () => {
  const r = parseWordpressPosts([post('PPSA21704 – EUR (45.3 GB) (v01.000)')], 'PPSA21704');
  assert.deepEqual(r, [{version: 'v01.000', format: null, region: 'EUR', note: '45.3 GB'}]);
  assert.deepEqual(parseWordpressPosts([post('PPSA21704 – EUR (45.3 GB)')], 'PPSA21704'),
    [{version: null, format: null, region: 'EUR', note: '45.3 GB'}]);
  assert.deepEqual(parseWordpressPosts([post('PPSA21704 – EUR (v45.3 GB)')], 'PPSA21704'),
    [{version: null, format: null, region: 'EUR', note: 'v45.3 GB'}]);
});

test('parseWordpressPosts: several other groups are joined into one note', () => {
  const r = parseWordpressPosts([post('PPSA21704 – EUR (Arabic) (v01.000) (Backport 9.xx) (FPKG) ()')], 'PPSA21704');
  assert.deepEqual(r, [{version: 'v01.000', format: 'PKG', region: 'EUR', note: 'Arabic, Backport 9.xx'}]);
});

test('parseWordpressPosts: notes are short plain text; links, secrets and long text are dropped', () => {
  const one = (text) => parseWordpressPosts([post(text)], 'PPSA21704');
  assert.deepEqual(one('PPSA21704 – EUR (v01.000) (Arabic / BackPort)'),
    [{version: 'v01.000', format: null, region: 'EUR', note: 'Arabic / BackPort'}]);
  assert.deepEqual(one('PPSA21704 – EUR (v01.000) (FW 9.xx / FW 4.xx)'),
    [{version: 'v01.000', format: null, region: 'EUR', note: 'FW 9.xx / FW 4.xx'}]);
  for (const bad of ['pw: hunter2', 'pw hunter2', 'Password hunter2', 'key AbCdEf', 'mega.nz', '1fichier.com/?abc', 'magnet:?xt=urn',
    'link below', 'mega.nz/file/AbCdEf#k3y', '\u0420\u0443\u0441\u0441\u043a\u0438\u0439', 'x'.repeat(41)]) {
    assert.deepEqual(one('PPSA21704 – EUR (v01.000) (' + bad + ')'), [{version: 'v01.000', format: null, region: 'EUR', note: null}], bad);
    // Such a group alone does not make a listing.
    assert.deepEqual(one('PPSA21704 – EUR (' + bad + ')'), [], bad);
  }
});

test('parseWordpressPosts: joined notes stay within the note limit; a group that does not fit is left out', () => {
  const r = parseWordpressPosts([post('PPSA21704 – EUR (Arabic and English) (Backport 9.xx) (Language pack two) (v01.000) (DLC)')], 'PPSA21704');
  assert.deepEqual(r, [{version: 'v01.000', format: null, region: 'EUR', note: 'Arabic and English, Backport 9.xx, DLC'}]);
  assert.equal(r[0].note.length <= 40, true);
});

test('parseWordpressPosts: text after the version in its group becomes a note, or drops the group', () => {
  const one = (text) => parseWordpressPosts([post(text)], 'PPSA21704');
  assert.deepEqual(one('PPSA21704 – EUR (v1.05 + DLC)'), [{version: 'v1.05', format: null, region: 'EUR', note: '+ DLC'}]);
  assert.deepEqual(one('PPSA21704 – EUR (Arabic) (v 1.05 Fix) (FPKG)'), [{version: 'v1.05', format: 'PKG', region: 'EUR', note: 'Arabic, Fix'}]);
  // A version group that also carries a link or a secret is dropped whole.
  assert.deepEqual(one('PPSA21704 – EUR (v1.05 pw hunter2)'), []);
  assert.deepEqual(one('PPSA21704 – EUR (v1.05 mega.nz/x) (FPKG)'), [{version: null, format: 'PKG', region: 'EUR', note: null}]);
  assert.deepEqual(one('PPSA21704 – EUR (v1.05 magnet:?xt=urn) (v1.06)'), [{version: 'v1.06', format: null, region: 'EUR', note: null}]);
});

test('parseWordpressPosts: title ID must stand alone and may be given in lower case', () => {
  assert.deepEqual(parseWordpressPosts([post('XPPSA21704 – EUR (v01.000) PPSA217045 – EUR (v01.000)')], 'PPSA21704'), []);
  assert.deepEqual(parseWordpressPosts([post('EP4139-PPSA21704_00-KCD2 – EUR (v01.000)')], 'ppsa21704'),
    [{version: 'v01.000', format: null, region: null, note: null}]);
});

test('parseWordpressPosts: a title ID that is not one gives nothing and does not throw', () => {
  for (const bad of ['', null, undefined, 5, '.*', 'PPSA', '(v']) {
    assert.deepEqual(parseWordpressPosts([post('PPSA21704 – EUR (v01.000) (v02.000)')], bad), [], String(bad));
  }
});

test('parseWordpressPosts: script and style blocks and comments are not text', () => {
  const html = '<script>var x = "PPSA21704 – EUR (v09.000)";</script><style>.a{content:"PPSA21704 – EUR (v08.000)"}</style>'
    + '<!-- PPSA21704 – EUR (v07.000) --><p>PPSA21704 – EUR (v01.000)</p>';
  assert.deepEqual(parseWordpressPosts([post(html)], 'PPSA21704'), [{version: 'v01.000', format: null, region: 'EUR', note: null}]);
});

test('parseWordpressPosts: markup that never closes is cut, and a hostile body does not stall', () => {
  const open = (tail) => parseWordpressPosts([post('<p>PPSA21704 – EUR (v01.000)</p>' + tail)], 'PPSA21704');
  const kept = [{version: 'v01.000', format: null, region: 'EUR', note: null}];
  assert.deepEqual(open('<script>PPSA21704 – EUR (v09.000)'), kept);
  assert.deepEqual(open('<STYLE>PPSA21704 – EUR (v09.000)'), kept);
  assert.deepEqual(open('<!-- PPSA21704 – EUR (v09.000)'), kept);
  assert.deepEqual(open('<a href="PPSA21704 – EUR (v09.000)'), kept);
  const started = Date.now();
  assert.deepEqual(open('<'.repeat(1000000)), kept);
  assert.deepEqual(open('<script '.repeat(100000)), kept);
  assert.deepEqual(open('<!--'.repeat(200000)), kept);
  assert.deepEqual(open('('.repeat(1000000)), kept);
  assert.equal(Date.now() - started < 2000, true);
});

test('parseWordpressPosts: no link survives, whatever the markup looks like', () => {
  const html = '<p>PPSA21704 – EUR (v01.000) (https://host.example/a) (FPKG)</p>'
    + '<p>PPSA21704 – USA (v01.010) (www.host.example) (see host.example/file)</p>'
    + '<p>PPSA21704 – JPN (v01.020 http://host.example/b)</p>'
    + '<p>PPSA21704 – UK (v01.030) <a href="https://host.example/c">https://host.example/c</a> (exFAT)</p>'
    + '<p>PPSA21704 – ASIA (v01.040) <a href="https://host.example/d (FPKG)</p>';
  const r = parseWordpressPosts([post(html, 'T <a href="https://host.example/t">PPSA21704</a>')], 'PPSA21704');
  for (const release of r) assert.deepEqual(Object.keys(release), ['version', 'format', 'region', 'note']);
  const dump = JSON.stringify(r);
  assert.equal(dump.includes('http'), false);
  assert.equal(/:\/\/|www\.|host\.example/i.test(dump), false);
  assert.deepEqual(r, [
    {version: 'v01.000', format: 'PKG', region: 'EUR', note: null},
    {version: 'v01.010', format: null, region: 'USA', note: null},
    {version: 'v01.030', format: null, region: 'UK', note: null},
    {version: 'v01.040', format: null, region: 'ASIA', note: null}]);
});

// ---------- Adapters ----------

const adapters = [
  {name: 'overdrive', adapter: overdrive, source: odSource, okBody: JSON.stringify(od),
    okReleases: [
      {version: null, format: 'exFAT', region: null, note: null},
      {version: null, format: null, region: 'USA', note: 'FW 12.xx'},
      {version: 'v01.011', format: 'PKG', region: 'EUR', note: null}],
    wantUrl: 'https://repo.example.invalid/releases/PPSA21704.json',
    otherShapes: ['{"error":"x"}', '"text"', '5', 'null', '["a"]'], notFoundFails: false},
  {name: 'wordpress', adapter: wordpress, source: wpSource, okBody: JSON.stringify(posts),
    okReleases: [
      {version: 'v01.052', format: null, region: 'EUR', note: null},
      {version: 'v01.052', format: 'PKG', region: 'EUR', note: null},
      {version: 'v01.041', format: 'exFAT', region: 'EUR', note: null},
      {version: 'v01.041', format: 'PKG', region: 'EUR', note: 'Backport 9.xx'}],
    wantUrl: 'https://blog.example.invalid/wp-json/wp/v2/posts?search=PPSA21704&per_page=5',
    otherShapes: ['{"code":"rest_forbidden"}', '"text"', '5', 'null', '["a"]'], notFoundFails: true},
];

test('overdrive adapter: 404 means not listed (no file for this title)', async () => {
  const http = fakeHttp({status: 404, headers: {}, text: '<html>Not Found</html>'});
  assert.deepEqual(await overdrive.fetchTitle(odSource, http, title), {releases: []});
});

test('wordpress adapter: 404 fails the source (the search route is gone; no hits is 200 with an empty list)', async () => {
  const http = fakeHttp({status: 404, headers: {}, text: '{"code":"rest_no_route","message":"see https://blog.example.invalid/help"}'});
  await assert.rejects(wordpress.fetchTitle(wpSource, http, title), (e) => {
    assert.equal(e instanceof SourceFormatError, true);
    assert.equal(e.message, 'status 404');
    return true;
  });
  assert.deepEqual(await wordpress.fetchTitle(wpSource, fakeHttp({status: 200, headers: {}, text: '[]'}), title), {releases: []});
});

for (const a of adapters) {
  test(`${a.name} adapter: 200 gives releases; URL has {titleId} replaced; 1 MiB cap`, async () => {
    const http = fakeHttp({status: 200, headers: {'content-type': 'application/json'}, text: a.okBody});
    const r = await a.adapter.fetchTitle(a.source, http, title);
    assert.deepEqual(r, {releases: a.okReleases});
    assert.equal(http.calls.length, 1);
    assert.equal(http.calls[0].url, a.wantUrl);
    assert.equal(http.calls[0].opts.maxBytes, 1048576);
    assert.equal(JSON.stringify(r).includes('http'), false);
    assert.equal(a.source.url.includes('{titleId}'), true, 'source is not modified');
  });

  test(`${a.name} adapter: every {titleId} in the URL is replaced`, async () => {
    const http = fakeHttp({status: 200, headers: {}, text: '[]'});
    await a.adapter.fetchTitle({...a.source, url: 'https://x.example.invalid/{titleId}/{titleId}.json'}, http, {...title, titleId: 'CUSA00001'});
    assert.equal(http.calls[0].url, 'https://x.example.invalid/CUSA00001/CUSA00001.json');
  });

  test(`${a.name} adapter: 200 with an empty JSON list means not listed`, async () => {
    const http = fakeHttp({status: 200, headers: {}, text: '[]'});
    assert.deepEqual(await a.adapter.fetchTitle(a.source, http, title), {releases: []});
  });

  test(`${a.name} adapter: 200 with an HTML body rejects SourceFormatError and leaks nothing of the body`, async () => {
    const page = fakeHttp({status: 200, headers: {'content-type': 'text/html'}, text: '<!DOCTYPE html><html><a href="https://challenge.example/x">Just a moment...</a></html>'});
    await assert.rejects(a.adapter.fetchTitle(a.source, page, title), (e) => {
      assert.equal(e instanceof SourceFormatError, true);
      assert.equal(e.message, 'answer is not JSON');
      assert.equal(/http|challenge|moment|</i.test(e.message), false);
      return true;
    });
  });

  test(`${a.name} adapter: 200 with JSON of another shape rejects SourceFormatError`, async () => {
    for (const text of a.otherShapes) {
      const http = fakeHttp({status: 200, headers: {}, text});
      await assert.rejects(a.adapter.fetchTitle(a.source, http, title), (e) => {
        assert.equal(e instanceof SourceFormatError, true, text);
        assert.equal(/http/i.test(e.message), false);
        return true;
      });
    }
  });

  test(`${a.name} adapter: 403, 429 and 5xx reject SourceFormatError with the status in the message`, async () => {
    for (const status of [403, 429, 500, 502, 503, 301, 204, 304].concat(a.notFoundFails ? [404] : [])) {
      const http = fakeHttp({status, headers: {}, text: '<html><a href="https://blocked.example/why">blocked</a></html>'});
      await assert.rejects(a.adapter.fetchTitle(a.source, http, title), (e) => {
        assert.equal(e instanceof SourceFormatError, true, String(status));
        assert.equal(e.message, 'status ' + status);
        return true;
      });
    }
  });

  test(`${a.name} adapter: transport errors pass through untouched`, async () => {
    class HttpError extends Error {}
    const boom = new HttpError('timeout');
    const http = fakeHttp(boom);
    await assert.rejects(a.adapter.fetchTitle(a.source, http, title), (e) => {
      assert.equal(e, boom);
      assert.equal(e instanceof SourceFormatError, false);
      return true;
    });
  });
}
