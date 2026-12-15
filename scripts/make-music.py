#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Render Patch Radar's menu music: three original dark-synthwave loops, synthesized from scratch.

    python3 scripts/make-music.py [--track N|TITLE ...] [--preview-dir DIR]

Writes one file per track into app/assets/music/ (<title>.loop.wav), 48 kHz mono 16-bit, an exact whole
number of bars, each made to loop endlessly through Sound.loop (the "*.loop.wav" name lifts the
bundler's 10 s cap to 60 s; see scripts/setup-toolchain.sh, "sound-loop patch"). The app plays them in
rotation (app/src/ui/music-player.js): a few minutes of one track, then the next, switched at a loop
end. So every track starts with a soft entry and ends on a breath, and the switch lands softly.
--track renders only the named tracks (number or title; a track renders the same bytes alone or with
the others). With --preview-dir it also writes, per track, the loop and the loop played twice (to hear
the seam), and, when all tracks are rendered, rotation-demo.wav: the end of each track cut into the
start of the next the way the app switches them.

Every sound is computed here from oscillators and seeded noise: no samples, no recordings, no
downloads, Python standard library only. Same input, same bytes: the noise has a fixed seed per track,
and so do the small velocity and timing variations that keep the parts from sounding mechanical.

Built to loop: every note, reverb and delay tail that runs past the last sample is folded back onto
the start, and every filter or effect that carries state runs over the loop twice and keeps the second
pass (its state at the start is then the state at the end). Loudness: each track's loudest section is
set to -18.5 dBFS RMS and no sample passes -3.5 dBFS; it plays under a menu for minutes. The numbers
printed per track are the only check: peak, RMS per section, level above 4 kHz and spectral centroid per
section, DC, band energy, and the seam (the step from the last sample to the first, and the short-time
RMS and spectral centroid across it in the loop played twice).

The tracks:
1. Radar Sweep (F minor, 150 BPM, 16 bars, 25.6 s). Bars 1-8 (A): pad, drone, a plucked arpeggio, a
   soft half-time kick, quiet hats, a gentle build in bar 8. Bars 9-16 (B): the same round kick on beats
   1 and 3, a soft off-beat bass, a dull clap on 2 and 4, 8th hats, and the lead motif on a warm,
   low-passed saw voice; bar 16 drops the kick under a falling sweep back into bar 1. Chords, two bars
   each: Fm, Db, Bbm, C.
2. Glass Meridian (D minor, 120 BPM, 24 bars, 48 s). Intro (bars 1-4): wide pad, drone and an 8th-note
   arpeggio opening up. Build (5-12): the theme on a soft lead, quarter-note bass, toms and a sub hit,
   a tom fill and riser into the peak. Peak (13-20): the theme again doubled an octave below, octave bass
   in 8ths, half-time drums (kick, toms, a clap on beat 3), 16th arpeggio. Turnaround (21-24): Gm and A
   with the drums out and a falling sweep, a breath before bar 1. Chords: Dm, Bb, F, C two bars each.
3. Cold Relay (C minor, 100 BPM, 16 bars, 38.4 s). Intro (bars 1-4): a slow pad swell and a sparse,
   echoing pluck. Build (5-8): tom pulse, quarter-note bass, a sub hit, a tom fill and riser. Peak
   (9-14): a chord a bar under a wide pad, the theme doubled an octave below, octave bass in 8ths, toms,
   kick and a clap on beat 3. Turnaround (15-16): Fm and G, drums out, the lead hanging on the leading
   tone, a breath before bar 1. Chords: Cm, Ab, Eb, Bb (two bars each, then one each), Cm, Ab, Fm, G.
"""
import argparse
import cmath
import hashlib
import math
import random
import struct
import sys
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MUSIC_DIR = ROOT / "app/assets/music"

SR = 48000
TAU = 2 * math.pi
SEED = 0x5052_4144             # "PRAD"
TAIL = 8 * SR                  # room for sounds that ring past the end; folded onto the start
TARGET_DB = -18.5              # RMS of each track's loudest section
CEILING_DB = -3.5              # no sample above this

# The beat grid of the track being rendered; set_grid() sets these.
BPM = BEAT = BAR = STEP = BARS = N = 0
rng = random.Random(SEED)
_caches = []


def set_grid(bpm, bars, seed):
    global BPM, BEAT, BAR, STEP, BARS, N, rng
    assert SR * 60 % (bpm * 4) == 0, "a 16th must be a whole number of samples"
    BPM = bpm
    BEAT = SR * 60 // bpm
    BAR = 4 * BEAT
    STEP = BEAT // 4
    BARS = bars
    N = bars * BAR
    rng = random.Random(seed)
    for store in _caches:
        store.clear()


def cached(function):
    """Memoises an instrument for the track being rendered (set_grid() clears every cache)."""
    store = {}
    _caches.append(store)

    def wrapper(*args):
        if args not in store:
            store[args] = function(*args)
        return store[args]
    wrapper.__doc__ = function.__doc__
    return wrapper


def hz(midi):
    return 440.0 * 2.0 ** ((midi - 69) / 12.0)


def cents(value):
    return 2.0 ** (value / 1200.0)


def noise(count):
    uniform = rng.random
    return [uniform() * 2.0 - 1.0 for _ in range(count)]


def onepole(cutoff):
    return 1.0 - math.exp(-TAU * cutoff / SR)


def lowpass(x, cutoff, poles=1):
    a = onepole(cutoff)
    for _ in range(poles):
        y = 0.0
        out = [0.0] * len(x)
        for i, v in enumerate(x):
            y += a * (v - y)
            out[i] = y
        x = out
    return x


def highpass(x, cutoff, poles=1):
    a = onepole(cutoff)
    for _ in range(poles):
        y = 0.0
        out = [0.0] * len(x)
        for i, v in enumerate(x):
            y += a * (v - y)
            out[i] = v - y
        x = out
    return x


def svf_coefficients(cutoff, k):
    """Zavalishin's state-variable filter: (a1, a2, a3) for a cutoff and damping k = 1/Q."""
    g = math.tan(math.pi * min(cutoff, 18000.0) / SR)
    a1 = 1.0 / (1.0 + g * (g + k))
    return a1, g * a1, g * g * a1


def bandpass(x, cutoff, q):
    a1, a2, a3 = svf_coefficients(cutoff, 1.0 / q)
    ic1 = ic2 = 0.0
    out = [0.0] * len(x)
    for i, v in enumerate(x):
        v3 = v - ic2
        v1 = a1 * ic1 + a2 * v3
        v2 = ic2 + a2 * ic1 + a3 * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        out[i] = v1
    return out


def circular(process, x):
    """Runs a stateful process over the loop twice and keeps the second pass: loop-steady output."""
    return process(x + x)[len(x):]


def polyblep(t, dt):
    if t < dt:
        t /= dt
        return t + t - t * t - 1.0
    if t > 1.0 - dt:
        t = (t - 1.0) / dt
        return t * t + t + t + 1.0
    return 0.0


class Track:
    def __init__(self):
        self.buf = [0.0] * (N + TAIL)

    def add(self, start, samples, gain=1.0):
        """Mixes samples in at `start`, wrapped into the loop (a negative start is near the loop's end)."""
        start %= N
        buf = self.buf
        end = min(len(buf), start + len(samples))
        for i in range(start, end):
            buf[i] += samples[i - start] * gain

    def folded(self):
        """The loop with everything that rang past its end mixed back onto its start."""
        out = self.buf[:N]
        for i in range(N, len(self.buf)):
            out[i % N] += self.buf[i]
        return out


class Mix:
    """The four buses every arrangement writes to."""
    def __init__(self):
        self.low = Track()     # kick, bass, toms, sub hits, drone: not high-passed, not side-chained
        self.high = Track()    # everything else: high-passed, gently side-chained
        self.sends = Track()   # reverb send
        self.echoes = Track()  # delay send
        self.kicks = []        # (sample, duck depth)


# ---- instruments ---------------------------------------------------------------------------------

@cached
def kick(root_hz):
    """A round, short kick: a sine swept gently down onto the root, barely saturated, low-passed."""
    length = int(0.26 * SR)
    out = [0.0] * length
    phase = 0.0
    for i in range(length):
        t = i / SR
        f = root_hz + (210.0 - root_hz) * math.exp(-t / 0.02)
        phase += f / SR
        y = math.tanh(1.3 * math.sin(TAU * phase)) / math.tanh(1.3)
        env = math.exp(-t / 0.075) * min(1.0, t / 0.0008)  # no step at the first sample
        if t > 0.22:
            env *= 0.5 + 0.5 * math.cos(math.pi * (t - 0.22) / 0.04)
        out[i] = y * env
    soft = lowpass(out, 320.0, 2)
    peak = max(abs(v) for v in soft)
    return [v / peak for v in soft]


@cached
def offbeat_bass(root_hz, length):
    """A soft, rounded root note on an "and" that fades before the next beat."""
    out = [0.0] * length
    phase = 0.0
    fade = int(0.004 * SR)
    for i in range(length):
        t = i / SR
        phase += root_hz / SR
        s = math.sin(TAU * phase) + 0.25 * math.sin(2 * TAU * phase)
        y = math.tanh(1.4 * s) / math.tanh(1.4)
        env = min(1.0, t / 0.006) * math.exp(-t / 0.11)
        if i > length - fade:
            env *= (length - i) / fade
        out[i] = y * env
    return lowpass(out, 600.0, 2)


@cached
def bass_note(midi, length, bright):
    """Synth bass: two saws a few cents apart through a low-pass that closes fast, over a sine sub."""
    f = hz(midi)
    phases = [0.0, 0.5]
    steps = [f * cents(-5) / SR, f * cents(5) / SR]
    sub = 0.0
    out = [0.0] * length
    ic1 = ic2 = 0.0
    a1 = a2 = a3 = 0.0
    release = int(0.012 * SR)
    for i in range(length):
        t = i / SR
        if i % 16 == 0:
            a1, a2, a3 = svf_coefficients(170.0 + bright * 900.0 * math.exp(-t / 0.07), 1.0 / 1.1)
        x = 0.0
        for j in range(2):
            p = phases[j] + steps[j]
            if p >= 1.0:
                p -= 1.0
            phases[j] = p
            x += 2.0 * p - 1.0 - polyblep(p, steps[j])
        v3 = 0.35 * x - ic2
        v1 = a1 * ic1 + a2 * v3
        v2 = ic2 + a2 * ic1 + a3 * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        sub += f / SR
        env = min(1.0, t / 0.004) * (0.65 + 0.35 * math.exp(-t / 0.1))
        if i > length - release:
            env *= (length - i) / release
        out[i] = (v2 + 0.5 * math.sin(TAU * sub)) * env
    return out


@cached
def hat(open_hat, variant):
    """Hats with the sizzle taken off: noise high-passed at 6 kHz, then low-passed at 9 kHz."""
    length = int((0.16 if open_hat else 0.045) * SR)
    decay = 0.04 if open_hat else 0.011
    soft = lowpass(highpass(noise(length), 6000.0, 2), 9000.0)
    out = [0.0] * length
    for i in range(length):
        t = i / SR
        env = math.exp(-t / decay) * min(1.0, t / 0.0005)
        if i > length - 240:
            env *= (length - i) / 240
        out[i] = soft[i] * env
    return out


@cached
def clap():
    """A dull clap: three quick noise bursts and a short body, band-passed low and low-passed."""
    length = int(0.3 * SR)
    raw = noise(length)
    out = [0.0] * length
    for i in range(length):
        t = i / SR
        env = sum(math.exp(-(t - at) / 0.0035) for at in (0.0, 0.011, 0.022) if t >= at)
        if t >= 0.026:
            env += 0.6 * math.exp(-(t - 0.026) / 0.11)
        env *= min(1.0, t / 0.001)
        if i > length - 480:
            env *= (length - i) / 480
        out[i] = raw[i] * env
    shaped = lowpass(highpass(bandpass(out, 1150.0, 0.9), 500.0), 3800.0)
    peak = max(abs(v) for v in shaped)
    return [v / peak for v in shaped]


@cached
def tom(midi):
    """A low tom: a sine dropping onto its note with a long decay, a short noise skin on top."""
    length = int(0.7 * SR)
    skin = lowpass(highpass(noise(length), 300.0), 2500.0)
    f0 = hz(midi)
    out = [0.0] * length
    phase = 0.0
    for i in range(length):
        t = i / SR
        phase += f0 * (1.0 + 0.5 * math.exp(-t / 0.05)) / SR
        body = math.tanh(1.2 * math.sin(TAU * phase)) / math.tanh(1.2) * math.exp(-t / 0.22)
        env = min(1.0, t / 0.002) * min(1.0, (length - i) / 480)
        out[i] = (body + 0.3 * skin[i] * math.exp(-t / 0.02)) * env
    return lowpass(out, 1800.0)


@cached
def impact(root_hz):
    """A cinematic sub hit: a sine falling an octave onto the root with a long decay, over a dull thump."""
    length = int(2.6 * SR)
    thump = lowpass(noise(length), 220.0, 2)
    out = [0.0] * length
    phase = 0.0
    for i in range(length):
        t = i / SR
        phase += root_hz * (1.0 + math.exp(-t / 0.12)) / SR
        env = min(1.0, t / 0.004) * math.exp(-t / 0.9) * min(1.0, (length - i) / (0.3 * SR))
        out[i] = (math.sin(TAU * phase) + 6.0 * thump[i] * math.exp(-t / 0.08)) * env
    soft = lowpass(out, 400.0)
    peak = max(abs(v) for v in soft)
    return [v / peak for v in soft]


@cached
def pluck(midi, brightness, decay):
    """Arp pluck: two detuned saws through a low-pass whose cutoff falls fast."""
    length = int(max(0.2, 3.2 * decay) * SR)
    f = hz(midi)
    out = [0.0] * length
    phases = [0.0, 0.37]
    steps = [f * cents(-7) / SR, f * cents(7) / SR]
    ic1 = ic2 = 0.0
    a1 = a2 = a3 = 0.0
    for i in range(length):
        t = i / SR
        if i % 16 == 0:
            a1, a2, a3 = svf_coefficients(500.0 + brightness * 5200.0 * math.exp(-t / 0.035), 1.0 / 1.4)
        x = 0.0
        for j in range(2):
            p = phases[j] + steps[j]
            if p >= 1.0:
                p -= 1.0
            phases[j] = p
            x += 2.0 * p - 1.0 - polyblep(p, steps[j])
        x *= 0.5
        v3 = x - ic2
        v1 = a1 * ic1 + a2 * v3
        v2 = ic2 + a2 * ic1 + a3 * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        env = min(1.0, t / 0.002) * math.exp(-t / decay)
        if i > length - 480:
            env *= (length - i) / 480
        out[i] = v2 * env
    return out


@cached
def pad(notes, hold, voices, attack_s, open_hz):
    """A chord held for `hold` samples on detuned saws (`voices` in cents per note), low-passed with a
    filter that opens over the hold, swelling in over attack_s and ringing out after."""
    release = int(0.7 * SR)
    length = hold + release
    mix = [0.0] * length
    seed = random.Random(SEED + 101 * sum(notes) + hold)
    for midi in notes:
        for detune in voices:
            step = hz(midi) * cents(detune) / SR
            p = seed.random()
            for i in range(length):
                p += step
                if p >= 1.0:
                    p -= 1.0
                mix[i] += 2.0 * p - 1.0
    y1 = y2 = 0.0
    out = [0.0] * length
    a = 0.0
    attack = int(attack_s * SR)
    scale = 1.0 / (3.0 * math.sqrt(len(notes) * len(voices)))
    for i in range(length):
        if i % 64 == 0:
            a = onepole(open_hz[0] + (open_hz[1] - open_hz[0]) * min(1.0, i / hold))
        y1 += a * (mix[i] - y1)
        y2 += a * (y1 - y2)
        env = 0.5 - 0.5 * math.cos(math.pi * min(1.0, i / attack))
        if i >= hold:
            env *= 0.5 + 0.5 * math.cos(math.pi * (i - hold) / release)
        out[i] = y2 * env * scale
    return out


def drone(parts, loudest_bar, depth=0.45):
    """Sines tuned to whole cycles per loop, so their phase runs on across the seam; one slow swell per
    loop, loudest at `loudest_bar`."""
    out = [0.0] * N
    for midi, level in parts:
        cycles = round(hz(midi) * N / SR)
        w = TAU * cycles / N
        for i in range(N):
            out[i] += level * math.sin(w * i)
    for i in range(N):
        out[i] *= 1.0 - depth + depth * math.cos(TAU * (i - loudest_bar * BAR) / N)
    return out


def noise_sweep(length, start_hz, end_hz, rising):
    raw = noise(length)
    out = [0.0] * length
    ic1 = ic2 = 0.0
    a1 = a2 = a3 = 0.0
    for i in range(length):
        progress = i / length
        if i % 32 == 0:
            a1, a2, a3 = svf_coefficients(start_hz * (end_hz / start_hz) ** progress, 1.0 / 2.5)
        v3 = raw[i] - ic2
        v1 = a1 * ic1 + a2 * v3
        v2 = ic2 + a2 * ic1 + a3 * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        env = progress ** 1.6 if rising else (1.0 - progress) ** 1.4
        env *= min(1.0, i / 480) * min(1.0, (length - i) / 480)
        out[i] = v1 * env
    return out


def synth_line(events, voices=(-6.0, 0.0, 6.0), sub=0.4, cutoff=1500.0, wobble=0.3, attack_s=0.015,
               release_s=0.08, vibrato_cents=10.0):
    """A legato lead: detuned saws and a triangle an octave below through a low-pass that breathes
    slowly (two bars a cycle), soft attack and release, short glides, a late and gentle vibrato.
    events: (start, length in samples, MIDI note, glide seconds, bend semitones, velocity), relative to
    the returned buffer; a bend slides the last two thirds of a note by that many semitones."""
    length = max(on + size for on, size, *_ in events) + int(0.5 * SR)
    target = [0.0] * length      # log2 frequency
    glide = [0.0] * length       # one-pole coefficient toward target
    gate = [0.0] * length        # the note's velocity while it is held
    vibrato_from = [None] * length
    for on, size, midi, slide, bend, velocity in events:
        off = on + size - int(0.012 * SR)
        coefficient = onepole(1.0 / (TAU * max(slide, 0.004)))
        bend_from = on + size // 3
        for i in range(on, min(off, length)):
            target[i] = math.log2(hz(midi))
            glide[i] = coefficient
            if bend and i >= bend_from:
                target[i] += bend / 12.0 * (i - bend_from) / (off - bend_from)
                glide[i] = onepole(30.0)
            gate[i] = velocity
            vibrato_from[i] = on + int(0.2 * SR) if size >= 6 * STEP else None
    freq_log = math.log2(hz(events[0][2]))
    gain = 0.0
    phases = [0.11 + 0.31 * j for j in range(len(voices))]
    ratios = [cents(v) for v in voices]
    sub_phase = 0.0
    out = [0.0] * length
    ic1 = ic2 = 0.0
    lp = 0.0
    a1 = a2 = a3 = 0.0
    attack = onepole(1.0 / (TAU * attack_s))
    release = onepole(1.0 / (TAU * release_s))
    lp_a = onepole(5000.0)
    for i in range(length):
        if gate[i]:
            freq_log += glide[i] * (target[i] - freq_log)
        gain += (attack if gate[i] > gain else release) * (gate[i] - gain)
        if gain < 1e-5 and not gate[i]:
            continue
        f = 2.0 ** freq_log
        if vibrato_from[i] is not None and i > vibrato_from[i]:
            depth = min(1.0, (i - vibrato_from[i]) / (0.3 * SR)) * vibrato_cents
            f *= cents(depth * math.sin(TAU * 5.0 * (i - vibrato_from[i]) / SR))
        x = 0.0
        for j, ratio in enumerate(ratios):
            dt = f * ratio / SR
            p = phases[j] + dt
            if p >= 1.0:
                p -= 1.0
            phases[j] = p
            x += 2.0 * p - 1.0 - polyblep(p, dt)
        sub_phase = (sub_phase + 0.5 * f / SR) % 1.0
        x = x / len(ratios) + sub * (4.0 * abs(sub_phase - 0.5) - 1.0)
        if i % 32 == 0:
            a1, a2, a3 = svf_coefficients(cutoff * 2.0 ** (wobble * math.sin(TAU * i / (2 * BAR))), 1.0 / 0.8)
        v3 = x - ic2
        v1 = a1 * ic1 + a2 * v3
        v2 = ic2 + a2 * ic1 + a3 * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        lp += lp_a * (v2 - lp)
        out[i] = lp * gain
    return out


def phrase_events(phrases, first_bar, bars_per_phrase, vary, transpose=0, glide_from=0.05, accent=1.0):
    """Lead events from per-phrase lists of (16th step, length in 16ths, MIDI note, glide seconds[, bend]),
    relative to first_bar; glides shorter than glide_from become plain note changes."""
    events = []
    for index, phrase in enumerate(phrases):
        base = (first_bar + index * bars_per_phrase) * BAR
        for step, steps, midi, slide, *bend in phrase:
            velocity = accent * (0.9 + 0.1 * vary.random())
            events.append((base + step * STEP, steps * STEP, midi + transpose,
                           slide if slide >= glide_from else 0.0, bend[0] if bend else 0.0, velocity))
    return events


# ---- effects -------------------------------------------------------------------------------------

def delay(x, samples, feedback, damping_hz):
    def run(signal):
        line = [0.0] * len(signal)
        a = onepole(damping_hz)
        state = 0.0
        for i in range(len(signal)):
            echo = line[i - samples] if i >= samples else 0.0
            state += a * (echo - state)
            line[i] = signal[i] + feedback * state
        return [line[i] - signal[i] for i in range(len(signal))]
    return circular(run, x)


def reverb(x, size=1.6, decay=0.8):
    """A Schroeder hall: four damped combs in parallel, two all-passes in series."""
    combs = ((1557, 0.0), (1617, -0.01), (1491, 0.01), (1422, 0.0))
    scale = 48000 / 44100

    def run(signal):
        total = [0.0] * len(signal)
        for length, offset in combs:
            length = int(length * scale * size)
            feedback = decay + offset
            line = [0.0] * length
            at = 0
            damp = 0.0
            for i, v in enumerate(signal):
                out = line[at]
                damp += 0.45 * (out - damp)
                line[at] = v + feedback * damp
                at += 1
                if at == length:
                    at = 0
                total[i] += out
        for length in (556, 441):
            length = int(length * scale)
            line = [0.0] * length
            at = 0
            for i, v in enumerate(total):
                held = line[at]
                line[at] = v + 0.5 * held
                total[i] = held - v
                at += 1
                if at == length:
                    at = 0
        return total
    return circular(run, x)


def duck_curve(kicks):
    """Side-chain gain: a shallow dip at each kick, periodic over the loop."""
    out = [1.0] * N
    depth = dict(kicks)
    triggers = sorted(depth)
    count = len(triggers)
    for index, at in enumerate(triggers):
        nxt = triggers[(index + 1) % count] + (N if index + 1 == count else 0)
        for i in range(at, nxt):
            t = (i - at) / SR
            out[i % N] = 1.0 - depth[at] * math.exp(-t / 0.085) * min(1.0, t / 0.003 + 0.6)
    return out


def limiter(x, ceiling, lookahead=96, release_s=0.08):
    """Look-ahead peak limiter, loop-steady: the gain never lets a sample past the ceiling."""
    def run(signal):
        size = len(signal)
        need = [min(1.0, ceiling / abs(v)) if v else 1.0 for v in signal]
        # Minimum over the next `lookahead` samples (monotonic deque).
        window = deque()
        low = [1.0] * size
        for i in range(size + lookahead):
            if i < size:
                while window and need[window[-1]] >= need[i]:
                    window.pop()
                window.append(i)
            j = i - lookahead
            if j >= 0:
                while window and window[0] < j:
                    window.popleft()
                low[j] = need[window[0]]
        a = onepole(1.0 / (TAU * release_s))
        gain = 1.0
        out = [0.0] * size
        for i in range(size):
            target = low[i]
            gain = target if target < gain else gain + a * (target - gain)
            out[i] = signal[i] * gain
        return out
    return circular(run, x)


def mixdown(mix, sections, echo_steps=3, echo_gain=0.22, wet_gain=0.11, room=1.6, decay=0.8):
    """Sums the buses (reverb and delay returns high-passed, the high bus gently side-chained to the
    kicks), sets the loudest section to TARGET_DB RMS, rounds the rare peak with a soft tanh and holds
    every sample at or below CEILING_DB."""
    print("mixing", file=sys.stderr)
    duck = duck_curve(mix.kicks) if mix.kicks else [1.0] * N
    high = circular(lambda s: highpass(s, 150.0, 2), mix.high.folded())
    wet = reverb(circular(lambda s: highpass(s, 250.0), mix.sends.folded()), room, decay)
    echo = delay(mix.echoes.folded(), echo_steps * STEP, 0.38, 3500.0)
    echo = circular(lambda s: highpass(s, 300.0), echo)
    low = mix.low.folded()
    out = [low[i] + duck[i] * (high[i] + echo_gain * echo[i] + wet_gain * wet[i]) for i in range(N)]
    loudest = max(rms(out[bars[0] * BAR:(bars[-1] + 1) * BAR]) for _, bars in sections)
    level = 10 ** (TARGET_DB / 20) / loudest
    out = [math.tanh(level * v) for v in out]
    return limiter(out, 10 ** (CEILING_DB / 20))


def humanize(vary, seconds=0.002):
    """A small late push in samples, for parts that should not sit exactly on the grid."""
    return int(vary.random() * seconds * SR)


# ---- track 1: Radar Sweep ------------------------------------------------------------------------

RS_A = range(0, 8)
RS_B = range(8, 16)
# Two bars per chord: (pad voicing, bass root) as MIDI notes.
RS_CHORDS = [
    ((53, 56, 60), 29),  # F minor   (bass F1, 43.7 Hz)
    ((53, 56, 61), 37),  # Db major  (bass Db2, 69.3 Hz)
    ((53, 58, 61), 34),  # Bb minor  (bass Bb1, 58.3 Hz)
    ((52, 55, 60), 36),  # C major   (bass C2, 65.4 Hz): its E leads back to F
]
# Arpeggio tones per chord (index into the 16-step pattern below).
RS_ARP_TONES = [(65, 68, 72, 77), (65, 68, 73, 77), (65, 70, 73, 77), (64, 67, 72, 76)]
RS_ARP_PATTERN = (0, 2, 1, 3, 2, 0, 3, 1, 0, 2, 1, 3, 2, 3, 1, 2)
# The lead (B section): per chord, 2 bars of (16th step, length in 16ths, MIDI note, glide seconds
# [, bend semitones]). The last note sinks a fifth: the slide back into the A section.
RS_LEAD = [
    [(0, 3, 77, 0.0), (3, 3, 80, 0.03), (6, 2, 79, 0.02), (8, 4, 77, 0.03), (12, 2, 72, 0.0),
     (14, 2, 75, 0.02), (16, 6, 77, 0.08), (22, 2, 79, 0.02), (24, 4, 80, 0.03), (28, 4, 79, 0.05)],
    [(0, 3, 80, 0.04), (3, 3, 77, 0.03), (6, 2, 75, 0.02), (8, 4, 73, 0.03), (12, 4, 77, 0.0),
     (16, 6, 80, 0.09), (22, 2, 82, 0.02), (24, 8, 80, 0.06)],
    [(0, 3, 77, 0.0), (3, 3, 82, 0.04), (6, 2, 80, 0.02), (8, 4, 77, 0.03), (12, 2, 73, 0.0),
     (14, 2, 75, 0.02), (16, 8, 77, 0.07), (24, 4, 73, 0.03), (28, 4, 75, 0.03)],
    [(0, 4, 76, 0.03), (4, 2, 77, 0.02), (6, 2, 79, 0.02), (8, 8, 84, 0.12), (16, 4, 82, 0.04),
     (20, 4, 79, 0.03), (24, 6, 76, 0.04, -7.0)],
]


def radar_sweep():
    mix = Mix()
    vary = random.Random(SEED + 11)

    def chord_of(bar):
        return RS_CHORDS[(bar % 8) // 2]

    # Kick on beats 1 and 3 in both sections, a pickup into B; the off-beat bass in B.
    for bar in range(BARS):
        root = hz(chord_of(bar)[1])
        for beat in range(4):
            at = bar * BAR + beat * BEAT
            if bar in RS_B:
                if beat in (0, 2) and not (bar == 15 and beat == 2):
                    mix.low.add(at, kick(root), 0.66)
                    mix.kicks.append((at, 0.14))
                if not (bar == 15 and beat >= 2):
                    mix.low.add(at + BEAT // 2, offbeat_bass(root, BEAT // 2 - int(0.004 * SR)), 0.4)
            elif beat in (0, 2) or (bar == 7 and beat == 3):
                level = 0.6 if bar < 6 else 0.64
                mix.low.add(at, kick(root), level * (0.65 if beat == 3 else 1.0))
                mix.kicks.append((at, 0.08))

    # Hats and claps.
    for bar in range(BARS):
        for step in range(16):
            at = bar * BAR + step * STEP
            if bar in RS_A:
                if step % 4 == 2:
                    mix.high.add(at + humanize(vary), hat(False, step % 3),
                                 (0.22 + 0.02 * bar) * (0.85 + 0.15 * vary.random()))
                if bar >= 4 and step in (4, 12):
                    mix.high.add(at, clap(), 0.22)
                    mix.sends.add(at, clap(), 0.1)
            else:
                if bar == 15 and step >= 8:
                    continue
                if step % 2 == 0:
                    accent = 0.24 if step % 4 == 2 else 0.12
                    mix.high.add(at + humanize(vary), hat(False, step % 3), accent * (0.85 + 0.15 * vary.random()))
                if step % 4 == 2:
                    mix.high.add(at, hat(True, 0), 0.08)
                if step in (4, 12):
                    mix.high.add(at, clap(), 0.26)
                    mix.sends.add(at, clap(), 0.16)
    # Bar 8 build: soft claps on 8ths, then 16ths, rising; a dull noise riser underneath.
    build = 7 * BAR
    for step in range(16):
        if step < 8 and step % 2:
            continue
        level = 0.06 + 0.14 * step / 15
        mix.high.add(build + step * STEP, clap(), level)
        mix.sends.add(build + step * STEP, clap(), level * 0.5)
    riser = noise_sweep(BAR, 300.0, 3200.0, True)
    mix.high.add(build, riser, 0.14)
    mix.sends.add(build, riser, 0.08)
    # Bar 16: a falling sweep over the dropped kick, into bar 1.
    fall = noise_sweep(BAR, 3000.0, 250.0, False)
    mix.high.add(15 * BAR, fall, 0.14)
    mix.sends.add(15 * BAR, fall, 0.12)

    # Pad (both sections, a little softer under B) and the drone.
    for bar in range(0, BARS, 2):
        notes = chord_of(bar)[0]
        level = 0.75 if bar in RS_A else 0.5
        part = pad(notes, 2 * BAR, (-9.0, 0.0, 9.0), 0.35, (700.0, 2200.0) if bar in RS_A else (600.0, 1500.0))
        mix.high.add(bar * BAR, part, level)
        mix.sends.add(bar * BAR, part, level * 0.6)
    drone_part = drone(((41, 1.0), (48, 0.5), (65, 0.12)), 2)
    mix.low.add(0, drone_part, 0.11)

    # Arpeggio: opening up through A, tucked under the lead in B.
    for bar in range(BARS):
        tones = RS_ARP_TONES[(bar % 8) // 2]
        for step in range(16):
            if bar in RS_A:
                brightness = round(0.45 + 0.07 * bar, 2)
                level = 0.24 + 0.015 * bar
            else:
                brightness = 0.5
                level = 0.12
            level *= (1.0 if step % 4 == 0 else 0.8) * (0.9 + 0.1 * vary.random())
            note = pluck(tones[RS_ARP_PATTERN[step]], brightness, 0.085)
            at = bar * BAR + step * STEP + humanize(vary, 0.0015)
            mix.high.add(at, note, level)
            mix.echoes.add(at, note, level * 0.5)
            mix.sends.add(at, note, level * 0.25)

    # The lead motif on a warm voice; only the long, expressive glides are kept.
    lead = synth_line(phrase_events(RS_LEAD, 0, 2, vary), cutoff=1300.0, release_s=0.06)
    start = RS_B[0] * BAR
    mix.high.add(start, lead, 0.42)
    mix.echoes.add(start, lead, 0.12)
    mix.sends.add(start, lead, 0.14)
    return mixdown(mix, TRACKS[0]["sections"])


# ---- track 2: Glass Meridian ---------------------------------------------------------------------

GM_CHORDS = {  # (pad voicing, bass root, arp tones)
    "Dm": ((57, 62, 65, 69), 38, (62, 65, 69, 74)),
    "Bb": ((58, 62, 65, 70), 34, (62, 65, 70, 74)),
    "F": ((57, 60, 65, 69), 41, (65, 69, 72, 77)),
    "C": ((55, 60, 64, 67), 36, (64, 67, 72, 76)),
    "Gm": ((55, 58, 62, 67), 31, (62, 67, 70, 74)),
    "A": ((57, 61, 64, 69), 33, (61, 64, 69, 73)),
}
GM_PROGRESSION = ["Dm", "Dm", "Bb", "Bb"] + ["Dm", "Dm", "Bb", "Bb", "F", "F", "C", "C"] * 2 + ["Gm", "Gm", "A", "A"]
GM_INTRO, GM_BUILD, GM_PEAK, GM_TURN = range(0, 4), range(4, 12), range(12, 20), range(20, 24)
GM_ARP_PATTERN = (0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 3, 2, 1, 2)
# The theme, per chord: 2 bars of (16th step, length in 16ths, MIDI note, glide seconds).
GM_THEME = [
    [(0, 2, 69, 0.0), (2, 4, 74, 0.0), (6, 2, 76, 0.0), (8, 12, 77, 0.05), (20, 4, 76, 0.0),
     (24, 4, 74, 0.0), (28, 4, 72, 0.0)],
    [(0, 6, 74, 0.0), (6, 2, 72, 0.0), (8, 8, 70, 0.0), (16, 4, 74, 0.0), (20, 4, 77, 0.0),
     (24, 8, 81, 0.06)],
    [(0, 8, 81, 0.0), (8, 4, 79, 0.0), (12, 4, 77, 0.0), (16, 12, 76, 0.05), (28, 4, 77, 0.0)],
    [(0, 4, 79, 0.0), (4, 4, 76, 0.0), (8, 8, 74, 0.0), (16, 16, 74, 0.0)],
]
GM_TAIL = [
    [(0, 8, 74, 0.0), (8, 8, 70, 0.0), (16, 16, 74, 0.05)],
    [(0, 12, 73, 0.0), (12, 4, 76, 0.0), (16, 8, 73, 0.05, -2.0)],
]


def glass_meridian():
    mix = Mix()
    vary = random.Random(SEED + 22)

    def chord(bar):
        return GM_CHORDS[GM_PROGRESSION[bar]]

    # Pads: one per chord change, wider in the peak; the drone under everything.
    bar = 0
    while bar < BARS:
        hold = 1
        while bar + hold < BARS and GM_PROGRESSION[bar + hold] == GM_PROGRESSION[bar]:
            hold += 1
        notes = chord(bar)[0]
        if bar in GM_PEAK:
            part = pad(notes, hold * BAR, (-14.0, -7.0, -2.0, 3.0, 8.0, 13.0), 0.3, (900.0, 2600.0))
            level = 0.6
        else:
            part = pad(notes, hold * BAR, (-10.0, -3.0, 4.0, 11.0), 0.9 if bar == 0 else 0.45, (600.0, 1700.0))
            level = 0.75 if bar in GM_INTRO else 0.62
        mix.high.add(bar * BAR, part, level)
        mix.sends.add(bar * BAR, part, level * 0.7)
        bar += hold
    mix.low.add(0, drone(((38, 1.0), (45, 0.45), (62, 0.08)), 0), 0.1)

    # Arpeggio: 8ths in the intro and turnaround, 16ths in the build and peak, the filter opening.
    for bar in range(BARS):
        tones = chord(bar)[2]
        for step in range(16):
            if bar in GM_INTRO or bar in GM_TURN:
                if step % 2:
                    continue
                brightness = 0.25 + 0.05 * (bar % 4)
                level = 0.2
            elif bar in GM_BUILD:
                brightness = 0.35 + 0.025 * (bar - GM_BUILD[0])
                level = 0.15
            else:
                brightness = 0.5
                level = 0.12
            if bar == BARS - 1 and step >= 8:
                continue  # the breath before bar 1
            level *= (1.0 if step % 4 == 0 else 0.8) * (0.88 + 0.12 * vary.random())
            note = pluck(tones[GM_ARP_PATTERN[step]], round(brightness, 3), 0.11)
            at = bar * BAR + step * STEP + humanize(vary, 0.0015)
            mix.high.add(at, note, level)
            mix.echoes.add(at, note, level * 0.5)
            mix.sends.add(at, note, level * 0.3)

    # Bass: quarters in the build, octaves in 8ths through the peak, halves in the turnaround.
    for bar in range(BARS):
        root = chord(bar)[1]
        if bar in GM_INTRO:
            continue
        if bar in GM_BUILD:
            for beat in range(4):
                length = BEAT - int(0.03 * SR)
                mix.low.add(bar * BAR + beat * BEAT, bass_note(root, length, 0.4), 0.3 if bar < 8 else 0.36)
        elif bar in GM_PEAK:
            for eighth in range(8):
                midi = root + (12 if eighth % 2 else 0)
                level = 0.4 * (1.0 if eighth % 2 == 0 else 0.8) * (0.92 + 0.08 * vary.random())
                mix.low.add(bar * BAR + eighth * BEAT // 2, bass_note(midi, BEAT // 2 - int(0.02 * SR), 0.55), level)
        else:
            for half in range(2):
                if bar == BARS - 1 and half:
                    continue
                mix.low.add(bar * BAR + half * 2 * BEAT, bass_note(root, 2 * BEAT - int(0.04 * SR), 0.3), 0.34)

    # Drums: a sub hit opening build and peak, kick and toms growing, half-time clap on 3 in the peak.
    for bar in (GM_BUILD[0], GM_PEAK[0], GM_PEAK[4]):
        level = 0.5 if bar == GM_PEAK[0] else 0.36
        mix.low.add(bar * BAR, impact(hz(chord(bar)[1])), level)
        mix.sends.add(bar * BAR, impact(hz(chord(bar)[1])), 0.1)
    for bar in range(BARS):
        root = hz(chord(bar)[1])
        at = bar * BAR
        if bar in GM_BUILD:
            beats = (0,) if bar < 8 else (0, 2)
            for beat in beats:
                mix.low.add(at + beat * BEAT, kick(root), 0.5)
                mix.kicks.append((at + beat * BEAT, 0.08))
            mix.low.add(at + 14 * STEP, tom(45), 0.3)
            if bar >= 8:
                for step in range(2, 16, 4):
                    mix.high.add(at + step * STEP + humanize(vary), hat(False, step % 3), 0.14)
        elif bar in GM_PEAK:
            for step in (0, 8):
                mix.low.add(at + step * STEP, kick(root), 0.6)
                mix.kicks.append((at + step * STEP, 0.12))
            for step, midi, level in ((6, 45, 0.32), (11, 43, 0.28), (14, 40, 0.34)):
                mix.low.add(at + step * STEP + humanize(vary), tom(midi), level * (0.9 + 0.1 * vary.random()))
                mix.sends.add(at + step * STEP, tom(midi), 0.08)
            mix.high.add(at + 8 * STEP, clap(), 0.34)
            mix.sends.add(at + 8 * STEP, clap(), 0.22)
            for step in range(0, 16, 2):
                level = 0.3 if step % 4 == 2 else 0.16
                mix.high.add(at + step * STEP + humanize(vary), hat(False, step % 3), level * (0.85 + 0.15 * vary.random()))
        elif bar in GM_TURN and bar < 22:
            mix.low.add(at, kick(root), 0.45)
            mix.kicks.append((at, 0.06))
            mix.low.add(at + 10 * STEP, tom(40), 0.22)
    # Tom fills and a riser into the peak and into the turnaround.
    for bar in (GM_BUILD[-1], GM_PEAK[-1]):
        for n, step in enumerate((8, 10, 12, 13, 14, 15)):
            midi = (52, 50, 47, 45, 43, 40)[n]
            mix.low.add(bar * BAR + step * STEP, tom(midi), 0.18 + 0.03 * n)
            mix.sends.add(bar * BAR + step * STEP, tom(midi), 0.06)
    riser = noise_sweep(2 * BAR, 250.0, 2800.0, True)
    mix.high.add((GM_BUILD[-1] - 1) * BAR, riser, 0.12)
    mix.sends.add((GM_BUILD[-1] - 1) * BAR, riser, 0.1)
    fall = noise_sweep(2 * BAR, 2600.0, 200.0, False)
    mix.high.add((BARS - 2) * BAR, fall, 0.1)
    mix.sends.add((BARS - 2) * BAR, fall, 0.12)

    # The theme: soft and single in the build, doubled an octave below in the peak, then the tail.
    soft = synth_line(phrase_events(GM_THEME, 0, 2, vary), cutoff=1100.0, attack_s=0.03, release_s=0.12)
    mix.high.add(GM_BUILD[0] * BAR, soft, 0.36)
    mix.echoes.add(GM_BUILD[0] * BAR, soft, 0.14)
    mix.sends.add(GM_BUILD[0] * BAR, soft, 0.16)
    events = phrase_events(GM_THEME, 0, 2, vary) + phrase_events(GM_TAIL, 8, 2, vary, accent=0.85)
    full = synth_line(events, voices=(-9.0, -3.0, 3.0, 9.0), cutoff=1800.0, attack_s=0.02, release_s=0.12)
    low_octave = synth_line([(on, size, midi - 12, slide, bend, velocity * 0.9)
                             for on, size, midi, slide, bend, velocity in events],
                            voices=(-7.0, 7.0), sub=0.2, cutoff=900.0, attack_s=0.03, release_s=0.15)
    for part, level in ((full, 0.4), (low_octave, 0.26)):
        mix.high.add(GM_PEAK[0] * BAR, part, level)
        mix.echoes.add(GM_PEAK[0] * BAR, part, level * 0.3)
        mix.sends.add(GM_PEAK[0] * BAR, part, level * 0.4)
    return mixdown(mix, TRACKS[1]["sections"], echo_gain=0.24, wet_gain=0.14, room=2.0, decay=0.84)


# ---- track 3: Cold Relay -------------------------------------------------------------------------

CR_CHORDS = {  # (pad voicing, bass root, arp tones)
    "Cm": ((55, 60, 63, 67), 36, (67, 72, 75, 79)),
    "Ab": ((56, 60, 63, 68), 32, (68, 72, 75, 80)),
    "Eb": ((55, 58, 63, 67), 39, (67, 70, 75, 79)),
    "Bb": ((53, 58, 62, 65), 34, (65, 70, 74, 77)),
    "Fm": ((56, 60, 65, 68), 29, (65, 68, 72, 77)),
    "G": ((55, 59, 62, 67), 31, (67, 71, 74, 79)),
}
CR_PROGRESSION = ["Cm", "Cm", "Ab", "Ab", "Eb", "Eb", "Bb", "Bb", "Cm", "Ab", "Eb", "Bb", "Cm", "Ab", "Fm", "G"]
CR_INTRO, CR_BUILD, CR_PEAK, CR_TURN = range(0, 4), range(4, 8), range(8, 14), range(14, 16)
CR_ARP_PATTERN = (0, 1, 2, 1, 3, 1, 2, 1, 0, 2, 1, 3, 2, 1, 3, 2)
# The theme, one bar per chord from bar 9: (16th step, length in 16ths, MIDI note, glide seconds).
CR_THEME = [
    [(0, 4, 72, 0.0), (4, 4, 75, 0.0), (8, 6, 79, 0.05), (14, 2, 77, 0.0)],
    [(0, 8, 75, 0.0), (8, 4, 72, 0.0), (12, 4, 75, 0.0)],
    [(0, 6, 70, 0.0), (6, 2, 72, 0.0), (8, 8, 75, 0.05)],
    [(0, 4, 74, 0.0), (4, 4, 77, 0.0), (8, 8, 74, 0.0)],
    [(0, 4, 79, 0.0), (4, 4, 80, 0.0), (8, 6, 79, 0.05), (14, 2, 75, 0.0)],
    [(0, 8, 77, 0.06), (8, 8, 72, 0.0)],
    [(0, 8, 72, 0.0), (8, 8, 68, 0.0)],
    [(0, 10, 71, 0.06)],
]
# The intro's echoing pluck: (16th step, MIDI note) per bar.
CR_BELL = [
    [(0, 67), (6, 72), (10, 75)],
    [(0, 74), (6, 75), (12, 72)],
    [(0, 68), (6, 72), (10, 75)],
    [(0, 79), (6, 77), (12, 75)],
]


def cold_relay():
    mix = Mix()
    vary = random.Random(SEED + 33)

    def chord(bar):
        return CR_CHORDS[CR_PROGRESSION[bar]]

    # Pads: two-bar chords up to the peak (the first swelling in slowly), a chord a bar after.
    bar = 0
    while bar < BARS:
        hold = 2 if bar < CR_PEAK[0] else 1
        notes = chord(bar)[0]
        if bar in CR_PEAK:
            part = pad(notes, hold * BAR, (-14.0, -7.0, -2.0, 3.0, 8.0, 13.0), 0.25, (900.0, 2500.0))
            level = 0.6
        else:
            part = pad(notes, hold * BAR, (-10.0, -3.0, 4.0, 11.0), 1.4 if bar == 0 else 0.5, (550.0, 1600.0))
            level = 0.8 if bar in CR_INTRO else 0.66
        mix.high.add(bar * BAR, part, level)
        mix.sends.add(bar * BAR, part, level * 0.75)
        bar += hold
    mix.low.add(0, drone(((36, 1.0), (43, 0.45), (60, 0.08)), 0), 0.11)

    # The intro's echoing pluck, then the arpeggio: 8ths in the build, 16ths in the peak.
    for bar in CR_INTRO:
        for step, midi in CR_BELL[bar]:
            note = pluck(midi, 0.3, 0.35)
            at = bar * BAR + step * STEP + humanize(vary)
            level = 0.26 * (0.9 + 0.1 * vary.random())
            mix.high.add(at, note, level)
            mix.echoes.add(at, note, level * 0.9)
            mix.sends.add(at, note, level * 0.4)
    for bar in range(CR_BUILD[0], BARS):
        tones = chord(bar)[2]
        for step in range(16):
            if bar in CR_PEAK:
                brightness, level = 0.45, 0.11
            else:
                if step % 2 or (bar == BARS - 1 and step >= 8):
                    continue
                brightness, level = (0.3 + 0.04 * (bar - CR_BUILD[0]), 0.17) if bar in CR_BUILD else (0.3, 0.15)
            level *= (1.0 if step % 4 == 0 else 0.8) * (0.88 + 0.12 * vary.random())
            note = pluck(tones[CR_ARP_PATTERN[step]], round(brightness, 3), 0.13)
            at = bar * BAR + step * STEP + humanize(vary, 0.0015)
            mix.high.add(at, note, level)
            mix.echoes.add(at, note, level * 0.5)
            mix.sends.add(at, note, level * 0.3)

    # Bass: quarters in the build, octaves in 8ths through the peak, long notes in the turnaround.
    for bar in range(CR_BUILD[0], BARS):
        root = chord(bar)[1]
        if bar in CR_BUILD:
            for beat in range(4):
                mix.low.add(bar * BAR + beat * BEAT, bass_note(root, BEAT - int(0.03 * SR), 0.35), 0.34)
        elif bar in CR_PEAK:
            for eighth in range(8):
                midi = root + (12 if eighth % 2 else 0)
                level = 0.4 * (1.0 if eighth % 2 == 0 else 0.8) * (0.92 + 0.08 * vary.random())
                mix.low.add(bar * BAR + eighth * BEAT // 2, bass_note(midi, BEAT // 2 - int(0.02 * SR), 0.5), level)
        elif bar == CR_TURN[0]:
            mix.low.add(bar * BAR, bass_note(root, 4 * BEAT - int(0.05 * SR), 0.25), 0.36)
        else:
            mix.low.add(bar * BAR, bass_note(root, 2 * BEAT, 0.25), 0.32)

    # Drums: sub hits opening build and peak, a tom pulse, then kick, toms and a clap on 3.
    for bar, level in ((CR_BUILD[0], 0.36), (CR_PEAK[0], 0.5), (CR_PEAK[4], 0.36)):
        mix.low.add(bar * BAR, impact(hz(chord(bar)[1])), level)
        mix.sends.add(bar * BAR, impact(hz(chord(bar)[1])), 0.1)
    for bar in range(CR_BUILD[0], BARS):
        root = hz(chord(bar)[1])
        at = bar * BAR
        if bar in CR_BUILD:
            for step, midi, level in ((0, 40, 0.32), (6, 40, 0.22), (10, 43, 0.26)):
                mix.low.add(at + step * STEP + humanize(vary), tom(midi), level * (0.9 + 0.1 * vary.random()))
                mix.sends.add(at + step * STEP, tom(midi), 0.07)
        elif bar in CR_PEAK:
            for step in (0, 10):
                mix.low.add(at + step * STEP, kick(root), 0.6 if step == 0 else 0.45)
                mix.kicks.append((at + step * STEP, 0.12))
            for step, midi, level in ((6, 43, 0.3), (12, 40, 0.3), (14, 38, 0.26)):
                mix.low.add(at + step * STEP + humanize(vary), tom(midi), level * (0.9 + 0.1 * vary.random()))
                mix.sends.add(at + step * STEP, tom(midi), 0.08)
            mix.high.add(at + 8 * STEP, clap(), 0.36)
            mix.sends.add(at + 8 * STEP, clap(), 0.24)
            for step in range(2, 16, 4):
                mix.high.add(at + step * STEP + humanize(vary), hat(False, step % 3), 0.26 * (0.85 + 0.15 * vary.random()))
        elif bar == CR_TURN[0]:
            mix.low.add(at, kick(root), 0.45)
            mix.kicks.append((at, 0.06))
            mix.low.add(at, tom(38), 0.24)
    for n, step in enumerate((8, 10, 12, 13, 14, 15)):
        midi = (50, 47, 45, 43, 40, 38)[n]
        mix.low.add(CR_BUILD[-1] * BAR + step * STEP, tom(midi), 0.18 + 0.03 * n)
        mix.sends.add(CR_BUILD[-1] * BAR + step * STEP, tom(midi), 0.06)
    riser = noise_sweep(2 * BAR, 250.0, 2800.0, True)
    mix.high.add((CR_BUILD[-1] - 1) * BAR, riser, 0.12)
    mix.sends.add((CR_BUILD[-1] - 1) * BAR, riser, 0.1)
    fall = noise_sweep(BAR, 2400.0, 200.0, False)
    mix.high.add((BARS - 1) * BAR, fall, 0.1)
    mix.sends.add((BARS - 1) * BAR, fall, 0.12)

    # The theme from the peak to the end, doubled an octave below.
    events = phrase_events(CR_THEME, 0, 1, vary)
    events = [(on, size, midi, slide, bend, velocity * (0.85 if on >= 6 * BAR else 1.0))
              for on, size, midi, slide, bend, velocity in events]
    full = synth_line(events, voices=(-9.0, -3.0, 3.0, 9.0), cutoff=1700.0, attack_s=0.025, release_s=0.15)
    low_octave = synth_line([(on, size, midi - 12, slide, bend, velocity * 0.9)
                             for on, size, midi, slide, bend, velocity in events],
                            voices=(-7.0, 7.0), sub=0.2, cutoff=850.0, attack_s=0.03, release_s=0.18)
    for part, level in ((full, 0.4), (low_octave, 0.26)):
        mix.high.add(CR_PEAK[0] * BAR, part, level)
        mix.echoes.add(CR_PEAK[0] * BAR, part, level * 0.3)
        mix.sends.add(CR_PEAK[0] * BAR, part, level * 0.45)
    return mixdown(mix, TRACKS[2]["sections"], echo_gain=0.26, wet_gain=0.15, room=2.1, decay=0.85)


TRACKS = [
    {"number": 1, "title": "Radar Sweep", "slug": "radar-sweep", "key": "F minor", "bpm": 150, "bars": 16,
     "sections": [("A (bars 1-8)", RS_A), ("B (bars 9-16)", RS_B)], "render": radar_sweep},
    {"number": 2, "title": "Glass Meridian", "slug": "glass-meridian", "key": "D minor", "bpm": 120, "bars": 24,
     "sections": [("intro (bars 1-4)", GM_INTRO), ("build (bars 5-12)", GM_BUILD),
                  ("peak (bars 13-20)", GM_PEAK), ("turnaround (bars 21-24)", GM_TURN)],
     "render": glass_meridian},
    {"number": 3, "title": "Cold Relay", "slug": "cold-relay", "key": "C minor", "bpm": 100, "bars": 16,
     "sections": [("intro (bars 1-4)", CR_INTRO), ("build (bars 5-8)", CR_BUILD),
                  ("peak (bars 9-14)", CR_PEAK), ("turnaround (bars 15-16)", CR_TURN)],
     "render": cold_relay},
]


# ---- output and checks ---------------------------------------------------------------------------

def to_pcm(x, seed):
    dither = random.Random(seed ^ 0xD17)
    out = []
    for v in x:
        s = round(v * 32767.0 + dither.random() - dither.random())
        out.append(max(-32768, min(32767, s)))
    return out


def wav_bytes(pcm):
    data = struct.pack("<%dh" % len(pcm), *pcm)
    header = struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 36 + len(data), b"WAVE", b"fmt ", 16, 1, 1, SR,
                         SR * 2, 2, 16, b"data", len(data))
    return header + data


def fft(values):
    n = len(values)
    levels = n.bit_length() - 1
    a = [complex(values[int(format(i, "0%db" % levels)[::-1], 2)]) for i in range(n)]
    size = 2
    while size <= n:
        half = size // 2
        w_step = cmath.exp(-2j * math.pi / size)
        for start in range(0, n, size):
            w = 1 + 0j
            for k in range(half):
                u = a[start + k]
                t = w * a[start + k + half]
                a[start + k] = u + t
                a[start + k + half] = u - t
                w *= w_step
        size *= 2
    return a


def db(v):
    return 20 * math.log10(v) if v > 0 else -999.0


def rms(x):
    return math.sqrt(sum(v * v for v in x) / len(x)) if x else 0.0


def frame_features(x, at, size=2048):
    window = [0.5 - 0.5 * math.cos(TAU * i / size) for i in range(size)]
    frame = [x[at + i] * window[i] for i in range(size)]
    spectrum = fft(frame)
    power = [abs(c) ** 2 for c in spectrum[: size // 2]]
    total = sum(power) or 1e-30
    centroid = sum(i * SR / size * p for i, p in enumerate(power)) / total
    return rms(x[at:at + size]), centroid


def section_spectrum(part, size=4096):
    """Averaged power spectrum of a section: its RMS level above 4 kHz (dBFS) and spectral centroid."""
    window = [0.5 - 0.5 * math.cos(TAU * i / size) for i in range(size)]
    scale = 2.0 / (size * sum(w * w for w in window))  # one-sided bin power -> mean square
    power = [0.0] * (size // 2)
    frames = 0
    for at in range(0, len(part) - size, size):
        spectrum = fft([part[at + i] * window[i] for i in range(size)])
        for i in range(size // 2):
            power[i] += abs(spectrum[i]) ** 2
        frames += 1
    high = sum(p for i, p in enumerate(power) if i * SR / size >= 4000) * scale / frames
    centroid = sum(i * SR / size * p for i, p in enumerate(power)) / sum(power)
    return db(math.sqrt(high)), centroid


def report(x, pcm, sections):
    f = [v / 32768.0 for v in pcm]
    print(f"length: {len(pcm)} samples = {BARS} bars x {BAR} samples/bar "
          f"({len(pcm) == BARS * BAR}), {len(pcm) / SR:.3f} s, 48 kHz mono 16-bit")
    nan = sum(1 for v in x if v != v or math.isinf(v))
    full_scale = sum(1 for s in pcm if s in (32767, -32768))
    print(f"NaN/inf: {nan}; samples at full scale: {full_scale}")
    print(f"peak: {db(max(abs(v) for v in f)):.2f} dBFS; RMS: {db(rms(f)):.2f} dBFS; "
          f"DC offset: {sum(f) / len(f):+.6f}")
    section_rms = []
    for name, bars in sections:
        part = f[bars[0] * BAR:(bars[-1] + 1) * BAR]
        section_rms.append(db(rms(part)))
        high, centroid = section_spectrum(part)
        print(f"section {name}: peak {db(max(abs(v) for v in part)):.2f} dBFS, RMS {section_rms[-1]:.2f} dBFS, "
              f"above 4 kHz {high:.2f} dBFS, spectral centroid {centroid:.0f} Hz")
    steps = [section_rms[(i + 1) % len(section_rms)] - section_rms[i] for i in range(len(section_rms))]
    print("section RMS steps (each to the next, the last back to the first): "
          + ", ".join(f"{v:+.2f} dB" for v in steps) + f"; loudest - quietest {max(section_rms) - min(section_rms):.2f} dB")
    print("RMS per bar (dBFS): " + " ".join(f"{db(rms(f[b * BAR:(b + 1) * BAR])):.1f}" for b in range(BARS)))

    # Band energy from the averaged power spectrum.
    size = 4096
    window = [0.5 - 0.5 * math.cos(TAU * i / size) for i in range(size)]
    power = [0.0] * (size // 2)
    for at in range(0, N - size, size * 2):
        spectrum = fft([f[at + i] * window[i] for i in range(size)])
        for i in range(size // 2):
            power[i] += abs(spectrum[i]) ** 2
    bands = ((0, 40), (40, 120), (120, 500), (500, 2000), (2000, 8000), (8000, 24000))
    total = sum(power)
    shares = []
    for lo, hi in bands:
        energy = sum(p for i, p in enumerate(power) if lo <= i * SR / size < hi)
        shares.append(f"{lo}-{hi} Hz {100 * energy / total:.1f}% ({10 * math.log10(energy / total):.1f} dB)")
    print("spectrum: " + ", ".join(shares))

    # The seam: the step from the last sample to the first among every step of the loop.
    steps = sorted(abs(pcm[i + 1] - pcm[i]) for i in range(N - 1))
    seam = abs(pcm[0] - pcm[-1])
    rank = sum(1 for s in steps if s < seam) / len(steps)
    near = [abs(pcm[i + 1] - pcm[i]) for i in list(range(N - 1000, N - 1)) + list(range(0, 1000))]
    print(f"seam step |x[0]-x[N-1]|: {seam} LSB; all steps: median {steps[len(steps) // 2]}, "
          f"99th pct {steps[int(len(steps) * 0.99)]}, max {steps[-1]}; seam is at the {100 * rank:.1f}th "
          f"percentile; steps within 1000 samples of the seam: median {sorted(near)[len(near) // 2]}, "
          f"max {max(near)}")
    # Short-time RMS and centroid across the seam of the loop played twice, against the section
    # boundaries and the typical frame-to-frame change at a beat line.
    twice = f + f
    def deltas(center):
        before = frame_features(twice, center - 2048)
        after = frame_features(twice, center)
        return db(after[0]) - db(before[0]), after[1] - before[1], before, after
    seam_rms, seam_cent, before, after = deltas(N)
    print(f"seam, 2048-sample frames before/after: RMS {db(before[0]):.1f} -> {db(after[0]):.1f} dBFS "
          f"({seam_rms:+.1f} dB), centroid {before[1]:.0f} -> {after[1]:.0f} Hz ({seam_cent:+.0f} Hz)")
    typical_rms, typical_cent = [], []
    for at in range(N // 2, N + N // 2, BEAT):  # every beat line of one loop pass
        d_rms, d_cent, _, _ = deltas(at)
        typical_rms.append(abs(d_rms))
        typical_cent.append(abs(d_cent))
    typical_rms.sort()
    typical_cent.sort()
    median = len(typical_rms) // 2
    boundaries = ", ".join(f"{name.split(' ')[0]} {d[0]:+.1f} dB {d[1]:+.0f} Hz"
                           for name, bars in sections[1:] for d in [deltas(N + bars[0] * BAR)])
    print(f"same at the section starts: {boundaries}; at all {len(typical_rms)} beat lines: median |dRMS| "
          f"{typical_rms[median]:.1f} dB (max {typical_rms[-1]:.1f}), median |dCentroid| "
          f"{typical_cent[median]:.0f} Hz (max {typical_cent[-1]:.0f})")
    rank_rms = sum(1 for v in typical_rms if v < abs(seam_rms)) / len(typical_rms)
    rank_cent = sum(1 for v in typical_cent if v < abs(seam_cent)) / len(typical_cent)
    print(f"the seam (bar 1's downbeat) ranks at the {100 * rank_rms:.0f}th percentile of beat-line "
          f"|dRMS| and the {100 * rank_cent:.0f}th of |dCentroid|")
    # A click is a spike in the second difference: the seam's against every sample of the loop.
    curvature = sorted(abs(pcm[i + 1] - 2 * pcm[i] + pcm[i - 1]) for i in range(1, N - 1))
    at_seam = max(abs(twice[i + 1] - 2 * twice[i] + twice[i - 1]) * 32768 for i in range(N - 2, N + 2))
    print(f"click check, |2nd difference| around the seam: {at_seam:.0f} LSB; loop median "
          f"{curvature[len(curvature) // 2]}, 99th pct {curvature[int(len(curvature) * 0.99)]}")


def rotation_demo(loops, before_s=6.0, after_s=8.0, gap_s=0.8):
    """Each track's last seconds switched to the next track's first, as the app does it: Sound.loop on
    the other deck fades the playing loop out over 20 ms and the new one in over 10 ms."""
    out = []
    fade_out, fade_in = int(0.02 * SR), int(0.01 * SR)
    for index, pcm in enumerate(loops):
        nxt = loops[(index + 1) % len(loops)]
        tail = pcm[-int(before_s * SR):] + pcm[:fade_out]
        head = nxt[:int(after_s * SR)]
        cut = len(tail) - fade_out
        piece = [float(v) for v in tail] + [0.0] * (len(head) - fade_out)
        for i in range(fade_out):
            piece[cut + i] *= 1.0 - i / fade_out
        for i, v in enumerate(head):
            piece[cut + i] += v * min(1.0, i / fade_in)
        out.extend(max(-32768, min(32767, round(v))) for v in piece)
        out.extend([0] * int(gap_s * SR))
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--track", action="append", help="render only this track (number or title); repeatable")
    parser.add_argument("--preview-dir", type=Path, help="also write each loop, each loop x2 and a rotation demo here")
    args = parser.parse_args()
    wanted = {w.lower().replace(" ", "-") for w in args.track or []}
    chosen = [t for t in TRACKS if not wanted or str(t["number"]) in wanted or t["slug"] in wanted]
    if not chosen:
        parser.error(f"no such track: {', '.join(args.track)}")
    loops = []
    for track in chosen:
        set_grid(track["bpm"], track["bars"], SEED + track["number"])
        print(f"\n== track {track['number']}: {track['title']} ({track['key']}, {track['bpm']} BPM, "
              f"{track['bars']} bars)")
        print(f"rendering {track['title']}", file=sys.stderr)
        x = track["render"]()
        pcm = to_pcm(x, SEED + track["number"])
        assert len(pcm) == BARS * BAR
        loops.append(pcm)
        data = wav_bytes(pcm)
        name = f"{track['slug']}.loop.wav"
        MUSIC_DIR.mkdir(parents=True, exist_ok=True)
        (MUSIC_DIR / name).write_bytes(data)
        print(f"wrote {(MUSIC_DIR / name).relative_to(ROOT)}: {len(data)} bytes, "
              f"sha256 {hashlib.sha256(data).hexdigest()[:16]}")
        if args.preview_dir:
            args.preview_dir.mkdir(parents=True, exist_ok=True)
            stem = f"{track['number']}-{track['slug']}"
            (args.preview_dir / f"{stem}.loop.wav").write_bytes(data)
            (args.preview_dir / f"{stem}.loop-twice.wav").write_bytes(wav_bytes(pcm + pcm))
            print(f"wrote {args.preview_dir}/{stem}.loop.wav and {stem}.loop-twice.wav")
        report(x, pcm, track["sections"])
    if args.preview_dir and len(chosen) == len(TRACKS):
        (args.preview_dir / "rotation-demo.wav").write_bytes(wav_bytes(rotation_demo(loops)))
        print(f"wrote {args.preview_dir}/rotation-demo.wav")


if __name__ == "__main__":
    main()
