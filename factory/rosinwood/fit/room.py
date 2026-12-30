"""The room of a recording against the plugin's hall: how the sound dies away where the whole orchestra stops, band by band, and how alike left and right are.

    python3 fit/room.py <recording> ['{"16":0.8}' ...]      # Vivaldi, Summer, Presto (fit/real_summer.py)
"""
import sys, json, env, numpy as np; from concurrent.futures import ThreadPoolExecutor; import subprocess, tempfile, os, real_summer as rs, record; oc = rs.oc; SR = 44100; END = 14
B = [(125, 250), (250, 500), (500, 1000), (1000, 2000), (2000, 4000), (4000, 8000)]; AT = (.05, .1, .2, .3, .5, .7, 1.0, 1.3)
def smooth(v, n): c = np.concatenate([[0], np.cumsum(v)]); y = (c[n:] - c[:-n]) / n; return np.pad(y, (n // 2, len(v) - len(y) - n // 2), mode="edge")
def play(params):
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["node", str(rs.HERE / "render-midi.mjs"), str(record.MIDI / "vivaldi-summer-presto-orchestra.mid"), d + "/x", "", json.dumps(params), "0", str(END)], check=True, stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL); return oc.get_f32(d + "/x")[:END * SR]
def band(x, a, b):
    F = np.fft.rfft(x, axis=0); f = np.fft.rfftfreq(len(x), 1 / SR); F[(f < a) | (f >= b)] = 0; return np.fft.irfft(F, len(x), axis=0)
def facts(x, stops):
    out = {}
    for a, b in B:
        y = band(x, a, b); e = smooth((y ** 2).mean(1), 2205); tails = []
        for s in stops:
            i = int((s - .15) * SR); w = e[i:i + int(.5 * SR)]; ref = np.median(e[i - int(.3 * SR):i]); n = i + int(np.argmax(w < ref / 2)); tails.append([10 * np.log10(e[min(len(e) - 1, n + int(t * SR))] / ref + 1e-9) for t in AT])   # from where it has fallen by 3 dB
        z = y[int(1 * SR):int(13 * SR)]; mid, side = z.mean(1), (z[:, 0] - z[:, 1]) / 2; out[a] = (np.mean(tails, 0), np.corrcoef(z.T)[0, 1], 10 * np.log10((side ** 2).mean() / (mid ** 2).mean()))
    return out
if __name__ == "__main__":
    real = oc.get(sys.argv[1])[:(END + 6) * SR]; V = [rs.HALL] + [{**rs.HALL, **json.loads(v)} for v in sys.argv[2:]]
    with ThreadPoolExecutor(6) as ex: X = list(ex.map(play, V))
    A, Q = oc.spec(X[0]), oc.spec(real); path, _ = oc.align(oc.chroma(A), oc.chroma(Q)); T = lambda t: float(np.interp(t * SR / oc.HOP, np.arange(len(path)), path) * oc.HOP / SR); S = (4.70, 11.24)
    # the stop in the recording: the steepest fall within half a second of where the alignment puts it
    e = 10 * np.log10(smooth((real ** 2).mean(1), 4410)[::441] + 1e-12); find = lambda t: max(range(int((t - .5) * 100), int((t + .5) * 100)), key=lambda i: e[i] - e[i + 15]) / 100 + .07
    R = facts(real, [find(T(s)) for s in S]); print("stops in the recording at", ["%.2f" % find(T(s)) for s in S]); M = [facts(x, S) for x in X]
    print("dB below the held sound after      " + " ".join("%5d" % (1000 * t) for t in AT) + " ms | left and right alike | side against middle, dB")
    for a, b in B:
        for n, q in [("real", R)] + [(json.dumps({k: w for k, w in v.items()}), m) for v, m in zip(V, M)]: print(("%d-%d %s" % (a, b, n[:44].replace('"', ""))).ljust(35) + " ".join("%5.1f" % v for v in q[a][0]) + "    | %5.2f | %5.1f" % q[a][1:])
