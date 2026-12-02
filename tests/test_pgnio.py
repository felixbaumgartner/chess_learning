import chess

from chesscoach.pgnio import (
    game_date,
    game_id,
    looks_like_fen,
    opening_family,
    opening_name,
    parse_clock,
    parse_time_control,
    read_games,
    resolve_side,
    termination,
)

CHESSCOM = """[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.11.30"]
[Round "-"]
[White "MyName"]
[Black "Opponent"]
[Result "0-1"]
[ECO "C50"]
[ECOUrl "https://www.chess.com/openings/Italian-Game-Giuoco-Pianissimo-Variation-4.d3-Nf6"]
[WhiteElo "1051"]
[BlackElo "1077"]
[TimeControl "600+5"]
[Termination "Opponent won by resignation"]
[Link "https://www.chess.com/game/live/123456789"]

1. e4 {[%clk 0:09:59.1]} 1... e5 {[%clk 0:09:58]} 2. Nf3 {[%clk 0:09:55.3]} 2... Nc6 {[%clk 0:09:51.9]} 0-1
"""


def test_reads_chesscom_export():
    (pg,) = read_games(CHESSCOM)
    assert pg.white == "MyName" and pg.black == "Opponent"
    assert len(pg.moves) == 4
    assert pg.clocks == [599.1, 598.0, 595.3, 591.9]
    assert pg.time_control.base == 600 and pg.time_control.increment == 5
    assert pg.time_control.category == "rapid"
    assert game_id(pg) == "cc-123456789"
    assert game_date(pg.headers) == "2026-11-30"
    assert termination(pg.headers) == "resignation"
    name = opening_name(pg.headers, ["e4", "e5", "Nf3", "Nc6"])
    assert name == "Italian Game Giuoco Pianissimo Variation"
    assert opening_family(name) == "Italian Game"


def test_multiple_games_and_bare_moves():
    games = read_games(CHESSCOM + "\n\n" + CHESSCOM.replace("123456789", "42"))
    assert [game_id(g) for g in games] == ["cc-123456789", "cc-42"]
    (bare,) = read_games("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#")
    assert len(bare.moves) == 7
    assert game_id(bare).startswith("g-")
    assert opening_name(bare.headers, ["e4", "e5", "Qh5", "Nc6"]) == "1.e4 e5 2.Qh5 Nc6"


def test_time_controls():
    assert parse_time_control("180").category == "blitz"
    assert parse_time_control("60").category == "bullet"
    assert parse_time_control("900+10").category == "rapid"
    assert parse_time_control("1/86400").daily
    assert parse_time_control(None).category == "unknown"
    assert parse_clock("[%clk 1:02:03.5]") == 3723.5
    assert parse_clock("no clock") is None


def test_resolve_side():
    (pg,) = read_games(CHESSCOM)
    assert resolve_side(pg, ["myname"]) == chess.WHITE
    assert resolve_side(pg, ["OPPONENT"]) == chess.BLACK
    assert resolve_side(pg, []) is None
    assert resolve_side(pg, [], "black") == chess.BLACK
    assert resolve_side(pg, ["MyName", "Opponent"]) is None


def test_fen_detection():
    assert looks_like_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")
    assert not looks_like_fen("1. e4 e5")
    assert not looks_like_fen(CHESSCOM)


LICHESS_ANON = """[Event "casual blitz game"]
[Site "https://lichess.org/game/8M6DZy9G"]
[Date "2026.12.02"]
[White "Anonymous"]
[Black "Anonymous"]
[Result "0-1"]
[WhiteElo "?"]
[BlackElo "?"]
[TimeControl "300+0"]
[Opening "Indian Defense: Accelerated London System"]
[Termination "Normal"]

1. d4 { [%clk 0:05:00] } 1... Nf6 { [%clk 0:05:00] } 2. Bf4 { [%clk 0:04:59] } { A45 Indian Defense } 2... d6 { [%clk 0:04:59] } 0-1
"""


def test_lichess_anonymous_export():
    (pg,) = read_games(LICHESS_ANON)
    assert game_id(pg) == "li-8M6DZy9G"
    assert pg.clocks == [300.0, 300.0, 299.0, 299.0]
    assert pg.time_control.category == "blitz"
    assert opening_name(pg.headers, []) == "Indian Defense: Accelerated London System"
    assert opening_family(opening_name(pg.headers, [])) == "Indian Defense"
    # "Normal" on a decisive game that is not mate means someone resigned.
    assert termination(pg.headers, pg.game.end().board()) == "resignation"
    # Two players with the same placeholder name can never be told apart by name.
    assert resolve_side(pg, ["Anonymous"]) is None
    assert resolve_side(pg, [], "black") == chess.BLACK
