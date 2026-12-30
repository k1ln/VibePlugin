#!/usr/bin/env node
// What a player notices: a note starts softly, as in the recordings, but is full within a tenth of a second; every
// note of a fast passage is heard; no held note dies away or starts with a jolt; no two notes are alike.
// The other tests play one long note at a time and cannot see any of this.
//   node factory/rosinwood/tests/playing.mjs
import { readFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const SR = 44100;
const STYLES = { "Sustain": 0, "Non vibrato": 1, "Molto vibrato": 2, "Col legno tratto": 10, "Sul ponticello": 11, "Sul tasto": 12, "Con sordino": 13 };
const RUN = [69, 71, 73, 74, 76, 78, 80, 81, 80, 78, 76, 74, 73, 71, 69, 67, 62, 64, 66, 67, 59, 57, 55, 57, 83, 85, 86, 88];
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

// events: [seconds, on?, midi, velocity]; returns the two channels
function play(module, events, dur, style, violin, bare = false, seed = 0) {
  const ex = new WebAssembly.Instance(module, { env: { abort() {}, seed: () => 1 } }).exports;
  ex.init(SR, 8192, 2);
  if (seed) ex.labSeed(seed);
  const par = ex.getParamsPtr() >>> 2;
  let mem = new Float32Array(ex.memory.buffer);
  ex.labViolin(violin); mem[par] = style; mem[par + 12] = 0; // no room: it would hide gaps
  if (bare) mem[par + 8] = mem[par + 19] = mem[par + 23] = mem[par + 1] = 0; // no vibrato, no human touch, no wood resonances, nothing ringing along
  ex.process(1);
  const total = Math.ceil(dur * SR), out = [new Float32Array(total), new Float32Array(total)], at = ex.getOutputPtr() >>> 2;
  const ev = events.map(([t, ...e]) => [Math.round(t * SR), ...e]).sort((a, b) => a[0] - b[0]);
  for (let done = 0, k = 0; done < total; ) {
    for (; k < ev.length && ev[k][0] <= done; k++) {
      const [, on, midi, vel] = ev[k];
      if (on) ex.noteOn(midi, hz(midi), vel); else ex.noteOff(midi);
    }
    const n = Math.min(64, total - done, k < ev.length ? ev[k][0] - done : Infinity);
    ex.process(n);
    mem = new Float32Array(ex.memory.buffer);
    out[0].set(mem.subarray(at, at + n), done);
    out[1].set(mem.subarray(at + 8192, at + 8192 + n), done);
    done += n;
  }
  return out;
}
// power of both channels over a stretch, dB
const db = (x, a, b) => {
  let s = 0;
  const i0 = Math.round(a * SR), i1 = Math.min(x[0].length, Math.round(b * SR));
  for (let i = i0; i < i1; i++) s += (x[0][i] ** 2 + x[1][i] ** 2) / 2;
  return 10 * Math.log10(s / (i1 - i0) + 1e-18);
};

function measure(style, violin) {
  const module = new WebAssembly.Module(readFileSync(new URL("../rosinwood.wasm", import.meta.url)));
  const held = (midi, vel, dur) => play(module, [[0, true, midi, vel], [dur, false, midi]], dur, style, violin);
  const len = 0.08, r = { weak: 0, late: 0, dead: 0, jolt: 0, n: 0, first: [], differ: [] };
  const x = play(module, RUN.flatMap((m, i) => [[i * len, true, m, 0.5], [(i + 0.95) * len, false, m]]), RUN.length * len, style, violin);
  const ref = Object.fromEntries([...new Set(RUN)].map((m) => [m, db(held(m, 0.5, 1.6), 0.6, 1.5)]));
  RUN.forEach((m, i) => { if (db(x, i * len, (i + 1) * len) - ref[m] < -14) r.weak++; });
  for (let midi = 55; midi <= 93; midi++) for (const vel of [0.25, 0.4, 0.55, 0.9]) {
    const y = held(midi, vel, 2.3), full = db(y, 1.3, 2.2);
    r.n++;
    r.first.push(db(y, 0.0055, 0.0255) - full);
    // the bow alone: vibrato setting in and the wandering of the stroke change the level later, which is not a slow start
    // (mean of three random seeds: sul ponticello is erratic, one draw says little)
    for (const seed of [0, 222, 3333]) {
      const bare = play(module, [[0, true, midi, vel]], 1.8, style, violin, true, seed);
      if (db(bare, 0.1, 0.2) < db(bare, 0.9, 1.8) - 4) r.late += 1 / 3;
    }
    if (full < -60) r.dead++;
    if (db(y, 0, 0.1) > full + 6) r.jolt++;
  }
  // the same note twelve times: how much the first 60 ms and the hiss above 7 kHz (second difference) change
  const again = play(module, Array.from({ length: 12 }, (_, i) => [[i * 0.4, true, 74, 0.6], [i * 0.4 + 0.3, false, 74]]).flat(), 4.8, style, violin);
  const hiss = again.map((c) => c.map((v, i) => (i > 1 ? v - 2 * c[i - 1] + c[i - 2] : 0)));
  const sd = (f) => { const v = Array.from({ length: 11 }, (_, i) => f(i + 1)), m = v.reduce((a, b) => a + b) / 11; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / 11); };
  r.differ.push(sd((i) => db(hiss, i * 0.4, i * 0.4 + 0.06)));
  return r;
}

if (!isMainThread) parentPort.postMessage(measure(workerData.style, workerData.violin));
else {
  const jobs = Object.entries(STYLES).flatMap(([name, style]) => [0].map((violin) => ({ name, style, violin })));
  const queue = [...jobs];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let job; (job = queue.shift()); )
      job.r = await new Promise((ok, no) => new Worker(new URL(import.meta.url), { workerData: { style: job.style, violin: job.violin } }).on("message", ok).on("error", no));
  }));
  let bad = 0;
  const check = (ok, what) => { if (!ok) bad++; console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
  const sum = (k) => jobs.reduce((a, j) => a + j.r[k], 0), n = sum("n");
  for (const { name, violin, r } of jobs) check(r.weak <= 2, `${name}: ${r.weak} of ${RUN.length} fast notes weak`);
  const first = jobs.flatMap((j) => j.r.first).sort((a, b) => a - b);
  check(first[n >> 1] < -9 && first[n >> 1] > -20, `soft start: 4-24 ms after the key (and the limiter's 1.5 ms) median ${first[n >> 1].toFixed(1)} dB against the held note (873 recorded notes: -16, half of them within -22 to -11)`);
  const differ = jobs.map((j) => j.r.differ[0]).sort((a, b) => a - b);
  check(differ[0] > 0.5, `the same note played again differs: bow sound at the start varies by ${differ[0].toFixed(1)} to ${differ.at(-1).toFixed(1)} dB (sd)`);
  check(sum("late") <= n * 0.005, `${sum("late").toFixed(1)} of ${n} notes not full after 100-200 ms`);
  check(sum("dead") === 0, `${sum("dead")} of ${n} held notes silent`);
  check(sum("jolt") <= n * 0.02, `${sum("jolt")} of ${n} notes start more than 6 dB hot`);
  process.exit(bad ? 1 : 0);
}
