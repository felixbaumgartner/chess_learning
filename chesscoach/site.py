"""Builds the single-file dashboard / game review / trainer page (docs/index.html)."""

from __future__ import annotations

import json
from pathlib import Path

from .analyze import OPENING_ISSUES
from .config import path
from .plan import plan_data
from .themes import FLAGS, GROUPS, THEMES

TEMPLATE = Path(__file__).with_name("site_template.html")
MAX_EMBEDDED_GAMES = 60  # games analysed in this repo that ship inside the page
BODY_MARK = "<!--BODY-->"


def build_payload(games: list[dict], prof: dict, puzzles: list[dict], cfg: dict, sample: bool = False) -> dict:
    """What the page needs from Python: the static tables and any games analysed in this repo.

    Profile, puzzles and the per-game view are computed in the browser (docs/app/core.js),
    from these games plus whatever the player uploads there.
    """
    recent = games[-MAX_EMBEDDED_GAMES:]
    return {
        "sample": sample,
        "static": {
            "themes": {k: {x: v[x] for x in ("label", "short", "group", "habit", "drill", "puzzles")} for k, v in THEMES.items()},
            "flags": FLAGS,
            "groups": GROUPS,
            "opening_issues": OPENING_ISSUES,
        },
        "plan": plan_data(cfg),
        "cfg": {
            k: cfg[k]
            for k in ("usernames", "start_rating", "target_rating", "start_date", "target_date", "goal_category", "ratings")
        },
        "games_full": recent,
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
