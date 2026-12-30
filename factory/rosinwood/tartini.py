#!/usr/bin/env python3
"""Tartini's Devil's Trill for Rosewood Strings: the gallery's MIDI file with firmer violins and a softer cello.

    python3 factory/rosinwood/tartini.py            # writes docs/gallery/midi/tartini-devils-trill-rosewood.mid
    python3 factory/rosinwood/tartini.py --check    # and measures how much louder or softer each part became

The violins are written very softly; made louder by the bow (velocity), they also lose their shyness. The curve's
exponent per part was set so that each measures about 1.6 times as loud as before; the cello's expression is 0.7 of what it was.
"""
import sys, subprocess, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE = Path(__file__).resolve().parent; MIDI = HERE.parents[1] / "docs/gallery/midi"
BOW = {"Solo violin": .48, "Violin II": .54, "Violin III": .58}; EXPRESSION = {"Cello": .7}
NAMES = "Solo violin,Single violin II,Single violin III,Single cello"

def change(data, bow, expression):
    """Velocities and expression rewritten in place; nothing else in the file moves."""
    d = bytearray(data); at = 14
    while at < len(d):
        end = at + 8 + int.from_bytes(d[at + 4:at + 8], "big"); i = at + 8; status = 0; name = ""
        def var():
            nonlocal i; v = 0
            while True:
                b = d[i]; i += 1; v = v << 7 | b & 127
                if b < 128: return v
        while i < end:
            var()
            if d[i] & 128: status = d[i]; i += 1
            if status == 0xff:
                kind = d[i]; i += 1; n = var()
                if kind == 3 and not name: name = d[i:i + n].decode()
                i += n
            elif status in (0xf0, 0xf7): n = var(); i += n
            else:
                k = status & 0xf0
                if k == 0x90 and d[i + 1] and name in bow: d[i + 1] = max(1, round(127 * (d[i + 1] / 127) ** bow[name]))
                if k == 0xb0 and d[i] == 11 and name in expression: d[i + 1] = round(d[i + 1] * expression[name])
                i += 1 if k in (0xc0, 0xd0) else 2
        at = end
    return bytes(d)

def seat(data):
    """The parts named after single chairs: "Violin II" alone would mean the whole section."""
    out = data[:14]; at = 14
    while at < len(data):
        n = int.from_bytes(data[at + 4:at + 8], "big"); c = data[at + 8:at + 8 + n]
        for old, new in zip((*BOW, "Cello"), NAMES.split(",")):
            tag = b"\xff\x03" + bytes([len(old)]) + old.encode()
            if tag in c[:80]: c = c.replace(tag, b"\xff\x03" + bytes([len(new)]) + new.encode(), 1); break
        out += data[at:at + 4] + len(c).to_bytes(4, "big") + c; at += 8 + n
    return out

def loudness(data, part):
    """One part alone, in two stretches of the sonata."""
    sys.path.insert(0, str(HERE / "fit")); import env, numpy as np, metric
    alone = change(data, {}, {n: 0 for n in (*BOW, "Cello") if n != part}); out = []
    with tempfile.TemporaryDirectory() as t:
        Path(t + "/m.mid").write_bytes(alone)
        for a, b in ((0, 100), (650, 750)):
            subprocess.run(["node", str(HERE / "fit/render-midi.mjs"), t + "/m.mid", t + "/x", "", "", str(a), str(b), NAMES], check=True, capture_output=True)
            out.append(np.fromfile(t + "/x", np.float32).reshape(2, -1).T.astype(float))
    return metric.lufs(np.concatenate(out))

if __name__ == "__main__":
    old = (MIDI / "tartini-devils-trill.mid").read_bytes(); new = change(old, BOW, EXPRESSION)
    (MIDI / "tartini-devils-trill-rosewood.mid").write_bytes(seat(new))
    if "--check" in sys.argv:
        parts = [*BOW, "Cello"]
        with ThreadPoolExecutor(8) as ex: r = list(ex.map(lambda a: loudness(*a), [(d, p) for p in parts for d in (old, new)]))
        for i, p in enumerate(parts): d = r[2 * i + 1] - r[2 * i]; print(f"{p:12s} {r[2*i]:6.1f} -> {r[2*i+1]:6.1f} LUFS   {d:+.1f} dB = {10 ** (d / 20) * 100:.0f} %")
