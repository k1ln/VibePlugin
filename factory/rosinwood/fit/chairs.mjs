// How loud every note of the single players is (dB, no hall, held, six starts each).   node fit/chairs.mjs [wasm] > levels.json
import { readFileSync } from "node:fs"; import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
const file = process.argv[2] || new URL("../strings.wasm", import.meta.url), SR = 44100, VIOLIN = /rosinwood/.test(String(file).split("/").pop()), SEC = VIOLIN ? [0] : [0, 6, 7, 8, 9], LOW = [55, 55, 55, 48, 36], HIGH = [100, 91, 91, 86, 79], VEL = [.45, .75];
if (isMainThread) {
  const jobs = SEC.flatMap((s, i) => Array.from({ length: HIGH[i] - LOW[i] + 1 }, (_, k) => [s, LOW[i] + k])), out = {}; let next = 0;
  await Promise.all(Array.from({ length: 8 }, () => new Promise((done) => { const w = new Worker(new URL(import.meta.url), { workerData: String(file), argv: process.argv.slice(2) }); const go = () => next < jobs.length ? w.postMessage(jobs[next++]) : (w.terminate(), done()); w.on("message", ([s, k, v]) => { (out[s] ??= {})[k] = v; go(); }); go(); })));
  console.log(JSON.stringify(out));
} else {
  const m = new WebAssembly.Module(readFileSync(workerData.startsWith("file:") ? new URL(workerData) : workerData));
  parentPort.on("message", ([s, k]) => { let sum = 0;
    for (const vel of VEL) for (let start = 0; start < 3; start++) {
      const ex = new WebAssembly.Instance(m, { env: { abort() {} } }).exports; ex.init(SR, 128, 2); const F = () => new Float32Array(ex.memory.buffer), P = ex.getParamsPtr() >>> 2, O = ex.getOutputPtr() >>> 2; F()[P + (VIOLIN ? 12 : 16)] = 0; F()[P + (VIOLIN ? 14 : 20)] = .5;
      const run = (t) => { let e = 0, n = 0; for (let i = Math.ceil(t * SR / 128); i--;) { ex.process(128); const x = F(); for (let c = 0; c < 2; c++) for (let j = 0; j < 128; j++) e += x[O + c * 8192 + j] ** 2; n += 256; } return 10 * Math.log10(e / n + 1e-14) + 10; };
      const id = (q) => VIOLIN ? q : q | 1 << 7 | s + 1 << 11, hz = (q) => 440 * 2 ** ((q - 69) / 12);
      for (let i = 0; i <= start; i++) { ex.noteOn(id(k + 5), hz(k + 5), .5); run(.13 + .05 * start); ex.noteOff(id(k + 5)); run(.6); }
      ex.noteOn(id(k), hz(k), vel); run(.15); sum += run(.7) / 6;
    }
    parentPort.postMessage([s, k, sum]); });
}
