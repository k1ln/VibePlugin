// Runs inside the window of the normal edition (ai_test.sh), after the development edition has left
// its settings behind, with C chosen there: only the two languages that compile in the window.
const $ = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = [];
const check = (name, ok, detail = '') => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);

await window.hafen.store.set('@VibePlugin.app.json', JSON.stringify(
    { cloudBaseUrl: 'http://127.0.0.1:8765', cloudToken: 'test-token', cloudEmail: 'someone@example.com' }));
const { functions } = await import('./vibe/app.js');
await functions.setGenerationSource('cloud');
await functions.newDoc();

const menu = await functions.getDspLanguage();
const offered = menu.rows.map(r => r.id).join();
check('AssemblyScript and Faust are offered, AssemblyScript first', offered === 'assemblyscript,faust'
    && menu.rows[0].selected, offered);
const refused = await functions.setDspLanguage('rust');
check('another language is refused', !refused.ok, refused.message);

$('promptBox').value = 'a low pass filter';
$('statusText').textContent = '';
$('generateBtn').click();
for (let i = 0; i < 900 && !/^(Done|Error)/.test($('statusText').textContent); i++) await wait(100);
let state = await functions.getState();
check('a plugin is generated and compiled in AssemblyScript', $('statusText').textContent.startsWith('Done')
    && state.language === 'assemblyscript', `${state.language}: ${$('statusText').textContent}`);

await functions.newDoc();
await functions.setDspLanguage('faust');
const made = await functions.applyManualReply('```faust\nimport("stdfaust.lib");\nprocess = *(0.5), *(0.5);\n```\n', 'quieter');
state = await functions.getState();
check('Faust is compiled in the window', made.ok && state.language === 'faust', `${state.language}: ${made.message}`);
return out.join('\n');
