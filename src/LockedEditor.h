// LockedEditor.h
// =====================================================================
//  The product-only editor for an exported / whitelabel plugin. When a creation
//  is locked (a baked Resources/baked.vstai, document.locked, or VSTAI_FORCE_LOCKED)
//  the processor opens this instead of the authoring shell.
//
//  It is a single WebBrowserComponent that serves *only* the generated GUI
//  full-window, wired to the host through the same fetch bridge the authoring
//  editor injects (BridgeShim.h). There is deliberately no shell.html, no Monaco,
//  no dialogs, and no JUCE native-integration backend — nothing to escape to.
// =====================================================================

#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_extra/juce_gui_extra.h>
#include <memory>
#include <optional>
#include "PluginProcessor.h"
#include "MacKeyUpMonitor.h"

class LockedEditor : public juce::AudioProcessorEditor,
                     private juce::Timer,
                     private juce::FocusChangeListener
{
public:
    explicit LockedEditor (VstaiAudioProcessor&);
    ~LockedEditor() override;

    void resized() override;
    void paint (juce::Graphics&) override;
    void visibilityChanged() override;

    // Native stuck-note backstop: flush GUI-held notes whenever the product UI loses
    // focus (clicked into the DAW / another plugin), independent of any WebView event.
    void globalFocusChanged (juce::Component* focused) override;

private:
    void releaseGuiNotes();            // flush GUI-held notes if this is a synth build

    // Serves the product GUI (with the bridge shim) and the /__vstai/* fetch bridge.
    std::optional<juce::WebBrowserComponent::Resource> provideResource (const juce::String& url);

    void timerCallback() override;     // push host-automation changes into the GUI
    void reflectParamsToGui();

    VstaiAudioProcessor& processor;
    std::unique_ptr<juce::WebBrowserComponent> web;

    // A minimal preset menu, the one piece of native chrome this "nothing to escape
    // to" editor allows — it's product surface (like a hardware synth's preset
    // knob), not an authoring escape hatch. Only created when the baked document
    // actually carries presets, so a plugin without any looks exactly as before.
    // Always shown: ‹ sound name › + the browser drawer (ui/preset-browser.js, injected
    // into the GUI). The buttons just post a message into the page; the name follows
    // whatever the browser (or a prev/next press) last loaded.
    static constexpr int kPresetBarHeight = 28;
    static constexpr int kResizeStripHeight = 14;
    juce::TextButton prevButton, nameButton, nextButton, saveButton;
    juce::String shownPresetName;
    int nameTick = 0;
    void sendBrowserAction (const char* action);

#if JUCE_MAC
    // FL Studio (macOS) receives keyUp NSEvents but doesn't forward them to the
    // WKWebView, latching GUI keyboard notes. This watches the host process's
    // keyups and re-injects them into the page (see MacKeyUpMonitor.h).
    std::unique_ptr<MacKeyUpMonitor> keyUpMonitor;
#endif

    // Mirror host-automation param values into the on-screen controls, sending only
    // what changed since last poll. The sentinel forces a full resync after load.
    float lastSentParam[vstai::kMaxParams];
    float lastSentDisplay[vstai::kDisplaySlots];
    void  reflectDisplayToGui();
    bool  pageReady { false };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LockedEditor)
};
