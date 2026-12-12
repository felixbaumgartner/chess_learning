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
            # The cheapest man takes back. Where two of the same value can (two knights, a pawn promoting to
            # one piece or another), which of them goes is the capturer's choice: one may be holding something
            # else together. The better of them counts, so the answer does not hang on the order of a move list.
            low = min(VALUES[board.piece_type_at(m.from_square)] for m in replies)
            gain -= max(0, max(see(board, m) for m in replies if VALUES[board.piece_type_at(m.from_square)] == low))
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
    by: dict[int, str] = {}
    for m in b.legal_moves:
        if not b.is_capture(m) or b.is_en_passant(m):
            continue
        s = see(b, m)
        if s <= 0:
            continue
        # Of two captures that win the same, the one whose name sorts first is given; equal pieces are
        # listed by square. The list is then the same wherever it is made.
        cur = out.get(m.to_square)
        if cur is None or s > cur["wins"] or (s == cur["wins"] and m.uci() < by[m.to_square]):
            by[m.to_square] = m.uci()
            out[m.to_square] = {
                "square": chess.square_name(m.to_square),
                "piece": NAMES[b.piece_type_at(m.to_square)],
                "taken_by": b.san(m),
                "wins": s,
            }
    return sorted(out.values(), key=lambda d: (-d["wins"], d["square"]))


def piece_left_to_take(after: chess.Board, line: list[chess.Move], loss: int) -> chess.Move | None:
    """A piece that stood to be taken as soon as the move was played, where the engine's line plays something else first
    (a pin, a check) and takes it later.

    Returns the capture the side to move has in `after` that wins material on its square (`see` of 1 or more), whose
    piece the printed `line` goes on to take where it stands (it neither moves nor is taken back before), and which is
    more than half of the `loss` the line shows: the same test that keeps a first capture as the story. Of two, the one
    that wins more is given, then the capture the line itself plays, then the one whose name sorts first. None where
    there is no such capture."""
    taker = after.turn
    alive: set[int] = set()
    cands: dict[int, list[tuple[int, chess.Move]]] = {}
    for m in after.legal_moves:
        if not after.is_capture(m) or after.is_en_passant(m):
            continue
        s = see(after, m)
        if s < 1 or (loss >= s + 3 and loss >= 2 * s):
            continue
        cands.setdefault(m.to_square, []).append((s, m))
        alive.add(m.to_square)
    if not cands:
        return None
    taken: set[int] = set()
    played: set[chess.Move] = set()
    b = after.copy(stack=False)
    for mv in line:
        if not alive or mv not in b.legal_moves:
            break
        if b.turn == taker and b.is_capture(mv) and mv.to_square in alive:
            taken.add(mv.to_square)
            played.add(mv)
            alive.discard(mv.to_square)
        elif b.turn != taker and mv.from_square in alive:
            alive.discard(mv.from_square)
        b.push(mv)
    pick = [(s, m) for sq in taken for s, m in cands[sq]]
    if not pick:
        return None
    pick.sort(key=lambda t: (-t[0], t[1] not in played, t[1].uci()))
    return pick[0][1]


def is_quiet(board: chess.Board, next_move: chess.Move | None) -> bool:
    """Nothing forcing is going on: no check, no capture, promotion or check coming next in the line,
    no profitable capture on either side.

    A check that comes next belongs to the play before it: Bxf7+ Rxf7, Qd4 Nd3+ and the knight takes a
    second bishop. Stopping the count in front of that check made it a loss of two.
    """
    if board.is_check():
        return False
    if next_move is not None and next_move in board.legal_moves:
        if board.is_capture(next_move) or next_move.promotion or board.gives_check(next_move):
            return False
    # A winning capture is available to the side to move, even if the line plays
    # something else first (an in-between check, for instance).
    if best_capture_see(board) > 0:
        return False
    # Does the side that just moved threaten to win material if we do nothing?
    flipped = pass_turn(board)
    return flipped is None or best_capture_see(flipped) <= 0


def settle(board: chess.Board, moves: list[chess.Move], pov: chess.Color, max_plies: int = 10) -> tuple[int, int, bool]:
    """The forcing play started by `moves`, followed to the first quiet position after the reply.

    Returns (net material for `pov` there, how many moves that took, quiet). Later, unrelated captures
    in a long engine line are not blamed on the first move. If the line never calms down, the capture
    still hanging is settled statically and `quiet` is False: the count is then no longer what the
    moves themselves show, so an explanation should not put a number next to them.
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
            return balance(b, pov) - start, played, True
        nxt = moves[i + 1] if i + 1 < len(moves) else None
        if i >= 1 and is_quiet(b, nxt):
            return balance(b, pov) - start, played, True
    if played == 0:
        return 0, 0, False
    pending = best_capture_see(b)
    return balance(b, pov) - start + (pending if b.turn == pov else -pending), played, False


def line_material(board: chess.Board, moves: list[chess.Move], pov: chess.Color, max_plies: int = 10) -> int:
    """Net material change for `pov` once the forcing play started by `moves` has settled (see `settle`)."""
    return settle(board, moves, pov, max_plies)[0]


def closed_counts(board: chess.Board, moves: list[chess.Move], pov: chess.Color, max_plies: int = 8) -> list[tuple[int, int]]:
    """The places in a line where a count of material can stop, each with the count for `pov` there.

    A count can stop after a move that is followed by neither a capture, a promotion nor a check: stopped
    anywhere else it shows a number nobody ends up with (the middle of an exchange, a piece about to be won
    back with a check). Where the line itself ends, it can stop only if nobody is in check and neither side
    has a capture that pays. Returns (moves played, count) pairs, shortest first."""
    b = board.copy(stack=False)
    start = balance(b, pov)
    out = []
    for i, mv in enumerate(moves[:max_plies]):
        if mv not in b.legal_moves:
            break
        b.push(mv)
        nxt = moves[i + 1] if i + 1 < len(moves) else None
        if nxt is not None and nxt in b.legal_moves:
            closed = not (b.is_capture(nxt) or nxt.promotion or b.gives_check(nxt))
        else:
            closed = is_quiet(b, None)
        if closed:
            out.append((i + 1, balance(b, pov) - start))
    return out


def countable_prefix(board: chess.Board, moves: list[chess.Move], pov: chess.Color, sign: int, max_plies: int = 8) -> int:
    """How much of a line that never calms down can be printed next to "wins material" (0: none of it):
    the longest start of it, up to `max_plies` moves, at which a count can stop (`closed_counts`) and
    shows `pov` ahead (sign 1) or behind (sign -1)."""
    return max((k for k, count in closed_counts(board, moves, pov, max_plies) if count * sign > 0), default=0)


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


# -------------------------------------------------------------------------- threats


def find_threats(board: chess.Board, prev: chess.Board | None) -> list[dict]:
    """Concrete threats against the side to move if it does nothing: mate in one, or a
    capture that wins at least two points. Only threats that are new since the
    opponent's last move (`prev` is the position before that move)."""
    nb = pass_turn(board)
    if nb is None:
        return []

    def existed_before(m: chess.Move, mate: bool) -> bool:
        if prev is None or m not in prev.legal_moves:
            return False
        if mate:
            prev.push(m)
            was = prev.is_checkmate()
            prev.pop()
            return was
        return prev.is_capture(m) and see(prev, m) >= 2

    out = []
    for m in list(nb.legal_moves):
        nb.push(m)
        mate = nb.is_checkmate()
        nb.pop()
        gain = see(nb, m) if (not mate and nb.is_capture(m)) else 0
        if not mate and gain < 2:
            continue
        if existed_before(m, mate):
            continue
        out.append(
            {
                "uci": m.uci(),
                "san": nb.san(m),
                "mate": mate,
                "wins": gain,
                "victim": captured_piece_type(nb, m),
                "piece": nb.piece_type_at(m.from_square),
                "square": chess.square_name(m.to_square),
            }
        )
    out.sort(key=lambda t: t["uci"])
    mates = [t for t in out if t["mate"]]
    if mates:
        return mates
    if not out:
        return out
    top = max(t["wins"] for t in out)
    return [t for t in out if t["wins"] == top]


def older_threat(board: chess.Board, prev: chess.Board | None) -> int:
    """The biggest threat that was on the board before the opponent's last move and still is:
    100 for a mate in one, otherwise what a capture wins (0: none). A threat drill asks what the
    last move threatens; when something at least as big was hanging anyway, that question has no
    clean answer and no drill is made."""
    nb = pass_turn(board)
    if nb is None or prev is None:
        return 0
    top = 0
    for m in list(nb.legal_moves):
        nb.push(m)
        mate = nb.is_checkmate()
        nb.pop()
        gain = see(nb, m) if (not mate and nb.is_capture(m)) else 0
        if (not mate and gain < 2) or m not in prev.legal_moves:
            continue
        if mate:
            prev.push(m)
            if prev.is_checkmate():
                top = 100
            prev.pop()
        elif prev.is_capture(m) and see(prev, m) >= 2:
            top = max(top, gain)
    return top


def threat_text(t: dict) -> str:
    if t["mate"]:
        return f"{t['san']} is checkmate"
    victim, piece = t["victim"], t["piece"]
    n = t["wins"]
    # "Wins" is said when the engine's own line bears it out (see the threat block of analyse_game). Where the
    # line settles on less, what it keeps is said; where it does not get far enough to tell, only what is taken.
    if t.get("say") == "ahead":
        return f"{t['san']} takes the {NAMES[victim]} on {t['square']} and comes out {'a pawn' if n == 1 else str(n) + ' points of material'} ahead"
    if t.get("say") == "takes":
        return f"{t['san']} takes the {NAMES[victim]} on {t['square']}"
    if t["wins"] >= VALUES[victim]:
        return f"{t['san']} wins the {NAMES[victim]} on {t['square']}"
    if t["wins"] == VALUES[victim] - VALUES[piece]:
        return f"{t['san']} wins the {NAMES[victim]} on {t['square']} for a {NAMES[piece]}"
    return f"{t['san']} wins {'a pawn' if n == 1 else str(n) + ' points of material'} on {t['square']}"


def threat_remains(after: chess.Board, t: dict) -> bool:
    """Is the threat still on after the player's reply? `after` has the opponent to move."""
    m = chess.Move.from_uci(t["uci"])
    if m not in after.legal_moves:
        return False
    if t["mate"]:
        after.push(m)
        mate = after.is_checkmate()
        after.pop()
        return mate
    return after.is_capture(m) and see(after, m) >= 2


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


def _line_motif(after: chess.Board, here: int, piece_type: int, mover: chess.Color) -> tuple[str, int, int] | None:
    """A pin or skewer made by the slider standing on `here`: (name, the man in front, the man behind)."""
    for d in _slider_dirs(piece_type):
        hits = _ray(after, here, d)
        if len(hits) < 2:
            continue
        (sq1, p1), (sq2, p2) = hits
        if p1.color == mover or p2.color == mover:
            continue
        v1, v2 = VALUES[p1.piece_type], VALUES[p2.piece_type]
        if p2.piece_type == chess.KING and p1.piece_type != chess.PAWN:
            return "pin", sq1, sq2
        if p1.piece_type == chess.KING and v2 >= 3:
            return "skewer", sq1, sq2
        if v1 > v2 >= 3 and v1 > VALUES[piece_type]:
            return "skewer", sq1, sq2
        if v2 > v1 >= 3 and v2 > VALUES[piece_type] and not _defended(after, sq2, not mover):
            return "pin", sq1, sq2
    return None


def _discoveries(after: chess.Board, move: chess.Move, mover: chess.Color) -> list[tuple[int, int]]:
    """(slider, target) for every friendly slider that hits a real target through the square just left."""
    out = []
    for sq in after.pieces(chess.BISHOP, mover) | after.pieces(chess.ROOK, mover) | after.pieces(chess.QUEEN, mover):
        if sq == move.to_square:
            continue
        slider = after.piece_type_at(sq)
        for target in after.attacks(sq):
            tp = after.piece_at(target)
            if tp is None or tp.color == mover:
                continue
            if move.from_square in chess.SquareSet(chess.between(sq, target)) and _is_target(after, slider, target):
                out.append((sq, target))
    return out


def _fork_targets(after: chess.Board, here: int, piece_type: int, mover: chess.Color) -> list[int]:
    return [t for t in after.attacks(here) if after.piece_at(t) and after.piece_at(t).color != mover and _is_target(after, piece_type, t)]


def detect_motif(board: chess.Board, move: chess.Move) -> str | None:
    """Name the tactical idea behind `move` (played from `board`), if it is a common one.

    Deliberately conservative: returns None rather than guess. This is the shape of the move alone; whether
    a line cashes it in is `motif_pays`.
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
    found = _discoveries(after, move, mover)
    if found:
        return "discovered_check" if any(after.piece_type_at(t) == chess.KING for _, t in found) else "discovered_attack"

    # Fork: the moved piece attacks two or more real targets.
    if len(_fork_targets(after, move.to_square, piece_type, mover)) >= 2:
        return "fork"

    # Pin / skewer along the moved slider's lines.
    line = _line_motif(after, move.to_square, piece_type, mover)
    return line[0] if line else None


def motif_pays(board: chess.Board, line: list[chess.Move], motif: str | None) -> bool:
    """Is the idea named for the first move of `line` what the line then cashes in?

    A name is only worth giving when the moves next to it show it. Fork: the forking piece is not simply
    taken, and it is the piece that takes one of the men it attacked. Skewer: the same piece takes the man
    in front or the one behind. Pin: the pinned man is taken where it stands (by anything), or the pinning
    piece takes the man behind it. Discovered attack: the uncovered piece takes what it was opened onto, or
    the piece that stepped aside takes one of the men it went for. Discovered check: the piece that stepped
    aside takes something, with that move or later. Whatever else the line wins is not this idea. (The same
    rule as the tactics pack's, tools/mine_pack.py.) A mate is its own proof.
    """
    if motif not in ("fork", "pin", "skewer", "discovered_attack", "discovered_check"):
        return True
    if not line or line[0] not in board.legal_moves:
        return False
    m1 = line[0]
    solver = board.turn
    piece_type = m1.promotion or board.piece_type_at(m1.from_square)
    first_takes = board.is_capture(m1)
    b = board.copy(stack=False)
    b.push(m1)
    here = m1.to_square
    # takers: square of a piece -> the squares it has to capture on (None: anything it takes counts).
    takers: dict[int, set[int] | None] = {}
    anyone: set[int] = set()
    if motif == "fork":
        takers[here] = set(_fork_targets(b, here, piece_type, solver))
    elif motif in ("pin", "skewer"):
        found = _line_motif(b, here, piece_type, solver)
        if found is None or found[0] != motif:
            return False
        _, front, behind = found
        if motif == "pin":
            anyone, takers[here] = {front}, {behind}
        else:
            takers[here] = {front, behind}
    elif motif == "discovered_check":
        if first_takes:
            return True
        takers[here] = None
    else:
        for slider, target in _discoveries(b, m1, solver):
            takers.setdefault(slider, set()).add(target)
        takers[here] = set(_fork_targets(b, here, piece_type, solver))
    for mv in line[1:]:
        if mv not in b.legal_moves:
            return False
        if b.turn != solver:
            taken = chess.square(chess.square_file(mv.to_square), chess.square_rank(mv.from_square)) if b.is_en_passant(mv) else mv.to_square
            if taken == here and motif in ("fork", "pin", "skewer"):
                return False  # the piece is simply taken
            takers.pop(taken, None)
            for sqs in takers.values():
                if sqs is not None:
                    sqs.discard(mv.from_square)
            anyone.discard(mv.from_square)
        else:
            if b.is_capture(mv):
                if mv.to_square in anyone:
                    return True
                if mv.from_square in takers and (takers[mv.from_square] is None or mv.to_square in takers[mv.from_square]):
                    return True
            takers.pop(mv.from_square, None)  # it went somewhere else: whatever is won, it is not this idea
        if not takers and not anyone:
            return False
        b.push(mv)
    return False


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
