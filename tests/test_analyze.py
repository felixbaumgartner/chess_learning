"""End-to-end classification checks on positions where the right diagnosis is known."""

import re
from pathlib import Path

import chess
import pytest

from chesscoach.analyze import analyse_game, classify
from chesscoach.chessutil import balance, older_threat
from chesscoach.pgnio import cat_of, read_games, read_games_report, site_category
from chesscoach.profile import build_puzzles

DEPTH = 12


def run(engine, fen, moves, color, headers=""):
    pgn = f'[SetUp "1"]\n[FEN "{fen}"]\n{headers}\n{moves} *\n'
    (pg,) = read_games(pgn)
    return analyse_game(pg, color, engine, DEPTH)


def first_error(a):
    assert a["errors"], "expected the engine to flag an error"
    return a["errors"][0]


def test_classify_thresholds():
    assert classify(25) == "blunder"
    assert classify(12) == "mistake"
    assert classify(6) == "inaccuracy"
    assert classify(2) is None


def test_moved_piece_into_capture(engine):
    (pg,) = read_games("1. e4 e5 2. Bc4 Nf6 3. Ba6 bxa6 *")
    a = analyse_game(pg, chess.WHITE, engine, DEPTH)
    e = first_error(a)
    assert e["label"] == "3.Ba6"
    assert e["theme"] == "hung_piece_moved"
    assert e["class"] in ("mistake", "blunder")
    assert "bishop on a6" in e["explanation"]


def test_ignored_attack_on_piece(engine):
    (pg,) = read_games("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. a3 axb5 *")
    a = analyse_game(pg, chess.WHITE, engine, DEPTH)
    e = first_error(a)
    assert e["label"] == "4.a3"
    assert e["theme"] == "hung_piece_ignored"
    assert "missed_threat" in e["flags"]
    assert e["victim_square"] == "b5"


def test_removed_the_defender(engine):
    a = run(engine, "3r2k1/5pp1/7p/8/3N4/8/5PPP/3R2K1 w - - 0 1", "1. Re1 Rxd4 2. g3 Rd2", chess.WHITE)
    e = first_error(a)
    assert e["theme"] == "hung_piece_unguarded"
    assert e["victim_square"] == "d4"
    assert e["material_played"] <= -3


def test_bad_capture(engine):
    a = run(engine, "r5k1/pp3ppp/3p4/4n3/8/2N3P1/PP3P1P/4R1K1 w - - 0 1", "1. Rxe5 dxe5 2. Kg2 Rd8", chess.WHITE)
    e = first_error(a)
    assert e["theme"] == "bad_capture"
    assert e["material_played"] == -2


def test_allowed_fork(engine):
    a = run(engine, "6k1/pp3ppp/8/4n3/8/6P1/PP3P1P/3Q2K1 w - - 0 1", "1. Qd4 Nf3+ 2. Kg2 Nxd4", chess.WHITE)
    e = first_error(a)
    assert e["theme"] == "allowed_tactic"
    assert e["motif"] == "fork"
    assert e["class"] == "blunder"


def test_missed_fork(engine):
    a = run(engine, "6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1 b - - 0 1", "1... h6 2. Kg2 Kh7", chess.BLACK)
    e = first_error(a)
    assert e["theme"] == "missed_tactic"
    assert e["motif"] == "fork"
    assert e["best_san"] == "Nf3+"
    assert "missed_threat" not in e["flags"]


def test_missed_free_piece(engine):
    a = run(engine, "r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", "1. h3 Nc6 2. Kg2 Rd8", chess.WHITE)
    e = first_error(a)
    assert e["theme"] == "missed_free_piece"
    assert e["best_san"] == "Rxe5"
    assert e["solutions"] == ["e1e5"]


def test_allowed_back_rank_mate(engine):
    a = run(engine, "4r1k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", "1. Rd7 Re1#", chess.WHITE)
    e = first_error(a)
    assert e["theme"] == "allowed_mate"
    assert e["motif"] == "back_rank_mate"
    assert "mate in 1" in e["explanation"]
    assert a["plies"][-1]["eval"] == "#-1"


def test_missed_mate(engine):
    a = run(engine, "4r1k1/5ppp/8/8/8/8/3R1PPP/6K1 b - - 0 1", "1... h6 2. Kf1 Kh7", chess.BLACK)
    e = first_error(a)
    assert e["theme"] == "missed_mate"
    assert e["best_san"] == "Re1#"


def test_scholars_mate_from_blacks_side(engine):
    pgn = '[White "Opp"]\n[Black "Me"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n'
    (pg,) = read_games(pgn)
    a = analyse_game(pg, chess.BLACK, engine, DEPTH)
    assert a["result"] == "loss"
    e = [x for x in a["errors"] if x["label"] == "3...Nf6"][0]
    assert e["theme"] == "allowed_mate"
    assert e["class"] == "blunder"
    assert "missed_threat" in e["flags"]
    assert a["player_summary"]["blunder"] == 1
    assert a["opponent_summary"]["blunder"] == 0


def test_time_flags_and_summary(engine):
    headers = '[TimeControl "600"]\n[White "Me"]\n[Black "Opp"]\n[Result "0-1"]'
    moves = (
        "1. Kh1 {[%clk 0:09:50]} 1... Kh8 {[%clk 0:09:50]} "
        "2. Kg1 {[%clk 0:09:40]} 2... Kg8 {[%clk 0:09:40]} "
        "3. Kh1 {[%clk 0:09:30]} 3... Kh8 {[%clk 0:09:30]} "
        "4. Kg1 {[%clk 0:09:20]} 4... Kg8 {[%clk 0:09:20]} "
        "5. Kh1 {[%clk 0:09:10]} 5... Kh8 {[%clk 0:09:10]} "
        "6. Kg1 {[%clk 0:09:00]} 6... Kg8 {[%clk 0:09:00]} "
        "7. Qd4 {[%clk 0:08:59]} 7... Nf3+ {[%clk 0:08:50]} "
        "8. Kg2 {[%clk 0:08:40]} 8... Nxd4 {[%clk 0:08:45]}"
    )
    a = run(engine, "6k1/pp3ppp/8/4n3/8/6P1/PP3P1P/3Q2K1 w - - 0 1", moves, chess.WHITE, headers)
    e = [x for x in a["errors"] if x["played_san"] == "Qd4"][0]
    assert e["spent"] == 1.0
    assert "too_fast" in e["flags"]
    assert "while_winning" in e["flags"]
    assert a["time"]["fast_errors"] >= 1
    assert a["story"]["threw_win"] is True
    assert a["result"] == "loss"
    assert a["time"]["clock_left"] == 520.0


def test_opening_review_flags(engine):
    pgn = (
        '[White "Me"]\n[Black "Opp"]\n[Result "*"]\n\n'
        "1. e4 e5 2. Qh5 Nc6 3. Qf3 Nf6 4. Qg3 d6 5. Qe3 Be7 6. a3 O-O 7. h3 a6 8. b3 b5 "
        "9. g3 Bb7 10. a4 b4 11. d3 d5 12. f3 Qd7 13. Kd1 Rad8 14. Ke1 Rfe8 15. Kd1 h6 *\n"
    )
    (pg,) = read_games(pgn)
    a = analyse_game(pg, chess.WHITE, engine, 8)
    issues = a["opening_review"]["issues"]
    assert "early_queen" in issues
    assert "moved_piece_twice" in issues
    assert "slow_development" in issues
    assert "never_castled" in issues
    assert "too_many_pawn_moves" in issues
    assert a["opening_review"]["minors_developed_by_10"] == 0
    # Fens are stored for every ply so the viewer never needs a move generator.
    assert len(a["plies"]) == 30 and all(p["fen"] for p in a["plies"])


def test_desperado_capture_counts_everything_lost(engine):
    """From a real game: up a piece with the queen attacked, White played Bxf7+ and lost
    both bishops. The material count must follow the in-between check to the end."""
    fen = "r2q1rk1/p1p1ppbp/1p4p1/2n1P3/2B1QB2/2P2P2/PP4PP/R3K1NR w KQ - 1 15"
    a = run(engine, fen, "15. Bxf7+ Rxf7 16. Qc4 Nd3+ 17. Ke2 Nxf4+", chess.WHITE)
    e = first_error(a)
    assert e["label"] == "15.Bxf7+"
    assert e["theme"] == "bad_capture"
    assert e["class"] == "blunder"
    assert e["material_played"] <= -5
    assert "while_winning" in e["flags"]


def test_threat_positions(engine):
    (pg,) = read_games("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. a3 axb5 *")
    a = analyse_game(pg, chess.WHITE, engine, DEPTH)
    t = next(x for x in a["threats"] if x["ply"] == 7)
    assert t["accept"] == ["a6b5"]
    assert t["outcome"] == "missed" and t["handled"] is False
    assert "wins the bishop on b5" in t["text"]
    assert t["last_label"] == "3...a6"

    pgn = '[White "Opp"]\n[Black "Me"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n'
    (pg,) = read_games(pgn)
    a = analyse_game(pg, chess.BLACK, engine, DEPTH)
    t = next(x for x in a["threats"] if x["ply"] == 6)
    assert t["mate"] and t["accept"] == ["h5f7"] and t["outcome"] == "missed"
    assert not any(x["ply"] == 4 for x in a["threats"])  # 2.Qh5 only attacks a pawn
    assert a["v"] == 3


def test_no_threat_drill_when_the_engine_has_something_stronger(engine):
    """42.Rxf4 leaves the bishop on d5 to be taken, but what White is really after is 43.Rxf7+ Kxf7
    44.h8=Q. A drill that takes Rxd5 for "the threat" would call the real one wrong: none is made."""
    fen = "8/ppp2pkP/4n1p1/1P1b4/5p2/P6P/3R1R1K/4r3 w - - 0 42"
    a = run(engine, fen, "42. Rxf4 Nxf4", chess.BLACK)
    assert a["threats"] == []


def test_no_threat_drill_when_something_bigger_was_hanging(engine):
    # 1.Ra2 leaves the queen to the bishop on g7; 1...g4 then attacks the knight as well.
    cur = "5rk1/4qpbp/8/8/3Q2p1/5N2/R4PPP/6K1 w - - 0 2"
    prev = "5rk1/4qpbp/8/6p1/3Q4/5N2/R4PPP/6K1 b - - 1 1"
    assert older_threat(chess.Board(cur), chess.Board(prev)) == 6
    ruy = chess.Board("r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4")
    assert older_threat(ruy, chess.Board("r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3")) == 0
    a = run(engine, "5rk1/4qpbp/8/6p1/3Q4/5N2/5PPP/R5K1 w - - 0 1", "1. Ra2 g4 2. Qd3 gxf3", chess.WHITE)
    a.setdefault("opponent_name", "x")
    assert not any(p["kind"] == "threat" and p["fen"] == cur for p in build_puzzles([a]))


def test_follow_up_moves(engine):
    a = run(engine, "6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1 b - - 0 1", "1... h6 2. Kg2 Kh7", chess.BLACK)
    e = first_error(a)
    assert e["best_san"] == "Nf3+"
    assert e["follow"], "expected a second move to find"
    assert "f3d2" in e["follow"][0]["accept"]


# ---- reading PGN text: what is a game, and what is said about the ones left out (twin of tests/js/test_core.js) ----


def head(extra="", moves=""):
    return (
        '[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.12.09"]\n[White "Tester"]\n[Black "Rival"]\n[Result "*"]\n'
        f"{extra}\n{moves}\n"
    )


def sans(pg):
    board = pg.game.board()
    out = []
    for mv in pg.moves:
        out.append(board.san(mv))
        board.push(mv)
    return " ".join(out)


def test_pgn_reader_leaves_out_variant_games():
    text = "\n".join(
        [
            head('[Variant "Chess960"]\n[SetUp "1"]\n[FEN "bnrqkrnb/pppppppp/8/8/8/8/PPPPPPPP/BNRQKRNB w KQkq - 0 1"]\n', "1. e4 e5 *"),
            head('[Variant "Crazyhouse"]\n', "1. e4 e5 2. Nf3 *"),
            head('[Variant "Standard"]\n', "1. d4 d5 *"),
            head('[Variant "From Position"]\n[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n', "1. e4 *"),
        ]
    )
    games, variants, broken = read_games_report(text)
    assert variants == 2
    assert [sans(g) for g in games] == ["d4 d5", "e4"]
    assert broken == []
    assert [len(g.moves) for g in read_games(text)] == [2, 1]
    # A Chess960 start position is known by its castling rights even without the header.
    games, variants, broken = read_games_report(
        head('[SetUp "1"]\n[FEN "bnrqkrnb/pppppppp/8/8/8/8/PPPPPPPP/BNRQKRNB w KQkq - 0 1"]\n', "1. e4 e5 *")
    )
    assert (len(games), variants, broken) == (0, 1, [])
    games, variants, broken = read_games_report(head('[SetUp "1"]\n[FEN "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"]\n', "1. O-O O-O-O *"))
    assert ([sans(g) for g in games], variants) == (["O-O O-O-O"], 0)


def test_pgn_reader_castling_written_with_zeros():
    games, variants, broken = read_games_report(head("", "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 Nf6 5. d3 d6 6. Nc3 Be6 7. Bg5 Qd7 8. a3 0-0-0 *"))
    assert broken == [] and len(games) == 1
    assert games[0].moves[6].uci() == "e1g1" and games[0].moves[15].uci() == "e8c8"


def test_pgn_reader_refuses_a_game_with_an_unplayable_move():
    text = "\n".join(
        [
            head("", "1. e4 e5 2. Qxz9 Nc6 3. Nf3 *"),
            head("", "1. e4 e5 2. Nf3 Nc6 *"),
            head('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/3R4/4K3 b - - 0 33"]\n', "33... Ke7 34. Rd9 *"),
        ]
    )
    games, variants, broken = read_games_report(text)
    assert [sans(g) for g in games] == ["e4 e5 Nf3 Nc6"]
    assert [b["move"] for b in broken] == ["2.Qxz9", "34.Rd9"]
    assert (broken[0]["white"], broken[0]["black"]) == ("Tester", "Rival")
    # Words in the move text are not skipped as if they were noise: the game is refused at the first of them.
    games, _, broken = read_games_report(head("", "1. e4 is best by test e5 *"))
    assert games == [] and broken[0]["move"] == "1...is"
    games, _, broken = read_games_report(head("", "1. e4 e5 2. Ke3 Nc6 *"))
    assert games == [] and broken[0]["move"] == "2.Ke3"
    # Text that is not a game at all is not reported as a game with a bad move.
    assert read_games_report("hello there") == ([], 0, [])


def test_pgn_reader_annotation_signs_and_game_boundaries():
    games, _, broken = read_games_report(head("", "1. e4 $1 d5 !? 2. e5 +/- f5 3. exf6 e.p. !! Nxf6 = 4. Nf3 1/2-1/2"))
    assert broken == [] and sans(games[0]) == "e4 d5 e5 f5 exf6 Nxf6 Nf3"
    games, _, broken = read_games_report("1. e4 e5 2. Nf3 Nc6")
    assert broken == [] and len(games) == 1 and len(games[0].moves) == 4
    games, _, broken = read_games_report("1.e4! e5?! 2.Nf3 Nc6 (2... d6 3. d4) 3.Bb5 {[%clk 0:09:58]} a6 ; the rest of this line Qxz9\n4.Ba4 *")
    assert broken == [] and sans(games[0]) == "e4 e5 Nf3 Nc6 Bb5 a6 Ba4" and games[0].clocks[4] == 598.0
    # Two games without an [Event] line are two games; two games run together on one line are not one game.
    games, _, broken = read_games_report('[White "A"]\n[Black "B"]\n\n1. e4 e5 *\n\n[White "C"]\n[Black "D"]\n\n1. d4 d5 *\n')
    assert [sans(g) for g in games] == ["e4 e5", "d4 d5"] and broken == []
    games, _, broken = read_games_report("1. e4 e5 1-0 1. d4 d5 0-1")
    assert games == [] and [b["move"] for b in broken] == ["2.d4"]


def test_thirty_minute_chess_com_game_is_rapid(engine):
    (pg,) = read_games(head('[TimeControl "1800"]\n[Link "https://www.chess.com/game/live/777000111"]\n', "1. e4 e5 2. Nf3 Nc6 *"))
    cc = analyse_game(pg, chess.WHITE, engine, 8)
    assert cc["id"] == "cc-777000111" and cc["time_control"]["category"] == "rapid"
    (pg,) = read_games(
        '[Event "Rated game"]\n[Site "https://lichess.org/abcdefgh"]\n[Date "2026.12.09"]\n[White "Tester"]\n[Black "Rival"]\n'
        '[Result "*"]\n[TimeControl "1800+0"]\n\n1. e4 e5 2. Nf3 Nc6 *\n'
    )
    assert analyse_game(pg, chess.WHITE, engine, 8)["time_control"]["category"] == "classical"
    assert site_category("classical", True) == "rapid" and site_category("classical", False) == "classical"
    assert site_category("blitz", True) == "blitz"
    # A game stored before the rule was known is read by it all the same.
    assert cat_of({"id": "cc-1", "link": "", "time_control": {"category": "classical"}}) == "rapid"
    assert cat_of({"id": "x1", "link": "https://www.chess.com/game/live/5", "time_control": {"category": "classical"}}) == "rapid"
    assert cat_of({"id": "li-abcdefgh", "link": "https://lichess.org/abcdefgh", "time_control": {"category": "classical"}}) == "classical"
    assert cat_of({"id": "cc-3"}) == "unknown"


NUMBER = r"(a pawn|\d+ points of material)"


def _points_said(text):
    return 1 if text == "a pawn" else int(text.split()[0])


def _count_on_line(fen, first_uci, san_line, pov):
    """The material `pov` nets when the moves are simply played out and counted."""
    b = chess.Board(fen)
    start = balance(b, pov)
    if first_uci:
        b.push_uci(first_uci)
    for token in san_line.split():
        san = re.sub(r"^\d+\.(\.\.)?", "", token)
        if san:
            b.push_san(san)
    return balance(b, pov) - start


def counted_claims(error, pov):
    """Every "N points" in an explanation that stands next to a line, with the count that line really shows."""
    text = error["explanation"].split(" You also had ")[0]
    out = []
    m = re.search(r"loses material: after (.+) you come out " + NUMBER + r" worse off\.$", text)
    if m:
        out.append((-_points_said(m.group(2)), _count_on_line(error["fen"], error["played_uci"], m.group(1), pov)))
    m = re.search(r"(?:that|which) wins " + NUMBER + r": (.+)\.$", text)
    if m:
        out.append((-_points_said(m.group(1)), _count_on_line(error["fen"], error["played_uci"], m.group(2), pov)))
    m = re.search(r" winning " + NUMBER + r": (.+)\.$", text)
    if m:
        out.append((_points_said(m.group(1)), _count_on_line(error["fen"], None, m.group(2), pov)))
    return out


def test_a_number_of_points_can_be_counted_on_the_line_printed_next_to_it(engine):
    """From a review of the app: "after 15...Rxf7 16. Qc2 Nd3+ 17. Kf1 Nxf4 18. Rd1 Qc8 19. Ne2 you come
    out 6 points of material worse off" next to a line that loses 5. The habit text tells the player to
    count along the line, so the number has to be the one they get."""
    root = Path(__file__).resolve().parent.parent
    games = read_games((root / "tests" / "fixtures" / "lichess_blitz.pgn").read_text())
    games += read_games((root / "examples" / "sample_games.pgn").read_text())[:3]
    checked = 0
    for pg in games:
        for color in (chess.WHITE, chess.BLACK):
            for e in analyse_game(pg, color, engine, 10)["errors"]:
                for said, counted in counted_claims(e, color):
                    assert said == counted, f"{e['label']}: {e['explanation']} (the line shows {counted})"
                    checked += 1
    assert checked >= 5, f"only {checked} explanations with a number were found to check"
    # The desperado from the same review, on its own.
    fen = "r2q1rk1/p1p1ppbp/1p4p1/2n1P3/2B1QB2/2P2P2/PP4PP/R3K1NR w KQ - 1 15"
    e = first_error(run(engine, fen, "15. Bxf7+ Rxf7 16. Qc4 Nd3+ 17. Ke2 Nxf4+", chess.WHITE))
    assert e["explanation"].startswith("15.Bxf7+ loses material: ")
    # While a pawn is still hanging at the end of the line there is no honest number, and none is given.
    assert all(said == counted for said, counted in counted_claims(e, chess.WHITE)), e["explanation"]
    assert ("points of material" in e["explanation"]) == bool(counted_claims(e, chess.WHITE))
