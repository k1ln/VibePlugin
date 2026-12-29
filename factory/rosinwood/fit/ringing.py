"""Does a string ring on after the bow has left it? What is left of the old note, split by whether the next note is on
the same string (the finger moves: it must stop) or on another one (it may ring), and whether the old note was an open string.
Usage: ringing.py <recording> <score.mid> [beats bpm] [wasm]     (one violin alone; strings as the engine picks them)
"""
import sys
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent)]
import env, numpy as np, data, phrases, versus
SR = 44100; W = int(.06 * SR); w = np.hanning(W)[:, None]; F = np.fft.rfftfreq(16384, 1 / SR); AT = (.05, .1, .15, .2, .3)
OPEN = (55, 62, 69, 76)
string = lambda m: max([i for i, o in enumerate(OPEN) if m >= o - .4] or [0])
def spec(x, t): i = int(t * SR) - W // 2; return (np.abs(np.fft.rfft(x[i:i + W] * w, 16384, axis=0)) ** 2).mean(1)
def study(x, ns, off):
    G = {}
    for i, p in enumerate(ns[:-1]):
        n = ns[i + 1]
        if n[0] - p[1] > .03 or p[1] - p[0] < .1 or abs(n[2] - p[2]) < 1 or n[0] - p[0] < .1: continue
        # only while none of the following notes shares an overtone with the old one, and its string is not played again
        a = data.hz(p[2]); t = n[0] - off; row = []
        old = None
        for d in (-.05,) + AT:
            on = [q for q in ns[i + 1:i + 7] if q[0] - off < t + d + .03]
            if d > 0 and string(n[2]) != string(p[2]) and any(string(q[2]) == string(p[2]) for q in on): row.append(np.nan); continue
            ks = [k * a for k in range(1, 9) if k * a < 4000 and all(abs(k * a - j * data.hz(q[2])) > 55 for q in ns[i + 1:i + 7] if q[0] - off < t + .34 for j in range(1, 20))]
            if len(ks) < 2: break
            e = sum(spec(x, t + d)[abs(F - f) < 14].max() for f in ks)
            if d < 0: old = e
            else: row.append(10 * np.log10(e / old))
        if len(row) == len(AT): G.setdefault(("same string" if string(n[2]) == string(p[2]) else "crosses, open" if p[2] in OPEN else "crosses, fingered"), []).append(row)
    return G
if __name__ == "__main__":
    if len(sys.argv) > 4: versus.BEATS, versus.BPMS = int(sys.argv[3]), (int(sys.argv[4]),)
    real, ns, at, _ = versus.matched(sys.argv[1], sys.argv[2]); t0 = ns[0][0] - .1; end = ns[-1][1] + .5
    ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, m, v], [b - t0 - .004, 0, m])], key=lambda e: (e[0], e[1]))
    X = phrases.play([dict(events=ev, dur=end - t0, params=p) for p in ({'violin': 0}, {'violin': 0, 12: 0}, {'violin': 1})], sys.argv[5] if len(sys.argv) > 5 else None)
    print("old note left, dB, " + " ".join(f"{1000 * a:.0f}" for a in AT) + " ms after the change")
    for who, x, o in (("real", real, 0), ("A", X[0], t0), ("A no hall", X[1], t0), ("B", X[2], t0)):
        for k, v in sorted(study(x, ns, o).items()): print(f"{who:10s}{k:20s}" + " ".join(f"{q:5.0f}" for q in np.nanmedian(v, 0)) + f"   n={len(v)}")
