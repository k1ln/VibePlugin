#!/usr/bin/env python3
"""Hear the model beside one real violin playing alone: Bach, Partita No. 2 BWV 1004, Allemanda (first half).
    python3 factory/rosinwood/versus.py <recording> <score.mid> [name] [beats] [bpm]
Recording: "BachAllemanda_18042013", QMUL Listening Room, CC0, https://archive.org/details/BachAllemanda_18042013
Score: Mutopia BWV1004/bwv-1004_1.mid, CC BY-SA 3.0. Neither is part of this repository.
Quick notes: the Giga of the same partita, played by Sergey Dolgunov (jamendo album 129496, CC BY-NC-SA 3.0, on archive.org),
score Mutopia bwv-1004_4_giga.mid: versus.py <recording> <score.mid> fast 120 80,90,100
The model plays the score with the player's own timing and note loudness.
Writes to demo/: real-violin-solo.wav, model-solo-<violin>.wav, solo-real-then-model-<violin>.wav (phrase by phrase, equal loudness; a voice says which is which).
"""
import sys, wave, os, json
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path[:0] = [str(HERE), str(HERE / "fit")]
import env, numpy as np, data, metric, midi, phrases, say
SR, HOP, WIN = 44100, 1024, 4096
BEATS = 64  # the first half, sixteen bars
BPMS = (50, 60, 70, 80, 90)
KNOBS = {int(k): v for k, v in json.loads(os.environ.get("KNOBS", "{}")).items()}  # the model's room should be the recording's (fit/reverb.py): KNOBS='{"12":1,"21":0.6}'
ROOM = float(os.environ.get("ROOM", 0))  # for a recording without any room: put both into the same hall, this loud

def hall(x):
    """the same hall for both: noise that dies away, low tones slower than high ones"""
    if not ROOM: return x
    r = np.random.default_rng(3); n = int(3.2 * SR); t = np.arange(n) / SR; f = np.fft.rfftfreq(n, 1 / SR); ir = np.zeros((n, 2))
    for lo, hi, rt in ((60, 300, 2.3), (300, 1000, 2.1), (1000, 2500, 1.8), (2500, 5000, 1.3), (5000, 10000, .8)):
        N = np.fft.rfft(r.normal(size=(n, 2)), axis=0); N[(f < lo) | (f >= hi)] = 0; ir += np.fft.irfft(N, n, axis=0) * 10 ** (-3 * t / rt)[:, None] * (.7 if lo > 2000 else 1)
    ir *= np.minimum(1, np.maximum(0, t - .012) / .02)[:, None]; ir /= np.sqrt((ir ** 2).sum(0).mean()); m = len(x) + n; w = np.fft.irfft(np.fft.rfft(x.mean(1)[:, None], m, axis=0) * np.fft.rfft(ir, m, axis=0), m, axis=0)
    return x + ROOM * w[:len(x)]

def spectra(x):
    w = np.hanning(WIN)[:, None]
    return np.array([(np.abs(np.fft.rfft(x[i:i + WIN] * w, axis=0)) ** 2).mean(1) for i in range(0, len(x) - WIN, HOP)])

def chroma(P):
    f = np.fft.rfftfreq(WIN, 1 / SR); k = (f > 180) & (f < 4000)
    b = np.clip(np.round(69 + 12 * np.log2(f[k] / 440) - 54).astype(int), 0, 54)
    C = np.stack([np.sqrt(P[:, k][:, b == i].sum(1)) for i in range(55)], 1)
    return C / (np.linalg.norm(C, axis=1, keepdims=True) + 1e-9)

def align(cx, cy):
    """For every frame of the model the matching frame of the recording, starting in its first 4 s, free end; also the mean cost."""
    c = 1 - cx @ cy.T; n, m = c.shape; first = int(4 * SR / HOP)
    d = np.full((n + 1, m), 1e9); st = np.zeros((n + 1, m), int); d[1, :first] = c[0, :first]
    for i in range(2, n + 1):
        one, two = np.r_[1e9, d[i - 1, :-1]], np.r_[1e9, 1e9, d[i - 1, :-2]] + .02
        half = np.r_[1e9, d[i - 2, :-1] + c[i - 2, 1:]] if i > 2 else np.full(m, 1e9)
        q = np.stack([one, two, half]); st[i] = np.argmin(q, 0); d[i] = c[i - 1] + q.min(0)
    j, i, path = int(np.argmin(d[n])), n, np.zeros(n); cost = d[n, j] / n
    while i >= 1:
        path[i - 1] = j; k = st[i, j]
        if i == 1: break
        if k == 2: path[i - 2] = j; i -= 2; j -= 1
        else: i -= 1; j -= k + 1
    return path, cost

def save(name, x):
    x = x * min(1, .97 / np.abs(x).max())
    with wave.open(str(HERE / "demo" / name), "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((np.clip(x, -.99, .99) * 32767).astype("<i2").tobytes())
    print(f"demo/{name}  {len(x) / SR:.0f} s, peak {np.abs(x).max():.2f}")

def even(x, to=-22.0): return x * 10 ** ((to - metric.lufs(x)) / 20)
def fade(x, s=.03):
    n = int(s * SR); x = x.copy(); r = np.linspace(0, 1, n)[:, None]; x[:n] *= r; x[-n:] *= r[::-1]; return x

def score(path):
    div, tracks = midi.read(path); v = max((t for _, t in tracks), key=len)
    return [(a / div, min(b / div, BEATS), m) for a, b, m, _ in v if a / div < BEATS]

def matched(recording, mid):
    """The recording and the notes at the player's own times: [start s, end s, pitch, loudness 0-1]."""
    real = data.load(recording, stereo=True); real = real if real.ndim == 2 else np.repeat(real[:, None], 2, 1)
    ns = score(mid); cr = chroma(spectra(real)); best = None
    for bpm in BPMS:
        s = 60 / bpm; ev = [e for a, b, m in ns for e in ([.1 + a * s, 1, m, .6], [.1 + b * s, 0, m])]
        x = phrases.play([dict(events=ev, dur=BEATS * s + .3, params={12: 0})])[0]
        p, cost = align(chroma(spectra(x)), cr); print(f"  {bpm} bpm: mismatch {cost:.3f}, half ends at {p[-1] * HOP / SR:.1f} s")
        if best is None or cost < best[0]: best = (cost, p, s)
    cost, p, s = best
    at = lambda beat: float(np.interp((.1 + beat * s) * SR / HOP - 2, np.arange(len(p)), p) + 2) * HOP / SR
    out = []
    for a, b, m in ns:
        t0, t1 = at(a), at(b); y = real[int(t0 * SR):max(int(t1 * SR), int(t0 * SR) + 2000)]
        out.append([t0, t1, m, 10 * np.log10((y ** 2).mean() + 1e-12)])
    mid_db = np.median([n[3] for n in out])
    for n in out: n[3] = float(np.clip(.6 + (n[3] - mid_db) / 40, .3, .95))
    return real, out, at, cost

if __name__ == "__main__":
    name = sys.argv[3] if len(sys.argv) > 3 else "solo"
    if len(sys.argv) > 5: BEATS, BPMS = int(sys.argv[4]), tuple(int(v) for v in sys.argv[5].split(","))
    real, ns, at, _ = matched(sys.argv[1], sys.argv[2])
    real = hall(real); t0 = ns[0][0] - .1; end = ns[-1][1] + .3
    save(f"real-violin-{name}.wav", even(real[int(max(t0, 0) * SR):int(end * SR)]))
    ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, m, v], [b - t0 - .004, 0, m])], key=lambda e: (e[0], e[1]))
    for violin in (0,):
        x = phrases.play([dict(events=ev, dur=end - t0, params={'violin': violin, **KNOBS})])[0]; x = hall(x); save(f"model-{name}-{'AB'[violin]}.wav", even(x)); out = []
        for q in range(0, BEATS, 8):
            a, b = at(q) - .03, at(min(q + 8, BEATS)) + (.2 if q + 8 >= BEATS else -.03)
            r, y = real[int(max(a, 0) * SR):int(b * SR)], x[int((a - t0) * SR):int((b - t0) * SR)]
            out += [say.word("real"), fade(even(r)), np.zeros((SR // 3, 2)), say.word("plugin"), fade(even(y)), np.zeros((SR * 2 // 3, 2))]
        save(f"{name}-real-then-model-{'AB'[violin]}.wav", np.concatenate(out))
