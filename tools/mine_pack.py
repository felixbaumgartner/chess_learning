#!/usr/bin/env python3
"""Mine the built-in tactics pack (docs/data/pack.json) from engine self-play.

The app needs drill material on day one, before the player has uploaded a game. Nothing in
the pack is written by hand: weakened Stockfish plays club-level games against itself from
common openings. At each position the miner looks at the move that was played and at a few
other moves a club player might choose there (moves a very shallow search thinks are fine).
Whenever such a move loses and exactly one reply clearly punishes it, that is a puzzle. Each
is re-checked at a higher depth before it is kept, and the wording comes from the same board
facts the game review uses.

Three kinds of record come out, in one JSON array (one record per line):

  puzzle       {"id", "pre", "last", "sol", "acc", "t", "lv", "x"}  (+ "lc": 1 when `last` is a capture)
               `pre` is the position before the losing move `last`; the solver moves in the
               position after it. `sol` is the main line (solver, reply, solver, ...), `acc`
               the accepted moves at each solver step, `t` the theme, `lv` a difficulty step
               1-5 (a heuristic, not a measured rating), `x` the explanation.
  sound move   {"id", "k": "s", "pre", "mv", "re", "x"}  (+ "c": 1 for a capture)
               a move that is sound at the verification depth, in an open position with a
               real choice, and after which the engine's reply `re` wins no material.
  bad capture  {"id", "k": "b", "pre", "mv", "re", "x"}
               a capture that loses material to the reply line `re`. Puzzles rarely start
               from one (taking back is not a tactic), so "safe or blunder?" gets them here.

"Safe or blunder?" mixes the sound moves with the losing ones (the puzzles' `last` moves and
the bad captures), half captures on each side, so that "a capture is safe" is no shortcut.

Usage:  .venv/bin/python tools/mine_pack.py --games 2000 --workers 3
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

from chesscoach.analyze import _points, move_label  # noqa: E402
from chesscoach.chessutil import NAMES, balance, best_capture_see, detect_motif, is_quiet, see, variation_san  # noqa: E402
from chesscoach.engine import find_engine, win_pct  # noqa: E402

QUICK_DEPTH = 7  # a first look at each tempting move: only the ones that already look bad get a real search
SCAN_DEPTH = 12  # every position of every game
LINE_DEPTH = 14  # replies and follow-up moves of a candidate
VERIFY_DEPTH = 16  # the final check a puzzle must pass
MAX_SOLVER_MOVES = 3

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


def _engine(kind: str) -> chess.engine.SimpleEngine:
    if kind not in _engines:
        e = chess.engine.SimpleEngine.popen_uci(find_engine())
        e.configure({"Threads": 1, "Hash": 32})
        _engines[kind] = e
    return _engines[kind]


def lines(board: chess.Board, depth: int, multipv: int) -> list[dict]:
    """Top lines for the side to move, scores from its point of view."""
    infos = _engine("analyst").analyse(board, chess.engine.Limit(depth=depth), multipv=multipv)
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
        # The puzzle asks for "the forced checkmate", so another winning move is no problem;
        # a second forced mate would be.
        return not (second["mate"] is not None and second["mate"] > 0)
    return best["win"] >= 80 and (best["cp"] or 0) >= 200 and best["win"] - second["win"] >= gap


def settle(board: chess.Board, moves: list[chess.Move], pov: chess.Color, min_plies: int, max_plies: int = 10) -> tuple[int, int, bool]:
    """Where the forcing play started by `moves` has calmed down, and what it won for `pov`.

    Returns (plies, net material, quiet). `plies` is the first quiet position at or after `min_plies`;
    the explanation prints the line exactly that far and names exactly that gain, so the reader can
    count it on the board. When the line never calms down within `max_plies`, `quiet` is False and
    the material is the balance at its end with the capture still hanging settled statically.
    """
    b = board.copy(stack=False)
    start = balance(b, pov)
    played = 0
    for i, mv in enumerate(moves[:max_plies]):
        if mv not in b.legal_moves:
            break
        b.push(mv)
        played += 1
        if b.is_game_over():
            return played, balance(b, pov) - start, True
        nxt = moves[i + 1] if i + 1 < len(moves) else None
        if played >= min_plies and is_quiet(b, nxt):
            return played, balance(b, pov) - start, True
    pending = best_capture_see(b) if played else 0
    return played, balance(b, pov) - start + (pending if b.turn == pov else -pending), False


def motif_pays(board: chess.Board, pv: list[chess.Move]) -> bool:
    """A fork, pin or skewer is only called that when the line cashes it in: the piece that makes it is
    not simply taken, and one of the pieces it attacks (or the one behind it) is won afterwards."""
    if len(pv) < 3:
        return False
    m1 = pv[0]
    b = board.copy(stack=False)
    b.push(m1)
    targets = {sq for sq in b.attacks(m1.to_square) if b.piece_at(sq) is not None and b.color_at(sq) != board.turn}
    if pv[1] not in b.legal_moves or pv[1].to_square == m1.to_square:
        return False
    b.push(pv[1])
    for k in range(2, min(len(pv), 7), 2):
        mv = pv[k]
        if mv not in b.legal_moves:
            return False
        if b.is_capture(mv) and (mv.from_square == m1.to_square or mv.to_square in targets):
            return True
        b.push(mv)
        if k + 1 >= len(pv) or pv[k + 1] not in b.legal_moves:
            return False
        b.push(pv[k + 1])
    return False


def build_puzzle(pre: chess.Board, last: chess.Move, win_before: float, mating: bool = False) -> dict | None:
    """`pre` + `last` gives the puzzle position. Returns a verified puzzle or None.

    `mating` says a shallow look found a forced mate: mates are worth keeping even when the
    solver was already better, a material win only when the game was still open.
    """
    board = pre.copy(stack=False)
    last_was_capture = pre.is_capture(last)
    board.push(last)
    solver = board.turn
    if board.is_game_over() or len(board.piece_map()) < 8:
        return None
    if win_before > (92 if mating else 70) or not -4 <= balance(board, solver) <= (9 if mating else 4):
        return None

    ver = lines(board, VERIFY_DEPTH, 3)
    if not ver:
        return None
    best = ver[0]
    pv = best["pv"]
    m1 = pv[0]
    mate = best["mate"] if best["mate"] is not None and best["mate"] > 0 else None
    if mate is None and (mating and win_before > 70):
        return None
    if mate is not None and mate > 3:
        return None
    if mate == 1:
        first_accept = mates_in_one(board)
        if not 1 <= len(first_accept) <= 2:
            return None
        if m1 not in first_accept:
            m1, pv = first_accept[0], [first_accept[0]]
    else:
        if not only_move(ver, 22):
            return None
        first_accept = [m1]
    # Taking back on the square where the opponent just captured is a recapture, not a tactic.
    if last_was_capture and m1.to_square == last.to_square and not mate:
        return None

    # Follow the engine's line for as long as the solver still has exactly one good move.
    sol, acc = [m1], [first_accept]
    b = board.copy(stack=False)
    b.push(m1)
    k = 1
    while len(acc) < MAX_SOLVER_MOVES and not b.is_game_over() and k + 1 < len(pv):
        reply, move = pv[k], pv[k + 1]
        if reply not in b.legal_moves:
            break
        b2 = b.copy(stack=False)
        b2.push(reply)
        if b2.is_game_over() or move not in b2.legal_moves:
            break
        nxt = lines(b2, LINE_DEPTH, 2)
        if not nxt:
            break
        if nxt[0]["mate"] == 1:
            step = mates_in_one(b2)
            if move not in step:
                break
        elif only_move(nxt, 18) and nxt[0]["pv"][0] == move:
            step = [move]
        else:
            break
        sol += [reply, move]
        acc.append(step)
        b = b2
        b.push(move)
        k += 2

    shown, quiet = 0, True
    if mate:
        if not b.is_checkmate() or len(acc) != mate:
            return None
        gain = 0
    else:
        # The gain is counted on the plies that get printed, no further.
        shown, gain, quiet = settle(board, pv, solver, max(2, len(sol)))
        if gain < 2:
            return None

    # Theme: what the first move is, on the board, and only when the line bears it out.
    motif = detect_motif(board, m1)
    if motif in ("fork", "pin", "skewer") and not motif_pays(board, pv):
        motif = None
    back_rank = False
    if mate:
        theme = f"mate{mate}"
        before_last = board.copy(stack=False)
        for mv in sol[:-1]:
            before_last.push(mv)
        back_rank = detect_motif(before_last, sol[-1]) == "back_rank_mate"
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
    if not mate and len(acc) >= 3:
        level += 1
    if theme == "combo" and not board.is_capture(m1) and not board.gives_check(m1):
        level += 1
    level = max(1, min(5, level))

    label = move_label(board, m1)
    if mate:
        text = f"Checkmate in {mate}: {variation_san(board, sol, 8)}." + (" A back-rank mate." if back_rank else "")
    else:
        line = variation_san(board, pv, shown)
        wins = f"wins {_points(gain)}" if quiet else "wins material"
        if theme == "hanging":
            victim = NAMES[chess.PAWN if board.is_en_passant(m1) else board.piece_type_at(m1.to_square)]
            text = f"{label} wins material: the {victim} on {chess.square_name(m1.to_square)} was not properly defended. Line: {line}."
        elif theme in ("fork", "pin", "skewer"):
            text = f"{label} is a {theme} that {wins}: {line}."
        elif theme == "discovered":
            text = f"{label} is a discovered attack that {wins}: {line}."
        else:
            text = f"{label} {wins} by force: {line}."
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
    """`move` looked sound at scan depth. Keep it only if it still is at the verification depth, and the
    engine's reply wins no material: a sound sacrifice is no example of a safe move."""
    before = lines(pre, VERIFY_DEPTH, 1)
    after = pre.copy(stack=False)
    after.push(move)
    if after.is_game_over() or not before or not open_position(pre, before[0]["win"]):
        return None
    reply = lines(after, VERIFY_DEPTH, 1)
    if not reply or before[0]["win"] - (100 - reply[0]["win"]) > 2:
        return None
    mover = pre.turn
    pv = reply[0]["pv"]
    quoted = pv[:3]
    if settle(pre, [move] + quoted, mover, 1 + len(quoted))[1] < 0 or settle(pre, [move] + pv, mover, 2)[1] < 0:
        return None
    rec = {"k": "s", "pre": pre.fen(), "mv": move.uci(), "re": [m.uci() for m in quoted],
           "x": f"{move_label(pre, move)} is sound. The engine's best reply is {variation_san(after, quoted, 3)}, and you are no worse off than before.",
           "_key": pre.board_fen() + " " + move.uci()}
    if pre.is_capture(move):
        rec["c"] = 1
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
    pv = reply[0]["pv"]
    shown, gain, quiet = settle(pre, [move] + pv, mover, 2)
    if not quiet or gain > -2 or not 2 <= shown <= 6:  # a line short enough to follow
        return None
    side = "White" if mover == chess.WHITE else "Black"
    return {"k": "b", "pre": pre.fen(), "mv": move.uci(), "re": [m.uci() for m in pv[: shown - 1]],
            "x": f"After {variation_san(after, pv, shown - 1)} {side} has lost {_points(gain)}.",
            "_key": pre.board_fen() + " " + move.uci()}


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
    global _collect
    seed, collect = job
    _collect = collect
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
            move = player.play(board, chess.engine.Limit(depth=st["depth"]), options={"Skill Level": st["skill"]}).move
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


def write_pack(found: dict, sound: dict, losing: dict, args) -> str:
    rng = random.Random(args.seed)
    by_theme: dict[str, list[dict]] = {t: [] for t in THEMES}
    for key in sorted(found):
        by_theme[found[key]["t"]].append(dict(found[key]))
    out = []
    for t in THEMES:
        items = by_theme[t]
        rng.shuffle(items)
        out += items[: args.per_theme]
    out.sort(key=lambda p: (p["lv"], THEMES.index(p["t"]), p["pre"]))
    for p in out:
        p["id"] = record_id(p)
    # Sound moves: half captures, half quiet moves, as far as the supply goes.
    safe = [dict(sound[key]) for key in sorted(sound)]
    rng.shuffle(safe)
    caps, quiet = [s for s in safe if s.get("c")], [s for s in safe if not s.get("c")]
    n_caps = min(len(caps), args.safe // 2)
    n_quiet = min(len(quiet), args.safe - n_caps)
    safe = caps[: min(len(caps), args.safe - n_quiet)] + quiet[:n_quiet]
    bad = [dict(losing[key]) for key in sorted(losing)]
    rng.shuffle(bad)
    bad = bad[: args.bad]
    for s in safe + bad:
        s["id"] = record_id(s)
    records = [{k: p[k] for k in ("id", "pre", "last", "sol", "acc", "t", "lv", "x", "lc") if k in p} for p in out]
    records += [{k: s[k] for k in ("id", "k", "pre", "mv", "re", "x", "c") if k in s} for s in safe + bad]
    path = Path(args.out)
    dump(path, records)
    counts = {t: sum(1 for p in out if p["t"] == t) for t in THEMES}
    return (f"{path}: {len(out)} puzzles {counts} ({sum(1 for p in out if p.get('lc'))} start from a capture), "
            f"{len(safe)} sound moves ({sum(1 for s in safe if s.get('c'))} captures), {len(bad)} bad captures")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--games", type=int, default=600)
    ap.add_argument("--workers", type=int, default=max(1, (mp.cpu_count() or 2) - 1))
    ap.add_argument("--seed", type=int, default=20261209)
    ap.add_argument("--per-theme", type=int, default=90, help="most puzzles kept per theme")
    ap.add_argument("--safe", type=int, default=300, help="most sound-move records kept")
    ap.add_argument("--bad", type=int, default=160, help="most bad-capture records kept")
    ap.add_argument("--safe-games", type=int, default=300, help="sound moves and bad captures are collected from the first N games only (they are plentiful)")
    ap.add_argument("--out", default=str(ROOT / "docs" / "data" / "pack.json"))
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

    for line in BOOK:  # a typo in the book should fail loudly, not shrink the pack
        b = chess.Board()
        for san in line.split():
            b.push_san(san)

    t0 = time.time()
    found: dict[str, dict] = {}
    sound: dict[str, dict] = {}
    losing: dict[str, dict] = {}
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
                print(f"{n}/{args.games} games, {time.time() - t0:.0f}s, " + write_pack(found, sound, losing, args), file=sys.stderr, flush=True)

    print("wrote " + write_pack(found, sound, losing, args), file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
