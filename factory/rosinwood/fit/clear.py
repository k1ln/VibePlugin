"""How clearly notes stand apart: what is left of the old note once the next one sounds, and the dip between them.
Usage: clear.py <recording> <score.mid> [DIR of Cremona, see fit/cremona.mjs]
"""
import sys
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent)]
import env, numpy as np, data, phrases, versus
from cremona import cremona, events
SR = 44100; W = int(.06 * SR); w = np.hanning(W)[:, None]; F = np.fft.rfftfreq(16384, 1 / SR)
AT = (.03, .06, .1, .15)  # middle of the window, seconds after the new note begins
def spec(x, t):
    i = int(t * SR) - W // 2; return (np.abs(np.fft.rfft(x[i:i + W] * w, 16384, axis=0)) ** 2).mean(1)
def measure(x, ns, off):
    left, dip = [], []
    for p, n in zip(ns, ns[1:]):
        if n[0] - p[1] > .03 or n[1] - n[0] < .2 or p[1] - p[0] < .15 or abs(n[2] - p[2]) < 1 or n[0] - p[0] < .15: continue
        a, b = data.hz(p[2]), data.hz(n[2]); t = n[0] - off
        ks = [k * a for k in range(1, 9) if k * a < 4000 and min(abs(k * a - j * b) for j in range(1, 20)) > 60]
        if len(ks) < 2: continue
        e = lambda s: sum(s[abs(F - f) < 15].max() for f in ks)
        # the recording's note starts come from an alignment: take the change where the new note overtakes the old
        old = e(spec(x, t - .07)); new = lambda s: sum(s[abs(F - j * b) < 15].max() for j in range(1, 6))
        g = [t + d for d in np.arange(-.05, .061, .005)]; r = [abs(np.log(e(spec(x, u)) / new(spec(x, u)))) for u in g]; c = g[int(np.argmin(r))]
        left.append([10 * np.log10(e(spec(x, c + d)) / old) for d in AT])
        v = np.array([10 * np.log10((x[int((c + d) * SR):int((c + d + .01) * SR)] ** 2).mean() + 1e-12) for d in np.arange(-.08, .13, .005)]); dip.append(min(np.median(v[:8]), np.median(v[-12:])) - v[6:26].min())
    return np.median(left, 0), np.percentile(left, 75, axis=0), np.median(dip), len(dip)
if __name__ == "__main__":
    real, ns, at, _ = versus.matched(sys.argv[1], sys.argv[2]); t0 = ns[0][0] - .1; end = ns[-1][1] + .3; ev = events([[a - t0, b - t0, m, v] for a, b, m, v in ns])
    V = [("as it opens", {}), ("hall 0", {12: 0})]
    X = phrases.play([dict(events=ev, dur=end - t0, params={'violin': v, **p}) for v in (0, 1) for _, p in V])
    rows = [("real violin", real, 0)] + ([("Cremona", cremona(sys.argv[3], [dict(notes=[[a - t0, b - t0, m, v] for a, b, m, v in ns], dur=end - t0)])[0], t0)] if len(sys.argv) > 3 else []) + [("AB"[i // len(V)] + " " + V[i % len(V)][0], x, t0) for i, x in enumerate(X)]
    print("old note left, dB, " + " ".join(f"{1000 * a:.0f}" for a in AT) + " ms after the change (upper quarter) | dip between notes dB")
    for name, x, off in rows:
        a, b, d, n = measure(x, ns, off); print(f"{name:24s}" + " ".join(f"{q:5.0f}" for q in a) + "  (" + " ".join(f"{q:4.0f}" for q in b) + f") | {d:4.1f}  n={n}")
