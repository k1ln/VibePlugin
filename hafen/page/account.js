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

export async function account() {
    await settings.load();
    const token = settings.get('cloudToken');
    if (!token) return { signedIn: false };
    const answer = await llm.cloud('/v1/account', { token }).catch(() => null);
    if (answer?.status === 401) {
        await signOut();
        return { signedIn: false };
    }
    return { signedIn: true, email: settings.get('cloudEmail'), ok: !!answer?.ok, credits: answer?.json.credits ?? 0 };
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
        if (!a.ok) return say('Could not refresh the balance.');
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
