// faust-adapter.mjs
// =====================================================================
//  Wraps the WebAssembly that the Faust compiler produces in the VibePlugin
//  plugin ABI (src/WasmAbi.h), so a Faust plugin is — to the host, the web
//  player and the WebCLAP export — indistinguishable from an AssemblyScript one:
//
//      init / process / getInputPtr / getOutputPtr / getParamsPtr / getNumParams
//      noteOn / noteOff / controlChange / transport / getDisplayPtr   (when used)
//
//  Faust's own module is compiled in its EXTERNAL-memory flavour (`-lang wasm-e`),
//  where every function takes the address of a DSP instance — which is what lets
//  one module hold several polyphonic voices. The adapter:
//    * turns the imported memory into an exported one and lays out the buffers,
//    * replaces Faust's imported math functions with in-module ones (faust-math),
//    * drops Faust's own exports and the embedded JSON,
//    * adds the ABI exports in WebAssembly text and re-assembles with Binaryen.
//
//  CONTROL MAPPING (the contract the Faust prompt teaches):
//    - Each slider / nentry / checkbox / button becomes a host parameter. Its
//      index is the `[idx:N]` metadata in its label; controls without one get the
//      next free index in declaration order.
//    - Instruments (a DSP with no inputs) are polyphonic: the controls labelled
//      `freq`, `gain` and `gate` are driven by MIDI notes (Hz, velocity 0..1,
//      1/0) and are NOT host parameters. `declare nvoices "N"` sets the voice count.
//    - `[midi:ctrl N]`, `[midi:pitchwheel]`, `[midi:chanpress]` bind a control to
//      that MIDI message (also not a host parameter).
//    - `[host:tempo]` / `[host:playing]` / `[host:ppq]` bind a control to the DAW.
//    - hbargraph / vbargraph values are copied to the display region (slot order
//      = their `[idx:N]`, else declaration order) for the GUI's onDisplay.
//    - An instrument may also define `effect = ...;` (Faust's own convention): ONE
//      shared instance that processes the summed voices — reverb, chorus, delay.
//      It is compiled as a second Faust module and merged into this one; its
//      controls join the same parameter space (a control used by both the voice
//      and the effect is one parameter).
// =====================================================================

import binaryen from "binaryen";
import { mathFunctions } from "./faust-math.mjs";

const MAX_FRAMES = 8192;
const CH_BYTES = MAX_FRAMES * 4;
const MAX_PARAMS = 64;
const TEMPO_SLOT = 63;
const DISPLAY_SLOTS = 16;
const MAX_VOICES = 16;

// ---- memory map ------------------------------------------------------------
const PARAMS = 1024;                          // f32[64]
const DISPLAY = PARAMS + MAX_PARAMS * 4;      // f32[16]
const PTRS = DISPLAY + DISPLAY_SLOTS * 4;     // IN0 IN1 OUT0 OUT1 TMP0 TMP1 (i32)
const IN0 = PTRS, IN1 = PTRS + 4, OUT0 = PTRS + 8, OUT1 = PTRS + 12, TMP0 = PTRS + 16, TMP1 = PTRS + 20;
const VT = 1408;                              // voice table, 32 bytes per voice
const INBUF = 4096;
const OUTBUF = INBUF + 2 * CH_BYTES;
const TMPBUF = OUTBUF + 2 * CH_BYTES;
const VOICES = TMPBUF + 2 * CH_BYTES;

const align16 = (n) => (n + 15) & ~15;
const hasMeta = (item, key) => (item.meta || []).some((m) => key in m);
const getMeta = (item, key) => {
  for (const m of item.meta || []) if (key in m) return String(m[key]);
  return undefined;
};

// --------------------------------------------------------------------------
//  Faust JSON -> controls
// --------------------------------------------------------------------------
const INPUT_TYPES = new Set(["button", "checkbox", "hslider", "vslider", "nentry"]);
const BARGRAPH_TYPES = new Set(["hbargraph", "vbargraph"]);

function flatten(items, out = []) {
  for (const it of items || []) {
    if (it.items) flatten(it.items, out);
    else out.push(it);
  }
  return out;
}

/**
 * Describe every control of the compiled program(s). `programs` is
 * [{ json, t: "v" }] (the voice / the effect plugin) optionally followed by
 * [{ json, t: "f" }] (the instrument's global effect). A control zone is addressed by
 * its target: "v" = every voice instance, "f" = the one effect instance.
 * Throws Error with a message meant for the model.
 */
export function describeControls(programs, mode) {
  const isInstrument = mode === "instrument";
  const bind = { freq: null, gain: null, gate: null };
  const params = [], midi = [], host = [], bars = [];
  const used = new Set();
  const byLabel = new Map();

  for (const prog of programs) {
    const t = prog.t;
    for (const it of flatten(prog.json.ui)) {
      const idxMeta = getMeta(it, "idx");
      const zone = it.index;
      if (BARGRAPH_TYPES.has(it.type)) {
        bars.push({ item: it, slot: idxMeta !== undefined ? parseInt(idxMeta, 10) : -1, t, zone });
        continue;
      }
      if (!INPUT_TYPES.has(it.type)) continue;

      if (t === "v" && isInstrument && (it.label === "freq" || it.label === "gain" || it.label === "gate")) {
        bind[it.label] = it; continue;
      }

      const midiMeta = getMeta(it, "midi");
      if (midiMeta !== undefined) {
        const w = midiMeta.trim().split(/\s+/);
        let num = null;
        if (w[0] === "ctrl" && w.length > 1) num = parseInt(w[1], 10);
        else if (w[0] === "pitchwheel") num = 128;
        else if (w[0] === "chanpress" || w[0] === "aftertouch") num = 129;
        if (num !== null && Number.isFinite(num) && num >= 0 && num <= 129) {
          midi.push({ num, t, zone, min: it.min, max: it.max, label: it.label });
          continue;
        }
      }

      const hostMeta = getMeta(it, "host");
      if (hostMeta !== undefined) {
        const k = hostMeta.trim();
        if (k === "tempo" || k === "playing" || k === "ppq") { host.push({ kind: k, t, zone }); continue; }
        throw new Error(`control "${it.label}": unknown [host:${k}] (use tempo, playing or ppq)`);
      }

      // One host parameter per label: the voice and the effect may share a control.
      const prev = byLabel.get(it.label);
      if (prev) { prev.zones.push({ t, z: zone }); continue; }
      const isBool = it.type === "button" || it.type === "checkbox";
      const p = {
        label: it.label, type: it.type, zones: [{ t, z: zone }],
        min: isBool ? 0 : it.min, max: isBool ? 1 : it.max,
        init: it.init ?? 0, step: it.step ?? 0,
        unit: getMeta(it, "unit"), idx: idxMeta !== undefined ? parseInt(idxMeta, 10) : -1,
      };
      byLabel.set(it.label, p);
      params.push(p);
    }
  }

  // indices: explicit [idx:N] first, then the rest in declaration order
  for (const p of params) {
    if (p.idx === -1) continue;
    if (!Number.isInteger(p.idx) || p.idx < 0 || p.idx >= TEMPO_SLOT)
      throw new Error(`control "${p.label}": [idx:${p.idx}] must be an integer 0..${TEMPO_SLOT - 1}`);
    if (used.has(p.idx)) throw new Error(`two controls use [idx:${p.idx}] ("${p.label}" is the second) — every [idx] must be unique`);
    used.add(p.idx);
  }
  let next = 0;
  for (const p of params) {
    if (p.idx !== -1) continue;
    while (used.has(next)) next++;
    if (next >= TEMPO_SLOT) throw new Error(`too many controls: at most ${TEMPO_SLOT} host parameters (0..${TEMPO_SLOT - 1})`);
    p.idx = next; used.add(next);
  }
  params.sort((a, b) => a.idx - b.idx);

  // display slots
  const usedSlots = new Set(bars.filter((b) => b.slot >= 0).map((b) => b.slot));
  let ns = 0;
  for (const b of bars) {
    if (b.slot >= 0) continue;
    while (usedSlots.has(ns)) ns++;
    b.slot = ns; usedSlots.add(ns);
  }
  for (const b of bars)
    if (b.slot < 0 || b.slot >= DISPLAY_SLOTS)
      throw new Error(`bargraph "${b.item.label}": display slot ${b.slot} is out of range 0..${DISPLAY_SLOTS - 1}`);

  return { params, midi, host, bars, bind };
}

// --------------------------------------------------------------------------
//  The adapter module text
// --------------------------------------------------------------------------
const f32c = (x) => {
  const v = Math.fround(Number.isFinite(x) ? x : 0);
  return `(f32.const ${Object.is(v, -0) ? "-0" : v.toExponential(9)})`;
};
const i32c = (x) => `(i32.const ${x | 0})`;

/** Memory layout for a given module pair. */
function layout(json, fxJson, instrument, nvoices) {
  const NV = instrument ? nvoices : 1;
  const VSIZE = align16(json.size);
  const VEND = VOICES + NV * VSIZE;
  const FXDSP = align16(VEND);
  const FXSIZE = fxJson ? align16(fxJson.size) : 0;
  return { NV, VSIZE, VEND, FXDSP, FXSIZE, END: FXDSP + FXSIZE };
}

function adapterText({ fn, fxFn, json, fxJson, ctl, mode, nvoices }) {
  const instrument = mode === "instrument";
  const { NV, VSIZE, VEND, FXDSP } = layout(json, fxJson, instrument, nvoices);
  const nin = json.inputs, nout = json.outputs;
  const hasFx = !!fxJson;
  const nparams = ctl.params.length ? Math.max(...ctl.params.map((p) => p.idx)) + 1 : 0;
  const L = [];
  const emit = (s) => L.push(s);

  // write `val` into a control zone of the voices ("v") or of the effect instance ("f")
  const put = (t, zone, val) => (t === "f"
    ? `(f32.store ${i32c(FXDSP + zone)} ${val})`
    : `(call $setAll ${i32c(zone)} ${val})`);
  const putAll = (zones, val) => zones.map((z) => put(z.t, z.z, val)).join("\n    ");

  emit(`(global $sr (mut i32) (i32.const 44100))`);
  emit(`(global $nch (mut i32) (i32.const 2))`);
  emit(`(global $age (mut i32) (i32.const 0))`);

  emit(`(func $setAll (param $zone i32) (param $val f32)
    (local $p i32)
    (local.set $p ${i32c(VOICES)})
    (loop $l
      (f32.store (i32.add (local.get $p) (local.get $zone)) (local.get $val))
      (local.set $p (i32.add (local.get $p) ${i32c(VSIZE)}))
      (br_if $l (i32.lt_u (local.get $p) ${i32c(VEND)}))))`);

  emit(`(func $getInputPtr (export "getInputPtr") (result i32) ${i32c(INBUF)})`);
  emit(`(func $getOutputPtr (export "getOutputPtr") (result i32) ${i32c(OUTBUF)})`);
  emit(`(func $getParamsPtr (export "getParamsPtr") (result i32) ${i32c(PARAMS)})`);
  emit(`(func $getNumParams (export "getNumParams") (result i32) ${i32c(nparams)})`);
  if (ctl.bars.length)
    emit(`(func $getDisplayPtr (export "getDisplayPtr") (result i32) ${i32c(DISPLAY)})`);

  // ---- init
  const defaults = ctl.params.map((p) =>
    `(f32.store ${i32c(PARAMS + 4 * p.idx)} ${f32c(p.init)})`).join("\n    ");
  const applyDefaults = ctl.params.map((p) => putAll(p.zones, f32c(p.init))).join("\n    ");
  emit(`(func $init (export "init") (param $srf f32) (param $maxFrames i32) (param $ch i32)
    (local $p i32)
    (global.set $sr (i32.trunc_sat_f32_s (f32.add (local.get $srf) (f32.const 0.5))))
    (global.set $nch (select (i32.const 2) (select (i32.const 1) (local.get $ch) (i32.lt_s (local.get $ch) (i32.const 1)))
                              (i32.gt_s (local.get $ch) (i32.const 2))))
    (memory.fill ${i32c(PARAMS)} (i32.const 0) ${i32c(MAX_PARAMS * 4 + DISPLAY_SLOTS * 4)})
    (i32.store ${i32c(IN0)}  ${i32c(INBUF)})
    (i32.store ${i32c(IN1)}  ${i32c(INBUF + CH_BYTES)})
    (i32.store ${i32c(OUT0)} ${i32c(OUTBUF)})
    (i32.store ${i32c(OUT1)} ${i32c(OUTBUF + CH_BYTES)})
    (i32.store ${i32c(TMP0)} ${i32c(TMPBUF)})
    (i32.store ${i32c(TMP1)} ${i32c(TMPBUF + CH_BYTES)})
    (memory.fill ${i32c(VT)} (i32.const 0) ${i32c(MAX_VOICES * 32)})
    (global.set $age (i32.const 0))
    (local.set $p ${i32c(VOICES)})
    (loop $l
      (call $${fn.init} (local.get $p) (global.get $sr))
      (local.set $p (i32.add (local.get $p) ${i32c(VSIZE)}))
      (br_if $l (i32.lt_u (local.get $p) ${i32c(VEND)})))
    ${hasFx ? `(call $${fxFn.init} ${i32c(FXDSP)} (global.get $sr))` : ""}
    ${defaults}
    ${applyDefaults})`);

  // ---- process
  const push = ctl.params.map((p) =>
    putAll(p.zones, `(f32.load ${i32c(PARAMS + 4 * p.idx)})`)).join("\n    ");
  const tempo = ctl.host.filter((h) => h.kind === "tempo").map((h) =>
    put(h.t, h.zone, `(f32.load ${i32c(PARAMS + 4 * TEMPO_SLOT)})`)).join("\n    ");
  const display = ctl.bars.map((b) => {
    const dst = i32c(DISPLAY + 4 * b.slot);
    if (b.t === "f") return `(f32.store ${dst} (f32.load ${i32c(FXDSP + b.zone)}))`;
    if (NV === 1) return `(f32.store ${dst} (f32.load ${i32c(VOICES + b.zone)}))`;
    return `(f32.store ${dst} (call $maxZone ${i32c(b.zone)}))`;
  }).join("\n    ");

  if (ctl.bars.some((b) => b.t !== "f") && NV > 1) {
    emit(`(func $maxZone (param $zone i32) (result f32)
      (local $p i32) (local $m f32) (local $x f32)
      (local.set $m (f32.const -3.4e38))
      (local.set $p ${i32c(VOICES)})
      (loop $l
        (local.set $x (f32.load (i32.add (local.get $p) (local.get $zone))))
        (if (f32.gt (local.get $x) (local.get $m)) (then (local.set $m (local.get $x))))
        (local.set $p (i32.add (local.get $p) ${i32c(VSIZE)}))
        (br_if $l (i32.lt_u (local.get $p) ${i32c(VEND)})))
      (local.get $m))`);
  }

  const cpy = (dst, src) => `(memory.copy ${i32c(dst)} ${i32c(src)} (i32.shl (local.get $n) (i32.const 2)))`;
  let body;
  if (!instrument) {
    const monoIn = nin === 2
      ? `(if (i32.eq (global.get $nch) (i32.const 1)) (then ${cpy(INBUF + CH_BYTES, INBUF)}))`
      : "";
    const monoOut = nout === 1 ? cpy(OUTBUF + CH_BYTES, OUTBUF) : "";
    body = `${monoIn}
    (call $${fn.compute} ${i32c(VOICES)} (local.get $n) ${i32c(IN0)} ${i32c(OUT0)})
    ${monoOut}`;
  } else {
    // sum the active voices; free a released voice once it has been silent a while
    const mix = `
      (local.set $i (i32.const 0))
      (loop $m
        (local.set $x (f32.load (i32.add ${i32c(TMPBUF)} (i32.shl (local.get $i) (i32.const 2)))))
        (f32.store (i32.add ${i32c(OUTBUF)} (i32.shl (local.get $i) (i32.const 2)))
          (f32.add (f32.load (i32.add ${i32c(OUTBUF)} (i32.shl (local.get $i) (i32.const 2)))) (local.get $x)))
        (local.set $pk (f32.max (local.get $pk) (f32.abs (local.get $x))))
        ${nout >= 2 ? `
        (local.set $x (f32.load (i32.add ${i32c(TMPBUF + CH_BYTES)} (i32.shl (local.get $i) (i32.const 2)))))
        (f32.store (i32.add ${i32c(OUTBUF + CH_BYTES)} (i32.shl (local.get $i) (i32.const 2)))
          (f32.add (f32.load (i32.add ${i32c(OUTBUF + CH_BYTES)} (i32.shl (local.get $i) (i32.const 2)))) (local.get $x)))
        (local.set $pk (f32.max (local.get $pk) (f32.abs (local.get $x))))` : ""}
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br_if $m (i32.lt_s (local.get $i) (local.get $n))))`;

    // the shared effect runs on the summed bus, in place of the plain mono->stereo copy
    let tailStage;
    if (hasFx) {
      const fxIn = fxJson.inputs, fxOut = fxJson.outputs;
      tailStage = `
    ${nout === 1 && fxIn === 2 ? cpy(OUTBUF + CH_BYTES, OUTBUF) : ""}
    (call $${fxFn.compute} ${i32c(FXDSP)} (local.get $n) ${i32c(OUT0)} ${i32c(TMP0)})
    ${cpy(OUTBUF, TMPBUF)}
    ${fxOut === 2 ? cpy(OUTBUF + CH_BYTES, TMPBUF + CH_BYTES) : cpy(OUTBUF + CH_BYTES, TMPBUF)}`;
    } else {
      tailStage = nout === 1 ? cpy(OUTBUF + CH_BYTES, OUTBUF) : "";
    }

    body = `
    (memory.fill ${i32c(OUTBUF)} (i32.const 0) (i32.shl (local.get $n) (i32.const 2)))
    (memory.fill ${i32c(OUTBUF + CH_BYTES)} (i32.const 0) (i32.shl (local.get $n) (i32.const 2)))
    (local.set $v (i32.const 0))
    (loop $vl
      (local.set $t (i32.add ${i32c(VT)} (i32.shl (local.get $v) (i32.const 5))))
      (if (i32.load offset=4 (local.get $t))
        (then
          (call $${fn.compute} (i32.add ${i32c(VOICES)} (i32.mul (local.get $v) ${i32c(VSIZE)}))
                (local.get $n) ${i32c(IN0)} ${i32c(TMP0)})
          (local.set $pk (f32.const 0))
          ${mix}
          (if (i32.eq (i32.load offset=4 (local.get $t)) (i32.const 2))
            (then
              (i32.store offset=16 (local.get $t) (i32.add (i32.load offset=16 (local.get $t)) (local.get $n)))
              (if (f32.lt (local.get $pk) (f32.const 1e-5))
                (then (i32.store offset=12 (local.get $t) (i32.add (i32.load offset=12 (local.get $t)) (local.get $n))))
                (else (i32.store offset=12 (local.get $t) (i32.const 0))))
              (if (i32.or
                    (i32.ge_s (i32.load offset=12 (local.get $t)) (i32.div_s (global.get $sr) (i32.const 20)))
                    (i32.ge_s (i32.load offset=16 (local.get $t)) (i32.mul (global.get $sr) (i32.const 30))))
                (then (i32.store offset=4 (local.get $t) (i32.const 0))))))))
      (local.set $v (i32.add (local.get $v) (i32.const 1)))
      (br_if $vl (i32.lt_u (local.get $v) ${i32c(NV)})))
    ${tailStage}`;
  }

  emit(`(func $process (export "process") (param $n i32)
    (local $v i32) (local $t i32) (local $i i32) (local $x f32) (local $pk f32)
    ${push}
    ${tempo}
    ${body}
    ${display})`);

  // ---- instrument: voices
  if (instrument) {
    const g = ctl.bind;
    const setNoteCtl = (it, v) => (it ? `(f32.store (i32.add (local.get $d) ${i32c(it.index)}) ${v})` : "");
    const vtAddr = (v) => `(i32.add ${i32c(VT)} (i32.shl ${v} (i32.const 5)))`;
    emit(`(func $noteOn (export "noteOn") (param $id i32) (param $freq f32) (param $vel f32)
      (local $v i32) (local $t i32) (local $d i32) (local $best i32) (local $bs i32) (local $sc i32) (local $st i32)
      (local.set $best (i32.const -1))
      (local.set $v (i32.const 0))
      (loop $a
        (local.set $t ${vtAddr("(local.get $v)")})
        (if (i32.and (i32.ne (i32.load offset=4 (local.get $t)) (i32.const 0))
                     (i32.eq (i32.load (local.get $t)) (local.get $id)))
          (then (local.set $best (local.get $v))))
        (local.set $v (i32.add (local.get $v) (i32.const 1)))
        (br_if $a (i32.lt_u (local.get $v) ${i32c(NV)})))
      (if (i32.lt_s (local.get $best) (i32.const 0))
        (then
          (local.set $bs (i32.const 2147483647))
          (local.set $v (i32.const 0))
          (loop $b
            (local.set $t ${vtAddr("(local.get $v)")})
            (local.set $st (i32.load offset=4 (local.get $t)))
            (local.set $sc
              (select (i32.const -1)
                      (i32.add (i32.load offset=8 (local.get $t))
                               (select (i32.const 1073741824) (i32.const 0) (i32.eq (local.get $st) (i32.const 1))))
                      (i32.eqz (local.get $st))))
            (if (i32.lt_s (local.get $sc) (local.get $bs))
              (then (local.set $bs (local.get $sc)) (local.set $best (local.get $v))))
            (local.set $v (i32.add (local.get $v) (i32.const 1)))
            (br_if $b (i32.lt_u (local.get $v) ${i32c(NV)})))))
      (local.set $t ${vtAddr("(local.get $best)")})
      (local.set $d (i32.add ${i32c(VOICES)} (i32.mul (local.get $best) ${i32c(VSIZE)})))
      ;; a voice whose gate is still high needs a falling edge before it can retrigger
      (if (i32.eq (i32.load offset=4 (local.get $t)) (i32.const 1))
        (then
          ${setNoteCtl(g.gate, f32c(0))}
          (call $${fn.compute} (local.get $d) (i32.const 1) ${i32c(IN0)} ${i32c(TMP0)})))
      (i32.store (local.get $t) (local.get $id))
      (i32.store offset=4 (local.get $t) (i32.const 1))
      (global.set $age (i32.add (global.get $age) (i32.const 1)))
      (i32.store offset=8 (local.get $t) (global.get $age))
      (i32.store offset=12 (local.get $t) (i32.const 0))
      (i32.store offset=16 (local.get $t) (i32.const 0))
      ${setNoteCtl(g.freq, "(local.get $freq)")}
      ${setNoteCtl(g.gain, "(local.get $vel)")}
      ${setNoteCtl(g.gate, f32c(1))})`);

    emit(`(func $noteOff (export "noteOff") (param $id i32)
      (local $v i32) (local $t i32) (local $d i32)
      (local.set $v (i32.const 0))
      (loop $a
        (local.set $t ${vtAddr("(local.get $v)")})
        (if (i32.and (i32.eq (i32.load offset=4 (local.get $t)) (i32.const 1))
                     (i32.eq (i32.load (local.get $t)) (local.get $id)))
          (then
            (local.set $d (i32.add ${i32c(VOICES)} (i32.mul (local.get $v) ${i32c(VSIZE)})))
            ${setNoteCtl(g.gate, f32c(0))}
            (i32.store offset=4 (local.get $t) (i32.const 2))
            (i32.store offset=12 (local.get $t) (i32.const 0))
            (i32.store offset=16 (local.get $t) (i32.const 0))))
        (local.set $v (i32.add (local.get $v) (i32.const 1)))
        (br_if $a (i32.lt_u (local.get $v) ${i32c(NV)}))))`);
  }

  // ---- MIDI controllers
  if (ctl.midi.length) {
    const cases = ctl.midi.map((m) => {
      const span = m.max - m.min;
      const val = m.num === 128
        // pitch bend -1..1 -> min..max linearly (Faust's own [midi:pitchwheel] mapping)
        ? `(f32.add ${f32c(m.min)} (f32.mul (f32.add (f32.mul (local.get $val) (f32.const 0.5)) (f32.const 0.5)) ${f32c(span)}))`
        : `(f32.add ${f32c(m.min)} (f32.mul (local.get $val) ${f32c(span)}))`;
      return `(if (i32.eq (local.get $num) ${i32c(m.num)}) (then ${put(m.t, m.zone, val)}))`;
    }).join("\n    ");
    emit(`(func $controlChange (export "controlChange") (param $num i32) (param $val f32)
      ${cases})`);
  }

  // ---- DAW transport
  const tr = ctl.host.filter((h) => h.kind !== "tempo");
  if (tr.length) {
    const sets = tr.map((h) => h.kind === "playing"
      ? put(h.t, h.zone, `(f32.convert_i32_s (local.get $playing))`)
      : put(h.t, h.zone, `(f32.demote_f64 (local.get $ppq))`)).join("\n    ");
    emit(`(func $transport (export "transport") (param $playing i32) (param $ppq f64) (param $bpm f32)
      ${sets})`);
  }

  return L.join("\n");
}

// --------------------------------------------------------------------------
//  Faust module text -> loose pieces
// --------------------------------------------------------------------------
/** Prefix every `$name` so a second module can live beside the first. */
const renameIds = (text, prefix) => text.replace(/\$[0-9A-Za-z_.$\-]+/g, (m) => "$" + prefix + m.slice(1));

function readModule(wasmBytes) {
  const mod = binaryen.readBinary(wasmBytes);
  mod.setFeatures(binaryen.Features.All);
  const text = mod.emitText();
  mod.dispose();

  const exp = {};
  for (const m of text.matchAll(/\(export "(\w+)" \(func \$([^\s)]+)\)\)/g)) exp[m[1]] = m[2];
  for (const need of ["compute", "init"])
    if (!exp[need]) throw new Error(`internal: the Faust module has no "${need}" export`);

  let body = text;
  // drop Faust's exports and the embedded JSON
  body = body.replace(/^\s*\(export "[^"]*" \((?:func|memory)[^)]*\)\)\s*$/gm, "");
  body = body.replace(/^\s*\(data [^\n]*\)\s*$/gm, "");
  // math imports -> collected, removed (re-defined in-module by faust-math)
  const imports = [];
  body = body.replace(/^\s*\(import "env" "(_\w+)" \(func \$([^\s)]+)[^\n]*\)\)\)?\s*$/gm,
    (line, name, id) => { imports.push({ name, id }); return ""; });
  // the imported memory: the adapter owns the one memory
  let memLine = null;
  body = body.replace(/^\s*\(import "env" "memory" \(memory (\$[^\s)]+)[^\n]*\)\)\s*$/m, (line, name) => {
    memLine = name; return "";
  });
  if (!memLine) throw new Error("internal: the Faust module did not import its memory");
  return { body, exp, imports, memName: memLine };
}

// --------------------------------------------------------------------------
//  Public: compile result -> plugin-ABI wasm
// --------------------------------------------------------------------------
/**
 * @param {Uint8Array} faustWasm  module from `createPolyDSPFactory` (external memory)
 * @param {object}     json       the factory's JSON description
 * @param {"effect"|"instrument"} mode
 * @param {{wasm:Uint8Array, json:object}} [fx]  an instrument's global `effect`
 * @returns {{ wasm: Uint8Array, meta: object }}
 */
export function adaptFaust(faustWasm, json, mode, fx) {
  const instrument = mode === "instrument";
  const nin = json.inputs, nout = json.outputs;
  const fxJson = instrument && fx ? fx.json : null;

  if (nout < 1 || nout > 2) throw new Error(`process has ${nout} outputs; a plugin needs 1 (mono) or 2 (stereo)`);
  if (instrument) {
    if (nin !== 0)
      throw new Error(`this is an INSTRUMENT, so process must have 0 inputs (it has ${nin}). `
        + "Generate the sound; do not read an audio input.");
    if (fxJson) {
      const fi = fxJson.inputs, fo = fxJson.outputs;
      if (!(fi === nout || (nout === 1 && fi === 2)))
        throw new Error(`effect has ${fi} input(s) but process has ${nout} output(s): `
          + `an effect must take as many inputs as process produces (or 2 when process is mono)`);
      if (fo < 1 || fo > 2) throw new Error(`effect has ${fo} outputs; it needs 1 or 2`);
    }
  } else {
    if (nin < 1 || nin > 2)
      throw new Error(`this is an AUDIO EFFECT, so process must take 1 or 2 inputs (it takes ${nin}). `
        + "Start the chain with `_` (mono) or `_,_` (stereo).");
  }

  const programs = [{ json, t: "v" }];
  if (fxJson) programs.push({ json: fxJson, t: "f" });
  const ctl = describeControls(programs, mode);
  if (instrument && !ctl.bind.gate)
    throw new Error('an instrument needs a gate: declare `gate = button("gate");` and drive its envelope with it');

  let nvoices = 8;
  const nv = getMetaTop(json, "nvoices");
  if (nv !== undefined) nvoices = Math.max(1, Math.min(MAX_VOICES, parseInt(nv, 10) || 8));

  const V = readModule(faustWasm);
  const F = fxJson ? readModule(fx.wasm) : null;
  const fn = { compute: V.exp.compute, init: V.exp.init };
  const fxFn = F ? { compute: "fx_" + F.exp.compute, init: "fx_" + F.exp.init } : null;

  // math imports -> in-module functions (the two modules share the helper bodies)
  const wanted = V.imports.map((i) => ({ name: i.name, fn: i.id }));
  if (F) for (const i of F.imports) wanted.push({ name: i.name, fn: "fx_" + i.id });
  const { helpers, defs, missing } = mathFunctions(wanted);
  if (missing.length)
    throw new Error(`the Faust code needs math function(s) this build cannot provide: ${[...new Set(missing)].join(", ")}`);

  // memory: imported -> own, exported, sized for the layout
  const lay = layout(json, fxJson, instrument, nvoices);
  const pages = Math.ceil(lay.END / 65536) + 1;
  let text = V.body;
  const close = text.lastIndexOf(")");
  const memDecl = ` (memory ${V.memName} (export "memory") ${pages} 4096)`;
  let parts = text.slice(0, close) + "\n" + memDecl + "\n";
  if (F) {
    // the effect's module body, without its `(module` wrapper, ids prefixed
    const inner = F.body.slice(F.body.indexOf("\n"), F.body.lastIndexOf(")"));
    parts += renameIds(inner, "fx_") + "\n";
  }
  const adapter = adapterText({ fn, fxFn, json, fxJson, ctl, mode, nvoices });
  text = parts + helpers + "\n" + defs.join("\n") + "\n" + adapter + "\n)";

  const out = binaryen.parseText(text);
  out.setFeatures(binaryen.Features.All);
  if (!out.validate()) {
    throw new Error("internal: the adapted module is not valid WebAssembly");
  }
  binaryen.setOptimizeLevel(2);
  binaryen.setShrinkLevel(1);
  out.optimize();
  const wasm = out.emitBinary();
  out.dispose();

  const meta = {
    mode, inputs: nin, outputs: nout, voices: instrument ? nvoices : 0, size: json.size,
    effect: !!fxJson,
    params: ctl.params.map((p) => ({
      name: p.label, index: p.idx, min: p.min, max: p.max, default: p.init, step: p.step, type: p.type,
      ...(p.unit ? { unit: p.unit } : {}),
    })),
    midi: ctl.midi.map((m) => ({ name: m.label, num: m.num })),
    display: ctl.bars.map((b) => ({ name: b.item.label, slot: b.slot, min: b.item.min, max: b.item.max })),
  };
  return { wasm, meta };
}

function getMetaTop(json, key) {
  for (const m of json.meta || []) if (key in m) return String(m[key]);
  const opts = (json.meta || []).map((m) => m.options).find(Boolean);
  if (opts) {
    const r = new RegExp(`\\[${key}:\\s*(\\d+)\\]`).exec(opts);
    if (r) return r[1];
  }
  return undefined;
}
