#!/bin/sh
# Builds Altair 7.0.0: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
cd "$tree"
sources="src/evaluation.cpp src/main.cpp src/move.cpp src/perft.cpp src/position.cpp src/search.cpp src/useful.cpp
  src/uci.cpp src/bench.cpp src/see.cpp src/bitboard.cpp src/move_ordering.cpp src/datagen.cpp src/nnue.cpp"
if [ "$kind" = native ]; then
  # The makefile's flags with g++, and x86-64-v3 in place of -march=native. Its AVX2 path and its scalar one search
  # the same nodes.
  g++ -O3 -std=c++20 -DNDEBUG -flto -pthread -march=x86-64-v3 $sources -o "$out"
else
  # The engine's portable path, which clang vectorizes with -msimd128. --embed-dir: the edits hold the net with
  # #embed, by the makefile's relative path. -fno-exceptions: the engine catches nothing. -include iterator: its
  # useful.cpp names std::back_inserter without including <iterator>, which libstdc++ brings in through other
  # headers and libc++ does not. The stack is the native search thread's 8 MiB.
  $CXX_WASI -O3 -std=c++20 -DNDEBUG -flto -msimd128 -fno-exceptions -include iterator -Wno-c23-extensions \
    -I"$HELPER" --embed-dir=. \
    $sources "$HELPER_O" -Wl,-z,stack-size=8388608 $WRAP -o "$out"
fi
