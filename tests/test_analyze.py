"""End-to-end classification checks on positions where the right diagnosis is known."""

import json
import re
from pathlib import Path

import chess
import pytest

from chesscoach.analyze import _describe, analyse_game, classify, round1
from chesscoach.engine import Eval, fixed1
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


def test_pawn_taken_en_passant_is_named_where_it_stood(engine):
    # 1.f4 gxf3: the pawn that is lost stood on f4; f3 is only where the capturing pawn lands.
    a = run(engine, "8/5pk1/8/8/4p1p1/6P1/5P1P/6K1 w - - 0 1", "1. f4 gxf3 2. Kf2 Kg6", chess.WHITE)
    e = first_error(a)
    assert e["theme"] == "hung_piece_moved"
    assert e["victim_square"] == "f4"
    assert "pawn on f4" in e["explanation"] and "en passant" in e["explanation"] and "on f3" not in e["explanation"]
    # Here the pawn that lands on f3 forks queen and rook: the pawn is the least of it.
    a = run(engine, "3q2k1/ppp2ppp/3p4/4n3/6p1/8/PPP1QPRP/7K w - - 0 1", "1. f4 gxf3 2. Qxf3 Nxf3", chess.WHITE)
    e = first_error(a)
    assert e["theme"] == "allowed_tactic"
    assert "gxf3" in e["explanation"] and not re.search(r"pawn on f[34]|wins the pawn", e["explanation"])
    assert e["material_played"] <= -4


def test_first_capture_is_not_the_story_when_the_line_wins_far_more(engine):
    # 17...Qd4 puts the queen in front of the rook. The engine may take a pawn with check first
    # (18.Qxh7+ Kf8 19.Rxd4): whichever line it prints, the text is about the queen, never that pawn.
    fen = "2b1r1k1/2pn1p1p/2pp1q2/p7/4P1PQ/P1N5/1PP1BP2/2KR3R b - - 0 17"
    e = first_error(run(engine, fen, "17... Qd4 18. Qxh7+ Kf8 19. Rxd4", chess.BLACK))
    assert "wins the pawn" not in e["explanation"]
    assert re.search(r"queen on d4|wins (8|9|10) points|wins material: .*Rxd4", e["explanation"]), e["explanation"]
    assert e["theme"] in ("hung_piece_moved", "allowed_tactic")
    assert e["material_played"] <= -8


def test_a_mate_that_was_there_is_said_with_what_the_move_lost(engine):
    e = first_error(run(engine, "7k/6pp/1p6/1rp3P1/p4R1P/P3P3/1P4P1/6K1 w - - 3 31", "31. g6 hxg6", chess.WHITE))
    assert "missed_mate" in e["flags"]
    assert "You also had checkmate in one move: 31.Rf8#." in e["explanation"]
    fen = "r3k3/p2q2pr/1p1np3/3p3p/2P5/5Q2/PP4PP/R1B2R1K w q - 1 22"
    e = first_error(run(engine, fen, "22. Qe4 Nxe4", chess.WHITE))
    assert "queen on e4" in e["explanation"]
    assert "You also had checkmate in one move: 22.Qf8#." in e["explanation"]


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
    # Two bishops (six points) for the f7 pawn and at most one more pawn, whichever line the engine prints.
    # (The exact count on one fixed line is pinned in test_chessutil.)
    assert e["material_played"] <= -4, (e["refutation"], e["explanation"])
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
    assert a["v"] == 4


def test_threat_drill_has_one_answer_and_it_is_the_engines(engine):
    """From a review of the app. 18...f5 attacks the knight on e4 with a pawn and a knight. ...fxe4 wins it;
    ...Nxe4 unguards d8 and the bishop on h4 takes the queen. The drill accepted both and said both win."""
    fen = "1r1qr1k1/ppp2pp1/3bb2p/1Q2p1n1/4N2B/8/PPB2PPP/2KR3R b - - 9 18"
    a = run(engine, fen, "18... f5 19. Nc5 Bxa2", chess.WHITE)
    t = next(x for x in a["threats"] if x["ply"] == 2)
    assert t["accept"] == ["f5e4"] and t["threat_san"] == "fxe4"
    assert t["text"].startswith("fxe4 ") and "the knight on e4" in t["text"] and "Nxe4" not in t["text"]
    (d,) = [p for p in build_puzzles([a]) if p["kind"] == "threat" and p["id"].endswith("-t2")]
    assert d["solutions"] == ["f5e4"]
    assert d["prompt"] == "Your opponent just played 18...f5. What is the threat? Play the move they want to make next."


def test_no_threat_drill_says_wins_when_the_engines_line_wins_nothing(engine):
    """Caro-Kann, after 5.Ng3: by the count on f5 alone "Nxf5 wins the bishop", but 6.Nxf5 Qa5+ wins the
    knight back. Either no drill is made of it, or it says what is taken and no more."""
    (pg,) = read_games("1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. h4 h6 *")
    a = analyse_game(pg, chess.BLACK, engine, DEPTH)
    for t in a["threats"]:
        if t["ply"] == 10:
            assert t["text"] == "Nxf5 takes the bishop on f5", t["text"]


def test_a_threat_left_on_by_an_inaccuracy_is_not_called_fine(engine):
    """From a review of the app: 32...f6 attacks the knight, 33.Bxe6 leaves it there and is graded an
    inaccuracy in the same record, and the drill said the move "was fine: you had something stronger"."""
    fen = "1k1r1r2/1bq2p2/pp2p1p1/4N2p/P1BP3P/4Q1R1/2P2PP1/1R4K1 b - - 0 32"
    a = run(engine, fen, "32... f6 33. Bxe6 fxe5", chess.WHITE)
    t = next(x for x in a["threats"] if x["ply"] == 2)
    klass = a["plies"][1]["class"]
    assert t["accept"] == ["f6e5"]
    assert t["outcome"] == {"inaccuracy": "allowed_slip", None: "allowed_ok"}.get(klass, "missed"), (klass, t["outcome"])
    assert t["handled"] is (t["outcome"] != "missed")
    # The sentence for each outcome, whatever the engine made of the move this time.
    said = {}
    for outcome in ("dealt", "dealt_but_error", "allowed_ok", "allowed_slip", "missed"):
        t["outcome"], t["best_san"] = outcome, "Nxg6"
        (d,) = [p for p in build_puzzles([a]) if p["kind"] == "threat" and p["id"].endswith("-t2")]
        said[outcome] = d["explanation"].split("In the game you played 33.Bxe6")[1]
    assert said == {
        "dealt": ", which dealt with it.",
        "dealt_but_error": ", which stopped the threat but was a mistake for another reason; Nxg6 was better.",
        "allowed_ok": ", which was fine: you had something stronger than defending.",
        "allowed_slip": ", which left the threat on the board and gave up a little; Nxg6 was better.",
        "missed": ", which did not deal with it. The engine's answer was Nxg6.",
    }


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
    return " ".join(pg.sans)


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
    # A variant python-chess has no board for (it raised on it) is left out like any other, and the rest of the file is read.
    text = "\n".join([head('[Variant "Bughouse"]\n', "1. e4 e5 *"), head("", "1. c4 c5 *"), head('[Variant "Duck Chess"]\n', "1. d4 *")])
    games, variants, broken = read_games_report(text)
    assert ([sans(g) for g in games], variants, broken) == (["c4 c5"], 2, [])
    assert read_games_report(head('[Variant "Bughouse"]\n', "1. e4 e5 *"))[1] == 1


def test_games_of_one_day_go_by_the_time_they_were_played():
    from chesscoach.store import played_at, sort_games

    def game(gid, date, analysed, tags=""):
        return {"id": gid, "date": date, "analysed_at": analysed, "pgn": tags + "\n1. e4 e5 *\n"}

    # An import analyses the newest game first: the evening game was analysed before the morning one.
    evening = game("b", "2026-12-09", "2026-12-10T08:00:00", '[UTCDate "2026.12.09"]\n[UTCTime "19:30:05"]\n')
    morning = game("a", "2026-12-09", "2026-12-10T08:00:09", '[UTCDate "2026.12.09"]\n[UTCTime "7:15:00"]\n')
    chesscom = game("c", "2026-12-09", "2026-12-10T08:00:20", '[EndDate "2026.12.09"]\n[EndTime "12:00:00 PST"]\n')
    untimed = game("d", "2026-12-09", "2026-12-01T00:00:00")
    earlier = game("e", "2026-12-08", "2026-12-11T00:00:00")
    assert played_at(morning) == "2026-12-09T07:15:00" and played_at(chesscom) == "2026-12-09T12:00:00" and played_at(untimed) == ""
    assert [g["id"] for g in sort_games([evening, untimed, chesscom, morning, earlier])] == ["e", "a", "c", "b", "d"]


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


def direction_claims(error, pov):
    """Every "wins material" / "loses material" without a number that stands next to a line: the side it
    names (+1 the player, -1 the opponent) and what the line shows for the player when it is counted."""
    text = error["explanation"].split(" You also had ")[0]
    out = []
    for pattern, first, sign in (
        (r"(?:that|which) wins material: (.+)\.$", True, -1),
        (r" loses material: (?!after )(.+)\.$", True, -1),
        (r"simply wins material: .*\((.+)\)\.$", False, 1),
        (r" winning material: (.+)\.$", False, 1),
    ):
        m = re.search(pattern, text)
        if m:
            out.append((sign, _count_on_line(error["fen"], error["played_uci"] if first else None, m.group(1), pov)))
    return out


def counted_claims(error, pov):
    """Every "N points" in an explanation that stands next to a line, with the count that line really shows."""
    text = error["explanation"].split(" You also had ")[0]
    out = []
    m = re.search(r"after (.+) you come out " + NUMBER + r" worse off\.$", text)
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
                # Without a number, the printed line must still end with the side it names ahead.
                for sign, counted in direction_claims(e, color):
                    assert counted * sign > 0, f"{e['label']}: {e['explanation']} (the line shows {counted})"
    assert checked >= 5, f"only {checked} explanations with a number were found to check"
    # The desperado from the same review, on its own.
    fen = "r2q1rk1/p1p1ppbp/1p4p1/2n1P3/2B1QB2/2P2P2/PP4PP/R3K1NR w KQ - 1 15"
    e = first_error(run(engine, fen, "15. Bxf7+ Rxf7 16. Qc4 Nd3+ 17. Ke2 Nxf4+", chess.WHITE))
    assert e["explanation"].startswith("15.Bxf7+ loses material: ")
    # While a pawn is still hanging at the end of the line there is no honest number, and none is given.
    assert all(said == counted for said, counted in counted_claims(e, chess.WHITE)), e["explanation"]
    assert ("points of material" in e["explanation"]) == bool(counted_claims(e, chess.WHITE))


def test_one_explanation_for_one_engine_answer_in_both_twins():
    """tests/fixtures/describe_cases.json: what the engine said about a move, and the explanation both twins
    must make of it, word for word (tests/js/test_core.js reads the same file)."""
    root = Path(__file__).resolve().parent.parent
    cases = json.loads((root / "tests" / "fixtures" / "describe_cases.json").read_text())
    assert len(cases) >= 19
    told = {}
    for c in cases:
        before = chess.Board(c["fen"])
        played = chess.Move.from_uci(c["played"])
        after = before.copy()
        after.push(played)
        ev = lambda e: Eval(cp=e["cp"], mate=e["mate"], pv=[chess.Move.from_uci(u) for u in e["pv"]])  # noqa: E731
        threat = chess.Move.from_uci(c["threat"]) if c["threat"] else None
        got = _describe(before, after, played, ev(c["best"]), ev(c["after"]), threat, c["threat_real"], c["opp_erred"], c["held"])
        assert got == c["expect"], c["name"]
        told[c["name"]] = got
    # The ones a review of the app found, by hand.
    e = told["the queen stood to be taken: the check that comes first is not a skewer"]
    assert e["motif"] is None and e["theme"] == "hung_piece_moved"
    assert e["explanation"] == "18.Qf5 puts your queen on f5, where it can be taken: after 18...Rd1+ 19. Ke2 gxf5 you come out 9 points of material worse off."
    # The knight could be taken by a pawn at once: the pin the engine plays first wins nothing the capture did not.
    e = told["a knight put where a pawn takes it is the story, not the pin the engine plays first"]
    assert e["theme"] == "hung_piece_moved" and e["motif"] is None and "pin" not in e["explanation"], e
    # The engine takes it only after its pin: the capture is not claimed to work at once, the line is told.
    assert e["explanation"] == "10...Nc6 puts your knight on c6, where it can be taken: after 11. Bb5 Bd7 12. dxc6 bxc6 13. Bd3 you come out 2 points of material worse off."
    # The rook was attacked but defended; the move took its defender away. Taking it before won nothing.
    e = told["a defended rook whose defender walks away was left without protection, not already under attack"]
    assert e["theme"] == "hung_piece_unguarded" and "already under attack" not in e["explanation"], e
    e = told["the rook that pins is taken at once: a tactic, not a pin"]
    assert e["motif"] is None and e["explanation"] == "17...Rxe1 was a tactic winning a pawn: 17...Rxe1 18. Qxe1 cxd5."
    e = told["the queen is taken and a queen is taken back: told by the line"]
    assert e["explanation"] == (
        "10.Qd5 puts your queen on d5, where it can be taken: after 10...Nxd5 11. Bxe7 Nxe7 you come out 3 points of material worse off."
    )
    e = told["a line that never calms down is printed to where the count stands (the queens come off later)"]
    assert e["theme"] == "missed_free_piece"
    assert e["explanation"] == "33.Nxg6 simply wins material: the pawn on g6 was not properly defended (33. Nxg6 Rg8 34. Bxe6 Rde8)."
    e = told["nothing is lost on the printed line: no claim about material"]
    assert e["theme"] == "allowed_tactic" and "material" not in e["explanation"]
    assert e["explanation"].startswith("11...Rb8 allows 12.Bf4, which is the problem: ") and e["explanation"].endswith(" 11...Qd5 was stronger.")
    e = told["a win the engine's line stops short of showing is not claimed"]
    assert e["theme"] == "missed_tactic" and e["motif"] is None and e["explanation"].startswith("1...Nf3+ was stronger. Engine line: 1...Nf3+ 2. Kf1.")
    assert told["a fork that the line cashes in is named"]["motif"] == "fork"


def test_numbers_are_rounded_the_way_the_app_rounds_them():
    # A quarter of a pawn is +0.3 in the app (a tie goes away from zero); Python's own formatting said +0.2.
    assert [fixed1(cp) for cp in (25, -25, 75, 15, 0, -4, 1234, -1000)] == ["+0.3", "-0.3", "+0.8", "+0.1", "+0.0", "-0.0", "+12.3", "-10.0"]
    # 12.25 is 12.3 in the app (a half goes up); Python's round gives 12.2.
    assert [round1(x) for x in (12.25, 0.05, 7.0, -0.25, 3.14)] == [12.3, 0.1, 7.0, -0.2, 3.1]


def test_the_stored_game_has_what_the_app_stores(engine):
    pgn = '[Event "x"]\n[White "Me"]\n[Black "Opp"]\n[Date "2026.12.01"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 *\n'
    (pg,) = read_games(pgn)
    a = analyse_game(pg, chess.WHITE, engine, 8)
    assert a["pgn"] == pg.pgn and "1. e4 e5 2. Nf3 Nc6" in a["pgn"]
    # The en passant square is written after every double step, as the app writes it.
    assert a["plies"][0]["fen"] == "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1"
    assert a["plies"][2]["fen"].split()[3] == "-"

