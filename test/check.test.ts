// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { benchPrintsNodes } from "../host/wasi/check.ts";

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
