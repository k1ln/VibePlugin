// Runs inside the window of VibePlugin FX (ai_test.sh): a sampler whose GUI, in its sandboxed
// frame, loads a sound, keeps a setting and saves files. Then it is exported, and
// sample_copy_test.js looks at the copy.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = window.__out = [];
const check = (name, ok, detail = '') => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
const said = {};
addEventListener('message', e => Object.assign(said, e.data?.test ?? {}));
const until = async (key) => {
    for (let i = 0; i < 200 && !(key in said) && !said.error; i++) await wait(100);
};

const { functions } = await import('./vibe/app.js');
await functions.setDspLanguage('assemblyscript');
await functions.newDoc();

// Puts out the middle of the sound it was given.
const source = `
const IN = new StaticArray<f32>(16384), OUT = new StaticArray<f32>(16384), PARAMS = new StaticArray<f32>(64);
const SOUND = new StaticArray<f32>(96000);
let frames_: i32 = 0;
export function init(sampleRate: f32, maxFrames: i32, channels: i32): void {}
export function getInputPtr(): usize { return changetype<usize>(IN); }
export function getOutputPtr(): usize { return changetype<usize>(OUT); }
export function getParamsPtr(): usize { return changetype<usize>(PARAMS); }
export function getNumParams(): i32 { return 0; }
export function getSamplePtr(): usize { return changetype<usize>(SOUND); }
export function getSampleCapacity(): i32 { return 48000; }
export function setSampleInfo(frames: i32, channels: i32, rate: f32): void { frames_ = frames; }
export function process(frames: i32): void {
    const value: f32 = frames_ > 500 ? unchecked(SOUND[500]) : 0;
    for (let i = 0; i < 16384; i++) unchecked(OUT[i] = value);
}`;
const gui = `<!DOCTYPE html><html><body><h1>Voice</h1><script>
const say = test => parent.postMessage({ test }, '*');
let heard = '';
window.vstai.onSample(info => { heard = info.name; });
(async () => {
    if (window.__vstaiSample) return setInterval(() => say({ kept: localStorage.getItem('take'), heard }), 300);
    const rate = new AudioContext().sampleRate, n = 1000, d = new DataView(new ArrayBuffer(44 + n * 2));
    const text = (at, s) => [...s].forEach((c, i) => d.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt '); d.setUint32(16, 16, true);
    d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true);
    d.setUint16(32, 2, true); d.setUint16(34, 16, true); text(36, 'data'); d.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) d.setInt16(44 + i * 2, 4096, true);
    const info = await window.vstai.loadSample(new File([d.buffer], 'my voice.wav'));
    localStorage.setItem('take', 'second');
    say({ loaded: info.frames });
    const sound = await window.vstai.getSample();
    say({ read: sound.channels.length + ' ' + sound.channels[0][500] + ' ' + sound.name });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['hello']));
    link.download = 'notes.txt';
    link.click();
    URL.revokeObjectURL(link.href);
    await new Promise(resolve => setTimeout(resolve, 1000));
    const saved = await window.vstai.saveFile('bounce.wav', d.buffer);
    say({ saved: saved.ok ? saved.path : 'no' });
    say({ refused: await window.vstai.saveFile('run.command', 'x').then(() => 'no', e => e.message) });
})().catch(e => say({ error: e.message }));
</script></body></html>`;
const made = await functions.applyManualParts(source, gui, JSON.stringify({ name: 'Voice', params: [] }), 'voice');
check('the sampler is built', made.ok, made.message);
await until('refused');
check('its GUI loads a sound file', said.loaded === 1000, said.error ?? `${said.loaded} frames`);
check('and reads it back from the plugin', said.read === '1 0.125 my voice.wav', said.read);
check('its GUI saves a file through the system\'s dialog', /bounce\.wav$/.test(said.saved ?? ''), said.saved);
check('but not a program', /can be saved/.test(said.refused ?? ''), said.refused);
await wait(800);
check('what its GUI stores is in the project', JSON.parse(await window.hafen.document()).storage?.take === 'second');

let early;
const done = functions.exportPlugin().then(r => early = r);
await wait(500);
const sheet = [...document.querySelectorAll('body > .modal')].at(-1);
const [all, ...formats] = sheet.querySelectorAll('input[type=checkbox]');
all.click();
formats[2].click(); // CLAP
sheet.querySelector('input:not([type=checkbox])').value = 'Voice Check';
sheet.querySelector('button.primary').click();
const result = await done;
check('the sampler is exported', result.ok, result.message);

await functions.newDoc();
check('a new plugin starts without the sound', await window.hafen.sample({ data: false }) === null);
return out.join('\n');
