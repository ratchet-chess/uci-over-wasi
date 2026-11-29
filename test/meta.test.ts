// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { buildAdaptedMeta, buildMetaBundle, parsePin } from "../tools/meta.ts";

function withTempFolder(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "uci-over-wasi-meta-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const VALID_PIN = [
  'url="https://github.com/example/engine"',
  "commit=0123456789abcdef0123456789abcdef01234567",
  "license=MIT",
  "compare=bench",
  "nodes=123456",
  "module=engine.wasm",
].join("\n");

function validMeta(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "Engine",
    version: "1.0",
    date: "2024-06-01",
    year: 2024,
    originalAuthors: ["Author"],
    blurb: "Test engine blurb.",
    features: Array.from({ length: 8 }, (_, i) => ({
      key: `Feature_${i}`,
      label: `Feature ${i}`,
      group: "Search",
      implementation: `Impl ${i}`,
    })),
    ...overrides,
  };
}

describe("parsePin", () => {
  it("parses valid pins and strips only matching quotes", () => {
    withTempFolder((dir) => {
      const p = join(dir, "pin");
      writeFileSync(p, `${VALID_PIN}\ngo="depth 8'\n`);
      const parsed = parsePin(p);
      assert.equal(parsed.url, "https://github.com/example/engine");
      assert.equal(parsed.nodes, "123456");
    });
  });

  it("rejects missing required fields and non-numeric bench nodes", () => {
    withTempFolder((dir) => {
      const p = join(dir, "pin");
      writeFileSync(p, "url=https://github.com/example/engine\ncommit=abc\n");
      assert.throws(() => parsePin(p), /missing license/);

      writeFileSync(p, VALID_PIN.replace("nodes=123456", "nodes=abc"));
      assert.throws(() => parsePin(p), /numeric nodes/);
    });
  });
});

describe("buildAdaptedMeta", () => {
  it("builds valid EngineMeta and rejects invalid sidecars or private path leaks", () => {
    withTempFolder((dir) => {
      writeFileSync(join(dir, "pin"), VALID_PIN);
      writeFileSync(join(dir, "meta.json"), JSON.stringify(validMeta()));
      const { meta } = buildAdaptedMeta(dir, dir);
      assert.equal(meta.kind, "adapted");
      assert.equal(meta.name, "Engine");
      assert.equal(meta.version, "1.0");
      assert.equal(meta.fidelity?.status, "exact");
      assert.match(meta.fidelity?.headline ?? "", /123,456/);

      writeFileSync(join(dir, "meta.json"), JSON.stringify(validMeta({ name: "" })));
      assert.throws(() => buildAdaptedMeta(dir, dir), /missing name/);

      writeFileSync(join(dir, "meta.json"), JSON.stringify(validMeta({ extra: 1 })));
      assert.throws(() => buildAdaptedMeta(dir, dir), /unknown field/);

      writeFileSync(join(dir, "meta.json"), JSON.stringify(validMeta({ year: 2023 })));
      assert.throws(() => buildAdaptedMeta(dir, dir), /does not match date/);

      writeFileSync(join(dir, "meta.json"), JSON.stringify(validMeta({ historical: true, eval: "hce" })));
      const withFlags = buildAdaptedMeta(dir, dir).meta;
      assert.equal(withFlags.historical, true);
      assert.equal(withFlags.eval, "hce");

      writeFileSync(join(dir, "meta.json"), JSON.stringify(validMeta({ historical: "yes" })));
      assert.throws(() => buildAdaptedMeta(dir, dir), /historical must be a boolean/);

      writeFileSync(join(dir, "meta.json"), JSON.stringify(validMeta({ eval: "mcts" })));
      assert.throws(() => buildAdaptedMeta(dir, dir), /eval must be one of/);

      writeFileSync(join(dir, "meta.json"), JSON.stringify(validMeta({ blurb: "from <artifacts>/notes" })));
      assert.throws(() => buildAdaptedMeta(dir, dir), /private path/);
    });
  });

  it("builds a combined MetaBundle linking each engine to its latest release tag", () => {
    withTempFolder((dir) => {
      const a = join(dir, "adapted", "alpha-1.0");
      const b = join(dir, "adapted", "beta-2.0");
      mkdirSync(a, { recursive: true });
      mkdirSync(b, { recursive: true });
      writeFileSync(join(a, "pin"), VALID_PIN);
      writeFileSync(join(a, "meta.json"), JSON.stringify(validMeta({ name: "Alpha", eval: "hce", historical: true })));
      writeFileSync(join(b, "pin"), VALID_PIN);
      writeFileSync(join(b, "meta.json"), JSON.stringify(validMeta({ name: "Beta", eval: "nnue" })));

      const { bundle, count } = buildMetaBundle(dir, ["alpha-1.0", "alpha-1.0-r2", "beta-2.0"]);
      assert.equal(count, 2);
      assert.equal(bundle.format, 1);
      assert.deepEqual(Object.keys(bundle.engines), ["alpha-1.0", "beta-2.0"]);
      assert.equal(bundle.engines["alpha-1.0"]?.historical, true);
      assert.equal(bundle.engines["alpha-1.0"]?.eval, "hce");
      assert.match(bundle.engines["alpha-1.0"]?.sources[1]?.url ?? "", /\/tree\/alpha-1\.0-r2\/adapted\/alpha-1\.0$/);
      assert.equal(bundle.engines["beta-2.0"]?.historical, undefined);
      assert.equal(bundle.engines["beta-2.0"]?.eval, "nnue");
    });
  });
});
