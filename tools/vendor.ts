// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
/**
 * Copies the host into another repo, and records the commit it came from. The copy is a snapshot: fix the host
 * here, then run this again.
 *
 *   bun tools/vendor.ts <folder> [file...]
 *   bun tools/vendor.ts --tree <root>
 *
 * <folder> is the copy's place in the other repo, such as vendor/uci-over-wasi. The files are names in host/wasi/,
 * by default the host under Bun, Node and a page; a page needs browser.ts, wasi.ts and features.ts. A named file's
 * imports are not followed, so name them too. The copy also gets LICENSE and a README.md that
 * names the commit.
 *
 * --tree copies, for a repo that builds and checks modules, the helper's language files, the checker and the host
 * it runs, each at its own path under <root>: helper/, host/wasi/ and tools/wasi-check.ts. The paths are this
 * repo's, because a module records the helper's path, so a build there makes the same file as a build here.
 * <root>/uci-over-wasi.md names the commit and the files.
 *
 * Either form refuses when a file to copy has changes not committed, because the recorded commit would then not
 * describe the copy.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const DEFAULT = ["wasi.ts", "features.ts", "main.ts", "thread.ts", "browser.ts"];
const AVAILABLE = [...DEFAULT, "check.ts", "check-browser.ts", "check-worker.ts"];
/** what a repo that builds and checks modules takes: the helper a build links, and the checker with its host */
const TREE = [
  "helper/uci_wasi.c",
  "helper/uci_wasi.h",
  "helper/uci_wasi.rs",
  "helper/uci_wasi.go",
  "helper/uci_wasi.zig",
  "helper/uci_xboard.c",
  "helper/uci_xboard.h",
  "host/wasi/wasi.ts",
  "host/wasi/main.ts",
  "host/wasi/thread.ts",
  "host/wasi/check.ts",
  "host/wasi/features.ts",
  "tools/wasi-check.ts",
];
const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const tree = args[0] === "--tree";
const [folder, ...named] = tree ? args.slice(1) : args;
const files = named.length ? named : DEFAULT;
if (!folder || (tree ? named.length > 0 : files.some((f) => !AVAILABLE.includes(f)))) {
  console.error(`usage: bun tools/vendor.ts <folder> [file...]   files: ${AVAILABLE.join(", ")}
       bun tools/vendor.ts --tree <root>`);
  process.exit(2);
}
const git = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8" }).trim();
const paths = tree ? TREE : [...files.map((f) => `host/wasi/${f}`), "LICENSE"];
if (git("status", "--porcelain", "--", ...paths) !== "") {
  console.error(`${paths.join(", ")}: changes not committed in ${root}`);
  process.exit(1);
}
const commit = git("rev-parse", "HEAD");
const date = git("log", "-1", "--format=%cs", "HEAD");
const out = resolve(folder);

if (tree) {
  for (const p of TREE) {
    mkdirSync(dirname(join(out, p)), { recursive: true });
    copyFileSync(join(root, p), join(out, p));
  }
  writeFileSync(
    join(out, "uci-over-wasi.md"),
    `# The copy of uci-over-wasi

These files are a copy from uci-over-wasi, commit ${commit} (${date}), at the paths they have there:

${TREE.map((p) => `- \`${p}\``).join("\n")}

They are under the MIT License, in \`LICENSE\`. uci-over-wasi's \`docs/uci-over-wasi.md\` is the spec they implement,
and its \`helper/README.md\` is the how-to for the helper.

Do not edit these files. Fix them in uci-over-wasi, then run its \`tools/vendor.ts\` again:
\`bun <uci-over-wasi>/tools/vendor.ts --tree <this repo>\`.
`,
  );
  console.log(`${folder}: ${TREE.length} files of uci-over-wasi ${commit.slice(0, 7)}`);
} else {
  mkdirSync(out, { recursive: true });
  for (const f of files) copyFileSync(join(root, "host/wasi", f), join(out, f));
  copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));
  writeFileSync(
    join(out, "README.md"),
    `# The host of UCI over WASI

A copy of ${files.map((f) => `\`host/wasi/${f}\``).join(", ")} from uci-over-wasi, commit ${commit} (${date}).
The files are under the MIT License, in \`LICENSE\` beside them. \`docs/uci-over-wasi.md\` in uci-over-wasi states
what the host does.

Do not edit these files. Fix the host in uci-over-wasi, then run its \`tools/vendor.ts\` again:
\`bun <uci-over-wasi>/tools/vendor.ts <this folder>${named.length ? ` ${named.join(" ")}` : ""}\`.
`,
  );
  console.log(`${folder} is uci-over-wasi ${commit.slice(0, 7)}`);
}
