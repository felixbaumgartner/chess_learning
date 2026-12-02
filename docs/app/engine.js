/* Browser engine: Stockfish in a Web Worker, WebAssembly first, plain JavaScript as fallback.
 * Exposes window.CoachEngine.create(base) -> Promise<{name, kind, analyse(fen, depth, multipv), terminate()}>
 * analyse resolves [{cp, mate, pv:[uci]}] best line first, scores from White's point of view. */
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
    var chain = Promise.resolve(), multipvNow = 1;
    function analyseNow(fen, depth, multipv) {
      return new Promise(function (resolve) {
        var lines = {}, black = fen.split(" ")[1] === "b";
        // Safety net: never hang the review on one position.
        var guard = setTimeout(function () { worker.postMessage("stop"); }, 20000);
        setListener(function (line) {
          if (line.indexOf("info ") === 0 && line.indexOf(" pv ") > 0) {
            if (/ (upperbound|lowerbound)/.test(line)) return;
            var sc = /score (cp|mate) (-?\d+)/.exec(line), mp = /multipv (\d+)/.exec(line);
            if (!sc) return;
            var v = parseInt(sc[2], 10);
            if (black) v = -v;
            lines[mp ? +mp[1] : 1] = { cp: sc[1] === "cp" ? v : null, mate: sc[1] === "mate" ? v : null, pv: line.split(" pv ")[1].trim().split(/\s+/) };
          } else if (line.indexOf("bestmove") === 0) {
            clearTimeout(guard); setListener(null);
            resolve(Object.keys(lines).sort(function (a, b) { return a - b; }).map(function (k) { return lines[k]; }));
          }
        });
        if (multipv !== multipvNow) { worker.postMessage("setoption name MultiPV value " + multipv); multipvNow = multipv; }
        worker.postMessage("position fen " + fen);
        worker.postMessage("go depth " + depth + " movetime " + (build.kind === "asm" ? 6000 : 4000));
      });
    }
    return {
      name: build.name,
      kind: build.kind,
      analyse: function (fen, depth, multipv) {
        var run = function () { return analyseNow(fen, depth, multipv || 1); };
        chain = chain.then(run, run);
        return chain;
      },
      terminate: function () { try { worker.terminate(); } catch (e) {} }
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
