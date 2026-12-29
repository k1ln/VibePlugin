"""Listening files: for each violin and style, a few notes as recording, then model, then recording, then model,
both at the same loudness. python3 fit/compare.py [outdir]"""
import env  # noqa: F401
import sys
from pathlib import Path
import numpy as np
from scipy.io import wavfile
import metric, targets, space
from data import SR
from renderer import Renderer

out = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parents[1] / "demo/real-then-model")
out.mkdir(parents=True, exist_ok=True)
R = Renderer()
groups = {}
for r in targets.load_all():
    groups.setdefault((r["violin"], r["sid"]), []).append(r)
for (v, sid), recs in sorted(groups.items()):
    # held-out pitches where there are any: notes the model was never fitted on
    pool = [r for r in recs if r["held"]] or recs
    loud = [r for r in pool if r["vel"] >= 0.55] or pool
    parts = []
    for r in targets.spread(loud, 4):
        real = targets.real_audio(r)
        model = targets.play(R, r)
        for x in (real, model):
            y = metric.normalise(x, -23.0)
            y *= min(1.0, 0.98 / (np.abs(y).max() + 1e-9))
            fade = min(441, len(y))
            y = y if y.ndim == 2 else np.stack([y, y], 1)
            y[-fade:] *= np.linspace(1, 0, fade)[:, None]
            parts += [y, np.zeros((SR // 3, 2))]
        parts.append(np.zeros((SR // 2, 2)))
    name = space.STYLES[sid].lower().replace(" ", "-")
    wavfile.write(out / f"violin-{'AB'[v]}-{sid:02d}-{name}.wav", SR, (np.concatenate(parts) * 32767).astype(np.int16))
print("written to", out)
