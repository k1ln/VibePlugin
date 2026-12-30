// Times Claude Code building a plugin from the same description: from the prompt to a VST3 that
// compiles. It starts in an empty folder, with JUCE already downloaded.
//
//   node scripts/benchmark/claude-code.mjs <prompt id> <empty out folder> <JUCE folder>
//
// Runs `claude -p` with your login, without your CLAUDE.md, plugins or MCP servers, in auto mode.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [id, out, juce] = process.argv.slice(2);
const job = JSON.parse(readFileSync(path.join(import.meta.dirname, 'prompts.json'))).find(p => p.id === id);
if (!job || !out || !juce) throw new Error('usage: claude-code.mjs <prompt id> <out folder> <JUCE folder>');
const model = 'claude-opus-5-6', effort = 'medium';
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);

const prompt = `Build a VST3 ${job.synth ? 'instrument' : 'audio effect'} plugin for macOS with its own GUI, from this description:

${job.prompt}

Work in the current folder. Use CMake and JUCE, which is already downloaded at ${juce} (add_subdirectory it,
do not download it again). Do not install the plugin anywhere. You are done when the .vst3 builds without errors.`;

const env = { ...process.env };
for (const key of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC)/.test(key)) delete env[key];

const started = performance.now();
const run = spawnSync('claude', ['-p', prompt, '--model', model, '--effort', effort, '--safe-mode',
    '--permission-mode', 'auto', '--add-dir', juce, '--output-format', 'json', '--max-budget-usd', '20'],
    { cwd: out, env, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 90 * 60_000 });
const seconds = Number(((performance.now() - started) / 1000).toFixed(1));

const find = dir => readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).flatMap(e =>
    e.name.endsWith('.vst3') ? [path.join(dir, e.name)] : find(path.join(dir, e.name)));
const built = find(out).filter(p => existsSync(path.join(p, 'Contents/MacOS')));
let reply = {};
try { reply = JSON.parse(run.stdout); } catch { reply = { error: (run.stderr || run.stdout).slice(-2000) }; }

const result = {
    id, side: 'claude-code', model, effort, ok: built.length > 0 && !reply.is_error, seconds,
    turns: reply.num_turns, outputTokens: reply.usage?.output_tokens, costUsd: reply.total_cost_usd,
    vst3: built.map(p => path.relative(out, p)), denied: reply.permission_denials?.length ?? 0,
    reply: reply.result ?? reply.error,
};
writeFileSync(path.join(out, '..', `${id}.claude-code.json`), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, reply: String(result.reply).slice(0, 400) }));
