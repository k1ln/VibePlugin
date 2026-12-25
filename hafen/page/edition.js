// One window, two plugins. VibePlugin has the two languages that compile in the window, so it needs
// no compiler of its own; the first is the one a new plugin gets. VibePlugin Dev offers every language.
// A project made in another language stays in it.
export const normalLanguages = ['assemblyscript', 'faust'];

export let development = false;
export const setEdition = name => { development = / Dev /.test(name); };
