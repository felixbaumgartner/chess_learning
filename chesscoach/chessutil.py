"""Board helpers: material, static exchange evaluation, tactical motifs, game phase."""

from __future__ import annotations

import chess

VALUES = {
    chess.PAWN: 1,
    chess.KNIGHT: 3,
    chess.BISHOP: 3,
    chess.ROOK: 5,
    chess.QUEEN: 9,
    chess.KING: 0,
}
NAMES = {
    chess.PAWN: "pawn",
    chess.KNIGHT: "knight",
    chess.BISHOP: "bishop",
    chess.ROOK: "rook",
    chess.QUEEN: "queen",
    chess.KING: "king",
}


def material(board: chess.Board, color: chess.Color) -> int:
    return sum(VALUES[pt] * len(board.pieces(pt, color)) for pt in VALUES)


def balance(board: chess.Board, color: chess.Color) -> int:
    """Material of `color` minus the opponent's, in pawns."""
    return material(board, color) - material(board, not color)


def captured_piece_type(board: chess.Board, move: chess.Move) -> int | None:
    if board.is_en_passant(move):
        return chess.PAWN
    p = board.piece_at(move.to_square)
    return p.piece_type if p else None


def see(board: chess.Board, move: chess.Move) -> int:
    """Static exchange evaluation: material the mover nets from `move`,
    assuming both sides keep recapturing on that square while it pays off."""
    victim = captured_piece_type(board, move)
    gain = VALUES[victim] if victim else 0
    if move.promotion:
        gain += VALUES[move.promotion] - 1
    board.push(move)
    try:
        replies = [m for m in board.legal_moves if m.to_square == move.to_square and board.is_capture(m)]
        if replies:
            lva = min(replies, key=lambda m: VALUES[board.piece_type_at(m.from_square)])
            gain -= max(0, see(board, lva))
    finally:
        board.pop()
    return gain


def best_capture_see(board: chess.Board) -> int:
    """Best SEE among the captures available to the side to move (0 if none pays)."""
    best = 0
    for m in board.legal_moves:
        if board.is_capture(m):
            best = max(best, see(board, m))
    return best


def pass_turn(board: chess.Board) -> chess.Board | None:
    """The same position with the other side to move (None if that is illegal: side to move is in check)."""
    if board.is_check():
        return None
    b = board.copy(stack=False)
    b.turn = not b.turn
    b.ep_square = None
    return b


def hanging_pieces(board: chess.Board, color: chess.Color) -> list[dict]:
    """Pieces of `color` the opponent could win material on right now (ignoring whose turn it is)."""
    b = board.copy(stack=False)
    if b.turn == color:
        b = pass_turn(b)
        if b is None:
            return []
    out: dict[int, dict] = {}
    for m in b.legal_moves:
        if not b.is_capture(m) or b.is_en_passant(m):
            continue
        s = see(b, m)
        if s > 0 and (m.to_square not in out or s > out[m.to_square]["wins"]):
            out[m.to_square] = {
                "square": chess.square_name(m.to_square),
                "piece": NAMES[b.piece_type_at(m.to_square)],
                "taken_by": b.san(m),
                "wins": s,
            }
    return sorted(out.values(), key=lambda d: -d["wins"])


def is_quiet(board: chess.Board, next_move: chess.Move | None) -> bool:
    """Nothing forcing is going on: no check, no capture coming, no profitable capture threatened."""
    if board.is_check():
        return False
    if next_move is not None and next_move in board.legal_moves:
        if board.is_capture(next_move) or next_move.promotion:
            return False
    # A winning capture is available to the side to move, even if the line plays
    # something else first (an in-between check, for instance).
    if best_capture_see(board) > 0:
        return False
    # Does the side that just moved threaten to win material if we do nothing?
    flipped = pass_turn(board)
    return flipped is None or best_capture_see(flipped) <= 0


def line_material(board: chess.Board, moves: list[chess.Move], pov: chess.Color, max_plies: int = 10) -> int:
    """Net material change for `pov` once the forcing play started by `moves` has settled.

    Reads the balance at the first quiet position after the reply to the first move,
    so later, unrelated captures in a long engine line are not blamed on this move.
    If the line never calms down, the pending capture is settled statically.
    """
    b = board.copy(stack=False)
    start = balance(b, pov)
    played = 0
    for i, mv in enumerate(moves[:max_plies]):
        if mv not in b.legal_moves:
            break
        b.push(mv)
        played += 1
        if b.is_game_over():
            return balance(b, pov) - start
        nxt = moves[i + 1] if i + 1 < len(moves) else None
        if i >= 1 and is_quiet(b, nxt):
            return balance(b, pov) - start
    if played == 0:
        return 0
    pending = best_capture_see(b)
    return balance(b, pov) - start + (pending if b.turn == pov else -pending)


def variation_san(board: chess.Board, moves: list[chess.Move], max_plies: int = 8) -> str:
    """SAN of a line with move numbers, tolerant of illegal tails."""
    b = board.copy(stack=False)
    legal: list[chess.Move] = []
    for mv in moves[:max_plies]:
        if mv not in b.legal_moves:
            break
        legal.append(mv)
        b.push(mv)
    return board.variation_san(legal) if legal else ""


def san_list(board: chess.Board, moves: list[chess.Move], max_plies: int = 8) -> list[str]:
    b = board.copy(stack=False)
    out = []
    for mv in moves[:max_plies]:
        if mv not in b.legal_moves:
            break
        out.append(b.san(mv))
        b.push(mv)
    return out


# --------------------------------------------------------------------------- motifs

_ROOK_DIRS = [(1, 0), (-1, 0), (0, 1), (0, -1)]
_BISHOP_DIRS = [(1, 1), (1, -1), (-1, 1), (-1, -1)]


def _defended(board: chess.Board, square: int, by: chess.Color) -> bool:
    return bool(board.attackers(by, square))


def _is_target(board: chess.Board, attacker_type: int, square: int) -> bool:
    """Is the enemy piece on `square` a real target for an attacker of that type?"""
    piece = board.piece_at(square)
    if piece is None:
        return False
    if piece.piece_type == chess.KING:
        return True
    if VALUES[piece.piece_type] > VALUES[attacker_type]:
        return True
    return piece.piece_type != chess.PAWN and not _defended(board, square, piece.color)


def _ray(board: chess.Board, square: int, d: tuple[int, int]) -> list[tuple[int, chess.Piece]]:
    """Pieces met walking from `square` in direction d (nearest first)."""
    out = []
    f, r = chess.square_file(square) + d[0], chess.square_rank(square) + d[1]
    while 0 <= f < 8 and 0 <= r < 8:
        sq = chess.square(f, r)
        p = board.piece_at(sq)
        if p:
            out.append((sq, p))
            if len(out) == 2:
                break
        f, r = f + d[0], r + d[1]
    return out


def _slider_dirs(piece_type: int) -> list[tuple[int, int]]:
    if piece_type == chess.ROOK:
        return _ROOK_DIRS
    if piece_type == chess.BISHOP:
        return _BISHOP_DIRS
    if piece_type == chess.QUEEN:
        return _ROOK_DIRS + _BISHOP_DIRS
    return []


def detect_motif(board: chess.Board, move: chess.Move) -> str | None:
    """Name the tactical idea behind `move` (played from `board`), if it is a common one.

    Deliberately conservative: returns None rather than guess.
    """
    if move not in board.legal_moves:
        return None
    mover = board.turn
    piece_type = move.promotion or board.piece_type_at(move.from_square)
    after = board.copy(stack=False)
    after.push(move)
    if after.is_checkmate():
        king_sq = after.king(not mover)
        back_rank = 7 if mover == chess.WHITE else 0
        if (
            king_sq is not None
            and chess.square_rank(king_sq) == back_rank
            and piece_type in (chess.ROOK, chess.QUEEN)
            and chess.square_rank(move.to_square) == back_rank
        ):
            return "back_rank_mate"
        return "checkmate"

    # Discovered attack: a different friendly slider now hits a target through the vacated square.
    for sq in after.pieces(chess.BISHOP, mover) | after.pieces(chess.ROOK, mover) | after.pieces(chess.QUEEN, mover):
        if sq == move.to_square:
            continue
        slider = after.piece_type_at(sq)
        for target in after.attacks(sq):
            tp = after.piece_at(target)
            if tp is None or tp.color == mover:
                continue
            if move.from_square in chess.SquareSet(chess.between(sq, target)) and _is_target(after, slider, target):
                return "discovered_check" if tp.piece_type == chess.KING else "discovered_attack"

    # Fork: the moved piece attacks two or more real targets.
    targets = [
        t
        for t in after.attacks(move.to_square)
        if after.piece_at(t) and after.piece_at(t).color != mover and _is_target(after, piece_type, t)
    ]
    if len(targets) >= 2:
        return "fork"

    # Pin / skewer along the moved slider's lines.
    for d in _slider_dirs(piece_type):
        hits = _ray(after, move.to_square, d)
        if len(hits) < 2:
            continue
        (sq1, p1), (sq2, p2) = hits
        if p1.color == mover or p2.color == mover:
            continue
        v1, v2 = VALUES[p1.piece_type], VALUES[p2.piece_type]
        if p2.piece_type == chess.KING and p1.piece_type != chess.PAWN:
            return "pin"
        if p1.piece_type == chess.KING and v2 >= 3:
            return "skewer"
        if v1 > v2 >= 3 and v1 > VALUES[piece_type]:
            return "skewer"
        if v2 > v1 >= 3 and v2 > VALUES[piece_type] and not _defended(after, sq2, not mover):
            return "pin"
    return None


MOTIF_LABELS = {
    "fork": "fork",
    "pin": "pin",
    "skewer": "skewer",
    "discovered_attack": "discovered attack",
    "discovered_check": "discovered check",
    "back_rank_mate": "back-rank mate",
    "checkmate": "checkmate",
}


# ---------------------------------------------------------------------------- phase


def majors_and_minors(board: chess.Board) -> int:
    return sum(
        len(board.pieces(pt, c))
        for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN)
        for c in (chess.WHITE, chess.BLACK)
    )


def phase_of(board: chess.Board) -> str:
    """opening / middlegame / endgame for the position (callers keep it monotonic)."""
    mm = majors_and_minors(board)
    if mm <= 6:
        return "endgame"
    if board.fullmove_number <= 10 and mm >= 12:
        return "opening"
    return "middlegame"
