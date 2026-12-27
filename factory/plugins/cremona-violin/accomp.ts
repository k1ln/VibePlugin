// ---- The accompaniment, for strings -------------------------------------
// Tartini wrote the sonata for violin and bass. These parts are an arrangement for two more violins
// and a cello, taken from the piano accompaniment that Delphin Alard wrote for the same edition as
// score.ts (B. Schott's Soehne, about 1863, plate 17184; public domain). There is no piano here.
// Read by eye from a scan: wrong notes are possible.
//
// One bar per line, in the notation of sequencer.ts, with "_" after a note that is held over from the
// note before it. Movement I: "violin II ; violin III / cello". Movements II and III: "chords / cello",
// where violin II takes the top note of a chord and violin III the notes under it.

const ACC_I: string = `
d4:4 d4:2 eb4:4 eb4:2 eb4:2 d4:2 d4:2 d4:4 d4:2 ; bb3:4 bb3:2 c4:4 c4:2 c4:2 bb3:2 a3:2 bb3:4 bb3:2 / g2:12 g2:6 g2:4 g3:2
c4:4 eb4:2 c4:4 c#4:2 d4:6 d4:6 ; g3:4 g3:2 bb3:4 bb3:2 r:12 / eb3:3 d3:1 c3:2 g3:4 g2:2 c3:6 d3:4 c3:2
g4:4 g4:2 g4:4 g4:2 g4:4 g4:2 g4:4 g4:2 ; bb3+d4:4 bb3+d4:2 b3+d4:4 b3+d4:2 c4:4 c4:2 c#4:4 c#4:2 / bb2:3 a2:1 g2:2 f3:4 f3:2 eb3:6 eb3:4 eb3:2
bb4:6 g4:4 f#4:2 g4:3 d4:1 bb3:2 g3:4 r:2 ; d4+g4:6 bb3+d4:4 c4+d4:2 bb3+d4:6 r:6 / d3:4 g3:2 d3:4 d2:2 g2:6 r:6
f4:4 f4:2 g4:4 g4:2 g4:2 f4:4 f4_:4 f4:2 ; d4:4 d4:2 eb4:4 eb4:2 eb4:2 d4:4 d4_:4 d4:2 / bb2:6 bb2:6 bb2:4 c3:2 d3:4 bb2:2
eb4:4 eb4:2 e4:6 f4:2 f4:2 f4:2 f4:4 f4:2 ; bb3:4 c4:2 d4:6 bb3+d4:2 a3+c4:2 g3+bb3:2 a3+c4:4 a3+c4:2 / g3:4 a3:2 bb3:4 bb2:2 f3:6 f2:6
d4:4 d4:2 d4:4 d4:2 eb4:4 eb4:2 eb4:4 eb4:2 ; bb3:4 bb3:2 bb3:4 bb3:2 bb3:4 bb3:2 bb3:4 bb3:2 / f3:4 f3:2 f3:4 f3:2 g3:3 a3:1 g3:2 g3:4 g2:2
bb4:4 bb4:2 bb4:4 bb4:2 bb4:4 a4:2 bb4:6 ; bb3+f4:4 f4:2 f4:4 f4:2 c4+g4:4 c4+f4:2 bb3+f4:6 / d3:4 d3:2 d3:4 d3:2 eb3:3 f3:1 eb3:2 eb3:4 d3:2
bb4:4 bb4:2 c5:4 bb4:2 a4:4 bb4:2 c5:4 eb5:2 ; e4:4 e4:2 e4:4 e4:2 f4:4 g4:2 a4:4 f4+a4:2 / c3:4 c3:2 c3:4 c3:2 f3:6 f2:4 f3:2
d5:4 bb4:2 bb4:4 a4:2 bb4:2 bb4:2 bb4:2 bb4:2 c5:2 c5:2 ; f4+bb4:4 d4+f4:2 c4:4 eb4:2 d4:2 c4+e4:2 d4+f4:2 e4+g4:2 e4+g4:2 e4+g4:2 / bb3:4 bb3:2 f3:4 f3:2 g3:4 c3:2 c3:4 bb2:2
c5:4 bb4:2 bb4:4 a4:2 bb4:2 bb4:2 bb4:2 bb4:2 c5:2 c5:2 ; eb4+f4:4 d4+f4:2 c4:4 eb4:2 d4:2 c4+e4:2 d4+f4:2 e4+g4:2 e4+g4:2 e4+g4:2 / a2:4 bb2:2 f3:4 f3:2 g3:4 c3:2 c3:4 bb2:2
c5:4 bb4:2 bb4:4 a4:2 bb4:12 ; eb4+f4:4 d4+f4:2 c4+f4:4 c4+f4:2 d4+f4:12 / a2:4 bb2:2 f3:4 f2:2 bb2:12
b4:4 b4:2 b4:4 b4:2 c5:6 c5:6 ; d4+g4:4 d4+g4:2 d4+g4:4 d4+g4:2 c4+g4:6 e4+g4:6 / f3:6 f3:6 eb3:3 d3:1 c3:2 c3:4 eb3:2
c#5:4 c#5:2 c#5:4 c#5:2 d5:4 g4:2 a4:4 f#4:2 ; e4+a4:4 e4+a4:2 e4+a4:4 g4+a4:2 f#4+a4:4 r:8 / g3:6 g3:4 c#3:2 d3:4 e3:2 f#3:4 d3:2
bb4:3 c5:1 bb4:2 bb4:4 a4:2 c5:3 d5:1 c5:2 c5:4 bb4:2 ; d4:6 d4:6 e4+g4:2 r:10 / g3:3 a3:1 g3:2 g3:4 f3:2 eb3:6 r:6
a4:3 bb4:1 a4:2 a4:4 g4:2 bb4:3 c5:1 bb4:2 bb4:4 a4:2 ; c4:12 d4+f4:2 r:10 / f3:3 g3:1 f3:2 f3:4 eb3:2 d3:6 r:6
g4:3 a4:1 g4:2 g4:4 f4:2 a4:3 bb4:1 a4:2 a4:4 g4:2 ; bb3:12 c4+eb4:2 r:10 / eb3:3 f3:1 eb3:2 eb3:4 d3:2 c3:6 r:6
f#4:3 g4:1 f#4:2 f#4:4 a4:2 g4:4 g4:2 g4:4 bb4:2 ; a3:6 a3:4 c4+d4:2 bb3+d4:4 bb3+d4:2 bb3+d4:4 c#4+e4:2 / d3:3 eb3:1 d3:2 d3:4 f#3:2 g3:4 g2:2 g2:4 g3:2
a4:4 a4:2 a4:4 d4:2 d4:4 eb4:2 d4:4 f#4:2 ; d4+f#4:4 d4+f#4:2 d4+f#4:4 c4:2 bb3:4 bb3:2 bb3:4 c4:2 / d3:4 d2:2 d2:4 f#2:2 g2:4 g2:2 g2:4 a2:2
g4:4 d5:2 g5:4 f5:2 eb5:4 eb5:2 eb5:4 eb5:2 ; d4:4 g4:2 g4+d5:4 g4+d5:2 g4+c5:4 g4+c5:2 g4+c5:4 g4+bb4:2 / bb2:4 bb2:2 bb2:4 b2:2 c3:4 c3:2 c3:4 c#3:2
d5:4 d5:2 d5:6 d5:2 c#4:2 e4:2 g4:2 bb4:2 c#5:2 ; g4+bb4:4 g4+bb4:2 g4+a4:4 f#4+a4:2 g4:2 r:10 / d3:4 g3:2 d3:4 d3:2 e3:2 r:2 g3:2 g3:4 g3:2
d5:4 bb4:2 bb4:4 a4:2 g4:2 c#4:2 e4:2 g4:2 bb4:2 c#5:2 ; d4+a4:4 d4+g4:2 d4+g4:4 c4+f#4:2 bb3:2 r:10 / f#3:4 g3:2 d3:4 d3:2 e3:2 r:2 g3:2 g3:4 g3:2
d5:4 bb4:2 bb4:4 a4:2 g4:12 ; d4+a4:4 d4+g4:2 d4+g4:4 c4+f#4:2 bb3+d4:12 / f#3:4 g3:2 d3:4 d2:2 g2:12
`;

const ACC_II: string = `
r:2 / r:2
r:8 / r:8
r:2 g4:2 d4+g4:2 eb4+g4:2 / r:2 g2:2 bb2:2 c3:2
d4+g4+bb4+d5:4 c4+d4+f#4+a4:4 / d3:4 d2:4
bb3+d4+g4:4 r:4 / g2:4 r:4
r:8 / r:8
r:2 bb3+d4+bb4:2 bb3+f4+bb4:2 bb3+g4+c5:2 / r:2 g2:2 bb2:2 c3:2
f4+bb4+d5:4 eb4+f4+a4+c5:4 / d3:4 f2:4
d4+f4+bb4:4 r:4 / bb2:4 r:4
f4+bb4:2 f4+bb4:2 f4+bb4:2 g4+bb4+c5:2 / d4:2 d4:2 d4:2 e4:2
a4+c5:4 r:4 / f4:2 f3:2 f3:2 a3:2
d4+g4:2 d4+g4:2 d4+g4:2 e4+g4+a4:2 / bb3:2 bb3:2 bb3:2 c#4:2
f4+a4:4 r:4 / d4:2 d3:2 d3:2 f3:2
bb3+eb4:2 bb3+eb4:2 bb3+eb4:2 c4+eb4+f4:2 / g3:2 g3:2 g3:2 a3:2
d4+f4:4 r:2 d4+f4:2 / bb3:2 bb2:2 bb2:2 bb3:2
d4+e4:2 d4+f4:2 e4+g4:2 c4+g4+c5:2 / bb3:2 bb3:2 bb3:2 e3:2
c4+f4+a4:2 bb3+c4+g4:2 a3+c4+f4:2 eb4+g4:2 / f3:2 c3:2 f2:2 c4:2
eb4+f#4:2 eb4+g4:2 eb4+a4:2 d4+a4+d5:2 / c4:2 c4:2 c4:2 f#3:2
d4+g4+bb4:2 c4+d4+a4:2 bb3+d4+g4:2 g4+bb4:2 / g3:2 bb2:2 g2:2 eb4:2
g4+a4:2 g4+bb4:2 a4+c5:2 f4+c5+f5:2 / eb4:2 eb4:2 eb4:2 a3:2
f4+bb4+d5:2 eb4+f4+c5:2 d4+f4+bb4:2 d4+g4+b4:2 / bb3:2 f3:2 bb2:2 f3:2
eb4+g4+c5:4 r:2 e4+a4+c#5:2 / eb3:2 c3:2 c3:2 g3:2
f4+a4+d5:4 r:2 d4+g4+bb4:2 / f3:2 d3:2 d3:2 g3:2
eb4+g4+c5:4 e4+g4+bb4:4 / c3:2 c3:2 c#3:2 c#3:2
f#4+c5:2 d4+a4+d5:2 d4+g4+bb4:2 bb4+g5:2 / d3:2 f#3:2 g3:2 c#3:2
c5+f#5:2 d4+a4+d5:2 d4+g4+bb4:2 bb3+g4:2 / d3:2 f#3:2 g3:2 c#3:2
a3+f#4:2 r:2 f4+d5:4 / d3:2 d2:2 g3:2 b3:2
eb4+c5:2 r:2 g4+e5:4 / c4:2 c3:2 a3:2 c#4:2
f4+d5:2 r:2 f4+d5:2 f4+d5:2 / d4:2 d3:2 bb3:2 bb3:2
a4+d5:4 e4+bb4+d5:4 / f3:2 f3:2 g3:2 g3:2
e4+a4+c#5:2 a4+e5+a5:2 a4+d5+f5:2 a5+d6:2 / a3:2 c#4:2 d4:2 g#3:2
g5+c#6:2 a4+e5+a5:2 a4+d5+f5:2 f4+d5:2 / a3:2 c#4:2 d4:2 g#3:2
e4+c#5:2 r:2 c#4+e4:2 c#4+e4:2 / a3:2 a2:2 a3:2 a3:2
c4+f#4:2 c4+c5:2 eb4+c5:2 d4+c5:2 / d3:2 a3:2 g3:2 f#3:2
d4+c5:2 d4+bb4:2 bb3+d4:2 bb3+d4:2 / g3:2 g2:2 g3:2 g3:2
bb3+e4:2 bb3+bb4:2 d4+bb4:2 c4+bb4:2 / c3:2 g3:2 f3:2 e3:2
c4+bb4:2 c4+a4:2 r:4 / f3:2 f2:2 d3:2 d3:2
r:2 d4+d5:2 d4+d5:2 d4+d5:2 / f3:2 f3:2 f3:2 f3:2
d4+d5:2 c4+c5:2 r:4 / e3:2 e2:2 e3:2 e3:2
r:2 c4+c5:2 c4+c5:2 c4+c5:2 / eb3:2 eb3:2 eb3:2 eb3:2
c4+c5:2 bb3+bb4:2 r:4 / d3:2 d2:2 d3:2 d3:2
r:2 bb3+bb4:2 bb3+bb4:2 bb3+bb4:2 / d3:2 d3:2 d3:2 d3:2
bb3+bb4:2 r:2 c4+e4:4 / c3:2 c2:2 c3:2 c3:2
bb3+f4:4 bb3+g4:4 / d3:2 d3:2 e3:2 e3:2
a3+c4:2 r:2 f4+a4:4 / f3:2 f2:2 f3:2 f3:2
eb4+bb4:4 eb4+c5:4 / g3:2 g3:2 a3:2 a3:2
d4+f4:2 r:2 d4:2 e4:2 / bb3:2 bb2:2 bb3:2 bb3:2
f4:2 c4:4 f4:2 / a3:2 a3:2 a3:2 a3:2
eb4:2 bb3:4 eb4:2 / g3:2 g3:2 g3:2 g3:2
d4:2 f4:2 c4+g4+bb4:4 / f3:2 f3:2 e3:2 e3:2
d4+f4+bb4:2 r:2 c4+g4+bb4:4 / f3:2 f3:2 e3:2 e3:2
d4+f4+bb4:8 / f3:2 f3:2 f3:2 f3:2
eb4+bb4:4 eb4+a4:4 / c3:2 c3:2 c4:2 c4:2
d4+bb4:4 eb4+bb4:2 eb4:2 / g3:2 g3:2 g3:2 g3:2
eb4+f4+c5:2 d4+f4+bb4:2 c4+f4+bb4:2 eb4+f4+a4:2 / a3:2 bb3:2 f3:2 f2:2
d4+f4+bb4:2 bb3:2 bb3+d4:2 bb3+eb4:2 / bb2:4 bb2:2 c3:2
bb3+f4:2 d4+bb4:2 c4+bb4:2 c4+a4:2 / d3:2 g3:2 eb3:2 f3:2
d4+bb4:2 bb3:2 d4:2 eb4:2 / bb2:4 bb2:2 c3:2
bb3+f4:2 d4+bb4:2 e4+bb4:2 c4+a4:2 / d3:2 g3:2 c3:2 f3:2
d4+bb4:6 r:2 / bb2:6 r:2
r:8 / r:8
r:2 bb3+d4+bb4:2 bb3+f4+bb4:2 bb3+g4+bb4:2 / r:2 bb2:2 d3:2 eb3:2
f4+bb4+d5:4 eb4+f4+a4+c5:4 / d3:4 f2:4
d4+f4+bb4:4 r:4 / bb2:4 r:4
r:8 / r:8
r:2 g4:2 d4+g4:2 eb4+g4:2 / r:2 g2:2 bb2:2 c3:2
d4+g4+bb4:4 c4+d4+f#4+a4:4 / d3:4 d2:4
bb3+d4+g4:4 r:4 / g2:4 r:4
bb4+e5:6 a4+e5+a5:2 / c#4:2 c#4:2 c#4:2 c#4:2
a4+d5+g5:2 g4+a4:2 f4+a4:2 r:2 / d4:2 a3:2 d3:2 d4:2
ab4+d5:6 g4+d5+g5:2 / b3:2 b3:2 b3:2 b3:2
g4+c5+e5:2 f4+g4:2 e4+g4:2 r:2 / c4:2 g3:2 c3:2 c4:2
f4+c5:6 f4+c5+f5:2 / a3:2 a3:2 a3:2 a3:2
f4+bb4+d5:2 eb4+f4:2 d4+g4:2 c4+f4:2 / bb3:2 f3:2 bb2:2 a2:2
d4+f4:2 eb4+a4:2 f4+bb4:2 c4+g4:2 / bb2:2 c3:2 d3:2 e3:2
c4+a4:2 bb3+e4:2 c4+f4:2 d4+g4:2 / f3:2 g3:2 a3:2 b2:2
eb4+g4:2 f4+b4:2 g4+c5:2 d4+a4:2 / c3:2 d3:2 e3:2 f#3:2
d4+bb4:2 f4+c5:2 f4+d5:2 a4+e5:2 / g3:2 a3:2 bb3:2 c#3:2
f4+d5+f5:2 g4+d5+g5:2 a4+d5+a5:2 bb4+d5+bb5:2 / d3:2 e3:2 f3:2 g3:2
c#4+a4+c#5:2 d4+a4+d5:2 e4+a4+e5:2 f4+bb4+f5:2 / a3:2 b3:2 c#4:2 d4:2
g4+e5+g5:6 e5+g5+e6:2 / a2:2 a3:2 a3:2 a3:2
d5+f5+a5:6 f5+a5+d6:2 / a2:2 a3:2 a3:2 a3:2
c#5+e5:6 e5+a5+c#6:2 / a2:2 a3:2 a3:2 a3:2
d5+a5+d6:2 r:2 f4+a4:2 a4+f5:2 / f3:2 f3:2 d3:2 d3:2
bb4+f5:2 bb4+e5:2 a4+e5:2 a4+d5:2 / g2:2 g3:2 f2:2 f3:2
g4+d5:2 g4+c#5:2 f4+d5:2 a4+d5+f5:2 / e2:2 e3:2 d2:2 d3:2
a4+c#5+g5:2 a4+e5+a5:2 a4+d5+f5:2 f4+b4+d5:2 / a2:2 c#4:2 d4:2 g#3:2
e4+a4+c#5:2 a4+e5+a5:2 a4+d5+f5:2 f4+b4+d5:2 / a3:2 c#4:2 d4:2 g#3:2
e4+a4+c#5:2 eb4+a4+c5:2 d4+a4+d5:4 / a3:2 a2:2 f#3:2 f#3:2
d4+g4+bb4:4 d4+bb4:2 c#4+bb4:2 / g3:2 g2:2 g3:2 g3:2
d4+bb4:2 f4+a4:2 c4+a4:4 / f3:2 d3:2 f3:2 f3:2
c4_+a4_:4 c4+a4:2 b3+a4:2 / f3:2 f2:2 f3:2 f3:2
c4+a4:2 e4+g4:2 bb3+g4:4 / eb3:2 c3:2 eb3:2 eb3:2
bb3_+g4_:4 bb3+g4:2 a3+g4:2 / eb3:2 eb2:2 eb3:2 eb3:2
bb3+g4:2 d4+f4:2 a3+f4:4 / d3:2 bb2:2 d3:2 d3:2
a3_+f4_:4 a3+f4:2 g#3+f4:2 / d3:2 d2:2 d3:2 d3:2
a3+f4:2 c#4+e4:2 c#4+a4:2 e4+g4:2 / c#3:2 a2:2 a2:2 a2:2
d4+f4:4 f4+a4:2 d4+f4:2 / a2:2 a2:2 a2:2 a2:2
c#4+e4:4 c#4+a4:2 e4+g4:2 / a2:2 a2:2 a2:2 a2:2
d4+f4:4 f4+a4:2 d4+f4:2 / a2:2 a2:2 a2:2 a2:2
c#4+e4:4 c#4+e4+a4:2 c#4+e4+a4:2 / a2:2 a2:2 a3:2 a3:2
d4+a4+d5:4 f4+a4:2 f4+a4:2 / f3:2 f3:2 d3:2 d3:2
e4+a4+e5:4 c#4+g4+a4:2 c#4+g4+a4:2 / c#3:2 c#3:2 a2:2 a2:2
d4+f4+a4:2 e4+g4+d5:2 e4+a4+d5:2 e4+a4+c#5:2 / d3:2 bb3:2 a3:2 a2:2
f4+a4+d5:4 b4+g5:2 d5+f5:2 / d3:2 d4:2 g3:2 b3:2
g4+f5:2 g4+e5:2 a4+f5:2 c5+eb5:2 / c4:2 a2:2 f3:2 a3:2
f4+eb5:2 f4+d5:2 g4+e5:2 b4+d5:2 / bb3:2 g2:2 e3:2 g3:2
e4+d5:2 e4+c#5:2 f#4+d5:2 a4+c5:2 / a3:2 a2:2 d3:2 f#3:2
d4+bb4:2 c4+g4:4 c4+g4:2 / g3:2 g2:2 a2:2 a2:2
d4+g4:2 d4+g4:2 e4+g4:2 e4+a4:2 / bb2:2 bb2:2 c#3:2 c#3:2
a3+f#4:2 r:2 d4:2 g4:2 / d3:2 d2:2 bb3:2 g3:2
c#4+b4:2 b4+e5+g5:2 b4+e5+g5:2 b4+e5+g5:2 / e3:2 c#3:2 c#3:2 c#3:2
a4+d5+f#5:2 r:2 d4:2 g4:2 / d3:2 d2:2 bb3:2 g3:2
c#4+bb4:2 bb4+e5+g5:2 bb4+e5+g5:2 bb4+e5+g5:2 / e3:2 c#3:2 c#3:2 c#3:2
a4+d5+f#5:2 r:6 / d3:2 d2:2 d3:2 d3:2
r:2 f4+g4+d5:2 f4+g4+d5:2 f4+g4+d5:2 / b2:2 b2:2 b2:2 b2:2
eb4+g4+d5:2 eb4+g4+c5:2 r:4 / c3:2 c2:2 c3:2 c3:2
r:2 eb4+f4+c5:2 eb4+f4+c5:2 eb4+f4+c5:2 / a2:2 a2:2 a2:2 a2:2
d4+f4+c5:2 d4+f4+bb4:2 r:4 / bb2:2 bb2:2 bb2:2 bb2:2
r:2 d4+eb4+bb4:2 d4+eb4+bb4:2 d4+eb4+bb4:2 / g2:2 g2:2 g2:2 g2:2
c4+eb4+bb4:2 c4+eb4+a4:2 r:4 / a2:2 a2:2 a2:2 a2:2
r:2 c4+d4+a4:2 c4+d4+a4:2 c4+d4+a4:2 / f#2:2 f#2:2 f#2:2 f#2:2
bb3+d4+g4:2 r:2 b3+f4+g4:4 / g2:2 g2:2 g3:2 g3:2
b3+f4+g4:2 c#4+e4+bb4:2 c#4+e4+bb4:2 c#4+e4+bb4:2 / e2:2 g3:2 g3:2 g3:2
d4+a4:2 f#4+d5:2 a4+c5:2 g4+bb4:2 / f#3:2 d3:2 d3:2 d3:2
f#4+a4:2 f#4+d5:2 a4+c5:2 g4+bb4:2 / d3:2 d2:2 d3:2 d3:2
f#4+a4:4 d4+bb4:4 / d3:2 d2:2 g3:2 g3:2
d4+a4:2 f#4+a4:2 d4+g4+b4:2 f4+g4+b4:2 / f#3:2 d3:2 g3:2 g3:2
e4+g4+c5:2 e4+g4:2 d4+g4:2 d4+bb4:2 / c4:2 c4:2 bb3:2 g3:2
d4+a4:2 d4+f#4:2 e4+a4:2 e4+a4:2 / f#3:2 d3:2 c4:2 c4:2
d4+g4:2 c#4+bb4:2 d4+a4:2 d4+g4:2 / bb3:2 g3:2 f#3:2 e3:2
d4+f#4:2 bb3+d4+g4:2 a3+d4+g4:2 a3+d4+f#4:2 / d3:2 g3:2 d3:2 d2:2
bb3+d4+g4:2 r:2 bb3+g4:2 c4+g4:2 / g2:2 r:2 g2:2 a2:2
d4+g4:2 bb3+eb4+g4:2 c4+eb4:2 a3+d4+f#4:2 / bb2:2 eb3:2 a2:2 d3:2
bb3+d4+g4:2 r:2 bb3+g4+d5:2 c4+g4+eb5:2 / g2:2 r:2 g2:2 a2:2
d4+g4+d5:2 bb3+eb4+g4:2 c4+eb4+g4:2 c4+d4+f#4:2 / bb2:2 eb3:2 a2:2 d3:2
bb3+d4+g4:8 / g2:8
`;

const ACC_III: string = `
bb3+d4+g4:4 g3+c4+g4:4 r:2 d4+f#4:2 d4+f#4+bb4:2 d4+g4+d5:2 / g2:4 eb3:4 d3:6 bb2:2
r:2 eb4+g4+a4:2 r:2 d4+f#4+c5:2 r:2 g4:2 g4+bb4:2 g4+bb4+d5:2 / c3:4 d3:4 g2:8
bb4+d5+g5:4 f4+c5+eb5+a5:4 r:2 f4+bb4:2 f4+bb4+d5:2 bb4+d5+f5:2 / g3:4 a3:4 bb3:4 bb2:4
r:2 g4+bb4+eb5+g5:2 r:2 g4+bb4+eb5+g5:2 r:2 g4+bb4+eb5+g5:2 r:2 f4+bb4+d5+f5:2 / eb3:4 eb2:4 bb2:4 bb2:4
r:2 g4+bb4+eb5:2 r:2 g4+bb4+eb5:2 r:2 g4+bb4+eb5:2 r:2 f4+bb4+d5:2 / eb4:4 eb3:4 bb3:4 bb2:4
r:2 f4+bb4:2 r:2 g4+bb4:2 r:2 c4+f4:2 r:2 eb4+f4+c5:2 / d3:4 e3:4 f3:4 a3:4
d4+f4+bb4:2 c4+g4+bb4:2 c4+f4+bb4:2 c4+f4+a4:2 d4+f4+bb4:6 r:2 / bb3:2 eb3:2 f3:2 f2:2 bb2:6 r:2
bb4+d5+g5:2 r:2 g4+bb4+d5:2 r:2 / g3:4 g3:4
d4+g4+bb4:2 r:2 bb3+d4+g4:2 r:2 / g3:4 g3:4
g4+bb4:2 r:2 d4+g4:2 r:2 / g2:4 g2:4
bb3+d4:2 r:2 g3+bb3+d4:2 r:2 / g2:4 g2:4
r:4 bb3+d4+g4:4 / r:4 g3:4
a3+d4+g4:4 a3_+d4_+f#4:2 r:2 / d3:4 d2:2 r:2
r:4 d4+f4+bb4:4 / r:4 bb3:4
c4+f4+bb4:4 c4_+f4_+a4:2 r:2 / f3:4 f2:2 r:2
r:4 eb4+g4+c5:4 / r:4 c4:4
d4+g4+c5:4 d4_+g4_+b4:2 r:2 / g3:4 g2:2 r:2
r:8 / r:8
d5:4 f5+a5+d6:2 r:2 / d4:4 d3:2 r:2
r:8 / r:8
d5:4 f5+a5+d6:2 r:2 / d4:4 d3:2 r:2
eb4+g4:8 / c4:4 c4:4
eb4+a4:8 / f3:4 f3:4
d4+a4:8 / bb3:4 bb3:4
d4+g4:8 / eb3:4 eb3:4
c4+g4:8 / a3:4 a3:4
a3+f#4:2 bb3+g4:2 c4+a4:2 bb3+g4:2 / d3:4 d3:4
a3+f#4:2 bb3+g4:2 c4+a4:2 bb3+g4:2 / d2:4 d3:4
a3+f#4:2 r:6 / d2:2 r:6
r:2 b3+d4:2 c4+eb4:2 d4+f4:2 / g3:4 g2:4
c4+eb4:2 r:6 / c3:2 r:6
r:2 c#4+e4:2 d4+f4:2 e4+g4:2 / a3:4 a2:4
d4+f4:2 r:6 / d3:2 r:6
d4+a4:8 / f3:4 f3:4
d4+bb4:8 / g3:4 g3:4
bb3+d4+e4:8 / g2:4 g2:4
a3+c#4+e4:2 r:6 / a2:2 r:6
r:4 a3:2 c#4:2 / r:4 a3:4
c#4+e4:4 r:4 / a3:4 a2:2 r:2
r:4 a3:2 d4:2 / r:4 d3:4
d4+f4:4 r:4 / d3:4 d2:2 r:2
r:4 d4:2 f#4:2 / r:4 d3:4
d4+f#4+a4:4 r:4 / d3:4 d2:2 r:2
r:4 d4:2 g4:2 / r:4 g3:4
d4+bb4:4 r:4 / g3:4 g2:2 r:2
r:4 e4:2 g#4:2 / r:4 e3:4
e4+g#4+b4:4 r:4 / e3:4 e2:2 r:2
r:4 e4:2 a4:2 / r:4 a3:4
e4+a4+c5:4 r:4 / a3:4 a2:2 r:2
r:4 a4:2 c#5:2 / r:4 a3:4
a4+c#5+e5:4 r:4 / a3:4 a2:2 r:2
r:4 a4:2 d5:2 / r:4 a3:4
a4+d5+f5:4 r:4 / a3:4 a2:2 r:2
r:4 a4:2 e5:2 / r:4 a3:4
a4+e5+g5:4 r:4 / a3:4 a2:2 r:2
a4+d5+a5:4 b4+e5+g5:4 r:2 g4+c#5:2 r:2 f4+d5:2 / f2:4 g2:4 a2:4 d2:4
d4+a4:4 e4+g4:4 r:2 c#4+g4:2 r:2 d4+f4:2 / f3:4 g3:4 a3:4 d3:4
d4+a4+d5:4 d4+bb4+d5:4 r:2 c#4+e4:2 r:2 a3+e4+g4:2 / f2:4 g2:4 a2:4 c#3:4
a3+d4+f4:2 d4+g4+d5:2 e4+a4+d5:2 e4+a4+c#5:2 f4+a4+d5:8 / d3:2 bb3:2 a3:2 a2:2 d3:2 a2:2 f2:2 d2:2
r:2 a4+c5:2 r:2 f#4+c5:2 r:2 d4+bb4:2 r:2 f#4+a4:2 / f#3:4 d3:4 g3:4 d3:4
d4+g4+bb4:2 d4+g4+d5:2 e4+a4+d5:2 e4+a4+c#5:2 f4+a4+d5:6 r:2 / g2:2 bb2:2 a2:2 a2:2 d2:6 r:2
f5+a5+d6:2 r:2 d5+f5+a5:2 r:2 / d4:4 d4:4
a4+d5+f5:2 r:2 f4+a4+d5:2 r:2 / d4:4 d4:4
a4+d5+f5:2 r:2 f4+a4+d5:2 r:2 / d3:4 d3:4
d4+f4+a4:2 r:2 a3+d4+f4:2 r:2 / d3:4 d3:4
r:4 f4+a4+d5:4 / r:4 d3:4
e4+a4+d5:4 e4_+a4_+c#5:2 r:2 / a3:4 a2:2 r:2
r:4 a4+c5+f5:4 / r:4 f3:4
g4+c5+f5:4 g4_+c5_+e5:2 r:2 / c4:4 c3:2 r:2
r:4 bb4+d5+g5:4 / r:4 g3:4
a4+d5+g5:4 a4_+d5_+f5:2 r:2 / d4:4 d3:2 r:2
eb4+d5:4 eb4_+c5:4 / g3:4 a3:4
d4+c5:4 d4_+bb4:4 / bb3:4 bb2:4
c4+bb4:4 c4_+a4:4 / e3:4 f#3:4
bb3+a4:4 bb3_+g4:2 g4+bb4:2 / g3:4 g2:4
f#4+a4:2 g4+bb4:2 a4+c5:2 g4+bb4:2 / d3:4 d3:4
f#4+a4:4 r:2 g4+bb4:2 / d3:4 d2:2 r:2
f#4+a4:2 g4+bb4:2 a4+c5:2 g4+bb4:2 / d3:4 d3:4
f#4+a4:6 r:2 / d3:4 d2:2 r:2
r:2 g4+b4:2 g4_+d5:2 g4_+f5:2 / g3:4 g3:4
g4+eb5:2 g4+eb5_:2 c5+eb5_:2 bb4+eb5_:2 / c3:4 c3:4
a4+eb5:2 a4_+c5:2 a4_+f5:2 a4_+eb5:2 / f3:4 f3:4
a4+d5:2 f4+d5_:2 bb4+d5_:2 a4+d5_:2 / bb2:4 bb2:4
g4+d5:2 g4_+bb4:2 g4_+eb5:2 g4_+d5:2 / eb3:4 eb3:4
g4+c5:2 eb4+c5_:2 a4+c5_:2 g4+c5_:2 / a2:4 a2:4
f#4+c5:2 f#4_+a4:2 f#4_+d5:2 f#4_+c5:2 / d3:4 d3:4
d4+g4+bb4:4 r:4 / g2:4 g2:4
r:4 g3:2 bb3:2 / r:4 g3:4
bb3+d4:4 r:4 / g3:4 g2:2 r:2
r:4 g3:2 c4:2 / r:4 c3:4
g3+eb4:4 r:4 / c3:4 c2:2 r:2
r:4 a3:2 c#4:2 / r:4 a3:4
c#4+e4:4 r:4 / a3:4 a2:2 r:2
r:4 a3:2 d4:2 / r:4 d3:4
a3+d4+f4:4 r:4 / d3:4 d2:2 r:2
r:4 d4:2 f#4:2 / r:4 d3:4
d4+f#4+a4:4 r:4 / d3:4 d2:2 r:2
r:4 d4:2 g4:2 / r:4 g3:4
d4+g4+bb4:4 r:4 / g3:4 g2:2 r:2
r:4 d4:2 a4:2 / r:4 d3:4
d4+a4+c5:4 r:4 / d3:4 d2:2 r:2
d4+g4+d5:4 eb4+a4+d5:4 r:2 c4+f#4:2 r:2 bb3+g4:2 / bb2:4 c3:4 d3:4 g2:4
d4+g4:4 eb4+a4:4 r:2 c4+f#4:2 r:2 bb3+g4:2 / bb2:4 c3:4 d3:4 g2:4
g4+d5+g5:4 g4+e5+g5:4 r:2 f#4+a4:2 r:2 d4+a4+c5:2 / g2:4 a2:4 bb2:4 f#2:4
d4+g4+bb4:2 c4+g4+c5:2 d4+g4+bb4:2 d4+f#4+bb4_:2 bb3+d4+g4:8 / g2:2 c3:2 bb2:2 bb2:2 g3:2 d3:2 bb2:2 g2:2
r:2 d4+f4:2 r:2 b3+f4:2 r:2 g3+eb4:2 r:2 b3+d4:2 / bb2:4 g2:4 c3:4 g2:4
g3+eb4:2 g3+c4:2 g3+d4:2 a3+d4:2 bb3+d4:6 r:2 / c3:2 eb3:2 d3:2 d2:2 g2:6 r:2
r:4 bb4+d5:2 r:2 / g2:8
g4+bb4:2 r:2 bb3+g4:2 r:2 / g2_:8
r:4 c5+eb5:2 r:2 / g2:8
g4+c5:2 r:2 eb4+g4:2 r:2 / g2_:8
r:4 bb4+d5:2 r:2 / g2:8
g4+bb4:2 r:2 bb3+g4:2 r:2 / g2_:8
r:4 bb3+d4+g4:4 / g2:4 g3:4
a3+d4+f#4:2 r:6 / d3:4 d2:2 r:2
r:4 f#4+a4:2 r:2 / r:4 d3:2 r:2
d4+f#4:4 d4_:2 r:2 / d3:4 d2:2 r:2
r:4 g4+bb4:2 r:2 / r:4 g3:2 r:2
d4+g4:4 bb3+d4:2 r:2 / g3:4 g2:2 r:2
r:4 f#4+a4:2 r:2 / r:4 d3:2 r:2
d4+f#4:4 d4_:2 r:2 / d3:4 d2:2 r:2
r:4 g4+bb4:2 r:2 / r:4 g3:2 r:2
d4+g4:4 bb4+d5:4 / g3:4 g2:2 r:2
bb4+eb5:4 bb4_+c6:2 r:2 / c3:4 c3:4
a4:4 a4_+eb5:4 / f3:4 f3:4
a4+d5:4 a4_+bb5:2 r:2 / bb2:4 bb2:4
g4:4 g4_+d5:4 / eb3:4 eb3:4
g4+c5:4 g4_+a5:2 r:2 / a2:4 a2:4
f#4:4 f#4_+c5:4 / d3:4 d3:4
d4+g4+bb4:4 bb4+d5+g5:4 / bb3:4 g3:4
a4+d5:4 f#4+d5_:4 / f#3:4 d3:4
g4+d5:2 r:2 bb3+eb4:4 / bb2:4 g2:4
a3+d4:4 a3+d4_:2 r:2 / f#2:4 d2:2 r:2
r:8 / r:8
d4:4 f#4+a4+d5:2 r:2 / d3:4 d2:2 r:2
r:8 / r:8
d4:4 f#4+a4+d5:2 r:2 / d3:4 d2:2 r:2
g4+c5+eb5:4 g4_+eb5+g5:4 g4_+d5+f#5:4 g4+d5+f5:4 / c3:4 c3:4 d3:4 b2:4
g4+c5+e5:4 g4+c5+eb5:4 a4+c5+d5:8 / c3:4 c3:4 f#3:8
bb4+d5:4 a4+c5:2 g4+bb4:2 f#4+a4:4 bb3+d4+g4:4 / g3:4 c3:4 d3:4 d2:4
bb3+eb4+g4:4 a3+d4+f#4:4 bb3+d4+g4:14 / c3:4 d3:4 g2:14
`;
