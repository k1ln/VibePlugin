// Render server for the fitter. One JSON job per stdin line; answers with
// a 4-byte length (samples) and that many float32 samples (mono, left+right mean) on stdout.
//   job: {style, violin, midi, vel, off, dur, gesture?: {index: value}, body?: [..], vib?: [cents, rate, delay], dry?, sr?}
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(readFileSync(join(here, "../rosinwood.wasm")));

export function render(job) {
  const ex = new WebAssembly.Instance(module, { env: { abort() {}, seed: () => 1 } }).exports;
  const sr = job.sr ?? 44100, block = 256;
  ex.init(sr, 8192, 2);
  const par = ex.getParamsPtr() >>> 2;
  let mem = new Float32Array(ex.memory.buffer);
  mem[par] = job.style;
  ex.labViolin(job.violin ?? 0);
  for (const [i, v] of Object.entries(job.params ?? {})) mem[par + Number(i)] = v;
  if (job.gesture) for (const [i, v] of Object.entries(job.gesture)) ex.labGesture(job.violin ?? 0, job.style, Number(i), v);
  ex.process(1);
  if (job.seed) ex.labSeed(job.seed);
  if (job.weave) job.weave.forEach((v, i) => ex.labWeave(i, v));
  if (job.body) { job.body.forEach((v, i) => ex.labBody(i, v)); ex.labDesign(); }
  if (job.vib) ex.labVibrato(...job.vib);
  if (job.room) ex.labRoom(...job.room);
  if (job.nowood) ex.labWood(60, 0);
  if (job.dry) ex.labDry(1);
  if (job.recorded) ex.labAsRecorded(1); // swell into the note as the recorded player did
  const total = Math.ceil(job.dur * sr), off = Math.floor(job.off * sr);
  const out = new Float32Array(total), right = new Float32Array(total);
  ex.noteOn(job.midi, 440 * 2 ** ((job.midi - 69) / 12), job.vel);
  const at = ex.getOutputPtr() >>> 2;
  let released = false, next = 0;
  for (let done = 0; done < total; ) {
    let n = Math.min(block, total - done);
    if (!released && done + n > off) n = off - done;
    // job.ramp: [[seconds, controller, value], ...] applied as the note plays
    while (job.ramp && next < job.ramp.length && job.ramp[next][0] * sr <= done) ex.controlChange(job.ramp[next][1], job.ramp[next++][2]);
    if (n <= 0) { ex.noteOff(job.midi); released = true; continue; }
    ex.process(n);
    mem = new Float32Array(ex.memory.buffer);
    for (let i = 0; i < n; i++) {
      out[done + i] = job.stereo ? mem[at + i] : 0.5 * (mem[at + i] + mem[at + 8192 + i]);
      if (job.stereo) right[done + i] = mem[at + 8192 + i];
    }
    done += n;
  }
  if (!job.stereo) return out;
  const both = new Float32Array(total * 2); // left, then right
  both.set(out); both.set(right, total);
  return both;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    const out = render(JSON.parse(line));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(out.length);
    if (!process.stdout.write(Buffer.concat([head, Buffer.from(out.buffer)]))) await new Promise((r) => process.stdout.once("drain", r));
  }
}
