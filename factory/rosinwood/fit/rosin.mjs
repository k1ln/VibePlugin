// the notes of a real recording, played by the solo violin of Rosewood Strings: node rosin.mjs notes.json out.f32 wasm '{"59":0.5}' lab
import { readFileSync, writeFileSync } from "node:fs";
const [notes, out, wasm, params, lab = ""] = process.argv.slice(2), SR = 44100, N = JSON.parse(readFileSync(notes));
const ex = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasm)), { env: { abort() {} } }).exports; ex.init(SR, 128, 2);
for (const q of lab.split(";").filter(Boolean)) { const [f, ...a] = q.split(":"); ex[f](...a.map(Number)); }
const P = ex.getParamsPtr() >>> 2, O = ex.getOutputPtr() >>> 2; for (const [i, v] of Object.entries(JSON.parse(params))) new Float32Array(ex.memory.buffer)[P + +i] = v;
const L = N.flatMap(([a, b, k]) => { const id = k | 1 << 7 | 1 << 11; return [[a, 1, k, id], [Math.max(b, a + .01), 0, k, id]]; }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const n = Math.ceil((L[L.length - 1][0] + .5) * SR), x = new Float32Array(n); let i = 0;
for (let d = 0; d < n; d += 128) {
  for (const t = (d + 128) / SR; i < L.length && L[i][0] < t; i++) { const [, on, k, id] = L[i]; if (on) ex.noteOn(id, 440 * 2 ** ((k - 69) / 12), .65); else ex.noteOff(id); }
  ex.process(128); const f = new Float32Array(ex.memory.buffer); for (let j = 0; j < 128 && d + j < n; j++) x[d + j] = .5 * (f[O + j] + f[O + 8192 + j]);
}
writeFileSync(out, x);
