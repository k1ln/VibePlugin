"""Evens out the single players: a note the wood makes much louder or softer than its neighbours comes back to within ROOM dB of them.
    node fit/chairs.mjs > levels.json ; python3 fit/chairs.py levels.json [--write]      (with rosinwood.wasm: the Violin plugin)  (adds to what dsp/ensemble.ts has already)"""
import sys, json, re, numpy as np
ROOM = 1.5; SRC = "dsp/ensemble.ts"; LOW = (55, 55, 55, 48, 36); d = json.load(open(sys.argv[1])); L = []; V = len(d) == 1
if V: SRC = "dsp/plugin.ts"
for s, lo in zip((0,) if V else (0, 6, 7, 8, 9), LOW): v = d[str(s)]; ks = sorted(map(int, v)); L.append(np.array([v[str(k)] for k in ks]))
def trend(y, w=5.):
    """the slow line through the notes, outliers left out"""
    x = np.arange(len(y)); m = np.ones(len(y))
    for _ in range(4):
        W = np.exp(-.5 * ((x[:, None] - x) / w) ** 2) * m; t = np.array([np.polyval(np.polyfit(x - i, y, 1, w=np.sqrt(W[i] + 1e-9)), 0) for i in x]); r = y - t; m = 1 / (1 + (r / 3) ** 2)
    return t
T = [trend(y) for y in L]; dev = [y - t for y, t in zip(L, T)]
if not V: n = min(len(x) for x in dev[:3]); same = np.mean([x[:n] for x in dev[:3]], 0)          # three violins of one wood: what they share is the wood, the rest is chance
for i in range(0 if V else 3): dev[i][:n] = same
for nm, t, e in zip(("solo", "II", "III", "viola", "cello"), T, dev): print("%-6s level %.1f dB, notes off their neighbours: typical %.1f, most %+.1f %+.1f" % (nm, t.mean(), e.std(), e.min(), e.max()))
if "--write" in sys.argv:
    s = open(SRC).read(); m = re.search(r"const %s_EVEN: StaticArray<f64> = \[([^\]]*)\]" % ("VIOLIN" if V else "CHAIR"), s); old = np.array([float(v) for v in m[1].split(",")]).reshape(-1, 50); new = old.copy()
    for i, e in enumerate(dev): c = -(e - np.clip(e, -ROOM, ROOM)); new[i] += np.concatenate([c, np.zeros(50)])[:50]
    new = np.clip(new, -12, 9); s = s[:m.start(1)] + ",\n  ".join(", ".join("%.1f" % v for v in r) for r in new) + s[m.end(1):]; open(SRC, "w").write(s)
