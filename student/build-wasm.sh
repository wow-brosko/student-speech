#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail

if [[ $# < 1 || $# > 2 || ( ${2:-simd} != simd && ${2:-simd} != relaxed ) ]]; then
    echo "Usage: $0 /path/to/output.wasm [simd|relaxed]" >&2
    exit 2
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
target="$(rustc --version | cut -d' ' -f2)"
profile="${2:-simd}"
flags="+simd128"
[[ "$profile" != relaxed ]] || flags="+simd128,+relaxed-simd"
output="$root/web/wasm/target/$profile"
echo "Building tinyasr browser engine with Rust $target ($flags)" >&2
RUSTFLAGS="-C target-feature=$flags" cargo build --release --target wasm32-unknown-unknown \
    --manifest-path "$root/web/wasm/Cargo.toml" --target-dir "$output"
cp -- "$output/wasm32-unknown-unknown/release/tinyasr_web.wasm" "$1"
