#!/bin/sh
# Gets Trinket's crates: fetch.sh <tree>. Downloads and verifies them by Cargo.lock; runs none of their code.
set -eu
export CARGO_HOME="$PWD/cargo"
# The tag's Cargo.lock names the crate 4.0.0, its Cargo.toml 3.5.0: the lock is given the manifest's version, the one
# line cargo would write, so --locked holds for every crate.
sed -i '/^name = "trinket"$/{n;s/^version = "4.0.0"$/version = "3.5.0"/}' "$1/Cargo.lock"
grep -A1 '^name = "trinket"$' "$1/Cargo.lock" | grep -qx 'version = "3.5.0"'
cargo fetch --locked --manifest-path "$1/Cargo.toml"
