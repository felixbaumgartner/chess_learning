# Chess Coach

A personal chess improvement tool. You play a game, share the PGN, and get:

- an engine review that says **what kind** of mistake each error was (left a piece hanging, walked into a fork,
  missed a free piece, allowed mate, and so on), not just that the evaluation dropped;
- a running **weakness profile** across all your games, with the two or three things most worth training now;
- a **trainer** built from your own games, on a spaced-repetition schedule: positions where you went wrong
  (find the better move, sometimes two or three moves deep) and positions where your opponent made a threat
  (spot it);
- a **six-month plan** from 1050 to 1500 that the profile keeps adjusting.

## How to use it

### The app

Open the app, press **+ Add game**, and choose the PGN file of a game you played (or paste the text). The first
time, type your chess.com or Lichess username under "Your details" so the app knows which side is you. If a game
has no names, it asks.

The game is analysed on your own device in a few seconds. You land on the review, and the Progress, Trainer and
Plan tabs update.

The goal bar follows one time control (rapid unless you change it under "Your details"). It reads your rating
from rated games of that type; for unrated games, type your current rating in the same place.

- As a Claude artifact: the link is in `coach.json` (`dashboard_url`). Games are saved to that page in your
  Claude account, and the review page can ask Claude to write a coach review.
- Self-hosted: turn on GitHub Pages for the `/docs` folder of this repo, or serve `docs/` with any web server
  (`python3 -m http.server --directory docs`). Games are then saved in that browser only.

Getting the PGN: on chess.com open the finished game, press Share, choose the PGN tab, and download it.

### With Claude in chat

You can also paste or attach a PGN in a Claude Code session on this repo. Claude runs the same analysis with the
command-line tool, writes you a short review with at most three lessons, and commits the result. `CLAUDE.md`
holds the instructions Claude follows. Useful things to say:

- "Here is my game: (paste PGN)"
- "How am I doing against my goal?"
- "Quiz me on my mistakes"
- "What should I play here? (paste FEN)"

### Command line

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
| `docs/` | The app: upload, review board, progress, trainer, plan |
| `training/PLAN.md` | The six-month plan and the weekly routine |
| `data/games/*.json` | Full analysis data per game |
| `data/puzzles.json` | Your personal drill positions |
| `games/*.pgn` | The games you shared |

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

```bash
node tests/js/test_core.js
```

The analysis exists twice with the same rules: in Python (`chesscoach/`, used by the command line) and in
JavaScript (`docs/app/core.js`, used by the app). Both test suites contain small positions where the correct
diagnosis is known. The code map is at the end of `CLAUDE.md`.

The engine in `docs/engine/` is Stockfish.js 17.1, distributed under the GPLv3 (see `docs/engine/README.md`).
chess.js in `docs/app/` is BSD-licensed.
