// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseVersion,
  compareVersions,
  isNewer,
  maxVersion,
  parseFirmware,
  firmwareAtMost,
} from '../app/src/core/version.js';

test('parseVersion reads dotted versions', () => {
  assert.deepEqual(parseVersion('v01.052'), [1, 52]);
  assert.deepEqual(parseVersion('01.052.000'), [1, 52, 0]);
  assert.deepEqual(parseVersion('v1.05 + DLC'), [1, 5]);
  assert.deepEqual(parseVersion('01.052.000.001'), [1, 52, 0, 1]);
  assert.deepEqual(parseVersion('1.0'), [1, 0]);
});

test('parseVersion rejects text that is not a version', () => {
  for (const bad of ['', 'Latest', null, undefined, 'v', '12.xx', 'abc 1.02']) assert.equal(parseVersion(bad), null);
});

test('parseVersion trims and accepts an upper-case V', () => {
  assert.deepEqual(parseVersion('  V01.052\n'), [1, 52]);
  assert.deepEqual(parseVersion('01.052(patch)'), [1, 52]);
});

test('parseVersion rejects out-of-shape numbers', () => {
  for (const bad of ['1', '1234.5', '1.2345', '1.2.3.4.5', '1.05x', '1.05.', '1.05.x', 105, {}]) {
    assert.equal(parseVersion(bad), null, String(bad));
  }
});

test('compareVersions', () => {
  assert.equal(compareVersions('v01.052', '01.052.000'), 0);
  assert.equal(compareVersions('01.056.000', '01.052'), 1);
  assert.equal(compareVersions(null, '01.000'), -1);
});

test('compareVersions treats null and unparseable as lowest', () => {
  assert.equal(compareVersions('01.000', null), 1);
  assert.equal(compareVersions(null, null), 0);
  assert.equal(compareVersions('junk', '00.00'), -1);
  assert.equal(compareVersions('junk', null), 0);
});

test('compareVersions compares numerically with missing parts as 0', () => {
  assert.equal(compareVersions('01.052', '01.052.000.001'), -1);
  assert.equal(compareVersions('1.10', '1.9'), 1);
  assert.equal(compareVersions('02.000', '01.999.999'), 1);
});

test('isNewer', () => {
  assert.equal(isNewer('01.01', '01.00'), true);
  assert.equal(isNewer('Latest', '01.00'), false);
});

test('isNewer is false for equal, older and unparseable', () => {
  assert.equal(isNewer('01.00', '01.00.000'), false);
  assert.equal(isNewer('01.00', '01.01'), false);
  assert.equal(isNewer('01.00', 'Latest'), false);
  assert.equal(isNewer('01.00', null), false);
  assert.equal(isNewer(null, null), false);
});

test('maxVersion returns the original string, first seen among equals', () => {
  assert.equal(maxVersion(['01.041', 'junk', 'v01.052', '01.052.000']), 'v01.052');
});

test('maxVersion returns null when nothing parses', () => {
  assert.equal(maxVersion([]), null);
  assert.equal(maxVersion(['junk', null, undefined, '']), null);
  assert.equal(maxVersion(null), null);
  assert.equal(maxVersion(undefined), null);
});

test('parseFirmware', () => {
  assert.deepEqual(parseFirmware('13.40.00.02'), [13, 40]);
  assert.deepEqual(parseFirmware('13.60'), [13, 60]);
  assert.equal(parseFirmware('macOS 26'), null);
});

test('parseFirmware reads the long kernel form: a three-digit second group counts by its first two digits', () => {
  assert.deepEqual(parseFirmware('13.600.001'), [13, 60]);
  assert.deepEqual(parseFirmware('09.000.001'), [9, 0]);
  assert.deepEqual(parseFirmware(' 4.030.000'), [4, 3]);
  assert.deepEqual(parseFirmware('13.600'), [13, 60]);
  // the short forms are read as before
  assert.deepEqual(parseFirmware('13.60'), [13, 60]);
  assert.deepEqual(parseFirmware('13.6'), [13, 6]);
  assert.deepEqual(parseFirmware('13.40.00.02'), [13, 40]);
  assert.equal(parseFirmware('13.6000'), null);
});

test('parseFirmware reads the leading version of what the patched host reports', () => {
  // DeviceInfo.firmware after the numeric-firmware patch: the chosen version, then what each source said.
  const full = '13.60.00.07 (sw 13.59.00.01, pro 13.60.00.07, sdk 13.60.00.07, kern 13.60)';
  assert.deepEqual(parseFirmware(full), [13, 60]);
  assert.deepEqual(parseFirmware('13.60 (sw 13.59.00.01, kern 13.60)'), [13, 60]);
  assert.deepEqual(parseFirmware('11.60.00.05 (sw 12.59.00.01, pro 11.60.00.05)'), [11, 60]);
  assert.deepEqual(parseFirmware('04.03.00.00 (sw 09.59.00.01, pro 04.03.00.00)'), [4, 3]);
  assert.deepEqual(parseFirmware('13.60.00.07 (sw 13.59.00.01, pr'), [13, 60]); // cut by a short buffer
  // the patches that need exactly this firmware fit it
  assert.equal(firmwareAtMost('13.60.00.07', full), true);
  assert.equal(firmwareAtMost('13.80.00.00', full), false);
});

test('firmwareAtMost compares the long kernel form like the short one', () => {
  assert.equal(firmwareAtMost('13.80.00.00', '13.600.001'), false);
  assert.equal(firmwareAtMost('13.40.00.02', '13.600.001'), true);
  assert.equal(firmwareAtMost('13.60.00.00', '13.600.001'), true);
  assert.equal(firmwareAtMost('14.00.00.00', '13.600.001'), false);
  assert.equal(firmwareAtMost('9.60', ' 9.000.001'), false);
});

test('parseFirmware rejects non-firmware input', () => {
  for (const bad of ['', null, undefined, '13', '13.xx', 'fw 13.60', 13.6]) {
    assert.equal(parseFirmware(bad), null, String(bad));
  }
});

test('firmwareAtMost', () => {
  assert.equal(firmwareAtMost('13.40.00.02', '13.60'), true);
  assert.equal(firmwareAtMost('14.20.00.01', '13.60'), false);
  assert.equal(firmwareAtMost(null, '13.60'), null);
});

test('firmwareAtMost compares numerically and is null when either side is unknown', () => {
  assert.equal(firmwareAtMost('13.60', '13.60.00.05'), true);
  assert.equal(firmwareAtMost('13.61', '13.60'), false);
  assert.equal(firmwareAtMost('9.60', '13.60'), true);
  assert.equal(firmwareAtMost('13.60', '9.60'), false);
  assert.equal(firmwareAtMost('13.60', null), null);
  assert.equal(firmwareAtMost('junk', 'macOS 26'), null);
});
