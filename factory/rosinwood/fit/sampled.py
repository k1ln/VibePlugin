"""A part of a piece played by recordings of real single notes (audio/Strings_2), to hear and measure the model against: same notes, same times.

    python3 fit/sampled.py <notes.json: [[on, off, key, loudness 0-1], ...]> cello|violin out.wav [seconds]
"""
import sys, os, re, glob, json, wave
import env, numpy as np, data
SR = 44100; LEN = {"025": .25, "05": .5, "1": 1., "15": 1.5}; DYN = {"pianissimo": .2, "piano": .35, "mezzo-piano": .5, "forte": .75, "fortissimo": .95}

def shelf(who):
    S = {}
    for p in glob.glob(f"{data.ROOT}/audio/Strings_2/{who}/*_arco-normal.mp3"):
        q = re.match(rf"{who}_([A-G]s?\d)_(\d+)_([a-z-]+)_arco-normal", os.path.basename(p))
        if q and q[2] in LEN and q[3] in DYN: S.setdefault(data.midi_of(q[1]), []).append((LEN[q[2]], DYN[q[3]], p))
    return S
_c = {}
def note(p):
    if p not in _c:
        x = data.load(p); e = np.sqrt(np.convolve(x ** 2, np.ones(441) / 441, "same")); i = int(np.argmax(e > .12 * e.max())); _c[p] = x[max(0, i - 400):] / np.sqrt((x[i:i + int(.5 * SR)] ** 2).mean() + 1e-12)
    return _c[p]
def play(notes, who, end):
    S = shelf(who); y = np.zeros(int((end + 2) * SR)); notes = [n for n in notes if n[0] < end]
    for i, (a, b, k, v) in enumerate(notes):
        near = min(S, key=lambda m: (abs(m - k), m)); d = b - a
        L, D, p = min(S[near], key=lambda s: (3 * (s[0] < d - .05) + abs(np.log((s[0]) / max(d, .2))) + 2.5 * abs(s[1] - v)))
        x = note(p); r = 2 ** ((k - near) / 12); m = int(min(len(x) / r - 2, (d + .07) * SR)); t = np.arange(m) * r; x = np.interp(t, np.arange(len(x)), x)
        f = int(.07 * SR); g = np.ones(m); g[-min(f, m):] *= np.linspace(1, 0, min(f, m)) ** 1.5; j = int(a * SR); y[j:j + m] += (x * g)[:len(y) - j] * 10 ** ((v - .6) * 22 / 20)
    return y
def save(f, x):
    x = np.clip(x / abs(x).max() * .9, -1, 1)
    with wave.open(f, "wb") as w: w.setnchannels(1 if x.ndim == 1 else 2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((x * 32767).astype("<i2").tobytes())
if __name__ == "__main__":
    N = json.load(open(sys.argv[1])); end = float(sys.argv[4]) if len(sys.argv) > 4 else 60; save(sys.argv[3], play(N, sys.argv[2], end))
