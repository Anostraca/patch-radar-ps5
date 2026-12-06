// SPDX-License-Identifier: GPL-3.0-or-later
// Sony version-file adapter: the XML named by a title's versionFileUri, holding a
// <package content_ver="01.056.000" system_ver="0x13400002" ...> element.
// No DOM on the console: the two attributes are read with string patterns. The
// URL attributes of the element (manifest, package, delta) are never read, and
// each kept field goes through its cleaner in formats.js. The file has no size,
// date or notes: those Patch fields are null.

import {cleanVersion, cleanFirmware, SourceFormatError} from '../formats.js';
import {maxVersion} from '../version.js';

const MAX_BYTES = 1048576;
const CONTENT_VER_RE = /(?:^|\s)content_ver\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const SYSTEM_VER_RE = /(?:^|\s)system_ver\s*=\s*(?:"([^"]*)"|'([^']*)')/;
// 0xMMmm....: first byte major, second byte minor, written as decimal-looking pairs.
const SYSTEM_VER_HEX_RE = /^0[xX]([0-9]{2})([0-9]{2})[0-9a-fA-F]{4}$/;

// The attribute's raw value, or null when the tag does not have it.
function attribute(re, tag) {
  const m = re.exec(tag);
  if (!m) return null;
  return m[1] !== undefined ? m[1] : m[2];
}

function firmwareOf(systemVer) {
  if (systemVer === null) return null;
  const m = SYSTEM_VER_HEX_RE.exec(systemVer.trim());
  return m ? cleanFirmware(m[1] + '.' + m[2]) : null;
}

export function parseSonyVersionXml(xml) {
  // Fixed text on purpose: the message must not quote the body.
  if (typeof xml !== 'string') throw new SourceFormatError('answer is not a version file');
  const packageTag = /<package(?=[\s/>])([^>]*)>/g;
  const patches = [];
  let m;
  while ((m = packageTag.exec(xml)) !== null) {
    const version = cleanVersion(attribute(CONTENT_VER_RE, m[1]));
    if (version === null) continue;
    patches.push({
      version,
      requiredFirmware: firmwareOf(attribute(SYSTEM_VER_RE, m[1])),
      isLatest: false,
      size: null,
      date: null,
      notes: null,
      notesChars: null,
    });
  }
  if (patches.length === 0) throw new SourceFormatError('answer is not a version file');
  // The file describes the current patch. Should it ever list several, only the
  // highest one is the latest (the first when none of the versions parse).
  const best = maxVersion(patches.map(patch => patch.version));
  let latest = 0;
  if (best !== null) latest = patches.findIndex(patch => patch.version === best);
  patches[latest].isLatest = true;
  return patches;
}

// The file's address comes from the title, not from the source entry.
async function fetchTitle(_source, http, title) {
  const uri = title.versionFileUri;
  if (typeof uri !== 'string' || uri === '') return {patches: []};
  // Transport errors (HttpError) pass through untouched.
  const res = await http.get(uri, {headers: {}, maxBytes: MAX_BYTES});
  if (res.status === 404) return {patches: []};
  if (res.status !== 200) throw new SourceFormatError('status ' + res.status);
  return {patches: parseSonyVersionXml(res.text)};
}

export const sony = {
  type: 'sony-version-xml',
  mode: 'title',
  kind: 'official',
  appliesTo(title) {
    return title.versionFileUri != null;
  },
  fetchTitle,
};
