#!/bin/sh
# Builds Floyd 0.9: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
# The Makefile's UCI engine, compiled by hand: its floydVersion comes from a Python 2 tool, which the build
# container lacks, and names the release 0.9; -DNDEBUG as its release (pgo) build has it.
src=$tree/Source
sources="$src/cplus.c $src/engine.c $src/evaluate.c $src/floydmain.c $src/format.c $src/kpk.c $src/moves.c
  $src/parse.c $src/search.c $src/test.c $src/ttable.c $src/uci.c $src/zobrist.c"
flags="-std=c11 -pedantic -Wall -Wextra -O3 -fstrict-aliasing -fomit-frame-pointer -DNDEBUG -DfloydVersion=0.9"
if [ "$kind" = native ]; then
  # x86-64, a fixed architecture whatever the compiler's default is
  gcc $flags -march=x86-64 $sources -lm -lpthread -o "$out"
else
  # setjmp and longjmp, the search's abort, need wasm exception handling. The stack is 8 MiB, the native search
  # thread's.
  $CC_WASI $flags -msimd128 -mllvm -wasm-enable-sjlj -mexception-handling -I"$HELPER" $sources "$HELPER_O" \
    -lsetjmp -lm -Wl,-z,stack-size=8388608 $WRAP -o "$out"
  # the module uses exception handling, and says so for its host
  printf 'requires=exception-handling\n' > "$state/declaration.txt"
  "$WASI_SDK/bin/llvm-objcopy" --add-section=uci_over_wasi="$state/declaration.txt" "$out"
fi
