// Building a plugin from a prompt or a pasted reply: ask, apply, compile, ask again when the code
// does not compile, the GUI ignores the host or the sound is silent. PluginProcessor.cpp's
// requestBuild and requestBuildFromArtifact.
import * as designs from './designs.js';
import * as vstai from './document.js';
import { declared } from './languages.js';
import * as llm from './llm.js';
import * as plugin from './plugin.js';
import { silentAtDefaults } from './probe.js';
import * as prompts from './prompts.js';
import * as settings from './settings.js';
import { development, normalLanguages } from './edition.js';

const hafen = window.hafen;
const maxFix = 3;

export const state = { building: false, stage: '', thinking: '' };

// What the window wants to hear about: set by app.js.
export const hooks = { progress() {}, thinking() {}, changed: async () => {}, note() {} };

const stage = text => { state.stage = text; hooks.progress(); };
const think = text => {
    state.thinking = (state.thinking + text).slice(-100000);
    hooks.thinking();
};

// Runs one build at a time, and keeps the window's code running while the window is closed.
async function alone(work) {
    if (state.building) return { ok: false, message: 'Already building.' };
    state.building = true;
    state.thinking = '';
    think('');
    hooks.progress();
    hafen.keepAlive(true);
    try {
        return await work();
    } catch (e) {
        hooks.note(`build failed: ${e.message.slice(0, 300)}`);
        return { ok: false, message: e.message };
    } finally {
        state.building = false;
        state.stage = '';
        hooks.progress();
        hafen.keepAlive(false);
    }
}

export const provider = () => (plugin.doc.provider === 'cloud' ? 'cloud' : 'anthropic');

// A plugin keeps the language it was made in; Settings only decides for a new one.
// The language the next new plugin gets. The setting is shared by both editions, so it may name one
// that only VibePlugin Dev has.
export const nextLanguage = () => {
    const chosen = vstai.language(settings.get('dspLanguage'));
    return development || normalLanguages.includes(chosen) ? chosen : normalLanguages[0];
};
export const languageNow = () => plugin.doc.assembly ? vstai.language(plugin.doc.language) : nextLanguage();

export async function style() {
    const lib = designs.libs().find(l => l.id === settings.get('uiLibId'));
    const libNotes = prompts.libraryNotes(lib);
    if (!settings.get('applyDesignStyle', true)) return { kit: '', designName: '', principles: '', libNotes };
    const { name, principles } = designs.info(designs.selected());
    return { kit: designs.standardUi(), designName: name, principles, libNotes };
}

async function checkCompiler(language) {
    const native = !['assemblyscript', 'faust'].includes(language);
    if (native && !(await hafen.compilers()).includes(language))
        throw new Error(`${vstai.languageName(language)} needs the compiler pack of VibePlugin, which is not installed. `
            + 'Install it, or choose AssemblyScript or Faust under Settings > DSP language.');
}

// { wasm, params } or { diagnostics }.
async function compiled(code, language) {
    try {
        return await plugin.compile(code, language);
    } catch (e) {
        return { diagnostics: e.message };
    }
}

// Puts a finished artifact into the document, records it, and installs it in the plugin.
async function apply(artifact, wasm, language, prompt, model) {
    const next = structuredClone(plugin.current());
    if (artifact.assembly) next.assembly = artifact.assembly;
    next.language = language;
    next.wasmBase64 = wasm ? vstai.toBase64(wasm) : '';
    if (String(artifact.name ?? '').trim()) next.name = String(artifact.name).trim();
    if (artifact.html) next.html = await designs.expand(artifact.html);
    if (artifact.explanation) next.explanation = artifact.explanation;
    if (Array.isArray(artifact.params) && artifact.params.length)
        next.params = artifact.params.map(p => vstai.param({ ...p, value: undefined }));
    next.isInstrument = plugin.instrument;
    if (model) next.model = model;
    if (prompt.trim()) next.promptHistory = [...next.promptHistory, prompt.trim()];
    vstai.pushRevision(next, prompt.trim());
    if (!await plugin.install(next))
        throw new Error('It compiles, but the plugin cannot run it (init or a missing export).');
    await hooks.changed();
}

export const generate = (prompt, images = []) => alone(async () => {
    await settings.load();
    const from = provider(), { model, effort, thinking } = plugin.doc, language = languageNow();
    const current = plugin.doc.assembly, html = plugin.doc.html, hadParams = plugin.doc.params.length > 0;
    if (from === 'cloud' && !settings.get('cloudToken'))
        throw new Error('Sign in to VibePlugin Cloud first — open the Account… dialog.');
    if (from === 'anthropic' && !settings.get('anthropicApiKey'))
        throw new Error('Anthropic API key is not set. Open Settings and paste your key.');
    await checkCompiler(language);

    const preamble = prompts.preamble({ isSynth: plugin.instrument, language, ...await style() });
    const messages = [{
        role: 'user',
        content: prompts.task(images.length ? prompts.withImages(prompt) : prompt, current,
            designs.collapse(html), language),
        images,
    }];
    let structured = !current;
    const ask = () => llm.ask({
        provider: from, model, effort, thinking, isSynth: plugin.instrument, language,
        structured, preamble, messages, onThinking: think,
    });
    const askAgain = async (artifact, message) => {
        messages.push({ role: 'assistant', content: JSON.stringify(artifact) }, { role: 'user', content: message });
        return ask();
    };

    stage('Generating with AI...');
    let artifact = await ask();
    // The cloud stopped before it was done (credits, a step limit) and sent what it had: that is
    // kept as it is, without further requests that would cost more.
    const partial = !!artifact.partial;
    if (partial) think(`\n[build] the AI stopped early - keeping the work it finished: ${artifact.partial_reason ?? ''}\n`);

    let code = current, page = designs.collapse(html);
    const hasChange = a => a.edits?.length || a.assembly || a.html;
    // A reply may be a patch: applied to the latest full sources.
    const settle = async () => {
        let why = prompts.resolveEdits(code, page, artifact);
        if (why) {
            stage('Refining the edit...');
            think(`\n[build] edit patch did not apply (${why}) - requesting full files...\n`);
            artifact = await askAgain(artifact, prompts.editFallback(why));
            why = prompts.resolveEdits(code, page, artifact);
            if (why) throw new Error(`the AI's edit could not be applied: ${why}`);
        }
        if (!hasChange(artifact)) {
            stage('Retrying with full files...');
            think('\n[build] the model returned no code change - requesting full files...\n');
            artifact = await askAgain(artifact, prompts.noChangeFallback());
            why = prompts.resolveEdits(code, page, artifact);
            if (why) throw new Error(why);
            if (!hasChange(artifact)) {
                const said = String(artifact.explanation ?? '').trim();
                throw new Error((/^no code change/i.test(said) ? 'the AI replied without any code change'
                    : 'the AI described a change but sent no code, so nothing was changed')
                    + (said ? ` — it said: "${said}"` : '') + '. Try rephrasing, or ask for the complete files.');
            }
        }
        code = artifact.assembly || code;
        page = artifact.html || page;
        if (!code.trim() && !partial)
            throw new Error(`the AI returned no ${vstai.languageName(language)} and there was no existing source to patch.`);
        Object.assign(artifact, { assembly: code, html: page });
    };
    await settle();

    const done = async (wasm, message = artifact.explanation ?? '') => {
        stage('Installing...');
        await apply(artifact, wasm, language, prompt, model);
        return { ok: true, message };
    };
    if (partial && !code.trim()) return done(null);

    // Asks for one repair; keeps the plugin as it was if that fails.
    const repair = async (message, good = () => true) => {
        const before = { artifact: structuredClone(artifact), code, page };
        try {
            artifact = await askAgain(artifact, message);
            await settle();
            if (!good()) throw new Error('not repaired');
            // A reply may leave out what it did not change.
            for (const key of ['params', 'name', 'explanation']) artifact[key] ??= before.artifact[key];
            return true;
        } catch (e) {
            think(`[build] that did not work (${e.message.slice(0, 200)}) - keeping the plugin as generated\n`);
            ({ artifact, code, page } = before);
            return false;
        }
    };

    let guiChecked = partial, silenceChecked = partial;
    for (let attempt = 1; ;) {
        stage(attempt === 1 ? 'Compiling...' : `Compiling (retry ${attempt - 1})...`);
        think(`\n\n[build] compiling ${vstai.languageName(language)} (${code.length} chars)...\n`);
        const made = await compiled(code, language);
        if (!made.diagnostics) {
            // Faust and the @param comments know the knobs better than the model's list.
            if (made.params) artifact.params = made.params;
            if (!guiChecked && (hadParams || artifact.params?.length) && !prompts.followsHost(page)) {
                guiChecked = true;
                stage('Making the GUI follow automation...');
                think('[build] the GUI does not register onParam (knobs would not follow automation) - asking for that...\n');
                if (await repair(prompts.guiFollow(), () => prompts.followsHost(page))) continue;
            }
            if (!silenceChecked && artifact.params?.length) {
                silenceChecked = true;
                if (await silentAtDefaults(made.wasm, artifact.params.map(p => vstai.param(p)), plugin.instrument)) {
                    stage('Fixing silent defaults...');
                    think('[build] silent at its default settings - asking for audible defaults...\n');
                    if (await repair(prompts.silence(plugin.instrument))) {
                        guiChecked = false;
                        continue;
                    }
                }
            }
            think(`[build] compiled OK -> ${made.wasm.length} bytes of wasm\n`);
            return done(made.wasm);
        }
        think(`[build] compile FAILED: ${made.diagnostics.trim().split('\n')[0]}\n`);
        if (partial) {
            think('[build] the kept DSP draft does not compile yet - saved as a draft\n');
            return done(null);
        }
        if (attempt > maxFix) throw new Error(`${vstai.languageName(language)} failed to compile:\n${made.diagnostics}`);
        stage('Fixing errors with AI...');
        artifact = await askAgain(artifact, prompts.fix(code, made.diagnostics, language));
        await settle();
        attempt++;
    }
});

// A reply pasted from a chatbot: nobody to ask again.
export const paste = (prompt, artifact) => alone(async () => {
    const why = prompts.resolveEdits(plugin.doc.assembly, designs.collapse(plugin.doc.html), artifact);
    if (why)
        throw new Error(`The pasted patch could not be applied: ${why}.\nMake each "find" match the current code `
            + 'exactly and uniquely, or paste the complete files instead.');
    artifact.assembly ||= plugin.doc.assembly;
    artifact.html ||= designs.collapse(plugin.doc.html);
    const language = artifact.language || languageNow();
    if (!artifact.assembly.trim())
        throw new Error('That reply contained no DSP code (and there is no existing source to patch). Paste the '
            + 'complete code and HTML, or an `edits` patch.');
    await checkCompiler(language);
    stage('Compiling pasted code...');
    const made = await compiled(artifact.assembly, language);
    if (made.diagnostics) throw new Error(made.diagnostics);
    if (made.params) artifact.params = made.params;
    await apply(artifact, made.wasm, language, prompt, null);
    return { ok: true, message: artifact.explanation ?? '' };
});
