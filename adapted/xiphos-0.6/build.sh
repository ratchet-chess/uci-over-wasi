#!/bin/sh
# Builds Xiphos 0.6: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
sources="$tree/src/*.c $tree/src/fathom/tbprobe.c"
# -fcommon: its headers define globals that several files include, which the compilers of its time merged
if [ "$kind" = native ]; then
  # The Makefile's sse target into the named file, on x86-64 whatever the compiler's default architecture is. C17:
  # its declarations without parameters, such as void *search(), are C23 errors, and C23 is GCC 15's default.
  gcc -std=gnu17 -O3 -flto -Wall -fcommon -march=x86-64 -msse $sources -o "$out" -lm -lpthread
else
  # Fathom's mmap is wasi-libc's emulation; a module opens no tablebase file. The stack is the native search
  # thread's 8 MiB.
  $CC_WASI -O3 -flto -Wall -fcommon -I"$HELPER" -D_WASI_EMULATED_MMAN $sources "$HELPER_O" -lwasi-emulated-mman \
    -Wl,-z,stack-size=8388608 $WRAP -o "$out"
fi
