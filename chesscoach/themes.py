"""The mistake taxonomy: what each error theme means and how to train it.

Themes are the unit the whole tool aggregates on. Each one maps to a concrete
habit or drill, because "you blundered" is not actionable but "you keep leaving
attacked pieces where they are" is.
"""

from __future__ import annotations

LICHESS = "https://lichess.org/training/"

THEMES: dict[str, dict] = {
    "hung_piece_moved": {
        "label": "Moved a piece onto an attacked square",
        "short": "Moved into capture",
        "group": "safety",
        "habit": "Before you let go of a piece, look at the square it lands on: "
        "count attackers and defenders of that square.",
        "drill": "Blunder-check drill: before every move in your next 5 games, say "
        "(in your head) what your opponent captures next.",
        "puzzles": [LICHESS + "hangingPiece", LICHESS + "defensiveMove"],
    },
    "hung_piece_ignored": {
        "label": "Left an attacked piece hanging",
        "short": "Ignored a threat",
        "group": "safety",
        "habit": "After every opponent move ask: what does that move attack now? "
        "Check every piece of yours it touches.",
        "drill": "For each opponent move, name its threat before you look at your own ideas.",
        "puzzles": [LICHESS + "hangingPiece", LICHESS + "defensiveMove"],
    },
    "hung_piece_unguarded": {
        "label": "Moved a defender away / unguarded a piece",
        "short": "Removed a defender",
        "group": "safety",
        "habit": "Before moving a piece ask: what was this piece doing? If it was "
        "guarding something, that thing needs a new guard first.",
        "drill": "Loose-pieces scan: each move, count your undefended pieces. Two or more is a warning.",
        "puzzles": [LICHESS + "hangingPiece", LICHESS + "capturingDefender"],
    },
    "bad_capture": {
        "label": "Miscounted an exchange",
        "short": "Bad capture",
        "group": "calculation",
        "habit": "Before a capture, count: attackers vs defenders on that square, and "
        "trade the cheapest piece first.",
        "drill": "Exchange counting: 10 puzzles a day where you only write down who wins "
        "the capture sequence before moving.",
        "puzzles": [LICHESS + "advantage", LICHESS + "short"],
    },
    "allowed_tactic": {
        "label": "Walked into a tactic",
        "short": "Allowed a tactic",
        "group": "safety",
        "habit": "Blunder check: after choosing a move, look for the opponent's checks, "
        "captures and threats in the new position before you play it.",
        "drill": "Solve puzzles from the losing side's view: after each solution, say what "
        "the previous move should have been.",
        "puzzles": [LICHESS + "fork", LICHESS + "pin", LICHESS + "discoveredAttack"],
    },
    "allowed_mate": {
        "label": "Allowed a forced checkmate",
        "short": "Allowed mate",
        "group": "safety",
        "habit": "Every move, check your king: which enemy pieces point at it, and does it "
        "have an escape square (luft)?",
        "drill": "Mate patterns: back-rank, smothered, queen+bishop battery on h7/h2, ladder mate.",
        "puzzles": [LICHESS + "mateIn1", LICHESS + "mateIn2", LICHESS + "backRankMate"],
    },
    "missed_mate": {
        "label": "Missed a forced checkmate",
        "short": "Missed mate",
        "group": "vision",
        "habit": "When your pieces are near the enemy king, look at every check first, "
        "even the ones that look silly.",
        "drill": "20 mate-in-1 and mate-in-2 puzzles daily until they feel automatic.",
        "puzzles": [LICHESS + "mateIn1", LICHESS + "mateIn2", LICHESS + "mateIn3"],
    },
    "missed_free_piece": {
        "label": "Did not take free material",
        "short": "Missed free material",
        "group": "vision",
        "habit": "After every opponent move ask: did that move leave something undefended? "
        "Scan all captures, every move.",
        "drill": "Hanging-piece puzzles at speed; aim for 90%+ accuracy.",
        "puzzles": [LICHESS + "hangingPiece"],
    },
    "missed_tactic": {
        "label": "Missed a winning tactic",
        "short": "Missed tactic",
        "group": "vision",
        "habit": "Checks, captures, threats: list the forcing moves before considering quiet ones.",
        "drill": "30 minutes of themed tactics a day (forks, pins, skewers, discovered attacks).",
        "puzzles": [LICHESS + "fork", LICHESS + "pin", LICHESS + "skewer", LICHESS + "discoveredAttack"],
    },
    "missed_opportunity": {
        "label": "Did not punish an opponent error",
        "short": "Missed chance",
        "group": "vision",
        "habit": "When the opponent plays something odd, pause: odd moves are often mistakes.",
        "drill": "Review opponent blunders in your own games and find the punishment.",
        "puzzles": [LICHESS + "advantage"],
    },
    "positional": {
        "label": "Positional or strategic slip",
        "short": "Positional slip",
        "group": "strategy",
        "habit": "With no tactic available: improve your worst-placed piece, or contest an open file.",
        "drill": "Low priority below 1500. Fix the tactical themes first.",
        "puzzles": [],
    },
}

GROUPS = {
    "safety": "Safety (giving material or mate away)",
    "vision": "Vision (missing what was there to win)",
    "calculation": "Calculation (miscounting a sequence)",
    "strategy": "Strategy (no immediate tactic)",
}

FLAGS = {
    "missed_threat": "the threat was already on the board before your move",
    "too_fast": "played almost instantly",
    "time_trouble": "played in time trouble",
    "long_think": "played after a long think",
    "while_winning": "you were clearly winning",
    "while_losing": "you were already clearly worse",
    "opp_just_blundered": "the opponent had just made a mistake",
    "missed_mate": "a forced mate was available",
    "missed_win": "a winning move was available instead",
}

CLASS_SYMBOL = {"blunder": "??", "mistake": "?", "inaccuracy": "?!"}


def theme_label(theme: str) -> str:
    return THEMES.get(theme, {}).get("label", theme)


def theme_short(theme: str) -> str:
    return THEMES.get(theme, {}).get("short", theme)
