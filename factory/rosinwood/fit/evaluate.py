"""Score the model against the recordings. python3 fit/evaluate.py [--n 40] [--wav DIR]"""
import env  # noqa: F401  (first)
import sys, json
import numpy as np
from multiprocessing import Pool
import metric, targets, space

R = None

def score(r):
    global R
    from renderer import Renderer
    R = R or Renderer()
    real = targets.real_audio(r)
    y = targets.play(R, r)
    h = targets.hiss(r)
    return r["violin"], r["sid"], r["held"], metric.match(real, y), metric.tone_match(real, y), metric.match(real, y, h), metric.tone_match(real, y, h)

def evaluate(n=60, only=None, pool=None, quiet=False):
    groups = {}
    for r in targets.load_all():
        groups.setdefault((r["violin"], r["sid"], r["held"]), []).append(r)
    jobs = sum((targets.spread(v, n) for k, v in sorted(groups.items()) if only is None or k[1] in only), [])
    own = pool is None
    pool = pool or Pool(10)
    res = pool.map(score, jobs, chunksize=1)
    if own:
        pool.close()
    table = {}
    for v, s, h, *m in res:
        table.setdefault((v, s), {}).setdefault(h, []).append(m)
    if not quiet:
        print("                              | fitted pitches                  | held-out pitches")
        print("violin style                  |   n  match  tone | with hiss     |   n  match  tone | with hiss")
        for (v, s), d in sorted(table.items()):
            line = f"  {'AB'[v]}    {space.STYLES[s]:20s} |"
            for h in (False, True):
                a = np.array(d.get(h, []))
                line += (f" {len(a):3d}  {a[:, 0].mean():5.1f} {a[:, 1].mean():5.1f} | {a[:, 2].mean():5.1f} {a[:, 3].mean():5.1f}   |"
                         if len(a) else "   -      -     - |     -     -   |")
            print(line)
        for held, what in ((False, "all fitted-pitch notes"), (True, "all held-out notes")):
            a = np.array([m for v, s, h, *m in res if h == held])
            print(f"{what}: match {a[:, 0].mean():.1f}  tone {a[:, 1].mean():.1f}   |  with the recording's hiss: match {a[:, 2].mean():.1f}  tone {a[:, 3].mean():.1f}  (n={len(a)})")
    return table

if __name__ == "__main__":
    n = int(sys.argv[sys.argv.index("--n") + 1]) if "--n" in sys.argv else 24
    evaluate(n)
