/* Browser engine: Stockfish in a Web Worker, WebAssembly first, plain JavaScript as fallback.
 * Exposes window.CoachEngine.create(base) -> Promise<{name, kind, analyse(fen, depth, multipv, moves), dead(), terminate()}>
 * analyse resolves [{cp, mate, pv:[uci]}] best line first, scores from White's point of view. `moves` (optional,
 * UCI) limits the search to those first moves: two moves are compared fairly when one search looks at both. */
(function (root) {
  "use strict";
  var BUILDS = [
    { kind: "wasm", file: "stockfish-lite.js", name: "Stockfish 17.1 (WebAssembly)", bootMs: 25000 },
    { kind: "asm", file: "stockfish-asm.js", name: "Stockfish 17.1 (JavaScript, slower)", bootMs: 60000 }
  ];

  function boot(base, build) {
    return new Promise(function (resolve, reject) {
      var worker, done = false, onLine = null;
      function fail(why) { if (done) return; done = true; clearTimeout(timer); try { worker && worker.terminate(); } catch (e) {} reject(new Error(why)); }
      try { worker = new Worker(base + build.file); } catch (e) { return fail("worker could not start: " + e.message); }
      var timer = setTimeout(function () { fail("engine did not answer"); }, build.bootMs);
      worker.onerror = function (e) { if (!done) fail("engine failed to load: " + (e.message || "error")); };
      worker.onmessage = function (e) {
        var text = typeof e.data === "string" ? e.data : "";
        text.split("\n").forEach(function (line) {
          line = line.trim();
          if (!line) return;
          if (!done && line === "uciok") {
            done = true; clearTimeout(timer);
            worker.postMessage("setoption name Hash value 32");
            worker.postMessage("isready");
            resolve(makeEngine(worker, build, function (fn) { onLine = fn; }));
          } else if (onLine) onLine(line);
        });
      };
      worker.postMessage("uci");
    });
  }

  function makeEngine(worker, build, setListener) {
    var chain = Promise.resolve(), multipvNow = 1, dead = null, pending = null;
    // A worker that crashes or stops answering must not leave a search waiting for ever: every search ends,
    // with lines or with an error, and a dead engine says so at once so that the caller can start a new one.
    function die(why) { if (dead) return; dead = new Error(why); setListener(null); if (pending) { var p = pending; pending = null; p(dead); } }
    worker.onerror = function (e) { die("the engine stopped: " + ((e && e.message) || "error")); };
    function analyseNow(fen, depth, multipv, moves) {
      if (dead) return Promise.reject(dead);
      return new Promise(function (resolve, reject) {
        var lines = {}, black = fen.split(" ")[1] === "b";
        // Safety net: never hang the review on one position. Ask it to stop first; if it does not even do that, it is gone.
        var guard = setTimeout(function () { try { worker.postMessage("stop"); } catch (e) {} }, 20000);
        var gone = setTimeout(function () { die("the engine stopped answering"); }, 35000);
        pending = function (err) { clearTimeout(guard); clearTimeout(gone); reject(err); };
        setListener(function (line) {
          if (line.indexOf("info ") === 0 && line.indexOf(" pv ") > 0) {
            if (/ (upperbound|lowerbound)/.test(line)) return;
            var sc = /score (cp|mate) (-?\d+)/.exec(line), mp = /multipv (\d+)/.exec(line);
            if (!sc) return;
            var v = parseInt(sc[2], 10);
            if (black) v = -v;
            lines[mp ? +mp[1] : 1] = { cp: sc[1] === "cp" ? v : null, mate: sc[1] === "mate" ? v : null, pv: line.split(" pv ")[1].trim().split(/\s+/) };
          } else if (line.indexOf("bestmove") === 0) {
            clearTimeout(guard); clearTimeout(gone); setListener(null); pending = null;
            resolve(Object.keys(lines).sort(function (a, b) { return a - b; }).map(function (k) { return lines[k]; }));
          }
        });
        try {
          if (multipv !== multipvNow) { worker.postMessage("setoption name MultiPV value " + multipv); multipvNow = multipv; }
          worker.postMessage("position fen " + fen);
          worker.postMessage("go depth " + depth + " movetime " + (build.kind === "asm" ? 6000 : 4000) + (moves && moves.length ? " searchmoves " + moves.join(" ") : ""));
        } catch (e) { die("the engine stopped: " + e.message); }
      });
    }
    return {
      name: build.name,
      kind: build.kind,
      analyse: function (fen, depth, multipv, moves) {
        var run = function () { return analyseNow(fen, depth, multipv || 1, moves); };
        chain = chain.then(run, run);
        return chain;
      },
      dead: function () { return !!dead; },
      terminate: function () { try { worker.terminate(); } catch (e) {} die("the engine was closed"); }
    };
  }

  root.CoachEngine = {
    create: function (base, onStatus) {
      var i = 0;
      function next(lastError) {
        if (i >= BUILDS.length) return Promise.reject(lastError || new Error("no engine available"));
        var build = BUILDS[i++];
        if (onStatus) onStatus("Starting " + build.name + "...");
        return boot(base, build).catch(next);
      }
      return next();
    }
  };
})(typeof self !== "undefined" ? self : this);
