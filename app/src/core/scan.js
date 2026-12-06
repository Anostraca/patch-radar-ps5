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

// → {titles: InstalledTitle[] sorted by title ID, errors: string[],
//    debug: {ps4: [{titleId, method: 'sfo-parse' | 'sfo-scan' | 'appdb' | 'none',
//                   sfoLength: number | null, tokens: string[], strings: string[]}]}}
// debug says how each PS4 version was found, for the debug file. Never throws.
export function scanInstalled(fs, {ownTitleId, ps4AppDb = true} = {}) {
  const errors = [];
  let entries;
  try {
    entries = fs.readDir(APP_DIR);
  } catch (error) {
    return {titles: [], errors: [messageOf(error)], debug: {ps4: []}};
  }
  const titleIds = entries
    .map(entry => entry.name)
    .filter(name => TITLE_ID_RE.test(name) && name !== ownTitleId)
    .sort();
  const ps4Ids = titleIds.filter(titleId => titleId.startsWith('CUSA'));
  const sfos = new Map(ps4Ids.map(titleId => [titleId, readPs4Sfo(fs, titleId)]));
  // app.db is large: read it once, and only when some param.sfo gave no version.
  const needAppDb = ps4AppDb && ps4Ids.some(titleId => !(sfos.get(titleId).info && sfos.get(titleId).info.version));
  const appDb = needAppDb ? readPs4AppDb(fs, ps4Ids) : {info: {}, error: null};
  const ps4Debug = [];

  const titles = titleIds.map(titleId =>
    sfos.has(titleId) ? ps4Title(titleId, sfos.get(titleId), appDb, errors, ps4Debug) : ps5Title(fs, titleId, errors),
  );
  return {titles, errors, debug: {ps4: ps4Debug}};
}
