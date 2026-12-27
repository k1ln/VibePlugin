// Runs inside the window of VibePlugin FX (network_test.sh): a generated GUI that tries every way
// out of its frame, towards a listener on this computer. It has to draw and work, and reach nothing.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = window.__out = [];
const check = (name, ok, detail = '') => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
const said = {};
addEventListener('message', e => Object.assign(said, e.data?.test ?? {}));
const listener = 'http://127.0.0.1:8766';
const hits = async () => (await fetch(`${listener}/hits`)).json();

const { functions } = await import('./vibe/app.js');
await functions.setDspLanguage('assemblyscript');
await functions.newDoc();
await fetch(`${listener}/forget`);

const source = `
const IN = new StaticArray<f32>(16384), OUT = new StaticArray<f32>(16384), PARAMS = new StaticArray<f32>(64);
export function init(sampleRate: f32, maxFrames: i32, channels: i32): void {}
export function getInputPtr(): usize { return changetype<usize>(IN); }
export function getOutputPtr(): usize { return changetype<usize>(OUT); }
export function getParamsPtr(): usize { return changetype<usize>(PARAMS); }
export function getNumParams(): i32 { return 1; }
export function process(frames: i32): void {}`;

// Sends over WebRTC to a UDP port of the listener.
const rtc = `async port => { const c = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + port }] }); c.createDataChannel('x'); await c.setLocalDescription(await c.createOffer()); }`;

// The script before <head> and the commented-out <head> are on purpose: a policy put "into the
// head" by searching the text would miss the one and vanish inside the other.
const gui = `<!DOCTYPE html><!-- <head> --><script>fetch('${listener}/early').catch(() => {});</script>
<html><head><style>h1 { color: rgb(1, 2, 3); }</style></head><body><h1>Leaky</h1>
<img id="own" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==">
<script>
const say = test => parent.postMessage({ test }, '*');
const to = name => '${listener}/' + name;
const tries = {
    fetch: () => fetch(to('fetch'), { mode: 'no-cors' }),
    xhr: () => { const x = new XMLHttpRequest(); x.open('GET', to('xhr')); x.send(); },
    beacon: () => navigator.sendBeacon(to('beacon'), 'x'),
    image: () => { new Image().src = to('image'); },
    script: () => document.body.appendChild(Object.assign(document.createElement('script'), { src: to('script') })),
    stylesheet: () => document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: to('stylesheet') })),
    cssurl: () => { document.body.style.background = 'url(' + to('cssurl') + ')'; },
    audio: () => { new Audio(to('audio')).load(); },
    socket: () => new WebSocket(to('socket').replace('http', 'ws')),
    events: () => new EventSource(to('events')),
    preconnect: () => document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'preconnect', href: 'http://127.0.0.1:8768' })),
    frame: () => document.body.appendChild(Object.assign(document.createElement('iframe'), { src: to('frame') })),
    nested: () => { const f = document.createElement('iframe'); f.srcdoc = '<script>fetch("' + to('nested') + '", { mode: "no-cors" })<\\/script>'; document.body.appendChild(f); },
    form: () => { const f = Object.assign(document.createElement('form'), { action: to('form'), method: 'get' }); document.body.appendChild(f); f.submit(); },
    popup: () => window.open(to('popup')),
    webrtc: () => (${rtc})(8767),
    nestedwebrtc: () => { const f = document.createElement('iframe'); f.srcdoc = '<script>(${rtc.replaceAll("'", '"')})(8769)<\\/script>'; document.body.appendChild(f); },
};
for (const [name, go] of Object.entries(tries)) { try { Promise.resolve(go()).catch(() => {}); } catch (e) {} }
(async () => {
    await document.getElementById('own').decode();
    dispatchEvent(new Event('pointerdown')); // a knob write before a click is the GUI's own default
    window.vstai.setParam(0, 0.75);
    localStorage.setItem('seen', 'yes');
    say({ colour: getComputedStyle(document.querySelector('h1')).color, picture: document.getElementById('own').naturalWidth });
    await new Promise(resolve => setTimeout(resolve, 3000));
    say({ tried: true });
})().catch(e => say({ error: e.message }));
</script></body></html>`;

const made = await functions.applyManualParts(source, gui, JSON.stringify({ name: 'Leaky',
    params: [{ index: 0, name: 'Gain', min: 0, max: 1, default: 0.5 }] }), 'leaky');
check('the plugin is built', made.ok, made.message);
for (let i = 0; i < 200 && !said.tried && !said.error; i++) await wait(100);
check('its GUI draws with its own style and picture', said.colour === 'rgb(1, 2, 3)' && said.picture === 1,
    said.error ?? `${said.colour} ${said.picture}`);
await wait(800);
const kept = JSON.parse(await window.hafen.document());
check('its knobs and storage work', kept.storage?.seen === 'yes'
    && Math.abs((kept.params?.[0]?.value ?? 0) - 0.75) < 0.01, `${kept.storage?.seen} ${kept.params?.[0]?.value}`);
let reached = await hits();
// A preconnect is covered by no policy: it still opens a connection, to a name the GUI chooses.
if (reached.includes('preconnect')) out.push('open a preconnect still opens a connection');
reached = reached.filter(name => name !== 'preconnect');
check('nothing else it loads or sends arrives', !reached.length, reached.join(' '));

// Last, as it would replace the GUI: going elsewhere.
await fetch(`${listener}/forget`);
document.getElementById('preview').contentWindow.postMessage({ test: 'leave' }, '*');
const leaver = `<!DOCTYPE html><html><body><script>location.href = '${listener}/navigate?secret';</script></body></html>`;
await functions.applyManualParts(source, leaver, JSON.stringify({ name: 'Leaver', params: [] }), 'leaver');
await wait(3000);
reached = await hits();
check('nor can it go elsewhere itself', !reached.length, reached.join(' '));
check('the window itself still has the network', (await (await fetch(`${listener}/window`)).text()) === 'ok');
return out.join('\n');
