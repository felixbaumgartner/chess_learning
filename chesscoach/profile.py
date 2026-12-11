"""Cross-game weakness profile, goal tracking, personal puzzle deck and PROGRESS.md."""

from __future__ import annotations

import datetime as dt
import json
from collections import Counter, defaultdict
from statistics import mean

import chess

from .analyze import OPENING_ISSUES
from .chessutil import older_threat
from .config import path, today
from .pgnio import cat_of
from .themes import FLAGS, GROUPS, THEMES

MAJOR = ("blunder", "mistake")
RECENT = 10


def _avg(xs: list[float]) -> float | None:
    xs = [x for x in xs if x is not None]
    return round(mean(xs), 1) if xs else None


def rating_points(cfg: dict, games: list[dict], category: str) -> list[dict]:
    """Rating points for one time control: ratings in the PGNs plus ones typed in by hand."""
    pts = [
        {"date": g.get("date") or "", "rating": g["player_rating"], "source": "game"}
        for g in games
        if g.get("player_rating") and cat_of(g) == category
    ]
    pts += [
        {"date": r.get("date") or "", "rating": r["rating"], "source": "manual"}
        for r in cfg.get("ratings", [])
        if r.get("category") == category and r.get("rating")
    ]
    return sorted(pts, key=lambda p: (p["date"], p["source"] == "manual"))


def _goal(cfg: dict, games: list[dict]) -> dict:
    start, target = cfg["start_rating"], cfg["target_rating"]
    d0 = dt.date.fromisoformat(cfg["start_date"])
    d1 = dt.date.fromisoformat(cfg["target_date"])
    now = today()
    frac = min(1.0, max(0.0, (now - d0).days / max(1, (d1 - d0).days)))
    expected = round(start + frac * (target - start))
    category = cfg.get("goal_category") or "rapid"
    pts = rating_points(cfg, games, category)
    current = pts[-1]["rating"] if pts else None
    return {
        "category": category,
        "rating_history": pts,
        "start_rating": start,
        "target_rating": target,
        "start_date": cfg["start_date"],
        "target_date": cfg["target_date"],
        "days_left": max(0, (d1 - now).days),
        "expected_today": expected,
        "current_rating": current,
        "on_track": (current >= expected - 15) if current is not None else None,
        "points_to_go": (target - current) if current is not None else target - start,
    }


def build_profile(games: list[dict], cfg: dict) -> dict:
    n = len(games)
    prof: dict = {"games": n, "goal": _goal(cfg, games), "generated": today().isoformat()}
    if n == 0:
        prof["focus"] = []
        return prof

    recent, earlier = games[-RECENT:], games[:-RECENT][-RECENT:]
    record = Counter(g["result"] for g in games)
    prof["record"] = {k: record.get(k, 0) for k in ("win", "draw", "loss")}

    def block(gs: list[dict]) -> dict | None:
        if not gs:
            return None
        return {
            "games": len(gs),
            "accuracy": _avg([g["player_summary"]["accuracy"] for g in gs]),
            "acpl": _avg([g["player_summary"]["acpl"] for g in gs]),
            "blunders_per_game": round(mean(g["player_summary"]["blunder"] for g in gs), 2),
            "mistakes_per_game": round(mean(g["player_summary"]["mistake"] for g in gs), 2),
            "score_pct": round(
                100 * mean({"win": 1, "draw": 0.5}.get(g["result"], 0) for g in gs), 1
            ),
        }

    prof["overall"] = block(games)
    prof["recent"] = block(recent)
    prof["earlier"] = block(earlier)

    prof["trend"] = [
        {
            "id": g["id"],
            "date": g["date"],
            "rating": g["player_rating"],
            "accuracy": g["player_summary"]["accuracy"],
            "blunders": g["player_summary"]["blunder"],
            "mistakes": g["player_summary"]["mistake"],
            "result": g["result"],
            "color": g["player"],
            "opponent": g["opponent_name"],
            "opponent_rating": g["opponent_rating"],
            "opening": g["opening"],
            "moves": g["moves"],
            "category": cat_of(g),
        }
        for g in games
    ]

    # ---- error themes
    themes: dict[str, dict] = {}
    flag_counts: Counter = Counter()
    total_big, total_lost = 0, 0.0
    for gi, g in enumerate(games):
        is_recent = gi >= n - RECENT
        for e in g["errors"]:
            if e["class"] not in MAJOR and e["class"] != "missed_mate":
                continue
            t = themes.setdefault(
                e["theme"],
                {"theme": e["theme"], "count": 0, "win_lost": 0.0, "recent_count": 0, "recent_lost": 0.0,
                 "games": set(), "motifs": Counter(), "examples": []},
            )
            t["count"] += 1
            t["win_lost"] += e["win_loss"]
            t["games"].add(g["id"])
            if is_recent:
                t["recent_count"] += 1
                t["recent_lost"] += e["win_loss"]
            if e.get("motif"):
                t["motifs"][e["motif"]] += 1
            t["examples"].append({"game": g["id"], "label": e["label"], "win_loss": e["win_loss"], "date": g["date"]})
            total_big += 1
            total_lost += e["win_loss"]
            for f in e["flags"]:
                flag_counts[f] += 1
    theme_rows = []
    for t in themes.values():
        info = THEMES[t["theme"]]
        theme_rows.append(
            {
                "theme": t["theme"],
                "label": info["label"],
                "short": info["short"],
                "group": info["group"],
                "count": t["count"],
                "per_game": round(t["count"] / n, 2),
                "win_lost": round(t["win_lost"], 1),
                "share": round(100 * t["win_lost"] / total_lost, 1) if total_lost else 0,
                "games": len(t["games"]),
                "recent_count": t["recent_count"],
                "recent_lost": round(t["recent_lost"], 1),
                "motifs": dict(t["motifs"].most_common()),
                "examples": sorted(t["examples"], key=lambda x: (x["date"] or "", x["win_loss"]), reverse=True)[:5],
            }
        )
    theme_rows.sort(key=lambda r: -r["win_lost"])
    prof["themes"] = theme_rows
    prof["big_errors"] = total_big
    groups = defaultdict(float)
    for r in theme_rows:
        groups[r["group"]] += r["win_lost"]
    prof["groups"] = [
        {"group": k, "label": GROUPS[k], "win_lost": round(v, 1), "share": round(100 * v / total_lost, 1) if total_lost else 0}
        for k, v in sorted(groups.items(), key=lambda kv: -kv[1])
    ]
    prof["flags"] = [
        {"flag": f, "label": FLAGS[f], "count": c, "share": round(100 * c / total_big, 1) if total_big else 0}
        for f, c in flag_counts.most_common()
        if f in FLAGS
    ]

    # ---- phases
    phases = {}
    for ph in ("opening", "middlegame", "endgame"):
        rows = [g["player_summary"]["by_phase"][ph] for g in games if ph in g["player_summary"]["by_phase"]]
        if rows:
            moves = sum(r["moves"] for r in rows)
            phases[ph] = {
                "games": len(rows),
                "moves": moves,
                "accuracy": round(sum(r["accuracy"] * r["moves"] for r in rows) / moves, 1),
                "errors": sum(r["errors"] for r in rows),
                "errors_per_100_moves": round(100 * sum(r["errors"] for r in rows) / moves, 1),
                "win_lost": round(sum(r["win_lost"] for r in rows), 1),
            }
    prof["phases"] = phases

    cats: dict[str, list[dict]] = defaultdict(list)
    for g in games:
        cats[cat_of(g)].append(g)
    by_category = []
    for c, gs in cats.items():
        pts = rating_points(cfg, games, c)
        by_category.append(
            block(gs)
            | {
                "category": c,
                "rating": pts[-1]["rating"] if pts else None,
                "clock_left_pct": _avg([g["time"]["clock_left_pct"] if g.get("time") else None for g in gs]),
            }
        )
    prof["by_category"] = sorted(by_category, key=lambda r: -r["games"])

    # ---- colours and openings
    by_color = {}
    for c in ("white", "black"):
        gs = [g for g in games if g["player"] == c]
        if gs:
            by_color[c] = block(gs) | {"record": dict(Counter(g["result"] for g in gs))}
    prof["by_color"] = by_color

    op: dict[tuple, list[dict]] = defaultdict(list)
    for g in games:
        op[(g["player"], g["opening_family"])].append(g)
    prof["openings"] = sorted(
        [
            {
                "color": c,
                "opening": fam,
                "games": len(gs),
                "score_pct": round(100 * mean({"win": 1, "draw": 0.5}.get(g["result"], 0) for g in gs), 1),
                "accuracy": _avg([g["player_summary"]["accuracy"] for g in gs]),
                "win_after_move_10": _avg([g["opening_review"]["win_after_move_10"] for g in gs]),
            }
            for (c, fam), gs in op.items()
        ],
        key=lambda r: -r["games"],
    )
    issues = Counter(i for g in games for i in g["opening_review"]["issues"])
    prof["opening_issues"] = [
        {"issue": i, "label": OPENING_ISSUES[i], "games": c, "share": round(100 * c / n, 1)} for i, c in issues.most_common()
    ]

    # ---- time and conversion
    timed = [g for g in games if g.get("time")]
    if timed:
        big_timed = sum(len([e for e in g["errors"] if e["class"] in MAJOR]) for g in timed)
        prof["time"] = {
            "games": len(timed),
            "avg_clock_left_pct": _avg([g["time"]["clock_left_pct"] for g in timed]),
            "avg_spent": _avg([g["time"]["avg_spent"] for g in timed]),
            "avg_spent_on_errors": _avg([g["time"]["avg_spent_on_errors"] for g in timed]),
            "fast_errors": sum(g["time"]["fast_errors"] for g in timed),
            "time_trouble_errors": sum(g["time"]["time_trouble_errors"] for g in timed),
            "big_errors": big_timed,
            "losses_on_time": sum(1 for g in timed if g["result"] == "loss" and g["termination"] == "time"),
        }
    winning = [g for g in games if g["story"]["was_winning"]]
    prof["conversion"] = {
        "winning_positions": len(winning),
        "converted": sum(1 for g in winning if g["result"] == "win"),
        "thrown": sum(1 for g in winning if g["story"]["threw_win"]),
        "comebacks": sum(1 for g in games if g["story"]["comeback"]),
    }

    prof["focus"] = pick_focus(prof)
    return prof


def pick_focus(prof: dict) -> list[dict]:
    """The two or three things most worth training right now, weighted to recent games."""
    rows = prof.get("themes", [])
    scored = sorted(rows, key=lambda r: -(r["recent_lost"] * 2 + r["win_lost"]))
    tactical = [r for r in scored if r["group"] != "strategy"]
    picks = (tactical or scored)[:2]
    focus = []
    for r in picks:
        info = THEMES[r["theme"]]
        focus.append(
            {
                "kind": "theme",
                "key": r["theme"],
                "title": info["label"],
                "why": f"{r['count']} big errors across {r['games']} games, {r['share']}% of all the win chance you gave away.",
                "habit": info["habit"],
                "drill": info["drill"],
                "puzzles": info["puzzles"],
            }
        )
    flags = {f["flag"]: f for f in prof.get("flags", [])}
    t = prof.get("time")
    if flags.get("missed_threat", {}).get("share", 0) >= 30 and not any(f["key"] == "hung_piece_ignored" for f in focus):
        focus.append(
            {
                "kind": "habit",
                "key": "missed_threat",
                "title": "Opponent's threats",
                "why": f"{flags['missed_threat']['share']}% of your big errors ignored a threat that was already there.",
                "habit": "Before looking at your own ideas, say what the opponent's last move attacks or prepares.",
                "drill": "In your next games, physically pause for 3 seconds after each opponent move.",
                "puzzles": THEMES["hung_piece_ignored"]["puzzles"],
            }
        )
    elif t and t["big_errors"] and t["fast_errors"] / t["big_errors"] >= 0.3:
        focus.append(
            {
                "kind": "habit",
                "key": "too_fast",
                "title": "Slow down on critical moves",
                "why": f"{t['fast_errors']} of {t['big_errors']} big errors were played almost instantly, "
                f"and you finish games with {t['avg_clock_left_pct']}% of your clock unused on average.",
                "habit": "Any move that captures, checks, or leaves a piece en prise gets a 10-second blunder check.",
                "drill": "Play 15|10 rapid this week and aim to use at least 70% of your clock.",
                "puzzles": [],
            }
        )
    conv = prof.get("conversion", {})
    if len(focus) < 3 and conv.get("winning_positions", 0) >= 4 and conv["thrown"] / conv["winning_positions"] >= 0.3:
        focus.append(
            {
                "kind": "habit",
                "key": "conversion",
                "title": "Converting winning positions",
                "why": f"You had a clearly winning position in {conv['winning_positions']} games and failed to win {conv['thrown']} of them.",
                "habit": "When ahead: trade pieces, keep your king safe, stop counterplay before attacking.",
                "drill": "Play out winning positions from your own games against the engine until you win 3 in a row.",
                "puzzles": ["https://lichess.org/training/endgame"],
            }
        )
    return focus[:3]


# ------------------------------------------------------------------------ puzzles


def build_puzzles(games: list[dict]) -> list[dict]:
    """Drill positions from the user's own mistakes: 'you were here, find the better move'."""
    out = []
    for g in games:
        for e in g["errors"]:
            if e["class"] not in MAJOR and e["class"] != "missed_mate":
                continue
            if not e["solutions"] or e["played_uci"] in e["solutions"]:
                continue
            if e["win_before"] < 20:
                continue  # already lost: nothing instructive to find
            if e["win_after"] >= 88 and e["theme"] != "missed_mate":
                continue  # still completely winning anyway
            info = THEMES[e["theme"]]
            if info["group"] == "vision":
                prompt = "You missed a chance here. Find the strongest move."
            elif e["theme"] == "positional":
                prompt = "Your move here cost you. Find a better one."
            else:
                prompt = "Your move here lost material or worse. Find the safe, strong move."
            out.append(
                {
                    "id": f"{g['id']}-{e['ply']}",
                    "kind": "move",
                    "follow": e.get("follow", []),
                    "game": g["id"],
                    "date": g["date"],
                    "opponent": g["opponent_name"],
                    "label": e["label"],
                    "fen": e["fen"],
                    "side": "w" if " w " in e["fen"] else "b",
                    "last_move": e["last_move"],
                    "played_san": e["played_san"],
                    "played_uci": e["played_uci"],
                    "solutions": e["solutions"],
                    "solutions_san": e["solutions_san"],
                    "best_san": e["best_san"],
                    "line_san": e["best_line_san"],
                    "line_uci": e["best_line_uci"],
                    "theme": e["theme"],
                    "theme_label": info["short"],
                    "class": e["class"],
                    "win_loss": e["win_loss"],
                    "prompt": prompt,
                    "explanation": e["explanation"],
                }
            )
        # "What is the threat?" positions: the answer is the move the opponent wants to play next.
        fen_after = {p["ply"]: p["fen"] for p in g["plies"]}

        def clean(t: dict) -> bool:
            prev = chess.Board(fen_after.get(t["ply"] - 2, g["start_fen"]))
            return older_threat(chess.Board(t["fen"]), prev) < (100 if t["mate"] else t["wins"])

        ranked = sorted((t for t in g.get("threats", []) if clean(t)), key=lambda t: (-(100 if t["mate"] else t["wins"]), t["handled"]))
        for t in ranked[:6]:
            # Word for word what the app says (gamePuzzles in docs/app/core.js).
            better = f"; {t['best_san']} was better." if t.get("best_san") else "."
            tail = {
                "dealt": ", which dealt with it.",
                "dealt_but_error": ", which stopped the threat but was a mistake for another reason" + better,
                "allowed_ok": ", which was fine: you had something stronger than defending.",
                "allowed_slip": ", which left the threat on the board and gave up a little" + better,
                "missed": ", which did not deal with it." + (f" The engine's answer was {t['best_san']}." if t.get("best_san") else ""),
            }.get(t["outcome"], ".")
            out.append(
                {
                    "id": f"{g['id']}-t{t['ply']}",
                    "kind": "threat",
                    "game": g["id"],
                    "date": g["date"],
                    "opponent": g["opponent_name"],
                    "label": t["last_label"],
                    "fen": t["fen"],
                    "side": "w" if " w " in t["fen"] else "b",
                    "last_move": t["last_move"],
                    "solutions": t["accept"],
                    "best_san": t["threat_san"],
                    "theme": "threat",
                    "theme_label": "Spot the threat",
                    "prompt": f"Your opponent just played {t['last_label']}. What is the threat? Play the move they want to make next.",
                    "explanation": f"{t['text']}. In the game you played {t['played_label']}{tail}",
                    # The app files a threat the player dealt with under "Spot the threat", not under their mistakes.
                    "handled": t["handled"],
                }
            )
    return out


def save_puzzles(puzzles: list[dict]) -> str:
    p = path("data", "puzzles.json")
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(puzzles, indent=1) + "\n")
    return str(p)


# -------------------------------------------------------------------- PROGRESS.md


def _delta(now: float | None, before: float | None, good_when_lower: bool = False) -> str:
    if now is None or before is None:
        return ""
    d = now - before
    if abs(d) < 0.05:
        return " (no change)"
    better = (d < 0) == good_when_lower
    return f" ({d:+.1f}, {'better' if better else 'worse'})"


def render_progress(prof: dict, puzzles: list[dict]) -> str:
    g = prof["goal"]
    out = ["# Progress", ""]
    out.append(
        f"Goal: **{g['start_rating']} to {g['target_rating']}** by {g['target_date']} "
        f"({g['days_left']} days left). Updated {prof['generated']}."
    )
    out.append("")
    if prof["games"] == 0:
        out.append("No games analysed yet. Share a PGN and run `./coach analyze <file>`.")
        return "\n".join(out) + "\n"

    cur = g["current_rating"]
    if cur is not None:
        state = "on track" if g["on_track"] else "behind the straight-line pace"
        out.append(
            f"Latest {g['category']} rating seen: **{cur}**. Straight-line pace says {g['expected_today']} today, so you are {state}. "
            + (f"{g['points_to_go']} {'point' if g['points_to_go'] == 1 else 'points'} to go." if g["points_to_go"] > 0 else "The goal is reached.")
        )
        out.append("")

    o, r, e = prof["overall"], prof["recent"], prof["earlier"]
    rec = prof["record"]
    out.append("## Numbers\n")
    out.append(f"Games analysed: {prof['games']} ({rec['win']}W {rec['draw']}D {rec['loss']}L)\n")
    change = f"Change vs the {e['games']} before" if e else "Change"
    out.append(f"| | All games | Last {r['games']} | {change} |")
    out.append("|---|---|---|---|")
    out.append(f"| Accuracy | {o['accuracy']} | {r['accuracy']} | {_delta(r['accuracy'], e and e['accuracy']).strip(' ()') or '-'} |")
    out.append(
        f"| Blunders per game | {o['blunders_per_game']} | {r['blunders_per_game']} | "
        f"{_delta(r['blunders_per_game'], e and e['blunders_per_game'], True).strip(' ()') or '-'} |"
    )
    out.append(
        f"| Mistakes per game | {o['mistakes_per_game']} | {r['mistakes_per_game']} | "
        f"{_delta(r['mistakes_per_game'], e and e['mistakes_per_game'], True).strip(' ()') or '-'} |"
    )
    out.append(f"| Score % | {o['score_pct']} | {r['score_pct']} | {_delta(r['score_pct'], e and e['score_pct']).strip(' ()') or '-'} |")
    out.append("")
    out.append(
        "Blunders per game is the number to watch; it moves rating more than accuracy does. "
        "The working target for each phase is in `training/PLAN.md`."
    )
    out.append("")

    if prof["focus"]:
        out.append("## Current focus\n")
        for i, f in enumerate(prof["focus"], 1):
            out.append(f"### {i}. {f['title']}")
            out.append(f"- Why: {f['why']}")
            out.append(f"- Habit: {f['habit']}")
            out.append(f"- Drill: {f['drill']}")
            if f["puzzles"]:
                out.append("- Puzzles: " + ", ".join(f["puzzles"]))
            out.append("")

    if prof["themes"]:
        out.append("## Where your win chances go\n")
        out.append("| Error type | Count | Per game | Share of damage | In last 10 games |")
        out.append("|---|---|---|---|---|")
        for t in prof["themes"]:
            out.append(f"| {t['label']} | {t['count']} | {t['per_game']} | {t['share']}% | {t['recent_count']} |")
        out.append("")
        if prof["flags"]:
            out.append("Circumstances of your big errors:\n")
            for f in prof["flags"]:
                out.append(f"- {f['share']}% ({f['count']}): {f['label']}")
            out.append("")

    out.append("## By time control\n")
    out.append("| Type | Games | Score % | Blunders per game | Clock unused % | Rating |")
    out.append("|---|---|---|---|---|---|")
    for c in prof["by_category"]:
        mark = " (goal)" if c["category"] == g["category"] else ""
        out.append(
            f"| {c['category']}{mark} | {c['games']} | {c['score_pct']} | {c['blunders_per_game']} | "
            f"{c['clock_left_pct'] if c['clock_left_pct'] is not None else '-'} | {c['rating'] or '-'} |"
        )
    out.append("")

    if prof["phases"]:
        out.append("## By phase\n")
        out.append("| Phase | Accuracy | Big errors per 100 moves |")
        out.append("|---|---|---|")
        for ph, d in prof["phases"].items():
            out.append(f"| {ph.capitalize()} | {d['accuracy']} | {d['errors_per_100_moves']} |")
        out.append("")

    if prof["openings"]:
        out.append("## Openings\n")
        out.append("| Colour | Opening | Games | Score % | Accuracy | Win% after move 10 |")
        out.append("|---|---|---|---|---|---|")
        for op in prof["openings"][:12]:
            out.append(
                f"| {op['color'].capitalize()} | {op['opening']} | {op['games']} | {op['score_pct']} | "
                f"{op['accuracy']} | {op['win_after_move_10']} |"
            )
        out.append("")
        for i in prof["opening_issues"]:
            out.append(f"- In {i['games']} games ({i['share']}%): {i['label']}")
        if prof["opening_issues"]:
            out.append("")

    t = prof.get("time")
    if t:
        out.append("## Time management\n")
        out.append(f"- Clock left at the end, on average: {t['avg_clock_left_pct']}% of your starting time")
        out.append(f"- Average think: {t['avg_spent']}s per move, {t['avg_spent_on_errors']}s on your big errors")
        out.append(f"- Big errors played almost instantly: {t['fast_errors']} of {t['big_errors']}")
        out.append(f"- Big errors in time trouble: {t['time_trouble_errors']} of {t['big_errors']}")
        out.append(f"- Losses on time: {t['losses_on_time']}")
        out.append("")

    c = prof["conversion"]
    out.append("## Converting advantages\n")
    out.append(
        f"- Clearly winning positions reached: {c['winning_positions']} games, won {c['converted']}, "
        f"let slip {c['thrown']}"
    )
    out.append(f"- Comebacks from clearly lost positions: {c['comebacks']}")
    out.append("")

    out.append("## Personal puzzle deck\n")
    out.append(f"{len(puzzles)} positions from your own games are in `data/puzzles.json` (drill them in the trainer).")
    out.append("")

    out.append("## Game log\n")
    out.append("| Date | Colour | Opponent | Result | Accuracy | Blunders | Rating | Review |")
    out.append("|---|---|---|---|---|---|---|---|")
    for row in reversed(prof["trend"][-30:]):
        opp = row["opponent"] + (f" ({row['opponent_rating']})" if row["opponent_rating"] else "")
        out.append(
            f"| {row['date'] or '-'} | {row['color']} | {opp} | {row['result']} | {row['accuracy']} | "
            f"{row['blunders']} | {row['rating'] or '-'} | [report](reports/{row['id']}.md) |"
        )
    out.append("")
    return "\n".join(out)
