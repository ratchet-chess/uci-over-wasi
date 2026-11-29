#!/bin/sh
# Builds Velvet 8.1.1: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# the crates that fetch.sh left; the engine itself builds without them, but cargo resolves the whole workspace
export CARGO_HOME="$PWD/cargo"
cd "$tree"
# Without its default fathomrs feature: no Syzygy tablebases, whose bindings need bindgen and a C compiler at build
# time.
if [ "$kind" = native ]; then
  # x86-64-v3 (AVX2), a fixed architecture: its AVX2, SSE4.1 and scalar paths search the same nodes
  RUSTFLAGS="-C target-cpu=x86-64-v3" cargo build --offline --locked --release -p velvet --no-default-features -j"$JOBS"
  cp target/release/velvet "$out"
else
  cp "$HELPER/uci_wasi.rs" engine/src/uci_wasi.rs
  # The engine's scalar path, which rustc vectorizes to WebAssembly SIMD. The stack is 2 MiB, the default stack of
  # the native engine thread the search ran on.
  RUSTFLAGS="-C target-feature=+simd128 -C link-arg=-zstack-size=2097152" \
    cargo build --offline --locked --release -p velvet --no-default-features -j"$JOBS" --target wasm32-wasip1
  cp target/wasm32-wasip1/release/velvet.wasm "$out"
fi
