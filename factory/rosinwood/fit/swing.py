"""Momentum: what loudness, colour and pitch do inside the notes, the real player against the model with the same notes at the same times.
    python3 fit/swing.py <recording> <score.mid> <quarters> <bpm>   (KNOBS as in versus.py)"""
import sys; from pathlib import Path; H = Path(__file__).resolve().parent; sys.path[:0] = [str(H.parent), str(H)]
import env, numpy as np, versus as V, phrases
SR = 44100; HOP = 220
def curves(x):
    m = x if x.ndim == 2 else x[:, None]; w = np.hanning(1764); f = np.fft.rfftfreq(2048, 1 / SR); L, C = [], []
    for i in range(0, len(m) - 1764, HOP): p = (np.abs(np.fft.rfft(m[i:i + 1764] * w[:, None], 2048, axis=0)) ** 2).mean(1); L.append(p[(f > 180) & (f < 10000)].sum()); C.append(p[(f > 2000) & (f < 8000)].sum() / (p[(f > 180) & (f < 2000)].sum() + 1e-9))
    return 10 * np.log10(np.array(L) + 1e-9), 10 * np.log10(np.array(C) + 1e-9)
def look(x, ns, lo, hi):
    L, C = curves(x); A, B, M = [], [], []; fr = lambda t: (t * SR - 882) / HOP
    for a, b, *_ in ns:
        if not lo <= b - a < hi: continue
        g = np.linspace(fr(a) + 2, fr(b) - 1, 12)
        if g[0] < 0 or g[-1] >= len(L) - 1: continue
        A.append(np.interp(g, np.arange(len(L)), L)); B.append(np.interp(g, np.arange(len(C)), C)); M.append(A[-1].mean())
    A, B, M = map(np.array, (A, B, M)); a = A - A.mean(1, keepdims=True); b = B - B.mean(1, keepdims=True)
    return dict(n=len(A), shape=np.median(a, 0), each=np.median(np.ptp(a[:, 1:-1], axis=1)), differ=np.median((a - np.median(a, 0)).std(1)), colour=np.median(np.ptp(b[:, 1:-1], axis=1)), step=np.median(abs(np.diff(M))), peak=np.std(a[:, 1:-1].argmax(1) / 9.), follow=np.median([np.corrcoef(p, q)[0, 1] for p, q in zip(a, b)]))
def table(rows, ns, bounds=((.12, .25), (.25, .5), (.5, 9))):
    for lo, hi in bounds:
        print(f"notes of {lo}-{hi} s        loudness through the note, dB (12 points)                              | range  unlike  | colour range, follows loudness | next note differs | where the peak is, sd")
        for nm, x in rows:
            r = look(x, ns, lo, hi)
            if r["n"] > 5: print("  %-14s %3d " % (nm, r["n"]), *["%5.1f" % v for v in r["shape"]], " | %4.1f  %4.1f   | %5.1f  %5.2f   | %4.1f | %.2f" % (r["each"], r["differ"], r["colour"], r["follow"], r["step"], r["peak"]))
if __name__ == "__main__":
    rec, mid, beats, bpm = sys.argv[1:5]; V.BEATS, V.BPMS = int(beats), (int(bpm),); real, ns, at, _ = V.matched(rec, mid); t0 = ns[0][0] - .1
    ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, m, v], [b - t0 - .004, 0, m])], key=lambda e: (e[0], e[1])); x = phrases.play([dict(events=ev, dur=ns[-1][1] + .5 - t0, params=V.KNOBS)])[0]; table((("real", real[int(max(t0, 0) * SR):]), ("plugin", x)), [[a - t0, b - t0, m, v] for a, b, m, v in ns])
