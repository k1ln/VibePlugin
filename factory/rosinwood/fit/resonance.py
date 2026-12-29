"""What still sounds when the bow is off the string: recorded short strokes (the bow leaves) against the model.
Level after the loudest moment, dB: of the note's own overtones, and of everything between them (wood, other strings).
Notes an open string answers to (its octave, twelfth ..) are listed apart from the ones none answers to.
Usage: resonance.py [wasm]
"""
import sys
import env, numpy as np, data, phrases
SR = 44100; AT = (.1, .2, .3, .45, .6, .8, 1.0); N = 4410; NF = 16384; w = np.hanning(N); F = np.fft.rfftfreq(NF, 1 / SR)
OPEN = [data.hz(m) for m in (55, 62, 69, 76)]
def answers(m): return any(abs(1200 * np.log2(data.hz(m) / (k * o))) < 25 for o in OPEN for k in (1, 2, 3, 4))
def curve(x, m):
    x = x if x.ndim == 1 else x[:, 0]; e = np.convolve(x ** 2, np.ones(882) / 882, "same"); p = int(np.argmax(e)); f0 = data.hz(m); h = abs(F / f0 - np.round(F / f0)) * f0 < 22; h &= F > f0 * .5
    b = (F > 180) & (F < 5000); out = []
    for t in (0,) + AT:
        i = p + int(t * SR) - N // 2; y = x[max(0, i):i + N]
        if len(y) < N: out.append((np.nan, np.nan)); continue
        P = abs(np.fft.rfft(y * w, NF)) ** 2; out.append((P[h & b].sum(), P[~h & b].sum()))
    o = np.array(out); return 10 * np.log10(o[1:] / o[0].sum() + 1e-9)
if __name__ == "__main__":
    import collections
    W = sys.argv[1] if len(sys.argv) > 1 else None
    recs = [r for r in data.index() if r["style"] in ("spic", "pizz", "arco-spiccato", "pizz-normal", "arco-staccato", "arco-martele") and r["midi"] <= 88]
    num = {"spic": 4, "arco-spiccato": 4, "pizz": 7, "pizz-normal": 7, "arco-staccato": 5, "arco-martele": 6}; from harmonics import DYN
    jobs = [dict(events=[[.05, 1, r["midi"], DYN.get(r["dyn"], .7)], [.2, 0, r["midi"]]], dur=1.6, params={0: num[r["style"]], 'violin': int(r["set"] == "B"), 12: 0}) for r in recs]
    Y = phrases.play(jobs, W); G = collections.defaultdict(list)
    for r, y in zip(recs, Y): x = data.audio(r, stereo=True); G[r["set"], r["style"], answers(r["midi"])].append((curve(x, r["midi"]), curve(y, r["midi"])))
    print(" " * 38 + "overtones at " + " ".join(f"{1000 * a:4.0f}" for a in AT) + " ms | between them")
    for k, v in sorted(G.items()):
        for i, n in enumerate(("recorded", "model")):
            q = np.nanmedian([a[i] for a in v], 0); print(f"{k[0]} {k[1]:14s}{'open answers' if k[2] else 'none answers':14s}{n:9s}n={len(v):2d}  " + " ".join(f"{u:4.0f}" for u in q[:, 0]) + "  |  " + " ".join(f"{u:4.0f}" for u in q[:, 1]))
