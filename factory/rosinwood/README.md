# Rosewood Violin

A violin computed in real time from a physical model. No samples are played: the recordings in `audio/`
are only used to fit the model's numbers.

## The model

| Part | What it is |
| --- | --- |
| String | Modal: stiff, lossy, up to 110 transverse and 8 torsional modes per string, each an exactly solved oscillator. A second plane of motion for plucked and struck notes. |
| Bow | Point contact with rosin friction that falls as the contact warms. Solved in closed form each step. Force is set relative to the playable (Schelleng) range. |
| Player | Bow speed, force and contact point per style and dynamic; vibrato; corrects its own pitch by timing the stick-slip cycles. |
| Start of a note | The string begins in its bowed motion, but faintly, and swells as the bow gains speed (**Bow start**, 5 ms to 0.6 s). A separate stroke dips before it grows, a slurred note hardly does, and quick notes get quick strokes. **Bite** is the bow's own sound at the start: full after a rest, less when notes follow on (**On later notes**). |
| Scratch, Bite | No sound has bow noise: both knobs stand at 0, in every preset. Turned up they add friction grain and hair noise. *Sul ponticello* and harmonics keep a little unevenness in the friction itself, or the string would not start. |
| Body | 56 resonances plus high- and low-pass, fitted per violin. Violin A has one set per stereo side, as its recordings are very wide; **Width** narrows it, and adding both sides to mono cancels no more than the recordings do. |
| Wood grain | 120 narrow resonances per side (`fit/wood.py`), and with vibrato a separate slow swell of each overtone, energy-neutral. In the recordings vibrato moves every overtone 3 to 6 dB by itself, and notes without vibrato stand nearly still; a model without this sounds digital (`fit/alive.py`). **Grain** sets the resonances. |
| Tone corrections | Treble above 3 kHz per string and a cut near 190 / 225 Hz, both set against the solo samples (`fit/strings.py`, `fit/harmonics.py`). |
| Hall | Eight delay lines; low tones last longer than high ones. **Hall**, **Length** and **Damping**; the default level is set so that an old note dies under the next as fast as on a real solo violin (`fit/clear.py`), and the bow leaves the old string at once when another note follows. |
| Evenness | A level correction per violin and semitone, so that the body's quiet notes do not drop out. |

Two violins, fitted separately: **A** (`audio/Strings/Solo Violin`) and **B** (`audio/Strings_2/violin`).

17 styles (Style control, or keys C1 to E2). Mod wheel or breath moves **piano to forte** continuously, also
on a held note. Expression (CC 11) is volume, aftertouch is vibrato depth.

## Build and test

    node factory/rosinwood/pack.mjs               # rosewood-violin.vstai (+ test.html) and the gallery copy
    python3 factory/rosinwood/tests/behaviour.py  # pitch, every style, every control, silence after release
    python3 factory/rosinwood/tests/dynamics.py   # piano -> forte -> piano on a held note
    node factory/rosinwood/tests/playing.mjs      # notes start softly, fast notes are heard, none dies, no two alike
    node factory/rosinwood/tests/params.mjs       # spec.json, engine and panel have the same controls
    python3 factory/rosinwood/tests/body_match.py # the fitter's filter equals the engine's
    node factory/rosinwood/tests/speed.mjs        # CPU load
    node factory/rosinwood/tests/demo.mjs         # demo/*.wav
    python3 factory/rosinwood/fit/phrases.py      # note starts and joins against the recorded phrases
    python3 factory/rosinwood/fit/everything.py   # every recording in audio/, and what is different
    python3 factory/rosinwood/fit/noise.py        # bow noise and ring-out against the recordings
    python3 factory/rosinwood/summer.py --play    # the listening benchmark: Vivaldi, Summer, Presto (MIDI and wav)
    python3 factory/rosinwood/versus.py REC MID   # one real violin alone, then the model with the same timing (sources in the file)
    python3 factory/rosinwood/fit/solo.py REC MID # the same comparison in numbers
    python3 factory/rosinwood/cremona.py DIR REC MID # beside Cremona in Faust and a real violin, to hear and in numbers
    python3 factory/rosinwood/fit/clear.py REC MID [DIR] # how clearly notes stand apart
    python3 factory/rosinwood/fit/sharp.py REC MID # pitch and brightness against real violins
    python3 factory/rosinwood/fonts/build.py DIR  # the panel's embedded fonts (SIL OFL, see fonts/)
    python3 factory/rosinwood/fit/compare.py      # demo/real-then-model/*.wav

## Fitting

    python3 factory/rosinwood/fit/survey.py       # analyse the recordings (once)
    factory/rosinwood/fit/round.sh 45             # body, playing styles, body again (over an hour)
    python3 factory/rosinwood/fit/levels.py       # loudness per style, after fitting
    python3 factory/rosinwood/fit/evenness.py     # level per pitch, then: node factory/rosinwood/build.mjs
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
Scoring uses the slow note starts of the recorded players (`labAsRecorded`), and none of the plugin's
random differences between notes. Violin A is compared in stereo, by the power of both channels: adding them to mono
first, as was done until 29 December, cancels up to 9 dB of single harmonics and taught the model a thin sound.
`with hiss` adds each recording's own background noise to the model's render; headline figures do not use it.
The playing styles fitted last (pizzicato, snap pizz, col legno battuto) were fitted with it.

## Results (29 December 2026)

Held-out pitches (never fitted, violin B only): **match 72.6, tone 83.3**. All fitted pitches: 75.0 / 84.8.
The table is from the build before the new hall, scratch and wood grain; single styles have moved by up to 3 points since
(col legno battuto and pizzicato down, spiccato A up).

| Style | Model match / tone | Two real takes | Sawtooth |
| --- | --- | --- | --- |
| Sustain A | 84.3 / 89.9 | - | - |
| Sustain B (held out) | 74.0 / 84.5 | 77.1 / 92.7 | 65.6 / 74.1 |
| Molto vibrato B (held out) | 81.9 / 89.0 | 81.0 / 90.1 | 75.1 / 79.6 |
| Spiccato B (held out) | 73.7 / 81.4 | 73.1 / 83.8 | 60.6 / 75.9 |
| Martele B (held out) | 72.0 / 86.5 | 85.2 / 93.5 | 74.9 / 81.6 |
| Spiccato A | 78.6 / 86.9 | 87.0 / 90.5 | 61.8 / 78.4 |
| Pizzicato A | 71.1 / 82.7 | 92.0 / 93.6 | 44.8 / 62.6 |
| Col legno battuto B (held out) | 56.6 / 77.4 | 79.2 / 81.3 | 44.8 / 75.7 |

Full tables: `fit/evaluate.py`, `fit/ceiling.py`. A 95 % match was the goal and is **not** reached.

Bow noise at Scratch 0 dB sits below the recorded held notes (`TAME` in `dsp/violin.ts`; the user found it too loud).

Against a real solo violin (Bach) the energy per band is off by 4.0 dB for Cremona in Faust, 4.1 for violin A and
4.2 for violin B (`cremona.py`; other instrument and room, so a rough guide only).

## Limits

- Violin A has no held-out pitches (its recordings skip the ones held out), so its scores are for fitted notes.
- Viola, cello and bass are not done.
- No sympathetic resonance of the unused strings.
- Plucked notes are the weakest: the decay of a real pluck differs note by note with the body, which the
  model does not do yet. Coupling each partial's damping to the body response is the next thing to try.
- Separate slow strokes dip about 5 dB at the bow change, the recorded ones about 10.
- Sul ponticello and natural harmonics often do not settle into a clean one-slip bow motion.
- Against a real solo violin (Bach, another instrument and room) overtones still move less in quick notes, and violin B is duller above 2 kHz.
- No free recording of the Vivaldi solo part without orchestra was found; never tune against the orchestra.
- Checked by measurement only: not listened to, and not loaded in a DAW.

## No two strokes alike

`fit/lifelike.py` compares repeated notes of a violinist playing alone (Bach, Allemanda and Gigue) with the model's.
The same note played again differed by about 4 dB per overtone and 7 cents there, 2 to 3 dB between takes of the
samples, but only 0.7 dB and 1.5 cents in the model: the machine-like part of quick passages. Every stroke now has its
own colour, drift and pitch (`LIFE` in `dsp/violin.ts`, scaled by Variation; off while fitting): about 3 dB and 6 cents.
Quick strokes crest and ease off, the open G has no vibrato and rings on, and the bow is lifted at the end of a long note.
Still short of the recordings: how much the colour moves within one note (about 1.5 dB against 3; for the quick notes of
the Gigue part of the difference is its hall and inexact note cuts).

`versus.py <recording> <score.mid> fast 120 80,90,100` writes the Gigue comparison; a voice says which part is real and which is the plugin. Only recordings of a violin alone are used.
The slow-start test averages three random seeds; its limit is unchanged.

## The four strings and the weight of the bow

Every note goes to the highest string it can be played on. When the bow crosses to another string, the one it leaves rings
on, an open string longest; a new note on that string stops it. **String ring** scales this. In legato mode the finger stays
on its string for up to seven semitones above the open one and the bow crosses beyond that. `fit/ringing.py` measures it on
the solo Bach (150 ms after the change a crossed string is 4 to 7 dB louder than a refingered one), `tests/strings.mjs` tests the rule.

**The violin alone.** `fit/overtones.py` compares it overtone by overtone with twelve solo recordings. A hard ridge at 2.4 to 3.4 kHz made the E string squeak in Rosewood
Strings (fourth overtone of E5 8 dB too loud); `LONE` in `dsp/ensemble.ts` takes it away.

**Vibrato.** `fit/vibrato.py` finds the swing of the pitch in every note of a recording. Ten soloists playing alone (some 3000 notes): vibrato on 80 to 95 % of the
stopped notes longer than 0.3 s, 12 to 22 cents to either side, 6.6 to 7.4 times a second, there from the first moment and widest before the middle of the
note; hardly any below 0.2 s, about half on notes that can be played on an open string, wider high up. Three cellists: 9 to 10 cents, 6 a second. `hand()` in
When a note is vibrated is decided by the rule in `hand()`. A small network that learnt it from soloists was tried in its place (`factory/human/README.md`);
the user preferred the rule. **Vibrato** scales the width (0 = off), **speed** the speed, **How often** (50 in Strings, 28 in the violin) runs from 0 never
over the rule in the middle to 1 on every note. The end of a sentence gets no special treatment, and soloists give it none either (`../human/phrase_check.py`).

**A chord is one hand and one bow** (`TOGETHER` in `dsp/violin.ts`): strings that one player sounds together share the
bow arm and the vibrato, and their tuning errors are small. On a held note the ear corrects the
tuning within a third of a second and the arm calms. What made held chords swell slowly was mostly the tuning between the players.
Judge this only over many dice, one rendering says little (four long Tartini chords, eight dice each: `../human/steady_check.py` has the ruler).

**Loudness.** Single notes that the wood made up to 7 dB louder than their neighbours (A4 and B flat 4 most of all) are taken back to within 1.5 dB for the
violin and for everybody who sits alone (`fit/chairs.mjs`, `fit/chairs.py`: `CHAIR_EVEN`, `VIOLIN_EVEN`; measure again after changing the wood or the warmth).
The single violins II and III play as loud as the soloist at the same strength, so a solo with a higher velocity leads. What would still go over the top is
turned down by a limiter that looks 1.5 ms ahead (`Limiter`); the wave is never bent.

In Rosewood Strings every player's hand is their own: within a section each differs a little, and the single violins II and III and the single viola are
slower and narrower than the soloist (`ONE_RATE`, `ONE_DEPTH`). **Vibrato of each player** in the panel sets width and speed for each of the ten sections and
single players (`tests/hands.mjs`: a knob changes its own player and nobody else).

**Clear quick notes.** In a run or a trill the hall fills the gaps: a low trill stood out from its own echo by 6 dB, by 10 without the hall. Quick notes
now send less into it (`intoHall()`), each instrument for itself; slow ones as much as before.

**Swing.** A violinist leans into each stroke, lets it swell and gives way: 8 to 10 dB within a note of a quarter to half a second, where the model
moved by 4 to 6 (`fit/swing.py`, the same notes at the same times). Each stroke now has such an arc, as long as the note before it, never twice
the same, none in very quick notes. Only loudness: the colour does not follow it in the recordings either. Knob **Swing**, 0 = as before.
`fit/reverb.py` measures how much room a recording has, `versus.py` and `versus3.py` make the listening files (`KNOBS`, `ROOM`).

The bow presses with 0.65 of the recorded players' weight, less in quick notes (`LIGHT`), and a light bow now also softens the
tone (`ROUND`). Against the solo Bach the low notes of violin A went from 4.6 to about 2.8 dB off, the middle ones from 4.8 to 3.3;
the high ones are about 0.7 dB further off (3.3) and about 2.5 dB short of treble. The match score plays the recorded pressure and does not see this.

## What rings when the bow is off

In the recorded plucks and short strokes the violin still sounds after half a second; the model used to be silent by then
(`fit/resonance.py`: overtones at 450 ms -26 dB recorded, -70 before, -31 now). Three parts: the bow is lifted off the moving
string instead of braking it, so the string swings on; `Resonance`, 48 modes of the wood (T60 about 0.55 s at 400 Hz);
`Sympathy`, the open strings that nobody plays, driven through the bridge and silent while played. **Resonance** sets the last two,
**String ring** the first. The wood is still 5 to 10 dB short of the recordings from 0.45 s on (part of that is their room).

## One violin among many (and only one in the plugin)

The plugin is violin A only; its panel, controls and presets no longer know a second one. The engine keeps violin B behind
`labViolin` because all recordings that were kept out of the fitting are of it: the held-out score is measured there.

`fit/many.py` finds the notes in thirteen recordings of violinists playing alone (Bach, Paganini, Pisendel, Khandoshkin;
public domain or Creative Commons, not part of this repository) and in the model, and puts them side by side. With every player
the colour shifts within a note (2.5 to 5.8 dB), and violin A had too much at 830 Hz and too little at 370 Hz and, high up, at 2 to 4 kHz.
Now: the same note repeated differs by 5 dB and 6 cents (players 5 and 7.7), tone within the players' range in most bands.
Still short: colour shifts within a note (about 2.4 dB against 3.8), level within long notes (1.7 against 3.1), sound between the overtones
(6 to 8 dB; the two dry studio recordings are as clean as the model, so much of it is room).

## Clean starts

A trained player's bow does not scratch. `fit/starts.py` compares how quick notes begin with twelve solo recordings: the tone and its
overtones grow together over some 40 ms, while the model started at full brightness and, on the low strings, with a string swinging unevenly.
Bow noise and bite are now far lower at the same knob settings (`TAME`, `BITE`), and the treble comes in with the bow's speed.
**Scratch** and **Bite** turned up bring the rough start back; both stand at 0.

The first recording used for quick notes (a Gigue on Wikimedia Commons) was a third of a semitone flat and did not follow the score it was
aligned to; comparisons made with it, among them the Gigue figures above, are not reliable. It is replaced by Sergey Dolgunov's (see `versus.py`).

## Rosewood Strings

A string orchestra on the same engine (`dsp/ensemble.ts` in place of `dsp/plugin.ts`): a solo violin, 8 first and 7 second violins, 5 violas,
4 cellos, 2 basses, and four single chairs for chamber music. Every player is computed: own strings, bow, seat, tuning, vibrato and timing.

- **Families.** Violas, cellos and basses are not the violin transposed: open strings, length, tension and body size are their own. What is
  still missing in tone is a correction in half-octave steps fitted to recorded sections (`fit/section.py --fit`; violins, violas, cellos, and one bass).
- **Orchestra check.** `fit/orchestra_check.py <recording> <render>` lines the Presto up with a real orchestra and compares tone, loudness, width and
  how clearly notes stand apart. This is the only place where an orchestra recording is a reference.
- **Human touch.** A slider of the web player (`docs/gallery/human.js`), for any MIDI file: only tempo and loudness, by rules read from the melody
  (phrases, climax, endings, leaning on bar starts and peaks, trills that gather speed). 0 is the file as written. The sizes come from `fit/timing.py`, which
  aligns recordings of solo violinists with their score: they bend time in the same places (correlation 0.8), so it is not noise. `record.py` uses the same module.
  It cannot be a knob of the plugin in a DAW: bending tempo needs the notes that are still to come. Pink noise on bow and tone was tried and thrown out.
- **Note to note.** A key pressed while another is down waits 25 ms: if the first is let go it is a slur under one bow, otherwise a double stop. `fit/onset.py` and `fit/shape.py` compare how notes start, run and join with real players.
- **Overtones that open up.** `HILL` in `dsp/violin.ts`: the bridge's favoured band around 2 to 3 kHz grows with loudness, through a long note and with the vibrato; the **Brilliance** knob sets how much. Checked with `fit/bright.py` and `fit/many.py`.
- **The cello alone.** The single cello has a voice of its own (`SOLO_*` in `dsp/ensemble.ts`), fitted to a real solo cello on every note from C2 to C6: `python3 factory/rosinwood/fit/cello.py`.
- **Pieces.** `summer_whole.py <folder with the Mutopia score>` makes the whole of Vivaldi's Summer, `air.py` Bach's Air for three violins and cello. `orchestra.py <summer-score-2.mid>` makes the full Summer Presto from the Mutopia score. `tartini1798.py` plays Tartini's Devil's Trill from the Paris print of 1798 (`tartini1798.txt`), `tartini.py` the older four-part arrangement. The gallery also has Tartini's Devil's Trill,
  one player to a part. `record.py` records both.
- **Parts.** In the web gallery a MIDI part finds its section by name (`strings-parts.json`). In a DAW choose the section on the panel, one track each.
- **Tests.** `node factory/rosinwood/tests/ensemble.mjs`. Load: about 30 % of one core with everybody playing (Apple silicon); **Players** lowers it.
- **Still off.** Against the orchestra recording: 2 to 6 dB less at 4 kHz in most tutti, solo notes stand apart less, and low basses are stronger.

## The benchmark: Vivaldi's Summer against a real orchestra

`python3 fit/real_summer.py <recording>` lets the plugin play the Presto with the tempo and loudness of a real performance and
writes real, then plugin, with spoken labels (`SAMPLES=1` adds recorded section notes as a third voice). `fit/look.py` draws both waves.
What it led to, each with its measurement:

- `JOIN`: a connected note no longer fades in; the tone goes on at once (`fit/changes.py`).
- `SPREAD`, `uBitten`: 174 recorded short strokes begin 14 cents low, 22 apart, and settle within 50 ms. So do ours.
- `LETGO`: a quick stroke lets go before the next one.
- `WEAVE`: unevenness of the bow's grip, inside the string's motion and changing all the time; no noise is added (`fit/weave.py`, `fit/quick.py`).
- Section tone without narrow peaks (`fit/tone.py`).

- `CATCH`: how a note starts (`fit/birth.py`, 1059 recorded notes). Before, the string was put into its finished motion and turned up, so
  every start was the same: neighbouring cycles 0.99 alike from the first milliseconds. A real string is won by the bow: 0.70 alike after
  4 ms, 0.86 after 25, 0.96 after 50, and never twice the same. Now friction alone starts the string (0.80, 0.94, 0.97).
- `CLIMB`: a recorded section grows louder as it climbs, ours grew quieter and the high notes were lost (`fit/climb.py`).
- `SPARK`: the overtones of a real violin swing more the higher the note (held notes: 4.4 dB in the middle, 5.9 from C#6, 9.0 from G6); ours
  stood still up there (3.9 and 6.2, now 5.4 and 6.8). High notes are also more brilliant above 3 kHz.
- `SOAR`: how a violin alone rises above the orchestra, fitted note by note to the real soloist (bars 40 to 55; now within 3 dB in every
  register). That player is up to half a semitone sharp: a narrow search around the written pitch misses them and makes them look quiet.
- `PLATE`: the warmth of the wood. The plates of a violin ring most between 400 and 550 Hz; ours had 4 to 11 dB too little there against dry
  recordings (`fit/wood.py`). It sounded like a missing room, but the hall already dies away like the real one (`fit/room.py`).
- **Warmth** knob (`WARM` in `dsp/violin.ts`, control 48 in Strings, 26 in the violin): raises the ring of the air in the body (285 Hz in a violin, 230 in a
  viola; up to 10 dB in a section, 6 alone) and takes up to 5 dB away above 3 kHz, less from very high notes. 0 is the sound before the knob existed, the
  middle is the default. Set against real performances only: in the Summer's opening 200 to 300 Hz went from -13.5 to -10.6 dB (real -10.4), in the runs
  from -12.1 to -9.9 (real -8.0); in the solo it is now too strong (-7.2, real -11.4).
- `FRAY` (`dsp/violin.ts`): the end of a long stroke scratches a little, as a musician asked. The grip gets uneven and the bow slower and heavier for a moment while
  it is let go; no noise is added. Notes shorter than that knob says have none, a third of the long ones hardly any, the rest 3 to 20 dB more between the overtones than
  before (`fit/ends.py`, which also reads real violinists). The **Variation** knob scales it; **End scratch from** (control 49 in Strings,
  27 in the violin, 0.1 to 3 s, default 0.4) sets how long a note must last before its end can scratch. It has its own random numbers, so the rest of the playing is unchanged.
- Violas and cellos had no overtones above 8 to 11 kHz and too few above 2.5 kHz (`K_TOP`, `TONE`).

In the fast runs the space between the overtones is now as filled as with recorded sections to within 0.2 to 2.5 dB. Still too clean:
the opening (up to 2.3 dB) and the solo violin's quick string crossings (about 7 dB) against the concert recording.

## The bridge and the ribbon of hair (kept by the user on 30 December, each with a knob; 0 is the sound without it)

- **Wood answers** (control 51 in Strings, 29 in the violin; default 1). The bridge gives way: 28 resonances of the wood under every played string take its force and give
  their speed back to it (`bridge()` in `dsp/violin.ts`), equal and opposite, so no energy appears. How much it gives way is read off 93 real plucks, overtone by overtone
  (`fit/admittance.py`). Plucked: decay strays from overtone to overtone by a factor of about 1.65 (real 1.82, without 1.44). A bowed note right on a strong resonance is
  swallowed or turns rough, as on a real violin (the wolf); `WOLF` is the damper against it, judged note by note. A string that only rings is held less, its ringing is
  fitted to a violin alone. Not done: strings of one chord do not yet reach each other through the bridge; the free strings are still a separate bank.
- **Bow width** (52 / 30, mm, default 8; single players only). The ribbon of hair touches at its two edges and its middle, each with its own warmth and its own slipping,
  solved together (one after the other they fought and loud notes broke).
- **Whistling notes.** Look at every key alone, not only at averages: E flat 6 had its first two overtones in two holes of the solo's wood and the third on a peak, 13 dB above
  the note (15 in the Violin), heard as a squeak in the Summer's last solo. Four narrow filters at the end of `LONE` mend it, two more a peak at 3136 Hz that made every G5 sharp. Measure notes with the human touch at 0: it changes loudness, and with it the treble. No overtone from the third up may stand above the first two.
- **High solo notes.** `TOP`: from A5 up the 4th to 6th overtones were 6 to 10 dB stronger than the real soloist's (the metal in the tone). `DUO`: one bow on two strings shares its weight, each string gives less treble.
- After changing either: `fit/chairs`, all tests, and EVERY semitone checked for roughness; testing every second one missed a wolf on F sharp 5.

## Formats

CLAP, VST3, LV2, app and (Mac) Audio Unit come from `scripts/export-native.py`, WebCLAP from `scripts/build-webclap-gallery.mjs`.

## Playing and room: five knobs

At 0 the sound is bit for bit what it was without them. They stand at 50 %, meant as natural; 100 % is strong.

- **Bow arm.** 23 soloists, 177,000 notes (`human/phrase_loudness.py`): a phrase begins about 3 dB softer, loudness moves in waves over several notes, long
  notes are 1 dB fuller (a swell of 3 dB made starts too soft against the recorded ones). These are weak rules (they foretell an unheard player's loudness with a correlation of only 0.23), so chance does the rest. The
  bow itself is reasoned, not measured: down-bows heavier than up-bows, the frog heavier than the tip, slower and nearer the bridge as the bow runs out.
  A section shares its waves. The plugin plays live and cannot know what comes next.
- **Finger slides.** Into a note a third or more away, when there is time, by chance: the whole way or only the last bit. Slurs and bow changes also differ more. Off by default: in the Devil's Trill it sounded strange (three semitones down into a quick note).
- **Stage echoes.** Eight first echoes (walls, back of the stage, ceiling) for every player from their own seat, different for each ear, before the hall. The walls swallow the treble (two poles at 1.5 kHz): with bright walls (6 kHz) the solo squeaked half as much time again.
- **Shared bridge.** The strings of one player stand on one bridge and feel each other at the very next step of the calculation. Needs "Wood answers"
  above 0, and is heard when two or more strings sound (chords, or a string still ringing). Single players only.
- **Second direction.** A bowed string also swings towards and away from the bow, 3 cents apart. Single players only. Letting that motion press on the
  bow as well made loud notes from G3 to B flat 3 rough, so it does not.

### High notes, bow and rosin (2026-12-31)

- **High notes.** The cure for squeaks had taken too much from the 2nd overtone (−8 dB against the note, the real soloist of the Summer +1). `TOP` now follows the note:
  from about B flat 5 the 2nd overtone is kept full and only what lies above the 3rd is softened. The fixed notches in `LONE` stay, or F sharp 5 and G5 whistle.
- **Rosin** (knob, off). Each time the string breaks loose from the hair the next hold is a little stronger or weaker (`ROSIN`). At first it was four times as strong and on by default, because
  violinists alone in Bach have far more sound between the overtones (`fit/rosin.py`). That was wrong: much of it is their room and other notes ringing on, and the plugin "scratched like crazy".
  Judge it by ear, and by `fit/scratch.py`: held notes should stay near -25 dB, the worst moments near -16.
- **Strokes** (knob, 100 %). Quick notes were all alike: the arc of a stroke left notes of a tenth of a second alone. Now each has its own crest, early or late, gives way before the next one, and up-bows differ a little from down-bows. `fit/fast_solo.py` lets the plugin play the same notes as five violinists playing fast Bach alone (none of them used for tuning Strokes): how the colour of a repeated note strays, overtone 4: real 4.9 dB, without 3.5, with 4.4; how its shape strays: 3.1, 2.4, 2.9.
  Only where the bow turns: a trill (two neighbours in turn, under 0.095 s a note) and a slurred run are one stroke under moving fingers and get none of it, and below 0.09 s a note it fades out.
  Without that the notes of a trill in the Devil's Trill jumped by 4.3 dB from one to the next, now by 2.2.
- **Starts without a click.** Up to 2026-12-31 a stroke began from one sample to the next, and the loudness and colour of a new note applied at once to the old one still dying away on the same string: small jumps, heard as clicks on high notes (Devil's Trill). `ONSET` in `dsp/violin.ts`: a stroke fades in over 8 ms (12 after a rest) while the one before dies, and gain and colour pass over in some 4 ms. The solo's first 34 s: starts of the notes from E5 up stuck out by 9.8 dB at worst, now 1.8, as loud as before (0.2 dB). `labOnset:0:0` is the old way.
- **Bow changes** (Violin: knob, 100 %, 0 = a bow without end, 200 % = twice as deep in dB; Strings has no parameter left, there it follows **Bow arm**: 50 % = as measured, 0 = off). A held note used to have an endless bow. Now the bow turns when it is out, after about 6 s very softly and 2.6 s very loudly, sooner on cello and bass, and no two alike. The tone gives way by about 5 dB for some 65 ms and the string takes up the motion the other way round (`turnRound` in `dsp/violin.ts`). Measured with violinists playing alone (`fit/bowturn.py`): one key twice without a rest 4.6 dB for 65 ms, only 15 clean places, so a direction and not a statistic. The noise in the change stays 58 dB under the tone (recordings: 30, mostly their own noise). In a section every player turns when their own bow is out, so it is hardly heard.
- **Presence** (knob, 60 %). A broad lift from 2 kHz up of what the wood radiates. In fast notes three modern recordings have -3.3 dB at 2-5 kHz against the range below, the violin had -10.6; with Presence and Radiation at 60 % it has -5.7.
- **Trills and quick runs under one bow.** MIDI files let the notes of a trill overlap by some hundredths of a second. Longer than 0.025 s was taken for a chord, so both notes sounded, on two strings:
  in a trill of the Devil's Trill 9 of 29 notes were drowned by the one before. Now a quick note (0.025 to 0.16 s after the last) a step away moves the finger on the same string and bow, also where a
  trill has no overlap at all; a quick leap within a run leaves the old string at once. Each note stands 11 dB clear of the one before (2 before), none is drowned. `under()` in `dsp/violin.ts`.
- **Low string bow** (knob, 100 %; Rosewood Strings only). The thick strings - C and G of violas and cellos, all four of the basses - are bowed with the rosin of van Walstijn and
  others 2026 (friction set by the temperature of the contact, with a little give before it slips; their set for fig. 13) and with a bow that lightens as the note gets louder. A bass's low E
  found its tone after 0.89 s (half of 50 starts), now after 0.26 s; starts slower than half a second went from 40 to 2. In the Summer the basses play notes of 0.09 s. A light bow in a soft
  note does not speak at all (viola, cello: 10 to 25 dB too soft), so there it is about twice as heavy. The thin strings and the violins gained nothing and keep their old friction.
  Woodhouse and Galluzzo's law (2025) helped too, but less. At 0 the bowing is the old one.
- **Section balance.** Against a real orchestra in the Summer the whole was 5 dB short at 125 Hz: the cello section is 6 dB louder than before and the basses 8 dB, of which 2 dB make up for the lighter bow.
- **Radiation** (knob, 60 %, only Rosewood Strings). The solo's wood sends every overtone another way. At 100 % single notes had overtones that stuck out (brightness strays by 6.0 dB from note to note, real 4.3, at 60 % 4.6).
- **Bow catch** (knob, off). How heavily the bow lands. On the short string of a high note that is a scratch: at 50 %, with Variation at 100 %, quick notes from C sharp 6 were 5 dB rougher.
- **High notes scratch** (`fit/highscratch.py`: every key alone, no vibrato, above 3 kHz). High notes that follow straight on start nearly clean, and the bow grips them more evenly (`WEAVE`).
- **Variation** and **Bow arm** stay at 50 %: at 100 % the loudness ran 16 dB up and down where every note had the same force (`fit/even.py`; now 11.5). Notes differ more in pitch than before (`LIFE`).
- **Bow start** stays at 50 %: `fit/starts.py` shows nothing gained by a quicker one, and `tests/playing.mjs` fails.
- **Orchestra.** Looseness and Tuning spread at 100 % (the players were so exactly together that single overtones stood out like a synthesizer's), and `BLAZE`: 4.5 dB more above 3 kHz.
