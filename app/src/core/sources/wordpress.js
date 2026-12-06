// SPDX-License-Identifier: GPL-3.0-or-later
// WordPress search adapter: the REST posts list [{title: {rendered}, content: {rendered}}, ...]
// for a search by title ID. Post text is scanned for "<TID> – <region> (group) (group) ...".
// Only version metadata is kept. Markup (and with it every href) is removed
// before scanning, each Release is built from short bracketed groups only, and
// each kept field goes through its cleaner in formats.js.

import {normalizeFormat, dedupeReleases, cleanVersion, cleanRegion, cleanNote, SourceFormatError} from '../formats.js';

const MAX_BYTES = 1048576;
const REGIONS = ['USA', 'EUR', 'JPN', 'ASIA', 'UK'];
// Groups must close within this many characters after the title ID.
const WINDOW = 120;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
// Any title ID standing on its own; group 1 is the character before it.
const ANY_TITLE_ID = /(^|[^A-Za-z0-9])([A-Z]{4}\d{5})(?![A-Za-z0-9])/g;
const AFTER_DASH = /^\s*[-–—]\s*([A-Za-z]+)(?![A-Za-z0-9])/;
// A game version in brackets is v-prefixed ("v01.052", "V1.05", "v 1.05"). A bare
// number ("9.00", "5.05") is usually a firmware and is never taken as one.
const GROUP_VERSION = /^([vV]) ?(\d{1,3}(?:\.\d{1,3}){1,3})(?![\d.x])/;
// "v45.3 GB" starts like a version but is a size.
const SIZE_LIKE = /^[vV]? ?[\d.]+\s*(?:[kmgt]i?b|bytes?)(?![A-Za-z0-9])/i;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rendered(part) {
  return isPlainObject(part) && typeof part.rendered === 'string' ? part.rendered : null;
}

// Index just past the first match of `re` (a /g regex) at or after `from`, or -1.
function endOfMatch(re, html, from) {
  re.lastIndex = from;
  return re.exec(html) === null ? -1 : re.lastIndex;
}

// Tags, comments and script/style blocks become one space each. One forward
// pass (no regex over the whole body), so a body full of "<" cannot stall the
// console. Markup that never closes swallows the rest of the text.
// Shared with the other WordPress adapter (updatecrazy.js).
export function stripTags(html) {
  const out = [];
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;
    out.push(html.slice(pos, lt));
    const head = html.slice(lt, lt + 8).toLowerCase();
    let end;
    if (head.indexOf('<!--') === 0) {
      end = html.indexOf('-->', lt + 4);
      if (end !== -1) end += 3;
    } else if (head.indexOf('<script') === 0) {
      end = endOfMatch(/<\/script\s*>/gi, html, lt);
    } else if (head.indexOf('<style') === 0) {
      end = endOfMatch(/<\/style\s*>/gi, html, lt);
    } else {
      end = html.indexOf('>', lt + 1);
      if (end !== -1) end += 1;
    }
    if (end === -1) return out.join(' ');
    pos = end;
  }
  out.push(html.slice(pos));
  return out.join(' ');
}

// No DOM on the console: markup is cut out, the few entities that matter are
// decoded, whitespace runs collapse to one space.
function plainText(html) {
  return stripTags(html)
    .replace(/&#8211;|&#x2013;|&ndash;/gi, '–')
    .replace(/&#8212;|&#x2014;|&mdash;/gi, '—')
    .replace(/&#160;|&#xa0;|&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ');
}

// The run of "(...)" groups that starts at the first "(" of the window and is
// separated by spaces only. Returns {lead, groups}; lead is the text before it.
function leadingGroups(window) {
  const groups = [];
  const open = window.indexOf('(');
  if (open === -1) return {lead: window, groups};
  let pos = open;
  while (pos < window.length && window.charAt(pos) === '(') {
    const close = window.indexOf(')', pos + 1);
    if (close === -1) break;
    const inner = window.slice(pos + 1, close);
    if (inner.indexOf('(') !== -1) break;
    groups.push(inner);
    pos = close + 1;
    while (pos < window.length && window.charAt(pos) === ' ') pos += 1;
  }
  return {lead: window.slice(0, open), groups};
}

// {version, rest} when the group starts with a v-prefixed version, else null.
// The version is kept as written, minus the optional space after the v so it
// parses later; rest is what follows it in the group ("+ DLC"), trimmed.
function versionGroup(group) {
  if (SIZE_LIKE.test(group)) return null;
  const m = GROUP_VERSION.exec(group);
  if (m === null) return null;
  const version = cleanVersion(m[1] + m[2]);
  if (version === null) return null;
  return {version, rest: group.slice(m[0].length).trim()};
}

// The notes joined into one, as far as the result is still a clean note; a
// note that would make it too long is left out.
function joinNotes(notes) {
  let joined = null;
  for (const note of notes) {
    const next = cleanNote(joined === null ? note : joined + ', ' + note);
    if (next !== null) joined = next;
  }
  return joined;
}

function releaseFrom(window) {
  const {lead, groups} = leadingGroups(window);
  let version = null;
  let format = null;
  const notes = [];
  for (const raw of groups) {
    const group = raw.trim();
    const asVersion = version === null ? versionGroup(group) : null;
    if (asVersion !== null) {
      // Text after the version must be a clean note itself, or the group is dropped whole.
      const extra = asVersion.rest === '' ? null : cleanNote(asVersion.rest);
      if (asVersion.rest !== '' && extra === null) continue;
      version = asVersion.version;
      if (extra !== null) notes.push(extra);
      continue;
    }
    const asFormat = normalizeFormat(group);
    if (format === null && asFormat !== null) {
      format = asFormat;
      continue;
    }
    const note = cleanNote(group);
    if (note !== null) notes.push(note);
  }
  // A bare mention (no usable group) is not a listing. Groups without a
  // version are: the release is kept with version null.
  if (version === null && format === null && notes.length === 0) return null;
  let region = null;
  const m = AFTER_DASH.exec(lead);
  if (m) {
    const word = m[1].toUpperCase();
    if (REGIONS.indexOf(word) !== -1) region = cleanRegion(word);
  }
  return {version, format, region, note: joinNotes(notes)};
}

function scan(textBody, wanted, out) {
  const found = [];
  ANY_TITLE_ID.lastIndex = 0;
  let m;
  while ((m = ANY_TITLE_ID.exec(textBody)) !== null) {
    const start = m.index + m[1].length;
    found.push({id: m[2], start, end: start + m[2].length});
  }
  for (let i = 0; i < found.length; i++) {
    if (found[i].id !== wanted) continue;
    // Stop at the next title ID so another entry's groups are never taken.
    let limit = found[i].end + WINDOW;
    if (i + 1 < found.length && found[i + 1].start < limit) limit = found[i + 1].start;
    const release = releaseFrom(textBody.slice(found[i].end, limit));
    if (release !== null) out.push(release);
  }
}

export function parseWordpressPosts(posts, titleId) {
  if (!Array.isArray(posts)) throw new SourceFormatError('unexpected post list shape');
  const wanted = typeof titleId === 'string' ? titleId.trim().toUpperCase() : '';
  const wantedOk = TITLE_ID.test(wanted);
  const releases = [];
  let withText = 0;
  for (const post of posts) {
    if (!isPlainObject(post)) continue;
    const title = rendered(post.title);
    const content = rendered(post.content);
    if (title === null && content === null) continue;
    withText += 1;
    if (!wantedOk) continue;
    scan(plainText((title === null ? '' : title) + ' ' + (content === null ? '' : content)), wanted, releases);
  }
  // Items present but none looks like a post: the layout changed. Saying
  // "not listed" would be wrong, so fail the source instead.
  if (posts.length > 0 && withText === 0) {
    throw new SourceFormatError('unexpected post entries');
  }
  return dedupeReleases(releases);
}

async function fetchTitle(source, http, title) {
  const url = source.url.split('{titleId}').join(encodeURIComponent(String(title.titleId)));
  // Transport errors (HttpError) pass through untouched.
  const res = await http.get(url, {headers: {}, maxBytes: MAX_BYTES});
  // A search without hits answers 200 with an empty list. 404 means the search
  // route itself is gone: that fails the source like any other refusal.
  if (res.status !== 200) throw new SourceFormatError('status ' + res.status);
  let json;
  try {
    json = JSON.parse(res.text);
  } catch (e) {
    // Fixed text on purpose: the parser's own message quotes the body.
    throw new SourceFormatError('answer is not JSON');
  }
  return {releases: parseWordpressPosts(json, title.titleId)};
}

export const wordpress = {type: 'wordpress-search', mode: 'title', kind: 'store', appliesTo: () => true, fetchTitle};
