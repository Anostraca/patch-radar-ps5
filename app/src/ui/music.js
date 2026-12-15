// SPDX-License-Identifier: GPL-3.0-or-later
// Menu music: three original loops rendered by scripts/make-music.py, played in rotation (a few
// minutes each, the first one picked at random). The imports bake the clips into the app; the
// "*.loop.wav" names let the bundler take clips over 10 s. Sound.loop plays a clip sample-exact on the
// audio side, so stalled frames never cut it. Without Sound.loop (an unpatched framework, or no audio
// output) every call here is a quiet no-op.
import {Sound} from '@ps5-react/core';
import radarSweep from '../../assets/music/radar-sweep.loop.wav';
import glassMeridian from '../../assets/music/glass-meridian.loop.wav';
import coldRelay from '../../assets/music/cold-relay.loop.wav';
import {createMusicPlayer} from './music-player.js';

// Loop lengths in seconds (bars x 4 beats x 60 / BPM), as scripts/make-music.py renders them.
const TRACKS = [
  {clip: radarSweep, seconds: 25.6},    // Radar Sweep: 16 bars at 150 BPM
  {clip: glassMeridian, seconds: 48},   // Glass Meridian: 24 bars at 120 BPM
  {clip: coldRelay, seconds: 38.4},     // Cold Relay: 16 bars at 100 BPM
];

const player = createMusicPlayer({sound: Sound, tracks: TRACKS, volume: 0.25});

/** Starts the music (once the first screen is shown); no-op while music is off. @returns {boolean} */
export const startMusic = () => player.start();
/** Stops the music; safe to call twice. */
export const stopMusic = () => player.stop();
/** The user's "Music on/off" choice: off stops it, on resumes it if startMusic was called. */
export const setMusicEnabled = enabled => player.setEnabled(enabled);
/** @returns {boolean} */
export const isMusicPlaying = () => player.isPlaying();
