// Browser checks for the parts of the app where a wrong answer or a lost tick hurts most: the safety net's
// two exercises, games that are given up or left, the workout's bookkeeping, and two devices on one account.
// Each scenario starts from stored games built here with the app's own analysis and a native engine.
// Usage: node tests/js/e2e_play.js   (needs Playwright and Stockfish; serves docs/ itself)
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { Chess } = require(path.join(__dirname, "../../docs/app/chess.js"));
const Core = require(path.join(__dirname, "../../docs/app/core.js"));
const Gym = require(path.join(__dirname, "../../docs/app/gym.js"));
const { createEngine } = require("./uci.js");
Core.init(Chess); Gym.init(Core);
const ROOT = path.join(__dirname, "../../docs"), FIXTURE = path.join(__dirname, "../fixtures/lichess_blitz.pgn");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8"), at = html.indexOf('<script id="data" type="application/json">') + 42;
const S = JSON.parse(html.slice(at, html.indexOf("</script>", at)).replace(/<\\\//g, "</")).static;
const sq = x => (8 - +x[1]) * 8 + (x.charCodeAt(0) - 97);
const LS = { games: "chess-coach-games-v1", settings: "chess-coach-settings-v1", gym: "chess-coach-gym-v1", srs: "chess-coach-srs-v1" };
let failed = 0, passed = 0;
const check = (ok, what) => { if (ok) passed++; else failed++; console.log((ok ? "ok   " : "FAIL ") + what); };

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split(/[?#]/)[0]).replace(/\/$/, "/index.html"));
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port + "/", browser = await chromium.launch(), engine = createEngine();
  const errors = [];

  // A stored game that starts from `fen`, analysed by the app's own core.
  async function makeGame(fen, moves, color, id) {
    const setup = fen ? `[SetUp "1"]\n[FEN "${fen}"]\n` : "";
    const [pg] = Core.readGames(`[Event "Test"]\n[Site "https://lichess.org/${id}"]\n[Date "2026.12.08"]\n[White "${color === "w" ? "Tester" : id}"]\n[Black "${color === "b" ? "Tester" : id}"]\n[Result "*"]\n${setup}\n${moves} *\n`);
    return Core.analyseGame(pg, color, engine, { depth: 10, themes: S.themes });
  }
  // A fresh browser profile with these games (and anything else) already in its storage.
  async function open(games, extra, opts) {
    opts = opts || {};
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, timezoneId: "UTC" }), store = {};
    (games || []).forEach(g => { store[g.id] = g; });
    const seed = Object.assign({ [LS.settings]: { usernames: ["Tester"] } }, games && games.length ? { [LS.games]: store } : {}, extra || {});
    await ctx.addInitScript(s => { if (localStorage.getItem("seeded")) return; localStorage.setItem("seeded", "1"); Object.keys(s).forEach(k => localStorage.setItem(k, JSON.stringify(s[k]))); }, seed);
    if (opts.before) await opts.before(ctx);
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push("pageerror: " + e.message));
    page.on("console", m => { if (m.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push("console: " + m.text()); });
    if (opts.time) await page.clock.setFixedTime(new Date(opts.time));
    await page.goto(url + (opts.hash || ""));
    const h = {
      page, ctx,
      text: async sel => ((await page.textContent(sel)) || "").replace(/\s+/g, " ").trim(),
      has: async sel => (await page.locator(sel).count()) > 0,
      move: async (a, b, board) => { await page.click(`${board || "#pboard"} .sq[data-i="${sq(a)}"]`); await page.click(`${board || "#pboard"} .sq[data-i="${sq(b)}"]`); },
      placement: board => page.evaluate(sel => {
        const L = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" }, cells = [];
        document.querySelectorAll(sel + " .sq").forEach(el => { const t = el.querySelector("svg.pc title"); let c = ""; if (t) { const w = t.textContent.split(" "); c = w[0] === "white" ? L[w[1]].toUpperCase() : L[w[1]]; } cells[+el.dataset.i] = c; });
        let out = "";
        for (let r = 0; r < 8; r++) { let gap = 0; for (let f = 0; f < 8; f++) { const c = cells[r * 8 + f]; if (!c) gap++; else { out += (gap || "") + c; gap = 0; } } out += (gap || "") + (r < 7 ? "/" : ""); }
        return out;
      }, board || "#pboard"),
      // The game waits for the player: their move, a stop card, or the end.
      ready: () => page.waitForFunction(() => /Your move/.test((document.querySelector("#p-status") || {}).textContent || "") || (document.querySelector("#stop-card") && !/Checking that move/.test(document.querySelector("#stop-card").textContent)) || document.querySelector("#over-card"), null, { timeout: 90000 }),
      gym: () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), LS.gym),
      // Open a stored game in the review at `ply` and play on from there.
      playHere: async (opp, ply) => {
        await page.click("#tab-games"); await page.waitForSelector("#view-games [data-g]", { timeout: 15000 });
        await page.locator("#view-games [data-g]", { hasText: opp }).first().locator("button").first().click();
        await page.waitForSelector("#play-here");
        if (await page.locator("[data-go=start]").isEnabled()) await page.click("[data-go=start]");
        for (let k = 0; k < (ply || 0); k++) await page.click("[data-go=next]");
        await page.click("#play-here");
        await page.waitForSelector("#pboard", { timeout: 10000 });
        await h.ready();
      },
      workout: async () => { await page.click("#tab-plan"); await page.click("#tab-today"); await page.waitForSelector("#view-today .workout"); return (await page.locator("#view-today .workout li").evaluateAll(els => els.map(e => (e.classList.contains("done") ? "[x] " : "[ ] ") + e.querySelector("strong").textContent))).join(" | "); },
      close: () => ctx.close()
    };
    return h;
  }

  // ---------- the safety net in a game that is already going badly ----------
  {
    // A rook down, the queen leaves the back rank and Re1 is mate. Few winning chances were left to lose, so the
    // loss in chances alone would not stop it; the mate does.
    const mate = await makeGame("q3r1k1/pp3ppp/2p5/8/8/8/PP3PPP/3Q2K1 w - - 0 1", "1. h3 h6", "w", "matebehind");
    // A bishop put where a pawn takes it, a knight behind already: by winning chances an inaccuracy, on the
    // board a piece given away.
    const piece = await makeGame("r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/3P1N2/PPP2PPP/R1BQ1RK1 w - - 0 7", "7. h3 h6", "w", "giveaway");
    const h = await open([mate, piece]), { page } = h;
    await h.playHere("matebehind", 0);
    await h.move("d1", "g4"); await h.ready();
    const c1 = (await h.has("#stop-card")) ? await h.text("#stop-card") : "no stop: " + await h.text("#view-play");
    check(/Stop\. 1\.Qg4 is a blunder/.test(c1), "behind already, a move that walks into mate in one is stopped: " + c1.slice(0, 110));
    await page.click("#p-show");
    const told1 = await h.text("#stop-card");
    check(/forced mate in 1/.test(told1) && /Re1#/.test(told1), "and the card says it is mate: " + told1.slice(0, 160));
    await h.playHere("giveaway", 0);
    await h.move("c4", "a6"); await h.ready();
    const c2 = (await h.has("#stop-card")) ? await h.text("#stop-card") : "no stop: " + await h.text("#view-play");
    check(/Stop\. 7\.Ba6 is a (blunder|mistake)/.test(c2), "behind already, a piece put where it is simply taken is stopped: " + c2.slice(0, 110));
    await page.click("#p-show");
    const told2 = await h.text("#stop-card");
    check(/bishop on a6/.test(told2), "and the card names the piece: " + told2.slice(0, 160));
    await h.close();
  }

  // ---------- the safety net: "find the better move" ----------
  {
    const g = await makeGame("6k1/p4ppp/8/8/Qn6/8/1q3PPP/3R2K1 w - - 0 1", "1. h3 h5", "w", "twomates");
    const h = await open([g]), { page } = h;
    const stopped = async () => { await h.move("h2", "h3"); await h.ready(); return h.text("#stop-card"); };
    await h.playHere("twomates", 0);
    const card = await stopped();
    check(/Stop\. 1\.h3 is a blunder/.test(card) && /find it/.test(card), "a missed mate stops the game and asks for the better move: " + card.slice(0, 110));
    // Two mates in one: both are right, whichever the engine prefers.
    for (const [a, b] of [["a4", "e8"], ["d1", "d8"]]) {
      await h.move(a, b); await h.ready();
      check(await h.has("#over-card") && /Checkmate\. You won/.test(await h.text("#over-card")), "either mate in one is accepted (" + a + b + "): " + (await h.has("#stop-card") ? await h.text("#stop-card") : await h.text("#over-card")).slice(0, 70));
      await page.click("#p-again"); await h.ready();
      await stopped();
    }
    // "Show which piece" points at it and leaves the board live.
    await page.click("#p-show");
    check(/highlighted piece/.test(await h.text("#stop-card")) && await h.has("#pboard.play") && await h.has("#pboard .sq.hint"), "after the hint the board still takes a move: " + (await page.locator("#stop-card .btn").allTextContents()).join(" / "));
    check(/Show the move/.test(await h.text("#p-show")), "and the button now offers the move itself");
    await page.click("#p-show");
    const shown = await h.text("#stop-card");
    check(await h.has("#p-best") && /^Play (Qe8#|Rd8#)$/.test(await h.text("#p-best")) && /Habit:/.test(shown), "shown, the better move can be played, with the reason: " + shown.slice(0, 150));
    await page.click("#p-best"); await h.ready();
    check(/Checkmate\. You won/.test(await h.text("#over-card")), "playing it ends the game as it should have ended");
    // The hint, then the player's own find.
    await page.click("#p-again"); await h.ready(); await stopped();
    await page.click("#p-show"); await h.move("d1", "d8"); await h.ready();
    check(/Checkmate\. You won/.test(await h.text("#over-card")), "after the hint the move can be played on the board");
    await h.close();
  }
  {
    // A free queen that three pieces can take: each capture is as good as the engine's own.
    const g = await makeGame("r1b1k2r/ppp2ppp/2n5/3q4/4P3/2N5/PPP2PPP/R2QKB1R w KQkq - 0 1", "1. h3 Qd6", "w", "freequeen");
    const h = await open([g]), { page } = h;
    await h.playHere("freequeen", 0);
    for (const [a, b, san] of [["d1", "d5", "Qxd5"], ["e4", "d5", "exd5"], ["c3", "d5", "Nxd5"]]) {
      await h.move("h2", "h3"); await h.ready();
      const card = await h.has("#stop-card") ? await h.text("#stop-card") : "";
      await h.move(a, b); await h.ready();
      check(/find it/.test(card) && !(await h.has("#stop-card")) && (await h.text("#p-moves")).includes(san), san + " is accepted as the better move and played: " + (await h.has("#stop-card") ? await h.text("#stop-card") : await h.text("#p-moves")).slice(0, 80));
      await page.click("#p-resign"); await page.waitForTimeout(600); await page.click("#p-resign"); await page.click("#p-again"); await h.ready();
    }
    await h.close();
  }

  // ---------- the safety net: "play the reply for them" ----------
  {
    const g = await makeGame("3r1qk1/pbp2ppp/1p6/7Q/8/8/PPP2PPP/2B2RK1 w - - 0 1", "1. Qd5 Rxd5", "w", "hungqueen");
    const h = await open([g]), { page } = h;
    await h.playHere("hungqueen", 0);
    const seen = [];
    for (const [a, b] of [["d8", "d5"], ["b7", "d5"]]) {
      await h.move("h5", "d5"); await h.ready();
      const card = await h.text("#stop-card");
      await h.move(a, b); await h.ready();
      const after = await h.text("#stop-card");
      seen.push(/That is the move you allowed/.test(after) ? "first" : /punishes it just as well/.test(after) ? "equal" : "rejected: " + after.slice(0, 90));
      check(/Play it for them/.test(card) && /Habit:/.test(after) && await h.has("#p-takeback"), "taking the hung queen with " + (a === "d8" ? "the rook" : "the bishop") + " is accepted: " + seen[seen.length - 1]);
      await page.click("#p-takeback"); await h.ready();
    }
    check(seen.slice().sort().join() === "equal,first", "one capture is the engine's, the other is called just as good: " + seen.join(", "));
    await h.close();
  }

  // ---------- games that are given up, left, or resigned while the engine is busy ----------
  {
    const h = await open([], { [LS.gym]: Object.assign(Gym.newState(), { endgames: { krrk: { tries: 2, wins: 2, streak: 2, best: 9 } }, updated: 1 }) }), { page } = h;
    await page.waitForFunction(() => /Tactics/.test(document.querySelector("#view-today").textContent), null, { timeout: 15000 });
    // Resign while the move is still being checked: the game is over and stays over.
    await page.click("#tab-play"); await page.click("#spar-go"); await page.waitForSelector("#pboard"); await h.ready();
    // The second tap has to come half a second after the first, and the engine may be done by then. So the
    // page's clock is moved on instead of waited for: both taps land while the move is being checked.
    await page.evaluate(() => { const real = Date.now.bind(Date); let skew = 0; Date.now = () => real() + skew; window.__later = ms => { skew += ms; }; });
    await h.move("e2", "e4");
    const busy = await h.text("#p-status");
    await page.click("#p-resign"); await page.evaluate(() => window.__later(600)); await page.click("#p-resign");
    await page.waitForTimeout(5000);
    check(/Checking your move|thinking/.test(busy) && await h.has("#over-card") && !(await h.has("#p-status")) && (await h.text("#p-moves")) === "1. e4", "resigning while \"" + busy + "\" ends the game for good: " + (await h.text("#p-moves")));
    const g1 = await h.gym();
    check(g1.spar.length === 0 && !(g1.days[Object.keys(g1.days)[0]] || {}).n, "a game resigned after one move leaves no result behind");
    await page.click("#play-back");
    // Give up an endgame before the first move: no XP, no try, no tick, and the clean run is untouched.
    await page.click("[data-eg=krrk]"); await page.waitForSelector("#pboard"); await h.ready();
    await page.click("#p-resign");
    const hintBox = await page.locator("#p-hint").boundingBox(), stopBox = await page.locator("#p-resign").boundingBox();
    check(!(await h.has("#over-card")) && /Really stop/.test(await h.text("#p-resign")) && stopBox.x - (hintBox.x + hintBox.width) > 40, "one tap on Give up only asks, and the button stands away from Hint: " + (await h.text("#p-resign")));
    // A double tap is one tap made twice: the second half of it is not an answer to the question.
    await page.evaluate(() => { const b = document.querySelector("#p-resign"); b.click(); document.querySelector("#p-resign").click(); });
    check(!(await h.has("#over-card")) && /Really stop/.test(await h.text("#p-resign")), "a double tap on Give up does not end the game");
    await page.waitForTimeout(600);
    await page.click("#p-resign");
    const over = await h.text("#over-card"), g2 = await h.gym();
    check(/You stopped this game/.test(over) && !/XP/.test(over) && g2.endgames.krrk.tries === 2 && g2.endgames.krrk.streak === 2 && !Object.keys(g2.days).some(d => g2.days[d].blocks.endgame || g2.days[d].xp), "giving up before the first move earns and records nothing: " + over.slice(0, 80));
    // Start it, make a move, walk away: that was a try, and the run of clean ones is broken.
    await page.click("#p-again"); await h.ready();
    const fen = (await h.placement()) + " w - - 0 1", m = new Chess(fen).moves({ verbose: true }).find(x => x.piece === "r");
    await h.move(m.from, m.to); await h.ready();
    await page.click("#play-back");
    const g3 = await h.gym(), label = await h.text(".card:has([data-eg=krrk]) .label");
    check(g3.endgames.krrk.tries === 3 && g3.endgames.krrk.streak === 0 && /0 of 3 clean/.test(label), "leaving an endgame that was started counts as a try: " + label);
    await h.close();
  }
  {
    // Hold-the-draw endgames: the engine is the side that tries to win, and says so. In the Philidor its pawn steps to the
    // sixth rank as soon as the king can protect it there, the moment the drill's tip is about (it used to shuffle for
    // fourteen moves, and every such game counted as "clean").
    const h = await open([]), { page } = h;
    await page.click("#tab-play"); await page.click("[data-eg=philidor]"); await page.waitForSelector("#pboard"); await h.ready();
    check(/Hold the draw for 14 moves\. You are Black, the engine tries as hard as it can to win\./.test(await h.text("#view-play")), "the brief of a hold-the-draw endgame says what the engine does: " + (await h.text("#view-play")).slice(0, 160));
    check((await h.placement()) === "4k3/7R/r7/4PK2/8/8/8/8", "Philidor start position");
    await h.move("a6", "b6"); await h.ready();
    check(!(await h.has("#stop-card")) && (await h.placement()) === "4k3/7R/1r2P3/5K2/8/8/8/8", "after a waiting move on the third rank the engine pushes its pawn to e6: " + (await h.placement()));
    await h.move("b6", "b1"); await h.ready();
    const pl = await h.placement();
    check(!(await h.has("#stop-card")) && /^4k3\//.test(pl) && pl.split("/")[2].indexOf("P") >= 0 && pl.split("/")[7].indexOf("r") >= 0, "the rook drops to the far end, the pawn is still there and the game goes on: " + pl);
    await page.click("#play-back");
    await page.click("[data-eg=kqk]"); await page.waitForSelector("#pboard"); await h.ready();
    check(/the engine defends as well as it can/.test(await h.text("#view-play")), "where the player has to win, the engine defends");
    await h.close();
  }
  {
    // The promotion choice can be withdrawn; a finished position cannot be played on.
    const promo = await makeGame("8/4P1k1/8/8/8/8/6K1/8 w - - 0 1", "1. Kf3 Kf7", "w", "promo"), mated = await makeGame("", "1. f3 e5 2. g4 Qh4#", "w", "foolsmate");
    const h = await open([promo, mated]), { page } = h;
    await h.playHere("promo", 0);
    await h.move("e7", "e8");
    const open1 = await h.has("[data-promo=q]");
    // The choice lies over the board: a click on the dimmed board beside it takes the move back.
    await page.click(".promo-pick", { position: { x: 6, y: 6 } });
    check(open1 && !(await h.has("[data-promo=q]")) && (await h.placement()) === "8/4P1k1/8/8/8/8/6K1/8", "a click on the board withdraws the promotion");
    await h.move("e7", "e8"); await page.click("#p-promo-x");
    check(!(await h.has("[data-promo=q]")) && /Your move/.test(await h.text("#p-status")), "so does Cancel");
    await h.move("e7", "e8"); await page.click("#p-resign"); await page.waitForTimeout(600); await page.click("#p-resign");
    check(await h.has("#over-card") && !(await h.has("[data-promo]")), "no promotion choice is left on a finished game");
    await page.click("#p-again"); await h.ready();
    await h.move("e7", "e8"); await page.click("[data-promo=q]"); await h.ready();
    check((await h.text("#p-moves")).startsWith("1. e8=Q"), "and a piece can still be chosen: " + await h.text("#p-moves"));
    await page.click("#tab-games"); await page.click("#back").catch(() => {});
    await page.locator("#view-games [data-g]", { hasText: "foolsmate" }).first().locator("button").first().click();
    await page.waitForSelector("#play-here"); await page.click("[data-go=end]");
    check(await h.has("#play-here[disabled]") && /The game is over in this position/.test(await h.text("#view-games")), "at checkmate there is nothing to play on from, and the page says so");
    await page.click("[data-go=prev]");
    check(await h.has("#play-here:not([disabled])"), "one move earlier there is");
    await h.close();
  }

  // ---------- the workout's bookkeeping ----------
  {
    // Clearing every due mistake must tick the block, not make it vanish.
    const [pg] = Core.readGames(fs.readFileSync(FIXTURE, "utf8"));
    const g = await Core.analyseGame(pg, "w", engine, { depth: 10, themes: S.themes });
    const puzzles = Core.buildView([g], { usernames: ["Tester"] }, S, new Date()).puzzles;
    const h = await open([g]), { page } = h;
    await page.waitForFunction(() => /Your own mistakes/.test(document.querySelector("#view-today").textContent), null, { timeout: 15000 });
    const before = await h.workout();
    await page.click("#view-today [data-block=deck]"); await page.waitForSelector("#tboard");
    let solved = 0;
    for (let i = 0; i < 30 && !(await h.has("#run-again")); i++) {
      const threat = /What is the threat/.test(await h.text("#view-trainer .panel .card h3")), pl = await h.placement("#tboard");
      const pz = puzzles.find(p => (p.kind === "threat") === threat && p.placement === pl);
      if (!pz) { check(false, "a drill on screen matches a stored mistake: " + pl); break; }
      await h.move(pz.solutions[0].slice(0, 2), pz.solutions[0].slice(2, 4), "#tboard");
      for (const f of pz.follow || []) {
        await page.waitForFunction(() => /Now find the next move/.test(document.querySelector("#view-trainer .feedback").textContent), null, { timeout: 5000 });
        await h.move(f.accept[0].slice(0, 2), f.accept[0].slice(2, 4), "#tboard");
      }
      await page.waitForSelector("#next", { timeout: 5000 }); await page.click("#next"); solved++;
    }
    const end = await h.text("#view-trainer .card.good"), after = await h.workout(), state = await h.gym(), day = Object.keys(state.days)[0];
    check(solved === puzzles.length && new RegExp(solved + " of " + solved + " right first time").test(end), "all " + puzzles.length + " due mistakes solved first time: " + end.slice(0, 70));
    check(/\[ \] Your own mistakes/.test(before) && /\[x\] Your own mistakes/.test(after) && state.days[day].blocks.deck === 1 && /for today's workout/.test(end), "the block is ticked and paid, not dropped: " + after);
    check(/Nothing else from your games is due today/.test(await h.text("#view-today .workout")), "and says there is nothing left to review");
    await h.close();
  }
  {
    // A tab left open overnight: what is due moves on with the calendar, without a reload.
    const [pg] = Core.readGames(fs.readFileSync(FIXTURE, "utf8"));
    const g = await Core.analyseGame(pg, "w", engine, { depth: 10, themes: S.themes });
    const puzzles = Core.buildView([g], { usernames: ["Tester"] }, S, new Date()).puzzles, d9 = Gym.dayNum("2026-12-09"), srs = {};
    puzzles.forEach((p, i) => { srs[p.id] = { box: 1, due: d9 + (i ? 1 : 0), seen: 1 }; });
    const h = await open([g], { [LS.srs]: srs }, { time: "2026-12-09T20:00:00Z" }), { page } = h;
    await page.waitForFunction(() => /Your own mistakes/.test(document.querySelector("#view-today").textContent), null, { timeout: 15000 });
    const first = await h.text("#due-count");
    await page.clock.setFixedTime(new Date("2026-12-10T20:00:00Z"));
    await h.workout();
    check(first === "1" && (await h.text("#due-count")) === String(puzzles.length) && new RegExp(puzzles.length + " positions from your games are due").test(await h.text("#view-today .workout")), "the next day, in the same tab, " + puzzles.length + " positions are due (was " + first + ")");
    await h.close();
  }
  {
    // The puzzle file does not arrive: the workout lists only what can run, says why, and recovers on "Try again".
    let block = true;
    const h = await open([], null, { before: ctx => ctx.route("**/data/pack.json", r => block ? r.abort() : r.continue()) }), { page } = h;
    await page.waitForSelector("#view-today #pack-retry", { timeout: 15000 });
    const short = await h.workout();
    check(!/vision|Safe or blunder|Tactics/.test(short) && short.split(" | ").length === 2 && /did not load/.test(await h.text("#view-today")), "without the puzzle file only runnable blocks are listed: " + short);
    block = false;
    await page.click("#pack-retry");
    await page.waitForFunction(() => /Tactics/.test(document.querySelector("#view-today").textContent), null, { timeout: 15000 });
    check(/board vision/.test(await h.workout()) && !(await h.has("#pack-retry")), "\"Try again\" brings the full workout back");
    await h.close();
  }
  {
    // A slow engine start is "could not check yet", never "wrong".
    const fen = "6k1/p4ppp/1p6/q7/8/2N2B2/5PPP/3R2K1 b - - 0 1";
    // The queen can be taken three ways. The drill stores at most two of them; the test plays one it does not store.
    const g = await makeGame(fen, "1... Qd5 2. Bxd5 Kf8", "w", "slow");
    const stored = Gym.punishPuzzles([g])[0].solutions;
    const alt = [["c3", "d5"], ["d1", "d5"], ["f3", "d5"]].filter(m => stored.indexOf(m[0] + m[1]) < 0)[0];
    check(!!alt, "one way to take the queen is not a stored answer: " + stored.join(", ") + " leaves " + (alt || []).join(""));
    const h = await open([g], null, { hash: "#trainer", before: ctx => ctx.route("**/engine/**", async r => { await new Promise(res => setTimeout(res, 14000)); r.continue().catch(() => {}); }) }), { page } = h;
    await page.waitForSelector("[data-run=punish]:not([disabled])", { timeout: 15000 });
    await page.click("[data-run=punish]"); await page.waitForSelector("#tboard");
    await h.move(alt[0], alt[1], "#tboard");
    await page.waitForFunction(() => !/Checking your move/.test(document.querySelector("#view-trainer .feedback").textContent), null, { timeout: 30000 });
    const late = await h.text("#view-trainer .feedback");
    check(/still loading/.test(late) && !/Not the best move/.test(late), "an answer the engine could not check in time is not called wrong: " + late);
    // The same move is tried again until the engine has arrived (both of its files were held back).
    let again = late, tries = 0;
    while (/still loading/.test(again) && tries++ < 12) {
      await page.waitForTimeout(4000);
      await h.move(alt[0], alt[1], "#tboard");
      await page.waitForFunction(() => !/Checking your move/.test(document.querySelector("#view-trainer .feedback").textContent), null, { timeout: 30000 });
      again = await h.text("#view-trainer .feedback");
    }
    check(/Also strong/.test(again) && !/Not the best move/.test(again), "tried again once the engine is up, the equal capture is accepted (after " + tries + " more tries): " + again);
    await h.close();
  }

  // ---------- two devices on one account ----------
  {
    // The account's database is stood in for by one shared store; each device is its own browser profile.
    const db = new Map();
    const MOCK = () => {
      const call = (op, p, d) => window.__dbcall(op, p, d === undefined ? null : JSON.stringify(d)).then(r => r == null ? null : JSON.parse(r));
      const snap = v => ({ exists: v != null, data: () => v });
      const store = { doc: p => ({ get: () => call("get", p).then(snap), set: d => call("set", p, d), "delete": () => call("del", p) }), collection: c => ({ limit: () => ({ get: () => call("list", c).then(xs => ({ docs: xs.map(snap) })) }) }) };
      window.claude = { use: name => name === "db" ? Promise.resolve(store) : Promise.reject(new Error("no " + name)) };
    };
    const device = time => open([], null, { time, before: async ctx => {
      await ctx.exposeBinding("__dbcall", (src, op, p, d) => op === "get" ? (db.has(p) ? db.get(p) : null) : op === "set" ? (db.set(p, d), null) : op === "del" ? (db.delete(p), null) : JSON.stringify([...db.keys()].filter(k => k.startsWith(p + "/")).map(k => JSON.parse(db.get(k)))));
      await ctx.addInitScript(MOCK);
    } });
    const ready = h => h.page.waitForFunction(() => /Tactics/.test(document.querySelector("#view-today").textContent), null, { timeout: 15000 });
    const vision = async h => {
      await h.page.click("#view-today [data-block=vision]"); await h.page.waitForSelector("#tboard");
      for (let k = 0; k < 6; k++) { if (await h.has("[data-count]")) await h.page.click("[data-count='1']"); else await h.page.click("#vision-go"); await h.page.click("#next"); }
    };
    const account = () => JSON.parse(db.get("state/gym") || "null"), blocks = d => Object.keys(((account() || { days: {} }).days[d] || { blocks: {} }).blocks).sort().join("+");
    const laptop = await device("2026-12-07T20:00:00Z"); await ready(laptop);
    await vision(laptop); await laptop.page.waitForTimeout(2600);
    const phone = await device("2026-12-08T08:00:00Z"); await ready(phone);
    await vision(phone); await phone.workout(); await phone.page.click("#view-today [data-block=play]"); await phone.page.waitForTimeout(2600);
    const morning = account().xp;
    check(blocks("2026-12-07") === "vision" && blocks("2026-12-08") === "play+vision", "the account holds Monday (laptop) and Tuesday morning (phone): " + morning + " XP");
    // The laptop tab was never reloaded. Its copy is a day old when it saves.
    await laptop.page.clock.setFixedTime(new Date("2026-12-08T20:00:00Z"));
    await laptop.workout(); await laptop.page.click("#view-today [data-block=play]"); await laptop.page.waitForTimeout(2600);
    check(blocks("2026-12-08") === "play+vision" && account().xp >= morning && account().days["2026-12-08"].n === 6, "a stale tab's save keeps the other device's morning: " + blocks("2026-12-08") + ", " + account().xp + " XP");
    check(/\[x\] Warm-up: board vision/.test(await laptop.workout()), "and the stale tab catches up with it");
    await phone.page.reload(); await ready(phone);
    check(/\[x\] Warm-up: board vision/.test(await phone.workout()) && (await phone.gym()).xp === account().xp, "the phone, reopened, still has its own work");
    await laptop.close(); await phone.close();
  }

  check(errors.length === 0, "no page errors" + (errors.length ? ": " + errors.slice(0, 4).join(" | ") : ""));
  engine.quit(); await browser.close(); server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
