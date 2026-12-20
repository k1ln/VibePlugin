// FaustCompiler.cpp
#include "FaustCompiler.h"
#include "Settings.h"
#include "DevLog.h"

bool FaustCompiler::isAvailable() const
{
    return ! vstai::settings::compilerCommand().isEmpty();
}

bool FaustCompiler::compile (const juce::String& faustSource,
                             bool isInstrument,
                             std::vector<uint8_t>& wasmOut,
                             juce::var& metaOut,
                             juce::String& diagnosticsOut)
{
    auto cmd = vstai::settings::compilerCommand();
    if (cmd.isEmpty())
    {
        diagnosticsOut =
            "The bundled compiler (vstai-asc / vstai-node + asc-bundle.mjs) was not found, and "
            "it also hosts the Faust compiler. Build it with compiler/build.sh, set "
            "$VSTAI_COMPILER, or ship it next to the plugin.";
        return false;
    }

    auto dir = juce::File::getSpecialLocation (juce::File::tempDirectory)
                   .getChildFile ("vstai-faust-" + juce::Uuid().toString());
    dir.createDirectory();
    auto inFile  = dir.getChildFile ("in.dsp");
    auto outFile = dir.getChildFile ("out.wasm");
    auto jsonFile = dir.getChildFile ("out.wasm.json");
    inFile.replaceWithText (faustSource);

    cmd.add (inFile.getFullPathName());
    cmd.add (outFile.getFullPathName());
    cmd.add (isInstrument ? "--faust-instrument" : "--faust-effect");
    VSTAI_LOG ("running Faust compiler: " + cmd.joinIntoString (" "));

    juce::ChildProcess cp;
    bool ok = false;
    if (cp.start (cmd, juce::ChildProcess::wantStdOut | juce::ChildProcess::wantStdErr))
    {
        const juce::String output = cp.readAllProcessOutput();   // blocks until exit
        cp.waitForProcessToFinish (120000);

        if (outFile.existsAsFile() && outFile.getSize() > 0)
        {
            juce::MemoryBlock mb;
            if (outFile.loadFileAsData (mb))
            {
                const auto* p = static_cast<const uint8_t*> (mb.getData());
                wasmOut.assign (p, p + mb.getSize());
                ok = true;
            }
            if (jsonFile.existsAsFile())
                metaOut = juce::JSON::parse (jsonFile.loadFileAsString());
        }
        if (! ok)
        {
            diagnosticsOut = output.isNotEmpty() ? output : juce::String ("the Faust compiler produced no output");
            // A bundle built before Faust support treats the .dsp as AssemblyScript and
            // answers with AS/TS diagnostics. Say what is really wrong.
            if (diagnosticsOut.contains ("AS") && diagnosticsOut.contains ("TS"))
                diagnosticsOut += "\n\n(These look like AssemblyScript errors: the bundled compiler is probably "
                                  "older than Faust support. Rebuild it with compiler/build.sh.)";
        }
    }
    else
    {
        diagnosticsOut = "could not launch the bundled compiler";
    }

    dir.deleteRecursively();
    return ok;
}
