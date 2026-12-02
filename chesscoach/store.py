"""Where analysed games live on disk (plain JSON, so the history is diffable in git)."""

from __future__ import annotations

import json
import re

from .config import path


def games_dir():
    d = path("data", "games")
    d.mkdir(parents=True, exist_ok=True)
    return d


def save_game(analysis: dict) -> str:
    p = games_dir() / f"{analysis['id']}.json"
    p.write_text(json.dumps(analysis, indent=1) + "\n")
    return str(p)


def load_game(game_id: str) -> dict:
    p = games_dir() / f"{game_id}.json"
    if not p.exists():
        matches = [g for g in games_dir().glob("*.json") if game_id in g.stem]
        if len(matches) != 1:
            raise FileNotFoundError(f"No analysed game matching '{game_id}'")
        p = matches[0]
    return json.loads(p.read_text())


def load_all() -> list[dict]:
    """Every analysed game, oldest first."""
    games = [json.loads(p.read_text()) for p in sorted(games_dir().glob("*.json"))]
    games.sort(key=lambda g: (g.get("date") or "", g.get("analysed_at") or "", g["id"]))
    return games


def save_pgn(game_id: str, date: str | None, pgn_text: str) -> str:
    d = path("games")
    d.mkdir(parents=True, exist_ok=True)
    safe = re.sub(r"[^A-Za-z0-9_-]", "", game_id)
    p = d / f"{date or 'undated'}_{safe}.pgn"
    p.write_text(pgn_text.strip() + "\n")
    return str(p)


def report_path(game_id: str):
    d = path("reports")
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{game_id}.md"
