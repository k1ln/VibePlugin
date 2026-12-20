# Bottom Lock

Master-bus organiser for the sub range, 20-180 Hz in 16 log-spaced bands. Load `bottom-lock.vstai`
in VibePlugin (Gallery / Open) and put it after the master compressor.

## How to use it with a real sidechain

VibePlugin's effects now have an optional **Sidechain** input (VST3 and Audio Unit; off until you route something to it).

1. Put Bottom Lock on the master bus (or on the bus that carries both the kick and the bass).
2. Route your **kick** to Bottom Lock's Sidechain input in the DAW (Cubase: the plugin's Side-Chain Routing panel; FL Studio: the mixer's sidechain send; Logic: the Side Chain menu).
3. Leave **Sidechain is in the master** on if the kick is also part of the mix that reaches Bottom Lock (the normal case). The plugin then subtracts it, so the Bass, Sub and Other inputs hear the master *without* the kick.
4. On the Routing tab, **Listens to sidechain** says which of the four inputs hear the sidechain (default: only Kick). The level bar shows the sidechain arriving.
5. Draw which bands the Kick owns and which the Bass owns in the matrix; set Morph and the Depth knobs.

What it does with that: the kick ducks the bass in the bands they share, and the kick itself is never ducked by its own trigger.
Tested through the real VST3: with default settings the bass drops 5.9 dB while the sidechain kick plays, returns to 0.0 dB between kicks, and the kick is untouched.

**Limits**

- There is **one** stereo sidechain bus, not four. The Kick/Bass/Sub/Other inputs are four *roles*: each one listens either to the sidechain or to the master minus the sidechain. Two different external stems at the same time (say kick and bass as separate sidechains) are not possible; the bass stem is the master minus the kick.
- With no sidechain routed everything listens to the master, as before: the output is then bit-exact passthrough and only Anchor and Rest Yield do anything.
- Single-input mode (switch every input off *Listens to sidechain*) ducks the master from its own band levels. It works but is a different, less precise tool.
- Not tested in a real DAW yet. DAW sidechain routing for AU in Logic and for the bus in FL Studio is unverified; the JUCE VST3 host test covers the bus negotiation and the audio.

## What it does

1. **Routing** - 4 inputs x 16 bands, weight 0-1 per cell (click-drag, right-click clears). Each input
   has Group A/B, Depth 0-24 dB, Attack, Release, Sensitivity, Match (Stems tab).
2. **Stem-difference ducking** - `out = master + sum((gain - 1) x weight x band stem)`. Bit-exact
   passthrough when nothing triggers (tested).
3. **Morph -1..+1** - +1 group A ducks B, -1 B ducks A, 0 balanced. Automatable.
4. **Anchor** - slow rider on the bottom N bands (default 8, i.e. 20-60 Hz). Holds their RMS level at
   *Target* by at most +-*Range* dB (0-3), moving with time constant *Time* (100-2000 ms).
   *Learn* listens for 1.5 s and writes the measured level into Target (ignored if it heard silence).
   *Freeze below* stops the rider dead when the bottom level drops below that threshold, so it does not
   pump up into the noise floor. Switching Anchor off relaxes to unity within ~0.4 s and is bit-exact again.
5. **Rest Yield** - the low content nothing else claims steps aside. Per-band depth (0-24 dB, drawn on
   the Rest Yield tab) is applied while the stems are working (*Follows stems*) and while the Anchor is
   boosting (*Follows anchor*), with its own *Release*. Anchored bands and bands a stem is
   currently working in are never ducked.

The Routing tab shows the sidechain level and per-band gain reduction (stems and Rest Yield).

## Behaviour notes

- The Anchor is `out = master + (g - 1) x lowpass(master)`, which is exactly transparent at 0 dB but
  has the low-pass phase near its edge: a +3 dB ride gives +2.6 dB at 25 Hz and a -3 dB ride -2.1 dB.
  Well below the band edge you get the full set gain.
- Zero latency, no FFT, no allocation in the audio path.

## Parameters (fixed pool of 64, indices unchanged from the first step)

| Index | What |
|---|---|
| 0 | Morph |
| 1-24 | per input (Kick/Bass/Sub/Other): Group, Depth, Attack, Release, Sensitivity, Match |
| 25-31 | Anchor: On, Target dB, Range dB, Time ms, Learn, Freeze dB, Bands |
| 32-47 | routing matrix, 4 cells x 6 bits per value |
| 48-51 | Rest Yield depth per band, 4 bands x 6 bits per value (0-63 = 0-24 dB) |
| 52-55 | Rest Yield: On, Follows stems, Follows anchor, Release ms |
| 56 | Sidechain routing mask: bits 0-3 = Kick/Bass/Sub/Other listens to the sidechain, bit 4 = the sidechain is part of the master (default 17) |
| 57, 58 | readouts written by the DSP: anchor level dB, anchor gain dB |
| 59-62 | readouts written by the DSP: per-band gain reduction |
| 63 | reserved |

The meters and Learn need a host that lets the GUI read parameters the DSP wrote (as the existing
gain-reduction meters already do). If it does not, the meters stay at rest and Learn will not update the knob.

## Tests

```
node compiler/asc-driver.mjs factory/plugins/bottom-lock/assembly.ts /tmp/bl.wasm
node factory/plugins/bottom-lock/test.mjs /tmp/bl.wasm        # behaviour checks incl. the sidechain
node factory/tools/wasm-runner.mjs /tmp/bl.wasm --params factory/plugins/bottom-lock/spec.json
node factory/tools/pack-vstai.mjs factory/plugins/bottom-lock/spec.json   # rebuilds bottom-lock.vstai
```
Real VST3 (JUCE host, no install): `scripts/test-sidechain.sh factory/plugins/bottom-lock/bottom-lock.vstai`.

(`pack-vstai` also writes a copy into `docs/gallery/data/`; delete it if the plugin should stay private.)
