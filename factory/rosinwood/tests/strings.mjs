// The four strings: one the bow has left rings on until it is played again, one that is refingered stops.
//   node factory/rosinwood/tests/strings.mjs
import { readFileSync } from "node:fs";
const mod = new WebAssembly.Module(readFileSync(new URL("../rosinwood.wasm", import.meta.url))), SR = 44100, hz = (m) => 440 * 2 ** ((m - 69) / 12);
// level of the first four overtones of `of` that `next` does not share, `at` s after the change, against just before it; dB
function left(first, next, at, { solo = 0, ring = .5, third } = {}) {
  const ex = new WebAssembly.Instance(mod, { env: { abort() {}, seed: () => 1 } }).exports; ex.init(SR, 8192, 2);
  const p = ex.getParamsPtr() >>> 2, o = ex.getOutputPtr() >>> 2, set = (i, v) => { new Float32Array(ex.memory.buffer)[p + i] = v; };
  set(12, 0); set(1, 0); set(19, 0); set(8, 0); /* the strings alone: no hall, no resonance, no human touch, no vibrato (so A4 is the open string) */ set(13, solo); set(24, ring); set(37, 0); /* nor rosin: the grain of the next note reaches under the overtones listened to here */ ex.process(1); const x = new Float32Array(1.6 * SR), ev = [[.05, 1, first], [.5, 1, next], [solo ? .52 : .5, 0, first], ...(third ? [[.6, 1, third], [.6, 0, next]] : [])];
  for (let t = 0, k = 0; t < x.length; t += 32) { for (; k < ev.length && ev[k][0] * SR <= t; k++) ev[k][1] ? ex.noteOn(ev[k][2], hz(ev[k][2]), .7) : ex.noteOff(ev[k][2]); ex.process(32); x.set(new Float32Array(ex.memory.buffer).subarray(o, o + 32), t); }
  const others = [next, third].filter(Boolean), fs = [1, 2, 3, 4, 5, 6].map((k) => k * hz(first)).filter((f) => others.every((m) => [...Array(12).keys()].every((j) => Math.abs(f - (j + 1) * hz(m)) > 60))).slice(0, 4);
  const lev = (t) => { const n = 3528, i0 = Math.round(t * SR) - n / 2; let e = 0; for (const f of fs) { let a = 0, b = 0; for (let i = 0; i < n; i++) { const w = .5 - .5 * Math.cos(2 * Math.PI * i / n), q = 2 * Math.PI * f * i / SR; a += w * x[i0 + i] * Math.cos(q); b += w * x[i0 + i] * Math.sin(q); } e += a * a + b * b; } return 10 * Math.log10(e + 1e-12); };
  return lev(.5 + at) - lev(.42);
}
let bad = 0; const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"} ${what}`); }, f = (v) => v.toFixed(0) + " dB";
const refinger = left(71, 75, .15), cross = left(71, 76, .15), open = left(69, 78, .25), stopped = left(71, 78, .25);
// (the recordings: 4 to 7 dB, fit/ringing.py)
check(cross > refinger + 3, `150 ms on: a string the bow left has ${f(cross)}, a refingered one ${f(refinger)}`);
// (the recordings: 2 to 3 dB)
check(open > stopped + 2, `250 ms on: an open string has ${f(open)}, a stopped one ${f(stopped)}`);
const again = left(69, 78, .25, { third: 71 }), free = left(69, 78, .25);
check(again < free - 8, `played again, the ringing string stops: ${f(again)} instead of ${f(free)}`);
const s1 = left(69, 71, .15, { solo: 1 }), s2 = left(69, 79, .15, { solo: 1 });
check(s2 > s1 + 6, `legato mode crosses strings for a wide leap: ${f(s2)}, on the same string ${f(s1)}`);
const r0 = left(69, 78, .2, { ring: 0 }), r1 = left(69, 78, .2, { ring: 1 });
check(r1 > r0 + 15, `String ring knob: ${f(r0)} at 0, ${f(r1)} at full`);
// the instrument rings when the bow is off: a short stroke, everything sounding 0.3 to 0.5 s after the key is let go
function after(midi, res, held = .15) {
  const ex = new WebAssembly.Instance(mod, { env: { abort() {}, seed: () => 1 } }).exports; ex.init(SR, 8192, 2);
  const p = ex.getParamsPtr() >>> 2, o = ex.getOutputPtr() >>> 2; for (const [i, v] of [[12, 0], [24, 0], [1, res]]) new Float32Array(ex.memory.buffer)[p + i] = v; ex.process(1); // own string damped: what is left is the rest
  let top = 0, late = 0; ex.noteOn(midi, hz(midi), .7);
  for (let t = 0; t < .7 * SR; t += 64) { if (Math.abs(t - held * SR) < 32) ex.noteOff(midi); ex.process(64); const x = new Float32Array(ex.memory.buffer); let e = 0; for (let i = 0; i < 64; i++) e += x[o + i] ** 2 + x[o + 8192 + i] ** 2; if (t < held * SR) top = Math.max(top, e); else if (t > (held + .3) * SR && t < (held + .5) * SR) late += e / (.2 * SR / 64); }
  return 10 * Math.log10(late / top + 1e-12);
}
const none = after(74, 0), some = after(74, .5), full = after(74, 1), alien = after(73, .5);
check(some > none + 10 && some > -45, `wood and open strings ring on after a short D5: ${f(some)}, without them ${f(none)}, at full ${f(full)}`);
check(some > alien + 4, `the open strings answer to notes they share an overtone with: D5 ${f(some)}, C#5 ${f(alien)}`);
process.exit(bad ? 1 : 0);
