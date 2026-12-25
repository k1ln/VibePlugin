// The AssemblyScript compiler for the plugin window, with the options of compiler/asc-driver.mjs.
import asc from 'assemblyscript/asc';
// Klanghafen's sound library, for `import { Svf } from "hafen"`.
import hafen from '../../../Klanghafen/lib/assemblyscript/hafen/index.ts';

const options = [
    'input.ts', '--outFile', 'output.wasm', '--optimizeLevel', '3', '--shrinkLevel', '0', '--noAssert',
    '--runtime', 'minimal', '--bindings', 'raw', '--initialMemory', '16', '--maximumMemory', '4096', '--use', 'abort=',
];

export async function compile(source) {
    let wasm = null, said = '';
    const note = { write: text => { said += text; } };
    const { error } = await asc.main(options, {
        readFile: name => name === 'input.ts' ? source : name === 'node_modules/hafen/index.ts' ? hafen : null,
        writeFile: (name, contents) => { if (name === 'output.wasm') wasm = contents; },
        listFiles: () => [],
        stdout: note,
        stderr: note,
    });
    if (error || !wasm) throw new Error(said || String(error || 'compile failed'));
    return wasm;
}
