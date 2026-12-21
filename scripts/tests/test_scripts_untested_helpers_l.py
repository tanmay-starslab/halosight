"""Offline unit tests for R8 Track 5 Wave 5 PR B hardening:
- scripts/benchmark_astro_3dgs.py
- scripts/benchmark_salsa_accuracy.py
- scripts/qa_visual_suite.py

All tests run strictly offline with NO network access and NO browser launch.
"""

from __future__ import annotations

import argparse
import http.server
import importlib
import importlib.util
import json
import math
import os
import stat
import sys
import threading
import types
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import h5py
import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"


def _import_script(name: str) -> types.ModuleType:
    if str(SCRIPTS_DIR) not in sys.path:
        sys.path.insert(0, str(SCRIPTS_DIR))
    return importlib.import_module(name)


astro = _import_script("benchmark_astro_3dgs")
salsa = _import_script("benchmark_salsa_accuracy")


def _load_qa_module_offline(module_name: str = "qa_visual_suite_r8_l"):
    """Load scripts/qa_visual_suite.py without requiring playwright or a browser."""
    injected: dict[str, types.ModuleType] = {}
    if "playwright" not in sys.modules:
        pw_mod = types.ModuleType("playwright")
        pw_sync = types.ModuleType("playwright.sync_api")
        pw_sync.Frame = object
        pw_sync.Page = object
        pw_sync.Response = object
        pw_sync.sync_playwright = lambda: (_ for _ in ()).throw(
            RuntimeError("Browser launch forbidden in offline unit tests")
        )
        pw_mod.sync_api = pw_sync
        injected["playwright"] = pw_mod
        injected["playwright.sync_api"] = pw_sync
        sys.modules.update(injected)
    try:
        spec = importlib.util.spec_from_file_location(module_name, SCRIPTS_DIR / "qa_visual_suite.py")
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = mod
        spec.loader.exec_module(mod)
        return mod
    finally:
        for key in injected:
            sys.modules.pop(key, None)


def _write_minimal_hdf5_snap(
    path: Path,
    *,
    h: float = 0.7,
    z: float = 0.0,
    unit_len_cm: float = astro.KPC_IN_CM,
    unit_mass_g: float = 1.0e10 * astro.MSUN_IN_G,
    box_size: float | None = 100.0,
    coords: np.ndarray | None = None,
    masses: np.ndarray | None = None,
    mass_table: np.ndarray | None = None,
    hsml: np.ndarray | None = None,
) -> None:
    n = 4
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = h
        hdr.attrs["Redshift"] = z
        hdr.attrs["UnitLength_in_cm"] = unit_len_cm
        hdr.attrs["UnitMass_in_g"] = unit_mass_g
        if box_size is not None:
            hdr.attrs["BoxSize"] = box_size
        if mass_table is not None:
            hdr.attrs["MassTable"] = mass_table
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=np.ones((n, 3)) if coords is None else coords)
        if masses is not None:
            p0.create_dataset("Masses", data=masses)
        elif mass_table is None:
            p0.create_dataset("Masses", data=np.full(n, 1.0e-5))
        p0.create_dataset("SmoothingLength", data=np.full(n, 0.2) if hsml is None else hsml)


def _write_salsa_fixtures(
    tmp_path: Path,
    *,
    h: float = 0.6774,
    z: float = 0.0,
    density: np.ndarray | None = None,
    u_int: np.ndarray | None = None,
    xe: np.ndarray | None = None,
    metallicity: np.ndarray | None = None,
    coords: np.ndarray | None = None,
    geom: dict | bytes | str | None = None,
    thor_extra: dict | None = None,
    lut_meta: dict | None = None,
    lut_bytes: bytes | None = None,
    h5_attrs: dict | None = None,
    include_hydrogen: bool = True,
) -> tuple[Path, Path, Path, Path, Path]:
    n = 8
    cutout = tmp_path / "cutout.hdf5"
    with h5py.File(cutout, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["HubbleParam"] = h
        hdr.attrs["Redshift"] = z
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Density", data=np.full(n, 1e-4) if density is None else density)
        pt0.create_dataset("InternalEnergy", data=np.full(n, 1e3) if u_int is None else u_int)
        pt0.create_dataset("ElectronAbundance", data=np.full(n, 1.15) if xe is None else xe)
        pt0.create_dataset("GFM_Metallicity", data=np.full(n, 0.0127) if metallicity is None else metallicity)
        pt0.create_dataset("Coordinates", data=np.zeros((n, 3)) if coords is None else coords)

    grid_h5 = tmp_path / "grid_ions.hdf5"
    with h5py.File(grid_h5, "w") as hf:
        attrs = h5_attrs or {
            "redshift": np.array([0.0, 3.0]),
            "dens": np.array([-7.0, 4.0]),
            "metal": np.array([-3.0, 1.0]),
            "temp": np.array([3.0, 9.0]),
        }
        for k, v in attrs.items():
            hf.attrs[k] = v
        if include_hydrogen:
            hf.create_dataset("Hydrogen", data=np.full((1, 2, 2, 2, 2), -1.0, dtype=np.float64))

    lut_bin_path = tmp_path / "lut.bin"
    lut_bin_path.write_bytes(bytes([233] * 16) if lut_bytes is None else lut_bytes)

    meta_obj = (
        {
            "ions": ["HI"],
            "shape": [1, 2, 2, 2, 2],
            "logf_min": -12.0,
            "logf_max": 0.0,
            "redshifts": [0.0, 3.0],
        }
        if lut_meta is None
        else lut_meta
    )
    lut_meta_path = tmp_path / "lut_meta.json"
    lut_meta_path.write_text(json.dumps(meta_obj), encoding="utf-8")

    sl_npz = tmp_path / "sightline.npz"
    default_geom = {
        "start_kpc": [0.0, 0.0, -50.0],
        "end_kpc": [0.0, 0.0, 50.0],
        "n_los": [0.0, 0.0, 1.0],
        "b_kpc": 10.0,
    }
    geom_payload = json.dumps(default_geom) if geom is None else (
        json.dumps(geom) if isinstance(geom, dict) else geom
    )
    extra = {"logN_HI": np.array(14.5)} if thor_extra is None else thor_extra
    np.savez(sl_npz, geom=geom_payload, **extra)
    return cutout, grid_h5, lut_bin_path, lut_meta_path, sl_npz


# ---------------------------------------------------------------------------
# 1. benchmark_astro_3dgs.py
# ---------------------------------------------------------------------------


def test_astro_atomic_write_text_modes_and_cleanup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    target = tmp_path / "nested" / "report.json"
    old_umask = os.umask(0o022)
    try:
        astro._atomic_write_text(target, "first\n")
        assert target.read_text(encoding="utf-8") == "first\n"
        assert stat.S_IMODE(target.stat().st_mode) == 0o644

        os.chmod(target, 0o640)
        astro._atomic_write_text(target, "second\n")
        assert target.read_text(encoding="utf-8") == "second\n"
        assert stat.S_IMODE(target.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)

    before_entries = set(target.parent.iterdir())
    monkeypatch.setattr(astro.os, "replace", lambda _src, _dst: (_ for _ in ()).throw(OSError("boom")))
    with pytest.raises(OSError, match="boom"):
        astro._atomic_write_text(target, "third\n")
    assert set(target.parent.iterdir()) == before_entries
    assert target.read_text(encoding="utf-8") == "second\n"

    sym = tmp_path / "sym.txt"
    sym.symlink_to(target)
    with pytest.raises(ValueError, match="symlink"):
        astro._atomic_write_text(sym, "nope\n")


def test_astro_read_scalar_attr_handles_empty_nonfinite_and_strings() -> None:
    attrs = [
        {
            "empty": np.array([], dtype=np.float64),
            "nan": float("nan"),
            "inf": float("inf"),
            "txt": "nope",
            "flag": True,
            "np_flag": np.bool_(True),
            "cplx": 1 + 2j,
        },
        {"arr": np.array([2.5, 9.0]), "scalar": 0.7},
    ]
    assert (
        astro._read_scalar_attr(
            attrs, ("empty", "nan", "inf", "txt", "flag", "np_flag", "cplx"), default=1.25
        )
        == 1.25
    )
    assert astro._read_scalar_attr(attrs, ("empty", "arr"), default=0.0) == 2.5
    assert astro._read_scalar_attr(attrs, ("missing", "scalar"), default=0.0) == 0.7
    assert astro._read_scalar_attr(attrs, ("missing",), default=None) is None


def test_astro_load_hdf5_edge_cases(tmp_path: Path) -> None:
    for bad_hsml in (float("nan"), float("inf"), 0.0, -0.5, True):
        with pytest.raises(ValueError, match="hsml_to_sigma"):
            astro.load_hdf5_gas_particles(tmp_path / "unused.hdf5", hsml_to_sigma=bad_hsml)
    for bad_max in (0, -1, True):
        with pytest.raises(ValueError, match="max_particles"):
            astro.load_hdf5_gas_particles(tmp_path / "unused.hdf5", max_particles=bad_max)

    bad_h = tmp_path / "bad_h.hdf5"
    _write_minimal_hdf5_snap(bad_h, h=0.0)
    with pytest.raises(ValueError, match="HubbleParam"):
        astro.load_hdf5_gas_particles(bad_h)

    bad_mt = tmp_path / "bad_mt.hdf5"
    _write_minimal_hdf5_snap(bad_mt, mass_table=np.array([float("inf"), 0.0]))
    with pytest.raises(ValueError, match="MassTable"):
        astro.load_hdf5_gas_particles(bad_mt)

    good_mt = tmp_path / "good_mt.hdf5"
    _write_minimal_hdf5_snap(good_mt, mass_table=np.array([2.5e-5, 0.0]))
    ens, meta = astro.load_hdf5_gas_particles(good_mt)
    assert ens.count == 4
    assert meta.box_size_kpc == pytest.approx(100.0 / 0.7)

    overflow_box = tmp_path / "overflow_box.hdf5"
    _write_minimal_hdf5_snap(overflow_box, box_size=1.0e308, h=1.0e-10)
    _, meta_ov = astro.load_hdf5_gas_particles(overflow_box)
    assert meta_ov.box_size_kpc is None

    overflow_mass = tmp_path / "overflow_mass.hdf5"
    _write_minimal_hdf5_snap(overflow_mass, masses=np.full(4, 1.0e308))
    with pytest.raises(ValueError, match="overflowed"):
        astro.load_hdf5_gas_particles(overflow_mass)


def test_astro_moments_morton_and_lod_guards() -> None:
    pos = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]])
    w = np.array([1.0, 2.0])
    cov = np.broadcast_to(np.eye(3) * 0.1, (2, 3, 3)).copy()

    # compute_global_moments
    with pytest.raises(ValueError, match="non-empty"):
        astro.compute_global_moments(np.empty((0, 3)), np.empty((0,)), np.empty((0, 3, 3)))
    with pytest.raises(ValueError, match="positions must have shape"):
        astro.compute_global_moments(pos[:, :2], w, cov)
    with pytest.raises(ValueError, match="covariances must have shape"):
        astro.compute_global_moments(pos, w, np.eye(3)[None, :, :])
    with pytest.raises(ValueError, match="finite"):
        astro.compute_global_moments(pos, np.array([math.nan, 1.0]), cov)
    with pytest.raises(ValueError, match="non-negative"):
        astro.compute_global_moments(pos, np.array([-1.0, 2.0]), cov)
    with pytest.raises(ValueError, match="strictly positive"):
        astro.compute_global_moments(pos, np.array([0.0, 0.0]), cov)

    # _compute_morton_codes
    for bad_depth in (0, True, np.bool_(True), 1.5):
        with pytest.raises(ValueError, match="max_depth"):
            astro._compute_morton_codes(pos, max_depth=bad_depth)
    with pytest.raises(ValueError, match="shape"):
        astro._compute_morton_codes(np.empty((0, 3)))
    with pytest.raises(ValueError, match="finite"):
        astro._compute_morton_codes(np.array([[math.inf, 0.0, 0.0]]))
    with pytest.raises(ValueError, match="span"):
        astro._compute_morton_codes(np.array([[-1.0e308, 0.0, 0.0], [1.0e308, 0.0, 0.0]]))

    # _unique_run_starts and _select_adaptive_octree_clusters
    assert astro._unique_run_starts(np.empty(0, dtype=np.uint32)).size == 0
    np.testing.assert_array_equal(
        astro._unique_run_starts(np.array([2, 2, 5, 5, 5, 9], dtype=np.uint32)),
        np.array([0, 2, 5]),
    )
    same_morton = np.full(8, 7, dtype=np.uint32)
    same_weights = np.ones(8, dtype=np.float64)
    starts, _depth = astro._select_adaptive_octree_clusters(same_morton, same_weights, target_splats=4)
    np.testing.assert_array_equal(starts, np.array([0]))
    starts_all, _ = astro._select_adaptive_octree_clusters(same_morton, same_weights, target_splats=10)
    np.testing.assert_array_equal(starts_all, np.arange(8))

    # merge_octree_lod guards
    ens = astro.ParticleEnsemble(pos, w, cov, np.zeros(2, dtype=np.uint8))
    for bad_ratio in (math.nan, math.inf, 0.5, True):
        with pytest.raises(ValueError, match="target_ratio"):
            astro.merge_octree_lod(ens, target_ratio=bad_ratio)
    bad_w_ens = astro.ParticleEnsemble(pos, np.array([1.0, 0.0]), cov, np.zeros(2, dtype=np.uint8))
    with pytest.raises(ValueError, match="strictly positive"):
        astro.merge_octree_lod(bad_w_ens, target_ratio=2.0)
    nan_pos_ens = astro.ParticleEnsemble(
        np.array([[math.nan, 0.0, 0.0], [1.0, 0.0, 0.0]]), w, cov, np.zeros(2, dtype=np.uint8)
    )
    with pytest.raises(ValueError, match="finite"):
        astro.merge_octree_lod(nan_pos_ens, target_ratio=2.0)


def test_astro_quats_roundtrip_and_moment_conservation_guards() -> None:
    assert astro._rotation_matrices_to_quats(np.empty((0, 3, 3))).shape == (0, 4)
    assert astro._quats_to_rotation_matrices(np.empty((0, 4))).shape == (0, 3, 3)

    # Exercise all 4 Shepperd branches: identity, 180 deg around X, Y, Z.
    rots = np.array(
        [
            np.eye(3),
            np.diag([1.0, -1.0, -1.0]),
            np.diag([-1.0, 1.0, -1.0]),
            np.diag([-1.0, -1.0, 1.0]),
        ],
        dtype=np.float64,
    )
    quats = astro._rotation_matrices_to_quats(rots)
    rebuilt = astro._quats_to_rotation_matrices(quats)
    np.testing.assert_allclose(rebuilt, rots, atol=1.0e-12)

    # Zero-norm quaternion does not produce NaN.
    zero_rot = astro._quats_to_rotation_matrices(np.zeros((1, 4)))
    assert np.all(np.isfinite(zero_rot))
    np.testing.assert_allclose(zero_rot[0], np.eye(3))

    # Empty roundtrip returns typed empty arrays.
    ep, ew, ec = astro.roundtrip_cgssplt1_quantization(
        np.empty((0, 3)), np.empty((0,)), np.empty((0, 3, 3))
    )
    assert ep.shape == (0, 3) and ew.shape == (0,) and ec.shape == (0, 3, 3)

    with pytest.raises(ValueError, match="finite"):
        astro.roundtrip_cgssplt1_quantization(
            np.array([[math.nan, 0.0, 0.0]]), np.array([1.0]), np.eye(3)[None, :, :]
        )
    with pytest.raises(ValueError, match="weights must have shape"):
        astro.roundtrip_cgssplt1_quantization(np.zeros((2, 3)), np.ones(1), np.broadcast_to(np.eye(3), (2, 3, 3)))

    good_m = astro.GlobalMoments(10.0, np.zeros(3), np.eye(3), math.sqrt(3.0))
    bad_m = astro.GlobalMoments(math.nan, np.zeros(3), np.eye(3), 1.0)
    with pytest.raises(ValueError, match="finite"):
        astro.evaluate_moment_conservation(good_m, bad_m)
    zero_m = astro.GlobalMoments(0.0, np.zeros(3), np.zeros((3, 3)), 0.0)
    errs = astro.evaluate_moment_conservation(zero_m, zero_m)
    assert all(math.isfinite(v) and v == 0.0 for v in errs.values())


def test_astro_projection_image_memory_and_runner_guards() -> None:
    with pytest.raises(ValueError, match="Camera angles"):
        astro.make_camera_rotation(inclination_deg=math.nan)
    rot = astro.make_camera_rotation(30.0, 45.0)
    np.testing.assert_allclose(rot @ rot.T, np.eye(3), atol=1.0e-12)
    assert np.linalg.det(rot) == pytest.approx(1.0, abs=1.0e-12)

    empty_img = astro.project_gaussians_2d(
        np.empty((0, 3)), np.empty((0,)), np.empty((0, 3, 3)), rot, grid_size=8, fov_kpc=10.0
    )
    assert empty_img.shape == (8, 8) and np.all(empty_img == 0.0)

    pos = np.zeros((1, 3))
    w = np.ones(1)
    cov = np.eye(3)[None, :, :]
    with pytest.raises(ValueError, match="cutoff_sigma"):
        astro.project_gaussians_2d(pos, w, cov, rot, cutoff_sigma=0.0)
    with pytest.raises(ValueError, match="tile_size"):
        astro.project_gaussians_2d(pos, w, cov, rot, tile_size=0)
    with pytest.raises(ValueError, match="rotation"):
        astro.project_gaussians_2d(pos, w, cov, np.eye(2))
    with pytest.raises(ValueError, match="finite"):
        astro.project_gaussians_2d(np.array([[math.inf, 0.0, 0.0]]), w, cov, rot)

    with pytest.raises(ValueError, match="non-empty"):
        astro.compute_image_metrics(np.empty((0, 0)), np.empty((0, 0)))
    with pytest.raises(ValueError, match="shape"):
        astro.compute_image_metrics(np.ones((2, 2)), np.ones((2, 3)))

    ident = astro.compute_image_metrics(np.ones((2, 2)), np.ones((2, 2)))
    assert ident == {"rel_l2": 0.0, "psnr_db": None, "projected_flux_rel_err": 0.0}
    overflow = astro.compute_image_metrics(np.zeros((2, 2)), np.full((2, 2), 1.0e200))
    assert overflow["psnr_db"] is None
    nan_cand = astro.compute_image_metrics(np.ones((2, 2)), np.full((2, 2), math.nan))
    assert nan_cand["psnr_db"] is None

    # Extreme finite magnitudes avoid underflow math domain errors and inf/inf NaN.
    tiny = astro.compute_image_metrics(np.full((2, 2), 1.0e-200), np.ones((2, 2)))
    assert math.isfinite(tiny["rel_l2"]) and tiny["psnr_db"] is not None and math.isfinite(tiny["psnr_db"])
    huge = astro.compute_image_metrics(np.full((2, 2), 1.0e200), np.full((2, 2), 1.0e200 + 1.0e185))
    assert math.isfinite(huge["rel_l2"]) and huge["psnr_db"] is not None and math.isfinite(huge["psnr_db"])

    assert astro.compute_memory_metrics(0, 0)["splat_bytes"] == astro.SPLAT_PACK_HEADER_BYTES
    for bad_n in (-1, True, np.bool_(True), 1.5):
        with pytest.raises(ValueError, match="n_particles"):
            astro.compute_memory_metrics(bad_n, 1)
        with pytest.raises(ValueError, match="n_splats"):
            astro.compute_memory_metrics(1, bad_n)

    with pytest.raises(ValueError, match="results must be non-empty"):
        astro._summarize_results([])
    with pytest.raises(ValueError, match="counts must be non-empty"):
        astro.run_benchmark(counts=(), ratios=(1.0,))
    with pytest.raises(ValueError, match="ratios"):
        astro.run_benchmark(counts=(32,), ratios=(math.nan,))
    with pytest.raises(ValueError, match="ratios"):
        astro.run_hdf5_benchmark("unused.hdf5", ratios=())

    assert astro._format_ratio_value(4.0) == "4"
    assert astro._format_ratio_value(2.5) == "2.5"
    assert astro._format_ratio_value(1.25) == "1.25"


# ---------------------------------------------------------------------------
# 2. benchmark_salsa_accuracy.py
# ---------------------------------------------------------------------------


def test_salsa_json_and_quadrilinear_edge_cases() -> None:
    assert salsa._load_json_object('{"ok": 1}', "mem") == {"ok": 1}
    for bad in ('{"a": NaN}', '{"a": Infinity}', '{"a": -Infinity}', '{"a": 1e309}', '[]', '"{oops'):
        with pytest.raises(ValueError):
            salsa._load_json_object(bad, "mem")

    z_grid = np.array([0.0, 1.0])
    grid = np.zeros((2, 2, 2, 2), dtype=np.float64)
    q = np.array([0.5, 0.7])
    bad_grid = grid.copy()
    bad_grid[0, 0, 0, 0] = math.nan
    with pytest.raises(ValueError, match="finite"):
        salsa.quadrilinear_interp_uniform(bad_grid, z_grid, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, q, q, q, q)
    with pytest.raises(ValueError, match="shapes must match"):
        salsa.quadrilinear_interp_uniform(grid, z_grid, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, q, q[:1], q, q)
    with pytest.raises(ValueError, match="Query arrays must contain only finite"):
        salsa.quadrilinear_interp_uniform(
            grid, z_grid, -7.0, 4.0, -3.0, 1.0, 3.0, 9.0, np.array([math.nan, 0.0]), q, q, q
        )


def test_salsa_lut_benchmark_validation_guards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cases = [
        ("shape", {"lut_meta": {"ions": ["HI"], "shape": [2, 2, 2, 2, 2], "logf_min": -12.0, "logf_max": 0.0, "redshifts": [0.0, 3.0]}}),
        ("logf bounds", {"lut_meta": {"ions": ["HI"], "shape": [1, 2, 2, 2, 2], "logf_min": 0.0, "logf_max": 0.0, "redshifts": [0.0, 3.0]}}),
        ("LUT binary size", {"lut_bytes": b"\x01\x02"}),
        ("Unknown ion", {"lut_meta": {"ions": ["NoSuchIon"], "shape": [1, 2, 2, 2, 2], "logf_min": -12.0, "logf_max": 0.0, "redshifts": [0.0, 3.0]}}),
        ("HubbleParam", {"h": 0.0}),
        ("Redshift", {"z": -1.5}),
        ("lengths do not match", {"xe": np.full(4, 1.15)}),
        ("Non-finite", {"density": np.full(8, math.nan)}),
        ("mean molecular weight", {"xe": np.full(8, -5.0)}),
        ("Missing element", {"include_hydrogen": False}),
        ("axis attribute", {"h5_attrs": {"redshift": np.array([0.0]), "dens": np.array([-7.0, 4.0]), "metal": np.array([-3.0, 1.0]), "temp": np.array([3.0, 9.0])}}),
    ]
    for idx, (match, kwargs) in enumerate(cases):
        case_dir = tmp_path / f"case_{idx}"
        case_dir.mkdir()
        cutout, grid_h5, lut_bin, lut_meta, _ = _write_salsa_fixtures(case_dir, **kwargs)
        monkeypatch.setattr(salsa, "LUT_BIN", lut_bin)
        monkeypatch.setattr(salsa, "LUT_META", lut_meta)
        with pytest.raises(ValueError, match=match):
            salsa.benchmark_cloudy_lut_vs_hdf5(tng50_cutout=cutout, grid_ions_hdf5=grid_h5)


def test_salsa_raycast_and_thor_validation_guards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cutout, _grid_h5, lut_bin, lut_meta, sl_npz = _write_salsa_fixtures(
        tmp_path,
        geom=json.dumps(
            {
                "start_kpc": [0.0, 0.0, -50.0],
                "end_kpc": [0.0, 0.0, 50.0],
                "n_los": [0.0, 0.0, 2.0],
                "b_kpc": 12.0,
            }
        ).encode("utf-8"),
    )
    monkeypatch.setattr(salsa, "LUT_BIN", lut_bin)
    monkeypatch.setattr(salsa, "LUT_META", lut_meta)

    with pytest.raises(ValueError, match="null bytes"):
        salsa.run_cgs_raycast([0, 0, 0], [0, 0, 1], 10.0, None, tng50_cutout=Path("a\x00b"))
    with pytest.raises(ValueError, match="finite"):
        salsa.run_cgs_raycast([math.nan, 0, 0], [0, 0, 1], 10.0, None, tng50_cutout=cutout)
    with pytest.raises(ValueError, match="non-zero"):
        salsa.run_cgs_raycast([0, 0, 0], [0, 0, 0], 10.0, None, tng50_cutout=cutout)
    with pytest.raises(ValueError, match="timeout"):
        salsa.run_cgs_raycast([0, 0, 0], [0, 0, 1], 10.0, None, tng50_cutout=cutout, timeout=0.0)
    with pytest.raises(ValueError, match="ray length"):
        salsa.run_cgs_raycast([0, 0, 0], [0, 0, 1], True, None, tng50_cutout=cutout)
    with pytest.raises(ValueError, match="step_kpc"):
        salsa.run_cgs_raycast([0, 0, 0], [0, 0, 1], 10.0, True, tng50_cutout=cutout)

    captured: dict[str, object] = {}

    def _fake_run(cmd, **kwargs):
        captured["cmd"] = cmd
        captured["timeout"] = kwargs.get("timeout")
        return SimpleNamespace(stdout='{"ok": true}')

    with mock.patch.object(salsa.subprocess, "run", side_effect=_fake_run):
        res = salsa.run_cgs_raycast([0, 0, 0], [0, 0, 1], 10.0, 0.5, tng50_cutout=cutout, timeout=12.5)
    assert res == {"ok": True}
    assert captured["timeout"] == 12.5

    with mock.patch.object(salsa.subprocess, "run", return_value=SimpleNamespace(stdout='{"x": NaN}')):
        with pytest.raises(ValueError, match="Non-finite"):
            salsa.run_cgs_raycast([0, 0, 0], [0, 0, 1], 10.0, None, tng50_cutout=cutout)

    # Bytes geom payload + 1-element 1D THOR array succeeds offline without DeprecationWarning.
    def _good_raycast(_orig, _dir, length, step_kpc=None, **_kw):
        return {
            "raycast_ms": 1.0,
            "num_segments": 4,
            "total_dl_kpc": length,
            "total_nh_cm2": 1e19,
            "column_densities_cm2": [10.0**14.5],
        }

    with mock.patch.object(salsa, "run_cgs_raycast", side_effect=_good_raycast):
        out = salsa.benchmark_salsa_vs_fixed_and_thor(tng50_cutout=cutout, thor_sightline=sl_npz)
    assert out["med_dlogN_thor"] == pytest.approx(0.0, abs=1e-9)

    onedim_dir = tmp_path / "onedim"
    onedim_dir.mkdir()
    c_1d, _, lb_1d, lm_1d, sl_1d = _write_salsa_fixtures(
        onedim_dir, thor_extra={"logN_HI": np.array([14.5])}
    )
    monkeypatch.setattr(salsa, "LUT_BIN", lb_1d)
    monkeypatch.setattr(salsa, "LUT_META", lm_1d)
    with mock.patch.object(salsa, "run_cgs_raycast", side_effect=_good_raycast):
        out_1d = salsa.benchmark_salsa_vs_fixed_and_thor(tng50_cutout=c_1d, thor_sightline=sl_1d)
    assert out_1d["med_dlogN_thor"] == pytest.approx(0.0, abs=1e-9)

    bad_thor_dir = tmp_path / "bad_thor"
    bad_thor_dir.mkdir()
    c2, _, lb2, lm2, sl2 = _write_salsa_fixtures(bad_thor_dir, thor_extra={"logN_HI": np.array(math.nan)})
    monkeypatch.setattr(salsa, "LUT_BIN", lb2)
    monkeypatch.setattr(salsa, "LUT_META", lm2)
    with mock.patch.object(salsa, "run_cgs_raycast", side_effect=_good_raycast):
        with pytest.raises(ValueError, match="Non-finite THOR"):
            salsa.benchmark_salsa_vs_fixed_and_thor(tng50_cutout=c2, thor_sightline=sl2)

    bad_col_dir = tmp_path / "bad_col"
    bad_col_dir.mkdir()
    c3, _, lb3, lm3, sl3 = _write_salsa_fixtures(bad_col_dir)
    monkeypatch.setattr(salsa, "LUT_BIN", lb3)
    monkeypatch.setattr(salsa, "LUT_META", lm3)
    with mock.patch.object(
        salsa,
        "run_cgs_raycast",
        return_value={
            "raycast_ms": 1.0,
            "num_segments": 1,
            "total_dl_kpc": 100.0,
            "total_nh_cm2": 1e19,
            "column_densities_cm2": [math.nan],
        },
    ):
        with pytest.raises(ValueError, match="column_densities_cm2"):
            salsa.benchmark_salsa_vs_fixed_and_thor(tng50_cutout=c3, thor_sightline=sl3)

    bad_geom_dir = tmp_path / "bad_geom"
    bad_geom_dir.mkdir()
    c4, _, lb4, lm4, sl4 = _write_salsa_fixtures(bad_geom_dir, geom={"start_kpc": [0.0, 0.0, 0.0]})
    monkeypatch.setattr(salsa, "LUT_BIN", lb4)
    monkeypatch.setattr(salsa, "LUT_META", lm4)
    with pytest.raises(ValueError, match="missing required key"):
        salsa.benchmark_salsa_vs_fixed_and_thor(tng50_cutout=c4, thor_sightline=sl4)


# ---------------------------------------------------------------------------
# 3. qa_visual_suite.py (strictly offline via playwright stub)
# ---------------------------------------------------------------------------


def test_qa_url_port_bounded_read_and_gallery_href_guards() -> None:
    qa = _load_qa_module_offline()

    for good_port in (1, 8799, 65535):
        assert qa._validate_port(good_port) == good_port
    for bad_port in (0, -1, 65536, True, "8799", 8799.0):
        with pytest.raises(ValueError, match="port"):
            qa._validate_port(bad_port)

    assert qa._validate_http_url("http://127.0.0.1:8799/api/health") == "http://127.0.0.1:8799/api/health"
    assert qa._validate_http_url("https://huggingface.co/datasets/x/y") == "https://huggingface.co/datasets/x/y"
    for bad_url in (
        "",
        "file:///etc/passwd",
        "ftp://example.com/a",
        "javascript:alert(1)",
        "data:text/html,<script>",
        "http://",
        "http://user:pass@127.0.0.1:8799/",
        "http://127.0.0.1:8799/\r\nX-Injected: 1",
        r"http://127.0.0.1:8799/a\b",
        r"http://evil.com\foo",
        "http://127.0.0.1:badport/",
        "http://127.0.0.1:99999/",
        "http://127.0.0.1:0/",
    ):
        with pytest.raises(ValueError):
            qa._validate_http_url(bad_url)

    with mock.patch.object(qa.urllib.request, "build_opener") as mock_opener:
        with pytest.raises(ValueError):
            qa._urlopen_http("file:///etc/passwd", timeout=1.0)
        mock_opener.assert_not_called()

    # Loopback HTTP server verifies _SafeRedirectHandler blocks ftp://, backslash, and bad-port redirects.
    class _RedirectHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/redir-ftp":
                self.send_response(302)
                self.send_header("Location", "ftp://127.0.0.1:1/secret")
                self.end_headers()
            elif self.path == "/redir-backslash":
                self.send_response(302)
                self.send_header("Location", r"http://127.0.0.1:8799/a\b")
                self.end_headers()
            elif self.path == "/redir-badport":
                self.send_response(302)
                self.send_header("Location", "http://127.0.0.1:99999/bad")
                self.end_headers()
            elif self.path == "/redir-ok":
                self.send_response(302)
                self.send_header("Location", "/ok")
                self.end_headers()
            elif self.path == "/ok":
                body = b'{"status":"ok"}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, *_args: object) -> None:
            return None

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _RedirectHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        base = f"http://127.0.0.1:{server.server_port}"
        with pytest.raises(ValueError, match="Unsupported URL scheme"):
            qa._urlopen_http(f"{base}/redir-ftp", timeout=5.0)
        with pytest.raises(ValueError, match="backslash"):
            qa._urlopen_http(f"{base}/redir-backslash", timeout=5.0)
        with pytest.raises(ValueError, match="Invalid port"):
            qa._urlopen_http(f"{base}/redir-badport", timeout=5.0)
        with qa._urlopen_http(f"{base}/redir-ok", timeout=5.0) as resp:
            assert resp.status == 200
            assert qa._read_bounded(resp, max_bytes=128) == b'{"status":"ok"}'
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)

    class _Resp:
        def __init__(self, data: bytes) -> None:
            self._data = data

        def read(self, n: int = -1) -> bytes:
            return self._data[:n] if n >= 0 else self._data

    assert qa._read_bounded(_Resp(b"hello"), max_bytes=5) == b"hello"
    with pytest.raises(AssertionError, match="exceeded"):
        qa._read_bounded(_Resp(b"hello!"), max_bytes=5)

    assert qa._safe_gallery_href("step_1.png") == "step_1.png"
    assert qa._safe_gallery_href("shots/step-1.png") == "shots/step-1.png"
    for bad_href in (
        "",
        ".",
        "   ",
        "javascript:alert(1)",
        "//evil/a.png",
        "/etc/passwd",
        "../a.png",
        "a\\b.png",
        "a\x00b.png",
    ):
        assert qa._safe_gallery_href(bad_href) is None


def test_qa_server_manager_popen_failure_closes_log_and_validates(tmp_path: Path) -> None:
    qa = _load_qa_module_offline()

    binary = tmp_path / "cgs-server"
    binary.write_text("#!/bin/sh\n", encoding="utf-8")
    ui_dir = tmp_path / "ui"
    ui_dir.mkdir()
    (ui_dir / "index.html").write_text("<html></html>", encoding="utf-8")
    portals_dir = tmp_path / "portals"
    portals_dir.mkdir()
    log_path = tmp_path / "server.log"

    bad_port_mgr = qa.ServerManager(binary, 0, ui_dir, portals_dir, log_path)
    with pytest.raises(ValueError, match="port"):
        bad_port_mgr.start()

    bad_timeout_mgr = qa.ServerManager(binary, 18799, ui_dir, portals_dir, log_path, startup_timeout_s=math.nan)
    with pytest.raises(ValueError, match="startup_timeout_s"):
        bad_timeout_mgr.start()

    dir_bin_mgr = qa.ServerManager(ui_dir, 18799, ui_dir, portals_dir, log_path)
    with pytest.raises(FileNotFoundError, match="binary"):
        dir_bin_mgr.start()

    mgr = qa.ServerManager(binary, 18799, ui_dir, portals_dir, log_path)
    with mock.patch.object(qa.subprocess, "Popen", side_effect=OSError("no exec")):
        with pytest.raises(OSError, match="no exec"):
            mgr.start()
    assert mgr._log_file is None

    # discover_hdf5_path ignores directories named like the HDF5 snapshot.
    fake_dir = tmp_path / qa.HDF5_FILENAME
    fake_dir.mkdir()
    assert qa.discover_hdf5_path(str(fake_dir)) is None

    # resolve_hf_benchmark_url rejects bad scheme and quotes cached relative paths.
    with pytest.raises(ValueError, match="Unsupported URL scheme"):
        qa.resolve_hf_benchmark_url("file:///etc/passwd", None)
    cache_root = tmp_path / "cache"
    manifest = cache_root / "hf" / "repo-a" / "resolve" / "main" / "dir with space" / "viz" / "manifest_v2.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text("{}", encoding="utf-8")
    resolved = qa.resolve_hf_benchmark_url(None, cache_root)
    assert resolved.startswith("https://huggingface.co/datasets/tanmay-starslab/")
    assert "dir%20with%20space" in resolved
    assert qa.resolve_hf_benchmark_url(None, tmp_path / "empty_cache") == qa.DEFAULT_HF_URL


def test_qa_benchmark_ssd_cache_gallery_and_cli_helpers(tmp_path: Path) -> None:
    qa = _load_qa_module_offline()

    for bad_kw in (
        {"port": 0, "hf_url": "https://example.com/m.json", "limit_ms": 10.0, "repeats": 2},
        {"port": 8799, "hf_url": "file:///etc/passwd", "limit_ms": 10.0, "repeats": 2},
        {"port": 8799, "hf_url": "https://example.com/m.json", "limit_ms": math.nan, "repeats": 2},
        {"port": 8799, "hf_url": "https://example.com/m.json", "limit_ms": 0.0, "repeats": 2},
        {"port": 8799, "hf_url": "https://example.com/m.json", "limit_ms": 10.0, "repeats": 0},
        {"port": 8799, "hf_url": "https://example.com/m.json", "limit_ms": 10.0, "repeats": True},
    ):
        with pytest.raises(ValueError):
            qa.benchmark_ssd_cache(**bad_kw)

    class _FakeHttpResp:
        def __init__(self, status: int, body: bytes, cache_hdr: str) -> None:
            self.status = status
            self._body = body
            self._hdr = cache_hdr

        def read(self, n: int = -1) -> bytes:
            return self._body[:n] if n >= 0 else self._body

        def getheader(self, name: str, default: str = "") -> str:
            return self._hdr if name.lower() == "x-cgs-cache" else default

    class _FakeConn:
        def __init__(self, responses: list[_FakeHttpResp]) -> None:
            self._responses = list(responses)
            self.closed = False

        def request(self, _method: str, _path: str) -> None:
            return None

        def getresponse(self) -> _FakeHttpResp:
            return self._responses.pop(0)

        def close(self) -> None:
            self.closed = True

    good_conn = _FakeConn(
        [
            _FakeHttpResp(200, b'{"ok":true}', "MISS"),
            _FakeHttpResp(200, b'{"ok":true}', "HIT"),
            _FakeHttpResp(200, b'{"ok":true}', "HIT"),
        ]
    )
    with mock.patch.object(qa.http.client, "HTTPConnection", return_value=good_conn):
        metrics = qa.benchmark_ssd_cache(8799, "https://example.com/m.json", limit_ms=1000.0, repeats=2)
    assert metrics["passed"] is True
    assert metrics["all_hits"] is True
    assert good_conn.closed is True

    miss_conn = _FakeConn(
        [
            _FakeHttpResp(200, b'{"ok":true}', "MISS"),
            _FakeHttpResp(200, b'{"ok":true}', "MISS"),
        ]
    )
    with mock.patch.object(qa.http.client, "HTTPConnection", return_value=miss_conn):
        with pytest.raises(AssertionError, match="HIT"):
            qa.benchmark_ssd_cache(8799, "https://example.com/m.json", limit_ms=1000.0, repeats=1)
    assert miss_conn.closed is True

    # Gallery HTML escapes XSS payloads and drops unsafe screenshot hrefs.
    report = {
        "summary": {
            "all_passed": False,
            "console_errors": "<script>1</script>",
            "page_errors": 0,
            "http_errors": 0,
            "overlap_violations": 0,
            "steps_passed": 0,
            "steps_total": 2,
            "steps_skipped": 0,
        },
        "ssd_cache": {
            "median_ms": "<img src=x onerror=alert(1)>",
            "limit_ms": 10,
            "repeat_latencies_ms": ["<b>bad</b>"],
        },
        "steps": [
            {
                "name": "<b>bad-step</b>",
                "status": "failed",
                "duration_ms": 12.3,
                "screenshot": "javascript:alert(1)",
                "error": "<script>err</script>",
                "details": {"path": tmp_path / "demo"},
            },
            {
                "name": "safe-step",
                "status": "passed",
                "duration_ms": 5.0,
                "screenshot": "ok_shot.png",
                "error": None,
                "details": {},
            },
        ],
    }
    gallery_dir = tmp_path / "gallery"
    qa.write_gallery_html(gallery_dir, report)
    html_text = (gallery_dir / "index.html").read_text(encoding="utf-8")
    assert "javascript:alert(1)" not in html_text
    assert "<script>1</script>" not in html_text
    assert "<img src=x onerror=alert(1)>" not in html_text
    assert "&lt;script&gt;err&lt;/script&gt;" in html_text
    assert 'href="ok_shot.png"' in html_text

    # Atomic write preserves existing mode and refuses symlinks.
    old_umask = os.umask(0o022)
    try:
        idx_path = gallery_dir / "index.html"
        os.chmod(idx_path, 0o640)
        qa._atomic_write_text(idx_path, "updated\n")
        assert stat.S_IMODE(idx_path.stat().st_mode) == 0o640
    finally:
        os.umask(old_umask)
    sym_idx = tmp_path / "sym_index.html"
    sym_idx.symlink_to(idx_path)
    with pytest.raises(ValueError, match="symlink"):
        qa._atomic_write_text(sym_idx, "nope\n")

    # parse_viewport and build_arg_parser defaults + run_suite validation.
    assert qa.parse_viewport("1280X720") == {"width": 1280, "height": 720}
    for bad_vp in ("abcxdef", "0x900", "1440x0", "-10x20", "1440", "10x20x30", "²x900", "١٤٤٠x٩٠٠"):
        with pytest.raises(argparse.ArgumentTypeError):
            qa.parse_viewport(bad_vp)

    defaults = qa.build_arg_parser().parse_args([])
    assert defaults.port == 8799
    assert defaults.ssd_limit_ms == 10.0
    assert defaults.viewport == {"width": 1440, "height": 900}
    assert defaults.suite_timeout == 900

    for field_name, bad_val in (
        ("port", 70000),
        ("ssd_limit_ms", math.nan),
        ("timeout", 0.0),
        ("render_wait", -1.0),
        ("suite_timeout", 0),
    ):
        args = qa.build_arg_parser().parse_args([])
        setattr(args, field_name, bad_val)
        with pytest.raises(ValueError):
            qa.run_suite(args)
