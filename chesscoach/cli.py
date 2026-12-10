"""Command line: ./coach analyze | fen | profile | list | show | note | site | config"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import profile as profile_mod
from . import report, store
from .config import load_config, path, save_config, today
from .engine import Engine, EngineNotFound
from .plan import render_markdown
from .pgnio import GENERIC_NAMES, game_date, game_id, looks_like_fen, read_games_report, resolve_side


def _read_input(arg: str) -> str:
    if arg == "-":
        return sys.stdin.read()
    p = Path(arg)
    if p.exists():
        return p.read_text(encoding="utf-8", errors="replace")
    return arg  # raw PGN / FEN passed directly


def refresh(cfg: dict, build_site: bool = True, artifact: bool = False, sample: bool = False) -> dict:
    """Rebuild everything derived from the analysed games."""
    games = store.load_all()
    prof = profile_mod.build_profile(games, cfg)
    puzzles = profile_mod.build_puzzles(games)
    profile_mod.save_puzzles(puzzles)
    path("PROGRESS.md").write_text(profile_mod.render_progress(prof, puzzles))
    if build_site:
        from .site import build_site as _build

        _build(games, prof, puzzles, cfg, sample=sample, artifact=artifact)
    path("training").mkdir(exist_ok=True)
    path("training", "PLAN.md").write_text(render_markdown(cfg))
    return prof


def cmd_analyze(args) -> int:
    cfg = load_config()
    depth = args.depth or cfg["depth"]
    texts = [_read_input(a) for a in args.input]
    if len(texts) == 1 and looks_like_fen(texts[0]):
        args.fen = texts[0]
        return cmd_fen(args)

    parsed, variants, broken = [], 0, []
    for t in texts:
        games, v, b = read_games_report(t)
        parsed += games
        variants += v
        broken += b
    if variants:
        print(f"Left out {variants} game(s) of a chess variant: the review only knows the rules of chess.", file=sys.stderr)
    for b in broken:
        print(f"Left out '{b['white']}' vs '{b['black']}': its moves cannot be read ({b['move']}).", file=sys.stderr)
    if not parsed:
        print("No games found in the input. Expected PGN text (or a FEN).", file=sys.stderr)
        return 2

    usernames = list(cfg["usernames"]) + ([args.me] if args.me else [])
    todo = []
    for pg in parsed:
        color = resolve_side(pg, usernames, args.side)
        if color is None:
            print(
                f"Cannot tell which side is you in '{pg.white}' vs '{pg.black}'.\n"
                "Re-run with --as white|black, or --me <your username> (remembered afterwards).",
                file=sys.stderr,
            )
            return 2
        todo.append((pg, color))

    done = []
    try:
        engine = Engine()
    except EngineNotFound as e:
        print(str(e), file=sys.stderr)
        return 3
    with engine:
        from .analyze import analyse_game

        for n, (pg, color) in enumerate(todo, 1):
            gid = game_id(pg)
            if not args.force and (store.games_dir() / f"{gid}.json").exists():
                print(f"[{n}/{len(todo)}] {gid} already analysed (use --force to redo)")
                done.append(store.load_game(gid))
                continue
            print(f"[{n}/{len(todo)}] analysing {pg.white} vs {pg.black} ({len(pg.moves)} plies, depth {depth})...", flush=True)
            a = analyse_game(pg, color, engine, depth)
            exporter_text = str(pg.game)
            store.save_pgn(gid, game_date(pg.headers), exporter_text)
            store.save_game(a)
            store.report_path(gid).write_text(report.render(a))
            done.append(a)
            # Learn the username so later games resolve on their own.
            name = a["player_name"]
            distinct = a["player_name"].lower() != a["opponent_name"].lower()
            known = {u.lower() for u in cfg["usernames"]}
            if distinct and name.lower() not in GENERIC_NAMES and name.lower() not in known:
                cfg["usernames"].append(name)
                save_config(cfg)

    refresh(cfg, build_site=not args.no_site)
    for a in done:
        ps = a["player_summary"]
        print(
            f"\n{report.headline(a)}\n"
            f"  accuracy {ps['accuracy']}  blunders {ps['blunder']}  mistakes {ps['mistake']}  "
            f"inaccuracies {ps['inaccuracy']}\n"
            f"  report: reports/{a['id']}.md   data: data/games/{a['id']}.json"
        )
    print("\nUpdated PROGRESS.md, data/puzzles.json" + ("" if args.no_site else ", docs/index.html"))
    return 0


def cmd_fen(args) -> int:
    from .position import analyse_fen, render

    cfg = load_config()
    try:
        engine = Engine()
    except EngineNotFound as e:
        print(str(e), file=sys.stderr)
        return 3
    with engine:
        a = analyse_fen(args.fen, engine, args.depth or max(18, cfg["depth"]), getattr(args, "lines", 3) or 3)
    print(json.dumps(a, indent=1) if getattr(args, "json", False) else render(a))
    return 0


def cmd_profile(args) -> int:
    cfg = load_config()
    prof = refresh(cfg, build_site=not args.no_site)
    if args.json:
        print(json.dumps(prof, indent=1))
    else:
        print(path("PROGRESS.md").read_text())
    return 0


def cmd_list(args) -> int:
    games = store.load_all()
    if not games:
        print("No games analysed yet.")
        return 0
    for g in games:
        ps = g["player_summary"]
        print(
            f"{g['id']:16} {g['date'] or '-':10} {g['player']:5} vs {g['opponent_name'][:18]:18} "
            f"{g['result']:5} acc {ps['accuracy']:5} ??{ps['blunder']} ?{ps['mistake']}  {g['opening'][:40]}"
        )
    return 0


def cmd_show(args) -> int:
    g = store.load_game(args.id)
    print(json.dumps(g, indent=1) if args.json else report.render(g))
    return 0


def cmd_note(args) -> int:
    g = store.load_game(args.id)
    text = Path(args.file).read_text() if args.file else " ".join(args.text)
    if not text.strip():
        print("Nothing to save: pass the note text or --file.", file=sys.stderr)
        return 2
    g["coach_notes"] = text.strip()
    store.save_game(g)
    store.report_path(g["id"]).write_text(report.render(g))
    refresh(load_config())
    print(f"Saved coach notes for {g['id']}")
    return 0


def cmd_site(args) -> int:
    refresh(load_config(), build_site=True, artifact=args.artifact, sample=args.sample)
    print("Built docs/index.html" + (" and docs/dashboard.artifact.html" if args.artifact else ""))
    return 0


def cmd_config(args) -> int:
    cfg = load_config()
    changed = False
    if args.username:
        for u in args.username:
            if u.lower() not in {x.lower() for x in cfg["usernames"]}:
                cfg["usernames"].append(u)
                changed = True
    for key in ("start_rating", "target_rating", "depth"):
        v = getattr(args, key)
        if v is not None:
            cfg[key] = v
            changed = True
    if args.rating is not None:
        day = today().isoformat()
        cat = args.goal_category or cfg["goal_category"]
        cfg["ratings"] = [r for r in cfg["ratings"] if not (r["date"] == day and r["category"] == cat)]
        cfg["ratings"].append({"date": day, "category": cat, "rating": args.rating})
        changed = True
    for key in ("start_date", "target_date", "dashboard_url", "goal_category"):
        v = getattr(args, key)
        if v is not None:
            cfg[key] = v
            changed = True
    if changed:
        save_config(cfg)
    print(json.dumps(cfg, indent=2))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="coach", description="Chess coach: review games, track weaknesses, build drills.")
    sub = p.add_subparsers(dest="cmd", required=True)

    a = sub.add_parser("analyze", aliases=["analyse"], help="Review one or more games (PGN file, '-' for stdin, or a FEN)")
    a.add_argument("input", nargs="+", help="PGN file(s), '-' for stdin, or PGN/FEN text")
    a.add_argument("--as", dest="side", choices=["white", "black"], help="Which colour you played")
    a.add_argument("--me", help="Your username as it appears in the PGN (remembered)")
    a.add_argument("--depth", type=int, help="Engine depth (default from coach.json)")
    a.add_argument("--force", action="store_true", help="Re-analyse games already stored")
    a.add_argument("--no-site", action="store_true", help="Skip rebuilding docs/index.html")
    a.set_defaults(func=cmd_analyze)

    f = sub.add_parser("fen", help="Analyse a single position")
    f.add_argument("fen")
    f.add_argument("--depth", type=int)
    f.add_argument("--lines", type=int, default=3)
    f.add_argument("--json", action="store_true")
    f.set_defaults(func=cmd_fen)

    pr = sub.add_parser("profile", help="Rebuild and print the weakness profile (PROGRESS.md)")
    pr.add_argument("--json", action="store_true")
    pr.add_argument("--no-site", action="store_true")
    pr.set_defaults(func=cmd_profile)

    sub.add_parser("list", help="List analysed games").set_defaults(func=cmd_list)

    s = sub.add_parser("show", help="Print a game's review")
    s.add_argument("id")
    s.add_argument("--json", action="store_true")
    s.set_defaults(func=cmd_show)

    n = sub.add_parser("note", help="Attach coach notes to a game review")
    n.add_argument("id")
    n.add_argument("text", nargs="*")
    n.add_argument("--file")
    n.set_defaults(func=cmd_note)

    st = sub.add_parser("site", help="Rebuild the dashboard and trainer (docs/index.html)")
    st.add_argument("--artifact", action="store_true", help="Also write docs/dashboard.artifact.html for publishing as a Claude artifact")
    st.add_argument("--sample", action="store_true", help="Mark the page as showing sample data")
    st.set_defaults(func=cmd_site)

    c = sub.add_parser("config", help="Show or change settings")
    c.add_argument("--username", action="append", help="Add one of your usernames")
    c.add_argument("--start-rating", type=int, dest="start_rating")
    c.add_argument("--target-rating", type=int, dest="target_rating")
    c.add_argument("--start-date", dest="start_date")
    c.add_argument("--target-date", dest="target_date")
    c.add_argument("--depth", type=int)
    c.add_argument("--dashboard-url", dest="dashboard_url")
    c.add_argument("--goal-category", dest="goal_category", choices=["bullet", "blitz", "rapid", "classical", "daily"], help="Which rating the goal is about")
    c.add_argument("--rating", type=int, help="Record your rating today (in the goal's time control)")
    c.set_defaults(func=cmd_config)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
