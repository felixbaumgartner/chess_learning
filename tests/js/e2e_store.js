// Browser checks for what must never be lost or misread: games, settings and progress when the account's
// store fails or is slow, when this browser's storage is full or damaged, with two tabs and two devices,
// and games that are not chess as the review knows it. Each scenario is a fresh browser profile.
// Usage: node tests/js/e2e_store.js   (needs Playwright and Stockfish; serves docs/ itself)
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { Chess } = require(path.join(__dirname, "../../docs/app/chess.js"));
const Core = require(path.join(__dirname, "../../docs/app/core.js"));
const { createEngine } = require("./uci.js");
Core.init(Chess);
const ROOT = path.join(__dirname, "../../docs");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8"), at = html.indexOf('<script id="data" type="application/json">') + 42;
const B = JSON.parse(html.slice(at, html.indexOf("</script>", at)).replace(/<\\\//g, "</")), S = B.static;
const LS = { games: "chess-coach-games-v1", settings: "chess-coach-settings-v1", gym: "chess-coach-gym-v1", srs: "chess-coach-srs-v1", sync: "chess-coach-sync-v1" };
let failed = 0, passed = 0;
const check = (ok, what) => { if (ok) passed++; else failed++; console.log((ok ? "ok   " : "FAIL ") + what); };

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split(/[?#]/)[0]).replace(/\/$/, "/index.html"));
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

// A short game of the player's (White, "Tester") against `opp`, as chess.com writes it.
const SHORT = (n, opp, extra) => `[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.12.09"]\n[White "Tester"]\n[Black "${opp}"]\n[Result "0-1"]\n[WhiteElo "1104"]\n[BlackElo "1120"]\n[TimeControl "900+10"]\n[Link "https://www.chess.com/game/live/8880000${n}"]\n${extra || ""}\n1. e4 e5 2. Bc4 Nf6 3. Ba6 bxa6 0-1\n`;
const ID = n => "cc-8880000" + n;
const SETTINGS = { usernames: ["Tester"], start_rating: 1050, target_rating: 1500, start_date: "2026-12-02", target_date: "2027-06-02", goal_category: "rapid" };

(async () => {
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port + "/", browser = await chromium.launch(), engine = createEngine();
  const errors = [];
  const analysed = async (pgn, color) => Core.analyseGame(Core.readGames(pgn)[0], color || "w", engine, { depth: 8, themes: S.themes });

  // A fresh browser profile ("device") with this in its localStorage before the page first runs.
  //   opts: { before(ctx): more set-up, raw: {key: string} stored as it is, noSettings, ctx: open a second tab in this profile }
  async function open(games, extra, opts) {
    opts = opts || {};
    const ctx = opts.ctx || await browser.newContext({ viewport: { width: 1100, height: 900 }, timezoneId: "UTC" });
    if (!opts.ctx) {
      const store = {};
      (games || []).forEach(g => { store[g.id] = g; });
      const seed = Object.assign(opts.noSettings ? {} : { [LS.settings]: { usernames: ["Tester"] } }, games && games.length ? { [LS.games]: store } : {}, extra || {});
      await ctx.addInitScript(({ s, raw }) => {
        try {
          if (localStorage.getItem("seeded")) return;
          localStorage.setItem("seeded", "1");
          Object.keys(s).forEach(k => localStorage.setItem(k, JSON.stringify(s[k])));
          Object.keys(raw || {}).forEach(k => localStorage.setItem(k, raw[k]));
        } catch (e) { /* a profile without storage */ }
      }, { s: seed, raw: opts.raw || null });
      if (opts.before) await opts.before(ctx);
    }
    const page = await ctx.newPage(), errs = [];
    page.on("pageerror", e => { errs.push(e.message); errors.push("pageerror: " + e.message); });
    page.on("console", m => { if (m.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(m.text())) { errs.push(m.text()); errors.push("console: " + m.text()); } });
    page.on("dialog", d => { errors.push("dialog: " + d.message()); d.dismiss(); });
    await page.goto(url);
    const h = {
      page, ctx, errs,
      text: async sel => ((await page.textContent(sel)) || "").replace(/\s+/g, " ").trim(),
      has: async sel => (await page.locator(sel).count()) > 0,
      ls: k => page.evaluate(k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, k),
      ready: () => page.waitForSelector("#view-today .workout", { timeout: 60000 }),
      // The next visit: the page is loaded afresh and opens on Today.
      again: async () => { await page.evaluate(() => { location.hash = "today"; }); await page.reload(); await page.waitForSelector("#view-today .workout", { timeout: 60000 }); },
      // What this browser holds, straight from IndexedDB.
      idb: name => page.evaluate(name => new Promise(res => {
        const rq = indexedDB.open("chess-coach");
        rq.onerror = () => res([]);
        rq.onsuccess = () => { try { const all = rq.result.transaction(name, "readonly").objectStore(name).getAll(); all.onsuccess = () => { rq.result.close(); res(all.result); }; all.onerror = () => res([]); } catch (e) { res([]); } };
      }), name || "games"),
      // The opponents on the Games tab, newest first.
      listed: async () => {
        await page.click("#tab-games"); await page.waitForTimeout(250);
        if (await page.locator("#back").count()) { await page.click("#back"); await page.waitForTimeout(150); }
        return (await page.locator("#view-games tr[data-g] td:nth-child(2)").allTextContents()).map(x => x.replace(/\s*\(.*$/, "").trim()).sort().join(", ");
      },
      paste: async pgn => { await page.click("#tab-add"); await page.waitForSelector("#pgn-text"); await page.fill("#pgn-text", pgn); await page.click("#pgn-go"); },
      // Paste a game and wait until its review is on screen.
      add: async pgn => { await h.paste(pgn); await page.waitForSelector("#rboard", { timeout: 300000 }); await page.waitForTimeout(600); },
      look: () => page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); }),
      // Delete the game against `opp` from the Games tab.
      del: async opp => {
        await page.click("#tab-games"); await page.waitForTimeout(250);
        if (await page.locator("#back").count()) { await page.click("#back"); await page.waitForTimeout(150); }
        await page.locator("#view-games tr[data-g]", { hasText: opp }).locator("button").click();
        await page.waitForSelector("#del-game"); await page.click("#del-game"); await page.click("#del-game"); await page.waitForTimeout(400);
      },
      goal: async () => { await page.click("#tab-add"); await page.waitForSelector("#set-target"); return page.inputValue("#set-target"); },
      setGoal: async rating => { await page.click("#tab-add"); await page.waitForSelector("#set-target"); await page.fill("#set-target", String(rating)); await page.click("#set-save"); },
      close: () => (opts.ctx ? page.close() : ctx.close())
    };
    return h;
  }
  // A stand-in for the account's database, shared by every profile opened with its `before`.
  //   onCall(op, path, data) may return "fail" (the request is refused), "hang" (it never answers) or { delay: ms } (it is
  //   carried out and answered that much later; state.late counts those that have landed).
  //   opts.sample: the page may also ask Claude for a coach review.
  function account(onCall, opts) {
    const db = new Map(), state = { on: true, late: 0 };
    const MOCK = withSample => {
      const call = (op, p, d) => window.__dbcall(op, p, d === undefined ? null : JSON.stringify(d)).then(r => {
        if (r === "__FAIL__") throw new Error("the store is unavailable");
        if (r === "__HANG__") return new Promise(() => {});
        return r == null ? null : JSON.parse(r);
      });
      const snap = v => ({ exists: v != null, data: () => v });
      const store = { doc: p => ({ get: () => call("get", p).then(snap), set: d => call("set", p, d), "delete": () => call("del", p) }), collection: c => ({ limit: () => ({ get: () => call("list", c).then(xs => ({ docs: xs.map(snap) })) }) }) };
      const sample = (prompt, o) => { const text = "Coach review: watch your loose pieces."; if (o && o.onText) o.onText({ text: text }); return Promise.resolve({ text: text }); };
      window.claude = { use: name => name === "db" ? Promise.resolve(store) : name === "sample" && withSample ? Promise.resolve(sample) : Promise.reject(new Error("no " + name)) };
    };
    const before = async ctx => {
      await ctx.exposeBinding("__dbcall", async (src, op, p, d) => {
        let verdict = state.on && onCall ? onCall(op, p, d) : null;
        const late = !!verdict && typeof verdict === "object";
        if (late) { await new Promise(r => setTimeout(r, verdict.delay)); verdict = null; }
        if (verdict === "fail") return "__FAIL__";
        if (verdict === "hang") return "__HANG__";
        const out = op === "get" ? (db.has(p) ? db.get(p) : null) : op === "set" ? (db.set(p, d), null) : op === "del" ? (db.delete(p), null) : JSON.stringify([...db.keys()].filter(k => k.startsWith(p + "/")).map(k => JSON.parse(db.get(k))));
        if (late) state.late++;
        return out;
      });
      await ctx.addInitScript(MOCK, !!(opts && opts.sample));
    };
    const put = (p, v) => db.set(p, JSON.stringify(v));
    put("state/settings", SETTINGS);
    return { db, state, before, put, get: p => (db.has(p) ? JSON.parse(db.get(p)) : null), games: () => [...db.keys()].filter(k => k.startsWith("games/")).map(k => k.slice(6)).sort().join(", ") };
  }
  const ids = rows => rows.map(g => g.id).sort().join(", ");
  const until = async (fn, ms) => { const t0 = Date.now(); for (;;) { if (await fn()) return true; if (Date.now() - t0 > (ms || 15000)) return false; await new Promise(r => setTimeout(r, 250)); } };

  const A = await analysed(SHORT(0, "OldRival")), Bg = await analysed(SHORT(2, "MidRival"));
  A.analysed_at = "2026-12-01T10:00:00.000Z"; Bg.analysed_at = "2026-12-02T10:00:00.000Z";

  // ---- games move from localStorage to IndexedDB, and their drills are kept between visits ----
  {
    const h = await open([A, Bg]);
    await h.ready();
    check(await until(async () => ids(await h.idb()) === ID(0) + ", " + ID(2)), "games an earlier version kept in localStorage are moved to IndexedDB");
    check((await h.ls(LS.games)) == null, "and are no longer held twice");
    check((await h.listed()) === "MidRival, OldRival", "both games are listed");
    check(await until(async () => (await h.idb("drills")).length === 2), "the drills made from each game are kept next to it");
    const drills = await h.idb("drills");
    check(drills.every(d => d.stamp.indexOf(B.build + "|") === 0 && Array.isArray(d.puzzles) && Array.isArray(d.punish)), "under the stamp of the app version that made them");
    const due = await h.text("#due-count");
    // A drill record that is damaged, and one from another version of the app, are made again instead of being shown.
    await h.page.evaluate(([id0, id2]) => new Promise(res => {
      const rq = indexedDB.open("chess-coach");
      rq.onsuccess = () => { const tx = rq.result.transaction("drills", "readwrite"), st = tx.objectStore("drills"); st.put({ id: id0, stamp: "older-build|x|1", puzzles: [{ id: "bogus", fen: "x", solutions: [], legal: [] }], punish: [] }); st.put({ id: id2, stamp: "?", puzzles: "cut off", punish: 7 }); tx.oncomplete = () => { rq.result.close(); res(); }; };
    }), [ID(0), ID(2)]);
    await h.again();
    check((await h.text("#due-count")) === due && (await h.listed()) === "MidRival, OldRival", "a damaged or outdated drill record changes nothing on the next visit (" + due + " due)");
    check(await until(async () => (await h.idb("drills")).every(d => d.stamp.indexOf(B.build + "|") === 0)), "and is replaced by a fresh one");
    check(!h.errs.length, "no page errors" + (h.errs.length ? ": " + h.errs[0] : ""));
    await h.close();
  }

  // ---- the account's store does not answer when the page opens (first visit after the update: no sync record) ----
  {
    const acc = account((op, p) => op === "list" ? "fail" : null);
    acc.put("games/" + A.id, A);
    const h = await open([A], null, { before: acc.before });
    await h.ready(); await h.page.waitForTimeout(600);
    await h.page.click("#tab-add"); await h.page.waitForSelector("#set-save");
    check(/did not answer when this page opened/.test(await h.text("#view-add")), "the Add tab says that the account's storage did not answer");
    await h.add(SHORT(1, "NewRival"));
    check(ids(await h.idb()) === ID(0) + ", " + ID(1), "a game added meanwhile is kept in this browser");
    check(acc.games() === ID(0), "and has not reached the account yet");
    acc.state.on = false;
    await h.look();
    check(await until(() => acc.games() === ID(0) + ", " + ID(1)), "it is sent as soon as the account answers again");
    await h.again(); await h.page.waitForTimeout(800);
    check((await h.listed()) === "NewRival, OldRival", "and is still there at the next visit");
    check(!(await h.page.locator("#store-banner").isVisible()), "no storage warning is shown");
    await h.close();
  }

  // ---- one write to the account fails; the next visit must not take the game for one deleted elsewhere ----
  {
    const acc = account((op, p) => op === "set" && p === "games/" + ID(1) ? "fail" : null);
    acc.put("games/" + A.id, A);
    const h = await open([A], { [LS.sync]: { sent: { [A.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await h.ready(); await h.page.waitForTimeout(600);
    await h.add(SHORT(1, "NewRival"));
    check(acc.games() === ID(0) && !((await h.ls(LS.sync)).sent || {})[ID(1)], "a game whose write failed is not counted as sent");
    acc.state.on = false;
    await h.again(); await h.page.waitForTimeout(800);
    check((await h.listed()) === "NewRival, OldRival", "at the next visit it is still on this device");
    check(await until(() => acc.games() === ID(0) + ", " + ID(1)), "and has been sent to the account");
    check(await until(async () => !!((await h.ls(LS.sync)).sent || {})[ID(1)]), "which is then on record");
    await h.close();
  }

  // ---- a write that never answers must not hold up the ones behind it for ever ----
  {
    let hung = 0;
    const acc = account((op, p) => op === "set" && p === "state/settings" && !hung++ ? "hang" : null);
    acc.put("games/" + A.id, A);
    const h = await open([A], { [LS.sync]: { sent: { [A.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await h.ready(); await h.page.waitForTimeout(600);
    await h.page.click("#tab-add"); await h.page.waitForSelector("#set-save");
    await h.page.fill("#set-target", "1650"); await h.page.click("#set-save");
    await h.add(SHORT(1, "NewRival"));
    check(await until(() => acc.games() === ID(0) + ", " + ID(1), 40000), "a game queued behind a request that never answers still reaches the account");
    await h.look();
    check(await until(() => (acc.get("state/settings") || {}).target_rating === 1650, 40000), "and the setting whose write hung is sent again");
    await h.close();
  }

  // ---- deleted on another device, against never sent ----
  {
    const acc = account();
    acc.put("games/" + A.id, A);
    const gone = await open([A, Bg], { [LS.sync]: { sent: { [A.id]: 1, [Bg.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await gone.ready(); await gone.page.waitForTimeout(800);
    check((await gone.listed()) === "OldRival" && ids(await gone.idb()) === ID(0), "a game the account once held and no longer holds is removed here too (deleted on another device)");
    await gone.close();
    const kept = await open([A, Bg], { [LS.sync]: { sent: { [A.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await kept.ready(); await kept.page.waitForTimeout(800);
    check((await kept.listed()) === "MidRival, OldRival", "a game the account never confirmed stays on this device");
    check(await until(() => acc.games() === ID(0) + ", " + ID(2)), "and is sent to the account");
    await kept.close();
  }

  // ---- deleted here while the account could not be told ----
  {
    const acc = account((op, p) => op === "del" ? "fail" : null);
    acc.put("games/" + A.id, A); acc.put("games/" + Bg.id, Bg);
    const h = await open([A, Bg], { [LS.sync]: { sent: { [A.id]: 1, [Bg.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await h.ready(); await h.page.waitForTimeout(800);
    await h.page.click("#tab-games");
    await h.page.locator("#view-games tr[data-g]", { hasText: "MidRival" }).locator("button").click();
    await h.page.waitForSelector("#del-game"); await h.page.click("#del-game"); await h.page.click("#del-game");
    await h.page.waitForTimeout(500);
    check((await h.listed()) === "OldRival" && acc.games() === ID(0) + ", " + ID(2), "a game is deleted here while the account refuses the request");
    check(!!((await h.ls(LS.sync)).gone || {})[ID(2)], "the deletion is on record as not yet delivered");
    acc.state.on = false;
    await h.again(); await h.page.waitForTimeout(800);
    check((await h.listed()) === "OldRival", "at the next visit the game does not come back");
    check(await until(() => acc.games() === ID(0)), "and the account has been told");
    await h.close();
  }

  // ---- this browser keeps nothing: every tab says so, and nothing claims to be saved ----
  {
    const h = await open([], null, { before: async ctx => {
      await ctx.addInitScript(() => {
        Storage.prototype.setItem = function () { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
        IDBObjectStore.prototype.put = function () { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
      });
    } });
    await h.ready();
    await h.paste(SHORT(1, "NewRival"));
    await h.page.waitForFunction(() => /could not be saved/.test((document.querySelector("#add-live") || {}).textContent || ""), null, { timeout: 300000 });
    check(true, "a game that could be kept nowhere is reported on the Add tab, which stays open");
    check(await h.page.locator("#store-banner").isVisible() && /not saving your games and progress/.test(await h.text("#store-banner")), "a warning across the page says that this browser is not saving");
    await h.page.click("#tab-today");
    check(await h.page.locator("#store-banner").isVisible(), "the warning is there on the other tabs as well");
    await h.page.click("#tab-add"); await h.page.waitForSelector("#set-save");
    await h.page.fill("#set-target", "1600"); await h.page.click("#set-save");
    check(/Could not be saved/.test(await h.text("#set-note")), "saving the details does not claim success");
    check(!h.errs.length, "no page errors" + (h.errs.length ? ": " + h.errs[0] : ""));
    await h.close();
  }

  // ---- localStorage cannot even be read: the account is used all the same ----
  {
    const acc = account();
    const h = await open([], null, { before: async ctx => {
      await acc.before(ctx);
      await ctx.addInitScript(() => { Object.defineProperty(window, "localStorage", { get() { throw new DOMException("The operation is insecure.", "SecurityError"); } }); });
    } });
    await h.ready(); await h.page.waitForTimeout(600);
    await h.add(SHORT(1, "NewRival"));
    check(await until(() => acc.games() === ID(1)), "with localStorage blocked, a new game is saved to the account");
    check(!(await h.page.locator("#store-banner").isVisible()), "and no warning about lost work is shown, because nothing is lost");
    await h.again(); await h.page.waitForTimeout(800);
    check((await h.listed()) === "NewRival", "the game is there at the next visit");
    check(!h.errs.length, "no page errors" + (h.errs.length ? ": " + h.errs[0] : ""));
    await h.close();
  }

  // ---- damaged records: the page starts, shows what is whole and repairs what it can ----
  {
    const cut = { id: ID(3), pgn: SHORT(3, "CutRival"), player: "white", source: "app", plies: "cut o" };
    const h = await open(null, null, { noSettings: true, raw: {
      [LS.settings]: JSON.stringify({ usernames: "Tester", ratings: "1200", target_rating: "high", start_date: 7, "import": "x" }),
      [LS.gym]: "[1,2,3]", [LS.srs]: JSON.stringify({ a: 5, b: null, c: { box: "x" } }), [LS.sync]: "{{{",
      [LS.games]: JSON.stringify({ [A.id]: A, [cut.id]: cut, junk: 5, other: { id: "mismatch" } })
    } });
    await h.ready();
    check((await h.listed()) === "OldRival" || (await h.listed()) === "CutRival, OldRival", "with damaged settings, progress and game records the page still starts and lists the whole game");
    check(await until(async () => { const g = (await h.idb()).find(x => x.id === cut.id); return !!g && Array.isArray(g.plies) && g.plies.length === 6; }, 240000), "a record that was cut off is analysed again from its moves");
    await h.page.waitForTimeout(800);
    check((await h.listed()) === "CutRival, OldRival", "and listed once it is whole");
    await h.page.click("#tab-add"); await h.page.waitForSelector("#set-users");
    check((await h.page.inputValue("#set-users")) === "Tester" && (await h.page.inputValue("#set-target")) === String(B.cfg.target_rating), "settings of the wrong shape are read where they can be and replaced by the defaults where not");
    for (const tab of ["today", "trainer", "play", "progress", "plan"]) { await h.page.click("#tab-" + tab); await h.page.waitForTimeout(150); }
    check(!h.errs.length, "no page errors on any tab" + (h.errs.length ? ": " + h.errs[0] : ""));
    await h.close();
  }

  // ---- settings changed on two devices: neither save wipes the other ----
  {
    const acc = account();
    const one = await open([], null, { before: acc.before }), two = await open([], null, { before: acc.before });
    await one.ready(); await two.ready(); await one.page.waitForTimeout(800);
    await one.page.click("#tab-add"); await one.page.waitForSelector("#set-save");
    await one.page.fill("#set-target", "1600"); await one.page.fill("#set-now", "1111"); await one.page.click("#set-save");
    check(await until(() => (acc.get("state/settings") || {}).target_rating === 1600), "device one saves a new goal and today's rating");
    // Device two has been open all along and still shows the old goal.
    await two.page.click("#tab-add"); await two.page.waitForSelector("#set-save");
    await two.page.fill("#set-users", "Tester, SecondName"); await two.page.click("#set-save");
    check(await until(() => ((acc.get("state/settings") || {}).usernames || []).join(",") === "Tester,SecondName"), "device two saves a second username");
    const st = acc.get("state/settings");
    check(st.target_rating === 1600 && (st.ratings || []).some(r => r.rating === 1111), "the goal and the rating from device one are still in the account");
    check(await until(async () => (await two.page.inputValue("#set-target")) === "1600"), "and device two now shows them");
    await one.look();
    check(await until(async () => { await one.page.click("#tab-add"); return (await one.page.inputValue("#set-users")) === "Tester, SecondName"; }), "device one picks up the username when it is looked at again");
    await one.close(); await two.close();
  }

  // ---- two tabs of one browser, no account ----
  {
    const one = await open([A]);
    await one.ready();
    const two = await open(null, null, { ctx: one.ctx });
    await two.ready();
    await two.add(SHORT(1, "TabTwoRival"));
    await two.page.click("#tab-add"); await two.page.waitForSelector("#set-save");
    await two.page.fill("#set-target", "1600"); await two.page.click("#set-save");
    // The first tab has not been reloaded: it knows neither the new game nor the new goal.
    await one.add(SHORT(4, "TabOneRival"));
    await one.page.click("#tab-add"); await one.page.waitForSelector("#set-save");
    await one.page.fill("#set-users", "Tester, SecondName"); await one.page.click("#set-save");
    await one.again();
    check((await one.listed()) === "OldRival, TabOneRival, TabTwoRival", "games added in two tabs are all kept");
    const cfg = await one.ls(LS.settings);
    check(cfg.target_rating === 1600 && cfg.usernames.join(",") === "Tester,SecondName", "and so are the settings each tab changed");
    await two.close(); await one.close();
  }

  // ---- what is not a game of chess, or cannot be read, is refused with the reason ----
  {
    const h = await open([]);
    await h.ready();
    const said = async () => h.text("#add-live");
    await h.paste(SHORT(5, "FischerRival", '[Variant "Chess960"]\n[SetUp "1"]\n[FEN "bnrqkrnb/pppppppp/8/8/8/8/PPPPPPPP/BNRQKRNB w KQkq - 0 1"]\n').replace("1. e4 e5 2. Bc4 Nf6 3. Ba6 bxa6", "1. e4 e5 2. Nf3 Nc6"));
    await h.page.waitForTimeout(400);
    check(/1 game of a chess variant was left out/.test(await said()) && /Nothing was added/.test(await said()), "a Chess960 game is refused: " + (await said()).slice(0, 80));
    await h.paste(SHORT(6, "TypoRival").replace("2. Bc4", "2. Qxz9"));
    await h.page.waitForTimeout(400);
    check(/could not be read \(Tester vs TypoRival: 2\.Qxz9 cannot be played where it stands\)/.test(await said()) && /Nothing was added/.test(await said()), "a game with a move that cannot be played is refused, and the move is named");
    check((await h.idb()).length === 0, "nothing was stored for either");
    // One good game together with a variant game: the good one is reviewed, and the page says what was left out.
    await h.paste(SHORT(7, "GoodRival") + "\n" + SHORT(8, "HillRival", '[Variant "King of the Hill"]\n'));
    await h.page.waitForFunction(() => /left out/.test((document.querySelector("#add-note") || {}).textContent || "") && !document.querySelector("#add-status"), null, { timeout: 300000 });
    check(ids(await h.idb()) === ID(7), "from a file with a variant game in it, the game of chess is reviewed");
    check(/1 game of a chess variant was left out/.test(await h.text("#add-note")), "and the page stays where it says what was left out");
    // Castling written with zeros is castling.
    await h.paste('[Event "Club night"]\n[Site "?"]\n[Date "2026.12.07"]\n[White "Tester"]\n[Black "ZeroRival"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0 Nf6 5. d3 0-0 *\n');
    await h.page.waitForSelector("#rboard", { timeout: 300000 });
    const zero = (await h.idb()).find(g => g.opponent_name === "ZeroRival");
    check(!!zero && zero.plies.length === 10 && zero.plies[6].uci === "e1g1" && zero.plies[9].uci === "e8g8", "a game that writes castling as 0-0 is read to its last move");
    check(!h.errs.length, "no page errors" + (h.errs.length ? ": " + h.errs[0] : ""));
    await h.close();
  }

  // ---- text in a PGN is shown as text, and only a web address becomes a link ----
  {
    const h = await open([]);
    await h.ready();
    await h.add(SHORT(9, "<img src=x onerror=alert(1)>").replace('[Link "https://www.chess.com/game/live/88800009"]', '[Link "javascript:alert(document.domain)"]'));
    const g = (await h.idb())[0];
    check(!!g && g.link == null, "a link that is not a web address is not kept");
    check((await h.page.locator('#view-games a[href^="javascript"]').count()) === 0 && (await h.page.locator("#view-games img").count()) === 0, "and neither it nor the opponent's name becomes part of the page");
    await h.page.click("#back"); await h.page.waitForTimeout(200);
    check((await h.page.locator("#view-games img").count()) === 0 && /<img src=x/.test(await h.text("#view-games")), "the name is listed as the text it is");
    check(!errors.some(e => /^dialog/.test(e)), "no script from a PGN has run");
    await h.close();
  }

  // ---- a game stored by an older version keeps its coach review when it is analysed again ----
  {
    const old = Object.assign({}, A, { v: 1, coach_notes: "Keep this review: watch the bishop on a6." });
    const h = await open([old]);
    await h.ready();
    check(await until(async () => { const g = (await h.idb()).find(x => x.id === A.id); return !!g && g.v === Core.ANALYSIS_VERSION; }, 240000), "a game from an older version is analysed again");
    const g = (await h.idb()).find(x => x.id === A.id);
    check(g.coach_notes === "Keep this review: watch the bishop on a6.", "and keeps the coach review written for it");
    await h.close();
  }

  // ---- the engine dies in the middle of a game ----
  {
    const h = await open([], null, { before: async ctx => {
      await ctx.addInitScript(() => {
        const Real = window.Worker, made = [];
        window.Worker = function (u, o) { const w = new Real(u, o); made.push(w); return w; };
        window.__crashEngine = () => { const n = made.length; made.splice(0).forEach(w => { try { if (w.onerror) w.onerror({ message: "out of memory" }); } catch (e) { /* it is going down anyway */ } w.terminate(); }); return n; };
      });
    } });
    await h.ready();
    await h.paste(SHORT(1, "NewRival").replace("3. Ba6 bxa6", "3. Nf3 Nxe4 4. O-O d5 5. Bb3 Bd6"));
    await h.page.waitForFunction(() => /\((2|3) of /.test((document.querySelector("#add-status") || {}).textContent || ""), null, { timeout: 120000 });
    const killed = await h.page.evaluate(() => window.__crashEngine());
    await h.page.waitForSelector("#rboard", { timeout: 300000 });
    const g = (await h.idb())[0];
    check(killed >= 1 && !!g && g.plies.length === 10, "when the engine dies in the middle of a game, a new one is started and the game is reviewed to the end");
    check(!h.errs.length, "no page errors" + (h.errs.length ? ": " + h.errs[0] : ""));
    await h.close();
  }

  // ---- a site that limits how often it is asked ----
  {
    const h = await open([]);
    let month = 0;
    await h.page.route("https://api.chess.com/**", route => {
      const u = route.request().url(), cors = { "access-control-allow-origin": "*" };
      if (/\/player\/limited\//.test(u)) return route.fulfill({ status: 429, headers: cors, contentType: "application/json", body: "{}" });
      // "partial": the newest month is refused, the one before it arrives with a game.
      if (/\/player\/partial\/games\/archives$/.test(u)) return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ archives: ["https://api.chess.com/pub/player/partial/games/2026/11", "https://api.chess.com/pub/player/partial/games/2026/12"] }) });
      if (/\/player\/partial\/games\/2026\/11$/.test(u)) return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ games: [{ url: "https://www.chess.com/game/live/555000111", end_time: 1795000000, rules: "chess", time_class: "rapid",
        pgn: '[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "2026.11.20"]\n[White "partial"]\n[Black "Rival"]\n[Result "0-1"]\n[TimeControl "600"]\n[Link "https://www.chess.com/game/live/555000111"]\n\n1. e4 e5 2. Bc4 Nf6 3. Ba6 bxa6 0-1\n' }] }) });
      if (/\/games\/archives$/.test(u)) return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ archives: ["https://api.chess.com/pub/player/tester/games/2026/12"] }) });
      month++;
      return route.fulfill({ status: 429, headers: cors, contentType: "application/json", body: "{}" });
    });
    await h.ready();
    await h.page.click("#tab-add"); await h.page.waitForSelector("#imp-go");
    await h.page.fill("#imp-user", "limited"); await h.page.click("#imp-go");
    await h.page.waitForFunction(() => /not handing over|No new games|Could not reach/.test(document.querySelector("#imp-note").textContent), null, { timeout: 20000 });
    check(/chess\.com is not handing over your games just now/.test(await h.text("#imp-note")), "an import that is turned away for asking too often says so, and says to wait");
    await h.page.fill("#imp-user", "tester"); await h.page.click("#imp-go");
    await h.page.waitForFunction(() => /not handing over|No new games|Could not reach/.test(document.querySelector("#imp-note").textContent) && !document.querySelector("#imp-go").disabled, null, { timeout: 20000 });
    check(month >= 1 && /not handing over your games just now/.test(await h.text("#imp-note")), "a month of games that was not handed over is not reported as \"no new games\"");
    await h.page.fill("#imp-user", "partial"); await h.page.click("#imp-go");
    await h.page.waitForFunction(() => /game from chess\.com|not handing over|No new games|Could not reach/.test(document.querySelector("#imp-note").textContent), null, { timeout: 20000 });
    check(/1 game from chess\.com/.test(await h.text("#imp-note")) && /One month was not handed over/.test(await h.text("#imp-note")), "games from the months that did arrive are taken, and the month that did not is mentioned: " + (await h.text("#imp-note")).slice(0, 200));
    await h.close();
  }

  // ---- a game that starts from a set-up position with Black to move ----
  {
    const g = await analysed('[Event "Endgame"]\n[Site "https://lichess.org/blackfst"]\n[Date "2026.12.08"]\n[White "RookRival"]\n[Black "Tester"]\n[Result "*"]\n[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/3R4/4K3 b - - 0 33"]\n\n33... Ke7 34. Rd3 Ke6 35. Ke2 *\n', "b");
    const h = await open([g]);
    await h.ready();
    await h.page.click("#tab-games");
    await h.page.locator("#view-games tr[data-g] button").first().click();
    await h.page.waitForSelector("#movelist");
    const nos = await h.page.locator("#movelist .no").allTextContents();
    check(nos.join(" ") === "33. 34. 35.", "a game that starts at Black's 33rd move is numbered from 33 (" + nos.join(" ") + ")");
    check(/^33\.\s*\.\.\.\s*Ke7/.test(await h.text("#movelist")), "and its first row shows Black's move in Black's column");
    await h.page.click('#movelist [data-ply="1"]');
    check(/33\.\.\. Ke7/.test(await h.text("#view-games .panel h3")), "the move is named 33... Ke7");
    await h.page.click('#movelist [data-ply="2"]');
    check(/34\. Rd3/.test(await h.text("#view-games .panel h3")), "and White's reply 34. Rd3");
    await h.close();
  }

  {
    // A file of several games and no username yet: the first answer names the player, and that settles the rest.
    // (The side was asked again for every game of the file: a chess.com download of thirty games meant thirty answers.)
    const h = await open([], null, { noSettings: true }), { page } = h;
    const one = (w, b, moves) => `[Event "T"]\n[Site "https://lichess.org/x${w}${b}"]\n[Date "2026.12.09"]\n[White "${w}"]\n[Black "${b}"]\n[Result "*"]\n\n${moves} *\n`;
    await h.paste(one("Hero", "Anna", "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6") + "\n" + one("Boris", "Hero", "1. d4 d5 2. c4 e6 3. Nc3 Nf6") + "\n" + one("Hero", "Clara", "1. c4 e5 2. Nc3 Nf6 3. g3 d5"));
    await page.waitForSelector("[data-side=w]", { timeout: 20000 });
    check(/Hero \(White\) vs Anna \(Black\)/.test(await h.text("#view-add")), "the first game of the file asks which side was the player's");
    await page.click("[data-side=w]");
    let asked = 0;
    for (let k = 0; k < 600; k++) {
      if (await page.locator("[data-side]").count()) { asked++; break; }
      if ((await page.evaluate(() => { try { return (JSON.parse(localStorage.getItem("chess-coach-settings-v1")) || {}).usernames || []; } catch (e) { return []; } })).length && await page.evaluate(() => document.querySelector("#work-banner").hidden) && await page.locator("#rboard").count()) break;
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(800);
    const names = await h.listed();
    check(asked === 0 && names === "Anna, Boris, Clara", "the other two games are analysed without another question: " + names + (asked ? " (asked again)" : ""));
    const sides = await page.evaluate(() => Array.from(document.querySelectorAll("#view-games tbody tr")).map(tr => tr.children[1].textContent.replace(/\s*\(.*$/, "").trim() + ":" + tr.children[3].textContent.trim().toLowerCase()).sort().join(", "));
    check(sides === "Anna:white, Boris:black, Clara:white", "each with the right colour: " + sides);
    await h.close();
  }

  // ---- a coach review is never replaced by nothing ----
  {
    // A device that was open before the game existed uploads the same game: the review written meanwhile stays.
    const acc = account();
    const two = await open([], null, { before: acc.before });
    await two.ready(); await two.page.waitForTimeout(800);
    acc.put("games/" + A.id, Object.assign({}, A, { coach_notes: "Keep this review." }));
    await two.add(SHORT(0, "OldRival"));
    check(await until(() => (acc.get("games/" + A.id) || {}).analysed_at !== A.analysed_at), "a second device uploads a game the account already holds");
    check((acc.get("games/" + A.id) || {}).coach_notes === "Keep this review.", "and the coach review written on the first device is still in the account");
    check(await until(async () => ((await two.idb()).find(g => g.id === A.id) || {}).coach_notes === "Keep this review."), "the second device has the review too");
    await two.close();
    // The same analysis on both sides, the review only here.
    const acc2 = account();
    acc2.put("games/" + A.id, A);
    const mine = Object.assign({}, A, { coach_notes: "Written here." });
    const h = await open([mine], { [LS.sync]: { sent: { [A.id]: 1 }, gone: {}, cfg: false } }, { before: acc2.before });
    await h.ready();
    check(await until(() => (acc2.get("games/" + A.id) || {}).coach_notes === "Written here."), "a review only this device holds goes up to the account");
    check(((await h.idb()).find(g => g.id === A.id) || {}).coach_notes === "Written here.", "and the account's copy without one does not wipe it here");
    await h.close();
    // A newer analysis in the account, without a review: it is taken, and the review moves into it.
    const acc3 = account();
    acc3.put("games/" + A.id, Object.assign({}, A, { analysed_at: "2026-12-05T10:00:00.000Z" }));
    const k = await open([mine], { [LS.sync]: { sent: { [A.id]: 1 }, gone: {}, cfg: false } }, { before: acc3.before });
    await k.ready();
    check(await until(async () => { const g = (await k.idb()).find(x => x.id === A.id) || {}; return g.analysed_at === "2026-12-05T10:00:00.000Z" && g.coach_notes === "Written here."; }), "a newer analysis from the account keeps the review this device held");
    check(await until(() => (acc3.get("games/" + A.id) || {}).coach_notes === "Written here."), "and the account gets it");
    await k.close();
  }

  // ---- this browser keeps nothing and the account does not take the game: said, and tried again ----
  {
    const refuse = { on: true };
    const acc = account((op, p) => refuse.on && op === "set" && p.indexOf("games/") === 0 ? "fail" : null);
    const h = await open([], null, { before: async ctx => {
      await acc.before(ctx);
      await ctx.addInitScript(() => {
        Storage.prototype.setItem = function () { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
        IDBObjectStore.prototype.put = function () { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
      });
    } });
    await h.ready(); await h.page.waitForTimeout(800);
    check(!(await h.page.locator("#store-banner").isVisible()), "with the account connected, a browser that stores nothing is no reason for a warning");
    await h.paste(SHORT(1, "NewRival"));
    check(await until(async () => (await h.page.locator("#store-banner").isVisible()) && /not saved yet/.test(await h.text("#store-banner")), 300000), "a game that neither the browser nor the account has taken is said to be unsaved");
    await h.page.click("#tab-today");
    check(await h.page.locator("#store-banner").isVisible(), "on every tab");
    refuse.on = false;
    check(await until(() => acc.games() === ID(1), 40000), "the app keeps trying, and the account takes the game without the page being touched");
    check(await until(async () => !(await h.page.locator("#store-banner").isVisible())), "and the warning goes away");
    check(!h.errs.length, "no page errors" + (h.errs.length ? ": " + h.errs[0] : ""));
    await h.close();
  }

  // ---- settings saved while the account did not answer do not undo a goal set on another device ----
  {
    const refuse = { on: false };
    const acc = account((op, p) => refuse.on && p === "state/settings" ? "fail" : null);
    const h = await open([], null, { before: acc.before });
    await h.ready(); await h.page.waitForTimeout(800);
    refuse.on = true;
    await h.page.click("#tab-add"); await h.page.waitForSelector("#set-save");
    await h.page.fill("#set-users", "Tester, SecondName"); await h.page.click("#set-save");
    await h.page.waitForTimeout(800);
    check(!!(await h.ls(LS.sync)).cfg && ((await h.ls(LS.sync)).base || {}).target_rating === 1500, "a change the account did not take is on record, with what the two last agreed on");
    // Meanwhile the goal is raised on another device.
    acc.put("state/settings", Object.assign({}, SETTINGS, { target_rating: 1700 }));
    refuse.on = false;
    await h.again();
    check(await until(() => ((acc.get("state/settings") || {}).usernames || []).join(",") === "Tester,SecondName"), "at the next visit the change made here reaches the account");
    check((acc.get("state/settings") || {}).target_rating === 1700, "and the goal set on the other device is not put back to the old one");
    await h.page.click("#tab-add"); await h.page.waitForSelector("#set-save");
    check(await until(async () => (await h.page.inputValue("#set-target")) === "1700"), "this device shows the new goal");
    await h.close();
  }

  // ---- a stored game the reader now refuses is removed, and the player is told ----
  {
    const fischer = Object.assign({}, A, { id: ID(5), v: 3, opponent_name: "FischerRival",
      pgn: SHORT(5, "FischerRival", '[Variant "Chess960"]\n[SetUp "1"]\n[FEN "bnrqkrnb/pppppppp/8/8/8/8/PPPPPPPP/BNRQKRNB w KQkq - 0 1"]\n').replace("1. e4 e5 2. Bc4 Nf6 3. Ba6 bxa6", "1. e4 e5 2. Nf3 Nc6") });
    const h = await open([A, fischer]);
    await h.ready();
    check(await until(async () => (await h.page.locator("#work-banner").isVisible()) && /One stored game was removed/.test(await h.text("#work-banner"))), "a Chess960 game an earlier version reviewed as chess is removed, and every tab says so");
    check((await h.listed()) === "OldRival" && ids(await h.idb()) === A.id, "it is no longer listed or stored; the game of chess stays");
    await h.page.click("#tab-add"); await h.page.waitForSelector("#add-note");
    check(/removed/.test(await h.text("#add-note")) && /FischerRival/.test(await h.text("#add-note")), "the Add tab names it");
    await h.page.click("#tab-today");
    check(!(await h.page.locator("#work-banner").isVisible()), "once that has been read, the banner is gone");
    await h.close();
  }

  // ---- a game deleted while it waits to be analysed again does not come back ----
  {
    const long = fs.readFileSync(path.join(__dirname, "../fixtures/lichess_blitz.pgn"), "utf8");
    const first = Object.assign({}, A, { v: 3, pgn: long }), second = Object.assign({}, Bg, { v: 3 });
    const third = Object.assign({}, A, { id: ID(3), v: 3, opponent_name: "LateRival", pgn: SHORT(3, "LateRival") });
    const h = await open([first, second, third]);
    await h.ready();
    await h.page.click("#tab-games");
    await h.page.locator("#view-games tr[data-g]", { hasText: "LateRival" }).locator("button").click();
    await h.page.waitForSelector("#del-game"); await h.page.click("#del-game"); await h.page.click("#del-game");
    const waiting = /Updating your earlier games/.test(await h.text("#work-banner"));
    check(waiting, "a game is deleted while the earlier games are still being analysed again");
    check(await until(async () => { const all = await h.idb(); return all.length === 2 && all.every(g => g.v === Core.ANALYSIS_VERSION) && !(await h.page.locator("#work-banner").isVisible()); }, 400000), "the other two are brought up to date");
    const names = await h.listed(), kept = await h.idb();
    check(kept.length === 2 && !kept.some(g => g.id === ID(3)) && names.split(", ").length === 2 && names.indexOf("LateRival") < 0, "and the deleted game has not come back (" + names + ")");
    await h.close();
  }

  // ---- two files chosen at once: what was left out of the first is still said ----
  {
    const h = await open([]);
    await h.ready();
    await h.page.click("#tab-add"); await h.page.waitForSelector("#pgn-file", { state: "attached" });
    await h.page.setInputFiles("#pgn-file", [
      { name: "one.pgn", mimeType: "text/plain", buffer: Buffer.from(SHORT(7, "GoodRival") + "\n" + SHORT(8, "HillRival", '[Variant "King of the Hill"]\n')) },
      { name: "two.pgn", mimeType: "text/plain", buffer: Buffer.from(SHORT(9, "OtherFile")) }
    ]);
    check(await until(async () => ids(await h.idb()) === ID(7) + ", " + ID(9) && !(await h.has("#add-status")), 400000), "the games of chess of both files are reviewed");
    check(/1 game of a chess variant was left out/.test(await h.text("#add-note")), "and the page still says what was left out of the first file");
    await h.close();
  }

  // ---- a damaged copy in the account ----
  {
    const acc = account();
    acc.put("games/" + A.id, { id: A.id, pgn: A.pgn, player: "white", plies: "cut off" });
    const h = await open([A], { [LS.sync]: { sent: { [A.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await h.ready(); await h.page.waitForTimeout(800);
    check((await h.listed()) === "OldRival" && ids(await h.idb()) === A.id, "a damaged copy in the account does not make this device delete its good one");
    check(await until(() => Core.usableGame(acc.get("games/" + A.id))), "the good copy replaces the damaged one in the account");
    await h.close();
    // No device holds a good copy: the game is analysed again from the moves the damaged record still has.
    const acc2 = account();
    acc2.put("games/" + Bg.id, Object.assign({}, Bg, { errors: [null], coach_notes: "Review of the damaged record." }));
    const k = await open([], null, { before: acc2.before });
    await k.ready();
    check(await until(async () => Core.usableGame(acc2.get("games/" + Bg.id)) && (await k.idb()).some(g => g.id === Bg.id), 300000), "a damaged game in the account that no device holds whole is analysed again from its moves");
    check((await k.listed()) === "MidRival" && (acc2.get("games/" + Bg.id) || {}).coach_notes === "Review of the damaged record.", "it is listed, and the review it carried is kept");
    check(!k.errs.length, "no page errors" + (k.errs.length ? ": " + k.errs[0] : ""));
    await k.close();
  }

  // ---- a deletion one tab is waiting to pass on is not forgotten by another tab that was open all along ----
  {
    const acc = account((op, p) => op === "del" ? "fail" : null);
    acc.put("games/" + A.id, A); acc.put("games/" + Bg.id, Bg);
    const one = await open([A, Bg], { [LS.sync]: { sent: { [A.id]: 1, [Bg.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await one.ready(); await one.page.waitForTimeout(800);
    const two = await open(null, null, { ctx: one.ctx });
    await two.ready(); await two.page.waitForTimeout(800);
    await one.page.click("#tab-games");
    await one.page.locator("#view-games tr[data-g]", { hasText: "MidRival" }).locator("button").click();
    await one.page.waitForSelector("#del-game"); await one.page.click("#del-game"); await one.page.click("#del-game");
    await one.page.waitForTimeout(500);
    await two.add(SHORT(1, "NewRival"));
    check(await until(() => acc.games().indexOf(ID(1)) >= 0), "the other tab uploads a game of its own");
    const rec = await two.ls(LS.sync);
    check(!!(rec.gone || {})[ID(2)] && !(rec.sent || {})[ID(2)] && !!(rec.sent || {})[ID(1)], "and the deletion is still on record as not delivered");
    // The other tab still shows the deleted game; looking at it again must not send the game back up.
    acc.db.delete("games/" + ID(2));
    await two.look(); await two.page.waitForTimeout(1500);
    check(acc.games() === ID(0) + ", " + ID(1), "a tab that still shows a game deleted in another tab does not upload it again");
    await two.close(); await one.close();
  }

  // ---- a newer copy in IndexedDB is not replaced by an older one left in localStorage ----
  {
    const h = await open([A]);
    await h.ready();
    await h.page.evaluate(({ key, old }) => { localStorage.setItem(key, JSON.stringify({ [old.id]: old })); }, { key: LS.games, old: Object.assign({}, A, { analysed_at: "2026-11-01T10:00:00.000Z", opponent_name: "StaleCopy" }) });
    await h.again();
    check((await h.listed()) === "OldRival", "an older copy of a game left in localStorage does not replace the newer one in IndexedDB");
    await h.close();
  }

  // ---- this browser keeps nothing and the account stops taking writes: settings and progress are not called saved ----
  {
    const refuse = { on: false };
    const acc = account((op, p) => refuse.on && op !== "list" ? "fail" : null);
    const h = await open([], null, { before: async ctx => {
      await acc.before(ctx);
      await ctx.addInitScript(() => {
        Object.defineProperty(window, "localStorage", { get() { throw new DOMException("The operation is insecure.", "SecurityError"); } });
        Object.defineProperty(window, "indexedDB", { get() { throw new DOMException("The operation is insecure.", "SecurityError"); } });
      });
    } });
    await h.ready(); await h.page.waitForTimeout(1500);
    refuse.on = true;
    await h.setGoal(1650);
    check(await until(async () => /^Not saved yet/.test(await h.text("#set-note")), 5000), "with nothing kept in this browser, a goal the account refuses is said to be not saved yet (" + (await h.text("#set-note")).slice(0, 40) + ")");
    await h.page.click("#tab-trainer"); await h.page.waitForSelector('[data-run="safe"]', { timeout: 30000 });
    await h.page.click('[data-run="safe"]');
    for (let i = 0; i < 2; i++) {
      await h.page.waitForSelector("[data-safe]", { timeout: 8000 }); await h.page.click('[data-safe="safe"]'); await h.page.waitForTimeout(250);
      if (await h.has("#next")) { await h.page.click("#next"); await h.page.waitForTimeout(200); }
    }
    const warned = await until(async () => (await h.page.locator("#store-banner").isVisible()) && /Not saved yet: your goal and settings and your training progress/.test(await h.text("#store-banner")), 10000);
    check(warned, "the warning across the page names the settings and the training progress the account has not taken");
    refuse.on = false;
    check(await until(() => (acc.get("state/settings") || {}).target_rating === 1650 && !!acc.get("state/gym"), 40000), "the app keeps offering them, and the account takes the goal and the progress without the page being touched");
    check(warned && await until(async () => !(await h.page.locator("#store-banner").isVisible())), "and the warning goes away");
    await h.close();
  }

  // ---- a deletion another tab is waiting to pass on survives this tab being looked at, or saving the details ----
  for (const how of ["looked at", "save"]) {
    const off = { on: false };
    // "looked at": the account takes everything but deletions. "save": it takes nothing at all.
    const acc = account((op, p) => how === "save" ? (off.on ? "fail" : null) : op === "del" ? "fail" : null);
    acc.put("games/" + A.id, A); acc.put("games/" + Bg.id, Bg);
    const one = await open([A, Bg], { [LS.sync]: { sent: { [A.id]: 1, [Bg.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await one.ready(); await one.page.waitForTimeout(800);
    const two = await open(null, null, { ctx: one.ctx });
    await two.ready(); await two.page.waitForTimeout(800);
    off.on = true;
    await one.del("MidRival");
    const pending = acc.games() === ID(0) + ", " + ID(2) && !!((await one.ls(LS.sync)).gone || {})[ID(2)];
    if (how === "save") { await two.page.click("#tab-add"); await two.page.waitForSelector("#set-save"); await two.page.click("#set-save"); await two.page.waitForTimeout(600); }
    else { await two.look(); await two.page.waitForTimeout(1500); }
    check(pending && !!((await one.ls(LS.sync)).gone || {})[ID(2)], how === "save" ? "saving the details in a second tab keeps on record a deletion the account has not been told of" : "a second tab looked at again keeps on record a deletion the account has not been told of");
    off.on = false; acc.state.on = false;
    await two.close();
    await one.again(); await one.page.waitForTimeout(800);
    check((await one.listed()) === "OldRival" && await until(() => acc.games() === ID(0)), "at the next visit the game deleted in the first tab is not listed, and the account no longer holds it (" + how + ")");
    await one.close();
  }

  // ---- a tab that opened while the account did not answer, after another tab deleted a game ----
  {
    const off = { on: false };
    const acc = account(() => off.on ? "fail" : null);
    acc.put("games/" + A.id, A); acc.put("games/" + Bg.id, Bg);
    const one = await open([A, Bg], { [LS.sync]: { sent: { [A.id]: 1, [Bg.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await one.ready(); await one.page.waitForTimeout(800);
    off.on = true;
    const two = await open(null, null, { ctx: one.ctx });
    await two.ready(); await two.page.waitForTimeout(800);
    off.on = false;
    await one.del("MidRival"); await one.page.waitForTimeout(800);
    const deleted = acc.games() === ID(0);
    await two.look(); await two.page.waitForTimeout(2500);
    check(deleted && acc.games() === ID(0) && (await two.listed()) === "OldRival", "a tab that opened while the account did not answer drops a game another tab deleted, instead of uploading it again");
    await two.close();
    await one.again(); await one.page.waitForTimeout(800);
    check((await one.listed()) === "OldRival" && acc.games() === ID(0), "and the game stays deleted at the next visit");
    await one.close();
  }

  // ---- a game IndexedDB refused at first is kept in localStorage; its coach review then goes to IndexedDB ----
  {
    const acc = account(() => "fail", { sample: true });
    const h = await open([], null, { before: async ctx => {
      await acc.before(ctx);
      await ctx.addInitScript(() => {
        const real = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function () {
          if (this.name === "games" && !localStorage.getItem("idb-failed-once")) { localStorage.setItem("idb-failed-once", "1"); throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); }
          return real.apply(this, arguments);
        };
      });
    } });
    await h.ready(); await h.page.waitForTimeout(500);
    await h.add(SHORT(1, "NewRival"));
    const fell = (await h.idb()).length === 0 && !!((await h.ls(LS.games)) || {})[ID(1)];
    await h.page.click("#coach-go");
    await h.page.waitForFunction(() => { const el = document.querySelector("#coach-text"); return el && !el.hidden && /watch your loose pieces/.test(el.textContent); }, null, { timeout: 20000 });
    await h.page.waitForTimeout(600);
    check(fell && /loose pieces/.test(((await h.idb())[0] || {}).coach_notes || "") && (await h.ls(LS.games)) == null, "a game first kept in the localStorage fallback leaves it once IndexedDB takes it with its coach review");
    await h.again();
    await h.page.click("#tab-games"); await h.page.waitForTimeout(250);
    await h.page.locator("#view-games tr[data-g]").first().locator("button").click(); await h.page.waitForTimeout(500);
    const shown = await h.page.evaluate(() => { const el = document.querySelector("#coach-text"); return el && !el.hidden ? el.textContent : ""; });
    check(/watch your loose pieces/.test(shown) && /loose pieces/.test(((await h.idb())[0] || {}).coach_notes || ""), "and the coach review is still there at the next visit");
    await h.close();
  }

  // ---- a settings write the account answers after the app gave up on it, landing over a newer one ----
  {
    let slow = 0;
    const acc = account((op, p, d) => op === "set" && p === "state/settings" && d && JSON.parse(d).target_rating === 1600 && !slow++ ? { delay: 22000 } : null);
    acc.put("games/" + A.id, A);
    const h = await open([A], { [LS.sync]: { sent: { [A.id]: 1 }, gone: {}, cfg: false } }, { before: acc.before });
    await h.ready(); await h.page.waitForTimeout(1500);
    await h.setGoal(1600); await h.page.waitForTimeout(1000);
    await h.setGoal(1700);
    // The app gives up on the first write after 20 seconds and sends the second; then the first lands.
    const landed = await until(() => acc.state.late >= 1, 40000);
    check(landed && await until(() => (acc.get("state/settings") || {}).target_rating === 1700, 8000), "when a settings write the app gave up on lands over a newer goal, the newer goal is sent again within seconds");
    await h.again();
    check((await h.goal()) === "1700" && (acc.get("state/settings") || {}).target_rating === 1700, "and the next visit shows the newer goal");
    await h.close();
  }

  // ---- a game deleted, and the page reloaded before this browser had finished deleting it ----
  {
    const acc = account(() => ({ delay: 400 }));
    acc.put("games/" + A.id, A); acc.put("games/" + Bg.id, Bg);
    const h = await open([A, Bg], { [LS.sync]: { sent: { [A.id]: 1, [Bg.id]: 1 }, gone: {}, cfg: false } }, { before: async ctx => {
      await acc.before(ctx);
      // While __holdDel is set, deleting a game from IndexedDB does not commit, as when the page goes away in the middle of it.
      await ctx.addInitScript(() => {
        const real = IDBObjectStore.prototype["delete"];
        IDBObjectStore.prototype["delete"] = function () { if (window.__holdDel && this.name === "games") { this.transaction.abort(); return undefined; } return real.apply(this, arguments); };
      });
    } });
    await h.ready(); await h.page.waitForTimeout(2500);
    await h.page.click("#tab-games");
    await h.page.locator("#view-games tr[data-g]", { hasText: "MidRival" }).locator("button").click();
    await h.page.waitForSelector("#del-game");
    await h.page.evaluate(() => { window.__holdDel = true; });
    await h.page.click("#del-game"); await h.page.click("#del-game");
    await h.page.reload();
    await h.page.waitForFunction(() => document.querySelector("#view-today .workout") || document.querySelector("#view-games table"), null, { timeout: 60000 });
    await h.page.waitForTimeout(2500);
    check((await h.listed()) === "OldRival" && ids(await h.idb()) === ID(0), "a game deleted just before a reload, before this browser had finished deleting it, stays deleted here");
    check(await until(() => acc.games() === ID(0)), "and in the account");
    await h.again(); await h.page.waitForTimeout(1500);
    check((await h.listed()) === "OldRival" && acc.games() === ID(0), "and at the visit after that");
    await h.close();
  }

  check(!errors.length, "no page errors in any scenario" + (errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""));
  engine.quit(); await browser.close(); server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
