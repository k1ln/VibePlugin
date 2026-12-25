// Does a new module make any sound at its default settings? As src/SilenceProbe.h: about a second
// with noise at an effect's input, or a held middle C for an instrument. True only when we are
// sure it is silent; whatever cannot be judged here counts as not silent.

const frames = 512, blocks = 100, rate = 48000;

export async function silentAtDefaults(wasm, params, isSynth) {
    try {
        const { instance } = await WebAssembly.instantiate(wasm, {});
        const x = instance.exports;
        // A sampler is silent until a sample is loaded.
        if (x.getSamplePtr) return false;
        const native = !!x.hafen_prepare;
        let seed = 12345;
        const noise = () => {
            seed = (seed * 48271) % 2147483647;
            return 0.35 * (seed / 2147483647 * 2 - 1);
        };
        const at = (address, length) => new Float32Array(x.memory.buffer, address >>> 0, length);
        if (native) {
            x.hafen_prepare(rate);
            for (const p of params) x.hafen_set_param(p.index, p.default);
        } else {
            x.init(rate, frames, 2);
            const store = at(x.getParamsPtr(), 64);
            for (const p of params) if (p.index >= 0 && p.index < 64) store[p.index] = p.default;
        }
        let peak = 0;
        for (let block = 0; block < blocks; block++) {
            if (!isSynth)
                for (let channel = 0; channel < 2; channel++) {
                    // Bus 1, the sidechain, first: a module may give both buses one buffer.
                    if (native) {
                        try { at(x.hafen_input(1, channel), frames).fill(0); } catch { /* no sidechain */ }
                    }
                    const input = native ? at(x.hafen_input(0, channel), frames)
                        : at(x.getInputPtr() + channel * 8192 * 4, frames);
                    for (let i = 0; i < frames; i++) input[i] = noise();
                }
            if (isSynth && block === 0) {
                if (native) x.hafen_note_on?.(1, 0, 60, 0.8);
                else x.noteOn?.(60, 261.63, 0.8);
            }
            if (native) x.hafen_process(frames); else x.process(frames);
            for (let channel = 0; channel < 2; channel++) {
                const output = native ? at(x.hafen_output(0, channel), frames) : at(x.getOutputPtr() + channel * 8192 * 4, frames);
                for (const sample of output) {
                    if (!Number.isFinite(sample)) return false;
                    peak = Math.max(peak, Math.abs(sample));
                }
            }
        }
        return peak < 1e-5;
    } catch {
        return false;
    }
}
