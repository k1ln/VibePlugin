// The controls a DAW sees (spec.json), the engine's defaults and the panel's must be the same.
//   node factory/rosinwood/tests/params.mjs
import { readFileSync } from "node:fs";
const at = (f) => new URL("../" + f, import.meta.url);
const spec = JSON.parse(readFileSync(at("spec.json"), "utf8")).params;
const ex = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(at("rosinwood.wasm"))), { env: { abort() {}, seed: () => 1 } }).exports;
ex.init(44100, 512, 2);
const count = +readFileSync(at("dsp/plugin.ts"), "utf8").match(/NUM_PARAMS[^=]*=\s*(\d+)/)[1];
const engine = new Float32Array(ex.memory.buffer, ex.getParamsPtr(), count);
const gui = {};
for (const m of readFileSync(at("gui.html"), "utf8").matchAll(/\[(\d+), "([^"]+)", ([-.\d]+), ([-.\d]+), ([-.\d]+)[,\]]/g)) gui[m[1]] = { name: m[2], min: +m[3], max: +m[4], value: +m[5] };
let bad = 0;
const no = (text) => { bad++; console.log("FAIL " + text); };
if (spec.length !== count) no(`spec lists ${spec.length} controls, the engine has ${count}`);
for (let i = 0; i < count; i++) {
  const p = spec.find((q) => q.index === i);
  if (!p) { no(`control ${i} is missing in the spec`); continue; }
  if (Math.abs(p.default - engine[i]) > 1e-6) no(`${p.name}: spec default ${p.default}, engine ${engine[i]}`);
  const g = gui[i];
  if (g && (Math.abs(g.value - p.default) > 1e-6 || g.min !== p.min || g.max !== p.max)) no(`${p.name}: spec ${p.min}..${p.max} at ${p.default}, panel "${g.name}" ${g.min}..${g.max} at ${g.value}`);
}
console.log(bad ? `${bad} problems` : `ok   ${count} controls agree in the spec, the engine and the panel (${Object.keys(gui).length} knobs read)`);
process.exit(bad ? 1 : 0);
