"""Reading games: PGN text (chess.com / lichess exports), clocks, headers, player side."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

import chess

_CLK = re.compile(r"\[%clk[ \t\n\r\f\v]+([0-9]+):([0-9]{1,2}):([0-9]{1,2}(?:\.[0-9]+)?)\]")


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


def parse_clock(comment: str) -> float | int | None:
    m = _CLK.search(comment or "")
    if not m:
        return None
    v = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    return int(v) if v == int(v) else v  # 598, not 598.0: the same number the app stores


@dataclass
class ParsedGame:
    headers: dict
    moves: list[chess.Move]
    clocks: list[float | None]  # clock of the mover after each ply
    start_fen: str
    time_control: TimeControl = field(default_factory=TimeControl)
    sans: list[str] = field(default_factory=list)
    pgn: str = ""  # the text of this game, as it was given

    @property
    def white(self) -> str:
        return self.headers.get("White") or "?"

    @property
    def black(self) -> str:
        return self.headers.get("Black") or "?"


# ------------------------------------------------------------------ reading a PGN
# Everything from here to read_games is written twice: here and in docs/app/core.js, rule for rule, so that
# a file gives the same games, the same refusals and the same ids on the command line and in the app.
# tests/fixtures/pgn_cases.json holds the odd inputs with the one answer both must give.

_WS = " \t\n\r\f\v"
_WS_RUN = re.compile(r"[ \t\n\r\f\v]+")
_ZERO_WIDTH = re.compile("[\u200b-\u200d\u2060]")
_ODD_SPACE = re.compile("[\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]")


def clean_text(text: str | None) -> str:
    """Spaces of every other kind (a no-break space from a web page, a byte-order mark) become plain spaces,
    and characters that take no room are dropped, before anything is read."""
    text = "" if text is None else str(text)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return _ODD_SPACE.sub(" ", _ZERO_WIDTH.sub("", text))


def standard_variant(v: str | None) -> bool:
    """Variants are other games with other rules: reviewing one by the rules of chess would teach the wrong thing."""
    return ("" if v is None else str(v)).strip(_WS).lower() in ("", "standard", "from position", "chess")


def chess960_start(fen: str) -> bool:
    """A start position whose castling rights only make sense in Chess960 (king off the e-file, or a rook off its corner)."""
    parts = str(fen).split(" ")
    rights = (parts[2] if len(parts) > 2 else "") or "-"
    rows = parts[0].split("/")
    if rights == "-" or len(rows) != 8:
        return False
    if re.search(r"[^KQkq]", rights):
        return True

    def odd(row: str, king: str, rook: str, k: str, q: str) -> bool:
        r = re.sub(r"[1-8]", lambda d: " " * int(d.group()), row)
        kf = r.find(king)
        if kf < 0:
            return False
        if k in rights:
            rf = next((f for f in range(7, kf, -1) if f < len(r) and r[f] == rook), -1)
            if rf >= 0 and (kf != 4 or rf != 7):
                return True
        if q in rights:
            rf = next((f for f in range(kf) if r[f] == rook), -1)
            if rf >= 0 and (kf != 4 or rf != 0):
                return True
        return False

    return odd(rows[7], "K", "R", "K", "Q") or odd(rows[0], "k", "r", "k", "q")


def read_start(raw: str | None) -> dict | None:
    """The start position a FEN header names: {"fen": ...} as both twins write it (spaces collapsed, missing
    fields filled in, castling rights kept only where king and rook stand at home, an en passant square kept
    only where a pawn has just made the double step), {"variant": True} for a Chess960 start, or None when it
    is not a position a game of chess can go on from."""
    p = _WS_RUN.split(("" if raw is None else str(raw)).strip(_WS))
    if not p[0] or len(p) > 6:
        return None
    p += ["", "w", "-", "-", "0", "1"][len(p):]
    rows = p[0].split("/")
    if len(rows) != 8:
        return None
    g: list[str] = []
    kings = {"K": 0, "k": 0}
    for r in range(8):
        n, digit = 0, False
        for x in rows[r]:
            if "1" <= x <= "8":
                if digit:
                    return None
                digit = True
                n += int(x)
                g += [""] * int(x)
            elif x in "pnbrqkPNBRQK":
                if x in "pP" and r in (0, 7):
                    return None
                if x in "Kk":
                    kings[x] += 1
                digit = False
                n += 1
                g.append(x)
            else:
                return None
        if n != 8:
            return None
    if kings["K"] != 1 or kings["k"] != 1:
        return None
    if p[1] not in ("w", "b"):
        return None
    if (
        not re.fullmatch(r"-|[KQkqA-Ha-h]{1,4}", p[2])
        or not re.fullmatch(r"-|[a-h][36]", p[3])
        or not re.fullmatch(r"[0-9]{1,4}", p[4])
        or not re.fullmatch(r"[0-9]{1,4}", p[5])
    ):
        return None
    if chess960_start(" ".join(p)):
        return {"variant": True}
    rights = ""
    if "K" in p[2] and g[60] == "K" and g[63] == "R":
        rights += "K"
    if "Q" in p[2] and g[60] == "K" and g[56] == "R":
        rights += "Q"
    if "k" in p[2] and g[4] == "k" and g[7] == "r":
        rights += "k"
    if "q" in p[2] and g[4] == "k" and g[0] == "r":
        rights += "q"
    p[2] = rights or "-"
    if p[3] != "-":
        f = ord(p[3][0]) - 97
        if p[1] == "w":
            stepped = p[3][1] == "6" and g[24 + f] == "p" and not g[16 + f] and not g[8 + f]
        else:
            stepped = p[3][1] == "3" and g[32 + f] == "P" and not g[40 + f] and not g[48 + f]
        if not stepped:
            p[3] = "-"
    p[4] = str(int(p[4]))
    p[5] = str(max(1, int(p[5])))
    fen = " ".join(p)
    try:
        board = chess.Board(fen)
    except ValueError:
        return None
    # The side that has just moved may not be standing in check: no game goes on from there.
    if board.was_into_check():
        return None
    return {"fen": fen}


def looks_like_fen(text: str) -> bool:
    text = text.strip()
    if "\n" in text or "[" in text:
        return False
    try:
        chess.Board(text)
        return text.count("/") == 7
    except ValueError:
        return False


# One header line. A quote inside the value may be written \" or, as some sites do, left as it is: then the
# value runs to the last quote of the line.
_HEADER = re.compile(r'^[ \t]*\[[ \t]*([A-Za-z0-9_+#=:-]+)[ \t]*"((?:[^"\\]|\\.)*)"[ \t]*\][ \t]*$')
_HEADER_LOOSE = re.compile(r'^[ \t]*\[[ \t]*([A-Za-z0-9_+#=:-]+)[ \t]*"(.*)"[ \t]*\][ \t]*$')
_EVENT_LINE = re.compile(r'^[ \t]*\[[ \t]*Event[ \t]*"')
_RESULT_THEN_HEADER = re.compile(r'((?:^|[ \t\n])(?:1-0|0-1|1/2-1/2|\*)|"[ \t]*\])[ \t]+(?=\[[ \t]*[A-Za-z0-9_+#=:-]+[ \t]*")')


def header_of(ln: str) -> tuple[str, str] | None:
    m = _HEADER.match(ln)
    if m:
        return m.group(1), re.sub(r'\\([\\"])', r"\1", m.group(2))
    m = _HEADER_LOOSE.match(ln)
    return (m.group(1), m.group(2)) if m and '"]' not in m.group(2) else None


def split_games(text: str) -> list[str]:
    """The games in a PGN text: a new one starts at an [Event] line, or at any header line that follows move
    text. A line inside a { comment } is part of the comment, whatever it looks like; only an [Event] line
    after an empty line starts a new game there (the comment was never closed, and the games after it are
    still games)."""
    # A result and the next game's first header on one line, or two headers on one: each header starts a line of its own.
    text = _RESULT_THEN_HEADER.sub(lambda m: m.group(1) + "\n", text)
    chunks: list[str] = []
    cur: list[str] = []
    moves = in_comment = False
    blank = True
    for ln in text.split("\n"):
        head = header_of(ln) is not None
        event = head and bool(_EVENT_LINE.match(ln))
        empty = not ln.strip(_WS)
        if in_comment and not (event and blank):
            head = False
        if head and cur and (moves or event):
            chunks.append("\n".join(cur))
            cur = []
            moves = False
        if head:
            in_comment = False
        else:
            if not empty:
                moves = True
            for c in ln:
                if in_comment:
                    if c == "}":
                        in_comment = False
                elif c == "{":
                    in_comment = True
                elif c == ";":
                    break
        blank = empty
        cur.append(ln)
    if cur:
        chunks.append("\n".join(cur))
    return chunks


def split_chunk(chunk: str) -> tuple[dict, str]:
    """The header lines a game starts with, and the move text after them."""
    lines = chunk.split("\n")
    headers: dict = {}
    i = 0
    while i < len(lines):
        if lines[i].strip(_WS):
            h = header_of(lines[i])
            if h is None:
                break
            headers[h[0]] = h[1]
        i += 1
    return headers, "\n".join(lines[i:])


def ply_label(start_fen: str, done: int, tok: str) -> str:
    parts = start_fen.split(" ")
    k = done + (1 if parts[1] == "b" else 0)
    no = int(parts[5]) if len(parts) > 5 and parts[5].isdigit() and int(parts[5]) else 1
    return f"{no + k // 2}{'...' if k % 2 else '.'}{tok}"


# One written move, matched against the legal moves of the position. The text has to name exactly one of
# them: "Nf3", "Ngf3", "N1f3", "Ng1f3", "g1f3", "exd5", "ed5", "e8=Q", "e8Q", "e8q", "O-O", "0-0", each with
# or without x, +, #, ! and ?. A pawn move written without its file is a push. A piece has a capital letter
# (b is the b-pawn, B a bishop), castling is written with O or 0, and a promotion names its piece.
_SAN = re.compile(r"^([KQRBN]?)([a-h]?)([1-8]?)([x-]?)([a-h][1-8])(?:=?([QRBNqrbn]))?$")


def match_san(board: chess.Board, tok: str) -> chess.Move | None:
    t = re.sub(r"[!?+#]+$", "", tok)
    castle = "q" if t in ("O-O-O", "0-0-0") else "k" if t in ("O-O", "0-0") else None
    if castle:
        for x in board.legal_moves:
            if board.is_queenside_castling(x) if castle == "q" else board.is_kingside_castling(x):
                return x
        return None
    m = _SAN.match(t)
    if not m:
        return None
    full = bool(m.group(2) and m.group(3))
    piece = m.group(1).lower() if m.group(1) else None if full else "p"
    promo = m.group(6).lower() if m.group(6) else None
    found, count = None, 0
    for x in board.legal_moves:
        if chess.square_name(x.to_square) != m.group(5):
            continue
        sym = chess.piece_symbol(board.piece_type_at(x.from_square))
        if piece and sym != piece:
            continue
        frm = chess.square_name(x.from_square)
        if m.group(2) and frm[0] != m.group(2):
            continue
        if m.group(3) and frm[1] != m.group(3):
            continue
        if (chess.piece_symbol(x.promotion) if x.promotion else None) != promo:
            continue
        # Castling is written as castling, or square to square ("e1g1"); "Kg1" is a king move of one square.
        if board.is_castling(x) and not (full and not m.group(1)):
            continue
        if sym == "p" and not m.group(2) and board.is_capture(x):
            continue
        found = x
        count += 1
    return found if count == 1 else None


_RESULT = re.compile(r"^(?:1-0|0-1|1/2-1/2|½-½|\*)$")
_NULL_MOVE = re.compile(r"^(?:--|Z0|0000|@@@@)$")
# Not moves: annotation glyphs, bare move numbers, "e.p.", evaluation signs.
_NOT_A_MOVE = re.compile(r"^(?:\$[0-9]+|[0-9]+\.*|[!?]+|[eE]\.?[pP]\.?|[-+=/~∞±∓]+)$")
_MOVE_SHAPED = re.compile(r"^(?:[KQRBN]?[a-h]?[1-8]?[x-]?[a-h][1-8](?:=?[QRBNqrbn])?|O-O(?:-O)?|0-0(?:-0)?)[!?+#]*$")
START_FEN = chess.STARTING_FEN


def read_games_report(text: str) -> tuple[list[ParsedGame], int, list[dict]]:
    """Every game in a PGN string, and what was left out and why: (games, variant games, broken games).

    A broken game is {"white", "black", "move", "why"}. `why` is "move" (`move` cannot be played where it
    stands), "null_move" (a move left out: "--"), "after_result" (a move after the result: two games run
    together), "side_line" or "comment" (opened and never closed, so what follows is lost) or "fen" (no start
    position); `move` is the place, where there is one. A game is taken whole or not at all: the part before
    an unreadable move is not a game the player played. Tolerates bare move lists without headers.
    """
    text = clean_text(text).strip(_WS)
    out: list[ParsedGame] = []
    variants = 0
    broken: list[dict] = []
    for chunk in split_games(text):
        chunk = chunk.strip(_WS)
        if not chunk:
            continue
        headers, body = split_chunk(chunk)
        white, black = headers.get("White") or "?", headers.get("Black") or "?"
        if not standard_variant(headers.get("Variant")):
            variants += 1
            continue
        fen_header = headers.get("FEN")
        start = read_start(fen_header) if fen_header is not None and str(fen_header).strip(_WS) else {"fen": START_FEN}
        if start is None:
            if body.strip(_WS):
                broken.append({"white": white, "black": black, "move": None, "why": "fen"})
            continue
        if start.get("variant"):
            variants += 1
            continue
        start_fen = start["fen"]
        board = chess.Board(start_fen)
        moves: list[chess.Move] = []
        sans: list[str] = []
        clocks: list[float | None] = []
        i, depth, n = 0, 0, len(body)
        bad: str | None = None
        why: str | None = None
        ended = False
        while i < n and not why:
            c = body[i]
            if c == "{":
                end = body.find("}", i)
                if end < 0:
                    why = "comment"
                    break
                if depth == 0 and moves and clocks[-1] is None:
                    clocks[-1] = parse_clock(body[i:end])
                i = end + 1
            elif c == "(":
                depth += 1
                i += 1
            elif c == ")":
                depth = max(0, depth - 1)
                i += 1
            elif c == "}":
                i += 1
            elif c == ";":
                nl = body.find("\n", i)
                i = n if nl < 0 else nl + 1
            elif c in _WS:
                i += 1
            else:
                j = i
                while j < n and body[j] not in _WS and body[j] not in "{}();":
                    j += 1
                tok = re.sub(r"^[0-9]+\.+", "", body[i:j])
                i = j
                if depth > 0:
                    continue
                if _RESULT.match(tok):
                    ended = True
                    continue
                # A move that was left out is not a move of chess: the game cannot be followed past it.
                if _NULL_MOVE.match(tok):
                    bad, why = ply_label(start_fen, len(moves), tok), "null_move"
                    break
                if not tok or _NOT_A_MOVE.match(tok):
                    continue
                # After the result a move means two games run together. Any other word there is a note, not a game.
                if ended:
                    if _MOVE_SHAPED.match(tok):
                        bad, why = ply_label(start_fen, len(moves), tok), "after_result"
                    continue
                mv = match_san(board, tok)
                if mv is None:
                    bad, why = ply_label(start_fen, len(moves), tok), "move"
                    break
                sans.append(board.san(mv))
                board.push(mv)
                moves.append(mv)
                clocks.append(None)
        if not why and depth > 0:
            why = "side_line"
        # Text with no headers and no first move is not a game at all, rather than a game that cannot be read.
        if why and not moves and not headers:
            continue
        if why:
            broken.append({"white": white, "black": black, "move": bad, "why": why})
            continue
        if not moves:
            continue
        out.append(
            ParsedGame(
                headers=headers,
                moves=moves,
                sans=sans,
                clocks=clocks,
                start_fen=start_fen,
                time_control=parse_time_control(headers.get("TimeControl")),
                pgn=chunk,
            )
        )
    return out, variants, broken


def broken_reason(b: dict) -> str:
    """Why a game was left out, in words (the same words in both twins)."""
    w = b.get("why") or "move"
    if w == "fen":
        return "its starting position (the FEN line) cannot be read"
    if w == "comment":
        return "a comment is opened with { and never closed"
    if w == "side_line":
        return "a side line is opened with ( and never closed"
    if w == "null_move":
        return f"{b['move']} stands for a move that was left out"
    if w == "after_result":
        return f"{b['move']} comes after the result, as if two games ran together"
    return f"{b['move']} cannot be played where it stands"


def read_games(text: str) -> list[ParsedGame]:
    return read_games_report(text)[0]


def hash_str(s: str) -> str:
    """The app's hash of a string (docs/app/core.js hashStr), bit for bit: a game without a link gets the
    same id in both places."""
    h1, h2 = 0x811C9DC5, 0x1B873593
    raw = s.encode("utf-16-le", "surrogatepass")
    for i in range(0, len(raw), 2):
        c = raw[i] | (raw[i + 1] << 8)
        h1 = ((h1 ^ c) * 16777619) & 0xFFFFFFFF
        h2 = ((((h2 + c) & 0xFFFFFFFF) * 0x85EBCA6B) & 0xFFFFFFFF) ^ (h2 >> 13)
    return (format(h1, "x") + format(h2, "x"))[:10]


def game_id(pg: ParsedGame) -> str:
    """Stable id: the site's own game number when present, else a hash of the moves."""
    link = pg.headers.get("Link") or pg.headers.get("Site") or ""
    m = re.search(r"chess\.com/game/(?:live|daily)/([0-9]+)", link)
    if m:
        return f"cc-{m.group(1)}"
    m = re.search(r"lichess\.org/(?:game/)?([A-Za-z0-9_]{8})", link)
    if m:
        return f"li-{m.group(1)}"
    return "g-" + hash_str(pg.start_fen + " ".join(mv.uci() for mv in pg.moves) + (pg.headers.get("Date") or "") + pg.white + pg.black)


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
