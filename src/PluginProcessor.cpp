// PluginProcessor.cpp
#include "PluginProcessor.h"
#include "SilenceProbe.h"
#include "PluginEditor.h"
#include "WebEditor.h"
#include "LockedEditor.h"
#include "PluginExport.h"
#include "WebClapExport.h"
#include "LlmClient.h"
#include "AssemblyScriptCompiler.h"
#include "DspToolchain.h"
#include "Prompt.h"
#include "UiLibs.h"
#include "DevLog.h"
#include "Settings.h"
#include "AppSettings.h"
#include <thread>
#include "Utf8.h"

namespace
{
    // Minimal starter GUI shown before anything is generated. (Mirrors
    // web/index.html; kept inline so the plugin needs no bundled resources.)
    const char* kDefaultHtml = R"HTML(<!DOCTYPE html><html><head><meta charset="utf-8"/>
<style>:root{color-scheme:dark}body{margin:0;height:100vh;display:flex;flex-direction:column;
align-items:center;justify-content:center;gap:18px;font-family:system-ui,sans-serif;
background:radial-gradient(120% 120% at 50% 0%,#1b2230,#0c0f16 70%);color:#e7ecf4}
h1{margin:0;font-size:18px;letter-spacing:.14em;color:#9fb4d8}
.hint{font-size:12px;color:#6c7a93;max-width:320px;text-align:center;line-height:1.5}
input[type=range]{-webkit-appearance:none;width:150px;height:5px;border-radius:3px;background:#2a3344}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:18px;height:18px;border-radius:50%;
background:#5b8cff;cursor:pointer;box-shadow:0 0 10px rgba(91,140,255,.6)}
.knob{display:flex;flex-direction:column;align-items:center;gap:8px}
label{font-size:11px;letter-spacing:.1em;color:#8ea2c6;text-transform:uppercase}
.rack{display:flex;gap:40px}.val{font-size:12px;color:#c4d2ea;font-variant-numeric:tabular-nums}</style>
</head><body><h1>VibePlugin</h1>
<div class="rack">
<div class="knob"><label>Gain</label><input id="g" type="range" min="0" max="2" step="0.01" value="1"/><span class="val" id="gv">1.00</span></div>
<div class="knob"><label>Tone</label><input id="c" type="range" min="0" max="1" step="0.001" value="1"/><span class="val" id="cv">1.00</span></div>
</div>
<div class="hint">Starter plugin. Type a prompt above and press Generate.</div>
<script>
function withBridge(fn){if(window.vstai&&window.vstai.setParam)return fn();
if(window.vstai&&window.vstai.onReady)return window.vstai.onReady(fn);setTimeout(()=>withBridge(fn),50);}
function bind(id,idx,out){var e=document.getElementById(id),o=document.getElementById(out);
function p(){var v=parseFloat(e.value);o.textContent=v.toFixed(2);if(window.vstai)window.vstai.setParam(idx,v);}
e.addEventListener('input',p);p();}
withBridge(function(){bind('g',0,'gv');bind('c',1,'cv');});
</script></body></html>)HTML";
}

// Trailing return type so BusesProperties resolves in the class's scope (it is
// a protected member of AudioProcessor, not nameable from namespace scope).
auto VstaiAudioProcessor::makeBuses() -> BusesProperties
{
    // Synth: output only. Effect: input + output.
    if (kIsSynth)
        return BusesProperties()
            .withOutput ("Output", juce::AudioChannelSet::stereo(), true);

    // Effect: main in/out plus ONE optional stereo sidechain input (disabled until the DAW
    // routes something to it). Modules that export getSidechainPtr() receive it; see WasmAbi.h.
    return BusesProperties()
        .withInput  ("Input",     juce::AudioChannelSet::stereo(), true)
        .withInput  ("Sidechain", juce::AudioChannelSet::stereo(), false)
        .withOutput ("Output",    juce::AudioChannelSet::stereo(), true);
}

const char* vstaiIdentityVendor();   // defined at the end of this file

VstaiAudioProcessor::VstaiAudioProcessor()
    : AudioProcessor (makeBuses())
{
    vstai::dev::initLog (getName());
    setupHostParameters();   // fixed pool of host-automatable params (stable VST3 interface)
    // The sound browser: factory + the user's own sounds. The vendor names the per-user folder.
    presets_ = std::make_unique<vstai::presets::Controller> (vstai::presets::Controller::Hooks {
        [this]() -> const VstaiDocument& { return document; },
        [] { return juce::String::fromUTF8 (vstaiIdentityVendor()); },
        [this] (int i) { return getParamValue (i); },
        [this] (int i, float v) { setParamFromGui (i, v); },
        vstai::kMaxParams,
        [] (const juce::File& dir) { juce::MessageManager::callAsync ([dir] { dir.revealToUser(); }); } });
    gestureTimer.onIdleCheck = [this] { closeIdleGestures (false); };
    // Default generation target. When a model is explicitly pinned (Config.h /
    // $VSTAI_MODEL) honour it and infer its provider; otherwise default to the
    // metered VibePlugin Cloud path — no key, pay with the signed-in account.
    // The dropdown overrides both.
    const bool modelPinned = juce::String (VSTAI_CONFIG_MODEL).isNotEmpty()
                          || juce::SystemStats::getEnvironmentVariable ("VSTAI_MODEL", {}).isNotEmpty();
    if (modelPinned)
    {
        document.model    = vstai::settings::model();
        document.provider = LlmClient::providerToString (LlmClient::providerForModel (document.model));
    }
    else
    {
        document.provider = "cloud";
        document.model    = "claude-sonnet-5-5";
    }
    toolchain = std::make_shared<DspToolchain>();
    compiler  = toolchain->assemblyScript;   // WebCLAP export + availability checks use the AssemblyScript half
    // API key + model come from the compiled-in Config.h (or env); the
    // compiler executable is resolved from Config.h / env / the plugin bundle.
    maybeLoadBakedDocument();   // exported/whitelabel build: load the baked creation, lock the UI
    VSTAI_LOG ("processor created (" + juce::String (kIsSynth ? "synth" : "fx")
               + "), compiler available: " + (compiler->isAvailable() ? "yes" : "no")
               + ", host params: " + juce::String (getParameters().size())
               + (isLocked() ? ", LOCKED (whitelabel)" : ""));
}

// An exported plugin ships its creation as Contents/Resources/baked.vstai. Load it
// here (the host may never call setStateInformation on a fresh insert) and lock the
// editor to the product GUI. VSTAI_FORCE_LOCKED locks the normal plugin for testing.
void VstaiAudioProcessor::maybeLoadBakedDocument()
{
    auto baked = vstai::pluginexport::bakedDocFile();
    if (baked.existsAsFile())
    {
        // An export bundle is always a locked product — lock first, so even a
        // corrupt baked doc can't fall through to the (now-stripped) authoring shell.
        lockedFromBundle = true;
        VstaiDocument loaded;
        juce::String err;
        if (VstaiDocument::loadFromFile (baked, loaded, err))
        {
            document = std::move (loaded);
            document.locked = true;       // belt-and-suspenders: persist the lock through state
            loadDocumentIntoEngine();
            VSTAI_LOG ("loaded baked creation: " + document.name);
        }
        else
            VSTAI_LOG ("baked creation present but failed to load: " + err);
        return;
    }

    if (vstai::pluginexport::forceLocked())
    {
        lockedFromBundle = true;          // lock the current (normal) doc for testing
        VSTAI_LOG (vstai::u8 ("VSTAI_FORCE_LOCKED set — opening in locked product mode"));
    }
}

bool VstaiAudioProcessor::exportToBundle (const juce::File& destBundle,
                                          const juce::String& productName,
                                          std::function<void(const juce::String&)> progress,
                                          juce::String& messageOut)
{
    const auto own = vstai::pluginexport::findOwnBundle();
    if (own == juce::File())
    {
        // Standalone has no plugin bundle to copy.
        messageOut = "Export works from the plugin (VST3 / Audio Unit), not the Standalone app.";
        return false;
    }
    // The compiled-in identity this build ships with - what patchIdentity rewrites.
    const juce::String oldName = kIsSynth ? "VibePlugin Synth" : "VibePlugin FX";
    const juce::String oldCode = kIsSynth ? "Vssy" : "Vsfx";
    const juce::String profile = vstai::appsettings::notaryProfile();
    // The sounds the user saved in the browser become the product's own factory sounds.
    VstaiDocument toExport = document;
    for (auto& p : presets_->userForExport()) toExport.presets.push_back (std::move (p));

    // macOS exports BOTH formats next to each other (<name>.vst3 + <name>.component, Logic
    // needs the AU) from the running bundle and its sibling in the other format; elsewhere
    // just the VST3. `destBundle` only chooses folder + name.
    struct Job { const char* label; juce::File src, dest; };
    std::vector<Job> jobs;
    const bool ownIsAu = own.getFileExtension().equalsIgnoreCase (".component");
    const auto stem = destBundle.getFileNameWithoutExtension();
    const auto dir  = destBundle.getParentDirectory();
    auto vst3Src = ownIsAu ? vstai::pluginexport::findSiblingFormat (own, ".vst3") : own;
   #if JUCE_MAC
    auto auSrc   = ownIsAu ? own : vstai::pluginexport::findSiblingFormat (own, ".component");
   #else
    juce::File auSrc;
   #endif
    if (vst3Src != juce::File()) jobs.push_back ({ "VST3", vst3Src, dir.getChildFile (stem + ".vst3") });
    if (auSrc   != juce::File()) jobs.push_back ({ "AU",   auSrc,   dir.getChildFile (stem + ".component") });

    juce::StringArray notes;
    bool anyOk = false;
    for (auto& j : jobs)
    {
        auto tagged = [&progress, &j, multi = jobs.size() > 1] (const juce::String& s)
        { if (progress) progress (multi ? juce::String (j.label) + ": " + s : s); };
        juce::String msg;
        const bool ok = vstai::pluginexport::exportPlugin (j.src, j.dest, toExport, productName,
                                                           oldName, oldCode, profile, tagged, msg,
                                                           vstai::appsettings::exportVendor());
        anyOk = anyOk || ok;
        notes.add (jobs.size() > 1 ? juce::String (j.label) + (ok ? ": " : " failed: ") + msg : msg);
    }
    if (jobs.empty())
        notes.add ("could not locate the plugin bundle to copy.");
   #if JUCE_MAC
    else if (auSrc == juce::File())
        notes.add ("No Audio Unit exported: the VibePlugin AU isn't installed "
                   "(~/Library/Audio/Plug-Ins/Components). Install it to get a .component for Logic.");
    else if (vst3Src == juce::File())
        notes.add ("No VST3 exported: the VibePlugin VST3 isn't installed (~/Library/Audio/Plug-Ins/VST3).");
    if (anyOk && auSrc != juce::File())
        notes.add ("Audio Unit: copy the .component to ~/Library/Audio/Plug-Ins/Components, then in Logic open "
                   "Settings > Plug-in Manager and Reset & Rescan.");
   #endif
    messageOut = notes.joinIntoString ("\n\n");

    if (anyOk && ! document.params.empty() && ! vstai::guiFollowsHost (document.html))
        messageOut += vstai::u8 ("\n\nWarning: this plugin's GUI never calls window.vstai.onParam, so its "
                                 "knobs won't follow DAW automation or a reopened project (the sound will). "
                                 "Ask the AI to \"make every control follow onParam\", then export again.");
    return anyOk;
}

bool VstaiAudioProcessor::exportWebClap (const juce::File& dest, juce::String& messageOut)
{
    if (vstai::dsplang::isFaust (document.language))
    {
        // The CLAP adapter is compiled together with the plugin's AssemblyScript source;
        // a Faust plugin has no such source to link against.
        messageOut = "WebCLAP export is not available for Faust plugins yet. Export the plugin as VST3/AU, "
                     "or build it in AssemblyScript (Settings > DSP language) to export a WebCLAP.";
        return false;
    }
    const bool ok = vstai::webclap::exportBundle (*compiler, document,
                                                  [this] (int i) { return (double) engine.getParam (i); },
                                                  dest, messageOut);
    if (ok && ! document.params.empty() && ! vstai::guiFollowsHost (document.html))
        messageOut += vstai::u8 ("\n\nWarning: this plugin's GUI never calls window.vstai.onParam, so its "
                                 "knobs won't follow host automation (the sound will).");
    return ok;
}

VstaiAudioProcessor::~VstaiAudioProcessor()
{
    // Tell any in-flight build thread that `this` is gone.
    alive->store (false);
    gestureTimer.stopTimer();
    closeIdleGestures (true);
}

void VstaiAudioProcessor::notifyHostFromGui (int index, float norm)
{
    auto guard = alive;
    juce::MessageManager::callAsync ([this, guard, index, norm]
    {
        if (! guard->load()) return;
        auto* hp = hostParams[(size_t) index];
        if (! gestureOpen[index]) { hp->beginChangeGesture(); gestureOpen[index] = true; }
        hp->sendValueChangedMessageToListeners (norm);
        gestureLastMs[index] = juce::Time::getMillisecondCounter();
        if (! gestureTimer.isTimerRunning()) gestureTimer.startTimer (100);
    });
}

void VstaiAudioProcessor::closeIdleGestures (bool all)
{
    const auto now = juce::Time::getMillisecondCounter();
    bool anyOpen = false;
    for (int i = 0; i < (int) hostParams.size(); ++i)
    {
        if (! gestureOpen[i]) continue;
        if (all || now - gestureLastMs[i] > 250)
        {
            hostParams[(size_t) i]->endChangeGesture();
            gestureOpen[i] = false;
        }
        else anyOpen = true;
    }
    if (! anyOpen) gestureTimer.stopTimer();
}

void VstaiAudioProcessor::prepareToPlay (double sampleRate, int samplesPerBlock)
{
    currentSampleRate = sampleRate;
    currentBlockSize  = samplesPerBlock;
    engine.prepare (sampleRate, samplesPerBlock, getTotalNumOutputChannels());
    midiRouter.reset();
    blockGuiNotes.reserve (64);
    blockNotes.reserve (256);
    blockControls.reserve (256);
    if (! engine.isLoaded() && ! document.wasm.empty())
        loadDocumentIntoEngine();
}

bool VstaiAudioProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto out = layouts.getMainOutputChannelSet();
    if (out != juce::AudioChannelSet::mono() && out != juce::AudioChannelSet::stereo())
        return false;
    if (! kIsSynth && layouts.getMainInputChannelSet() != out)
        return false;
    // The sidechain bus (effects only) may be off, mono or stereo.
    if (! kIsSynth && layouts.inputBuses.size() > 1)
    {
        const auto sc = layouts.getChannelSet (true, 1);
        if (! sc.isDisabled() && sc != juce::AudioChannelSet::mono() && sc != juce::AudioChannelSet::stereo())
            return false;
    }
    return true;
}

void VstaiAudioProcessor::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    juce::ScopedNoDenormals noDenormals;

    // Mirror the DAW's tempo into the reserved param slot every block, so tempo-
    // synced DSP (arps, synced delays/LFOs) can read it. 0 if the host reports none.
    // Modules exporting transport() also get play state + song position.
    WasmEngine::TransportInfo transport { false, 0.0, 0.0f };
    bool haveTransport = false;
    {
        float bpm = 0.0f;
        if (auto* ph = getPlayHead())
            if (const auto pos = ph->getPosition())
            {
                if (const auto hostBpm = pos->getBpm())
                    bpm = (float) *hostBpm;
                if (const auto ppq = pos->getPpqPosition())
                {
                    transport = { pos->getIsPlaying(), *ppq, bpm };
                    haveTransport = true;
                }
            }
        engine.setParam (vstai::kHostTempoParamIndex, bpm);
    }

    pushHostParamsToEngine();   // apply host automation before the DSP runs

    if (kIsSynth)
    {
        // Instrument: start every block from silence. The loaded DSP overwrites
        // the output; if nothing is loaded (blank/new plugin) the buffer stays
        // silent instead of replaying whatever garbage the host left in it,
        // which otherwise sounds as a stuck, continuous tone.
        buffer.clear();

        // Host MIDI (sample-positioned, sustain handled) plus any notes the
        // on-screen keyboard queued.
        blockGuiNotes.clear();
        {
            const juce::SpinLock::ScopedTryLockType sl (guiNotesLock);
            if (sl.isLocked() && ! guiNotes.empty())
            {
                blockGuiNotes.swap (guiNotes);
                guiNotes.clear();
            }
        }
        midiRouter.route (midi, blockGuiNotes, blockNotes, blockControls);
        engine.process (buffer, &blockNotes, &blockControls, haveTransport ? &transport : nullptr);
    }
    else
    {
        // The DAW's sidechain (if routed) is a view onto the extra channels of this same buffer;
        // an unrouted/disabled bus reaches the engine as null, which it turns into silence.
        // Engine passes audio through unchanged if no module is loaded.
        if (engine.wantsSidechain() && getBusCount (true) > 1 && getBus (true, 1) != nullptr && getBus (true, 1)->isEnabled())
        {
            auto sc = getBusBuffer (buffer, true, 1);
            engine.process (buffer, nullptr, nullptr, haveTransport ? &transport : nullptr, &sc);
        }
        else
            engine.process (buffer, nullptr, nullptr, haveTransport ? &transport : nullptr, nullptr);
    }
}

void VstaiAudioProcessor::noteFromGui (int note, float velocity, bool on)
{
    const float freq = (float) juce::MidiMessage::getMidiNoteInHertz (note);
    const juce::SpinLock::ScopedLockType sl (guiNotesLock);
    guiNotes.push_back ({ on, note, freq, velocity });
    if (on) guiHeldNotes.insert (note);
    else    guiHeldNotes.erase (note);
}

void VstaiAudioProcessor::allNotesOffFromGui()
{
    const juce::SpinLock::ScopedLockType sl (guiNotesLock);
    for (const int note : guiHeldNotes)
        guiNotes.push_back ({ false, note, 0.0f, 0.0f });
    guiHeldNotes.clear();
}

int VstaiAudioProcessor::beginSampleUpload (int channels, int frames, double rate)
{
    sampleStaging.reset();
    sampleUpChannels = juce::jlimit (1, vstai::kMaxChannels, channels);
    sampleUpFrames   = juce::jmax (0, frames);
    sampleUpRate     = rate > 0.0 ? rate : currentSampleRate;
    return engine.sampleCapacityFrames();   // GUI clamps to this before sending
}

void VstaiAudioProcessor::appendSampleData (const void* bytes, size_t numBytes)
{
    if (bytes != nullptr && numBytes > 0)
        sampleStaging.append (bytes, numBytes);
}

juce::String VstaiAudioProcessor::endSampleUpload()
{
    const size_t need = (size_t) sampleUpChannels * (size_t) sampleUpFrames * sizeof (float);
    if (sampleUpFrames <= 0 || sampleStaging.getSize() < need)
    {
        sampleStaging.reset();
        return "sample upload incomplete";
    }

    juce::String err;
    const bool ok = engine.loadSample ((const float*) sampleStaging.getData(),
                                       sampleUpChannels, sampleUpFrames,
                                       (float) sampleUpRate, err);
    sampleStaging.reset();
    return ok ? juce::String() : err;
}

void VstaiAudioProcessor::loadDocumentIntoEngine()
{
    if (document.wasm.empty()) return;

    juce::String err;
    if (engine.loadModule (document.wasm, err))
    {
        engine.prepare (currentSampleRate, currentBlockSize, getTotalNumOutputChannels());
        for (const auto& p : document.params)
            engine.setParam (p.index, (float) p.value);
    }
    else
    {
        DBG ("WASM load failed: " << err);
    }

    syncHostParameters();   // remap the host pool to this plugin's params
}

void VstaiAudioProcessor::notifyChanged()
{
    // Nudge the host so it re-reads the program name (the loaded plugin's name).
    updateHostDisplay (juce::AudioProcessorListener::ChangeDetails{}.withProgramChanged (true));

    if (onDocumentChanged)
        juce::MessageManager::callAsync ([cb = onDocumentChanged] { cb(); });
}

void VstaiAudioProcessor::requestBuild (const juce::String& prompt, BuildProgress progress, BuildDone done,
                                        const juce::StringArray& images)
{
    VSTAI_LOG ("build requested: " + prompt.substring (0, 200));

    // Mark the build in flight so a reopened editor can show it's still running.
    building   = true;
    buildStage = "Generating with AI...";
    if (onBuildStateChanged) onBuildStateChanged();

    // Snapshot what the worker needs so it never touches `this` during the
    // (potentially minutes-long) network + compile work.
    const juce::String curAssembly = document.assembly;
    const juce::String curHtml     = document.html;
    const bool         docHasParams = ! document.params.empty();
    const int          maxFix      = maxFixAttempts;
    const bool         isSynth     = kIsSynth;
    const juce::String genModel    = document.model;
    const juce::String genEffort   = document.effort;
    const bool         genThinking = document.thinking;
    // What visual guidance this build gets: the design school chosen in
    // Settings, or nothing at all when the "Use Settings design" checkbox next
    // to Generate is off (the model then designs the GUI freely).
    const auto style = vstai::appsettings::resolvedBuildStyle();
    const juce::String genStandardUi       = style.kitHtml;           // house style for the prompt
    const juce::String genDesignName       = style.designName;
    const juce::String genDesignPrinciples = style.designPrinciples;
    auto               aliveToken  = alive;     // shared_ptr copy keeps the flag alive
    auto               comp        = toolchain; // shared_ptr: reused JIT'd asc module + the Faust compiler
    // A plugin keeps the language it was created in; Settings > DSP language only
    // decides it for a plugin that does not exist yet.
    const juce::String genLang = curAssembly.isNotEmpty() ? vstai::dsplang::normalise (document.language)
                                                          : vstai::appsettings::dspLanguage();

    // Resolve the provider (explicit choice, else inferred from the model id) and
    // snapshot the matching credentials on the message thread — the worker must
    // not touch settings or `this` while it runs.
    const auto provider = document.provider.isNotEmpty()
                              ? LlmClient::providerFromString (document.provider)
                              : LlmClient::providerForModel (genModel);
    const juce::String genKey =
        provider == LlmClient::Provider::glm      ? vstai::appsettings::glmKey()
      : provider == LlmClient::Provider::ollama   ? juce::String()
      : provider == LlmClient::Provider::cloud    ? juce::String()
                                                  : vstai::appsettings::anthropicKey();
    const juce::String ollamaUrl = vstai::appsettings::ollamaBaseUrl();
    const juce::String glmUrl    = vstai::appsettings::glmBaseUrl();
    const juce::String cloudUrl  = vstai::appsettings::cloudBaseUrl();
    const juce::String genToken  = vstai::appsettings::cloudToken();   // cloud session token
    // Reference screenshots only reach models that can see them.
    const bool         genVision = provider == LlmClient::Provider::anthropic
                                || (provider == LlmClient::Provider::cloud && genModel.startsWith ("claude"));
    const juce::StringArray genImages = genVision ? images : juce::StringArray();
    const bool         imagesDropped = ! genVision && images.size() > 0;
    auto thinkingCb = onThinkingDelta;   // snapshot the UI sink on the message thread

    // Push a stage label to the UI from the worker thread, guarded like the
    // completion callback so it never touches a destroyed processor.
    auto reportProgress = [this, aliveToken, progress] (juce::String stage)
    {
        juce::MessageManager::callAsync ([this, aliveToken, progress, stage]
        {
            if (! aliveToken->load()) return;
            buildStage = stage;
            if (progress) progress (stage);                 // the editor that started the build
            if (onBuildStateChanged) onBuildStateChanged(); // any editor (survives reopen)
        });
    };

    // Forward each GLM reasoning chunk to the editor (same destroyed-processor guard).
    auto streamThinking = [aliveToken, thinkingCb] (const juce::String& delta)
    {
        if (thinkingCb == nullptr) return;
        juce::MessageManager::callAsync ([aliveToken, thinkingCb, delta]
        {
            if (aliveToken->load()) thinkingCb (delta);
        });
    };

    auto finishOnUi = [this, aliveToken, done, genLang] (bool ok, juce::String message,
                                                         juce::var artifact, std::vector<uint8_t> wasm,
                                                         juce::String prompt)
    {
        juce::MessageManager::callAsync (
            [this, aliveToken, done, genLang, ok, message, artifact, wasm, prompt]() mutable
            {
                if (! aliveToken->load()) return; // processor was destroyed

                building   = false;               // clear busy state for any attached editor
                buildStage = {};
                if (onBuildStateChanged) onBuildStateChanged();

                if (ok)
                {
                    if (auto* ao = artifact.getDynamicObject())
                        ao->setProperty ("language", genLang);   // the plugin now lives in this language
                    document.applyBuildResult (artifact, wasm, prompt);
                    document.isInstrument = kIsSynth;
                    loadDocumentIntoEngine();
                    notifyChanged();
                    if (done) done (true, document.lastExplanation);
                }
                else if (done)
                {
                    done (false, message);
                }
            });
    };

    std::thread ([prompt, curAssembly, curHtml, docHasParams, maxFix, isSynth, genModel, genEffort, genThinking, genStandardUi, genImages, imagesDropped,
                  genDesignName, genDesignPrinciples, genLang,
                  provider, genKey, ollamaUrl, glmUrl, cloudUrl, genToken, comp, finishOnUi, reportProgress, streamThinking]
    {
        LlmClient llm;   // stack-local: configured per provider from settings
        llm.setProvider (provider);
        llm.setModel    (genModel);
        llm.setEffort   (genEffort);
        // Full 128K output ceiling for builds AND edits, so a genuinely large
        // change (a whole new effect section, a GUI rework) has room to land.
        //
        // Edits were briefly capped at 32K while runaway replies were burning the
        // entire ceiling -- 128,000 tokens, 16 minutes, ~$3, truncated JSON. That
        // turned out to be the json_schema blocking the `edits` array (see
        // setStructuredOutput below); with the schema off the same edit needs
        // ~7K tokens. The cap treated the symptom, so it is lifted. The plumbing
        // stays: setMaxOutputTokens(n) re-caps if a runaway ever returns, and a
        // truncated reply now reports "hit its output limit" rather than
        // "invalid JSON".
        llm.setMaxOutputTokens (0);   // 0 = the model's own ceiling (128K on Opus)
        // Schema ON for a new build, OFF for an edit (it prevents the model from
        // emitting the `edits` array at all -- see callAnthropic).
        llm.setStructuredOutput (curAssembly.isEmpty());
        llm.setApiKey   (genKey);
        llm.setBaseUrl  (provider == LlmClient::Provider::cloud ? cloudUrl
                       : provider == LlmClient::Provider::glm   ? glmUrl
                                                                : ollamaUrl);
        llm.setToken    (genToken);
        llm.setSynth    (isSynth);
        llm.setThinking (genThinking);
        llm.setLanguage (genLang);
        llm.setThinkingSink (streamThinking);

        if (provider == LlmClient::Provider::cloud && genToken.isEmpty())
        {
            finishOnUi (false, vstai::u8 ("Sign in to VibePlugin Cloud first — open the Account… dialog."), {}, {}, prompt);
            return;
        }
        if (llm.needsApiKey() && ! llm.hasApiKey())
        {
            finishOnUi (false,
                provider == LlmClient::Provider::glm
                    ? vstai::u8 ("GLM API key is not set. Open “Keys…”, paste your GLM key, or set GLM_API_KEY.")
                    : vstai::u8 ("Anthropic API key is not set. Open “Keys…”, paste your key, or set ") +
                      "ANTHROPIC_API_KEY.",
                {}, {}, prompt);
            return;
        }
        if (! comp->isAvailable())
        {
            finishOnUi (false,
                "The bundled compiler (vstai-asc) was not found. Build it once with "
                "compiler/build.sh and set VSTAI_CONFIG_COMPILER in Config.h, $VSTAI_COMPILER, "
                "or ship it next to the plugin. See the README.", {}, {}, prompt);
            return;
        }

        juce::Array<juce::var> messages;
        auto addMsg = [&messages] (const char* role, const juce::String& content)
        {
            auto* m = new juce::DynamicObject();
            m->setProperty ("role", role);
            m->setProperty ("content", content);
            messages.add (juce::var (m));
        };
        // Split the user message: the stable preamble (design language + component
        // kit, ~80% of the prompt) goes to the LLM client as a cached block; only
        // the volatile task (current source + change request) rides in the message.
        // Providers without prompt caching get them joined back together.
        const auto preamble = vstai::buildUserPreamble (isSynth, genStandardUi,
                                                        genDesignName, genDesignPrinciples, genLang);
        const juce::String taskPrompt = genImages.isEmpty() ? prompt
            : prompt + "\n\n[A reference screenshot of the desired GUI is attached. It OVERRIDES any design "
                       "language or house style given earlier: do not apply that palette, typography or "
                       "treatment. Reproduce the screenshot's layout, tabs/pages, colours, typography, "
                       "controls and displays as closely as you can, and wire every control to the "
                       "plugin's parameters. Use the component kit only for working controls.]";
        const auto task     = vstai::buildUserTask (taskPrompt, curAssembly, curHtml, genLang);

        if (provider == LlmClient::Provider::anthropic)
        {
            llm.setCachedPreamble (preamble);
            addMsg ("user", task);
        }
        else
        {
            addMsg ("user", preamble + task);
        }
        if (genImages.size() > 0)
        {
            // The LLM client turns these into image blocks (see LlmClient.cpp).
            juce::Array<juce::var> imgs;
            for (const auto& im : genImages) imgs.add (im);
            messages.getReference (0).getDynamicObject()->setProperty ("images", juce::var (imgs));
        }
        if (imagesDropped)
            VSTAI_LOG ("reference image ignored: " + genModel + " cannot see images");

        VSTAI_LOG ("calling " + LlmClient::providerToString (provider) + " (" + genModel + ")...");
        reportProgress ("Generating with AI...");
        juce::var    artifact;
        juce::String error;
        if (! llm.callMessages (messages, artifact, error))
        {
            VSTAI_LOG ("LLM call failed: " + error);
            finishOnUi (false, error, {}, {}, prompt);
            return;
        }

        // PARTIAL WORK: the cloud agent stopped before it finished (credits ran out, a step
        // limit, a provider error) and sent what it had - the last DSP that compiled and/or
        // the GUI written so far. Such a reply is kept, never repaired: the repair calls below
        // would spend credits the user may not have, and a failure there used to throw the
        // whole thing away. The explanation says what is missing; the user continues with
        // a normal follow-up request, which edits this very source.
        const bool partialRun = (bool) artifact.getProperty ("partial", false);
        if (partialRun)
            streamThinking ("\n[build] the AI stopped early - keeping the work it finished: "
                            + artifact.getProperty ("partial_reason", {}).toString() + "\n");

        // A reply may be an `edits` patch instead of full files. Resolve it against
        // the latest known full source into a full `assembly`/`html` artifact; if a
        // `find` snippet doesn't match exactly once, ask once for full files.
        juce::String fullAsm = curAssembly, fullHtml = curHtml;
        auto resolvePatch = [&] () -> bool
        {
            juce::String rerr;
            if (! vstai::resolveEdits (fullAsm, fullHtml, artifact, rerr))
            {
                VSTAI_LOG ("edit patch didn't apply: " + rerr + vstai::u8 (" — requesting full files"));
                reportProgress ("Refining the edit...");
                streamThinking ("\n[build] edit patch did not apply (" + rerr
                                + ") - requesting full files...\n");
                addMsg ("assistant", juce::JSON::toString (artifact, true));
                addMsg ("user", vstai::buildEditFallbackMessage (rerr));
                if (! llm.callMessages (messages, artifact, error)) return false;
                if (! vstai::resolveEdits (fullAsm, fullHtml, artifact, rerr))
                    { error = "the AI's edit could not be applied: " + rerr; return false; }
            }
            // FIRST, before backfilling anything: did the model actually send a
            // change? A reply with no edits, no assembly and no html changed
            // nothing -- and the backfill below would then hand back the untouched
            // current source, which compiles fine and reports success, so the user
            // sees "done" while the DSP is byte-identical and their edit silently
            // vanished. Only "explanation" is required by the output schema, so
            // this happens in practice. (resolveEdits has already written the
            // patched sources in when it applied an edits array, so a real patch
            // still looks like a change here.)
            auto replyHasChange = [] (const juce::var& a)
            {
                if (auto* ao = a.getDynamicObject())
                {
                    auto* eds = ao->getProperty ("edits").getArray();
                    return (eds != nullptr && ! eds->isEmpty())
                        || ao->getProperty ("assembly").toString().isNotEmpty()
                        || ao->getProperty ("html").toString().isNotEmpty();
                }
                return true;
            };

            if (! replyHasChange (artifact))
            {
                // Typical for "make it look like this image": the prompt says "patch only", the
                // change rewrites the whole GUI, and the model answers with just an explanation.
                // Ask once for the complete files before giving up.
                const auto said = artifact.getProperty ("explanation", {}).toString();
                VSTAI_LOG ("no-op reply: neither edits nor assembly/html present - it said: \"" + said.trim()
                           + "\" - requesting full files");
                reportProgress ("Retrying with full files...");
                streamThinking ("\n[build] the model returned no code change - requesting full files...\n");
                addMsg ("assistant", juce::JSON::toString (artifact, true));
                addMsg ("user", vstai::buildNoChangeFallbackMessage());
                if (! llm.callMessages (messages, artifact, error)) return false;
                if (! vstai::resolveEdits (fullAsm, fullHtml, artifact, error)) return false;

                if (! replyHasChange (artifact))
                {
                    const auto why = artifact.getProperty ("explanation", {}).toString();
                    // A reply that only answers ("No code change: ...") is shown as is; anything else
                    // claims work that is not in the reply, so say nothing was changed.
                    const bool answeredOnly = why.trim().startsWithIgnoreCase ("no code change");
                    error = juce::String (answeredOnly ? "the AI replied without any code change"
                                                       : "the AI described a change but sent no code, so nothing was changed")
                            + (why.isEmpty() ? juce::String()
                                             : juce::String (vstai::u8 (" — it said: \"")) + why.trim() + "\"")
                            + ". Try rephrasing, or ask for the complete files.";
                    VSTAI_LOG ("no-op reply again after retry: " + why.trim());
                    streamThinking ("\n[build] the model returned no code change - stopping.\n");
                    return false;
                }
            }

            fullAsm  = artifact.getProperty ("assembly", fullAsm).toString();
            fullHtml = artifact.getProperty ("html",     fullHtml).toString();

            if (fullAsm.trim().isEmpty() && ! partialRun)
            {
                // `error` (not the lambda-local rerr) is what the caller reports.
                error = "the AI returned no " + vstai::dsplang::displayName (genLang)
                        + " and there was no existing source to patch.";
                return false;
            }

            // Backfill the resolved sources so everything downstream (the compile
            // loop, finishOnUi, the saved document) sees complete files even when
            // the reply only carried one of the two.
            if (auto* ao = artifact.getDynamicObject())
            {
                ao->setProperty ("assembly", fullAsm);
                ao->setProperty ("html",     fullHtml);
            }
            return true;
        };
        if (! resolvePatch()) { finishOnUi (false, error, {}, {}, prompt); return; }

        // A partial run that only got as far as the GUI: keep it (there is no DSP to compile).
        if (partialRun && fullAsm.trim().isEmpty())
        {
            streamThinking ("[build] no DSP was written yet - keeping the GUI draft\n");
            finishOnUi (true, {}, artifact, {}, prompt);
            return;
        }

        std::vector<uint8_t> wasm;
        juce::String diag;
        bool guiChecked = partialRun, silenceChecked = partialRun;   // no repair calls on partial work
        for (int attempt = 1; ; ++attempt)
        {
            const juce::String asmSrc = artifact.getProperty ("assembly", {}).toString();
            VSTAI_LOG ("compile attempt " + juce::String (attempt) + " ("
                       + juce::String (asmSrc.length()) + " chars of AssemblyScript)...");
            reportProgress (attempt == 1 ? juce::String ("Compiling...")
                                         : "Compiling (retry " + juce::String (attempt - 1) + ")...");

            // Mirror the compile pipeline into the "See reasoning" panel, so a long
            // build reads as a sequence of steps rather than a frozen status line.
            streamThinking (attempt == 1
                ? "\n\n[build] compiling AssemblyScript (" + juce::String (asmSrc.length()) + " chars)...\n"
                : "\n[build] RECOMPILING - attempt " + juce::String (attempt)
                      + " of " + juce::String (maxFix + 1) + " ("
                      + juce::String (asmSrc.length()) + " chars)...\n");

            juce::var derivedParams;   // Faust: the host parameter map read from the program's controls
            if (comp->compile (genLang, isSynth, asmSrc, wasm, derivedParams, diag))
            {
                // Faust knows its own controls: the compiler's parameter map replaces whatever
                // `params` the model wrote, so the host, the DAW and the GUI agree with the source.
                if (derivedParams.isArray())
                    if (auto* ao = artifact.getDynamicObject()) ao->setProperty ("params", derivedParams);

                // A GUI that never registers onParam can't follow DAW automation or a
                // restored project (exports inherit the problem). Ask once for just that
                // fix; if the model can't deliver, ship what we have rather than fail.
                auto* art = artifact.getDynamicObject();
                const bool hasParams = docHasParams
                    || (art != nullptr && art->getProperty ("params").getArray() != nullptr
                                       && ! art->getProperty ("params").getArray()->isEmpty());
                if (! guiChecked && hasParams && ! vstai::guiFollowsHost (fullHtml))
                {
                    guiChecked = true;
                    VSTAI_LOG ("GUI never calls onParam - asking the model to wire it");
                    reportProgress ("Making the GUI follow automation...");
                    streamThinking ("[build] the GUI doesn't register onParam (knobs wouldn't follow "
                                    "automation) - asking the model to fix it...\n");
                    const juce::var    backup = artifact.clone();
                    const juce::String bAsm = fullAsm, bHtml = fullHtml;
                    addMsg ("assistant", juce::JSON::toString (artifact, true));
                    addMsg ("user", vstai::buildGuiFollowMessage());
                    if (llm.callMessages (messages, artifact, error) && resolvePatch()
                        && vstai::guiFollowsHost (fullHtml))
                    {
                        // A reply may omit what it didn't change - carry those over.
                        auto* nao = artifact.getDynamicObject();
                        auto* bao = backup.getDynamicObject();
                        if (nao != nullptr && bao != nullptr)
                            for (const char* k : { "params", "presets", "name", "explanation" })
                                if (! nao->hasProperty (k)) nao->setProperty (k, bao->getProperty (k));
                        --attempt;      // not a failed compile: recompile without using a retry
                        continue;
                    }
                    VSTAI_LOG ("GUI repair failed - keeping the GUI as generated");
                    streamThinking ("[build] couldn't wire onParam - keeping the GUI as generated\n");
                    artifact = backup; fullAsm = bAsm; fullHtml = bHtml;
                }

                // Dead at its own defaults (cutoff at 0, level at 0, ...)? Render a second
                // through a private engine and, if it is silent, ask once for audible defaults.
                if (! silenceChecked)
                {
                    silenceChecked = true;
                    auto* art2 = artifact.getDynamicObject();
                    const juce::var paramsVar = art2 != nullptr ? art2->getProperty ("params") : juce::var();
                    if (paramsVar.getArray() != nullptr && ! paramsVar.getArray()->isEmpty()
                        && vstai::probeSilentAtDefaults (wasm, paramsVar, kIsSynth))
                    {
                        VSTAI_LOG ("plugin is silent at its defaults - asking the model to fix them");
                        reportProgress ("Fixing silent defaults...");
                        streamThinking ("[build] the plugin outputs silence at its default settings - "
                                        "asking the model for audible defaults...\n");
                        const juce::var    backup = artifact.clone();
                        const juce::String bAsm = fullAsm, bHtml = fullHtml;
                        addMsg ("assistant", juce::JSON::toString (artifact, true));
                        addMsg ("user", vstai::buildSilenceFixMessage (kIsSynth));
                        if (llm.callMessages (messages, artifact, error) && resolvePatch())
                        {
                            auto* nao = artifact.getDynamicObject();
                            auto* bao = backup.getDynamicObject();
                            if (nao != nullptr && bao != nullptr)
                                for (const char* k : { "params", "presets", "name", "explanation" })
                                    if (! nao->hasProperty (k)) nao->setProperty (k, bao->getProperty (k));
                            guiChecked = false;     // the rewrite may have dropped onParam again
                            --attempt;
                            continue;
                        }
                        VSTAI_LOG ("silence repair failed - keeping the plugin as generated");
                        streamThinking ("[build] couldn't fix the silent defaults - keeping the plugin as generated\n");
                        artifact = backup; fullAsm = bAsm; fullHtml = bHtml;
                    }
                }

                VSTAI_LOG ("compiled OK -> " + juce::String ((int) wasm.size()) + " bytes of wasm");
                streamThinking ("[build] compiled OK -> " + juce::String ((int) wasm.size())
                                + " bytes of wasm\n");
                reportProgress ("Installing...");
                finishOnUi (true, {}, artifact, wasm, prompt);
                return;
            }

            VSTAI_LOG ("compile failed: " + diag.substring (0, 300));
            {
                // First diagnostic line only -- the full text goes to the error panel.
                auto first = juce::StringArray::fromLines (diag.trim());
                streamThinking ("[build] compile FAILED: "
                                + (first.isEmpty() ? juce::String ("(no diagnostic)") : first[0]) + "\n");
            }
            if (partialRun)
            {
                // The draft does not compile and there is no budget to repair it: keep the source
                // in the editor (no sound until it compiles) instead of failing the whole build.
                VSTAI_LOG ("partial work does not compile - keeping the draft");
                streamThinking ("[build] the kept DSP draft does not compile yet - saved as a draft\n");
                finishOnUi (true, {}, artifact, {}, prompt);
                return;
            }
            if (attempt > maxFix)
            {
                finishOnUi (false, vstai::dsplang::displayName (genLang) + " failed to compile:\n" + diag, {}, {}, prompt);
                return;
            }

            addMsg ("assistant", juce::JSON::toString (artifact, true));
            addMsg ("user", vstai::buildFixMessage (asmSrc, diag, genLang));
            reportProgress ("Fixing errors with AI...");
            streamThinking ("[build] asking the model to fix the compile errors...\n");
            if (! llm.callMessages (messages, artifact, error))
            {
                finishOnUi (false, error, {}, {}, prompt);
                return;
            }
            // A fix reply may also be a patch — resolve it against the just-tried source.
            if (! resolvePatch()) { finishOnUi (false, error, {}, {}, prompt); return; }
        }
    }).detach();
}

void VstaiAudioProcessor::requestBuildFromArtifact (const juce::String& prompt, const juce::var& artifactIn,
                                                    BuildProgress progress, BuildDone done)
{
    // A pasted chatbot reply may be an `edits` patch instead of whole files. Apply
    // it to the current source here (message thread). Unlike the API path there is
    // no model to auto-retry, so a snippet that doesn't match is surfaced to the user.
    juce::var artifact = artifactIn;
    juce::String editErr;
    if (! vstai::resolveEdits (document.assembly, document.html, artifact, editErr))
    {
        if (done) done (false, "The pasted patch could not be applied: " + editErr
                               + ".\nMake each \"find\" match the current code exactly and uniquely, "
                                 "or paste the complete files instead.");
        return;
    }

    // Same trap as the API path: a reply carrying neither "edits" nor "assembly"
    // (an explanation-only paste) would otherwise compile an empty module -- which
    // asc accepts -- leaving a silent plugin and a blank source in the editor.
    if (auto* ao = artifact.getDynamicObject())
    {
        if (ao->getProperty ("assembly").toString().isEmpty()) ao->setProperty ("assembly", document.assembly);
        if (ao->getProperty ("html").toString().isEmpty())     ao->setProperty ("html",     document.html);
    }

    // The language of a pasted reply: the one its code block was tagged with (```faust),
    // else the plugin's own, else the Settings default for a plugin that does not exist yet.
    juce::String manualLang = document.assembly.isNotEmpty() ? vstai::dsplang::normalise (document.language)
                                                              : vstai::appsettings::dspLanguage();
    if (auto* ao = artifact.getDynamicObject())
    {
        if (ao->hasProperty ("language")) manualLang = vstai::dsplang::normalise (ao->getProperty ("language").toString());
        ao->setProperty ("language", manualLang);
    }
    const bool manualSynth = kIsSynth;

    const juce::String asmSrc = artifact.getProperty ("assembly", {}).toString();
    if (asmSrc.trim().isEmpty())
    {
        if (done) done (false, "That reply contained no DSP code (and there is no "
                               "existing source to patch). Paste the complete `assembly` "
                               "and `html`, or an `edits` patch.");
        return;
    }
    VSTAI_LOG ("manual build requested (" + juce::String (asmSrc.length()) + " chars of AssemblyScript)");

    auto aliveToken = alive;
    auto comp       = toolchain;

    auto reportProgress = [aliveToken, progress] (juce::String stage)
    {
        juce::MessageManager::callAsync ([aliveToken, progress, stage]
        {
            if (aliveToken->load() && progress) progress (stage);
        });
    };

    auto finishOnUi = [this, aliveToken, done] (bool ok, juce::String message,
                                                juce::var art, std::vector<uint8_t> wasm,
                                                juce::String pr)
    {
        juce::MessageManager::callAsync (
            [this, aliveToken, done, ok, message, art, wasm, pr]() mutable
            {
                if (! aliveToken->load()) return;
                if (ok)
                {
                    document.applyBuildResult (art, wasm, pr);
                    document.isInstrument = kIsSynth;
                    loadDocumentIntoEngine();
                    notifyChanged();
                    if (done) done (true, document.lastExplanation);
                }
                else if (done)
                {
                    done (false, message);
                }
            });
    };

    std::thread ([prompt, artifact, asmSrc, comp, finishOnUi, reportProgress, manualLang, manualSynth]
    {
        if (asmSrc.trim().isEmpty())
        {
            finishOnUi (false, "The pasted reply had no AssemblyScript to compile.", {}, {}, prompt);
            return;
        }
        if (! comp->isAvailable())
        {
            finishOnUi (false,
                "The bundled compiler (vstai-asc) was not found. Build it once with "
                "compiler/build.sh and set VSTAI_CONFIG_COMPILER in Config.h, $VSTAI_COMPILER, "
                "or ship it next to the plugin. See the README.", {}, {}, prompt);
            return;
        }

        reportProgress ("Compiling pasted code...");
        std::vector<uint8_t> wasm;
        juce::String diag;
        juce::var derivedParams;
        if (comp->compile (manualLang, manualSynth, asmSrc, wasm, derivedParams, diag))
        {
            if (derivedParams.isArray())
                if (auto* ao = artifact.getDynamicObject()) ao->setProperty ("params", derivedParams);
            VSTAI_LOG ("manual build compiled OK -> " + juce::String ((int) wasm.size()) + " bytes");
            reportProgress ("Installing...");
            finishOnUi (true, {}, artifact, wasm, prompt);
        }
        else
        {
            VSTAI_LOG ("manual build failed: " + diag.substring (0, 300));
            finishOnUi (false, diag, {}, {}, prompt);
        }
    }).detach();
}

void VstaiAudioProcessor::applyEditedSource (const juce::String& assembly, const juce::String& html)
{
    document.assembly = assembly;
    document.html     = vstai::uilibs::expand (html);
}

void VstaiAudioProcessor::restoreRevision (int id)
{
    if (document.restoreRevision (id))
    {
        loadDocumentIntoEngine();
        notifyChanged();
    }
}

void VstaiAudioProcessor::requestRecompile (const juce::String& assembly, const juce::String& html,
                                            BuildProgress progress, RecompileDone done)
{
    VSTAI_LOG ("recompile requested (" + juce::String (assembly.length()) + " chars)");

    auto aliveToken = alive;
    auto comp       = toolchain;
    // Hand edits keep the plugin's language; an empty document takes the Settings default.
    const juce::String editLang = (document.assembly.isNotEmpty() || ! document.wasm.empty())
                                      ? vstai::dsplang::normalise (document.language)
                                      : vstai::appsettings::dspLanguage();
    const bool editSynth = kIsSynth;

    auto reportProgress = [aliveToken, progress] (juce::String stage)
    {
        juce::MessageManager::callAsync ([aliveToken, progress, stage]
        {
            if (aliveToken->load() && progress) progress (stage);
        });
    };

    // Manual recompiles report into the same "See reasoning" panel as generated
    // builds, so hand-edited source and AI builds leave a consistent trail.
    auto thinkingCb    = onThinkingDelta;   // snapshot the UI sink on the message thread
    auto streamThinking = [aliveToken, thinkingCb] (const juce::String& delta)
    {
        if (thinkingCb == nullptr) return;
        juce::MessageManager::callAsync ([aliveToken, thinkingCb, delta]
        {
            if (aliveToken->load()) thinkingCb (delta);
        });
    };

    // On success, swap in the edited source on the message thread and reload.
    auto finishOnUi = [this, aliveToken, done, editLang] (bool ok, juce::String diag,
                                                          juce::String asmSrc, juce::String htmlSrc,
                                                          std::vector<uint8_t> wasm, juce::var derivedParams)
    {
        juce::MessageManager::callAsync (
            [this, aliveToken, done, editLang, ok, diag, asmSrc, htmlSrc, wasm, derivedParams]() mutable
            {
                if (! aliveToken->load()) return;
                if (ok)
                {
                    document.language = editLang;
                    if (derivedParams.isArray()) document.setParamsFromVar (derivedParams);   // Faust: from the source
                    document.assembly = asmSrc;
                    document.html     = vstai::uilibs::expand (htmlSrc);
                    document.wasm     = wasm;
                    document.isInstrument = kIsSynth;
                    document.pushRevision ("Manual edit & compile");   // snapshot for the prompt browser
                    loadDocumentIntoEngine();   // re-applies persisted param values by index
                    notifyChanged();            // reload the GUI WebView + reseed the editors
                }
                if (done) done (ok, diag);
            });
    };

    std::thread ([assembly, html, comp, finishOnUi, reportProgress, streamThinking, editLang, editSynth]
    {
        if (! comp->isAvailable())
        {
            finishOnUi (false,
                "The bundled compiler (vstai-asc) was not found. Build it once with "
                "compiler/build.sh. See the README.", {}, {}, {}, {});
            return;
        }

        reportProgress ("Compiling...");
        streamThinking ("\n[manual] RECOMPILING edited source ("
                        + juce::String (assembly.length()) + " chars)...\n");

        std::vector<uint8_t> wasm;
        juce::String diag;
        juce::var derivedParams;
        if (comp->compile (editLang, editSynth, assembly, wasm, derivedParams, diag))
        {
            VSTAI_LOG ("manual recompile OK -> " + juce::String ((int) wasm.size()) + " bytes");
            streamThinking ("[manual] compiled OK -> " + juce::String ((int) wasm.size())
                            + " bytes of wasm\n");
            reportProgress ("Installing...");
            finishOnUi (true, {}, assembly, html, wasm, derivedParams);
        }
        else
        {
            VSTAI_LOG ("manual recompile failed: " + diag.substring (0, 300));
            auto first = juce::StringArray::fromLines (diag.trim());
            streamThinking ("[manual] compile FAILED: "
                            + (first.isEmpty() ? juce::String ("(no diagnostic)") : first[0]) + "\n");
            finishOnUi (false, diag, {}, {}, {}, {});
        }
    }).detach();
}

void VstaiAudioProcessor::setParamFromGui (int index, float value)
{
    engine.setParam (index, value);
    for (auto& p : document.params)
        if (p.index == index) p.value = value;

    // Mirror into the host parameter so moving a GUI control shows up in the DAW
    // (and is recordable as automation). Only for params with real metadata, so
    // we never mis-normalise a control whose range we don't know.
    if (index >= 0 && index < (int) hostParams.size() && hostActive[index])
    {
        const float norm = actualToNorm (index, value);
        auto* hp = hostParams[(size_t) index];
        // An unchanged value (a GUI re-pushing what it was just given at boot) is not
        // an edit: don't open a gesture or dirty the host's project for it.
        if (std::abs (hp->get() - norm) < 1.0e-6f) return;
        static_cast<juce::AudioProcessorParameter*> (hp)->setValue (norm);   // the audio thread sees it at once
        notifyHostFromGui (index, norm);      // the host hears it as a gesture, on the message thread
    }
}

void VstaiAudioProcessor::applyPreset (int presetIndex)
{
    if (presetIndex < 0 || presetIndex >= (int) document.presets.size()) return;
    for (const auto& kv : document.presets[(size_t) presetIndex].values)
        setParamFromGui (kv.first, (float) kv.second);
}

void VstaiAudioProcessor::setupHostParameters()
{
    hostParams.reserve (vstai::kMaxParams);
    for (int i = 0; i < vstai::kMaxParams; ++i)
    {
        hostMin[i] = 0.0f; hostMax[i] = 1.0f; hostActive[i] = false;
        auto* p = new VstaiHostParameter (i);
        hostParams.push_back (p);
        addParameter (p);   // AudioProcessor takes ownership
    }
}

void VstaiAudioProcessor::syncHostParameters()
{
    // Plain data (ranges + names + active flags). Safe from any thread: the
    // audio-thread poll only reads an entry once its hostActive[i] flips true,
    // which we set last per param.
    for (int i = 0; i < vstai::kMaxParams; ++i)
    {
        hostActive[i] = false;
        hostParams[(size_t) i]->dynamicName = {};
    }
    for (const auto& p : document.params)
    {
        const int i = p.index;
        if (i < 0 || i >= vstai::kMaxParams) continue;
        hostMin[i] = (float) p.minVal;
        hostMax[i] = (float) p.maxVal;
        hostParams[(size_t) i]->dynamicName = p.name;
        hostActive[i] = true;
    }

    // Host-facing calls (show the plugin's values + refresh names) must run on the
    // message thread — loadDocumentIntoEngine can be reached from prepareToPlay.
    auto guard = alive;
    auto notify = [this, guard]
    {
        if (! guard->load()) return;
        for (const auto& p : document.params)
        {
            const int i = p.index;
            if (i < 0 || i >= vstai::kMaxParams || ! hostActive[i]) continue;
            hostParams[(size_t) i]->setValueNotifyingHost (actualToNorm (i, (float) p.value));
        }
        updateHostDisplay (juce::AudioProcessorListener::ChangeDetails{}.withParameterInfoChanged (true));
    };
    if (juce::MessageManager::existsAndIsCurrentThread()) notify();
    else juce::MessageManager::callAsync (notify);
}

void VstaiAudioProcessor::pushHostParamsToEngine()
{
    // Real-time safe: just float reads/writes. Drives the engine from whatever the
    // host (automation) currently holds, for params with known ranges.
    for (int i = 0; i < (int) hostParams.size(); ++i)
        if (hostActive[i])
            engine.setParam (i, normToActual (i, hostParams[(size_t) i]->get()));
}

juce::String VstaiAudioProcessor::getDisplayHtml() const
{
    if (document.html.isNotEmpty()) return vstai::uilibs::expand (document.html);   // no-op unless a marker is left
    // No plugin yet: show the (editable) standard component kit live, so the user
    // can see and play the house style. Falls back to kDefaultHtml only if empty.
    // A UI-library example (Settings) takes its place while the user is trying one out.
    auto std = vstai::appsettings::standardUi();
    juce::String kit = previewOverrideHtml.isNotEmpty() ? vstai::uilibs::expand (previewOverrideHtml)
                     : std.isNotEmpty()                  ? std
                                                         : vstai::u8 (kDefaultHtml);

    // This kit is just the house style — there's no DSP behind it, so make clear it
    // isn't a working instrument (display only; the generation house-style seed and a
    // real generated/exported plugin never get this banner).
    const char* banner =
        R"HTML(<div style="position:sticky;top:0;z-index:99;font:600 12px/1.45 system-ui,-apple-system,sans-serif;)"
        R"HTML(color:#d3dcec;background:linear-gradient(180deg,#1b2435,#141a27);border-bottom:1px solid rgba(255,255,255,.1);)"
        R"HTML(padding:9px 14px;text-align:center">Style preview — a GUI example, not a real synth (no sound). )HTML"
        R"HTML(Type a prompt and press Generate, or Load a .vstai, to make a working plugin.</div>)HTML";
    const int b = kit.indexOfIgnoreCase ("<body>");
    return b >= 0 ? (kit.substring (0, b + 6) + vstai::u8 (banner) + kit.substring (b + 6))
                  : (vstai::u8 (banner) + kit);
}

// Carry the user's generation choice (provider/model/effort/thinking) over to a
// document that replaces the current one. A loaded .vstai or gallery plugin
// stores none of these, so without this it would reset the dropdown to the
// struct defaults and the next Generate would silently use another model.
void VstaiAudioProcessor::keepGenerationSettings (VstaiDocument& incoming) const
{
    incoming.provider = document.provider;
    incoming.model    = document.model;
    incoming.effort   = document.effort;
    incoming.thinking = document.thinking;
}

void VstaiAudioProcessor::newPlugin()
{
    const auto provider = document.provider;   // keep the generation-settings choice
    const auto model    = document.model;
    const auto effort   = document.effort;
    const auto thinking = document.thinking;
    document = VstaiDocument{};
    previewOverrideHtml.clear();
    document.provider    = provider;
    document.model       = model;
    document.effort      = effort;
    document.thinking    = thinking;
    document.isInstrument = kIsSynth;
    engine.unload();                      // back to passthrough / silence
    notifyChanged();                      // editor reloads the blank starter GUI
}

bool VstaiAudioProcessor::saveDocument (const juce::File& file, juce::String& errorOut)
{
    return document.saveToFile (file, errorOut);
}

bool VstaiAudioProcessor::loadDocument (const juce::File& file, juce::String& errorOut)
{
    VstaiDocument loaded;
    if (! VstaiDocument::loadFromFile (file, loaded, errorOut))
        return false;
    keepGenerationSettings (loaded);   // the dropdown choice outlives the loaded file
    document = std::move (loaded);
    // Older files (or those saved before the prompt browser) have no timeline —
    // seed one entry so there's a baseline to branch from.
    if (document.revisions.empty() && document.hasPlugin())
        document.pushRevision ("Loaded " + file.getFileNameWithoutExtension());
    loadDocumentIntoEngine();
    notifyChanged();
    return true;
}

bool VstaiAudioProcessor::loadDocumentFromJson (const juce::String& json, juce::String& errorOut)
{
    if (json.trim().isEmpty()) { errorOut = "Empty document."; return false; }
    auto loaded = VstaiDocument::fromJsonString (json);
    if (! loaded.hasPlugin()) { errorOut = "Not a valid .vstai plugin (no DSP/GUI)."; return false; }
    keepGenerationSettings (loaded);
    document = std::move (loaded);
    if (document.revisions.empty() && document.hasPlugin())
        document.pushRevision ("Loaded from gallery");
    loadDocumentIntoEngine();
    notifyChanged();
    return true;
}

void VstaiAudioProcessor::getStateInformation (juce::MemoryBlock& destData)
{
    auto json = document.toJsonString();
    destData.replaceAll (json.toRawUTF8(), json.getNumBytesAsUTF8());
}

void VstaiAudioProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    auto json = juce::String::fromUTF8 (static_cast<const char*> (data), sizeInBytes);
    if (json.trim().isEmpty()) return;
    auto restored = VstaiDocument::fromJsonString (json);
    // Saved state written before the model dropdown was persisted carries no
    // model: keep the current choice instead of the struct default (Opus).
    const auto parsed = juce::JSON::parse (json);
    if (! (parsed.hasProperty ("model") && parsed.hasProperty ("provider")))
        keepGenerationSettings (restored);
    document = std::move (restored);
    loadDocumentIntoEngine();
    notifyChanged();
}

juce::AudioProcessorEditor* VstaiAudioProcessor::createEditor()
{
    // Exported / whitelabel build: only the product GUI, no authoring chrome, no exit.
    if (isLocked())
        return new LockedEditor (*this);
    if (vstai::appsettings::useWebShell())
        return new WebEditor (*this);
    return new VstaiAudioProcessorEditor (*this);
}

// JUCE plugin entry point
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter()
{
    return new VstaiAudioProcessor();
}

// ---------------------------------------------------------------------------
// VST3 factory hooks (see cmake/PatchJuce.cmake, RuntimeIdentity.h): the vendor and
// plugin name a DAW lists this bundle under. An exported plugin carries them in
// Resources/identity.json; a normal install has no such file and reports the
// compiled-in VibePlugin values. Read once, on the first factory call.
// ---------------------------------------------------------------------------
namespace
{
    struct FactoryIdentity { std::string vendor, name; };

    const FactoryIdentity& factoryIdentity()
    {
        static const FactoryIdentity id = []
        {
            FactoryIdentity out { JucePlugin_Manufacturer, JucePlugin_Name };
            const auto bundle = vstai::pluginexport::findOwnBundle();
            if (bundle != juce::File())
            {
                auto f = vstai::identity::fileIn (bundle);
                if (f.existsAsFile())
                {
                    const auto parsed = vstai::identity::parse (f.loadFileAsString());
                    if (parsed.vendor.isNotEmpty()) out.vendor = parsed.vendor.toStdString();
                    if (parsed.name.isNotEmpty())   out.name   = parsed.name.toStdString();
                }
            }
            return out;
        }();
        return id;
    }
}

const char* vstaiIdentityVendor() { return factoryIdentity().vendor.c_str(); }
const char* vstaiIdentityName()   { return factoryIdentity().name.c_str(); }
