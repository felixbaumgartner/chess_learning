/* Chess Coach core: PGN reading, error classification, profile and puzzle building.
 *
 * This is the browser twin of the Python package in ../../chesscoach (same rules, same
 * output shape). It is pure logic: it needs a chess.js `Chess` constructor and an
 * engine object with `analyse(fen, depth, multipv) -> Promise<[{cp, mate, pv}]>`
 * (scores from White's point of view, pv as UCI strings).
 * Runs in the browser (window.CoachCore) and under Node (module.exports) for tests.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CoachCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var Chess = null;
  function init(ChessCtor) { Chess = ChessCtor; }

  var VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  var NAME = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
  var START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  var BLUNDER = 20, MISTAKE = 10, INACCURACY = 5, CP_CAP = 1000, MATE_CP = 10000;
  var PHASES = ["opening", "middlegame", "endgame"];
  var OPENING_TOLERANCE_MOVES = 8;
  var MAJOR = { blunder: 1, mistake: 1 };
  var ANALYSIS_VERSION = 4; // bump when stored games should be re-analysed (new fields, better rules)
  var GENERIC_NAMES = { "": 1, "?": 1, anonymous: 1, anon: 1, white: 1, black: 1, player: 1 };

  /* ------------------------------------------------------------ evaluation maths */
  function winPct(cp, mate) {
    if (mate != null) return mate > 0 ? 100 : 0;
    cp = Math.max(-2 * CP_CAP, Math.min(2 * CP_CAP, cp || 0));
    return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  }
  function moveAccuracy(loss) {
    return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * Math.max(0, loss)) - 3.1669));
  }
  function cpFor(ev, color) {
    var v = ev.mate != null ? (ev.mate > 0 ? MATE_CP - Math.abs(ev.mate) : -MATE_CP + Math.abs(ev.mate)) : (ev.cp || 0);
    return color === "w" ? v : -v;
  }
  function mateFor(ev, color) { return ev.mate == null ? null : (color === "w" ? ev.mate : -ev.mate); }
  function winFor(ev, color) { var w = winPct(ev.cp, ev.mate); return color === "w" ? w : 100 - w; }
  function evalText(ev) {
    if (ev.mate != null) return "#" + ev.mate;
    var v = (ev.cp || 0) / 100;
    return (v >= 0 ? "+" : "") + v.toFixed(1);
  }
  function evalTextFor(ev, color) {
    var m = mateFor(ev, color);
    if (m != null) return (m > 0 ? "mate in " : "mated in ") + Math.abs(m);
    var v = cpFor(ev, color) / 100;
    return (v >= 0 ? "+" : "") + v.toFixed(1);
  }
  function clampCp(v) { return Math.max(-CP_CAP, Math.min(CP_CAP, v)); }
  function classify(loss) { return loss >= BLUNDER ? "blunder" : loss >= MISTAKE ? "mistake" : loss >= INACCURACY ? "inaccuracy" : null; }
  function round1(x) { return Math.round(x * 10) / 10; }
  function mean(xs) { return xs.reduce(function (a, b) { return a + b; }, 0) / xs.length; }
  function avg(xs) { xs = xs.filter(function (x) { return x != null; }); return xs.length ? round1(mean(xs)) : null; }
  function gameAccuracy(accs) {
    if (!accs.length) return null;
    var harm = accs.length / accs.reduce(function (s, a) { return s + 1 / Math.max(a, 1); }, 0);
    return round1((mean(accs) + harm) / 2);
  }

  /* ------------------------------------------------------------------ board utils */
  function board(fen) { var c = new Chess(); return c.load(fen) ? c : null; }
  function turnOf(fen) { return fen.split(" ")[1]; }
  function moveNoOf(fen) { return parseInt(fen.split(" ")[5], 10) || 1; }
  function uciOf(m) { return m.from + m.to + (m.promotion || ""); }
  /* The legal moves of a position, with their names. The chess library names a move by generating every move
   * again, so one list costs as much as forty; the same positions are asked for many times while a view is
   * built, and each is worked out once. The clocks at the end of a FEN do not change the moves. */
  var LEGAL = {}, LEGAL_N = 0;
  function legal(ch) {
    var f = ch.fen(), k = f.slice(0, f.lastIndexOf(" ", f.lastIndexOf(" ") - 1)), hit = LEGAL[k];
    if (!hit) {
      if (LEGAL_N >= 6000) { LEGAL = {}; LEGAL_N = 0; }
      hit = LEGAL[k] = ch.moves({ verbose: true }); LEGAL_N++;
    }
    return hit.slice();
  }
  function findMove(ch, uci) {
    var ms = legal(ch);
    for (var i = 0; i < ms.length; i++) if (uciOf(ms[i]) === uci) return ms[i];
    return null;
  }
  function isCapture(m) { return m.flags.indexOf("c") >= 0 || m.flags.indexOf("e") >= 0; }
  function push(ch, m) { return ch.move({ from: m.from, to: m.to, promotion: m.promotion }); }
  function sqIdx(s) { return (8 - parseInt(s[1], 10)) * 8 + (s.charCodeAt(0) - 97); }
  function sqName(i) { return "abcdefgh"[i % 8] + (8 - Math.floor(i / 8)); }
  function grid(ch) {
    var b = ch.board(), g = [];
    for (var r = 0; r < 8; r++) for (var f = 0; f < 8; f++) g.push(b[r][f]);
    return g;
  }
  function material(ch, color) {
    return grid(ch).reduce(function (s, p) { return s + (p && p.color === color ? VAL[p.type] : 0); }, 0);
  }
  function balance(ch, color) { return material(ch, color) - material(ch, color === "w" ? "b" : "w"); }

  var ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]], BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  var KNIGHT_STEPS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
  function sliderDirs(t) { return t === "r" ? ROOK_DIRS : t === "b" ? BISHOP_DIRS : t === "q" ? ROOK_DIRS.concat(BISHOP_DIRS) : []; }
  /* Squares attacked by the piece on i (pseudo-attacks, like python-chess board.attacks). */
  function attacksFrom(g, i) {
    var p = g[i], out = [];
    if (!p) return out;
    var f = i % 8, r = Math.floor(i / 8);
    function add(df, dr) { var nf = f + df, nr = r + dr; if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) { out.push(nr * 8 + nf); return true; } return false; }
    if (p.type === "p") { var d = p.color === "w" ? -1 : 1; add(-1, d); add(1, d); }
    else if (p.type === "n") KNIGHT_STEPS.forEach(function (s) { add(s[0], s[1]); });
    else if (p.type === "k") ROOK_DIRS.concat(BISHOP_DIRS).forEach(function (s) { add(s[0], s[1]); });
    else sliderDirs(p.type).forEach(function (s) {
      var nf = f + s[0], nr = r + s[1];
      while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) {
        out.push(nr * 8 + nf);
        if (g[nr * 8 + nf]) break;
        nf += s[0]; nr += s[1];
      }
    });
    return out;
  }
  function attackers(g, color, target) {
    var out = [];
    for (var i = 0; i < 64; i++) if (g[i] && g[i].color === color && attacksFrom(g, i).indexOf(target) >= 0) out.push(i);
    return out;
  }
  function between(a, b) {
    var af = a % 8, ar = Math.floor(a / 8), bf = b % 8, br = Math.floor(b / 8), df = Math.sign(bf - af), dr = Math.sign(br - ar), out = [];
    if (!(af === bf || ar === br || Math.abs(af - bf) === Math.abs(ar - br))) return out;
    var f = af + df, r = ar + dr;
    while (f !== bf || r !== br) { out.push(r * 8 + f); f += df; r += dr; }
    return out;
  }

  /* Static exchange evaluation: what the mover nets from this capture sequence. */
  function see(ch, m) {
    var gain = m.captured ? VAL[m.captured] : 0;
    if (m.promotion) gain += VAL[m.promotion] - 1;
    push(ch, m);
    var replies = legal(ch).filter(function (x) { return x.to === m.to && isCapture(x); });
    if (replies.length) {
      // The cheapest man takes back. Where two of the same value can (two knights, a pawn promoting to one piece
      // or another), which of them goes is the capturer's choice: one may be holding something else together.
      // The better of them counts, so the answer does not hang on the order of a move list.
      var low = Math.min.apply(null, replies.map(function (x) { return VAL[x.piece]; })), back = -Infinity;
      replies.forEach(function (x) { if (VAL[x.piece] === low) back = Math.max(back, see(ch, x)); });
      gain -= Math.max(0, back);
    }
    ch.undo();
    return gain;
  }
  function bestCaptureSee(ch) {
    var best = 0;
    legal(ch).forEach(function (m) { if (isCapture(m)) best = Math.max(best, see(ch, m)); });
    return best;
  }
  /* Same position, other side to move. Null if the side to move is in check. */
  function passTurn(ch) {
    if (ch.in_check()) return null;
    var p = ch.fen().split(" ");
    p[1] = p[1] === "w" ? "b" : "w"; p[3] = "-";
    return board(p.join(" "));
  }
  function hangingPieces(ch, color) {
    var b = ch;
    if (ch.turn() === color) { b = passTurn(ch); if (!b) return []; }
    var out = {}, by = {};
    legal(b).forEach(function (m) {
      if (!isCapture(m) || m.flags.indexOf("e") >= 0) return;
      var s = see(b, m), cur = out[m.to], u = uciOf(m);
      if (s <= 0) return;
      // Of two captures that win the same, the one whose name sorts first is given; equal pieces are listed by
      // square. The list is then the same wherever it is made.
      if (!cur || s > cur.wins || (s === cur.wins && u < by[m.to])) { by[m.to] = u; out[m.to] = { square: m.to, piece: NAME[m.captured], taken_by: m.san, wins: s }; }
    });
    return Object.keys(out).map(function (k) { return out[k]; }).sort(function (a, b2) { return b2.wins - a.wins || (a.square < b2.square ? -1 : a.square > b2.square ? 1 : 0); });
  }
  /* Nothing forcing is going on: no check, no capture, promotion or check coming next in the line, no profitable
   * capture on either side. (A check that comes next belongs to the play before it: Bxf7+ Rxf7, Qd4 Nd3+ and the
   * knight takes a second bishop. Stopping the count in front of that check made it a loss of two.) */
  function isQuiet(ch, nextUci) {
    if (ch.in_check()) return false;
    if (nextUci) {
      var nm = findMove(ch, nextUci);
      if (nm && (isCapture(nm) || nm.promotion || /[+#]$/.test(nm.san))) return false;
    }
    if (bestCaptureSee(ch) > 0) return false;
    var flipped = passTurn(ch);
    return !flipped || bestCaptureSee(flipped) <= 0;
  }
  /* Net material change for pov once the forcing play started by the line has settled. */
  /* The forcing play started by `ucis`, followed to the first quiet position after the reply: the net material for
   * `pov` there, how many moves that took, and whether the line got that far. Later, unrelated captures in a long
   * engine line are not blamed on the first move. If the line never calms down, the capture still hanging is settled
   * statically and `quiet` is false: the count is then no longer what the moves themselves show, so an explanation
   * should not put a number next to them. */
  function settle(fen, ucis, pov, maxPlies) {
    maxPlies = maxPlies || 10;
    var ch = board(fen), start = balance(ch, pov), played = 0;
    for (var i = 0; i < Math.min(ucis.length, maxPlies); i++) {
      var m = findMove(ch, ucis[i]);
      if (!m) break;
      push(ch, m); played++;
      if (ch.game_over()) return { mat: balance(ch, pov) - start, plies: played, quiet: true };
      if (i >= 1 && isQuiet(ch, ucis[i + 1])) return { mat: balance(ch, pov) - start, plies: played, quiet: true };
    }
    if (!played) return { mat: 0, plies: 0, quiet: false };
    var pending = bestCaptureSee(ch);
    return { mat: balance(ch, pov) - start + (ch.turn() === pov ? pending : -pending), plies: played, quiet: false };
  }
  function lineMaterial(fen, ucis, pov, maxPlies) { return settle(fen, ucis, pov, maxPlies).mat; }
  /* The places in a line where a count of material can stop, each with the count for `pov` there. A count can
   * stop after a move that is followed by neither a capture, a promotion nor a check: stopped anywhere else it
   * shows a number nobody ends up with (the middle of an exchange, a piece about to be won back with a check).
   * Where the line itself ends, it can stop only if nobody is in check and neither side has a capture that pays.
   * Returns [moves played, count] pairs, shortest first. */
  function closedCounts(fen, ucis, pov, maxPlies) {
    var ch = board(fen), start = balance(ch, pov), out = [];
    for (var i = 0; i < Math.min(ucis.length, maxPlies || 8); i++) {
      var m = findMove(ch, ucis[i]);
      if (!m) break;
      push(ch, m);
      var nm = i + 1 < ucis.length ? findMove(ch, ucis[i + 1]) : null;
      var closed = nm ? !(isCapture(nm) || nm.promotion || /[+#]$/.test(nm.san)) : isQuiet(ch, null);
      if (closed) out.push([i + 1, balance(ch, pov) - start]);
    }
    return out;
  }
  /* How much of a line that never calms down can be printed next to "wins material" (0: none of it): the longest
   * start of it, up to maxPlies moves, at which a count can stop (closedCounts) and shows `pov` ahead (sign 1) or
   * behind (sign -1). */
  function countablePrefix(fen, ucis, pov, sign, maxPlies) {
    var best = 0;
    closedCounts(fen, ucis, pov, maxPlies).forEach(function (c) { if (c[1] * sign > 0) best = c[0]; });
    return best;
  }
  /* A piece that stood to be taken as soon as the move was played, where the engine's line plays something else first (a pin,
   * a check) and takes it later (piece_left_to_take in chessutil.py, same rules): the capture the side to move has in `fen`
   * that wins material on its square (see of 1 or more), whose piece the printed line goes on to take where it stands, and
   * which is more than half of the `loss` the line shows. Of two, the one that wins more, then the capture the line itself
   * plays, then the one whose name sorts first. null where there is no such capture. */
  function pieceLeftToTake(fen, ucis, loss) {
    var ch = board(fen), taker = ch.turn(), alive = {}, cands = {}, any = false;
    legal(ch).forEach(function (m) {
      if (!isCapture(m) || m.flags.indexOf("e") >= 0) return;
      var s = see(ch, m);
      if (s < 1 || (loss >= s + 3 && loss >= 2 * s)) return;
      (cands[m.to] = cands[m.to] || []).push({ s: s, m: m, u: uciOf(m) });
      alive[m.to] = true; any = true;
    });
    if (!any) return null;
    var taken = {}, played = {}, b = board(fen);
    for (var i = 0; i < ucis.length; i++) {
      if (!Object.keys(alive).length) break;
      var mv = findMove(b, ucis[i]);
      if (!mv) break;
      if (b.turn() === taker && isCapture(mv) && alive[mv.to]) { taken[mv.to] = true; played[uciOf(mv)] = true; delete alive[mv.to]; }
      else if (b.turn() !== taker && alive[mv.from]) delete alive[mv.from];
      push(b, mv);
    }
    var pick = [];
    Object.keys(taken).forEach(function (sq) { pick = pick.concat(cands[sq]); });
    if (!pick.length) return null;
    pick.sort(function (a, c) { return c.s - a.s || (played[a.u] ? 0 : 1) - (played[c.u] ? 0 : 1) || (a.u < c.u ? -1 : a.u > c.u ? 1 : 0); });
    return pick[0].m;
  }
  function sanList(fen, ucis, maxPlies) {
    var ch = board(fen), out = [];
    for (var i = 0; i < Math.min(ucis.length, maxPlies || 8); i++) {
      var m = findMove(ch, ucis[i]);
      if (!m) break;
      out.push(push(ch, m).san);
    }
    return out;
  }
  /* "15...Rxf7 16. Qc2 Nd3+" (same layout as python-chess variation_san). */
  function variationSan(fen, ucis, maxPlies) {
    var sans = sanList(fen, ucis, maxPlies), turn = turnOf(fen), no = moveNoOf(fen), out = [];
    sans.forEach(function (s, i) {
      if (turn === "w") out.push(no + ". " + s);
      else if (i === 0) out.push(no + "..." + s);
      else out.push(s);
      if (turn === "b") no++;
      turn = turn === "w" ? "b" : "w";
    });
    return out.join(" ");
  }
  function moveLabel(fen, san) { return moveNoOf(fen) + (turnOf(fen) === "w" ? "." : "...") + san; }

  var MOTIF_LABELS = { fork: "fork", pin: "pin", skewer: "skewer", discovered_attack: "discovered attack", discovered_check: "discovered check", back_rank_mate: "back-rank mate", checkmate: "checkmate" };
  function isTarget(g, attackerType, sq) {
    var p = g[sq];
    if (!p) return false;
    if (p.type === "k") return true;
    if (VAL[p.type] > VAL[attackerType]) return true;
    return p.type !== "p" && attackers(g, p.color, sq).length === 0;
  }
  /* A pin or skewer made by the slider standing on `to`: its name, the man in front and the man behind. */
  function lineMotif(g, to, type, mover) {
    var opp = mover === "w" ? "b" : "w", dirs = sliderDirs(type);
    for (var i = 0; i < dirs.length; i++) {
      // Walked in the order the Python twin walks them: its ranks count upwards, the rows of this grid downwards.
      var df = dirs[i][0], dr = -dirs[i][1], hits = [], f = (to % 8) + df, r = Math.floor(to / 8) + dr;
      while (f >= 0 && f < 8 && r >= 0 && r < 8 && hits.length < 2) { if (g[r * 8 + f]) hits.push(r * 8 + f); f += df; r += dr; }
      if (hits.length < 2) continue;
      var p1 = g[hits[0]], p2 = g[hits[1]];
      if (p1.color === mover || p2.color === mover) continue;
      var v1 = VAL[p1.type], v2 = VAL[p2.type], name = null;
      if (p2.type === "k" && p1.type !== "p") name = "pin";
      else if (p1.type === "k" && v2 >= 3) name = "skewer";
      else if (v1 > v2 && v2 >= 3 && v1 > VAL[type]) name = "skewer";
      else if (v2 > v1 && v1 >= 3 && v2 > VAL[type] && attackers(g, opp, hits[1]).length === 0) name = "pin";
      if (name) return { motif: name, front: hits[0], behind: hits[1] };
    }
    return null;
  }
  /* [slider, target] for every friendly slider that hits a real target through the square just left. */
  function discoveries(g, from, to, mover) {
    var out = [];
    for (var i = 0; i < 64; i++) {
      var s = g[i];
      if (!s || s.color !== mover || i === to || "brq".indexOf(s.type) < 0) continue;
      var at = attacksFrom(g, i);
      for (var j = 0; j < at.length; j++) {
        var tp = g[at[j]];
        if (!tp || tp.color === mover) continue;
        if (between(i, at[j]).indexOf(from) >= 0 && isTarget(g, s.type, at[j])) out.push([i, at[j]]);
      }
    }
    return out;
  }
  function forkTargets(g, to, type, mover) { return attacksFrom(g, to).filter(function (t) { return g[t] && g[t].color !== mover && isTarget(g, type, t); }); }
  /* Name the tactical idea behind a move, conservatively. `fen` is the position before it. This is the shape of
   * the move alone; whether a line cashes it in is motifPays. */
  function detectMotif(fen, uci) {
    var ch = board(fen), m = findMove(ch, uci);
    if (!m) return null;
    var mover = m.color, opp = mover === "w" ? "b" : "w", type = m.promotion || m.piece;
    push(ch, m);
    var g = grid(ch), to = sqIdx(m.to), from = sqIdx(m.from), i;
    if (ch.in_checkmate()) {
      var kingSq = -1;
      for (i = 0; i < 64; i++) if (g[i] && g[i].type === "k" && g[i].color === opp) kingSq = i;
      var backRank = mover === "w" ? 0 : 7; // grid row of the mated king's home rank
      if (kingSq >= 0 && Math.floor(kingSq / 8) === backRank && (type === "r" || type === "q") && Math.floor(to / 8) === backRank) return "back_rank_mate";
      return "checkmate";
    }
    var found = discoveries(g, from, to, mover);
    if (found.length) return found.some(function (d) { return g[d[1]].type === "k"; }) ? "discovered_check" : "discovered_attack";
    if (forkTargets(g, to, type, mover).length >= 2) return "fork";
    var line = lineMotif(g, to, type, mover);
    return line ? line.motif : null;
  }
  /* Is the idea named for the first move of a line what the line then cashes in? A name is only worth giving
   * when the moves next to it show it. Fork: the forking piece is not simply taken, and it is the piece that
   * takes one of the men it attacked. Skewer: the same piece takes the man in front or the one behind. Pin: the
   * pinned man is taken where it stands (by anything), or the pinning piece takes the man behind it. Discovered
   * attack: the uncovered piece takes what it was opened onto, or the piece that stepped aside takes one of the
   * men it went for. Discovered check: the piece that stepped aside takes something, with that move or later.
   * Whatever else the line wins is not this idea. (The same rule as the tactics pack's, tools/mine_pack.py.) A
   * mate is its own proof. */
  function motifPays(fen, ucis, motif) {
    if (["fork", "pin", "skewer", "discovered_attack", "discovered_check"].indexOf(motif) < 0) return true;
    var ch = board(fen), m1 = ch && ucis.length ? findMove(ch, ucis[0]) : null;
    if (!m1) return false;
    var solver = m1.color, type = m1.promotion || m1.piece, firstTakes = isCapture(m1);
    push(ch, m1);
    // takers: square of a piece -> the squares it has to capture on (null: anything it takes counts).
    var g = grid(ch), here = sqIdx(m1.to), takers = {}, anyone = {}, k;
    function setOf(list) { var o = {}; list.forEach(function (x) { o[x] = true; }); return o; }
    if (motif === "fork") takers[here] = setOf(forkTargets(g, here, type, solver));
    else if (motif === "pin" || motif === "skewer") {
      var lm = lineMotif(g, here, type, solver);
      if (!lm || lm.motif !== motif) return false;
      if (motif === "pin") { anyone[lm.front] = true; takers[here] = setOf([lm.behind]); }
      else takers[here] = setOf([lm.front, lm.behind]);
    } else if (motif === "discovered_check") {
      if (firstTakes) return true;
      takers[here] = null;
    } else {
      discoveries(g, sqIdx(m1.from), here, solver).forEach(function (d) { (takers[d[0]] = takers[d[0]] || {})[d[1]] = true; });
      takers[here] = setOf(forkTargets(g, here, type, solver));
    }
    for (var i = 1; i < ucis.length; i++) {
      var mv = findMove(ch, ucis[i]);
      if (!mv) return false;
      var from = sqIdx(mv.from), to = sqIdx(mv.to);
      if (mv.color !== solver) {
        var taken = mv.flags.indexOf("e") >= 0 ? sqIdx(mv.to.charAt(0) + mv.from.charAt(1)) : to;
        if (taken === here && (motif === "fork" || motif === "pin" || motif === "skewer")) return false; // the piece is simply taken
        delete takers[taken];
        for (k in takers) if (takers[k]) delete takers[k][from];
        delete anyone[from];
      } else {
        if (isCapture(mv)) {
          if (anyone[to]) return true;
          if (from in takers && (takers[from] === null || takers[from][to])) return true;
        }
        delete takers[from]; // it went somewhere else: whatever is won, it is not this idea
      }
      if (!Object.keys(takers).length && !Object.keys(anyone).length) return false;
      push(ch, mv);
    }
    return false;
  }
  function majorsAndMinors(ch) { return grid(ch).filter(function (p) { return p && "nbrq".indexOf(p.type) >= 0; }).length; }
  function phaseOf(ch) {
    var mm = majorsAndMinors(ch);
    if (mm <= 6) return "endgame";
    if (moveNoOf(ch.fen()) <= 10 && mm >= 12) return "opening";
    return "middlegame";
  }

  /* --------------------------------------------------------------------- PGN */
  function parseTimeControl(raw) {
    raw = (raw || "").trim();
    var tc = { raw: raw, base: null, increment: 0, daily: false, category: "unknown" };
    if (raw && raw !== "-" && raw !== "?") {
      if (raw.indexOf("/") >= 0) tc.daily = true;
      else {
        var m = /^(\d+(?:\.\d+)?)(?:\+(\d+(?:\.\d+)?))?$/.exec(raw);
        if (m) { tc.base = parseFloat(m[1]); tc.increment = parseFloat(m[2] || 0); }
      }
    }
    if (tc.daily) tc.category = "daily";
    else if (tc.base != null) {
      var est = tc.base + 40 * tc.increment;
      tc.category = est < 180 ? "bullet" : est < 600 ? "blitz" : est < 1800 ? "rapid" : "classical";
    }
    return tc;
  }
  /* chess.com calls every live game of ten minutes or more rapid (30|0, 60|0 as well); only Lichess has "classical". */
  function webLink(v) { v = String(v || "").trim(); return /^https?:\/\/[^\s"'<>]+$/i.test(v) ? v : null; }
  function fromChessCom(headers) { return /chess\.com/i.test((headers.Site || "") + " " + (headers.Link || "")); }
  function siteCategory(category, onChessCom) { return category === "classical" && onChessCom ? "rapid" : category; }
  /* The time-control class of a stored game. Games stored before the rule above was known are read by it too. */
  function catOf(g) { return siteCategory((g.time_control || {}).category || "unknown", /chess\.com/i.test(g.link || "") || /^cc-/.test(g.id || "")); }
  function parseClock(comment) {
    var m = /\[%clk[ \t\n\r\f\v]+([0-9]+):([0-9]{1,2}):([0-9]{1,2}(?:\.[0-9]+)?)\]/.exec(comment || "");
    return m ? parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]) : null;
  }
  /* ------------------------------------------------------------------ reading a PGN
   * Everything from here to readGames is written twice: here and in chesscoach/pgnio.py, rule for rule, so
   * that a file gives the same games, the same refusals and the same ids in the app and on the command line.
   * tests/fixtures/pgn_cases.json holds the odd inputs with the one answer both must give. */
  var WS = " \t\n\r\f\v";
  /* Spaces of every other kind (a no-break space from a web page, a byte-order mark) become plain spaces, and
   * characters that take no room are dropped, before anything is read. */
  function cleanText(text) {
    return String(text == null ? "" : text).replace(/\r\n?/g, "\n").replace(/[\u200b-\u200d\u2060]/g, "").replace(/[\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/g, " ");
  }
  /* The same characters Python's str.strip() takes for ASCII text. Two scans, not a regular expression: "[ws]+$" is tried again
   from every place inside a run of spaces, which made a pasted run of 200,000 spaces freeze the page. */
  var TRIM = { " ": 1, "\t": 1, "\n": 1, "\r": 1, "\f": 1, "\v": 1 };
  function trimWs(s) {
    var a = 0, b = s.length;
    while (a < b && TRIM[s.charAt(a)]) a++;
    while (b > a && TRIM[s.charAt(b - 1)]) b--;
    return a === 0 && b === s.length ? s : s.slice(a, b);
  }
  /* Variants are other games with other rules: reviewing one by the rules of chess would teach the wrong thing. */
  function standardVariant(v) { v = trimWs(String(v == null ? "" : v)).toLowerCase(); return !v || v === "standard" || v === "from position" || v === "chess"; }
  /* A start position whose castling rights only make sense in Chess960 (king off the e-file, or a rook off its corner). */
  function chess960Start(fen) {
    var parts = String(fen).split(" "), rights = parts[2] || "-", rows = (parts[0] || "").split("/");
    if (rights === "-" || rows.length !== 8) return false;
    if (/[^KQkq]/.test(rights)) return true;
    function rank(row) { return row.replace(/[1-8]/g, function (d) { return "        ".slice(0, +d); }); }
    function odd(row, king, rook, k, q) {
      var r = rank(row), kf = r.indexOf(king), f, rf;
      if (kf < 0) return false;
      if (rights.indexOf(k) >= 0) { rf = -1; for (f = 7; f > kf; f--) if (r[f] === rook) { rf = f; break; } if (rf >= 0 && (kf !== 4 || rf !== 7)) return true; }
      if (rights.indexOf(q) >= 0) { rf = -1; for (f = 0; f < kf; f++) if (r[f] === rook) { rf = f; break; } if (rf >= 0 && (kf !== 4 || rf !== 0)) return true; }
      return false;
    }
    return odd(rows[7], "K", "R", "K", "Q") || odd(rows[0], "k", "r", "k", "q");
  }
  /* The start position a FEN header names: { fen } as both twins write it (spaces collapsed, missing fields
   * filled in, castling rights kept only where king and rook stand at home, an en passant square kept only
   * where a pawn has just made the double step), { variant: true } for a Chess960 start, or null when it is
   * not a position a game of chess can go on from. */
  function readStart(raw) {
    var p = trimWs(String(raw == null ? "" : raw)).split(/[ \t\n\r\f\v]+/), def = ["", "w", "-", "-", "0", "1"], i, r, c, k;
    if (!p[0] || p.length > 6) return null;
    for (i = p.length; i < 6; i++) p.push(def[i]);
    var rows = p[0].split("/"), g = [], kings = { K: 0, k: 0 };
    if (rows.length !== 8) return null;
    for (r = 0; r < 8; r++) {
      var n = 0, digit = false;
      for (c = 0; c < rows[r].length; c++) {
        var x = rows[r][c];
        if (x >= "1" && x <= "8") { if (digit) return null; digit = true; n += +x; for (k = 0; k < +x; k++) g.push(""); }
        else if ("pnbrqkPNBRQK".indexOf(x) >= 0) {
          if ((x === "p" || x === "P") && (r === 0 || r === 7)) return null;
          if (x === "K" || x === "k") kings[x]++;
          digit = false; n++; g.push(x);
        } else return null;
      }
      if (n !== 8) return null;
    }
    if (kings.K !== 1 || kings.k !== 1) return null;
    if (p[1] !== "w" && p[1] !== "b") return null;
    if (!/^(-|[KQkqA-Ha-h]{1,4})$/.test(p[2]) || !/^(-|[a-h][36])$/.test(p[3]) || !/^[0-9]{1,4}$/.test(p[4]) || !/^[0-9]{1,4}$/.test(p[5])) return null;
    if (chess960Start(p.join(" "))) return { variant: true };
    var rights = "";
    if (p[2].indexOf("K") >= 0 && g[60] === "K" && g[63] === "R") rights += "K";
    if (p[2].indexOf("Q") >= 0 && g[60] === "K" && g[56] === "R") rights += "Q";
    if (p[2].indexOf("k") >= 0 && g[4] === "k" && g[7] === "r") rights += "k";
    if (p[2].indexOf("q") >= 0 && g[4] === "k" && g[0] === "r") rights += "q";
    p[2] = rights || "-";
    if (p[3] !== "-") {
      var f = p[3].charCodeAt(0) - 97;
      var stepped = p[1] === "w" ? p[3][1] === "6" && g[24 + f] === "p" && !g[16 + f] && !g[8 + f] : p[3][1] === "3" && g[32 + f] === "P" && !g[40 + f] && !g[48 + f];
      if (!stepped) p[3] = "-";
    }
    p[4] = String(parseInt(p[4], 10)); p[5] = String(Math.max(1, parseInt(p[5], 10)));
    var ch = board(p.join(" "));
    if (!ch) return null;
    // The side that has just moved may not be standing in check: no game goes on from there.
    var q = p.slice(); q[1] = p[1] === "w" ? "b" : "w"; q[3] = "-";
    var other = board(q.join(" "));
    if (!other || other.in_check()) return null;
    return { fen: p.join(" ") };
  }
  function looksLikeFen(text) {
    text = text.trim();
    if (text.indexOf("\n") >= 0 || text.indexOf("[") >= 0) return false;
    return text.split("/").length === 8 && !!board(text);
  }
  /* One header line as [name, value], or null. A quote inside the value may be written \" or, as some sites
   * do, left as it is: then the value runs to the last quote of the line. */
  var HEADER = /^[ \t]*\[[ \t]*([A-Za-z0-9_+#=:-]+)[ \t]*"((?:[^"\\]|\\.)*)"[ \t]*\][ \t]*$/, HEADER_LOOSE = /^[ \t]*\[[ \t]*([A-Za-z0-9_+#=:-]+)[ \t]*"(.*)"[ \t]*\][ \t]*$/;
  function headerOf(ln) {
    var m = HEADER.exec(ln);
    if (m) return [m[1], m[2].replace(/\\([\\"])/g, "$1")];
    m = HEADER_LOOSE.exec(ln);
    return m && m[2].indexOf('"]') < 0 ? [m[1], m[2]] : null;
  }
  /* The games in a PGN text: a new one starts at an [Event] line, or at any header line that follows move text.
   * A line inside a { comment } is part of the comment, whatever it looks like; only an [Event] line after an
   * empty line starts a new game there (the comment was never closed, and the games after it are still games). */
  function splitGames(text) {
    // A result and the next game's first header on one line, or two headers on one: each header starts a line of its own.
    text = text.replace(/((?:^|[ \t\n])(?:1-0|0-1|1\/2-1\/2|\*)|"[ \t]*\])[ \t]+(?=\[[ \t]*[A-Za-z0-9_+#=:-]+[ \t]*")/g, "$1\n");
    var chunks = [], cur = [], moves = false, inComment = false, blank = true;
    text.split("\n").forEach(function (ln) {
      var head = !!headerOf(ln), event = head && /^[ \t]*\[[ \t]*Event[ \t]*"/.test(ln), empty = !trimWs(ln);
      if (inComment && !(event && blank)) head = false;
      if (head && cur.length && (moves || event)) { chunks.push(cur.join("\n")); cur = []; moves = false; }
      if (head) inComment = false;
      else {
        if (!empty) moves = true;
        for (var i = 0; i < ln.length; i++) {
          var c = ln[i];
          if (inComment) { if (c === "}") inComment = false; }
          else if (c === "{") inComment = true;
          else if (c === ";") break;
        }
      }
      blank = empty;
      cur.push(ln);
    });
    if (cur.length) chunks.push(cur.join("\n"));
    return chunks;
  }
  /* The header lines a game starts with, and the move text after them. */
  function splitChunk(chunk) {
    var lines = chunk.split("\n"), headers = {}, i = 0, h;
    for (; i < lines.length; i++) {
      if (!trimWs(lines[i])) continue;
      h = headerOf(lines[i]);
      if (!h) break;
      headers[h[0]] = h[1];
    }
    return { headers: headers, body: lines.slice(i).join("\n") };
  }
  function plyLabel(startFen, done, tok) {
    var parts = startFen.split(" "), black = parts[1] === "b", no = parseInt(parts[5], 10) || 1, k = done + (black ? 1 : 0);
    return (no + Math.floor(k / 2)) + (k % 2 ? "..." : ".") + tok;
  }
  /* One written move, matched against the legal moves of the position. The text has to name exactly one of
   * them: "Nf3", "Ngf3", "N1f3", "Ng1f3", "g1f3", "exd5", "ed5", "e8=Q", "e8Q", "e8q", "O-O", "0-0", each with
   * or without x, +, #, ! and ?. A pawn move written without its file is a push. A piece has a capital letter
   * (b is the b-pawn, B a bishop), castling is written with O or 0, and a promotion names its piece. */
  var SAN = /^([KQRBN]?)([a-h]?)([1-8]?)([x-]?)([a-h][1-8])(?:=?([QRBNqrbn]))?$/;
  function matchSan(ch, tok) {
    var t = tok.replace(/[!?+#]+$/, ""), ms = legal(ch), i, found = null, count = 0;
    var castle = /^(O-O-O|0-0-0)$/.test(t) ? "q" : /^(O-O|0-0)$/.test(t) ? "k" : null;
    if (castle) {
      for (i = 0; i < ms.length; i++) if (ms[i].flags.indexOf(castle) >= 0) return ms[i];
      return null;
    }
    var m = SAN.exec(t);
    if (!m) return null;
    var full = !!(m[2] && m[3]), piece = m[1] ? m[1].toLowerCase() : full ? null : "p", promo = m[6] ? m[6].toLowerCase() : null;
    for (i = 0; i < ms.length; i++) {
      var x = ms[i], castles = x.flags.indexOf("k") >= 0 || x.flags.indexOf("q") >= 0;
      if (x.to !== m[5] || (piece && x.piece !== piece)) continue;
      if (m[2] && x.from[0] !== m[2]) continue;
      if (m[3] && x.from[1] !== m[3]) continue;
      if ((x.promotion || null) !== promo) continue;
      // Castling is written as castling, or square to square ("e1g1"); "Kg1" is a king move of one square.
      if (castles && !(full && !m[1])) continue;
      if (x.piece === "p" && !m[2] && isCapture(x)) continue;
      found = x; count++;
    }
    return count === 1 ? found : null;
  }
  var RESULT = /^(1-0|0-1|1\/2-1\/2|½-½|\*)$/, NULL_MOVE = /^(--|Z0|0000|@@@@)$/;
  var MOVE_SHAPED = /^(?:[KQRBN]?[a-h]?[1-8]?[x-]?[a-h][1-8](?:=?[QRBNqrbn])?|O-O(?:-O)?|0-0(?:-0)?)[!?+#]*$/;
  /* Every game in a PGN string, and what was left out and why:
   * { games: [{headers, sans, ucis, clocks, startFen, tc, pgn}], variants: how many games of a chess variant,
   *   broken: [{white, black, move, why}] games that cannot be read }.
   * `why` is "move" (`move` cannot be played where it stands), "null_move" (a move left out: "--"),
   * "after_result" (a move after the result: two games run together), "side_line" or "comment" (opened and
   * never closed, so what follows is lost) or "fen" (no start position); `move` is the place, where there is one.
   * A game is taken whole or not at all: the part before an unreadable move is not a game the player played. */
  function readGamesReport(text) {
    text = trimWs(cleanText(text));
    var chunks = splitGames(text), out = [], variants = 0, broken = [];
    chunks.forEach(function (chunk) {
      chunk = trimWs(chunk);
      if (!chunk) return;
      var part = splitChunk(chunk), headers = part.headers, body = part.body, white = headers.White || "?", black = headers.Black || "?";
      if (!standardVariant(headers.Variant)) { variants++; return; }
      var start = headers.FEN != null && trimWs(String(headers.FEN)) ? readStart(headers.FEN) : { fen: START_FEN };
      if (!start) { if (trimWs(body)) broken.push({ white: white, black: black, move: null, why: "fen" }); return; }
      if (start.variant) { variants++; return; }
      var ch = board(start.fen), sans = [], ucis = [], clocks = [], i = 0, depth = 0, n = body.length, bad = null, why = null, ended = false;
      while (i < n && !why) {
        var c = body[i];
        if (c === "{") {
          var end = body.indexOf("}", i);
          if (end < 0) { why = "comment"; break; }
          if (depth === 0 && sans.length && clocks[sans.length - 1] == null) clocks[sans.length - 1] = parseClock(body.slice(i, end));
          i = end + 1;
        } else if (c === "(") { depth++; i++; }
        else if (c === ")") { depth = Math.max(0, depth - 1); i++; }
        else if (c === "}") i++;
        else if (c === ";") { var nl = body.indexOf("\n", i); i = nl < 0 ? n : nl + 1; }
        else if (WS.indexOf(c) >= 0) i++;
        else {
          var j = i;
          while (j < n && WS.indexOf(body[j]) < 0 && "{}();".indexOf(body[j]) < 0) j++;
          var tok = body.slice(i, j).replace(/^[0-9]+\.+/, "");
          i = j;
          if (depth > 0) continue;
          if (RESULT.test(tok)) { ended = true; continue; }
          // A move that was left out is not a move of chess: the game cannot be followed past it.
          if (NULL_MOVE.test(tok)) { bad = plyLabel(start.fen, sans.length, tok); why = "null_move"; break; }
          // Not moves: annotation glyphs, bare move numbers, "e.p.", evaluation signs.
          if (!tok || /^\$[0-9]+$/.test(tok) || /^[0-9]+\.*$/.test(tok) || /^[!?]+$/.test(tok) || /^[eE]\.?[pP]\.?$/.test(tok) || /^[-+=\/~∞±∓]+$/.test(tok)) continue;
          // After the result a move means two games run together. Any other word there is a note, not a game.
          if (ended) { if (MOVE_SHAPED.test(tok)) { bad = plyLabel(start.fen, sans.length, tok); why = "after_result"; } continue; }
          var mv = matchSan(ch, tok);
          if (!mv) { bad = plyLabel(start.fen, sans.length, tok); why = "move"; break; }
          mv = push(ch, mv);
          sans.push(mv.san); ucis.push(uciOf(mv)); clocks.push(null);
        }
      }
      if (!why && depth > 0) why = "side_line";
      // Text with no headers and no first move is not a game at all, rather than a game that cannot be read.
      if (why && !sans.length && !Object.keys(headers).length) return;
      if (why) { broken.push({ white: white, black: black, move: bad, why: why }); return; }
      if (!sans.length) return;
      out.push({ headers: headers, sans: sans, ucis: ucis, clocks: clocks, startFen: start.fen, tc: parseTimeControl(headers.TimeControl), pgn: chunk, white: white, black: black });
    });
    return { games: out, variants: variants, broken: broken };
  }
  /* Why a game was left out, in words (the same words in both twins). */
  function brokenReason(b) {
    var w = b.why || "move";
    return w === "fen" ? "its starting position (the FEN line) cannot be read"
      : w === "comment" ? "a comment is opened with { and never closed"
      : w === "side_line" ? "a side line is opened with ( and never closed"
      : w === "null_move" ? b.move + " stands for a move that was left out"
      : w === "after_result" ? b.move + " comes after the result, as if two games ran together"
      : b.move + " cannot be played where it stands";
  }
  function readGames(text) { return readGamesReport(text).games; }
  function hashStr(s) {
    var h1 = 0x811c9dc5, h2 = 0x1b873593;
    for (var i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619); h2 = Math.imul(h2 + s.charCodeAt(i), 0x85ebca6b) ^ (h2 >>> 13); }
    return ((h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)).slice(0, 10);
  }
  function gameId(pg) {
    var link = pg.headers.Link || pg.headers.Site || "", m;
    if ((m = /chess\.com\/game\/(?:live|daily)\/([0-9]+)/.exec(link))) return "cc-" + m[1];
    if ((m = /lichess\.org\/(?:game\/)?([A-Za-z0-9_]{8})/.exec(link))) return "li-" + m[1];
    return "g-" + hashStr(pg.startFen + pg.ucis.join(" ") + (pg.headers.Date || "") + pg.white + pg.black);
  }
  function gameDate(headers) {
    var m = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec((headers.UTCDate || headers.Date || headers.EndDate || "").trim());
    return m ? m[1] + "-" + m[2] + "-" + m[3] : null;
  }
  function openingName(headers, sans) {
    if (headers.Opening && headers.Opening !== "?") return headers.Opening;
    var m = /\/openings\/([^?#]+)/.exec(headers.ECOUrl || "");
    if (m) { var name = m[1].replace(/-/g, " ").split(/\s\d+\./)[0].trim(); if (name) return name; }
    var head = sans.slice(0, 4).map(function (s, i) { return i % 2 === 0 ? (i / 2 + 1) + "." + s : s; });
    return head.length ? head.join(" ") : "?";
  }
  function openingFamily(name) {
    name = name.split(/[:,]/)[0].trim();
    var words = name.split(/\s+/), keys = ["Game", "Defense", "Defence", "Opening", "Gambit", "Attack", "System"];
    for (var i = 1; i < words.length; i++) if (keys.indexOf(words[i]) >= 0) return words.slice(0, i + 1).join(" ");
    return words.slice(0, 3).join(" ") || "?";
  }
  function termination(headers, finalCh) {
    var t = (headers.Termination || "").toLowerCase();
    if (t === "normal" && finalCh) {
      if (finalCh.in_checkmate()) return "checkmate";
      if (finalCh.in_stalemate()) return "stalemate";
      if (finalCh.insufficient_material()) return "insufficient material";
      return headers.Result === "1-0" || headers.Result === "0-1" ? "resignation" : "draw";
    }
    var table = [["checkmate", "checkmate"], ["resign", "resignation"], ["on time", "time"], ["time forfeit", "time"], ["timeout", "time"], ["abandon", "abandoned"], ["stalemate", "stalemate"], ["repetition", "repetition"], ["agreement", "agreement"], ["insufficient", "insufficient material"], ["50-move", "50-move rule"]];
    for (var i = 0; i < table.length; i++) if (t.indexOf(table[i][0]) >= 0) return table[i][1];
    return t || "unknown";
  }
  /* 'w', 'b' or null when the names cannot tell us. */
  function resolveSide(pg, usernames, side) {
    if (side) return side[0].toLowerCase() === "w" ? "w" : "b";
    var names = {};
    (usernames || []).forEach(function (u) { if (u && !GENERIC_NAMES[u.toLowerCase()]) names[u.toLowerCase()] = 1; });
    var w = pg.white.toLowerCase(), b = pg.black.toLowerCase();
    if (names[w] && !names[b]) return "w";
    if (names[b] && !names[w]) return "b";
    return null;
  }

  /* ------------------------------------------------------------ error detail */
  function points(n) { n = Math.abs(n); return n === 1 ? "a pawn" : n + " points of material"; }
  function solutions(multi, color) {
    var best = multi[0], out = [], bestMate = mateFor(best, color);
    multi.forEach(function (ev) {
      if (!ev.pv.length) return;
      var ok;
      if (bestMate != null && bestMate > 0 && bestMate <= 5) { var m = mateFor(ev, color); ok = m != null && m > 0 && m <= bestMate + 2; }
      else ok = winFor(best, color) - winFor(ev, color) <= 3;
      if (ok && out.indexOf(ev.pv[0]) < 0) out.push(ev.pv[0]);
    });
    return out.length ? out : (best.pv.length ? [best.pv[0]] : []);
  }
  function describe(fenBefore, fenAfter, playedUci, playedSan, bestEv, afterEv, threatUci, threatReal, oppErred, heldStatusQuo, themes) {
    var me = turnOf(fenBefore), before = board(fenBefore), after = board(fenAfter);
    var played = findMove(before, playedUci), pvBest = bestEv.pv, pvAfter = afterEv.pv;
    var best = pvBest.length ? findMove(before, pvBest[0]) : null, reply = pvAfter.length ? findMove(after, pvAfter[0]) : null;
    var sp = settle(fenBefore, [playedUci].concat(pvAfter), me), sb = pvBest.length ? settle(fenBefore, pvBest, me) : { mat: 0, plies: 0, quiet: false };
    var matPlayed = sp.mat, matBest = sb.mat;
    var mateForMe = mateFor(bestEv, me), mateVsMe = mateFor(afterEv, me);
    var playedL = moveLabel(fenBefore, playedSan), bestL = best ? moveLabel(fenBefore, best.san) : "?";
    var bestLine = variationSan(fenBefore, pvBest), refutation = variationSan(fenAfter, pvAfter);
    var replyL = reply ? moveLabel(fenAfter, reply.san) : null;
    // A number of points is only given where the reader can count it: next to a line that is printed up to the
    // quiet position the count was taken in, and as that count, not as a difference to another line.
    // A line that never calms down gets no number, and "wins material" only next to a print the reader can check
    // it on: the line is cut where the count stands in that direction and nothing is about to be taken. Where no
    // such place exists the sentence makes no claim about material at all.
    var refN = sp.quiet ? Math.max(1, sp.plies - 1) : Math.max(0, countablePrefix(fenBefore, [playedUci].concat(pvAfter), me, -1, 9) - 1);
    var bestN = sb.quiet ? sb.plies : countablePrefix(fenBefore, pvBest, me, 1);
    var refShown = refN ? variationSan(fenAfter, pvAfter, refN) : refutation;
    var bestShown = bestN ? variationSan(fenBefore, pvBest, bestN) : bestLine;
    var lostPts = sp.quiet && matPlayed < 0 ? points(matPlayed) : "material", wonPts = sb.quiet && matBest > 0 ? points(matBest) : "material";
    var theme = "positional", motif = null, text = "", flags = [], victimSq = null, saidLess = false;

    var hadMate = mateForMe != null && mateForMe > 0 && mateForMe <= 5;
    var allowsMate = mateVsMe != null && mateVsMe < 0 && !(mateForMe != null && mateForMe < 0);
    var loss = Math.max(0, -matPlayed), gain = Math.max(0, matBest);
    var lostMaterial = loss > 0 && loss >= gain && matPlayed < matBest;
    var couldWin = gain > 0 && gain > loss && matBest > matPlayed;
    var threatIgnored = !!(reply && threatUci && uciOf(reply) === threatUci && threatReal);
    function won(pts, victimType, square) { return pts >= VAL[victimType] ? "wins the " + NAME[victimType] : "wins " + points(pts) + " in the exchange on " + square; }
    // A mate the player had is said in every case, also when the story of the move is what it lost.
    var mateAlso = !hadMate ? "" : mateForMe === 1 ? " You also had checkmate in one move: " + bestL + "." : " You also had a forced mate in " + mateForMe + " starting with " + bestL + ".";

    if (allowsMate) {
      theme = "allowed_mate";
      var n = Math.abs(mateVsMe), b = board(fenAfter);
      for (var k = 0; k < pvAfter.length; k++) {
        var mm = findMove(b, pvAfter[k]);
        if (!mm) break;
        var fenPrev = b.fen();
        push(b, mm);
        if (b.in_checkmate()) motif = detectMotif(fenPrev, pvAfter[k]);
      }
      text = n <= 3 ? playedL + " allows a forced mate in " + n + ": " + refutation + "."
        : playedL + " allows a winning attack on your king starting with " + replyL + " (the engine sees a forced mate in " + n + "): " + refutation + ".";
      if (hadMate) { flags.push("missed_mate"); text += mateAlso; }
    } else if (hadMate && !lostMaterial) {
      theme = "missed_mate"; motif = "checkmate";
      text = "You had a forced mate in " + mateForMe + " starting with " + bestL + ": " + bestLine + ".";
    } else if (lostMaterial && reply) {
      var replySee = isCapture(reply) ? see(after, reply) : 0;
      // An en passant capture takes the pawn beside the square it lands on: the pawn that has just moved.
      var ep = reply.flags.indexOf("e") >= 0, takenOn = ep ? reply.to.charAt(0) + reply.from.charAt(1) : reply.to;
      var takesMoved = isCapture(reply) && takenOn === played.to;
      // The first capture is the story while it is more than half of what is lost. Where the line goes on to win
      // a piece or more beyond it and that is the larger part (a pawn taken with check, then the queen), naming
      // the pawn would hide the point: then the whole line is printed with its count. A queen taken and a knight
      // picked up later is still the story of the queen.
      var more = loss >= replySee + 3 && loss >= 2 * replySee && !(takesMoved && isCapture(played));
      // Said without a claim about material, where the printed line cannot carry one.
      var plain = playedL + " allows " + replyL + ", which is the problem: " + refutation + ".";
      // The piece the line wins may have stood to be taken as soon as the move was played, while the engine plays something
      // else first (a pin, a check) and takes it later. Then the piece left to be taken is the story, told with the capture
      // that was there, not a tactic that wins nothing the capture did not.
      var cap = isCapture(reply) && replySee >= 1 && !more ? reply : null, later = false;
      if (!cap && refN) {
        cap = pieceLeftToTake(fenAfter, pvAfter.slice(0, refN), loss);
        if (cap) { later = true; replySee = see(after, cap); ep = false; takenOn = cap.to; takesMoved = takenOn === played.to; replyL = moveLabel(fenAfter, cap.san); }
      }
      if (cap) {
        var victimType = cap.captured, victim = NAME[victimType];
        victimSq = takenOn;
        // The exchange on one square cannot see a recapture somewhere else (the queen is taken, and a queen is
        // taken back). Where the engine's line has settled on less than that exchange promises, the line is
        // what is told.
        var byLine = sp.quiet && loss < Math.min(replySee, VAL[victimType]);
        var outcome = "after " + refShown + " you come out " + lostPts + " worse off";
        // How it is lost. Where the engine takes the piece later in its line, the capture is not claimed to work at
        // once: the printed line is what is told, with its count where it has one.
        var lostHow = function (colon) {
          if (byLine || (later && lostPts !== "material")) return ": " + outcome + ".";
          if (later) return ", and the engine's line takes it: " + refShown + ".";
          return colon + replyL + " " + won(replySee, victimType, victimSq) + ".";
        };
        if (takesMoved) {
          if (isCapture(played)) {
            theme = "bad_capture";
            if (lostPts !== "material") text = playedL + " loses material: " + outcome + ".";
            else if (refN) text = playedL + " loses material: " + refShown + ".";
            else { saidLess = true; text = plain; }
          } else {
            theme = "hung_piece_moved";
            text = playedL + " puts your " + victim + " on " + victimSq + ", where it can be taken" + (ep ? " en passant" : "") + lostHow(": ");
          }
        } else {
          // "Already under attack" only where taking it already won material before the move: a piece that was attacked but
          // defended, and lost because the move took its defender away, was left without protection.
          var existed = false, nb = passTurn(before);
          if (nb) { var rm = findMove(nb, uciOf(cap)); existed = !!(rm && isCapture(rm) && see(nb, rm) >= 1); }
          else if (threatIgnored) existed = true;
          else {
            var g = grid(before), fromI = sqIdx(cap.from), toI = sqIdx(cap.to);
            existed = !!(g[fromI] && g[fromI].color !== me && attacksFrom(g, fromI).indexOf(toI) >= 0 && g[toI] && g[toI].color === me);
          }
          if (existed) {
            theme = "hung_piece_ignored"; threatIgnored = true;
            text = "Your " + victim + " on " + victimSq + " was already under attack. " + playedL + " does not deal with it" + lostHow(", and ");
          } else {
            theme = "hung_piece_unguarded";
            text = playedL + " leaves your " + victim + " on " + victimSq + " without enough protection" + lostHow(": ");
          }
        }
      } else {
        theme = "allowed_tactic";
        if (refN) {
          // A fork, pin or skewer is named when the printed moves cash it in; otherwise it is "which wins".
          motif = detectMotif(fenAfter, uciOf(reply));
          if (!motifPays(fenAfter, pvAfter.slice(0, refN), motif)) motif = null;
          text = playedL + " allows " + replyL + ", " + (MOTIF_LABELS[motif] ? "a " + MOTIF_LABELS[motif] + " that" : "which") + " wins " + lostPts + ": " + refShown + ".";
        } else { saidLess = true; text = plain; }
      }
      if (hadMate) { flags.push("missed_mate"); text += mateAlso; }
      else if (couldWin && matBest >= 2) { flags.push("missed_win"); text += " You also had " + bestL + ", which wins " + wonPts + "."; }
      else if (saidLess && best) text += " " + bestL + " was stronger.";
    } else if (couldWin && best && bestN) {
      if (isCapture(best) && see(before, best) >= 1) {
        theme = "missed_free_piece"; victimSq = best.to;
        text = bestL + " simply wins material: the " + NAME[best.captured] + " on " + victimSq + " was not properly defended (" + bestShown + ").";
      } else {
        theme = "missed_tactic";
        motif = detectMotif(fenBefore, uciOf(best));
        if (!motifPays(fenBefore, pvBest.slice(0, bestN), motif)) motif = null;
        text = bestL + " was " + (MOTIF_LABELS[motif] ? "a " + MOTIF_LABELS[motif] : "a tactic") + " winning " + wonPts + ": " + bestShown + ".";
      }
    } else {
      // Also a win of material the engine's line never shows on the board within the moves printed: the kind of
      // error stays what it was, and the sentence claims nothing it cannot show.
      if (couldWin && best) {
        theme = isCapture(best) && see(before, best) >= 1 ? "missed_free_piece" : "missed_tactic";
        if (theme === "missed_free_piece") victimSq = best.to;
      } else theme = oppErred && heldStatusQuo ? "missed_opportunity" : "positional";
      text = bestL + " was stronger. Engine line: " + bestLine + ".";
      if (replyL) text += " After " + playedL + " the reply " + replyL + " is the problem (" + refutation + ").";
    }
    if (threatIgnored && themes[theme].group !== "vision") flags.push("missed_threat");
    if (oppErred) flags.push("opp_just_blundered");
    return { theme: theme, motif: motif, flags: flags, explanation: text, material_played: matPlayed, material_best: matBest, victim_square: victimSq, best_line: bestLine, refutation: refutation };
  }

  /* Concrete threats the opponent has if the player does nothing: mate in one, or a capture
   * that wins at least two points. Only threats that are new since the opponent's last move. */
  function findThreats(fen, prevFen) {
    var before = board(fen), nb = passTurn(before);
    if (!nb) return [];
    var prev = prevFen ? board(prevFen) : null, out = [];
    function existedBefore(m, mate) {
      if (!prev) return false;
      var pm = findMove(prev, uciOf(m));
      if (!pm) return false;
      if (mate) { push(prev, pm); var was = prev.in_checkmate(); prev.undo(); return was; }
      return isCapture(pm) && see(prev, pm) >= 2;
    }
    legal(nb).forEach(function (m) {
      push(nb, m);
      var mate = nb.in_checkmate();
      nb.undo();
      var gain = !mate && isCapture(m) ? see(nb, m) : 0;
      if (!mate && gain < 2) return;
      if (existedBefore(m, mate)) return;
      out.push({ uci: uciOf(m), san: m.san, mate: mate, wins: gain, victim: m.captured || null, piece: m.piece, square: m.to });
    });
    if (!out.length) return out;
    out.sort(function (a, b) { return a.uci < b.uci ? -1 : a.uci > b.uci ? 1 : 0; });
    var mates = out.filter(function (t) { return t.mate; });
    if (mates.length) return mates;
    var top = Math.max.apply(null, out.map(function (t) { return t.wins; }));
    return out.filter(function (t) { return t.wins === top; });
  }
  /* The biggest threat that was on the board before the opponent's last move and still is: 100 for a mate in
   * one, otherwise what a capture wins (0: none). A threat drill asks what the last move threatens; when
   * something at least as big was hanging anyway, that question has no clean answer and no drill is made. */
  function olderThreat(fen, prevFen, need) {
    var b = board(fen), nb = b && passTurn(b), prev = prevFen ? board(prevFen) : null, top = 0;
    if (!nb || !prev) return 0;
    // With `need`, only a threat at least that big is looked for: moves that cannot reach it are not searched.
    var floor = Math.max(2, need || 0), before = null, moves = legal(nb);
    function was(m) {
      if (!before) { before = {}; legal(prev).forEach(function (x) { before[uciOf(x)] = x; }); }
      return before[uciOf(m)] || null;
    }
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i], pm;
      if (/#$/.test(m.san)) { pm = was(m); if (pm && /#$/.test(pm.san)) return 100; continue; }
      if (floor >= 100 || !isCapture(m)) continue;
      // A capture nets at most what it takes: one that cannot beat the best so far is not worth an exchange count.
      var most = (m.captured ? VAL[m.captured] : 0) + (m.promotion ? VAL[m.promotion] - 1 : 0);
      if (most < floor || most <= top) continue;
      pm = was(m);
      if (!pm || !isCapture(pm)) continue;
      var gain = see(nb, m);
      if (gain < 2 || gain <= top) continue;
      if (see(prev, pm) >= 2) { top = gain; if (need && top >= need) return top; }
    }
    return top;
  }
  function threatText(t) {
    if (t.mate) return t.san + " is checkmate";
    // "Wins" is said when the engine's own line bears it out (see the threat block of analyseGame). Where the line
    // settles on less, what it keeps is said; where it does not get far enough to tell, only what is taken.
    if (t.say === "ahead") return t.san + " takes the " + NAME[t.victim] + " on " + t.square + " and comes out " + points(t.wins) + " ahead";
    if (t.say === "takes") return t.san + " takes the " + NAME[t.victim] + " on " + t.square;
    if (t.wins >= VAL[t.victim]) return t.san + " wins the " + NAME[t.victim] + " on " + t.square;
    if (t.wins === VAL[t.victim] - VAL[t.piece]) return t.san + " wins the " + NAME[t.victim] + " on " + t.square + " for a " + NAME[t.piece];
    return t.san + " wins " + points(t.wins) + " on " + t.square;
  }
  /* Is this threat still on after the player's move? `fenAfter` has the opponent to move. */
  function threatRemains(fenAfter, t) {
    var b = board(fenAfter), m = b && findMove(b, t.uci);
    if (!m) return false;
    if (t.mate) { push(b, m); var mate = b.in_checkmate(); b.undo(); return mate; }
    return isCapture(m) && see(b, m) >= 2;
  }

  /* -------------------------------------------------------------- game level */
  function terminalEval(ch) {
    if (ch.in_checkmate()) return { cp: null, mate: ch.turn() === "b" ? 1 : -1, pv: [] };
    if (ch.in_stalemate() || ch.insufficient_material()) return { cp: 0, mate: null, pv: [] };
    return null;
  }
  function resultFor(result, color) {
    if (result === "1/2-1/2") return "draw";
    if (result === "1-0") return color === "w" ? "win" : "loss";
    if (result === "0-1") return color === "b" ? "win" : "loss";
    return "unknown";
  }
  function openingReview(pg, color, wins) {
    var ch = board(pg.startFen), standard = pg.startFen === START_FEN;
    var home = (color === "w" ? ["b1", "g1", "c1", "f1"] : ["b8", "g8", "c8", "f8"]);
    var castled = null, queenFirst = null, repeats = [], pawnMoves = 0, developed = null, movedFromHome = {}, movedSquares = {}, own = 0;
    var opp = color === "w" ? "b" : "w";
    pg.ucis.forEach(function (uci) {
      var m = findMove(ch, uci);
      if (!m) return;
      if (ch.turn() === color) {
        own++;
        if ((m.flags.indexOf("k") >= 0 || m.flags.indexOf("q") >= 0) && castled == null) castled = own;
        if (own <= 10) {
          if (m.piece === "p") pawnMoves++;
          if (m.piece === "q" && queenFirst == null && !isCapture(m)) queenFirst = own;
          if ("nbq".indexOf(m.piece) >= 0 && movedSquares[m.from] && !isCapture(m) && attackers(grid(ch), opp, sqIdx(m.from)).length === 0) repeats.push(own);
        }
        if (m.piece !== "p") { delete movedSquares[m.from]; movedSquares[m.to] = 1; }
        if (home.indexOf(m.from) >= 0) movedFromHome[m.from] = 1;
        push(ch, m);
        if (own === 10) developed = home.filter(function (sq) { var p = ch.get(sq); return movedFromHome[sq] || !p || p.color !== color; }).length;
      } else { delete movedSquares[m.to]; push(ch, m); }
    });
    var issues = [];
    if (standard && own >= 10) {
      if (castled == null && own >= 15) issues.push("never_castled");
      else if (castled != null && castled > 12) issues.push("late_castling");
      if (queenFirst != null && queenFirst <= 5) issues.push("early_queen");
      if (repeats.length >= 2) issues.push("moved_piece_twice");
      if (developed != null && developed <= 2) issues.push("slow_development");
      if (pawnMoves >= 6) issues.push("too_many_pawn_moves");
    }
    return { castled_move: castled, queen_first_move: queenFirst, repeat_moves: repeats, pawn_moves_first_10: pawnMoves, minors_developed_by_10: developed, win_after_move_10: wins.length ? round1(wins[Math.min(wins.length - 1, 20)]) : null, issues: issues };
  }

  /* Full review of one game from `color`'s side. opts: {depth, themes, onProgress(done,total)} */
  async function analyseGame(pg, color, engine, opts) {
    var depth = opts.depth || 14, themes = opts.themes, progress = opts.onProgress || function () {};
    var fens = [pg.startFen], ch = board(pg.startFen), i;
    for (i = 0; i < pg.ucis.length; i++) { push(ch, findMove(ch, pg.ucis[i])); fens.push(ch.fen()); }
    var finalCh = ch, n = pg.ucis.length, total = fens.length;
    async function evaluate(fen, d, multipv) {
      var b = board(fen), term = terminalEval(b);
      if (term) return [term];
      var res = await engine.analyse(fen, d, multipv || 1);
      return res && res.length ? res : [{ cp: 0, mate: null, pv: [] }];
    }
    var evals = [];
    for (i = 0; i < fens.length; i++) { evals.push((await evaluate(fens[i], depth, 1))[0]); progress(i + 1, total, "Evaluating positions"); }

    var tc = pg.tc, winsPlayer = evals.map(function (ev) { return winFor(ev, color); });
    var plies = [], errors = [], threats = [], phaseRank = 0;
    /* After the first correct move of a drill: further moves worth asking for, while one move is clearly best. */
    async function followSteps(fen, pv, mover) {
      var steps = [], b = board(fen), idx = 0;
      while (steps.length < 2) {
        var m1 = pv[idx] && findMove(b, pv[idx]);
        if (!m1) break;
        push(b, m1);
        var m2 = pv[idx + 1] && findMove(b, pv[idx + 1]);
        if (!m2) break;
        push(b, m2);
        idx += 2;
        if (b.game_over() || !pv[idx] || legal(b).length < 2) break;
        var stepFen = b.fen(), multi = await evaluate(stepFen, depth, 3), acc = solutions(multi, mover);
        var bestMate = mateFor(multi[0], mover), mating = bestMate != null && bestMate > 0 && bestMate <= 5;
        var gap = winFor(multi[0], mover) - winFor(multi[multi.length - 1], mover);
        if (acc.indexOf(pv[idx]) < 0) break;                      // the line and the fresh search disagree
        if (!mating && (acc.length >= multi.length || gap < 8)) break; // several moves equally good: nothing to find
        var sb = board(stepFen);
        steps.push({ reply: pv[idx - 1], fen: stepFen, accept: acc, accept_san: acc.map(function (u) { var m = findMove(sb, u); return m ? m.san : null; }).filter(Boolean) });
      }
      return steps;
    }
    for (i = 0; i < n; i++) {
      var fenB = fens[i], fenA = fens[i + 1], before = board(fenB), mover = turnOf(fenB), isPlayer = mover === color;
      var evB = evals[i], evA = evals[i + 1], uci = pg.ucis[i], san = pg.sans[i];
      var winBest = winFor(evB, mover), winPlayed = winFor(evA, mover), sameAsBest = evB.pv[0] === uci;
      var winLoss = sameAsBest ? 0 : Math.max(0, winBest - winPlayed);
      var cpLoss = sameAsBest ? 0 : Math.max(0, clampCp(cpFor(evB, mover)) - clampCp(cpFor(evA, mover)));
      var mateB = mateFor(evB, mover), mateA = mateFor(evA, mover);
      var missedMate = !sameAsBest && mateB != null && mateB > 0 && mateB <= 5 && !(mateA != null && mateA > 0);
      var clock = pg.clocks[i] == null ? null : pg.clocks[i], spent = null;
      if (clock != null && tc.base != null) {
        var prev = i >= 2 ? pg.clocks[i - 2] : tc.base;
        if (prev != null) spent = round1(Math.max(0, prev - clock + tc.increment));
      }
      phaseRank = Math.max(phaseRank, PHASES.indexOf(phaseOf(before)));
      var phase = PHASES[phaseRank], moveNo = moveNoOf(fenB);
      var grade = (function (mn, cl) { return function (l) { return mn <= OPENING_TOLERANCE_MOVES && cl < 100 ? null : classify(l); }; })(moveNo, cpLoss);
      var bestEv = evB, multi = null, klass = grade(winLoss);
      if (isPlayer && (klass || missedMate) && !before.game_over()) {
        multi = await evaluate(fenB, depth, 3);
        bestEv = multi[0];
        var found = false;
        for (var q = 0; q < multi.length; q++) if (multi[q].pv[0] === uci) { winLoss = Math.min(winLoss, Math.max(0, winFor(bestEv, mover) - winFor(multi[q], mover))); found = true; break; }
        if (!found && klass) winLoss = Math.min(winLoss, Math.max(0, winFor(bestEv, mover) - winPlayed));
        klass = grade(winLoss);
        var mb = mateFor(bestEv, mover);
        missedMate = missedMate && mb != null && mb > 0 && mb <= 5;
      }
      var bestUci = bestEv.pv[0] || null, bestMove = bestUci ? findMove(before, bestUci) : null;
      var ply = { ply: i + 1, move_no: moveNo, side: mover, is_player: isPlayer, san: san, uci: uci, label: moveLabel(fenB, san), fen: fenA, eval: evalText(evA), cp: clampCp(cpFor(evA, "w")), win: round1(winFor(evA, "w")), best_san: bestMove ? bestMove.san : null, best_uci: bestMove ? bestUci : null, "class": klass, win_loss: round1(winLoss), cp_loss: cpLoss, accuracy: round1(moveAccuracy(winLoss)), clock: clock, spent: spent, phase: phase };
      plies.push(ply);

      // Threat drill material: did the opponent's last move create a concrete threat here?
      if (isPlayer && i >= 1 && !before.in_check()) {
        var thr = findThreats(fenB, fens[i - 1]);
        if (thr.length) {
          var passed = passTurn(before), passEv = (await evaluate(passed.fen(), Math.max(8, depth - 4), 1))[0], free = passEv.pv[0] || null;
          // "The threat" is the one move the engine would play if the player did nothing, and only when it is
          // among the captures and mates found on the board. Another capture that looks the same by the count on
          // one square (two men can take the knight) is not stored as an answer: one of them may lose the queen,
          // and nothing has searched it.
          var hit = thr.filter(function (t) { return t.uci === free; })[0] || null;
          if (hit && !hit.mate) {
            // The count on one square says what the capture wins; the engine's own line has to bear it out (the
            // bishop is taken, and a check wins the knight back). Where the line settles on less, that is what
            // is said, and under two points it is no threat worth a drill. Where the line never settles, "wins"
            // is kept only if the last place a count can stop, the reply included, shows at least as much;
            // otherwise the drill says what is taken, no more.
            var them = mover === "w" ? "b" : "w", kept = settle(passed.fen(), passEv.pv, them), say = null, wins = hit.wins;
            if (kept.quiet && kept.plies >= 2) { if (kept.mat < hit.wins) { say = kept.mat >= 2 ? "ahead" : "drop"; wins = kept.mat; } }
            else {
              var stops = closedCounts(passed.fen(), passEv.pv, them, 10), lastStop = stops[stops.length - 1];
              if (!lastStop || lastStop[0] < 2 || lastStop[1] < hit.wins) say = "takes";
            }
            hit = say === "drop" ? null : { uci: hit.uci, san: hit.san, mate: false, wins: wins, victim: hit.victim, piece: hit.piece, square: hit.square, say: say };
          }
          if (hit && winFor(bestEv, mover) - winFor(passEv, mover) >= 8) {
            // dealt: threat gone and the move was fine; dealt_but_error: gone, but the move lost ground anyway;
            // allowed_ok: still there, yet the move was fine (something stronger); allowed_slip: still there and
            // the move gave up a little (an inaccuracy); missed: still there and it cost.
            var remains = threatRemains(fenA, hit);
            var outcome = remains ? (MAJOR[klass] ? "missed" : klass === "inaccuracy" ? "allowed_slip" : "allowed_ok") : (MAJOR[klass] ? "dealt_but_error" : "dealt");
            threats.push({ ply: i + 1, fen: fenB, last_move: pg.ucis[i - 1], last_san: pg.sans[i - 1], last_label: moveLabel(fens[i - 1], pg.sans[i - 1]),
              accept: [hit.uci], threat_san: hit.san, mate: hit.mate, wins: hit.wins,
              text: threatText(hit), played_san: san, played_label: ply.label, best_san: ply.best_san, outcome: outcome });
            threats[threats.length - 1].handled = outcome !== "missed";
          }
        }
      }
      if (!(isPlayer && multi && (klass || missedMate))) continue;

      var threatUci = null, threatReal = false, nb = MAJOR[klass] ? passTurn(before) : null;
      if (nb && !nb.game_over()) {
        var nullEv = (await evaluate(nb.fen(), Math.max(8, depth - 4), 1))[0];
        threatUci = nullEv.pv[0] || null;
        threatReal = winFor(bestEv, mover) - winFor(nullEv, mover) >= 10;
      }
      var oppErred = i >= 1 && !!MAJOR[plies[i - 1]["class"]];
      var wPrev = i >= 1 ? winsPlayer[i - 1] : winsPlayer[0];
      var detail = describe(fenB, fenA, uci, san, bestEv, evA, threatUci, threatReal, oppErred, winPlayed >= wPrev - 5, themes);
      var flags = detail.flags;
      if (spent != null && tc.base) {
        if (clock != null && clock < Math.max(30, 0.1 * tc.base)) flags.push("time_trouble");
        else if (spent <= Math.max(2, 0.01 * tc.base) && moveNo > 6) flags.push("too_fast");
        else if (spent >= Math.max(30, 0.1 * tc.base)) flags.push("long_think");
      }
      var wBefore = winFor(bestEv, mover);
      if (wBefore >= 80) flags.push("while_winning"); else if (wBefore <= 20) flags.push("while_losing");
      var sols = solutions(multi, mover);
      var err = { ply: i + 1, move_no: moveNo, label: ply.label, phase: phase, "class": klass || "missed_mate", fen: fenB, last_move: i >= 1 ? pg.ucis[i - 1] : null, played_san: san, played_uci: uci, best_san: ply.best_san, best_uci: ply.best_uci, solutions: sols, solutions_san: sols.map(function (u) { var m = findMove(before, u); return m ? m.san : null; }).filter(Boolean), best_line_uci: bestEv.pv.slice(0, 8), best_line_san: sanList(fenB, bestEv.pv), win_before: round1(wBefore), win_after: round1(winPlayed), win_loss: round1(winLoss), eval_before: evalTextFor(bestEv, mover), eval_after: evalTextFor(evA, mover), clock: clock, spent: spent };
      Object.keys(detail).forEach(function (k) { err[k] = detail[k]; });
      err.follow = (MAJOR[klass] || missedMate) && sols.indexOf(bestEv.pv[0]) >= 0 ? await followSteps(fenB, bestEv.pv, mover) : [];
      errors.push(err);
      progress(total, total, "Classifying your mistakes");
    }

    function sideSummary(player) {
      var mine = plies.filter(function (p) { return p.is_player === player; });
      var s = { moves: mine.length, accuracy: gameAccuracy(mine.map(function (p) { return p.accuracy; })), acpl: mine.length ? round1(mean(mine.map(function (p) { return p.cp_loss; }))) : null, by_phase: {} };
      ["blunder", "mistake", "inaccuracy"].forEach(function (k) { s[k] = mine.filter(function (p) { return p["class"] === k; }).length; });
      PHASES.forEach(function (ph) {
        var sub = mine.filter(function (p) { return p.phase === ph; });
        if (sub.length) s.by_phase[ph] = { moves: sub.length, accuracy: gameAccuracy(sub.map(function (p) { return p.accuracy; })), errors: sub.filter(function (p) { return MAJOR[p["class"]]; }).length, win_lost: round1(sub.reduce(function (a, p) { return a + p.win_loss; }, 0)) };
      });
      return s;
    }
    var result = resultFor(pg.headers.Result || "*", color), term = termination(pg.headers, finalCh);
    function pairs(test) { for (var k = 0; k + 1 < winsPlayer.length; k++) if (test(winsPlayer[k]) && test(winsPlayer[k + 1])) return true; return false; }
    var wasWinning = pairs(function (w) { return w >= 80; }), wasLosing = pairs(function (w) { return w <= 20; });
    var last = winsPlayer[winsPlayer.length - 1];
    var story = { max_win: round1(Math.max.apply(null, winsPlayer)), min_win: round1(Math.min.apply(null, winsPlayer)), final_win: round1(last), was_winning: wasWinning, was_losing: wasLosing, threw_win: wasWinning && (result === "loss" || result === "draw"), comeback: wasLosing && result === "win", lost_on_time_ahead: result === "loss" && term === "time" && last >= 65 };

    var playerPlies = plies.filter(function (p) { return p.is_player; });
    var spentAll = playerPlies.map(function (p) { return p.spent; }).filter(function (x) { return x != null; }), timeInfo = null;
    if (spentAll.length && tc.base) {
      var big = errors.filter(function (e) { return MAJOR[e["class"]]; });
      var bigSpent = big.map(function (e) { return e.spent; }).filter(function (x) { return x != null; });
      var lastClock = null;
      for (i = playerPlies.length - 1; i >= 0; i--) if (playerPlies[i].clock != null) { lastClock = playerPlies[i].clock; break; }
      timeInfo = { avg_spent: round1(mean(spentAll)), avg_spent_on_errors: bigSpent.length ? round1(mean(bigSpent)) : null, clock_left: lastClock, clock_left_pct: lastClock != null ? round1(100 * lastClock / tc.base) : null,
        moves_in_time_trouble: playerPlies.filter(function (p) { return p.clock != null && p.clock < Math.max(30, 0.1 * tc.base); }).length,
        fast_errors: big.filter(function (e) { return e.flags.indexOf("too_fast") >= 0; }).length, time_trouble_errors: big.filter(function (e) { return e.flags.indexOf("time_trouble") >= 0; }).length };
    }
    var name = openingName(pg.headers, pg.sans);
    function rating(key) { var v = parseInt(pg.headers[key], 10); return isNaN(v) ? null : v; }
    // The link becomes something to click on: only a web address is kept, whatever the header says.
    var link = webLink(pg.headers.Link) || webLink(pg.headers.Site);
    return {
      id: gameId(pg), v: ANALYSIS_VERSION, source: "app", analysed_at: new Date().toISOString(), engine: engine.name || "Stockfish (browser)", depth: depth,
      white: pg.white, black: pg.black, player: color === "w" ? "white" : "black", player_name: color === "w" ? pg.white : pg.black, opponent_name: color === "w" ? pg.black : pg.white,
      player_rating: rating(color === "w" ? "WhiteElo" : "BlackElo"), opponent_rating: rating(color === "w" ? "BlackElo" : "WhiteElo"),
      date: gameDate(pg.headers), link: link, time_control: { raw: tc.raw, base: tc.base, increment: tc.increment, category: siteCategory(tc.category, fromChessCom(pg.headers)) },
      eco: pg.headers.ECO || null, opening: name, opening_family: openingFamily(name), result: result, termination: term, moves: Math.floor((n + 1) / 2), start_fen: pg.startFen,
      player_summary: sideSummary(true), opponent_summary: sideSummary(false), story: story, opening_review: openingReview(pg, color, winsPlayer), time: timeInfo, errors: errors, threats: threats, plies: plies, coach_notes: "", pgn: pg.pgn
    };
  }

  /* ------------------------------------------------- lessons, profile, puzzles */
  function fmtClock(s) { if (s == null) return "-"; s = Math.floor(s); return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2); }
  function headline(g) {
    var you = g.player_name + " (" + g.player.charAt(0).toUpperCase() + g.player.slice(1) + (g.player_rating ? ", " + g.player_rating + ")" : ")");
    var opp = g.opponent_name + (g.opponent_rating ? " (" + g.opponent_rating + ")" : "");
    var res = { win: "Win", loss: "Loss", draw: "Draw" }[g.result] || "Result unknown";
    return you + " vs " + opp + ": " + res + (g.termination && g.termination !== "unknown" ? " by " + g.termination : "");
  }
  function gameLessons(g, S) {
    var lessons = [], big = g.errors.filter(function (e) { return MAJOR[e["class"]]; }), cost = {};
    big.forEach(function (e) { cost[e.theme] = (cost[e.theme] || 0) + e.win_loss; });
    Object.keys(cost).sort(function (a, b) { return cost[b] - cost[a]; }).slice(0, 2).forEach(function (theme) {
      var mine = big.filter(function (e) { return e.theme === theme; }), info = S.themes[theme];
      lessons.push("**" + info.label + "** (" + mine.length + "x: " + mine.map(function (e) { return e.label; }).join(", ") + "; " + Math.round(cost[theme]) + "% win chance). " + info.habit);
    });
    var threat = big.filter(function (e) { return e.flags.indexOf("missed_threat") >= 0; });
    if (threat.length >= 2) lessons.push("**" + threat.length + " of your " + big.length + " big errors ignored a threat that was already on the board.** After each opponent move, find what it attacks before thinking about your own plan.");
    var t = g.time;
    if (t && big.length) {
      if (t.fast_errors >= 2 || (t.fast_errors && t.fast_errors * 2 >= big.length)) lessons.push("**" + t.fast_errors + " big error" + (t.fast_errors === 1 ? " was" : "s were") + " played almost instantly.** You finished with " + fmtClock(t.clock_left) + " unused. Spend it on a blunder check.");
      else if (t.time_trouble_errors >= 2) lessons.push("**" + t.time_trouble_errors + " big errors came in time trouble.** Move faster in the opening and on forced recaptures so you have time when it matters.");
    }
    if (g.story.threw_win) lessons.push("**You were clearly winning (peak " + Math.round(g.story.max_win) + "%) and did not win.** When ahead: trade pieces (not pawns), remove counterplay first, and keep doing blunder checks.");
    g.opening_review.issues.forEach(function (i) { if (lessons.length < 4) lessons.push("**Opening:** " + S.opening_issues[i]); });
    return lessons.slice(0, 4);
  }
  function slimGame(g, S) {
    return {
      id: g.id, date: g.date, headline: headline(g), player: g.player, white: g.white, black: g.black, opponent: g.opponent_name, opponent_rating: g.opponent_rating, player_rating: g.player_rating,
      result: g.result, termination: g.termination, opening: g.opening, tc: catOf(g), moves: g.moves, link: g.link, start: g.start_fen.split(" ")[0], start_turn: g.start_fen.split(" ")[1] === "b" ? "b" : "w", start_no: parseInt(g.start_fen.split(" ")[5], 10) || 1, source: g.source || "repo",
      you: { accuracy: g.player_summary.accuracy, blunder: g.player_summary.blunder, mistake: g.player_summary.mistake, inaccuracy: g.player_summary.inaccuracy },
      opp: { accuracy: g.opponent_summary.accuracy, blunder: g.opponent_summary.blunder, mistake: g.opponent_summary.mistake, inaccuracy: g.opponent_summary.inaccuracy },
      story: g.story, time: g.time, lessons: gameLessons(g, S), opening_issues: g.opening_review.issues.map(function (i) { return S.opening_issues[i]; }), notes: g.coach_notes || "",
      plies: g.plies.map(function (p) { return [p.san, p.fen.split(" ")[0], p.win, p["class"] || "", p.is_player ? 1 : 0, p.best_san || "", p.uci, p.eval]; }),
      errors: g.errors.map(function (e) { return { ply: e.ply, label: e.label, "class": e["class"], theme: e.theme, explanation: e.explanation, best: e.best_san, line: e.best_line, loss: e.win_loss, flags: e.flags.map(function (f) { return S.flags[f]; }).filter(Boolean), spent: e.spent }; })
    };
  }
  /* A stored game the views can show. A record that is cut off or of a shape no version of the app wrote is left out,
   * so that one damaged game cannot take the whole page down. */
  function usableGame(g) {
    var rec = function (x) { return !!x && typeof x === "object" && !Array.isArray(x); }, str = function (x) { return typeof x === "string"; };
    if (!(rec(g) && str(g.id) && Array.isArray(g.plies) && Array.isArray(g.errors) && rec(g.time_control) && rec(g.player_summary) && rec(g.opponent_summary) && rec(g.story) &&
      rec(g.opening_review) && Array.isArray(g.opening_review.issues) && str(g.start_fen) && (g.player === "white" || g.player === "black"))) return false;
    if (!rec(g.player_summary.by_phase) || !rec(g.opponent_summary.by_phase) || (g.threats != null && !Array.isArray(g.threats))) return false;
    // One entry of the wrong shape inside a list stops the page as surely as a missing list does. Every version of
    // the app wrote these fields, so a record without them was damaged on the way, not written by an older version.
    return g.plies.every(function (p) { return rec(p) && typeof p.ply === "number" && str(p.san) && str(p.uci) && str(p.fen); }) &&
      g.errors.every(function (e) { return rec(e) && typeof e.ply === "number" && str(e["class"]) && str(e.fen) && Array.isArray(e.flags) && Array.isArray(e.solutions); }) &&
      (g.threats || []).every(function (t) { return rec(t) && typeof t.ply === "number" && str(t.fen) && Array.isArray(t.accept); });
  }
  /* When a game was played, from its own record (UTCDate and UTCTime, else the end stamp chess.com writes): "" when it does not say. */
  function playedAt(g) {
    var pgn = g.pgn || "", d = /\[UTCDate\s+"(\d{4})\.(\d{2})\.(\d{2})"\]/.exec(pgn), t = /\[UTCTime\s+"(\d{1,2}):(\d{2}):(\d{2})"\]/.exec(pgn);
    if (!d || !t) { d = /\[EndDate\s+"(\d{4})\.(\d{2})\.(\d{2})"\]/.exec(pgn); t = /\[EndTime\s+"(\d{1,2}):(\d{2}):(\d{2})/.exec(pgn); }
    return d && t ? d[1] + "-" + d[2] + "-" + d[3] + "T" + ("0" + t[1]).slice(-2) + ":" + t[2] + ":" + t[3] : "";
  }
  /* Oldest first. Games of one day go by the time they were played, not by when they were analysed:
   * an import hands over the newest game first, and the latest rating must come from the last game played. */
  function sortGames(games) {
    var keyed = games.map(function (g) { var at = playedAt(g); return { g: g, k: (g.date || (at ? at.slice(0, 10) : "")) + "|" + (at || "~") + "|" + (g.analysed_at || "") + "|" + g.id }; });
    keyed.sort(function (a, b) { return a.k < b.k ? -1 : a.k > b.k ? 1 : 0; });
    return keyed.map(function (x) { return x.g; });
  }
  function scorePct(gs) { return round1(100 * mean(gs.map(function (g) { return g.result === "win" ? 1 : g.result === "draw" ? 0.5 : 0; }))); }
  /* Rating points for one time control: ratings in the PGNs plus ones the player typed in. */
  function ratingPoints(cfg, games, category) {
    var pts = [];
    games.forEach(function (g) { if (g.player_rating && catOf(g) === category) pts.push({ date: g.date || "", rating: g.player_rating, source: "game" }); });
    (Array.isArray(cfg.ratings) ? cfg.ratings : []).forEach(function (r) { if (r && r.category === category && r.rating) pts.push({ date: r.date || "", rating: r.rating, source: "manual" }); });
    return pts.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.source === b.source ? 0 : a.source === "game" ? -1 : 1); });
  }
  function buildGoal(cfg, games, today) {
    // Days left are whole calendar days from the player's own date: counted from the clock they dropped by one in the afternoon.
    var d0 = new Date(cfg.start_date + "T00:00:00Z"), d1 = new Date(cfg.target_date + "T00:00:00Z"), now = today || new Date();
    var frac = Math.min(1, Math.max(0, (now - d0) / Math.max(1, d1 - d0)));
    var expected = Math.round(cfg.start_rating + frac * (cfg.target_rating - cfg.start_rating));
    var category = cfg.goal_category || "rapid", pts = ratingPoints(cfg, games, category), current = pts.length ? pts[pts.length - 1].rating : null;
    return { category: category, start_rating: cfg.start_rating, target_rating: cfg.target_rating, start_date: cfg.start_date, target_date: cfg.target_date, days_left: Math.max(0, Math.round((d1 - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5)), expected_today: expected, current_rating: current, rating_history: pts, on_track: current != null ? current >= expected - 15 : null, points_to_go: current != null ? cfg.target_rating - current : cfg.target_rating - cfg.start_rating };
  }
  function buildProfile(games, cfg, S, today) {
    games = sortGames(games);
    var n = games.length, prof = { games: n, goal: buildGoal(cfg, games, today), focus: [] };
    if (!n) return prof;
    var RECENT = 10, recent = games.slice(-RECENT), earlier = games.slice(0, Math.max(0, n - RECENT)).slice(-RECENT);
    prof.record = { win: 0, draw: 0, loss: 0 };
    games.forEach(function (g) { if (prof.record[g.result] != null) prof.record[g.result]++; });
    function block(gs) {
      if (!gs.length) return null;
      return { games: gs.length, accuracy: avg(gs.map(function (g) { return g.player_summary.accuracy; })), acpl: avg(gs.map(function (g) { return g.player_summary.acpl; })), blunders_per_game: Math.round(100 * mean(gs.map(function (g) { return g.player_summary.blunder; }))) / 100, mistakes_per_game: Math.round(100 * mean(gs.map(function (g) { return g.player_summary.mistake; }))) / 100, score_pct: scorePct(gs) };
    }
    prof.overall = block(games); prof.recent = block(recent); prof.earlier = block(earlier);
    prof.trend = games.map(function (g) { return { id: g.id, date: g.date, rating: g.player_rating, accuracy: g.player_summary.accuracy, blunders: g.player_summary.blunder, mistakes: g.player_summary.mistake, result: g.result, color: g.player, opponent: g.opponent_name, opponent_rating: g.opponent_rating, opening: g.opening, moves: g.moves, category: catOf(g) }; });

    var themes = {}, flagCounts = {}, totalBig = 0, totalLost = 0;
    games.forEach(function (g, gi) {
      var isRecent = gi >= n - RECENT;
      g.errors.forEach(function (e) {
        if (!MAJOR[e["class"]] && e["class"] !== "missed_mate") return;
        var t = themes[e.theme] || (themes[e.theme] = { theme: e.theme, count: 0, win_lost: 0, recent_count: 0, recent_lost: 0, games: {}, motifs: {}, examples: [] });
        t.count++; t.win_lost += e.win_loss; t.games[g.id] = 1;
        if (isRecent) { t.recent_count++; t.recent_lost += e.win_loss; }
        if (e.motif) t.motifs[e.motif] = (t.motifs[e.motif] || 0) + 1;
        t.examples.push({ game: g.id, label: e.label, win_loss: e.win_loss, date: g.date });
        totalBig++; totalLost += e.win_loss;
        e.flags.forEach(function (f) { flagCounts[f] = (flagCounts[f] || 0) + 1; });
      });
    });
    prof.themes = Object.keys(themes).map(function (k) {
      var t = themes[k], info = S.themes[k];
      return { theme: k, label: info.label, "short": info["short"], group: info.group, count: t.count, per_game: Math.round(100 * t.count / n) / 100, win_lost: round1(t.win_lost), share: totalLost ? round1(100 * t.win_lost / totalLost) : 0, games: Object.keys(t.games).length, recent_count: t.recent_count, recent_lost: round1(t.recent_lost), motifs: t.motifs, examples: t.examples.slice(-5) };
    }).sort(function (a, b) { return b.win_lost - a.win_lost; });
    prof.big_errors = totalBig;
    var groups = {};
    prof.themes.forEach(function (r) { groups[r.group] = (groups[r.group] || 0) + r.win_lost; });
    prof.groups = Object.keys(groups).sort(function (a, b) { return groups[b] - groups[a]; }).map(function (k) { return { group: k, label: S.groups[k], win_lost: round1(groups[k]), share: totalLost ? round1(100 * groups[k] / totalLost) : 0 }; });
    prof.flags = Object.keys(flagCounts).filter(function (f) { return S.flags[f]; }).sort(function (a, b) { return flagCounts[b] - flagCounts[a]; }).map(function (f) { return { flag: f, label: S.flags[f], count: flagCounts[f], share: totalBig ? round1(100 * flagCounts[f] / totalBig) : 0 }; });

    prof.phases = {};
    PHASES.forEach(function (ph) {
      var rows = games.map(function (g) { return g.player_summary.by_phase[ph]; }).filter(Boolean);
      if (!rows.length) return;
      var moves = rows.reduce(function (a, r) { return a + r.moves; }, 0), errs = rows.reduce(function (a, r) { return a + r.errors; }, 0);
      prof.phases[ph] = { games: rows.length, moves: moves, accuracy: round1(rows.reduce(function (a, r) { return a + r.accuracy * r.moves; }, 0) / moves), errors: errs, errors_per_100_moves: round1(100 * errs / moves), win_lost: round1(rows.reduce(function (a, r) { return a + r.win_lost; }, 0)) };
    });
    var cats = {};
    games.forEach(function (g) { var c = catOf(g); (cats[c] = cats[c] || []).push(g); });
    prof.by_category = Object.keys(cats).map(function (c) {
      var b = block(cats[c]), pts = ratingPoints(cfg, games, c);
      b.category = c; b.rating = pts.length ? pts[pts.length - 1].rating : null;
      b.clock_left_pct = avg(cats[c].map(function (g) { return g.time ? g.time.clock_left_pct : null; }));
      return b;
    }).sort(function (a, b) { return b.games - a.games; });
    prof.by_color = {};
    ["white", "black"].forEach(function (c) { var gs = games.filter(function (g) { return g.player === c; }); if (gs.length) prof.by_color[c] = block(gs); });
    var op = {};
    games.forEach(function (g) { var k = g.player + "|" + g.opening_family; (op[k] = op[k] || []).push(g); });
    prof.openings = Object.keys(op).map(function (k) { var gs = op[k]; return { color: gs[0].player, opening: gs[0].opening_family, games: gs.length, score_pct: scorePct(gs), accuracy: avg(gs.map(function (g) { return g.player_summary.accuracy; })), win_after_move_10: avg(gs.map(function (g) { return g.opening_review.win_after_move_10; })) }; }).sort(function (a, b) { return b.games - a.games; });
    var issues = {};
    games.forEach(function (g) { g.opening_review.issues.forEach(function (i) { issues[i] = (issues[i] || 0) + 1; }); });
    prof.opening_issues = Object.keys(issues).sort(function (a, b) { return issues[b] - issues[a]; }).map(function (i) { return { issue: i, label: S.opening_issues[i], games: issues[i], share: round1(100 * issues[i] / n) }; });
    var timed = games.filter(function (g) { return g.time; });
    if (timed.length) {
      prof.time = { games: timed.length, avg_clock_left_pct: avg(timed.map(function (g) { return g.time.clock_left_pct; })), avg_spent: avg(timed.map(function (g) { return g.time.avg_spent; })), avg_spent_on_errors: avg(timed.map(function (g) { return g.time.avg_spent_on_errors; })),
        fast_errors: timed.reduce(function (a, g) { return a + g.time.fast_errors; }, 0), time_trouble_errors: timed.reduce(function (a, g) { return a + g.time.time_trouble_errors; }, 0),
        big_errors: timed.reduce(function (a, g) { return a + g.errors.filter(function (e) { return MAJOR[e["class"]]; }).length; }, 0), losses_on_time: timed.filter(function (g) { return g.result === "loss" && g.termination === "time"; }).length };
    }
    var winning = games.filter(function (g) { return g.story.was_winning; });
    prof.conversion = { winning_positions: winning.length, converted: winning.filter(function (g) { return g.result === "win"; }).length, thrown: winning.filter(function (g) { return g.story.threw_win; }).length, comebacks: games.filter(function (g) { return g.story.comeback; }).length };
    prof.focus = pickFocus(prof, S);
    return prof;
  }
  function pickFocus(prof, S) {
    var scored = (prof.themes || []).slice().sort(function (a, b) { return (b.recent_lost * 2 + b.win_lost) - (a.recent_lost * 2 + a.win_lost); });
    var tactical = scored.filter(function (r) { return r.group !== "strategy"; });
    var focus = (tactical.length ? tactical : scored).slice(0, 2).map(function (r) {
      var info = S.themes[r.theme];
      return { kind: "theme", key: r.theme, title: info.label, why: r.count + " big error" + (r.count === 1 ? "" : "s") + " across " + r.games + " game" + (r.games === 1 ? "" : "s") + ", " + r.share + "% of all the win chance you gave away.", habit: info.habit, drill: info.drill, puzzles: info.puzzles };
    });
    var flags = {};
    (prof.flags || []).forEach(function (f) { flags[f.flag] = f; });
    var t = prof.time, conv = prof.conversion || {};
    if (flags.missed_threat && flags.missed_threat.share >= 30 && !focus.some(function (f) { return f.key === "hung_piece_ignored"; })) {
      focus.push({ kind: "habit", key: "missed_threat", title: "Opponent's threats", why: flags.missed_threat.share + "% of your big errors ignored a threat that was already there.", habit: "Before looking at your own ideas, say what the opponent's last move attacks or prepares.", drill: "In your next games, physically pause for 3 seconds after each opponent move.", puzzles: S.themes.hung_piece_ignored.puzzles });
    } else if (t && t.big_errors && t.fast_errors / t.big_errors >= 0.3) {
      focus.push({ kind: "habit", key: "too_fast", title: "Slow down on critical moves", why: t.fast_errors + " of " + t.big_errors + " big errors were played almost instantly, and you finish games with " + t.avg_clock_left_pct + "% of your clock unused on average.", habit: "Any move that captures, checks, or leaves a piece en prise gets a 10-second blunder check.", drill: "Play 15|10 rapid this week and aim to use at least 70% of your clock.", puzzles: [] });
    }
    if (focus.length < 3 && conv.winning_positions >= 4 && conv.thrown / conv.winning_positions >= 0.3) {
      focus.push({ kind: "habit", key: "conversion", title: "Converting winning positions", why: "You had a clearly winning position in " + conv.winning_positions + " games and failed to win " + conv.thrown + " of them.", habit: "When ahead: trade pieces, keep your king safe, stop counterplay before attacking.", drill: "Play out winning positions from your own games against the engine until you win 3 in a row.", puzzles: ["https://lichess.org/training/endgame"] });
    }
    return focus.slice(0, 3);
  }
  function legalUcis(fen) { var ch = board(fen); return ch ? legal(ch).map(uciOf) : []; }
  /* The drills made from one game. */
  function gamePuzzles(g, S) {
    var out = [];
      g.errors.forEach(function (e) {
        if (!MAJOR[e["class"]] && e["class"] !== "missed_mate") return;
        if (!e.solutions.length || e.solutions.indexOf(e.played_uci) >= 0) return;
        if (e.win_before < 20) return;
        if (e.win_after >= 88 && e.theme !== "missed_mate") return;
        var info = S.themes[e.theme], ch = board(e.fen);
        if (!ch) return;
        var prompt = info.group === "vision" ? "You missed a chance here. Find the strongest move." : e.theme === "positional" ? "Your move here cost you. Find a better one." : "Your move here lost material or worse. Find the safe, strong move.";
        out.push({ id: g.id + "-" + e.ply, kind: "move", game: g.id, date: g.date, opponent: g.opponent_name, label: e.label, fen: e.fen, placement: e.fen.split(" ")[0], side: turnOf(e.fen), move_side: turnOf(e.fen), last_move: e.last_move, played_san: e.played_san, played_uci: e.played_uci, solutions: e.solutions, solutions_san: e.solutions_san, best_san: e.best_san, line_san: e.best_line_san, line_uci: e.best_line_uci, theme: e.theme, theme_label: info["short"], "class": e["class"], win_loss: e.win_loss, prompt: prompt, explanation: e.explanation, legal: legal(ch).map(uciOf),
          follow: (e.follow || []).map(function (st) { return { reply: st.reply, accept: st.accept, accept_san: st.accept_san, legal: legalUcis(st.fen) }; }) });
      });
      /* "What is the threat?": the player clicks the move the opponent wants to play next. */
      // The six biggest, the ones the player missed first. The check for an older threat costs a search of the
      // board, so it is made in that order and only until six have passed.
      var kept = [];
      (g.threats || []).slice().sort(function (a, b) { return (b.mate ? 100 : b.wins) - (a.mate ? 100 : a.wins) || (a.handled ? 1 : 0) - (b.handled ? 1 : 0); }).forEach(function (t) {
        if (kept.length >= 6) return;
        var prevFen = g.start_fen, need = t.mate ? 100 : t.wins;
        g.plies.forEach(function (p) { if (p.ply === t.ply - 2) prevFen = p.fen; });
        if (olderThreat(t.fen, prevFen, need) < need) kept.push(t);
      });
      kept.forEach(function (t) {
        var ch = board(t.fen), flipped = ch && passTurn(ch);
        if (!flipped) return;
        var me = turnOf(t.fen), opp = me === "w" ? "b" : "w";
        out.push({ id: g.id + "-t" + t.ply, kind: "threat", game: g.id, date: g.date, opponent: g.opponent_name, label: t.last_label, fen: t.fen, placement: t.fen.split(" ")[0], side: me, move_side: opp, last_move: t.last_move, last_san: t.last_san, solutions: t.accept, best_san: t.threat_san, line_uci: [], line_san: [], follow: [], theme: "threat", theme_label: "Spot the threat", win_loss: (t.mate ? 100 : t.wins * 10) + (t.handled ? 0 : 5),
          prompt: "Your opponent just played " + t.last_label + ". What is the threat? Play the move they want to make next.",
          explanation: t.text + ". In the game you played " + t.played_label + ({ dealt: ", which dealt with it.", dealt_but_error: ", which stopped the threat but was a mistake for another reason" + (t.best_san ? "; " + t.best_san + " was better." : "."), allowed_ok: ", which was fine: you had something stronger than defending.", allowed_slip: ", which left the threat on the board and gave up a little" + (t.best_san ? "; " + t.best_san + " was better." : "."), missed: ", which did not deal with it." + (t.best_san ? " The engine's answer was " + t.best_san + "." : "") }[t.outcome] || "."),
          handled: t.handled, legal: legal(flipped).map(uciOf) });
      });
    return out;
  }
  /* A stored game does not change, so what is made from it is made once: the page rebuilds its view after every
   * save, and with a hundred games that must not mean a hundred games of board work each time. */
  var PUZZLES = typeof WeakMap === "function" ? new WeakMap() : null;
  function buildPuzzles(games, S) {
    var out = [];
    sortGames(games).forEach(function (g) {
      var hit = PUZZLES && PUZZLES.get(g);
      if (!hit || hit.S !== S) { hit = { S: S, list: gamePuzzles(g, S) }; if (PUZZLES) PUZZLES.set(g, hit); }
      // Copies, so that nothing a caller does to a drill is still there after the next rebuild.
      hit.list.forEach(function (p) { var c = {}; Object.keys(p).forEach(function (k) { c[k] = p[k]; }); out.push(c); });
    });
    return out;
  }
  /* The drills of one game as they were made, for keeping between visits, and the way back in. What is handed back
   * must have been made by this same code from this same record: the caller keeps a stamp that says so. */
  function puzzlesOf(g, S) { var hit = PUZZLES && PUZZLES.get(g); return hit && hit.S === S ? hit.list : null; }
  function primePuzzles(g, S, list) { if (PUZZLES && g && Array.isArray(list)) PUZZLES.set(g, { S: S, list: list }); }
  /* Everything the page renders, from full game objects. */
  function buildView(games, cfg, S, today) {
    var sorted = sortGames(games);
    // "Your mistakes" is what went wrong: the errors and the threats that were missed. A threat the player dealt with in the
    // game is practice, not a mistake (in six sample games 18 of 19 threat positions were of that kind): a drill of its own.
    var all = buildPuzzles(sorted, S);
    return { profile: buildProfile(sorted, cfg, S, today), games: sorted.slice().reverse().map(function (g) { return slimGame(g, S); }), games_total: sorted.length,
      puzzles: all.filter(function (p) { return !(p.kind === "threat" && p.handled); }), spotted: all.filter(function (p) { return p.kind === "threat" && p.handled; }) };
  }
  /* The facts a written coach review must stick to. */
  function coachBrief(g, prof, S) {
    var lines = [headline(g), (g.date || "") + " | " + catOf(g) + " " + g.time_control.raw + " | " + g.opening + " | " + g.moves + " moves",
      "Player accuracy " + g.player_summary.accuracy + ", blunders " + g.player_summary.blunder + ", mistakes " + g.player_summary.mistake + ". Opponent accuracy " + g.opponent_summary.accuracy + ", blunders " + g.opponent_summary.blunder + ".",
      "Winning chances ranged " + g.story.min_win + "% to " + g.story.max_win + "%, ended " + g.story.final_win + "%." + (g.story.threw_win ? " Threw a clearly winning position." : "") + (g.story.comeback ? " Came back from a clearly lost position." : "")];
    if (g.time) lines.push("Clock: " + g.time.avg_spent + "s per move on average, " + fmtClock(g.time.clock_left) + " left at the end (" + g.time.clock_left_pct + "% unused).");
    lines.push("Opening: castled " + (g.opening_review.castled_move ? "on move " + g.opening_review.castled_move : "never") + "; " + g.opening_review.issues.map(function (i) { return S.opening_issues[i]; }).join(" "));
    lines.push("", "The player's errors, most costly first (these are verified engine facts):");
    g.errors.slice().sort(function (a, b) { return b.win_loss - a.win_loss; }).filter(function (e) { return e["class"] !== "inaccuracy"; }).forEach(function (e) {
      lines.push("- " + e.label + " (" + e["class"] + ", type: " + S.themes[e.theme].label + ", cost " + Math.round(e.win_loss) + "% win chance). " + e.explanation + " Better: " + e.best_san + " (" + e.best_line + ")." + (e.flags.length ? " Context: " + e.flags.map(function (f) { return S.flags[f]; }).filter(Boolean).join("; ") + "." : "") + (e.spent != null ? " Time spent: " + Math.round(e.spent) + "s." : ""));
    });
    if (prof && prof.games > 1 && prof.themes) {
      lines.push("", "Across the player's " + prof.games + " analysed games: " + prof.recent.blunders_per_game + " blunders per game recently. Most costly error types: " + prof.themes.slice(0, 3).map(function (t) { return t.label + " (" + t.count + "x)"; }).join(", ") + ".");
    }
    return lines.join("\n");
  }

  return {
    init: init, ANALYSIS_VERSION: ANALYSIS_VERSION, readGames: readGames, readGamesReport: readGamesReport, brokenReason: brokenReason, usableGame: usableGame, puzzlesOf: puzzlesOf, primePuzzles: primePuzzles, looksLikeFen: looksLikeFen, resolveSide: resolveSide, gameId: gameId, analyseGame: analyseGame,
    buildView: buildView, buildProfile: buildProfile, buildPuzzles: buildPuzzles, slimGame: slimGame, gameLessons: gameLessons, headline: headline, coachBrief: coachBrief,
    // exposed for tests
    _: { findThreats: findThreats, olderThreat: olderThreat, ratingPoints: ratingPoints, catOf: catOf, webLink: webLink, sortGames: sortGames, playedAt: playedAt, see: see, lineMaterial: lineMaterial, settle: settle, closedCounts: closedCounts, countablePrefix: countablePrefix, pieceLeftToTake: pieceLeftToTake, detectMotif: detectMotif, motifPays: motifPays, threatText: threatText, evalText: evalText, round1: round1, hangingPieces: hangingPieces, board: board, findMove: findMove, variationSan: variationSan, winPct: winPct, parseTimeControl: parseTimeControl, termination: termination, openingName: openingName, openingFamily: openingFamily, passTurn: passTurn, GENERIC_NAMES: GENERIC_NAMES,
      // used by gym.js (drills, sparring): board facts only, no change to the analysis itself
      describe: describe, attackers: attackers, grid: grid, legal: legal, uciOf: uciOf, isCapture: isCapture, push: push, moveLabel: moveLabel, sanList: sanList, winFor: winFor, mateFor: mateFor, cpFor: cpFor, sqIdx: sqIdx, sqName: sqName, turnOf: turnOf, balance: balance, sortGames: sortGames, NAME: NAME, VAL: VAL, MOTIF_LABELS: MOTIF_LABELS, points: points }
  };
});
