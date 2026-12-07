// SPDX-License-Identifier: GPL-3.0-or-later
// Installed titles from the console file tree. The file system object is passed in (FileSystem from
// the framework on the console, a fake in tests); this module never imports one.

import {extractPs4Info, extractSfoInfo} from './ps4info.js';

const APP_DIR = '/user/app';
const APPMETA_DIR = '/user/appmeta';
const PS4_APPMETA_DIR = '/system_data/priv/appmeta';
const PS4_APP_DB = '/system_data/priv/mms/app.db';
const TITLE_ID_RE = /^(PPSA|CUSA)\d{5}$/;
const WHITESPACE_AND_CONTROL_RE = /[\s\u0000-\u001f\u007f-\u009f]/g;

const messageOf = error => String((error && error.message) || error);

const textOrNull = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

function readParamJson(fs, titleId, errors) {
  const path = `${APPMETA_DIR}/${titleId}/param.json`;
  let text;
  try {
    text = fs.readFile(path);
  } catch (error) {
    errors.push(messageOf(error));
    return null;
  }
  try {
    const param = JSON.parse(text);
    if (param && typeof param === 'object') return param;
  } catch {
    // not JSON at all: same report as JSON of the wrong shape
  }
  errors.push(`${path}: not a JSON object`);
  return null;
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

function ps5Title(fs, titleId, errors) {
  const param = readParamJson(fs, titleId, errors);
  if (!param) return {titleId, platform: 'ps5', name: titleId, installedVersion: null, versionFileUri: null};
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
function readPs4Sfo(fs, titleId) {
  try {
    const text = fs.readFile(`${PS4_APPMETA_DIR}/${titleId}/param.sfo`);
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

// The scan of these title IDs, one file per step: a title's own file each, then app.db (large:
// read once, and only when some param.sfo gave no version) in a step of its own.
function scanOf(fs, titleIds, {ps4AppDb = true} = {}) {
  const read = new Map(); // titleId → {sfo} for a PS4 title, {title, errors} for a PS5 title
  let next = 0;
  let result = null;
  const needAppDb = () => ps4AppDb && titleIds.some(titleId => isPs4(titleId) && !(read.get(titleId).sfo.info && read.get(titleId).sfo.info.version));
  const finish = appDb => {
    const errors = [];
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
        if (isPs4(titleId)) {
          read.set(titleId, {sfo: readPs4Sfo(fs, titleId)});
        } else {
          const errors = [];
          read.set(titleId, {title: ps5Title(fs, titleId, errors), errors});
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
 * whole of it: {total, done, step, result}. `total` titles are installed; `step()` reads one file
 * and returns whether the scan is finished; `done` titles are read so far; `result()` is then what
 * scanInstalled returns plus `failed`, the IDs of the titles whose own files could not be read
 * (their entry has no name and no version). The folder list is read here, at once. Never throws.
 */
export function createScan(fs, {ownTitleId, ps4AppDb = true} = {}) {
  let entries;
  try {
    entries = fs.readDir(APP_DIR);
  } catch (error) {
    const result = {titles: [], errors: [messageOf(error)], debug: {ps4: []}, failed: []};
    return {total: 0, done: 0, step: () => true, result: () => result};
  }
  const titleIds = entries
    .map(entry => entry.name)
    .filter(name => TITLE_ID_RE.test(name) && name !== ownTitleId)
    .sort();
  return scanOf(fs, titleIds, {ps4AppDb});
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
 * is read) and null when the folder list could not be read, so that nothing is known. `failed`:
 * the title's own files could not be read, or the folder list. Never throws.
 */
export function scanTitle(fs, titleId, {ps4AppDb = true} = {}) {
  let entries;
  try {
    entries = fs.readDir(APP_DIR);
  } catch (error) {
    return {present: null, title: null, errors: [messageOf(error)], debug: {ps4: []}, failed: true};
  }
  if (typeof titleId !== 'string' || !TITLE_ID_RE.test(titleId) || !entries.some(entry => entry.name === titleId)) {
    return {present: false, title: null, errors: [], debug: {ps4: []}, failed: false};
  }
  const scan = scanOf(fs, [titleId], {ps4AppDb});
  while (!scan.step()) {
    // its own file, then app.db when that is needed
  }
  const {titles, errors, debug, failed} = scan.result();
  return {present: true, title: titles[0], errors, debug, failed: failed.length > 0};
}
