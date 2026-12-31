// midi.js — MIDI file playback for the synths of the gallery.
//
// One or more .mid files can be loaded at once (the visitor's own, or an example from
// midi/index.json). Every track or channel of every file is one "part"; all parts play together.
// The notes are scheduled inside the AudioWorklet (worklet.js), so timing is sample accurate.

import { humanize } from "./human.js";
import { Soloist } from "./soloist.js";

const $ = (id) => document.getElementById(id);
const MAX_FILE = 5 * 1024 * 1024;

// ---- Standard MIDI File → parts ----------------------------------------
export function parseMidi(buffer) {
  const d = new Uint8Array(buffer);
  const word = (at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + d[at + i]; return v; };
  const tag = (at) => String.fromCharCode(d[at], d[at + 1], d[at + 2], d[at + 3]);
  if (d.length < 14 || tag(0) !== "MThd") throw new Error("not a MIDI file");
  const division = word(12, 2);
  const tracks = [];
  const tempi = [{ tick: 0, micro: 500000 }];
  const metres = [], marks = [];

  for (let at = 8 + word(4, 4); at + 8 <= d.length; at += 8 + word(at + 4, 4)) {
    if (tag(at) !== "MTrk") continue;
    const end = Math.min(d.length, at + 8 + word(at + 4, 4));
    let i = at + 8, tick = 0, status = 0, name = "";
    const events = [];
    const variable = () => { let v = 0, b; do { b = d[i++]; v = v * 128 + (b & 127); } while (b & 128 && i < end); return v; };
    while (i < end) {
      tick += variable();
      let b = d[i];
      if (b & 128) i++; else b = status;
      if (b === 0xff) {
        const type = d[i++], length = variable();
        if (type === 0x51 && length === 3) tempi.push({ tick, micro: word(i, 3) });
        else if (type === 0x58 && length >= 2 && d[i] && d[i + 1] < 7) metres.push({ tick, quarters: d[i] * 4 / 2 ** d[i + 1] });
        else if (type === 0x06) marks.push(tick);
        else if (type === 0x03 && !name) name = new TextDecoder().decode(d.subarray(i, i + length)).trim();
        i += length;
      } else if (b === 0xf0 || b === 0xf7) {
        const length = variable(); // read first: `i += variable()` would add to the old i
        i += length;
      } else if (b >= 0x80 && b < 0xf0) {
        status = b;
        const kind = b & 0xf0, channel = b & 15;
        const a = d[i++], c = kind === 0xc0 || kind === 0xd0 ? 0 : d[i++];
        events.push({ tick, kind, channel, a, b: c });
      } else {
        throw new Error("damaged MIDI file");
      }
    }
    tracks.push({ name, events });
  }

  // ticks → seconds
  tempi.sort((a, b) => a.tick - b.tick);
  let seconds;
  if (division & 0x8000) {
    const perSecond = (256 - (division >> 8)) * (division & 255);
    seconds = (tick) => tick / perSecond;
  } else {
    let time = 0;
    for (let i = 0; i < tempi.length; i++) {
      if (i) time += (tempi[i].tick - tempi[i - 1].tick) * tempi[i - 1].micro / 1e6 / division;
      tempi[i].time = time;
    }
    seconds = (tick) => {
      let lo = 0, hi = tempi.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tempi[mid].tick <= tick) lo = mid; else hi = mid - 1; }
      return tempi[lo].time + (tick - tempi[lo].tick) * tempi[lo].micro / 1e6 / division;
    };
  }

  const parts = [];
  for (const track of tracks) {
    const channels = new Map();
    for (const e of track.events) {
      let part = channels.get(e.channel);
      if (!part) channels.set(e.channel, part = { channel: e.channel, program: 0, notes: [], expression: [], open: new Map(), pedal: false, held: [] });
      const t = seconds(e.tick);
      const release = (note) => {
        const list = part.open.get(note);
        const n = list && list.shift();
        if (!n) return;
        if (part.pedal) part.held.push(n); else n.off = t;
      };
      if (e.kind === 0xb0 && e.a === 11) part.expression.push([t, e.b]);
      if (e.kind === 0x90 && e.b > 0) {
        const n = { on: t, off: -1, note: e.a, vel: e.b / 127 };
        part.notes.push(n);
        if (!part.open.has(e.a)) part.open.set(e.a, []);
        part.open.get(e.a).push(n);
      } else if (e.kind === 0x80 || e.kind === 0x90) release(e.a);
      else if (e.kind === 0xc0) part.program = e.a;
      else if (e.kind === 0xb0 && e.a === 64) {
        part.pedal = e.b >= 64;
        if (!part.pedal) { for (const n of part.held) n.off = t; part.held.length = 0; }
      }
    }
    for (const part of channels.values()) {
      if (!part.notes.length) continue;
      for (const n of part.notes) if (n.off < 0) n.off = n.on + 0.5; // never released
      parts.push({ name: track.name || "Channel " + (part.channel + 1), channel: part.channel, program: part.program, notes: part.notes, expression: part.expression });
    }
  }
  const length = parts.reduce((m, p) => p.notes.reduce((x, n) => Math.max(x, n.off), m), 0);
  return { parts, seconds: length, bars: division & 0x8000 ? [] : grid(metres, marks, division, seconds, length) };
}

// Every bar of the file: { t, length (s), quarters, end: the last one before a marker }.
function grid(metres, marks, division, seconds, length) {
  metres.sort((a, b) => a.tick - b.tick);
  if (!metres.length || metres[0].tick) metres.unshift({ tick: 0, quarters: 4 });
  const bars = [];
  for (let tick = 0, m = 0; seconds(tick) < length && bars.length < 5000;) {
    while (m + 1 < metres.length && metres[m + 1].tick <= tick) m++;
    let next = tick + metres[m].quarters * division;
    if (m + 1 < metres.length) next = Math.min(next, metres[m + 1].tick);
    bars.push({ t: seconds(tick), length: seconds(next) - seconds(tick), quarters: (next - tick) / division, end: marks.some((x) => x > tick && x <= next) });
    tick = next;
  }
  return bars;
}

// ---- which instrument plays a part ---------------------------------------
// A plugin that has several instruments says so in its .vstai: "midiParts": ["Violin", "Viola", ...].
// The part's name, the MIDI file's program (General MIDI) or the drum channel picks one, else
// the lowest note does. The visitor can change it in the list.
const GM = {
  "piano": [0, 1, 2, 3, 4, 5], "harpsichord": [6, 7], "celesta": [8, 10], "glockenspiel": [9],
  "vibraphone": [11], "marimba": [12], "xylophone": [13], "tubular bells": [14],
  "organ": [16, 17, 18, 19, 20, 21, 22, 23], "guitar": [24, 25, 26, 27, 28, 29, 30, 31],
  "double bass": [32, 33, 34, 35, 36, 37, 38, 39, 43], "violin": [40, 44], "viola": [41], "cello": [42, 43],
  "pizzicato strings": [45], "harp": [46], "timpani": [47], "choir": [52, 53, 54],
  "trumpet": [56, 59], "trombone": [57], "tuba": [58], "french horn": [60, 61],
  "saxophone": [64, 65, 66, 67], "oboe": [68], "english horn": [69], "bassoon": [70], "clarinet": [71],
  "piccolo": [72], "flute": [73, 74, 75, 76, 77, 78, 79],
};
export function instrumentFor(part, file, instruments) {
  const names = instruments.map((name) => name.toLowerCase());
  const find = (word) => names.indexOf(word);
  if (part.channel === 9 && find("percussion") >= 0) return find("percussion");
  const own = find(part.name.trim().toLowerCase());
  if (own >= 0) return own;
  // program 0 is also what a file without any program change has: ask the names first then
  const byProgram = () => {
    for (const [word, programs] of Object.entries(GM)) if (programs.includes(part.program) && find(word) >= 0) return find(word);
    return -1;
  };
  if (part.program && byProgram() >= 0) return byProgram();
  const label = (part.name + " " + file).toLowerCase().replace(/[-_.]+/g, " ");
  for (const word of [...names].sort((a, b) => b.length - a.length)) {
    if (new RegExp("\\b" + word + "\\b").test(label)) return find(word);
  }
  if (byProgram() >= 0) return byProgram();
  const lowest = part.notes.reduce((m, n) => Math.min(m, n.note), 127);
  const word = lowest < 48 ? "cello" : lowest < 55 ? "viola" : "violin";
  return Math.max(0, find(word));
}

// several files at once: read as one score, with the bars of the one that has most of them. Gives every part as it is played.
export function perform(files, touch, soloist) {
  const parts = files.flatMap((m) => m.parts), bars = files.reduce((b, m) => (m.bars.length > b.length ? m.bars : b), []);
  return new Map(humanize(parts, bars, touch, undefined, soloist).map((part, i) => [parts[i], part]));
}

// ---- the panel above the plugin -----------------------------------------
// For a plugin with `instruments` the note id carries the key, the part and its instrument:
// key | part << 7 | (instrument + 1) << 11. Other plugins get the key number as the id.
export async function setupMidiPanel({ pluginId, instruments, start, send, setStatus, settings = () => {} }) {
  const bar = $("midiBar");
  bar.hidden = false;
  let loaded = [];     // { file, url, part, muted, instrument }
  let playing = false, position = 0, duration = 0, seeking = false, full = null;
  const FREE = 0.5;    // the slider's end: as freely as the soloists play whose recordings it learnt from. Twice that is chaos
  let touch = 0, played = [];   // the human touch 0..1, and every row's part as it is played with it

  // the network that plays like a soloist is fetched when it is first needed; without it the rules in human.js do the work
  let soloist = null, asked = null;
  const teach = () => (touch > 0 ? asked ||= Soloist.load().then((s) => { soloist = s; }, () => { asked = null; }) : Promise.resolve());

  // all that is loaded is one performance: its parts bend time together, also when each has a file of its own
  function rehearse() {
    const parts = perform([...new Set(loaded.map((row) => row.midi))], touch, soloist);
    played = loaded.map((row) => parts.get(row.part));
    duration = played.reduce((m, part) => part.notes.reduce((x, n) => Math.max(x, n.off), m), 0);
    position = Math.min(position, duration);
  }

  const clock = (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
  function show() {
    $("midiTime").textContent = clock(position) + " / " + clock(duration);
    if (!seeking) $("midiPos").value = duration ? Math.round(position / duration * 1000) : 0;
    $("midiPlay").textContent = playing ? "❚❚ Pause" : "▶ Play";
    for (const id of ["midiPlay", "midiStop", "midiPos", "midiClear"]) $(id).disabled = !loaded.length;
    $("midiGet").hidden = !full;
  }

  // events: [seconds, on, key, velocity, note id, part]; with on = 2 a controller: [seconds, 2, value, 0, number, part]
  function events() {
    const list = [];
    loaded.forEach((row, p) => {
      for (const n of played[p].notes) {
        const id = instruments ? n.note | (Math.min(15, p + 1) << 7) | ((row.instrument + 1) << 11) : n.note;
        list.push([n.on, 1, n.note, n.vel, id, p], [Math.max(n.off, n.on + 0.001), 0, n.note, 0, id, p]);
      }
      for (const [t, value] of played[p].expression) list.push([t, 2, value, 0, 11, p]);
    });
    const rank = [0, 2, 1]; // at one moment: releases, then controllers, then new notes
    return list.sort((a, b) => a[0] - b[0] || rank[a[1]] - rank[b[1]]);
  }
  const mutes = () => loaded.map((row) => row.muted);

  async function play() {
    await start();
    if (position >= duration) position = 0;
    playing = true;
    send({ type: "seq", events: events(), at: position, muted: mutes() });
    show();
  }
  function stop(rewind) {
    playing = false;
    if (rewind) position = 0;
    send({ type: "seqstop" });
    for (const dot of document.querySelectorAll("#midiList .dot")) dot.classList.remove("on");
    show();
  }

  function render() {
    const root = $("midiList");
    root.textContent = "";
    rehearse();
    loaded.forEach((row, p) => {
      const li = document.createElement("li");
      const on = document.createElement("input");
      on.type = "checkbox";
      on.checked = !row.muted;
      on.title = "Play this part";
      on.addEventListener("change", () => { row.muted = !on.checked; send({ type: "seqmute", muted: mutes() }); });
      const dot = document.createElement("span");
      dot.className = "dot";
      const name = document.createElement("b");
      name.textContent = row.part.name;
      const file = document.createElement(row.url ? "a" : "span");
      file.className = "file";
      file.textContent = row.file;
      if (row.url) { file.href = row.url; file.setAttribute("download", row.file); file.title = "Download this MIDI file"; }
      const count = document.createElement("span");
      count.className = "muted count";
      count.textContent = row.part.notes.length + " notes";
      const remove = document.createElement("button");
      remove.className = "drop";
      remove.textContent = "×";
      remove.title = "Remove";
      remove.addEventListener("click", () => { stop(false); loaded.splice(p, 1); full = null; render(); });
      li.append(on, dot, name);
      if (instruments) {
        const pick = document.createElement("select");
        pick.title = "The instrument that plays this part";
        instruments.forEach((label, i) => pick.appendChild(new Option(label, String(i))));
        pick.value = String(row.instrument);
        pick.addEventListener("change", () => {
          row.instrument = +pick.value;
          if (playing) send({ type: "seq", events: events(), at: position, muted: mutes() });
        });
        li.appendChild(pick);
      }
      li.append(file, count, remove);
      root.appendChild(li);
    });
    show();
  }

  function add(name, url, buffer, partName) {
    const midi = parseMidi(buffer);
    if (!midi.parts.length) throw new Error("no notes in " + name);
    for (const part of midi.parts) {
      if (partName && midi.parts.length === 1) part.name = partName;
      // drum tracks start muted when the file has other parts and the plugin has no drums
      const drums = instruments && instruments.includes("Percussion");
      loaded.push({ file: name, url, midi, part, muted: part.channel === 9 && midi.parts.length > 1 && !drums,
        instrument: instruments ? instrumentFor(part, name, instruments) : 0 });
    }
  }

  const clamp = (x) => Math.min(1, Math.max(0, +x || 0));
  async function loadExample(example) {
    stop(true);
    const next = await Promise.all(example.files.map(async (f) => {
      const url = "midi/" + f.file;
      const res = await fetch(url, { cache: "no-cache" });
      if (!res.ok) throw new Error("could not load " + f.file);
      return { f, url, buffer: await res.arrayBuffer() };
    }));
    loaded = [];
    for (const { f, url, buffer } of next) add(f.file.split("/").pop(), url, buffer, f.name);
    full = example.full;
    touch = clamp(example.human || 0);
    settings(example.params);
    $("midiHuman").value = Math.round(touch / FREE * 100);
    $("midiHumanValue").textContent = $("midiHuman").value + " %";
    await teach();
    if (full) { $("midiGet").href = "midi/" + full; $("midiGet").setAttribute("download", full); }
    render();
    credit(example);
  }

  // who typeset an example and under which licence: CC BY and BY-SA ask for this
  function credit(example) {
    const line = $("midiCredit");
    line.textContent = example && example.credit ? example.credit : "";
    line.hidden = !line.textContent;
    if (!example || !/^https:\/\//.test(example.source || "")) return;
    const link = document.createElement("a");
    link.href = example.source;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "source";
    line.append(" · ", link);
  }

  let examples = [];
  try { examples = await (await fetch("midi/index.json", { cache: "no-cache" })).json(); } catch { /* examples are optional */ }
  const select = $("midiDemo");
  select.textContent = "";
  const first = new Option("Example MIDI…", "");
  first.disabled = true;
  first.selected = true;
  select.appendChild(first);
  const groups = new Map();
  examples.forEach((e, i) => {
    let into = e.group ? groups.get(e.group) : select;
    if (!into) {
      into = document.createElement("optgroup");
      into.label = e.group;
      select.appendChild(into);
      groups.set(e.group, into);
    }
    into.appendChild(new Option(e.title, String(i)));
  });
  select.hidden = !examples.length;
  const fail = (e) => setStatus("MIDI: " + e.message);
  select.addEventListener("change", () => loadExample(examples[+select.value]).catch(fail));

  $("midiOpen").addEventListener("click", () => $("midiFile").click());
  $("midiFile").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    if (!files.length) return;
    stop(true);
    full = null;
    credit(null);
    settings(null);
    for (const f of files) {
      try {
        if (f.size > MAX_FILE) throw new Error(f.name + " is larger than 5 MB");
        add(f.name, "", await f.arrayBuffer());
      } catch (err) { fail(err); }
    }
    select.selectedIndex = 0;
    render();
  });
  $("midiPlay").addEventListener("click", () => { if (playing) stop(false); else play().catch(fail); });
  $("midiStop").addEventListener("click", () => stop(true));
  $("midiClear").addEventListener("click", () => { stop(true); loaded = []; full = null; select.selectedIndex = 0; credit(null); render(); });
  $("midiHuman").addEventListener("input", () => { $("midiHumanValue").textContent = $("midiHuman").value + " %"; });
  $("midiHuman").addEventListener("change", async () => {
    const wanted = $("midiHuman").value; touch = clamp(wanted / 100) * FREE;
    await teach();
    if ($("midiHuman").value !== wanted) return;      // moved again meanwhile
    const was = duration ? position / duration : 0;
    rehearse();
    position = was * duration;
    if (playing) send({ type: "seq", events: events(), at: position, muted: mutes() });
    show();
  });
  $("midiPos").addEventListener("input", () => { seeking = true; $("midiTime").textContent = clock($("midiPos").value / 1000 * duration) + " / " + clock(duration); });
  $("midiPos").addEventListener("change", () => {
    seeking = false;
    position = $("midiPos").value / 1000 * duration;
    if (playing) send({ type: "seq", events: events(), at: position, muted: mutes() });
    show();
  });

  const mine = examples.find((e) => (e.loadFor || []).includes(pluginId));
  if (mine) { select.value = String(examples.indexOf(mine)); await loadExample(mine).catch(fail); }
  show();

  // what the worklet reports
  return function onMessage(m) {
    if (!playing) return;
    if (m.type === "seqpos") {
      position = Math.min(m.t, duration);
      document.querySelectorAll("#midiList .dot").forEach((dot, p) => dot.classList.toggle("on", !!m.active[p]));
      show();
    } else if (m.type === "seqend") stop(true);
  };
}
