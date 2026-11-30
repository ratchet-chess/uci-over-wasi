// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Script, runModule } from "../host/wasi/wasi.ts";

const ROOT = join(import.meta.dirname, "..");
const WASI_SDK = process.env.WASI_SDK || join(ROOT, "tmp", "toolchains", "wasi-sdk");
const CLANG = join(WASI_SDK, "bin", "clang");
const HAS_CLANG = existsSync(CLANG);

function compileXboard(name: string, source: string): Uint8Array<ArrayBuffer> {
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
    join(ROOT, "helper", "uci_xboard.c"),
    join(ROOT, "helper", "uci_wasi.c"),
    "-o",
    wasmPath,
  ]);
  const bytes = new Uint8Array(readFileSync(wasmPath));
  rmSync(cPath, { force: true });
  rmSync(wasmPath, { force: true });
  return bytes;
}

describe("XBoard shim (helper/uci_xboard.c)", () => {
  it("translates SAN bestmove and multi-move SAN PVs including castling, en passant, disambiguation and promotions", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileXboard(
      "xb_san_out",
      `
#include <stdio.h>
#include <string.h>
#include "uci_xboard.h"

int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockSAN", "Test", 0, NULL });
    char line[256];
    int search = 0;
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\\r\\n")] = 0;
        if (strcmp(line, "protover 2") == 0) {
            printf("feature setboard=1 usermove=1 san=1 memory=1 myname=\\"MockSAN 1\\" done=1\\n");
        } else if (strncmp(line, "usermove ", 9) == 0) {
            /* echo received SAN move as a thinking-line comment via stderr? no, assert inside C! */
            fprintf(stderr, "RECV:%s\\n", line);
        } else if (strncmp(line, "memory ", 7) == 0) {
            fprintf(stderr, "MEM:%s\\n", line);
        } else if (strcmp(line, "go") == 0) {
            search++;
            if (search == 1) {
                /* After 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 -> White castles and PV continues in SAN */
                printf("4 25 10 1234 5. O-O Nxe4 6. d4 exd4 7. Re1 d5\\n");
                printf("move O-O\\n");
            } else if (search == 2) {
                /* En passant + disambiguated knight + promotion in PV */
                printf("3 150 5 500 1. dxe6 fxe6 2. Nbd2 c5 3. e8=Q+\\n");
                printf("move dxe6\\n");
            }
        } else if (strcmp(line, "quit") == 0) {
            break;
        }
    }
    return 0;
}
`,
    );

    let err = "";
    const mod = new WebAssembly.Module(wasm);
    let out = "";
    const input = [
      "uci",
      "setoption name Hash value 64",
      "isready",
      "position startpos moves e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6",
      "go depth 4",
      // Position with white pawn d5, black pawn e5 (ep e6), knights on b1 & f3 both able to reach d2, white pawn on e7, e8 empty
      "position fen rnbq1bk1/2p1Pppp/8/3Pp3/8/5N2/PPP2PPP/RNBQKB1R w KQ e6 0 1",
      "go depth 3",
      "quit",
      "",
    ].join("\n");
    const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
      if (fd === 1) out += new TextDecoder().decode(bytes);
      if (fd === 2) err += new TextDecoder().decode(bytes);
    });
    assert.equal(code, 0);

    const lines = out.trim().split("\n");
    assert.ok(lines.includes("id name MockSAN 1"));
    assert.ok(lines.includes("option name Hash type spin default 16 min 1 max 1024"));
    assert.ok(lines.includes("uciok"));
    assert.ok(lines.includes("readyok"));
    // Search 1: SAN PV translated to UCI
    assert.ok(lines.includes("info depth 4 score cp 25 time 100 nodes 1234 nps 12340 pv e1g1 f6e4 d2d4 e5d4 f1e1 d7d5"));
    assert.ok(lines.includes("bestmove e1g1"));
    // Search 2: en passant, disambiguated knight Nbd2, and promotion e8=Q+
    assert.ok(lines.includes("info depth 3 score cp 150 time 50 nodes 500 nps 10000 pv d5e6 f7e6 b1d2 c7c5 e7e8q"));
    assert.ok(lines.includes("bestmove d5e6"));

    // Verify UCI->SAN input translation and memory forwarding
    const errLines = err.trim().split("\n");
    assert.ok(errLines.includes("MEM:memory 64"));
    assert.deepEqual(
      errLines.filter((l) => l.startsWith("RECV:")),
      [
        "RECV:usermove e4",
        "RECV:usermove e5",
        "RECV:usermove Nf3",
        "RECV:usermove Nc6",
        "RECV:usermove Bb5",
        "RECV:usermove a6",
        "RECV:usermove Ba4",
        "RECV:usermove Nf6",
      ],
    );
  });

  it("sets a FEN via protocol-1 edit mode under UCI_XBOARD_EDIT for both White and Black to move", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileXboard(
      "xb_edit",
      `
#include <stdio.h>
#include <string.h>
#include "uci_xboard.h"

int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockEdit", "Test", UCI_XBOARD_EDIT, NULL });
    char line[256];
    int in_edit = 0;
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\\r\\n")] = 0;
        fprintf(stderr, "IN:%s\\n", line);
        if (strcmp(line, "edit") == 0) { in_edit = 1; continue; }
        if (in_edit) { if (strcmp(line, ".") == 0) in_edit = 0; continue; }
        if (strcmp(line, "go") == 0) {
            printf("1 0 1 10 Ka2\\n");
            printf("move Ka2\\n");
        } else if (strcmp(line, "quit") == 0) {
            break;
        }
    }
    return 0;
}
`,
    );

    let err = "";
    const mod = new WebAssembly.Module(wasm);
    let out = "";
    const input = [
      "uci",
      "position fen 7k/8/8/8/8/8/8/K7 w - - 0 1",
      "go depth 1",
      "position fen 7k/8/8/8/8/8/8/K7 b - - 0 1",
      "go depth 1",
      "quit",
      "",
    ].join("\n");
    const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
      if (fd === 1) out += new TextDecoder().decode(bytes);
      if (fd === 2) err += new TextDecoder().decode(bytes);
    });
    assert.equal(code, 0);

    const outLines = out.trim().split("\n");
    assert.ok(outLines.includes("bestmove a1a2"));

    const inLines = err.trim().split("\n");
    const firstEdit = inLines.indexOf("IN:edit");
    assert.ok(firstEdit > 0);
    assert.equal(inLines[firstEdit - 1], "IN:force");
    assert.deepEqual(inLines.slice(firstEdit, firstEdit + 6), ["IN:edit", "IN:#", "IN:Ka1", "IN:c", "IN:Kh8", "IN:."]);

    const secondEdit = inLines.indexOf("IN:edit", firstEdit + 1);
    assert.ok(secondEdit > firstEdit);
    assert.equal(inLines[secondEdit - 1], "IN:a2a3");
    assert.deepEqual(inLines.slice(secondEdit, secondEdit + 6), ["IN:edit", "IN:#", "IN:Ka1", "IN:c", "IN:Kh8", "IN:."]);
  });

  it("formats disambiguated SAN moves on input (file, rank, en passant, castling, promotion)", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileXboard(
      "xb_san_in",
      `
#include <stdio.h>
#include <string.h>
#include "uci_xboard.h"

int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockSanIn", "Test", UCI_XBOARD_SETBOARD | UCI_XBOARD_SAN, NULL });
    char line[256];
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\\r\\n")] = 0;
        if (strcmp(line, "quit") == 0) break;
        if (strcmp(line, "go") == 0) { printf("move Kf1\\n"); continue; }
        fprintf(stderr, "IN:%s\\n", line);
    }
    return 0;
}
`,
    );

    let err = "";
    const mod = new WebAssembly.Module(wasm);
    const input = [
      // White rooks on a1 & a8 (rank disambig R1a4), white king e1 + h1 rook, black king h8
      "uci",
      "position fen R6k/4P3/8/3Pp3/8/8/8/R3K2R w KQ e6 0 1 moves a1a4 h8g7 e1g1 g7f7 e7e8q",
      "isready",
      "quit",
      "",
    ].join("\n");
    const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
      if (fd === 2) err += new TextDecoder().decode(bytes);
    });
    assert.equal(code, 0);
    const inLines = err.trim().split("\n");
    const setIdx = inLines.findIndex((l) => l.startsWith("IN:setboard "));
    assert.ok(setIdx >= 0);
    assert.deepEqual(inLines.slice(setIdx + 1, setIdx + 6), ["IN:R1a4", "IN:Kg7", "IN:O-O", "IN:Kf7", "IN:e8=Q"]);
  });

  it("ends a clocked search at a budget under UCI_XBOARD_BUDGET, giving the engine no clock", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileXboard(
      "xb_budget",
      `
#include <stdio.h>
#include <string.h>
#include <time.h>
#include "uci_xboard.h"

static long long ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000LL + ts.tv_nsec / 1000000;
}

int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockBudget", "Test", UCI_XBOARD_SETBOARD | UCI_XBOARD_BUDGET, NULL });
    char line[256];
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\\r\\n")] = 0;
        fprintf(stderr, "IN:%s\\n", line);
        if (strcmp(line, "quit") == 0) break;
        if (strcmp(line, "go") == 0) {
            long long t0 = ms();
            while (!uci_xboard_poll()) {
            }
            fprintf(stderr, "ELAPSED:%lld\\n", ms() - t0);
            if (fgets(line, sizeof line, stdin)) fprintf(stderr, "IN:%s", line);
            printf("move e2e4\\n");
        }
    }
    return 0;
}
`,
    );

    let err = "";
    let out = "";
    const mod = new WebAssembly.Module(wasm);
    // no quit after go: a quit would stop the search; the end of input does not stop a bounded one
    const input = ["uci", "position startpos", "go wtime 3000 btime 3000", ""].join("\n");
    const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
      if (fd === 1) out += new TextDecoder().decode(bytes);
      if (fd === 2) err += new TextDecoder().decode(bytes);
    });
    assert.equal(code, 0);
    assert.ok(out.split("\n").includes("bestmove e2e4"));
    const inLines = err.trim().split("\n");
    const go = inLines.indexOf("IN:go");
    assert.deepEqual(inLines.slice(go - 4, go), ["IN:level 0 1440 0", "IN:time 8640000", "IN:otim 8640000", "IN:sd 99"]);
    assert.equal(inLines[go + 2], "IN:?");
    // a thirtieth of 3000 ms
    const elapsed = Number(inLines[go + 1].replace("ELAPSED:", ""));
    assert.ok(elapsed >= 95 && elapsed < 1000, `budget ${elapsed} ms`);
  });

  it("names the queen of a promotion the engine writes without a piece, and drops the piece under UCI_XBOARD_BARE_PROMOTION", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const source = (flags: string) => `
#include <stdio.h>
#include <string.h>
#include "uci_xboard.h"

int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockPromotion", "Test", UCI_XBOARD_SETBOARD | ${flags}, NULL });
    char line[256];
    int search = 0;
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\\r\\n")] = 0;
        fprintf(stderr, "IN:%s\\n", line);
        if (strcmp(line, "quit") == 0) break;
        if (strcmp(line, "go") == 0) {
            if (++search == 1) {
                printf("1 900 0 10 a8 Kg7\\n");
                printf("move a7a8\\n");
            } else {
                printf("move b7b8\\n");
            }
        }
    }
    return 0;
}
`;
    const input = [
      "uci",
      "position fen 7k/P7/8/8/8/8/8/K7 w - - 0 1",
      "go depth 1",
      "position fen 7k/P7/8/8/8/8/1P6/K7 w - - 0 1 moves a7a8n h8g8 b2b4 g8f8 b4b5 f8e8 b5b6 e8d8 b6b7 d8e7",
      "go depth 1",
      "quit",
      "",
    ].join("\n");
    for (const [flags, given] of [["0", "IN:a7a8n"], ["UCI_XBOARD_BARE_PROMOTION", "IN:a7a8"]] as const) {
      let err = "";
      let out = "";
      const mod = new WebAssembly.Module(compileXboard("xb_promotion", source(flags)));
      const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
        if (fd === 1) out += new TextDecoder().decode(bytes);
        if (fd === 2) err += new TextDecoder().decode(bytes);
      });
      assert.equal(code, 0);
      const lines = out.trim().split("\n");
      assert.ok(lines.some((l) => l.startsWith("info depth 1 ") && l.endsWith(" pv a7a8q h8g7")), out);
      // the second position leaves White a pawn on b7, which the engine moves to b8 with no piece
      assert.deepEqual(lines.filter((l) => l.startsWith("bestmove")), ["bestmove a7a8q", "bestmove b7b8q"]);
      assert.ok(err.split("\n").includes(given), err);
    }
  });

  it("states the time left as level's base, and sends no sd before a search asks for a depth", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileXboard(
      "xb_level",
      `
#include <stdio.h>
#include <string.h>
#include "uci_xboard.h"

int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockLevel", "Test", UCI_XBOARD_SETBOARD, NULL });
    char line[256];
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\\r\\n")] = 0;
        fprintf(stderr, "IN:%s\\n", line);
        if (strcmp(line, "quit") == 0) break;
        if (strcmp(line, "go") == 0) printf("move e2e4\\n");
    }
    return 0;
}
`,
    );
    let err = "";
    const mod = new WebAssembly.Module(wasm);
    const input = [
      "uci",
      "position startpos",
      "go wtime 10000 btime 9000 winc 100 binc 100",
      "go wtime 120000 btime 120000 winc 1000 binc 1000",
      "position startpos moves e2e4",
      "go wtime 9000 btime 754 winc 100 binc 100",
      "go wtime 9000 btime 90500 movestogo 12",
      "quit",
      "",
    ].join("\n");
    const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
      if (fd === 2) err += new TextDecoder().decode(bytes);
    });
    assert.equal(code, 0);
    const inLines = err.trim().split("\n");
    assert.deepEqual(
      inLines.filter((l) => /^IN:(level|time|otim) /.test(l)),
      [
        "IN:level 0 0:10 0", "IN:time 1000", "IN:otim 900",
        "IN:level 0 2 1", "IN:time 12000", "IN:otim 12000",
        "IN:level 0 0:01 0", "IN:time 75", "IN:otim 900",
        "IN:level 12 1:30 0", "IN:time 9050", "IN:otim 900",
      ],
    );
    assert.deepEqual(inLines.filter((l) => l.startsWith("IN:sd ") || l.startsWith("IN:depth ")), []);
  });

  it("hears a refusal of sd after prompts on its line, and gives depth N before the go", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileXboard(
      "xb_prompt",
      `
#include <stdio.h>
#include <string.h>
#include "uci_xboard.h"

/* reads words, as GNU Chess's protocol 1 loop does, and prompts for a command's numbers with no newline */
int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockPrompt", "Test", UCI_XBOARD_SETBOARD, NULL });
    char s[80];
    int depth = 0, n;
    while (scanf("%79s", s) == 1) {
        if (strcmp(s, "quit") == 0) break;
        if (strcmp(s, "level") == 0) { printf("Enter #moves #minutes: "); scanf("%d %d", &n, &n); }
        else if (strcmp(s, "sd") == 0) printf("Illegal move: %s\\n", s);
        else if (strcmp(s, "depth") == 0) { printf("depth= "); scanf("%d", &depth); printf("\\n"); }
        else if (strcmp(s, "go") == 0) printf("1. ... %s\\n", depth == 3 ? "e2e4" : "h2h3");
    }
    return 0;
}
`,
    );
    let out = "";
    const mod = new WebAssembly.Module(wasm);
    const input = ["uci", "position startpos", "go depth 3", "quit", ""].join("\n");
    const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
      if (fd === 1) out += new TextDecoder().decode(bytes);
    });
    assert.equal(code, 0);
    assert.ok(out.split("\n").includes("bestmove e2e4"), out);
  });

  it("gives a depth as depth N, and never sd, under UCI_XBOARD_DEPTH", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileXboard(
      "xb_depth",
      `
#include <stdio.h>
#include <string.h>
#include "uci_xboard.h"

int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockDepth", "Test", UCI_XBOARD_SETBOARD | UCI_XBOARD_DEPTH, NULL });
    char line[256];
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\\r\\n")] = 0;
        fprintf(stderr, "IN:%s\\n", line);
        if (strcmp(line, "quit") == 0) break;
        if (strcmp(line, "go") == 0) printf("move e2e4\\n");
    }
    return 0;
}
`,
    );
    let err = "";
    const mod = new WebAssembly.Module(wasm);
    const input = ["uci", "position startpos", "go depth 3", "position startpos", "go movetime 50", "quit", ""].join("\n");
    const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
      if (fd === 2) err += new TextDecoder().decode(bytes);
    });
    assert.equal(code, 0);
    const inLines = err.trim().split("\n");
    assert.deepEqual(inLines.filter((l) => /^IN:(sd|depth) /.test(l)), ["IN:depth 3", "IN:depth 99"]);
  });

  it("hears vprintf, rejects the debug feature, and hears stderr under UCI_XBOARD_STDERR", (t) => {
    if (!HAS_CLANG) {
      t.skip("requires wasi-sdk");
      return;
    }
    const wasm = compileXboard(
      "xb_streams",
      `
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#define UCI_XBOARD_STDERR
#include "uci_xboard.h"

static void say(const char *format, ...) {
    va_list ap;
    va_start(ap, format);
    vprintf(format, ap);
    va_end(ap);
}

int main(void) {
    uci_xboard_start(&(uci_xboard_engine){ "MockStreams", "Test", UCI_XBOARD_SETBOARD, NULL });
    char line[256];
    int debug = 0;
    printf("feature setboard=1 debug=1 done=1\\n");
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\\r\\n")] = 0;
        if (strcmp(line, "quit") == 0) break;
        if (strcmp(line, "accepted debug") == 0) debug = 1;
        if (strncmp(line, "sd ", 3) == 0) fprintf(stderr, "Error (unknown command): sd\\n");
        if (strcmp(line, "depth 1") == 0) say("move e2e4\\n");
        if (strcmp(line, "go") == 0) say(debug ? "move a2a3\\n" : "move h2h3\\n");
    }
    return 0;
}
`,
    );

    let out = "";
    const mod = new WebAssembly.Module(wasm);
    const input = ["uci", "isready", "position startpos", "go depth 1", "isready", "position startpos", "go depth 1", "quit", ""].join("\n");
    const code = runModule(mod, new Script(new TextEncoder().encode(input)), ["mock"], (fd, bytes) => {
      if (fd === 1) out += new TextDecoder().decode(bytes);
    });
    assert.equal(code, 0);
    const lines = out.trim().split("\n");
    // the first go's sd is refused on stderr, so depth 1 reaches the engine before that go, and before the next
    assert.deepEqual(lines.filter((l) => l.startsWith("bestmove")), ["bestmove e2e4", "bestmove e2e4"]);
  });
});
