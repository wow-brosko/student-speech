// SPDX-License-Identifier: GPL-3.0-or-later
const assetDir = new URL("./assets/", import.meta.url);
const manifestUrl = new URL("./assets.json", import.meta.url);
const modelFile = "en-ru-uk.tzf.gz";
const relaxedFile = "tinyasr-relaxed.wasm";
// The standalone owner preview uses HTTP authentication on its own origin.
const credentials = new URL(import.meta.url).pathname.startsWith("/preview/") ? "same-origin" : "omit";
// Explicit allow-list: served file name -> manifest key.
const allowedFiles = {
  "tinyasr.wasm": "web/tinyasr.wasm",
  [modelFile]: "models/en-ru-uk.tzf.gz",
  "silero_vad.onnx.gz": "models/silero_vad.onnx.gz",
  "tinypar.tpar.gz": "models/tinypar.tpar.gz",
};

// Trusted same-origin release metadata; shape is still validated (fail closed).
// Hashing needs WebCrypto (crypto.subtle), which browsers expose only in secure
// contexts (HTTPS or localhost). Without it loading fails; nothing is skipped.
export async function loadManifest(signal) {
  const response = await fetch(manifestUrl, {
    signal, credentials, redirect: "error", cache: "force-cache",
  });
  if (!response.ok) throw new Error("manifest_unavailable");
  let data;
  try { data = await response.json(); } catch { throw new Error("manifest_invalid"); }
  const files = data?.files;
  if (typeof data?.upstream !== "string" || !/^[0-9a-f]{40}$/.test(data.upstream) ||
      !files || typeof files !== "object" || Array.isArray(files)) {
    throw new Error("manifest_invalid");
  }
  const digests = new Map();
  for (const [file, key] of Object.entries(allowedFiles)) {
    const digest = Object.hasOwn(files, key) ? files[key] : undefined;
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) throw new Error("manifest_invalid");
    digests.set(file, digest);
  }
  const relaxedKey = "web/" + relaxedFile;
  if (Object.hasOwn(files, relaxedKey)) {
    const digest = files[relaxedKey];
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) throw new Error("manifest_invalid");
    digests.set(relaxedFile, digest);
  }
  return { version: data.upstream, digests };
}

async function sha256Hex(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("webcrypto_unavailable");
  const hash = new Uint8Array(await subtle.digest("SHA-256", bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function verified(bytes, digest) {
  if (await sha256Hex(bytes) !== digest) throw new Error("asset_corrupt");
  return bytes;
}

async function openModelCache(manifest) {
  try { return await caches.open(`student-speech-model-${manifest.version}`); } catch { return undefined; }
}

async function download(url, signal, progress, mode) {
  const response = await fetch(url, {
    signal, credentials, redirect: "error", cache: mode,
  });
  if (!response.ok) throw new Error("asset_unavailable");
  if (!progress || !response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    progress?.(1);
    return bytes;
  }
  const reader = response.body.getReader();
  const total = Number(response.headers.get("Content-Length"));
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    progress(total ? Math.min(received / total, 1) : undefined);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function fetchFile(file, manifest, signal, progress) {
  const digest = manifest.digests.get(file);
  if (!digest) throw new Error("asset_not_allowed");
  const url = new URL(file, assetDir);
  const cache = file === modelFile ? await openModelCache(manifest) : undefined;
  const key = `${url.href}?sha256=${digest}`;
  let mode = "force-cache";
  const cached = await cache?.match(key).catch(() => undefined);
  if (cached) {
    try {
      const bytes = await verified(new Uint8Array(await cached.arrayBuffer()), digest);
      progress?.(1);
      return bytes.buffer;
    } catch (error) {
      if (signal.aborted || error.message === "webcrypto_unavailable") throw error;
      // Corrupt or unreadable entry: evict only it, one verified retry bypassing HTTP cache.
      await cache.delete(key).catch(() => {});
      mode = "reload";
    }
  }
  const bytes = await verified(await download(url, signal, progress, mode), digest);
  if (cache && !signal.aborted) {
    try { await cache.put(key, new Response(bytes.slice())); } catch {}
  }
  return bytes.buffer;
}

function inflate(compressed) {
  const header = new Uint8Array(compressed, 0, Math.min(2, compressed.byteLength));
  if (header[0] !== 0x1f || header[1] !== 0x8b) return compressed;
  return new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

export class Transcript {
  committed = [];
  preview = [];

  update(events) {
    for (const event of events) {
      if (event.type === "commit") {
        this.committed.push(...event.words);
        this.preview = [];
      } else if (event.type === "replace") {
        this.committed = event.words.slice();
        this.preview = [];
      } else if (event.type === "partial") {
        this.preview = [...event.open, ...event.tail];
      }
    }
    return this.committed.concat(this.preview).map((word, i) =>
      (i && !word.join && !word.text.startsWith("\n") ? " " : "") + word.text
    ).join("");
  }
}

export class SpeechEngine {
  worker = new Worker(new URL("./asr-worker.js", import.meta.url));
  pending = new Map();
  counter = 0;
  closed = false;
  downloads = new AbortController();

  constructor() {
    this.worker.onmessage = ({ data }) => {
      const request = this.pending.get(data.id);
      if (!request) return;
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.measurement ? { events: data.events, ...data.measurement } : data.events);
    };
    this.worker.onerror = () => this.close("worker_crashed");
    this.worker.onmessageerror = () => this.close("worker_crashed");
  }

  async load(progress, initializing) {
    const timeout = setTimeout(() => this.downloads.abort(), 90_000);
    const signal = this.downloads.signal;
    try {
      const manifest = await loadManifest(signal);
      const standard = "tinyasr.wasm";
      const loadWasm = async () => {
        if (manifest.digests.has(relaxedFile)) {
          const relaxed = await fetchFile(relaxedFile, manifest, signal);
          if (WebAssembly.validate(relaxed)) return { wasm: relaxed, file: relaxedFile, build: "relaxed-simd" };
        }
        return { wasm: await fetchFile(standard, manifest, signal), file: standard, build: "simd" };
      };
      const [binary, model, vad, punctuation] = await Promise.all([
        loadWasm(),
        fetchFile(modelFile, manifest, signal, progress).then(inflate),
        fetchFile("silero_vad.onnx.gz", manifest, signal).then(inflate),
        fetchFile("tinypar.tpar.gz", manifest, signal).then(inflate),
      ]);
      const { wasm, file, build } = binary;
      this.build = build;
      initializing();
      await this.request("init", { wasm, model, vad, punctuation }, [wasm, model, vad, punctuation], 20_000);
      return manifest.version + ":" + manifest.digests.get(file) + ":" + manifest.digests.get(modelFile);
    } catch (error) {
      this.downloads.abort(); // fatal: cancel sibling downloads
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  request(type, payload = {}, transfer = [], timeout = 8_000) {
    if (this.closed) return Promise.reject(new Error(this.closeReason));
    if (this.pending.size >= 75) return Promise.reject(new Error("backlog_overflow"));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close("worker_timeout"), timeout);
      const finish = (settle) => (value) => {
        clearTimeout(timer);
        this.pending.delete(id);
        settle(value);
      };
      const request = { resolve: finish(resolve), reject: finish(reject) };
      this.pending.set(id, request);
      try {
        this.worker.postMessage({ type, id, ...payload }, transfer);
      } catch (error) {
        request.reject(error);
      }
    });
  }

  close(reason = "engine_closed") {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = reason;
    this.downloads.abort();
    this.worker.terminate();
    for (const request of this.pending.values()) request.reject(new Error(reason));
  }
}
