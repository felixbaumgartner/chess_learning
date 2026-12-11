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


def played_at(game: dict) -> str:
    """When a game was played, from its own record (UTCDate and UTCTime, else the end stamp chess.com writes).

    "" when it does not say. The browser twin is `playedAt` in docs/app/core.js.
    """
    pgn = game.get("pgn") or ""
    d = re.search(r'\[UTCDate\s+"(\d{4})\.(\d{2})\.(\d{2})"\]', pgn)
    t = re.search(r'\[UTCTime\s+"(\d{1,2}):(\d{2}):(\d{2})"\]', pgn)
    if not d or not t:
        d = re.search(r'\[EndDate\s+"(\d{4})\.(\d{2})\.(\d{2})"\]', pgn)
        t = re.search(r'\[EndTime\s+"(\d{1,2}):(\d{2}):(\d{2})', pgn)
    if not d or not t:
        return ""
    return f"{d.group(1)}-{d.group(2)}-{d.group(3)}T{int(t.group(1)):02d}:{t.group(2)}:{t.group(3)}"


def sort_games(games: list[dict]) -> list[dict]:
    """Oldest first. Games of one day go by the time they were played, not by when they were analysed:
    a download hands over the newest game first, and the latest rating must come from the last game played.
    Same order as `sortGames` in docs/app/core.js."""

    def key(g: dict):
        at = played_at(g)
        return (g.get("date") or (at[:10] if at else ""), at or "~", g.get("analysed_at") or "", g["id"])

    return sorted(games, key=key)


def load_all() -> list[dict]:
    """Every analysed game, oldest first."""
    return sort_games([json.loads(p.read_text()) for p in sorted(games_dir().glob("*.json"))])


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
