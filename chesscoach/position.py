"""Analyse a single position (FEN): best moves, threats, loose pieces."""

from __future__ import annotations

import chess

from .chessutil import hanging_pieces, pass_turn, variation_san
from .engine import Engine


def analyse_fen(fen: str, engine: Engine, depth: int = 18, lines: int = 3) -> dict:
    board = chess.Board(fen)
    turn = board.turn
    out: dict = {
        "fen": board.fen(),
        "to_move": "white" if turn == chess.WHITE else "black",
        "game_over": board.is_game_over(),
        "in_check": board.is_check(),
        "lines": [],
        "threat": None,
        "hanging": {
            "white": hanging_pieces(board, chess.WHITE),
            "black": hanging_pieces(board, chess.BLACK),
        },
    }
    if board.is_game_over():
        out["result"] = board.result()
        return out
    multi = engine.analyse(board, depth, multipv=lines)
    for ev in multi:
        if ev.best is None:
            continue
        out["lines"].append(
            {
                "move": board.san(ev.best),
                "uci": ev.best.uci(),
                "eval": ev.text(),
                "win_for_mover": round(ev.win_for(turn), 1),
                "line": variation_san(board, ev.pv, 10),
            }
        )
    nb = pass_turn(board)
    if nb is not None:
        if not nb.is_game_over():
            ev = engine.evaluate(nb, max(8, depth - 4))
            if ev.best is not None:
                swing = multi[0].win_for(turn) - ev.win_for(turn)
                out["threat"] = {
                    "move": nb.san(ev.best),
                    "line": variation_san(nb, ev.pv, 6),
                    "eval_if_ignored": ev.text(),
                    "serious": swing >= 10,
                }
    return out


def render(a: dict) -> str:
    board = chess.Board(a["fen"])
    out = [str(board), "", f"FEN: {a['fen']}", f"{a['to_move'].capitalize()} to move"]
    if a["game_over"]:
        out.append(f"Game over: {a.get('result')}")
        return "\n".join(out)
    out.append("\nBest moves (eval from White's view):")
    for i, l in enumerate(a["lines"], 1):
        out.append(f"  {i}. {l['move']:7} {l['eval']:>6}   {l['line']}")
    t = a["threat"]
    opp = "black" if a["to_move"] == "white" else "white"
    if t:
        tag = "SERIOUS" if t["serious"] else "minor"
        out.append(f"\nOpponent's threat if {a['to_move']} does nothing ({tag}): {t['move']}  ({t['line']})")
    for side in (a["to_move"], opp):
        hp = a["hanging"][side]
        if hp:
            desc = ", ".join(f"{h['piece']} on {h['square']} (falls to {h['taken_by']})" for h in hp)
            out.append(f"Loose {side} pieces: {desc}")
    return "\n".join(out)
