#!/bin/sh
# Builds Trinket 3.5.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# the crates that fetch.sh left
export CARGO_HOME="$PWD/cargo"
cd "$tree"
if [ "$kind" = native ]; then
  # The Makefile's release build, for x86-64-v3, a fixed architecture, in place of its target-cpu=native
  cargo rustc --offline --locked --release -j"$JOBS" -- -C target-cpu=x86-64-v3
  cp target/release/trinket "$out"
else
  cp "$HELPER/uci_wasi.rs" src/uci_wasi.rs
  # The engine's portable code, with SIMD on; the stack is 8 MiB, a native thread's
  RUSTFLAGS="-Ctarget-feature=+simd128 -Clink-arg=-zstack-size=8388608" \
    cargo build --offline --locked --release -j"$JOBS" --target wasm32-wasip1
  cp target/wasm32-wasip1/release/trinket.wasm "$out"
fi
