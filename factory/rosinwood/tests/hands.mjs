// Rosewood Strings: the vibrato knobs of the ten players. Spec, engine and panel agree; a knob changes its own player and nobody else.
//   node factory/rosinwood/tests/hands.mjs [other build, that must sound the same at the default settings]
import { readFileSync } from "node:fs";
const at = (f) => new URL("../" + f, import.meta.url), spec = JSON.parse(readFileSync(at("spec-strings.json"), "utf8")).params, SR = 44100;
const load = (f) => new WebAssembly.Module(readFileSync(f)), mod = load(at("strings.wasm")), other = process.argv[2] && load(process.argv[2]);
const fresh = (m) => { const ex = new WebAssembly.Instance(m, { env: { abort() {} } }).exports; ex.init(SR, 128, 2); return ex; };
const KEYS = [71, 71, 67, 60, 50, 38, 71, 71, 60, 50];
let bad = 0; const say = (ok, t) => { if (!ok) bad++; console.log((ok ? "ok    " : "FAIL  ") + t); };
function play(m, part, set = {}) {
  const ex = fresh(m), P = ex.getParamsPtr() >>> 2, O = ex.getOutputPtr() >>> 2, out = [], k = KEYS[part], id = k | part + 1 << 7 | part + 1 << 11;
  for (const [i, v] of Object.entries(set)) new Float32Array(ex.memory.buffer)[P + +i] = v;
  ex.noteOn(id, 440 * 2 ** ((k - 69) / 12), .6);
  for (let i = 0; i < SR * 1.2 / 128; i++) { ex.process(128); out.push(...new Float32Array(ex.memory.buffer, O * 4, 256)); }
  return out;
}
const apart = (a, b) => a.reduce((d, v, i) => Math.max(d, Math.abs(v - b[i])), 0);
{
  const ex = fresh(mod), n = ex.getNumParams(), P = new Float32Array(ex.memory.buffer, ex.getParamsPtr(), n);
  say(spec.length === n && spec.every((p, i) => p.index === i && Math.abs(p.default - P[i]) < 1e-6), `${n} controls agree in the spec and the engine`);
}
for (let s = 0; s < 10; s++) {
  const plain = play(mod, s), name = spec[28 + s].name.split(":")[0], own = [apart(plain, play(mod, s, { [28 + s]: 0 })), apart(plain, play(mod, s, { [38 + s]: 1.5 }))];
  const rest = {}; for (let i = 0; i < 10; i++) if (i !== s) { rest[28 + i] = 0; rest[38 + i] = 1.5; }
  say(own[0] > .002 && own[1] > .002 && apart(plain, play(mod, s, rest)) === 0, `${name}: own knobs change it (${own.map((v) => v.toFixed(3)).join(", ")}), everybody else's do not`);
  if (other) say(apart(plain, play(other, s)) === 0, `${name}: at the default settings the same as ${process.argv[2].split("/").pop()}`);
}
process.exit(bad ? 1 : 0);
