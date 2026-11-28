#!/bin/sh
# Builds Black Marlin 9.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# the crates and the net that fetch.sh left; the net replaces the tree's Git LFS pointer
export CARGO_HOME="$PWD/cargo"
cp "$PWD/default.bin" "$tree/nn/default.bin"
cd "$tree"
if [ "$kind" = native ]; then
  # x86-64-v3 (AVX2), a fixed architecture: RUSTFLAGS takes the place of .cargo/config.toml's target-cpu=native. Its
  # x86-64-v2 build, without the AVX2 dense layer, searches the same nodes.
  RUSTFLAGS="-C target-cpu=x86-64-v3" cargo build --offline --locked --release -j"$JOBS"
  cp target/release/blackmarlin "$out"
else
  cp "$HELPER/uci_wasi.rs" src/uci_wasi.rs
  # The engine's portable net code, which rustc vectorizes to WebAssembly SIMD with +simd128; its one x86 kernel is
  # AVX2 intrinsics, which no wasm target has. The stack is the native main thread's, 8 MiB, where the bench searches.
  RUSTFLAGS="-C target-feature=+simd128 -C link-arg=-zstack-size=8388608" \
    cargo build --offline --locked --release -j"$JOBS" --target wasm32-wasip1
  cp target/wasm32-wasip1/release/blackmarlin.wasm "$out"
fi
