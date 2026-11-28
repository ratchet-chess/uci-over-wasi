#!/bin/sh
# Builds Glaurung 2.2: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
src=$tree/src
# gnu++11: the oldest standard libc++ builds, for both builds, whatever the compiler's default is
if [ "$kind" = native ]; then
  # The Makefile's build, on x86-64, a fixed architecture, into the named file. Its init_safety reads one entry past
  # SafetyTable, a read whose value it never uses; GCC's loop optimizations take the read as impossible and
  # miscompile the loop into a crash, so they are off.
  make -C "$src" -j"$JOBS" CXX="g++ -march=x86-64 -std=gnu++11 -fno-aggressive-loop-optimizations"
  cp "$src/glaurung" "$out"
  exit 0
fi
# The module: the Makefile's flags, compiled by hand. The stack is 8 MiB, the native main thread's.
sources="bitboard color pawns material endgame evaluate main misc move movegen history movepick search piece
  position square direction tt value uci ucioption mersenne book bitbase san benchmark"
files=""
for s in $sources; do files="$files $src/$s.cpp"; done
$CXX_WASI -std=gnu++11 -O3 -DNDEBUG -fno-exceptions -fno-rtti -fstrict-aliasing -Wall -I"$HELPER" $files \
  "$HELPER_O" -Wl,-z,stack-size=8388608 $WRAP -o "$out"
