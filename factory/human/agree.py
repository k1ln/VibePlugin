"""How well does one player foretell another in the same piece, beat by beat, and how well do all the others together? That is what the network's exam is to be held against."""
import pickle, itertools, numpy as np
P = [p for p in pickle.load(open("cache/data.pkl", "rb")) if "Solo" in p["kind"]]; by = {}
for p in P: by.setdefault((p["work"].replace(" ", ""), len(p["y"]), round(float(p["notes"][:, 2].sum()))), []).append(p)
c = lambda a, b, m: np.corrcoef(a[m], b[m])[0, 1]; one, many = {}, {}
for t, v in by.items():
    v = list({p["who"]: p for p in v}.values())
    if len(v) < 2: continue
    kind = v[0]["kind"]
    for a in v:
        r = [[c(a[k], b[k], a["ok"] & b["ok"]) for k in ("y", "loud")] + [int((a["ok"] & b["ok"]).sum())] for b in v if b is not a and (a["ok"] & b["ok"]).sum() > 30]
        if r: one.setdefault((kind, a["may"]), []).append(np.average(np.array(r)[:, :2], 0, np.array(r)[:, 2]).tolist() + [r[0][2]])
        if len(v) > 4:
            q = []
            for k in ("y", "loud"): m = np.ma.array([b[k] for b in v if b is not a], mask=[~b["ok"] for b in v if b is not a]).mean(0); q.append(c(a[k], np.ma.filled(m, 0), a["ok"] & ~np.ma.getmaskarray(m)))
            many.setdefault((kind, a["may"]), []).append(q + [int(a["ok"].sum()), len(v)])
for nm, d in (("one other player", one), ("the mean of all others (4 or more)", many)):
    for k, r in sorted(d.items()): r = np.array(r); w = r[:, 2]; print(f"{nm:36s} {k[0]:12s} {'may be learnt' if k[1] else 'test only':14s} {len(r):4d} | tempo {np.average(r[:,0], weights=w):.2f} loudness {np.average(r[:,1], weights=w):.2f}")
