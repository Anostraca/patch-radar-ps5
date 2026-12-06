// Copyright (C) 2026 half144 and PS5 React contributors
// SPDX-License-Identifier: GPL-3.0-or-later
// Additional attribution term: see LICENSE-ATTRIBUTION.
export default {theme: {extend: {
  colors: {
    // Ground, panel fill (drawn at 80 %), and the one accent: frames, focus, a newer version in a store.
    ink: '#05080d', panel: '#081018', neon: '#25e2ff',
    // Text, secondary text, firmware and staleness warnings, "official only".
    fg: '#e8f4f8', dim: '#8fa3b0', warn: '#ffb020', official: '#c79bff',
  },
  // Chakra Petch for the name, labels and every number; Inter for game names and running text
  // (it is the one baked with accented letters, see assets.config.js).
  fontFamily: {inter: './assets/Inter-Regular.ttf', num: './assets/ChakraPetch-Medium.ttf', head: './assets/ChakraPetch-SemiBold.ttf'},
  // Every size in use; assets.config.js lists which face is baked at which of them.
  fontSize: {label: '13px', small: '14px', table: '16px', row: '19px', name: '26px', title: '30px', big: '38px'},
}}};
