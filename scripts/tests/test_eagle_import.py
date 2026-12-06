"""EAGLE HDF5 import regression tests for scripts/hdf5_mmap_bridge.py.

The fixture follows the EAGLE particle-data release paper (The EAGLE team 2017, arXiv:1706.09899, Sec. 2.3.8):
datasets are named Mass, Coordinates, Velocity (singular); Coordinates carry CGSConversionFactor = 3.08e24,
h-scale-exponent = -1, aexp-scale-exponent = 1; Velocity carries 1e5, h^0, a^1/2; Mass carries 1.989e43, h^-1, a^0.
The other attributes (Density, SmoothingLength, StarFormationRate) are derived from the same code units for this test,
not copied from a real file.

Run: python3 -m pytest scripts/tests/test_eagle_import.py
"""
import os
import sys
import tempfile

import h5py
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import hdf5_mmap_bridge as br  # noqa: E402

MPC_CM = 3.08e24  # value printed for Coordinates in arXiv:1706.09899 Sec. 2.3.8
M_UNIT_G = 1.989e43
H = 0.6777
Z_RED = 1.0
A = 1.0 / (1.0 + Z_RED)
N_PER_SHARD = 4
ELEMENTS = {
    "Hydrogen": 0.70,
    "Carbon": 2.5e-3,
    "Nitrogen": 7.0e-4,
    "Oxygen": 6.0e-3,
    "Neon": 1.2e-3,
    "Magnesium": 7.0e-4,
    "Silicon": 6.5e-4,
    "Iron": 1.3e-3,
}


def _ds(grp, name, data, cgs, aexp, hexp):
    d = grp.create_dataset(name, data=np.asarray(data, dtype=np.float64))
    d.attrs["CGSConversionFactor"] = cgs
    d.attrs["aexp-scale-exponent"] = aexp
    d.attrs["h-scale-exponent"] = hexp
    return d


def _gas_velocity(i):
    # Code velocity 100*i km/s along x -> physical sqrt(a) * 100*i km/s
    return [100.0 * i, 0.0, 0.0]


def _write_shard(path, shard, n_files, *, header_only=False, drop=(), sfr_attrs=True, smoothed=None, smoothed_fields=True):
    smoothed = dict(ELEMENTS) if smoothed is None else smoothed
    n_gas = 0 if header_only else N_PER_SHARD
    with h5py.File(path, "w") as f:
        hdr = f.create_group("Header")
        hdr.attrs["BoxSize"] = 12.5 * H  # 12.5 cMpc box in cMpc/h
        hdr.attrs["Redshift"] = Z_RED
        hdr.attrs["ExpansionFactor"] = A
        hdr.attrs["Time"] = A
        hdr.attrs["HubbleParam"] = H
        hdr.attrs["Omega0"] = 0.307
        hdr.attrs["OmegaLambda"] = 0.693
        hdr.attrs["OmegaBaryon"] = 0.04825
        hdr.attrs["NumFilesPerSnapshot"] = n_files
        hdr.attrs["NumPart_ThisFile"] = np.array([n_gas, 0, 0, 0, 1 if shard == 0 and not header_only else 0, 0])
        hdr.attrs["NumPart_Total"] = np.array([N_PER_SHARD * 2, 0, 0, 0, 1, 1], dtype=np.uint32)
        hdr.attrs["NumPart_Total_HighWord"] = np.zeros(6, dtype=np.uint32)
        hdr.attrs["MassTable"] = np.zeros(6)
        hdr.attrs["RunLabel"] = "RefL0012N0188"  # real labels do not contain "eagle"
        u = f.create_group("Units")
        u.attrs["UnitLength_in_cm"] = MPC_CM
        u.attrs["UnitMass_in_g"] = M_UNIT_G
        u.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5
        if header_only:
            return
        base = shard * N_PER_SHARD
        idx = np.arange(base, base + N_PER_SHARD)
        pt0 = f.create_group("PartType0")
        # 0.01 cMpc/h spacing along x, centred in the box
        coords = np.stack([3.0 + 0.01 * idx, np.full_like(idx, 3.0, dtype=float), np.full_like(idx, 3.0, dtype=float)], 1)
        _ds(pt0, "Coordinates", coords, MPC_CM, 1.0, -1.0)
        if "Velocity" not in drop:
            _ds(pt0, "Velocity", [_gas_velocity(i) for i in idx], 1.0e5, 0.5, 0.0)
        _ds(pt0, "Mass", np.full(N_PER_SHARD, 1.0e-4), M_UNIT_G, 0.0, -1.0)
        _ds(pt0, "Density", np.full(N_PER_SHARD, 1.0e2), M_UNIT_G / MPC_CM**3, -3.0, 2.0)
        _ds(pt0, "SmoothingLength", np.full(N_PER_SHARD, 0.005), MPC_CM, 1.0, -1.0)
        if "Temperature" not in drop:
            _ds(pt0, "Temperature", np.full(N_PER_SHARD, 2.0e4), 1.0, 0.0, 0.0)
        _ds(pt0, "InternalEnergy", np.full(N_PER_SHARD, 1.0e2), 1.0e10, 0.0, 0.0)
        _ds(pt0, "Metallicity", np.full(N_PER_SHARD, 0.002), 1.0, 0.0, 0.0)
        if smoothed_fields:
            _ds(pt0, "SmoothedMetallicity", np.full(N_PER_SHARD, 0.02), 1.0, 0.0, 0.0)
        sfr = pt0.create_dataset("StarFormationRate", data=np.full(N_PER_SHARD, 0.5))
        if sfr_attrs:
            # Stored in Msun/yr for this fixture: factor converts to g/s
            sfr.attrs["CGSConversionFactor"] = br.MSUN_G / br.YR_TO_S
            sfr.attrs["aexp-scale-exponent"] = 0.0
            sfr.attrs["h-scale-exponent"] = 0.0
        if smoothed_fields:
            sm = pt0.create_group("SmoothedElementAbundance")
            for el, val in smoothed.items():
                _ds(sm, el, np.full(N_PER_SHARD, val), 1.0, 0.0, 0.0)
        pa = pt0.create_group("ElementAbundance")
        for el, val in ELEMENTS.items():
            _ds(pa, el, np.full(N_PER_SHARD, val * 0.5 if el != "Hydrogen" else val), 1.0, 0.0, 0.0)
        if shard == 0:
            pt4 = f.create_group("PartType4")
            _ds(pt4, "Coordinates", [[3.02, 3.0, 3.0]], MPC_CM, 1.0, -1.0)
            _ds(pt4, "Velocity", [[300.0, 0.0, 0.0]], 1.0e5, 0.5, 0.0)
            _ds(pt4, "Mass", [1.0e-4], M_UNIT_G, 0.0, -1.0)
            _ds(pt4, "StellarFormationTime", [0.3], 1.0, 0.0, 0.0)
            _ds(pt4, "SmoothedMetallicity", [0.0127], 1.0, 0.0, 0.0)
            pt5 = f.create_group("PartType5")
            _ds(pt5, "Coordinates", [[3.02, 3.0, 3.0]], MPC_CM, 1.0, -1.0)
            _ds(pt5, "Velocity", [[-200.0, 0.0, 0.0]], 1.0e5, 0.5, 0.0)
            _ds(pt5, "Mass", [1.0e-4], M_UNIT_G, 0.0, -1.0)
            _ds(pt5, "BH_Mass", [1.0e-4], M_UNIT_G, 0.0, -1.0)


def _write_snapshot(d, n_files=2, write=None, **kw):
    snapdir = os.path.join(d, "snapshot_014_z001p000")
    os.makedirs(snapdir)
    for s in range(n_files) if write is None else write:
        _write_shard(os.path.join(snapdir, f"snap_014_z001p000.{s}.hdf5"), s, n_files, **kw)
    return snapdir


def _speeds_rel_first(arrays):
    v = np.stack([arrays["vx_kms"], arrays["vy_kms"], arrays["vz_kms"]], 1).astype(np.float64)
    return np.linalg.norm(v - v[0], axis=1)


def test_eagle_singular_velocity_two_shards_z1():
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d)
        meta, arrays, stars, stats = br.load_parttype0_multifile(snap)
        assert meta["code_type"] == 4
        assert stats["shards_total"] == 2 and stats["shards_read"] == 2
        assert meta["num_cells"] == 2 * N_PER_SHARD
        # Order follows shard and row order; |v_i - v_0| = 100 * i * sqrt(a) km/s (EAGLE Velocity a^1/2)
        np.testing.assert_allclose(_speeds_rel_first(arrays), 100.0 * np.arange(8) * np.sqrt(A), rtol=1e-5, atol=1e-3)
        # Mass a^0 h^-1 (arXiv:1706.09899 Eq. 2)
        np.testing.assert_allclose(arrays["mass_msun"], 1.0e-4 * M_UNIT_G / br.MSUN_G / H, rtol=1e-5)
        # Spacing 0.01 cMpc/h -> 10 * a / h physical kpc (MPC_CM / KPC_CM rescales the paper's 3.08e24)
        pos = np.stack([arrays["x_kpc"], arrays["y_kpc"], arrays["z_kpc"]], 1).astype(np.float64)
        np.testing.assert_allclose(np.linalg.norm(pos[1] - pos[0]), 0.01 * MPC_CM / br.UNIT_LENGTH_CM * A / H, rtol=1e-4)
        # Star and BH velocities come from the singular name as well (non-zero relative to gas)
        assert stars is not None and stars["has_kinematics"]
        v_gas0 = np.array([arrays["vx_kms"][0], arrays["vy_kms"][0], arrays["vz_kms"][0]], dtype=np.float64)
        v_star = np.array([stars["vx_kms"][0], stars["vy_kms"][0], stars["vz_kms"][0]], dtype=np.float64)
        np.testing.assert_allclose(np.linalg.norm(v_star - v_gas0), 300.0 * np.sqrt(A), rtol=1e-4)
        bh = arrays["_black_holes"]
        v_bh = np.array([bh["vx_kms"][0], bh["vy_kms"][0], bh["vz_kms"][0]], dtype=np.float64)
        np.testing.assert_allclose(np.linalg.norm(v_bh - v_gas0), 200.0 * np.sqrt(A), rtol=1e-4)
        # SFR via its CGSConversionFactor, no fallback warning on a complete snapshot
        np.testing.assert_allclose(arrays["sfr_msun_yr"], 0.5, rtol=1e-4)
        assert not any("incomplete" in w or "StarFormationRate" in w for w in stats["unit_warnings"])


def test_eagle_metallicity_and_elements_come_from_smoothed_fields():
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d)
        _meta, arrays, _stars, _stats = br.load_parttype0_multifile(snap)
        np.testing.assert_allclose(arrays["z_zsun"], 0.02 / br.Z_SOLAR, rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_o_frac"], ELEMENTS["Oxygen"], rtol=1e-5)
        rho = 1.0e2 * M_UNIT_G / MPC_CM**3 * H**2 / A**3
        np.testing.assert_allclose(arrays["nh_cm3"], rho * 0.70 / br.PROTON_MASS_G, rtol=1e-4)


def test_eagle_element_falls_back_per_element_to_particle_abundance():
    smoothed = {k: v for k, v in ELEMENTS.items() if k not in ("Hydrogen", "Iron")}
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d, smoothed=smoothed)
        _meta, arrays, _stars, stats = br.load_parttype0_multifile(snap)
        rho = 1.0e2 * M_UNIT_G / MPC_CM**3 * H**2 / A**3
        # X_H from ElementAbundance (0.70), not XH_DEFAULT (0.76)
        np.testing.assert_allclose(arrays["nh_cm3"], rho * 0.70 / br.PROTON_MASS_G, rtol=1e-4)
        np.testing.assert_allclose(arrays["elem_fe_frac"], 0.5 * ELEMENTS["Iron"], rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_o_frac"], ELEMENTS["Oxygen"], rtol=1e-5)
        warns = stats["unit_warnings"]
        assert any("Hydrogen read from ElementAbundance" in w for w in warns)
        assert any("Iron read from ElementAbundance" in w for w in warns)


def test_eagle_missing_shard_is_reported():
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d, n_files=3, write=(0, 1))
        _meta, _arrays, _stars, stats = br.load_parttype0_multifile(snap)
        warns = stats["unit_warnings"]
        assert any("NumFilesPerSnapshot is 3 but 2 shard" in w for w in warns)
        # Warnings must stay parseable by the comma/colon splitter in crates/cgs-core/src/io/multifile.rs
        assert not any(":" in w for w in warns)


def test_eagle_cell_total_mismatch_is_reported():
    with tempfile.TemporaryDirectory() as d:
        # Only shard .0 on disk: header says 2 files and 8 gas cells, 4 are found
        snap = _write_snapshot(d, n_files=2, write=(0,))
        _meta, _arrays, _stars, stats = br.load_parttype0_multifile(snap)
        warns = stats["unit_warnings"]
        assert any("NumPart_Total lists 8 gas cells" in w for w in warns)


def test_eagle_header_only_first_shard_still_detected():
    with tempfile.TemporaryDirectory() as d:
        snapdir = os.path.join(d, "snapshot_014_z001p000")
        os.makedirs(snapdir)
        _write_shard(os.path.join(snapdir, "snap_014_z001p000.0.hdf5"), 0, 3, header_only=True)
        for s in (1, 2):
            _write_shard(os.path.join(snapdir, f"snap_014_z001p000.{s}.hdf5"), s, 3)
        shards, _ = br.discover_hdf5_shards(snapdir)
        assert len(shards) == 3
        meta, arrays, _stars, _stats = br.load_parttype0_multifile(snapdir)
        assert meta["code_type"] == 4
        assert "elem_o_frac" in arrays
        manifest = br.inspect_path(snapdir)
        assert manifest["sim_code"] == "EAGLE"


def test_eagle_sfr_without_attributes_warns():
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d, sfr_attrs=False)
        _meta, arrays, _stars, stats = br.load_parttype0_multifile(snap)
        assert any("StarFormationRate has no CGSConversionFactor" in w for w in stats["unit_warnings"])
        # Raw 0.5 is read as Msun/yr, the unit real EAGLE files declare (CGSConversionFactor = MSUN_G / YR_TO_S)
        np.testing.assert_allclose(arrays["sfr_msun_yr"], 0.5, rtol=1e-4)


def test_eagle_missing_temperature_warns_and_uses_ionised_mu():
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d, drop=("Temperature",))
        _meta, arrays, _stars, stats = br.load_parttype0_multifile(snap)
        assert any("fully ionised" in w for w in stats["unit_warnings"])
        xh = 0.70
        mu = 4.0 / (1.0 + 3.0 * xh + 4.0 * xh * 1.16)
        t = br.GAMMA_MINUS_1 * 1.0e2 * 1.0e10 * mu * br.PROTON_MASS_G / br.BOLTZMANN_K_ERG
        np.testing.assert_allclose(arrays["temp_k"], t, rtol=1e-4)


def test_eagle_element_abundance_only_file():
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d, smoothed_fields=False)
        meta, arrays, _stars, stats = br.load_parttype0_multifile(snap)
        assert meta["code_type"] == 4
        np.testing.assert_allclose(arrays["z_zsun"], 0.002 / br.Z_SOLAR, rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_o_frac"], 0.5 * ELEMENTS["Oxygen"], rtol=1e-5)
        rho = 1.0e2 * M_UNIT_G / MPC_CM**3 * H**2 / A**3
        np.testing.assert_allclose(arrays["nh_cm3"], rho * 0.70 / br.PROTON_MASS_G, rtol=1e-4)
        assert not any("ElementAbundance" in w for w in stats["unit_warnings"])


def test_eagle_shard_selection_does_not_report_incomplete():
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d)
        meta, _arrays, _stars, stats = br.load_parttype0_multifile(snap, selected_shards={0})
        assert meta["num_cells"] == N_PER_SHARD
        assert not any("incomplete" in w for w in stats["unit_warnings"])


def test_eagle_cutout_file_skips_incomplete_checks():
    # A cutout keeps the parent header (NumFilesPerSnapshot 2, NumPart_Total 8) but holds 4 cells
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "cutout_halo42.hdf5")
        _write_shard(p, 0, 2)
        meta, _arrays, _stars, stats = br.load_parttype0_multifile(p)
        assert meta["code_type"] == 4
        assert meta["num_cells"] == N_PER_SHARD
        assert not any("incomplete" in w for w in stats["unit_warnings"])


def test_eagle_numpart_total_highword_is_counted():
    # NumPart_Total_HighWord holds the upper 32 bits: low 8 + (1 << 32) gas cells in the header
    with tempfile.TemporaryDirectory() as d:
        snap = _write_snapshot(d)
        with h5py.File(os.path.join(snap, "snap_014_z001p000.0.hdf5"), "r+") as f:
            f["Header"].attrs["NumPart_Total_HighWord"] = np.array([1, 0, 0, 0, 0, 0], dtype=np.uint32)
        _meta, _arrays, _stars, stats = br.load_parttype0_multifile(snap)
        assert any(f"NumPart_Total lists {2 * N_PER_SHARD + (1 << 32)} gas cells" in w for w in stats["unit_warnings"])


def test_eagle_not_detected_from_file_name():
    # A TNG-layout file whose name contains "eagle" stays AREPO/TNG: detection reads groups and labels only
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "tng50_vs_eagle_cutout.hdf5")
        with h5py.File(p, "w") as f:
            hdr = f.create_group("Header")
            hdr.attrs["HubbleParam"] = 0.6774
            hdr.attrs["Redshift"] = 0.0
            hdr.attrs["Time"] = 1.0
            hdr.attrs["BoxSize"] = 35000.0
            hdr.attrs["NumPart_ThisFile"] = np.array([4, 0, 0, 0, 0, 0])
            hdr.attrs["NumPart_Total"] = np.array([4, 0, 0, 0, 0, 0])
            g = f.create_group("PartType0")
            g["Coordinates"] = np.array([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], float) + 100.0
            g["Velocities"] = np.zeros((4, 3))
            g["Masses"] = np.full(4, 1e-5)
            g["Density"] = np.full(4, 1e-3)
            g["InternalEnergy"] = np.full(4, 1e4)
            g["ElectronAbundance"] = np.full(4, 1.1)
            g["GFM_Metallicity"] = np.full(4, 0.0127)
            g["GFM_Metals"] = np.tile([0.75, 0.24, 0, 0, 0, 0, 0, 0, 0, 0.0127], (4, 1))
        with h5py.File(p) as f:
            assert br.detect_sim_code(f, p)[0] != "EAGLE"
        meta, _arrays, _stars, _stats = br.load_parttype0_multifile(p)
        assert meta["code_type"] != 4
