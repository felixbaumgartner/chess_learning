"""Paths and the small user config file (coach.json)."""

from __future__ import annotations

import datetime as dt
import json
import os
from pathlib import Path

ROOT = Path(os.environ.get("COACH_HOME") or Path(__file__).resolve().parent.parent)

DEFAULT_CONFIG = {
    # Your chess.com / lichess usernames. Used to work out which side you played.
    "usernames": [],
    "start_rating": 1050,
    "target_rating": 1500,
    "start_date": "2026-12-02",
    "target_date": "2027-06-02",
    # Which rating the goal is about, and ratings typed in by hand: [{date, category, rating}].
    "goal_category": "rapid",
    "ratings": [],
    # Engine search depth per position. 16 is plenty for sub-1800 games.
    "depth": 16,
    # Link of the published dashboard, if any, so it can be updated in place.
    "dashboard_url": None,
}


def root() -> Path:
    return Path(os.environ.get("COACH_HOME") or ROOT)


def path(*parts: str) -> Path:
    return root().joinpath(*parts)


def config_path() -> Path:
    return path("coach.json")


def load_config() -> dict:
    cfg = dict(DEFAULT_CONFIG)
    p = config_path()
    if p.exists():
        cfg.update(json.loads(p.read_text()))
    return cfg


def save_config(cfg: dict) -> None:
    config_path().write_text(json.dumps(cfg, indent=2) + "\n")


def today() -> dt.date:
    return dt.date.today()
