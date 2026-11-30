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

/* puts n bytes of s before the text */
static void put_first(Text *t, const char *s, size_t n)
{
    size_t old = t->len;
    add(t, s, n);
    memmove(t->at + n, t->at, old);
    memcpy(t->at, s, n);
}

static void cut(Text *t, size_t n)
{
    memmove(t->at, t->at + n, t->len - n);
    t->len -= n;
    t->at[t->len] = '\0';
}

/* ---- minimal board state for SAN translation and protocol-1 edit setup ---- */

typedef struct {
    char sq[64]; /* rank 0..7 * 8 + file 0..7; '.' empty, PNBRQK white, pnbrqk black */
    int white;   /* 1 if White to move, 0 if Black */
    int castle;  /* bits: 1=K, 2=Q, 4=k, 8=q */
    int ep;      /* en passant target square 0..63, or -1 */
} Board;

static int is_white_pc(char c) { return c >= 'A' && c <= 'Z'; }
static int is_black_pc(char c) { return c >= 'a' && c <= 'z'; }
static int is_own_pc(char c, int white) { return white ? is_white_pc(c) : is_black_pc(c); }
static int is_opp_pc(char c, int white) { return white ? is_black_pc(c) : is_white_pc(c); }
static char pc_type(char c) { return (char)toupper((unsigned char)c); }

static void board_from_fen(Board *b, const char *fen)
{
    memset(b->sq, '.', 64);
    b->white = 1;
    b->castle = 0;
    b->ep = -1;
    const char *p = fen;
    while (*p == ' ') p++;
    int r = 7, f = 0;
    while (*p && *p != ' ') {
        if (*p == '/') {
            r--;
            f = 0;
        } else if (*p >= '1' && *p <= '8') {
            f += *p - '0';
        } else if (r >= 0 && r < 8 && f >= 0 && f < 8) {
            b->sq[r * 8 + f] = *p;
            f++;
        }
        p++;
    }
    while (*p == ' ') p++;
    if (*p == 'b' || *p == 'B') b->white = 0;
    while (*p && *p != ' ') p++;
    while (*p == ' ') p++;
    while (*p && *p != ' ') {
        if (*p == 'K') b->castle |= 1;
        else if (*p == 'Q') b->castle |= 2;
        else if (*p == 'k') b->castle |= 4;
        else if (*p == 'q') b->castle |= 8;
        p++;
    }
    while (*p == ' ') p++;
    if (p[0] >= 'a' && p[0] <= 'h' && p[1] >= '1' && p[1] <= '8') {
        b->ep = (p[1] - '1') * 8 + (p[0] - 'a');
    }
}

static void board_startpos(Board *b)
{
    board_from_fen(b, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
}

static int board_attacked(const Board *b, int sq, int by_white)
{
    int r = sq / 8, f = sq % 8;
    int pr = by_white ? r - 1 : r + 1;
    char pawn = by_white ? 'P' : 'p';
    if (pr >= 0 && pr < 8) {
        if (f > 0 && b->sq[pr * 8 + f - 1] == pawn) return 1;
        if (f < 7 && b->sq[pr * 8 + f + 1] == pawn) return 1;
    }
    static const int nd[8][2] = {{-2,-1},{-2,1},{-1,-2},{-1,2},{1,-2},{1,2},{2,-1},{2,1}};
    char knight = by_white ? 'N' : 'n';
    for (int i = 0; i < 8; i++) {
        int nr = r + nd[i][0], nf = f + nd[i][1];
        if (nr >= 0 && nr < 8 && nf >= 0 && nf < 8 && b->sq[nr * 8 + nf] == knight) return 1;
    }
    char king = by_white ? 'K' : 'k';
    for (int dr = -1; dr <= 1; dr++) {
        for (int df = -1; df <= 1; df++) {
            if (!dr && !df) continue;
            int nr = r + dr, nf = f + df;
            if (nr >= 0 && nr < 8 && nf >= 0 && nf < 8 && b->sq[nr * 8 + nf] == king) return 1;
        }
    }
    static const int rd[4][2] = {{-1,0},{1,0},{0,-1},{0,1}};
    char rook = by_white ? 'R' : 'r', queen = by_white ? 'Q' : 'q';
    for (int i = 0; i < 4; i++) {
        for (int nr = r + rd[i][0], nf = f + rd[i][1]; nr >= 0 && nr < 8 && nf >= 0 && nf < 8;
             nr += rd[i][0], nf += rd[i][1]) {
            char c = b->sq[nr * 8 + nf];
            if (c != '.') {
                if (c == rook || c == queen) return 1;
                break;
            }
        }
    }
    static const int bd[4][2] = {{-1,-1},{-1,1},{1,-1},{1,1}};
    char bishop = by_white ? 'B' : 'b';
    for (int i = 0; i < 4; i++) {
        for (int nr = r + bd[i][0], nf = f + bd[i][1]; nr >= 0 && nr < 8 && nf >= 0 && nf < 8;
             nr += bd[i][0], nf += bd[i][1]) {
            char c = b->sq[nr * 8 + nf];
            if (c != '.') {
                if (c == bishop || c == queen) return 1;
                break;
            }
        }
    }
    return 0;
}

static void board_apply(Board *b, int from, int to, char promo)
{
    char pc = b->sq[from];
    char t = pc_type(pc);
    int fr = from / 8, ff = from % 8, tr = to / 8, tf = to % 8;
    int old_ep = b->ep;
    b->ep = -1;
    b->sq[from] = '.';
    if (t == 'P' && ff != tf && to == old_ep && b->sq[to] == '.') {
        b->sq[fr * 8 + tf] = '.';
    }
    if (t == 'P' && (tr - fr == 2 || fr - tr == 2)) {
        b->ep = ((fr + tr) / 2) * 8 + ff;
    }
    if (t == 'K' && (tf - ff == 2 || ff - tf == 2)) {
        if (tf == 6) {
            b->sq[fr * 8 + 5] = b->sq[fr * 8 + 7];
            b->sq[fr * 8 + 7] = '.';
        } else if (tf == 2) {
            b->sq[fr * 8 + 3] = b->sq[fr * 8 + 0];
            b->sq[fr * 8 + 0] = '.';
        }
    }
    if (promo) pc = b->white ? (char)toupper((unsigned char)promo) : (char)tolower((unsigned char)promo);
    b->sq[to] = pc;
    if (from == 4 || to == 4) b->castle &= ~(1 | 2);
    if (from == 7 || to == 7) b->castle &= ~1;
    if (from == 0 || to == 0) b->castle &= ~2;
    if (from == 60 || to == 60) b->castle &= ~(4 | 8);
    if (from == 63 || to == 63) b->castle &= ~4;
    if (from == 56 || to == 56) b->castle &= ~8;
    b->white = !b->white;
}

static int board_pseudo_legal(const Board *b, int from, int to, char promo)
{
    if (from < 0 || from >= 64 || to < 0 || to >= 64 || from == to) return 0;
    char pc = b->sq[from], dst = b->sq[to];
    if (!is_own_pc(pc, b->white) || is_own_pc(dst, b->white)) return 0;
    char t = pc_type(pc);
    int fr = from / 8, ff = from % 8, tr = to / 8, tf = to % 8;
    int dr = tr - fr, df = tf - ff;
    int adr = dr < 0 ? -dr : dr, adf = df < 0 ? -df : df;
    if (t != 'P' && promo) return 0;
    if (t == 'P') {
        int dir = b->white ? 1 : -1;
        int start_r = b->white ? 1 : 6;
        int prom_r = b->white ? 7 : 0;
        if ((promo != 0) != (tr == prom_r)) return 0;
        if (df == 0 && dr == dir && dst == '.') return 1;
        if (df == 0 && fr == start_r && dr == 2 * dir && dst == '.' && b->sq[(fr + dir) * 8 + ff] == '.') return 1;
        if (adf == 1 && dr == dir && (is_opp_pc(dst, b->white) || to == b->ep)) return 1;
        return 0;
    }
    if (t == 'N') return (adr == 1 && adf == 2) || (adr == 2 && adf == 1);
    if (t == 'K') {
        if (adr <= 1 && adf <= 1) return 1;
        int home = b->white ? 0 : 7;
        if (fr == home && ff == 4 && dr == 0 && adf == 2) {
            if (tf == 6) {
                int bit = b->white ? 1 : 4;
                char rook = b->white ? 'R' : 'r';
                return (b->castle & bit) && b->sq[home * 8 + 5] == '.' && b->sq[home * 8 + 6] == '.'
                    && b->sq[home * 8 + 7] == rook && !board_attacked(b, home * 8 + 4, !b->white)
                    && !board_attacked(b, home * 8 + 5, !b->white) && !board_attacked(b, home * 8 + 6, !b->white);
            }
            if (tf == 2) {
                int bit = b->white ? 2 : 8;
                char rook = b->white ? 'R' : 'r';
                return (b->castle & bit) && b->sq[home * 8 + 1] == '.' && b->sq[home * 8 + 2] == '.'
                    && b->sq[home * 8 + 3] == '.' && b->sq[home * 8 + 0] == rook
                    && !board_attacked(b, home * 8 + 4, !b->white) && !board_attacked(b, home * 8 + 3, !b->white)
                    && !board_attacked(b, home * 8 + 2, !b->white);
            }
        }
        return 0;
    }
    if (t == 'B' && adr != adf) return 0;
    if (t == 'R' && dr != 0 && df != 0) return 0;
    if (t == 'Q' && dr != 0 && df != 0 && adr != adf) return 0;
    int sr = (dr > 0) - (dr < 0), sf = (df > 0) - (df < 0);
    for (int nr = fr + sr, nf = ff + sf; nr != tr || nf != tf; nr += sr, nf += sf) {
        if (b->sq[nr * 8 + nf] != '.') return 0;
    }
    return 1;
}

static int board_is_legal(const Board *b, int from, int to, char promo)
{
    if (!board_pseudo_legal(b, from, to, promo)) return 0;
    Board tmp = *b;
    board_apply(&tmp, from, to, promo);
    char king = b->white ? 'K' : 'k';
    int ksq = -1;
    for (int i = 0; i < 64; i++) {
        if (tmp.sq[i] == king) { ksq = i; break; }
    }
    return ksq >= 0 && !board_attacked(&tmp, ksq, !b->white);
}

static int parse_uci_coords(const char *m, int *from, int *to, char *promo)
{
    if (!m || strlen(m) < 4) return 0;
    if (m[0] < 'a' || m[0] > 'h' || m[1] < '1' || m[1] > '8') return 0;
    if (m[2] < 'a' || m[2] > 'h' || m[3] < '1' || m[3] > '8') return 0;
    *from = (m[1] - '1') * 8 + (m[0] - 'a');
    *to = (m[3] - '1') * 8 + (m[2] - 'a');
    *promo = (m[4] && strchr("qrbnQRBN", m[4])) ? (char)tolower((unsigned char)m[4]) : 0;
    return 1;
}

static void board_apply_uci(Board *b, const char *m)
{
    int from, to;
    char promo;
    if (parse_uci_coords(m, &from, &to, &promo)) board_apply(b, from, to, promo);
}

static const uci_xboard_engine *engine;
static Text to_engine;      /* XBoard lines that wait for the engine, each ended by '\n' */
static Text *into = &to_engine; /* where queue puts a line */
static int mid_line;        /* the engine has read part of the first line of to_engine */
static char last_given[16]; /* the start of the last line the engine began to read */
static Text from_engine;    /* the engine's output that is not a whole line yet */

/* what the engine declared, or showed */
static int setboard;    /* it takes setboard */
static int usermove;    /* it wants usermove before each move */
static int want_san;    /* it declared san=1, so it wants SAN moves on input */
static int has_memory;  /* it declared memory=1, so Hash maps to memory N */
static int sd_refused;  /* it called sd an illegal move, so a depth goes as `depth N` */
static char name[128];

static enum { STARTING, IDLE, THINKING, HOLDING, QUITTING } phase = STARTING;
static int root_white = 1; /* White moves at the root of the position the GUI last set */
static Board root_board;   /* the board at the root of the position the GUI last set */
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

/* ---- moves: the engine's notation to UCI, and UCI to SAN ---- */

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
    if (*p == '=' || *p == '/') p++;
    char promotion = 0;
    if (*p && strchr("QRBNqrbn", *p)) promotion = (char)tolower((unsigned char)*p++);
    if (*p) return 0;
    snprintf(out, 6, "%.2s%.2s%c", from, to, promotion);
    out[promotion ? 5 : 4] = '\0';
    return 1;
}

/*
 * Translates coordinates, long algebraic, castling, or SAN against `b` into a UCI move in `out`.
 * Returns 1 on success, 0 if `token` is not a valid move on `b`.
 */
static int move_to_uci(const Board *b, const char *token, char out[6])
{
    if (uci_move(token, b->white, out)) {
        /* XBoard takes a pawn's move to the last rank with no piece as a queen's promotion; UCI names the piece */
        int from = (out[1] - '1') * 8 + (out[0] - 'a');
        if (!out[4] && pc_type(b->sq[from]) == 'P' && is_own_pc(b->sq[from], b->white)
            && (out[3] == '1' || out[3] == '8')) {
            out[4] = 'q';
            out[5] = '\0';
        }
        return 1;
    }
    char t[16];
    size_t n = strlen(token);
    if (n == 0 || n >= sizeof t) return 0;
    memcpy(t, token, n + 1);
    while (n > 0 && strchr("!?+#", t[n - 1])) t[--n] = '\0';
    if (n >= 4 && strcmp(t + n - 4, "e.p.") == 0) {
        n -= 4;
        t[n] = '\0';
    }
    if (n < 2) return 0;
    char promo = 0;
    if (n >= 3 && strchr("QRBNqrbn", t[n - 1]) && (t[n - 2] == '=' || t[n - 2] == '/' || is_rank(t[n - 2]))) {
        promo = (char)tolower((unsigned char)t[--n]);
        if (n > 0 && (t[n - 1] == '=' || t[n - 1] == '/')) n--;
        t[n] = '\0';
    }
    if (n < 2 || !is_file(t[n - 2]) || !is_rank(t[n - 1])) return 0;
    int to = (t[n - 1] - '1') * 8 + (t[n - 2] - 'a');
    n -= 2;
    t[n] = '\0';
    if (n > 0 && (t[n - 1] == 'x' || t[n - 1] == ':' || t[n - 1] == '-')) t[--n] = '\0';
    const char *p = t;
    char piece = 'P';
    if (*p && strchr("PNBRQK", *p)) piece = *p++;
    int want_f = -1, want_r = -1;
    if (is_file(*p)) want_f = *p++ - 'a';
    if (is_rank(*p)) want_r = *p++ - '1';
    if (*p) return 0;
    if (piece == 'P' && !promo && (to / 8 == 0 || to / 8 == 7)) promo = 'q';
    for (int from = 0; from < 64; from++) {
        char c = b->sq[from];
        if (!is_own_pc(c, b->white) || pc_type(c) != piece) continue;
        if (want_f >= 0 && from % 8 != want_f) continue;
        if (want_r >= 0 && from / 8 != want_r) continue;
        if (!board_is_legal(b, from, to, promo)) continue;
        out[0] = (char)('a' + from % 8);
        out[1] = (char)('1' + from / 8);
        out[2] = (char)('a' + to % 8);
        out[3] = (char)('1' + to / 8);
        out[4] = promo;
        out[promo ? 5 : 4] = '\0';
        return 1;
    }
    return 0;
}

/* Formats a UCI move on `b` as SAN in `out`. Falls back to `uci` verbatim if coordinates are not legal on `b`. */
static void uci_to_san(const Board *b, const char *uci, char out[16])
{
    int from, to;
    char promo;
    if (!parse_uci_coords(uci, &from, &to, &promo) || !is_own_pc(b->sq[from], b->white)) {
        snprintf(out, 16, "%s", uci);
        return;
    }
    char t = pc_type(b->sq[from]);
    int ff = from % 8, fr = from / 8, tf = to % 8, tr = to / 8;
    if (t == 'K' && (tf - ff == 2 || ff - tf == 2)) {
        snprintf(out, 16, "%s", tf == 6 ? "O-O" : "O-O-O");
        return;
    }
    int n = 0;
    if (t == 'P') {
        if (ff != tf) {
            out[n++] = (char)('a' + ff);
            out[n++] = 'x';
        }
        out[n++] = (char)('a' + tf);
        out[n++] = (char)('1' + tr);
        if (promo) {
            out[n++] = '=';
            out[n++] = (char)toupper((unsigned char)promo);
        }
    } else {
        out[n++] = t;
        int ambig = 0, same_f = 0, same_r = 0;
        for (int f2 = 0; f2 < 64; f2++) {
            if (f2 == from || b->sq[f2] != b->sq[from]) continue;
            if (!board_is_legal(b, f2, to, 0)) continue;
            ambig = 1;
            if (f2 % 8 == ff) same_f = 1;
            if (f2 / 8 == fr) same_r = 1;
        }
        if (ambig) {
            if (!same_f) out[n++] = (char)('a' + ff);
            else if (!same_r) out[n++] = (char)('1' + fr);
            else {
                out[n++] = (char)('a' + ff);
                out[n++] = (char)('1' + fr);
            }
        }
        if (b->sq[to] != '.') out[n++] = 'x';
        out[n++] = (char)('a' + tf);
        out[n++] = (char)('1' + tr);
    }
    out[n] = '\0';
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
    /* the PV, up to its first unrecognized token; move numbers are skipped */
    Board pv_board = root_board;
    int moves = 0;
    for (char *s = info.pv.at ? strtok(info.pv.at, " \t") : NULL; s; s = strtok(NULL, " \t")) {
        const char *d = s;
        while (isdigit((unsigned char)*d)) d++;
        if (*d == '.' && d > s) continue;
        if (strcmp(s, "...") == 0) continue;
        char m[6];
        if (!move_to_uci(&pv_board, s, m) || (size_t)n + 7 >= sizeof line) break;
        n += snprintf(line + n, sizeof line - n, "%s%s", moves++ ? " " : " pv ", m);
        board_apply_uci(&pv_board, m);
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
        else if (strcmp(k, "san") == 0) want_san = on;
        else if (strcmp(k, "memory") == 0) has_memory = on;
        else if (strcmp(k, "myname") == 0) snprintf(name, sizeof name, "%s", value);
        /* debug output is lines the shim drops, and an engine may print part of one before a move */
        queue(strcmp(k, "debug") == 0 ? "rejected %s" : "accepted %s", k);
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

/* a line that refuses the engine's last input: `Error ...`, or `Illegal move` after prompts with no newline */
static int refusal(const char *p)
{
    if (strncasecmp(p, "error", 5) == 0) return 1;
    for (; *p; p++) {
        if (strncasecmp(p, "illegal move", 12) == 0) return 1;
    }
    return 0;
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
    if (refusal(p)) {
        /* it refused `sd N` and has not read the next line yet, so `depth N` goes first */
        if (strncmp(last_given, "sd ", 3) == 0 && !sd_refused && !mid_line) {
            char depth[32];
            int n = snprintf(depth, sizeof depth, "depth %lld\n", strtoll(last_given + 3, NULL, 10));
            put_first(&to_engine, depth, (size_t)n);
        }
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
        if (sscanf(move, " %15s", token) == 1 && move_to_uci(&root_board, token, m)) end_search(m);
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

/* emits XBoard protocol-1 edit lines for the pieces on `b` */
static void queue_edit(const Board *b, int use_san)
{
    if (!b->white) {
        const char *m = use_san ? "a3" : "a2a3";
        if (usermove) queue("usermove %s", m);
        else queue("%s", m);
    }
    queue("edit");
    queue("#");
    for (int sq = 0; sq < 64; sq++) {
        if (is_white_pc(b->sq[sq])) queue("%c%c%c", b->sq[sq], 'a' + sq % 8, '1' + sq / 8);
    }
    queue("c");
    for (int sq = 0; sq < 64; sq++) {
        if (is_black_pc(b->sq[sq])) queue("%c%c%c", pc_type(b->sq[sq]), 'a' + sq % 8, '1' + sq / 8);
    }
    queue(".");
}

static void set_position(const char *p)
{
    char w[128];
    queue("new");
    queue("force");
    board_startpos(&root_board);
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
        board_from_fen(&root_board, fen);
        if (setboard || (engine && engine->flags & UCI_XBOARD_SETBOARD)) queue("setboard %s", fen);
        else if (engine && engine->flags & UCI_XBOARD_EDIT) queue_edit(&root_board, want_san || (engine->flags & UCI_XBOARD_SAN));
        else say("info string %s has no setboard; it keeps the start position", name);
        if (!word(&p, w, sizeof w)) return;
    } else if (strcmp(w, "startpos") == 0) {
        if (!word(&p, w, sizeof w)) return;
    }
    if (strcmp(w, "moves") != 0) return;
    int use_san = want_san || (engine && (engine->flags & UCI_XBOARD_SAN));
    while (word(&p, w, sizeof w)) {
        char mv[16];
        if (use_san) uci_to_san(&root_board, w, mv);
        else if (engine && (engine->flags & UCI_XBOARD_BARE_PROMOTION)) snprintf(mv, sizeof mv, "%.4s", w);
        else snprintf(mv, sizeof mv, "%s", w);
        if (usermove) queue("usermove %s", mv);
        else queue("%s", mv);
        board_apply_uci(&root_board, w);
        root_white = root_board.white;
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
    int budget = clock && engine && (engine->flags & UCI_XBOARD_BUDGET);
    if (budget) {
        /* the clock's share for this move, as a movetime: a thirtieth when no movestogo, and the increment */
        long long share = own / (movestogo > 0 ? movestogo : 30) + inc;
        /* keep an eighth of the clock and 20 ms for the move to reach the GUI */
        long long cap = own - own / 8 - 20;
        movetime = share < cap ? share : cap;
        if (movetime < 1) movetime = 1;
        clock = 0;
    }
    if (clock) {
        if (opp < 0) opp = own;
        /* the base as protocol 2 writes it, minutes or minutes:seconds, and at least a second */
        long long s = own / 1000 > 0 ? own / 1000 : 1;
        if (s % 60 == 0) queue("level %lld %lld %lld", movestogo, s / 60, inc / 1000);
        else queue("level %lld %lld:%02lld %lld", movestogo, s / 60, s % 60, inc / 1000);
        queue("time %lld", own / 10);
        queue("otim %lld", opp / 10);
    } else {
        /* a day on the clock and a depth of 99: the engine's own limits stay out of the way */
        queue("level 0 1440 0");
        queue("time 8640000");
        queue("otim 8640000");
    }
    long long d = depth > 0 ? depth : clock ? 0 : 99;
    if (d) queue(sd_refused || (engine && (engine->flags & UCI_XBOARD_DEPTH)) ? "depth %lld" : "sd %lld", d);
    queue("go");
    unbounded = infinite || ponder || (!clock && !depth && !movetime);
    hold = infinite || ponder;
    deadline = movetime > 0 ? now_ms() + movetime : 0;
    stopped = 0;
    searched = 1;
    phase = THINKING;
}

static void setoption(const char *p)
{
    if (!has_memory) return;
    char w[32], opt[64] = "", val[64] = "";
    int state = 0;
    while (word(&p, w, sizeof w)) {
        if (strcmp(w, "name") == 0) state = 1;
        else if (strcmp(w, "value") == 0) state = 2;
        else if (state == 1 && !opt[0]) snprintf(opt, sizeof opt, "%s", w);
        else if (state == 2 && !val[0]) snprintf(val, sizeof val, "%s", w);
    }
    if (strcasecmp(opt, "Hash") == 0 && val[0]) {
        long long mb = strtoll(val, NULL, 10);
        if (mb >= 1 && mb <= 1024) queue("memory %lld", mb);
    }
}

static void from_gui(const char *line)
{
    char w[32];
    const char *p = line;
    if (!word(&p, w, sizeof w)) return;
    if (strcmp(w, "uci") == 0) {
        say("id name %s", name);
        if (engine && engine->author) say("id author %s", engine->author);
        if (has_memory) say("option name Hash type spin default 16 min 1 max 1024");
        say("uciok");
    } else if (strcmp(w, "isready") == 0) {
        say("readyok");
    } else if (strcmp(w, "setoption") == 0) {
        setoption(p);
    } else if (strcmp(w, "position") == 0) {
        position(p);
    } else if (strcmp(w, "go") == 0) {
        go(p);
    } else if (strcmp(w, "quit") == 0) {
        queue("quit");
        phase = QUITTING;
    }
    /* ucinewgame, stop and ponderhit between searches: nothing for the engine */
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
    board_startpos(&root_board);
    root_white = 1;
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

int uci_xboard_vprintf(const char *format, va_list ap)
{
    return vfprintf(uci_xboard_out, format, ap);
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
