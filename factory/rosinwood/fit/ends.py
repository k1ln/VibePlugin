"""The end of long notes: how much sounds between the overtones (scratch, 1.5-8 kHz, dB against the tone), against the middle of the same note.

    python3 fit/ends.py real <recording with .timing.json>...      one violin alone (fit/timing.py)
    python3 fit/ends.py ours "<LAB>"...                            the plugin, single notes, every one played six times
"""
import sys, os, json, subprocess, tempfile, numpy as np; from pathlib import Path; from concurrent.futures import ThreadPoolExecutor
SR = 44100; W = 2048; T = np.arange(-300, 261, 40); HERE = Path(__file__).resolve().parent
def tuned(x, a, b, f0):
    y = x[int(a * SR):int(b * SR)]; n = 1 << 17; S = abs(np.fft.rfft(y * np.hanning(len(y)), n)); f = np.linspace(.96, 1.04, 81) * f0; return f[int(np.argmax([sum(S[int(round(k * q * n / SR))] for k in range(1, 7)) for q in f]))]
def between(x, t, f0):
    i = int(t * SR) - W // 2
    if i < 0 or i + W > len(x): return np.nan, np.nan
    P = abs(np.fft.rfft(x[i:i + W] * np.blackman(W))) ** 2; F = np.fft.rfftfreq(W, 1 / SR); k = np.round(F / f0); d = abs(F / f0 - k); ok = (F > 1500) & (F < 8000)
    low = (F > .7 * f0) & (F < 8000); return 10 * np.log10(P[ok & (d > .36)].mean() + 1e-14), 10 * np.log10(P[low].sum() + 1e-14)
def note(x, a, b, midi):   # b: where the note ends
    f0 = tuned(x, a + .15, b - .1, 440 * 2 ** ((midi - 69) / 12))
    if f0 < 280: return None
    mid = np.nanmedian([between(x, t, f0) for t in np.arange(a + .2, b - .3, .03)], 0)
    r = [between(x, b + q / 1000, f0) for q in T]; return [p - mid[0] for p, _ in r], [p - mid[1] for _, p in r], mid[0] - mid[1]
def load(p):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True, check=True).stdout; return np.frombuffer(r, np.float32).astype(float)
def show(name, N):
    N = [n for n in N if n]; A, B = np.array([n[0] for n in N]), np.array([n[1] for n in N])
    print("%-30s %3d notes, middle %.1f dB" % (name[-30:], len(N), np.median([n[2] for n in N]))); print("   ms                 " + " ".join("%5d" % t for t in T)); print("   between, middle    " + " ".join("%5.1f" % v for v in np.nanmedian(A, 0)))
    print("   unlike (15..85 %)  " + " ".join("%5.1f" % v for v in np.nanpercentile(A, 85, 0) - np.nanpercentile(A, 15, 0))); print("   loudness           " + " ".join("%5.1f" % v for v in np.nanmedian(B, 0)), flush=True)
def real(p):
    x = load(p); q = json.load(open(p + ".timing.json"))["notes"]; return [note(x, a[3], b[3], a[2]) for a, b in zip(q, q[1:]) if b[3] - a[3] > .7 and b[3] - a[3] < 4 and a[2] >= 62]
def ours(lab):
    d = tempfile.mkdtemp(); js = """import{readFileSync,writeFileSync}from"node:fs";const ex=new WebAssembly.Instance(new WebAssembly.Module(readFileSync("%s")),{env:{abort(){},seed:()=>1}}).exports;ex.init(44100,64,2);
for(const q of "%s".split(";").filter(Boolean)){const[f,...v]=q.split(":");ex[f](...v.map(Number));}
const p=new Float32Array(ex.memory.buffer,ex.getParamsPtr(),64);p[12]=0;const o=[];const out=new Float32Array(2*44100*200);let n=0;const run=s=>{for(let i=0;i<s*44100/64;i++){ex.process(64);out.set(new Float32Array(ex.memory.buffer,ex.getOutputPtr(),64),n);n+=64;}};
for(let r=0;r<6;r++)for(const m of [64,67,69,72,74,76,79,81,84,88]){run(.6);const a=n/44100;ex.noteOn(1,440*2**((m-69)/12),.6);run(1.4);ex.noteOff(1);o.push([a,n/44100,m]);}run(1);
writeFileSync("%s/x",Buffer.from(out.buffer,0,n*4));writeFileSync("%s/n",JSON.stringify(o));""" % (os.environ.get("WASM", HERE.parent / "rosinwood.wasm"), lab, d, d)
    open(d + "/r.mjs", "w").write(js); subprocess.run(["node", d + "/r.mjs"], check=True); x = np.fromfile(d + "/x", np.float32).astype(float); return [note(x, *q) for q in json.load(open(d + "/n"))]
if __name__ == "__main__":
    with ThreadPoolExecutor(5) as ex:
        for v, n in zip(sys.argv[2:], ex.map(real if sys.argv[1] == "real" else ours, sys.argv[2:])): show(v or "as it is", n)
