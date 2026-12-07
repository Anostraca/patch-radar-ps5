// SPDX-License-Identifier: GPL-3.0-or-later
// mp1st.com adapter: unofficial patch notes for PS5 and PS4 titles. The site is a
// WordPress news site; its REST search, limited to the category of title updates and
// patches, is asked for the game's name and answers with posts
// [{date, title: {rendered}, excerpt: {rendered}}]: about 300 characters of English
// intro per post, the games of the whole category in one answer.
// What is read of a post and what is kept (only {version, date, text}, the version
// one of the title's official ones) is shared with the other notes site: notes-common.js.
// A post title often holds two numbers, the game's own release and the console
// update ("Update 1.5.6 ... via Patch 1.056", "Patch 1.30/1.000.031"): the one that
// is an official version of the title is the one kept.

import {fetchNotes, parsePosts, searchName} from './notes-common.js';

// Some excerpts open with a tag of the site's editor ("[summaraize] As expected, ..."):
// one bracketed word or few at the very start is not part of the text.
const LEADING_TAG = /^\[[^[\]]{1,40}\]\s*/;

function withoutTag(text) {
  return text.replace(LEADING_TAG, '');
}

/**
 * The notes in one search answer of the site (see parsePosts in notes-common.js).
 * @param {{official?: Array<{version: string, date: string|null}>, installed?: string|null, ps4?: boolean}} versions the title's versions
 */
export function parseMp1stPosts(json, gameName, versions) {
  return parsePosts(json, gameName, versions, withoutTag);
}

export const mp1st = {
  type: 'mp1st-notes',
  mode: 'title',
  kind: 'notes',
  // Asked only about a title for which an official source lists a newer version.
  needsOfficialNewer: true,
  // The site writes about PS4 games too: their versions ('01.26') are read by value like the
  // PS5 ones, never the PS5 short way.
  appliesTo(title) {
    return (title.platform === 'ps5' || title.platform === 'ps4') && searchName(title.name) !== null;
  },
  fetchTitle(source, http, title, hint) {
    return fetchNotes(source, http, title, hint, parseMp1stPosts);
  },
};
