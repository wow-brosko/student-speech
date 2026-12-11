// SPDX-License-Identifier: GPL-3.0-or-later
import { SpeechEngine, Transcript } from "./engine.mjs";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map((node) => [node.id, node]));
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
    setPhase("ready", "ready");
  } catch {
    if (engine === candidate) discard("downloadError");
  }
}

function release(recording) {
  if (recording.released) return;
  recording.released = true;
  recording.accepting = false;
  recording.rejectFlush?.(new Error("recording_released"));
  if (recording.worklet) {
    recording.worklet.port.onmessage = null;
    recording.worklet.onprocessorerror = null;
  }
  recording.worklet?.disconnect();
  recording.input?.disconnect();
  recording.stream?.getTracks().forEach((track) => track.stop());
  recording.context.close().catch(() => {});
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
    };
    if (recording.prefix && !/\s$/.test(recording.prefix)) recording.prefix += "\n";
    capture = recording;
    setPhase("opening", "opening");
    const running = context.resume();
    const microphone = navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      if (capture !== recording || recording.released) stream.getTracks().forEach((track) => track.stop());
      else recording.stream = stream;
    });
    await Promise.all([
      microphone, running, worker.request("start", { language: ui.language.value }),
      context.audioWorklet.addModule(new URL("./microphone-worklet.js", import.meta.url)),
    ]);
    if (capture !== recording) return;
    if (!recording.stream?.active || context.state !== "running") throw new Error("microphone");
    const input = context.createMediaStreamSource(recording.stream);
    const worklet = new AudioWorkletNode(context, "speech-microphone", { numberOfOutputs: 0 });
    recording.input = input;
    recording.worklet = worklet;
    recording.accepting = true;
    worklet.port.onmessage = ({ data }) => {
      if (capture !== recording) return;
      if (data?.type === "limit") {
        if (phase === "closing") recording.onFlushed?.();
        else void end(recording, true);
        return;
      }
      if (data?.type === "flushed") {
        if (data.id === recording.flushId) recording.onFlushed?.();
        return;
      }
      if (!recording.accepting && !recording.onFlushed) return;
      const pcm = data;
      if (!(pcm instanceof Float32Array)) return;
      const request = worker.request("audio", { pcm }, [pcm.buffer]).then((events) => display(recording, events))
        .catch(() => { if (capture === recording) discard("error"); })
        .finally(() => recording.pending.delete(request));
      recording.pending.add(request);
    };
    worklet.onprocessorerror = () => { if (capture === recording) discard("error"); };
    for (const track of recording.stream.getTracks()) {
      track.addEventListener("ended", () => { if (capture === recording) end(recording); }, { once: true });
    }
    input.connect(worklet);
    performance.mark("speech-record-start");
    setPhase("recording", "recording");
  } catch {
    if (capture === recording) discard("microphone");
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
    if (!hitLimit) await flushWorklet(recording);
    recording.accepting = false;
    await Promise.all(recording.pending);
    if (capture !== recording) return;
    release(recording);
    display(recording, await recording.worker.request("stop"));
    if (capture !== recording) return;
    capture = undefined;
    setPhase("ready", hitLimit ? (recording.hasText ? "duration" : "emptyDuration") : "ready");
  } catch {
    if (capture === recording) discard("error");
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
localize();
