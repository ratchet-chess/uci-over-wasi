#!/bin/sh
# Builds Koivisto 9.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
if [ "$kind" = native ]; then
  # The makefile's AVX2 build, a fixed architecture: no detection of this machine's processor, no PEXT, no profile
  # run, and x86-64 under its -mavx2 whatever the compiler's default is. EVALFILE: the net that fetch.sh left, so the
  # makefile updates no submodule.
  make -C "$tree/src_files" build DEBUG=0 NATIVE=0 PGO=0 LTO=1 DETECT=0 VALGRIND=0 STATIC=0 PEXT=0 AVX2=1 NAMING=0 \
    CXX="g++ -march=x86-64" EVALFILE="$state/default.net" EXE="$out"
else
  # The makefile is not used: it builds for x86 and links -lpthread.
  # The engine's SSE2 path, compiled to WebAssembly SIMD: the __SSE*__ macros select it, and SIMDe, which fetch.sh
  # left, stands in for immintrin.h. SIMDe reads x86 feature macros only on an x86 target.
  cd "$tree/src_files"
  mkdir -p "$state/shim"
  printf '#define SIMDE_ENABLE_NATIVE_ALIASES\n#include "x86/sse2.h"\n' > "$state/shim/immintrin.h"
  simd="-msimd128 -D__SSE__ -D__SSE2__ -I$state/shim -I$state/simde -DSIMDE_FLOAT16_API=SIMDE_FLOAT16_API_PORTABLE"
  # The makefile's flags. Fathom's mmap is wasi-libc's emulation; a module opens no tablebase file. --embed-dir: the
  # edits hold the net with #embed. -fno-exceptions: the engine catches nothing. The stack is the native search
  # thread's, 8 MiB.
  $CC_WASI -O3 -DNDEBUG -D_WASI_EMULATED_MMAN -c syzygy/tbprobe.c -o "$state/tbprobe.o"
  $CXX_WASI -std=c++17 -O3 -flto -DNDEBUG -Wall -Wextra -Wshadow -fno-exceptions $simd -I"$HELPER" \
    --embed-dir="$state" -DEVALFILE=\"default.net\" -DMINOR_VERSION=0 -DMAJOR_VERSION=9 *.cpp "$state/tbprobe.o" \
    "$HELPER_O" -lwasi-emulated-mman -Wl,-z,stack-size=8388608 $WRAP -o "$out"
fi
