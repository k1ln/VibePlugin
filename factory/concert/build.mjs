#!/usr/bin/env node
// Builds the concert: one plugin per instrument and "Concert Orchestra" with all of them.
//   node factory/concert/build.mjs                  everything
//   node factory/concert/build.mjs concert-violin   only these
// Each plugin's assembly.ts is the shared engine plus the models it uses (dsp/), with its
// instrument tables written in. calib.json (from calibrate.mjs) holds measured tuning and level.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLASSES, NEEDS, FILE_ORDER, CREDIT, INSTRUMENTS, SECTIONS } from "./defs.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const out = join(here, "out");

const violin = INSTRUMENTS.find((i) => i.name === "Violin");
export const ORCHESTRA = [...INSTRUMENTS, { ...violin, name: "Violin II", pan: -0.34, shares: "Violin" }];

export function plugins() {
  const single = INSTRUMENTS.map((i) => ({ id: i.id, name: "Concert " + i.name, orchestra: false, insts: [i] }));
  return [...single, { id: "concert-orchestra", name: "Concert Orchestra", orchestra: true, insts: ORCHESTRA }];
}

// ---- parameters -------------------------------------------------------------
export function params(plugin) {
  const list = [], slot = {};
  const add = (key, name, min, max, def, step, extra = {}) => {
    slot[key] = list.length;
    list.push({ name, index: list.length, min, max, default: def, ...(step ? { step } : {}), ...extra });
    return list.length - 1;
  };
  const algoSlot = plugin.insts.map(() => -1);
  if (!plugin.orchestra) {
    const i = plugin.insts[0];
    if (i.algos.length > 1) algoSlot[0] = add("algo", "Algorithm", 0, i.algos.length - 1, 0, 1, { options: i.algos.map((a) => a.label), group: "Model" });
    add("dyn", "Dynamics", 0, 1, 0.8, 0, { group: "Play" });
    add("bright", "Brightness", 0, 1, i.bright, 0, { group: "Tone" });
    add("attack", "Attack s", 0.004, 1, i.attack, 0, { group: "Play" });
    add("release", "Release s", 0.02, 3, i.release, 0, { group: "Play" });
    if (i.sustain) {
      add("vibrate", "Vibrato Hz", 3, 8, i.vibRate, 0, { group: "Vibrato" });
      add("vibdepth", "Vibrato cents", 0, 50, i.vib, 0, { group: "Vibrato" });
      add("vibdelay", "Vibrato delay s", 0, 1.5, i.vibDelay, 0, { group: "Vibrato" });
      add("noise", "Breath / bow noise", 0, 1, i.noise, 0, { group: "Tone" });
    }
    if (!i.drums) {
      add("ca", i.names[0], 0, 1, i.a, 0, { group: "Model" });
      add("cb", i.names[1], 0, 1, i.b, 0, { group: "Model" });
    } else add("ca", "Stick hardness", 0, 1, i.a, 0, { group: "Model" });
    add("hall", "Hall", 0, 1, 0.3, 0, { group: "Room" });
    add("width", "Width", 0, 1, 0.7, 0, { group: "Room" });
    add("volume", "Volume", 0, 1, 0.7, 0, { group: "Room" });
    add("tune", "Tune A4 Hz", 430, 446, 440, 0, { group: "Play" });
    if (i.sectional) add("players", "Players", 1, 6, 1, 1, { group: "Play" });
    if (i.sustain) add("mode", "Legato", 0, 1, 0, 1, { options: ["Poly", "Legato"], group: "Play" });
  } else {
    add("instrument", "Instrument", 0, plugin.insts.length, 0, 1, { options: ["Auto", ...plugin.insts.map((i) => i.name)], group: "Play" });
    add("dyn", "Dynamics", 0, 1, 0.8, 0, { group: "Play" });
    add("bright", "Brightness", 0, 1, 0.75, 0, { group: "Play" });
    add("attack", "Attack x", 0.25, 4, 1, 0, { group: "Play" });
    add("release", "Release x", 0.25, 4, 1, 0, { group: "Play" });
    add("vibrate", "Vibrato Hz", 3, 8, 5.4, 0, { group: "Play" });
    add("vibdepth", "Vibrato x", 0, 2, 1, 0, { group: "Play" });
    add("vibdelay", "Vibrato delay s", 0, 1.5, 0.25, 0, { group: "Play" });
    add("noise", "Noise x", 0, 3, 1, 0, { group: "Play" });
    add("hall", "Hall", 0, 1, 0.35, 0, { group: "Room" });
    add("width", "Width", 0, 1, 0.85, 0, { group: "Room" });
    add("volume", "Volume", 0, 1, 0.7, 0, { group: "Room" });
    add("tune", "Tune A4 Hz", 430, 446, 440, 0, { group: "Room" });
    add("players", "Section size", 1, 4, 2, 1, { group: "Room" });
    SECTIONS.forEach((s, k) => { const at = add("sec" + k, s, 0, 1.5, 1, 0, { group: "Sections" }); if (k === 0) slot.section = at; });
    plugin.insts.forEach((i, n) => {
      if (i.shares) { algoSlot[n] = algoSlot[plugin.insts.findIndex((o) => o.name === i.shares)]; return; }
      if (i.algos.length < 2) return;
      // in the orchestra the strings start on the light STK model; Cremona is one click away
      const def = i.algos[0].cls.startsWith("Cremona") ? 1 : 0;
      algoSlot[n] = add("algo" + n, i.name, 0, i.algos.length - 1, def, 1, { options: i.algos.map((a) => a.label), group: "Algorithms" });
    });
  }
  if (list.length > 63) throw new Error(plugin.id + ": " + list.length + " parameters");
  return { list, slot, algoSlot };
}

// ---- assembly ----------------------------------------------------------------
const f64s = (name, v) => `const ${name}: StaticArray<f64> = [${v.map((x) => (Number.isInteger(x) ? x + ".0" : String(+x.toFixed(6)))).join(", ")}];`;
const i32s = (name, v) => `const ${name}: StaticArray<i32> = [${v.join(", ")}];`;
const f32s = (name, v) => `const ${name}: StaticArray<f32> = [${v.map((x) => (+x.toFixed(4)).toString()).join(", ")}];`;

export function filesFor(plugin) {
  const files = new Set();
  const want = (f) => { (NEEDS[f] || []).forEach(want); files.add(f); };
  plugin.insts.forEach((i) => i.algos.forEach((a) => want(CLASSES[a.cls].file)));
  return FILE_ORDER.filter((f) => files.has(f));
}

export function assembly(plugin, cal) {
  const { list, slot, algoSlot } = params(plugin);
  const insts = plugin.insts;
  const used = new Set(insts.flatMap((i) => i.algos.map((a) => a.cls)));
  const classes = Object.keys(CLASSES).filter((c) => used.has(c));
  const algoStart = [], A = [], calAt = [], calN = [], calLo = [], cents = [], gains = [];
  for (const i of insts) {
    if (i.shares) { algoStart.push(algoStart[insts.findIndex((o) => o.name === i.shares)]); continue; }
    algoStart.push(A.length);
    for (const a of i.algos) {
      A.push(a);
      const c = cal?.[i.name]?.[a.label];
      calAt.push(cents.length); calN.push(c ? c.cents.length : 0); calLo.push(c ? c.lo : 0);
      if (c) { cents.push(...c.cents); gains.push(...c.gain); }
    }
  }
  const level = plugin.orchestra ? 0.55 : 1;
  const p = (key) => slot[key] ?? -1;
  const idx = (name) => Math.max(0, insts.findIndex((i) => i.name === name));
  const tables = [
    "// ---- tables written by build.mjs ----",
    `const N_INST: i32 = ${insts.length}, N_CLASS: i32 = ${classes.length}, N_PARAMS: i32 = ${list.length};`,
    `const ORCHESTRA: bool = ${plugin.orchestra};`,
    `const AUTO_BASS: i32 = ${idx("Double bass")}, AUTO_CELLO: i32 = ${idx("Cello")}, AUTO_VIOLA: i32 = ${idx("Viola")}, AUTO_VIOLIN: i32 = ${idx("Violin")};`,
    "// instruments: " + insts.map((i) => i.name).join(", "),
    f64s("I_LO", insts.map((i) => i.lo)), f64s("I_HI", insts.map((i) => i.hi)),
    i32s("I_SECTION", insts.map((i) => i.section)), i32s("I_DRUMS", insts.map((i) => +i.drums)),
    i32s("I_SUSTAIN", insts.map((i) => +i.sustain)), i32s("I_SECTIONAL", insts.map((i) => +i.sectional)),
    f64s("I_PAN", insts.map((i) => (plugin.orchestra ? i.pan : 0))), f64s("I_KEYPAN", insts.map((i) => i.kp)),
    f64s("I_LEVEL", insts.map((i) => (plugin.orchestra ? i.level * level : 1))),
    f64s("I_ATTACK", insts.map((i) => i.attack)), f64s("I_RELEASE", insts.map((i) => i.release)),
    f64s("I_VIB", insts.map((i) => i.vib)), f64s("I_HALL", insts.map((i) => i.hall)),
    f64s("I_CA", insts.map((i) => i.a)), f64s("I_CB", insts.map((i) => i.b)),
    f64s("I_BRIGHT", insts.map((i) => i.bright)), f64s("I_NOISE", insts.map((i) => i.noise)),
    i32s("I_ALGO", algoStart), i32s("I_ALGOS", insts.map((i) => i.algos.length)),
    "// algorithms: " + A.map((a) => a.label).join(", "),
    i32s("A_CLS", A.map((a) => classes.indexOf(a.cls))), i32s("A_VARIANT", A.map((a) => a.variant)), f64s("A_SHAPE", A.map((a) => a.shape)),
    "// classes: " + classes.join(", "),
    i32s("C_CAP", classes.map((c) => CLASSES[c].cap)), i32s("C_HEAVY", classes.map((c) => CLASSES[c].heavy || 0)),
    i32s("C_OWNVIB", classes.map((c) => CLASSES[c].ownvib || 0)),
    "// measured: cents to add and level, every semitone",
    i32s("CAL_AT", calAt), i32s("CAL_N", calN), f64s("CAL_LO", calLo),
    f32s("CAL_CENTS", cents.length ? cents : [0]), f32s("CAL_GAIN", gains.length ? gains : [1]),
    i32s("P_ALGO", algoSlot),
    `const P_INSTRUMENT: i32 = ${p("instrument")}, P_DYN: i32 = ${p("dyn")}, P_BRIGHT: i32 = ${p("bright")}, P_ATTACK: i32 = ${p("attack")}, P_RELEASE: i32 = ${p("release")};`,
    `const P_VIBRATE: i32 = ${p("vibrate")}, P_VIBDEPTH: i32 = ${p("vibdepth")}, P_VIBDELAY: i32 = ${p("vibdelay")}, P_NOISE: i32 = ${p("noise")};`,
    `const P_CHAR_A: i32 = ${p("ca")}, P_CHAR_B: i32 = ${p("cb")}, P_HALL: i32 = ${p("hall")}, P_WIDTH: i32 = ${p("width")}, P_VOLUME: i32 = ${p("volume")};`,
    `const P_TUNE: i32 = ${p("tune")}, P_PLAYERS: i32 = ${p("players")}, P_MODE: i32 = ${p("mode")}, P_SECTION: i32 = ${p("section")};`,
    "function makeVoice(cls: i32): Voice {",
    ...classes.slice(0, -1).map((c, k) => `  if (cls == ${k}) return ${CLASSES[c].make || `new ${c}()`};`),
    `  return ${CLASSES[classes.at(-1)].make || `new ${classes.at(-1)}()`};`,
    "}",
    "function setDefaults(): void {",
    ...list.map((q) => `  params[${q.index}] = <f32>${q.default};`),
    "}",
  ];
  // parameters a plugin does not have keep a fixed value
  const fixed = { dyn: 0.8, bright: 0.75, attack: 0.02, release: 0.2, vibrate: 5.4, vibdepth: 0, vibdelay: 0.25, noise: 0, hall: 0.3, width: 0.7, volume: 0.7, tune: 440 };
  const missing = Object.keys(fixed).filter((k) => slot[k] === undefined);
  let engine = readFileSync(join(here, "dsp/engine.ts"), "utf8");
  for (const k of missing) engine = engine.replaceAll(`par(P_${k.toUpperCase()})`, fixed[k] === 0 ? "0.0" : String(fixed[k]) + (Number.isInteger(fixed[k]) ? ".0" : ""));
  const files = filesFor(plugin);
  const agpl = files.includes("cremona");
  const source = (f) => readFileSync(f === "model" ? join(root, "factory/plugins/cremona-violin/model.ts") : join(here, "dsp", f + ".ts"), "utf8");
  const header = [
    "// =====================================================================",
    `//  ${plugin.name.toUpperCase()} — part of the VibePlugin concert`,
    "//",
    agpl ? "//  SPDX-License-Identifier: AGPL-3.0-only (it contains the Cremona violin model)" : "//  Concert engine: MIT. The models keep their own licences:",
    ...files.filter((f) => CREDIT[f]).map((f) => `//  - ${CREDIT[f]}`),
    "//  Sources and licence texts: factory/concert/NOTICE.md",
    "// =====================================================================",
    "",
  ].join("\n");
  return [header, source("core"), ...files.map(source), tables.join("\n"), engine].join("\n");
}

// ---- pack ------------------------------------------------------------------------
function gui(plugin, accent, accent2) {
  const { list } = params(plugin);
  const i = plugin.insts[0];
  const info = {
    name: plugin.name,
    sub: plugin.orchestra ? `${plugin.insts.length - 1} instruments` : i.algos.map((a) => a.label).join(" · "),
    orchestra: plugin.orchestra,
    instruments: plugin.insts.map((q) => ({ name: q.name, lo: q.lo, hi: q.hi, drums: q.drums })),
    params: list,
  };
  return readFileSync(join(here, "gui.html"), "utf8").replaceAll("__TITLE__", plugin.name).replace("__ACCENT__", accent).replace("__ACCENT2__", accent2).replace("__INFO__", JSON.stringify(info));
}

const HUES = { 0: ["#8fd3a8", "#e8d79a"], 1: ["#f2b950", "#ff8a5c"], 2: ["#d9965b", "#f0cfa0"], 3: ["#9db7ff", "#c9a8ff"], 4: ["#7fd6d6", "#e8c9a0"], 5: ["#f2a0b8", "#cbb6ff"] };

export function build(plugin, cal) {
  const dir = join(out, plugin.id);
  mkdirSync(dir, { recursive: true });
  const i = plugin.insts[0];
  const { list } = params(plugin);
  writeFileSync(join(dir, "assembly.ts"), assembly(plugin, cal));
  const [accent, accent2] = plugin.orchestra ? ["#e8c46b", "#d96b6b"] : HUES[i.section];
  writeFileSync(join(dir, "gui.html"), gui(plugin, accent, accent2));
  const names = i.algos.map((a) => a.label);
  const spec = {
    name: plugin.name,
    isInstrument: true,
    explanation: plugin.orchestra
      ? `A whole concert orchestra in one instrument: ${plugin.insts.length - 1} instruments on physical and modal models, most with a choice of open-source algorithms, seated on a stage in one hall. Plays multi-part MIDI files by part name; from a keyboard, choose the instrument.`
      : `${i.name} for the concert: physically modelled, ${names.length > 1 ? `with a choice of ${names.length} algorithms (${names.join(", ")})` : "one kit, one instrument per key"}.`,
    assembly: `factory/concert/out/${plugin.id}/assembly.ts`,
    out: `factory/concert/out/${plugin.id}/${plugin.id}.vstai`,
    guiFile: `factory/concert/out/${plugin.id}/gui.html`,
    publishedAt: Date.UTC(2026, 11, 27) + (plugin.orchestra ? 1000 : 0), // the orchestra leads its category
    theme: { accent, accent2 },
    params: list.map(({ name, index, min, max, default: d, step }) => ({ name, index, min, max, default: d, ...(step ? { step } : {}) })),
  };
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2) + "\n");
  execFileSync("node", [join(root, "factory/tools/pack-vstai.mjs"), join(dir, "spec.json")], { stdio: ["ignore", "ignore", "inherit"], cwd: root });
  if (plugin.orchestra) {
    // pack-vstai does not carry these over: add them to both copies
    for (const file of [join(dir, plugin.id + ".vstai"), join(root, "docs/gallery/data", plugin.id + ".vstai")]) {
      const doc = JSON.parse(readFileSync(file, "utf8"));
      doc.midiParts = plugin.insts.map((q) => q.name);
      writeFileSync(file, JSON.stringify(doc, null, 2));
    }
  }
}

export function calibration() {
  const f = join(here, "calib.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const only = process.argv.slice(2);
  const cal = calibration();
  for (const plugin of plugins()) {
    if (only.length && !only.includes(plugin.id)) continue;
    process.stdout.write(plugin.id + " ");
    build(plugin, cal);
    console.log("ok");
  }
}
