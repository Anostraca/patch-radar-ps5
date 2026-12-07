// SPDX-License-Identifier: GPL-3.0-or-later
// Text for the screen: names, ages, versions, the status of a list row and the detail pane of one
// game. Pure: no framework import, so it runs in QuickJS on the console and in Node for tests.
//
// The renderer draws from baked fonts and one Text node holds at most 255 bytes, so everything
// shown passes through displayName and/or clip. Names and text a source wrote are drawn in a face
// with ASCII plus accented Latin; labels, numbers and table cells in one with ASCII only, and what
// goes there passes through plainAscii as well.

import {parseVersion, compareVersions, parseFirmware} from '../core/version.js';
import {ANY_FORMAT, formatKeys} from './model.js';

const MINUTE_MS = 60000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const MAX_DRAWABLE = 0x024f; // end of Latin Extended-B; anything above is replaced
const DEFAULT_CLIP_BYTES = 200;
const ELLIPSIS = '...';

const MAX_ENTRIES_PER_SOURCE = 3;
// The changelog is set closer than the tables. In sixths of a table row: what its rule and heading
// take, and one of its rows (a version's line, a line of text, the closing line).
const CHANGELOG_HEAD_SIXTHS = 9;
const CHANGELOG_ROW_SIXTHS = 5;
const CHANGELOG_ITEMS = 4; // lines of the newest version that has notes
const CHANGELOG_OLDER_ITEMS = 2; // and of every older one
const CHANGELOG_MIN_ITEMS = 2; // what the newest keeps when the tables want the room
const CHANGELOG_LINE_CHARS = 76; // what the detail pane shows of a line of running text at its text size, after a bullet
const CHANGELOG_LINE_BYTES = 240;
const NOTES_CUT_AT = 200; // a notes source keeps this much of a text: one that long was cut
const ROW_STATUS_CHARS = 23; // the most a list row's status holds: "1.041 -> 1.056 official", "-> 10.056 needs FW 14.00"
const TILE_SUB_CHARS = 24; // the line under a tile's number
// What fits after a store's version (`beside`, counted for a version of three groups, the widest)
// and on a row under it (`below`), in characters: when the official table stands next to the
// stores, and when the stores have the whole width.
const STORE_ROOM = {beside: 19, below: 36};
const STORE_ROOM_WIDE = {beside: 58, below: 80};
const DEFAULT_DETAIL_UNITS = 12;
const LINE_BYTES = 120;
const LABEL_BYTES = 40;
const CELL_BYTES = 40;
const RAW_VERSION_BYTES = 24;

const VERSION_TEXT = /^[vV]?(\d{1,3}(?:\.\d{1,3}){1,3})/;
const HAS_LETTER_OR_DIGIT = /[0-9A-Za-zÀ-ɏ]/;

const ARROW = '\u2192'; // baked into the font through extraGlyphs in assets.config.js
const UNKNOWN_TEXT = 'unknown';
const NO_SOURCES_TEXT = 'no sources';
const SOURCE_STATE_TEXT = {never: 'not checked', error: 'unavailable', 'no-data': 'not listed', off: 'off'};
const OFFICIAL_STATE_TEXT = {never: 'not checked', error: 'unavailable', 'no-data': 'no patches'};
const CHANGELOG_HEADING = 'Changelog';
const NO_NOTES_TEXT = {
  never: 'Notes for the newer versions: not checked yet.',
  error: 'Notes for the newer versions: unavailable.',
  'no-data': 'No notes found for the newer versions.',
};
const OFFICIAL_TAG = 'official'; // on an official source's own preview of its patch notes
const GAVE_UP_TEXT = 'gave up, retry later';
const STALE_MARK = 'stale';
const UNOFFICIAL_TAG = 'unofficial'; // on everything a source of kind 'notes' says
const NOTES_ID_PREFIX = /^notes-/;
const OFFICIAL_ID_PREFIX = /^official-/;

// What a store source shows: how many of its entries, with or without its "+ n more" row, whether
// an entry without a version is shown next to one that has a version, and whether a long note gets
// a row of its own. A block steps through these, fullest first, while the store blocks do not fit.
const STORE_LAYOUTS = [
  {entries: MAX_ENTRIES_PER_SOURCE, more: true, unknown: true, notes: true},
  {entries: MAX_ENTRIES_PER_SOURCE, more: true, unknown: true, notes: false},
  {entries: MAX_ENTRIES_PER_SOURCE, more: true, unknown: false, notes: false},
  {entries: 2, more: true, unknown: false, notes: false},
  {entries: 1, more: true, unknown: false, notes: false},
  {entries: 1, more: false, unknown: false, notes: false},
];

const list = value => (Array.isArray(value) ? value : []);

// UTF-8 length of one code point (the runtime has no TextEncoder).
function utf8Size(codePoint) {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

/** `text` cut to at most `maxBytes` UTF-8 bytes, ending in "..." when something was cut. */
export function clip(text, maxBytes = DEFAULT_CLIP_BYTES) {
  const value = text === null || text === undefined ? '' : String(text);
  let total = 0;
  for (const char of value) total += utf8Size(char.codePointAt(0));
  if (total <= maxBytes) return value;
  const room = maxBytes - ELLIPSIS.length;
  let out = '';
  let used = 0;
  for (const char of value) {
    const size = utf8Size(char.codePointAt(0));
    if (used + size > room) break;
    out += char;
    used += size;
  }
  return room < 0 ? '' : out + ELLIPSIS;
}

// What a character becomes on screen: itself, a plain stand-in, nothing (''), or null for "cannot draw".
function drawable(code, char) {
  if (code < 0x20 || (code >= 0x7f && code <= 0xa0)) return ' ';
  if (code === 0xa9 || code === 0xae) return ''; // copyright, registered
  if (code <= MAX_DRAWABLE) return char;
  if (code === 0x2122 || code === 0x2120) return ''; // trade mark, service mark
  if (code >= 0x200b && code <= 0x200d) return ''; // zero-width
  if (code === 0xfeff) return '';
  if ((code >= 0x2000 && code <= 0x200a) || code === 0x202f || code === 0x3000) return ' ';
  if ((code >= 0x2010 && code <= 0x2015) || code === 0x2212) return '-';
  if (code === 0x2018 || code === 0x2019 || code === 0x201a || code === 0x2032) return "'";
  if (code === 0x201c || code === 0x201d || code === 0x201e || code === 0x2033) return '"';
  if (code === 0x2026) return ELLIPSIS;
  if (code >= 0xff01 && code <= 0xff5e) return String.fromCharCode(code - 0xfee0); // full-width ASCII
  return null;
}

/**
 * A name the baked font can draw: marks such as (TM) dropped, typographic dashes and quotes made
 * plain, every other character above U+024F replaced by one "?" per run. Never throws.
 */
export function displayName(name) {
  if (typeof name !== 'string') return '';
  let out = '';
  let replaced = false;
  for (let i = 0; i < name.length; i++) {
    const shown = drawable(name.charCodeAt(i), name[i]);
    if (shown === null) {
      if (!replaced) out += '?';
      replaced = true;
    } else {
      out += shown;
      if (shown !== '') replaced = false;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** The name shown for a game; its title ID when the name has nothing readable left. */
export function gameLabel(game) {
  if (game === null || typeof game !== 'object') return '';
  const name = displayName(game.name);
  if (HAS_LETTER_OR_DIGIT.test(name)) return name;
  return typeof game.titleId === 'string' ? game.titleId : name;
}

/** How long ago the time `ms` was, seen from `now`; "never" for no time. */
export function ageText(ms, now) {
  if (typeof ms !== 'number' || !(ms > 0)) return 'never';
  const age = now - ms;
  if (!(age >= MINUTE_MS)) return 'just now';
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)} min ago`;
  if (age < DAY_MS) return `${Math.floor(age / HOUR_MS)} h ago`;
  return `${Math.floor(age / DAY_MS)} d ago`;
}

const MIN_UTC_OFFSET = -12 * 60; // minutes east of UTC: the westernmost zone
const MAX_UTC_OFFSET = 14 * 60; // and the easternmost

const isUtcOffset = minutes => Number.isInteger(minutes) && minutes >= MIN_UTC_OFFSET && minutes <= MAX_UTC_OFFSET;
const two = number => (number < 10 ? `0${number}` : String(number));

/**
 * The console's offset from UTC in minutes east (60 in Prague in winter), or null when the host
 * does not say. `info` is what DeviceInfo.get() gave. The runtime has no Date objects to ask
 * (only Date.now()), so the offset comes from `utcOffsetMinutes` in the device information (added
 * by the project's "utc offset" framework patch); without it the clock shows nothing.
 */
export function localOffsetMinutes(info) {
  const minutes = info !== null && typeof info === 'object' ? info.utcOffsetMinutes : null;
  return isUtcOffset(minutes) ? minutes : null;
}

/**
 * Date and time as the header shows them, "2026-12-06  19:42": the instant `ms` (since 1970, UTC)
 * on a clock `offsetMinutes` east of UTC. 24 hours, no seconds. Null without a usable offset or
 * instant: no time rather than a wrong one. Summer time is the caller's business: it is in the offset.
 * Computed with integers only (the runtime has no Date objects).
 */
export function clockText(ms, offsetMinutes) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || !isUtcOffset(offsetMinutes)) return null;
  const minutes = Math.floor(ms / MINUTE_MS) + offsetMinutes;
  const days = Math.floor(minutes / (24 * 60));
  const minuteOfDay = minutes - days * 24 * 60;
  // Days since 1970-01-01 to a date of the Gregorian calendar, in 400-year eras that start on a 1 March.
  const shifted = days + 719468;
  const era = Math.floor(shifted / 146097);
  const dayOfEra = shifted - era * 146097;
  const yearOfEra = Math.floor((dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365);
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthFromMarch = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthFromMarch + 2) / 5) + 1;
  const month = monthFromMarch < 10 ? monthFromMarch + 3 : monthFromMarch - 9;
  const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
  return `${year}-${two(month)}-${two(day)}  ${two(Math.floor(minuteOfDay / 60))}:${two(minuteOfDay % 60)}`;
}

/** Milliseconds from `ms` until the minute changes (a whole minute when it just did): the wait of the minute tick. */
export function msToNextMinute(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return MINUTE_MS;
  return MINUTE_MS - (ms - Math.floor(ms / MINUTE_MS) * MINUTE_MS);
}

/**
 * A version as it is drawn: "01.041.000" -> "1.041", "v01.052" -> "1.052", "03.000.005" -> "3.000.005".
 * No "v", no leading zero on the first group, no all-zero groups after the second; "?" when it is not a version.
 */
export function shortVersion(version) {
  if (parseVersion(version) === null) return '?';
  const groups = VERSION_TEXT.exec(version.trim())[1].split('.');
  while (groups.length > 2 && Number(groups[groups.length - 1]) === 0) groups.pop();
  groups[0] = String(Number(groups[0]));
  return groups.join('.');
}

/**
 * The firmware to compare against, always as "13.60": the configured one when it is set and
 * readable, else the console's own (also from the kernel's long form "13.600.001"), else null.
 */
export function firmwareText(raw, configured) {
  for (const candidate of [configured, raw]) {
    const parts = parseFirmware(candidate);
    if (parts !== null) return `${parts[0]}.${parts[1] < 10 ? '0' : ''}${parts[1]}`;
  }
  return null;
}

const sameVersion = (a, b) => parseVersion(a) !== null && parseVersion(b) !== null && compareVersions(a, b) === 0;

// The firmware that `version` needs according to the lines of one kind, when it is above the console's.
function firmwareNeededFor(game, kind, version) {
  for (const line of list(game.lines)) {
    if (!line || line.kind !== kind) continue;
    for (const entry of list(line.entries)) {
      if (entry && typeof entry.needsFirmware === 'string' && sameVersion(entry.version, version)) return entry.needsFirmware;
    }
  }
  return null;
}

// A piece of text and its colour group:
// 'plain' (white) | 'dim' (grey) | 'update' (cyan) | 'official' (violet) | 'warn' (amber).
const part = (text, tone) => ({text, tone});

const partsLength = pieces => pieces.reduce((sum, piece) => sum + piece.text.length, pieces.length - 1);

// "<installed> -> <new> <what>" when that fits the status column; else without the installed
// version, else without the arrow, else `what` alone. `what` may be missing.
function toVersion(game, version, tone, what) {
  const fresh = [part(shortVersion(version), tone)].concat(what ? [what] : []);
  const arrow = part(ARROW, 'dim');
  const choices = [[part(shortVersion(game.installedVersion), 'dim'), arrow].concat(fresh), [arrow].concat(fresh), fresh];
  return choices.find(pieces => partsLength(pieces) <= ROW_STATUS_CHARS) || (what ? [what] : fresh);
}

/**
 * The status at the end of a game's row as pieces {text, tone}, drawn one after the other.
 * Something newer always reads "-> <new>", after the installed version when there is room for it:
 * the new version is cyan when a store lists it, violet with "official" when only the official
 * source has it, white with an amber "needs FW x" when this firmware cannot run it. Else a grey
 * "up to date" or "unknown".
 */
export function rowStatus(game, formatVersion = null) {
  if (game === null || typeof game !== 'object') return [part(UNKNOWN_TEXT, 'dim')];
  // With the format filter on: the newest version in that format, which a store lists.
  if (parseVersion(formatVersion) !== null) {
    const firmware = firmwareNeededFor(game, 'store', formatVersion);
    if (firmware) return toVersion(game, formatVersion, 'plain', part(`needs FW ${firmware}`, 'warn'));
    return toVersion(game, formatVersion, 'update', null);
  }
  switch (game.status) {
    case 'update-listed': {
      const firmware = firmwareNeededFor(game, 'store', game.bestStoreVersion);
      if (firmware) return toVersion(game, game.bestStoreVersion, 'plain', part(`needs FW ${firmware}`, 'warn'));
      return toVersion(game, game.bestStoreVersion, 'update', null);
    }
    case 'official-not-listed':
      return toVersion(game, game.latestInstallable || game.latestOfficial, 'official', part('official', 'official'));
    case 'official-needs-fw': {
      const warning = part(game.latestOfficialFirmware ? `needs FW ${game.latestOfficialFirmware}` : 'needs newer FW', 'warn');
      return parseVersion(game.latestOfficial) === null ? [warning] : toVersion(game, game.latestOfficial, 'plain', warning);
    }
    case 'up-to-date':
      return [part('up to date', 'dim')];
    default:
      return [part(UNKNOWN_TEXT, 'dim')];
  }
}

const isEntry = entry => entry !== null && typeof entry === 'object';
const textOf = value => (typeof value === 'string' ? displayName(value) : '');
// For text drawn in the numeral face: it is baked with ASCII, the arrow, the middle dot and the ellipsis only.
const plainAscii = text => text.replace(/[^\x20-\x7e\u00b7\u2192\u2026]/g, '?');
// A text of several lines, each as textOf gives it.
const plainNotes = value => (typeof value === 'string' ? value.split(/[\r\n]+/).map(textOf).filter(line => line !== '').join('\n') : '');

// The official entries of every official source as one list, one per version, newest first. A
// fact (size, date, notes, firmware) is the first one stated for the version.
function mergeOfficial(official) {
  const merged = [];
  for (const source of official) {
    for (const entry of list(source.entries)) {
      if (!isEntry(entry) || parseVersion(entry.version) === null) continue;
      let found = merged.find(other => compareVersions(other.version, entry.version) === 0);
      if (!found) {
        found = {version: entry.version, newer: false, needsFirmware: null, size: '', date: '', notes: '', notesChars: null, notesShown: 0, notesSource: ''};
        merged.push(found);
      }
      if (entry.newer) found.newer = true;
      if (!found.needsFirmware && typeof entry.needsFirmware === 'string') found.needsFirmware = entry.needsFirmware;
      if (!found.size) found.size = textOf(entry.size);
      if (!found.date) found.date = textOf(entry.date);
      if (!found.notes && plainNotes(entry.notes) !== '') {
        found.notes = plainNotes(entry.notes);
        // How long the whole text is, when what the source gives is only its start.
        found.notesChars = Number.isSafeInteger(entry.notesChars) && entry.notesChars > entry.notes.length ? entry.notesChars : null;
        found.notesShown = entry.notes.length;
        found.notesSource = textOf(source.sourceId);
      }
    }
  }
  return merged.sort((a, b) => compareVersions(b.version, a.version));
}

// What a readout tile says under its number, as pieces {text, tone}.
const tile = (label, value, tone, sub = [], isVersion = false, frame = false) => ({label, value, isVersion, tone, frame, sub});

function installedTile(game) {
  if (parseVersion(game.installedVersion) === null) return tile('Installed', UNKNOWN_TEXT, 'dim', [part('could not be read', 'dim')]);
  return tile('Installed', shortVersion(game.installedVersion), 'plain', [part('on this console', 'dim')], true);
}

// Source names for one line: all of them, or the first ones and a count of the rest.
function sourceNames(names, room) {
  let text = names.join(', ');
  for (let shown = names.length - 1; shown >= 1 && text.length > room; shown--) {
    text = `${names.slice(0, shown).join(', ')} + ${names.length - shown} more`;
  }
  return clip(text, LINE_BYTES);
}

// "In stores": the highest version a store lists and which stores list it. Framed only when that
// version is newer than the installed one and this firmware can run it.
function storesTile(game, stores) {
  if (stores.length === 0) return tile('In stores', NO_SOURCES_TEXT, 'dim');
  let best = null;
  let listed = false;
  for (const source of stores) {
    if (source.state !== 'ok') continue;
    for (const entry of list(source.entries)) {
      if (!isEntry(entry)) continue;
      listed = true;
      if (parseVersion(entry.version) !== null && (best === null || compareVersions(entry.version, best) > 0)) best = entry.version;
    }
  }
  if (!listed) {
    // Nothing listed anywhere: "not listed" when a store answered, else why nothing is known.
    const states = stores.map(source => (source.state === 'ok' ? 'no-data' : source.state));
    const state = states.includes('no-data') ? 'no-data' : states.includes('never') ? 'never' : 'error';
    return tile('In stores', SOURCE_STATE_TEXT[state], 'dim');
  }
  // The stores that list the best version; without any version, those that list the game at all.
  const has = entry => isEntry(entry) && (best === null || sameVersion(entry.version, best));
  const names = [];
  let firmware = null;
  for (const source of stores) {
    if (source.state !== 'ok') continue;
    const found = list(source.entries).filter(has);
    if (found.length === 0) continue;
    names.push(textOf(source.sourceId));
    for (const entry of found) if (!firmware && typeof entry.needsFirmware === 'string') firmware = entry.needsFirmware;
  }
  const from = [part(sourceNames(names, TILE_SUB_CHARS), 'dim')];
  if (best === null) return tile('In stores', 'listed', 'plain', [part('version unknown', 'dim')]);
  const order = parseVersion(game.installedVersion) !== null ? compareVersions(best, game.installedVersion) : 0;
  if (order > 0 && firmware) return tile('In stores', shortVersion(best), 'plain', [part(`needs FW ${firmware}`, 'warn')], true);
  return tile('In stores', shortVersion(best), order > 0 ? 'update' : order < 0 ? 'dim' : 'plain', from, true, order > 0);
}

// "Official latest": the newest official version, and its date or what stands in the way of it.
function officialTile(game, official, merged) {
  if (official.length === 0) return tile('Official latest', NO_SOURCES_TEXT, 'dim');
  const stale = official.some(source => source.stale) ? [part(STALE_MARK, 'warn')] : [];
  if (merged.length === 0) {
    // No patch data: say why, the worst state of the official sources first.
    const states = official.map(source => source.state);
    const state = states.includes('error') ? 'error' : states.includes('never') ? 'never' : 'no-data';
    return tile('Official latest', OFFICIAL_STATE_TEXT[state], 'dim', stale);
  }
  const latest = merged[0];
  const sub = [];
  // One short line: a firmware warning takes the place of the date (the table has it).
  if (latest.needsFirmware) sub.push(part(`needs FW ${latest.needsFirmware}`, 'warn'));
  else if (sameVersion(latest.version, game.installedVersion)) sub.push(part('same as installed', 'dim'));
  else if (latest.date) sub.push(part(clip(latest.date, CELL_BYTES), 'dim'));
  const onlyOfficial = game.status === 'official-not-listed' && latest.newer && !latest.needsFirmware;
  return tile('Official latest', shortVersion(latest.version), onlyOfficial ? 'official' : 'plain', sub.concat(stale), true);
}

const stateRow = (source, mark, text) => ({kind: 'state', source, mark, text: clip(text, LINE_BYTES)});

// The table of official versions newer than the installed one, in at most `room` rows: the newest
// ones, and a count of the rest when they do not all fit.
function officialTable(newer, room) {
  const count = newer.length <= room ? newer.length : Math.max(1, room - 1);
  const rows = newer.slice(0, count).map(entry => ({
    kind: 'official',
    version: shortVersion(entry.version),
    date: clip(plainAscii(entry.date), CELL_BYTES),
    size: clip(plainAscii(entry.size), CELL_BYTES),
    warn: entry.needsFirmware ? `needs FW ${entry.needsFirmware}` : '',
  }));
  if (count < newer.length && room > 1) rows.push(stateRow('', '', `+ ${newer.length - count} older`));
  return {heading: 'Official, newer than installed', mark: '', rows};
}

// ---------- changelog ----------

// Words a line of patch notes opens with when it is one of a list of changes ("fixes a crash, adds
// a mode and improves loading"), and what follows such a word when it is a thing instead ("fixes for").
const NOTE_VERB = '(?:add(?:s|ed)|fix(?:es|ed)|improve[sd]|remove[sd]|update[sd]|introduce[sd]|brings|include[sd]|resolve[sd]|address(?:es|ed)'
  + '|adjust(?:s|ed)|reduce[sd]|increase[sd]|change[sd]|tweak(?:s|ed)|enable[sd]|restore[sd]|rebalance[sd]|balance[sd]|optimi[sz]e[sd]'
  + '|correct(?:s|ed)|polish(?:es|ed)|rework(?:s|ed)|unlock(?:s|ed)|implement(?:s|ed))';
const NOT_A_THING = '(?!\\s+(?:for|to|and|in|on|of|from|is|are|were)\\b)';
const LIST_START = new RegExp(`^${NOTE_VERB}\\b${NOT_A_THING}`, 'i');
const LIST_BREAK = new RegExp(`(?:,\\s+(?:and\\s+)?|\\s+and\\s+)(?=(?:also\\s+)?${NOTE_VERB}\\b${NOT_A_THING})`, 'gi');
// What says that a text was a list of bullets, and where the next one starts.
const BULLET_START = /^\s*[-*•·]\s+/;
const BULLET_BREAK = /\s+[-*•·]\s+/;
const BLOCK_BREAK = /\s*(?:[\r\n]+|;|\s•\s)\s*/;
const SENTENCE_END = /[.!?]\s+/g;
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|vs|approx|incl|no|v)$/i;
const STARTS_SENTENCE = /^[0-9"'([*•-]/;
const CUT_MARK = /[\s,;]*(?:\.{3,}|…)\s*$/;
// The word a third-person verb is: "adds", "fixes", "hides" - not "is", "has" or "notes".
const DOES = '(?=[a-z]+s\\b)(?!(?:is|has|was|its|this|does|notes|details)\\b)';
// Openings that carry nothing, each cut once, in this order: where the text is from, who released
// what ("... has released update 1.04 today, and this adds" -> "adds"), and a subject that only
// names the update ("The latest <game> patch 1.5.6 adds", "<game> update 1.04 fixes", "It also adds").
const LEAD_INS = [
  /^according to (?:the )?(?:official |full )?(?:patch |release )?notes,\s*/i,
  new RegExp('^(?:as expected,\\s+)?[^.;:!?]{0,120}?\\b(?:has|have)\\s+(?:just\\s+|now\\s+)?(?:released|pushed out|rolled out|deployed|launched|dropped|put out)\\b'
    + `(?:[^.;:!?]|\\.(?=\\d)){0,100}?,\\s+(?:and\\s+)?(?:this|it|which)\\s+(?:one\\s+)?(?:also\\s+)?${DOES}`, 'i'),
  new RegExp('^(?:[Tt]he|[Tt]his)\\s+(?:(?:latest|new|newest|small|big|major|minor|free)\\s+)*(?:[A-Z0-9][A-Za-z0-9\'’:&.-]*\\s+){0,6}?'
    + `(?:patch|update|hotfix|version)(?:\\s+v?\\d+(?:\\.\\d+)*)?\\s+(?:also\\s+)?${DOES}`),
  new RegExp(`^(?:[A-Z0-9][A-Za-z0-9'’:&.-]*\\s+){0,6}?(?:[Pp]atch|[Uu]pdate|[Hh]otfix|[Vv]ersion)\\s+v?\\d+(?:\\.\\d+)*\\s+(?:also\\s+)?${DOES}`),
  new RegExp(`^(?:[Ii]t|[Tt]his)\\s+(?:also\\s+)?${DOES}`),
];
// A line that says where the notes are, or only that the update is out: nothing of what is in it.
const TEASER_START = /^(?:read|see|check|find|head|click|visit)\b/i;
const TEASER_WORDS = /\b(?:notes|details|below|here|changelog|link)\b/i;
const TEASER_WHOLE = /^(?:here(?:'s| is| are)|(?:the )?full (?:patch )?notes|patch notes)\b/i;
const IS_OUT = /\b(?:update|patch|hotfix|version)\b[^,]{0,40}\b(?:is|are)\s+(?:now\s+|currently\s+)?(?:available|live|out|rolling out)\b/i;
// What a line that was cut may end in: words that only lead on to what is missing.
const DANGLING = /[\s,]+(?:and|or|the|a|an|to|of|with|for|in|on|that|which|as|by|at|is|are|this|it)$/i;
const CUT_MIN_WORDS = 4; // a cut line shorter than this says nothing ("Fixed an issue")

// `text` at its sentence ends: after ". ", "! " or "? " when a capital, a digit or a bullet follows
// and what stands before the stop is not an abbreviation.
function sentences(text) {
  const parts = [];
  let start = 0;
  SENTENCE_END.lastIndex = 0;
  for (let match = SENTENCE_END.exec(text); match !== null; match = SENTENCE_END.exec(text)) {
    const next = text.charAt(match.index + match[0].length);
    if (next === '' || !(next.toLowerCase() !== next || STARTS_SENTENCE.test(next))) continue;
    if (match[0][0] === '.' && ABBREVIATION.test(text.slice(start, match.index))) continue;
    parts.push(text.slice(start, match.index + 1));
    start = match.index + match[0].length;
  }
  parts.push(text.slice(start));
  return parts;
}

function withoutLeadIn(text) {
  let rest = text;
  for (const opening of LEAD_INS) rest = rest.replace(opening, '');
  return rest;
}

// At most `maxChars` characters of `line`: cut after a word, "..." in place of the rest.
function capLine(line, maxChars) {
  const chars = Array.from(line);
  if (chars.length <= maxChars) return line;
  const room = Math.max(1, maxChars - ELLIPSIS.length);
  const head = chars.slice(0, room + 1).join('');
  const space = head.lastIndexOf(' ');
  const kept = space > 0 ? head.slice(0, space) : chars.slice(0, room).join('');
  return kept.replace(/[\s.,;:!?-]+$/, '') + ELLIPSIS;
}

/**
 * What a text of patch notes says, as short lines: at most `maxItems` of them, each at most
 * `maxChars` characters. Only cuts and splits what is there; no word is added or changed.
 *
 * The text is taken apart at line breaks, ";" and bullets, at sentence ends, and inside a list of
 * changes before each of its verbs ("fixed a crash, improved loading and added a mode"); a comma
 * alone splits nothing. An opening that carries nothing goes (see LEAD_INS). A line loses its
 * closing stop and starts with a capital. Left out: a line with no letter in it, one that only
 * points at the notes or says the update is out, and one that was said already. A line too long
 * ends in "..." after a word. `cut` says the text is the start of a longer one (so does a text
 * that ends in "..."): its last line then ends in "...", or goes when too little of it is left.
 */
export function summariseNotes(text, {maxItems = CHANGELOG_ITEMS, maxChars = CHANGELOG_LINE_CHARS, cut = false} = {}) {
  if (typeof text !== 'string') return [];
  const wasCut = cut === true || CUT_MARK.test(text);
  const whole = text.replace(CUT_MARK, '');
  const bullets = BULLET_START.test(whole);
  const raw = [];
  for (const block of whole.split(BLOCK_BREAK)) {
    for (const bullet of bullets ? block.replace(BULLET_START, '').split(BULLET_BREAK) : [block]) {
      for (const sentence of sentences(bullet.trim())) {
        const said = withoutLeadIn(sentence.trim());
        raw.push(...(LIST_START.test(said) ? said.split(LIST_BREAK) : [said]));
      }
    }
  }
  const lines = [];
  const seen = new Set();
  for (let i = 0; i < raw.length; i++) {
    const last = wasCut && i === raw.length - 1;
    let line = raw[i].replace(BULLET_START, '').trim().replace(/[\s.,;:]+$/, '');
    if (last) {
      if (line.split(' ').length < CUT_MIN_WORDS && lines.length > 0) continue;
      while (DANGLING.test(line)) line = line.replace(DANGLING, '');
      line = line.replace(/[\s.,;:-]+$/, '');
    }
    if (!HAS_LETTER_OR_DIGIT.test(line)) continue;
    if ((TEASER_START.test(line) && TEASER_WORDS.test(line)) || TEASER_WHOLE.test(line)) continue;
    if (IS_OUT.test(line) && line.indexOf(',') === -1) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const shown = capLine(line.charAt(0).toUpperCase() + line.slice(1), maxChars);
    lines.push(clip(last && !shown.endsWith(ELLIPSIS) ? shown + ELLIPSIS : shown, CHANGELOG_LINE_BYTES));
  }
  return lines.slice(0, Math.max(0, maxItems));
}

const sourceName = (sourceId, prefix) => plainAscii(clip(textOf(sourceId).replace(prefix, '') || textOf(sourceId), LABEL_BYTES));

// The changelog of the official versions newer than the installed one (`newer`, from mergeOfficial,
// newest first): one entry per version that has notes. A version's text is the official source's
// own preview of its patch notes or what a notes source (an unofficial site) wrote about it: the
// longer one, the official one among equals, and the next one when that says nothing.
function buildChangelog(newer, notes) {
  const entries = [];
  for (const patch of newer) {
    const texts = [];
    if (patch.notes) {
      texts.push({
        text: patch.notes, cut: patch.notesChars !== null, date: '', mark: '',
        from: [sourceName(patch.notesSource, OFFICIAL_ID_PREFIX), OFFICIAL_TAG].concat(patch.notesChars !== null ? [`first ${patch.notesShown} of ${patch.notesChars} chars`] : []),
      });
    }
    for (const source of notes) {
      const note = source.state === 'ok'
        ? list(source.entries).find(entry => isEntry(entry) && plainNotes(entry.notes) !== '' && (entry.version === patch.version || sameVersion(entry.version, patch.version)))
        : undefined;
      if (!note) continue;
      const text = plainNotes(note.notes);
      texts.push({
        text, cut: note.notes.length >= NOTES_CUT_AT, date: textOf(note.date), mark: source.stale ? STALE_MARK : '',
        from: [sourceName(source.sourceId, NOTES_ID_PREFIX), UNOFFICIAL_TAG],
      });
    }
    texts.sort((a, b) => b.text.length - a.text.length);
    for (const found of texts) {
      const items = summariseNotes(found.text, {maxItems: entries.length === 0 ? CHANGELOG_ITEMS : CHANGELOG_OLDER_ITEMS, cut: found.cut});
      if (items.length === 0) continue;
      // The day the version came out; the day of the note where the official source has none.
      const date = plainAscii(clip(patch.date || found.date, CELL_BYTES));
      entries.push({version: shortVersion(patch.version), meta: (date ? [date] : []).concat(found.from).join(' · '), mark: found.mark, items});
      break;
    }
  }
  return entries;
}

/**
 * The changelog entries of one game, newest version first: {version, meta, mark, items}. `meta` is
 * what is known about the text: the version's day, the source's name and "official" or
 * "unofficial", and for a preview how much of the text it is; `items` are its lines (see
 * summariseNotes), four at most for the newest version and two for an older one.
 */
export function changelogEntries(game) {
  if (game === null || typeof game !== 'object') return [];
  const sources = list(game.lines).filter(source => source !== null && typeof source === 'object');
  const newer = mergeOfficial(sources.filter(source => source.kind === 'official')).filter(entry => entry.newer);
  return buildChangelog(newer, sources.filter(source => source.kind === 'notes'));
}

/**
 * What of `entries` fits `lines` rows, a row per version and per line of it: {entries, more}.
 * The newest first, each with as many of its lines as fit and one at least; `more` counts the
 * versions left out, and the line that says so has its row kept.
 */
export function fitChangelog(entries, lines) {
  const all = list(entries);
  const shown = [];
  let used = 0;
  for (let i = 0; i < all.length; i++) {
    // Not the last one: a row stays free for the count of the rest.
    const room = lines - used - 1 - (i < all.length - 1 ? 1 : 0);
    if (room < 1) break;
    const count = Math.min(all[i].items.length, room);
    shown.push({...all[i], items: all[i].items.slice(0, count)});
    used += 1 + count;
  }
  const more = all.length - shown.length;
  // Rows no version needed go to lines that were held back, the newest version first.
  let spare = lines - used - (more > 0 ? 1 : 0);
  for (let i = 0; i < shown.length && spare > 0; i++) {
    const extra = Math.min(spare, all[i].items.length - shown[i].items.length);
    shown[i].items = all[i].items.slice(0, shown[i].items.length + extra);
    spare -= extra;
  }
  return {entries: shown, more};
}

// Why there is no text, in one line: nothing found where a notes source was checked, else the worst of what stood in the way.
function noNotesText(notes) {
  const states = notes.map(source => source.state);
  return NO_NOTES_TEXT[states.includes('ok') || states.includes('no-data') ? 'no-data' : states.includes('error') ? 'error' : 'never'];
}

// Cyan only for a version newer than the installed one that this firmware can run; grey for an older one.
function storeTone(entry, installed) {
  if (entry.newer) return entry.needsFirmware ? 'plain' : 'update';
  return parseVersion(installed) !== null && compareVersions(entry.version, installed) < 0 ? 'dim' : 'plain';
}

// The rows of one store source: its state, or one row per version it lists. What a source wrote
// next to an entry (its note, and the version text it used when the app had to read it another
// way) stands after the version when it fits `room.beside`. A note that does not fit gets a row of
// its own (`room.below` wide) while the layout has rows for that, else it stays on the entry's row,
// cut by the renderer.
function storeRows(source, installed, layout, room, format) {
  const mark = source.stale ? STALE_MARK : '';
  const name = clip(plainAscii(textOf(source.sourceId)), LABEL_BYTES);
  if (source.state !== 'ok') return [stateRow(name, mark, SOURCE_STATE_TEXT[source.state] || SOURCE_STATE_TEXT['no-data'])];
  let entries = list(source.entries).filter(isEntry);
  if (!layout.unknown) {
    const known = entries.filter(entry => parseVersion(entry.version) !== null);
    if (known.length > 0) entries = known;
  }
  const out = [];
  entries.slice(0, layout.entries).forEach((entry, index) => {
    const first = index === 0;
    const facts = [displayName(list(entry.formats).join(', ')), displayName(list(entry.regions).join(', '))].filter(text => text !== '').join(' · ');
    if (parseVersion(entry.version) === null) {
      const said = ['listed, version unknown'];
      if (facts) said.push(facts);
      // What the source wrote instead of a version ("Latest"), when it is readable.
      const raw = textOf(entry.version);
      if (HAS_LETTER_OR_DIGIT.test(raw)) said.push(`(${clip(raw, RAW_VERSION_BYTES)})`);
      out.push(stateRow(first ? name : '', first ? mark : '', plainAscii(said.join(' · '))));
      return;
    }
    const warn = entry.needsFirmware ? `needs FW ${entry.needsFirmware}` : '';
    const wrote = textOf(entry.listedAs);
    const listedAs = wrote !== '' ? `listed as ${clip(wrote, RAW_VERSION_BYTES)}` : '';
    const note = textOf(entry.note);
    const beside = [first ? mark : '', warn, plainAscii(facts)].filter(text => text !== '').join(' ').length;
    const fits = text => beside + (beside > 0 ? 1 : 0) + text.length <= room.beside;
    const both = [listedAs, note].filter(text => text !== '').join(' · ');
    // Both when they fit, else the note alone; a row of its own is for a note that does not fit
    // either. "listed as" goes where there is room or nowhere.
    const below = note !== '' && !fits(both) && !fits(note) && layout.notes;
    const inline = below ? '' : fits(both) ? both : note;
    const match = format === null ? null : formatKeys(entry).includes(format);
    out.push({
      kind: 'store',
      match,
      source: first ? name : '',
      mark: first ? mark : '',
      version: shortVersion(entry.version),
      tone: storeTone(entry, installed),
      warn,
      facts: clip(plainAscii(facts), CELL_BYTES),
      note: clip(inline, LINE_BYTES),
    });
    if (below) out.push({kind: 'note', match, text: clip(both.length <= room.below ? both : note, LINE_BYTES)});
  });
  if (layout.more && entries.length > layout.entries) out.push(stateRow('', '', `+ ${entries.length - layout.entries} more`));
  if (out.length === 0) out.push(stateRow(name, mark, SOURCE_STATE_TEXT['no-data']));
  return out;
}

// The next layout that makes the block shorter, or null when it is as short as it gets.
function shorter(block, installed, room, format) {
  for (let step = block.step + 1; step < STORE_LAYOUTS.length; step++) {
    const rows = storeRows(block.source, installed, STORE_LAYOUTS[step], room, format);
    if (rows.length < block.rows.length) return {step, rows};
  }
  return null;
}

// Every store block in at most `most` rows. Each starts in full; while they do not fit, one block
// takes its next shorter layout: the one that loses least by it (the earliest layout), among those
// the longest block, the last one among equals. So notes on rows of their own go first, then
// entries without a version, then versions. When even the shortest layouts do not fit: what fits
// of them and a count of the rest.
function storeBlocks(stores, installed, most, room, format) {
  const blocks = stores.map(source => ({source, step: 0, rows: storeRows(source, installed, STORE_LAYOUTS[0], room, format)}));
  let total = blocks.reduce((sum, block) => sum + block.rows.length, 0);
  while (total > most) {
    let pick = null;
    for (const block of blocks) {
      const next = shorter(block, installed, room, format);
      if (next === null) continue;
      const better = pick === null || next.step < pick.next.step
        || (next.step === pick.next.step && block.rows.length >= pick.block.rows.length);
      if (better) pick = {block, next};
    }
    if (pick === null) break;
    total -= pick.block.rows.length - pick.next.rows.length;
    Object.assign(pick.block, pick.next);
  }
  const body = blocks.reduce((all, block) => all.concat(block.rows), []);
  if (body.length <= most) return body;
  const kept = Math.max(0, most - 1);
  return body.slice(0, kept).concat([stateRow('', '', `+ ${body.length - kept} more lines`)]);
}

// How old what is on screen is. A notes source says nothing about that.
function checkedText(game, sources, now) {
  const dated = sources.filter(source => source.kind !== 'notes');
  const allOld = dated.length > 0 && dated.every(source => source.stale === true || source.state === 'error');
  const age = typeof game.checkedAt === 'number' && game.checkedAt > 0 ? ageText(game.checkedAt, now) : null;
  // Nothing on screen is from a check that just worked: say how old the last good one is.
  return allOld ? `last good check ${age || 'never'}` : age ? `checked ${age}` : 'not all checked yet';
}

/**
 * The detail pane of one game: {tiles, official, stores, notes}.
 *
 * `tiles` are three readouts {label, value, isVersion, tone, frame, sub: [{text, tone}]}: Installed,
 * In stores, Official latest. They are always there; `value` is a version or, with isVersion
 * false, a word for why there is none; `sub` is the one line under it; `frame` marks the tile that
 * holds a version to get (In stores, when a store lists a newer one this firmware can run).
 *
 * Under them stand two tables side by side, each {heading, mark, rows} or null:
 *   official  the official versions newer than the installed one, rows {kind: 'official', version,
 *             date, size, warn} and a last {kind: 'state'} row counting those that did not fit;
 *             null when there is none (the stores then have the whole width);
 *   stores    one block per store source: rows {kind: 'store', source, mark, version, tone, warn,
 *             facts, note} per listed version, {kind: 'note', text} for a note too long for its
 *             entry's row, and {kind: 'state', source, mark, text} for everything else; the
 *             heading says when the game was last checked. Without a store source: no rows.
 *             With a `format` of the format filter other than ANY, a version's rows also say
 *             whether it is listed in that format (`match`: true or false; null without one).
 *             A store the owner turned off (`offStores`, ids) keeps one row that says "off".
 * and under those `changelog`, {heading, entries, note} or null: what is known about the official
 * versions newer than the installed one, newest first. An entry is {version, meta, mark, items}
 * (see changelogEntries); `note` is one closing line: how many older versions with notes did not
 * fit, or that no notes were found. Null when the game is up to date, and when there is neither
 * a text nor a notes source to have one from.
 * `mark` is 'stale' where a source's last check failed and what it shows is older.
 * tone: 'plain' | 'dim' | 'update' | 'official' | 'warn'.
 *
 * The pane has `maxUnits` rows under the tiles: each table may be that tall less what the changelog
 * keeps (its heading, a row for the newest version, two for its lines and one for the count of the
 * rest; its rows are lower than a table's, five to their six, its heading one and a half). The
 * changelog then has the room the tables leave (see fitChangelog). What does not fit a table gives
 * way in turn: a note on a row
 * of its own, a store's entry without a version next to one with a version, then the versions of
 * the stores (every store keeps a row); the official table ends in a count of the older versions.
 */
export function detailView(game, now, maxUnits = DEFAULT_DETAIL_UNITS, offStores = [], format = ANY_FORMAT) {
  if (game === null || typeof game !== 'object') return {tiles: [], official: null, stores: null, changelog: null};
  const sources = list(game.lines).filter(source => source !== null && typeof source === 'object');
  const official = sources.filter(source => source.kind === 'official');
  const notes = sources.filter(source => source.kind === 'notes');
  const stores = sources.filter(source => source.kind !== 'official' && source.kind !== 'notes');
  const merged = mergeOfficial(official);
  const tiles = [installedTile(game), storesTile(game, stores), officialTile(game, official, merged)];
  if (sources.length === 0) return {tiles, official: null, stores: null, changelog: null};

  const newer = merged.filter(entry => entry.newer);
  const entries = buildChangelog(newer, notes);
  const headed = newer.length > 0 && (entries.length > 0 || notes.length > 0);
  // What the changelog keeps whatever the tables hold, in its rows and in theirs.
  const kept = entries.length === 0 ? 1 : 1 + Math.min(CHANGELOG_MIN_ITEMS, entries[0].items.length) + (entries.length > 1 ? 1 : 0);
  const taken = headed ? Math.ceil((CHANGELOG_HEAD_SIXTHS + CHANGELOG_ROW_SIXTHS * kept) / 6) : 0;
  const most = Math.max(1, maxUnits - taken);
  const table = newer.length > 0 ? officialTable(newer, most) : null;
  const checked = checkedText(game, sources, now);
  // After the stores in use: those turned off, which say only that.
  const listed = stores.concat(list(offStores).filter(id => typeof id === 'string' && id !== '')
    .map(sourceId => ({sourceId, kind: 'store', state: 'off', stale: false, entries: []})));
  const chosen = typeof format === 'string' && format !== ANY_FORMAT ? format : null;
  const rows = listed.length ? storeBlocks(listed, game.installedVersion, most, table ? STORE_ROOM : STORE_ROOM_WIDE, chosen) : [];
  let changelog = null;
  if (headed) {
    const left = (maxUnits - Math.max(table ? table.rows.length : 0, rows.length)) * 6 - CHANGELOG_HEAD_SIXTHS;
    const fitted = fitChangelog(entries, Math.max(1, Math.floor(left / CHANGELOG_ROW_SIXTHS)));
    const older = fitted.entries.length > 0 ? 'older ' : '';
    const note = entries.length === 0 ? noNotesText(notes)
      : fitted.more > 0 ? `+ ${fitted.more} ${older}version${fitted.more === 1 ? '' : 's'} with notes` : '';
    changelog = {heading: CHANGELOG_HEADING, entries: fitted.entries, note};
  }
  return {
    tiles,
    official: table,
    stores: {heading: listed.length ? `Stores · ${checked}` : checked, mark: '', rows},
    changelog,
  };
}

/**
 * Sources screen: one row per configured source, {key, id, tag, enabled: 'on' | 'off', lastOk: age text, error}.
 * `key` is the source's id as it is; `id` is that id as the numeral face draws it.
 * `error` is the last error, or that the source gave up for now when it left no error text.
 * `tag` is 'unofficial' for a source whose adapter (in `adapters`, by the source's type) is of kind 'notes'.
 */
export function sourceRows(sources, state, now, adapters) {
  const health = state !== null && typeof state === 'object' && state.sources !== null && typeof state.sources === 'object' ? state.sources : {};
  const known = adapters !== null && typeof adapters === 'object' ? adapters : {};
  const rows = [];
  for (const source of list(sources)) {
    if (source === null || typeof source !== 'object' || typeof source.id !== 'string') continue;
    const entry = Object.prototype.hasOwnProperty.call(health, source.id) ? health[source.id] : null;
    const adapter = Object.prototype.hasOwnProperty.call(known, source.type) ? known[source.type] : null;
    rows.push({
      key: source.id,
      id: clip(plainAscii(displayName(source.id)), LABEL_BYTES),
      tag: adapter && adapter.kind === 'notes' ? UNOFFICIAL_TAG : '',
      enabled: source.enabled ? 'on' : 'off',
      lastOk: ageText(entry ? entry.lastOk : null, now),
      error: entry && typeof entry.error === 'string' && entry.error !== '' ? clip(displayName(entry.error), DEFAULT_CLIP_BYTES)
        : entry && entry.gaveUp === true ? GAVE_UP_TEXT : '',
    });
  }
  return rows;
}
