"""Quick notes: how much of the sound is not tone (dB of everything between the overtones against the overtones), per register: short strokes of the recorded violins, and the plugin's quick notes.

    python3 fit/quick.py ["low,high,start,thin,waver" ...]      # WEAVE in dsp/violin.ts; WASM=... another build
"""
import env, sys, numpy as np; from multiprocessing import Pool; import data, targets, space, phrases, os, json, subprocess; from data import SR
REG = [("G D", 55, 68), ("A", 69, 78), ("E", 79, 87), ("very high", 88, 98)]
def dirt(x, f0):
    x = x if x.ndim == 1 else x.mean(1); x = x[:int(.11 * SR)]; W = len(x)
    if W < .1 * SR: return None
    S = abs(np.fft.rfft(x * np.blackman(W), 16384)) ** 2; F = np.fft.rfftfreq(16384, 1 / SR); d = abs(F / f0 - np.round(F / f0)) * f0; use = (F > .6 * f0) & (F < 10000); on = use & (d < 40 + .012 * F); return 10 * np.log10(S[use & ~on].sum() / S[on].sum())
def real(r): return r["midi"], dirt(targets.onset(targets._decoded(r["path"], tuple(r.get("seg", ())), 10 ** 7), r["sid"]), data.hz(r["midi"] + r["cents"] / 100))
def ours(a):
    w, seed = a; ks = [k for k in range(55, 99, 1)]; rng = np.random.default_rng(seed); rng.shuffle(ks); ev = [e for i, k in enumerate(ks) for e in ([.2 + i * .125, 1, int(k), .65], [.2 + i * .125 + .118, 0, int(k)])]
    if w: os.environ["WEAVE"] = w
    x = phrases.play([dict(events=ev, dur=6, seed=seed * 77 + 1, params={12: 0, 1: 0, 24: 0})])[0]; return [(k, dirt(x[int((.21 + i * .125) * SR):], data.hz(k))) for i, k in enumerate(ks)]
if __name__ == "__main__":
    S = ("Spiccato", "Staccato", "Martele"); recs = [r for r in targets.load_all() if space.STYLES[r["sid"]] in S]
    with Pool(8) as p: R = p.map(real, recs, 8); M = {w: sum(p.map(ours, [(w, s) for s in range(4)], 1), []) for w in ([""] + sys.argv[1:])}
    print(" " * 20 + "  ".join("%-22s" % n for n, _, _ in REG))
    for n, q in [("real", R)] + [(w or "as it is", v) for w, v in M.items()]: print("%-20s" % n + "  ".join("%6.1f (%5.1f %5.1f)   " % tuple(np.percentile(v, (50, 15, 85))) if len(v := [d for k, d in q if d is not None and a <= k <= b]) > 2 else " " * 23 for _, a, b in REG))
