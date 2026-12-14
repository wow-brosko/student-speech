// SPDX-License-Identifier: GPL-3.0-or-later
import { Transcript } from "./engine.mjs";

const digest = "c687a88d7e90f6fa004e1335661ac1c5e5acba6be015880cb7a5e6e7813329d7";
const fixtureSize = 51176;
const maxRtf = 0.9;
// A tiny module that returns a v128, to test SIMD before downloading any weights.
export const simdModule = Uint8Array.from([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11]);

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Only a SHA-256 of coarse runtime traits is stored, never the raw user agent.
async function cacheKey(version) {
  const runtime = JSON.stringify([
    navigator.userAgent, navigator.hardwareConcurrency ?? null, navigator.deviceMemory ?? null,
    Boolean(globalThis.WebAssembly?.validate(simdModule)),
  ]);
  const fingerprint = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(runtime)));
  return "student-speech-benchmark:worker-v2:" + version + ":" + digest + ":" + fingerprint;
}

export async function invalidate(version) {
  try { localStorage.removeItem(await cacheKey(version)); } catch {}
}

export async function qualify(engine, version) {
  let key;
  try {
    key = await cacheKey(version);
    const saved = JSON.parse(localStorage.getItem(key));
    if (Number.isFinite(saved?.rtf) && saved.rtf <= maxRtf
      && Number.isFinite(saved.firstMs) && saved.firstMs <= 1200) return saved;
  } catch {}

  const response = await fetch(new URL("./benchmark.pcm", import.meta.url), {
    credentials: "same-origin", redirect: "error", cache: "force-cache", signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error("benchmark_unavailable");
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== fixtureSize) throw new Error("benchmark_unavailable");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  if (Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("") !== digest) {
    throw new Error("benchmark_unavailable");
  }
  const samples = new DataView(buffer);
  const pcm = new Float32Array(buffer.byteLength / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = samples.getInt16(i * 2, true) / 32768;
  let result;
  try { result = await engine.request("benchmark", { pcm }, [pcm.buffer], 2500); }
  catch { throw new Error("device_too_slow"); }
  const final = new Transcript().update(result.events);
  const { firstMs } = result;
  const rtf = result.elapsed / (buffer.byteLength / 32);
  if (!/open|window/i.test(final)) throw new Error("benchmark_transcript_unconfirmed");
  if (rtf > maxRtf || firstMs > 1200) throw new Error("device_too_slow");
  const measurement = { rtf: Math.round(rtf * 1000) / 1000, firstMs: Math.round(firstMs) };
  try { if (key) localStorage.setItem(key, JSON.stringify(measurement)); } catch {}
  return measurement;
}
