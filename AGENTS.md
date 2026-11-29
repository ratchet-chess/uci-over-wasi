# Agent instructions

`README.md` describes the repo for its readers. This file has the terms, the layout and the working rules. Where
another text disagrees with this file, one of them is stale; correct it. A user decision newer than this file
holds until this file records it.

The user's decisions and the work's state are kept outside this repo. If the session's instructions do not say
where, ask the user.

## Terms

`docs/uci-over-wasi.md` § Terms defines **module**, **host** and **GUI**. This file adds **WASI build**, and quotes
wasi-adapted's row for **adapted engine**.

| term | meaning | not |
|---|---|---|
| **WASI build** | a WASI preview-1 command module that speaks UCI on stdin and stdout, as UCI over WASI states; the spec calls it a module | |
| **adapted engine** | another engine with the edits that make it a module of UCI over WASI; the how-to is uci-over-wasi's `helper/README.md` | port, WASI port |

## Layout

- `docs/uci-over-wasi.md`: the spec. Part 1 is for a module's author, Part 2 for a host's author, and Part 3 describes the reference host.
- `docs/wasm-limits.md`: what the WebAssembly target limits.
- `helper/`: the poll helper (`uci_wasi.{c,h,rs,go,zig}`), its how-to, and `echo.c`, the smallest module on it. `uci_xboard.c` and `uci_xboard.h` are the XBoard shim, for a C engine that speaks XBoard; it builds on the C helper.
- `host/wasi/`: the reference host: under Bun and Node (`main.ts`, `thread.ts`), in a page (`browser.ts`), the WASI calls both answer (`wasi.ts`), the feature decoder (`features.ts`), and the shared checker (`check.ts`, `check-browser.ts`, `check-worker.ts`).
- `tools/wasi-check.ts`: the CLI driver for `host/wasi/check.ts`. `tools/wasm-features.ts` prints `host/wasi/features.ts`.
- `tools/echo.sh`: builds `helper/echo.c` with and without threads, and runs the checker on each.
- `tools/toolchains.sh` and `tools/toolchains.txt`: the pinned wasi-sdk.
- `tools/vendor.ts`: copies the host into another repo; `--tree` copies the helper, the checker and its host at their own paths, for wasi-adapted.
- `test/`: unit tests for `host/wasi/` and `helper/`.

```sh
bun install
bun run typecheck
bun test
tools/toolchains.sh fetch && tools/toolchains.sh unpack   # the pinned wasi-sdk, into tmp/toolchains/
tools/echo.sh                                             # the helper and the checker, on the smallest module
```

## The spec

- **Parts 1 and 2 are rules, and Part 3 is a record.** A rule binds every module or every host. Part 3 says what this repo's host does.
- **A change to a rule changes the checker in the same commit.** A rule the checker cannot check says so in the spec.
- **The published names stay.** They are the custom section `uci_over_wasi` with its keys and values, the helper's file names, and its calls `uci_getline`, `uci_poll` and `uci_wait`.
- **The helper has no dependency.** It is one file per language, which an engine copies into its tree.
- **State what has not been run.** The spec's last section lists it.

## Adapted engines

- **The adapted engines are in wasi-adapted,** with their builds, their checks and their releases. Its `AGENTS.md` has their rules.
- **`helper/README.md` names the engines that teach each edit.** It cites them as folders of wasi-adapted.
- **The helper's pin of wasi-sdk is wasi-adapted's.** Move both pins together.

## Running tools

- **Run state goes in the gitignored `tmp/`.**

## Copies in other repos

- **Another repo takes the host as a copy at a recorded commit.** `bun tools/vendor.ts <folder>` writes the copy and its `README.md`. A repo that builds modules takes `--tree`, which keeps this repo's paths, so its builds make the same files as builds here.
- **Fix the host here, then copy it again.** Never edit a copy.
- **A new copy of the helper in wasi-adapted can change its modules.** Its `AGENTS.md` says how that copy goes to main.

## License

- **Everything here is under the MIT License,** the spec included. `LICENSE` has the text.
- **A new file of the host, the checker or the helper opens with the SPDX line and the copyright line.**
