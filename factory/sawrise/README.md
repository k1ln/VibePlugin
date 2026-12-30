# Sawrise

A trance supersaw synth. Every supersaw is a bar around the note played: its place is the detune, its height the loudness, the shape under it the oscillator type.

```sh
factory/sawrise/tests/all.sh            # build + every check (about 20 s)
node factory/sawrise/build.mjs --pack   # + sawrise.vstai here and in docs/gallery/data, MIDI files in docs/gallery/midi/trance
```

| | |
|---|---|
| **Placing** | Up to 41 supersaws, 1-9 oscillators in each (at most 205 oscillators a note). *Individual*: every bar on its own. *Gradual*: hold any bar and all of them spread (up to 2 semitones, every gap growing) or get louder and softer together; Curve and Falloff shape the fan; the default curve is the JP-8000's spacing as measured by Adam Szabo. *By note*: bars snap to semitones |
| **On the graph** | Drag a bar (Shift = fine), drag the light handle on its top for its volume alone (in Gradual: of the pair, left and right together; Alt = one saw), double-click an empty place to add one, double-click a bar to remove it, click the shape for the oscillator type. The scale of each mode is fixed: more detune is always further apart. The wave behind the bars is the sum of these supersaws |
| **Oscillators** | Saw, square, pulse, triangle, sine (band-limited wavetables, three per octave) and a raw saw with the aliasing of the first digital supersaws; sub and noise |
| **Filters** | Two in series, per voice: ladder low-pass 24, low-pass 12, acid, high-pass 24/12, band-pass, notch, comb, vowel. ADSR (its release is the amplifier's), key follow, LFO, mod wheel |
| **Effects** | Overdrive, distortion (hard clip, fold, crush, fuzz; 2x oversampled), chorus, 16-step trance gate, pump, ping-pong delay in note values, reverb |
| **Pump, wobble, dive** | Pump from one bar to 1/16. Wobble: a synced LFO (or free) with seven shapes on cutoff, volume, drive or growl; *Dubstep* and five more rhythms change speed on every beat of two bars. Dive: each note falls from up to four octaves above |
| **Growl** | A wobble target: everything above 130 Hz is folded and sent through a mouth (oo-oh-ah-ee) that opens with the wobble; the bass stays clean. Six two-bar rhythms (`PATTERNS` in `params.mjs`), or *Your own*: click or drag a beat in the wobble graph to hold it open or give it 1, 2, 3, 4, 6 or 8 wobbles |
| **Dubstep mode** | A switch and a dial (one automatable parameter) that add wobble, growl, sub, drive, glue and mono bass to the loaded sound without changing its settings |
| **Hardcore** | A wobble target: the sound swells into heavy overdrive, two resonances sweep through it and it is clipped; everything below 110 Hz stays clean. What a new wobble, a drop and dubstep mode use |
| **Build-up** | One control from 0 to 1 (automate it: back to 0 from above a half is the drop) or the button, 1-32 bars. *Edit* sets pitch, curve, snare roll (light speed ends in 256ths), stutter, filter, noise, siren, reverb, distortion, width and the silence before the drop (`BUILD` in `params.mjs`) |
| **Drop** | Dubstep, Trance (four to the floor, pump), Drum & bass, Trap (808s), Tape stop, Fake-out, Scream (no boom: a clipped wall of FM saws for a bar), Waves (eight steps of your choice: wobble, boom, growl, scream, stutter, dive, silence). Drop length, boom length and pitch, drum volume and scream height can be set. The drums and the wobble come with the button only, not with automation |
| **Layer 2** | Five oscillators a note with their own type, octave, low-pass and decay |
| **Finish** | Drift for each supersaw, delay and reverb that duck while you play, three-band glue, mono bass below a frequency |
| **Tunes** | Eleven built in (`tunes.mjs`) with kick and hat; Lead, Chords, Bass and Kick can be switched off. Any MIDI file can be opened or dropped in. The engine plays them, sample-accurately |

**Files:** `params.mjs` (the controls), `pack.js` (how they share the 63 host parameters; what shares one cannot be automated by the DAW on its own), `presets.mjs`, `tunes.mjs`, `dsp/`, `gui/`, `tests/`. `build/`, `gui.html`, `spec.json` and `midi/` are written by `build.mjs`.

**How the panel talks to the tune player:** the host only passes keys 0-127, so a command is key 0 with a "velocity" above 1 (see `dsp/tune.ts`). No keyboard can send that.

**Tunes and copyright:** the classics are by composers whose rights have expired, in arrangements made for Sawrise; the others are originals. Trance hits are not included, because this gallery is public and their melodies are protected.

Fonts: League Gothic and Barlow Semi Condensed, SIL Open Font License (`gui/licenses`).
