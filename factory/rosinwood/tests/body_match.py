"""The fitter's body response must be the engine's: render a note with and without the body and compare."""
import sys, copy
from pathlib import Path
import numpy as np
import torch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fit"))
import env  # noqa: F401
from renderer import Renderer
import tables, body

R = Renderer()
model = tables.read()
rng = np.random.default_rng(3)
start = tables.start_body()
start[5::3] = [float(v) for v in rng.uniform(-10, 10, tables.NPEAK)]
job = dict(style=7, violin=0, midi=62, vel=0.8, off=1.0, dur=1.0, params={12: 0.0, 14: 0.25, 23: 0.0, 1: 0.0})  # quiet, so the output soft-clipper stays out of it
dry = R.render(**job, dry=True)
wet = R.render(**job, body=start)
H = body.Body(start).response().detach().numpy()
n = 1 << 17
want = np.abs(np.fft.rfft(dry, n)) ** 2 * np.interp(np.fft.rfftfreq(n, 1 / 44100), np.linspace(0, 22050, len(H)), H)
# the plugin's fixed bass cut and voicing for violin A (dsp/plugin.ts), which the fitter does not see
z = np.exp(-2j * np.pi * np.fft.rfftfreq(n, 1 / 44100) / 44100)
def peak(f, db, q):
    w = 2 * np.pi * f / 44100; al = np.sin(w) / 2 / q; A = 10 ** (db / 40); c = 2 * np.cos(w)
    return np.abs((1 + al * A - c * z + (1 - al * A) * z ** 2) / (1 + al / A - c * z + (1 - al / A) * z ** 2)) ** 2
want *= peak(188, -15, 4) * peak(370, 3, 1.6) * peak(830, -4, 1.2)
got = np.abs(np.fft.rfft(wet, n)) ** 2
# third-octave bands
f = np.fft.rfftfreq(n, 1 / 44100)
edges = 150 * 2 ** (np.arange(0, 20) / 3)
diff = []
for lo, hi in zip(edges[:-1], edges[1:]):
    m = (f >= lo) & (f < hi)
    diff.append(10 * np.log10(got[m].sum() / want[m].sum()))
diff = np.array(diff) - np.median(diff)
print("engine body vs fitter body, third-octave error dB: max %.2f  mean %.2f" % (np.abs(diff).max(), np.abs(diff).mean()))
sys.exit(0 if np.abs(diff).max() < 1.5 else 1)
