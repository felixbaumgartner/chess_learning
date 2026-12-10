"""Profile aggregation, puzzle deck, report and site, driven through the CLI on tiny games."""

import json

import pytest

from chesscoach import cli
from chesscoach.config import load_config

GAME_1 = """[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.12.01"]
[White "TestUser"]
[Black "Rival"]
[Result "0-1"]
[WhiteElo "1050"]
[BlackElo "1080"]
[TimeControl "600"]
[Termination "Rival won by checkmate"]
[Link "https://www.chess.com/game/live/111"]

1. e4 {[%clk 0:09:58]} e5 {[%clk 0:09:58]} 2. Bc4 {[%clk 0:09:55]} Nc6 {[%clk 0:09:55]} 3. Nf3 {[%clk 0:09:50]} Bc5 {[%clk 0:09:50]}
4. d3 {[%clk 0:09:45]} Qf6 {[%clk 0:09:45]} 5. Nc3 {[%clk 0:09:40]} d6 {[%clk 0:09:40]} 6. h3 {[%clk 0:09:35]} h6 {[%clk 0:09:35]}
7. a3 {[%clk 0:09:30]} a6 {[%clk 0:09:30]} 8. Nd5 {[%clk 0:09:25]} Qg6 {[%clk 0:09:25]} 9. Ba6 {[%clk 0:09:24]} bxa6 {[%clk 0:09:20]}
10. Nh4 {[%clk 0:09:23]} Qxg2 {[%clk 0:09:15]} 11. Qf3 {[%clk 0:09:22]} Qxf2+ {[%clk 0:09:10]} 12. Qxf2 {[%clk 0:09:21]} Bxf2+ {[%clk 0:09:05]} 0-1
"""

GAME_2 = """[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.12.02"]
[White "Other"]
[Black "TestUser"]
[Result "1-0"]
[WhiteElo "1020"]
[BlackElo "1042"]
[TimeControl "600"]
[Termination "Other won by checkmate"]
[Link "https://www.chess.com/game/live/222"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0
"""


@pytest.fixture()
def analysed(home, engine, tmp_path, capsys):
    f = tmp_path / "games.pgn"
    f.write_text(GAME_1 + "\n\n" + GAME_2)
    assert cli.main(["analyze", str(f), "--me", "TestUser", "--depth", "10"]) == 0
    capsys.readouterr()
    return home


def test_needs_to_know_who_you_are(home, tmp_path, capsys):
    f = tmp_path / "g.pgn"
    f.write_text(GAME_2)
    assert cli.main(["analyze", str(f), "--depth", "8"]) == 2
    assert "--as white|black" in capsys.readouterr().err


def test_analyze_writes_everything(analysed):
    home = analysed
    assert load_config()["usernames"] == ["TestUser"]
    assert (home / "data/games/cc-111.json").exists()
    assert (home / "data/games/cc-222.json").exists()
    assert (home / "games/2026-12-01_cc-111.pgn").exists()
    report = (home / "reports/cc-222.md").read_text()
    assert "Loss by checkmate" in report
    assert "3...Nf6??" in report
    assert "Allowed a forced checkmate" in report

    progress = (home / "PROGRESS.md").read_text()
    assert "Games analysed: 2 (0W 0D 2L)" in progress
    assert "Latest rapid rating seen: **1042**" in progress
    assert "## Current focus" in progress
    assert (home / "training/PLAN.md").read_text().startswith("# Training plan: 1050 to 1500")


def test_profile_and_puzzles(analysed, capsys):
    assert cli.main(["profile", "--json", "--no-site"]) == 0
    prof = json.loads(capsys.readouterr().out)
    assert prof["games"] == 2
    assert prof["record"] == {"win": 0, "draw": 0, "loss": 2}
    themes = {t["theme"]: t for t in prof["themes"]}
    assert "allowed_mate" in themes and "missed_free_piece" in themes
    assert abs(sum(t["share"] for t in prof["themes"]) - 100) < 1
    assert prof["goal"]["current_rating"] == 1042
    assert prof["by_color"]["white"]["games"] == 1
    assert prof["focus"] and prof["focus"][0]["habit"]

    puzzles = json.loads((analysed / "data/puzzles.json").read_text())
    ids = {p["id"] for p in puzzles}
    assert "cc-222-6" in ids  # 3...Nf6?? allowing Qxf7#
    scholar = next(p for p in puzzles if p["id"] == "cc-222-6")
    assert scholar["side"] == "b"
    assert scholar["played_uci"] == "g8f6"
    assert scholar["played_uci"] not in scholar["solutions"]
    assert scholar["last_move"] == "f1c4"


def test_site_contains_data_and_is_self_contained(analysed):
    html = (analysed / "docs/index.html").read_text()
    assert html.startswith("<!doctype html>")
    assert "__DATA__" not in html
    start = html.index('<script id="data" type="application/json">') + len('<script id="data" type="application/json">')
    payload = json.loads(html[start : html.index("</script>", start)].replace("<\\/", "</"))
    # Games analysed in the repo ship inside the page; the browser builds the views from them.
    assert [g["id"] for g in payload["games_full"]] == ["cc-111", "cc-222"]
    assert len(payload["games_full"][1]["plies"]) == 7
    assert set(payload["static"]) == {"themes", "flags", "groups", "opening_issues"}
    assert payload["static"]["themes"]["allowed_mate"]["habit"]
    assert payload["cfg"]["usernames"] == ["TestUser"]
    assert len(payload["plan"]["phases"]) == 4
    # The scripts carry the build stamp in their address, so that a new page never runs with old cached scripts.
    assert len(payload["build"]) == 12
    for script in ("app/chess.js", "app/core.js", "app/gym.js", "app/engine.js"):
        assert f'<script src="{script}?v={payload["build"]}"></script>' in html


def test_artifact_variant_has_no_document_wrapper(analysed, capsys):
    assert cli.main(["site", "--artifact"]) == 0
    frag = (analysed / "docs/dashboard.artifact.html").read_text()
    assert frag.startswith("<title>Chess Coach</title>")
    assert "<!doctype" not in frag.lower() and "<body" not in frag.lower()


def test_notes_and_reanalysis_guard(analysed, tmp_path, capsys):
    assert cli.main(["note", "cc-222", "Watch", "f7", "after", "Qh5."]) == 0
    assert "Watch f7 after Qh5." in (analysed / "reports/cc-222.md").read_text()
    f = tmp_path / "again.pgn"
    f.write_text(GAME_2)
    capsys.readouterr()
    assert cli.main(["analyze", str(f), "--depth", "8"]) == 0  # username remembered
    assert "already analysed" in capsys.readouterr().out
    # notes survive because the stored analysis was kept
    assert "Watch f7" in (analysed / "reports/cc-222.md").read_text()


def test_fen_command(home, engine, capsys):
    assert cli.main(["fen", "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3", "--depth", "10"]) == 0
    out = capsys.readouterr().out
    assert "Black to move" in out
    assert "Qxf7#" in out and "SERIOUS" in out


def test_empty_profile(home, capsys):
    assert cli.main(["profile"]) == 0
    assert "No games analysed yet" in capsys.readouterr().out
    assert (home / "docs/index.html").exists()


def test_goal_follows_time_control_and_typed_ratings(home):
    from chesscoach.profile import rating_points

    def g(cat, rating, date):
        return {"player_rating": rating, "date": date, "time_control": {"category": cat}}

    games = [g("blitz", 900, "2026-12-01"), g("rapid", 1060, "2026-12-02"), g("blitz", 950, "2026-12-05")]
    cfg = {"ratings": [{"date": "2026-12-04", "category": "rapid", "rating": 1085}]}
    assert [p["rating"] for p in rating_points(cfg, games, "rapid")] == [1060, 1085]
    assert [p["rating"] for p in rating_points({}, games, "blitz")] == [900, 950]

    assert cli.main(["config", "--goal-category", "blitz", "--rating", "1010"]) == 0
    cfg = load_config()
    assert cfg["goal_category"] == "blitz"
    assert cfg["ratings"][-1]["rating"] == 1010 and cfg["ratings"][-1]["category"] == "blitz"
