"""The per-suite table of docs/IONS_AND_LINES.md, and the cell selection behind it."""

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from cold_phase_by_suite import on_eos  # noqa: E402


def test_the_document_table_is_the_saved_result():
    saved = json.loads((ROOT / "benchmarks/results/cold_phase_by_suite.json").read_text())
    registry = {
        f"{d['scale']} {d['suite']}": d.get("sf_gas")
        for d in json.loads((ROOT / "data/dataset_registry.json").read_text())["datasets"]
    }
    rows = {}
    for line in (ROOT / "docs/IONS_AND_LINES.md").read_text().splitlines():
        cells = [c.strip() for c in line.strip("|").split("|")]
        if len(cells) == 8 and cells[0] in registry:
            rows[cells[0]] = cells[3:]
    assert set(rows) == set(saved)
    for suite, r in saved.items():
        mg2 = r["mg2_before_over_after"]
        assert r["model"] == registry[suite]["model"], suite
        assert rows[suite] == [
            str(r["objects"]), f"{r['cells_cooled_percent']:.3f}", f"{r['hi_in_cooled_percent']:.1f}",
            f"{r['hi_before_over_after']:.3f}", "-" if mg2 is None else f"{mg2:.3f}",
        ], suite  # fmt: skip
        if r["model"] == "None":
            assert r["cells_cooled_percent"] == 0.0, suite


def test_on_eos_follows_the_engine_rule():
    c = dict(nh=np.array([0.01, 0.11, 0.2, 0.2, 5.0]), temp=np.array([1e4, 1.1e4, 2e4, 3e7, 9e4]), x_h=np.full(5, 0.76), sfr=None)
    assert on_eos(c, "SpringelHernquist03")[0].tolist() == [False, True, True, False, True]
    assert on_eos(c, "SpringelHernquist03", 0.13)[0].tolist() == [False, False, True, False, True]
    assert on_eos(c, "SimbaPressurizedIsm")[0].tolist() == [False, False, True, False, True]
    assert not on_eos(c, "None")[0].any() and not on_eos(c, None)[0].any()
    c["sfr"] = np.array([1.0, 0.0, 1.0, 1.0, 0.0])
    assert on_eos(c, "SpringelHernquist03")[0].tolist() == [False, False, True, True, False]
