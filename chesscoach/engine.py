"""Thin wrapper around a UCI engine (Stockfish) plus eval -> win% helpers."""

from __future__ import annotations

import math
import os
import shutil
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal

import chess
import chess.engine

MATE_CP = 10000  # centipawn stand-in for "forced mate"
CP_CAP = 1000  # cap used when averaging centipawn loss

_CANDIDATES = [
    "/usr/games/stockfish",
    "/usr/local/bin/stockfish",
    "/usr/bin/stockfish",
    "/opt/homebrew/bin/stockfish",
]


class EngineNotFound(RuntimeError):
    pass


def find_engine() -> str:
    env = os.environ.get("STOCKFISH_PATH")
    if env and os.path.exists(env):
        return env
    found = shutil.which("stockfish")
    if found:
        return found
    for c in _CANDIDATES:
        if os.path.exists(c):
            return c
    raise EngineNotFound(
        "Stockfish not found. Run ./setup.sh (or install it: "
        "`apt-get install stockfish` / `brew install stockfish`), "
        "or set STOCKFISH_PATH."
    )


def win_pct(cp: int | None, mate: int | None = None) -> float:
    """Win probability (0-100) for the side the score is given for.

    Uses the Lichess logistic fit, the same curve behind their accuracy numbers.
    """
    if mate is not None:
        return 100.0 if mate > 0 else 0.0
    cp = max(-CP_CAP * 2, min(CP_CAP * 2, cp or 0))
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def move_accuracy(win_loss: float) -> float:
    """Accuracy (0-100) of one move from the win% it gave away."""
    acc = 103.1668 * math.exp(-0.04354 * max(0.0, win_loss)) - 3.1669
    return max(0.0, min(100.0, acc))


@dataclass
class Eval:
    """Evaluation from White's point of view."""

    cp: int | None  # None when it is a forced mate
    mate: int | None  # +n: White mates in n, -n: Black mates in n
    pv: list[chess.Move] = field(default_factory=list)

    def cp_for(self, color: chess.Color) -> int:
        """Centipawns for `color`, with mates mapped to a large number."""
        if self.mate is not None:
            v = MATE_CP - abs(self.mate) if self.mate > 0 else -MATE_CP + abs(self.mate)
        else:
            v = self.cp or 0
        return v if color == chess.WHITE else -v

    def mate_for(self, color: chess.Color) -> int | None:
        if self.mate is None:
            return None
        return self.mate if color == chess.WHITE else -self.mate

    def win_for(self, color: chess.Color) -> float:
        w = win_pct(self.cp, self.mate)
        return w if color == chess.WHITE else 100 - w

    @property
    def best(self) -> chess.Move | None:
        return self.pv[0] if self.pv else None

    def text_for(self, color: chess.Color) -> str:
        """From `color`'s side: +1.3 is good for them, 'mate in 2' / 'mated in 2' for forced mates."""
        m = self.mate_for(color)
        if m is not None:
            return f"mate in {abs(m)}" if m > 0 else f"mated in {abs(m)}"
        return fixed1(self.cp_for(color))

    def text(self) -> str:
        """Human readable, White's point of view: +1.3, -0.4, #5, #-2."""
        if self.mate is not None:
            return f"#{self.mate}"
        return fixed1(self.cp or 0)


def fixed1(cp: int) -> str:
    """Pawns to one decimal with a sign, printed the way the app prints them: a tie goes away from zero
    (JavaScript's toFixed on the same number), so 25 centipawns is +0.3 in both and not +0.2 in one."""
    v = cp / 100
    return ("+" if v >= 0 else "-") + str(Decimal(abs(v)).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))


def terminal_eval(board: chess.Board) -> Eval | None:
    """Eval for a finished position, without asking the engine."""
    if board.is_checkmate():
        # Side to move is mated; recorded as a mate score for the winner.
        return Eval(cp=None, mate=1 if board.turn == chess.BLACK else -1, pv=[])
    if board.is_stalemate() or board.is_insufficient_material():
        return Eval(cp=0, mate=None, pv=[])
    return None


class Engine:
    def __init__(self, path: str | None = None, threads: int | None = None, hash_mb: int = 128):
        self.path = path or find_engine()
        self.engine = chess.engine.SimpleEngine.popen_uci(self.path)
        if threads is None:
            threads = max(1, min(4, (os.cpu_count() or 2) - 1))
        opts = {"Threads": threads, "Hash": hash_mb}
        self.engine.configure({k: v for k, v in opts.items() if k in self.engine.options})
        self.name = self.engine.id.get("name", "engine")

    def __enter__(self) -> "Engine":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def close(self) -> None:
        try:
            self.engine.quit()
        except Exception:
            pass

    def analyse(self, board: chess.Board, depth: int, multipv: int = 1) -> list[Eval]:
        """Top `multipv` lines for the side to move, best first."""
        term = terminal_eval(board)
        if term is not None:
            return [term]
        limit = chess.engine.Limit(depth=depth, time=20)
        infos = self.engine.analyse(board, limit, multipv=multipv)
        if isinstance(infos, dict):
            infos = [infos]
        out: list[Eval] = []
        for info in infos:
            if "score" not in info:
                continue
            score = info["score"].white()
            out.append(Eval(cp=score.score(), mate=score.mate(), pv=list(info.get("pv", []))))
        return out or [Eval(cp=0, mate=None, pv=[])]

    def evaluate(self, board: chess.Board, depth: int) -> Eval:
        return self.analyse(board, depth, 1)[0]
