// Runs inside the plugin window (window_test): the AI buttons against test/fake_cloud.mjs.
const fake = 'http://127.0.0.1:8765';
const $ = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (what, test, seconds = 40) => {
    for (let i = 0; i < seconds * 10; i++) {
        if (await test()) return;
        await wait(100);
    }
    throw new Error(`timed out waiting for ${what}: ${$('statusText').textContent}`);
};
const out = window.__out = [];
const check = (name, ok, detail = '') => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);

await window.hafen.store.set('@VibePlugin.app.json', JSON.stringify(
    { cloudBaseUrl: fake, cloudToken: 'test-token', cloudEmail: 'someone@example.com' }));
const { functions } = await import('./vibe/app.js');
await functions.setGenerationSource('cloud');

const generate = async prompt => {
    $('promptBox').value = prompt;
    $('statusText').textContent = '';
    $('generateBtn').click();
    await until('the build', () => /^(Done|Error)/.test($('statusText').textContent), 90);
    return $('statusText').textContent;
};

// AssemblyScript: a compile error, a deaf GUI, then a good answer.
let status = await generate('a low pass filter');
let state = await functions.getState();
let seen = await (await fetch(`${fake}/seen`)).json();
check('AssemblyScript build finishes', status.startsWith('Done'), status);
check('the compile error and the deaf GUI were sent back', seen.length === 3 && seen[1].last.startsWith('The AssemblyScript you returned did NOT compile')
    && seen[2].last.startsWith('The GUI you returned never calls'), `${seen.length} requests`);
check('the language and the system prompt are sent', seen.every(s => s.language === 'assemblyscript' && s.system.includes('THE WASM ABI')
    && s.system.includes('THE SOUND LIBRARY')));
check('the plugin has its name, knob and listening GUI', state.name === 'Fake Filter' && state.html.includes('onParam'), state.name);
check('the reasoning is shown', $('thinkingView').textContent.includes('Thinking about filters') && $('thinkingView').textContent.includes('[build]'));
check('not busy any more', !$('generateBtn').disabled);
check('the project has the revision', (await window.hafen.document()).includes('a low pass filter'));

// C, compiled by the pack.
await functions.newDoc();
await functions.setDspLanguage('c');
status = await generate('a gain');
state = await functions.getState();
seen = await (await fetch(`${fake}/seen`)).json();
check('C build finishes', status.startsWith('Done'), status);
check('C is asked for with C\'s prompt', seen.at(-1).language === 'c' && seen.at(-1).system.includes('THE CONTRACT')
    && !seen.at(-1).system.includes('AssemblyScript'), `${seen.at(-1).system.length} characters`);
check('the plugin is in C', state.language === 'c' && state.assembly.includes('hafen_process'), state.language);

// The other buttons.
const manual = await functions.buildManualPrompt('a chorus');
check('the chatbot prompt is for C', manual.includes('THE CONTRACT') && manual.includes('```c') && !manual.includes('```assemblyscript'), `${manual.length} characters`);
const pasted = await functions.applyManualReply('```c\n' + state.assembly.replace('Knobs:', 'Pasted knobs:') + '\n```\n', 'pasted');
check('a pasted reply builds', pasted.ok, pasted.message);
const refused = await functions.applyManualReply('```c\nint broken(\n```\n', 'broken');
check('broken pasted code is refused with the compiler message', !refused.ok && /error/i.test(refused.message), refused.message.slice(0, 80));
const account = await functions.getAccount();
check('the account shows the credits, also when the server first has to wake', account.signedIn && account.credits === 42);
await until('the credits in the header', () => $('creditsChip').textContent === '42 credits');
check('the header shows the credits', true);

$('accountBtn').click();
await until('the account dialog', () => document.body.textContent.includes('42 credits'));
check('the account dialog opens', true);

// Publish, to the stand-in. The link must not open a browser here.
// The window has hidden sheets of its own: a dialog that is shown is the last one.
const dialog = () => [...document.querySelectorAll('body > .modal')].at(-1);
dialog().querySelector('.iconbtn').click();
const opened = [];
window.hafen.openURL = url => opened.push(url);
await window.hafen.store.set('@VibePlugin.app.json', JSON.stringify(
    { cloudBaseUrl: fake, cloudToken: 'test-token', cloudEmail: 'someone@example.com', publishUrl: `${fake}/` }));
const inC = await functions.publish();
check('a C plugin is not published, the gallery cannot play it', !inC.ok && inC.message.includes('This one is C'), inC.message);
await functions.newDoc();
await functions.setDspLanguage('assemblyscript');
status = await generate('a low pass filter');
const publishing = functions.publish();
await until('the publish dialog', () => dialog()?.textContent.includes('Publish to the web gallery'));
dialog().querySelector('input').value = 'My Filter';
dialog().querySelector('.primary').click();
const published = await publishing;
const [sent] = await (await fetch(`${fake}/published`)).json();
check('publishing sends the plugin under the name given', published.ok && sent?.name === 'My Filter' && !!sent.wasmBase64
    && sent.html.includes('<') && sent.revisions.length === 0, published.message);
check('and opens the pull request', opened[0] === 'https://example.invalid/pull/1', opened[0]);

// Right-click on a knob. This host has no menu of its own, so the window shows one.
const { bridge } = await import('./vibe/preview.js');
const { current } = await import('./vibe/plugin.js');
await bridge('/__vstai/param/0/500');
await bridge('/__vstai/ctxmenu/0/40/30');
const reset = [...document.querySelectorAll('#knobMenu button')].find(b => b.textContent === 'Reset to default');
check('right-click on a knob shows its menu', !!reset && $('knobMenu').textContent.includes('Cutoff'));
const turned = current().params[0].value;
reset?.click();
check('which resets the knob', turned === 500 && current().params[0].value === 2000 && !$('knobMenu'),
    `${turned} then ${current().params[0].value}`);

// Save and Export WebCLAP ask where; in a test the files go into the test's folder.
const saved = await functions.save();
check('Save writes the project file', saved.ok && saved.message.includes('My Filter.vstai'), saved.message);
const clap = await functions.exportWebClap();
check('the WebCLAP export writes a bundle', clap.ok && clap.message.includes('my-filter.wclap.tar.gz'), clap.message.split('\n')[0]);
out.push(`bundle ${clap.message.split('\n')[0].split(': ').pop()}`);

// The real server answers this window too (nothing is charged: no account).
try {
    const answer = await fetch('https://api.1ln.de/v1/account');
    check('api.1ln.de can be called from the plugin window', answer.status === 401, `HTTP ${answer.status}`);
} catch (e) {
    check('api.1ln.de can be called from the plugin window', false, e.message);
}
return out.join('\n');
