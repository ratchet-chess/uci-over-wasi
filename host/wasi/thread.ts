// SPDX-License-Identifier: MIT
// Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in LICENSE.
/**
 * One thread of a WASI build under Bun and Node: the engine's (wasi.ts runModule),
 * or one that a wasi-threads build spawned (wasi.ts runThread). It writes its
 * output straight to the process's stdout and stderr. It posts main.ts each spawn
 * to start, and the module's end, which ends the process.
 */
import { writeSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { NO_SPAWN, Ring, nextThreadId, runModule, runThread } from "./wasi.ts";

/** what main.ts gives a thread */
export type ThreadData = {
  module: WebAssembly.Module;
  ring: SharedArrayBuffer;
  args: string[];
  /** false for a host that starts no thread: thread-spawn fails (wasi.ts NO_SPAWN) */
  spawns: boolean;
  /** a wasi-threads module's shared memory, the same for every thread; undefined for a module without one */
  memory?: WebAssembly.Memory;
  /** slot 0: the last thread id given (wasi.ts nextThreadId) */
  ids: SharedArrayBuffer;
  /** the monotonic clock's zero, the same for every thread */
  origin: number;
  /** a spawned thread's id and start argument */
  tid?: number;
  arg?: number;
};
/** what a thread posts main.ts: a thread to start, or the module's end with its exit code */
export type Note = { spawn: number; arg: number } | { exit: number };

const pause = new Int32Array(new SharedArrayBuffer(4));

/** writes every byte to `fd`, retrying when a non-blocking pipe returns EAGAIN, EWOULDBLOCK or EINTR */
export function writeAll(
  fd: number,
  bytes: Uint8Array,
  writer: (fd: number, buf: Uint8Array, offset: number, length: number) => number = writeSync,
  wait: () => void = () => {
    Atomics.wait(pause, 0, 0, 1);
  },
): void {
  for (let at = 0; at < bytes.length; ) {
    try {
      at += writer(fd, bytes, at, bytes.length - at);
    } catch (e: unknown) {
      const code = (e as { code?: string } | null)?.code;
      if (code === "EAGAIN" || code === "EWOULDBLOCK" || code === "EINTR") {
        wait();
        continue;
      }
      throw e;
    }
  }
}

const write = (fd: number, bytes: Uint8Array) => writeAll(fd, bytes);

/** runs this thread's part of the module; returns its exit code, if it ends the module */
function run(data: ThreadData, note: (n: Note) => void, module: WebAssembly.Module): number | undefined {
  if (!data.memory) return runModule(module, new Ring(data.ring), data.args, write);
  const ids = new Int32Array(data.ids);
  // main.ts starts the thread; the id is the module's at once, as wasi-threads asks
  const spawn = (arg: number): number => {
    const tid = nextThreadId(ids);
    if (!tid) return NO_SPAWN(arg);
    note({ spawn: tid, arg });
    return tid;
  };
  const thread = data.tid === undefined ? undefined : { tid: data.tid, arg: data.arg! };
  return runThread(module, new Ring(data.ring), data.args, write, { memory: data.memory, spawn: data.spawns ? spawn : NO_SPAWN }, data.origin, thread);
}

if (parentPort && workerData) {
  const data = workerData as ThreadData;
  const note = (n: Note) => parentPort!.postMessage(n);
  let code: number | undefined = 1;
  try {
    code = run(data, note, data.module);
  } catch (e) {
    process.stderr.write(`${data.tid === undefined ? "engine" : `thread ${data.tid}`} error: ${(e as Error).stack ?? e}\n`);
  }
  // a spawned thread that returns ends itself alone; any other end ends the module, and every thread
  if (code !== undefined) note({ exit: code });
}
