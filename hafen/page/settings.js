// Settings, shared by VibePlugin FX and VibePlugin Synth. The first time, those of the JUCE plugin
// (VibePlugin.settings, XML) are taken over, so keys and designs need not be entered again.

const file = '@VibePlugin.app.json';
let values = {};

export const get = (key, fallback = '') => values[key] ?? fallback;

export async function set(key, value) {
    await load(); // the other plugin may have changed something
    if (value === '' || value === null || value === undefined) delete values[key];
    else values[key] = value;
    await window.hafen.store.set(file, JSON.stringify(values));
}

export async function load() {
    const text = await window.hafen.store.get(file);
    if (text !== null) {
        try { values = JSON.parse(text); } catch { /* keep what we have */ }
        return;
    }
    const old = await window.hafen.store.get('@VibePlugin.settings');
    if (old === null) return;
    const xml = new DOMParser().parseFromString(old, 'text/xml');
    for (const node of xml.querySelectorAll('VALUE')) {
        const name = node.getAttribute('name'), value = node.getAttribute('val');
        if (!name || value === null) continue;
        values[name] = name === 'applyDesignStyle' ? value !== '0' : value;
    }
}
