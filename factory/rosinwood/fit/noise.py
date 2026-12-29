"""Bow noise and ring-out: the recordings against the model. Usage: noise.py [wasm]

noise: what lies between the harmonics of a held note, dB of the whole note per octave band, and how much it wanders in time.
ring:  how fast a note dies once the bow stops, per octave band.
"""
import sys, glob
import env, numpy as np, data
from phrases import play, SR
OCT = [(350, 700), (700, 1400), (1400, 2800), (2800, 5600), (5600, 11200)]

def between(x, f0, win=8192):
    """(frames, bands) dB of the energy away from every harmonic, against the frame's total."""
    x = x if x.ndim == 2 else x[:, None]; w = np.blackman(win); f = np.fft.rfftfreq(win, 1 / SR); out = []
    for i in range(0, len(x) - win, win // 4):
        p = (np.abs(np.fft.rfft(x[i:i + win] * w[:, None], axis=0)) ** 2).mean(1)
        h = f / f0; away = np.abs(h - np.round(h)) > .33
        row = []
        for a, b in OCT:
            k = (f >= a) & (f < b); s = k & away
            row.append(p[s].mean() * k.sum() if s.sum() > 2 else np.nan)
        out.append(10 * np.log10(np.array(row) / p[f > 100].sum() + 1e-14))
    return np.array(out)

def decay(x, t_end):
    """dB per second in each octave band over the 40..300 ms after t_end (nan when it runs into the noise)."""
    x = x if x.ndim == 2 else x[:, None]; hop, win = 441, 1764; w = np.hanning(win); f = np.fft.rfftfreq(win, 1 / SR); P = []
    for i in range(int(t_end * SR), len(x) - win, hop):
        p = (np.abs(np.fft.rfft(x[i:i + win] * w[:, None], axis=0)) ** 2).mean(1); P.append([p[(f >= a) & (f < b)].sum() for a, b in OCT])
    P = 10 * np.log10(np.array(P) + 1e-14); return P

if __name__ == "__main__":
    wasm = sys.argv[1] if len(sys.argv) > 1 else None
    f = lambda v: " ".join(f"{q:6.1f}" for q in v)
    recs = [r for r in data.index() if (r["set"] == "A" and r["style"] == "sus") or (r["set"] == "B" and r["style"] == "non-vibrato")]
    print("bow noise between the harmonics, dB of the note, per octave from 350 Hz | wander over time, dB")
    for s, v in (("A", 0), ("B", 1)):
        use = [r for r in recs if r["set"] == s and 60 <= r["midi"] <= 84]; jobs, R = [], []
        for r in use:
            x = data.audio(r, stereo=True); g = data.f0_track(x if x.ndim == 1 else x.mean(1), data.hz(r["midi"])); f0 = np.median(g[0][20:-20]) if len(g[0]) > 60 else data.hz(r["midi"])
            n = len(x); y = x[int(.2 * n):int(.8 * n)]
            if len(y) < 20000: continue
            b = between(y, f0); R.append((np.nanmedian(b, 0), np.nanstd(b, 0))); d = {"p": .3, "f": .8}.get(r["dyn"], .55)
            jobs.append((r["midi"], dict(events=[[0, 1, r["midi"], d]], dur=2.5, params={0: 1, 'violin': v, 12: .5})))
        M = [(np.nanmedian(b, 0), np.nanstd(b, 0)) for b in (between(x[22050:], data.hz(m)) for (m, _), x in zip(jobs, play([j for _, j in jobs], wasm)))]
        for name, S in (("recorded", R), ("model", M)):
            if S: print(f"  violin {s} {name:9s} {f(np.nanmedian([a for a, _ in S], 0))} | {f(np.nanmedian([b for _, b in S], 0))}  n={len(S)}")
    print("\nring after the bow stops, dB below the note at 50 100 200 400 800 ms, per octave from 350 Hz")
    AT = (5, 10, 20, 40, 80)
    for label, s, style, num, v in (("solo violin, held", "A", "sus", 0, 0), ("solo violin, spiccato", "A", "spic", 4, 0)):
        R, jobs = [], []
        for r in [r for r in data.index() if r["set"] == s and r["style"] == style]:
            x = data.load(r["path"], stereo=True); e = data.envelope(x, 441, 1764); d = 20 * np.log10(e / e.max() + 1e-9)
            k = np.flatnonzero(d > (-9 if style == "sus" else -3))[-1]
            P = decay(x, max(0, k * 441 / SR)); ref = decay(x, max(0, (k - 8) * 441 / SR))[0]
            if len(P) > 85: R.append(P[list(AT)] - ref)
            jobs.append(dict(events=[[0, 1, r["midi"], .7], [1.0 if style == "sus" else .15, 0, r["midi"]]], dur=2.6, params={0: num, 'violin': v}))
        M = []
        for x in play(jobs, wasm):
            e = data.envelope(x, 441, 1764); d = 20 * np.log10(e / e.max() + 1e-9); k = np.flatnonzero(d > (-9 if style == "sus" else -3))[-1]
            P = decay(x, k * 441 / SR); M.append(P[list(AT)] - decay(x, max(0, (k - 8) * 441 / SR))[0])
        for name, S in (("recorded", R), ("model", M)):
            if not S: print("  none long enough:", label, name); continue
            m = np.median(S, 0); print(f"  {label:22s} {name:9s} " + " | ".join(" ".join(f"{q:4.0f}" for q in m[:, k]) for k in range(5)) + f"  n={len(S)}")
