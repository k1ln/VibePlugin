#!/usr/bin/env python3
"""The part of Vivaldi's Summer everybody knows, for Rosewood Strings: the storm that opens the Presto, bars 1 to 40, everybody playing.

    python3 factory/rosinwood/summer_highlight.py      # cut from docs/gallery/midi/vivaldi-summer-presto-orchestra.mid into demo/; python3 record.py summer
"""
import sys, json, struct, subprocess
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path[:0] = [str(HERE), str(HERE / "fit")]
from orchestra import var, chunk
import env, orchestra_check
MID = HERE.parents[1] / "docs/gallery/midi/vivaldi-summer-presto-orchestra.mid"; OUT = HERE / "demo/vivaldi-summer-highlight.mid"; Q = 480

def main():
    js = "import(process.argv[1]).then(m=>{const b=require('fs').readFileSync(process.argv[2]);console.log(JSON.stringify(m.parseMidi(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)).parts.map(p=>[p.name,p.notes.map(n=>[n.on,n.off,n.note,n.vel]),p.expression])))})"
    parts = json.loads(subprocess.run(["node", "-e", js, str(HERE.parents[1] / "docs/gallery/midi.js"), str(MID)], capture_output=True, check=True).stdout)
    at = orchestra_check.bars(); a = at(40) + .06; end = at(40) + 1.3                       # the chord it runs into, held
    put = lambda t: t if t < a else None; T = lambda s: max(0, round(s * Q * 2))
    out = [chunk([(0, 0, b"\xff\x51\x03" + int(5e5).to_bytes(3, "big"))])]
    for k, (name, notes, expr) in enumerate(parts):
        n = name.encode(); ch = k if k < 9 else k + 1; ev = [(0, 0, b"\xff\x03" + var(len(n)) + n)]
        for on, off, key, v in notes:
            t = put(on)
            if t is None: continue
            e = end if on > at(40) - .06 else min(off, at(40) - .01)
            ev += [(T(t), 2, bytes([0x90 | ch, key, max(1, round((max(v, .82) if on > at(40) - .06 else v) * 127))])), (max(T(t) + 8, T(e)), 1, bytes([0x80 | ch, key, 0]))]
        ev += [(T(put(t)), 0, bytes([0xb0 | ch, 11, min(127, round(v))])) for t, v in expr if put(t) is not None]
        out.append(chunk(ev))
    OUT.write_bytes(b"MThd" + struct.pack(">IHHH", 6, 1, len(out), Q) + b"".join(out)); print(OUT.name, "last chord at %.1f s" % at(40))
if __name__ == "__main__": main()
