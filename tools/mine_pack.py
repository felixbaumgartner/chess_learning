#!/usr/bin/env python3
"""Mine the built-in tactics pack (docs/data/pack.json) from engine self-play.

The app needs drill material on day one, before the player has uploaded a game. Nothing in
the pack is written by hand: weakened Stockfish plays club-level games against itself from
common openings. At each position the miner looks at the move that was played and at a few
other moves a club player might choose there (moves a very shallow search thinks are fine).
Whenever such a move loses and exactly one reply clearly punishes it, that is a puzzle. Each
is re-checked at a higher depth before it is kept, and the wording comes from the same board
facts the game review uses.

Two kinds of record come out, in one JSON array (one record per line):

  puzzle      {"id", "pre", "last", "sol", "acc", "t", "lv", "x"}
              `pre` is the position before the losing move `last`; the solver moves in the
              position after it. `sol` is the main line (solver, reply, solver, ...), `acc`
              the accepted moves at each solver step, `t` the theme, `lv` a difficulty step
              1-5 (a heuristic, not a measured rating), `x` the explanation.
  safe move   {"id", "k": "s", "pre", "mv", "x"}
              a move that looks risky (a capture, or a piece left where it can be taken)
              but is sound. The "safe or blunder?" drill mixes these with the puzzles'
              losing moves.

Usage:  .venv/bin/python tools/mine_pack.py --games 600 --workers 4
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
from chesscoach.chessutil import NAMES, balance, detect_motif, line_material, see, variation_san  # noqa: E402
from chesscoach.engine import find_engine, win_pct  # noqa: E402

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

    if mate:
        if not b.is_checkmate() or len(acc) != mate:
            return None
        gain = 0
    else:
        gain = line_material(board, pv, solver)
        if gain < 2:
            return None

    # Theme: what the first move is, on the board.
    motif = detect_motif(board, m1)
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
        line = variation_san(board, pv, max(6, len(sol) + 1))
        if theme == "hanging":
            victim = NAMES[chess.PAWN if board.is_en_passant(m1) else board.piece_type_at(m1.to_square)]
            text = f"{label} wins material: the {victim} on {chess.square_name(m1.to_square)} was not properly defended. Line: {line}."
        elif theme in ("fork", "pin", "skewer"):
            text = f"{label} is a {theme} that wins {_points(gain)}: {line}."
        elif theme == "discovered":
            text = f"{label} is a discovered attack that wins {_points(gain)}: {line}."
        else:
            text = f"{label} wins {_points(gain)} by force: {line}."
    return {
        "pre": pre.fen(),
        "last": last.uci(),
        "sol": [m.uci() for m in sol],
        "acc": [[m.uci() for m in step] for step in acc],
        "t": theme,
        "lv": level,
        "x": text,
        "_key": board.board_fen() + " " + m1.uci(),
    }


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
    """`move` was just tried from `pre`; `after_ev` is the reply side's view of the result."""
    if mover_win - (100 - after_ev[0]["win"]) < 20:
        return None
    mating = is_mating(after_ev)
    if not (after_ev[0]["mate"] == 1 or only_move(after_ev, 22)):
        return None
    # Plain "take the piece that was just put en prise" turns up constantly: keep a share of them.
    after = pre.copy(stack=False)
    after.push(move)
    reply = after_ev[0]["pv"][0]
    if not mating and after.is_capture(reply) and see(after, reply) >= 2 and rng.random() > 0.12:
        return None
    return build_puzzle(pre, move, 100 - mover_win, mating)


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
        e2 = lines(b, SCAN_DEPTH, 2)
        if not e2:
            continue
        pz = candidate(board, m, mover_win, e2, rng)
        if pz:
            out.append(pz)
    return out


def play_game(seed: int) -> dict:
    rng = random.Random(seed)
    player = _engine("player")
    board = chess.Board()
    book = rng.choice(BOOK).split()
    for san in book[: rng.randint(4, len(book))]:
        board.push_san(san)

    def style() -> dict:
        return {"skill": rng.randint(0, 7), "depth": rng.randint(3, 8), "wild": rng.uniform(0.02, 0.09)}

    styles = {chess.WHITE: style(), chess.BLACK: style()}
    puzzles, safe = [], []
    prev = None  # (board before the last move, the move, win% its mover had before playing it)
    lopsided = 0
    while not board.is_game_over(claim_draw=True) and board.fullmove_number <= 70:
        ev = lines(board, SCAN_DEPTH, 2)
        if not ev:
            break
        mover_win = ev[0]["win"]
        if prev is not None:
            pre, last, last_mover_win = prev
            lost = last_mover_win - (100 - mover_win)
            pz = candidate(pre, last, last_mover_win, ev, rng)
            if pz:
                puzzles.append(pz)
            elif lost <= 2 and 25 <= last_mover_win <= 80 and len(safe) < 4 and pre.fullmove_number > 6 and rng.random() < (0.5 if looks_risky(pre, last) else 0.06):
                safe.append({"k": "s", "pre": pre.fen(), "mv": last.uci(),
                             "x": f"{move_label(pre, last)} is sound. The engine's best reply is {variation_san(board, ev[0]['pv'], 3)}, and you are no worse off than before.",
                             "_key": pre.board_fen() + " " + last.uci()})
        puzzles += tempting_mistakes(board, ev, rng)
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
    return {"puzzles": puzzles, "safe": safe}


def record_id(rec: dict) -> str:
    """An id that belongs to the position, not to its place in the file.

    The app keys a player's puzzle history by this id, so it has to survive a rebuild of the pack: the same
    position gets the same id whatever else is mined around it.
    """
    if rec.get("k") == "s":
        return "sf" + hashlib.sha1(f"{rec['pre']}|{rec['mv']}".encode()).hexdigest()[:8]
    return "pk" + hashlib.sha1(f"{rec['pre']}|{rec['last']}|{rec['sol'][0]}".encode()).hexdigest()[:8]


def dump(path: Path, records: list[dict]) -> None:
    ids = [r["id"] for r in records]
    assert len(set(ids)) == len(ids), "two pack records share an id"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in records) + "\n]\n")


def write_pack(found: dict, sound: dict, args) -> str:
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
    safe = [dict(sound[key]) for key in sorted(sound)]
    rng.shuffle(safe)
    safe = safe[: args.safe]
    for s in safe:
        s["id"] = record_id(s)
    records = [{k: p[k] for k in ("id", "pre", "last", "sol", "acc", "t", "lv", "x")} for p in out]
    records += [{k: s[k] for k in ("id", "k", "pre", "mv", "x")} for s in safe]
    path = Path(args.out)
    dump(path, records)
    counts = {t: sum(1 for p in out if p["t"] == t) for t in THEMES}
    return f"{path}: {len(out)} puzzles {counts}, {len(safe)} sound moves"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--games", type=int, default=600)
    ap.add_argument("--workers", type=int, default=max(1, (mp.cpu_count() or 2) - 1))
    ap.add_argument("--seed", type=int, default=20261209)
    ap.add_argument("--per-theme", type=int, default=90, help="most puzzles kept per theme")
    ap.add_argument("--safe", type=int, default=260, help="most sound-move records kept")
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
    with mp.Pool(args.workers) as pool:
        seeds = [args.seed + i for i in range(args.games)]
        for n, res in enumerate(pool.imap_unordered(play_game, seeds), 1):
            for p in res["puzzles"]:
                found.setdefault(p["_key"], p)
            for s in res["safe"]:
                sound.setdefault(s["_key"], s)
            if n % 20 == 0 or n == args.games:
                print(f"{n}/{args.games} games, {time.time() - t0:.0f}s, " + write_pack(found, sound, args), file=sys.stderr, flush=True)

    print("wrote " + write_pack(found, sound, args), file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
