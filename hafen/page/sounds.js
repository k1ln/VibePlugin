// The sound browser's data (src/PresetStore.h, PresetController.h): the plugin's factory sounds from
// the document and the user's own, kept in the same presets.json as the JUCE plugin used.
import { doc, live } from './plugin.js';

const builtin = instrument => instrument
    ? ['Bass', 'Lead', 'Pad', 'Keys', 'Pluck', 'Bells', 'Strings', 'Brass', 'Arp & Seq', 'Drums & Perc', 'FX', 'Ambient', 'Other']
    : ['Clean', 'Warm', 'Dirty', 'Space', 'Modulation', 'Dynamics', 'Creative', 'Other'];

const rules = [
    ['Bass', 'bass sub 808 reese wobble'], ['Lead', 'lead solo saw sync mono hoover'], ['Pad', 'pad warm drone wash choir voices'],
    ['Keys', 'keys piano organ rhodes ep clav wurli harpsichord'], ['Pluck', 'pluck stab pizz harp guitar kalimba marimba'],
    ['Bells', 'bell bells chime glass vibes mallet'], ['Strings', 'strings string violin cello ensemble'],
    ['Brass', 'brass horn horns trumpet sax trombone'], ['Arp & Seq', 'arp seq sequence pattern'],
    ['Drums & Perc', 'kick snare hat hihat clap tom perc drum drums'], ['FX', 'fx riser noise sweep impact zap laser texture'],
    ['Ambient', 'ambient atmos atmosphere space dream evolving cinematic'],
];

export function category(name, instrument) {
    if (!instrument) return 'Other';
    const words = name.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(' ');
    return rules.find(([, list]) => list.split(' ').some(word => words.includes(word)))?.[0] ?? 'Other';
}

export const clean = (text, most = 40) => String(text ?? '').trim().replace(/\s+/g, ' ').slice(0, most).trim();

function cleanTags(tags) {
    const out = [];
    for (const raw of Array.isArray(tags) ? tags : []) {
        const tag = clean(raw, 24);
        if (tag && out.length < 8 && !out.some(t => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
    }
    return out;
}

function folder(name) {
    const safe = name.replace(/[/\\:*?"<>|]/g, '_').trim();
    return (!safe || safe === '.' || safe === '..' ? 'Plugin' : safe.slice(0, 64)).replace(/^\.|\.$/g, '_').trim();
}

const file = () => `@${folder(doc.name)}/presets.json`;
let current = '', currentFor = '';

async function read() {
    if (currentFor !== doc.name) [current, currentFor] = ['', doc.name];
    let data = {};
    try { data = JSON.parse(await window.hafen.store.get(file()) ?? '{}'); } catch { /* an unreadable file */ }
    return { presets: data.presets ?? [], favorites: data.favorites ?? [], categories: data.categories ?? [] };
}

const write = data => window.hafen.store.set(file(), JSON.stringify(data, null, 2));

function entries(data) {
    const seen = new Set();
    const factory = doc.presets.map((p, i) => {
        const name = p.name || `Preset ${i + 1}`;
        let id = `f:${name}`;
        for (let n = 2; seen.has(id); n++) id = `f:${name}#${n}`;
        seen.add(id);
        return { id, name, category: p.category || category(name, doc.isInstrument), tags: cleanTags(p.tags), values: p.values ?? {}, factory: true };
    });
    const user = data.presets.filter(p => p.id?.startsWith('u:') && p.name)
        .map(p => ({ ...p, category: p.category || category(p.name, doc.isInstrument), tags: cleanTags(p.tags), factory: false }));
    return [...factory, ...user].map(e => ({ ...e, favorite: data.favorites.includes(e.id) }));
}

function reply(data, extra = {}) {
    const list = entries(data), categories = [];
    const add = (name, custom) => {
        if (name && !categories.some(c => c.name.toLowerCase() === name.toLowerCase())) categories.push({ name, custom });
    };
    builtin(doc.isInstrument).forEach(c => add(c, false));
    data.categories.forEach(c => add(c, true));
    list.forEach(e => add(e.category, false));
    return JSON.stringify({
        product: doc.name, instrument: doc.isInstrument, current, categories, revealable: false, where: '',
        entries: list.map(({ values, ...shown }) => shown), ...extra,
    });
}

// The factory's and the user's own, as the factory sounds of an exported plugin.
export async function all() {
    return entries(await read()).map(({ name, category, tags, values }) => ({ name, category, tags, values }));
}

// The knobs as they are now, saved under this name. '' if there is nothing to save.
function saveCurrent(data, name, kind, tags) {
    const values = Object.fromEntries(doc.params.map(p => [p.index, live.get(p.index) ?? p.value]));
    if (!doc.params.length) return '';
    let preset = data.presets.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (!preset) data.presets.push(preset = { id: `u:${crypto.randomUUID()}` });
    Object.assign(preset, { name, category: clean(kind), tags: cleanTags(tags), values });
    return preset.id;
}

// "/__vstai/presets/<command>" -> the JSON the browser shows. setValue turns one knob.
export async function handle(command, setValue) {
    const data = await read();
    const [verb, ...rest] = command.split('/');
    const argument = decodeURIComponent(rest.join('/'));
    if (verb === 'list') return reply(data);
    if (verb === 'load') {
        const found = entries(data).find(e => e.id === argument);
        if (!found) return reply(data, { error: 'That sound no longer exists.' });
        current = found.id;
        for (const [index, value] of Object.entries(found.values)) setValue(Number(index), Number(value));
        return reply(data);
    }
    if (verb === 'delete') {
        const before = data.presets.length;
        data.presets = data.presets.filter(p => p.id !== argument);
        if (data.presets.length === before) return reply(data, { error: 'Only your own sounds can be deleted.' });
        data.favorites = data.favorites.filter(id => id !== argument);
    } else if (verb === 'fav') {
        const id = decodeURIComponent(rest.slice(0, -1).join('/'));
        data.favorites = data.favorites.filter(f => f !== id);
        if (rest.at(-1) === '1') data.favorites.push(id);
    } else if (verb === 'save') {
        let o;
        try { o = JSON.parse(argument); } catch { o = {}; }
        const name = clean(o.name);
        if (!name) return reply(data, { error: 'Give the sound a name.' });
        const id = saveCurrent(data, name, o.category, o.tags);
        if (!id) return reply(data, { error: 'Nothing to save yet: generate a plugin first.' });
        current = id;
        await write(data);
        return reply(data, { savedId: id });
    } else if (verb === 'meta') {
        let o;
        try { o = JSON.parse(argument); } catch { o = {}; }
        const preset = data.presets.find(p => p.id === o.id);
        if (!preset) return reply(data, { error: 'Only your own sounds can be changed.' });
        const name = 'name' in o ? clean(o.name) || preset.name : preset.name;
        if (data.presets.some(p => p !== preset && p.name.toLowerCase() === name.toLowerCase()))
            return reply(data, { error: 'Another sound already has that name.' });
        preset.name = name;
        if ('category' in o) preset.category = clean(o.category);
        if ('tags' in o) preset.tags = cleanTags(o.tags);
    } else if (verb === 'cat') {
        const [action, ...words] = rest;
        const name = clean(decodeURIComponent(words.join('/')), 24);
        const known = [...builtin(doc.isInstrument), ...data.categories].map(c => c.toLowerCase());
        if (action === 'add') {
            if (!name || known.includes(name.toLowerCase())) return reply(data, { error: 'That type already exists.' });
            data.categories.push(name);
        } else {
            if (!data.categories.includes(name)) return reply(data, { error: 'Only your own types can be deleted.' });
            data.categories = data.categories.filter(c => c !== name);
        }
    } else {
        return reply(data, { error: 'Unknown request.' });
    }
    await write(data);
    return reply(data);
}
