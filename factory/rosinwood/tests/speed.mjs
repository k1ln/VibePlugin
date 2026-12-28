// How much of one core the plugin takes: all four strings bowing, and one note alone.
import { readFileSync } from "node:fs";
const m = new WebAssembly.Module(readFileSync(new URL("../rosinwood.wasm", import.meta.url)));
for (const sr of [48000, 96000]) for (const notes of [[57], [55, 64, 73, 81]]) {
  const ex = new WebAssembly.Instance(m, { env: { abort() {}, seed: () => 1 } }).exports;
  ex.init(sr, 8192, 2);
  for (const n of notes) ex.noteOn(n, 440 * 2 ** ((n - 69) / 12), 0.7);
  for (let i = 0; i < 100; i++) ex.process(256);
  const blocks = Math.floor(sr * 5 / 256), t = process.hrtime.bigint();
  for (let i = 0; i < blocks; i++) ex.process(256);
  const load = Number(process.hrtime.bigint() - t) / 1e9 / (blocks * 256 / sr);
  console.log(`${sr} Hz, ${notes.length} string(s): ${(load * 100).toFixed(1)} % of one core`);
}
