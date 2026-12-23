"""The hosted-map harness must model the documented server: no kernel cut, coarse grids for wide cells."""

from __future__ import annotations

import importlib.util
import math
import types
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def vhm():
    spec = importlib.util.spec_from_file_location("validate_hires_maps", ROOT / "scripts" / "validate_hires_maps.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _cells(vhm, xy, h):
    """Unit-mass cells at (x, y) kpc with support radius h, face-on frame."""
    n = len(h)
    pos = np.column_stack([np.asarray(xy, float), np.zeros(n)])

    def uvw(_view, shift=(0.0, 0.0, 0.0)):
        p = pos - np.asarray(shift)
        return p[:, 0], p[:, 1], p[:, 2]

    one = np.ones(n)
    return types.SimpleNamespace(
        h=np.asarray(h, float), m=one, nh=one, vol=one * vhm.VOLC, T=1e5 * one, Z=0.3 * one, ok=one > 0, uvw=uvw
    )


def test_wide_cells_are_drawn_in_full(vhm) -> None:
    # 1 kpc pixels; a 24 pixel cut would leave everything past 24 kpc empty and make the centre too bright
    for h in (30.0, 47.0, 60.0, 200.0):
        half, n = 256.0, 512
        lin = 10.0 ** vhm.brute_fast(_cells(vhm, [(0.0, 0.0)], [h]), "face", half, n, ["nH"])["nH"]
        assert np.isfinite(lin).sum() == pytest.approx(math.pi * h * h, rel=0.02)
        assert np.nansum(lin) / vhm.KPC_TO_CM / vhm.VOLC == pytest.approx(1.0, abs=1e-6)
        yy, xx = np.mgrid[0:n, 0:n] - (n - 1) / 2
        want = vhm.kern(np.hypot(xx, yy) / h) / (vhm._kern_area() * h * h)
        assert np.allclose(np.nan_to_num(lin) / vhm.KPC_TO_CM / vhm.VOLC, want, rtol=0, atol=2e-4 * want.max())


def test_cells_partly_in_view_keep_their_outside_weight(vhm) -> None:
    for h in (10.0, 100.0):  # pixel-sum and integral normalisation
        out = vhm.brute_fast(_cells(vhm, [(32.0, 0.0)], [h]), "face", 32.0, 64, ["nH"])["nH"]
        inside = np.nansum(10.0**out) / vhm.KPC_TO_CM / vhm.VOLC
        full = 10.0 ** vhm.brute_fast(_cells(vhm, [(32.0, 0.0)], [h]), "face", 160.0, 320, ["nH"])["nH"]
        assert inside == pytest.approx(np.nansum(full[128:192, 128:192]) / vhm.KPC_TO_CM / vhm.VOLC, rel=1e-5)


def test_brute_force_verdict_allows_the_documented_coarse_error_only(vhm) -> None:
    small, wide = _cells(vhm, [(0.0, 0.0)], [40.0]), _cells(vhm, [(0.0, 0.0)], [200.0])
    for cells, coarse in ((small, False), (wide, True)):
        ref, allowed = vhm.brute_fast(cells, "face", 128.0, 256, ["nH", "T"], allowance=True)
        assert (allowed["nH"].max() > 0) == coarse
        lin, peak = 10.0 ** ref["nH"], 10.0 ** np.nanmax(ref["nH"])
        mask = lin > 0.3 * peak  # fainter pixels of a lone cell exceed COARSE_P99_MAX
        some = np.zeros_like(mask)
        some[::4] = True
        # nH: a fraction of the peak; T is a ratio of two such sums, so it may be off by twice that
        for f, off, ok in (
            ("nH", 0.0, True),
            ("nH", np.log10(1 + some * 0.003 * peak / lin), coarse),
            ("nH", np.log10(1 + some * 0.008 * peak / lin), False),
            ("nH", math.log10(1.003), False),  # the same offset everywhere is a bias, not upsampling error
            ("T", some * math.log10(1.007), coarse),
        ):
            assert vhm.brute_verdict(ref[f] + off, ref[f], allowed[f], mask)[0] == ok, (coarse, f)


def test_brute_force_verdict_has_a_ceiling_however_large_the_allowance(vhm) -> None:
    ref, mask = np.full((64, 64), 20.0), np.ones((64, 64), bool)
    some = np.zeros_like(ref)
    some[::4] = 1.0
    allowed = np.full_like(ref, 0.1)  # many wide cells on every pixel
    for off, ok in ((0.004, True), (0.02, False)):
        assert vhm.brute_verdict(ref + some * off, ref, allowed, mask)[0] == ok, off


def test_mass_bounds_count_every_cell_that_reaches_the_view(vhm) -> None:
    # support 100 kpc, centre 60 kpc outside a 40 kpc view: it paints the view, a 24 pixel cut says it does not
    assert vhm.ref_mass_bounds(_cells(vhm, [(80.0, 0.0)], [100.0]), "face", 20.0, 40) == (0.0, 1.0)


def _map(vals, coarse):
    return {"vals": np.asarray(vals, np.float32), "map": {"coarse_cells": coarse}}


def test_same_grid_is_strict_without_coarse_cells_and_bounded_with_them(vhm) -> None:
    wide = np.full((2500, 2500), 20.0)
    tight = np.full((500, 500), 20.0)
    assert vhm.same_grid(_map(wide, 0), _map(tight, 0))["ok"]
    some = np.zeros_like(tight)
    some[::4] = 1.0
    off = tight + some * math.log10(1.003)  # 0.3 percent, under the documented 0.41 percent
    assert not vhm.same_grid(_map(wide, 0), _map(off, 0))["ok"]
    assert vhm.same_grid(_map(wide, 5), _map(off, 0))["ok"]
    assert not vhm.same_grid(_map(wide, 5), _map(tight + some * math.log10(1.005), 0))["ok"]
    # the same offset everywhere is a bias, not upsampling error
    assert not vhm.same_grid(_map(wide, 5), _map(tight + math.log10(1.003), 0))["ok"]
    hole = tight.copy()
    hole[3, 3] = np.nan
    assert not vhm.same_grid(_map(wide, 5), _map(hole, 5))["ok"]


def test_coverage_mismatch_sees_paint_and_holes_but_not_the_faint_rim(vhm) -> None:
    ref = np.array([20.0, 20.0, np.nan, 16.0])
    assert vhm.coverage_mismatch(ref.copy(), ref) == (0, 0)
    assert vhm.coverage_mismatch(np.array([20.0, np.nan, 19.0, np.nan]), ref) == (1, 1)


def test_harness_constants_match_the_documentation(vhm) -> None:
    doc = (ROOT / "docs" / "SPH_DEPOSITION.md").read_text(encoding="utf-8")
    assert f"`DIRECT_SUPPORT_PIX` ({vhm.DIRECT_SUPPORT_PIX}) pixels" in doc
    assert f"measured {vhm.COARSE_PEAK_ERR * 100:g} percent" in doc
    api = (ROOT / "docs" / "MAPS_API.md").read_text(encoding="utf-8")
    assert "no longer cuts a cell's kernel at 24 pixels" in api
