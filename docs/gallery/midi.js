// midi.js — MIDI file playback for the synths of the gallery.
//
// One or more .mid files can be loaded at once (the visitor's own, or an example from
// midi/index.json). Every track or channel of every file is one "part"; all parts play together.
// The notes are scheduled inside the AudioWorklet (worklet.js), so timing is sample accurate.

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
      if (!part) channels.set(e.channel, part = { channel: e.channel, program: 0, notes: [], open: new Map(), pedal: false, held: [] });
      const t = seconds(e.tick);
      const release = (note) => {
        const list = part.open.get(note);
        const n = list && list.shift();
        if (!n) return;
        if (part.pedal) part.held.push(n); else n.off = t;
      };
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
      parts.push({ name: track.name || "Channel " + (part.channel + 1), channel: part.channel, program: part.program, notes: part.notes });
    }
  }
  const length = parts.reduce((m, p) => p.notes.reduce((x, n) => Math.max(x, n.off), m), 0);
  return { parts, seconds: length };
}

// ---- which instrument plays a part ---------------------------------------
// A plugin that has several instruments says so in its .vstai: "midiParts": ["Violin", "Viola", ...].
// The MIDI file's program (General MIDI) or the part's name picks one, else the lowest note does.
// The visitor can change it in the list.
const GM = { violin: [40], viola: [41], cello: [42, 43] };
function instrumentFor(part, file, instruments) {
  const find = (word) => instruments.findIndex((name) => name.toLowerCase() === word);
  const label = (part.name + " " + file).toLowerCase();
  for (const [word, programs] of Object.entries(GM)) if (programs.includes(part.program) && find(word) >= 0) return find(word);
  for (const word of ["cello", "viola", "violin"]) if (label.includes(word) && find(word) >= 0) return find(word);
  const lowest = part.notes.reduce((m, n) => Math.min(m, n.note), 127);
  const word = lowest < 48 ? "cello" : lowest < 55 ? "viola" : "violin";
  return Math.max(0, find(word));
}

// ---- the panel above the plugin -----------------------------------------
// For a plugin with `instruments` the note id carries the key, the part and its instrument:
// key | part << 7 | (instrument + 1) << 11. Other plugins get the key number as the id.
export async function setupMidiPanel({ pluginId, instruments, start, send, setStatus }) {
  const bar = $("midiBar");
  bar.hidden = false;
  let loaded = [];     // { file, url, part, muted, instrument }
  let playing = false, position = 0, duration = 0, seeking = false, full = null;

  const clock = (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
  function show() {
    $("midiTime").textContent = clock(position) + " / " + clock(duration);
    if (!seeking) $("midiPos").value = duration ? Math.round(position / duration * 1000) : 0;
    $("midiPlay").textContent = playing ? "❚❚ Pause" : "▶ Play";
    for (const id of ["midiPlay", "midiStop", "midiPos", "midiClear"]) $(id).disabled = !loaded.length;
    $("midiGet").hidden = !full;
  }

  // events: [seconds, on, key, velocity, note id, part]
  function events() {
    const list = [];
    loaded.forEach((row, p) => {
      for (const n of row.part.notes) {
        const id = instruments ? n.note | (Math.min(15, p + 1) << 7) | ((row.instrument + 1) << 11) : n.note;
        list.push([n.on, 1, n.note, n.vel, id, p], [Math.max(n.off, n.on + 0.001), 0, n.note, 0, id, p]);
      }
    });
    return list.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // at one moment: releases first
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
    duration = loaded.reduce((m, row) => row.part.notes.reduce((x, n) => Math.max(x, n.off), m), 0);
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
      // drum tracks start muted when the file has other parts
      loaded.push({ file: name, url, part, muted: part.channel === 9 && midi.parts.length > 1,
        instrument: instruments ? instrumentFor(part, name, instruments) : 0 });
    }
  }

  async function loadExample(example) {
    stop(true);
    const next = await Promise.all(example.files.map(async (f) => {
      const url = "midi/" + f.file;
      const res = await fetch(url, { cache: "no-cache" });
      if (!res.ok) throw new Error("could not load " + f.file);
      return { f, url, buffer: await res.arrayBuffer() };
    }));
    loaded = [];
    for (const { f, url, buffer } of next) add(f.file, url, buffer, f.name);
    full = example.full;
    if (full) { $("midiGet").href = "midi/" + full; $("midiGet").setAttribute("download", full); }
    render();
  }

  let examples = [];
  try { examples = await (await fetch("midi/index.json", { cache: "no-cache" })).json(); } catch { /* examples are optional */ }
  const select = $("midiDemo");
  select.textContent = "";
  const first = new Option("Example MIDI…", "");
  first.disabled = true;
  first.selected = true;
  select.appendChild(first);
  examples.forEach((e, i) => select.appendChild(new Option(e.title, String(i))));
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
  $("midiClear").addEventListener("click", () => { stop(true); loaded = []; full = null; select.selectedIndex = 0; render(); });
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
