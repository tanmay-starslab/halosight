"""Tests of scripts/validate_ions_lines.py that need no server, yt or Trident, and of the saved
results and the numbers docs/IONS_AND_LINES.md quotes from them."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import re
from collections import Counter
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
    # Helium is in the table; the list has no line of it. That every line has a
    # Trident counterpart is checked on the saved results, which come from Trident's own list.
    assert ("He", 2) in vil.StageTable().rows
    assert not any(r["element"] == "He" for r in cat.values())
    trident = ROOT / "crates/cgs-core/tests/data/line_catalog/trident_lines_v1.4.2.txt"
    assert not re.search(r"^He\b", trident.read_text(), re.M)


def test_stage_table_decode_returns_node_values_and_interpolates_in_log_f():
    t = vil.StageTable()
    m = t.meta
    assert len(t.rows) == m["shape"][0] == 496
    row = t.rows[("O", 6)]
    # A z = 0 node whose temperature, metallicity and redshift neighbours all hold another value,
    a, q = t.logf(row), t.q[row]
    differs = ((a[0, :-1, :-1, :-1] != a[0, :-1, :-1, 1:]) & (a[0, :-1, :-1, :-1] != a[0, :-1, 1:, :-1])
               & (a[0, :-1, :-1, :-1] != a[1, :-1, :-1, :-1]) & (q[0, :-1, :-1, :-1] > 0)
               & (q[0, :-1, :-1, 1:] > 0) & (q[0, :-1, 1:, :-1] > 0) & (q[1, :-1, :-1, :-1] > 0))
    # and where log f bends with temperature, so that a straight line would miss the midpoint.
    bends = np.zeros_like(differs)
    bends[..., 1:-1] = np.abs(a[0, :-1, :-1, :-3] - a[0, :-1, :-1, 1:-2] - a[0, :-1, :-1, 2:-1]
                              + a[0, :-1, :-1, 3:]) > 0.16
    i_n, i_z, i_t = (int(v) for v in np.argwhere(differs & bends)[0])
    nh, z, temp = 10.0 ** t.axes["log nH"][i_n], 10.0 ** t.axes["log Z"][i_z], 10.0 ** t.axes["log T"][i_t]
    node = t.logf(row)[0, i_n, i_z, i_t]
    assert t.q[row][0, i_n, i_z, i_t] > 0
    assert np.log10(t.fraction("O", 6, [nh], [temp], [z], 0.0)[0]) == pytest.approx(node, abs=1e-9)
    # Halfway to the next metallicity node: the mean of the two node values in log f. Halfway to the
    # next temperature node: (-1, 9, 9, -1) / 16 of the four nodes around, written out by hand.
    # Swapping two axes in the decode breaks one of these.
    a = t.logf(row)
    mid_z = 10.0 ** (t.axes["log Z"][i_z] + 0.4)
    want = 0.5 * (node + a[0, i_n, i_z + 1, i_t])
    assert np.log10(t.fraction("O", 6, [nh], [temp], [mid_z], 0.0)[0]) == pytest.approx(want, abs=1e-9)
    mid_t = 10.0 ** (t.axes["log T"][i_t] + 0.05)
    want = float(np.dot([-1, 9, 9, -1], a[0, i_n, i_z, i_t - 1 : i_t + 3])) / 16
    assert abs(want - 0.5 * (node + a[0, i_n, i_z, i_t + 1])) >= 0.0099
    assert np.log10(t.fraction("O", 6, [nh], [mid_t], [z], 0.0)[0]) == pytest.approx(want, abs=1e-9)
    # Between z = 0 and 0.5: the parabola in ln(1 + z) through the nodes 0, 0.5 and 1.
    x = np.log1p([0.0, 0.5, 1.0])
    want = np.polyval(np.polyfit(x, a[:3, i_n, i_z, i_t], 2), np.log1p(0.25))
    assert np.log10(t.fraction("O", 6, [nh], [temp], [z], 0.25)[0]) == pytest.approx(want, abs=1e-9)
    # All oxygen stages of a CGM cell sum to one within the u8 step.
    total = sum(t.fraction("O", s, [nh], [temp], [z], 0.0)[0] for s in range(1, 10))
    assert total == pytest.approx(1.0, abs=0.06)
    # Below the floor on every corner: exactly zero, as the engine returns.
    assert t.fraction("O", 9, [1.0], [1.0e3], [1.0], 0.0)[0] == 0.0
    assert t.fraction("O", 6, [0.0], [1.0e5], [1.0], 0.0)[0] == 0.0


def test_leave_one_out_with_the_cubic_and_the_linear_rule():
    x = np.array([0.0, 0.5, 1.0, 2.0, 3.0])  # the redshift nodes: not uniform
    line = np.stack([2.0 - 0.3 * x, -1.0 + 0.1 * x], axis=1)
    live = np.ones_like(line, dtype=bool)
    assert np.allclose(vil.leave_one_out(line, live, x, 0), 0.0, atol=1e-12)
    u = np.arange(7) * 0.2
    parabola = (-0.5 * u**2)[:, None]
    alive = np.ones((7, 1), dtype=bool)
    err = vil.leave_one_out(parabola, alive, u, 0, vil.linear)
    assert np.allclose(err, -0.5 * 0.2**2) and err.size == 5
    assert np.allclose(vil.leave_one_out(parabola, alive, u, 0), 0.0, atol=1e-12)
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


def test_tracked_ratios_use_the_cells_own_hydrogen_and_the_right_metal_column(tmp_path):
    h5py = pytest.importorskip("h5py")
    # GFM_Metals: H, He, C, N, O, Ne, Mg, Si, Fe, other. Every metal differs, and so does X_H.
    metals = np.array([[0.70, 0.27, 1e-3, 2e-3, 3e-3, 4e-3, 5e-3, 6e-3, 7e-3, 0.0],
                       [0.50, 0.40, 0.0, 2e-3, 3e-3, 4e-3, 5e-3, 6e-3, 7e-3, 0.0]])
    with h5py.File(tmp_path / "s.hdf5", "w") as f:
        f["PartType0/GFM_Metals"] = metals
    masses = {"C": 12.0, "N": 14.0, "O": 16.0, "Ne": 20.0, "Mg": 24.0, "Si": 28.0, "Fe": 56.0}
    got = vil.tracked_number_ratios(tmp_path / "s.hdf5", np.array([1, 0, 1]), masses)
    for k, el in enumerate(masses):
        for cell, x_h, want in ((0, 0.50, 1e-3 * (k + 1)), (1, 0.70, 1e-3 * (k + 1))):
            if el == "C" and cell == 0:
                assert np.isnan(got[el][cell])  # no carbon recorded: the solar ratio is used instead
            else:
                assert got[el][cell] == pytest.approx(want / x_h * 1.00794 / masses[el], rel=1e-12)
        assert got[el][2] == pytest.approx(got[el][0], nan_ok=True)


def test_abundance_offset_weights_cells_by_the_column():
    # Twice the reference ratio everywhere is log10(2), whatever the columns.
    ref = np.array([1e-4, 3e-4])
    assert vil.abundance_offset(np.array([1.0, 5.0]), 2 * ref, ref) == pytest.approx(math.log10(2.0))
    # Columns 3 and 1 with ratios 1 and 1/2 of the reference: 4 against 3 + 2.
    assert vil.abundance_offset(np.array([3.0, 1.0]), ref * [1.0, 0.5], ref) == pytest.approx(math.log10(4 / 5))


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
            if vil.tests_synthesis(r):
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
    # The rays read the shipped table, or the 10-element one whose rows it still holds byte for byte.
    t = vil.StageTable()
    ten = {"H", "H2", "He", "C", "N", "O", "Ne", "Mg", "Si", "S", "Fe"}
    first = hashlib.sha256(t.q[[i for (el, _), i in t.rows.items() if el in ten]].tobytes()).hexdigest()
    assert p["stage_table_raw_sha256"] in {t.meta["raw_sha256"], first}
    assert len(p["commit"]) == 40 and len(p["snapshot_sha256"]) == 64 and len(p["trident_table_sha256"]) == 64


def test_saved_tables_and_figure_are_the_ones_the_json_gives(tmp_path):
    rep = saved()
    pytest.importorskip("matplotlib")
    vil.write_outputs(rep, tmp_path)
    for suffix in ("md", "tsv"):
        assert (tmp_path / f"{vil.STEM}.{suffix}").read_text() == (RESULTS / f"{vil.STEM}.{suffix}").read_text()
    for suffix in ("png", "pdf"):
        assert (RESULTS / f"{vil.STEM}.{suffix}").stat().st_size > 10_000


def saved_solar_scaled() -> dict:
    return json.loads((RESULTS / f"{vil.SOLAR_SCALED_STEM}.json").read_text())


def test_solar_scaled_results_meet_the_same_tolerances_and_use_the_engine_table():
    rep, cat = saved_solar_scaled(), catalog()
    ten = {"Na", "Al", "P", "Ar", "Ca", "Ti", "Cr", "Mn", "Ni", "Zn"}
    assert set(vil.LOG_ABUND_NO_ENGINE_ION) == ten | {"S"}
    assert {cat[i]["element"] for i in vil.SOLAR_SCALED_LINES} == ten - {"Ni"}
    assert [r["impact_kpc"] for r in rep["rays"]] == list(vil.IMPACTS_KPC)
    for ray in rep["rays"]:
        assert [r["line_id"] for r in ray["rows"]] == vil.SOLAR_SCALED_LINES
        for r in ray["rows"]:
            assert r["f"] == float(cat[r["line_id"]]["f"]) and r["abundance_source"] == "solar_scaled"
            assert "no_dust_depletion" in r["notes"], r["line_id"]
            assert abs(r["closure_dex"]) <= vil.CLOSURE_TOL_DEX, r["line_id"]
            # Lines Trident's list lacks have no Trident f and say so.
            assert ("f_trident" in r) != r.get("trident_line_missing", False), r["line_id"]
            if vil.tests_synthesis(r):
                assert abs(r["ew_synthesis_ratio"] - 1.0) <= vil.SYNTH_TOL, r["line_id"]
    assert rounded(rep["summary"]) == rounded(vil.summarize(rep["rays"]))
    assert rep["provenance"]["stage_table_raw_sha256"] == vil.StageTable().meta["raw_sha256"]


def test_the_document_quotes_the_solar_scaled_and_nickel_results():
    doc, rep = document(), saved_solar_scaled()
    s, rows = rep["summary"], [{r["line_id"]: r for r in ray["rows"]} for ray in rep["rays"]]
    na, solar = rows[0]["NaI_5891"], rep["provenance"]["trident_solar_abundance"]
    fits = sum(vil.tests_synthesis(r) for ray in rows for r in ray.values())
    ni = json.loads((RESULTS / "ni2_ion_balance.json").read_text())
    node, shift, rays = ni["log_fractions"], dict(ni["largest_shift_dex"]), ni["rays"]
    off = max(abs(r["logN"]["Ni II"]["no_charge_exchange"] - r["logN"]["Ni II"]["direct"]) for r in rays.values())
    moved = {b: max(abs(r["logN"]["Ni II"][v] - r["logN"]["Ni II"]["direct"])
                    for v in ("rates_times_3", "rates_over_3")) for b, r in rays.items()}
    ti, cr, zn = (node["CHIANTI ioneq, collisional"][k] - node["c23.01"][k] for k in ("Ti II", "Cr II", "Zn II"))
    ni2 = shift.pop("Ni II")
    back, lower = dict(ni["largest_shift_reverse_dex"]), {b: r["logN"]["Ni II"]["direct"] - r["logN"]["Ni II"]["with_reverse_rates"]
                                                          for b, r in rays.items()}
    assert back.pop("Ni II") == pytest.approx(max(lower.values()), abs=0.002) and max(back.values()) < ni["max_shift_dex"]
    assert ni2 > ni["max_shift_dex"] > max(v for k, v in shift.items() if k != "Fe II")
    for quoted in (
        f"{s['arm_a_metal_comparisons']} comparisons with log N above 11: median |difference| "
        f"{s['arm_a_median_abs_dlogN']:.2f} dex, largest {s['arm_a_max_abs_dlogN']:.2f} dex, "
        f"{s['arm_a_within_0p3_dex']} within 0.3 dex",
        f"{fits} of the {s['comparisons']} line and ray pairs", f"largest {100 * s['arm_b_max_abs_ew_diff']:.2f}%",
        f"Na I at 20 kpc is {na['dlogN']:.2f} dex, of which {na['dlogN_abundance']:.2f} dex is abundance",
        "Al II {}, Al III {}, Ca II {}, Zn II {}".format(*(", ".join(f"{r[i]['dlogN']:+.2f}" for r in rows) for i in
                                                          ("AlII_1670", "AlIII_1854", "CaII_3934", "ZnII_2026"))),
        f"Na/H = {solar['Na']:.2e}".replace("e-06", "e-6"),
        f"moves by up to {ni2:.2f} dex (150 kpc; {moved['100.0']:.2f} dex at 100 kpc, {moved['20.0']:.2f} dex at 20 kpc)",
        f"and by {off:.2f} dex at 100 kpc with charge exchange off",
        f"The other {len(shift) - 1} ions move by at most {max(shift.values()):.2f} dex (Cr III)",
        f"falls by {lower['150.0']:.2f} dex at 150 kpc, {lower['100.0']:.2f} dex at 100 kpc and {lower['20.0']:.2f} dex at 20 kpc; "
        f"the other {len(back) - 1} ions move by at most {max(back.values()):.2f} dex (Cr III)",
        f"rate added | {node['c23.01, with reverse rates']['Ni II']:.2f} |",
        f"| Shipped table | {node['shipped table']['Ni II']:.2f} |",
        f"no charge exchange | {node['c23.01, no charge exchange']['Ni II']:.2f} |",
        f"(no charge exchange) | {node['CHIANTI ioneq, collisional']['Ni II']:.2f} |",
        f"Mazzotta et al. (1998) collisional equilibrium | {node['Mazzotta et al. 1998, collisional']['Ni II']:.2f} |",
        f"slab 100 pc deep | {node['c23.01, 100 pc slab']['Ni II']:.2f} |",
        f"| Trident `hm2012_ss_hr` | {node['Trident hm2012_ss_hr']['Ni II']:.2f} |",
        f"(log f = {node['Trident hm2012_ss_hr']['H I']:.2f} in Trident's table, {node['shipped table']['H I']:.2f} here)",
        "{:.2e} s^-1 against {:.2e} s^-1".format(*(ni["ni2_ionization_rate_s"][k] for k in
                                                  ("c23.01, 100 pc slab", "c23.01"))).replace("e-08", "e-8"),
        f"Ti II, Cr II and Zn II are {ti:.2f}, {cr:.2f} and {zn:.2f} dex lower",
    ):
        assert quoted in doc, quoted


def test_a_line_black_across_the_window_does_not_count_as_a_synthesis_test():
    full = vil.window_ma(1215.67)
    row = {"lambda_a": 1215.67, "ew_synthesis_ratio": 1.0}
    assert full == pytest.approx(1e3 * 1215.67 * 1200.5 / 299792.458)
    assert not vil.tests_synthesis({**row, "ew_mA_halosight": full})
    assert vil.tests_synthesis({**row, "ew_mA_halosight": 0.9 * full})
    assert not vil.tests_synthesis({**row, "ew_mA_halosight": 0.5})
    assert not vil.tests_synthesis({"lambda_a": 1215.67, "ew_mA_halosight": 100.0})
    assert saved()["summary"]["arm_b_window_filled"] == ["HI_1215 at 20 kpc"]


def document() -> str:
    """The page with every run of whitespace as one space, so a line break never hides a number."""
    return " ".join((ROOT / "docs" / "IONS_AND_LINES.md").read_text(encoding="utf-8").split())


def test_the_document_quotes_each_line_and_ray_it_discusses():
    doc, rep = document(), saved()
    rays = rep["rays"]
    rows = [{r["line_id"]: r for r in ray["rows"]} for ray in rays]

    def offsets(line):
        return [r[line]["dlogN"] for r in rows]

    def triple(line):
        return ", ".join(f"{v:+.2f}".replace("+0.00", "0.00").replace("-0.00", "0.00") for v in offsets(line))

    def low_high(lines):
        v = sorted(abs(x) for line in lines for x in offsets(line))
        return f"{v[0]:.2f} to {v[-1]:.2f} dex"

    def parts(line):
        return [r[line]["dlogN_abundance"] for r in rows]

    def ionization(row):
        return row["dlogN"] - row["dlogN_abundance"]

    def three(key):
        return ", ".join(f"{ray[key]:.2f}" for ray in rays)

    hi = [abs(ray["logN_hi_halosight_snapshot"] - ray["logN_hi_halosight_table"]) for ray in rays]
    ne7 = [r["NeVII_465"]["ew_mA_halosight"] / r["NeVII_465"]["ew_mA_trident_hm2012"] for r in rows]
    neon = parts("NeVII_465") + parts("NeVIII_770")
    near, lyb, n7 = rows[0], rows[0]["HI_1025"], rows[0]["NeVII_465"]
    arm_b = sorted(r["ew_mA_halosight"] for ray in rays for r in ray["rows"] if vil.tests_synthesis(r))
    solar = rep["provenance"]["trident_solar_abundance"]
    s = rep["summary"]
    nist = (RESULTS / "nist_asd_Ne_VII_465.tsv").read_text().splitlines()
    nist_f, nist_grade = nist[1].split("\t")[5].strip('"'), nist[1].split("\t")[6]
    for quoted in (
        "({}, {} and {} cells; log N_H = ".format(*(ray["num_cells"] for ray in rays)) + three("log_total_nh"),
        f"Mg X {triple('MgX_609')}", f"O IV {triple('OIV_787')}", f"O VI {triple('OVI_1031')}",
        f"Sulfur is {low_high(['SVI_933'])} lower in S VI",
        f"{math.log10(solar['S'] / 10.0**-4.88):.3f} dex is the solar ratio",
        f"Trident S/H = {solar['S']:.2e}".replace("e-05", "e-5"),
        f"N/H = {solar['N']:.2e}".replace("e-05", "e-5"),
        f"N V is {low_high(['NV_1238'])} lower",
        f"Ne VII and Ne VIII {low_high(['NeVII_465', 'NeVIII_770'])} higher",
        f"Si III {near['SiIII_1206']['dlogN']:.2f}, N II {near['NII_1083']['dlogN']:.2f} and "
        f"C III {near['CIII_977']['dlogN']:.2f} dex", f"O I {rows[1]['OI_1302']['dlogN']:+.2f} dex at 100 kpc",
        f"of which {-np.mean(parts('NV_1238')):.2f} dex is abundance",
        f"abundance alone gives {np.mean(neon):.2f} dex",
        "of which ionization is {:+.2f}, {:+.2f} and {:+.2f} dex".format(
            *(ionization(near[i]) for i in ("SiIII_1206", "NII_1083", "CIII_977"))),
        f"of which ionization is {ionization(rows[1]['OI_1302']):+.2f} dex",
        f"log N = {three('logN_hi_halosight_table')} from the FG20 table and {three('logN_hi_trident_hm2012')}",
        f"neutral fraction) gives {three('logN_hi_halosight_snapshot')}",
        f"differ by {hi[0]:.2f}, {hi[1]:.2f} and {hi[2]:.2f} dex in log N(H I)",
        f"{rays[2]['logN_hi_trident_hm2012'] - rays[2]['logN_hi_halosight_table']:.2f} dex less H I",
        f"{min(ne7):.1f} to {max(ne7):.1f} times stronger",
        f"{n7['ew_mA_halosight']:.0f} against {n7['ew_mA_trident_hm2012']:.0f} mA at 20 kpc",
        f"a factor of {n7['f'] / n7['f_trident']:.1f} in f and {n7['dlogN']:.2f} dex",
        f"differ by a factor of {n7['f'] / n7['f_trident']:.1f}",
        f"f = {n7['f']:g} (Verner et al. 1996), Trident's list has {n7['f_trident']:g}",
        f"f = {float(nist_f):.3f} with accuracy grade {nist_grade}",
        f"{lyb['ew_mA_halosight']:.0f} against {lyb['ew_mA_trident_hm2012']:.0f} mA for {lyb['dlogN']:+.2f} dex",
        f"{lyb['gamma'] / 1e8:.3f}e8", f"{lyb['gamma_trident'] / 1e7:.2f}e7",
        f"Over {s['arm_b_comparisons']} comparisons, from {arm_b[0]:.1f} mA (S II 1259) to {arm_b[-1]:.0f} mA "
        "(damped Ly-beta, inside the window)",
        f"the {s['c17_comparisons']} metal columns of the 16 engine ions with log N above 11",
        f"median of {s['c17_median_abs_dlogN']:.2f} dex and at most {s['c17_max_abs_dlogN']:.2f} dex (O I at 150 kpc)",
    ):
        assert quoted in doc, quoted
    assert max(neon) - min(neon) < 0.01  # one number describes all six
    assert arm_b[-1] == lyb["ew_mA_halosight"] and arm_b[0] == rows[1]["SII_1259"]["ew_mA_halosight"]
    # Width beyond the window edge from the Lorentz wing of the column, tau = a / v^2.
    v = np.geomspace(vil.V_MAX_KMS, 1e6, 20001)
    outside = {}
    for ray in rays:
        for r in ray["rows"]:
            lam_cm = r["lambda_a"] * 1e-8
            a = 0.0265400 * r["f"] * 10.0 ** r["logN_halosight"] * lam_cm**2 * r["gamma"] / (4 * np.pi**2) * 1e-10
            y = 1.0 - np.exp(-a / v**2)
            wing = 2e3 * float(np.sum(0.5 * (y[1:] + y[:-1]) * np.diff(v))) * r["lambda_a"] / vil.C_KMS
            outside[r["line_id"], ray["impact_kpc"]] = wing / (wing + r["ew_mA_halosight"])
    del outside["HI_1215", 20.0]
    beta, alpha = outside.pop(("HI_1025", 20.0)), outside.pop(("HI_1215", 100.0))
    assert f"about {100 * beta:.0f}% of Ly-beta at 20 kpc and {100 * alpha:.0f}% of Ly-alpha at 100 kpc" in doc
    assert max(outside.values()) < 0.02 and "less than 2% of every other line" in doc
    left_out = [(r["line_id"], ray["impact_kpc"]) for ray in rays for r in ray["rows"] if not vil.tests_synthesis(r)]
    assert left_out == [("HI_1215", 20.0), ("OI_1302", 150.0), ("SII_1259", 150.0), ("FeII_1608", 150.0)]
    mid = json.loads((RESULTS / f"{vil.STEM}_grid_midpoints.json").read_text())["rows"]
    err = [(r["table"] - r["direct"], r) for r in mid if r["redshift"] == 0.25]
    assert f"(mean {np.mean([e for e, _ in err]):.2f} dex)" in doc
    worst = max(err, key=lambda x: abs(x[0]))[1]
    assert (worst["element"], worst["stage"], worst["log_nh"], worst["log_t"]) == ("O", 4, -2.9, 4.25)
    assert f"log f = {worst['table']:.2f} and CLOUDY gives {worst['direct']:.2f}" in doc


def test_the_document_counts_the_line_list_as_it_is():
    doc, rows = document(), list(catalog().values())
    lam = [float(r["lambda_vac_A"]) for r in rows]
    by, kind = Counter(r["source"] for r in rows), Counter(r["kind"] for r in rows)
    excited = [r for r in rows if float(r["e_lower_cm1"]) > 0]
    table = {el for el, _ in vil.StageTable().rows}
    assert {r["element"] for r in rows} <= table
    abundance = {"H", *vil.TNG_METAL_COLUMN, *vil.LOG_ABUND_NO_ENGINE_ION}
    ground = [r for r in rows if float(r["e_lower_cm1"]) == 0]
    ions = json.loads((vil.DATA / "cloudy_ions_c23_fg20_meta.json").read_text())["ions"]
    c17 = [r for r in ground if r["element"] + vil.ROMAN[int(r["stage"]) - 1] in ions]
    assert all(r["element"] in abundance for r in ground)
    assert {r["stage"] for r in ground if r["element"] == "Ni"} == {"2"}
    pinned = (ROOT / "crates/cgs-core/tests/data/line_catalog/disagreements_v1.tsv").read_text().splitlines()
    for quoted in (
        f"{len(rows)} lines of {len({(r['element'], r['stage']) for r in rows})} ions of "
        f"{len({r['element'] for r in rows})} elements, {min(lam):.2f} to {max(lam):.2f} A",
        f"Table 2 | {by['Morton2003']} |", f"Table 1 | {by['Verner1996']} |", f"Database 5.12 | {by['NIST_ASD']} |",
        f"{sum(r['element'] in abundance and r['element'] != 'Ni' for r in ground)} lines under `c23-fg20`, {len(c17)} under `c17-fg11`",
        f"{len(excited)} absorb from an excited level",
        f"{sum(r['element'] == 'Ni' for r in ground)} are Ni II lines",
        f"{Counter(r['gamma_kind'] for r in rows)['A_ki']} lines carry only", f"{kind['multiplet']} are unresolved",
        f"({sum(not line.startswith('#') for line in pinned) - 1} rows)",
    ):
        assert quoted in doc, quoted


def test_the_document_states_what_the_shipped_tables_hold():
    """Direct CLOUDY runs, the molecular corner and c17.03 against c23.01, from the table files."""
    doc, t = document(), vil.StageTable()
    data = ROOT / "crates/cgs-core/tests/data/stage_table/direct_cloudy_c2301.tsv"
    runs = [line.split("\t") for line in data.read_text().splitlines() if not line.startswith("#")][1:]
    off = [abs(math.log10(t.fraction(el, int(st), [10 ** float(n)], [10 ** float(lt)], [10 ** float(m)], float(z))[0])
               - float(want))
           for z, n, m, lt, el, st, want in runs if float(want) >= -12.0 + 12.0 / 255]
    assert (f"{len({tuple(r[:4]) for r in runs})} direct single-model runs, {len(off):,} values above the floor, "
            f"worst difference {max(off):.4f} dex") in doc
    rows = [t.rows[("C", s)] for s in range(1, 8)]
    carbon = sum(np.where(t.q[r] > 0, 10.0 ** t.logf(r), 0.0) for r in rows)
    assert f"(carbon {carbon.min():.3f} at the densest" in doc
    meta = json.loads((vil.DATA / "cloudy_ions_c23_fg20_meta.json").read_text())
    assert f"{meta['provenance']['model_wall_hours']} hours" in doc and "102,480 models" in doc
    old, new = (np.fromfile(vil.DATA / f, np.uint8).reshape(meta["shape"]).astype(int)
                for f in ("cloudy_ions_16.bin", "cloudy_ions_16_c23_fg20.bin"))
    hot = np.ix_(range(16), range(5), t.axes["log nH"] > 0.99, range(6), t.axes["log T"] > 4.99)
    steps = np.where((old[hot] > 0) & (new[hot] > 0), abs(old[hot] - new[hot]), 0)
    beyond = np.argwhere(steps > 1)
    assert {meta["ions"][i] for i in beyond[:, 0]} == {"OVIII"}
    temps = t.axes["log T"][t.axes["log T"] > 4.99][beyond[:, 4]]
    assert (f"O VIII differs by up to {steps.max() * 12 / 255:.2f} dex in {len(beyond)} cells at log T "
            f"{temps.min():.1f} to {temps.max():.1f}") in doc


def test_the_document_states_the_fg20_rates():
    spec = importlib.util.spec_from_file_location("grid", ROOT / "scripts" / "cloudy_c23_fg20_grid.py")
    grid = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(grid)
    if not grid.FG20_FILE.exists():
        pytest.skip("the FG20 spectrum is not redistributed here")
    doc = document()
    rate = {z: grid.fg20_photoion_params(z)[0] for z in (0.0, 0.5, 1.0, 2.0, 3.0)}
    for z in (0.0, 0.5):
        assert f"{rate[z]:.2e} s^-1 at z = {z:g}" in doc
    assert f"rises by {math.log10(rate[0.5] / rate[0.0]):.2f} dex" in doc
    # Shift of the shielding density: where each coefficient set attenuates by half.
    log_n = np.linspace(-4.0, 0.0, 40001)
    half = {(z, mode): log_n[np.argmin(np.abs(grid.rahmati13_atten(log_n, 4.0, z, shielding=mode) - 0.5))]
            for z in rate for mode in ("temet-fg09", "fg20-derived")}
    shift = [half[z, "temet-fg09"] - half[z, "fg20-derived"] for z in rate]
    assert (f"{shift[0]:+.2f} dex at z = 0 and by {max(shift[1:]):.2f} to {min(shift[1:]):.2f} dex at z = 0.5 to 3"
            in doc)
    zs = np.arange(0.0, 3.001, 0.02)
    exact = [math.log10(grid.fg20_photoion_params(float(z))[0]) for z in zs]
    err = np.abs(np.interp(zs, list(rate), [math.log10(v) for v in rate.values()]) - exact)
    assert f"{err.max():.3f} dex in log Gamma_HI at z = {zs[err.argmax()]:.2f}" in doc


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
    sources = {
        "line_synthesis.rs": ROOT / "crates/cgs-core/tests/line_synthesis.rs",
        "stage_table.rs": ROOT / "crates/cgs-core/tests/stage_table.rs",
        "thor_salsa_validation.rs": ROOT / "crates/cgs-core/tests/thor_salsa_validation.rs",
        "line_catalog.rs": ROOT / "crates/cgs-core/tests/line_catalog.rs",
        "tracked_abundances.rs": ROOT / "crates/cgs-core/tests/tracked_abundances.rs",
        "hi_ionization_consistency.rs": ROOT / "crates/cgs-core/tests/hi_ionization_consistency.rs",
        "ionization.rs": ROOT / "crates/cgs-core/src/ionization.rs",
        "voigt.rs": ROOT / "crates/cgs-core/src/voigt.rs",
        "test_validate_ions_lines.py": Path(__file__),
        "test_cloudy_c23_fg20_grid.py": ROOT / "scripts/tests/test_cloudy_c23_fg20_grid.py",
    }
    code = "\n".join(p.read_text(encoding="utf-8") for p in sources.values())
    named = set(re.findall(r"::([a-z][a-z0-9_]{8,})`", doc))
    assert len(named) >= 20
    for name in named:
        assert re.search(rf"\b(fn|def) {name}\(", code), f"docs/IONS_AND_LINES.md names a test that does not exist: {name}"
