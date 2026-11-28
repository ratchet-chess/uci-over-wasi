#!/bin/sh
# Builds Sentinel 2.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# CMake's Release configuration, compiled by hand, because the build container has no CMake: the same sources and
# flags, with the net compiled in from the header in the tree.
cd "$tree/src"
sources="main.cpp movegen.cpp magics.cpp board.cpp tests/BoardTests.cpp move.cpp tests/PerftTests.cpp uci.cpp
  search.cpp tests/ZobristTests.cpp movepick.cpp tt.cpp timer.cpp evaluation.cpp tests/NullMoveTests.cpp see.cpp
  tests/SEETests.cpp timemanager.cpp nnue/neuralnetwork.cpp nnue/accumulator.cpp nnue/nnue.cpp tests/NNUETests.cpp
  tunable.cpp"
flags="-std=c++20 -Wall -pedantic -O3 -I. -Itests"
if [ "$kind" = native ]; then
  # CMake's ENABLE_AVX build, x86-64 under its -mavx -mavx2 whatever the compiler's default is. Its AVX, SSE4.1 and
  # scalar paths search the same nodes. nnue/datagen.cpp, the data generator's, as CMake has it.
  g++ $flags -march=x86-64 -DENABLE_AVX -mavx -mavx2 $sources nnue/datagen.cpp -lpthread -o "$out"
else
  # The engine's scalar path, which clang vectorizes with -msimd128: its SSE4.1 path through SIMDe was no faster.
  # The data generator, which starts threads and which the engine runs only in a build made for it, is left out.
  # The stack is 8 MiB, a native thread's.
  $CXX_WASI $flags -fno-exceptions -msimd128 -I"$HELPER" $sources "$HELPER_O" -Wl,-z,stack-size=8388608 $WRAP \
    -o "$out"
fi
