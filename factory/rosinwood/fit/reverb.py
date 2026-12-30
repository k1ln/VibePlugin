"""How much room is in a solo recording against the model playing the same notes: how far a note has sunk 60 to 600 ms after the player has left it, while others sound.
    python3 fit/reverb.py <recording> <score.mid> <quarters> <bpm,bpm>"""
import sys, json; from pathlib import Path; H = Path(__file__).resolve().parent; sys.path[:0] = [str(H.parent), str(H)]
import env, numpy as np, versus as V, phrases
from concurrent.futures import ThreadPoolExecutor
SR = 44100; HOP = 441; WIN = 4096; AT = (6, 10, 15, 20, 30, 40, 60)
def bank(x):
    w = np.hanning(WIN); f = np.fft.rfftfreq(WIN, 1 / SR); k = np.clip(np.round(69 + 12 * np.log2(np.maximum(f, 20) / 440)).astype(int), 0, 127); M = np.zeros((128, len(f))); M[k, np.arange(len(f))] = 1; m = x if x.ndim == 2 else x[:, None]
    return np.array([M @ (np.abs(np.fft.rfft(m[i:i + WIN] * w[:, None], axis=0)) ** 2).mean(1) for i in range(0, len(m) - WIN, HOP)])
def sunk(x, ns, off=0.):
    B = 10 * np.log10(bank(x) + 1e-12); fr = lambda t: int((t + off - WIN / 2 / SR) * SR / HOP); R = {d: {0: [], 1: []} for d in AT}
    for i, (a, b, m, _) in enumerate(ns):
        for h in (0, 12, 19, 24):
            k = m + h
            if not 55 <= k < 108 or b - a < .1: continue
            # until something sounds there again
            stop = min([c for c, d, q, _ in ns if c > a + .01 and any(abs(q + g - k) <= 1 for g in (0, 12, 19, 24, 28, 31, 34, 36))] + [b + 1.]); at = fr(b); lo = fr(a + .6 * (b - a))
            if at <= lo: at = lo + 1
            if at + 2 >= len(B) or lo < 0: continue
            top = B[lo:at + 1, k].max()
            if top < np.percentile(B[:, 50:100].max(1), 50) - 25: continue
            for d in AT:
                if b + d / 100 + .04 < stop and at + d < len(B): R[d][int(k >= 79)].append(B[at + d, k] - top)
    return np.array([[np.median(R[d][j]) if len(R[d][j]) > 5 else np.nan for d in AT] for j in (0, 1)]), [len(R[d][0]) for d in AT]
if __name__ == "__main__":
    rec, mid, beats, bpms = sys.argv[1:5]; V.BEATS, V.BPMS = int(beats), tuple(map(int, bpms.split(","))); real, ns, at, c = V.matched(rec, mid); t0 = ns[0][0] - .1
    ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, m, v], [b - t0 - .004, 0, m])], key=lambda e: (e[0], e[1])); dur = ns[-1][1] + 1 - t0; nn = [[a - t0, b - t0, m, v] for a, b, m, v in ns]
    r, count = sunk(real, ns); print("ms after the note     ", *["%6d" % (10 * d) for d in AT], "  low | the same, above G5", " notes", count); say = lambda n, z: print("%-22s" % n, *["%6.1f" % v for v in z[0]], " | ", *["%6.1f" % v for v in z[1]], "" if z is r else "  apart %.1f dB" % np.nanmean(abs(z - r)[:, 1:]), flush=True); say("real", r)
    G = [(0, .3, .4), (.5, .3, .4), (.7, .3, .4), (.7, .45, .4), (.7, .6, .4), (.85, .45, .4), (.85, .6, .4), (.85, .6, .7), (1, .45, .4), (1, .6, .4), (1, .75, .4)]
    with ThreadPoolExecutor(5) as ex:
        for g, x in zip(G, ex.map(lambda g: phrases.play([dict(events=ev, dur=dur, params={12: g[0], 21: g[1], 22: g[2]})])[0], G)): say("hall %.2f length %.2f damping %.1f" % g, sunk(x, nn)[0])
