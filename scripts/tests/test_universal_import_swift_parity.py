"""Parity tests for SWIFT Kernel gamma scaling between hdf5_mmap_bridge.py and universal_import.rs."""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest

h5py = pytest.importorskip("h5py")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import hdf5_mmap_bridge as bridge  # noqa: E402


def _write_swift_hdf5(path: Path, hsml_mpc: list[float], hydro_attrs: dict) -> None:
    mpc_cm = 3.0856775814913673e24
    msun_g = 1.988409870698051e33
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Scale-factor"] = 1.0
        hdr.attrs["BoxSize"] = np.array([25.0, 25.0, 25.0], dtype=np.float64)
        hdr.attrs["NumPart_ThisFile"] = np.array([len(hsml_mpc), 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([len(hsml_mpc), 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["Cosmological run"] = 0

        units = f.create_group("Units")
        units.attrs["Unit length in cgs (U_L)"] = mpc_cm
        units.attrs["Unit mass in cgs (U_M)"] = 1.0e10 * msun_g
        units.attrs["Unit time in cgs (U_t)"] = mpc_cm / 1.0e5

        cosmo = f.create_group("Cosmology")
        cosmo.attrs["h"] = 0.6777
        cosmo.attrs["Omega_m"] = 0.307
        cosmo.attrs["Omega_lambda"] = 0.693
        cosmo.attrs["Redshift"] = 0.0
        cosmo.attrs["Scale-factor"] = 1.0

        hs = f.create_group("HydroScheme")
        for k, v in hydro_attrs.items():
            hs.attrs[k] = v

        p0 = f.create_group("PartType0")
        n = len(hsml_mpc)
        p0.create_dataset("Coordinates", data=np.zeros((n, 3), dtype=np.float32))
        p0.create_dataset("Velocities", data=np.zeros((n, 3), dtype=np.float32))
        p0.create_dataset("Densities", data=np.full(n, 1.0e-5, dtype=np.float32))
        p0.create_dataset("Temperatures", data=np.full(n, 1.0e5, dtype=np.float32))
        p0.create_dataset("Masses", data=np.full(n, 1.0e-4, dtype=np.float32))
        p0.create_dataset("SmoothingLengths", data=np.array(hsml_mpc, dtype=np.float32))
        p0.create_dataset("SmoothedMetalMassFractions", data=np.full(n, 0.0127, dtype=np.float32))


def test_swift_kernel_gamma_matches_universal_import_constants(tmp_path: Path) -> None:
    """Verify hdf5_mmap_bridge._swift_kernel_gamma matches universal_import.rs kernel gamma table."""
    expected_kernels = {
        "Cubic spline (M4)": math.sqrt(10.0 / 3.0),
        "Quartic spline (M5)": math.sqrt(375.0 / 92.0),
        "Quintic spline (M6)": math.sqrt(135.0 / 28.0),
        "Wendland C2": math.sqrt(15.0 / 4.0),
        "Wendland C4": math.sqrt(39.0 / 8.0),
        "Wendland C6": math.sqrt(6.0),
    }
    for name, expected_gamma in expected_kernels.items():
        snap_path = tmp_path / f"swift_{name.replace(' ', '_')}.hdf5"
        _write_swift_hdf5(snap_path, [0.002], {"Kernel function": name})
        warnings: list[str] = []
        with h5py.File(snap_path, "r") as f:
            g = bridge._swift_kernel_gamma(f, warnings.append)
        assert math.isclose(g, expected_gamma, rel_tol=1e-9), f"{name}: {g} != {expected_gamma}"
        assert not warnings

    # Explicit Kernel gamma overrides Kernel function
    explicit_path = tmp_path / "swift_explicit.hdf5"
    _write_swift_hdf5(explicit_path, [0.002], {"Kernel gamma": 2.12345})
    warnings = []
    with h5py.File(explicit_path, "r") as f:
        g = bridge._swift_kernel_gamma(f, warnings.append)
    assert math.isclose(g, 2.12345, rel_tol=1e-9)
    assert not warnings

    # Missing HydroScheme defaults to Cubic spline (M4) with a warning
    default_path = tmp_path / "swift_default.hdf5"
    _write_swift_hdf5(default_path, [0.002], {})
    warnings = []
    with h5py.File(default_path, "r") as f:
        g = bridge._swift_kernel_gamma(f, warnings.append)
    assert math.isclose(g, math.sqrt(10.0 / 3.0), rel_tol=1e-9)
    assert len(warnings) == 1


def test_swift_smoothed_metal_mass_fractions_parttype0_and_parttype4(tmp_path: Path) -> None:
    """Verify SWIFT SmoothedMetalMassFractions is read in both PartType0 and PartType4."""
    snap_path = tmp_path / "swift_smoothed_metals.hdf5"
    _write_swift_hdf5(snap_path, [0.002, 0.002, 0.002], {"Kernel function": "Cubic spline (M4)"})
    with h5py.File(snap_path, "a") as f:
        f.create_group("Code").attrs["Code"] = "SWIFT"
        # Add unsmoothed MetalMassFractions with a distinct value to confirm Smoothed wins.
        f["PartType0"].create_dataset("MetalMassFractions", data=np.full(3, 0.00127, dtype=np.float32))
        pt4 = f.create_group("PartType4")
        pt4.create_dataset("Coordinates", data=np.array([[0.1, 0.0, 0.0], [0.2, 0.0, 0.0], [0.0, 0.1, 0.0]], dtype=np.float32))
        pt4.create_dataset("Velocities", data=np.zeros((3, 3), dtype=np.float32))
        pt4.create_dataset("Masses", data=np.full(3, 1.0e-5, dtype=np.float32))
        pt4.create_dataset("BirthScaleFactors", data=np.full(3, 0.5, dtype=np.float32))
        pt4.create_dataset("SmoothedMetalMassFractions", data=np.full(3, 0.0127, dtype=np.float32))
        pt4.create_dataset("MetalMassFractions", data=np.full(3, 0.00127, dtype=np.float32))

    meta, arrays, stars, stats = bridge.load_parttype0_multifile(str(snap_path))
    assert meta["code_type"] == 13
    np.testing.assert_allclose(arrays["z_zsun"], 1.0, rtol=1e-6)
    assert stars is not None
    np.testing.assert_allclose(stars["metallicity_zsun"], 1.0, rtol=1e-6)
    assert not any("Metallicity not found" in w for w in stats["unit_warnings"])
