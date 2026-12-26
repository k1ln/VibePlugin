// Right-click on a knob: the DAW's menu of that parameter (automation, MIDI learn, ...). A DAW
// that only lists its entries gets them shown here, with "Reset to default" above them.
import { doc } from './plugin.js';

const element = (tag, properties = {}, style = '') => {
    const node = Object.assign(document.createElement(tag), properties);
    node.style.cssText = style;
    return node;
};

let open = null;
const close = () => { open?.remove(); open = null; };
addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

// `x` and `y` are where the pointer is inside the GUI's frame.
export async function knobMenu(index, x, y, setValue) {
    const param = doc.params.find(p => p.index === index);
    if (!param) return;
    const frame = document.getElementById('preview').getBoundingClientRect();
    x += frame.left;
    y += frame.top;
    const { shown, items } = await window.hafen.hostMenu(index, x, y);
    close();
    if (shown) return;

    // The layer catches the next click anywhere, also over the GUI.
    open = element('div', { id: 'knobMenu' }, 'position:fixed;inset:0;z-index:999');
    open.addEventListener('pointerdown', e => { if (e.target === open) close(); });
    open.addEventListener('contextmenu', e => { e.preventDefault(); close(); });
    const list = element('div', { className: 'sheet' }, 'position:absolute;width:max-content;min-width:180px;max-width:320px;'
        + 'max-height:90vh;overflow:auto;padding:4px;display:flex;flex-direction:column');
    const line = (label, pick, checked) => {
        const row = element('button', { textContent: (checked ? '✓ ' : '') + label, disabled: !pick },
            'all:unset;padding:5px 10px;border-radius:4px;white-space:nowrap;'
            + (pick ? 'cursor:pointer' : 'opacity:.55;cursor:default'));
        if (pick) {
            row.onclick = () => { close(); pick(); };
            row.onpointerenter = () => { row.style.background = 'var(--line)'; };
            row.onpointerleave = () => { row.style.background = ''; };
        }
        list.append(row);
    };
    const rule = () => list.append(element('div', {}, 'height:1px;margin:4px 6px;background:var(--line)'));
    line(param.name);
    line('Reset to default', () => setValue(index, Number(param.default)));
    if (items.length) rule();
    for (const item of items) {
        if (item.separator) rule();
        else if (item.group !== undefined) line(item.group);
        else if (!item.end)
            line(item.label, item.enabled && item.action !== undefined && (() => window.hafen.hostMenuPick(index, item.action)),
                item.checked);
    }
    open.append(list);
    (document.querySelector('main') ?? document.body).append(open); // an exported plugin shows nothing outside it
    const size = list.getBoundingClientRect();
    list.style.left = `${Math.max(4, Math.min(x, innerWidth - size.width - 4))}px`;
    list.style.top = `${Math.max(4, Math.min(y, innerHeight - size.height - 4))}px`;
}
