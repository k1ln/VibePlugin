"""Harmonic by harmonic: held notes of the recordings against the model, dB of the whole note (both channels' power).
Usage: harmonics.py [lowest] [highest] [wasm]
"""
import sys
import env, numpy as np, data
from phrases import play, SR
DYN = {"p": .3, "f": .8, "piano": .3, "mezzo-piano": .45, "mezzo-forte": .6, "forte": .8, "pianissimo": .15, "fortissimo": .95}

def partials(x, f0, n):
    x = x if x.ndim == 2 else x[:, None]; w = np.hanning(len(x))[:, None]; f = np.fft.rfftfreq(len(x), 1 / SR)
    P = (np.abs(np.fft.rfft(x * w, axis=0)) ** 2).mean(1); tot = P[f > 90].sum()
    return np.array([10 * np.log10(P[abs(f - k * f0) < f0 * .3].sum() / tot + 1e-9) for k in range(1, n + 1)])

if __name__ == "__main__":
    lo, hi = int(sys.argv[1]) if len(sys.argv) > 1 else 55, int(sys.argv[2]) if len(sys.argv) > 2 else 64
    recs = [r for r in data.index() if lo <= r["midi"] <= hi and ((r["set"] == "A" and r["style"] == "sus") or (r["set"] == "B" and r["style"] == "arco-normal" and r["take"] in ("1", "15")))]
    X = play([dict(events=[[0, 1, r["midi"], DYN[r["dyn"]]]], dur=1.6, params={'violin': int(r["set"] == "B"), 12: .5}) for r in recs], sys.argv[3] if len(sys.argv) > 3 else None)
    seen = {}
    for r, y in zip(recs, X):
        x = data.audio(r, stereo=True); n = len(x); x = x[int(.25 * n):int(.75 * n)][:SR * 2]
        g, a = data.f0_track(x if x.ndim == 1 else x.mean(1), data.hz(r["midi"])); f0 = float(np.median(g[a < .3])) if (a < .3).any() else data.hz(r["midi"])
        seen.setdefault((r["set"], r["midi"]), []).append((partials(x, f0, 16), partials(y[SR // 2:], data.hz(r["midi"]), 16)))
    err = {}
    for (s, m), v in sorted(seen.items()):
        R, M = np.mean([a for a, _ in v], 0), np.mean([b for _, b in v], 0); err.setdefault(s, []).append(M - R)
        print(f"{s}{m} recorded " + " ".join(f"{q:4.0f}" for q in R) + f"  n={len(v)}\n    model    " + " ".join(f"{q:4.0f}" for q in M))
    for s, e in err.items(): print(f"{s} model minus recorded, mean " + " ".join(f"{q:+4.0f}" for q in np.mean(e, 0)) + f" | mean size {np.abs(e).mean():.1f} dB")
