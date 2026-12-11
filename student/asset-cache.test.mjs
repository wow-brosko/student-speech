// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

globalThis.Worker = class { terminate() {} };
const { fetchFile, loadManifest } = await import("./engine.mjs");

const sha = (b) => createHash("sha256").update(b).digest("hex");
const good = new TextEncoder().encode("good-model");
const file = "en-ru-uk.tzf.gz";
const manifest = () => ({
  version: "a".repeat(40),
  digests: new Map([[file, sha(good)], ["tinyasr.wasm", sha(good)]]),
});

function fakeCaches(store) {
  globalThis.caches = {
    open: async () => ({
      match: async (k) => store.has(k) ? new Response(store.get(k)) : undefined,
      put: async (k, r) => { store.set(k, new Uint8Array(await r.arrayBuffer())); },
      delete: async (k) => store.delete(k),
    }),
  };
}
function fakeFetch(bodies) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(init.cache);
    return new Response(bodies.shift());
  };
  return calls;
}
const signal = new AbortController().signal;

test("corrupt cache entry evicted, one reload retry, re-cached", async () => {
  const store = new Map();
  fakeCaches(store);
  const m = manifest();
  const key = `${new URL(`./assets/${file}`, import.meta.url).href}?sha256=${sha(good)}`;
  store.set(key, new TextEncoder().encode("bad"));
  const calls = fakeFetch([good]);
  const out = new Uint8Array(await fetchFile(file, m, signal));
  assert.deepEqual(out, good);
  assert.deepEqual(calls, ["reload"]);
  assert.deepEqual(store.get(key), good);
});

test("corrupt network asset fails and is never cached", async () => {
  const store = new Map();
  fakeCaches(store);
  const calls = fakeFetch([new TextEncoder().encode("evil")]);
  await assert.rejects(fetchFile(file, manifest(), signal), /asset_corrupt/);
  assert.equal(calls.length, 1);
  assert.equal(store.size, 0);
});

test("cache put quota error degrades to verified uncached load", async () => {
  globalThis.caches = {
    open: async () => ({
      match: async () => undefined,
      put: async () => { throw new Error("QuotaExceededError"); },
      delete: async () => true,
    }),
  };
  fakeFetch([good]);
  assert.deepEqual(new Uint8Array(await fetchFile(file, manifest(), signal)), good);
});

test("malformed or incomplete manifest rejected", async () => {
  for (const body of [
    { upstream: "x", files: {} },
    { upstream: "a".repeat(40), files: { "web/tinyasr.wasm": "00" } },
    { upstream: "a".repeat(40), files: {} },
  ]) {
    globalThis.fetch = async () => new Response(JSON.stringify(body));
    await assert.rejects(loadManifest(signal), /manifest_invalid/);
  }
});
