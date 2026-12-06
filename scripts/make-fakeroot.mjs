#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Fake console tree for the desktop preview. The preview maps every absolute path the app uses to
// a folder under <framework>/.build/app/sandbox/, so this writes there what the installed scan
// reads on a console: /user/app, /user/appmeta, the PS4 database text, and an empty
// /data/patch-radar (no cache, so the first run checks every source).
//
//   node scripts/make-fakeroot.mjs [--firmware 13.60] [sandbox dir]
//   cd "$PATCH_RADAR_TOOLCHAIN/ps5-react" && python3 tools/cli.py preview --app-dir <abs path>/app
//
// --firmware writes a config.json with that firmware: the preview reports "macOS <version>" as its
// firmware, so without it the app runs with the firmware unknown ("FW ?", no firmware warnings).
//
// Nothing here touches a console. Names are made up to exercise the text rules. Two titles are
// meant to match real listings: PPSA21704 (installed 01.041.000, so the sources show it as an
// update) and the PS4 title CUSA07399 (installed 01.00, so the PS4 patch history shows newer
// versions with their notes). Titles left in the sandbox by an earlier run are removed, so a run
// never asks the sources about anything but these.
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, join, resolve} from 'node:path';

const toolchain = process.env.PATCH_RADAR_TOOLCHAIN || join(homedir(), '.cache', 'patch-radar');
const args = process.argv.slice(2);
const firmwareAt = args.indexOf('--firmware');
const firmware = firmwareAt >= 0 ? args.splice(firmwareAt, 2)[1] : null;
if (firmwareAt >= 0 && !/^\d{1,3}\.\d{1,3}$/.test(firmware || '')) {
  console.error('make-fakeroot: --firmware needs a value like 13.60');
  process.exit(1);
}
const sandbox = resolve(args[0] || join(toolchain, 'ps5-react', '.build', 'app', 'sandbox'));

// This script deletes <sandbox>/user/app, <sandbox>/user/appmeta and <sandbox>/data/patch-radar:
// refuse any folder that is not a preview sandbox.
if (basename(sandbox) !== 'sandbox') {
  console.error(`make-fakeroot: ${sandbox} is not a preview sandbox folder (its name must be "sandbox")`);
  process.exit(1);
}

const PS5_TITLES = [
  {titleId: 'PPSA21704', version: '01.041.000', name: 'Kingdom Come: Deliverance II'},
  {titleId: 'PPSA01284', version: '01.000.000', name: 'Sample™ Quest® – “Definitive” Edition'},
  {titleId: 'PPSA03396', version: '01.200.000', name: 'Poké Größe: Łódź Český Dobrodružství'},
  {titleId: 'PPSA07923', version: '02.003.000', name: 'ASTRO SAMPLE ゲーム'},
  {titleId: 'PPSA10112', version: '01.010.000', name: `A Very Long Name That Keeps Going ${'And Going '.repeat(24)}To The End`},
];
const PS4_TITLE = {titleId: 'CUSA07399', version: '01.00', name: 'Sample PS4 Adventure'};

function write(path, text) {
  const file = join(sandbox, path);
  mkdirSync(join(file, '..'), {recursive: true});
  writeFileSync(file, text);
}

for (const folder of ['app', 'appmeta']) rmSync(join(sandbox, 'user', folder), {recursive: true, force: true});

for (const title of PS5_TITLES) {
  mkdirSync(join(sandbox, 'user', 'app', title.titleId), {recursive: true});
  write(join('user', 'appmeta', title.titleId, 'param.json'), JSON.stringify({
    titleId: title.titleId,
    contentVersion: title.version,
    localizedParameters: {defaultLanguage: 'en-US', 'en-US': {titleName: title.name}},
  }, null, 2));
}

// PS4 titles have no param.json: version and name are read from the text of the system database.
mkdirSync(join(sandbox, 'user', 'app', PS4_TITLE.titleId), {recursive: true});
write(join('system_data', 'priv', 'mms', 'app.db'),
  `SQLite format 3\u0000..${PS4_TITLE.titleId}APP_VER${PS4_TITLE.version}\u0001..${PS4_TITLE.titleId}TITLE${PS4_TITLE.name}\u0001..`);

const dataDir = join(sandbox, 'data', 'patch-radar');
rmSync(dataDir, {recursive: true, force: true});
mkdirSync(dataDir, {recursive: true});
if (firmware) writeFileSync(join(dataDir, 'config.json'), `${JSON.stringify({firmware, hidden: []}, null, 2)}\n`);

console.log(`fake console tree: ${sandbox}`);
console.log(`  ${PS5_TITLES.length} PS5 titles, 1 PS4 title, ${firmware ? `data/patch-radar with firmware ${firmware}` : 'empty data/patch-radar'}`);
