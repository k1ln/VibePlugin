// Asking a model: VibePlugin Cloud (credits) or Anthropic with the user's own key. What
// src/LlmClient.cpp, src/Planner.h and src/CloudClient.h did, from the plugin window.
import * as prompts from './prompts.js';
import * as settings from './settings.js';

export const cloudUrl = () => (settings.get('cloudBaseUrl') || 'https://api.1ln.de').replace(/\/+$/, '');

// The JSON object in a reply, also when it is wrapped in prose or a code fence.
export function looseJson(text) {
    const parse = t => { try { const v = JSON.parse(t); return v && typeof v === 'object' ? v : null; } catch { return null; } };
    return parse(text) ?? parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
}

// Server-sent events: every `data:` line as an object, until the stream or the message ends.
async function events(response, onEvent) {
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (!line.startsWith('data:')) continue;
            let event;
            try { event = JSON.parse(line.slice(5)); } catch { continue; }
            onEvent(event);
            // Anthropic and the cloud end with this; waiting for the connection to close can hang.
            if (event.type === 'message_stop') { reader.cancel().catch(() => {}); return; }
        }
    }
}

const reach = async (url, options, who) => {
    try { return await fetch(url, options); } catch { throw new Error(`could not reach ${who}`); }
};

const imageBlock = data => ({
    type: 'image', source: { type: 'base64', media_type: data.startsWith('iVBOR') ? 'image/png' : 'image/jpeg', data },
});

// ---- VibePlugin Cloud -------------------------------------------------------------------------

export async function cloud(path, { method = 'GET', body, token } = {}) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await reach(cloudUrl() + path,
        { method, headers, body: body && JSON.stringify(body) }, 'VibePlugin Cloud');
    let json = {};
    try { json = await response.json(); } catch { /* no body */ }
    return { ok: response.ok, status: response.status, json, error: json.error || `HTTP ${response.status}` };
}

// The same system prompt as with your own key, so both routes give the same results.
async function askCloud({ model, effort, thinking, isSynth, language, preamble, messages, onThinking }) {
    const out = messages.map((m, i) => {
        const text = i === 0 ? preamble + m.content : m.content;
        return { role: m.role, content: m.images?.length ? [...m.images.map(imageBlock), { type: 'text', text }] : text };
    });
    const response = await reach(`${cloudUrl()}/v1/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${settings.get('cloudToken')}` },
        body: JSON.stringify({
            model, effort, is_synth: isSynth, thinking, stream: true, language, system: prompts.system(language), messages: out,
        }),
    }, 'VibePlugin Cloud');
    if (!response.ok) {
        let why = `HTTP ${response.status}`;
        try { why = (await response.json()).error || why; } catch { /* keep the status */ }
        throw new Error(`Cloud: ${why}`);
    }
    let content = '', failed = '', ended = false;
    if (response.headers.get('content-type')?.includes('event-stream')) {
        await events(response, event => {
            if (event.type === 'thinking') onThinking(event.text ?? '');
            else if (event.type === 'done') { ended = true; content = event.content ?? ''; }
            else if (event.type === 'error') { ended = true; failed = event.error || 'unknown'; }
        });
    } else {
        const json = await response.json();
        ended = true;
        content = json.content ?? '';
        failed = json.error ?? '';
    }
    // Not asked again: the server may have done the work and charged for it.
    if (!ended) throw new Error('Cloud: the connection was lost before the reply arrived.');
    if (failed) throw new Error(`Cloud: ${failed}`);
    if (!content) throw new Error('VibePlugin Cloud returned an empty result');
    const artifact = looseJson(content);
    if (!artifact) throw new Error('VibePlugin Cloud did not return valid JSON');
    return artifact;
}

// ---- Anthropic, with the user's key -----------------------------------------------------------

const anthropicHeaders = key => ({
    'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key,
    'anthropic-dangerous-direct-browser-access': 'true',
});

const anthropicError = async response => {
    let why = `unexpected response from the API (HTTP ${response.status})`;
    try { const message = (await response.json()).error?.message; if (message) why = `API error: ${message}`; } catch { /* keep it */ }
    return new Error(why);
};

async function askAnthropic({ model, effort, language, structured, preamble, messages, onThinking }) {
    const output = {};
    // A JSON schema for new plugins only: with it, the model cannot write an edits patch.
    if (structured) output.format = { type: 'json_schema', schema: prompts.schema() };
    if (effort) output.effort = effort;
    const fallback = /^claude-(fable|opus-5|sonnet-5-[56])/.test(model);
    const maxTokens = /^claude-(fable|opus|sonnet-5|haiku-5)/.test(model) ? 128000 : 64000;
    const cached = (text, ttl) => ({ type: 'text', text, cache_control: { type: 'ephemeral', ...(ttl && { ttl }) } });
    // Cached: the system prompt and the preamble (the same on every request) for an hour, and the
    // conversation so far, which a retry sends again.
    const out = messages.map((m, i) => {
        const first = i === 0, last = i === messages.length - 1;
        if (!first && !last) return { role: m.role, content: m.content };
        const blocks = first && preamble ? [cached(preamble, '1h')] : [];
        blocks.push(...(m.images ?? []).map(imageBlock));
        blocks.push(last ? cached(m.content) : { type: 'text', text: m.content });
        return { role: m.role, content: blocks };
    });
    const headers = anthropicHeaders(settings.get('anthropicApiKey'));
    if (fallback) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    const response = await reach('https://api.anthropic.com/v1/messages', {
        method: 'POST', headers,
        body: JSON.stringify({
            model, max_tokens: maxTokens, stream: true, thinking: { type: 'adaptive', display: 'summarized' },
            output_config: output, ...(fallback && { fallbacks: 'default' }),
            system: [cached(prompts.system(language), '1h')], messages: out,
        }),
    }, 'api.anthropic.com');
    if (!response.ok) throw await anthropicError(response);
    let text = '', stop = '', failed = '';
    await events(response, event => {
        if (event.type === 'content_block_delta') {
            if (event.delta?.type === 'text_delta') text += event.delta.text;
            else if (event.delta?.type === 'thinking_delta') onThinking(event.delta.thinking ?? '');
        } else if (event.type === 'message_delta') stop = event.delta?.stop_reason ?? stop;
        else if (event.type === 'error') failed = event.error?.message ?? 'unknown';
    });
    if (failed) throw new Error(`API error: ${failed}`);
    if (stop === 'refusal') throw new Error('Claude declined this request (stop_reason: refusal).');
    if (stop === 'schema_enforcement_failed')
        throw new Error('the reply did not have the expected format. Please try again.');
    if (stop === 'max_tokens')
        throw new Error(`the model hit its output limit (${maxTokens} tokens) before finishing, so the reply was cut off `
            + 'mid-JSON. Try a smaller, more specific change.');
    if (!text) throw new Error(`response contained no text block (stop_reason: ${stop || 'none'})`);
    const artifact = looseJson(text);
    if (!artifact) throw new Error('model did not return valid JSON');
    return artifact;
}

export const ask = request => (request.provider === 'cloud' ? askCloud : askAnthropic)(request);

// ---- splitting a large request into steps -----------------------------------------------------

const maxSteps = 6;

function planOf(json, original, force) {
    const steps = (Array.isArray(json?.steps) ? json.steps : []).filter(s => String(s?.prompt ?? '').trim()).slice(0, maxSteps);
    if (!steps.length) return { ok: false, message: 'empty plan' };
    if (force && steps.length < 2) return { ok: false, message: 'could not split further' };
    const split = (force || json.split !== false) && steps.length > 1;
    return {
        ok: true, split, reason: String(json.reason ?? ''), credits: json.credits_charged ?? 0,
        steps: split ? steps.map((s, i) => ({ title: String(s.title || `Step ${i + 1}`).trim(), prompt: s.prompt.trim() }))
            : [{ title: 'Build', prompt: original }],
    };
}

export async function plan({ provider, prompt, isSynth, language, force }) {
    if (provider === 'cloud') {
        const token = settings.get('cloudToken');
        if (!token) return { ok: false, message: 'planning not available for this provider' };
        const answer = await cloud('/v1/plan', { method: 'POST', token, body: { prompt, is_synth: isSynth, force, language } });
        return answer.ok ? planOf(answer.json, prompt, force) : { ok: false, message: answer.error };
    }
    const key = settings.get('anthropicApiKey');
    if (!key) return { ok: false, message: 'planning not available for this provider' };
    const content = `Target: ${isSynth ? 'instrument / synthesizer' : 'audio effect'}.\n\nRequest:\n${prompt}` + (force
        ? '\n\nIMPORTANT: this request already FAILED as a single generation because it exceeded the output budget. '
            + 'Do NOT answer split=false: split it into 2 to 4 smaller steps, each adding a moderate amount.' : '');
    const response = await reach('https://api.anthropic.com/v1/messages', {
        method: 'POST', headers: { ...anthropicHeaders(key), 'anthropic-beta': 'server-side-fallback-2026-07-01' },
        body: JSON.stringify({
            model: 'claude-opus-5-6', max_tokens: 8000, output_config: { effort: 'medium' }, fallbacks: 'default',
            system: prompts.planner(), messages: [{ role: 'user', content }],
        }),
    }, 'the Anthropic API');
    if (!response.ok) return { ok: false, message: (await anthropicError(response)).message };
    const reply = await response.json();
    if (reply.stop_reason === 'max_tokens') return { ok: false, message: 'plan was cut off' };
    const json = looseJson((reply.content ?? []).filter(b => b.type === 'text').map(b => b.text).join(''));
    return json ? planOf(json, prompt, force) : { ok: false, message: 'unparseable plan' };
}
