# Concert Hall: the gallery's orchestra

Thirty-five plugins: "Concert Orchestra" with every instrument, and one plugin per instrument. They
share one engine (`dsp/engine.ts`) and one window (`gui.html`). `defs.mjs` lists the instruments and
their algorithms.

    node factory/concert/build.mjs              # all 35, into docs/gallery/data
    node factory/concert/build.mjs concert-oboe # one
    node factory/concert/calibrate.mjs          # measure pitch and level again, writes calib.json
    node scripts/build-gallery.mjs              # the catalogue

Every `.vstai` contains the complete source of its own audio code (its `assembly` field).

This folder and the `concert-*.vstai` files are **not all covered by the MIT licence** of the rest
of the repository.

## Which licence a plugin has

| Plugins | Licence |
|---|---|
| Orchestra, Violin, Viola, Cello | AGPL-3.0-only as a whole: they contain the Cremona violin model |
| Double bass, Flute, Piccolo, French horn, Trumpet, Trombone, Bass trombone, Tuba, Guitar, Pizzicato strings, Timpani | Contain a model ported by hand from the Faust physical modelling library: that part is LGPL-2.1-or-later, the rest as below |
| All others | MIT and STK licences, as below |

The Faust library has an exception for code that the Faust compiler generates. These models were
ported by hand, so the exception is not relied on.

## Where the models come from

| Model | From | Copyright | Licence |
|---|---|---|---|
| Cremona violin, viola, cello | [georgi/violin](https://github.com/georgi/violin), found through [sletz/faust-violin](https://github.com/sletz/faust-violin) | the author of georgi/violin; Stéphane Letz (GRAME) | AGPL-3.0-only, see [NOTICE](../plugins/cremona-violin/NOTICE) and [LICENSE](../plugins/cremona-violin/LICENSE) |
| Bowed, Clarinet, BlowHole, Saxofony, Flute, Brass, Plucked, StifKarp, ModalBar, BandedWG, TubeBell, Shakers, BeeThree, VoicForm | [STK](https://github.com/thestk/stk) | 1995-2023 Perry R. Cook and Gary P. Scavone | STK |
| Commuted piano, harpsichord | FAUST-STK, in [Faust](https://github.com/grame-cncm/faust) | Romain Michon | STK-4.3 (same terms as STK) |
| Violin, flute, brass, nylon guitar, djembe | [faustlibraries](https://github.com/grame-cncm/faustlibraries) `physmodels.lib` | GRAME; Romain Michon and others | [LGPL-2.1-or-later](LICENSE-LGPL-2.1.txt) |
| Braids bowed, blown, fluted, struck bell and drum | [Braids](https://github.com/pichenettes/eurorack) | Emilie Gillet | MIT |
| Rings string and modal resonator | [DaisySP](https://github.com/electro-smith/DaisySP), after Rings | Emilie Gillet; 2020 Electrosmith, Corp. | MIT |
| Hammer and string piano | [mathsound](https://github.com/albos-inc/mathsound) | 2026 Albos Inc. | MIT (offered as MIT or Apache-2.0) |
| Formant reed and brass, pipe ranks, formant choir, percussion, kettledrum | written for this folder | | MIT |

All are changed versions: rewritten in AssemblyScript in December 2026, with retuned ranges,
per-note pitch and level correction, and other changes noted in the source.

## MIT licence (Braids, Rings, DaisySP, mathsound, and the parts written here)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## STK licence

The Synthesis ToolKit in C++ (STK), Copyright (c) 1995-2023 Perry R. Cook and Gary P. Scavone

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

Any person wishing to distribute modifications to the Software is asked to send the modifications
to the original developer so that they can be incorporated into the canonical version. This is,
however, not a binding provision of this license.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
