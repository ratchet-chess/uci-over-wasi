// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
/**
 * Runs a WASI build as a UCI engine under Bun or Node: stdin feeds the engine's
 * input ring, and the engine runs on its own thread (thread.ts), so a `stop`
 * reaches a running search. A build that declares itself deaf (wasi.ts declarationOf)
 * never gets a `stop` or an unbounded `go`. A wasi-threads build's threads are
 * Workers too (thread.ts), and this thread starts each one: a Worker's stderr
 * and errors reach the process through its creator, which must not be a thread
 * inside the module.
 *
 *   bun host/wasi/main.ts <build.wasm> [args...]   (or node)
 *   bun host/wasi/main.ts engine.wasm bench
 *
 * The arguments after the build go to the engine as its command line. A Bun
 * executable (Ratchet's tools/package.ts) embeds one build and calls runEngine.
 *
 * UCI_OVER_WASI_SPAWN=0 in the environment makes this a host that starts no
 * thread, as a page that is not cross-origin isolated is: tools/wasi-check.ts
 * checks there a module that imports thread-spawn without requiring threads.
 * UCI_OVER_WASI_JSPI=1 runs the module on one thread via JavaScript Promise
 * Integration (Queue and runSuspending), without spawning threads.
 */
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { featuresOf } from "./features.ts";
import {
  DEAF_REFUSAL,
  Queue,
  Ring,
  canSuspend,
  declarationOf,
  refusal,
  runSuspending,
  sharedMemory,
  unheard,
  unthreaded,
  type Profile,
} from "./wasi.ts";
import type { Note, ThreadData } from "./thread.ts";

/**
 * Runs the WASI build `wasm` with the command line `args`, its name first, and ends the process with its exit
 * code. `thread` is thread.ts's location: a Bun executable embeds it at its own path inside the executable.
 */
export function runEngine(wasm: Uint8Array, args: string[], thread: URL = new URL("./thread.ts", import.meta.url)): void {
  let profile: Profile;
  let memory: WebAssembly.Memory | undefined;
  const jspi = process.env.UCI_OVER_WASI_JSPI === "1";
  const canSpawn = !jspi && process.env.UCI_OVER_WASI_SPAWN !== "0";
  try {
    if (jspi && !canSuspend()) throw new Error("this runtime does not have JavaScript Promise Integration");
    // a profile or a feature this host does not know, a feature it lacks, or a memory it does not give: the module is not run
    const declaration = declarationOf(wasm);
    const eh = declaration.requires.includes("exception-handling") ? featuresOf(wasm) : undefined;
    const why = refusal(declaration, canSpawn, eh);
    if (why) throw new Error(why);
    profile = declaration.profile;
    memory = sharedMemory(wasm);
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(1);
  }
  const wireStdin = (push: (bytes: Uint8Array) => void, close: () => void) => {
    if (profile === "polls") {
      process.stdin.on("data", (chunk: Buffer) => push(chunk));
      process.stdin.on("end", () => close());
      return;
    }
    // a deaf module: the lines its search could not act on are answered here, line by line
    const decoder = new TextDecoder();
    let partial = "";
    const pass = (line: string) => {
      const answer = unheard(line, DEAF_REFUSAL);
      if (answer === null) push(Buffer.from(line + "\n"));
      else for (const a of answer) process.stdout.write(a + "\n");
    };
    process.stdin.on("data", (chunk: Buffer) => {
      partial += decoder.decode(chunk, { stream: true });
      for (let nl = partial.indexOf("\n"); nl >= 0; nl = partial.indexOf("\n")) {
        pass(partial.slice(0, nl));
        partial = partial.slice(nl + 1);
      }
    });
    process.stdin.on("end", () => {
      partial += decoder.decode();
      if (partial !== "") pass(partial);
      close();
    });
  };
  if (jspi) {
    const queue = new Queue();
    wireStdin((chunk) => queue.push(new Uint8Array(chunk)), () => queue.close());
    void WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>)
      .then((module) =>
        runSuspending(
          module,
          queue,
          args,
          (fd, bytes) => (fd === 1 ? process.stdout : process.stderr).write(bytes),
          unthreaded(wasm),
        ),
      )
      .then(
        (code) => process.exit(code),
        (e: unknown) => {
          process.stderr.write(`engine error: ${(e as Error).stack ?? e}\n`);
          process.exit(1);
        },
      );
    return;
  }
  const ring = new Ring();
  const origin = performance.timeOrigin + performance.now();
  const ids = new SharedArrayBuffer(4);
  /** starts the engine's thread, or one it spawned; an exit or a trap on any of them ends the process */
  const start = (base: ThreadData, data: ThreadData) => {
    const worker = new Worker(thread, { workerData: data });
    worker.on("message", (n: Note) => ("exit" in n ? process.exit(n.exit) : start(base, { ...base, tid: n.spawn, arg: n.arg })));
    worker.on("error", (e: Error) => {
      process.stderr.write(`engine error: ${e.stack ?? e}\n`);
      process.exit(1);
    });
  };
  // compile once on the main thread so spawned wasi-threads workers share the compiled module
  void WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>).then(
    (module) => {
      const base: ThreadData = { module, ring: ring.buffer, args, spawns: canSpawn, memory, ids, origin };
      start(base, base);
    },
    (e: unknown) => {
      process.stderr.write(`engine error: ${(e as Error).stack ?? e}\n`);
      process.exit(1);
    },
  );
  wireStdin((chunk) => ring.push(chunk), () => ring.close());
}

if (import.meta.main) {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) throw new Error("usage: main.ts <build.wasm> [args...]");
  runEngine(readFileSync(file), [file, ...rest]);
}
