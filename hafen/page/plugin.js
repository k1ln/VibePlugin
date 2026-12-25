// The open document and the running plugin: the code and knobs go into the plugin, the whole
// document into the DAW project.
import * as vstai from './document.js';
import { byName, declared } from './languages.js';
import { setEdition } from './edition.js';

const hafen = window.hafen;
const hooks = { changed() {}, values() {}, display() {} };

export const live = new Map(); // knob index -> its value now
export let doc, instrument = false;
let installing = false;

// What runs before anything is built: an effect passes its input on, an instrument is silent.
const starter = isInstrument => `
const IN = new StaticArray<f32>(16384), OUT = new StaticArray<f32>(16384), PARAMS = new StaticArray<f32>(64);
export function init(sampleRate: f32, maxFrames: i32, channels: i32): void {}
export function getInputPtr(): usize { return changetype<usize>(IN); }
export function getOutputPtr(): usize { return changetype<usize>(OUT); }
export function getParamsPtr(): usize { return changetype<usize>(PARAMS); }
export function getNumParams(): i32 { return 64; }
export function process(frames: i32): void {
    ${isInstrument ? '' : 'memory.copy(changetype<usize>(OUT), changetype<usize>(IN), 16384 * sizeof<f32>());'}
}`;

// { wasm, params }: the knobs are those the source declares, or null to keep the ones there are.
export async function compile(source, language = 'assemblyscript') {
    const { id, file, name, native } = byName(language);
    if (id === 'faust') return (await import('./faust.js')).compile(source, instrument);
    if (!native) return { wasm: await (await import('./asc.js')).compile(source), params: null };
    if (!(await hafen.compilers()).includes(id))
        throw new Error(`${name} needs the compiler pack of VibePlugin, which is not installed.`);
    const { ok, wasm, log } = await hafen.compile(id, { [file]: source });
    // Messages name the file, not the temporary folder it was compiled in.
    if (!ok) throw new Error(log?.replace(/[^\s"'(]*hafen-compile-\d+[\\/]source[\\/]/g, '') || `${name} compile failed`);
    const params = declared(source);
    return { wasm, params: params.length ? params : null };
}

// The document with the knobs where they are now.
export function current() {
    for (const p of doc.params) p.value = live.get(p.index) ?? p.value;
    return doc;
}

export const save = () => hafen.setDocument(JSON.stringify(current()));

// Puts the document's code and knobs into the plugin. False if the code cannot run.
export async function install(next) {
    installing = true;
    try {
        const wasm = next.wasmBase64 ? vstai.toBytes(next.wasmBase64) : (await compile(starter(next.isInstrument))).wasm;
        const params = next.wasmBase64 ? next.params : [];
        const { ok } = await hafen.load(wasm, params.map(p => ({
            id: p.index, name: p.name, min: p.min, max: p.max > p.min ? p.max : p.min + 1, default: p.default,
        })));
        if (!ok) return false;
        doc = next;
        live.clear();
        for (const p of params) {
            live.set(p.index, p.value);
            if (p.value !== p.default) hafen.set(p.index, p.value);
        }
        await save();
        return true;
    } finally {
        installing = false;
    }
}

async function fromProject() {
    const text = await hafen.document();
    try {
        doc = text ? vstai.read(text, instrument) : vstai.blank(instrument);
    } catch (e) {
        console.error('cannot read the document of this project', e);
        doc = vstai.blank(instrument);
    }
    live.clear();
    for (const p of doc.params) live.set(p.index, p.value);
}

export async function start(listeners) {
    Object.assign(hooks, listeners);
    const info = await hafen.info();
    instrument = info.instrument;
    setEdition(info.name);
    await fromProject();
    hafen.onChange((id, value) => {
        live.set(id, value);
        hooks.values({ [id]: value });
    });
    hafen.onDisplay(values => hooks.display(values));
    // The DAW loaded another project or preset into the open window.
    hafen.onCode(async () => {
        if (installing) return;
        await fromProject();
        hooks.changed();
    });
}
