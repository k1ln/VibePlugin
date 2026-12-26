// Runs inside the window of VibePlugin FX (ai_test.sh): builds a quiet plugin with one knob, turns
// the knob and exports it. product_test.js then looks at the copy.
const $ = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = [];
const check = (name, ok, detail = '') => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);

const { functions } = await import('./vibe/app.js');
await functions.setDspLanguage('assemblyscript');
await functions.newDoc();

const source = `
const IN = new StaticArray<f32>(16384), OUT = new StaticArray<f32>(16384), PARAMS = new StaticArray<f32>(64);
export function init(sampleRate: f32, maxFrames: i32, channels: i32): void {}
export function getInputPtr(): usize { return changetype<usize>(IN); }
export function getOutputPtr(): usize { return changetype<usize>(OUT); }
export function getParamsPtr(): usize { return changetype<usize>(PARAMS); }
export function getNumParams(): i32 { return 1; }
export function process(frames: i32): void {
    for (let i = 0; i < 16384; i++) unchecked(OUT[i] = IN[i] * PARAMS[0]);
}`;
const html = '<!DOCTYPE html><html><body><h1>Quieter</h1></body></html>';
const made = await functions.applyManualParts(source, html,
    JSON.stringify({ name: 'Quieter', params: [{ index: 0, name: 'Level', min: 0, max: 1, default: 0.25 }] }), 'quieter');
check('the plugin to export is built', made.ok, made.message);
window.hafen.set(0, 0.5);
await wait(500);
check('the knob stays where it was turned', JSON.parse(await window.hafen.document()).params[0].value !== 1);

let early;
const done = functions.exportPlugin().then(r => early = r);
await wait(500);
const sheet = [...document.querySelectorAll('.modal')].find(m => m.querySelector('h2')?.textContent === 'Export plugin');
if (!sheet) return [...out, `FAIL no export dialog  (${early?.message})`].join('\n');
const [name, vendor] = sheet.querySelectorAll('input:not([type=checkbox])');
check('it asks for a name and a vendor', !!name && !!vendor);
const boxes = root => [...root.querySelectorAll('input[type=checkbox]')];
const [all, ...formats] = boxes(sheet), start = sheet.querySelector('button.primary');
check('every format is ticked to start', formats.length === 5 && all.checked && formats.every(box => box.checked));
all.click();
check('Select all clears them, and then nothing can be exported', formats.every(box => !box.checked) && start.disabled);
formats[0].click();
check('one ticked format shows as part of all', !all.checked && all.indeterminate && !start.disabled);
all.click();
check('and ticks them all again', all.checked && formats.every(box => box.checked));
name.value = 'Test Product';
vendor.value = 'Test Maker';
sheet.querySelector('button.primary').click();
const result = await done;
check('the plugin is exported', result.ok && ['.vst3', '.component', '.clap', '.lv2', '.app'].every(f => result.message.includes(`Test Product${f}`)),
    result.message);

// Only what is ticked is made.
const second = functions.exportPlugin();
await wait(500);
const again = [...document.querySelectorAll('body > .modal')].at(-1);
const [every, ...some] = boxes(again);
every.click();
some[2].click(); // CLAP
again.querySelector('input:not([type=checkbox])').value = 'Only Clap';
again.querySelector('button.primary').click();
const only = await second;
check('an export makes only the ticked formats', only.ok && only.message.includes('Only Clap.clap')
    && !['.vst3', '.component', '.lv2', '.app'].some(ending => only.message.includes(`Only Clap${ending}`)), only.message);
return out.join('\n');
