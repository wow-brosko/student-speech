// SPDX-License-Identifier: GPL-3.0-or-later
// Single-thread streaming adapter adapted from the tinyasr web demo by dkaraush and contributors.
let wasm;
let model;
let session;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function put(bytes) {
  const pointer = wasm.tinyasr_alloc(bytes.length);
  if (!pointer) throw new Error("allocation_failed");
  new Uint8Array(wasm.memory.buffer, pointer, bytes.length).set(bytes);
  return pointer;
}

function read(pointer) {
  if (!pointer) throw new Error("recognition_failed");
  const memory = new Uint8Array(wasm.memory.buffer);
  const end = memory.indexOf(0, pointer);
  if (end < 0) throw new Error("invalid_result");
  return decoder.decode(memory.subarray(pointer, end));
}

function load(method, ...inputs) {
  const bytes = inputs.map(input => new Uint8Array(input));
  const pointers = [];
  const error = wasm.tinyasr_alloc(256);
  try {
    for (const input of bytes) pointers.push(put(input));
    return wasm[method](...pointers.flatMap((pointer, i) => [pointer, bytes[i].length]), error, 256);
  } finally {
    pointers.forEach((pointer, i) => wasm.tinyasr_dealloc(pointer, bytes[i].length));
    wasm.tinyasr_dealloc(error, 256);
  }
}

function start(language) {
  if (session) throw new Error("already_recording");
  if (!["en", "ru", "uk"].includes(language)) throw new Error("unsupported_language");
  const languages = encoder.encode((language === "en" ? "en" : language + ",en") + "\0");
  const initial = encoder.encode(language + "\0");
  const pointer = put(languages);
  let initialPointer;
  try {
    initialPointer = put(initial);
    session = wasm.tinyasr_session_new(model, pointer, initialPointer, wasm.tinyasr_clock(), 1, 0);
  } finally {
    wasm.tinyasr_dealloc(pointer, languages.length);
    if (initialPointer) wasm.tinyasr_dealloc(initialPointer, initial.length);
  }
  if (!session) throw new Error("session_failed");
}

function audio(samples) {
  const pointer = put(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
  try {
    return JSON.parse(read(wasm.tinyasr_session_push(session, pointer, samples.length)));
  } finally {
    wasm.tinyasr_dealloc(pointer, samples.byteLength);
  }
}

function finish() {
  try {
    return JSON.parse(read(wasm.tinyasr_session_finish(session)));
  } finally {
    wasm.tinyasr_session_free(session);
    session = 0;
  }
}

self.onmessage = async ({ data }) => {
  const { id, type } = data;
  try {
    let events = [];
    if (type === "init") {
      const { instance } = await WebAssembly.instantiate(data.wasm, { env: { now: () => performance.now() / 1000 } });
      wasm = instance.exports;
      model = load("tinyasr_load", data.model, data.vad);
      if (!model) throw new Error("model_failed");
      if (!loadPunctuation(data.punctuation)) throw new Error("punctuation_failed");
    } else if (type === "start") {
      start(data.language);
    } else if (type === "audio" && session) {
      events = audio(data.pcm);
    } else if (type === "stop" && session) {
      events = finish();
    } else if (type === "cancel" && session) {
      wasm.tinyasr_session_free(session);
      session = 0;
    } else if (type === "benchmark" && !session) {
      const started = performance.now();
      let first;
      start("en");
      for (let offset = 0; offset < data.pcm.length; offset += 1600) {
        const batch = audio(data.pcm.subarray(offset, offset + 1600));
        if (first === undefined && batch.some((event) =>
          event.words?.length || event.open?.length || event.tail?.length)) first = performance.now() - started;
        events.push(...batch);
      }
      events.push(...finish());
      const elapsed = performance.now() - started;
      self.postMessage({ id, events, measurement: { elapsed, firstMs: first ?? elapsed } });
      return;
    }
    self.postMessage({ id, events });
  } catch (error) {
    const failure = error instanceof WebAssembly.RuntimeError ? "wasm_runtime_error"
      : type === "init" ? "wasm_init_failed" : type === "start" ? "session_failed" : "decode_failed";
    self.postMessage({ id, error: failure });
  }
};

function loadPunctuation(buffer) {
  const bytes = new Uint8Array(buffer);
  const pointer = put(bytes);
  const error = wasm.tinyasr_alloc(256);
  try {
    const result = wasm.tinyasr_set_para(model, pointer, bytes.length, error, 256);
    return result === 1;
  } finally {
    wasm.tinyasr_dealloc(pointer, bytes.length);
    wasm.tinyasr_dealloc(error, 256);
  }
}
