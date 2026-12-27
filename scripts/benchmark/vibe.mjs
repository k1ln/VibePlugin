// Times one VibePlugin generation, from the prompt to a compiled module and its GUI.
// It runs the plugin window's own modules (hafen/page/llm.js, prompts.js, designs.js) with the
// default settings, the way hafen/page/build.js does with your own Anthropic key.
//
//   node --env-file=../VibePlugin-server/.env scripts/benchmark/vibe.mjs <prompt id> <out folder>
//
// Needs hafen/build.sh to have run (build-hafen/page) and ../VibePlugin-server with node_modules.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const [id, out] = process.argv.slice(2);
const job = JSON.parse(readFileSync(path.join(import.meta.dirname, 'prompts.json'))).find(p => p.id === id);
if (!job || !out) throw new Error('usage: vibe.mjs <prompt id> <out folder>');
const model = 'claude-opus-5-6', effort = 'medium', language = 'assemblyscript';

// What the page gets from the plugin: its files, its settings store and the network.
const realFetch = globalThis.fetch;
const usage = [];
globalThis.fetch = async (url, options) => {
    if (!/^https?:/.test(url)) {
        const text = readFileSync(path.join(root, 'build-hafen/page', url), 'utf8');
        return { ok: true, text: async () => text, json: async () => JSON.parse(text) };
    }
    const response = await realFetch(url, options);
    usage.push(response.clone().text().then(body => {
        let output = 0;
        for (const m of body.matchAll(/"output_tokens":(\d+)/g)) output = Math.max(output, Number(m[1]));
        return output;
    }));
    return response;
};
const stored = JSON.stringify({ anthropicApiKey: process.env.ANTHROPIC_API_KEY });
globalThis.window = { hafen: { store: { get: async () => stored, set: async () => {} } } };

const page = name => import(path.join(root, 'hafen/page', name));
const [prompts, designs, llm, settings] = await Promise.all(['prompts.js', 'designs.js', 'llm.js', 'settings.js'].map(page));
await settings.load();
await designs.load();
await prompts.load({});

const compile = source => {
    const run = spawnSync(process.execPath, [path.join(root, '../VibePlugin-server/src/agent/ascWorker.mjs')],
        { input: JSON.stringify({ source, library: true }), encoding: 'utf8', maxBuffer: 1 << 28 });
    return JSON.parse(run.stdout);
};

const started = performance.now();
const seconds = () => Number(((performance.now() - started) / 1000).toFixed(1));
const log = [];
const note = what => { log.push({ at: seconds(), what }); console.error(`${seconds()}s ${what}`); };

const design = designs.info(designs.selected());
const preamble = prompts.preamble({
    isSynth: job.synth, language, kit: designs.standardUi(), designName: design.name,
    principles: design.principles, libNotes: prompts.libraryNotes(undefined),
});
const messages = [{ role: 'user', content: prompts.task(job.prompt, '', '', language), images: [] }];
let structured = true;
const ask = () => llm.ask({
    provider: 'anthropic', model, effort, thinking: false, isSynth: job.synth, language,
    structured, preamble, messages, onThinking: () => {},
});

let code = '', html = '', artifact, wasm = '', requests = 0, guiAsked = false;
const take = async () => {
    requests++;
    artifact = await ask();
    const why = prompts.resolveEdits(code, html, artifact);
    if (why) throw new Error(`edit did not apply: ${why}`);
    code = artifact.assembly || code;
    html = artifact.html || html;
};
const askAgain = async message => {
    messages.push({ role: 'assistant', content: JSON.stringify(artifact) }, { role: 'user', content: message });
    structured = false;
    await take();
};

note('request sent');
await take();
note('reply received');
for (let attempt = 1; ;) {
    const made = compile(code);
    if (made.ok) {
        note('compiled');
        if (!guiAsked && artifact.params?.length && !prompts.followsHost(html)) {
            guiAsked = true;
            await askAgain(prompts.guiFollow());
            note('GUI follow-up received');
            continue;
        }
        wasm = made.wasm;
        break;
    }
    note('compile failed');
    if (attempt++ > 2) break;
    await askAgain(prompts.fix(code, made.diag, language));
    note('fix received');
}
const total = seconds();

mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, 'plugin.ts'), code);
writeFileSync(path.join(out, 'gui.html'), html);
if (wasm) writeFileSync(path.join(out, 'plugin.wasm'), Buffer.from(wasm, 'base64'));
const result = {
    id, side: 'vibeplugin', model, effort, ok: !!wasm, seconds: total, requests,
    outputTokens: (await Promise.all(usage)).reduce((a, b) => a + b, 0),
    wasmBytes: wasm ? Buffer.from(wasm, 'base64').length : 0, sourceChars: code.length, guiChars: html.length, log,
};
writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
