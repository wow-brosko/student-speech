#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

if [[ $# != 1 ]]; then
    echo "Usage: $0 /path/to/output.wasm" >&2
    exit 2
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
target="$(rustc --version | cut -d' ' -f2)"
echo "Building tinyasr browser engine with Rust $target" >&2
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown \
    --manifest-path "$root/web/wasm/Cargo.toml"
cp -- "$root/web/wasm/target/wasm32-unknown-unknown/release/tinyasr_web.wasm" "$1"
