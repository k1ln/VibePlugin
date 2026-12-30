// Single held notes of one section, dry, for fit/section.py: float32 left then right, 2.2 s each.
import { readFileSync } from "node:fs";
const m = new WebAssembly.Module(readFileSync(process.argv[2])), SR = 44100, N = Math.round(2.2 * SR), out = [];
for (const j of JSON.parse(readFileSync(0, "utf8"))) {
  const ex = new WebAssembly.Instance(m, { env: { abort() {} } }).exports; ex.init(SR, 8192, 2);
  const mem = () => new Float32Array(ex.memory.buffer), par = ex.getParamsPtr() >>> 2, at = ex.getOutputPtr() >>> 2;
  mem()[par] = j.who; mem()[par + 1] = j.style ?? 0; for (const [i, v] of (j.tone ?? []).entries()) ex.labTone(Math.max(0, j.who - 3), i, v); if (j.tone) ex.labBuild(); mem()[par + 16] = 0; mem()[par + 20] = 0.55; ex.noteOn(j.midi, 440 * 2 ** ((j.midi - 69) / 12), j.vel);
  const x = new Float32Array(2 * N);
  for (let d = 0; d < N; d += 4096) { const c = Math.min(4096, N - d); ex.process(c); const f = mem(); x.set(f.subarray(at, at + c), d); x.set(f.subarray(at + 8192, at + 8192 + c), N + d); }
  out.push(Buffer.from(x.buffer));
}
process.stdout.write(Buffer.concat(out));
