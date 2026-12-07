// SPDX-License-Identifier: GPL-3.0-or-later
// Adapter registry: every source adapter, keyed by its `type` (the value used in
// sources.json).

import {blackbox} from './blackbox.js';
import {fpkgi} from './fpkgi.js';
import {overdrive} from './overdrive.js';
import {wordpress} from './wordpress.js';
import {prospero} from './prospero.js';
import {orbis} from './orbis.js';
import {sony} from './sony.js';
import {updatecrazy} from './updatecrazy.js';
import {superpsx} from './superpsx.js';
import {mp1st} from './mp1st.js';

export const adapters = {
  [blackbox.type]: blackbox,
  [fpkgi.type]: fpkgi,
  [overdrive.type]: overdrive,
  [wordpress.type]: wordpress,
  [prospero.type]: prospero,
  [orbis.type]: orbis,
  [sony.type]: sony,
  [updatecrazy.type]: updatecrazy,
  [superpsx.type]: superpsx,
  [mp1st.type]: mp1st,
};
