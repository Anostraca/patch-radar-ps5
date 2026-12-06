// SPDX-License-Identifier: GPL-3.0-or-later
// View-model helpers for the game list: filter tabs, row order, header counts and the debug
// record. Pure: no framework import, so it runs in QuickJS on the console and in Node for tests.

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

/**
 * The rows of the game list: by status, then by name (case ignored), then by title ID. The
 * `hidden` filter shows only hidden games; every other filter leaves them out. Returns a new array.
 */
export function buildRows(games, filter, hidden) {
  const hiddenIds = new Set(list(hidden));
  const rows = list(games).filter(game => {
    if (!isGame(game)) return false;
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
 * are the same: the title object, its entry in `state.titles`, the `state.catalogs` object, last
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
 * playing}: the owner's setting and whether the loop has started.
 */
export function buildDebug({
  stage = null, now = null, titles, games, sources, state, scanErrors, scanDebug, firmwareRaw, firmwareUsed, actionsSeen, lastRun, music,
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
    },
  };
  if (scanDebug !== undefined) record.scanDebug = scanDebug;
  return record;
}
