#!/bin/sh
# Builds BBC 1.1: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# The makefile's one compile of the one source file, here bbc_1.1.c, with a fixed architecture and C standard
if [ "$kind" = native ]; then
  gcc -std=gnu17 -Ofast -march=x86-64 "$tree/src/bbc_1.1.c" -o "$out"
else
  # The stack is 8 MiB, the native engine's one thread's.
  $CC_WASI -std=gnu17 -O3 -I"$HELPER" "$tree/src/bbc_1.1.c" "$HELPER_O" $WRAP -Wl,-z,stack-size=8388608 -o "$out"
fi
