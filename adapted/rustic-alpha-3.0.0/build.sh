#!/bin/sh
# Builds Rustic Alpha 3.0.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# the crates that fetch.sh left
export CARGO_HOME="$PWD/cargo"
cd "$tree"
if [ "$kind" = native ]; then
  # Cargo's release build, for x86-64-v2, a fixed architecture
  RUSTFLAGS="-C target-cpu=x86-64-v2" cargo build --offline --locked --release -j"$JOBS"
  cp target/release/rustic-alpha "$out"
else
  cp "$HELPER/uci_wasi.rs" src/uci_wasi.rs
  # The stack is 2 MiB, the native search thread's, Rust's default for a spawned thread
  RUSTFLAGS="-C link-arg=-zstack-size=2097152" \
    cargo build --offline --locked --release -j"$JOBS" --target wasm32-wasip1
  cp target/wasm32-wasip1/release/rustic-alpha.wasm "$out"
fi
