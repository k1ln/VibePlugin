// "Export WebCLAP": the open plugin in the format that hosts in the browser run, such as openDAW,
// as src/WebClapExport.h made it. The bundle holds
//
//     <name>.wclap/module.wasm     the sound code, compiled together with ui/webclap/clap-adapter.ts
//     <name>.wclap/ui/index.html   the GUI, with ui/webclap/shim.js as its window.vstai
//
// packed as <name>.wclap.tar.gz.
import { compileClap } from './asc.js';
import { category } from './sounds.js';

const width = 900, height = 600; // the window, as an exported plugin's

export const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'plugin';

const text = async name => {
    const answer = await fetch(`vibe/webclap/${name}`);
    if (!answer.ok) throw new Error(`${name} is missing from this build.`);
    return answer.text();
};

// The knobs the adapter can have: one per index, below the slot the tempo goes to.
function knobs(doc) {
    const found = new Map();
    for (const p of doc.params)
        if (p.index >= 0 && p.index < 63 && !found.has(p.index)) found.set(p.index, p);
    return [...found.values()].sort((a, b) => a.index - b.index);
}

// meta.ts: who the plugin is and its knobs, left where they are turned to now.
function meta(doc, params) {
    const name = doc.name || 'VibePlugin';
    const list = of => `[${params.map(of).join(',')}]`;
    const number = (value, otherwise = 0) => (Number.isFinite(+value) ? +value : otherwise).toFixed(9);
    return [
        `export const NAME: string = ${JSON.stringify(name)};`,
        `export const ID: string = ${JSON.stringify(`de.1ln.vibeplugin.${slug(name)}`)};`,
        'export const VENDOR: string = "VibePlugin";',
        'export const VERSION: string = "1.0.0";',
        `export const IS_SYNTH: bool = ${!!doc.isInstrument};`,
        `export const NUM_PARAMS: i32 = ${params.length};`,
        `export const UI_W: u32 = ${width};`,
        `export const UI_H: u32 = ${height};`,
        `export const PARAM_NAMES: StaticArray<string> = ${list(p => JSON.stringify(String(p.name ?? '')))};`,
        `export const PARAM_INDEX: StaticArray<i32> = ${list(p => p.index | 0)};`,
        `export const PARAM_MIN: StaticArray<f64> = ${list(p => number(p.min))};`,
        `export const PARAM_MAX: StaticArray<f64> = ${list(p => number(p.max, 1))};`,
        `export const PARAM_DEF: StaticArray<f64> = ${list(p => number(p.default))};`,
        `export const PARAM_VAL: StaticArray<f64> = ${list(p => number(p.value, +p.default || 0))};`,
    ].join('\n') + '\n';
}

// The GUI with the shim in place of the plugin window's bridge, then the sound browser.
async function page(doc, html, params) {
    const has = new Set(params.map(p => String(p.index)));
    const sounds = {
        id: `de.1ln.vibeplugin.${slug(doc.name)}`, product: doc.name, instrument: !!doc.isInstrument,
        params: params.map(p => ({ index: p.index, def: +p.default || 0 })),
        presets: doc.presets.map((p, i) => ({
            name: p.name || `Preset ${i + 1}`, category: p.category || category(p.name ?? '', doc.isInstrument), tags: p.tags ?? [],
            values: Object.fromEntries(Object.entries(p.values ?? {}).filter(([index]) => has.has(index))),
        })),
    };
    const browser = (await (await fetch('vibe/gui-scripts.json')).json()).sounds;
    const added = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        + `<script>${await text('shim.js')}</script>`
        + `<script>window.__vstaiPresetCfg=${JSON.stringify(sounds).replaceAll('</', '<\\/')};</script>`
        + `<script>${await text('presets.js')}</script>${browser}`;
    const at = /<head>/i.exec(html) ?? /<body>/i.exec(html);
    const end = at ? at.index + at[0].length : 0;
    return html.slice(0, end) + added + html.slice(end);
}

// Plain ustar with fixed times and owners, so the same plugin gives the same bytes.
function tar(entries) {
    const parts = [], encode = new TextEncoder();
    for (const [name, data] of entries) {
        const header = new Uint8Array(512);
        const put = (at, value) => header.set(encode.encode(value), at);
        const octal = (value, width) => value.toString(8).padStart(width - 1, '0') + '\0';
        put(0, name);
        put(100, octal(0o644, 8));
        put(108, octal(0, 8));
        put(116, octal(0, 8));
        put(124, octal(data.length, 12));
        put(136, octal(0, 12));
        put(148, ' '.repeat(8));
        put(156, '0');
        put(257, 'ustar\0' + '00');
        put(148, octal(header.reduce((sum, byte) => sum + byte, 0), 7) + ' ');
        parts.push(header, data, new Uint8Array((512 - data.length % 512) % 512));
    }
    parts.push(new Uint8Array(1024));
    return new Blob(parts);
}

// { name, bytes } of the bundle. `html` is the GUI with its libraries already in it.
export async function bundle(doc, html) {
    const params = knobs(doc), root = `${slug(doc.name)}.wclap`;
    const module = await compileClap(await text('clap-adapter.ts'), doc.assembly, meta(doc, params));
    const gui = new TextEncoder().encode(await page(doc, html, params));
    const packed = tar([[`${root}/module.wasm`, module], [`${root}/ui/index.html`, gui]])
        .stream().pipeThrough(new CompressionStream('gzip'));
    return { name: `${root}.tar.gz`, bytes: new Uint8Array(await new Response(packed).arrayBuffer()) };
}
