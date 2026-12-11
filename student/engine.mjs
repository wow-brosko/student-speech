// SPDX-License-Identifier: GPL-3.0-or-later
const assetDir = new URL("./assets/", import.meta.url);
const modelFile = "en-ru-uk.tzf.gz";
const modelCache = "student-speech-model-f50c63d4";

async function openModelCache() {
  try { return await caches.open(modelCache); } catch { return undefined; }
}

async function fetchFile(file, signal, progress) {
  const url = new URL(file, assetDir);
  const cache = file === modelFile ? await openModelCache() : undefined;
  const cached = await cache?.match(url.href).catch(() => undefined);
  if (cached) {
    progress?.(1);
    return cached.arrayBuffer();
  }
  const response = await fetch(url, {
    signal, credentials: "omit", redirect: "error", cache: "force-cache",
  });
  if (!response.ok) throw new Error("asset_unavailable");
  if (!progress) return response.arrayBuffer();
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
  const blob = new Blob(chunks);
  if (cache && !signal.aborted) {
    try { await cache.put(url.href, new Response(blob)); } catch {}
  }
  return blob.arrayBuffer();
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
      else request.resolve(data.events);
    };
    this.worker.onerror = () => this.close();
  }

  async load(progress, initializing) {
    const timeout = setTimeout(() => this.downloads.abort(), 90_000);
    const signal = this.downloads.signal;
    try {
      const [wasm, model, vad, punctuation] = await Promise.all([
        fetchFile("tinyasr.wasm", signal),
        fetchFile(modelFile, signal, progress).then(inflate),
        fetchFile("silero_vad.onnx.gz", signal).then(inflate),
        fetchFile("tinypar.tpar.gz", signal).then(inflate),
      ]);
      initializing();
      await this.request("init", { wasm, model, vad, punctuation }, [wasm, model, vad, punctuation], 20_000);
    } finally {
      clearTimeout(timeout);
    }
  }

  request(type, payload = {}, transfer = [], timeout = 8_000) {
    if (this.closed || this.pending.size >= 75) return Promise.reject(new Error("engine_unavailable"));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close(), timeout);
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

  close() {
    if (this.closed) return;
    this.closed = true;
    this.downloads.abort();
    this.worker.terminate();
    for (const request of this.pending.values()) request.reject(new Error("engine_closed"));
  }
}
