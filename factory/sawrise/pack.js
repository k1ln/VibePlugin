// How the controls share the 63 host parameters. Used by build.mjs and the tests, and copied into the panel.
// A field is [control index, steps, kind]: 0 = even steps from min to max, 1 = detune.
// The product of a slot's steps stays below 2^22, so a value survives the host's 32-bit 0..1 scale.
// detune, on each side of 0: 402 steps up to a semitone, finest near 0, then 27 to a semitone, so that every note is exact
export const DET = 0.06, FINE = 402, PER = 27;
export function detStep(x) { return x <= 1 ? Math.round(Math.asinh(x / DET) / Math.asinh(1 / DET) * FINE) : FINE + Math.round((x - 1) * PER); }
export function detAt(k) { return k <= FINE ? DET * Math.sinh(k / FINE * Math.asinh(1 / DET)) : 1 + (k - FINE) / PER; }
export function toStep(c, f, v) { const n = f[1]; if (f[2] === 1) return (n - 1) / 2 + Math.sign(v) * detStep(Math.abs(v)); return Math.round((v - c.min) / (c.max - c.min) * (n - 1)); }
export function fromStep(c, f, k) { const n = f[1]; if (f[2] === 1) { const d = k - (n - 1) / 2; return Math.sign(d) * detAt(Math.abs(d)); } return c.min + (c.max - c.min) * k / (n - 1); }
export function readSlot(C, slot, x) { if (slot.length === 1) return [[slot[0][0], x]]; let k = Math.round(x); return slot.map((f) => { const d = k % f[1]; k = Math.floor(k / f[1]); return [f[0], fromStep(C[f[0]], f, d)]; }); }
export function writeSlot(C, slot, vals) { if (slot.length === 1) return vals[slot[0][0]]; let x = 0; for (let i = slot.length - 1; i >= 0; i--) { const f = slot[i]; x = x * f[1] + Math.max(0, Math.min(f[1] - 1, toStep(C[f[0]], f, vals[f[0]]))); } return x; }
