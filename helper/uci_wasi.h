/*
 * UCI over WASI: the poll helper for a C or C++ engine.
 *
 * A WASI build has one thread, so an engine whose UCI loop and search ran on two
 * threads runs its search on the UCI thread, and the search's own periodic time
 * check calls uci_poll. The helper owns stdin: the engine's UCI loop reads its
 * lines through uci_getline, and nothing else reads fd 0, because a stdio or
 * iostream buffer would hide a waiting line from the poll.
 *
 *   // the UCI loop
 *   for (const char *line; (line = uci_getline()) != NULL;) run_command(line);
 *
 *   // the search's periodic check
 *   int heard = uci_poll(limits.infinite || pondering);
 *   if (heard & UCI_STOP) stop = 1;
 *   if (heard & UCI_PONDERHIT) pondering = 0;
 *
 *   // where a finished `go infinite` or ponder search waited for its stop
 *   while (!stop) if (uci_wait() & UCI_STOP) stop = 1;
 *
 * Link with -Wl,--wrap=pthread_create, so a thread start the edits missed traps
 * with a message instead of failing unseen.
 *
 * SPDX-License-Identifier: MIT
 *
 * Copyright (c) 2026 the uci-over-wasi contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
#ifndef UCI_WASI_H
#define UCI_WASI_H

#ifdef __cplusplus
extern "C" {
#endif

/* what uci_poll and uci_wait heard, as bits */
enum {
    UCI_STOP = 1,      /* end the search: a stop, a quit, or the end of input in an unbounded search */
    UCI_QUIT = 2,      /* a quit arrived; it also waits in the queue, so the UCI loop reads it next */
    UCI_PONDERHIT = 4, /* a ponderhit arrived */
};

/*
 * The next line of input, without its line end: a line queued during a search
 * first, else it waits for one. NULL at the end of input. A line end is a line
 * feed, with or without a carriage return before it. The text is the
 * helper's and stays as it is until the next uci_getline, so the UCI loop may
 * read it after a search that polled.
 */
const char *uci_getline(void);

/*
 * Like uci_getline, but retains a trailing '\n' (with any preceding '\r'
 * removed) for fgets-style UCI parsers.
 */
const char *uci_getline_lf(void);

/*
 * Nonzero iff `line` is an unbounded `go` command: `go infinite`, `go ponder`,
 * or a `go` with none of `wtime`, `btime`, `movetime`, `depth`, `nodes`,
 * `mate`, or `perft`.
 */
int uci_go_is_unbounded(const char *line);

/*
 * Handles the input that waits now, without waiting for more. It answers an
 * isready that has no line queued ahead of it, reports stop, quit and ponderhit
 * in its result, and queues every other line, in order, for uci_getline.
 *
 * unbounded: nonzero when only a stop ends the search: go infinite, pondering,
 * or a go with no limit the engine acts on (no clock, movetime, depth, nodes or
 * mate).
 * At the end of input such a search gets UCI_STOP on every call. A bounded
 * search gets nothing, so it finishes and its go still gets a bestmove.
 */
int uci_poll(int unbounded);

/*
 * Waits for input or its end, then handles it as uci_poll(1) does. It takes the
 * place of a loop that spins until another thread sets a stop flag.
 */
int uci_wait(void);

#ifdef __cplusplus
}
#endif

#endif
