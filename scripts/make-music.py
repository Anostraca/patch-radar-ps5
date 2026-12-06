#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Render Patch Radar's menu music: an original cyber-hardstyle loop, synthesized from scratch.

    python3 scripts/make-music.py [--preview-dir DIR]

Writes app/assets/music/patch-radar-menu.loop.wav: 16 bars at 150 BPM in F minor, 48 kHz mono 16-bit,
exactly 16 x 76800 samples, made to loop endlessly through Sound.loop (the "*.loop.wav" name lifts the
bundler's 10 s cap; see scripts/setup-toolchain.sh, "sound-loop patch"). With --preview-dir it also
writes the loop and the loop played twice (to hear the seam) there.

Every sound is computed here from oscillators and seeded noise: no samples, no recordings, no
downloads, Python standard library only. Same input, same bytes: the noise has a fixed seed.

Built to loop: every note, reverb and delay tail that runs past the last sample is folded back onto
the start, and every filter or effect that carries state runs over the loop twice and keeps the second
pass (its state at the start is then the state at the end). The numbers printed at the end are the
only check: peak, RMS per section, DC, band energy, and the seam (the step from the last sample to the
first, and the short-time RMS and spectral centroid across it in the loop played twice).

Arrangement: bars 1-8 (A) are the light section: pad, drone, a plucked arpeggio, a soft low-passed
half-time kick, quiet hats, then a build in bar 8. Bars 9-16 (B) are the full section: the hardstyle
kick on every beat (pitch-swept sine punch and a distorted tonal tail on the chord root), an off-beat
reverse bass, claps on 2 and 4, 16th hats, and a detuned saw "screech" lead playing an original motif
with pitch slides; bar 16 drops the kick for its last two beats under a falling noise sweep, which
leads back into bar 1. Chords, two bars each: Fm, Db, Bbm, C.
"""
import argparse
import cmath
import hashlib
import math
import random
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "app/assets/music/patch-radar-menu.loop.wav"

SR = 48000
BPM = 150
BEAT = SR * 60 // BPM          # 19200 samples
BAR = 4 * BEAT                 # 76800
STEP = BEAT // 4               # a 16th: 4800
BARS = 16
N = BARS * BAR                 # 1228800 samples, 25.6 s
TAIL = 3 * SR                  # room for notes that ring past the end; folded onto the start
SEED = 0x5052_4144             # "PRAD"
TAU = 2 * math.pi
A_BARS = range(0, 8)
B_BARS = range(8, 16)

# Two bars per chord: (pad voicing, bass root) as MIDI notes.
CHORDS = [
    ((53, 56, 60), 29),  # F minor   (bass F1, 43.7 Hz)
    ((53, 56, 61), 37),  # Db major  (bass Db2, 69.3 Hz)
    ((53, 58, 61), 34),  # Bb minor  (bass Bb1, 58.3 Hz)
    ((52, 55, 60), 36),  # C major   (bass C2, 65.4 Hz): its E leads back to F
]
# Arpeggio tones per chord (index into the 16-step pattern below).
ARP_TONES = [(65, 68, 72, 77), (65, 68, 73, 77), (65, 70, 73, 77), (64, 67, 72, 76)]
ARP_PATTERN = (0, 2, 1, 3, 2, 0, 3, 1, 0, 2, 1, 3, 2, 3, 1, 2)
# The lead (B section): per chord, 2 bars of (16th step, length in 16ths, MIDI note, glide seconds).
LEAD = [
    [(0, 3, 77, 0.0), (3, 3, 80, 0.03), (6, 2, 79, 0.02), (8, 4, 77, 0.03), (12, 2, 72, 0.0),
     (14, 2, 75, 0.02), (16, 6, 77, 0.08), (22, 2, 79, 0.02), (24, 4, 80, 0.03), (28, 4, 79, 0.05)],
    [(0, 3, 80, 0.04), (3, 3, 77, 0.03), (6, 2, 75, 0.02), (8, 4, 73, 0.03), (12, 4, 77, 0.0),
     (16, 6, 80, 0.09), (22, 2, 82, 0.02), (24, 8, 80, 0.06)],
    [(0, 3, 77, 0.0), (3, 3, 82, 0.04), (6, 2, 80, 0.02), (8, 4, 77, 0.03), (12, 2, 73, 0.0),
     (14, 2, 75, 0.02), (16, 8, 77, 0.07), (24, 4, 73, 0.03), (28, 4, 75, 0.03)],
    [(0, 4, 76, 0.03), (4, 2, 77, 0.02), (6, 2, 79, 0.02), (8, 8, 84, 0.12), (16, 4, 82, 0.04),
     (20, 4, 79, 0.03), (24, 6, 76, 0.04)],
]

rng = random.Random(SEED)


def hz(midi):
    return 440.0 * 2.0 ** ((midi - 69) / 12.0)


def cents(value):
    return 2.0 ** (value / 1200.0)


def noise(count):
    gauss = rng.random
    return [gauss() * 2.0 - 1.0 for _ in range(count)]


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


def bandpass(x, cutoff, q):
    """Zavalishin's state-variable filter, band output."""
    g = math.tan(math.pi * cutoff / SR)
    k = 1.0 / q
    a1 = 1.0 / (1.0 + g * (g + k))
    a2 = g * a1
    a3 = g * a2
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
        buf = self.buf
        end = min(len(buf), start + len(samples))
        for i in range(start, end):
            buf[i] += samples[i - start] * gain

    def folded(self):
        """The loop with everything that rang past its end mixed back onto its start."""
        out = self.buf[:N]
        for i in range(TAIL):
            out[i] += self.buf[N + i]
        return out


def chord_of(bar):
    return CHORDS[(bar % 8) // 2]


# ---- instruments ---------------------------------------------------------------------------------

def kick(root_hz, hard):
    """Hardstyle kick: a sine swept down onto the root (punch), then a tanh-driven tonal tail."""
    length = int((0.205 if hard else 0.26) * SR)
    start_hz = 380.0 if hard else 210.0
    sweep = 0.011 if hard else 0.02
    out = [0.0] * length
    phase = 0.0
    click = noise(int(0.004 * SR)) if hard else []
    for i in range(length):
        t = i / SR
        f = root_hz + (start_hz - root_hz) * math.exp(-t / sweep)
        phase += f / SR
        s = math.sin(TAU * phase)
        if hard:
            drive = 1.6 + 5.0 * min(1.0, t / 0.035)
            y = math.tanh(drive * s) / math.tanh(drive)
            env = 1.0 if t < 0.1 else 0.5 + 0.5 * math.cos(math.pi * min(1.0, (t - 0.1) / 0.1))
        else:
            y = math.tanh(1.3 * s) / math.tanh(1.3)
            env = math.exp(-t / 0.075)
            if t > 0.22:
                env *= 0.5 + 0.5 * math.cos(math.pi * (t - 0.22) / 0.04)
        env *= min(1.0, t / 0.0008)  # no step at the first sample
        if i < len(click):
            y += 0.35 * click[i] * (1.0 - i / len(click))
        out[i] = y * env
    if hard:
        return lowpass(out, 5200.0, 2)
    soft = lowpass(out, 320.0, 2)
    peak = max(abs(v) for v in soft)
    return [v / peak for v in soft]


def reverse_bass(root_hz, length):
    """The off-beat pulse: a driven root tone that swells into the next kick and stops just before it."""
    out = [0.0] * length
    phase = 0.0
    fade = int(0.004 * SR)
    for i in range(length):
        phase += root_hz / SR
        s = math.sin(TAU * phase) + 0.35 * math.sin(2 * TAU * phase)
        y = math.tanh(3.2 * s) / math.tanh(3.2)
        env = (i / length) ** 2.2
        if i > length - fade:
            env *= (length - i) / fade
        out[i] = y * env
    return lowpass(out, 1400.0, 2)


_hat_cache = {}


def hat(open_hat, variant):
    key = (open_hat, variant)
    if key not in _hat_cache:
        length = int((0.16 if open_hat else 0.045) * SR)
        decay = 0.045 if open_hat else 0.011
        raw = noise(length)
        bright = highpass(raw, 7000.0, 2)
        out = [0.0] * length
        for i in range(length):
            t = i / SR
            env = math.exp(-t / decay) * min(1.0, t / 0.0005)
            if i > length - 240:
                env *= (length - i) / 240
            out[i] = bright[i] * env
        _hat_cache[key] = out
    return _hat_cache[key]


_clap = []


def clap():
    if not _clap:
        length = int(0.3 * SR)
        raw = noise(length)
        out = [0.0] * length
        for i in range(length):
            t = i / SR
            env = sum(math.exp(-(t - at) / 0.0035) for at in (0.0, 0.011, 0.022) if t >= at)
            if t >= 0.026:
                env += 0.6 * math.exp(-(t - 0.026) / 0.085)
            env *= min(1.0, t / 0.0005)
            if i > length - 480:
                env *= (length - i) / 480
            out[i] = raw[i] * env
        shaped = highpass(bandpass(out, 1450.0, 0.8), 600.0)
        peak = max(abs(v) for v in shaped)
        _clap.extend(v / peak for v in shaped)
    return _clap


_pluck_cache = {}


def pluck(midi, brightness):
    """Arp pluck: two detuned saws through a low-pass whose cutoff falls fast."""
    key = (midi, brightness)
    if key in _pluck_cache:
        return _pluck_cache[key]
    length = int(0.2 * SR)
    f = hz(midi)
    out = [0.0] * length
    phases = [0.0, 0.37]
    steps = [f * cents(-7) / SR, f * cents(7) / SR]
    ic1 = ic2 = 0.0
    k = 1.0 / 1.4
    g = a1 = a2 = a3 = 0.0
    for i in range(length):
        t = i / SR
        if i % 16 == 0:
            cutoff = 500.0 + brightness * 5200.0 * math.exp(-t / 0.035)
            g = math.tan(math.pi * min(cutoff, 18000.0) / SR)
            a1 = 1.0 / (1.0 + g * (g + k))
            a2 = g * a1
            a3 = g * a2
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
        env = min(1.0, t / 0.002) * math.exp(-t / 0.085)
        if i > length - 480:
            env *= (length - i) / 480
        out[i] = v2 * env
    _pluck_cache[key] = out
    return out


_pad_cache = {}


def pad(chord_index):
    """Two bars of the chord on three detuned saws per note, low-passed, swelling in, ringing out."""
    if chord_index in _pad_cache:
        return _pad_cache[chord_index]
    notes = CHORDS[chord_index][0]
    hold = 2 * BAR
    release = int(0.7 * SR)
    length = hold + release
    mix = [0.0] * length
    seed = random.Random(SEED + chord_index)
    for midi in notes:
        for detune in (-9.0, 0.0, 9.0):
            step = hz(midi) * cents(detune) / SR
            p = seed.random()
            for i in range(length):
                p += step
                if p >= 1.0:
                    p -= 1.0
                mix[i] += 2.0 * p - 1.0
    # A filter that opens over the two bars.
    y1 = y2 = 0.0
    out = [0.0] * length
    a = 0.0
    attack = int(0.35 * SR)
    for i in range(length):
        if i % 64 == 0:
            a = onepole(700.0 + 1500.0 * min(1.0, i / hold))
        y1 += a * (mix[i] - y1)
        y2 += a * (y1 - y2)
        env = 0.5 - 0.5 * math.cos(math.pi * min(1.0, i / attack))
        if i >= hold:
            env *= 0.5 + 0.5 * math.cos(math.pi * (i - hold) / release)
        out[i] = y2 * env / 9.0
    _pad_cache[chord_index] = out
    return out


def drone():
    """F2 and C3 sines tuned to whole cycles per loop, so their phase runs on across the seam."""
    out = [0.0] * N
    for midi, level in ((41, 1.0), (48, 0.5), (65, 0.12)):
        cycles = round(hz(midi) * N / SR)
        w = TAU * cycles / N
        for i in range(N):
            out[i] += level * math.sin(w * i)
    # Louder in the light section, receding under the full one; periodic over the loop.
    for i in range(N):
        out[i] *= 0.55 + 0.45 * math.cos(TAU * (i - 2 * BAR) / N)
    return out


def noise_sweep(length, start_hz, end_hz, rising):
    raw = noise(length)
    out = [0.0] * length
    ic1 = ic2 = 0.0
    k = 1.0 / 2.5
    g = a1 = a2 = a3 = 0.0
    for i in range(length):
        progress = i / length
        if i % 32 == 0:
            cutoff = start_hz * (end_hz / start_hz) ** progress
            g = math.tan(math.pi * cutoff / SR)
            a1 = 1.0 / (1.0 + g * (g + k))
            a2 = g * a1
            a3 = g * a2
        v3 = raw[i] - ic2
        v1 = a1 * ic1 + a2 * v3
        v2 = ic2 + a2 * ic1 + a3 * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        env = progress ** 1.6 if rising else (1.0 - progress) ** 1.4
        env *= min(1.0, i / 480) * min(1.0, (length - i) / 480)
        out[i] = v1 * env
    return out


def lead():
    """The screech: five detuned saws, driven, through a swept band-pass, with glides between notes."""
    start = B_BARS[0] * BAR
    length = 8 * BAR + int(0.5 * SR)
    target = [0.0] * length      # log2 frequency
    glide = [0.0] * length       # one-pole coefficient toward target
    gate = [0.0] * length
    vibrato_from = [None] * length
    for chord_index, phrase in enumerate(LEAD):
        base = chord_index * 2 * BAR
        for step, steps, midi, slide in phrase:
            on = base + step * STEP
            off = on + steps * STEP - int(0.012 * SR)
            coefficient = onepole(1.0 / (TAU * max(slide, 0.004)))
            for i in range(on, min(off, length)):
                target[i] = math.log2(hz(midi))
                glide[i] = coefficient
                gate[i] = 1.0
                vibrato_from[i] = on + int(0.16 * SR) if steps >= 6 else None
    # The last note falls an octave over its final beat and a half: the slide back into the A section.
    last_on = 6 * BAR + 24 * STEP
    fall_from = last_on + 2 * STEP
    for i in range(fall_from, last_on + 6 * STEP - int(0.012 * SR)):
        target[i] = math.log2(hz(76)) - 1.0 * (i - fall_from) / (4 * STEP)
        glide[i] = onepole(30.0)
    freq_log = math.log2(hz(77))
    gain = 0.0
    voices = (-18.0, -7.0, 0.0, 7.0, 18.0)
    phases = [0.11, 0.53, 0.29, 0.77, 0.91]
    ratios = [cents(v) for v in voices]
    out = [0.0] * length
    ic1 = ic2 = 0.0
    lp = 0.0
    k = 1.0 / 2.2
    g = a1 = a2 = a3 = 0.0
    attack = onepole(1.0 / (TAU * 0.003))
    release = onepole(1.0 / (TAU * 0.02))
    lp_a = onepole(6500.0)
    for i in range(length):
        if gate[i]:
            freq_log += glide[i] * (target[i] - freq_log)
        gain += (attack if gate[i] > gain else release) * (gate[i] - gain)
        if gain < 1e-5 and not gate[i]:
            continue
        f = 2.0 ** freq_log
        if vibrato_from[i] is not None and i > vibrato_from[i]:
            depth = min(1.0, (i - vibrato_from[i]) / (0.2 * SR)) * 22.0
            f *= cents(depth * math.sin(TAU * 5.6 * (i - vibrato_from[i]) / SR))
        x = 0.0
        for j in range(5):
            dt = f * ratios[j] / SR
            p = phases[j] + dt
            if p >= 1.0:
                p -= 1.0
            phases[j] = p
            x += 2.0 * p - 1.0 - polyblep(p, dt)
        x = math.tanh(0.9 * x)
        if i % 32 == 0:
            beat_phase = ((start + i) % (2 * BEAT)) / (2 * BEAT)
            cutoff = 1900.0 * 2.0 ** (0.9 * math.sin(TAU * beat_phase))
            g = math.tan(math.pi * cutoff / SR)
            a1 = 1.0 / (1.0 + g * (g + k))
            a2 = g * a1
            a3 = g * a2
        v3 = x - ic2
        v1 = a1 * ic1 + a2 * v3
        v2 = ic2 + a2 * ic1 + a3 * v3
        ic1 = 2 * v1 - ic1
        ic2 = 2 * v2 - ic2
        y = 0.9 * v1 + 0.35 * v2
        lp += lp_a * (y - lp)
        out[i] = lp * gain
    return start, out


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


def reverb(x):
    """A small Schroeder hall: four damped combs in parallel, two all-passes in series."""
    combs = ((1557, 0.80), (1617, 0.79), (1491, 0.81), (1422, 0.80))
    scale = 48000 / 44100

    def run(signal):
        total = [0.0] * len(signal)
        for length, feedback in combs:
            length = int(length * scale * 1.6)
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


def duck_curve(triggers, depth_of):
    """Side-chain gain: dips at each kick (sorted trigger samples), periodic over the loop."""
    out = [1.0] * N
    count = len(triggers)
    for index, at in enumerate(triggers):
        nxt = triggers[(index + 1) % count] + (N if index + 1 == count else 0)
        depth = depth_of(at)
        for i in range(at, nxt):
            t = (i - at) / SR
            out[i % N] = 1.0 - depth * math.exp(-t / 0.085) * min(1.0, t / 0.003 + 0.6)
    return out


def limiter(x, ceiling, lookahead=96, release_s=0.08):
    """Look-ahead peak limiter, loop-steady: the gain never lets a sample past the ceiling."""
    def run(signal):
        size = len(signal)
        need = [min(1.0, ceiling / abs(v)) if v else 1.0 for v in signal]
        # Minimum over the next `lookahead` samples (monotonic deque).
        from collections import deque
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


# ---- arrangement ---------------------------------------------------------------------------------

def render():
    low = Track()     # kick, reverse bass, drone: not high-passed
    high = Track()    # everything else: high-passed, side-chained
    sends = Track()   # reverb send
    echoes = Track()  # delay send

    kicks = []
    for bar in range(BARS):
        root = hz(chord_of(bar)[1])
        for beat in range(4):
            at = bar * BAR + beat * BEAT
            if bar in B_BARS:
                if bar == 15 and beat >= 2:
                    continue
                low.add(at, kick(root, True), 0.6)
                kicks.append((at, 0.55))
                if not (bar == 15 and beat >= 1):
                    rb_start = at + int(0.19 * SR)
                    low.add(rb_start, reverse_bass(root, at + BEAT - rb_start - int(0.004 * SR)), 0.22)
            else:
                half_time = bar < 6 and beat in (1, 3)
                if half_time:
                    continue
                level = 0.65 if bar < 6 else 0.72 + 0.04 * beat * (bar - 5)
                low.add(at, kick(root, False), level)
                kicks.append((at, 0.22 if bar < 6 else 0.3))

    # Hats and claps.
    for bar in range(BARS):
        for step in range(16):
            at = bar * BAR + step * STEP
            if bar in A_BARS:
                if step % 4 == 2:
                    high.add(at, hat(False, step % 3), 0.3 + 0.03 * bar)
                if bar >= 4 and step in (4, 12):
                    high.add(at, clap(), 0.3)
                    sends.add(at, clap(), 0.12)
            else:
                if bar == 15 and step >= 8:
                    continue
                accent = 0.42 if step % 4 == 2 else 0.25
                high.add(at, hat(False, step % 3), accent)
                if step % 4 == 2:
                    high.add(at, hat(True, 0), 0.22)
                if step in (4, 12):
                    high.add(at, clap(), 0.45)
                    sends.add(at, clap(), 0.16)
    # Bar 8 build: claps on 8ths, then 16ths, rising; a noise riser underneath.
    build = 7 * BAR
    for step in range(16):
        if step < 8 and step % 2:
            continue
        level = 0.1 + 0.22 * step / 15
        high.add(build + step * STEP, clap(), level)
        sends.add(build + step * STEP, clap(), level * 0.5)
    riser = noise_sweep(BAR, 350.0, 7000.0, True)
    high.add(build, riser, 0.22)
    sends.add(build, riser, 0.1)
    # Bar 16: a falling sweep over the dropped kick, into bar 1.
    fall = noise_sweep(BAR, 6000.0, 300.0, False)
    high.add(15 * BAR, fall, 0.2)
    sends.add(15 * BAR, fall, 0.14)

    # Pad (both sections, softer under the full one) and the drone.
    for bar in range(0, BARS, 2):
        chord_index = (bar % 8) // 2
        level = 0.75 if bar in A_BARS else 0.32
        high.add(bar * BAR, pad(chord_index), level)
        sends.add(bar * BAR, pad(chord_index), level * 0.55)
    drone_part = drone()
    for i in range(N):
        low.buf[i] += 0.11 * drone_part[i]

    # Arpeggio: brighter and louder through A, tucked under the lead in B.
    for bar in range(BARS):
        tones = ARP_TONES[(bar % 8) // 2]
        for step in range(16):
            midi = tones[ARP_PATTERN[step]]
            if bar in A_BARS:
                brightness = round(0.45 + 0.07 * bar, 2)
                level = 0.24 + 0.015 * bar
            else:
                brightness = 0.6
                level = 0.11
            accent = 1.0 if step % 4 == 0 else 0.8
            note = pluck(midi, brightness)
            at = bar * BAR + step * STEP
            high.add(at, note, level * accent)
            echoes.add(at, note, level * accent * 0.5)
            sends.add(at, note, level * accent * 0.25)

    lead_start, lead_part = lead()
    high.add(lead_start, lead_part, 0.3)
    echoes.add(lead_start, lead_part, 0.07)
    sends.add(lead_start, lead_part, 0.09)

    print("mixing", file=sys.stderr)
    kick_at = sorted(kicks)
    depth = dict(kick_at)
    duck = duck_curve([at for at, _ in kick_at], lambda at: depth[at])
    high_part = circular(lambda s: highpass(s, 150.0, 2), high.folded())
    wet = reverb(circular(lambda s: highpass(s, 250.0), sends.folded()))
    echo = delay(echoes.folded(), 3 * STEP, 0.38, 3500.0)
    echo = circular(lambda s: highpass(s, 300.0), echo)
    low_part = low.folded()
    mix = [low_part[i] + duck[i] * (high_part[i] + 0.22 * echo[i] + 0.11 * wet[i]) for i in range(N)]
    # A normaliser sets the full section to -13 dBFS RMS (moderate loudness); then deliberate soft
    # saturation rounds the kick peaks, and the limiter holds every sample at or below -1.2 dBFS.
    full = mix[B_BARS[0] * BAR:]
    level = 10 ** (-13 / 20) / rms(full)
    mix = [math.tanh(level * v) for v in mix]
    return limiter(mix, 10 ** (-1.2 / 20))


# ---- output and checks ---------------------------------------------------------------------------

def to_pcm(x):
    dither = random.Random(SEED ^ 0xD17)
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


def report(x, pcm):
    f = [v / 32768.0 for v in pcm]
    print(f"length: {len(pcm)} samples = {BARS} bars x {BAR} samples/bar "
          f"({len(pcm) == BARS * BAR}), {len(pcm) / SR:.3f} s, 48 kHz mono 16-bit")
    nan = sum(1 for v in x if v != v or math.isinf(v))
    full_scale = sum(1 for s in pcm if s in (32767, -32768))
    print(f"NaN/inf: {nan}; samples at full scale: {full_scale}")
    print(f"peak: {db(max(abs(v) for v in f)):.2f} dBFS; RMS: {db(rms(f)):.2f} dBFS; "
          f"DC offset: {sum(f) / len(f):+.6f}")
    for name, bars in (("A (bars 1-8)", A_BARS), ("B (bars 9-16)", B_BARS)):
        part = f[bars[0] * BAR:(bars[-1] + 1) * BAR]
        print(f"section {name}: peak {db(max(abs(v) for v in part)):.2f} dBFS, RMS {db(rms(part)):.2f} dBFS")
    print("RMS per bar (dBFS): " + " ".join(f"{db(rms(f[b * BAR:(b + 1) * BAR])):.1f}" for b in range(BARS)))

    # Band energy from the averaged power spectrum.
    size = 4096
    window = [0.5 - 0.5 * math.cos(TAU * i / size) for i in range(size)]
    power = [0.0] * (size // 2)
    frames = 0
    for at in range(0, N - size, size * 2):
        spectrum = fft([f[at + i] * window[i] for i in range(size)])
        for i in range(size // 2):
            power[i] += abs(spectrum[i]) ** 2
        frames += 1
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
    # Short-time RMS and centroid across the seam of the loop played twice, against the bar line
    # A->B in the middle of the loop and the typical frame-to-frame change.
    twice = f + f
    hop = 1024
    def deltas(center):
        before = frame_features(twice, center - 2048)
        after = frame_features(twice, center)
        return db(after[0]) - db(before[0]), after[1] - before[1], before, after
    seam_rms, seam_cent, before, after = deltas(N)
    mid_rms, mid_cent, _, _ = deltas(N + 8 * BAR)
    typical_rms, typical_cent = [], []
    for at in range(N // 2, N + N // 2, BEAT):  # every beat line of one loop pass
        d_rms, d_cent, _, _ = deltas(at)
        typical_rms.append(abs(d_rms))
        typical_cent.append(abs(d_cent))
    typical_rms.sort()
    typical_cent.sort()
    median = len(typical_rms) // 2
    print(f"seam, 2048-sample frames before/after: RMS {db(before[0]):.1f} -> {db(after[0]):.1f} dBFS "
          f"({seam_rms:+.1f} dB), centroid {before[1]:.0f} -> {after[1]:.0f} Hz ({seam_cent:+.0f} Hz)")
    print(f"same at the A->B bar line: {mid_rms:+.1f} dB, {mid_cent:+.0f} Hz; at all {len(typical_rms)} beat "
          f"lines: median |dRMS| {typical_rms[median]:.1f} dB (max {typical_rms[-1]:.1f}), median "
          f"|dCentroid| {typical_cent[median]:.0f} Hz (max {typical_cent[-1]:.0f})")
    rank_rms = sum(1 for v in typical_rms if v < abs(seam_rms)) / len(typical_rms)
    rank_cent = sum(1 for v in typical_cent if v < abs(seam_cent)) / len(typical_cent)
    print(f"the seam (a downbeat: bar 1's kick) ranks at the {100 * rank_rms:.0f}th percentile of beat-line "
          f"|dRMS| and the {100 * rank_cent:.0f}th of |dCentroid|")
    # A click is a spike in the second difference: the seam's against every sample of the loop.
    curvature = sorted(abs(pcm[i + 1] - 2 * pcm[i] + pcm[i - 1]) for i in range(1, N - 1))
    at_seam = max(abs(twice[i + 1] - 2 * twice[i] + twice[i - 1]) * 32768 for i in range(N - 2, N + 2))
    print(f"click check, |2nd difference| around the seam: {at_seam:.0f} LSB; loop median "
          f"{curvature[len(curvature) // 2]}, 99th pct {curvature[int(len(curvature) * 0.99)]}")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--preview-dir", type=Path, help="also write the loop and the loop x2 as WAVs here")
    args = parser.parse_args()
    x = render()
    pcm = to_pcm(x)
    assert len(pcm) == BARS * BAR
    data = wav_bytes(pcm)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_bytes(data)
    print(f"wrote {OUTPUT.relative_to(ROOT)}: {len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()[:16]}")
    if args.preview_dir:
        args.preview_dir.mkdir(parents=True, exist_ok=True)
        (args.preview_dir / "patch-radar-loop.wav").write_bytes(data)
        (args.preview_dir / "patch-radar-loop-x2.wav").write_bytes(wav_bytes(pcm + pcm))
        print(f"wrote {args.preview_dir}/patch-radar-loop.wav and patch-radar-loop-x2.wav")
    report(x, pcm)


if __name__ == "__main__":
    main()
