"""Fast passages of violinists playing alone (Bach, bach-violin dataset), against the plugin playing the very same notes at the same moments.

    python3 fit/fast_solo.py <bach-violin folder> "file.wasm|61=0|lab" ...
Every note is taken from the moment it overtakes the one before to the moment the next one overtakes it (the alignments are only good to 32 ms).
"""
import sys, os, csv, json, subprocess, tempfile, numpy as np
from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor
from scipy.signal import butter, sosfiltfilt, oaconvolve
SR = 44100; HERE = os.path.dirname(os.path.abspath(__file__)); W = 551
# recording, movement's file, from second, to second of the movement
R = [("isabella-stewart-gardner", "karen-gomyo_bwv1006", 1, 20, 44), ("oliver-colbentson", "oliver-colbentson_bwv1006", 1, 20, 44), ("ko-donghwi", "ko-donghwi_bwv1001", 4, 20, 44), ("john-garner", "john-garner_bwv1002", 4, 10, 34), ("emil-telmanyi", "emil-telmanyi_bwv1006", 1, 20, 44)]
def rows(f): return list(csv.DictReader(open(f)))
def load(B, r):
    c, n, m, a, b = r; f = "%s/%s_mov%d" % (c, n, m); I = [x for x in rows(B + "/info.csv") if x["filename"] == "%s_mov%d" % (n, m)][0]
    A, N = rows(B + "/alignments/" + f + ".csv"), rows(B + "/notes/" + f + ".csv"); q = [(float(x["start"]), float(x["end"]), int(y["pitch"])) for x, y in zip(A, N)]
    src = B + "/audio/" + c + "/" + I["source_filename"]; s = I["start"]; at = 0.0
    if s and s != "-": h = [float(v) for v in s.split(":")]; at = h[-1] + 60 * h[-2] + (3600 * h[-3] if len(h) > 2 else 0)
    x = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-ss", str(at + a - 1), "-t", str(b - a + 2), "-i", src, "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"], capture_output=True, check=True).stdout, np.float32).reshape(-1, 2).astype(float)
    return x, [(s - a + 1, e - a + 1, k) for s, e, k in q if a <= s < b - .3]
def bank(m, f, H=6): # level of the first overtones over time
    t = np.arange(len(m)); w = np.hanning(W) / W * 4; return np.array([abs(oaconvolve(m * np.exp(-2j * np.pi * h * f * t / SR), w, "same")) ** 2 if h * f < 15000 else np.zeros(len(m)) for h in range(1, H + 1)])
def own(f, others): # overtones of a note that are not overtones of its neighbours too
    return [h for h in range(1, 5) if all(min(abs(h * f - j * g) for j in range(1, 12)) > 110 for g in others)]
MS = np.arange(-50, 101, 10)
def measure(a):
    x, N, off = a; first = off is None; off = off or 0.0; m = sosfiltfilt(butter(3, 180, "high", fs=SR, output="sos"), x.mean(1)); F = [440 * 2 ** ((k - 69) / 12) for _, _, k in N]; cut, OLD, NEW, ALL = {}, [], [], []
    for i in range(1, len(N)):
        if N[i][2] == N[i - 1][2] or N[i][0] - N[i - 1][0] > .22: continue
        p = int((N[i][0] + off - .16) * SR); y = m[max(0, p):p + int(.34 * SR)]
        if p < 0 or len(y) < .33 * SR: continue
        ha, hb = own(F[i - 1], [F[i]]), own(F[i], [F[i - 1]])
        if not ha or not hb: continue
        ea, eb = (10 * np.log10(sum(bank(y, f, 4)[h - 1] for h in hs) + 1e-12) for f, hs in ((F[i - 1], ha), (F[i], hb))); ea -= np.percentile(ea, 95); eb -= np.percentile(eb, 95)
        z = np.arange(int(.09 * SR), int(.23 * SR)); d = eb[z] - ea[z]; c = np.flatnonzero((d[1:] > 0) & (d[:-1] <= 0))
        if not len(c): continue
        o = z[0] + c[np.argmin(abs(c - .07 * SR))]; cut[i] = p + o; g = o + (MS * SR / 1000).astype(int)
        if g[-1] < len(y): OLD.append(ea[g]); NEW.append(eb[g]); al = 10 * np.log10(np.convolve(y * y, np.hanning(661) / 330, "same") + 1e-12)[g]; ALL.append(al - np.median(al))
    if first: return np.median([cut[i] / SR - N[i][0] for i in cut])
    L, C, S, T, K, J, B = [], [], [], [], [], [], []
    lo, hi, top = (sosfiltfilt(butter(4, q, "band", fs=SR, output="sos"), m) for q in ((300, 2000), (2000, 5000), (5000, 10000)))
    for i in cut:
        if i + 1 not in cut: continue
        a, b = cut[i], cut[i + 1]
        if not .05 * SR < b - a < .2 * SR: continue
        y = m[a - W:b + W]; h = bank(y, F[i])[:, W:-W]; e = 10 * np.log10(h[:4].sum(0) + 1e-12); L.append(e.max()); K.append(N[i][2]); g = 10 * np.log10(h.mean(1) + 1e-12); C.append(g[1:] - g[0])
        S.append(np.interp(np.linspace(0, len(e) - 1, 8), np.arange(len(e)), e) - e.max()); T.append(np.argmax(e) / len(e)); J.append(1000 * (cut[i] / SR - N[i][0]))
        B.append([10 * np.log10((q[a:b] ** 2).mean() / (lo[a:b] ** 2).mean() + 1e-12) for q in (hi, top)])
    L, C, S, T, K, B = map(np.array, (L, C, S, T, K, B)); res = np.diff(L) / 2 ** .5; same = [C[K == k].std(0, ddof=1) for k in set(K) if (K == k).sum() > 3]
    return dict(n=len(L), loud=res.std(), colour=np.mean(same, 0), shape=S.std(0).mean(), crest=T.std(), mean=S.mean(0), bright=np.median(B, 0), brightsd=B.std(0), reg=np.array([np.median(B[(K >= a) & (K < b)], 0) if ((K >= a) & (K < b)).sum() > 7 else [np.nan] * 2 for a, b in ((55, 69), (69, 76), (76, 81), (81, 95))]).T.ravel(), old=np.median(OLD, 0), new=np.median(NEW, 0), whole=np.median(ALL, 0), swing=np.median([v.max() - v.min() for v in ALL]))
def line(r): return "%4d | %4.1f | %s | %4.1f | %4.2f | %s | %s +- %s | %4.1f" % (r["n"], r["loud"], " ".join("%4.1f" % v for v in r["colour"]), r["shape"], r["crest"], " ".join("%5.1f" % v for v in r["mean"]), " ".join("%5.1f" % v for v in r["bright"]), " ".join("%.1f" % v for v in r["brightsd"]), r["swing"])
if __name__ == "__main__":
    B, V = sys.argv[1], sys.argv[2:]; d = tempfile.mkdtemp(); pick = [R[int(i)] for i in os.environ.get("ONLY", "0 1 2 3 4").split()]; D = [load(B, r) for r in pick]
    def play(a):
        i, j = a; w, p, lab = (V[i].split("|") + ["", ""])[:3]; o = d + "/%d_%d" % a; json.dump(D[j][1], open(o + ".json", "w")); subprocess.run(["node", HERE + "/rosin.mjs", o + ".json", o, w, json.dumps({z.split("=")[0]: float(z.split("=")[1]) for z in p.split(",") if z}), lab], check=True); x = np.fromfile(o, np.float32).astype(float); return np.repeat(x[:, None], 2, 1)
    with ThreadPoolExecutor(6) as ex: Y = list(ex.map(play, [(i, j) for i in range(len(V)) for j in range(len(D))]))
    X = [(D[j][0], D[j][1]) for j in range(len(D))] + [(Y[i * len(D) + j], D[j][1]) for i in range(len(V)) for j in range(len(D))]
    with ProcessPoolExecutor(8) as ex: off = list(ex.map(measure, [(x, n, None) for x, n in X])); Q = list(ex.map(measure, [(x, n, float(o)) for (x, n), o in zip(X, off)]))
    print("notes | loud. next | colour, same key again, overtones 2-6 | shape | crest | mean shape, 8 steps | 2-5k, 5-10k against 0.3-2k +- | dip at the change")
    avg = lambda q: {k: np.nanmean([r[k] for r in q], 0) for k in q[0]}; n = len(D)
    for j, r in enumerate(pick): print("%-22s" % (r[1][:12] + r[1][-5:]), line(Q[j]))
    for i, v in enumerate(["REAL, mean"] + V): print("%-22s" % v.split("/")[-1][-22:], line(avg(Q[i * n:i * n + n])))
    print("brightness by register, keys 55- 69- 76- 81-: 2-5 kHz | 5-10 kHz")
    for i, v in enumerate(["REAL, mean"] + V): b = avg(Q[i * n:i * n + n])["reg"]; print("%-22s" % v.split("/")[-1][-22:], " ".join("%5.1f" % z for z in b[:4]), "|", " ".join("%5.1f" % z for z in b[4:]))
    print("ms from the change".ljust(27), " ".join("%5d" % v for v in MS))
    for i, v in enumerate(["REAL, mean"] + V):
        q = avg(Q[i * n:i * n + n])
        for k in ("old", "new", "whole"): print("%-22s %-5s" % (v.split("/")[-1][-22:], k), " ".join("%5.1f" % z for z in q[k]))
