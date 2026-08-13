#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/.."
cargo build -p ono-wasm --release --target wasm32-unknown-unknown
wasm-bindgen \
  --target web \
  --typescript \
  --out-dir apps/web/src/ono-wasm \
  --out-name ono_wasm \
  target/wasm32-unknown-unknown/release/ono_wasm.wasm
