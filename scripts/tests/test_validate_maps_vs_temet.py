"""scripts/validate_maps_vs_temet.py: skips without temet, and the committed side-by-side results stay pinned.

The results under benchmarks/results/ were made with temet 0.9.2 on the real cells of TNG50-1 subhalo 488530
(619,251 cells in a 200 kpc view, 256 pixels); nothing here needs temet or a server.
"""

import json
import pathlib
import sys

import numpy as np
import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import validate_maps_vs_temet as v  # noqa: E402

RESULTS = ROOT / "benchmarks" / "results"


def cases(name):
    return {c["case"]: c for c in json.loads((RESULTS / name).read_text())["cases"]}


def test_without_temet_nothing_is_compared_and_the_exit_is_clean(monkeypatch, tmp_path, capsys):
    monkeypatch.setitem(sys.modules, "temet", None)  # makes `import temet...` raise ImportError
    out = tmp_path / "r.json"
    assert v.main(["compare", "--server", "http://127.0.0.1:9", "--bundle", "none.cgs1", "--out", str(out)]) == 0
    assert "temet is not installed" in capsys.readouterr().out
    assert not out.exists()


def test_diff_stats_counts_pixels_only_one_map_fills():
    a = np.array([1.0, 2.0, np.nan, 4.0])
    b = np.array([1.5, np.nan, 3.0, 4.0])
    r = v.diff_stats(a, b)
    assert (r["both"], r["only_halosight"], r["only_temet"]) == (2, 1, 1)
    assert r["abs_max"] == 0.5 and r["median"] == -0.25


def test_reference_histo_keeps_cells_by_centre_only():
    pytest.importorskip("scipy")
    pos = np.array([[0.2, 0.2, 0.9], [0.2, 0.2, 1.1], [-0.3, 0.4, 0.0]])
    mass, q = np.array([1.0, 10.0, 2.0]), np.array([5.0, 50.0, 7.0])
    sigma, mean = v.temet_histo(pos, mass, q, [0, 0, 0], 2.0, 2.0, 2)
    assert sigma[1, 1] == 1.0 and sigma[1, 0] == 2.0 and sigma.sum() == 3.0  # the cell at z = 1.1 is out
    assert mean[1, 1] == 5.0
    assert v.temet_histo(pos, mass, q, [0, 0, 0], 2.0, 4.0, 2, "max")[1][1, 1] == 50.0


def test_committed_results_pin_the_agreement_with_temet():
    c = cases("maps_vs_temet_tng50_488530.json")
    assert all("error" not in row for row in c.values()), [k for k, row in c.items() if "error" in row]
    # headline: column density with the same smoothing in both tools
    same = c["column N_H, same support"]
    assert same["abs_median"] < 0.002 and same["abs_p99"] < 0.05 and abs(same["total_ratio"] - 1) < 1e-5
    assert c["column N_H, temet preset"]["abs_median"] < 0.0015
    # the presets are different maps: each tool at its own default is about ten times further apart
    assert c["column N_H, each at its default"]["abs_median"] > 5 * same["abs_median"]
    for name in ("gas surface density [Msun kpc^-2]", "gas surface density [g cm^-2]", "rho with method column"):
        assert c[name]["abs_median"] < 0.002 and abs(c[name]["total_ratio"] - 1) < 1e-5, name
    assert c["weighted T, same support"]["abs_median"] < 0.002
    # histo is temet's histo exactly, with and without a depth cut (float32 rounding only)
    for name in ("histo N_H, whole line of sight", "histo N_H, depth cut", "histo T, depth cut",
                 "histo maximum T, depth cut", "histo minimum T, depth cut"):  # fmt: skip
        row = c[name]
        assert (row["only_halosight"], row["only_temet"]) == (0, 0), name
        assert row["abs_max"] < 1e-5, name
    assert abs(c["histo N_H, depth cut"]["total_ratio"] - 1) < 1e-6
    # temet's own maximum and minimum rule is reproduced; a kernel edge can flip a pixel in float32
    for name in ("maximum T, temet rule", "minimum T, temet rule"):
        # the minimum rule has 6 such pixels: temet gives the server's value there when H changes by 3e-7
        assert c[name]["abs_p99"] < 1e-6 and c[name]["over_1e_4"] <= 6, name
    # maximum and minimum are a different definition in temet; the difference is recorded, not hidden
    assert c["maximum T"]["abs_median"] > 0.1 and c["minimum T"]["abs_median"] > 1.0


def test_committed_cell_sets_hold_the_catalogues_cells_and_mass():
    c = cases("maps_cell_sets_tng50_4.json")
    assert sorted(row["label"] for row in c.values()) == [
        "FoF halo 104", "FoF halo 2", "FoF halo 2", "Subhalo 2585", "Subhalo 504", "Subhalo 505",
    ]  # fmt: skip
    for name, row in c.items():
        assert row["cells_mapped"] == row["cells_catalogue"], name
        assert abs(row["mass_over_file"] - 1) < 1e-5 and abs(row["mass_over_catalogue"] - 1) < 1e-3, name
        # p95, not p99: at the rim of a halo that ends inside the map only the edge of one kernel is left, and the
        # exact kernel differs from temet there just as much (945 pixels holding 3e-5 of the mass)
        assert row["sphMap"]["abs_median"] < 0.002 and row["sphMap"]["abs_p95"] < 0.01, name
        assert row["sphMap"]["only_temet"] == 0, name


def test_committed_baseline_records_the_defects_on_main():
    c = cases("maps_vs_temet_tng50_488530_before_948fbecfb.json")
    depth = c["histo N_H, depth cut"]
    assert depth["only_halosight"] == 259 and 1.008 < depth["total_ratio"] < 1.009
    assert c["rho with method column"]["status"] == 400
    assert c["histo maximum T, depth cut"]["status"] == 400
