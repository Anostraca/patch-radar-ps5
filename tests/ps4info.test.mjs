// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {extractPs4Info, extractSfoInfo} from '../app/src/core/ps4info.js';

test('version and name per title, conflicting versions are unknown', () => {
  const t = 'xxCUSA90001APP_VER01.00\u0000CUSA90001TITLE_IDCUSA90001\u0000CUSA90001TITLEDreamtide\ufffd..CUSA90002APP_VER01.01zzCUSA90002APP_VER01.00';
  const r = extractPs4Info(t, ['CUSA90001', 'CUSA90002', 'CUSA19506']);
  assert.deepEqual(r.CUSA90001, {version: '01.00', name: 'Dreamtide'});
  assert.deepEqual(r.CUSA90002, {version: null, name: null}); // conflicting values → unknown
  assert.deepEqual(r.CUSA19506, {version: null, name: null});
  assert.deepEqual(Object.keys(r), ['CUSA90001', 'CUSA90002', 'CUSA19506']);
});

test('the same version seen twice is still one value', () => {
  const r = extractPs4Info('CUSA90002APP_VER01.01\u0000CUSA90002APP_VER01.01', ['CUSA90002']);
  assert.equal(r.CUSA90002.version, '01.01');
});

test('version must be two digits, dot, two digits', () => {
  const r = extractPs4Info('CUSA00001APP_VER1.00 CUSA00002APP_VERxx.yy CUSA00003APP_VER01.0', ['CUSA00001', 'CUSA00002', 'CUSA00003']);
  assert.equal(r.CUSA00001.version, null);
  assert.equal(r.CUSA00002.version, null);
  assert.equal(r.CUSA00003.version, null);
});

test('a malformed version entry does not hide a good one', () => {
  const r = extractPs4Info('CUSA00001APP_VER\u0000..CUSA00001APP_VER02.10\u0000', ['CUSA00001']);
  assert.equal(r.CUSA00001.version, '02.10');
});

test('only the asked title IDs are matched', () => {
  const r = extractPs4Info('CUSA00002APP_VER01.00\u0000CUSA00002TITLEOther\u0000', ['CUSA00001']);
  assert.deepEqual(r, {CUSA00001: {version: null, name: null}});
});

test('name skips TITLE_ID and numbered TITLE keys', () => {
  const t = 'CUSA00001TITLE_IDCUSA00001\u0000CUSA00001TITLE_00Jmeno\u0000CUSA00001TITLE01Nom\u0000CUSA00001TITLEReal Name\u0001';
  assert.equal(extractPs4Info(t, ['CUSA00001']).CUSA00001.name, 'Real Name');
});

test('name ends at a control character, U+FFFD or the end of the text', () => {
  assert.equal(extractPs4Info('CUSA00001TITLEAlpha\u0000Beta', ['CUSA00001']).CUSA00001.name, 'Alpha');
  assert.equal(extractPs4Info('CUSA00001TITLEPok\ufffd\ufffdmon', ['CUSA00001']).CUSA00001.name, 'Pok');
  assert.equal(extractPs4Info('CUSA00001TITLEGamma\u0085x', ['CUSA00001']).CUSA00001.name, 'Gamma');
  assert.equal(extractPs4Info('CUSA00001TITLEAt The End', ['CUSA00001']).CUSA00001.name, 'At The End');
});

test('name is trimmed and must be 1 to 120 characters', () => {
  assert.equal(extractPs4Info('CUSA00001TITLE  Spaced Out  \u0000', ['CUSA00001']).CUSA00001.name, 'Spaced Out');
  assert.equal(extractPs4Info('CUSA00001TITLE   \u0000', ['CUSA00001']).CUSA00001.name, null);
  assert.equal(extractPs4Info('CUSA00001TITLE\u0000', ['CUSA00001']).CUSA00001.name, null);
  assert.equal(extractPs4Info('CUSA00001TITLE', ['CUSA00001']).CUSA00001.name, null);
  assert.equal(extractPs4Info(`CUSA00001TITLE${'a'.repeat(120)}\u0000`, ['CUSA00001']).CUSA00001.name, 'a'.repeat(120));
  assert.equal(extractPs4Info(`CUSA00001TITLE${'a'.repeat(121)}\u0000`, ['CUSA00001']).CUSA00001.name, null);
});

test('non-ASCII names that survive decoding are kept', () => {
  const r = extractPs4Info('CUSA00001TITLEŌsample™ HD\u0000', ['CUSA00001']);
  assert.equal(r.CUSA00001.name, 'Ōsample™ HD');
});

test('never throws on empty or missing input', () => {
  assert.deepEqual(extractPs4Info('', ['CUSA00001']), {CUSA00001: {version: null, name: null}});
  assert.deepEqual(extractPs4Info(undefined, ['CUSA00001']), {CUSA00001: {version: null, name: null}});
  assert.deepEqual(extractPs4Info('CUSA00001APP_VER01.00', []), {});
});

// --- param.sfo -------------------------------------------------------------------------------

// Real SFO bytes: 20-byte header, 16-byte index entries, key table, data table.
// params: {KEY: number (u32) | string | [string, maxLength]}; keys are stored sorted, as in real files.
function buildSfo(params) {
  const entries = Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, value]) => {
      if (typeof value === 'number') {
        const data = Buffer.alloc(4);
        data.writeUInt32LE(value);
        return {key, format: 0x0404, length: 4, data};
      }
      const [text, maxLength] = Array.isArray(value) ? value : [value];
      const raw = Buffer.from(`${text}\0`, 'utf8');
      const data = Buffer.alloc(maxLength ?? Math.ceil(raw.length / 4) * 4);
      raw.copy(data);
      return {key, format: 0x0204, length: raw.length, data};
    });
  const keyTable = Buffer.from(entries.map(entry => `${entry.key}\0`).join(''), 'latin1');
  const keyStart = 20 + 16 * entries.length;
  const dataStart = Math.ceil((keyStart + keyTable.length) / 4) * 4;
  const out = Buffer.alloc(dataStart + entries.reduce((sum, entry) => sum + entry.data.length, 0));
  out.write('\0PSF', 0, 'latin1');
  out.writeUInt32LE(0x0101, 4);
  out.writeUInt32LE(keyStart, 8);
  out.writeUInt32LE(dataStart, 12);
  out.writeUInt32LE(entries.length, 16);
  keyTable.copy(out, keyStart);
  let keyOffset = 0;
  let dataOffset = 0;
  entries.forEach((entry, i) => {
    const at = 20 + 16 * i;
    out.writeUInt16LE(keyOffset, at);
    out.writeUInt16LE(entry.format, at + 2);
    out.writeUInt32LE(entry.length, at + 4);
    out.writeUInt32LE(entry.data.length, at + 8);
    out.writeUInt32LE(dataOffset, at + 12);
    entry.data.copy(out, dataStart + dataOffset);
    keyOffset += entry.key.length + 1;
    dataOffset += entry.data.length;
  });
  return out;
}

// What FileSystem.readFile does on the console (QuickJS utf8_decode): a valid UTF-8 sequence becomes
// its character, every other byte >= 0x80 becomes U+FFFD. perBadByte models a decoder that writes
// another number of U+FFFD per bad byte, which shifts every later character.
function lossy(bytes, perBadByte = 1) {
  const strict = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const byte = bytes[i];
    if (byte < 0x80) {
      out += String.fromCharCode(byte);
      i += 1;
      continue;
    }
    const size = byte >= 0xc2 && byte <= 0xdf ? 2 : byte >= 0xe0 && byte <= 0xef ? 3 : byte >= 0xf0 && byte <= 0xf4 ? 4 : 1;
    try {
      out += strict.decode(bytes.subarray(i, i + size));
      i += size;
    } catch {
      out += '\ufffd'.repeat(perBadByte);
      i += 1;
    }
  }
  return out;
}

// The decoder of the web platform: one U+FFFD per bad sequence, not per bad byte.
const whatwg = bytes => new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);

const PUBTOOLINFO = 'c_date=20170522,sdk_ver=04508001,st_type=digital50,img0_l0_size=22946,img0_l1_size=0,img0_sc_ksize=3072,img0_pc_ksize=1216';
const CRASH = {
  APP_TYPE: 1,
  APP_VER: ['01.00', 8],
  ATTRIBUTE: 0,
  CATEGORY: ['gd', 4],
  CONTENT_ID: ['UP0002-CUSA07399_00-CRASHNSANETRILOG', 48],
  DOWNLOAD_DATA_SIZE: 0,
  FORMAT: ['obs', 4],
  PARENTAL_LEVEL: 3,
  PUBTOOLINFO: [PUBTOOLINFO, 512],
  PUBTOOLVER: 0x02890000,
  SYSTEM_VER: 0x04508001,
  TITLE: ['Crash Bandicoot N. Sane Trilogy', 128],
  TITLE_ID: ['CUSA07399', 12],
  VERSION: ['01.00', 8],
};
const CRASH_TITLE = 'Crash Bandicoot N. Sane Trilogy';
const result = ({version, name, method}) => ({version, name, method});

test('sfo fixture: the helper writes a real SFO and the lossy text has lost index bytes', () => {
  const bytes = buildSfo(CRASH);
  assert.equal(bytes.length, 1140);
  assert.deepEqual([...bytes.subarray(0, 20)], [0, 0x50, 0x53, 0x46, 1, 1, 0, 0, 0xf4, 0, 0, 0, 0x88, 1, 0, 0, 14, 0, 0, 0]);
  assert.deepEqual([...bytes.subarray(36, 52)], [9, 0, 4, 2, 6, 0, 0, 0, 8, 0, 0, 0, 4, 0, 0, 0]); // APP_VER entry
  assert.equal(bytes.toString('latin1', 0x188 + 4, 0x188 + 9), '01.00');
  const text = lossy(bytes);
  assert.equal(text.length, bytes.length); // ASCII values only: one character per byte
  assert.equal(text.slice(0, 20).includes('\ufffd'), true); // key and data table starts
  assert.equal(text.slice(20, 244).includes('\ufffd'), true); // TITLE max length 0x80, TITLE_ID key offset 0x80
});

test('sfo: version and name by a real parse, lost bytes that are not needed do not matter', () => {
  const info = extractSfoInfo(lossy(buildSfo(CRASH)));
  assert.deepEqual(result(info), {version: '01.00', name: CRASH_TITLE, method: 'parse'});
  assert.deepEqual(info.debug.tokens, ['01.00', '01.00']);
  assert.deepEqual(info.debug.strings, [
    '01.00', 'gd', 'UP0002-CUSA07399_00-CRASHNSANETRILOG', 'obs', PUBTOOLINFO.slice(0, 40), CRASH_TITLE, 'CUSA07399', '01.00',
  ]);
  assert.deepEqual(Object.keys(info), ['version', 'name', 'method', 'debug']);
  assert.deepEqual(Object.keys(info.debug), ['tokens', 'strings']);
});

test('sfo: a plain ASCII-only file parses too', () => {
  const info = extractSfoInfo(lossy(buildSfo({APP_TYPE: 1, APP_VER: ['02.13', 8], PUBTOOLINFO: ['c_date=20200101', 64], TITLE: ['Tiny', 16], VERSION: ['01.00', 8]})));
  assert.deepEqual(result(info), {version: '02.13', name: 'Tiny', method: 'parse'});
});

test('sfo: lost offset bytes of the wanted entries fall back to the scan', () => {
  // A 128-byte value in front pushes every data offset up to TITLE to a low byte >= 0x80.
  const bytes = buildSfo({...CRASH, AAA_PAD: ['x', 128]});
  const text = lossy(bytes);
  assert.equal(text.charCodeAt(20 + 2 * 16 + 12), 0xfffd); // APP_VER data offset 0x84
  assert.deepEqual(result(extractSfoInfo(text)), {version: '01.00', name: CRASH_TITLE, method: 'scan'});
});

test('sfo: a decoder that shifts the characters falls back to the scan', () => {
  for (const decode of [bytes => lossy(bytes, 3), bytes => lossy(bytes, 2)]) {
    const text = decode(buildSfo(CRASH));
    assert.notEqual(text.length, 1140);
    const info = extractSfoInfo(text);
    assert.deepEqual(result(info), {version: '01.00', name: CRASH_TITLE, method: 'scan'});
    assert.deepEqual(info.debug.tokens, ['01.00', '01.00']);
    assert.equal(info.debug.strings.includes(CRASH_TITLE), true);
  }
});

test('sfo: the web decoder gives the same answer', () => {
  const info = extractSfoInfo(whatwg(buildSfo(CRASH)));
  assert.deepEqual({version: info.version, name: info.name}, {version: '01.00', name: CRASH_TITLE});
});

const OSAMPLE = {
  ...CRASH,
  APP_VER: ['01.03', 8],
  CONTENT_ID: ['EP9999-CUSA90003_00-SAMPLEHD00000000', 48],
  TITLE: ['Ōsample™ HD – 見本版', 128],
  TITLE_00: ['見本 試作版', 128],
  TITLE_01: ['OSAMPLE HD', 128],
  TITLE_05: ['Ōsample HD (Español)', 128],
  TITLE_ID: ['CUSA90003', 12],
};

test('sfo: non-ASCII TITLE with TITLE_00… keys, by parse and by scan', () => {
  const bytes = buildSfo(OSAMPLE);
  const parsed = extractSfoInfo(lossy(bytes));
  assert.notEqual(lossy(bytes).length, bytes.length); // multi-byte characters: text is shorter than the file
  assert.deepEqual(result(parsed), {version: '01.03', name: 'Ōsample™ HD – 見本版', method: 'parse'});
  assert.deepEqual(result(extractSfoInfo(lossy(bytes, 3))), {version: '01.03', name: 'Ōsample™ HD – 見本版', method: 'scan'});
  assert.deepEqual(parsed.debug.strings.slice(5, 9), ['Ōsample™ HD – 見本版', '見本 試作版', 'OSAMPLE HD', 'Ōsample HD (Español)']);
});

test('sfo: a patch file with TARGET_APP_VER reports APP_VER', () => {
  const bytes = buildSfo({...CRASH, APP_VER: ['01.05', 8], CATEGORY: ['gp', 4], TARGET_APP_VER: ['01.00', 8]});
  for (const decode of [lossy, bytes => lossy(bytes, 3), whatwg]) {
    const info = extractSfoInfo(decode(bytes));
    assert.equal(info.version, '01.05');
    assert.equal(info.name, CRASH_TITLE);
    assert.equal(info.debug.tokens[0], '01.05');
  }
});

test('sfo: scan gives no name when another text value may sit before TITLE', () => {
  const bytes = buildSfo({...CRASH, SERVICE_ID_ADDCONT_ADD_1: ['UP0002-CUSA01234_00', 20]});
  assert.deepEqual(result(extractSfoInfo(lossy(bytes))), {version: '01.00', name: CRASH_TITLE, method: 'parse'});
  assert.deepEqual(result(extractSfoInfo(lossy(bytes, 3))), {version: '01.00', name: null, method: 'scan'});
});

test('sfo: scan gives no name without a PUBTOOLINFO value to anchor on', () => {
  const {PUBTOOLINFO: dropped, ...rest} = CRASH;
  assert.deepEqual(result(extractSfoInfo(lossy(buildSfo(rest), 3))), {version: '01.00', name: null, method: 'scan'});
  const odd = buildSfo({...CRASH, PUBTOOLINFO: ['sdk_ver=04508001', 512]});
  assert.deepEqual(result(extractSfoInfo(lossy(odd, 3))), {version: '01.00', name: null, method: 'scan'});
});

test('sfo: a version that is not NN.NN is never returned', () => {
  // VERSION stays a valid 01.00 in these files: it must not be taken for APP_VER.
  for (const appVer of ['1.00', '01.0', '01.000', 'v1.00', '01,00', 'x', '']) {
    for (const decode of [lossy, bytes => lossy(bytes, 3)]) {
      const info = extractSfoInfo(decode(buildSfo({...CRASH, APP_VER: [appVer, 8]})));
      assert.deepEqual(result(info), {version: null, name: CRASH_TITLE, method: null}, appVer);
      assert.deepEqual(info.debug.tokens, ['01.00']);
    }
  }
});

test('sfo: scan does not take the title ID or a later value for a missing name', () => {
  const name = title => extractSfoInfo(lossy(buildSfo({...CRASH, TITLE: [title, 128]}), 3)).name;
  assert.equal(name('Real Name'), 'Real Name');
  assert.equal(name('a'), null);
  assert.equal(name('2048'), null);
  assert.equal(name(''), null);
});

test('sfo: VERSION is not taken for APP_VER when the file has no APP_VER', () => {
  const {APP_VER: dropped, ...rest} = CRASH;
  for (const decode of [lossy, bytes => lossy(bytes, 3)]) {
    const info = extractSfoInfo(decode(buildSfo(rest)));
    assert.equal(info.version, null);
    assert.deepEqual(info.debug.tokens, ['01.00']);
  }
});

test('sfo: names that do not look like names are dropped', () => {
  const name = title => extractSfoInfo(lossy(buildSfo({...CRASH, TITLE: [title, 256]}))).name;
  assert.equal(name('  Padded  '), 'Padded');
  assert.equal(name('ab'), 'ab');
  assert.equal(name('a'), null);
  assert.equal(name('2048'), null);
  assert.equal(name('a'.repeat(120)), 'a'.repeat(120));
  assert.equal(name('a'.repeat(121)), null);
  assert.equal(name('Tab\there'), null);
});

test('sfo: text that is not an SFO gives nothing and never throws', () => {
  const nothing = {version: null, name: null, method: null};
  const text = lossy(buildSfo(CRASH));
  for (const input of [undefined, null, 42, '', 'x', '\u0000PSF', text.slice(0, 30), text.slice(0, 300), text.slice(1), `x${text}`]) {
    const info = extractSfoInfo(input);
    assert.deepEqual(result(info), nothing);
    assert.equal(Array.isArray(info.debug.tokens) && Array.isArray(info.debug.strings), true);
  }
  // NN.NN between NULs is not enough without the SFO around it.
  const loose = extractSfoInfo(`junk\u000012.34\u0000c_date=1\u0000Some Name\u0000`);
  assert.deepEqual(result(loose), nothing);
  assert.deepEqual(loose.debug.tokens, ['12.34']);
});

test('sfo: a file cut short inside the data table gives what is still there', () => {
  const text = lossy(buildSfo(CRASH));
  const cut = extractSfoInfo(text.slice(0, 0x188 + 40)); // after APP_VER, before TITLE
  assert.deepEqual(result(cut), {version: '01.00', name: null, method: 'parse'});
});

test('sfo: debug.strings holds at most 14 strings of at most 40 characters', () => {
  const many = {...CRASH};
  for (let i = 0; i < 20; i++) many[`TITLE_${String(i).padStart(2, '0')}`] = [`Localised title number ${i} `.repeat(3), 128];
  const info = extractSfoInfo(lossy(buildSfo(many)));
  assert.equal(info.debug.strings.length, 14);
  assert.equal(info.debug.strings.every(s => s.length >= 2 && s.length <= 40), true);
  assert.deepEqual(result(info), {version: '01.00', name: CRASH_TITLE, method: 'parse'});
});
