# Chess coach: how to work in this repo

This repo is a chess improvement tool for one player. Starting point: about 1050 on chess.com (early December
2026; about 1100 a week later). Goal: 1500 by 2 June 2027. The player shares a game after playing it; you review it with the tool and coach them.

The tool does the chess. Stockfish finds the errors and `chesscoach` turns them into verified facts (what was hung,
what line punishes it, how much it cost). Your job is to turn those facts into a short, useful coaching message.

## Setup

`./coach` sets itself up on first use (installs Stockfish with apt or brew, creates `.venv`). If that fails, run
`./setup.sh` and read the error.

## When the player shares a game

Most of the time they upload games in the app themselves (see "The app"). When they instead paste or attach a
PGN in chat (chess.com: Share > PGN), sometimes several, sometimes only a FEN:

1. Save the pasted text to a file, for example `games/inbox.pgn`, exactly as given.
2. Run `./coach analyze games/inbox.pgn`.
   - First game ever: the tool cannot know which side is theirs. Ask for their chess.com username if they have not
     said it, then run with `--me <username>`. It is remembered in `coach.json` afterwards.
   - A game without usable names (Lichess "Anonymous"): ask which colour they played, then use `--as white` or
     `--as black`. Do not guess.
3. Read `reports/<id>.md` (the id is printed). For detail, `data/games/<id>.json` has every ply and every error.
4. Read `PROGRESS.md` so the review connects to their long-running patterns.
5. Write the review in chat (format below), then save it: `./coach note <id> --file <file-with-your-review>`.
6. Delete `games/inbox.pgn` (the tool keeps its own copy in `games/`), commit everything and push.
7. Republish the app so the game shows there too (see "The app" below).

A bare FEN is one position, not a game: run `./coach fen "<fen>"`, explain the position, and ask for the PGN if
they want a full review.

## Writing the review

Their level is about 1050. Games at this level are decided by one-move errors, so:

- Lead with the result of the analysis in one or two sentences: what decided the game.
- Then at most three lessons, most costly first. For each: the move, what it allowed or missed, the better move,
  and the habit that would have caught it. Use the tool's theme for the error; do not invent a new diagnosis.
- Name one thing they did well, if the data shows one (a punished blunder, a clean opening, good conversion).
- Tie it to the trend: "this is the third game in a row where the costly error was an attacked piece left
  hanging" is worth more than any single-game remark. `PROGRESS.md` has the counts.
- End with one drill for this week, taken from the "Current focus" section of `PROGRESS.md`.
- Skip inaccuracies and positional subtleties unless there were no real errors. Do not list every mistake.
- Plain language. Give squares and moves, not engine numbers; say "wins a knight", not "-3.2".

Accuracy rules, because a wrong chess explanation is worse than none:

- Every move, line and evaluation you state must come from the report, the JSON, or a fresh `./coach fen` run.
  Never work out variations in your head from a FEN.
- To check an idea ("could they have played Nd5 instead?"), run `./coach fen` on the position after that move.
  The FEN before each error is in the report.
- The `explanation` strings are generated from board facts and are safe to quote. The theme labels are heuristic:
  if a label reads oddly against the engine line, trust the line and say less.

## Other things they may ask

- "How am I doing?": `./coach profile`, then summarise `PROGRESS.md`: rating against pace, blunders per game
  recent versus earlier, the top error type, and what to drill.
- "Quiz me": use `data/puzzles.json` (their own mistakes). Show the FEN and side to move, ask for the move,
  check against `solutions`, then explain with `explanation` and `line_san`. Entries with `handled: true` are
  threats they dealt with in the game: leave those out unless they ask for threat practice.
- "What should I play here?" with a FEN: `./coach fen "<fen>"`.
- Many games at once (a chess.com archive download): `./coach analyze file.pgn` handles multi-game files.
- Changing the goal or dates: `./coach config --target-rating ... --target-date ...`.

## Commands

| Command | What it does |
|---|---|
| `./coach analyze <pgn>...` | Review games; writes `data/games/`, `reports/`, updates everything below |
| `./coach fen "<fen>"` | Best moves, the opponent's threat, loose pieces for one position |
| `./coach profile` | Rebuild and print `PROGRESS.md` |
| `./coach note <id> --file f` | Attach your written review to a game |
| `./coach list` / `./coach show <id>` | List games / print one review |
| `./coach site [--artifact]` | Rebuild `docs/index.html` (and the artifact variant) |
| `./coach config` | Show or change usernames, goal, engine depth |

Derived files (`PROGRESS.md`, `data/puzzles.json`, `docs/index.html`, `training/PLAN.md`) are regenerated by the
tool. Do not edit them by hand; change the code or the data instead.

## The app

`docs/` is a web app the player uses on their own: they upload or paste a PGN (or import by username when
self-hosted), the game is analysed on their device by a WebAssembly build of Stockfish, and the page shows a
daily workout, drills, sparring against the engine, the review, their progress, and the plan. It is published as a Claude artifact (link in `coach.json` under `dashboard_url`)
and also works from GitHub Pages or any static host serving `/docs`. It needs a web server: opened straight from
disk the engine cannot start.

- `docs/index.html` is built by `./coach site` from `chesscoach/site_template.html`. It carries the static
  tables (themes, plan) and any games analysed in this repo.
- `docs/app/core.js` is the browser twin of the Python analysis: same rules, same output shape. **A change to
  the classifier goes into both `chesscoach/` and `docs/app/core.js`**, with a known-answer test in both suites.
  Fed the same engine answers, the twins give the same record value for value (ids, rounding, FENs, the order
  of ties, every sentence): keep it that way.
- Each analysed game carries `v` (`ANALYSIS_VERSION`, defined in both `docs/app/core.js` and
  `chesscoach/analyze.py`). Bump both when the stored output changes: the app then re-analyses the player's
  older games on its own the next time it is opened, keeping their coach notes.
- What a review sentence says about material has to be countable on the line printed next to it. A number of
  points is given only where the line reaches a quiet position (`settle`, which follows a check that comes
  next). On a line that never calms down the sentence says "wins material" and the print is cut at the last
  place where the count stands and nothing is about to be taken (`closed_counts` and `countable_prefix` in
  `chessutil.py`, `closedCounts` and `countablePrefix` in `core.js`); where there is no such place it makes
  no claim about material ("which is the problem", "was stronger"). A fork, pin, skewer or discovery is named
  only when the printed moves cash it in (`motif_pays`, `motifPays`). The first capture is named while it is
  more than half of what the line loses, and a hung piece is told by the line where the line keeps less than
  the exchange on its square. A piece the engine's line only takes some moves later (`piece_left_to_take`,
  `pieceLeftToTake`) is told with that line and its count, never as if it went at once.
- `tests/fixtures/describe_cases.json` holds fixed engine answers and the one sentence both twins must make
  of them (an engine prints a different line from one run to the next, so wording is not tested on live
  lines); `tools/describe_fixture.py` records it again from the Python twin after a deliberate change.
- The trainer has two kinds of drill built from the player's own games: `move` (find the better move at
  one of their errors, continuing for up to three moves while one move is clearly best: `follow` on the error)
  and `threat` (spot what the opponent's last move threatens: `threats` on the game). "Your mistakes" holds the
  errors and the threats that were missed; a threat the player dealt with in the game (`handled`) is practice,
  not a mistake, and goes to the "Spot the threat" drill instead.
- A threat is the engine's one free move: what the opponent would play if it were their turn again. That move
  is the drill's only answer (`accept`), and its sentence says what the engine's line bears out (`say`):
  "wins" when the line keeps what the exchange on that square promises, "takes" when it shows less, "comes
  out N ahead" when it settles on less than the piece. `outcome` is how the game went: `dealt`,
  `dealt_but_error`, `allowed_ok` (still on the board, the move was fine), `allowed_slip` (still on the
  board, the move was an inaccuracy) or `missed`. Only `missed` is not `handled`.
- `docs/app/gym.js` (`window.CoachGym`) is everything about training that is not game analysis: the daily
  workout (`dailyPlan`), XP, streak and trainer rating, the other drills (`safe`: safe or blunder, `vision`:
  board vision, "punish it", opening leaks, the tactics pack), the sparring bot (`LEVELS`, `botMove`), the
  safety net (`judge`, `explain`) and the endgame gym (`ENDGAMES`). It only reads analysed games; it never
  changes them, so it has no Python twin and does not touch `ANALYSIS_VERSION`.
- The workout picks its tactics theme by how many puzzles of it are still unseen. A day's counters are kept
  by where they came from (its parts in `state/gym`) and merged part by part, so a block done on the phone and
  one done on the laptop both count and nothing counts twice. `shown` remembers when a "safe or blunder?"
  move was last put in front of the player, so a round does not serve the same few moves day after day.
- A "what can be taken?" board is only shown after the engine agrees with the count on the squares
  (`visionCaptures` asks, `visionHolds` reads the answer): every capture is searched and so is the best move
  that takes nothing. Whatever it cannot tell is a no. A round has at most one board where nothing can be
  taken, and the spare boards of the "hanging" task all have an answer.
- A ticked tactics block remembers the theme that was done (`completeBlock` stores it in `blocks.pack`;
  "mixed" for a mixed set), so the workout does not change its theme after the fact on another device.
- In the endgames where the player has to hold a draw the engine does not play its first line (every move scores
  the same there, so it would shuffle or give its pawn away): `pressTries` and `pressMove` make it push the pawn
  with the king beside it and never leave anything to be taken, while still playing its best move as soon as it
  sees a real advantage.
- The tabs are Today (the workout), Train (drills), Play (sparring, endgames, won positions), Games, Progress,
  Plan and Add game.
- `docs/data/pack.json` is the built-in tactics pack, mined from engine self-play by `tools/mine_pack.py`.
  One JSON record per line, three kinds: puzzles (`t` is the theme), sound-but-risky-looking moves
  (`k: "s"`) and captures that lose material (`k: "b"`). Do not edit it by hand; re-run the miner. It works
  in two steps: the games are played and everything found is kept in a candidates file
  (`tools/.pack_candidates.json`, not in git), then the chosen records are each built again from nothing at
  depth 20 with a fresh engine (`--select-only` redoes that step alone). A record's id is a hash of its
  position and answer (`record_id`), because the trainer's review history is keyed by it: keep that when
  changing the miner (`--reid` rewrites the ids of an existing file without re-mining). A rebuild tries the
  records of the pack it replaces first (`--keep`), so a puzzle that still holds up keeps its id and the
  player's history; `COACH_PACK=<file> node tests/js/test_gym.js` checks a pack before it is copied in.
- What a pack explanation says must be countable on the board: the printed line is played out move by move
  until the position is quiet (`play_out`), what is won is counted on exactly that line and said in pieces
  (`haul`, `in_words`), a fork, pin or skewer is only named when the line cashes it in (`motif_pays`), and
  "back-rank mate" only for the textbook one. The capture that cashes a motif in has to win by itself: the
  man taken is worth more than the piece taking it, or it is not taken back (a skewer that only trades rooks
  is a combination). A line is not quiet while the piece that made the last capture is taken a few moves
  later without having moved (`trapped`: the knight in the corner). Where the printed line ends with that
  piece standing where taking it back would seem to undo the gain, the text adds why it fails ("Taking back
  does not help: ... wins ... in all", `refuted_take`). Lookalikes are the same piece to the same square in a
  position that differs on at most 12 squares (`idea`, `without_lookalikes`). `tests/test_mine_pack.py` holds
  known answers for these rules; `tests/js/test_gym.js` counts every record again with its own code and
  re-checks a sample against the engine: a miner change that breaks a claim fails there.
- Pins and skewers are mined as two themes and trained as one set (`PACK_JOIN` in `gym.js`): self-play turns
  up too few of either for a set of its own (`MIN_THEME`).
- The safety net must never give a wrong explanation: a stop is only shown after a second, deeper search agrees,
  and its wording comes from `Gym.explain` (the same board facts as the review) or from plain engine facts.
  A stop does not wait for lost winning chances alone (`judge`): a move that plainly gives a piece away or
  walks into a short mate is stopped too (`gave`, `mated`), with the drop in the score that is asked for
  sliding with how lopsided the position already was; a sound move that leaves a piece where it can be taken
  gets the deeper look anyway (`look`), and only that reading decides. What a move gives away is counted on
  the engine's line after it; when the reply takes the piece that just moved or one left hanging, that
  capture decides, and a long line that never calms down is read at its last closed count within eight
  plies, not at its far end.
  The same goes for every drill: a move that differs from the stored answer is checked by the engine before it
  is called wrong, "could not check" is never shown as "wrong", and a strong move is described by what it does
  on the board (`strongFacts`: mate, the piece it takes, the motif), never by a guess at what it wins.
- How the drill runner judges a move that is not the stored answer (`verifyMove` in the page): where the
  lesson is a mate (a missed mate, a pack mate, or a forced mate in three or fewer), only a mate at least as
  fast passes; a slower mate is told there is a quicker one. Otherwise a move within 4 points of the best is
  searched again, four plies deeper, against the stored answer alone (`searchmoves`, the `moves` argument of
  `engine.analyse`), and is "also strong" only if it holds up there. A move that falls short by less than 10
  points is "reasonable, look again": not accepted, and not filed as a miss. A threat drill is only stored
  when the engine's own free move is a threat `findThreats` can name (both twins).
- Training state is merged, never overwritten: `Gym.merge` joins two copies of `state/gym` day by day (another
  tab, another device, a stale page), and the page reads the stored copy again before each save.
- Import by username (chess.com and Lichess public APIs) works only outside Claude: the artifact page may not
  contact other hosts, so the Add view explains that instead.
- The goal is tracked for one time control (`goal_category`, default rapid). Ratings come from rated games of
  that type plus ones the player types in (`ratings` in the settings).
- `docs/app/engine.js` runs the engine in a worker. `docs/engine/` holds the Stockfish.js builds (GPLv3). A
  worker that crashes or stops answering ends its search with an error (`dead()`); the page starts a new
  engine and takes the game or the check again, once.
- Games uploaded in the app are stored in the artifact's database (collection `games`, one document per game,
  same shape as `data/games/*.json`; settings in `state/settings`, trainer progress in `state/srs`, workout
  progress, XP, trainer rating and endgame results in `state/gym`) and in the browser: games in IndexedDB
  (database `chess-coach`, store `games`; localStorage only where IndexedDB is missing), settings and
  training state in localStorage. Outside the artifact only the browser's copy exists.
- Nothing is dropped on one side because the other side does not have it. `chess-coach-sync-v1` records what
  the account has confirmed (`sent`), deletions it has not been told of (`gone`), unsent settings (`cfg`) and
  the settings both sides last agreed on (`base`): only a game the account once held and no longer holds
  counts as deleted on another device, and a change to the settings made offline is merged against `base`.
  The record is read again before each change, so a second tab does not undo a deletion. Requests to the
  account go out one at a time with a 20-second limit, and what failed is sent again when the tab is next
  looked at. Settings are merged three ways (`Gym.mergeSettings`: the copy this tab started from, this tab,
  the stored copy). A coach review is never replaced by nothing, on either side. When neither the browser
  nor the account kept something, `#store-banner` says so on every tab, and a game the browser could not
  keep is sent again until the account has it; "saved" is only said when it is true. Settings, trainer
  progress and workout state that neither side kept are retried every 15 seconds (`stateLoose`) and named in
  the banner. A settings write that reaches the account after it was given up on (`tok.lost`) is set right
  by sending the newer settings again. A game is only taken as deleted elsewhere when this browser holds it
  (`heldIds`) and never sent it, and a deletion is forgotten only once both the account and this browser
  have dropped the game.
- On a phone the page scrolls just far enough to show what needs an answer (`headIntoView` when a run or a
  game starts, `revealRange` for a verdict, a stop or the end of a game), never past the view's heading; the
  board's size is bounded by the screen's height as well as its width.
- Stored state is read defensively: `Core.usableGame`, `Gym.normalise` and `Gym.cleanSettings` keep what is
  readable. A game record that is cut off is analysed again from its PGN.
- A PGN is read by `readGamesReport` (`read_games_report` in `chesscoach/pgnio.py`, same rules): variant
  games and games with a move that cannot be played where it stands are left out whole and reported, never
  cut short and reviewed, and the message says which game and why. Change both readers together:
  `tests/fixtures/pgn_cases.json` holds the odd inputs with the one answer both must give, and both suites
  read it. A stored game the reader now refuses is removed with a notice. The id of a game without a link is
  the same hash in both, so a game reviewed here and uploaded in the app is one record.
- The drills made from a stored game (`buildPuzzles`, `Gym.punishPuzzles`) are worked out once per game
  record and kept in IndexedDB (store `drills`) under a stamp of the build (`build` in the page data: a hash
  of `core.js`, `gym.js`, `chess.js` and the static tables), the game's `analysed_at` and its `v`. A rebuild
  after every save must stay cheap: do not add per-game board work to `buildView` outside that cache.

To publish after changing the app: `./coach site --artifact`, then publish `docs/dashboard.artifact.html` to the
`dashboard_url` with the Artifact tool, passing any changed files in `files` (`app/chess.js`, `app/core.js`,
`app/engine.js`, `app/gym.js`, `data/pack.json`, `engine/stockfish-lite.js`, `engine/stockfish-lite.wasm` with
content type `application/wasm`, `engine/stockfish-asm.js`). Files you leave out are kept, and the declared capabilities (`db`, `user`, `sample`)
carry forward when you omit them.

### Coaching from the app's data

The player's uploaded games are readable with the ArtifactData tool: `list` the `games` collection of the
`dashboard_url` with an `out_dir`, then read the JSON files. Use them exactly like `data/games/*.json`. To put a
written review into the app, `update` the game's document with a `coach_notes` string (pin `if_version`); it
shows under "Coach review" on that game. The app can also ask Claude for a review itself (the `sample`
capability), using the facts from `coachBrief` in `core.js`.

## Code map

- `chesscoach/analyze.py`: per-move evals, error classification, `_describe` assigns the error theme.
- `chesscoach/chessutil.py`: static exchange evaluation, material after a line, tactical motif detection.
- `chesscoach/themes.py`: the error taxonomy and the habit and drill attached to each theme.
- `chesscoach/profile.py`: cross-game aggregation, focus selection, puzzle deck, `PROGRESS.md`.
- `chesscoach/plan.py`: the six-month plan as data.
- `chesscoach/site.py` and `site_template.html`: the app's page (UI, storage, upload flow).
- `docs/app/core.js`, `docs/app/engine.js`: the in-browser analysis and engine wrapper.
- `docs/app/gym.js`: training logic (workout, drills, sparring bot, safety net, endgames, import parsing).
- `tools/mine_pack.py`: builds `docs/data/pack.json` from engine self-play (slow: about two hours for the
  default 1600 games on four cores, then up to an hour for the final check).
- `tools/describe_fixture.py`: records `tests/fixtures/describe_cases.json` again from the Python twin.
- `chesscoach/pgnio.py`: the PGN reader (twin of `readGamesReport` in `core.js`).
- Tests: `.venv/bin/python -m pytest -q` (Python), `node tests/js/test_core.js` and `node tests/js/test_gym.js`
  (browser core and training logic, under Node with the native engine), `node tests/js/e2e.js` (the whole
  app in headless Chromium; needs Playwright), `node tests/js/e2e_play.js` (the safety net, abandoned
  games, workout bookkeeping and two devices on one account), `node tests/js/e2e_store.js` (storage:
  a failing or silent account store, full or damaged browser storage, two tabs, settings on two devices,
  a dying engine, variant games and unreadable PGNs) and `node tests/js/e2e_drill.js` (the drill runner's
  verdicts, promotions on a phone, two tabs on one schedule), also in Chromium.
  `tests/test_analyze.py` and `tests/js/test_core.js` hold positions with known diagnoses; add one to both
  whenever a real game shows a misclassified error.
