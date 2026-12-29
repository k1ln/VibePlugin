"""The whole Presto against a string orchestra playing it (this check is for the ensemble only, never for the solo violin).

    python3 fit/orchestra_check.py <recording> <ours.f32 | .wav>
Lines the two up by their notes and compares, passage by passage: tone balance, loudness contour, width, how sharply notes start.
"""
import sys, env, numpy as np, data, metric
from scipy.signal import resample_poly
SR, HOP, WIN = 44100, 2048, 8192
HZ = [62., 125., 250., 500., 1000., 2000., 4000., 8000.]
PASS = [("opening, all", 1, 4), ("runs, all", 10, 19), ("waves, all", 20, 39), ("solo 1", 40, 54), ("all", 55, 73), ("solo 2", 74, 84), ("all", 85, 96), ("all", 101, 108), ("end, all", 120, 129)]

def get(p):
    if p.endswith(".f32"): return np.fromfile(p, np.float32).reshape(2, -1).T.astype(float)
    x = data.load(p, stereo=True); return x if x.ndim == 2 else np.repeat(x[:, None], 2, 1)
def spec(x):
    w = np.hanning(WIN); f = [np.abs(np.fft.rfft(x[i:i + WIN] * w[:, None], axis=0)) ** 2 for i in range(0, len(x) - WIN, HOP)]; return np.array([p.mean(1) for p in f])
def chroma(P):
    f = np.fft.rfftfreq(WIN, 1 / SR); k = (f > 100) & (f < 3000); b = np.round(69 + 12 * np.log2(f[k] / 440)).astype(int) % 12
    C = np.stack([np.sqrt(P[:, k][:, b == i].sum(1)) for i in range(12)], 1); C = np.log1p(20 * C / (C.max(1, keepdims=True) + 1e-9)); return C / (np.linalg.norm(C, axis=1, keepdims=True) + 1e-9)
def align(a, b):
    c = 1 - a @ b.T; n, m = c.shape; d = np.full((n + 1, m + 1), 1e9); d[0, :max(2, m // 6)] = 0; st = np.zeros((n + 1, m + 1), int)
    for i in range(1, n + 1):
        q = np.stack([d[i - 1, :-1], np.r_[1e9, d[i - 1, :-2]] + .05, d[i - 1, 1:] + .08]); st[i, 1:] = np.argmin(q, 0); d[i, 1:] = c[i - 1] + q.min(0)
    i, j, path = n, int(np.argmin(d[n])), np.zeros(n)
    while i > 0: path[i - 1] = max(0, j - 1); s = st[i, j]; i -= 1; j -= (1, 2, 0)[s]; j = max(j, 1)
    return path, d[n].min() / n
def bal(P):
    f = np.fft.rfftfreq(WIN, 1 / SR); p = P.mean(0); b = np.array([p[(f >= h * 2 ** -.5) & (f < h * 2 ** .5)].sum() for h in HZ]); return 10 * np.log10(b / b[2:7].sum() + 1e-9)
def attack(x):
    """How far the level (above 1 kHz) swings within a tenth of a second: high = every note stands apart."""
    m = x.mean(1); m = np.diff(m, prepend=0); e = np.convolve(m ** 2, np.ones(441) / 441, "same")[::220]; e = 10 * np.log10(e + 1e-10)
    return np.median([np.ptp(e[i:i + 24]) for i in range(0, len(e) - 24, 24)])

def bars():
    """Seconds at which a bar begins in our MIDI file."""
    import json, subprocess, os, midi
    here = os.path.dirname(os.path.abspath(__file__)); d = open(here + "/../../../docs/gallery/midi/vivaldi-summer-presto-orchestra.mid", "rb").read()
    js = "import('%s').then(m=>{const b=require('fs').readFileSync('%s');console.log(JSON.stringify(m.parseMidi(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)).parts[4].notes.map(n=>n.on)))})" % (here + "/../../../docs/gallery/midi.js", here + "/../../../docs/gallery/midi/vivaldi-summer-presto-orchestra.mid")
    on = np.array(json.loads(subprocess.run(["node", "-e", js], capture_output=True, check=True).stdout))
    ticks = np.array([n[0] for n in sorted([t for t in midi.read(here + "/../../../docs/gallery/midi/vivaldi-summer-presto-orchestra.mid")[1] if t[0] == "Cello"][0][1])]) - 192
    return lambda bar: float(np.interp((bar - 1) * 1152, ticks, on))

if __name__ == "__main__":
    a, b = get(sys.argv[2]), get(sys.argv[1]); A, B = spec(a), spec(b); path, cost = align(chroma(A), chroma(B)); print(f"recording {len(b)/SR:.0f} s, ours {len(a)/SR:.0f} s, mismatch {cost:.3f}")
    at = bars(); fr = lambda t: int(np.clip(t * SR / HOP, 0, len(A) - 1))
    la, lb = [], []; print(" " * 25 + " ".join(f"{h:6.0f}" for h in HZ) + "   level  width  attack")
    for name, p, q in PASS:
        i, j = fr(at(p)), fr(at(q + 1)); r = path[i:j].astype(int)
        for tag, P, x, s, e, L in (("real", B[r], b, r[0], r[-1], lb), ("ours", A[i:j], a, i, j, la)):
            y = x[s * HOP:e * HOP]; mid, side = y.sum(1), y[:, 0] - y[:, 1]; L.append(10 * np.log10((y ** 2).mean() + 1e-12))
            print(f"{name:13s} {p:3d}-{q:3d} {tag} " + " ".join(f"{v:6.1f}" for v in bal(P)) + f"   {L[-1]:5.1f}  {10*np.log10((side**2).mean()/(mid**2).mean()+1e-9):5.1f}  {attack(y):5.1f}")
    la, lb = np.array(la), np.array(lb); print("level against the mean, real:", (lb - lb.mean()).round(1), "\n                         ours:", (la - la.mean()).round(1))
