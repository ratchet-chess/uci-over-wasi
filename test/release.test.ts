// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  folderOfTag,
  isMetaTag,
  latestMetaTag,
  latestTag,
  metaRevisionOf,
  nextMetaTag,
  nextTag,
  sumOf,
} from "../tools/release.ts";

const folders = new Set(["stockfish-19", "stash-15.3", "pawnocchio-2.0"]);

describe("folderOfTag", () => {
  it("maps a first release and a revision to their folder", () => {
    assert.equal(folderOfTag("stockfish-19", folders), "stockfish-19");
    assert.equal(folderOfTag("stash-15.3-r2", folders), "stash-15.3");
    assert.equal(folderOfTag("pawnocchio-2.0-r12", folders), "pawnocchio-2.0");
  });
  it("refuses a tag that names no folder, and revision numbers below 2 or with a leading zero", () => {
    assert.equal(folderOfTag("stockfish-18", folders), undefined);
    assert.equal(folderOfTag("stockfish-19-r1", folders), undefined);
    assert.equal(folderOfTag("stockfish-19-r02", folders), undefined);
    assert.equal(folderOfTag("v1.0", folders), undefined);
  });
});

describe("latestTag and nextTag", () => {
  const tags = ["stash-15.3", "stash-15.3-r2", "stash-15.3-r10", "stash-15.3-r3", "stockfish-19", "stash-15.30"];
  it("take the highest revision, numerically", () => {
    assert.equal(latestTag("stash-15.3", tags), "stash-15.3-r10");
    assert.equal(nextTag("stash-15.3", tags), "stash-15.3-r11");
  });
  it("give the id itself for a first release, and r2 after it", () => {
    assert.equal(latestTag("stockfish-19", tags), "stockfish-19");
    assert.equal(nextTag("stockfish-19", tags), "stockfish-19-r2");
    assert.equal(latestTag("pawnocchio-2.0", tags), undefined);
    assert.equal(nextTag("pawnocchio-2.0", tags), "pawnocchio-2.0");
  });
});

describe("meta bundle tags", () => {
  it("recognizes meta-r<N> tags from 1 and rejects invalid forms", () => {
    assert.equal(isMetaTag("meta-r1"), true);
    assert.equal(isMetaTag("meta-r12"), true);
    assert.equal(metaRevisionOf("meta-r12"), 12);
    assert.equal(isMetaTag("meta-r0"), false);
    assert.equal(isMetaTag("meta-r01"), false);
    assert.equal(isMetaTag("meta"), false);
    assert.equal(isMetaTag("stockfish-10-r2"), false);
  });

  it("finds latest and next meta bundle tags numerically", () => {
    assert.equal(latestMetaTag(["stockfish-10", "meta-r2", "meta-r10", "meta-r3"]), "meta-r10");
    assert.equal(nextMetaTag(["stockfish-10", "meta-r2", "meta-r10"]), "meta-r11");
    assert.equal(latestMetaTag(["stockfish-10"]), undefined);
    assert.equal(nextMetaTag(["stockfish-10"]), "meta-r1");
  });
});

describe("sumOf", () => {
  it("reads a file's digest from sha256sum output", () => {
    const sums = `${"a".repeat(64)}  stash-15.3.wasm\n${"b".repeat(64)}  stash-15.3-LICENSE.txt\n`;
    assert.equal(sumOf(sums, "stash-15.3.wasm"), "a".repeat(64));
    assert.equal(sumOf(sums, "stash-15.3.meta.json"), undefined);
  });
});
