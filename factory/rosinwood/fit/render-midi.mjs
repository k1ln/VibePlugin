// A MIDI file through Rosewood Strings, exactly as the web gallery plays it.
//   node render-midi.mjs <file.mid> <out.f32 (left, then right)> [strings.wasm] [{"param":value}] [from s] [to s] [names, comma separated] [human touch 0-1] [rules, or a soloist's name from soloist.bin]
import { readFileSync, writeFileSync } from "node:fs";
import { parseMidi, instrumentFor } from "../../../docs/gallery/midi.js";
import { humanize } from "../../../docs/gallery/human.js";
import { Soloist } from "../../../docs/gallery/soloist.js";
const [file, out, wasm, params, from = 0, to = 1e9, names, human = 0, who = ""] = process.argv.slice(2);
export const PARTS = JSON.parse(readFileSync(new URL("../strings-parts.json", import.meta.url)));
const ex = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasm || new URL("../strings.wasm", import.meta.url))), { env: { abort() {} } }).exports;
const SR = 44100; ex.init(SR, 128, 2);
for (const q of (process.env.LAB || "").split(";").filter(Boolean)) { const [f, ...v] = q.split(":"); ex[f](...v.map(Number)); } // LAB='labLife:3:0.6;labSpread:0:0.1'
const par = ex.getParamsPtr() >>> 2, at = ex.getOutputPtr() >>> 2;
for (const [i, v] of Object.entries(JSON.parse(params || "{}"))) new Float32Array(ex.memory.buffer)[par + +i] = v;
const b = readFileSync(file), midi = parseMidi(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), list = [], rank = [0, 2, 1];
const w = readFileSync(new URL("../../../docs/gallery/soloist.bin", import.meta.url)), soloist = who === "rules" ? null : new Soloist(w.buffer.slice(w.byteOffset, w.byteOffset + w.length));
const parts = humanize(midi.parts, midi.bars, +human, undefined, soloist, soloist && who ? soloist.players.findIndex((p) => p.name === who) + 1 : 0);
// WARP=<json [[our second, the player's second, louder by dB], ...]>: played with the tempo and loudness of a real performance (fit/real_summer.py)
if (process.env.WARP) {
  const W = JSON.parse(readFileSync(process.env.WARP, "utf8"));
  const look = (t, c) => { let i = W.findIndex((r) => r[0] > t); if (i < 0) i = W.length - 1; i = Math.max(1, i); const [p, q] = [W[i - 1], W[i]]; return p[c] + (q[c] - p[c]) * (t - p[0]) / (q[0] - p[0]); };
  for (const p of parts) {
    for (const n of p.notes) { n.vel = Math.min(1, Math.max(.08, n.vel + look(n.on, 2) / 40)); [n.on, n.off] = [look(n.on, 1), look(n.off, 1)]; }
    for (const e of p.expression) e[0] = look(e[0], 1);
  }
}
parts.forEach((p, k) => {
  if (names) p.name = names.split(",")[k];
  const inst = instrumentFor(p, file, PARTS);
  console.error(p.name, "->", PARTS[inst], p.notes.length);
  for (const n of p.notes) { const id = n.note | Math.min(15, k + 1) << 7 | inst + 1 << 11; list.push([n.on, 1, n.note, n.vel, id], [Math.max(n.off, n.on + .001), 0, n.note, 0, id]); }
  for (const [t, v] of p.expression) list.push([t, 2, k + 1, v / 127, 0]);
});
list.sort((a, b) => a[0] - b[0] || rank[a[1]] - rank[b[1]]);
const end = Math.min(+to, Math.max(...parts.flatMap((p) => p.notes.map((n) => n.off))) + 3), n = Math.ceil((end - from) * SR), x = new Float32Array(2 * n);
let k = 0, done = 0, most = 0; const t0 = process.hrtime.bigint();
for (; k < list.length && list[k][0] < +from; k++) if (list[k][1] === 2) ex.partControl(list[k][2], 11, list[k][3]);
while (done < n) {
  const t = +from + (done + 128) / SR;
  for (; k < list.length && list[k][0] < t; k++) { const [, on, a, v, id] = list[k]; if (on === 2) ex.partControl(a, 11, v); else if (on) ex.noteOn(id, 440 * 2 ** ((a - 69) / 12), v); else ex.noteOff(id); }
  const c = Math.min(128, n - done); ex.process(c); most = Math.max(most, ex.labActive());
  const m = new Float32Array(ex.memory.buffer); x.set(m.subarray(at, at + c), done); x.set(m.subarray(at + 8192, at + 8192 + c), n + done); done += c;
}
console.error(`${(n / SR).toFixed(0)} s at ${(Number(process.hrtime.bigint() - t0) / 1e9 / (n / SR) * 100).toFixed(0)} % of one core, at most ${most} strings at once`);
writeFileSync(out, Buffer.from(x.buffer));
