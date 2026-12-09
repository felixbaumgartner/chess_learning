// Known-answer tests for the training logic (docs/app/gym.js), run under Node with a native Stockfish.
// Usage: node tests/js/test_gym.js
const path = require("path");
const fs = require("fs");
const assert = require("assert");
const { Chess } = require(path.join(__dirname, "../../docs/app/chess.js"));
const Core = require(path.join(__dirname, "../../docs/app/core.js"));
const Gym = require(path.join(__dirname, "../../docs/app/gym.js"));
const { createEngine, findEngine } = require("./uci.js");
Core.init(Chess);
Gym.init(Core);

const html = fs.readFileSync(path.join(__dirname, "../../docs/index.html"), "utf8");
const start = html.indexOf('<script id="data" type="application/json">') + 42;
const S = JSON.parse(html.slice(start, html.indexOf("</script>", start)).replace(/<\\\//g, "</")).static;
const PACK_FILE = path.join(__dirname, "../../docs/data/pack.json");
const DEPTH = 12;
let engine, failed = 0, passed = 0;

async function test(name, fn) {
  try { await fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + (e.stack || e.message).split("\n").slice(0, 4).join("\n     ")); }
}
async function run(fen, moves, color, headers) {
  const [pg] = Core.readGames(`[SetUp "1"]\n[FEN "${fen}"]\n${headers || ""}\n\n${moves} *\n`);
  return Core.analyseGame(pg, color, engine, { depth: DEPTH, themes: S.themes });
}
const sq = s => (8 - +s[1]) * 8 + (s.charCodeAt(0) - 97);
const FORK = { id: "pkT1", pre: "6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1 w - - 0 1", last: "d2d4", sol: ["e5f3", "g1g2", "f3d4"], acc: [["e5f3"], ["f3d4"]], t: "fork", lv: 2, x: "1...Nf3+ is a fork." };
const MATE = { id: "pkT2", pre: "4r1k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1", last: "d1d7", sol: ["e8e1"], acc: [["e8e1"]], t: "mate1", lv: 1, x: "Checkmate in 1: 1...Re1#. A back-rank mate." };
const SOUND = { id: "sfT1", k: "s", pre: "r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", mv: "e1e5", x: "1.Rxe5 is sound." };

(async () => {
  await test("days, seeded random numbers", async () => {
    assert.strictEqual(Gym.addDays("2026-12-31", 1), "2027-01-01");
    assert.strictEqual(Gym.addDays("2027-03-01", -1), "2027-02-28");
    assert.strictEqual(Gym.weekday("2026-12-09"), 3); // a Wednesday
    assert.strictEqual(Gym.dayKey(new Date(2026, 11, 9, 23, 59)), "2026-12-09");
    const a = Gym.rng("x"), b = Gym.rng("x"), c = Gym.rng("y");
    const xs = [a(), a(), a()];
    assert.deepStrictEqual(xs, [b(), b(), b()]);
    assert.notStrictEqual(xs[0], c());
    assert.deepStrictEqual(Gym.shuffle([1, 2, 3, 4, 5], Gym.rng(1)).sort(), [1, 2, 3, 4, 5]);
  });

  await test("xp, levels, streak, skill accuracy", async () => {
    const G = Gym.newState();
    assert.deepStrictEqual(Gym.streak(G, "2026-12-09"), { days: 0, today: false, best: 0 });
    Gym.completeBlock(G, "2026-12-07", "vision", 20);
    Gym.completeBlock(G, "2026-12-08", "safe", 30);
    assert.strictEqual(Gym.streak(G, "2026-12-09").days, 2, "yesterday's streak is still alive this morning");
    assert.strictEqual(Gym.streak(G, "2026-12-09").today, false);
    assert.strictEqual(Gym.completeBlock(G, "2026-12-09", "vision", 20), 20);
    assert.strictEqual(Gym.completeBlock(G, "2026-12-09", "vision", 20), 0, "a block pays out once a day");
    assert.deepStrictEqual(Gym.streak(G, "2026-12-09"), { days: 3, today: true, best: 3 });
    assert.strictEqual(Gym.streak(G, "2026-12-11").days, 0, "a missed day ends it");
    assert.strictEqual(Gym.streak(G, "2026-12-11").best, 3);
    for (let i = 0; i < 10; i++) Gym.logAttempt(G, "2026-12-20", "safe", i < 7);
    assert.strictEqual(Gym.streak(G, "2026-12-20").days, 1, "ten answers count as a day too");
    assert.deepStrictEqual(Gym.skillAcc(G, "safe"), { n: 10, recent: 10, pct: 70 });
    assert.strictEqual(G.xp, 70 + 7 * 10 + 3 * 3);
    assert.deepStrictEqual([0, 99, 100, 399, 400, 8100].map(x => Gym.level(x).level), [1, 1, 2, 2, 3, 10]);
    assert.strictEqual(Gym.level(8100).title, "Rook");
    assert.strictEqual(Gym.level(250).into, 150); assert.strictEqual(Gym.level(250).span, 300);
    assert.strictEqual(Gym.lastDays(G, "2026-12-09", 7).filter(d => d.active).length, 3);
    const N = Gym.normalise({ xp: 5, spar: "broken" });
    assert.strictEqual(N.xp, 5); assert.deepStrictEqual(N.spar, []); assert.strictEqual(N.rating, Gym.START_RATING);
  });

  await test("trainer rating moves the right way", async () => {
    assert(Gym.rateUpdate(900, 0, 900, true) > 900);
    assert(Gym.rateUpdate(900, 0, 900, false) < 900);
    assert(Gym.rateUpdate(900, 50, 1400, true) - 900 > 900 - Gym.rateUpdate(900, 50, 1400, false), "beating a hard puzzle pays more than missing it costs");
    assert.strictEqual(Gym.rateUpdate(410, 50, 700, false), 400 + Math.max(0, Gym.rateUpdate(410, 50, 700, false) - 400));
    assert(Gym.rateUpdate(400, 50, 700, false) >= 400);
  });

  await test("pack record becomes a playable multi-move drill", async () => {
    const p = Gym.packPuzzle(FORK);
    assert.strictEqual(p.fen, "6k1/pp3ppp/8/4n3/3Q4/6P1/PP3P1P/6K1 b - - 1 1");
    assert.strictEqual(p.side, "b"); assert.strictEqual(p.best_san, "Nf3+"); assert.deepStrictEqual(p.line_san, ["Nf3+", "Kg2", "Nxd4"]);
    assert.strictEqual(p.follow.length, 1); assert.strictEqual(p.follow[0].reply, "g1g2"); assert.deepStrictEqual(p.follow[0].accept_san, ["Nxd4"]);
    assert(p.legal.includes("e5f3") && p.follow[0].legal.includes("f3d4"));
    assert(p.prompt.includes("1.Qd4") && !p.prompt.includes("fork"), "the prompt does not give the idea away");
    assert(Gym.packPuzzle(MATE).prompt.includes("forced checkmate"));
    assert.strictEqual(Gym.packPuzzle({ ...FORK, last: "a1a8" }), null, "an illegal record is dropped, not played");
  });

  await test("pack selection: missed ones return first, solved ones wait", async () => {
    const recs = [];
    for (let i = 0; i < 30; i++) recs.push({ ...FORK, id: "pk" + i, lv: 1 + (i % 5) });
    const pack = Gym.splitPack(recs.concat([SOUND, { id: "x", t: "nonsense" }]));
    assert.strictEqual(pack.puzzles.length, 30); assert.strictEqual(pack.safe.length, 1); assert.strictEqual(pack.themes.fork, 30);
    const srs = { pk3: { box: 0, due: 5, seen: 1 }, pk4: { box: 2, due: 99, seen: 2 } };
    const picked = Gym.pickPack(pack, { n: 8, rating: 900, srs, today: 10, seed: "a" });
    assert.strictEqual(picked.length, 8);
    assert(picked.some(p => p.id === "pk3"), "the missed puzzle is back");
    assert(!picked.some(p => p.id === "pk4"), "the solved one is not due yet");
    assert.deepStrictEqual(picked.map(p => p.id), Gym.pickPack(pack, { n: 8, rating: 900, srs, today: 10, seed: "a" }).map(p => p.id));
    const easy = Gym.pickPack(pack, { n: 6, rating: 700, srs: {}, today: 10, seed: "b" }), hard = Gym.pickPack(pack, { n: 6, rating: 1900, srs: {}, today: 10, seed: "b" });
    const mean = xs => xs.reduce((a, p) => a + p.level, 0) / xs.length;
    assert(mean(easy) < mean(hard), "a higher rating gets harder puzzles");
    assert.strictEqual(Gym.pickPack(pack, { n: 4, themes: ["mate1"], srs: {}, today: 1, seed: 1 }).length, 0);
  });

  await test("board vision answers are computed from the board", async () => {
    const _ = Gym._, b = Core._.board("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1");
    assert.deepStrictEqual(_.looseSquares(b, "b"), [sq("a8"), sq("e5")].sort((x, y) => x - y));
    assert.deepStrictEqual(_.looseSquares(b, "w"), [sq("e1")]);
    assert.deepStrictEqual(_.hangingSquares(b, "b"), [sq("e5")]);
    assert.strictEqual(_.checkCount(b), 0);
    assert.strictEqual(_.checkCount(Core._.board("6k1/5ppp/8/8/8/8/5PPP/3RQ1K1 w - - 0 1")), 2);
    const it = Gym.visionItem("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", "hanging", "b", "v1");
    assert.deepStrictEqual(it.answer, [sq("e5")]); assert(it.prompt.includes("Black") && it.prompt.includes("White"));
    assert.strictEqual(Gym.visionItem("6k1/5ppp/8/8/8/8/5PPP/3RQ1K1 w - - 0 1", "checks", "b", "v2").count, 2);
    const items = Gym.visionItems(["r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", "6k1/5ppp/8/8/8/8/5PPP/3RQ1K1 w - - 0 1", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"], 3, 7);
    assert(items.length >= 2 && items.every(x => x.kind === "vision" && x.prompt));
  });

  await test("daily workout: stable for the day, follows the weaknesses", async () => {
    const G = Gym.newState(), themes = { hanging: 50, mate1: 40, fork: 30, pin: 5 };
    const base = { day: "2026-12-09", hasGames: true, due: 12, counts: { punish: 6, leaks: 0, convert: 1 }, focus: ["allowed_tactic"], packThemes: themes, G, endgame: Gym.nextEndgame(G) };
    const wed = Gym.dailyPlan(base);
    assert.deepStrictEqual(wed.blocks.map(b => b.key), ["vision", "deck", "safe", "pack", "spar", "play"]);
    assert(["fork", "pin"].includes(wed.blocks[3].theme), "tactics follow the focus: " + wed.blocks[3].theme);
    assert.strictEqual(wed.blocks[1].count, 8); assert.strictEqual(wed.total, 5); assert.strictEqual(wed.done, 0); assert(!wed.complete);
    assert.deepStrictEqual(Gym.dailyPlan(base), wed);
    assert.strictEqual(Gym.dailyPlan({ ...base, day: "2026-12-07" }).blocks[4].key, "endgame"); // Monday
    assert.strictEqual(Gym.dailyPlan({ ...base, day: "2026-12-08" }).blocks[4].key, "punish"); // Tuesday
    assert.strictEqual(Gym.dailyPlan({ ...base, day: "2026-12-13" }).blocks[4].key, "convert"); // Sunday
    const fresh = Gym.dailyPlan({ day: "2026-12-08", hasGames: false, due: 0, counts: {}, focus: [], packThemes: themes, G, endgame: null });
    assert.deepStrictEqual(fresh.blocks.map(b => b.key), ["vision", "safe", "pack", "spar", "play"], "works before the first game");
    ["vision", "deck", "safe", "pack", "spar"].forEach(k => Gym.completeBlock(G, "2026-12-09", k, 10));
    const after = Gym.dailyPlan(base);
    assert(after.complete && after.done === 5 && !after.blocks[5].done);
    assert.strictEqual(Gym.dailyPlan({ ...base, packThemes: {} }).blocks.some(b => b.key === "pack"), false, "no pack, no pack block");
  });

  await test("chess.com archive: newest standard games that are not known yet", async () => {
    const g = (n, end, extra) => Object.assign({ url: "https://www.chess.com/game/live/" + n, pgn: "[Event \"Live Chess\"]\n[Link \"https://www.chess.com/game/live/" + n + "\"]\n\n1. e4 e5 *", end_time: end, rules: "chess", time_class: "rapid" }, extra || {});
    const months = [{ games: [g(1, 100), g(2, 200), g(3, 300, { rules: "chess960" })] }, { games: [g(4, 400), g(5, 500), { url: "x", end_time: 600 }] }];
    const r = Gym.chesscomPick(months, 2, { "cc-5": 1 });
    assert.strictEqual(r.count, 2); assert.strictEqual(r.skipped, 1); assert.strictEqual(r.total, 4);
    const ids = Core.readGames(r.pgn).map(Core.gameId);
    assert.deepStrictEqual(ids, ["cc-4", "cc-2"]);
    assert.strictEqual(Gym.chesscomArchivesUrl(" MyName "), "https://api.chess.com/pub/player/myname/games/archives");
    assert(Gym.lichessUrl("Some One", 10).startsWith("https://lichess.org/api/games/user/Some%20One?max=10"));
    assert.strictEqual(Gym.chesscomPick([null, {}], 5, {}).count, 0);
  });

  await test("sparring bot: takes a short mate, respects its window", async () => {
    const L = Gym.LEVELS;
    const lines = [{ cp: 300, mate: null, pv: ["a2a3"] }, { cp: 280, mate: null, pv: ["b2b3"] }, { cp: -600, mate: null, pv: ["c2c3"] }];
    const seen = {};
    for (let i = 0; i < 200; i++) seen[Gym.botMove(lines, L[3], Gym.rng(i), "w")] = 1;
    assert.deepStrictEqual(Object.keys(seen).sort(), ["a2a3", "b2b3"], "level 4 never plays the losing move");
    const wild = {};
    for (let i = 0; i < 400; i++) wild[Gym.botMove(lines, L[0], Gym.rng(i), "w")] = 1;
    assert(wild.c2c3, "level 1 sometimes does");
    assert.strictEqual(Gym.botMove([{ cp: null, mate: 1, pv: ["h5f7"] }, { cp: 900, mate: null, pv: ["a2a3"] }], L[0], Gym.rng(3), "w"), "h5f7");
    for (let i = 0; i < 100; i++) assert.strictEqual(Gym.botMove([{ cp: 0, mate: null, pv: ["a7a6"] }, { cp: null, mate: 1, pv: ["g7g5"] }], L[0], Gym.rng(i), "b"), "a7a6", "never chooses to be mated in one");
    assert.strictEqual(Gym.botMove([], L[0], Gym.rng(1), "w"), null);
    // Scores are from White's view: for Black the lowest is best.
    const black = [{ cp: -300, mate: null, pv: ["a7a6"] }, { cp: 500, mate: null, pv: ["b7b6"] }];
    for (let i = 0; i < 50; i++) assert.strictEqual(Gym.botMove(black, L[3], Gym.rng(i), "b"), "a7a6");
  });

  await test("game end and random basic-mate positions", async () => {
    assert.deepStrictEqual(Gym.gameEnd(Core._.board("4R1k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1")), { type: "checkmate", winner: "w" });
    assert.strictEqual(Gym.gameEnd(Core._.board("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1")).type, "stalemate");
    assert.strictEqual(Gym.gameEnd(Core._.board("8/8/4k3/8/8/4K3/8/8 w - - 0 1")).type, "insufficient material");
    assert.strictEqual(Gym.gameEnd(Core._.board(Gym.ENDGAMES[5].fens[0])), null);
    const rand = Gym.rng("eg");
    for (const eg of Gym.ENDGAMES.filter(e => e.random)) {
      for (let i = 0; i < 25; i++) {
        const fen = Gym.endgameStart(eg, rand), ch = Core._.board(fen);
        assert(ch && !ch.game_over() && ch.turn() === "w", eg.id + ": " + fen);
        assert(!ch.moves().some(m => m.includes("#")), "no mate in one to start with: " + fen);
        assert.strictEqual(fen.split(" ")[0].replace(/[^A-Zk]/g, "").split("").sort().join(""), ("Kk" + eg.random).split("").sort().join(""));
      }
    }
    const G = Gym.newState();
    Gym.recordEndgame(G, "kqk", true, true, 12); Gym.recordEndgame(G, "kqk", true, true, 9);
    assert(!Gym.endgameMastered(G, "kqk"));
    Gym.recordEndgame(G, "kqk", true, false, 15);
    assert.strictEqual(G.endgames.kqk.streak, 0, "a win that needed the safety net does not count towards the three");
    for (let i = 0; i < 3; i++) Gym.recordEndgame(G, "kqk", true, true, 11);
    assert(Gym.endgameMastered(G, "kqk")); assert.strictEqual(G.endgames.kqk.best, 9); assert.strictEqual(Gym.nextEndgame(G).id, "krk");
  });

  await test("playing sessions: what a loss does to the next game", async () => {
    const g = (time, result, bl) => ({ result, player_summary: { blunder: bl }, pgn: `[UTCDate "2026.12.01"]\n[UTCTime "${time}"]\n\n1. e4 *` });
    const s = Gym.sessions([g("10:00:00", "loss", 3), g("10:20:00", "loss", 4), g("10:40:00", "win", 1), g("15:00:00", "win", 0), g("15:30:00", "draw", 2), { result: "win", player_summary: { blunder: 0 }, pgn: "1. e4 *" }]);
    assert.strictEqual(s.timed, 5); assert.strictEqual(s.sessions, 2); assert.strictEqual(s.longest, 3);
    assert.deepStrictEqual(s.after_loss, { n: 2, score_pct: 50, blunders_per_game: 2.5 });
    assert.deepStrictEqual(s.otherwise, { n: 3, score_pct: 50, blunders_per_game: 1.67 });
    assert.strictEqual(s.by_position[0].n, 2); assert.strictEqual(s.by_position[2].score_pct, 100);
  });

  if (fs.existsSync(PACK_FILE)) {
    await test("the shipped pack: every line is legal and ends as its theme says", async () => {
      const recs = JSON.parse(fs.readFileSync(PACK_FILE, "utf8")), pack = Gym.splitPack(recs), ids = {};
      assert(pack.puzzles.length >= 100, "pack has " + pack.puzzles.length + " puzzles");
      assert(pack.safe.length >= 40, "pack has " + pack.safe.length + " sound moves");
      recs.forEach(r => { assert(!ids[r.id], "duplicate id " + r.id); ids[r.id] = 1; });
      for (const r of pack.puzzles) {
        const p = Gym.packPuzzle(r);
        assert(p, "unplayable record " + r.id);
        assert(r.sol.length % 2 === 1 && r.acc.length === (r.sol.length + 1) / 2, r.id + ": line and accepted moves disagree");
        r.acc.forEach((step, k) => assert(step.includes(r.sol[2 * k]), r.id + ": main line move missing from accepted moves"));
        assert.strictEqual(p.line_san.length, r.sol.length, r.id + ": line is not legal all the way");
        assert(r.lv >= 1 && r.lv <= 5 && r.x.length > 10, r.id);
        if (r.t.startsWith("mate")) {
          assert(p.line_san[p.line_san.length - 1].endsWith("#"), r.id + ": mate line does not end in mate");
          assert.strictEqual(r.acc.length, +r.t.slice(4), r.id + ": mate length");
        }
        const it = Gym.hydrateSafe({ rec: r, answer: "blunder" });
        assert(it && it.answer === "blunder" && it.refutation.length, r.id);
      }
      for (const r of pack.safe) { const it = Gym.hydrateSafe({ rec: r, answer: "safe" }); assert(it && it.mv_san, "sound move " + r.id + " is not legal"); }
    });
  } else console.log("skip the shipped pack (docs/data/pack.json not built)");

  if (!findEngine()) { console.log("Stockfish not installed: engine tests skipped"); process.exit(failed ? 1 : 0); }
  engine = createEngine();

  await test("fixed endgame positions are what the gym says they are", async () => {
    for (const eg of Gym.ENDGAMES.filter(e => e.fens)) {
      for (const fen of eg.fens) {
        assert.strictEqual(fen.split(" ")[1], eg.side, eg.id + ": the player moves first");
        const [ev] = await engine.analyse(fen, 26, 1), mine = Core._.cpFor(ev, eg.side);
        if (eg.goal === "win") assert(mine >= 400, eg.id + " should be winning: " + fen + " " + mine);
        else assert(Math.abs(mine) <= 80, eg.id + " should be a draw: " + fen + " " + mine);
      }
    }
  });

  if (fs.existsSync(PACK_FILE)) {
    await test("the shipped pack: a sample holds up against a fresh engine search", async () => {
      const pack = Gym.splitPack(JSON.parse(fs.readFileSync(PACK_FILE, "utf8"))), rand = Gym.rng("spot");
      for (const r of Gym.shuffle(pack.puzzles, rand).slice(0, 16)) {
        const p = Gym.packPuzzle(r), lines = await engine.analyse(p.fen, 15, 2);
        assert(p.solutions.includes(lines[0].pv[0]), r.id + ": engine prefers " + lines[0].pv[0] + " over " + p.solutions);
        if (!r.t.startsWith("mate")) assert(Core._.winFor(lines[0], p.side) - Core._.winFor(lines[1], p.side) >= 12, r.id + ": the solution is not clearly best");
      }
      for (const r of Gym.shuffle(pack.safe, rand).slice(0, 8)) {
        const ch = Core._.board(r.pre), before = (await engine.analyse(r.pre, 15, 1))[0];
        ch.move({ from: r.mv.slice(0, 2), to: r.mv.slice(2, 4), promotion: r.mv[4] });
        const after = (await engine.analyse(ch.fen(), 15, 1))[0], me = Core._.turnOf(r.pre);
        assert(Core._.winFor(before, me) - Core._.winFor(after, me) < 8, r.id + ": the 'sound' move loses ground");
      }
    });
  }

  await test("safety net: judge and explain a blunder against the bot", async () => {
    const fen = "6k1/pp3ppp/8/4n3/8/6P1/PP3P1P/3Q2K1 w - - 0 1", after = "6k1/pp3ppp/8/4n3/3Q4/6P1/PP3P1P/6K1 b - - 1 1";
    const b = (await engine.analyse(fen, DEPTH, 1))[0], a = (await engine.analyse(after, DEPTH, 1))[0];
    const j = Gym.judge(b, a, "d1d4", "w");
    assert.strictEqual(j.verdict, "blunder"); assert(j.stop && j.loss >= 20);
    const x = Gym.explain(fen, "d1d4", b, a, S);
    assert.strictEqual(x.theme, "allowed_tactic"); assert.strictEqual(x.reply, "e5f3"); assert(!x.missed); assert(x.text.includes("fork") && x.habit);
    assert.strictEqual(Gym.judge(b, b, b.pv[0], "w").loss, 0, "the engine's own move is never a blunder");
    // A missed chance is explained as one: the lesson is the move that was there.
    const f2 = "r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", b2 = (await engine.analyse(f2, DEPTH, 1))[0];
    const a2 = (await engine.analyse("r5k1/pp3ppp/8/4n3/8/6PP/PP3P2/4R1K1 b - - 0 1", DEPTH, 1))[0];
    const x2 = Gym.explain(f2, "h2h3", b2, a2, S);
    assert(x2.missed && x2.theme === "missed_free_piece" && x2.best === "e1e5" && x2.best_san === "Rxe5");
    assert(Gym.judge(b2, a2, "h2h3", "w").stop);
  });

  await test("drills from a real game: punish, safe or blunder, leaks, convert, insights", async () => {
    const pgn = fs.readFileSync(path.join(__dirname, "../fixtures/lichess_blitz.pgn"), "utf8");
    const [pg] = Core.readGames(pgn);
    const w = await Core.analyseGame(pg, "w", engine, { depth: DEPTH, themes: S.themes });
    const b = await Core.analyseGame(pg, "b", engine, { depth: DEPTH, themes: S.themes });

    // Black won this game by taking what White gave: those moments come back as "punish it".
    const pun = Gym.punishPuzzles([b]);
    assert(pun.length >= 1, "expected a punish drill");
    for (const p of pun) {
      assert(p.kind === "move" && p.verify && p.side === "b" && p.legal.includes(p.solutions[0]) && p.best_san, JSON.stringify(p).slice(0, 200));
      assert(p.prompt.includes("just played") && p.explanation.includes("In the game you played"));
      assert(!b.errors.some(e => p.id === b.id + "-p" + e.ply && e["class"] !== "inaccuracy"), "no overlap with the mistake deck");
    }
    assert(pun.some(p => p.explanation.includes("it wins")), "a concrete reason is given where the board shows one");

    const safe = Gym.safeFromGames([w]);
    assert(safe.bad.length >= 2 && safe.good.length >= 5, safe.bad.length + " losing, " + safe.good.length + " sound");
    const bxf7 = safe.bad.find(x => x.label === "15.Bxf7+");
    assert(bxf7 && bxf7.who === "you" && bxf7.refutation.length >= 1 && bxf7.explanation.includes("15.Bxf7+"));
    assert(safe.bad.some(x => x.who === "opp"), "the opponent's losing moves are asked about too");
    for (const x of safe.bad.concat(safe.good)) assert(Gym._.legalUcis(x.fen).includes(x.mv) && x.side === Core._.turnOf(x.fen), x.id);
    assert(!safe.good.some(x => safe.bad.some(y => y.id === x.id)));
    const pack = Gym.splitPack([FORK, MATE, SOUND]);
    const run1 = Gym.safeItems([w], pack, 8, "day1"), run2 = Gym.safeItems([w], pack, 8, "day1"), run3 = Gym.safeItems([w], pack, 8, "day2");
    assert.strictEqual(run1.length, 8);
    assert.strictEqual(run1.filter(x => x.answer === "blunder").length, 4);
    assert.deepStrictEqual(run1.map(x => x.id), run2.map(x => x.id));
    assert.notDeepStrictEqual(run1.map(x => x.id), run3.map(x => x.id));
    const cold = Gym.safeItems([], pack, 4, 1);
    assert(cold.length >= 2 && cold.every(x => x.src === "pack"), "works from the pack alone before the first game");
    assert(cold.find(x => x.answer === "blunder").explanation.includes("loses."));

    assert(Gym.visionPositions([w], pack).length >= 20);
    const spots = Gym.convertSpots([w]);
    assert.strictEqual(spots.length, 1); assert.strictEqual(spots[0].label, "15.Bxf7+"); assert(spots[0].win_before >= 80 && spots[0].side === "w");
    assert.strictEqual(Gym.convertSpots([b]).length, 0);

    const dec = Gym.decisive([w, b], S);
    assert.strictEqual(dec.games, 1); assert.strictEqual(dec.rows[0].theme, "bad_capture"); assert.strictEqual(dec.rows[0].examples[0].label, "15.Bxf7+"); assert.strictEqual(dec.rows[0].share, 100);
    const pr = Gym.punishRate([b]);
    assert(pr.chances >= 1 && pr.taken <= pr.chances && pr.pct != null);
    const th = Gym.threatStats([w]);
    assert.strictEqual(th.total, w.threats.length);
    const ses = Gym.sessions([w]);
    assert.strictEqual(ses.timed, 1); assert.strictEqual(ses.sessions, 1); assert.strictEqual(ses.after_loss.n, 0, "one game says nothing about what follows a loss");
  });

  await test("opening leaks: the same slip twice becomes a drill", async () => {
    const play = async (tail, id) => {
      const [pg] = Core.readGames(`[White "Me"]\n[Black "Opp"]\n[Date "2026.12.0${id}"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. a3 axb5 ${tail} 0-1`);
      const g = await Core.analyseGame(pg, "w", engine, { depth: DEPTH, themes: S.themes });
      g.id = "leak" + id;
      return g;
    };
    const games = [await play("5. d3 d6", 1), await play("5. Nc3 d6", 2)];
    const rows = Gym.leaks(games), row = rows.find(r => r.played_san === "a3");
    assert(row, "4.a3 should be a leak: " + JSON.stringify(rows.map(r => r.played_san)));
    assert.strictEqual(row.count, 2); assert.strictEqual(row.played_n, 2); assert.strictEqual(row.move_no, 4); assert(row.avg_loss >= 10 && row.best_uci !== "a2a3");
    const pz = Gym.leakPuzzles(games).find(p => p.played_san === "a3");
    assert(pz && pz.kind === "move" && pz.verify && pz.prompt.includes("2 times") && pz.legal.includes(pz.solutions[0]) && pz.explanation.includes("each time"));
    assert.strictEqual(Gym.leaks(games.slice(0, 1)).filter(r => r.played_san === "a3").length, 1, "a single costly slip counts as well");
    assert(!rows.some(r => r.played_san === "e4"), "sound opening moves are not leaks");
  });

  engine.quit();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
