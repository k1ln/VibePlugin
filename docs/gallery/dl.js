// dl.js — the optional downloads next to .vstai: WebCLAP bundles (webclap/index.json, hosted
// here), signed locked VST3s per OS (vst3/index.json) and native CLAP/VST3/AU/LV2/app builds
// (native/index.json, made by scripts/publish-native.py). The zips of the last two live in an
// object-storage bucket named by their `base`. All manifests are optional: a missing one just
// hides its buttons.

const OS_LABEL = { macos: "macOS", windows: "Windows", linux: "Linux" };
const OS_ORDER = ["macos", "windows", "linux"];

export async function loadDownloads() {
  const get = async (u) => { try { const r = await fetch(u, { cache: "no-cache" }); return r.ok ? await r.json() : null; } catch { return null; } };
  const [webclap, vst3, native] = await Promise.all([get("webclap/index.json"), get("vst3/index.json"), get("native/index.json")]);
  return { webclap: webclap || {}, vst3: vst3 && vst3.base ? vst3 : { base: "", items: {} },
           native: native && native.base ? native : { base: "", items: {}, all: {} } };
}

// The viewer's OS first, so the likely download is one click.
function guessOs() {
  const p = (navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  return /mac|iphone|ipad/.test(p) ? "macos" : /win/.test(p) ? "windows" : /linux|x11/.test(p) ? "linux" : "";
}

export function webclapLink(dl, id, cls) {
  const e = dl.webclap[id];
  if (!e || !e.file) return null;
  const a = document.createElement("a");
  a.className = cls; a.href = "webclap/" + encodeURIComponent(e.file); a.download = e.file;
  a.title = "WebCLAP bundle for browser hosts such as openDAW (Load Plugin → Import WebCLAP…)";
  a.textContent = cls.includes("btn") ? "Download WebCLAP" : "↓ WebCLAP";
  return a;
}

// A button that opens a small menu of per-OS VST3 zips. Returns null when none are published.
export function vst3Menu(dl, id, cls) {
  const item = dl.vst3.items[id];
  const oses = item ? OS_ORDER.filter((o) => item[o]) : [];
  if (!oses.length) return null;
  const mine = guessOs();
  oses.sort((a, b) => (b === mine) - (a === mine));
  const wrap = document.createElement("span");
  wrap.className = "dl-pop";
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = cls; btn.setAttribute("aria-haspopup", "true");
  btn.textContent = cls.includes("btn") ? "Download VST3 ▾" : "↓ VST3 ▾";
  btn.title = "Locked, signed VST3 plugin — pick your OS";
  const menu = document.createElement("span");
  menu.className = "dl-menu"; menu.hidden = true;
  for (const o of oses) {
    const e = item[o];
    const a = document.createElement("a");
    a.href = dl.vst3.base + encodeURIComponent(e.file);
    a.textContent = `${OS_LABEL[o]} · ${(e.bytes / 1048576).toFixed(1)} MB`;
    a.title = { notarized: "Developer ID signed + notarized", "developer-id": "Developer ID signed", authenticode: "Authenticode signed" }[e.signed] || "Unsigned build";
    menu.appendChild(a);
  }
  const close = () => { menu.hidden = true; };
  btn.addEventListener("click", (ev) => { ev.stopPropagation(); menu.hidden = !menu.hidden; });
  menu.addEventListener("click", (ev) => { ev.stopPropagation(); close(); });
  document.addEventListener("click", close);
  wrap.append(btn, menu);
  return wrap;
}

const FORMAT_LABEL = { clap: "CLAP", vst3: "VST3", au: "Audio Unit", lv2: "LV2", app: "App" };
const size = (bytes) => bytes < 100e6 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.round(bytes / 1048576)} MB`;

// A button that opens a menu: one group per OS (the viewer's first), one link per entry.
function popup(label, title, cls, groups) {
  const wrap = document.createElement("span");
  wrap.className = "dl-pop";
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = cls; btn.setAttribute("aria-haspopup", "true");
  btn.textContent = label; btn.title = title;
  const menu = document.createElement("span");
  menu.className = "dl-menu dl-groups"; menu.hidden = true;
  for (const [heading, links] of groups) {
    const h = document.createElement("span");
    h.className = "dl-os"; h.textContent = heading;
    menu.appendChild(h);
    for (const [text, href] of links) {
      const a = document.createElement("a");
      a.href = href; a.textContent = text;
      menu.appendChild(a);
    }
  }
  const close = () => { menu.hidden = true; };
  btn.addEventListener("click", (ev) => { ev.stopPropagation(); const open = menu.hidden; document.body.click(); menu.hidden = !open; });
  menu.addEventListener("click", (ev) => { ev.stopPropagation(); close(); });
  document.addEventListener("click", close);
  wrap.append(btn, menu);
  return wrap;
}

function byOs(table) {
  const mine = guessOs();
  return OS_ORDER.filter((o) => table && table[o]).sort((a, b) => (b === mine) - (a === mine));
}

// One plugin's native builds. Returns null when none are published.
export function nativeMenu(dl, id, cls) {
  const item = dl.native.items[id];
  const oses = byOs(item);
  if (!oses.length) return null;
  const groups = oses.map((os) => [OS_LABEL[os], Object.keys(FORMAT_LABEL).filter((f) => item[os][f])
    .map((f) => [`${FORMAT_LABEL[f]} · ${size(item[os][f])}`, `${dl.native.base}${encodeURIComponent(id)}-${os}-${f}.zip`])]);
  return popup(cls.includes("btn") ? "Download plugin ▾" : "↓ Plugin ▾", "CLAP, VST3, Audio Unit, LV2 and standalone app", cls, groups);
}

// The whole catalogue in one archive, per format. Returns null when none are published.
export function allMenu(dl, cls) {
  const all = dl.native.all || {};
  const oses = byOs(all);
  if (!oses.length) return null;
  const groups = oses.map((os) => [OS_LABEL[os], Object.entries(all[os])
    .map(([f, e]) => [`All as ${FORMAT_LABEL[f] || f} · ${e.count} plugins · ${size(e.bytes)}`, dl.native.base + encodeURIComponent(e.file)])]);
  return popup("Download all ▾", "Every gallery plugin in one archive", cls, groups);
}
