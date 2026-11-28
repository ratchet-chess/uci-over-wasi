#!/bin/sh
# Builds Wahoo 4.0.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# the crates that fetch.sh left
export CARGO_HOME="$PWD/cargo"
cd "$tree"
if [ "$kind" = native ]; then
  # The Makefile's release build for x86-64-v2, a fixed architecture
  cargo rustc --offline --locked --release -p uci_loop -j"$JOBS" -- -C target-cpu=x86-64-v2
  cp target/release/uci_loop "$out"
else
  cp "$HELPER/uci_wasi.rs" engine/src/uci_wasi.rs
  # The stack is 8 MiB, the size of a native main thread's
  RUSTFLAGS="-Clink-arg=-zstack-size=8388608" \
    cargo build --offline --locked --release -p uci_loop -j"$JOBS" --target wasm32-wasip1
  cp target/wasm32-wasip1/release/uci_loop.wasm "$out"
fi
