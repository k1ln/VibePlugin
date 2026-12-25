// Runs inside the window of an exported plugin (ai_test.sh), a new instance of it.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = [];
const check = (name, ok, detail = '') => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);

await wait(1000);
const info = await window.hafen.info();
check('the copy has its own name', info.name === 'Test Product', info.name);
check('its knob has its name', info.params[0]?.name === 'Level', info.params[0]?.name);
const header = document.querySelector('header'), main = document.querySelector('main');
check('only the plugin\'s GUI is shown', document.body.classList.contains('locked')
    && getComputedStyle(header).display === 'none' && main.offsetHeight > innerHeight * 0.9,
    `${main.offsetHeight} of ${innerHeight}`);
const { functions } = await import('./vibe/app.js');
const account = await functions.getAccount(), state = await functions.getState();
check('no account and no source', !account.signedIn && !state.assembly && state.name === 'Test Product');
// The test runs it with the settings folder VibePlugin used, sign-in and all.
const settings = JSON.parse(await window.hafen.store.get('@VibePlugin.app.json') ?? '{}');
check('it does not get the sign-in of VibePlugin', !settings.cloudToken && !settings.cloudEmail, Object.keys(settings).join(' '));
return out.join('\n');
