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
    // A check that comes next is part of the play: Bxf7+ Rxf7, Qd4 Nd3+ and the knight takes the second bishop.
    // (From a real game. The count used to stop in front of the check, at two points.)
    const desperado = _.settle("r2q1rk1/p1p1ppbp/1p4p1/2n1P3/2B1QB2/2P2P2/PP4PP/R3K1NR w KQ - 1 15", ["c4f7", "f8f7", "e4d4", "c5d3", "e1f1", "d3f4", "g2g3", "d8d4", "c3d4"], "w");
    assert.deepStrictEqual(desperado, { mat: -5, plies: 6, quiet: true });
    assert.strictEqual(_.detectMotif("6k1/pp3ppp/8/4n3/3Q4/6P1/PP3P1P/6K1 b - - 0 1", "e5f3"), "fork");
    assert.strictEqual(_.detectMotif("4r1k1/5ppp/8/8/8/8/3R1PPP/6K1 b - - 0 1", "e8e1"), "back_rank_mate");
    assert.strictEqual(_.detectMotif("4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1", "f1b5"), "pin");
    assert.strictEqual(_.detectMotif("3q4/8/8/3k4/8/8/8/R3K3 w - - 0 1", "a1d1"), "skewer");
    assert.strictEqual(_.detectMotif("3q3k/8/8/8/3N4/8/8/3R2K1 w - - 0 1", "d4b5"), "discovered_attack");
    assert.strictEqual(_.detectMotif("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e2e4"), null);
    assert.deepStrictEqual(_.hangingPieces(_.board("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 b - - 0 1"), "b").map(h => h.square), ["e5"]);
    assert.strictEqual(_.variationSan("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 b - - 0 15", ["e5c6", "e1e8", "a8e8"]), "15...Nc6 16. Re8+ Rxe8");
  });

  await test("board helpers: one answer where two men of the same value can take, and one order for ties", async () => {
    const _ = Core._, seeOf = (fen, uci) => { const b = _.board(fen); return _.see(b, _.findMove(b, uci)); };
    // Which of two equal men takes back is the capturer's choice, and the better one counts. (The two twins used
    // to take whichever came first in their own move list.) ...Nd4: the bishop takes, and the e5 pawn is then
    // pinned to the king by the rook behind it.
    const fen = "r3k2r/1p3pb1/B4npp/q1Pppn2/8/1N2B2P/PP3PP1/R3R1K1 b kq - 0 21";
    assert.strictEqual(seeOf(fen, "f5d4"), -3);
    assert.strictEqual(seeOf(fen, "d5d4"), -1);
    assert.strictEqual(seeOf("r4n1r/2q1k3/p1pNp1pb/3P1QNp/8/B2B3b/PP5P/2KRR3 w - - 2 27", "d3b5"), -3);
    assert.strictEqual(seeOf("r1bq1r1k/ppp1b3/n3pp1p/7Q/3P3P/2PBP3/P4PP1/R3K1NR w KQ - 4 13", "h5g5"), -9);
    // Two knights, each attacked by a pawn; the one on d4 by two. Listed by square, taken by the first in name.
    assert.deepStrictEqual(_.hangingPieces(_.board("4k3/8/8/2p1p3/1N1N4/8/8/4K3 w - - 0 1"), "w").map(h => [h.square, h.taken_by, h.wins]), [["b4", "cxb4", 3], ["d4", "cxd4", 3]]);
    assert.deepStrictEqual(_.findThreats("1r1qr1k1/ppp3p1/3bb2p/1Q2ppn1/4N2B/8/PPB2PPP/2KR3R w - f6 0 19", "1r1qr1k1/ppp2pp1/3bb2p/1Q2p1n1/4N2B/8/PPB2PPP/2KR3R b - - 9 18").map(t => t.uci), ["f5e4", "g5e4"]);
    // The app's own rounding, which the Python twin copies: a quarter of a pawn is +0.3, 12.25 is 12.3.
    assert.deepStrictEqual([25, -25, 75, 15, 0, -4, 1234, -1000].map(cp => _.evalText({ cp: cp, mate: null })), ["+0.3", "-0.3", "+0.8", "+0.1", "+0.0", "-0.0", "+12.3", "-10.0"]);
    assert.deepStrictEqual([12.25, 0.05, 7.0, -0.25, 3.14].map(_.round1), [12.3, 0.1, 7.0, -0.2, 3.1]);
  });

  await test("a motif is named only when the line cashes it in", async () => {
    const _ = Core._, pays = (fen, ucis) => { const l = ucis.split(" "), motif = _.detectMotif(fen, l[0]); return [motif, _.motifPays(fen, l, motif)]; };
    const fork = "6k1/pp3ppp/8/4n3/3Q4/6P1/PP3P1P/6K1 b - - 0 1";
    assert.deepStrictEqual(pays(fork, "e5f3 g1g2 f3d4"), ["fork", true]);
    assert.deepStrictEqual(pays(fork, "e5f3 g1g2"), ["fork", false], "too short to show anything");
    assert.deepStrictEqual(pays("6k1/pp3ppp/8/4n3/3Q4/6P1/PP3PBP/6K1 b - - 0 1", "e5f3 g2f3 h7h6"), ["fork", false], "the knight is taken");
    // From a review of the app: "18...Rd1+, a skewer that wins 9 points". The queen is taken by the g-pawn.
    assert.deepStrictEqual(pays("3r2k1/ppp1bp2/2n3p1/3r1Q2/4p3/P3B2N/1PP2PPP/4KB1R b K - 4 18", "d5d1 e1e2 g6f5"), ["skewer", false]);
    // "17...Rxe1 was a pin winning a pawn": the rook that pins is taken on the next move.
    assert.deepStrictEqual(pays("r1bqr1k1/1p1n1pb1/p1p3pp/P2P4/8/1N3P2/1PP3PP/R1BQRBK1 b - - 0 17", "e8e1 d1e1 c6d5"), ["pin", false]);
    assert.deepStrictEqual(pays("4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1", "f1b5 e8e7 b5c6"), ["pin", true], "the pinned knight is taken");
    assert.deepStrictEqual(pays("3q4/8/8/3k4/8/8/8/R3K3 w - - 0 1", "a1d1 d5e6 d1d8"), ["skewer", true]);
    const disc = "3q3k/8/8/8/3N4/8/8/3R2K1 w - - 0 1";
    assert.deepStrictEqual(pays(disc, "d4b5 h8g8 d1d8"), ["discovered_attack", true]);
    assert.deepStrictEqual(pays(disc, "d4b5 d8d1 g1f2"), ["discovered_attack", false], "the rook is taken first");
    assert(_.motifPays(fork, ["e5f3", "g1g2"], "checkmate") && _.motifPays(fork, ["e5f3", "g1g2"], null), "nothing to cash in");
  });

  await test("where a count of material can stop", async () => {
    // 33.Nxg6 Rg8 34.Bxe6 Rde8 35.d5 Bxd5 36.Qxb6+ Qxb6 37.Rxb6+: White is two pawns up after 34...Rde8, and the
    // printed eight moves end with White's queen taken. The print may stop after move 34 and nowhere later.
    const _ = Core._, fen = "1k1r1r2/1bq5/pp2ppp1/4N2p/P1BP3P/4Q1R1/2P2PP1/1R4K1 w - - 0 33", line = "e5g6 f8g8 c4e6 d8e8 d4d5 b7d5 e3b6 c7b6 b1b6".split(" ");
    assert.deepStrictEqual(_.closedCounts(fen, line, "w", 8), [[1, 1], [3, 2], [4, 2]]);
    assert.strictEqual(_.countablePrefix(fen, line, "w", 1), 4);
    assert.strictEqual(_.countablePrefix(fen, line, "w", -1), 0);
    assert.strictEqual(_.countablePrefix(fen, line, "b", -1), 4);
    // A capture answered by a check is no place to stop: Nxf5 Qa5+ wins the knight back (Caro-Kann).
    assert.deepStrictEqual(_.closedCounts("rn1qkbnr/pp2pppp/2p5/5b2/3P4/6N1/PPP2PPP/R1BQKBNR w KQkq - 0 6", ["g3f5", "d8a5"], "w", 10), []);
  });

  await test("one explanation for one engine answer in both twins", async () => {
    // tests/fixtures/describe_cases.json: what the engine said about a move, and the explanation both twins must
    // make of it, word for word (tests/test_analyze.py reads the same file).
    const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/describe_cases.json"), "utf8")), told = {};
    assert(cases.length >= 19);
    for (const c of cases) {
      const b = Core._.board(c.fen), m = Core._.findMove(b, c.played);
      b.move({ from: m.from, to: m.to, promotion: m.promotion });
      const got = Core._.describe(c.fen, b.fen(), c.played, m.san, c.best, c.after, c.threat, c.threat_real, c.opp_erred, c.held, S.themes);
      assert.deepStrictEqual(got, c.expect, c.name);
      told[c.name] = got;
    }
    // The ones a review of the app found, by hand.
    let e = told["the queen stood to be taken: the check that comes first is not a skewer"];
    assert(e.motif === null && e.theme === "hung_piece_moved" && e.explanation === "18.Qf5 puts your queen on f5, where it can be taken: after 18...Rd1+ 19. Ke2 gxf5 you come out 9 points of material worse off.", e.explanation);
    // The knight could be taken by a pawn at once: the pin the engine plays first wins nothing the capture did not.
    e = told["a knight put where a pawn takes it is the story, not the pin the engine plays first"];
    assert(e.theme === "hung_piece_moved" && e.motif === null && !/pin/.test(e.explanation), e.explanation);
    // The engine takes it only after its pin: the capture is not claimed to work at once, the line is told.
    assert.strictEqual(e.explanation, "10...Nc6 puts your knight on c6, where it can be taken: after 11. Bb5 Bd7 12. dxc6 bxc6 13. Bd3 you come out 2 points of material worse off.");
    // The rook was attacked but defended; the move took its defender away. Taking it before won nothing.
    e = told["a defended rook whose defender walks away was left without protection, not already under attack"];
    assert(e.theme === "hung_piece_unguarded" && !/already under attack/.test(e.explanation), e.explanation);
    e = told["the rook that pins is taken at once: a tactic, not a pin"];
    assert(e.motif === null && e.explanation === "17...Rxe1 was a tactic winning a pawn: 17...Rxe1 18. Qxe1 cxd5.");
    e = told["the queen is taken and a queen is taken back: told by the line"];
    assert.strictEqual(e.explanation, "10.Qd5 puts your queen on d5, where it can be taken: after 10...Nxd5 11. Bxe7 Nxe7 you come out 3 points of material worse off.");
    e = told["a line that never calms down is printed to where the count stands (the queens come off later)"];
    assert.strictEqual(e.theme, "missed_free_piece");
    assert.strictEqual(e.explanation, "33.Nxg6 simply wins material: the pawn on g6 was not properly defended (33. Nxg6 Rg8 34. Bxe6 Rde8).");
    e = told["nothing is lost on the printed line: no claim about material"];
    assert(e.theme === "allowed_tactic" && !e.explanation.includes("material"), e.explanation);
    assert(e.explanation.startsWith("11...Rb8 allows 12.Bf4, which is the problem: ") && e.explanation.endsWith(" 11...Qd5 was stronger."), e.explanation);
    e = told["a win the engine's line stops short of showing is not claimed"];
    assert(e.theme === "missed_tactic" && e.motif === null && e.explanation.startsWith("1...Nf3+ was stronger. Engine line: 1...Nf3+ 2. Kf1."), e.explanation);
    assert.strictEqual(told["a fork that the line cashes in is named"].motif, "fork");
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
    // 42.Rxf4 leaves the bishop on d5 to be taken, but what White is really after is 43.Rxf7+ Kxf7 44.h8=Q.
    // A drill that takes Rxd5 for "the threat" would call the real one wrong: none is made.
    const other = await run("8/ppp2pkP/4n1p1/1P1b4/5p2/P6P/3R1R1K/4r3 w - - 0 42", "42. Rxf4 Nxf4", "b");
    assert.deepStrictEqual(other.threats, [], "no threat drill when the engine has something stronger: " + JSON.stringify(other.threats));
    const view = Core.buildView([a], CFG, S, new Date("2026-12-10T00:00:00Z"));
    const d = view.puzzles.find(p => p.kind === "threat");
    assert(d && d.move_side === "w" && d.side === "b" && d.legal.includes("h5f7") && d.prompt.includes("3.Bc4"));
    assert.strictEqual(a.v, Core.ANALYSIS_VERSION);
  });
  await test("threat drill: one answer, and it is the engine's", async () => {
    // From a review of the app. 18...f5 attacks the knight on e4 with a pawn and a knight. ...fxe4 wins it; ...Nxe4
    // unguards d8 and the bishop on h4 takes the queen. The drill accepted both and said both win.
    const a = await run("1r1qr1k1/ppp2pp1/3bb2p/1Q2p1n1/4N2B/8/PPB2PPP/2KR3R b - - 9 18", "18... f5 19. Nc5 Bxa2", "w");
    const t = a.threats.find(x => x.ply === 2);
    assert(t, "18...f5 threatens the knight: " + JSON.stringify(a.threats));
    assert.deepStrictEqual(t.accept, ["f5e4"]); assert.strictEqual(t.threat_san, "fxe4");
    assert(t.text.startsWith("fxe4 ") && t.text.includes("the knight on e4") && !t.text.includes("Nxe4"), t.text);
    a.opponent_name = a.opponent_name || "x";
    const d = Core.buildPuzzles([a], S).find(p => p.kind === "threat" && /-t2$/.test(p.id));
    assert.deepStrictEqual(d.solutions, ["f5e4"]);
    assert.strictEqual(d.prompt, "Your opponent just played 18...f5. What is the threat? Play the move they want to make next.");
    // Caro-Kann, after 5.Ng3: by the count on f5 alone "Nxf5 wins the bishop", but 6.Nxf5 Qa5+ wins the knight
    // back. Either no drill is made of it, or it says what is taken and no more.
    const [pg] = Core.readGames("1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. h4 h6 *");
    const caro = await Core.analyseGame(pg, "b", engine, { depth: DEPTH, themes: S.themes });
    caro.threats.filter(x => x.ply === 10).forEach(x => assert.strictEqual(x.text, "Nxf5 takes the bishop on f5"));
  });

  await test("threat drill: a threat left on by an inaccuracy is not called fine", async () => {
    // From a review of the app: 32...f6 attacks the knight, 33.Bxe6 leaves it there and is graded an inaccuracy in
    // the same record, and the drill said the move "was fine: you had something stronger".
    const a = await run("1k1r1r2/1bq2p2/pp2p1p1/4N2p/P1BP3P/4Q1R1/2P2PP1/1R4K1 b - - 0 32", "32... f6 33. Bxe6 fxe5", "w");
    const t = a.threats.find(x => x.ply === 2), klass = a.plies[1]["class"];
    assert(t, JSON.stringify(a.threats));
    assert.deepStrictEqual(t.accept, ["f6e5"]);
    assert.strictEqual(t.outcome, klass === "inaccuracy" ? "allowed_slip" : klass === null ? "allowed_ok" : "missed", klass);
    assert.strictEqual(t.handled, t.outcome !== "missed");
    // The sentence for each outcome, whatever the engine made of the move this time.
    a.opponent_name = a.opponent_name || "x";
    const said = {};
    for (const outcome of ["dealt", "dealt_but_error", "allowed_ok", "allowed_slip", "missed"]) {
      const copy = JSON.parse(JSON.stringify(a)), tt = copy.threats.find(x => x.ply === 2);
      tt.outcome = outcome; tt.best_san = "Nxg6";
      said[outcome] = Core.buildPuzzles([copy], S).find(p => p.kind === "threat" && /-t2$/.test(p.id)).explanation.split("In the game you played 33.Bxe6")[1];
    }
    assert.deepStrictEqual(said, {
      dealt: ", which dealt with it.",
      dealt_but_error: ", which stopped the threat but was a mistake for another reason; Nxg6 was better.",
      allowed_ok: ", which was fine: you had something stronger than defending.",
      allowed_slip: ", which left the threat on the board and gave up a little; Nxg6 was better.",
      missed: ", which did not deal with it. The engine's answer was Nxg6." });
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

  await test("a number of points can be counted on the line printed next to it", async () => {
    // From a review of the app: "after 15...Rxf7 16. Qc2 Nd3+ 17. Kf1 Nxf4 18. Rd1 Qc8 19. Ne2 you come out 6 points of
    // material worse off" next to a line that loses 5. The habit text tells the player to count along the line.
    const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }, NUMBER = "(a pawn|\\d+ points of material)";
    const balance = (ch, side) => ch.board().reduce((sum, row) => sum + row.reduce((t, c) => t + (c ? (c.color === side ? 1 : -1) * VAL[c.type] : 0), 0), 0);
    const said = t => (t === "a pawn" ? 1 : parseInt(t, 10));
    const count = (fen, firstUci, line, pov) => {
      const ch = Core._.board(fen), start = balance(ch, pov);
      if (firstUci) ch.move({ from: firstUci.slice(0, 2), to: firstUci.slice(2, 4), promotion: firstUci[4] });
      line.split(/\s+/).map(t => t.replace(/^\d+\.(\.\.)?/, "")).filter(Boolean).forEach(san => assert(ch.move(san), "the printed line is not legal at " + san));
      return balance(ch, pov) - start;
    };
    const claims = (e, pov) => {
      const text = e.explanation.split(" You also had ")[0], out = [];
      let m = new RegExp("after (.+) you come out " + NUMBER + " worse off\\.$").exec(text);
      if (m) out.push([-said(m[2]), count(e.fen, e.played_uci, m[1], pov)]);
      m = new RegExp("(?:that|which) wins " + NUMBER + ": (.+)\\.$").exec(text);
      if (m) out.push([-said(m[1]), count(e.fen, e.played_uci, m[2], pov)]);
      m = new RegExp(" winning " + NUMBER + ": (.+)\\.$").exec(text);
      if (m) out.push([said(m[1]), count(e.fen, null, m[2], pov)]);
      return out;
    };
    // "Wins material" / "loses material" without a number: the side it names (+1 the player, -1 the opponent)
    // and what the printed line shows for the player when it is counted.
    const directions = (e, pov) => {
      const text = e.explanation.split(" You also had ")[0], out = [];
      [["(?:that|which) wins material: (.+)\\.$", true, -1], [" loses material: (?!after )(.+)\\.$", true, -1], ["simply wins material: .*\\((.+)\\)\\.$", false, 1], [" winning material: (.+)\\.$", false, 1]].forEach(([rx, first, sign]) => {
        const m = new RegExp(rx).exec(text);
        if (m) out.push([sign, count(e.fen, first ? e.played_uci : null, m[1], pov)]);
      });
      return out;
    };
    const games = Core.readGames(fs.readFileSync(path.join(__dirname, "../fixtures/lichess_blitz.pgn"), "utf8"))
      .concat(Core.readGames(fs.readFileSync(path.join(__dirname, "../../examples/sample_games.pgn"), "utf8")).slice(0, 3));
    let checked = 0;
    for (const pg of games) for (const side of ["w", "b"]) {
      const a = await Core.analyseGame(pg, side, engine, { depth: 10, themes: S.themes });
      a.errors.forEach(e => claims(e, side).forEach(c => { assert.strictEqual(c[0], c[1], e.label + ": " + e.explanation + " (the line shows " + c[1] + ")"); checked++; }));
      a.errors.forEach(e => directions(e, side).forEach(c => assert(c[0] * c[1] > 0, e.label + ": " + e.explanation + " (the line shows " + c[1] + ")")));
    }
    assert(checked >= 5, "only " + checked + " explanations with a number were found to check");
    const a = await run("r2q1rk1/p1p1ppbp/1p4p1/2n1P3/2B1QB2/2P2P2/PP4PP/R3K1NR w KQ - 1 15", "15. Bxf7+ Rxf7 16. Qc4 Nd3+ 17. Ke2 Nxf4+", "w"), e = a.errors[0];
    assert(e.explanation.startsWith("15.Bxf7+ loses material: "), e.explanation);
    // While a pawn is still hanging at the end of the line there is no honest number, and none is given.
    assert(claims(e, "w").every(c => c[0] === c[1]) && e.explanation.includes("points of material") === !!claims(e, "w").length, e.explanation);
  });

  await test("a threat the player dealt with is not filed under their mistakes", async () => {
    // From a review of the app: after six games "Your mistakes, replayed" held 34 positions, 19 of them threats, and
    // in 18 of those the player had answered the threat in the game. They are practice, with a drill of their own.
    const [pg] = Core.readGames(fs.readFileSync(path.join(__dirname, "../fixtures/lichess_blitz.pgn"), "utf8"));
    const g = await Core.analyseGame(pg, "w", engine, { depth: 10, themes: S.themes });
    const v = Core.buildView([g], { start_rating: 1050, target_rating: 1500, start_date: "2026-12-02", target_date: "2027-06-02" }, S, new Date("2026-12-10T00:00:00Z"));
    assert(v.spotted.length > 0 && v.spotted.every(p => p.kind === "threat" && p.handled === true), "the handled threats are a list of their own");
    assert(v.puzzles.length > 0 && v.puzzles.every(p => p.kind !== "threat" || p.handled === false), "the deck holds errors and missed threats only");
    assert(v.puzzles.filter(p => p.kind === "threat").every(p => /did not deal with it/.test(p.explanation)), "a threat in the deck is one that was missed");
    assert(v.spotted.every(p => !/did not deal with it/.test(p.explanation)));
    const ids = v.puzzles.concat(v.spotted).map(p => p.id);
    assert.strictEqual(new Set(ids).size, ids.length, "no position is in both");
    assert.strictEqual(ids.length, g.errors.filter(e => v.puzzles.some(p => p.id === g.id + "-" + e.ply)).length + v.puzzles.filter(p => p.kind === "threat").length + v.spotted.length);
  });

  await test("a rebuilt view gives the same drills, and asking for less finds the same older threats", async () => {
    // The older-threat check with a size to look for must agree with the full count on every stored threat.
    const [pg] = Core.readGames(fs.readFileSync(path.join(__dirname, "../fixtures/lichess_blitz.pgn"), "utf8"));
    const a = await Core.analyseGame(pg, "w", engine, { depth: DEPTH, themes: S.themes });
    assert(a.threats.length >= 3, "the fixture game has threats to check");
    a.threats.forEach(t => {
      let prevFen = a.start_fen;
      a.plies.forEach(p => { if (p.ply === t.ply - 2) prevFen = p.fen; });
      const full = Core._.olderThreat(t.fen, prevFen);
      [2, 3, 5, 9, 100].forEach(need => assert.strictEqual(Core._.olderThreat(t.fen, prevFen, need) >= need, full >= need, t.last_label + " with need " + need + " (full count " + full + ")"));
    });
    const cur = "5rk1/4qpbp/8/8/3Q2p1/5N2/R4PPP/6K1 w - - 0 2", prev = "5rk1/4qpbp/8/6p1/3Q4/5N2/R4PPP/6K1 b - - 1 1";
    assert.strictEqual(Core._.olderThreat(cur, prev, 3) >= 3, true); assert.strictEqual(Core._.olderThreat(cur, prev, 100) >= 100, false);
    // An older mate is found whatever is asked for: ...Qxg2 mate was there before 1...h6 and still is.
    const m0 = "6k1/1b3ppp/2q5/8/8/8/5PPP/R5K1 b - - 0 1", m1 = "6k1/1b3pp1/2q4p/8/8/8/5PPP/R5K1 w - - 0 2";
    assert.strictEqual(Core._.olderThreat(m1, m0), 100);
    [2, 9, 100].forEach(need => assert.strictEqual(Core._.olderThreat(m1, m0, need), 100));
    // The view is built from the same game objects again and again: the second build is the same, and its drills are fresh copies.
    const v1 = Core.buildView([a], CFG, S, new Date("2026-12-10T00:00:00Z"));
    v1.puzzles.forEach(p => { p.scribble = true; });
    const v2 = Core.buildView([a], CFG, S, new Date("2026-12-10T00:00:00Z"));
    assert(v2.puzzles.length >= 1 && v2.puzzles.length === v1.puzzles.length);
    assert(v2.puzzles.every(p => !p.scribble), "a change made to a drill does not come back in the next build");
    v1.puzzles.forEach(p => { delete p.scribble; });
    assert.deepStrictEqual(v2.puzzles, v1.puzzles);
    // The same game analysed again is a new record: its drills are made afresh, not taken from the old one.
    const b = JSON.parse(JSON.stringify(a)); b.errors = []; b.threats = [];
    assert.strictEqual(Core.buildView([b], CFG, S, new Date("2026-12-10T00:00:00Z")).puzzles.length, 0);
    // The list of legal moves is the library's own, whatever was asked before.
    const ch = Core._.board("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"), one = Core._.legal(ch);
    one.pop();
    assert.deepStrictEqual(Core._.legal(ch).map(m => m.san), ch.moves(), "a caller cannot shorten the list for the next one");
    assert.deepStrictEqual(Core._.legal(Core._.board("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 9 30")).map(m => m.san), ch.moves(), "the clocks do not change the moves");
  });

  // ---- reading PGN text: what is a game, and what is said about the ones left out ----
  const HEAD = (extra, moves) => `[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.12.09"]\n[White "Tester"]\n[Black "Rival"]\n[Result "*"]\n${extra || ""}\n${moves}\n`;

  await test("PGN reader: a variant game is left out and counted", async () => {
    const text = HEAD('[Variant "Chess960"]\n[SetUp "1"]\n[FEN "bnrqkrnb/pppppppp/8/8/8/8/PPPPPPPP/BNRQKRNB w KQkq - 0 1"]\n', "1. e4 e5 *") + "\n" +
      HEAD('[Variant "Crazyhouse"]\n', "1. e4 e5 2. Nf3 *") + "\n" + HEAD('[Variant "Standard"]\n', "1. d4 d5 *") + "\n" + HEAD('[Variant "From Position"]\n[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n', "1. e4 *");
    const r = Core.readGamesReport(text);
    assert.strictEqual(r.variants, 2, "Chess960 and Crazyhouse are other games");
    assert.deepStrictEqual(r.games.map(g => g.sans.join(" ")), ["d4 d5", "e4"]);
    assert.strictEqual(r.broken.length, 0);
    assert.deepStrictEqual(Core.readGames(text).map(g => g.sans.length), [2, 1], "readGames is the same list");
    // A Chess960 start position is known by its castling rights even without the header.
    const bare960 = Core.readGamesReport(HEAD('[SetUp "1"]\n[FEN "bnrqkrnb/pppppppp/8/8/8/8/PPPPPPPP/BNRQKRNB w KQkq - 0 1"]\n', "1. e4 e5 *"));
    assert.deepStrictEqual([bare960.games.length, bare960.variants, bare960.broken.length], [0, 1, 0]);
    const std = Core.readGamesReport(HEAD('[SetUp "1"]\n[FEN "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"]\n', "1. O-O O-O-O *"));
    assert.deepStrictEqual([std.games.map(g => g.sans.join(" ")), std.variants], [["O-O O-O-O"], 0]);
    // Variants the Python reader's library has no board for (it raised on them): the same count on both sides.
    const odd = Core.readGamesReport(HEAD('[Variant "Bughouse"]\n', "1. e4 e5 *") + "\n" + HEAD("", "1. c4 c5 *") + "\n" + HEAD('[Variant "Duck Chess"]\n', "1. d4 *"));
    assert.deepStrictEqual([odd.games.map(g => g.sans.join(" ")), odd.variants, odd.broken.length], [["c4 c5"], 2, 0]);
  });

  await test("PGN reader: castling written with zeros is castling", async () => {
    const r = Core.readGamesReport(HEAD("", "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 Nf6 5. d3 d6 6. Nc3 Be6 7. Bg5 Qd7 8. a3 0-0-0 *"));
    assert.strictEqual(r.broken.length, 0, JSON.stringify(r.broken));
    assert.strictEqual(r.games.length, 1);
    assert.strictEqual(r.games[0].sans[6], "O-O"); assert.strictEqual(r.games[0].sans[15], "O-O-O");
    assert.strictEqual(r.games[0].ucis[6], "e1g1"); assert.strictEqual(r.games[0].ucis[15], "e8c8");
  });

  await test("PGN reader: a game with a move that cannot be played is left out whole", async () => {
    const good = HEAD("", "1. e4 e5 2. Nf3 Nc6 *");
    const r = Core.readGamesReport(HEAD("", "1. e4 e5 2. Qxz9 Nc6 3. Nf3 *") + "\n" + good + "\n" + HEAD('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/3R4/4K3 b - - 0 33"]\n', "33... Ke7 34. Rd9 *"));
    assert.strictEqual(r.games.length, 1, "only the sound game is read");
    assert.deepStrictEqual(r.broken.map(b => b.move), ["2.Qxz9", "34.Rd9"]);
    assert.strictEqual(r.broken[0].white, "Tester"); assert.strictEqual(r.broken[0].black, "Rival");
    // Words in the move text are not skipped as if they were noise: the game is refused at the first of them.
    const w = Core.readGamesReport(HEAD("", "1. e4 is best by test e5 *"));
    assert.strictEqual(w.games.length, 0); assert.strictEqual(w.broken[0].move, "1...is");
    const k = Core.readGamesReport(HEAD("", "1. e4 e5 2. Ke3 Nc6 *"));
    assert.strictEqual(k.games.length, 0); assert.strictEqual(k.broken[0].move, "2.Ke3");
    // Text that is not a game at all is not reported as a game with a bad move.
    const n = Core.readGamesReport("hello there");
    assert.deepStrictEqual([n.games.length, n.variants, n.broken.length], [0, 0, 0]);
  });

  await test("PGN reader: every odd input gives the one answer both twins share", async () => {
    // The reader is written twice (chesscoach/pgnio.py is the other one): one fixture, one answer.
    const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/pgn_cases.json"), "utf8"));
    assert(cases.length >= 190);
    cases.forEach(c => {
      const r = Core.readGamesReport(c.text);
      const got = { games: r.games.map(g => ({ white: g.white, black: g.black, start: g.startFen, ucis: g.ucis.join(" "), sans: g.sans.join(" "), clocks: g.clocks, id: Core.gameId(g), tc: g.tc.category })),
        variants: r.variants, broken: r.broken.map(b => ({ white: b.white, black: b.black, move: b.move, why: b.why })) };
      assert.deepStrictEqual(got, c.expect, c.name);
    });
  });

  await test("PGN reader: a long run of spaces does not stop the page", async () => {
    // From a review: the trim was a regular expression that tried again from every place in a run, so 200,000 pasted spaces
    // froze the Add game page for more than 20 seconds.
    const H = '[Event "t"]\n[White "W1"]\n[Black "B1"]\n[Result "1-0"]\n\n';
    for (const text of [H + "1. e4" + " ".repeat(200000) + "e5 2. Nf3 Nc6 1-0\n", H + "1. e4 e5 1-0" + "\t".repeat(100000) + "\n", "\n".repeat(200000) + H + "1. e4 e5 1-0"]) {
      const t0 = Date.now(), r = Core.readGamesReport(text), ms = Date.now() - t0;
      assert(r.games.length === 1 && ms < 1500, ms + " ms, " + r.games.length + " games");
    }
  });
  await test("PGN reader: what is kept of a game, and why one is left out", async () => {
    const head = '[Event "t"]\n[White "A"]\n[Black "B"]\n';
    // The text of the game is kept as it was given, and a whole number of seconds is a whole number.
    const kept = Core.readGamesReport(head + "\n1. e4 {[%clk 0:10:00]} e5 {[%clk 0:09:59.5]} 1-0\n").games[0];
    assert(kept.pgn.startsWith('[Event "t"]') && kept.pgn.endsWith("1-0"));
    assert.deepStrictEqual(kept.clocks, [600, 599.5]);
    // A brace that closes nothing used to stop the reader for good; now it is passed over.
    const brace = Core.readGamesReport(head + "\n1. e4 } e5 2. Nf3 1-0\n");
    assert.deepStrictEqual([brace.games.map(g => g.sans.join(" ")), brace.broken.length], [["e4 e5 Nf3"], 0]);
    // Every reason a game is left out, in the words the command line uses too.
    const said = {}, texts = { move: "1. e4 e5 2. Ke3 *", null_move: "1. e4 e5 2. Nf3 -- 3. Bc4 *", after_result: "1. e4 e5 1-0 2. Nf3", side_line: "1. e4 e5 (1... c5 2. Nf3", comment: "1. e4 e5 {never closed 2. Nf3" };
    Object.keys(texts).forEach(name => {
      const b = Core.readGamesReport(head + "\n" + texts[name] + "\n").broken;
      assert.deepStrictEqual(b.map(x => x.why), [name], name);
      said[name] = Core.brokenReason(b[0]);
    });
    const fen = Core.readGamesReport(head + '[FEN "not a fen"]\n\n1. e4 e5 *\n').broken;
    assert(fen[0].why === "fen" && fen[0].move === null);
    said.fen = Core.brokenReason(fen[0]);
    assert.deepStrictEqual(said, {
      move: "2.Ke3 cannot be played where it stands",
      null_move: "2...-- stands for a move that was left out",
      after_result: "2.Nf3 comes after the result, as if two games ran together",
      side_line: "a side line is opened with ( and never closed",
      comment: "a comment is opened with { and never closed",
      fen: "its starting position (the FEN line) cannot be read" });
    // The id of a game without a link is the same hash on both sides.
    const [g] = Core.readGames('[Event "t"]\n[Date "2026.12.01"]\n[White "Zo\u00e9"]\n[Black "B\ud83d\ude00"]\n\n1. e4 e5 2. Nf3 1-0\n');
    assert.strictEqual(Core.gameId(g), "g-a5c91e0d24");   // the same game in tests/test_pgnio.py
  });

  await test("PGN reader: annotation signs are not moves, and where one game ends", async () => {
    const r = Core.readGamesReport(HEAD("", "1. e4 $1 d5 !? 2. e5 +/- f5 3. exf6 e.p. !! Nxf6 = 4. Nf3 1/2-1/2"));
    assert.strictEqual(r.broken.length, 0, JSON.stringify(r.broken));
    assert.deepStrictEqual(r.games[0].sans, ["e4", "d5", "e5", "f5", "exf6", "Nxf6", "Nf3"]);
    const bare = Core.readGamesReport("1. e4 e5 2. Nf3 Nc6");
    assert.strictEqual(bare.games.length, 1, "a bare move list is still a game");
    assert.strictEqual(bare.games[0].sans.length, 4);
    const glued = Core.readGamesReport("1.e4! e5?! 2.Nf3 Nc6 (2... d6 3. d4) 3.Bb5 {[%clk 0:09:58]} a6 ; the rest of this line Qxz9\n4.Ba4 *");
    assert.strictEqual(glued.broken.length, 0); assert.strictEqual(glued.games[0].sans.join(" "), "e4 e5 Nf3 Nc6 Bb5 a6 Ba4"); assert.strictEqual(glued.games[0].clocks[4], 598);
    // Two games without an [Event] line are two games; two games run together on one line are not one game.
    const two = Core.readGamesReport('[White "A"]\n[Black "B"]\n\n1. e4 e5 *\n\n[White "C"]\n[Black "D"]\n\n1. d4 d5 *\n');
    assert.deepStrictEqual(two.games.map(g => g.sans.join(" ")), ["e4 e5", "d4 d5"]); assert.strictEqual(two.broken.length, 0);
    assert.deepStrictEqual(two.games.map(g => g.white + "-" + g.black), ["A-B", "C-D"]);
    const run = Core.readGamesReport("1. e4 e5 1-0 1. d4 d5 0-1");
    assert.strictEqual(run.games.length, 0); assert.deepStrictEqual(run.broken.map(b => b.move), ["2.d4"]);
  });

  await test("time control: a 30-minute chess.com game is rapid, on Lichess it is classical", async () => {
    const cc = (await Core.analyseGame(Core.readGames(HEAD('[TimeControl "1800"]\n[Link "https://www.chess.com/game/live/777000111"]\n', "1. e4 e5 2. Nf3 Nc6 *"))[0], "w", engine, { depth: 8, themes: S.themes }));
    assert.strictEqual(cc.id, "cc-777000111"); assert.strictEqual(cc.time_control.category, "rapid");
    const li = (await Core.analyseGame(Core.readGames('[Event "Rated game"]\n[Site "https://lichess.org/abcdefgh"]\n[Date "2026.12.09"]\n[White "Tester"]\n[Black "Rival"]\n[Result "*"]\n[TimeControl "1800+0"]\n\n1. e4 e5 2. Nf3 Nc6 *\n')[0], "w", engine, { depth: 8, themes: S.themes }));
    assert.strictEqual(li.time_control.category, "classical");
    // A game stored before the rule was known is read by it all the same, without a new analysis.
    const old = { id: "cc-1", link: "", time_control: { category: "classical" } };
    assert.strictEqual(Core._.catOf(old), "rapid");
    assert.strictEqual(Core._.catOf({ id: "x1", link: "https://www.chess.com/game/live/5", time_control: { category: "classical" } }), "rapid");
    assert.strictEqual(Core._.catOf({ id: "li-abcdefgh", link: "https://lichess.org/abcdefgh", time_control: { category: "classical" } }), "classical");
    assert.strictEqual(Core._.catOf({ id: "cc-2", time_control: { category: "blitz" } }), "blitz");
    assert.strictEqual(Core._.catOf({ id: "cc-3" }), "unknown");
    // The goal's rating uses it: a 30-minute chess.com game counts towards the rapid goal.
    const stored = Object.assign({}, cc, { time_control: Object.assign({}, cc.time_control, { category: "classical" }), player_rating: 1234, date: "2026-12-09" });
    const view = Core.buildView([stored], Object.assign({ goal_category: "rapid" }, CFG), S, new Date("2026-12-10T00:00:00Z"));
    assert.strictEqual(view.profile.goal.current_rating, 1234);
  });

  await test("games of one day are ordered by when they were played, not when they were analysed", async () => {
    const g = (id, time, analysed, extra) => Object.assign({ id, date: "2026-12-09", analysed_at: analysed, pgn: time ? `[UTCDate "2026.12.09"]\n[UTCTime "${time}"]\n\n1. e4 *` : "1. e4 *" }, extra || {});
    // An import hands over the newest game first, so the newest is analysed first.
    const evening = g("cc-3", "21:15:00", "2026-12-10T08:00:01.000Z"), noon = g("cc-2", "12:00:00", "2026-12-10T08:00:02.000Z"), morning = g("cc-1", "07:30:00", "2026-12-10T08:00:03.000Z");
    assert.deepStrictEqual(Core._.sortGames([evening, noon, morning]).map(x => x.id), ["cc-1", "cc-2", "cc-3"]);
    assert.strictEqual(Core._.playedAt(evening), "2026-12-09T21:15:00");
    // chess.com's end stamp is used when there is no UTC time; a game that does not say goes after the ones that do.
    const ended = { id: "cc-4", date: "2026-12-09", analysed_at: "2026-12-10T08:00:00.000Z", pgn: '[EndDate "2026.12.09"]\n[EndTime "9:05:00 PST"]\n\n1. e4 *' };
    assert.strictEqual(Core._.playedAt(ended), "2026-12-09T09:05:00");
    const silent = g("zz-0", "", "2026-12-10T07:00:00.000Z");
    assert.deepStrictEqual(Core._.sortGames([silent, evening, ended, morning]).map(x => x.id), ["cc-1", "cc-4", "cc-3", "zz-0"]);
    // Days still come first.
    const yesterday = Object.assign(g("cc-0", "23:59:00", "2026-12-10T09:00:00.000Z"), { date: "2026-12-08" });
    assert.strictEqual(Core._.sortGames([morning, yesterday])[0].id, "cc-0");
    // The latest rating is the one from the last game played.
    const a = await Core.analyseGame(Core.readGames(HEAD('[TimeControl "600"]\n', "1. e4 e5 2. Nf3 Nc6 *"))[0], "w", engine, { depth: 8, themes: S.themes });
    const mk = (id, time, analysed, rating) => Object.assign({}, a, { id, date: "2026-12-09", analysed_at: analysed, player_rating: rating, pgn: `[UTCDate "2026.12.09"]\n[UTCTime "${time}"]\n\n1. e4 e5 2. Nf3 Nc6 *` });
    const view = Core.buildView([mk("cc-9", "22:00:00", "2026-12-10T08:00:00.000Z", 1111), mk("cc-8", "08:00:00", "2026-12-10T08:00:05.000Z", 1090)], Object.assign({ goal_category: "rapid" }, CFG), S, new Date("2026-12-10T12:00:00Z"));
    assert.strictEqual(view.profile.goal.current_rating, 1111);
  });

  await test("a damaged stored game is told apart from a whole one", async () => {
    const a = await Core.analyseGame(Core.readGames(HEAD("", "1. e4 e5 2. Nf3 Nc6 *"))[0], "w", engine, { depth: 8, themes: S.themes });
    assert.strictEqual(Core.usableGame(a), true);
    assert.strictEqual(Core.usableGame(JSON.parse(JSON.stringify(a))), true, "a game survives being stored");
    [null, 7, "game", [], {}, { id: a.id }, Object.assign({}, a, { plies: null }), Object.assign({}, a, { errors: {} }), Object.assign({}, a, { time_control: null }),
      Object.assign({}, a, { opening_review: {} }), Object.assign({}, a, { player: "both" }), Object.assign({}, a, { id: 12 }), Object.assign({}, a, { story: undefined })]
      .forEach((bad, i) => assert.strictEqual(Core.usableGame(bad), false, "damaged record " + i));
    // One entry of the wrong shape inside a list stopped the whole page ("The app could not start").
    const err = { ply: 1, "class": "blunder", fen: a.start_fen, flags: [], solutions: ["e2e4"] }, thr = { ply: 2, fen: a.start_fen, accept: ["e2e4"] };
    const whole = Object.assign({}, a, { errors: [err], threats: [thr] });
    assert.strictEqual(Core.usableGame(whole), true, "a record with an error and a threat");
    assert.strictEqual(Core.usableGame(Object.assign({}, a, { threats: undefined })), true, "the first version stored no threats");
    const inside = {
      "plies [null]": { plies: [null] }, "plies [{}]": { plies: [{}] }, "a ply without its position": { plies: [Object.assign({}, a.plies[0], { fen: undefined })] },
      "errors [null]": { errors: [null] }, "errors [{}]": { errors: [{}] }, "an error without flags": { errors: [Object.assign({}, err, { flags: undefined })] },
      "an error without solutions": { errors: [Object.assign({}, err, { solutions: null })] }, "an error whose position is a number": { errors: [Object.assign({}, err, { fen: 7 })] },
      "threats 'x'": { threats: "x" }, "threats [null]": { threats: [null] }, "threats [{}]": { threats: [{}] },
      "an empty summary": { player_summary: {} }, "an empty summary of the opponent": { opponent_summary: {} }, "time control as a list": { time_control: [] }
    };
    Object.keys(inside).forEach(k => assert.strictEqual(Core.usableGame(Object.assign({}, whole, inside[k])), false, k));
    // A list with entries of the wrong shape does not stop the ratings being read.
    assert.doesNotThrow(() => Core._.ratingPoints({ ratings: "1200" }, [a], "rapid"));
    assert.deepStrictEqual(Core._.ratingPoints({ ratings: [null, { date: "2026-12-01", category: "rapid", rating: 1100 }] }, [], "rapid").map(p => p.rating), [1100]);
  });
  // These three come last on purpose: the tests above were written against the lines the engine gives with the
  // searches before them, and a search added in the middle changes what is left in its hash table.
  await test("a pawn taken en passant is named on the square it stood on", async () => {
    // 1.f4 gxf3: the pawn that is lost stood on f4; f3 is only where the capturing pawn lands.
    const e = first(await run("8/5pk1/8/8/4p1p1/6P1/5P1P/6K1 w - - 0 1", "1. f4 gxf3 2. Kf2 Kg6", "w"));
    assert.strictEqual(e.theme, "hung_piece_moved"); assert.strictEqual(e.victim_square, "f4");
    assert(e.explanation.includes("pawn on f4") && e.explanation.includes("en passant") && !e.explanation.includes("on f3"), e.explanation);
    // Here the pawn that lands on f3 forks queen and rook: the pawn is the least of it, so the line is printed with its count.
    const fork = first(await run("3q2k1/ppp2ppp/3p4/4n3/6p1/8/PPP1QPRP/7K w - - 0 1", "1. f4 gxf3 2. Qxf3 Nxf3", "w"));
    assert.strictEqual(fork.theme, "allowed_tactic");
    assert(fork.explanation.includes("gxf3") && !/pawn on f[34]|wins the pawn/.test(fork.explanation) && fork.material_played <= -4, fork.explanation);
  });
  await test("the first capture is not the story when the line wins far more", async () => {
    // 17...Qd4 puts the queen in front of the rook. The engine may take a pawn with check first (18.Qxh7+ Kf8 19.Rxd4):
    // whichever line it prints, the text is about the queen, never about that pawn.
    const e = first(await run("2b1r1k1/2pn1p1p/2pp1q2/p7/4P1PQ/P1N5/1PP1BP2/2KR3R b - - 0 17", "17... Qd4 18. Qxh7+ Kf8 19. Rxd4", "b"));
    assert(!/wins the pawn/.test(e.explanation) && /queen on d4|wins (8|9|10) points|wins material: .*Rxd4/.test(e.explanation), e.explanation);
    assert(e.theme === "hung_piece_moved" || e.theme === "allowed_tactic", e.theme);
    assert(e.material_played <= -8);
  });
  await test("a mate that was there is said, also when the move's own story is what it lost", async () => {
    const e = first(await run("7k/6pp/1p6/1rp3P1/p4R1P/P3P3/1P4P1/6K1 w - - 3 31", "31. g6 hxg6", "w"));
    assert(e.flags.includes("missed_mate"), JSON.stringify(e.flags));
    assert(e.explanation.includes("You also had checkmate in one move: 31.Rf8#."), e.explanation);
    const q = first(await run("r3k3/p2q2pr/1p1np3/3p3p/2P5/5Q2/PP4PP/R1B2R1K w q - 1 22", "22. Qe4 Nxe4", "w"));
    assert(q.explanation.includes("queen on e4") && q.explanation.includes("You also had checkmate in one move: 22.Qf8#."), q.explanation);
  });

  engine.quit();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
