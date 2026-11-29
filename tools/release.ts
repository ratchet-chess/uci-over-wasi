// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
/**
 * The release tags of the adapted folders. A folder's first release is tagged with its id; a later build of it
 * that makes another module is a revision, tagged `<id>-r<N>` from 2. A folder id never ends in `-r<N>`.
 *
 *   bun tools/release.ts folder <tag>      the folder a release tag builds; fails for a tag that names none
 *   bun tools/release.ts untagged          the folders with no release tag, one per line
 *   bun tools/release.ts compare <folder>  after `tools/adapted.sh check`: the module it built against the
 *                                          folder's latest release, and the tag a release of it would take
 *
 * Tags are read from the checkout (`git tag`), and releases from the GitHub repo in tools/meta.ts.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePin, REPO_URL } from "./meta.ts";

const REVISION = /^(.+)-r([2-9]|[1-9][0-9]+)$/;
const META_TAG = /^meta-r([1-9][0-9]*)$/;

/** the revision number of a metadata bundle tag (`meta-r1`, `meta-r2`, ...), or undefined */
export function metaRevisionOf(tag: string): number | undefined {
  const m = META_TAG.exec(tag);
  return m ? Number(m[1]) : undefined;
}

/** whether `tag` is a valid metadata bundle release tag (`meta-r<N>`, N from 1) */
export function isMetaTag(tag: string): boolean {
  return metaRevisionOf(tag) !== undefined;
}

/** the highest `meta-r<N>` tag among `tags`, or undefined when none exist */
export function latestMetaTag(tags: readonly string[]): string | undefined {
  let best = 0;
  for (const tag of tags) {
    const rev = metaRevisionOf(tag);
    if (rev !== undefined && rev > best) best = rev;
  }
  return best > 0 ? `meta-r${best}` : undefined;
}

/** the tag the next metadata bundle release takes (`meta-r1`, then `meta-r2`, ...) */
export function nextMetaTag(tags: readonly string[]): string {
  const latest = latestMetaTag(tags);
  const rev = latest ? (metaRevisionOf(latest) ?? 0) : 0;
  return `meta-r${rev + 1}`;
}

/** the folder that `tag` releases, or undefined when it names none of `folders` */
export function folderOfTag(tag: string, folders: ReadonlySet<string>): string | undefined {
  if (folders.has(tag)) return tag;
  const m = REVISION.exec(tag);
  return m && folders.has(m[1]!) ? m[1] : undefined;
}

/** the revision number of each of `id`'s release tags among `tags`: 1 for the id itself */
function revisions(id: string, tags: readonly string[]): number[] {
  return tags.flatMap((tag) => {
    if (tag === id) return [1];
    const m = REVISION.exec(tag);
    return m && m[1] === id ? [Number(m[2])] : [];
  });
}

/** `id`'s latest release tag among `tags`, or undefined when it has none */
export function latestTag(id: string, tags: readonly string[]): string | undefined {
  const all = revisions(id, tags);
  if (all.length === 0) return undefined;
  const top = Math.max(...all);
  return top === 1 ? id : `${id}-r${top}`;
}

/** the tag `id`'s next release takes */
export function nextTag(id: string, tags: readonly string[]): string {
  const all = revisions(id, tags);
  return all.length === 0 ? id : `${id}-r${Math.max(...all) + 1}`;
}

/** the sha256 that a release's SHA256SUMS gives `file`, or undefined */
export function sumOf(sums: string, file: string): string | undefined {
  for (const line of sums.split("\n")) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
    if (m && m[2] === file) return m[1];
  }
  return undefined;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function folders(): Set<string> {
  const dir = join(root, "adapted");
  return new Set(readdirSync(dir).filter((name) => existsSync(join(dir, name, "pin"))));
}

function tags(): string[] {
  return execFileSync("git", ["-C", root, "tag", "--list"], { encoding: "utf8" }).split("\n").filter(Boolean);
}

/** a line CI shows as a warning, under GitHub's and Gitea's Actions alike */
function warn(text: string): void {
  console.log(process.env.GITHUB_ACTIONS ? `::warning::${text}` : `warning: ${text}`);
}

async function compare(folder: string): Promise<void> {
  const id = basename(resolve(folder));
  const tag = latestTag(id, tags());
  if (!tag) {
    console.log(`${id}: unreleased; CI tags it ${id} after a green push to main`);
    return;
  }
  const module = join(root, "tmp/adapted", id, "out", parsePin(join(root, "adapted", id, "pin")).module);
  if (!existsSync(module)) throw new Error(`no module at ${module}; run tools/adapted.sh check adapted/${id} first`);
  const built = createHash("sha256").update(readFileSync(module)).digest("hex");
  const url = `${REPO_URL}/releases/download/${tag}/SHA256SUMS`;
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    warn(`${id}: could not read ${url} (${err instanceof Error ? err.message : err}), so this build is not compared with ${tag}`);
    return;
  }
  if (res.status === 404) {
    warn(`${id}: the tag ${tag} has no release; publish it, or release this build as ${nextTag(id, tags())}`);
    return;
  }
  if (!res.ok) {
    warn(`${id}: could not read ${url} (HTTP ${res.status}), so this build is not compared with ${tag}`);
    return;
  }
  const released = sumOf(await res.text(), `${id}.wasm`);
  if (released === built) {
    console.log(`${id}: the module is ${tag}'s`);
  } else {
    warn(`${id}: the module differs from ${tag}'s; a release of this build takes the tag ${nextTag(id, tags())}`);
  }
}

if (import.meta.main) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === "folder" && arg) {
    const id = folderOfTag(arg, folders());
    if (!id) {
      console.error(`${arg} is neither an adapted folder's id nor <id>-r<N> of one`);
      process.exit(1);
    }
    console.log(id);
  } else if (cmd === "untagged" && !arg) {
    const all = tags();
    for (const id of [...folders()].sort()) if (!latestTag(id, all)) console.log(id);
  } else if (cmd === "meta-tag" && arg) {
    if (!isMetaTag(arg)) {
      console.error(`${arg} is not a metadata bundle tag (meta-r<N>)`);
      process.exit(1);
    }
    console.log(arg);
  } else if (cmd === "next-meta" && !arg) {
    console.log(nextMetaTag(tags()));
  } else if (cmd === "compare" && arg) {
    await compare(arg);
  } else {
    console.error(
      "usage: bun tools/release.ts folder <tag> | untagged | meta-tag <tag> | next-meta | compare <adapted/folder>",
    );
    process.exit(2);
  }
}
