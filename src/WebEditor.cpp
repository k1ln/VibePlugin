// WebEditor.cpp  — see WebEditor.h for the design overview.
#include "WebEditor.h"
#include "DevLog.h"
#include "BridgeProtocol.h"
#include "BridgeShim.h"
#include "AppSettings.h"
#include "PluginExport.h"
#include "WebAssets.h"
#include "WebClapExport.h"
#include "Prompt.h"
#include "LlmClient.h"
#include "Planner.h"
#include "AccountPanel.h"
#include "Utf8.h"

using juce::var;
using VarArray = juce::Array<juce::var>;
using Completion = juce::WebBrowserComponent::NativeFunctionCompletion;

namespace
{
    // The GUI bridge shim + withBridge + toBytes now live in BridgeShim.h so the
    // locked product editor (LockedEditor) injects byte-identical JS. Bring the two
    // we use here into scope so the rest of this file reads unchanged.
    using vstai::shim::toBytes;
    using vstai::shim::withBridge;

    // {ok, message} result object returned to a JS promise.
    var result (bool ok, const juce::String& message)
    {
        auto* o = new juce::DynamicObject();
        o->setProperty ("ok", ok);
        o->setProperty ("message", message);
        return var (o);
    }

    var modelEntry (const char* provider, const char* id, const juce::String& label, const char* group)
    {
        auto* o = new juce::DynamicObject();
        o->setProperty ("provider", juce::String::fromUTF8 (provider));
        o->setProperty ("id",       juce::String::fromUTF8 (id));
        o->setProperty ("label",    label);   // labels contain "·" — wrap them in vstai::u8()
        o->setProperty ("group",    juce::String::fromUTF8 (group));
        return var (o);
    }

    // The selectable model catalogue (mirrors the legacy rebuildModelBox), plus any
    // locally-discovered Ollama models appended at the end.
    var modelCatalog (const juce::StringArray& ollama)
    {
        juce::Array<var> a;
        a.add (modelEntry ("anthropic", "claude-fable-5-1",  vstai::u8 ("Fable 5.1 (most capable, 2\xC3\x97 price)"), "Anthropic (your key)"));
        a.add (modelEntry ("anthropic", "claude-opus-5-5",   "Opus 5.5 (best value)",  "Anthropic (your key)"));
        a.add (modelEntry ("anthropic", "claude-sonnet-5-5", "Sonnet 5.5 (cheaper)",   "Anthropic (your key)"));
        a.add (modelEntry ("anthropic", "claude-haiku-5-5",  "Haiku 5.5 (cheapest)",   "Anthropic (your key)"));
        // GLM / Z.ai and local Ollama models are temporarily hidden from the dropdown
        // (Anthropic-only for now). The backend still supports them — re-add to restore.
        // a.add (modelEntry ("glm", "glm-5.2", "GLM-5.2", "GLM / Z.ai (your key)"));
        // a.add (modelEntry ("glm", "glm-4.6", "GLM-4.6", "GLM / Z.ai (your key)"));
        // a.add (modelEntry ("cloud", "glm-5.2",           "Cloud · GLM-5.2 (cheapest)", "VibePlugin Cloud (credits)"));
        a.add (modelEntry ("cloud", "claude-haiku-5-5",  vstai::u8 ("Cloud · Haiku 5.5"),          "VibePlugin Cloud (credits)"));
        a.add (modelEntry ("cloud", "claude-sonnet-5-5", vstai::u8 ("Cloud · Sonnet 5.5"),         "VibePlugin Cloud (credits)"));
        a.add (modelEntry ("cloud", "claude-opus-5-5",   vstai::u8 ("Cloud · Opus 5.5 (best)"),    "VibePlugin Cloud (credits)"));
        // for (const auto& m : ollama)
        // {
        //     auto* o = new juce::DynamicObject();
        //     o->setProperty ("provider", "ollama");
        //     o->setProperty ("id", m);
        //     o->setProperty ("label", m);
        //     o->setProperty ("group", "Ollama (local, no key)");
        //     a.add (var (o));
        // }
        juce::ignoreUnused (ollama);
        return a;
    }

    juce::String argStr (const VarArray& args, int i)
    {
        return i < args.size() ? args[i].toString() : juce::String();
    }

    // The language the editor is working in: a plugin keeps the one it was made in; with
    // nothing built yet it is the Settings choice (what the next Generate will use).
    juce::String effectiveLanguage (const VstaiDocument& d)
    {
        return (d.assembly.isNotEmpty() || ! d.wasm.empty()) ? vstai::dsplang::normalise (d.language)
                                                             : vstai::appsettings::dspLanguage();
    }
}

WebEditor::WebEditor (VstaiAudioProcessor& p)
    : AudioProcessorEditor (&p), processor (p)
{
    cacheToken = juce::String ((juce::int64) juce::Time::currentTimeMillis());
    juce::Component::SafePointer<WebEditor> safe (this);

    auto options = juce::WebBrowserComponent::Options{}
        .withNativeIntegrationEnabled()
        .withKeepPageLoadedWhenBrowserIsHidden()
        // Windows needs BOTH of the following, or the GUI renders an Internet
        // Explorer error page instead of the SPA:
        //
        //  - withBackend(webview2): JUCE's Backend::defaultBackend means *IE* on
        //    Windows, and createAndInitPlatformDependentPart only builds a WebView2
        //    when the backend is explicitly webview2 — otherwise it silently falls
        //    back to Win32WebView. IE cannot serve a resource provider, so the
        //    navigation is simply cancelled. Compiling with NEEDS_WEBVIEW2 is not
        //    enough; the backend has to be requested at runtime too.
        //  - withUserDataFolder: WebView2 otherwise puts its user-data folder next
        //    to the *host* exe, and DAWs live under C:\Program Files, which isn't
        //    user-writable — the environment then fails to create. JUCE documents
        //    this as a plugin-specific gotcha.
       #if JUCE_WINDOWS
        .withBackend (juce::WebBrowserComponent::Options::Backend::webview2)
        .withWinWebView2Options (juce::WebBrowserComponent::Options::WinWebView2{}
            .withUserDataFolder (juce::File::getSpecialLocation (juce::File::tempDirectory)))
       #endif
        .withResourceProvider ([safe] (const auto& url) -> std::optional<juce::WebBrowserComponent::Resource>
        {
            if (safe == nullptr) return std::nullopt;
            return safe->provideResource (url);
        })
        // ---- read-only / quick state ------------------------------------
        .withNativeFunction ("getState", [safe] (const VarArray&, Completion complete)
        {
            complete (safe != nullptr ? safe->currentState() : var());
        })
        // The exact document /preview serves, handed over the native-integration
        // channel instead of the resource provider. The shell uses it to render the
        // GUI inline (iframe srcdoc) on WebViews that won't load our custom URL
        // scheme in a subframe — see reloadPreview() in ui/shell.js. Native
        // integration is a different mechanism from the resource provider and is
        // provably working by the time the SPA can call this, so it is the fallback
        // that cannot itself be blocked by the same bug.
        .withNativeFunction ("getPreviewHtml", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (var()); return; }
            complete (var (withBridge (safe->processor.getDisplayHtml(),
                                       vstai::shim::restoredValuesJson (safe->processor))));
        })
        // The SPA calls this once its JUCE bridge (window.__JUCE__.backend) is up;
        // until then C++ must not emit events (they'd hit an undefined backend).
        .withNativeFunction ("ready", [safe] (const VarArray&, Completion complete)
        {
            // Logged because it's the last line of the SPA's init(): seeing it
            // confirms the whole shell.js ran (imports + Monaco + bridge are OK).
            VSTAI_LOG ("WebEditor: SPA bridge ready");
            if (safe != nullptr) safe->pageReady = true;
            complete (safe != nullptr ? safe->currentState() : var());
        })
        .withNativeFunction ("setModel", [safe] (const VarArray& a, Completion complete)
        {
            if (safe != nullptr)
            {
                safe->processor.setGenerationProvider (argStr (a, 0));
                safe->processor.setGenerationModel    (argStr (a, 1));
            }
            complete (safe != nullptr ? safe->currentState() : var());
        })
        .withNativeFunction ("setGenerationSource", [safe] (const VarArray& a, Completion complete)
        {
            if (safe != nullptr)
            {
                const auto src = argStr (a, 0);
                vstai::appsettings::setGenerationSource (src);
                // Auto-pick the first model in the newly active group so a stale
                // cross-mode provider/model pair never lingers after switching.
                const auto cat = modelCatalog (safe->ollamaModels);
                if (auto* arr = cat.getArray())
                for (const auto& m : *arr)
                {
                    if (auto* mo = m.getDynamicObject())
                    {
                        if (mo->getProperty ("provider").toString() == src)
                        {
                            safe->processor.setGenerationProvider (src);
                            safe->processor.setGenerationModel (mo->getProperty ("id").toString());
                            break;
                        }
                    }
                }
            }
            complete (safe != nullptr ? safe->currentState() : var());
        })
        .withNativeFunction ("setEffort", [safe] (const VarArray& a, Completion complete)
        {
            if (safe != nullptr) safe->processor.setGenerationEffort (argStr (a, 0));
            complete (var());
        })
        // The "Use Settings design" checkbox next to Generate. On: the build
        // prompt carries the Settings design school (kit + language). Off: no
        // house style at all — the model designs the GUI freely.
        .withNativeFunction ("setApplyDesignStyle", [safe] (const VarArray& a, Completion complete)
        {
            vstai::appsettings::setApplyDesignStyle (a.size() > 0 && (bool) a[0]);
            complete (safe != nullptr ? safe->currentState() : var());
        })
        .withNativeFunction ("setThinking", [safe] (const VarArray& a, Completion complete)
        {
            if (safe != nullptr) safe->processor.setGenerationThinking (a.size() > 0 && (bool) a[0]);
            complete (var());
        })
        // Load a factory/saved preset by index into document.presets. Just sets
        // params through the normal GUI-param path — the existing per-frame
        // reflectParamsToGui() timer picks up the change and pushes it into the
        // /preview iframe, so no extra propagation is needed here.
        .withNativeFunction ("applyPreset", [safe] (const VarArray& a, Completion complete)
        {
            if (safe != nullptr) safe->processor.applyPreset (argStr (a, 0).getIntValue());
            complete (var());
        })
        // ---- generation -------------------------------------------------
        .withNativeFunction ("generate", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            const auto prompt = argStr (a, 0).trim();
            if (prompt.isEmpty()) { complete (result (false, "Type a prompt first.")); return; }

            // Optional reference screenshots: a JSON array of base64 strings.
            juce::StringArray images;
            // Keep the parsed var alive: it owns the array, so a pointer taken from a
            // temporary dangles before the loop runs and the images silently vanish.
            const juce::var imagesJson = juce::JSON::parse (argStr (a, 1));
            if (const auto* arr = imagesJson.getArray())
                for (const auto& v : *arr)
                    if (v.toString().isNotEmpty()) images.add (v.toString());
            if (argStr (a, 1).length() > 2)
                VSTAI_LOG ("generate: " + juce::String (images.size()) + " reference image(s) received from the editor ("
                           + juce::String (argStr (a, 1).length() / 1024) + " KB)");

            safe->processor.requestBuild (prompt,
                [safe] (const juce::String& stage) { if (safe) safe->emitEvent ("stage", stage); },
                [safe, complete] (bool ok, juce::String message) { complete (result (ok, message)); },
                images);
        })
        // Pre-check for a big request: Opus splits it into ordered build steps (see
        // Planner.h). Runs off the message thread; any failure resolves as
        // { ok:false } and the editor then generates the request as a single prompt.
        .withNativeFunction ("planPrompt", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            const auto prompt  = argStr (a, 0).trim();
            const bool isSynth = safe->processor.isInstrument();
            const bool force   = argStr (a, 1) == "1";   // a step already failed on the output budget
            const auto& doc    = safe->processor.getDocument();
            const auto provider = doc.provider.isNotEmpty() ? LlmClient::providerFromString (doc.provider)
                                                            : LlmClient::providerForModel (doc.model);
            const auto cloudUrl   = vstai::appsettings::cloudBaseUrl();
            const auto cloudToken = vstai::appsettings::cloudToken();
            const auto anthropicKey = vstai::appsettings::anthropicKey();

            const bool viaCloud     = provider == LlmClient::Provider::cloud && cloudToken.isNotEmpty();
            const bool viaAnthropic = provider == LlmClient::Provider::anthropic && anthropicKey.isNotEmpty();
            if (prompt.isEmpty() || (! viaCloud && ! viaAnthropic))
            {
                complete (result (false, "planning not available for this provider"));
                return;
            }

            juce::Component::SafePointer<WebEditor> s2 (safe);
            std::thread ([s2, complete, prompt, isSynth, force, viaCloud, cloudUrl, cloudToken, anthropicKey]() mutable
            {
                auto plan = viaCloud ? vstai::planner::planViaCloud (cloudUrl, cloudToken, prompt, isSynth, force)
                                     : vstai::planner::planViaAnthropic (anthropicKey, prompt, isSynth, force);
                juce::MessageManager::callAsync ([s2, complete, plan]() mutable
                {
                    if (s2 == nullptr) return;
                    auto* o = new juce::DynamicObject();
                    o->setProperty ("ok",      plan.ok);
                    o->setProperty ("split",   plan.split);
                    o->setProperty ("reason",  plan.reason);
                    o->setProperty ("message", plan.error);
                    o->setProperty ("credits", plan.credits);
                    juce::Array<var> steps;
                    for (int i = 0; i < plan.prompts.size(); ++i)
                    {
                        auto* st = new juce::DynamicObject();
                        st->setProperty ("title",  plan.titles[i]);
                        st->setProperty ("prompt", plan.prompts[i]);
                        steps.add (var (st));
                    }
                    o->setProperty ("steps", var (steps));
                    complete (var (o));
                });
            }).detach();
        })
        .withNativeFunction ("buildManualPrompt", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (var()); return; }
            const auto& d = safe->processor.getDocument();
            const auto style = vstai::appsettings::resolvedBuildStyle();
            complete (vstai::buildManualPrompt (argStr (a, 0), d.assembly, d.html,
                                                safe->processor.isInstrument(),
                                                style.designName,
                                                style.designPrinciples,
                                                effectiveLanguage (d)));
        })
        // Short follow-up prompt for iterating in the SAME chat (no re-paste of the
        // system rules or current code — the chat already holds them).
        .withNativeFunction ("buildManualUpdatePrompt", [safe] (const VarArray& a, Completion complete)
        {
            complete (vstai::buildManualUpdatePrompt (argStr (a, 0),
                          safe != nullptr ? effectiveLanguage (safe->processor.getDocument()) : juce::String()));
        })
        // Publish the compiled plugin to the configured web catalogue. Prompts for a
        // name, bakes it into the document, then POSTs the .vstai JSON (html + wasm +
        // params) to <publishUrl>/api/publish; the server serves a browser player that
        // runs the WASM DSP live.
        .withNativeFunction ("publish", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            const auto base = vstai::appsettings::publishUrl().trim();
            if (base.isEmpty()) { complete (result (false, vstai::u8 ("Set a Publish server URL first — open Keys…"))); return; }
            if (! safe->processor.getDocument().hasPlugin())
            { complete (result (false, "Generate or compile a plugin first.")); return; }

            // Ask for the name to publish under (defaults to the current name). The
            // chosen name is baked into the document so the catalogue entry carries it.
            const auto current = safe->processor.getDocument().name;
            auto* aw = new juce::AlertWindow ("Publish to the catalogue",
                vstai::u8 ("Name this creation — it's how players will find it in the web catalogue."),
                juce::MessageBoxIconType::NoIcon);
            aw->addTextEditor ("name", current == "Untitled" ? juce::String() : current, "Name");
            aw->addButton ("Publish", 1, juce::KeyPress (juce::KeyPress::returnKey));
            aw->addButton ("Cancel",  0, juce::KeyPress (juce::KeyPress::escapeKey));
            aw->enterModalState (true, juce::ModalCallbackFunction::create ([safe, aw, complete, base] (int r)
            {
                // If the editor is gone the WebView bridge behind `complete` is dead too,
                // and `aw` is being torn down with us — bail before touching either.
                if (safe == nullptr) return;
                if (r != 1) { complete (result (false, "Cancelled.")); return; }
                const auto name = aw->getTextEditorContents ("name").trim();
                if (name.isEmpty()) { complete (result (false, "Give it a name first.")); return; }

                safe->processor.setDocumentName (name);
                // Ship only the current plugin: the undo history (every revision carries its own
                // wasm + html) easily blows past the proxy's ~6 MB request limit, and would
                // publish earlier prompts and drafts too.
                auto docVar = safe->processor.getDocument().toVar();
                if (auto* o = docVar.getDynamicObject())
                {
                    o->removeProperty ("revisions");
                    o->setProperty ("activeRevision", 0);
                }
                const juce::String payload = juce::JSON::toString (docVar, false);
                if (payload.getNumBytesAsUTF8() > 5500000)
                { complete (result (false, vstai::u8 ("Too large to publish (over 5.5 MB) — the proxy's request limit is 6 MB."))); return; }
                juce::Component::SafePointer<WebEditor> s2 (safe);
                std::thread ([s2, base, payload, name, complete]() mutable
                {
                    juce::String endpoint = base;
                    while (endpoint.endsWithChar ('/')) endpoint = endpoint.dropLastCharacters (1);
                    endpoint += "/api/publish";

                    int status = 0; juce::String resp;
                    auto opts = juce::URL::InputStreamOptions (juce::URL::ParameterHandling::inPostData)
                                    .withExtraHeaders ("Content-Type: application/json")
                                    .withConnectionTimeoutMs (90000)   // the proxy makes several GitHub calls
                                    .withStatusCode (&status);
                    if (auto in = juce::URL (endpoint).withPOSTData (payload).createInputStream (opts))
                        resp = in->readEntireStreamAsString();

                    const bool ok = (status >= 200 && status < 300);
                    juce::String link, serverError;
                    const juce::var respJson = juce::JSON::parse (resp);
                    if (auto* o = respJson.getDynamicObject())
                    {
                        link = o->getProperty ("url").toString();
                        serverError = o->getProperty ("error").toString();
                    }

                    juce::MessageManager::callAsync ([s2, complete, ok, name, status, link, serverError, base]() mutable
                    {
                        if (s2 == nullptr) return;
                        // On success, open the PR so the submitter can track review/publish status.
                        if (ok && link.isNotEmpty()) juce::URL (link).launchInDefaultBrowser();
                        complete (result (ok,
                            ok ? (vstai::u8 ("Submitted “") + name + vstai::u8 ("” — it will be tested & reviewed before publishing.")
                                  + (link.isNotEmpty() ? " Tracking the PR in your browser." : juce::String()))
                               : (status == 0
                                    ? ("Publish failed: no response from " + base + " (offline, or timed out).")
                                    : ("Publish failed (HTTP " + juce::String (status) + ")"
                                       + (serverError.isNotEmpty() ? ": " + serverError : juce::String())))));
                    });
                }).detach();
            }), true);
            safe->trackDialog (aw);
        })
        .withNativeFunction ("manualFixPrompt", [safe] (const VarArray& a, Completion complete)
        {
            // Fix request to paste back into the chatbot: the failed DSP source + the
            // compiler diagnostics, in the same fenced-block reply format.
            complete (vstai::buildManualFixPrompt (argStr (a, 0), argStr (a, 1),
                          safe != nullptr ? effectiveLanguage (safe->processor.getDocument()) : juce::String()));
        })
        .withNativeFunction ("applyManualReply", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            juce::var artifact; juce::String err;
            if (! vstai::parseManualReply (argStr (a, 0), artifact, err)) { complete (result (false, err)); return; }

            safe->processor.requestBuildFromArtifact (argStr (a, 1), artifact,
                [safe] (const juce::String& stage) { if (safe) safe->emitEvent ("stage", stage); },
                [safe, complete] (bool ok, juce::String message) { complete (result (ok, message)); });
        })
        .withNativeFunction ("applyManualParts", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            const auto asmSrc  = argStr (a, 0).trim();
            const auto htmlSrc = argStr (a, 1).trim();
            const auto jsonSrc = argStr (a, 2).trim();
            const auto prompt  = argStr (a, 3);
            if (asmSrc.isEmpty()) { complete (result (false, "Paste the DSP code first.")); return; }

            // Optional params/explanation from the pasted JSON block (either the
            // {params,explanation} object or a bare params array).
            juce::var params; juce::String explanation;
            if (jsonSrc.isNotEmpty())
            {
                const auto meta = juce::JSON::parse (jsonSrc);
                if (auto* mo = meta.getDynamicObject())
                {
                    params      = mo->getProperty ("params");
                    explanation = mo->getProperty ("explanation").toString();
                }
                else if (meta.isArray()) { params = meta; }
            }

            auto* o = new juce::DynamicObject();
            o->setProperty ("assembly", asmSrc);
            o->setProperty ("html", htmlSrc);
            o->setProperty ("params", params.isArray() ? params : juce::var (juce::Array<juce::var>()));
            o->setProperty ("explanation", explanation.isNotEmpty() ? explanation
                                                                    : juce::String ("Built from pasted parts."));
            safe->processor.requestBuildFromArtifact (prompt, juce::var (o),
                [safe] (const juce::String& stage) { if (safe) safe->emitEvent ("stage", stage); },
                [safe, complete] (bool ok, juce::String message) { complete (result (ok, message)); });
        })
        .withNativeFunction ("newDoc", [safe] (const VarArray&, Completion complete)
        {
            if (safe != nullptr) safe->processor.newPlugin();
            complete (safe != nullptr ? safe->currentState() : var());
        })
        // ---- code tabs --------------------------------------------------
        .withNativeFunction ("compile", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            const auto asmSrc = argStr (a, 0), htmlSrc = argStr (a, 1);
            if (asmSrc.trim().isEmpty()) { complete (result (false, "The DSP (AssemblyScript) tab is empty.")); return; }

            safe->processor.requestRecompile (asmSrc, htmlSrc,
                [safe] (const juce::String& stage) { if (safe) safe->emitEvent ("stage", stage); },
                [safe, complete] (bool ok, juce::String diagnostics)
                {
                    complete (result (ok, ok ? juce::String ("Compiled successfully.") : diagnostics));
                });
        })
        .withNativeFunction ("fixWithAI", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            const auto asmSrc = argStr (a, 0), htmlSrc = argStr (a, 1);
            if (asmSrc.trim().isEmpty()) { complete (result (false, "Write or generate some DSP first.")); return; }

            safe->processor.applyEditedSource (asmSrc, htmlSrc);
            const bool hasDiag = a.size() > 2 && argStr (a, 2).isNotEmpty();
            const auto langName = vstai::dsplang::displayName (effectiveLanguage (safe->processor.getDocument()));
            juce::String prompt = hasDiag
                ? ("The current DSP does not compile. Fix the " + langName + " so it compiles cleanly; keep the "
                   "behaviour, the HTML GUI and the parameter indices stable unless the fix requires changing "
                   "them.\n\n=== COMPILER OUTPUT ===\n" + argStr (a, 2))
                : juce::String ("Review the current DSP and GUI for bugs and fix any issues you find, keeping "
                                "the plugin's behaviour and parameter layout stable.");

            safe->processor.requestBuild (prompt,
                [safe] (const juce::String& stage) { if (safe) safe->emitEvent ("stage", stage); },
                [safe, complete] (bool ok, juce::String message) { complete (result (ok, message)); });
        })
        // ---- native file dialogs ---------------------------------------
        .withNativeFunction ("save", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            safe->chooser = std::make_unique<juce::FileChooser> (
                "Save plugin as .vstai",
                juce::File::getSpecialLocation (juce::File::userDocumentsDirectory)
                    .getChildFile (safe->processor.getDocument().name + ".vstai"),
                "*.vstai");
            safe->chooser->launchAsync (juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::canSelectFiles,
                [safe, complete] (const juce::FileChooser& fc)
                {
                    auto file = fc.getResult();
                    if (file == juce::File() || safe == nullptr) { complete (result (false, "Cancelled.")); return; }
                    if (file.getFileExtension().isEmpty()) file = file.withFileExtension ("vstai");
                    juce::String err;
                    const bool ok = safe->processor.saveDocument (file, err);
                    complete (result (ok, ok ? ("Saved " + file.getFileName()) : ("Save failed: " + err)));
                });
        })
        .withNativeFunction ("load", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            safe->chooser = std::make_unique<juce::FileChooser> (
                "Open a .vstai plugin",
                juce::File::getSpecialLocation (juce::File::userDocumentsDirectory), "*.vstai");
            safe->chooser->launchAsync (juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
                [safe, complete] (const juce::FileChooser& fc)
                {
                    auto file = fc.getResult();
                    if (file == juce::File() || safe == nullptr) { complete (result (false, "Cancelled.")); return; }
                    juce::String err;
                    const bool ok = safe->processor.loadDocument (file, err);
                    complete (result (ok, ok ? ("Loaded " + file.getFileName()) : ("Load failed: " + err)));
                });
        })
        // ---- browse the public GitHub gallery and load examples on the fly ----
        // Fetch happens in C++ (no browser CORS) against the Pages-hosted catalogue.
        .withNativeFunction ("galleryIndex", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            juce::Component::SafePointer<WebEditor> s2 (safe);
            std::thread ([s2, complete]() mutable
            {
                const juce::String url = "https://k1ln.github.io/VibePlugin/gallery/data/index.json";
                int status = 0; juce::String body;
                auto opts = juce::URL::InputStreamOptions (juce::URL::ParameterHandling::inAddress)
                                .withConnectionTimeoutMs (15000).withStatusCode (&status);
                if (auto in = juce::URL (url).createInputStream (opts))
                    body = in->readEntireStreamAsString();
                const bool ok = (status >= 200 && status < 300) && body.isNotEmpty();
                auto items = ok ? juce::JSON::parse (body) : juce::var();
                juce::MessageManager::callAsync ([s2, complete, ok, items, status]() mutable
                {
                    if (s2 == nullptr) return;
                    auto* o = new juce::DynamicObject();
                    o->setProperty ("ok", ok);
                    if (ok) o->setProperty ("items", items);
                    else    o->setProperty ("message", "Could not reach the gallery (HTTP " + juce::String (status) + ").");
                    complete (juce::var (o));
                });
            }).detach();
        })
        .withNativeFunction ("galleryLoad", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            const juce::String slug = argStr (a, 0).trim();
            if (slug.isEmpty()) { complete (result (false, "No plugin chosen.")); return; }
            juce::Component::SafePointer<WebEditor> s2 (safe);
            std::thread ([s2, slug, complete]() mutable
            {
                const juce::String url = "https://k1ln.github.io/VibePlugin/gallery/data/"
                                       + juce::URL::addEscapeChars (slug, false) + ".vstai";
                int status = 0; juce::String body;
                auto opts = juce::URL::InputStreamOptions (juce::URL::ParameterHandling::inAddress)
                                .withConnectionTimeoutMs (20000).withStatusCode (&status);
                if (auto in = juce::URL (url).createInputStream (opts))
                    body = in->readEntireStreamAsString();
                const bool got = (status >= 200 && status < 300) && body.isNotEmpty();
                juce::MessageManager::callAsync ([s2, complete, got, body, status]() mutable
                {
                    if (s2 == nullptr) return;
                    if (! got) { complete (result (false, "Download failed (HTTP " + juce::String (status) + ").")); return; }
                    juce::String err;
                    const bool ok = s2->processor.loadDocumentFromJson (body, err);
                    complete (result (ok, ok ? ("Loaded " + s2->processor.getDocument().name)
                                             : ("Load failed: " + err)));
                });
            }).detach();
        })
        // ---- export as a standalone, locked whitelabel plugin ----------
        .withNativeFunction ("exportPlugin", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            if (! safe->processor.getDocument().hasPlugin())
            {
                complete (result (false, "Generate a plugin first, then export it."));
                return;
            }
            // Ask for the vendor first: it is what DAW browsers group the plugin under
            // (e.g. a "Liberty" folder instead of "VibePlugin"). Remembered between exports.
            auto proceed = [safe, complete]
            {
                if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
                const auto suggested = safe->processor.getDocument().name;
                safe->chooser = std::make_unique<juce::FileChooser> (
                    "Export as a standalone, locked plugin (.vst3 + Audio Unit .component on macOS)",
                    juce::File::getSpecialLocation (juce::File::userDesktopDirectory)
                        .getChildFile ((suggested.isNotEmpty() && suggested != "Untitled" ? suggested
                                                                                          : juce::String ("My Plugin")) + ".vst3"),
                    "*.vst3");
                safe->chooser->launchAsync (juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::canSelectFiles,
                    [safe, complete] (const juce::FileChooser& fc)
                    {
                        auto file = fc.getResult();
                        if (file == juce::File() || safe == nullptr) { complete (result (false, "Cancelled.")); return; }
                        if (file.getFileName().endsWithIgnoreCase (".component"))
                            file = file.withFileExtension (".vst3");   // the AU is written beside it
                        else if (! file.getFileName().endsWithIgnoreCase (".vst3"))
                            file = file.getSiblingFile (file.getFileName() + ".vst3");
                        const auto productName = file.getFileNameWithoutExtension();

                        // Copy + bake + re-sign shells out to ditto/codesign and can take a
                        // few seconds — run it off the message thread. Capture the processor
                        // (it outlives the editor) rather than dereferencing the editor there.
                        auto* proc = &safe->processor;
                        std::thread ([proc, safe, file, productName, complete]
                        {
                            // Surface each stage (copy / sign / notarize / staple) in the
                            // status line — notarization alone can take a few minutes.
                            auto progress = [safe] (const juce::String& s)
                            {
                                juce::MessageManager::callAsync ([safe, s]
                                    { if (safe != nullptr) safe->emitEvent ("stage", s); });
                            };
                            juce::String message;
                            const bool ok = proc->exportToBundle (file, productName, progress, message);
                            const juce::String msg = ok ? message : ("Export failed: " + message);
                            juce::MessageManager::callAsync ([complete, ok, msg] { complete (result (ok, msg)); });
                        }).detach();
                    });
            };
            auto* aw = new juce::AlertWindow ("Export plugin",
                "Vendor / company name your DAW's plugin browser lists the plugin under, "
                "e.g. \"Liberty\". Blank keeps \"VibePlugin\".", juce::MessageBoxIconType::NoIcon);
            aw->addTextEditor ("vendor", vstai::appsettings::exportVendor(), "Vendor / company");
            aw->addButton ("Continue", 1, juce::KeyPress (juce::KeyPress::returnKey));
            aw->addButton ("Cancel",   0, juce::KeyPress (juce::KeyPress::escapeKey));
            aw->enterModalState (true, juce::ModalCallbackFunction::create ([safe, aw, complete, proceed] (int r)
            {
                if (safe == nullptr) return;   // editor gone: `complete`'s bridge is dead too
                if (r != 1) { complete (result (false, "Cancelled.")); return; }
                vstai::appsettings::setExportVendor (vstai::pluginexport::sanitizeVendor (aw->getTextEditorContents ("vendor")));
                proceed();
            }), true);
            safe->trackDialog (aw);
        })
        // ---- export as a WebCLAP bundle (browser-hosted CLAP, e.g. openDAW) ----
        .withNativeFunction ("exportWebClap", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            if (! safe->processor.getDocument().hasPlugin())
            {
                complete (result (false, "Generate a plugin first, then export it."));
                return;
            }
            const auto suggested = safe->processor.getDocument().name;
            safe->chooser = std::make_unique<juce::FileChooser> (
                "Export as a WebCLAP bundle (.wclap.tar.gz)",
                juce::File::getSpecialLocation (juce::File::userDesktopDirectory)
                    .getChildFile (vstai::webclap::slugOf (suggested.isNotEmpty() ? suggested : juce::String ("plugin")) + ".wclap.tar.gz"),
                "*.tar.gz");
            safe->chooser->launchAsync (juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::canSelectFiles,
                [safe, complete] (const juce::FileChooser& fc)
                {
                    auto file = fc.getResult();
                    if (file == juce::File() || safe == nullptr) { complete (result (false, "Cancelled.")); return; }
                    if (! file.getFileName().endsWithIgnoreCase (".tar.gz"))
                        file = file.getSiblingFile (file.getFileName().upToFirstOccurrenceOf (".wclap", false, true) + ".wclap.tar.gz");

                    // Compiling takes a few seconds — off the message thread. The processor
                    // outlives the editor, so capture it rather than the editor.
                    auto* proc = &safe->processor;
                    std::thread ([proc, file, complete]
                    {
                        juce::String message;
                        const bool ok = proc->exportWebClap (file, message);
                        juce::MessageManager::callAsync ([complete, ok, message] { complete (result (ok, message)); });
                    }).detach();
                });
        })
        // ---- standard UI editor ----------------------------------------
        .withNativeFunction ("getStandardUi", [] (const VarArray&, Completion complete)
        {
            complete (vstai::appsettings::standardUi());
        })
        .withNativeFunction ("saveStandardUi", [safe] (const VarArray& a, Completion complete)
        {
            vstai::appsettings::setStandardUi (argStr (a, 0));
            // If no plugin is generated yet, the preview shows the standard kit —
            // refresh it so the edit is visible immediately.
            if (safe != nullptr && ! safe->processor.getDocument().hasPlugin())
                safe->emitEvent ("documentChanged", safe->currentState());
            complete (result (true, vstai::u8 ("Standard UI saved — it's now the house style for new generations.")));
        })
        .withNativeFunction ("resetStandardUi", [] (const VarArray&, Completion complete)
        {
            vstai::appsettings::resetStandardUi();
            complete (vstai::appsettings::standardUi());
        })
        // ---- settings + design schools ---------------------------------
        // Diagnostics: the in-memory log ring plus the technical facts you would
        // otherwise have to dig out of a log file on disk. A DAW gives the user no
        // stdout, so the plugin has to be able to show its own state.
        .withNativeFunction ("getDiagnostics", [safe] (const VarArray&, Completion complete)
        {
            auto* o = new juce::DynamicObject();
            o->setProperty ("log", vstai::dev::ring().text());

           #ifdef VSTAI_BUILD_ID
            o->setProperty ("build", VSTAI_BUILD_ID);
           #else
            o->setProperty ("build", "(unknown)");
           #endif
            o->setProperty ("devMode",    vstai::dev::enabled);
            o->setProperty ("logFile",    vstai::dev::logFilePath());
            o->setProperty ("juce",       juce::SystemStats::getJUCEVersion());
            o->setProperty ("os",         juce::SystemStats::getOperatingSystemName());
            o->setProperty ("cpu",        juce::SystemStats::getNumCpus());

            if (safe != nullptr)
            {
                auto& p = safe->processor;
                o->setProperty ("kind",      p.isInstrument() ? "instrument" : "effect");
                o->setProperty ("provider",  p.getGenerationProvider());
                o->setProperty ("model",     p.getGenerationModel());
                o->setProperty ("effort",    p.getGenerationEffort());
                o->setProperty ("thinking",  p.getGenerationThinking());
                o->setProperty ("asmChars",  p.getDocument().assembly.length());
                o->setProperty ("htmlChars", p.getDocument().html.length());
                o->setProperty ("wasmBytes", (int) p.getDocument().wasm.size());
            }

            auto res = juce::File::getSpecialLocation (juce::File::currentExecutableFile)
                         .getParentDirectory().getParentDirectory().getChildFile ("Resources");
            o->setProperty ("resourceDir", res.getFullPathName());
            o->setProperty ("uiFound",     res.getChildFile ("ui/shell.html").existsAsFile());
            o->setProperty ("compilerFound", res.getChildFile ("asc-bundle.mjs").existsAsFile());

            complete (var (o));
        })
        .withNativeFunction ("clearDiagnostics", [] (const VarArray&, Completion complete)
        {
            vstai::dev::ring().clear();
            VSTAI_LOG ("diagnostics log cleared by user");
            complete (var());
        })
        .withNativeFunction ("getSettings", [] (const VarArray&, Completion complete)
        {
            auto* o = new juce::DynamicObject();
            o->setProperty ("anthropicKey",  vstai::appsettings::rawAnthropicKey());
            o->setProperty ("publishUrl",    vstai::appsettings::rawPublishUrl());
            o->setProperty ("notaryProfile", vstai::appsettings::notaryProfile());
            o->setProperty ("designId",      vstai::appsettings::selectedDesignId());
            o->setProperty ("designTheme",
                            vstai::appsettings::designMeta (vstai::appsettings::selectedDesignId()).theme);
            o->setProperty ("generationSource", vstai::appsettings::generationSource());
            o->setProperty ("applyDesignStyle", vstai::appsettings::applyDesignStyle());
            complete (var (o));
        })
        .withNativeFunction ("saveSettings", [] (const VarArray& a, Completion complete)
        {
            auto parsed = juce::JSON::parse (argStr (a, 0));
            if (auto* o = parsed.getDynamicObject())
            {
                // A blank "anthropicKey" removes the stored key (setAnthropicKey).
                vstai::appsettings::setAnthropicKey  (o->getProperty ("anthropicKey").toString().trim());
                vstai::appsettings::setPublishUrl    (o->getProperty ("publishUrl").toString().trim());
                vstai::appsettings::setNotaryProfile (o->getProperty ("notaryProfile").toString().trim());
            }
            complete (result (true, "Settings saved."));
        })
        .withNativeFunction ("clearAnthropicKey", [] (const VarArray&, Completion complete)
        {
            vstai::appsettings::clearAnthropicKey();
            VSTAI_LOG ("anthropic API key deleted by user");
            complete (result (true, "Anthropic key deleted."));
        })
        .withNativeFunction ("getDesigns", [] (const VarArray&, Completion complete)
        {
            // The design in effect: a school only counts as selected while "Use Settings
            // design" is on. Off means the AI designs the GUI itself - shown as its own
            // first card so that choice is visible and selectable like any other.
            const bool applied = vstai::appsettings::applyDesignStyle();
            const auto sel = vstai::appsettings::selectedDesignId();
            juce::Array<var> rows;
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("id",       "__ai");
                o->setProperty ("name",     "AI's choice");
                o->setProperty ("blurb",    "No template. The model designs the GUI from scratch to suit the plugin.");
                o->setProperty ("builtin",  true);
                o->setProperty ("selected", ! applied);
                o->setProperty ("theme",    juce::var());
                rows.add (var (o));
            }
            auto add = [&rows, &sel, applied] (const vstai::designs::DesignMeta& m)
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("id",       m.id);
                o->setProperty ("name",     m.name);
                o->setProperty ("blurb",    m.blurb);
                o->setProperty ("builtin",  m.builtin);
                o->setProperty ("selected", applied && m.id == sel);
                o->setProperty ("theme",    m.theme);
                rows.add (var (o));
            };
            for (auto& id : vstai::designs::builtinIds())
                add (vstai::appsettings::designMeta (id));
            for (auto& v : vstai::appsettings::customDesignArray())
                if (auto* o = v.getDynamicObject())
                    add (vstai::appsettings::designMeta (o->getProperty ("id").toString()));
            complete (rows);
        })
        .withNativeFunction ("setDesign", [safe] (const VarArray& a, Completion complete)
        {
            const auto id = argStr (a, 0);
            if (id == "__ai")
            {
                // "AI's choice": no kit, no design language - the model designs freely.
                vstai::appsettings::setApplyDesignStyle (false);
                complete (result (true, "Design: the AI designs the GUI freely (no template sent)."));
                return;
            }
            if (id.isNotEmpty())
            {
                vstai::appsettings::setSelectedDesignId (id);
                vstai::appsettings::setApplyDesignStyle (true);   // picking a school means use it
            }
            // No plugin yet? The preview shows the standard kit — reseed it so the
            // newly-selected design is visible immediately (and drop any library example).
            if (safe != nullptr) safe->processor.setPreviewOverrideHtml ({});
            if (safe != nullptr && ! safe->processor.getDocument().hasPlugin())
                safe->emitEvent ("documentChanged", safe->currentState());
            complete (result (true, "Design: " + vstai::appsettings::selectedDesignName()));
        })
        .withNativeFunction ("removeDesign", [safe] (const VarArray& a, Completion complete)
        {
            const auto id = argStr (a, 0);
            if (id.isNotEmpty()) vstai::appsettings::removeCustomDesign (id);
            if (safe != nullptr && ! safe->processor.getDocument().hasPlugin())
                safe->emitEvent ("documentChanged", safe->currentState());
            complete (result (true, "Removed."));
        })
        // ---- DSP language (Settings): AssemblyScript or Faust, for NEW plugins ----
        .withNativeFunction ("getDspLanguage", [safe] (const VarArray&, Completion complete)
        {
            const auto sel = vstai::appsettings::dspLanguage();
            const bool locked = safe != nullptr && (! safe->processor.getDocument().assembly.isEmpty()
                                                    || ! safe->processor.getDocument().wasm.empty());
            juce::Array<var> rows;
            auto add = [&] (const char* id, const char* name, const char* blurb)
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("id",       id);
                o->setProperty ("name",     name);
                o->setProperty ("blurb",    blurb);
                o->setProperty ("selected", sel == id);
                rows.add (var (o));
            };
            add (vstai::dsplang::kAssemblyScript, "AssemblyScript",
                 "Imperative TypeScript-like code. Full control over every sample: best for complex synths, "
                 "sequencers, state machines and anything event-driven.");
            add (vstai::dsplang::kFaust, "Faust",
                 "Functional DSP language with a large tested library (filters, reverbs, oscillators, envelopes). "
                 "Far shorter code and fewer tokens for effects and straightforward synths; polyphony, MIDI and "
                 "tempo are handled for you.");
            auto* wrap = new juce::DynamicObject();
            wrap->setProperty ("rows", var (rows));
            wrap->setProperty ("currentPluginLanguage",
                               locked ? var (vstai::dsplang::displayName (safe->processor.getDocument().language)) : var());
            complete (var (wrap));
        })
        .withNativeFunction ("setDspLanguage", [safe] (const VarArray& a, Completion complete)
        {
            vstai::appsettings::setDspLanguage (argStr (a, 0));
            if (safe != nullptr) safe->emitEvent ("documentChanged", safe->currentState());
            const auto name = vstai::dsplang::displayName (vstai::appsettings::dspLanguage());
            const bool hasPlugin = safe != nullptr && (! safe->processor.getDocument().assembly.isEmpty()
                                                       || ! safe->processor.getDocument().wasm.empty());
            complete (result (true, hasPlugin
                ? "New plugins will be written in " + name + ". The current plugin stays in its own language."
                : "DSP language: " + name + " - the next build uses it."));
        })
        .withNativeFunction ("getUiLibs", [] (const VarArray&, Completion complete)
        {
            // First card = no library (the model hand-draws its controls, the default).
            const auto sel = vstai::appsettings::selectedUiLibId();
            juce::Array<var> rows;
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("id",         "");
                o->setProperty ("name",       "Built-in controls");
                o->setProperty ("license",    "");
                o->setProperty ("blurb",      "No library. The model draws its own SVG / canvas knobs and sliders in the chosen design.");
                o->setProperty ("selected",   sel.isEmpty());
                o->setProperty ("hasExample", false);
                rows.add (var (o));
            }
            for (auto& l : vstai::uilibs::all())
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("id",         l.id);
                o->setProperty ("name",       l.name);
                o->setProperty ("license",    l.license);
                o->setProperty ("blurb",      l.blurb);
                o->setProperty ("selected",   l.id == sel);
                o->setProperty ("hasExample", vstai::webassets::resolve ("libs/examples/" + l.example).existsAsFile());
                rows.add (var (o));
            }
            complete (rows);
        })
        .withNativeFunction ("setUiLib", [] (const VarArray& a, Completion complete)
        {
            const auto id = argStr (a, 0);
            vstai::appsettings::setSelectedUiLibId (id);
            const auto* lib = vstai::uilibs::find (vstai::appsettings::selectedUiLibId());
            complete (result (true, lib != nullptr ? "UI library: " + lib->name + " - new builds use it."
                                                   : juce::String ("UI library: none - the model draws its own controls.")));
        })
        .withNativeFunction ("showUiLibExample", [safe] (const VarArray& a, Completion complete)
        {
            const auto* lib = vstai::uilibs::find (argStr (a, 0));
            if (lib == nullptr || safe == nullptr) { complete (result (false, "Unknown UI library.")); return; }
            if (safe->processor.getDocument().hasPlugin())
            {
                complete (result (false, "A plugin is loaded, so the GUI tab shows it. Start a new plugin to preview an example."));
                return;
            }
            const auto html = vstai::webassets::readText ("libs/examples/" + lib->example);
            if (html.isEmpty()) { complete (result (false, "Example file not found in Resources/ui/libs/examples.")); return; }
            safe->processor.setPreviewOverrideHtml (html);
            safe->emitEvent ("documentChanged", safe->currentState());
            complete (result (true, "Showing the " + lib->name + " example in the GUI tab."));
        })
        .withNativeFunction ("exportDesign", [safe] (const VarArray& a, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            const auto id   = argStr (a, 0).isNotEmpty() ? argStr (a, 0)
                                                         : vstai::appsettings::selectedDesignId();
            const auto html = vstai::appsettings::designKitHtml (id);
            safe->chooser = std::make_unique<juce::FileChooser> (
                "Export design",
                juce::File::getSpecialLocation (juce::File::userDocumentsDirectory)
                    .getChildFile (id + ".vibedesign.html"),
                "*.html");
            safe->chooser->launchAsync (juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::canSelectFiles,
                [html, complete] (const juce::FileChooser& fc)
                {
                    auto file = fc.getResult();
                    if (file == juce::File()) { complete (result (false, "Cancelled.")); return; }
                    if (file.getFileExtension().isEmpty()) file = file.withFileExtension ("html");
                    const bool ok = file.replaceWithText (html);
                    complete (result (ok, ok ? ("Exported " + file.getFileName()) : juce::String ("Export failed.")));
                });
        })
        .withNativeFunction ("importDesign", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (result (false, "Editor closed.")); return; }
            safe->chooser = std::make_unique<juce::FileChooser> (
                "Import a design (.html)",
                juce::File::getSpecialLocation (juce::File::userDocumentsDirectory), "*.html");
            safe->chooser->launchAsync (juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
                [safe, complete] (const juce::FileChooser& fc)
                {
                    auto file = fc.getResult();
                    if (file == juce::File() || safe == nullptr) { complete (result (false, "Cancelled.")); return; }
                    const auto html = file.loadFileAsString();
                    if (html.isEmpty()) { complete (result (false, "Empty or unreadable file.")); return; }
                    auto meta = vstai::designs::parseMeta (html, file.getFileNameWithoutExtension());
                    // Never clobber a built-in id; give imports their own namespace.
                    if (meta.id.isEmpty() || vstai::designs::isBuiltin (meta.id))
                        meta.id = "custom-" + juce::Uuid().toString().substring (0, 8);
                    meta.builtin = false;
                    vstai::appsettings::upsertCustomDesign (meta, html);
                    vstai::appsettings::setSelectedDesignId (meta.id);
                    if (! safe->processor.getDocument().hasPlugin())
                        safe->emitEvent ("documentChanged", safe->currentState());
                    complete (result (true, "Imported \"" + meta.name + "\"."));
                });
        })
        // ---- prompt history --------------------------------------------
        .withNativeFunction ("getHistory", [safe] (const VarArray&, Completion complete)
        {
            juce::Array<var> rows;
            if (safe != nullptr)
            {
                const auto& d = safe->processor.getDocument();
                // newest first
                for (auto it = d.revisions.rbegin(); it != d.revisions.rend(); ++it)
                {
                    auto* o = new juce::DynamicObject();
                    o->setProperty ("id", it->id);
                    o->setProperty ("prompt", it->prompt.isNotEmpty() ? it->prompt : juce::String ("(no label)"));
                    o->setProperty ("model", it->model);
                    o->setProperty ("active", it->id == d.activeRevision);
                    o->setProperty ("timestamp", (juce::int64) it->timestamp);
                    rows.add (var (o));
                }
            }
            complete (rows);
        })
        .withNativeFunction ("restoreRevision", [safe] (const VarArray& a, Completion complete)
        {
            if (safe != nullptr && a.size() > 0) safe->processor.restoreRevision ((int) a[0]);
            complete (safe != nullptr ? safe->currentState() : var());
        })
        // ---- native dialogs (reused) -----------------------------------
        // Cloud account snapshot for the header credits chip: { signedIn, email,
        // ok, credits }. Hits the server (/v1/account) on a worker thread; drops
        // the local session if it comes back 401.
        .withNativeFunction ("getAccount", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (var()); return; }
            if (! vstai::appsettings::isSignedIn())
            {
                auto* o = new juce::DynamicObject();
                o->setProperty ("signedIn", false);
                complete (juce::var (o));
                return;
            }
            juce::Component::SafePointer<WebEditor> s2 (safe);
            const auto base  = vstai::appsettings::cloudBaseUrl();
            const auto token = vstai::appsettings::cloudToken();
            std::thread ([s2, complete, base, token]() mutable
            {
                auto a = vstai::cloud::account (base, token);
                const bool ok      = a.ok();
                const bool expired = (a.status == 401);
                const int  credits = (int) a.json.getProperty ("credits", 0);
                juce::MessageManager::callAsync ([s2, complete, ok, expired, credits]() mutable
                {
                    if (s2 == nullptr) return;
                    if (expired) vstai::appsettings::signOut();
                    auto* o = new juce::DynamicObject();
                    o->setProperty ("signedIn", vstai::appsettings::isSignedIn());
                    o->setProperty ("email",    vstai::appsettings::cloudEmail());
                    o->setProperty ("ok",       ok);
                    if (ok) o->setProperty ("credits", credits);
                    complete (juce::var (o));
                });
            }).detach();
        })
        .withNativeFunction ("openAccount", [safe] (const VarArray&, Completion complete)
        {
            if (safe != nullptr)
            {
                auto panel = std::make_unique<AccountPanel>();
                // Sign-in / sign-out / balance refresh in the dialog → nudge the
                // shell to re-pull the header credits chip.
                panel->onChanged = [safe]
                {
                    if (safe != nullptr) safe->emitEvent ("accountChanged", var());
                };
                juce::DialogWindow::LaunchOptions o;
                o.content.setOwned (panel.release());
                o.dialogTitle = "VibePlugin Cloud credits";
                o.dialogBackgroundColour = juce::Colour (0xff141a24);
                o.escapeKeyTriggersCloseButton = true;
                o.useNativeTitleBar = true;
                safe->trackDialog (o.launchAsync());
            }
            complete (var());
        })
        .withNativeFunction ("openKeys", [safe] (const VarArray&, Completion complete)
        {
            if (safe == nullptr) { complete (var()); return; }
            auto* aw = new juce::AlertWindow ("API keys",
                "Leave a field blank to fall back to the compiled-in / environment value.",
                juce::MessageBoxIconType::NoIcon);
            aw->addTextEditor ("anthropic", vstai::appsettings::rawAnthropicKey(), "Anthropic API key", true);
            // GLM / Z.ai and Ollama fields are temporarily hidden (Anthropic-only for now).
            // The backend still supports them — re-add these editors and their setters to restore.
            // aw->addTextEditor ("glm",       vstai::appsettings::rawGlmKey(),       "GLM (Z.ai) API key", true);
            // aw->addTextEditor ("glmurl",    vstai::appsettings::rawGlmUrl(),       "GLM URL (blank = Z.ai)");
            // aw->addTextEditor ("ollama",    vstai::appsettings::ollamaBaseUrl(),   "Ollama URL");
            aw->addTextEditor ("publish",   vstai::appsettings::rawPublishUrl(),   "Publish server URL (blank = default proxy)");
            aw->addButton ("Save",       1, juce::KeyPress (juce::KeyPress::returnKey));
            aw->addButton ("Delete key", 2);
            aw->addButton ("Cancel",     0, juce::KeyPress (juce::KeyPress::escapeKey));
            aw->enterModalState (true, juce::ModalCallbackFunction::create ([safe, aw, complete] (int r)
            {
                // If the editor is gone the WebView bridge behind `complete` is dead too —
                // invoking it (or reading `aw`, which we're being torn down with) would crash.
                if (safe == nullptr) return;
                if (r == 1)
                {
                    // Blank field => the key is removed (see setAnthropicKey).
                    vstai::appsettings::setAnthropicKey (aw->getTextEditorContents ("anthropic").trim());
                    // GLM / Ollama fields hidden — leave their stored values untouched.
                    // vstai::appsettings::setGlmKey       (aw->getTextEditorContents ("glm").trim());
                    // vstai::appsettings::setGlmUrl       (aw->getTextEditorContents ("glmurl").trim());
                    // vstai::appsettings::setOllamaUrl    (aw->getTextEditorContents ("ollama").trim());
                    vstai::appsettings::setPublishUrl   (aw->getTextEditorContents ("publish").trim());
                }
                else if (r == 2)
                {
                    vstai::appsettings::clearAnthropicKey();
                }
                complete (result (r != 0,
                                  r == 2 ? juce::String ("Anthropic key deleted.")
                                         : r == 1 ? juce::String ("Settings saved.")
                                                  : juce::String ("Cancelled.")));
            }), true);
            safe->trackDialog (aw);
        });

    web = std::make_unique<juce::WebBrowserComponent> (options);
    addAndMakeVisible (*web);

#if JUCE_MAC
    // Keyups the WKWebView swallows: re-inject into the page (GUI key handlers)
    // and hand them back to the host window (FL typing-piano note-off) — see
    // MacKeyUpMonitor.h.
    keyUpMonitor = MacKeyUpMonitor::install (
        [safe] (const std::string& key, const std::string& code)
        {
            if (safe != nullptr && safe->web != nullptr)
                safe->web->evaluateJavascript (vstai::shim::syntheticKeyUpJs (key, code));
        },
        [safe]() -> void*
        {
            if (safe == nullptr) return nullptr;
            if (auto* peer = safe->getPeer()) return peer->getNativeHandle();
            return nullptr;
        });
#endif

    resetParamReflection();

    // Right-click on a GUI control -> the DAW's own menu (Create automation clip...).
    processor.onParamContextMenu = [safe] (int index)
    {
        if (safe != nullptr) vstai::shim::showHostParamMenu (*safe, safe->processor, index);
    };

    // Stream document / build / reasoning changes into the SPA.
    processor.onDocumentChanged = [safe]
    {
        if (safe == nullptr) return;
        safe->resetParamReflection();   // new plugin: re-send all param positions
        safe->emitEvent ("documentChanged", safe->currentState());
    };
    processor.onBuildStateChanged = [safe]
    {
        if (safe == nullptr) return;
        auto* o = new juce::DynamicObject();
        o->setProperty ("building", safe->processor.isBuilding());
        o->setProperty ("stage", safe->processor.getBuildStage());
        safe->emitEvent ("buildState", var (o));
    };
    processor.onThinkingDelta = [safe] (const juce::String& delta)
    {
        if (safe == nullptr) return;
        auto& buf = safe->thinkingBuffer;
        buf += delta;
        constexpr int kMax = 16000;
        if (buf.length() > kMax) buf = buf.substring (buf.length() - kMax);
        safe->thinkingDirty = true;
    };

    startTimerHz (30);   // reasoning repaint throttle + param reflection
    setResizable (true, true);
    setSize (980, 720);
    web->goToURL (juce::WebBrowserComponent::getResourceProviderRoot());

    refreshOllamaModelsAsync();
}

WebEditor::~WebEditor()
{
    stopTimer();
#if JUCE_MAC
    keyUpMonitor.reset();   // stop forwarding before `web` goes away
#endif
    processor.onDocumentChanged   = nullptr;
    processor.onThinkingDelta     = nullptr;
    processor.onBuildStateChanged = nullptr;
    processor.onParamContextMenu  = nullptr;

    // Close any still-open native dialog before `web` and this editor are gone.
    // Deleting a modal AlertWindow fires its callback asynchronously with a 0
    // ("cancelled") result; those callbacks guard on this editor's SafePointer
    // (null by then) so they never touch the destroyed WebBrowser bridge.
    for (auto& d : openDialogs)
        if (auto* c = d.getComponent())
            delete c;
    openDialogs.clear();
}

void WebEditor::trackDialog (juce::Component* c)
{
    if (c != nullptr)
        openDialogs.add (c);
}

void WebEditor::resized()
{
    // Strip under the web view for JUCE's resize corner (a native view hides it); see LockedEditor.
    if (web != nullptr) web->setBounds (getLocalBounds().withTrimmedBottom (kResizeStripHeight));
}

void WebEditor::timerCallback()
{
    reflectParamsToGui();
    reflectDisplayToGui();

    if (! thinkingDirty) return;
    thinkingDirty = false;

    // Send only the tail so the SPA stays light.
    auto lines = juce::StringArray::fromLines (thinkingBuffer);
    while (lines.size() > 60) lines.remove (0);
    emitEvent ("thinking", lines.joinIntoString ("\n"));
}

void WebEditor::resetParamReflection()
{
    // Sentinel so the next poll re-sends every current value (GUI matches state).
    for (auto& v : lastSentParam) v = -1.0e30f;
    for (auto& v : lastSentDisplay) v = -1.0e30f;
}

void WebEditor::reflectDisplayToGui()
{
    if (web == nullptr || ! pageReady || ! processor.hasDisplay()) return;

    juce::Array<juce::var> values;
    bool changed = false;
    for (int i = 0; i < vstai::kDisplaySlots; ++i)
    {
        const float v = processor.getDisplayValue (i);
        if (v != lastSentDisplay[i]) { lastSentDisplay[i] = v; changed = true; }
        values.add (v);
    }
    if (! changed) return;

    auto* o = new juce::DynamicObject();
    o->setProperty ("values", values);
    emitEvent ("display", juce::var (o));
}

void WebEditor::reflectParamsToGui()
{
    if (web == nullptr || ! pageReady) return;

    juce::var values (new juce::DynamicObject());
    auto* vo = values.getDynamicObject();
    bool any = false;

    for (const auto& p : processor.getDocument().params)
    {
        const int i = p.index;
        if (i < 0 || i >= vstai::kMaxParams) continue;
        const float v = processor.getParamValue (i);
        // Relative epsilon so tiny float noise doesn't spam the GUI.
        if (std::abs (v - lastSentParam[i]) > 1.0e-5f * (1.0f + std::abs (v)))
        {
            lastSentParam[i] = v;
            vo->setProperty (juce::String (i), v);
            any = true;
        }
    }

    if (any)
    {
        auto* o = new juce::DynamicObject();
        o->setProperty ("values", values);
        emitEvent ("paramUpdate", juce::var (o));
    }
}

void WebEditor::emitEvent (const juce::Identifier& id, const var& payload)
{
    if (web != nullptr && pageReady) web->emitEventIfBrowserIsVisible (id, payload);
}

void WebEditor::refreshOllamaModelsAsync()
{
    const juce::String baseUrl = vstai::appsettings::ollamaBaseUrl();
    juce::Component::SafePointer<WebEditor> safe (this);
    std::thread ([safe, baseUrl]
    {
        juce::String err;
        auto models = LlmClient::listOllamaModels (baseUrl, err);
        juce::MessageManager::callAsync ([safe, models]
        {
            if (safe == nullptr || safe->ollamaModels == models) return;
            safe->ollamaModels = models;
            safe->emitEvent ("modelsChanged", safe->currentState());   // SPA rebuilds the select
        });
    }).detach();
}

juce::var WebEditor::currentState() const
{
    const auto& d = processor.getDocument();
    auto* o = new juce::DynamicObject();
    o->setProperty ("provider",  processor.getGenerationProvider());
    o->setProperty ("model",     processor.getGenerationModel());
    o->setProperty ("effort",    processor.getGenerationEffort());
    o->setProperty ("thinking",  processor.getGenerationThinking());
    o->setProperty ("models",    modelCatalog (ollamaModels));
    o->setProperty ("isInstrument", processor.isInstrument());
    o->setProperty ("hasPlugin", d.hasPlugin());
    // False when the saved GUI never registers onParam: its knobs then draw their
    // built-in defaults after a reopen / automation although the sound is right.
    o->setProperty ("guiFollowsHost", d.html.isEmpty() || d.params.empty()
                                          || vstai::guiFollowsHost (d.html));
    o->setProperty ("name",      d.name);
    o->setProperty ("assembly",  d.assembly);
    o->setProperty ("language",  effectiveLanguage (d));            // what the DSP tab / next build uses
    o->setProperty ("languageName", vstai::dsplang::displayName (effectiveLanguage (d)));
    o->setProperty ("html",      d.html.isNotEmpty() ? d.html : processor.getDisplayHtml());
    o->setProperty ("signedIn",  vstai::appsettings::isSignedIn());
    o->setProperty ("generationSource", vstai::appsettings::generationSource());
    o->setProperty ("applyDesignStyle", vstai::appsettings::applyDesignStyle());
    o->setProperty ("building",  processor.isBuilding());
    o->setProperty ("stage",     processor.getBuildStage());
    o->setProperty ("designId",  vstai::appsettings::selectedDesignId());
    // The selected design's chrome palette, so the shell re-skins to match the
    // generated GUI on every state refresh (incl. live design switches).
    o->setProperty ("designTheme",
                    vstai::appsettings::designMeta (vstai::appsettings::selectedDesignId()).theme);

    juce::Array<juce::var> presetsVar;
    for (const auto& p : d.presets)
    {
        auto* po = new juce::DynamicObject();
        po->setProperty ("name", p.name);
        presetsVar.add (juce::var (po));
    }
    o->setProperty ("presets", presetsVar);

    return var (o);
}

std::optional<juce::WebBrowserComponent::Resource>
WebEditor::provideResource (const juce::String& rawUrl)
{
    const juce::String url = rawUrl.startsWith ("/") ? rawUrl : ("/" + rawUrl);

    // ---- param / note / sample bridge from the /preview iframe --------------
    if (auto r = vstai::shim::handleBridgeFetch (processor, url))
        return r;

    // ---- the sandboxed generated GUI ---------------------------------------
    // Pass the current param values so the injected bridge stops the GUI's boot from
    // resetting them to defaults — keeps your sound on reopen (see BridgeShim.h).
    if (url == "/preview" || url.endsWithIgnoreCase ("/preview"))
        return juce::WebBrowserComponent::Resource {
            toBytes (withBridge (processor.getDisplayHtml(), vstai::shim::restoredValuesJson (processor))),
            "text/html;charset=UTF-8" };

    // ---- the SPA shell -----------------------------------------------------
    if (url == "/" || url.endsWithIgnoreCase ("/index.html"))
    {
        auto html = vstai::webassets::readText ("shell.html");
        if (html.isEmpty()) html = "<!doctype html><meta charset=utf-8><body style='font:14px sans-serif;color:#fff;background:#0c0f16;padding:24px'>"
                                   "shell.html not found in Resources/ui. Rebuild to ship the UI assets.</body>";
        // Cache-bust the shell's own resources so a host WebView can never serve a
        // stale shell.js/css from a previous (possibly broken) load.
        const juce::String v = "?v=" + cacheToken;
        html = html.replace ("\"shell.css\"",                       "\"shell.css" + v + "\"")
                   .replace ("\"shell.js\"",                        "\"shell.js" + v + "\"")
                   .replace ("\"vendor/monaco/vs/loader.js\"",      "\"vendor/monaco/vs/loader.js" + v + "\"");

        // Stamp the header with the build this binary came from. DAWs cache plugin
        // binaries, so without this there is no way to tell from the GUI whether a
        // rebuild actually got loaded or the host is still running the old one.
       #ifdef VSTAI_BUILD_ID
        html = html.replace ("__VSTAI_BUILD__", VSTAI_BUILD_ID);
       #else
        html = html.replace ("__VSTAI_BUILD__", "dev");
       #endif

        return juce::WebBrowserComponent::Resource { toBytes (html), "text/html;charset=UTF-8" };
    }

    // ---- any other ui/ asset (css, js, Monaco, fonts) ----------------------
    // Strip any ?v=… cache-buster (and other query) before hitting the disk.
    const auto rel = url.substring (1).upToFirstOccurrenceOf ("?", false, false);
    auto file = vstai::webassets::resolve (rel);
    if (file.existsAsFile())
    {
        juce::MemoryBlock mb;
        if (file.loadFileAsData (mb))
            return juce::WebBrowserComponent::Resource { toBytes (mb), vstai::webassets::mimeFor (rel) };
    }

    return std::nullopt;
}
