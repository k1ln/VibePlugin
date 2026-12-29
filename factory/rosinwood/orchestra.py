#!/usr/bin/env python3
"""Vivaldi, Summer, last movement (Presto): all parts, for Rosinwood Strings.

    python3 factory/rosinwood/orchestra.py <summer-score-2.mid>     # writes docs/gallery/midi/vivaldi-summer-presto-orchestra.mid

Score: Mutopia Project, https://www.mutopiaproject.org/ftp/VivaldiA/O8/summer/ (typeset by Anonymous, CC BY-SA 4.0), not part of this
repository. Added here: tempo, loudness, touch, slurs of the solo, and a double bass that reads the cello part an octave lower.
"""
import sys, random, struct
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE / "fit"))
import midi
OUT = HERE.parents[1] / "docs/gallery/midi/vivaldi-summer-presto-orchestra.mid"
DIV, BAR, BARS, BPM = 384, 1152, 130, 152
SOLO = [(40, 54), (74, 84), (97, 100), (109, 112), (116, 119)]   # bars the solo violin plays alone above a quiet orchestra
SLURRED = [(74, 78), (116, 119)]                                 # its pairs under one bow
NAMES = [("solo", "Solo violin", 40), ("violinone", "Violin I", 40), ("violintwo", "Violin II", 40), ("viola", "Viola", 41), ("cello", "Cello", 42)]

def inside(bar, spans): return any(a <= bar <= b for a, b in spans)

def loud(bar):
    """The orchestra's loudness (velocity) in a bar, counted from 1. The storm comes in waves."""
    line = [(1, 96), (5, 96), (6, 74), (10, 78), (20, 98), (21, 84), (28, 98), (29, 94), (36, 102), (39, 104), (55, 92), (63, 100), (64, 80), (69, 92), (73, 98),
            (85, 90), (91, 98), (96, 104), (101, 100), (108, 100), (113, 104), (115, 104), (120, 98), (123, 104), (124, 98), (127, 100), (130, 102)]
    for (a, x), (b, y) in zip(line, line[1:]):
        if a <= bar <= b: return x if b - a > 1 and bar < a + (b - a) * .3 else x + (y - x) * (bar - a) / (b - a)
    return line[-1][1]

def notes(track, name, rng):
    out = []; ns = sorted(track)
    for i, (on, off, m, _) in enumerate(ns):
        bar, at = on // BAR + 1, on % BAR
        solo = name == "Solo violin"; alone = inside(bar, SOLO)
        v = loud(bar) if not alone else (110 if bar < 74 else 98) if solo else 60
        v += 11 if at == 0 else 5 if at % DIV == 0 else 0
        long = off - on
        keep = .9 if long <= 96 else .8 if long <= 192 else .88 if long <= 384 else .97
        end = on + long * keep
        if solo and inside(bar, SLURRED) and long <= 96 and (at // 96) % 2 == 0: end = on + long + 5  # the finger falls while the bow goes on
        shake = rng.gauss(0, 2) if solo else 0  # the sections' own unevenness is in the instrument
        out.append([max(0, round(on + shake)), round(end + shake), m, int(max(25, min(124, v + rng.gauss(0, 3))))])
    last = {}
    for n in out:  # the same key again: the first must be up before
        if n[2] in last and last[n[2]][1] >= n[0]: last[n[2]][1] = n[0] - 4
        last[n[2]] = n
    return out

def var(n):
    b = [n & 127]
    while n > 127: n >>= 7; b.insert(0, n & 127 | 128)
    return bytes(b)

def chunk(ev):
    data = b""; last = 0
    for t, _, e in sorted(ev, key=lambda e: e[:2]): data += var(t - last) + e; last = t
    data += var(0) + b"\xff\x2f\x00"
    return b"MTrk" + struct.pack(">I", len(data)) + data

def main(path):
    div, tracks = midi.read(path); assert div == DIV
    by = {n: x for n, x in tracks}; rng = random.Random(1725); lead = 192
    tempo = lambda bpm: b"\xff\x51\x03" + int(6e7 / bpm).to_bytes(3, "big")
    at = lambda bar, beat=0.0: int((bar - 1) * BAR + beat * DIV) + (lead if bar > 1 or beat else 0)
    meta = [(0, 0, b"\xff\x58\x04\x03\x02\x18\x08"), (0, 0, b"\xff\x59\x02\xfe\x01"), (0, 1, tempo(BPM)),
            (at(5), 1, tempo(100)), (at(6), 1, tempo(BPM)),           # the fermata after the first outburst
            (at(40), 1, tempo(146)), (at(55), 1, tempo(BPM)), (at(74), 1, tempo(148)), (at(85), 1, tempo(BPM)),
            (at(128, 2), 1, tempo(146)), (at(129), 1, tempo(138)), (at(129, 1), 1, tempo(128)), (at(129, 2), 1, tempo(114)), (at(130), 1, tempo(92))]
    parts = [(label, prog, notes(by[key], label, rng)) for key, label, prog in NAMES]
    bass = [[a, b, m - 12 if m - 12 >= 28 else m, max(25, v - 4)] for a, b, m, v in parts[-1][2]]
    parts.append(("Double bass", 43, bass))
    out = [chunk(meta)]
    for ch, (label, prog, ns) in enumerate(parts):
        n = label.encode(); ev = [(0, 0, b"\xff\x03" + var(len(n)) + n), (0, 0, bytes([0xc0 | ch, prog]))]
        for a, b, m, v in ns: ev += [(a + lead, 2, bytes([0x90 | ch, m, v])), (b + lead, 1, bytes([0x80 | ch, m, 0]))]
        out.append(chunk(ev)); print(f"{label:12s} {len(ns)} notes, {min(n[2] for n in ns)}-{max(n[2] for n in ns)}")
    OUT.write_bytes(b"MThd" + struct.pack(">IHHH", 6, 1, len(out), DIV) + b"".join(out)); print(OUT.name)

if __name__ == "__main__": main(sys.argv[1])
