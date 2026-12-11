// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

function load(rate) {
  let Processor;
  const sent = [];
  const context = {
    sampleRate: rate,
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (m) => sent.push(structuredClone(m)) }; } },
    registerProcessor: (_, cls) => { Processor = cls; },
    Float32Array, Math,
  };
  vm.runInNewContext(readFileSync(new URL("./microphone-worklet.js", import.meta.url), "utf8"), context);
  return { node: new Processor(), sent };
}

test("flush sends final short frame before the acknowledgement", () => {
  const { node, sent } = load(16000);
  node.process([[new Float32Array([0.1, 0.2, 0.3])]]);
  node.port.onmessage({ data: { type: "flush", id: 7 } });
  const last = sent.at(-1);
  assert.deepEqual(last, { type: "flushed", id: 7 });
  const pcm = sent.slice(0, -1);
  assert.equal(pcm.length, 1);
  assert.ok(pcm[0] instanceof Float32Array);
  assert.equal(pcm[0].length, 3);
  assert.ok(Math.abs(pcm[0][2] - 0.3) < 1e-6);
});

test("flush without pending audio only acknowledges and does not duplicate frames", () => {
  const { node, sent } = load(16000);
  node.port.onmessage({ data: { type: "flush", id: 1 } });
  node.port.onmessage({ data: { type: "flush", id: 2 } });
  assert.deepEqual(sent, [{ type: "flushed", id: 1 }, { type: "flushed", id: 2 }]);
});
