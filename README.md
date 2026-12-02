# Chess Coach

A personal chess improvement tool. You play a game, share the PGN, and get:

- an engine review that says **what kind** of mistake each error was (left a piece hanging, walked into a fork,
  missed a free piece, allowed mate, and so on), not just that the evaluation dropped;
- a running **weakness profile** across all your games, with the two or three things most worth training now;
- a **trainer** that puts you back in the positions where you went wrong and asks for the better move, on a
  spaced-repetition schedule;
- a **six-month plan** from 1050 to 1500 that the profile keeps adjusting.

## How to use it

### With Claude (the intended way)

Open this repo in Claude Code and paste the PGN of the game you just played. On chess.com: open the game, then
Share, then PGN, and copy the text. The first time, also tell Claude your chess.com username.

Claude runs the analysis, writes you a short review with at most three lessons, updates your progress, and
commits the result. `CLAUDE.md` holds the instructions Claude follows.

Useful things to say:

- "Here is my game: (paste PGN)"
- "How am I doing against my goal?"
- "Quiz me on my mistakes"
- "What should I play here? (paste FEN)"

### On your own machine

```bash
./setup.sh
```

```bash
./coach analyze my_game.pgn --me your_username
```

Requires Python 3.10+ and Stockfish (the setup script installs it with apt or Homebrew).

| Command | What it does |
|---|---|
| `./coach analyze <pgn>...` | Review one or more games (multi-game PGN files work) |
| `./coach fen "<fen>"` | Analyse a single position: best moves, threats, loose pieces |
| `./coach profile` | Print your progress and current focus |
| `./coach list`, `./coach show <id>` | List games, print one review |
| `./coach site` | Rebuild the dashboard page |
| `./coach config` | Usernames, goal rating and date, engine depth |

Try it on the bundled example: `./coach analyze examples/sample_game.pgn --as black` (run it with
`COACH_HOME=/tmp/coach-demo` in front if you do not want the example in your own history).

## What you get

| File | Contents |
|---|---|
| `reports/<game>.md` | The review of one game: scorecard, key moments, opening and time checks |
| `PROGRESS.md` | Your numbers, error profile, current focus and game log |
| `docs/index.html` | Dashboard, move-by-move review board and the trainer, in one page |
| `training/PLAN.md` | The six-month plan and the weekly routine |
| `data/games/*.json` | Full analysis data per game |
| `data/puzzles.json` | Your personal drill positions |
| `games/*.pgn` | The games you shared |

To view the dashboard, open `docs/index.html` in a browser, or turn on GitHub Pages for the `/docs` folder.

## How the review works

Stockfish evaluates every position. Each move is graded by how much winning chance it gave away (20% or more is
a blunder, 10% a mistake, 5% an inaccuracy). For each of your errors the tool then checks facts on the board:

- Does the opponent's best reply capture something, and does that capture win material once all the recaptures
  are counted? Was that piece already attacked before you moved (you ignored a threat), did you move it there
  (moved into capture), or did you move its defender away?
- Did the best move win material or mate that your move did not?
- Is the winning idea a fork, pin, skewer, discovered attack or back-rank mate?
- How long did you think, and how much time was left?

Those facts become the error types in the profile. Each type has one habit and one drill attached, so the
profile always ends in something to do.

The labels are heuristics. The engine lines and material counts are exact; when a label looks odd next to the
line, believe the line.

## Development

```bash
.venv/bin/python -m pytest -q
```

`tests/test_analyze.py` contains small positions where the correct diagnosis is known. The code map is at the
end of `CLAUDE.md`.
