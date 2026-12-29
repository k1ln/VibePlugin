"""What gives a machine away: how unlike each other and how unsteady the notes of a violinist playing alone are, against ours.
Usage: lifelike.py <recording> <score.mid> [beats in the half] [bpm,bpm..] [wasm]
Recordings must be of one violin alone. Notes are cut at the player's own times (versus.py).
"""
import sys
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent)]
import env, numpy as np, data, phrases, versus
SR = 44100; NF = 8192; F = np.fft.rfftfreq(NF, 1 / SR)

def pitch(P, f0):
    """cents off f0 from the peaks of harmonics 1-4"""
    c, w = [], []
    for k in (1, 2, 3, 4):
        b = np.where(abs(F - k * f0) < k * f0 * .028)[0]; i = b[np.argmax(P[b])]
        if i in (b[0], b[-1]): continue
        l, m, r = np.log(P[i - 1:i + 2] + 1e-20); d = .5 * (l - r) / (l - 2 * m + r); c.append(1200 * np.log2((i + d) * SR / NF / (k * f0))); w.append(P[i])
    return np.average(c, weights=w) if c else np.nan

def note(y, m):
    f0 = data.hz(m); n = len(y); w = np.hanning(n)[:, None]; P = (np.abs(np.fft.rfft(y * w, NF, axis=0)) ** 2).mean(1)
    K = int(min(16, 9000 / f0)); H = np.array([P[abs(F - k * f0) < max(35, .1 * f0)].sum() for k in range(1, K + 1)])
    tot = P[(F > 180) & (F < 10000)].sum(); out = {}
    out["harm"] = 10 * np.log10(H / H.sum() + 1e-6)
    for nm, a, b in (("gap1-3k", 1000, 3000), ("gap3-6k", 3000, 6000), ("gap6-10k", 6000, 10000)):
        s = (F > a) & (F < b); x = F / f0 % 1; mid = s & (x > .35) & (x < .65); out[nm] = 10 * np.log10(P[mid].mean() / (P[s].mean() + 1e-20) + 1e-9)
    out["cents"] = pitch(P, f0)
    e = 10 * np.log10(np.array([(y[i:i + 441] ** 2).mean() for i in range(0, n - 441, 220)]) + 1e-12); out["swell"] = e.std(); out["peak at"] = np.argmax(e) / len(e)
    h = n // 2; g = np.hanning(h)[:, None]; A, B = [(np.abs(np.fft.rfft(z * g, NF, axis=0)) ** 2).mean(1) for z in (y[:h], y[-h:])]
    q = lambda Q: np.array([10 * np.log10(Q[abs(F - k * f0) < max(35, .1 * f0)].sum() + 1e-12) for k in range(1, min(K, 9) + 1)])
    d = q(B) - q(A); out["colour moves"] = (d - d.mean()).std(); out["pitch moves"] = pitch(B, f0) - pitch(A, f0); out["level"] = 10 * np.log10(P.sum() + 1e-12)
    return out

def study(x, ns, off, lo, hi, longest=.6):
    N = [(n, note(x[int((n[0] - off + .025) * SR):int((n[1] - off) * SR)], n[2])) for n in ns if lo <= n[2] < hi and .09 < n[1] - n[0] < longest and sum(o[0] < n[1] - .02 and o[1] > n[0] + .02 for o in ns) == 1]
    by = {}
    for n, r in N: by.setdefault(n[2], []).append(r)
    spread = lambda f: np.sqrt(np.nanmean([np.nanvar([f(r) for r in v], axis=0, ddof=1) for v in by.values() if len(v) > 3], axis=0))
    med = lambda k: np.nanmedian([r[k] for _, r in N])
    s = spread(lambda r: np.pad(r["harm"][:8], (0, max(0, 8 - len(r["harm"]))), constant_values=np.nan))
    return dict(n=len(N), **{"same note, colour": np.nanmean(np.atleast_1d(s)[1:]) if np.ndim(s) else np.nan, "same note, pitch": float(np.median([1.48 * np.median(abs(np.array(c) - np.median(c))) for c in ([r["cents"] for r in v if np.isfinite(r["cents"])] for v in by.values()) if len(c) > 3] or [np.nan])), "pitch moves": np.nanmedian([abs(r["pitch moves"]) for _, r in N]), **{k: med(k) for k in ("swell", "peak at", "colour moves", "gap1-3k", "gap3-6k", "gap6-10k")}})

if __name__ == "__main__":
    if len(sys.argv) > 3: versus.BEATS = int(sys.argv[3])
    if len(sys.argv) > 4: versus.BPMS = tuple(int(v) for v in sys.argv[4].split(","))
    real, ns, at, cost = versus.matched(sys.argv[1], sys.argv[2]); t0 = ns[0][0] - .1; end = ns[-1][1] + .3; W = sys.argv[5] if len(sys.argv) > 5 else None
    ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, m, v], [b - t0 - .004, 0, m])], key=lambda e: (e[0], e[1]))
    # the control: the model heard in a room like the recording's and cut as inexactly as the recording is
    X = phrases.play([dict(events=ev, dur=end - t0, params=p) for p in ({'violin': 0}, {'violin': 1}, {'violin': 0, 12: .75, 21: .5})], W)
    rng = np.random.default_rng(1); blur = [[a + rng.normal(0, .02), b + rng.normal(0, .02), m, v] for a, b, m, v in ns]
    print(f"alignment mismatch {cost:.3f}; median note {np.median([n[1]-n[0] for n in ns])*1000:.0f} ms")
    for name, lo, hi in (("low, to C#4", 0, 62), ("middle, to B4", 62, 72), ("high", 72, 99)):
        R = [study(x, ns, o, lo, hi) for x, o, ns in ((real, 0, ns), (X[2], t0, blur), (X[0], t0, ns), (X[1], t0, ns))]
        print(f"\n{name}  n={R[0]['n']}" + "".join(f"{k:>18s}" for k in list(R[0])[1:]))
        for who, r in zip(("real", "A blurred cuts", "A", "B"), R): print(f"  {who:18s}" + "".join(f"{v:18.2f}" for v in list(r.values())[1:]))
