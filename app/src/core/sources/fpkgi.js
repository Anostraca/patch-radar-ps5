// SPDX-License-Identifier: GPL-3.0-or-later
// FPKGi list adapter: {"DATA": {"<link>": {title_id, region, name, version, ...}}}.
// The DATA keys are links and are never read into the result; only the entry
// values are walked, each Release is built from a fixed list of fields, and each
// kept field goes through its cleaner in formats.js.

import {dedupeReleases, cleanVersion, cleanRegion, cleanEtag, SourceFormatError} from '../formats.js';

const MAX_BYTES = 4194304;
// A whole catalog is one large file: it gets longer than the client's default give-up time.
const TIMEOUT_MS = 30000;

// The entry's title ID in upper case, or null. Only compared with the wanted IDs.
function idOf(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().toUpperCase();
  return s === '' ? null : s;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseFpkgi(json, wantedIds) {
  if (!isPlainObject(json) || !isPlainObject(json.DATA)) {
    throw new SourceFormatError('unexpected list shape');
  }
  const entries = Object.values(json.DATA);
  const found = {};
  let withId = 0;
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    const titleId = idOf(entry.title_id);
    if (titleId === null) continue;
    withId += 1;
    if (!wantedIds.has(titleId)) continue;
    if (!Object.prototype.hasOwnProperty.call(found, titleId)) found[titleId] = [];
    found[titleId].push({
      version: cleanVersion(entry.version),
      format: 'PKG',
      region: cleanRegion(entry.region),
      note: null,
    });
  }
  // Entries present but none carries a title ID: the layout changed. Saying
  // "not listed" for every game would be wrong, so fail the source instead.
  if (entries.length > 0 && withId === 0) {
    throw new SourceFormatError('unexpected list entries');
  }
  const byTitle = {};
  for (const titleId of Object.keys(found)) byTitle[titleId] = dedupeReleases(found[titleId]);
  return byTitle;
}

async function fetchCatalog(source, http, prev, wantedIds) {
  const headers = {};
  if (prev && typeof prev.etag === 'string' && prev.etag !== '') headers['If-None-Match'] = prev.etag;
  // Transport errors (HttpError) pass through untouched.
  const res = await http.get(source.url, {headers, maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS});
  if (res.status === 304) return {notModified: true};
  if (res.status !== 200) throw new SourceFormatError('status ' + res.status);
  let json;
  try {
    json = JSON.parse(res.text);
  } catch (e) {
    // Fixed text on purpose: the parser's own message quotes the body.
    throw new SourceFormatError('answer is not JSON');
  }
  const byTitle = parseFpkgi(json, wantedIds);
  const etag = res.headers ? cleanEtag(res.headers.etag) : null;
  return {etag, byTitle};
}

export const fpkgi = {type: 'fpkgi-json', mode: 'catalog', kind: 'store', fetchCatalog};
