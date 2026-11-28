#!/bin/sh
# Builds Cinnamon 2.4: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3
cd "$tree/src"
if [ "$kind" = native ]; then
  # The Makefile's cinnamon64-modern build (popcnt, SSE3), on x86-64 whatever the compiler's default architecture
  # is; its flags name C++11
  make -j"$JOBS" cinnamon64-modern COMP="g++ -march=x86-64"
  cp cinnamon "$out"
  exit 0
fi
# The module: the Makefile's sources and flags, compiled by hand, its C files as C++ as the Makefile's g++ does. The
# Syzygy code's mmap and the perft's signal handler are wasi-libc's emulations; a module opens no tablebase file.
# The stack is 8 MiB, the native search thread's.
files="ChessBoard.cpp namespaces/board.cpp Eval.cpp IterativeDeeping.cpp main.cpp perft/Perft.cpp
  perft/PerftThread.cpp Search.cpp SearchManager.cpp Uci.cpp GenMoves.cpp Hash.cpp db/gaviota/GTB.cpp
  db/gaviota/gtb/compression/lzma/Lzma86Dec.c db/gaviota/gtb/compression/lzma/LzFind.c
  db/gaviota/gtb/compression/lzma/Lzma86Enc.c db/gaviota/gtb/compression/lzma/LzmaDec.c
  db/gaviota/gtb/compression/lzma/Alloc.c db/gaviota/gtb/compression/lzma/Bra86.c
  db/gaviota/gtb/compression/lzma/LzmaEnc.c db/gaviota/gtb/compression/wrap.c db/gaviota/gtb/gtb-dec.c
  db/gaviota/gtb/gtb-att.c db/gaviota/gtb/sysport/sysport.c db/gaviota/gtb/gtb-probe.c db/syzygy/SYZYGY.cpp
  db/syzygy/tbprobe.c util/Timer.cpp test/test.cpp util/Bitboard.cpp WrapperCinnamon.cpp"
$CXX_WASI -x c++ -std=c++11 -O3 -DNDEBUG -fsigned-char -funroll-loops -fno-rtti -fno-exceptions -DHAS_POPCNT -DHAS_BSF \
  -D_WASI_EMULATED_MMAN -D_WASI_EMULATED_SIGNAL -I"$HELPER" $files -x none "$HELPER_O" -lwasi-emulated-mman \
  -lwasi-emulated-signal -Wl,-z,stack-size=8388608 \
  $WRAP -o "$out"
