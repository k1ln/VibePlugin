"""How a note begins and how far the sound gives way before it: violinists playing Bach alone against the plugin playing the same bars at the same moments.

    python3 fit/starts.py <vib> <bach violin audio> <wasm> "7=0.25" "7=0.65,58=0.2" ...
Level of the note's own first four overtones and of everything above 3 kHz, dB against the note once it stands (0.15 to 0.3 s), 10, 20, 40 and 80 ms
after the new pitch is first heard (-20 dB); and the dip of the whole sound at the change, against the quieter of the two notes.
"""
import sys, json, subprocess, tempfile, os, glob, numpy as np
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from scipy.signal import butter, sosfiltfilt; SR = 44100; LONG = 45.
def level(e, w): return 10 * np.log10(np.convolve(e, np.hanning(w) / np.hanning(w).sum(), "same")[::44] + 1e-14)
def every(a):
    x, notes, tune = a; out = []; t = np.arange(len(x)) / SR; hi = level(sosfiltfilt(butter(4, 3000, "high", fs=SR, output="sos"), x) ** 2, 440); al = level(sosfiltfilt(butter(2, 150, "high", fs=SR, output="sos"), x) ** 2, 660)
    for s, e, k, alone, gap, step in notes:
        if not alone or e - s < .3: continue
        i, j = int((s - .15) * SR), int((s + .33) * SR); y = x[max(0, i):j]; 
        if i < 0 or j > len(x): continue
        f0 = tune * 2 ** ((k - 69) / 12); own = 0.
        for h in (1, 2, 3, 4):
            z = np.convolve(y * np.exp(-2j * np.pi * h * f0 * np.arange(len(y)) / SR), np.hanning(1100) / 550, "same"); own = own + abs(z) ** 2
        L = 10 * np.log10(own[::44] + 1e-14); body = np.median(L[300:450]); at = np.arange(len(L)); c = np.flatnonzero((L[80:300] > body - 14) & (np.arange(80, 300) > 80))
        if not len(c): continue
        o = 80 + c[0]; b = int(i / 44) + o; hb = np.median(hi[int(i / 44) + 300:int(i / 44) + 450]); before = np.median(al[max(0, b - 130):b - 50]) if b > 140 else np.nan; after = np.median(al[b + 90:b + 200])
        if o == 80: continue
        out.append([gap, step, k] + [L[min(o + d, len(L) - 1)] - body for d in (10, 20, 40, 80)] + [hi[b + d] - hb for d in (10, 20, 40, 80)] + [al[max(0, b - 50):b + 50].min() - min(before, after)])
    return np.array(out).reshape(-1, 12)
def show(name, r):
    for w, z in (("after a rest", r[:, 0] > .09), ("straight on", (r[:, 0] <= .09) & (r[:, 1] != 0))):
        m = np.nanmedian(r[z][:, 3:], 0) if z.sum() > 3 else np.full(9, np.nan); q = np.nanpercentile(r[z][:, 11], (25, 75)) if z.sum() > 3 else (np.nan,) * 2
        print("%-40s %-12s %3d | tone %5.1f %5.1f %5.1f %5.1f | above 3 kHz %5.1f %5.1f %5.1f %5.1f | dip %5.1f (%.0f to %.0f)" % (name, w, z.sum(), *m, *q))
if __name__ == "__main__":
    vib, audio, wasm, *V = sys.argv[1:]; R, score, at = [], [], 0.
    for name in ("john-garner_bwv1002_mov1", "john-garner_bwv1002_mov2", "john-garner_bwv1002_mov5", "minji-kim_bwv1003_mov1", "minji-kim_bwv1003_mov2", "minji-kim_bwv1003_mov3", "kinga-augustyn_bwv1005_mov2"):
        f = glob.glob(f"{audio}/*/{name}.*")[0]; d = np.load(f"{vib}/{name}.npz", allow_pickle=True); s, e, k = d["start"], d["start"] + d["real"], d["notes"][:, 2]; o = np.argsort(s); s, e, k, al = s[o], e[o], k[o], d["alone"][o]
        z = (s > 5) & (s < 5 + LONG); s, e, k, al = s[z], e[z], k[z], al[z]; gap = np.r_[9, s[1:] - np.maximum.accumulate(e)[:-1]]; step = np.r_[1, np.diff(k)]
        n = np.c_[s - 4.5, e - 4.5, k, al, gap, step].astype(float); x = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-ss", "4.5", "-t", str(LONG + 3), "-i", f, "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True, check=True).stdout, np.float32).astype(float)
        R.append((x, n, 440 * 2 ** (float(d["tune"]) / 1200)))
    d = tempfile.mkdtemp()
    with ProcessPoolExecutor(8) as ex:
        A = list(ex.map(every, R)); show("John Garner", np.concatenate(A[:3])); show("Minji Kim", np.concatenate(A[3:6])); show("Kinga Augustyn", A[6]); show("all three", np.concatenate(A)); P = []
        for i, (_, n, _) in enumerate(R): json.dump([[float(a), float(b), int(c)] for a, b, c in n[:, :3]], open(d + "/n%d" % i, "w"))
        from concurrent.futures import ThreadPoolExecutor
        def play(a): v, i = a; p, _, lab = V[v].partition("|"); o = d + "/%d_%d" % a; subprocess.run(["node", "fit/rosin.mjs", d + "/n%d" % i, o, wasm, json.dumps({"16": .5, **{z.split("=")[0]: float(z.split("=")[1]) for z in p.split(",") if z}}), lab], check=True); return np.fromfile(o, np.float32).astype(float), R[i][1], 440.
        with ThreadPoolExecutor(8) as th: X = list(th.map(play, [(v, i) for v in range(len(V)) for i in range(len(R))]))
        Q = list(ex.map(every, X))
        for v in range(len(V)): show(V[v], np.concatenate(Q[v * len(R):(v + 1) * len(R)]))
