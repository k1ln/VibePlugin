"""What must hold whatever the fit does: it stays in tune, never blows up, sounds in every style,
falls silent after release, and behaves the same at any sample rate."""
import sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fit"))
import env  # noqa: F401
from renderer import Renderer
import data, space

R, fails = Renderer(), []
def check(ok, what):
    if not ok:
        fails.append(what)
        print("FAIL", what)

def cents(x, midi, sr):
    f, ap = data.f0_track(x[int(.4 * sr): int(1.2 * sr)], data.hz(midi), sr=sr)
    return float(np.median(1200 * np.log2(f / data.hz(midi)))), float(np.median(ap))

# intonation of the held note, both violins, three sample rates
worst = 0.0
for violin in (0, 1):
    for sr in (44100, 48000, 96000):
        for midi in range(55, 101, 5):
            for vel in (0.2, 0.9):
                x = R.render(style=0, violin=violin, midi=midi, vel=vel, off=1.3, dur=1.3, vib=[0, 0, 0], sr=sr)
                c, ap = cents(x, midi, sr)
                worst = max(worst, abs(c))
                check(abs(c) < 15 and ap < 0.2, f"pitch violin {violin} sr {sr} midi {midi} vel {vel}: {c:+.1f} cents, aperiodicity {ap:.2f}")
print(f"intonation: worst {worst:.1f} cents")

# every style on both violins: sounds, finite, not clipping, dies away
for violin in (0, 1):
    for sid, name in enumerate(space.STYLES):
        for midi, vel in ((55, 1.0), (69, 0.2), (88, 0.7)):
            x = R.render(style=sid, violin=violin, midi=midi, vel=vel, off=0.8, dur=4.0)
            peak = np.abs(x).max() if np.isfinite(x).all() else np.inf
            tail = np.abs(x[-4410:]).max()
            check(np.isfinite(x).all(), f"{name} v{violin} midi {midi}: not finite")
            check(0.003 < peak <= 1.0, f"{name} v{violin} midi {midi}: peak {peak:.4f}")
            check(tail < 0.02 * max(peak, 1e-9), f"{name} v{violin} midi {midi}: still sounding 3 s after release ({tail / max(peak, 1e-9):.3f})")

# every control at its ends
for i, lo, hi in ((2, 0, 1), (3, 0, 1), (4, 0, 1), (5, 0, 1), (6, 0, 1), (7, 0, 1), (8, 0, 2), (9, .5, 1.5), (10, -1, 1), (11, .7, 1.4), (12, 0, 1), (14, 0, 1),
                  (16, 0, 1), (17, 0, 1), (18, 0, 1), (19, 0, 1), (20, 0, 1.5), (21, 0, 1), (22, 0, 1), (23, 0, 1)):
    for v in (lo, hi):
        for midi in (55, 93):
            x = R.render(style=0, midi=midi, vel=0.9, off=1.0, dur=1.5, params={i: v})
            check(np.isfinite(x).all() and np.abs(x).max() <= 1.0, f"param {i}={v} midi {midi}")

print("behaviour:", "ok" if not fails else f"{len(fails)} failures")
sys.exit(1 if fails else 0)
