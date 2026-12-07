// SPDX-License-Identifier: GPL-3.0-or-later
// What the unofficial patch-notes adapters (updatecrazy.js, mp1st.js) share. Both ask a WordPress
// news site's REST search for the game's name; it answers with posts
// [{date, title: {rendered}, excerpt: {rendered}}]. The request never asks for a post's link, and
// nothing of a post is kept but {version, date, text}: the official version its title states
// (written as the official list writes it, not as the title does), the day of the post, and a
// short plain-text preview of the excerpt. Each of the three goes through its cleaner in
// formats.js, so no link survives.
// The sites mix languages and games in one answer; a post is used only when it is in English,
// names this game, states one of the game's official versions (from about the post's time, when
// both dates are known) and says something about it (not a
// "read the patch notes" teaser, not one text repeated for several versions).

import {cleanVersion, cleanDate, cleanPatchNotes, SourceFormatError} from '../formats.js';
import {compareParts, compareVersions, parseVersion, versionKey, longFormKey} from '../version.js';
import {stripTags} from './wordpress.js';

const MAX_BYTES = 1048576;
// updatecrazy.com takes 4 to 12 s to answer a search; the native layer gives up at 30 s.
const TIMEOUT_MS = 25000;
const MAX_POSTS = 100;
const MAX_NOTES = 6;
const NAME_MAX = 60;
const TEXT_MAX = 4000;
const MAX_OFFICIAL = 200;
// A post is about an official version only when it is dated from a week before that version's
// day (a patch may be announced early) to 45 days after it (posts trail releases).
const WINDOW_BEFORE_DAYS = 7;
const WINDOW_AFTER_DAYS = 45;

const TITLE_ID = /^[A-Za-z]{4}[0-9]{5}$/;
const BRACKETS = /\([^()]*\)|\[[^[\]]*\]/g;
// "Marvel's" is searched and matched as "Marvel".
const APOSTROPHE_S = /['’]s(?![A-Za-z0-9])/gi;
const PLATFORM_SUFFIX = /(?:^| )(?:for )?(?:ps5|ps4|playstation ?[45])$/i;
const EDITION_SUFFIX = /(?: (?:digital|standard|deluxe|ultimate|gold|complete|premium|definitive|special|enhanced|legendary|collectors?|anniversary|goty|game of the year))* edition$/i;

// Letters with marks and their plain letter: "a" stands for every letter after it in its group.
const FOLD_GROUPS = 'aàáâãäåāăą cçćč dď eèéêëēęě gğ'
  + ' iìíîïīı lł nñńň oòóôõöøōő rř sśşš tť'
  + ' uùúûüūůű yýÿ zźżž';
const FOLD = new Map([['ß', 'ss'], ['æ', 'ae'], ['œ', 'oe']]);
for (const group of FOLD_GROUPS.split(' ')) {
  for (let i = 1; i < group.length; i++) FOLD.set(group[i], group[0]);
}

// A sequel number is written either way ("Deliverance II", "Deliverance 2"); the sites
// use digits, and their search finds "II" inside other words. One-letter numerals
// ("V", "X") are left alone: they are more often a letter.
const ROMAN = new Map([['II', '2'], ['III', '3'], ['IV', '4'], ['VI', '6'], ['VII', '7'], ['VIII', '8'], ['IX', '9'], ['XI', '11'],
  ['XII', '12'], ['XIII', '13'], ['XIV', '14'], ['XV', '15'], ['XVI', '16'], ['XVII', '17'], ['XVIII', '18'], ['XIX', '19'], ['XX', '20']]);

// A version number in a post title: two to four groups of digits and dots only, v-prefixed or
// not, not part of a longer number or of a word.
const VERSION_NUMBER = /(?:^|[^A-Za-z0-9.])v?(\d{1,3}(?:\.\d{1,3}){1,3})(?!\.?\d)/gi;
const DOTTED_NUMBER = /\d+(?:\.\d+)+/g;
// A platform named next to a version number in a post title (see platformTag): group 2 is the
// platform; group 1, when set, a second platform named together with it.
const TAG_AFTER = /^()\s*\(\s*(ps[45]|playstation ?[45])\s*\)/i;
const TAG_ON = /^()\s+on\s+(ps[45]|playstation ?[45])(?![a-z0-9])(?!\s*(?:and|&|\/|,|or)\s*(?:ps[45]|playstation))/i;
const TAG_BEFORE = /(?:^|[^a-z0-9])(?:(ps[45]|playstation ?[45])\s*(?:and|&|\/|,|or)\s*)?(ps[45]|playstation ?[45])\s+(?:update|patch|version)\s+v?$/i;
const TAG_COLON = /(?:^|[^a-z0-9])(?:(ps[45]|playstation ?[45])\s*(?:and|&|\/|,|or)\s*)?(ps[45]|playstation ?[45])\s*:\s*v?$/i;
const DIGITS = /^[0-9]+$/;

// Typographic punctuation, as entity or as character, to its ASCII form (the
// notes cleaner would show the characters as "?").
const ELLIPSIS = /\[\s*(?:&hellip;|&#8230;|…)\s*\]|&hellip;|&#8230;|…/gi;
const DASH = /&#8211;|&#8212;|&ndash;|&mdash;|[–—]/gi;
const SINGLE_QUOTE = /&#8216;|&#8217;|&lsquo;|&rsquo;|[‘’]/gi;
const DOUBLE_QUOTE = /&#8220;|&#8221;|&ldquo;|&rdquo;|[“”]/gi;
const NO_BREAK_SPACE = /&#160;|&nbsp;| /gi;
const TRADEMARK = /&trade;|&reg;|&copy;|[™®©]/gi;
const ANY_ENTITY = /&#?[A-Za-z0-9]{1,10};/g;

// A post counts as English when its title and excerpt hold at least three
// different words of this list and at most 1% of their letters are not ASCII.
// On updatecrazy.com's posts: English 3 to 6 words and 0%; French, Polish and
// Japanese 0 to 2 words and 1.8% or more.
const ENGLISH_WORDS = ['the', 'and', 'is', 'of', 'with', 'for', 'are', 'this', 'that', 'now'];
const ENGLISH_MIN_WORDS = 3;

// A post whose excerpt only points at the notes ("Read the official <game> update
// patch notes details for PS4, PC, PS5 and Xbox Series X.") tells nothing.
const TEASER_START = /^(?:read|see|check|find)(?![A-Za-z])/i;
const TEASER_WORDS = 'patch notes';
const TEASER_MAX = 120;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rendered(part) {
  return isPlainObject(part) && typeof part.rendered === 'string' ? part.rendered : null;
}

// Marked letters become plain ones; any other character past ASCII becomes a space.
function fold(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (text.charCodeAt(i) < 128) {
      out += ch;
      continue;
    }
    const lower = ch.toLowerCase();
    const plain = FOLD.get(lower);
    if (plain === undefined) out += ' ';
    else out += ch === lower ? plain : plain.toUpperCase();
  }
  return out;
}

// Words of ASCII letters and digits, one space apart, sequel numerals as digits.
// Used for the query and, the same way, for a post title it is compared with.
// Shared with the listing crawl adapter (superpsx.js).
export function plainWords(text) {
  const words = fold(text.replace(APOSTROPHE_S, '')).replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ');
  for (let i = 0; i < words.length; i++) {
    const digits = ROMAN.get(words[i]);
    if (digits !== undefined) words[i] = digits;
  }
  return words.join(' ');
}

// The text a site is searched for, or null when the name cannot be searched:
// not a string, a bare title ID (the name shown when a title has none), or
// fewer than three letters.
export function searchName(name) {
  if (typeof name !== 'string') return null;
  let s = plainWords(name.slice(0, 300).replace(BRACKETS, ' '));
  // "... Gold Edition PS5": the suffixes may follow each other.
  for (let i = 0; i < 3; i++) s = s.replace(PLATFORM_SUFFIX, '').replace(EDITION_SUFFIX, '');
  if (s.length > NAME_MAX) {
    const cut = s.slice(0, NAME_MAX);
    const space = cut.lastIndexOf(' ');
    // Not in the middle of a word: half a word would never match a post title.
    s = (s[NAME_MAX] === ' ' || space === -1 ? cut : cut.slice(0, space)).trim();
  }
  if (TITLE_ID.test(s) || s.replace(/[^A-Za-z]/g, '').length < 3) return null;
  return s;
}

// Markup out, typographic punctuation to ASCII, whitespace collapsed.
function plainText(html) {
  return stripTags(html.slice(0, TEXT_MAX * 4))
    .replace(ELLIPSIS, '...')
    .replace(DASH, '-')
    .replace(SINGLE_QUOTE, "'")
    .replace(DOUBLE_QUOTE, '"')
    .replace(NO_BREAK_SPACE, ' ')
    .replace(TRADEMARK, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TEXT_MAX);
}

// A day as a number of days since 1970-01-01, from a date that starts 'YYYY-MM-DD' (the
// format cleanDate accepts); null for anything else. Plain arithmetic: the console has no Date to
// trust (days from a civil date, the proleptic Gregorian calendar).
export function dayNumber(text) {
  const date = cleanDate(text);
  if (date === null) return null;
  const month = parseInt(date.slice(5, 7), 10);
  const day = parseInt(date.slice(8, 10), 10);
  const year = parseInt(date.slice(0, 4), 10) - (month <= 2 ? 1 : 0);
  const era = Math.floor(year / 400);
  const yearOfEra = year - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

// One official version of the hint: {version, date} (date 'YYYY-MM-DD' or null), or a bare
// version text without a date. null for anything else.
function officialEntry(item) {
  if (typeof item === 'string') return parseVersion(item) === null ? null : {version: item, date: null};
  if (!isPlainObject(item) || parseVersion(item.version) === null) return null;
  return {version: item.version, date: typeof item.date === 'string' ? item.date : null};
}

// The versions the title's posts are read against: its official versions {text, parts, key, day} (one
// per entry: two sources may give one version two dates), the keys of all of them, the key of the
// installed version, and whether it is a PS4 title.
function knownVersions(versions) {
  const from = isPlainObject(versions) ? versions : {};
  const official = [];
  const keys = new Set();
  for (const item of Array.isArray(from.official) ? from.official.slice(0, MAX_OFFICIAL) : []) {
    const entry = officialEntry(item);
    // The official version's own text is what a note is stored under: it goes through the
    // cleaner like any other version.
    const text = entry === null ? null : cleanVersion(entry.version);
    if (text === null) continue;
    const parts = parseVersion(text);
    official.push({text, parts, key: versionKey(parts), day: dayNumber(entry.date)});
    keys.add(versionKey(parts));
  }
  const installed = parseVersion(from.installed);
  return {official, keys, installed: installed === null ? null : versionKey(installed), ps4: from.ps4 === true};
}

// The platform a number in a post title is tagged with: 'ps4', 'ps5', or null when no tag is
// attached to it. `before` is the title up to the number, `after` the rest after it. A tag is
// attached when it stands in parentheses right after the number ("1.26 (PS4)"), as "on PS4" right
// after it, as "PS4:" right before it, or as the word(s) right before "Update/Patch/Version" and
// the number ("PS5 Update 1.020"). Two platforms named together ("on PS4 and PS5", "PS4/PS5
// Update 1.12") tag nothing.
function platformTag(before, after) {
  const m = TAG_AFTER.exec(after) || TAG_ON.exec(after) || TAG_BEFORE.exec(before) || TAG_COLON.exec(before);
  if (m === null || m[1]) return null;
  return m[2].indexOf('4') !== -1 ? 'ps4' : 'ps5';
}

// Every version number in a post title, in the order written: {text, parts, key, tag}.
function versionsIn(title) {
  const found = [];
  VERSION_NUMBER.lastIndex = 0;
  let m;
  while ((m = VERSION_NUMBER.exec(title)) !== null) {
    const text = cleanVersion(m[1]);
    const parts = text === null ? null : parseVersion(text);
    const end = m.index + m[0].length;
    const tag = platformTag(title.slice(0, end - m[1].length), title.slice(end));
    if (parts !== null) found.push({text, parts, key: versionKey(parts), tag});
  }
  return found;
}

// True when a number is written the way the console writes its versions: on PS5 a minor of three
// digits ('1.014', '1.086.065'), on PS4 two groups with a minor of two ('1.26').
function consoleForm(text, ps4) {
  const groups = text.split('.');
  return ps4 ? groups.length === 2 && groups[1].length === 2 : groups[1].length === 3;
}

// The day of the newest dated official version out by the post's day (or announced up to
// WINDOW_BEFORE_DAYS after it), null when none is.
function latestOut(known, postDay) {
  let latest = null;
  for (const official of known.official) {
    if (official.day !== null && official.day <= postDay + WINDOW_BEFORE_DAYS && (latest === null || official.day > latest)) latest = official.day;
  }
  return latest;
}

// The official version a post title is about, as the official list writes it (the note is stored
// under that text, so status.js shows it under that version and no other); null when no number in
// it is one of the title's official versions (such a note could not be shown under any version). A
// number tagged for the other platform ("Update 1.12 (PS4)" for a PS5 title) never counts. A title
// may hold several numbers: the game's own release next to the console's ("Update 1.5.6 ... via
// Patch 1.056"), or the PS4 and the PS5 version ("Update 1.26 (PS4) / 1.018.002 (PS5)").
// A number counts for an official version
//   - when it is equal by value and written in the console's form (see consoleForm), or
//   - as a last resort, when it is equal by value written another way ('1.14' for 01.014.000),
//     or, on PS5, when it is a short 'A.B' that is not a known version itself and its other
//     reading A.000.B is official (the way status.js reads a store's short version): only when
//     both dates are known, and that official version is the newest one out by the post's day.
// With both dates known the post must also lie from WINDOW_BEFORE_DAYS before to
// WINDOW_AFTER_DAYS after the official version's day. Among the numbers that count: the
// console's form first, then the official day closest to the post's, then the higher version.
function pickVersion(title, known, postDay) {
  if (known.official.length === 0) return null;
  const latest = postDay === null ? null : latestOut(known, postDay);
  let best = null;
  for (const candidate of versionsIn(title)) {
    if (candidate.tag !== null && (candidate.tag === 'ps4') !== known.ps4) continue;
    const strong = consoleForm(candidate.text, known.ps4);
    const shortKey = known.ps4 || known.keys.has(candidate.key) || candidate.key === known.installed ? null : longFormKey(candidate.parts);
    for (const official of known.official) {
      const rank = official.key === candidate.key ? (strong ? 0 : 1) : official.key === shortKey ? 2 : -1;
      if (rank < 0) continue;
      const dated = postDay !== null && official.day !== null;
      const lag = dated ? postDay - official.day : 0;
      if (dated && (lag < -WINDOW_BEFORE_DAYS || lag > WINDOW_AFTER_DAYS)) continue;
      if (rank > 0 && (!dated || official.day !== latest)) continue;
      const distance = dated ? Math.abs(lag) : Infinity;
      const better = best === null || rank < best.rank || (rank === best.rank && (distance < best.distance
        || (distance === best.distance && compareParts(official.parts, best.parts) > 0)));
      if (better) best = {text: official.text, rank, distance, parts: official.parts};
    }
  }
  return best === null ? null : best.text;
}

function letters(word) {
  return word.replace(/[^a-z]/g, '').length;
}

// True when the post title names the game: every word of the search name with
// three or more letters and every number in it is a word of the title, and the
// name is not followed by another number there (that is a sequel: another game).
// Versions are taken out of the title first, so their digits never count.
function aboutGame(title, wanted) {
  const words = plainWords(title.replace(ANY_ENTITY, ' ').replace(DOTTED_NUMBER, ' ')).toLowerCase().split(' ');
  for (const word of wanted) {
    if ((letters(word) >= 3 || DIGITS.test(word)) && words.indexOf(word) === -1) return false;
  }
  for (let at = 0; at + wanted.length < words.length; at++) {
    let same = true;
    for (let i = 0; i < wanted.length && same; i++) same = words[at + i] === wanted[i];
    if (same) return !DIGITS.test(words[at + wanted.length]);
  }
  return true;
}

function isEnglish(text) {
  const lower = text.replace(ANY_ENTITY, ' ').toLowerCase();
  const words = new Set(lower.split(/[^a-z]+/));
  let found = 0;
  for (const word of ENGLISH_WORDS) {
    if (words.has(word)) found += 1;
  }
  if (found < ENGLISH_MIN_WORDS) return false;
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < lower.length; i++) {
    const code = lower.charCodeAt(i);
    if (code >= 97 && code <= 122) ascii += 1;
    else if (code > 127) other += 1;
  }
  return other * 100 <= ascii + other;
}

// A teaser says where the notes are, not what is in them: a short sentence that
// opens with "Read", "See", "Check" or "Find" and names the "patch notes".
function isTeaser(text) {
  return text.length < TEASER_MAX && TEASER_START.test(text) && text.toLowerCase().indexOf(TEASER_WORDS) !== -1;
}

/**
 * The notes in a site's search answer for one game, newest version first, at most six.
 * @param {unknown} json the parsed answer
 * @param {unknown} gameName the installed title's name
 * @param {{official?: Array<{version: string, date: string|null}|string>, installed?: string|null, ps4?: boolean}} versions
 *   the title's official versions with their days (a note is kept only for one of them, see
 *   pickVersion), its installed version, and whether it is a PS4 title
 * @param {(text: string) => string} opening the excerpt as plain text without the site's own
 *   opening, before it is cleaned
 * @returns {Array<{version: string, date: string|null, text: string}>}
 */
export function parsePosts(json, gameName, versions, opening) {
  if (!Array.isArray(json)) throw new SourceFormatError('unexpected post list shape');
  const name = searchName(gameName);
  const wanted = name === null ? [] : name.toLowerCase().split(' ');
  const known = knownVersions(versions);
  const kept = [];
  let withText = 0;
  for (const post of json.slice(0, MAX_POSTS)) {
    if (!isPlainObject(post)) continue;
    const rawTitle = rendered(post.title);
    const rawExcerpt = rendered(post.excerpt);
    if (rawTitle === null && rawExcerpt === null) continue;
    withText += 1;
    if (name === null || rawTitle === null || rawExcerpt === null) continue;

    const title = plainText(rawTitle);
    const date = cleanDate(post.date);
    const version = pickVersion(title, known, dayNumber(date));
    if (version === null || !aboutGame(title, wanted)) continue;
    const excerpt = plainText(rawExcerpt);
    if (!isEnglish(title + ' ' + excerpt)) continue;
    const text = cleanPatchNotes(opening(excerpt));
    if (text === null || isTeaser(text)) continue;
    // Posts of one site carry one date format, so the text itself orders them.
    const note = {version, date, text, stamp: date === null ? '' : post.date.trim()};

    // One note per version: the newest post; the first one seen among equals.
    const at = kept.findIndex(other => compareVersions(other.version, version) === 0);
    if (at === -1) kept.push(note);
    else if (note.stamp > kept[at].stamp) kept[at] = note;
  }
  // Items present but none looks like a post: the layout changed. Saying
  // "no notes" would be wrong, so fail the source instead.
  if (json.length > 0 && withText === 0) {
    throw new SourceFormatError('unexpected post entries');
  }
  // One text under two or more versions describes none of them: all of them go.
  const told = kept.filter(note => kept.every(other => other === note || other.text !== note.text));
  told.sort((a, b) => compareVersions(b.version, a.version));
  return told.slice(0, MAX_NOTES).map(note => ({version: note.version, date: note.date, text: note.text}));
}

/**
 * One search of a notes site for one title. `hint.official` are the title's official versions as
 * the cache holds them, [{version, date}] (refresh.js hands them to an adapter with
 * needsOfficialNewer; a bare version text counts as one without a date); without one
 * no note could be kept, so nothing is asked. `parse(json, name, versions)` reads the answer.
 * @returns {Promise<{notes: Array<{version: string, date: string|null, text: string}>}>}
 */
export async function fetchNotes(source, http, title, hint, parse) {
  const query = searchName(title.name);
  const official = isPlainObject(hint) && Array.isArray(hint.official) ? hint.official : [];
  // No usable name, or no version a note could be for: nothing to search for.
  if (query === null || !official.some(item => officialEntry(item) !== null)) return {notes: []};
  const url = source.url.split('{query}').join(encodeURIComponent(query));
  // Transport errors (HttpError) pass through untouched.
  const res = await http.get(url, {headers: {}, maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS});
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
  return {notes: parse(json, title.name, {official, installed: title.installedVersion, ps4: title.platform === 'ps4'})};
}
