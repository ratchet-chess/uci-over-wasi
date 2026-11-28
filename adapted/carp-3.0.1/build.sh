#!/bin/sh
# Builds Carp 3.0.1: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# the crates that fetch.sh left
export CARGO_HOME="$PWD/cargo"
cd "$tree"
if [ "$kind" = native ]; then
  # The makefile's build of the engine for x86-64-v3, a fixed architecture, without its profile run
  cargo rustc --offline --locked --release -p carp --bins -j"$JOBS" -- -C target-cpu=x86-64-v3
  cp target/release/carp "$out"
else
  cp "$HELPER/uci_wasi.rs" carp/src/uci_wasi.rs
  # The engine's portable code, which rustc vectorizes to WebAssembly SIMD. The stack is 8 MiB, the size of the
  # native controller thread's.
  RUSTFLAGS="-C target-feature=+simd128 -C link-arg=-zstack-size=8388608" \
    cargo build --offline --locked --release -p carp --bins -j"$JOBS" --target wasm32-wasip1
  cp target/wasm32-wasip1/release/carp.wasm "$out"
fi
