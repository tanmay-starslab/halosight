"""Unit tests for `scripts/convert_the_well_ism.py` using a tiny synthetic HDF5 fixture."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import struct
import subprocess
import sys
from pathlib import Path

import pytest

h5py = pytest.importorskip("h5py")
np = pytest.importorskip("numpy")

SCRIPTS = Path(__file__).resolve().parent.parent
CONVERTER_PATH = SCRIPTS / "convert_the_well_ism.py"
CGS1_HEADER = struct.Struct("<4sIQddddddII")


def _load_converter():
    spec = importlib.util.spec_from_file_location("convert_the_well_ism", CONVERTER_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write_synthetic_well_hdf5(
    path: Path,
    *,
    n: int = 4,
    ny: int | None = None,
    n_traj: int = 2,
    n_steps: int = 3,
    inject_nan: bool = False,
) -> dict:
    """Create a tiny synthetic HDF5 matching The Well `supernova_explosion_64` schema."""
    ny_val = n if ny is None else ny
    rng = np.random.default_rng(42)
    density = rng.uniform(0.05, 5.0, size=(n_traj, n_steps, n, ny_val, n)).astype(np.float32)
    temperature = rng.uniform(20.0, 1.0e6, size=(n_traj, n_steps, n, ny_val, n)).astype(np.float32)
    pressure = (density * temperature * 1.868e-4).astype(np.float32)
    velocity = rng.normal(0.0, 5.0, size=(n_traj, n_steps, n, ny_val, n, 3)).astype(np.float32)

    # Exercise temperature floor (1.0 K) on one corner cell at traj=1, timestep=1
    if n_traj > 1 and n_steps > 1:
        temperature[1, 1, 0, 0, 0] = 0.0
    if inject_nan:
        density[0, 1, 0, 0, 0] = np.nan

    times = np.linspace(0.0, 0.2, n_steps, dtype=np.float32)
    x_axis = np.linspace(-1.0, 1.0, n, dtype=np.float32)
    y_axis = np.linspace(-1.0, 1.0, ny_val, dtype=np.float32)
    z_axis = np.linspace(-1.0, 1.0, n, dtype=np.float32)

    with h5py.File(path, "w") as f:
        f.attrs["dataset_name"] = "supernova_explosion"
        f.attrs["grid_type"] = "cartesian"
        f.attrs["n_spatial_dims"] = 3
        f.attrs["n_trajectories"] = n_traj
        f.attrs["Msun"] = 0.1
        f.attrs["rho0"] = 44.5
        f.attrs["T0"] = 100.0
        f.attrs["Z"] = 1.0

        dims = f.create_group("dimensions")
        dims.create_dataset("time", data=times)
        dims.create_dataset("x", data=x_axis)
        dims.create_dataset("y", data=y_axis)
        dims.create_dataset("z", data=z_axis)

        scalars = f.create_group("scalars")
        scalars.create_dataset("Msun", data=np.float32(0.1))
        scalars.create_dataset("rho0", data=np.float32(44.5))
        scalars.create_dataset("T0", data=np.float32(100.0))
        scalars.create_dataset("Z", data=np.float32(1.0))

        t0 = f.create_group("t0_fields")
        t0.create_dataset("density", data=density)
        t0.create_dataset("temperature", data=temperature)
        t0.create_dataset("pressure", data=pressure)

        t1 = f.create_group("t1_fields")
        t1.create_dataset("velocity", data=velocity)
        f.create_group("t2_fields")

    return {
        "density": density,
        "temperature": temperature,
        "pressure": pressure,
        "velocity": velocity,
        "times": times,
    }


def test_convert_snapshot_writes_valid_cgs1_and_manifest(tmp_path: Path) -> None:
    conv = _load_converter()
    hdf5_path = tmp_path / "supernova_explosion_Msun_0.1_dim64_synth.hdf5"
    out_dir = tmp_path / "bundle"
    raw = _write_synthetic_well_hdf5(hdf5_path, n=4, n_traj=2, n_steps=3)

    manifest = conv.convert_snapshot(hdf5_path, out_dir, traj=1, timestep=1)

    cgs1_path = out_dir / "gas.cgs1"
    sha_path = out_dir / "gas.cgs1.sha256"
    manifest_path = out_dir / "manifest.json"
    assert cgs1_path.is_file()
    assert sha_path.is_file()
    assert manifest_path.is_file()

    num_cells = 4**3
    expected_bytes = CGS1_HEADER.size + 12 * 4 * num_cells + 80 + 24 + 72
    data = cgs1_path.read_bytes()
    assert len(data) == expected_bytes
    assert manifest["cgs1"]["bytes"] == expected_bytes

    magic, ver, n, redshift, box_kpc, cx, cy, cz, rvir_kpc, code_id, flags = CGS1_HEADER.unpack(
        data[: CGS1_HEADER.size]
    )
    assert magic == b"CGS1"
    assert ver == 4
    assert n == num_cells
    assert redshift == 0.0
    assert box_kpc == pytest.approx(0.060)
    assert (cx, cy, cz) == (0.0, 0.0, 0.0)
    assert rvir_kpc == pytest.approx(0.030)
    assert code_id == 5  # SimFormat::AthenaPP
    assert flags == ((1 << 10) | (1 << 11))  # VSYS | FILE_BASIS

    cols = np.frombuffer(data, dtype="<f4", count=12 * num_cells, offset=CGS1_HEADER.size).reshape(12, num_cells)
    assert np.isfinite(cols).all()

    # Voxel centers tile [-0.030, +0.030]^3 kpc with spacing dx_kpc and outer faces at +-0.030 kpc
    dx_kpc = 0.060 / 4.0
    expected_centers = -0.030 + (np.arange(4) + 0.5) * dx_kpc
    for axis_col in cols[:3]:
        centers = np.unique(axis_col)
        assert len(centers) == 4
        np.testing.assert_allclose(np.diff(centers), dx_kpc, rtol=1e-6)
        assert centers[0] - 0.5 * dx_kpc == pytest.approx(-0.030)
        assert centers[-1] + 0.5 * dx_kpc == pytest.approx(0.030)
        np.testing.assert_allclose(centers, expected_centers, rtol=1e-6)

    # Velocities, density -> n_H, temperature (with 1 K floor), Z, hsml, mass, x_hi
    vel_expected = (raw["velocity"][1, 1] * conv.V_UNIT_KMS).reshape(-1, 3).T
    np.testing.assert_allclose(cols[3:6], vel_expected, rtol=1e-6)

    rho_flat = raw["density"][1, 1].reshape(-1).astype(np.float64)
    np.testing.assert_allclose(cols[6], rho_flat * conv.NH_PER_RHO_SIM, rtol=1e-6)
    temp_expected = np.maximum(raw["temperature"][1, 1].reshape(-1), 1.0)
    np.testing.assert_allclose(cols[7], temp_expected, rtol=1e-6)
    assert cols[7, 0] == pytest.approx(1.0)
    np.testing.assert_allclose(cols[8], 1.0)
    np.testing.assert_allclose(cols[9], 0.060 / 4.0)
    np.testing.assert_allclose(cols[10], rho_flat * (conv.M_UNIT_MSUN / num_cells), rtol=1e-6)
    np.testing.assert_array_equal(cols[11], 0.0)

    # Basis + num_stars=0 + vsys trailer + file_to_local_basis trailer
    trailer_offset = CGS1_HEADER.size + 12 * 4 * num_cells
    *basis_rot, num_stars = struct.unpack_from("<9dQ", data, trailer_offset)
    assert num_stars == 0
    np.testing.assert_allclose(np.array(basis_rot).reshape(3, 3), np.eye(3))
    vsys = struct.unpack_from("<3d", data, trailer_offset + 80)
    file_basis = struct.unpack_from("<9d", data, trailer_offset + 80 + 24)
    assert vsys == (0.0, 0.0, 0.0)
    np.testing.assert_allclose(np.array(file_basis).reshape(3, 3), np.eye(3))

    # SHA-256 and manifest provenance checks
    digest = hashlib.sha256(data).hexdigest()
    assert manifest["cgs1"]["sha256"] == digest
    assert sha_path.read_text(encoding="utf-8").strip() == f"{digest}  gas.cgs1"
    loaded_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert loaded_manifest["license"] == "CC-BY-4.0"
    assert isinstance(loaded_manifest["changes_made"], str) and loaded_manifest["changes_made"]
    assert loaded_manifest["source_file"] == hdf5_path.name
    assert loaded_manifest["selection"]["trajectory_index"] == 1
    assert loaded_manifest["selection"]["timestep_index"] == 1
    assert loaded_manifest["selection"]["time_myr"] == pytest.approx(float(raw["times"][1]))
    dois_and_arxiv = {p.get("doi") or p.get("arxiv") for p in loaded_manifest["papers"]}
    assert "10.1093/mnras/stad2864" in dois_and_arxiv
    assert any(p.get("arxiv") == "2311.08460" for p in loaded_manifest["papers"])
    assert any(p.get("arxiv") == "2412.00568" for p in loaded_manifest["papers"])
    assert "cloudy_table" in loaded_manifest["field_provenance"]["x_hi"]


def test_convert_snapshot_rejects_bad_indices_grid_and_nans(tmp_path: Path) -> None:
    conv = _load_converter()

    good = tmp_path / "good.hdf5"
    _write_synthetic_well_hdf5(good, n=4, n_traj=1, n_steps=2)
    with pytest.raises(ValueError, match="traj=1 out of range"):
        conv.convert_snapshot(good, tmp_path / "out1", traj=1, timestep=0)
    with pytest.raises(ValueError, match="timestep=2 out of range"):
        conv.convert_snapshot(good, tmp_path / "out2", traj=0, timestep=2)

    non_cubic = tmp_path / "non_cubic.hdf5"
    _write_synthetic_well_hdf5(non_cubic, n=4, ny=6, n_traj=1, n_steps=2)
    with pytest.raises(ValueError, match="cubic grid"):
        conv.convert_snapshot(non_cubic, tmp_path / "out3", traj=0, timestep=0)

    nan_file = tmp_path / "nan.hdf5"
    _write_synthetic_well_hdf5(nan_file, n=4, n_traj=1, n_steps=2, inject_nan=True)
    with pytest.raises(ValueError, match="non-finite"):
        conv.convert_snapshot(nan_file, tmp_path / "out4", traj=0, timestep=1)

    neg_rho_file = tmp_path / "neg_rho.hdf5"
    _write_synthetic_well_hdf5(neg_rho_file, n=4, n_traj=1, n_steps=2)
    with h5py.File(neg_rho_file, "r+") as f:
        f["t0_fields/density"][0, 0, 0, 0, 0] = -0.1
    with pytest.raises(ValueError, match="negative"):
        conv.convert_snapshot(neg_rho_file, tmp_path / "out5", traj=0, timestep=0)

    non_uniform_file = tmp_path / "non_uniform.hdf5"
    _write_synthetic_well_hdf5(non_uniform_file, n=4, n_traj=1, n_steps=2)
    with h5py.File(non_uniform_file, "r+") as f:
        f["dimensions/x"][...] = np.array([-1.0, -0.5, 0.2, 1.0], dtype=np.float32)
    with pytest.raises(ValueError, match="uniformly spaced"):
        conv.convert_snapshot(non_uniform_file, tmp_path / "out6", traj=0, timestep=0)


def test_convert_snapshot_accepts_already_cell_centered_axes(tmp_path: Path) -> None:
    conv = _load_converter()
    hdf5_path = tmp_path / "cell_centered.hdf5"
    _write_synthetic_well_hdf5(hdf5_path, n=4, n_traj=1, n_steps=2)
    centered_axis = (-1.0 + (np.arange(4, dtype=np.float64) + 0.5) * (2.0 / 4.0)).astype(np.float32)
    with h5py.File(hdf5_path, "r+") as f:
        for ax in ("x", "y", "z"):
            f[f"dimensions/{ax}"][...] = centered_axis

    out_dir = tmp_path / "out_centered"
    conv.convert_snapshot(hdf5_path, out_dir, traj=0, timestep=0)
    data = (out_dir / "gas.cgs1").read_bytes()
    cols = np.frombuffer(data, dtype="<f4", count=12 * 64, offset=CGS1_HEADER.size).reshape(12, 64)
    dx_kpc = 0.060 / 4.0
    expected_centers = -0.030 + (np.arange(4) + 0.5) * dx_kpc
    for axis_col in cols[:3]:
        np.testing.assert_allclose(np.unique(axis_col), expected_centers, rtol=1e-6)


def test_cli_entrypoint_smoke(tmp_path: Path) -> None:
    hdf5_path = tmp_path / "cli_input.hdf5"
    out_dir = tmp_path / "cli_out"
    _write_synthetic_well_hdf5(hdf5_path, n=4, n_traj=1, n_steps=2)

    proc = subprocess.run(
        [sys.executable, str(CONVERTER_PATH), str(hdf5_path), str(out_dir), "--traj", "0", "--timestep", "1"],
        capture_output=True,
        text=True,
        check=True,
    )
    summary = json.loads(proc.stdout)
    assert summary["num_cells"] == 64
    assert Path(summary["cgs1"]).is_file()
    assert Path(summary["manifest"]).is_file()
