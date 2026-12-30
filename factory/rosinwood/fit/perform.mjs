// The notes of a score as the network plays them: node perform.mjs <score.mid> <quarters to play> <seconds a quarter> [human touch 0-1]  ->  JSON [[quarter, on s, off s, key, velocity]]
import { readFileSync } from "node:fs";
import { parseMidi } from "../../../docs/gallery/midi.js";
import { humanize } from "../../../docs/gallery/human.js";
import { Soloist } from "../../../docs/gallery/soloist.js";
const [file, quarters, pace, amount = 0.5] = process.argv.slice(2), buf = (f) => { const b = readFileSync(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const midi = parseMidi(buf(file)), q = midi.bars[0].length / midi.bars[0].quarters, k = pace / q, end = quarters * q - 1e-3;
const part = midi.parts.reduce((a, p) => (p.notes.length > a.notes.length ? p : a)), notes = part.notes.filter((n) => n.on < end).sort((a, b) => a.on - b.on || a.note - b.note);
const parts = [{ ...part, expression: [], notes: notes.map((n) => ({ on: n.on * k, off: Math.min(n.off, end) * k, note: n.note, vel: 0.6 })) }], bars = midi.bars.filter((b) => b.t < end).map((b) => ({ ...b, t: b.t * k, length: b.length * k }));
const out = humanize(parts, bars, +amount, undefined, new Soloist(buf(new URL("../../../docs/gallery/soloist.bin", import.meta.url))))[0].notes;
console.log(JSON.stringify(out.map((n, i) => [notes[i].on / q, n.on, n.off, n.note, n.vel])));
