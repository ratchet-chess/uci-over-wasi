// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Queue, Script, canSuspend, runModule, runSuspending, wasiImports } from "../host/wasi/wasi.ts";

const ROOT = join(import.meta.dirname, "..");
const WASI_SDK = process.env.WASI_SDK || join(ROOT, "tmp", "toolchains", "wasi-sdk");
const CLANG = join(WASI_SDK, "bin", "clang");
const HAS_CLANG = existsSync(CLANG);

function compileC(name: string, source: string): Uint8Array<ArrayBuffer> {
  const work = join(ROOT, "tmp", "helper-test");
  mkdirSync(work, { recursive: true });
  const cPath = join(work, `${name}.c`);
  const wasmPath = join(work, `${name}.wasm`);
  writeFileSync(cPath, source);
  execFileSync(CLANG, [
    "--target=wasm32-wasip1",
    "-O2",
    "-Wall",
    "-Wextra",
    `-I${join(ROOT, "helper")}`,
    cPath,
    join(ROOT, "helper", "uci_wasi.c"),
    "-o",
    wasmPath,
  ]);
  const bytes = new Uint8Array(readFileSync(wasmPath));
  rmSync(cPath, { force: true });
  rmSync(wasmPath, { force: true });
  return bytes;
}

describe("C poll helper (helper/uci_wasi.c)", () => {
  it("tests uci_go_is_unbounded, uci_getline_lf, and queued_go search boundaries with stdin open", async (t) => {
    if (!HAS_CLANG || !canSuspend()) {
      t.skip("requires wasi-sdk and JSPI");
      return;
    }
    const wasm = compileC(
      "helper_burst",
      `
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "uci_wasi.h"

int main(void) {
    assert(uci_go_is_unbounded("go") == 1);
    assert(uci_go_is_unbounded("  go\\t") == 1);
    assert(uci_go_is_unbounded("go infinite") == 1);
    assert(uci_go_is_unbounded("go infinite\\n") == 1);
    assert(uci_go_is_unbounded("go ponder wtime 3000 btime 3000") == 1);
    assert(uci_go_is_unbounded("go searchmoves e2e4") == 1);
    assert(uci_go_is_unbounded("go depth 5") == 0);
    assert(uci_go_is_unbounded("go depth 5\\n") == 0);
    assert(uci_go_is_unbounded("go movetime 100") == 0);
    assert(uci_go_is_unbounded("go wtime 1000") == 0);
    assert(uci_go_is_unbounded("go btime 1000") == 0);
    assert(uci_go_is_unbounded("go nodes 500") == 0);
    assert(uci_go_is_unbounded("go mate 2") == 0);
    assert(uci_go_is_unbounded("go perft 3") == 0);
    assert(uci_go_is_unbounded("good") == 0);
    assert(uci_go_is_unbounded("uci") == 0);
    assert(uci_go_is_unbounded("") == 0);
    assert(uci_go_is_unbounded(NULL) == 0);

    // uci_getline_lf strips \\r and keeps trailing \\n
    const char *l = uci_getline_lf();
    assert(l && strcmp(l, "uci\\n") == 0);
    puts("uciok");
    fflush(stdout);

    // Search #1 starts on go infinite; wait until burst arrives (stdin stays open!)
    l = uci_getline();
    assert(l && strcmp(l, "go infinite") == 0);
    int h1 = uci_wait();
    // Burst is: stop, position startpos moves e2e4, go ponder, isready, ponderhit
    // Search #1 MUST hear STOP only, NOT PONDERHIT (which belongs to queued go ponder).
    assert(h1 == UCI_STOP);
    puts("bestmove e2e4");
    fflush(stdout);

    // UCI loop pops queued position and queued go ponder
    l = uci_getline();
    assert(l && strcmp(l, "position startpos moves e2e4") == 0);
    l = uci_getline();
    assert(l && strcmp(l, "go ponder") == 0);

    // Search #2 polls: queued isready answers readyok, queued ponderhit is heard (not STOP!)
    int h2 = uci_poll(1);
    assert(h2 == UCI_PONDERHIT);

    // Now test order check invariant: position + isready (no go) queued, then stop arrives
    int h3 = 0;
    while (!(h3 & UCI_STOP)) h3 = uci_wait();
    assert(h3 == UCI_STOP);
    puts("bestmove e7e5");
    fflush(stdout);

    l = uci_getline();
    assert(l && strcmp(l, "position startpos") == 0);
    l = uci_getline();
    assert(l && strcmp(l, "isready") == 0);
    puts("readyok");
    fflush(stdout);

    l = uci_getline();
    assert(l && strcmp(l, "quit") == 0);
    return 0;
}
`,
    );

    const mod = await WebAssembly.compile(wasm);
    const q = new Queue();
    const lines: string[] = [];
    let partial = "";
    const push = (s: string) => q.push(new TextEncoder().encode(s));

    push("uci\r\ngo infinite\n");
    const run = runSuspending(mod, q, ["helper_burst"], (fd, bytes) => {
      if (fd !== 1) return;
      partial += new TextDecoder().decode(bytes);
      for (let nl = partial.indexOf("\n"); nl >= 0; nl = partial.indexOf("\n")) {
        const line = partial.slice(0, nl);
        partial = partial.slice(nl + 1);
        lines.push(line);
        if (line === "uciok") {
          // Single burst crossing a search boundary while stdin stays open
          push("stop\nposition startpos moves e2e4\ngo ponder\nisready\nponderhit\n");
        } else if (line === "readyok" && lines.filter((x) => x === "readyok").length === 1) {
          // After search #2 answered readyok and heard ponderhit, send position + isready, then stop
          push("position startpos\nisready\n");
          setTimeout(() => push("stop\n"), 15);
        } else if (line === "bestmove e7e5") {
          push("quit\n");
        }
      }
    });

    const code = await run;
    assert.equal(code, 0);
    assert.deepEqual(lines, ["uciok", "bestmove e2e4", "readyok", "bestmove e7e5", "readyok"]);
  });

  it("uci_wait returns UCI_STOP when poll_oneoff fails instead of spinning", async (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileC(
      "helper_wait_err",
      `
#include <assert.h>
#include <stdio.h>
#include "uci_wasi.h"

int main(void) {
    int h = uci_wait();
    assert((h & UCI_STOP) != 0);
    puts("WAIT_ERR_OK");
    return 0;
}
`,
    );

    const mod = await WebAssembly.compile(wasm);
    let out = "";
    // Custom WASI imports where poll_oneoff fails with EINVAL (28), simulating a broken host.
    const wasi = wasiImports(new Script(new Uint8Array(0)), ["helper_wait_err"], (fd, b) => {
      if (fd === 1) out += new TextDecoder().decode(b);
    });
    const imp = wasi.importsFor(mod);
    const p1 = imp.wasi_snapshot_preview1 as Record<string, Function>;
    p1.poll_oneoff = () => 28;
    const inst = new WebAssembly.Instance(mod, imp);
    wasi.setMemory(inst.exports.memory as WebAssembly.Memory);
    (inst.exports._start as () => void)();
    assert.equal(out, "WAIT_ERR_OK\n");

    // Sanity check normal runModule EOF path too
    let out2 = "";
    const code = runModule(mod, new Script(new Uint8Array(0)), ["helper_wait_err"], (fd, b) => {
      if (fd === 1) out2 += new TextDecoder().decode(b);
    });
    assert.equal(code, 0);
    assert.equal(out2, "WAIT_ERR_OK\n");
  });
});
