// Loads the compiled engine and plays it, as the host does.
import { readFileSync, writeFileSync } from "node:fs";
import { P, C, I, SLOTS, encode, defaults, packSetup } from "../params.mjs";
import { presets } from "../presets.mjs";
import { tunes } from "../tunes.mjs";
export { P, C, I, SLOTS, encode, packSetup, presets, tunes };
const wasm = new WebAssembly.Module(readFileSync(new URL("../build/sawrise.wasm", import.meta.url)));
export const cmd = (kind, arg = 0) => 2 + (kind << 16) + arg;
export class Engine {
  constructor(sr = 48000, stride = 8192) { this.x = new WebAssembly.Instance(wasm, { env: { abort() { throw new Error("abort"); } } }).exports; this.sr = sr; this.stride = stride; this.x.init(sr, stride, 2); this.v = defaults(); this.o = this.x.getOutputPtr() >>> 2; this.q = this.x.getParamsPtr() >>> 2; }
  get m() { return new Float32Array(this.x.memory.buffer); }
  // by the names of params.mjs; waves: one oscillator type for all
  set(v) { for (const k in v) if (k === "waves") for (let i = 0; i <= 40; i++) this.v[I["wave" + i]] = v[k]; else this.v[I[k] ?? +k] = v[k]; const m = this.m; encode(this.v).forEach((x, i) => (m[this.q + i] = x)); return this; }
  sound(name) { return this.set(presets.find((p) => p.name === name).c); }
  dry(v = {}) { return this.set({ chorus: 0, dmix: 0, rmix: 0, sub: 0, f1type: 0, f1key: 0, a: 0, s: 1, master: 0.5, width: 0, ...v }); }
  on(n, v = 0.9) { this.x.noteOn(n, 440 * 2 ** ((n - 69) / 12), v); return this; }
  off(n) { this.x.noteOff(n); return this; }
  cmd(kind, arg) { this.x.noteOn(0, 8.18, Math.fround(cmd(kind, arg))); return this; }
  show() { return Array.from(this.m.subarray(this.x.getDisplayPtr() >>> 2, (this.x.getDisplayPtr() >>> 2) + 16)); }
  run(sec, block = 256, each) { const n = Math.round(sec * this.sr), L = new Float32Array(n), R = new Float32Array(n); for (let a = 0; a < n; a += block) { const k = Math.min(block, n - a); if (each) each(a / this.sr); this.x.process(k); const m = this.m; L.set(m.subarray(this.o, this.o + k), a); R.set(m.subarray(this.o + this.stride, this.o + this.stride + k), a); } return { L, R }; }
}
export const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
export const peak = (x) => x.reduce((s, v) => Math.max(s, Math.abs(v)), 0);
export const db = (x) => 20 * Math.log10(Math.max(x, 1e-9));
// Blackman-Harris spectrum, power of two; magnitude of a unit sine = 1
export function spectrum(x, sr) { const N = 2 ** Math.floor(Math.log2(x.length)), re = new Float64Array(N), im = new Float64Array(N); let w = 0;
  for (let i = 0; i < N; i++) { const a = 2 * Math.PI * i / N, h = 0.35875 - 0.48829 * Math.cos(a) + 0.14128 * Math.cos(2 * a) - 0.01168 * Math.cos(3 * a); re[i] = x[i] * h; w += h; }
  for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; } }
  for (let l = 2; l <= N; l <<= 1) { const h = l >> 1; for (let k = 0; k < h; k++) { const c = Math.cos(2 * Math.PI * k / l), s = -Math.sin(2 * Math.PI * k / l); for (let i = k; i < N; i += l) { const a = re[i + h] * c - im[i + h] * s, b = re[i + h] * s + im[i + h] * c; re[i + h] = re[i] - a; im[i + h] = im[i] - b; re[i] += a; im[i] += b; } } }
  const mag = new Float64Array(N / 2); for (let i = 0; i < N / 2; i++) mag[i] = 2 * Math.hypot(re[i], im[i]) / w; return { mag, hz: sr / N, at: (f) => { const c = Math.round(f / (sr / N)); let m = 0; for (let i = Math.max(0, c - 3); i <= Math.min(N / 2 - 1, c + 3); i++) m += mag[i] ** 2; return Math.sqrt(m / 2.0044); } }; }
export function wav(file, { L, R }, sr) { const b = Buffer.alloc(44 + L.length * 4); b.write("RIFF", 0); b.writeUInt32LE(36 + L.length * 4, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(L.length * 4, 40); for (let i = 0; i < L.length; i++) { b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 4); b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), 46 + i * 4); } writeFileSync(file, b); }
let bad = 0, n = 0; export const ok = (c, label, info = "") => { n++; if (!c) bad++; if (!c || process.env.V) console.log((c ? "ok   " : "FAIL ") + label + "  " + info); };
export const done = () => { console.log(`${n - bad}/${n} passed`); process.exit(bad ? 1 : 0); };
