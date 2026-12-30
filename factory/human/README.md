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
