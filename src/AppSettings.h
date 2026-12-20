// AppSettings.h
// =====================================================================
//  User-editable settings that persist across sessions, stored in a small
//  properties file in the user's app-data folder (written from the plugin's
//  "Keys…" dialog). These are runtime overrides on top of the compiled-in
//  Config.h / environment fallbacks in Settings.h:
//
//      dialog value  ->  Config.h  ->  environment variable
//
//  Keys are stored in clear text in this file (same trust model as a baked-in
//  Config.h key). Only the message thread touches it; build worker threads read
//  a snapshot taken before they start.
// =====================================================================

#pragma once

#include <juce_data_structures/juce_data_structures.h>
#include "Settings.h"
#include "StandardUi.h"
#include "Designs.h"
#include "UiLibs.h"
#include "DspLanguage.h"

namespace vstai::appsettings
{
    inline juce::PropertiesFile& file()
    {
        static juce::PropertiesFile instance ([]
        {
            juce::PropertiesFile::Options o;
            o.applicationName     = "VibePlugin";
            o.filenameSuffix      = "settings";
            o.folderName          = "VibePlugin";
            o.osxLibrarySubFolder = "Application Support";
            return o;
        }());
        return instance;
    }

    // ---- raw stored overrides (empty == "fall back to Config.h/env") --------
    inline juce::String rawAnthropicKey() { return file().getValue ("anthropicApiKey"); }
    inline juce::String rawOllamaUrl()    { return file().getValue ("ollamaBaseUrl"); }
    inline juce::String rawGlmKey()       { return file().getValue ("glmApiKey"); }
    inline juce::String rawGlmUrl()       { return file().getValue ("glmBaseUrl"); }
    inline juce::String rawStandardUi()   { return file().getValue ("standardUi"); }
    inline juce::String rawPublishUrl()   { return file().getValue ("publishUrl"); }
    // Default publish proxy (VibePlugin-server on Scaleway). Stored override wins.
    inline juce::String publishUrl()
    {
        auto v = rawPublishUrl();
        return v.isNotEmpty() ? v
            : juce::String ("https://nsvibepluginnuskhm4r-fct-cranky-khayyam.functions.fnc.fr-par.scw.cloud/");
    }

    // notarytool keychain-profile name used to auto-notarize exported plugins
    // (empty = don't notarize). See PluginExport.h / the Settings dialog.
    inline juce::String notaryProfile()                  { return file().getValue ("notaryProfile"); }
    inline void setNotaryProfile (const juce::String& v) { file().setValue ("notaryProfile", v); file().saveIfNeeded(); }

    // Vendor / company written into an exported .vst3 (what DAW browsers group it under,
    // e.g. "Liberty"). Remembered between exports; blank = keep "VibePlugin".
    inline juce::String exportVendor()                   { return file().getValue ("exportVendor"); }
    inline void setExportVendor (const juce::String& v)  { file().setValue ("exportVendor", v); file().saveIfNeeded(); }

    inline void setPublishUrl   (const juce::String& v) { file().setValue ("publishUrl", v); file().saveIfNeeded(); }
    inline void setOllamaUrl    (const juce::String& v) { file().setValue ("ollamaBaseUrl",   v); file().saveIfNeeded(); }
    inline void setGlmUrl       (const juce::String& v) { file().setValue ("glmBaseUrl",       v); file().saveIfNeeded(); }
    inline void setStandardUi   (const juce::String& v) { file().setValue ("standardUi",       v); file().saveIfNeeded(); }
    inline void resetStandardUi ()                      { file().removeValue ("standardUi");      file().saveIfNeeded(); }

    // API-key overrides: an empty value REMOVES the stored key (rather than
    // storing "") so the resolver falls back to Config.h/env — and so a user
    // can actually delete a key they pasted earlier. clear*Key() is the explicit
    // form for a "Delete key" button.
    inline void setAnthropicKey (const juce::String& v)
    {
        if (v.isEmpty()) file().removeValue ("anthropicApiKey");
        else             file().setValue    ("anthropicApiKey", v);
        file().saveIfNeeded();
    }
    inline void clearAnthropicKey () { setAnthropicKey ({}); }
    inline void setGlmKey (const juce::String& v)
    {
        if (v.isEmpty()) file().removeValue ("glmApiKey");
        else             file().setValue    ("glmApiKey", v);
        file().saveIfNeeded();
    }
    inline void clearGlmKey () { setGlmKey ({}); }

    // ---- resolved values (override, else Config.h/env) ----------------------
    inline juce::String anthropicKey()
    {
        auto v = rawAnthropicKey();
        return v.isNotEmpty() ? v : vstai::settings::apiKey();
    }

    inline juce::String ollamaBaseUrl()
    {
        auto v = rawOllamaUrl();
        return v.isNotEmpty() ? v : vstai::settings::ollamaBaseUrl();
    }

    inline juce::String glmKey()
    {
        auto v = rawGlmKey();
        return v.isNotEmpty() ? v : vstai::settings::glmApiKey();
    }

    inline juce::String glmBaseUrl()
    {
        auto v = rawGlmUrl();
        return v.isNotEmpty() ? v : vstai::settings::glmBaseUrl();
    }

    // ===== Design schools ===================================================
    //  The selected design provides the default component kit + the design
    //  language fed to the prompt. Built-in designs load from ui/designs/;
    //  imported "custom" designs are stored here as JSON (they have no file).

    inline juce::String selectedDesignId()
    {
        auto v = file().getValue ("designId");
        return v.isNotEmpty() ? v : juce::String ("pro-tool");
    }

    inline juce::Array<juce::var> customDesignArray()
    {
        auto parsed = juce::JSON::parse (file().getValue ("customDesigns"));
        if (auto* a = parsed.getArray()) return *a;
        return {};
    }

    inline juce::var findCustomDesign (const juce::String& id)
    {
        for (auto& v : customDesignArray())
            if (auto* o = v.getDynamicObject())
                if (o->getProperty ("id").toString() == id)
                    return v;
        return {};
    }

    // Kit HTML for any design id: a custom design's stored HTML, else the
    // built-in on-disk file (or baked minimal fallback).
    inline juce::String designKitHtml (const juce::String& id)
    {
        auto c = findCustomDesign (id);
        if (auto* o = c.getDynamicObject())
            return o->getProperty ("html").toString();
        return vstai::designs::builtinKitHtml (id);
    }

    inline vstai::designs::DesignMeta designMeta (const juce::String& id)
    {
        auto c = findCustomDesign (id);
        if (auto* o = c.getDynamicObject())
        {
            vstai::designs::DesignMeta m;
            m.id = id; m.builtin = false;
            m.name       = o->getProperty ("name").toString();
            m.blurb      = o->getProperty ("blurb").toString();
            m.principles = o->getProperty ("principles").toString();
            // The chrome palette lives only in the kit's header — pull it from the
            // stored HTML so imported designs re-skin the shell like built-ins do.
            m.theme      = vstai::designs::parseMeta (o->getProperty ("html").toString(), id).theme;
            if (m.name.isEmpty()) m.name = id;
            return m;
        }
        return vstai::designs::builtinMeta (id);
    }

    inline juce::String selectedDesignKitHtml()    { return designKitHtml (selectedDesignId()); }
    inline juce::String selectedDesignPrinciples() { return designMeta   (selectedDesignId()).principles; }
    inline juce::String selectedDesignName()       { return designMeta   (selectedDesignId()).name; }

    // Switching design clears any manual Standard-UI override so the chosen
    // design actually takes effect as the starter GUI / house style.
    inline void setSelectedDesignId (const juce::String& id)
    {
        file().setValue ("designId", id);
        file().removeValue ("standardUi");
        file().saveIfNeeded();
    }

    inline void upsertCustomDesign (const vstai::designs::DesignMeta& m, const juce::String& html)
    {
        juce::Array<juce::var> arr = customDesignArray();
        for (int i = arr.size(); --i >= 0;)
            if (auto* o = arr[i].getDynamicObject())
                if (o->getProperty ("id").toString() == m.id) arr.remove (i);
        auto* o = new juce::DynamicObject();
        o->setProperty ("id", m.id);
        o->setProperty ("name", m.name);
        o->setProperty ("blurb", m.blurb);
        o->setProperty ("principles", m.principles);
        o->setProperty ("html", html);
        arr.add (juce::var (o));
        file().setValue ("customDesigns", juce::JSON::toString (juce::var (arr)));
        file().saveIfNeeded();
    }

    inline void removeCustomDesign (const juce::String& id)
    {
        juce::Array<juce::var> arr = customDesignArray();
        for (int i = arr.size(); --i >= 0;)
            if (auto* o = arr[i].getDynamicObject())
                if (o->getProperty ("id").toString() == id) arr.remove (i);
        file().setValue ("customDesigns", juce::JSON::toString (juce::var (arr)));
        if (selectedDesignId() == id) setSelectedDesignId ("pro-tool");
        file().saveIfNeeded();
    }

    // The user's edited standard component kit, or — failing that — the selected
    // design's kit. Used as the starter GUI, the build-prompt house style, and
    // the Standard UI tab seed.
    inline juce::String standardUi()
    {
        auto v = rawStandardUi();
        return v.isNotEmpty() ? v : selectedDesignKitHtml();
    }

    // ===== UI library ======================================================
    //  Optional third-party widget library (webaudio-controls / jQuery Knob /
    //  NexusUI, see UiLibs.h) the model is told to build knobs and sliders with.
    //  Empty = the model hand-draws its controls (the default).
    inline juce::String selectedUiLibId()
    {
        const auto id = file().getValue ("uiLibId");
        return vstai::uilibs::find (id) != nullptr ? id : juce::String();
    }
    inline void setSelectedUiLibId (const juce::String& id)
    {
        file().setValue ("uiLibId", vstai::uilibs::find (id) != nullptr ? id : juce::String());
        file().saveIfNeeded();
    }

    // ===== DSP language ====================================================
    //  What the model writes a NEW plugin's DSP in: AssemblyScript (default) or
    //  Faust (see DspLanguage.h). An existing plugin keeps its own language - this
    //  only decides the language of a plugin that does not exist yet.
    inline juce::String dspLanguage()
    {
        return vstai::dsplang::normalise (file().getValue ("dspLanguage"));
    }
    inline void setDspLanguage (const juce::String& id)
    {
        file().setValue ("dspLanguage", vstai::dsplang::normalise (id));
        file().saveIfNeeded();
    }

    // ===== Build style ====================================================
    //  The "Use Settings design" checkbox next to Generate. ON by default: the
    //  design school chosen in Settings (Pro Tool unless changed) - its component
    //  kit + design language - is injected into the build prompt, so a prompt that
    //  does not describe a look still gets a striking tabbed GUI. The prompt tells
    //  the model to follow the user's own design description instead when there
    //  is one. OFF: no house style, the model designs the GUI freely.
    inline bool applyDesignStyle()           { return file().getBoolValue ("applyDesignStyle", true); }
    inline void setApplyDesignStyle (bool b) { file().setValue ("applyDesignStyle", b); file().saveIfNeeded(); }

    // The resolved design inputs for a generation. Empty when the checkbox is
    // off. Snapshot this on the message thread before a build worker starts.
    struct BuildStyle { juce::String kitHtml, designName, designPrinciples; };
    inline BuildStyle resolvedBuildStyle()
    {
        // The UI library (Settings -> UI library) rides in the same string as the design
        // principles, behind a marker Prompt.h splits on, so it works whether or not a
        // design school is applied and no prompt-builder signature changes.
        const auto libNotes = vstai::uilibs::promptNotes (selectedUiLibId());
        const juce::String lib = libNotes.isNotEmpty() ? juce::String (vstai::uilibs::promptMarker()) + libNotes
                                                       : juce::String();
        if (! applyDesignStyle())
            return { {}, {}, lib };
        return { standardUi(), selectedDesignName(), selectedDesignPrinciples() + lib };
    }

    // Which editor chrome to use: the new WebView shell (default) or the legacy
    // native JUCE editor (fallback). Toggle while the shell is reaching parity.
    inline bool useWebShell()           { return file().getBoolValue ("useWebShell", true); }
    inline void setUseWebShell (bool b) { file().setValue ("useWebShell", b); file().saveIfNeeded(); }

    // ---- VibePlugin Cloud credits (signed in via the Account… dialog) ----------
    inline juce::String cloudBaseUrl()
    {
        auto v = file().getValue ("cloudBaseUrl");
        return v.isNotEmpty() ? v : vstai::settings::cloudBaseUrl();
    }
    inline juce::String cloudCheckoutUrl() { return vstai::settings::cloudCheckoutUrl(); }

    inline juce::String cloudToken() { return file().getValue ("cloudToken"); }
    inline juce::String cloudEmail() { return file().getValue ("cloudEmail"); }
    inline bool isSignedIn()         { return cloudToken().isNotEmpty(); }

    inline void signIn (const juce::String& token, const juce::String& email)
    {
        file().setValue ("cloudToken", token);
        file().setValue ("cloudEmail", email);
        file().saveIfNeeded();
    }
    inline void signOut()
    {
        file().removeValue ("cloudToken");
        file().removeValue ("cloudEmail");
        file().saveIfNeeded();
    }

    // Which model catalog group the user wants: "cloud" (VibePlugin store tokens,
    // requires isSignedIn()) or "anthropic" (their own key, see anthropicKey()).
    // Defaults to whichever the user is already set up for, so this new preference
    // doesn't change behavior for existing users on first launch.
    inline juce::String generationSource()
    {
        auto v = file().getValue ("generationSource");
        if (v.isNotEmpty()) return v;
        return isSignedIn() ? "cloud" : "anthropic";
    }
    inline void setGenerationSource (const juce::String& v) { file().setValue ("generationSource", v); file().saveIfNeeded(); }

}
