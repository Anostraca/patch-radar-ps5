// SPDX-License-Identifier: GPL-3.0-or-later
// Format-name normalisation, release de-duplication and the field cleaners every
// source adapter uses. Pure; runs in QuickJS.

import {parseVersion} from './version.js';

// Thrown when a source answers with something that is not the expected shape
// (HTML page, redesigned JSON, refusal status). Messages must stay link-free:
// they end up in state and on screen.
export class SourceFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SourceFormatError';
  }
}

export function normalizeFormat(raw) {
  if (typeof raw !== 'string') return null;
  switch (raw.trim().toLowerCase()) {
    case 'pkg':
    case 'fpkg':
      return 'PKG';
    case 'ffpkg':
      return 'FFPKG';
    case 'exfat':
      return 'exFAT';
    case 'ffpfs':
    case 'ffpfsc':
      return 'FFPFSC';
    case 'folder':
      return 'Folder';
    case 'rar':
    case '7z':
    case 'zip':
      return 'Archive';
    default:
      return null;
  }
}

function field(value) {
  return value === undefined ? null : value;
}

// Unique by version+format+region+note; the first of each is kept, in input order.
export function dedupeReleases(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  const seen = new Set();
  for (const release of list) {
    if (release === null || typeof release !== 'object') continue;
    const key = JSON.stringify([field(release.version), field(release.format), field(release.region), field(release.note)]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(release);
  }
  return out;
}

// ---------- Field cleaners ----------
// The one place that decides which fetched text may be kept. Every Release and
// Patch field of every adapter goes through one of these. Each returns the
// cleaned value or null; none throws. Text that does not fit is dropped whole,
// never repaired, so a link, a file name or a password cannot survive in part.
// Patch notes are the one exception: there the word holding a link is replaced.

const VERSION_ONLY = /^[vV]?[0-9.]+$/;
const REGION = /^[A-Za-z]{2,8}$/;
const NOTE_MAX = 40;
const NOTE_CHARS = /^[A-Za-z0-9 .,+()/_-]+$/;
const NOTE_WORDS = /(?:^|[^A-Za-z])(?:magnet|pw|pass|password|key|link)(?![A-Za-z])/i;
// "name.tld" written without a scheme (mega.nz, 1fichier.com, t.me, a.pkg).
// A firmware hint ("9.xx", "v12.xx") and a number ("1.05") are not one.
const DOMAIN_LIKE = /[A-Za-z0-9]\.(?!xx(?![A-Za-z]))[A-Za-z]{2,}/i;
const LINK_MARK = /:\/\/|www\./i;
// An address written as numbers ("192.0.2.1", "192.0.2.1/a").
const DOTTED_QUAD = /\d{1,3}(?:\.\d{1,3}){3}/;
// In patch notes "name.ending" is a host name when the ending is one of these, written in lower
// case ("mega.nz", "host.com:80"), or when a path follows ("some.thing/else").
const HOST_ENDINGS = new Set(['com', 'net', 'org', 'io', 'me', 'to', 'co', 'cc', 'ru', 'gg', 'ly', 'nz', 'tv', 'app', 'dev', 'xyz', 'site',
  'info', 'biz', 'link', 'top', 'club', 'online', 'store']);
const HOST_CHAR = /[A-Za-z0-9-]/;
const HOST_LABEL = /^[A-Za-z][A-Za-z0-9-]*/;
// The same firmware hint as above ("9.xx", "9.xx/10.xx").
const FIRMWARE_HINT = /^xx(?![A-Za-z])/;
// "fixes.Improved", "bugs.fixed": before the full stop of a sentence whose space is missing.
const SENTENCE_END = /[A-Za-z][a-z]$/;
const LINK_WORD = '[link]';
const ETAG = /^(?:W\/)?"[A-Za-z0-9+/=_-]{1,128}"$/;
const FIRMWARE = /^\d{1,3}(?:\.\d{1,3}){1,3}$/;
const SIZE = /^(\d{1,6}(?:\.\d{1,2})?)\s{0,3}(KB|MB|GB|TB)$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const NOTES_MAX = 200;
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|quot|lt|gt));/g;
const NAMED = {amp: '&', quot: '"', lt: '<', gt: '>'};
// Control characters that are not whitespace, and the soft hyphen.
const NON_PRINTABLE = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad]/g;
// One "?" per character: a surrogate pair first, then any other unit past U+024F.
const BEYOND_LATIN = /[\ud800-\udbff][\udc00-\udfff]|[^\u0000-\u024f]/g;

// A version as written ("01.052", "v01.052.000"): nothing before or after it.
export function cleanVersion(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  if (!VERSION_ONLY.test(s) || parseVersion(s) === null) return null;
  return s;
}

export function cleanRegion(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  return REGION.test(s) ? s.toUpperCase() : null;
}

// A short remark ("FW 9.xx", "Arabic / BackPort"). Longer text is dropped, not cut.
export function cleanNote(text) {
  if (typeof text !== 'string') return null;
  const s = text.replace(/\s+/g, ' ').trim();
  if (s.length < 1 || s.length > NOTE_MAX || !NOTE_CHARS.test(s)) return null;
  if (DOMAIN_LIKE.test(s) || DOTTED_QUAD.test(s) || NOTE_WORDS.test(s)) return null;
  return s;
}

// A catalog's ETag, kept only to be sent back as If-None-Match.
export function cleanEtag(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  return ETAG.test(s) ? s : null;
}

export function cleanFirmware(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  return FIRMWARE.test(s) ? s : null;
}

// "705.6MB" and "140.3 GB" both become "<number> <unit>".
export function cleanSize(text) {
  if (typeof text !== 'string') return null;
  const m = SIZE.exec(text.trim());
  return m ? m[1] + ' ' + m[2].toUpperCase() : null;
}

// The day of "2026-06-25 20:05:32" or "2019-01-18". The runtime has no usable
// Date parser, so the parts are checked by range.
export function cleanDate(text) {
  if (typeof text !== 'string') return null;
  const m = DATE.exec(text.trim());
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1) return null;
  // Every fourth year is a leap year in this range.
  const last = month === 2 && year % 4 === 0 ? 29 : DAYS_IN_MONTH[month - 1];
  if (day > last) return null;
  return m[1] + '-' + m[2] + '-' + m[3];
}

function decodeEntity(whole, decimal, hex, name) {
  if (name !== undefined) return NAMED[name];
  const code = decimal !== undefined ? parseInt(decimal, 10) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '?';
}

// One word of patch notes: "[link]" in place of a word that holds a link or a
// host name, a space put back after a full stop that lost it. Only a full stop
// with a letter after it is looked at, so numbers and versions stay as written.
function cleanNotesWord(word) {
  if (LINK_MARK.test(word)) return LINK_WORD;
  let hostEnd = 0; // the word up to here holds a host name
  let breaks = []; // where a space is missing, all after the host name
  for (let dot = word.indexOf('.', 1); dot > 0; dot = word.indexOf('.', dot + 1)) {
    const rest = word.slice(dot + 1);
    const label = HOST_LABEL.exec(rest);
    if (label === null || !HOST_CHAR.test(word[dot - 1]) || FIRMWARE_HINT.test(rest)) continue;
    if (HOST_ENDINGS.has(label[0]) || rest.indexOf('/') >= 0) {
      hostEnd = dot + 1;
      breaks = [];
    } else if (SENTENCE_END.test(word.slice(0, dot))) {
      breaks.push(dot + 1);
    }
  }
  if (hostEnd === 0 && breaks.length === 0) return word;
  const parts = [];
  let start = 0;
  for (const at of breaks) {
    parts.push(word.slice(start, at));
    start = at;
  }
  parts.push(word.slice(start));
  if (hostEnd > 0) parts[0] = LINK_WORD;
  return parts.join(' ');
}

// Patch-notes preview as plain text: entities decoded once, whitespace
// collapsed, characters the console font may lack shown as "?", at most 200
// characters. A link or host name anywhere in it (also past the cut) becomes
// "[link]"; the result never holds "://" or "www.".
export function cleanPatchNotes(text) {
  if (typeof text !== 'string') return null;
  const s = text
    .replace(ENTITY, decodeEntity)
    .replace(NON_PRINTABLE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(BEYOND_LATIN, '?');
  if (s === '') return null;
  return s.split(' ').map(cleanNotesWord).join(' ').slice(0, NOTES_MAX).trim();
}

// A length or count stated by a source.
export function cleanCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
