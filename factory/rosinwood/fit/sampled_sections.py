"""A string orchestra of recordings of real sections (audio/Strings: Spic for short notes, sustained ones for long), to hear and measure the model against.

    python3 fit/sampled_sections.py out.f32 part=notes.json ...        # part: solo, violins, violas, cellos, basses; stereo, left then right; dry
"""
import sys, re, glob, json
import env, numpy as np, data, section as se
SR = 44100; A = se.A
SETS = dict(violins=(A + "Violin Section/Spic/*", A + "Violin Section/susVib/*"), violas=(A + "Viola Section/spic/*", A + "Viola Section/susvib/*"),
            cellos=(A + "Cello Section/spic/*", A + "Cello Section/susvib/*"), basses=(A + "Solo Contrabass/Spic/*", A + "Solo Contrabass/SusVib/*"))
GAIN = dict(violins=0, violas=-3, cellos=-1, basses=-3); PAN = dict(violins=-.45, violas=.15, cellos=.45, basses=.55); _c = {}
def shelf(pat):
    S = {}
    for p in sorted(glob.glob(pat)):
        q = re.search(r"_([A-G]#?\d)_v(\d)", p)
        if q: S.setdefault(24 + 12 * int(q[1][-1]) + se.NOTES.index(q[1][:-1]), {}).setdefault(int(q[2]), []).append(p)
    return S
def note(p):
    if p not in _c:
        x = data.load(p, stereo=True); m = np.abs(x).max(1); i = int(np.argmax(m > .06 * m.max())); _c[p] = x[max(0, i - 250):]
    return _c[p]
def play(N, part, end, pan):
    S = [shelf(p) for p in SETS[part]]; y = np.zeros((int((end + 3) * SR), 2)); peak = [np.median([np.abs(note(p)).max() for k in s.values() for p in k[max(k)]]) for s in S]
    for i, (a, b, k, v) in enumerate(sorted(N)):
        long = b - a > .35; s = S[long]; near = min(s, key=lambda m: (abs(m - k), m)); lay = s[near]; ps = lay[max(lay) if v > .55 else min(lay)]; x = note(ps[i % len(ps)]); r = 2 ** ((k - near) / 12)
        n = int(min(len(x) / r - 2, (b - a + (.25 if long else .5)) * SR)); t = np.arange(n) * r; z = np.stack([np.interp(t, np.arange(len(x)), x[:, c]) for c in (0, 1)], 1) / peak[long] * (.55 if long else 1)
        f = min(n, int((.22 if long else .35) * SR)); z[-f:] *= np.linspace(1, 0, f)[:, None] ** 1.5; j = int(a * SR); q = y[j:j + n]; q += z[:len(q)] * 10 ** ((v - .8) * 18 / 20)
    return y * [min(1, 1 - pan), min(1, 1 + pan)]
if __name__ == "__main__":
    P = [a.split("=") for a in sys.argv[2:]]; N = [(p, json.load(open(f))) for p, f in P]; end = max(n[1] for _, x in N for n in x); y = 0; seen = 0
    for p, x in N: pan = PAN[p] + (.35 if p == "violins" and seen else 0); seen += p == "violins"; y = y + play(x, p, end, pan) * 10 ** (GAIN[p] / 20)
    y.T.astype(np.float32).tofile(sys.argv[1])
