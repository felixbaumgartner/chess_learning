"""Markdown review of a single analysed game."""

from __future__ import annotations

from collections import Counter

from .analyze import OPENING_ISSUES
from .pgnio import cat_of, web_link
from .themes import CLASS_SYMBOL, FLAGS, THEMES, theme_label

MAJOR = ("blunder", "mistake")


def fmt_clock(seconds: float | None) -> str:
    if seconds is None:
        return "-"
    seconds = int(seconds)
    return f"{seconds // 60}:{seconds % 60:02d}"


def headline(g: dict) -> str:
    you = f"{g['player_name']} ({g['player'].capitalize()}" + (f", {g['player_rating']})" if g["player_rating"] else ")")
    opp = g["opponent_name"] + (f" ({g['opponent_rating']})" if g["opponent_rating"] else "")
    res = {"win": "Win", "loss": "Loss", "draw": "Draw"}.get(g["result"], "Result unknown")
    term = f" by {g['termination']}" if g["termination"] not in ("unknown", "") else ""
    return f"{you} vs {opp}: {res}{term}"


def game_lessons(g: dict) -> list[str]:
    """Up to three takeaways, worst leak first. Rule-based, so always grounded in the data."""
    lessons: list[str] = []
    big = [e for e in g["errors"] if e["class"] in MAJOR]
    cost = Counter()
    for e in big:
        cost[e["theme"]] += e["win_loss"]
    for theme, lost in cost.most_common(2):
        n = sum(1 for e in big if e["theme"] == theme)
        info = THEMES[theme]
        moves = ", ".join(e["label"] for e in big if e["theme"] == theme)
        lessons.append(f"**{info['label']}** ({n}x: {moves}; {lost:.0f}% win chance). {info['habit']}")
    threat = [e for e in big if "missed_threat" in e["flags"]]
    if len(threat) >= 2:
        lessons.append(
            f"**{len(threat)} of your {len(big)} big errors ignored a threat that was already on the board.** "
            "After each opponent move, find what it attacks before thinking about your own plan."
        )
    t = g.get("time")
    if t and big:
        if t["fast_errors"] >= 2 or (t["fast_errors"] and t["fast_errors"] * 2 >= len(big)):
            lessons.append(
                f"**{t['fast_errors']} big errors were played almost instantly.** "
                f"You finished with {fmt_clock(t['clock_left'])} unused. Spend it on a blunder check."
            )
        elif t["time_trouble_errors"] >= 2:
            lessons.append(
                f"**{t['time_trouble_errors']} big errors came in time trouble.** "
                "Move faster in the opening and on forced recaptures so you have time when it matters."
            )
    s = g["story"]
    if s["threw_win"]:
        lessons.append(
            f"**You were clearly winning (peak {s['max_win']:.0f}%) and did not win.** When ahead: "
            "trade pieces (not pawns), remove counterplay first, and keep doing blunder checks."
        )
    for issue in g["opening_review"]["issues"]:
        if len(lessons) < 4:
            lessons.append(f"**Opening:** {OPENING_ISSUES[issue]}")
    return lessons[:4]


def render(g: dict) -> str:
    ps, os_ = g["player_summary"], g["opponent_summary"]
    tc = g["time_control"]
    out: list[str] = []
    out.append(f"# Game review: {headline(g)}")
    meta = [g["date"] or "undated", f"{cat_of(g)} ({tc['raw'] or '?'})", g["opening"], f"{g['moves']} moves"]
    if web_link(g.get("link")):
        meta.append(f"[game link]({g['link']})")
    out.append(" · ".join(meta))
    out.append(f"\nGame id: `{g['id']}` · engine: {g['engine']} at depth {g['depth']}\n")

    out.append("## Scorecard\n")
    out.append("| | You | Opponent |")
    out.append("|---|---|---|")
    out.append(f"| Accuracy | {ps['accuracy']} | {os_['accuracy']} |")
    out.append(f"| Avg centipawn loss | {ps['acpl']} | {os_['acpl']} |")
    out.append(f"| Blunders | {ps['blunder']} | {os_['blunder']} |")
    out.append(f"| Mistakes | {ps['mistake']} | {os_['mistake']} |")
    out.append(f"| Inaccuracies | {ps['inaccuracy']} | {os_['inaccuracy']} |")
    out.append("")
    out.append("| Phase | Your moves | Accuracy | Big errors | Win% given away |")
    out.append("|---|---|---|---|---|")
    for ph, d in ps["by_phase"].items():
        out.append(f"| {ph.capitalize()} | {d['moves']} | {d['accuracy']} | {d['errors']} | {d['win_lost']} |")
    out.append("")

    s = g["story"]
    out.append("## How the game went\n")
    out.append(
        f"- Your winning chances ranged from {s['min_win']:.0f}% to {s['max_win']:.0f}% "
        f"and ended at {s['final_win']:.0f}%."
    )
    if s["threw_win"]:
        out.append("- You had a clearly winning position and let it slip.")
    if s["comeback"]:
        out.append("- You were clearly losing at one point and came back to win.")
    if s["lost_on_time_ahead"]:
        out.append("- You lost on time in a position you were not losing.")
    opp_blunders = [p for p in g["plies"] if not p["is_player"] and p["class"] in MAJOR]
    punished = 0
    for p in opp_blunders:
        nxt = next((q for q in g["plies"] if q["ply"] == p["ply"] + 1), None)
        if nxt is None or nxt["class"] not in MAJOR:
            punished += 1
    if opp_blunders:
        out.append(f"- Your opponent made {len(opp_blunders)} big errors; you kept the advantage after {punished} of them.")
    out.append("")

    lessons = game_lessons(g)
    if lessons:
        out.append("## Takeaways\n")
        for i, l in enumerate(lessons, 1):
            out.append(f"{i}. {l}")
        out.append("")

    errs = sorted(g["errors"], key=lambda e: -e["win_loss"])
    key = [e for e in errs if e["class"] in MAJOR or e["class"] == "missed_mate"]
    out.append("## Key moments (your errors, most costly first)\n")
    if not key:
        out.append("No mistakes or blunders in this game. Well played.\n")
    for i, e in enumerate(key, 1):
        sym = CLASS_SYMBOL.get(e["class"], "")
        out.append(f"### {i}. {e['label']}{sym}: {theme_label(e['theme'])}")
        out.append("")
        out.append(f"- **Cost:** {e['win_loss']:.0f}% win chance (your eval went from {e['eval_before']} to {e['eval_after']})")
        out.append(f"- **What happened:** {e['explanation']}")
        alts = [s for s in e["solutions_san"] if s != e["best_san"]]
        better = f"**{e['best_san']}**" + (f" (also fine: {', '.join(alts)})" if alts else "")
        out.append(f"- **Better:** {better}. Line: {e['best_line']}")
        notes = [FLAGS[f] for f in e["flags"] if f in FLAGS]
        if e["spent"] is not None:
            notes.append(f"{e['spent']:.0f}s spent, {fmt_clock(e['clock'])} left")
        if notes:
            out.append(f"- **Context:** {'; '.join(notes)}")
        out.append(f"- **Position before your move:** `{e['fen']}`")
        out.append("")

    minor = [e for e in errs if e["class"] == "inaccuracy"]
    if minor:
        out.append("## Inaccuracies\n")
        for e in minor:
            out.append(f"- {e['label']}?! ({e['win_loss']:.0f}%): better was {e['best_san']}. {e['explanation']}")
        out.append("")

    o = g["opening_review"]
    out.append("## Opening check\n")
    out.append(f"- Opening: {g['opening']}" + (f" ({g['eco']})" if g.get("eco") else ""))
    out.append(f"- Castled: {'move ' + str(o['castled_move']) if o['castled_move'] else 'never'}")
    if o["minors_developed_by_10"] is not None:
        out.append(f"- Minor pieces developed by move 10: {o['minors_developed_by_10']} of 4")
    if o["win_after_move_10"] is not None:
        out.append(f"- Your winning chances after move 10: {o['win_after_move_10']:.0f}%")
    for issue in o["issues"]:
        out.append(f"- Issue: {OPENING_ISSUES[issue]}")
    if not o["issues"]:
        out.append("- No opening-principle problems detected.")
    out.append("")

    t = g.get("time")
    if t:
        out.append("## Time management\n")
        out.append(f"- Average time per move: {t['avg_spent']}s")
        if t["avg_spent_on_errors"] is not None:
            out.append(f"- Average time on your mistakes and blunders: {t['avg_spent_on_errors']}s")
        if t["clock_left"] is not None:
            out.append(f"- Clock left at the end: {fmt_clock(t['clock_left'])} ({t['clock_left_pct']}% of your time)")
        out.append(f"- Moves made in time trouble: {t['moves_in_time_trouble']}")
        out.append("")

    out.append("## Move list\n")
    out.append("| # | White | Eval | Black | Eval |")
    out.append("|---|---|---|---|---|")
    plies = g["plies"]
    row: dict[int, dict] = {}
    for p in plies:
        row.setdefault(p["move_no"], {})[p["side"]] = p

    def cell(p: dict | None) -> tuple[str, str]:
        if not p:
            return "", ""
        return p["san"] + CLASS_SYMBOL.get(p["class"] or "", ""), p["eval"]

    for no in sorted(row):
        w, we = cell(row[no].get("w"))
        b, be = cell(row[no].get("b"))
        out.append(f"| {no} | {w} | {we} | {b} | {be} |")
    out.append("")

    if g.get("coach_notes"):
        out.append("## Coach notes\n")
        out.append(g["coach_notes"].strip())
        out.append("")
    return "\n".join(out)
