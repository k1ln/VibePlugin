#!/usr/bin/env python3
"""Bach's Air from the third orchestral suite (BWV 1068), complete with both repeats, for three violins and a cello: Rosewood Strings.

    python3 factory/rosinwood/air.py      # writes docs/gallery/midi/bach-air-rosewood.mid

Notes: the gallery's docs/gallery/midi/concert/bach-air-on-the-g-string.mid (Mutopia Project, typeset by jeff covey after the Bach-Gesellschaft
edition, CC BY-SA). Bach's viola part never goes below A3: the third violin plays it as it stands. Added here: repeats, tempo, loudness and slurs.
"""
import sys, random, struct
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path[:0] = [str(HERE), str(HERE / "fit")]
import midi
from orchestra import var, chunk
G = HERE.parents[1] / "docs/gallery/midi"; Q = 480; BAR = 4 * Q; BPM = 33
PARTS = [("Violin", "Solo violin", 40, 70), ("Violin II", "Single violin II", 40, 47), ("Viola", "Single violin III", 40, 45), ("Cello", "Single cello", 42, 47)]
ORDER = [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 7] + list(range(8, 20)) * 2     # bars of the file: 6 and 7 are the first and second ending
# how the piece breathes, by bar: louder towards the middle of the second half, home again
RISE = {1: -4, 2: 0, 3: 4, 4: 3, 5: 6, 6: 0, 7: -2, 8: 2, 9: 5, 10: 7, 11: 2, 12: 6, 13: 2, 14: 4, 15: 8, 16: 6, 17: 9, 18: 5, 19: -3}

def main():
    div, tr = midi.read(G / "concert/bach-air-on-the-g-string.mid"); assert div == Q; tr = dict((n, x) for n, x in tr); rng = random.Random(1731); lead = Q // 2
    tempo = lambda b: b"\xff\x51\x03" + int(6e7 / b).to_bytes(3, "big"); meta = [(0, 0, b"\xff\x58\x04\x04\x02\x18\x08"), (0, 0, b"\xff\x59\x02\x02\x00"), (0, 1, tempo(BPM))]
    for i, b in enumerate(ORDER):
        at = lead + i * BAR; again = i >= 6 and i < 12 or i >= 24
        if b in (6, 7): meta += [(at + 2 * Q, 1, tempo(BPM * .96)), (at + 3 * Q, 1, tempo(BPM * .88)), (at + BAR, 1, tempo(BPM))]
        if b == 19: meta += [(at + Q, 1, tempo(BPM * (.86 if again else .94))), (at + 2 * Q, 1, tempo(BPM * (.7 if again else .85))), (at + BAR, 1, tempo(BPM))]
        if i in (6, 12, 24): meta.append((at, 0, b"\xff\x06\x07section"))
    meta.sort(key=lambda e: e[:2]); out = [chunk(meta)]
    for ch, (src, name, prog, loud) in enumerate(PARTS):
        notes = []; cc = [(0, 104)]
        for i, b in enumerate(ORDER):
            again = i >= 6 and i < 12 or i >= 24; shift = lead + i * BAR - (b - 1) * BAR
            for on, off, key, _ in sorted(tr[src]):
                if (b - 1) * BAR <= on < b * BAR:
                    join = off
                    # a note tied over the bar line sounds on only where the next bar really is the next
                    if off > b * BAR and (i + 1 >= len(ORDER) or ORDER[i + 1] != b + 1): join = b * BAR
                    v = loud + RISE[b] * (1 if ch == 0 else .7) - (6 if again else 0) + (3 if on % BAR == 0 else 1 if on % Q == 0 else -2) + (max(-4, min(5, (key - 76) * .6)) if ch == 0 else 0)
                    notes.append([on + shift, join + shift, key, v])
        for j, n in enumerate(notes):
            nx = notes[j + 1] if j + 1 < len(notes) else None; d = n[1] - n[0]
            if ch == 3: n[1] -= round(d * .1)                                        # the walking bass: long, soft strokes, just apart
            elif nx and nx[0] - n[1] < 12 and nx[2] != n[2] and nx[0] // Q == n[0] // Q and d <= Q // 2: n[1] = nx[0] + 6      # under one bow within a beat
            else: n[1] -= min(16, round(d * .05))
            if ch < 3 and d > 1.5 * Q:                                               # a long note grows out of nothing much and gives way
                for k in range(13): x = k / 12; cc.append((n[0] + round(d * x * .96), round(76 + 44 * min(1, x / .6) ** 1.2 - 26 * max(0, (x - .7) / .3))))
                cc.append((n[0] + d - 2, 104))
            n[3] = int(max(24, min(120, n[3] + rng.gauss(0, 1.5))))
        last = {}
        for n in notes:
            if n[2] in last and last[n[2]][1] >= n[0]: last[n[2]][1] = n[0] - 4
            last[n[2]] = n
        t = name.encode(); ev = [(0, 0, b"\xff\x03" + var(len(t)) + t), (0, 0, bytes([0xc0 | ch, prog]))] + [(x, 0, bytes([0xb0 | ch, 11, v])) for x, v in cc]
        for a, b, k, v in notes: assert b > a, (name, a, b, k); ev += [(a, 2, bytes([0x90 | ch, k, v])), (b, 1, bytes([0x80 | ch, k, 0]))]
        out.append(chunk(ev)); print(f"{name:18s} {len(notes)} notes, {min(n[2] for n in notes)}-{max(n[2] for n in notes)}")
    (G / "bach-air-rosewood.mid").write_bytes(b"MThd" + struct.pack(">IHHH", 6, 1, len(out), Q) + b"".join(out))

if __name__ == "__main__": main()
