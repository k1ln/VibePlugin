# The human touch: a network that learnt from soloists

Reads the notes of a piece and says, beat by beat, how much time a player would take and how loud they would play. It changes nothing else: no noise, no wrong notes.
The web player (`docs/gallery/soloist.js`, `soloist.bin`, 1.5 MB) and `factory/rosinwood/fit/render-midi.mjs` use it behind the slider "Human touch".

**What it learnt from.** 364 solo performances (violin, cello, piano; about ten hours of strings), each matched to its score: MusicNet (CC BY 4.0), the free part of the Bach Violin Dataset, and records of soloists published before 1963. Recordings under NC or ND licences only serve as an exam. No recording is stored here or can be got back out of the network; it holds the numbers of beats and loudness only in what it learnt.

**How good is it.** Exam on works it has never seen, correlation of its curve with the player's (0 chance, 1 the same curve). To compare: how well one real player foretells another in the same piece.

| | tempo: network | tempo: another player | loudness: network | loudness: another player |
|---|---|---|---|---|
| violin | 0.39 | 0.39 | 0.35 | 0.42 |
| violin, players never heard | 0.32 | 0.41 | 0.36 | 0.49 |
| cello | 0.40 | 0.39 | 0.27 | 0.29 |

All other players of a piece averaged foretell a violinist better still (tempo 0.56, loudness 0.57).

**Two halves.** `common.py`: what players share, straight from the notes (three copies, averaged). `net.py`: plays beat by beat, each beat knowing the ones before, and knows single soloists by eight numbers each; it is drawn from, so every seed is another performance.

    align.py     finds a score in an old recording: the tuning, the repeats taken (dtw.c)
    dataset.py   everything into cache/data.pkl (build.sh)
    agree.py     how alike real players are
    train.py exam 1 900 ; common.py exam 700 3     the exams
    export.py 1000 3 ; node check.mjs              the final network for the web, and the proof that both give the same

**Tried and left out.** 34 hours of violin études (`extra.py`), piano performances from ASAP (`extra.py`) and ATEPP (`atepp.py`, 1528 of them): no
gain in the exam (violin tempo 0.386 without, 0.382 with), so the network in use has learnt from none of them.

## The left hand: when to vibrate

**Not in the plugins any more:** the user listened to both and preferred the rule in `rosinwood/dsp/violin.ts` (`hand()`). The network's numbers are kept in
`handnet.ts`, the engine that ran it in `violin-with-network.ts.txt`; `vibrato_check.py` needs a build from that. The measurements stay useful:
`phrase_check.py` finds as much vibrato on the last note of a sentence as inside it.

A second network (about 4000 numbers, `handnet.ts`). It hears the notes so far and how long this one has lasted, nothing of what
is to come, so it works live. For every moment of a held note it gives the chance that the hand has begun to swing, how wide and how fast.

**What it learnt from.** 220 movements by 19 violinists and cellists playing alone (with the exam's 17 movements by 4 more: 109,000 notes measured) (`vibrato_measure.py` follows the overtones of each written note). The
players under NC or ND licences only serve as an exam. No orchestra, no piano, no single sampled notes. The ruler, tried on the plugin where the truth is known: a plain note is taken for a swinging one in 4 to 9 % of cases.

**How good is it.** On works it has never heard, notes over 0.4 s. *Which* notes swing: 0.5 a tossed coin, 1 every note right. *How much*: 0 chance, 1 the same order.

| | which: network | length rule | another soloist | how much: network | length rule | another soloist |
|---|---|---|---|---|---|---|
| violin | 0.70 | 0.61 | 0.65 | 0.31 | 0.23 | 0.29 |
| violinists never heard | 0.71 | 0.67 | | 0.37 | 0.27 | |
| cello | 0.72 | 0.61 | 0.64 | 0.40 | 0.19 | 0.33 |

(The table is two networks averaged; the plugin has one.) Below 0.4 s nobody foretells anybody: hardly more than one swing fits in, and players do not agree.

    vibrato_measure.py <aligned> <players> <bach clone> <out>      vibrato_net.py exam <out>
    vibrato_net.py final <out> cache/vibrato.json 1500 ; vibrato_export.py cache/vibrato.json handnet.ts
    vibrato_check.py <out> 40      the plugin gives the same numbers; and playing 40 movements it vibrates as often as the soloists at every length
