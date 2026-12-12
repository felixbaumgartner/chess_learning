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
// COACH_PACK=<file> checks a freshly mined pack before it replaces the shipped one.
const PACK_FILE = process.env.COACH_PACK || path.join(__dirname, "../../docs/data/pack.json");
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
    // Pins and skewers are one set: a skewer record is filed with the pins, and its own text still says what it is.
    const lines = Gym.splitPack([{ ...FORK, id: "p1", t: "pin" }, { ...FORK, id: "s1", t: "skewer", x: "Rb1 is a skewer." }]);
    assert.deepStrictEqual(lines.themes, { pin: 2 }); assert.strictEqual(Gym.PACK_THEMES.pin.label, "Pins and skewers"); assert(!Gym.PACK_THEMES.skewer);
    const sk = Gym.pickPack(lines, { n: 4, themes: ["pin"], srs: {}, today: 1, seed: 1 }).find(p => p.id === "s1");
    assert(sk && sk.theme === "pk_pin" && sk.theme_label === "Pins and skewers" && sk.explanation === "Rb1 is a skewer.");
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

  await test("daily workout: a ticked tactics line keeps the theme that was done", async () => {
    const G = Gym.newState(), themes = { hanging: 50, mate1: 40, fork: 30, pin: 30 }, day = "2026-12-09";
    const ctx = fresh => ({ day, hasGames: true, due: 0, counts: {}, focus: ["allowed_tactic"], packThemes: themes, packLeft: fresh, packFresh: fresh, G, endgame: null });
    const before = Gym.dailyPlan(ctx({ hanging: 20, mate1: 20, fork: 6, pin: 20 })).blocks.find(b => b.key === "pack");
    assert.strictEqual(before.theme, "fork");
    Gym.completeBlock(G, day, "pack", 40, before.theme);
    // The run used up the new forks: today's choice would now be another theme. The ticked line still says forks.
    const after = Gym.dailyPlan(ctx({ hanging: 20, mate1: 20, fork: 0, pin: 20 })).blocks.find(b => b.key === "pack");
    assert(after.done && after.theme === "fork" && after.title === "Tactics: forks" && /errors that cost you most/.test(after.detail), JSON.stringify(after));
    // A merge with another copy of the day keeps what was done.
    const other = Gym.newState(); Gym.completeBlock(other, day, "deck", 30);
    const m = Gym.merge(G, other, day), m2 = Gym.merge(other, G, day);
    assert.strictEqual(m.days[day].blocks.pack, "fork"); assert.strictEqual(m2.days[day].blocks.pack, "fork"); assert.strictEqual(m.days[day].blocks.deck, 1);
    // A mixed run stays a mixed run once done, and an older tick (1) is read as before.
    const H = Gym.newState(); Gym.completeBlock(H, day, "pack", 40, "mixed");
    const mx = Gym.dailyPlan({ ...ctx({ hanging: 20, mate1: 20, fork: 20, pin: 20 }), G: H }).blocks.find(b => b.key === "pack");
    assert(mx.done && mx.title === "Tactics: mixed" && !mx.theme, JSON.stringify(mx));
    const O = Gym.newState(); Gym.completeBlock(O, day, "pack", 40);
    assert.strictEqual(O.days[day].blocks.pack, 1);
    assert(Gym.dailyPlan({ ...ctx({ hanging: 20, mate1: 20, fork: 20, pin: 20 }), G: O }).blocks.find(b => b.key === "pack").done);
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
    assert.strictEqual(Gym.dailyPlan({ ...base, day: "2026-12-10", packThemes: {} }).blocks.some(b => b.key === "pack"), false, "no pack, no pack block");
  });

  await test("daily workout: a finished block stays ticked, an empty one is left out, rotations move on", async () => {
    const themes = { hanging: 50, mate1: 40, fork: 30 }, keys = pl => pl.blocks.map(b => b.key + (b.done ? "*" : "")).join(" ");
    const ctx = (G, day, o) => Object.assign({ day, hasGames: true, due: 0, counts: { punish: 0, leaks: 0, convert: 0 }, focus: [], packThemes: themes, G, endgame: Gym.nextEndgame(G, day) }, o || {});
    // The run that clears the last due position must still find its block ticked afterwards.
    let G = Gym.newState();
    assert.strictEqual(keys(Gym.dailyPlan(ctx(G, "2026-12-09", { due: 7 }))), "vision deck safe pack spar play");
    Gym.completeBlock(G, "2026-12-09", "deck", 30);
    assert.strictEqual(keys(Gym.dailyPlan(ctx(G, "2026-12-09", { due: 0 }))), "vision deck* safe pack spar play");
    // Sunday: the one open won position is won. The block stays, it is not swapped for sparring.
    G = Gym.newState();
    assert.strictEqual(keys(Gym.dailyPlan(ctx(G, "2026-12-13", { counts: { convert: 1 } }))), "vision safe pack convert play");
    Gym.completeBlock(G, "2026-12-13", "convert", 40);
    assert.strictEqual(keys(Gym.dailyPlan(ctx(G, "2026-12-13", { counts: { convert: 0 } }))), "vision safe pack convert* play");
    // Tuesday without games: sparring is done, then games arrive. The finished workout stays finished.
    G = Gym.newState();
    ["vision", "safe", "pack", "spar"].forEach(k => Gym.completeBlock(G, "2026-12-08", k, 10));
    assert(Gym.dailyPlan(ctx(G, "2026-12-08")).complete);
    const later = Gym.dailyPlan(ctx(G, "2026-12-08", { counts: { punish: 9 } }));
    assert.strictEqual(keys(later), "vision* safe* pack* spar* play"); assert(later.complete);
    // Nothing to run (no pack file, no games): the block is not offered.
    G = Gym.newState();
    assert.strictEqual(keys(Gym.dailyPlan(ctx(G, "2026-12-09", { hasGames: false, packThemes: {}, counts: { vision: 0, safe: 0 } }))), "spar play");
    assert.strictEqual(keys(Gym.dailyPlan(ctx(G, "2026-12-09", { hasGames: false, packThemes: {}, counts: { vision: 12, safe: 0 } }))), "vision spar play");
    // The tactics theme steps on each day the block was done, so no theme is tied to a weekday.
    const seen = [];
    for (let w = 0; w < 4; w++) {
      const day = Gym.addDays("2026-12-08", 7 * w), pl = Gym.dailyPlan(ctx(G, day));
      seen.push(pl.blocks.find(b => b.key === "pack").theme);
      assert.deepStrictEqual(Gym.dailyPlan(ctx(G, day)), pl, "same plan all day");
      Gym.completeBlock(G, day, "pack", 40);
      assert.strictEqual(Gym.dailyPlan(ctx(G, day)).blocks.find(b => b.key === "pack").theme, pl.blocks.find(b => b.key === "pack").theme, "finishing it does not rename it");
    }
    assert.deepStrictEqual(seen, ["hanging", "mate1", "fork", "hanging"], "four Tuesdays, three themes in turn");
    // All endings learned: they come round in turn, also for someone who only trains on Mondays.
    G = Gym.newState();
    Gym.ENDGAMES.forEach(e => { G.endgames[e.id] = { tries: 3, wins: 3, streak: 3, best: 9 }; });
    const offered = {};
    for (let w = 0; w < 7; w++) {
      const day = Gym.addDays("2026-12-07", 7 * w), eg = Gym.dailyPlan(ctx(G, day)).blocks.find(b => b.key === "endgame");
      assert(eg, "Monday has the endgame block");
      offered[eg.id] = 1;
      Gym.completeBlock(G, day, "endgame", 40);
    }
    assert.strictEqual(Object.keys(offered).length, Gym.ENDGAMES.length, "every ending is offered again: " + Object.keys(offered));
    assert.strictEqual(Gym.blockDays(G, "endgame", "2026-12-14"), 1); assert.strictEqual(Gym.blockDays(G, "endgame", "2026-12-07"), 0);
  });

  await test("daily workout: a card promises what its run holds", async () => {
    const G = Gym.newState(), plan = n => Gym.dailyPlan({ day: "2026-12-08", hasGames: true, due: 0, counts: { punish: n, leaks: 3 }, focus: [], packThemes: {}, G, endgame: null }).blocks.find(b => b.key === "punish");
    assert.strictEqual(Gym.weekday("2026-12-08"), 2, "a punish day");
    assert.strictEqual(plan(5).count, 5); assert(/Five of them\./.test(plan(5).detail), plan(5).detail);
    assert.strictEqual(plan(4).count, 4); assert(/Four of them\./.test(plan(4).detail));
    assert.strictEqual(plan(40).count, 6); assert(/Six of them\./.test(plan(40).detail));
    const leak = Gym.dailyPlan({ day: "2026-12-06", hasGames: true, due: 0, counts: { leaks: 3 }, focus: [], packThemes: {}, G, endgame: null }).blocks.find(b => b.key === "leaks");
    assert(leak && !/keep/.test(leak.detail), "a slip made once is not something the player 'keeps' doing: " + (leak && leak.detail));
  });

  await test("daily workout: a theme with nothing left to ask gives way to another, then to a mixed set", async () => {
    const recs = [];
    for (let i = 0; i < 24; i++) recs.push({ ...FORK, id: "f" + i }, { ...MATE, id: "m" + i });
    const pack = Gym.splitPack(recs.concat([{ id: "b1", k: "b", pre: SOUND.pre, mv: "e1e5", x: "x" }])), today = 100;
    assert.strictEqual(pack.bad.length, 1, "a bad capture is its own kind of record, not a puzzle");
    assert.deepStrictEqual(Gym.packLeft(pack, {}, today), { fork: 24, mate1: 24 });
    const srs = {};
    for (let i = 0; i < 22; i++) srs["f" + i] = { box: 2, due: today + 5, seen: 1 };
    srs.f23 = { box: 0, due: today, seen: 1 };   // missed yesterday: due again, so it still counts
    assert.deepStrictEqual(Gym.packLeft(pack, srs, today), { fork: 2, mate1: 24 });
    const G = Gym.newState(), ctx = left => ({ day: "2026-12-09", hasGames: false, due: 0, counts: {}, focus: [], packThemes: pack.themes, packLeft: left, G, endgame: null });
    const block = left => Gym.dailyPlan(ctx(left)).blocks.find(b => b.key === "pack");
    assert.strictEqual(block(Gym.packLeft(pack, {}, today)).theme, "mate1", "the rotation starts with the first theme that has enough");
    assert.strictEqual(block(Gym.packLeft(pack, srs, today)).theme, "mate1");
    for (let i = 0; i < 22; i++) srs["m" + i] = { box: 2, due: today + 5, seen: 1 };
    const mixed = block(Gym.packLeft(pack, srs, today));
    assert(mixed && !mixed.theme && mixed.title === "Tactics: mixed", "two forks and two mates left: one mixed run, not a theme run of repeats");
    for (let i = 22; i < 24; i++) { srs["m" + i] = { box: 2, due: today + 5, seen: 1 }; srs["f" + i] = { box: 2, due: today + 5, seen: 1 }; }
    assert.strictEqual(block(Gym.packLeft(pack, srs, today)), undefined, "nothing left to ask today: no tactics block");
    assert.strictEqual(block(undefined).theme, "mate1", "without the counts the plan is what it was");
    // A position repeated before it was due earns a little xp and says nothing about the skill.
    Gym.logAttempt(G, "2026-12-09", "pack", true);
    Gym.logAttempt(G, "2026-12-09", "pack", false, 1, true);
    Gym.logAttempt(G, "2026-12-09", "pack", true, 2, true);
    assert.deepStrictEqual(Gym.skillAcc(G, "pack"), { n: 1, recent: 1, pct: 100 });
    assert.strictEqual(G.days["2026-12-09"].n, 3); assert.strictEqual(G.xp, 13);
  });

  await test("daily workout: reviews that are due do not hold the theme, and a missed puzzle rides along", async () => {
    // From a review of the app: with hung pieces as the focus, the misses and the 1/3/7/16/35-day reviews kept four
    // puzzles of that theme due every day. The plan took "something is left to ask" as its test, so it was "free
    // material" for ever: no new puzzle after day 16 and 492 of 582 never shown.
    const recs = [];
    for (let i = 0; i < 24; i++) recs.push({ ...FORK, id: "f" + i, t: "hanging" }, { ...MATE, id: "m" + i }, { ...FORK, id: "k" + i });
    const pack = Gym.splitPack(recs), today = 100, srs = {};
    for (let i = 0; i < 24; i++) srs["f" + i] = i < 6 ? { box: 0, due: today, seen: 2 } : { box: 2, due: today + 5, seen: 1 };   // all met, six missed and due
    const G = Gym.newState(), plan = focus => Gym.dailyPlan({ day: "2026-12-09", hasGames: true, due: 0, counts: {}, focus, packThemes: pack.themes,
      packLeft: Gym.packLeft(pack, srs, today), packFresh: Gym.packFresh(pack, srs), G, endgame: null }).blocks.find(b => b.key === "pack");
    assert.deepStrictEqual(Gym.packFresh(pack, srs), { mate1: 24, fork: 24 });
    assert.strictEqual(Gym.packLeft(pack, srs, today).hanging, 6);
    const b = plan(["hung_piece_ignored"]);
    assert.strictEqual(b.theme, "mate1", "the focus theme has nothing new: the rotation goes on with a theme that has");
    assert(!/errors that cost you most/.test(b.detail), "and the card does not claim it was chosen for the player's errors: " + b.detail);
    assert.strictEqual(plan(["hung_piece_ignored", "allowed_tactic"]).theme, "fork", "another focus theme with new puzzles comes first");
    // The misses are not forgotten: up to a third of the run, whatever its theme, in the workout.
    const run = Gym.pickPack(pack, { themes: ["mate1"], rating: 900, n: 8, srs, today, seed: "s", guests: true });
    const back = run.filter(p => /^f/.test(p.id));
    assert.strictEqual(run.length, 8); assert.strictEqual(back.length, 3, "three of the six missed ones sit in");
    assert(back.every(p => /^You missed this one last time\. /.test(p.context)), back[0].context);
    assert(run.filter(p => /^m/.test(p.id)).every(p => !/missed/.test(p.context)));
    // A set the player picked on the Train tab stays what they picked.
    assert(Gym.pickPack(pack, { themes: ["mate1"], rating: 900, n: 8, srs, today, seed: "s" }).every(p => /^m/.test(p.id)));
    // Everything met: the theme with reviews due is better than no tactics at all.
    for (let i = 0; i < 24; i++) { srs["m" + i] = { box: 3, due: today + 9, seen: 1 }; srs["k" + i] = { box: 3, due: today + 9, seen: 1 }; }
    assert.strictEqual(plan(["hung_piece_ignored"]).theme, "hanging");
    // Three new ones in each of two themes: too few for a themed run, enough for a mixed one of new puzzles.
    for (let i = 0; i < 3; i++) { delete srs["m" + i]; delete srs["k" + i]; }
    const mixed = plan(["hung_piece_ignored"]);
    assert(mixed && !mixed.theme && mixed.title === "Tactics: mixed", JSON.stringify(mixed));
  });

  await test("two copies of the training state merge without losing what either recorded", async () => {
    // Monday on the laptop; Tuesday morning on the phone; Tuesday evening in the laptop tab that never reloaded.
    const mon = Gym.newState();
    for (let i = 0; i < 6; i++) Gym.logAttempt(mon, "2026-12-07", "vision", i < 5);
    Gym.completeBlock(mon, "2026-12-07", "vision", 20); mon.updated = 1;
    const phone = JSON.parse(JSON.stringify(mon));
    for (let i = 0; i < 6; i++) Gym.logAttempt(phone, "2026-12-08", "vision", true);
    Gym.completeBlock(phone, "2026-12-08", "vision", 20); Gym.completeBlock(phone, "2026-12-08", "play", 20);
    phone.rating = 940; phone.rated = 3; phone.endgames.krk = { tries: 2, wins: 2, streak: 2, best: 11 }; phone.spar.push({ d: "2026-12-08", t: 5, lv: 1, c: "w", r: "win", n: 30, stops: 1, found: 1 }); phone.updated = 2;
    const laptop = JSON.parse(JSON.stringify(mon));
    Gym.completeBlock(laptop, "2026-12-08", "play", 20); laptop.updated = 3;
    const m = Gym.merge(laptop, phone, "2026-12-08");
    assert.deepStrictEqual(Object.keys(m.days["2026-12-08"].blocks).sort(), ["play", "vision"]);
    assert.strictEqual(m.days["2026-12-08"].n, 6); assert.strictEqual(m.xp, phone.xp, "the stale tab's write costs nothing: " + m.xp + " vs " + phone.xp);
    assert.strictEqual(m.rating, 940); assert.strictEqual(m.rated, 3); assert.strictEqual(m.endgames.krk.streak, 2); assert.strictEqual(m.spar.length, 1);
    assert.strictEqual(m.skills.vision.n, 12); assert.strictEqual(m.updated, 3);
    assert.deepStrictEqual(Gym.merge(phone, laptop, "2026-12-08"), Object.assign({}, m), "the order of the two copies does not matter");
    assert.deepStrictEqual(Gym.merge(m, phone, "2026-12-08"), m, "merging again changes nothing");
    assert.deepStrictEqual(Gym.merge(m, laptop, "2026-12-08"), m);
    // Days only one device knows about add up; a copy merged with nothing is itself.
    const a = Gym.newState(), b = Gym.newState();
    Gym.addXp(a, "2026-12-01", 50); Gym.addXp(b, "2026-12-02", 30);
    assert.strictEqual(Gym.merge(a, b, "2026-12-08").xp, 80);
    assert.deepStrictEqual(Gym.merge(m, null, "2026-12-08"), m); assert.deepStrictEqual(Gym.merge(undefined, m, "2026-12-08"), m);
    // A day that has aged out of one copy is not counted a second time when a stale copy still has it.
    const old = Gym.newState(); Gym.addXp(old, "2025-01-01", 70); Gym.addXp(old, "2026-12-01", 10);
    const cur = JSON.parse(JSON.stringify(old)); Gym.prune(cur, "2026-12-08"); Gym.addXp(cur, "2026-12-08", 5);
    assert.strictEqual(Gym.merge(cur, old, "2026-12-08").xp, 85);
    assert.strictEqual(Gym.merge(Gym.merge(cur, old, "2026-12-08"), old, "2026-12-08").xp, 85);
    assert.strictEqual(laptop.days["2026-12-08"].blocks.vision, undefined, "the inputs are left alone");

    // From a review of the app. Two devices, the same day, a different block on each, and they had not met in between
    // (one was offline): both blocks count. The larger counter alone gave 120 XP and 8 answers for 230 and 16.
    const base = Gym.newState(); Gym.completeBlock(base, "2026-12-07", "vision", 20);
    const ph = JSON.parse(JSON.stringify(base)), lp = JSON.parse(JSON.stringify(base));
    for (let i = 0; i < 8; i++) Gym.logAttempt(ph, "2026-12-08", "safe", true);
    Gym.completeBlock(ph, "2026-12-08", "safe", 30);
    for (let i = 0; i < 8; i++) Gym.logAttempt(lp, "2026-12-08", "pack", true);
    Gym.completeBlock(lp, "2026-12-08", "pack", 40);
    const both = Gym.merge(ph, lp, "2026-12-08"), day = both.days["2026-12-08"];
    assert.strictEqual(day.xp, 110 + 120); assert.strictEqual(day.n, 16); assert.strictEqual(day.ok, 16); assert.strictEqual(both.xp, 20 + 230);
    assert.deepStrictEqual(Gym.merge(lp, ph, "2026-12-08"), both); assert.deepStrictEqual(Gym.merge(both, ph, "2026-12-08"), both); assert.deepStrictEqual(Gym.merge(both, both, "2026-12-08"), both);
    // A third device that only saw the phone's copy and then repeated the phone's block: nothing is counted twice, in any order.
    const third = JSON.parse(JSON.stringify(ph));
    Gym.logAttempt(third, "2026-12-08", "safe", false);
    const all = Gym.merge(Gym.merge(ph, lp, "2026-12-08"), third, "2026-12-08");
    assert.strictEqual(all.days["2026-12-08"].xp, 233); assert.strictEqual(all.days["2026-12-08"].n, 17);
    assert.deepStrictEqual(Gym.merge(ph, Gym.merge(lp, third, "2026-12-08"), "2026-12-08"), all, "the order of merging does not matter");
    // A day stored before the parts were kept: the same points may be in both copies, so the larger total stands
    // and only what the parts prove is added. Never more than was earned (100 + 110 + 120).
    const oldDay = () => { const g = Gym.newState(); g.days["2026-12-08"] = { xp: 100, n: 10, ok: 9, sec: 0, blocks: { vision: 1 } }; g.xp = 100; return g; };
    const o1 = oldDay(), o2 = oldDay();
    for (let i = 0; i < 8; i++) Gym.logAttempt(o1, "2026-12-08", "safe", true);
    Gym.completeBlock(o1, "2026-12-08", "safe", 30);
    for (let i = 0; i < 8; i++) Gym.logAttempt(o2, "2026-12-08", "pack", true);
    Gym.completeBlock(o2, "2026-12-08", "pack", 40);
    const om = Gym.merge(o1, o2, "2026-12-08");
    assert(om.days["2026-12-08"].xp >= 230 && om.days["2026-12-08"].xp <= 330, "between the larger copy and the truth: " + om.days["2026-12-08"].xp);
    assert.strictEqual(om.xp, om.days["2026-12-08"].xp); assert.deepStrictEqual(Gym.merge(om, o1, "2026-12-08"), om);
    assert.strictEqual(Gym.merge(oldDay(), oldDay(), "2026-12-08").xp, 100, "the same old day twice is itself");

    // A win is never taken back. Won on the laptop, tried twice without winning on the phone: it is won.
    const c1 = Gym.newState(), c2 = Gym.newState();
    c1.convert.spot = { tries: 2, won: 0 }; c1.updated = 5; c2.convert.spot = { tries: 1, won: 1 }; c2.updated = 4;
    assert.deepStrictEqual(Gym.merge(c1, c2, "2026-12-08").convert.spot, { tries: 2, won: 1 });
    assert.deepStrictEqual(Gym.merge(c2, c1, "2026-12-08").convert.spot, { tries: 2, won: 1 });
    // An ending learned on the phone, against an older copy with more tries and no streak.
    const e1 = Gym.newState(), e2 = Gym.newState();
    for (let i = 0; i < 3; i++) Gym.recordEndgame(e1, "kqk", true, true, 9 - i);
    for (let i = 0; i < 4; i++) Gym.recordEndgame(e2, "kqk", i < 2, false, 12);
    assert(Gym.endgameMastered(e1, "kqk") && !Gym.endgameMastered(e2, "kqk"));
    const em = Gym.merge(e1, e2, "2026-12-08");
    assert(Gym.endgameMastered(em, "kqk"), "learned on one device is learned: " + JSON.stringify(em.endgames.kqk));
    assert.strictEqual(em.endgames.kqk.tries, 4); assert.strictEqual(em.endgames.kqk.wins, 3); assert.strictEqual(em.endgames.kqk.best, 7);
    assert.deepStrictEqual(Gym.merge(e2, e1, "2026-12-08"), em);
    // Practising a learned ending again with a hint does not unlearn it, and the workout moves on to the next one.
    Gym.recordEndgame(e1, "kqk", true, false, 8);
    assert.strictEqual(e1.endgames.kqk.streak, 0); assert(Gym.endgameMastered(e1, "kqk"), "still learned after a win with a hint");
    assert.notStrictEqual(Gym.nextEndgame(e1, "2026-12-08").id, "kqk");
    // What a round of "safe or blunder?" showed is remembered on both devices, the later day for each item.
    const s1 = Gym.newState(), s2 = Gym.newState();
    Gym.noteShown(s1, "2026-12-01", "sf-a"); Gym.noteShown(s1, "2026-12-07", "sf-b"); Gym.noteShown(s2, "2026-12-08", "sf-a"); Gym.noteShown(s2, "2026-10-01", "sf-old");
    const sm = Gym.merge(s1, s2, "2026-12-08");
    assert.deepStrictEqual(Object.keys(Gym.recentShown(sm, "2026-12-08")).sort(), ["sf-a", "sf-b"]);
    assert.strictEqual(sm.shown["sf-old"], undefined, "what was shown long ago is dropped");
    assert.deepStrictEqual(Object.keys(Gym.recentShown(sm, "2026-12-14")), ["sf-a"], "a week on, an item may come back");
  });

  await test("chess.com archive: newest standard games that are not known yet", async () => {
    const g = (n, end, extra) => Object.assign({ url: "https://www.chess.com/game/live/" + n, pgn: "[Event \"Live Chess\"]\n[Link \"https://www.chess.com/game/live/" + n + "\"]\n\n1. e4 e5 *", end_time: end, rules: "chess", time_class: "rapid" }, extra || {});
    const months = [{ games: [g(1, 100), g(2, 200), g(3, 300, { rules: "chess960" })] }, { games: [g(4, 400), g(5, 500), { url: "x", end_time: 600 }] }];
    const r = Gym.chesscomPick(months, 2, { "cc-5": 1 });
    assert.strictEqual(r.count, 1); assert.strictEqual(r.skipped, 1); assert.strictEqual(r.total, 4); assert.strictEqual(r.full, true);
    assert.deepStrictEqual(Core.readGames(r.pgn).map(Core.gameId), ["cc-4"], "the newest two, less the one already here: never older games to make up the number");
    assert.deepStrictEqual(Core.readGames(Gym.chesscomPick(months, 3, {}).pgn).map(Core.gameId), ["cc-5", "cc-4", "cc-2"]);
    const none = Gym.chesscomPick(months, 2, { "cc-5": 1, "cc-4": 1 });
    assert.strictEqual(none.count, 0); assert.strictEqual(none.pgn, ""); assert.strictEqual(none.full, true, "nothing new is an answer, not a reason to fetch older months");
    assert.strictEqual(Gym.chesscomPick(months, 9, {}).full, false);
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

  // What the pack's explanations claim is checked here on the board, with nothing taken from the miner:
  // the material, the pieces taken along a line, and the words for them.
  const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }, MAN = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen" }, ORDER = "pnbrq";
  const material = (ch, side) => ch.board().reduce((sum, row) => sum + row.reduce((s, c) => s + (c ? (c.color === side ? 1 : -1) * VAL[c.type] : 0), 0), 0);
  const men = list => Array.from(new Set(list)).sort((a, b) => VAL[b] - VAL[a] || ORDER.indexOf(a) - ORDER.indexOf(b))
    .map(t => { const n = list.filter(x => x === t).length; return n === 1 ? "a " + MAN[t] : (n === 2 ? "two " : "three ") + MAN[t] + "s"; }).join(" and ");
  // Play a line (SAN or UCI) from a position: the material it nets for `side`, what each side took (like for like left out), and the end position.
  function follow(fen, moves, side) {
    const ch = Core._.board(fen), start = material(ch, side), took = [], lost = [];
    let promoted = false;
    for (const m of moves) {
      const mv = /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m) ? ch.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }) : ch.move(m);
      if (!mv) return null;
      if (mv.captured) (mv.color === side ? took : lost).push(mv.captured);
      if (mv.promotion) promoted = true;
    }
    took.slice().forEach(t => { const i = lost.indexOf(t); if (i >= 0) { lost.splice(i, 1); took.splice(took.indexOf(t), 1); } });
    const tangled = l => l.length > 3 || new Set(l).size > 2;
    return { gain: material(ch, side) - start, took, lost, promoted, end: ch,
      words: (a, b) => (promoted || !a.length || tangled(a) || tangled(b) ? "material" : men(a) + (b.length ? " for " + men(b) : "")) };
  }
  // "…: 23...Rxd1+ 24. Kc2 Rxf3." -> ["Rxd1+", "Kc2", "Rxf3"]
  const printedLine = text => text.replace(/ A back-rank mate\.$/, "").replace(/ Taking back does not help: .*$/, "").replace(/\.$/, "").split(": ").pop().split(/\s+/).map(t => t.replace(/^\d+\.(\.\.)?/, "")).filter(Boolean);
  // The mate taught as "back rank": king on its own first rank, a rook or queen checking along it, its own men on every square in front of it.
  function backRank(ch) {
    const loser = ch.turn(), rows = ch.board(), r = loser === "w" ? 7 : 0, f = rows[r].findIndex(c => c && c.type === "k" && c.color === loser);
    if (f < 0) return false;
    const along = step => { for (let x = f + step; x >= 0 && x < 8; x += step) { const c = rows[r][x]; if (c) return c.color !== loser && (c.type === "r" || c.type === "q"); } return false; };
    if (!along(1) && !along(-1)) return false;
    for (let x = Math.max(0, f - 1); x <= Math.min(7, f + 1); x++) { const c = rows[loser === "w" ? 6 : 1][x]; if (!c || c.color !== loser) return false; }
    return true;
  }

  if (fs.existsSync(PACK_FILE)) {
    const recs = JSON.parse(fs.readFileSync(PACK_FILE, "utf8")), pack = Gym.splitPack(recs);
    await test("the shipped pack: every line is legal and ends as its theme says", async () => {
      const ids = {};
      assert(pack.puzzles.length >= 100, "pack has " + pack.puzzles.length + " puzzles");
      assert(pack.safe.length >= 40, "pack has " + pack.safe.length + " sound moves");
      assert(pack.bad.length >= 40, "pack has " + pack.bad.length + " bad captures");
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
      for (const r of pack.bad) { const it = Gym.hydrateSafe({ rec: r, answer: "blunder" }); assert(it && it.mv_san && it.refutation.length, "bad capture " + r.id + " is not legal"); }
    });

    await test("the shipped pack: what an explanation says is won can be counted on the line it prints", async () => {
      for (const r of pack.puzzles) {
        // A piece that is simply taken needs no line: the move is the whole story.
        const p = Gym.packPuzzle(r), san = r.t === "hanging" && !r.x.includes(" Line: ") ? p.line_san.slice(0, 1) : printedLine(r.x);
        assert(!/points? of material|\bpoints?\b/.test(r.x), r.id + ": material is said in pieces, not points: " + r.x);
        assert.deepStrictEqual(san.slice(0, p.line_san.length), p.line_san, r.id + ": the printed line starts with the line that is played");
        const f = follow(p.fen, san, p.side);
        assert(f, r.id + ": the printed line is not legal: " + r.x);
        if (r.t.startsWith("mate")) {
          assert(f.end.in_checkmate() && san.length === r.sol.length, r.id + ": the printed line is the mate");
          if (/back-rank/.test(r.x)) assert(backRank(f.end), r.id + ": called a back-rank mate, but it is not the textbook one");
          continue;
        }
        assert(f.gain >= 2, r.id + ": the printed line ends only " + f.gain + " up: " + r.x);
        assert(r.x.includes(" wins " + f.words(f.took, f.lost)), r.id + ": the line wins " + f.words(f.took, f.lost) + ", the text says: " + r.x);
        // A line that ends with the winning piece where it can be taken says why taking it fails, and that line
        // is counted too: from the puzzle position, through the printed line and the recapture.
        const back = / Taking back does not help: (.*) wins (.*) in all\.$/.exec(r.x);
        const lastTo = (() => { const ch = Core._.board(p.fen); let mv = null; san.forEach(x => { mv = ch.move(x); }); return mv; })();
        if (lastTo && lastTo.color === p.side && f.end.turn() !== p.side) {
          // Only a recapture that takes back what the line claims: a pawn that took a queen has still won it.
          const grab = f.end.moves({ verbose: true }).some(m => m.to === lastTo.to && m.captured && Core._.see(f.end, m) > 0 && f.gain - Core._.see(f.end, m) < 2);
          assert(!grab || back, r.id + ": the printed line leaves its last piece to be taken, and the text does not say why that fails: " + r.x);
        }
        if (back) {
          const more = back[1].split(/\s+/).map(t => t.replace(/^\d+\.(\.\.)?/, "")).filter(Boolean), g = follow(p.fen, san.concat(more), p.side);
          assert(g, r.id + ": the line after taking back is not legal: " + r.x);
          assert(g.gain >= f.gain, r.id + ": taking back loses less than the printed line: " + r.x);
          assert.strictEqual(back[2], g.words(g.took, g.lost), r.id + ": what taking back loses in all");
        }
      }
      for (const r of pack.safe) {
        const f = follow(r.pre, [r.mv].concat(r.re), Core._.turnOf(r.pre));
        assert(f && r.re.length >= 1, r.id + ": the reply line is not legal");
        assert(f.gain >= 0, r.id + ": a 'sound' move whose own line ends " + f.gain + " down");
        assert.strictEqual(!!r.c, !!follow(r.pre, [r.mv], Core._.turnOf(r.pre)).took.length, r.id + ": capture flag");
      }
      for (const r of pack.bad) {
        const me = Core._.turnOf(r.pre), f = follow(r.pre, [r.mv].concat(r.re), me);
        assert(f && r.re.length >= 1, r.id + ": the reply line is not legal");
        assert(follow(r.pre, [r.mv], me).took.length === 1, r.id + ": a bad capture is a capture");
        assert(f.gain <= -2, r.id + ": a 'losing' capture whose own line ends " + f.gain);
        assert(r.x.includes((me === "w" ? "White" : "Black") + " has lost " + f.words(f.lost, f.took) + "."), r.id + ": the line loses " + f.words(f.lost, f.took) + ", the text says: " + r.x);
      }
    });

    await test("the shipped pack: no rule of thumb answers 'safe or blunder' without a look at the board", async () => {
      // The captures as the drill deals them: as many sound as losing ones. A losing capture is a bad-capture
      // record or the losing move of a puzzle.
      const cap = (pre, mv) => {
        const ch = Core._.board(pre), me = ch.turn(), behind = material(ch, me) < 0, m = ch.move({ from: mv.slice(0, 2), to: mv.slice(2, 4), promotion: mv[4] });
        return { behind, down: m.piece !== "k" && VAL[m.piece] > VAL[m.captured] };
      };
      const sound = pack.safe.filter(r => r.c).map(r => cap(r.pre, r.mv));
      const losing = pack.bad.map(r => cap(r.pre, r.mv)).concat(pack.puzzles.filter(r => r.lc).map(r => cap(r.pre, r.last)));
      const share = (list, f) => list.filter(f).length / list.length, pct = x => Math.round(x * 100) + "%";
      assert(sound.length >= 40 && losing.length >= 40, sound.length + " sound and " + losing.length + " losing captures");
      // "I am behind on material, so taking back is safe." True of most captures in real games.
      const r1 = (share(sound, c => c.behind) + share(losing, c => !c.behind)) / 2;
      assert(r1 > 0.38 && r1 < 0.62, "'behind, so the capture is safe' is right " + pct(r1) + " of the time");
      // "A bigger piece takes a smaller one, so it loses." True of nearly every losing capture, so it can only be
      // kept from deciding the drill by sound captures of the same kind: the player has to count the defenders.
      const r2 = (share(sound, c => !c.down) + share(losing, c => c.down)) / 2;
      assert(share(sound, c => c.down) >= 0.4, "only " + pct(share(sound, c => c.down)) + " of the sound captures take a smaller piece with a bigger one");
      assert(r2 < 0.78, "'a bigger piece takes a smaller one, so it loses' is right " + pct(r2) + " of the time");
      assert(pack.safe.filter(r => !r.c).length >= 40 && pack.puzzles.filter(r => !r.lc).length >= 40, "quiet moves on both sides");
      // Every set the daily workout rotates through has enough puzzles to be offered.
      Gym.PACK_ROTATION.forEach(t => assert((pack.themes[t] || 0) >= Gym.MIN_THEME, "theme " + t + " has " + (pack.themes[t] || 0) + " puzzles"));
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

  await test("safety net: a piece given away is stopped even when the game is already lopsided", async () => {
    const after = (fen, uci) => { const ch = Core._.board(fen); ch.move({ from: uci.slice(0, 2), to: uci.slice(2, 4) }); return ch.fen(); };
    const both = async (fen, uci) => [(await engine.analyse(fen, DEPTH, 1))[0], (await engine.analyse(after(fen, uci), DEPTH, 1))[0]];
    // A queen up, White puts a rook where it is taken for nothing: about seven points of winning chances, and a rook.
    const up = "r4rk1/ppp2ppp/2n5/8/8/2N5/PPPQ1PPP/R3R1K1 w - - 0 20", [b1, a1] = await both(up, "e1e8");
    const chances = Gym.judge(b1, a1, "e1e8", "w"), j1 = Gym.judge(b1, a1, "e1e8", "w", up);
    assert(chances.loss < 18 && !chances.stop, "by winning chances alone this is no blunder: " + chances.loss);
    assert(j1.stop && j1.gave >= 5, "the rook is given away: " + JSON.stringify(j1));
    const x1 = Gym.explain(up, "e1e8", b1, a1, S);
    assert(x1 && /rook/.test(x1.text), "and the explanation names it: " + (x1 && x1.text));
    // Two pawns down already, Black gives a knight away as well.
    const down = "2krr3/ppp3bp/2n3p1/3n1p2/7P/P3PN2/RP2BP1P/1NB1K1R1 b - - 0 14", [b2, a2] = await both(down, "d5c3");
    assert(Gym.judge(b2, a2, "d5c3", "b", down).stop, "a knight given away when already worse");
    // Not a give-away: the engine's own move, and an even trade of queens.
    assert(!Gym.judge(b1, b1, b1.pv[0], "w", up).gave, "the best move gives nothing away");
    const trade = "r4rk1/ppp2ppp/2n5/3q4/8/2N5/PPPQ1PPP/R3R1K1 w - - 0 20", [b3, a3] = await both(trade, "d2d5");
    assert(!Gym.judge(b3, a3, "d2d5", "w", trade).gave, "a trade is not a give-away");
    // A game that is decided either way is left alone, as before.
    assert(!Gym.judge({ cp: 1500, mate: null, pv: ["a1a2"] }, { cp: 1000, mate: null, pv: ["h8h7"] }, "e1e8", "w", up).stop, "still far ahead afterwards: no stop");
  });

  await test("safety net: behind already, a mate walked into and a piece simply taken are still stopped", async () => {
    const after = (fen, uci) => { const ch = Core._.board(fen); ch.move({ from: uci.slice(0, 2), to: uci.slice(2, 4) }); return ch.fen(); };
    const both = async (fen, uci, d) => [(await engine.analyse(fen, d || DEPTH, 1))[0], (await engine.analyse(after(fen, uci), d || DEPTH, 1))[0]];
    // A rook down, the queen leaves the back rank and Re1 is mate. Few winning chances were left to lose; the game is.
    const mate = "q3r1k1/pp3ppp/2p5/8/8/8/PP3PPP/3Q2K1 w - - 0 1", [b1, a1] = await both(mate, "d1d5");
    const j1 = Gym.judge(b1, a1, "d1d5", "w", mate);
    assert(j1.loss < 18 && j1.win_before > 8, "not a blunder by winning chances: " + JSON.stringify(j1));
    assert(j1.stop && j1.mated === 1, JSON.stringify(j1));
    const x1 = Gym.explain(mate, "d1d5", b1, a1, S);
    assert(x1.theme === "allowed_mate" && x1.text.includes("Re1#"), x1.text);
    // Already being mated before the move: nothing new to stop for.
    assert(!Gym.judge({ cp: null, mate: -4, pv: ["g1h1"] }, { cp: null, mate: -2, pv: ["e8e1"] }, "d1d5", "w", mate).stop);
    // A bishop put where a pawn takes it, in a game that is going badly anyway. A first reading that sees next to
    // nothing in it is still sent for the second look by the board, and the second look stops it.
    const piece = "1r2r1k1/3bq2p/p1p3pP/3p1pP1/4pP2/P3Q3/1PP1B3/2K3R1 w - - 0 30";
    const shallow = Gym.judge({ cp: -380, mate: null, pv: ["e3d4"] }, { cp: -410, mate: null, pv: ["d5c4"] }, "e2c4", "w", piece);
    assert(!shallow.stop && shallow.look, JSON.stringify(shallow));
    const [b2, a2] = await both(piece, "e2c4", DEPTH + 3), j2 = Gym.judge(b2, a2, "e2c4", "w", piece);
    assert(j2.stop && j2.gave >= 3 && !j2.look, JSON.stringify(j2));
    const x2 = Gym.explain(piece, "e2c4", b2, a2, S);
    assert(x2.theme === "hung_piece_moved" && x2.text.includes("bishop on c4"), x2.text);
    // The browser's engine prices that bishop at under a pawn here: its scores flatten in a position this far gone
    // (these are its readings at depth 13). The line still loses the piece and the score still drops: a stop.
    const flatB = { cp: -450, mate: null, pv: ["g1d1", "d7e6", "e3c3", "b8d8"] }, flatA = { cp: -537, mate: null, pv: ["d5c4", "e3c3", "d7e6", "g1d1", "e6d5", "c1d2", "e4e3", "d2e2"] };
    const j2b = Gym.judge(flatB, flatA, "e2c4", "w", piece);
    assert(j2b.stop && j2b.gave >= 3 && j2b.loss < 10, JSON.stringify(j2b));
    // The same line with a score that hardly moves is a sacrifice the engine believes in, or noise: no stop.
    assert(!Gym.judge(flatB, Object.assign({}, flatA, { cp: -490 }), "e2c4", "w", piece).stop, "40 points is not enough anywhere");
    // Near level the full pawn and a half is still asked for: a piece on the line and 100 points is not a stop.
    const level = "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 0 7";
    const jl = Gym.judge({ cp: 26, mate: null, pv: ["c3a4"] }, { cp: -74, mate: null, pv: ["b7a6"] }, "c4a6", "w", level);
    assert(!jl.stop && !jl.gave && jl.look, JSON.stringify(jl));
    assert(Gym.judge({ cp: 26, mate: null, pv: ["c3a4"] }, { cp: -430, mate: null, pv: ["b7a6"] }, "c4a6", "w", level).stop);
    // The engine's check before the capture changes nothing: the knight on a5 is lost all the same.
    const knight = "R7/6k1/5p2/3p2p1/p1nN2P1/P1nBP3/5PK1/8 b - - 0 37", [b3, a3] = await both(knight, "c4a5", DEPTH + 3);
    assert(Gym.judge({ cp: 585, mate: null, pv: ["c4b2"] }, { cp: 640, mate: null, pv: ["d4f5"] }, "c4a5", "b", knight).look, "the board asks, whatever the reply");
    assert(Gym.judge(b3, a3, "c4a5", "b", knight).stop, "and the deeper reading stops it");
    // The look is a question, not a verdict: a queen left to be taken that mates (Qe8+ Rxe8 Rxe8#) is not stopped.
    const sac = "r5k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1", aSac = (await engine.analyse(after(sac, "e2e8"), DEPTH, 1))[0];
    const j4 = Gym.judge({ cp: null, mate: 2, pv: ["e2e7"] }, aSac, "e2e8", "w", sac);
    assert(j4.look && !j4.stop && !j4.gave, JSON.stringify(j4));
    // Nothing left where it can be taken: no look, no second search.
    const [b5, a5] = await both(piece, "c1b1");
    assert(!Gym.judge(b5, a5, "c1b1", "w", piece).look);
  });

  await test("safety net: the reply that takes a piece decides, and the end of a long shallow line does not", () => {
    // Readings of the browser's engine, stored from a review (levels 1 and 3). The reply takes the piece the move put
    // where it is taken; the rest of the line picks up a pawn the best line picks up too, so its count is only -2.
    const be3 = "r1b1q1k1/1p1n1p2/p1p2bp1/P2P3p/8/1N3P2/1PP3PP/R1B2B1K w - - 0 21";
    let j = Gym.judge({ cp: -499, mate: null, pv: ["c1d2", "f6g7", "d5c6", "d7f8", "c6b7", "c8b7", "a1e1", "e8d8"] },
      { cp: -743, mate: null, pv: ["e8e3", "g2g4", "h5h4", "g4g5", "f6g7", "d5c6", "d7e5", "c6b7", "c8b7", "f1g2", "e3g5"] }, "c1e3", "w", be3);
    assert(j.stop && j.gave === 3, "21.Be3 Qxe3: " + JSON.stringify(j));
    const bb6 = "5rk1/ppp1bp2/6p1/3r4/1n2p3/4B2N/PPP1QPPP/4KB1R w K - 2 16";
    j = Gym.judge({ cp: 489, mate: null, pv: ["a2a3", "b4c6", "h3f4", "f8d8", "f4d5", "d8d5", "h2h4", "c6d4", "e3d4", "d5d4", "c2c3"] },
      { cp: 280, mate: null, pv: ["a7b6", "a2a3", "b4c6", "h3f4", "d5a5", "c2c3", "g6g5", "f4h5", "f8d8", "e2c2", "c6e5", "f1e2", "e5d3", "e2d3", "e4d3", "c2b3"] }, "e3b6", "w", bb6);
    assert(j.stop && j.gave === 3, "16.Bb6 axb6, winning: " + JSON.stringify(j));
    const bc5 = "r1b5/1p1nbp1k/p1p3p1/P6p/5P2/1N2B3/1qP3PP/3R1B1K w - - 2 27";
    j = Gym.judge({ cp: -504, mate: null, pv: ["f1d3", "d7f6", "d1e1", "b2a3", "e3c1", "a3d6", "c1d2", "c8e6", "e1e6", "d6e6"] },
      { cp: -765, mate: null, pv: ["d7c5", "d1e1", "b2c2", "e1e7", "c2b3", "e7e8", "h7g7", "h2h3", "b3b4", "f4f5", "c8f5", "e8a8", "b4a5"] }, "e3c5", "w", bc5);
    assert(j.stop && j.gave >= 3, "27.Bc5 Nxc5: " + JSON.stringify(j));
    // The reply takes a bishop, and the line takes one straight back (23.Re1 Kxh6 ... fxe5): nothing was given.
    j = Gym.judge({ cp: -434, mate: null, pv: ["h6d2", "e5d6", "a1d1", "b7b5", "d2c3", "e8e7", "d1e1", "e7d8", "e1d1"] },
      { cp: -508, mate: null, pv: ["h7h6", "f3f4", "e8h8", "f4e5", "c6c5", "h1g1", "d7e5", "b3c5", "e5f3", "g2f3", "h8d4", "g1h1", "d4c5"] },
      "a1e1", "w", "r1b1q3/1p1n1p1k/p1pP2pB/P3b2p/8/1N3P2/1PP3PP/R4B1K w - - 3 23");
    assert(!j.stop && !j.gave, "23.Re1, the engine's own first choice: " + JSON.stringify(j));
    // A bishop that sits on b1 for eight moves of a shallow line and is taken on the last of ten counted is not what
    // 26...Bb1 gave away (the native engine at depth 22: the a3 pawn falls whatever Black plays, and nothing else).
    j = Gym.judge({ cp: 544, mate: null, pv: ["a2d5", "c3a3", "e7c5", "h6h5", "c5a3", "h5d5", "c8b8", "d5d3", "a3b4", "b5b6"] },
      { cp: 608, mate: null, pv: ["c3a3", "e7c5", "a3c3", "g3e3", "c3c5", "c8b8", "h6h3", "e3e8", "d2b1", "e8d8", "h3d3"] },
      "a2b1", "b", "2k5/1p2bp1p/7R/1PP5/5P2/p1R1P1r1/b2N2P1/3K1B2 b - - 3 26");
    assert(!j.stop && !j.gave, "26...Bb1: " + JSON.stringify(j));
    // A short line that ends with a recapture still due keeps its count with that capture settled: no stop.
    j = Gym.judge({ cp: 538, mate: null, pv: ["e8f8", "c1d3", "a6d3", "d2d3", "f8f2", "c3c4", "f2h2", "g1f1", "g5h3", "f1f7", "d7d6"] },
      { cp: 607, mate: null, pv: ["d2e1", "e4f2", "e3e8", "a6c4", "e1f2"] }, "g5e4", "b", "4r3/p1pk4/bp6/3P2n1/6P1/2P1R3/P1PK1P1B/2N3R1 b - - 4 34");
    assert(!j.stop && !j.gave, "34...Ne4+: " + JSON.stringify(j));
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
    assert(pun.some(p => / it (takes|is) /.test(p.explanation)), "a concrete reason is given where the board shows one");
    assert(!pun.some(p => p.explanation.includes("it wins")), "a capture is never said to win the piece: only a line knows that");

    const safe = Gym.safeFromGames([w]);
    assert(safe.bad.length >= 2 && safe.good.length >= 2, safe.bad.length + " losing, " + safe.good.length + " sound");
    for (const x of safe.good) { const p = w.plies.find(q => "sf-" + w.id + "-" + q.ply === x.id), prev = w.plies[p.ply - 2], before = p.side === "w" ? prev.win : 100 - prev.win; assert(before >= 25 && before <= 80 && p["eval"][0] !== "#", x.label + " is from an open position"); }
    const bxf7 = safe.bad.find(x => x.label === "15.Bxf7+");
    assert(bxf7 && bxf7.who === "you" && bxf7.refutation.length >= 1 && bxf7.explanation.includes("15.Bxf7+"));
    assert(safe.bad.some(x => x.who === "opp"), "the opponent's losing moves are asked about too");
    for (const x of safe.bad.concat(safe.good)) assert(Gym._.legalUcis(x.fen).includes(x.mv) && x.side === Core._.turnOf(x.fen), x.id);
    assert(!safe.good.some(x => safe.bad.some(y => y.id === x.id)));
    // Two sound moves in the pack: the round of eight must not hinge on how many the engine finds in this one game.
    const pack = Gym.splitPack([FORK, MATE, SOUND, { ...SOUND, id: "sfT2", pre: "r5k1/1p3ppp/p7/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1" }]);
    const run1 = Gym.safeItems([w], pack, 8, "day1"), run2 = Gym.safeItems([w], pack, 8, "day1"), run3 = Gym.safeItems([w], pack, 8, "day2");
    assert.strictEqual(run1.length, 8);
    const nb = run1.filter(x => x.answer === "blunder").length;
    assert(nb >= 3 && nb <= 6, nb + " blunders in a round of eight");
    assert.deepStrictEqual(run1.map(x => x.id), run2.map(x => x.id));
    assert.notDeepStrictEqual(run1.map(x => x.id), run3.map(x => x.id));
    const cold = Gym.safeItems([], pack, 4, 1);
    assert(cold.length >= 2 && cold.every(x => x.src === "pack"), "works from the pack alone before the first game");
    assert(cold.find(x => x.answer === "blunder").explanation.includes("is a blunder."));

    // From a review of the app: with a few games the same three blunders were in two of every three daily rounds,
    // and every item that came from the pack was a blunder. A month of rounds, each noted as shown the way the page
    // notes an answered item.
    if (fs.existsSync(PACK_FILE)) {
      const big = Gym.splitPack(JSON.parse(fs.readFileSync(PACK_FILE, "utf8"))), G2 = Gym.newState(), times = {}, from = { game: { blunder: 0, safe: 0 }, pack: { blunder: 0, safe: 0 } };
      for (let d = 0; d < 30; d++) {
        const dayKey = Gym.addDays("2026-12-01", d), recent = Gym.recentShown(G2, dayKey), round = Gym.safeItems([w], big, 8, dayKey + ":safe:" + d, recent);
        assert.strictEqual(round.length, 8); assert.strictEqual(new Set(round.map(x => x.id)).size, 8, "no item twice in a round");
        assert(!round.some(x => recent[x.id]), "day " + d + ": nothing that was shown in the last seven days");
        round.forEach(x => { times[x.id] = (times[x.id] || 0) + 1; from[x.src][x.answer]++; Gym.noteShown(G2, dayKey, x.id); });
      }
      assert(Math.max(...Object.values(times)) <= 5, "no item more than once a week: " + Math.max(...Object.values(times)));
      assert(from.pack.safe >= 30 && from.pack.blunder >= 30, "the pack gives sound moves as well as blunders: " + JSON.stringify(from));
      assert(from.game.safe >= 10 && from.game.blunder >= 2, "and the player's games give both: " + JSON.stringify(from));
    }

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

  await test("a strong move is described by what it does, never by what it wins", async () => {
    const _ = Gym._;
    // 37...dxc4 takes the queen, but Rxd6+ takes one back: Black ends a rook up, not a queen up.
    assert.strictEqual(_.whyStrong("1r2r3/3k1b1p/2pq2pP/3p1pP1/1PQ1pP2/P7/2P1B3/2KR1R2 b - - 12 37", "d5c4"), "it takes the queen on c4");
    // 12.Bxc4 takes the knight, and 12...d5 wins a piece back.
    assert.strictEqual(_.whyStrong("r2q1rk1/pbp1ppbp/1p1p2p1/4P3/2nPNB2/2P2P2/PPQ3PP/R3KBNR w KQ - 7 12", "f1c4"), "it takes the knight on c4");
    assert.strictEqual(_.whyStrong("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6"), "it takes the pawn en passant");
    assert.strictEqual(_.whyStrong("4r1k1/3R1ppp/8/8/8/8/5PPP/6K1 b - - 1 1", "e8e1"), "it is checkmate");
    // Re1+ hits king and rook, and the rook just takes it: not a fork worth the name.
    assert.strictEqual(_.whyStrong("4r1k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1", "e8e1"), "");
    assert.strictEqual(_.whyStrong(FORK.pre.replace("PP1Q1P1P/6K1 w", "PP3P1P/6K1 b").replace("8/6P1", "3Q4/6P1").replace("4n3/8", "4n3"), "e5f3"), "it is a fork");
    assert.strictEqual(_.whyStrong("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", "h2h3"), "");
    // A capture that loses the exchange on its square is not offered as a reason at all.
    assert.strictEqual(_.strongFacts("6k1/5ppp/8/3p4/4p3/8/3Q1PPP/6K1 w - - 0 1", "d2d5").takes, "the pawn on d5");
    assert.strictEqual(_.strongFacts("6k1/5ppp/4p3/3p4/8/8/3Q1PPP/6K1 w - - 0 1", "d2d5").takes, null);
  });

  await test("safe or blunder: only open positions are 'sound', only real losses are 'blunders'", async () => {
    // Plies as the analysis stores them (win and eval from White's view, after the move), built by hand so each rule is tested alone.
    const game = (start, rows) => {
      const ch = Core._.board(start), plies = [];
      rows.forEach((r, i) => {
        const fen0 = ch.fen(), m = ch.move(r.san);
        assert(m, "illegal test move " + r.san);
        plies.push(Object.assign({ ply: i + 1, move_no: +fen0.split(" ")[5], side: m.color, is_player: m.color === "b", san: m.san, uci: Core._.uciOf(m), label: Core._.moveLabel(fen0, m.san), fen: ch.fen(), "eval": "+0.0", win: 50, "class": null, win_loss: 0, best_uci: null, best_san: null }, r));
      });
      return { id: "t" + Gym.hash32(start), date: "2026-12-05", opponent_name: "Opp", player: "black", start_fen: start, plies, errors: [] };
    };
    const labels = xs => xs.map(x => x.label);
    // 28...Rf8 allows mate in one. With the game already lost it "gives away no winning chances": it must not be called sound.
    let g = game("1k1r4/5R2/p2p2P1/1p6/8/3P1P2/PP1BBKP1/2R5 w - - 0 28", [{ san: "g7", win: 100, "eval": "+9.6" }, { san: "Rf8", win: 100, "eval": "#1", best_uci: "b5b4", best_san: "b4" }, { san: "gxf8=Q#", win: 100, "eval": "#0" }]);
    assert.deepStrictEqual(labels(Gym.safeFromGames([g]).good), []);
    // The only legal move is not a decision, however sound.
    g = game("4r1k1/R4ppp/8/8/8/6P1/5P1P/6K1 b - - 0 30", [{ san: "Re1+" }, { san: "Kg2", best_uci: "g1g2", best_san: "Kg2" }, { san: "Re2", best_uci: "e1e2", best_san: "Re2" }, { san: "Kf3" }]);
    assert.deepStrictEqual(labels(Gym.safeFromGames([g]).good), ["31...Re2", "32.Kf3"], "31.Kg2, the forced move, is left out");
    // The same quiet moves with a mate on the board, or far outside 25-80%, are left out.
    g.plies.forEach(p => { p.win = 4; });
    assert.deepStrictEqual(labels(Gym.safeFromGames([g]).good), []);
    // A move the engine marks down, although it takes a knight and stays material ahead (21.Rxd5 Rxe6), is no "blunder".
    const rxd5 = { san: "Rxd5", win: 72, "eval": "+2.4", "class": "mistake", win_loss: 14 };
    g = game("4r2k/2q1r1p1/p1n1P1pp/1p1n4/2p3Pb/P1N1P2P/1PQ2PR1/2BRKB2 b - - 9 20", [{ san: "Kg8", win: 86 }, rxd5, { san: "Rxe6", win: 72, best_uci: "e7e6", best_san: "Rxe6" }]);
    assert.strictEqual(g.plies[1].label, "21.Rxd5"); assert.strictEqual(Core._.lineMaterial(g.plies[0].fen, ["d1d5", "e7e6"], "w"), 2);
    assert.deepStrictEqual(labels(Gym.safeFromGames([g]).bad), [], "a capture that comes out ahead is not served as a blunder");
    // 11...Nc4 does lose the knight to 12.Bxc4: a blunder, and the reason says what the reply does, not what it wins.
    g = game("r2q1rk1/pbpnppbp/1p1p2p1/n7/3PNB2/2P2P2/PPQ3PP/R3KBNR w KQ - 5 11", [{ san: "Qd2", win: 55 }, { san: "Nc4", win: 85, "eval": "+2.0", "class": "blunder", win_loss: 35, is_player: false }, { san: "Bxc4", win: 85, best_uci: "f1c4", best_san: "Bxc4", is_player: true }]);
    const bad = Gym.safeFromGames([g]).bad;
    assert.deepStrictEqual(labels(bad), ["11...Nc4"]);
    assert.strictEqual(bad[0].explanation, "11...Nc4 leaves the knight on c4 to be taken: 12.Bxc4.");
    assert.deepStrictEqual(bad[0].refutation, ["f1c4"]); assert.strictEqual(bad[0].answer, "blunder"); assert.strictEqual(bad[0].who, "opp");
    // From a review of the app: 20...Qb3 put the queen where two pieces take it, the engine's first choice was a check that
    // takes a pawn first, and the player was told "it takes the pawn on c5". The queen is what the move loses: when taking
    // it is a move the engine's count accepts (here the one played, within 3%), that is the reason given and the answer shown.
    const qb3 = [{ san: "h4", win: 55 }, { san: "Qb3", win: 92, "eval": "+10.0", "class": "blunder", win_loss: 16, is_player: false }, { san: "Qxb3", win: 92, win_loss: 1, best_uci: "c2c5", best_san: "Qxc5+", is_player: true }];
    g = game("r1b2k2/1p3ppn/pq5p/2p5/P2p4/6PP/1PQNPPB1/R4K1R w - - 0 20", qb3); g.player = "white";
    assert.deepStrictEqual(Gym._.leftToTake(g.plies[1].fen, ["c2c5", "c2b3"]), { piece: "queen", square: "b3", uci: "c2b3", san: "Qxb3" });
    assert.strictEqual(Gym._.leftToTake(g.plies[1].fen, ["c2c5"]), null, "only a capture the engine's count accepts is named");
    const qbad = Gym.safeFromGames([g]).bad;
    assert.strictEqual(qbad[0].explanation, "20...Qb3 leaves the queen on b3 to be taken: 21.Qxb3."); assert.deepStrictEqual(qbad[0].refutation, ["c2b3"]);
    const pun = Gym.punishPuzzles([g])[0];
    assert.deepStrictEqual(pun.solutions, ["c2b3", "c2c5"]); assert.strictEqual(pun.best_san, "Qxb3"); assert.deepStrictEqual(pun.line_uci, ["c2b3"]);
    assert.strictEqual(pun.explanation, "20...Qb3 cost your opponent 16% of their winning chances: it leaves the queen on b3 to be taken, by Qxb3. In the game you played 21.Qxb3, so you took it. The engine rates Qxc5+ about the same.");
    // Had the player gone wrong instead, taking the queen is not known to be good from the stored game: the old wording stays.
    qb3[2] = { san: "Nf3", win: 70, win_loss: 22, best_uci: "c2c5", best_san: "Qxc5+", is_player: true };
    g = game("r1b2k2/1p3ppn/pq5p/2p5/P2p4/6PP/1PQNPPB1/R4K1R w - - 0 20", qb3); g.player = "white";
    assert.strictEqual(Gym.safeFromGames([g]).bad[0].explanation, "20...Qb3 loses ground: the engine answers 21.Qxc5+, and it takes the pawn on c5.");
    // A reply that is "a fork" by the motif finder alone, with no material gone yet, is not proof enough.
    g.plies[2].best_uci = "e4f6"; g.plies[2].best_san = "Nf6+";
    assert.deepStrictEqual(labels(Gym.safeFromGames([g]).bad), []);
  });

  await test("board vision: pinned defenders, poisoned captures, checks and en passant", async () => {
    const _ = Gym._, board = Core._.board, names = xs => xs.map(Core._.sqName);
    // The f2 pawn is pinned by the bishop on h4, so nothing defends the bishop on e3.
    const pinned = "4r1k1/6p1/p1n3pp/1p1R4/2p2qPb/P1N1B2P/1PQ1BPR1/4K3 b - - 0 24";
    assert.strictEqual(_.pinnedBy(Core._.grid(board(pinned)), sq("f2")), sq("h4"));
    assert.strictEqual(_.pinnedBy(Core._.grid(board(pinned)), sq("e2")), -1);
    assert.deepStrictEqual(names(_.looseSquares(board(pinned), "w")), ["e3", "c2", "g2"]);
    assert(Gym.visionItem(pinned, "loose", "w", "v").prompt.includes("pinned"));
    // The pinning queen is also the attacker: Qxh3 would lift the pin and Nxh3 would follow. No clean answer, no question.
    assert.strictEqual(_.looseSquares(board("6k1/8/8/8/7q/7B/5N2/4K3 w - - 0 1"), "w"), null);
    assert.strictEqual(Gym.visionItem("6k1/8/8/8/7q/7B/5N2/4K3 w - - 0 1", "loose", "w", "v"), null);
    // The b4 pawn can be taken, but only by the queen that guards g7: Qxb4 Qxg7#. Not asked.
    const poisoned = "4r2k/2RQq1p1/p6p/1p6/1Pp3Pb/2N4P/1P2BPR1/5K2 b - - 0 1";
    assert.strictEqual(_.hangingSquares(board(poisoned), "w"), null);
    assert.strictEqual(Gym.visionItem(poisoned, "hanging", "w", "v"), null);
    assert.strictEqual(_.quickMate(board("4r2k/2RQ2p1/p6p/1p6/1qp3Pb/2N4P/1P2BPR1/5K2 w - - 0 2")), true);
    assert.strictEqual(_.quickMate(board("6k1/5ppp/8/8/8/8/5PPP/3RQ1K1 w - - 0 1")), true, "mate in two, all checks: Qe8+ Rxe8 Rxe8#");
    assert.strictEqual(_.quickMate(board("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1")), false);
    // White is in check and to move: "if it were Black's move" has no honest answer.
    const inCheck = "r3b1k1/2n1bpp1/1pp1p2p/p7/P1P1NB2/5B1P/1P3PP1/R2r2K1 w - - 0 23";
    assert.strictEqual(_.hangingSquares(board(inCheck), "w"), null);
    assert.strictEqual(Gym.visionItem(inCheck, "hanging", "w", "v"), null);
    assert.deepStrictEqual(names(_.hangingSquares(board(inCheck), "b")), ["d1"], "the checking rook itself can be taken");
    // An en passant capture is a capture too; a question that would have to ignore it is not asked.
    assert.strictEqual(_.hangingSquares(board("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1"), "b"), null);
    // The prompt says whose move it is and what is counted: the exchange on that square.
    const now = Gym.visionItem("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", "hanging", "b", "v"), later = Gym.visionItem("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 b - - 0 1", "hanging", "b", "v");
    assert(now.prompt.startsWith("White to move.") && now.prompt.includes("on that square"), now.prompt);
    assert(later.prompt.includes("if it were White's move") && later.prompt.includes("on that square"), later.prompt);
    assert.deepStrictEqual(names(later.answer), ["e5"]);
    // No item of a run is ever a skipped one.
    const run = Gym.visionItems([pinned, poisoned, inCheck, "6k1/8/8/8/7q/7B/5N2/4K3 w - - 0 1", "r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1"], 5, 3, ["hanging"]);
    assert(run.length >= 1 && run.every(x => Array.isArray(x.answer)));
  });

  await test("board vision: a count the engine does not agree with is not asked", async () => {
    const names = xs => xs.map(Core._.sqName);
    const vet = async (fen, color) => {
      const it = Gym.visionItem(fen, "hanging", color, "v"), cap = Gym.visionCaptures(it);
      const lines = cap.moves.length ? await engine.analyse(cap.fen, 10, cap.moves.length, cap.moves) : [], calm = cap.moves.length && cap.quiet.length ? (await engine.analyse(cap.fen, 10, 1, cap.quiet))[0] : null;
      return { it, cap, lines, calm, holds: Gym.visionHolds(it, cap, lines, calm) };
    };
    // The g5 pawn counts as hanging (hxg5 wins it on that square), but the h-pawn is pinned to the rook on h1: hxg5 Rxh1+.
    const pinnedTaker = await vet("2b1q1kr/2p1npb1/1pP4p/6pr/p2pP2P/3P1NP1/PRNQBP2/2B1K2R w K - 1 21", "b");
    assert(names(pinnedTaker.it.answer).includes("g5") && pinnedTaker.cap.moves.includes("h4g5"));
    assert.strictEqual(pinnedTaker.holds, false);
    // Nothing counts as hanging here, and yet a capture wins everything: Nxf6+ gxf6 Qxh7#.
    const mating = await vet("r1bq1rk1/pp3ppp/3p1b2/2pP3Q/3nN3/3B4/PPP2PPP/R1B2KR1 w - - 0 1", "b");
    assert.deepStrictEqual(mating.it.answer, []);
    assert.strictEqual(mating.holds, false);
    // A plain loose knight holds, whoever is to move (the engine is asked about the position with the taker to move).
    for (const turn of ["w", "b"]) {
      const plain = await vet("r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 " + turn + " - - 0 1", "b");
      assert.deepStrictEqual(names(plain.it.answer), ["e5"]);
      assert.strictEqual(plain.cap.taker, "w");
      assert.strictEqual(plain.holds, true);
      // What the engine did not report on is a no, never a yes.
      assert.strictEqual(Gym.visionHolds(plain.it, plain.cap, [], plain.calm), false);
      assert.strictEqual(Gym.visionHolds(plain.it, plain.cap, [{ cp: 300, mate: null, pv: ["g1g2"] }], plain.calm), false);
      assert.strictEqual(Gym.visionHolds(plain.it, plain.cap, plain.lines, null), false, "no reading of the quiet moves");
      assert.strictEqual(Gym.visionHolds(plain.it, plain.cap, plain.lines, { cp: 0, mate: null, pv: [plain.cap.moves[0]] }), false, "the quiet reading must be of a quiet move");
      // The knight can be taken, but the engine rates taking it well below leaving it: something is wrong with taking it.
      const takeCp = plain.lines[0].cp;
      assert.strictEqual(Gym.visionHolds(plain.it, plain.cap, plain.lines, Object.assign({}, plain.calm, { cp: takeCp + 100 })), false, "taking is rated a pawn below the best quiet move");
      assert.strictEqual(Gym.visionHolds(plain.it, plain.cap, plain.lines, Object.assign({}, plain.calm, { cp: takeCp + 90 })), true);
    }
    // An even trade is not on the list, and stays off it; unless the engine rates the trade far above every quiet move.
    const trade = Gym.visionItem("3r2k1/5ppp/8/3r4/8/8/5PPP/3RR1K1 w - - 0 1", "hanging", "b", "v"), tcap = Gym.visionCaptures(trade);
    assert.deepStrictEqual([trade.answer, tcap.moves, tcap.taker], [[], ["d1d5"], "w"]);
    const tline = [{ cp: 30, mate: null, pv: ["d1d5", "d8d5"] }];
    assert.strictEqual(Gym.visionHolds(trade, tcap, tline, { cp: 20, mate: null, pv: ["g2g3"] }), true);
    assert.strictEqual(Gym.visionHolds(trade, tcap, tline, { cp: -120, mate: null, pv: ["g2g3"] }), false, "the trade is worth a pawn and a half more than any quiet move");
    assert.strictEqual(Gym.visionHolds(trade, tcap, tline, { cp: null, mate: 3, pv: ["g2g3"] }), true, "a quiet mate does not make a trade a win");
    assert.strictEqual(Gym.visionHolds(trade, tcap, [{ cp: null, mate: 2, pv: ["d1d5", "d8d5"] }], { cp: 20, mate: null, pv: ["g2g3"] }), false, "a capture that mates is not left off the list");
    // No capture at all: nothing to ask the engine, and an empty answer stands.
    const quiet = Gym.visionItem("6k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1", "hanging", "b", "v"), none = Gym.visionCaptures(quiet);
    assert.deepStrictEqual(none.moves, []);
    assert.strictEqual(Gym.visionHolds(quiet, none, [], null), true);
    // Spare boards for a run: other positions than the run's own, each of the kind it is kept for.
    const fens = ["r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 w - - 0 1", "r5k1/pp3ppp/8/4n3/8/6P1/PP3P1P/4R1K1 b - - 0 1", "6k1/5ppp/8/8/8/8/5PPP/3RQ1K1 w - - 0 1", "4r1k1/6p1/p1n3pp/1p1R4/2p2qPb/P1N1B2P/1PQ1BPR1/4K3 b - - 0 24",
      "r1bq1rk1/pp3ppp/3p1b2/2pP3Q/3nN3/3B4/PPP2PPP/R1B2KR1 w - - 0 1", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"];
    const items = Gym.visionItems(fens, 2, "s"), spare = Gym.visionSpares(fens, items, "s");
    assert(spare.hanging.length >= 1 && spare.hanging.every(x => x.task === "hanging") && spare.loose.every(x => x.task === "loose"));
    // The engine turns down boards with something to take far more often than empty ones: spares all have something.
    assert(spare.hanging.every(x => x.answer.length > 0), JSON.stringify(spare.hanging.map(x => x.answer)));
    const usedTwice = spare.hanging.concat(spare.loose).map(x => x.fen).filter((f, i, all) => all.indexOf(f) !== i || items.some(it => it.fen === f));
    assert.deepStrictEqual(usedTwice, []);
    // A pawn that promotes with check is one way to give check, whatever it becomes.
    const promo = Gym.visionItem("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "checks", "w", "c");
    assert.strictEqual(promo.count, 1);
    assert(promo.prompt.includes("counts once"), promo.prompt);
    assert.deepStrictEqual(Gym.checkMoves(Core._.board(promo.fen)).map(m => m.san), ["a8=Q+"]);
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
    // A slip made once that the mistake deck already holds with the same answer is not drilled twice under two names;
    // made twice, it is what this drill is for.
    const deck = [{ id: "leak1-7", fen: row.fen, solutions: [row.best_uci] }];
    assert(!Gym.leakPuzzles(games.slice(0, 1), deck).some(p => p.played_san === "a3"), "once, and already in the deck: left out");
    assert(Gym.leakPuzzles(games.slice(0, 1), [{ id: "x", fen: row.fen, solutions: ["h2h3"] }]).some(p => p.played_san === "a3"), "another answer in the deck: kept");
    assert(Gym.leakPuzzles(games, deck).some(p => p.played_san === "a3"), "twice: kept");
    assert(!rows.some(r => r.played_san === "e4"), "sound opening moves are not leaks");
    // A deeper search can take back a few points: a repeated move only counts from 6 points a time.
    const mild = JSON.parse(JSON.stringify(games));
    mild.forEach(g => { g.plies.find(p => p.san === "a3").win_loss = 4.6; });
    assert(!Gym.leaks(mild).some(r => r.played_san === "a3"), "a repeated move that costs under 6 points a time is no leak");
    mild.forEach(g => { g.plies.find(p => p.san === "a3").win_loss = 6.5; });
    assert(Gym.leaks(mild).some(r => r.played_san === "a3"), "from 6 points a time it is one");
  });

  await test("stored state of the wrong shape: what can be read is kept, the rest falls back", async () => {
    // Training state: an array, a string, nothing at all.
    [[1, 2, 3], "x", null, 7, undefined].forEach(bad => {
      const N = Gym.normalise(bad);
      assert.deepStrictEqual([N.xp, N.spar, N.days, N.skills, N.endgames, N.convert], [0, [], {}, {}, {}, {}]);
    });
    const N = Gym.normalise({ xp: 40, rating: 1010, days: { "2026-12-08": { xp: "30", n: null, ok: 2, blocks: "x" }, "2026-12-09": null, "2026-12-10": [1] },
      skills: { safe: { n: "4", ok: 3, recent: 7 }, vision: "lots", move: null }, endgames: { kq: 5, kr: { streak: 2 } }, convert: [], spar: [{ lv: 1, r: "win" }, "junk", null, [2]] });
    assert.strictEqual(N.xp, 40); assert.strictEqual(N.rating, 1010);
    assert.deepStrictEqual(N.days, { "2026-12-08": { xp: 30, n: 0, ok: 2, sec: 0, blocks: {} } }, "a day that is not a record is dropped, numbers are numbers again");
    assert.deepStrictEqual(N.skills, { safe: { n: 4, ok: 3, recent: "" } });
    assert.deepStrictEqual(N.endgames, { kr: { streak: 2 } }); assert.deepStrictEqual(N.convert, {}); assert.deepStrictEqual(N.spar, [{ lv: 1, r: "win" }]);
    // The damaged copy can be worked with: a day is logged and two copies merge.
    Gym.logAttempt(N, "2026-12-08", "safe", true);
    assert.strictEqual(N.days["2026-12-08"].n, 1);
    assert.doesNotThrow(() => Gym.merge(N, [1, 2], "2026-12-10")); assert.doesNotThrow(() => Gym.merge("x", N, "2026-12-10"));
    assert.doesNotThrow(() => Gym.dailyPlan({ day: "2026-12-10", hasGames: false, due: 0, counts: {}, focus: [], packThemes: [], packLeft: null, G: Gym.normalise({ days: { "2026-12-10": 5 } }), endgame: null }));

    // Settings.
    const D = { usernames: [], start_rating: 1050, target_rating: 1500, start_date: "2026-12-02", target_date: "2027-06-02", goal_category: "rapid", ratings: [] };
    [null, "garbage", [1], 5].forEach(bad => assert.deepStrictEqual(Gym.cleanSettings(bad, D), D));
    const c = Gym.cleanSettings({ usernames: "Tester", ratings: "1200", target_rating: "high", start_rating: "1100", start_date: 7, target_date: "2027-07-01", goal_category: 3, "import": "x", extra: true }, D);
    assert.deepStrictEqual(c.usernames, ["Tester"], "a single name stored as text is a list of one");
    assert.deepStrictEqual(c.ratings, []); assert.strictEqual(c.target_rating, 1500); assert.strictEqual(c.start_rating, 1100);
    assert.strictEqual(c.start_date, "2026-12-02"); assert.strictEqual(c.target_date, "2027-07-01"); assert.strictEqual(c.goal_category, "rapid");
    assert(!("import" in c)); assert.strictEqual(c.extra, true);
    const r = Gym.cleanSettings({ usernames: ["Tester", "", 5, null, " Second "], ratings: [null, { date: "2026-12-05", category: "rapid", rating: 1100 }, { date: "2026-12-06", category: "rapid", rating: 0 }, "x", { rating: 1200 }], "import": { site: "lichess", user: "t" } }, D);
    assert.deepStrictEqual(r.usernames, ["Tester", " Second "]); assert.deepStrictEqual(r.ratings, [{ date: "2026-12-05", category: "rapid", rating: 1100 }]); assert.deepStrictEqual(r["import"], { site: "lichess", user: "t" });
    assert.deepStrictEqual(D.usernames, [], "the defaults themselves are not written to");
  });

  await test("stored state of the wrong shape: the parts of a day and the shown list", async () => {
    const g = Gym.normalise({ xp: 30, days: { "2026-12-08": { xp: 30, n: 3, ok: 2, by: { "a:safe": [30, "3", null], junk: "x" } }, "2026-12-07": { xp: 5, by: "no" } }, shown: { a: 20000, b: "soon", c: -1 } });
    assert.deepStrictEqual(g.days["2026-12-08"].by, { "a:safe": [30, 3, 0], junk: [0, 0, 0] });
    assert.strictEqual(g.days["2026-12-07"].by, undefined); assert.deepStrictEqual(g.shown, { a: 20000 });
    assert.deepStrictEqual(Gym.normalise({ shown: [1, 2] }).shown, {});
    assert.doesNotThrow(() => Gym.merge(g, { days: { "2026-12-08": { xp: 10, by: { "a:safe": 7 } } } }, "2026-12-08"));
  });

  await test("settings changed in two places: each change is kept, nothing comes back from the dead", async () => {
    const base = { usernames: ["Tester"], start_rating: 1050, target_rating: 1500, target_date: "2027-06-02", goal_category: "rapid", ratings: [{ date: "2026-12-01", category: "rapid", rating: 1050 }] };
    const copy = o => JSON.parse(JSON.stringify(o));
    // This device changed the goal; the other one added a username and today's rating.
    const mine = Object.assign(copy(base), { target_rating: 1600 });
    const theirs = Object.assign(copy(base), { usernames: ["Tester", "Second"], ratings: base.ratings.concat([{ date: "2026-12-10", category: "rapid", rating: 1111 }]) });
    const m = Gym.mergeSettings(base, mine, theirs);
    assert.strictEqual(m.target_rating, 1600); assert.deepStrictEqual(m.usernames, ["Tester", "Second"]); assert.strictEqual(m.ratings.length, 2);
    assert.deepStrictEqual(Gym.mergeSettings(base, theirs, mine), m, "whichever side saves last, the outcome is the same");
    // Nothing changed here: the stored copy stands, including a field this copy has never heard of.
    assert.deepStrictEqual(Gym.mergeSettings(base, copy(base), Object.assign(copy(theirs), { "import": { site: "lichess", user: "t", n: 10, auto: true } }))["import"].user, "t");
    // The same field changed on both sides: the one being saved now wins.
    assert.strictEqual(Gym.mergeSettings(base, Object.assign(copy(base), { target_rating: 1600 }), Object.assign(copy(base), { target_rating: 1700 })).target_rating, 1600);
    // A username removed here stays removed even though the stored copy still has it; one removed there does not come back from here.
    const two = Object.assign(copy(base), { usernames: ["Tester", "OldName"] });
    assert.deepStrictEqual(Gym.mergeSettings(two, Object.assign(copy(two), { usernames: ["Tester"] }), copy(two)).usernames, ["Tester"]);
    assert.deepStrictEqual(Gym.mergeSettings(two, copy(two), Object.assign(copy(two), { usernames: ["Tester"] })).usernames, ["Tester"]);
    // Names are the same name whatever their case; the same day's rating typed in on both sides is one entry, this side's.
    assert.deepStrictEqual(Gym.mergeSettings(base, Object.assign(copy(base), { usernames: ["Tester", "second"] }), Object.assign(copy(base), { usernames: ["Tester", "Second"] })).usernames, ["Tester", "second"]);
    const day = { date: "2026-12-10", category: "rapid" };
    const both = Gym.mergeSettings(base, Object.assign(copy(base), { ratings: base.ratings.concat([Object.assign({ rating: 1120 }, day)]) }), Object.assign(copy(base), { ratings: base.ratings.concat([Object.assign({ rating: 1111 }, day)]) }));
    assert.strictEqual(both.ratings.length, 2); assert.strictEqual(both.ratings.filter(x => x.date === "2026-12-10").length, 1);
    // Nothing stored yet, or nothing known about where this copy started: no crash, and nothing of this copy is lost.
    assert.deepStrictEqual(Gym.mergeSettings(base, mine, null), mine); assert.deepStrictEqual(Gym.mergeSettings(null, mine, undefined), mine);
    const blind = Gym.mergeSettings({}, mine, theirs);
    assert.strictEqual(blind.target_rating, 1600); assert.deepStrictEqual(blind.usernames, ["Tester", "Second"]); assert.strictEqual(blind.ratings.length, 2);
    assert.deepStrictEqual(Gym.mergeSettings(base, "x", theirs), theirs);
    // The inputs are left as they were.
    assert.deepStrictEqual(mine.usernames, ["Tester"]); assert.strictEqual(theirs.target_rating, 1500);
  });

  await test("punish-it drills are made once per stored game and handed out as copies", async () => {
    const [pg] = Core.readGames('[Event "t"]\n[Site "https://lichess.org/punishaa"]\n[White "Tester"]\n[Black "x"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Na5 6. d3 Bg4 7. Qxg4 *');
    const g = await Core.analyseGame(pg, "w", engine, { depth: 10, themes: S.themes });
    const first = Gym.punishPuzzles([g]);
    assert.strictEqual(Gym.punishOf(g).length, first.length, "the list made from the game is remembered");
    first.forEach(p => { p.scribble = 1; });
    const again = Gym.punishPuzzles([g]);
    assert(again.every(p => !p.scribble), "a change to one copy is not in the next");
    first.forEach(p => { delete p.scribble; });
    assert.deepStrictEqual(again, first);
    // A list kept from an earlier visit is used as it is; a new record of the same game is worked out afresh.
    const kept = [{ id: g.id + "-p99", fen: g.plies[0].fen, solutions: ["a2a3"], legal: ["a2a3"] }];
    const twin = JSON.parse(JSON.stringify(g));
    Gym.primePunish(twin, kept);
    assert.deepStrictEqual(Gym.punishPuzzles([twin]).map(p => p.id), [g.id + "-p99"]);
    assert.deepStrictEqual(Gym.punishPuzzles([JSON.parse(JSON.stringify(g))]), first);
    // The same for the drills the review builds, through the same pair of calls.
    const view = Core.buildView([g], { start_rating: 1050, target_rating: 1500, start_date: "2026-12-02", target_date: "2027-06-02" }, S, new Date("2026-12-10T00:00:00Z"));
    assert.strictEqual(Core.puzzlesOf(g, S).length, view.puzzles.length + view.spotted.length, "mistakes and the threats that were dealt with, together");
    assert.strictEqual(Core.puzzlesOf(g, { themes: S.themes }), null, "made with other tables: not the same drills");
    const twin2 = JSON.parse(JSON.stringify(g));
    Core.primePuzzles(twin2, S, []);
    assert.strictEqual(Core.buildView([twin2], { start_rating: 1050, target_rating: 1500, start_date: "2026-12-02", target_date: "2027-06-02" }, S, new Date("2026-12-10T00:00:00Z")).puzzles.length, 0);
  });

  await test("hold-the-draw endgames: the engine tries to win instead of shuffling or giving its pawn away", async () => {
    // From a review of the app: in "King and pawn: hold the draw" the engine once pushed its only pawn where the king
    // took it for nothing (drawn after three moves), and in the Philidor its pawn never stepped to the sixth rank, the
    // one moment the drill's tip is about. Every move scores the same to an engine once the position is a draw.
    // Here the defender is the engine itself, so each game shows the textbook try and the textbook answer.
    const own = createEngine();
    try {
      for (const eg of Gym.ENDGAMES.filter(e => e.goal === "draw")) for (const fen of eg.fens) {
        const ch = Core._.board(fen), me = eg.side, bot = me === "w" ? "b" : "w", sans = [], up = sq => (bot === "w" ? +sq[1] : 9 - +sq[1]);
        let mine = 0, far = 0, pushes = 0;
        while (!ch.game_over() && mine < eg.hold) {
          const at = ch.fen();
          if (ch.turn() === me) { sans.push(Core._.push(ch, Core._.findMove(ch, (await own.analyse(at, 14, 1))[0].pv[0])).san); mine++; continue; }
          // The page asks the engine for its best line and then for the tries by name; this engine wrapper cannot be given names, so it is asked for every move.
          const tries = Gym.pressTries(at, 3), all = await own.analyse(at, 14, 40);
          const uci = Gym.pressMove(at, all.slice(0, 1).concat(all.filter(l => tries.indexOf(l.pv[0]) >= 0)), bot), m = Core._.findMove(ch, uci);
          assert(m, eg.id + ": " + uci + " is not a move in " + at);
          const before = Core._.balance(ch, bot), keeps = Core._.legal(ch).some(x => { Core._.push(ch, x); const h = Gym._.hangingSquares(ch, bot), ok = !ch.game_over() && h && !h.length; ch.undo(); return ok; });
          sans.push(Core._.push(ch, m).san);
          if (keeps && !ch.game_over()) assert.deepStrictEqual(Gym._.hangingSquares(ch, bot), [], eg.id + ": " + sans.join(" ") + " leaves something to be taken");
          assert.strictEqual(Core._.balance(ch, bot), before, "the engine's own move does not change the material");
          if (m.piece === "p") { pushes++; far = Math.max(far, up(m.to)); }
        }
        const line = eg.id + " from " + fen + ": " + sans.join(" ");
        assert(pushes >= 1 && far >= 6, "the pawn never reached the sixth rank: " + line);
        if (eg.id === "philidor") assert(sans.slice(0, 4).some(x => /^e6/.test(x)), "the pawn steps to e6 at once: " + line);
        assert(ch.in_draw() || ch.in_stalemate() || mine >= eg.hold || Core._.balance(ch, bot) === 0, "the best defence holds: " + line);
      }
      // The player slipped (the rook stayed on its third rank after e6): now the engine sees a win and just plays its best move.
      const slip = "4k3/7R/r3P3/5K2/8/8/8/8 w - - 1 3", l = await own.analyse(slip, 14, 40);
      assert(Core._.cpFor(l[0], "w") >= 150, "the engine sees the win");
      assert.strictEqual(Gym.pressMove(slip, l, "w"), l[0].pv[0]);
      // A move that gives the pawn away is never a try, however equal the engine finds it.
      assert(Gym.pressTries("8/8/3k4/8/4P3/3K4/8/8 w - - 2 3", 8).indexOf("e4e5") < 0, "3.e5+ loses the pawn to the king");
      assert.strictEqual(Gym.pressMove("8/8/3k4/8/4P3/3K4/8/8 w - - 2 3", [{ cp: 0, mate: null, pv: ["e4e5", "d6e5"] }, { cp: 0, mate: null, pv: ["d3d4", "d6e6"] }], "w"), "d3d4");
    } finally { own.quit(); }
  });

  if (fs.existsSync(PACK_FILE)) {
    // Last, and with an engine of its own: what this test searches must not decide what the tests above find
    // (an engine remembers earlier searches), and its own result must not hang on theirs.
    await test("the shipped pack: a sample holds up against a fresh engine search", async () => {
      const pack = Gym.splitPack(JSON.parse(fs.readFileSync(PACK_FILE, "utf8"))), rand = Gym.rng("spot"), engine = createEngine();
      try {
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
        for (const r of Gym.shuffle(pack.bad || [], rand).slice(0, 8)) {
          const ch = Core._.board(r.pre), before = (await engine.analyse(r.pre, 15, 1))[0];
          ch.move({ from: r.mv.slice(0, 2), to: r.mv.slice(2, 4), promotion: r.mv[4] });
          const after = (await engine.analyse(ch.fen(), 15, 1))[0], me = Core._.turnOf(r.pre);
          assert(Core._.winFor(before, me) - Core._.winFor(after, me) >= 10, r.id + ": the 'losing' capture does not lose");
        }
      } finally { engine.quit(); }
    });
  }

  engine.quit();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
