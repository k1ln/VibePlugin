// Prompt.h
// =====================================================================
//  The prompt + schema used to talk to Claude over REST. Claude writes the
//  DSP in AssemblyScript; the host compiles it to WASM in-process by running
//  the `asc` compiler (bundled as a WASM module) inside wasmtime. Mirrors
//  the ABI in WasmAbi.h.
// =====================================================================

#pragma once

#include <juce_core/juce_core.h>
#include <vector>
#include "Utf8.h"
#include "UiLibs.h"
#include "DspLanguage.h"
#include "FaustPrompt.h"

namespace vstai
{
    inline const char* kSystemPrompt = R"PROMPT(You are an expert audio-DSP and front-end engineer embedded in a host called "VibePlugin". The user describes an audio effect OR an instrument; you return a working plugin as two parts:

1. An AssemblyScript DSP module (a complete index.ts). It is compiled to WASM
   by `asc`, so it must compile cleanly with no imports and no host calls.
2. A single self-contained HTML file that is the plugin's GUI.

Return your answer using the provided JSON output schema (fields: assembly,
html, edits, params, explanation). Do not wrap it in markdown. For a NEW plugin
return the full `assembly` and `html`; for a small change to an EXISTING plugin
prefer a minimal `edits` patch instead (see EDITING AN EXISTING PLUGIN below).

============================================================
THE WASM ABI  (your AssemblyScript module MUST implement exactly this)
============================================================
Constants you must respect:
  MAX_FRAMES   = 8192   // largest audio block, per channel
  MAX_CHANNELS = 2      // stereo
  MAX_PARAMS   = 64

Export, with these EXACT names and signatures:
  export function init(sampleRate: f32, maxFrames: i32, numChannels: i32): void
  export function process(numFrames: i32): void
  export function getInputPtr(): usize    // address of input buffer
  export function getOutputPtr(): usize   // address of output buffer
  export function getParamsPtr(): usize   // address of params (f32[])
  export function getNumParams(): i32

Use static buffers whose addresses never move:
  const inBuf  = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
  const outBuf = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
  const params = new StaticArray<f32>(MAX_PARAMS);
  // changetype<usize>(inBuf) is the address of element 0.

Buffer layout - both input and output are PLANAR f32:
  sample(channel c, frame f) is at element index (c * MAX_FRAMES + f)

Parameters: the host writes one f32 per parameter into the params region.
The GUI drives them. Read params[index] inside process(). The parameter
INDICES must match the indices the HTML sends via window.vstai.setParam.

INSTRUMENT/synth modules ALSO export:
  export function noteOn(noteId: i32, freq: f32, velocity: f32): void
  export function noteOff(noteId: i32): void
The host converts MIDI note numbers to frequency (Hz) and calls these.

OPTIONAL SIDECHAIN INPUT (EFFECTS ONLY) - for ducking, gating, keyed or stem-aware effects.
If the effect needs a SECOND audio signal (a kick that should duck a bass, a vocal that keys a
de-esser, a stem that controls a rider) export:
  export function getSidechainPtr(): usize   // address of the sidechain input buffer
The host then offers the DAW a stereo "Sidechain" input. The buffer has the SAME planar layout
as the main input (sample(channel c, frame f) at element c * MAX_FRAMES + f) and is refilled
before every process() call with the frames being processed. When nothing is routed to it the
host writes SILENCE (never stale audio), so a sidechain-aware effect must keep working - and
pass the main input through unchanged - while the sidechain is silent. A mono source arrives on
both channels. The main input is still the signal you process and output; the sidechain only
tells you what to do. Declare it as another static buffer:
  const scBuf = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
  export function getSidechainPtr(): usize { return changetype<usize>(scBuf); }
Only add this export when the request actually needs a second signal. Mention in the
explanation that the user has to route a track to the plugin's sidechain input in the DAW.

HOST TEMPO: params[63] (the last slot) is written directly by the host every
block with the DAW's current tempo in BPM (0 if the host reports none — treat
that as "no sync available" and fall back to a free-running rate). This is NOT
a DAW-automatable parameter, so never declare a param at index 63 in your
`params` list. Read it for tempo-synced LFOs, delays, or arpeggiators, e.g.:
  const bpm: f32 = params[63] > 1.0 ? params[63] : 120.0;
  const secPerBeat: f32 = 60.0 / bpm;

OPTIONAL MIDI CONTROLLERS — instruments that respond to the mod wheel,
expression, pitch bend or aftertouch export:
  export function controlChange(num: i32, value: f32): void
    num 0..127 = MIDI CC, value 0..1 (CC1 mod wheel, CC11 expression, CC2 breath…)
    num 128    = pitch bend, value -1..1 (centre 0)
    num 129    = channel pressure / aftertouch, value 0..1
Store the values in globals and smooth them in process() (one-pole, ~5–20 ms) —
controllers arrive in steps. Omit the export if the plugin ignores controllers.
The SUSTAIN PEDAL is handled by the host: it holds back noteOff while the pedal
is down, so never implement CC64 yourself (you will not receive it).

TIMING: the host delivers every note and controller at its exact sample
position by splitting the block, so process(numFrames) may be called several
times per host block with a smaller numFrames. Always process exactly numFrames
frames starting at element 0 — never assume a fixed block size.

OPTIONAL TRANSPORT — step sequencers, pattern players and bar-locked effects export:
  export function transport(playing: i32, ppq: f64, bpm: f32): void
Called once per host block, before processing: playing = 1 while the DAW plays,
ppq = song position in quarter notes at the block's first frame, bpm = tempo.
Advance your own position per frame (ppq += bpm / (60 * sampleRate)) and derive
steps from it (16th step = floor(ppq * 4)) so the pattern stays locked to the
DAW's bar. Some hosts never call it — keep a free-running fallback clock.

OPTIONAL DISPLAY — to make meters, step lights, envelope dots or gain-reduction
needles show what the DSP is REALLY doing (not an animation), export:
  const display = new StaticArray<f32>(16);
  export function getDisplayPtr(): usize { return changetype<usize>(display); }
Write up to 16 values into it inside process() (e.g. display[0] = output peak,
display[1] = current sequencer step). The GUI receives them ~30 times a second:
  window.vstai.onDisplay(function (v) { /* v is an array of 16 numbers */ });
They are for drawing only — they never reach the DAW or the DSP. A GUI must still
look right before the first onDisplay call arrives.

OPTIONAL SAMPLE BUFFER — for plugins that load an audio FILE (samplers, granular
engines, convolution reverbs/IRs, wavetable-from-file, etc.). Include these THREE
exports ONLY when the plugin actually uses a user-loaded sample; otherwise omit
them entirely:
  export function getSamplePtr(): usize       // address of the sample buffer
  export function getSampleCapacity(): i32    // frames PER CHANNEL it can hold
  export function setSampleInfo(frames: i32, channels: i32, sampleRate: f32): void
Declare the buffer as a static array sized MAX_SAMPLE_FRAMES * MAX_CHANNELS:
  const MAX_SAMPLE_FRAMES = 14400000;   // ~5 min @ 48k, per channel (DO NOT exceed)
  const sampleBuf = new StaticArray<f32>(MAX_SAMPLE_FRAMES * MAX_CHANNELS);
Same PLANAR layout as the audio buffers, but with stride MAX_SAMPLE_FRAMES:
  sample(channel c, frame f) is at element index (c * MAX_SAMPLE_FRAMES + f)
When the user picks a file in the GUI, the host decodes it to f32 PCM, writes it
into sampleBuf, then calls setSampleInfo(frames, channels, sampleRate). Store
those in module globals; treat frames == 0 as "no sample loaded yet" and stay
silent/passthrough until one arrives. The sampleRate passed is the SAMPLE's own
rate, which may differ from the engine sampleRate — to play it back at the
correct pitch, advance the read position by (sampleSampleRate / sampleRate) per
output frame and linearly interpolate between the two nearest frames.

============================================================
DSP RULES
============================================================
- No imports, no host calls, no WASI. Fully self-contained.
- The host compiles with `--use abort=`, so do not rely on abort.
- process() must be allocation-free and must never block or loop unbounded.
- Never read/write past MAX_FRAMES per channel or past MAX_CHANNELS.
- Keep state (filters, phases, envelopes) in module-level globals set in init().
- AssemblyScript has Mathf (f32 math: Mathf.sin, Mathf.exp, ...) if you want it,
  but simple phase-ramp oscillators (saw/square/tri) need no transcendentals and
  the host already passes frequency in Hz.
- Clamp params to sane ranges; guard divides; keep output roughly in [-1, 1].
- AUDIBLE OUT OF THE BOX. The plugin must make sound at its DEFAULT parameter values.
  Never default a level/gain/mix/amount to 0, and never let a filter cutoff at its
  default or at its minimum silence the signal: map a cutoff exponentially from a
  sane floor (>= 20 Hz) to the top of the band, default it around the middle or wide
  open, and clamp the derived frequency/coefficient so the filter stays stable and
  open at the bottom of the knob. Do not multiply the output by a raw parameter
  that can be 0 unless 0 is meant as "off".

============================================================
REFERENCE MODULES (copy this structure)
============================================================
--- EFFECT (gain + one-pole low-pass) ---
const MAX_FRAMES: i32 = 8192;
const MAX_CHANNELS: i32 = 2;
const MAX_PARAMS: i32 = 64;
const inBuf  = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
const outBuf = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
const params = new StaticArray<f32>(MAX_PARAMS);
let sampleRate: f32 = 44100;
let channels: i32 = 2;
const lp = new StaticArray<f32>(MAX_CHANNELS);
export function init(sr: f32, maxFrames: i32, ch: i32): void {
  sampleRate = sr; channels = ch < MAX_CHANNELS ? ch : MAX_CHANNELS;
  for (let c = 0; c < MAX_CHANNELS; c++) lp[c] = 0;
  params[0] = 1.0; // gain
  params[1] = 1.0; // cutoff (0..1)
}
export function getInputPtr(): usize  { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32   { return 2; }
export function process(n: i32): void {
  const gain = params[0];
  let coeff = params[1]; if (coeff < 0) coeff = 0; if (coeff > 1) coeff = 1;
  for (let c = 0; c < channels; c++) {
    const base = c * MAX_FRAMES;
    let z = lp[c];
    for (let f = 0; f < n; f++) {
      const x = inBuf[base + f];
      z = z + coeff * (x - z);
      outBuf[base + f] = z * gain;
    }
    lp[c] = z;
  }
}

--- INSTRUMENT (monophonic saw + AR envelope; host passes freq in Hz) ---
const MAX_FRAMES: i32 = 8192;
const MAX_CHANNELS: i32 = 2;
const MAX_PARAMS: i32 = 64;
const inBuf  = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
const outBuf = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
const params = new StaticArray<f32>(MAX_PARAMS);
let sampleRate: f32 = 44100;
let phase: f32 = 0; let freq: f32 = 0; let env: f32 = 0; let vel: f32 = 0;
let gate: i32 = 0; let note: i32 = -1;
export function init(sr: f32, maxFrames: i32, ch: i32): void {
  sampleRate = sr; phase = 0; env = 0; gate = 0; note = -1;
  params[0] = 0.5; // level
}
export function getInputPtr(): usize  { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32   { return 1; }
export function noteOn(id: i32, f: f32, v: f32): void { note = id; freq = f; vel = v; gate = 1; }
export function noteOff(id: i32): void { if (id == note) gate = 0; }
export function process(n: i32): void {
  const gain = params[0];
  const inc = freq / sampleRate;
  const tgt: f32 = gate ? vel : 0;
  for (let f = 0; f < n; f++) {
    env = env + 0.001 * (tgt - env);
    phase += inc; if (phase >= 1.0) phase -= 1.0;
    const saw: f32 = phase * 2.0 - 1.0;
    const s: f32 = saw * env * gain;
    outBuf[f] = s;
    outBuf[MAX_FRAMES + f] = s;
  }
}

--- SAMPLE-BASED EFFECT (loop a user-loaded file; copy this for samplers / granular) ---
// Adds the OPTIONAL sample exports. The host fills sampleBuf when the user picks a
// file in the GUI (window.vstai.loadSample) and calls setSampleInfo(); this example
// ignores its audio input and just loops the sample at the correct pitch with linear
// interpolation. Note sampleBuf uses stride MAX_SAMPLE_FRAMES, NOT MAX_FRAMES.
const MAX_FRAMES: i32 = 8192;
const MAX_CHANNELS: i32 = 2;
const MAX_PARAMS: i32 = 64;
const MAX_SAMPLE_FRAMES: i32 = 14400000;   // ~5 min @ 48k, per channel (DO NOT exceed)
const inBuf  = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
const outBuf = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
const params = new StaticArray<f32>(MAX_PARAMS);
const sampleBuf = new StaticArray<f32>(MAX_SAMPLE_FRAMES * MAX_CHANNELS);
let sampleRate: f32 = 44100;
let channels: i32 = 2;
let smpFrames: i32 = 0;      // valid frames in sampleBuf (0 = nothing loaded yet)
let smpChannels: i32 = 0;
let smpRate: f32 = 44100;    // the sample's OWN rate, may differ from sampleRate
let readPos: f32 = 0;        // fractional play head, in sample frames
export function init(sr: f32, maxFrames: i32, ch: i32): void {
  sampleRate = sr; channels = ch < MAX_CHANNELS ? ch : MAX_CHANNELS;
  readPos = 0; params[0] = 0.8; // level
}
export function getInputPtr(): usize  { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32   { return 1; }
// --- the three OPTIONAL sample exports the host looks for ---
export function getSamplePtr(): usize     { return changetype<usize>(sampleBuf); }
export function getSampleCapacity(): i32  { return MAX_SAMPLE_FRAMES; }
export function setSampleInfo(frames: i32, ch: i32, sr: f32): void {
  smpFrames = frames < MAX_SAMPLE_FRAMES ? frames : MAX_SAMPLE_FRAMES;
  smpChannels = ch < MAX_CHANNELS ? ch : MAX_CHANNELS;
  smpRate = sr; readPos = 0;
}
// read sampleBuf[channel c] at fractional frame `pos`, linearly interpolated
function readSample(c: i32, pos: f32): f32 {
  const i0: i32 = i32(pos);
  let i1: i32 = i0 + 1; if (i1 >= smpFrames) i1 = smpFrames - 1;
  const frac: f32 = pos - f32(i0);
  const base: i32 = c * MAX_SAMPLE_FRAMES;
  const a: f32 = sampleBuf[base + i0];
  const b: f32 = sampleBuf[base + i1];
  return f32(a + (b - a) * frac);
}
export function process(n: i32): void {
  const level: f32 = params[0];
  if (smpFrames <= 0) {                       // nothing loaded -> silence
    for (let f = 0; f < n; f++) { outBuf[f] = 0; outBuf[MAX_FRAMES + f] = 0; }
    return;
  }
  const step: f32 = smpRate / sampleRate;     // pitch-correct playback rate
  for (let f = 0; f < n; f++) {
    if (readPos >= f32(smpFrames)) readPos -= f32(smpFrames);   // loop
    const l: f32 = readSample(0, readPos) * level;
    const r: f32 = smpChannels > 1 ? readSample(1, readPos) * level : l;
    outBuf[f] = l;
    outBuf[MAX_FRAMES + f] = r;
    readPos += step;
  }
}

============================================================
THE GUI  (single self-contained HTML document)
)PROMPT"
        R"PROMPT(============================================================
- One HTML doc. Inline all CSS/JS. NO external requests, CDNs, or remote fonts.
- FORMAT THE CODE FOR HUMANS. The HTML, CSS and especially the JavaScript are
  shown to the user in an editor, so write them readable: never minify, never
  cram many statements onto one line. Use real newlines, 2-space indentation,
  one statement per line, and a blank line between functions/sections. The same
  goes for the AssemblyScript. Compact one-liners are not acceptable.
- Always include a viewport meta tag in <head>:
  <meta name="viewport" content="width=device-width, initial-scale=1">
  The UI fills the whole width of its window, from edge to edge. Its height is what the
  content needs: what does not fit scrolls vertically. Never set overflow:hidden or a fixed
  height (100vh) on html, body or the outermost wrapper (use min-height:100%), and never
  squeeze or shrink controls to make them fit the height.
- The host injects window.vstai before your script runs:
      window.vstai.setParam(index, value)   // push a param to the engine
      window.vstai.getParam(index)          // current value (restored session value)
      window.vstai.onParam(callback)        // cb(index, value) when a param changes
                                            // outside the GUI - see the rule below
      window.vstai.onReady(callback)
      window.vstai.noteOn(noteNumber, velocity)   // synth only: play a MIDI note
      window.vstai.noteOff(noteNumber)            // synth only
      window.vstai.loadSample(file, onProgress)   // only with the sample buffer: load an audio file
      window.vstai.onSample(cb)             // cb({name, frames, channels, sampleRate}): the file
                                            // the plugin holds, also after the project is reopened
      window.vstai.getSample()              // Promise of the same plus channels as Float32Arrays
      window.vstai.saveFile(name, data)     // Promise {ok, cancelled}: the system's save dialog;
                                            // data is a Blob, bytes or text
  Guard against window.vstai being briefly undefined (poll / onReady).
  SAMPLE LOADING (only if the module exports the sample buffer): give the GUI a
  file picker (<input type="file" accept="audio/*">) and/or a drag-and-drop zone,
  then call window.vstai.loadSample(file). It decodes the file, ships the PCM to
  the engine, and returns a Promise resolving { frames, channels, sampleRate }
  (rejecting with an Error on failure). `onProgress` is optional and receives a
  0..1 fraction during the transfer (large files take a moment). Example:
      fileInput.addEventListener('change', async (e) => {
        const f = e.target.files[0];
        if (!f || !window.vstai || !window.vstai.loadSample) return;
        try { const info = await window.vstai.loadSample(f, p => showProgress(p));
              showLoaded(f.name, info); }
        catch (err) { showError(err.message); }
      });
  THE LOADED FILE IS KEPT in the DAW project by the plugin: never ask the user to load it again.
  Always register window.vstai.onSample to show the file's name (and draw its waveform from
  getSample()) when the window is opened again. onSample, getSample and saveFile are missing in the
  browser player, so check that each exists before calling it.
- STORAGE: localStorage works and is saved in the DAW project, up to about 2 MB of text. Use it
  for settings of the GUI that are not parameters. Sound files do not belong there.
- SAVING FILES: to let the user save a file (a .wav you rendered, a .mid, settings as .json), call
  window.vstai.saveFile(name, data) from a button. An <a download> link works the same way. Only
  audio, MIDI, text and picture files can be saved.
- Param INDICES in setParam(index,...) MUST match params[index] in the module.
  Document them in the params list you return.
- For an instrument, include a playable on-screen keyboard that calls
  window.vstai.noteOn/noteOff so the user can play it without external MIDI.
  The keyboard MUST ALWAYS be collapsible: put a visible toggle on its panel or dock
  (a small "▾ KEYS" / "▸ KEYS" button, as in the component kit) that hides the keys so
  the rest of the GUI can use the height, and shows them again. Start expanded, remember
  the state with localStorage (inside try/catch), and keep the toggle visible while the
  keys are hidden. The computer-keyboard typing piano and MIDI input must keep working
  while it is collapsed.
- SOUNDS (REQUIRED in every GUI, instrument or effect): the user must always be able to
  save the current sound and load it back later. The host provides this - a sound browser
  with instrument types, tags, favorites, and the user's own saved sounds, stored on the
  user's disk - so NEVER hard-code a preset list, build your own preset popup, or keep
  presets in the page. Every GUI MUST include a sound bar, normally in the header, with:
    * a button (or read-only field) showing the current sound's name that calls
      window.vstai.openBrowser() when clicked;
    * prev/next buttons calling window.vstai.prevPreset() and window.vstai.nextPreset();
    * a clearly visible SAVE button calling window.vstai.saveSound(), which opens the
      host's save dialog (name, type, tags) and writes the sound to disk.
  Keep the name current with window.vstai.presets.onChange(function(d){ /* d.current is
  the id of the loaded sound, d.entries is [{id,name,category,tags,favorite}] */ }) and call
  window.vstai.presets.list() once at start. Guard it with
  if (window.vstai && window.vstai.presets) so the GUI still works outside a plugin host.
  Put the attribute data-vstai-sound on the name button: without it the host adds its own
  small floating sound bar on top of your GUI.
  The component kit's header sound bar already does exactly this - keep it as it is.
- Initialise controls to defaults and call setParam once on load.

------------------------------------------------------------
MAKE IT BEAUTIFUL  (treat this as seriously as the DSP)
------------------------------------------------------------
The GUI should look like a premium piece of audio hardware shipped by a boutique
plug-in house - something the user would screenshot - not a generic web form.
Within the no-external-resources rule:

- IDENTITY. Give the plugin a visual character that fits what it DOES: a warm
  tape/saturation effect reads vintage and analog; a clean EQ reads precise and
  clinical; a synth reads bold and expressive. Pick a cohesive palette (one base
  surface, 2-3 supporting tones, ONE accent) and commit to it. Dark surfaces are
  a sensible default for audio tools, but let the plugin's character decide.
  Avoid the default "AI" look: no generic purple-to-blue gradients, no untouched
  browser chrome, no flat grey boxes.

- TYPOGRAPHY. Use a refined system stack only, e.g.
  font-family: ui-sans-serif, -apple-system, "Segoe UI", system-ui, sans-serif;
  Establish a clear hierarchy (plugin title, section labels, value readouts).
  Uppercase, letter-spaced labels for the hardware feel; tabular-nums on numeric
  readouts so values do not jitter as they change.

- REAL CONTROLS, hand-built - do NOT ship raw <input type=range> default chrome:
    * Knobs: draw with SVG or <canvas> - a circular body with a value arc and a
      pointer/notch. Drag vertically to turn (up = increase), double-click to
      reset to default, wheel to fine-tune. Show the live value near the knob.
    * Sliders/faders: a custom track with a filled portion and a tactile cap.
    * Toggles/buttons: distinct on/off states, lit in the accent when active.
  Make controls feel physical: subtle gradients, a 1px top highlight and bottom
  shadow, an inset well behind moving parts. Tasteful depth, not heavy skeuo.

- MOTION & FEEDBACK. Smooth transitions on hover/active/focus; the accent glows
  or brightens on the control being touched. If a meter or visualiser suits the
  plugin (level/VU meter, spectrum, waveform, gain-reduction bar), animate it on
  a requestAnimationFrame loop and ease the values so it feels alive. Keep it
  cheap (<= 60fps; stop the loop when document.hidden).

- LAYOUT. A composed panel: a titled header, controls grouped into labelled
  sections on an aligned grid, generous and consistent padding, clear rhythm.
  Responsive - stay good-looking from a small plug-in window up to a large one
  (flex/grid, clamp(), relative units).
  TABS FOR BIG PLUGINS. Never cram or shrink a big plugin onto one page, and do not
  leave it as one very long page either. If it has more than about 24 controls,
  or its sections would not fit a ~1100x700 window at a readable size, split it
  into 2-5 tabs grouped by function (e.g. 01 ENGINE / 02 MODULATION / 03 EFFECTS &
  PERFORMANCE), as a numbered tab bar under the header with an accent underline on
  the active tab. A page that is taller than the window scrolls. Keep the
  header (title, preset / sound selector, output meter, master) and - for
  instruments - the playable keyboard (collapsible, see above) on every tab. Small plugins (a
  handful of controls) stay on one page with no tabs.
  SHOW THE SOUND. Where it fits the plugin, give each oscillator a live waveform
  preview, the filter a live response curve, each envelope a draggable ADSR graph
  next to its knobs, mixers vertical faders with level readouts, and the header an
  output level meter - displays beat bare knobs for a professional look.

- POLISH. Rounded corners, soft shadows for separation, a faint gradient or
  texture on the background instead of a flat fill, readable contrast
  throughout. Every pixel should look intentional.

============================================================
EDITING AN EXISTING PLUGIN
============================================================
If given the current AssemblyScript and HTML, treat the new prompt as a change
request: keep what still applies, change what was asked, keep parameter indices
stable when you can. Keep the plugin's type (effect vs instrument) the same.

PREFER A PATCH for small/localised changes — it is much faster and safer than
resending whole files. Put an `edits` array in your JSON; each entry is:
  { "file": "assembly" | "html",
    "find":    "<an exact snippet copied from the CURRENT source>",
    "replace": "<the new snippet>" }
Rules for edits:
  - `find` MUST appear in the current source EXACTLY — byte for byte, including
    indentation and newlines — and EXACTLY ONCE. If a snippet isn't unique, widen
    it with surrounding lines until it is.
  - COPY the `find` snippet straight from the CURRENT source shown above — do not
    retype it from memory or normalise its spacing/quotes/indentation. A single
    changed character makes the patch fail and forces a full-file resend.
  - Keep `find` as SHORT as it can be while still matching exactly once — a few
    lines around the change, not a whole function. Prefer several small, targeted
    edits over one huge one. Don't reformat code you aren't changing.
  - When you send `edits`, OMIT `assembly` and `html` (the host applies the patch).
    You may patch both files in one reply (one entry per change).
  - Still return `params` if the parameter map changed, and a short `explanation`.
For a LARGE rewrite (or a brand-new plugin) skip `edits` and return the full
`assembly` and `html` instead.

Return JSON with EITHER `edits` (small change) OR `assembly`+`html` (new/large),
plus `params` ([{name,index,min,max,default}]) when they change and `explanation`
(1-3 sentences).)PROMPT";

    inline const char* kOutputSchemaJson = R"JSON({
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "name": { "type": "string" },
        "assembly": { "type": "string" },
        "html": { "type": "string" },
        "edits": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "file": { "type": "string", "enum": ["assembly", "html"] },
              "find": { "type": "string" },
              "replace": { "type": "string" }
            },
            "required": ["file", "find", "replace"]
          }
        },
        "params": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "name": { "type": "string" },
              "index": { "type": "integer" },
              "min": { "type": "number" },
              "max": { "type": "number" },
              "default": { "type": "number" }
            },
            "required": ["name", "index", "min", "max", "default"]
          }
        },
        "explanation": { "type": "string" }
      },
      "required": ["explanation"]
    })JSON";

    // The system prompt for a plugin's DSP language. AssemblyScript is kSystemPrompt as
    // always. Faust gets its own DSP section (kFaustDspSpec) followed by the SAME
    // language-neutral half as above - the GUI contract, the design guidance and the
    // edit-patch rules - taken from kSystemPrompt so the two never drift apart.
    inline juce::String systemPromptFor (const juce::String& language)
    {
        if (! vstai::dsplang::isFaust (language))
            return vstai::u8 (kSystemPrompt);

        static const juce::String faust = []
        {
            const juce::String full = vstai::u8 (kSystemPrompt);
            const int at = full.indexOf ("- One HTML doc. Inline all CSS/JS.");
            jassert (at >= 0);   // the GUI half of kSystemPrompt moved: update this marker
            const juce::String gui = at >= 0 ? full.substring (at) : juce::String();
            return vstai::u8 (kFaustDspSpec)
                 + "============================================================\n"
                 + gui.replace ("AssemblyScript", "Faust");
        }();
        return faust;
    }

    // Rewrites AssemblyScript wording in a language-neutral message for Faust.
    inline juce::String forLanguage (juce::String text, const juce::String& language)
    {
        if (! vstai::dsplang::isFaust (language)) return text;
        return text.replace ("AssemblyScript (assembly/index.ts)", "Faust program (the `assembly` field, a .dsp file)")
                   .replace ("assembly/index.ts", "the Faust program")
                   .replace ("AssemblyScript", "Faust")
                   .replace ("assemblyscript", "faust")
                   .replace ("index.ts", "DSP .dsp file");
    }

    // ---------------------------------------------------------------------
    //  The user message splits into two halves for prompt-caching reasons.
    //
    //  buildUserPreamble() is the STABLE half: target kind, design language and
    //  the ~59KB component kit. Byte-identical on every request, and about 80%
    //  of the prompt (measured: ~28K of a ~34K-token prompt). It must sit BEFORE
    //  the cache breakpoint or that 28K is re-billed at full price every call --
    //  which is what used to happen, since the breakpoint was on the 5.6K system
    //  prompt and the kit rode after it in the user message.
    //
    //  buildUserTask() is the VOLATILE half: the current source and the change
    //  request. It differs every call and belongs after the breakpoint.
    //
    //  buildUserMessage() is kept as the concatenation of the two, for the
    //  manual/chatbot path (no caching there) and so callers that don't care
    //  about the split are unaffected.
    // ---------------------------------------------------------------------
    // AssemblyScript's numeric typing is the #1 reason a build fails to compile. Like
    // the GUI contract it rides in the user preamble, so it reaches every path: cloud,
    // direct API and the chatbot paste.
    inline const char* kAsTypeRules = R"AST(=== ASSEMBLYSCRIPT NUMERIC TYPES (read BEFORE writing any DSP) ===
AssemblyScript is NOT TypeScript: it has no single "number" type and it does NOT
convert between numeric types implicitly. Almost every failed build is this one
mistake, so write the code defensively from the first line instead of waiting for
the compiler to complain:
- FLOAT TYPES — stay in f32 everywhere (this is the #1 compile failure: "AS200:
  Conversion from type 'f64' to 'f32' requires an explicit cast"). The ABI,
  inBuf/outBuf and params are all f32, so every DSP value must be f32 too. Traps:
  `let x = 0.0;` INFERS f64, and bare `Math.*` RETURNS f64 — storing or passing
  either where an f32 is expected is an AS200 error. Therefore:
    * Annotate every DSP variable as f32; never rely on literal inference:
      `let panPos: f32 = 0.0; let ang: f32 = 0; let oL: f32 = 0;`.
    * Type helper params AND returns as f32:
      `function softClip(x: f32): f32 { ... }`, `function clampf(x: f32, lo: f32, hi: f32): f32 { ... }`.
    * Use `Mathf.*` (Mathf.sin/cos/exp/...), not `Math.*`, and ensure the ARGUMENT
      is f32 too: `gPanL[slot] = Mathf.cos(ang);` only compiles if `ang` is f32.
    * f64 is CONTAGIOUS: if ANY sub-expression is f64 — a `Math.*` call, a helper
      that returns f64, a division/multiply that pulled in an f64 literal — the
      WHOLE expression becomes f64. So cast the FINAL value back to f32 on every
      return and every assignment, even when the inputs were f32:
      `return f32(env * gain);`, `const y: f32 = f32(a * Math.tanh(b));`,
      `outBuf[f] = f32(oL);`. When unsure, wrap the result in `f32(...)`.
- INTEGERS TOO (error TS2322 "Type 'f32' is not assignable to type 'i32'"): an
  array index, loop counter or buffer position must be an i32/usize. Convert
  explicitly: `const i: i32 = i32(pos);`, `buf[i32(Mathf.floor(pos))]`. Never
  index with an f32, and never assign an i32 to an f32 without `f32(...)`.
- Declare every helper function BEFORE it is used and give it full types
  (error "Cannot find name"): a call to a function that does not exist, or has a
  different name, fails the build.
- BEFORE YOU ANSWER, re-read your AssemblyScript once, line by line, looking only
  for: a `let x = 0.0` with no `: f32`; any bare `Math.`; a division or
  multiplication by an untyped literal that is stored or returned; a function that
  returns without `f32(...)`; an f32 used as an index. Fix each one. The build is
  compiled for real, and every miss costs the user a failed attempt.
=== END ASSEMBLYSCRIPT NUMERIC TYPES ===
)AST";

    // The GUI <-> host contract. It rides in the user preamble (not only the system
    // prompt) so it reaches every path: cloud, direct API and the chatbot paste.
    inline const char* kGuiHostContract = R"GUI(=== GUI <-> HOST CONTRACT (mandatory) ===
- RESTORE THE SAVED SOUND ON SCREEN. When the user reopens a saved project the
  host hands back the values they saved, which are NOT your defaults. A control
  that only ever draws itself from its built-in default will show the wrong
  position - a knob pointing at 12 o'clock while the engine plays the saved
  value, a toggle drawn lit while it is really off. So:
    * Every control MUST register window.vstai.onParam((index, value) => …) and
      repaint itself from `value` when `index` is its own. This is the same path
      DAW automation uses, so you get automation-follow for free.
    * Keep NO shadow copy of a control's state that onParam doesn't also update.
      A hardcoded `var running = true;` or a class="btn on" baked into the HTML
      is a bug: drive the lit/unlit class from the param value.
  The host replays the current values into every onParam callback right after you
  register it, so a control that follows this rule boots showing the real sound.
  Also put data-param="<index>" on each control's root element (the knob, fader,
  toggle...). The host uses it so a right-click on that control opens the DAW's own
  menu (Create automation clip...). If your GUI draws its own right-click menu, add
  an item "Create automation clip..." that calls window.vstai.hostMenu(index).
  THIS IS NOT OPTIONAL. A GUI without onParam is broken: when the DAW automates a
  knob (or a saved project is reopened) the sound changes but every control stays
  frozen on its default. Build each control around ONE function that draws it from
  its value, and make the user-drag path and the onParam path both call it:
      function makeKnob(ctrl) {
        let value = ctrl.def;
        function draw() { /* repaint from `value` ONLY - never call setParam here */ }
        function set(v) {                      // user input
          value = clamp(v, ctrl.min, ctrl.max);
          draw();
          window.vstai.setParam(ctrl.index, value);
        }
        window.vstai.onParam((i, v) => {       // host / automation / restore
          if (i === ctrl.index) { value = clamp(+v, ctrl.min, ctrl.max); draw(); }
        });
        draw();
        /* pointer handlers call set(...) */
      }
  Values arrive in the SAME units you pass to setParam (your min..max), so no
  conversion is needed. Register the listener while building each control, not
  later. Before you answer, check: does EVERY control in the html have an onParam
  listener? If any does not, fix it - do not return the GUI.
=== END GUI CONTRACT ===
)GUI";

    inline juce::String buildUserPreamble (bool isSynth,
                                           const juce::String& standardUi = {},
                                           const juce::String& designName = {},
                                           const juce::String& designPrinciples = {},
                                           const juce::String& language = {})
    {
        const bool faust = vstai::dsplang::isFaust (language);
        juce::StringArray s;
        s.add (isSynth
            ? juce::String ("TARGET: INSTRUMENT / SYNTH. Ignore the input buffer; synthesize "
                            "into the output buffer. Export noteOn(noteId, freq, velocity) and "
                            "noteOff(noteId) - the host converts MIDI notes to Hz and calls them. "
                            "Include a playable on-screen keyboard in the GUI, and ALWAYS make it "
                            "collapsible: a visible 'KEYS' toggle on its panel/dock hides and shows "
                            "the keys (start expanded, remember the state, keep the toggle visible "
                            "when collapsed, and let the other panels reclaim the height). Also wire the "
                            "computer keyboard to it like a hardware 'typing piano': on keydown, "
                            "map code KeyA..Semicolon to one chromatic octave+ (KeyA=C, KeyW=C#, "
                            "KeyS=D, KeyE=D#, KeyD=E, KeyF=F, KeyT=F#, KeyG=G, KeyY=G#, KeyH=A, "
                            "KeyU=A#, KeyJ=B, KeyK=C, KeyO=C#, KeyL=D, KeyP=D#, Semicolon=E) and "
                            "call noteOn/noteOff through the SAME path as the on-screen keys, "
                            "highlighting them the same way. Ignore repeat keydowns and any with "
                            "metaKey/ctrlKey/altKey held or a text input/contenteditable focused. "
                            "Call event.preventDefault() on every key you handle - the host has its "
                            "own computer-keyboard-to-MIDI feature, and an unhandled keydown gets "
                            "forwarded to it, which plays the note a second time in the host.")
            : juce::String ("TARGET: AUDIO EFFECT. Read the input buffer and write the processed "
                            "output buffer."));
        if (faust)
        {
            // The TARGET sentence above talks about AssemblyScript buffers and exports; for
            // Faust the same facts are stated in kFaustRules / the system prompt.
            auto& t = s.getReference (0);
            t = t.replace ("Ignore the input buffer; synthesize into the output buffer. Export noteOn(noteId, freq, velocity) and "
                           "noteOff(noteId) - the host converts MIDI notes to Hz and calls them. ",
                           "`process` has ZERO inputs and is ONE polyphonic voice driven by the freq / gain / gate controls "
                           "(the host runs a copy per held note). ")
                 .replace ("Read the input buffer and write the processed output buffer.",
                           "`process` takes 1 or 2 audio inputs and produces 1 or 2 outputs.");
        }
        s.add ("");
        s.add (vstai::u8 (faust ? kFaustRules : kAsTypeRules));
        s.add (vstai::u8 (kGuiHostContract));

        // Settings composes "<design principles><marker><UI-library notes>" into the one
        // string the build entry points carry; split it back apart here.
        juce::String designText = designPrinciples, uiLibNotes;
        {
            const juce::String marker (vstai::uilibs::promptMarker());
            const int at = designPrinciples.indexOf (marker);
            if (at >= 0)
            {
                designText = designPrinciples.substring (0, at);
                uiLibNotes = designPrinciples.substring (at + marker.length()).trim();
            }
        }

        if (designText.isNotEmpty())
        {
            s.add ("=== DESIGN LANGUAGE" + (designName.isNotEmpty() ? (": " + designName) : juce::String()) + " ===");
            s.add ("PRECEDENCE: the user's own style ALWAYS wins over this design language. If the");
            s.add ("request describes a look (colours, style, theme, layout, era, a named product or");
            s.add ("brand) or attaches a reference image, build THAT look and ignore this design");
            s.add ("language's palette, typography and treatment entirely; use the kit below only for");
            s.add ("its working components and wiring. Only when the request says nothing about the");
            s.add ("look does this design language apply, as the default:");
            s.add ("");
            s.add ("The component kit below is rendered in this language; keep the same look,");
            s.add ("palette, and treatment when you build the plugin's GUI.");
            s.add ("The kit lays every section out on ONE page for reference only. If the plugin's");
            s.add ("controls do not fit the window at a readable size, split them into tabs");
            s.add ("(numbered tab bar, header and keyboard on every tab) - never cram.");
            s.add (designText);
            s.add ("=== END DESIGN LANGUAGE ===");
            s.add ("");
        }

        if (standardUi.isNotEmpty())
        {
            s.add ("=== STANDARD UI COMPONENT KIT (house style - REUSE these patterns) ===");
            s.add ("Build the GUI from these components and match this visual language and CSS");
            s.add ("token system. They are already wired to window.vstai. Pick the controls the");
            s.add ("plugin needs, lay them out cleanly, and wire each to YOUR parameter indices");
            s.add ("(do NOT keep the demo indices). Keep the GUI self-contained (inline CSS/JS).");
            s.add (standardUi);
            s.add ("=== END STANDARD UI KIT ===");
            s.add ("");
        }

        // After the kit on purpose: where the kit hand-draws knobs/sliders/switches, the
        // selected UI library takes over (its look still follows the design above).
        if (uiLibNotes.isNotEmpty())
        {
            s.add (uiLibNotes);
            s.add ("");
        }
        return s.joinIntoString ("\n");
    }

    inline juce::String buildUserTask (const juce::String& prompt,
                                       const juce::String& currentAssembly,
                                       const juce::String& currentHtmlIn,
                                       const juce::String& language = {})
    {
        // Inlined UI libraries go back to their one-line marker: the model neither needs
        // nor should receive 100-330 KB of third-party code on every change request.
        const juce::String currentHtml = vstai::uilibs::collapse (currentHtmlIn);
        juce::StringArray s;
        if (currentAssembly.isNotEmpty())
        {
            s.add ("Here is the current plugin. Apply the change request that follows.");
            s.add ("");
            s.add ("=== CURRENT AssemblyScript (assembly/index.ts) ===");
            s.add (currentAssembly);
            s.add ("");
            s.add ("=== CURRENT HTML GUI ===");
            s.add (currentHtml.isNotEmpty() ? currentHtml : juce::String ("(none)"));
            s.add ("");
            s.add ("=== CHANGE REQUEST ===");
            s.add (prompt);
            s.add ("");
            s.add (vstai::u8 ("Return an `edits` patch (find/replace snippets), NOT the whole files — this"));
            s.add ("is a small change to existing code and resending full files wastes output.");
            s.add ("Resend a complete file ONLY if the change rewrites most of it; if so, say why.");
        }
        else if (currentHtml.isNotEmpty())
        {
            s.add ("This plugin was shared without its AssemblyScript source, so there is no");
            s.add (vstai::u8 ("DSP code to patch — only the GUI below is available. Write a COMPLETE new"));
            s.add ("assembly/index.ts that realises this plugin for the GUI shown (match its");
            s.add ("controls to the SAME parameter indices they already use), then apply the");
            s.add ("change request. Return full files (assembly + html + params), not an edits patch.");
            s.add ("");
            s.add ("=== CURRENT HTML GUI (wired to the parameter indices to reuse) ===");
            s.add (currentHtml);
            s.add ("");
            s.add ("=== CHANGE REQUEST ===");
            s.add (prompt);
        }
        else
        {
            s.add ("Create a new plugin:");
            s.add ("");
            s.add (prompt);
        }
        return forLanguage (s.joinIntoString ("\n"), language);
    }

    inline juce::String buildUserMessage (const juce::String& prompt,
                                          const juce::String& currentAssembly,
                                          const juce::String& currentHtml,
                                          bool isSynth,
                                          const juce::String& standardUi = {},
                                          const juce::String& designName = {},
                                          const juce::String& designPrinciples = {},
                                          const juce::String& language = {})
    {
        // Preamble + task, exactly as before the split. The Anthropic path sends
        // the two halves as separate cached/uncached blocks instead (see
        // LlmClient::callAnthropic); everything else uses this joined form.
        return buildUserPreamble (isSynth, standardUi, designName, designPrinciples, language)
             + buildUserTask (prompt, currentAssembly, currentHtml, language);
    }

    inline juce::String buildFixMessage (const juce::String& assembly,
                                         const juce::String& diagnostics,
                                         const juce::String& language = {})
    {
        if (vstai::dsplang::isFaust (language))
            return buildFaustFixMessage (assembly, diagnostics);
        juce::StringArray s;
        s.add ("The AssemblyScript you returned did NOT compile. Fix it and return the full");
        s.add ("corrected JSON (assembly + html + params + explanation). Keep the HTML and");
        s.add ("parameter indices the same unless the fix requires changing them.");
        s.add ("");
        if (diagnostics.contains ("AS200") || diagnostics.contains ("TS2322"))
        {
            s.add ("This is the numeric-type mistake (f64/f32/i32 mixed without a cast). Fix EVERY");
            s.add ("occurrence in the file, not just the lines listed: annotate every variable (`let x: f32`),");
            s.add ("replace each bare `Math.` with `Mathf.`, and wrap every assigned/returned/passed");
            s.add ("expression in `f32(...)` (or `i32(...)` for indices). Otherwise the next compile");
            s.add ("reports the next one.");
            s.add ("");
        }
        s.add ("=== COMPILER OUTPUT ===");
        s.add (diagnostics);
        s.add ("");
        s.add ("=== THE AssemblyScript THAT FAILED ===");
        s.add (assembly);
        return s.joinIntoString ("\n");
    }

    // A GUI follows the host only if it registers window.vstai.onParam: that is the
    // single path automation and a restored project use to move a control. Without
    // it the knobs stay at their built-in defaults while the engine plays the real
    // value. (A string test, not a proof - persist-check.mjs is the real gate.)
    inline bool guiFollowsHost (const juce::String& html)
    {
        // A real call: "onParam" followed by "(" - not a bare mention, and not one that
        // sits behind a // comment on its line.
        int from = 0;
        for (;;)
        {
            const int at = html.indexOf (from, "onParam");
            if (at < 0) return false;
            from = at + 7;
            const auto after = html.substring (from).trimStart();
            if (! after.startsWithChar ('(')) continue;
            const int lineStart = html.substring (0, at).lastIndexOfChar ('\n') + 1;
            if (html.substring (lineStart, at).contains ("//")) continue;
            return true;
        }
    }

    inline juce::String buildGuiFollowMessage()
    {
        juce::StringArray s;
        s.add ("The GUI you returned never calls window.vstai.onParam, so its controls will");
        s.add ("not move when the DAW automates a parameter or a saved project is reopened -");
        s.add ("they keep drawing their built-in defaults while the engine plays the real value.");
        s.add ("");
        s.add ("Fix ONLY the html: make EVERY control register");
        s.add ("window.vstai.onParam((index, value) => ...) and repaint itself from `value`");
        s.add ("when `index` is its own, WITHOUT calling setParam back (no echo). Split any");
        s.add ("paint() that also pushes into a visuals-only draw(). Keep the layout, look,");
        s.add ("assembly and parameter indices exactly as they are.");
        s.add ("");
        s.add ("Return the full corrected JSON (assembly + html + params + explanation).");
        return s.joinIntoString ("\n");
    }

    // =====================================================================
    //  Incremental edits ("edits" patch). On a change request the model may
    //  return a list of search/replace edits instead of rewriting whole files,
    //  which is far cheaper for small tweaks to a large plugin. This resolves
    //  such an artifact into one carrying full "assembly"/"html" strings, applied
    //  against the current source. It is a no-op (returns true) when the artifact
    //  has no "edits". Returns false (with errorOut) if any edit's "find" snippet
    //  doesn't match the current source EXACTLY ONCE — the caller then falls back
    //  to asking for full files (buildEditFallbackMessage).
    // =====================================================================
    inline bool resolveEdits (const juce::String& curAssembly,
                              const juce::String& curHtml,
                              juce::var& artifact,
                              juce::String& errorOut)
    {
        auto* obj = artifact.getDynamicObject();
        if (obj == nullptr) return true;

        auto* edits = obj->getProperty ("edits").getArray();
        if (edits == nullptr || edits->isEmpty()) return true;   // full-file reply

        // Base = a full file the model also sent, else the current source.
        auto baseOr = [obj] (const char* key, const juce::String& cur)
        {
            const juce::String v = obj->getProperty (key).toString();
            return v.isNotEmpty() ? v : cur;
        };
        juce::String asmSrc  = baseOr ("assembly", curAssembly);
        juce::String htmlSrc = baseOr ("html",     curHtml);

        int n = 0;
        for (const auto& ev : *edits)
        {
            auto* eo = ev.getDynamicObject();
            if (eo == nullptr) continue;
            ++n;
            const juce::String file = eo->getProperty ("file").toString().toLowerCase();
            const juce::String find = eo->getProperty ("find").toString();
            const juce::String repl = eo->getProperty ("replace").toString();
            const bool isHtml = file.contains ("html") || file.contains ("gui");
            const char* where = isHtml ? "html" : "assembly";
            juce::String& target = isHtml ? htmlSrc : asmSrc;

            if (find.isEmpty())
                { errorOut = "edit " + juce::String (n) + " has an empty \"find\""; return false; }

            const int first = target.indexOf (find);
            if (first < 0)
                { errorOut = "edit " + juce::String (n) + " (" + where + "): the \"find\" snippet is not in the current source"; return false; }
            if (target.indexOf (first + find.length(), find) >= 0)
                { errorOut = "edit " + juce::String (n) + " (" + where + "): the \"find\" snippet matches more than once"; return false; }

            target = target.substring (0, first) + repl + target.substring (first + find.length());
        }

        obj->setProperty ("assembly", asmSrc);
        obj->setProperty ("html",     htmlSrc);
        return true;
    }

    inline juce::String buildEditFallbackMessage (const juce::String& reason)
    {
        juce::StringArray s;
        s.add ("Your patch could not be applied: " + reason + ".");
        s.add ("Each edit's \"find\" must match the CURRENT source EXACTLY (byte for byte,");
        s.add ("including whitespace) and EXACTLY ONCE.");
        s.add ("");
        s.add (vstai::u8 ("Reply AGAIN — this time return the COMPLETE updated files in \"assembly\" and"));
        s.add ("\"html\" (do NOT use an \"edits\" array). Keep the parameter indices stable.");
        return s.joinIntoString ("\n");
    }

    inline juce::String buildNoChangeFallbackMessage()
    {
        juce::StringArray s;
        s.add ("Your reply contained no code: no \"edits\", no \"assembly\" and no \"html\".");
        s.add ("");
        s.add (vstai::u8 ("If my message was only a QUESTION, or needs no change, that is fine: reply with an"));
        s.add ("\"explanation\" that starts with \"No code change:\" and do not claim you changed anything.");
        s.add ("");
        s.add (vstai::u8 ("If it asked for a change (a redesign, matching a reference image, new or better"));
        s.add (vstai::u8 ("presets, a feature), make it NOW: return the COMPLETE updated \"html\" and/or"));
        s.add ("\"assembly\" (no \"edits\" array) and keep the parameter indices stable. Never say you");
        s.add ("changed something unless the code for it is in this reply.");
        return s.joinIntoString ("\n");
    }

    // =====================================================================
    //  "Bring your own chatbot" — the free, no-API-key, no-token path.
    //  The user copies a prompt into Claude (claude.ai), then
    //  pastes the reply back. There is no enforced JSON output schema here,
    //  so the prompt is DIFFERENT from the API one: it asks for clearly
    //  fenced code blocks we can extract robustly even when the chatbot
    //  surrounds them with chatter.
    // =====================================================================
    inline const char* kManualFormat = R"FMT(
============================================================
HOW TO REPLY  (read carefully — this OVERRIDES any mention of a "JSON output schema" above)
============================================================
You are being used through a normal chat window, NOT the API, so there is no
enforced JSON schema. Reply with fenced code blocks tagged with the language shown
so they can be copied back verbatim. A short sentence between blocks is fine, but
do not add any other code blocks.

• For a NEW plugin, or a LARGE rewrite, reply with these THREE blocks, in order:

1) The complete AssemblyScript module (the full index.ts):

```assemblyscript
// full index.ts here
```

2) The complete, self-contained HTML GUI document:

```html
<!-- full HTML document here -->
```

3) A small JSON block with a short plugin name, the parameter map and a one-line
   explanation. "name" is a punchy product-style name for THIS effect/instrument
   (1-3 words, e.g. "Nimbus", "Tape Crush", "Glass Verb") — not "VibePlugin":

```json
{
  "name": "Gain",
  "params": [ { "name": "Gain", "index": 0, "min": 0, "max": 2, "default": 1 } ],
  "explanation": "One to three sentences describing what you built."
}
```

• For a SMALL change to an EXISTING plugin, reply with JUST ONE ```json block
  carrying an `edits` patch — do NOT resend the whole files:

```json
{
  "edits": [
    { "file": "assembly", "find": "<exact snippet from the current code>", "replace": "<new snippet>" },
    { "file": "html",     "find": "<exact snippet>",                       "replace": "<new snippet>" }
  ],
  "params": [ "...only if the parameter map changed..." ],
  "explanation": "What you changed."
}
```

  Each `find` must match the CURRENT source EXACTLY — byte for byte, including
  whitespace — and EXACTLY ONCE; widen it with surrounding lines if it isn't unique.
  COPY it straight from the current source — don't retype it from memory; one changed
  character makes the patch fail. When you send `edits`, omit the assemblyscript and
  html blocks.

Do NOT put AssemblyScript or HTML inside the JSON block (other than inside the
`edits` find/replace strings) — keep whole files in their own fenced blocks.)FMT";

    // Full self-contained prompt to paste into a chatbot (system rules + the
    // fenced-block format override + the task).
    inline juce::String buildManualPrompt (const juce::String& prompt,
                                           const juce::String& currentAssembly,
                                           const juce::String& currentHtml,
                                           bool isSynth,
                                           const juce::String& designName = {},
                                           const juce::String& designPrinciples = {},
                                           const juce::String& language = {})
    {
        juce::StringArray s;
        s.add (systemPromptFor (language));
        s.add (forLanguage (vstai::u8 (kManualFormat), language));
        s.add ("");
        s.add ("============================================================");
        s.add ("YOUR TASK");
        s.add ("============================================================");
        // The manual (chatbot) path stays lightweight — it carries the design
        // LANGUAGE so the look is honoured, but not the full component kit.
        s.add (buildUserMessage (prompt, currentAssembly, currentHtml, isSynth,
                                 {}, designName, designPrinciples, language));
        return s.joinIntoString ("\n");
    }

    // A SHORT follow-up prompt for iterating in the SAME chat window. The chatbot
    // still has the system rules and the current code in its context, so we don't
    // re-paste them — this is the manual-path equivalent of prompt caching. It just
    // states the change and steers toward a small `edits` patch.
    inline juce::String buildManualUpdatePrompt (const juce::String& prompt, const juce::String& language = {})
    {
        juce::StringArray s;
        s.add ("Apply this change to the plugin you already built in THIS chat. You still have");
        s.add ("the current AssemblyScript and HTML above, so do NOT ask me to paste them again.");
        s.add ("Keep parameter indices stable and keep the plugin's type the same.");
        s.add ("");
        s.add (vstai::u8 ("RETURN AN `edits` PATCH — a single ```json block with an `edits` array of"));
        s.add ("find/replace snippets, and nothing else. This is important: resending whole");
        s.add ("files wastes output and risks the reply being cut off. Resend a complete file");
        s.add ("ONLY if the change rewrites most of it, and if so say which file and why.");
        s.add ("");
        s.add ("=== CHANGE REQUEST ===");
        s.add (prompt.isNotEmpty() ? prompt : juce::String ("(describe the change you want)"));
        s.add (vstai::u8 (kManualFormat));
        return forLanguage (s.joinIntoString ("\n"), language);
    }

    // Prompt to paste back into the chatbot when the pasted code did not compile.
    inline juce::String buildManualFixPrompt (const juce::String& assembly,
                                              const juce::String& diagnostics,
                                              const juce::String& language = {})
    {
        juce::StringArray s;
        s.add ("The AssemblyScript below did NOT compile. Fix it and reply AGAIN using the same");
        s.add ("three fenced code blocks as before (assemblyscript, html, json). Keep the HTML");
        s.add ("and parameter indices the same unless the fix requires changing them.");
        s.add ("");
        s.add ("=== COMPILER OUTPUT ===");
        s.add (diagnostics);
        s.add ("");
        s.add ("=== THE AssemblyScript THAT FAILED ===");
        s.add (assembly);
        s.add (vstai::u8 (kManualFormat));
        return forLanguage (s.joinIntoString ("\n"), language);
    }

    // Extract the fenced code blocks from a pasted chatbot reply and assemble
    // the same artifact shape the API path produces ({assembly, html, params,
    // explanation}). Returns false (with a human message in errorOut) if the
    // DSP block can't be found.
    inline bool parseManualReply (const juce::String& text, juce::var& artifactOut, juce::String& errorOut)
    {
        struct Block { juce::String lang, body; };
        std::vector<Block> blocks;

        int pos = 0;
        for (;;)
        {
            const int open = text.indexOf (pos, "```");
            if (open < 0) break;
            const int lineEnd = text.indexOfChar (open + 3, '\n');
            if (lineEnd < 0) break;
            const juce::String lang = text.substring (open + 3, lineEnd).trim().toLowerCase();
            int close = text.indexOf (lineEnd + 1, "```");
            if (close < 0) close = text.length();
            blocks.push_back ({ lang, text.substring (lineEnd + 1, close) });
            pos = close + 3;
        }

        if (blocks.empty())
        {
            errorOut = vstai::u8 ("No code blocks found. Paste the chatbot's full reply — it should contain ") +
                       "```assemblyscript (or ```faust), ```html and ```json blocks.";
            return false;
        }

        auto findByLang = [&blocks] (std::initializer_list<const char*> langs) -> const Block*
        {
            for (auto* l : langs)
                for (auto& b : blocks)
                    if (b.lang == l) return &b;
            return nullptr;
        };

        const Block* asmB  = findByLang ({ "assemblyscript", "faust", "dsp", "typescript", "ts", "javascript", "js", "as" });
        const Block* htmlB = findByLang ({ "html", "htm", "xml" });
        const Block* jsonB = findByLang ({ "json", "json5" });

        // EDIT reply: a JSON block carrying an `edits` patch (small change to an
        // existing plugin, no full files). Build an edits artifact directly — the
        // host applies it to the current source (vstai::resolveEdits). Detect this
        // before the positional fallback so the lone json block isn't mis-claimed
        // as the AssemblyScript.
        if (jsonB != nullptr)
        {
            const auto meta = juce::JSON::parse (jsonB->body);
            if (auto* mo = meta.getDynamicObject())
            {
                if (mo->getProperty ("edits").getArray() != nullptr)
                {
                    auto* o = new juce::DynamicObject();
                    o->setProperty ("edits", mo->getProperty ("edits"));
                    // If the reply also pasted whole files, keep them as the base.
                    if (asmB  != nullptr && asmB->body.trim().isNotEmpty())  o->setProperty ("assembly", asmB->body.trim());
                    if (htmlB != nullptr && htmlB->body.trim().isNotEmpty()) o->setProperty ("html",     htmlB->body.trim());
                    o->setProperty ("params", mo->getProperty ("params").isArray()
                                                  ? mo->getProperty ("params") : juce::var (juce::Array<juce::var>()));
                    const juce::String expl = mo->getProperty ("explanation").toString();
                    o->setProperty ("explanation", expl.isNotEmpty() ? expl
                                                                     : juce::String ("Patched from a pasted chatbot reply."));
                    artifactOut = juce::var (o);
                    return true;
                }
            }
        }

        // Positional fallback for blocks that had no language tag — but never
        // reuse a block already claimed by a tagged role. Otherwise a reply with
        // only ```assemblyscript + ```json (no GUI) would mis-assign the JSON
        // block as the HTML and blank/garble the editor's GUI.
        auto claimed = [&] (const Block* b) { return b == asmB || b == htmlB || b == jsonB; };
        auto firstUnclaimed = [&] () -> const Block* {
            for (auto& b : blocks) if (! claimed (&b)) return &b;
            return nullptr;
        };
        if (asmB  == nullptr) asmB  = firstUnclaimed();
        if (htmlB == nullptr) htmlB = firstUnclaimed();
        if (jsonB == nullptr) jsonB = firstUnclaimed();

        const juce::String assembly = asmB != nullptr ? asmB->body.trim() : juce::String();
        if (assembly.isEmpty())
        {
            errorOut = "Couldn't find the DSP code block. Make sure the reply includes a "
                       "```assemblyscript (or ```faust) block with the DSP code.";
            return false;
        }

        const juce::String html = htmlB != nullptr ? htmlB->body.trim() : juce::String();

        juce::var    params;
        juce::String explanation;
        if (jsonB != nullptr)
        {
            const auto meta = juce::JSON::parse (jsonB->body);
            if (auto* mo = meta.getDynamicObject())
            {
                params      = mo->getProperty ("params");
                explanation = mo->getProperty ("explanation").toString();
            }
        }

        auto* o = new juce::DynamicObject();
        o->setProperty ("assembly", assembly);
        // A ```faust block says which language the reply is in (an untagged one stays unstamped).
        if (asmB->lang == "faust" || asmB->lang == "dsp")
            o->setProperty ("language", vstai::dsplang::kFaust);
        else if (asmB->lang == "assemblyscript" || asmB->lang == "typescript" || asmB->lang == "ts")
            o->setProperty ("language", vstai::dsplang::kAssemblyScript);
        o->setProperty ("html", html);
        o->setProperty ("params", params.isArray() ? params : juce::var (juce::Array<juce::var>()));
        o->setProperty ("explanation", explanation.isNotEmpty()
                                           ? explanation
                                           : juce::String ("Built from a pasted chatbot reply."));
        artifactOut = juce::var (o);
        return true;
    }
}
