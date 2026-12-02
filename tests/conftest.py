import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


@pytest.fixture(scope="session")
def engine():
    from chesscoach.engine import Engine, EngineNotFound

    try:
        eng = Engine(threads=1, hash_mb=32)
    except EngineNotFound:
        pytest.skip("Stockfish not installed")
    yield eng
    eng.close()


@pytest.fixture()
def home(tmp_path, monkeypatch):
    """An empty coach home so tests never touch real data."""
    monkeypatch.setenv("COACH_HOME", str(tmp_path))
    return tmp_path
