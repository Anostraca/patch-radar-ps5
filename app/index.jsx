// SPDX-License-Identifier: GPL-3.0-or-later
// Entry point: registers the one screen. Everything else lives under src/.
import {AppRegistry} from '@ps5-react/core';
import {App} from './src/ui/App.jsx';

AppRegistry.registerComponent('patch-radar', () => App);
