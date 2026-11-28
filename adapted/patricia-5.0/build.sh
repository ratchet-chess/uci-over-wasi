#!/bin/sh
# Builds Patricia 5.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
cd "$tree/engine"
if [ "$kind" = native ]; then
  # The Makefile's build with g++, the container's compiler, and x86-64-v3 in place of -march=native. Its AVX2 path
  # and its scalar one search the same nodes.
  g++ src/patricia.cpp src/fathom/src/tbprobe.c -O3 -march=x86-64-v3 -std=c++20 -ffast-math -pthread -o "$out" -lm
else
  # The engine's portable path, which clang vectorizes with -msimd128: its AVX2 path through SIMDe was the slower
  # one, at the same node counts. Fathom's mmap is wasi-libc's emulation; a module opens no tablebase file.
  # --embed-dir: the edits hold the nets with #embed, by the Makefile's relative paths. -fno-exceptions: the engine
  # throws nothing. The stack is the native search thread's 8 MiB.
  $CC_WASI -O3 -ffast-math -D_WASI_EMULATED_MMAN -c src/fathom/src/tbprobe.c -o "$state/tbprobe.o"
  $CXX_WASI src/patricia.cpp "$state/tbprobe.o" -O3 -std=c++20 -ffast-math -msimd128 -fno-exceptions -I"$HELPER" \
    --embed-dir=. "$HELPER_O" -lwasi-emulated-mman -Wl,-z,stack-size=8388608 $WRAP -o "$out"
fi
