#!/bin/sh
# Builds Texel 1.12: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
# CMake's Release build, compiled by hand, because the build container has no CMake: the same sources, C++11, -O3
# without -DNDEBUG, which its CMakeLists removes, and -fno-stack-protector. Its C files, Gaviota's tablebase code,
# are C17.
lib=$tree/lib/texellib
inc="-I$lib -I$lib/book -I$lib/debug -I$lib/hw -I$lib/nn -I$lib/tb -I$lib/util -I$lib/tb/gtb/sysport
  -I$lib/tb/gtb/compression -I$lib/tb/gtb/compression/lzma"
csrc=$(find "$lib" -name '*.c' ! -name incbin.c | sort)
cxxsrc="$(find "$lib" -name '*.cpp' | sort) $(ls "$tree"/app/texel/*.cpp)"
rm -rf "$state/obj" && mkdir -p "$state/obj"
if [ "$kind" = native ]; then
  # The release script's native build, AVX2 with BMI2, POPCNT, CTZ and prefetch, on x86-64 whatever the compiler's
  # default is: its AVX2, SSSE3 and plain paths search the same nodes. No large pages and no NUMA, which change
  # no search. The net is compiled in by CMake's nndata.cpp.in, its path filled in as CMake does.
  sed "s|\${NNDATA_FILE}|$tree/nndata.tbin.compr|" "$lib/nn/nndata.cpp.in" > "$state/obj/nndata.cpp"
  arch="-march=x86-64 -mssse3 -mavx2 -mbmi2 -mpopcnt -DUSE_SSSE3 -DUSE_AVX2 -DUSE_BMI2 -DUSE_POPCNT -DUSE_CTZ
    -DUSE_PREFETCH"
  for f in $csrc; do
    gcc -std=gnu17 -O3 -fno-stack-protector $arch $inc -c "$f" -o "$state/obj/$(basename "$f").o"
  done
  g++ -std=c++11 -O3 -fno-stack-protector -Wno-psabi $arch -DHAS_RT $inc $cxxsrc "$state/obj/nndata.cpp" \
    "$state"/obj/*.o -pthread -lrt -o "$out"
else
  # The engine's plain path, which clang vectorizes with -msimd128, with CTZ. The edits embed the net with #embed
  # from the tree's root. The search stops by throwing an exception, which -fwasm-exceptions builds on wasm
  # exception handling: -flto takes the sysroot's bitcode libc++, so the module holds one form of it, and the link's
  # -wasm-enable-eh gives the link-time code generator the same setting, which would otherwise compile every catch
  # away. The tablebase code's mmap is wasi-libc's
  # emulation; a module opens no tablebase file, and its mutexes are wasi-libc's, which no second thread contends. The
  # stack is the native search thread's 8 MiB.
  flags="-O3 -fno-stack-protector -msimd128 -DUSE_CTZ -DUSE_PREFETCH -D_WASI_EMULATED_MMAN"
  for f in $csrc; do
    $CC_WASI -std=gnu17 $flags $inc -c "$f" -o "$state/obj/$(basename "$f").o"
  done
  $CXX_WASI -std=c++11 $flags -DHAS_RT -fwasm-exceptions -flto -Wno-c23-extensions -I"$HELPER" $inc \
    --embed-dir="$tree" $cxxsrc "$state"/obj/*.o "$HELPER_O" -Wl,-mllvm,-wasm-enable-eh -lwasi-emulated-mman -lunwind \
    -Wl,-z,stack-size=8388608 $WRAP -o "$out"
  # the module uses exception handling, and says so for its host
  printf 'requires=exception-handling\n' > "$state/declaration.txt"
  "$WASI_SDK/bin/llvm-objcopy" --add-section=uci_over_wasi="$state/declaration.txt" "$out"
fi
