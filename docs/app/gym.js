/* Chess Coach gym: everything the app trains with beyond the game review.
 *
 *   - drills built from the player's own games: punish the opponent's mistake, "safe or
 *     blunder?", board-vision sprints, opening leaks, winning positions to convert;
 *   - the built-in tactics pack (data/pack.json, mined by tools/mine_pack.py);
 *   - what decided the losses, how the player does after a loss, how often a gift is taken;
 *   - the daily workout, streak, levels and the trainer rating;
 *   - the sparring bot's move choice, the judge behind the safety net, the endgame list;
 *   - reading chess.com and Lichess game lists.
 *
 * Pure logic, like core.js: no DOM, no engine calls. It never grades a game move itself;
 * it only rearranges what the analysis stored (plies, errors, threats) and checks board
 * facts with core.js helpers. Runs in the browser (window.CoachGym) and under Node.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CoachGym = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var Core = null, U = null;
  function init(core) { Core = core; U = core._; }

  var MAJOR = { blunder: 1, mistake: 1 };
  /* Error themes where the move itself was unsafe (as opposed to a chance that was missed). */
  var UNSAFE = { hung_piece_moved: 1, hung_piece_ignored: 1, hung_piece_unguarded: 1, bad_capture: 1, allowed_tactic: 1, allowed_mate: 1 };

  /* ------------------------------------------------------------------ small tools */
  function hash32(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
  /* Seeded random numbers, so a day's workout is the same after a reload. */
  function rng(seed) {
    var a = typeof seed === "number" ? seed >>> 0 : hash32(String(seed));
    return function () { a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function shuffle(xs, rand) { xs = xs.slice(); for (var i = xs.length - 1; i > 0; i--) { var j = Math.floor(rand() * (i + 1)), t = xs[i]; xs[i] = xs[j]; xs[j] = t; } return xs; }
  function pad(n) { return ("0" + n).slice(-2); }
  /* Days are the player's local calendar days, as "2026-12-09". */
  function dayKey(d) { d = d || new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function dayNum(key) { var p = key.split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function addDays(key, n) { var d = new Date((dayNum(key) + n) * 864e5); return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()); }
  function weekday(key) { return new Date(dayNum(key) * 864e5).getUTCDay(); }
  function round1(x) { return Math.round(x * 10) / 10; }
  function pct(a, b) { return b ? Math.round(100 * a / b) : null; }
  function colorName(c) { return c === "w" ? "White" : "Black"; }
  function legalUcis(fen) { var ch = U.board(fen); return ch ? U.legal(ch).map(U.uciOf) : []; }
  function sanOf(fen, uci) { var ch = U.board(fen), m = ch && U.findMove(ch, uci); return m ? m.san : null; }
  function fenBefore(g, i) { return i === 0 ? g.start_fen : g.plies[i - 1].fen; }
  function povWin(g, whiteWin) { return g.player === "white" ? whiteWin : 100 - whiteWin; }
  /* "15...Rxf7 16. Qc2 Nd3+" played from `fen`, as UCI moves. Stops at the first move that does not fit. */
  function parseLine(fen, text) {
    var ch = U.board(fen), out = [], stopped = false;
    if (!ch) return out;
    String(text || "").split(/\s+/).forEach(function (tok) {
      tok = tok.replace(/^\d+\.+/, "");
      if (!tok || stopped) return;
      var m = ch.move(tok, { sloppy: true });
      if (!m) stopped = true; else out.push(U.uciOf(m));
    });
    return out;
  }
  /* One true clause about why a move is strong, from the board alone. "" when there is nothing simple to say. */
  function whyStrong(fen, uci) {
    var ch = U.board(fen), m = ch && U.findMove(ch, uci);
    if (!m) return "";
    U.push(ch, m);
    var mate = ch.in_checkmate();
    ch.undo();
    if (mate) return "it is checkmate";
    var motif = U.detectMotif(fen, uci), label = motif && U.MOTIF_LABELS[motif];
    if (U.isCapture(m)) {
      var s = U.see(ch, m);
      if (s >= 1) return "it wins " + (s >= U.VAL[m.captured] ? "the " + U.NAME[m.captured] + " on " + m.to : U.points(s) + " on " + m.to);
    }
    return label ? "it is a " + label : "";
  }

  /* ------------------------------------------------------------- the built-in pack */
  var PACK_THEMES = {
    hanging: { label: "Free material", order: 1 }, mate1: { label: "Mate in 1", order: 2 }, fork: { label: "Forks", order: 3 },
    pin: { label: "Pins", order: 4 }, skewer: { label: "Skewers", order: 5 }, mate2: { label: "Mate in 2", order: 6 },
    discovered: { label: "Discovered attacks", order: 7 }, combo: { label: "Combinations", order: 8 }, mate3: { label: "Mate in 3", order: 9 }
  };
  /* Which pack themes answer which error type of the game review. */
  var FOCUS_PACK = {
    hung_piece_moved: ["hanging"], hung_piece_ignored: ["hanging"], hung_piece_unguarded: ["hanging", "combo"], bad_capture: ["combo", "hanging"],
    allowed_tactic: ["fork", "pin", "skewer", "discovered"], allowed_mate: ["mate1", "mate2"], missed_mate: ["mate1", "mate2", "mate3"],
    missed_free_piece: ["hanging"], missed_tactic: ["fork", "pin", "skewer", "discovered"], missed_opportunity: ["hanging", "fork"], positional: []
  };
  /* Difficulty steps of the pack on the trainer's own scale. A heuristic, not a chess.com rating. */
  var LEVEL_RATING = { 1: 700, 2: 950, 3: 1200, 4: 1450, 5: 1700 };
  var START_RATING = 900;
  function splitPack(records) {
    var puzzles = [], safe = [], themes = {};
    (records || []).forEach(function (r) {
      if (r.k === "s") safe.push(r);
      else if (PACK_THEMES[r.t]) { puzzles.push(r); themes[r.t] = (themes[r.t] || 0) + 1; }
    });
    return { puzzles: puzzles, safe: safe, themes: themes };
  }
  function packRating(r) { return LEVEL_RATING[r.lv] + (hash32(r.id) % 181) - 90; }
  /* A pack record in the shape the trainer plays ("move" drill, possibly several moves deep). */
  function packPuzzle(r) {
    var ch = U.board(r.pre), last = ch && U.findMove(ch, r.last);
    if (!last) return null;
    var lastLabel = U.moveLabel(r.pre, last.san);
    U.push(ch, last);
    var fen = ch.fen(), turn = U.turnOf(fen), sans = U.sanList(fen, r.sol, 12), follow = [];
    var b = U.board(fen), first = U.findMove(b, r.sol[0]);
    if (!first) return null;
    U.push(b, first);
    for (var k = 1; 2 * k < r.sol.length; k++) {
      var reply = U.findMove(b, r.sol[2 * k - 1]);
      if (!reply) break;
      U.push(b, reply);
      var stepFen = b.fen(), accept = (r.acc && r.acc[k]) || [r.sol[2 * k]], next = U.findMove(b, r.sol[2 * k]);
      if (!next) break;
      follow.push({ reply: r.sol[2 * k - 1], accept: accept, accept_san: accept.map(function (u) { return sanOf(stepFen, u); }).filter(Boolean), legal: legalUcis(stepFen) });
      U.push(b, next);
    }
    var accept0 = (r.acc && r.acc[0]) || [r.sol[0]], mate = r.t.indexOf("mate") === 0;
    return {
      id: r.id, kind: "move", src: "pack", fen: fen, placement: fen.split(" ")[0], side: turn, move_side: turn, last_move: r.last, last_san: last.san,
      solutions: accept0, solutions_san: accept0.map(function (u) { return sanOf(fen, u); }).filter(Boolean), best_san: sans[0], line_san: sans, line_uci: r.sol,
      theme: "pk_" + r.t, theme_label: PACK_THEMES[r.t].label, level: r.lv, rating: packRating(r), win_loss: 0, legal: legalUcis(fen), follow: follow,
      prompt: mate ? "Your opponent just played " + lastLabel + ". There is a forced checkmate. Find it." : "Your opponent just played " + lastLabel + ". That was a mistake. Find the move that punishes it.",
      context: "Built-in tactics pack, level " + r.lv + " of 5." + (follow.length ? " This one is " + (follow.length + 1) + " moves deep." : ""),
      explanation: r.x
    };
  }
  /* Choose pack puzzles for a run: ones that were missed and are due again first, then unseen
   * ones a little below the player's trainer rating (so about four in five get solved). */
  function pickPack(pack, o) {
    var themes = o.themes && o.themes.length ? o.themes : null, srs = o.srs || {}, today = o.today || 0, rand = rng(o.seed || 1), target = (o.rating || START_RATING) - 150;
    var pool = pack.puzzles.filter(function (r) { return !themes || themes.indexOf(r.t) >= 0; });
    var retry = [], fresh = [], rest = [];
    pool.forEach(function (r) {
      var s = srs[r.id];
      if (!s) fresh.push(r);
      else if (s.due <= today) (s.box === 0 ? retry : rest).push(r);
    });
    function near(list) { return list.map(function (r) { return [Math.abs(packRating(r) - target) + rand() * 160, r]; }).sort(function (a, b) { return a[0] - b[0]; }).map(function (x) { return x[1]; }); }
    var out = shuffle(retry, rand).slice(0, Math.ceil(o.n / 3));
    out = out.concat(near(fresh).slice(0, o.n - out.length));
    if (out.length < o.n) out = out.concat(near(rest).slice(0, o.n - out.length));
    if (out.length < o.n) { // everything solved and not yet due: repeat the ones that will come up soonest
      var have = {}; out.forEach(function (r) { have[r.id] = 1; });
      out = out.concat(pool.filter(function (r) { return !have[r.id]; }).sort(function (a, b) { return (srs[a.id] ? srs[a.id].due : 0) - (srs[b.id] ? srs[b.id].due : 0); }).slice(0, o.n - out.length));
    }
    return shuffle(out, rand).map(packPuzzle).filter(Boolean);
  }
  /* Elo-style update of the trainer rating after one pack puzzle. */
  function rateUpdate(rating, played, puzzleRating, ok) {
    var expected = 1 / (1 + Math.pow(10, (puzzleRating - rating) / 400)), k = played < 20 ? 40 : 20;
    return Math.max(400, Math.round(rating + k * ((ok ? 1 : 0) - expected)));
  }

  /* ----------------------------------------------- drills from the player's own games */
  /* The opponent went wrong and the player's move here was fine: find the punishment again.
   * (Chances the player missed are already in the deck as their own errors.) */
  function punishPuzzles(games) {
    var out = [];
    U.sortGames(games).forEach(function (g) {
      var errAt = {};
      g.errors.forEach(function (e) { errAt[e.ply] = e; });
      for (var i = 0; i + 1 < g.plies.length; i++) {
        var opp = g.plies[i], mine = g.plies[i + 1];
        if (opp.is_player || !MAJOR[opp["class"]] || opp.win_loss < 15 || !mine.best_uci) continue;
        var e = errAt[mine.ply];
        if (e && (MAJOR[e["class"]] || e["class"] === "missed_mate")) continue;
        if (povWin(g, opp.win) < 55) continue;
        var fen = opp.fen, ch = U.board(fen), best = ch && U.findMove(ch, mine.best_uci);
        if (!best) continue;
        var accept = [mine.best_uci];
        if (mine.uci !== mine.best_uci && mine.win_loss <= 3) accept.push(mine.uci);
        var why = whyStrong(fen, mine.best_uci), turn = U.turnOf(fen);
        out.push({
          id: g.id + "-p" + mine.ply, kind: "move", src: "punish", verify: true, game: g.id, date: g.date, opponent: g.opponent_name, label: mine.label,
          fen: fen, placement: fen.split(" ")[0], side: turn, move_side: turn, last_move: opp.uci, last_san: opp.san, played_san: mine.san, played_uci: mine.uci,
          solutions: accept, solutions_san: accept.map(function (u) { return sanOf(fen, u); }).filter(Boolean), best_san: best.san, line_san: [best.san], line_uci: [mine.best_uci],
          theme: "punish", theme_label: "Punish it", "class": opp["class"], win_loss: opp.win_loss, legal: U.legal(ch).map(U.uciOf), follow: [],
          prompt: "Your opponent just played " + opp.label + ". That was a mistake. Find the move that punishes it.",
          context: "From your game vs " + g.opponent_name + (g.date ? " on " + g.date : "") + ".",
          explanation: opp.label + " cost your opponent " + Math.round(opp.win_loss) + "% of their winning chances. The engine's answer is " + best.san + (why ? ": " + why : "") + ". In the game you played " + mine.label +
            (mine.uci === mine.best_uci ? ", so you found it." : accept.length > 1 ? ", which was just as good." : ".")
        });
      }
    });
    return out;
  }

  /* A sound move that still deserves a second look: a capture, or a piece put where it can be taken. */
  function looksRisky(ch, m) {
    if (m.flags.indexOf("k") >= 0 || m.flags.indexOf("q") >= 0) return false;
    if (U.isCapture(m)) return true;
    if (m.piece === "p" || m.piece === "k") return false;
    U.push(ch, m);
    var attacked = U.attackers(U.grid(ch), ch.turn(), U.sqIdx(m.to)).length > 0;
    ch.undo();
    return attacked;
  }
  function safeBase(id, fen, uci, src) {
    var ch = U.board(fen), m = ch && U.findMove(ch, uci);
    if (!m) return null;
    return { id: id, kind: "safe", src: src, fen: fen, placement: fen.split(" ")[0], side: m.color, mv: uci, mv_san: m.san, label: U.moveLabel(fen, m.san), risky: looksRisky(ch, m) };
  }
  /* "Safe or blunder?" material from the games: both players' losing moves and their sound ones. */
  function safeFromGames(games) {
    var bad = [], good = [];
    U.sortGames(games).forEach(function (g) {
      var errAt = {};
      g.errors.forEach(function (e) { errAt[e.ply] = e; });
      g.plies.forEach(function (p, i) {
        if (p.move_no < 6) return;
        var isBad = p["class"] === "blunder" || (p["class"] === "mistake" && p.win_loss >= 14), isGood = !p["class"] && p.win_loss <= 1.5;
        if (!isBad && !isGood) return;
        var it = safeBase("sf-" + g.id + "-" + p.ply, fenBefore(g, i), p.uci, "game");
        if (!it) return;
        it.who = p.is_player ? "you" : "opp"; it.game = g.id; it.opponent = g.opponent_name; it.date = g.date;
        if (isGood) {
          it.answer = "safe"; it.refutation = [];
          it.explanation = p.label + " was sound: it gave away no winning chances." + (p.best_uci === p.uci ? " It was the engine's first choice." : "");
          return good.push(it);
        }
        if (p.is_player) {
          var e = errAt[p.ply];
          if (!e || !UNSAFE[e.theme]) return;
          it.refutation = parseLine(p.fen, e.refutation).slice(0, 5); it.explanation = e.explanation;
        } else {
          var nxt = g.plies[i + 1];
          if (!nxt || !nxt.best_uci) return;
          var why = whyStrong(p.fen, nxt.best_uci);
          if (!why) return; // keep to losses with a concrete, checkable reason
          it.refutation = [nxt.best_uci];
          it.explanation = p.label + " loses ground: the engine answers " + U.moveLabel(p.fen, nxt.best_san) + ", and " + why + ".";
        }
        if (!it.refutation.length) return;
        it.answer = "blunder";
        bad.push(it);
      });
    });
    return { bad: bad, good: good };
  }
  function safeFromPack(pack) {
    return {
      bad: pack.puzzles.map(function (r) { return { rec: r, answer: "blunder" }; }),
      good: pack.safe.map(function (r) { return { rec: r, answer: "safe" }; })
    };
  }
  function hydrateSafe(x) {
    if (!x.rec) return x;
    var r = x.rec, it = safeBase("sf-" + r.id, r.pre, x.answer === "blunder" ? r.last : r.mv, "pack");
    if (!it) return null;
    it.answer = x.answer;
    if (x.answer === "blunder") { it.refutation = r.sol.slice(0, 5); it.explanation = it.label + " loses. " + r.x; }
    else { it.refutation = []; it.explanation = r.x; }
    return it;
  }
  /* n items, half sound and half losing, the player's own games first. */
  function safeItems(games, pack, n, seed) {
    var rand = rng(seed), own = safeFromGames(games), pk = safeFromPack(pack || { puzzles: [], safe: [] });
    var nBad = Math.floor(n / 2) + (rand() < 0.5 ? 0 : n % 2), nGood = n - nBad;
    function take(mine, theirs, k, preferRisky) {
      mine = shuffle(mine, rand);
      if (preferRisky) mine.sort(function (a, b) { return (b.risky ? 1 : 0) - (a.risky ? 1 : 0); });
      var a = mine.slice(0, Math.ceil(k * 0.75)), b = shuffle(theirs, rand).slice(0, k - a.length);
      return a.concat(b).concat(mine.slice(a.length, a.length + Math.max(0, k - a.length - b.length)));
    }
    var items = take(own.bad, pk.bad, nBad, false).concat(take(own.good, pk.good, nGood, true)).map(hydrateSafe).filter(Boolean);
    return shuffle(items, rand);
  }

  /* Board-vision sprints. Every answer is computed from the board, nothing is authored. */
  function looseSquares(ch, color) {
    var g = U.grid(ch), out = [];
    for (var i = 0; i < 64; i++) {
      var p = g[i];
      if (p && p.color === color && p.type !== "k" && p.type !== "p" && U.attackers(g, color, i).length === 0) out.push(i);
    }
    return out;
  }
  function hangingSquares(ch, color) { return U.hangingPieces(ch, color).map(function (h) { return U.sqIdx(h.square); }).sort(function (a, b) { return a - b; }); }
  function checkCount(ch) { return U.legal(ch).filter(function (m) { return /[+#]/.test(m.san); }).length; }
  function visionPositions(games, pack) {
    var seen = {}, out = [];
    function add(fen) { var k = fen.split(" ")[0]; if (!seen[k]) { seen[k] = 1; out.push(fen); } }
    (games || []).forEach(function (g) { g.plies.forEach(function (p) { if (p.move_no >= 9 && p.move_no <= 34) add(p.fen); }); });
    if (out.length < 40 && pack) pack.puzzles.forEach(function (r) { add(r.pre); });
    return out;
  }
  var VISION_TASKS = ["loose", "hanging", "checks"];
  function visionItem(fen, task, color, id) {
    var ch = U.board(fen);
    if (!ch || ch.game_over()) return null;
    var it = { id: id, kind: "vision", task: task, fen: fen, placement: fen.split(" ")[0], side: U.turnOf(fen), color: color };
    if (task === "loose") {
      it.answer = looseSquares(ch, color);
      it.prompt = "Tap every " + colorName(color) + " piece (not pawns, not the king) that nothing defends.";
    } else if (task === "hanging") {
      it.answer = hangingSquares(ch, color);
      it.prompt = "Tap every " + colorName(color) + " piece or pawn that " + colorName(color === "w" ? "b" : "w") + " could capture and come out ahead, if it were their move.";
    } else {
      if (ch.in_check()) return null;
      it.color = it.side; it.count = checkCount(ch); it.answer = [];
      it.prompt = colorName(it.side) + " to move. How many different checks are there?";
    }
    return it;
  }
  function visionItems(positions, n, seed, tasks) {
    var rand = rng(seed), out = [], empties = 0, pool = shuffle(positions, rand);
    tasks = tasks && tasks.length ? tasks : VISION_TASKS;
    for (var i = 0; i < pool.length && out.length < n; i++) {
      var task = tasks[out.length % tasks.length], it = visionItem(pool[i], task, rand() < 0.5 ? "w" : "b", "v" + i + task);
      if (!it) continue;
      if (task !== "checks" && !it.answer.length) { if (empties >= Math.ceil(n / 4)) continue; empties++; }
      if (task !== "checks" && it.answer.length > 5) continue;
      out.push(it);
    }
    return out;
  }

  /* Opening positions the player keeps getting wrong (moves 2-12), costliest first. */
  function leaks(games) {
    var groups = {};
    U.sortGames(games).forEach(function (g) {
      g.plies.forEach(function (p, i) {
        if (!p.is_player || p.move_no < 2 || p.move_no > 12) return;
        var fen = fenBefore(g, i), key = fen.split(" ").slice(0, 4).join(" ");
        var gr = groups[key] || (groups[key] = { key: key, count: 0, by: {}, games: [] });
        gr.fen = fen; gr.count++; gr.move_no = p.move_no; gr.side = p.side; gr.opening = g.opening_family; gr.date = g.date;
        if (gr.games.indexOf(g.id) < 0) gr.games.push(g.id);
        var b = gr.by[p.san] || (gr.by[p.san] = { san: p.san, uci: p.uci, n: 0, loss: 0 });
        b.n++; b.loss += p.win_loss;
        if (p.best_uci) { gr.best_uci = p.best_uci; gr.best_san = p.best_san; }
      });
    });
    return Object.keys(groups).map(function (k) {
      var gr = groups[k], main = Object.keys(gr.by).map(function (s) { return gr.by[s]; }).sort(function (a, b) { return b.n - a.n || b.loss - a.loss; })[0];
      return { key: k, fen: gr.fen, count: gr.count, games: gr.games.length, move_no: gr.move_no, side: gr.side, opening: gr.opening, date: gr.date,
        played_san: main.san, played_uci: main.uci, played_n: main.n, avg_loss: round1(main.loss / main.n), best_san: gr.best_san, best_uci: gr.best_uci, cost: round1(main.loss) };
    }).filter(function (r) {
      return r.best_uci && r.best_uci !== r.played_uci && ((r.played_n >= 2 && r.avg_loss >= 4) || r.avg_loss >= 9);
    }).sort(function (a, b) { return b.cost - a.cost; });
  }
  function leakPuzzles(games) {
    return leaks(games).slice(0, 30).map(function (r) {
      var turn = U.turnOf(r.fen), times = r.played_n >= 2;
      return {
        id: "lk-" + hash32(r.key).toString(36), kind: "move", src: "leak", verify: true, fen: r.fen, placement: r.fen.split(" ")[0], side: turn, move_side: turn, last_move: null,
        played_san: r.played_san, played_uci: r.played_uci, solutions: [r.best_uci], solutions_san: [r.best_san], best_san: r.best_san, line_san: [r.best_san], line_uci: [r.best_uci],
        theme: "leak", theme_label: "Opening leak", win_loss: r.cost, legal: legalUcis(r.fen), follow: [],
        prompt: times ? "You have had this position " + r.count + " times and played " + r.played_san + " " + r.played_n + " times. Find the better move."
          : "Move " + r.move_no + " of one of your games. You played " + r.played_san + ". Find the better move.",
        context: "From your " + r.opening + " games.",
        explanation: "The engine prefers " + r.best_san + ". " + r.played_san + " cost you about " + Math.round(r.avg_loss) + "% of your winning chances" + (times ? " each time." : ".")
      };
    });
  }

  /* Positions where the player was clearly winning and then went wrong: play them out against the engine. */
  function convertSpots(games) {
    var out = [];
    U.sortGames(games).forEach(function (g) {
      var e = g.errors.filter(function (x) { return MAJOR[x["class"]] && x.win_before >= 80 && x.win_after < 75; })[0];
      if (!e) return;
      out.push({ id: g.id + "-c" + e.ply, game: g.id, fen: e.fen, side: U.turnOf(e.fen), opponent: g.opponent_name, date: g.date, label: e.label, win_before: e.win_before, result: g.result, last_move: e.last_move });
    });
    return out.reverse();
  }

  /* ------------------------------------------------------------------- insights */
  /* For each game that was not won: the single error that cost the most while the game was still open. */
  function decisive(games, S) {
    var rows = {}, n = 0, none = 0;
    games.forEach(function (g) {
      if (g.result !== "loss" && g.result !== "draw") return;
      n++;
      var c = g.errors.filter(function (e) { return (MAJOR[e["class"]] || e["class"] === "missed_mate") && e.win_before >= 35; }).sort(function (a, b) { return b.win_loss - a.win_loss; })[0];
      if (!c) { none++; return; }
      var r = rows[c.theme] || (rows[c.theme] = { theme: c.theme, label: S.themes[c.theme].label, count: 0, examples: [] });
      r.count++; r.examples.push({ game: g.id, label: c.label, opponent: g.opponent_name, date: g.date });
    });
    var list = Object.keys(rows).map(function (k) { rows[k].share = pct(rows[k].count, n); return rows[k]; }).sort(function (a, b) { return b.count - a.count; });
    return { games: n, none: none, rows: list };
  }
  /* How often the player keeps the advantage after the opponent blunders. */
  function punishRate(games) {
    var chances = 0, taken = 0;
    games.forEach(function (g) {
      for (var i = 0; i + 1 < g.plies.length; i++) {
        var opp = g.plies[i], mine = g.plies[i + 1];
        if (opp.is_player || opp["class"] !== "blunder") continue;
        chances++;
        if (!MAJOR[mine["class"]]) taken++;
      }
    });
    return { chances: chances, taken: taken, pct: pct(taken, chances) };
  }
  function threatStats(games) {
    var total = 0, missed = 0;
    games.forEach(function (g) { (g.threats || []).forEach(function (t) { total++; if (t.outcome === "missed") missed++; }); });
    return { total: total, missed: missed, handled_pct: pct(total - missed, total) };
  }
  /* When a game started, from the PGN's UTC tags (chess.com and Lichess both write them). */
  function gameStart(g) {
    var pgn = g.pgn || "", d = /\[UTCDate\s+"(\d{4})\.(\d{2})\.(\d{2})"\]/.exec(pgn), t = /\[UTCTime\s+"(\d{1,2}):(\d{2}):(\d{2})"\]/.exec(pgn);
    return d && t ? Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2], +t[3]) : null;
  }
  /* Playing sessions (games started within 75 minutes of the one before) and what a loss does to the next game. */
  function sessions(games) {
    var timed = games.map(function (g) { return { g: g, t: gameStart(g) }; }).filter(function (x) { return x.t != null; }).sort(function (a, b) { return a.t - b.t; });
    function bucket() { return { n: 0, pts: 0, blunders: 0 }; }
    var after = bucket(), other = bucket(), byPos = [bucket(), bucket(), bucket(), bucket()], count = 0, pos = 0, longest = 0;
    timed.forEach(function (x, i) {
      var prev = timed[i - 1], same = prev && x.t - prev.t <= 75 * 60e3;
      if (same) pos++; else { pos = 0; count++; }
      longest = Math.max(longest, pos + 1);
      var pts = x.g.result === "win" ? 1 : x.g.result === "draw" ? 0.5 : 0, bl = x.g.player_summary.blunder;
      [same && prev.g.result === "loss" ? after : other, byPos[Math.min(pos, 3)]].forEach(function (b) { b.n++; b.pts += pts; b.blunders += bl; });
    });
    function done(b) { return { n: b.n, score_pct: pct(b.pts, b.n), blunders_per_game: b.n ? Math.round(100 * b.blunders / b.n) / 100 : null }; }
    return { timed: timed.length, sessions: count, longest: longest, after_loss: done(after), otherwise: done(other), by_position: byPos.map(done) };
  }

  /* ------------------------------------------------ progress: xp, streak, levels */
  function newState() { return { v: 1, xp: 0, days: {}, rating: START_RATING, rated: 0, skills: {}, endgames: {}, spar: [], convert: {}, runs: 0, updated: 0 }; }
  function normalise(G) {
    var d = newState();
    G = G && typeof G === "object" ? G : {};
    Object.keys(d).forEach(function (k) { if (G[k] == null || typeof G[k] !== typeof d[k]) G[k] = d[k]; });
    if (!Array.isArray(G.spar)) G.spar = [];
    return G;
  }
  function dayOf(G, key) { return G.days[key] || (G.days[key] = { xp: 0, n: 0, ok: 0, sec: 0, blocks: {} }); }
  function addXp(G, key, xp) { dayOf(G, key).xp += xp; G.xp += xp; return xp; }
  /* One drill answer: counts towards the day, the skill's accuracy and the xp total. */
  function logAttempt(G, key, skill, ok, xp) {
    var d = dayOf(G, key), s = G.skills[skill] || (G.skills[skill] = { n: 0, ok: 0, recent: "" });
    d.n++; s.n++;
    if (ok) { d.ok++; s.ok++; }
    s.recent = (s.recent + (ok ? "1" : "0")).slice(-30);
    return addXp(G, key, xp == null ? (ok ? 10 : 3) : xp);
  }
  function completeBlock(G, key, block, xp) {
    var d = dayOf(G, key);
    if (d.blocks[block]) return 0;
    d.blocks[block] = 1;
    return addXp(G, key, xp);
  }
  function skillAcc(G, skill) {
    var s = G.skills[skill];
    if (!s || !s.recent) return null;
    return { n: s.n, recent: s.recent.length, pct: pct(s.recent.split("1").length - 1, s.recent.length) };
  }
  /* A day counts for the streak once a workout block is finished or ten drill answers are in. */
  function activeDay(d) { return !!d && (Object.keys(d.blocks || {}).length > 0 || d.n >= 10); }
  function streak(G, today) {
    var n = 0, k = today, best = 0, run = 0, prev = null;
    if (!activeDay(G.days[k])) k = addDays(k, -1);
    while (activeDay(G.days[k])) { n++; k = addDays(k, -1); }
    Object.keys(G.days).filter(function (x) { return activeDay(G.days[x]); }).sort().forEach(function (x) { run = prev != null && dayNum(x) === prev + 1 ? run + 1 : 1; prev = dayNum(x); best = Math.max(best, run); });
    return { days: n, today: activeDay(G.days[today]), best: Math.max(best, n) };
  }
  function lastDays(G, today, n) {
    var out = [];
    for (var i = n - 1; i >= 0; i--) { var k = addDays(today, -i), d = G.days[k]; out.push({ key: k, active: activeDay(d), xp: d ? d.xp : 0, n: d ? d.n : 0, sec: d ? d.sec : 0, today: i === 0, dow: weekday(k) }); }
    return out;
  }
  var TITLES = [[1, "Pawn"], [3, "Knight"], [6, "Bishop"], [10, "Rook"], [15, "Queen"], [21, "King"]];
  function level(xp) {
    var lv = Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1, base = 100 * (lv - 1) * (lv - 1), next = 100 * lv * lv, title = "Pawn";
    TITLES.forEach(function (t) { if (lv >= t[0]) title = t[1]; });
    return { level: lv, title: title, into: xp - base, span: next - base, next: next };
  }
  function prune(G, today) {
    var cut = dayNum(today) - 400;
    Object.keys(G.days).forEach(function (k) { if (dayNum(k) < cut) delete G.days[k]; });
    G.spar = G.spar.slice(-60);
    return G;
  }

  /* --------------------------------------------------------- the daily workout */
  var MIN_THEME = 8;
  var PACK_ROTATION = ["hanging", "mate1", "fork", "pin", "mate2", "skewer", "discovered", "combo"];
  /* ctx: { day, hasGames, due, counts: {punish, leaks, convert}, focus: [error theme keys], packThemes: {theme: n}, G, endgame: {id, name} | null } */
  function dailyPlan(ctx) {
    var G = ctx.G, done = (G.days[ctx.day] || {}).blocks || {}, wd = weekday(ctx.day), n = dayNum(ctx.day), blocks = [], counts = ctx.counts || {};
    var have = ctx.packThemes || {}, want = [];
    // A theme needs enough puzzles to fill a run of its own; the rest only appear in mixed runs.
    function enough(t) { return have[t] >= MIN_THEME; }
    (ctx.focus || []).forEach(function (f) { (FOCUS_PACK[f] || []).forEach(function (t) { if (enough(t) && want.indexOf(t) < 0) want.push(t); }); });
    var fromFocus = want.length > 0;
    if (!want.length) want = PACK_ROTATION.filter(enough);
    var theme = want.length ? want[n % want.length] : null;

    blocks.push({ key: "vision", title: "Warm-up: board vision", detail: "One minute. Tap the pieces nothing defends, count the checks. This is the scan a blunder check runs on.", minutes: 1, xp: 20 });
    // A block that was finished today stays on the list even when nothing is left for it.
    if (ctx.due > 0 || done.deck) blocks.push({ key: "deck", title: "Your own mistakes", detail: ctx.due > 0 ? ctx.due + (ctx.due === 1 ? " position" : " positions") + " from your games " + (ctx.due === 1 ? "is" : "are") + " due for review." : "Nothing else from your games is due today.", count: Math.min(ctx.due || 8, 8), minutes: 4, xp: 30 });
    blocks.push({ key: "safe", title: "Safe or blunder?", detail: "Eight moves" + (ctx.hasGames ? ", yours and your opponents'" : "") + ". Decide whether each one drops something before you see the answer.", count: 8, minutes: 3, xp: 30 });
    if (theme) blocks.push({ key: "pack", theme: theme, title: "Tactics: " + PACK_THEMES[theme].label.toLowerCase(), detail: fromFocus ? "Chosen because of the errors that cost you most in your games." : "Eight puzzles at your level.", count: 8, minutes: 5, xp: 40 });

    var extra = null;
    if (wd === 1 || wd === 4) extra = ctx.endgame ? { key: "endgame", id: ctx.endgame.id, title: "Endgame: " + ctx.endgame.name.toLowerCase(), detail: "Play it out against the engine. Three clean wins in a row and it counts as learned.", minutes: 4, xp: 40 } : null;
    else if (wd === 2 || wd === 5) extra = counts.punish >= 4 || done.punish ? { key: "punish", title: "Punish it", detail: "Your opponents' mistakes from your own games. Six of them.", count: 6, minutes: 3, xp: 30 } : null;
    else if (wd === 0) extra = counts.convert || done.convert ? { key: "convert", title: "Convert a won game", detail: "A position you were winning and did not win. Play it out against the engine.", minutes: 6, xp: 40 }
      : counts.leaks >= 3 || done.leaks ? { key: "leaks", title: "Opening leaks", detail: "Positions from your openings where you keep losing ground.", count: Math.min(6, counts.leaks || 6), minutes: 3, xp: 30 } : null;
    blocks.push(extra || { key: "spar", title: "Sparring with the safety net", detail: "One game against the engine. If you blunder, the game stops and you find out why before you take it back.", minutes: 10, xp: 50 });
    blocks.push({ key: "play", title: "Play, then add the games", detail: "Two rapid games (15|10). Stop for the day after two losses in a row. Import them afterwards so tomorrow's workout uses them.", manual: true, minutes: 0, xp: 20 });

    blocks.forEach(function (b) { b.done = !!done[b.key]; });
    var core = blocks.filter(function (b) { return !b.manual; });
    return { day: ctx.day, blocks: blocks, minutes: core.reduce(function (a, b) { return a + b.minutes; }, 0), done: core.filter(function (b) { return b.done; }).length, total: core.length, complete: core.every(function (b) { return b.done; }) };
  }

  /* ------------------------------------------------------------ importing games */
  function chesscomArchivesUrl(user) { return "https://api.chess.com/pub/player/" + encodeURIComponent(String(user).trim().toLowerCase()) + "/games/archives"; }
  /* months: parsed monthly archives, any order. Returns the newest `limit` standard games not in `known`. */
  function chesscomPick(months, limit, known) {
    var games = [], skipped = 0, out = [];
    (months || []).forEach(function (m) { ((m && m.games) || []).forEach(function (g) { if (g && g.pgn && (!g.rules || g.rules === "chess")) games.push(g); }); });
    games.sort(function (a, b) { return (b.end_time || 0) - (a.end_time || 0); });
    for (var i = 0; i < games.length && out.length < limit; i++) {
      var m = /chess\.com\/game\/(?:live|daily)\/(\d+)/.exec(games[i].url || "");
      if (m && known && known["cc-" + m[1]]) { skipped++; continue; }
      out.push(games[i].pgn);
    }
    return { pgn: out.join("\n\n"), count: out.length, skipped: skipped, total: games.length };
  }
  function lichessUrl(user, limit) { return "https://lichess.org/api/games/user/" + encodeURIComponent(String(user).trim()) + "?max=" + limit + "&clocks=true&opening=true&perfType=bullet,blitz,rapid,classical,correspondence"; }

  /* ------------------------------------------------------ playing against the engine */
  /* How the bot chooses among the engine's top lines. Lower levels look at more candidate moves and pick worse ones more often. */
  var LEVELS = [
    { id: 1, name: "Level 1", blurb: "Plays sensible moves but gives material away now and then. Punish it.", depth: 9, lines: 10, window: 300, wild: 0.2 },
    { id: 2, name: "Level 2", blurb: "Makes smaller slips, less often. A fair fight for a club beginner.", depth: 10, lines: 8, window: 200, wild: 0.1 },
    { id: 3, name: "Level 3", blurb: "Solid. Rarely gives anything away for free.", depth: 11, lines: 5, window: 110, wild: 0.04 },
    { id: 4, name: "Level 4", blurb: "Close to the engine's best. You will have to earn it.", depth: 12, lines: 3, window: 45, wild: 0 },
    { id: 5, name: "Full strength", blurb: "The engine's best move every time. Used for endgames and won positions.", depth: 14, lines: 1, window: 0, wild: 0 }
  ];

  /* lines: engine output for the bot's position, best first, scores from White's view. Returns a UCI move. */
  function botMove(lines, lv, rand, color) {
    lines = (lines || []).filter(function (l) { return l.pv && l.pv.length; });
    if (!lines.length) return null;
    var best = U.cpFor(lines[0], color), bestMate = U.mateFor(lines[0], color);
    if (bestMate != null && bestMate > 0 && bestMate <= 2) return lines[0].pv[0]; // it never misses a short mate
    var pool = lines.filter(function (l) { var m = U.mateFor(l, color); return !(m != null && m < 0 && m >= -2); }); // or walks into one by choice
    if (!pool.length) pool = lines;
    // Now and then a weak bot plays any of the moves it looked at, the way a tired player does.
    if (lv.wild && rand() < lv.wild) return pool[Math.floor(rand() * pool.length)].pv[0];
    pool = pool.filter(function (l) { return best - U.cpFor(l, color) <= lv.window; });
    if (!pool.length) return lines[0].pv[0];
    var t = Math.max(1, lv.window / 2), weights = pool.map(function (l) { return Math.exp(-(best - U.cpFor(l, color)) / t); });
    var x = rand() * weights.reduce(function (a, b) { return a + b; }, 0);
    for (var i = 0; i < pool.length; i++) { x -= weights[i]; if (x <= 0) return pool[i].pv[0]; }
    return pool[pool.length - 1].pv[0];
  }
  /* Grade the player's move from the engine's view before and after it. */
  function judge(before, after, uci, color) {
    var wb = U.winFor(before, color), wa = U.winFor(after, color), loss = before.pv[0] === uci ? 0 : Math.max(0, wb - wa);
    var verdict = loss >= 20 ? "blunder" : loss >= 10 ? "mistake" : loss >= 5 ? "inaccuracy" : "ok";
    // The safety net stops the game for a real blunder, unless the game is decided either way.
    return { loss: round1(loss), win_before: round1(wb), win_after: round1(wa), verdict: verdict, stop: loss >= 18 && !(wb >= 97 && wa >= 88) };
  }
  /* The review's own wording for a move played against the bot. */
  function explain(fen, uci, before, after, S, oppErred) {
    var ch = U.board(fen), m = ch && U.findMove(ch, uci);
    if (!m) return null;
    U.push(ch, m);
    var d = U.describe(fen, ch.fen(), uci, m.san, before, after, null, false, !!oppErred, false, S.themes), group = S.themes[d.theme].group;
    return { theme: d.theme, label: S.themes[d.theme].label, habit: S.themes[d.theme].habit, text: d.explanation, missed: group === "vision", reply: after.pv[0] || null, best: before.pv[0] || null, best_san: before.pv[0] ? sanOf(fen, before.pv[0]) : null };
  }
  function gameEnd(ch) {
    if (ch.in_checkmate()) return { type: "checkmate", winner: ch.turn() === "w" ? "b" : "w" };
    if (ch.in_stalemate()) return { type: "stalemate" };
    if (ch.insufficient_material()) return { type: "insufficient material" };
    if (ch.in_threefold_repetition()) return { type: "repetition" };
    if (ch.in_draw()) return { type: "the 50-move rule" };
    return null;
  }

  /* Must-know endings. The fixed positions are checked against the engine in tests/js/test_gym.js. */
  var ENDGAMES = [
    { id: "kqk", name: "Queen and king checkmate", goal: "win", until: "mate", random: "Q", side: "w",
      tip: "Use the queen to shrink the box the king lives in, a knight's move away from it. Bring your own king up. Check for stalemate before every queen move." },
    { id: "krk", name: "Rook and king checkmate", goal: "win", until: "mate", random: "R", side: "w",
      tip: "Cut the king off with the rook. Walk your king up until the kings face each other, then check to push it back a row. Repeat." },
    { id: "krrk", name: "Ladder mate with two rooks", goal: "win", until: "mate", random: "RR", side: "w",
      tip: "One rook holds a row, the other checks on the next one. Keep both rooks far from the king." },
    { id: "kpk-win", name: "King and pawn: win it", goal: "win", until: "material", side: "w",
      fens: ["8/8/8/4k3/8/8/3KP3/8 w - - 0 1", "8/4k3/8/2K5/3P4/8/8/8 w - - 0 1", "8/1k6/8/8/3P4/3K4/8/8 w - - 0 1", "8/8/6k1/8/8/8/4KP2/8 w - - 0 1"],
      tip: "The king goes first, the pawn follows. Get your king in front of the pawn and take the opposition; only push when the king has cleared the way." },
    { id: "kpk-draw", name: "King and pawn: hold the draw", goal: "draw", hold: 12, side: "b",
      fens: ["8/8/8/3k4/8/3KP3/8/8 b - - 0 1", "8/8/4k3/8/4PK2/8/8/8 b - - 0 1", "5k2/8/8/6K1/5P2/8/8/8 b - - 0 1", "4k3/8/1K6/8/3P4/8/8/8 b - - 0 1"],
      tip: "Stay in front of the pawn. When you must step back, step straight back, so you can take the opposition when their king comes forward." },
    { id: "lucena", name: "Lucena: build the bridge", goal: "win", until: "material", side: "w",
      fens: ["1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1"],
      tip: "Check the king one more file away, bring your rook to the fourth rank, then walk your king out. The rook blocks the last check: that is the bridge." },
    { id: "philidor", name: "Philidor: hold a rook ending a pawn down", goal: "draw", hold: 14, side: "b",
      fens: ["4k3/7R/r7/4PK2/8/8/8/8 b - - 0 1"],
      tip: "Keep your rook on your third rank so their king cannot come forward. The moment the pawn steps onto that rank, drop your rook to the far end and check from behind." }
  ];
  /* A random legal position for the basic mates: White to move, Black not in check, no mate in one. */
  function randomEndgame(pieces, rand) {
    for (var tries = 0; tries < 400; tries++) {
      var sq = [], grid = [];
      while (sq.length < pieces.length + 2) { var s = Math.floor(rand() * 64); if (sq.indexOf(s) < 0) sq.push(s); }
      var wk = sq[0], bk = sq[1];
      if (Math.abs((wk % 8) - (bk % 8)) <= 1 && Math.abs(Math.floor(wk / 8) - Math.floor(bk / 8)) <= 1) continue;
      var bf = bk % 8, br = Math.floor(bk / 8);
      if (bf === 0 || bf === 7 || br === 0 || br === 7) continue; // start with the king off the edge: more to do
      for (var i = 0; i < 64; i++) grid.push("");
      grid[wk] = "K"; grid[bk] = "k";
      for (var k = 0; k < pieces.length; k++) grid[sq[k + 2]] = pieces[k];
      var rows = [];
      for (var r = 0; r < 8; r++) {
        var row = "", gap = 0;
        for (var f = 0; f < 8; f++) { var p = grid[r * 8 + f]; if (!p) gap++; else { if (gap) { row += gap; gap = 0; } row += p; } }
        rows.push(row + (gap || ""));
      }
      var fen = rows.join("/") + " w - - 0 1", ch = U.board(fen);
      if (!ch || ch.game_over()) continue;
      if (U.attackers(U.grid(ch), "w", bk).length) continue;
      var loose = false;
      for (k = 0; k < pieces.length; k++) { var ps = sq[k + 2]; if (Math.abs((ps % 8) - bf) <= 1 && Math.abs(Math.floor(ps / 8) - br) <= 1) loose = true; }
      if (loose) continue;
      if (U.legal(ch).some(function (m) { return m.san.indexOf("#") >= 0; })) continue;
      return fen;
    }
    return null;
  }
  function endgameStart(eg, rand) { return eg.random ? randomEndgame(eg.random.split(""), rand) : eg.fens[Math.floor(rand() * eg.fens.length)]; }
  function endgameMastered(G, id) { var e = G.endgames[id]; return !!e && e.streak >= 3; }
  function nextEndgame(G) { for (var i = 0; i < ENDGAMES.length; i++) if (!endgameMastered(G, ENDGAMES[i].id)) return ENDGAMES[i]; return ENDGAMES[dayNum(dayKey()) % ENDGAMES.length]; }
  function recordEndgame(G, id, won, clean, moves) {
    var e = G.endgames[id] || (G.endgames[id] = { tries: 0, wins: 0, streak: 0, best: null });
    e.tries++;
    if (won) { e.wins++; e.streak = clean ? e.streak + 1 : 0; if (e.best == null || moves < e.best) e.best = moves; }
    else e.streak = 0;
    return e;
  }

  return {
    init: init, rng: rng, shuffle: shuffle, dayKey: dayKey, dayNum: dayNum, addDays: addDays, weekday: weekday, hash32: hash32,
    PACK_THEMES: PACK_THEMES, FOCUS_PACK: FOCUS_PACK, LEVEL_RATING: LEVEL_RATING, START_RATING: START_RATING, splitPack: splitPack, packPuzzle: packPuzzle, packRating: packRating, pickPack: pickPack, rateUpdate: rateUpdate,
    punishPuzzles: punishPuzzles, safeItems: safeItems, safeFromGames: safeFromGames, hydrateSafe: hydrateSafe, visionPositions: visionPositions, visionItems: visionItems, visionItem: visionItem, VISION_TASKS: VISION_TASKS,
    leaks: leaks, leakPuzzles: leakPuzzles, convertSpots: convertSpots,
    decisive: decisive, punishRate: punishRate, threatStats: threatStats, sessions: sessions, gameStart: gameStart,
    newState: newState, normalise: normalise, addXp: addXp, logAttempt: logAttempt, completeBlock: completeBlock, skillAcc: skillAcc, streak: streak, lastDays: lastDays, level: level, prune: prune,
    dailyPlan: dailyPlan, chesscomArchivesUrl: chesscomArchivesUrl, chesscomPick: chesscomPick, lichessUrl: lichessUrl,
    MIN_THEME: MIN_THEME, LEVELS: LEVELS, botMove: botMove, judge: judge, explain: explain, gameEnd: gameEnd,
    ENDGAMES: ENDGAMES, randomEndgame: randomEndgame, endgameStart: endgameStart, endgameMastered: endgameMastered, nextEndgame: nextEndgame, recordEndgame: recordEndgame,
    _: { parseLine: parseLine, whyStrong: whyStrong, looksRisky: looksRisky, looseSquares: looseSquares, hangingSquares: hangingSquares, checkCount: checkCount, legalUcis: legalUcis }
  };
});
