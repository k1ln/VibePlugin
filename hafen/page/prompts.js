// What is sent to the model, as src/Prompt.h, src/FaustPrompt.h and src/Planner.h send it. The
// long texts are taken from those files by hafen/page.py (vibe/prompts.json). The compiled
// languages get Klanghafen's contract and sound library; VibePlugin-server builds the same prompt
// for them (its src/prompts.ts): keep the two alike.
import { byName } from './languages.js';

let texts, starters;

export async function load(starterCode) {
    texts = await (await fetch('vibe/prompts.json')).json();
    starters = starterCode;
}

export const planner = () => texts.planner;
export const schema = () => JSON.parse(texts.schema);

const rule = '============================================================\n';
// Where the GUI half of the system prompt starts. It is the same for every language.
const guiMark = '- One HTML doc. Inline all CSS/JS.';
const guiStart = () => {
    const at = texts.system.indexOf(guiMark);
    if (at < 0) throw new Error('the start of the GUI half of the system prompt has moved');
    return at;
};

// ---- the system prompt ------------------------------------------------------------------------

function libraryFor(language) {
    const doc = texts.library;
    const blocks = doc.slice(doc.indexOf('## The blocks'), doc.indexOf('## In your language'));
    const table = doc.slice(doc.indexOf('## In your language'), doc.indexOf('## Faust'));
    const lines = table.split('\n');
    const head = lines.filter(l => l.startsWith('| Language') || l.startsWith('|---'));
    const row = lines.filter(l => l.startsWith(`| ${language.name} |`));
    const differences = table.slice(table.indexOf('Where they differ:'));
    const text = `${rule}THE SOUND LIBRARY (tested building blocks - use them before writing your own)\n${rule}${blocks}`
        + `In ${language.name}:\n\n${[...head, ...row].join('\n')}\n\n${differences.trim()}\n\n`;
    return language.id === 'assemblyscript' ? text
        : text.replace(/, or in AssemblyScript at the\s+top level/, '').replace(/,\s+AssemblyScript `new Delay\(size\)`/, '');
}

const notes = {
    c: 'C (C11 with zig cc). <math.h> and <string.h> work. #include "hafen_dsp.h", and #include "hafen_lib.h" for the library. Call hafen_run_constructors() first in hafen_prepare.',
    cpp: 'C++20 without exceptions and RTTI. #include "hafen_dsp.h", and #include "hafen_lib.hpp" for the library. Call hafen_run_constructors() first in hafen_prepare. Export with C linkage, as hafen_dsp.h declares.',
    rust: 'Rust 2021, one file, no external crates: only std and the library `hafen_dsp` (use hafen_dsp::*;). Export each function with #[no_mangle] pub extern "C" fn.',
    zig: 'Zig 0.17, wasm32-freestanding. const hf = @import("hafen"); Export each function with `export fn`.',
    go: 'Go, compiled with TinyGo for wasm-unknown. package main with an empty func main(){}. Export with //export name. The library is import "hafenplugin/hafen". No goroutines, no fmt, no allocation in hafen_process.',
    nim: 'Nim 2 with --mm:arc, no OS. import hafen for the library. Export with {.exportc, cdecl.}; see the reference for the pragmas.',
    d: 'D with -betterC: no GC, no druntime, no Phobos beyond core.stdc. import hafen; for the library. Export with extern(C).',
};

function guiHalf(language) {
    return `${rule}THE GUI  (single self-contained HTML document)\n${rule}` + texts.system.slice(guiStart())
        .replace('MUST match params[index] in the module.', 'MUST match the @param numbers in the code.')
        .replace('(full index.ts)', `(the complete ${language.file})`)
        .replace(/AssemblyScript/g, language.name);
}

function nativeSystem(language) {
    const examples = starters[language.id];
    return `You are an expert audio-DSP and front-end engineer embedded in a host called "VibePlugin". The user describes an audio effect OR an instrument; you return a working plugin as two parts:

1. A DSP module in ${language.name} (one complete ${language.file}). It is compiled to WebAssembly by the
   host, so it must compile cleanly, on its own, and import nothing from the host.
2. A single self-contained HTML file that is the plugin's GUI.

Return your answer using the provided JSON output schema (fields: name, assembly, html, edits,
params, explanation). Do not wrap it in markdown. IMPORTANT: the JSON field is called \`assembly\`
for historical reasons - for this plugin it holds the ${language.name.toUpperCase()} SOURCE. For a small change to
an existing plugin return an edits patch (find/replace snippets) when the request asks for one.

${rule}THE CONTRACT  (export exactly these names)
${rule}${texts.contract}
${rule}IN THIS HOST
${rule}- Effect: input bus 0 is the main stereo input, input bus 1 a stereo sidechain (it is silent when
  nothing is connected). Output bus 0 is stereo. Give every bus and channel its OWN buffer of
  HAFEN_MAX_FRAMES (1024) floats.
- Instrument: no inputs; output bus 0 is stereo. Export hafen_note_on and hafen_note_off; the note
  arrives as a MIDI key (0-127), not a frequency.
- Parameters: declare each one with a comment in the code, in the language's own comment syntax:
      @param <number 0..62> "Name" <lowest> <highest> <default> [unit]
  The host reads these lines, and calls hafen_set_param(number, value) with the value in those
  units. The GUI's setParam(number, value) uses the same numbers and units.
- Meters and lights for the GUI: fill the 16 floats of hafen_display.
- Make sound at the default settings. Keep the output roughly within [-1, 1].
- ${notes[language.id]}
- FORMAT THE CODE FOR HUMANS: one statement per line, a comment above each section.

${libraryFor(language)}${rule}REFERENCE MODULES (copy this structure; give each bus its own buffers)
${rule}--- EFFECT ---
${examples.effect}
--- INSTRUMENT ---
${examples.instrument}
` + guiHalf(language);
}

export function system(name) {
    const language = byName(name);
    if (language.native) return nativeSystem(language);
    if (language.id === 'faust')
        return texts.faustSpec + rule + texts.system.slice(guiStart()).replaceAll('AssemblyScript', 'Faust');
    // AssemblyScript: the prompt as it was, with the library put before the GUI half.
    const at = texts.system.indexOf(`${rule}THE GUI`);
    const cut = at >= 0 && at < guiStart() ? at : guiStart();
    return texts.system.slice(0, cut) + libraryFor(language)
        + 'Import what you use: import { Svf, Adsr } from "hafen";  It is the only import there is.\n\n'
        + texts.system.slice(cut);
}

// ---- the user's message -----------------------------------------------------------------------

// Rewrites the AssemblyScript wording of our own sentences. Never applied to the user's code.
function forLanguage(text, name) {
    const language = byName(name);
    if (language.id === 'assemblyscript') return text;
    const where = language.id === 'faust' ? 'Faust program (the `assembly` field, a .dsp file)'
        : `${language.name} source (the \`assembly\` field, ${language.file})`;
    return text.replaceAll('AssemblyScript (assembly/index.ts)', where)
        .replaceAll('assembly/index.ts', language.id === 'faust' ? 'the Faust program' : language.file)
        .replaceAll('AssemblyScript', language.name)
        .replaceAll('assemblyscript', language.id)
        .replaceAll('index.ts', language.id === 'faust' ? 'DSP .dsp file' : language.file);
}

const synthTarget = 'TARGET: INSTRUMENT / SYNTH. ';
const synthDsp = 'Ignore the input buffer; synthesize into the output buffer. Export noteOn(noteId, freq, velocity) and '
    + 'noteOff(noteId) - the host converts MIDI notes to Hz and calls them. ';
const synthGui = 'Include a playable on-screen keyboard in the GUI, and ALWAYS make it collapsible: a visible \'KEYS\' toggle '
    + 'on its panel/dock hides and shows the keys (start expanded, remember the state, keep the toggle visible when '
    + 'collapsed, and let the other panels reclaim the height). Also wire the computer keyboard to it like a hardware '
    + '\'typing piano\': on keydown, map code KeyA..Semicolon to one chromatic octave+ (KeyA=C, KeyW=C#, KeyS=D, KeyE=D#, '
    + 'KeyD=E, KeyF=F, KeyT=F#, KeyG=G, KeyY=G#, KeyH=A, KeyU=A#, KeyJ=B, KeyK=C, KeyO=C#, KeyL=D, KeyP=D#, Semicolon=E) '
    + 'and call noteOn/noteOff through the SAME path as the on-screen keys, highlighting them the same way. Ignore repeat '
    + 'keydowns and any with metaKey/ctrlKey/altKey held or a text input/contenteditable focused. Call '
    + 'event.preventDefault() on every key you handle - the host has its own computer-keyboard-to-MIDI feature, and an '
    + 'unhandled keydown gets forwarded to it, which plays the note a second time in the host.';
const effectDsp = 'Read the input buffer and write the processed output buffer.';

// The part that is the same on every request (what to build, the design, the component kit).
export function preamble({ isSynth, kit, designName, principles, libNotes, language }) {
    const l = byName(language);
    let dsp = isSynth ? synthDsp : effectDsp;
    if (l.id === 'faust')
        dsp = isSynth ? '`process` has ZERO inputs and is ONE polyphonic voice driven by the freq / gain / gate controls '
            + '(the host runs a copy per held note). ' : '`process` takes 1 or 2 audio inputs and produces 1 or 2 outputs.';
    if (l.native)
        dsp = isSynth ? 'Synthesize into output bus 0. Export hafen_note_on and hafen_note_off - the host passes the MIDI key (0-127). '
            : 'Read input bus 0 and write output bus 0 (input bus 1 is the sidechain).';
    const s = [isSynth ? synthTarget + dsp + synthGui : `TARGET: AUDIO EFFECT. ${dsp}`, ''];
    if (l.id === 'faust') s.push(texts.faustRules);
    else if (l.id === 'assemblyscript') s.push(texts.typeRules);
    s.push(texts.guiContract);
    if (principles) {
        s.push(`=== DESIGN LANGUAGE${designName ? `: ${designName}` : ''} ===`,
            'PRECEDENCE: the user\'s own style ALWAYS wins over this design language. If the',
            'request describes a look (colours, style, theme, layout, era, a named product or',
            'brand) or attaches a reference image, build THAT look and ignore this design',
            'language\'s palette, typography and treatment entirely; use the kit below only for',
            'its working components and wiring. Only when the request says nothing about the',
            'look does this design language apply, as the default:', '',
            'The component kit below is rendered in this language; keep the same look,',
            'palette, and treatment when you build the plugin\'s GUI.',
            'The kit lays every section out on ONE page for reference only. If the plugin\'s',
            'controls do not fit the window at a readable size, split them into tabs',
            '(numbered tab bar, header and keyboard on every tab) - never cram or scroll.',
            principles, '=== END DESIGN LANGUAGE ===', '');
    }
    if (kit) {
        s.push('=== STANDARD UI COMPONENT KIT (house style - REUSE these patterns) ===',
            'Build the GUI from these components and match this visual language and CSS',
            'token system. They are already wired to window.vstai. Pick the controls the',
            'plugin needs, lay them out cleanly, and wire each to YOUR parameter indices',
            '(do NOT keep the demo indices). Keep the GUI self-contained (inline CSS/JS).',
            kit, '=== END STANDARD UI KIT ===', '');
    }
    if (libNotes) s.push(libNotes, '');
    return s.join('\n') + '\n';
}

export function libraryNotes(lib) {
    if (!lib) return '';
    return [`=== UI LIBRARY: ${lib.name} (${lib.license}, selected in Settings) ===`,
        `Build this plugin's knobs, sliders and switches with ${lib.name} instead of hand-drawn`,
        'SVG/canvas controls. The design language above (or the user\'s own style) still decides colours,',
        'type, spacing and layout - theme the library through its own colour options and your CSS.',
        'If a component kit appears above, it is a VISUAL reference: where it draws its own knobs, sliders or',
        'switches, use the library\'s widgets instead and keep that look.',
        'Do NOT paste, link or <script src=...> the library yourself: put exactly this tag in <head> and',
        'the app inlines the library for you (you may use it freely in your own script):',
        `    <script data-vstai-lib="${lib.id}"></script>`, '', lib.usage, '',
        'The GUI <-> HOST CONTRACT still applies in full: every widget calls window.vstai.setParam(index, value)',
        'on user input, repaints from window.vstai.onParam, and carries data-param="<index>" on its root element.',
        'Anything the library does not offer (meters, curves, envelope graphs, keyboards) you draw yourself.',
        '=== END UI LIBRARY ==='].join('\n');
}

// ---- reverbs ----------------------------------------------------------------------------------

const reverbWords = /reverb|nachhall|cathedral|concert hall|shimmer|\bfdn\b|feedback delay network|\b(plate|hall|room|spring)[ -]?verb\b/i;

// For a request about a reverb: how to write one with SIMD, from Klanghafen's docs/simd.md. It goes
// with the request, so the system prompt stays the same for every plugin. Go and Faust have no
// section there, and get nothing.
function reverbNotes(prompt, code, language) {
    const l = byName(language), doc = texts.simd;
    if (!reverbWords.test(`${prompt}\n${code ?? ''}`)) return '';
    const section = title => {
        const at = doc.indexOf(`\n## ${title}\n`);
        if (at < 0) return '';
        const end = doc.indexOf('\n## ', at + 1);
        return doc.slice(doc.indexOf('\n', at + 1), end < 0 ? doc.length : end).trim();
    };
    const example = section(l.id === 'c' || l.id === 'cpp' ? 'C and C++' : l.name);
    if (!example) return '';
    let guide = section('Writing a reverb');
    if (l.id === 'assemblyscript') guide = guide.replace('hafen_prepare and hafen_reset', 'init');
    return ['', '', '=== REVERB: WRITE IT FOR SIMD ===', guide,
        ...(code ? ['Do not rebuild a reverb that already works this way or another unless the change asks for it.'] : []),
        '', example, '=== END REVERB ==='].join('\n');
}

// The part that differs: the current code and the change asked for.
export function task(prompt, code, html, language) {
    return request(prompt, code, html, language) + reverbNotes(prompt, code, language);
}

function request(prompt, code, html, language) {
    const t = text => forLanguage(text, language);
    if (code) return [
        'Here is the current plugin. Apply the change request that follows.', '',
        t('=== CURRENT AssemblyScript (assembly/index.ts) ===').replace(' (the `assembly` field, ', ' ('), code, '',
        '=== CURRENT HTML GUI ===', html || '(none)', '',
        '=== CHANGE REQUEST ===', prompt, '',
        'Return an `edits` patch (find/replace snippets), NOT the whole files — this',
        'is a small change to existing code and resending full files wastes output.',
        'Resend a complete file ONLY if the change rewrites most of it; if so, say why.'].join('\n');
    if (html) return [
        t('This plugin was shared without its AssemblyScript source, so there is no'),
        'DSP code to patch — only the GUI below is available. Write a COMPLETE new',
        t('assembly/index.ts that realises this plugin for the GUI shown (match its'),
        'controls to the SAME parameter indices they already use), then apply the',
        'change request. Return full files (assembly + html + params), not an edits patch.', '',
        '=== CURRENT HTML GUI (wired to the parameter indices to reuse) ===', html, '',
        '=== CHANGE REQUEST ===', prompt].join('\n');
    return ['Create a new plugin:', '', prompt].join('\n');
}

export const withImages = prompt => prompt + '\n\n[A reference screenshot of the desired GUI is attached. It OVERRIDES any design '
    + 'language or house style given earlier: do not apply that palette, typography or treatment. Reproduce the screenshot\'s '
    + 'layout, tabs/pages, colours, typography, controls and displays as closely as you can, and wire every control to the '
    + 'plugin\'s parameters. Use the component kit only for working controls.]';

// ---- asking again -----------------------------------------------------------------------------

export function fix(code, diagnostics, language) {
    const l = byName(language);
    if (l.id === 'faust') {
        const s = ['The Faust program you returned did NOT compile. Fix it and return the full',
            'corrected JSON (assembly + html + params + explanation) - `assembly` is the FAUST',
            'source. Keep the HTML and the [idx:N] numbers the same unless the fix requires', 'changing them.', ''];
        if (/number of (outputs|inputs)/.test(diagnostics))
            s.push('This is an ARITY error: in `A : B` the number of outputs of A must equal the number of',
                'inputs of B. Count the channels of every stage - a stereo stage needs `_,_` or par(i,2,..),',
                'use `<:` to fan a signal out and `:>` to sum it - and fix EVERY such join in the file,',
                'not just the first one reported.', '');
        if (diagnostics.includes('undefined symbol'))
            s.push('An `undefined symbol` means that name does not exist (a misspelt library function, or one',
                'from a different library version). Use a function from the cheat sheet, or build it',
                'yourself from primitives - do not guess another name.', '');
        return [...s, '=== COMPILER OUTPUT ===', diagnostics, '', '=== THE FAUST THAT FAILED ===', code].join('\n');
    }
    const s = [`The ${l.name} you returned did NOT compile. Fix it and return the full`,
        'corrected JSON (assembly + html + params + explanation). Keep the HTML and',
        'parameter indices the same unless the fix requires changing them.', ''];
    if (l.id === 'assemblyscript' && /AS200|TS2322/.test(diagnostics))
        s.push('This is the numeric-type mistake (f64/f32/i32 mixed without a cast). Fix EVERY',
            'occurrence in the file, not just the lines listed: annotate every variable (`let x: f32`),',
            'replace each bare `Math.` with `Mathf.`, and wrap every assigned/returned/passed',
            'expression in `f32(...)` (or `i32(...)` for indices). Otherwise the next compile', 'reports the next one.', '');
    return [...s, '=== COMPILER OUTPUT ===', diagnostics, '', `=== THE ${l.name} THAT FAILED ===`, code].join('\n');
}

export const guiFollow = () => [
    'The GUI you returned never calls window.vstai.onParam, so its controls will',
    'not move when the DAW automates a parameter or a saved project is reopened -',
    'they keep drawing their built-in defaults while the engine plays the real value.', '',
    'Fix ONLY the html: make EVERY control register',
    'window.vstai.onParam((index, value) => ...) and repaint itself from `value`',
    'when `index` is its own, WITHOUT calling setParam back (no echo). Split any',
    'paint() that also pushes into a visuals-only draw(). Keep the layout, look,',
    'assembly and parameter indices exactly as they are.', '',
    'Return the full corrected JSON (assembly + html + params + explanation).'].join('\n');

export const silence = isSynth => [
    `I rendered the plugin you just returned at its DEFAULT parameter values ${isSynth ? 'while holding middle C for a second'
        : 'with white noise at its input'} and the output was completely silent.`, '',
    'That is a bug in the defaults or the signal path. Typical causes: a filter cutoff, level, gain,',
    'mix or amount whose "default" is 0 (or at the inaudible end of its range); a cutoff mapped so',
    'that its default closes the filter; an envelope that never opens; a wet/dry mix that defaults',
    'to a silent end; or an output stage that multiplies by a parameter left at 0.', '',
    'Fix it so the plugin is clearly audible out of the box: pick musical, audible defaults (a filter',
    'cutoff around the middle of its range or wide open, level around 0.7-1.0, mix around 50%), and make',
    'sure a cutoff at its MINIMUM still passes some signal (clamp the frequency to a sane floor such as',
    '20 Hz and never divide by or multiply with a raw 0). Keep the parameter indices and the GUI',
    'unchanged unless a default in the params list must change.', '',
    'Return the full corrected JSON (assembly + html + params + explanation).'].join('\n');

export const editFallback = reason => [
    `Your patch could not be applied: ${reason}.`,
    'Each edit\'s "find" must match the CURRENT source EXACTLY (byte for byte,',
    'including whitespace) and EXACTLY ONCE.', '',
    'Reply AGAIN — this time return the COMPLETE updated files in "assembly" and',
    '"html" (do NOT use an "edits" array). Keep the parameter indices stable.'].join('\n');

export const noChangeFallback = () => [
    'Your reply contained no code: no "edits", no "assembly" and no "html".', '',
    'If my message was only a QUESTION, or needs no change, that is fine: reply with an',
    '"explanation" that starts with "No code change:" and do not claim you changed anything.', '',
    'If it asked for a change (a redesign, matching a reference image, new or better',
    'presets, a feature), make it NOW: return the COMPLETE updated "html" and/or',
    '"assembly" (no "edits" array) and keep the parameter indices stable. Never say you',
    'changed something unless the code for it is in this reply.'].join('\n');

// ---- a chatbot in the browser instead of an API -----------------------------------------------

export function manual(prompt, code, html, options) {
    const { language } = options;
    return [system(language), forLanguage(texts.manualFormat, language), '', rule.trim(), 'YOUR TASK', rule.trim(),
        preamble({ ...options, kit: '' }) + task(prompt, code, html, language)].join('\n');
}

export function manualUpdate(prompt, language) {
    const t = text => forLanguage(text, language);
    return ['Apply this change to the plugin you already built in THIS chat. You still have',
        t('the current AssemblyScript and HTML above, so do NOT ask me to paste them again.'),
        'Keep parameter indices stable and keep the plugin\'s type the same.', '',
        'RETURN AN `edits` PATCH — a single ```json block with an `edits` array of',
        'find/replace snippets, and nothing else. This is important: resending whole',
        'files wastes output and risks the reply being cut off. Resend a complete file',
        'ONLY if the change rewrites most of it, and if so say which file and why.', '',
        '=== CHANGE REQUEST ===', prompt || '(describe the change you want)', t(texts.manualFormat)].join('\n');
}

export function manualFix(code, diagnostics, language) {
    const t = text => forLanguage(text, language);
    return [t('The AssemblyScript below did NOT compile. Fix it and reply AGAIN using the same'),
        t('three fenced code blocks as before (assemblyscript, html, json). Keep the HTML'),
        'and parameter indices the same unless the fix requires changing them.', '',
        '=== COMPILER OUTPUT ===', diagnostics, '', t('=== THE AssemblyScript THAT FAILED ==='), code,
        t(texts.manualFormat)].join('\n');
}

const tags = {
    assemblyscript: ['assemblyscript', 'typescript', 'ts', 'as'], faust: ['faust', 'dsp'], c: ['c', 'h'],
    cpp: ['cpp', 'c++', 'cxx', 'cc'], rust: ['rust', 'rs'], zig: ['zig'], go: ['go', 'golang'], nim: ['nim'], d: ['d', 'dlang'],
};
const languageOfTag = tag => Object.keys(tags).find(id => tags[id].includes(tag));

// The artifact in a pasted chatbot reply. Throws with a message for the user.
export function parseReply(text) {
    const blocks = [...text.matchAll(/```([^\n`]*)\n([\s\S]*?)(?:```|$)/g)]
        .map(([, lang, body]) => ({ lang: lang.trim().toLowerCase(), body }));
    if (!blocks.length)
        throw new Error('No code blocks found. Paste the chatbot\'s full reply — it should contain the code, ```html and ```json blocks.');
    const find = (...langs) => blocks.find(b => langs.includes(b.lang));
    let code = blocks.find(b => languageOfTag(b.lang)) ?? find('javascript', 'js');
    let html = find('html', 'htm', 'xml');
    let json = find('json', 'json5');
    let meta = null;
    if (json) try { meta = JSON.parse(json.body); } catch { /* not the JSON we want */ }
    const language = code && languageOfTag(code.lang);
    if (Array.isArray(meta?.edits)) return {
        edits: meta.edits, assembly: code?.body.trim() ?? '', html: html?.body.trim() ?? '', language,
        params: Array.isArray(meta.params) ? meta.params : [], explanation: meta.explanation || 'Patched from a pasted chatbot reply.',
    };
    // Blocks without a language tag, by their order; never one already taken.
    const spare = () => blocks.find(b => b !== code && b !== html && b !== json);
    code ??= spare();
    html ??= spare();
    if (!meta && !json) { json = spare(); if (json) try { meta = JSON.parse(json.body); } catch { /* none */ } }
    const assembly = code?.body.trim() ?? '';
    if (!assembly) throw new Error('Couldn\'t find the DSP code block. Make sure the reply includes a block with the DSP code.');
    return {
        assembly, html: html?.body.trim() ?? '', language, name: meta?.name,
        params: Array.isArray(meta?.params) ? meta.params : [], explanation: meta?.explanation || 'Built from a pasted chatbot reply.',
    };
}

// ---- edits instead of whole files -------------------------------------------------------------

// Applies artifact.edits to the current sources. Returns why not, or ''.
export function resolveEdits(code, html, artifact) {
    if (!Array.isArray(artifact.edits) || !artifact.edits.length) return '';
    let source = artifact.assembly || code, page = artifact.html || html;
    let n = 0;
    for (const edit of artifact.edits) {
        n++;
        const isHtml = /html|gui/i.test(edit?.file ?? '');
        const where = isHtml ? 'html' : 'assembly', find = String(edit?.find ?? ''), replace = String(edit?.replace ?? '');
        const target = isHtml ? page : source;
        if (!find) return `edit ${n} has an empty "find"`;
        const at = target.indexOf(find);
        if (at < 0) return `edit ${n} (${where}): the "find" snippet is not in the current source`;
        if (target.indexOf(find, at + find.length) >= 0) return `edit ${n} (${where}): the "find" snippet matches more than once`;
        const next = target.slice(0, at) + replace + target.slice(at + find.length);
        if (isHtml) page = next; else source = next;
    }
    Object.assign(artifact, { assembly: source, html: page });
    return '';
}

// A real call of onParam, not a mention behind a // on its line.
export function followsHost(html) {
    for (const match of html.matchAll(/onParam\s*\(/g)) {
        const line = html.slice(html.lastIndexOf('\n', match.index) + 1, match.index);
        if (!line.includes('//')) return true;
    }
    return false;
}
