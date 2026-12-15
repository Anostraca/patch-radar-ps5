// SPDX-License-Identifier: GPL-3.0-or-later
// Patch-history adapter for PS4 titles (orbispatches). The site works like the
// PS5 one, so the request flow, the page-key handling and the Patch building are
// the helper in prospero.js; only the entry's field names differ. This site also
// has a change-log preview. Requests go to the source's own url and nowhere else.

import {fetchPatchHistory, parsePatchList} from './prospero.js';

export function parseOrbisPatches(json) {
  return parsePatchList(json, entry => ({
    version: entry.version,
    requiredFirmware: entry.required_firmware,
    size: entry.filesize,
    date: entry.creation_date,
    notes: entry.changelog_preview,
    notesChars: entry.changelog_charcount,
  }));
}

export const orbis = {
  type: 'orbis-history',
  mode: 'title',
  kind: 'official',
  hostClass: 'patch-history', // a few requests at once (HOST_CLASSES in http.js)
  appliesTo(title) {
    return title.platform === 'ps4';
  },
  fetchTitle(source, http, title) {
    return fetchPatchHistory(source, http, title, parseOrbisPatches);
  },
};
