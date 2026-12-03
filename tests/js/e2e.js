// End-to-end check of the app in a real browser: upload a PGN, pick a side, read the review.
// Usage: node tests/js/e2e.js [screenshot-dir]   (needs Playwright; serves docs/ itself)
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const ROOT = path.join(__dirname, "../../docs"), FIXTURE = path.join(__dirname, "../fixtures/lichess_blitz.pgn");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const shots = process.argv[2];

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split(/[?#]/)[0]).replace(/\/$/, "/index.html"));
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
  const check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) process.exitCode = 1; };

  await page.goto(url);
  check(await page.locator("#view-progress .empty").count() === 1, "empty state on first open");
  await page.click("[data-goto=add]");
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
  if (shots) await page.screenshot({ path: path.join(shots, "app-review.png"), fullPage: true });

  await page.click("#tab-progress");
  await page.waitForSelector("#view-progress .focus", { timeout: 5000 });
  check((await page.textContent("#view-progress")).includes("What to work on now"), "progress has a focus list");
  check(await page.textContent("#due-count") !== "0", "trainer has due positions: " + await page.textContent("#due-count"));
  if (shots) await page.screenshot({ path: path.join(shots, "app-progress.png"), fullPage: true });

  // Persistence: reload and the game is still there.
  await page.reload();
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

  // Spot-the-threat drill: play the opponent's threatening move.
  const sq = x => (8 - +x[1]) * 8 + (x.charCodeAt(0) - 97);
  await page.click("#view-trainer .chip[data-filter=threat]");
  await page.waitForSelector("#tboard", { timeout: 5000 });
  const prompt = await page.textContent("#view-trainer .panel .card");
  check(/What is the threat\?/.test(prompt), "threat drill is offered: " + prompt.slice(0, 110));
  const threats = await page.evaluate(() => { const g = JSON.parse(localStorage.getItem("chess-coach-games-v1")); return Object.values(g)[0].threats; });
  const th = threats.find(t => prompt.includes("just played " + t.last_label + "."));
  check(!!th, "the drill matches a stored threat (" + threats.length + " found in the game)");
  await page.click(`#tboard .sq[data-i="${sq(th.played_san ? th.accept[0].slice(2, 4) : "a1")}"]`); // a square that is not the opponent's piece: ignored
  await page.click(`#tboard .sq[data-i="${sq(th.accept[0].slice(0, 2))}"]`);
  await page.click(`#tboard .sq[data-i="${sq(th.accept[0].slice(2, 4))}"]`);
  check((await page.textContent("#view-trainer .feedback")).includes("that is the threat"), "clicking the opponent's move solves it");
  check((await page.textContent("#view-trainer .card.good")).includes("In the game you played"), "the answer says what you did about it");
  await page.click("#view-trainer .chip[data-filter=all]");

  // Rating typed in by hand drives the goal bar.
  await page.click("#tab-add"); await page.waitForSelector("#set-now", { timeout: 5000 });
  await page.selectOption("#set-cat", "blitz"); await page.fill("#set-now", "1075"); await page.click("#set-save");
  await page.waitForFunction(() => document.querySelector("#goal").textContent.includes("1075"), null, { timeout: 5000 });
  check((await page.textContent("#goal")).includes("latest blitz rating"), "typed-in rating shows in the goal bar: " + (await page.textContent("#goal")).slice(0, 60));
  await page.click("#tab-progress"); await page.waitForSelector("#view-progress .focus", { timeout: 5000 });
  check((await page.textContent("#view-progress")).includes("By time control"), "progress splits by time control");

  // A game stored by an older version of the app is re-analysed on load.
  await page.evaluate(() => { const k = "chess-coach-games-v1", g = JSON.parse(localStorage.getItem(k)); Object.values(g).forEach(x => { delete x.v; delete x.threats; x.coach_notes = "keep me"; }); localStorage.setItem(k, JSON.stringify(g)); });
  await page.reload();
  await page.waitForFunction(() => { const g = Object.values(JSON.parse(localStorage.getItem("chess-coach-games-v1")))[0]; return g.v >= 2 && Array.isArray(g.threats); }, null, { timeout: 120000 });
  const up = await page.evaluate(() => { const g = Object.values(JSON.parse(localStorage.getItem("chess-coach-games-v1")))[0]; return { notes: g.coach_notes, hidden: document.querySelector("#work-banner").hidden }; });
  check(up.notes === "keep me", "old game upgraded in place, coach notes kept");
  await page.waitForFunction(() => document.querySelector("#work-banner").hidden, null, { timeout: 10000 });

  // Multi-move drill: a knight fork that takes two moves to cash in.
  await page.click("#tab-add"); await page.waitForSelector("#pgn-text", { timeout: 5000 });
  await page.fill("#pgn-text", '[SetUp "1"]\n[FEN "6k1/pp3ppp/8/4n3/8/6P1/PP1Q1P1P/6K1 b - - 0 1"]\n\n1... h6 2. Kg2 Kh7 *');
  await page.click("#pgn-go");
  await page.waitForSelector("[data-side=b]", { timeout: 10000 }); await page.click("[data-side=b]");
  await page.waitForSelector("#rboard", { timeout: 120000 });
  await page.click("#tab-trainer"); await page.waitForSelector("#tboard", { timeout: 5000 });
  await page.click("#view-trainer .chip[data-filter=missed_tactic]");
  for (let k = 0; k < 6 && !(await page.textContent("#view-trainer .panel .card")).includes("moves deep"); k++) { await page.click("#giveup"); await page.click("#next"); }
  check((await page.textContent("#view-trainer .panel .card")).includes("moves deep"), "a multi-move drill is offered");
  await page.click(`#tboard .sq[data-i="${sq("e5")}"]`); await page.click(`#tboard .sq[data-i="${sq("f3")}"]`);
  await page.waitForFunction(() => document.querySelector("#view-trainer .feedback").textContent.includes("next move"), null, { timeout: 5000 });
  check(true, "after the first move the opponent replies and a second move is asked for");
  await page.click(`#tboard .sq[data-i="${sq("f3")}"]`); await page.click(`#tboard .sq[data-i="${sq("d2")}"]`);
  check((await page.textContent("#view-trainer .feedback")).includes("Correct"), "second move completes the drill: " + await page.textContent("#view-trainer .feedback"));
  await page.click("#view-trainer .chip[data-filter=all]");

  // Delete.
  await page.click("#tab-games"); await page.waitForSelector("tr.click", { timeout: 5000 });
  const before = await page.locator("tr.click").count();
  await page.click("tr.click button");
  await page.click("#del-game"); await page.click("#del-game");
  await page.waitForTimeout(300);
  check(await page.locator("tr.click").count() === before - 1, "a game can be deleted (" + before + " before)");

  // Phone width: add view fits.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.click("#tab-add");
  await page.waitForSelector("#drop", { timeout: 5000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, "no sideways scroll on a phone (overflow " + overflow + ")");
  if (shots) await page.screenshot({ path: path.join(shots, "app-add-phone.png"), fullPage: true });

  check(errors.length === 0, "no page errors" + (errors.length ? ": " + errors.join(" | ") : ""));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
