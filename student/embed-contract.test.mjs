// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Transcript } from "./engine.mjs";

const protocol = "student-speech-v1";
const ORIGIN = "https://parent.example";
const source = readFileSync(new URL("./embed.mjs", import.meta.url), "utf8")
  .replace(/^import .*$/gm, "")
  .replaceAll("import.meta.url", "'https://embed.example/embed.mjs'");
const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

function boot({ allowed = [ORIGIN] } = {}) {
  const listeners = {};
  const timers = new Map();
  let timerId = 0;
  const parent = {};
  const window = { parent, addEventListener(type, fn) { listeners[type] = fn; } };
  const engines = [];
  const log = { pcm: [] };
  class SpeechEngine {
    constructor() {
      this.loads = deferred();
      this.requests = [];
      this.closed = false;
      engines.push(this);
    }
    load() { return this.loads.promise; }
    request(type, payload) {
      if (type === "audio") log.pcm.push(Array.from(payload.pcm));
      const d = deferred();
      this.requests.push({ type, payload, ...d });
      return d.promise;
    }
    close() { this.closed = true; }
  }
  const qualifyGate = deferred();
  const qualify = () => qualifyGate.promise;
  const fakeGlobal = {
    Worker: class {}, WebAssembly: { validate: () => true },
    DecompressionStream: class {}, crypto: { subtle: {} },
  };
  const fetch = async () => ({ ok: true, json: async () => allowed });
  const fn = new Function("window", "fetch", "SpeechEngine", "Transcript", "qualify", "invalidate", "simdModule",
    "setTimeout", "clearTimeout", "isSecureContext", "globalThis", source);
  fn(window, fetch, SpeechEngine, Transcript, qualify, () => {}, new Uint8Array(),
    (cb) => { timers.set(++timerId, cb); return timerId; },
    (id) => timers.delete(id), true, fakeGlobal);

  function makePort() {
    return {
      sent: [], closed: false,
      postMessage(m) { this.sent.push(m); },
      close() { this.closed = true; },
    };
  }
  async function connect({ source: src = parent, origin = ORIGIN, ports } = {}) {
    const list = ports ?? [makePort()];
    await listeners.message({ source: src, origin, data: { protocol, type: "connect" }, ports: list });
    await flush();
    return list;
  }
  return { connect, makePort, engines, log, timers, qualifyGate, parent, listeners };
}

const types = (port) => port.sent.map((m) => m.type);
const send = async (port, data) => { void port.onmessage({ data: { protocol, ...data } }); await flush(); };

async function ready(h) {
  const [port] = await h.connect();
  await send(port, { type: "prepare", id: 1 });
  h.engines[0].loads.resolve("rev1");
  await flush();
  h.qualifyGate.resolve({ rtf: 0.5, firstMs: 10 });
  await flush();
  return port;
}

test("rejects non-parent source and unauthorized origin", async () => {
  const h = boot();
  const [a] = await h.connect({ source: {} });
  assert.equal(a.onmessage, undefined);
  assert.equal(a.closed, false);
  const [b] = await h.connect({ origin: "https://evil.example" });
  assert.equal(b.closed, true);
  assert.equal(b.onmessage, undefined);
  assert.deepEqual(b.sent, []);
});

test("accepts exactly one port from an allowed origin", async () => {
  const h = boot();
  const two = await h.connect({ ports: [h.makePort(), h.makePort()] });
  assert.equal(two[0].onmessage, undefined);
  const [first] = await h.connect();
  assert.deepEqual(first.sent, [{ protocol, type: "connected", id: 0 }]);
  const [second] = await h.connect();
  assert.equal(second.closed, true);
  assert.equal(second.onmessage, undefined);
});

test("requires explicit strictly monotonic ids", async () => {
  const h = boot();
  const [port] = await h.connect();
  await send(port, { type: "availability" });
  await send(port, { type: "availability", id: 0 });
  await send(port, { type: "availability", id: 5 });
  await send(port, { type: "availability", id: 5 });
  await send(port, { type: "availability", id: 3 });
  assert.deepEqual(port.sent.slice(1).map((m) => [m.type, m.id]), [["availability", 5]]);
  assert.equal(port.sent[1].available, true);
});

test("wrong session and duplicate sequence do not reapply pcm", async () => {
  const h = boot();
  const port = await ready(h);
  const engine = h.engines[0];
  await send(port, { type: "start", id: 2, language: "en" });
  engine.requests.find((r) => r.type === "start").resolve([]);
  await flush();
  assert.equal(port.sent.at(-1).type, "started");
  const pcm = () => new Float32Array([0.25, -0.5]).buffer;

  await send(port, { type: "audio", id: 3, session: 99, sequence: 0, pcm: pcm() });
  assert.equal(port.sent.at(-1).code, "invalid_state");
  assert.equal(h.log.pcm.length, 0);

  await send(port, { type: "audio", id: 4, session: 2, sequence: 0, pcm: pcm() });
  assert.deepEqual(h.log.pcm, [[0.25, -0.5]]);
  await send(port, { type: "audio", id: 5, session: 2, sequence: 0, pcm: pcm() });
  assert.equal(port.sent.at(-1).type, "error");
  assert.equal(port.sent.at(-1).code, "invalid_audio");
  assert.equal(h.log.pcm.length, 1);
  assert.equal(engine.closed, true);
});

test("partial, ack and final are ordered", async () => {
  const h = boot();
  const port = await ready(h);
  const engine = h.engines[0];
  await send(port, { type: "start", id: 2, language: "ru" });
  engine.requests.find((r) => r.type === "start").resolve([]);
  await flush();
  await send(port, { type: "audio", id: 3, session: 2, sequence: 0, pcm: new Float32Array([0.1]).buffer });
  engine.requests.find((r) => r.type === "audio").resolve([{ type: "commit", words: [{ text: "hi" }] }]);
  await flush();
  await send(port, { type: "stop", id: 4, session: 2 });
  engine.requests.find((r) => r.type === "stop").resolve([{ type: "commit", words: [{ text: "there" }] }]);
  await flush();
  const tail = port.sent.slice(-4);
  assert.deepEqual(tail.map((m) => m.type), ["started", "partial", "ack", "final"]);
  assert.equal(tail[1].text, "hi");
  assert.equal(tail[1].sequence, 0);
  assert.equal(tail[2].sequence, 0);
  assert.equal(tail[3].text, "hi there");
  assert.equal(tail[3].session, 2);
  for (const t of h.timers.values()) assert.equal(typeof t, "function");
});

test("cancel ignores late preparation", async () => {
  const h = boot();
  const [port] = await h.connect();
  await send(port, { type: "prepare", id: 1 });
  const engine = h.engines[0];
  await send(port, { type: "cancel", id: 2 });
  assert.equal(port.sent.at(-1).type, "cancelled");
  assert.equal(engine.closed, true);
  engine.loads.resolve("late");
  h.qualifyGate.resolve({ rtf: 1, firstMs: 1 });
  await flush();
  assert.deepEqual(types(port), ["connected", "cancelled"]);
  h.timers.clear();
});
