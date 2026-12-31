"""The grain of the rosin inside a held note: violinists playing Bach alone against the plugin playing the same notes.

    python3 fit/rosin.py <vib, from human/vibrato_measure.py> <bach violin audio> <wasm> "59=0" "59=1" "59=1|labRosin:0:0.2" ...
Every note is first straightened (its own pitch taken out), so vibrato does not count. Then, in dB against the overtones between 1.5 and 7 kHz: what lies
close beside them (grain that belongs to the tone), what lies half way between them (noise laid on top), and how much the overtones flicker from one
hundredth of a second to the next. Last: 3 to 6 kHz against 180 to 3000 Hz.
"""
import sys, json, subprocess, tempfile, glob, os, numpy as np
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../human")); import vibrato_measure as vm
SR = 44100; BINS = [("G D", 55, 68), ("A", 69, 75), ("E", 76, 100)]; SPAN = 60.
def straight(x, f0):
    y = x[::2] if False else np.interp(np.arange(0, len(x) - 1, SR / vm.SR), np.arange(len(x)), x); p = vm.pitch(y, f0)
    if p is None: return None
    c, spread, _ = p
    if np.median(spread) > 45 or abs(np.median(c)) > 60: return None
    t = (np.arange(len(c)) * vm.H + 507) / vm.SR * SR; r = 2 ** (np.interp(np.arange(len(x)), t, c) / 1200); ph = np.cumsum(r)
    return np.interp(np.arange(ph[0], ph[-1]), ph, x)
def facts(x, f0):
    x = straight(x, f0); W = 4096
    if x is None or len(x) < W * 1.5: return None
    S = np.mean([abs(np.fft.rfft(x[i:i + W] * np.hanning(W), 4 * W)) ** 2 for i in range(0, len(x) - W, 1024)], 0); F = np.fft.rfftfreq(4 * W, 1 / SR); near, mid, fl = [], [], []
    for k in range(1, 30):
        if not 1500 < k * f0 < 7000: continue
        d = (F - k * f0) / f0; top = S[abs(d) < .12].sum(); near.append(10 * np.log10(S[(abs(d) > .16) & (abs(d) < .3)].mean() / top)); mid.append(10 * np.log10(S[(d > .42) & (d < .58)].mean() / top))
    t = np.arange(len(x)) / SR; n = int(SR / f0 * 4)
    for k in range(2, 9):
        if k * f0 > 7000: break
        z = np.convolve(x * np.exp(-2j * np.pi * k * f0 * t), np.hanning(n) / n * 2, "valid")[::64]; e = 20 * np.log10(abs(z) + 1e-9); m = int(.04 * SR / 64); fl.append(np.std((e - np.convolve(np.pad(e, m, "edge"), np.ones(2 * m + 1) / (2 * m + 1), "valid"))[m:-m]))
    P = lambda a, b: S[(F > a) & (F < b)].sum()
    return (np.median(near), np.median(mid), np.median(fl), 10 * np.log10(P(3000, 6000) / P(180, 3000))) if near and fl else None
def every(a):
    x, notes, tune = a; out = []
    for s, e, k in notes:
        f = facts(x[int((s + .1) * SR):int((min(e, s + .8) - .04) * SR)], tune * 2 ** ((k - 69) / 12)); out.append((k, *(f or (np.nan,) * 4)))
    return np.array(out)
def show(name, r): print("%-34s" % name, "".join("%7.1f %6.1f %5.2f %6.1f (%3d) " % (*np.nanmedian(r[z][:, 1:], 0), z.sum()) if (z := (r[:, 0] >= a) & (r[:, 0] <= b) & ~np.isnan(r[:, 1])).sum() > 4 else " " * 35 for _, a, b in BINS))
if __name__ == "__main__":
    vib, audio, wasm, *V = sys.argv[1:]; jobs, held = [], {}
    for p in ("john-garner", "ko-donghwi", "minji-kim", "kinga-augustyn"):
        for g in sorted(glob.glob(f"{vib}/{p}_*.npz")):
            d = np.load(g, allow_pickle=True); q = d["start"]; k = d["notes"][:, 2]; z = d["alone"].astype(bool) & (d["real"] > .33) & (d["real"] < 3)
            if z.sum() < 12: continue
            name = os.path.basename(g)[len(p) + 1:-4]; f = [h for h in glob.glob(f"{audio}/{p}/*") + glob.glob(f"{audio}/misc/*") if name.replace("_mov", "_mov") in h or name in h]
            held[g] = (p, name, f, np.c_[q, q + d["real"], k][z], float(d["tune"]))
    if not V: [print(v[0], v[1], [os.path.basename(h) for h in v[2]], len(v[3]), v[4]) for v in held.values()]; sys.exit()
    d = tempfile.mkdtemp(); reals = []; score = []; at = 0.
    for p, name, f, notes, tune in held.values():
        if not f: continue
        notes = notes[np.linspace(0, len(notes) - 1, min(30, len(notes))).astype(int)]
        x = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", f[0], "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True, check=True).stdout, np.float32).astype(float); hz = 440 * 2 ** (tune / 1200) if abs(tune) < 200 else tune
        reals.append((p, (x, notes, hz)))
        for s, e, k in notes: score.append((at, at + e - s, int(k))); at += e - s + .05
    json.dump(score, open(d + "/n", "w"))
    with ProcessPoolExecutor(8) as ex:
        R = list(ex.map(every, [r for _, r in reals])); print(" " * 34, "".join("%-35s" % f" {n}: near, half way, flicker, 3-6 kHz" for n, _, _ in BINS))
        for p in dict.fromkeys(p for p, _ in reals): show(p, np.concatenate([r for (q, _), r in zip(reals, R) if q == p]))
        show("all", np.concatenate(R))
        P = []
        for i, v in enumerate(V):
            a, _, lab = v.partition("|"); P.append(subprocess.Popen(["node", "fit/rosin.mjs", d + "/n", d + "/%d" % i, wasm, json.dumps({"16": .5, **{z.split("=")[0]: float(z.split("=")[1]) for z in a.split(",") if z}}), lab]))
        assert not any(p.wait() for p in P); X = [np.fromfile(d + "/%d" % i, np.float32).astype(float) for i in range(len(V))]; S = np.array(score); c = np.array_split(S, 4)
        Q = list(ex.map(every, [(x, s, 440.) for x in X for s in c]))
        for i, v in enumerate(V): show(v, np.concatenate(Q[4 * i:4 * i + 4]))
