// The generated GUI: what goes into its frame (window.vstai, the sound browser) and what it asks
// for through shell.js ("/__vstai/...", as src/BridgeShim.h).
import * as designs from './designs.js';
import { knobMenu } from './menu.js';
import * as settings from './settings.js';
import * as sounds from './sounds.js';
import { doc, live, save } from './plugin.js';
import { hasPlugin } from './document.js';

const hafen = window.hafen;
let scripts, files; // what goes into the frame: page.py's, and frame.js
export let example = ''; // a widget library's example, shown while there is no plugin
export const showExample = html => { example = html; };

export async function load() {
    scripts = await (await fetch('vibe/gui-scripts.json')).json();
    files = await (await fetch('vibe/frame.js')).text();
}

// The frame has its own origin, where the browser refuses localStorage: it gets one of the window's,
// which keeps it in the document, and so in the DAW project. `page` tells its messages from those
// of an earlier GUI.
let shown = 0;
const storage = saved => `<script>try{localStorage.length}catch(e){(function(){var m=${JSON.stringify(saved).replace(/</g, '\\u003c')};
function keep(){parent.postMessage({vstaiStorage:m,page:${shown}},'*')}
Object.defineProperty(window,'localStorage',{value:{
getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[k]=String(v);keep()},
removeItem:function(k){delete m[k];keep()},clear:function(){m={};keep()},key:function(i){return Object.keys(m)[i]||null},
get length(){return Object.keys(m).length}}})})()}</script>`;

// Another document: what the GUI before it still says is not for this one.
export const forget = () => { shown++; };

let keeping;
function keep(saved) {
    if (!saved || typeof saved !== 'object') return;
    const entries = Object.entries(saved).filter(([, value]) => typeof value === 'string');
    if (entries.reduce((size, [key, value]) => size + key.length + value.length, 0) > 2000000) return;
    doc.storage = Object.fromEntries(entries);
    clearTimeout(keeping);
    keeping = setTimeout(save, 300);
}

// The kinds of file a GUI may offer to save: data, nothing that runs.
const savable = /\.(wav|aiff?|flac|mp3|ogg|m4a|mid|midi|json|txt|csv|png|jpe?g)$/i;
let saving = false;

const requests = {
    async load({ name, sampleRate, channels }) {
        const { ok, capacity, frames } = await hafen.loadSample(channels, sampleRate, String(name));
        if (!capacity) throw new Error('This plugin has no sample buffer.');
        if (!ok) throw new Error('This plugin could not take the sample.');
        return { name: String(name), frames, channels: Math.min(2, channels.length), sampleRate };
    },
    sample: () => hafen.sample(),
    async save({ name, blob }) {
        const file = String(name).replace(/[/\\:*?"<>|]/g, '_');
        if (!savable.test(file)) throw new Error('Only audio, MIDI, text and picture files can be saved.');
        if (saving) throw new Error('A save dialog is already open.');
        saving = true;
        try {
            const { ok, path, cancelled } = await hafen.saveFile(file, new Uint8Array(await blob.arrayBuffer()), { ask: true });
            return { ok, path, cancelled: !!cancelled };
        } finally {
            saving = false;
        }
    },
};

addEventListener('message', async e => {
    const frame = document.getElementById('preview')?.contentWindow, data = e.data;
    if (!data || !frame || e.source !== frame) return;
    if (data.vstaiStorage && data.page === shown) keep(data.vstaiStorage);
    if (!Object.hasOwn(requests, data.vstaiAsk ?? '')) return;
    try {
        frame.postMessage({ vstaiAnswer: data.id, result: await requests[data.vstaiAsk](data.content) }, '*');
    } catch (error) {
        frame.postMessage({ vstaiAnswer: data.id, error: error.message }, '*');
    }
});

const banner = '<div style="position:sticky;top:0;z-index:99;font:600 12px/1.45 system-ui,-apple-system,sans-serif;'
    + 'color:#d3dcec;background:linear-gradient(180deg,#1b2435,#141a27);border-bottom:1px solid rgba(255,255,255,.1);'
    + 'padding:9px 14px;text-align:center">Style preview — a GUI example, not a real synth (no sound). '
    + 'Type a prompt and press Generate, or Load a .vstai, to make a working plugin.</div>';

export async function display() {
    if (doc.html) return designs.expand(doc.html);
    const kit = example ? await designs.expand(example) : settings.get('standardUi') || designs.kit(designs.selected()) || designs.starter();
    const body = kit.toLowerCase().indexOf('<body>');
    return body >= 0 ? kit.slice(0, body + 6) + banner + kit.slice(body + 6) : banner + kit;
}

// A GUI fills the frame's width, and one taller than the frame scrolls, whatever its page says.
const scrolls = '<style>html{overflow-y:auto!important}body{overflow-y:visible!important}</style>';

// macOS gives the window no key releases when a host takes them: it sends them to the frames instead
// (Klanghafen's editor_native.cpp).
const releases = `<script>addEventListener('message',function(e){var d=e.data;if(e.source===parent&&d&&d.hafen==='keyup')
document.dispatchEvent(new KeyboardEvent('keyup',{key:d.key,code:d.code,bubbles:true}))});</script>`;

// Where the pointer last was, for the DAW's menu of a knob.
const pointer = `<script>['pointerdown','contextmenu'].forEach(function(t){addEventListener(t,function(e){
window.__vstaiAt=[Math.round(e.clientX),Math.round(e.clientY)]},true)})</script>`;

// A style preview's knobs are only for show. It can still be running when a plugin arrives, and must
// not set that plugin's knobs to its own.
const forShow = '<script>window.vstai.setParam=function(){};</script>';

export async function page() {
    const html = await display();
    const restored = hasPlugin(doc) ? Object.fromEntries(doc.params.map(p => [p.index, live.get(p.index) ?? p.value])) : {};
    shown++;
    const kept = hasPlugin(doc) ? await hafen.sample({ data: false }) : null;
    const inject = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' + scrolls
        + `<script>window.__vstaiRestored=${JSON.stringify(restored)};</script>` + storage(hasPlugin(doc) ? doc.storage ?? {} : {})
        + `<script>window.__vstaiSample=${JSON.stringify(kept).replace(/</g, '\\u003c')};</script>`
        + releases + pointer + scripts.bridge + `<script>${files}</script>` + (hasPlugin(doc) ? '' : forShow) + scripts.sounds;
    for (const tag of ['<head>', '<body>']) {
        const at = html.toLowerCase().indexOf(tag);
        if (at >= 0) return html.slice(0, at + tag.length) + inject + html.slice(at + tag.length);
    }
    return inject + html;
}

// A knob turned in the GUI is one gesture for the DAW until it rests.
const gestures = new Map();
export function setValue(index, value) {
    if (!Number.isFinite(value) || !doc.params.some(p => p.index === index)) return;
    if (Math.abs((live.get(index) ?? NaN) - value) <= 1e-6) return; // the GUI repeating what it was told
    if (gestures.has(index)) clearTimeout(gestures.get(index));
    else hafen.begin(index);
    live.set(index, value);
    hafen.set(index, value);
    gestures.set(index, setTimeout(() => {
        hafen.end(index);
        gestures.delete(index);
        save();
    }, 400));
}

export async function bridge(address) {
    const path = address.slice('/__vstai/'.length).split('?')[0];
    const [what, ...args] = path.split('/');
    if (what === 'ping') return 'ok';
    if (what === 'param') setValue(Number(args[0]) | 0, Number(decodeURIComponent(args[1])));
    if (what === 'note') {
        const key = Number(args[0]) | 0, velocity = Number(decodeURIComponent(args[1]));
        // The velocity goes through unchanged: some GUIs tell their code more with it than loudness.
        if (key >= 0 && key < 128) hafen.note(key, Number(args[2]) ? (velocity > 0 ? velocity : 1e-9) : 0);
    }
    if (what === 'ctxmenu') await knobMenu(Number(args[0]) | 0, Number(args[1]) || 0, Number(args[2]) || 0, setValue);
    if (what === 'presets') return sounds.handle(args.join('/'), setValue);
    return 'ok';
}
