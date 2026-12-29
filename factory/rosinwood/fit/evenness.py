"""The fitted body makes some notes 10 dB and more quieter than their neighbours, and at mezzopiano those
drop out of hearing. Measure every bowed pitch and store a level correction per violin and semitone.
It takes most of the difference out, not all of it. Loudness only: the match score does not see it.
    python3 fit/evenness.py && node build.mjs"""
import env  # noqa: F401
import json
import subprocess
from multiprocessing import Pool
import numpy as np
from pathlib import Path
import metric, tables

LOW, HIGH = 55, 100
SHARE, CUT, BOOST = 0.7, -6.0, 9.0
HERE = Path(__file__).resolve().parent

def level(args):
    from renderer import Renderer
    violin, notes = args
    R = Renderer()
    return [np.mean([metric.lufs(R.render(style=0, violin=violin, midi=m, vel=v, off=2.0, dur=2.0, stereo=True)[int(.6 * 44100):])
                     for v in (0.45, 0.85)]) for m in notes]

def levels(violin):
    notes = list(range(LOW, HIGH + 1))
    with Pool(6) as pool:  # a new pool each time: the renderers must load the build just made
        parts = pool.map(level, [(violin, notes[i::6]) for i in range(6)], chunksize=1)
    out = np.zeros(len(notes))
    for i, p in enumerate(parts):
        out[i::6] = p
    return out

if __name__ == "__main__":
    model = tables.read()
    model.pop("even", None)
    tables.write(model)
    build = lambda: subprocess.run(["node", str(HERE.parent / "build.mjs")], check=True)
    build()
    even = []
    for violin in (0, 1):
        l = levels(violin)
        # aim so that the usual playing range (G3 to G6) is neither louder nor quieter on average than before
        lo, hi = l.min(), l.max()
        for _ in range(40):
            aim = (lo + hi) / 2
            fix = np.clip(SHARE * (aim - l), CUT, BOOST)
            lo, hi = (aim, hi) if fix[:37].mean() < 0 else (lo, aim)
        even.append([round(float(v), 2) for v in fix])
        print(f"violin {violin}: spread {l.std():.1f} dB, quietest {l.min() - np.median(l):.1f} dB under the middle note")
    model["even"] = even
    tables.MODEL.write_text(json.dumps(model))
    tables.write(model)
    build()
    for violin in (0, 1):
        l = levels(violin)
        print(f"violin {violin} corrected: spread {l.std():.1f} dB, quietest {l.min() - np.median(l):.1f} dB under the middle note")
