"""Unit tests for `scripts/tng_spectra_bridge.py` using synthetic SALSA HDF5 fixtures."""

from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path

import h5py
import numpy as np
import pytest

BRIDGE = Path(__file__).resolve().parents[1] / "tng_spectra_bridge.py"
C_LIGHT_KMS = 299_792.458
TNG_H = 0.6774


def _run_bridge(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(BRIDGE), *args],
        capture_output=True,
        text=True,
        check=check,
    )


def _write_synthetic_salsa_spectra_h5(
    path: Path,
    *,
    ray_pos: np.ndarray,
    ray_dir: np.ndarray | None = None,
    ray_total_dl: np.ndarray | float | None = None,
    redshift: float = 0.7,
    snapshot: int = 59,
    sim_name: str = "TNG50-1",
    instrument: str = "DESI",
    box_size: float = 35_000.0,
    include_n_and_v90: bool = True,
) -> None:
    n_spec = ray_pos.shape[0]
    lambda0_2796 = 2796.3543
    lambda0_2803 = 2803.5315
    vel = np.linspace(-200.0, 200.0, 41, dtype=np.float64)
    wave = lambda0_2796 * (1.0 + redshift) * (1.0 + vel / C_LIGHT_KMS)

    tau_2796 = np.zeros((n_spec, wave.size), dtype=np.float32)
    tau_2803 = np.zeros((n_spec, wave.size), dtype=np.float32)
    ew_2796 = np.zeros(n_spec, dtype=np.float32)
    ew_2803 = np.zeros(n_spec, dtype=np.float32)

    for i in range(n_spec):
        amp = 0.2 + 0.05 * (i % 7)
        t1 = amp * np.exp(-((vel / 25.0) ** 2))
        t2 = 0.5 * t1
        tau_2796[i] = t1.astype(np.float32)
        tau_2803[i] = t2.astype(np.float32)
        ew_2796[i] = np.float32(0.34 + 0.01 * (i % 10))
        ew_2803[i] = np.float32(0.17 + 0.005 * (i % 10))

    flux = np.exp(-(tau_2796 + tau_2803)).astype(np.float32)

    with h5py.File(path, "w") as f:
        f.attrs["simName"] = sim_name
        f.attrs["redshift"] = redshift
        f.attrs["snapshot"] = snapshot
        f.attrs["instrument"] = instrument
        f.attrs["lineNames"] = np.array(["MgII_2796", "MgII_2803"], dtype="S")
        f.attrs["count"] = n_spec

        f.create_dataset("wave", data=wave)
        f.create_dataset("flux", data=flux)
        f.create_dataset("tau_MgII_2796", data=tau_2796)
        f.create_dataset("tau_MgII_2803", data=tau_2803)
        f.create_dataset("EW_MgII_2796", data=ew_2796)
        f.create_dataset("EW_MgII_2803", data=ew_2803)
        if include_n_and_v90:
            n_2796 = np.full(n_spec, 1.0e14, dtype=np.float32)
            n_2803 = np.full(n_spec, 1.0e14, dtype=np.float32)
            v90_2796 = np.full(n_spec, 68.5, dtype=np.float32)
            v90_2803 = np.full(n_spec, 64.0, dtype=np.float32)
            f.create_dataset("N_MgII_2796", data=n_2796)
            f.create_dataset("N_MgII_2803", data=n_2803)
            f.create_dataset("v90_MgII_2796", data=v90_2796)
            f.create_dataset("v90_MgII_2803", data=v90_2803)

        f.create_dataset("ray_pos", data=ray_pos.astype(np.float32))
        dir_data = (
            np.asarray(ray_dir, dtype=np.float64)
            if ray_dir is not None
            else np.array([0.0, 0.0, 1.0], dtype=np.float64)
        )
        dl_data = (
            np.asarray(ray_total_dl, dtype=np.float64)
            if ray_total_dl is not None
            else np.float64(box_size)
        )
        f.create_dataset("ray_dir", data=dir_data)
        f.create_dataset("ray_total_dl", data=dl_data)


def _write_synthetic_integral_h5(
    path: Path,
    *,
    ray_pos: np.ndarray,
    ray_dir: np.ndarray | None = None,
    ray_total_dl: np.ndarray | float | None = None,
    field: str = "dm",
    redshift: float = 0.5,
    snapshot: int = 67,
    box_size: float = 35_000.0,
) -> None:
    n_spec = ray_pos.shape[0]
    values = np.linspace(12.5, 420.0, n_spec, dtype=np.float32)
    with h5py.File(path, "w") as f:
        f.attrs["simName"] = "TNG50-1"
        f.attrs["redshift"] = redshift
        f.attrs["snapshot"] = snapshot
        f.attrs["field"] = field
        f.attrs["count"] = n_spec
        if field == "frm":
            f.attrs["units"] = "rad m^-2"
        f.create_dataset("result", data=values)
        f.create_dataset("ray_pos", data=ray_pos.astype(np.float32))
        dir_data = (
            np.asarray(ray_dir, dtype=np.float64)
            if ray_dir is not None
            else np.array([0.0, 0.0, 1.0], dtype=np.float64)
        )
        dl_data = (
            np.asarray(ray_total_dl, dtype=np.float64)
            if ray_total_dl is not None
            else np.float64(box_size)
        )
        f.create_dataset("ray_dir", data=dir_data)
        f.create_dataset("ray_total_dl", data=dl_data)


def test_inspect_and_extract_with_n_and_v90(tmp_path: Path) -> None:
    h5_path = tmp_path / "abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5"
    ray_pos = np.array(
        [[100.0, 200.0, 0.0], [34_990.0, 10.0, 0.0], [5_000.0, 5_000.0, 0.0]],
        dtype=np.float32,
    )
    _write_synthetic_salsa_spectra_h5(h5_path, ray_pos=ray_pos, include_n_and_v90=True)

    insp = json.loads(_run_bridge("--inspect", str(h5_path)).stdout)
    assert insp["file_kind"] == "abs_spectra"
    assert insp["sim_name"] == "TNG50-1"
    assert insp["snapshot"] == 59
    assert math.isclose(insp["redshift"], 0.7, abs_tol=1e-6)
    assert insp["instrument"] == "DESI"
    assert insp["count"] == 3
    assert insp["n_wave"] == 41
    assert insp["line_names"] == ["MgII_2796", "MgII_2803"]
    assert insp["has_column_density"] is True
    assert insp["has_v90"] is True

    ext = json.loads(_run_bridge("--extract", str(h5_path), "--index", "1").stdout)
    assert ext["ray_index"] == 1
    assert len(ext["wave"]) == 41
    assert len(ext["flux"]) == 41
    mg2796 = ext["lines"]["MgII_2796"]
    assert math.isclose(mg2796["ew_obs_a"], 0.35, rel_tol=1e-5)
    assert math.isclose(mg2796["ew_rest_a"], 0.35 / 1.7, rel_tol=1e-5)
    assert math.isclose(mg2796["log10_n_cm2"], 14.0, abs_tol=1e-4)
    assert math.isclose(mg2796["v90_kms"], 68.5, abs_tol=1e-4)

    # Verify observed wavelength midpoint maps to v = 0 km/s
    mid_wave = ext["wave"][20]
    v_mid = C_LIGHT_KMS * (mid_wave / (2796.3543 * 1.7) - 1.0)
    assert abs(v_mid) < 1e-6


def test_inspect_and_extract_without_n_and_v90(tmp_path: Path) -> None:
    h5_path = tmp_path / "spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII_combined.hdf5"
    ray_pos = np.array([[100.0, 200.0, 0.0], [200.0, 300.0, 0.0]], dtype=np.float32)
    _write_synthetic_salsa_spectra_h5(h5_path, ray_pos=ray_pos, include_n_and_v90=False)

    insp = json.loads(_run_bridge("--inspect", str(h5_path)).stdout)
    assert insp["has_column_density"] is False
    assert insp["has_v90"] is False

    ext = json.loads(_run_bridge("--extract", str(h5_path), "--index", "0").stdout)
    mg2796 = ext["lines"]["MgII_2796"]
    assert mg2796["n_cm2"] is None
    assert mg2796["log10_n_cm2"] is None
    assert mg2796["v90_kms"] is None
    assert math.isclose(mg2796["ew_rest_a"], 0.34 / 1.7, rel_tol=1e-5)


def test_match_subhalo_periodic_wrap_across_boxsize(tmp_path: Path) -> None:
    h5_path = tmp_path / "abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5"
    # Ray 0 is at (10, 34990, 0), subhalo at (34990, 10, 17500) in BoxSize=35000
    # Periodic delta = (+20, -20) ckpc/h -> dist_ckpc_h = sqrt(800) = 28.28427 ckpc/h
    ray_pos = np.array(
        [
            [10.0, 34_990.0, 0.0],
            [17_500.0, 17_500.0, 0.0],
            [34_995.0, 15.0, 0.0],
        ],
        dtype=np.float32,
    )
    _write_synthetic_salsa_spectra_h5(h5_path, ray_pos=ray_pos, redshift=0.7, include_n_and_v90=True)

    out = json.loads(
        _run_bridge(
            "--match-subhalo",
            str(h5_path),
            "--pos",
            "34990,10,17500",
            "--box-size",
            "35000",
            "--max-b-kpc",
            "100",
            "--limit",
            "10",
        ).stdout
    )
    assert out["total_candidates"] == 2
    matches = out["matches"]
    assert [m["ray_index"] for m in matches] == [2, 0]

    scale = 1.0 / (1.7 * TNG_H)
    expected_b2 = math.hypot(5.0, 5.0) * scale
    expected_b0 = math.hypot(20.0, 20.0) * scale
    assert math.isclose(matches[0]["b_kpc"], expected_b2, rel_tol=1e-5)
    assert math.isclose(matches[1]["b_kpc"], expected_b0, rel_tol=1e-5)



@pytest.mark.parametrize("flag", ["--pos", "--center"])
def test_match_subhalo_accepts_negative_first_coordinate_as_separate_token(tmp_path: Path, flag: str) -> None:
    # #1412: "--pos -10,10,17500" used to be rejected by argparse as an unknown option.
    # x = -10 is the periodic image of x = 34990 in BoxSize 35000, so the matches must be identical.
    h5_path = tmp_path / "abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5"
    ray_pos = np.array([[10.0, 34_990.0, 0.0], [17_500.0, 17_500.0, 0.0], [34_995.0, 15.0, 0.0]], dtype=np.float32)
    _write_synthetic_salsa_spectra_h5(h5_path, ray_pos=ray_pos, redshift=0.7, include_n_and_v90=True)
    common = ["--match-subhalo", str(h5_path), "--box-size", "35000", "--max-b-kpc", "100", "--limit", "10"]

    neg = json.loads(_run_bridge(*common, flag, "-10,10,17500").stdout)
    pos = json.loads(_run_bridge(*common, flag, "34990,10,17500").stdout)
    assert [m["ray_index"] for m in neg["matches"]] == [2, 0]
    assert [m["b_kpc"] for m in neg["matches"]] == pytest.approx([m["b_kpc"] for m in pos["matches"]], rel=1e-9)


@pytest.mark.parametrize("n_tiles", [1, 4])
@pytest.mark.parametrize("cell_centered", [False, True])
def test_o1_uniform_fullbox_parity_with_bridge_bruteforce(
    tmp_path: Path, n_tiles: int, cell_centered: bool
) -> None:
    """Verify O(1) n1000d2-fullbox arithmetic (both unsplit and 4x4-tiled temet layout) matches bridge."""
    n_per_dim = 32
    tile_n = n_per_dim // n_tiles
    box_size = 35_000.0
    redshift = 0.5
    dx = box_size / n_per_dim
    offset = 0.5 if cell_centered else 0.0

    # Construct deterministic concatenated ray_pos table matching temet's generate_rays_voronoi_fullbox + concat_spectra
    rows: list[tuple[float, float, float]] = []
    for tx in range(n_tiles):
        for ty in range(n_tiles):
            for lx in range(tile_n):
                for ly in range(tile_n):
                    ix = tx * tile_n + lx
                    iy = ty * tile_n + ly
                    rows.append(((ix + offset) * dx, (iy + offset) * dx, 0.0))
    ray_pos = np.array(rows, dtype=np.float64)

    h5_path = tmp_path / f"uniform_t{n_tiles}_{int(cell_centered)}.hdf5"
    _write_synthetic_salsa_spectra_h5(
        h5_path, ray_pos=ray_pos, redshift=redshift, snapshot=67, box_size=box_size
    )

    # Subhalo placed near periodic corner (34950, 25, 10000) to cross both periodic & tile boundaries
    sub = (34_950.0, 25.0, 10_000.0)
    max_b_kpc = 2_500.0

    bridge_out = json.loads(
        _run_bridge(
            "--match-subhalo",
            str(h5_path),
            "--pos",
            f"{sub[0]},{sub[1]},{sub[2]}",
            "--box-size",
            str(box_size),
            "--max-b-kpc",
            str(max_b_kpc),
            "--limit",
            "500",
        ).stdout
    )
    bridge_pairs = [(m["ray_index"], m["b_kpc"]) for m in bridge_out["matches"]]

    # O(1) tiled arithmetic solver (mirrors Rust `uniform_fullbox_ray_index` + `match_uniform_fullbox_rays`)
    scale = 1.0 / ((1.0 + redshift) * TNG_H)
    max_b_ckpc_h = max_b_kpc / scale
    cx = round((sub[0] % box_size) / dx - offset)
    cy = round((sub[1] % box_size) / dx - offset)
    half_cells = min(math.ceil(max_b_ckpc_h / dx) + 1, n_per_dim // 2)

    o1_pairs: list[tuple[int, float]] = []
    for di in range(-half_cells, half_cells + 1):
        ix = (cx + di) % n_per_dim
        rx = (ix + offset) * dx
        dx_p = ((rx - sub[0] + 0.5 * box_size) % box_size - 0.5 * box_size) * scale
        for dj in range(-half_cells, half_cells + 1):
            iy = (cy + dj) % n_per_dim
            ry = (iy + offset) * dx
            dy_p = ((ry - sub[1] + 0.5 * box_size) % box_size - 0.5 * box_size) * scale
            b = math.hypot(dx_p, dy_p)
            if b <= max_b_kpc + 1e-12:
                tx, ty = ix // tile_n, iy // tile_n
                lx, ly = ix % tile_n, iy % tile_n
                global_idx = (tx * n_tiles + ty) * (tile_n * tile_n) + (lx * tile_n + ly)
                o1_pairs.append((global_idx, b))
    o1_pairs.sort(key=lambda t: (t[1], t[0]))

    assert len(bridge_pairs) > 0
    assert len(bridge_pairs) == len(o1_pairs)
    for (bi, bd), (oi, od) in zip(bridge_pairs, o1_pairs):
        assert bi == oi
        assert math.isclose(bd, od, rel_tol=1e-5, abs_tol=1e-4)


@pytest.mark.parametrize("field,expected_units", [("dm", "pc cm^-3"), ("frm", "rad m^-2")])
def test_dm_and_frm_integral_files(tmp_path: Path, field: str, expected_units: str) -> None:
    h5_path = tmp_path / f"integral_TNG50-1_z0.5_n1000d2-fullbox_{field}.hdf5"
    ray_pos = np.array([[100.0, 100.0, 0.0], [120.0, 100.0, 0.0], [20_000.0, 20_000.0, 0.0]], dtype=np.float32)
    _write_synthetic_integral_h5(h5_path, ray_pos=ray_pos, field=field)

    insp = json.loads(_run_bridge("--inspect", str(h5_path)).stdout)
    assert insp["file_kind"] == "los_integral"
    assert insp["field"] == field
    assert insp["units"] == expected_units
    assert insp["count"] == 3

    matched = json.loads(
        _run_bridge("--match-subhalo", str(h5_path), "--pos", "105,100,0", "--max-b-kpc", "100").stdout
    )
    assert matched["file_kind"] == "los_integral"
    assert [m["ray_index"] for m in matched["matches"]] == [0, 1]
    assert math.isclose(matched["matches"][0]["value"], 12.5, rel_tol=1e-5)

    ext = json.loads(_run_bridge("--extract", str(h5_path), "--index", "2").stdout)
    assert ext["file_kind"] == "los_integral"
    assert math.isclose(ext["value"], 420.0, rel_tol=1e-5)


def test_extract_out_of_bounds_returns_error(tmp_path: Path) -> None:
    h5_path = tmp_path / "small.hdf5"
    ray_pos = np.array([[100.0, 200.0, 0.0]], dtype=np.float32)
    _write_synthetic_salsa_spectra_h5(h5_path, ray_pos=ray_pos)

    proc = _run_bridge("--extract", str(h5_path), "--index", "5", check=False)
    assert proc.returncode != 0
    err = json.loads(proc.stderr)
    assert "out of bounds" in err["error"]


def test_nan_and_inf_entries_are_sanitized_to_strict_json(tmp_path: Path) -> None:
    """Verify NaN/Inf in EW, flux, tau, N, and v90 produce valid strict JSON with zero NaN tokens."""
    h5_path = tmp_path / "nan_inf_salsa.hdf5"
    ray_pos = np.array([[100.0, 200.0, 0.0]], dtype=np.float32)
    _write_synthetic_salsa_spectra_h5(h5_path, ray_pos=ray_pos, include_n_and_v90=True)

    with h5py.File(h5_path, "r+") as f:
        f["EW_MgII_2796"][0] = np.nan
        f["N_MgII_2796"][0] = np.inf
        f["v90_MgII_2796"][0] = -np.inf
        f["flux"][0, 5] = np.nan
        f["flux"][0, 6] = np.inf
        f["tau_MgII_2796"][0, 7] = np.nan
        f["tau_MgII_2796"][0, 8] = np.inf

    # --extract must succeed and emit strict JSON (no NaN / Infinity tokens)
    ext_raw = _run_bridge("--extract", str(h5_path), "--index", "0").stdout
    assert "NaN" not in ext_raw and "Infinity" not in ext_raw
    ext = json.loads(ext_raw)
    assert ext["flux"][5] is None
    assert ext["flux"][6] is None
    mg = ext["lines"]["MgII_2796"]
    assert mg["ew_obs_a"] is None
    assert mg["ew_rest_a"] is None
    assert mg["n_cm2"] is None
    assert mg["log10_n_cm2"] is None
    assert mg["v90_kms"] is None
    assert mg["tau"][7] is None
    assert mg["tau"][8] is None

    # --match-subhalo must also emit strict JSON
    match_raw = _run_bridge(
        "--match-subhalo", str(h5_path), "--pos", "100,200,0", "--max-b-kpc", "100"
    ).stdout
    assert "NaN" not in match_raw and "Infinity" not in match_raw
    matched = json.loads(match_raw)
    m_mg = matched["matches"][0]["lines"]["MgII_2796"]
    assert m_mg["ew_obs_a"] is None
    assert m_mg["n_cm2"] is None
    assert m_mg["v90_kms"] is None


def test_non_parallel_per_ray_dir_and_total_dl_spectra(tmp_path: Path) -> None:
    """Verify per-ray 2D ray_dir (N, 3) and 1D ray_total_dl (N,) for inspect, match_subhalo, and extract."""
    h5_path = tmp_path / "abs_spectra_TNG50-1_z0.5_n2000d2-rndfullbox_DESI_MgII.hdf5"
    redshift = 0.5
    box_size = 35_000.0
    scale = 1.0 / ((1.0 + redshift) * TNG_H)
    cutout_half_kpc = 250.0

    # Subhalo at (10000, 10000, 10000) ckpc/h:
    # - Ray 0: along +z, offset +500 in x -> b = 500 * scale (~492 kpc) -> excluded (> 100 kpc)
    # - Ray 1: along +x, starts at x=9850, dl=300 ckpc/h (traverses x=10000), offset +20 in y -> b = 20 * scale -> matched
    # - Ray 2: along +y (unnormalized [0, 3, 0]), starts at y=5000, dl=10000 (traverses y=10000), offset +40 in z -> b = 40 * scale -> matched
    # - Ray 3: along (1, 1, 0), starts at (9000, 9000, 10500), dl=5000 -> perp = (0, 0, 500) -> b = 500 * scale -> excluded!
    #   (Would be a false positive if ray 0's +z direction were wrongly broadcast.)
    ray_pos = np.array(
        [
            [10_500.0, 10_000.0, 0.0],
            [9_850.0, 10_020.0, 10_000.0],
            [10_000.0, 5_000.0, 10_040.0],
            [9_000.0, 9_000.0, 10_500.0],
        ],
        dtype=np.float32,
    )
    ray_dir = np.array(
        [
            [0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0],
            [0.0, 3.0, 0.0],
            [1.0, 1.0, 0.0],
        ],
        dtype=np.float64,
    )
    ray_total_dl = np.array([35_000.0, 300.0, 10_000.0, 5_000.0], dtype=np.float64)

    _write_synthetic_salsa_spectra_h5(
        h5_path,
        ray_pos=ray_pos,
        ray_dir=ray_dir,
        ray_total_dl=ray_total_dl,
        redshift=redshift,
        snapshot=67,
        box_size=box_size,
    )

    # --inspect must NOT collapse non-uniform per-ray metadata to ray 0
    insp = json.loads(_run_bridge("--inspect", str(h5_path)).stdout)
    assert insp["ray_dir"] is None
    assert insp["ray_dir_per_ray"] is True
    assert insp["ray_total_dl"] is None
    assert insp["ray_total_dl_per_ray"] is True

    matched = json.loads(
        _run_bridge(
            "--match-subhalo",
            str(h5_path),
            "--pos",
            "10000,10000,10000",
            "--box-size",
            str(box_size),
            "--max-b-kpc",
            "100",
            "--cutout-half-kpc",
            str(cutout_half_kpc),
        ).stdout
    )
    assert matched["total_candidates"] == 2
    matches = matched["matches"]
    assert [m["ray_index"] for m in matches] == [1, 2]

    # Ray 1: +x direction, short dl=300 ckpc/h centered on subhalo -> half_len = 0.5 * 300 * scale < 250
    m1 = matches[0]
    expected_b1 = 20.0 * scale
    expected_half1 = 0.5 * 300.0 * scale
    assert math.isclose(m1["b_kpc"], expected_b1, rel_tol=1e-5)
    assert math.isclose(m1["azimuth_deg"], 0.0, abs_tol=1e-6)
    assert np.allclose(m1["ray_dir"], [1.0, 0.0, 0.0], atol=1e-9)
    assert math.isclose(m1["ray_total_dl"], 300.0, rel_tol=1e-9)
    assert np.allclose(m1["p0_kpc"], [-expected_half1, expected_b1, 0.0], atol=1e-4)
    assert np.allclose(m1["p1_kpc"], [expected_half1, expected_b1, 0.0], atol=1e-4)

    # Ray 2: normalized +y direction, dl=10000 -> half_len clipped to 250 kpc; +z offset -> 270 deg in sky plane
    m2 = matches[1]
    expected_b2 = 40.0 * scale
    assert math.isclose(m2["b_kpc"], expected_b2, rel_tol=1e-5)
    assert math.isclose(m2["azimuth_deg"], 270.0, abs_tol=1e-6)
    assert np.allclose(m2["ray_dir"], [0.0, 1.0, 0.0], atol=1e-9)
    assert math.isclose(m2["ray_total_dl"], 10_000.0, rel_tol=1e-9)
    assert np.allclose(m2["p0_kpc"], [0.0, -cutout_half_kpc, expected_b2], atol=1e-4)
    assert np.allclose(m2["p1_kpc"], [0.0, cutout_half_kpc, expected_b2], atol=1e-4)

    # Single-ray extraction for index > 0 must return each ray's own direction & length
    ext1 = json.loads(_run_bridge("--extract", str(h5_path), "--index", "1").stdout)
    assert np.allclose(ext1["ray_dir"], [1.0, 0.0, 0.0], atol=1e-9)
    assert math.isclose(ext1["ray_total_dl"], 300.0, rel_tol=1e-9)

    ext2 = json.loads(_run_bridge("--extract", str(h5_path), "--index", "2").stdout)
    assert np.allclose(ext2["ray_dir"], [0.0, 1.0, 0.0], atol=1e-9)
    assert math.isclose(ext2["ray_total_dl"], 10_000.0, rel_tol=1e-9)

    ext3 = json.loads(_run_bridge("--extract", str(h5_path), "--index", "3").stdout)
    inv_sqrt2 = 1.0 / math.sqrt(2.0)
    assert np.allclose(ext3["ray_dir"], [inv_sqrt2, inv_sqrt2, 0.0], atol=1e-9)
    assert math.isclose(ext3["ray_total_dl"], 5_000.0, rel_tol=1e-9)


def test_non_parallel_per_ray_dir_and_total_dl_los_integral(tmp_path: Path) -> None:
    """Verify per-ray ray_dir and ray_total_dl work identically for LOS integral (dm/frm) files."""
    h5_path = tmp_path / "integral_TNG50-1_z0.5_n2000d2-rndfullbox_dm.hdf5"
    redshift = 0.5
    scale = 1.0 / ((1.0 + redshift) * TNG_H)
    ray_pos = np.array(
        [
            [10_500.0, 10_000.0, 0.0],
            [9_900.0, 10_015.0, 10_000.0],
        ],
        dtype=np.float32,
    )
    ray_dir = np.array([[0.0, 0.0, 1.0], [1.0, 0.0, 0.0]], dtype=np.float64)
    ray_total_dl = np.array([35_000.0, 200.0], dtype=np.float64)

    _write_synthetic_integral_h5(
        h5_path,
        ray_pos=ray_pos,
        ray_dir=ray_dir,
        ray_total_dl=ray_total_dl,
        field="dm",
        redshift=redshift,
    )

    insp = json.loads(_run_bridge("--inspect", str(h5_path)).stdout)
    assert insp["ray_dir"] is None
    assert insp["ray_dir_per_ray"] is True
    assert insp["ray_total_dl"] is None
    assert insp["ray_total_dl_per_ray"] is True

    matched = json.loads(
        _run_bridge(
            "--match-subhalo",
            str(h5_path),
            "--pos",
            "10000,10000,10000",
            "--max-b-kpc",
            "100",
            "--cutout-half-kpc",
            "250",
        ).stdout
    )
    assert [m["ray_index"] for m in matched["matches"]] == [1]
    m1 = matched["matches"][0]
    assert math.isclose(m1["b_kpc"], 15.0 * scale, rel_tol=1e-5)
    assert np.allclose(m1["ray_dir"], [1.0, 0.0, 0.0], atol=1e-9)
    assert math.isclose(m1["ray_total_dl"], 200.0, rel_tol=1e-9)
    half1 = 0.5 * 200.0 * scale
    assert np.allclose(m1["p0_kpc"], [-half1, 15.0 * scale, 0.0], atol=1e-4)
    assert np.allclose(m1["p1_kpc"], [half1, 15.0 * scale, 0.0], atol=1e-4)

    ext1 = json.loads(_run_bridge("--extract", str(h5_path), "--index", "1").stdout)
    assert np.allclose(ext1["ray_dir"], [1.0, 0.0, 0.0], atol=1e-9)
    assert math.isclose(ext1["ray_total_dl"], 200.0, rel_tol=1e-9)


def test_shared_single_row_ray_dir_and_1d_single_dl_broadcast(tmp_path: Path) -> None:
    """Verify (1, 3) ray_dir and (1,) ray_total_dl broadcast gracefully across all N rays."""
    h5_path = tmp_path / "shared_1row.hdf5"
    ray_pos = np.array(
        [
            [4_000.0, 10_000.0, 10_000.0],
            [4_000.0, 10_010.0, 10_000.0],
            [4_000.0, 10_020.0, 10_000.0],
        ],
        dtype=np.float32,
    )
    _write_synthetic_salsa_spectra_h5(
        h5_path,
        ray_pos=ray_pos,
        ray_dir=np.array([[2.0, 0.0, 0.0]], dtype=np.float64),
        ray_total_dl=np.array([12_000.0], dtype=np.float64),
        redshift=0.0,
    )

    insp = json.loads(_run_bridge("--inspect", str(h5_path)).stdout)
    assert np.allclose(insp["ray_dir"], [1.0, 0.0, 0.0], atol=1e-9)
    assert insp["ray_dir_per_ray"] is False
    assert math.isclose(insp["ray_total_dl"], 12_000.0, rel_tol=1e-9)
    assert insp["ray_total_dl_per_ray"] is False

    matched = json.loads(
        _run_bridge(
            "--match-subhalo",
            str(h5_path),
            "--pos",
            "10000,10000,10000",
            "--max-b-kpc",
            "100",
        ).stdout
    )
    assert [m["ray_index"] for m in matched["matches"]] == [0, 1, 2]
    for m in matched["matches"]:
        assert np.allclose(m["ray_dir"], [1.0, 0.0, 0.0], atol=1e-9)
        assert math.isclose(m["ray_total_dl"], 12_000.0, rel_tol=1e-9)

    ext2 = json.loads(_run_bridge("--extract", str(h5_path), "--index", "2").stdout)
    assert np.allclose(ext2["ray_dir"], [1.0, 0.0, 0.0], atol=1e-9)
    assert math.isclose(ext2["ray_total_dl"], 12_000.0, rel_tol=1e-9)


def test_finite_segment_excludes_distant_short_ray_and_clips_asymmetric_endpoints(
    tmp_path: Path,
) -> None:
    """Short segments stopping far from subhalo must be excluded; matched segments clip to actual bounds."""
    h5_path = tmp_path / "abs_spectra_TNG50-1_z0.5_n50d2-rndzoomhalos_DESI_MgII.hdf5"
    redshift = 0.5
    box_size = 35_000.0
    scale = 1.0 / ((1.0 + redshift) * TNG_H)
    cutout_half_kpc = 250.0

    # Subhalo at (10000, 10000, 10000):
    # - Ray 0: starts at x=0 along +x with dl=300 (ends at x=300, 9700 ckpc/h short of subhalo) -> EXCLUDED
    # - Ray 1: starts at x=9950 along +x with dl=500 (ends at x=10450), offset +20 in y -> MATCHED,
    #          with p0 clipped to actual ray start (-50*scale) and p1 clipped to +cutout_half_kpc (+250)
    ray_pos = np.array(
        [
            [0.0, 10_020.0, 10_000.0],
            [9_950.0, 10_020.0, 10_000.0],
        ],
        dtype=np.float32,
    )
    ray_dir = np.array([[1.0, 0.0, 0.0], [1.0, 0.0, 0.0]], dtype=np.float64)
    ray_total_dl = np.array([300.0, 500.0], dtype=np.float64)
    _write_synthetic_salsa_spectra_h5(
        h5_path,
        ray_pos=ray_pos,
        ray_dir=ray_dir,
        ray_total_dl=ray_total_dl,
        redshift=redshift,
        snapshot=67,
        box_size=box_size,
    )

    matched = json.loads(
        _run_bridge(
            "--match-subhalo",
            str(h5_path),
            "--pos",
            "10000,10000,10000",
            "--box-size",
            str(box_size),
            "--max-b-kpc",
            "100",
            "--cutout-half-kpc",
            str(cutout_half_kpc),
        ).stdout
    )
    assert matched["total_candidates"] == 1
    assert [m["ray_index"] for m in matched["matches"]] == [1]
    m = matched["matches"][0]
    assert math.isclose(m["b_kpc"], 20.0 * scale, rel_tol=1e-5)
    assert np.allclose(m["p0_kpc"], [-50.0 * scale, 20.0 * scale, 0.0], atol=1e-4)
    assert np.allclose(m["p1_kpc"], [cutout_half_kpc, 20.0 * scale, 0.0], atol=1e-4)


def test_sky_plane_azimuth_distinct_for_non_z_rays(tmp_path: Path) -> None:
    """Azimuth must span [0, 360) in the sky plane perpendicular to d_hat for +x, +y, and +z rays."""
    h5_path = tmp_path / "azimuth_non_z.hdf5"
    box_size = 35_000.0
    sub = [10_000.0, 10_000.0, 10_000.0]

    # 4 +x rays around subhalo (+y, +z, -y, -z) -> 0, 90, 180, 270 deg
    # 4 +y rays around subhalo (+x, -z, -x, +z) -> 0, 90, 180, 270 deg
    # 2 +z rays around subhalo (+x, +y) -> 0, 90 deg (preserves +z convention)
    ray_pos = np.array(
        [
            [0.0, 10_010.0, 10_000.0],
            [0.0, 10_000.0, 10_011.0],
            [0.0, 9_988.0, 10_000.0],
            [0.0, 10_000.0, 9_987.0],
            [10_014.0, 0.0, 10_000.0],
            [10_000.0, 0.0, 9_985.0],
            [9_984.0, 0.0, 10_000.0],
            [10_000.0, 0.0, 10_017.0],
            [10_018.0, 10_000.0, 0.0],
            [10_000.0, 10_019.0, 0.0],
        ],
        dtype=np.float32,
    )
    ray_dir = np.array(
        [
            [1.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 0.0, 1.0],
        ],
        dtype=np.float64,
    )
    ray_total_dl = np.full(10, box_size, dtype=np.float64)
    _write_synthetic_salsa_spectra_h5(
        h5_path,
        ray_pos=ray_pos,
        ray_dir=ray_dir,
        ray_total_dl=ray_total_dl,
        redshift=0.0,
        box_size=box_size,
    )

    matched = json.loads(
        _run_bridge(
            "--match-subhalo",
            str(h5_path),
            "--pos",
            f"{sub[0]},{sub[1]},{sub[2]}",
            "--box-size",
            str(box_size),
            "--max-b-kpc",
            "100",
            "--limit",
            "20",
        ).stdout
    )
    by_idx = {m["ray_index"]: m["azimuth_deg"] for m in matched["matches"]}
    expected = {
        0: 0.0,
        1: 90.0,
        2: 180.0,
        3: 270.0,
        4: 0.0,
        5: 90.0,
        6: 180.0,
        7: 270.0,
        8: 0.0,
        9: 90.0,
    }
    assert set(by_idx.keys()) == set(expected.keys())
    for idx, exp_deg in expected.items():
        assert math.isclose(by_idx[idx], exp_deg, abs_tol=1e-5), (idx, by_idx[idx], exp_deg)


def test_oblique_fullbox_ray_periodic_image_minimization(tmp_path: Path) -> None:
    """Oblique full-box ray near periodic boundary must minimize distance across periodic images."""
    h5_path = tmp_path / "oblique_periodic.hdf5"
    box_size = 35_000.0
    redshift = 0.0
    scale = 1.0 / TNG_H

    # d_hat = (1, 1, 0)/sqrt(2), subhalo at (0, 0, 0), ray_pos = (0.49*L, 0.51*L, 0).
    # Component-wise min-image gives delta = (+0.49*L, -0.49*L, 0) -> b ~ 0.693*L (~35,800 kpc),
    # whereas periodic image shift (0, +1, 0) gives (+0.49*L, +0.51*L, 0) -> b = 0.01*sqrt(2)*L*scale (~731 kpc).
    ray_pos = np.array([[0.49 * box_size, 0.51 * box_size, 0.0]], dtype=np.float64)
    ray_dir = np.array([[1.0, 1.0, 0.0]], dtype=np.float64)
    ray_total_dl = np.array([box_size], dtype=np.float64)
    _write_synthetic_salsa_spectra_h5(
        h5_path,
        ray_pos=ray_pos,
        ray_dir=ray_dir,
        ray_total_dl=ray_total_dl,
        redshift=redshift,
        box_size=box_size,
    )

    expected_b = 0.01 * math.sqrt(2.0) * box_size * scale
    matched = json.loads(
        _run_bridge(
            "--match-subhalo",
            str(h5_path),
            "--pos",
            "0,0,0",
            "--box-size",
            str(box_size),
            "--max-b-kpc",
            str(expected_b + 50.0),
        ).stdout
    )
    assert matched["total_candidates"] == 1
    assert math.isclose(matched["matches"][0]["b_kpc"], expected_b, rel_tol=1e-5)

