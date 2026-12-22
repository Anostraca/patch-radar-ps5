// SPDX-License-Identifier: GPL-3.0-or-later
// Installed titles from the console file tree. The file system object is passed in (FileSystem from
// the framework on the console, a fake in tests); this module never imports one.

import {extractPs4Info, extractSfoInfo} from './ps4info.js';

const APP_DIR = '/user/app';
const APPMETA_DIR = '/user/appmeta';
const PS4_APPMETA_DIR = '/system_data/priv/appmeta';
const PS4_APP_DB = '/system_data/priv/mms/app.db';
// Games on another drive: M.2 (ext1) and USB extended storage (ext0). A game installed straight to
// one of them can be missing from /user/app. `meta`: where in the two appmeta folders such a game's
// own file is looked for, in order. USB games keep theirs under external/ (known from the PS4).
const DRIVES = [
  {appDir: '/mnt/ext1/user/app', meta: ['', 'external/']},
  {appDir: '/mnt/ext0/user/app', meta: ['external/', '']},
];
const INTERNAL_META = [''];
const TITLE_ID_RE = /^(PPSA|CUSA)\d{5}$/;
const WHITESPACE_AND_CONTROL_RE = /[\s\u0000-\u001f\u007f-\u009f]/g;

const messageOf = error => String((error && error.message) || error);

const textOrNull = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

// The installed title IDs, each with the places of its own file: {metaOf: Map, errors}. A drive that
// is not there is no error. Throws when /user/app cannot be read: then nothing is known.
function listInstalled(fs) {
  const metaOf = new Map();
  const errors = [];
  const add = (appDir, meta) => {
    for (const {name} of fs.readDir(appDir)) if (TITLE_ID_RE.test(name)) metaOf.set(name, meta);
  };
  add(APP_DIR, INTERNAL_META);
  for (const {appDir, meta} of DRIVES) {
    try {
      if (fs.exists(appDir)) add(appDir, meta);
    } catch (error) {
      errors.push(messageOf(error));
    }
  }
  return {metaOf, errors};
}

// What `read` returns for the first of a title's places where it does not throw. Throws one error
// that names every place when all of them fail.
function readFirst(meta, read) {
  const problems = [];
  for (const place of meta) {
    try {
      return read(place);
    } catch (error) {
      problems.push(messageOf(error));
    }
  }
  throw new Error(problems.join('; '));
}

function readParamJson(fs, path) {
  const text = fs.readFile(path);
  try {
    const param = JSON.parse(text);
    if (param && typeof param === 'object') return param;
  } catch {
    // not JSON at all: same report as JSON of the wrong shape
  }
  throw new Error(`${path}: not a JSON object`);
}

function ps5Name(param, titleId) {
  const localized = param.localizedParameters;
  if (localized && typeof localized === 'object') {
    for (const language of [localized.defaultLanguage, 'en-US']) {
      const name = typeof language === 'string' ? textOrNull(localized[language]?.titleName) : null;
      if (name) return name;
    }
  }
  return titleId;
}

function ps5Title(fs, titleId, meta, errors) {
  let param;
  try {
    param = readFirst(meta, place => readParamJson(fs, `${APPMETA_DIR}/${place}${titleId}/param.json`));
  } catch (error) {
    errors.push(messageOf(error));
    return {titleId, platform: 'ps5', name: titleId, installedVersion: null, versionFileUri: null};
  }
  const uri = typeof param.versionFileUri === 'string' ? param.versionFileUri.replace(WHITESPACE_AND_CONTROL_RE, '') : '';
  return {
    titleId,
    platform: 'ps5',
    name: ps5Name(param, titleId),
    installedVersion: textOrNull(param.contentVersion),
    versionFileUri: uri || null,
  };
}

// → {info: what extractSfoInfo found | null, length: characters read | null, error: string | null}
function readPs4Sfo(fs, titleId, meta) {
  try {
    const text = readFirst(meta, place => fs.readFile(`${PS4_APPMETA_DIR}/${place}${titleId}/param.sfo`));
    return {info: extractSfoInfo(text), length: text.length, error: null};
  } catch (error) {
    return {info: null, length: null, error: messageOf(error)};
  }
}

// → {info: {[titleId]: {version, name}}, error: string | null}
function readPs4AppDb(fs, titleIds) {
  try {
    return {info: extractPs4Info(fs.readFile(PS4_APP_DB), titleIds), error: null};
  } catch (error) {
    return {info: {}, error: messageOf(error)};
  }
}

// A PS4 title: version from its param.sfo, else from app.db. Not finding a version is not an
// error; a title is reported only when neither file could even be read.
function ps4Title(titleId, sfo, appDb, errors, debug) {
  const fromSfo = sfo.info || {version: null, name: null, method: null, debug: {tokens: [], strings: []}};
  const fromDb = appDb.info[titleId] || {version: null, name: null};
  const version = fromSfo.version || fromDb.version || null;
  const method = fromSfo.version ? `sfo-${fromSfo.method}` : fromDb.version ? 'appdb' : 'none';
  if (sfo.error && appDb.error) errors.push(`${titleId}: ${sfo.error}; ${appDb.error}`);
  debug.push({titleId, method, sfoLength: sfo.length, tokens: fromSfo.debug.tokens, strings: fromSfo.debug.strings});
  return {
    titleId,
    platform: 'ps4',
    name: fromSfo.name || fromDb.name || titleId,
    installedVersion: version,
    versionFileUri: null,
  };
}

const isPs4 = titleId => titleId.startsWith('CUSA');

// The scan of these title IDs, one title per step (its own file), then app.db (large: read once,
// and only when some param.sfo gave no version) in a step of its own. `installed` is what
// listInstalled returned; its errors are reported with the scan's own.
function scanOf(fs, titleIds, installed, {ps4AppDb = true} = {}) {
  const read = new Map(); // titleId → {sfo} for a PS4 title, {title, errors} for a PS5 title
  let next = 0;
  let result = null;
  const needAppDb = () => ps4AppDb && titleIds.some(titleId => isPs4(titleId) && !(read.get(titleId).sfo.info && read.get(titleId).sfo.info.version));
  const finish = appDb => {
    const errors = [...installed.errors];
    const failed = [];
    const ps4Debug = [];
    const titles = titleIds.map(titleId => {
      const own = read.get(titleId);
      const before = errors.length;
      if (own.sfo) {
        const title = ps4Title(titleId, own.sfo, appDb, errors, ps4Debug);
        if (errors.length > before) failed.push(titleId);
        return title;
      }
      errors.push(...own.errors);
      if (own.errors.length > 0) failed.push(titleId);
      return own.title;
    });
    result = {titles, errors, debug: {ps4: ps4Debug}, failed};
    return true;
  };
  return {
    total: titleIds.length,
    get done() {
      return next;
    },
    step() {
      if (result) return true;
      if (next < titleIds.length) {
        const titleId = titleIds[next++];
        const meta = installed.metaOf.get(titleId);
        if (isPs4(titleId)) {
          read.set(titleId, {sfo: readPs4Sfo(fs, titleId, meta)});
        } else {
          const errors = [];
          read.set(titleId, {title: ps5Title(fs, titleId, meta, errors), errors});
        }
        if (next < titleIds.length || needAppDb()) return false;
        return finish({info: {}, error: null});
      }
      return finish(needAppDb() ? readPs4AppDb(fs, titleIds.filter(isPs4)) : {info: {}, error: null});
    },
    result: () => result,
  };
}

/**
 * The scan of the installed titles in steps, for a caller that must not hold the thread for the
 * whole of it: {total, done, step, result}. `total` titles are installed; `step()` reads one title
 * and returns whether the scan is finished; `done` titles are read so far; `result()` is then what
 * scanInstalled returns plus `failed`, the IDs of the titles whose own files could not be read
 * (their entry has no name and no version). The folder lists are read here, at once. Never throws.
 */
export function createScan(fs, {ownTitleId, ps4AppDb = true} = {}) {
  let installed;
  try {
    installed = listInstalled(fs);
  } catch (error) {
    const result = {titles: [], errors: [messageOf(error)], debug: {ps4: []}, failed: []};
    return {total: 0, done: 0, step: () => true, result: () => result};
  }
  const titleIds = [...installed.metaOf.keys()].filter(titleId => titleId !== ownTitleId).sort();
  return scanOf(fs, titleIds, installed, {ps4AppDb});
}

// → {titles: InstalledTitle[] sorted by title ID, errors: string[],
//    debug: {ps4: [{titleId, method: 'sfo-parse' | 'sfo-scan' | 'appdb' | 'none',
//                   sfoLength: number | null, tokens: string[], strings: string[]}]}}
// debug says how each PS4 version was found, for the debug file. Never throws.
export function scanInstalled(fs, options) {
  const scan = createScan(fs, options);
  while (!scan.step()) {
    // every file in one go
  }
  const {titles, errors, debug} = scan.result();
  return {titles, errors, debug};
}

/**
 * One installed title read again, as the scan reads it: {present, title, errors, debug, failed}.
 * `present` is false when the title is no longer installed (`title` is then null and nothing of it
 * is read) and null when a folder list it may be in could not be read, so that nothing is known.
 * `failed`: the title's own files could not be read, or that folder list. Never throws.
 */
export function scanTitle(fs, titleId, {ps4AppDb = true} = {}) {
  let installed;
  try {
    installed = listInstalled(fs);
  } catch (error) {
    return {present: null, title: null, errors: [messageOf(error)], debug: {ps4: []}, failed: true};
  }
  if (!installed.metaOf.has(titleId)) {
    const unknown = installed.errors.length > 0; // it may be on the drive that could not be read
    return {present: unknown ? null : false, title: null, errors: installed.errors, debug: {ps4: []}, failed: unknown};
  }
  const scan = scanOf(fs, [titleId], installed, {ps4AppDb});
  while (!scan.step()) {
    // its own file, then app.db when that is needed
  }
  const {titles, errors, debug, failed} = scan.result();
  return {present: true, title: titles[0], errors, debug, failed: failed.length > 0};
}
