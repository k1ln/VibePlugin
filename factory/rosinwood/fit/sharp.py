"""Is the real violin sharper? Pitch (cents against A = 440) and brightness, note by note: solo Bach, the samples, both violins.
Usage: sharp.py <recording> <score.mid>
"""
import sys
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent)]
import env, numpy as np, data, phrases, versus
SR = 44100
def cents(y, m):
    g, a = data.f0_track(y.mean(1) if y.ndim == 2 else y, data.hz(m)); g = g[a < .2]
    return 1200 * np.log2(np.median(g) / data.hz(m)) if len(g) > 3 else np.nan
def bright(y):
    """centre of gravity in Hz, and the share above 2 kHz in dB"""
    y = y if y.ndim == 2 else y[:, None]; f = np.fft.rfftfreq(len(y), 1 / SR); p = (np.abs(np.fft.rfft(y * np.hanning(len(y))[:, None], axis=0)) ** 2).mean(1); k = (f > 180) & (f < 12000)
    return (f * p)[k].sum() / p[k].sum(), 10 * np.log10(p[k & (f > 2000)].sum() / p[k].sum())
G = (("low", 0, 62), ("middle", 62, 72), ("high", 72, 99))
real, ns, at, _ = versus.matched(sys.argv[1], sys.argv[2]); t0 = ns[0][0] - .1; end = ns[-1][1] + .3
ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, m, v], [b - t0 - .004, 0, m])], key=lambda e: (e[0], e[1]))
X = phrases.play([dict(events=ev, dur=end - t0, params={'violin': v, 12: 0}) for v in (0, 1)])
print("solo Bach              pitch cents (middle half) | centre Hz | above 2 kHz dB")
for name, lo, hi in G:
    q = [n for n in ns if lo <= n[2] < hi and n[1] - n[0] > .2 and sum(o[0] < n[1] - .02 and o[1] > n[0] + .02 for o in ns) == 1]
    for who, x, off in (("real violin", real, 0), ("violin A", X[0], t0), ("violin B", X[1], t0)):
        cut = [x[int((a - off + .05) * SR):int((b - off) * SR)] for a, b, *_ in q]; c = np.array([cents(y, n[2]) for y, n in zip(cut, q)]); b = np.array([bright(y) for y in cut])
        print(f"  {name:7s}{who:12s} {np.nanmedian(c):+6.1f} ({np.nanpercentile(c, 25):+.0f} to {np.nanpercentile(c, 75):+.0f}) | {np.median(b[:, 0]):5.0f} | {np.median(b[:, 1]):6.1f}   n={len(q)}")
DYN = {"p": .3, "f": .8}
for v, (s, st) in enumerate((("A", "sus"), ("B", "arco-normal"))):
    use = [r for r in data.index() if r["set"] == s and r["style"] == st and 55 <= r["midi"] <= 90 and (s == "A" or r["take"] in ("1", "15"))]
    Y = phrases.play([dict(events=[[0, 1, r["midi"], DYN.get(r["dyn"], .55)]], dur=1.6, params={'violin': v, 12: 0}) for r in use]); print(f"samples of violin {s}")
    for name, lo, hi in G:
        P = []
        for r, y in zip(use, Y):
            if not lo <= r["midi"] < hi: continue
            x = data.audio(r, stereo=True); n = len(x); x = x[int(.3 * n):int(.7 * n)][:SR]; y = y[SR // 2:]
            P.append([cents(x, r["midi"]), cents(y, r["midi"]), *bright(x), *bright(y)])
        if P: q = np.nanmedian(P, 0); print(f"  {name:7s} n={len(P):3d} pitch: sample {q[0]:+.1f}, model {q[1]:+.1f} | centre: {q[2]:.0f}, {q[4]:.0f} Hz | above 2 kHz: {q[3]:.1f}, {q[5]:.1f} dB")
