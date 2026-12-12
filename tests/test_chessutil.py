import chess

from chesscoach.chessutil import (
    balance,
    closed_counts,
    countable_prefix,
    detect_motif,
    find_threats,
    hanging_pieces,
    line_material,
    motif_pays,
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


def line(fen, ucis):
    return chess.Board(fen), [chess.Move.from_uci(u) for u in ucis.split()]


def test_see_two_men_of_one_value_can_take_back():
    """Which of two equal men takes back is the capturer's choice, and the better one counts. (The two twins
    used to take whichever came first in their own move list, and gave different answers.)"""
    # ...Nd4: the bishop takes, and the e5 pawn is then pinned to the king by the rook behind it.
    fen = "r3k2r/1p3pb1/B4npp/q1Pppn2/8/1N2B2P/PP3PP1/R3R1K1 b kq - 0 21"
    b = chess.Board(fen)
    assert see(b, chess.Move.from_uci("f5d4")) == -3
    assert see(b, chess.Move.from_uci("d5d4")) == -1
    b = chess.Board("r4n1r/2q1k3/p1pNp1pb/3P1QNp/8/B2B3b/PP5P/2KRR3 w - - 2 27")
    assert see(b, chess.Move.from_uci("d3b5")) == -3
    b = chess.Board("r1bq1r1k/ppp1b3/n3pp1p/7Q/3P3P/2PBP3/P4PP1/R3K1NR w KQ - 4 13")
    assert see(b, chess.Move.from_uci("h5g5")) == -9


def test_equal_hanging_pieces_and_tied_threats_come_in_one_order():
    # Two knights, each attacked by a pawn; the one on d4 by two. Listed by square, taken by the first in name.
    h = hanging_pieces(chess.Board("4k3/8/8/2p1p3/1N1N4/8/8/4K3 w - - 0 1"), chess.WHITE)
    assert [(x["square"], x["taken_by"], x["wins"]) for x in h] == [("b4", "cxb4", 3), ("d4", "cxd4", 3)]
    cur = chess.Board("1r1qr1k1/ppp3p1/3bb2p/1Q2ppn1/4N2B/8/PPB2PPP/2KR3R w - f6 0 19")
    prev = chess.Board("1r1qr1k1/ppp2pp1/3bb2p/1Q2p1n1/4N2B/8/PPB2PPP/2KR3R b - - 9 18")
    assert [t["uci"] for t in find_threats(cur, prev)] == ["f5e4", "g5e4"]


def test_a_motif_is_named_only_when_the_line_cashes_it_in():
    def pays(fen, ucis):
        b, moves = line(fen, ucis)
        motif = detect_motif(b, moves[0])
        return motif, motif_pays(b, moves, motif)

    fork = "6k1/pp3ppp/8/4n3/3Q4/6P1/PP3P1P/6K1 b - - 0 1"
    assert pays(fork, "e5f3 g1g2 f3d4") == ("fork", True)
    assert pays(fork, "e5f3 g1g2") == ("fork", False)  # too short to show anything
    assert pays("6k1/pp3ppp/8/4n3/3Q4/6P1/PP3PBP/6K1 b - - 0 1", "e5f3 g2f3 h7h6") == ("fork", False)  # the knight is taken
    # From a review of the app: "18...Rd1+, a skewer that wins 9 points". The queen is taken by the g-pawn.
    assert pays("3r2k1/ppp1bp2/2n3p1/3r1Q2/4p3/P3B2N/1PP2PPP/4KB1R b K - 4 18", "d5d1 e1e2 g6f5") == ("skewer", False)
    # "17...Rxe1 was a pin winning a pawn": the rook that pins is taken on the next move.
    assert pays("r1bqr1k1/1p1n1pb1/p1p3pp/P2P4/8/1N3P2/1PP3PP/R1BQRBK1 b - - 0 17", "e8e1 d1e1 c6d5") == ("pin", False)
    assert pays("4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1", "f1b5 e8e7 b5c6") == ("pin", True)  # the pinned knight is taken
    assert pays("3q4/8/8/3k4/8/8/8/R3K3 w - - 0 1", "a1d1 d5e6 d1d8") == ("skewer", True)
    disc = "3q3k/8/8/8/3N4/8/8/3R2K1 w - - 0 1"
    assert pays(disc, "d4b5 h8g8 d1d8") == ("discovered_attack", True)
    assert pays(disc, "d4b5 d8d1 g1f2") == ("discovered_attack", False)  # the rook is taken first
    b, moves = line(fork, "e5f3 g1g2")
    assert motif_pays(b, moves, "checkmate") and motif_pays(b, moves, None)  # nothing to cash in


def test_where_a_count_of_material_can_stop():
    """33.Nxg6 Rg8 34.Bxe6 Rde8 35.d5 Bxd5 36.Qxb6+ Qxb6 37.Rxb6+: White is two pawns up after 34...Rde8, and
    the printed eight moves end with White's queen taken. The print may stop after move 34 and nowhere later."""
    fen = "1k1r1r2/1bq5/pp2ppp1/4N2p/P1BP3P/4Q1R1/2P2PP1/1R4K1 w - - 0 33"
    b, moves = line(fen, "e5g6 f8g8 c4e6 d8e8 d4d5 b7d5 e3b6 c7b6 b1b6")
    assert closed_counts(b, moves, chess.WHITE, 8) == [(1, 1), (3, 2), (4, 2)]
    assert countable_prefix(b, moves, chess.WHITE, 1) == 4
    assert countable_prefix(b, moves, chess.WHITE, -1) == 0
    assert countable_prefix(b, moves, chess.BLACK, -1) == 4
    # A capture answered by a check is no place to stop: Nxf5 Qa5+ wins the knight back (Caro-Kann).
    b, moves = line("rn1qkbnr/pp2pppp/2p5/5b2/3P4/6N1/PPP2PPP/R1BQKBNR w KQkq - 0 6", "g3f5 d8a5")
    assert closed_counts(b, moves, chess.WHITE, 10) == []

