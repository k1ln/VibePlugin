// ahead.js — runs a heavy plugin in a thread of its own, ahead of the sound card.
//
// In the audio thread every block of 128 samples has 2.7 ms and not a moment more: a dense chord of an orchestra overruns that even when there is time
// enough on average, and it crackles. Here the very same engine (worklet.js) works in a Worker and keeps a stock of finished sound: about 30 ms while you
// play by hand, a quarter of a second while a MIDI file plays (its notes are known). The audio thread (feeder.js) only hands it on.
self.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: report, onmessage: null }; } };
let engine = null, Engine = null;
self.registerProcessor = (name, C) => { Engine = C; };
self.sampleRate = 48000;
importScripts("worklet.js");

const PACK = 4;                       // render quanta in one parcel
let feeder = null, sent = 0, used = 0, epoch = 0, rate = 48000, pumping = false;
const stock = () => (sent - used) / rate;                                  // seconds of sound waiting
const wanted = () => (engine && engine.seq ? 0.25 : 0.03);

// what the engine tells the page (position in the file, the display) belongs to sound that is heard only later
function report(m) {
  const at = epoch, wait = stock() * 1000;
  if ((m.type === "seqpos" || m.type === "display" || m.type === "seqend") && wait > 5) setTimeout(() => { if (at === epoch || m.type === "display") postMessage(m); }, wait);
  else postMessage(m);
}

const again = new MessageChannel();   // comes back at once, but lets waiting messages in first (setTimeout would sleep 4 ms)
again.port1.onmessage = () => { pumping = false; pump(); };
function pump() {
  if (pumping || !feeder || !engine) return;
  if (!engine.ready) { if (engine.reloading) setTimeout(pump, 50); return; }  // it trapped and is being built anew
  if (stock() >= wanted()) return;
  const l = new Float32Array(PACK * 128), r = new Float32Array(PACK * 128);
  for (let q = 0; q < PACK; q++) engine.process([], [[l.subarray(q * 128, q * 128 + 128), r.subarray(q * 128, q * 128 + 128)]]);
  sent += PACK * 128;
  feeder.postMessage({ epoch, l, r }, [l.buffer, r.buffer]);
  pumping = true; again.port2.postMessage(0);
}

self.onmessage = async ({ data: m }) => {
  if (m.type === "feeder") {
    feeder = m.port;
    feeder.onmessage = (e) => { if (e.data.epoch === epoch) { used = e.data.used; pump(); } };
    return;
  }
  if (!engine) engine = new Engine();
  if (m.type === "load") self.sampleRate = rate = m.sampleRate;
  if (m.type === "seq" || m.type === "seqstop") { epoch++; sent = used = 0; feeder.postMessage({ epoch }); } // another place in the file: the stock is stale
  await engine.port.onmessage({ data: m });
  pump();
};
