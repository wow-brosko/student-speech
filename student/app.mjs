// SPDX-License-Identifier: GPL-3.0-or-later
import { SpeechEngine, Transcript } from "./engine.mjs";
import { createDiagnostics } from "./diagnostics.mjs";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map((node) => [node.id, node]));
const diagnostics = createDiagnostics();
const rawMic = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
const maxSamples = 4800000;
const trace = (name, data) => diagnostics.record(name, data);
const copy = {
  ru: {
    interface: "Язык интерфейса", transcript: "Расшифровка", copy: "Копировать", clear: "Очистить",
    audioLanguage: "Язык речи", source: "Исходный код", placeholder: "Здесь появится распознанный текст.",
    prepare: "Загрузить модель", record: "Записать", stop: "Остановить", cancel: "Отменить",
    local: "Работает локально", ready: "Готово к записи · Работает локально", loading: "Загрузка модели",
    opening: "Подключаем микрофон", closing: "Завершаем распознавание",
    duration: "Достигнута максимальная длительность записи. Распознанный текст сохранён. Можно продолжить диктовку.",
    emptyDuration: "Достигнута максимальная длительность записи. Речь не обнаружена.",
    initializing: "Подготовка модели", recording: "Идёт запись · Аудио остаётся на устройстве",
    unavailable: "Для записи нужен браузер с WebAssembly и доступом к микрофону по HTTPS.",
    error: "Распознавание прервалось. Полученный текст сохранён.", downloadError: "Модель не загрузилась. Попробуйте ещё раз.",
    microphone: "Микрофон недоступен. Проверьте разрешение и попробуйте ещё раз.",
    copied: "Текст скопирован", copyError: "Не удалось скопировать. Выделите текст и скопируйте вручную.",
  },
  en: {
    interface: "Interface language", transcript: "Transcript", copy: "Copy", clear: "Clear",
    audioLanguage: "Spoken language", source: "Source code", placeholder: "Your transcript will appear here.",
    prepare: "Load model", record: "Record", stop: "Stop", cancel: "Cancel",
    local: "Runs locally", ready: "Ready to record · Runs locally", loading: "Downloading model",
    opening: "Connecting microphone", closing: "Finishing transcription",
    duration: "Maximum recording length reached. The transcript was kept. You can continue dictating.",
    emptyDuration: "Maximum recording length reached. No speech was detected.",
    initializing: "Preparing model", recording: "Recording · Audio stays on this device",
    unavailable: "Recording requires a browser with WebAssembly and microphone access over HTTPS.",
    error: "Transcription stopped. Existing text was kept.", downloadError: "The model did not load. Try again.",
    microphone: "Microphone unavailable. Check your permission and try again.",
    copied: "Copied to clipboard", copyError: "Could not copy. Select the text and copy it manually.",
  },
};

let locale = navigator.language.startsWith("ru") ? "ru" : "en";
try { locale = localStorage.getItem("student-speech.locale") || locale; } catch {}
if (!(locale in copy)) locale = "en";
let phase = "prepare";
let status = "local";
let engine;
let capture;
let progress;
const supportedLanguages = ["ru", "en", "uk"];
const browserLanguage = navigator.language.split("-")[0];
let language = supportedLanguages.includes(browserLanguage) ? browserLanguage : locale;
try {
  const savedLanguage = localStorage.getItem("student-speech.language");
  if (supportedLanguages.includes(savedLanguage)) language = savedLanguage;
} catch {}
ui.language.value = language;
const AudioContextClass = window.AudioContext || window.webkitAudioContext;
const available = window.isSecureContext && window.WebAssembly && window.Worker
  && window.DecompressionStream && navigator.mediaDevices?.getUserMedia
  && AudioContextClass && window.AudioWorkletNode && window.crypto?.subtle;

function render() {
  const strings = copy[locale];
  const busy = ["loading", "opening", "recording", "closing"].includes(phase);
  const labels = { prepare: "prepare", ready: "record", recording: "stop", loading: "cancel",
    opening: "cancel", closing: "stop" };
  ui["record-label"].textContent = strings[labels[phase]];
  ui.record.dataset.recording = String(phase === "recording");
  ui.record.disabled = !available || phase === "closing";
  ui.language.disabled = busy;
  ui.clear.disabled = busy || !ui.transcript.value;
  ui.cancel.hidden = !["opening", "recording"].includes(phase);
  ui.copy.disabled = !ui.transcript.value;
  ui.transcript.readOnly = ["opening", "recording", "closing"].includes(phase);
  let detail = strings[available ? status : "unavailable"];
  if (status === "loading" && progress !== undefined) detail += " · " + Math.round(progress * 100) + "%";
  if (ui.status.textContent !== detail) ui.status.textContent = detail;
  ui.progress.hidden = status !== "loading" && status !== "initializing";
  if (progress === undefined || status === "initializing") ui.progress.removeAttribute("value");
  else ui.progress.value = progress;
}

function setPhase(next, reason) {
  phase = next;
  status = reason;
  trace("phase", { phase: next });
  render();
}

function localize() {
  document.documentElement.lang = locale;
  ui.locale.value = locale;
  ui.transcript.placeholder = copy[locale].placeholder;
  for (const element of document.querySelectorAll("[data-copy]")) {
    element.textContent = copy[locale][element.dataset.copy];
  }
  render();
}

async function prepare() {
  progress = undefined;
  const candidate = new SpeechEngine();
  engine = candidate;
  setPhase("loading", "loading");
  performance.mark("speech-model-start");
  try {
    await candidate.load(
      (ratio) => {
        if (engine !== candidate) return;
        progress = ratio;
        render();
      },
      () => {
        if (engine !== candidate) return;
        performance.mark("speech-model-initialize");
        setPhase("loading", "initializing");
      },
    );
    if (engine !== candidate) return;
    performance.mark("speech-model-ready");
    trace("engine", { build: candidate.build });
    setPhase("ready", "ready");
  } catch (error) {
    if (engine === candidate) {
      trace("fault", {
        reason: "load_error",
        fault: error.message === "asset_corrupt" ? "digest_mismatch" : error.message,
        errorClass: error.name,
      });
      discard("downloadError");
    }
  }
}

function release(recording) {
  if (recording.released) return;
  recording.released = true;
  recording.accepting = false;
  clearTimeout(recording.inputTimer);
  recording.rejectFlush?.(new Error("recording_released"));
  if (recording.worklet) {
    recording.worklet.port.onmessage = null;
    recording.worklet.onprocessorerror = null;
  }
  recording.worklet?.disconnect();
  recording.input?.disconnect();
  recording.silent?.disconnect();
  recording.stream?.getTracks().forEach((track) => track.stop());
  recording.context.close().catch(() => {});
}

function reportTrack(recording, track) {
  trace("track", { trackMuted: track.muted, trackReadyState: track.readyState });
  track.addEventListener("mute", () => { if (capture === recording) trace("track", { trackMuted: true, reason: "muted" }); });
  track.addEventListener("unmute", () => { if (capture === recording) trace("track", { trackMuted: false }); });
  track.addEventListener("ended", () => {
    if (capture !== recording || !recording.stream?.getAudioTracks().includes(track)) return;
    trace("track", { reason: "track_ended", trackReadyState: track.readyState });
    void end(recording);
  }, { once: true });
}

function failTake(recording, fault, error, reason = "worker_error") {
  if (capture !== recording) return;
  trace("fault", { fault, reason, errorClass: error?.name, backlog: recording.pending.size });
  discard("error");
}

async function retryMicrophone(recording) {
  if (capture !== recording || !recording.raw || phase !== "recording") return;
  recording.raw = false;
  recording.replacing = true;
  recording.accepting = false;
  clearTimeout(recording.inputTimer);
  trace("track", { reason: "raw_retry" });
  recording.input.disconnect();
  recording.worklet.port.onmessage = null;
  recording.worklet.disconnect();
  recording.silent.disconnect();
  recording.stream.getTracks().forEach((track) => track.stop());
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (capture !== recording || phase !== "recording") {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    recording.stream = stream;
    if (recording.context.state === "suspended") await recording.context.resume();
    if (capture === recording && phase === "recording") {
      attachMicrophone(recording);
      recording.replacing = false;
    }
  } catch (error) { failTake(recording, "audio_underrun", error, "no_input"); }
}

function attachMicrophone(recording) {
  const { context, stream, worker } = recording;
  const input = context.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(context, "speech-microphone", {
    processorOptions: { diagnostics: diagnostics.enabled, maxSamples: maxSamples - recording.samples },
  });
  // Keep the rendering graph active on WebKit without routing microphone sound to the speakers.
  const silent = context.createGain();
  silent.gain.value = 0;
  worklet.connect(silent);
  silent.connect(context.destination);
  Object.assign(recording, { input, worklet, silent, accepting: true, inputSamples: 0, inputPeak: 0 });
  clearTimeout(recording.inputTimer);
  recording.inputTimer = setTimeout(() => {
    if (capture !== recording || phase !== "recording" || recording.inputSamples) return;
    if (recording.raw) void retryMicrophone(recording);
    else failTake(recording, "audio_underrun", undefined, "no_input");
  }, 3500);
  worklet.port.onmessage = ({ data }) => {
    if (capture !== recording || recording.worklet !== worklet) return;
    if (data?.type === "capture_status") {
      trace("worklet", { inputFrames: data.inputFrames, pcmSamples: data.pcmSamples });
      return;
    }
    if (data?.type === "limit") {
      trace("flush", { reason: "limit", pcmSamples: recording.samples });
      if (phase === "closing") recording.onFlushed?.();
      else void end(recording, true);
      return;
    }
    if (data?.type === "flushed") {
      if (data.id === recording.flushId) recording.onFlushed?.();
      return;
    }
    if (!recording.accepting && !recording.onFlushed) return;
    if (!(data instanceof Float32Array)) return;
    const length = data.length;
    const inspect = diagnostics.enabled || recording.inputSamples < 32000;
    let peak = 0, squared = 0;
    if (inspect) {
      for (const value of data) {
        peak = Math.max(peak, Math.abs(value));
        if (diagnostics.enabled) squared += value * value;
      }
      recording.inputPeak = Math.max(recording.inputPeak, peak);
    }
    const first = recording.inputSamples === 0;
    recording.inputSamples += length;
    recording.samples += length;
    if (first) trace("worklet", { samples: length, peak, rms: Math.sqrt(squared / length) });
    if (recording.inputSamples >= 32000 && recording.inputPeak < 0.001) {
      if (recording.raw) { void retryMicrophone(recording); return; }
      if (!recording.silentWarning) trace("worklet", { reason: "muted", peak: recording.inputPeak });
      recording.silentWarning = true;
    }
    const sentAt = performance.now();
    const packet = ++recording.sent;
    const request = worker.request("audio", { pcm: data }, [data.buffer]).then((events) => {
      if (capture !== recording) return;
      recording.received++;
      if (diagnostics.enabled) {
        const values = { workerSent: recording.sent, workerConsumed: recording.received,
          backlog: Math.max(0, recording.pending.size - 1), pcmSamples: recording.samples,
          decodeMs: performance.now() - sentAt, peak, rms: Math.sqrt(squared / length) };
        diagnostics.counters(values);
        if (packet === 1 || packet % 25 === 0) trace("decode", values);
      }
      display(recording, events);
    }).catch((error) => failTake(recording, error.message, error))
      .finally(() => recording.pending.delete(request));
    recording.pending.add(request);
  };
  worklet.onprocessorerror = () => failTake(recording, "worklet_error");
  for (const track of stream.getAudioTracks()) reportTrack(recording, track);
  input.connect(worklet);
}

function discard(reason) {
  if (capture) release(capture);
  capture = undefined;
  engine?.close();
  engine = undefined;
  setPhase("prepare", reason);
}

function display(recording, events) {
  if (capture !== recording) return;
  const transcript = recording.transcript.update(events);
  if (!transcript) return;
  if (!recording.hasText) performance.mark("speech-first-text");
  recording.hasText = true;
  ui.transcript.value = recording.prefix + transcript;
  ui.transcript.scrollTop = ui.transcript.scrollHeight;
  render();
}

async function start() {
  let recording;
  try {
    const worker = engine;
    const context = new AudioContextClass();
    recording = {
      context, worker, transcript: new Transcript(), prefix: ui.transcript.value,
      original: ui.transcript.value, pending: new Set(), accepting: false,
      raw: true, samples: 0, sent: 0, received: 0,
    };
    if (recording.prefix && !/\s$/.test(recording.prefix)) recording.prefix += "\n";
    capture = recording;
    setPhase("opening", "opening");
    trace("context", { contextRate: context.sampleRate, contextState: context.state });
    context.addEventListener("statechange", () => {
      if (capture === recording) trace("context", { contextRate: context.sampleRate, contextState: context.state });
    });
    const running = context.resume();
    const microphone = navigator.mediaDevices.getUserMedia({ audio: rawMic }).then((stream) => {
      if (capture !== recording || recording.released) stream.getTracks().forEach((track) => track.stop());
      else recording.stream = stream;
    });
    await Promise.all([
      microphone, running, worker.request("start", { language: ui.language.value }),
      context.audioWorklet.addModule(new URL("./microphone-worklet.js", import.meta.url)),
    ]);
    if (capture !== recording) return;
    if (!recording.stream?.active || context.state !== "running") throw new Error("microphone");
    attachMicrophone(recording);
    performance.mark("speech-record-start");
    setPhase("recording", "recording");
  } catch (error) {
    if (capture === recording) {
      trace("fault", { fault: error.message, errorClass: error.name });
      discard("microphone");
    }
  }
}
const FLUSH_TIMEOUT_MS = 2000;

function flushWorklet(recording) {
  return new Promise((resolve, reject) => {
    const port = recording.worklet.port;
    const timer = setTimeout(() => reject(new Error("flush_timeout")), FLUSH_TIMEOUT_MS);
    recording.flushId = 1;
    recording.onFlushed = () => { clearTimeout(timer); resolve(); };
    recording.rejectFlush = (error) => { clearTimeout(timer); reject(error); };
    try { port.postMessage({ type: "flush", id: recording.flushId }); }
    catch (error) { recording.rejectFlush(error); }
  });
}

async function end(recording, hitLimit = false) {
  if (phase !== "recording" || capture !== recording) return;
  setPhase("closing", "closing");
  try {
    if (!hitLimit && !recording.replacing) await flushWorklet(recording);
    recording.accepting = false;
    await Promise.all(recording.pending);
    if (capture !== recording) return;
    release(recording);
    display(recording, await recording.worker.request("stop"));
    if (capture !== recording) return;
    capture = undefined;
    setPhase("ready", hitLimit ? (recording.hasText ? "duration" : "emptyDuration") : "ready");
  } catch (error) {
    failTake(recording, error.message, error, error.message === "flush_timeout" ? "timeout" : "decode_error");
  }
}

ui.record.addEventListener("click", () => {
  if (phase === "prepare") prepare().catch(() => discard("downloadError"));
  else if (phase === "ready") start();
  else if (phase === "recording") end(capture);
  else if (phase === "loading" || phase === "opening") discard("local");
});
ui.locale.addEventListener("change", () => {
  locale = ui.locale.value;
  try { localStorage.setItem("student-speech.locale", locale); } catch {}
  localize();
});
ui.language.addEventListener("change", () => {
  try { localStorage.setItem("student-speech.language", ui.language.value); } catch {}
});
ui.transcript.addEventListener("input", render);
ui.clear.addEventListener("click", () => {
  ui.transcript.value = "";
  ui.transcript.focus();
  render();
});
ui.copy.addEventListener("click", async () => {
  const before = phase;
  let message = "copied";
  try { await navigator.clipboard.writeText(ui.transcript.value); } catch { message = "copyError"; }
  if (phase === before && ["prepare", "ready"].includes(phase)) setPhase(phase, message);
});
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) { discard("local"); return; }
  const recording = capture;
  if (!recording) return;
  // Never resume a stale take after bfcache restore; the half-used engine session is dropped with it.
  discard("local");
  ui.transcript.value = recording.original;
  render();
});
ui.cancel = document.createElement("button");
ui.cancel.type = "button";
ui.cancel.id = "cancel";
ui.cancel.className = ui.clear.className;
ui.cancel.dataset.copy = "cancel";
ui.cancel.hidden = true;
ui.cancel.addEventListener("click", () => {
  const recording = capture;
  if (!recording || !["opening", "recording"].includes(phase)) return;
  capture = undefined;
  release(recording);
  ui.transcript.value = recording.original;
  setPhase("closing", "closing");
  recording.worker.request("cancel").then(() => {
    if (engine === recording.worker) setPhase("ready", "ready");
  }).catch(() => { if (engine === recording.worker) discard("error"); });
});
ui.record.after(ui.cancel);
diagnostics.mount(document.querySelector("main"));
localize();
