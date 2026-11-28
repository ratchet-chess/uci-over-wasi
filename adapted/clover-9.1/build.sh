#!/bin/sh
# Builds Clover 9.1: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
cd "$tree/src"
if [ "$kind" = native ]; then
  # The makefile's avx2 build, a fixed architecture: NATIVE_FLAGS and PEXT_FLAGS are emptied of what they would read
  # from this machine's processor. The net is the one in the tree.
  make -j"$JOBS" build_flag=avx2 NATIVE_FLAGS=-mno-avx512f PEXT_FLAGS= CXX=g++ EXE="$out"
else
  # The makefile is not used: it builds for x86 and links -lpthread.
  # The engine's SSE2 path, compiled to WebAssembly SIMD: the __SSE*__ macros select it, and SIMDe, which fetch.sh
  # left, stands in for immintrin.h. SIMDe reads x86 feature macros only on an x86 target.
  mkdir -p "$state/shim"
  printf '#define SIMDE_ENABLE_NATIVE_ALIASES\n#include "x86/sse2.h"\n' > "$state/shim/immintrin.h"
  simd="-msimd128 -D__SSE__ -D__SSE2__ -I$state/shim -I$state/simde -DSIMDE_FLOAT16_API=SIMDE_FLOAT16_API_PORTABLE"
  # Fathom's mmap is wasi-libc's emulation; a module opens no tablebase file. --embed-dir: the edits hold the net with
  # #embed. -fno-exceptions: the engine catches nothing. The stack is the native search thread's, 8 MiB.
  $CXX_WASI -x c++ -std=c++20 -O3 -flto -funroll-loops -DNDEBUG -Wall $simd -D_WASI_EMULATED_MMAN \
    -DEVALFILE=\"quantised.nnue\" -I. -IFathom -DVERSION_NAME=\"9.1\" -c 3rdparty/Fathom/src/tbprobe.c -o "$state/tbprobe.o"
  $CXX_WASI -std=c++20 -O3 -flto -funroll-loops -DNDEBUG -Wall -fno-exceptions $simd -I"$HELPER" --embed-dir=. \
    -DEVALFILE=\"quantised.nnue\" -I. -IFathom -DVERSION_NAME=\"9.1\" main.cpp "$state/tbprobe.o" "$HELPER_O" \
    -lwasi-emulated-mman -Wl,-z,stack-size=8388608 $WRAP -o "$out"
fi
