// Known-answer tests for the browser analysis core, run under Node with a native Stockfish.
// Usage: node tests/js/test_core.js
const path = require("path");
const fs = require("fs");
const assert = require("assert");
const { Chess } = require(path.join(__dirname, "../../docs/app/chess.js"));
const Core = require(path.join(__dirname, "../../docs/app/core.js"));
const { createEngine, findEngine } = require("./uci.js");
Core.init(Chess);

// The static tables the page gets from Python: read them out of the built page.
const html = fs.readFileSync(path.join(__dirname, "../../docs/index.html"), "utf8");
const start = html.indexOf('<script id="data" type="application/json">') + 42;
const S = JSON.parse(html.slice(start, html.indexOf("</script>", start)).replace(/<\\\//g, "</")).static;
const CFG = { start_rating: 1050, target_rating: 1500, start_date: "2026-12-02", target_date: "2027-06-02" };
const DEPTH = 12;
let engine, failed = 0, passed = 0;

async function run(fen, moves, color, headers) {
  const pgn = `[SetUp "1"]\n[FEN "${fen}"]\n${headers || ""}\n\n${moves} *\n`;
  const [pg] = Core.readGames(pgn);
  return Core.analyseGame(pg, color, engine, { depth: DEPTH, themes: S.themes });
}
async function test(name, fn) {
  try { await fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + (e.stack || e.message).split("\n").slice(0, 4).join("\n     ")); }
}
const first = a => { assert(a.errors.length, "expected an error to be flagged"); return a.errors[0]; };

(async () => {
  await test("board helpers: SEE, line material, motifs", async () => {
    const _ = Core._;
    let b = _.board("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1");
    assert.strictEqual(_.see(b, _.findMove(b, "e1e5")), 3);
    b = _.board("r5k1/pp3ppp/3p4/4n3/8/2N3P1/PP3P1P/4R1K1 w - - 0 1");
    assert.strictEqual(_.see(b, _.findMove(b, "e1e5")), -2);
    assert.strictEqual(_.lineMaterial("6k1/pp3ppp/8/4n3/8/6P1/PP3P1P/3Q2K1 w - - 0 1", ["d1d4", "e5f3", "g1g2", "f3d4"], "w"), -9);
    assert.strictEqual(_.lineMaterial("6k1/5ppp/8/8/3n4/8/3Q1PPP/R5K1 w - - 0 1", ["h2h3", "d4b3", "d2e3", "b3a1"], "w"), -5);
    assert.strictEqual(_.detectMotif("6k1/pp3ppp/8/4n3/3Q4/6P1/PP3P1P/6K1 b - - 0 1", "e5f3"), "fork");
    assert.strictEqual(_.detectMotif("4r1k1/5ppp/8/8/8/8/3R1PPP/6K1 b - - 0 1", "e8e1"), "back_rank_mate");
    assert.strictEqual(_.detectMotif("4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1", "f1b5"), "pin");
    assert.strictEqual(_.detectMotif("3q4/8/8/3k4/8/8/8/R3K3 w - - 0 1", "a1d1"), "skewer");
    assert.strictEqual(_.detectMotif("3q3k/8/8/8/3N4/8/8/3R2K1 w - - 0 1", "d4b5"), "discovered_attack");
    assert.strictEqual(_.detectMotif("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e2e4"), null);
    assert.deepStrictEqual(_.hangingPieces(_.board("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 b - - 0 1"), "b").map(h => h.square), ["e5"]);
    assert.strictEqual(_.variationSan("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 b - - 0 15", ["e5c6", "e1e8", "a8e8"]), "15...Nc6 16. Re8+ Rxe8");
  });

  await test("PGN reading: chess.com and lichess exports", async () => {
    const cc = `[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.11.30"]\n[White "MyName"]\n[Black "Opponent"]\n[Result "0-1"]\n[ECOUrl "https://www.chess.com/openings/Italian-Game-Giuoco-Pianissimo-Variation-4.d3-Nf6"]\n[WhiteElo "1051"]\n[BlackElo "1077"]\n[TimeControl "600+5"]\n[Termination "Opponent won by resignation"]\n[Link "https://www.chess.com/game/live/123456789"]\n\n1. e4 {[%clk 0:09:59.1]} 1... e5 {[%clk 0:09:58]} 2. Nf3 {[%clk 0:09:55.3]} 2... Nc6 {[%clk 0:09:51.9]} 0-1\n`;
    const li = `[Event "casual blitz game"]\n[Site "https://lichess.org/game/8M6DZy9G"]\n[White "Anonymous"]\n[Black "Anonymous"]\n[Result "0-1"]\n[TimeControl "300+0"]\n[Opening "Indian Defense: Accelerated London System"]\n[Termination "Normal"]\n\n1. d4 { [%clk 0:05:00] } 1... Nf6 { [%clk 0:05:00] } 2. Bf4 { [%clk 0:04:59] } { A45 Indian Defense } 2... d6 { [%clk 0:04:59] } 0-1\n`;
    const games = Core.readGames(cc + "\n\n" + li);
    assert.strictEqual(games.length, 2);
    const [a, b] = games;
    assert.deepStrictEqual(a.clocks, [599.1, 598, 595.3, 591.9]);
    assert.strictEqual(Core.gameId(a), "cc-123456789");
    assert.strictEqual(a.tc.category, "rapid");
    assert.strictEqual(Core._.openingName(a.headers, a.sans), "Italian Game Giuoco Pianissimo Variation");
    assert.strictEqual(Core.resolveSide(a, ["myname"]), "w");
    assert.strictEqual(Core.resolveSide(a, []), null);
    assert.strictEqual(Core.gameId(b), "li-8M6DZy9G");
    assert.deepStrictEqual(b.clocks, [300, 300, 299, 299]);
    assert.deepStrictEqual(b.ucis, ["d2d4", "g8f6", "c1f4", "d7d6"]);
    assert.strictEqual(Core.resolveSide(b, ["Anonymous"]), null);
    assert.strictEqual(Core.readGames("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#")[0].sans.length, 7);
    assert(Core.looksLikeFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"));
    assert(!Core.looksLikeFen("1. e4 e5"));
  });

  if (!findEngine()) { console.log("Stockfish not installed: engine tests skipped"); process.exit(failed ? 1 : 0); }
  engine = createEngine();

  await test("moved a piece into capture", async () => {
    const [pg] = Core.readGames("1. e4 e5 2. Bc4 Nf6 3. Ba6 bxa6 *");
    const e = first(await Core.analyseGame(pg, "w", engine, { depth: DEPTH, themes: S.themes }));
    assert.strictEqual(e.label, "3.Ba6"); assert.strictEqual(e.theme, "hung_piece_moved"); assert(e.explanation.includes("bishop on a6"));
  });
  await test("ignored an attack on a piece", async () => {
    const [pg] = Core.readGames("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. a3 axb5 *");
    const e = first(await Core.analyseGame(pg, "w", engine, { depth: DEPTH, themes: S.themes }));
    assert.strictEqual(e.label, "4.a3"); assert.strictEqual(e.theme, "hung_piece_ignored"); assert(e.flags.includes("missed_threat")); assert.strictEqual(e.victim_square, "b5");
  });
  await test("removed the defender", async () => {
    const e = first(await run("3r2k1/5pp1/7p/8/3N4/8/5PPP/3R2K1 w - - 0 1", "1. Re1 Rxd4 2. g3 Rd2", "w"));
    assert.strictEqual(e.theme, "hung_piece_unguarded"); assert.strictEqual(e.victim_square, "d4");
  });
  await test("bad capture", async () => {
    const e = first(await run("r5k1/pp3ppp/3p4/4n3/8/2N3P1/PP3P1P/4R1K1 w - - 0 1", "1. Rxe5 dxe5 2. Kg2 Rd8", "w"));
    assert.strictEqual(e.theme, "bad_capture"); assert.strictEqual(e.material_played, -2);
  });
  await test("allowed fork", async () => {
    const e = first(await run("6k1/pp3ppp/8/4n3/8/6P1/PP3P1P/3Q2K1 w - - 0 1", "1. Qd4 Nf3+ 2. Kg2 Nxd4", "w"));
    assert.strictEqual(e.theme, "allowed_tactic"); assert.strictEqual(e.motif, "fork"); assert.strictEqual(e["class"], "blunder");
  });
  await test("missed fork", async () => {
    const e = first(await run("6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1 b - - 0 1", "1... h6 2. Kg2 Kh7", "b"));
    assert.strictEqual(e.theme, "missed_tactic"); assert.strictEqual(e.motif, "fork"); assert.strictEqual(e.best_san, "Nf3+"); assert(!e.flags.includes("missed_threat"));
  });
  await test("missed free piece", async () => {
    const e = first(await run("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", "1. h3 Nc6 2. Kg2 Rd8", "w"));
    assert.strictEqual(e.theme, "missed_free_piece"); assert.deepStrictEqual(e.solutions, ["e1e5"]);
  });
  await test("allowed back-rank mate", async () => {
    const a = await run("4r1k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", "1. Rd7 Re1#", "w");
    const e = first(a);
    assert.strictEqual(e.theme, "allowed_mate"); assert.strictEqual(e.motif, "back_rank_mate"); assert(e.explanation.includes("mate in 1")); assert.strictEqual(a.plies[a.plies.length - 1].eval, "#-1");
  });
  await test("missed mate", async () => {
    const e = first(await run("4r1k1/5ppp/8/8/8/8/3R1PPP/6K1 b - - 0 1", "1... h6 2. Kf1 Kh7", "b"));
    assert.strictEqual(e.theme, "missed_mate"); assert.strictEqual(e.best_san, "Re1#");
  });
  await test("threat drill: a new attack on a piece, and a mate threat", async () => {
    let [pg] = Core.readGames("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. a3 axb5 *");
    let a = await Core.analyseGame(pg, "w", engine, { depth: DEPTH, themes: S.themes });
    let t = a.threats.find(x => x.ply === 7);
    assert(t, "3...a6 attacks the bishop: " + JSON.stringify(a.threats));
    assert.deepStrictEqual(t.accept, ["a6b5"]); assert.strictEqual(t.handled, false); assert.strictEqual(t.outcome, "missed"); assert(t.text.includes("wins the bishop on b5")); assert.strictEqual(t.last_label, "3...a6");
    [pg] = Core.readGames('[White "Opp"]\n[Black "Me"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0');
    a = await Core.analyseGame(pg, "b", engine, { depth: DEPTH, themes: S.themes });
    t = a.threats.find(x => x.ply === 6);
    assert(t && t.mate, "3.Bc4 threatens mate: " + JSON.stringify(a.threats));
    assert.deepStrictEqual(t.accept, ["h5f7"]); assert.strictEqual(t.handled, false);
    assert(!a.threats.some(x => x.ply === 4), "2.Qh5 only attacks a pawn: not a drill");
    const view = Core.buildView([a], CFG, S, new Date("2026-12-10T00:00:00Z"));
    const d = view.puzzles.find(p => p.kind === "threat");
    assert(d && d.move_side === "w" && d.side === "b" && d.legal.includes("h5f7") && d.prompt.includes("3.Bc4"));
    assert.strictEqual(a.v, Core.ANALYSIS_VERSION);
  });
  await test("multi-move drill: the follow-up after the first correct move", async () => {
    const a = await run("6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1 b - - 0 1", "1... h6 2. Kg2 Kh7", "b");
    const e = first(a);
    assert.strictEqual(e.best_san, "Nf3+");
    assert(e.follow.length >= 1, "expected a second move to find");
    assert(e.follow[0].accept.includes("f3d2"), JSON.stringify(e.follow[0]));
    const pz = Core.buildPuzzles([a], S)[0];
    assert(pz.follow[0].legal.includes("f3d2") && pz.follow[0].reply.length === 4);
  });
  await test("goal rating follows the chosen time control and typed-in ratings", async () => {
    const g = (cat, rating, date) => ({ player_rating: rating, date, time_control: { category: cat } });
    const games = [g("blitz", 900, "2026-12-01"), g("rapid", 1060, "2026-12-02"), g("blitz", 950, "2026-12-05")];
    const pts = Core._.ratingPoints({ ratings: [{ date: "2026-12-04", category: "rapid", rating: 1085 }] }, games, "rapid");
    assert.deepStrictEqual(pts.map(p => p.rating), [1060, 1085]);
    assert.deepStrictEqual(Core._.ratingPoints({}, games, "blitz").map(p => p.rating), [900, 950]);
  });

  await test("real game: desperado capture, clocks, opening review", async () => {
    const pgn = fs.readFileSync(path.join(__dirname, "../fixtures/lichess_blitz.pgn"), "utf8");
    const [pg] = Core.readGames(pgn);
    assert.strictEqual(pg.sans.length, 36);
    const a = await Core.analyseGame(pg, "w", engine, { depth: DEPTH, themes: S.themes });
    const e = a.errors.find(x => x.label === "15.Bxf7+");
    assert(e, "15.Bxf7+ should be flagged");
    assert.strictEqual(e.theme, "bad_capture"); assert.strictEqual(e["class"], "blunder"); assert(e.material_played <= -5); assert(e.flags.includes("while_winning"));
    assert.strictEqual(a.result, "loss"); assert.strictEqual(a.termination, "resignation"); assert.strictEqual(a.story.threw_win, true);
    assert.strictEqual(a.time.clock_left, 244); assert(a.opening_review.issues.includes("never_castled"));
    assert(a.opening_review.issues.includes("too_many_pawn_moves"));
    assert.strictEqual(a.opening, "Indian Defense: Accelerated London System");

    // The view model the page renders.
    const view = Core.buildView([a], CFG, S, new Date("2026-12-10T00:00:00Z"));
    assert.strictEqual(view.profile.games, 1); assert.strictEqual(view.profile.record.loss, 1);
    assert(view.profile.focus.length >= 1 && view.profile.focus[0].habit);
    assert(Math.abs(view.profile.themes.reduce((s, t) => s + t.share, 0) - 100) < 1);
    assert.strictEqual(view.games[0].plies.length, 36);
    const pz = view.puzzles.find(p => p.label === "15.Bxf7+");
    assert(pz && pz.legal.length > 20 && !pz.solutions.includes("c4f7") && pz.side === "w");
    assert(view.games[0].lessons.length >= 1);
    assert(Core.coachBrief(a, view.profile, S).includes("15.Bxf7+"));

    const black = await Core.analyseGame(pg, "b", engine, { depth: DEPTH, themes: S.themes });
    assert.strictEqual(black.result, "win");
    const nc4 = black.errors.find(x => x.label === "11...Nc4");
    assert(nc4 && nc4.theme === "hung_piece_moved");
  });

  await test("threat drill: none when something bigger was already hanging", async () => {
    // 1.Ra2 leaves the queen to the bishop on g7; 1...g4 then attacks the knight as well. "What does g4 threaten?" has no clean answer.
    const cur = "5rk1/4qpbp/8/8/3Q2p1/5N2/R4PPP/6K1 w - - 0 2", prev = "5rk1/4qpbp/8/6p1/3Q4/5N2/R4PPP/6K1 b - - 1 1";
    assert.strictEqual(Core._.olderThreat(cur, prev), 6, "the queen was already there to be taken");
    assert.strictEqual(Core._.olderThreat("r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4", "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"), 0, "3...a6 is the only threat");
    const [pg] = Core.readGames('[SetUp "1"]\n[FEN "5rk1/4qpbp/8/6p1/3Q4/5N2/5PPP/R5K1 w - - 0 1"]\n\n1. Ra2 g4 2. Qd3 gxf3 *');
    const a = await Core.analyseGame(pg, "w", engine, { depth: DEPTH, themes: S.themes });
    const view = Core.buildView([a], CFG, S, new Date("2026-12-10T00:00:00Z"));
    assert(!view.puzzles.some(p => p.kind === "threat" && p.fen === cur), "no drill asks what 1...g4 threatens: " + JSON.stringify(a.threats));
  });

  engine.quit();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
