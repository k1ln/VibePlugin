# Cremona Violin

A violin computed from a physical model, and Tartini's "Devil's Trill" sonata for it to play (about sixteen
minutes, with two more violins and a cello).
**AGPL-3.0-only** (see NOTICE and LICENSE), unlike the rest of this repository.

| File | |
| --- | --- |
| model.ts | four strings, bow, body, hall |
| sequencer.ts | a text score and the recorded player's gestures, into timed events |
| score.ts | the sonata: the solo violin |
| accomp.ts | the other parts: violin II, violin III, cello |
| arrange.mjs | tempos and repeats: score.ts and accomp.ts into playing order |
| midi.mjs | the sonata as MIDI files, in docs/gallery/midi/ |
| take.ts | the recorded gestures |
| plugin.ts | the VibePlugin interface: keys, knobs, playback |
| gui.html | the window |
| assembly.ts | the five .ts files joined, made by build.mjs: do not edit |

    node factory/plugins/cremona-violin/build.mjs      # assembly.ts, the .vstai, the gallery copy
    node factory/plugins/cremona-violin/midi.mjs       # after a change to a score
    node scripts/build-gallery.mjs

## Several voices, several instruments

One copy of the plugin plays up to eight voices (the Voices parameter; 1 gives a single violin that slurs
from key to key). The Instrument parameter makes it a violin, a viola or a cello. Viola and cello are the
violin model tuned lower: they are not modelled as instruments of their own.

The gallery's MIDI player gives every track its own instrument, so one copy plays all four parts of the
sonata. It passes this in the note id: key | part << 7 | instrument << 11 (1 violin, 2 viola, 3 cello).
A DAW sends a key only: put one copy on each MIDI track and set Instrument.

parity.mjs plays the same keys and scores on the original JavaScript model and on the built wasm and
compares the samples:

    node factory/plugins/cremona-violin/parity.mjs <index.html of georgi/violin> <plugin.wasm>

The score was read by eye from a scan. It takes the repeats of the edition, plays grace-note groups as
short trills and simplifies some ornaments. Tartini wrote for violin and bass: the parts for violin II,
violin III and cello are an arrangement made for this plugin from Alard's piano accompaniment.
Corrections are welcome.
