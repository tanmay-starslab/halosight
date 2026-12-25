"""The per-suite table of docs/IONS_AND_LINES.md, and the cell selection behind it."""

import importlib.util
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("cold_phase_by_suite", ROOT / "scripts/cold_phase_by_suite.py")
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)
on_eos = _mod.on_eos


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


def test_the_document_quotes_the_hosted_against_local_check():
    doc = " ".join((ROOT / "docs/IONS_AND_LINES.md").read_text().split())
    r = json.loads((ROOT / "benchmarks/results/cold_phase_hosted_vs_local.json").read_text())["objects"]
    equal = [o for o in r.values() if o["rays_hosted_vs_local_max_relative"] <= 1e-11 and o["maps_identical_to_local"]]
    untouched = [o for o in r.values() if o["rays_identical_to_before"] and o["maps_identical_to_before"]]
    assert all(o["rule"].startswith("none") for o in untouched)
    assert f"{len(r)} suites, one object each" in doc and f"in the {len(equal)} suites" in doc
    assert f"The {len(untouched)} of them without" in doc
    tng = r["CGM TNG50-1"]
    med, lo, hi = zip(*(tng["after_minus_before_dex_median_min_max"][i] for i in ("HI", "MgII", "SiIII")))
    assert f"{med[0]:+.2f} dex in H I, {med[1]:+.2f} in Mg II and {med[2]:.2f} in Si III" in doc
    assert f"up to {hi[0]:.2f}, {hi[1]:.2f} and {-lo[2]:.2f}" in doc
    maps = tng["map_total_before_over_after"]
    assert f"held {maps['SB_Ha_6563']:.1f} times the light" in doc and f"2798 {maps['SB_MgII_2798']:.1f} times" in doc
    assert f"1548 {maps['SB_CIV_1548']:.1f} times" in doc and maps["SB_OVI_1032"] == 1.0
    assert f"H2 map of 488530 held {maps['H2']:.3f} times" in doc
    assert f"agrees to {tng['hosted_vs_numpy_max_dex']['all_ions']:.4f} dex" in doc


def test_the_document_quotes_the_check_of_the_density_cut_and_the_temperature_limit():
    doc = " ".join((ROOT / "docs/IONS_AND_LINES.md").read_text().split())
    r = json.loads((ROOT / "benchmarks/results/cold_phase_against_sfr.json").read_text()).values()
    missed = [c["missed_percent_of_star_forming_mass"] for c in r]
    added = [c["added_percent_of_selected_mass"] for c in r]
    assert f"misses {min(missed):.1f} to {max(missed):.1f} percent" in doc
    assert f"and {min(added):.1f} to {max(added):.1f} percent of the mass it takes" in doc
    assert sum(c["of_them_star_forming"] for c in r) == 0
    assert f"none of the {sum(c['dense_cells_hotter_than_limit'] for c in r)} cells" in doc
    assert f"the hottest star-forming cell is at 10^{max(c['hottest_star_forming_log_t'] for c in r):.2f} K" in doc
    clusters = json.loads((ROOT / "benchmarks/results/cold_phase_by_suite.json").read_text())["ICM TNG-Cluster"]
    assert f"is {clusters['dense_cells_above_limit_percent']} percent of the cells above" in doc
    assert f"multiply their H I by {clusters['hi_without_limit_over_with']:.1f}" in doc


def test_on_eos_follows_the_engine_rule():
    c = dict(nh=np.array([0.01, 0.11, 0.2, 0.2, 5.0]), temp=np.array([1e4, 1.1e4, 2e4, 3e7, 9e4]), x_h=np.full(5, 0.76), sfr=None)
    assert on_eos(c, "SpringelHernquist03")[0].tolist() == [False, True, True, False, True]
    assert on_eos(c, "SpringelHernquist03", 0.13)[0].tolist() == [False, False, True, False, True]
    assert on_eos(c, "SimbaPressurizedIsm")[0].tolist() == [False, False, True, False, True]
    assert not on_eos(c, "None")[0].any() and not on_eos(c, None)[0].any()
    c["sfr"] = np.array([1.0, 0.0, 1.0, 1.0, 0.0])
    assert on_eos(c, "SpringelHernquist03")[0].tolist() == [False, False, True, True, False]


def test_server_temp_follows_the_suite_not_the_format_number(tmp_path):
    path = tmp_path / "gas.cgs1"
    cols = np.zeros((12, 3), "<f4")
    cols[6], cols[7] = [0.01, 0.2, 0.2], [1e4, 2e4, 3e7]
    head = b"CGS1" + (4).to_bytes(4, "little") + (3).to_bytes(8, "little") + bytes(56)
    path.write_bytes(head + cols.tobytes())
    cooled, stored = [1e4, 1e3, 3e7], [1e4, 2e4, 3e7]
    assert _mod.server_temp(path).tolist() == cooled
    assert _mod.server_temp(path, "488530").tolist() == cooled
    assert _mod.server_temp(path, "agora_arepo_mw").tolist() == stored
    assert _mod.server_temp(path, "camels_gz28_3").tolist() == stored
    assert _mod.server_temp(path, "Au16").tolist() == cooled
    assert _mod.server_temp(path, "AuD2").tolist() == _mod.server_temp(path, "cgm-AuD2").tolist() == stored


def test_runs_that_join_the_equation_of_state_below_the_cut_have_their_own_record():
    saved = json.loads((ROOT / "benchmarks/results/cold_phase_below_cut.json").read_text())
    warm = {k: r["warm_percent"] for k, r in saved.items() if r["warm_percent"] is not None}
    low = {k.split("/")[-1] for k, w in warm.items() if w > 50}
    _, _, own = _mod.suites_and_records()
    assert low == {i for i in own if not i.startswith("cgm-")}
    assert all(own[i]["model"] is None for i in low)
    rest = max(w for k, w in warm.items() if k.split("/")[-1] not in low)
    doc = " ".join((ROOT / "docs/IONS_AND_LINES.md").read_text().split())
    assert min(warm[k] for k in warm if k.split("/")[-1] in low) == 100
    assert f"100 percent of it is warmer than 10^4.3 K in these {len(low)}, and at most {rest} percent in the other {len(saved) - len(low)} hosted CGM objects" in doc


def test_the_table_is_read_with_the_engine_rule():
    """Against the values `ion_table_direct_cloudy.rs` pins the engine to, at z = 0."""
    text = (ROOT / "crates/cgs-core/tests/data/ion_table_direct_cloudy.tsv").read_text()
    rows = [r.split("\t") for r in text.splitlines() if r.startswith("c23-fg20\t") and r.split("\t")[2] == "0"]
    assert len(rows) >= 100
    table = _mod.Table()
    for _, ion, _, *v in rows:
        nh, met, temp, _, _, want = map(float, v)
        got = np.log10(table.frac(ion, np.array([10**nh]), np.array([10**met]), np.array([10**temp])))
        assert abs(got[0] - want) < 2e-5, (ion, nh, met, temp)
