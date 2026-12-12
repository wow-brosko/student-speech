// SPDX-License-Identifier: GPL-3.0-or-later
// Opt-in diagnostics: only on /preview/ with ?speechDebug=1. In memory only;
// never sent anywhere or persisted. Unknown names/fields and non-allowlisted
// values are dropped, so free text, stacks, messages, audio and transcripts
// cannot enter the history.

const MAX_HISTORY = 200;

const enums = {
  phase: ["prepare", "ready", "loading", "opening", "recording", "closing", "finishing", "transcribing", "done", "error", "cancelled"],
  event: ["phase", "context", "track", "worklet", "worker", "decode", "engine", "flush", "fault", "pagehide"],
  reason: ["user", "timeout", "limit", "pagehide", "unsupported", "denied", "no_device", "interrupted",
    "track_ended", "muted", "worker_error", "decode_error", "load_error", "raw_retry", "no_input", "unknown"],
  errorClass: ["NotAllowedError", "NotFoundError", "NotReadableError", "OverconstrainedError", "SecurityError",
    "AbortError", "InvalidStateError", "NotSupportedError", "TypeError", "RangeError", "DOMException", "Error", "unknown"],
  contextState: ["suspended", "running", "closed", "interrupted"],
  trackReadyState: ["live", "ended"],
  build: ["simd", "relaxed-simd", "baseline", "threaded", "single", "unknown"],
  fault: ["none", "manifest_unavailable", "manifest_invalid", "download_failed", "digest_mismatch",
    "wasm_init_failed", "wasm_runtime_error", "session_failed", "worker_crashed", "audio_underrun", "backlog_overflow",
    "worker_timeout", "flush_timeout", "worklet_error", "decode_failed"],
};
const num = (max, int) => (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max && (!int || Number.isInteger(v));
const oneOf = (list) => (v) => typeof v === "string" && list.includes(v);

const validators = {
  phase: oneOf(enums.phase),
  reason: oneOf(enums.reason),
  errorClass: oneOf(enums.errorClass),
  contextRate: num(768000, true),
  contextState: oneOf(enums.contextState),
  trackReadyState: oneOf(enums.trackReadyState),
  trackMuted: (v) => typeof v === "boolean",
  eventMs: num(1e9),
  inputFrames: num(2 ** 40, true),
  pcmSamples: num(2 ** 40, true),
  samples: num(2 ** 40, true),
  peak: num(1e6),
  rms: num(1e6),
  workerSent: num(2 ** 40, true),
  workerConsumed: num(2 ** 40, true),
  backlog: num(2 ** 40, true),
  decodeMs: num(1e9),
  build: oneOf(enums.build),
  fault: oneOf(enums.fault),
};

const copy = {
  en: { summary: "Speech diagnostics", copy: "Copy diagnostics", copied: "Copied", select: "Clipboard unavailable: text selected, copy it manually", label: "Diagnostics JSON" },
  ru: { summary: "Диагностика речи", copy: "Копировать диагностику", copied: "Скопировано", select: "Буфер недоступен: текст выделен, скопируйте вручную", label: "Диагностика JSON" },
};

function clean(fields, dropped) {
  const out = {};
  if (!fields || typeof fields !== "object") return out;
  for (const key of Object.keys(fields)) {
    const check = Object.hasOwn(validators, key) ? validators[key] : undefined;
    let value;
    try { value = fields[key]; } catch { value = undefined; }
    if (check && check(value)) out[key] = typeof value === "number" ? Math.round(value * 1e4) / 1e4 : value;
    else dropped.count++;
  }
  return out;
}

const noop = Object.freeze({
  enabled: false, record() {}, counters() {}, mount() {}, toJSON() { return null; },
});

export function createDiagnostics({
  location = globalThis.location,
  doc = globalThis.document,
  nav = globalThis.navigator,
  now = () => globalThis.performance?.now?.() ?? 0,
  maxHistory = MAX_HISTORY,
} = {}) {
  let enabled = false;
  try {
    enabled = location?.pathname?.startsWith("/preview/")
      && new URLSearchParams(location.search).get("speechDebug") === "1";
  } catch {}
  if (!enabled) return noop;

  const limit = Math.max(1, Math.min(maxHistory | 0 || MAX_HISTORY, 1000));
  const events = [];
  const counterValues = {};
  const dropped = { count: 0 };
  let evicted = 0;
  let pre, status, details, summary, button;

  const lang = () => (doc?.documentElement?.lang || "").toLowerCase().startsWith("ru") ? "ru" : "en";
  const snapshot = () => ({
    events: events.slice(), counters: { ...counterValues }, evicted, dropped: dropped.count,
  });
  const text = () => JSON.stringify(snapshot(), null, 2);

  function localize() {
    if (!details) return;
    const c = copy[lang()];
    summary.textContent = c.summary;
    button.textContent = c.copy;
    pre.setAttribute("aria-label", c.label);
  }
  function render() {
    if (!details) return;
    localize();
    if (details.open) pre.textContent = text();
  }

  function record(name, fields) {
    if (!oneOf(enums.event)(name)) { dropped.count++; return; }
    events.push({ t: Math.round(now()), name, ...clean(fields, dropped) });
    if (events.length > limit) { events.shift(); evicted++; }
    render();
  }
  function counters(fields) {
    Object.assign(counterValues, clean(fields, dropped));
    render();
  }

  async function copyText() {
    const c = copy[lang()];
    const value = text();
    pre.textContent = value;
    try {
      await nav.clipboard.writeText(value);
      status.textContent = c.copied;
      return;
    } catch {}
    try {
      const range = doc.createRange();
      range.selectNodeContents(pre);
      const selection = globalThis.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } catch {}
    status.textContent = c.select;
  }

  function mount(parent = doc?.body) {
    if (details || !parent) return;
    details = doc.createElement("details");
    details.id = "speech-diagnostics";
    summary = doc.createElement("summary");
    button = doc.createElement("button");
    button.type = "button";
    status = doc.createElement("p");
    status.setAttribute("role", "status");
    pre = doc.createElement("pre");
    pre.tabIndex = 0;
    pre.style.whiteSpace = "pre-wrap";
    pre.style.userSelect = "text";
    details.append(summary, button, status, pre);
    details.addEventListener("toggle", render);
    button.addEventListener("click", copyText);
    parent.append(details);
    new MutationObserver(localize).observe(doc.documentElement, { attributes: true, attributeFilter: ["lang"] });
    render();
  }

  return { enabled: true, record, counters, mount, toJSON: snapshot };
}
