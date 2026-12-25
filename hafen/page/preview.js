// The generated GUI: what goes into its frame (window.vstai, the sound browser) and what it asks
// for through shell.js ("/__vstai/...", as src/BridgeShim.h).
import * as designs from './designs.js';
import * as settings from './settings.js';
import * as sounds from './sounds.js';
import { doc, live, save } from './plugin.js';
import { hasPlugin } from './document.js';

const hafen = window.hafen;
let scripts;
export let example = ''; // a widget library's example, shown while there is no plugin
export const showExample = html => { example = html; };

export async function load() {
    scripts = await (await fetch('vibe/gui-scripts.json')).json();
}

// The frame has its own origin, where the browser refuses localStorage: give it one in memory.
const storage = `<script>try{localStorage.length}catch(e){(function(){var m={};Object.defineProperty(window,'localStorage',{value:{
getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[k]=String(v)},
removeItem:function(k){delete m[k]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null},
get length(){return Object.keys(m).length}}})})()}</script>`;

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

// macOS gives the window no key releases when a host takes them: it sends them to the frames instead
// (Klanghafen's editor_native.cpp).
const releases = `<script>addEventListener('message',function(e){var d=e.data;if(e.source===parent&&d&&d.hafen==='keyup')
document.dispatchEvent(new KeyboardEvent('keyup',{key:d.key,code:d.code,bubbles:true}))});</script>`;

// A style preview's knobs are only for show. It can still be running when a plugin arrives, and must
// not set that plugin's knobs to its own.
const forShow = '<script>window.vstai.setParam=function(){};</script>';

export async function page() {
    const html = await display();
    const restored = hasPlugin(doc) ? Object.fromEntries(doc.params.map(p => [p.index, live.get(p.index) ?? p.value])) : {};
    const inject = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        + `<script>window.__vstaiRestored=${JSON.stringify(restored)};</script>` + storage + releases + scripts.bridge + (hasPlugin(doc) ? '' : forShow) + scripts.sounds;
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

let upload = null;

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
    if (what === 'presets') return sounds.handle(args.join('/'), setValue);
    if (what === 'sample') {
        if (args[0] === 'begin') {
            const { capacity } = await hafen.loadSample([], Number(args[3]));
            upload = { channels: Math.min(2, Number(args[1]) | 0), rate: Number(args[3]), parts: [] };
            return String(capacity);
        }
        if (!upload) return 'ERR:no upload';
        if (args[0] === 'data') {
            upload.parts.push(Uint8Array.from(atob(args[1].replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0)));
            return 'ok';
        }
        const bytes = new Uint8Array(await new Blob(upload.parts).arrayBuffer());
        const samples = new Float32Array(bytes.buffer, 0, bytes.length >> 2);
        const frames = Math.floor(samples.length / upload.channels);
        const channels = Array.from({ length: upload.channels }, (_, c) => samples.subarray(c * frames, (c + 1) * frames));
        const { ok } = await hafen.loadSample(channels, upload.rate);
        upload = null;
        return ok ? 'ok' : 'ERR:This plugin could not take the sample.';
    }
    return 'ok';
}
