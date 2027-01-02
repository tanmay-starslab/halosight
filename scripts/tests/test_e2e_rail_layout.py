"""Unit tests for the geometry check in scripts/e2e_rail_layout.py (no browser needed)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from e2e_rail_layout import find_map_problems, find_problems, find_unreachable  # noqa: E402

OK_CHIP = {"h": 24, "hitTop": True, "hitBot": True}


def case(rail=264, over=0, chip=OK_CHIP):
    return {"railW": rail, "ctl": [{"name": ".rail-customize-btn", "over": over, "clip": 0}], "chip": chip}


def test_pass():
    assert find_problems({1024: case(), 1080: case(), 1081: case(), 1180: case()}) == []


def test_button_past_edge():
    assert any("past the rail edge" in p for p in find_problems({1081: case(over=22)}))


def test_rail_jump():
    assert any("jumps" in p for p in find_problems({1080: case(264), 1081: case(238)}))


def test_small_chip():
    assert find_problems({1280: case(chip={"h": 15, "hitTop": False, "hitBot": False})})


def test_map_squeezed_below_the_page():
    assert find_map_problems({(1024, 768): {"w": 540, "h": 515, "below": -60}}) == []
    probs = find_map_problems({(819, 614): {"w": 763, "h": 2, "below": 632}})
    assert len(probs) == 2 and "763 by 2px" in probs[0] and "below the page" in probs[1]


def test_a_control_behind_the_status_bar_or_a_stale_selector_fails():
    ok = {"name": "impact", "x": 10, "y": 700, "hit": True}
    assert find_unreachable({"Ray": [ok]}) == []
    probs = find_unreachable({"Ray": [ok, {**ok, "name": "azimuth", "y": 830, "hit": False}], "Export": []})
    assert len(probs) == 2 and "stale" in probs[0] and "azimuth at 10,830" in probs[1]
