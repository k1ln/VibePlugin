// A plain window for code written by hand: a slider for each knob, until there is a GUI of its own.
const escape = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function page(name, params) {
    const rows = params.map(p => `<label>${escape(p.name)}
<input type="range" data-param="${p.index}" min="${p.min}" max="${p.max}" step="any" value="${p.value}">
<output>${Number(p.value.toFixed(2))}</output></label>`).join('\n');
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escape(name)}</title><!-- vibeplugin-knobs -->
<style>
body { margin: 0; padding: 20px; background: #0c0f16; color: #dbe4f5; font: 14px system-ui, sans-serif }
label { display: grid; grid-template-columns: 140px 1fr 70px; gap: 12px; align-items: center; margin: 10px 0 }
input { width: 100%; accent-color: #4f8cff } output { font-variant-numeric: tabular-nums; text-align: right }
</style></head><body>
<h3>${escape(name)}</h3>
${rows || '<p>This code has no knobs. Declare one with a comment: @param 0 "Drive" 0 4 1</p>'}
<script>
const inputs = [...document.querySelectorAll('input[data-param]')];
const show = (input, value) => { input.value = value; input.nextElementSibling.textContent = +(+value).toFixed(2); };
for (const input of inputs)
    input.addEventListener('input', () => { show(input, input.value); window.vstai.setParam(+input.dataset.param, +input.value); });
window.vstai.onParam((index, value) => inputs.filter(i => +i.dataset.param === index).forEach(i => show(i, value)));
</script></body></html>`;
}

export const isPlain = html => html.includes('<!-- vibeplugin-knobs -->');
