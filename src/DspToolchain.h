// DspToolchain.h
// =====================================================================
//  The two DSP compilers behind one call. Every plugin's DSP — AssemblyScript or
//  Faust — ends up as a module with the same WASM ABI (WasmAbi.h), so the build
//  loop only has to know WHICH compiler to hand the source to; this picks it by
//  the plugin's language (DspLanguage.h) and, for Faust, derives the parameter map
//  from the program's own controls.
// =====================================================================

#pragma once

#include <memory>
#include "AssemblyScriptCompiler.h"
#include "FaustCompiler.h"
#include "DspLanguage.h"

class DspToolchain
{
public:
    DspToolchain()
        : assemblyScript (std::make_shared<AssemblyScriptCompiler>()),
          faust          (std::make_shared<FaustCompiler>()) {}

    // Both compilers live in the same bundled runtime.
    bool isAvailable() const { return assemblyScript->isAvailable(); }

    // Synchronous; background thread only. For Faust, `paramsOut` receives the host
    // parameter map [{name,index,min,max,default,...}] read from the program's controls
    // (the model's own `params` list is not trusted: the compiler knows the truth);
    // for AssemblyScript it is left void. `metaOut` is the compiler's full description.
    bool compile (const juce::String& language, bool isInstrument, const juce::String& source,
                  std::vector<uint8_t>& wasmOut, juce::var& paramsOut, juce::String& diagnosticsOut)
    {
        if (! vstai::dsplang::isFaust (language))
            return assemblyScript->compile (source, wasmOut, diagnosticsOut);

        juce::var meta;
        if (! faust->compile (source, isInstrument, wasmOut, meta, diagnosticsOut))
            return false;
        if (auto* mo = meta.getDynamicObject())
            paramsOut = mo->getProperty ("params");
        return true;
    }

    std::shared_ptr<AssemblyScriptCompiler> assemblyScript;
    std::shared_ptr<FaustCompiler>          faust;
};
