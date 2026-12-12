#!/usr/bin/env python3
"""Mine the built-in tactics pack (docs/data/pack.json) from engine self-play.

The app needs drill material on day one, before the player has uploaded a game. Nothing in
the pack is written by hand: weakened Stockfish plays club-level games against itself from
common openings. At each position the miner looks at the move that was played and at a few
other moves a club player might choose there (moves a very shallow search thinks are fine).
Whenever such a move loses and exactly one reply clearly punishes it, that is a candidate.

The work is done in two steps:

  1. The games are played and everything they turn up is kept in a candidates file
     (`--candidates`, not part of the repository). This is the slow part.
  2. Records are chosen from the candidates and each one is built again from nothing at a
     higher depth (FINAL_DEPTH). Only what comes out as a record again goes into the pack,
     with the line and the wording of that second build. `--select-only` repeats this step
     without playing the games again, for instance after a change to the wording.

Every line that is shown is walked move by move, each move the engine's own choice in the
position it is played in, until the position is quiet; what a move "wins" is counted on
exactly that line and said in pieces ("a knight", "a queen for a rook"). A puzzle's line is
printed up to its last capture: the quiet moves after it change nothing in the count. A fork, pin or
skewer is only called that when the line cashes it in the way the name says, and a mate is
only called a back-rank mate when it is the textbook one.

Three kinds of record come out, in one JSON array (one record per line):

  puzzle       {"id", "pre", "last", "sol", "acc", "t", "lv", "x"}  (+ "lc": 1 when `last` is a capture)
               `pre` is the position before the losing move `last`; the solver moves in the
               position after it. `sol` is the main line (solver, reply, solver, ...), `acc`
               the accepted moves at each solver step, `t` the theme, `lv` a difficulty step
               1-5 (a heuristic, not a measured rating), `x` the explanation. A mate puzzle
               may have a slower mate next to its answer (the page says "there is a quicker
               one"); every other puzzle has one move that is clearly best at every step.
  sound move   {"id", "k": "s", "pre", "mv", "re", "x"}  (+ "c": 1 for a capture)
               a move that is sound at the final depth, in an open position with a real
               choice, and after which best play (`re`, up to a quiet position) costs the
               mover no material.
  bad capture  {"id", "k": "b", "pre", "mv", "re", "x"}
               a capture that loses material to the reply line `re`. Puzzles rarely start
               from one (taking back is not a tactic), so "safe or blunder?" gets them here.

"Safe or blunder?" mixes the sound moves with the losing ones (the puzzles' `last` moves and
the bad captures), half captures on each side, so that "a capture is safe" is no shortcut.
Two more rules of thumb are worked against when the records are chosen (see `build_pack`):
"a bigger piece takes a smaller one, so it loses" and "I am behind, so taking back is safe".
A sound move with no sensible alternative is left out: it is no question.

The records of the pack that is being replaced (`--keep`, by default the `--out` file) are
tried first. One that still holds up comes out with the same id, because the id is made
from the position and the answer, so the player keeps what they did with it.

Usage:  .venv/bin/python tools/mine_pack.py --workers 3             (both steps; about two hours)
        .venv/bin/python tools/mine_pack.py --select-only             (step 2 again)
        COACH_PACK=<file> node tests/js/test_gym.js                   (check a pack written elsewhere with --out)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import multiprocessing as mp
import random
import sys
import time
from pathlib import Path

import chess
import chess.engine

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from chesscoach.analyze import move_label  # noqa: E402
from chesscoach.chessutil import NAMES, VALUES, balance, best_capture_see, captured_piece_type, detect_motif, is_quiet, see, variation_san  # noqa: E402
from chesscoach.chessutil import _defended, _is_target, _ray, _slider_dirs  # noqa: E402  (the tests detect_motif itself makes)
from chesscoach.engine import find_engine, win_pct  # noqa: E402

QUICK_DEPTH = 7  # a first look at each tempting move: only the ones that already look bad get a real search
SCAN_DEPTH = 12  # every position of every game
LINE_DEPTH = 14  # replies and follow-up moves of a candidate
VERIFY_DEPTH = 16  # the check a candidate must pass while the games are played
FINAL_DEPTH = 20  # every record chosen for the pack is built once more at this depth; what does not come out as a record again is left out
FINAL_LINE_DEPTH = 16  # replies and follow-up moves in that final check
MAX_SOLVER_MOVES = 3
ONLY_SENSIBLE = 20  # win%: when every other move is this much worse, a move is no choice and no "safe or blunder?" question

BOOK = [
    "e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6",
    "e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Be7 O-O O-O",
    "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7",
    "e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nc3 Bb4",
    "e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5",
    "e4 e5 Nc3 Nf6 Bc4 Nc6 d3 Bc5",
    "e4 e5 f4 exf4 Nf3 g5 Bc4 Bg7",
    "e4 e5 Nf3 d6 d4 exd4 Nxd4 Nf6 Nc3 Be7",
    "e4 e5 Bc4 Nf6 d3 Bc5 Nf3 d6 O-O O-O",
    "e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5 Bb4 O-O O-O",
    "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6",
    "e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6 Nc3 Bg7",
    "e4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7 d3 d6",
    "e4 c5 c3 Nf6 e5 Nd5 d4 cxd4 cxd4 d6",
    "e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7 e5 Nfd7",
    "e4 e6 d4 d5 exd5 exd5 Nf3 Nf6 Bd3 Bd6",
    "e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6",
    "e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6",
    "e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5",
    "e4 c6 d4 d5 exd5 cxd5 Bd3 Nc6 c3 Nf6",
    "e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6",
    "e4 d6 d4 Nf6 Nc3 g6 Nf3 Bg7 Be2 O-O",
    "e4 Nf6 e5 Nd5 d4 d6 Nf3 Bg4 Be2 e6",
    "e4 g6 d4 Bg7 Nc3 d6 f4 Nf6 Nf3 O-O",
    "d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O",
    "d4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5",
    "d4 d5 c4 dxc4 Nf3 Nf6 e3 e6 Bxc4 c5",
    "d4 d5 Bf4 Nf6 e3 c5 c3 Nc6 Nd2 e6",
    "d4 Nf6 Bf4 d5 e3 e6 Nf3 Bd6 Bg3 O-O",
    "d4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O",
    "d4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5",
    "d4 Nf6 c4 e6 Nf3 b6 g3 Bb7 Bg2 Be7",
    "d4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 Nxc3 bxc3 Bg7",
    "d4 f5 g3 Nf6 Bg2 e6 Nf3 Be7 O-O O-O",
    "d4 d5 Nf3 Nf6 e3 e6 Bd3 c5 c3 Nc6",
    "d4 d5 Nc3 Nf6 Bf4 e6 e3 Bd6",
    "c4 e5 Nc3 Nf6 g3 d5 cxd5 Nxd5 Bg2 Nb6",
    "c4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7 Nf3 Nf6",
    "Nf3 d5 g3 Nf6 Bg2 e6 O-O Be7 d3 O-O",
    "b3 e5 Bb2 Nc6 e3 Nf6 Bb5 Bd6",
]

THEMES = ("mate1", "mate2", "mate3", "hanging", "fork", "pin", "skewer", "discovered", "combo")

_engines: dict = {}
_collect = True  # set per game in the worker: are sound moves and bad captures still wanted?
_game = None  # the engine starts afresh (empty hash) whenever this changes: once per game played, once per record in the final check


def _engine(kind: str) -> chess.engine.SimpleEngine:
    if kind not in _engines:
        e = chess.engine.SimpleEngine.popen_uci(find_engine())
        e.configure({"Threads": 1, "Hash": 32})
        _engines[kind] = e
    return _engines[kind]


def lines(board: chess.Board, depth: int, multipv: int) -> list[dict]:
    """Top lines for the side to move, scores from its point of view."""
    infos = _engine("analyst").analyse(board, chess.engine.Limit(depth=depth), multipv=multipv, game=_game)
    out = []
    for info in infos:
        if "score" not in info or not info.get("pv"):
            continue
        s = info["score"].pov(board.turn)
        out.append({"cp": s.score(), "mate": s.mate(), "pv": list(info["pv"]), "win": win_pct(s.score(), s.mate())})
    return out


def mates_in_one(board: chess.Board) -> list[chess.Move]:
    out = []
    for m in board.legal_moves:
        board.push(m)
        if board.is_checkmate():
            out.append(m)
        board.pop()
    return out


def only_move(ev: list[dict], gap: float) -> bool:
    """Is the best line clearly better than every alternative?"""
    if len(ev) < 2:
        return False  # a forced move is nothing to find
    best, second = ev[0], ev[1]
    if best["mate"] is not None and best["mate"] > 0:
        # A mate puzzle asks for the quickest mate, so another winning move is no problem, and
        # neither is a slower mate: the page tells the solver there is a quicker one. A second
        # move that mates just as fast would be a second answer.
        return not (second["mate"] is not None and 0 < second["mate"] <= best["mate"])
    return best["win"] >= 80 and (best["cp"] or 0) >= 200 and best["win"] - second["win"] >= gap


def play_out(board: chess.Board, start: list[chess.Move], pov: chess.Color, min_plies: int, max_plies: int = 10) -> tuple[list[chess.Move], int, bool]:
    """`start`, then the engine's own first choice at every step, until nothing forcing is left.

    A long engine line can only be trusted near its root, so the line is not read off one search:
    every move after `start` comes from a fresh search of the position it is played in. Returns
    (line, net material for `pov`, quiet). The explanation prints exactly this line and names exactly
    this gain, so the reader can count it on the board. `quiet` is False when the play has not calmed
    down within `max_plies`; the material then has the capture still hanging settled statically.
    """
    b = board.copy(stack=False)
    base = balance(b, pov)
    line: list[chess.Move] = []
    for mv in start:
        if mv not in b.legal_moves:
            return line, 0, False
        b.push(mv)
        line.append(mv)
    while True:
        if b.is_game_over():
            return line, balance(b, pov) - base, True
        ev = lines(b, LINE_DEPTH, 1)
        nxt = ev[0]["pv"][0] if ev else None
        if nxt is not None and len(line) >= min_plies and is_quiet(b, nxt) and not trapped(board, line, pov, ev[0]["pv"]):
            return line, balance(b, pov) - base, True
        if nxt is None or len(line) >= max_plies:
            break
        b.push(nxt)
        line.append(nxt)
    pending = best_capture_see(b)
    return line, balance(b, pov) - base + (pending if b.turn == pov else -pending), False


def trapped(board: chess.Board, line: list[chess.Move], pov: chess.Color, pv: list[chess.Move], within: int = 4) -> bool:
    """Is the piece that made `pov`'s last capture on `line` (played from `board`) taken within `within`
    plies of the engine's line `pv` from the end of it, without having moved? A knight that takes a rook
    in the corner and cannot get out is lost two moves on, with nothing captured in between: the play has
    not calmed down, whatever the next move is."""
    b = board.copy(stack=False)
    sq = None
    for mv in line:
        if b.turn == pov and b.is_capture(mv):
            sq = mv.to_square
        elif sq is not None and mv.from_square == sq:
            sq = None  # it moved on (or, if the other side moved from there, it was taken)
        elif sq is not None and mv.to_square == sq:
            sq = None
        b.push(mv)
    if sq is None or b.color_at(sq) != pov:
        return False
    for mv in pv[:within]:
        if mv not in b.legal_moves:
            return False
        if b.turn == pov and mv.from_square == sq:
            return False  # it gets out
        if b.turn != pov and mv.to_square == sq:
            return True
        b.push(mv)
    return False


def to_last_take(board: chess.Board, line: list[chess.Move], keep: int) -> list[chess.Move]:
    """`line` up to its last capture or promotion, and never shorter than `keep` moves. What comes after
    is best play too, but nothing more is won or lost in it: printing it only hides the point."""
    b = board.copy(stack=False)
    last = 0
    for i, mv in enumerate(line):
        if b.is_capture(mv) or mv.promotion:
            last = i + 1
        b.push(mv)
    return line[:max(keep, last)]


def refuted_take(board: chess.Board, line: list[chess.Move], pov: chess.Color, gain: int) -> tuple[str, str] | None | bool:
    """The printed line can end with `pov`'s piece standing where the other side can take it back, and so
    seem to give back what it claims, because the engine's reply was a quiet move: taking it loses more. Then the reader needs that too, or the line
    reads as a piece left hanging. Returns (the line after taking it, what `pov` wins in all from
    `board`), None when there is nothing to take, and False when taking it cannot be shown to fail
    (no quiet end, or `pov` comes out with less than `gain`, what the printed line wins): such a
    puzzle is left out."""
    end = board.copy(stack=False)
    for mv in line:
        end.push(mv)
    if end.turn == pov or end.is_game_over():
        return None
    last = line[-1]
    # Only a recapture that, counted on the board, takes back what the line claims: a pawn that takes a queen
    # and is taken back has still won a queen, and needs no word.
    grabs = [m for m in end.legal_moves if m.to_square == last.to_square and see(end, m) > 0 and gain - see(end, m) < 2]
    if not grabs:
        return None
    grab = max(grabs, key=lambda m: (see(end, m), VALUES[captured_piece_type(end, m)]))
    more, _, quiet = play_out(end, [grab], pov, 1)
    if not quiet:
        return False
    more = to_last_take(end, more, 1)
    full = line + more
    after = board.copy(stack=False)
    for mv in full:
        after.push(mv)
    if balance(after, pov) - balance(board, pov) < max(2, gain):
        return False
    return variation_san(end, more, len(more)), in_words(*haul(board, full, pov)) or "material"


def haul(board: chess.Board, line: list[chess.Move], pov: chess.Color) -> tuple[list[int], list[int], bool]:
    """What `pov` took and what it gave up along `line` (piece types), and whether a pawn was promoted on the way.
    A trade of like for like is left out: it is not part of the story."""
    took: list[int] = []
    lost: list[int] = []
    promoted = False
    b = board.copy(stack=False)
    for mv in line:
        victim = captured_piece_type(b, mv)
        if victim:
            (took if b.turn == pov else lost).append(victim)
        promoted = promoted or bool(mv.promotion)
        b.push(mv)
    for pt in list(took):
        if pt in lost:
            took.remove(pt)
            lost.remove(pt)
    return took, lost, promoted


def _men(pieces: list[int]) -> str:
    """[rook, pawn, pawn] -> "a rook and two pawns"."""
    parts = []
    for pt in sorted(set(pieces), key=lambda p: -VALUES[p]):
        n = pieces.count(pt)
        parts.append(f"a {NAMES[pt]}" if n == 1 else f"{'two' if n == 2 else 'three'} {NAMES[pt]}s")
    return " and ".join(parts)


def in_words(took: list[int], lost: list[int], promoted: bool = False) -> str | None:
    """"a knight", "a rook for a bishop", "a queen and a pawn for a rook". None when the exchange is too
    tangled to say in one breath (or a pawn was promoted): the text then says "material" and the line shows it."""
    if promoted or not took or len(took) > 3 or len(lost) > 3 or len(set(took)) > 2 or len(set(lost)) > 2:
        return None
    return _men(took) + (" for " + _men(lost) if lost else "")


def _line_motif(after: chess.Board, square: int, piece_type: int, mover: chess.Color) -> tuple[str, int, int] | None:
    """The pin or skewer `detect_motif` sees along the lines of the piece that just moved to `square`:
    its name, the square of the man in front and the square of the man behind."""
    for d in _slider_dirs(piece_type):
        hits = _ray(after, square, d)
        if len(hits) < 2:
            continue
        (sq1, p1), (sq2, p2) = hits
        if p1.color == mover or p2.color == mover:
            continue
        v1, v2 = VALUES[p1.piece_type], VALUES[p2.piece_type]
        if p2.piece_type == chess.KING and p1.piece_type != chess.PAWN:
            return "pin", sq1, sq2
        if p1.piece_type == chess.KING and v2 >= 3:
            return "skewer", sq1, sq2
        if v1 > v2 >= 3 and v1 > VALUES[piece_type]:
            return "skewer", sq1, sq2
        if v2 > v1 >= 3 and v2 > VALUES[piece_type] and not _defended(after, sq2, not mover):
            return "pin", sq1, sq2
    return None


def motif_pays(board: chess.Board, line: list[chess.Move], motif: str) -> bool:
    """A fork, pin or skewer is only called that when the line cashes it in the way the name says.

    Fork: the forking piece is not simply taken, and it is the piece that then takes one of the men it
    attacked, on the square where that man stood. Skewer: the same piece takes the man in front or the
    one behind it. Pin: the pinned man is taken where it stands (by anything), or the pinning piece takes
    the man behind it. That capture has to win by itself: the man taken is worth more than the piece
    taking it, or the line does not take back on that square. Anything else the line wins is a
    combination, not this idea.
    """
    if len(line) < 3:
        return False
    m1 = line[0]
    solver = board.turn
    piece_type = m1.promotion or board.piece_type_at(m1.from_square)
    b = board.copy(stack=False)
    b.push(m1)
    here = m1.to_square
    mine: set[int] = set()  # squares where that piece itself has to make the capture
    anyone: set[int] = set()  # squares where any capture counts
    if motif == "fork":
        mine = {t for t in b.attacks(here) if b.piece_at(t) is not None and b.color_at(t) != solver and _is_target(b, piece_type, t)}
    else:
        found = _line_motif(b, here, piece_type, solver)
        if found is None or found[0] != motif:
            return False
        _, front, behind = found
        if motif == "pin":
            anyone, mine = {front}, {behind}
        else:
            mine = {front, behind}
    rest = line[1:]
    for i, mv in enumerate(rest):
        if mv not in b.legal_moves:
            return False
        if b.turn != solver:
            if mv.to_square == here:
                return False  # the piece is simply taken
            mine.discard(mv.from_square)
            anyone.discard(mv.from_square)
        else:
            if b.is_capture(mv) and (mv.to_square in anyone or (mv.from_square == here and mv.to_square in mine)):
                # The cash-in has to win by itself: the man taken is worth more than the piece taking it, or
                # it is not taken back. A rook that takes a defended rook and is taken back has only traded,
                # and whatever the line wins then comes from something else.
                gained = VALUES[captured_piece_type(b, mv)] > VALUES[b.piece_type_at(mv.from_square)]
                retaken = i + 1 < len(rest) and rest[i + 1].to_square == mv.to_square
                return gained or not retaken
            if mv.from_square == here:
                return False  # it went somewhere else: whatever is won, it is not this idea
        b.push(mv)
    return False


def textbook_back_rank(mated: chess.Board) -> bool:
    """The mate taught under that name, and nothing looser: the king on its own back rank, checked along
    the rank by a rook or queen, with every square in front of it filled by its own men."""
    loser = mated.turn
    king = mated.king(loser)
    if king is None or chess.square_rank(king) != (0 if loser == chess.WHITE else 7):
        return False
    checkers = list(mated.checkers())
    if len(checkers) != 1 or mated.piece_type_at(checkers[0]) not in (chess.ROOK, chess.QUEEN) or chess.square_rank(checkers[0]) != chess.square_rank(king):
        return False
    ahead = chess.square_rank(king) + (1 if loser == chess.WHITE else -1)
    for f in range(max(0, chess.square_file(king) - 1), min(7, chess.square_file(king) + 1) + 1):
        p = mated.piece_at(chess.square(f, ahead))
        if p is None or p.color != loser:
            return False
    return True


def is_ladder(board: chess.Board, sol: list[chess.Move]) -> bool:
    """A mate that plays itself: every move of the solver is a check, and every one after the first takes
    the man that was put in the way."""
    b = board.copy(stack=False)
    for i, mv in enumerate(sol):
        if i % 2 == 0:
            if not b.gives_check(mv):
                return False
            if i and not (b.is_capture(mv) and mv.to_square == sol[i - 1].to_square):
                return False
        b.push(mv)
    return len(sol) > 1


def build_puzzle(pre: chess.Board, last: chess.Move, win_before: float | None, mating: bool = False, first: str | None = None) -> dict | None:
    """`pre` + `last` gives the puzzle position. Returns a verified puzzle or None.

    `mating` says a shallow look found a forced mate: mates are worth keeping even when the
    solver was already better, a material win only when the game was still open. The final
    check calls this again at its own depth with `win_before` None and `first`, the answer
    the candidate had: a candidate whose answer is no longer the one clear move is dropped.
    """
    board = pre.copy(stack=False)
    last_was_capture = pre.is_capture(last)
    board.push(last)
    solver = board.turn
    if board.is_game_over() or len(board.piece_map()) < 8:
        return None
    if not -4 <= balance(board, solver) <= (9 if mating else 4):
        return None
    if win_before is not None and win_before > (92 if mating else 70):
        return None

    ver = lines(board, VERIFY_DEPTH, 3)
    if not ver:
        return None
    best = ver[0]
    m1 = best["pv"][0]
    mate = best["mate"] if best["mate"] is not None and best["mate"] > 0 else None
    if mate is None and mating and (win_before is None or win_before > 70):
        return None
    if mate is not None and mate > 3:
        return None
    if mate == 1:
        first_accept = mates_in_one(board)
        if not 1 <= len(first_accept) <= 2:
            return None
        if m1 not in first_accept:
            m1 = first_accept[0]
    else:
        if not only_move(ver, 22):
            return None
        first_accept = [m1]
    if first is not None and first not in [m.uci() for m in first_accept]:
        return None
    # Taking back on the square where the opponent just captured is a recapture, not a tactic.
    if last_was_capture and m1.to_square == last.to_square and not mate:
        return None
    if win_before is None and not mate:
        # The page calls the losing move a mistake. At this depth it still has to be one.
        was = lines(pre, LINE_DEPTH, 1)
        if not was or was[0]["win"] - (100 - best["win"]) < 10:
            return None

    # Carry on for as long as the solver still has exactly one good move. The defender's reply is its
    # best one in the position it is played in (a fresh search), not whatever the first search guessed.
    sol, acc = [m1], [first_accept]
    b = board.copy(stack=False)
    b.push(m1)
    while len(acc) < MAX_SOLVER_MOVES and not b.is_game_over():
        rep = lines(b, LINE_DEPTH, 1)
        if not rep:
            break
        reply = rep[0]["pv"][0]
        b2 = b.copy(stack=False)
        b2.push(reply)
        if b2.is_game_over():
            break
        nxt = lines(b2, LINE_DEPTH, 2)
        if not nxt:
            break
        move = nxt[0]["pv"][0]
        if nxt[0]["mate"] == 1:
            step = mates_in_one(b2)
            if move not in step:
                break
        elif only_move(nxt, 18):
            step = [move]
        else:
            break
        sol += [reply, move]
        acc.append(step)
        b = b2
        b.push(move)

    line: list[chess.Move] = sol
    what, gain = None, 0
    if mate:
        if not b.is_checkmate() or len(acc) != mate:
            return None
    else:
        # What the move wins is counted on the line that gets printed, and only once the play has calmed
        # down: a line that never does is no puzzle a club player can check on the board.
        line, gain, quiet = play_out(board, sol, solver, max(2, len(sol)))
        if not quiet or gain < 2:
            return None
        line = to_last_take(board, line, len(sol))
        what = in_words(*haul(board, line, solver)) or "material"
        refuted = refuted_take(board, line, solver, gain)
        if refuted is False:
            return None

    # Theme: what the first move is, on the board, and only when the line bears it out.
    motif = detect_motif(board, m1)
    if motif in ("fork", "pin", "skewer") and not motif_pays(board, line, motif):
        # A rook that checks the king and then takes what stood behind it attacks two men, but the idea
        # that wins is the skewer. The line decides the name.
        motif = next((m for m in ("skewer", "pin") if m != motif and motif_pays(board, line, m)), None)
    if mate:
        theme = f"mate{mate}"
    elif board.is_capture(m1) and see(board, m1) >= 2:
        theme = "hanging"
    elif motif in ("fork", "pin", "skewer"):
        theme = motif
    elif motif in ("discovered_attack", "discovered_check"):
        theme = "discovered"
    else:
        theme = "combo"

    level = {"mate1": 1, "hanging": 1, "fork": 2, "pin": 2, "skewer": 2, "discovered": 3, "mate2": 3, "mate3": 4, "combo": 3}[theme]
    if theme == "hanging" and gain < 3:
        level += 1
    if mate and is_ladder(board, sol):
        level -= 1  # no harder to see than a mate one move shorter
    if not mate and len(acc) >= 3:
        level += 1
    if theme == "combo" and not board.is_capture(m1) and not board.gives_check(m1):
        level += 1
    level = max(1, min(5, level))

    label = move_label(board, m1)
    shown = variation_san(board, line, len(line))
    if mate:
        text = f"Checkmate in {mate}: {shown}." + (" A back-rank mate." if textbook_back_rank(b) else "")
    elif theme == "hanging":
        victim = NAMES[chess.PAWN if board.is_en_passant(m1) else board.piece_type_at(m1.to_square)]
        text = f"{label} wins {what}: the {victim} on {chess.square_name(m1.to_square)} was not properly defended." + (f" Line: {shown}." if len(line) > 1 else "")
    elif theme in ("fork", "pin", "skewer"):
        text = f"{label} is a {theme} that wins {what}: {shown}."
    elif theme == "discovered":
        text = f"{label} is a discovered attack that wins {what}: {shown}."
    else:
        text = f"{label} wins {what} by force: {shown}."
    if not mate and refuted:
        text += f" Taking back does not help: {refuted[0]} wins {refuted[1]} in all."
    rec = {
        "pre": pre.fen(),
        "last": last.uci(),
        "sol": [m.uci() for m in sol],
        "acc": [[m.uci() for m in step] for step in acc],
        "t": theme,
        "lv": level,
        "x": text,
        "_key": board.board_fen() + " " + m1.uci(),
    }
    if last_was_capture:
        rec["lc"] = 1
    return rec


def open_position(pre: chess.Board, win: float) -> bool:
    """Worth asking "safe or blunder?" about: the game is still open and there is a real choice."""
    return 25 <= win <= 80 and pre.fullmove_number > 6 and pre.legal_moves.count() >= 3


def sound_move(pre: chess.Board, move: chess.Move) -> dict | None:
    """`move` looked sound at scan depth. Keep it only if it still is at the verification depth, and best
    play after it costs the mover nothing: a sound sacrifice is no example of a safe move. The reply line
    that is shown runs until the position is quiet, so it never stops in the middle of an exchange.
    A move with no sensible alternative (the queen has to be taken back) is left out: "safe or blunder?"
    about the only move there is teaches nothing."""
    before = lines(pre, VERIFY_DEPTH, 3)
    after = pre.copy(stack=False)
    after.push(move)
    if after.is_game_over() or not before or not open_position(pre, before[0]["win"]):
        return None
    others = [ln for ln in before if ln["pv"][0] != move]
    if not others or before[0]["win"] - others[0]["win"] >= ONLY_SENSIBLE:
        return None
    reply = lines(after, VERIFY_DEPTH, 1)
    if not reply or before[0]["win"] - (100 - reply[0]["win"]) > 2:
        return None
    mover = pre.turn
    line, gain, quiet = play_out(pre, [move, reply[0]["pv"][0]], mover, 2, 7)
    if not quiet or gain < 0:
        return None
    rec = {"k": "s", "pre": pre.fen(), "mv": move.uci(), "re": [m.uci() for m in line[1:]],
           "x": f"{move_label(pre, move)} is sound. Best play from here is {variation_san(after, line[1:], 6)}, and you are no worse off than before.",
           "_key": pre.board_fen() + " " + move.uci()}
    if pre.is_capture(move):
        rec["c"] = 1
    if balance(pre, mover) < 0:
        rec["_behind"] = 1
    return rec


def bad_capture(pre: chess.Board, move: chess.Move) -> dict | None:
    """A capture that costs material once the exchange is over, shown by the engine's reply line."""
    before = lines(pre, VERIFY_DEPTH, 1)
    after = pre.copy(stack=False)
    after.push(move)
    if after.is_game_over() or not before or not open_position(pre, before[0]["win"]):
        return None
    reply = lines(after, VERIFY_DEPTH, 1)
    if not reply or before[0]["win"] - (100 - reply[0]["win"]) < 20:
        return None
    mover = pre.turn
    line, gain, quiet = play_out(pre, [move, reply[0]["pv"][0]], mover, 2, 6)  # a line short enough to follow
    if not quiet or gain > -2:
        return None
    took, lost, promoted = haul(pre, line, mover)
    side = "White" if mover == chess.WHITE else "Black"
    rec = {"k": "b", "pre": pre.fen(), "mv": move.uci(), "re": [m.uci() for m in line[1:]],
           "x": f"After {variation_san(after, line[1:], 5)} {side} has lost {in_words(lost, took, promoted) or 'material'}.",
           "_key": pre.board_fen() + " " + move.uci()}
    if balance(pre, mover) < 0:
        rec["_behind"] = 1
    return rec


def capture_kind(rec: dict) -> str:
    """What the move of a sound-move or bad-capture record looks like before any counting.

    "quiet": no capture. "down": the piece that takes is worth more than what it takes, which is only
    safe when the victim is not defended well enough; nearly every losing capture looks like this, so
    the sound ones of this kind are what makes the player count. "plain": an even trade, or a bigger
    piece taken. "down-back" and "take-back": the same two, by the side that is behind on material at
    that moment (most of those are recaptures)."""
    b = chess.Board(rec["pre"])
    mv = chess.Move.from_uci(rec["mv"])
    if not b.is_capture(mv):
        return "quiet"
    victim = chess.PAWN if b.is_en_passant(mv) else b.piece_type_at(mv.to_square)
    taker = b.piece_type_at(mv.from_square)
    behind = balance(b, b.turn) < 0
    if taker != chess.KING and VALUES[taker] > VALUES[victim]:
        return "down-back" if behind else "down"
    return "take-back" if behind else "plain"


def looks_risky(board: chess.Board, move: chess.Move) -> bool:
    """A sound move worth asking about: a capture, or one that leaves the moved piece attacked."""
    if board.is_castling(move):
        return False
    if board.is_capture(move):
        return True
    piece = board.piece_type_at(move.from_square)
    if piece in (chess.PAWN, chess.KING):
        return False
    b = board.copy(stack=False)
    b.push(move)
    return bool(b.attackers(b.turn, move.to_square))


def is_mating(ev: list[dict]) -> bool:
    return ev[0]["mate"] is not None and 0 < ev[0]["mate"] <= 3


def candidate(pre: chess.Board, move: chess.Move, mover_win: float, after_ev: list[dict], rng: random.Random) -> dict | None:
    """`move` was just tried from `pre`; `after_ev` is the reply side's view of the result.
    Returns a puzzle, or a bad-capture record when the losing move is a capture that makes no puzzle."""
    if mover_win - (100 - after_ev[0]["win"]) < 20:
        return None
    mating = is_mating(after_ev)
    pz = None
    if after_ev[0]["mate"] == 1 or only_move(after_ev, 22):
        # Plain "take the piece that was just put en prise" turns up constantly: keep a share of them.
        after = pre.copy(stack=False)
        after.push(move)
        reply = after_ev[0]["pv"][0]
        if mating or not (after.is_capture(reply) and see(after, reply) >= 2) or rng.random() <= 0.12:
            pz = build_puzzle(pre, move, 100 - mover_win, mating)
    if pz is None and _collect and pre.is_capture(move) and not mating:
        return bad_capture(pre, move)
    return pz


def tempting_mistakes(board: chess.Board, ev: list[dict], rng: random.Random) -> list[dict]:
    """Puzzles from moves the side to move could plausibly play here that turn out to lose."""
    mover_win = ev[0]["win"]
    legal = list(board.legal_moves)
    if not 8 <= mover_win <= 75 or len(legal) < 5:
        return []
    # Every move the way a weak player sees it: two plies deep, so a move that drops a piece to a
    # direct capture looks bad, while one that walks into a fork, a pin or a mate still looks fine.
    shallow = lines(board, 2, len(legal))
    if not shallow or shallow[0]["cp"] is None:
        return []
    sound = {l["pv"][0] for l in ev}
    plausible = [l["pv"][0] for l in shallow if l["cp"] is not None and shallow[0]["cp"] - l["cp"] <= 120 and l["pv"][0] not in sound]
    other = [m for m in legal if m not in plausible and m not in sound]
    tries = rng.sample(plausible, min(6, len(plausible))) + rng.sample(other, min(1, len(other)))
    out = []
    for m in tries:
        b = board.copy(stack=False)
        b.push(m)
        if b.is_game_over():
            continue
        # A club player's tactics are shallow ones: a move that still looks fine this deep is not searched further.
        quick = lines(b, QUICK_DEPTH, 1)
        if not quick or mover_win - (100 - quick[0]["win"]) < 12:
            continue
        e2 = lines(b, SCAN_DEPTH, 2)
        if not e2:
            continue
        pz = candidate(board, m, mover_win, e2, rng)
        if pz:
            out.append(pz)
    return out


def file_records(found: list[dict], ply: int, puzzles: list[dict], bad: list[dict], last_at: dict) -> None:
    """One puzzle per idea per game: the same first move a few plies later is the same puzzle again."""
    for rec in found:
        if rec.get("k") == "b":
            bad.append(rec)
            continue
        first = rec["sol"][0]
        if first in last_at and ply - last_at[first] <= 8:
            continue
        last_at[first] = ply
        puzzles.append(rec)


def play_game(job: tuple[int, bool]) -> dict:
    """One self-play game. `job` is (seed, also collect sound moves and bad captures)."""
    global _collect, _game
    seed, collect = job
    _collect = collect
    _game = seed
    rng = random.Random(seed)
    player = _engine("player")
    board = chess.Board()
    book = rng.choice(BOOK).split()
    for san in book[: rng.randint(4, len(book))]:
        board.push_san(san)

    def style() -> dict:
        return {"skill": rng.randint(0, 7), "depth": rng.randint(3, 8), "wild": rng.uniform(0.02, 0.09)}

    styles = {chess.WHITE: style(), chess.BLACK: style()}
    puzzles, safe, bad = [], [], []
    last_at: dict[str, int] = {}
    prev = None  # (board before the last move, the move, win% its mover had before playing it)
    lopsided = 0
    ply = 0
    while not board.is_game_over(claim_draw=True) and board.fullmove_number <= 70:
        ev = lines(board, SCAN_DEPTH, 2)
        if not ev:
            break
        ply += 1
        mover_win = ev[0]["win"]
        if prev is not None:
            pre, last, last_mover_win = prev
            lost = last_mover_win - (100 - mover_win)
            pz = candidate(pre, last, last_mover_win, ev, rng)
            if pz:
                file_records([pz], ply, puzzles, bad, last_at)
            elif collect and lost <= 2 and open_position(pre, last_mover_win) and len(safe) < 6:
                # Captures and pieces left attacked are the ones worth asking about; quiet moves are
                # kept too, so that the drill's sound moves are not all captures.
                risky = looks_risky(pre, last)
                if rng.random() < (0.5 if pre.is_capture(last) else 0.4 if risky else 0.15):
                    rec = sound_move(pre, last)
                    if rec:
                        safe.append(rec)
        file_records(tempting_mistakes(board, ev, rng), ply, puzzles, bad, last_at)
        lopsided = lopsided + 1 if abs(ev[0]["cp"] if ev[0]["cp"] is not None else 2000) >= 900 else 0
        if lopsided >= 6:
            break
        st = styles[board.turn]
        if board.fullmove_number > 5 and rng.random() < st["wild"]:
            move = rng.choice(list(board.legal_moves))
        else:
            move = player.play(board, chess.engine.Limit(depth=st["depth"]), options={"Skill Level": st["skill"]}, game=seed).move
        prev = (board.copy(stack=False), move, mover_win)
        board.push(move)
    return {"puzzles": puzzles, "safe": safe, "bad": bad}


def record_id(rec: dict) -> str:
    """An id that belongs to the position, not to its place in the file.

    The app keys a player's puzzle history by this id, so it has to survive a rebuild of the pack: the same
    position gets the same id whatever else is mined around it.
    """
    if rec.get("k") in ("s", "b"):
        return ("sf" if rec["k"] == "s" else "bc") + hashlib.sha1(f"{rec['pre']}|{rec['mv']}".encode()).hexdigest()[:8]
    return "pk" + hashlib.sha1(f"{rec['pre']}|{rec['last']}|{rec['sol'][0]}".encode()).hexdigest()[:8]


def dump(path: Path, records: list[dict]) -> None:
    ids = [r["id"] for r in records]
    assert len(set(ids)) == len(ids), "two pack records share an id"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in records) + "\n]\n")


def keep_candidates(path: Path, args, games: int, found: dict, sound: dict, losing: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"seed": args.seed, "games": games, "puzzles": list(found.values()),
                               "sound": list(sound.values()), "bad": list(losing.values())}, separators=(",", ":")))
    tmp.replace(path)


def _final_init() -> None:
    global VERIFY_DEPTH, LINE_DEPTH
    VERIFY_DEPTH, LINE_DEPTH = FINAL_DEPTH, FINAL_LINE_DEPTH


def final_check(job: tuple[str, dict]) -> dict | None:
    """One candidate, built again from nothing at the final depth. None when it does not hold up."""
    global _game
    kind, rec = job
    _game = rec["_key"]  # a fresh engine state for every record: the result does not depend on what was checked before
    pre = chess.Board(rec["pre"])
    if kind == "p":
        return build_puzzle(pre, chess.Move.from_uci(rec["last"]), None, rec["t"].startswith("mate"), rec["sol"][0])
    move = chess.Move.from_uci(rec["mv"])
    return sound_move(pre, move) if kind == "s" else bad_capture(pre, move)


def earlier_pack(path: Path) -> dict[str, list[dict]]:
    """The records of the pack that is being replaced, as candidates for the new one. They are tried
    first: one that still holds up is built from the same position and answer, so it keeps its id, and
    the player keeps what they did with it."""
    out: dict[str, list[dict]] = {"p": [], "s": [], "b": []}
    if not path.exists():
        return out
    for r in json.loads(path.read_text()):
        pre = chess.Board(r["pre"])
        if r.get("k") in ("s", "b"):
            r["_key"] = pre.board_fen() + " " + r["mv"]
            out[r["k"]].append(r)
        else:
            pre.push(chess.Move.from_uci(r["last"]))
            r["_key"] = pre.board_fen() + " " + r["sol"][0]
            out["p"].append(r)
    return out


def _squares(fen: str) -> str:
    out = ""
    for ch in fen.split(" ")[0]:
        out += "." * int(ch) if ch.isdigit() else "" if ch == "/" else ch
    return out


def idea(fen: str, uci: str, first: str | None = None) -> str:
    """What a move is, for telling lookalikes apart: the piece and the square it goes to ("R@a8", "q@g2"),
    not the square it comes from, so the same mate with the rook starting elsewhere is the same idea.
    `first` is a move played before it (a puzzle's `last`)."""
    b = chess.Board(fen)
    if first:
        b.push(chess.Move.from_uci(first))
    mv = chess.Move.from_uci(uci)
    piece = b.piece_at(mv.from_square)
    return (piece.symbol() if piece else "?") + "@" + chess.square_name(mv.to_square) + (chess.piece_symbol(mv.promotion) if mv.promotion else "")


def without_lookalikes(records: list[dict], move_of, seen: dict[str, list[str]], within: int = 12) -> list[dict]:
    """The same trap from the same opening turns up in game after game with a pawn moved here or there.
    One of each is enough: a record is left out when an earlier one has the same idea (`idea`: the same
    piece to the same square) in a position that differs on at most `within` squares. `seen` carries
    the earlier ones across calls."""
    out = []
    for r in records:
        sq, mv = _squares(r["pre"]), move_of(r)
        if any(sum(a != b for a, b in zip(sq, other)) <= within for other in seen.get(mv, [])):
            continue
        seen.setdefault(mv, []).append(sq)
        out.append(r)
    return out


def confirm(pool, kind: str, queues: dict[str, list[dict]], quota: dict[str, int], group_of) -> dict[str, list[dict]]:
    """Put candidates through the final check, group by group in the order given, until every group has
    its quota or has run dry. A record counts for the group its checked form belongs to (a fork may
    come back as a combination); when that group is full it is left out."""
    kept: dict[str, list[dict]] = {g: [] for g in quota}
    at = {g: 0 for g in queues}
    tried = 0
    while True:
        batch: list[dict] = []
        for g in queues:
            need = quota.get(g, 0) - len(kept.get(g, []))
            if need <= 0:
                continue
            take = queues[g][at[g]: at[g] + need + need // 4 + 2]
            at[g] += len(take)
            batch += take
        if not batch:
            return kept
        for new in pool.imap(final_check, [(kind, r) for r in batch]):
            tried += 1
            if new is None:
                continue
            g = group_of(new)
            if g in kept and len(kept[g]) < quota[g]:
                kept[g].append(new)
        print(f"  final check ({kind}): {tried} tried, kept " + ", ".join(f"{g} {len(v)}/{quota[g]}" for g, v in kept.items()), file=sys.stderr, flush=True)


def build_pack(found: dict, sound: dict, losing: dict, args) -> str:
    """Choose from everything the games turned up, check each choice again at the final depth, write the file."""
    rng = random.Random(args.seed)

    def shuffled(records: dict) -> list[dict]:
        items = [dict(records[key]) for key in sorted(records)]
        rng.shuffle(items)
        return items

    old = earlier_pack(Path(args.keep) if args.keep else Path(args.out))

    def queue(kind: str, records: dict) -> list[dict]:
        """The earlier pack's records first, then everything else in a shuffled order."""
        first = old[kind]
        have = {r["_key"] for r in first}
        return first + [r for r in shuffled(records) if r["_key"] not in have]

    behind = lambda r: balance(chess.Board(r["pre"]), chess.Board(r["pre"]).turn) < 0  # noqa: E731
    with mp.Pool(args.workers, initializer=_final_init) as pool:
        seen: dict[str, list[str]] = {}
        every = without_lookalikes(queue("p", found), lambda r: idea(r["pre"], r["sol"][0], r["last"]), seen)
        by_theme = confirm(pool, "p", {t: [p for p in every if p["t"] == t] for t in THEMES}, {t: args.per_theme for t in THEMES}, lambda r: r["t"])

        # Sound moves: captures and quiet moves. Two rules of thumb would answer the captures without a look
        # at the board unless the choice works against them.
        # "A bigger piece takes a smaller one, so it loses": true of nearly every losing capture. The sound
        # captures of that kind ("down") are rare, so they are all taken and the others are rationed by them.
        # "I am behind on material, so taking back is safe": true of most captures in a real game. Captures
        # by the side that is behind are held to about a third on the sound side, and the losing captures
        # get the same share.
        seen = {}
        safe_all = without_lookalikes(queue("s", sound), lambda r: idea(r["pre"], r["mv"]), seen)
        kinds: dict[str, list[dict]] = {k: [] for k in ("down", "down-back", "plain", "take-back", "quiet")}
        for r in safe_all:
            kinds[capture_kind(r)].append(r)
        caps = args.safe // 2
        safe = confirm(pool, "s", {k: kinds[k] for k in ("down", "quiet")}, {"down": caps // 3, "quiet": args.safe - caps}, capture_kind)
        n = max(len(safe["down"]), 10)
        safe.update(confirm(pool, "s", {k: kinds[k] for k in ("down-back", "plain", "take-back")}, {"down-back": n, "plain": 2 * n, "take-back": n // 2}, capture_kind))

        seen = {}
        bad_all = without_lookalikes(queue("b", losing), lambda r: idea(r["pre"], r["mv"]), seen)
        groups = {"take-back": [r for r in bad_all if behind(r)], "capture": [r for r in bad_all if not behind(r)]}
        taken = [r for k in ("down", "down-back", "plain", "take-back") for r in safe[k]]
        back = round(args.bad * sum(1 for r in taken if r.get("_behind")) / len(taken)) if taken else args.bad // 4
        bad = confirm(pool, "b", groups, {"take-back": back, "capture": args.bad - back}, lambda r: "take-back" if r.get("_behind") else "capture")

    out = [p for t in THEMES for p in by_theme[t]]
    out.sort(key=lambda p: (p["lv"], THEMES.index(p["t"]), p["pre"]))
    rest = safe["down"] + safe["down-back"] + safe["plain"] + safe["take-back"] + safe["quiet"] + bad["capture"] + bad["take-back"]
    for r in out + rest:
        r["id"] = record_id(r)
    records = [{k: p[k] for k in ("id", "pre", "last", "sol", "acc", "t", "lv", "x", "lc") if k in p} for p in out]
    records += [{k: s[k] for k in ("id", "k", "pre", "mv", "re", "x", "c") if k in s} for s in rest]
    path = Path(args.out)
    dump(path, records)
    counts = {t: len(by_theme[t]) for t in THEMES}
    was = {r["id"] for kind in old.values() for r in kind}
    return (f"{path}: {len(out)} puzzles {counts} ({sum(1 for p in out if p.get('lc'))} start from a capture), "
            f"sound moves { {g: len(v) for g, v in safe.items()} }, bad captures { {g: len(v) for g, v in bad.items()} }; "
            f"{sum(1 for r in records if r['id'] in was)} of the earlier pack's {len(was)} records are still in it")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--games", type=int, default=1600)
    ap.add_argument("--workers", type=int, default=max(1, (mp.cpu_count() or 2) - 1))
    ap.add_argument("--seed", type=int, default=20261209)
    ap.add_argument("--per-theme", type=int, default=90, help="most puzzles kept per theme")
    ap.add_argument("--safe", type=int, default=300, help="most sound-move records kept")
    ap.add_argument("--bad", type=int, default=160, help="most bad-capture records kept")
    ap.add_argument("--safe-games", type=int, default=300, help="sound moves and bad captures are collected from the first N games only (they are plentiful)")
    ap.add_argument("--out", default=str(ROOT / "docs" / "data" / "pack.json"))
    ap.add_argument("--candidates", default=str(ROOT / "tools" / ".pack_candidates.json"),
                    help="everything the games turned up is kept here, so that the choice and the final check can be redone without playing the games again")
    ap.add_argument("--keep", default=None,
                    help="the pack that is being replaced (default: the --out file): its records are tried first, so that a puzzle the player has met keeps its id and its history")
    ap.add_argument("--mine-only", action="store_true", help="play the games and write the candidates file; build no pack")
    ap.add_argument("--select-only", action="store_true", help="play no games: choose and check from the candidates file")
    ap.add_argument("--reid", action="store_true", help="mine nothing: give the records of the existing pack their content-derived ids")
    args = ap.parse_args()

    if args.reid:
        path = Path(args.out)
        records = json.loads(path.read_text())
        for r in records:
            r["id"] = record_id(r)
        dump(path, records)
        print(f"{path}: {len(records)} records re-identified", file=sys.stderr)
        return 0

    found: dict[str, dict] = {}
    sound: dict[str, dict] = {}
    losing: dict[str, dict] = {}
    if args.select_only:
        kept = json.loads(Path(args.candidates).read_text())
        found = {p["_key"]: p for p in kept["puzzles"]}
        sound = {s["_key"]: s for s in kept["sound"]}
        losing = {s["_key"]: s for s in kept["bad"]}
        print(f"{args.candidates}: {kept['games']} games, {len(found)} puzzles, {len(sound)} sound moves, {len(losing)} bad captures", file=sys.stderr)
    else:
        for line in BOOK:  # a typo in the book should fail loudly, not shrink the pack
            b = chess.Board()
            for san in line.split():
                b.push_san(san)
        t0 = time.time()
        with mp.Pool(args.workers) as pool:
            jobs = [(args.seed + i, i < args.safe_games) for i in range(args.games)]
            # imap, not imap_unordered: the pack must not depend on which worker finished first.
            for n, res in enumerate(pool.imap(play_game, jobs), 1):
                for p in res["puzzles"]:
                    found.setdefault(p["_key"], p)
                for s in res["safe"]:
                    sound.setdefault(s["_key"], s)
                for s in res["bad"]:
                    losing.setdefault(s["_key"], s)
                if n % 20 == 0 or n == args.games:
                    keep_candidates(Path(args.candidates), args, n, found, sound, losing)
                    print(f"{n}/{args.games} games, {time.time() - t0:.0f}s: {len(found)} puzzles, {len(sound)} sound moves, {len(losing)} bad captures", file=sys.stderr, flush=True)
    if args.mine_only:
        return 0

    print("wrote " + build_pack(found, sound, losing, args), file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
