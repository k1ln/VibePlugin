// DspLanguage.h
// =====================================================================
//  The language a plugin's DSP is written in. Every plugin is compiled to the
//  SAME WASM ABI (WasmAbi.h), so the host, the web player and the exports don't
//  care — only the prompt the model gets and the compiler it is fed to differ.
//
//    "assemblyscript"  the original path (Prompt.h, asc)
//    "faust"           Faust (FaustPrompt.h, libfaust inside the bundled compiler)
//
//  A plugin keeps the language it was created in (VstaiDocument::language, stored
//  in the .vstai); Settings → DSP language only chooses it for NEW plugins. The
//  document field that holds the DSP source is still called `assembly` in both
//  cases, so saved files, the edit-patch format and the gallery stay compatible.
// =====================================================================

#pragma once

#include <juce_core/juce_core.h>

namespace vstai::dsplang
{
    inline const char* kAssemblyScript = "assemblyscript";
    inline const char* kFaust          = "faust";

    // Anything unknown (an old .vstai has no field at all) is AssemblyScript.
    inline juce::String normalise (const juce::String& s)
    {
        return s.trim().equalsIgnoreCase (kFaust) ? juce::String (kFaust) : juce::String (kAssemblyScript);
    }
    inline bool isFaust (const juce::String& s)   { return normalise (s) == kFaust; }

    inline juce::String displayName (const juce::String& s)
    {
        return isFaust (s) ? juce::String ("Faust") : juce::String ("AssemblyScript");
    }
}
