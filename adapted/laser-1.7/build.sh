#!/bin/sh
# Builds Laser 1.7: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
# The Makefile's default build, with its -msse3 -mpopcnt, compiled by hand into the named file on x86-64, a fixed
# architecture whatever the compiler's default is. The syzygy prober's tbprobe.cpp includes tbcore.c.
src=$tree/src
sources="$src/bbinit.cpp $src/board.cpp $src/common.cpp $src/eval.cpp $src/hash.cpp $src/search.cpp $src/moveorder.cpp
  $src/uci.cpp $src/syzygy/tbprobe.cpp"
# hash.cpp calls calloc and free without including <cstdlib>, which libstdc++ includes through other headers and
# libc++ does not, so both builds include it first.
flags="-Wall -Wextra -Wcast-qual -Wshadow -DNDEBUG -ansi -pedantic -std=c++11 -O3 -flto -include cstdlib"
if [ "$kind" = native ]; then
  g++ $flags -march=x86-64 -msse3 -mpopcnt $sources -lpthread -o "$out"
else
  # The syzygy prober's mmap is wasi-libc's emulation; a module opens no tablebase file. The stack is 8 MiB, the
  # native search thread's.
  $CXX_WASI $flags -msimd128 -fno-exceptions -D_WASI_EMULATED_MMAN -I"$HELPER" $sources "$HELPER_O" \
    -lwasi-emulated-mman -Wl,-z,stack-size=8388608 $WRAP -o "$out"
fi
