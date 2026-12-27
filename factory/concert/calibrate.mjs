#!/usr/bin/env node
// Plays every instrument with every algorithm across its range, measures pitch and level,
// and writes calib.json, which build.mjs puts into the plugins.
//   node factory/concert/calibrate.mjs                      all, in several processes, with a report
//   node factory/concert/calibrate.mjs Violin "French horn" only these instruments
//   node factory/concert/calibrate.mjs --check              measure with the stored values, change nothing
import { writeFileSync, mkdtempSync, readFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { cpus } from "node:os";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { plugins, assembly, params, calibration } from "./build.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const tmp = mkdtempSync(join(tmpdir(), "concert-cal-"));
const SR = 48000;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

export async function compile(plugin, cal) {
  const src = join(tmp, plugin.id + ".ts"), wasm = join(tmp, plugin.id + ".wasm");
  writeFileSync(src, assembly(plugin, cal));
  execFileSync("node", [join(root, "compiler/asc-driver.mjs"), src, wasm], { stdio: "pipe" });
  return WebAssembly.compile(readFileSync(wasm));
}

export async function play(module, set, notes, seconds, offAt = Infinity) {
  const { exports: ex } = await WebAssembly.instantiate(module, { env: { abort() {}, seed: () => 1 } });
  ex.init(SR, 8192, 2);
  const par = ex.getParamsPtr() >>> 2;
  let mem = new Float32Array(ex.memory.buffer);
  for (const [i, v] of Object.entries(set)) mem[par + +i] = v;
  const total = Math.floor(seconds * SR), L = new Float32Array(total), R = new Float32Array(total);
  ex.process(0);
  for (const n of notes) ex.noteOn(n.id ?? n.note, hz(n.note), n.vel ?? 0.8);
  let off = false;
  for (let at = 0; at < total; at += 256) {
    if (!off && at >= offAt * SR) { off = true; for (const n of notes) ex.noteOff(n.id ?? n.note); }
    const len = Math.min(256, total - at);
    ex.process(len);
    mem = new Float32Array(ex.memory.buffer);
    const out = ex.getOutputPtr() >>> 2;
    L.set(mem.subarray(out, out + len), at); R.set(mem.subarray(out + 8192, out + 8192 + len), at);
  }
  return { L, R };
}

export function rms(x, from, to) {
  let s = 0;
  const a = Math.floor(from * SR), b = Math.min(x.length, Math.floor(to * SR));
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
}

// normalised square difference (McLeod) at one lag
function nsdf(x, start, n, lag) {
  let ac = 0, m = 0;
  for (let i = start; i < start + n; i++) { const a = x[i], b = x[i + lag]; ac += a * b; m += a * a + b * b; }
  return m > 0 ? (2 * ac) / m : 0;
}

/** Pitch near `want` Hz: cents off, how periodic, and whether it is another octave. */
export function pitch(x, from, to, want) {
  const start = Math.floor(from * SR);
  const T = SR / want;
  const k = Math.max(1, Math.round(400 / T));           // several periods, for short ones
  const n = Math.min(Math.floor((to - from) * SR), x.length - start - Math.ceil(T * k * 2.4) - 4);
  const best = (lo, hi) => {
    let b = -2, at = 0;
    for (let l = Math.max(2, Math.floor(lo)); l <= Math.ceil(hi); l++) { const v = nsdf(x, start, n, l); if (v > b) { b = v; at = l; } }
    const a = nsdf(x, start, n, at - 1), c = nsdf(x, start, n, at + 1);
    const d = a - 2 * b + c;
    return { lag: at + (d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0), v: b, edge: at <= Math.floor(lo) || at >= Math.ceil(hi) };
  };
  // search one period around the wanted pitch, then refine on k periods
  const one = best(T * 2 ** (-3.5 / 12), T * 2 ** (3.5 / 12));
  const many = k > 1 ? best(one.lag * k - 1.5, one.lag * k + 1.5) : one;
  const lag = k > 1 ? many.lag / k : one.lag;
  const half = T > 8 ? best(T * 0.5 * 0.94, T * 0.5 * 1.06) : { v: 0 };
  const twice = best(T * 2 * 0.94, T * 2 * 1.06);
  let octave = 0;
  if (half.v > 0.9 && half.v >= one.v - 0.02) octave = 1;
  else if (twice.v > 0.8 && twice.v > one.v + 0.15) octave = -1;
  return { cents: 1200 * Math.log2(T / lag), clarity: one.v, octave, edge: one.edge };
}

// instruments whose tone has no single period: level only
// (a kettledrum's partials 1 : 1.5 : 2 repeat an octave below the note one hears, so it is not measured)
const noPitch = (inst) => inst.drums || inst.name === "Tubular bells" || inst.name === "Timpani";

async function measure(plugin, cal, report) {
  const inst = plugin.insts[0];
  const module = await compile(plugin, cal);
  const { slot } = params(plugin);
  const result = {};
  for (let a = 0; a < inst.algos.length; a++) {
    const algo = inst.algos[a];
    const set = {};
    const put = (key, v) => { if (slot[key] !== undefined) set[slot[key]] = v; };
    put("algo", a); put("vibdepth", 0); put("hall", 0); put("width", 0); put("players", 1); put("noise", inst.noise); put("volume", Math.SQRT1_2);
    const old = cal?.[inst.name]?.[algo.label];
    const row = { lo: inst.lo, cents: [], gain: [] };
    const notes = [];
    if (inst.drums) notes.push(36, 38, 41, 45, 49);
    else for (let n = inst.lo; n <= inst.hi; n++) notes.push(n);
    const bad = [];
    const levels = [];
    for (let i = 0; i < notes.length; i++) {
      const note = notes[i];
      const sus = inst.sustain;
      const { L } = await play(module, set, [{ note }], sus ? 1.3 : 0.6);
      let level = sus ? rms(L, 0.35, 1.2) : rms(L, 0.005, 0.3);
      const finite = L.every(Number.isFinite);
      if (!finite || level < 1e-5) bad.push(`${note} ${finite ? "silent" : "NaN"}`);
      levels.push(level);
      let cents = old?.cents[inst.drums ? 0 : i] ?? 0;
      if (!noPitch(inst) && finite && level >= 1e-5) {
        const p = sus ? pitch(L, 0.6, 1.0, hz(note)) : pitch(L, 0.04, 0.3, hz(note));
        const off = p.cents + p.octave * 1200;
        if (p.octave !== 0 || p.edge || p.clarity < (sus ? 0.6 : 0.4)) bad.push(`${note} ${p.octave ? (p.octave > 0 ? "octave up" : "octave down") : p.edge ? "off pitch" : "unclear " + p.clarity.toFixed(2)}`);
        else cents = Math.max(-250, Math.min(250, cents - off));
        row.cents.push(cents);
        (row.err ??= []).push(p.octave || p.edge || p.clarity < 0.4 ? null : off);
      } else row.cents.push(cents);
    }
    // level: target over the range; failed notes borrow from their neighbours
    const target = inst.sustain ? 0.11 : inst.drums ? 0.07 : 0.085;
    row.gain = levels.map((l, i) => {
      const g = old?.gain[inst.drums ? 0 : i] ?? 1;
      return l > 1e-5 ? Math.max(0.02, Math.min(60, (g * target) / l)) : null;
    });
    const known = row.gain.map((g, i) => (g === null ? -1 : i)).filter((i) => i >= 0);
    row.gain = row.gain.map((g, i) => g ?? (known.length ? row.gain[known.reduce((b, k) => (Math.abs(k - i) < Math.abs(b - i) ? k : b))] : 1));
    const raw = row.gain;
    row.gain = raw.map((_, i) => {
      const near = raw.slice(Math.max(0, i - 2), i + 3).slice().sort((x, y) => x - y);
      return near[near.length >> 1];
    });
    if (inst.drums) {
      const g = row.gain.reduce((s, v) => s + Math.log(v), 0) / row.gain.length;
      row.gain = [Math.exp(g)]; row.cents = [0];
    }
    const errs = (row.err || []).filter((e) => e !== null).map(Math.abs).sort((x, y) => x - y);
    report.push({ inst: inst.name, algo: algo.label, median: errs.length ? errs[errs.length >> 1] : 0, max: errs.length ? errs.at(-1) : 0, bad });
    delete row.err;
    result[algo.label] = row;
  }
  return result;
}

// all instruments at once, in several processes: each prints its rows and writes its part
async function parallel() {
  const names = plugins().filter((p) => !p.orchestra).map((p) => p.insts[0].name);
  const cal = {};
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const name = names[next++], part = join(tmp, "part-" + next + ".json");
      await new Promise((done) => {
        const child = spawn("node", [fileURLToPath(import.meta.url), name, "--part", part], { stdio: ["ignore", "inherit", "ignore"] });
        child.on("close", done);
      });
      try { Object.assign(cal, JSON.parse(readFileSync(part, "utf8"))); } catch { console.log(name + ": FAILED"); }
      process.stderr.write(name + " ");
    }
  };
  await Promise.all(Array.from({ length: Math.max(2, cpus().length - 2) }, worker));
  const ordered = Object.fromEntries(names.filter((n) => cal[n]).map((n) => [n, cal[n]]));
  writeFileSync(join(here, "calib.json"), JSON.stringify(ordered));
  process.stderr.write("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--part");
  const part = at >= 0 ? args.splice(at, 2)[1] : null;
  if (!args.length) return parallel();
  const check = args.includes("--check");
  const only = args.filter((a) => !a.startsWith("--"));
  const cal = part ? {} : calibration();
  const list = plugins().filter((p) => !p.orchestra && (!only.length || only.includes(p.insts[0].name)));
  if (!check) for (const p of list) delete cal[p.insts[0].name];
  const passes = check ? 1 : 3;
  let report = [];
  for (const p of list) {
    const name = p.insts[0].name;
    if (!part) process.stderr.write(name + " ");
    try {
      for (let pass = 0; pass < passes; pass++) {
        const rep = [];
        const result = await measure(p, cal, rep);
        if (!check) cal[name] = result;
        if (pass === passes - 1) report.push(...rep);
      }
    } catch (e) {
      console.error(name, String(e.stderr || e.stack || e).slice(0, 1500));
    }
    if (!check) writeFileSync(part || join(here, "calib.json"), JSON.stringify(cal, (k, v) => (typeof v === "number" ? +v.toFixed(4) : v)));
  }
  for (const r of report) console.log(`${(r.inst + " / " + r.algo).padEnd(48)} median ${r.median.toFixed(1).padStart(6)} c  max ${r.max.toFixed(1).padStart(6)} c  ${r.bad.length ? "BAD " + r.bad.length + ": " + r.bad.slice(0, 6).join(", ") : ""}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
