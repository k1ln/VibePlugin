"""Spoken labels for the comparison files, so one can hear which is which ("real", "plugin", ...). macOS voices."""
import subprocess, tempfile, os, functools
import env, numpy as np
SR = 44100

@functools.lru_cache(None)
def word(text, voice="Samantha"):
    with tempfile.TemporaryDirectory() as d:
        a, b = d + "/a.aiff", d + "/b.f32"
        subprocess.run(["say", "-v", voice, "-o", a, text], check=True)
        subprocess.run(["ffmpeg", "-v", "error", "-i", a, "-f", "f32le", "-ac", "1", "-ar", str(SR), b], check=True)
        x = np.fromfile(b, np.float32).astype(float)
    on = np.flatnonzero(abs(x) > .01); assert len(on), "no speech was made"
    x = x[on[0]:on[-1] + 1000]; x *= .09 / np.sqrt((x ** 2).mean())
    return np.repeat(np.r_[x, np.zeros(int(.35 * SR))][:, None], 2, 1)
