// SPDX-License-Identifier: GPL-3.0-or-later
// Menu music: an original loop rendered by scripts/make-music.py (16 bars, 150 BPM, F minor). The
// import bakes the clip into the app; the "*.loop.wav" name lets the bundler take a clip over 10 s.
// Sound.loop plays it sample-exact on the audio side, so stalled frames never cut it. Without
// Sound.loop (an unpatched framework, or no audio output) every call here is a quiet no-op.
import {Sound} from '@ps5-react/core';
import menuLoop from '../../assets/music/patch-radar-menu.loop.wav';
import {createMusicPlayer} from './music-player.js';

const player = createMusicPlayer({sound: Sound, clip: menuLoop, volume: 0.45});

/** Starts the music (once the first screen is shown); no-op while music is off. @returns {boolean} */
export const startMusic = () => player.start();
/** Stops the music; safe to call twice. */
export const stopMusic = () => player.stop();
/** The user's "Music on/off" choice: off stops it, on resumes it if startMusic was called. */
export const setMusicEnabled = enabled => player.setEnabled(enabled);
/** @returns {boolean} */
export const isMusicPlaying = () => player.isPlaying();
