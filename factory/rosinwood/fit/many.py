"""The model among many violinists playing alone: is it inside the range of real violins, measure by measure?
Usage: many.py <folder of recordings> [score.mid timing-recording]... ; every recording must be ONE VIOLIN ALONE.
Notes are found from the pitch track, in the recordings and in the model alike, so both get the same treatment.
"""
import sys, os, json
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parent.parent)]
import env, numpy as np, data, lifelike, solo
from concurrent.futures import ProcessPoolExecutor
SR = 44100; HOP = 441

def track(m, hi=240):
    """YIN over the violin's range (hi=720: the cello's): midi pitch and aperiodicity every 10 ms."""
    w, lo = 1400, 17; n = (len(m) - w - hi) // HOP; f = np.zeros(n); ap = np.ones(n); N = 4096
    for a in range(0, n, 512):
        k = np.arange(a, min(n, a + 512)); I = k[:, None] * HOP + np.arange(w + hi); s = m[I]
        r = np.fft.irfft(np.conj(np.fft.rfft(s[:, :w], N)) * np.fft.rfft(s, N))[:, :hi]; c = np.concatenate([np.zeros((len(k), 1)), np.cumsum(s * s, 1)], 1); t = np.arange(hi)
        d = c[:, [w]] + c[:, t + w] - c[:, t] - 2 * r; d[:, 0] = 0; cm = np.ones_like(d); cm[:, 1:] = d[:, 1:] * t[1:] / (np.cumsum(d[:, 1:], 1) + 1e-12)
        for j, q in enumerate(cm):
            low = np.where(q[lo:hi - 1] < .15)[0]
            i = lo + low[0] if len(low) else lo + int(np.argmin(q[lo:hi - 1]))
            while i + 1 < hi - 1 and q[i + 1] < q[i]: i += 1
            y0, y1, y2 = q[i - 1], q[i], q[i + 1]; den = y0 - 2 * y1 + y2
            f[a + j] = SR / (i + (.5 * (y0 - y2) / den if abs(den) > 1e-9 else 0)); ap[a + j] = y1
    return 69 + 12 * np.log2(np.maximum(f, 60) / 440), ap

def notes(p, ap):
    """Runs of one pitch: (first, last frame, midi)."""
    out = []; i = 0
    while i < len(p):
        if ap[i] > .2: i += 1; continue
        j = i + 1; c = p[i]
        while j < len(p) and ap[j] < .25 and abs(p[j] - c) < .6: c = np.median(p[i:j + 1][-30:]); j += 1
        if j - i >= 8: out.append((i, j, float(np.median(p[i:j]))))
        i = j
    return out

def measure(x):
    x = x if x.ndim == 2 else np.repeat(x[:, None], 2, 1); m = x.mean(1); p, ap = track(m); N = notes(p, ap); R = {}; add = lambda k, v: R.setdefault(k, []).append(v)
    same = {}; lev = []
    for i, (a, b, q) in enumerate(N):
        y = x[a * HOP + 500:b * HOP + 500]; dur = (b - a) / 100
        if len(y) < 3500: continue
        r = lifelike.note(y[:int(.6 * SR)], q); reg = "low" if q < 62 else "mid" if q < 72 else "high"; lev.append(r["level"] - 10 * np.log10(len(y[:int(.6 * SR)])))
        for k, v in zip(solo.ED, solo.bands(y)): add(f"{reg} {k}", v)
        size = "quick" if dur < .22 else "slow"
        for k in ("swell", "colour moves", "gap1-3k", "gap3-6k"): add(f"{size} {k}", r[k])
        add(f"{size} pitch moves", abs(r["pitch moves"]))
        same.setdefault(round(q), []).append((np.pad(r["harm"][:8], (0, max(0, 8 - len(r["harm"]))), constant_values=np.nan), 100 * (q - round(q))))
        if dur > .45:
            c = 100 * (p[a + 12:b - 4] - q); c = c - np.polyval(np.polyfit(np.arange(len(c)), c, 2), np.arange(len(c))); F = np.abs(np.fft.rfft(c * np.hanning(len(c)), 1024)); fr = np.fft.rfftfreq(1024, .01); s = (fr > 3.5) & (fr < 9)
            add("vibrato cents rms", c.std()); add("vibrato share", F[s].max() / (F.max() + 1e-9)); add("vibrato rate", fr[s][np.argmax(F[s])])
            e = 10 * np.log10(np.convolve((y ** 2).mean(1), np.ones(882) / 882, "same")[::441] + 1e-12)[4:-4]; add("long note level sd", e.std())
        if i + 1 < len(N):
            gap = (N[i + 1][0] - b) / 100
            if gap < .12:
                z = (x[max(0, (b - 6)) * HOP:(N[i + 1][0] + 8) * HOP + 700] ** 2).mean(1); e = 10 * np.log10(np.convolve(z, np.ones(441) / 441, "valid")[::110] + 1e-12); k = len(e) // 3; add("dip between notes", min(e[:k].max(), e[-k:].max()) - e.min())
    out = {k: float(np.nanmedian(v)) for k, v in R.items() if len(v) > 5}
    v = [q for q in same.values() if len(q) > 4]
    out["same note: colour"] = float(np.nanmean([np.nanmean(np.nanstd([h for h, _ in q], 0, ddof=1)[1:]) for q in v])); out["same note: pitch"] = float(np.median([1.48 * np.median(abs(np.array([c for _, c in q]) - np.median([c for _, c in q]))) for q in v]))
    out["note levels sd"] = float(np.std(lev)); out["notes"] = len(N)
    P = 0; w = np.hanning(8192)[:, None]
    for i in range(0, len(x) - 8192, 8192): P = P + (np.abs(np.fft.rfft(x[i:i + 8192] * w, axis=0)) ** 2).mean(1)
    f = np.fft.rfftfreq(8192, 1 / SR); out["reaches kHz"] = float(f[np.where(np.cumsum(P[f > 3000]) < .999 * P[f > 3000].sum())[0][-1] + (f <= 3000).sum()] / 1000)
    return out

def job(a): name, path, t0, t1 = a; x = data.load(path, stereo=True); return name, measure(x[int(t0 * SR):int(t1 * SR)])

def table(real, model):
    keys = [k for k in next(iter(model.values())) if k in next(iter(real.values()))]
    print(f"{'':24s}" + "".join(f"{n[:9]:>10s}" for n in real) + "  |   median   " + "".join(f"{n:>9s}" for n in model))
    for k in keys:
        v = np.array([r.get(k, np.nan) for r in real.values()]); lo, md, hi = np.nanpercentile(v, [15, 50, 85]) if np.isfinite(v).any() else (np.nan,) * 3
        print(f"{k:24s}" + "".join(f"{u:10.1f}" for u in v) + f"  | {md:8.1f}   " + "".join(f"{(m.get(k, np.nan)):8.1f}" + ("-" if m.get(k, md) < lo - .02 else "+" if m.get(k, md) > hi + .02 else " ") for m in model.values()))
