// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { createDiagnostics } from "./diagnostics.mjs";

test("diagnostics are opt-in and limited to the owner preview path", () => {
  for (const [pathname, search] of [["/", "?speechDebug=1"], ["/preview/revision/", ""]]) {
    const diagnostics = createDiagnostics({ location: { pathname, search } });
    assert.equal(diagnostics.enabled, false);
    assert.equal(diagnostics.toJSON(), null);
  }
});

test("diagnostics retain bounded numeric measurements and known categories only", () => {
  const diagnostics = createDiagnostics({
    location: { pathname: "/preview/revision/", search: "?speechDebug=1" },
    now: () => 12, maxHistory: 2,
  });
  diagnostics.record("phase", { phase: "opening" });
  diagnostics.record("context", { contextRate: 48000, contextState: "running" });
  diagnostics.record("fault", {
    fault: "flush_timeout", stack: "private details", transcript: "recorded words",
    errorClass: "https://example.test/secret?token=private",
  });
  diagnostics.counters({ pcmSamples: 640, backlog: 1, rawAudio: new Float32Array(2) });
  assert.deepEqual(diagnostics.toJSON(), {
    events: [
      { t: 12, name: "context", contextRate: 48000, contextState: "running" },
      { t: 12, name: "fault", fault: "flush_timeout" },
    ],
    counters: { pcmSamples: 640, backlog: 1 },
    evicted: 1, dropped: 4,
  });
});
