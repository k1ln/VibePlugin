"""python3 atepp.py <folder with list.json and x/>  -> cache/atepp.pkl: famous pianists, matched to their scores by extra.pianists"""
import sys, json, pickle, collections, numpy as np
from concurrent.futures import ProcessPoolExecutor
import extra
def job(a):
    p, w = extra.pianists(a)
    if p: p["F"] = extra.read(p)
    return p, w
if __name__ == "__main__":
    D = sys.argv[1]; J = json.load(open(D + "/list.json"))
    with ProcessPoolExecutor(int(sys.argv[2])) as ex: R = list(ex.map(job, [(D, r) for r in J], chunksize=8))
    P = [p for p, _ in R if p]; pickle.dump(P, open("cache/atepp.pkl", "wb")); print(collections.Counter(w for _, w in R)); print(len(P), "performances | hours %.0f" % sum(np.exp(p["y"]).sum() * p["usual"] / 3600 for p in P), "| pieces", len({p["work"] for p in P}), "| pianists", len({p["who"] for p in P}), "| tempo sd %.3f loud sd %.1f" % (np.median([p["y"][p["ok"]].std() for p in P]), np.median([p["loud"][p["ok"]].std() for p in P])))
    by = collections.defaultdict(list)
    for p in P: by[p["title"], len(p["y"]), p["step"]].append(p)
    c = [[np.corrcoef(a[k][m], b[k][m])[0, 1] for k in ("y", "loud")] for v in by.values() for i, a in enumerate(v) for b in v[:i] if a["who"] != b["who"] and (m := a["ok"] & b["ok"]).sum() > 30]; print("one player foretells another: tempo %.2f loudness %.2f" % tuple(np.nanmean(c, 0)), len(c), "pairs")
