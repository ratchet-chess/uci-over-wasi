#!/bin/sh
# Builds Topple 0.8.1: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
# CMake's Topple target, compiled by hand, because the build container has no CMake: the same sources, the same
# definitions, and Fathom where fetch.sh put it, at the commit that CMake's FetchContent names.
fathom=$tree/_deps/fathom-src/src
sources="board.cpp bb.cpp hash.cpp movegen.cpp movesort.cpp eval.cpp pawns.cpp search.cpp pvs.cpp
  syzygy/tbconfig.cpp syzygy/fathom.cpp main.cpp"
flags="-O3 -DNDEBUG -flto -I$tree/syzygy -I$fathom"
cd "$tree"
if [ "$kind" = native ]; then
  # The release's popcnt target, nehalem: a fixed architecture in place of -march=native. Fathom's C file at
  # gnu17, whatever the compiler's default is.
  gcc -std=gnu17 $flags -march=nehalem -c "$fathom/tbprobe.c" -o "$state/tbprobe.o"
  g++ -std=c++17 $flags -march=nehalem -DTOPPLE_VER=\"0.8.1\" $sources "$state/tbprobe.o" -pthread -o "$out"
else
  # Fathom's mmap is wasi-libc's emulation; a module opens no tablebase file. The engine parses its input with C++
  # exceptions, which -fwasm-exceptions builds on wasm exception handling; -wasm-enable-eh gives the link-time code
  # generator the same setting, which would otherwise compile every catch away. The stack is 8 MiB, a native thread's.
  $CC_WASI $flags -D_WASI_EMULATED_MMAN -c "$fathom/tbprobe.c" -o "$state/tbprobe.o"
  $CXX_WASI -std=c++17 $flags -fwasm-exceptions -I"$HELPER" -DTOPPLE_VER=\"0.8.1\" $sources "$state/tbprobe.o" \
    "$HELPER_O" -Wl,-mllvm,-wasm-enable-eh -lwasi-emulated-mman -lunwind -Wl,-z,stack-size=8388608 $WRAP -o "$out"
  # the module uses exception handling, and says so for its host
  printf 'requires=exception-handling\n' > "$state/declaration.txt"
  "$WASI_SDK/bin/llvm-objcopy" --add-section=uci_over_wasi="$state/declaration.txt" "$out"
fi
