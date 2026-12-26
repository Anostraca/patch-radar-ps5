// SPDX-License-Identifier: GPL-3.0-or-later
// Listing crawl adapter (superpsx.com): a site without a lookup by title ID that is open to
// automated clients. Its robots.txt closes the search and the REST routes to everybody, so this
// adapter asks for nothing but what a visitor without the search sees: the two category listings
// (PS5 games, PS4 games) page by page, and the page of a game. The refresher gives the host one
// request at a time, PACE_MS apart (the saved robots.txt states no crawl delay).
//
// Every request goes through getPage: https, the host of the source's address, and a path that is
// a listing page or a post path, nothing else. Redirects are not followed (the native layer would
// follow them to any host): a game page that redirects is gone, a listing that redirects ends the
// run for the source.
//
// Per run:
//   1. Index. For each platform that has a title due in this run whose page is not known yet,
//      the listing is walked from its first page (the first pages of both listings first: they
//      say how many pages there are). A listing entry is a post number, a post path and a name;
//      it is compared with the names of ALL installed titles of that platform without a known
//      page, due or not, and forgotten unless it names one of them. So the markers can move after
//      every walk: no title is left behind them. The whole listing is walked when one of the due
//      titles was never looked for (first run, newly installed game) or no marker is stored;
//      otherwise only as far as the posts that headed the listing last time (the marker: three
//      post numbers), because the listing shows the posts changed last first. A page without
//      entries, or a missing one, before the last page the pagination named is a failure, not
//      the end of the listing.
//   2. Match. A name only proposes: the installed name must be the listed name, or the listed
//      name must be the installed one followed by words that end in "Edition". A number after
//      the name is another game. Two posts under the very name: no proposal. One post under the
//      name and one edition: the first, then the second if the first is not the title's page.
//      Words between the name and the edition ("<name> Nightfall Deluxe Edition") are more often
//      another game's name: such a post is only proposed when there is no plain edition.
//   3. Confirm. The game's page is read (the one confirmed earlier, or the proposed ones in
//      turn). Its "Version" field must state the installed title ID; otherwise it is not the
//      title's page. A proposed page of another layout is not the title's page either, and the
//      title fails for this run (error.onePage: the failure is about that one page).
//
// Kept of a page: the version ("Update"), the region after the title ID, and the size. The site
// has no format or firmware field, and its dates only say when a page was last touched. With
// the result goes the post's path on the site (no host, no query), which the cache keeps per
// installed title so the next run can read that page again without walking the listing. The
// path is for this adapter only: no error text carries it. The name index never leaves a run.
//
// For each run the source's state also gets a diagnostic of the confirmed pages that state no
// version (see createCrawl's diag): counts, known field label names and value shapes, nothing else.

import {cleanVersion, cleanRegion, cleanSize, SourceFormatError} from '../formats.js';
import {hostOf} from '../http.js';
import {stripTags} from './wordpress.js';
import {searchName, plainWords} from './updatecrazy.js';

export const PACE_MS = 1000;
const MAX_BYTES = 524288; // listing pages are about 90 KB, game pages about 100 KB
// Where the games of a platform are listed. An installed PS4 title is only ever compared with
// the PS4 listing, a PS5 title with the PS5 listing.
const CATEGORIES = {ps5: '/category/ps5/ps5-games-latest/', ps4: '/category/ps4/ps4-games-free/'};
const PLATFORMS = ['ps5', 'ps4'];
const FULL_CAP = 250; // listing pages per platform in one run, whatever the pagination says
const NEWS_CAP = 15; // listing pages per platform when only looking for what changed
const MARKS = 3; // posts at the head of a listing that are remembered, by number
// Stored with the markers. Markers of another number do not count, so the listings are walked whole
// once more: raise it when propose or finish would now pick a post that an earlier walk passed over.
const MATCH_RULES = 2;
const MAX_CARDS = 100; // entries taken from one listing page
const NAME_MAX = 200;
const NAME_WORDS = 20;
const VALUE_MAX = 120;
const MAX_PAIRS = 40;
const MAX_TRIES = 3; // pages read for one title in one run
// What a run notes about the confirmed pages that state no version (see createCrawl's diag): at
// most this many label names and value shapes, each at most DIAG_TEXT characters.
const DIAG_LABELS = 16;
const DIAG_SHAPES = 8;
const DIAG_TEXT = 24;
const SHAPE_KEEP = ' .-_/()+:,';
// The field label names the diagnostic may keep (after labelName): the ones the parser reads, the
// others the site's "Details" list shows, and plausible names of a version field. Any other label
// (a page may put anything there: a link, a game's name) is only counted (otherLabels).
const KNOWN_LABELS = new Set(['version', 'update', 'updates', 'update version', 'latest update', 'patch', 'game version',
  'current version', 'size', 'game size', 'region', 'language', 'languages', 'genre', 'release date', 'release', 'firmware',
  'publisher', 'developer', 'format', 'platform', 'dlc', 'backport', 'notes', 'game name', 'title id']);

// One path segment of letters, digits, "-" and "_", between slashes: what a post address looks
// like. Nothing with a query, a second segment or a dot gets through.
const POST_PATH = /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,199}\/$/;
// Never asked for, whatever a page links to: the routes robots.txt closes, and WordPress's own.
const CLOSED = /^\/(?:wp-|search\/|feed\/|category\/|tag\/|author\/|page\/)/i;
const ARTICLE_ID = /^<article\b[^>]{0,200}?\bid="post-(\d{1,12})"/;
const DIGITS = /^[0-9]+$/;
// The whole of a source address: https and a host name. No port, path, query or credentials.
const ORIGIN = /^https:\/\/([A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)\/?$/;
const PAGE_REST = /^page\/([1-9][0-9]{0,2})\/$/;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const ID_AND_REGION = /(?:^|[^A-Za-z0-9])([A-Z]{4}\d{5})(?![A-Za-z0-9])\s*(?:[-–—]\s*([A-Za-z]{2,8}))?/;
const LEADING_VERSION = /^[vV]? ?(\d{1,3}(?:\.\d{1,3}){1,3})(?![\d.x])/;
const POSSESSIVE = /['’]s(?![A-Za-z0-9])/gi;
const APOSTROPHE = /&#8217;|&#8216;|&#0?39;|&rsquo;|&lsquo;|&apos;/gi;
const DASH = /&#8211;|&#8212;|&ndash;|&mdash;/gi;
const ANY_ENTITY = /&#?[A-Za-z0-9]{1,10};/g;
// Signs of a page that asks the visitor to prove something first. The script every ordinary page
// of the site loads from /cdn-cgi/challenge-platform/scripts/ is not one of them.
const CHALLENGE_MARKS = ['<title>just a moment', '_cf_chl_opt', '/cdn-cgi/challenge-platform/h/', 'cf-browser-verification', 'attention required! | cloudflare'];
const REFUSED = [401, 403, 451];

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// An answer that says this client is not served: the source is left alone for the run.
function refusal(message) {
  const error = new SourceFormatError(message);
  error.givesUp = true;
  return error;
}

// Told by the body alone: the native layer hands over a few response headers only (content-type,
// location, etag and the like), and the one a challenge is marked with is not among them.
function isChallenge(body) {
  const head = body.slice(0, 20000).toLowerCase();
  for (const mark of CHALLENGE_MARKS) {
    if (head.indexOf(mark) !== -1) return true;
  }
  return false;
}

function isHtml(body) {
  const head = body.slice(0, 2000).toLowerCase();
  return head.indexOf('<!doctype html') !== -1 || head.indexOf('<html') !== -1;
}

/**
 * Scheme and host of a source address, "https://host": all that is ever taken from it. An address
 * with anything more (a path, a query, credentials, a port) or another scheme is refused.
 */
export function originOf(source) {
  const m = ORIGIN.exec(isObject(source) && typeof source.url === 'string' ? source.url : '');
  if (m === null) throw refusal('source address must be https and a host name, nothing more');
  return 'https://' + m[1].toLowerCase();
}

// A page of one of the two listings: the category path, or its page 2 and up.
function isListingPath(path) {
  for (const platform of PLATFORMS) {
    const category = CATEGORIES[platform];
    if (path === category) return true;
    if (path.indexOf(category) !== 0) continue;
    const m = PAGE_REST.exec(path.slice(category.length));
    if (m !== null && parseInt(m[1], 10) >= 2 && parseInt(m[1], 10) <= FULL_CAP) return true;
  }
  return false;
}

// True when the address an answer came from is the one asked for.
function sameAddress(answered, origin, path) {
  const scheme = answered.indexOf('://');
  if (scheme === -1 || hostOf(answered) !== hostOf(origin)) return false;
  const slash = answered.indexOf('/', scheme + 3);
  return slash !== -1 && answered.slice(slash).split('#')[0] === path;
}

// One page of the site, and the only place a request is made. `origin` comes from originOf,
// `path` must be a listing page or a post path. {status, html, moved}: html is the page for 200
// and null otherwise; moved says the site sent the client elsewhere (nobody went there). A
// challenge, a refusal or an answer that is no page throws the error that gives the source up for
// the run.
async function getPage(http, origin, path) {
  if (typeof path !== 'string' || !(isListingPath(path) || cleanPostPath(path) !== null)) throw new SourceFormatError('address outside the listings and game pages');
  // Transport errors (HttpError) pass through untouched.
  const res = await http.get(origin + path, {headers: {}, maxBytes: MAX_BYTES, followRedirects: false});
  const body = typeof res.text === 'string' ? res.text : '';
  if (isChallenge(body)) throw refusal('challenge page: the site does not serve this client');
  // A redirect, or an answer from another address than the one asked for (a native layer that
  // followed one all the same): what came back is not looked at.
  const elsewhere = typeof res.url === 'string' && res.url !== '' && !sameAddress(res.url, origin, path);
  if ((res.status >= 300 && res.status < 400) || elsewhere) return {status: res.status, html: null, moved: true};
  if (REFUSED.indexOf(res.status) !== -1) throw refusal('refused: status ' + res.status);
  if (res.status !== 200) return {status: res.status, html: null, moved: false};
  if (!isHtml(body)) throw refusal('answer is not an HTML page');
  return {status: 200, html: body, moved: false};
}

// Markup out, the entities that matter in a name or a field decoded, the rest of them dropped.
function plain(html, max) {
  return stripTags(html.slice(0, max * 4))
    .replace(APOSTROPHE, "'")
    .replace(DASH, '–')
    .replace(ANY_ENTITY, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** A post path as it may be stored and asked for, or null. */
export function cleanPostPath(path) {
  return typeof path === 'string' && POST_PATH.test(path) && !CLOSED.test(path) ? path : null;
}

const withoutWww = host => (host.indexOf('www.') === 0 ? host.slice(4) : host);

// The path of a post address on this site; null for any other address. The site links to itself
// with and without "www." (its listing entries with it, in the saved pages); both are this site.
// Only the path is taken: what is asked for is always the host of the source's address.
function postPath(href, host) {
  if (href.charAt(0) === '/') return cleanPostPath(href);
  const scheme = href.indexOf('://');
  if (scheme === -1 || withoutWww(hostOf(href)) !== withoutWww(host)) return null;
  const slash = href.indexOf('/', scheme + 3);
  return slash === -1 ? null : cleanPostPath(href.slice(slash));
}

/**
 * The entries of a listing page: [{id, path, name}] in page order, and the number of pages the
 * pagination names (1 when it names none). `host` is the site's host name, `category` the path
 * of the listing. An entry without a post number, a post path on this host or a name is skipped.
 */
export function parseListing(html, host, category) {
  const posts = [];
  if (typeof html !== 'string') return {posts, pages: 1};
  let pos = 0;
  while (posts.length < MAX_CARDS) {
    const start = html.indexOf('<article', pos);
    if (start === -1) break;
    const end = html.indexOf('</article>', start);
    if (end === -1) break;
    pos = end + 10;
    const card = html.slice(start, end);
    const number = ARTICLE_ID.exec(card.slice(0, 260));
    const heading = card.indexOf('entry-title');
    if (number === null || heading === -1) continue;
    const anchor = card.indexOf('<a', heading);
    const hrefAt = anchor === -1 ? -1 : card.indexOf('href="', anchor);
    const hrefEnd = hrefAt === -1 ? -1 : card.indexOf('"', hrefAt + 6);
    const open = hrefEnd === -1 ? -1 : card.indexOf('>', hrefEnd);
    const close = open === -1 ? -1 : card.indexOf('</a>', open);
    if (close === -1) continue;
    const path = postPath(card.slice(hrefAt + 6, hrefEnd), host);
    const name = plain(card.slice(open + 1, close), NAME_MAX);
    if (path === null || name === '') continue;
    posts.push({id: parseInt(number[1], 10), path, name});
  }
  // The pagination links name the pages of this listing: "<category>page/<n>/".
  let pages = 1;
  const mark = category + 'page/';
  let at = html.indexOf(mark);
  while (at !== -1) {
    let digits = '';
    for (let i = at + mark.length; i < html.length && digits.length < 6; i++) {
      const ch = html.charAt(i);
      if (ch < '0' || ch > '9') break;
      digits += ch;
    }
    if (digits !== '' && parseInt(digits, 10) > pages) pages = parseInt(digits, 10);
    at = html.indexOf(mark, at + mark.length);
  }
  return {posts, pages};
}

// Label and value pairs between the tags `labelOpen ... labelClose` and `valueOpen ... valueClose`.
function pairs(block, labelOpen, labelClose, valueOpen, valueClose) {
  const out = [];
  let pos = 0;
  while (out.length < MAX_PAIRS) {
    const label = block.indexOf(labelOpen, pos);
    if (label === -1) break;
    const labelStart = block.indexOf('>', label);
    const labelEnd = labelStart === -1 ? -1 : block.indexOf(labelClose, labelStart);
    const value = labelEnd === -1 ? -1 : block.indexOf(valueOpen, labelEnd);
    const valueStart = value === -1 ? -1 : block.indexOf('>', value);
    const valueEnd = valueStart === -1 ? -1 : block.indexOf(valueClose, valueStart);
    if (valueEnd === -1) break;
    out.push([plain(block.slice(labelStart + 1, labelEnd), VALUE_MAX).toLowerCase(), plain(block.slice(valueStart + 1, valueEnd), VALUE_MAX)]);
    pos = valueEnd + valueClose.length;
  }
  return out;
}

/**
 * The facts of a game page: {titleId, region, version, size}, each null when the page does not
 * state it. They are read from the "Details" list, or from the row of figures at the top when the
 * list is not there. A page with neither is not a game page of the layout this adapter knows.
 */
export function parsePost(html) {
  return readPost(html).facts;
}

// The facts of a game page, and the label and value pairs they were read from.
function readPost(html) {
  if (typeof html !== 'string') throw new SourceFormatError('unexpected game page layout');
  let fields = [];
  const list = html.indexOf('spsx-specs');
  if (list !== -1) {
    const end = html.indexOf('</dl>', list);
    fields = pairs(html.slice(list, end === -1 ? list + 6000 : end), '<dt', '</dt>', '<dd', '</dd>');
  }
  if (fields.length === 0) {
    const row = html.indexOf('spsx-stats');
    if (row !== -1) fields = pairs(html.slice(row, row + 6000), 'spsx-stat-k', '</div>', 'spsx-stat-v', '</div>');
  }
  if (fields.length === 0) throw new SourceFormatError('unexpected game page layout');
  const facts = {titleId: null, region: null, version: null, size: null};
  for (const [label, value] of fields) {
    if (label === 'version' && facts.titleId === null) {
      const m = ID_AND_REGION.exec(value);
      if (m !== null) {
        facts.titleId = m[1];
        facts.region = cleanRegion(m[2]);
      }
    } else if (label === 'update' && facts.version === null) {
      const m = LEADING_VERSION.exec(value);
      // Kept as written, minus a space after the v so it parses later.
      if (m !== null) facts.version = cleanVersion(m[0].replace(' ', ''));
    } else if (label === 'size' && facts.size === null) {
      facts.size = cleanSize(value);
    }
  }
  return {facts, fields};
}

// A field label as the diagnostic keeps it: lower-case letters, digits and single spaces, at most
// DIAG_TEXT characters; null when nothing is left.
function labelName(label) {
  const name = label.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, DIAG_TEXT).trim();
  return name === '' ? null : name;
}

/**
 * The shape of a field value, all the diagnostic keeps of it: of its first DIAG_TEXT characters,
 * every letter becomes "a", every digit "9", a few signs stay as they are, anything else is "?".
 * 'Update v1.05 (Backport 4.xx)' → 'aaaaaa a9.99 (aaaaaaaa 9'.
 */
export function valueShape(value) {
  let shape = '';
  const text = typeof value === 'string' ? value.slice(0, DIAG_TEXT) : '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) shape += 'a';
    else if (ch >= '0' && ch <= '9') shape += '9';
    else shape += SHAPE_KEEP.indexOf(ch) !== -1 ? ch : '?';
  }
  return shape;
}

// What a confirmed page says about its version, for the diagnostic: {update: 'parsed'} when it
// states one; otherwise the names of its field labels that are known names (KNOWN_LABELS), how many
// other labels it has (otherLabels), and whether it has an "Update" field at all ('none') or one
// whose value is not read as a version ('unparsed', with the value's shape).
function pageCheck(fields, version) {
  if (version !== null) return {update: 'parsed'};
  const labels = [];
  let otherLabels = 0;
  let update = null;
  for (const [label, value] of fields) {
    if (label === 'update' && update === null) update = value;
    const name = labelName(label);
    if (name === null || !KNOWN_LABELS.has(name)) otherLabels += 1;
    else if (labels.indexOf(name) === -1 && labels.length < DIAG_LABELS) labels.push(name);
  }
  return update === null ? {update: 'none', labels, otherLabels} : {update: 'unparsed', labels, otherLabels, shape: valueShape(update)};
}

/**
 * The names an installed title may be listed under, lower case: the name as the project searches
 * for it ("Marvel's" as "marvel"), and the way the site writes a possessive ("marvels").
 */
export function nameKeys(name) {
  const keys = [];
  if (typeof name !== 'string') return keys;
  for (const text of [name, name.replace(POSSESSIVE, 's')]) {
    const found = searchName(text);
    if (found !== null && keys.indexOf(found.toLowerCase()) === -1) keys.push(found.toLowerCase());
  }
  return keys;
}

// The words of a listed name, without the platform the site writes after every name.
function listedWords(name) {
  const words = plainWords(name).toLowerCase().split(' ').slice(0, NAME_WORDS);
  while (words.length > 1 && (words[words.length - 1] === 'ps5' || words[words.length - 1] === 'ps4')) words.pop();
  return words;
}

const time = value => (typeof value === 'number' && value > 0 ? value : 0);

// True when the title has been looked for on this source before. A title is only asked for once
// its listing has been walked, so a try that failed (a page of another layout, say) counts too:
// the listing is not walked whole again for it.
function everChecked(entry) {
  return isObject(entry) && (time(entry.okAt) > 0 || time(entry.checkedAt) > 0);
}

function cleanMarks(marks) {
  const out = [];
  if (!Array.isArray(marks)) return out;
  for (const mark of marks) {
    if (typeof mark === 'number' && mark > 0 && mark % 1 === 0 && out.indexOf(mark) === -1 && out.length < MARKS) out.push(mark);
  }
  return out;
}

/**
 * The index phase of one run. `titles` are the installed titles this run asks the source about,
 * `entryOf(titleId)` gives what the cache holds for one, `seen` the stored markers
 * ({ps5: [post numbers], ps4: [...], rules}), `installed` all installed titles the source applies to
 * (when left out: `titles`). Throws when the source's address is not one this adapter asks.
 *   left()          listing pages still to read, as far as known
 *   step(http)      reads the next one
 *   found(titleId)  the post paths proposed for a title once its listing has been walked, in the
 *                   order to try them; [] when there is none
 *   extra()         titles that were not asked about in this run and got a proposal all the same
 *   seen()          the markers to store: the old ones, with those of every listing walked to its end
 *   note(answer)    takes in what fetchTitle answered for a title of this run (its `check`)
 *   diag()          what this run's confirmed pages said about their version, for the source's state:
 *                   {matched, withVersion, noUpdateField, updateUnparsed, labels, otherLabels, shapes}. matched
 *                   counts the pages that stated the title's ID, the next three split them: a
 *                   version read, no "Update" field, an "Update" field not read as a version.
 *                   labels: the known field label names of the pages without a version (at most
 *                   16, only names of KNOWN_LABELS); otherLabels: how many other labels they had;
 *                   shapes: the shapes of the unread "Update" values (at most 8; see valueShape).
 *                   Label names and shapes only: never a title, a path or a value as written.
 */
function createCrawl(source, titles, entryOf, seen, installed) {
  const origin = originOf(source);
  const host = hostOf(origin);
  const oldMarks = isObject(seen) && seen.rules === MATCH_RULES ? seen : {};
  const walks = [];
  const proposals = new Map(); // titleId → {exact: [post], edition: [post], longer: [post]}
  const paths = new Map(); // titleId → [path], for the listings walked to their end
  const newMarks = {};
  const checks = {matched: 0, withVersion: 0, noUpdateField: 0, updateUnparsed: 0, labels: [], otherLabels: 0, shapes: []};
  const due = new Set();
  for (const title of Array.isArray(titles) ? titles : []) {
    if (isObject(title) && typeof title.titleId === 'string') due.add(title.titleId);
  }

  for (const platform of PLATFORMS) {
    const wanted = new Map(); // name key → [titleId]
    let asked = false; // a title of this run waits for its page
    let full = false;
    for (const title of Array.isArray(installed) ? installed : Array.isArray(titles) ? titles : []) {
      if (!isObject(title) || title.platform !== platform || typeof title.titleId !== 'string') continue;
      const entry = entryOf(title.titleId);
      if (isObject(entry) && cleanPostPath(entry.path) !== null) continue; // its page is known
      const keys = nameKeys(title.name);
      for (const key of keys) {
        const ids = wanted.get(key);
        if (ids === undefined) wanted.set(key, [title.titleId]);
        else if (ids.indexOf(title.titleId) === -1) ids.push(title.titleId);
      }
      if (keys.length === 0 || !due.has(title.titleId)) continue;
      asked = true;
      if (!everChecked(entry)) full = true;
    }
    if (!asked) continue;
    const marks = cleanMarks(oldMarks[platform]);
    if (marks.length === 0) full = true;
    // page: the next one to read. last: the last one known to be due. pages: what the pagination named.
    walks.push({platform, wanted, full, unseen: marks, page: 1, last: 1, pages: 1, opened: false, top: [], done: false});
  }

  function propose(walk, post) {
    const words = listedWords(post.name);
    const plain = nameKeys(post.name); // without the platform and the edition
    for (let n = words.length; n >= 1; n--) {
      const name = words.slice(0, n).join(' ');
      const ids = walk.wanted.get(name);
      if (ids === undefined) continue;
      // What follows the name: nothing, an edition, or more words before the edition. A number
      // there is a sequel.
      let kind = 'exact';
      if (n < words.length) {
        if (words[words.length - 1] !== 'edition' || DIGITS.test(words[n])) continue;
        kind = plain.indexOf(name) !== -1 ? 'edition' : 'longer';
      }
      for (const titleId of ids) {
        let lists = proposals.get(titleId);
        if (lists === undefined) {
          lists = {exact: [], edition: [], longer: []};
          proposals.set(titleId, lists);
        }
        // The listing moves while it is walked: the same post may come by twice.
        if (lists[kind].every(other => other.id !== post.id)) lists[kind].push({id: post.id, path: post.path});
      }
    }
  }

  function finish(walk) {
    walk.done = true;
    for (const ids of walk.wanted.values()) {
      for (const titleId of ids) {
        const lists = proposals.get(titleId);
        if (lists === undefined) continue;
        // One post under the very name, then one edition of it. Two under the very name: nobody
        // knows which, and an edition is not asked instead.
        if (lists.exact.length > 1) continue;
        const picks = lists.exact.map(post => post.path);
        const editions = lists.edition.length > 0 ? lists.edition : lists.longer;
        if (editions.length === 1 && picks.indexOf(editions[0].path) === -1) picks.push(editions[0].path);
        if (picks.length > 0) paths.set(titleId, picks);
      }
    }
    if (walk.top.length > 0) newMarks[walk.platform] = walk.top;
  }

  // The first page of every listing comes before the second page of any: the first page says how
  // many there are, so the run knows its length after as many requests as there are listings.
  function current() {
    let next = null;
    for (const walk of walks) {
      if (walk.done) continue;
      if (!walk.opened) return walk;
      if (next === null) next = walk;
    }
    return next;
  }

  return {
    left() {
      let pages = 0;
      for (const walk of walks) {
        if (!walk.done) pages += walk.last - walk.page + 1;
      }
      return pages;
    },

    async step(http) {
      const walk = current();
      if (walk === null) return;
      const category = CATEGORIES[walk.platform];
      const {status, html, moved} = await getPage(http, origin, category + (walk.page === 1 ? '' : 'page/' + walk.page + '/'));
      if (moved) throw refusal('the listing redirects elsewhere');
      // Only pages the pagination named are asked for (see `end` below), so a missing page, or one
      // without entries, is no end of the listing: something is wrong with the page or the site.
      // The page is asked again by the refresher's rules, and no marker is stored for a walk
      // that did not get through.
      if (html === null) throw new SourceFormatError(status === 404 && walk.page > 1 ? 'listing ended before its last page' : 'status ' + status);
      const {posts, pages} = parseListing(html, host, category);
      if (posts.length === 0) throw new SourceFormatError(walk.page === 1 ? 'unexpected listing layout' : 'listing ended before its last page');
      walk.opened = true;
      if (pages > walk.pages) walk.pages = pages;
      for (const post of posts) {
        if (walk.page === 1 && walk.top.length < MARKS && walk.top.indexOf(post.id) === -1) walk.top.push(post.id);
        const at = walk.unseen.indexOf(post.id);
        if (at !== -1) walk.unseen.splice(at, 1);
        propose(walk, post);
      }
      // How far to go: to the last page the pagination names, or, when only looking for what
      // changed, to the page that holds the last of the posts that headed the listing before.
      const end = Math.min(Math.max(walk.pages, walk.page), walk.full ? FULL_CAP : NEWS_CAP);
      if (walk.page >= end || (!walk.full && walk.unseen.length === 0)) {
        finish(walk);
        return;
      }
      walk.page += 1;
      walk.last = walk.full ? end : walk.page;
    },

    found(titleId) {
      const picks = paths.get(titleId);
      return picks === undefined ? [] : picks.slice();
    },

    extra() {
      const ids = [];
      for (const titleId of paths.keys()) {
        if (!due.has(titleId)) ids.push(titleId);
      }
      return ids;
    },

    note(answer) {
      const check = isObject(answer) && isObject(answer.check) ? answer.check : null;
      if (check === null) return;
      checks.matched += 1;
      if (check.update === 'parsed') {
        checks.withVersion += 1;
        return;
      }
      if (check.update === 'none') checks.noUpdateField += 1;
      else checks.updateUnparsed += 1;
      for (const label of Array.isArray(check.labels) ? check.labels : []) {
        if (!KNOWN_LABELS.has(label)) checks.otherLabels += 1;
        else if (checks.labels.indexOf(label) === -1 && checks.labels.length < DIAG_LABELS) checks.labels.push(label);
      }
      if (Number.isInteger(check.otherLabels) && check.otherLabels > 0) checks.otherLabels += Math.min(check.otherLabels, MAX_PAIRS);
      if (typeof check.shape === 'string' && checks.shapes.indexOf(check.shape) === -1 && checks.shapes.length < DIAG_SHAPES) checks.shapes.push(check.shape);
    },

    diag() {
      return {...checks, labels: checks.labels.slice(), shapes: checks.shapes.slice()};
    },

    seen() {
      const marks = {};
      for (const platform of PLATFORMS) {
        const kept = newMarks[platform] || cleanMarks(oldMarks[platform]);
        if (kept.length > 0) marks[platform] = kept;
      }
      if (Object.keys(marks).length > 0) marks.rules = MATCH_RULES;
      return marks;
    },
  };
}

// `hint` says where the title's page may be: `path`, stored with the title (`confirmed` when that
// page was read as the title's own before), and `proposed`, what this run's index found, in the
// order to try. Without any the title is not listed, and nothing is asked.
async function fetchTitle(source, http, title, hint) {
  const origin = originOf(source);
  const wanted = typeof title.titleId === 'string' ? title.titleId.trim().toUpperCase() : '';
  const from = isObject(hint) ? hint : {};
  const stored = cleanPostPath(from.path);
  const tries = stored === null ? [] : [stored];
  for (const path of Array.isArray(from.proposed) ? from.proposed : []) {
    const clean = cleanPostPath(path);
    if (clean !== null && tries.indexOf(clean) === -1 && tries.length < MAX_TRIES) tries.push(clean);
  }
  if (!TITLE_ID.test(wanted)) return {releases: []};
  let odd = null;
  for (const path of tries) {
    const {status, html, moved} = await getPage(http, origin, path);
    // The post is gone, or the site sends the client elsewhere: not the title's page any more.
    if (moved || status === 404 || status === 410) continue;
    if (html === null) throw new SourceFormatError('status ' + status);
    let facts;
    let fields;
    try {
      ({facts, fields} = readPost(html));
    } catch (error) {
      // The failure is about this one page, not about the site.
      error.onePage = true;
      // A page that was the title's own before has changed its layout: that stands as it is.
      if (path === stored && from.confirmed === true) throw error;
      // A page the name only proposed is not the title's page; the next one may be.
      odd = error;
      continue;
    }
    // It is the title's page when it states the title's ID.
    if (facts.titleId !== wanted) continue;
    // `check` is for the run's diagnostic (the crawl's note); the cache does not keep it.
    return {releases: [{version: facts.version, format: null, region: facts.region, note: null, size: facts.size}], path, check: pageCheck(fields, facts.version)};
  }
  // Nothing confirmed. A proposed page of a layout this adapter does not know is said, so that a
  // site that changed all its pages does not pass for one that lists nothing.
  if (odd !== null) throw odd;
  return {releases: []};
}

export const superpsx = {
  type: 'listing-crawl',
  mode: 'title',
  kind: 'store',
  // One request at a time on the site's host, this far apart.
  paceMs: PACE_MS,
  appliesTo(title) {
    return (title.platform === 'ps5' || title.platform === 'ps4') && nameKeys(title.name).length > 0;
  },
  createCrawl,
  fetchTitle,
};
