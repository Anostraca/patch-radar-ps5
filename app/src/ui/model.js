// SPDX-License-Identifier: GPL-3.0-or-later
// View-model helpers for the game list: filter tabs, the format filter, row order, header counts
// and the debug record. Pure: no framework import, so it runs in QuickJS on the console and in
// Node for tests.

import {compareVersions, parseVersion} from '../core/version.js';

export const FILTERS = ['all', 'updates', 'needsfw', 'current', 'unknown', 'hidden'];

export const FILTER_LABELS = {all: 'All', updates: 'Updates', needsfw: 'Needs FW', current: 'Up to date', unknown: 'Unknown', hidden: 'Hidden'};

// Row order: games with something newer first.
const STATUS_ORDER = ['update-listed', 'official-not-listed', 'official-needs-fw', 'up-to-date', 'unknown'];
const UPDATE_STATUSES = ['update-listed', 'official-not-listed', 'official-needs-fw'];

const MAX_SCAN_ERRORS = 20;
const MAX_ERROR_CHARS = 200;
// A word holding a link: the debug record never carries one.
const LINK_WORD = /\S*(?::\/\/|www\.)\S*/gi;

const list = value => (Array.isArray(value) ? value : []);
const isGame = game => game !== null && typeof game === 'object' && typeof game.titleId === 'string';

// A status this build does not know sorts with "unknown".
function rank(status) {
  const at = STATUS_ORDER.indexOf(status);
  return at < 0 ? STATUS_ORDER.length - 1 : at;
}

const sortName = game => (typeof game.name === 'string' ? game.name.toLowerCase() : '');

function passes(game, filter) {
  if (filter === 'updates') return UPDATE_STATUSES.includes(game.status);
  if (filter === 'needsfw') return game.status === 'official-needs-fw';
  if (filter === 'current') return game.status === 'up-to-date';
  if (filter === 'unknown') return rank(game.status) === STATUS_ORDER.length - 1;
  return true;
}

/** The format filter's value for "no filter". */
export const ANY_FORMAT = 'ANY';

// A store entry without a format (a source that states none) is in this group.
const OTHER_FORMAT = 'OTHER';
// The formats most releases come in go first, the others by name, entries without one last.
const FORMAT_ORDER = ['PKG', 'EXFAT', 'FFPFSC'];
// Other names a source may use for a format (the adapters settle most of them already).
const FORMAT_ALIASES = {FPKG: 'PKG', FFPFS: 'FFPFSC'};
const FORMAT_SEPARATORS = /[,;/+&|]/;
const FORMAT_NAME = /^[A-Z0-9]{1,12}$/;

/**
 * The formats of one store entry as values of the format filter: in capitals ('exFAT' is 'EXFAT'),
 * one per format also when the source wrote several in one text ('PKG, FFPFSC'), each once.
 * ['OTHER'] for an entry that states no format; [] for what is no entry.
 */
export function formatKeys(entry) {
  if (entry === null || typeof entry !== 'object') return [];
  const keys = [];
  for (const text of typeof entry.formats === 'string' ? [entry.formats] : list(entry.formats)) {
    if (typeof text !== 'string') continue;
    for (const piece of text.split(FORMAT_SEPARATORS)) {
      const name = piece.trim().toUpperCase();
      const key = Object.prototype.hasOwnProperty.call(FORMAT_ALIASES, name) ? FORMAT_ALIASES[name] : name;
      if (FORMAT_NAME.test(key) && key !== ANY_FORMAT && !keys.includes(key)) keys.push(key);
    }
  }
  return keys.length > 0 ? keys : [OTHER_FORMAT];
}

// Per game view: {listed, newer}. `listed` holds every format a store entry states (newer than the
// installed version or not); `newer` maps a format to the newest version a store lists in it that
// is newer than the installed one ('' when none of them is readable). A view object stands for one
// state of a game's data (see createGameCache), so the answer is worked out once and kept with it.
const formatsByGame = new WeakMap();

function formatIndex(game) {
  let index = formatsByGame.get(game);
  if (index) return index;
  index = {listed: new Set(), newer: new Map()};
  for (const line of list(game.lines)) {
    if (line === null || typeof line !== 'object' || line.kind !== 'store') continue;
    for (const entry of list(line.entries)) {
      if (entry === null || typeof entry !== 'object') continue;
      const keys = formatKeys(entry);
      for (const key of keys) index.listed.add(key);
      // `newer` is the status' own verdict: the same rule, short store versions settled.
      if (entry.newer !== true) continue;
      const version = parseVersion(entry.version) !== null ? entry.version : '';
      for (const key of keys) {
        const best = index.newer.get(key);
        if (best === undefined || (version !== '' && (best === '' || compareVersions(version, best) > 0))) index.newer.set(key, version);
      }
    }
  }
  formatsByGame.set(game, index);
  return index;
}

const formatChosen = format => typeof format === 'string' && format !== ANY_FORMAT;

/**
 * The values of the format filter for these games: ANY, then every format a store entry states,
 * newer than the installed version or not: PKG, EXFAT, FFPFSC, the others by name, and OTHER when
 * an entry states no format. `keep`, the format that is chosen, is among them also when nothing
 * is listed in it any more, so that the screen shows what the list is filtered by.
 */
export function formatOptions(games, keep = ANY_FORMAT) {
  const found = new Set(formatChosen(keep) ? [keep] : []);
  for (const game of list(games)) {
    if (!isGame(game)) continue;
    for (const key of formatIndex(game).listed) found.add(key);
  }
  const named = [...found].filter(key => key !== OTHER_FORMAT && !FORMAT_ORDER.includes(key)).sort();
  return [ANY_FORMAT, ...FORMAT_ORDER.filter(key => found.has(key)), ...named, ...(found.has(OTHER_FORMAT) ? [OTHER_FORMAT] : [])];
}

/**
 * Whether a store entry of the game states `format`, at any version; with `newerOnly`, whether a
 * store lists a version newer than the installed one in it. ANY (or no format) fits every game.
 */
export function matchesFormat(game, format, newerOnly = false) {
  if (!formatChosen(format)) return true;
  if (game === null || typeof game !== 'object') return false;
  const index = formatIndex(game);
  return newerOnly ? index.newer.has(format) : index.listed.has(format);
}

/**
 * The newest version newer than the installed one that a store lists in `format`, as the store
 * entry has it; null for ANY, for a game without one, and when none of them is a readable version.
 */
export function newestInFormat(game, format) {
  if (!formatChosen(format) || game === null || typeof game !== 'object') return null;
  return formatIndex(game).newer.get(format) || null;
}

/** The format `step` values away (-1 or 1); no further than the first and the last. From a value that is not offered: on from ANY. */
export function stepFormat(options, format, step) {
  const values = list(options);
  if (values.length === 0) return ANY_FORMAT;
  const at = Math.max(0, values.indexOf(format));
  return values[Math.min(values.length - 1, Math.max(0, at + step))];
}

// The room of the format row in letters of its face (about 9 px each): what a value takes beside
// its name, what a "+3" for values left out takes, and what the row has between its label and its hint.
const CHIP_GAP = 3;
const CHIP_MORE = 5;
const CHIP_ROOM = 100;

/**
 * The values the format row shows: {chips, before, after}. All of them when they fit `room`;
 * else a run of them that holds the chosen one, from as far to the start as that allows, with
 * `before` and `after` counting the values left out on each side.
 */
export function formatWindow(options, selected, room = CHIP_ROOM) {
  const values = list(options).filter(value => typeof value === 'string');
  if (values.length === 0) return {chips: [], before: 0, after: 0};
  const chosen = Math.max(0, values.indexOf(selected));
  for (let start = 0; ; start++) {
    let end = start;
    let used = start > 0 ? CHIP_MORE : 0;
    while (end < values.length) {
      const cost = values[end].length + CHIP_GAP;
      // The first of a run is shown whatever it takes: the chosen value is never left out.
      if (end > start && used + cost + (end < values.length - 1 ? CHIP_MORE : 0) > room) break;
      used += cost;
      end++;
    }
    if (chosen < end) return {chips: values.slice(start, end), before: start, after: values.length - end};
  }
}

// How far the left stick is pushed sideways before a step is taken for the stick's (the host has
// applied its dead zone: a stick at rest reads 0).
const STICK_MIN = 0.2;

/**
 * Whether a 'left' or 'right' came from the directional pad. The host sends the same action for
 * the pad and for the left stick; `pad` is the controller's state at that moment ({connected,
 * leftX, buttons}): the pad's button is held, or the stick is not pushed that way. Without a
 * controller to ask (a keyboard), every step counts.
 */
export function isDpadStep(action, pad) {
  if (action !== 'left' && action !== 'right') return false;
  if (pad === null || typeof pad !== 'object' || pad.connected !== true) return true;
  if (list(pad.buttons).includes(action)) return true;
  const x = typeof pad.leftX === 'number' ? pad.leftX : 0;
  return action === 'left' ? !(x < -STICK_MIN) : !(x > STICK_MIN);
}

/**
 * The rows of the game list: by status, then by name (case ignored), then by title ID. The
 * `hidden` filter shows only hidden games; every other filter leaves them out. With a `format`
 * other than ANY a game is also left out unless a store entry states that format; under `updates`,
 * unless a store lists a newer version in it. Returns a new array.
 */
export function buildRows(games, filter, hidden, format = ANY_FORMAT) {
  const hiddenIds = new Set(list(hidden));
  const rows = list(games).filter(game => {
    if (!isGame(game) || !matchesFormat(game, format, filter === 'updates')) return false;
    if (filter === 'hidden') return hiddenIds.has(game.titleId);
    return !hiddenIds.has(game.titleId) && passes(game, filter);
  });
  rows.sort((a, b) => {
    const byStatus = rank(a.status) - rank(b.status);
    if (byStatus !== 0) return byStatus;
    const nameA = sortName(a);
    const nameB = sortName(b);
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    if (a.titleId !== b.titleId) return a.titleId < b.titleId ? -1 : 1;
    return 0;
  });
  return rows;
}

/**
 * Header counts over the games that are not hidden: all of them, those with a newer version in a
 * store (the cyan rows), and those whose newer official version needs a newer firmware.
 */
export function summary(games, hidden) {
  const hiddenIds = new Set(list(hidden));
  let total = 0;
  let updates = 0;
  let needFirmware = 0;
  for (const game of list(games)) {
    if (!isGame(game) || hiddenIds.has(game.titleId)) continue;
    total += 1;
    if (game.status === 'update-listed') updates += 1;
    else if (game.status === 'official-needs-fw') needFirmware += 1;
  }
  return {total, updates, needFirmware};
}

/** The filter `step` tabs away (L1 = -1, R1 = 1), wrapping at both ends. */
export function stepFilter(filter, step) {
  const at = FILTERS.indexOf(filter);
  if (at < 0) return FILTERS[0];
  return FILTERS[(at + step + FILTERS.length) % FILTERS.length];
}

/** A new hidden list with `titleId` added, or removed when it was in it. */
export function toggleHidden(hidden, titleId) {
  const current = list(hidden);
  if (typeof titleId !== 'string' || titleId === '') return current.slice();
  return current.includes(titleId) ? current.filter(id => id !== titleId) : current.concat([titleId]);
}

/** A new source list in which the source `id` is used when it was not, and the other way round. */
export function toggleSource(sources, id) {
  return list(sources).map(source => (
    source !== null && typeof source === 'object' && source.id === id ? {...source, enabled: !source.enabled} : source
  ));
}

const TITLE_FIELDS = ['titleId', 'platform', 'name', 'installedVersion', 'versionFileUri'];
const sameTitle = (a, b) => TITLE_FIELDS.every(field => a[field] === b[field]);
const untouched = titles => ({titles, added: [], removed: [], changed: [], kept: false});

/**
 * A new scan of the installed games merged into the list the app has: {titles, added, removed,
 * changed, kept}. `titles` are in the order of the scan; a title whose content is what it was is
 * the object it was (and the list itself is, when nothing changed), so nothing made from it is
 * made again; a title with a new version or name is the scan's object. `added`, `removed` and
 * `changed` are title IDs. A title in `failed` (its files could not be read this time) keeps what
 * was known of it. A scan without titles leaves the list as it is (`kept`): a scan that failed
 * must not empty the screen.
 */
export function mergeScan(previous, scanned, failed = []) {
  const byId = new Map();
  for (const title of list(scanned)) {
    if (isGame(title) && !byId.has(title.titleId)) byId.set(title.titleId, title);
  }
  if (byId.size === 0) return {...untouched(previous), kept: true};
  const known = new Map();
  for (const title of list(previous)) {
    if (isGame(title) && !known.has(title.titleId)) known.set(title.titleId, title);
  }
  const unread = new Set(list(failed));
  const added = [];
  const changed = [];
  const titles = [];
  for (const [titleId, title] of byId) {
    const old = known.get(titleId);
    if (old === undefined) {
      added.push(titleId);
      titles.push(title);
    } else if (unread.has(titleId) || sameTitle(old, title)) {
      titles.push(old);
    } else {
      changed.push(titleId);
      titles.push(title);
    }
  }
  const removed = [...known.keys()].filter(titleId => !byId.has(titleId));
  const before = list(previous);
  const same = titles.length === before.length && titles.every((title, index) => title === before[index]);
  return {titles: same ? previous : titles, added, removed, changed, kept: false};
}

/**
 * The list after one title was read again: `title` in the place of the one with that ID when its
 * content changed, the list without it when `title` is null (the game is no longer installed), and
 * the list as it is otherwise. The same shape as mergeScan.
 */
export function replaceTitle(previous, titleId, title) {
  const titles = list(previous);
  const index = titles.findIndex(each => isGame(each) && each.titleId === titleId);
  if (index < 0) return untouched(previous);
  if (title === null) return {...untouched(titles.filter((each, at) => at !== index)), removed: [titleId]};
  if (!isGame(title) || title.titleId !== titleId || sameTitle(titles[index], title)) return untouched(previous);
  return {...untouched(titles.map((each, at) => (at === index ? title : each))), changed: [titleId]};
}

/**
 * The title the cursor belongs on after `removed` titles left the list: the one it was on while
 * that is still there, else the nearest row left: the next one down, or the last one above.
 * `rowIds` are the list's title IDs in order, before the change. Null: no row to be on.
 */
export function focusAfter(rowIds, removed, focusedId) {
  const gone = new Set(list(removed));
  if (typeof focusedId !== 'string') return null;
  if (!gone.has(focusedId)) return focusedId;
  const rows = list(rowIds);
  const at = rows.indexOf(focusedId);
  const below = rows.slice(at + 1).find(titleId => !gone.has(titleId));
  if (below !== undefined) return below;
  const above = rows.slice(0, Math.max(0, at)).reverse().find(titleId => !gone.has(titleId));
  return above !== undefined ? above : null;
}

/**
 * The header's word for a refresh in progress. `progress` is {done, total} with `phase: 'scan'`
 * while the installed games are read again (in titles), else of the run (in jobs, notes not
 * counted); {phase: 'notes'} when only the notes of the run are still on their way; null between runs.
 * `queued`: another refresh was asked for and starts when this one is through.
 */
export function progressLabel(progress, queued = false) {
  if (progress === null || typeof progress !== 'object') return queued ? 'REFRESH QUEUED' : null;
  if (progress.phase === 'notes') return queued ? 'REFRESH QUEUED' : 'LOADING NOTES';
  // The header has no room for one more word: QUEUED takes the place of the phase.
  return `${queued ? 'QUEUED ·' : progress.phase === 'scan' ? 'SCANNING' : 'REFRESHING'} ${progress.done}/${progress.total}`;
}

/**
 * The refreshes to start after the one in progress, in order, when a button asks for another:
 * title IDs, or null for all games. All games covers every single game, and nothing is in the list
 * twice. `running` is what a button asked the refresh in progress for, in the same terms: that is
 * not asked again. Undefined: no button started it, or only its notes are still on their way.
 */
export function queueRefresh(queue, titleId, running) {
  if (running === null || running === titleId || queue.includes(null) || queue.includes(titleId)) return queue;
  return titleId === null ? [null] : [...queue, titleId];
}

/**
 * How much of a refresh run is done, 0 to 1, for the bar under the header. `progress` is
 * {done, total} in jobs, or null between runs. Null: no bar (no run, a run without jobs, the
 * short phase before the run in which the installed games are read again, or the notes that come
 * in after the rest of the run is through).
 */
export function progressFraction(progress) {
  if (progress === null || typeof progress !== 'object' || progress.phase === 'scan' || progress.phase === 'notes') return null;
  const {done, total} = progress;
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) return null;
  if (typeof done !== 'number' || !(done > 0)) return 0;
  return Math.min(1, done / total);
}

/** The exit dialog when it is not shown. `exiting`: Cross on EXIT was pressed since it opened. */
export const EXIT_CLOSED = Object.freeze({open: false, exiting: false});

/**
 * What a button does to the exit dialog, which asks before Circle on the main screen leaves the app.
 * @param {{open: boolean, exiting: boolean}} dialog
 * @param {string} button 'circle', 'stay' or 'exit' (Cross on that button of the dialog), or the
 *   name of any other button
 * @param {boolean} [sourcesOpen] the sources screen is up: Circle closes it, nothing is asked
 * @returns {{dialog: {open: boolean, exiting: boolean}, effect: string}} the dialog after the
 *   button, and what the app does: 'open' or 'close' (the dialog), 'exit' (leave the app; at most
 *   once per time the dialog is open), 'close-sources', 'sources' (the sources screen's own
 *   business), 'ignore' (nothing: the dialog is open, or it is a button of a dialog that is not),
 *   'pass' (a button for the main screen).
 */
export function exitDialogStep(dialog, button, sourcesOpen = false) {
  const now = dialog !== null && typeof dialog === 'object' && dialog.open === true
    ? {open: true, exiting: dialog.exiting === true}
    : EXIT_CLOSED;
  if (!now.open && sourcesOpen) return {dialog: now, effect: button === 'circle' ? 'close-sources' : 'sources'};
  if (button === 'circle') return now.open ? {dialog: EXIT_CLOSED, effect: 'close'} : {dialog: {open: true, exiting: false}, effect: 'open'};
  if (!now.open) return {dialog: now, effect: button === 'stay' || button === 'exit' ? 'ignore' : 'pass'};
  if (button === 'stay') return {dialog: EXIT_CLOSED, effect: 'close'};
  if (button === 'exit' && !now.exiting) return {dialog: {open: true, exiting: true}, effect: 'exit'};
  return {dialog: now, effect: 'ignore'};
}

export function countByStatus(games) {
  const counts = {};
  for (const status of STATUS_ORDER) counts[status] = 0;
  for (const game of list(games)) {
    if (isGame(game)) counts[STATUS_ORDER[rank(game.status)]] += 1;
  }
  return counts;
}

const isObject = value => value !== null && typeof value === 'object';
const own = (object, key) => (isObject(object) && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined);

// What a game's status reads of the health of the catalog sources: last success and error of each.
function catalogHealth(state, sources, adapters) {
  let key = '';
  for (const source of list(sources)) {
    if (!isObject(source) || !source.enabled) continue;
    const adapter = own(adapters, source.type);
    if (!adapter || adapter.mode !== 'catalog') continue;
    const health = own(own(state, 'sources'), source.id);
    key += `${JSON.stringify([source.id, health ? health.lastOk : null, health ? health.error : null])}\n`;
  }
  return key;
}

/**
 * Game views that are computed again only when something they are made of changed. `get` takes
 * what `computeGame` takes and returns the view of the last call for that title while all of these
 * are the same: the title object (a scan that finds a new installed version or name hands out a
 * new one, see mergeScan), its entry in `state.titles`, the `state.catalogs` object, last
 * success and error of the catalog sources, the sources list, the adapters and the firmware. A
 * refresh run replaces only the parts of the state it changed, so the answer of one title source
 * costs one view, not one per installed game.
 */
export function createGameCache(computeGame) {
  const byTitle = new Map();
  // The health text is the same for every title of one render: kept for the last state seen.
  let healthOf = {stateSources: undefined, sources: undefined, adapters: undefined, key: ''};
  return {
    get(title, state, sources, adapters, firmware) {
      if (!isObject(title) || typeof title.titleId !== 'string') return computeGame(title, state, sources, adapters, firmware);
      const stateSources = own(state, 'sources');
      if (healthOf.stateSources !== stateSources || healthOf.sources !== sources || healthOf.adapters !== adapters) {
        healthOf = {stateSources, sources, adapters, key: catalogHealth(state, sources, adapters)};
      }
      const made = {
        title, entry: own(own(state, 'titles'), title.titleId), catalogs: own(state, 'catalogs'), health: healthOf.key,
        sources, adapters, firmware,
      };
      const hit = byTitle.get(title.titleId);
      if (hit && hit.title === made.title && hit.entry === made.entry && hit.catalogs === made.catalogs && hit.health === made.health
        && hit.sources === made.sources && hit.adapters === made.adapters && hit.firmware === made.firmware) {
        return hit.view;
      }
      made.view = computeGame(title, state, sources, adapters, firmware);
      byTitle.set(title.titleId, made);
      return made.view;
    },
    /** Drops the views of these title IDs (games that are no longer installed). */
    forget(titleIds) {
      for (const titleId of list(titleIds)) byTitle.delete(titleId);
    },
  };
}

function scrub(value) {
  return String(value).replace(LINK_WORD, '<link>').slice(0, MAX_ERROR_CHARS);
}

/**
 * The record written to the debug file: counts and health. No links and no console identifiers;
 * source entries carry `lastOk` and `error` and nothing else. Of the games only the PS4 titles are
 * listed, with name and installed version. `scanDebug` (what the installed scan says about how it
 * read them) goes in as it is, and is left out when the scan gave none. `music` is {enabled,
 * playing}: the owner's setting and whether the loop has started. `lastScan` is the last time the
 * installed games were read again before a refresh: {at, ms, added, removed, changed} in numbers
 * of titles, and `kept` when the scan found nothing and the list was left as it was.
 */
export function buildDebug({
  stage = null, now = null, titles, games, sources, state, scanErrors, scanDebug, firmwareRaw, firmwareUsed, actionsSeen, lastRun, music,
  lastScan,
} = {}) {
  const health = state !== null && typeof state === 'object' && state.sources !== null && typeof state.sources === 'object' ? state.sources : {};
  const bySource = {};
  for (const source of list(sources)) {
    if (source === null || typeof source !== 'object' || typeof source.id !== 'string') continue;
    const entry = Object.prototype.hasOwnProperty.call(health, source.id) ? health[source.id] : null;
    bySource[source.id] = {
      lastOk: entry && typeof entry.lastOk === 'number' ? entry.lastOk : 0,
      error: entry && typeof entry.error === 'string' && entry.error !== '' ? scrub(entry.error) : null,
    };
  }
  const run = lastRun !== null && typeof lastRun === 'object' ? lastRun : null;
  const scan = lastScan !== null && typeof lastScan === 'object' ? lastScan : null;
  const count = value => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const record = {
    app: 'patch-radar',
    stage,
    writtenAt: now,
    titles: list(titles).length,
    counts: countByStatus(games),
    sources: bySource,
    scanErrors: list(scanErrors).slice(0, MAX_SCAN_ERRORS).map(scrub),
    firmwareRaw: firmwareRaw === undefined || firmwareRaw === null ? null : scrub(firmwareRaw),
    firmwareUsed: typeof firmwareUsed === 'string' ? firmwareUsed : null,
    ps4: list(titles)
      .filter(title => title !== null && typeof title === 'object' && title.platform === 'ps4')
      .map(title => ({
        titleId: title.titleId,
        name: typeof title.name === 'string' ? scrub(title.name) : null,
        installedVersion: title.installedVersion === undefined ? null : title.installedVersion,
      })),
    actionsSeen: list(actionsSeen).map(String),
    music: music !== null && typeof music === 'object' ? {enabled: music.enabled === true, playing: music.playing === true} : null,
    lastRun: run && {
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      done: run.done,
      failedSources: list(run.failedSources).map(String),
      // Hosts that asked us to slow down in that run, and how many checks were sent again for it.
      slowed: list(run.slowed).map(String),
      retried: typeof run.retried === 'number' ? run.retried : 0,
      // The run fell back to one request at a time; and the client's timing figures (host names only).
      serial: run.serial === true,
      net: run.net && typeof run.net === 'object' ? run.net : null,
      // When the part of the run other than the notes was through (the bar went), and the client's
      // limits: requests at once over all hosts and per host (host names only).
      mainDoneAt: typeof run.mainDoneAt === 'number' ? run.mainDoneAt : null,
      limits: run.limits && typeof run.limits === 'object' ? run.limits : null,
    },
  };
  record.lastScan = scan && {
    at: count(scan.at), ms: count(scan.ms), added: count(scan.added), removed: count(scan.removed), changed: count(scan.changed),
    kept: scan.kept === true,
  };
  if (scanDebug !== undefined) record.scanDebug = scanDebug;
  return record;
}
