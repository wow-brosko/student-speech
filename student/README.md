# Student Speech preview

The standalone recorder uses the upstream tinyasr engine with an editable transcript and English and Russian interfaces. Choose the spoken language from English, Russian and Ukrainian. Loading the model is a separate action in this preview. That lets the browser ask for the microphone from a fresh user gesture after loading.

## Run a local preview

1. Use a clean checkout and record the full commit SHA with `git rev-parse HEAD`.
2. Obtain the four upstream files listed in [assets.json](assets.json) from its pinned tinyasr commit. Keep the downloaded files in a directory outside the checkout.
3. Run `python student/package.py /path/to/assets /path/to/new-preview --source-commit COMMIT_SHA`. The output contains `SHA256SUMS`.
4. Run `python -m http.server 8765 --bind 127.0.0.1 --directory /path/to/new-preview` and open `http://127.0.0.1:8765/` in a browser. Use HTTPS on a non-loopback origin.

GitHub CI builds the single-thread engine from source. Download `student-speech-wasm` from the successful run for the exact checkout commit, then pass its directory as `--wasm-artifact`. The packager verifies the receipt and WASM hash and writes the actual engine hash to the served manifest. For a manual rebuild, install Rust and its `wasm32-unknown-unknown` target, then run `bash student/build-wasm.sh /path/to/tinyasr.wasm`. The default preview uses the pinned upstream prebuilt WASM.

## Attribution and source

The browser adaptation, tinyasr engine, and tinyasr weights are GPL-3.0-or-later. See the [original license](../LICENSE) and [upstream sources and credits](https://github.com/dkaraush/tinyasr/tree/f50c63d42b985eac40ea987f2988372c4d6d2383). The upstream README attributes YODAS v3 for training data and Silero VAD (MIT) for voice activity detection. The package source link is pinned to the exact Student Speech commit.

The [embedding contract](embedding.md) accepts PCM through an allowlisted browser message channel. The standalone page and the embedded frame have separate entrypoints.

Before deploying a binary and model archive, verify the upstream training and export materials, third-party notices and corresponding source for the distributed files. Evaluate the applicable distribution obligations for the concrete caller and this frame before deploying them together.
