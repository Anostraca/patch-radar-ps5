// SPDX-License-Identifier: GPL-3.0-or-later
// Overdrive per-title adapter: one JSON file per title ID holding an array of
// entries {format, version, category, label, url, filename, ...}.
// Only version metadata is kept. Link fields (url, browserUrl, filename,
// archivePassword, ...) are never copied: each Release is built from a fixed
// list of fields, and each kept field goes through its cleaner in formats.js.

import {normalizeFormat, dedupeReleases, cleanVersion, cleanRegion, cleanNote, SourceFormatError} from '../formats.js';

const MAX_BYTES = 1048576;
const KEPT_CATEGORIES = ['game', 'update', 'patch'];
const REGIONS = ['USA', 'EUR', 'JPN', 'ASIA', 'UK'];
// A v-prefixed version standing on its own inside a label ("EUR v01.011 Update").
const LABEL_VERSION = /(?:^|[^A-Za-z0-9])([vV]\d{1,3}(?:\.\d{1,3}){1,3})(?![\d.x])/;
// Firmware hint ("12.xx"): never a game version.
const LABEL_FIRMWARE = /(?:^|[^\d.])(\d{1,2})\.xx(?![A-Za-z0-9])/i;
const FIRST_WORD = /^\s*([A-Za-z]+)(?![A-Za-z0-9])/;
// A format word standing on its own inside a label ("EUR exFAT 1.05 Base", "Fpkg - Host"); not
// part of a file or host name ("a.rar", "pkg-host").
const LABEL_FORMAT = /(?:^|[^A-Za-z0-9.-])(fpkg|pkg|ffpkg|exfat|ffpfsc|ffpfs|folder|rar|zip|7z)(?![A-Za-z0-9.-])/gi;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isEntry(value) {
  return isPlainObject(value)
    && (typeof value.format === 'string' || typeof value.version === 'string' || typeof value.label === 'string');
}

function keptCategory(category) {
  if (typeof category !== 'string') return true;
  const c = category.trim().toLowerCase();
  return c === '' || KEPT_CATEGORIES.indexOf(c) !== -1;
}

function versionOf(entry, label) {
  const own = cleanVersion(entry.version);
  if (own !== null) return own;
  const m = LABEL_VERSION.exec(label);
  return m ? cleanVersion(m[1]) : null;
}

// The entry's own format; when it names none ("binary"), a format word of the label. A package or
// image word wins over an archive word: "exFAT ... RAR" is an exFAT image, packed.
function formatOf(entry, label) {
  const own = normalizeFormat(entry.format);
  if (own !== null) return own;
  let archive = null;
  LABEL_FORMAT.lastIndex = 0;
  for (let m = LABEL_FORMAT.exec(label); m !== null; m = LABEL_FORMAT.exec(label)) {
    const format = normalizeFormat(m[1]);
    if (format !== 'Archive') return format;
    archive = format;
  }
  return archive;
}

function regionOf(label) {
  const m = FIRST_WORD.exec(label);
  if (!m) return null;
  const word = m[1].toUpperCase();
  return REGIONS.indexOf(word) !== -1 ? cleanRegion(word) : null;
}

function noteOf(label) {
  const m = LABEL_FIRMWARE.exec(label);
  return m ? cleanNote('FW ' + m[1] + '.xx') : null;
}

export function parseOverdriveReleases(json) {
  if (!Array.isArray(json)) throw new SourceFormatError('unexpected release list shape');
  const releases = [];
  let entries = 0;
  for (const entry of json) {
    if (!isEntry(entry)) continue;
    entries += 1;
    if (!keptCategory(entry.category)) continue;
    // The label is only read for a version, a format word, a region word and a
    // firmware hint; it is never copied.
    const label = typeof entry.label === 'string' ? entry.label : '';
    releases.push({
      version: versionOf(entry, label),
      format: formatOf(entry, label),
      region: regionOf(label),
      note: noteOf(label),
    });
  }
  // Items present but none looks like an entry: the layout changed. Saying
  // "not listed" would be wrong, so fail the source instead.
  if (json.length > 0 && entries === 0) {
    throw new SourceFormatError('unexpected release entries');
  }
  return dedupeReleases(releases);
}

async function fetchTitle(source, http, title) {
  const url = source.url.split('{titleId}').join(encodeURIComponent(String(title.titleId)));
  // Transport errors (HttpError) pass through untouched.
  const res = await http.get(url, {headers: {}, maxBytes: MAX_BYTES});
  // No file for this title: not listed.
  if (res.status === 404) return {releases: []};
  if (res.status !== 200) throw new SourceFormatError('status ' + res.status);
  let json;
  try {
    json = JSON.parse(res.text);
  } catch (e) {
    // Fixed text on purpose: the parser's own message quotes the body.
    throw new SourceFormatError('answer is not JSON');
  }
  return {releases: parseOverdriveReleases(json)};
}

// hostClass: one small file per title from a CDN, many at once (HOST_CLASSES in http.js).
export const overdrive = {type: 'overdrive-release', mode: 'title', kind: 'store', hostClass: 'cdn', appliesTo: () => true, fetchTitle};
