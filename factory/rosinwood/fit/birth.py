"""How a tone is born: the first cycles of recorded violin notes (dry, one player) against the plugin's.

    python3 fit/birth.py ["i:v,i:v" ...]     # CATCH in dsp/violin.ts; WASM=... another build
Per moment after the start: how alike two neighbouring cycles are (1 = a finished, machine-like tone), and the level of the low, middle and high overtones against 120 ms later.
"""
import env, sys, os, numpy as np; from multiprocessing import Pool; import data, targets, space, phrases; from data import SR
AT = (.004, .010, .017, .025, .035, .05, .075, .11); GR = ((1, 3), (4, 8), (9, 18))
def facts(x, f0):
    x = x if x.ndim == 1 else x.mean(1); T = SR / f0; e = np.sqrt(np.convolve(x ** 2, np.ones(132) / 132, "same")); top = np.percentile(e[:int(.2 * SR)], 90); s = int(np.argmax(e > .06 * top)); out = []
    n = int(max(2 * T, .007 * SR)); w = np.hanning(n)
    if len(x) < s + .16 * SR: return None
    def lev(i):
        y = x[i:i + n] * w; t = np.arange(n) / SR
        return [10 * np.log10(sum(abs((y * np.exp(-2j * np.pi * h * f0 * t)).sum()) ** 2 for h in range(a, b + 1) if h * f0 < 12000) + 1e-12) for a, b in GR]
    ref = np.array(lev(s + int(.11 * SR)))
    for t in AT:
        i = max(0, s + int(t * SR) - n // 2); y = x[i:i + n]; best = -1
        for lag in range(int(T * .95), int(T * 1.05) + 2):
            z = x[i + lag:i + lag + n]
            if len(z) == n: best = max(best, (y * z).sum() / np.sqrt((y ** 2).sum() * (z ** 2).sum() + 1e-15))
        out.append([best, *(np.array(lev(i)) - ref)])
    return np.array(out)
def real(r): return r["midi"], facts(targets.onset(targets._decoded(r["path"], tuple(r.get("seg", ())), 10 ** 7), r["sid"]), data.hz(r["midi"] + r["cents"] / 100))
def ours(a):
    w, seed, gap = a; ks = list(range(55, 96)); rng = np.random.default_rng(seed); rng.shuffle(ks); ks = ks[:21]; d = .85; ev = [e for i, k in enumerate(ks) for e in ([.2 + i * d, 1, int(k), .65], [.2 + i * d + d - gap, 0, int(k)])]
    if w: os.environ["CATCH"] = w
    x = phrases.play([dict(events=ev, dur=18.5, seed=seed * 77 + 1, params={12: 0, 1: 0, 24: 0})])[0]; return [(k, facts(x[int((.2 + i * d - .012) * SR):int((.2 + i * d + .26) * SR)], data.hz(k))) for i, k in enumerate(ks)]
if __name__ == "__main__":
    recs = [r for r in targets.load_all() if space.STYLES[r["sid"]] in ("Detache", "Sustain", "Spiccato", "Staccato", "Martele", "Legato")]; print(len(recs), "recorded notes")
    with Pool(8) as p: R = p.map(real, recs, 8); M = {w: sum(p.map(ours, [(w, s, .55) for s in range(8)], 1), []) for w in [""] + sys.argv[1:]}
    print("ms".ljust(26) + " ".join("%5.0f" % (1000 * t) for t in AT))
    for a, b in ((55, 68), (69, 80), (81, 96)):
        for n, q in [("real", R)] + [(w or "plugin", v) for w, v in M.items()]:
            v = np.array([f for k, f in q if f is not None and a <= k <= b])
            for j, g in enumerate(("cycles alike", "overtones 1-3", "4-8", "9-18")): print(("%d-%d %s %s" % (a, b, n[:18], g)).ljust(40) + " ".join(("%5.2f" if j == 0 else "%5.1f") % z for z in np.nanmedian(v[:, :, j], 0)) + ("   spread " + " ".join("%4.2f" % z for z in np.nanstd(v[:, ::2, j], 0)) if j == 0 else ""))
