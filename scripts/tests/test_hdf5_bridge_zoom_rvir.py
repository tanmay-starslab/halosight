"""Regression tests for Issue #1509: cosmological zoom-in R200c sizing in hdf5_mmap_bridge."""

from __future__ import annotations

import pathlib
import sys

import h5py
import numpy as np
import pytest

SCRIPTS_DIR = pathlib.Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import hdf5_mmap_bridge as bridge  # noqa: E402


def _write_zoom_hdf5(
    path: pathlib.Path,
    *,
    box_ckpc_h: float = 58480.0,
    h: float = 0.68,
    omega_m: float | None = 0.31,
    omega_lambda: float | None = 0.69,
    comoving_integration_on: int | None = None,
    n_halo_gas: int = 800,
    n_zoom_gas: int = 2400,
    n_halo_dm: int = 1600,
    n_zoom_dm: int = 800,
    use_mass_table_for_dm: bool = False,
) -> None:
    """Create a synthetic FIRE-like cosmological zoom-in HDF5 snapshot.

    Places a dwarf halo (M200c ~ 2.2e11 Msun, R200c ~ 125 kpc) at box center,
    embedded in a 2.5 Mpc high-resolution zoom-in region (r_p90 ~ 1800 kpc).
    """
    rng = np.random.default_rng(1509)
    center_phys = np.array([42000.0, 41000.0, 39000.0], dtype=np.float64)

    def _sphere_pts(n: int, r_lo: float, r_hi: float, power: float = 1.0) -> np.ndarray:
        u = rng.uniform(0.0, 1.0, size=n) ** power
        r = r_lo + (r_hi - r_lo) * u
        cos_t = rng.uniform(-1.0, 1.0, size=n)
        sin_t = np.sqrt(np.maximum(0.0, 1.0 - cos_t * cos_t))
        phi = rng.uniform(0.0, 2.0 * np.pi, size=n)
        return center_phys + r[:, None] * np.stack([sin_t * np.cos(phi), sin_t * np.sin(phi), cos_t], axis=1)

    # Halo gas: ~2e10 Msun within 110 kpc; Zoom-in IGM gas: ~4e10 Msun spread over 300..2300 kpc
    c_g_halo = _sphere_pts(n_halo_gas, 0.5, 110.0, power=2.0)
    c_g_zoom = _sphere_pts(n_zoom_gas, 300.0, 2300.0, power=0.6)
    c_gas = np.vstack([c_g_halo, c_g_zoom])
    r_gas = np.linalg.norm(c_gas - center_phys, axis=1)
    m_gas_msun = np.concatenate([
        np.full(n_halo_gas, 2.0e10 / n_halo_gas),
        np.full(n_zoom_gas, 4.0e10 / n_zoom_gas),
    ])
    rho_cgs = np.where(r_gas < 15.0, 1e-24, np.where(r_gas < 120.0, 1e-27, 1e-30))
    # Convert physical kpc -> code ckpc/h (at a=1: code = phys * h)
    # Convert Msun -> code 1e10 Msun/h (code = msun * h / 1e10)
    coord_to_code = h
    mass_to_code = h / 1.0e10
    rho_to_code = (3.085677581491367e21 ** 3) / (1.98847e43 * (h ** 2))

    # Halo DM: ~2.0e11 Msun within 120 kpc; Zoom-in DM: ~2.0e11 Msun over 300..2300 kpc
    c_dm_halo = _sphere_pts(n_halo_dm, 1.0, 120.0, power=1.5)
    c_dm_zoom = _sphere_pts(n_zoom_dm, 300.0, 2300.0, power=0.6)
    c_dm = np.vstack([c_dm_halo, c_dm_zoom])
    dm_part_msun = 2.0e11 / n_halo_dm
    m_dm_msun = np.full(c_dm.shape[0], dm_part_msun)

    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = box_ckpc_h
        hdr.attrs["Time"] = 1.0
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["HubbleParam"] = h
        if omega_m is not None:
            hdr.attrs["Omega0"] = omega_m
        if omega_lambda is not None:
            hdr.attrs["OmegaLambda"] = omega_lambda
        if comoving_integration_on is not None:
            hdr.attrs["ComovingIntegrationOn"] = comoving_integration_on
        hdr.attrs["Flag_Metals"] = 11
        hdr.attrs["NumFilesPerSnapshot"] = 1
        hdr.attrs["NumPart_ThisFile"] = np.array([c_gas.shape[0], c_dm.shape[0], 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([c_gas.shape[0], c_dm.shape[0], 0, 0, 0, 0], dtype=np.int64)
        mt = np.zeros(6, dtype=np.float64)
        if use_mass_table_for_dm:
            mt[1] = dm_part_msun * mass_to_code
        hdr.attrs["MassTable"] = mt

        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=(c_gas * coord_to_code).astype(np.float32))
        p0.create_dataset("Velocities", data=np.zeros_like(c_gas, dtype=np.float32))
        p0.create_dataset("Masses", data=(m_gas_msun * mass_to_code).astype(np.float32))
        p0.create_dataset("Density", data=(rho_cgs * rho_to_code).astype(np.float32))
        p0.create_dataset("InternalEnergy", data=np.full(c_gas.shape[0], 500.0, dtype=np.float32))
        p0.create_dataset("ElectronAbundance", data=np.full(c_gas.shape[0], 1.15, dtype=np.float32))
        p0.create_dataset("SmoothingLength", data=np.full(c_gas.shape[0], 2.0, dtype=np.float32))

        p1 = f.create_group("PartType1")
        p1.create_dataset("Coordinates", data=(c_dm * coord_to_code).astype(np.float32))
        if not use_mass_table_for_dm:
            p1.create_dataset("Masses", data=(m_dm_msun * mass_to_code).astype(np.float32))


@pytest.mark.parametrize("use_mass_table", [False, True])
def test_zoom_in_rvir_not_inflated_by_lagrangian_region(tmp_path: pathlib.Path, use_mass_table: bool) -> None:
    snap = tmp_path / f"zoom_mt_{int(use_mass_table)}.hdf5"
    _write_zoom_hdf5(snap, use_mass_table_for_dm=use_mass_table)

    meta, _arrays, _stars, _stats = bridge.load_parttype0_multifile(str(snap))
    assert 90.0 <= meta["rvir_kpc"] <= 170.0, f"expected dwarf R200c ~125 kpc, got {meta['rvir_kpc']}"
    assert meta["box_size_kpc"] <= 600.0, f"expected compact L0 box, got {meta['box_size_kpc']}"
    assert abs(meta["box_size_kpc"] - 3.2 * meta["rvir_kpc"]) < 20.0


def test_zoom_in_rvir_consistent_under_max_cells_striding(tmp_path: pathlib.Path) -> None:
    snap = tmp_path / "zoom_strided.hdf5"
    _write_zoom_hdf5(snap)

    meta_full, _, _, _ = bridge.load_parttype0_multifile(str(snap))
    meta_strided, _, _, _ = bridge.load_parttype0_multifile(str(snap), max_cells=600)
    assert abs(meta_strided["rvir_kpc"] - meta_full["rvir_kpc"]) / meta_full["rvir_kpc"] < 0.25


def test_tight_subhalo_cutout_keeps_existing_sizing(tmp_path: pathlib.Path) -> None:
    """A tight TNG-like subhalo cutout (r_p90 ~ R200c) must not be shrunk by zoom-in sizing."""
    snap = tmp_path / "cutout_tight.hdf5"
    _write_zoom_hdf5(
        snap,
        box_ckpc_h=24000.0,
        n_halo_gas=1500,
        n_zoom_gas=20,
        n_halo_dm=1500,
        n_zoom_dm=20,
    )
    meta, _, _, _ = bridge.load_parttype0_multifile(str(snap))
    assert 60.0 <= meta["rvir_kpc"] <= 160.0
    assert meta["box_size_kpc"] <= 600.0


def test_zoom_in_comoving_missing_omega_defaults_to_planck(tmp_path: pathlib.Path) -> None:
    """Comoving zoom-ins omitting Omega0/OmegaLambda must default to Planck values instead of crashing."""
    snap = tmp_path / "zoom_no_omega.hdf5"
    _write_zoom_hdf5(snap)
    with h5py.File(snap, "r+") as f:
        hdr = f["Header"].attrs
        del hdr["Omega0"]
        del hdr["OmegaLambda"]
        hdr["ComovingIntegrationOn"] = 1

    meta, _arrays, _stars, stats = bridge.load_parttype0_multifile(str(snap))
    assert 90.0 <= meta["rvir_kpc"] <= 170.0
    assert any("Omega0/OmegaLambda not found" in w for w in stats["unit_warnings"])


def test_zoom_in_parttype2_contamination_warning_and_inspect(tmp_path: pathlib.Path) -> None:
    """inspect_path reports PartType2/3 fields/counts and load warns only when low-res DM enters R_vir."""
    snap_clean = tmp_path / "zoom_pt2_clean.hdf5"
    snap_dirty = tmp_path / "zoom_pt2_dirty.hdf5"
    h = 0.68
    center_code = np.array([42000.0, 41000.0, 39000.0]) * h
    for p, offset_kpc in ((snap_clean, 900.0), (snap_dirty, 25.0)):
        _write_zoom_hdf5(p)
        with h5py.File(p, "r+") as f:
            pt2 = f.create_group("PartType2")
            pt2.create_dataset(
                "Coordinates",
                data=(center_code + np.array([[offset_kpc * h, 0.0, 0.0], [950.0 * h, 0.0, 0.0]])).astype(np.float32),
            )
            pt2.create_dataset("Masses", data=np.full(2, 1e-2, dtype=np.float32))
            nt = f["Header"].attrs["NumPart_Total"].copy()
            nt[2] = 2
            f["Header"].attrs["NumPart_Total"] = nt
            f["Header"].attrs["NumPart_ThisFile"] = nt

    manifest = bridge.inspect_path(str(snap_dirty))
    assert manifest["part_counts"]["PartType2"] == 2
    assert manifest["low_res_dm_count"] == 2
    assert "Coordinates" in manifest["part2_fields"]

    *_, stats_clean = bridge.load_parttype0_multifile(str(snap_clean))
    assert not any("Zoom-in contamination" in w for w in stats_clean["unit_warnings"])

    *_, stats_dirty = bridge.load_parttype0_multifile(str(snap_dirty))
    assert any("Zoom-in contamination" in w and "PartType2/3" in w for w in stats_dirty["unit_warnings"])


def test_sparse_cutout_n_lt_100_periodic_boundary_centering(tmp_path: pathlib.Path) -> None:
    """Sparse n < 100 cutouts straddling 0/BoxSize must center near the cluster, not at BoxSize/2."""
    snap = tmp_path / "sparse_edge.hdf5"
    box = 100.0
    n = 24
    rng = np.random.default_rng(1862)
    coords = np.empty((n, 3), dtype=np.float32)
    coords[:12, 0] = rng.uniform(0.2, 1.8, size=12)
    coords[12:, 0] = rng.uniform(98.2, 99.8, size=12)
    coords[:, 1] = rng.uniform(49.0, 51.0, size=n)
    coords[:, 2] = rng.uniform(49.0, 51.0, size=n)

    with h5py.File(snap, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = box
        hdr.attrs["Redshift"] = 0.0
        hdr.attrs["Time"] = 1.0
        hdr.attrs["HubbleParam"] = 1.0
        hdr.attrs["ComovingIntegrationOn"] = 0
        hdr.attrs["UnitLength_in_cm"] = 3.0856775814913673e21
        hdr.attrs["UnitMass_in_g"] = 1.988409870698051e43
        hdr.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5
        hdr.attrs["NumPart_ThisFile"] = np.array([n, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["NumPart_Total"] = np.array([n, 0, 0, 0, 0, 0], dtype=np.int64)
        hdr.attrs["MassTable"] = np.zeros(6)
        p0 = f.create_group("PartType0")
        p0.create_dataset("Coordinates", data=coords)
        p0.create_dataset("Density", data=np.full(n, 1e-6, dtype=np.float32))
        p0.create_dataset("InternalEnergy", data=np.full(n, 100.0, dtype=np.float32))
        p0.create_dataset("Masses", data=np.full(n, 1e-5, dtype=np.float32))

    meta, arrays, _stars, _stats = bridge.load_parttype0_multifile(str(snap))
    cx = meta["center_kpc"][0]
    assert cx <= 5.0 or cx >= 95.0, f"expected periodic cluster center near 0/100, got {cx}"
    assert float(np.max(np.abs(arrays["x_kpc"]))) < 5.0


def test_zoom_in_rvir_missing_omegas_uses_planck_defaults(tmp_path: pathlib.Path) -> None:
    """Comoving zoom-in with ComovingIntegrationOn=1 and omitted Omega0/OmegaLambda must not crash."""
    snap = tmp_path / "zoom_missing_omega.hdf5"
    _write_zoom_hdf5(
        snap,
        omega_m=None,
        omega_lambda=None,
        comoving_integration_on=1,
    )

    meta, _arrays, _stars, stats = bridge.load_parttype0_multifile(str(snap))
    assert stats["omega_m"] is None
    assert stats["omega_lambda"] is None
    assert 90.0 <= meta["rvir_kpc"] <= 170.0, f"expected dwarf R200c ~125 kpc, got {meta['rvir_kpc']}"
    assert meta["box_size_kpc"] <= 600.0, f"expected compact L0 box, got {meta['box_size_kpc']}"


def test_estimate_r200c_slab_striding_matches_full_dm(tmp_path: pathlib.Path, monkeypatch) -> None:
    """_estimate_r200c_kpc must open PartType1 via _open_h5 and stride DM in bounded slabs."""
    snap = tmp_path / "zoom_slabs.hdf5"
    _write_zoom_hdf5(snap, n_halo_dm=2000, n_zoom_dm=1000)

    opened_paths: list[str] = []
    orig_open_h5 = bridge._open_h5

    def spy_open_h5(path: str):
        opened_paths.append(path)
        return orig_open_h5(path)

    monkeypatch.setattr(bridge, "_open_h5", spy_open_h5)
    monkeypatch.setattr(bridge, "SLAB_ROWS", 512)

    with orig_open_h5(str(snap)) as f:
        c_gas = f["PartType0/Coordinates"][:] / 0.68
        m_gas = f["PartType0/Masses"][:] * (1.0e10 / 0.68)
    center = np.array([42000.0, 41000.0, 39000.0], dtype=np.float64)
    r_gas = np.linalg.norm(c_gas - center, axis=1)

    r200_strided, used_dm = bridge._estimate_r200c_kpc(
        r_gas_kpc=r_gas,
        m_gas_msun=m_gas,
        gas_stride_scale=1.0,
        shards=[str(snap)],
        active_shard_indices=[0],
        coord_scale=1.0 / 0.68,
        mass_scale_msun=1.0e10 / 0.68,
        center=center,
        periodic_box=58480.0 / 0.68,
        a=1.0,
        h=0.68,
        omega_m=0.31,
        omega_lambda=0.69,
        r_max_kpc=2500.0,
        max_dm_samples=500,
    )
    assert used_dm is True
    assert r200_strided is not None and 90.0 <= r200_strided <= 170.0
    assert len(opened_paths) >= 2, "PartType1 count and read passes must use _open_h5"
