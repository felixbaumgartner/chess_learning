#!/usr/bin/env bash
# One-time setup: Stockfish + a Python virtualenv with python-chess.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v stockfish >/dev/null 2>&1 && [ ! -x /usr/games/stockfish ] && [ -z "${STOCKFISH_PATH:-}" ]; then
  echo "Installing Stockfish..."
  if command -v apt-get >/dev/null 2>&1; then
    SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
    $SUDO apt-get update -qq && $SUDO apt-get install -y -qq stockfish
  elif command -v brew >/dev/null 2>&1; then
    brew install stockfish
  else
    echo "Please install Stockfish (https://stockfishchess.org/download/) and re-run." >&2
    exit 1
  fi
fi

if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
fi
.venv/bin/pip install -q --upgrade pip setuptools wheel
.venv/bin/pip install -q -r requirements-dev.txt
echo "Ready. Try: ./coach analyze examples/sample_game.pgn --as white"
