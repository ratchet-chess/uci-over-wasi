# The poll helper: adapting an engine to UCI over WASI

`docs/uci-over-wasi.md` states what a module must do. This file is the how-to: how an existing engine becomes
a module that meets it. The helper is one file per language, under the MIT License, so an engine under any
license can link it.

The engines this file names as examples are adapted in [wasi-adapted](https://github.com/ratchet-chess/wasi-adapted), one folder per engine and version. Its
`tools/adapted.sh` builds and compares a folder, and `tools/positions.ts` and `tools/package.ts`, named below, are
there too.

## Which engines need it

| the engine | what the adapted engine needs |
|---|---|
| reads its input from inside its search, through `select`, `poll` or `ioctl(FIONREAD)` | no helper: wasi-libc builds all three on `poll_oneoff`. Its own code must then meet the end-of-input and `isready` rules, and pass the check; one that drops an `isready` read during a search takes the helper (Glaurung 2.2). |
| has an input thread and a stop flag | the helper, so the module runs on every host; or no helper, and the module requires threads (§ Keeping threads) |
| runs its search in a goroutine | the helper: Go has no threads in a module, and with no preemption the search runs only while the UCI loop is blocked |
| reads nothing during a search | no helper, and the deaf profile (§ A deaf engine) |

## The three calls

The helper owns standard input, and nothing else in the engine reads fd 0. A buffered reader takes bytes
ahead, so it hides a waiting line from the poll.

| C and C++ | Rust | Go | Zig | does |
|---|---|---|---|---|
| `uci_getline()` | `getline()` | `Getline()` | `getline()` | the next line: one queued during a search first, else it waits for one; none at the end of input |
| `uci_poll(unbounded)` | `poll(unbounded)` | `Poll(unbounded)` | `poll(unbounded)` | handles the input that waits now, without waiting; returns what it heard |
| `uci_wait()` | `wait()` | `Wait()` | `wait()` | waits for input or its end, then handles it as a poll of an unbounded search does |

A poll and a wait return bits: stop, quit and ponderhit. They answer `isready` themselves, and they queue
every other line in order for the UCI loop. Every line comes without its line feed, and without a carriage
return before it. Each helper also provides an unbounded-`go` check (`uci_go_is_unbounded`, `go_is_unbounded`,
`GoIsUnbounded`, `goIsUnbounded`), and the C helper adds `uci_getline_lf` for `fgets`-style parsers. Each file's
header has the rules in full.

## Adapting a thread engine

1. **Run the search on the UCI thread.** Where `go` started or woke a search thread, call the search.
2. **Read the UCI loop's lines through the helper's line read.**
3. **Poll from the engine's periodic check,** the one that reads the clock every so many nodes. Map the
   result to what the engine's own UCI loop does for `stop` and `ponderhit`. Where that check starts some nodes
   into a search, start the poll there too, so a search has a move before a stop ends it: at the end of input,
   the helper reports a stop on the first poll (Sentinel 2.0).
4. **Pass `unbounded` correctly.** It is true for `go infinite`, while pondering, and for a `go` with no limit
   the engine acts on. The helper then ends the search at the end of input, and leaves a bounded one alone.
   Take it from the `go` command as the UCI loop parsed it. An engine's own limits can hide it: one gives
   `go infinite` a time limit of `i32::MAX` milliseconds (Velvet 8.1.1), another keeps a depth limit from an
   earlier `go`, so its infinite search ends by itself and waits for its `stop` (Altair 7.0.0).
   Every `go` gets a `bestmove`: where the engine rejects a bare `go`, read it as `go infinite` under the guard
   (Carp 3.0.1).
5. **Replace each busy-wait with the helper's wait.** A finished `go infinite` or ponder search waits there
   for its `stop`. Wait only for a search that `go` began; a `bench` may set the same infinite flag (Monolith 2).
6. **Remove every other thread start, or make it inline:** helper threads, a threaded hash clear, timers.
   A timer-thread engine steps its time manager on the clock at the periodic check, during a `go` only (Tucano 9.02).
   An engine's own single-threaded configuration (such as `NO_THREADS`) is a clean base. Check that its bench sets its
   own limits (Rodent III 0.244). A module built for threads keeps the search's helper threads above `Threads` 1
   (§ Keeping threads).
7. **Cap the options.** `Threads` has a maximum of 1 in a module without threads. `Hash` has a maximum the module can allocate; the
   adapted engines in wasi-adapted use 1024 MB.
8. **Keep the patch small.** Put each edit under the language's guard for the target, with a comment that
   says why.

## Building

| language | build | notes |
|---|---|---|
| C, C++ | wasi-sdk's clang with `--target=wasm32-wasip1`; link the helper's object | Link with `-Wl,--wrap=pthread_create`. Set the stack with `-Wl,-z,stack-size=<bytes>`. `-msimd128` turns on SIMD. |
| Rust | `cargo build --release --target wasm32-wasip1`; copy `uci_wasi.rs` into the crate as a module | Set the stack with `-Clink-arg=-zstack-size=<bytes>`. `-Ctarget-feature=+simd128` turns on SIMD. |
| Go | `GOOS=wasip1 GOARCH=wasm go build`; copy `uci_wasi.go` into the tree as a package | Nothing traps a `go` statement the edits missed; such a goroutine never runs. A context's timer runs only when a goroutine yields: call `runtime.Gosched()` at the search's periodic check (Combusken 2.0.0). |
| Zig | `zig build -Dtarget=wasm32-wasi -Dcpu=generic+simd128`; copy `uci_wasi.zig` into the tree and import it (or compile `uci_wasi.c` and declare its calls `extern`) | A single-threaded build refuses `std.Thread.spawn` at compile time. Set the stack with the executable's `stack_size`. Build the module stripped: its debug information records the build's folders. |

- **`--wrap=pthread_create`** is for the `wasm32-wasip1` target, where a module starts no thread. It sends
  every thread start to a function in the C helper that prints a message and traps. A thread start the edits missed then fails loudly. Without it, wasi-libc's `pthread_create`
  returns an error that an engine may ignore.
- **The stack.** The linker's default stack is small. Give the module the size of the native search
  thread's stack.
- **`setjmp` and `longjmp`** in C need `-mllvm -wasm-enable-sjlj -mexception-handling`, and `-lsetjmp` at
  the link. Build a C `setjmp`/`longjmp` module without `-flto`, so `-wasm-enable-sjlj` runs at compile time
  (Demolito 2020-04-26, Weiss 1.2). The module then uses WebAssembly exception
  handling, and declares `requires=exception-handling` (§ The declaration). The pinned wasi-sdk emits the legacy
  form, `try` and `catch`, which every browser has. `-mllvm -wasm-use-legacy-eh=false` emits the exnref form,
  `try_table`, which Safari has only from 18.4.
- **C++ exceptions.** Build with `-fno-exceptions` where the engine throws nothing. A throw that nothing catches
  ends the engine either way: put `std::abort()` in its place under the guard (Koivisto 9.0). Where it catches what
  it throws, build with `-fwasm-exceptions` and link `-lunwind`; the module then declares
  `requires=exception-handling` (Topple 0.8.1). Do the same where it throws in too many places to replace. Add
  `-flto`: the sysroot's prebuilt libraries for exceptions use `try_table`, the code clang emits uses the legacy
  form, and a runtime refuses a module with both. With `-flto` the link takes the sysroot's bitcode libc++, built
  in the module's form. Link with `-Wl,-mllvm,-wasm-enable-eh` too: the link-time code generator does not get
  `-fwasm-exceptions`, and without it compiles every `catch` away, so a throw ends the module (Texel 1.12). Test a
  throw that the engine catches.
- **Code that only g++ accepts.** clang finds some comparisons ambiguous among C++20's rewritten operators, where
  g++ takes a member. Add the exact overload under the guard (Clover 9.1).
- **No common symbols.** A wasm object has none, so `-fcommon` does not merge a global that a header defines. Under
  the guard, declare it `extern` in the header and define it in one file, and keep `-fcommon` natively
  (Xiphos 0.6, Demolito 2020-04-26).
- **wasi-libc emulations.** Define `-D_WASI_EMULATED_GETPID`, `-D_WASI_EMULATED_SIGNAL`, or `-D_WASI_EMULATED_MMAN`
  and link the matching `-lwasi-emulated-*` library when needed (Nemorino 5.08, Tucano 9.02, Monolith 2). Emulated
  `mmap` lacks `madvise`; guard `madvise` calls out.
- **Tablebase headers.** Pyrrhic's and Fathom's `stdendian.h` need `|| defined(__wasi__)` for endianness detection
  (Ethereal 12.75, Weiss 1.2, Minic 2.46). Older Fathom uses x86 assembly for bit scans unless
  `-DTB_CUSTOM_LSB=__builtin_ctzll` overrides it (Tucano 9.02).
- **CRLF source files.** Preserve the original line endings when patching CRLF sources so the patch applies cleanly
  (Monolith 2).
- **Generated headers and optional libraries.** Where `configure` cannot run in the container, give both builds the
  same `config.h` and a stub header for any disabled optional library (Sjeng 11.2's `gdbm.h`).
- **A dependency the engine's build downloads,** such as CMake's `FetchContent`. Its `fetch.sh` gets it at the
  pinned commit, into the tree where the build puts it, so the edits can patch it (Topple 0.8.1).
- **A Go module without `go.sum`.** Its `fetch.sh` writes the two hashes that `go mod download -json` checked
  against the checksum database. It sets `-modcacherw`, so a later fetch can remove the cache (Combusken 2.0.0).
- **A call with another signature traps.** C lets a call pass arguments to a function declared without
  parameters, and wasm-ld makes such a call a trap, with the warning `function signature mismatch`. Under the
  guard, call the function as it is defined (Ethereal 12.75).
- **Memory never shrinks.** Free the old hash table before allocating its replacement. In Go, also
  run the collector first.
- **A net compiled in through incbin.** incbin's assembler block has no WebAssembly form. Use C23 `#embed`
  in its place, and name the net's folder with `--embed-dir`. Rust's `include_bytes!` needs no change.
- **A net on x86 intrinsics.** wasi-sdk refuses `immintrin.h`, so the engine builds on its portable path, which
  `-msimd128` lets clang vectorize. Portable vector source, such as Rust's `std::simd`, compiles to 128-bit steps
  as written. For a faster net, compile the engine's SSE path through SIMDe, whose x86 headers lower to
  `wasm_simd128.h` (Prune 4.0.1, Halogen 16, PlentyChess 8.0.0, Stockfish 19). Define the engine's
  `__SSE*__` macros, and give the engine a shim header that includes SIMDe's `x86/sse4.1.h`, under each x86 header
  name it includes; SIMDe reads those macros only on an x86 target. Write the shims in
  `tmp/adapted/<folder>/shim/`, because `tools/package.ts` ships the copyright lines of the SIMDe headers they
  include. Measure the result against the portable path, which can be the faster one: against SIMDe's AVX2
  emulation (Renegade 1.3.0), and against an SSE path too (Caissa 2.0).
- **An engine's paths can search different nodes.** Where its AVX2 and 128-bit paths differ natively, give the
  native build the module's vector width (Prune 4.0.1, `x86-64-v2`).
- **A net's 128-bit path needs the 128-bit weight layout.** An engine that permutes its weights for AVX2 keeps a
  separate layout for 128-bit vectors. Load that one.
- **A net compiled in has no alignment of its own.** incbin aligned it; `#embed` into a byte array does not.
  Copy the net to aligned memory, or align the array, where the engine's loader checks alignment.
- **A float layer that uses fused multiply-add stays scalar.** WebAssembly has no fused 128-bit multiply-add
  outside relaxed SIMD, whose `relaxed_madd` is not exact. Keep `fmaf` or `std::fma` on the scalar path, or the
  module's node counts differ from the native build's.
- **Check that the SIMD reached the net's hot functions,** one function at a time. A whole-module count of
  SIMD instructions misses a kernel or a float layer left scalar.
- **In a 128-bit kernel, combine lanes with shuffles,** not `extract_lane`. Test a lane for nonzero with `ne`,
  not a signed `gt`, which is wrong for negative lanes.
- **Relaxed SIMD** (`-mrelaxed-simd`) is allowed only in its exact form (`docs/uci-over-wasi.md` § Form). The
  module then declares `requires=relaxed-simd`, and its node signature must be equal on x86 and on ARM.
- **No 64-bit atomics.** wasm32 has them only in the threads proposal, which a module without threads does not use.
  Zig refuses a 64-bit atomic there at compile time. Where a value is only compared, a 32-bit one does (pawnocchio 2.0).
- **An engine with a WebAssembly build of its own.** Keep its single-threaded path, and put WASI's clock and
  output and the helper where its host imports were (Avalanche 5.0.0).
- **Sizes have 32 bits.** `size_t`, `long` and Rust's `usize` are 32-bit types in a module. Where a value
  needs 64 bits, name a 64-bit type. A table that is compiled in with 64-bit entries is one such place (Carp
  3.0.1's reduction table, read as `u64`), and a `size_t` shifted right by 32 another: the shift is undefined
  (Halogen 16's hash index). A field packed above bit 31 of a `usize` is a third, and only the node counts show it:
  the module searches more nodes for the same moves (Rustic Alpha 3.0.0's move sort score, from bit 24). A native
  x86-64 build can also differ from its era's 32-bit builds through `long` (Sjeng 11.2's eval cache).
- **Uninitialized tables.** Zero any uninitialized heap table in the module. Natively, fresh OS pages arrive zeroed,
  while WebAssembly linear memory reuses freed pages (Monolith 2). Only a sequential bench finds this; fresh-process
  positions do not.
- **Traps that pass natively.** An out-of-bounds write before linear memory traps in a module where a native build
  lets it pass silently (Minic 2.46). Calling `fclose(NULL)` also traps in a module, through `call_indirect`
  (Sjeng 11.2).
- **An out-of-bounds read the engine never uses can crash both builds.** GCC and clang take such a read as
  impossible and miscompile its loop. Stop the loop before the read under the guard, where the result is the same,
  and build natively with `-fno-aggressive-loop-optimizations` (Glaurung 2.2). A sanitizer build finds the read.
- **libc++ is built with its ABI version 2.** Its `std::array` and `std::string_view` iterators are classes, not
  pointers as in libstdc++. Where the engine takes them as pointers, name the pointer under the guard. libc++ also
  needs `-std=c++14` or newer for `constexpr std::array`.
- **libc++'s `stringbuf` ignores `pubsetbuf`.** An engine that reads its compiled-in net through
  `istringstream::rdbuf()->pubsetbuf` reads nothing in a module. Under the guard, build the stream from a copy of
  the array (Sentinel 2.0).
- **libc++ includes less through other headers than libstdc++.** An engine that calls `calloc` or names `uint64_t`
  without its header compiles with libstdc++ alone. Include the header first in both builds, as `-include cstdlib`
  (Laser 1.7), and leave the source as it is.
- **A Rust mask wider than 16 lanes.** The pinned Rust returns `to_bitmask()` of such a mask with its 16-lane
  groups in reverse order in WebAssembly SIMD. Build the bitmask from 16-lane masks (Cinder 0.6.1). A perft
  against the native build finds the wrong move generation it causes.

## Keeping threads

A module may search on several threads (`docs/uci-over-wasi.md` § Threads), in one of two forms.

1. **Threads above `Threads` 1 only, the form to choose.** Adapt the UCI loop through the poll helper, as
   above. Start the search's other threads only when `Threads` is above 1. The module declares nothing for
   threads, and plays on one thread where a host starts none.
2. **The engine's own threads at every setting.** Keep the input thread or the search thread. The module
   declares `requires=threads`, and runs only where a host starts threads. Its UCI loop still meets the
   spec's line rules, which a native thread engine often breaks: an `isready` waits behind a queued line, and
   the end of input does not end a timed search.

| language | build |
|---|---|
| C, C++ | `--target=wasm32-wasip1-threads -pthread`, for the helper's object too; link with `-Wl,--import-memory,--export-memory,--shared-memory,--max-memory=<bytes>` and no `--wrap=pthread_create` |
| Rust | `--target wasm32-wasip1-threads`; no Rust module with threads has run yet |
| Go | no threads |

- **The memory's maximum** is `--max-memory`. The largest `Hash` fits inside it, and phones refuse a large
  one (`docs/uci-over-wasi.md` § Threads).
- **A thread's stack.** `-Wl,-z,stack-size` sets the first thread's stack only. wasi-libc gives another thread
  128 KiB with no guard, so set a search thread's stack with `pthread_attr_setstacksize`.
- **`Threads` 1 plays the module's node signature.** Check it there with `--bench`, and the input during a
  search with `--threads`.

## The declaration

A module declares its profile, and each feature it uses beyond WebAssembly 2.0, in a custom section
(`docs/uci-over-wasi.md` § The declaration). Add the section after the link:

```sh
printf 'requires=exception-handling\n' > declaration.txt
llvm-objcopy --add-section=uci_over_wasi=declaration.txt engine.wasm
```

`tools/wasm-features.ts <module.wasm>` lists the features a module uses, and the checker compares them with
the section.

## A deaf engine

An engine that reads nothing during a search needs no helper and no change to its input code. Its module
declares the deaf profile, `profile=deaf`, so its host keeps `stop` and an unbounded `go` away from it.

## An XBoard engine

An engine that speaks only XBoard keeps its own command loop, and the XBoard shim speaks UCI for it inside the
module. `uci_xboard.h` has what the shim translates; it builds on the C helper, so link `uci_wasi.c` too.

1. **Include `uci_xboard.h` after `<stdio.h>`,** under the guard, in every file of the engine. It renames `stdin`,
   `stdout` and the stdio calls that use them, so the engine reads XBoard lines from the shim and prints to it.
2. **Call `uci_xboard_start` first in `main`,** with the engine's name and author, and its quirks: a setboard it
   declares no feature for, and a rewrite of output lines in a form of its own.
3. **Poll the shim from the engine's periodic input check,** in place of `select` on stdin, and act on a nonzero
   result as the engine acts on input. Poll often, every thousand nodes or so: the shim ends a movetime at a poll.
4. **The engine needs a way to set a FEN,** a `setboard` command, and a thinking line that holds the whole
   search's node count whatever its speed. An engine that lacks either takes a small guarded edit (Phalanx XII).
5. **Flag an engine that misreads XBoard's clock with `UCI_XBOARD_BUDGET`.** Old protocol 1 engines take
   `level 0 M 0` as M minutes per move, or `time` in seconds (GNU Chess 3.1 and older). GNU Chess 5.07 reads
   `level`'s base as a fraction of a minute, and `time` as the clock of the side not to move. The shim then gives
   the engine no clock, and ends the search at the clock's share for the move, as it ends a movetime.
6. **Flag an engine that reads a promotion only as bare coordinates with `UCI_XBOARD_BARE_PROMOTION`.** It
   rejects `e7e8q`, so its board leaves the game's at the first promotion (GNU Chess 1987-12 and 1989-08).
7. **Flag an engine that takes `depth N` and ignores `sd` without a word with `UCI_XBOARD_DEPTH`.** The shim
   gives a depth as `sd N` until it hears a refusal, and such an engine gives none (GNU Chess 1987-12).

What the adaptations so far taught:

- **Every call that writes to stdout must reach the shim.** The header renames the stdio calls that write
  to stdout without naming it. A call that escapes splits a line between the two streams, and the shim answers
  `bestmove 0000` (Chenard's `vprintf`).
- **An engine that answers a refusal on stderr defines `UCI_XBOARD_STDERR`,** or the shim never hears that it
  refuses `sd` (Gullydeckel).
- **Guard a native startup's `system()` call out of the module,** such as reading `/proc/cpuinfo`.
  Clang also rejects GCC's `#if #system(unix)` assertion: guard it as `#if 1` in the module.
- **Drive a protocol 1 engine's native build with `quit`, not the end of input.** Some spin on end of input.
- **Some engines read only a six-field FEN.** Give their position file the move counters.
- **Old engines write a promotion with no piece, and make a queen.** XBoard reads it that way, and so does the
  shim (Fairy-Max 4.8j, GNU Chess 3.1 and older).
- **Some engines plan a move from `level` alone and ignore `time`.** The shim's `level` states the time left, so
  they plan from the clock as it stands (HoiChess 0.10.3, GNU Chess 4.0). Engines read its base in different
  forms, minutes, minutes:seconds or a fraction of a minute: read the engine's `level`, and time its moves in a
  clocked game, before you trust it. A move that takes a millisecond on a clock of seconds is a misread too.
- **A protocol 1 engine can keep an `sd` for every later search, `new` or not.** The shim sends `sd` only for a
  depth, so a clocked search keeps the engine's own depth (MSCP 1.4).
- **A root move order that the clock seeds varies the native build's node counts at a fixed depth.** Compare
  with a gate that seeds it with a constant, and keep the clock's seed in the module (Chenard).

The native build stays the engine as released. `tools/positions.ts --xboard` drives it with the lines the shim
sends, so the comparison crosses the shim.

## Checking an adapted engine

- **`bun tools/wasi-check.ts <module.wasm>`** checks the module's handling of input during a search.
  `--bench <nodes>` also runs the engine's bench from the command line and looks for that node count on a line
  that names nodes.
- **The adapted engine's node counts equal the native build's.** A difference is a bug in the edits.
- **Check that a position file's searches differ.** An engine that drops a `position` sent before its first
  `isready`, as `tools/positions.ts` sends one, searches the start position every time, so both builds agree on
  nothing. A gate that keeps the position gives the comparison its positions (Sentinel 2.0).
- **Compare the engine's full bench where it has one and the check's time allows it.** A position file comes
  second: a fixed-depth suite can match native while the full bench differs, as a float layer left unfused does.
  An engine without a usable bench, or with one too long for the check, compares moves and node counts over a
  position file. Run the bench by hand when a folder compares by positions. Sequential searches catch uninitialized
  tables and broken bench limits that fresh-process positions miss (Monolith 2, Rodent III 0.244).
- **Compiled-in opening books.** A compiled-in book hides the search from the checker (Rodent III 0.244).
  `go movetime` returning far sooner than its limit is the sign; disable the book in the module.
- **Position-file quirks.** Some engines check the clock on a depth-only `go` and get zero time without a limit.
  Compare with `go depth N` plus the engine's largest `movetime` (Tucano 9.02). Some engines parse exactly six FEN
  fields, so every FEN in the position file needs its move counters (Minic 2.46).
- **Native end-of-input spins.** Some native engines spin at the end of input instead of exiting; drive them with
  `quit`, never by closing stdin alone (Minic 2.46, Monolith 2).
- **An engine whose play depends on its standard library** is the exception. `std::sort` orders equal
  scores differently under libstdc++ and libc++, so such a module differs from its native build. Its gate
  is a throwaway pair: the native and the wasm build agree once `std::stable_sort` is patched into both.
  The shipped module keeps the engine's own code. Hash keys from the C library's `rand()` are another such
  dependency, and keys seeded by the clock differ from run to run: that gate gives both builds keys from a fixed
  seed and a generator of their own (Xiphos 0.6). A race in the native build's threads, which a module has none of,
  takes a gate too: the gate makes the native build wait for its search thread (Topple 0.8.1). So do a native
  Threads default of the machine's cores (Glaurung 2.2), a native input that loses lines a buffered reader took
  ahead (Blunder 8.5.5), and a reported node count that races the next depth's search (Combusken 2.0.0).
