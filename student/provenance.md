# Source and asset provenance

The fork preserves the original tinyasr commits and GPL license. The [pinned tree](https://github.com/dkaraush/tinyasr/tree/f50c63d42b985eac40ea987f2988372c4d6d2383) contains the Rust engine, C interface, WASM wrapper, demo and prebuilt model files listed in [assets.json](assets.json). The engine declares no third-party Rust crates. The standalone source and embedding code enter the build through the same public commit.

| Input | Evidence |
|---|---|
| tinyasr WASM | Pinned upstream WASM, Rust sources, original build commands in `web/build.sh`, and the single-thread build in this fork |
| en-ru-uk and tinypar | Exact upstream compressed bytes and SHA-256. The tinyasr README applies GPL-3.0-or-later to its models and attributes the YODAS v3 corpus |
| Silero VAD | Exact compressed blob from the tinyasr tree. Silero's [MIT license](https://github.com/snakers4/silero-vad/blob/caddb3b7ce1dee88a14d5621a0e9a8fdeb2c2c48/LICENSE) and credit accompany the package. Exact upstream Silero model revision still requires confirmation |
| Performance sample | Synthetic sentence with local FFmpeg/Flite and the `kal` voice. The full command is in [embedding.md](embedding.md) and the bytes are checked before use |

The pinned tinyasr tree contains no training or export scripts for reproducing the distributed en-ru-uk and tinypar weights. The exact build environment of the upstream precompiled WASM also needs confirmation or replacement by a build with a recorded toolchain. Resolve the corresponding-source scope for these artifacts before public binary distribution. The upstream maintainer [declined a dual license](https://github.com/dkaraush/tinyasr/issues/14#issuecomment-7462886350) for an unrelated request to ship the engine and model inside a closed native app.

Evaluate the browser integration separately. The current design exchanges bounded audio and plain text over a reusable, documented protocol across origins. Each application runs its own source and binary code. The protocol boundary, independent usability, and coupled distribution behavior all matter to the legal review. The public project carries no proprietary caller implementation.
