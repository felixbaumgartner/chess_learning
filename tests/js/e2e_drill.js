// Browser checks for the drill runner's verdicts: what it accepts, what it calls wrong, and what it leaves
// open. A forced mate is not "about as good" as a won position, "Also strong" needs a second, deeper look,
// a pawn's promotion is asked for where a phone can see it, and the review schedule survives a second tab.
// Each scenario starts from stored games built here with the app's own analysis and a native engine.
// Usage: node tests/js/e2e_drill.js   (needs Playwright and Stockfish; serves docs/ itself)
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { Chess } = require(path.join(__dirname, "../../docs/app/chess.js"));
const Core = require(path.join(__dirname, "../../docs/app/core.js"));
const { createEngine } = require("./uci.js");
Core.init(Chess);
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
  async function makeGame(fen, moves, color, id, depth) {
    const setup = fen ? `[SetUp "1"]\n[FEN "${fen}"]\n` : "";
    const [pg] = Core.readGames(`[Event "Test"]\n[Site "https://lichess.org/${id}"]\n[Date "2026.12.08"]\n[White "${color === "w" ? "Tester" : id}"]\n[Black "${color === "b" ? "Tester" : id}"]\n[Result "*"]\n${setup}\n${moves} *\n`);
    return Core.analyseGame(pg, color, engine, { depth: depth || 10, themes: S.themes });
  }
  // A fresh browser profile with these games already in its storage. opts.ctx: another tab of an open profile.
  async function open(games, opts) {
    opts = opts || {};
    const ctx = opts.ctx || await browser.newContext({ viewport: opts.viewport || { width: 1100, height: 900 }, timezoneId: "UTC" });
    if (!opts.ctx) {
      const store = {};
      (games || []).forEach(g => { store[g.id] = g; });
      await ctx.addInitScript(s => { if (localStorage.getItem("seeded")) return; localStorage.setItem("seeded", "1"); Object.keys(s).forEach(k => localStorage.setItem(k, JSON.stringify(s[k]))); },
        { [LS.settings]: { usernames: ["Tester"] }, [LS.games]: store });
    }
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push("pageerror: " + e.message));
    page.on("console", m => { if (m.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push("console: " + m.text()); });
    await page.goto(url);
    await page.waitForSelector("#view-today .workout", { timeout: 60000 });
    const h = {
      page, ctx,
      text: async sel => ((await page.textContent(sel)) || "").replace(/\s+/g, " ").trim(),
      has: async sel => (await page.locator(sel).count()) > 0,
      ls: k => page.evaluate(k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, k),
      // Start the round of the player's own positions from the Train tab.
      deck: async () => { await page.click("#tab-trainer"); await page.click('[data-run="deck"]'); await page.waitForSelector("#tboard"); },
      placement: () => page.evaluate(() => {
        const L = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" }, cells = [];
        document.querySelectorAll("#tboard .sq").forEach(el => { const t = el.querySelector("svg.pc title"); let c = ""; if (t) { const w = t.textContent.split(" "); c = w[0] === "white" ? L[w[1]].toUpperCase() : L[w[1]]; } cells[+el.dataset.i] = c; });
        let out = "";
        for (let r = 0; r < 8; r++) { let gap = 0; for (let f = 0; f < 8; f++) { const c = cells[r * 8 + f]; if (!c) gap++; else { out += (gap || "") + c; gap = 0; } } out += (gap || "") + (r < 7 ? "/" : ""); }
        return out;
      }),
      tap: async name => { await page.click(`#tboard .sq[data-i="${sq(name)}"]`); },
      // Play a move and wait until the trainer has said something final about it (the engine check can take a while).
      move: async (a, b) => {
        await h.tap(a); await h.tap(b);
        await page.waitForFunction(() => { const t = (document.querySelector("#view-trainer .feedback") || {}).textContent || ""; return t && !/Checking your move|Your opponent replies/.test(t); }, null, { timeout: 60000 });
        return h.text("#view-trainer .feedback");
      },
      solved: () => h.has("#view-trainer #next"),
      // Bring the drill for this position to the front: the ones before it are looked up and passed.
      seek: async fen => {
        const want = fen.split(" ")[0];
        for (let k = 0; k < 40; k++) {
          if (!(await h.has("#tboard"))) return false;
          if ((await h.placement()) === want) return true;
          await page.click("#giveup"); await page.click("#next"); await page.waitForTimeout(500);
        }
        return false;
      },
      close: () => (opts.ctx ? page.close() : ctx.close())
    };
    return h;
  }

  try {
    // ---- a mate the player missed: only a mate is an answer ----
    const MATE = "6k1/pbp2ppp/1p6/8/1n6/8/PP2QPPP/R2R2K1 w - - 0 1";
    const gMate = await makeGame(MATE, "1. a3 h6", "w", "matemiss");
    const eMate = gMate.errors.find(e => e.ply === 1);
    check(eMate && eMate.theme === "missed_mate" && eMate.solutions.includes("d1d8") && eMate.solutions.includes("e2e8"), "fixture: 1.a3 missed a mate in one (Rd8# or Qe8#)");
    {
      const h = await open([gMate]);
      await h.deck();
      check(await h.seek(MATE), "the missed mate is in the round of the player's own positions");
      const first = await h.move("a1", "c1");
      check(/Not the best move/.test(first) && !(await h.solved()), "a strong move that is not mate is not accepted when a mate in one is on the board: " + first);
      const second = await h.move("h2", "h3");
      check(/Not the best move/.test(second) && !/Also strong/.test(second), "nor is a quiet move that keeps a winning position: " + second);
      const srs0 = (await h.ls(LS.srs)) || {};
      check(!Object.keys(srs0).length, "nothing is filed as solved after two wrong tries");
      const mate = await h.move("e2", "e8");
      check(/Correct/.test(mate) && (await h.solved()), "the other mate in one is accepted: " + mate);
      await h.close();
    }

    // ---- "Also strong" needs a second, deeper look ----
    // Black is two pawns up after 33...Nf6. 33...Bf8 looks nearly as good to a shallow search and is not: White's
    // 34.Qd3 wins the material back.
    const DEEP = "2r1q1k1/B2nbrp1/1p2N2p/2p5/4Q3/P4NP1/1PP2PKP/4R3 b - - 1 33";
    const gDeep = await makeGame(DEEP, "33... Rf4 34. gxf4", "b", "deeplook", 12);
    const eDeep = gDeep.errors.find(e => e.ply === 1);
    check(eDeep && eDeep.solutions[0] === "d7f6" && !eDeep.solutions.includes("e7f8"), "fixture: 33...Rf4 was an error and Nf6 the answer: " + JSON.stringify(eDeep && [eDeep.theme, eDeep.solutions_san]));
    if (eDeep) {
      const h = await open([gDeep]);
      await h.deck();
      check(await h.seek(DEEP), "the position is in the round");
      const said = await h.move("e7", "f8");
      check(!/Also strong/.test(said) && !(await h.solved()), "a move that only a shallow search rates level is not called also strong: " + said);
      const best = await h.move("d7", "f6");
      check(/Correct/.test(best) && (await h.solved()), "the answer itself is still accepted: " + best);
      check(!/reasonable move/.test(said) || (/stronger move/.test(best) && !/first try/.test(best)), "after a look-again the answer is not called a first try: " + best);
      await h.close();
    }

    // ---- a promotion on a phone, and a threat that is a promotion ----
    const PROMO = "8/4P1k1/8/8/8/8/6K1/3r4 w - - 0 1";
    const gPromo = await makeGame(PROMO, "1. Kf3 Re1", "w", "promo");
    const ePromo = gPromo.errors.find(e => e.ply === 1);
    check(ePromo && ePromo.solutions.includes("e7e8q"), "fixture: 1.Kf3 threw away the promotion: " + JSON.stringify(ePromo && ePromo.solutions));
    if (ePromo) {
      const h = await open([gPromo], { viewport: { width: 390, height: 800 } });
      await h.deck();
      check(await h.seek(PROMO), "the promotion drill is in the round");
      await h.page.evaluate(() => document.querySelector("#tboard").scrollIntoView({ block: "start" }));
      await h.tap("e7"); await h.tap("e8");
      const box = await h.page.locator(".promo-pick .card").boundingBox(), board = await h.page.locator("#tboard").boundingBox();
      const seen = box && board && box.y >= board.y - 1 && box.y + box.height <= board.y + board.height + 1 && box.y >= 0 && box.y + box.height <= 800;
      check(seen, "on a phone the choice of piece is on the board, on screen: " + JSON.stringify(box && { y: Math.round(box.y), h: Math.round(box.height) }));
      check(/Choose the piece/.test(await h.text("#view-trainer .feedback")), "and the line next to the board says what is being asked");
      await h.page.click("#t-promo-x");
      check(!(await h.has(".promo-pick")) && !/Choose the piece/.test(await h.text("#view-trainer .feedback")), "Cancel takes the question away again");
      await h.tap("e7"); await h.tap("e8");
      await h.page.click(".promo-pick", { position: { x: 6, y: 6 } });
      check(!(await h.has(".promo-pick")) && !(await h.solved()) && (await h.placement()) === PROMO.split(" ")[0], "so does a tap on the board beside the choice, and no move is made");
      await h.tap("e7"); await h.tap("e8");
      await h.page.click('[data-tpromo="q"]');
      await h.page.waitForSelector("#view-trainer #next", { timeout: 30000 });
      check(/Correct, first try/.test(await h.text("#view-trainer .feedback")), "the queen is the answer, first try");
      await h.close();
    }
    const THREAT = "2k5/8/p7/7Q/5q1P/3p4/PP3PK1/4R3 b - - 0 34";
    const gThreat = await makeGame(THREAT, "34... d2 35. Rd1 Qe4+", "w", "threatpromo");
    const tPromo = gThreat.threats.find(t => t.ply === 2);
    check(tPromo && tPromo.accept.includes("d2e1q"), "fixture: 34...d2 threatens to take the rook and queen: " + JSON.stringify(gThreat.threats.map(t => t.accept)));
    if (tPromo) {
      // The player moved the rook away in the game: a threat that was dealt with, so it is in "Spot the threat".
      const h = await open([gThreat]);
      await h.page.click("#tab-trainer"); await h.page.click('[data-run="threats"]'); await h.page.waitForSelector("#tboard");
      check(await h.seek(tPromo.fen), "the threat drill is in the round");
      await h.tap("d2"); await h.tap("e1");
      await h.page.waitForTimeout(400);
      check(!(await h.has(".promo-pick")), "a threat drill does not ask which piece the pawn becomes");
      check(/Yes, that is the threat/.test(await h.text("#view-trainer .feedback")), "pointing at the capture is the answer");
      await h.close();
    }

    // ---- a round narrowed to one error type is not the day's review; two tabs keep one schedule ----
    const pgs = Core.readGames(fs.readFileSync(FIXTURE, "utf8")), big = await Core.analyseGame(pgs[0], Core.resolveSide(pgs[0], ["Tester", "testuser"]) || "w", engine, { depth: 8, themes: S.themes });
    {
      const h = await open([big, gMate, gPromo]);
      const day = await h.page.evaluate(() => window.CoachGym.dayNum(window.CoachGym.dayKey()));
      await h.deck();
      const chips = await h.page.evaluate(() => Array.from(document.querySelectorAll(".chip[data-filter]")).map(b => b.dataset.filter));
      const total = +(await h.text("#view-trainer .run-head")).replace(/.*of (\d+).*/, "$1") || 0;
      check(chips.length >= 3 && total >= 3, "fixture: several positions of several kinds are due (" + total + " positions, chips " + chips.join(" ") + ")");
      // The narrowest round there is: one error type, a single position.
      let one = null;
      for (const f of chips.filter(x => x !== "all")) {
        await h.page.click(`.chip[data-filter="${f}"]`); await h.page.waitForTimeout(200);
        const n = +(await h.text("#view-trainer .run-head")).replace(/.*of (\d+).*/, "$1") || 0;
        if (n === 1) { one = f; break; }
      }
      check(!!one, "fixture: one error type has a single position due");
      if (one) {
        await h.page.click("#giveup"); await h.page.click("#next"); await h.page.waitForTimeout(400);
        const gym = await h.ls(LS.gym), blocks = ((gym.days || {})[day] || {}).blocks || {};
        check(!blocks.deck, "a round of one position, narrowed to one error type, does not tick off the day's review: " + JSON.stringify(blocks));
      }
      // Two tabs: the second one was opened before the first answered anything.
      const two = await open(null, { ctx: h.ctx });
      await h.page.click("#run-back"); await h.page.click('[data-run="deck"]'); await h.page.waitForSelector("#tboard");
      if (await h.has('.chip[data-filter="all"]')) { await h.page.click('.chip[data-filter="all"]'); await h.page.waitForTimeout(200); }
      await h.page.click("#giveup"); await h.page.click("#next"); await h.page.waitForTimeout(300);
      await h.page.click("#giveup"); await h.page.click("#next"); await h.page.waitForTimeout(300);
      const afterOne = Object.keys((await h.ls(LS.srs)) || {});
      await two.page.click("#tab-trainer"); await two.page.click('[data-run="deck"]'); await two.page.waitForSelector("#tboard");
      // The stale tab answers whatever it is shown.
      await two.page.click("#giveup"); await two.page.click("#next"); await two.page.waitForTimeout(400);
      const afterTwo = Object.keys((await two.ls(LS.srs)) || {});
      check(afterOne.length >= 2 && afterOne.every(id => afterTwo.includes(id)), "an answer in a second tab keeps what the first tab filed (" + afterOne.length + " before, " + afterTwo.length + " after)");
      await two.close(); await h.close();
    }
    // ---- a phone: nothing that is asked for lies below the screen or under another button; and what "Your mistakes" holds ----
    // From a review at 390x844: the first position's Safe / Blunder buttons were at 824 to 880, the Progress and Plan tabs
    // lay under the sticky Add game button, the Games table cut off the result, and 18 of 19 "threats you missed" in the
    // mistakes deck were threats the player had dealt with in the game.
    {
      const pgs = Core.readGames(fs.readFileSync(path.join(__dirname, "../../examples/sample_games.pgn"), "utf8")).slice(0, 2), games = [];
      for (const pg of pgs) games.push(await Core.analyseGame(pg, "w", engine, { depth: 10, themes: S.themes }));
      const W = 390, H = 844, h = await open(games, { viewport: { width: W, height: H } });
      const box = sel => h.page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }, sel);
      const tabs = await h.page.evaluate(() => {
        const add = document.querySelector("#tab-add").getBoundingClientRect();
        return Array.from(document.querySelectorAll("#tabs button[data-view]:not(#tab-add)")).map(b => { const r = b.getBoundingClientRect(); return { view: b.dataset.view, left: Math.round(r.left), right: Math.round(r.right), under: r.left < add.right && r.right > add.left && r.top < add.bottom && r.bottom > add.top }; });
      });
      check(tabs.length === 6 && tabs.every(t => !t.under), "no tab lies under the Add game button: " + JSON.stringify(tabs.filter(t => t.under)));
      check(tabs.filter(t => t.right <= W).length >= 5 && tabs[5].left < W - 16, "the six tabs fit the row, or the last one shows that the row goes on: " + JSON.stringify(tabs.map(t => [t.view, t.left, t.right])));
      const add = await box("#tab-add");
      check(add.l >= 0 && add.r <= W && add.t >= 0 && add.b < 120, "the Add game button is at the top of the screen (" + [add.l, add.t, add.r, add.b].map(Math.round).join(",") + ")");
      await h.page.click("#tab-add"); await h.page.waitForSelector("#view-add:not([hidden])"); check(true, "and it opens the Add view");
      // A drill's first position: the buttons that answer it are on the screen without scrolling.
      await h.page.click("#tab-trainer"); await h.page.click('[data-run="safe"]'); await h.page.waitForSelector("[data-safe]"); await h.page.waitForTimeout(300);
      let ans = await box('[data-safe="blunder"]'), brd = await box("#tboard");
      check(ans.t >= 0 && ans.b <= H, "safe or blunder: the first position's answer buttons are on the screen (" + Math.round(ans.t) + " to " + Math.round(ans.b) + " of " + H + ")");
      check(brd.t >= 0 && brd.b <= H, "and so is its board (" + Math.round(brd.t) + " to " + Math.round(brd.b) + ")");
      await h.page.click("#run-back"); await h.page.click('[data-run="deck"]'); await h.page.waitForSelector("#tboard"); await h.page.waitForTimeout(300);
      ans = await box("#giveup"); brd = await box("#tboard");
      check(ans.t >= 0 && ans.b <= H && brd.t >= 0, "your mistakes: the first position's board and buttons are on the screen (board from " + Math.round(brd.t) + ", buttons to " + Math.round(ans.b) + ")");
      // What the deck holds, and how long a round from the Train tab is.
      const v = Core.buildView(games, { usernames: ["Tester"] }, S, new Date());
      check(v.puzzles.length > 0 && v.spotted.length > 0 && !v.puzzles.some(p => p.kind === "threat" && p.handled), "fixture: " + v.puzzles.length + " mistakes and " + v.spotted.length + " threats that were dealt with");
      const head = await h.text("#view-trainer .run-head"), of = +(/ of (\d+)/.exec(head) || [])[1];
      check(of === Math.min(10, v.puzzles.length), "a round from the Train tab is at most ten positions: " + head + " (" + v.puzzles.length + " due)");
      await h.page.click("#run-back");
      const cardDeck = await h.text('#view-trainer .card:has([data-run="deck"])'), cardThreat = await h.text('#view-trainer .card:has([data-run="threats"])');
      check(cardDeck.includes(v.puzzles.length + " due now") && cardDeck.includes(v.puzzles.length + (v.puzzles.length === 1 ? " position" : " positions") + " from your own games"), "\"Your mistakes\" holds no threat the player dealt with in the game: " + cardDeck.slice(0, 90));
      check(/Spot the threat/.test(cardThreat) && cardThreat.includes(v.spotted.length + (v.spotted.length === 1 ? " position" : " positions")), "those are a drill of their own: " + cardThreat.slice(0, 60));
      await h.page.click('[data-run="threats"]'); await h.page.waitForSelector("#tboard");
      check(/Spot the threat/.test(await h.text("#view-trainer .run-head")) && /What is the threat\?/.test(await h.text("#view-trainer")), "and it asks for the threat: " + (await h.text("#view-trainer .run-head")));
      // The list of games: the result is in sight without scrolling sideways.
      await h.page.click("#tab-games"); await h.page.waitForSelector("#view-games table");
      const tbl = await h.page.evaluate(() => { const w = document.querySelector("#view-games .tbl-wrap").getBoundingClientRect(), c = document.querySelector("#view-games tbody .pill").getBoundingClientRect(); return { th: Array.from(document.querySelectorAll("#view-games thead th")).map(x => x.textContent), right: Math.round(c.right), wrap: Math.round(w.right) }; });
      check(tbl.th[2] === "Result" && tbl.right <= tbl.wrap, "the Games table shows the result without scrolling (" + tbl.right + " of " + tbl.wrap + "): " + tbl.th.join(", "));
      await h.close();
    }
    // ---- a short phone, and the same phone turned sideways ----
    // From a review at 360x640: the verdict on a drill move and the safety net's stop landed below the screen (the player saw
    // their move and nothing else), the board was taller than a phone held sideways, and a move tapped in a review's move list
    // changed a board far above the screen.
    {
      const pgs = Core.readGames(fs.readFileSync(path.join(__dirname, "../../examples/sample_games.pgn"), "utf8")).slice(0, 2), games = [];
      for (const pg of pgs) games.push(await Core.analyseGame(pg, "w", engine, { depth: 10, themes: S.themes }));
      const W = 360, H = 640, h = await open(games, { viewport: { width: W, height: H } });
      const box = sel => h.page.evaluate(s => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { t: r.top, b: r.bottom, h: r.height }; }, sel);
      const shown = b => !!b && b.t >= 0 && b.b <= H;
      await h.page.click("#tab-trainer"); await h.page.click('[data-run="deck"]'); await h.page.waitForSelector("#tboard"); await h.page.waitForTimeout(300);
      await h.page.click("#giveup"); await h.page.waitForSelector("#next"); await h.page.waitForTimeout(200);
      const fb = await box("#view-trainer .feedback"), nx = await box("#next");
      check(shown(fb) && shown(nx), "360x640: once a drill position is decided its verdict and Next are on the screen (" + JSON.stringify([fb, nx].map(b => b && [Math.round(b.t), Math.round(b.b)])) + ")");
      // A review: a move tapped in the list brings the board back.
      await h.page.click("#tab-games"); await h.page.waitForSelector("tr.click"); await h.page.click("tr.click"); await h.page.waitForSelector("#rboard");
      await h.page.locator("#movelist button").nth(9).scrollIntoViewIfNeeded(); await h.page.locator("#movelist button").nth(9).click(); await h.page.waitForTimeout(200);
      const rb = await box("#rboard");
      check(rb && rb.t >= 0 && rb.t < H / 2, "a move tapped in the move list brings the board into view (board top " + (rb && Math.round(rb.t)) + ")");
      // Sideways: the whole board fits the height of the screen.
      await h.page.setViewportSize({ width: H, height: W }); await h.page.waitForTimeout(300);
      const side = await box("#rboard");
      check(side && side.h <= W, "a phone turned sideways: the board fits the screen's height (" + (side && Math.round(side.h)) + " of " + W + ")");
      // Sparring at 360x640: the game opens with the board and the status line on the screen.
      await h.page.setViewportSize({ width: W, height: H }); await h.page.click("#tab-play"); await h.page.waitForSelector("#spar-go"); await h.page.click("#spar-go");
      await h.page.waitForFunction(() => /Your move|thinking/.test((document.querySelector("#p-status") || {}).textContent || ""), null, { timeout: 60000 });
      const pb = await box("#pboard"), ps = await box("#p-status");
      check(shown(pb) && shown(ps), "a sparring game opens with its board and status line on the screen (" + JSON.stringify([pb, ps].map(b => b && [Math.round(b.t), Math.round(b.b)])) + ")");
      await h.close();
    }
  } catch (e) {
    failed++;
    console.log("FAIL the run stopped: " + (e.stack || e.message));
  }
  check(!errors.length, "no page errors" + (errors.length ? ": " + errors.slice(0, 5).join(" | ") : ""));
  await browser.close(); engine.quit(); server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
