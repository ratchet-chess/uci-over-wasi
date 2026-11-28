#!/bin/sh
# Builds Ethereal 12.75: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
# The makefile's popcnt target, compiled by hand into the named file: the same sources and flags, with x86-64 in
# place of -march=native. Its nets are float math compiled into the engine; neither build contracts a multiply and
# an add into one rounding, so both compute the same evaluations.
src=$tree/src
sources="$src/*.c $src/pyrrhic/tbprobe.c"
flags="-std=gnu11 -O3 -Wall -Wextra -Wshadow -DNDEBUG -ffp-contract=off"
if [ "$kind" = native ]; then
  gcc $flags -flto -march=x86-64 -DUSE_POPCNT -msse3 -mpopcnt $sources -lpthread -lm -o "$out"
else
  # setjmp and longjmp, the search's abort, need wasm exception handling. Pyrrhic's mmap is wasi-libc's emulation;
  # a module opens no tablebase file. The stack is 8 MiB, the native search thread's.
  $CC_WASI $flags -msimd128 -mllvm -wasm-enable-sjlj -mexception-handling -D_WASI_EMULATED_MMAN -I"$HELPER" \
    $sources "$HELPER_O" -lsetjmp -lwasi-emulated-mman -lm -Wl,-z,stack-size=8388608 $WRAP -o "$out"
  # the module uses exception handling, and says so for its host
  printf 'requires=exception-handling\n' > "$state/declaration.txt"
  "$WASI_SDK/bin/llvm-objcopy" --add-section=uci_over_wasi="$state/declaration.txt" "$out"
fi
