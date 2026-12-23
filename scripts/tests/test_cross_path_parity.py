"""Cross-path parity & cosmology/inspect regression tests for scripts/hdf5_mmap_bridge.py."""

from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

h5py = pytest.importorskip("h5py")

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import hdf5_mmap_bridge as bridge  # noqa: E402


def test_msun_and_unit_mass_constants_are_consistent() -> None:
    """UNIT_MASS_G must equal exactly 1e10 * MSUN_G (matching universal_import.rs)."""
    assert math.isclose(bridge.UNIT_MASS_G / bridge.MSUN_G, 1.0e10, rel_tol=1e-12)
    assert math.isclose(bridge.MSUN_G, 1.988409870698051e33, rel_tol=1e-12)
    assert math.isclose(bridge.UNIT_LENGTH_CM, 3.0856775814913673e21, rel_tol=1e-12)


def test_estimate_r200c_handles_none_cosmology(tmp_path: Path) -> None:
    """_estimate_r200c_kpc must handle None a/h cleanly and default None Omega_m/Omega_Lambda to Planck 2018."""
    p = tmp_path / "no_cosmo.hdf5"
    with h5py.File(p, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["NumPart_ThisFile"] = np.array([2, 0, 0, 0, 0, 0], dtype=np.int64)
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=np.array([[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]]))

    r200_no_a, used_dm_no_a = bridge._estimate_r200c_kpc(
        r_gas_kpc=np.array([1.0, 10.0]),
        m_gas_msun=np.array([1e9, 1e9]),
        gas_stride_scale=1.0,
        shards=[str(p)],
        active_shard_indices=[0],
        coord_scale=1.0,
        mass_scale_msun=1.0,
        center=np.zeros(3),
        periodic_box=0.0,
        a=None,
        h=0.7,
        omega_m=None,
        omega_lambda=None,
        r_max_kpc=50.0,
    )
    assert r200_no_a is None
    assert used_dm_no_a is False

    r200_def, used_dm_def = bridge._estimate_r200c_kpc(
        r_gas_kpc=np.array([1.0, 10.0]),
        m_gas_msun=np.array([1e9, 1e9]),
        gas_stride_scale=1.0,
        shards=[str(p)],
        active_shard_indices=[0],
        coord_scale=1.0,
        mass_scale_msun=1.0,
        center=np.zeros(3),
        periodic_box=0.0,
        a=1.0,
        h=0.7,
        omega_m=None,
        omega_lambda=None,
        r_max_kpc=50.0,
    )
    r200_exp, used_dm_exp = bridge._estimate_r200c_kpc(
        r_gas_kpc=np.array([1.0, 10.0]),
        m_gas_msun=np.array([1e9, 1e9]),
        gas_stride_scale=1.0,
        shards=[str(p)],
        active_shard_indices=[0],
        coord_scale=1.0,
        mass_scale_msun=1.0,
        center=np.zeros(3),
        periodic_box=0.0,
        a=1.0,
        h=0.7,
        omega_m=0.3089,
        omega_lambda=0.6911,
        r_max_kpc=50.0,
    )
    assert used_dm_def is False and used_dm_exp is False
    assert r200_def == pytest.approx(r200_exp, rel=1e-12)


def test_eds_zero_omega_lambda_stellar_age(tmp_path: Path) -> None:
    """OmegaLambda=0.0 (Einstein-de Sitter) must NOT be replaced with 0.6911."""
    # Exact EdS age at z=0 (a=1) from a_form=0.5 with h=0.7, Omega_m=1.0, Omega_lambda=0.0:
    # t(a) = 2 / (3 H0) * a^(3/2)
    h = 0.7
    h0_gyr_inv = h * 0.1022712165
    expected_age = (2.0 / (3.0 * h0_gyr_inv)) * (1.0 - 0.5**1.5)
    got_age = float(bridge._flat_lcdm_age_gyr(np.array([0.5]), 1.0, h, 1.0, 0.0)[0])
    assert math.isclose(got_age, expected_age, rel_tol=1e-6)

    # End-to-end star load with OmegaLambda=0.0
    p = tmp_path / "eds_stars.hdf5"
    with h5py.File(p, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Time"] = 1.0
        hdr.attrs["HubbleParam"] = h
        hdr.attrs["Omega0"] = 1.0
        hdr.attrs["OmegaLambda"] = 0.0
        hdr.attrs["ComovingIntegrationOn"] = 1
        hdr.attrs["BoxSize"] = 1000.0
        hdr.attrs["NumPart_ThisFile"] = np.array([2, 0, 0, 0, 2, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([2, 0, 0, 0, 2, 0], dtype=np.int64)
        hdr.attrs["NumFilesPerSnapshot"] = 1
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=np.array([[100.0, 100.0, 100.0], [110.0, 100.0, 100.0]]))
        p0.create_dataset("Velocities", data=np.zeros((2, 3)))
        p0.create_dataset("Density", data=np.array([1e-6, 1e-6]))
        p0.create_dataset("Temperature", data=np.array([1e5, 1e5]))
        p0.create_dataset("Masses", data=np.array([1e-5, 1e-5]))
        p4 = f.create_group("PartType4")
        p4.create_dataset("Coordinates", data=np.array([[100.0, 100.0, 100.0], [105.0, 100.0, 100.0]]))
        p4.create_dataset("Velocities", data=np.zeros((2, 3)))
        p4.create_dataset("Masses", data=np.array([1e-5, 1e-5]))
        p4.create_dataset("GFM_StellarFormationTime", data=np.array([0.5, 0.5]))

    _meta, _arrays, stars, stats = bridge.load_parttype0_multifile(str(p))
    assert stats["omega_m"] == pytest.approx(1.0)
    assert stats["omega_lambda"] == pytest.approx(0.0)
    assert stars is not None
    np.testing.assert_allclose(stars["age_gyr"], expected_age, rtol=1e-5)


def test_swift_smoothed_element_mass_fractions_populated(tmp_path: Path) -> None:
    """SWIFT SmoothedElementMassFractions must populate elem_*_frac and elem_xh_frac."""
    p = tmp_path / "swift_elems.hdf5"
    with h5py.File(p, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Scale-factor"] = 1.0
        hdr.attrs["BoxSize"] = np.array([10.0, 10.0, 10.0])
        hdr.attrs["NumPart_ThisFile"] = np.array([3, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([3, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["Cosmological run"] = 0
        f.create_group("Code").attrs["Code"] = "SWIFT"
        units = f.create_group("Units")
        units.attrs["Unit length in cgs (U_L)"] = 1000.0 * bridge.UNIT_LENGTH_CM
        units.attrs["Unit mass in cgs (U_M)"] = bridge.UNIT_MASS_G
        units.attrs["Unit time in cgs (U_t)"] = 1000.0 * bridge.UNIT_LENGTH_CM / 1.0e5
        cosmo = f.create_group("Cosmology")
        cosmo.attrs["h"] = 0.6777
        cosmo.attrs["Omega_m"] = 0.307
        cosmo.attrs["Omega_lambda"] = 0.693
        f.create_group("HydroScheme").attrs["Kernel function"] = "Cubic spline (M4)"
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=np.array([[1.0, 1.0, 1.0], [1.1, 1.0, 1.0], [1.0, 1.1, 1.0]]))
        p0.create_dataset("Velocities", data=np.zeros((3, 3)))
        p0.create_dataset("Densities", data=np.full(3, 1.0e-5))
        p0.create_dataset("Temperatures", data=np.full(3, 1.0e5))
        p0.create_dataset("Masses", data=np.full(3, 1.0e-4))
        p0.create_dataset("SmoothingLengths", data=np.full(3, 0.002))
        p0.create_dataset("SmoothedMetalMassFractions", data=np.full(3, 0.0127))
        elems = np.tile(np.array([0.74, 0.24, 0.0021, 0.0007, 0.0052, 0.0011, 0.0006, 0.00065, 0.0013]), (3, 1))
        p0.create_dataset("SmoothedElementMassFractions", data=elems)

    _meta, arrays, _stars, stats = bridge.load_parttype0_multifile(str(p))
    assert "elem_c_frac" in arrays
    np.testing.assert_allclose(arrays["z_zsun"], 1.0, rtol=1e-6)
    assert not any("Metallicity not found" in w for w in stats["unit_warnings"])
    np.testing.assert_allclose(arrays["elem_c_frac"], 0.0021, rtol=1e-6)
    np.testing.assert_allclose(arrays["elem_o_frac"], 0.0052, rtol=1e-6)
    np.testing.assert_allclose(arrays["elem_fe_frac"], 0.0013, rtol=1e-6)
    np.testing.assert_allclose(arrays["elem_h_frac"], 0.74, rtol=1e-6)


def test_multishard_header_only_shard0_inspect_and_primary_only_cli(tmp_path: Path) -> None:
    """Header-only shard 0 with gas in shard 1 must discover gas_fields and counts when primary_only=False."""
    snapdir = tmp_path / "snapdir_099"
    snapdir.mkdir()
    s0 = snapdir / "snap_099.0.hdf5"
    s1 = snapdir / "snap_099.1.hdf5"
    with h5py.File(s0, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.2
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["BoxSize"] = 50000.0
        hdr.attrs["NumFilesPerSnapshot"] = 2
        hdr.attrs["NumPart_ThisFile"] = np.array([0, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([0, 0, 0, 0, 0, 0], dtype=np.int64)
    with h5py.File(s1, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.2
        hdr.attrs["HubbleParam"] = 0.6774
        hdr.attrs["BoxSize"] = 50000.0
        hdr.attrs["NumFilesPerSnapshot"] = 2
        hdr.attrs["NumPart_ThisFile"] = np.array([5, 0, 0, 0, 0, 0], dtype=np.int64)
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=np.zeros((5, 3)))
        p0.create_dataset("Density", data=np.ones(5))
        p0.create_dataset("GFM_Metallicity", data=np.full(5, 0.0127))

    # Full multi-shard inspect discovers gas_fields and gas_count from shard 1
    full = bridge.inspect_path(str(snapdir), primary_only=False)
    assert full["gas_count"] == 5
    assert "GFM_Metallicity" in full["gas_fields"]
    assert full["sim_code"] == "AREPO/TNG"

    # CLI --primary-only on shard 0 only inspects shard 0
    proc = subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / "hdf5_mmap_bridge.py"), "--inspect", "--primary-only", "--", str(s0)],
        capture_output=True,
        text=True,
        check=True,
    )
    import json
    prim = json.loads(proc.stdout)
    assert prim["shard_count"] == 1
    assert prim["gas_fields"] == []


def test_gadget4_parameters_cosmology_and_cgs1_flag_cosmology_trailer(tmp_path: Path) -> None:
    """Gadget-4 /Parameters Omega0/OmegaLambda must reach stats and CGS1_FLAG_COSMOLOGY trailer."""
    import io
    import struct

    p = tmp_path / "gadget4_cosmo.hdf5"
    with h5py.File(p, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.5
        hdr.attrs["Time"] = 1.0 / 1.5
        hdr.attrs["BoxSize"] = 25000.0
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["NumPart_ThisFile"] = np.array([3, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([3, 0, 0, 0, 0, 0], dtype=np.int64)
        params = f.create_group("Parameters")
        params.attrs["HubbleParam"] = 0.702
        params.attrs["Omega0"] = 0.272
        params.attrs["OmegaLambda"] = 0.728
        params.attrs["ComovingIntegrationOn"] = 1
        params.attrs["UnitLength_in_cm"] = 3.0856775814913673e21
        params.attrs["UnitMass_in_g"] = 1.988409870698051e43
        params.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=np.array([[10.0, 10.0, 10.0], [11.0, 10.0, 10.0], [10.0, 11.0, 10.0]]))
        p0.create_dataset("Velocities", data=np.zeros((3, 3)))
        p0.create_dataset("Density", data=np.full(3, 1.0e-5))
        p0.create_dataset("InternalEnergy", data=np.full(3, 1.0e3))
        p0.create_dataset("Masses", data=np.full(3, 1.0e-4))
        p0.create_dataset("SmoothingLength", data=np.full(3, 1.0))

    meta, arrays, stars, stats = bridge.load_parttype0_multifile(str(p))
    assert stats["comoving"] is True
    assert stats["hubble"] == pytest.approx(0.702)
    assert stats["omega_m"] == pytest.approx(0.272)
    assert stats["omega_lambda"] == pytest.approx(0.728)
    assert meta["cosmology"] == pytest.approx((70.2, 0.272, 0.728))

    buf = io.BytesIO()
    bridge.write_cgs1(buf, meta, arrays, stars)
    raw = buf.getvalue()
    magic, version, num_cells, _z, _box, _cx, _cy, _cz, _rvir, _code, flags = struct.unpack_from(
        "<4sIQddddddII", raw, 0
    )
    assert magic == b"CGS1"
    assert version == 4
    assert num_cells == 3
    assert flags & bridge.CGS1_FLAG_COSMOLOGY
    assert flags & bridge.CGS1_FLAG_VSYS
    assert flags & bridge.CGS1_FLAG_FILE_BASIS
    # The kernel record (u32 length + JSON) closes the file; the fixed-size trailers sit before it.
    assert flags & bridge.CGS1_FLAG_GAS_KERNEL
    raw = raw[: -4 - len(json.dumps(meta["gas_kernel"]))]
    # Trailing layout: cosmology (<3d, 24B) + vsys (<3d, 24B) + file_to_local_basis (<9d, 72B) = 120B
    h0_c, om_c, ol_c = struct.unpack_from("<3d", raw, len(raw) - 120)
    assert (h0_c, om_c, ol_c) == pytest.approx((70.2, 0.272, 0.728))

    # Invalid/NaN Omega0/OmegaLambda must return None instead of fabricating 0.3/0.7
    p_bad = tmp_path / "bad_omega.hdf5"
    with h5py.File(p_bad, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Time"] = 1.0
        hdr.attrs["HubbleParam"] = 0.7
        hdr.attrs["Omega0"] = float("nan")
        hdr.attrs["OmegaLambda"] = "not-a-number"
        hdr.attrs["BoxSize"] = 1000.0
    with h5py.File(p_bad, "r") as rf:
        _z, _a, _h, _box, om, ol = bridge._extract_cosmology_and_box(rf, "GADGET4")
        assert om is None
        assert ol is None


def test_multishard_fire2_star_fields_in_later_shard_discovered(tmp_path: Path) -> None:
    """When PartType0 is in shard 0 and PartType4 stars live only in shard 1, inspect discovers star_fields."""
    snapdir = tmp_path / "snapdir_600"
    snapdir.mkdir()
    s0 = snapdir / "snapshot_600.0.hdf5"
    s1 = snapdir / "snapshot_600.1.hdf5"
    with h5py.File(s0, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["HubbleParam"] = 0.702
        hdr.attrs["BoxSize"] = 60000.0
        hdr.attrs["NumFilesPerSnapshot"] = 2
        hdr.attrs["NumPart_ThisFile"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([4, 0, 0, 0, 3, 0], dtype=np.int64)
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=np.zeros((4, 3)))
        p0.create_dataset("SmoothingLength", data=np.ones(4))
        p0.create_dataset("Metallicity", data=np.full((4, 11), 0.01))
    with h5py.File(s1, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["HubbleParam"] = 0.702
        hdr.attrs["BoxSize"] = 60000.0
        hdr.attrs["NumFilesPerSnapshot"] = 2
        hdr.attrs["NumPart_ThisFile"] = np.array([0, 0, 0, 0, 3, 0], dtype=np.int64)
        p4 = f.create_group("PartType4")
        p4.create_dataset("Coordinates", data=np.ones((3, 3)))
        p4.create_dataset("StellarFormationTime", data=np.full(3, 0.5))

    manifest = bridge.inspect_path(str(snapdir), primary_only=False)
    assert manifest["sim_code"] == "GIZMO/FIRE-2"
    assert manifest["stars_count"] == 3
    assert "StellarFormationTime" in manifest["star_fields"]
