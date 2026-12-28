"""A held note swept piano -> forte -> piano with the mod wheel: level and brightness must follow, without clicks."""
import sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "fit"))
from renderer import Renderer
import data, metric

R, sr, bad = Renderer(), 44100, 0
for midi in (55, 67, 76, 86):
    T = 6.0
    ramp = [[t, 1, float(1 - abs(t - 3) / 3)] for t in np.arange(0, T, 0.01)]
    x = R.render(style=0, midi=midi, vel=0.0, off=T, dur=T + 0.3, ramp=ramp, vib=[0, 0, 0])
    e = data.envelope(x, 512, 4096)
    db = 20 * np.log10(e + 1e-9)
    at = lambda t: int(t * sr / 512)
    levels = [float(np.median(db[at(t) - 10: at(t) + 10])) for t in (0.6, 1.8, 3.0, 4.2, 5.4)]
    def centroid(t):
        s = x[int(t * sr): int(t * sr) + 8192]
        S = np.abs(np.fft.rfft(s * np.hanning(len(s))))
        return float((S * np.fft.rfftfreq(len(s), 1 / sr)).sum() / S.sum())
    bright = [centroid(t) for t in (0.6, 2.9, 5.4)]
    # a click would be a sample step far above what the waveform itself does
    d = np.abs(np.diff(x[sr // 2: int(T * sr)]))
    d2 = np.array([d[i: i + 2048].max() for i in range(0, len(d) - 2048, 1024)])
    jump = float(np.max(d2[1:] / (d2[:-1] + 1e-9)))
    f, ap = data.f0_track(x[sr: 5 * sr], data.hz(midi))
    cents = 1200 * np.log2(f[ap < 0.2] / data.hz(midi))
    rise = levels[2] - levels[0]
    ok = rise > 4 and levels[0] < levels[1] < levels[2] > levels[3] > levels[4] and jump < 2.0 and abs(np.median(cents)) < 8
    bad += not ok
    print(f"midi {midi}: level dB {[round(v, 1) for v in levels]}  brightness Hz {[int(v) for v in bright]}  "
          f"worst step ratio {jump:.2f}  pitch {np.median(cents):+.1f} cents (spread {np.std(cents):.1f})  {'ok' if ok else 'FAIL'}")
sys.exit(1 if bad else 0)
