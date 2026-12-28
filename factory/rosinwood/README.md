# Rosinwood Violin

A violin computed in real time from a physical model. No samples are played: the recordings in `audio/`
are only used to fit the model's numbers.

## The model

| Part | What it is |
| --- | --- |
| String | Modal: stiff, lossy, up to 110 transverse and 8 torsional modes per string, each an exactly solved oscillator. A second plane of motion for plucked and struck notes. |
| Bow | Point contact with rosin friction that falls as the contact warms. Solved in closed form each step. Force is set relative to the playable (Schelleng) range. |
| Player | Bow speed, force and contact point per style and dynamic; vibrato; corrects its own pitch by timing the stick-slip cycles. |
| Body | 56 resonances plus high- and low-pass, fitted per violin. Small four-line room. |

Two violins, fitted separately: **A** (`audio/Strings/Solo Violin`) and **B** (`audio/Strings_2/violin`).

17 styles (Style control, or keys C1 to E2). Mod wheel or breath moves **piano to forte** continuously, also
on a held note. Expression (CC 11) is volume, aftertouch is vibrato depth.

## Build and test

    node factory/rosinwood/pack.mjs               # rosinwood-violin.vstai (+ test.html) and the gallery copy
    python3 factory/rosinwood/tests/behaviour.py  # pitch, every style, every control, silence after release
    python3 factory/rosinwood/tests/dynamics.py   # piano -> forte -> piano on a held note
    python3 factory/rosinwood/tests/body_match.py # the fitter's filter equals the engine's
    node factory/rosinwood/tests/speed.mjs        # CPU load
    node factory/rosinwood/tests/demo.mjs         # demo/*.wav
    python3 factory/rosinwood/fit/compare.py      # demo/real-then-model/*.wav

## Fitting

    python3 factory/rosinwood/fit/survey.py       # analyse the recordings (once)
    factory/rosinwood/fit/round.sh 45             # body, playing styles, body again (over an hour)
    python3 factory/rosinwood/fit/levels.py       # loudness, always last
    python3 factory/rosinwood/fit/evaluate.py     # scores
    python3 factory/rosinwood/fit/ceiling.py      # what real takes and a sawtooth score

`fit/model.json` holds every fitted number; `fit/tables.py` turns it into `dsp/tables.ts`. `levels.py` adds
loudness trims on top, so run it on an un-levelled model (a fresh fit), not twice in a row.
Needs numpy, scipy, torch, Pillow (plots only) and ffmpeg.

## The score

Both signals are brought to the same K-weighted loudness, turned into 64-band loudness patterns, and
compared: `100 * (1 - sum|real - model| / sum(real + model))`. **Match** does it frame by frame, **tone** on
the average spectrum.

The formula was fixed before fitting. Changed afterwards: onset trimming (-30 dB, -20 dB for plucked and
struck notes, applied to both signals), and a bug where very quiet renders were normalised wrongly.
`with hiss` adds each recording's own background noise to the model's render; headline figures do not use it.
The playing styles fitted last (pizzicato, snap pizz, col legno battuto) were fitted with it.

## Results (27 December 2026)

Held-out pitches (never fitted, violin B only): **match 73.9, tone 83.7**. All fitted pitches: 75.7 / 85.2.

| Style | Model match / tone | Two real takes | Sawtooth |
| --- | --- | --- | --- |
| Sustain B (held out) | 74.0 / 84.5 | 77.1 / 92.7 | 65.6 / 74.1 |
| Molto vibrato B (held out) | 81.9 / 89.0 | 81.0 / 90.1 | 75.1 / 79.6 |
| Spiccato B (held out) | 73.7 / 81.4 | 73.1 / 83.8 | 60.6 / 75.9 |
| Martele B (held out) | 72.0 / 86.5 | 85.2 / 93.5 | 74.9 / 81.6 |
| Spiccato A | 77.2 / 86.1 | 85.0 / 89.7 | 61.5 / 78.3 |
| Pizzicato A | 71.0 / 83.0 | 91.6 / 93.4 | 43.2 / 61.3 |
| Col legno battuto B (held out) | 56.6 / 77.4 | 79.2 / 81.3 | 44.8 / 75.7 |

Full tables: `fit/evaluate.py`, `fit/ceiling.py`. A 95 % match was the goal and is **not** reached.

## Limits

- Violin A has no held-out pitches (its recordings skip the ones held out), so its scores are for fitted notes.
- Viola, cello and bass are not done.
- No sympathetic resonance of the unused strings.
- Plucked notes are the weakest: the decay of a real pluck differs note by note with the body, which the
  model does not do yet. Coupling each partial's damping to the body response is the next thing to try.
- Checked by measurement only: not listened to, and not loaded in a DAW.
