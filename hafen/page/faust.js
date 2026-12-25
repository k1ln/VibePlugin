// The Faust compiler for the plugin window, as compiler/faust-driver.mjs runs it in the old build.
import FaustModule from '@grame/faustwasm/libfaust-wasm/libfaust-wasm.mjs';
import libfaustWasm from '@grame/faustwasm/libfaust-wasm/libfaust-wasm.wasm';
import libfaustData from '@grame/faustwasm/libfaust-wasm/libfaust-wasm.data';
import { LibFaust, FaustCompiler } from '@grame/faustwasm/dist/esm/index.js';
import { adaptFaust } from '../../compiler/faust-adapter.mjs';

const buffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
let loaded = null;

// libfaust prints noise on the console when a program has an error; the message itself is returned.
async function quietly(fn) {
    const { log, error, warn } = console;
    console.log = console.error = console.warn = () => {};
    try { return await fn(); } finally { Object.assign(console, { log, error, warn }); }
}

async function compiler() {
    loaded ??= FaustModule({ wasmBinary: buffer(libfaustWasm), getPreloadedPackage: () => buffer(libfaustData) })
        .then(module => new FaustCompiler(new LibFaust(module)));
    return loaded;
}

// The first lines of an error are where the cause is; the rest can run to hundreds of KB.
const tidy = message => String(message).replace(/\r/g, '').trim().split('\n').slice(0, 24)
    .map(line => line.length > 220 ? line.slice(0, 220) + ' ...' : line).join('\n');

// { wasm, params }, or throws with the compiler's message.
export async function compile(source, instrument) {
    if (!/stdfaust\.lib/.test(source)) source = 'import("stdfaust.lib"); ' + source;
    const faust = await quietly(compiler);
    const factory = async (name, code) => {
        let made = null;
        try { made = await quietly(() => faust.createPolyDSPFactory(name, code, '-ftz 2 -single')); } catch (e) {
            throw new Error(tidy(e?.message ?? e));
        }
        if (!made) throw new Error(tidy(faust.getErrorMessage()) || 'Faust compile failed');
        return made;
    };
    const voice = await factory('vstai', source);
    // An instrument may define `effect = ...;`: one shared instance after the summed voices.
    let effect = null;
    if (instrument) {
        try {
            const made = await factory('vstai_fx', 'dsp_code = environment {\n' + source + '\n};\nprocess = dsp_code.effect;');
            effect = { wasm: made.code, json: JSON.parse(made.json) };
        } catch (e) {
            if (!/undefined symbol\s*:\s*effect/.test(e.message)) throw e;
        }
    }
    const { wasm, meta } = adaptFaust(voice.code, JSON.parse(voice.json), instrument ? 'instrument' : 'effect', effect);
    return {
        wasm,
        params: meta.params.map(p => ({
            index: p.index, name: p.name, min: p.min, max: p.max, default: p.default, value: p.default,
        })),
    };
}
