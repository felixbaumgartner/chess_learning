// End-to-end check of the app in a real browser: the daily workout and its drills, upload and review of a
// game, the trainer on the player's own mistakes, sparring with the safety net, import by username.
// Usage: node tests/js/e2e.js [screenshot-dir]   (needs Playwright; serves docs/ itself)
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { Chess } = require(path.join(__dirname, "../../docs/app/chess.js"));
const ROOT = path.join(__dirname, "../../docs"), FIXTURE = path.join(__dirname, "../fixtures/lichess_blitz.pgn");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const shots = process.argv[2];

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split(/[?#]/)[0]).replace(/\/$/, "/index.html"));
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
const sq = x => (8 - +x[1]) * 8 + (x.charCodeAt(0) - 97);
// The games this browser holds. Only call it once the app has opened its database.
const storedGames = page => page.evaluate(() => new Promise(res => { const rq = indexedDB.open("chess-coach"); rq.onsuccess = () => { const db = rq.result, all = db.transaction("games").objectStore("games").getAll(); all.onsuccess = () => { db.close(); res(all.result); }; }; rq.onerror = () => res([]); }));

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  // The stand-in for chess.com answers 404 for an unknown player; the browser logs that, and it is expected.
  page.on("console", m => { if (m.type() === "error" && !/status of 404/.test(m.text())) errors.push("console: " + m.text()); });
  const check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) process.exitCode = 1; };
  const text = async sel => ((await page.textContent(sel)) || "").replace(/\s+/g, " ").trim();
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + ".png"), fullPage: true }); };
  const move = async (board, a, b) => { await page.click(`${board} .sq[data-i="${sq(a)}"]`); await page.click(`${board} .sq[data-i="${sq(b)}"]`); };
  // The piece placement on a board, read back from the page.
  const placement = board => page.evaluate(sel => {
    const L = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" }, cells = [];
    document.querySelectorAll(sel + " .sq").forEach(el => { const t = el.querySelector("svg.pc title"); let c = ""; if (t) { const w = t.textContent.split(" "); c = w[0] === "white" ? L[w[1]].toUpperCase() : L[w[1]]; } cells[+el.dataset.i] = c; });
    let out = "";
    for (let r = 0; r < 8; r++) { let gap = 0; for (let f = 0; f < 8; f++) { const c = cells[r * 8 + f]; if (!c) gap++; else { out += (gap || "") + c; gap = 0; } } out += (gap || "") + (r < 7 ? "/" : ""); }
    return out;
  }, board);
  const yourMove = () => page.waitForFunction(() => /Your move/.test((document.querySelector("#p-status") || {}).textContent || "") || document.querySelector("#stop-card") || document.querySelector("#over-card"), null, { timeout: 90000 });

  // The chess.com import is tested against a stand-in for their public API.
  const IMPORT_PGN = '[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.12.05"]\n[White "Tester"]\n[Black "Rival"]\n[Result "0-1"]\n[WhiteElo "1104"]\n[BlackElo "1120"]\n[TimeControl "900+10"]\n[Link "https://www.chess.com/game/live/987654321"]\n\n1. e4 e5 2. Bc4 Nf6 3. Ba6 bxa6 0-1\n';
  await page.route("https://api.chess.com/**", route => {
    const u = route.request().url(), cors = { "access-control-allow-origin": "*" };
    if (/\/player\/nobody\//.test(u)) return route.fulfill({ status: 404, headers: cors, contentType: "application/json", body: "{}" });
    if (/\/games\/archives$/.test(u)) return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ archives: ["https://api.chess.com/pub/player/tester/games/2026/12"] }) });
    return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ games: [{ url: "https://www.chess.com/game/live/987654321", pgn: IMPORT_PGN, end_time: 1796000000, rules: "chess", time_class: "rapid" }] }) });
  });
  const LICHESS_PGN = '[Event "Rated Rapid game"]\n[Site "https://lichess.org/AbCd1234"]\n[Date "2026.12.06"]\n[White "Rival2"]\n[Black "Tester"]\n[Result "1-0"]\n[UTCDate "2026.12.06"]\n[UTCTime "18:00:00"]\n[WhiteElo "1500"]\n[BlackElo "1480"]\n[TimeControl "600+0"]\n[Termination "Normal"]\n\n1. e4 e5 2. Qh5 Ke7 3. Qxe5# 1-0\n';
  await page.route("https://lichess.org/**", route => route.fulfill({ headers: { "access-control-allow-origin": "*" }, contentType: "application/x-chess-pgn", body: /\/user\/Tester\?/.test(route.request().url()) ? LICHESS_PGN : "" }));

  // ---- first open: the workout is there before any game is ----
  await page.goto(url);
  await page.waitForFunction(() => /Tactics/.test(document.querySelector("#view-today").textContent), null, { timeout: 10000 });
  check(await page.locator("#view-today .workout li").count() >= 5, "first open shows today's workout: " + (await page.locator("#view-today .workout strong").allTextContents()).join(" | "));
  check(await page.locator("#view-today .empty").count() === 1, "and asks for the player's games");
  await shot("app-today");

  // Board vision from the workout: six boards, then the block is ticked off and the streak starts.
  await page.click("#view-today [data-block=vision]");
  await page.waitForSelector("#tboard", { timeout: 5000 });
  for (let k = 0; k < 6; k++) {
    if (await page.locator("[data-count]").count()) await page.click("[data-count='1']");
    else { await page.locator("#tboard .sq:has(svg.pc)").first().click(); await page.click("#vision-go"); }
    if (k === 0) check(/Correct|Not quite/.test(await text("#view-trainer .feedback")) && await page.locator("#view-trainer .panel .card").count() === 2, "a vision answer is marked and explained: " + await text("#view-trainer .panel .card:nth-of-type(2)"));
    await page.click("#next");
  }
  check(/Run complete/.test(await text("#view-trainer")) && /for today's workout/.test(await text("#view-trainer")), "the run ends with a summary: " + (await text("#view-trainer .card")).slice(0, 110));
  await page.click("#tab-today");
  await page.waitForSelector("#view-today .workout li.done", { timeout: 5000 });
  check(await page.locator("#view-today .workout li.done").count() === 1 && /^Streak\s*1\s*day/.test(await text("#view-today .stats")), "the block is ticked off and the streak starts: " + (await text("#view-today .stats")).slice(0, 40));
  check((await text("#streak")).includes("1-day streak"), "the streak shows in the header: " + await text("#streak"));

  // Safe or blunder, on the built-in pack while there are no games.
  await page.click("#tab-trainer");
  await page.click("#run-back");
  await page.click("[data-run=safe]");
  await page.waitForSelector("#tboard svg.arrow", { timeout: 5000 });
  check(/wants to play/.test(await text("#view-trainer .panel .card")), "safe or blunder shows the move as an arrow: " + (await text("#view-trainer .panel h3")));
  await shot("app-safe");
  await page.click("[data-safe=blunder]");
  check(/^(Right|No)\. This move (is a blunder|is sound)\.$/.test(await text("#view-trainer .feedback")), "the verdict follows: " + await text("#view-trainer .feedback") + " " + (await text("#view-trainer .panel .card:nth-of-type(2)")).slice(0, 80));
  await page.click("#run-back");

  // A puzzle from the tactics pack, solved on the board. The shown position identifies the record.
  const pack = JSON.parse(fs.readFileSync(path.join(ROOT, "data/pack.json"), "utf8")).filter(r => r.t);
  const after = r => { const ch = new Chess(r.pre); ch.move({ from: r.last.slice(0, 2), to: r.last.slice(2, 4), promotion: r.last[4] }); return ch.fen().split(" ")[0]; };
  await page.click("[data-run=pack]:not([data-pack])");
  await page.waitForSelector("#tboard", { timeout: 5000 });
  const shown = await placement("#tboard"), rec = pack.find(r => after(r) === shown);
  check(!!rec, "a pack puzzle is on the board (" + pack.length + " in the pack)");
  if (rec) {
    for (let k = 0; k < rec.sol.length; k += 2) {
      await move("#tboard", rec.sol[k].slice(0, 2), rec.sol[k].slice(2, 4));
      if (k + 2 < rec.sol.length) await page.waitForFunction(() => document.querySelector("#view-trainer .feedback").textContent.includes("next move"), null, { timeout: 5000 });
    }
    check((await text("#view-trainer .feedback")).includes("Correct, first try"), "playing the stored line solves it (" + rec.t + ", " + rec.sol.join(" ") + ")");
    check((await text("#view-trainer .card.good")).length > 20, "with the reason: " + (await text("#view-trainer .card.good")).slice(0, 100));
    const rating = await page.evaluate(() => JSON.parse(localStorage.getItem("chess-coach-gym-v1")).rating);
    check(rating > 900, "the trainer rating goes up: " + rating);
  }
  await shot("app-pack");
  await page.click("#run-back");
  check(await page.locator("#view-trainer [data-run=deck]").count() === 0 && await page.locator("#view-trainer [data-run=punish][disabled]").count() === 1, "drills that need games say so until there are some");

  // ---- adding a game ----
  await page.click("#tab-today");
  await page.click("#view-today [data-goto=add]");
  await page.waitForSelector("#pgn-file", { state: "attached", timeout: 5000 });
  check(true, "add-game view opens");

  // Bad input gets a clear message.
  await page.fill("#pgn-text", "hello there");
  await page.click("#pgn-go");
  check((await page.textContent("#add-live")).includes("No game found"), "nonsense text is rejected with a reason");
  await page.fill("#pgn-text", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  await page.click("#pgn-go");
  check((await page.textContent("#add-live")).includes("FEN"), "a bare FEN is explained");

  // Upload the real file: both players are 'Anonymous', so the app must ask.
  const t0 = Date.now();
  await page.setInputFiles("#pgn-file", FIXTURE);
  await page.waitForSelector("[data-side=w]", { timeout: 10000 });
  check(true, "asks which side when names cannot tell");
  await page.click("[data-side=w]");
  await page.waitForSelector("#rboard", { timeout: 240000 });
  console.log("     analysis took " + ((Date.now() - t0) / 1000).toFixed(1) + "s");
  const head = await page.textContent("#view-games h2");
  check(/Anonymous \(White\) vs Anonymous: Loss by resignation/.test(head), "review opens: " + head);
  const chips = await page.locator("#view-games .chips .chip").allTextContents();
  check(chips.some(c => c.startsWith("15.Bxf7+")), "15.Bxf7+ is flagged: " + chips.join(", "));
  const card = await page.textContent("#view-games .panel .card");
  check(/blunder|mistake/i.test(card), "opens on the costliest error: " + card.slice(0, 90));
  await shot("app-review");
  // A move that is no error: the engine's score in words a club player can read, and nothing after the mate.
  await page.click("#view-games [data-go=start]"); await page.click("#view-games [data-go=next]");
  const plain = await page.textContent("#view-games .panel .card");
  check(/score after the move: [+-]\d+\.\d \(in pawns; plus means White is better\)\./.test(plain) && !/White's view|eval/i.test(plain), "an ordinary move shows the engine's score in plain words: " + plain.slice(0, 130));

  await page.click("#tab-progress");
  await page.waitForSelector("#view-progress .focus", { timeout: 5000 });
  const prog = await text("#view-progress");
  check(prog.includes("What to work on now"), "progress has a focus list");
  check(prog.includes("What decided the games you did not win") && prog.includes("15.Bxf7+"), "and names the error that decided the lost game");
  check(prog.includes("Accuracy by drill") && prog.includes("Board vision"), "and shows the training done so far");
  check(await page.textContent("#due-count") !== "0", "trainer has due positions: " + await page.textContent("#due-count"));
  await shot("app-progress");

  // Persistence: reload and the game is still there, and so is the training progress.
  await page.reload();
  await page.waitForSelector("#view-progress .stats", { timeout: 5000 });
  await page.click("#tab-today");
  await page.waitForSelector("#view-today .workout", { timeout: 5000 });
  check(await page.locator("#view-today .workout li.done").count() >= 1 && await page.locator("#view-today .empty").count() === 0, "workout progress survives a reload, and the plan now uses the game");
  check((await page.locator("#view-today .workout strong").allTextContents()).includes("Your own mistakes"), "the workout now includes the player's own mistakes");
  await page.click("#tab-games");
  await page.waitForSelector("tr.click", { timeout: 5000 });
  check(await page.locator("tr.click").count() === 1, "game survives a reload");

  // Uploading the same game again is recognised.
  await page.click("#tab-add");
  await page.waitForSelector("#drop", { timeout: 5000 });
  await page.setInputFiles("#pgn-file", FIXTURE);
  await page.waitForTimeout(1500);
  const live = await page.textContent("#add-live");
  check(live.includes("already analysed"), "duplicate upload is recognised: " + live);

  // Trainer works on the uploaded game's mistakes.
  await page.click("#tab-trainer");
  await page.click("[data-run=deck]");
  await page.waitForSelector("#tboard", { timeout: 5000 });
  check(await page.locator("#tboard .sq").count() === 64, "trainer shows a board");
  // The Claude viewer marks the page root with data-theme; trainer buttons must still work.
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.locator("#view-trainer .chip[data-filter]:not([data-filter=all]):not([data-filter=threat])").first().click();
  await page.click("#hint");
  check(await page.locator("#tboard .sq.hint").count() === 1, "hint highlights a piece with data-theme set on the root");
  await page.click("#giveup");
  check(await page.locator("#view-trainer .card.good").count() === 1, "show the answer reveals the solution");
  await page.click("[data-step='1']");
  check(await page.locator("#tboard .sq").count() === 64, "the solution line can be stepped through");
  await page.click("#next");
  check(await page.locator("#tboard").count() === 1, "next position loads");
  const chip = page.locator("#view-trainer .chip[data-filter]").nth(1);
  await chip.click();
  check(await page.locator("#view-trainer .chip[aria-pressed=true]").count() === 1 && await page.locator("#tboard").count() === 1, "theme filter keeps a board on screen");
  await page.click("#view-trainer .chip[data-filter=all]");
  await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));

  // Spot-the-threat drill: play the opponent's threatening move. The threats this player dealt with in the game are
  // not among "Your mistakes": they have a card of their own on the Train tab.
  check(await page.locator("#view-trainer .chip[data-filter=threat]").count() === 0, "a threat that was dealt with in the game is not filed under the player's mistakes");
  await page.click("#run-back");
  check(/\d+ positions?/.test(await text("#view-trainer .cards .card:has([data-run=threats])")), "the threats in the opponent's moves become a drill: " + (await text("#view-trainer .cards .card:has([data-run=threats])")).slice(0, 40));
  await page.click("[data-run=threats]");
  await page.waitForSelector("#tboard", { timeout: 5000 });
  const prompt = await page.textContent("#view-trainer .panel .card");
  check(/What is the threat\?/.test(prompt), "threat drill is offered: " + prompt.slice(0, 110));
  const stored = (await storedGames(page))[0];
  check(await page.evaluate(() => localStorage.getItem("chess-coach-games-v1")) === null, "games are kept in IndexedDB, not in localStorage");
  const th = stored.threats.find(t => prompt.includes("just played " + t.last_label + "."));
  check(!!th, "the drill matches a stored threat (" + stored.threats.length + " found in the game)");
  await page.click(`#tboard .sq[data-i="${sq(th.played_san ? th.accept[0].slice(2, 4) : "a1")}"]`); // a square that is not the opponent's piece: ignored
  await move("#tboard", th.accept[0].slice(0, 2), th.accept[0].slice(2, 4));
  check((await page.textContent("#view-trainer .feedback")).includes("that is the threat"), "clicking the opponent's move solves it");
  check((await page.textContent("#view-trainer .card.good")).includes("In the game you played"), "the answer says what you did about it");
  await page.click("#run-back");

  // Punish it: the opponent's mistakes from the same game, the other side of the coin.
  const punish = await text("#view-trainer .cards .card:has([data-run=punish])");
  check(/\d+ positions?/.test(punish), "the opponent's mistakes become a drill: " + punish.slice(0, 40));
  await page.click("[data-run=punish]");
  await page.waitForSelector("#tboard", { timeout: 5000 });
  check(/That was a mistake\. Find the move that punishes it\./.test(await text("#view-trainer .panel .card")), "punish drill asks for the punishment: " + (await text("#view-trainer .panel .card")).slice(0, 90));
  await page.click("#giveup");
  check((await text("#view-trainer .card.good")).includes("In the game you played"), "and compares with what was played: " + (await text("#view-trainer .card.good")).slice(0, 120));
  await page.click("#run-back");

  // ---- sparring with the safety net, from a position of the reviewed game ----
  // Replaying the game's own blunder: the net stops it and asks for the opponent's reply.
  const blunder = stored.errors.find(e => e.label === "15.Bxf7+");
  await page.click("#tab-games"); await page.waitForSelector("tr.click", { timeout: 5000 });
  await page.click("tr.click button");
  await page.click(`#view-games .chips .chip[data-ply="${blunder.ply}"]`);
  await page.click("[data-go=prev]");
  await page.click("#play-here");
  await page.waitForSelector("#pboard", { timeout: 5000 });
  await yourMove();
  check(/Your move/.test(await text("#p-status")), "play on from a game position: the engine is ready");
  await move("#pboard", blunder.played_uci.slice(0, 2), blunder.played_uci.slice(2, 4));
  await yourMove();
  const stop = await page.locator("#stop-card").count() ? await text("#stop-card") : "";
  check(/Stop\. 15\.Bxf7\+ is a (blunder|mistake)/.test(stop) && /Play it for them/.test(stop), "the safety net stops the blunder and asks for the reply: " + stop.slice(0, 120));
  await shot("app-safety-net");
  await page.click("#p-show");
  const told = await text("#stop-card");
  check(/Habit:/.test(told) && await page.locator("#p-takeback").count() === 1, "then explains it in the review's words: " + told.slice(0, 160));
  await page.click("#p-takeback");
  check(/The move is back/.test(await text("#p-status")) && !(await text("#view-play")).includes("Bxf7"), "the move can be taken back");
  await page.click("#p-hint");
  await page.waitForSelector("#pboard .sq.hint", { timeout: 20000 });
  check(true, "a hint marks the piece the engine would move");
  await page.click("#p-hint"); await page.waitForTimeout(400);
  await page.click("#p-resign"); await page.waitForTimeout(600); await page.click("#p-resign");
  check(/You stopped this game/.test(await text("#over-card")) && /stopped you 1 time/.test(await text("#over-card")), "the game summary counts the stops: " + (await text("#over-card")).slice(0, 120));
  check(/Hints used: 1\./.test(await text("#over-card")), "asking twice about the same move is one hint: " + (await text("#over-card")).slice(0, 160));
  await page.click("#play-back");

  // Endgame gym: a basic mate against the engine's best defence.
  check(await page.locator("#view-play [data-eg]").count() === 7, "the endgame gym lists seven endings");
  await page.click("[data-eg=krrk]");
  await page.waitForSelector("#pboard", { timeout: 5000 });
  await yourMove();
  const kings = (await placement("#pboard")).replace(/[^KkR]/g, "").split("").sort().join("");
  check(kings === "KRRk" && /Checkmate the king/.test(await text("#view-play .panel .card")), "two-rook mate starts from a fresh position");
  await page.click("#p-resign"); await page.waitForTimeout(600); await page.click("#p-resign");
  const gaveUp = await text("#over-card");
  check(/You stopped this game/.test(gaveUp) && !/XP/.test(gaveUp) && !/[1-3] of 3/.test(gaveUp), "giving up before a move earns nothing and does not count towards learning it: " + gaveUp.slice(0, 100));
  await page.click("#play-back");
  const krrkCard = await page.locator("#view-play .card", { has: page.locator("[data-eg=krrk]") }).first().textContent();
  check(/win it/.test(krrkCard) && !/of 3 clean/.test(krrkCard), "and the ending is still listed as not tried: " + krrkCard.replace(/\s+/g, " ").slice(0, 60));

  // Rating typed in by hand drives the goal bar.
  await page.click("#tab-add"); await page.waitForSelector("#set-now", { timeout: 5000 });
  await page.selectOption("#set-cat", "blitz"); await page.fill("#set-now", "1075"); await page.click("#set-save");
  await page.waitForFunction(() => document.querySelector("#goal").textContent.includes("1075"), null, { timeout: 5000 });
  check((await page.textContent("#goal")).includes("latest blitz rating"), "typed-in rating shows in the goal bar: " + (await page.textContent("#goal")).slice(0, 60));
  await page.click("#tab-progress"); await page.waitForSelector("#view-progress .focus", { timeout: 5000 });
  check((await page.textContent("#view-progress")).includes("By time control"), "progress splits by time control");

  // A game stored by an older version of the app is re-analysed on load.
  await page.evaluate(() => new Promise(res => { const rq = indexedDB.open("chess-coach"); rq.onsuccess = () => { const db = rq.result, st = db.transaction("games", "readwrite").objectStore("games"), all = st.getAll(); all.onsuccess = () => { all.result.forEach(x => { delete x.v; delete x.threats; x.coach_notes = "keep me"; st.put(x); }); }; st.transaction.oncomplete = () => { db.close(); res(); }; }; }));
  await page.reload();
  let upg = null;
  for (let k = 0; k < 240 && !(upg && upg.v >= 2 && Array.isArray(upg.threats)); k++) { await page.waitForTimeout(500); upg = (await storedGames(page))[0]; }
  const up = { notes: upg.coach_notes, hidden: await page.evaluate(() => document.querySelector("#work-banner").hidden) };
  check(upg.v >= 2 && Array.isArray(upg.threats), "a game stored by an older version is analysed again");
  check(up.notes === "keep me", "old game upgraded in place, coach notes kept");
  await page.waitForFunction(() => document.querySelector("#work-banner").hidden, null, { timeout: 10000 });

  // Multi-move drill: a knight fork that takes two moves to cash in.
  await page.click("#tab-add"); await page.waitForSelector("#pgn-text", { timeout: 5000 });
  await page.fill("#pgn-text", '[SetUp "1"]\n[FEN "6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1 b - - 0 1"]\n\n1... h6 2. Kg2 Kh7 *');
  await page.click("#pgn-go");
  await page.waitForSelector("[data-side=b]", { timeout: 10000 }); await page.click("[data-side=b]");
  await page.waitForSelector("#rboard", { timeout: 120000 });
  await page.click("#tab-trainer");
  await page.click("[data-run=deck]");
  await page.waitForSelector("#tboard", { timeout: 5000 });
  await page.click("#view-trainer .chip[data-filter=missed_tactic]");
  for (let k = 0; k < 6 && !(await page.textContent("#view-trainer .panel .card")).includes("moves deep"); k++) { await page.click("#giveup"); await page.click("#next"); }
  check((await page.textContent("#view-trainer .panel .card")).includes("moves deep"), "a multi-move drill is offered");
  await move("#tboard", "e5", "f3");
  await page.waitForFunction(() => document.querySelector("#view-trainer .feedback").textContent.includes("next move"), null, { timeout: 5000 });
  check(true, "after the first move the opponent replies and a second move is asked for");
  await move("#tboard", "f3", "d2");
  check((await page.textContent("#view-trainer .feedback")).includes("Correct"), "second move completes the drill: " + await page.textContent("#view-trainer .feedback"));
  await page.click("#run-back");

  // The same position against the engine: playing past the fork is stopped, and the win has to be found.
  await page.click("#tab-games"); await page.waitForSelector("tr.click", { timeout: 5000 });
  let startPos = "";
  for (let i = 0, n = await page.locator("tr.click").count(); i < n; i++) {
    await page.locator("tr.click button").nth(i).click();
    await page.waitForSelector("#rboard", { timeout: 5000 });
    await page.click("[data-go=start]");
    startPos = await placement("#rboard");
    if (startPos === "6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1") break;
    await page.click("#back");
  }
  if (startPos === "6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1") {
    await page.click("#play-here");
    await page.waitForSelector("#pboard", { timeout: 5000 });
    await yourMove();
    await move("#pboard", "h7", "h6");
    await yourMove();
    const miss = await page.locator("#stop-card").count() ? await text("#stop-card") : "";
    check(/much stronger move/.test(miss) && (await placement("#pboard")) === startPos, "a missed win is stopped too, with the move put back: " + miss.slice(0, 90));
    await move("#pboard", "e5", "f3");
    await page.waitForFunction(() => !document.querySelector("#stop-card") && /Nf3\+/.test((document.querySelector("#p-moves") || {}).textContent || ""), null, { timeout: 60000 });
    check(true, "finding it plays it, and the game goes on: " + await text("#p-moves"));
    await page.click("#play-back");
  } else check(false, "could not open the fork game at its first position: " + startPos);

  // Import by username, against the stand-in for chess.com.
  await page.click("#tab-add"); await page.waitForSelector("#imp-user", { timeout: 5000 });
  await page.fill("#imp-user", "nobody"); await page.click("#imp-go");
  await page.waitForFunction(() => /no player called nobody/.test(document.querySelector("#imp-note").textContent), null, { timeout: 5000 });
  check(true, "an unknown username is reported as such");
  await page.fill("#imp-user", "Tester"); await page.selectOption("#imp-n", "5"); await page.click("#imp-go");
  await page.waitForSelector("#rboard", { timeout: 120000 });
  const imported = await page.textContent("#view-games h2");
  check(/Tester \(White[^)]*\) vs Rival/.test(imported), "a game is fetched by username and reviewed without asking for the side: " + imported);
  check((await page.evaluate(() => JSON.parse(localStorage.getItem("chess-coach-settings-v1")).usernames)).includes("Tester"), "the username is remembered");
  await page.click("#tab-add"); await page.waitForSelector("#imp-user", { timeout: 5000 });
  await page.click("#imp-go");
  await page.waitForFunction(() => /No new games/.test(document.querySelector("#imp-note").textContent), null, { timeout: 5000 });
  check(true, "importing again finds nothing new");
  await page.selectOption("#imp-site", "lichess"); await page.click("#imp-go");
  await page.waitForFunction(() => /Tester \(Black/.test((document.querySelector("#view-games h2") || {}).textContent || ""), null, { timeout: 120000 });
  check(true, "and the same works for Lichess: " + await text("#view-games h2"));

  // Delete.
  await page.click("#tab-games"); await page.waitForSelector("tr.click", { timeout: 5000 });
  const before = await page.locator("tr.click").count();
  await page.click("tr.click button");
  await page.click("#del-game"); await page.click("#del-game");
  await page.waitForTimeout(300);
  check(await page.locator("tr.click").count() === before - 1, "a game can be deleted (" + before + " before)");

  // Phone width: nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 800 });
  for (const tab of ["add", "today", "trainer", "play", "progress"]) {
    await page.click("#tab-" + tab);
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 0, "no sideways scroll on a phone: " + tab + " (overflow " + overflow + ")");
    await shot("app-" + tab + "-phone");
  }
  const box = await page.locator("#tab-add").boundingBox();
  check(box.x >= 0 && box.x + box.width <= 391, "the add-game tab stays on screen on a phone");

  check(errors.length === 0, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
