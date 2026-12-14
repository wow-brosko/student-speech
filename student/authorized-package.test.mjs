import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const candidate = new URL("./", import.meta.url);
const signal = new AbortController().signal;
const asset = Uint8Array.of(10, 20, 30);
const assetHash = createHash("sha256").update(asset).digest("hex");

test("the frame and engine use only the engine origin's session on protected static requests", async () => {
  const observed = [];
  const manifest = JSON.parse(await readFile(new URL("assets.json", candidate)));
  manifest.files["models/en-ru-uk.tzf.gz"] = assetHash;
  const benchmark = await readFile(new URL("benchmark.pcm", candidate));
  const cache = new Map();
  globalThis.caches = {
    async open() {
      return {
        async match(key) { return cache.get(key)?.clone(); },
        async put(key, value) { cache.set(key, value.clone()); },
      };
    },
  };
  let allowed = true;
  globalThis.window = { parent: {}, addEventListener() {} };
  globalThis.fetch = async (target, options) => {
    const path = new URL(target);
    assert.ok(path.href.startsWith(candidate.href));
    observed.push(path.pathname.split("/").at(-1));
    if (options.credentials !== "same-origin" || !allowed) return new Response(null, {status: 401});
    assert.equal(options.redirect, "error");
    switch (observed.at(-1)) {
      case "assets.json": return Response.json(manifest);
      case "embed-parents.json": return Response.json(["https://ai.abrosko.ru"]);
      case "en-ru-uk.tzf.gz": return new Response(asset);
      case "benchmark.pcm": return new Response(benchmark);
      default: assert.fail("Unexpected resource " + path);
    }
  };
  await import(new URL("embed.mjs", candidate));
  const engine = await import(new URL("engine.mjs", candidate));
  const benchmarkModule = await import(new URL("benchmark.mjs", candidate));
  const config = await engine.loadManifest(signal);
  assert.deepEqual(new Uint8Array(await engine.fetchFile("en-ru-uk.tzf.gz", config, signal)), asset);
  assert.deepEqual(new Uint8Array(await engine.fetchFile("en-ru-uk.tzf.gz", config, signal)), asset);
  await assert.rejects(benchmarkModule.qualify({
    async request(kind) {
      assert.equal(kind, "benchmark");
      throw new Error("stop after verifying protected benchmark bytes");
    },
  }, config.version), {message: "device_too_slow"});
  assert.deepEqual(observed, ["embed-parents.json", "assets.json", "en-ru-uk.tzf.gz", "benchmark.pcm"]);
  allowed = false;
  await assert.rejects(engine.loadManifest(signal), {message: "manifest_unavailable"});
});
