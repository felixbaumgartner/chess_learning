"""Reading games: PGN text (chess.com / lichess exports), clocks, headers, player side."""

from __future__ import annotations

import hashlib
import io
import logging
import re
from dataclasses import dataclass, field

import chess
import chess.pgn

# A move that cannot be read is reported by read_games_report itself.
logging.getLogger("chess.pgn").setLevel(logging.CRITICAL)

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


def web_link(v: str | None) -> str | None:
    """The link becomes something to click on: only a web address is kept, whatever the header says."""
    v = (v or "").strip()
    return v if re.fullmatch(r"https?://[^\s\"'<>]+", v, re.I) else None


def from_chess_com(headers: dict) -> bool:
    return bool(re.search(r"chess\.com", (headers.get("Site") or "") + " " + (headers.get("Link") or ""), re.I))


def site_category(category: str, on_chess_com: bool) -> str:
    """chess.com calls every live game of ten minutes or more rapid (30|0, 60|0 as well); only Lichess has "classical"."""
    return "rapid" if category == "classical" and on_chess_com else category


def cat_of(g: dict) -> str:
    """The time-control class of a stored game. Games stored before the rule above was known are read by it too."""
    on_cc = bool(re.search(r"chess\.com", g.get("link") or "", re.I)) or str(g.get("id") or "").startswith("cc-")
    return site_category((g.get("time_control") or {}).get("category") or "unknown", on_cc)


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


def standard_variant(v: str | None) -> bool:
    """Variants are other games with other rules: reviewing one by the rules of chess would teach the wrong thing."""
    return (v or "").strip().lower() in ("", "standard", "from position", "chess")


_HEADER_LINE = re.compile(r'^\s*\[\w+\s+"(?:[^"\\]|\\.)*"\]\s*$', re.M)
# Not moves: annotation glyphs, results, bare move numbers, "e.p.", evaluation signs.
_NOT_A_MOVE = re.compile(r"^(?:\$\d+|\d+\.*|[!?]+|[eE]\.?[pP]\.?|[-+=/~∞±∓]+)$")
_RESULT = re.compile(r"^(?:1-0|0-1|1/2-1/2|½-½|\*)$")


def _mainline_tokens(body: str) -> list[str | None]:
    """The move tokens of the main line, read the way docs/app/core.js reads them: nothing is skipped as noise
    unless it is known not to be a move, so a mistyped move is seen instead of dropped. None stands for the result."""
    out: list[str | None] = []
    i, depth, n = 0, 0, len(body)
    while i < n:
        c = body[i]
        if c == "{":
            end = body.find("}", i)
            i = n if end < 0 else end + 1
        elif c == "(":
            depth += 1
            i += 1
        elif c == ")":
            depth = max(0, depth - 1)
            i += 1
        elif c == ";":
            nl = body.find("\n", i)
            i = n if nl < 0 else nl + 1
        elif c.isspace():
            i += 1
        else:
            j = i
            while j < n and not (body[j].isspace() or body[j] in "{}();"):
                j += 1
            tok = re.sub(r"^\d+\.+", "", body[i:j])
            i = j
            if depth == 0 and tok and _RESULT.match(tok):
                out.append(None)
            elif depth == 0 and tok and not _NOT_A_MOVE.match(tok):
                out.append(tok)
    return out


def ply_label(start: chess.Board, done: int, tok: str) -> str:
    k = done + (0 if start.turn == chess.WHITE else 1)
    return f"{start.fullmove_number + k // 2}{'...' if k % 2 else '.'}{tok}"


def _unreadable_move(body: str, start: chess.Board, moves: list[chess.Move]) -> str | None:
    """The first move of the text that cannot be played where it stands, or that the PGN library read differently
    (it drops text it does not know, which would cut the game short without a word). None when every move is sound."""
    board = start.copy()
    raw = _mainline_tokens(body)
    tokens = [t for t in raw if t is not None]
    if None in raw and any(t is not None for t in raw[raw.index(None):]):
        # A move after the result: two games run together, not one game.
        k = sum(1 for t in raw[: raw.index(None)] if t is not None)
        return ply_label(start, k, tokens[k])
    for k, tok in enumerate(tokens):
        try:
            mv = board.parse_san(re.sub(r"[!?]+$", "", tok))
        except ValueError:
            return ply_label(start, k, tok)
        if not mv or k >= len(moves) or moves[k] != mv:
            return ply_label(start, k, tok)
        board.push(mv)
    if len(moves) > len(tokens):  # a null move ("--") and the like: a move in the record that is not a move of chess
        return ply_label(start, len(tokens), moves[len(tokens)].uci())
    return None


def read_games_report(text: str) -> tuple[list[ParsedGame], int, list[dict]]:
    """Every game in a PGN string, and what was left out and why: (games, variant games, broken games).

    A game is taken whole or not at all: the part before a move that cannot be played is not a game the
    player played. Tolerates bare move lists without headers.
    """
    text = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("﻿").strip()
    out: list[ParsedGame] = []
    variants = 0
    broken: list[dict] = []
    chunks = re.split(r"\n(?=\[Event\s)", text) if re.search(r"^\[Event\s", text, re.M) else [text]
    for chunk in chunks:
        chunk = chunk.strip()
        if not chunk:
            continue
        stream = io.StringIO(chunk)
        found = []
        while True:
            game = chess.pgn.read_game(stream)
            if game is None:
                break
            found.append(game)
        for game in found:
            headers = dict(game.headers)
            named = {k: v for k, v in headers.items() if v not in ("?", "????.??.??", "*")}
            # The header is looked at first: for a variant it does not know, python-chess cannot even set up the board.
            start = None
            if standard_variant(headers.get("Variant")):
                try:
                    start = game.board()
                except ValueError:
                    start = None
            if start is None or type(start) is not chess.Board or start.chess960:
                variants += 1
                continue
            moves, clocks = [], []
            node = game
            while node.variations:
                node = node.variations[0]
                moves.append(node.move)
                clocks.append(parse_clock(node.comment))
            # One game in the chunk is the rule; only then is its text known, and checked move by move.
            bad = _unreadable_move(_HEADER_LINE.sub("", chunk), start, moves) if len(found) == 1 else None
            if bad is None and game.errors:
                bad = str(game.errors[0]).split(" in ")[0]
            if bad is not None:
                # Text with no headers and no first move is not a game at all, rather than a game with a bad move.
                if moves or named:
                    broken.append({"white": headers.get("White", "?"), "black": headers.get("Black", "?"), "move": bad})
                continue
            if not moves:
                continue
            out.append(
                ParsedGame(
                    game=game,
                    headers=headers,
                    moves=moves,
                    clocks=clocks,
                    start_fen=start.fen(),
                    time_control=parse_time_control(headers.get("TimeControl")),
                )
            )
    return out, variants, broken


def read_games(text: str) -> list[ParsedGame]:
    return read_games_report(text)[0]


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
