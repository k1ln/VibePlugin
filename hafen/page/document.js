// The .vstai document, as src/VstaiDocument.cpp reads and writes it.
import { byName } from './languages.js';

export const maxRevisions = 40;

export const language = name => byName(name).id;
export const languageName = name => byName(name).name;

export function param(p) {
    const min = Number(p.min) || 0, max = Number(p.max) || 0, def = Number(p.default) || 0;
    return {
        name: String(p.name ?? ''), index: Number(p.index) | 0, min, max, default: def,
        value: p.value === undefined ? def : Number(p.value),
    };
}

// Saved plugins name the model of their time.
const newer = { 'claude-opus-5-5': 'claude-opus-5-6', 'claude-sonnet-5-5': 'claude-sonnet-5-6' };

export function blank(instrument) {
    return {
        format: 1, name: 'Untitled', assembly: '', language: 'assemblyscript', html: '', wasmBase64: '',
        explanation: '', isInstrument: instrument, locked: false, provider: 'anthropic', model: 'claude-opus-5-6',
        effort: 'medium', thinking: false, promptHistory: [], params: [], presets: [], revisions: [],
        activeRevision: 0, nextRevisionId: 1,
    };
}

// A document from a file, the gallery or the project. Unknown fields are kept.
export function read(text, instrument) {
    const given = JSON.parse(text);
    if (!given || typeof given !== 'object') throw new Error('not a .vstai document');
    const doc = { ...blank(instrument), ...given };
    doc.language = language(doc.language);
    doc.model = newer[doc.model] ?? doc.model;
    doc.params = (Array.isArray(doc.params) ? doc.params : []).map(param);
    doc.presets = Array.isArray(doc.presets) ? doc.presets : [];
    doc.revisions = Array.isArray(doc.revisions) ? doc.revisions : [];
    doc.nextRevisionId = Math.max(1, doc.nextRevisionId | 0);
    return doc;
}

export const hasPlugin = doc => !!(doc.wasmBase64 || doc.html || doc.assembly);

export function pushRevision(doc, prompt) {
    const revision = {
        id: doc.nextRevisionId++, parent: doc.activeRevision, prompt, assembly: doc.assembly, language: doc.language,
        html: doc.html, explanation: doc.explanation, provider: doc.provider, model: doc.model,
        wasmBase64: doc.wasmBase64, isInstrument: doc.isInstrument, timestamp: Date.now(),
        params: doc.params.map(p => ({ ...p })),
    };
    doc.revisions.push(revision);
    doc.activeRevision = revision.id;
    while (doc.revisions.length > maxRevisions) doc.revisions.shift();
}

export function restoreRevision(doc, id) {
    const r = doc.revisions.find(r => r.id === id);
    if (!r) return false;
    doc.assembly = r.assembly ?? '';
    doc.language = language(r.language);
    doc.html = r.html ?? '';
    doc.explanation = r.explanation ?? '';
    doc.wasmBase64 = r.wasmBase64 ?? '';
    doc.params = (r.params ?? []).map(param);
    doc.isInstrument = !!r.isInstrument;
    doc.activeRevision = id;
    return true;
}

export const toBytes = base64 => Uint8Array.from(atob(base64), c => c.charCodeAt(0));

export function toBase64(bytes) {
    let text = '';
    for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return btoa(text);
}
