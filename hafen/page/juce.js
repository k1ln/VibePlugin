// Takes the place of JUCE's bridge for ui/shell.js: the same getNativeFunction() and events, answered
// by JavaScript (../../vibe/) on top of window.hafen.
import { functions, start } from '../../vibe/app.js';
import { bridge } from '../../vibe/preview.js';

const listeners = new Map();

export function emit(id, payload) {
    for (const listener of listeners.get(id) ?? []) listener(payload);
}

window.__JUCE__ = {
    backend: {
        addEventListener(id, listener) { listeners.set(id, [...listeners.get(id) ?? [], listener]); },
    },
};

// shell.js relays the generated GUI's calls with fetch('/__vstai/...'). There is no server.
const fetched = window.fetch.bind(window);
window.fetch = (address, options) => typeof address === 'string' && address.startsWith('/__vstai/')
    ? bridge(address).then(text => new Response(text))
    : fetched(address, options);

const ready = start(emit);

export function getNativeFunction(name) {
    return async (...args) => {
        await ready;
        const fn = functions[name];
        if (!fn) return { ok: false, message: 'Not in this build of VibePlugin yet.' };
        return fn(...args);
    };
}
