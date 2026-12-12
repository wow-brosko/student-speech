// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { invalidate, qualify } from "./benchmark.mjs";

test("successful device benchmark survives time and is invalidated by engine or environment changes", async (t) => {
  const values = new Map();
  const features = { userAgent: "Chromium fixture", hardwareConcurrency: 4 };
  const fixture = readFileSync(new URL("./benchmark.pcm", import.meta.url));
  const original = Object.getOwnPropertyDescriptors(globalThis);
  for (const [name, value] of Object.entries({
    navigator: features,
    localStorage: {
      getItem: (key) => values.get(key),
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
    fetch: async () => new Response(fixture),
  })) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    t.after(() => {
      if (original[name]) Object.defineProperty(globalThis, name, original[name]);
      else delete globalThis[name];
    });
  }
  let runs = 0;
  const engine = { request: async () => {
    runs++;
    return { elapsed: 500, firstMs: 50, events: [{ type: "commit", words: [{ text: "window" }] }] };
  } };
  const first = await qualify(engine, "release-one");
  t.mock.method(Date, "now", () => 4 * 86400_000);
  assert.deepEqual(await qualify(engine, "release-one"), first);
  assert.equal(runs, 1);
  await qualify(engine, "release-two");
  assert.equal(runs, 2);
  features.hardwareConcurrency = 2;
  await qualify(engine, "release-one");
  assert.equal(runs, 3);
  await invalidate("release-one");
  await qualify(engine, "release-one");
  assert.equal(runs, 4);
});
