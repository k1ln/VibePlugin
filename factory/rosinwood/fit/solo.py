"""The solo Bach recording against the model playing the same notes at the same times, for low and high notes.
Usage: solo.py <recording> <score.mid> [wasm]
Another violin, player, microphone and room than the fitted ones: broad differences count, single dB do not.
"""
import sys
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent)]
import env, numpy as np, phrases, versus
SR = 44100; ED = [180, 280, 450, 700, 1100, 1800, 2800, 4200, 6300, 10000]
GROUPS = (("low, G string", 0, 62), ("middle, to B4", 62, 72), ("high, from C5", 72, 99))

def bands(y):
    w = np.hanning(len(y))[:, None]; f = np.fft.rfftfreq(len(y), 1 / SR); P = (np.abs(np.fft.rfft(y * w, axis=0)) ** 2).mean(1)
    t = P[(f > 180) & (f < 10000)].sum(); return [10 * np.log10(P[(f >= a) & (f < b)].sum() / t + 1e-9) for a, b in zip(ED, ED[1:])]

def moving(y, m):
    """How much each of harmonics 2-10 moves within the note beyond the note's own level, dB (sd, trend removed)."""
    f0 = 440 * 2 ** ((m - 69) / 12); N = 2048; h = 512; w = np.hanning(N)[:, None]
    if len(y) < N + 5 * h: return np.nan
    P = np.array([(np.abs(np.fft.rfft(y[i:i + N] * w, 8192, axis=0)) ** 2).mean(1) for i in range(0, len(y) - N, h)]); f = np.fft.rfftfreq(8192, 1 / SR)
    L = np.array([10 * np.log10(P[:, abs(f - k * f0) < f0 * .3].sum(1) + 1e-12) for k in range(2, 11) if k * f0 < 6000]); L = L - 10 * np.log10(P.sum(1) + 1e-12)
    t = np.arange(L.shape[1]); return float(np.mean([np.std(l - np.polyval(np.polyfit(t, l, 1), t)) for l in L]))

if __name__ == "__main__":
    real, ns, at, _ = versus.matched(sys.argv[1], sys.argv[2]); t0 = ns[0][0] - .1; end = ns[-1][1] + .3
    ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, m, v], [b - t0 - .004, 0, m])], key=lambda e: (e[0], e[1]))
    X = phrases.play([dict(events=ev, dur=end - t0, params={'violin': v}) for v in (0, 1)], sys.argv[3] if len(sys.argv) > 3 else None)
    print("share of energy by band, dB; from Hz " + " ".join(f"{e:5d}" for e in ED[:-1]) + " | harmonics move")
    for name, lo, hi in GROUPS:
        q = [n for n in ns if lo <= n[2] < hi and n[1] - n[0] > .14 and sum(o[0] < n[1] - .02 and o[1] > n[0] + .02 for o in ns) == 1]
        for who, x, off in (("solo violin", real, 0), ("model A", X[0], t0), ("model B", X[1], t0)):
            cut = [x[int((a - off + .04) * SR):int((b - off) * SR)] for a, b, *_ in q]
            print(f"{name:15s} n={len(q):3d} {who:12s} " + " ".join(f"{v:5.0f}" for v in np.median([bands(c) for c in cut], 0)) + f" | {np.nanmedian([moving(c, n[2]) for c, n in zip(cut, q)]):.1f}")
