// player.js — static player: loads a published .vstai and runs its WASM DSP live.
//
// No server: the whole plugin (GUI HTML, params, and the compiled WASM as base64)
// lives in data/<id>.vstai. We fetch it, decode the WASM in the browser, and run it
// in an AudioWorklet (worklet.js) with the SAME ABI as the desktop host.

import { loadDownloads, webclapLink, vst3Menu, nativeMenu } from "./dl.js";
import { setupMidiPanel } from "./midi.js";

const $ = (id) => document.getElementById(id);
const qs = new URLSearchParams(location.search);
const RENAMED = { "rosinwood-violin": "rosewood-violin", "rosinwood-strings": "rosewood-strings" }; // old links go on working
const id = RENAMED[qs.get("id")] || qs.get("id") || "";
const inPage = qs.get("page") === "1";        // set into another web page: no title bar, as tall as it needs
const embed = qs.get("embed") === "1";       // embedded mode: slim chrome, GUI fills the pane
const autostart = qs.get("autostart") === "1"; // begin audio immediately (uses sticky activation)
const intro = qs.get("intro") === "1";         // homepage: the GUI runs a staged "build" animation

// Rosewood is black and silver, and so is everything around it
const silver = id.startsWith("rosewood-");
if (silver) document.body.classList.add("silver");
const gold = id === "goldmessing"; // and Goldmessing black and gold
if (gold) document.body.classList.add("gold");
const INK = gold ? { line: "#f0c662", low: "#8f6318", high: "#fff0bf" } : silver ? { line: "#e9ecf1", low: "#6d737e", high: "#f7f8fa" } : { line: "#4f8dff", low: "#3a63d6", high: "#9d7bff" };

let ctx, node, meta, wasmBytes;
let inputNode = null;        // current effect input source feeding `node`
let onSequence = null;       // the MIDI panel's listener for the worklet's playback messages
let starting = null;         // the promise of start(), so that Play can wait for the audio graph
let analyser = null;         // view-only scope/EQ tap on the output

// remember the chosen effect input (shared across gallery items, per-origin) so
// switching plugins keeps whatever sample/tone you were auditioning.
const INPUT_KEY = "vstai.gallery.input";
function saveInput(kind, file) {
  try { localStorage.setItem(INPUT_KEY, JSON.stringify({ kind, file: file || "" })); } catch {}
}
function loadSavedInput() {
  try { return JSON.parse(localStorage.getItem(INPUT_KEY) || "null"); } catch { return null; }
}

function setStatus(t) { $("status").textContent = t; }
// post a control message down into the sandboxed GUI iframe (arp lifecycle, etc.)
function postToGui(m) {
  const f = $("gui");
  if (f && f.contentWindow) { try { f.contentWindow.postMessage(Object.assign({ __vstai: 1 }, m), "*"); } catch (e) {} }
}

// base64 → ArrayBuffer (the .vstai stores the module as wasmBase64)
function b64ToBytes(b64) {
  const bin = atob(b64 || "");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

async function boot() {
  if (!id) { setStatus("No plugin id."); return; }
  let doc;
  try {
    doc = await (await fetch("data/" + encodeURIComponent(id) + ".vstai", { cache: "no-cache" })).json();
  } catch (e) { setStatus("Could not load plugin: " + e.message); return; }
  if (!doc || !doc.wasmBase64) { setStatus("This .vstai has no compiled WASM."); return; }

  meta = {
    name: doc.name || "Untitled",
    isInstrument: !!doc.isInstrument,
    explanation: doc.explanation || "",
    params: doc.params || [],
    html: doc.html || "",
    presets: doc.presets || [],
    midiParts: Array.isArray(doc.midiParts) ? doc.midiParts.map(String).slice(0, 63) : null, // instruments a MIDI part can have
  };
  wasmBytes = b64ToBytes(doc.wasmBase64);

  $("name").textContent = meta.name;
  $("badge").textContent = meta.isInstrument ? "SYNTH" : "EFFECT";
  $("badge").classList.add(meta.isInstrument ? "synth" : "fx");
  $("download").href = "data/" + encodeURIComponent(id) + ".vstai";
  $("download").setAttribute("download", id + ".vstai");
  // WebCLAP bundle / signed VST3 zips, when published (dl.js; both manifests are optional).
  loadDownloads().then((dl) => {
    const slot = $("dls");
    const extras = [nativeMenu(dl, id, "btn"), vst3Menu(dl, id, "btn"), webclapLink(dl, id, "btn")].filter(Boolean);
    slot.prepend(...extras);
  });
  document.title = "VibePlugin · " + meta.name;
  setStatus("Loaded. Press Start audio.");
  if (meta.isInstrument && !intro) {
    setupMidiPanel({
      pluginId: id, instruments: meta.midiParts, setStatus,
      start: async () => { await start(); tryResume(); },
      send: (m) => { if (node) node.port.postMessage(m); }, settings: useSettings,
    }).then((listener) => { onSequence = listener; }, (e) => setStatus("MIDI: " + e.message));
  }

  if (!embed) {
    // on its own page the plugin is there at once; touching it starts the sound
    $("guiWrap").hidden = false;
    renderGui();
    $("deck").hidden = false;
    populatePresetSelect();
    if (meta.isInstrument) { $("kbdWrap").hidden = false; buildKeyboard(); updateOctaveLabel(); }
  } else {
    document.body.classList.add("embed");
    if (autostart) {
      // selected from the gallery: bring up audio right away (sticky activation
      // from the click usually allows it; otherwise the first key/click resumes).
      start();
    } else {
      // show the GUI immediately so the panel looks live before audio.
      $("guiWrap").hidden = false;
      renderGui();
      // intro mode: the GUI runs a staged build and signals when to bring in the
      // deck/keyboard (so the keys land last, under the "try it out" caption).
      if (!intro) {
        $("deck").hidden = false;
        if (meta.isInstrument) { $("kbdWrap").hidden = false; buildKeyboard(); updateOctaveLabel(); }
        populatePresetSelect();
      }
    }
  }
}

// ---- factory presets --------------------------------------------------
function populatePresetSelect() {
  const bar = $("presetBar"), sel = $("presetSel");
  const presets = (meta && meta.presets) || [];
  if (!presets.length) { bar.hidden = true; return; }
  bar.hidden = false;
  if (sel.options.length) return;   // already built (renderGui/deck reveal can run more than once)
  const placeholder = document.createElement("option");
  placeholder.textContent = "Presets (" + presets.length + ")";
  placeholder.value = ""; placeholder.disabled = true; placeholder.selected = true;
  sel.appendChild(placeholder);
  presets.forEach((p, i) => {
    const o = document.createElement("option");
    o.value = String(i); o.textContent = p.name || ("Preset " + (i + 1));
    sel.appendChild(o);
  });
}
function applyPreset(i) {
  const presets = (meta && meta.presets) || [];
  const preset = presets[i];
  if (!preset || !preset.values) return;
  for (const [k, v] of Object.entries(preset.values)) {
    const idx = +k, val = +v;
    if (node) node.port.postMessage({ type: "param", i: idx, v: val });
  }
  const f = $("gui");
  if (f && f.contentWindow) { try { f.contentWindow.postMessage({ type: "vstai:params", values: preset.values }, "*"); } catch (_) {} }
}
// an example piece may bring its own knob settings ("params" in midi/index.json); the next piece gets the defaults back
let pieceSettings = {};
let touched = {};            // knobs turned before the engine was there
function useSettings(values) {
  const back = {};
  for (const i of Object.keys(pieceSettings)) { const p = (meta.params || []).find((q) => q.index === +i); if (p) back[i] = p.default; }
  pieceSettings = values || {};
  sendSettings({ ...back, ...pieceSettings });
}
function sendSettings(values) {
  if (!Object.keys(values).length) return;
  for (const i of Object.keys(values)) delete touched[i];
  if (node) for (const [i, v] of Object.entries(values)) node.port.postMessage({ type: "param", i: +i, v: +v });
  postToGui({ type: "vstai:params", values });
}
$("presetSel").addEventListener("change", (e) => { if (e.target.value !== "") applyPreset(+e.target.value); });

// ---- audio graph ----------------------------------------------------
let gestureHooked = false;
let announcedStart = false;
let guiLoaded = false;
// "audiostart" kicks off the GUI's arpeggiator. It must reach the GUI only once it
// is actually listening: on an item-switch the iframe reloads AND audio auto-resumes
// from the sticky activation, so a post fired on `running` alone can beat the freshly
// reloaded GUI's listener and the arp never starts. Gate it on running AND gui-loaded
// (whichever lands last), exactly once.
function maybeAnnounceStart() {
  if (announcedStart || !guiLoaded || !(ctx && ctx.state === "running")) return;
  announcedStart = true;
  postToGui({ type: "audiostart" });
}
function playWaiting() {
  if (sounding) return;
  sounding = true;
  const keys = [...waiting]; waiting.clear();
  for (const [note, k] of keys) { sendNote(true, note, k.vel); if (!k.held) setTimeout(() => sendNote(false, note), 400); }
}
function afterRunning() {
  const running = ctx && ctx.state === "running";
  if (running && node) playWaiting();
  if (embed) $("startWrap").hidden = running;
  else if (running) {        // the row stays, or the keys would move away under the mouse
    $("startBtn").hidden = true;
    $("startWrap").querySelector("p").textContent = meta.isInstrument ? "Sound is on. Click the keys, or type A to L." : "Sound is on. Pick an input.";
  }
  setStatus(running ? (meta.isInstrument ? "Ready — play the keyboard." : "Ready — pick an input.")
                    : "Click or play a key to enable sound 🔊");
  maybeAnnounceStart();
}
function tryResume() { if (ctx) ctx.resume().then(afterRunning, afterRunning); }

function start() {
  if (ctx) { tryResume(); return starting; } // already booted — just (re)resume
  return (starting = bootAudio());
}
async function bootAudio() {
  setStatus("Starting audio…");
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  // An orchestra is too much for the audio thread: it is computed in a Worker, a little ahead (ahead.js). Everything else runs in the audio thread itself.
  const ahead = !!meta.midiParts && meta.isInstrument && typeof Worker === "function";
  await ctx.audioWorklet.addModule(ahead ? "feeder.js" : "worklet.js");   // OK while suspended (no gesture yet)

  node = new AudioWorkletNode(ctx, ahead ? "vstai-feeder" : "vstai-dsp", {
    numberOfInputs: meta.isInstrument ? 0 : 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  });
  if (ahead) {
    const worker = new Worker("ahead.js"), line = new MessageChannel();
    worker.onerror = (e) => setStatus("DSP error: " + (e.message || "the engine could not be loaded"));
    node.port.onmessage = (e) => { if (e.data.type === "gap") console.debug("audio ran dry", e.data.count); };
    node.port.postMessage({ port: line.port1 }, [line.port1]);
    worker.postMessage({ type: "feeder", port: line.port2 }, [line.port2]);
    Object.defineProperty(node, "port", { value: worker });               // from here on "the engine" is the Worker
  }
  node.port.onmessage = (e) => {
    if (e.data.type === "error") setStatus("DSP error: " + e.data.message);
    else if (e.data.type === "seqpos" || e.data.type === "seqend") { if (onSequence) onSequence(e.data); }
    else if (e.data.type === "display") {
      const f = $("gui");
      if (f && f.contentWindow) { try { f.contentWindow.postMessage({ type: "vstai:display", values: e.data.values }, "*"); } catch (_) {} }
    }
  };

  // tap the output for the GUI's oscilloscope + spectrum (display only)
  analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.72;
  node.connect(analyser);
  analyser.connect(ctx.destination);
  startScope();
  node.port.postMessage({ type: "load", wasm: wasmBytes, sampleRate: ctx.sampleRate, channels: 2 });
  const early = touched;
  sendSettings(pieceSettings);
  for (const [i, v] of Object.entries(early)) node.port.postMessage({ type: "param", i: +i, v });
  touched = {};

  $("guiWrap").hidden = false;
  renderGui();
  $("deck").hidden = false;
  populatePresetSelect();
  if (meta.isInstrument) { $("kbdWrap").hidden = false; if (!$("keys").children.length) buildKeyboard(); updateOctaveLabel(); setupMidi(); }
  else { $("inputBar").hidden = false; await loadSampleList(); restoreInput(); }

  // resume now (works inside a click gesture); otherwise resume on the first gesture.
  if (!gestureHooked) {
    gestureHooked = true;
    const go = () => tryResume();
    window.addEventListener("pointerdown", go, true);
    window.addEventListener("pointerup", go, true);      // on a touch screen only the end of a touch counts as a gesture
    window.addEventListener("keydown", go, true);
  }
  tryResume();
}

// ---- view-only oscilloscope + spectrum, drawn on the top deck canvases ----
function startScope() {
  const osc = $("osc"), eq = $("eq");
  const oc = osc.getContext("2d"), ec = eq.getContext("2d");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // only resize the bitmap when the element's CSS size actually changed — resizing
  // every frame clears the canvas and thrashes layout.
  const fit = (c) => {
    const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (w && (c.width !== w || c.height !== h)) { c.width = w; c.height = h; }
  };
  const T = new Float32Array(analyser.fftSize);
  const F = new Uint8Array(analyser.frequencyBinCount);
  const NF = 64;
  function tick() {
    if (!ctx || ctx.state === "closed") return;
    requestAnimationFrame(tick);
    fit(osc); fit(eq);
    analyser.getFloatTimeDomainData(T);
    analyser.getByteFrequencyData(F);

    // oscilloscope
    let w = osc.width, h = osc.height; oc.clearRect(0, 0, w, h);
    oc.strokeStyle = "rgba(255,255,255,.06)"; oc.lineWidth = 1;
    oc.beginPath(); oc.moveTo(0, h / 2); oc.lineTo(w, h / 2); oc.stroke();
    oc.strokeStyle = INK.line; oc.lineWidth = 1.6 * dpr; oc.beginPath();
    for (let i = 0; i < T.length; i++) { const x = i / (T.length - 1) * w, y = h / 2 - T[i] * h * 0.46; i ? oc.lineTo(x, y) : oc.moveTo(x, y); }
    oc.shadowColor = INK.line; oc.shadowBlur = 8 * dpr; oc.stroke(); oc.shadowBlur = 0;

    // spectrum (EQ), log-grouped bars
    w = eq.width; h = eq.height; ec.clearRect(0, 0, w, h);
    const lo = 1, hi = F.length, bw = w / NF;
    for (let i = 0; i < NF; i++) {
      const a = (lo * Math.pow(hi / lo, i / NF)) | 0;
      const b = Math.max(a + 1, (lo * Math.pow(hi / lo, (i + 1) / NF)) | 0);
      let mx = 0; for (let j = a; j < b && j < F.length; j++) if (F[j] > mx) mx = F[j];
      const bh = (mx / 255) * h * 0.95, x = i * bw;
      const g = ec.createLinearGradient(0, h, 0, h - bh); g.addColorStop(0, INK.low); g.addColorStop(1, INK.high);
      ec.fillStyle = g; ec.fillRect(x + 0.5, h - bh, bw - 1.2, bh);
    }
  }
  requestAnimationFrame(tick);
}

// ---- note helpers (used by keyboard + MIDI) ------------------------
let guiArpOn = false;          // mirrors the GUI arpeggiator's running state
// Keys pressed while the sound is still starting: they sound as soon as it is there, a short click as a short note.
const waiting = new Map();
let sounding = false;
function sendNote(on, note, vel) {
  if (!node || !sounding) {
    if (on) { waiting.set(note, { vel, held: true }); start(); }
    else if (waiting.has(note)) waiting.get(note).held = false;
    return;
  }
  if (on) postToGui({ type: "userplay", note: note | 0 });   // re-root the arp to this note
  if (guiArpOn) return;        // arp is driving the synth — your keys just steer it, don't double-trigger
  node.port.postMessage({ type: "note", on, note: note | 0, vel: vel == null ? 0.9 : vel });
}

// ---- effect input: royalty-free samples + tone/mic/file ------------
function clearInput() {
  if (inputNode) {
    try { inputNode.disconnect(); } catch {}
    if (inputNode.stop) try { inputNode.stop(); } catch {}
    inputNode = null;
  }
}
function markActive(kind) {
  for (const b of document.querySelectorAll("#inputBar .seg-btn"))
    b.classList.toggle("active", b.dataset.src === kind);
  if (kind !== "sample") $("sampleSel").selectedIndex = 0;
}

async function loadSampleList() {
  const sel = $("sampleSel");
  sel.innerHTML = '<option value="">Royalty-free sample…</option>';
  try {
    const list = await (await fetch("samples/index.json", { cache: "no-cache" })).json();
    // group the (now long) list under optgroups by kind for a usable dropdown
    const LABEL = { drums: "Drums", bass: "Bass", melodic: "Melodic", fx: "FX", test: "Test" };
    const ORDER = ["drums", "bass", "melodic", "fx", "test"];
    const groups = {};
    for (const s of list) (groups[s.kind] || (groups[s.kind] = [])).push(s);
    const kinds = [...new Set([...ORDER, ...Object.keys(groups)])].filter((k) => groups[k]);
    for (const k of kinds) {
      const og = document.createElement("optgroup");
      og.label = LABEL[k] || k;
      for (const s of groups[k]) {
        const o = document.createElement("option");
        o.value = s.file; o.textContent = s.name;
        og.appendChild(o);
      }
      sel.appendChild(og);
    }
  } catch { /* samples are optional */ }
}

const sampleCache = new Map();
async function playSample(file) {
  let buf = sampleCache.get(file);
  if (!buf) {
    const ab = await (await fetch("samples/" + file)).arrayBuffer();
    buf = await ctx.decodeAudioData(ab);
    sampleCache.set(file, buf);
  }
  clearInput();
  const src = ctx.createBufferSource();
  src.buffer = buf; src.loop = true;
  src.connect(node); src.start();
  inputNode = src;
  $("sampleSel").value = file;     // reflect the active sample in the dropdown
  markActive("sample");
  saveInput("sample", file);       // remember it across gallery item switches
}

async function setInput(kind) {
  clearInput();
  markActive(kind);
  if (kind === "none") { saveInput("none"); return; }
  if (kind === "tone") {
    const osc = ctx.createOscillator(); osc.type = "sawtooth"; osc.frequency.value = 110;
    const g = ctx.createGain(); g.gain.value = 0.25;
    osc.connect(g).connect(node); osc.start(); inputNode = osc;
    saveInput("tone");
  } else if (kind === "mic") {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      inputNode = ctx.createMediaStreamSource(stream); inputNode.connect(node);
    } catch (e) { setStatus("Microphone blocked: " + e.message); }
  } else if (kind === "file") {
    $("inputFile").click();          // user's own file isn't persistable; leave saved input as-is
  }
}

// restore the last-used effect input so switching gallery items keeps your sample
function restoreInput() {
  const s = loadSavedInput();
  if (s && s.kind === "sample" && s.file &&
      $("sampleSel").querySelector(`option[value="${CSS.escape(s.file)}"]`)) {
    playSample(s.file);
  } else if (s && s.kind === "none") {
    setInput("none");
  } else {
    setInput("tone");
  }
}

$("sampleSel").addEventListener("change", (e) => { if (e.target.value) playSample(e.target.value); });
$("inputFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const buf = await ctx.decodeAudioData(await f.arrayBuffer());
  clearInput();
  const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
  src.connect(node); src.start(); inputNode = src;
  markActive("file");
});
for (const b of document.querySelectorAll("#inputBar .seg-btn"))
  b.addEventListener("click", () => setInput(b.dataset.src));

// ---- on-screen keyboard (synths) -----------------------------------
const KEY_ROW = "awsedftgyhujkolp";           // computer keys → semitones from C: A to L are the white keys
const PC_NAMES = ["C", "", "D", "", "E", "F", "", "G", "", "A", "", "B"];
let octave = 0;                                // keyboard octave shift (×12 semitones)
const baseMidi = () => 60 + octave * 12;       // leftmost C of the on-screen keyboard
const noteName = (midi) => PC_NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);

function noteVisual(midi, on) {
  const el = document.querySelector(`.key[data-midi="${midi}"]`);
  if (el) el.classList.toggle("down", on);
}
function buildKeyboard() {
  const root = $("keys"); root.innerHTML = "";
  const START = baseMidi(), COUNT = 17;        // ~1.5 octaves
  const black = { 1: 1, 3: 1, 6: 1, 8: 1, 10: 1 };
  for (let i = 0; i < COUNT; i++) {
    const midi = START + i, pc = ((midi % 12) + 12) % 12;
    const k = document.createElement("div");
    k.className = "key" + (black[pc] ? " black" : "");
    k.dataset.midi = midi;
    k.textContent = PC_NAMES[pc] ? noteName(midi) : "";
    const down = (ev) => { ev.preventDefault(); noteVisual(midi, true); sendNote(true, midi); };
    const up   = () => { noteVisual(midi, false); sendNote(false, midi); };
    k.addEventListener("mousedown", down);
    k.addEventListener("mouseup", up);
    k.addEventListener("mouseleave", () => { if (k.classList.contains("down")) up(); });
    k.addEventListener("touchstart", down, { passive: false });
    k.addEventListener("touchend", up);
    root.appendChild(k);
  }
}
function updateOctaveLabel() { const el = $("octLabel"); if (el) el.textContent = noteName(baseMidi()); }

// physical/forwarded computer-key handling (char → midi so keyup matches the press)
const keyDownByChar = new Map();
function releaseAllKeys() {
  for (const midi of keyDownByChar.values()) { noteVisual(midi, false); sendNote(false, midi); }
  keyDownByChar.clear();
}
function changeOctave(d) {
  releaseAllKeys();                            // avoid stuck notes across the shift
  octave = Math.max(-3, Math.min(3, octave + d));
  updateOctaveLabel();
  if (meta && meta.isInstrument) buildKeyboard();
}
function onKeyDown(key, repeat) {
  if (!meta || !meta.isInstrument) return;
  const k = (key || "").toLowerCase();
  if (k === "z") { if (!repeat) changeOctave(-1); return; }
  if (k === "x") { if (!repeat) changeOctave(1); return; }
  const idx = KEY_ROW.indexOf(k);
  if (idx < 0 || keyDownByChar.has(k)) return;
  const midi = baseMidi() + idx;
  keyDownByChar.set(k, midi);
  noteVisual(midi, true); sendNote(true, midi);
}
function onKeyUp(key) {
  const k = (key || "").toLowerCase();
  if (!keyDownByChar.has(k)) return;
  const midi = keyDownByChar.get(k); keyDownByChar.delete(k);
  noteVisual(midi, false); sendNote(false, midi);
}
window.addEventListener("keydown", (e) => { if (!e.metaKey && !e.ctrlKey && !e.altKey) onKeyDown(e.key, e.repeat); });
window.addEventListener("blur", releaseAllKeys);
// a list that has been used must not take the letters that play
document.addEventListener("change", (e) => { if (e.target.tagName === "SELECT") e.target.blur(); });
window.addEventListener("keyup", (e) => onKeyUp(e.key));
$("octDown").addEventListener("click", () => changeOctave(-1));
$("octUp").addEventListener("click", () => changeOctave(1));

// ---- GUI iframe + window.vstai bridge ------------------------------
// The plugin's HTML (arbitrary, user-published) runs in a sandboxed iframe with
// NO same-origin access, so it can't touch this page. A shim defines window.vstai
// and forwards control events here via postMessage; we relay them to the worklet.
const SHIM = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script>
(function(){
  // Saved param values, injected as window.__vstaiRestored just before this shim
  // (they equal the defaults for a freshly packed .vstai). Mirrors src/BridgeShim.h:
  // the GUI re-pushes its OWN defaults when it boots, so during that boot window we
  // redirect those pushes back to the restored value, and we replay the state into
  // every onParam listener so the controls DRAW the saved sound instead of defaults.
  var restored=(window.__vstaiRestored&&typeof window.__vstaiRestored==='object')?window.__vstaiRestored:{};
  var vals={}; for(var _rk in restored) vals[_rk]=+restored[_rk];
  var paramCbs=[];
  var displayCbs=[];
  var booting=true;
  window.addEventListener('message', function(e){
    var d=e.data; if(!d) return;
    if(d.type==='vstai:display'&&d.values){
      for(var q=0;q<displayCbs.length;q++){ try{ displayCbs[q](d.values); }catch(_){} }
      return;
    }
    // A preset (or any future host-driven change) pushed down from the player:
    // update our value cache and replay through onParam so on-screen controls follow,
    // same contract as the desktop bridge's 'vstai:params' message.
    if(d.type==='vstai:params'&&d.values){
      for(var k in d.values){ var idx=+k, val=+d.values[k]; vals[idx]=val;
        for(var j=0;j<paramCbs.length;j++){ try{ paramCbs[j](idx,val); }catch(_){} } }
    }
  });
  function endBoot(){ booting=false; }
  window.addEventListener('pointerdown', endBoot, true);
  window.addEventListener('keydown',     endBoot, true);
  setTimeout(endBoot, 6000);
  function post(m){ try{ m.__vstai=1; parent.postMessage(m,'*'); }catch(e){} }
  // how tall the whole GUI is, so that the page can give it the room
  function size(){ var b=document.body; if(b) post({type:'size', h:Math.max(b.scrollHeight, document.documentElement.scrollHeight), w:document.documentElement.scrollWidth}); }
  window.addEventListener('load', function(){ size(); setTimeout(size,400); setTimeout(size,1500); });
  var wide=innerWidth; window.addEventListener('resize', function(){ if(innerWidth!==wide){ wide=innerWidth; setTimeout(size,60); } });
  async function loadSample(file,onProgress){
    if(!file) throw new Error('No file given.');
    var AC=window.AudioContext||window.webkitAudioContext; if(!AC) throw new Error('No AudioContext.');
    var ac=new AC(); var audio=await ac.decodeAudioData(await file.arrayBuffer()); try{ac.close();}catch(e){}
    var channels=Math.min(2,audio.numberOfChannels), frames=audio.length, rate=Math.round(audio.sampleRate);
    var data=new Float32Array(channels*frames);
    for(var c=0;c<channels;c++) data.set(audio.getChannelData(c).subarray(0,frames), c*frames);
    post({type:'sample', channels:channels, frames:frames, rate:rate, data:data});
    if(onProgress) try{onProgress(1);}catch(e){}
    return {frames:frames, channels:channels, sampleRate:rate};
  }
  window.vstai={
    setParam:function(i,v){ v=+v;
      // Boot echo: the GUI is pushing its default over a different restored value.
      if(booting&&(i in restored)&&Math.abs(v-restored[i])>1e-6) v=restored[i];
      vals[i]=v; post({type:'param', i:(i|0), v:v}); },
    getParam:function(i){ return (i in vals)?vals[i]:0; },
    onReady:function(cb){ try{cb();}catch(e){} },
    onParam:function(cb){
      if(typeof cb!=='function') return;
      paramCbs.push(cb);
      // Hand the fresh listener the values we hold now, so a control built from its
      // built-in default repaints to the saved sound. Deferred a tick so the GUI's
      // own init finishes first; skipped once the user starts interacting.
      setTimeout(function(){
        if(!booting) return;
        for(var k in vals){ try{ cb(+k, vals[k]); }catch(_){} }
      },0);
    },
    onDisplay:function(cb){ if(typeof cb==='function') displayCbs.push(cb); },
    noteOn:function(n,v){ post({type:'note', on:true, note:(n|0), vel:(v==null?1:+v)}); },
    noteOff:function(n){ post({type:'note', on:false, note:(n|0)}); },
    loadSample:function(file,onProgress){ return loadSample(file,onProgress); }
  };
  // forward computer-key play up to the player (so A–K / Z–X work while the GUI
  // has focus — e.g. right after dragging a knob).
  window.addEventListener('keydown', function(e){ if(!e.metaKey&&!e.ctrlKey&&!e.altKey) post({type:'keydown', key:e.key, repeat:e.repeat}); });
  window.addEventListener('keyup',   function(e){ post({type:'keyup',   key:e.key}); });
})();
<\/script>`;

// The param values the plugin was saved with, keyed by index. A .vstai written by
// pack-vstai.mjs carries only "default", so this is the defaults for every gallery
// plugin; one saved from the desktop app also carries "value". Same contract as
// vstai::shim::restoredValuesJson, so the GUI boots identically in both hosts.
function restoredValuesJson() {
  const out = {};
  for (const p of meta.params || []) {
    if (!p || !Number.isInteger(p.index)) continue;
    out[p.index] = Number.isFinite(+p.value) ? +p.value : +p.default;
  }
  return JSON.stringify(out);
}

let guiRendered = false;
function renderGui() {
  if (guiRendered) return;            // render once — re-rendering would restart the intro build
  guiRendered = true;
  const html = meta.html || "<body style='font:14px sans-serif;color:#fff'>No GUI.</body>";
  // homepage only: tell the GUI to run its staged "build" animation
  const flag = intro ? "<script>window.__vstaiIntro=true<\/script>" : "";
  const init = `<script>window.__vstaiRestored=${restoredValuesJson()}<\/script>`;
  const head = html.indexOf("<head>");
  const doc = head >= 0
    ? html.slice(0, head + 6) + flag + init + SHIM + html.slice(head + 6)
    : flag + init + SHIM + html;
  const f = $("gui");
  // Once the GUI document (and its arp/audiostart listener) is live, release any
  // pending audiostart. Guards the switch-back race where audio is already running.
  f.addEventListener("load", () => { guiLoaded = true; sendSettings(pieceSettings); maybeAnnounceStart(); }, { once: true });
  f.srcdoc = doc;
}

// The frame grows until the whole plugin is seen without scrolling inside it. It only ever grows, and only
// a few times, because a GUI laid out in window heights would otherwise grow with its own frame for ever.
let grown = 0, shrunk = 1;
function fitGui(h, w) {
  const f = $("gui"), wrap = $("guiWrap"), want = Math.min(Math.ceil(+h) || 0, 3000), room = wrap.clientWidth;
  if (intro || !want) return;
  // a phone: a GUI wider than the screen is laid out at the width it needs and made smaller as a whole
  if (!embed && shrunk === 1 && room < 720 && w > room + 4) {
    const wide = Math.min(1200, Math.max(720, Math.ceil(w)));
    shrunk = room / wide; grown = 0;
    f.style.cssText = `width:${wide}px;transform-origin:0 0;transform:scale(${shrunk})`;
    wrap.style.minHeight = "0"; wrap.style.height = f.clientHeight * shrunk + "px";
    return;                                   // it measures itself again at its new width
  }
  if (want <= f.clientHeight + 2 || grown >= 6) return;
  grown++;
  if (embed) { document.body.classList.add("tall"); wrap.style.flexBasis = want + "px"; }
  else { f.style.height = want + "px"; if (shrunk !== 1) wrap.style.height = want * shrunk + "px"; }
}
let lastWidth = innerWidth;
window.addEventListener("resize", () => {
  if (embed || innerWidth === lastWidth) return;
  lastWidth = innerWidth;
  if (shrunk === 1 && innerWidth > 760) { grown = 0; return; }
  shrunk = 1; grown = 0; $("gui").style.cssText = ""; $("guiWrap").style.cssText = "";
});

// page=1: this page sits inside another one (Rosewood's own), which gives it the height it asks for
if (inPage) {
  document.body.classList.add("page");
  const main = document.querySelector("main");   // the body itself is as tall as its frame
  new ResizeObserver(() => parent.postMessage({ __vstai: 1, type: "pageheight", h: Math.ceil(main.getBoundingClientRect().height) + 4 }, "*")).observe(main);
}

window.addEventListener("message", (e) => {
  const m = e.data; if (!m || !m.__vstai) return;
  // computer-key play forwarded from the GUI iframe or the gallery parent
  if (m.type === "keydown") { onKeyDown(m.key, m.repeat); return; }
  if (m.type === "keyup")   { onKeyUp(m.key); return; }
  // GUI arpeggiator running-state (so keys re-root it instead of double-triggering)
  if (m.type === "arpstate") { guiArpOn = !!m.on; return; }
  // intro build finished: bring the deck + keyboard in for the "try it out" beat
  if (m.type === "intro") {
    if (m.phase === "keys" && $("deck").hidden) {
      $("deck").hidden = false; $("deck").classList.add("deck-in");
      if (meta.isInstrument) { $("kbdWrap").hidden = false; buildKeyboard(); updateOctaveLabel(); }
      populatePresetSelect();
    }
    return;
  }
  if (m.type === "note" && !sounding) { sendNote(m.on, m.note, m.vel); if (ctx) tryResume(); return; }
  if (m.type === "size") { fitGui(m.h, m.w); return; }
  if (!node) {
    if (navigator.userActivation && navigator.userActivation.isActive && !embed) {   // a hand, not the plugin setting itself up
      if (m.type === "param") touched[m.i] = m.v;
      if (!ctx) start();
    }
    return;
  }
  if (m.type === "param") node.port.postMessage({ type: "param", i: m.i, v: m.v });
  else if (m.type === "note") node.port.postMessage({ type: "note", on: m.on, note: m.note, vel: m.vel });
  else if (m.type === "sample") node.port.postMessage({ type: "sample", channels: m.channels, frames: m.frames, rate: m.rate, data: m.data }, [m.data.buffer]);
});

// ---- optional Web MIDI for synths ----------------------------------
function setupMidi() {
  if (!navigator.requestMIDIAccess) return;
  navigator.requestMIDIAccess().then((midi) => {
    for (const inp of midi.inputs.values()) inp.onmidimessage = (ev) => {
      const [s, d1, d2] = ev.data, cmd = s & 0xf0;
      if (cmd === 0x90 && d2 > 0) sendNote(true, d1, d2 / 127);
      else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) sendNote(false, d1);
      else if (node && cmd === 0xb0 && d1 !== 64) node.port.postMessage({ type: "cc", num: d1, value: d2 / 127 });
      else if (node && cmd === 0xe0) node.port.postMessage({ type: "cc", num: 128, value: Math.max(-1, (((d2 << 7) | d1) - 8192) / 8192) });
      else if (node && cmd === 0xd0) node.port.postMessage({ type: "cc", num: 129, value: d1 / 127 });
    };
  }).catch(() => {});
}

$("startBtn").addEventListener("click", start);
boot();
