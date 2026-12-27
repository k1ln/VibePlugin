// The AssemblyScript compiler for the plugin window, with the options of compiler/asc-driver.mjs.
import asc from 'assemblyscript/asc';
// Klanghafen's sound library, for `import { Svf } from "hafen"`.
import hafen from '../../../Klanghafen/lib/assemblyscript/hafen/index.ts';

const options = [
    'input.ts', '--outFile', 'output.wasm', '--optimizeLevel', '3', '--shrinkLevel', '0', '--noAssert', '--enable', 'simd',
    '--runtime', 'minimal', '--bindings', 'raw', '--initialMemory', '16', '--maximumMemory', '4096', '--use', 'abort=',
];

async function run(args, files) {
    let wasm = null, said = '';
    const note = { write: text => { said += text; } };
    const { error } = await asc.main(args, {
        readFile: name => name === 'node_modules/hafen/index.ts' ? hafen : files[name] ?? null,
        writeFile: (name, contents) => { if (name === 'output.wasm') wasm = contents; },
        listFiles: () => [],
        stdout: note,
        stderr: note,
    });
    if (error || !wasm) throw new Error(said || String(error || 'compile failed'));
    return wasm;
}

export const compile = source => run(options, { 'input.ts': source });

// A WebCLAP module: the adapter of ui/webclap with the plugin's code and its description beside it.
// A host calls such a plugin through its function table and adds its own functions to it.
export async function compileClap(adapter, plugin, meta) {
    const files = { 'input.ts': adapter, 'plugin.ts': plugin, 'meta.ts': meta };
    const wasm = await run([...options, '--exportTable'], files);
    // The plugin refuses a module that asks for functions from outside, and so does this: a web host
    // might have them to give.
    const asked = WebAssembly.Module.imports(new WebAssembly.Module(wasm));
    if (asked.length)
        throw new Error(`the sound code imports ${asked.map(i => `${i.module}.${i.name}`).join(', ')}; a plugin imports nothing.`);
    return openTable(wasm);
}

// asc exports the table as "table" with a fixed size. A WebCLAP host looks for
// "__indirect_function_table" and grows it, so the export is renamed and the maximum dropped.
function openTable(wasm) {
    let at = 0;
    const read = bytes => {
        let value = 0, shift = 0, byte;
        do { byte = bytes[at++]; value |= (byte & 0x7f) << shift; shift += 7; } while (byte & 0x80);
        return value >>> 0;
    };
    const leb = n => {
        const out = [];
        do { const byte = n & 0x7f; n >>>= 7; out.push(n ? byte | 0x80 : byte); } while (n);
        return out;
    };
    const sections = [wasm.subarray(0, 8)];
    let table = false, renamed = false;
    for (let start = 8; start < wasm.length;) {
        const id = wasm[start];
        at = start + 1;
        const size = read(wasm), body = wasm.subarray(at, at + size);
        start = at + size;
        let made = body;
        at = 0;
        if (id === 4) { // tables: count, then (element type, limits) each
            const out = [], count = read(body);
            out.push(...leb(count));
            for (let t = 0; t < count; t++) {
                out.push(body[at++]);
                const flags = body[at++], least = read(body);
                if (flags & 1) read(body); // the maximum
                out.push(0, ...leb(least));
            }
            made = Uint8Array.from(out);
            table = true;
        } else if (id === 7) { // exports: count, then (name, kind, index) each
            const out = [], count = read(body);
            out.push(...leb(count));
            for (let e = 0; e < count; e++) {
                const length = read(body);
                let name = new TextDecoder().decode(body.subarray(at, at + length));
                at += length;
                const kind = body[at++], index = read(body);
                if (kind === 1 && name === 'table') { name = '__indirect_function_table'; renamed = true; }
                const bytes = new TextEncoder().encode(name);
                out.push(...leb(bytes.length), ...bytes, kind, ...leb(index));
            }
            made = Uint8Array.from(out);
        }
        sections.push(Uint8Array.from([id, ...leb(made.length)]), made); // large sections are not spread
    }
    if (!table || !renamed) throw new Error('the module has no function table');
    const whole = new Uint8Array(sections.reduce((sum, s) => sum + s.length, 0));
    sections.reduce((to, s) => { whole.set(s, to); return to + s.length; }, 0);
    return whole;
}
