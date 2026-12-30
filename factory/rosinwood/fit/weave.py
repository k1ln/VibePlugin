"""How much grain the bow gives the tone itself: held notes of the two recorded violins and the plugin with different unevenness of grip (WEAVE in dsp/violin.ts).

    python3 fit/weave.py low,high [low,high ...]
Per string: sound close beside the overtones (within a fifth of the way to the next: grain inside the tone) and half way between them (noise on top of it), dB against the overtones;
and how much each overtone flickers, faster than vibrato, dB.
"""
import env, sys, numpy as np; from multiprocessing import Pool; import data, targets, space; from data import SR
R = None; BINS = [("G D", 55, 68), ("A", 69, 75), ("E", 76, 87), ("high", 88, 100)]
def facts(x, f0):
    x = x[int(.5 * SR):int(2.3 * SR)]; x = x if x.ndim == 1 else x.mean(1); W = 8192
    if len(x) < W * 2: return None
    S = np.mean([abs(np.fft.rfft(x[i:i + W] * np.blackman(W))) ** 2 for i in range(0, len(x) - W, 2048)], 0); F = np.fft.rfftfreq(W, 1 / SR); near, mid = [], []
    for k in range(1, 40):
        if not 1500 < k * f0 < 9000: continue
        d = (F - k * f0) / f0; top = S[abs(d) < .1].sum(); near.append(10 * np.log10(S[(abs(d) > .15) & (abs(d) < .28)].mean() / top)); mid.append(10 * np.log10(S[(d > .42) & (d < .58)].mean() / top))
    fl = []; t = np.arange(len(x)) / SR; n = int(SR / f0 * 4)
    for k in range(1, 9):
        if k * f0 > 7000: break
        z = np.convolve(x * np.exp(-2j * np.pi * k * f0 * t), np.hanning(n) / n * 2, "valid")[::64]; e = 20 * np.log10(abs(z) + 1e-9); m = int(.06 * SR / 64); fl.append(np.std(e - np.convolve(np.pad(e, m, "edge"), np.ones(2 * m + 1) / (2 * m + 1), "valid")))
    return [np.median(near), np.median(mid), np.median(fl)] if near else None
def job(a):
    global R
    i, r, w = a; f0 = data.hz(r["midi"] + r["cents"] / 100)
    if w is None: return i, w, facts(targets._decoded(r["path"], tuple(r.get("seg", ())), 10 ** 7), f0)
    from renderer import Renderer
    R = R or Renderer(); return i, w, facts(data.trim(R.render(style=0, violin=0, midi=r["midi"] + r["cents"] / 100, vel=r["vel"], off=2.6, dur=2.6, params={14: 0.0, 12: 0.0}, stereo=True, seed=7919 * i + 1, weave=[float(v) for v in w.split(",")])), f0)
if __name__ == "__main__":
    recs = [r for r in targets.load_all() if space.STYLES[r["sid"]] == "Sustain" and r["off"] > 2.3]; recs = sorted(recs, key=lambda r: r["midi"])[::max(1, len(recs) // 110)]; J = [(i, r, w) for w in [None] + sys.argv[1:] for i, r in enumerate(recs)]
    with Pool(10) as p: out = p.map(job, J, 4)
    print(len(recs), "notes; near the overtones, half way, flicker"); print(" " * 14 + "".join("%-22s" % n for n, _, _ in BINS))
    for w in [None] + sys.argv[1:]: print("%-14s" % (w or "real") + "".join("%6.1f %6.1f %5.2f   " % tuple(np.median(z, 0)) if (z := [f for i, q, f in out if q == w and f and a <= recs[i]["midi"] <= b]) else " " * 22 for _, a, b in BINS))
