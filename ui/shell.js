// VST3-AI editor shell — talks to C++ via JUCE 8 native integration.
import { getNativeFunction } from "./js/juce/index.js";

const backend = window.__JUCE__.backend;
const $  = (id) => document.getElementById(id);
const on = (id, ev, fn) => $(id).addEventListener(ev, fn);

// Native function wrappers (each returns a Promise resolving with the C++ result).
const N = {};
for (const name of ["getState","setModel","setGenerationSource","setApplyDesignStyle","setEffort","setThinking","generate","planPrompt",
                    "buildManualPrompt","buildManualUpdatePrompt","applyManualReply","applyManualParts","manualFixPrompt","newDoc","compile","fixWithAI",
                    "save","load","galleryIndex","galleryLoad","applyPreset","publish","exportPlugin","exportWebClap","getStandardUi","saveStandardUi","resetStandardUi",
                    "getSettings","saveSettings","getDesigns","setDesign","removeDesign","exportDesign","importDesign",
                    "getUiLibs","setUiLib","showUiLibExample","getDspLanguage","setDspLanguage",
                    "getDiagnostics","clearDiagnostics","getPreviewHtml",
                    "openAccount","getAccount","openKeys","getHistory","restoreRevision","ready"])
  N[name] = getNativeFunction(name);

let state = {};
let editors = { dsp: null, html: null, std: null };   // Monaco (or textarea-fallback) handles
let monaco = null;
let activeTab = "preview";

/* ---------- design theme (whole-shell re-skin) ----------------------- */
// The selected design ships a small palette in its VSTAI-DESIGN header. We map
// those keys onto the shell's CSS tokens so the entire editor chrome — header,
// prompt, toolbar, tabs AND every modal/dialog (Generate, Copy-to-chatbot, …) —
// matches the generated GUI. Absent/partial themes fall back to the built-in
// dark defaults baked into shell.css.
const THEME_VARS = {
  bg:"--bg", surface:"--surface", surface2:"--surface-2", surface3:"--surface-3",
  line:"--line", line2:"--line-2", line3:"--line-3",
  ink:"--ink", ink2:"--ink-2", muted:"--muted",
  accent:"--accent", accentPress:"--accent-press", accentInk:"--accent-ink",
  accent2:"--violet", ok:"--ok", danger:"--danger",
  radius:"--r", radiusLg:"--r-lg",
};
let appliedThemeKey = null;   // skip redundant re-applies (cheap idempotence)
function applyTheme(theme){
  const key = theme ? JSON.stringify(theme) : "";
  if (key === appliedThemeKey) return;
  appliedThemeKey = key;
  const root = document.documentElement;
  // Clear any tokens from a previous design, then apply the new ones (or none,
  // which reveals shell.css's default :root values).
  for (const cssVar of Object.values(THEME_VARS)) root.style.removeProperty(cssVar);
  document.body.classList.toggle("mono", !!(theme && theme.mono));
  if (!theme || typeof theme !== "object") return;
  for (const [k, cssVar] of Object.entries(THEME_VARS))
    if (theme[k] != null && theme[k] !== "") root.style.setProperty(cssVar, String(theme[k]));
}

/* ---------- status / busy / reasoning -------------------------------- */
function setStatus(text){ $("statusText").textContent = text; }
function setBusy(busy){
  $("spinner").hidden = !busy;
  for (const id of ["generateBtn","chatbotBtn","styleChk","newBtn","saveBtn","loadBtn","galleryBtn","publishBtn","exportBtn","exportWebClapBtn","compileBtn","fixBtn","revertBtn"])
    $(id).disabled = busy;
}

backend.addEventListener("stage",   (s) => setStatus(typeof s === "string" ? s : (s?.stage || "")));
backend.addEventListener("buildState", (b) => { setBusy(!!(b && b.building)); if (b && b.stage) setStatus(b.stage); });
backend.addEventListener("thinking", (txt) => {
  const v = $("thinkingView");
  v.textContent = typeof txt === "string" ? txt : "";
  $("thinkToggle").hidden = !v.textContent;
  v.scrollTop = v.scrollHeight;
});
backend.addEventListener("documentChanged", (s) => { state = s; applyTheme(s.designTheme); reseed(s); rebuildModelSelect(s); rebuildPresetSelect(s); reloadPreview(); if (activeTab === "history") renderHistory(); });
// Host/automation param changes → forward into the sandboxed preview iframe so the
// generated GUI's controls visually follow along.
backend.addEventListener("paramUpdate", (p) => {
  const f = $("preview");
  if (f && f.contentWindow && p && p.values) f.contentWindow.postMessage({ type:"vstai:params", values:p.values }, "*");
});
backend.addEventListener("display", (p) => {
  const f = $("preview");
  if (f && f.contentWindow && p && p.values) f.contentWindow.postMessage({ type:"vstai:display", values:p.values }, "*");
});
backend.addEventListener("modelsChanged", (s) => { state = s; rebuildModelSelect(s); });

on("thinkToggle","click", () => {
  const v = $("thinkingView");
  v.hidden = !v.hidden;
  $("thinkToggle").textContent = (v.hidden ? "▸" : "▾") + " See reasoning";
});

/* ---------- preview iframe ------------------------------------------- */
// The generated GUI normally loads as a real subframe navigation to /preview, which
// the C++ resource provider answers. Some WebViews refuse to serve a custom URL
// scheme inside a subframe (WKWebView before macOS 12 is the known case) and show
// "juce.backend couldn't be reached" instead — the shell, the audio and the code
// tabs all still work, only this panel is dead. So we watch for the injected bridge
// shim's liveness beacon after every load; if it never arrives, we re-render the
// same document inline via srcdoc, pulling it over the native-integration channel
// (getPreviewHtml) which cannot be blocked by the same bug. Once we've had to fall
// back we stay inline for the session — retrying the broken path every reload would
// just cost a visible stall each time.
let previewInline = false;    // sticky: the direct subframe path is known broken
let previewAlive  = false;    // the current document has beaconed at least once
let previewWatch  = null;

function armPreviewWatchdog(){
  previewAlive = false;
  clearTimeout(previewWatch);
  previewWatch = setTimeout(() => {
    if (previewAlive || previewInline) return;
    previewInline = true;
    loadPreviewInline();
  }, 4000);
}

function reloadPreview(){
  if (previewInline) { loadPreviewInline(); return; }
  const f = $("preview");
  f.removeAttribute("srcdoc");
  f.src = "preview?_=" + Date.now();
  armPreviewWatchdog();
}

async function loadPreviewInline(){
  const f = $("preview");
  clearTimeout(previewWatch);
  try {
    const html = await N.getPreviewHtml();
    if (!html) throw new Error("empty document");
    f.removeAttribute("src");
    f.srcdoc = html;
  } catch (e) {
    f.removeAttribute("src");
    f.srcdoc = '<!doctype html><meta charset="utf-8">'
      + '<body style="margin:0;padding:24px;font:13px/1.6 system-ui,sans-serif;color:#c9d3e3;background:#0c0f16">'
      + "<b>The live GUI couldn't be displayed.</b><br>Your system's embedded browser refused to load it "
      + "(this happens on macOS 11 and earlier). The plugin still works: the sound is running, and you can "
      + "view and edit the interface in the <b>GUI HTML</b> tab."
      + "</body>";
  }
}

// Messages from the preview frame: its liveness beacon, and — when the frame can't
// reach C++ directly — bridge calls relayed for it. We're in the top frame, where
// the resource provider is always reachable, so we make the fetch on its behalf.
// Only /__vstai/ paths are relayed: the GUI in that frame is model-generated code
// and must not be able to use the shell as a general-purpose fetch proxy.
window.addEventListener("message", (e) => {
  const d = e.data;
  if (!d || !e.source) return;
  if (d.type === "vstai:hello"){
    previewAlive = true;
    clearTimeout(previewWatch);
    try { e.source.postMessage({ type: "vstai:hello:ack" }, "*"); } catch (_) {}
    return;
  }
  if (d.type !== "vstai:bridge") return;
  const reply = (msg) => { try { e.source.postMessage({ ...msg, type: "vstai:bridge:result", id: d.id }, "*"); } catch (_) {} };
  if (typeof d.path !== "string" || !d.path.startsWith("/__vstai/")) { reply({ ok: false, error: "blocked" }); return; }
  fetch(d.path + (d.path.includes("?") ? "&" : "?") + "_=" + Date.now(), { cache: "no-store" })
    .then((r) => r.text())
    .then((text) => reply({ ok: true, text }))
    .catch((err) => reply({ ok: false, error: String(err && err.message || err) }));
});

// The iframe starts loading from its src="" during HTML parse, before this module
// runs, so arm the watchdog for that very first load here.
armPreviewWatchdog();

/* ---------- tabs ----------------------------------------------------- */
function selectTab(tab){
  activeTab = tab;
  for (const el of document.querySelectorAll(".tab")) el.classList.toggle("active", el.dataset.tab === tab);
  for (const el of document.querySelectorAll(".pane")) el.classList.toggle("active", el.dataset.pane === tab);
  const isCode = (tab === "dsp" || tab === "html");
  const isStd  = (tab === "standard");
  $("codeActions").hidden = !(isCode || isStd);
  for (const id of ["compileBtn","fixBtn","revertBtn"]) $(id).hidden = !isCode;
  $("stdSaveBtn").hidden = !isStd;
  $("stdResetBtn").hidden = !isStd;
  // Monaco needs a relayout when its container becomes visible.
  const ed = tab === "dsp" ? editors.dsp : tab === "html" ? editors.html : tab === "standard" ? editors.std : null;
  if (ed && ed.layout) requestAnimationFrame(() => ed.layout());
  if (tab === "history") renderHistory();
  if (tab === "settings") renderSettings();
}

/* ---------- history -------------------------------------------------- */
async function renderHistory(){
  const rows = await N.getHistory();
  const host = $("historyList");
  host.innerHTML = "";
  if (!rows || !rows.length){ host.innerHTML = '<div class="empty">No history yet. Each generated, AI-fixed or hand-compiled version is saved here.</div>'; return; }
  for (const r of rows){
    const div = document.createElement("div");
    div.className = "hrow" + (r.active ? " active" : "");
    const when = r.timestamp ? new Date(r.timestamp).toLocaleString() : "";
    div.innerHTML = '<div class="meta"><div class="p"></div><div class="sub"></div></div>';
    div.querySelector(".p").textContent = r.prompt;
    div.querySelector(".sub").textContent = [r.model, when].filter(Boolean).join("  ·  ") + (r.active ? "  ·  current" : "");
    const btn = document.createElement("button");
    btn.className = "btn"; btn.textContent = r.active ? "Current" : "Restore"; btn.disabled = !!r.active;
    btn.addEventListener("click", async () => { state = await N.restoreRevision(r.id); reseed(state); rebuildPresetSelect(state); reloadPreview(); renderHistory(); setStatus("Restored an earlier version from History."); });
    div.appendChild(btn);
    host.appendChild(div);
  }
}
for (const el of document.querySelectorAll(".tab")) el.addEventListener("click", () => selectTab(el.dataset.tab));

/* ---------- model / effort controls --------------------------------- */
function rebuildModelSelect(s){
  const sel = $("modelSel");
  sel.innerHTML = "";
  let group = null, groupName = "";
  const src = s.generationSource || "anthropic";
  for (const m of (s.models || []).filter((m) => m.provider === src)){
    if (m.group !== groupName){ groupName = m.group; group = document.createElement("optgroup"); group.label = groupName; sel.appendChild(group); }
    const o = document.createElement("option");
    o.value = m.provider + " " + m.id;
    o.textContent = m.label;
    if (m.provider === s.provider && m.id === s.model) o.selected = true;
    group.appendChild(o);
  }
  updateEffortVisibility(s);
}
function updateEffortVisibility(s){
  const isClaude = (s.model || "").toLowerCase().startsWith("claude");
  const isGlm    = (s.model || "").toLowerCase().startsWith("glm");
  $("effortSel").hidden = isGlm;
  $("effortLbl").hidden = isGlm;
  $("effortSel").disabled = !isClaude;
  $("thinkWrap").hidden = !isGlm;
  $("thinkChk").checked = !!s.thinking;
  if (s.effort) $("effortSel").value = s.effort;
}
on("modelSel","change", async () => {
  const [provider, id] = $("modelSel").value.split(" ");
  state = await N.setModel(provider, id);
  updateEffortVisibility(state);
});
on("effortSel","change", () => N.setEffort($("effortSel").value));
on("thinkChk","change", () => N.setThinking($("thinkChk").checked));

/* ---------- preset picker --------------------------------------------- */
function rebuildPresetSelect(s){
  const sel = $("presetSel"), wrap = $("presetWrap");
  const presets = s.presets || [];
  const has = presets.length > 0;
  sel.hidden = wrap.hidden = !has;
  if (!has) { sel.innerHTML = ""; return; }
  sel.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.textContent = "Presets (" + presets.length + ")";
  placeholder.value = "";
  placeholder.disabled = true; placeholder.selected = true;
  sel.appendChild(placeholder);
  presets.forEach((p, i) => {
    const o = document.createElement("option");
    o.value = String(i); o.textContent = p.name || ("Preset " + (i + 1));
    sel.appendChild(o);
  });
}
// Sound browser: the drawer lives inside the GUI frame (injected by the bridge), so we just ask it.
on("soundsBtn","click", () => {
  try { $("preview").contentWindow.postMessage({ type: "vstai:browser", action: "toggle" }, "*"); } catch (_) {}
});
on("saveSoundBtn","click", () => {
  try { $("preview").contentWindow.postMessage({ type: "vstai:browser", action: "save" }, "*"); } catch (_) {}
});
on("presetSel","change", () => {
  const i = $("presetSel").value;
  if (i === "") return;
  N.applyPreset(i);
  setStatus("Loaded preset “" + $("presetSel").selectedOptions[0].textContent + "”.");
});

/* ---------- editors (Monaco, with textarea fallback) ---------------- */
async function loadMonaco(){
  try{
    const vsBase = new URL("vendor/monaco/vs", location.href).href;
    window.MonacoEnvironment = {
      getWorkerUrl: function(){
        const js = "self.MonacoEnvironment={baseUrl:'" + new URL("vendor/monaco/", location.href).href + "'};" +
                   "importScripts('" + vsBase + "/base/worker/workerMain.js');";
        return URL.createObjectURL(new Blob([js], { type: "text/javascript" }));
      }
    };
    window.require.config({ paths: { vs: "vendor/monaco/vs" } });
    await new Promise((res, rej) => window.require(["vs/editor/editor.main"], res, rej));
    monaco = window.monaco;
    monaco.editor.defineTheme("vstai", {
      base: "vs-dark", inherit: true, rules: [],
      colors: { "editor.background": "#0b0c0f", "editorGutter.background": "#0b0c0f",
                "editorLineNumber.foreground": "#3a4252", "editor.lineHighlightBackground": "#14161c" }
    });
    // Monaco's language services (TS/HTML diagnostics, completions) run in web
    // workers, which can't be fetched under the juce:// resource scheme — the
    // worker's importScripts fails with "Not Found". Disable every worker-backed
    // feature for the languages we use so the worker never spawns. Syntax
    // highlighting is main-thread (Monarch) and keeps working.
    try {
      const ts = monaco.languages.typescript;
      if (ts) {
        const noDiag = { noSemanticValidation: true, noSyntaxValidation: true, noSuggestionDiagnostics: true };
        const noTs = {
          completionItems: false, hovers: false, documentSymbols: false, definitions: false,
          references: false, documentHighlights: false, rename: false, diagnostics: false,
          documentRangeFormattingEdits: false, signatureHelp: false, onTypeFormattingEdits: false,
          codeActions: false, inlayHints: false
        };
        ts.typescriptDefaults.setDiagnosticsOptions(noDiag);
        ts.javascriptDefaults.setDiagnosticsOptions(noDiag);
        ts.typescriptDefaults.setModeConfiguration(noTs);
        ts.javascriptDefaults.setModeConfiguration(noTs);
      }
      const html = monaco.languages.html;
      if (html) {
        html.htmlDefaults.setModeConfiguration({
          completionItems: false, hovers: false, documentSymbols: false, links: false,
          documentHighlights: false, rename: false, colors: false, foldingRanges: false,
          diagnostics: false, selectionRanges: false, documentFormattingEdits: false,
          documentRangeFormattingEdits: false
        });
      }
    } catch (e) { console.warn("monaco: disabling language workers failed:", e); }

    // Faust has no built-in Monaco language: a small Monarch grammar (main-thread, no worker).
    monaco.languages.register({ id: "faust" });
    monaco.languages.setMonarchTokensProvider("faust", {
      keywords: ["process","import","declare","with","letrec","environment","component","library","case","par","seq","sum","prod","effect","int","float"],
      builtins: ["button","checkbox","hslider","vslider","nentry","hbargraph","vbargraph","hgroup","vgroup","tgroup","attach","enable","control","select2","select3","rdtable","rwtable","waveform","soundfile","min","max","abs","sin","cos","tan","exp","log","pow","sqrt","floor","ceil","fmod"],
      tokenizer: {
        root: [
          [/\/\/.*$/, "comment"], [/\/\*/, "comment", "@comment"],
          [/"[^"]*"/, "string"],
          [/\b\d+(\.\d+)?([eE][+-]?\d+)?\b/, "number"],
          [/\b(?:[a-z]{2})\.[A-Za-z_][\w]*/, "type.identifier"],
          [/[A-Za-z_][\w]*/, { cases: { "@keywords": "keyword", "@builtins": "predefined", "@default": "identifier" } }],
          [/(<:|:>|~|:|,|;|@|')/, "operator"],
        ],
        comment: [[/[^/*]+/, "comment"], [/\*\//, "comment", "@pop"], [/[/*]/, "comment"]],
      },
    });
    monaco.languages.setLanguageConfiguration("faust", {
      comments: { lineComment: "//", blockComment: ["/*", "*/"] },
      brackets: [["(", ")"], ["{", "}"], ["[", "]"]],
      autoClosingPairs: [{ open: "(", close: ")" }, { open: "{", close: "}" }, { open: "[", close: "]" }, { open: '"', close: '"' }],
    });

    const mk = (host, lang) => monaco.editor.create($(host), {
      value: "", language: lang, theme: "vstai", automaticLayout: true,
      minimap: { enabled: false }, fontSize: 13, scrollBeyondLastLine: false,
      fontFamily: "ui-monospace, Menlo, monospace"
    });
    editors.dsp  = mk("dspEditor", state && state.language === "faust" ? "faust" : "typescript");
    editors.html = mk("htmlEditor", "html");
    editors.std  = mk("stdEditor", "html");
    const save = () => doCompile();
    editors.dsp.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, save);
    editors.html.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, save);
    return true;
  } catch (e){
    console.warn("Monaco failed, falling back to plain editors:", e);
    monaco = null;
    for (const [host, key] of [["dspEditor","dsp"],["htmlEditor","html"],["stdEditor","std"]]){
      const ta = document.createElement("textarea");
      ta.spellcheck = false; $(host).appendChild(ta); editors[key] = { _ta: ta,
        getValue: () => ta.value, setValue: (v) => { ta.value = v || ""; }, layout: () => {} };
    }
    return false;
  }
}
const edGet = (k) => editors[k] ? editors[k].getValue() : "";
const edSet = (k, v) => { if (editors[k]) editors[k].setValue(v || ""); };

/* ---------- DSP language (AssemblyScript / Faust) ---------------------- */
// The DSP tab, the editor's syntax highlighting and the chatbot paste labels follow the
// language of the plugin being edited (state.language) - not the Settings default, which
// only decides it for the next NEW plugin.
function setDspLanguageUi(lang, name){
  const faust = lang === "faust";
  $("dspTab").textContent = "DSP (" + (name || (faust ? "Faust" : "AssemblyScript")) + ")";
  const tag = $("asmPasteTag"); if (tag) tag.textContent = faust ? "Faust · .dsp" : "AssemblyScript · index.ts";
  const ta = $("asmPaste");     if (ta) ta.placeholder  = faust ? "// paste the ```faust block here" : "// paste the ```assemblyscript block here";
  const rp = $("replyPaste");
  if (rp) rp.placeholder = "paste the chatbot's entire reply here — the ```" + (faust ? "faust" : "assemblyscript") + ", ```html and ```json blocks are detected automatically";
  if (monaco && editors.dsp && editors.dsp.getModel && editors.dsp.getModel())
    monaco.editor.setModelLanguage(editors.dsp.getModel(), faust ? "faust" : "typescript");
}

/* ---------- seed UI from state -------------------------------------- */
function reseed(s){
  $("kindSub").textContent = s.isInstrument ? "instrument generator" : "audio-effect generator";
  const nm = (s.name && s.name !== "Untitled") ? s.name : "";
  const pn = $("pluginName");
  pn.textContent = nm;
  pn.hidden = !nm;
  edSet("dsp", s.assembly);
  setDspLanguageUi(s.language || "assemblyscript", s.languageName || "AssemblyScript");
  edSet("html", s.html);
  $("styleChk").checked = !!s.applyDesignStyle;
  $("guiBanner").hidden = !(s.hasPlugin && s.guiFollowsHost === false);
}

/* ---------- actions -------------------------------------------------- */
/* ---------- reference images ------------------------------------------ */
// Screenshots of the GUI the user wants. Downscaled to <=1568px on the long edge and
// re-encoded as JPEG so a request stays small; sent as base64 with the next Generate.
const MAX_REF_IMAGES = 3;
let refImages = [];   // base64 JPEG strings, no data: prefix
function renderRefImages(){
  const box = $("refImgs");
  box.innerHTML = "";
  refImages.forEach((b64, i) => {
    const d = document.createElement("div"); d.className = "ri";
    const im = document.createElement("img"); im.src = "data:image/jpeg;base64," + b64;
    const x = document.createElement("button"); x.textContent = "×"; x.title = "Remove";
    x.onclick = () => { refImages.splice(i, 1); renderRefImages(); };
    d.append(im, x); box.append(d);
  });
  box.hidden = refImages.length === 0;
  $("attachBtn").textContent = refImages.length ? "Attach image (" + refImages.length + ")" : "Attach image";
}
async function addRefImage(file){
  if (!file || !file.type.startsWith("image/")) return;
  if (refImages.length >= MAX_REF_IMAGES){ setStatus("At most " + MAX_REF_IMAGES + " reference images."); return; }
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    refImages.push(c.toDataURL("image/jpeg", 0.85).split(",")[1]);
    renderRefImages();
    setStatus("Reference image attached — it is sent with the next Generate.");
  } catch (e) { setStatus("Could not read that image."); }
}
on("attachBtn","click", () => $("refImgInput").click());
on("refImgInput","change", async (e) => {
  for (const f of e.target.files) await addRefImage(f);
  e.target.value = "";
});
on("promptBox","paste", (e) => {
  const files = [...(e.clipboardData ? e.clipboardData.files : [])].filter(f => f.type.startsWith("image/"));
  if (files.length){ e.preventDefault(); files.forEach(addRefImage); }
});
on("promptBox","dragover", (e) => { e.preventDefault(); $("promptBox").classList.add("dragover"); });
on("promptBox","dragleave", () => $("promptBox").classList.remove("dragover"));
on("promptBox","drop", (e) => {
  e.preventDefault(); $("promptBox").classList.remove("dragover");
  [...e.dataTransfer.files].forEach(addRefImage);
});

/* ---------- big requests: plan, then build step by step ----------------- */
// One generation is capped by the model's output budget (reasoning included), so a huge
// spec fails with truncated JSON. A cheap local check decides when to ask Opus (via the
// planner) whether to split it; the steps then run in order - step 1 builds the plugin,
// later steps are change requests on it.
const PLAN_MIN_CHARS = 5000, PLAN_MIN_LINES = 40;
function looksBig(prompt){
  const items = prompt.split("\n").filter(l => /^\s*(?:[-*\u2022]|\d+[.)])\s+\S/.test(l)).length;
  return prompt.length > PLAN_MIN_CHARS || items >= PLAN_MIN_LINES;
}
const planOn = () => { try { return localStorage.getItem("splitBig") !== "0"; } catch { return true; } };
$("planChk").checked = planOn();
on("planChk","change", () => { try { localStorage.setItem("splitBig", $("planChk").checked ? "1" : "0"); } catch {} });

// Returns the steps to run: the planner's, or a single step with the original prompt.
async function planSteps(prompt){
  const single = [{ title: "", prompt }];
  if (!planOn() || !looksBig(prompt)) return single;
  setStatus("Large request - Opus is planning how to split it into steps…");
  let p;
  try { p = await N.planPrompt(prompt); } catch { p = null; }
  if (!p || !p.ok || !p.split || !p.steps || p.steps.length < 2) return single;
  $("notesView").textContent = "Plan: " + (p.reason || "split into " + p.steps.length + " steps") + "\n\n" +
    p.steps.map((s, i) => (i + 1) + ". " + s.title).join("\n");
  return p.steps;
}

// An error that means "this step did not fit the model's output budget" (as opposed to a
// network or compile problem): the step itself is too big and must be split further.
const budgetFail = (m) => /output tokens|no output|cut off|truncat|valid JSON/i.test(m || "");
const MAX_SPLIT_DEPTH = 2;

async function doGenerate(){
  const prompt = $("promptBox").value.trim();
  if (!prompt){ setStatus("Type a prompt first."); return; }
  setBusy(true);
  // Work queue, like a todo list: each entry is built as a delta on the plugin so far. When an
  // entry fails on the output budget it is re-planned into smaller entries in place.
  const queue = (await planSteps(prompt)).map(s => ({ ...s, depth: 0 }));
  const total0 = queue.length;
  let r = null, done = 0;
  while (queue.length){
    const step = queue[0];
    const multi = total0 > 1 || done > 0 || queue.length > 1;
    setStatus(multi ? "Step " + (done + 1) + " (" + (queue.length - 1) + " more): " + (step.title || "build") + " - generating with AI…"
                    : "Generating with AI…");
    if (done === 0 && refImages.length) setStatus($("statusText").textContent + " (" + refImages.length + " reference image" + (refImages.length > 1 ? "s" : "") + ")");
    r = await N.generate(step.prompt, JSON.stringify(done === 0 ? refImages : []));
    if (r && r.ok){ queue.shift(); done++; continue; }
    if (r && budgetFail(r.message) && step.depth < MAX_SPLIT_DEPTH){
      setStatus("Step too big for one generation - splitting it further…");
      let p = null;
      try { p = await N.planPrompt(step.prompt, "1"); } catch {}
      if (p && p.ok && p.split && p.steps && p.steps.length > 1){
        queue.splice(0, 1, ...p.steps.map(s => ({ ...s, depth: step.depth + 1 })));
        $("notesView").textContent = "Split \"" + (step.title || "step") + "\" into " + p.steps.length + " smaller steps:\n\n" +
          p.steps.map((s, i) => (i + 1) + ". " + s.title).join("\n");
        r = null;
        continue;
      }
    }
    break;   // a real failure: stop and keep the rest
  }
  setBusy(false);
  if (!queue.length){
    $("promptBox").value = ""; refImages = []; renderRefImages();
    setStatus(r && r.message ? "Done - notes in the Notes tab." : "Done.");
    if (r && r.message && total0 === 1) $("notesView").textContent = r.message;
  } else {
    setStatus("Error" + (done || total0 > 1 ? " at step " + (done + 1) : "") + ": " + (r ? r.message : "unknown"));
    if (done || total0 > 1 || queue.length > 1){
      // What is left goes back into the prompt box so the user can fix the problem and carry on.
      $("promptBox").value = queue.map(s => s.prompt).join("\n\n---\n\n");
      $("notesView").textContent = "Stopped after " + done + " finished step(s). The remaining " + queue.length +
        " step(s) are back in the prompt box (separated by ---); run them one at a time.\n\n" + (r ? r.message : "");
    }
  }
  refreshAccount();   // a cloud build just spent credits - update the header chip
}
async function doCompile(){
  setBusy(true); setStatus("Compiling edited code…");
  const r = await N.compile(edGet("dsp"), edGet("html"));
  setBusy(false);
  $("notesView").textContent = r ? r.message : "";
  setStatus(r && r.ok ? "Compiled OK." : "Compile failed.");
  if (r && !r.ok) selectTab("notes");
}
async function doFix(){
  setBusy(true); setStatus("Fixing with AI…");
  const r = await N.fixWithAI(edGet("dsp"), edGet("html"), "");
  setBusy(false);
  $("notesView").textContent = r ? r.message : "";
  setStatus(r && r.ok ? "AI fix applied." : "Error: " + (r ? r.message : "unknown"));
}

on("generateBtn","click", doGenerate);
// Prompt box: grows with the text (up to 60% of the window) until the user sizes it
// themselves; the arrow button toggles between the normal and a tall box.
{
  const box = $("promptBox");
  let manual = false;
  const fit = () => {
    if (manual) return;
    box.style.height = "auto";
    box.style.height = Math.min(Math.max(box.scrollHeight + 2, 112), window.innerHeight * 0.6) + "px";
  };
  box.addEventListener("input", fit);
  box.addEventListener("mousedown", (e) => { if (e.offsetX > box.clientWidth || e.offsetY > box.clientHeight) manual = true; });
  on("promptExpand","click", () => {
    manual = true;
    const tall = box.offsetHeight > 200;
    box.style.height = tall ? "112px" : Math.round(window.innerHeight * 0.5) + "px";
  });
}
// A GUI that never registers onParam: ask the model to wire it and nothing else.
on("guiFixBtn","click", async () => {
  setBusy(true); setStatus("Making the GUI follow saved and automated values…");
  const r = await N.generate("Fix ONLY the html GUI: make EVERY control register window.vstai.onParam((index, value) => ...) " +
    "and repaint itself from `value` when `index` is its own, WITHOUT calling setParam back (no echo). Split any paint() that " +
    "also pushes into a visuals-only draw(). Keep the layout, look, assembly and parameter indices exactly as they are.", "[]");
  setBusy(false);
  state = await N.getState(); reseed(state);
  setStatus(r && r.ok ? "GUI now follows the host." : "Error: " + (r ? r.message : "unknown"));
});
on("styleChk","change", async () => {
  state = await N.setApplyDesignStyle($("styleChk").checked);
  renderDesigns();   // keep the "AI's choice" card in step with the checkbox
  setStatus($("styleChk").checked
    ? "Design: generations use the Settings design school."
    : "Design: no template sent — the AI designs the GUI freely.");
});
on("newBtn","click", async () => { state = await N.newDoc(); reseed(state); rebuildPresetSelect(state); reloadPreview(); setStatus("New blank plugin. Describe one above."); });
on("saveBtn","click", async () => { const r = await N.save(); setStatus(r ? r.message : ""); });
on("loadBtn","click", async () => { const r = await N.load(); if (r && r.ok){ state = await N.getState(); reseed(state); rebuildPresetSelect(state); reloadPreview(); } setStatus(r ? r.message : ""); });
on("publishBtn","click", async () => { setBusy(true); setStatus("Publishing to the web catalogue…"); const r = await N.publish(); setBusy(false); setStatus(r ? r.message : "Publish failed."); });
on("exportBtn","click", async () => { setBusy(true); setStatus("Exporting a standalone, locked plugin…"); const r = await N.exportPlugin(); setBusy(false); setStatus(r ? r.message : "Export failed."); });
on("exportWebClapBtn","click", async () => { setBusy(true); setStatus("Building a WebCLAP bundle…"); const r = await N.exportWebClap(); setBusy(false); setStatus(r ? r.message : "WebCLAP export failed."); });

/* ---------- gallery browser ------------------------------------------ */
// Browse the online GitHub gallery and load an example plugin on the fly. The
// index + .vstai downloads happen natively (C++, no CORS); we only render here.
let galleryItems = null;      // cached index rows matching this plugin's type
let gallerySelected = null;   // the item whose detail "side" is open

// Thumbnails of each plugin's rendered GUI, published next to the gallery data
// by scripts/gallery-shots.mjs (an <img> can load these cross-origin directly).
const GALLERY_SHOTS_BASE = "https://k1ln.github.io/VibePlugin/gallery/shots/";

function galleryShow(show){ $("galleryModal").hidden = !show; }
function galleryShowList(){
  $("galleryDetail").hidden = true;
  $("galleryListView").hidden = false;
  $("galleryTitle").textContent = "Gallery";
}
function galleryShortDesc(txt){
  if (!txt) return "";
  const s = String(txt).replace(/\s+/g, " ").trim();
  return s.length > 280 ? s.slice(0, 277) + "…" : s;   // list rows fit ~4 lines
}
async function openGallery(){
  galleryShow(true);
  galleryShowList();
  $("gallerySearch").value = "";
  galleryCat = null;
  if (galleryItems){ renderGallery(""); return; }
  $("galleryGrid").innerHTML = "";
  $("galleryStatus").textContent = "Loading the gallery…";
  let r; try { r = await N.galleryIndex(); } catch(e){ r = null; }
  if (!r || !r.ok || !Array.isArray(r.items)){
    $("galleryStatus").textContent = (r && r.message) || "Could not reach the gallery. Check your connection.";
    return;
  }
  // Only show entries that match this instance's type (synth vs effect) — you
  // can't run an effect .vstai in the instrument build and vice-versa.
  const wantInstrument = !!state.isInstrument;
  galleryItems = r.items.filter((it) => !!it.isInstrument === wantInstrument);
  renderGallery("");
}
// index.json rows carry `category` + `categoryOrder` (scripts/build-gallery.mjs);
// an older catalogue without them shows as one "Other" group and no chips.
const galleryCatOf = (it) => it.category || (it.isInstrument ? "Other Synths" : "Other Effects");
const galleryCatRank = (it) => it.categoryOrder == null ? 999 : it.categoryOrder;
let galleryCat = null;   // the selected category chip, or null for all
function renderGallery(query){
  const grid = $("galleryGrid"), chips = $("galleryChips");
  grid.innerHTML = ""; chips.innerHTML = "";
  const q = (query || "").trim().toLowerCase();
  const matched = (galleryItems || []).filter((it) =>
    !q || (it.name && it.name.toLowerCase().includes(q))
       || (it.explanation && it.explanation.toLowerCase().includes(q)));
  if (galleryCat && !matched.some((it) => galleryCatOf(it) === galleryCat)) galleryCat = null;
  // one chip per category that has a match (so a chip never lands on an empty list)
  const counts = new Map();
  for (const it of matched){
    const c = galleryCatOf(it), e = counts.get(c) || { n: 0, rank: galleryCatRank(it) };
    e.n++; counts.set(c, e);
  }
  if (counts.size > 1){
    const mk = (label, n, on, fn) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "gallery-chip" + (on ? " active" : "");
      b.textContent = label + " ";
      const i = document.createElement("i"); i.textContent = n; b.appendChild(i);
      b.addEventListener("click", fn); chips.appendChild(b);
    };
    mk("All", matched.length, galleryCat === null, () => { galleryCat = null; renderGallery(query); });
    for (const [c, e] of [...counts].sort((a, b) => a[1].rank - b[1].rank))
      mk(c, e.n, galleryCat === c, () => { galleryCat = galleryCat === c ? null : c; renderGallery(query); });
  }
  const list = matched.filter((it) => !galleryCat || galleryCatOf(it) === galleryCat);
  if (!list.length){
    $("galleryStatus").textContent =
      (galleryItems && galleryItems.length) ? "No matches." : "The gallery has no plugins of this type yet.";
    return;
  }
  $("galleryStatus").textContent = list.length + (list.length === 1 ? " plugin" : " plugins");
  // group under a heading per category, in the catalogue's display order
  const groups = new Map();
  for (const it of list){
    const c = galleryCatOf(it);
    if (!groups.has(c)) groups.set(c, { rank: galleryCatRank(it), items: [] });
    groups.get(c).items.push(it);
  }
  const ordered = [...groups].sort((a, b) => a[1].rank - b[1].rank);
  for (const [c, g] of ordered){
    if (groups.size > 1){
      const h = document.createElement("div"); h.className = "gallery-group"; h.textContent = c;
      const n = document.createElement("span"); n.textContent = g.items.length; h.appendChild(n);
      grid.appendChild(h);
    }
    for (const it of g.items){
    const card = document.createElement("button");
    card.className = "gallery-card"; card.type = "button";
    // Rendered-GUI thumbnail (lazy so a long list stays snappy). Entries
    // without a published shot just lose the image, keeping the text row.
    const shot = document.createElement("img");
    shot.className = "gc-shot"; shot.loading = "lazy"; shot.alt = "";
    shot.src = GALLERY_SHOTS_BASE + encodeURIComponent(it.id) + ".jpg";
    shot.addEventListener("error", () => shot.remove());
    const body = document.createElement("div"); body.className = "gc-body";
    const name = document.createElement("div"); name.className = "gc-name"; name.textContent = it.name || it.slug || "Untitled";
    const desc = document.createElement("div"); desc.className = "gc-desc"; desc.textContent = galleryShortDesc(it.explanation);
    const kind = document.createElement("span"); kind.className = "gc-kind"; kind.textContent = it.isInstrument ? "Instrument" : "Effect";
    body.append(name, desc, kind);
    card.append(shot, body);
    card.addEventListener("click", () => galleryOpenDetail(it));
    grid.appendChild(card);
    }
  }
}
function galleryOpenDetail(it){
  gallerySelected = it;
  $("galleryListView").hidden = true;
  $("galleryDetail").hidden = false;
  $("galleryTitle").textContent = it.name || "Plugin";
  $("galleryDetailName").textContent = it.name || it.slug || "Untitled";
  const shot = $("galleryDetailShot");
  shot.hidden = true;
  shot.onload  = () => { shot.hidden = false; };
  shot.onerror = () => { shot.hidden = true; };
  shot.src = GALLERY_SHOTS_BASE + encodeURIComponent(it.id) + ".jpg";
  $("galleryDetailDesc").textContent = it.explanation || "";
  $("galleryDetailStatus").textContent = "";
  const btn = $("galleryLoadBtn"); btn.disabled = false; btn.textContent = "Load Plugin";
}
async function galleryLoadSelected(){
  if (!gallerySelected) return;
  const slug = gallerySelected.slug || gallerySelected.id;
  if (!slug){ $("galleryDetailStatus").textContent = "This entry has no downloadable file."; return; }
  const btn = $("galleryLoadBtn");
  btn.disabled = true; btn.textContent = "Loading…";
  $("galleryDetailStatus").textContent = "Downloading " + (gallerySelected.name || slug) + "…";
  let r; try { r = await N.galleryLoad(slug); } catch(e){ r = null; }
  if (r && r.ok){
    state = await N.getState(); reseed(state); rebuildPresetSelect(state); reloadPreview();
    galleryShow(false);
    setStatus(r.message || ("Loaded " + (gallerySelected.name || slug)));
  } else {
    btn.disabled = false; btn.textContent = "Load Plugin";
    $("galleryDetailStatus").textContent = (r && r.message) || "Load failed.";
  }
}
on("galleryBtn","click", openGallery);
on("galleryCloseBtn","click", () => galleryShow(false));
on("galleryBackBtn","click", galleryShowList);
on("galleryLoadBtn","click", galleryLoadSelected);
$("gallerySearch").addEventListener("input", (e) => renderGallery(e.target.value));
$("galleryModal").addEventListener("click", (e) => { if (e.target === $("galleryModal")) galleryShow(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("galleryModal").hidden) galleryShow(false); });
on("compileBtn","click", doCompile);
on("fixBtn","click", doFix);
on("revertBtn","click", () => { edSet("dsp", state.assembly); edSet("html", state.html); setStatus("Reverted to the last compiled source."); });
on("keysBtn","click", () => selectTab("settings"));
on("accountBtn","click", () => N.openAccount());

/* ---------- cloud credits chip (header) ---------------------------- */
// How many cloud credits the signed-in account has left. Pulled from the
// server; shown only while signed in. Refreshed on boot, after each generate,
// and whenever the Account dialog reports a change (sign-in/out, top-up).
async function refreshAccount(){
  const chip = $("creditsChip");
  let a; try { a = await N.getAccount(); } catch { a = null; }
  if (!a || !a.signedIn){ chip.hidden = true; return; }
  if (a.ok && typeof a.credits === "number"){
    chip.textContent = a.credits.toLocaleString() + (a.credits === 1 ? " credit" : " credits");
    chip.classList.toggle("low", a.credits <= 0);
  } else {
    chip.textContent = "credits —";
    chip.classList.remove("low");
  }
  chip.hidden = false;
}
backend.addEventListener("accountChanged", refreshAccount);

/* ---------- settings tab (keys + design school) --------------------- */
let selectedDesign = "minimal";
async function renderSettings(){
  const s = await N.getSettings();
  if (s){
    $("setAnthropic").value = s.anthropicKey || "";
    $("setPublish").value   = s.publishUrl || "";
    $("setNotary").value    = s.notaryProfile || "";
    selectedDesign = s.designId || selectedDesign;
    const src = s.generationSource || "anthropic";
    $("srcCloud").checked     = src === "cloud";
    $("srcAnthropic").checked = src === "anthropic";
  }
  await renderDesigns();
  await renderDspLanguage();
  await renderUiLibs();
  await renderDiagnostics();
}
for (const id of ["srcCloud","srcAnthropic"])
  on(id, "change", async (e) => {
    state = await N.setGenerationSource(e.target.value);
    rebuildModelSelect(state);
    if (e.target.value === "cloud" && !state.signedIn) N.openAccount();
    if (e.target.value === "anthropic" && !$("setAnthropic").value.trim()) $("setAnthropic").focus();
    refreshAccount();
  });

/* ---------- diagnostics (log + technical state) ---------------------- */
// The plugin runs inside a DAW, which swallows stdout and hides log files, so
// the log has to be visible from inside the UI or it may as well not exist.
let diagTimer = null;

function fact(k, v, cls){
  const d = document.createElement("div");
  const kk = document.createElement("span"); kk.className = "k"; kk.textContent = k;
  const vv = document.createElement("span"); vv.className = "v" + (cls ? " " + cls : "");
  vv.textContent = String(v); vv.title = String(v);
  d.append(kk, vv); return d;
}

async function renderDiagnostics(){
  const d = await N.getDiagnostics();
  if (!d) return;

  const f = $("diagFacts");
  f.textContent = "";
  f.append(
    fact("Build",     d.build),
    fact("Model",     (d.provider ? d.provider + " · " : "") + (d.model || "?")),
    fact("Effort",    (d.effort || "?") + (d.thinking ? " · thinking on" : "")),
    fact("Kind",      d.kind || "?"),
    fact("DSP source", (d.asmChars || 0) + " chars"),
    fact("GUI source", (d.htmlChars || 0) + " chars"),
    fact("Compiled",  (d.wasmBytes || 0) + " bytes wasm", d.wasmBytes ? "ok" : "bad"),
    fact("UI assets", d.uiFound ? "found" : "MISSING", d.uiFound ? "ok" : "bad"),
    fact("Compiler",  d.compilerFound ? "found" : "MISSING", d.compilerFound ? "ok" : "bad"),
    fact("Dev log",   d.devMode ? d.logFile : "off (in-memory only)"),
    fact("System",    (d.os || "?") + " · JUCE " + (d.juce || "?")),
  );

  // Only auto-scroll when already pinned to the bottom, so reading history
  // isn't yanked away by the auto-refresh.
  const el = $("diagLog");
  const pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  el.textContent = d.log || "(nothing logged yet)";
  if (pinned) el.scrollTop = el.scrollHeight;
}

function diagAuto(onOff){
  if (diagTimer) { clearInterval(diagTimer); diagTimer = null; }
  if (onOff) diagTimer = setInterval(() => {
    if (activeTab === "settings") renderDiagnostics();
  }, 1500);
}

on("diagRefreshBtn","click", renderDiagnostics);
on("diagAutoChk","change", (e) => diagAuto(e.target.checked));
on("diagClearBtn","click", async () => {
  await N.clearDiagnostics();
  await renderDiagnostics();
  $("diagStatus").textContent = "cleared";
  setTimeout(() => $("diagStatus").textContent = "", 1500);
});
on("diagCopyBtn","click", async () => {
  const facts = [...$("diagFacts").children].map(c => c.textContent).join("\n");
  const text  = facts + "\n\n" + $("diagLog").textContent;
  try { await navigator.clipboard.writeText(text); $("diagStatus").textContent = "copied"; }
  catch { // clipboard API is often blocked inside a plugin WebView — select instead
    const r = document.createRange(); r.selectNodeContents($("diagLog"));
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    $("diagStatus").textContent = "selected — press Cmd/Ctrl+C";
  }
  setTimeout(() => $("diagStatus").textContent = "", 2500);
});
diagAuto(true);
async function renderDesigns(){
  const rows = await N.getDesigns();
  const grid = $("designGrid");
  grid.innerHTML = "";
  for (const d of (rows || [])){
    const ai = d.id === "__ai";
    if (d.selected && !ai) selectedDesign = d.id;
    if (ai && d.selected) $("styleChk").checked = false;
    else if (!ai && d.selected) $("styleChk").checked = true;
    const card = document.createElement("button");
    card.className = "design-card" + (d.selected ? " on" : "");
    card.type = "button";
    const name = document.createElement("div"); name.className = "dc-name"; name.textContent = d.name;
    const blurb = document.createElement("div"); blurb.className = "dc-blurb"; blurb.textContent = d.blurb || "";
    card.append(name, blurb);
    if (!d.builtin){
      const tag = document.createElement("span"); tag.className = "dc-tag"; tag.textContent = "custom";
      card.append(tag);
      const del = document.createElement("span"); del.className = "dc-del"; del.textContent = "✕"; del.title = "Remove this imported design";
      del.addEventListener("click", async (e) => {
        e.stopPropagation();
        await N.removeDesign(d.id);
        await renderDesigns(); reloadPreview();
        $("designStatus").textContent = "Removed.";
      });
      card.append(del);
    }
    card.addEventListener("click", async () => {
      const r = await N.setDesign(d.id);
      if (!ai){ selectedDesign = d.id; applyTheme(d.theme); }   // re-skin the shell immediately (live, no reload)
      $("styleChk").checked = !ai;
      await renderDesigns(); reloadPreview();
      $("designStatus").textContent = r ? r.message : "";
    });
    grid.append(card);
  }
}
/* ---------- DSP language picker (Settings) ------------------------------ */
async function renderDspLanguage(){
  const res = await N.getDspLanguage();
  const grid = $("dspLangGrid");
  if (!grid || !res) return;
  grid.innerHTML = "";
  for (const l of (res.rows || [])){
    const card = document.createElement("div");
    card.className = "design-card" + (l.selected ? " on" : "");
    card.setAttribute("role", "button"); card.tabIndex = 0;
    const name = document.createElement("div"); name.className = "dc-name"; name.textContent = l.name;
    const blurb = document.createElement("div"); blurb.className = "dc-blurb"; blurb.textContent = l.blurb || "";
    card.append(name, blurb);
    const pick = async () => {
      const r = await N.setDspLanguage(l.id);
      $("dspLangStatus").textContent = r ? r.message : "";
      state = await N.getState(); reseed(state);
      await renderDspLanguage();
    };
    card.addEventListener("click", pick);
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " "){ e.preventDefault(); pick(); } });
    grid.append(card);
  }
  if (res.currentPluginLanguage)
    $("dspLangStatus").textContent = $("dspLangStatus").textContent
      || ("The open plugin is written in " + res.currentPluginLanguage + " and stays that way.");
}
/* ---------- UI library (webaudio-controls / jQuery Knob / NexusUI) ----- */
async function renderUiLibs(){
  const rows = await N.getUiLibs();
  const grid = $("uiLibGrid");
  if (!grid) return;
  grid.innerHTML = "";
  for (const l of (rows || [])){
    const card = document.createElement("div");
    card.className = "design-card" + (l.selected ? " on" : "");
    card.setAttribute("role", "button"); card.tabIndex = 0;
    const name = document.createElement("div"); name.className = "dc-name"; name.textContent = l.name;
    const blurb = document.createElement("div"); blurb.className = "dc-blurb"; blurb.textContent = l.blurb || "";
    card.append(name, blurb);
    if (l.license){
      const tag = document.createElement("span"); tag.className = "dc-tag"; tag.textContent = l.license;
      card.append(tag);
    }
    if (l.hasExample){
      const ex = document.createElement("button");
      ex.type = "button"; ex.className = "btn dc-example"; ex.textContent = "Show example";
      ex.title = "Preview a working example GUI built with " + l.name + " in the GUI tab";
      ex.addEventListener("click", async (e) => {
        e.stopPropagation();
        const r = await N.showUiLibExample(l.id);
        $("uiLibStatus").textContent = r ? r.message : "";
        if (r && r.ok){ selectTab("preview"); reloadPreview(); }
      });
      card.append(ex);
    }
    const pick = async () => {
      const r = await N.setUiLib(l.id);
      $("uiLibStatus").textContent = r ? r.message : "";
      await renderUiLibs();
    };
    card.addEventListener("click", pick);
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " "){ e.preventDefault(); pick(); } });
    grid.append(card);
  }
}
on("setSaveBtn","click", async () => {
  const r = await N.saveSettings(JSON.stringify({
    anthropicKey:  $("setAnthropic").value.trim(),
    publishUrl:    $("setPublish").value.trim(),
    notaryProfile: $("setNotary").value.trim(),
  }));
  $("setStatus").textContent = r ? r.message : "Saved.";
});
on("importDesignBtn","click", async () => {
  const r = await N.importDesign();
  $("designStatus").textContent = r ? r.message : "";
  if (r && r.ok){ await renderDesigns(); reloadPreview(); }
});
on("exportDesignBtn","click", async () => {
  const r = await N.exportDesign(selectedDesign);
  $("designStatus").textContent = r ? r.message : "";
});

/* ---------- collapse the AI editor down to the GUI ------------------- */
let collapsed = false;
function setCollapsed(c){
  collapsed = c;
  document.body.classList.toggle("collapsed", c);
  $("collapseBtn").textContent = c ? "Show editor ▾" : "Hide editor ▴";
  $("collapseBtn").title = c ? "Show the full editor" : "Hide the editor — show just the plugin GUI";
  if (c) selectTab("preview");   // collapsed view shows the generated GUI
  // let Monaco / preview re-measure after the layout change
  for (const k in editors) if (editors[k] && editors[k].layout) editors[k].layout();
}
on("collapseBtn","click", () => setCollapsed(!collapsed));

// Cmd+Enter (macOS) / Ctrl+Enter (Windows, Linux) generates. A bare Enter inserts
// a newline like any other textarea, so a multi-line prompt can't fire a build by
// accident half-way through being typed.
$("promptBox").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)){ e.preventDefault(); doGenerate(); }
});

/* ---------- standard UI tab ----------------------------------------- */
on("stdSaveBtn","click", async () => { const r = await N.saveStandardUi(edGet("std")); setStatus(r ? r.message : ""); });
on("stdResetBtn","click", async () => { const html = await N.resetStandardUi(); edSet("std", html); setStatus("Standard UI reset to the built-in default."); });

/* ---------- chatbot modal ------------------------------------------- */
// Robust clipboard: Clipboard API → execCommand fallback → show text to copy.
async function copyText(text, target){
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand("copy"); document.body.removeChild(ta);
    if (ok) return true;
  } catch {}
  if (target){ target.value = text; target.focus(); target.select(); }   // last resort: let them ⌘C
  return false;
}
// "Same chat" = a short follow-up prompt that leans on the chatbot's own context
// instead of re-pasting the system rules + current code. Only meaningful once a
// plugin exists.
function sameChatActive(){ return !$("sameChatWrap").hidden && $("sameChatChk").checked; }
async function copyPrompt(){
  const desc = $("promptBox").value.trim();
  let text;
  try { text = sameChatActive() ? await N.buildManualUpdatePrompt(desc)
                                 : await N.buildManualPrompt(desc); }
  catch (e){ $("chatStatus").textContent = "Couldn't build the prompt: " + e; return; }
  const copied = await copyText(text, $("promptCopyArea"));
  $("promptCopyArea").value = text;
  const sc = sameChatActive();
  $("chatStatus").textContent = copied
    ? (sc ? "Short update prompt copied — paste it into the SAME chat."
          : (desc ? "Prompt copied — paste it into a chatbot." : "Prompt copied. Tip: describe what you want above for a better result."))
    : "Select the prompt below and copy it (⌘/Ctrl+C).";
}
on("chatbotBtn","click", () => {
  $("chatModal").hidden = false;
  $("chatStatus").textContent = "";
  for (const id of ["asmPaste","htmlPaste","jsonPaste","replyPaste"]) $(id).value = "";
  setPasteMode("one");     // one full-reply paste is the default
  // Offer the "same chat" shortcut only when there's already a plugin to edit.
  $("sameChatWrap").hidden = !state.hasPlugin;
  $("sameChatChk").checked = false;
  clearError();
  copyPrompt();
});
on("copyPromptBtn","click", copyPrompt);
on("sameChatChk","change", copyPrompt);
on("chatCloseBtn","click", () => { $("chatModal").hidden = true; });

// Paste mode: "one" = single full reply (default), "parts" = three separate boxes.
let pasteMode = "one";
function setPasteMode(mode){
  pasteMode = (mode === "parts") ? "parts" : "one";
  $("pasteOne").hidden   = pasteMode !== "one";
  $("pasteParts").hidden = pasteMode !== "parts";
  $("modeOneBtn").classList.toggle("active",   pasteMode === "one");
  $("modePartsBtn").classList.toggle("active", pasteMode === "parts");
}
on("modeOneBtn","click",   () => setPasteMode("one"));
on("modePartsBtn","click", () => setPasteMode("parts"));

// Parse ```fenced blocks out of a full reply into {asm, html, json}.
function splitFenced(text){
  const out = { asm:"", html:"", json:"" }, blocks = [];
  const re = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g; let m;
  while ((m = re.exec(text))) blocks.push({ lang:(m[1]||"").toLowerCase(), body:m[2].trim() });
  const claimed = new Set();
  const pick = (langs) => {
    for (const l of langs){
      const i = blocks.findIndex((x, ix) => x.lang === l && !claimed.has(ix));
      if (i >= 0){ claimed.add(i); return blocks[i].body; }
    }
    return "";
  };
  out.asm  = pick(["assemblyscript","faust","dsp","typescript","ts","javascript","js","as"]);
  out.html = pick(["html","htm","xml"]);
  out.json = pick(["json","json5"]);
  // Positional fallback for untagged blocks — never reuse one already claimed by
  // a tagged role (else a json-only-tagged reply mis-fills the HTML box).
  const nextFree = () => {
    const i = blocks.findIndex((_, ix) => !claimed.has(ix));
    if (i < 0) return "";
    claimed.add(i); return blocks[i].body;
  };
  if (!out.asm)  out.asm  = nextFree();
  if (!out.html) out.html = nextFree();
  if (!out.json) out.json = nextFree();
  return out;
}
on("splitPasteBtn","click", () => {
  // Operate on whatever's in the AssemblyScript box (paste the whole reply there).
  const src = $("asmPaste").value;
  if (!/```/.test(src)){ $("chatStatus").textContent = "Paste the full reply into the DSP box first, then click again."; return; }
  const p = splitFenced(src);
  if (p.asm)  $("asmPaste").value  = p.asm;
  if (p.html) $("htmlPaste").value = p.html;
  if (p.json) $("jsonPaste").value = p.json;
  $("chatStatus").textContent = "Split into the boxes — review, then Apply & build.";
});
let lastBuiltAsm = "";   // remember the source we tried, for the fix request
function showError(msg){
  $("errorBox").value = msg || "Unknown error.";
  $("errorWrap").hidden = false; $("errorActions").hidden = false;
  $("errorBox").scrollIntoView({ block:"nearest" });
}
function clearError(){ $("errorWrap").hidden = true; $("errorActions").hidden = true; $("errorBox").value = ""; }

// Shared result handling for both paste modes: on success close the modal (the
// plugin is built), otherwise surface the error inline so it can be fixed.
function manualBuildResult(r){
  if (r && r.ok){
    $("chatModal").hidden = true;
    $("chatStatus").textContent = "";
    setStatus("Built ✓");
  } else {
    $("chatStatus").textContent = "It didn't build — see the error below.";
    showError(r ? r.message : "unknown");
  }
}

on("applyReplyBtn","click", async () => {
  const prompt = $("promptBox").value.trim();
  clearError();

  if (pasteMode === "one"){
    const reply = $("replyPaste").value.trim();
    if (!reply){ $("chatStatus").textContent = "Paste the chatbot's reply first."; return; }
    lastBuiltAsm = splitFenced(reply).asm || reply;   // keep the source for the fix request
    $("chatStatus").textContent = "Compiling pasted reply…";
    const r = await N.applyManualReply(reply, prompt);
    manualBuildResult(r);
    return;
  }

  // Three-parts mode.
  let asm = $("asmPaste").value.trim();
  let html = $("htmlPaste").value.trim();
  let json = $("jsonPaste").value.trim();
  // Be forgiving: if someone dropped the whole fenced reply into the asm box, split it.
  if (/```/.test(asm)){ const p = splitFenced(asm); asm = p.asm || asm; html = html || p.html; json = json || p.json; }
  if (!asm){ $("chatStatus").textContent = "Paste the DSP code block first."; return; }
  lastBuiltAsm = asm;
  $("chatStatus").textContent = "Compiling pasted code…";
  const r = await N.applyManualParts(asm, html, json, prompt);
  manualBuildResult(r);
});
on("copyErrorBtn","click", async () => {
  const ok = await copyText($("errorBox").value, $("errorBox"));
  $("chatStatus").textContent = ok ? "Error copied." : "Select the error text and copy it (⌘/Ctrl+C).";
});
on("copyFixBtn","click", async () => {
  const fix = await N.manualFixPrompt(lastBuiltAsm, $("errorBox").value);
  const ok = await copyText(fix, $("errorBox"));
  $("chatStatus").textContent = ok ? "Fix request copied — paste it back into the SAME chat, then paste the new reply above."
                                   : "Couldn't copy — the fix request is in the box; select and copy it.";
});

/* ---------- boot ----------------------------------------------------- */
(async function init(){
  await loadMonaco();
  state = await N.getState();
  applyTheme(state.designTheme);
  rebuildModelSelect(state);
  rebuildPresetSelect(state);
  reseed(state);
  edSet("std", await N.getStandardUi());
  selectTab("preview");
  // Signal the backend our bridge is live; it returns the freshest state
  // (e.g. Ollama models discovered during startup) and starts emitting events.
  try { state = await N.ready(); applyTheme(state.designTheme); rebuildModelSelect(state); rebuildPresetSelect(state); reseed(state); } catch (e) {}
  setStatus("Ready.");
  refreshAccount();   // show the signed-in account's cloud credits in the header
})();
