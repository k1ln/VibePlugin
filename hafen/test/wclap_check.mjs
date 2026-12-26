// node wclap_check.mjs <name.wclap folder>: the module has what a host in the browser needs, and
// the page came along.
import { readFileSync } from 'node:fs';

const bundle = process.argv[2];
const check = (name, ok) => console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);

const module = await WebAssembly.compile(readFileSync(`${bundle}/module.wasm`));
check('the WebCLAP module imports nothing', WebAssembly.Module.imports(module).length === 0);
const { memory, malloc, clap_entry, __indirect_function_table: table } = (await WebAssembly.instantiate(module)).exports;
check('it has its entry, malloc, memory and function table', !!(memory && malloc && clap_entry && table));
const before = table.length;
table.grow(1);
check('a host can add its functions to the table', table.length === before + 1);

const u32 = at => new DataView(memory.buffer).getUint32(at, true);
const string = value => {
    const bytes = new TextEncoder().encode(`${value}\0`), at = malloc(bytes.length);
    new Uint8Array(memory.buffer, at).set(bytes);
    return at;
};
const at = clap_entry.value ?? clap_entry; // a global that holds the address
const init = table.get(u32(at + 12))(string('/plugin.wclap'));
const factory = table.get(u32(at + 20))(string('clap.plugin-factory'));
check('it starts and lists one plugin', init === 1 && factory !== 0 && table.get(u32(factory))(factory) === 1);

const page = readFileSync(`${bundle}/ui/index.html`, 'utf8');
check('the page talks to the module and has the sounds', page.includes('window.__vstaiPresetCfg') && page.includes('window.vstai'));
