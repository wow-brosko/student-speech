// SPDX-License-Identifier: GPL-3.0-or-later
import { Transcript } from "./engine.mjs";

const digest = "c687a88d7e90f6fa004e1335661ac1c5e5acba6be015880cb7a5e6e7813329d7";
const fixtureSize = 51176;
const ttl = 24 * 60 * 60 * 1000;

export async function qualify(engine, version) {
  const key = "student-speech-benchmark:" + version + ":" + digest;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved?.until > Date.now() && Number.isFinite(saved.rtf) && saved.rtf <= 0.8
      && Number.isFinite(saved.firstMs) && saved.firstMs <= 1200) return saved;
  } catch {}

  const response = await fetch(new URL("./benchmark.pcm", import.meta.url), {
    credentials: "omit", redirect: "error", cache: "force-cache", signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error("benchmark_unavailable");
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== fixtureSize) throw new Error("benchmark_unavailable");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  if (Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("") !== digest) {
    throw new Error("benchmark_unavailable");
  }
  const samples = new DataView(buffer);
  const transcript = new Transcript();
  let firstMs;
  const started = performance.now();
  await engine.request("start", { language: "en" }, [], 1400);
  const pending = [];
  for (let offset = 0; offset < buffer.byteLength; offset += 3200) {
    const block = new Float32Array(Math.min(1600, (buffer.byteLength - offset) / 2));
    for (let i = 0; i < block.length; i++) block[i] = samples.getInt16(offset + 2 * i, true) / 32768;
    pending.push(engine.request("audio", { pcm: block }, [block.buffer], 2000).then((events) => {
      if (transcript.update(events) && firstMs === undefined) firstMs = performance.now() - started;
    }));
  }
  await Promise.all(pending);
  const final = transcript.update(await engine.request("stop", {}, [], 1400));
  const elapsed = performance.now() - started;
  const rtf = elapsed / (buffer.byteLength / 32);
  firstMs ??= elapsed;
  if (!/open|window/i.test(final)) throw new Error("benchmark_transcript_unconfirmed");
  if (rtf > 0.8 || firstMs > 1200) throw new Error("device_too_slow");
  const result = { rtf: Math.round(rtf * 1000) / 1000, firstMs: Math.round(firstMs), until: Date.now() + ttl };
  try { localStorage.setItem(key, JSON.stringify(result)); } catch {}
  return result;
}
