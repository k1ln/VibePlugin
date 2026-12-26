// A stand-in for VibePlugin-server, for ai_test.sh: no model, no credits. It answers each build
// with a module that does not compile, then one that does but whose GUI ignores the host, then
// a good one. GET /seen says what was asked.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [port, starters] = [Number(process.argv[2]), JSON.parse(readFileSync(process.argv[3], 'utf8'))];
const seen = [], published = [];

const assemblyscript = `
import { Svf } from "hafen";
const IN = new StaticArray<f32>(16384), OUT = new StaticArray<f32>(16384), PARAMS = new StaticArray<f32>(64);
const left = new Svf(), right = new Svf();
export function init(sampleRate: f32, maxFrames: i32, channels: i32): void { left.init(sampleRate); right.init(sampleRate); }
export function getInputPtr(): usize { return changetype<usize>(IN); }
export function getOutputPtr(): usize { return changetype<usize>(OUT); }
export function getParamsPtr(): usize { return changetype<usize>(PARAMS); }
export function getNumParams(): i32 { return 1; }
export function process(frames: i32): void {
  left.set(PARAMS[0], 0.7); right.set(PARAMS[0], 0.7);
  for (let i = 0; i < frames; i++) {
    OUT[i] = left.tick(IN[i]);
    OUT[8192 + i] = right.tick(IN[8192 + i]);
  }
}`;
const params = [{ name: 'Cutoff', index: 0, min: 20, max: 20000, default: 2000 }];
const deaf = '<!doctype html><title>Filter</title><h1 style="color:#fff">Fake Filter</h1>';
const listening = deaf + '<p id="v" style="color:#fff">-</p><script>window.vstai.onParam((i, v) => { document.getElementById("v").textContent = v; });</script>';

// What each language is asked for, in order.
const scripts = {
    assemblyscript: [
        { name: 'Fake Filter', assembly: 'export function nope(: void {', html: deaf, params, explanation: 'broken' },
        { name: 'Fake Filter', assembly: assemblyscript, html: deaf, params, explanation: 'compiles' },
        { html: listening, explanation: 'A low-pass filter.' },
    ],
    c: [{ name: 'Fake C Gain', assembly: starters.c.effect, html: listening, params: [], explanation: 'A gain in C.' }],
};

let woken = 0;
createServer((request, response) => {
    response.setHeader('access-control-allow-origin', '*');
    response.setHeader('access-control-allow-headers', 'authorization, content-type');
    if (request.method === 'OPTIONS') return response.writeHead(204).end();
    let text = '';
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
        const body = text ? JSON.parse(text) : null;
        const json = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
        if (request.url === '/seen') return json(200, seen);
        // The publish service takes no token.
        if (request.url === '/published') return json(200, published);
        if (request.url === '/api/publish') {
            published.push(body);
            return json(200, { url: 'https://example.invalid/pull/1' });
        }
        if (request.headers.authorization !== 'Bearer test-token') return json(401, { error: 'missing bearer token' });
        // The first time the server is still waking up. Like the real one it sends the balance as text.
        if (request.url === '/v1/account') return woken++ ? json(200, { credits: '42' }) : json(503, {});
        if (request.url !== '/v1/generate') return json(404, { error: 'no such thing' });
        const last = body.messages.at(-1).content;
        seen.push({ language: body.language, model: body.model, system: String(body.system ?? '').slice(0, 100000), turns: body.messages.length,
            start: String(body.messages[0].content).slice(0, 60), last: String(last).slice(0, 200) });
        const script = scripts[body.language] ?? [];
        const reply = script[Math.min(script.length - 1, (body.messages.length - 1) / 2)];
        if (!reply) return json(400, { error: `the fake server has no ${body.language}` });
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(`data: ${JSON.stringify({ type: 'thinking', text: 'Thinking about filters. ' })}\n\n`);
        response.write(`data: ${JSON.stringify({ type: 'done', content: JSON.stringify(reply) })}\n\n`);
        response.end('data: {"type":"message_stop"}\n\n');
    });
}).listen(port, '127.0.0.1');
