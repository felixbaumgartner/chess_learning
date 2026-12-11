"""The 6-month roadmap from ~1050 to 1500, as data (used by PLAN.md and the dashboard)."""

from __future__ import annotations

import datetime as dt

CHECKLIST = [
    ("Their move", "What did the opponent's last move change? What does it attack, and what did it stop defending?"),
    ("Forcing moves", "Look at every check, capture and threat you have, even the ones that look bad."),
    ("Pick a candidate", "Choose the move you want. If nothing is forcing, improve your worst piece."),
    ("Blunder check", "Picture the board after your move. What are their checks, captures and threats now? Only then move."),
]

WEEK = [
    ("Daily workout", "15 to 20 min", "The Today tab in the app: a one-minute board-vision warm-up, your own mistakes, safe-or-blunder, a tactics set on your focus theme, then the day's extra. Accuracy over speed: aim for 85%+, no guessing."),
    ("Rapid games", "3-5 per week", "15|10 or 10-minute games. No bullet. Stop for the day after two losses in a row."),
    ("Review every game", "15 min each", "First find your three worst moves on your own. Then add the game in the app (or share the PGN) for the engine review and compare."),
    ("Sparring with the safety net", "2-3 games per week", "A full game against the engine in the Play tab. It stops you when you blunder: work out why before you take the move back."),
    ("Endgames", "twice a week, in the workout", "One ending from the endgame gym in the Play tab. Play it out against the engine until you win it three times in a row without a stop or a hint."),
    ("Openings", "20 min, once a week", "Only fix what your reviews showed: the Opening leaks drill has the positions, up to move 12. No memorising beyond that."),
    ("Weekly check-in", "10 min, Sunday", "Read the Progress tab (or PROGRESS.md). If the top error type changed, change what you drill."),
]

PHASES = [
    {
        "key": "safety",
        "title": "Stop giving pieces away",
        "weeks": (1, 6),
        "rating": (1050, 1150),
        "why": "Below 1200 most games are decided by a piece left hanging or a one-move threat that went unnoticed. Fixing this alone is worth 100+ points.",
        "work": [
            "Use the four-step checklist on every move until it is automatic.",
            "Puzzles: hanging pieces, mate in 1, mate in 2. Slow and accurate.",
            "Opening principles only: centre pawn, knights and bishops out, castle by move 10, do not move a piece twice.",
            "Endgames: checkmate with king and queen, and with king and rook, without thinking.",
        ],
        "targets": {"blunders_per_game": 2.5, "note": "Hung-piece errors (the three 'safety' types) cut in half."},
    },
    {
        "key": "tactics",
        "title": "See the standard tactics",
        "weeks": (7, 12),
        "rating": (1150, 1250),
        "why": "Once you stop giving material away, games are won by spotting the opponent's loose pieces first.",
        "work": [
            "Themed puzzles: forks, pins, skewers, discovered attacks, removing the defender, back-rank mates.",
            "Before each move, count the opponent's undefended pieces. Two or more usually means a tactic exists.",
            "Pick one simple repertoire and stay with it: one first move as White, one reply to 1.e4, one reply to 1.d4.",
            "Endgames: king and pawn versus king (opposition, the square of the pawn).",
        ],
        "targets": {"blunders_per_game": 2.0, "note": "'Missed free material' and 'missed tactic' errors trending down."},
    },
    {
        "key": "calculation",
        "title": "Calculate and convert",
        "weeks": (13, 18),
        "rating": (1250, 1375),
        "why": "At 1300 opponents stop collapsing on their own. You need to calculate two or three moves reliably and win the won games.",
        "work": [
            "Calculation puzzles: write down the full line before touching a piece. Check all of it.",
            "When ahead: trade pieces, not pawns; shut down counterplay before attacking; keep the blunder check going.",
            "Time: use most of your clock. Slow down whenever there is contact between the armies.",
            "Endgames: basic rook endings (cut the king off, rook behind the passed pawn, the Lucena and Philidor ideas).",
        ],
        "targets": {"blunders_per_game": 1.5, "note": "Win at least 80% of the games where you reach a clearly winning position."},
    },
    {
        "key": "planning",
        "title": "Play with a plan",
        "weeks": (19, 26),
        "rating": (1375, 1500),
        "why": "With tactics under control, the remaining points come from better piece placement and from knowing your openings' typical middlegames.",
        "work": [
            "Quiet positions: improve the worst piece, put rooks on open files, create and attack a weakness.",
            "Study the pawn structures your own openings lead to, using your own games as the examples.",
            "Deepen the repertoire only where your results by opening are poor.",
            "Keep the daily tactics. They are never finished.",
        ],
        "targets": {"blunders_per_game": 1.2, "note": "Accuracy steady across all three phases of the game."},
    },
]


def current_phase(cfg: dict, today: dt.date | None = None) -> int:
    """Index of the phase the calendar says we are in."""
    today = today or dt.date.today()
    start = dt.date.fromisoformat(cfg["start_date"])
    week = max(1, (today - start).days // 7 + 1)
    for i, ph in enumerate(PHASES):
        if week <= ph["weeks"][1]:
            return i
    return len(PHASES) - 1


def plan_data(cfg: dict) -> dict:
    start = dt.date.fromisoformat(cfg["start_date"])
    phases = []
    for ph in PHASES:
        a = start + dt.timedelta(weeks=ph["weeks"][0] - 1)
        b = start + dt.timedelta(weeks=ph["weeks"][1]) - dt.timedelta(days=1)
        phases.append({**ph, "from": a.isoformat(), "to": b.isoformat()})
    return {
        "checklist": [{"step": s, "text": t} for s, t in CHECKLIST],
        "week": [{"what": w, "how_much": h, "how": d} for w, h, d in WEEK],
        "phases": phases,
        "current": current_phase(cfg),
    }


def render_markdown(cfg: dict) -> str:
    d = plan_data(cfg)
    out = [
        f"# Training plan: {cfg['start_rating']} to {cfg['target_rating']}",
        "",
        f"{cfg['start_date']} to {cfg['target_date']}. About 5 to 6 hours a week.",
        "",
        "Gaining 450 points in six months is ambitious but realistic from this starting level, provided the work is "
        "regular. At this level rating comes almost entirely from making fewer one-move errors, so the plan front-loads "
        "that. The blunder targets below are working targets measured by this tool, not published statistics.",
        "",
        "## The four-step move checklist",
        "",
    ]
    for i, c in enumerate(d["checklist"], 1):
        out.append(f"{i}. **{c['step']}.** {c['text']}")
    out += ["", "## A normal week", "", "| What | How much | How |", "|---|---|---|"]
    for w in d["week"]:
        out.append(f"| {w['what']} | {w['how_much']} | {w['how']} |")
    out += ["", "## Phases", ""]
    for i, ph in enumerate(d["phases"], 1):
        out.append(f"### Phase {i}: {ph['title']} (weeks {ph['weeks'][0]}-{ph['weeks'][1]}, {ph['from']} to {ph['to']})")
        out.append("")
        out.append(f"Rating goal: {ph['rating'][0]} to {ph['rating'][1]}. {ph['why']}")
        out.append("")
        for w in ph["work"]:
            out.append(f"- {w}")
        out.append("")
        out.append(f"Exit targets: under {ph['targets']['blunders_per_game']} blunders per game. {ph['targets']['note']}")
        out.append("")
    out += [
        "## How the plan adapts",
        "",
        "The phases are the default order. `PROGRESS.md` overrides it: whatever error type costs you the most in your "
        "recent games is what you drill that week, whichever phase the calendar says you are in.",
        "",
    ]
    return "\n".join(out)
