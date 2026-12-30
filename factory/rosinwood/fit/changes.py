"""What happens when one note gives way to the next: a real violinist alone and the plugin playing the same notes at the same times.

    python3 fit/changes.py <recording> <score.mid> <beats> <bpm,bpm> [save.npz]     # KNOBS as in versus.py; with an existing save.npz the alignment is reused
For every change: level in three bands from 60 ms before to 140 ms after, against the notes on both sides; how unlike each other the changes are; how long the old pitch lives on.
"""
import sys, os, env, numpy as np; from pathlib import Path; sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import versus, phrases, json
SR = 44100; T = np.arange(-60, 141, 10); BANDS = [("0.2-1k", 200, 1000), ("1-3k", 1000, 3000), ("3-8k", 3000, 8000)]; W = 1024
def bands(x, at):
    w = np.hanning(W); f = np.fft.rfftfreq(W, 1 / SR); i = int(at * SR) - W // 2
    if i < 0 or i + W > len(x): return [np.nan] * 3
    P = (abs(np.fft.rfft(x[i:i + W] * w[:, None], axis=0)) ** 2).mean(1); return [10 * np.log10(P[(f >= a) & (f < b)].sum() + 1e-12) for _, a, b in BANDS]
def tone(x, at, hz, n=2048):
    i = int(at * SR) - n // 2
    if i < 0 or i + n > len(x): return np.nan
    t = np.arange(n) / SR; w = np.hanning(n); m = x[i:i + n].mean(1) * w; return 10 * np.log10(sum(abs((m * np.exp(-2j * np.pi * hz * k * t)).sum()) ** 2 for k in (1, 2, 3)) + 1e-12)
def onset(x, t):   # the change itself: steepest rise of the new sound within 45 ms of where the alignment puts it
    a = int((t - .07) * SR); y = x[max(a, 0):a + int(.14 * SR)].mean(1); n = 512; h = 64
    if len(y) < 4000: return t
    S = np.array([np.log1p(300 * abs(np.fft.rfft(y[i:i + n] * np.hanning(n)))) for i in range(0, len(y) - n, h)]); d = np.maximum(S[4:] - S[:-4], 0).sum(1); d = np.convolve(d, np.ones(5) / 5, "same"); return a / SR + (int(np.argmax(d)) * h + 2 * h + n / 2) / SR
def table(x, notes, t0):
    out = []; old = []
    for (a0, b0, m0, _), (a1, b1, m1, _) in zip(notes, notes[1:]):
        if m0 == m1 or a1 - b0 > .06 or b1 - a1 < .09 or a1 - a0 < .09: continue
        t = onset(x, a1 - t0); L = np.array([bands(x, t + q / 1000) for q in T]); ref = (np.array(bands(x, t - .05)) + np.array(bands(x, t + min(.1, (b1 - a1) * .7)))) / 2; out.append(L - ref)
        hz = 440 * 2 ** ((m0 - 69) / 12)
        if (m1 - m0) % 12 not in (0, 7, 5, 4): old.append([tone(x, t + q, hz) - tone(x, t - .04, hz) for q in (.03, .06, .1)])
    return np.array(out), np.array(old)
if __name__ == "__main__":
    rec, mid, beats, bpms = sys.argv[1:5]; versus.BEATS, versus.BPMS = int(beats), tuple(int(v) for v in bpms.split(",")); save = sys.argv[5] if len(sys.argv) > 5 else None
    if save and os.path.exists(save): z = np.load(save); real, ns = z["real"], z["ns"].tolist()
    else:
        real, ns, _, _ = versus.matched(rec, mid)
        if save: np.savez(save, real=real, ns=np.array(ns))
    t0 = ns[0][0] - .1; ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, int(m), v], [b - t0 - .004, 0, int(m)])], key=lambda e: (e[0], e[1]))
    x = phrases.play([dict(events=ev, dur=ns[-1][1] + .3 - t0, params={"violin": 0, **versus.KNOBS})])[0]
    if save: np.savez(save + ".model.npz", x=x)
    for n, s, o in (("real", real, 0), ("plugin", x, t0)):
        c, old = table(s, ns, o); print("%s, %d changes" % (n, len(c)))
        print("   ms        " + " ".join("%5d" % q for q in T))
        for j, (b, _, _) in enumerate(BANDS): print("   %-8s  " % b + " ".join("%5.1f" % v for v in np.nanmedian(c[:, :, j], 0)) + "   unlike each other (sd): " + " ".join("%.1f" % v for v in np.nanstd(c[:, ::4, j], 0)))
        dip = np.nanmin(c[:, 3:12], 1); print("   deepest dip, middle and spread: " + "  ".join("%s %.1f (%.1f to %.1f)" % (BANDS[j][0], *np.nanpercentile(dip[:, j], (50, 15, 85))) for j in range(3))); print("   old pitch 30, 60, 100 ms later: " + " ".join("%.1f" % v for v in np.nanmedian(old, 0)))
