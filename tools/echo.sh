#!/bin/sh
# Builds helper/echo.c, the smallest module on the helper, with and without threads, and runs the checker on each:
#
#   tools/echo.sh
#
# The compiler is wasi-sdk, from tools/toolchains.sh unless WASI_SDK is already set. State is in tmp/echo/.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
[ -n "${WASI_SDK:-}" ] || eval "$("$here/tools/toolchains.sh" env)"
cc="$WASI_SDK/bin/clang --target=wasm32-wasip1"
cc_threads="$WASI_SDK/bin/clang --target=wasm32-wasip1-threads -pthread"
helper=$here/helper work=$here/tmp/echo
mkdir -p "$work"
$cc -O2 -Wall -Wextra -c "$helper/uci_wasi.c" -o "$work/uci_wasi.o"
$cc_threads -O2 -Wall -Wextra -c "$helper/uci_wasi.c" -o "$work/uci_wasi-threads.o"
# --wrap=pthread_create makes a missed thread start fail at link time
$cc -O2 -Wall -Wextra -I"$helper" "$helper/echo.c" "$work/uci_wasi.o" -Wl,--wrap=pthread_create -o "$work/echo.wasm"
bun "$here/tools/wasi-check.ts" "$work/echo.wasm"
if bun -e 'process.exit(typeof WebAssembly.Suspending === "function" && typeof WebAssembly.promising === "function" ? 0 : 1)'; then
  bun "$here/tools/wasi-check.ts" "$work/echo.wasm" --jspi
fi
# the first form of threads: checked where no thread starts, then on two threads
$cc_threads -O2 -Wall -Wextra -I"$helper" "$helper/echo.c" "$work/uci_wasi-threads.o" \
  -Wl,--import-memory,--export-memory,--shared-memory -Wl,--max-memory=67108864 -o "$work/echo-threads.wasm"
bun "$here/tools/wasi-check.ts" "$work/echo-threads.wasm"
exec bun "$here/tools/wasi-check.ts" "$work/echo-threads.wasm" --threads 2
