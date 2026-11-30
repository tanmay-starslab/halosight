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
        f.create_dataset("ray_dir", data=np.array([0.0, 0.0, 1.0], dtype=np.float64))
        f.create_dataset("ray_total_dl", data=np.float64(box_size))


def _write_synthetic_integral_h5(
    path: Path,
    *,
    ray_pos: np.ndarray,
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
        f.create_dataset("ray_dir", data=np.array([0.0, 0.0, 1.0], dtype=np.float64))
        f.create_dataset("ray_total_dl", data=np.float64(box_size))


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


@pytest.mark.parametrize("cell_centered", [False, True])
def test_o1_uniform_fullbox_parity_with_bridge_bruteforce(
    tmp_path: Path, cell_centered: bool
) -> None:
    """Verify O(1) n1000d2-fullbox arithmetic matches bridge vectorized ray_pos matching 100%."""
    n_per_dim = 32
    box_size = 35_000.0
    redshift = 0.5
    dx = box_size / n_per_dim
    offset = 0.5 if cell_centered else 0.0

    # Construct deterministic uniform N x N grid with idx = ix * N + iy
    coords = (np.arange(n_per_dim, dtype=np.float64) + offset) * dx
    gx, gy = np.meshgrid(coords, coords, indexing="ij")
    ray_pos = np.column_stack([gx.ravel(), gy.ravel(), np.zeros(n_per_dim * n_per_dim)])

    h5_path = tmp_path / f"uniform_{int(cell_centered)}.hdf5"
    _write_synthetic_salsa_spectra_h5(
        h5_path, ray_pos=ray_pos, redshift=redshift, snapshot=67, box_size=box_size
    )

    # Subhalo placed near periodic corner (34950, 25, 10000)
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

    # O(1) arithmetic solver (mirrors Rust `match_uniform_fullbox_rays`)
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
                o1_pairs.append((ix * n_per_dim + iy, b))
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
