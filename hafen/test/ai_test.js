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
const out = [];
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

// The real server answers this window too (nothing is charged: no account).
try {
    const answer = await fetch('https://api.1ln.de/v1/account');
    check('api.1ln.de can be called from the plugin window', answer.status === 401, `HTTP ${answer.status}`);
} catch (e) {
    check('api.1ln.de can be called from the plugin window', false, e.message);
}
return out.join('\n');
