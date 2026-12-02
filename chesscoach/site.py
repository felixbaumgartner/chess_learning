"""Builds the single-file dashboard / game review / trainer page (docs/index.html)."""

from __future__ import annotations

import json
from pathlib import Path

import chess

from .analyze import OPENING_ISSUES
from .config import path
from .plan import plan_data
from .report import game_lessons, headline
from .themes import FLAGS, GROUPS, THEMES

TEMPLATE = Path(__file__).with_name("site_template.html")
MAX_GAMES_WITH_MOVES = 25  # keeps the page small; older games still count in every statistic
BODY_MARK = "<!--BODY-->"


def _slim_game(g: dict) -> dict:
    start = chess.Board(g["start_fen"])
    return {
        "id": g["id"],
        "date": g["date"],
        "headline": headline(g),
        "player": g["player"],
        "white": g["white"],
        "black": g["black"],
        "opponent": g["opponent_name"],
        "opponent_rating": g["opponent_rating"],
        "player_rating": g["player_rating"],
        "result": g["result"],
        "termination": g["termination"],
        "opening": g["opening"],
        "tc": g["time_control"]["category"],
        "moves": g["moves"],
        "link": g.get("link"),
        "start": start.board_fen(),
        "you": {k: g["player_summary"][k] for k in ("accuracy", "blunder", "mistake", "inaccuracy")},
        "opp": {k: g["opponent_summary"][k] for k in ("accuracy", "blunder", "mistake", "inaccuracy")},
        "story": g["story"],
        "lessons": game_lessons(g),
        "opening_issues": [OPENING_ISSUES[i] for i in g["opening_review"]["issues"]],
        "notes": g.get("coach_notes") or "",
        "plies": [
            [p["san"], p["fen"].split(" ")[0], p["win"], p["class"] or "", 1 if p["is_player"] else 0, p["best_san"] or "", p["uci"], p["eval"]]
            for p in g["plies"]
        ],
        "errors": [
            {
                "ply": e["ply"],
                "label": e["label"],
                "class": e["class"],
                "theme": e["theme"],
                "explanation": e["explanation"],
                "best": e["best_san"],
                "line": e["best_line"],
                "loss": e["win_loss"],
                "flags": [FLAGS[f] for f in e["flags"] if f in FLAGS],
                "spent": e["spent"],
            }
            for e in g["errors"]
        ],
    }


def _with_legal(puzzles: list[dict]) -> list[dict]:
    out = []
    for p in puzzles:
        board = chess.Board(p["fen"])
        out.append(
            {
                **p,
                "placement": board.board_fen(),
                "legal": [m.uci() for m in board.legal_moves],
            }
        )
    return out


def build_payload(games: list[dict], prof: dict, puzzles: list[dict], cfg: dict, sample: bool = False) -> dict:
    recent = list(reversed(games))[:MAX_GAMES_WITH_MOVES]
    return {
        "sample": sample,
        "profile": prof,
        "games": [_slim_game(g) for g in recent],
        "games_total": len(games),
        "puzzles": _with_legal(puzzles),
        "plan": plan_data(cfg),
        "themes": {k: {x: v[x] for x in ("label", "short", "group", "habit", "drill", "puzzles")} for k, v in THEMES.items()},
        "groups": GROUPS,
    }


def render_page(payload: dict, standalone: bool = True) -> str:
    tpl = TEMPLATE.read_text()
    data = json.dumps(payload, separators=(",", ":")).replace("</", "<\\/")
    page = tpl.replace("__DATA__", data)
    head, body = page.split(BODY_MARK, 1)
    if not standalone:
        return head + body
    return (
        '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
        f"{head}</head>\n<body>\n{body}\n</body>\n</html>\n"
    )


def build_site(games: list[dict], prof: dict, puzzles: list[dict], cfg: dict, sample: bool = False, artifact: bool = False) -> str:
    payload = build_payload(games, prof, puzzles, cfg, sample)
    out = path("docs", "index.html")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(render_page(payload, standalone=True))
    if artifact:
        # Same page without the document wrapper, for publishing as a Claude artifact.
        path("docs", "dashboard.artifact.html").write_text(render_page(payload, standalone=False))
    return str(out)
