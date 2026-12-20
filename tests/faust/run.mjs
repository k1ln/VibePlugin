// Faust pipeline regression test (no DAW, no C++).
//   node tests/faust/run.mjs [<bundle-cmd...>]
// Pulls the two REFERENCE PROGRAMS out of src/FaustPrompt.h (so the examples the model is
// taught can never rot), compiles them with the real bundled compiler and drives the wasm
// through the plugin ABI: exports, no imports, sound, voices, MIDI, shared effect, display.
import { readFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SR = 48000;
let fails = 0;
const ok = (c, m) => { console.log((c ? "  ok   : " : "  FAIL : ") + m); if (!c) fails++; };

// ---- bundled compiler -------------------------------------------------
const compiler = existsOr(join(root, "compiler/vstai-asc"))
  ? [join(root, "compiler/vstai-asc")]
  : [join(root, "compiler/vstai-node"), join(root, "compiler/asc-bundle.mjs")];
function existsOr(p) { try { readFileSync(p); return true; } catch { return false; } }
if (!existsOr(compiler[compiler.length - 1])) { console.error("compiler bundle missing — run compiler/build.sh"); process.exit(2); }

// ---- reference programs from the prompt ------------------------------------
const hdr = readFileSync(join(root, "src/FaustPrompt.h"), "utf8");
const grab = (a, b) => { const i = hdr.indexOf(a), j = hdr.indexOf(b, i + 1); if (i < 0 || j < 0) throw new Error("marker not found: " + a); return hdr.slice(i + a.length, j).trim() + "\n"; };
const echoSrc = grab("--- EFFECT (stereo echo with a meter) ---", "--- INSTRUMENT");
const sawSrc  = grab("--- INSTRUMENT (detuned saw voice with a shared reverb) ---", "====");

const tmp = mkdtempSync(join(tmpdir(), "vstai-faust-"));
import { writeFileSync } from "node:fs";
function build(name, src, mode) {
  const dsp = join(tmp, name + ".dsp"), wasm = join(tmp, name + ".wasm");
  writeFileSync(dsp, src);
  execFileSync(compiler[0], [...compiler.slice(1), dsp, wasm, mode], { stdio: ["ignore", "inherit", "inherit"] });
  return { wasm: readFileSync(wasm), meta: JSON.parse(readFileSync(wasm + ".json", "utf8")) };
}

async function load(bytes) {
  const mod = await WebAssembly.compile(bytes);
  ok(WebAssembly.Module.imports(mod).length === 0, "module has no imports");
  const x = (await WebAssembly.instantiate(mod, {})).exports;
  for (const n of ["init", "process", "getInputPtr", "getOutputPtr", "getParamsPtr", "getNumParams"])
    ok(typeof x[n] === "function", "exports " + n);
  x.init(SR, 512, 2);
  const mem = () => new Float32Array(x.memory.buffer);
  const P = x.getParamsPtr() >> 2, O = x.getOutputPtr() >> 2, I = x.getInputPtr() >> 2;
  return {
    x, mem, P, O, I,
    run(blocks, input) {
      const out = [[], []]; let nan = false;
      for (let b = 0; b < blocks; b++) {
        if (input) { const m = mem(); for (let c = 0; c < 2; c++) for (let i = 0; i < 512; i++) m[I + c * 8192 + i] = input(b * 512 + i); }
        x.process(512);
        const m = mem();
        for (let c = 0; c < 2; c++) for (let i = 0; i < 512; i++) { const v = m[O + c * 8192 + i]; if (!Number.isFinite(v)) nan = true; out[c].push(v); }
      }
      return { out, nan };
    },
  };
}
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / Math.max(1, a.length));

// ---- 1. effect: echo + meter ----------------------------------------------
console.log("effect (Warm Echo)");
{
  const { wasm, meta } = build("echo", echoSrc, "--faust-effect");
  ok(meta.params.length === 4 && meta.params.map((p) => p.index).join() === "0,1,2,3", "4 params, idx 0..3");
  ok(meta.display.length === 1, "meter exported as a display slot");
  const h = await load(wasm);
  const set = (i, v) => (h.mem()[h.P + i] = v);
  meta.params.forEach((p) => set(p.index, p.default));
  set(3, 1); set(1, 0.6);                      // wet only, feedback up
  h.run(20);                                   // let the si.smoo smoothers settle
  const imp = (n) => (n === 0 ? 1 : 0);
  const r = h.run(100, imp);              // 1.06 s: covers the 2nd echo at 0.7 s
  ok(!r.nan, "no NaN/inf");
  const at = (s) => Math.abs(r.out[0][s]);
  const peak = (lo, hi) => Math.max(...r.out[0].slice(lo, hi).map(Math.abs));
  const t = Math.round(0.35 * SR);
  ok(peak(t - 400, t + 400) > 0.05, "echo arrives at ~350 ms");
  ok(peak(2 * t - 800, 2 * t + 800) > 0.01, "second (feedback) echo present (lowpassed, so quieter)");
  ok(peak(2000, 8000) < 0.01, "silent before the first echo");
}

// ---- 2. instrument: detuned saw + shared reverb ---------------------------------
console.log("instrument (Warm Saw + effect)");
{
  const { wasm, meta } = build("saw", sawSrc, "--faust-instrument");
  ok(meta.voices === 8, "nvoices 8");
  ok(meta.effect === true, "shared effect compiled in");
  ok(meta.params.length === 9, "9 host params (freq/gain/gate/midi controls excluded)");
  ok(meta.midi.some((m) => m.name === "bend") && meta.midi.some((m) => m.name === "mod"), "midi bindings found");
  const h = await load(wasm);
  meta.params.forEach((p) => (h.mem()[h.P + p.index] = p.default));
  ok(typeof h.x.noteOn === "function" && typeof h.x.noteOff === "function", "noteOn/noteOff exported");
  ok(rms(h.run(8).out[0].slice(1000)) < 1e-6, "silent with no notes");
  for (const n of [60, 64, 67]) h.x.noteOn(0, n, 0.8);
  const on = h.run(40);
  ok(!on.nan && rms(on.out[0].slice(4000)) > 0.01, "chord sounds (rms " + rms(on.out[0].slice(4000)).toFixed(3) + ")");
  ok(rms(on.out[0]) > 0 && Math.abs(rms(on.out[0]) - rms(on.out[1])) > 0, "reverb decorrelates L/R");
  for (const n of [60, 64, 67]) h.x.noteOff(0, n);
  const off = h.run(120);
  const tail = (a, lo, hi) => rms(a.slice(lo, hi));
  ok(tail(off.out[0], 0, 8000) > tail(off.out[0], 40000, 48000), "release/reverb tail decays");
  ok(tail(off.out[0], 55000, 61440) < 0.5 * tail(off.out[0], 0, 8000), "reverb tail keeps falling");
  // dry voices must be FREED after release: with the reverb off nothing may ring on
  h.mem()[h.P + 8] = 0;                        // Space
  for (const n of [60, 64, 67]) h.x.noteOn(0, n, 0.8);
  h.run(10);
  for (const n of [60, 64, 67]) h.x.noteOff(0, n);
  const dry = h.run(80);                       // release is 0.4 s; 80 blocks = 0.85 s
  ok(tail(dry.out[0], 36000, 40960) < 1e-4, "dry voices fall silent after release");
  h.mem()[h.P + 8] = 0.25;
  // voice stealing
  for (let n = 40; n < 52; n++) h.x.noteOn(0, n, 0.7);
  const steal = h.run(30);
  ok(!steal.nan, "12 notes on 8 voices: no NaN");
  h.x.noteOff && [...Array(12)].forEach((_, i) => h.x.noteOff(0, 40 + i));
}

// ---- 3. prompt wiring ----------------------------------------------------------
console.log("prompt");
{
  const prompt = readFileSync(join(root, "src/Prompt.h"), "utf8");
  // systemPromptFor(faust) = kFaustDspSpec + the tail of kSystemPrompt cut at this marker.
  ok(prompt.includes("- One HTML doc. Inline all CSS/JS."), "Prompt.h still has the GUI-tail marker systemPromptFor cuts at");
  ok(hdr.includes("THE GUI  (single self-contained HTML document)"), "FaustPrompt.h ends with the GUI header");
  const lit = (name) => { const m = hdr.match(new RegExp(name + ' = R"(\\w+)\\(([\\s\\S]*?)\\)\\1"')); return m ? m[2].length : -1; };
  for (const n of ["kFaustDspSpec", "kFaustRules"]) ok(lit(n) > 0 && lit(n) < 16000, `${n} fits MSVC's 16 KB raw-string limit (${lit(n)} chars)`);
}

console.log(fails ? `\n${fails} FAILED` : "\nall Faust checks passed");
process.exit(fails ? 1 : 0);
