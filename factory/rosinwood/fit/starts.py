"""How clean quick notes begin: level per band through the first 90 ms, against the note's own middle, and how regular the string swings.
A scratch shows as treble that comes before or above the tone, and as periods that do not repeat.
Usage: starts.py <folder with many.py's recordings> [wasm]     recordings of one violin alone only
"""
import sys
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent)]
import env, numpy as np, data, many
SR = 44100; T = (0, .01, .02, .03, .045, .06, .08); B = ((180, 1500), (1500, 3000), (3000, 6000), (6000, 11000)); w = np.hanning(1100); F = np.fft.rfftfreq(4096, 1 / SR)
def regular(y, f0):
    """1 - correlation of each stretch with itself one period on, best lag near the pitch: 0 perfectly regular"""
    out = []
    for t in T:
        i = int((t + .002) * SR); p = SR / f0; n = int(max(2.5 * p, 500)); a = y[i:i + n]; best = 1
        for l in range(int(p * .94), int(p * 1.06) + 2):
            b = y[i + l:i + l + n]
            if len(b) < n: return None
            best = min(best, 1 - a @ b / np.sqrt((a @ a) * (b @ b) + 1e-12))
        out.append(best)
    return out
def note(x, t0, f0):
    i0 = int(t0 * SR); P = []
    for t in list(T) + [.05, .07]:
        i = i0 + int(t * SR); y = x[max(0, i):i + 1100]
        if len(y) < 1100: return None
        p = abs(np.fft.rfft(y * w, 4096)) ** 2; P.append([p[(F >= a) & (F < b)].sum() for a, b in B])
    P = np.array(P); ref = P[-2:].sum() / 2; return 10 * np.log10(P[:-2] / ref + 1e-9)
def found(m, lo, hi):
    q, ap = many.track(m); N = many.notes(q, ap); out = []
    for k, (a, b, p) in enumerate(N):
        if not (lo <= p < hi and 9 <= b - a <= 30 and k): continue
        # begin: where the level rises fastest around the first frame of the new pitch
        e = np.convolve(m[max(0, a * 441 - 2200):a * 441 + 2200] ** 2, np.ones(330) / 330, "same")[::44]; j = int(np.argmin(e[10:75])) + 10
        out.append(((max(0, a * 441 - 2200) + j * 44) / SR, data.hz(p)))
    return out
def study(x, lo, hi):
    m = x if x.ndim == 1 else x[:, 0]; ns = found(m, lo, hi); L = [note(m, t, f) for t, f in ns]; R = [regular(m[int(t * SR):int(t * SR) + 9000], f) for t, f in ns]
    L = [v for v in L if v is not None]; R = [v for v in R if v]; return len(L), np.median(L, 0) if L else None, np.median(R, 0) if R else None
def show(name, r):
    n, L, R = r
    if n < 5: print(f"{name:22s} n={n}"); return
    print(f"{name:22s} n={n:3d} " + " | ".join(" ".join(f"{v:4.0f}" for v in L[:, b]) for b in range(4)) + " | " + " ".join(f"{v:.2f}" for v in R))
