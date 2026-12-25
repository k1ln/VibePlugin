// Design schools and widget libraries (src/Designs.h, src/UiLibs.h).
import * as settings from './settings.js';

let catalog;
const kits = new Map();

export async function load() {
    catalog = await (await fetch('vibe/catalog.json')).json();
    for (const id of catalog.designs) {
        const answer = await fetch(`designs/${id}.html`);
        if (answer.ok) kits.set(id, await answer.text());
    }
}

export const libs = () => catalog.libs;
export const starter = () => catalog.starter;
export const isBuiltin = id => catalog.designs.includes(id);

function custom() {
    try { return JSON.parse(settings.get('customDesigns', '[]')); } catch { return []; }
}

export function meta(html, fallback) {
    const open = html.indexOf('<!--VSTAI-DESIGN');
    if (open >= 0) {
        const from = html.indexOf('{', open), to = html.indexOf('-->', open);
        try {
            const m = JSON.parse(html.slice(from, to).trim());
            return { id: m.id ?? fallback, name: m.name ?? m.id ?? fallback, blurb: m.blurb ?? '', principles: m.principles ?? '', theme: m.theme ?? null };
        } catch { /* a header we cannot read */ }
    }
    return { id: fallback, name: fallback || 'Untitled', blurb: '', principles: '', theme: null };
}

export const selected = () => settings.get('designId') || 'pro-tool';

export function kit(id) {
    return custom().find(c => c.id === id)?.html ?? kits.get(id) ?? kits.get('pro-tool') ?? '';
}

export const info = id => ({ ...meta(kit(id), id), id, builtin: isBuiltin(id) });

export function all() {
    return [...catalog.designs.map(info), ...custom().map(c => info(c.id))];
}

export async function add(id, html) {
    await settings.set('customDesigns', JSON.stringify([...custom().filter(c => c.id !== id), { id, html }]));
}

export async function remove(id) {
    await settings.set('customDesigns', JSON.stringify(custom().filter(c => c.id !== id)));
    if (selected() === id) await select('pro-tool');
}

// Picking a design clears a hand-edited standard UI, so that the design shows.
export async function select(id) {
    await settings.set('designId', id);
    await settings.set('standardUi', '');
}

export const standardUi = () => settings.get('standardUi') || kit(selected());

// What expand() put in goes back to its one-line marker: the model neither needs nor should be
// sent hundreds of kilobytes of library on every change.
export function collapse(html) {
    let out = html;
    for (const lib of catalog.libs) {
        const at = out.indexOf(`<script>\n/* ${lib.notice} */\n`);
        if (at < 0) continue;
        let end = at;
        for (let i = 0; i < lib.files.length && end >= 0; i++) end = out.indexOf('\n</script>', end + 1);
        if (end >= 0) out = `${out.slice(0, at)}<script data-vstai-lib="${lib.id}"></script>${out.slice(end + 10)}`;
    }
    return out;
}

// <script data-vstai-lib="ID"></script> becomes the library itself.
export async function expand(html) {
    if (!html.includes('data-vstai-lib=')) return html;
    const markers = /<script\b[^>]*data-vstai-lib=(["'])(.*?)\1[^>]*>[\s\S]*?<\/script>/gi;
    const inline = new Map();
    for (const [, , id] of html.matchAll(markers)) {
        const lib = catalog.libs.find(l => l.id === id.trim());
        if (!lib || inline.has(id)) continue;
        const sources = [];
        for (const name of lib.files) sources.push((await (await fetch(`libs/${name}`)).text()).replaceAll('</script', '<\\/script'));
        inline.set(id, sources.map((source, i) => `<script>\n${i ? '' : `/* ${lib.notice} */\n`}${source}\n</script>`).join('\n'));
    }
    return html.replace(markers, (marker, quote, id) => inline.get(id) ?? marker);
}
