#!/usr/bin/env python3
"""Puts together the window of VibePlugin on Klanghafen in build-hafen/page.

The pages are those of the JUCE build (ui/), unchanged on disk. What the JUCE plugin did in C++
behind them is JavaScript here (hafen/page/). Run by hafen/build.sh.
"""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parent.parent
ui, mine, out = root / "ui", root / "hafen" / "page", root / "build-hafen" / "page"


def write(name, text):
    path = out / name
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists() or path.read_text(encoding="utf-8") != text:  # keep the date: less to rebuild
        path.write_text(text, encoding="utf-8")


def copy(source, name):
    path = out / name
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists() or path.read_bytes() != source.read_bytes():
        shutil.copyfile(source, path)


def replace(text, old, new):
    if old not in text:
        raise SystemExit(f"hafen/page.py: the page no longer has: {old!r}")
    return text.replace(old, new, 1)


def raw_strings(source):
    """The C++ raw string literals of a source text, in order."""
    return [m.group(2) for m in re.finditer(r'R"([A-Z]*)\((.*?)\)\1"', source, re.S)]


def read(path):
    return (root / path).read_text(encoding="utf-8")


def libraries():
    """The widget libraries of src/UiLibs.h: id, name, license, blurb, files, notice, usage, example."""
    text = read("src/UiLibs.h")
    found = []
    quoted = r'"((?:[^"\\]|\\.)*)"'
    for block in re.findall(r"v\.push_back \(\{(.*?)\n            \}\);", text, re.S):
        head, _, tail = block.partition('R"UIL(')
        usage, _, example = tail.partition(')UIL",')
        before, _, after = head.partition("{")
        files, _, notice = after.partition("}")
        ident, name, licence, blurb = [json.loads(f'"{s}"') for s in re.findall(quoted, before)[:4]]
        found.append({
            "id": ident, "name": name, "license": licence, "blurb": blurb,
            "files": re.findall(quoted, files),
            "notice": "".join(json.loads(f'"{s}"') for s in re.findall(quoted, notice)),
            "usage": usage, "example": re.findall(quoted, example)[0],
        })
    if len(found) < 3:
        raise SystemExit("hafen/page.py: could not read src/UiLibs.h")
    return found


def main():
    page = read("ui/shell.html")
    page = replace(page, '<iframe id="preview" src="preview"',
                   # A generated GUI is code from a model: it gets its own origin and no way to the plugin.
                   '<iframe id="preview" sandbox="allow-scripts allow-modals allow-pointer-lock"')
    version = json.loads(read("hafen/fx/plugin.json"))["version"]
    page = replace(page, "__VSTAI_BUILD__", version)
    page = replace(page, '<script type="module" src="shell.js"',
                   '<script src="hafen.js"></script>\n  <script type="module" src="shell.js"')
    # An exported plugin is the generated GUI and nothing else (its document says locked).
    page = replace(page, "</head>", "<style>body.locked > :not(main), body.locked .modal{display:none !important}"
                   "body.locked .pane{display:none !important}"
                   "body.locked .pane[data-pane=preview]{display:block !important}</style>\n</head>")
    # A generated GUI cannot leave its frame for another address. Its own page's policy (sealed.js)
    # cannot say that: this is the window's to decide.
    page = replace(page, "<head>", '<head>\n<meta http-equiv="Content-Security-Policy" content="frame-src \'none\'">')
    write("index.html", page)

    shell = read("ui/shell.js")
    # The GUI is handed to the frame as text: there is no server to load it from.
    shell = replace(shell, "let previewInline = false;", "let previewInline = true;")
    shell = replace(shell, "armPreviewWatchdog();\n\n/* ---------- tabs", "loadPreviewInline();\n\n/* ---------- tabs")
    # The editor's worker does nothing here and cannot load its script from the plugin: an empty one.
    shell, found = re.subn(r""" \+\s*"importScripts\('" \+ vsBase \+ "/base/worker/workerMain\.js'\);";""", ";", shell)
    if not found:
        raise SystemExit("hafen/page.py: the editor's worker is set up differently now")
    start = shell.index("function setDspLanguageUi(lang, name){")
    end = shell.index("\n}\n", start) + 3
    shell = shell[:start] + """function setDspLanguageUi(lang, name){
  const l = byName(lang);
  $("dspTab").textContent = "DSP (" + l.name + ")";
  const tag = $("asmPasteTag"); if (tag) tag.textContent = l.name + " · " + l.file;
  const ta = $("asmPaste"); if (ta) ta.placeholder = "// paste the " + l.name + " code here";
  const rp = $("replyPaste");
  if (rp) rp.placeholder = "paste the chatbot's entire reply here — the ```" + l.id + ", ```html and ```json blocks are detected automatically";
  if (monaco && editors.dsp && editors.dsp.getModel && editors.dsp.getModel())
    monaco.editor.setModelLanguage(editors.dsp.getModel(), l.mode);
}
""" + shell[end:]
    shell = 'import { byName } from "./vibe/languages.js";\n' + shell
    shell = replace(shell, 'state && state.language === "faust" ? "faust" : "typescript"',
                    'byName(state && state.language).mode')
    # The server sleeps when unused: someone signed in sees their credits' place at once, not after it woke.
    shell = replace(shell, '"openAccount","getAccount",', '"openAccount","getAccount","getSignedIn",')
    shell = replace(shell, "let a; try { a = await N.getAccount(); } catch { a = null; }",
                    """if (chip.hidden && await N.getSignedIn()){ chip.textContent = "credits …"; chip.hidden = false; }
  let a; try { a = await N.getAccount(); } catch { a = null; }""")
    write("shell.js", shell)

    for path in sorted((ui / "webclap").iterdir()):
        copy(path, f"vibe/webclap/{path.name}")
    copy(ui / "shell.css", "shell.css")
    for folder in ["libs", "designs"]:
        for path in sorted((ui / folder).rglob("*")):
            if path.is_file() and not path.name.startswith("."):
                copy(path, path.relative_to(ui).as_posix())
    # The editor without its background workers (the page does not start them) and translations.
    for path in sorted((ui / "vendor" / "monaco").rglob("*")):
        name = path.name
        if path.is_file() and not (name.startswith("nls.messages.") or name.endswith("Worker.js")
                                   or name == "workerMain.js" or name.startswith(".")):
            copy(path, path.relative_to(ui).as_posix())

    # What the JUCE plugin adds to every generated GUI: window.vstai and the sound browser.
    shim = raw_strings(read("src/BridgeShim.h").split("kBridgeShim = ", 1)[1])[0]
    # The window is told where the pointer is, to show a knob's menu there.
    shim = replace(shim, "send('/__vstai/ctxmenu/' + i)",
                   "send('/__vstai/ctxmenu/' + i + '/' + (window.__vstaiAt || [0, 0]).join('/'))")
    browser = "".join(raw_strings(read("src/PresetBrowserUi.h")))
    write("vibe/starters.json", json.dumps(starters()))
    write("vibe/prompts.json", json.dumps(prompts()))
    write("vibe/gui-scripts.json", json.dumps({"bridge": shim, "sounds": browser}))
    designs = re.findall(r'"([a-z-]+)"', between_braces(read("src/Designs.h"), "builtinIds"))
    write("vibe/catalog.json", json.dumps({
        "designs": designs,
        "libs": libraries(),
        "starter": raw_strings(read("src/PluginProcessor.cpp").split("kDefaultHtml = ", 1)[1])[0],
    }))

    copy(mine / "juce.js", "js/juce/index.js")
    for path in sorted(mine.glob("*.js")):
        if path.name not in ("juce.js", "asc.js", "faust.js"):
            copy(path, f"vibe/{path.name}")

    compilers(out / "vibe")
    licenses()


def licenses():
    """The license texts of VibePlugin and of what is in its window, for every built plugin."""
    modules = root / "compiler" / "node_modules"
    files = [root / "LICENSE", root / "THIRD_PARTY_NOTICES.md", *sorted((ui / "libs" / "licenses").glob("*.txt")),
             modules / "assemblyscript" / "LICENSE", modules / "assemblyscript" / "NOTICE",
             modules / "binaryen" / "LICENSE", modules / "long" / "LICENSE",
             modules / "@grame" / "faustwasm" / "COPYING.txt"]
    text = "\n".join(f"{'-' * 78}\n{path.relative_to(root).as_posix()}\n{'-' * 78}\n\n"
                     + path.read_text(encoding="utf-8-sig", errors="replace").strip() + "\n" for path in files)
    made = root / "build-hafen" / "licenses.txt"
    if not made.exists() or made.read_text(encoding="utf-8") != text:
        made.write_text(text, encoding="utf-8")


def compilers(into):
    """The two compilers that run in the window, with what both need (Binaryen) in a file of its own."""
    sources = [mine / "asc.js", mine / "faust.js", root / "compiler" / "faust-adapter.mjs",
               root / "compiler" / "faust-math.mjs",
               root.parent / "Klanghafen" / "lib" / "assemblyscript" / "hafen" / "index.ts"]
    made = into / "asc.js"
    if made.exists() and made.stat().st_mtime >= max(s.stat().st_mtime for s in sources):
        return
    modules = root / "compiler" / "node_modules"
    esbuild = modules / ".bin" / ("esbuild.cmd" if os.name == "nt" else "esbuild")
    if not esbuild.exists() or not (modules / "@grame" / "faustwasm").is_dir():
        raise SystemExit("hafen/page.py: run compiler/build.sh first (it installs the compilers)")
    for old in into.glob("chunk-*.js"):
        old.unlink()
    subprocess.run([str(esbuild), str(mine / "asc.js"), str(mine / "faust.js"), "--bundle", "--splitting",
                    "--format=esm", "--platform=browser", "--minify", f"--outdir={into}",
                    "--loader:.wasm=binary", "--loader:.data=binary", "--loader:.ts=text", "--external:fs", "--external:path",
                    "--external:url", "--external:module", "--external:crypto", "--external:node:*",
                    # One copy of each, the ones of compiler/: hafen/page/ is not below it.
                    f"--alias:assemblyscript/asc={modules / 'assemblyscript' / 'dist' / 'asc.js'}",
                    f"--alias:binaryen={modules / 'binaryen' / 'index.js'}",
                    "--log-level=warning"],
                   check=True, env={**os.environ, "NODE_PATH": str(modules)})


def prompts():
    """The texts sent to a model, from the sources of the JUCE plugin and of Klanghafen."""
    def text(path, name):
        source = read(path)
        declaration = source[source.index(f"{name} = R"):]
        declaration = declaration[:re.search(r'\)[A-Z]*";', declaration).end()]
        return "".join(raw_strings(declaration))

    klanghafen = root.parent / "Klanghafen"
    return {
        "system": text("src/Prompt.h", "kSystemPrompt"),
        "typeRules": text("src/Prompt.h", "kAsTypeRules"),
        "guiContract": text("src/Prompt.h", "kGuiHostContract"),
        "manualFormat": text("src/Prompt.h", "kManualFormat"),
        "schema": text("src/Prompt.h", "kOutputSchemaJson"),
        "faustSpec": text("src/FaustPrompt.h", "kFaustDspSpec"),
        "faustRules": text("src/FaustPrompt.h", "kFaustRules"),
        "planner": text("src/Planner.h", "kPlannerSystem"),
        "contract": (klanghafen / "core" / "hafen_dsp.h").read_text(encoding="utf-8"),
        "library": (klanghafen / "docs" / "library.md").read_text(encoding="utf-8"),
        "simd": (klanghafen / "docs" / "simd.md").read_text(encoding="utf-8"),
    }


def starters():
    """A working example for every language of the compiler pack, from Klanghafen's starters, with
    the knobs written into the code as VibePlugin reads them."""
    found = {}
    for language, comment in [("c", "//"), ("cpp", "//"), ("rust", "//"), ("zig", "//"), ("go", "//"),
                              ("nim", "#"), ("d", "//")]:
        for kind, starter in [("effect", "gain"), ("instrument", "synth")]:
            folder = root.parent / "Klanghafen" / "languages" / language / starter
            plugin = json.loads((folder / "plugin.json").read_text(encoding="utf-8"))
            knobs = "".join(f'{comment} @param {p["id"]} "{p["name"]}" {p["min"]} {p["max"]} {p["default"]}'
                            f'{" " + p["unit"] if p.get("unit") else ""}\n' for p in plugin["params"])
            source = (folder / plugin["source"]).read_text(encoding="utf-8")
            found.setdefault(language, {})[kind] = (
                f"{comment} Knobs: @param number \"name\" lowest highest default\n{knobs}\n{source}")
    return found


def between_braces(source, name):
    rest = source[source.index(name):]
    return rest[rest.index("return {"):rest.index("};")]


if __name__ == "__main__":
    main()
