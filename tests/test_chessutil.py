import chess

from chesscoach.chessutil import (
    balance,
    detect_motif,
    hanging_pieces,
    line_material,
    settle,
    pass_turn,
    phase_of,
    see,
)


def mv(board, san):
    return board.parse_san(san)


def test_see_free_piece_and_defended_piece():
    b = chess.Board("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1")
    assert see(b, mv(b, "Rxe5")) == 3
    b = chess.Board("r5k1/pp3ppp/3p4/4n3/8/2N3P1/PP3P1P/4R1K1 w - - 0 1")
    assert see(b, mv(b, "Rxe5")) == -2  # rook for knight
    assert b.fen() == "r5k1/pp3ppp/3p4/4n3/8/2N3P1/PP3P1P/4R1K1 w - - 0 1"  # board restored


def test_see_counts_the_whole_exchange():
    # Knight on d4 attacked by a rook, defended by a rook: taking loses the exchange.
    b = chess.Board("3r2k1/5pp1/7p/8/3N4/8/5PPP/3R2K1 b - - 0 1")
    assert see(b, mv(b, "Rxd4")) == -2


def test_hanging_pieces_ignores_side_to_move():
    b = chess.Board("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 b - - 0 1")
    hp = hanging_pieces(b, chess.BLACK)
    assert [h["square"] for h in hp] == ["e5"]
    assert hanging_pieces(b, chess.WHITE) == []


def test_pass_turn_refuses_when_in_check():
    assert pass_turn(chess.Board("4k3/8/8/8/8/8/4r3/4K3 w - - 0 1")) is None
    flipped = pass_turn(chess.Board())
    assert flipped.turn == chess.BLACK


def test_line_material_reads_after_the_exchange():
    b = chess.Board("6k1/pp3ppp/8/4n3/8/6P1/PP3P1P/3Q2K1 w - - 0 1")
    line = [b.parse_san("Qd4")]
    b2 = b.copy()
    for san in ["Qd4", "Nf3+", "Kg2", "Nxd4"]:
        m = b2.parse_san(san)
        if san != "Qd4":
            line.append(m)
        b2.push(m)
    assert line_material(b, line, chess.WHITE) == -9
    assert line_material(b, line, chess.BLACK) == 9
    assert balance(b, chess.WHITE) == 6


def test_line_material_settles_pending_capture():
    # Line stops right after a capture that can be recaptured: knight for knight is even.
    b = chess.Board("r5k1/pp3ppp/3p4/4n3/8/2N3P1/PP3PKP/4R3 w - - 0 1")
    assert line_material(b, [b.parse_san("Rxe5")], chess.WHITE) == -2


def test_line_material_follows_a_quiet_fork():
    # Knight forks queen and rook without check; the material only drops two plies later.
    b = chess.Board("6k1/5ppp/8/8/3n4/8/3Q1PPP/R5K1 w - - 0 1")
    line = [chess.Move.from_uci(u) for u in ("h2h3", "d4b3", "d2e3", "b3a1")]
    assert line_material(b, line, chess.WHITE) == -5


def test_line_material_follows_a_check_that_comes_next():
    # From a real game: Bxf7+ Rxf7, Qd4 Nd3+ and the knight takes the second bishop. The count used to
    # stop in front of the check, at two points.
    b = chess.Board("r2q1rk1/p1p1ppbp/1p4p1/2n1P3/2B1QB2/2P2P2/PP4PP/R3K1NR w KQ - 1 15")
    line = [chess.Move.from_uci(u) for u in ("c4f7", "f8f7", "e4d4", "c5d3", "e1f1", "d3f4", "g2g3", "d8d4", "c3d4")]
    assert settle(b, line, chess.WHITE) == (-5, 6, True)


def test_motif_fork():
    b = chess.Board("6k1/pp3ppp/8/4n3/3Q4/6P1/PP3P1P/6K1 b - - 0 1")
    assert detect_motif(b, mv(b, "Nf3+")) == "fork"


def test_motif_back_rank_mate():
    b = chess.Board("4r1k1/5ppp/8/8/8/8/3R1PPP/6K1 b - - 0 1")
    assert detect_motif(b, mv(b, "Re1#")) == "back_rank_mate"


def test_motif_pin_and_skewer():
    # Bishop pins the knight to the king.
    b = chess.Board("4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1")
    assert detect_motif(b, mv(b, "Bb5")) == "pin"
    # Rook checks the king, queen behind it falls.
    b = chess.Board("3q4/8/8/3k4/8/8/8/R3K3 w - - 0 1")
    assert detect_motif(b, mv(b, "Rd1+")) == "skewer"


def test_motif_discovered_attack():
    # Knight moves with check and uncovers the rook on the queen.
    b = chess.Board("3q2k1/8/8/8/3N4/8/8/3R2K1 w - - 0 1")
    assert detect_motif(b, mv(b, "Ne6")) in ("discovered_attack", "fork")
    b = chess.Board("3q3k/8/8/8/3N4/8/8/3R2K1 w - - 0 1")
    assert detect_motif(b, mv(b, "Nb5")) == "discovered_attack"


def test_motif_none_for_quiet_move():
    b = chess.Board()
    assert detect_motif(b, mv(b, "e4")) is None


def test_phase():
    assert phase_of(chess.Board()) == "opening"
    assert phase_of(chess.Board("4r1k1/5ppp/8/8/8/8/3R1PPP/6K1 b - - 0 30")) == "endgame"
    assert phase_of(chess.Board("r1bq1rk1/ppp2ppp/2n2n2/3p4/3P4/2N2N2/PPP2PPP/R1BQ1RK1 w - - 0 15")) == "middlegame"
