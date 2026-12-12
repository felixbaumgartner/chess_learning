"""Engine review of one game: per-move evals, error classification, themes, time and opening habits."""

from __future__ import annotations

import datetime as dt
import math

import chess

from . import __version__
from .chessutil import (
    MOTIF_LABELS,
    NAMES,
    VALUES,
    captured_piece_type,
    closed_counts,
    countable_prefix,
    detect_motif,
    find_threats,
    motif_pays,
    threat_remains,
    threat_text,
    settle,
    pass_turn,
    piece_left_to_take,
    phase_of,
    san_list,
    see,
    variation_san,
)
from .engine import CP_CAP, Engine, Eval, move_accuracy
from .themes import THEMES
from .pgnio import (
    ParsedGame,
    from_chess_com,
    game_date,
    game_id,
    opening_family,
    opening_name,
    termination,
    site_category,
    web_link,
)

BLUNDER, MISTAKE, INACCURACY = 20.0, 10.0, 5.0  # win% given away
ANALYSIS_VERSION = 4  # same number as docs/app/core.js; bump both when the output changes
PHASES = ("opening", "middlegame", "endgame")
OPENING_TOLERANCE_MOVES = 8


def total(xs) -> float:
    """Added up left to right, the way the app adds: the built-in sum corrects its rounding as it goes and
    can land one step away, which is enough to tip a number that sits on a half."""
    t = 0.0
    for x in xs:
        t += x
    return t


def mean(xs) -> float:
    return total(xs) / len(xs)


def round1(x: float) -> float:
    """One decimal, a half going up, as the app rounds (multiply by ten, nearest whole number, a half up).
    Python's own rounding sends 12.25 to 12.2; the two twins must store the same number for the same game."""
    y = x * 10
    f = math.floor(y)
    return (f + (1 if y - f >= 0.5 else 0)) / 10


def classify(win_loss: float) -> str | None:
    if win_loss >= BLUNDER:
        return "blunder"
    if win_loss >= MISTAKE:
        return "mistake"
    if win_loss >= INACCURACY:
        return "inaccuracy"
    return None


def move_label(board: chess.Board, move: chess.Move) -> str:
    """'14.Nxe4' or '14...Nxe4'."""
    dots = "." if board.turn == chess.WHITE else "..."
    return f"{board.fullmove_number}{dots}{board.san(move)}"


def _clamp_cp(v: int) -> int:
    return max(-CP_CAP, min(CP_CAP, v))


def _points(n: int) -> str:
    """Material in words. Only a single pawn is named; anything else is given in points,
    because 5 points can be a rook or a bishop and two pawns."""
    n = abs(n)
    return "a pawn" if n == 1 else f"{n} points of material"


# ------------------------------------------------------------------ error detail


def _solutions(multi: list[Eval], color: chess.Color) -> list[chess.Move]:
    """Moves that count as correct in a drill: the best one and anything practically as good."""
    best = multi[0]
    out = []
    best_mate = best.mate_for(color)
    for ev in multi:
        if ev.best is None:
            continue
        if best_mate is not None and 0 < best_mate <= 5:
            m = ev.mate_for(color)
            ok = m is not None and 0 < m <= best_mate + 2
        else:
            ok = best.win_for(color) - ev.win_for(color) <= 3.0
        if ok and ev.best not in out:
            out.append(ev.best)
    return out or ([best.best] if best.best else [])


def _describe(
    before: chess.Board,
    after: chess.Board,
    played: chess.Move,
    best_ev: Eval,
    after_ev: Eval,
    threat_move: chess.Move | None,
    threat_real: bool,
    opp_erred: bool,
    held_status_quo: bool,
) -> dict:
    """Work out *what kind* of error a move was, from verifiable board facts."""
    me = before.turn
    best = best_ev.best
    pv_best = best_ev.pv
    pv_after = after_ev.pv
    reply = pv_after[0] if pv_after else None

    mat_played, plies_played, quiet_played = settle(before, [played] + pv_after, me)
    mat_best, plies_best, quiet_best = settle(before, pv_best, me) if pv_best else (0, 0, False)
    mate_for_me = best_ev.mate_for(me)
    mate_vs_me = after_ev.mate_for(me)  # negative: opponent mates
    played_l = move_label(before, played)
    best_l = move_label(before, best) if best else "?"
    best_line = variation_san(before, pv_best)
    refutation = variation_san(after, pv_after)
    reply_l = move_label(after, reply) if reply else None
    # A number of points is only given where the reader can count it: next to a line that is printed up
    # to the quiet position the count was taken in, and as that count, not as a difference to another line.
    # A line that never calms down gets no number, and "wins material" only next to a print the reader can
    # check it on: the line is cut where the count stands in that direction and nothing is about to be taken.
    # Where no such place exists the sentence makes no claim about material at all.
    if quiet_played:
        ref_n = max(1, plies_played - 1)
    else:
        ref_n = max(0, countable_prefix(before, [played] + pv_after, me, -1, 9) - 1)
    best_n = plies_best if quiet_best else countable_prefix(before, pv_best, me, 1)
    ref_shown = variation_san(after, pv_after, ref_n) if ref_n else refutation
    best_shown = variation_san(before, pv_best, best_n) if best_n else best_line
    lost_pts = _points(mat_played) if quiet_played and mat_played < 0 else "material"
    won_pts = _points(mat_best) if quiet_best and mat_best > 0 else "material"

    theme, motif, text = "positional", None, ""
    said_less = False
    flags: list[str] = []
    victim_sq = None

    had_mate = mate_for_me is not None and 0 < mate_for_me <= 5
    allows_mate = mate_vs_me is not None and mate_vs_me < 0 and not (mate_for_me is not None and mate_for_me < 0)
    # Which is the bigger story: what the move lost, or what it failed to win?
    loss, gain = max(0, -mat_played), max(0, mat_best)
    lost_material = loss > 0 and loss >= gain and mat_played < mat_best
    could_win = gain > 0 and gain > loss and mat_best > mat_played

    threat_ignored = reply is not None and threat_move is not None and reply == threat_move and threat_real

    def won(points: int, victim_type: int, square: str) -> str:
        if points >= VALUES[victim_type]:
            return f"wins the {NAMES[victim_type]}"
        return f"wins {_points(points)} in the exchange on {square}"

    # A mate the player had is said in every case, also when the story of the move is what it lost.
    mate_also = ""
    if had_mate:
        mate_also = (
            f" You also had checkmate in one move: {best_l}."
            if mate_for_me == 1
            else f" You also had a forced mate in {mate_for_me} starting with {best_l}."
        )

    if allows_mate:
        theme = "allowed_mate"
        n = abs(mate_vs_me)
        motif = None
        b = after.copy(stack=False)
        for mv in pv_after:
            if mv not in b.legal_moves:
                break
            last_board, last_move = b.copy(stack=False), mv
            b.push(mv)
            if b.is_checkmate():
                motif = detect_motif(last_board, last_move)
        if n <= 3:
            text = f"{played_l} allows a forced mate in {n}: {refutation}."
        else:
            text = (
                f"{played_l} allows a winning attack on your king starting with {reply_l} "
                f"(the engine sees a forced mate in {n}): {refutation}."
            )
        if had_mate:
            flags.append("missed_mate")
            text += mate_also
    elif had_mate and not lost_material:
        theme = "missed_mate"
        motif = "checkmate"
        text = f"You had a forced mate in {mate_for_me} starting with {best_l}: {best_line}."
    elif lost_material and reply is not None:
        reply_see = see(after, reply) if after.is_capture(reply) else 0
        # An en passant capture takes the pawn beside the square it lands on: the pawn that has just moved.
        ep = after.is_en_passant(reply)
        taken_on = (
            chess.square(chess.square_file(reply.to_square), chess.square_rank(reply.from_square)) if ep else reply.to_square
        )
        takes_moved = after.is_capture(reply) and taken_on == played.to_square
        # The first capture is the story while it is more than half of what is lost. Where the line goes on to
        # win a piece or more beyond it and that is the larger part (a pawn taken with check, then the queen),
        # naming the pawn would hide the point: then the whole line is printed with its count. A queen taken
        # and a knight picked up later is still the story of the queen.
        more = loss >= reply_see + 3 and loss >= 2 * reply_see and not (takes_moved and before.is_capture(played))
        # Said without a claim about material, where the printed line cannot carry one.
        plain = f"{played_l} allows {reply_l}, which is the problem: {refutation}."
        # The piece the line wins may have stood to be taken as soon as the move was played, while the engine plays
        # something else first (a pin, a check) and takes it later. Then the piece left to be taken is the story, told
        # with the capture that was there, not a tactic that wins nothing the capture did not.
        cap = reply if after.is_capture(reply) and reply_see >= 1 and not more else None
        later = False
        if cap is None and ref_n:
            cap = piece_left_to_take(after, pv_after[:ref_n], loss)
            if cap is not None:
                later = True
                reply_see, ep, taken_on = see(after, cap), False, cap.to_square
                takes_moved = taken_on == played.to_square
                reply_l = move_label(after, cap)
        if cap is not None:
            victim_type = captured_piece_type(after, cap)
            victim = NAMES[victim_type]
            victim_sq = chess.square_name(taken_on)
            # The exchange on one square cannot see a recapture somewhere else (the queen is taken, and a
            # queen is taken back). Where the engine's line has settled on less than that exchange promises,
            # the line is what is told.
            by_line = quiet_played and loss < min(reply_see, VALUES[victim_type])
            outcome = f"after {ref_shown} you come out {lost_pts} worse off"

            # How it is lost. Where the engine takes the piece later in its line, the capture is not claimed to work
            # at once: the printed line is what is told, with its count where it has one.
            def lost_how(colon):
                if by_line or (later and lost_pts != "material"):
                    return f": {outcome}."
                if later:
                    return f", and the engine's line takes it: {ref_shown}."
                return f"{colon}{reply_l} {won(reply_see, victim_type, victim_sq)}."
            if takes_moved:
                if before.is_capture(played):
                    theme = "bad_capture"
                    if lost_pts != "material":
                        text = f"{played_l} loses material: {outcome}."
                    elif ref_n:
                        text = f"{played_l} loses material: {ref_shown}."
                    else:
                        said_less = True
                        text = plain
                else:
                    theme = "hung_piece_moved"
                    how = " en passant" if ep else ""
                    text = f"{played_l} puts your {victim} on {victim_sq}, where it can be taken{how}" + lost_how(": ")
            else:
                # "Already under attack" only where taking it already won material before the move: a piece that was
                # attacked but defended, and lost because the move took its defender away, was left without protection.
                nb = pass_turn(before)
                if nb is not None:
                    existed = cap in nb.legal_moves and nb.is_capture(cap) and see(nb, cap) >= 1
                elif threat_ignored:
                    existed = True
                else:
                    # We were in check, so "passing" is not legal: fall back to a static look.
                    attacker = before.piece_at(cap.from_square)
                    existed = (
                        attacker is not None
                        and attacker.color != me
                        and cap.to_square in before.attacks(cap.from_square)
                        and before.piece_at(cap.to_square) is not None
                        and before.piece_at(cap.to_square).color == me
                    )
                if existed:
                    theme = "hung_piece_ignored"
                    threat_ignored = True
                    text = f"Your {victim} on {victim_sq} was already under attack. {played_l} does not deal with it" + lost_how(
                        ", and "
                    )
                else:
                    theme = "hung_piece_unguarded"
                    text = f"{played_l} leaves your {victim} on {victim_sq} without enough protection" + lost_how(": ")
        else:
            theme = "allowed_tactic"
            if ref_n:
                # A fork, pin or skewer is named when the printed moves cash it in; otherwise it is "which wins".
                motif = detect_motif(after, reply)
                if not motif_pays(after, pv_after[:ref_n], motif):
                    motif = None
                what = f"a {MOTIF_LABELS[motif]} that" if motif in MOTIF_LABELS else "which"
                text = f"{played_l} allows {reply_l}, {what} wins {lost_pts}: {ref_shown}."
            else:
                said_less = True
                text = plain
        if had_mate:
            flags.append("missed_mate")
            text += mate_also
        elif could_win and mat_best >= 2:
            flags.append("missed_win")
            text += f" You also had {best_l}, which wins {won_pts}."
        elif said_less and best is not None:
            text += f" {best_l} was stronger."
    elif could_win and best is not None and best_n:
        if before.is_capture(best) and see(before, best) >= 1:
            theme = "missed_free_piece"
            victim = NAMES[captured_piece_type(before, best)]
            victim_sq = chess.square_name(best.to_square)
            text = f"{best_l} simply wins material: the {victim} on {victim_sq} was not properly defended ({best_shown})."
        else:
            theme = "missed_tactic"
            motif = detect_motif(before, best)
            if not motif_pays(before, pv_best[:best_n], motif):
                motif = None
            what = f"a {MOTIF_LABELS[motif]}" if motif in MOTIF_LABELS else "a tactic"
            text = f"{best_l} was {what} winning {won_pts}: {best_shown}."
    else:
        # Also a win of material the engine's line never shows on the board within the moves printed: the
        # kind of error stays what it was, and the sentence claims nothing it cannot show.
        if could_win and best is not None:
            theme = "missed_free_piece" if before.is_capture(best) and see(before, best) >= 1 else "missed_tactic"
            if theme == "missed_free_piece":
                victim_sq = chess.square_name(best.to_square)
        else:
            theme = "missed_opportunity" if (opp_erred and held_status_quo) else "positional"
        text = f"{best_l} was stronger. Engine line: {best_line}."
        if reply_l:
            text += f" After {played_l} the reply {reply_l} is the problem ({refutation})."

    if threat_ignored and THEMES[theme]["group"] != "vision":
        flags.append("missed_threat")
    if opp_erred:
        flags.append("opp_just_blundered")

    return {
        "theme": theme,
        "motif": motif,
        "flags": flags,
        "explanation": text,
        "material_played": mat_played,
        "material_best": mat_best,
        "victim_square": victim_sq,
        "best_line": best_line,
        "refutation": refutation,
    }


# --------------------------------------------------------------------- game level


def _game_accuracy(accs: list[float]) -> float | None:
    if not accs:
        return None
    arith = mean(accs)
    harm = len(accs) / total(1 / max(a, 1.0) for a in accs)
    return round1((arith + harm) / 2)


def _result_for(result: str, color: chess.Color) -> str:
    if result == "1/2-1/2":
        return "draw"
    if result == "1-0":
        return "win" if color == chess.WHITE else "loss"
    if result == "0-1":
        return "win" if color == chess.BLACK else "loss"
    return "unknown"


def _opening_review(pg: ParsedGame, color: chess.Color, wins: list[float]) -> dict:
    """Opening-principle check on the player's first 10 moves."""
    board = chess.Board(pg.start_fen)
    standard = pg.start_fen == chess.STARTING_FEN
    home_minors = (
        [chess.B1, chess.G1, chess.C1, chess.F1] if color == chess.WHITE else [chess.B8, chess.G8, chess.C8, chess.F8]
    )
    castled_move = None
    queen_first_move = None
    repeats: list[int] = []
    pawn_moves = 0
    developed_by_10 = None
    moved_from_home: set[int] = set()
    piece_squares_moved: set[int] = set()  # current squares of pieces that already moved
    own = 0
    for i, mv in enumerate(pg.moves):
        if board.turn == color:
            own += 1
            pt = board.piece_type_at(mv.from_square)
            if board.is_castling(mv) and castled_move is None:
                castled_move = own
            if own <= 10:
                if pt == chess.PAWN:
                    pawn_moves += 1
                if pt == chess.QUEEN and queen_first_move is None and not board.is_capture(mv):
                    queen_first_move = own
                if (
                    pt in (chess.KNIGHT, chess.BISHOP, chess.QUEEN)
                    and mv.from_square in piece_squares_moved
                    and not board.is_capture(mv)
                    and not board.is_attacked_by(not color, mv.from_square)
                ):
                    repeats.append(own)
            if pt != chess.PAWN:
                piece_squares_moved.discard(mv.from_square)
                piece_squares_moved.add(mv.to_square)
            if mv.from_square in home_minors:
                moved_from_home.add(mv.from_square)
            board.push(mv)
            if own == 10:
                developed_by_10 = sum(
                    1
                    for sq in home_minors
                    if sq in moved_from_home
                    or board.piece_at(sq) is None
                    or board.piece_at(sq).color != color
                )
        else:
            # A piece of ours captured on its square is no longer "ours that moved".
            piece_squares_moved.discard(mv.to_square)
            board.push(mv)

    total_own = own
    issues: list[str] = []
    if standard and total_own >= 10:
        if castled_move is None and total_own >= 15:
            issues.append("never_castled")
        elif castled_move is not None and castled_move > 12:
            issues.append("late_castling")
        if queen_first_move is not None and queen_first_move <= 5:
            issues.append("early_queen")
        if len(repeats) >= 2:
            issues.append("moved_piece_twice")
        if developed_by_10 is not None and developed_by_10 <= 2:
            issues.append("slow_development")
        if pawn_moves >= 6:
            issues.append("too_many_pawn_moves")

    idx = min(len(wins) - 1, 20)
    return {
        "castled_move": castled_move,
        "queen_first_move": queen_first_move,
        "repeat_moves": repeats,
        "pawn_moves_first_10": pawn_moves,
        "minors_developed_by_10": developed_by_10,
        "win_after_move_10": round1(wins[idx]) if wins else None,
        "issues": issues,
    }


OPENING_ISSUES = {
    "never_castled": "Your king never castled.",
    "late_castling": "You castled late (after move 12).",
    "early_queen": "Your queen came out in the first 5 moves.",
    "moved_piece_twice": "You moved the same piece more than once before finishing development.",
    "slow_development": "Only two or fewer minor pieces were developed by move 10.",
    "too_many_pawn_moves": "Six or more of your first 10 moves were pawn moves.",
}


def analyse_game(
    pg: ParsedGame,
    color: chess.Color,
    engine: Engine,
    depth: int = 16,
    progress=None,
) -> dict:
    """Full review of one game from the point of view of `color`."""
    boards = [chess.Board(pg.start_fen)]
    for mv in pg.moves:
        b = boards[-1].copy(stack=False)
        b.push(mv)
        boards.append(b)
    n = len(pg.moves)

    evals: list[Eval] = []
    for i, b in enumerate(boards):
        evals.append(engine.evaluate(b, depth))
        if progress:
            progress(i + 1, len(boards))

    tc = pg.time_control
    wins_player = [ev.win_for(color) for ev in evals]

    plies: list[dict] = []
    errors: list[dict] = []
    threats: list[dict] = []
    phase_rank = 0

    def follow_steps(start: chess.Board, pv: list[chess.Move], mover: chess.Color) -> list[dict]:
        """After the first correct move of a drill: further moves worth asking for,
        for as long as one move is clearly best."""
        steps: list[dict] = []
        b = start.copy(stack=False)
        idx = 0
        while len(steps) < 2:
            if idx + 1 >= len(pv) or pv[idx] not in b.legal_moves:
                break
            b.push(pv[idx])
            if pv[idx + 1] not in b.legal_moves:
                break
            b.push(pv[idx + 1])
            idx += 2
            if b.is_game_over() or idx >= len(pv) or b.legal_moves.count() < 2:
                break
            multi = engine.analyse(b, depth, multipv=3)
            acc = _solutions(multi, mover)
            best_mate = multi[0].mate_for(mover)
            mating = best_mate is not None and 0 < best_mate <= 5
            gap = multi[0].win_for(mover) - multi[-1].win_for(mover)
            if pv[idx] not in acc:
                break  # the line and the fresh search disagree
            if not mating and (len(acc) >= len(multi) or gap < 8):
                break  # several moves equally good: nothing to find
            steps.append(
                {
                    "reply": pv[idx - 1].uci(),
                    "fen": b.fen(en_passant="fen"),
                    "accept": [m.uci() for m in acc],
                    "accept_san": [b.san(m) for m in acc if m in b.legal_moves],
                }
            )
        return steps

    for i, mv in enumerate(pg.moves):
        before, after = boards[i], boards[i + 1]
        mover = before.turn
        is_player = mover == color
        ev_b, ev_a = evals[i], evals[i + 1]

        win_best, win_played = ev_b.win_for(mover), ev_a.win_for(mover)
        same_as_best = ev_b.best == mv
        win_loss = 0.0 if same_as_best else max(0.0, win_best - win_played)
        cp_loss = 0 if same_as_best else max(0, _clamp_cp(ev_b.cp_for(mover)) - _clamp_cp(ev_a.cp_for(mover)))
        mate_b, mate_a = ev_b.mate_for(mover), ev_a.mate_for(mover)
        missed_mate = (
            not same_as_best and mate_b is not None and 0 < mate_b <= 5 and not (mate_a is not None and mate_a > 0)
        )

        # Clock bookkeeping.
        clock = pg.clocks[i] if i < len(pg.clocks) else None
        spent = None
        if clock is not None and tc.base is not None:
            prev = pg.clocks[i - 2] if i >= 2 else tc.base
            if prev is not None:
                spent = round1(max(0.0, prev - clock + tc.increment))

        phase_rank = max(phase_rank, PHASES.index(phase_of(before)))
        phase = PHASES[phase_rank]

        best_ev = ev_b
        multi: list[Eval] | None = None

        def grade(loss: float) -> str | None:
            # Early on, several book moves sit within engine noise of each other:
            # only call it an error if real material value is at stake.
            if before.fullmove_number <= OPENING_TOLERANCE_MOVES and cp_loss < 100:
                return None
            return classify(loss)

        klass = grade(win_loss)
        if is_player and (klass or missed_mate) and not before.is_game_over():
            # Second opinion with several lines from the same search: removes depth noise
            # and tells us which other moves were also fine.
            multi = engine.analyse(before, depth, multipv=3)
            best_ev = multi[0]
            for ev in multi:
                if ev.best == mv:
                    win_loss = min(win_loss, max(0.0, best_ev.win_for(mover) - ev.win_for(mover)))
                    break
            else:
                win_loss = min(win_loss, max(0.0, best_ev.win_for(mover) - win_played)) if klass else win_loss
            klass = grade(win_loss)
            mb = best_ev.mate_for(mover)
            missed_mate = missed_mate and mb is not None and 0 < mb <= 5

        best_move = best_ev.best
        ply = {
            "ply": i + 1,
            "move_no": before.fullmove_number,
            "side": "w" if mover == chess.WHITE else "b",
            "is_player": is_player,
            "san": before.san(mv),
            "uci": mv.uci(),
            "label": move_label(before, mv),
            "fen": after.fen(en_passant="fen"),
            "eval": ev_a.text(),
            "cp": _clamp_cp(ev_a.cp_for(chess.WHITE)),
            "win": round1(ev_a.win_for(chess.WHITE)),
            "best_san": before.san(best_move) if best_move and best_move in before.legal_moves else None,
            "best_uci": best_move.uci() if best_move else None,
            "class": klass,
            "win_loss": round1(win_loss),
            "cp_loss": cp_loss,
            "accuracy": round1(move_accuracy(win_loss)),
            "clock": clock,
            "spent": spent,
            "phase": phase,
        }
        plies.append(ply)

        # Threat drill material: did the opponent's last move create a concrete threat here?
        if is_player and i >= 1 and not before.is_check():
            found = find_threats(before, boards[i - 1].copy(stack=False))
            passed = pass_turn(before)
            if found and passed is not None:
                pass_ev = engine.evaluate(passed, max(8, depth - 4))
                free = pass_ev.pv[0].uci() if pass_ev.pv else None
                # "The threat" is the one move the engine would play if the player did nothing, and only when it
                # is among the captures and mates found on the board. Another capture that looks the same by
                # the count on one square (two men can take the knight) is not stored as an answer: one of
                # them may lose the queen, and nothing has searched it.
                hit = next((dict(t) for t in found if t["uci"] == free), None)
                if hit is not None and not hit["mate"]:
                    # The count on one square says what the capture wins; the engine's own line has to bear it
                    # out (the bishop is taken, and a check wins the knight back). Where the line settles on
                    # less, that is what is said, and under two points it is no threat worth a drill. Where
                    # the line never settles, "wins" is kept only if the last place a count can stop, the
                    # reply included, shows at least as much; otherwise the drill says what is taken, no more.
                    got, plies_seen, calm = settle(passed, pass_ev.pv, not mover)
                    if calm and plies_seen >= 2:
                        if got < hit["wins"]:
                            hit = dict(hit, wins=got, say="ahead") if got >= 2 else None
                    else:
                        stops = closed_counts(passed, pass_ev.pv, not mover, 10)
                        if not stops or stops[-1][0] < 2 or stops[-1][1] < hit["wins"]:
                            hit = dict(hit, say="takes")
                if hit is not None and best_ev.win_for(mover) - pass_ev.win_for(mover) >= 8:
                    remains = threat_remains(after.copy(stack=False), hit)
                    big = klass in ("mistake", "blunder")
                    # dealt: threat gone and the move was fine; dealt_but_error: gone, but the move lost ground
                    # anyway; allowed_ok: still there, yet the move was fine (something stronger); allowed_slip:
                    # still there and the move gave up a little (an inaccuracy); missed: still there and it cost.
                    if remains:
                        outcome = "missed" if big else "allowed_slip" if klass == "inaccuracy" else "allowed_ok"
                    else:
                        outcome = "dealt_but_error" if big else "dealt"
                    threats.append(
                        {
                            "ply": i + 1,
                            "fen": before.fen(en_passant="fen"),
                            "last_move": pg.moves[i - 1].uci(),
                            "last_san": plies[i - 1]["san"],
                            "last_label": plies[i - 1]["label"],
                            "accept": [hit["uci"]],
                            "threat_san": hit["san"],
                            "mate": hit["mate"],
                            "wins": hit["wins"],
                            "text": threat_text(hit),
                            "played_san": ply["san"],
                            "played_label": ply["label"],
                            "best_san": ply["best_san"],
                            "outcome": outcome,
                            "handled": outcome != "missed",
                        }
                    )

        if not (is_player and multi is not None and (klass or missed_mate)):
            continue

        # Threat check: what would the opponent do if we passed?
        threat_move, threat_real = None, False
        nb = pass_turn(before) if klass in ("mistake", "blunder") else None
        if nb is not None:
            if not nb.is_game_over():
                null_ev = engine.evaluate(nb, max(8, depth - 4))
                threat_move = null_ev.best
                threat_real = best_ev.win_for(mover) - null_ev.win_for(mover) >= 10

        opp_erred = i >= 1 and plies[i - 1]["class"] in ("mistake", "blunder")
        w_prev = wins_player[i - 1] if i >= 1 else wins_player[0]
        held = win_played >= w_prev - 5
        detail = _describe(before, after, mv, best_ev, ev_a, threat_move, threat_real, opp_erred, held)

        flags = detail["flags"]
        if spent is not None and tc.base:
            if clock is not None and clock < max(30.0, 0.1 * tc.base):
                flags.append("time_trouble")
            elif spent <= max(2.0, 0.01 * tc.base) and before.fullmove_number > 6:
                flags.append("too_fast")
            elif spent >= max(30.0, 0.1 * tc.base):
                flags.append("long_think")
        w_before = best_ev.win_for(mover)
        if w_before >= 80:
            flags.append("while_winning")
        elif w_before <= 20:
            flags.append("while_losing")

        solutions = _solutions(multi, mover)
        errors.append(
            {
                "ply": i + 1,
                "move_no": before.fullmove_number,
                "label": ply["label"],
                "phase": phase,
                "class": klass or "missed_mate",
                "fen": before.fen(en_passant="fen"),
                "last_move": pg.moves[i - 1].uci() if i >= 1 else None,
                "played_san": ply["san"],
                "played_uci": mv.uci(),
                "best_san": ply["best_san"],
                "best_uci": ply["best_uci"],
                "solutions": [m.uci() for m in solutions],
                "solutions_san": [before.san(m) for m in solutions if m in before.legal_moves],
                "best_line_uci": [m.uci() for m in best_ev.pv[:8]],
                "best_line_san": san_list(before, best_ev.pv),
                "win_before": round1(w_before),
                "win_after": round1(win_played),
                "win_loss": round1(win_loss),
                "eval_before": best_ev.text_for(mover),
                "eval_after": ev_a.text_for(mover),
                "clock": clock,
                "spent": spent,
                **detail,
                "follow": follow_steps(before, best_ev.pv, mover)
                if (klass in ("mistake", "blunder") or missed_mate) and best_ev.best in solutions
                else [],
            }
        )

    # ------------------------------------------------------------- summaries
    def side_summary(is_player: bool) -> dict:
        mine = [p for p in plies if p["is_player"] == is_player]
        counts = {k: sum(1 for p in mine if p["class"] == k) for k in ("blunder", "mistake", "inaccuracy")}
        by_phase = {}
        for ph in PHASES:
            sub = [p for p in mine if p["phase"] == ph]
            if sub:
                by_phase[ph] = {
                    "moves": len(sub),
                    "accuracy": _game_accuracy([p["accuracy"] for p in sub]),
                    "errors": sum(1 for p in sub if p["class"] in ("blunder", "mistake")),
                    "win_lost": round1(total(p["win_loss"] for p in sub)),
                }
        return {
            "moves": len(mine),
            "accuracy": _game_accuracy([p["accuracy"] for p in mine]),
            "acpl": round1(mean([p["cp_loss"] for p in mine])) if mine else None,
            **counts,
            "by_phase": by_phase,
        }

    result = _result_for(pg.headers.get("Result", "*"), color)
    was_winning = any(a >= 80 and b >= 80 for a, b in zip(wins_player, wins_player[1:]))
    was_losing = any(a <= 20 and b <= 20 for a, b in zip(wins_player, wins_player[1:]))
    term = termination(pg.headers, boards[-1])
    story = {
        "max_win": round1(max(wins_player)),
        "min_win": round1(min(wins_player)),
        "final_win": round1(wins_player[-1]),
        "was_winning": was_winning,
        "was_losing": was_losing,
        "threw_win": was_winning and result in ("loss", "draw"),
        "comeback": was_losing and result == "win",
        "lost_on_time_ahead": result == "loss" and term == "time" and wins_player[-1] >= 65,
    }

    # Time habits.
    player_plies = [p for p in plies if p["is_player"]]
    spent_all = [p["spent"] for p in player_plies if p["spent"] is not None]
    time_info = None
    if spent_all and tc.base:
        big = [e for e in errors if e["class"] in ("mistake", "blunder")]
        big_spent = [e["spent"] for e in big if e["spent"] is not None]
        last_clock = next((p["clock"] for p in reversed(player_plies) if p["clock"] is not None), None)
        time_info = {
            "avg_spent": round1(mean(spent_all)),
            "avg_spent_on_errors": round1(mean(big_spent)) if big_spent else None,
            "clock_left": last_clock,
            "clock_left_pct": round1(100 * last_clock / tc.base) if last_clock is not None else None,
            "moves_in_time_trouble": sum(
                1 for p in player_plies if p["clock"] is not None and p["clock"] < max(30.0, 0.1 * tc.base)
            ),
            "fast_errors": sum(1 for e in big if "too_fast" in e["flags"]),
            "time_trouble_errors": sum(1 for e in big if "time_trouble" in e["flags"]),
        }

    sans = [p["san"] for p in plies]
    name = opening_name(pg.headers, sans)
    player_name = pg.white if color == chess.WHITE else pg.black
    opp_name = pg.black if color == chess.WHITE else pg.white

    def _rating(key: str) -> int | None:
        try:
            return int(pg.headers.get(key, ""))
        except ValueError:
            return None

    return {
        "id": game_id(pg),
        "v": ANALYSIS_VERSION,
        "tool_version": __version__,
        "analysed_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "engine": engine.name,
        "depth": depth,
        "white": pg.white,
        "black": pg.black,
        "player": "white" if color == chess.WHITE else "black",
        "player_name": player_name,
        "opponent_name": opp_name,
        "player_rating": _rating("WhiteElo" if color == chess.WHITE else "BlackElo"),
        "opponent_rating": _rating("BlackElo" if color == chess.WHITE else "WhiteElo"),
        "date": game_date(pg.headers),
        "link": web_link(pg.headers.get("Link")) or web_link(pg.headers.get("Site")),
        "time_control": {
            "raw": tc.raw,
            "base": tc.base,
            "increment": tc.increment,
            "category": site_category(tc.category, from_chess_com(pg.headers)),
        },
        "eco": pg.headers.get("ECO"),
        "opening": name,
        "opening_family": opening_family(name),
        "result": result,
        "termination": term,
        "moves": (n + 1) // 2,
        "start_fen": pg.start_fen,
        "player_summary": side_summary(True),
        "opponent_summary": side_summary(False),
        "story": story,
        "opening_review": _opening_review(pg, color, wins_player),
        "time": time_info,
        "errors": errors,
        "threats": threats,
        "plies": plies,
        "coach_notes": "",
        "pgn": pg.pgn,
    }
