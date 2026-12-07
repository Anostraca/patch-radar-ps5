// SPDX-License-Identifier: GPL-3.0-or-later
// Version and firmware parsing/comparison. Pure string code: runs in QuickJS
// on the console and in Node for tests.

// Optional v/V, then 2 to 4 dot-separated groups of 1 to 3 digits, anchored at
// the start. What follows must be the end, whitespace or any character other
// than a digit, a dot or "x" (so "12.xx" and "1.2345" are not versions).
const VERSION_RE = /^[vV]?(\d{1,3}(?:\.\d{1,3}){1,3})(?![\d.x])/;

// Major.minor at the start; further groups ("13.40.00.02") are ignored. The kernel's long form
// has a three-digit second group ("13.600.001"): its first two digits are the minor.
const FIRMWARE_RE = /^(\d{1,3})\.(\d{1,3})(?![\dx])/;

export function parseVersion(text) {
  if (typeof text !== 'string') return null;
  const m = VERSION_RE.exec(text.trim());
  if (!m) return null;
  const parts = m[1].split('.');
  const out = [];
  for (let i = 0; i < parts.length; i++) out.push(parseInt(parts[i], 10));
  return out;
}

// Compares two parsed versions; missing parts count as 0.
export function compareParts(a, b) {
  const n = a.length > b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) {
    const x = i < a.length ? a[i] : 0;
    const y = i < b.length ? b[i] : 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

// The text that parsed versions comparing equal share: the groups as numbers, trailing zero groups
// left out ('01.052.000' and 'v1.52' are both '1.52').
export function versionKey(parts) {
  let end = parts.length;
  while (end > 1 && parts[end - 1] === 0) end--;
  return parts.slice(0, end).join('.');
}

// A PS5 version written short, 'A.B' with B not 0, is A.B.000 or A.000.B. The key of the second
// reading, or null for a version of another shape. Which one is meant is up to the versions known
// for the title (status.js: the first reading unless only the second one is known).
export function longFormKey(parts) {
  return parts.length === 2 && parts[1] !== 0 ? parts[0] + '.0.' + parts[1] : null;
}

// null (and anything that does not parse) is lowest; missing parts count as 0.
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  return compareParts(pa, pb);
}

export function isNewer(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return false;
  return compareParts(pa, pb) > 0;
}

// Original string of the highest parseable entry; the first seen among equals.
export function maxVersion(list) {
  if (!Array.isArray(list)) return null;
  let best = null;
  let bestParts = null;
  for (let i = 0; i < list.length; i++) {
    const parts = parseVersion(list[i]);
    if (!parts) continue;
    if (!bestParts || compareParts(parts, bestParts) > 0) {
      best = list[i];
      bestParts = parts;
    }
  }
  return best;
}

export function parseFirmware(text) {
  if (typeof text !== 'string') return null;
  const m = FIRMWARE_RE.exec(text.trim());
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2].length === 3 ? m[2].slice(0, 2) : m[2], 10)];
}

// true when the required firmware is not above the console's; null when
// either side is unknown.
export function firmwareAtMost(required, consoleFw) {
  const r = parseFirmware(required);
  const c = parseFirmware(consoleFw);
  if (!r || !c) return null;
  return compareParts(r, c) <= 0;
}
