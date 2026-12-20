// faust-driver.mjs
// =====================================================================
//  The Faust half of the bundled compiler. asc-driver.mjs hands over to this
//  when the plugin runs it as
//
//      vstai-node asc-bundle.mjs <in.dsp> <out.wasm> --faust-effect
//      vstai-node asc-bundle.mjs <in.dsp> <out.wasm> --faust-instrument
//
//  libfaust (the Faust compiler, itself WebAssembly + ~3 MB of stdlib) runs
//  inside the same bundled Node that already hosts `asc`, so a shipped plugin
//  still needs no toolchain. The Faust output is wrapped in the plugin ABI by
//  faust-adapter.mjs and written to <out.wasm>; the parameter / display map the
//  GUI needs is written next to it as <out.wasm>.json.
//
//  Protocol is the same as the AssemblyScript path: diagnostics on stderr and a
//  non-zero exit code on failure.
// =====================================================================

import { readFileSync, writeFileSync } from "node:fs";
import FaustModule from "@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs";
import libfaustWasm from "@grame/faustwasm/libfaust-wasm/libfaust-wasm.wasm";
import libfaustData from "@grame/faustwasm/libfaust-wasm/libfaust-wasm.data";
import { LibFaust, FaustCompiler } from "@grame/faustwasm/dist/esm/index.js";
import { adaptFaust } from "./faust-adapter.mjs";

// libfaust reports a Faust error through a C++ exception, which Emscripten also prints
// as "Aborted(...)" on the console (its print hooks can't be overridden in this build).
// That noise would end up in the diagnostics we feed back to the model, so the console
// is muted while libfaust runs; real messages are collected from its error channel.
async function quietly(fn) {
  const log = console.log, err = console.error, warn = console.warn;
  console.log = console.error = console.warn = () => {};
  try { return await fn(); }
  finally { console.log = log; console.error = err; console.warn = warn; }
}

// esbuild's `binary` loader yields a Uint8Array; Emscripten's package loader wants an ArrayBuffer.
const toArrayBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

async function loadCompiler() {
  // The same thing faustwasm's instantiateFaustModule does, without its worklet handling.
  const module = await FaustModule({
    wasmBinary: toArrayBuffer(libfaustWasm),
    getPreloadedPackage: () => toArrayBuffer(libfaustData),
  });
  return new FaustCompiler(new LibFaust(module));
}

// Faust's error text can include a dump of the whole expression it was evaluating (it
// has run to hundreds of KB). The diagnostics go straight back to the model, so keep
// the first lines of each message and clip every line: that is where the cause is.
function tidyDiagnostics(msg) {
  const lines = String(msg).replace(/\r/g, "").trim().split("\n");
  const out = [];
  for (const l of lines) {
    out.push(l.length > 220 ? l.slice(0, 220) + " ..." : l);
    if (out.length >= 24) { out.push("... (rest of the compiler output omitted)"); break; }
  }
  return out.join("\n");
}

export async function runFaust(inPath, outPath, mode) {
  let source;
  try {
    source = readFileSync(inPath, "utf8");
  } catch (e) {
    console.error("cannot read " + inPath + ": " + e.message);
    return 1;
  }
  if (!source.trim()) {
    console.error("the Faust source is empty");
    return 1;
  }
  // Models sometimes forget the library import. Prepend it on the SAME line so the
  // line numbers in Faust's error messages still match the source the model wrote.
  if (!/stdfaust\.lib/.test(source)) source = 'import("stdfaust.lib"); ' + source;

  let compiler;
  try {
    compiler = await quietly(loadCompiler);
  } catch (e) {
    console.error("could not start the Faust compiler: " + (e && e.message ? e.message : e));
    return 1;
  }

  let factory;
  try {
    // Polyphonic flavour = external memory: every function takes the address of a DSP
    // instance, which is what lets the adapter keep several voices in one module.
    factory = await quietly(() => compiler.createPolyDSPFactory("vstai", source, "-ftz 2 -single"));
  } catch (e) {
    console.error(tidyDiagnostics(String(e && e.message ? e.message : e)) || "Faust compile failed");
    return 1;
  }
  if (!factory) {
    console.error(tidyDiagnostics(compiler.getErrorMessage()) || "Faust compile failed");
    return 1;
  }

  // An instrument may define `effect = ...;` (Faust's own polyphony convention): one shared
  // instance that processes the summed voices. It is compiled as its own program, the same
  // way Faust's polyphonic wrapper does, and the adapter merges it into the module.
  let fx = null;
  if (mode === "instrument") {
    const wrapped = "dsp_code = environment {\n" + source + "\n};\nprocess = dsp_code.effect;";
    try {
      const ef = await quietly(() => compiler.createPolyDSPFactory("vstai_fx", wrapped, "-ftz 2 -single"));
      if (ef) fx = { wasm: ef.code, json: JSON.parse(ef.json) };
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      if (!/undefined symbol\s*:\s*effect/.test(msg)) {
        // a real error in the effect; the wrapper added one line above the user's code
        const shifted = msg.replace(/vstai_fx:(\d+)/g, (m, n) => "effect (line " + Math.max(1, Number(n) - 1) + ")");
        console.error(tidyDiagnostics(shifted));
        return 1;
      }
    }
  }

  let result;
  try {
    result = adaptFaust(factory.code, JSON.parse(factory.json), mode === "instrument" ? "instrument" : "effect", fx);
  } catch (e) {
    console.error(String(e && e.message ? e.message : e));
    return 1;
  }

  try {
    writeFileSync(outPath, Buffer.from(result.wasm));
    writeFileSync(outPath + ".json", JSON.stringify(result.meta));
  } catch (e) {
    console.error("cannot write " + outPath + ": " + e.message);
    return 1;
  }
  return 0;
}
