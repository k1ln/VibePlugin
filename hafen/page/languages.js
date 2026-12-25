// The languages the sound code can be written in. AssemblyScript and Faust compile in the window
// and make modules with VibePlugin's interface (src/WasmAbi.h). The others are compiled by the
// compiler pack and follow Klanghafen's contract (core/hafen_dsp.h).

export const languages = [
    { id: 'assemblyscript', name: 'AssemblyScript', file: 'index.ts', mode: 'typescript',
      blurb: 'Full control over every sample. Suits complex synths and sequencers.' },
    { id: 'faust', name: 'Faust', file: 'main.dsp', mode: 'faust',
      blurb: 'Short, with a large tested library of filters, reverbs, oscillators and envelopes.' },
    { id: 'c', name: 'C', file: 'main.c', mode: 'cpp', native: true },
    { id: 'cpp', name: 'C++', file: 'main.cpp', mode: 'cpp', native: true },
    { id: 'rust', name: 'Rust', file: 'main.rs', mode: 'rust', native: true },
    { id: 'zig', name: 'Zig', file: 'main.zig', mode: 'typescript', native: true },
    { id: 'go', name: 'Go', file: 'main.go', mode: 'go', native: true },
    { id: 'nim', name: 'Nim', file: 'main.nim', mode: 'python', native: true },
    { id: 'd', name: 'D', file: 'main.d', mode: 'cpp', native: true },
];

export const byName = name => {
    const wanted = String(name ?? '').trim().toLowerCase();
    return languages.find(l => l.id === wanted || l.name.toLowerCase() === wanted) ?? languages[0];
};

// Native code declares its knobs in comments, in any comment style:  @param 0 "Drive" 0 4 1 x
// (number, name, lowest, highest, default, unit).
export function declared(source) {
    const params = [], seen = new Set();
    const line = /@param\s+(\d+)\s+"([^"\n]*)"\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)/g;
    for (const [, index, name, min, max, def] of source.matchAll(line)) {
        const i = Number(index);
        if (i >= 64 || seen.has(i) || !(Number(min) < Number(max))) continue;
        seen.add(i);
        const value = Math.min(Number(max), Math.max(Number(min), Number(def)));
        params.push({ index: i, name, min: Number(min), max: Number(max), default: value, value });
    }
    return params;
}
