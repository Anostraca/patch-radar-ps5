// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {createScan, scanInstalled, scanTitle} from '../app/src/core/scan.js';
import {createFakeFs} from './helpers/fake-fs.mjs';

const APP_DB = '/system_data/priv/mms/app.db';
// The look for games on other drives, after /user/app: M.2, then USB extended storage.
const DRIVE_CHECKS = [{op: 'exists', path: '/mnt/ext1/user/app'}, {op: 'exists', path: '/mnt/ext0/user/app'}];
const KCD_PARAM = '{"titleId":"PPSA21704","contentVersion":"01.052.000","versionFileUri":"https://example.invalid/v.xml      ","localizedParameters":{"defaultLanguage":"en-US","en-US":{"titleName":"Kingdom Come: Deliverance II"}}}';

const tree = () => ({
  '/user/app/PPSA21704/x': '',
  '/user/appmeta/PPSA21704/param.json': KCD_PARAM,
  '/user/app/PPSA03311/x': '',
  '/user/appmeta/PPSA03311/param.json': '{"titleId":"PPSA03311","contentVersion":"01.000.000","versionFileUri":"   "}',
  '/user/app/PPSA00001/x': '',
  '/user/appmeta/PPSA00001/param.json': '{not json',
  '/user/app/CUSA90002/x': '',
  '/user/app/NPXS40172/x': '',
  '/user/app/FAKE77031/x': '',
  '/user/app/PPSA99562/x': '',
  [APP_DB]: '..CUSA90002APP_VER01.01..CUSA90002TITLELanternfall: The Echoes of Fern Hollow\u0001..',
});

const sfoPath = titleId => `/system_data/priv/appmeta/${titleId}/param.sfo`;

// A small real param.sfo (header, index, key table, data table) as the console hands it to the app:
// every byte >= 0x80 reads as U+FFFD (lostAs of them: more than one shifts the later characters).
// params: {KEY: number (u32) | string | [string, maxLength]}, ASCII values only.
function sfoText(params, lostAs = 1) {
  const entries = Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, value]) => {
      if (typeof value === 'number') {
        const data = Buffer.alloc(4);
        data.writeUInt32LE(value);
        return {key, format: 0x0404, length: 4, data};
      }
      const [text, maxLength] = Array.isArray(value) ? value : [value, Math.ceil((value.length + 1) / 4) * 4];
      const data = Buffer.alloc(maxLength);
      data.write(text, 'latin1');
      return {key, format: 0x0204, length: text.length + 1, data};
    });
  const keys = Buffer.from(entries.map(entry => `${entry.key}\0`).join(''), 'latin1');
  const keyStart = 20 + 16 * entries.length;
  const dataStart = Math.ceil((keyStart + keys.length) / 4) * 4;
  const out = Buffer.alloc(dataStart + entries.reduce((sum, entry) => sum + entry.data.length, 0));
  out.write('\0PSF', 0, 'latin1');
  [0x0101, keyStart, dataStart, entries.length].forEach((value, i) => out.writeUInt32LE(value, 4 + 4 * i));
  keys.copy(out, keyStart);
  let keyOffset = 0;
  let dataOffset = 0;
  entries.forEach((entry, i) => {
    out.writeUInt16LE(keyOffset, 20 + 16 * i);
    out.writeUInt16LE(entry.format, 22 + 16 * i);
    [entry.length, entry.data.length, dataOffset].forEach((value, j) => out.writeUInt32LE(value, 24 + 16 * i + 4 * j));
    entry.data.copy(out, dataStart + dataOffset);
    keyOffset += entry.key.length + 1;
    dataOffset += entry.data.length;
  });
  return [...out].map(byte => (byte < 0x80 ? String.fromCharCode(byte) : '\ufffd'.repeat(lostAs))).join('');
}

const ps4Sfo = (titleId, appVer, title, lostAs) =>
  sfoText(
    {
      APP_TYPE: 1,
      APP_VER: [appVer, 8],
      ATTRIBUTE: 0,
      CATEGORY: ['gd', 4],
      CONTENT_ID: [`UP0002-${titleId}_00-0000000000000000`, 48],
      DOWNLOAD_DATA_SIZE: 0,
      FORMAT: ['obs', 4],
      PARENTAL_LEVEL: 3,
      PUBTOOLINFO: ['c_date=20170522,sdk_ver=04508001,st_type=digital50', 512],
      PUBTOOLVER: 0x02890000,
      SYSTEM_VER: 0x04508001,
      TITLE: [title, 128],
      TITLE_ID: [titleId, 12],
      VERSION: ['01.00', 8],
    },
    lostAs,
  );
const CRASH_STRINGS = ['01.00', 'gd', 'UP0002-CUSA07399_00-0000000000000000', 'obs', 'c_date=20170522,sdk_ver=04508001,st_type', 'Crash Bandicoot N. Sane Trilogy', 'CUSA07399', '01.00'];

const ps5Param = fields => JSON.stringify({titleId: 'PPSA10000', contentVersion: '01.000.000', ...fields});
const scanOne = param => {
  const fs = createFakeFs({'/user/app/PPSA10000/x': '', '/user/appmeta/PPSA10000/param.json': param});
  return scanInstalled(fs, {ownTitleId: 'PPSA99562'});
};

test('scan lists installed PS5 and PS4 titles sorted by title ID', () => {
  const fs = createFakeFs(tree());
  const {titles, errors} = scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles.map(t => t.titleId), ['CUSA90002', 'PPSA00001', 'PPSA03311', 'PPSA21704']);
  const kcd = titles.find(t => t.titleId === 'PPSA21704');
  assert.deepEqual(kcd, {titleId: 'PPSA21704', platform: 'ps5', name: 'Kingdom Come: Deliverance II', installedVersion: '01.052.000', versionFileUri: 'https://example.invalid/v.xml'});
  assert.equal(titles.find(t => t.titleId === 'PPSA03311').versionFileUri, null);
  assert.deepEqual(titles.find(t => t.titleId === 'PPSA00001'), {titleId: 'PPSA00001', platform: 'ps5', name: 'PPSA00001', installedVersion: null, versionFileUri: null});
  assert.deepEqual(titles.find(t => t.titleId === 'CUSA90002'), {titleId: 'CUSA90002', platform: 'ps4', name: 'Lanternfall: The Echoes of Fern Hollow', installedVersion: '01.01', versionFileUri: null});
  assert.equal(errors.length, 1); // the unparseable param.json
  assert.match(errors[0], /PPSA00001/);
});

test('ps4AppDb false leaves PS4 titles without version or name and never reads app.db', () => {
  const fs = createFakeFs(tree());
  const {titles, errors} = scanInstalled(fs, {ownTitleId: 'PPSA99562', ps4AppDb: false});
  assert.deepEqual(titles.find(t => t.titleId === 'CUSA90002'), {titleId: 'CUSA90002', platform: 'ps4', name: 'CUSA90002', installedVersion: null, versionFileUri: null});
  assert.equal(errors.length, 1); // still only the unparseable param.json
  assert.equal(fs.calls.some(c => c.path === APP_DB), false);
});

test('unreadable /user/app gives no titles and one error', () => {
  const fs = createFakeFs(tree());
  fs.failOn('readDir', '/user/app', 'Permission denied');
  assert.deepEqual(scanInstalled(fs, {ownTitleId: 'PPSA99562'}), {titles: [], errors: ['fs.readDir /user/app: Permission denied'], debug: {ps4: []}});
});

test('missing /user/app gives no titles and one error', () => {
  const {titles, errors} = scanInstalled(createFakeFs({}), {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles, []);
  assert.equal(errors.length, 1);
});

test('app.db is read once for all PS4 titles', () => {
  const files = tree();
  files['/user/app/CUSA90001/x'] = '';
  files[APP_DB] += 'CUSA90001APP_VER01.00\u0000CUSA90001TITLEDreamtide\ufffd';
  const fs = createFakeFs(files);
  const {titles} = scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles.find(t => t.titleId === 'CUSA90001'), {titleId: 'CUSA90001', platform: 'ps4', name: 'Dreamtide', installedVersion: '01.00', versionFileUri: null});
  assert.equal(titles.find(t => t.titleId === 'CUSA90002').installedVersion, '01.01');
  assert.equal(fs.calls.filter(c => c.path === APP_DB).length, 1);
});

test('app.db is not read when no PS4 title is installed', () => {
  const files = tree();
  delete files['/user/app/CUSA90002/x'];
  const fs = createFakeFs(files);
  scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.equal(fs.calls.some(c => c.path === APP_DB), false);
});

test('PS4 title with neither a readable param.sfo nor a readable app.db adds one error', () => {
  const files = tree();
  files['/user/app/CUSA90001/x'] = '';
  delete files[APP_DB];
  const {titles, errors} = scanInstalled(createFakeFs(files), {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles.filter(t => t.platform === 'ps4'), [
    {titleId: 'CUSA90001', platform: 'ps4', name: 'CUSA90001', installedVersion: null, versionFileUri: null},
    {titleId: 'CUSA90002', platform: 'ps4', name: 'CUSA90002', installedVersion: null, versionFileUri: null},
  ]);
  assert.deepEqual(errors.filter(e => e.startsWith('CUSA')), [
    `CUSA90001: fs.readFile ${sfoPath('CUSA90001')}: No such file or directory; fs.readFile ${APP_DB}: No such file or directory`,
    `CUSA90002: fs.readFile ${sfoPath('CUSA90002')}: No such file or directory; fs.readFile ${APP_DB}: No such file or directory`,
  ]);
  assert.equal(errors.length, 3); // those two and the unparseable param.json
});

test('PS4 title missing from app.db keeps its title ID as name', () => {
  const files = tree();
  files[APP_DB] = 'nothing useful';
  const {titles, errors} = scanInstalled(createFakeFs(files), {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles.find(t => t.titleId === 'CUSA90002'), {titleId: 'CUSA90002', platform: 'ps4', name: 'CUSA90002', installedVersion: null, versionFileUri: null});
  assert.equal(errors.length, 1);
});

test('own title is kept when ownTitleId is something else', () => {
  const {titles} = scanInstalled(createFakeFs(tree()), {ownTitleId: 'PPSA00000'});
  assert.equal(titles.some(t => t.titleId === 'PPSA99562'), true);
});

test('title ID pattern is exact', () => {
  const fs = createFakeFs({
    '/user/app/PPSA1234/x': '',
    '/user/app/PPSA123456/x': '',
    '/user/app/ppsa12345/x': '',
    '/user/app/XPPSA12345/x': '',
    '/user/app/CUSA12345_00/x': '',
  });
  assert.deepEqual(scanInstalled(fs, {ownTitleId: 'PPSA99562'}), {titles: [], errors: [], debug: {ps4: []}});
});

test('PS5 title without param.json keeps its title ID and adds an error', () => {
  const fs = createFakeFs({'/user/app/PPSA10000/x': ''});
  const {titles, errors} = scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles, [{titleId: 'PPSA10000', platform: 'ps5', name: 'PPSA10000', installedVersion: null, versionFileUri: null}]);
  assert.equal(errors.length, 1);
});

test('PS5 name: default language, then en-US, then title ID', () => {
  const name = localizedParameters => scanOne(ps5Param({localizedParameters})).titles[0].name;
  assert.equal(name({defaultLanguage: 'cs-CZ', 'cs-CZ': {titleName: 'Česká hra™'}, 'en-US': {titleName: 'Czech Game'}}), 'Česká hra™');
  assert.equal(name({defaultLanguage: 'ja-JP', 'en-US': {titleName: 'Fallback'}}), 'Fallback');
  assert.equal(name({defaultLanguage: 'ja-JP', 'ja-JP': {titleName: ''}, 'en-US': {titleName: 'Fallback'}}), 'Fallback');
  assert.equal(name({'en-US': {titleName: 'No Default'}}), 'No Default');
  assert.equal(name({defaultLanguage: 'ja-JP', 'ja-JP': {}}), 'PPSA10000');
  assert.equal(name({defaultLanguage: 7, 'en-US': {titleName: 42}}), 'PPSA10000');
  assert.equal(name(undefined), 'PPSA10000');
  assert.equal(name('text'), 'PPSA10000');
});

test('versionFileUri loses whitespace and control characters, empty becomes null', () => {
  const uri = versionFileUri => scanOne(ps5Param({versionFileUri})).titles[0].versionFileUri;
  assert.equal(uri('  https://example.invalid/a.xml\u0000\u0000\r\n\t '), 'https://example.invalid/a.xml');
  assert.equal(uri('\u0000\u007f \u00a0'), null);
  assert.equal(uri(''), null);
  assert.equal(uri(undefined), null);
  assert.equal(uri(12), null);
});

test('PS5 version: missing or non-string contentVersion is null', () => {
  const version = contentVersion => scanOne(ps5Param({contentVersion})).titles[0].installedVersion;
  assert.equal(version('01.052.000'), '01.052.000');
  assert.equal(version(''), null);
  assert.equal(version(1.05), null);
  assert.equal(version(undefined), null);
});

test('param.json that is valid JSON but not an object counts as unreadable', () => {
  for (const param of ['null', '"text"', '42']) {
    const {titles, errors} = scanOne(param);
    assert.deepEqual(titles, [{titleId: 'PPSA10000', platform: 'ps5', name: 'PPSA10000', installedVersion: null, versionFileUri: null}]);
    assert.equal(errors.length, 1);
  }
});

test('scan only reads, never writes', () => {
  const fs = createFakeFs(tree());
  scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual([...new Set(fs.calls.map(c => c.op))].sort(), ['exists', 'readDir', 'readFile']);
});

test('PS4 version and name come from param.sfo, and app.db is then not read', () => {
  const fs = createFakeFs({
    '/user/app/CUSA07399/x': '',
    '/user/app/PPSA21704/x': '',
    '/user/appmeta/PPSA21704/param.json': KCD_PARAM,
    [sfoPath('CUSA07399')]: ps4Sfo('CUSA07399', '01.00', 'Crash Bandicoot N. Sane Trilogy'),
    [APP_DB]: 'CUSA07399APP_VER09.99\u0000CUSA07399TITLEWrong Name\u0000',
  });
  const {titles, errors, debug} = scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles[0], {titleId: 'CUSA07399', platform: 'ps4', name: 'Crash Bandicoot N. Sane Trilogy', installedVersion: '01.00', versionFileUri: null});
  assert.equal(titles[1].installedVersion, '01.052.000');
  assert.deepEqual(errors, []);
  assert.deepEqual(debug, {ps4: [{titleId: 'CUSA07399', method: 'sfo-parse', sfoLength: 1140, tokens: ['01.00', '01.00'], strings: CRASH_STRINGS}]});
  assert.equal(fs.calls.some(c => c.path === APP_DB), false);
  assert.deepEqual(fs.calls.filter(c => c.path.startsWith('/system_data/')), [{op: 'readFile', path: sfoPath('CUSA07399')}]);
});

test('param.sfo read through shifted text is reported as sfo-scan', () => {
  const fs = createFakeFs({
    '/user/app/CUSA07399/x': '',
    [sfoPath('CUSA07399')]: ps4Sfo('CUSA07399', '01.07', 'Crash Bandicoot N. Sane Trilogy', 3),
  });
  const {titles, errors, debug} = scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles, [{titleId: 'CUSA07399', platform: 'ps4', name: 'Crash Bandicoot N. Sane Trilogy', installedVersion: '01.07', versionFileUri: null}]);
  assert.deepEqual(errors, []);
  assert.equal(debug.ps4[0].method, 'sfo-scan');
  assert.deepEqual(debug.ps4[0].tokens, ['01.07', '01.00']);
});

test('param.sfo works with ps4AppDb false', () => {
  const fs = createFakeFs({'/user/app/CUSA07399/x': '', [sfoPath('CUSA07399')]: ps4Sfo('CUSA07399', '01.02', 'Crash')});
  const {titles, errors} = scanInstalled(fs, {ownTitleId: 'PPSA99562', ps4AppDb: false});
  assert.deepEqual(titles, [{titleId: 'CUSA07399', platform: 'ps4', name: 'Crash', installedVersion: '01.02', versionFileUri: null}]);
  assert.deepEqual(errors, []);
});

test('PS4 titles fall back to app.db one by one, and app.db is read once', () => {
  const fs = createFakeFs({
    '/user/app/CUSA00001/x': '', // good param.sfo
    '/user/app/CUSA00002/x': '', // param.sfo without a usable version → app.db
    '/user/app/CUSA00003/x': '', // no param.sfo → app.db
    '/user/app/CUSA00004/x': '', // param.sfo is not an SFO, app.db has nothing
    '/user/app/CUSA00005/x': '', // no param.sfo, app.db has nothing
    [sfoPath('CUSA00001')]: ps4Sfo('CUSA00001', '01.11', 'One'),
    [sfoPath('CUSA00002')]: ps4Sfo('CUSA00002', '1.0', 'Two From Sfo'),
    [sfoPath('CUSA00004')]: 'not an sfo',
    [APP_DB]: 'CUSA00001APP_VER09.99\u0000CUSA00002APP_VER02.02\u0000CUSA00002TITLETwo From Db\u0000CUSA00003APP_VER03.03\u0000CUSA00003TITLEThree\u0000',
  });
  const {titles, errors, debug} = scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles.map(t => [t.titleId, t.installedVersion, t.name]), [
    ['CUSA00001', '01.11', 'One'],
    ['CUSA00002', '02.02', 'Two From Sfo'], // the name read from the SFO is whole, app.db names can be cut
    ['CUSA00003', '03.03', 'Three'],
    ['CUSA00004', null, 'CUSA00004'],
    ['CUSA00005', null, 'CUSA00005'],
  ]);
  assert.deepEqual(errors, []); // an unknown version is not an error
  assert.deepEqual(debug.ps4.map(d => [d.titleId, d.method, d.sfoLength]), [
    ['CUSA00001', 'sfo-parse', 1140],
    ['CUSA00002', 'appdb', 1140],
    ['CUSA00003', 'appdb', null],
    ['CUSA00004', 'none', 10],
    ['CUSA00005', 'none', null],
  ]);
  assert.deepEqual(debug.ps4[1].tokens, ['01.00']); // VERSION only: APP_VER was not NN.NN
  assert.deepEqual(debug.ps4[2], {titleId: 'CUSA00003', method: 'appdb', sfoLength: null, tokens: [], strings: []});
  assert.deepEqual(debug.ps4[3], {titleId: 'CUSA00004', method: 'none', sfoLength: 10, tokens: [], strings: ['not an sfo']});
  assert.equal(fs.calls.filter(c => c.path === APP_DB).length, 1);
});

test('unreadable app.db is no error for a title whose param.sfo could be read', () => {
  const fs = createFakeFs({
    '/user/app/CUSA00001/x': '',
    '/user/app/CUSA00002/x': '',
    '/user/app/CUSA00003/x': '',
    [sfoPath('CUSA00001')]: ps4Sfo('CUSA00001', '01.11', 'One'),
    [sfoPath('CUSA00002')]: 'not an sfo',
    [sfoPath('CUSA00003')]: ps4Sfo('CUSA00003', '01.33', 'Three'),
    [APP_DB]: '',
  });
  fs.failOn('readFile', APP_DB, 'Permission denied');
  fs.failOn('readFile', sfoPath('CUSA00003'), 'Permission denied');
  const {titles, errors, debug} = scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(titles.map(t => t.installedVersion), ['01.11', null, null]);
  assert.deepEqual(errors, [`CUSA00003: fs.readFile ${sfoPath('CUSA00003')}: Permission denied; fs.readFile ${APP_DB}: Permission denied`]);
  assert.deepEqual(debug.ps4.map(d => d.method), ['sfo-parse', 'none', 'none']);
});

test('PS5 titles are not looked up in the PS4 appmeta folder and have no debug entry', () => {
  const fs = createFakeFs({'/user/app/PPSA21704/x': '', '/user/appmeta/PPSA21704/param.json': KCD_PARAM});
  const {debug} = scanInstalled(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(debug, {ps4: []});
  assert.deepEqual(fs.calls, [{op: 'readDir', path: '/user/app'}, ...DRIVE_CHECKS, {op: 'readFile', path: '/user/appmeta/PPSA21704/param.json'}]);
});

// Games on another drive.
const M2 = '/mnt/ext1/user/app';
const USB = '/mnt/ext0/user/app';
const param = (titleId, contentVersion, titleName) => JSON.stringify({titleId, contentVersion, localizedParameters: {defaultLanguage: 'en-US', 'en-US': {titleName}}});
const externalSfoPath = titleId => `/system_data/priv/appmeta/external/${titleId}/param.sfo`;
const drives = () => ({
  '/user/app/PPSA10001/app.pkg': '',
  '/user/appmeta/PPSA10001/param.json': param('PPSA10001', '01.001.000', 'Internal'),
  [`${M2}/PPSA10002/app.pkg`]: '',
  '/user/appmeta/PPSA10002/param.json': param('PPSA10002', '01.002.000', 'On M.2'),
  [`${USB}/PPSA10003/app.pkg`]: '',
  '/user/appmeta/external/PPSA10003/param.json': param('PPSA10003', '01.003.000', 'On USB'),
  [`${USB}/CUSA10004/app.pkg`]: '',
  [externalSfoPath('CUSA10004')]: sfoText({APP_VER: '01.04', TITLE: 'PS4 On USB'}),
});
const listed = titles => titles.map(title => [title.titleId, title.installedVersion, title.name]);

test('games on the M.2 drive and on USB extended storage are listed with the internal ones', () => {
  const {titles, errors} = scanInstalled(createFakeFs(drives()), {ownTitleId: 'PPSA99562'});
  assert.deepEqual(listed(titles), [
    ['CUSA10004', '01.04', 'PS4 On USB'],
    ['PPSA10001', '01.001.000', 'Internal'],
    ['PPSA10002', '01.002.000', 'On M.2'],
    ['PPSA10003', '01.003.000', 'On USB'],
  ]);
  assert.deepEqual(errors, []);
});

test('a game with a folder on two drives is listed once', () => {
  // A game moved to the M.2 drive leaves an empty folder in /user/app.
  const {titles, errors} = scanInstalled(createFakeFs({...drives(), '/user/app/PPSA10002/x': '', '/user/app/PPSA10003/x': ''}), {});
  assert.deepEqual(titles.map(title => title.titleId), ['CUSA10004', 'PPSA10001', 'PPSA10002', 'PPSA10003']);
  assert.deepEqual(errors, []);
});

test('a USB game: the file under external/ wins, the usual folder is the second choice', () => {
  const usual = {'/user/appmeta/PPSA10003/param.json': param('PPSA10003', '01.000.000', 'Older')};
  const version = files => scanInstalled(createFakeFs(files), {}).titles.find(title => title.titleId === 'PPSA10003').installedVersion;
  assert.equal(version({...drives(), ...usual}), '01.003.000');
  const without = {...drives(), ...usual};
  delete without['/user/appmeta/external/PPSA10003/param.json'];
  assert.equal(version(without), '01.000.000');
});

test('a game on a drive without a readable file of its own: one error that names both places', () => {
  const files = drives();
  delete files['/user/appmeta/external/PPSA10003/param.json'];
  const {titles, errors} = scanInstalled(createFakeFs(files), {});
  assert.deepEqual(titles.find(title => title.titleId === 'PPSA10003'), {titleId: 'PPSA10003', platform: 'ps5', name: 'PPSA10003', installedVersion: null, versionFileUri: null});
  assert.deepEqual(errors, ['fs.readFile /user/appmeta/external/PPSA10003/param.json: No such file or directory; fs.readFile /user/appmeta/PPSA10003/param.json: No such file or directory']);
});

test('a drive that cannot be read is an error, and the other games are still listed', () => {
  for (const op of ['exists', 'readDir']) {
    const fs = createFakeFs(drives());
    fs.failOn(op, USB, 'Input/output error');
    const {titles, errors} = scanInstalled(fs, {});
    assert.deepEqual(titles.map(title => title.titleId), ['PPSA10001', 'PPSA10002']);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /\/mnt\/ext0\/user\/app: Input\/output error$/);
  }
});

test('scanTitle: a game on another drive is present, gone with the drive, unknown when the drive cannot be read', () => {
  const fs = createFakeFs(drives());
  for (const titleId of ['PPSA10002', 'PPSA10003', 'CUSA10004']) {
    const {present, failed, title} = scanTitle(fs, titleId);
    assert.deepEqual([present, failed, title.titleId], [true, false, titleId]);
  }
  const unplugged = Object.fromEntries(Object.entries(drives()).filter(([path]) => !path.startsWith(USB)));
  assert.equal(scanTitle(createFakeFs(unplugged), 'PPSA10003').present, false);
  fs.failOn('readDir', USB, 'Input/output error');
  assert.deepEqual(scanTitle(fs, 'PPSA10003'), {present: null, title: null, errors: [`fs.readDir ${USB}: Input/output error`], debug: {ps4: []}, failed: true});
  assert.equal(scanTitle(fs, 'PPSA10001').failed, false, 'a game that was found is not affected');
});

// The fake file system is shared with later tasks; pin the behaviour they rely on.

// A scan in steps: what the app runs across several frames.
const stepsOf = scan => {
  const seen = [];
  let guard = 0;
  while (!scan.step()) {
    seen.push(scan.done);
    assert.ok(++guard < 100, 'the scan ends');
  }
  return seen;
};

test('createScan: one title per step, and the same result as scanInstalled', () => {
  const files = tree();
  files[sfoPath('CUSA90002')] = sfoText({APP_VER: '01.07', TITLE: 'Lanternfall'});
  files['/user/app/CUSA90001/x'] = '';
  const options = {ownTitleId: 'PPSA99562'};
  const scan = createScan(createFakeFs(files), options);
  assert.equal(scan.total, 5);
  assert.equal(scan.done, 0);
  // Five titles, then app.db (CUSA90001 has no param.sfo) in a step of its own.
  assert.deepEqual(stepsOf(scan), [1, 2, 3, 4, 5]);
  assert.equal(scan.done, 5);
  assert.equal(scan.step(), true, 'a finished scan stays finished');
  const {failed, ...result} = scan.result();
  assert.deepEqual(result, scanInstalled(createFakeFs(files), options));
  assert.deepEqual(failed, ['PPSA00001'], 'the title whose param.json could not be read');
  assert.equal(scan.result().titles, scan.result().titles, 'the result is made once');
});

test('createScan: reads the folder lists at once and each file in its own step', () => {
  const fs = createFakeFs(tree());
  const scan = createScan(fs, {ownTitleId: 'PPSA99562'});
  assert.deepEqual(fs.calls, [{op: 'readDir', path: '/user/app'}, ...DRIVE_CHECKS]);
  scan.step();
  assert.equal(fs.calls.length, 4);
  assert.equal(fs.calls[3].path, sfoPath('CUSA90002'));
  scan.step();
  assert.equal(fs.calls.length, 5);
});

test('createScan: without titles it is finished at the first step', () => {
  const none = createScan(createFakeFs({}), {ownTitleId: 'PPSA99562'});
  assert.equal(none.total, 0);
  assert.equal(none.step(), true);
  assert.deepEqual(none.result().titles, []);
  assert.equal(none.result().errors.length, 1);
  assert.deepEqual(none.result().failed, []);
  const empty = createScan(createFakeFs({'/user/app/NPXS40172/x': ''}), {});
  assert.equal(empty.step(), true);
  assert.deepEqual(empty.result(), {titles: [], errors: [], debug: {ps4: []}, failed: []});
});

test('createScan: a PS4 title is failed only when neither of its files could be read', () => {
  const files = tree();
  files['/user/app/CUSA90001/x'] = '';
  files[sfoPath('CUSA90001')] = sfoText({APP_VER: '01.03', TITLE: 'Dreamtide'});
  delete files[APP_DB];
  const scan = createScan(createFakeFs(files), {ownTitleId: 'PPSA99562'});
  stepsOf(scan);
  assert.deepEqual(scan.result().failed, ['CUSA90002', 'PPSA00001']);
});

test('scanTitle: one title read again, as the scan reads it', () => {
  const fs = createFakeFs(tree());
  const all = scanInstalled(createFakeFs(tree()), {ownTitleId: 'PPSA99562'});
  const kcd = scanTitle(fs, 'PPSA21704');
  assert.deepEqual(kcd, {present: true, title: all.titles.find(title => title.titleId === 'PPSA21704'), errors: [], debug: {ps4: []}, failed: false});
  assert.deepEqual(fs.calls.map(call => `${call.op} ${call.path}`), ['readDir /user/app', 'exists /mnt/ext1/user/app', 'exists /mnt/ext0/user/app', 'readFile /user/appmeta/PPSA21704/param.json']);
  // Its version changed on the console since.
  fs.writeFile('/user/appmeta/PPSA21704/param.json', KCD_PARAM.replace('01.052.000', '01.060.000'));
  assert.equal(scanTitle(fs, 'PPSA21704').title.installedVersion, '01.060.000');
  // A PS4 title: param.sfo, then app.db when that gave no version.
  const ps4 = scanTitle(fs, 'CUSA90002');
  assert.deepEqual(ps4.title, all.titles.find(title => title.titleId === 'CUSA90002'));
  assert.deepEqual(ps4.debug.ps4.map(entry => `${entry.titleId} ${entry.method}`), ['CUSA90002 appdb']);
  assert.equal(scanTitle(fs, 'CUSA90002', {ps4AppDb: false}).title.installedVersion, null);
});

test('scanTitle: a title that is gone, a title that cannot be read, a folder list that cannot be read', () => {
  const fs = createFakeFs(tree());
  assert.deepEqual(scanTitle(fs, 'PPSA55555'), {present: false, title: null, errors: [], debug: {ps4: []}, failed: false});
  assert.deepEqual(fs.calls.filter(call => call.op === 'readFile'), [], 'nothing of a title that is gone is read');
  for (const odd of ['NPXS40172', 'FAKE77031', '', null, undefined, 7]) assert.equal(scanTitle(fs, odd).present, false, String(odd));
  const broken = scanTitle(fs, 'PPSA00001');
  assert.equal(broken.present, true);
  assert.equal(broken.failed, true);
  assert.equal(broken.errors.length, 1);
  fs.failOn('readDir', '/user/app', 'Input/output error');
  assert.deepEqual(scanTitle(fs, 'PPSA21704'), {present: null, title: null, errors: ['fs.readDir /user/app: Input/output error'], debug: {ps4: []}, failed: true});
});

test('fake-fs: directories are implied by file paths', () => {
  const fs = createFakeFs({'/a/b/one.txt': 'héllo', '/a/two.txt': ''});
  assert.deepEqual(fs.readDir('/a'), [
    {name: 'b', isDirectory: true, isFile: false, size: 0, modified: 0},
    {name: 'two.txt', isDirectory: false, isFile: true, size: 0, modified: 0},
  ]);
  assert.deepEqual(fs.stat('/a/b/one.txt'), {name: 'one.txt', isDirectory: false, isFile: true, size: 6, modified: 0});
  assert.equal(fs.stat('/a/b').isDirectory, true);
  assert.equal(fs.stat('/nope'), null);
  assert.equal(fs.exists('/a/b'), true);
  assert.equal(fs.exists('/a/b/one.txt'), true);
  assert.equal(fs.exists('/a/c'), false);
  assert.equal(fs.readFile('/a/b/one.txt'), 'héllo');
});

test('fake-fs: errors read fs.<call> <path>: <reason>', () => {
  const fs = createFakeFs({'/a/one.txt': '1'});
  assert.throws(() => fs.readFile('/a/nope'), {message: 'fs.readFile /a/nope: No such file or directory'});
  assert.throws(() => fs.readFile('/a'), {message: 'fs.readFile /a: Is a directory'});
  assert.throws(() => fs.readDir('/nope'), {message: 'fs.readDir /nope: No such file or directory'});
  assert.throws(() => fs.readDir('/a/one.txt'), {message: 'fs.readDir /a/one.txt: Not a directory'});
  assert.throws(() => fs.writeFile('/nope/x', 'x'), {message: 'fs.writeFile /nope/x: No such file or directory'});
  assert.throws(() => fs.remove('/nope'), {message: 'fs.remove /nope: No such file or directory'});
  assert.throws(() => fs.remove('/a'), {message: 'fs.remove /a: Directory not empty'});
  assert.throws(() => fs.rename('/nope', '/a/x'), {message: 'fs.rename /nope -> /a/x: No such file or directory'});
  assert.throws(() => fs.mkdir('/a'), {message: 'fs.mkdir /a: File exists'});
  assert.throws(() => fs.mkdir('/x/y'), {message: 'fs.mkdir /x/y: No such file or directory'});
  assert.throws(() => fs.mkdir('/a/one.txt/sub', {recursive: true}), {message: 'fs.mkdir /a/one.txt/sub: Not a directory'});
});

test('fake-fs: mkdir, writeFile, rename and remove change the tree', () => {
  const fs = createFakeFs({'/data/keep.txt': 'k'});
  fs.mkdir('/data/patch-radar/cache', {recursive: true});
  fs.mkdir('/data/patch-radar/cache', {recursive: true}); // existing dir is fine
  fs.mkdir('/data', {recursive: true});
  fs.mkdir('/data/plain');
  fs.writeFile('/data/patch-radar/state.json', 'old');
  fs.writeFile('/data/patch-radar/state.json.tmp', 'new', {sync: true});
  fs.rename('/data/patch-radar/state.json.tmp', '/data/patch-radar/state.json'); // replaces target
  assert.equal(fs.readFile('/data/patch-radar/state.json'), 'new');
  assert.equal(fs.exists('/data/patch-radar/state.json.tmp'), false);
  fs.remove('/data/patch-radar/state.json');
  assert.equal(fs.exists('/data/patch-radar/state.json'), false);
  assert.equal(fs.exists('/data/patch-radar'), true); // an emptied directory stays
  fs.remove('/data/plain');
  assert.equal(fs.exists('/data/plain'), false);
  fs.writeFile('/data/patch-radar/cache/a.json', 'a');
  fs.rename('/data/patch-radar', '/data/moved');
  assert.equal(fs.readFile('/data/moved/cache/a.json'), 'a');
  assert.equal(fs.exists('/data/patch-radar'), false);
  assert.equal(fs.readFile('/data/keep.txt'), 'k');
});

test('fake-fs: calls are logged in order with their arguments', () => {
  const fs = createFakeFs({});
  fs.mkdir('/d', {recursive: true});
  fs.writeFile('/d/a.tmp', 'text', {sync: true});
  fs.writeFile('/d/b', 'plain');
  fs.rename('/d/a.tmp', '/d/a');
  fs.exists('/d/a');
  fs.stat('/d/a');
  fs.readFile('/d/a');
  fs.readDir('/d');
  fs.remove('/d/b');
  assert.deepEqual(fs.calls, [
    {op: 'mkdir', path: '/d', recursive: true},
    {op: 'writeFile', path: '/d/a.tmp', text: 'text', sync: true},
    {op: 'writeFile', path: '/d/b', text: 'plain', sync: false},
    {op: 'rename', path: '/d/a.tmp', to: '/d/a'},
    {op: 'exists', path: '/d/a'},
    {op: 'stat', path: '/d/a'},
    {op: 'readFile', path: '/d/a'},
    {op: 'readDir', path: '/d'},
    {op: 'remove', path: '/d/b'},
  ]);
});

test('fake-fs: failOn makes one op throw for one path and still logs the call', () => {
  const fs = createFakeFs({'/d/a': '1', '/d/b': '2'});
  fs.failOn('writeFile', '/d/a', 'No space left on device');
  fs.failOn('rename', '/d/target');
  assert.throws(() => fs.writeFile('/d/a', 'x'), {message: 'fs.writeFile /d/a: No space left on device'});
  assert.equal(fs.readFile('/d/a'), '1'); // other ops and the content are untouched
  fs.writeFile('/d/b', 'y'); // other paths are untouched
  assert.throws(() => fs.rename('/d/b', '/d/target'), {message: 'fs.rename /d/b -> /d/target: Input/output error'});
  assert.equal(fs.exists('/d/target'), false);
  assert.equal(fs.calls.filter(c => c.op === 'writeFile').length, 2);
  fs.clearFailures();
  fs.writeFile('/d/a', 'x');
  assert.equal(fs.readFile('/d/a'), 'x');
});
