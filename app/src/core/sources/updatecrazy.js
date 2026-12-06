// SPDX-License-Identifier: GPL-3.0-or-later
// updatecrazy.com adapter: unofficial patch notes for PS5 titles. The site is a
// WordPress news site that relays patch notes; its REST search is asked for the
// game's name and answers with posts [{date, title: {rendered}, excerpt: {rendered}}].
// The request never asks for a post's link, and nothing of a post is kept but
// {version, date, text}: the version read from the post title, the day of the
// post, and a short plain-text preview of the excerpt. Each of the three goes
// through its cleaner in formats.js, so no link survives.
// The site mixes languages and games in one answer; a post is used only when it
// is in English, names this game, states a version and says something about it
// (not a "read the patch notes" teaser, not one text repeated for several versions).

import {cleanVersion, cleanDate, cleanPatchNotes, SourceFormatError} from '../formats.js';
import {compareVersions} from '../version.js';
import {stripTags} from './wordpress.js';

const MAX_BYTES = 1048576;
// The site takes 4 to 12 s to answer a search; the native layer gives up at 30 s.
const TIMEOUT_MS = 25000;
const MAX_POSTS = 100;
const MAX_NOTES = 6;
const NAME_MAX = 60;
const TEXT_MAX = 4000;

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

// A sequel number is written either way ("Deliverance II", "Deliverance 2"); the site
// uses digits, and its search finds "II" inside other words. One-letter numerals
// ("V", "X") are left alone: they are more often a letter.
const ROMAN = new Map([['II', '2'], ['III', '3'], ['IV', '4'], ['VI', '6'], ['VII', '7'], ['VIII', '8'], ['IX', '9'], ['XI', '11'],
  ['XII', '12'], ['XIII', '13'], ['XIV', '14'], ['XV', '15'], ['XVI', '16'], ['XVII', '17'], ['XVIII', '18'], ['XIX', '19'], ['XX', '20']]);

// Version in a post title, tried in this order: after "Update", "Patch" or
// "Version"; v-prefixed; a bare three-part number. Digits and dots only.
const KEYWORD_VERSION = /(?:^|[^A-Za-z0-9])(?:update|patch|version)\s+v?(\d{1,3}(?:\.\d{1,3}){1,3})(?!\.?\d)/i;
const V_VERSION = /(?:^|[^A-Za-z0-9])v(\d{1,3}(?:\.\d{1,3}){1,3})(?!\.?\d)/i;
const BARE_VERSION = /(?:^|[^A-Za-z0-9.])(\d{1,3}\.\d{1,3}\.\d{1,3})(?!\.?\d)/;
const DOTTED_NUMBER = /\d+(?:\.\d+)+/g;
const DIGITS = /^[0-9]+$/;

// Typographic punctuation, as entity or as character, to its ASCII form (the
// notes cleaner would show the characters as "?").
const ELLIPSIS = /\[\s*(?:&hellip;|&#8230;|…)\s*\]|&hellip;|&#8230;|…/gi;
const DASH = /&#8211;|&#8212;|&ndash;|&mdash;|[–—]/gi;
const SINGLE_QUOTE = /&#8216;|&#8217;|&lsquo;|&rsquo;|[‘’]/gi;
const DOUBLE_QUOTE = /&#8220;|&#8221;|&ldquo;|&rdquo;|[“”]/gi;
const NO_BREAK_SPACE = /&#160;|&nbsp;| /gi;
const TRADEMARK = /&trade;|&reg;|&copy;|[™®©]/gi;
const ANY_ENTITY = /&#?[A-Za-z0-9]{1,10};/g;

// A post counts as English when its title and excerpt hold at least three
// different words of this list and at most 1% of their letters are not ASCII.
// On the site's posts: English 3 to 6 words and 0%; French, Polish and Japanese
// 0 to 2 words and 1.8% or more.
const ENGLISH_WORDS = ['the', 'and', 'is', 'of', 'with', 'for', 'are', 'this', 'that', 'now'];
const ENGLISH_MIN_WORDS = 3;

// The excerpts open with "<game> update <n> is now available ... According to
// the official <game> patch notes, ": the preview starts after that.
const LEAD_START = 'According to ';
const LEAD_END = 'patch notes, ';
const LEAD_SPAN = 80;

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
function plainWords(text) {
  const words = fold(text.replace(APOSTROPHE_S, '')).replace(/[^A-Za-z0-9]+/g, ' ').trim().split(' ');
  for (let i = 0; i < words.length; i++) {
    const digits = ROMAN.get(words[i]);
    if (digits !== undefined) words[i] = digits;
  }
  return words.join(' ');
}

// The text the site is searched for, or null when the name cannot be searched:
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

function versionIn(title) {
  const m = KEYWORD_VERSION.exec(title) || V_VERSION.exec(title) || BARE_VERSION.exec(title);
  return m ? cleanVersion(m[1]) : null;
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

function withoutLead(text) {
  const start = text.indexOf(LEAD_START);
  if (start === -1) return text;
  const end = text.toLowerCase().indexOf(LEAD_END, start);
  if (end === -1 || end - start > LEAD_SPAN) return text;
  const rest = text.slice(end + LEAD_END.length).trim();
  return rest === '' ? text : rest.charAt(0).toUpperCase() + rest.slice(1);
}

export function parseUpdatecrazyPosts(json, gameName) {
  if (!Array.isArray(json)) throw new SourceFormatError('unexpected post list shape');
  const name = searchName(gameName);
  const wanted = name === null ? [] : name.toLowerCase().split(' ');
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
    const version = versionIn(title);
    if (version === null || !aboutGame(title, wanted)) continue;
    const excerpt = plainText(rawExcerpt);
    if (!isEnglish(title + ' ' + excerpt)) continue;
    const text = cleanPatchNotes(withoutLead(excerpt));
    if (text === null || isTeaser(text)) continue;
    const date = cleanDate(post.date);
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

async function fetchTitle(source, http, title) {
  const query = searchName(title.name);
  // No usable name: nothing to search for.
  if (query === null) return {notes: []};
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
  return {notes: parseUpdatecrazyPosts(json, title.name)};
}

export const updatecrazy = {
  type: 'updatecrazy-notes',
  mode: 'title',
  kind: 'notes',
  // Asked only about a title for which an official source lists a newer version.
  needsOfficialNewer: true,
  appliesTo(title) {
    return title.platform === 'ps5' && searchName(title.name) !== null;
  },
  fetchTitle,
};
