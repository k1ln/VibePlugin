# Rosewood

A violin and a string orchestra computed in real time from physics. No samples are played: each string is a set of vibrating modes, each bow
sticks and slips on it, and each player has a hand of their own.

**[Listen and download](https://k1ln.github.io/Rosewood/)** · [all releases](https://github.com/k1ln/Rosewood/releases) · play in the browser: [Rosewood Strings](https://k1ln.github.io/VibePlugin/gallery/play.html?id=rosewood-strings), [Rosewood Violin](https://k1ln.github.io/VibePlugin/gallery/play.html?id=rosewood-violin)

VST3, Audio Unit, CLAP, LV2 and a stand-alone app, for macOS, Windows and Linux.

| | |
|---|---|
| ![Rosewood Violin](docs/gallery/shots/rosewood-violin.jpg) | ![Rosewood Strings](docs/gallery/shots/rosewood-strings.jpg) |
| **Rosewood Violin**: one violin, 17 ways of playing, from pianissimo to fortissimo on a held note | **Rosewood Strings**: a solo violin, 15 violins in two sections, 5 violas, 4 cellos, 2 basses, and single chairs for chamber music |

## Pieces

MIDI files for Rosewood Strings in `docs/gallery/midi`, all of them playable in the browser:

- **Vivaldi, Summer**, the whole concerto for solo violin and strings
- **Tartini, Devil's Trill Sonata**, from the Paris print of 1798, and an older arrangement for three violins and cello
- **Bach, Air**, complete, for three violins and cello

"Human touch" on that page bends tempo and loudness the way soloists do; a small network learnt it from recordings (`factory/human`).

## Build

Needs Node 20 or newer; the measuring tools also need Python with numpy and scipy.

    npm install
    npm run build     # -> docs/gallery/data/rosewood-violin.vstai and rosewood-strings.vstai
    npm test

A `.vstai` file opens in [VibePlugin](https://github.com/k1ln/VibePlugin), which also exports it as a plugin of its own. The VST3, AU, CLAP, LV2 and app downloads are built with [Klanghafen](https://github.com/k1ln/Klanghafen).
How the model works, what it was measured against and where it still falls short: [factory/rosewood/README.md](factory/rosewood/README.md).

## Where it lives

The source is kept in the VibePlugin repository (`factory/rosinwood`, `factory/human`) and copied here by its `scripts/rosewood-repo.mjs`.
Please send changes there.

## Licences

The code is under the MIT licence (`LICENSE`). Fonts: SIL OFL (`factory/rosewood/fonts`). The scores of Vivaldi and Bach were typeset for the
Mutopia Project and are under CC BY-SA 4.0, as are the MIDI files made from them; the Devil's Trill of 1798 was read from a print in the public domain.
The recordings the model was fitted to are not part of this repository.
