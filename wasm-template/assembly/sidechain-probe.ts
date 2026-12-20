// sidechain-probe.ts — test fixture for the host's sidechain delivery (tests/engine_test.cpp).
//
// out L = main L + 2 * sidechain L        out R = main R + 2 * sidechain R
// so the test can read back exactly which sidechain samples arrived at which frame, that a mono
// sidechain reached both channels, and that an unrouted sidechain is silence (out == main).
// Not a musical plugin.

const MAX_FRAMES: i32 = 8192;
const MAX_PARAMS: i32 = 64;

const inBuf  = new StaticArray<f32>(MAX_FRAMES * 2);
const outBuf = new StaticArray<f32>(MAX_FRAMES * 2);
const scBuf  = new StaticArray<f32>(MAX_FRAMES * 2);
const params = new StaticArray<f32>(MAX_PARAMS);

export function init(sampleRate: f32, maxFrames: i32, numChannels: i32): void {}

export function process(numFrames: i32): void {
  for (let f = 0; f < numFrames; f++) {
    unchecked(outBuf[f] = inBuf[f] + 2 * scBuf[f]);
    unchecked(outBuf[MAX_FRAMES + f] = inBuf[MAX_FRAMES + f] + 2 * scBuf[MAX_FRAMES + f]);
  }
}

export function getInputPtr(): usize     { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize    { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize    { return changetype<usize>(params); }
export function getNumParams(): i32      { return 0; }
export function getSidechainPtr(): usize { return changetype<usize>(scBuf); }
