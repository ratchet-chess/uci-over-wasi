# UCI over WASI

**UCI over WASI** is a way to build a chess engine as one WebAssembly file. The file is a WASI preview-1 command
module. It speaks UCI on standard input and standard output, as a native engine does. So one file plays in a web
page, under Bun or Node, and in any other program that hosts WASI. No engine brings glue code of its own.

No standard exists in the field. This repo holds one reading of how the two fit together, and the code that goes
with it. Other engines and other hosts may adopt it. Engines adapted to it are in
[wasi-adapted](https://github.com/ratchet-chess/wasi-adapted).

The repo is developed with AI coding agents throughout. The user directs the work. The agents write the text and
the code, and run the checks. `AGENTS.md` holds the rules they work under.

**Status:** in development. The spec began in the Ratchet chess engine, which is written for it. § What has not
been run, in the spec, lists what is untested.

**License:** everything here is under the MIT License, the spec included. See `LICENSE`.

## What is here

| Path | Holds |
|---|---|
| `docs/uci-over-wasi.md` | The spec: what a module must do, and what a host must answer and deliver |
| `docs/wasm-limits.md` | What the WebAssembly target limits, for an engine written for it and for an adapted engine |
| `helper/` | The poll helper, in C, Rust and Go, and the how-to for adapting an engine |
| `host/wasi/` | The reference host, under Bun and Node and in a page |
| `tools/wasi-check.ts` | The checker: a module's handling of input during a search |

## For an engine's author

* **An engine written for the target** follows Part 1 of the spec. Its search polls standard input, and it relies
  only on the seven WASI calls the spec lists.
* **An existing engine** is adapted. `helper/README.md` is the how-to. An engine whose search has an input thread
  links the poll helper, and its periodic time check calls it. It may keep its search's other threads above
  `Threads` 1. An engine that reads nothing during a search needs no helper: its module declares the deaf
  profile.
* **Check the module:**

```sh
bun install
bun tools/wasi-check.ts <module.wasm> [--bench <nodes>]
```

## For a host's author

Part 2 of the spec states what a host answers, and three ways to deliver input to a running search. The
reference host is one implementation:

```sh
bun host/wasi/main.ts <module.wasm>          # UCI on standard input and output
bun host/wasi/main.ts <module.wasm> bench    # the arguments after the module are its own
```

`host/wasi/browser.ts` is a Worker script with stockfish.js's interface. Each message to it is one UCI line, and
each message from it is one line of the module's output.

Another repo takes the host as a copy: `bun tools/vendor.ts <folder>` writes the files and names their commit.
`bun tools/vendor.ts --tree <repo>` copies the helper, the checker and its host at their own paths, for a repo that
builds modules.

## Adapted engines

An adapted engine is another engine with the edits that make it a module. They are in
[wasi-adapted](https://github.com/ratchet-chess/wasi-adapted), one folder per engine and version, with their builds,
their checks and their releases. They cover C, C++, Rust, Go and Zig, engines on the poll helper, and the deaf
profile. `helper/README.md` is the how-to, and it cites them as examples.

```sh
tools/toolchains.sh fetch wasi-sdk && tools/toolchains.sh unpack wasi-sdk
tools/echo.sh      # helper/echo.c, the smallest module on the helper, with and without threads, through the checker
```

## Requests

* **To ask for an engine's adaptation, or to add one,** open an issue in wasi-adapted.
* **For the spec, the helper, the host or the checker,** open an issue here.

## Credits

* [UCI](https://www.shredderchess.com/chess-features/uci-universal-chess-interface.html), by Stefan Meyer-Kahlen
  and Rudolf Huber, and [WASI](https://wasi.dev): the two standards this repo joins.
* [wasi-sdk](https://github.com/WebAssembly/wasi-sdk): the compiler for C and C++ modules.
* [stockfish.js](https://github.com/nmrugg/stockfish.js): the Worker interface the page host follows.

If you see a problem with a credit or a license, please open an issue.
