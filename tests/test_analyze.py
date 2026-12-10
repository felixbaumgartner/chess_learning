"""End-to-end classification checks on positions where the right diagnosis is known."""

import chess
import pytest

from chesscoach.analyze import analyse_game, classify
from chesscoach.chessutil import older_threat
from chesscoach.pgnio import read_games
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
    assert a["v"] == 2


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
