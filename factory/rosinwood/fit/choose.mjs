// Which violin? Draws bodies by lot (Rays in dsp/violin.ts) and keeps the most balanced: no key whose upper overtones shout, none that has lost its lower ones.
//   node fit/choose.mjs [how many] [Q] [Hz from mode to mode]
import { readFileSync } from "node:fs";
const [many = 600, q = 32, gap = 55] = process.argv.slice(2).map(Number), SR = 44100;
const ex = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL("../strings.wasm", import.meta.url))), { env: { abort() {} } }).exports; ex.init(SR, 128, 2);
ex.labRay(1, q); ex.labRay(0, gap); { const P = ex.getParamsPtr() >>> 2; new Float32Array(ex.memory.buffer)[P + 55] = .5; ex.process(128); }
const f1 = 240, step = 1 / 48, nf = Math.floor(Math.log2(11000 / f1) / step), W = [...Array(nf).keys()].map((i) => { const w = 2 * Math.PI * f1 * 2 ** (i * step) / SR; return [Math.cos(w), Math.sin(w)]; });
const mag = (x) => W.map(([c, s]) => { let a = 0, b = 0, p = 1, q = 0; for (let i = 0; i < 3000; i++) { a += x[i] * p; b += x[i] * q; const t = p * c - q * s; q = q * c + p * s; p = t; } return a * a + b * b; });
const res = [];
for (let n = 0; n < many; n++) {
  const seed = 1000003 * (n + 1) | 0; ex.labViolinNo(seed); ex.labRayClick(); const o = ex.getOutputPtr() >>> 2, m = new Float32Array(ex.memory.buffer), a = mag(m.subarray(o, o + 3000)), b = mag(m.subarray(o + 4096, o + 7096)), L = a.map((v, i) => 10 * Math.log10((v + b[i]) / 2));
  const at = (f) => { const x = Math.log2(f / f1) / step; if (x < 0) return 0; if (x >= nf - 1) return 0; const i = x | 0; return L[i] + (L[i + 1] - L[i]) * (x - i); };
  let bad = 0, worst = 0;
  for (let k = 55; k <= 98; k += .5) { const f = 440 * 2 ** ((k - 69) / 12), h = [1, 2, 3, 4, 5, 6].map((j) => at(f * j)), base = Math.max(h[0], h[1]), over = Math.max(h[2], h[3], h[4]) - Math.min(4, Math.max(-4, base)); bad += Math.max(0, over - 3) ** 2 + Math.max(0, -4 - h[0]) ** 2 + Math.max(0, h[0] - 4) ** 2 + .5 * Math.max(0, -7 - h[1]) ** 2 + .5 * Math.max(0, -10 - h[2]) ** 2 + .5 * Math.max(0, h[1] - 5) ** 2; worst = Math.max(worst, over); }
  res.push([bad / 87, worst, seed]);
}
res.sort((a, b) => a[0] - b[0]); console.log("Q", q, "gap", gap, "| typical badness", res[many >> 1][0].toFixed(1), "| best:", res.slice(0, 4).map((r) => `${r[2]} (${r[0].toFixed(1)}, over ${r[1].toFixed(0)} dB)`).join("  "));
