"""Do notes that follow each other at a moderate pace swell and join like a violin's, or strike and fade like a piano's?

    python3 fit/shape.py name=recording[:from:to] ...      # one violin alone, or the model
Level within notes of 0.12 to 0.4 s at 5, 15, 30, 50, 70, 85, 95 % of their length, dB against the note's mean; where the crest lies; the dip into the next
note; and what is left of the old note 60 ms into the new one (dB against its level before, at its own overtones).
"""
import sys
import env, numpy as np, data, many
from concurrent.futures import ProcessPoolExecutor
SR = 44100; AT = (.05, .15, .3, .5, .7, .85, .95)
def shape(x):
    m = x.mean(1) if x.ndim == 2 else x; p, ap = many.track(m); N = many.notes(p, ap)
    e = 10 * np.log10(np.convolve(m ** 2, np.ones(662) / 662, "same")[::221] + 1e-12); fr = lambda t: min(len(e) - 1, max(0, int(t * SR / 221))); rows = []; dips = []; rest = []; rise = []; tint = []
    from scipy.signal import butter, sosfiltfilt
    hi = 10 * np.log10(np.convolve(sosfiltfilt(butter(4, [2000, 7000], 'band', fs=SR, output='sos'), m) ** 2, np.ones(882) / 882, 'same')[::221] + 1e-12)
    def lines(t, q, ok):
        y = m[int(t * SR):int(t * SR) + 2646]
        if len(y) < 2646: return None
        s = np.abs(np.fft.rfft(y * np.hanning(2646), 16384)) ** 2; f0 = data.hz(q); return np.array([s[int(f0 * h * 16384 / SR) - 3:int(f0 * h * 16384 / SR) + 4].max() for h in ok])
    for (a, b, q), nx in zip(N, N[1:]):
        t0, t1 = a / 100 + .016, b / 100 + .016; d = nx[0] / 100 + .016 - t0
        if not .12 < d < .4 or nx[0] - b > 8: continue
        v = np.array([e[fr(t0 + u * d)] for u in AT]); rows.append(np.r_[v - v.mean(), np.argmax([e[fr(t0 + u * d)] for u in np.linspace(0, 1, 21)]) * 5])
        tint.append([hi[fr(t0 + u * d)] - e[fr(t0 + u * d)] for u in (.1, .3, .5, .7, .9)])
        i0 = fr(t0 - .03); w = e[i0:fr(t0 + .5 * d)]; k0 = int(np.argmin(w[:fr(.06)])); top = w[k0:].max(); rise.append(np.argmax(w[k0:] > top - 1) * 221 / SR * 1000 if top - w[k0] > 2 else np.nan)
        z = e[fr(t0 + d - .04):fr(t0 + d + .05)]; k = len(z) // 3; dips.append(min(z[:k].max(), z[-k:].max()) - z.min())
        ok = [h for h in range(1, 7) if min(abs(h * 2 ** ((q - nx[2]) / 12) - g) / g for g in range(1, 20)) > .05]
        if ok and abs(q - nx[2]) > .8 and nx[1] - nx[0] > 10:
            A, B = lines(t0 + d - .075, q, ok), lines(t0 + d + .04, q, ok)
            if A is not None and B is not None: rest.append(10 * np.log10(B.sum() / A.sum()))
    rows = np.array(rows); return np.median(rows, 0), np.median(dips), np.median(rest), np.percentile(rest, 75), len(rows), np.nanmedian(rise), np.median(np.array(tint) - np.array(tint).mean(1)[:, None], 0)
def job(a):
    n, r = a.split("=", 1); r, *w = r.split(":"); x = data.load(r); w = [float(v) for v in w] or [0, 1e9]; return n, shape(x[int(w[0] * SR):int(w[1] * SR)])
if __name__ == "__main__":
    print(" " * 18 + "   ".join(f"{int(100 * u):3d}%" for u in AT) + "   crest at  dip   old note left (median, upper quarter)")
    with ProcessPoolExecutor(6) as ex:
        for n, (v, d, r, r4, k, up, c) in ex.map(job, sys.argv[1:]): print(f"{n:16s}" + "  ".join(f"{u:5.1f}" for u in v[:-1]) + f"   {v[-1]:4.0f} %   {d:4.1f}   {r:5.1f} {r4:5.1f}   n={k}   rise {up:.0f} ms   brightness " + " ".join(f"{q:4.1f}" for q in c))
