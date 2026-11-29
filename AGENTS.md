# Agent instructions

`README.md` describes the repo for its readers. This file has the terms, the layout and the working rules. Where
another text disagrees with this file, one of them is stale; correct it. A user decision newer than this file
holds until this file records it.

The user's decisions and the work's state are kept outside this repo. If the session's instructions do not say
where, ask the user.

## Terms

`docs/uci-over-wasi.md` § Terms defines **module**, **host** and **GUI**. This file adds two.

| term | meaning | not |
|---|---|---|
| **WASI build** | a WASI preview-1 command module that speaks UCI on stdin and stdout, as UCI over WASI states; the spec calls it a module | |
| **adapted engine** | another engine with the edits that make it a module of UCI over WASI; the how-to is `helper/README.md` | port, WASI port |

## Layout

- `docs/uci-over-wasi.md`: the spec. Part 1 is for a module's author, Part 2 for a host's author, and Part 3 describes the reference host.
- `docs/wasm-limits.md`: what the WebAssembly target limits.
- `helper/`: the poll helper, one file per language, its how-to, and `echo.c`, the smallest module on it.
- `host/wasi/`: the reference host: under Bun and Node (`main.ts`, `thread.ts`), in a page (`browser.ts`), the WASI calls both answer (`wasi.ts`), the feature decoder (`features.ts`), and the shared checker (`check.ts`, `check-browser.ts`, `check-worker.ts`).
- `tools/wasi-check.ts`: the CLI driver for `host/wasi/check.ts`. `tools/wasm-features.ts` prints `host/wasi/features.ts`.
- `tools/adapted.sh`: fetches, builds, compares and checks one adapted engine. Its header states the form of a folder of `adapted/`.
- `tools/meta.ts`: combines an adapted folder's `pin` and `meta.json` into public `<id>.meta.json` provenance metadata for GUIs (`--check`, `--all`, `--bundle`), and validates CPW keys and `#Section` anchors when `vendor/cpw/pages` is present.
- `tools/package.ts`: packages a checked adapted module into `<out>/<id>/` with `<id>.wasm`, `<id>.meta.json`, `<id>-LICENSE.txt`, `<id>-source.tar.gz` (for copyleft engines), and `SHA256SUMS`.
- `.github/workflows/release.yml`: GitHub Actions release workflow, run from a per-engine tag (`<id>`, and `<id>-r<N>` for a revision), guarded for GitHub alone, building, checking and publishing the packaged assets. `meta-release.yml` publishes a combined `adapted-meta.json` bundle from a `meta-r<N>` tag without rebuilding modules. `release-pending.yml` dispatches both from pending tags.
- `tools/release.ts`: the release tags: the folder a tag builds, the folders with no tag, `meta-r<N>` bundle tags, and a checked module against its folder's latest release. Gitea's CI tags each untagged folder after a green push to main.
- `tools/positions.ts`: a build's moves and node counts over a position file.
- `tools/toolchains.sh` and `tools/toolchains.txt`: the pinned toolchains.
- `tools/vendor.ts`: copies the host into another repo; `--tree` copies the helper, the checker and its host at their own paths.
- `test/`: unit tests for `host/wasi/` and `tools/`.
- `adapted/<engine>-<version>/`: one adapted engine.

```sh
bun install
bun run typecheck
bun test
tools/toolchains.sh fetch && tools/toolchains.sh unpack   # the pinned toolchains, into tmp/toolchains/
tools/adapted.sh echo                                     # the helper and the checker, on the smallest module
tools/adapted.sh fetch adapted/<folder>                   # the engine's source at its pin; needs network
tools/adapted.sh check adapted/<folder>                   # both builds, their comparison, and the checker
```

## The spec

- **Parts 1 and 2 are rules, and Part 3 is a record.** A rule binds every module or every host. Part 3 says what this repo's host does.
- **A change to a rule changes the checker in the same commit.** A rule the checker cannot check says so in the spec.
- **The published names stay.** They are the custom section `uci_over_wasi` with its keys and values, the helper's file names, and its calls `uci_getline`, `uci_poll` and `uci_wait`.
- **The helper has no dependency.** It is one file per language, which an engine copies into its tree.
- **State what has not been run.** The spec's last section lists it.

## Adapted engines

- **One folder holds one engine at one version:** `pin`, `edits.patch`, `build.sh`, and `meta.json` (curated provenance and 8-15 CPW features, checked by `tools/meta.ts --all --check`). A `NOTICE` holds a notice the engine's files ask to travel with it, such as a training-data credit; `tools/package.ts` appends it to the license file. A `LICENSE` quotes the engine's terms where its tree has no license file, such as terms stated in a source file's header; `tools/package.ts` uses it in the upstream's place. `tools/adapted.sh` states the build files' form.
- **Read the engine's license in its own source,** and write it in the pin file. The folder's files are under that license.
- **Adapt only an engine whose license permits the edits and their publication.**
- **Put every edit under the target's guard,** `#ifdef __wasi__` or `cfg(target_os = "wasi")`. Open its comment with `UCI over WASI:`.
- **Keep the edits small.** Change how the search hears input, and what a module cannot have. Change nothing else.
- **The module plays the native build's search.** Their node counts are equal. A difference is a bug in the edits.
- **Never weaken a comparison or a check to pass an engine.** Report the engine that cannot pass, with the output.
- **A patch belongs to one version.** Do not expect one version's edits to apply to the next.
- **A build script names no machine path.** It uses what `tools/adapted.sh` exports.
- **Make release tags on Gitea, never on GitHub.** The GitHub repo is Gitea's push mirror, which deletes the refs Gitea lacks.
- **A folder's later build that makes another module is released as a revision,** tagged `<id>-r<N>`, on the user's word. CI's warning names the tag.
- **The native build does not depend on the machine's processor or the compiler's defaults.** Give it a fixed
  architecture and language standard, and do the same for every tool a build compiles natively whose output reaches
  the module.

## Running tools

- **Handle an engine's code only inside a container,** because it is an untrusted download. Never run its binary on the host.
- **Check in the Ubuntu release that CI names.** Both remotes run `ubuntu-26.04`, and the local container is built from `<artifacts>/scripts/uci-over-wasi-build-container/`. Move all three together.
- **`tools/adapted.sh fetch` is the one step with network,** and it runs no downloaded code. A build runs without network.
- **A CI job builds on one CPU,** because its runner shares a host with other work. `JOBS` is 1 unless a caller sets it.
- **Add adapted engines to main a few at a time.** CI builds each changed folder twice.
- **Run state goes in the gitignored `tmp/`.**

## Copies in other repos

- **Another repo takes the host as a copy at a recorded commit.** `bun tools/vendor.ts <folder>` writes the copy and its `README.md`. A repo that builds modules takes `--tree`, which keeps this repo's paths, so its builds make the same files as builds here.
- **Fix the host here, then copy it again.** Never edit a copy.

## License

- **Everything outside `adapted/` is under the MIT License,** the spec included. `LICENSE` has the text.
- **A folder of `adapted/` is under its engine's license.** `adapted/COPYING` has the text of the GNU General Public License, version 3.
- **A new file of the host, the checker or the helper opens with the SPDX line and the copyright line.**
