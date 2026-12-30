// Play note lists through the engine for fit/phrases.py. stdin: JSON [{events:[[t,on,midi,vel]], dur, params}], stdout: float32 L then R per job.
import { readFileSync } from "node:fs";
const module = new WebAssembly.Module(readFileSync(process.env.WASM ?? new URL("../rosinwood.wasm", import.meta.url)));
const SR = 44100, out = [];
for (const job of JSON.parse(readFileSync(0, "utf8"))) {
  const ex = new WebAssembly.Instance(module, { env: { abort() {}, seed: () => 1 } }).exports;
  ex.init(SR, 8192, 2);
  if (process.env.TAME) ex.labTame(...process.env.TAME.split(",").map(Number));
  if (process.env.SWAY) ex.labSway(...process.env.SWAY.split(",").map(Number));
  if (process.env.WOOD) ex.labWood(...process.env.WOOD.split(",").map(Number));
  if (process.env.LIGHT) ex.labLight(...process.env.LIGHT.split(",").map(Number));
  if (process.env.RES) ex.labRes(...process.env.RES.split(",").map(Number));
  if (process.env.FREE) ex.labFree(...process.env.FREE.split(",").map(Number));
  if (process.env.JOIN) process.env.JOIN.split(",").forEach((v, i) => ex.labJoin(i, +v));
  if (process.env.WEAVE) process.env.WEAVE.split(",").forEach((v, i) => ex.labWeave(i, +v));
  if (process.env.CATCH) process.env.CATCH.split(",").forEach((v, i) => ex.labCatch(i, +v));
  if (process.env.LIFE) process.env.LIFE.split(",").forEach((v, i) => ex.labLife(i, +v));
  if (job.seed) ex.labSeed(job.seed);
  const par = ex.getParamsPtr() >>> 2, at = ex.getOutputPtr() >>> 2, n = Math.ceil(job.dur * SR), x = new Float32Array(2 * n);
  if (job.params?.violin) ex.labViolin(job.params.violin); // the second fitted violin, not in the plugin
  for (const [i, v] of Object.entries(job.params ?? {})) if (i !== "violin") new Float32Array(ex.memory.buffer)[par + +i] = v;
  ex.process(1);
  const ev = job.events.map(([t, ...e]) => [Math.round(t * SR), ...e]).sort((a, b) => a[0] - b[0]);
  for (let done = 0, k = 0; done < n; ) {
    for (; k < ev.length && ev[k][0] <= done; k++) { const [, on, m, v] = ev[k]; if (on) ex.noteOn(m, 440 * 2 ** ((m - 69) / 12), v); else ex.noteOff(m); }
    const c = Math.min(64, n - done, k < ev.length ? ev[k][0] - done : Infinity);
    ex.process(c);
    const mem = new Float32Array(ex.memory.buffer);
    x.set(mem.subarray(at, at + c), done); x.set(mem.subarray(at + 8192, at + 8192 + c), n + done); done += c;
  }
  out.push(Buffer.from(x.buffer));
}
process.stdout.write(Buffer.concat(out));
