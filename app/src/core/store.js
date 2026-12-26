// SPDX-License-Identifier: GPL-3.0-or-later
// Config, source list and cached state under /data/patch-radar. The file system object is passed
// in (FileSystem from the framework on the console, a fake in tests); this module never imports one.
//
//   <dir>/config.json        owner settings, pretty-printed (may be edited by hand); also sourceDefaults,
//                            the ids of the default sources already offered to this sources.json
//   <dir>/sources.json       source list, pretty-printed (may be edited by hand)
//   <dir>/cache/state.json   cached results, compact
//   <dir>/debug-<name>.json  writeDebug output
//
// Every save goes to <file>.tmp first and is renamed into place. A file that does not parse is moved
// to <file>.bad and the defaults are used. Loads never throw; saves return true or false.
//
// A default source added by a newer build is appended to an existing sources.json exactly once: a
// default the owner deleted after it was offered does not come back.

export const DATA_DIR = '/data/patch-radar';

const KNOWN_TYPES = ['prospero-history', 'orbis-history', 'blackbox-v2', 'fpkgi-json', 'overdrive-release', 'wordpress-search', 'updatecrazy-notes', 'listing-crawl', 'mp1st-notes'];
const MIN_INTERVAL_MINUTES = 5;
const BOM = 0xfeff;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function defaultSources() {
  return [
    {id: 'official-prospero', type: 'prospero-history', enabled: true, url: 'https://prosperopatches.com', intervalMinutes: 60},
    {id: 'official-orbis', type: 'orbis-history', enabled: true, url: 'https://orbispatches.com', intervalMinutes: 60},
    {id: 'blackbox', type: 'blackbox-v2', enabled: true, url: 'https://raw.githubusercontent.com/D3ATHLY/blackbox/HEAD/catalog/catalogue-v2.json', intervalMinutes: 60},
    {id: 'overdrive', type: 'overdrive-release', enabled: true, url: 'https://raw.githubusercontent.com/MyLuxy/overdrive/HEAD/app/data/releases/{titleId}.json', intervalMinutes: 60},
    // The same layout as overdrive's files, with titles and versions that list does not have.
    {id: 'padrino', type: 'overdrive-release', enabled: true, url: 'https://raw.githubusercontent.com/B4ckd0orl/Padrino-Store/HEAD/app/data/releases/{titleId}.json', intervalMinutes: 60},
    {id: 'dlpsgame', type: 'wordpress-search', enabled: true, url: 'https://dlpsgame.com/wp-json/wp/v2/posts?search={titleId}&per_page=5&_fields=id,title,modified,content', intervalMinutes: 60},
    // Off until the owner switches it on: its first run reads the site's listings page by page.
    {id: 'superpsx', type: 'listing-crawl', enabled: true, url: 'https://www.superpsx.com', intervalMinutes: 1440},
    {id: 'notes-updatecrazy', type: 'updatecrazy-notes', enabled: true, url: 'https://updatecrazy.com/wp-json/wp/v2/posts?search={query}&per_page=12&orderby=date&_fields=date,title,excerpt', intervalMinutes: 1440},
    // Off until the owner switches it on: it sends the names of the games to one more site.
    // Category 52 is the site's "Title Updates and Patches".
    {id: 'notes-mp1st', type: 'mp1st-notes', enabled: true, url: 'https://mp1st.com/wp-json/wp/v2/posts?search={query}&categories=52&orderby=relevance&per_page=20&_fields=date,title,excerpt', intervalMinutes: 1440},
  ];
}

export function emptyState() {
  return {schema: 1, sources: {}, catalogs: {}, titles: {}};
}

function keepKeys(object, wanted) {
  const kept = {};
  if (!isObject(object)) return kept;
  for (const key of Object.keys(object)) {
    if (wanted.has(key)) kept[key] = object[key];
  }
  return kept;
}

// Drops titles and catalog entries of titles that are not installed. Returns a new state.
export function pruneState(state, titleIds) {
  const installed = new Set(Array.isArray(titleIds) ? titleIds : []);
  const from = isObject(state) ? state : {};
  const catalogs = {};
  if (isObject(from.catalogs)) {
    for (const sourceId of Object.keys(from.catalogs)) catalogs[sourceId] = keepKeys(from.catalogs[sourceId], installed);
  }
  return {
    schema: 1,
    sources: isObject(from.sources) ? from.sources : {},
    catalogs,
    titles: keepKeys(from.titles, installed),
  };
}

// The strings of the lists, each once, in order.
function uniqueStrings(...lists) {
  const out = [];
  for (const list of lists) {
    for (const item of list) {
      if (typeof item === 'string' && !out.includes(item)) out.push(item);
    }
  }
  return out;
}

// sourceDefaults is only there when the config has such a list: "never noted" differs from "empty".
function cleanConfig(config) {
  const from = isObject(config) ? config : {};
  const clean = {
    firmware: typeof from.firmware === 'string' ? from.firmware : null,
    hidden: Array.isArray(from.hidden) ? from.hidden.filter(titleId => typeof titleId === 'string') : [],
    music: from.music !== false, // menu music: on unless the file says false
  };
  if (Array.isArray(from.sourceDefaults)) clean.sourceDefaults = uniqueStrings(from.sourceDefaults);
  return clean;
}

function cleanSources(entries) {
  const sources = [];
  const seen = new Set();
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    const {id, type, url, intervalMinutes} = entry;
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    if (!KNOWN_TYPES.includes(type)) continue;
    if (typeof url !== 'string') continue;
    if (typeof intervalMinutes !== 'number' || !Number.isFinite(intervalMinutes)) continue;
    seen.add(id);
    sources.push({id, type, enabled: entry.enabled === true, url, intervalMinutes: Math.max(MIN_INTERVAL_MINUTES, intervalMinutes)});
  }
  return sources;
}

const isState = value => isObject(value) && value.schema === 1 && isObject(value.sources) && isObject(value.catalogs) && isObject(value.titles);

export function createStore(fs, {dir = DATA_DIR} = {}) {
  const cacheDir = `${dir}/cache`;
  const configFile = `${dir}/config.json`;
  const sourcesFile = `${dir}/sources.json`;
  const stateFile = `${cacheDir}/state.json`;

  // True when the corrupt file is out of the way (kept as <file>.bad, replacing an older one).
  function moveAside(file) {
    try {
      fs.rename(file, `${file}.bad`);
      return true;
    } catch {
      return false;
    }
  }

  // {value} when the file holds JSON that hasShape accepts. Otherwise {free}: true when nothing is
  // left at that path (never there, or corrupt and moved aside), false when a file is still there
  // (could not be read, or could not be moved) and must not be overwritten with defaults.
  function read(file, hasShape) {
    let text;
    try {
      if (!fs.exists(file)) return {free: true};
      text = fs.readFile(file);
    } catch {
      return {free: false};
    }
    try {
      const value = JSON.parse(text.charCodeAt(0) === BOM ? text.slice(1) : text);
      if (hasShape(value)) return {value};
    } catch {
      // not JSON at all: corrupt, like JSON of the wrong shape
    }
    return {free: moveAside(file)};
  }

  function write(file, value, {pretty = false, cache = false} = {}) {
    try {
      const json = JSON.stringify(value, null, pretty ? 2 : 0);
      if (typeof json !== 'string') return false; // undefined or a function: nothing to write
      const text = pretty ? `${json}\n` : json;
      fs.mkdir(dir, {recursive: true});
      if (cache) fs.mkdir(cacheDir, {recursive: true});
      fs.writeFile(`${file}.tmp`, text, {sync: true});
      fs.rename(`${file}.tmp`, file);
      return true;
    } catch {
      return false;
    }
  }

  // Notes in config.json that these default sources have been offered. Not when the config is there
  // but could not be read: it must not be overwritten.
  function noteOffered(defaults) {
    const found = read(configFile, isObject);
    if (!found.value && !found.free) return false;
    const config = cleanConfig(found.value);
    config.sourceDefaults = uniqueStrings(config.sourceDefaults || [], defaults.map(source => source.id));
    return write(configFile, config, {pretty: true});
  }

  return {
    loadConfig() {
      return cleanConfig(read(configFile, isObject).value);
    },

    // The list of offered defaults in the file is kept and only grows: a caller that saves a config
    // without it, or with an older copy of it, does not wipe what loadSources noted.
    saveConfig(config) {
      const next = cleanConfig(config);
      const stored = cleanConfig(read(configFile, isObject).value).sourceDefaults;
      if (stored) next.sourceDefaults = uniqueStrings(stored, next.sourceDefaults || []);
      return write(configFile, next, {pretty: true});
    },

    loadSources() {
      const found = read(sourcesFile, Array.isArray);
      const defaults = defaultSources();
      if (!found.value) {
        if (found.free && write(sourcesFile, defaults, {pretty: true})) noteOffered(defaults);
        return defaults;
      }
      const sources = cleanSources(found.value);
      const config = read(configFile, isObject);
      // A config that is there but cannot be read: what was offered is unknown, so add nothing now.
      if (!config.value && !config.free) return sources;
      const offered = cleanConfig(config.value).sourceDefaults || [];
      const inFile = found.value.map(entry => (isObject(entry) ? entry.id : undefined));
      const added = defaults.filter(source => !inFile.includes(source.id) && !offered.includes(source.id));
      // The file keeps the owner's entries as they are (also those this build does not use); the new ones follow.
      const saved = added.length === 0 || write(sourcesFile, found.value.concat(added), {pretty: true});
      if (saved && defaults.some(source => !offered.includes(source.id))) noteOffered(defaults);
      return sources.concat(added);
    },

    // Saves what the app itself changes about a source: whether it is used. Every entry of the file
    // stays as the owner wrote it otherwise (also those this build does not use); a source the file
    // does not have yet is added. False when nothing was written.
    saveSources(sources) {
      if (!Array.isArray(sources)) return false;
      const found = read(sourcesFile, Array.isArray);
      if (!found.value && !found.free) return false;
      const wanted = cleanSources(sources);
      const inFile = found.value || [];
      const use = entry => (isObject(entry) ? wanted.find(source => source.id === entry.id) : undefined);
      const next = inFile.map(entry => (use(entry) ? {...entry, enabled: use(entry).enabled} : entry));
      const ids = inFile.map(entry => (isObject(entry) ? entry.id : undefined));
      return write(sourcesFile, next.concat(wanted.filter(source => !ids.includes(source.id))), {pretty: true});
    },

    // A state file of another schema or shape is not kept as .bad: it is a cache, the next save replaces it.
    loadState() {
      const {value} = read(stateFile, () => true);
      return isState(value) ? {schema: 1, sources: value.sources, catalogs: value.catalogs, titles: value.titles} : emptyState();
    },

    saveState(state) {
      return write(stateFile, state, {cache: true});
    },

    writeDebug(name, obj) {
      const safeName = String(name === undefined || name === null ? '' : name).replace(/[^A-Za-z0-9_-]/g, '_');
      return write(`${dir}/debug-${safeName}.json`, obj, {pretty: true});
    },
  };
}
