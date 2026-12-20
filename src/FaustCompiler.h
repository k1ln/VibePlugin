// FaustCompiler.h
// =====================================================================
//  Compiles a Faust program (.dsp) to a plugin-ABI WASM module.
//
//  The Faust compiler (libfaust, itself WebAssembly) is baked into the SAME bundled
//  runtime that already hosts `asc` (vstai-node + asc-bundle.mjs, see
//  compiler/asc-driver.mjs), so no new binary ships and no toolchain is needed. The
//  plugin execs it directly (no shell):
//
//      vstai-node asc-bundle.mjs <in.dsp> <out.wasm> --faust-effect|--faust-instrument
//
//  What comes back is NOT raw Faust output: compiler/faust-adapter.mjs wraps it in the
//  VibePlugin ABI (WasmAbi.h) — init/process/getInputPtr/…, voice allocation for
//  instruments, in-module math — so a Faust plugin loads, plays and exports exactly
//  like an AssemblyScript one. The parameter map the GUI is wired to is derived from
//  the program's own controls and returned next to the wasm as JSON.
// =====================================================================

#pragma once

#include <juce_core/juce_core.h>
#include <vector>

class FaustCompiler
{
public:
    FaustCompiler() = default;

    // True if the bundled compiler exists (Faust is part of the same bundle).
    bool isAvailable() const;

    // Synchronous; call from a background thread. `metaOut` receives the adapter's
    // description of the module: { mode, inputs, outputs, voices, params:[{name,index,
    // min,max,default,step,type,unit?}], midi:[…], display:[{name,slot,min,max}] }.
    bool compile (const juce::String& faustSource,
                  bool isInstrument,
                  std::vector<uint8_t>& wasmOut,
                  juce::var& metaOut,
                  juce::String& diagnosticsOut);

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (FaustCompiler)
};
