// Listening files: a short piece in several styles, a piano-forte sweep on one held note.
//   node factory/rosinwood/tests/demo.mjs <outdir>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(readFileSync(join(here, "../rosinwood.wasm")));
const out = process.argv[2] ?? join(here, "../demo");
mkdirSync(out, { recursive: true });
const sr = 44100;

// events: [seconds, "on"|"off"|"cc"|"par", a, b]
function play(name, events, seconds) {
  const ex = new WebAssembly.Instance(module, { env: { abort() {}, seed: () => 1 } }).exports;
  ex.init(sr, 8192, 2);
  const par = ex.getParamsPtr() >>> 2, at = ex.getOutputPtr() >>> 2;
  const n = Math.ceil(seconds * sr), pcm = Buffer.alloc(44 + n * 4);
  events.sort((a, b) => a[0] - b[0]);
  let e = 0;
  for (let done = 0; done < n; ) {
    while (e < events.length && events[e][0] * sr <= done) {
      const [, kind, a, b] = events[e++];
      if (kind === "on") ex.noteOn(a, 440 * 2 ** ((a - 69) / 12), b);
      else if (kind === "off") ex.noteOff(a);
      else if (kind === "cc") ex.controlChange(a, b);
      else new Float32Array(ex.memory.buffer)[par + a] = b;
    }
    const block = Math.min(128, n - done);
    ex.process(block);
    const mem = new Float32Array(ex.memory.buffer);
    for (let i = 0; i < block; i++) for (let c = 0; c < 2; c++)
      pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, mem[at + c * 8192 + i])) * 32767), 44 + (done + i) * 4 + c * 2);
    done += block;
  }
  pcm.write("RIFF", 0); pcm.writeUInt32LE(36 + n * 4, 4); pcm.write("WAVEfmt ", 8); pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(2, 22); pcm.writeUInt32LE(sr, 24); pcm.writeUInt32LE(sr * 4, 28);
  pcm.writeUInt16LE(4, 32); pcm.writeUInt16LE(16, 34); pcm.write("data", 36); pcm.writeUInt32LE(n * 4, 40);
  writeFileSync(join(out, name + ".wav"), pcm);
}

const line = (start, step, notes, len = 0.95, vel = 0.65) => notes.flatMap((m, i) => m ? [[start + i * step, "on", m, vel], [start + (i + len) * step, "off", m]] : []);

for (const violin of [0, 1]) {
  const v = "violin-" + "AB"[violin];
  const set = [0, "par", 1, violin];
  // one held note, piano to forte and back with the mod wheel
  play(`${v}-piano-forte-sweep`, [set, [0, "cc", 1, 0], [0.1, "on", 69, 0.1],
    ...Array.from({ length: 500 }, (_, i) => [0.1 + i * 0.016, "cc", 1, 1 - Math.abs(i - 250) / 250]), [8.2, "off", 69]], 9.5);
  const tune = [62, 66, 69, 74, 73, 71, 69, 67, 66, 64, 62];
  play(`${v}-legato`, [set, [0, "par", 13, 1], ...tune.flatMap((m, i) => [[0.1 + i * 0.5, "on", m, 0.7], [0.1 + (i + 1) * 0.5 + 0.03, "off", m]])], 7.5);
  for (const [style, name] of [[4, "spiccato"], [6, "martele"], [7, "pizzicato"], [3, "tremolo"], [11, "sul-ponticello"], [13, "con-sordino"], [14, "natural-harmonics"]]) {
    const notes = style === 14 ? [76, 81, 83, 88, 81, 76] : [55, 62, 69, 76, 74, 72, 71, 69];
    const step = style === 3 ? 0.9 : style === 7 || style === 4 ? 0.28 : 0.55;
    play(`${v}-${name}`, [set, [0, "par", 0, style], ...line(0.1, step, notes, style === 7 ? 1.6 : 0.95)], 0.1 + notes.length * step + 2);
  }
  play(`${v}-double-stops`, [set, ...line(0.1, 1.2, [62, 64, 66, 67]), ...line(0.1, 1.2, [69, 73, 74, 76])], 7);
}
console.log("written to", out);
