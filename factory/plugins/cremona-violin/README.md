# Cremona Violin

A violin computed from a physical model, and Tartini's "Devil's Trill" sonata for it to play (about eighteen
minutes, with two more violins and a cello).
**AGPL-3.0-only** (see NOTICE and LICENSE), unlike the rest of this repository.

| File | |
| --- | --- |
| model.ts | four strings, bow, body, hall |
| sequencer.ts | a text score and the recorded player's gestures, into timed events |
| score.ts | the sonata: the solo violin |
| accomp.ts | the other parts: violin II, violin III, cello |
| arrange.mjs | score.ts and accomp.ts into playing order, with the repeats and the interpretation |
| expression.json | tempo and loudness, beat by beat, from a recording |
| measure.py, notes.mjs | make expression.json |
| midi.mjs | the sonata as MIDI files, in docs/gallery/midi/ |
| take.ts | the recorded gestures |
| plugin.ts | the VibePlugin interface: keys, knobs, playback |
| gui.html | the window |
| assembly.ts | the five .ts files joined, made by build.mjs: do not edit |

    node factory/plugins/cremona-violin/build.mjs      # assembly.ts, the .vstai, the gallery copy
    node factory/plugins/cremona-violin/midi.mjs       # after a change to a score or to the expression
    node scripts/build-gallery.mjs

## Tempo, loudness and expression

The tempo and the loudness of the whole follow Alfredo Campoli (violin) and Eric Gritton (piano), 1949:
https://archive.org/details/tartini-violin-sonata-the-devils-trill-alfredo-campoli-dvg

measure.py lays the score onto that recording and reads off the time and level of every beat. Only those two
curves are kept: no audio and no notes of the recording are in this plugin. The alignment is automatic and
was not checked by ear. The recording plays Kreisler's version with a cadenza and without repeats; the
cadenza is left out, and a repeat is played as the first time, a little softer.

    python3 factory/plugins/cremona-violin/measure.py <recording.wav>    # needs numpy and librosa

A recording of a violin and a piano does not say how loud each of four string lines should be. That is
written by rule in arrange.mjs: each line has its place in the balance, follows its own melody, the beat,
phrase ends and dissonances against the cello, comes forward while the solo rests or holds, and swells
its long notes. In the score text a swell is "%where:how much" after a note. In the MIDI files the note
level is the velocity and the swell is expression (CC 11, 100 = as struck), which the gallery's player hands
to the plugin part by part (partControl). In a DAW, CC 11 works on the copy that receives it.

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
