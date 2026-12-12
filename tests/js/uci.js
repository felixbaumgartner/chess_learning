// Minimal UCI client for a native Stockfish, with the same interface the browser engine has.
const { spawn } = require("child_process");
const fs = require("fs");

function findEngine() {
  const c = [process.env.STOCKFISH_PATH, "/usr/games/stockfish", "/usr/local/bin/stockfish", "/usr/bin/stockfish", "/opt/homebrew/bin/stockfish"];
  return c.find(p => p && fs.existsSync(p));
}

function createEngine() {
  const proc = spawn(findEngine());
  let buf = "", onLine = null;
  proc.stdout.on("data", d => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (onLine) onLine(line); }
  });
  const send = s => proc.stdin.write(s + "\n");
  send("uci"); send("setoption name Threads value 1"); send("setoption name Hash value 32");
  let chain = Promise.resolve();
  function analyse(fen, depth, multipv, moves) {
    const run = () => new Promise(resolve => {
      const lines = {}, black = fen.split(" ")[1] === "b";
      onLine = line => {
        if (line.startsWith("info ") && line.includes(" pv ")) {
          const m = /multipv (\d+)/.exec(line), sc = /score (cp|mate) (-?\d+)/.exec(line);
          if (!sc || / (upperbound|lowerbound)/.test(line)) return;
          let v = parseInt(sc[2], 10); if (black) v = -v;
          lines[m ? +m[1] : 1] = { cp: sc[1] === "cp" ? v : null, mate: sc[1] === "mate" ? v : null, pv: line.split(" pv ")[1].trim().split(/\s+/) };
        } else if (line.startsWith("bestmove")) {
          onLine = null;
          resolve(Object.keys(lines).sort((a, b) => a - b).map(k => lines[k]));
        }
      };
      send("setoption name MultiPV value " + (multipv || 1));
      send("position fen " + fen);
      send("go depth " + depth + (moves && moves.length ? " searchmoves " + moves.join(" ") : ""));
    });
    chain = chain.then(run, run);
    return chain;
  }
  return { name: "Stockfish (native, test)", analyse, quit: () => { send("quit"); } };
}
module.exports = { createEngine, findEngine };
