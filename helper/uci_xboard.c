/*
 * UCI over WASI: the XBoard shim. uci_xboard.h has its use and what it translates.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 the uci-over-wasi contributors. The license's text is in uci_wasi.h.
 */
#define _GNU_SOURCE
#define UCI_XBOARD_SHIM
#include "uci_xboard.h"
#include "uci_wasi.h"

#include <ctype.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <time.h>

FILE *uci_xboard_in, *uci_xboard_out;

/* text with an end and a capacity, which grows and never shrinks */
typedef struct {
    char *at;
    size_t len, cap;
} Text;

static void fail(const char *why)
{
    fputs(why, stderr);
    fputc('\n', stderr);
    __builtin_trap();
}

static void add(Text *t, const char *s, size_t n)
{
    if (t->len + n + 1 > t->cap) {
        size_t cap = t->cap ? t->cap : 256;
        while (cap < t->len + n + 1) cap *= 2;
        t->at = realloc(t->at, cap);
        if (!t->at) fail("uci_xboard: out of memory");
        t->cap = cap;
    }
    memcpy(t->at + t->len, s, n);
    t->len += n;
    t->at[t->len] = '\0';
}

static void cut(Text *t, size_t n)
{
    memmove(t->at, t->at + n, t->len - n);
    t->len -= n;
    t->at[t->len] = '\0';
}

static const uci_xboard_engine *engine;
static Text to_engine;      /* XBoard lines that wait for the engine, each ended by '\n' */
static Text *into = &to_engine; /* where queue puts a line */
static int mid_line;        /* the engine has read part of the first line of to_engine */
static char last_given[16]; /* the start of the last line the engine began to read */
static Text from_engine;    /* the engine's output that is not a whole line yet */

/* what the engine declared, or showed */
static int protocol2;   /* it sent a feature line, so it speaks protocol version 2 */
static int setboard;    /* it takes setboard */
static int usermove;    /* it wants usermove before each move */
static int sd_refused;  /* it called sd an illegal move, so a depth goes as `depth N` */
static char name[128];

static enum { STARTING, IDLE, THINKING, HOLDING, QUITTING } phase = STARTING;
static int root_white = 1; /* White moves at the root of the position the GUI last set */
static Text setup;      /* the XBoard lines that set that position */
static int searched;    /* the engine has searched since, so its board holds its move too */
static int unbounded;   /* only a stop ends this search */
static int hold;        /* go infinite: its move waits for stop */
static int stopped;     /* the engine was given `?` in this search */
static int64_t deadline;/* the movetime's end on the monotonic clock, in ms, or 0 */
static char held[16];   /* the move of a search that ended before its stop */

/* the thinking line read last, which continuation lines extend until the next other line */
static struct {
    int on, depth;
    long long score, cs, nodes;
    Text pv;
} info;

static int64_t now_ms(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

/* writes one UCI line to the GUI */
static void say(const char *format, ...)
{
    va_list ap;
    va_start(ap, format);
    vfprintf(stdout, format, ap);
    va_end(ap);
    fputc('\n', stdout);
    fflush(stdout);
}

static void queue(const char *format, ...)
{
    char line[1024];
    va_list ap;
    va_start(ap, format);
    int n = vsnprintf(line, sizeof line - 1, format, ap);
    va_end(ap);
    if (n < 0 || (size_t)n >= sizeof line - 1) fail("uci_xboard: a line for the engine is too long");
    line[n] = '\n';
    add(into, line, (size_t)n + 1);
}

/* ---- moves: the engine's notation to UCI ---- */

static int is_file(int c) { return c >= 'a' && c <= 'h'; }
static int is_rank(int c) { return c >= '1' && c <= '8'; }

/*
 * One move as a UCI move in `out`, with `white` for the side that plays it: coordinates (e2e4, e7e8q), long
 * algebraic form (Pe2-e4, Ng1xf3, Pe7-e8Q, e7-e8=Q), or castling (O-O, o-o, 0-0-0). Returns 0 for any other form.
 */
static int uci_move(const char *token, int white, char out[6])
{
    char t[16];
    size_t n = strlen(token);
    if (n >= sizeof t) return 0;
    memcpy(t, token, n + 1);
    while (n > 0 && strchr("!?+#", t[n - 1])) t[--n] = '\0';
    for (char *c = t; *c; c++) if (*c == '0') *c = 'O';
    if (strcasecmp(t, "O-O") == 0 || strcasecmp(t, "O-O-O") == 0) {
        snprintf(out, 6, "e%c%c%c", white ? '1' : '8', n == 3 ? 'g' : 'c', white ? '1' : '8');
        return 1;
    }
    for (char *c = t; *c; c++) if (*c == 'O') return 0;
    const char *p = t;
    if (*p && strchr("PNBRQK", *p) && is_file(p[1])) p++;
    if (!is_file(p[0]) || !is_rank(p[1])) return 0;
    const char *from = p;
    p += 2;
    if (*p == '-' || *p == 'x' || *p == ':') p++;
    if (!is_file(p[0]) || !is_rank(p[1])) return 0;
    const char *to = p;
    p += 2;
    if (*p == '=') p++;
    char promotion = 0;
    if (*p && strchr("QRBNqrbn", *p)) promotion = (char)tolower((unsigned char)*p++);
    if (*p) return 0;
    snprintf(out, 6, "%.2s%.2s%c", from, to, promotion);
    out[promotion ? 5 : 4] = '\0';
    return 1;
}

/* ---- the engine's output ---- */

static void emit_info(void)
{
    if (!info.on) return;
    info.on = 0;
    char line[2048];
    int n = snprintf(line, sizeof line, "info depth %d", info.depth);
    if (info.score >= 100000) n += snprintf(line + n, sizeof line - n, " score mate %lld", info.score - 100000);
    else if (info.score <= -100000) n += snprintf(line + n, sizeof line - n, " score mate -%lld", -info.score - 100000);
    else n += snprintf(line + n, sizeof line - n, " score cp %lld", info.score);
    n += snprintf(line + n, sizeof line - n, " time %lld nodes %lld", info.cs * 10, info.nodes);
    if (info.cs > 0) n += snprintf(line + n, sizeof line - n, " nps %lld", info.nodes * 100 / info.cs);
    /* the PV, up to its first move in a form uci_move does not read; move numbers are skipped */
    int white = root_white, moves = 0;
    for (char *s = info.pv.at ? strtok(info.pv.at, " \t") : NULL; s; s = strtok(NULL, " \t")) {
        const char *d = s;
        while (isdigit((unsigned char)*d)) d++;
        if (*d == '.' && d > s) continue;
        if (strcmp(s, "...") == 0) continue;
        char m[6];
        if (!uci_move(s, white, m) || (size_t)n + 7 >= sizeof line) break;
        n += snprintf(line + n, sizeof line - n, "%s%s", moves++ ? " " : " pv ", m);
        white = !white;
    }
    say("%s", line);
}

/* the move of the search: bestmove now, or after stop for a go infinite */
static void end_search(const char *move)
{
    emit_info();
    if (hold && !stopped) {
        snprintf(held, sizeof held, "%s", move);
        phase = HOLDING;
    } else {
        say("bestmove %s", move);
        phase = IDLE;
    }
}

/* acts on the pairs of a feature line, and answers each with accepted or rejected */
static void features(const char *p)
{
    protocol2 = 1;
    while (*p) {
        while (*p == ' ') p++;
        const char *key = p;
        while (*p && *p != '=' && *p != ' ') p++;
        size_t klen = (size_t)(p - key);
        if (!klen) break;
        char value[128] = "";
        if (*p == '=') {
            p++;
            const char *v = p;
            if (*p == '"') {
                v = ++p;
                while (*p && *p != '"') p++;
            } else {
                while (*p && *p != ' ') p++;
            }
            snprintf(value, sizeof value, "%.*s", (int)(p - v), v);
            if (*p == '"') p++;
        }
        char k[32];
        snprintf(k, sizeof k, "%.*s", (int)klen, key);
        int on = strcmp(value, "1") == 0;
        if (strcmp(k, "setboard") == 0) setboard = on;
        else if (strcmp(k, "usermove") == 0) usermove = on;
        else if (strcmp(k, "myname") == 0) snprintf(name, sizeof name, "%s", value);
        /* a SAN engine would need a board in the shim; declined, the engine keeps coordinates */
        if (strcmp(k, "san") == 0 && on) queue("rejected san");
        else queue("accepted %s", k);
    }
}

/* the number at *p, and p past it and the spaces after; 0 when there is none */
static int number(const char **p, long long *n)
{
    char *end;
    *n = strtoll(*p, &end, 10);
    if (end == *p) return 0;
    *p = end;
    return 1;
}

/* reads `ply score time nodes pv`, the ply with or without a dot after it */
static int thinking(const char *p)
{
    long long ply, score, cs, nodes;
    if (!number(&p, &ply)) return 0;
    if (*p == '.') p++;
    if (!isspace((unsigned char)*p) || !number(&p, &score) || !isspace((unsigned char)*p)) return 0;
    if (!number(&p, &cs) || !isspace((unsigned char)*p) || !number(&p, &nodes)) return 0;
    if (*p && !isspace((unsigned char)*p)) return 0;
    info.on = 1;
    info.depth = (int)ply, info.score = score, info.cs = cs, info.nodes = nodes;
    info.pv.len = 0;
    add(&info.pv, p, strlen(p));
    return 1;
}

static void engine_line(const char *line)
{
    char rewritten[2048];
    if (engine && engine->rewrite) {
        int r = engine->rewrite(line, rewritten, sizeof rewritten);
        if (r < 0) return;
        if (r > 0) line = rewritten;
    }
    if (info.on && strncmp(line, "    ", 4) == 0) {
        add(&info.pv, " ", 1);
        add(&info.pv, line, strlen(line));
        return;
    }
    emit_info();
    const char *p = line;
    while (*p == ' ' || *p == '\t') p++;
    if (strncmp(p, "feature ", 8) == 0) {
        features(p + 8);
        return;
    }
    if (strncasecmp(p, "illegal move", 12) == 0 || strncasecmp(p, "error", 5) == 0) {
        if (strncmp(last_given, "sd ", 3) == 0) sd_refused = 1;
        return;
    }
    if (phase != THINKING) return;
    /* the move: `move MOVE`, or protocol 1's `N. ... MOVE` */
    const char *move = NULL;
    if (strncmp(p, "move ", 5) == 0) move = p + 5;
    else {
        const char *d = p;
        while (isdigit((unsigned char)*d)) d++;
        if (d > p && *d == '.') {
            d++;
            while (*d == ' ') d++;
            if (strncmp(d, "...", 3) == 0) move = d + 3;
        }
    }
    if (move) {
        char token[16], m[6];
        if (sscanf(move, " %15s", token) == 1 && uci_move(token, root_white, m)) end_search(m);
        else end_search("0000");
        return;
    }
    thinking(p);
}

static ssize_t engine_write(void *cookie, const char *buf, size_t size)
{
    (void)cookie;
    add(&from_engine, buf, size);
    char *nl;
    while (from_engine.len && (nl = memchr(from_engine.at, '\n', from_engine.len))) {
        size_t n = (size_t)(nl - from_engine.at);
        static Text line;
        line.len = 0;
        add(&line, from_engine.at, n);
        cut(&from_engine, n + 1);
        while (line.len && line.at[line.len - 1] == '\r') line.at[--line.len] = '\0';
        engine_line(line.at);
    }
    return (ssize_t)size;
}

/* ---- the GUI's input ---- */

/* the next word of *p into `word`, and p past it; 0 at the end of the line */
static int word(const char **p, char *w, size_t size)
{
    while (**p == ' ' || **p == '\t') (*p)++;
    size_t n = 0;
    while (**p && **p != ' ' && **p != '\t') {
        if (n + 1 < size) w[n++] = **p;
        (*p)++;
    }
    w[n] = '\0';
    return n > 0;
}

static void set_position(const char *p)
{
    char w[128];
    queue("new");
    queue("force");
    root_white = 1;
    if (!word(&p, w, sizeof w)) return;
    if (strcmp(w, "fen") == 0) {
        char fen[256] = "";
        size_t len = 0;
        const char *before = p;
        for (int field = 0; field < 6 && word(&p, w, sizeof w) && strcmp(w, "moves") != 0; field++) {
            len += (size_t)snprintf(fen + len, sizeof fen - len, "%s%s", field ? " " : "", w);
            if (field == 1) root_white = strcmp(w, "b") != 0;
            before = p;
        }
        p = before;
        if (setboard || (engine && engine->flags & UCI_XBOARD_SETBOARD)) queue("setboard %s", fen);
        else say("info string %s has no setboard; it keeps the start position", name);
        if (!word(&p, w, sizeof w)) return;
    } else if (strcmp(w, "startpos") == 0) {
        if (!word(&p, w, sizeof w)) return;
    }
    if (strcmp(w, "moves") != 0) return;
    while (word(&p, w, sizeof w)) {
        if (usermove) queue("usermove %s", w);
        else queue("%s", w);
        root_white = !root_white;
    }
}

/* the position's lines go to the engine now, and again before a go that follows a search */
static void position(const char *p)
{
    setup.len = 0;
    into = &setup;
    set_position(p);
    into = &to_engine;
    add(&to_engine, setup.at, setup.len);
    searched = 0;
}

static void go(const char *p)
{
    long long wtime = -1, btime = -1, winc = 0, binc = 0, movestogo = 0, depth = 0, movetime = 0;
    int infinite = 0, ponder = 0;
    char w[32];
    while (word(&p, w, sizeof w)) {
        long long *v = strcmp(w, "wtime") == 0 ? &wtime : strcmp(w, "btime") == 0 ? &btime
                     : strcmp(w, "winc") == 0 ? &winc : strcmp(w, "binc") == 0 ? &binc
                     : strcmp(w, "movestogo") == 0 ? &movestogo : strcmp(w, "depth") == 0 ? &depth
                     : strcmp(w, "movetime") == 0 ? &movetime : NULL;
        if (strcmp(w, "infinite") == 0) infinite = 1;
        else if (strcmp(w, "ponder") == 0) ponder = 1;
        else if (v) {
            const char *q = p;
            while (*q == ' ') q++;
            *v = strtoll(q, NULL, 10);
            word(&p, w, sizeof w);
        }
    }
    if (searched && setup.len) add(&to_engine, setup.at, setup.len);
    else if (searched) position("startpos");
    long long own = root_white ? wtime : btime, opp = root_white ? btime : wtime;
    long long inc = root_white ? winc : binc;
    int clock = own >= 0 && !infinite && !movetime;
    if (clock) {
        if (opp < 0) opp = own;
        queue("level %lld %lld %lld", movestogo, own / 60000 + 1, inc / 1000);
        queue("time %lld", own / 10);
        queue("otim %lld", opp / 10);
    } else {
        /* a day on the clock and a depth of 99: the engine's own limits stay out of the way */
        queue("level 0 1440 0");
        queue("time 8640000");
        queue("otim 8640000");
    }
    long long d = depth > 0 ? depth : clock ? 0 : 99;
    if (d) queue(sd_refused ? "depth %lld" : "sd %lld", d);
    queue("go");
    unbounded = infinite || ponder || (!clock && !depth && !movetime);
    hold = infinite || ponder;
    deadline = movetime > 0 ? now_ms() + movetime : 0;
    stopped = 0;
    searched = 1;
    phase = THINKING;
}

static void from_gui(const char *line)
{
    char w[32];
    const char *p = line;
    if (!word(&p, w, sizeof w)) return;
    if (strcmp(w, "uci") == 0) {
        say("id name %s", name);
        if (engine && engine->author) say("id author %s", engine->author);
        say("uciok");
    } else if (strcmp(w, "isready") == 0) {
        say("readyok");
    } else if (strcmp(w, "position") == 0) {
        position(p);
    } else if (strcmp(w, "go") == 0) {
        go(p);
    } else if (strcmp(w, "quit") == 0) {
        queue("quit");
        phase = QUITTING;
    }
    /* ucinewgame, setoption, stop and ponderhit between searches: nothing for the engine */
}

/* the first line of to_engine, or as much of it as fits */
static ssize_t give(char *buf, size_t size)
{
    char *nl = memchr(to_engine.at, '\n', to_engine.len);
    size_t n = nl ? (size_t)(nl - to_engine.at) + 1 : to_engine.len;
    if (!mid_line) snprintf(last_given, sizeof last_given, "%.*s", (int)(n < sizeof last_given ? n : sizeof last_given - 1), to_engine.at);
    if (n > size) n = size;
    memcpy(buf, to_engine.at, n);
    cut(&to_engine, n);
    mid_line = n > 0 && buf[n - 1] != '\n';
    return (ssize_t)n;
}

/* the engine asks for input: it has handled every line before, and printed what it had to say */
static ssize_t engine_read(void *cookie, char *buf, size_t size)
{
    (void)cookie;
    fflush(uci_xboard_out);
    emit_info();
    for (;;) {
        if (to_engine.len) return give(buf, size);
        if (phase == STARTING) {
            /* a protocol 1 engine shows whether it takes sd */
            if (!protocol2) queue("sd 99");
            queue("easy");
            queue("post");
            phase = IDLE;
            continue;
        }
        if (phase == THINKING) {
            /* it ended its search with no move: a mate or a stalemate on the board, or a move it printed otherwise */
            end_search("0000");
            continue;
        }
        if (phase == HOLDING) {
            while (!(uci_wait() & UCI_STOP)) {
            }
            say("bestmove %s", held);
            phase = IDLE;
            continue;
        }
        if (phase == QUITTING) return 0;
        const char *line = uci_getline();
        if (!line) {
            queue("quit");
            phase = QUITTING;
            continue;
        }
        from_gui(line);
    }
}

int uci_xboard_poll(void)
{
    fflush(uci_xboard_out);
    emit_info();
    if (to_engine.len) return 1;
    if (phase != THINKING) return 0;
    int heard = uci_poll(unbounded);
    if ((heard & UCI_STOP) || (deadline && now_ms() >= deadline)) {
        if (!stopped) queue("?");
        stopped = 1;
        return 1;
    }
    return 0;
}

void uci_xboard_start(const uci_xboard_engine *e)
{
    engine = e;
    snprintf(name, sizeof name, "%s", e && e->name ? e->name : "XBoard engine");
    uci_xboard_in = fopencookie(NULL, "r", (cookie_io_functions_t){ .read = engine_read });
    uci_xboard_out = fopencookie(NULL, "w", (cookie_io_functions_t){ .write = engine_write });
    if (!uci_xboard_in || !uci_xboard_out) fail("uci_xboard: no stream for the engine");
    queue("xboard");
    queue("protover 2");
}

int uci_xboard_printf(const char *format, ...)
{
    va_list ap;
    va_start(ap, format);
    int n = vfprintf(uci_xboard_out, format, ap);
    va_end(ap);
    return n;
}

int uci_xboard_scanf(const char *format, ...)
{
    va_list ap;
    va_start(ap, format);
    int n = vfscanf(uci_xboard_in, format, ap);
    va_end(ap);
    return n;
}

int uci_xboard_puts(const char *s)
{
    return fputs(s, uci_xboard_out) < 0 ? EOF : fputc('\n', uci_xboard_out);
}

int uci_xboard_putchar(int c) { return fputc(c, uci_xboard_out); }

int uci_xboard_getchar(void) { return fgetc(uci_xboard_in); }
