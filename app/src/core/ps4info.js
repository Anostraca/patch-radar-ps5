// SPDX-License-Identifier: GPL-3.0-or-later
// PS4 titles have no param.json: their version and name sit in the system database (app.db), which
// the app can only read as lossy UTF-8 text. Rows show up in that text as "<title ID><key><value>",
// e.g. "CUSA90002APP_VER01.01" and "CUSA90002TITLELanternfall: The Echoes of Fern Hollow".

const VERSION_KEY = 'APP_VER';
const NAME_KEY = 'TITLE';
const VERSION_RE = /^\d{2}\.\d{2}/;
const MAX_NAME_LENGTH = 120;

// A control character or U+FFFD (a byte that was not valid UTF-8) ends a name.
const endsName = code => code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0xfffd;

// Calls visit(titleId, valueStart) for every "<wanted title ID><key>" in the text. The text can be
// several megabytes and this runs on the render thread, so it is one pass per key, not one per title.
function eachEntry(text, key, wanted, idLengths, visit) {
  for (let at = text.indexOf(key); at !== -1; at = text.indexOf(key, at + 1)) {
    for (const length of idLengths) {
      if (at < length) continue;
      const titleId = text.slice(at - length, at);
      if (wanted.has(titleId)) visit(titleId, at + key.length);
    }
  }
}

function nameAt(text, start) {
  const first = text.charCodeAt(start);
  // "_" or a digit means another key: TITLE_ID, TITLE_00, ...
  if (first === 0x5f || (first >= 0x30 && first <= 0x39)) return null;
  let end = start;
  while (end < text.length && !endsName(text.charCodeAt(end))) end++;
  const name = text.slice(start, end).trim();
  return name.length >= 1 && name.length <= MAX_NAME_LENGTH ? name : null;
}

// → {[titleId]: {version: string | null, name: string | null}}, one entry per asked title ID.
// version: null unless the text holds exactly one distinct value for the title (old rows can linger).
// name: the first usable one.
export function extractPs4Info(appDbText, titleIds) {
  const text = typeof appDbText === 'string' ? appDbText : '';
  const info = {};
  const versions = new Map();
  for (const titleId of titleIds) {
    info[titleId] = {version: null, name: null};
    versions.set(titleId, new Set());
  }
  const idLengths = [...new Set(titleIds.map(titleId => titleId.length))];

  eachEntry(text, VERSION_KEY, versions, idLengths, (titleId, start) => {
    const match = VERSION_RE.exec(text.slice(start, start + 5));
    if (match) versions.get(titleId).add(match[0]);
  });
  eachEntry(text, NAME_KEY, versions, idLengths, (titleId, start) => {
    if (info[titleId].name === null) info[titleId].name = nameAt(text, start);
  });

  for (const [titleId, seen] of versions) {
    if (seen.size === 1) info[titleId].version = [...seen][0];
  }
  return info;
}

// --- param.sfo ---------------------------------------------------------------------------------
// Each PS4 title also has /system_data/priv/appmeta/<title ID>/param.sfo, a small binary file:
//   header  "\0PSF", u32 version, u32 key table start, u32 data table start, u32 entry count
//   index   per entry: u16 key offset, u16 format (0x0204 text, 0x0404 u32), u32 length,
//           u32 max length, u32 data offset
//   keys    NUL-terminated names, sorted (APP_TYPE, APP_VER, ..., PUBTOOLINFO, ..., TITLE, ...)
//   data    the values in the same order, each padded with NULs to its max length
// The app gets it as text: a byte below 0x80 is the character with that code, a byte that is not
// valid UTF-8 is U+FFFD, and a valid multi-byte sequence is one character (so later positions shift).

const SFO_MAGIC = '\u0000PSF';
const SFO_MAX_CHARS = 65536;
const SFO_HEADER_SIZE = 20;
const SFO_ENTRY_SIZE = 16;
const SFO_TEXT = 0x0204;
const SFO_FORMATS = [0x0004, SFO_TEXT, 0x0404];
const SFO_KEY_RE = /^[A-Z][A-Z0-9_]+$/;
const SFO_VERSION_RE = /^\d\d\.\d\d$/;
const TITLE_ID_RE = /^[A-Z]{4}\d{5}$/;
const LETTER_RE = /[A-Za-z\u00a0-\uffff]/;
// Keys that sort between PUBTOOLINFO and TITLE and whose values cannot pass for a name.
const SFO_NOT_NAMES = ['PUBTOOLMINVER', 'PUBTOOLVER', 'REMOTE_PLAY_KEY_ASSIGN', 'SYSTEM_VER', 'TARGET_APP_VER'];
const DEBUG_STRINGS = 14;
const DEBUG_STRING_LENGTH = 40;

// Little-endian number from character codes; null when a byte is past the end or did not survive
// as a character below 0x80.
function readUint(text, at, size) {
  let value = 0;
  for (let i = size - 1; i >= 0; i--) {
    const code = text.charCodeAt(at + i);
    if (!(code < 0x80)) return null;
    value = value * 256 + code;
  }
  return value;
}

function utf8Length(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Half of a surrogate pair counts 2: the pair is one 4-byte sequence.
    bytes += code < 0x80 ? 1 : code < 0x800 || (code >= 0xd800 && code <= 0xdfff) ? 2 : 3;
  }
  return bytes;
}

// Runs of two or more printable characters from `from` on, in order.
function printableRuns(text, from) {
  const runs = [];
  let start = -1;
  for (let i = from; i <= text.length; i++) {
    const printable = i < text.length && !endsName(text.charCodeAt(i));
    if (printable && start === -1) start = i;
    if (!printable && start !== -1) {
      if (i - start >= 2) runs.push(text.slice(start, i));
      start = -1;
    }
  }
  return runs;
}

function nameOrNull(value) {
  const name = value.trim();
  if (name.length < 2 || name.length > MAX_NAME_LENGTH || !LETTER_RE.test(name)) return null;
  for (let i = 0; i < name.length; i++) {
    if (endsName(name.charCodeAt(i))) return null;
  }
  return name;
}

// The real parse: → {entries: [{key, format, length, offset}], keyEnd, dataStart}, or null when the
// header, an entry format or a key name is not where the format puts it, or two readable numbers
// disagree. length and offset are null when their bytes were lost and cannot be worked out.
function parseSfoIndex(text) {
  if (!text.startsWith(SFO_MAGIC)) return null;
  const count = readUint(text, 16, 4);
  if (count === null || count < 1) return null;
  const keyStart = SFO_HEADER_SIZE + count * SFO_ENTRY_SIZE;
  const statedKeyStart = readUint(text, 8, 4);
  if (keyStart >= text.length || (statedKeyStart !== null && statedKeyStart !== keyStart)) return null;

  const entries = [];
  let keyAt = keyStart;
  let expectedOffset = 0; // values follow each other, each max length long
  for (let i = 0; i < count; i++) {
    const base = SFO_HEADER_SIZE + i * SFO_ENTRY_SIZE;
    const format = readUint(text, base + 2, 2);
    const keyEnd = text.indexOf('\u0000', keyAt);
    if (!SFO_FORMATS.includes(format) || keyEnd === -1) return null;
    const key = text.slice(keyAt, keyEnd);
    const keyOffset = readUint(text, base, 2);
    if (!SFO_KEY_RE.test(key) || (keyOffset !== null && keyOffset !== keyAt - keyStart)) return null;
    const statedOffset = readUint(text, base + 12, 4);
    if (statedOffset !== null && expectedOffset !== null && statedOffset !== expectedOffset) return null;
    const offset = statedOffset !== null ? statedOffset : expectedOffset;
    const maxLength = readUint(text, base + 8, 4);
    entries.push({key, format, length: readUint(text, base + 4, 4), offset});
    expectedOffset = offset !== null && maxLength !== null ? offset + maxLength : null;
    keyAt = keyEnd + 1;
  }
  const statedDataStart = readUint(text, 12, 4);
  const dataStart = statedDataStart !== null ? statedDataStart : Math.ceil(keyAt / 4) * 4;
  if (dataStart < keyAt || dataStart >= text.length) return null;
  return {entries, keyEnd: keyAt, dataStart};
}

// The text value of a key, or null when it cannot be located for sure. The position counts one
// character per byte in the values before it, which lost or multi-byte bytes there can break, so
// the value has to prove itself: by its stated length, or else by starting on a boundary.
function sfoValue(text, sfo, key) {
  const entry = sfo.entries.find(candidate => candidate.key === key);
  if (!entry || entry.format !== SFO_TEXT || entry.offset === null) return null;
  const start = sfo.dataStart + entry.offset;
  const end = start < text.length ? text.indexOf('\u0000', start) : -1;
  if (end === -1) return null;
  const value = text.slice(start, end);
  if (entry.length !== null) return utf8Length(value) === entry.length - 1 ? value : null;
  return endsName(text.charCodeAt(start - 1)) ? value : null;
}

// Without the index: the key names are plain ASCII, so the key table can still be found as the
// first three or more key-like names in a row, each ended by one NUL. end is where the names stop.
function findKeyTable(text) {
  let keys = [];
  let at = 0;
  for (const part of text.split('\u0000')) {
    if (SFO_KEY_RE.test(part)) keys.push(part);
    else if (keys.length >= 3) return {keys, end: at};
    else keys = [];
    at += part.length + 1;
  }
  return keys.length >= 3 ? {keys, end: text.length} : {keys: [], end: 0};
}

// TITLE by position: the first name-like string after the PUBTOOLINFO value ("c_date=..."), when
// the key names say that no other text value sits between the two.
function scanName(keys, runs) {
  const tool = keys.indexOf('PUBTOOLINFO');
  const title = keys.indexOf('TITLE');
  if (tool === -1 || title < tool) return null;
  if (keys.slice(tool + 1, title).some(key => !SFO_NOT_NAMES.includes(key))) return null;
  const anchor = runs.findIndex(run => run.startsWith('c_date='));
  if (anchor === -1) return null;
  for (let i = anchor + 1; i < runs.length; i++) {
    const name = nameOrNull(runs[i]);
    // A title ID here means TITLE itself was skipped: its value is TITLE_ID's, not a name.
    if (name) return TITLE_ID_RE.test(name) ? null : name;
  }
  return null;
}

// → {version, name, method, debug: {tokens, strings}}
// version: APP_VER, always NN.NN, else null. name: TITLE, else null.
// method: how the version was found: 'parse' (read through the index), 'scan' (by position: the
//   first printable string of the data area is an NN.NN token between NULs), null (no version).
// debug.tokens: every NN.NN token between NULs after the key names, in order.
// debug.strings: the first 14 printable strings after the key names, cut to 40 characters.
export function extractSfoInfo(sfoText) {
  const text = typeof sfoText === 'string' ? sfoText.slice(0, SFO_MAX_CHARS) : '';
  const sfo = parseSfoIndex(text);
  const table = sfo ? {keys: sfo.entries.map(entry => entry.key), end: sfo.keyEnd} : findKeyTable(text);
  const runs = printableRuns(text, table.end);
  const tokens = text.slice(table.end).split('\u0000').filter(token => SFO_VERSION_RE.test(token));
  const debug = {tokens, strings: runs.slice(0, DEBUG_STRINGS).map(run => run.slice(0, DEBUG_STRING_LENGTH))};
  if (!text.startsWith(SFO_MAGIC)) return {version: null, name: null, method: null, debug};

  let version = null;
  let method = null;
  const appVer = sfo ? sfoValue(text, sfo, 'APP_VER') : null;
  if (appVer !== null) {
    if (SFO_VERSION_RE.test(appVer)) {
      version = appVer;
      method = 'parse';
    }
  } else if (table.keys.includes('APP_VER') && tokens.length && runs[0] === tokens[0]) {
    version = tokens[0];
    method = 'scan';
  }
  const title = sfo ? sfoValue(text, sfo, 'TITLE') : null;
  const name = title !== null ? nameOrNull(title) : scanName(table.keys, runs);
  return {version, name, method, debug};
}
