// The exported sampler of sample_test.js: it starts with the sound and with what its GUI stored.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = window.__out = [];
const check = (name, ok, detail = '') => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
const said = {};
addEventListener('message', e => Object.assign(said, e.data?.test ?? {}));
for (let i = 0; i < 100 && !said.heard; i++) await wait(100);

const sound = await window.hafen.sample();
check('a new instance has the sound', sound?.name === 'my voice.wav' && sound.frames === 1000 && sound.channels[0][500] === 0.125,
    sound ? `${sound.name}, ${sound.frames} frames` : 'none');
check('its GUI is told the file it has', said.heard === 'my voice.wav', said.heard);
check('and finds what it stored', said.kept === 'second', String(said.kept));
return out.join('\n');
