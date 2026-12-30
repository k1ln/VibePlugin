#!/usr/bin/env python3
"""Three old folk tunes that are also heard, in other settings, in the game The Witcher 3, arranged here for solo violin and strings: Rosewood Strings.

    python3 factory/rosinwood/folk.py      # writes docs/gallery/midi/folk-*.mid

Only the tunes are taken over, and all three are traditional; nothing comes from the game, its recordings or its arrangements.
  Fear a' Bhata (The Boatman), Scottish Gaelic, late 18th century (words printed 1804). Tune: thesession.org/tunes/8919, third setting.
  Bonny at Morn, Northumbrian. Tune: thesession.org/tunes/6388, first setting.
  Biehla staroza (The guard came running), Belarusian New Year carol, words printed 1885; the tune as L. Mukharinskaya wrote it down from singers in
  Azershchyna in 1951 (staff reprinted in Nasha Niva, 20 January 2025).
Harmony, parts, form, tempo and loudness: written for Rosewood.
"""
import sys, re, random, struct
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path[:0] = [str(HERE), str(HERE / "fit")]
from orchestra import var, chunk
G = HERE.parents[1] / "docs/gallery/midi"; Q = 480; E = Q // 2; BAR = 3 * Q
STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}

def abc(text, sharps="", flats=""):
    """[(length in eighths, key)], one voice, no chords"""
    out = []
    for n, octs, num, den in re.findall(r"([A-Ga-gz])([,']*)(\d*)(/?\d*)", re.sub(r"[|:! ]", "", text)):
        d = float(num or 1) / (float(den[1:] or 2) if den else 1); u = n.upper()
        out.append((d, None if n == "z" else 60 + STEP[u] + (12 if n.islower() else 0) + (u in sharps) - (u in flats) + 12 * octs.count("'") - 12 * octs.count(",")))
    return out

class Piece:
    def __init__(self, seed, bpm, scale): self.v = {}; self.cc = {}; self.rng = random.Random(seed); self.meta = [(0, 0, b"\xff\x58\x04\x03\x02\x18\x08")]; self.scale = scale; self.tempo(0, bpm)
    def tempo(self, at, bpm): self.meta.append((at, 1, b"\xff\x51\x03" + int(6e7 / bpm).to_bytes(3, "big")))
    def note(self, part, at, length, key, vel): self.v.setdefault(part, []).append([at, at + length, key, vel])
    def tune(self, part, at, notes, vel, shift=0, rise=None):
        t = at
        for d, k in notes:
            n = round(d * E)
            if k is not None:
                x = (t - at) / BAR; self.note(part, t, n, k + shift, vel + (rise(x) if rise else 0) + (3 if (t - at) % BAR == 0 else 0))
            t += n
        return t
    def below(self, key, chord, lo, least=3):
        """the chord's note next below the tune"""
        k = key - least
        while k > lo and k % 12 not in chord: k -= 1
        return k if k % 12 in chord and k >= lo else None
    def write(self, name, order, slur=True):
        self.meta.sort(key=lambda e: e[:2]); out = [chunk(self.meta)]
        for ch, part in enumerate(p for p in order if p in self.v):
            notes = sorted(self.v[part]); cc = [(0, 104)]
            for j, n in enumerate(notes):
                nx = notes[j + 1] if j + 1 < len(notes) else None; d = n[1] - n[0]
                same = nx and abs(nx[0] - n[1]) < 12
                if slur and same and nx[2] != n[2] and nx[0] % BAR and d <= Q * 1.5: n[1] = nx[0] + 6     # one bow for a bar
                else: n[1] -= min(22, round(d * .06))
                if d >= 2 * Q:                                                                              # a long note swells and gives way
                    for k in range(13): x = k / 12; cc.append((n[0] + round(d * x * .96), round(82 + 34 * min(1, x / .55) - 26 * max(0, (x - .65) / .35))))
                    cc.append((n[0] + d - 2, 104))
                n[3] = int(max(22, min(120, n[3] + self.rng.gauss(0, 1.5))))
            t = part.encode(); ev = [(0, 0, b"\xff\x03" + var(len(t)) + t), (0, 0, bytes([0xc0 | ch, 42 if "ello" in part else 43 if "bass" in part else 41 if "iola" in part else 40]))]
            ev += [(max(0, x), 0, bytes([0xb0 | ch, 11, min(127, v)])) for x, v in cc]
            for a, b, k, v in notes: assert b > a, (name, part, a, b, k); ev += [(a, 2, bytes([0x90 | ch, k, v])), (b, 1, bytes([0x80 | ch, k, 0]))]
            out.append(chunk(ev)); print(f"{name:22s}{part:18s} {len(notes)} notes, {min(n[2] for n in notes)}-{max(n[2] for n in notes)}")
        (G / (name + ".mid")).write_bytes(b"MThd" + struct.pack(">IHHH", 6, 1, len(out), Q) + b"".join(out))

CH = {"Em": (4, 7, 11), "Am": (9, 0, 4), "D": (2, 6, 9), "G": (7, 11, 2), "C": (0, 4, 7), "Bm": (11, 2, 6), "Dm": (2, 5, 9), "Gm": (7, 10, 2), "F": (5, 9, 0), "Bb": (10, 2, 5), "Am5": (9, 4, 9)}
def voices(chords, ranges=((52, 67), (57, 74)), start=(55, 64)):
    """viola and second violin: every bar the nearest notes that fill the chord, with its third"""
    out = []; prev = start
    for name in chords:
        root, third, fifth = CH[name]; best = None
        for a in range(*ranges[0]):
            for b in range(*ranges[1]):
                if b - a < 3 or b - a > 12 or a % 12 not in CH[name] or b % 12 not in CH[name] or a % 12 == b % 12: continue
                cost = abs(a - prev[0]) + abs(b - prev[1]) + (0 if third in (a % 12, b % 12) else 5)
                if best is None or cost < best[0]: best = (cost, a, b)
        prev = best[1:]; out.append(prev)
    return out
def bass(chords, lo=40): return [min(k for k in range(lo, lo + 12) if k % 12 == CH[c][0]) for c in chords]
def held(p, part, at, keys, vel):
    """one note a bar, the same note held on"""
    i = 0
    while i < len(keys):
        j = i
        while j + 1 < len(keys) and keys[j + 1] == keys[i] and j + 1 - i < 2: j += 1
        p.note(part, at + i * BAR, (j + 1 - i) * BAR, keys[i], vel(i) if callable(vel) else vel); i = j + 1

FOUR = ["Solo violin", "Single violin II", "Single viola", "Single cello"]
def boatman():
    p = Piece(1804, 80, None); tune = [(d, k + 5) for d, k in abc("B4c2|d6|d4a2|f2e2d2|c6|e6|f4B2|B6|B4d2|c4B2|A6|F6|F4A2|B6|B6|A4B2|d6|e6|b4a2|f6|e4c2|d4c2|B6|B6", "FC")]
    ch = "Em Em G Em D D Em Em C D G G G C Am D Em D C G D C Em Em".split(); swell = lambda x: 9 * max(0, 1 - abs(x - 18) / 7) - 5 * (x > 21.5)
    v, b = voices(ch), bass(ch); at = 0
    held(p, "Single cello", at, [40, 40], 40); held(p, "Single viola", at, [59, 59], 38); at += 2 * BAR
    p.tune(FOUR[0], at, tune, 66, -12, swell); held(p, FOUR[3], at, b, lambda i: 42 + swell(i) * .6)          # low on the G and D strings, over two held voices
    held(p, FOUR[2], at + 8 * BAR, [x[0] for x in v[8:]], lambda i: 38 + swell(i + 8) * .6); at += 24 * BAR
    held(p, FOUR[3], at, [b[-1]] * 2, 44); held(p, FOUR[2], at, [59, 57], 42); held(p, FOUR[1], at, [64, 66], 42); at += 2 * BAR
    p.tune(FOUR[0], at, tune, 74, 0, swell)                                                                      # an octave higher, the second violin sings along below
    t = at
    for i, (d, k) in enumerate(tune):
        n = round(d * E); c = CH[ch[int((t - at) // BAR)]]; h = p.below(k, c, 57, 3)
        if h: p.note(FOUR[1], t, n, h, 50 + swell((t - at) / BAR) * .7)
        t += n
    held(p, FOUR[2], at, [x[0] for x in v], lambda i: 45 + swell(i) * .7)
    for i, (c, r) in enumerate(zip(ch, b)):                                                                      # the cello rocks like a boat: root, fifth, octave
        f = r + 7
        for q, k in enumerate((r, f, r + 12)): p.note(FOUR[3], at + i * BAR + q * Q, Q, k, 47 + swell(i) * .7 - 4 * (q > 0))
    at += 24 * BAR
    p.tempo(at - 2 * BAR, 74); p.tempo(at - BAR, 66); p.tempo(at, 60)
    for part, k, v0 in ((FOUR[0], 76, 50), (FOUR[1], 67, 40), (FOUR[2], 59, 40), (FOUR[3], 40, 42)): p.note(part, at, 2 * BAR, k, v0)
    p.write("folk-the-boatman", FOUR)

def bonny():
    p = Piece(1882, 96, None); up = Q
    A = abc("B3cBA|B2E2FG|A3GFE|D2E2F2|B3cBA|B2E2FG|A2F2D2|E4E2|B3cBA|B2E2FG|A3GFE|D2E2F2|EDEFGA|B2e2d2|Bd3F2|E6", "F"); B = abc("Ee3e2|E3FG2|Fd3d2|D3EF2|EDEFGA|B2e2d2|Bd3F2|E6", "F")
    ca = "Em Em D Bm Em Em D Em Em Em D Bm C Em Bm Em".split(); cb = "Em Em D D C Em Bm Em".split(); ch = ca + cb + cb; tune = A + B + B
    swell = lambda x: 5 * (16 <= x < 24) + 6 * max(0, 1 - abs(x - 13) / 3); v, b = voices(ch), bass(ch)
    at = BAR; p.note(FOUR[3], 0, BAR, 40, 44); p.note(FOUR[3], 0, BAR, 47, 38); p.note(FOUR[0], at - Q, Q, 64, 58)
    p.tune(FOUR[0], at, tune, 68, 0, swell); held(p, FOUR[3], at, b, lambda i: 44 + swell(i) * .5)
    held(p, FOUR[2], at + 16 * BAR, [x[0] for x in v[16:]], lambda i: 40); at += 32 * BAR
    p.v[FOUR[0]][-1][1] -= Q; p.note(FOUR[0], at - Q, Q, 76, 66)
    p.tune(FOUR[0], at, tune, 76, 12, swell); held(p, FOUR[2], at, [x[0] for x in v], lambda i: 45 + swell(i) * .6)
    for i, (c, r, x) in enumerate(zip(ch, b, v)):
        p.note(FOUR[3], at + i * BAR, 2 * Q, r, 50 + swell(i) * .6); p.note(FOUR[3], at + i * BAR + 2 * Q, Q, r + 7, 45 + swell(i) * .6)
        lo = x[1]; hi = min(k for k in range(lo + 1, lo + 13) if k % 12 in CH[c])                                 # the second violin lilts between two notes of the chord
        for q, k in enumerate((lo, hi, lo)): p.note(FOUR[1], at + i * BAR + q * Q, Q, k, 45 + swell(i) * .6 - 3 * (q > 0))
    at += 32 * BAR; p.tempo(at - 2 * BAR, 88); p.tempo(at - BAR, 76); p.tempo(at, 66)
    for part, k, v0 in ((FOUR[0], 88 - 12, 52), (FOUR[1], 67, 40), (FOUR[2], 59, 40), (FOUR[3], 40, 44)): p.note(part, at, 2 * BAR, k, v0)
    p.write("folk-bonny-at-morn", FOUR)

ALL = ["Solo violin", "Violin I", "Violin II", "Viola", "Cello", "Double bass"]
def guard():
    p = Piece(1885, 116, None); tune = abc("dd/d/ccd2|AcBAG2|AGA2A2", "", "B"); sc = (0, 2, 4, 5, 7, 9, 10)     # one flat
    def down(k, n):
        while n: k -= 1; n -= k % 12 in sc
        return k
    def drive(at, vel, low=True, high=False):
        """the running watchman: eighths on the open fifth, leaning on the first of each bar"""
        for bar, (r, f) in enumerate(((50, 57), (53, 60), (45, 52))):
            g = [(r, f)] * 4 + [(43, 50)] * 2 if bar == 1 else [(r, f)] * 6
            for i, (a, c) in enumerate(g):
                t = at + bar * BAR + i * E; w = vel + (9 if i == 0 else 3 if i == 3 else -3)
                p.note("Cello", t, E, a, w)
                if low and i in (0, 3): p.note("Double bass", t, round(1.4 * E), a - 12, w - 2)
                if high: p.note("Viola", t, E, 62 if bar == 0 or i > 3 and bar == 1 else (0, 60, 57)[bar], w - 6)      # clear of the thirds above
    def sing(part, at, vel, shift=0, third=False): p.tune(part, at, [(d, down(k, 2) if third else k) for d, k in tune], vel, shift)
    def run(part, at, vel, shift=0):
        """every eighth of the tune split into the note and its neighbour, the long ones into a turn"""
        t = at
        for d, k in tune:
            k += shift; n = round(d * E); lo = down(k, 1); up = next(x for x in range(k + 1, k + 4) if x % 12 in sc)
            keys = [k] if n < E else [k, lo] if n == E else [k, up, k, lo]
            for i, x in enumerate(keys): p.note(part, t + i * E // 2, E // 2, x, vel - 5 * (i % 2) + 4 * ((t - at) % BAR == 0 and i == 0))
            t += n
    L = 3 * BAR; at = 0; S = "Solo violin"
    drive(at, 44, False); at += L; drive(at, 47); at += L
    sing(S, at, 80); drive(at, 42); at += L
    sing(S, at, 84); sing("Violin II", at, 44, 0, True); drive(at, 43); at += L
    sing(S, at, 90, 12); sing("Violin I", at, 58); sing("Violin II", at, 52, 0, True); drive(at, 50, True, True); at += L
    sing(S, at, 95, 12); sing("Violin I", at, 63); sing("Violin II", at, 57, 0, True); drive(at, 54, True, True); at += L
    held(p, "Viola", at, [57, 57, 57], 40); sing("Cello", at, 74, -12); at += L                                    # quiet: the cellos ask, the violin answers
    held(p, "Viola", at, [57, 53, 57], 42); held(p, "Cello", at, [50, 53, 45], 44); sing(S, at, 70); at += L
    run(S, at, 84); drive(at, 48, False); at += L
    run(S, at, 84, 12); drive(at, 46); sing("Violin II", at, 44); at += L
    p.tempo(at, 122); run(S, at, 90, 12); sing("Violin I", at, 56); sing("Violin II", at, 50, 0, True); drive(at, 50, True, True); at += L
    p.tempo(at, 128); run(S, at, 95, 12); sing("Violin I", at, 62); sing("Violin II", at, 56, 0, True); drive(at, 55, True, True); at += L
    for i, part in enumerate(("Solo violin", "Violin I", "Violin II", "Viola", "Cello", "Double bass")):              # the greeting three times, and home to D
        for r in range(2):
            for q, (n, k) in enumerate(((E, 0), (E, -2), (2 * E, 0), (2 * E, 0))):
                base = (81, 69, 65, 57, 45, 33)[i]; key = base + (k if i < 3 or k == 0 else 0); 
                if i == 2 and k: key = 64
                p.note(part, at + r * BAR + (0, E, 2 * E, 4 * E)[q], n, key, (98, 66, 62, 58, 58, 56)[i] - 8 * r)
        p.note(part, at + 2 * BAR, 2 * BAR, (86, 74, 69, 57, 50, 38)[i], (96, 64, 60, 56, 58, 56)[i])
    for x in p.v.values():
        for n in x: n[2] += 2                                                                                         # a tone up: onto the open strings E, A and D
    p.tempo(at + BAR, 118); p.tempo(at + 2 * BAR, 100); p.write("folk-the-guard-came-running", ALL, False)

if __name__ == "__main__": boatman(); bonny(); guard()
