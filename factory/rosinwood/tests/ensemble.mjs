// Rosewood Strings: every chair sounds and falls silent, quick notes are heard, nothing hangs or bursts, parts are kept apart.
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process"; import { fileURLToPath } from "node:url";
// each section, and the checks of the whole orchestra, in a process of its own, six at a time
if (!process.argv[2]) {
  const jobs = [..."0123456789", "rest"], out = []; let next = 0, failed = false;
  await Promise.all(Array.from({ length: 6 }, async () => { while (next < jobs.length) { const i = next++; await new Promise((done) => execFile(process.execPath, [fileURLToPath(import.meta.url), jobs[i]], (e, text, err) => { out[i] = text + err; if (e) failed = true; done(); })); } }));
  console.log(out.join("").trimEnd()); process.exit(failed ? 1 : 0);
}
const only = process.argv[2];
const m = new WebAssembly.Module(readFileSync(new URL("../strings.wasm", import.meta.url))), LOW = [55, 55, 55, 48, 36, 28, 55, 55, 48, 36], HIGH = [96, 93, 91, 86, 79, 62, 91, 91, 86, 79];
const SR = 48000; let bad = 0;
const say = (ok, text) => { console.log((ok ? "ok    " : "FAIL  ") + text); if (!ok) bad++; };
const hz = (k) => 440 * 2 ** ((k - 69) / 12), db = (e) => 10 * Math.log10(e + 1e-14);
function make(sr = SR, params = {}) {
  const ex = new WebAssembly.Instance(m, { env: { abort() {} } }).exports; ex.init(sr, 128, 2);
  const at = ex.getOutputPtr() >>> 2, par = ex.getParamsPtr() >>> 2, f = () => new Float32Array(ex.memory.buffer);
  for (const [i, v] of Object.entries(params)) f()[par + +i] = v;
  return { ex, run(s) { let e = 0, n = 0, top = 0; for (let k = Math.ceil(s * sr / 128); k--;) { ex.process(128); const x = f(); for (let c = 0; c < 2; c++) for (let i = 0; i < 128; i++) { const v = x[at + c * 8192 + i]; e += v * v; n++; top = Math.max(top, Math.abs(v)); if (!(Math.abs(v) <= 1.0001)) top = NaN; } } return { db: db(e / n), top }; } };
}
const id = (key, part, inst) => key | part << 7 | inst + 1 << 11;
for (let s = 0; s < 10; s++) {
  if (only !== String(s)) continue;
  const lev = [], quick = [], STARTS = 8; let hang = 0; // one held note differs from the next by up to 3 dB (240 takes), so from eight starts
  for (let k = LOW[s]; k <= HIGH[s]; k += 3) for (const v of [.3, .75]) {
    const p = make(SR, { 16: 0 }); p.ex.noteOn(id(k, 1, s), hz(k), v); p.run(.4); const r = p.run(.6); lev.push([r.db, k, v]); if (Number.isNaN(r.top)) hang++;
    p.ex.noteOff(id(k, 1, s)); p.run(5); if (p.run(.2).db > -75) hang++;
    if (v > .5) { const h = []; for (let start = 0; start < STARTS; start++) { const z = make(SR, { 16: 0 }); for (let i = 0; i < start; i++) { z.ex.noteOn(id(k, 1, s), hz(k), .5); z.run(.05 + .017 * start); z.ex.noteOff(id(k, 1, s)); z.run(.4); } for (let i = 0; i < 5; i++) { z.ex.noteOn(id(k, 1, s), hz(k), v); z.run(.4); h.push(z.run(.6).db); z.ex.noteOff(id(k, 1, s)); z.run(1); } } const held = h.sort((a, b) => a - b)[h.length >> 1]; // no two notes are alike: against the middle one of five
      const l = []; for (let turn = 0; turn < 4; turn++) { const q = make(SR, { 16: 0 }); for (let i = 0; i < turn; i++) { q.ex.noteOn(id(k, 1, s), hz(k), .5); q.run(.06 + .02 * turn); q.ex.noteOff(id(k, 1, s)); q.run(1); } /* another start of the dice */ for (let i = 0; i < 6; i++) { q.ex.noteOn(id(k, 1, s), hz(k), v); q.run(.085); q.ex.noteOff(id(k, 1, s)); q.run(.013); } for (let i = 0; i < 24; i++) { q.ex.noteOn(id(k, 1, s), hz(k), v); l.push(q.run(.085).db - held); q.ex.noteOff(id(k, 1, s)); q.run(.013); } } l.sort((a, b) => a - b); quick.push([l[Math.floor(l.length / 10)], k, l[0]]); }
  }
  const loud = lev.filter((x) => x[2] > .5).map((x) => x[0]), soft = lev.filter((x) => x[2] < .5).map((x) => x[0]), worst = quick.reduce((a, b) => a[0] < b[0] ? a : b);
  say(Math.min(...soft) > -58 && Math.max(...loud) < -8 && hang === 0, `chair ${s}: forte ${Math.min(...loud).toFixed(0)}..${Math.max(...loud).toFixed(0)} dB, piano ${Math.min(...soft).toFixed(0)}..${Math.max(...soft).toFixed(0)} dB, ${hang} hang`);
  const least = Math.min(...quick.map((x) => x[2]));
  say(worst[0] > -7 && least > -12, `chair ${s}: nine in ten quick repeated notes at least ${worst[0].toFixed(1)} dB of a held one (key ${worst[1]}), the weakest of all ${least.toFixed(1)}`);
}
if (only !== "rest") process.exit(bad ? 1 : 0);
for (const sr of [44100, 96000]) { const p = make(sr); for (let s = 0; s < 6; s++) p.ex.noteOn(id(LOW[s] + 12, s + 1, s), hz(LOW[s] + 12), .8); const r = p.run(1.5); say(r.top > .02 && r.top < 1, `all sections at ${sr} Hz: peak ${r.top.toFixed(2)}`); }
{ const p = make(); p.ex.noteOn(id(69, 1, 1), 440, .7); p.ex.noteOn(id(69, 2, 2), 440, .7); p.run(.5); p.ex.noteOff(id(69, 1, 1)); p.run(2); const a = p.run(.3).db; p.ex.noteOff(id(69, 2, 2)); p.run(6); say(a > -45 && p.run(.3).db < -70, "two parts on one key are let go one by one"); }
{ const p = make(SR, { 16: 0 }); p.ex.noteOn(id(69, 3, 1), 440, .7); p.run(.6); const a = p.run(.4).db; p.ex.partControl(3, 11, .1); p.run(.5); const b = p.run(.4).db; p.ex.partControl(4, 11, 1); say(a - b > 14, `expression of its own part: ${(a - b).toFixed(0)} dB softer`); }
{ const p = make(); let k = 1; for (let i = 0; i < 400; i++) { k = k * 1103515245 + 12345 & 0x7fffffff; const key = 30 + (k >> 8) % 60; if (k >> 16 & 1) p.ex.noteOn(key, hz(key), .6); else p.ex.noteOff(key); p.run(.02); } for (let i = 0; i < 128; i++) p.ex.noteOff(i); p.run(7); say(p.run(.2).db < -70, "wild playing, then every key up: silence"); }
{ const p = make(); for (const k of [40, 52, 60, 67, 76]) p.ex.noteOn(k, hz(k), .7); const r = p.run(1); for (const k of [40, 52, 60, 67, 76]) p.ex.noteOff(k); p.run(6); say(r.db > -35 && p.run(.2).db < -70, `a chord from the keyboard: ${r.db.toFixed(0)} dB, then silence`); }
{ const x = [0, 1].map((c) => { let e = 0; for (let start = 0; start < 6; start++) { const p = make(SR, { 2: c, 16: 0 }); for (let i = 0; i < start; i++) { p.ex.noteOn(id(72, 1, 1), hz(72), .5); p.run(.1 + .03 * start); p.ex.noteOff(id(72, 1, 1)); p.run(1.5); } p.ex.noteOn(id(72, 1, 1), hz(72), .7); p.run(.5); e += p.run(1).db / 6; } return e; }); /* a single note strays by 2 dB: six starts */ say(Math.abs(x[0] - x[1]) < 4, `one player or eight: ${x.map((v) => v.toFixed(1)).join(" / ")} dB`); }
{ const p = make(); const t = process.hrtime.bigint(); let load = 0; for (let i = 0; i < 40; i++) { for (let s = 0; s < 6; s++) p.ex.noteOn(id(LOW[s] + 7 + i % 5, s + 1, s), hz(LOW[s] + 7 + i % 5), .8); p.run(.08); for (let s = 0; s < 6; s++) p.ex.noteOff(id(LOW[s] + 7 + i % 5, s + 1, s)); p.run(.02); load = 4; } console.log(`      everybody playing quick notes: ${(Number(process.hrtime.bigint() - t) / 1e9 / load * 100).toFixed(0)} % of one core`); }
process.exit(bad ? 1 : 0);
