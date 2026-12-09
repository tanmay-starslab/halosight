"""Unit tests for the geometry check in scripts/e2e_hud_layout.py (no browser needed)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from e2e_hud_layout import find_problems  # noqa: E402


def box(name, l, t, r, b):
    return {"name": name, "l": l, "t": t, "r": r, "b": b}


def test_disjoint_and_touching_boxes_pass():
    assert find_problems(1000, 800, [box("a", 0, 0, 100, 100), box("b", 100, 0, 200, 100)]) == []


def test_overlap_detected():
    probs = find_problems(1000, 800, [box("a", 0, 0, 100, 100), box("b", 90, 50, 200, 150)])
    assert len(probs) == 1 and "a overlaps b" in probs[0]


def test_offscreen_detected():
    probs = find_problems(1000, 800, [box("a", 950, 0, 1050, 100)])
    assert len(probs) == 1 and "leaves" in probs[0]
