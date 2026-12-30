"""How real violinists playing alone shape time and loudness over a score: what perform.py is set by.
Usage: timing.py <score.mid> <beats> <bpm,bpm..> <recording>... ; every recording must be ONE VIOLIN ALONE. Caches next to the recording (*.timing.json).
"""
import sys, os, json
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent)]
import env, numpy as np, data, versus
from concurrent.futures import ProcessPoolExecutor
SR = 44100; H = 220

def starts(m, ns):
    """The alignment is good to a frame of 23 ms; the start itself is where the new note's harmonics rise fastest."""
    W = 1764; w = np.hanning(W); out = []
    for i, (a, b, key, v) in enumerate(ns):
        if i and ns[i - 1][0] == a: out.append(out[-1]); continue
        lo = int((a - .07) * SR); n = 29; k = np.arange(n) * H + lo - W // 2; f0 = data.hz(key)
        if k[0] < 0 or k[-1] + W >= len(m): out.append(a); continue
        P = np.abs(np.fft.rfft(m[k[:, None] + np.arange(W)] * w, 8192, axis=1)); f = np.fft.rfftfreq(8192, 1 / SR)
        e = sum(np.log(P[:, abs(f - h * f0) < 18].max(1) + 1e-3 * P.max()) for h in (1, 2, 3)); d = e[4:] - e[:-4]
        j = int(np.argmax(d * np.exp(-((np.arange(len(d)) + 2 - 14) / 9.) ** 2))) + 2; out.append((lo + j * H) / SR)
    return out

def job(x):
    path, mid, beats, bpms = x; c = path + ".timing.json"
    if os.path.exists(c): return path, json.load(open(c))
    versus.BEATS = beats; versus.BPMS = bpms; real, ns, at, cost = versus.matched(path, mid); m = real.mean(1); s = starts(m, ns); q = versus.score(mid)
    e = lambda a, b: float(10 * np.log10((m[int(a * SR):max(int(b * SR), int(a * SR) + 1500)] ** 2).mean() + 1e-12))
    r = dict(cost=float(cost), notes=[(float(o[0]), float(o[1] - o[0]), o[2], float(t), e(t + .02, n[1] - .01), float(n[1])) for o, n, t in zip(q, ns, s)]); json.dump(r, open(c, "w")); return path, r

def curve(r, step, beats):
    """seconds at every step of the score (only where a note starts), then the length of each step against the local tempo"""
    n = {}; [n.setdefault(round(o[0], 3), o[3]) for o in r["notes"]]; k = np.array(sorted(n)); t = np.array([n[x] for x in k]); return np.interp(np.arange(0, beats + 1e-6, step), k, t)
def level(r, step, beats):
    b = np.array([o[0] for o in r["notes"]]); v = np.array([o[4] for o in r["notes"]]); return np.array([v[(b >= x - 1e-6) & (b < x + step - 1e-6)].mean() if ((b >= x - 1e-6) & (b < x + step - 1e-6)).any() else np.nan for x in np.arange(0, beats, step)])
smooth = lambda x, n: np.convolve(np.pad(x, n, mode="edge"), np.hanning(2 * n + 1) / np.hanning(2 * n + 1).sum(), "valid")

if __name__ == "__main__":
    mid, beats, bpms = sys.argv[1], int(sys.argv[2]), tuple(int(v) for v in sys.argv[3].split(","))
    with ProcessPoolExecutor(5) as ex: R = [(Path(p).stem[:26], r) for p, r in ex.map(job, [(p, mid, beats, bpms) for p in sys.argv[4:]])]
    T, V = [], []
    print(f"{'':27s} fit   beat s | tempo sd %  slow part  beat to beat | last beat | 16ths of a beat, length %      | loudness sd dB  slow part")
    for name, r in R:
        c = np.maximum(np.diff(curve(r, 1, beats)), .05); l = np.log(c / np.median(c)); s = smooth(l[:-1], 3); v = level(r, 1, beats); v = np.interp(np.arange(len(v)), np.where(np.isfinite(v))[0], v[np.isfinite(v)]); vs = smooth(v, 3)
        x = np.diff(curve(r, .25, beats)).reshape(-1, 4); x = np.nanmedian(x / np.maximum(x.mean(1, keepdims=True), .05), 0) * 100
        print(f"{name:27s} {r['cost']:.3f}  {np.median(c):.2f} | {100*l[:-1].std():6.1f} {100*s.std():10.1f} {100*(l[:-1]-s).std():11.1f}   | {100*l[-1]:+6.0f} %  | " + " ".join(f"{q:5.1f}" for q in x) + f"        | {v.std():6.1f} {vs.std():12.1f}")
        T.append(l[:-1]); V.append(v[:-1] - v.mean())
    T, V = np.array(T), np.array(V); up = np.triu_indices(len(T), 1)
    if len(T) > 1: print("players agree (mean correlation): tempo %.2f, loudness %.2f" % (np.corrcoef(T)[up].mean(), np.corrcoef(V)[up].mean()))
    print("tempo with loudness, within a player:", " ".join(f"{-np.corrcoef(t, v)[0, 1]:+.2f}" for t, v in zip(T, V)))
    p = np.array([np.mean([n[2] for n in R[0][1]["notes"] if b <= n[0] < b + 1] or [np.nan]) for b in range(beats - 1)]); ok = np.isfinite(p)
    print("loudness with pitch:", " ".join(f"{np.corrcoef(p[ok], v[ok])[0, 1]:+.2f} ({np.polyfit(p[ok], v[ok], 1)[0]:+.2f} dB/semitone)" for v in V))
    print("everybody's beat length, % longer than usual, four beats a bar:"); a = 100 * np.median(T, 0); b = np.median(V, 0)
    for k in range(0, beats - 1, 4): print(f"  bar {k // 4 + 1:2d}  " + " ".join(f"{x:+5.0f}" for x in a[k:k + 4]) + "   dB " + " ".join(f"{x:+5.1f}" for x in b[k:k + 4]))
    # what they lean on: note by note, length against the local tempo and loudness against the neighbours
    F, A, B = [], [], []
    for name, r in R:
        n = [o for i, o in enumerate(r["notes"]) if i == 0 or o[0] != r["notes"][i - 1][0]]; b = np.array([o[0] for o in n]); t = np.array([o[3] for o in n]); k = np.array([o[2] for o in n]); v = np.array([o[4] for o in n])
        d = np.diff(b); c = np.diff(t); good = (c > .03) & (d > .1); lt = np.log(np.maximum(c, .03) / d); w = 6
        for i in range(w, len(d) - w):
            if not good[i]: continue
            near = [j for j in range(i - w, i + w + 1) if good[j] and j != i]; f = b[i] % 1
            F.append([1, np.log2(d[i] / np.mean(d[near])), b[i] % 4 == 0, f == 0, f == .5, np.clip(k[i] - np.mean(k[near]), -9, 9), k[i] > max(k[i - 1], k[i + 1]), min(abs(k[i + 1] - k[i]), 12) / 12, np.sign(k[i] - k[i - 1])]); A.append(lt[i] - np.median(lt[near])); B.append(v[i] - np.mean(v[near]))
    F, A, B = np.array(F, float), np.array(A), np.array(B); ok = abs(A) < .8; names = "base,longer note (octave),first of bar,on the beat,on the half,higher by a semitone,top note,leap of an octave after it,coming up".split(",")
    P = np.linalg.lstsq(F[ok], 100 * A[ok], rcond=None)[0]; Q = np.linalg.lstsq(F[ok], B[ok], rcond=None)[0]
    for x, a, b in zip(names, P, Q): print(f"  {x:28s} {a:+6.1f} % longer  {b:+5.2f} dB")
    print("  left over: %.0f %%, %.1f dB" % (100 * (A[ok] - F[ok] @ P / 100).std(), (B[ok] - F[ok] @ Q).std()))
