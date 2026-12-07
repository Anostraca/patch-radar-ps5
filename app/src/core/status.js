// SPDX-License-Identifier: GPL-3.0-or-later
// Per-game status and detail lines from one installed title and the cached
// source data. Pure: reads its inputs, changes nothing, never throws on odd
// data. Runs in QuickJS on the console and in Node for tests.
//
// A line is {sourceId, kind, state, stale, entries}. `stale` says the source's
// last check failed and the entries (or the "not listed") are from an earlier
// one. The view's checkedAt is the age of the data: the oldest last good check
// among the store and official sources that apply to the title.
//
// Stores write a PS5 version short: '1.004' can be 01.004.000 or 01.000.004.
// The versions known for the title (its official patches and the installed
// one) settle it: when 01.000.004 is one of them and 01.004.000 is not, the
// store entry is that version, in `version` and in every comparison, and
// `listedAs` keeps what the store wrote. Otherwise the entry is read as
// written and `listedAs` is null. PS4 versions have two groups by themselves.
//
// A store entry carries `size` when the source states one; date and notes are
// for official patches only.
//
// A source of kind 'notes' only adds text to official patches that are newer
// than the installed version: its line appears when there is such a patch, and
// it has no part in the status, the versions or the age of the game. When two
// notes sources have a text for one version, only one of them shows it.

import { parseVersion, compareParts, parseFirmware, firmwareAtMost, versionKey, longFormKey } from './version.js';

function own(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function time(value) {
  return typeof value === 'number' && value > 0 ? value : 0;
}

function textOrNull(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function countOrNull(value) {
  return typeof value === 'number' && value >= 0 && value < Infinity ? value : null;
}

function addUnique(target, value) {
  if (typeof value !== 'string' || value.trim() === '') return;
  if (target.indexOf(value) < 0) target.push(value);
}

// '14.00.00.01' → '14.00', and the long form '14.000.001' → '14.00' too; null
// when the text is not a firmware version.
function shortFirmware(text) {
  if (!parseFirmware(text)) return null;
  const m = /^(\d+)\.(\d+)/.exec(text.trim());
  return m[1] + '.' + (m[2].length === 3 ? m[2].slice(0, 2) : m[2]);
}

function applies(adapter, title) {
  if (typeof adapter.appliesTo !== 'function') return true;
  try {
    return adapter.appliesTo(title) !== false;
  } catch {
    return false;
  }
}

// Version texts are parsed once per computeGame call. The reader gives
// {parts, key} for a version and null for anything else; versions that compare
// equal ('v01.052', '01.052.000') share a key.
function versionReader() {
  const seen = new Map();
  return function read(text) {
    if (typeof text !== 'string') return null;
    let hit = seen.get(text);
    if (hit === undefined) {
      const parts = parseVersion(text);
      hit = parts ? { parts, key: versionKey(parts) } : null;
      seen.set(text, hit);
    }
    return hit;
  };
}

// Where a source keeps its data for one title, and how that source is doing.
// checkedAt is the time of the last check that succeeded, 0 for none.
function readSource(source, adapter, state, titleId) {
  if (adapter.mode === 'catalog') {
    const health = own(own(state, 'sources'), source.id);
    const failing = !!(health && health.error);
    const lastOk = health ? time(health.lastOk) : 0;
    if (!lastOk) return { state: failing ? 'error' : 'never', stale: false, items: [], checkedAt: 0 };
    const catalog = own(own(state, 'catalogs'), source.id);
    const items = list(own(catalog, titleId));
    const cached = !!catalog && typeof catalog === 'object';
    return { state: items.length ? 'ok' : 'no-data', stale: failing && cached, items, checkedAt: lastOk };
  }
  const entry = own(own(own(state, 'titles'), titleId), source.id);
  if (!entry || typeof entry !== 'object') return { state: 'never', stale: false, items: [], checkedAt: 0 };
  const items = list(adapter.kind === 'official' ? entry.patches : adapter.kind === 'notes' ? entry.notes : entry.releases);
  const failed = !!entry.error;
  return {
    state: items.length ? 'ok' : failed ? 'error' : 'no-data',
    stale: failed && items.length > 0,
    items,
    // An entry written before okAt existed succeeded at checkedAt, unless it
    // carries an error: then the age of its data is not known.
    checkedAt: time(entry.okAt) || (failed ? 0 : time(entry.checkedAt)),
  };
}

// Update facts of an official patch: the first value stated for a version.
// notesChars belongs to the notes it came with.
function addFacts(group, item) {
  if (group.size === null) group.size = textOrNull(item.size);
  if (group.date === null) group.date = textOrNull(item.date);
  if (group.patchNotes === null) {
    const notes = textOrNull(item.notes);
    if (notes !== null || group.notesChars === null) {
      group.patchNotes = notes;
      group.notesChars = countOrNull(item.notesChars);
    }
  }
}

// The versions known for a title by key, with the text to show for each: the
// installed version's own, else the official patch's.
function knownVersions(installed, installedVersion, official) {
  const known = new Map();
  if (installedVersion) known.set(installedVersion.key, installed);
  official.byKey.forEach((patch, key) => {
    if (!known.has(key)) known.set(key, patch.version);
  });
  return known;
}

// For a store version of exactly two groups 'A.B': the text of the known
// version A.000.B, when that one is known and A.B.000 is not. null otherwise.
function longForm(parsed, known) {
  const longKey = longFormKey(parsed.parts);
  if (longKey === null || known.has(parsed.key)) return null;
  const text = known.get(longKey);
  return text === undefined ? null : text;
}

// One row per version: parseable versions that compare equal share a row
// ('v01.052' and '01.052.000'), the rest group by their exact text. Newest
// first, versions that do not parse last in the order seen. With `known`, a
// two-group version is read against the known versions first (see longForm).
function groupByVersion(items, read, withFacts, known) {
  const ranked = [];
  const rest = [];
  const byKey = new Map();
  const byText = new Map();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object') continue;
    let version = typeof item.version === 'string' && item.version.trim() !== '' ? item.version : null;
    let parsed = read(version);
    let listedAs = null;
    const long = parsed && known ? longForm(parsed, known) : null;
    if (long !== null) {
      listedAs = version;
      version = long;
      parsed = read(long);
    }
    const index = parsed ? byKey : byText;
    const key = parsed ? parsed.key : version;
    let group = index.get(key);
    if (!group) {
      group = {
        version,
        listedAs,
        parts: parsed ? parsed.parts : null,
        key: parsed ? parsed.key : null,
        formats: [],
        regions: [],
        notes: [],
        size: null,
        date: null,
        patchNotes: null,
        notesChars: null,
      };
      index.set(key, group);
      (parsed ? ranked : rest).push(group);
    }
    addUnique(group.formats, item.format);
    addUnique(group.regions, item.region);
    addUnique(group.notes, item.note);
    if (withFacts) addFacts(group, item);
    // A store that states the size of what it lists: the first one stated for a version.
    else if (group.size === null) group.size = textOrNull(item.size);
  }
  // No two ranked rows compare equal, so the order does not depend on the sort being stable.
  ranked.sort((a, b) => compareParts(b.parts, a.parts));
  return ranked.concat(rest);
}

// The entries of a notes line: for every official patch newer than the installed
// version the first note written for that version, under the patch's own version text.
// Newest first. A notes adapter stores a note under the text of the official version it
// was picked for, so a note counts only when its version is, as written, the text of an
// official patch: never read another way ('1.02' is not 01.000.002, nor 01.002.000 that
// may only come out later). A note an older app version stored under the post's own
// number ('1.02') is not shown; the next check of the source replaces it.
function noteEntries(items, official, read) {
  const found = [];
  const seen = new Set();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object') continue;
    const parsed = official.texts.has(item.version) ? read(item.version) : null;
    const text = textOrNull(item.text);
    if (!parsed || text === null || seen.has(parsed.key)) continue;
    const patch = official.byKey.get(parsed.key);
    if (!patch || !patch.newer) continue;
    seen.add(parsed.key);
    found.push({ patch, date: textOrNull(item.date), text });
  }
  found.sort((a, b) => compareParts(b.patch.parts, a.patch.parts));
  const entries = [];
  for (let i = 0; i < found.length; i++) {
    entries.push({
      version: found[i].patch.version,
      listedAs: null,
      formats: [],
      regions: [],
      note: null,
      newer: true,
      needsFirmware: null,
      size: null,
      date: found[i].date,
      notes: found[i].text,
      notesChars: null,
    });
  }
  return entries;
}

// Two notes sources with a text for one version: one of them is shown, the longer text, the source
// listed first among equals (the notes kept are never teasers: the adapters drop those). The other
// line loses that entry. A line that had notes and lost them all says nothing of its own and is
// left out; a checked line that had none says so ('no-data'). Changes the lines in place and
// returns the ones to keep.
function oneNotePerVersion(notesLines) {
  // The entries' versions are the official patches' own texts: one text per patch.
  const shown = new Map();
  for (let i = 0; i < notesLines.length; i++) {
    const entries = notesLines[i].entries;
    for (let j = 0; j < entries.length; j++) {
      const best = shown.get(entries[j].version);
      if (!best || entries[j].notes.length > best.notes.length) shown.set(entries[j].version, entries[j]);
    }
  }
  const kept = [];
  for (let i = 0; i < notesLines.length; i++) {
    const line = notesLines[i];
    const had = line.entries.length;
    line.entries = line.entries.filter(entry => shown.get(entry.version) === entry);
    if (had > 0 && line.entries.length === 0) continue;
    if (line.state === 'ok' && line.entries.length === 0) line.state = 'no-data';
    kept.push(line);
  }
  return kept;
}

// Official patches of every enabled official source, one per version, in the
// order first seen, the same patches by version key, and every version text the sources
// write (what a note is matched with, see noteEntries). When sources disagree
// on the required firmware the higher one is kept. With ignoreFirmware no patch
// requires any.
function mergeOfficial(lists, read, ignoreFirmware) {
  const merged = [];
  const byKey = new Map();
  const texts = new Set(); // every official version text, as each source writes it
  for (let i = 0; i < lists.length; i++) {
    for (let j = 0; j < lists[i].length; j++) {
      const patch = lists[i][j];
      if (!patch || typeof patch !== 'object') continue;
      const parsed = read(patch.version);
      if (!parsed) continue;
      texts.add(patch.version);
      const required = !ignoreFirmware && parseFirmware(patch.requiredFirmware) ? patch.requiredFirmware : null;
      const found = byKey.get(parsed.key);
      if (!found) {
        const added = { version: patch.version, parts: parsed.parts, requiredFirmware: required, fits: true, needs: null, newer: false };
        merged.push(added);
        byKey.set(parsed.key, added);
      } else if (required && (!found.requiredFirmware || firmwareAtMost(required, found.requiredFirmware) === false)) {
        found.requiredFirmware = required;
      }
    }
  }
  return { merged, byKey, texts };
}

// The higher of two versions ({version, parts}), the first seen among equals.
function higher(best, candidate) {
  return !best || compareParts(candidate.parts, best.parts) > 0 ? candidate : best;
}

export function computeGame(title, state, sources, adapters, firmware) {
  const read = versionReader();
  const installed = title.installedVersion;
  const installedVersion = read(installed);
  const isNewer = (parts) => !!installedVersion && compareParts(parts, installedVersion.parts) > 0;

  const sourceData = [];
  const officialLists = [];
  const sourceList = list(sources);
  for (let i = 0; i < sourceList.length; i++) {
    const source = sourceList[i];
    if (!source || !source.enabled) continue;
    const adapter = own(adapters, source.type);
    if (!adapter || !applies(adapter, title)) continue;
    const data = readSource(source, adapter, state, title.titleId);
    const kind = adapter.kind === 'official' ? 'official' : adapter.kind === 'notes' ? 'notes' : 'store';
    if (kind === 'official') officialLists.push(data.items);
    sourceData.push({ source, kind, data });
  }

  // Official patches: what fits this firmware, and what a version needs when it does not.
  // The patches of a PS4 title state PS4 firmware ('6.20', '11.00'), which says nothing on
  // this console: for those every patch fits and nothing is said about firmware.
  const ps4 = title.platform === 'ps4';
  const official = mergeOfficial(officialLists, read, ps4);
  let latestPatch = null;
  let latestInstallable = null;
  let officialNewer = false;
  let officialNewerFits = false;
  for (let i = 0; i < official.merged.length; i++) {
    const patch = official.merged[i];
    patch.fits = firmwareAtMost(patch.requiredFirmware, firmware) !== false;
    patch.needs = patch.fits ? null : shortFirmware(patch.requiredFirmware);
    latestPatch = higher(latestPatch, patch);
    if (patch.fits) latestInstallable = higher(latestInstallable, patch);
    patch.newer = isNewer(patch.parts);
    if (patch.newer) {
      officialNewer = true;
      if (patch.fits) officialNewerFits = true;
    }
  }

  const known = ps4 ? null : knownVersions(installed, installedVersion, official);

  let lines = [];
  const notesLines = [];
  let bestStore = null;
  let storeNewer = false;
  let comparable = false;
  let checkedAt = Infinity;
  let counted = 0; // sources whose last good check is part of the age
  for (let i = 0; i < sourceData.length; i++) {
    const s = sourceData[i];
    if (s.kind === 'notes') {
      // Nothing to say without a newer official patch. The state is settled with the other notes
      // sources (oneNotePerVersion).
      if (!officialNewer) continue;
      const line = { sourceId: s.source.id, kind: s.kind, state: s.data.state, stale: s.data.stale, entries: noteEntries(s.data.items, official, read) };
      lines.push(line);
      notesLines.push(line);
      continue;
    }
    const isOfficial = s.kind === 'official';
    const groups = groupByVersion(s.data.items, read, isOfficial, isOfficial ? null : known);
    const entries = [];
    for (let j = 0; j < groups.length; j++) {
      const g = groups[j];
      const newer = g.parts !== null && isNewer(g.parts);
      if (g.parts !== null) {
        comparable = true;
        if (!isOfficial) bestStore = higher(bestStore, g);
      }
      if (newer && !isOfficial) storeNewer = true;
      const patch = g.key !== null ? official.byKey.get(g.key) : undefined;
      entries.push({
        version: g.version,
        listedAs: g.listedAs,
        formats: g.formats,
        regions: g.regions,
        note: g.notes.length ? g.notes.join(' / ') : null,
        newer,
        needsFirmware: patch ? patch.needs : null,
        size: g.size,
        date: g.date,
        notes: g.patchNotes,
        notesChars: g.notesChars,
      });
    }
    lines.push({ sourceId: s.source.id, kind: s.kind, state: s.data.state, stale: s.data.stale, entries });
    counted += 1;
    if (s.data.checkedAt < checkedAt) checkedAt = s.data.checkedAt;
  }
  if (notesLines.length > 0) {
    const keptNotes = oneNotePerVersion(notesLines);
    lines = lines.filter(line => line.kind !== 'notes' || keptNotes.indexOf(line) >= 0);
  }

  let status = 'unknown';
  if (installedVersion) {
    if (storeNewer) status = 'update-listed';
    else if (officialNewer) status = officialNewerFits ? 'official-not-listed' : 'official-needs-fw';
    else if (comparable) status = 'up-to-date';
  }

  return {
    titleId: title.titleId,
    name: title.name,
    platform: title.platform,
    installedVersion: installed,
    status,
    bestStoreVersion: bestStore ? bestStore.version : null,
    latestOfficial: latestPatch ? latestPatch.version : null,
    latestOfficialFirmware: latestPatch ? shortFirmware(latestPatch.requiredFirmware) : null,
    latestInstallable: (ps4 || parseFirmware(firmware) !== null) && latestInstallable ? latestInstallable.version : null,
    checkedAt: (counted && checkedAt) || null,
    lines,
  };
}
