# Chess Coach

A personal chess training tool for getting from about 1100 to 1500. It works out which mistakes actually cost
you games, and then makes you practise exactly those, every day, in about twenty minutes.

- **Game review** that says **what kind** of mistake each error was (left a piece hanging, walked into a fork,
  missed a free piece, allowed mate, and so on), not just that the evaluation dropped.
- **A daily workout** (the Today tab) put together from your own weaknesses, with a streak, levels and a
  trainer rating so you can see it adding up.
- **Sparring with a safety net**: play the engine, and when you blunder the game stops before the reply. You
  play the punishing move for your opponent, see why, take it back and carry on.
- **Drills for the habit that decides games at this level**, the blunder check: "safe or blunder?", board
  vision, your own mistakes on a spaced-repetition schedule, the threats in your opponents' moves, and your
  opponents' mistakes to punish.
- **A built-in tactics pack** of engine-checked puzzles, picked to match the error types in your profile.
- **An endgame gym**, **won positions from your own games to convert**, and **opening leaks** (positions where
  you repeat the same slip).
- A running **weakness profile** and a **six-month plan** that the profile keeps adjusting.

## How to use it

### The app

Open the app. The **Today** tab has a workout ready even before you add a game; it runs on the built-in puzzles
until your own games are in.

To add games, press **+ Add game** and either choose the PGN file of a game you played, paste the text, or (on
the self-hosted version) type your chess.com or Lichess username and let the app fetch your latest games. The
first time, type your username under "Your details" so the app knows which side is you. If a game has no names,
it asks.

Games are analysed on your own device, a few seconds each. Everything else then builds on them:

| Tab | What it is for |
|---|---|
| **Today** | The day's workout, fifteen to twenty minutes: a one-minute board-vision warm-up, your own mistakes that are due, safe-or-blunder, a tactics set on the theme that costs you most, and one extra that changes with the weekday (sparring, an endgame, punishing your opponents' mistakes, converting a won game, or an opening leak). |
| **Train** | Every drill on its own, whenever you want more. |
| **Play** | Sparring against the engine at four levels, the endgame gym, and positions you were winning but did not win. All of them with the safety net: a blunder stops the game until you have understood it. |
| **Games** | Your reviews. Any position in a review can be played on against the engine. |
| **Progress** | Rating against pace, the error profile, what decided the games you did not win, whether you take what opponents give you, how you play right after a loss, and how the training is going. |
| **Plan** | The six-month plan and the weekly routine. |

How the drills fit together: at this level most games are lost to a move that could have been caught by looking
at the board for five more seconds. The warm-up trains seeing what is undefended, safe-or-blunder trains the
check itself, sparring makes you do it in a real game with something at stake, and the review shows whether it
is working.

The goal bar follows one time control (rapid unless you change it under "Your details"). It reads your rating
from rated games of that type; for unrated games, type your current rating in the same place.

- As a Claude artifact: the link is in `coach.json` (`dashboard_url`). Games are saved to that page in your
  Claude account, and the review page can ask Claude to write a coach review.
- Self-hosted: turn on GitHub Pages for the `/docs` folder of this repo (Settings > Pages > Deploy from a
  branch > `/docs`), or serve `docs/` with any web server (`python3 -m http.server --directory docs`). Games
  and training progress are then saved in that browser only. Import by username works here; inside Claude the
  page is not allowed to contact chess.com or Lichess, so there you upload or paste the PGN.

Either way every game is also kept in the browser (IndexedDB, so there is room for years of games). A game the
account has not confirmed stays on the device and is sent again at the next visit, and if the browser can keep
nothing at all (storage full or switched off) a warning across the page says so. Games of chess variants
(Chess960, King of the Hill and so on) and games with a move that cannot be read are left out, and the page
says which and why: a review of a game that did not happen that way would teach the wrong thing.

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
| `docs/` | The app: daily workout, drills, sparring, review board, progress, plan |
| `docs/data/pack.json` | The built-in tactics pack (made by `tools/mine_pack.py`) |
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

A sentence only says about material what you can count on the line printed next to it. A number of points is
given where the line reaches a quiet position. On a line that never calms down the review says "wins material"
and prints the line up to the last place where that count stands; where there is no such place it says only
which move was stronger. A fork, pin or skewer is named when the printed moves cash it in.

The review also notes what each of your opponent's moves threatened (the move the engine would play if they
could move again) and whether you dealt with it. Those become the "Spot the threat" drills.

The labels are heuristics. The engine lines and material counts are exact; when a label looks odd next to the
line, believe the line.

## Where the built-in puzzles come from

Nothing in the tactics pack is written by hand. `tools/mine_pack.py` works in two steps:

1. A weakened engine plays club-level games against itself. Each position is searched for a move a club player
   might choose that loses to exactly one clear reply. Everything found goes into a candidates file.
2. The miner chooses from the candidates and builds every chosen record again from nothing, at a higher depth
   and with a fresh engine. A record that does not come out the same way is left out.

The pack holds three kinds of record:

- **Puzzles**: a realistic mistake and the one move that punishes it (mate in one to three, a piece left
  hanging, a fork, a pin or skewer, a discovered attack, a combination).
- **Sound moves**: moves that look risky but cost nothing. "Safe or blunder?" mixes them in so that the answer
  is not always "blunder".
- **Bad captures**: captures that lose material once the exchange is over.

What an explanation says can be counted on the board. The line it prints is played move by move, each one the
engine's choice in the position it is played in, until the position is quiet. What is won is counted on exactly
that line and said in pieces ("wins a rook for a bishop"). A move is called a fork, pin or skewer only when the
line cashes it in that way, with a capture that wins something by itself (a skewer that only trades rooks is a
combination), and a mate is called a back-rank mate only when it is the textbook one. A piece that takes and is
then trapped is followed until it is lost. When the line ends with the winning piece where it looks as if it can
simply be taken back, the explanation adds the line that shows why that fails. Near duplicates (the same piece
to the same square from the same opening) are left out. `tests/test_mine_pack.py` holds known answers for these
rules, and `tests/js/test_gym.js` checks every record again without the miner's code.

"Safe or blunder?" should not be answerable by a rule of thumb, so the choice of records works against three
of them. Half the moves on each side are captures. Nearly every losing capture is a bigger piece taking a
smaller one, so the sound captures of that kind are chosen first: you have to count the defenders. And the
losing captures get the same share of take-backs by the side that is behind as the sound ones. A sound move
that is the only sensible move is left out, because it is no question.

Each record's id is derived from its position and answer, so a re-mined pack never hands an old puzzle's review
history to a different puzzle. When the pack is rebuilt, the records of the old pack are tried first: a puzzle
that still passes every check stays in with the same id, so what you solved stays solved. A puzzle that no
longer passes is gone, and so is its history.

```bash
.venv/bin/python tools/mine_pack.py --games 1600
```

```bash
.venv/bin/python tools/mine_pack.py --select-only
```

The first command does both steps (about two hours on four cores). The second redoes only step 2 from the
candidates file the first one left in `tools/.pack_candidates.json`.

## How a drill judges your move

- The stored answer is accepted at once.
- Any other move goes to the engine before it is called wrong. A move within a few points of the best one gets
  a second, deeper look that compares it directly with the stored answer. Only then does it count as "also
  strong". A move that is decent but clearly behind the answer is called reasonable, and you look again:
  nothing is filed as a miss.
- Where the lesson is a checkmate, only a mate at least as fast counts. A slower mate gets "there is a quicker
  one", and a move that merely wins does not pass.
- If the engine cannot check a move, the drill says so. It never shows "wrong" for a move it could not check.

The trainer rating is this app's own scale. It only decides how hard your next puzzles are, and is not a
prediction of your chess.com rating.

## Development

```bash
.venv/bin/python -m pytest -q
```

```bash
node tests/js/test_core.js
```

```bash
node tests/js/test_gym.js
```

```bash
node tests/js/e2e.js
```

```bash
node tests/js/e2e_play.js
```

```bash
node tests/js/e2e_store.js
```

```bash
node tests/js/e2e_drill.js
```

The analysis exists twice with the same rules: in Python (`chesscoach/`, used by the command line) and in
JavaScript (`docs/app/core.js`, used by the app). Both test suites contain small positions where the correct
diagnosis is known, and both read the same two fixtures: `tests/fixtures/pgn_cases.json` (odd PGN files and
the one answer both readers must give) and `tests/fixtures/describe_cases.json` (fixed engine answers and the
one sentence both must make of them; `tools/describe_fixture.py` records it again after a deliberate change). The training logic (drills, daily plan, sparring bot, safety net, endgames) is in
`docs/app/gym.js`, tested by `tests/js/test_gym.js`, which also counts every claim in the shipped pack on the
board and re-checks a sample against the engine. `tests/js/e2e.js` drives the whole app in headless Chromium (needs Playwright), and
`tests/js/e2e_play.js` does the same for the places where a wrong answer or a lost tick would hurt most: the
safety net, games that are given up or left, the workout's bookkeeping, and two devices on one account.
`tests/js/e2e_store.js` covers what must never be lost or misread: an account store that fails or never
answers, a full or damaged browser storage, two tabs, settings changed on two devices, an engine that dies in
the middle of a game, and PGNs that are not a game of chess. `tests/js/e2e_drill.js` covers the drill runner's
verdicts: a missed mate, a move that only looks as good as the answer, promotions on a phone, and two tabs on
one schedule. The code map is at the end of `CLAUDE.md`.

The engine in `docs/engine/` is Stockfish.js 17.1, distributed under the GPLv3 (see `docs/engine/README.md`).
chess.js in `docs/app/` is BSD-licensed.
