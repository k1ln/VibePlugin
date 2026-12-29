"""How notes begin, join and end: the recordings that hold more than one note against the model playing the same.

The match score (evaluate.py) plays single held notes and cannot see this. Usage: phrases.py [wasm]
"""
import sys, os, json, subprocess, glob
import env, numpy as np, data
HERE = os.path.dirname(os.path.abspath(__file__))
SR = 44100
BANDS = [(150, 1000), (1000, 3000), (3000, 6000), (6000, 12000)]

def play(jobs, wasm=None):
    e = dict(os.environ, **({"WASM": wasm} if wasm else {}))
    b = subprocess.run(["node", HERE + "/phrases.mjs"], input=json.dumps(jobs).encode(), capture_output=True, check=True, env=e).stdout
    x = np.frombuffer(b, np.float32).astype(float); out = []; at = 0
    for j in jobs:
        n = int(np.ceil(j["dur"] * SR)); out.append(x[at:at + 2 * n].reshape(2, n).T); at += 2 * n
    return out

def bands(x, hop=220, win=882):
    """dB per band and frame (rows: frames; columns: BANDS then total)."""
    x = x if x.ndim == 2 else x[:, None]
    x = np.pad(x, ((win // 2, win), (0, 0)))
    w = np.hanning(win); f = np.fft.rfftfreq(2048, 1 / SR); out = []
    for i in range(0, len(x) - win, hop):
        p = (np.abs(np.fft.rfft(x[i:i + win] * w[:, None], 2048, axis=0)) ** 2).mean(1)
        out.append([p[(f >= a) & (f < b)].sum() for a, b in BANDS] + [p[f > 150].sum()])
    return 10 * np.log10(np.array(out) + 1e-14)

def notes(path, midi):
    """Start times and pitches of the notes in a phrase, from the pitch track."""
    x = data.load(path); e = data.envelope(x, 256, 1024)
    f, ap = data.f0_track(x, data.hz(midi + 0.5), win=1024)
    n = min(len(f), len(e)); m = 69 + 12 * np.log2(f[:n] / 440); ok = (ap[:n] < .2) & (e[:n] > e.max() * .1)
    out = []; last = None; run = 0
    q = np.where(ok, np.round(m), 0)
    for i in range(n):
        if q[i] and q[i] == q[max(0, i - 1)] and q[i] == q[max(0, i - 2)] and q[i] != last:
            out.append((max(0, i - 2) * 256 / SR, int(q[i]))); last = q[i]
    return x, out

def onset(b, t0, hold):
    """Per band: level at 10, 20, 40, 80, 160 ms after t0 against the note's own held level (hold: from, to)."""
    fr = lambda t: int(round(t * SR / 220))
    ref = np.median(b[fr(hold[0]):max(fr(hold[0]) + 2, fr(hold[1]))], 0)
    return np.array([b[min(len(b) - 1, fr(t0 + d))] - ref for d in (.01, .02, .04, .08, .16)])

def start(b, below=25):
    """First frame within `below` dB of the loudest: when the note is first heard."""
    t = b[:, -1]; return np.argmax(t > t.max() - below) * 220 / SR

def table(name, rows):
    m = np.median(rows, 0)
    print(f"{name:44s}" + " | ".join(" ".join(f"{v:4.0f}" for v in m[:, k]) for k in range(5)) + f"   n={len(rows)}")

if __name__ == "__main__":
    wasm = sys.argv[1] if len(sys.argv) > 1 else None
    V = os.path.join(str(data.ROOT), "audio/Strings_2/violin/")
    print("level after the start of the first note, dB of the held level, at 10 20 40 80 160 ms\n" + " " * 44 + " | ".join(f"{n:24s}" for n in ("under 1 kHz", "1-3 kHz", "3-6 kHz", "6-12 kHz", "all")))
    vel = {"mezzo-piano": .45, "mezzo-forte": .6, "forte": .8, "piano": .3, "fortissimo": .95}
    for style, num in (("arco-legato", 0), ("arco-detache", 0), ("arco-punta-d'arco", 0), ("arco-martele", 6), ("arco-staccato", 5), ("arco-spiccato", 4)):
        real, jobs = [], []
        for p in sorted(glob.glob(V + f"*phrase*_{style}.mp3")):
            q = p.split("/")[-1].split("_"); midi = data.midi_of(q[1]); x = data.load(p); b = bands(x); t = start(b)
            real.append(onset(b, t, (t + .12, t + .22))); jobs.append(dict(events=[[0.05, 1, midi, vel[q[3]]], [.3, 0, midi]], dur=.5, params={0: num, 'violin': 1, 12: 0.5}))
        table(f"{style} recorded", real); mod = []
        for x in play(jobs, wasm):
            b = bands(x); t = start(b); mod.append(onset(b, t, (t + .12, t + .22)))
        table(f"{style} model", mod)
    real, jobs = [], []
    for p in sorted(glob.glob(str(data.ROOT) + "/audio/Strings/Solo Violin/Arco Vib/*.wav")):
        q = p.split("/")[-1][:-4].split("_"); midi = data.midi_of(q[2]); x = data.load(p, stereo=True); b = bands(x); t = start(b)
        real.append(onset(b, t, (t + .5, t + 1.2))); jobs.append(dict(events=[[0.05, 1, midi, .8 if q[3] == "f" else .35]], dur=1.5, params={'violin': 0}))
    table("solo violin arco vib recorded", real)
    table("solo violin arco vib model", [onset(b, start(b), (start(b) + .5, start(b) + 1.2)) for b in map(bands, play(jobs, wasm))])

    print("\nlegato: depth of the dip at the change of note and time under -3 dB of the quieter neighbour")
    rows, jobs, bounds = [], [], []
    for p in sorted(glob.glob(V + "*phrase*_arco-legato.mp3")) + sorted(glob.glob(V + "*phrase*_arco-detache.mp3")):
        q = p.split("/")[-1].split("_"); midi = data.midi_of(q[1]); x, ns = notes(p, midi)
        if len(ns) != 3: continue
        det = "detache" in p; rows.append((det, bands(x)[:, -1], ns))
        ev = []; ends = [n[0] for n in ns[1:]] + [ns[-1][0] + .3]
        for (t, m), e in zip(ns, ends): ev += [[t + .05, 1, m, .5], [e + .05 + (0 if det else .02), 0, m]]
        jobs.append(dict(events=ev, dur=ends[-1] + .3, params={0: 0, 'violin': 1, 13: 0 if det else 1}))
    def dip(b, ns, off=0):
        out = []
        for a, c in zip(ns, ns[1:]):
            i = int((c[0] + off) * SR / 220); w = b[max(0, i - 16):i + 16]; k = int(np.argmin(w)); side = min(np.max(w[:k + 1]), np.max(w[k:]))
            out.append((side - w[k], (w < side - 3).sum() * 220 / SR * 1000))
        return out
    mod = play(jobs, wasm)
    for det in (False, True):
        r = np.array([d for (k, b, ns) in rows if k == det for d in dip(b, ns)]); s = np.array([d for (k, b, ns), x in zip(rows, mod) if k == det for d in dip(bands(x)[:, -1], ns, .05)])
        print(f"  {'detache' if det else 'legato':8s} recorded: dip {np.median(r[:,0]):4.1f} dB (10-90%: {np.percentile(r[:,0],10):.0f}..{np.percentile(r[:,0],90):.0f}), {np.median(r[:,1]):.0f} ms | model: {np.median(s[:,0]):4.1f} dB ({np.percentile(s[:,0],10):.0f}..{np.percentile(s[:,0],90):.0f}), {np.median(s[:,1]):.0f} ms   n={len(r)}")
