// UCI over WASI: the poll helper for a Zig engine.
//
// A WASI build has one thread, so an engine whose UCI loop and search ran on two
// threads runs its search on the UCI thread, and the search's own periodic time
// check calls `poll`. The helper owns stdin: the engine's UCI loop reads its
// lines through `getline`, and nothing else reads fd 0, because a buffered reader
// would hide a waiting line from the poll.
//
//   const uci_wasi = @import("uci_wasi.zig");
//
//   // the UCI loop
//   while (uci_wasi.getline()) |line| runCommand(line);
//
//   // the search's periodic check
//   const heard = uci_wasi.poll(infinite or pondering);
//   if (heard & uci_wasi.STOP != 0) stop = true;
//   if (heard & uci_wasi.PONDERHIT != 0) pondering = false;
//
//   // where a finished `go infinite` or ponder search waited for its stop
//   while (!stop) if (uci_wasi.wait() & uci_wasi.STOP != 0) { stop = true; }
//
// It is one file with no dependency beyond `std`: copy it into the engine and
// import it on wasm32-wasi. It is the Zig form of uci_wasi.c.
//
// SPDX-License-Identifier: MIT
//
// Copyright (c) 2026 the uci-over-wasi contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

const std = @import("std");

/// End the search: a stop, a quit, or the end of input in an unbounded search.
pub const STOP: u32 = 1;
/// A quit arrived; it also waits in the queue, so the UCI loop reads it next.
pub const QUIT: u32 = 2;
/// A ponderhit arrived.
pub const PONDERHIT: u32 = 4;

const Iovec = extern struct {
    base: [*]u8,
    len: usize,
};

const Ciovec = extern struct {
    base: [*]const u8,
    len: usize,
};

extern "wasi_snapshot_preview1" fn fd_read(fd: u32, iovs: [*]const Iovec, iovs_len: usize, nread: *usize) u16;
extern "wasi_snapshot_preview1" fn fd_write(fd: u32, iovs: [*]const Ciovec, iovs_len: usize, nwritten: *usize) u16;
extern "wasi_snapshot_preview1" fn poll_oneoff(subs: [*]const u8, events: [*]u8, nsubs: usize, nevents: *usize) u16;

const EVENT_CLOCK: u64 = 0;
const EVENT_FD_READ: u64 = 1;
const CLOCK_MONOTONIC: u64 = 1;

const Bytes = struct {
    buf: []u8 = &.{},
    len: usize = 0,

    fn slice(self: *const Bytes) []const u8 {
        return self.buf[0..self.len];
    }

    fn reserve(self: *Bytes, more: usize) void {
        const need = std.math.add(usize, self.len, more) catch @panic("uci_wasi: input buffer overflow");
        if (need <= self.buf.len) return;
        var cap: usize = if (self.buf.len != 0) self.buf.len else 4096;
        while (cap < need) {
            cap = if (cap > std.math.maxInt(usize) / 2) need else cap * 2;
        }
        self.buf = std.heap.wasm_allocator.realloc(self.buf, cap) catch @panic("uci_wasi: out of memory for input");
    }

    fn append(self: *Bytes, data: []const u8) void {
        if (data.len == 0) return;
        self.reserve(data.len);
        @memcpy(self.buf[self.len .. self.len + data.len], data);
        self.len += data.len;
    }
};

var raw: Bytes = .{};
var queue: Bytes = .{};
var given: Bytes = .{};
var seen: Bytes = .{};
var replay: Bytes = .{};
var at_end: bool = false;
var queued_go: usize = 0;
var queue_dirty: bool = false;

fn writeReadyok() void {
    const msg = "readyok\n";
    var off: usize = 0;
    while (off < msg.len) {
        const iov = [1]Ciovec{.{ .base = msg.ptr + off, .len = msg.len - off }};
        var written: usize = 0;
        if (fd_write(1, &iov, 1, &written) != 0 or written == 0) return;
        off += written;
    }
}

/// Whether stdin has bytes, or its end, to read; waits for that when `wait_for_input` is true.
fn inputReady(wait_for_input: bool) bool {
    var subs: [2][6]u64 = .{
        .{ 1, EVENT_FD_READ, 0, 0, 0, 0 },
        .{ 2, EVENT_CLOCK, CLOCK_MONOTONIC, 0, 0, 0 },
    };
    var events: [2][4]u64 = undefined;
    var n: usize = 0;
    const nsubs: usize = if (wait_for_input) 1 else 2;
    if (poll_oneoff(@ptrCast(&subs), @ptrCast(&events), nsubs, &n) != 0) return false;
    for (0..n) |i| {
        if (events[i][0] == 1) return true;
    }
    return false;
}

fn endLastLine() void {
    if (at_end and raw.len > 0 and raw.buf[raw.len - 1] != '\n') {
        raw.append("\n");
    }
}

/// Reads once into `raw`; a read of nothing is the end of input.
fn fill() void {
    raw.reserve(4096);
    const iov = [1]Iovec{.{ .base = raw.buf.ptr + raw.len, .len = raw.buf.len - raw.len }};
    var n: usize = 0;
    if (fd_read(0, &iov, 1, &n) != 0 or n == 0) {
        at_end = true;
    } else {
        raw.len += n;
    }
    endLastLine();
}

/// Moves the first line of `from` into `line`, without its line end.
fn takeLine(from: *Bytes, line: *Bytes) bool {
    const nl = std.mem.indexOfScalar(u8, from.slice(), '\n') orelse return false;
    var n = nl;
    while (n > 0 and from.buf[n - 1] == '\r') n -= 1;
    line.len = 0;
    line.append(from.buf[0..n]);
    const rest = from.len - (nl + 1);
    if (rest > 0) {
        std.mem.copyForwards(u8, from.buf[0..rest], from.buf[nl + 1 .. from.len]);
    }
    from.len = rest;
    return true;
}

fn firstWord(line: []const u8) ?[]const u8 {
    var i: usize = 0;
    while (i < line.len and (line[i] == ' ' or line[i] == '\t')) i += 1;
    if (i == line.len) return null;
    var j = i;
    while (j < line.len and line[j] != ' ' and line[j] != '\t') j += 1;
    return line[i..j];
}

fn isCommand(line: []const u8, word: []const u8) bool {
    const first = firstWord(line) orelse return false;
    return std.mem.eql(u8, first, word);
}

fn isSpace(c: u8) bool {
    return c == ' ' or c == '\t' or c == '\r' or c == '\n';
}

/// Whether `line` is an unbounded `go` command: `go infinite`, `go ponder`, or a `go`
/// with none of `wtime`, `btime`, `movetime`, `depth`, `nodes`, `mate`, or `perft`.
pub fn goIsUnbounded(line: []const u8) bool {
    var i: usize = 0;
    while (i < line.len and isSpace(line[i])) i += 1;
    var j = i;
    while (j < line.len and !isSpace(line[j])) j += 1;
    if (!std.mem.eql(u8, line[i..j], "go")) return false;
    i = j;
    var bounded = false;
    while (true) {
        while (i < line.len and isSpace(line[i])) i += 1;
        if (i == line.len) return !bounded;
        j = i;
        while (j < line.len and !isSpace(line[j])) j += 1;
        const w = line[i..j];
        i = j;
        if (std.mem.eql(u8, w, "infinite") or std.mem.eql(u8, w, "ponder")) return true;
        if (std.mem.eql(u8, w, "wtime") or std.mem.eql(u8, w, "btime") or
            std.mem.eql(u8, w, "movetime") or std.mem.eql(u8, w, "depth") or
            std.mem.eql(u8, w, "nodes") or std.mem.eql(u8, w, "mate") or
            std.mem.eql(u8, w, "perft"))
        {
            bounded = true;
        }
    }
}

/// The next line of input, without its line end: a line queued during a search
/// first, else it waits for one. `null` at the end of input. The returned slice
/// stays valid until the next `getline` call.
pub fn getline() ?[]const u8 {
    while (true) {
        if (takeLine(&queue, &given)) {
            if (isCommand(given.slice(), "go") and queued_go > 0) queued_go -= 1;
            queue_dirty = queue.len > 0;
            return given.slice();
        }
        if (takeLine(&raw, &given)) return given.slice();
        if (at_end) return null;
        fill();
    }
}

fn handleLines(unbounded: bool) u32 {
    var heard: u32 = 0;
    if (queue_dirty) {
        const tmp = replay;
        replay = queue;
        queue = tmp;
        queue.len = 0;
        queued_go = 0;
        queue_dirty = false;
    }
    const sources = [2]*Bytes{ &replay, &raw };
    for (sources) |src| {
        while (takeLine(src, &seen)) {
            const line = seen.slice();
            if (isCommand(line, "isready") and queue.len == 0) {
                writeReadyok();
            } else if (isCommand(line, "stop") and queued_go == 0) {
                heard |= STOP;
            } else if (isCommand(line, "ponderhit") and queued_go == 0) {
                heard |= PONDERHIT;
            } else {
                if (isCommand(line, "quit")) heard |= STOP | QUIT;
                if (isCommand(line, "go")) queued_go += 1;
                queue.append(line);
                queue.append("\n");
            }
        }
    }
    if (at_end and unbounded) heard |= STOP;
    return heard;
}

/// Handles the input that waits now, without waiting for more. It answers an
/// `isready` that has no line queued ahead of it, reports stop, quit and
/// ponderhit in its result, and queues every other line, in order, for `getline`.
pub fn poll(unbounded: bool) u32 {
    while (!at_end and inputReady(false)) {
        fill();
    }
    return handleLines(unbounded);
}

/// Waits for input or its end, then handles it as `poll(true)` does. It takes the
/// place of a loop that spins until another thread sets a stop flag.
pub fn wait() u32 {
    const heard = poll(true);
    if (heard != 0 or at_end) return heard;
    if (inputReady(true)) return poll(true);
    at_end = true;
    endLastLine();
    return handleLines(true);
}
