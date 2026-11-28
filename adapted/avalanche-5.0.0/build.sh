#!/bin/sh
# Builds Avalanche 5.0.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
# Avalanche builds with Zig 0.17.0, the second pinned Zig. Its caches go in the folder's state. -Dversion names the
# release, where the build would otherwise stamp the build's time into the binary.
export PATH="$ZIG_0_17:$PATH" ZIG_GLOBAL_CACHE_DIR="$state/zig-cache" ZIG_LOCAL_CACHE_DIR="$state/zig-cache-$kind"
cd "$tree"
if [ "$kind" = native ]; then
  # a fixed architecture, x86-64-v3, linked statically against musl, with the net in the tree
  zig build -j"$JOBS" --release=fast -Dtarget=x86_64-linux-musl -Dcpu=x86_64_v3 -Dversion=5.0.0 \
    --prefix "$state/native-install"
  cp "$state/native-install/bin/Avalanche" "$out"
else
  # The engine's vector code compiled to 128-bit WebAssembly SIMD, as the engine's own wasm build targets it, with
  # the C poll helper compiled in. The module has no tablebases, as the wasm build has none. -Dstrip: no debug
  # information, which would record the paths of the build's folders, so the module is one file in any folder.
  zig build -j"$JOBS" --release=fast -Dtarget=wasm32-wasi -Dcpu=generic+simd128 -Dversion=5.0.0 -Dstrip=true \
    -Duci_wasi_c="$HELPER/uci_wasi.c" --prefix "$state/module-install"
  cp "$state/module-install/bin/Avalanche.wasm" "$out"
fi
