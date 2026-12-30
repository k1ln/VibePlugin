"""Is the violin as rich as a real one? Held notes of the recorded violin (audio/Strings/Solo Violin) against both plugins.

    python3 fit/bright.py [strings.wasm ...]     # tone in half-octave steps by string, buzz and hiss as in fit/cello.py
"""
import sys, os, json
from concurrent.futures import ProcessPoolExecutor
import env, numpy as np, data, cello
SR = 44100; HERE = cello.HERE; REG = [(55, 62, "G string"), (62, 69, "D string"), (69, 76, "A string"), (76, 101, "E string")]

def one(r):
    x = data.audio(r); x = x[int(.25 * SR):int(1.25 * SR)]; f = cello.facts(x, r["midi"]) if len(x) > .5 * SR else None
    return f and dict(f, set=r["set"], dyn=r["dyn"])
def real():
    rs = [r for r in data.index() if (r["style"] == "sus" or r["style"] == "arco-normal")]
    with ProcessPoolExecutor(8) as ex: return [x for x in ex.map(one, rs) if x]
def show(name, rows):
    for a, b, s in REG:
        r = [x for x in rows if a <= x["midi"] < b]
        if r: print(f"{name:12s}{s:9s}{len(r):4d} " + " ".join(f"{v:5.0f}" for v in np.median([x['tone'] for x in r], 0)) + f"   {np.median([x['buzz'] for x in r]):.2f}  {np.nanmedian([x['hiss'] for x in r]):5.1f}")
if __name__ == "__main__":
    ref = real(); print(" " * 25 + "".join(f"{h:6.0f}" for h in cello.HZ) + "   buzz  hiss")
    for s in "AB": show("real " + s, [r for r in ref if r["set"] == s])
    keys = [dict(midi=m, vel=v) for m in sorted({r["midi"] for r in ref}) for v in (.4, .6, .8)]
    for w in sys.argv[1:] or [HERE + "/../strings.wasm"]:
        for v in (.4, .6, .8):
            g = cello.model([k for k in keys if k["vel"] == v], w, who=1); show(f"plugin {v}", [x for x in g.values() if x])
