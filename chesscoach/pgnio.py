"""Reading games: PGN text (chess.com / lichess exports), clocks, headers, player side."""

from __future__ import annotations

import hashlib
import io
import re
from dataclasses import dataclass, field

import chess
import chess.pgn

_CLK = re.compile(r"\[%clk\s+(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)\]")


@dataclass
class TimeControl:
    raw: str = ""
    base: float | None = None  # seconds
    increment: float = 0.0
    daily: bool = False

    @property
    def category(self) -> str:
        if self.daily:
            return "daily"
        if self.base is None:
            return "unknown"
        est = self.base + 40 * self.increment
        if est < 180:
            return "bullet"
        if est < 600:
            return "blitz"
        if est < 1800:
            return "rapid"
        return "classical"


def parse_time_control(raw: str | None) -> TimeControl:
    raw = (raw or "").strip()
    tc = TimeControl(raw=raw)
    if not raw or raw in ("-", "?"):
        return tc
    if "/" in raw:  # chess.com daily: "1/86400"
        tc.daily = True
        return tc
    m = re.fullmatch(r"(\d+(?:\.\d+)?)(?:\+(\d+(?:\.\d+)?))?", raw)
    if m:
        tc.base = float(m.group(1))
        tc.increment = float(m.group(2) or 0)
    return tc


def parse_clock(comment: str) -> float | None:
    m = _CLK.search(comment or "")
    if not m:
        return None
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


@dataclass
class ParsedGame:
    game: chess.pgn.Game
    headers: dict
    moves: list[chess.Move]
    clocks: list[float | None]  # clock of the mover after each ply
    start_fen: str
    time_control: TimeControl = field(default_factory=TimeControl)

    @property
    def white(self) -> str:
        return self.headers.get("White", "?")

    @property
    def black(self) -> str:
        return self.headers.get("Black", "?")


def looks_like_fen(text: str) -> bool:
    text = text.strip()
    if "\n" in text or "[" in text:
        return False
    try:
        chess.Board(text)
        return text.count("/") == 7
    except ValueError:
        return False


def read_games(text: str) -> list[ParsedGame]:
    """Parse every game in a PGN string. Tolerates bare move lists without headers."""
    text = text.replace("\r\n", "\n").strip()
    out: list[ParsedGame] = []
    stream = io.StringIO(text)
    while True:
        game = chess.pgn.read_game(stream)
        if game is None:
            break
        moves, clocks = [], []
        node = game
        while node.variations:
            node = node.variations[0]
            moves.append(node.move)
            clocks.append(parse_clock(node.comment))
        if not moves:
            continue
        headers = dict(game.headers)
        out.append(
            ParsedGame(
                game=game,
                headers=headers,
                moves=moves,
                clocks=clocks,
                start_fen=game.board().fen(),
                time_control=parse_time_control(headers.get("TimeControl")),
            )
        )
    return out


def game_id(pg: ParsedGame) -> str:
    """Stable id: the site's own game number when present, else a hash of the moves."""
    link = pg.headers.get("Link") or pg.headers.get("Site") or ""
    m = re.search(r"chess\.com/game/(?:live|daily)/(\d+)", link)
    if m:
        return f"cc-{m.group(1)}"
    m = re.search(r"lichess\.org/(?:game/)?(\w{8})", link)
    if m:
        return f"li-{m.group(1)}"
    h = hashlib.sha1()
    h.update(pg.start_fen.encode())
    h.update(" ".join(mv.uci() for mv in pg.moves).encode())
    h.update((pg.headers.get("Date", "") + pg.white + pg.black).encode())
    return "g-" + h.hexdigest()[:10]


def game_date(headers: dict) -> str | None:
    """ISO date of the game, if the headers carry a usable one."""
    raw = headers.get("UTCDate") or headers.get("Date") or headers.get("EndDate") or ""
    m = re.fullmatch(r"(\d{4})\.(\d{2})\.(\d{2})", raw.strip())
    return f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else None


def opening_name(headers: dict, sans: list[str]) -> str:
    """Opening name from headers (chess.com ECOUrl / lichess Opening), else the first moves."""
    if headers.get("Opening") and headers["Opening"] != "?":
        return headers["Opening"]
    url = headers.get("ECOUrl") or ""
    m = re.search(r"/openings/([^?#]+)", url)
    if m:
        name = m.group(1).replace("-", " ")
        # chess.com appends the move list ("...3.Bc4 Bc5"); drop it and keep the name.
        name = re.split(r"\s\d+\.", name)[0].strip()
        if name:
            return name
    head = []
    for i, s in enumerate(sans[:4]):
        head.append(f"{i // 2 + 1}.{s}" if i % 2 == 0 else s)
    return " ".join(head) if head else "?"


def opening_family(name: str) -> str:
    """Coarser opening bucket for repertoire stats ("Italian Game", "Sicilian Defense")."""
    name = re.split(r"[:,]", name)[0].strip()
    words = name.split()
    for i, w in enumerate(words):
        if w in ("Game", "Defense", "Defence", "Opening", "Gambit", "Attack", "System") and i >= 1:
            return " ".join(words[: i + 1])
    return " ".join(words[:3]) if words else "?"


GENERIC_NAMES = {"", "?", "anonymous", "anon", "white", "black", "player"}


def termination(headers: dict, final_board: chess.Board | None = None) -> str:
    """Short reason the game ended: checkmate, resignation, time, abandoned, draw type..."""
    t = (headers.get("Termination") or "").lower()
    if t == "normal" and final_board is not None:
        # Lichess says only "Normal": work out what that means from the final position.
        if final_board.is_checkmate():
            return "checkmate"
        if final_board.is_stalemate():
            return "stalemate"
        if final_board.is_insufficient_material():
            return "insufficient material"
        return "resignation" if headers.get("Result") in ("1-0", "0-1") else "draw"
    for key, label in [
        ("checkmate", "checkmate"),
        ("resign", "resignation"),
        ("on time", "time"),
        ("time forfeit", "time"),
        ("timeout", "time"),
        ("abandon", "abandoned"),
        ("stalemate", "stalemate"),
        ("repetition", "repetition"),
        ("agreement", "agreement"),
        ("insufficient", "insufficient material"),
        ("50-move", "50-move rule"),
    ]:
        if key in t:
            return label
    return t or "unknown"


def resolve_side(pg: ParsedGame, usernames: list[str], side: str | None = None) -> chess.Color | None:
    """Which colour the user played: explicit --as wins, else match known usernames."""
    if side:
        return chess.WHITE if side.lower().startswith("w") else chess.BLACK
    names = {u.lower() for u in usernames if u and u.lower() not in GENERIC_NAMES}
    w, b = pg.white.lower(), pg.black.lower()
    if w in names and b not in names:
        return chess.WHITE
    if b in names and w not in names:
        return chess.BLACK
    return None
