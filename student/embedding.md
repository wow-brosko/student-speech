# Embed Student Speech

Student Speech runs its engine and optional readiness test on a separate origin. The caller supplies mono PCM from its own capture or decoder and receives plain text. The frame never requests microphone permission. Standalone capture uses its own page and AudioWorklet.

## Connect

Serve `embed.html` over HTTPS. Set `embed-parents.json` to an array of exact trusted HTTPS origins for that deployment, allow the same origins in the frame response's CSP `frame-ancestors`, and keep the frame in a different origin from its caller. The repository default is an empty allowlist. Local tests can allow a loopback origin. The caller should limit its CSP `frame-src` to the configured origin and use `sandbox="allow-scripts allow-same-origin"` and `referrerpolicy="no-referrer"`. No browser microphone permission delegation is needed for the embed contract.

After frame load, transfer port 2 of a new `MessageChannel` to the frame's window, using its exact origin:

```js
frame.contentWindow.postMessage(
  { protocol: "student-speech-v1", type: "connect" },
  speechOrigin,
  [channel.port2],
);
```

The frame checks that the sender is its parent and its origin is on the list. It accepts a single port and replies `connected` with `id: 0`. Other requests use this port only. Each message has `protocol: "student-speech-v1"`, a `type`, and a positive safe integer `id`. Choose strictly increasing IDs. Replies and intermediate events carry the request ID. A request with an absent, duplicate or decreasing ID is ignored.

## Requests

| Request type | Fields beyond the envelope | Replies |
|---|---|---|
| `availability` | None | `availability` with boolean `available` |
| `prepare` | None | `progress` with `ratio` from 0 to 1 or null, `initializing`, `testing`, then `ready` with `version`, real-time factor `rtf` and `firstMs` |
| `start` | `language` is `en`, `ru` or `uk` | `started` with the new numeric `session` |
| `audio` | `session`, zero-based `sequence`, transferred `pcm` | Optional `partial` with `text`, then `ack`, both with `session` and `sequence` |
| `stop` | `session` | `final` with `session` and `text` |
| `cancel` | None | `cancelled` with boolean `ready` |
| `release` | None | `released` |

Send each audio block once in order. `pcm` is a transferred `ArrayBuffer` of native-endian Float32 samples, each finite and within −1 to 1. Use mono 16 kHz with 1–16,000 samples per block and no more than 48,000 samples awaiting acknowledgement. The terminal `final` and each `partial` replace the current take's recognized text. Discard late events by session. Text can be empty.

Stop capture after 4,800,000 samples (five minutes at 16 kHz). Send the last partial audio block, then `stop`. The 310-second watchdog handles abandoned sessions and does not replace normal finalization. A working engine stays ready between takes while the context exists. If cancellation returns `ready: true`, start another take using the loaded engine. After explicit release, a failed engine or browser eviction, prepare again.

`error` carries `code` and the last partial `text`, if any. `invalid_state` indicates a request cannot run in the current state. `invalid_audio`, `buffer_full`, `session_expired`, `engine_failed`, `prepare_failed`, `benchmark_unavailable`, `benchmark_transcript_unconfirmed`, and `device_too_slow` release model resources. The caller should retain its draft and decide which future audio to route elsewhere. Do not infer that previously delivered audio can be recovered.

## Readiness fixture

`benchmark.pcm` is the synthetic sentence “Please open the window.” Generate 16 kHz mono signed little-endian PCM with FFmpeg's Flite filter and the `kal` voice:

```sh
ffmpeg -f lavfi -i 'flite=text=Please open the window:voice=kal' -ac 1 -ar 16000 -f s16le benchmark.pcm
```

The sample uses no user inputs. A passing result is stored by protocol, engine, model, fixture and a hash of coarse browser capabilities. It expires when these inputs change or when runtime recognition fails. Normal idle time does not expire it.
