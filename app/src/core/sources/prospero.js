// SPDX-License-Identifier: GPL-3.0-or-later
// Patch-history adapter for PS5 titles (prosperopatches), plus the helper it
// shares with the PS4 one in orbis.js: the two sites work the same way.
// Two requests per title: the title page, which carries a short-lived page key,
// then one POST that answers with the patch list as JSON. Both go to the
// source's own url and nowhere else.
// The page key lives only in local variables of fetchPatchHistory: it is sent once
// in the POST body and is never stored, returned or put in an error message. Only
// version metadata is kept: each Patch is built from a fixed list of fields, and
// each kept field goes through its cleaner in formats.js.

import {cleanVersion, cleanFirmware, cleanSize, cleanDate, cleanPatchNotes, cleanCount, SourceFormatError} from '../formats.js';

const MAX_BYTES = 1048576;
const TITLE_ID_RE = /^[A-Z]{4}[0-9]{5}$/;
// PS5 page: data-key="<key>". PS4 page: data-loadparams="{ 'titleid': '...', 'key': '<key>' }".
// Anything else in that place (too short, too long, other characters) is no key.
const KEY_ATTR_RE = /data-key\s*=\s*["']([A-Za-z0-9_-]{16,256})["']/;
const KEY_PROP_RE = /["']key["']\s*:\s*["']([A-Za-z0-9_-]{16,256})["']/;
const POST_HEADERS = {'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Accept: 'application/json'};
// Patch fields that hold fetched text.
const TEXT_FIELDS = ['requiredFirmware', 'size', 'date', 'notes'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The site sends flags as true, 1 or '1'.
function flag(value) {
  return value === true || value === 1 || value === '1';
}

function trimSlashes(url) {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end -= 1;
  return url.slice(0, end);
}

export function parseProsperoKey(html) {
  if (typeof html !== 'string') return null;
  const m = KEY_ATTR_RE.exec(html) || KEY_PROP_RE.exec(html);
  return m ? m[1] : null;
}

// Shared by both sites. fieldsOf(entry) names the raw values of one entry:
// {version, requiredFirmware, size, date, notes, notesChars}; a value the site
// does not have is left out. Every value is cleaned here.
export function parsePatchList(json, fieldsOf) {
  if (!isPlainObject(json) || !flag(json.success) || !Array.isArray(json.patches)) {
    throw new SourceFormatError('unexpected patches shape');
  }
  const patches = [];
  for (const entry of json.patches) {
    if (!isPlainObject(entry)) continue;
    const raw = fieldsOf(entry);
    const version = cleanVersion(raw.version);
    if (version === null) continue;
    patches.push({
      version,
      requiredFirmware: cleanFirmware(raw.requiredFirmware),
      isLatest: flag(entry.is_latest),
      size: cleanSize(raw.size),
      date: cleanDate(raw.date),
      notes: cleanPatchNotes(raw.notes),
      notesChars: cleanCount(raw.notesChars),
    });
  }
  // Entries present but none carries a version: the layout changed. Saying
  // "no patches" would be wrong, so fail the source instead.
  if (json.patches.length > 0 && patches.length === 0) {
    throw new SourceFormatError('unexpected patch entries');
  }
  return patches;
}

export function parseProsperoPatches(json) {
  return parsePatchList(json, entry => ({
    version: cleanVersion(entry.content_ver) !== null ? entry.content_ver : entry.version,
    requiredFirmware: entry.required_firmware,
    size: entry.filesize,
    date: entry.import_date,
  }));
}

// Drops any kept text that contains the page key, in case the answer echoes it.
function withoutKey(patches, key) {
  const out = [];
  for (const patch of patches) {
    if (patch.version.includes(key)) continue;
    const kept = {...patch};
    for (const field of TEXT_FIELDS) {
      if (kept[field] !== null && kept[field].includes(key)) kept[field] = null;
    }
    out.push(kept);
  }
  if (patches.length > 0 && out.length === 0) {
    throw new SourceFormatError('unexpected patch entries');
  }
  return out;
}

// The request flow of both sites. parsePatches turns the answer into Patches.
export async function fetchPatchHistory(source, http, title, parsePatches) {
  const titleId = title.titleId;
  // The ID goes into the request path: anything that is not a title ID is not asked about.
  if (typeof titleId !== 'string' || !TITLE_ID_RE.test(titleId)) return {patches: []};
  const base = trimSlashes(source.url);

  // Transport errors (HttpError) pass through untouched.
  const page = await http.get(base + '/' + titleId, {headers: {}, maxBytes: MAX_BYTES});
  if (page.status === 404) return {patches: []};
  if (page.status !== 200) throw new SourceFormatError('status ' + page.status);
  const key = parseProsperoKey(page.text);
  if (key === null) throw new SourceFormatError('no page key');

  const res = await http.post(base + '/api/internal/loadpatches', {
    headers: POST_HEADERS,
    body: JSON.stringify({titleid: titleId, key}),
    maxBytes: MAX_BYTES,
  });
  if (res.status !== 200) throw new SourceFormatError('status ' + res.status);
  let json;
  try {
    json = JSON.parse(res.text);
  } catch (e) {
    // Fixed text on purpose: the parser's own message quotes the body.
    throw new SourceFormatError('answer is not JSON');
  }
  return {patches: withoutKey(parsePatches(json), key)};
}

export const prospero = {
  type: 'prospero-history',
  mode: 'title',
  kind: 'official',
  hostClass: 'patch-history', // a few requests at once (HOST_CLASSES in http.js)
  appliesTo(title) {
    return title.platform === 'ps5';
  },
  fetchTitle(source, http, title) {
    return fetchPatchHistory(source, http, title, parseProsperoPatches);
  },
};
