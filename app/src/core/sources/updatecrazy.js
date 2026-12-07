// SPDX-License-Identifier: GPL-3.0-or-later
// updatecrazy.com adapter: unofficial patch notes for PS5 titles. The site is a
// WordPress news site that relays patch notes; its REST search is asked for the
// game's name and answers with posts [{date, title: {rendered}, excerpt: {rendered}}].
// What is read of a post and what is kept (only {version, date, text}, the version
// one of the title's official ones) is shared with the other notes site: notes-common.js.

import {fetchNotes, parsePosts, plainWords, searchName} from './notes-common.js';

// plainWords is shared with the listing crawl adapter (superpsx.js).
export {plainWords, searchName};

// The excerpts open with "<game> update <n> is now available ... According to
// the official <game> patch notes, ": the preview starts after that.
const LEAD_START = 'According to ';
const LEAD_END = 'patch notes, ';
const LEAD_SPAN = 80;

function withoutLead(text) {
  const start = text.indexOf(LEAD_START);
  if (start === -1) return text;
  const end = text.toLowerCase().indexOf(LEAD_END, start);
  if (end === -1 || end - start > LEAD_SPAN) return text;
  const rest = text.slice(end + LEAD_END.length).trim();
  return rest === '' ? text : rest.charAt(0).toUpperCase() + rest.slice(1);
}

/**
 * The notes in one search answer of the site (see parsePosts in notes-common.js).
 * @param {{official?: Array<{version: string, date: string|null}>, installed?: string|null}} versions the title's versions
 */
export function parseUpdatecrazyPosts(json, gameName, versions) {
  return parsePosts(json, gameName, versions, withoutLead);
}

export const updatecrazy = {
  type: 'updatecrazy-notes',
  mode: 'title',
  kind: 'notes',
  // Asked only about a title for which an official source lists a newer version.
  needsOfficialNewer: true,
  appliesTo(title) {
    return title.platform === 'ps5' && searchName(title.name) !== null;
  },
  fetchTitle(source, http, title, hint) {
    return fetchNotes(source, http, title, hint, parseUpdatecrazyPosts);
  },
};
