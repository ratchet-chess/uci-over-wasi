#!/bin/sh
# Builds Pulse 1.7.1's C++ edition: build.sh native|module <tree> <out>
set -eu
kind=$1 tree=$2 out=$3 state=$PWD
# CMake's Release build of the engine, compiled by hand, because the build container has no CMake: the same sources,
# C++11, -O3 -DNDEBUG, and a fixed architecture. Its files throw std::exception without including <exception>, and
# name uint64_t without including <cstdint>, which the standard libraries of its time included through other
# headers and GCC 15's does not, so both builds include them first.
src=$tree/src/main/cpp
sources=$(ls "$src"/*.cpp)
if [ "$kind" = native ]; then
  g++ -std=c++11 -O3 -DNDEBUG -include exception -include cstdint -march=x86-64 -pthread $sources -o "$out"
else
  # The engine throws on input it cannot parse and catches nothing, so a throw ends it, natively and here:
  # -fwasm-exceptions keeps its throws, on wasm exception handling. -flto links the sysroot's bitcode libc++, built
  # with these flags: its prebuilt eh libraries use try_table, and a module with both forms does not compile. The
  # stack is 8 MiB, the native search thread's.
  $CXX_WASI -std=c++11 -O3 -DNDEBUG -include exception -include cstdint -fwasm-exceptions -flto -I"$HELPER" $sources "$HELPER_O" -lunwind \
    -Wl,-z,stack-size=8388608 $WRAP -o "$out"
  # the module uses exception handling, and says so for its host
  printf 'requires=exception-handling\n' > "$state/declaration.txt"
  "$WASI_SDK/bin/llvm-objcopy" --add-section=uci_over_wasi="$state/declaration.txt" "$out"
fi
