// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CheckSession, benchPrintsNodes, runChecks, type CheckDriver } from "../host/wasi/check.ts";

const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

type FakeOpts = {
  hashOption?: string;
  movetimeMs?: number;
  losePositionAfterNewgame?: boolean;
  hashValues?: number[];
};

class FakeEngine extends CheckSession {
  private readonly opts: FakeOpts;
  private black = false;
  private sawNewgame = false;
  private searching: "infinite" | "bounded" | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ended = false;

  constructor(opts: FakeOpts) {
    super();
    this.opts = opts;
  }

  send(...lines: string[]): number {
    const at = performance.now();
    for (const raw of lines) this.handle(raw.replace(/\r$/, ""));
    return at;
  }

  private handle(line: string): void {
    if (this.code !== undefined) return;
    if (line === "uci") {
      if (this.opts.hashOption) this.recordLine(this.opts.hashOption);
      this.recordLine("uciok");
    } else if (line === "isready") {
      this.recordLine("readyok");
    } else if (line.startsWith("setoption name Hash value ")) {
      this.opts.hashValues?.push(Number(line.slice(26).trim()));
    } else if (line === "ucinewgame") {
      this.sawNewgame = true;
      this.black = false;
    } else if (line.startsWith("position")) {
      if (!(this.opts.losePositionAfterNewgame && this.sawNewgame)) {
        this.black = line.includes("e2e4") && !line.includes("e7e5");
      }
    } else if (line === "stop") {
      if (this.searching) this.finishSearch();
    } else if (line === "quit") {
      if (this.timer) clearTimeout(this.timer);
      this.recordExit(0);
    } else if (line.startsWith("go")) {
      if (line.includes("infinite")) {
        this.searching = "infinite";
      } else if (line.includes("movetime")) {
        this.searching = "bounded";
        this.timer = setTimeout(() => this.finishSearch(), this.opts.movetimeMs ?? 500);
      } else {
        this.searching = "bounded";
        this.timer = setTimeout(() => this.finishSearch(), 5);
      }
    }
  }

  private finishSearch(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.searching = null;
    this.recordLine(this.black ? "bestmove e7e5" : "bestmove e2e4");
    if (this.ended) this.recordExit(0);
  }

  end(): void {
    this.ended = true;
    if (this.searching === "infinite") this.finishSearch();
    else if (!this.searching) this.recordExit(0);
  }

  kill(): void {
    if (this.timer) clearTimeout(this.timer);
    this.recordExit(null);
  }
}

describe("benchPrintsNodes", () => {
  it("finds the count on a line that names nodes, in the forms engines print", () => {
    assert.ok(benchPrintsNodes("Total time (ms) : 1200\nNodes searched  : 3939470\nNodes/second    : 175379\n", "3939470"));
    assert.ok(benchPrintsNodes("6202576 nodes 2151829 nps", "6202576"));
    assert.ok(benchPrintsNodes("OVERALL:                                 4380745 nodes  3162993 nps", "4380745"));
    assert.ok(benchPrintsNodes("info string bench NODES=42", "42"));
  });

  it("ignores the count on a line that does not name nodes", () => {
    assert.ok(!benchPrintsNodes("Position 1/50 depth 0\n3939470 nodes 100 nps\n", "0"));
    assert.ok(!benchPrintsNodes("time 3939470 ms\nNodes searched : 1\n", "3939470"));
  });

  it("ignores a number on a line that names nodes but is not the count", () => {
    assert.ok(!benchPrintsNodes("info depth 13 seldepth 20 nodes 5156163 nps 900 time 1 pv e2e4", "1"));
    assert.ok(!benchPrintsNodes("info depth 1 nodes 20 time 3", "1"));
    assert.ok(!benchPrintsNodes("info depth 13 nodes 5156163 nps 900 time 1", "900"));
    assert.ok(benchPrintsNodes("info depth 13 nodes 5156163 nps 900 time 1", "5156163"));
  });

  it("needs the whole number, with no digit beside it", () => {
    assert.ok(!benchPrintsNodes("Nodes searched  : 13939470", "3939470"));
    assert.ok(!benchPrintsNodes("Nodes searched  : 39394701", "3939470"));
  });
});

describe("runChecks hardening", () => {
  it("hash-resize skips without a Hash option and clamps sizes to min/max", async () => {
    const noHash: CheckDriver = () => new FakeEngine({});
    const skipped = await runChecks(EMPTY_WASM, noHash, { only: "hash-resize" });
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0]!.status, "skip");

    const seen1: number[] = [];
    const bigHash: CheckDriver = () =>
      new FakeEngine({ hashOption: "option name Hash type spin default 16 min 1 max 1024", hashValues: seen1 });
    const passed1 = await runChecks(EMPTY_WASM, bigHash, { only: "hash-resize" });
    assert.equal(passed1[0]!.status, "pass");
    assert.deepEqual(seen1, [64, 128, 16]);

    const seen2: number[] = [];
    const smallHash: CheckDriver = () =>
      new FakeEngine({ hashOption: "option name Hash type spin default 8 min 4 max 32", hashValues: seen2 });
    const passed2 = await runChecks(EMPTY_WASM, smallHash, { only: "hash-resize" });
    assert.equal(passed2[0]!.status, "pass");
    assert.deepEqual(seen2, [32, 32, 16]);
  });

  it("reuse verifies stop, ucinewgame, isready, and a follow-up position", async () => {
    const ok: CheckDriver = () => new FakeEngine({});
    const resOk = await runChecks(EMPTY_WASM, ok, { only: "reuse" });
    assert.equal(resOk[0]!.status, "pass");

    const broken: CheckDriver = () => new FakeEngine({ losePositionAfterNewgame: true });
    const resFail = await runChecks(EMPTY_WASM, broken, { only: "reuse" });
    assert.equal(resFail[0]!.status, "fail");
    assert.match(resFail[0]!.detail, /ucinewgame/);
  });

  it("eof-bounded rejects a search that returns far sooner than movetime 1500", async () => {
    const fastBook: CheckDriver = () => new FakeEngine({ movetimeMs: 25 });
    const resFail = await runChecks(EMPTY_WASM, fastBook, { only: "eof-bounded" });
    assert.equal(resFail[0]!.status, "fail");
    assert.match(resFail[0]!.detail, /400 ms/);

    const realSearch: CheckDriver = () => new FakeEngine({ movetimeMs: 450 });
    const resPass = await runChecks(EMPTY_WASM, realSearch, { only: "eof-bounded" });
    assert.equal(resPass[0]!.status, "pass");
  });
});
