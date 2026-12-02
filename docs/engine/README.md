# Engine files

These are unmodified builds of [Stockfish.js 17.1](https://github.com/nmrugg/stockfish.js)
(npm package `stockfish@17.1.0`), the WebAssembly and JavaScript port of the
[Stockfish](https://github.com/official-stockfish/Stockfish) chess engine. They are
distributed under the GNU General Public License v3, see `COPYING.txt`. Source code is
available from the two repositories above.

| File | Original name | Used when |
|---|---|---|
| `stockfish-lite.js`, `stockfish-lite.wasm` | `stockfish-17.1-lite-single-03e3232.*` | Default: single-threaded WebAssembly |
| `stockfish-asm.js` | `stockfish-17.1-asm-341ff22.js` | Fallback when WebAssembly is not allowed (slower) |

The app talks to them over the UCI protocol from `../app/engine.js`.
