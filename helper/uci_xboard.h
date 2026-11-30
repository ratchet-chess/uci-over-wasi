/*
 * UCI over WASI: the XBoard shim, for a C engine that speaks XBoard (the Chess Engine Communication Protocol).
 *
 * The shim runs inside the module. It speaks UCI to the host, through the poll helper (uci_wasi.h), and XBoard
 * to the engine. The engine keeps its own command loop: it reads XBoard lines from stdin and prints XBoard
 * replies to stdout, as it does natively. This header renames stdin, stdout and the stdio calls that use them
 * without naming them, so an engine file that includes it after <stdio.h> reads and writes through the shim.
 *
 *   // in the engine's header, after its includes
 *   #ifdef __wasi__
 *   #include "uci_xboard.h"
 *   #endif
 *
 *   // first in main
 *   uci_xboard_start(&(uci_xboard_engine){ .name = "Engine 1.0", .author = "Its Author" });
 *
 *   // in the search's periodic input check, in place of select() or poll() on stdin
 *   if (uci_xboard_poll()) heard_input();
 *
 * A poll that returns nonzero means an XBoard line waits for the engine, as select() would have said. The engine
 * acts on it as it does natively: it reads the line, or it ends its search and reads it after.
 *
 * The shim sends the engine `xboard` and `protover 2`, and reads its `feature` lines. An engine that sends none
 * is taken as protocol version 1. Then, for each UCI line:
 *
 *   uci           id name, id author, `option name Hash` when the engine declared `memory=1`, and uciok
 *   isready       readyok: the engine has asked for its next line, so it has handled every earlier one
 *   setoption     `Hash` to `memory N` when the engine declared `memory=1`
 *   position      new, force, then setboard FEN (or protocol 1's edit under UCI_XBOARD_EDIT) and the moves;
 *                 usermove before each move with that feature, and SAN on input when the engine declared `san=1`
 *                 or set UCI_XBOARD_SAN. The engine plays its move on its board, so a go after a search sends
 *                 these lines again.
 *   go            level, time and otim for a clock, the level's base being the time left, as minutes or
 *                 minutes:seconds, and its increment whole seconds; sd N for a depth, or depth N once the engine
 *                 refuses sd or under UCI_XBOARD_DEPTH; then go. Without a clock, the clock is a day and the
 *                 depth is 99. The shim ends a movetime itself, and holds the move of a go infinite until stop.
 *                 Under UCI_XBOARD_BUDGET a clock is a day too, and the shim ends the search itself at a budget
 *                 from the clock.
 *   stop          ? during a search, as the poll's line; nothing between searches
 *   quit          quit, as at the end of input
 *
 * The engine's `move MOVE` or `N. ... MOVE` line becomes bestmove. Its thinking lines, `ply score time nodes pv`
 * with time in centiseconds and continuation lines that open with four spaces, become info lines; a score of
 * 100000 + N is mate in N. Moves in coordinates, long algebraic form such as Ng1-f3, castling as O-O, and SAN
 * become UCI moves, tracked across the shim's own board state; a pawn's move to the last rank with no piece is a
 * queen's promotion, as XBoard takes it; a PV ends at the first unrecognized token. Every
 * other line is dropped. The shim accepts every feature but debug, whose lines it would drop.
 *
 * An engine that answers a command it refuses on stderr, such as `Error (unknown command): sd`, defines
 * UCI_XBOARD_STDERR before it includes this header: its stderr then goes to the shim, which hears the refusal.
 *
 * Link with uci_wasi.c, and compile the engine with -D_GNU_SOURCE where its libc needs it for fopencookie.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in uci_wasi.h.
 */
#ifndef UCI_XBOARD_H
#define UCI_XBOARD_H

#include <stdarg.h>
#include <stddef.h>
#include <stdio.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
    /* the engine has a setboard command though it declares no features, as a guarded edit can add one */
    UCI_XBOARD_SETBOARD = 1,
    /* the engine has no setboard, so a FEN goes through XBoard protocol 1's edit command */
    UCI_XBOARD_EDIT = 2,
    /* the engine expects SAN moves on input though it declares no features (protocol 1) */
    UCI_XBOARD_SAN = 4,
    /*
     * the engine misreads XBoard's clock (a protocol 1 level read as minutes per move, time read in seconds), so
     * the shim gives it a day on the clock and depth 99, and ends a clocked search itself, as it ends a movetime
     */
    UCI_XBOARD_BUDGET = 8,
    /*
     * the engine reads a promotion as bare coordinates, e7e8, and always makes a queen: the shim drops the piece
     * from a move it gives the engine, so an underpromotion reaches it as a queen's
     */
    UCI_XBOARD_BARE_PROMOTION = 16,
    /* the engine takes a depth as `depth N` and ignores sd without a word, so the shim never sends it sd */
    UCI_XBOARD_DEPTH = 32,
};

/* what the shim knows of the engine before the engine says anything */
typedef struct {
    const char *name;   /* id name, unless the engine's myname feature names it */
    const char *author; /* id author */
    int flags;          /* UCI_XBOARD_* bits */
    /*
     * Rewrites one line of the engine's output that is in a form of its own, such as thinking output with its
     * time in seconds, as the standard line the shim reads. Returns 0 to read the line as it is, 1 to read `out`
     * in its place, and -1 to drop it. NULL reads every line as it is.
     */
    int (*rewrite)(const char *line, char *out, size_t size);
} uci_xboard_engine;

/* Takes stdin and stdout for the engine, and queues the shim's first lines to it. Call it first in main. */
void uci_xboard_start(const uci_xboard_engine *engine);

/*
 * Whether an XBoard line waits for the engine. During a search it hears the GUI through uci_poll, and gives the
 * engine `?` on stop, at the end of input in an unbounded search, and when a movetime has run out.
 */
int uci_xboard_poll(void);

/* the engine's stdin and stdout, which the shim reads and writes */
extern FILE *uci_xboard_in, *uci_xboard_out;

int uci_xboard_printf(const char *format, ...);
int uci_xboard_vprintf(const char *format, va_list ap);
int uci_xboard_scanf(const char *format, ...);
int uci_xboard_puts(const char *s);
int uci_xboard_putchar(int c);
int uci_xboard_getchar(void);

#ifndef UCI_XBOARD_SHIM
#undef stdin
#undef stdout
#undef printf
#undef vprintf
#undef scanf
#undef puts
#undef putchar
#undef getchar
#define stdin uci_xboard_in
#define stdout uci_xboard_out
#define printf uci_xboard_printf
#define vprintf uci_xboard_vprintf
#define scanf uci_xboard_scanf
#define puts uci_xboard_puts
#define putchar uci_xboard_putchar
#define getchar uci_xboard_getchar
#ifdef UCI_XBOARD_STDERR
#undef stderr
#define stderr uci_xboard_out
#endif
#endif

#ifdef __cplusplus
}
#endif

#endif
