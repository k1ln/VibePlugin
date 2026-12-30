"""Is there as much vibrato at the end of a sentence as in the middle? Soloists playing alone, from the folder vibrato_measure.py filled:
    python3 phrase_check.py <folder>
The end of a sentence: the last note before a rest, or before a place where the player clearly breathes. Compared with other notes of the same length by the same player."""
import sys, numpy as np, vibrato_net as V
P = V.read(sys.argv[1]); R = []; W = {k: [] for k in ("end", "middle")}
for n, p in enumerate(P):
    on, off, s = p["on"], p["off"], p["s"]
    gap = np.append(on[1:] - off[:-1], 9.); before = np.append(9., gap[:-1]); L = p["real"]
    for i in np.where(p["known"] & (L > .5))[0]:
        if .12 < gap[i] < .3: continue                         # neither clearly the one nor the other
        end = gap[i] >= .3; q = s[i][np.isfinite(s[i])]
        if not end and (before[i] > .3 or i == 0): continue    # first notes of a sentence are neither
        r = p["r"][i] if np.ndim(p["r"][i]) == 0 else np.nanmean(p["r"][i])
        R.append((n, end, L[i], p["v"][i], np.mean(q[q > 0]) if (q > 0).any() else np.nan, r))
        if len(q) >= 9 and (q > 0).any(): t = np.array_split(q, 3); W["end" if end else "middle"].append([(k > 0).mean() for k in t] + [k.mean() for k in t])
R = np.array(R, float); print(len(P), "movements;", int(R[:, 1].sum()), "ends of sentences,", int((R[:, 1] == 0).sum()), "notes inside, all over 0.5 s")
for a, b in ((.5, .8), (.8, 1.3), (1.3, 9)):
    m = (R[:, 2] >= a) & (R[:, 2] < b); print("%.1f to %.1f s" % (a, b))
    for e, nm in ((0, "inside"), (1, "end")):
        q = R[m & (R[:, 1] == e)]; print("   %-7s %5d notes, with vibrato %3.0f %%, width %4.1f cents, %.1f per second" % (nm, len(q), 100 * q[:, 3].mean(), np.nanmedian(q[:, 4]), np.nanmedian(np.where(q[:, 5] > 0, q[:, 5], np.nan))))
d = []; w = []                                                 # the same player in the same movement, notes of like length
for n in np.unique(R[:, 0]):
    q = R[R[:, 0] == n]
    for a, b in ((.5, .8), (.8, 1.3), (1.3, 9)):
        z = q[(q[:, 2] >= a) & (q[:, 2] < b)]; x, y = z[z[:, 1] == 1], z[z[:, 1] == 0]
        if len(x) > 1 and len(y) > 3: d.append((x[:, 3].mean() - y[:, 3].mean(), len(x), n)); u, v = np.nanmedian(x[:, 4]) if np.isfinite(x[:, 4]).any() else np.nan, np.nanmedian(y[:, 4]) if np.isfinite(y[:, 4]).any() else np.nan; w.append((np.log(u / v), len(x), n))
d, w = np.array(d), np.array(w); w = w[np.isfinite(w[:, 0])]; rng = np.random.default_rng(0)
def spread(t):
    ids = np.unique(t[:, 2]); g = [t[t[:, 2] == i] for i in ids]; b = []
    for _ in range(1000): z = np.concatenate([g[k] for k in rng.integers(0, len(g), len(g))]); b.append(np.average(z[:, 0], weights=z[:, 1]))
    return np.average(t[:, 0], weights=t[:, 1]), *np.percentile(b, [5, 95])
print("same movement, same length, end against inside: share with vibrato %+.0f points (%+.0f to %+.0f)" % tuple(100 * v for v in spread(d)), "| width %+.0f %% (%+.0f to %+.0f)" % tuple(100 * (np.exp(v) - 1) for v in spread(w)))
for k, v in W.items(): v = np.array(v); print("within one swinging note,", k.ljust(7), "first, middle, last third: share swinging", " ".join("%3.0f" % (100 * x) for x in v.mean(0)[:3]), "%| width", " ".join("%4.1f" % x for x in v.mean(0)[3:]), "cents", len(v))
# music without rests: a sentence also ends on a note at least twice as long as those around it; against notes of the same length among their like
R = []
for n, p in enumerate(P):
    L = p["real"]; on = p["on"]; ioi = np.append(np.diff(on), 9.)
    for i in range(3, len(on) - 3):
        if not p["known"][i] or L[i] < .5: continue
        a = np.median(ioi[i - 3:i]); b = np.median(ioi[i + 1:i + 3]); k = ioi[i] / max(a, .03); q = p["s"][i][np.isfinite(p["s"][i])]
        if k > 2 or k < 1.3: R.append((n, k > 2, L[i], p["v"][i], np.mean(q[q > 0]) if (q > 0).any() else np.nan))
R = np.array(R, float); d = []; w = []
for n in np.unique(R[:, 0]):
    for a, b in ((.5, .8), (.8, 1.3), (1.3, 9)):
        z = R[(R[:, 0] == n) & (R[:, 2] >= a) & (R[:, 2] < b)]; x, y = z[z[:, 1] == 1], z[z[:, 1] == 0]
        if len(x) > 1 and len(y) > 1:
            d.append((x[:, 3].mean() - y[:, 3].mean(), min(len(x), len(y)), n)); u, v = [np.nanmedian(q[:, 4]) if np.isfinite(q[:, 4]).any() else np.nan for q in (x, y)]; w.append((np.log(u / v), min(len(x), len(y)), n))
d, w = np.array(d), np.array(w); w = w[np.isfinite(w[:, 0])]
print("%d long notes that close a run of short ones, against %d of the same length among their like:" % (R[:, 1].sum(), (R[:, 1] == 0).sum()), "share %+.0f points (%+.0f to %+.0f)" % tuple(100 * v for v in spread(d)), "| width %+.0f %% (%+.0f to %+.0f)" % tuple(100 * (np.exp(v) - 1) for v in spread(w)))
