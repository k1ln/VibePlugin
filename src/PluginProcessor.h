// PluginProcessor.h
#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <atomic>
#include <memory>
#include <set>
#include <vector>
#include "WasmEngine.h"
#include "MidiRouter.h"
#include "VstaiDocument.h"
#include "PresetController.h"

class AssemblyScriptCompiler;
class DspToolchain;

// Set per build target: 1 = instrument/synth, 0 = audio effect.
#ifndef VSTAI_IS_SYNTH
 #define VSTAI_IS_SYNTH 0
#endif

// A host-exposed automation parameter. The plugin pre-allocates a fixed pool of
// these (one per possible engine param) so the VST3 parameter set is stable across
// regenerations; each carries a 0..1 normalised value that the processor maps to a
// generated param's real range. The display name is updated live as plugins load
// (host support for live renames varies; the generic "Param N" is the fallback).
class VstaiHostParameter : public juce::AudioParameterFloat
{
public:
    explicit VstaiHostParameter (int idx)
        : juce::AudioParameterFloat (juce::ParameterID ("p" + juce::String (idx), 1),
                                     "Param " + juce::String (idx + 1),
                                     juce::NormalisableRange<float> (0.0f, 1.0f), 0.0f),
          fallbackName ("Param " + juce::String (idx + 1)) {}

    juce::String getName (int maximumStringLength) const override
    {
        return (dynamicName.isNotEmpty() ? dynamicName : fallbackName).substring (0, maximumStringLength);
    }

    juce::String dynamicName, fallbackName;   // dynamicName set on the message thread on load
};

class VstaiAudioProcessor : public juce::AudioProcessor
{
public:
    static constexpr bool kIsSynth = (VSTAI_IS_SYNTH != 0);

    VstaiAudioProcessor();
    ~VstaiAudioProcessor() override;

    // --- AudioProcessor ---------------------------------------------------
    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    bool isBusesLayoutSupported (const BusesLayout&) const override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override
    {
        // Whitelabel: an exported (locked) plugin reports its product name where the
        // host honours a runtime name (wrapper/window title). The plugin-list name
        // stays compile-time — see PluginExport.h.
        if (isLocked() && document.name.isNotEmpty() && document.name != "Untitled")
            return document.name;
        return kIsSynth ? "VibePlugin Synth" : "VibePlugin FX";
    }
    bool   acceptsMidi()  const override { return kIsSynth; }
    bool   producesMidi() const override { return false; }
    bool   isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 0.0; }

    int    getNumPrograms() override { return 1; }
    int    getCurrentProgram() override { return 0; }
    void   setCurrentProgram (int) override {}
    // Surface the loaded plugin's name as the (only) program name. Some hosts show
    // this in the wrapper title; the plugin-list name itself is fixed by VST3.
    const  juce::String getProgramName (int) override
    {
        return document.name.isNotEmpty() && document.name != "Untitled" ? document.name
                                                                         : getName();
    }
    void   changeProgramName (int, const juce::String&) override {}

    void getStateInformation (juce::MemoryBlock&) override;
    void setStateInformation (const void*, int) override;

    // --- VibePlugin API (called from the editor) -----------------------------

    // Generate/iterate a plugin from a prompt; reloads the engine on success.
    // `progress` is called on the message thread as the build moves through its
    // stages (generating / compiling / installing) so the UI can reflect them.
    using BuildDone     = std::function<void (bool ok, juce::String message)>;
    using BuildProgress = std::function<void (const juce::String& stage)>;
    // `images` are optional reference screenshots (base64 JPEG/PNG data, no data:
    // prefix) sent along with the prompt to vision-capable models (Anthropic, or
    // Cloud with a Claude model); other providers ignore them.
    void requestBuild (const juce::String& prompt, BuildProgress progress, BuildDone done,
                       const juce::StringArray& images = {});

    // Manual ("bring your own chatbot") path: the artifact was parsed from a
    // pasted chatbot reply rather than generated here. Compile it once (no AI
    // auto-fix — there is no model to ask) and install on success; on failure
    // `done` carries the compiler diagnostics so the user can paste them back
    // to their chatbot for a fix.
    void requestBuildFromArtifact (const juce::String& prompt, const juce::var& artifact,
                                   BuildProgress progress, BuildDone done);

    // Compile hand-edited source (no AI). On success the edited assembly/html
    // replace the document, the engine + GUI reload, and `done` reports ok with
    // empty diagnostics; on failure the live plugin is left untouched and `done`
    // carries the compiler output. `progress` mirrors requestBuild's stages.
    using RecompileDone = std::function<void (bool ok, juce::String diagnostics)>;
    void requestRecompile (const juce::String& assembly, const juce::String& html,
                           BuildProgress progress, RecompileDone done);

    // Stash hand-edited source into the document without compiling, so a
    // subsequent requestBuild ("Fix with AI") sends the user's current edits.
    void applyEditedSource (const juce::String& assembly, const juce::String& html);

    // Prompt browser: jump to a past revision by id, reloading engine + GUI.
    void restoreRevision (int id);

    // GUI param bridge.
    void setParamFromGui (int index, float value);
    float getParamValue (int index) const { return engine.getParam (index); }

    // Apply a factory/saved preset by its index into document.presets: sets every
    // param it names via setParamFromGui (so engine, document, host and any
    // listening GUI all pick it up through the existing param-change paths — no
    // separate propagation needed). No-op if index is out of range.
    void applyPreset (int presetIndex);

    // --- Sound browser ("Pro browser", see PresetController.h) -------------------------
    // Factory sounds (document.presets) and the user's own, with instrument type, tags and
    // favourites. The WebView bridge, the locked editor's sound bar and Export all go
    // through this; it is safe to call from any thread.
    vstai::presets::Controller& presetController() { return *presets_; }
    bool  hasDisplay() const               { return engine.hasDisplay(); }
    float getDisplayValue (int i) const    { return engine.getDisplay (i); }

    // GUI on-screen keyboard (synth builds). note = MIDI note number.
    void noteFromGui (int note, float velocity, bool on);

    // Native backstop for stuck notes: release every note the GUI still holds. Called
    // by the editor when the plugin window loses focus / is hidden / is destroyed,
    // because some WebViews (WKWebView under FL Studio on macOS) drop the
    // pointerup/keyup/blur that would otherwise fire the GUI-side allNotesOff. Only
    // GUI-held notes are released, so notes the host sequences over MIDI are untouched.
    void allNotesOffFromGui();

    // GUI sample upload, streamed through the bridge (begin -> data* -> end).
    // All called on the message thread from the resource provider.
    //   beginSampleUpload: start a transfer; returns the engine's sample capacity
    //                      (frames/channel, 0 if this plugin has no sample buffer)
    //                      so the GUI can clamp before sending.
    //   appendSampleData : append a decoded planar-f32 chunk.
    //   endSampleUpload  : push the staged PCM into the engine; returns "" on
    //                      success or a human-readable error.
    int          beginSampleUpload (int channels, int frames, double sampleRate);
    void         appendSampleData  (const void* bytes, size_t numBytes);
    juce::String endSampleUpload   ();

    bool isInstrument() const { return kIsSynth; }

    // Whitelabel / share lock: when true the plugin opens straight into the product
    // GUI (LockedEditor) with no authoring chrome and no way out. Set by a baked
    // creation in the bundle, by document.locked (rides through state), or by the
    // VSTAI_FORCE_LOCKED dev override (handled in maybeLoadBakedDocument).
    bool isLocked() const { return lockedFromBundle || document.locked; }

    // Export the current creation as a standalone, locked .vst3 at `destBundle`
    // (a copy of this bundle with the creation baked in + re-signed). Returns false
    // with a human-readable `errorOut` on failure. Safe to call off the message
    // thread (pure file/process work).
    bool exportToBundle (const juce::File& destBundle, const juce::String& productName,
                         std::function<void(const juce::String&)> progress, juce::String& messageOut);

    // Export the loaded creation as a WebCLAP bundle (.wclap.tar.gz, see WebClapExport.h).
    // Compiles, so call it off the message thread.
    bool exportWebClap (const juce::File& dest, juce::String& messageOut);

    // Reset to the blank starter plugin (keeps the model/effort choice).
    void newPlugin();
    void keepGenerationSettings (VstaiDocument& incoming) const;

    // Generation settings, driven by the editor dropdowns and persisted.
    void         setGenerationProvider (const juce::String& p) { document.provider = p; }
    void         setGenerationModel    (const juce::String& m) { document.model  = m; }
    void         setGenerationEffort   (const juce::String& e) { document.effort = e; }
    void         setGenerationThinking (bool b)                { document.thinking = b; }
    juce::String getGenerationProvider() const { return document.provider; }
    juce::String getGenerationModel()    const { return document.model; }
    juce::String getGenerationEffort()   const { return document.effort; }
    bool         getGenerationThinking() const { return document.thinking; }

    // Rename the current creation (Publish / Export naming). Bakes the name into
    // the document so the saved / published artifact carries it, then notifies the
    // editor + host so the new name shows immediately.
    void setDocumentName (const juce::String& n) { document.name = n; notifyChanged(); }

    // Save/load .vstai to/from disk.
    bool saveDocument (const juce::File&, juce::String& errorOut);
    bool loadDocument (const juce::File&, juce::String& errorOut);
    // Load a plugin straight from a .vstai JSON string (used by the in-editor
    // gallery browser, which downloads the document rather than reading a file).
    bool loadDocumentFromJson (const juce::String& json, juce::String& errorOut);

    const VstaiDocument& getDocument() const { return document; }
    juce::String getDisplayHtml() const;     // current GUI, or the default starter GUI

    // Show `html` (e.g. a Settings -> UI library example) in the preview while no plugin
    // is loaded, instead of the standard kit. Not persisted; empty clears it.
    void setPreviewOverrideHtml (const juce::String& html) { previewOverrideHtml = html; }

    // Editor subscribes to be notified when the plugin (html/wasm) changes.
    std::function<void()> onDocumentChanged;

    // Editor subscribes to receive GLM reasoning as it streams (called on the
    // message thread, one chunk at a time). Empty when no editor is listening.
    std::function<void (const juce::String&)> onThinkingDelta;

    // Build progress is processor-owned, so a reopened editor can resync: the AI
    // build keeps running on the processor even while no editor is attached.
    std::function<void()> onBuildStateChanged;        // fired on the message thread

    // GUI right-clicked a control: the editor shows the DAW's menu for that param.
    // Set/cleared by the editor; invoked on the message thread.
    std::function<void (int)> onParamContextMenu;
    void requestParamContextMenu (int index)
    {
        juce::MessageManager::callAsync ([this, alive = alive, index]
        {
            if (alive->load() && onParamContextMenu) onParamContextMenu (index);
        });
    }
    juce::AudioProcessorParameter* getHostParameterFor (int index) const
    {
        return (index >= 0 && index < (int) hostParams.size() && hostActive[index])
                   ? static_cast<juce::AudioProcessorParameter*> (hostParams[(size_t) index]) : nullptr;
    }
    bool         isBuilding()   const { return building.load(); }
    juce::String getBuildStage() const { return buildStage; }

private:
    // Bus layout for this build (effect = in+out, synth = out only). A static
    // member so it can name the protected BusesProperties type.
    static BusesProperties makeBuses();

    void loadDocumentIntoEngine();           // (re)instantiate wasm + apply params
    void notifyChanged();
    void maybeLoadBakedDocument();           // ctor: load a baked creation -> locked mode

    // ---- host automation -------------------------------------------------
    void setupHostParameters();              // ctor: create the fixed pool
    void syncHostParameters();               // on load: ranges/names/values from document.params
    void pushHostParamsToEngine();           // processBlock: host automation -> engine
    float normToActual (int i, float norm)  const { return hostMin[i] + norm * (hostMax[i] - hostMin[i]); }
    float actualToNorm (int i, float value) const
    {
        const float r = hostMax[i] - hostMin[i];
        return r != 0.0f ? juce::jlimit (0.0f, 1.0f, (value - hostMin[i]) / r) : 0.0f;
    }

    // GUI drags reach the host as proper begin/perform/end edits. A host that gets a
    // value change with no gesture (Bitwig, notably) may ignore it and later push its
    // own stored value back - the "settings revert when I reopen the editor" bug - and
    // cannot record the move as automation either. A gesture opens on the first GUI
    // write to a param and closes once it has been quiet for a moment.
    struct GestureIdleTimer : juce::Timer
    {
        std::function<void()> onIdleCheck;
        void timerCallback() override { if (onIdleCheck) onIdleCheck(); }
    };
    void notifyHostFromGui (int index, float norm);
    void closeIdleGestures (bool all);
    GestureIdleTimer gestureTimer;
    bool             gestureOpen[vstai::kMaxParams] = { false };
    juce::uint32     gestureLastMs[vstai::kMaxParams] = { 0 };

    std::vector<VstaiHostParameter*> hostParams;       // pool; owned by the AudioProcessor base
    float hostMin[vstai::kMaxParams] = { 0 };
    float hostMax[vstai::kMaxParams];                  // initialised to 1 in setupHostParameters
    bool  hostActive[vstai::kMaxParams] = { false };   // which engine indices carry real metadata

    WasmEngine    engine;
    VstaiDocument document;

    std::unique_ptr<vstai::presets::Controller> presets_;   // the sound browser (created in the constructor)
    juce::String  previewOverrideHtml;     // see setPreviewOverrideHtml()
    bool          lockedFromBundle = false;   // a baked creation / force-lock was found
    std::shared_ptr<DspToolchain>           toolchain; // both DSP compilers (AssemblyScript + Faust), picked by language
    std::shared_ptr<AssemblyScriptCompiler> compiler;  // == toolchain->assemblyScript (WebCLAP export)

    double currentSampleRate = 44100.0;
    int    currentBlockSize  = 512;
    int    maxFixAttempts    = 3;

    // Notes injected by the GUI keyboard, drained on the audio thread.
    std::vector<WasmEngine::NoteEvent> guiNotes;
    juce::SpinLock                     guiNotesLock;
    // MIDI note numbers currently held down via the GUI keyboard (guiNotesLock).
    // Used by allNotesOffFromGui() to release exactly what the GUI turned on.
    std::set<int>                      guiHeldNotes;

    // Audio-thread MIDI → engine events (sample offsets, sustain pedal), and the
    // per-block scratch it fills — members so processBlock doesn't allocate.
    MidiRouter                            midiRouter;
    std::vector<WasmEngine::NoteEvent>    blockGuiNotes, blockNotes;
    std::vector<WasmEngine::ControlEvent> blockControls;

    // In-flight GUI sample upload (message thread only; reassembled before the
    // single engine.loadSample() call on `end`).
    juce::MemoryBlock sampleStaging;
    int    sampleUpChannels = 0;
    int    sampleUpFrames   = 0;
    double sampleUpRate     = 44100.0;

    // Keeps in-flight build threads from touching a destroyed processor.
    std::shared_ptr<std::atomic<bool>> alive { std::make_shared<std::atomic<bool>> (true) };

    // Whether an AI build is in flight, plus its latest progress label. Owned by
    // the processor so the busy UI survives the editor being closed and reopened.
    std::atomic<bool> building { false };
    juce::String      buildStage;        // written only on the message thread

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (VstaiAudioProcessor)
};
