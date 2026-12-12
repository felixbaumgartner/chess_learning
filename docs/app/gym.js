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
  /* What the board shows about a strong move: is it mate, does it take something and come out ahead on
   * that square, does it carry a motif. Nothing here says what the move wins in the end: a capture can be
   * answered elsewhere, and only an engine line knows that. */
  function strongFacts(fen, uci) {
    var ch = U.board(fen), m = ch && U.findMove(ch, uci);
    if (!m) return null;
    U.push(ch, m);
    var mate = ch.in_checkmate(), loose = !mate && U.hangingPieces(ch, m.color).some(function (h) { return h.square === m.to; });
    ch.undo();
    // A "fork" by a piece that can simply be taken is no fork: the motif only counts when the piece that moved is safe there.
    var motif = mate || loose ? null : U.detectMotif(fen, uci), takes = null;
    if (!mate && U.isCapture(m) && U.see(ch, m) >= 1) takes = m.flags.indexOf("e") >= 0 ? "the pawn en passant" : "the " + U.NAME[m.captured] + " on " + m.to;
    return { mate: mate, takes: takes, motif: (motif && U.MOTIF_LABELS[motif]) || null };
  }
  /* A piece the last move left to be taken, when taking it is among the moves the engine's count accepts (accept:
   * UCI moves for the side to move in fen). null otherwise: a piece that can be won on its square may still be
   * poisoned, and only the engine knows that. With it, "Qb3 leaves the queen to be taken" is said before anything
   * about an in-between check that takes a pawn first. */
  function leftToTake(fen, accept) {
    var ch = U.board(fen);
    if (!ch) return null;
    var left = U.hangingPieces(ch, ch.turn() === "w" ? "b" : "w")[0];
    if (!left || left.wins < 3) return null;
    for (var i = 0; i < accept.length; i++) {
      var m = U.findMove(ch, accept[i]);
      if (m && U.isCapture(m) && m.to === left.square) return { piece: left.piece, square: left.square, uci: accept[i], san: m.san };
    }
    return null;
  }
  /* One true clause about why a move is strong, from the board alone. "" when there is nothing simple to say. */
  function whyStrong(fen, uci) {
    var f = strongFacts(fen, uci);
    if (!f) return "";
    return f.mate ? "it is checkmate" : f.takes ? "it takes " + f.takes : f.motif ? "it is a " + f.motif : "";
  }

  /* ------------------------------------------------------------- the built-in pack */
  var PACK_THEMES = {
    hanging: { label: "Free material", order: 1 }, mate1: { label: "Mate in 1", order: 2 }, fork: { label: "Forks", order: 3 },
    pin: { label: "Pins and skewers", order: 4 }, mate2: { label: "Mate in 2", order: 6 },
    discovered: { label: "Discovered attacks", order: 7 }, combo: { label: "Combinations", order: 8 }, mate3: { label: "Mate in 3", order: 9 }
  };
  /* Which pack themes answer which error type of the game review. */
  var FOCUS_PACK = {
    hung_piece_moved: ["hanging"], hung_piece_ignored: ["hanging"], hung_piece_unguarded: ["hanging", "combo"], bad_capture: ["combo", "hanging"],
    allowed_tactic: ["fork", "pin", "discovered"], allowed_mate: ["mate1", "mate2"], missed_mate: ["mate1", "mate2", "mate3"],
    missed_free_piece: ["hanging"], missed_tactic: ["fork", "pin", "discovered"], missed_opportunity: ["hanging", "fork"], positional: []
  };
  /* Self-play turns up few pins and few skewers, too few of either for a set of its own. They are the same idea seen
   * from two sides (two pieces on one line), so they are trained as one set. The explanation still names which it is. */
  var PACK_JOIN = { skewer: "pin" };
  /* Difficulty steps of the pack on the trainer's own scale. A heuristic, not a chess.com rating. */
  var LEVEL_RATING = { 1: 700, 2: 950, 3: 1200, 4: 1450, 5: 1700 };
  var START_RATING = 900;
  /* The pack file holds puzzles, sound moves (k: "s") and bad captures (k: "b"); see tools/mine_pack.py. */
  function splitPack(records) {
    var puzzles = [], safe = [], bad = [], themes = {};
    (records || []).forEach(function (r) {
      if (r.k === "s") safe.push(r);
      else if (r.k === "b") bad.push(r);
      else if (!r.k && PACK_THEMES[PACK_JOIN[r.t] || r.t]) {
        if (PACK_JOIN[r.t]) { var joined = {}; Object.keys(r).forEach(function (k) { joined[k] = r[k]; }); joined.t = PACK_JOIN[r.t]; r = joined; }
        puzzles.push(r); themes[r.t] = (themes[r.t] || 0) + 1;
      }
    });
    return { puzzles: puzzles, safe: safe, bad: bad, themes: themes };
  }
  /* Per theme: how many puzzles the player has not met yet or is due to meet again. */
  function packLeft(pack, srs, today) {
    var left = {};
    pack.puzzles.forEach(function (r) { var e = (srs || {})[r.id]; if (!e || e.due <= today) left[r.t] = (left[r.t] || 0) + 1; });
    return left;
  }
  /* Per theme: how many puzzles the player has not met at all. */
  function packFresh(pack, srs) {
    var fresh = {};
    pack.puzzles.forEach(function (r) { if (!(srs || {})[r.id]) fresh[r.t] = (fresh[r.t] || 0) + 1; });
    return fresh;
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
    function inSet(r) { return !themes || themes.indexOf(r.t) >= 0; }
    var pool = pack.puzzles.filter(inSet);
    var retry = [], guests = [], fresh = [], rest = [], back = {};
    pack.puzzles.forEach(function (r) {
      var s = srs[r.id], mine = inSet(r);
      if (!s) { if (mine) fresh.push(r); }
      else if (s.due <= today) {
        if (s.box === 0) { (mine ? retry : guests).push(r); back[r.id] = 1; }
        else if (mine) rest.push(r);
      }
    });
    function near(list) { return list.map(function (r) { return [Math.abs(packRating(r) - target) + rand() * 160, r]; }).sort(function (a, b) { return a[0] - b[0]; }).map(function (x) { return x[1]; }); }
    // o.guests: a missed puzzle of another theme may sit in on the run. The daily workout asks for that, because
    // a theme that has been worked through is not chosen again for a long time and its misses would wait as long.
    var out = shuffle(retry, rand).concat(o.guests ? shuffle(guests, rand) : []).slice(0, Math.ceil(o.n / 3));
    out = out.concat(near(fresh).slice(0, o.n - out.length));
    if (out.length < o.n) out = out.concat(near(rest).slice(0, o.n - out.length));
    if (out.length < o.n) { // everything solved and not yet due: repeat the ones that will come up soonest
      var have = {}; out.forEach(function (r) { have[r.id] = 1; });
      out = out.concat(pool.filter(function (r) { return !have[r.id]; }).sort(function (a, b) { return (srs[a.id] ? srs[a.id].due : 0) - (srs[b.id] ? srs[b.id].due : 0); }).slice(0, o.n - out.length));
    }
    return shuffle(out, rand).map(function (r) {
      var p = packPuzzle(r);
      if (p && back[r.id] && srs[r.id] && srs[r.id].box === 0) p.context = "You missed this one last time. " + p.context;
      return p;
    }).filter(Boolean);
  }
  /* Elo-style update of the trainer rating after one pack puzzle. */
  function rateUpdate(rating, played, puzzleRating, ok) {
    var expected = 1 / (1 + Math.pow(10, (puzzleRating - rating) / 400)), k = played < 20 ? 40 : 20;
    return Math.max(400, Math.round(rating + k * ((ok ? 1 : 0) - expected)));
  }

  /* ----------------------------------------------- drills from the player's own games */
  /* The opponent went wrong and the player's move here was fine: find the punishment again.
   * (Chances the player missed are already in the deck as their own errors.) */
  /* Made once per stored game: the page asks again after every save. */
  var PUNISH = typeof WeakMap === "function" ? new WeakMap() : null;
  function punishPuzzles(games) {
    var out = [];
    U.sortGames(games).forEach(function (g) {
      var list = PUNISH && PUNISH.get(g);
      if (!list) { list = punishFromGame(g); if (PUNISH) PUNISH.set(g, list); }
      list.forEach(function (p) { var c = {}; Object.keys(p).forEach(function (k) { c[k] = p[k]; }); out.push(c); });
    });
    return out;
  }
  function punishOf(g) { return (PUNISH && PUNISH.get(g)) || null; }
  function primePunish(g, list) { if (PUNISH && g && Array.isArray(list)) PUNISH.set(g, list); }
  function punishFromGame(g) {
    var out = [];
    {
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
        // The plain capture of a piece left hanging is the answer shown, also when the engine prefers a check first.
        var left = leftToTake(fen, accept);
        if (left && left.uci !== accept[0]) accept = [left.uci, mine.best_uci];
        var shown = left ? U.findMove(ch, left.uci) : best;
        var why = whyStrong(fen, mine.best_uci), turn = U.turnOf(fen), cost = opp.label + " cost your opponent " + Math.round(opp.win_loss) + "% of their winning chances";
        out.push({
          id: g.id + "-p" + mine.ply, kind: "move", src: "punish", verify: true, game: g.id, date: g.date, opponent: g.opponent_name, label: mine.label,
          fen: fen, placement: fen.split(" ")[0], side: turn, move_side: turn, last_move: opp.uci, last_san: opp.san, played_san: mine.san, played_uci: mine.uci,
          solutions: accept, solutions_san: accept.map(function (u) { return sanOf(fen, u); }).filter(Boolean), best_san: shown.san, line_san: [shown.san], line_uci: [accept[0]],
          theme: "punish", theme_label: "Punish it", "class": opp["class"], win_loss: opp.win_loss, legal: U.legal(ch).map(U.uciOf), follow: [],
          prompt: "Your opponent just played " + opp.label + ". That was a mistake. Find the move that punishes it.",
          context: "From your game vs " + g.opponent_name + (g.date ? " on " + g.date : "") + ".",
          explanation: left
            ? cost + ": it leaves the " + left.piece + " on " + left.square + " to be taken, by " + left.san + ". In the game you played " + mine.label + (mine.uci === left.uci ? ", so you took it." : accept.indexOf(mine.uci) >= 0 ? ", which was just as good." : ".") +
              (mine.best_uci !== left.uci ? " The engine rates " + best.san + " about the same." : "")
            : cost + ". The engine's answer is " + best.san + (why ? ": " + why : "") + ". In the game you played " + mine.label +
              (mine.uci === mine.best_uci ? ", so you found it." : accept.length > 1 ? ", which was just as good." : ".")
        });
      }
    }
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
  function isMateEval(p) { return typeof p["eval"] === "string" && p["eval"].charAt(0) === "#"; }
  function safeBase(id, fen, uci, src) {
    var ch = U.board(fen), m = ch && U.findMove(ch, uci);
    if (!m) return null;
    return { id: id, kind: "safe", src: src, fen: fen, placement: fen.split(" ")[0], side: m.color, mv: uci, mv_san: m.san, label: U.moveLabel(fen, m.san), cap: U.isCapture(m), risky: looksRisky(ch, m) };
  }
  /* "Safe or blunder?" material from the games: both players' losing moves and their sound ones.
   * Finding the moves is cheap (stored numbers only). Checking one on the board is not, so that is done
   * move by move and only for as many as a run needs: with a hundred games there are thousands of plies. */
  function safeIsBad(p) { return p["class"] === "blunder" || (p["class"] === "mistake" && p.win_loss >= 14); }
  function safeCandidates(games) {
    var bad = [], good = [];
    U.sortGames(games).forEach(function (g) {
      g.plies.forEach(function (p, i) {
        if (p.move_no < 6 || i === 0) return;
        var prev = g.plies[i - 1], before = U.turnOf(prev.fen) === "w" ? prev.win : 100 - prev.win;
        if (safeIsBad(p)) bad.push({ g: g, i: i });
        // "Sound" only means something while the game is open: in a lost position every move loses nothing more.
        else if (!p["class"] && p.win_loss <= 1.5 && before >= 25 && before <= 80 && !isMateEval(prev) && !isMateEval(p)) good.push({ g: g, i: i });
      });
    });
    return { bad: bad, good: good };
  }
  function safeCount(games) { var c = safeCandidates(games); return c.bad.length + c.good.length; }
  /* One candidate checked on the board: the drill item, or null when the board does not bear the verdict out. */
  function safeFromPly(g, i) {
    var p = g.plies[i], prev = g.plies[i - 1], nxt = g.plies[i + 1], fen0 = prev.fen, mover = U.turnOf(fen0);
    var it = safeBase("sf-" + g.id + "-" + p.ply, fen0, p.uci, "game");
    if (!it) return null;
    it.who = p.is_player ? "you" : "opp"; it.game = g.id; it.opponent = g.opponent_name; it.date = g.date;
    var reply = nxt && nxt.best_uci ? [p.uci, nxt.best_uci] : null;
    if (!safeIsBad(p)) {
      // Not a forced move, and not one the engine's reply wins material against (a sound sacrifice is no example of a safe move).
      if (legalUcis(fen0).length < 2 || (reply && U.lineMaterial(fen0, reply, mover) < 0)) return null;
      it.answer = "safe"; it.refutation = [];
      it.explanation = p.label + " was sound: it gave away no winning chances." + (p.best_uci === p.uci ? " It was the engine's first choice." : "");
      return it;
    }
    if (p.is_player) {
      var e = null;
      g.errors.forEach(function (x) { if (x.ply === p.ply) e = x; });
      if (!e || !UNSAFE[e.theme]) return null;
      it.refutation = parseLine(p.fen, e.refutation).slice(0, 5); it.explanation = e.explanation;
    } else {
      // Keep to losses the board itself shows: the engine's reply mates, or it takes something and the mover ends up material down.
      var f = reply && strongFacts(p.fen, nxt.best_uci);
      // A piece left to be taken comes before a check that takes a pawn first: the player is asked what the move loses.
      var left = reply && !(f && f.mate) ? leftToTake(p.fen, nxt.uci !== nxt.best_uci && nxt.win_loss <= 3 ? [nxt.best_uci, nxt.uci] : [nxt.best_uci]) : null;
      if (left && U.lineMaterial(fen0, [p.uci, left.uci], mover) <= -1) {
        it.refutation = [left.uci];
        it.explanation = p.label + " leaves the " + left.piece + " on " + left.square + " to be taken: " + U.moveLabel(p.fen, left.san) + ".";
      } else {
        if (!f || !(f.mate || (f.takes && U.lineMaterial(fen0, reply, mover) <= -1))) return null;
        it.refutation = [nxt.best_uci];
        it.explanation = p.label + " loses ground: the engine answers " + U.moveLabel(p.fen, nxt.best_san) + ", and it " + (f.mate ? "is checkmate" : "takes " + f.takes) + ".";
      }
    }
    if (!it.refutation.length) return null;
    it.answer = "blunder";
    return it;
  }
  /* Every item the games hold (slow with many games: the drill itself uses safeItems, which stops when it has enough). */
  function safeFromGames(games) {
    var c = safeCandidates(games);
    function all(list) { return list.map(function (x) { return safeFromPly(x.g, x.i); }).filter(Boolean); }
    return { bad: all(c.bad), good: all(c.good) };
  }
  function safeFromPack(pack) {
    return {
      bad: pack.puzzles.map(function (r) { return { rec: r, answer: "blunder", cap: !!r.lc }; })
        .concat((pack.bad || []).map(function (r) { return { rec: r, answer: "blunder", cap: true }; })),
      good: pack.safe.map(function (r) { return { rec: r, answer: "safe", cap: !!r.c }; })
    };
  }
  function hydrateSafe(x) {
    if (!x.rec) return x;
    var r = x.rec, own = r.k === "s" || r.k === "b", it = safeBase("sf-" + r.id, r.pre, own ? r.mv : r.last, "pack");
    if (!it) return null;
    it.answer = x.answer;
    // A sound move and a bad capture carry the engine's reply line; a puzzle's losing move is answered by its solution.
    it.refutation = (own ? r.re || [] : r.sol).slice(0, 6);
    it.explanation = x.answer === "blunder" ? it.label + " is a blunder. " + r.x : r.x;
    return it;
  }
  /* n items, about half sound and half losing. On each side half the moves are captures (as far as the material
   * goes), so that "a capture is safe" or "a capture is a blunder" is no shortcut: the only way to be right is
   * to look at the reply. Moves from the player's own games fill about half of each kind and the pack the rest,
   * so "this one is from the pack" says nothing either. recent: ids shown in the last days ({id: 1}); they are
   * passed over while there is anything else, or the few blunders of a handful of games would be in every round
   * and could be answered from memory. */
  function safeItems(games, pack, n, seed, recent) {
    var rand = rng(seed), own = safeCandidates(games), pk = safeFromPack(pack || { puzzles: [], safe: [], bad: [] });
    recent = recent || {};
    function ownId(c) { return "sf-" + c.g.id + "-" + c.g.plies[c.i].ply; }
    function stale(x) { return !!recent[x.id || (x.rec ? "sf-" + x.rec.id : ownId(x))]; }
    function freshFirst(list) { return list.filter(function (x) { return !stale(x); }).concat(list.filter(stale)); }
    // Not always half and half: with exactly four of each in a round of eight the last answers could be had by counting.
    var nBad = n >= 6 ? Math.floor(n / 2) - 1 + Math.floor(rand() * 3) : Math.floor(n / 2) + (rand() < 0.5 ? 0 : n % 2);
    function take(cands, theirs, k, preferRisky) {
      var kc = Math.floor(k / 2) + (k % 2 && rand() < 0.5 ? 1 : 0), want = { cap: kc, quiet: k - kc }, mine = { cap: [], quiet: [] };
      // The player's own moves, checked on the board one at a time until there are enough of each kind.
      var pool = freshFirst(shuffle(cands, rand)), tried = 0;
      for (var i = 0; i < pool.length && tried < 12 * k && (mine.cap.length < want.cap || mine.quiet.length < want.quiet * (preferRisky ? 3 : 1)); i++) {
        var it = safeFromPly(pool[i].g, pool[i].i);
        tried++;
        if (it) mine[it.cap ? "cap" : "quiet"].push(it);
      }
      // Stable: among moves that are equally fresh, the ones that look risky come first.
      if (preferRisky) mine.quiet = mine.quiet.filter(function (x) { return x.risky; }).concat(mine.quiet.filter(function (x) { return !x.risky; }));
      mine.cap = freshFirst(mine.cap); mine.quiet = freshFirst(mine.quiet);
      theirs = freshFirst(shuffle(theirs, rand));
      var their = { cap: theirs.filter(function (x) { return x.cap; }), quiet: theirs.filter(function (x) { return !x.cap; }) };
      function part(kind, m) {
        // Half from the player's games (an odd one out goes either way), none of them shown in the last days
        // while the pack has something that was not.
        var share = Math.floor(m / 2) + (m % 2 && rand() < 0.5 ? 1 : 0);
        var a = mine[kind].filter(function (x) { return !stale(x); }).slice(0, share), b = their[kind].slice(0, m - a.length), got = {};
        a.forEach(function (x) { got[x.id] = 1; });
        return a.concat(b).concat(mine[kind].filter(function (x) { return !got[x.id]; }).slice(0, Math.max(0, m - a.length - b.length)));
      }
      var caps = part("cap", want.cap), out = caps.concat(part("quiet", k - caps.length));
      if (out.length < k) { // not enough quiet moves: more captures, if there are any
        var have = {};
        out.forEach(function (x) { have[x.id || x.rec.id] = 1; });
        out = out.concat(mine.cap.concat(their.cap).filter(function (x) { return !have[x.id || x.rec.id]; }).slice(0, k - out.length));
      }
      return out;
    }
    var bad = take(own.bad, pk.bad, nBad, false).map(hydrateSafe).filter(Boolean), good = take(own.good, pk.good, n - bad.length, true).map(hydrateSafe).filter(Boolean);
    // Too few sound moves to fill the round (one game, a small pack): more blunders rather than a short round.
    if (bad.length + good.length < n) bad = take(own.bad, pk.bad, n - good.length, false).map(hydrateSafe).filter(Boolean);
    return shuffle(bad.concat(good), rand);
  }

  /* Board-vision sprints. Every answer is computed from the board, nothing is authored. */
  /* If the piece on sq is pinned to its own king: the square of the piece that pins it, else -1. */
  function pinnedBy(g, sq) {
    var p = g[sq], k = -1, i;
    for (i = 0; i < 64; i++) if (g[i] && g[i].type === "k" && g[i].color === p.color) k = i;
    if (k < 0 || k === sq) return -1;
    var kf = k % 8, kr = Math.floor(k / 8), f = sq % 8, r = Math.floor(sq / 8), df = Math.sign(f - kf), dr = Math.sign(r - kr);
    if (!(kf === f || kr === r || Math.abs(kf - f) === Math.abs(kr - r))) return -1;
    var cf = kf + df, cr = kr + dr;
    while (cf !== f || cr !== r) { if (g[cr * 8 + cf]) return -1; cf += df; cr += dr; }
    var slider = df !== 0 && dr !== 0 ? "b" : "r";
    for (cf = f + df, cr = r + dr; cf >= 0 && cf < 8 && cr >= 0 && cr < 8; cf += df, cr += dr) {
      var q = g[cr * 8 + cf];
      if (q) return q.color !== p.color && (q.type === "q" || q.type === slider) ? cr * 8 + cf : -1;
    }
    return -1;
  }
  /* Pieces of `color` (not pawns, not the king) that nothing defends. A defender pinned to its king does not
   * count, because it could not take back. null when that is unclear: the pinning piece is itself an attacker
   * of the piece, and taking with it would lift the pin. */
  function looseSquares(ch, color) {
    var g = U.grid(ch), out = [], unclear = false, enemy = color === "w" ? "b" : "w";
    for (var i = 0; i < 64; i++) {
      var p = g[i];
      if (!p || p.color !== color || p.type === "k" || p.type === "p") continue;
      var hitBy = null, real = U.attackers(g, color, i).filter(function (d) {
        var pin = g[d].type === "k" ? -1 : pinnedBy(g, d);
        if (pin < 0) return true;
        hitBy = hitBy || U.attackers(g, enemy, i);
        if (hitBy.indexOf(pin) >= 0) unclear = true;
        return false;
      });
      if (!real.length) out.push(i);
    }
    return unclear ? null : out;
  }
  /* Has the side to move a mate in one, or a mate in two in which every move is a check? */
  function quickMate(ch) {
    var moves = U.legal(ch), i, j;
    for (i = 0; i < moves.length; i++) if (moves[i].san.indexOf("#") >= 0) return true;
    for (i = 0; i < moves.length; i++) {
      if (moves[i].san.indexOf("+") < 0) continue;
      U.push(ch, moves[i]);
      var replies = U.legal(ch), forced = replies.length > 0;
      for (j = 0; j < replies.length && forced; j++) {
        U.push(ch, replies[j]);
        forced = U.legal(ch).some(function (x) { return x.san.indexOf("#") >= 0; });
        ch.undo();
      }
      ch.undo();
      if (forced) return true;
    }
    return false;
  }
  /* Pieces and pawns of `color` the other side could take and come out ahead in the exchange on that square,
   * as if it were their move. null when the position gives no clean answer: the side asked about is to move
   * and in check, an en passant capture is on, or every way of taking one of them runs into a quick mate. */
  function hangingSquares(ch, color) {
    var b = ch, wins = {}, clean = true;
    if (ch.turn() === color) { b = U.passTurn(ch); if (!b) return null; }
    U.legal(b).forEach(function (m) {
      if (!U.isCapture(m)) return;
      if (m.flags.indexOf("e") >= 0) { clean = false; return; }
      if (U.see(b, m) <= 0) return;
      U.push(b, m);
      var poisoned = quickMate(b);
      b.undo();
      var k = U.sqIdx(m.to);
      wins[k] = wins[k] || !poisoned;
    });
    var out = Object.keys(wins).map(Number).sort(function (x, y) { return x - y; });
    return clean && out.every(function (k) { return wins[k]; }) ? out : null;
  }
  /* That count looks at one square at a time, and the board can disagree with it: the piece that takes may be
   * pinned, or taking may lose something elsewhere, or a capture that only trades on its square may win
   * something on the next move. So a "what can be taken?" board is shown only after the engine has played out
   * every capture and agrees. `visionCaptures` says what to ask it: the position with the taking side to move,
   * searched once for its captures alone, one line each, and once for the best move that takes nothing.
   * `visionHolds` reads the two answers: every square of the answer needs a capture that is still ahead when the
   * engine's line goes quiet and that the engine does not rate clearly below leaving everything alone, and no
   * capture anywhere else may come out ahead, mate, or be rated clearly above the best quiet move (it wins
   * something the count cannot see). Whatever it cannot tell is a no.
   *
   * Measured on 749 boards from engine self-play against the same reading five plies deeper: unchecked, 9 in
   * 100 boards had an answer that both the material count and the score called wrong; with this check at depth
   * 10, fewer than 1 in 100, for a third of the boards dropped. */
  var VISION_ABOVE = 150, VISION_BELOW = 100;
  function visionCaptures(it) {
    var ch = U.board(it.fen);
    if (!ch || !it.answer) return null;
    if (ch.turn() === it.color) { ch = U.passTurn(ch); if (!ch) return null; }
    var legal = U.legal(ch);
    return { fen: ch.fen(), taker: ch.turn(), moves: legal.filter(U.isCapture).map(U.uciOf), quiet: legal.filter(function (m) { return !U.isCapture(m); }).map(U.uciOf) };
  }
  /* `lines`: the engine's line for each capture. `calm`: its line for the best move that is not a capture. */
  function visionHolds(it, cap, lines, calm) {
    if (!cap || !it.answer) return false;
    if (!cap.moves.length) return it.answer.length === 0;
    var ch = U.board(cap.fen), by = {}, good = {}, base = null;
    var score = function (l) { var mt = U.mateFor(l, cap.taker); return mt != null ? (mt > 0 ? 10000 : -10000) : l.cp == null ? null : U.cpFor(l, cap.taker); };
    if (cap.quiet && cap.quiet.length) {
      if (!calm || !calm.pv || cap.quiet.indexOf(calm.pv[0]) < 0) return false;
      base = score(calm);
      if (base == null) return false;
    }
    (lines || []).forEach(function (l) { if (l && l.pv && l.pv.length) by[l.pv[0]] = l; });
    for (var i = 0; i < cap.moves.length; i++) {
      var l = by[cap.moves[i]], m = U.findMove(ch, cap.moves[i]);
      if (!l || !m) return false;
      var mate = U.mateFor(l, cap.taker), k = U.sqIdx(m.to), listed = it.answer.indexOf(k) >= 0, sc = score(l);
      if (sc == null) return false;
      var gain = mate != null ? (mate > 0 ? 99 : -99) : U.settle(cap.fen, l.pv, cap.taker, 12).mat, over = base == null ? 0 : sc - base;
      if (!listed && (gain >= 1 || over >= VISION_ABOVE)) return false;
      if (listed && gain >= 1 && over > -VISION_BELOW && U.see(ch, m) > 0) good[k] = true;
    }
    return it.answer.every(function (k) { return good[k]; });
  }
  /* A check is counted once per move of a piece to a square: a pawn that promotes with check is one way to give
   * check, whichever piece it becomes. */
  function checkMoves(ch) {
    var seen = {};
    return U.legal(ch).filter(function (m) {
      if (!/[+#]/.test(m.san) || seen[m.from + m.to]) return false;
      return (seen[m.from + m.to] = true);
    });
  }
  function checkCount(ch) { return checkMoves(ch).length; }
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
    var them = colorName(color === "w" ? "b" : "w");
    if (task === "loose") {
      it.answer = looseSquares(ch, color);
      it.prompt = "Tap every " + colorName(color) + " piece (not pawns, not the king) that nothing defends. A defender that is pinned to its king does not count.";
    } else if (task === "hanging") {
      it.answer = hangingSquares(ch, color);
      it.prompt = it.side === color ? "Tap every " + colorName(color) + " piece or pawn that " + them + " could take and come out ahead on that square, if it were " + them + "'s move."
        : them + " to move. Tap every " + colorName(color) + " piece or pawn that " + them + " can take and come out ahead on that square.";
    } else {
      if (ch.in_check()) return null;
      it.color = it.side; it.count = checkCount(ch); it.answer = [];
      it.prompt = colorName(it.side) + " to move. How many different checks are there?" + (U.legal(ch).some(function (m) { return m.promotion && /[+#]/.test(m.san); }) ? " A pawn that promotes with check counts once." : "");
    }
    if (!it.answer) return null;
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

  /* Boards held back for a run of board vision: "what can be taken?" boards to put in the place of one the
   * engine turns down, and "nothing defends it" boards (they need no engine) for when it cannot be asked. The
   * engine turns down boards with something to take far more often than empty ones (about six in ten against one
   * in ten), so the spares are all boards with something to take, and there are six of them. */
  function visionSpares(positions, items, seed) {
    var used = {};
    (items || []).forEach(function (it) { used[it.fen] = true; });
    function some(task, n, full) {
      var list = visionItems(positions.filter(function (f) { return !used[f]; }), full ? n * 3 : n, seed + ":spare:" + task, [task]);
      if (full) list = list.filter(function (it) { return it.answer.length > 0; }).slice(0, n);
      list.forEach(function (it) { it.id = "s" + it.id; used[it.fen] = true; });
      return list;
    }
    return { hanging: some("hanging", 6, true), loose: some("loose", 2) };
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
      // A repeated move counts as a leak from 6 points a time: below that the difference to the engine's move
      // is within what a deeper search may take back, and the drill would refuse a move that is just as good.
      return r.best_uci && r.best_uci !== r.played_uci && ((r.played_n >= 2 && r.avg_loss >= 6) || r.avg_loss >= 9);
    }).sort(function (a, b) { return b.cost - a.cost; });
  }
  /* deck: the drills made from the player's errors (Core.buildView). A slip made once that is already in there with
   * the same answer is left out here: it would be the same position reviewed twice on two schedules. A slip made
   * twice or more is what this drill is for and stays. */
  function leakPuzzles(games, deck) {
    var inDeck = {};
    (deck || []).forEach(function (p) { if (p && p.fen && p.solutions) inDeck[p.fen.split(" ").slice(0, 4).join(" ")] = p.solutions; });
    return leaks(games).filter(function (r) {
      return r.played_n >= 2 || !(inDeck[r.key] && inDeck[r.key].indexOf(r.best_uci) >= 0);
    }).slice(0, 30).map(function (r) {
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
  /* shown: when a "safe or blunder?" item was last put in front of the player ({id: day number}), so a round does
   * not serve the same few moves from their games day after day. */
  function newState() { return { v: 1, xp: 0, days: {}, rating: START_RATING, rated: 0, skills: {}, endgames: {}, spar: [], convert: {}, shown: {}, runs: 0, updated: 0 }; }
  function plainObj(x) { return !!x && typeof x === "object" && !Array.isArray(x); }
  /* The training state in the shape the app works with, whatever was stored: a copy written by an older version or
   * damaged in storage keeps what is readable and loses only the rest. */
  function normalise(G) {
    var d = newState();
    G = plainObj(G) ? G : {};
    Object.keys(d).forEach(function (k) { if (G[k] == null || typeof G[k] !== typeof d[k] || Array.isArray(G[k]) !== Array.isArray(d[k])) G[k] = d[k]; });
    Object.keys(G.days).forEach(function (k) {
      var x = G.days[k];
      if (!plainObj(x)) { delete G.days[k]; return; }
      ["xp", "n", "ok", "sec"].forEach(function (f) { x[f] = +x[f] || 0; });
      if (!plainObj(x.blocks)) x.blocks = {};
      if (x.by != null) {
        if (!plainObj(x.by)) delete x.by;
        else Object.keys(x.by).forEach(function (src) { var v = x.by[src]; x.by[src] = Array.isArray(v) ? [+v[0] || 0, +v[1] || 0, +v[2] || 0] : [0, 0, 0]; });
      }
    });
    Object.keys(G.shown).forEach(function (id) { if (!(+G.shown[id] > 0)) delete G.shown[id]; else G.shown[id] = +G.shown[id]; });
    ["skills", "endgames", "convert"].forEach(function (key) { Object.keys(G[key]).forEach(function (id) { if (!plainObj(G[key][id])) delete G[key][id]; }); });
    Object.keys(G.skills).forEach(function (id) { var sk = G.skills[id]; sk.n = +sk.n || 0; sk.ok = +sk.ok || 0; if (typeof sk.recent !== "string") sk.recent = ""; });
    G.spar = G.spar.filter(plainObj);
    return G;
  }
  /* Settings in the shape the app works with: a field that is missing, of an older shape or damaged falls back to
   * its default instead of breaking the page. */
  function cleanSettings(c, defaults) {
    var out = {}, d = defaults || {};
    Object.keys(d).forEach(function (k) { out[k] = d[k]; });
    if (plainObj(c)) Object.keys(c).forEach(function (k) { if (c[k] != null) out[k] = c[k]; });
    out.usernames = typeof out.usernames === "string" ? [out.usernames] : Array.isArray(out.usernames) ? out.usernames : [];
    out.usernames = out.usernames.filter(function (u) { return typeof u === "string" && u.trim(); });
    out.ratings = (Array.isArray(out.ratings) ? out.ratings : []).filter(function (r) { return plainObj(r) && +r.rating > 0 && typeof r.category === "string"; });
    ["start_date", "target_date"].forEach(function (k) { if (!/^\d{4}-\d{2}-\d{2}$/.test(out[k] || "")) out[k] = d[k]; });
    ["start_rating", "target_rating"].forEach(function (k) { out[k] = +out[k] > 0 ? +out[k] : d[k]; });
    if (typeof out.goal_category !== "string" || !out.goal_category) out.goal_category = typeof d.goal_category === "string" ? d.goal_category : "rapid";
    if (out["import"] != null && !plainObj(out["import"])) delete out["import"];
    return out;
  }
  /* Settings changed in two places (another device, another tab): `base` is what this copy started from, `mine`
   * what it holds now, `theirs` what is stored. A field changed here wins; every other field follows the stored
   * copy. Usernames and typed-in ratings are lists: an entry added on either side stays, one removed on either
   * side goes. */
  function mergeSettings(base, mine, theirs) {
    function same(x, y) { return JSON.stringify(x) === JSON.stringify(y); }
    function copy(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
    mine = plainObj(mine) ? mine : {};
    if (!plainObj(theirs)) return copy(mine);
    base = plainObj(base) ? base : {};
    var out = copy(theirs);
    Object.keys(mine).forEach(function (k) { if (k !== "usernames" && k !== "ratings" && !same(mine[k], base[k])) out[k] = copy(mine[k]); });
    function list(key, idOf) {
      var b = {}, m = {}, res = [], have = {};
      function arr(x) { return Array.isArray(x[key]) ? x[key] : []; }
      // No list on this side is no opinion about it, not "everything removed".
      if (!Array.isArray(mine[key])) return copy(arr(theirs));
      arr(base).forEach(function (x) { b[idOf(x)] = x; });
      arr(mine).forEach(function (x) { m[idOf(x)] = x; });
      arr(theirs).forEach(function (x) {
        var id = idOf(x);
        if (have[id] || (b[id] !== undefined && m[id] === undefined)) return;                 // removed here
        res.push(copy(m[id] !== undefined && !same(m[id], b[id]) ? m[id] : x)); have[id] = 1;   // changed here, else as stored
      });
      arr(mine).forEach(function (x) { var id = idOf(x); if (!have[id] && b[id] === undefined) { res.push(copy(x)); have[id] = 1; } });   // added here
      return res;
    }
    out.usernames = list("usernames", function (u) { return String(u).toLowerCase(); });
    out.ratings = list("ratings", function (r) { return (r && r.date) + "|" + (r && r.category); });
    return out;
  }
  function dayOf(G, key) { return G.days[key] || (G.days[key] = { xp: 0, n: 0, ok: 0, sec: 0, blocks: {}, by: {} }); }
  /* The day's counters are also kept by where they came from (by: {source: [xp, answers, right]}), so two devices
   * that each did a different block on the same day add up when their copies meet (see merge). */
  function addXp(G, key, xp, src, n, ok) {
    var d = dayOf(G, key);
    d.xp += xp; G.xp += xp;
    if (src) {
      var part = (d.by || (d.by = {}))[src] || (d.by[src] = [0, 0, 0]);
      part[0] += xp; part[1] += n || 0; part[2] += ok || 0;
    }
    return xp;
  }
  /* One drill answer: counts towards the day, the skill's accuracy and the xp total. */
  function logAttempt(G, key, skill, ok, xp, practice) {
    var d = dayOf(G, key), s = G.skills[skill] || (G.skills[skill] = { n: 0, ok: 0, recent: "" });
    d.n++;
    if (ok) d.ok++;
    // A position repeated before it was due says nothing new about the skill.
    if (!practice) { s.n++; if (ok) s.ok++; s.recent = (s.recent + (ok ? "1" : "0")).slice(-30); }
    return addXp(G, key, xp == null ? (ok ? 10 : 3) : xp, "a:" + skill, 1, ok ? 1 : 0);
  }
  /* `note`: what the block was on (the tactics theme), so that the ticked line still says what was done after the
   * day's choice has moved on. Otherwise the tick is 1. */
  function completeBlock(G, key, block, xp, note) {
    var d = dayOf(G, key);
    if (d.blocks[block]) return 0;
    d.blocks[block] = typeof note === "string" && note ? note : 1;
    return addXp(G, key, xp, "b:" + block);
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
    Object.keys(G.shown || {}).forEach(function (id) { if (G.shown[id] < dayNum(today) - 30) delete G.shown[id]; });
    return G;
  }
  /* "Safe or blunder?" items the player has just seen. */
  function noteShown(G, today, id) { if (id) (G.shown || (G.shown = {}))[id] = dayNum(today); }
  function recentShown(G, today, days) {
    var out = {}, now = dayNum(today);
    Object.keys(G.shown || {}).forEach(function (id) { if (now - G.shown[id] < (days || 7)) out[id] = 1; });
    return out;
  }
  /* On how many earlier days was this workout block finished? Rotations step on this, so they move on only when used. */
  function blockDays(G, block, today) {
    return Object.keys(G.days).filter(function (k) { return k < today && (G.days[k].blocks || {})[block]; }).length;
  }
  /* Two copies of the training state (two devices, or two tabs) made into one that keeps what either recorded:
   * every finished block, each day's counters, and for each skill and the rating the copy that has seen more.
   * A win is never taken back: a won position stays won and a learned ending stays learned, whichever copy
   * holds it. A copy merged with an older copy of itself comes out unchanged.
   * A day's counters: each copy keeps them by where they came from, and the merged day takes the larger of each
   * part and adds the parts up (the phone did one block and the laptop another: both count). Points that are
   * in no part (a day written before the parts were kept) could be the same points in both copies, so there
   * the larger total stands: nothing is ever counted twice. */
  function merge(a, b, today) {
    a = normalise(a ? JSON.parse(JSON.stringify(a)) : null); b = normalise(b ? JSON.parse(JSON.stringify(b)) : null);
    if (today) { prune(a, today); prune(b, today); }
    var out = newState(), sumA = 0, sumB = 0, sumOut = 0;
    function dayXp(G, k) { return (G.days[k] && G.days[k].xp) || 0; }
    Object.keys(a.days).concat(Object.keys(b.days)).forEach(function (k) {
      if (out.days[k]) return;
      var d = out.days[k] = { xp: 0, n: 0, ok: 0, sec: 0, blocks: {} }, both = [a.days[k], b.days[k]];
      both.forEach(function (x) {
        if (!x) return;
        ["xp", "n", "ok", "sec"].forEach(function (f) { d[f] = Math.max(d[f], +x[f] || 0); });
        // A tick that says what the block was on is kept as it is.
        Object.keys(x.blocks || {}).forEach(function (bk) { if (x.blocks[bk]) d.blocks[bk] = typeof x.blocks[bk] === "string" ? x.blocks[bk] : d.blocks[bk] || 1; });
      });
      // The parts: the larger of each. Added up they can only be points that were really earned, so the day's
      // total is at least that; and at least what either copy had, parts or not.
      both.forEach(function (x) {
        if (!x || !x.by) return;
        d.by = d.by || {};
        Object.keys(x.by).forEach(function (src) {
          var have = d.by[src] || (d.by[src] = [0, 0, 0]);
          for (var i = 0; i < 3; i++) have[i] = Math.max(have[i], x.by[src][i]);
        });
      });
      if (d.by) ["xp", "n", "ok"].forEach(function (f, i) { d[f] = Math.max(d[f], Object.keys(d.by).reduce(function (t, src) { return t + d.by[src][i]; }, 0)); });
      sumA += dayXp(a, k); sumB += dayXp(b, k); sumOut += d.xp;
    });
    // The total also holds days that have been pruned, so it is carried over, plus what the other copy adds.
    out.xp = Math.max(a.xp, b.xp) + sumOut - Math.max(sumA, sumB);
    var newer = (b.updated || 0) > (a.updated || 0) ? b : a, rated = b.rated > a.rated || (b.rated === a.rated && newer === b) ? b : a;
    out.rating = rated.rating; out.rated = rated.rated;
    function byCount(key, count) {
      Object.keys(a[key]).concat(Object.keys(b[key])).forEach(function (id) {
        if (out[key][id]) return;
        var x = a[key][id], y = b[key][id];
        out[key][id] = !y ? x : !x ? y : count(y) > count(x) || (count(y) === count(x) && newer === b) ? y : x;
      });
    }
    byCount("skills", function (x) { return x.n || 0; });
    byCount("endgames", function (x) { return x.tries || 0; });
    byCount("convert", function (x) { return x.tries || 0; });
    // The copy with more tries gives the running figures; what was achieved on either side is kept.
    function num(x, f) { return (x && +x[f]) || 0; }
    Object.keys(out.convert).forEach(function (id) {
      var x = a.convert[id], y = b.convert[id];
      out.convert[id].tries = Math.max(num(x, "tries"), num(y, "tries")); out.convert[id].won = Math.max(num(x, "won"), num(y, "won"));
    });
    Object.keys(out.endgames).forEach(function (id) {
      var x = a.endgames[id], y = b.endgames[id], e = out.endgames[id], bests = [x, y].map(function (r) { return r && r.best; }).filter(function (v) { return v != null; });
      e.wins = Math.max(num(x, "wins"), num(y, "wins"));
      e.best = bests.length ? Math.min.apply(null, bests) : null;
      if ([x, y].some(function (r) { return r && (r.learned || r.streak >= 3); })) e.learned = true;
    });
    Object.keys(a.shown).concat(Object.keys(b.shown)).forEach(function (id) { out.shown[id] = Math.max(a.shown[id] || 0, b.shown[id] || 0); });
    var seen = {};
    out.spar = a.spar.concat(b.spar).filter(function (g) { var k = JSON.stringify(g); if (seen[k]) return false; seen[k] = 1; return true; })
      .sort(function (x, y) { return x.d < y.d ? -1 : x.d > y.d ? 1 : (x.t || 0) - (y.t || 0); });
    out.runs = Math.max(a.runs, b.runs); out.updated = Math.max(a.updated || 0, b.updated || 0);
    return today ? prune(out, today) : out;
  }

  /* --------------------------------------------------------- the daily workout */
  var MIN_THEME = 20;
  var PACK_ROTATION = ["hanging", "mate1", "fork", "pin", "mate2", "discovered", "combo"];
  /* The block that changes with the weekday. Only one of these is on the list on any day. */
  var EXTRA = ["endgame", "punish", "convert", "leaks", "spar"];
  function extraBlock(key, ctx) {
    var counts = ctx.counts || {};
    if (key === "endgame" && ctx.endgame) return { key: "endgame", id: ctx.endgame.id, title: "Endgame: " + ctx.endgame.name.toLowerCase(), detail: "Play it out against the engine. Three clean wins in a row and it counts as learned.", minutes: 4, xp: 40 };
    var nPunish = Math.min(6, counts.punish || 6);
    if (key === "punish") return { key: "punish", title: "Punish it", detail: "Your opponents' mistakes from your own games. " + ["", "One", "Two", "Three", "Four", "Five", "Six"][nPunish] + " of them.", count: nPunish, minutes: 3, xp: 30 };
    if (key === "convert") return { key: "convert", title: "Convert a won game", detail: "A position you were winning and did not win. Play it out against the engine.", minutes: 6, xp: 40 };
    if (key === "leaks") return { key: "leaks", title: "Opening leaks", detail: "Positions from your openings where the move you played lost ground.", count: Math.min(6, counts.leaks || 6), minutes: 3, xp: 30 };
    return { key: "spar", title: "Sparring with the safety net", detail: "One game against the engine. If you blunder, the game stops and you find out why before you take it back.", minutes: 10, xp: 50 };
  }
  /* ctx: { day, hasGames, due, counts: {punish, leaks, convert, vision, safe}, focus: [error theme keys], packThemes: {theme: n}, G, endgame: {id, name} | null }
   * counts.vision and counts.safe say how much material those drills have; left out, they are taken to have some. */
  function dailyPlan(ctx) {
    var G = ctx.G, done = (G.days[ctx.day] || {}).blocks || {}, wd = weekday(ctx.day), blocks = [], counts = ctx.counts || {};
    var have = ctx.packThemes || {}, want = [];
    // A theme needs enough puzzles to fill a run of its own; the rest only appear in mixed runs.
    // And it needs something left to ask today: puzzles not met yet, or ones that are due again.
    // A theme is chosen for the puzzles in it that the player has not met: first among the themes their errors
    // point to, then among the rest, then a mixed set of what is new. Reviews that are due ride along in any run
    // (pickPack), so they must not decide the theme: a theme with a few reviews due every day would be the
    // day's theme for ever and the rest of the pack would never be shown.
    var left = ctx.packLeft || null, fresh = ctx.packFresh || left;
    function sum(n) { return n ? Object.keys(n).reduce(function (a, t) { return a + n[t]; }, 0) : 0; }
    function themesWith(n) {
      function enough(t) { return have[t] >= MIN_THEME && (!n || (n[t] || 0) >= 4); }
      var list = [];
      (ctx.focus || []).forEach(function (f) { (FOCUS_PACK[f] || []).forEach(function (t) { if (enough(t) && list.indexOf(t) < 0) list.push(t); }); });
      if (list.length) return { list: list, focus: true };
      list = PACK_ROTATION.filter(enough);
      return list.length ? { list: list, focus: false } : null;
    }
    var choice = themesWith(fresh), mixed = !choice && fresh !== left && sum(fresh) >= 4;
    // Nothing new is left: the themes with reviews due, then whatever is due as a mixed set.
    if (!choice && !mixed) { choice = themesWith(left); mixed = !choice && !!left && sum(left) >= 4; }
    want = choice ? choice.list : [];
    var fromFocus = !!choice && choice.focus;
    // The theme moves on each day the tactics block is finished, so it never locks onto a weekday.
    var theme = want.length ? want[blockDays(G, "pack", ctx.day) % want.length] : null;
    // Done today: the line says what was done, even where finishing it used up the theme and today's choice moved on.
    if (done.pack === "mixed") theme = null;
    else if (typeof done.pack === "string" && PACK_THEMES[done.pack]) {
      theme = done.pack;
      fromFocus = (ctx.focus || []).some(function (f) { return (FOCUS_PACK[f] || []).indexOf(theme) >= 0; });
    }

    // A block that was finished today stays on the list, ticked, whatever has changed since: nothing left
    // to review, games added, the last won position won. A block with nothing to run is left out.
    if (counts.vision !== 0 || done.vision) blocks.push({ key: "vision", title: "Warm-up: board vision", detail: "One minute. Tap the pieces nothing defends, count the checks. This is the scan a blunder check runs on.", minutes: 1, xp: 20 });
    if (ctx.due > 0 || done.deck) blocks.push({ key: "deck", title: "Your own mistakes", detail: ctx.due > 0 ? ctx.due + (ctx.due === 1 ? " position" : " positions") + " from your games " + (ctx.due === 1 ? "is" : "are") + " due for review." : "Nothing else from your games is due today.", count: Math.min(ctx.due || 8, 8), minutes: 4, xp: 30 });
    if (counts.safe !== 0 || done.safe) blocks.push({ key: "safe", title: "Safe or blunder?", detail: "Eight moves" + (ctx.hasGames ? ", yours and your opponents'" : "") + ". Decide whether each one drops something before you see the answer.", count: 8, minutes: 3, xp: 30 });
    if (theme) blocks.push({ key: "pack", theme: theme, title: "Tactics: " + PACK_THEMES[theme].label.toLowerCase(), detail: fromFocus ? "Chosen because of the errors that cost you most in your games." : "Eight puzzles at your level.", count: 8, minutes: 5, xp: 40 });
    else if (done.pack || mixed) blocks.push({ key: "pack", title: "Tactics: mixed", detail: "Eight puzzles at your level, without knowing the theme.", count: 8, minutes: 5, xp: 40 });

    var sched = wd === 1 || wd === 4 ? (ctx.endgame ? "endgame" : null) : wd === 2 || wd === 5 ? (counts.punish >= 4 ? "punish" : null)
      : wd === 0 ? (counts.convert ? "convert" : counts.leaks >= 3 ? "leaks" : null) : null;
    var finished = EXTRA.filter(function (k) { return done[k]; })[0];
    blocks.push(extraBlock(finished || sched || "spar", ctx));
    blocks.push({ key: "play", title: "Play, then add the games", detail: "Two rapid games (15|10). Stop for the day after two losses in a row. Import them afterwards so tomorrow's workout uses them.", manual: true, minutes: 0, xp: 20 });

    blocks.forEach(function (b) { b.done = !!done[b.key]; });
    var core = blocks.filter(function (b) { return !b.manual; });
    return { day: ctx.day, blocks: blocks, minutes: core.reduce(function (a, b) { return a + b.minutes; }, 0), done: core.filter(function (b) { return b.done; }).length, total: core.length, complete: core.every(function (b) { return b.done; }) };
  }

  /* ------------------------------------------------------------ importing games */
  function chesscomArchivesUrl(user) { return "https://api.chess.com/pub/player/" + encodeURIComponent(String(user).trim().toLowerCase()) + "/games/archives"; }
  /* months: parsed monthly archives, any order. Looks at the newest `limit` standard games and returns the ones
   * not in `known`. It never reaches further back to make up the number: "the latest 10" with nothing new is
   * nothing, not the ten games before. `full` says the archives given held at least `limit` games. */
  function chesscomPick(months, limit, known) {
    var games = [], skipped = 0, out = [];
    (months || []).forEach(function (m) { ((m && m.games) || []).forEach(function (g) { if (g && g.pgn && (!g.rules || g.rules === "chess")) games.push(g); }); });
    games.sort(function (a, b) { return (b.end_time || 0) - (a.end_time || 0); });
    games.slice(0, limit).forEach(function (g) {
      var m = /chess\.com\/game\/(?:live|daily)\/(\d+)/.exec(g.url || "");
      if (m && known && known["cc-" + m[1]]) skipped++;
      else out.push(g.pgn);
    });
    return { pgn: out.join("\n\n"), count: out.length, skipped: skipped, total: games.length, full: games.length >= limit };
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
  /* The engine's move when the player's job is to hold a draw. In a drawn endgame every move scores the same to
   * the engine, so left alone it shuffles, or even gives its pawn away, and the player "holds" without ever
   * meeting the idea the drill is about. So it plays like a person trying to win: of the moves that leave nothing
   * to be taken it looks at the ones that push the pawn while the king is beside it, or else bring the king up
   * towards the square in front of the pawn (pressTries), and plays the best of those that the engine scores as
   * well as its own first choice (pressMove). When it sees a real advantage (the player slipped) it plays its
   * best move. */
  var PRESS_EDGE = 150, PRESS_SAME = 20;
  function pressScore(ch, color) {
    var g = U.grid(ch), up = function (i) { var r = Math.floor(i / 8); return color === "w" ? 7 - r : r; };
    var far = function (a, b) { return Math.max(Math.abs(a % 8 - b % 8), Math.abs(Math.floor(a / 8) - Math.floor(b / 8))); };
    var king = -1, pawns = [], lead = -1, s = 0, i;
    for (i = 0; i < 64; i++) if (g[i] && g[i].color === color) { if (g[i].type === "k") king = i; else if (g[i].type === "p") pawns.push(i); }
    if (king < 0) return 0;
    pawns.forEach(function (sq) { s += 10 * up(sq) - (far(king, sq) <= 1 ? 0 : 15); if (lead < 0 || up(sq) > up(lead)) lead = sq; });
    s += 2 * up(king);
    var front = lead < 0 ? -1 : lead + (color === "w" ? -8 : 8);
    if (front >= 0 && front < 64) s -= 3 * far(king, front);
    return s;
  }
  /* What the move leads to for the side that made it: null when it ends the game or leaves something to be taken. */
  function pressValue(fen, uci, color) {
    var ch = U.board(fen), m = ch && U.findMove(ch, uci);
    if (!m) return null;
    U.push(ch, m);
    if (ch.game_over()) return null;
    var hang = hangingSquares(ch, color);
    return !hang || hang.length ? null : pressScore(ch, color);
  }
  /* The n moves of the side to move that try hardest, best first (UCI). */
  function pressTries(fen, n) {
    var ch = U.board(fen), color = ch && ch.turn(), out = [];
    if (!ch) return out;
    U.legal(ch).map(U.uciOf).forEach(function (uci) { var v = pressValue(fen, uci, color); if (v != null) out.push({ uci: uci, v: v }); });
    return out.sort(function (a, b) { return b.v - a.v; }).slice(0, n || 3).map(function (x) { return x.uci; });
  }
  /* lines: the engine's own best line first, then its lines for the tries. Returns a UCI move. */
  function pressMove(fen, lines, color) {
    lines = (lines || []).filter(function (l) { return l.pv && l.pv.length; });
    if (!lines.length) return null;
    var best = U.cpFor(lines[0], color), pick = null, top = -Infinity;
    if (U.mateFor(lines[0], color) != null || best >= PRESS_EDGE) return lines[0].pv[0];
    lines.forEach(function (l) {
      if (U.mateFor(l, color) != null || best - U.cpFor(l, color) > PRESS_SAME) return;
      var v = pressValue(fen, l.pv[0], color);
      if (v != null && v > top) { top = v; pick = l.pv[0]; }
    });
    return pick || lines[0].pv[0];
  }
  /* Grade the player's move from the engine's view before and after it. */
  function judge(before, after, uci, color, fen) {
    var wb = U.winFor(before, color), wa = U.winFor(after, color), same = before.pv[0] === uci, loss = same ? 0 : Math.max(0, wb - wa);
    var verdict = loss >= 20 ? "blunder" : loss >= 10 ? "mistake" : loss >= 5 ? "inaccuracy" : "ok";
    /* Winning chances say little once a game is lopsided: a rook hung a queen up costs seven points of them, a
     * knight given away two pawns down costs fewer than that. So a move also counts when it plainly gives material
     * away: the engine's reply line wins a piece or more that the best move would have kept, and the evaluation
     * drops with it (a sacrifice that works does neither). `fen` is the position before the move; without it only
     * the winning chances are looked at.
     * How far the evaluation has to drop depends on where it stood. Near level a piece is worth three pawns of
     * score and a pawn and a half is asked for. Four and a half pawns from level the browser's engine prices the
     * same bishop at 85 to 120 points (measured: its scores flatten in decided positions), so 60 is asked there,
     * sliding between the two from three pawns out. */
    var gave = 0, mated = 0, look = false;
    if (fen && !same && wb > 8) {
      var ch = U.board(fen), m = ch && U.findMove(ch, uci), hang = [];
      if (m) { U.push(ch, m); hang = U.hangingPieces(ch, color); }
      var stood = Math.abs(U.cpFor(before, color)), need = stood <= 300 ? 150 : stood >= 450 ? 60 : 150 - (stood - 300) * 0.6;
      if (U.cpFor(before, color) - U.cpFor(after, color) >= need) {
        // The count on the line played. Where the line got to a quiet position it is the count there. A line cut off
        // by its length is still moving at its end, where the shallow search looked least (a bishop that sits on b1
        // for eight moves and is "taken" on the last one): there the count is taken at the last point where it can
        // stop (closedCounts) at least two moves before the end. A short line that ends before it is quiet keeps the
        // count with the capture still due settled on the board (settle), as before.
        var line = [uci].concat(after.pv || []), sp = U.settle(fen, line, color), played = sp.mat, best = U.lineMaterial(fen, before.pv || [], color);
        if (!sp.quiet && line.length > 10) {
          var held = U.closedCounts(fen, line, color, 10).filter(function (c) { return c[0] <= 8; });
          played = held.length ? held[held.length - 1][1] : 0;
        }
        if (played <= -3 && played <= best - 3) gave = -played;
        // In a position that is losing anyway the best line sheds material too, and its count says little. A piece
        // moved to a square where it is simply taken needs no second line to be compared with.
        else if (played <= -3) hang.forEach(function (h) { if (h.square === m.to && h.wins >= 3) gave = h.wins; });
        // The engine's reply itself takes a piece that stood to be won, a piece or more net of what the move took, and
        // the line does not win it back: the board says what was given, even where the line picks up a pawn later
        // that the best line picks up too.
        var reply = after.pv && after.pv[0], took = m && m.captured ? U.VAL[m.captured] : 0;
        if (!gave && reply && played <= -2) hang.forEach(function (h) { if (h.square === reply.slice(2, 4) && h.wins - took >= 3) gave = Math.max(gave, h.wins - took); });
      }
      // Walking into a short forced mate ends the game, however few winning chances there were left to lose.
      var ma = U.mateFor(after, color), mb = U.mateFor(before, color);
      if (ma != null && ma < 0 && ma >= -3 && !(mb != null && mb < 0)) { mated = -ma; verdict = "blunder"; }
      /* A level's own search can be too shallow to price a capture. The board is not: when the move leaves a
       * piece where it can be taken a piece or more ahead on that square, it is worth the second, deeper look
       * even though nothing above asked for it. `look` only asks; the deeper reading decides. */
      look = !gave && !mated && hang.some(function (h) { return h.wins >= 3; });
    }
    // The safety net stops the game for a real blunder, unless the game is decided either way.
    var stop = (loss >= 18 || gave > 0 || mated > 0) && !(wb >= 97 && wa >= 88);
    return { loss: round1(loss), win_before: round1(wb), win_after: round1(wa), verdict: verdict, gave: gave, mated: mated, look: look && !stop, stop: stop };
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
  /* Learned is three clean wins in a row, once. Practising the ending again later, with a hint or a slip, does not
   * take that away: the streak is only the running count. */
  function endgameMastered(G, id) { var e = G.endgames[id]; return !!e && (!!e.learned || e.streak >= 3); }
  /* The first ending not yet learned; once all are, they come round in turn, one step per finished endgame block. */
  function nextEndgame(G, today) {
    for (var i = 0; i < ENDGAMES.length; i++) if (!endgameMastered(G, ENDGAMES[i].id)) return ENDGAMES[i];
    return ENDGAMES[blockDays(G, "endgame", today || dayKey()) % ENDGAMES.length];
  }
  function recordEndgame(G, id, won, clean, moves) {
    var e = G.endgames[id] || (G.endgames[id] = { tries: 0, wins: 0, streak: 0, best: null });
    e.tries++;
    if (e.streak >= 3) e.learned = true;   // a record from before the mark was kept
    if (won) { e.wins++; e.streak = clean ? e.streak + 1 : 0; if (e.best == null || moves < e.best) e.best = moves; }
    else e.streak = 0;
    if (e.streak >= 3) e.learned = true;
    return e;
  }

  return {
    init: init, rng: rng, shuffle: shuffle, dayKey: dayKey, dayNum: dayNum, addDays: addDays, weekday: weekday, hash32: hash32,
    PACK_THEMES: PACK_THEMES, FOCUS_PACK: FOCUS_PACK, LEVEL_RATING: LEVEL_RATING, START_RATING: START_RATING, splitPack: splitPack, packPuzzle: packPuzzle, packRating: packRating, pickPack: pickPack, rateUpdate: rateUpdate,
    punishPuzzles: punishPuzzles, punishOf: punishOf, primePunish: primePunish, safeItems: safeItems, safeFromGames: safeFromGames, safeCount: safeCount, packLeft: packLeft, packFresh: packFresh, hydrateSafe: hydrateSafe, visionPositions: visionPositions, visionItems: visionItems, visionItem: visionItem, visionSpares: visionSpares, visionCaptures: visionCaptures, visionHolds: visionHolds, checkMoves: checkMoves, VISION_TASKS: VISION_TASKS,
    leaks: leaks, leakPuzzles: leakPuzzles, convertSpots: convertSpots,
    decisive: decisive, punishRate: punishRate, threatStats: threatStats, sessions: sessions, gameStart: gameStart,
    newState: newState, normalise: normalise, addXp: addXp, logAttempt: logAttempt, completeBlock: completeBlock, skillAcc: skillAcc, streak: streak, lastDays: lastDays, level: level, prune: prune, noteShown: noteShown, recentShown: recentShown,
    merge: merge, blockDays: blockDays, dailyPlan: dailyPlan, chesscomArchivesUrl: chesscomArchivesUrl, chesscomPick: chesscomPick, lichessUrl: lichessUrl,
    cleanSettings: cleanSettings, mergeSettings: mergeSettings,
    MIN_THEME: MIN_THEME, PACK_ROTATION: PACK_ROTATION, LEVELS: LEVELS, botMove: botMove, pressMove: pressMove, pressTries: pressTries, judge: judge, explain: explain, gameEnd: gameEnd,
    ENDGAMES: ENDGAMES, randomEndgame: randomEndgame, endgameStart: endgameStart, endgameMastered: endgameMastered, nextEndgame: nextEndgame, recordEndgame: recordEndgame,
    _: { parseLine: parseLine, whyStrong: whyStrong, strongFacts: strongFacts, leftToTake: leftToTake, pinnedBy: pinnedBy, quickMate: quickMate, looksRisky: looksRisky, looseSquares: looseSquares, hangingSquares: hangingSquares, checkCount: checkCount, legalUcis: legalUcis }
  };
});
