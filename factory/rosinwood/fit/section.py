"""The four families against the recorded sections: tone in half-octave steps, and equal loudness.

    python3 fit/section.py [--fit]      # --fit writes TONE and K_GAIN into dsp/ensemble.ts and compiles
"""
import sys, re, glob, json, subprocess, os
from concurrent.futures import ThreadPoolExecutor
import env, numpy as np, data, metric
HERE = os.path.dirname(os.path.abspath(__file__)); SR = 44100
HZ = [62., 88., 125., 177., 250., 354., 500., 707., 1000., 1414., 2000., 2828., 4000., 5657.]
NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
A = str(data.ROOT) + "/audio/Strings/"
SETS = [("violins", 2, A + "Violin Section/susVib/*.wav"), ("violas", 4, A + "Viola Section/susvib/*.wav"), ("cellos", 5, A + "Cello Section/susvib/*.wav"), ("basses", 6, A + "Solo Contrabass/SusVib/*.wav")]

def bands(x):
    x = x if x.ndim == 2 else x[:, None]; n = 16384; w = np.hanning(n)[:, None]
    p = np.mean([(np.abs(np.fft.rfft(x[i:i + n] * w, axis=0)) ** 2).mean(1) for i in range(0, max(1, len(x) - n), n // 2)], 0); f = np.fft.rfftfreq(n, 1 / SR)
    b = np.array([p[(f >= c * 2 ** -.25) & (f < c * 2 ** .25)].sum() for c in HZ]); return 10 * np.log10(b / b.sum() + 1e-9)

def real():
    out = []
    for name, who, pat in SETS:
        rows = []
        for p in sorted(glob.glob(pat)):
            q = re.search(r"_([A-G]#?\d)_v(\d)", p); m = 24 + 12 * int(q[1][-1]) + NOTES.index(q[1][:-1])  # these files count octaves from one lower
            x = data.load(p, stereo=True); x = x[int(.4 * SR):int(2.2 * SR)]
            if len(x) > SR: rows.append((m, .4 if q[2] == "1" else .8, bands(x)))
        out.append((name, who, rows))
    return out

def model(who, rows, wasm):
    jobs = [dict(who=who, midi=m, vel=v) for m, v, _ in rows]
    b = subprocess.run(["node", HERE + "/section.mjs", wasm], input=json.dumps(jobs).encode(), capture_output=True, check=True).stdout
    x = np.frombuffer(b, np.float32).astype(float).reshape(len(rows), 2, -1); return [y.T for y in x]

def run(ref, wasm=HERE + "/../strings.wasm"):
    with ThreadPoolExecutor(4) as ex: got = list(ex.map(lambda r: model(r[1], r[2], wasm), ref))
    out = []
    for (name, who, rows), xs in zip(ref, got):
        d = np.array([np.where((np.maximum(r[2], b := bands(x[int(.4 * SR):])) > -38), r[2] - b, np.nan) for r, x in zip(rows, xs)])
        loud = np.median([metric.lufs(x[int(.4 * SR):]) for (m, v, _), x in zip(rows, xs) if v > .5])
        out.append((name, np.array([np.nanmedian(c) if np.isfinite(c).sum() >= 3 else 0. for c in d.T]), loud, np.nanmedian(np.abs(d))))
    return out

def show(res):
    print(" " * 24 + " ".join(f"{h:5.0f}" for h in HZ))
    for n, d, l, e in res: print(f"{n:8s} {l:6.1f} LUFS     " + " ".join(f"{v:5.1f}" for v in d) + f"   typical miss {e:.1f} dB")

if __name__ == "__main__":
    ref = real(); res = run(ref); show(res)
    if "--fit" in sys.argv:
        p = HERE + "/../dsp/ensemble.ts"
        for step in range(5):
            s = open(p).read(); a = s.index("const TONE: "); a = s.index("[\n", a) + 2; b = s.index("];", a)
            t = np.array([float(v) for v in s[a:b].replace("\n", " ").split(",")]).reshape(4, -1)
            g = np.array([float(v) for v in re.search(r"const K_GAIN: StaticArray<f64> = \[(.*?)\]", s)[1].split(",")])
            t = np.clip(t + .55 * np.array([r[1] for r in res]), -14, 12); t -= 0
            mix = [float(v) for v in re.search(r"const MIX: StaticArray<f64> = \[(.*?)\]", s)[1].split(",")]  # wanted on top of equal loudness
            g += np.array([-23. + mix[r[1] - 1] - x[2] for r, x in zip(ref, res)]) * .9
            s = s[:a] + ",\n".join("  " + ", ".join(f"{v:.1f}" for v in r) for r in t) + s[b:]
            s = re.sub(r"(const K_GAIN: StaticArray<f64> = \[).*?\]", lambda m: m[1] + ", ".join(f"{v:.1f}" for v in g) + "]", s); open(p, "w").write(s)
            subprocess.run(["node", HERE + "/../build.mjs"], check=True); res = run(ref)
        show(res)
