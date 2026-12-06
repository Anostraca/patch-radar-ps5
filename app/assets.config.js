// Copyright (C) 2026 half144 and PS5 React contributors
// SPDX-License-Identifier: GPL-3.0-or-later
// Additional attribution term: see LICENSE-ATTRIBUTION.
// A face is baked only at the sizes it is drawn at: render pixels, twice the sizes of
// tailwind.config.js at 2560 wide. A text in a face at a size missing here would draw in the
// nearest baked size, so a new class pair (font-*, text-*) needs its size added.
//   Inter: game names and running text, with accented Latin letters ('latin-ext'; anything else
//     draws as "?"): small 28, table 32, row 38, name 52.
//   Chakra Petch Medium: labels, tables, list status. ASCII, the arrow between an installed and a
//     newer version, the middle dot, and the ellipsis the renderer ends a cut text with: label 26,
//     table 32, row 38.
//   Chakra Petch SemiBold: the name of the app and the large numbers. The same glyphs: row 38,
//     title 60, big 76.
export default {fonts: {
  'Inter-Regular': {glyphs: 'latin-ext', sizes: [28, 32, 38, 52]},
  'ChakraPetch-Medium': {glyphs: 'ascii', extraGlyphs: '\u2192\u00b7\u2026', sizes: [26, 32, 38]},
  'ChakraPetch-SemiBold': {glyphs: 'ascii', extraGlyphs: '\u2192\u00b7\u2026', sizes: [38, 60, 76]},
}};
