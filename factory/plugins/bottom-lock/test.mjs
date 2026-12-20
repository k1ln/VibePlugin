// Bottom Lock — behaviour tests for the compiled module.
//   node factory/plugins/bottom-lock/test.mjs <bottom-lock.wasm>
// Exit code 0 = every check passed.
import { readFileSync } from "node:fs";

const wasmPath = process.argv[2];
if (!wasmPath) { console.error("usage: test.mjs <module.wasm>"); process.exit(2); }
const bytes = readFileSync(wasmPath);
const STRIDE = 8192;
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  — " + detail : ""));
  if (!ok) failed++;
};

function load(sr = 48000, ch = 2) {
  const mod = new WebAssembly.Module(bytes);
  const ex = new WebAssembly.Instance(mod, { env: { abort() { throw new Error("abort"); }, seed: () => 0 } }).exports;
  ex.init(sr, STRIDE, ch);
  const f32 = () => new Float32Array(ex.memory.buffer);
  const inP = ex.getInputPtr() >>> 2, outP = ex.getOutputPtr() >>> 2, parP = ex.getParamsPtr() >>> 2;
  const scP = typeof ex.getSidechainPtr === "function" ? ex.getSidechainPtr() >>> 2 : -1;
  const dispP = typeof ex.getDisplayPtr === "function" ? ex.getDisplayPtr() >>> 2 : -1;
  return {
    ex, sr, ch,
    set(i, v) { f32()[parP + i] = v; },
    get(i) { return f32()[parP + i]; },
    // run `seconds` of audio, signal(t, channel) -> sample; returns {inp, out} (left channel) + per-block param trace
    display(i) { return dispP < 0 ? 0 : f32()[dispP + i]; },
    // signal(t, ch) -> main sample; sidechain(t, ch) -> sidechain sample (omitted = nothing routed = silence)
    run(seconds, signal, trace, sidechain) {
      const N = Math.round(seconds * sr), B = 256;
      const inp = new Float32Array(N), out = new Float32Array(N), tr = [];
      for (let s = 0; s < N; s += B) {
        const n = Math.min(B, N - s), m = f32();
        for (let f = 0; f < n; f++) {
          m[inP + f] = signal((s + f) / sr, 0);
          if (ch > 1) m[inP + STRIDE + f] = signal((s + f) / sr, 1);
          if (scP >= 0) {
            m[scP + f] = sidechain ? sidechain((s + f) / sr, 0) : 0;
            m[scP + STRIDE + f] = sidechain ? sidechain((s + f) / sr, 1) : 0;
          }
        }
        for (let f = 0; f < n; f++) inp[s + f] = m[inP + f];
        ex.process(n);
        const m2 = f32();
        for (let f = 0; f < n; f++) out[s + f] = m2[outP + f];
        if (trace) tr.push(trace(this, s / sr));
      }
      return { inp, out, tr };
    },
  };
}

const sine = (hz, amp) => (t) => amp * Math.sin(2 * Math.PI * hz * t);
// magnitude of one frequency over [t0,t1) seconds (single-bin DFT)
function tone(x, sr, hz, t0, t1) {
  let re = 0, im = 0; const a = Math.round(t0 * sr), b = Math.round(t1 * sr);
  for (let i = a; i < b; i++) { const p = 2 * Math.PI * hz * i / sr; re += x[i] * Math.cos(p); im += x[i] * Math.sin(p); }
  return 2 * Math.hypot(re, im) / (b - a);
}
// Hann-windowed single-bin DFT: tones 9 Hz apart do not leak into each other's bin.
function toneH(x, sr, hz, t0, t1) {
  let re = 0, im = 0, wsum = 0; const a = Math.round(t0 * sr), b = Math.round(t1 * sr);
  for (let i = a; i < b; i++) {
    const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i - a) / (b - a - 1)); const p = 2 * Math.PI * hz * i / sr;
    re += w * x[i] * Math.cos(p); im += w * x[i] * Math.sin(p); wsum += w;
  }
  return 2 * Math.hypot(re, im) / wsum;
}
const db = (x) => 20 * Math.log10(Math.max(x, 1e-12));
const finite = (x) => x.every(Number.isFinite);

// ---- 1. bit-exact passthrough when nothing triggers ---------------------------
for (const sr of [44100, 48000]) {
  const p = load(sr);
  let seed = 12345;
  const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 4294967296 - 0.5) * 0.001; };
  const r = p.run(1.5, () => noise());
  let same = true; for (let i = 0; i < r.out.length; i++) if (r.out[i] !== r.inp[i]) { same = false; break; }
  check(`passthrough is bit-exact, nothing triggering (sr ${sr})`, same);
}

// Anchor and Rest Yield OFF must stay bit-exact even with loud low content and stems idle:
{
  const p = load();
  for (const i of [5, 11, 17, 23]) p.set(i, 0);                       // sensitivity 0 -> threshold -6 dB
  const r = p.run(1.5, sine(40, 0.05));
  let same = true; for (let i = 0; i < r.out.length; i++) if (r.out[i] !== r.inp[i]) { same = false; break; }
  check("passthrough is bit-exact with Anchor/Rest off and stems below threshold", same);
}

// ---- 2. Anchor: boost a quiet bottom, cut a loud one --------------------------
function anchorRun(amp, hz, extra = {}) {
  const p = load();
  for (const i of [5, 11, 17, 23]) p.set(i, 0);                       // stems stay quiet
  p.set(25, 1); p.set(26, -20); p.set(27, 3); p.set(28, 300); p.set(30, -60); p.set(31, 8);
  for (const [k, v] of Object.entries(extra)) p.set(+k, v);
  const r = p.run(3, sine(hz, amp), (pp) => pp.get(58));
  return { p, r };
}
{
  const { r } = anchorRun(0.05, 25);                                  // level ~ -29 dB, target -20 -> wants +9, clamped +3
  const g = db(tone(r.out, 48000, 25, 2, 3) / tone(r.inp, 48000, 25, 2, 3));
  check("Anchor boosts a quiet bottom by ~ the range (25 Hz, +3 dB set)", g > 2.2 && g < 3.2, g.toFixed(2) + " dB");
  const early = db(tone(r.out, 48000, 25, 0.05, 0.15) / tone(r.inp, 48000, 25, 0.05, 0.15));
  check("the rider is slow: gain after 0.15 s is well short of final", early < g * 0.6, early.toFixed(2) + " dB");
  check("output stays finite", finite(r.out));
  const mono = r.tr.every((v, i, a) => i === 0 || v >= a[i - 1] - 1e-4);
  check("gain readout (param 58) climbs monotonically to +3 dB", mono && Math.abs(r.tr.at(-1) - 3) < 0.05, "ends " + r.tr.at(-1).toFixed(2));
}
{
  const { r } = anchorRun(0.5, 25);                                   // loud -> cut by the range
  const g = db(tone(r.out, 48000, 25, 2, 3) / tone(r.inp, 48000, 25, 2, 3));
  // out = x + (g-1)*lowpass(x): at 25 Hz the Butterworth low-pass has ~35 deg of phase, so a -3 dB ride
  // lands at -2.1 dB there (and +3 dB lands at +2.6 dB). Both follow from the topology; it is exactly
  // transparent at 0 dB and reaches the full set gain further below the band edge.
  check("Anchor cuts a loud bottom (-3 dB set, -2.1 dB expected at 25 Hz)", g < -1.9 && g > -2.35, g.toFixed(2) + " dB");
}
{
  // already at target -> no ride
  const p = load();
  for (const i of [5, 11, 17, 23]) p.set(i, 0);
  p.set(25, 1); p.set(26, -23.1); p.set(27, 3); p.set(28, 300); p.set(31, 8);
  const r = p.run(2, sine(25, 0.1));
  check("on target -> gain stays ~0 dB", Math.abs(p.get(58)) < 0.3, p.get(58).toFixed(2) + " dB");
}
{
  // silence freeze: loud first (rider goes to -3 dB), then near silence. The level detector needs ~1 s to
  // decay below the freeze level, so use a slow rider (2 s) and compare against a plugin with no freeze.
  const sig = (t) => (t < 3 ? 0.5 : 0.0004) * Math.sin(2 * Math.PI * 25 * t);
  const run = (freeze) => {
    const p = load();
    for (const i of [5, 11, 17, 23]) p.set(i, 0);
    p.set(25, 1); p.set(26, -20); p.set(27, 3); p.set(28, 2000); p.set(30, freeze); p.set(31, 8);
    return p.run(12, sig, (pp, t) => [t, pp.get(58)]).tr.map((x) => x[1]);
  };
  const held = run(-60), free = run(-90);
  const at = (arr, sec) => arr[Math.round(sec * 48000 / 256)];
  check("silence freeze: gain holds still once the input is silent", Math.abs(at(held, 11.9) - at(held, 8)) < 0.02,
    `${at(held, 8).toFixed(2)} -> ${at(held, 11.9).toFixed(2)} dB`);
  check("…whereas without a freeze the rider has glided up to the range limit into the noise floor", at(free, 11.9) > 2.5 && at(free, 11.9) - at(held, 11.9) > 3,
    `unfrozen ${at(free, 11.9).toFixed(2)} dB vs frozen ${at(held, 11.9).toFixed(2)} dB`);
}
{
  // anchor switched off relaxes back to unity and then is bit-exact again
  const p = load();
  for (const i of [5, 11, 17, 23]) p.set(i, 0);
  p.set(25, 1); p.set(26, -20); p.set(27, 3); p.set(28, 300); p.set(31, 8);
  p.run(2, sine(25, 0.05));
  p.set(25, 0);
  const r = p.run(3, sine(25, 0.05));
  let same = true; for (let i = r.out.length - 2000; i < r.out.length; i++) if (r.out[i] !== r.inp[i]) { same = false; break; }
  check("Anchor off -> returns to bit-exact passthrough", same);
}

// ---- 3. Auto-learn ----------------------------------------------------------------
{
  const p = load();
  for (const i of [5, 11, 17, 23]) p.set(i, 0);
  p.set(26, -40); p.set(31, 8); p.set(29, 1);
  p.run(0.5, sine(25, 0.1));
  const mid = p.get(29);
  p.run(2, sine(25, 0.1));
  const lvl = p.get(26);
  check("learn runs for ~1.5 s then clears its trigger", mid === 1 && p.get(29) === 0, `mid ${mid}, end ${p.get(29)}`);
  check("learn writes the measured level into Target (expect ~ -23.3 dB)", Math.abs(lvl - -23.3) < 0.8, lvl.toFixed(2) + " dB");
}
{
  // learn in silence must NOT overwrite the target
  const p = load();
  p.set(26, -33); p.set(31, 8); p.set(29, 1);
  p.run(2.5, () => 0);
  check("learn on silence keeps the old target", p.get(26) === -33 && p.get(29) === 0, p.get(26) + "");
}

// ---- 4. Rest Yield --------------------------------------------------------------------
function restSetup(p, { coverUpper = false } = {}) {
  for (const i of [5, 11, 17, 23]) p.set(i, 1);                       // very sensitive stems (threshold -60 dB)
  const bands = (lo, hi) => { const a = [0, 0, 0, 0]; for (let b = lo; b <= hi; b++) a[b >> 2] |= 63 << (6 * (b & 3)); return a; };
  const kick = bands(3, coverUpper ? 15 : 10);
  for (let q = 0; q < 4; q++) p.set(32 + q, kick[q]);
  for (let k = 36; k <= 47; k++) p.set(k, 0);                         // other inputs unrouted
  // rest depth 24 dB on bands 13 and 14
  const d = [0, 0, 0, 0]; d[3] = (63 << 6) | (63 << 12);
  for (let q = 0; q < 4; q++) p.set(48 + q, d[q]);
  p.set(52, 1); p.set(53, 1); p.set(54, 1); p.set(55, 250);
  p.set(56, 0);                                                       // single-input mode: every row listens to the master
}
const mix = (t) => 0.3 * Math.sin(2 * Math.PI * 40 * t) + 0.1 * Math.sin(2 * Math.PI * 140 * t);
{
  const off = load(); restSetup(off); off.set(52, 0);
  const a = off.run(2, mix);
  const on = load(); restSetup(on);
  const b = on.run(2, mix);
  const hiOff = tone(a.out, 48000, 140, 1, 2), hiOn = tone(b.out, 48000, 140, 1, 2);
  const loOff = tone(a.out, 48000, 40, 1, 2), loOn = tone(b.out, 48000, 40, 1, 2);
  check("Rest Yield off leaves the master untouched", a.out.every((v, i) => v === a.inp[i]));
  check("Rest Yield ducks the unclaimed 140 Hz content while the stem is active", db(hiOn / hiOff) < -6, db(hiOn / hiOff).toFixed(1) + " dB");
  check("…and leaves the stem's own 40 Hz alone", Math.abs(db(loOn / loOff)) < 0.3, db(loOn / loOff).toFixed(2) + " dB");
  check("output finite", finite(b.out));
}
{
  // bands a stem is working in are protected territory
  const on = load(); restSetup(on, { coverUpper: true });
  const off = load(); restSetup(off, { coverUpper: true }); off.set(52, 0);
  const a = off.run(2, mix), b = on.run(2, mix);
  const d = db(tone(b.out, 48000, 140, 1, 2) / tone(a.out, 48000, 140, 1, 2));
  check("Rest Yield spares bands a triggering stem is covering", Math.abs(d) < 1.0, d.toFixed(2) + " dB");
}
{
  // follows the Anchor too: no stem trigger (quiet input), Anchor boosting
  const p = load();
  for (const i of [5, 11, 17, 23]) p.set(i, 0);
  const d = [0, 0, 0, 0]; d[3] = (63 << 6) | (63 << 12);
  for (let q = 0; q < 4; q++) p.set(48 + q, d[q]);
  p.set(52, 1); p.set(53, 0); p.set(54, 1); p.set(25, 1); p.set(26, -20); p.set(27, 3); p.set(28, 200); p.set(31, 8);
  const sig = (t) => 0.05 * Math.sin(2 * Math.PI * 25 * t) + 0.02 * Math.sin(2 * Math.PI * 140 * t);
  const off = load(); for (const i of [5, 11, 17, 23]) off.set(i, 0);
  off.set(25, 1); off.set(26, -20); off.set(27, 3); off.set(28, 200); off.set(31, 8);
  const a = off.run(3, sig), b = p.run(3, sig);
  const d2 = db(tone(b.out, 48000, 140, 2, 3) / tone(a.out, 48000, 140, 2, 3));
  check("Rest Yield also yields to an Anchor boost", d2 < -6, d2.toFixed(1) + " dB");
}

// ---- 5. robustness ------------------------------------------------------------------------
{
  const p = load(48000, 1);
  p.set(25, 1); p.set(52, 1); p.set(48, 0xFFFFFF); p.set(49, 0xFFFFFF); p.set(50, 0xFFFFFF); p.set(51, 0xFFFFFF);
  const r = p.run(2, mix);
  check("mono host: finite, no trap", finite(r.out));
}
{
  const p = load(44100);
  p.set(25, 1); p.set(52, 1); p.set(26, -40); p.set(29, 1);
  for (let q = 0; q < 4; q++) p.set(48 + q, 0xFFFFFF);
  let seed = 7;
  const loud = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 4294967296 - 0.5) * 1.6; };
  const r = p.run(3, () => loud());
  check("full-scale noise with everything on: finite", finite(r.out));
  const pk = r.out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  check("…and bounded (no runaway)", pk < 8, "peak " + pk.toFixed(2));
}


// ---- 6. Sidechain ------------------------------------------------------------------------
// The stem (kick) is in the master AND on the sidechain. Bass is steady in the master only.
const bass = (t) => 0.2 * Math.sin(2 * Math.PI * 49 * t);
const kickBurst = (t) => (t % 1 < 0.5 ? 0.4 : 0) * Math.sin(2 * Math.PI * 58 * t);   // on 0.5 s, off 0.5 s
const master = (t) => bass(t) + kickBurst(t);
const lvl = (x, hz, a, b2) => toneH(x, 48000, hz, a, b2);
{
  // 6.1 nothing routed to the sidechain -> the plugin leaves the master alone, bit for bit
  const p = load();
  const r = p.run(3, master);
  let same = true; for (let i = 0; i < r.out.length; i++) if (r.out[i] !== r.inp[i]) { same = false; break; }
  check("no sidechain routed: bit-exact passthrough even with a loud kick in the master", same);
}
{
  // 6.2 bass under kick: the sidechain kick ducks the bass, not the kick
  const withSc = load(); withSc.set(2, 12);                            // kick depth 12 dB
  const a = withSc.run(4, master, null, kickBurst);
  const noSc = load(); noSc.set(2, 12);
  const b = noSc.run(4, master);                                       // same audio, sidechain not routed
  // look at the kick-ON half of a late second (steady state): 2.0-2.5 s, and the kick-OFF half 2.5-3.0 s
  const bassOn  = db(lvl(a.out, 49, 2.1, 2.45) / lvl(b.out, 49, 2.1, 2.45));
  // the Kick input releases over 120 ms, so measure once that has run out (2.8 s onwards)
  const bassOff = db(lvl(a.out, 49, 2.8, 2.98) / lvl(b.out, 49, 2.8, 2.98));
  const kickKept = db(lvl(a.out, 58, 2.1, 2.45) / lvl(b.out, 58, 2.1, 2.45));
  check("bass is ducked while the sidechain kick plays", bassOn < -3, bassOn.toFixed(1) + " dB");
  check("…and comes back between kicks (after the 120 ms release)", Math.abs(bassOff) < 0.7, bassOff.toFixed(2) + " dB");
  check("the kick itself is not ducked by its own trigger", Math.abs(kickKept) < 0.3, kickKept.toFixed(2) + " dB");
  check("output finite", finite(a.out));
}
{
  // 6.3 kick under bass (Morph -1): the bass (master minus sidechain) ducks the kick stem
  const on = load(); on.set(0, -1); on.set(8, 12); on.set(14, 12);     // Bass and Sub depth 12 dB
  const a = on.run(4, master, null, kickBurst);
  const off = load(); off.set(0, -1); off.set(8, 12); off.set(14, 12);
  const b = off.run(4, master);
  const kickDucked = db(lvl(a.out, 58, 2.1, 2.45) / lvl(b.out, 58, 2.1, 2.45));
  const bassKept = db(lvl(a.out, 49, 2.1, 2.45) / lvl(b.out, 49, 2.1, 2.45));
  check("Morph -1: the kick stem is ducked under the bass", kickDucked < -3, kickDucked.toFixed(1) + " dB");
  check("…without ducking the bass (the stem-difference point)", Math.abs(bassKept) < 0.5, bassKept.toFixed(2) + " dB");
}
{
  // 6.4 a kick-only master with the kick on the sidechain: the residual is silence, so nothing to duck
  const p = load();
  const k = (t) => kickBurst(t);
  const r = p.run(3, k, null, k);
  let same = true; for (let i = 0; i < r.out.length; i++) if (r.out[i] !== r.inp[i]) { same = false; break; }
  check("the stem cannot duck itself: a master that is only the stem passes bit-exact", same);
}
{
  // 6.5 legacy single-input mode (every row on the master): bounded, no stacking runaway
  for (const amp of [0.02, 0.1, 0.4]) {
    const p = load(); p.set(56, 0);
    const r = p.run(2, sine(40, amp));
    const g = db(lvl(r.out, 40, 1, 2) / amp);
    check(`single-input mode, 40 Hz at ${amp}: change stays within one duck (-6.5..+0.3 dB)`, g > -6.5 && g < 0.3, g.toFixed(2) + " dB");
  }
}
{
  // 6.6 GUI feed: sidechain peak and per-input activity
  const p = load();
  let pk = -200;
  p.run(1, master, (pp) => { pk = Math.max(pk, pp.display(0)); return 0; }, (t) => 0.1 * Math.sin(2 * Math.PI * 58 * t));
  check("display[0] reports the sidechain peak in dB (-20 expected)", Math.abs(pk - -20) < 0.5, pk.toFixed(1) + " dB");
  const q = load(); q.run(1, master);
  check("display[0] reads silence when nothing is routed", q.display(0) < -100, q.display(0).toFixed(1) + " dB");
  const r2 = load(); r2.run(0.4, master, null, kickBurst);
  check("display[1] lights while the Kick input is working", r2.display(1) > 0.5, r2.display(1).toFixed(2));
}
{
  // 6.7 mono host with a sidechain
  const p = load(48000, 1);
  const r = p.run(2, master, null, kickBurst);
  check("mono host + sidechain: finite", finite(r.out));
}

console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
