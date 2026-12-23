"""Tests of scripts/validate_ions_lines.py that need no server, yt or Trident, and of the saved
results and the numbers docs/IONS_AND_LINES.md quotes from them."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("validate_ions_lines", ROOT / "scripts" / "validate_ions_lines.py")
vil = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(vil)

RESULTS = ROOT / "benchmarks" / "results"


def catalog() -> dict[str, dict]:
    rows = [l.split("\t") for l in (vil.DATA / "lines_halosight_v1.tsv").read_text().splitlines()
            if l and not l.startswith("#")]
    return {r[0]: dict(zip(rows[0], r)) for r in rows[1:]}


def test_the_twenty_lines_are_ground_state_lines_of_nine_elements():
    cat = catalog()
    assert len(vil.LINES) == 20 and len(set(vil.LINES)) == 20
    for line_id in vil.LINES:
        assert float(cat[line_id]["e_lower_cm1"]) == 0.0, line_id
    assert {cat[i]["element"] for i in vil.LINES} == {"H", "C", "N", "O", "Ne", "Mg", "Si", "S", "Fe"}
    # Helium is the table's tenth element; the list has no line of it. That every line has a
    # Trident counterpart is checked on the saved results, which come from Trident's own list.
    assert ("He", 2) in vil.StageTable().rows
    assert not any(r["element"] == "He" for r in cat.values())


def test_stage_table_decode_returns_node_values_and_interpolates_in_log_f():
    t = vil.StageTable()
    m = t.meta
    assert len(t.rows) == m["shape"][0] == 113
    row = t.rows[("O", 6)]
    # A z = 0 node whose temperature, metallicity and redshift neighbours all hold another value.
    a, q = t.logf(row), t.q[row]
    differs = ((a[0, :-1, :-1, :-1] != a[0, :-1, :-1, 1:]) & (a[0, :-1, :-1, :-1] != a[0, :-1, 1:, :-1])
               & (a[0, :-1, :-1, :-1] != a[1, :-1, :-1, :-1]) & (q[0, :-1, :-1, :-1] > 0)
               & (q[0, :-1, :-1, 1:] > 0) & (q[0, :-1, 1:, :-1] > 0) & (q[1, :-1, :-1, :-1] > 0))
    i_n, i_z, i_t = (int(v) for v in np.argwhere(differs)[0])
    nh, z, temp = 10.0 ** t.axes["log nH"][i_n], 10.0 ** t.axes["log Z"][i_z], 10.0 ** t.axes["log T"][i_t]
    node = t.logf(row)[0, i_n, i_z, i_t]
    assert t.q[row][0, i_n, i_z, i_t] > 0
    assert np.log10(t.fraction("O", 6, [nh], [temp], [z], 0.0)[0]) == pytest.approx(node, abs=1e-9)
    # Halfway to the next temperature node, and separately the next metallicity node: the mean of
    # the two node values in log f. Swapping two axes in the decode breaks one of these.
    for axis, hi in (("log T", (0, i_n, i_z, i_t + 1)), ("log Z", (0, i_n, i_z + 1, i_t))):
        mid_t = 10.0 ** (t.axes["log T"][i_t] + (0.05 if axis == "log T" else 0.0))
        mid_z = 10.0 ** (t.axes["log Z"][i_z] + (0.4 if axis == "log Z" else 0.0))
        want = 0.5 * (node + t.logf(row)[hi])
        assert t.logf(row)[hi] != node
        assert np.log10(t.fraction("O", 6, [nh], [mid_t], [mid_z], 0.0)[0]) == pytest.approx(want, abs=1e-9)
    # Halfway between the z = 0 and z = 0.5 nodes.
    want = 0.5 * (node + t.logf(row)[1, i_n, i_z, i_t])
    assert np.log10(t.fraction("O", 6, [nh], [temp], [z], 0.25)[0]) == pytest.approx(want, abs=1e-9)
    # All oxygen stages of a CGM cell sum to one within the u8 step.
    total = sum(t.fraction("O", s, [nh], [temp], [z], 0.0)[0] for s in range(1, 10))
    assert total == pytest.approx(1.0, abs=0.06)
    # Below the floor on every corner: exactly zero, as the engine returns.
    assert t.fraction("O", 9, [1.0], [1.0e3], [1.0], 0.0)[0] == 0.0
    assert t.fraction("O", 6, [0.0], [1.0e5], [1.0], 0.0)[0] == 0.0


def test_leave_one_out_is_zero_for_a_straight_line_and_h_squared_for_a_parabola():
    x = np.array([0.0, 0.5, 1.0, 2.0, 3.0])  # the redshift nodes: not uniform
    line = np.stack([2.0 - 0.3 * x, -1.0 + 0.1 * x], axis=1)
    live = np.ones_like(line, dtype=bool)
    assert np.allclose(vil.leave_one_out(line, live, x, 0), 0.0, atol=1e-12)
    u = np.arange(7) * 0.2
    parabola = (-0.5 * u**2)[:, None]
    err = vil.leave_one_out(parabola, np.ones((7, 1), dtype=bool), u, 0)
    assert np.allclose(err, -0.5 * 0.2**2) and err.size == 5
    # A node at the floor, or a stage holding less than the threshold, is left out.
    dead = np.ones((7, 1), dtype=bool)
    dead[3] = False
    assert vil.leave_one_out(parabola, dead, u, 0).size == 2
    assert vil.leave_one_out(parabola - 3.0, np.ones((7, 1), dtype=bool), u, 0).size == 0


def test_grid_interpolation_error_covers_the_four_axes_of_the_shipped_table():
    rows = vil.grid_interpolation_error(vil.StageTable())
    assert [r["axis"] for r in rows] == ["redshift", "log nH", "log Z", "log T"]
    assert [r["nodes"] for r in rows] == [5, 56, 6, 61]
    for r in rows:
        assert 0.0 <= r["median_dex"] <= r["p95_dex"] <= r["p99_dex"] <= r["max_dex"] <= 12.0


def test_cell_densities_follow_the_engine_rule_for_each_density_source():
    t = vil.StageTable()
    cells = {"nh": np.array([1e-3, 1e-4]), "temp": np.array([3e4, 3e5]), "z": np.array([0.3, 0.0]),
             "ions": np.array([[0.0, 7.0], [0.0, 9.0]])}
    engine = {"HI": {"index": 0, "element": "H", "solar_abundance": 1.0},
              "OVI": {"index": 1, "element": "O", "solar_abundance": 4.9e-4}}
    ratios = {"O": np.array([2.0e-4, np.nan])}
    line = {"element": "O", "stage": 4}
    dens, how = vil.halosight_densities({"density_source": "engine_ion", "ion": "OVI"}, line, cells, engine,
                                        t, ratios, 0.0)
    assert list(dens) == [7.0, 9.0] and how == "response"
    f = t.fraction("O", 4, cells["nh"], cells["temp"], cells["z"], 0.0)
    assert f[0] > 0
    tracked, _ = vil.halosight_densities({"density_source": "stage_table", "abundance_source": "tracked"},
                                         line, cells, engine, t, ratios, 0.0)
    # The cell's own O/H where it has one; solar ratio times Z (here Z = 0) where it has none.
    assert tracked[0] == pytest.approx(1e-3 * 2.0e-4 * f[0], rel=1e-12) and tracked[1] == 0.0
    scaled, _ = vil.halosight_densities({"density_source": "stage_table", "abundance_source": "solar_scaled"},
                                        line, cells, engine, t, ratios, 0.0)
    assert scaled[0] == pytest.approx(1e-3 * 4.9e-4 * 0.3 * f[0], rel=1e-12)
    sulfur, _ = vil.halosight_densities({"density_source": "stage_table", "abundance_source": "solar_scaled"},
                                        {"element": "S", "stage": 2}, cells, engine, t, ratios, 0.0)
    f_s = t.fraction("S", 2, cells["nh"], cells["temp"], cells["z"], 0.0)
    assert sulfur[0] == pytest.approx(1e-3 * 10.0**-4.88 * 0.3 * f_s[0], rel=1e-12)


def test_small_helpers():
    assert vil.ion_field("O", 6) == "O_p5_number_density"
    assert vil.ion_field("H", 1) == "H_p0_number_density"
    z = vil.doppler_redshift(np.array([0.0, 300.0, -300.0]))
    assert z[0] == 0.0 and z[1] == pytest.approx(300.0 / vil.C_KMS, rel=1e-3) and z[2] < 0


def rounded(obj):
    """The object with every float at 9 significant digits (numpy versions differ in the last bits)."""
    return json.loads(json.dumps(obj), parse_float=lambda t: float(f"{float(t):.9g}"))


def saved() -> dict:
    return json.loads((RESULTS / f"{vil.STEM}.json").read_text())


def test_saved_results_hold_twenty_lines_on_three_rays_and_meet_the_asserted_tolerances():
    rep = saved()
    assert [r["impact_kpc"] for r in rep["rays"]] == list(vil.IMPACTS_KPC)
    for ray in rep["rays"]:
        assert [r["line_id"] for r in ray["rows"]] == vil.LINES
        assert ray["model"] == "c23-fg20" and ray["num_cells"] >= 100
        for r in ray["rows"]:
            assert abs(r["closure_dex"]) <= vil.CLOSURE_TOL_DEX, r["line_id"]
            assert "logN_trident_hm2012" in r and "ew_mA_trident_hm2012" in r, r["line_id"]
            if r["ew_mA_halosight"] >= vil.EW_FLOOR_MA:
                assert abs(r["ew_synthesis_ratio"] - 1.0) <= vil.SYNTH_TOL, r["line_id"]
        # Table against table, H I differs by the background and the shielding, not by 1 dex.
        assert abs(ray["logN_hi_halosight_table"] - ray["logN_hi_trident_hm2012"]) < 0.5
    s = rep["summary"]
    assert rounded(s) == rounded(vil.summarize(rep["rays"]))  # the summary is the one the rows give
    assert (s["lines"], s["elements"], s["rays"], s["comparisons"]) == (20, 9, 3, 60)
    assert s["arm_b_not_feasible"] == [] and s["closure_stage_table_comparisons"] == 18
    assert rounded(rep["grid_interpolation"]) == rounded(vil.grid_interpolation_error(vil.StageTable()))
    mid = rep["grid_midpoints"]
    full = json.loads((RESULTS / f"{vil.STEM}_grid_midpoints.json").read_text())
    assert mid["summary"] == full["summary"] and mid["points"] == [list(m) for m in vil.MIDPOINTS]
    assert len({(r["redshift"], r["log_nh"], r["log_t"]) for r in full["rows"]}) == len(vil.MIDPOINTS) == 24
    for key, z in (("z0", 0.0), ("z0p25", 0.25)):
        err = [abs(r["table"] - r["direct"]) for r in full["rows"] if r["redshift"] == z]
        assert mid["summary"][key]["values"] == len(err) > 400
        assert mid["summary"][key]["max_dex"] == pytest.approx(max(err), rel=1e-9)
    p = rep["provenance"]
    assert p["stage_table_raw_sha256"] == vil.StageTable().meta["raw_sha256"]
    assert len(p["commit"]) == 40 and len(p["snapshot_sha256"]) == 64 and len(p["trident_table_sha256"]) == 64


def test_saved_tables_and_figure_are_the_ones_the_json_gives(tmp_path):
    rep = saved()
    pytest.importorskip("matplotlib")
    vil.write_outputs(rep, tmp_path)
    for suffix in ("md", "tsv"):
        assert (tmp_path / f"{vil.STEM}.{suffix}").read_text() == (RESULTS / f"{vil.STEM}.{suffix}").read_text()
    for suffix in ("png", "pdf"):
        assert (RESULTS / f"{vil.STEM}.{suffix}").stat().st_size > 10_000


def test_the_document_quotes_the_saved_numbers():
    doc = (ROOT / "docs" / "IONS_AND_LINES.md").read_text(encoding="utf-8")
    rep = saved()
    s = rep["summary"]
    for quoted in (
        f"median |difference| {s['arm_a_median_abs_dlogN']:.2f} dex",
        f"largest {s['arm_a_max_abs_dlogN']:.2f} dex",
        f"{s['arm_a_within_0p3_dex']} of {s['arm_a_metal_comparisons']}",
        f"median {100 * s['arm_b_median_abs_ew_diff']:.2f}%",
        f"largest {100 * s['arm_b_max_abs_ew_diff']:.2f}%",
        f"{s['closure_stage_table_max_abs_dex']:.4f} dex",
    ):
        assert quoted in doc, quoted
    for g in rep["grid_interpolation"]:
        row = f"| {g['axis']} | {g['nodes']} | {g['median_dex']:.3f} | {g['p95_dex']:.3f} | {g['p99_dex']:.3f} | {g['max_dex']:.3f} |"
        assert row in doc, row
    for g in rep["grid_midpoints"]["summary"].values():
        row = f"| {g['values']} | {g['median_dex']:.3f} | {g['p95_dex']:.3f} | {g['max_dex']:.3f} |"
        assert row in doc, row
    # Every test the document names exists.
    import re
    sources = {
        "line_synthesis.rs": ROOT / "crates/cgs-core/tests/line_synthesis.rs",
        "stage_table.rs": ROOT / "crates/cgs-core/tests/stage_table.rs",
        "line_catalog.rs": ROOT / "crates/cgs-core/tests/line_catalog.rs",
        "tracked_abundances.rs": ROOT / "crates/cgs-core/tests/tracked_abundances.rs",
        "hi_ionization_consistency.rs": ROOT / "crates/cgs-core/tests/hi_ionization_consistency.rs",
        "ionization.rs": ROOT / "crates/cgs-core/src/ionization.rs",
        "voigt.rs": ROOT / "crates/cgs-core/src/voigt.rs",
        "test_cloudy_c23_fg20_grid.py": ROOT / "scripts/tests/test_cloudy_c23_fg20_grid.py",
    }
    code = "\n".join(p.read_text(encoding="utf-8") for p in sources.values())
    named = set(re.findall(r"::([a-z][a-z0-9_]{8,})`", doc))
    assert len(named) >= 20
    for name in named:
        assert re.search(rf"\b(fn|def) {name}\(", code), f"docs/IONS_AND_LINES.md names a test that does not exist: {name}"
