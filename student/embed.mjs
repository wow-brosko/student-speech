// SPDX-License-Identifier: GPL-3.0-or-later
import { SpeechEngine, Transcript } from "./engine.mjs";
import { qualify, invalidate, simdModule } from "./benchmark.mjs";

const protocol = "student-speech-v1";
const maxSamples = 16000;
const maxBuffered = 48000;
const maxSessionSamples = 4800000;
const languages = new Set(["en", "ru", "uk"]);

function originAllowed(list, origin) {
  if (!Array.isArray(list)) return false;
  return list.some((item) => {
    try { return typeof item === "string" && item === origin && new URL(item).origin === item; }
    catch { return false; }
  });
}

function canRun() {
  return Boolean(isSecureContext && globalThis.Worker && globalThis.WebAssembly?.validate(simdModule)
    && globalThis.DecompressionStream && globalThis.crypto?.subtle);
}

function handle(port) {
  let state = "idle";
  let engine;
  let active;
  let cacheVersion;
  let timeout;
  let generation = 0;
  let lastId = 0;

  function send(type, id, fields = {}) {
    port.postMessage({ protocol, type, id, ...fields });
  }

  function reset() {
    generation++;
    clearTimeout(timeout);
    engine?.close();
    engine = undefined;
    active = undefined;
    state = "idle";
  }

  async function cancelTake() {
    if (state === "idle" || state === "ready") return state === "ready";
    if (state === "preparing") { reset(); return false; }
    const version = ++generation;
    clearTimeout(timeout);
    active = undefined;
    state = "cancelling";
    try {
      await engine.request("cancel");
      if (generation !== version) return false;
      state = "ready";
      return true;
    } catch {
      if (generation === version) reset();
      return false;
    }
  }

  function failure(id, code) {
    const text = active?.lastText ?? "";
    if (["engine_failed", "buffer_full", "session_expired"].includes(code) && cacheVersion) invalidate(cacheVersion);
    reset();
    send("error", id, { code, text });
  }

  const close = () => { reset(); port.close(); };
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) close();
    else if (["starting", "recording", "stopping"].includes(state)) void cancelTake();
  });

  function sendPcm(samples, id, take) {
    const sequence = take.seq++;
    take.outstanding += samples.length;
    const length = samples.length;
    engine.request("audio", { pcm: samples }, [samples.buffer]).then((events) => {
      if (active !== take) return;
      take.outstanding -= length;
      const text = take.transcript.update(events);
      if (text !== take.lastText) {
        take.lastText = text;
        send("partial", id, { text, sequence, session: take.id });
      }
      send("ack", id, { sequence, session: take.id });
    }).catch(() => { if (active === take) failure(id, "engine_failed"); });
  }

  port.onmessageerror = close;
  port.onmessage = async ({ data }) => {
    if (!data || data.protocol !== protocol || !Number.isSafeInteger(data.id) || data.id <= lastId
      || typeof data.type !== "string") return;
    lastId = data.id;
    const { type, id } = data;
    if (type === "availability") {
      send("availability", id, { available: canRun() });
      return;
    }
    if (type === "cancel") {
      send("cancelled", id, { ready: await cancelTake() });
      return;
    }
    if (type === "release") {
      reset();
      send("released", id);
      return;
    }
    const version = generation;
    try {
      if (type === "prepare" && state === "idle" && canRun()) {
        state = "preparing";
        engine = new SpeechEngine();
        const candidate = engine;
        let lastProgress = -1;
        const revision = await candidate.load(
          (ratio) => {
            const percent = ratio == null ? -1 : Math.floor(ratio * 100);
            if (generation === version && (percent === 100 || percent >= lastProgress + 2)) {
              lastProgress = percent;
              send("progress", id, { ratio: ratio ?? null });
            }
          },
          () => { if (generation === version) send("initializing", id); },
        );
        if (generation !== version) return;
        send("testing", id);
        cacheVersion = protocol + ":" + revision;
        const measurement = await qualify(candidate, cacheVersion);
        if (generation !== version) return;
        state = "ready";
        send("ready", id, { version: revision, rtf: measurement.rtf, firstMs: measurement.firstMs });
        return;
      }
      if (type === "start" && state === "ready" && languages.has(data.language)) {
        state = "starting";
        await engine.request("start", { language: data.language });
        if (generation !== version) return;
        active = { id, seq: 0, received: 0, outstanding: 0, transcript: new Transcript(), lastText: "" };
        timeout = setTimeout(() => failure(id, "session_expired"), 310_000);
        state = "recording";
        send("started", id, { session: id });
        return;
      }
      if (state === "recording" && data.session === active.id && type === "audio") {
        if (!(data.pcm instanceof ArrayBuffer) || !data.pcm.byteLength
          || data.pcm.byteLength % 4 || data.pcm.byteLength > maxSamples * 4
          || data.sequence !== active.seq) {
          failure(id, "invalid_audio");
          return;
        }
        const samples = new Float32Array(data.pcm);
        if (active.received + samples.length > maxSessionSamples) {
          failure(id, "invalid_audio");
          return;
        }
        if (active.outstanding + samples.length > maxBuffered) {
          failure(id, "buffer_full");
          return;
        }
        for (const sample of samples) {
          if (!Number.isFinite(sample) || Math.abs(sample) > 1) {
            failure(id, "invalid_audio");
            return;
          }
        }
        active.received += samples.length;
        sendPcm(samples, id, active);
        return;
      }
      if (state === "recording" && data.session === active.id && type === "stop") {
        const take = active;
        state = "stopping";
        const events = await engine.request("stop");
        if (generation !== version) return;
        const text = take.transcript.update(events);
        active = undefined;
        clearTimeout(timeout);
        state = "ready";
        send("final", id, { text, session: take.id });
        return;
      }
      send("error", id, { code: "invalid_state", text: "" });
    } catch (error) {
      if (generation !== version) return;
      const readinessCode = ["device_too_slow", "benchmark_unavailable", "benchmark_transcript_unconfirmed"];
      failure(id, readinessCode.includes(error.message) ? error.message
        : type === "prepare" ? "prepare_failed" : "engine_failed");
    }
  };
  send("connected", 0);
}

if (window.parent !== window) {
  // Register before the independent config read so a fast parent cannot lose its handshake.
  const parents = fetch(new URL("./embed-parents.json", import.meta.url), {
    credentials: "same-origin", redirect: "error", cache: "no-store",
  }).then((response) => response.ok ? response.json() : []).catch(() => []);
  let connected = false;
  window.addEventListener("message", async (event) => {
    if (event.source !== window.parent || event.data?.protocol !== protocol
      || event.data?.type !== "connect" || event.ports.length !== 1) return;
    const port = event.ports[0];
    const allow = originAllowed(await parents, event.origin);
    if (!allow || connected) {
      port.close();
      return;
    }
    connected = true;
    handle(port);
  });
}
