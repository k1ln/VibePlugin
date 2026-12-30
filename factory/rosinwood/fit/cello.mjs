// Single held notes of one player of Rosewood Strings, dry, for fit/cello.py: float32 left then right, 1.6 s each.
import { readFileSync } from "node:fs";
const m = new WebAssembly.Module(readFileSync(process.argv[2])), SR = 44100, N = Math.round(1.6 * SR), out = [];
for (const j of JSON.parse(readFileSync(0, "utf8"))) {
  const ex = new WebAssembly.Instance(m, { env: { abort() {} } }).exports; ex.init(SR, 8192, 2);
  if (j.fine) ex.labFine();
  if (j.solo) { j.solo.forEach((v, i) => ex.labSolo(i, v)); ex.labBuild(); }
  if (j.wood != null) { ex.labSolo(30, j.wood); ex.labBuild(); }
  const mem = () => new Float32Array(ex.memory.buffer), par = ex.getParamsPtr() >>> 2, at = ex.getOutputPtr() >>> 2;
  mem()[par] = j.who ?? 10; mem()[par + 16] = 0; mem()[par + 20] = 0.55;
  for (const [k, v] of Object.entries(j.params ?? {})) mem()[par + +k] = v;
  ex.noteOn(j.midi, 440 * 2 ** ((j.midi - 69) / 12), j.vel);
  const x = new Float32Array(2 * N);
  for (let d = 0; d < N; d += 4096) { const c = Math.min(4096, N - d); ex.process(c); const f = mem(); x.set(f.subarray(at, at + c), d); x.set(f.subarray(at + 8192, at + 8192 + c), N + d); }
  out.push(Buffer.from(x.buffer));
}
process.stdout.write(Buffer.concat(out));
