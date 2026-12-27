#!/usr/bin/env python3
"""Measures tempo and loudness in a recording of the sonata and writes expression.json, which
arrange.mjs lays onto the score. Only those two curves are taken: no audio and no notes.

    python3 factory/plugins/cremona-violin/measure.py <recording.wav>      (needs numpy, librosa)

The recording used: Alfredo Campoli (violin), Eric Gritton (piano), 1949, Kreisler's version without
repeats, https://archive.org/details/tartini-violin-sonata-the-devils-trill-alfredo-campoli-dvg

The score, as chroma and note onsets, is laid onto the recording by dynamic time warping, movement
by movement; the time and level of every beat are then read off.
"""
import json
import subprocess
import sys
from pathlib import Path

import librosa
import numpy as np

HERE = Path(__file__).resolve().parent
SR, HOP = 22050, 2048
FPS = SR / HOP
# Where the movements lie in this recording, in seconds (III begins after a pause at 6:00).
BOUNDS = {"I": (0.0, 199.0), "II": (199.0, 360.6), "III": (360.6, None)}
BEAT = {"I": 6, "II": 8, "III": 8}  # sixteenths in one measured step
CADENZA_BEFORE = 137  # written bar of III before which Campoli plays Kreisler's cadenza
WEIGHT = [1.0, 0.45, 0.4, 0.55, 0.45]  # solo, violin II, violin III, cello, the upper note of a trill


def unit(x):
    return x / (np.linalg.norm(x, axis=0, keepdims=True) + 1e-9)


def listen(y):
    """The recording's chroma and note onsets, one column per frame."""
    logc = np.log1p(20 * np.abs(librosa.cqt(y, sr=SR, hop_length=HOP, fmin=librosa.note_to_hz("C2"), n_bins=72)))
    fold = lambda m: np.array([m[i::12].sum(axis=0) for i in range(12)])
    onset = fold(np.maximum(0, np.diff(logc, axis=1, prepend=logc[:, :1])))
    return unit(fold(logc) ** 2), onset / (np.percentile(onset.max(axis=0), 90) + 1e-9)


def expected(movement):
    """The same for the score played at its own tempos, and the time of every step in it."""
    events, steps, free, at = [], [], [], 0.0
    for bar in movement["bars"]:  # as written: Campoli takes no repeat
        sixteenth = 15.0 / bar["bpm"]
        if movement["number"] == "III" and bar["source"] == CADENZA_BEFORE:
            free.append((at, at + 120.0))  # not in the score: this stretch matches anything
            at += 120.0
        for start, length, pitch, part in bar["notes"]:
            events.append((at + start * sixteenth, at + (start + length) * sixteenth, pitch, part))
        for k in range(0, bar["length"], BEAT[movement["number"]]):
            size = min(BEAT[movement["number"]], bar["length"] - k)
            steps.append((bar["source"], k, size, bar["bpm"], at + k * sixteenth, at + (k + size) * sixteenth))
        at += bar["length"] * sixteenth
    chroma, onset = np.zeros((12, int(at * FPS) + 1)), np.zeros((12, int(at * FPS) + 1))
    for a, b, pitch, part in events:
        i, j = int(a * FPS), max(int(a * FPS) + 1, int(b * FPS))
        for shift, gain in ((0, 1.0), (7, 0.3), (4, 0.12)):  # the note and its strongest harmonics
            chroma[(pitch + shift) % 12, i:j] += WEIGHT[part] * gain
        if part != 4:
            onset[pitch % 12, i:i + 2] += WEIGHT[part]
    return unit(chroma), np.minimum(1, onset), steps, free


def smooth(values):
    """A median of three, then a little rounding off: one badly placed beat does not show."""
    x = np.array(values)
    x = np.median([np.r_[x[:1], x[:-1]], x, np.r_[x[1:], x[-1:]]], axis=0)
    return 0.25 * np.r_[x[:1], x[:-1]] + 0.5 * x + 0.25 * np.r_[x[1:], x[-1:]]


def main():
    y, _ = librosa.load(sys.argv[1], sr=SR)
    chroma, onset = listen(y)
    notes = subprocess.run(["node", HERE / "notes.mjs"], capture_output=True, text=True, check=True).stdout
    measured = []
    for movement in json.loads(notes):
        number = movement["number"]
        start, end = BOUNDS[number]
        first, last = int(start * FPS), chroma.shape[1] if end is None else int(end * FPS)
        c, o, steps, free = expected(movement)
        cost = 1.0 - c.T @ chroma[:, first:last]
        heard = onset[:, first:last]
        match = np.minimum(1, unit(o).T @ unit(heard) * (o.max(axis=0)[:, None] > 0) * np.minimum(1, heard.max(axis=0))[None, :])
        cost += 0.35 * (1.0 - match)
        for a, b in free:
            cost[int(a * FPS):int(b * FPS), :] = 0.78
        _, path = librosa.sequence.dtw(C=cost, step_sizes_sigma=np.array([[1, 1], [1, 0], [0, 1], [1, 2], [2, 1]]),
                                       weights_mul=np.array([1.0, 1.2, 1.2, 1.4, 1.4]))
        path = path[::-1]
        frames = np.unique(path[:, 0])
        times = np.array([path[path[:, 0] == f, 1].mean() for f in frames]) / FPS + start
        when = lambda t: float(np.interp(t * FPS, frames, times))
        for source, offset, size, score_bpm, a, b in steps:
            t0, t1 = when(a), when(b)
            piece = y[int(t0 * SR):max(int(t1 * SR), int(t0 * SR) + HOP)]
            measured.append({"m": number, "bar": source, "off": offset, "size": size, "score": score_bpm,
                             "bpm": size / 4 / max(t1 - t0, 0.05) * 60,
                             "db": 20 * np.log10(np.sqrt(np.mean(piece ** 2)) + 1e-9)})
        print(f"{number}: {int(when(steps[0][4]) // 60)}:{when(steps[0][4]) % 60:04.1f} to "
              f"{int(when(steps[-1][5]) // 60)}:{when(steps[-1][5]) % 60:04.1f}", file=sys.stderr)

    # Loudness: the quietest and loudest twentieth of the whole sonata become 0.34 and 1.28.
    quiet, loud = np.percentile([r["db"] for r in measured], [5, 95])
    out = {"recording": "Alfredo Campoli (violin), Eric Gritton (piano), 1949", "movements": {}}
    for number in BOUNDS:
        rows = [r for r in measured if r["m"] == number]
        # A step far from its neighbours of the same marking is a cadenza or a slip of the alignment.
        typical = {s: np.median([r["bpm"] for r in rows if r["score"] == s]) for s in {r["score"] for r in rows}}
        bpm = smooth([np.log(np.clip(r["bpm"], 0.55 * typical[r["score"]], 1.6 * typical[r["score"]])) for r in rows])
        level = smooth([np.clip(0.34 + 0.94 * (r["db"] - quiet) / (loud - quiet), 0.3, 1.35) for r in rows])
        bars = out["movements"].setdefault(number, {})
        for r, b, v in zip(rows, np.exp(bpm), level):
            bars.setdefault(r["bar"], []).append([r["off"], r["size"], round(float(b), 1), round(float(v), 3)])
        print(f"{number}: tempo {np.exp(bpm).min():.0f} to {np.exp(bpm).max():.0f} quarters a minute, "
              f"level {level.min():.2f} to {level.max():.2f}", file=sys.stderr)
    (HERE / "expression.json").write_text(json.dumps(out, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
