// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import * as formats from '../app/src/core/formats.js';
import {
  normalizeFormat, dedupeReleases, SourceFormatError,
  cleanVersion, cleanRegion, cleanNote, cleanEtag, cleanFirmware, cleanSize, cleanDate, cleanPatchNotes, cleanCount,
} from '../app/src/core/formats.js';

test('formats.js exports exactly the agreed names', () => {
  assert.deepEqual(Object.keys(formats).sort(), [
    'SourceFormatError', 'cleanCount', 'cleanDate', 'cleanEtag', 'cleanFirmware', 'cleanNote', 'cleanPatchNotes', 'cleanRegion',
    'cleanSize', 'cleanVersion', 'dedupeReleases', 'normalizeFormat']);
});

test('normalizeFormat maps known names', () => {
  for (const [i, o] of [['pkg', 'PKG'], ['FPKG', 'PKG'], ['ffpkg', 'FFPKG'], ['exfat', 'exFAT'], ['exFAT', 'exFAT'], ['ffpfs', 'FFPFSC'], ['FFPFSC', 'FFPFSC'], ['folder', 'Folder'], ['rar', 'Archive'], ['7z', 'Archive'], ['binary', null], ['', null], [null, null]]) {
    assert.equal(normalizeFormat(i), o, `normalizeFormat(${JSON.stringify(i)})`);
  }
});

test('normalizeFormat ignores case and surrounding spaces, never throws on odd input', () => {
  assert.equal(normalizeFormat(' PKG '), 'PKG');
  assert.equal(normalizeFormat('ExFat'), 'exFAT');
  assert.equal(normalizeFormat('ZIP'), 'Archive');
  for (const odd of [undefined, 0, 7, true, {}, [], ['pkg'], 'https://example.invalid/a.pkg', 'toString', '__proto__', 'constructor']) {
    assert.equal(normalizeFormat(odd), null, `normalizeFormat(${String(odd)})`);
  }
});

test('dedupeReleases keeps the first of each version+format+region+note, in input order', () => {
  const a = {version: '01.052', format: 'PKG', region: 'EUR', note: null};
  const b = {version: null, format: 'exFAT', region: 'EUR', note: null};
  const list = [
    a,
    b,
    {version: '01.052', format: 'PKG', region: 'EUR', note: null},
    {version: '01.052', format: 'PKG', region: 'USA', note: null},
    {version: '01.052', format: 'FFPKG', region: 'EUR', note: null},
    {version: '01.052', format: 'PKG', region: 'EUR', note: 'DLC'},
    {version: null, format: 'exFAT', region: 'EUR', note: null},
  ];
  assert.deepEqual(dedupeReleases(list), [
    a,
    b,
    {version: '01.052', format: 'PKG', region: 'USA', note: null},
    {version: '01.052', format: 'FFPKG', region: 'EUR', note: null},
    {version: '01.052', format: 'PKG', region: 'EUR', note: 'DLC'},
  ]);
  assert.equal(list.length, 7, 'input list is not changed');
});

test('dedupeReleases does not confuse null with the text "null" or merge across fields', () => {
  const list = [
    {version: null, format: 'PKG', region: null, note: null},
    {version: 'null', format: 'PKG', region: null, note: null},
    {version: 'a', format: null, region: 'b', note: null},
    {version: 'a', format: null, region: null, note: 'b'},
  ];
  assert.deepEqual(dedupeReleases(list), list);
});

test('dedupeReleases treats a missing field like null and handles empty or bad input', () => {
  assert.deepEqual(dedupeReleases([]), []);
  assert.deepEqual(dedupeReleases(null), []);
  assert.deepEqual(dedupeReleases(undefined), []);
  const first = {version: '1.00', format: 'PKG', region: null, note: null};
  assert.deepEqual(dedupeReleases([first, {version: '1.00', format: 'PKG'}]), [first]);
});

test('SourceFormatError is an Error with its own name', () => {
  const e = new SourceFormatError('bad shape');
  assert.ok(e instanceof Error);
  assert.ok(e instanceof SourceFormatError);
  assert.equal(e.message, 'bad shape');
  assert.equal(e.name, 'SourceFormatError');
});

// ---------- Field cleaners: the one place that decides what text may be kept ----------

const NOT_TEXT = [null, undefined, 0, 7, 1.05, true, {}, [], ['01.00']];

test('cleanVersion keeps a plain version, trimmed, with an optional leading v', () => {
  for (const [i, o] of [['01.052', '01.052'], [' v01.052 ', 'v01.052'], ['V1.05', 'V1.05'], ['01.052.000', '01.052.000'],
    ['01.052.000.001', '01.052.000.001'], ['1.0', '1.0']]) {
    assert.equal(cleanVersion(i), o, JSON.stringify(i));
  }
});

test('cleanVersion drops links, words and anything that is not only a version', () => {
  for (const bad of ['1fichier.com/?abc', 'magnet:?xt=urn', 'Latest', '', '   ', 'v', '12.xx', 'v12.xx', 'abc 1.02', 'v1.05 + DLC',
    'https://x/v01.000', '01.000 www.site.example', '1.0 see ftp://host/a', '1.05 //198.51.100.1/a', '1.2.3.4.5', '01.052.', '1.2345', 'vv1.05',
    'v 1.05', '1.05\n2.00', ...NOT_TEXT]) {
    assert.equal(cleanVersion(bad), null, JSON.stringify(bad));
  }
});

test('cleanRegion keeps 2 to 8 letters, upper-cased', () => {
  for (const [i, o] of [['EUR', 'EUR'], ['usa', 'USA'], [' Asia ', 'ASIA'], ['UK', 'UK'], ['abcdefgh', 'ABCDEFGH']]) {
    assert.equal(cleanRegion(i), o, JSON.stringify(i));
  }
  for (const bad of ['mega.nz/file/AbCdEf#k3y', 'https://example.invalid/r', 'www.example.invalid', 'E', 'abcdefghi', 'EU R', 'EUR1', 'EU-R', '',
    '  ', 'EUR\nUSA', ...NOT_TEXT]) {
    assert.equal(cleanRegion(bad), null, JSON.stringify(bad));
  }
});

test('cleanNote keeps short plain notes, with whitespace collapsed', () => {
  for (const [i, o] of [['Arabic / BackPort', 'Arabic / BackPort'], ['FW 9.xx / FW 4.xx', 'FW 9.xx / FW 4.xx'], ['FW 12.xx', 'FW 12.xx'],
    ['  Backport   9.xx ', 'Backport 9.xx'], ['Arabic,\tBackport 9.xx', 'Arabic, Backport 9.xx'], ['45.3 GB', '45.3 GB'], ['v12.xx', 'v12.xx'],
    ['01.052.000', '01.052.000'], ['Version 1.05', 'Version 1.05'], ['DLC (2) + fix_1', 'DLC (2) + fix_1'], ['Keyboard, Unlinked', 'Keyboard, Unlinked'],
    ['Bypass', 'Bypass'], ['x'.repeat(40), 'x'.repeat(40)]]) {
    assert.equal(cleanNote(i), o, JSON.stringify(i));
  }
});

test('cleanNote drops links, secrets, odd characters and long text', () => {
  for (const bad of ['pw: hunter2', 'pw hunter2', 'PW hunter2', 'pass 1234', 'Password abc', 'key AbCd', 'KEY-AbCd', 'link in bio', 'magnet', 'pw_hunter2',
    'pw123', 'mega.nz', 'see mega.nz/file', '1fichier.com', 't.me/abc', 'www.host.example', 'host.example/file', 'https://host.example/a', 'a://b',
    'x'.repeat(41), 'Arabic, Backport 9.xx, Fix 1.05, Language pack 2', '', '   ', 'caf\u00e9', '\u65e5\u672c\u8a9e', 'a;b', 'a#b', 'a?b', 'a=b', 'a@b',
    'a:b', 'a&b', 'a%2Fb', ...NOT_TEXT]) {
    assert.equal(cleanNote(bad), null, JSON.stringify(bad));
  }
});

test('cleanNote drops a dotted quad, with or without a path', () => {
  for (const bad of ['1.2.3.4', '198.51.100.1/a', 'see 192.0.2.20', 'FW 9.xx 198.51.100.1', '198.51.100.1/file (2)', 'x198.51.100.1', '001.002.003.004']) {
    assert.equal(cleanNote(bad), null, JSON.stringify(bad));
  }
  // Three groups are a version, not an address.
  for (const ok of ['01.052.000', 'Fix 1.05.2', '1.2 3.4']) assert.equal(cleanNote(ok), ok);
});

test('cleanEtag keeps a short quoted tag only', () => {
  for (const ok of ['"rev-53"', 'W/"0123abcdef"', '"5f3c-1a2b"', '"AbC+/=_-"']) assert.equal(cleanEtag(ok), ok);
  assert.equal(cleanEtag('  "rev-53" '), '"rev-53"');
  for (const bad of ['https://example.invalid/tag', '"https://example.invalid/tag"', '"mega.nz"', 'rev-53', '""', '', '   ', '"a b"', '"a"b"',
    '"' + 'a'.repeat(129) + '"', 42, null, undefined, {}]) {
    assert.equal(cleanEtag(bad), null, JSON.stringify(bad));
  }
});

test('cleanFirmware keeps dotted numbers only', () => {
  for (const [i, o] of [['13.40.00.02', '13.40.00.02'], ['6.20', '6.20'], [' 09.00 ', '09.00']]) assert.equal(cleanFirmware(i), o);
  for (const bad of ['', '13', '13.xx', 'fw 13.40', '13.40 see http://x', 'http://x.example.invalid', '1.2.3.4.5', '1234.5', ...NOT_TEXT]) {
    assert.equal(cleanFirmware(bad), null, JSON.stringify(bad));
  }
});

test('cleanSize gives "<number> <unit>" with one space, or null', () => {
  for (const [i, o] of [['140.3 GB', '140.3 GB'], ['705.6MB', '705.6 MB'], ['705MB', '705 MB'], [' 3.9  gb ', '3.9 GB'], ['512 kb', '512 KB'],
    ['1.25 TB', '1.25 TB'], ['0.5 Mb', '0.5 MB']]) {
    assert.equal(cleanSize(i), o, JSON.stringify(i));
  }
  for (const bad of ['', 'GB', '140.3', '140.3 GiB', '12 B', '12 bytes', '1,5 GB', '-1 GB', '1.2.3 GB', '.5 GB', '5. GB', '1e3 GB', '12 GB extra',
    'about 12 GB', '12 GB https://x.example.invalid', '1234567890 GB', 1, 705.6, ...NOT_TEXT]) {
    assert.equal(cleanSize(bad), null, JSON.stringify(bad));
  }
});

test('cleanDate gives YYYY-MM-DD only, checked by ranges', () => {
  for (const [i, o] of [['2026-06-25 20:05:32', '2026-06-25'], ['2019-01-18', '2019-01-18'], [' 2020-06-03 ', '2020-06-03'],
    ['2024-02-29', '2024-02-29'], ['2025-12-31T23:59:59Z', '2025-12-31'], ['2000-01-01 00:00', '2000-01-01']]) {
    assert.equal(cleanDate(i), o, JSON.stringify(i));
  }
  for (const bad of ['', '2026-13-01', '2026-00-10', '2026-06-00', '2026-06-31', '2025-02-29', '2100-02-29', '1999-12-31', '2026-6-5', '26-06-25',
    '25.06.2026', '06/25/2026', '2026-06-25x', '2026-06-25 see http://x', '2026-06-25-01', '20260625', 'Last updated 5 months ago', 1750000000,
    ...NOT_TEXT]) {
    assert.equal(cleanDate(bad), null, JSON.stringify(bad));
  }
});

test('cleanPatchNotes gives a plain, link-free preview of at most 200 characters', () => {
  assert.equal(cleanPatchNotes('Bug fixes.'), 'Bug fixes.');
  assert.equal(cleanPatchNotes('- Fixed an issue in which player wouldn&#039;t be able to access\n\t\t- Fixed an issue'),
    "- Fixed an issue in which player wouldn't be able to access - Fixed an issue");
  assert.equal(cleanPatchNotes('A &amp; B &quot;C&quot; &lt;D&gt; &#33; &#x41;&#X42; &apos;'), 'A & B "C" <D> ! AB &apos;');
  // Decoded once: an escaped entity stays text.
  assert.equal(cleanPatchNotes('&amp;lt;b&amp;gt; &amp;#039;'), '&lt;b&gt; &#039;');
  // Control and other non-printable characters go; text beyond Latin becomes "?".
  assert.equal(cleanPatchNotes('a\u0000b\u0007c\u007fd\u0085e\u00adf'), 'abcdef');
  assert.equal(cleanPatchNotes('caf\u00e9 \u0141\u00f3d\u017a \u65e5\u672c \u2122 \ud83d\ude00!'), 'caf\u00e9 \u0141\u00f3d\u017a ?? ? ?!');
  assert.equal(cleanPatchNotes('x &#26085;&#x1F600;&#0;&#7; y'), 'x ?? y');
  assert.equal(cleanPatchNotes('a\u00a0\u00a0b \r\n c'), 'a b c');
  // Cut, never longer than 200.
  const long = cleanPatchNotes('word '.repeat(100));
  assert.equal(long.length <= 200, true);
  assert.equal(long, 'word '.repeat(40).trim());
  assert.equal(cleanPatchNotes('x'.repeat(500)), 'x'.repeat(200));
});

test('cleanPatchNotes replaces a link or host with [link] and keeps the rest, also one hidden by entities or past the cut', () => {
  for (const [bad, good] of [
    ['see https://host.example/notes', 'see [link]'],
    ['see www.host.example for more', 'see [link] for more'],
    ['get it at mega.nz/file now', 'get it at [link] now'],
    ['Notes: mega.nz.', 'Notes: [link]'],
    ['(see mega.nz) or mega.nz.Improved things', '(see [link] or [link] Improved things'],
    ['t.me/abc', '[link]'],
    ['host.example.com:8080/a?b=1 and more', '[link] and more'],
    ['ftp://198.51.100.1/a', '[link]'],
    ['WWW.Host.Example', '[link]'],
    ['see:HTTPS://host', '[link]'],
    ['h&#116;tps&#58;//host.example', '[link]'],
    ['h&#x74;tps&#x3a;&#x2f;&#x2f;host', '[link]'],
    ['www&#46;host', '[link]'],
    ['mega&#x2e;nz', '[link]'],
    ['Fixed crash. More on site.org/patch and mirror.net', 'Fixed crash. More on [link] and [link]'],
    ['a'.repeat(300) + ' https://host.example/late', 'a'.repeat(200)],
  ]) {
    assert.equal(cleanPatchNotes(bad), good, JSON.stringify(bad));
  }
  for (const bad of ['', '   ', '\n\t', '\u0000', ...NOT_TEXT]) assert.equal(cleanPatchNotes(bad), null, JSON.stringify(bad));
  // Ordinary prose with numbers and abbreviations is not a link.
  for (const ok of ['Ver.1.02: stability, e.g. loading (9.xx).', 'Added 4K at 60.5 fps... and more.', 'U.S. and i.e. fixes', 'v12.xx only', 'Patch 1.0.0.1 (Day 1).']) {
    assert.equal(cleanPatchNotes(ok), ok);
  }
});

test('cleanPatchNotes: a full stop without its space is a missing space, not a host', () => {
  assert.equal(cleanPatchNotes('Various bug fixes.Improved stability.Added a mode'), 'Various bug fixes. Improved stability. Added a mode');
  assert.equal(cleanPatchNotes('- Fixed crashes.- More'), '- Fixed crashes.- More');
  assert.equal(cleanPatchNotes('Mr.Smith and U.S.A. stay'), 'Mr. Smith and U.S.A. stay');
  // Lower case after the full stop too: an ordinary word is not a host ending.
  assert.equal(cleanPatchNotes('all the bugs.fixed'), 'all the bugs. fixed');
  assert.equal(cleanPatchNotes('bugs.fixed'), 'bugs. fixed');
  assert.equal(cleanPatchNotes('fixes.Improved'), 'fixes. Improved');
  assert.equal(cleanPatchNotes('better menus.improved loading'), 'better menus. improved loading');
  assert.equal(cleanPatchNotes('Fixed crashes.added modes.Improved loading.'), 'Fixed crashes. added modes. Improved loading.');
  // Versions, abbreviations and firmware hints are not sentence ends.
  for (const ok of ['Update 1.05 and v1.2.3 (v01.052.000).', 'e.g. a.m. i.e. U.S.A.', 'FW 9.xx/10.xx, v12.xx', 'No.1 mode', 'Ver.1.02']) {
    assert.equal(cleanPatchNotes(ok), ok);
  }
});

test('cleanPatchNotes: name.ending is a link for the known host endings or with a path after it', () => {
  for (const [text, clean] of [
    ['Visit example.com/patch for details', 'Visit [link] for details'],
    ['Update 1.05 adds mega.nz mirror', 'Update 1.05 adds [link] mirror'],
    ['see t.me/abc', 'see [link]'],
    ['see t.me', 'see [link]'],
    ['mirror on host.example.com now', 'mirror on [link] now'],
    ['cdn.host.example.org, or 1fichier.com!', '[link] or [link]'],
    ['host.com:8080 and x.co', '[link] and [link]'],
    ['bugs.fixed/updated', '[link]'], // a path after the full stop
    ['some.thing/else.Improved menus', '[link] Improved menus'],
    ['mega.nz.improved loading', '[link] improved loading'],
    ['all bugs.fixed,see.mega.nz', 'all [link]'],
  ]) {
    assert.equal(cleanPatchNotes(text), clean, JSON.stringify(text));
  }
  const endings = 'com net org io me to co cc ru gg ly nz tv app dev xyz site info biz link top club online store'.split(' ');
  for (const ending of endings) {
    assert.equal(cleanPatchNotes(`on host.${ending} now`), 'on [link] now', ending);
    assert.equal(cleanPatchNotes(`on host.${ending}/a/b?c now`), 'on [link] now', ending);
    assert.equal(cleanPatchNotes(`on host.${ending}. Next`), 'on [link] Next', ending);
  }
  // an ending that only starts like one, or is written as a sentence start, is ordinary text
  for (const [text, clean] of [
    ['crashes.common issues', 'crashes. common issues'],
    ['modes.Online play', 'modes. Online play'],
    ['fixes.To be continued', 'fixes. To be continued'],
    ['loading.network errors', 'loading. network errors'],
    ['save.data', 'save. data'],
  ]) {
    assert.equal(cleanPatchNotes(text), clean, JSON.stringify(text));
  }
});

test('cleanPatchNotes never returns a link mark, whatever the text', () => {
  const parts = ['http://', 'https://', 'www.', 'WwW.', '://', 'a', 'B', '.', '/', ' ', 'x.co', 'Fix.Now', '&#58;//', '&#46;', 'w', ':', '9.xx', 'bugs.fixed', 'ww', 'mega.nz'];
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  for (let round = 0; round < 3000; round++) {
    let text = '';
    const n = 1 + (next() % 9);
    for (let i = 0; i < n; i++) text += parts[next() % parts.length];
    const out = cleanPatchNotes(text);
    if (out === null) continue;
    assert.equal(/:\/\/|www\./i.test(out), false, `${JSON.stringify(text)} -> ${JSON.stringify(out)}`);
    assert.ok(out.length <= 200);
  }
});

test('cleanCount keeps a non-negative integer only', () => {
  for (const ok of [0, 10, 280, 123456]) assert.equal(cleanCount(ok), ok);
  for (const bad of [-1, 1.5, NaN, Infinity, 2 ** 53, '280', '', null, undefined, true, {}, [5]]) assert.equal(cleanCount(bad), null, String(bad));
});
