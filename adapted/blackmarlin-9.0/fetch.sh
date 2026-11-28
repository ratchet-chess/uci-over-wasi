#!/bin/sh
# Gets Black Marlin's net and crates: fetch.sh <tree>. Downloads and verifies sha256; runs none of their code.
set -eu
export CARGO_HOME="$PWD/cargo"
get() { # get <url> <file> <sha256>
  [ -f "$2" ] || { curl -sSLf -o "$2.part" "$1" && mv "$2.part" "$2"; }
  echo "$3  $2" | sha256sum -c --quiet -
}
# the net: the tree's nn/default.bin, a Git LFS file, at the pinned commit; its sha256 is the pointer's oid
get https://media.githubusercontent.com/media/jnlt3/blackmarlin/83826c1ec45d7698b33de151fe0d6c642e9ff4f5/nn/default.bin \
  default.bin d3d48148b7c64478d97afcb2348ab9372da9cf049a8ed08c0a4513f5e3adf8ff
cargo fetch --manifest-path "$1/Cargo.toml"
