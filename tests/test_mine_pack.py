"""Known answers for the tactics-pack miner (tools/mine_pack.py): what a fork, pin or skewer is allowed to be
called, when a line has calmed down, the sentence for a capture that cannot be taken back, and lookalikes."""

import sys
from pathlib import Path

import chess
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))

import mine_pack as M  # noqa: E402


def position(pre: str, last: str) -> chess.Board:
    b = chess.Board(pre)
    b.push(chess.Move.from_uci(last))
    return b


def sans(board: chess.Board, moves: str) -> list[chess.Move]:
    b, out = board.copy(), []
    for san in moves.split():
        mv = b.parse_san(san)
        out.append(mv)
        b.push(mv)
    return out


def test_a_skewer_that_only_trades_is_not_called_a_skewer():
    # 23...Rxc3 hits the queen with the rook on c1 behind it, but that rook is defended: 25.Rxc1 only trades.
    # The knight is won because 24.Qxc3 loses the queen to 24...Nxe2+, which is not the skewer.
    b = chess.Board("3q1rk1/1n3pbp/1pbp2p1/4p3/1PP1Pn2/r1N1BN1P/2Q1BPP1/1RR3K1 b - - 5 23")
    line = sans(b, "Rxc3 Qd1 Rxc1 Rxc1 Bxe4")
    assert not M.motif_pays(b, line, "skewer")
    assert not M.motif_pays(b, line, "pin")


def test_a_skewer_that_wins_the_man_behind_is_one():
    # 31...Bxc4+ 32.Kf3 Bxf1: the bishop takes the knight behind the king and is not taken back.
    b = position("1R1b4/3k1p1p/2p1b3/8/2P5/4B2P/3NKPr1/8 w - - 4 31", "d2f1")
    assert M.motif_pays(b, sans(b, "Bxc4+ Kf3 Bxf1"), "skewer")
    # 21...Bh4+ 22.Kg1 Bxe1 23.Rxe1: the bishop is taken back, but it took a queen.
    b = position("3brrk1/ppqn1ppn/3p3p/2pPpP2/1P4P1/P1NPP2P/6B1/R1B1QRK1 w - - 4 21", "g1f2")
    assert M.motif_pays(b, sans(b, "Bh4+ Kg1 Bxe1 Rxe1 cxb4"), "skewer")


def test_a_piece_trapped_where_it_took_is_not_the_end_of_the_line():
    # 6.Nxc7+ Kf8 7.Nxa8: the knight cannot get out of a8 and is taken a move later.
    b = position("rnbqk2r/ppp1bppp/4pn2/1N1p4/3P1B2/5N2/PPP1PPPP/R2QKB1R b KQkq - 3 5", "b8c6")
    line = sans(b, "Nxc7+ Kf8 Nxa8")
    end = b.copy()
    for mv in line:
        end.push(mv)
    assert M.trapped(b, line, chess.WHITE, sans(end, "Bd7 c3 Qxa8"))
    assert not M.trapped(b, line, chess.WHITE, sans(end, "Bd7 Nc7"))  # it gets out
    assert not M.trapped(b, line, chess.WHITE, sans(end, "Bd7 c3 Qe8 e3 Qxa8"))  # too late to count


def test_the_same_idea_from_another_square_is_a_lookalike():
    one = {"pre": "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "mv": "a1a8"}
    two = {"pre": "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", "mv": "d1d8"}
    three = {"pre": "6k1/5ppp/8/8/8/8/R4PPP/6K1 w - - 0 1", "mv": "a2a8"}
    assert M.idea(one["pre"], one["mv"]) == M.idea(three["pre"], three["mv"]) == "R@a8"
    kept = M.without_lookalikes([one, two, three], lambda r: M.idea(r["pre"], r["mv"]), {})
    assert kept == [one, two]
    # A puzzle's idea is read after the opponent's last move.
    assert M.idea("6k1/5ppp/8/8/8/8/5PPP/R5K1 b - - 0 1", "a1a8", "g8h8") == "R@a8"


@pytest.fixture(scope="module")
def miner_engine():
    try:
        M.find_engine()
    except Exception:
        pytest.skip("Stockfish not installed")
    yield
    for e in M._engines.values():
        e.quit()
    M._engines.clear()


def test_a_capture_that_cannot_be_taken_back_says_why(miner_engine):
    # 15...Nxb4 leaves the knight where the c-pawn takes it; the engine's reply is quiet because 16.cxb4 loses more.
    b = position("r4rk1/ppp2pbp/n3b3/3q4/P2P2p1/2PN2B1/1P4PP/RN1Q1RK1 w - - 1 15", "d3b4")
    line = sans(b, "Nxb4")
    said = M.refuted_take(b, line, chess.BLACK, 3)
    assert said and said[0].startswith("16. cxb4 "), said
    # Nothing to take: nothing to add.
    b = position("1R1b4/3k1p1p/2p1b3/8/2P5/4B2P/3NKPr1/8 w - - 4 31", "d2f1")
    assert M.refuted_take(b, sans(b, "Bxc4+ Kf3 Bxf1"), chess.BLACK, 3) is None
