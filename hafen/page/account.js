// The "Account…" and "API keys" dialogs: src/AccountPanel.h and the keys window of
// WebEditor.cpp, as dialogs inside the plugin window.
import * as llm from './llm.js';
import * as settings from './settings.js';

const element = (tag, properties = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), properties);
    node.append(...children);
    return node;
};

// A sheet like the window's other ones. Returns { body, close, closed }.
function sheet(title) {
    let done;
    const closed = new Promise(resolve => { done = resolve; });
    const close = () => { overlay.remove(); done(); };
    const body = element('div');
    body.style.cssText = 'display:flex;flex-direction:column;gap:10px';
    const head = element('div', { className: 'sheet-head' }, element('h2', { textContent: title }),
        element('button', { className: 'iconbtn', textContent: '✕', title: 'Close', onclick: close }));
    const overlay = element('div', { className: 'modal' }, element('div', { className: 'sheet' }, head, body));
    overlay.style.zIndex = 1000;
    document.body.append(overlay);
    return { body, close, closed, get open() { return overlay.isConnected; } };
}

const field = (label, value = '', type = 'text', placeholder = '') => {
    const input = element('input', { type, value, placeholder, spellcheck: false, autocomplete: 'off' });
    input.style.cssText = 'width:100%;box-sizing:border-box;height:var(--h);padding:0 9px;color:var(--ink);'
        + 'background:var(--surface);border:1px solid var(--line);border-radius:var(--r);font:inherit';
    return { input, row: element('label', {}, element('div', { className: 'field-label', textContent: label }), input) };
};

const button = (text, onclick, primary = false) =>
    element('button', { className: primary ? 'btn primary' : 'btn', textContent: text, onclick });

const row = (...children) => element('div', { className: 'row' }, ...children);

// ---- the account ------------------------------------------------------------------------------

// The server sleeps when nobody uses it and takes minutes to wake. Until then a request fails or
// is turned away, so the balance is asked for again. A refusal (401, 403, ...) is an answer.
let asking = null;
async function balance(token) {
    const until = Date.now() + 4 * 60000;
    for (;;) {
        const answer = await llm.cloud('/v1/account', { token }).catch(e => ({ ok: false, status: 0, error: e.message }));
        const waking = !answer.ok && (!answer.status || answer.status >= 500);
        if (!waking || Date.now() > until || settings.get('cloudToken') !== token) return answer;
        await new Promise(resolve => setTimeout(resolve, 3000));
    }
}

export async function account() {
    await settings.load();
    const token = settings.get('cloudToken');
    if (!token) return { signedIn: false };
    // Asked once at a time: the header and the Account dialog want it together.
    if (asking?.token !== token) asking = { token, answer: balance(token).finally(() => { asking = null; }) };
    const answer = await asking.answer;
    if (settings.get('cloudToken') !== token) return account(); // signed out or in meanwhile
    if (answer.status === 401) {
        await signOut();
        return { signedIn: false };
    }
    return { signedIn: true, email: settings.get('cloudEmail'), ok: answer.ok, credits: Number(answer.json?.credits ?? 0), why: answer.error };
}

async function signOut() {
    await settings.set('cloudToken', '');
    await settings.set('cloudEmail', '');
}

// Shows the dialog; `changed` is called after signing in or out and when the balance is new.
export function openAccount(changed) {
    const dialog = sheet('VibePlugin Cloud credits');
    const status = element('p', { className: 'muted' });
    const content = element('div');
    content.style.cssText = 'display:flex;flex-direction:column;gap:10px';
    dialog.body.append(content, status);
    const say = text => { status.textContent = text; };

    async function signIn(email, send) {
        if (!email.includes('@')) return say('Enter a valid email address.');
        send.disabled = true;
        say('Sending sign-in link…');
        try {
            const started = await llm.cloud('/auth/start', { method: 'POST', body: { email } });
            if (!started.ok) return say(`Sign-in failed: ${started.error}`);
            say('Check your email and click the link, then wait here…');
            const wait = Math.max(1, started.json.interval ?? 3) * 1000;
            for (let i = 0; i < 120 && dialog.open; i++) {
                await new Promise(resolve => setTimeout(resolve, wait));
                const poll = await llm.cloud('/auth/poll', { method: 'POST', body: { device_code: started.json.device_code } })
                    .catch(() => null);
                if (poll?.status === 404) return say('Sign-in link expired — try again.');
                if (poll?.ok && poll.json.status === 'approved') {
                    await settings.set('cloudToken', poll.json.token);
                    await settings.set('cloudEmail', poll.json.email);
                    say('Signed in.');
                    changed();
                    return show();
                }
            }
            say('Timed out waiting for the email link.');
        } catch (e) {
            say(e.message);
        } finally {
            send.disabled = false;
        }
    }

    function buy() {
        // The server grants the credits to the address on the paid order.
        let url = settings.get('cloudCheckoutUrl') || llm.cloudUrl();
        const email = settings.get('cloudEmail');
        if (email) url += `${url.includes('?') ? '&' : '?'}customer_email=${encodeURIComponent(email)}`;
        window.hafen.openURL(url);
    }

    async function refresh(info) {
        const a = await account();
        if (!a.signedIn) {
            say('Session expired — please sign in again.');
            changed();
            return show();
        }
        if (!a.ok) return say(`Could not refresh the balance: ${a.why}`);
        info.textContent = `${a.email}   ·   ${a.credits} credits`;
        say(a.credits > 0 ? '' : 'Out of credits — Buy credits to generate in the cloud.');
        changed();
    }

    function show() {
        content.replaceChildren();
        if (!settings.get('cloudToken')) {
            const email = field('Email', '', 'email', 'you@example.com');
            const send = button('Email me a sign-in link', () => signIn(email.input.value.trim().toLowerCase(), send), true);
            email.input.onkeydown = e => { if (e.key === 'Enter') send.click(); };
            content.append(email.row, row(send));
            email.input.focus();
        } else {
            const info = element('div', { textContent: `${settings.get('cloudEmail')}  —  (refreshing…)` });
            content.append(info, row(button('Buy credits', buy, true), button('Refresh', () => refresh(info)),
                button('Sign out', async () => { await signOut(); say('Signed out.'); changed(); show(); })));
            refresh(info);
        }
    }

    settings.load().then(show);
    return dialog.closed;
}

// ---- export -----------------------------------------------------------------------------------

// The formats an export can make; Audio Units exist only on macOS.
const formats = () => [['vst3', 'VST3'], ...(/Mac/.test(navigator.platform) ? [['au', 'Audio Unit']] : []),
    ['clap', 'CLAP'], ['lv2', 'LV2'], ['app', 'Standalone app']];

function checkbox(text) {
    const input = element('input', { type: 'checkbox', checked: true });
    const label = element('label', {}, input, ` ${text}`);
    label.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer';
    return { input, label };
}

// The exported plugin's names and the formats to make, or null if cancelled.
export async function askExport(name, vendor) {
    const dialog = sheet('Export plugin');
    const title = field('Plugin name', name);
    const maker = field('Vendor / company (your DAW lists the plugin under it)', vendor, 'text', 'VibePlugin');
    const all = checkbox('Select all');
    const boxes = formats().map(([id, text]) => ({ id, ...checkbox(text) }));
    const chosen = () => boxes.filter(box => box.input.checked).map(box => box.id);
    let answer = null;
    const go = () => {
        if (!title.input.value.trim()) return title.input.focus();
        if (!chosen().length) return;
        answer = { name: title.input.value.trim(), vendor: maker.input.value.trim(), formats: chosen() };
        dialog.close();
    };
    for (const input of [title.input, maker.input]) input.onkeydown = e => { if (e.key === 'Enter') go(); };
    const start = button('Choose where…', go, true);
    const shown = () => {
        const count = chosen().length;
        all.input.checked = count === boxes.length;
        all.input.indeterminate = count > 0 && count < boxes.length;
        start.disabled = !count;
    };
    all.input.onchange = () => {
        for (const box of boxes) box.input.checked = all.input.checked;
        shown();
    };
    for (const box of boxes) box.input.onchange = shown;
    const list = element('div', {}, element('div', { className: 'field-label', textContent: 'Formats' }),
        all.label, ...boxes.map(box => box.label));
    list.style.cssText = 'display:flex;flex-direction:column;gap:6px';
    dialog.body.append(title.row, maker.row, list, row(start, button('Cancel', () => dialog.close())));
    title.input.focus();
    await dialog.closed;
    return answer;
}

// ---- publish ----------------------------------------------------------------------------------

// The name to publish under, or null if cancelled.
export async function askPublish(name) {
    const dialog = sheet('Publish to the web gallery');
    const title = field('Name (how players will find it)', name);
    let answer = null;
    const go = () => {
        if (!title.input.value.trim()) return title.input.focus();
        answer = title.input.value.trim();
        dialog.close();
    };
    title.input.onkeydown = e => { if (e.key === 'Enter') go(); };
    dialog.body.append(
        element('p', { className: 'muted', textContent: 'The plugin, its code and the prompts that made it become public. '
            + 'It is tested and reviewed before it appears.' }),
        title.row, row(button('Publish', go, true), button('Cancel', () => dialog.close())));
    title.input.focus();
    await dialog.closed;
    return answer;
}

// ---- keys -------------------------------------------------------------------------------------

export async function openKeys() {
    await settings.load();
    const dialog = sheet('API keys');
    const key = field('Anthropic API key', settings.get('anthropicApiKey'), 'password', 'sk-ant-…');
    const publish = field('Publish server URL (blank = default)', settings.get('publishUrl'));
    let answer = { ok: false, message: 'Cancelled.' };
    const finish = (ok, message) => { answer = { ok, message }; dialog.close(); };
    dialog.body.append(
        element('p', { className: 'muted', textContent: 'The key is kept on this computer and sent only to Anthropic.' }),
        key.row, publish.row, row(
            button('Save', async () => {
                await settings.set('anthropicApiKey', key.input.value.trim());
                await settings.set('publishUrl', publish.input.value.trim());
                finish(true, 'Settings saved.');
            }, true),
            button('Delete key', async () => {
                await settings.set('anthropicApiKey', '');
                finish(true, 'Anthropic key deleted.');
            }),
            button('Cancel', () => dialog.close())));
    await dialog.closed;
    return answer;
}
