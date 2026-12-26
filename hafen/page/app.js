// What ui/shell.js asks for, as WebEditor.cpp answered it.
import * as accounts from './account.js';
import * as sounds from './sounds.js';
import * as build from './build.js';
import * as designs from './designs.js';
import * as vstai from './document.js';
import * as knobs from './knobs.js';
import { languages } from './languages.js';
import { development, normalLanguages } from './edition.js';
import * as llm from './llm.js';
import * as plugin from './plugin.js';
import * as preview from './preview.js';
import * as prompts from './prompts.js';
import * as settings from './settings.js';
import * as webclap from './webclap.js';

const hafen = window.hafen;
const gallery = 'https://k1ln.github.io/VibePlugin/gallery/data/';
// Turns a submission into a pull request on the gallery; the Keys dialog can name another.
const publishServer = 'https://nsvibepluginnuskhm4r-fct-cranky-khayyam.functions.fnc.fr-par.scw.cloud';
let emit = () => {};
const log = [];

const note = line => { log.push(`${new Date().toLocaleTimeString()}  ${line}`); log.splice(0, log.length - 300); };
const result = (ok, message) => ({ ok, message });
let lastBuiltLanguage = '';

const catalogue = [
    ['anthropic', 'claude-fable-5-1', 'Fable 5.1 (most capable, 2× price)', 'Anthropic (your key)'],
    ['anthropic', 'claude-opus-5-6', 'Opus 5.6 (best value)', 'Anthropic (your key)'],
    ['anthropic', 'claude-sonnet-5-6', 'Sonnet 5.6 (cheaper)', 'Anthropic (your key)'],
    ['anthropic', 'claude-haiku-5-5', 'Haiku 5.5 (cheapest)', 'Anthropic (your key)'],
    ['cloud', 'claude-haiku-5-5', 'Cloud · Haiku 5.5', 'VibePlugin Cloud (credits)'],
    ['cloud', 'claude-sonnet-5-6', 'Cloud · Sonnet 5.6', 'VibePlugin Cloud (credits)'],
    ['cloud', 'claude-opus-5-6', 'Cloud · Opus 5.6 (best)', 'VibePlugin Cloud (credits)'],
].map(([provider, id, label, group]) => ({ provider, id, label, group }));

// The language of the open plugin, else the one the next new plugin gets.
const effectiveLanguage = () => {
    const d = plugin.doc;
    return d.assembly || d.wasmBase64 ? vstai.language(d.language) : build.nextLanguage();
};

// Working code to start from, for the languages of the compiler pack (page.py puts it there).
let starters = {}, packed = [];
async function loadLanguages() {
    starters = await (await fetch('vibe/starters.json')).json();
    packed = await hafen.compilers();
}
const starter = language => starters[language]?.[plugin.instrument ? 'instrument' : 'effect'] ?? '';

async function state() {
    const d = plugin.doc, language = effectiveLanguage(), design = designs.selected();
    return {
        provider: d.provider || 'anthropic', model: d.model, effort: d.effort, thinking: !!d.thinking, models: catalogue,
        isInstrument: plugin.instrument, hasPlugin: vstai.hasPlugin(d),
        guiFollowsHost: !d.html || !d.params.length || prompts.followsHost(d.html),
        name: d.name, assembly: d.assembly || (vstai.hasPlugin(d) ? '' : starter(language)), language,
        languageName: vstai.languageName(language),
        html: d.html || await preview.display(), signedIn: !!settings.get('cloudToken'),
        generationSource: settings.get('generationSource', 'anthropic'),
        applyDesignStyle: settings.get('applyDesignStyle', true), building: build.state.building, stage: build.state.stage,
        designId: design, designTheme: designs.info(design).theme,
        presets: d.presets.map(p => ({ name: p.name })),
    };
}

// An exported plugin shows its GUI alone: no editor, no account.
const showLocked = () => document.body.classList.toggle('locked', !!plugin.doc.locked);

const changed = async () => { showLocked(); emit('documentChanged', await state()); };

// Puts another document into the plugin and shows it.
// `another`: not the plugin that was open, so without the sound that was loaded into that one.
async function open(next, another = false) {
    if (!await plugin.install(next)) return false;
    if (another) {
        preview.forget();
        await hafen.loadSample([]);
    }
    preview.showExample('');
    await changed();
    return true;
}

async function openText(text) {
    let next;
    try { next = vstai.read(text, plugin.instrument); } catch (e) { return result(false, `Load failed: ${e.message}`); }
    if (!vstai.hasPlugin(next)) return result(false, 'Load failed: not a .vstai plugin (no DSP or GUI).');
    if (!!next.isInstrument !== plugin.instrument)
        return result(false, `Load failed: this is ${next.isInstrument ? 'an instrument' : 'an effect'}; open it in VibePlugin ${next.isInstrument ? 'Synth' : 'FX'}.`);
    // A file does not choose the model: that stays as set here.
    for (const key of ['provider', 'model', 'effort', 'thinking']) next[key] = plugin.doc[key];
    if (!next.revisions.length) vstai.pushRevision(next, 'Loaded');
    if (!await open(next, true)) return result(false, 'Load failed: its code cannot run.');
    return result(true, `Loaded ${next.name}`);
}

async function pickFile(accept) {
    return new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = accept;
        input.onchange = async () => resolve(input.files[0] ? { name: input.files[0].name, text: await input.files[0].text() } : null);
        input.oncancel = () => resolve(null);
        input.click();
    });
}

async function saveFile(name, text) {
    const { ok, path, cancelled } = await hafen.saveFile(name.replace(/[/\\:*?"<>|]/g, '_'), text, { ask: true });
    return result(ok, ok ? `Saved ${path}` : cancelled ? 'Cancelled.' : 'Save failed.');
}

const setDoc = async (key, value) => { plugin.doc[key] = value; await plugin.save(); };

export const functions = {
    getState: state,
    ready: state,
    getPreviewHtml: () => preview.page(),

    async setModel(provider, model) { plugin.doc.provider = provider; await setDoc('model', model); return state(); },
    async setGenerationSource(source) {
        await settings.set('generationSource', source);
        const first = catalogue.find(m => m.provider === source);
        if (first) await functions.setModel(source, first.id);
        return state();
    },
    setEffort: effort => setDoc('effort', effort),
    setThinking: thinking => setDoc('thinking', !!thinking),
    async setApplyDesignStyle(on) { await settings.set('applyDesignStyle', !!on); return state(); },

    async applyPreset(index) {
        const preset = plugin.doc.presets[Number(index)];
        for (const [i, value] of Object.entries(preset?.values ?? {})) preview.setValue(Number(i), Number(value));
    },

    async newDoc() {
        const next = vstai.blank(plugin.instrument);
        for (const key of ['provider', 'model', 'effort', 'thinking']) next[key] = plugin.doc[key];
        await open(next, true);
        return state();
    },

    async compile(source, html) {
        const language = effectiveLanguage();
        if (!source.trim()) return result(false, `The DSP (${vstai.languageName(language)}) tab is empty.`);
        emit('stage', 'Compiling...');
        let made;
        try { made = await plugin.compile(source, language); } catch (e) {
            note(`compile failed: ${e.message.slice(0, 300)}`);
            return result(false, e.message);
        }
        const { wasm, params } = made;
        const next = structuredClone(plugin.current());
        const before = new Map(next.params.map(p => [p.index, p]));
        // Knobs the code declares keep where they were turned to, as far as the new range goes.
        if (params)
            next.params = params.map(p => {
                const was = before.get(p.index);
                return was?.name === p.name ? { ...p, value: Math.min(p.max, Math.max(p.min, was.value)) } : p;
            });
        // Code by hand in another language has no GUI of its own: sliders, made again while nobody changed them.
        const plain = language !== 'assemblyscript' && (!plugin.doc.html || (knobs.isPlain(html) && html === plugin.doc.html));
        const name = next.name === 'Untitled' ? `${vstai.languageName(language)} ${plugin.instrument ? 'Synth' : 'Effect'}` : next.name;
        Object.assign(next, { name, language, assembly: source, html: plain ? knobs.page(name, next.params) : html,
            wasmBase64: vstai.toBase64(wasm), isInstrument: plugin.instrument });
        vstai.pushRevision(next, 'Manual edit & compile');
        if (!await open(next)) return result(false, 'It compiles, but the plugin cannot run it (init or a missing export).');
        note(`compiled ${wasm.length} bytes`);
        return result(true, 'Compiled successfully.');
    },

    async save() {
        const d = plugin.current();
        return saveFile(`${d.name}.vstai`, JSON.stringify(d));
    },
    async load() {
        const file = await pickFile('.vstai');
        return file ? openText(file.text) : result(false, 'Cancelled.');
    },

    async galleryIndex() {
        try {
            const answer = await fetch(gallery + 'index.json');
            if (!answer.ok) return result(false, `Could not reach the gallery (HTTP ${answer.status}).`);
            return { ok: true, items: await answer.json() };
        } catch { return result(false, 'Could not reach the gallery.'); }
    },
    async galleryLoad(slug) {
        try {
            const answer = await fetch(`${gallery}${encodeURIComponent(slug)}.vstai`);
            if (!answer.ok) return result(false, `Download failed (HTTP ${answer.status}).`);
            return openText(await answer.text());
        } catch { return result(false, 'Download failed.'); }
    },

    async getHistory() {
        const d = plugin.doc;
        return [...d.revisions].reverse().map(r => ({
            id: r.id, prompt: r.prompt || '(no label)', model: r.model, active: r.id === d.activeRevision, timestamp: r.timestamp,
        }));
    },
    async restoreRevision(id) {
        const next = structuredClone(plugin.current());
        if (vstai.restoreRevision(next, Number(id))) await open(next);
        return state();
    },

    getStandardUi: () => designs.standardUi(),
    async saveStandardUi(html) {
        await settings.set('standardUi', html);
        if (!vstai.hasPlugin(plugin.doc)) await changed();
        return result(true, 'Standard UI saved — it\'s now the house style for new generations.');
    },
    async resetStandardUi() {
        await settings.set('standardUi', '');
        return designs.standardUi();
    },

    async getSettings() {
        await settings.load();
        return {
            anthropicKey: settings.get('anthropicApiKey'), publishUrl: settings.get('publishUrl'),
            notaryProfile: settings.get('notaryProfile'), designId: designs.selected(),
            generationSource: settings.get('generationSource', 'anthropic'),
        };
    },
    async saveSettings(json) {
        const given = JSON.parse(json);
        await settings.set('anthropicApiKey', given.anthropicKey);
        await settings.set('publishUrl', given.publishUrl);
        await settings.set('notaryProfile', given.notaryProfile);
        return result(true, 'Settings saved.');
    },

    async getDesigns() {
        const applied = settings.get('applyDesignStyle', true), sel = designs.selected();
        return [
            { id: '__ai', name: 'AI\'s choice', blurb: 'No template. The model designs the GUI from scratch to suit the plugin.', builtin: true, selected: !applied },
            ...designs.all().map(m => ({ ...m, selected: applied && m.id === sel })),
        ];
    },
    async setDesign(id) {
        if (id === '__ai') {
            await settings.set('applyDesignStyle', false);
            return result(true, 'Design: the AI designs the GUI freely (no template sent).');
        }
        await designs.select(id);
        await settings.set('applyDesignStyle', true);
        preview.showExample('');
        if (!vstai.hasPlugin(plugin.doc)) await changed();
        return result(true, `Design: ${designs.info(id).name}`);
    },
    async removeDesign(id) {
        await designs.remove(id);
        if (!vstai.hasPlugin(plugin.doc)) await changed();
        return result(true, 'Removed.');
    },
    exportDesign: id => saveFile(`${id || designs.selected()}.vibedesign.html`, designs.kit(id || designs.selected())),
    async importDesign() {
        const file = await pickFile('.html');
        if (!file?.text) return result(false, 'Cancelled.');
        const meta = designs.meta(file.text, file.name.replace(/\.html?$/i, ''));
        const id = !meta.id || designs.isBuiltin(meta.id) ? `custom-${crypto.randomUUID().slice(0, 8)}` : meta.id;
        await designs.add(id, file.text);
        await designs.select(id);
        if (!vstai.hasPlugin(plugin.doc)) await changed();
        return result(true, `Imported "${meta.name}".`);
    },

    async getDspLanguage() {
        const selected = build.nextLanguage(), d = plugin.doc;
        return {
            rows: languages.filter(l => development || normalLanguages.includes(l.id)).map(l => ({
                id: l.id, name: l.name, selected: l.id === selected,
                blurb: !l.native ? l.blurb : packed.includes(l.id) ? 'Compiled by the compiler pack, with the sound library.'
                    : 'Needs the compiler pack, which is not installed.',
            })),
            currentPluginLanguage: d.assembly || d.wasmBase64 ? vstai.languageName(d.language) : null,
        };
    },
    async setDspLanguage(id) {
        if (!development && !normalLanguages.includes(vstai.language(id)))
            return result(false, `${vstai.languageName(id)} is in VibePlugin Dev.`);
        await settings.set('dspLanguage', vstai.language(id));
        await changed();
        return result(true, `DSP language: ${vstai.languageName(id)} - the next build uses it.`);
    },

    async getUiLibs() {
        const selected = settings.get('uiLibId');
        return [
            { id: '', name: 'Built-in controls', license: '', blurb: 'No library. The model draws its own SVG / canvas knobs and sliders in the chosen design.', selected: !selected, hasExample: false },
            ...designs.libs().map(l => ({ id: l.id, name: l.name, license: l.license, blurb: l.blurb, selected: l.id === selected, hasExample: true })),
        ];
    },
    async setUiLib(id) {
        await settings.set('uiLibId', id);
        const lib = designs.libs().find(l => l.id === id);
        return result(true, lib ? `UI library: ${lib.name} - new builds use it.` : 'UI library: none - the model draws its own controls.');
    },
    async showUiLibExample(id) {
        const lib = designs.libs().find(l => l.id === id);
        if (!lib) return result(false, 'Unknown UI library.');
        if (vstai.hasPlugin(plugin.doc)) return result(false, 'A plugin is loaded, so the GUI tab shows it. Start a new plugin to preview an example.');
        preview.showExample(await (await fetch(`libs/examples/${lib.example}`)).text());
        await changed();
        return result(true, `Showing the ${lib.name} example in the GUI tab.`);
    },

    async getDiagnostics() {
        const d = plugin.doc;
        return {
            log: log.join('\n'), build: 'hafen', devMode: false, os: navigator.platform, kind: plugin.instrument ? 'instrument' : 'effect',
            provider: d.provider, model: d.model, effort: d.effort, thinking: d.thinking, asmChars: d.assembly.length,
            htmlChars: d.html.length, wasmBytes: d.wasmBase64 ? vstai.toBytes(d.wasmBase64).length : 0, uiFound: true, compilerFound: true,
        };
    },
    async clearDiagnostics() { log.length = 0; },
    getSignedIn: async () => { await settings.load(); return !plugin.doc.locked && !!settings.get('cloudToken'); },
    async getAccount() {
        if (plugin.doc.locked) return { signedIn: false }; // a product asks no server
        const a = await accounts.account();
        if (a.signedIn && !a.ok) note(`balance: ${a.why}`); // for Diagnostics
        return a;
    },

    async generate(prompt, imagesJson) {
        if (!String(prompt).trim()) return result(false, 'Type a prompt first.');
        let images = [];
        try { images = JSON.parse(imagesJson || '[]').filter(Boolean); } catch { /* none */ }
        return build.generate(String(prompt).trim(), images);
    },
    async planPrompt(prompt, force) {
        await settings.load();
        try {
            return await llm.plan({ provider: build.provider(), prompt: String(prompt).trim(), isSynth: plugin.instrument,
                language: build.languageNow(), force: force === '1' });
        } catch (e) {
            return { ok: false, message: e.message };
        }
    },
    async fixWithAI(source, html, diagnostics) {
        if (!source.trim()) return result(false, 'Write or generate some DSP first.');
        // What was typed into the code tabs is what gets fixed.
        Object.assign(plugin.doc, { language: build.languageNow(), assembly: source, html });
        const name = vstai.languageName(plugin.doc.language);
        return build.generate(diagnostics
            ? `The current DSP does not compile. Fix the ${name} so it compiles cleanly; keep the behaviour, the HTML `
                + `GUI and the parameter indices stable unless the fix requires changing them.\n\n=== COMPILER OUTPUT ===\n${diagnostics}`
            : 'Review the current DSP and GUI for bugs and fix any issues you find, keeping the plugin\'s behaviour and '
                + 'parameter layout stable.');
    },
    async buildManualPrompt(prompt) {
        const d = plugin.doc;
        return prompts.manual(prompt, d.assembly, designs.collapse(d.html),
            { isSynth: plugin.instrument, language: build.languageNow(), ...await build.style() });
    },
    buildManualUpdatePrompt: prompt => prompts.manualUpdate(prompt, build.languageNow()),
    manualFixPrompt: (code, diagnostics) => prompts.manualFix(code, diagnostics, lastBuiltLanguage || build.languageNow()),
    async applyManualReply(reply, prompt) {
        let artifact;
        try { artifact = prompts.parseReply(reply); } catch (e) { return result(false, e.message); }
        lastBuiltLanguage = artifact.language || build.languageNow();
        return build.paste(prompt, artifact);
    },
    async applyManualParts(code, html, json, prompt) {
        if (!code.trim()) return result(false, 'Paste the DSP code first.');
        let meta = null;
        try { meta = json.trim() ? JSON.parse(json) : null; } catch { /* no knobs from it */ }
        const params = Array.isArray(meta) ? meta : meta?.params;
        lastBuiltLanguage = build.languageNow();
        return build.paste(prompt, { assembly: code.trim(), html: html.trim(), params: Array.isArray(params) ? params : [],
            explanation: meta?.explanation || 'Built from pasted parts.', name: meta?.name });
    },
    openAccount: () => accounts.openAccount(async () => {
        emit('accountChanged', {});
        await changed();
    }),
    async openKeys() {
        const answer = await accounts.openKeys();
        if (answer.ok) await changed();
        return answer;
    },

    async publish() {
        await settings.load();
        const base = (String(settings.get('publishUrl', '')).trim() || publishServer).replace(/\/+$/, '');
        if (!plugin.doc.wasmBase64) return result(false, 'Generate or compile a plugin first.');
        // The gallery's player runs only these.
        const language = vstai.language(plugin.doc.language);
        if (language !== 'assemblyscript' && language !== 'faust')
            return result(false, `The web gallery plays AssemblyScript and Faust plugins. This one is ${vstai.languageName(language)}.`);
        const name = await accounts.askPublish(plugin.doc.name === 'Untitled' ? '' : plugin.doc.name);
        if (!name) return result(false, 'Cancelled.');
        plugin.doc.name = name;
        await plugin.save();
        await changed();
        const d = plugin.current();
        // Without the history: it is large, and holds earlier drafts and their prompts.
        const payload = JSON.stringify({ ...d, html: await designs.expand(d.html || await preview.display()),
            revisions: [], activeRevision: 0, storage: undefined }); // nor what its GUI remembers
        if (new TextEncoder().encode(payload).length > 5500000) return result(false, 'Too large to publish (over 5.5 MB).');
        let answer;
        try {
            answer = await fetch(`${base}/api/publish`, { method: 'POST', headers: { 'content-type': 'application/json' },
                body: payload, signal: AbortSignal.timeout(90000) });
        } catch {
            return result(false, `Publish failed: no response from ${base} (offline, or timed out).`);
        }
        const json = await answer.json().catch(() => ({}));
        if (!answer.ok) return result(false, `Publish failed (HTTP ${answer.status})${json.error ? `: ${json.error}` : ''}`);
        const link = /^https:\/\//.test(json.url ?? '') ? json.url : '';
        if (link) window.hafen.openURL(link);
        note(`published ${name} ${link}`);
        return result(true, `Submitted “${name}”. It will be tested and reviewed before it is published.`
            + (link ? ' Its progress is in your browser.' : ''));
    },
    async exportPlugin() {
        if (!plugin.doc.wasmBase64) return result(false, 'Generate a plugin first, then export it.');
        await settings.load();
        const asked = await accounts.askExport(plugin.doc.name === 'Untitled' ? 'My Plugin' : plugin.doc.name,
            settings.get('exportVendor', ''));
        if (!asked) return result(false, 'Cancelled.');
        await settings.set('exportVendor', asked.vendor);
        // The product starts with this: the GUI, the sounds and no way back to how it was made.
        const product = {
            ...plugin.current(), name: asked.name, locked: true, assembly: '', explanation: '', promptHistory: [],
            revisions: [], activeRevision: 0, nextRevisionId: 1, presets: await sounds.all(),
        };
        const notary = String(settings.get('notaryProfile', '')).trim();
        if (notary) emit('stage', 'Exporting, then Apple checks the copies. This takes some minutes…');
        const { ok, message } = await hafen.exportProduct({ ...asked, document: JSON.stringify(product), ask: true, notary });
        note(message);
        return result(ok, message);
    },
    async exportWebClap() {
        const d = plugin.current();
        if (!d.wasmBase64 || !d.assembly.trim()) return result(false, 'Generate or load a plugin first, then export it.');
        const language = vstai.language(d.language);
        if (language !== 'assemblyscript')
            return result(false, `WebCLAP export works for AssemblyScript plugins. This one is in ${vstai.languageName(language)}: `
                + 'export it as a plugin, or build it in AssemblyScript.');
        const html = d.html || await preview.display();
        let made;
        try {
            made = await webclap.bundle(d, await designs.expand(html));
        } catch (e) {
            note(`WebCLAP failed: ${e.message.slice(0, 300)}`);
            return result(false, `WebCLAP export failed:\n${e.message.trim().slice(0, 1500)}`);
        }
        const { ok, path, cancelled } = await hafen.saveFile(made.name, made.bytes, { ask: true });
        if (cancelled) return result(false, 'Cancelled.');
        if (!ok) return result(false, 'The file could not be written.');
        let message = `Exported “${d.name}” as a WebCLAP bundle (${Math.ceil(made.bytes.length / 1024)} KB): ${path}\n`
            + 'In openDAW: add a WebCLAP device, then Load Plugin → Import WebCLAP… and pick this file.';
        if (d.assembly.includes('getSamplePtr'))
            message += '\n\nThis plugin loads samples, which the WebCLAP version cannot do yet.';
        if (d.html && d.params.length && !prompts.followsHost(d.html))
            message += '\n\nIts GUI never calls window.vstai.onParam, so its knobs will not follow the host\'s automation.';
        note(message);
        return result(true, message);
    },
};

export async function start(send) {
    emit = send;
    await settings.load();
    await designs.load();
    await preview.load();
    await loadLanguages();
    await prompts.load(starters);
    Object.assign(build.hooks, {
        progress: () => emit('buildState', { building: build.state.building, stage: build.state.stage }),
        thinking: () => emit('thinking', build.state.thinking),
        changed, note,
    });
    await plugin.start({
        changed,
        values: values => emit('paramUpdate', { values }),
        display: values => emit('display', { values }),
    });
    showLocked();
    note(`opened ${plugin.doc.name} (${plugin.instrument ? 'instrument' : 'effect'})`);
}
