#!/usr/bin/env python3
"""Record again what the Python twin says for each case in tests/fixtures/describe_cases.json.

A case is a position, the move played and the engine's two answers (its best line, and its line after the
move), kept fixed so that the sentence does not depend on what an engine happens to print today. Both suites
read the file: the Python twin and docs/app/core.js must give the same theme, motif, flags and sentence.

After a deliberate change to the wording rules: run this, read the diff of the fixture, then make core.js
agree (node tests/js/test_core.js). To add a case, append one without "expect" and run this.

    .venv/bin/python tools/describe_fixture.py
"""
import json
import sys
from pathlib import Path

import chess

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from chesscoach.analyze import _describe  # noqa: E402
from chesscoach.engine import Eval  # noqa: E402

FIXTURE = ROOT / "tests" / "fixtures" / "describe_cases.json"
KEYS = ("name", "fen", "played", "best", "after", "threat", "threat_real", "opp_erred", "held", "expect")


def expected(case: dict) -> dict:
    before = chess.Board(case["fen"])
    played = chess.Move.from_uci(case["played"])
    after = before.copy()
    after.push(played)

    def ev(e: dict) -> Eval:
        return Eval(cp=e["cp"], mate=e["mate"], pv=[chess.Move.from_uci(u) for u in e["pv"]])

    threat = chess.Move.from_uci(case["threat"]) if case.get("threat") else None
    return _describe(before, after, played, ev(case["best"]), ev(case["after"]), threat,
                     bool(case.get("threat_real")), bool(case.get("opp_erred")), bool(case.get("held")))


def main() -> None:
    cases = json.loads(FIXTURE.read_text(encoding="utf-8"))
    out, changed = [], 0
    for case in cases:
        new = expected(case)
        if case.get("expect") != new:
            changed += 1
            print("changed:", case["name"])
            print("   ", new["theme"], new["motif"], new["flags"])
            print("   ", new["explanation"])
        case = dict(case, expect=new)
        out.append({k: case.get(k) for k in KEYS})
    FIXTURE.write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    print(f"{len(out)} cases, {changed} changed")


if __name__ == "__main__":
    main()
