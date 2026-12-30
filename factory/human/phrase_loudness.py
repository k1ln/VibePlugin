"""What a soloist's bow does with loudness, seen from what is known while playing (nothing of what is to come): regression over all recordings of players alone.
    python3 phrase_loudness.py <folder from vibrato_measure.py>"""
import sys, glob, json, numpy as np
X, Y, G = [], [], []; names = ["height above the last 8 notes (octave)", "step up from last note (octave)", "first note after a rest", "second", "log2 length of last note / usual", "time since rest /4 s (to 1)", "time since rest squared", "last note's own level (10 dB)", "long note (over .5 s)"]
for f in sorted(glob.glob(sys.argv[1] + "/*.npz")):
    z = np.load(f); m = json.loads(str(z["meta"])); n = z["notes"]; L = z["level"].astype(float); on = z["start"] if "start" in z else n[:, 0]; on = np.where(np.isfinite(on), on, n[:, 0]); off = n[:, 1]; key = n[:, 2]; ok = np.isfinite(L)
    if ok.sum() < 60: continue
    base = np.array([np.nanmedian(L[max(0, i - 40):i + 41]) if ok[max(0, i - 40):i + 41].any() else np.nan for i in range(len(L))]); D = L - base; since = on[0]; k = 0; ioi = np.diff(on, prepend=on[0] - 1); med = np.median(ioi[1:])
    for i in range(1, len(L)):
        if on[i] - off[i - 1] > .2: since = on[i]; k = 0
        else: k += 1
        if ok[i] and ok[i - 1] and i > 8 and abs(D[i]) < 15:
            t = min(1, (on[i] - since) / 4); X.append([(key[i] - key[i - 8:i].mean()) / 12, (key[i] - key[i - 1]) / 12, k == 0, k == 1, np.clip(np.log2(max(ioi[i], .03) / med), -2, 2), t, t * t, np.clip(D[i - 1], -10, 10) / 10, z["real"][i] > .5]); Y.append(D[i]); G.append(m["who"])
X = np.array(X, float); Y = np.array(Y); G = np.array(G); print(len(Y), "notes,", len(set(G)), "players; loudness of a note strays by %.1f dB" % Y.std())
def fit(m): A = np.c_[X[m], np.ones(m.sum())]; return np.linalg.lstsq(A.T @ A + 1e-3 * len(A) * np.eye(A.shape[1]) * .01, A.T @ Y[m], rcond=None)[0]
b = fit(np.ones(len(Y), bool)); P = {g: fit(G == g) for g in set(G) if (G == g).sum() > 800}
for i, n in enumerate(names): v = [p[i] for p in P.values()]; print("%-42s %+5.2f dB   players %+5.2f to %+5.2f" % (n, b[i], np.percentile(v, 15), np.percentile(v, 85)))
r = [];
for g in P: p = fit(G != g); m = G == g; r.append(np.corrcoef(np.c_[X[m], np.ones(m.sum())] @ p, Y[m])[0, 1])
print("foretells the loudness of a player never heard: correlation %.2f; without the last note's level %.2f" % (np.mean(r), np.mean([np.corrcoef(np.c_[X[G == g][:, [0, 1, 2, 3, 4, 5, 6, 8]], np.ones((G == g).sum())] @ np.linalg.lstsq(np.c_[X[G != g][:, [0, 1, 2, 3, 4, 5, 6, 8]], np.ones((G != g).sum())], Y[G != g], rcond=None)[0], Y[G == g])[0, 1] for g in P])))
