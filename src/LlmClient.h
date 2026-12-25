// LlmClient.h
// =====================================================================
//  Talks to a chat-completions LLM directly from C++ (raw HTTPS — there is
//  no official C/C++ SDK for any of these). One class, three providers:
//
//    * anthropic  - POST https://api.anthropic.com/v1/messages, x-api-key,
//                   structured outputs + adaptive thinking (claude-*).
//    * glm        - POST {baseUrl}/chat/completions, Bearer, OpenAI-compatible,
//                   JSON mode — GLM / Zhipu (Z.ai), e.g. glm-4.6.
//    * ollama     - POST {baseUrl}/v1/chat/completions, OpenAI-compatible,
//                   local open models, no key.
//    * cloud      - POST {baseUrl}/v1/generate to the VibePlugin proxy with a
//                   Bearer session token; we send the same system prompt as with
//                   your own key, the proxy adds the provider key, meters tokens
//                   and charges the user's credits.
//
//  (The free, no-key path — "copy the prompt into any chatbot and paste the
//  reply back" — does not go through this class; see Prompt.h::buildManualPrompt
//  and parseManualReply.)
//
//  Synchronous: call from a background thread. The model is asked to return
//  JSON matching Prompt.h's schema (assembly, html, params, explanation).
// =====================================================================

#pragma once

#include <juce_core/juce_core.h>
#include <functional>

class LlmClient
{
public:
    enum class Provider { anthropic, glm, ollama, cloud };

    LlmClient();

    void setProvider (Provider p)               { provider = p; }
    void setApiKey  (const juce::String& key)   { apiKey = key; }
    void setModel   (const juce::String& m)      { if (m.isNotEmpty()) model = m; }
    void setEffort  (const juce::String& e)      { if (e.isNotEmpty()) effort = e; }   // anthropic thinking depth
    void setMaxOutputTokens (int n)              { maxOutputTokens = n; }
    // Stable prompt half (design language + component kit). Sent as the first
    // block of the first user message with a 1h cache breakpoint after it.
    void setCachedPreamble (const juce::String& p) { cachedPreamble = p; }
    // Structured outputs (output_config.format json_schema). ON for new builds.
    // MUST be OFF for edit requests -- see the note in callAnthropic.
    void setStructuredOutput (bool b) { structuredOutput = b; }
    void setBaseUrl (const juce::String& u)      { if (u.isNotEmpty()) baseUrl = u; }  // ollama / glm / cloud server
    void setToken   (const juce::String& t)      { token = t; }                        // cloud session token
    void setSynth   (bool b)                     { synth = b; }                        // cloud: tag stored history
    void setThinking (bool b)                    { thinking = b; }                     // glm reasoning on/off (cloud forwards it)
    // DSP language of the plugin being built ("assemblyscript" | "faust", DspLanguage.h): picks the
    // system prompt. VibePlugin Cloud compiles AssemblyScript only (we send it no language), so a
    // Faust build refuses that provider instead of silently getting the wrong language.
    void setLanguage (const juce::String& l)     { language = l; }
    // Live reasoning sink: called on the calling thread with each reasoning_content
    // delta as a GLM response streams. Marshal to the UI thread inside the callback.
    void setThinkingSink (std::function<void (const juce::String&)> cb) { onThinking = std::move (cb); }

    Provider getProvider() const                 { return provider; }
    // Direct-to-provider keys: anthropic/glm need one; ollama/cloud don't.
    bool needsApiKey() const                     { return provider == Provider::anthropic
                                                       || provider == Provider::glm; }
    bool hasApiKey() const                       { return apiKey.isNotEmpty(); }

    // One round trip. `messages` is an array of { role, content } vars (the
    // system prompt is added internally). On success, `artifactOut` is the
    // parsed {assembly, html, params, explanation}.
    bool callMessages (const juce::Array<juce::var>& messages,
                       juce::var& artifactOut,
                       juce::String& errorOut);

    // ---- helpers ---------------------------------------------------------
    static Provider     providerFromString (const juce::String& s);
    static juce::String providerToString   (Provider p);
    static Provider     providerForModel   (const juce::String& model);   // heuristic by model id

    // Normalise an Ollama base URL (add http:// scheme, strip trailing slash).
    static juce::String normaliseOllamaUrl (const juce::String& url);

    // List models available on a local Ollama server (GET {baseUrl}/api/tags).
    // Returns the model names; on failure returns empty and sets `errorOut`.
    static juce::StringArray listOllamaModels (const juce::String& baseUrl, juce::String& errorOut);

private:
    bool callAnthropic     (const juce::Array<juce::var>& messages, juce::var& out, juce::String& err);
    bool callOpenAiCompat  (const juce::Array<juce::var>& messages, juce::var& out, juce::String& err);
    bool callCloud         (const juce::Array<juce::var>& messages, juce::var& out, juce::String& err);

    Provider     provider { Provider::anthropic };
    juce::String apiKey;
    juce::String model   { "claude-opus-5-5" };
    juce::String effort  { "medium" };   // low|medium|high|max (anthropic only)
    // Output ceiling. A from-scratch build legitimately needs the model's full
    // 128K (a whole DSP module + GUI); a small edit does not, and leaving the
    // ceiling that high lets a runaway patch burn the entire budget -- measured:
    // 128,000 output tokens, 16 minutes and ~$3 for one "add a reverb" that
    // returned truncated, unparseable JSON. The caller lowers this for edits.
    int          maxOutputTokens { 0 };  // 0 = pick from the model's ceiling
    juce::String cachedPreamble;         // anthropic: cached first block
    bool         structuredOutput { true };
    juce::String baseUrl { "http://localhost:11434" };
    juce::String token;                  // cloud session token
    bool         synth { false };        // cloud: is_synth tag
    bool         thinking { true };      // glm reasoning on/off (cloud forwards it)
    juce::String language { "assemblyscript" };   // see setLanguage()
    std::function<void (const juce::String&)> onThinking;   // live reasoning_content sink (optional)
    juce::var    schema;                 // parsed from Prompt.h once

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LlmClient)
};
