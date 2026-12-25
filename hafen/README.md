# VibePlugin on Klanghafen

A second build of VibePlugin that uses [Klanghafen](https://github.com/k1ln/Klanghafen) instead of
JUCE. It sits beside the old one, which is unchanged. Klanghafen is expected in `../Klanghafen`.

    ./hafen/build.sh                # plugins land in build-hafen/plugins, nothing is installed
    ./hafen/build.sh --compilers    # the same, with the compilers inside each plugin
    ./hafen/test/ai_test.sh         # macOS: the AI buttons of both editions, no model needed

It takes the old plugins' place in a DAW: same VST3 class ids, maker codes, knob ids and saved
projects. Install only one of the two.

| Folder | What |
|---|---|
| fx/, synth/ | plugin.json of the two plugins |
| native/ | Runs VibePlugin's wasm interface, and reads projects saved by the JUCE build |
| page/ | What the C++ window code did, now JavaScript. page.py puts it together with ../ui |
| test/old_vs_new.sh | Plays both builds side by side (needs the old plugins installed) |
| test/window_test.mm | macOS: opens the real window and runs a script in it |
| test/ai_test.sh | macOS: the AI buttons in the real window, against a stand-in server |

## Two editions

| | Languages | Compilers inside (`--compilers`) |
|---|---|---|
| VibePlugin FX, Synth | AssemblyScript, Faust | none needed, about 38 MB per plugin |
| VibePlugin Dev FX, Synth | all nine | about 1.1 GB per plugin |

VibePlugin takes the old plugins' ids. VibePlugin Dev has its own, so both can be installed. A project
made in another language stays in it, also in VibePlugin. page/edition.js holds the difference in the
window; fx-dev/ and synth-dev/ are the plugin descriptions.

## Languages

AssemblyScript and Faust compile in the window, as before. C, C++, Rust, Zig, Go, Nim and D need
Klanghafen's [compiler pack](https://github.com/k1ln/Klanghafen/blob/main/docs/compilers.md). Code
in those follows Klanghafen's contract, not `src/WasmAbi.h`, and declares its knobs in comments:
`@param 0 "Drive" 0 4 1 x`. All nine were compiled and heard in the macOS window of both plugins.
With `--compilers` the compilers are inside each plugin and there is nothing else to install.

## The AI buttons

Generate, plan, fix with AI, copy to chatbot and paste, the account and the API key work as in the
old plugin, with your own Anthropic key or with cloud credits. Differences:

- Cloud requests carry the system prompt, the same one as with your own key.
- A cloud request whose connection breaks is not sent a second time: it might be charged twice.
- The sound library's description goes with the prompt. The prompts of the seven compiled languages
  are in page/prompts.js; VibePlugin-server has its own copy in src/prompts.ts, for requests without one.

## Not there yet

- A release (the release scripts still build the JUCE version)
- Publish, export plugin, export WebCLAP
- The key-up workaround for FL Studio on macOS, and the DAW's right-click menu on knobs

Not yet tried in a DAW, or on Windows or Linux. The AI buttons have not been tried with a real model.
