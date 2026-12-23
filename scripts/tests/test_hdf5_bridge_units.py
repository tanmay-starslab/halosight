"""Unit/thermo regression tests for scripts/hdf5_mmap_bridge.py.

Run: python3 -m pytest scripts/tests/test_hdf5_bridge_units.py   (or plain python3 <this file>)
"""
import json
import os
import sys
import tempfile

import h5py
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import hdf5_mmap_bridge as br  # noqa: E402

MPC_CM = 1000.0 * br.UNIT_LENGTH_CM
KPC_CM = br.UNIT_LENGTH_CM
T_TRUE = 1.0e4


def _u_code(temp_k, mu, unit_vel_cms):
    return temp_k * br.BOLTZMANN_K_ERG / (br.GAMMA_MINUS_1 * mu * br.PROTON_MASS_G) / unit_vel_cms**2


def _write(path, header, params=None, units=None, cosmo=None, pt0=None):
    with h5py.File(path, "w") as f:
        g = f.create_group("Header")
        for k, v in header.items():
            g.attrs[k] = v
        for name, attrs in (("Parameters", params), ("Units", units), ("Cosmology", cosmo)):
            if attrs is not None:
                grp = f.create_group(name)
                for k, v in attrs.items():
                    grp.attrs[k] = v
        p = f.create_group("PartType0")
        for k, v in pt0.items():
            p.create_dataset(k, data=np.asarray(v))


def _load(path):
    meta, arrays, _stars, stats = br.load_parttype0_multifile(path)
    return meta, arrays, stats


def _gas(n=4, coord=0.1, u=None):
    pt0 = {
        "Coordinates": np.full((n, 3), coord) + np.arange(n)[:, None] * 1e-3,
        "Velocities": np.zeros((n, 3)),
        "Density": np.full(n, 1.0e-6),
        "Masses": np.full(n, 1e-4),
        "SmoothingLength": np.full(n, 1e-3),
    }
    if u is not None:
        pt0["InternalEnergy"] = np.full(n, u)
    return pt0


def test_gadget4_units_from_parameters_group():
    # GADGET-4 writes UnitLength_in_cm to Parameters; a Mpc/h run must not be read as kpc/h.
    with tempfile.TemporaryDirectory() as d:
        hdr = {"BoxSize": 1.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 0.6774, "Git_commit": "x"}
        p_kpc = os.path.join(d, "kpc.hdf5")
        p_mpc = os.path.join(d, "mpc.hdf5")
        _write(p_kpc, hdr, params={"UnitLength_in_cm": KPC_CM, "ComovingIntegrationOn": 1}, pt0=_gas())
        _write(p_mpc, hdr, params={"UnitLength_in_cm": MPC_CM, "ComovingIntegrationOn": 1}, pt0=_gas())
        with h5py.File(p_mpc) as f:
            units = br._resolve_units_and_cosmology(f, "Gadget-4")
            assert units["unit_len_cm"] == MPC_CM
            assert units["comoving"] is True
            assert any("UnitMass_in_g" in w for w in units["warnings"])
            _z, _a, _h, box_mpc, _om, _ol = br._extract_cosmology_and_box(f, "Gadget-4")
        with h5py.File(p_kpc) as f:
            _z, _a, _h, box_kpc, _om, _ol = br._extract_cosmology_and_box(f, "Gadget-4")
        np.testing.assert_allclose(box_mpc / box_kpc, 1000.0, rtol=1e-9)
        _, arr_kpc, _ = _load(p_kpc)
        _, arr_mpc, stats = _load(p_mpc)
        np.testing.assert_allclose(np.ptp(arr_mpc["x_kpc"]) / np.ptp(arr_kpc["x_kpc"]), 1000.0, rtol=1e-3)
        assert "unit_warnings" in stats


def test_isolated_run_has_no_h_or_a_scaling():
    # ComovingIntegrationOn = 0: coordinates are physical code units even with HubbleParam = 0.7.
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "iso.hdf5")
        hdr = {"BoxSize": 100.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 0.7,
               "UnitLength_in_cm": KPC_CM, "UnitMass_in_g": 1.989e43, "UnitVelocity_in_cm_per_s": 1e5}
        _write(p, hdr, params={"ComovingIntegrationOn": 0, "Git_commit": "x"}, pt0=_gas(coord=10.0))
        with h5py.File(p) as f:
            assert br._resolve_units_and_cosmology(f, "Gadget-4")["comoving"] is False
            _z, _a, _h, box, _om, _ol = br._extract_cosmology_and_box(f, "Gadget-4")
        np.testing.assert_allclose(box, 100.0, rtol=1e-9)
        _, arr, stats = _load(p)
        np.testing.assert_allclose(np.ptp(arr["x_kpc"]), 3e-3, rtol=1e-3)
        np.testing.assert_allclose(arr["mass_msun"], 1e-4 * 1.989e43 / br.MSUN_G, rtol=1e-5)
        assert stats["comoving"] is False


def test_swift_internal_energy_uses_comoving_a2_and_UL_over_Ut():
    # SWIFT u has a-scale exponent -3(gamma-1) = -2 and no velocity unit attribute (U_V = U_L/U_t).
    a = 0.5
    mu = 4.0 / (1.0 + 3.0 * br.XH_DEFAULT + 4.0 * br.XH_DEFAULT * 1.16)
    u_phys_code = _u_code(T_TRUE, mu, 1e5)
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "swift.hdf5")
        _write(
            p,
            {"BoxSize": 1.0, "Redshift": 1.0 / a - 1.0, "Time": a},
            units={"Unit length in cgs (U_L)": MPC_CM, "Unit mass in cgs (U_M)": 1.989e43,
                   "Unit time in cgs (U_t)": MPC_CM / 1e5},
            cosmo={"Cosmological run": 1, "h": 0.6777, "Redshift": 1.0 / a - 1.0},
            pt0={**{k.replace("SmoothingLength", "SmoothingLengths"): v for k, v in _gas().items()},
                 "InternalEnergies": np.full(4, u_phys_code * a * a)},
        )
        _, arr, _ = _load(p)
        np.testing.assert_allclose(arr["temp_k"], T_TRUE, rtol=1e-3)


def test_per_cell_hydrogen_fraction_from_gfm_metals():
    # TNG GFM_Metals[:,0] is X_H; n_H and mu must use it rather than 0.76.
    xh = 0.70
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "tng.hdf5")
        hdr = {"BoxSize": 1000.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 1.0, "Omega0": 0.3,
               "UnitLength_in_cm": KPC_CM, "UnitMass_in_g": 1.989e43, "UnitVelocity_in_cm_per_s": 1e5}
        metals = np.zeros((4, 10))
        metals[:, 0] = xh
        metals[:, 2] = 0.0021  # C; TNG column order [H, He, C, N, O, Ne, Mg, Si, Fe, Total]
        metals[:, 8] = 0.0013  # Fe
        xe = 1.1
        mu = 4.0 / (1.0 + 3.0 * xh + 4.0 * xh * xe)
        _write(p, hdr, pt0={**_gas(u=_u_code(T_TRUE, mu, 1e5)), "GFM_Metals": metals,
                            "ElectronAbundance": np.full(4, xe)})
        _, arr, _ = _load(p)
        rho_cgs = 1.0e-6 * 1.989e43 / KPC_CM**3
        np.testing.assert_allclose(arr["nh_cm3"], rho_cgs * xh / br.PROTON_MASS_G, rtol=1e-4)
        np.testing.assert_allclose(arr["temp_k"], T_TRUE, rtol=1e-3)
        # No MagneticField, as in the default cgm_minimal cutout (#1628): element fractions still load
        np.testing.assert_allclose(arr["elem_c_frac"], 0.0021, rtol=1e-6)
        np.testing.assert_allclose(arr["elem_fe_frac"], 0.0013, rtol=1e-6)
        np.testing.assert_allclose(arr["elem_h_frac"], xh, rtol=1e-6)


def test_gadget2_comoving_fallback_zero_omega_is_physical_and_nonzero_warns():
    # Issue #332 item 2: GADGET-2/3 headers always write HubbleParam & Omega0.
    # Omega0 == 0 without ComovingIntegrationOn must be physical; Omega0 > 0 without the
    # flag still defaults to comoving for TNG/AREPO compatibility, but must warn.
    with tempfile.TemporaryDirectory() as d:
        p_iso = os.path.join(d, "g2_iso.hdf5")
        hdr_iso = {
            "BoxSize": 100.0, "Redshift": 0.0, "Time": 0.25,
            "HubbleParam": 0.7, "Omega0": 0.0, "OmegaLambda": 0.0,
            "UnitLength_in_cm": KPC_CM, "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1e5,
        }
        _write(p_iso, hdr_iso, pt0=_gas(coord=10.0))
        with h5py.File(p_iso) as f:
            u_iso = br._resolve_units_and_cosmology(f, "Gadget-2")
            assert u_iso["comoving"] is False
            assert any("ComovingIntegrationOn" in w for w in u_iso["warnings"])
            _z, _a, _h, box_iso, _om, _ol = br._extract_cosmology_and_box(f, "Gadget-2", units=u_iso)
        np.testing.assert_allclose(box_iso, 100.0, rtol=1e-9)

        p_cosmo = os.path.join(d, "g2_cosmo.hdf5")
        hdr_cosmo = {
            "BoxSize": 100.0, "Redshift": 0.0, "Time": 1.0,
            "HubbleParam": 0.7, "Omega0": 0.3,
            "UnitLength_in_cm": KPC_CM, "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1e5,
        }
        _write(p_cosmo, hdr_cosmo, pt0=_gas(coord=10.0))
        with h5py.File(p_cosmo) as f:
            u_cosmo = br._resolve_units_and_cosmology(f, "Gadget-2")
            assert u_cosmo["comoving"] is True
            assert any("ComovingIntegrationOn" in w for w in u_cosmo["warnings"])


def test_resolve_units_and_cosmology_called_once_per_load():
    # Issue #332 item 5: load_parttype0_multifile must not resolve units/cosmology twice.
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "once.hdf5")
        hdr = {
            "BoxSize": 100.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 0.7,
            "UnitLength_in_cm": KPC_CM, "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1e5,
        }
        _write(p, hdr, params={"ComovingIntegrationOn": 1}, pt0=_gas())
        calls = 0
        orig = br._resolve_units_and_cosmology

        def counting_resolve(f, sim_code):
            nonlocal calls
            calls += 1
            return orig(f, sim_code)

        br._resolve_units_and_cosmology = counting_resolve
        try:
            _load(p)
        finally:
            br._resolve_units_and_cosmology = orig
        assert calls == 1


def test_swift_negative_sfr_clamped_to_zero():
    # SWIFT stores -a_last_sf (< 0) in PartType0/StarFormationRates for gas that previously
    # formed stars; negative and non-finite entries must become exact 0.0 while active SFR > 0
    # is scaled by U_M / U_t into Msun/yr.
    a = 0.8
    u_m = 1.989e43
    u_t = MPC_CM / 1e5
    mdot_scale = (u_m / br.MSUN_G) / (u_t / br.YR_TO_S)
    raw_sfr = np.array([-0.75, -0.30, 0.0, 0.25, np.nan], dtype=np.float64)
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "swift_neg_sfr.hdf5")
        pt0 = {k.replace("SmoothingLength", "SmoothingLengths"): v for k, v in _gas(n=5).items()}
        pt0["InternalEnergies"] = np.full(5, 100.0)
        pt0["StarFormationRates"] = raw_sfr
        _write(
            p,
            {"BoxSize": 1.0, "Redshift": 1.0 / a - 1.0, "Time": a},
            units={
                "Unit length in cgs (U_L)": MPC_CM,
                "Unit mass in cgs (U_M)": u_m,
                "Unit time in cgs (U_t)": u_t,
            },
            cosmo={"Cosmological run": 1, "h": 0.6777, "Redshift": 1.0 / a - 1.0},
            pt0=pt0,
        )
        _, arr, _ = _load(p)
        assert "sfr_msun_yr" in arr
        np.testing.assert_allclose(arr["sfr_msun_yr"], [0.0, 0.0, 0.0, 0.25 * mdot_scale, 0.0], rtol=1e-5, atol=0.0)


def test_swift_and_gadget_velocity_and_bfield_unit_scaling():
    # SWIFT with U_L = 1 Mpc, U_t = 1 Gyr => U_V = 977.79 km/s (not 1 km/s!)
    # and Gadget/GIZMO with UnitVelocity_in_cm_per_s = 100 cm/s (0.001 km/s).
    gyr_s = 1.0e9 * br.YR_TO_S
    u_v_swift = MPC_CM / gyr_s  # ~9.7779e7 cm/s => ~977.79 km/s
    u_m_swift = 1.989e43
    a_swift = 0.5
    with tempfile.TemporaryDirectory() as d:
        p_swift = os.path.join(d, "swift_uv.hdf5")
        pt0 = {k.replace("SmoothingLength", "SmoothingLengths"): v for k, v in _gas(n=4).items()}
        pt0["Velocities"] = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0], [3.0, 0.0, 0.0]])
        pt0["MagneticField"] = np.tile([1.0, 0.0, 0.0], (4, 1))
        pt0["InternalEnergies"] = np.full(4, 1.0)
        _write(
            p_swift,
            {"BoxSize": 1.0, "Redshift": 1.0 / a_swift - 1.0, "Time": a_swift},
            units={
                "Unit length in cgs (U_L)": MPC_CM,
                "Unit mass in cgs (U_M)": u_m_swift,
                "Unit time in cgs (U_t)": gyr_s,
            },
            cosmo={"Cosmological run": 1, "h": 0.6777, "Redshift": 1.0 / a_swift - 1.0},
            pt0=pt0,
        )
        _, arr_s, _ = _load(p_swift)
        v_s = np.stack([arr_s["vx_kms"], arr_s["vy_kms"], arr_s["vz_kms"]], axis=1)
        vel_span_s = float(np.linalg.norm(v_s[-1] - v_s[0]))
        expected_vel_span_s = 3.0 * (u_v_swift / br.UNIT_VEL_CMS)
        np.testing.assert_allclose(vel_span_s, expected_vel_span_s, rtol=1e-4)
        expected_b_s = np.sqrt(u_m_swift / (MPC_CM ** 3)) * u_v_swift * 1.0e6 / (a_swift ** 2)
        b_mag_s = np.sqrt(arr_s["bx_ug"] ** 2 + arr_s["by_ug"] ** 2 + arr_s["bz_ug"] ** 2)
        np.testing.assert_allclose(b_mag_s, expected_b_s, rtol=1e-4)

        # Gadget/GIZMO with custom UnitVelocity_in_cm_per_s = 100.0 (m/s)
        p_gizmo = os.path.join(d, "gizmo_uv.hdf5")
        a_g = 0.25
        h_g = 0.7
        u_v_g = 100.0
        pt0_g = _gas(n=4)
        pt0_g["Velocities"] = np.array([[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [20.0, 0.0, 0.0], [30.0, 0.0, 0.0]])
        pt0_g["MagneticField"] = np.tile([2.0, 0.0, 0.0], (4, 1))
        _write(
            p_gizmo,
            {
                "BoxSize": 100.0,
                "Redshift": 1.0 / a_g - 1.0,
                "Time": a_g,
                "HubbleParam": h_g,
                "ComovingIntegrationOn": 1,
                "UnitLength_in_cm": KPC_CM,
                "UnitMass_in_g": 1.989e43,
                "UnitVelocity_in_cm_per_s": u_v_g,
            },
            pt0=pt0_g,
        )
        _, arr_g, _ = _load(p_gizmo)
        v_g = np.stack([arr_g["vx_kms"], arr_g["vy_kms"], arr_g["vz_kms"]], axis=1)
        vel_span_g = float(np.linalg.norm(v_g[-1] - v_g[0]))
        expected_vel_span_g = 30.0 * np.sqrt(a_g) * (u_v_g / br.UNIT_VEL_CMS)
        np.testing.assert_allclose(vel_span_g, expected_vel_span_g, rtol=1e-4)
        expected_b_g = 2.0 * (h_g / (a_g ** 2)) * np.sqrt(1.989e43 / (KPC_CM ** 3)) * u_v_g * 1.0e6
        b_mag_g = np.sqrt(arr_g["bx_ug"] ** 2 + arr_g["by_ug"] ** 2 + arr_g["bz_ug"] ** 2)
        np.testing.assert_allclose(b_mag_g, expected_b_g, rtol=1e-4)


def test_multishard_optional_field_mismatch_and_write_cgs1_guard():
    import io

    with tempfile.TemporaryDirectory() as d:
        hdr = {
            "BoxSize": 100.0,
            "Redshift": 0.0,
            "Time": 1.0,
            "HubbleParam": 1.0,
            "ComovingIntegrationOn": 0,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1e5,
        }
        # Shard 0 has NO optional fields (MagneticField, SFR, Dust_Masses)
        s0 = os.path.join(d, "snap_000.0.hdf5")
        _write(s0, hdr, pt0=_gas(n=4, coord=1.0))

        # Shard 1 HAS MagneticField, StarFormationRate, Dust_Masses
        s1 = os.path.join(d, "snap_000.1.hdf5")
        pt0_1 = _gas(n=4, coord=2.0)
        pt0_1["MagneticField"] = np.tile([1.0, 0.0, 0.0], (4, 1))
        pt0_1["StarFormationRate"] = np.full(4, 0.5)
        pt0_1["Dust_Masses"] = np.full(4, 1e-6)
        _write(s1, hdr, pt0=pt0_1)

        meta, arrays, stars, _stats = br.load_parttype0_multifile(s0)
        assert meta["num_cells"] == 8
        for key in ("bx_ug", "by_ug", "bz_ug", "sfr_msun_yr", "dust_msun"):
            assert key in arrays
            assert len(arrays[key]) == 8, f"{key} len {len(arrays[key])} != 8"

        # write_cgs1 must succeed cleanly when all lengths match
        buf = io.BytesIO()
        br.write_cgs1(buf, meta, arrays, stars=stars)
        assert len(buf.getvalue()) > 0

        # write_cgs1 must raise ValueError if an optional array has mismatched length
        bad_arrays = dict(arrays)
        bad_arrays["bx_ug"] = arrays["bx_ug"][:4]
        try:
            br.write_cgs1(io.BytesIO(), meta, bad_arrays, stars=stars)
            raise AssertionError("write_cgs1 should reject mismatched array length")
        except ValueError as exc:
            assert "bx_ug" in str(exc)


def test_eagle_units_group_cgs_attrs_sfr_and_nested_elements():
    # HDF5-01 & HDF5-02: EAGLE stores Mpc units in `Units`, SFR in g/s, and nested ElementAbundance/*
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "eagle_snap.hdf5")
        h = 0.6777
        a = 1.0
        with h5py.File(p, "w") as f:
            hdr = f.create_group("Header")
            hdr.attrs["BoxSize"] = 25.0  # 25 cMpc/h
            hdr.attrs["Redshift"] = 0.0
            hdr.attrs["Time"] = a
            hdr.attrs["HubbleParam"] = h
            hdr.attrs["Omega0"] = 0.307
            hdr.attrs["OmegaLambda"] = 0.693
            u = f.create_group("Units")
            u.attrs["UnitLength_in_cm"] = MPC_CM
            u.attrs["UnitMass_in_g"] = 1.989e43
            u.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5

            pt0 = f.create_group("PartType0")
            # 0.01 Mpc/h spacing -> 10 / h kpc physical (not 0.01 / h kpc!)
            coords = np.array([[0.0, 0.0, 0.0], [0.01, 0.0, 0.0], [0.02, 0.0, 0.0], [0.03, 0.0, 0.0]])
            ds_c = pt0.create_dataset("Coordinates", data=coords)
            ds_c.attrs["CGSConversionFactor"] = MPC_CM
            ds_c.attrs["aexp-scale-exponent"] = 1.0
            ds_c.attrs["h-scale-exponent"] = -1.0
            pt0.create_dataset("Velocities", data=np.zeros((4, 3)))
            ds_rho = pt0.create_dataset("Density", data=np.full(4, 1.0e2))
            ds_rho.attrs["CGSConversionFactor"] = 1.989e43 / (MPC_CM ** 3)
            ds_rho.attrs["aexp-scale-exponent"] = -3.0
            ds_rho.attrs["h-scale-exponent"] = 2.0
            pt0.create_dataset("Masses", data=np.full(4, 1.0e-4))
            pt0.create_dataset("Temperature", data=np.full(4, 1.5e4))
            pt0.create_dataset("SmoothedMetallicity", data=np.full(4, 0.0127))
            # 1.0 Msun/yr expressed in g/s
            sfr_gs = br.MSUN_G / br.YR_TO_S
            ds_sfr = pt0.create_dataset("StarFormationRate", data=np.full(4, sfr_gs))
            ds_sfr.attrs["CGSConversionFactor"] = 1.0
            ds_sfr.attrs["aexp-scale-exponent"] = 0.0
            ds_sfr.attrs["h-scale-exponent"] = 0.0

            eg = pt0.create_group("SmoothedElementAbundance")
            eg.create_dataset("Hydrogen", data=np.full(4, 0.72))
            eg.create_dataset("Carbon", data=np.full(4, 2.5e-3))
            eg.create_dataset("Nitrogen", data=np.full(4, 7.0e-4))
            eg.create_dataset("Oxygen", data=np.full(4, 6.0e-3))
            eg.create_dataset("Neon", data=np.full(4, 1.2e-3))
            eg.create_dataset("Magnesium", data=np.full(4, 7.0e-4))
            eg.create_dataset("Silicon", data=np.full(4, 6.5e-4))
            eg.create_dataset("Iron", data=np.full(4, 1.3e-3))

        meta, arrays, _stars, _stats = br.load_parttype0_multifile(p)
        assert meta["code_type"] == 4  # EAGLE
        # Spacing must be ~14.756 kpc (0.01 Mpc / h), NOT 0.014756 kpc!
        pos = np.stack([arrays["x_kpc"], arrays["y_kpc"], arrays["z_kpc"]], axis=1).astype(np.float64)
        step_kpc = np.linalg.norm(pos[1] - pos[0])
        np.testing.assert_allclose(step_kpc, 10.0 / h, rtol=1e-4)
        # Density with Mpc units and X_H = 0.72
        expected_rho = 1.0e2 * (1.989e43 / (MPC_CM ** 3)) * (h ** 2)
        expected_nh = expected_rho * 0.72 / br.PROTON_MASS_G
        np.testing.assert_allclose(arrays["nh_cm3"], expected_nh, rtol=1e-4)
        # SFR converted from g/s -> 1.0 Msun/yr
        np.testing.assert_allclose(arrays["sfr_msun_yr"], 1.0, rtol=1e-4)
        # Per-element mass fractions extracted
        np.testing.assert_allclose(arrays["elem_o_frac"], 6.0e-3, rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_fe_frac"], 1.3e-3, rtol=1e-5)
        # X_H travels with the elements (n_X / n_H needs the X_H that built n_H, #1448)
        np.testing.assert_allclose(arrays["elem_h_frac"], 0.72, rtol=1e-6)


def test_fire2_mhd_bfield_gauss_to_ug_and_elements():
    # HDF5-03 & HDF5-02: FIRE-2 MHD MagneticField is physical Gauss -> *1e6 uG (not AREPO 2.60*h/a^2)
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "fire2_mhd.hdf5")
        z = 1.0
        a = 0.5
        h = 0.702
        hdr = {
            "BoxSize": 60000.0,
            "Redshift": z,
            "Time": a,
            "HubbleParam": h,
            "Omega0": 0.272,
            "OmegaLambda": 0.728,
            "Flag_Sfr": 1,
            "Flag_Metals": 11,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        pt0 = _gas(n=4, coord=10.0)
        # 5e-6 Gauss = 5.0 uG
        pt0["MagneticField"] = np.tile([3.0e-6, 4.0e-6, 0.0], (4, 1))
        # FIRE-2 11-col Metallicity: [Z_tot, He, C, N, O, Ne, Mg, Si, S, Ca, Fe]
        met = np.tile([0.0127, 0.25, 2.1e-3, 6.5e-4, 5.8e-3, 1.1e-3, 6.8e-4, 6.2e-4, 3.0e-4, 6.0e-5, 1.1e-3], (4, 1))
        pt0["Metallicity"] = met
        _write(p, hdr, pt0=pt0)

        meta, arrays, _stars, _stats = br.load_parttype0_multifile(p)
        assert meta["code_type"] == 2  # GIZMO/FIRE-2
        b_mag = np.sqrt(arrays["bx_ug"] ** 2 + arrays["by_ug"] ** 2 + arrays["bz_ug"] ** 2)
        np.testing.assert_allclose(b_mag, 5.0, rtol=1e-4)
        np.testing.assert_allclose(arrays["elem_c_frac"], 2.1e-3, rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_o_frac"], 5.8e-3, rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_fe_frac"], 1.1e-3, rtol=1e-5)
        # FIRE: X_H = 1 - Z - Y
        np.testing.assert_allclose(arrays["elem_h_frac"], 1.0 - 0.0127 - 0.25, rtol=1e-6)


def _swift_file(path, hydro_scheme=None):
    _write(
        path,
        {"BoxSize": 1.0, "Redshift": 0.0, "Time": 1.0},
        units={"Unit length in cgs (U_L)": KPC_CM, "Unit mass in cgs (U_M)": 1.989e43,
               "Unit time in cgs (U_t)": KPC_CM / 1e5},
        cosmo={"Cosmological run": 1, "h": 0.6777, "Redshift": 0.0},
        pt0={**{k.replace("SmoothingLength", "SmoothingLengths"): v for k, v in _gas().items()},
             "SmoothingLengths": np.full(4, 1.0)},
    )
    if hydro_scheme is not None:
        with h5py.File(path, "a") as f:
            g = f.create_group("HydroScheme")
            for k, v in hydro_scheme.items():
                g.attrs[k] = v


def test_swift_kernel_gamma_table_matches_swift_source():
    # SWIFT src/kernel_hydro.h, HYDRO_DIMENSION_3D kernel_gamma literals.
    expected = {
        "Cubic spline (M4)": 1.8257418583505538,
        "Quartic spline (M5)": 2.0189321327181204,
        "Quintic spline (M6)": 2.1957751641342,
        "Wendland C2": 1.9364916731037085,
        "Wendland C4": 2.207940216581962,
        "Wendland C6": 2.449489742783178,
    }
    assert br.SWIFT_KERNEL_GAMMA_3D.keys() == expected.keys()
    for name, g in expected.items():
        np.testing.assert_allclose(br.SWIFT_KERNEL_GAMMA_3D[name], g, rtol=1e-13)


def test_swift_smoothing_length_is_scaled_to_support_radius():
    # SWIFT h = 1 kpc; the deposit kernels take H = kernel_gamma * h (sph_deposit.rs: q = r / H).
    with tempfile.TemporaryDirectory() as d:
        cases = [
            ({"Kernel gamma": np.float32(1.9364916731037085), "Kernel function": "Wendland C2"},
             1.9364916731037085, False),
            ({"Kernel function": "Quartic spline (M5)"}, 2.0189321327181204, False),
            (None, 1.8257418583505538, True),
        ]
        for i, (hs, gamma, warned) in enumerate(cases):
            p = os.path.join(d, f"swift{i}.hdf5")
            _swift_file(p, hs)
            _, arr, stats = _load(p)
            np.testing.assert_allclose(arr["hsml_kpc"], gamma, rtol=1e-6)
            assert any("Kernel gamma" in w for w in stats["unit_warnings"]) is warned


def test_gadget_smoothing_length_is_not_rescaled():
    # GADGET/EAGLE SmoothingLength already is the support radius H.
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "g.hdf5")
        hdr = {"BoxSize": 1000.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 1.0}
        _write(p, hdr, params={"ComovingIntegrationOn": 0}, pt0={**_gas(), "SmoothingLength": np.full(4, 1.0)})
        _, arr, _ = _load(p)
        np.testing.assert_allclose(arr["hsml_kpc"], 1.0, rtol=1e-6)


def test_missing_gas_fields_are_reported_as_warnings():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "bare.hdf5")
        hdr = {"BoxSize": 1000.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 1.0, "MassTable": [0.0] * 6}
        pt0 = {"Coordinates": np.random.default_rng(1).random((4, 3)), "SmoothingLength": np.full(4, 1.0)}
        _write(p, hdr, params={"ComovingIntegrationOn": 0}, pt0=pt0)
        _, _arr, stats = _load(p)
        joined = "\n".join(stats["unit_warnings"])
        for field in ("Velocities", "Density", "Temperature and InternalEnergy", "Metallicity", "Masses"):
            assert f"Gas {field} not found" in joined, field


def test_missing_star_fields_are_reported_as_warnings():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "stars.hdf5")
        hdr = {"BoxSize": 1000.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 1.0}
        _write(p, hdr, params={"ComovingIntegrationOn": 0}, pt0=_gas(u=1.0))
        with h5py.File(p, "a") as f:
            f.create_group("PartType4").create_dataset("Coordinates", data=np.full((3, 3), 0.1))
        _, _arr, stats = _load(p)
        joined = "\n".join(stats["unit_warnings"])
        for field in ("Masses", "formation times", "Metallicity"):
            assert f"Star {field} not found" in joined, field
        assert any("M/L" in n for n in stats["unit_notes"])


def test_malformed_unit_attributes_raise_named_value_error():
    with tempfile.TemporaryDirectory() as d:
        hdr = {"BoxSize": 1.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 0.7}
        for bad in (0.0, float("nan"), -KPC_CM, float("inf")):
            p = os.path.join(d, "bad.hdf5")
            _write(p, hdr, params={"UnitLength_in_cm": bad, "ComovingIntegrationOn": 1}, pt0=_gas())
            try:
                _load(p)
            except ValueError as exc:
                assert "UnitLength_in_cm" in str(exc)
            else:
                raise AssertionError(f"UnitLength_in_cm={bad} was accepted")
        p = os.path.join(d, "swift_bad.hdf5")
        _write(p, hdr, units={"Unit length in cgs (U_L)": 0.0, "Unit time in cgs (U_t)": 1.0},
               cosmo={"Cosmological run": 1, "h": 0.7}, pt0=_gas())
        with h5py.File(p) as f:
            try:
                br._resolve_units_and_cosmology(f, "SWIFT")
            except ValueError as exc:
                assert "U_L" in str(exc)
            else:
                raise AssertionError("SWIFT U_L = 0 was accepted")


def test_swift_unit_fallbacks_and_missing_box_size_warn():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "swift_nounits.hdf5")
        _write(p, {"Redshift": 0.0, "Time": 1.0}, units={"Unit time in cgs (U_t)": MPC_CM / 1e5},
               cosmo={"Cosmological run": 1, "h": 0.7}, pt0=_gas())
        with h5py.File(p) as f:
            w = "\n".join(br._resolve_units_and_cosmology(f, "SWIFT")["warnings"])
        assert "U_L" in w and "U_M" in w
        p = os.path.join(d, "nobox.hdf5")
        _write(p, {"Redshift": 0.0, "Time": 1.0, "HubbleParam": 1.0}, params={"ComovingIntegrationOn": 0},
               pt0=_gas())
        meta, _arr, stats = _load(p)
        assert any("BoxSize not found" in w for w in stats["unit_warnings"])
        # Box comes from the loaded cells (< 1 kpc here, floored to 1).
        assert meta["box_size_kpc"] <= 1.0


def test_gfm_metals_nan_partial_and_missing_metallicity_fallback():
    with tempfile.TemporaryDirectory() as d:
        # 1. Partial 5-column GFM_Metals [H, He, C, N, O] with NaN and no GFM_Metallicity
        p_partial = os.path.join(d, "gfm_partial.hdf5")
        hdr = {"BoxSize": 1000.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 1.0}
        pt0 = _gas()
        n = pt0["Coordinates"].shape[0]
        gfm5 = np.tile(np.array([0.75, 0.24, 0.003, 0.001, 0.006], dtype=np.float32), (n, 1))
        gfm5[0, 2] = np.nan  # C fraction NaN in cell 0 must zero cleanly
        gfm5[1, 3] = np.inf  # N fraction Inf in cell 1 must zero cleanly
        pt0["GFM_Metals"] = gfm5
        _write(p_partial, hdr, params={"ComovingIntegrationOn": 0}, pt0=pt0)

        _meta, arr, stats = _load(p_partial)
        assert "elem_c_frac" in arr
        assert arr["elem_c_frac"][0] == 0.0
        assert np.isclose(arr["elem_c_frac"][1], 0.003, rtol=1e-5)
        assert arr["elem_n_frac"][1] == 0.0
        assert np.isclose(arr["elem_o_frac"][0], 0.006, rtol=1e-5)
        # Missing columns [Ne, Mg, Si, Fe] are zero-padded cleanly
        for k in ("elem_ne_frac", "elem_mg_frac", "elem_si_frac", "elem_fe_frac"):
            assert np.all(arr[k] == 0.0)
        # Metallicity derived from 1 - H - He = 0.01 / Z_SOLAR (~0.787 Zsun), not 0.3 Zsun
        expected_z = 0.01 / br.Z_SOLAR
        np.testing.assert_allclose(arr["z_zsun"], expected_z, rtol=1e-4)
        assert any("omitted metal species default to 0.0" in w for w in stats["unit_warnings"])
        assert any("derived total Z from GFM_Metals" in w for w in stats["unit_warnings"])

        # 2. Full 10-column GFM_Metals without GFM_Metallicity uses column 9 (Total)
        p_col9 = os.path.join(d, "gfm_col9.hdf5")
        pt0_10 = _gas()
        gfm10 = np.tile(
            np.array([0.74, 0.24, 0.002, 0.001, 0.005, 0.001, 0.001, 0.001, 0.001, 0.0254], dtype=np.float32),
            (n, 1),
        )
        gfm10[0, 8] = np.nan  # Fe NaN
        pt0_10["GFM_Metals"] = gfm10
        _write(p_col9, hdr, params={"ComovingIntegrationOn": 0}, pt0=pt0_10)

        _meta2, arr2, stats2 = _load(p_col9)
        assert arr2["elem_fe_frac"][0] == 0.0
        assert np.isclose(arr2["elem_fe_frac"][1], 0.001, rtol=1e-5)
        np.testing.assert_allclose(arr2["z_zsun"], 0.0254 / br.Z_SOLAR, rtol=1e-4)
        assert any("GFM_Metals[:, 9]" in w for w in stats2["unit_warnings"])


def test_gadget4_with_parameters_config_and_smoothing_metallicity_is_not_misclassified_as_fire():
    # Gadget-4 HDF5 with Parameters, Config, Git_commit, Flag_Sfr, SmoothingLength, 1D Metallicity,
    # and MagneticField must classify as Gadget-4 (code_type == 1) and apply comoving code-unit
    # B-field scaling rather than FIRE-2's physical Gauss * 1e6 scaling.
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "g4_mhd.hdf5")
        a = 0.5
        h = 0.6774
        u_m = 1.988409870698051e43
        u_v = 1.0e5
        hdr = {
            "BoxSize": 1000.0,
            "Redshift": 1.0,
            "Time": a,
            "HubbleParam": h,
            "Omega0": 0.3089,
            "OmegaLambda": 0.6911,
            "Flag_Sfr": 1,
            "Git_commit": b"g4-deadbeef",
        }
        params = {
            "ComovingIntegrationOn": 1,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": u_m,
            "UnitVelocity_in_cm_per_s": u_v,
        }
        pt0 = _gas(n=4, coord=10.0, u=100.0)
        pt0["Metallicity"] = np.full(4, 0.0127, dtype=np.float32)
        pt0["MagneticField"] = np.tile([2.0e-6, 0.0, 0.0], (4, 1))
        with h5py.File(p, "w") as f:
            g = f.create_group("Header")
            for k, v in hdr.items():
                g.attrs[k] = v
            pg = f.create_group("Parameters")
            for k, v in params.items():
                pg.attrs[k] = v
            f.create_group("Config").attrs["GADGET4"] = 1
            pg0 = f.create_group("PartType0")
            for k, v in pt0.items():
                pg0.create_dataset(k, data=np.asarray(v))

        meta, arrays, _stars, _stats = br.load_parttype0_multifile(p)
        assert meta["code_type"] == 1
        want_b_scale = (h / (a * a)) * np.sqrt(u_m / (KPC_CM**3)) * u_v * 1.0e6
        np.testing.assert_allclose(arrays["bx_ug"], 2.0e-6 * want_b_scale, rtol=1e-5)


def test_negative_and_nan_electron_abundance_sanitized_in_u_to_t_and_ne():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "bad_xe.hdf5")
        hdr = {
            "BoxSize": 100.0,
            "Redshift": 0.0,
            "Time": 1.0,
            "HubbleParam": 0.7,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        xe_vals = np.array([-0.8, np.nan, -10.0, 1.0], dtype=np.float64)
        mu_expected = np.array([
            4.0 / (1.0 + 3.0 * br.XH_DEFAULT + 4.0 * br.XH_DEFAULT * 0.0),
            4.0 / (1.0 + 3.0 * br.XH_DEFAULT + 4.0 * br.XH_DEFAULT * 1.16),
            4.0 / (1.0 + 3.0 * br.XH_DEFAULT + 4.0 * br.XH_DEFAULT * 0.0),
            4.0 / (1.0 + 3.0 * br.XH_DEFAULT + 4.0 * br.XH_DEFAULT * 1.0),
        ])
        u_val = 200.0
        pt0 = _gas(n=4, coord=10.0, u=u_val)
        pt0["ElectronAbundance"] = xe_vals
        _write(p, hdr, params={"ComovingIntegrationOn": 0}, pt0=pt0)
        _, arrays, _ = _load(p)
        expected_t = br.GAMMA_MINUS_1 * (u_val * 1.0e10) * mu_expected * br.PROTON_MASS_G / br.BOLTZMANN_K_ERG
        np.testing.assert_allclose(arrays["temp_k"], expected_t, rtol=1e-5)
        assert np.all(np.isfinite(arrays["ne_cm3"]))
        assert np.all(arrays["ne_cm3"][:3] == 0.0)
        assert arrays["ne_cm3"][3] > 0.0


def test_scale_factor_and_time_fallback_when_redshift_omitted():
    with tempfile.TemporaryDirectory() as d:
        p_time = os.path.join(d, "g4_time_only.hdf5")
        hdr = {
            "BoxSize": 100.0,
            "Time": 0.5,
            "HubbleParam": 0.7,
            "Omega0": 0.3,
            "OmegaLambda": 0.7,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        _write(p_time, hdr, params={"ComovingIntegrationOn": 1}, pt0=_gas(n=4, coord=10.0))
        with h5py.File(p_time) as f:
            u = br._resolve_units_and_cosmology(f, "Gadget-4")
        np.testing.assert_allclose(u["a"], 0.5, rtol=1e-9)
        np.testing.assert_allclose(u["z"], 1.0, rtol=1e-9)

        p_cosmo = os.path.join(d, "cosmo_scalefac.hdf5")
        _write(
            p_cosmo,
            {"BoxSize": 100.0, "HubbleParam": 0.7},
            cosmo={"Cosmological run": 1, "ScaleFactor": 0.4, "h": 0.7},
            pt0=_gas(n=4, coord=10.0),
        )
        with h5py.File(p_cosmo) as f:
            u2 = br._resolve_units_and_cosmology(f, "Gadget-4")
        np.testing.assert_allclose(u2["a"], 0.4, rtol=1e-9)
        np.testing.assert_allclose(u2["z"], 1.5, rtol=1e-9)


def test_gadget4_multifile_hdf5_and_parameters_missing_isolated_run():
    with tempfile.TemporaryDirectory() as d:
        # 1. Multi-file Gadget-4 HDF5 (NumFilesPerSnapshot=2) where shard 0 has 0 gas particles
        # and shard 1 holds all 4 gas particles.
        s0 = os.path.join(d, "snap_050.0.hdf5")
        s1 = os.path.join(d, "snap_050.1.hdf5")
        base_hdr = {
            "BoxSize": 500.0,
            "Redshift": 1.0,
            "Time": 0.5,
            "HubbleParam": 0.7,
            "Omega0": 0.3,
            "OmegaLambda": 0.7,
            "NumFilesPerSnapshot": 2,
            "NumPart_Total": np.array([4, 0, 0, 0, 0, 0], dtype=np.uint32),
        }
        params = {
            "ComovingIntegrationOn": 1,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        with h5py.File(s0, "w") as f0:
            h0 = f0.create_group("Header")
            for k, v in base_hdr.items():
                h0.attrs[k] = v
            h0.attrs["NumPart_ThisFile"] = np.array([0, 0, 0, 0, 0, 0], dtype=np.int32)
            p0 = f0.create_group("Parameters")
            for k, v in params.items():
                p0.attrs[k] = v
            f0.create_group("Config").attrs["GADGET4"] = 1
        _write(
            s1,
            {**base_hdr, "NumPart_ThisFile": np.array([4, 0, 0, 0, 0, 0], dtype=np.int32)},
            params=params,
            pt0=_gas(n=4, coord=10.0, u=150.0),
        )
        meta, arrays, _stars, stats = br.load_parttype0_multifile(s0)
        assert meta["code_type"] == 1
        assert meta["num_cells"] == 4
        assert stats["shards_total"] == 2
        assert len(arrays["x_kpc"]) == 4

        # Removing shard 1 must report header expectation vs found shards cleanly
        os.remove(s1)
        insp = br.inspect_path(s0)
        assert insp["num_files_header"] == 2
        assert insp["shard_count"] == 1

        # 2. Parameters-missing isolated Gadget-4 run (Omega0 = 0, Time > 0)
        p_iso = os.path.join(d, "g4_noparams_iso.hdf5")
        _write(
            p_iso,
            {
                "BoxSize": 200.0,
                "Redshift": 0.0,
                "Time": 0.35,
                "HubbleParam": 0.7,
                "Omega0": 0.0,
                "OmegaLambda": 0.0,
                "UnitLength_in_cm": KPC_CM,
                "UnitMass_in_g": 1.989e43,
                "UnitVelocity_in_cm_per_s": 1.0e5,
            },
            params=None,
            pt0=_gas(n=4, coord=10.0, u=100.0),
        )
        meta_iso, arr_iso, stats_iso = _load(p_iso)
        assert stats_iso["comoving"] is False
        np.testing.assert_allclose(br.inspect_path(p_iso)["box_size_kpc"], 200.0, rtol=1e-6)
        np.testing.assert_allclose(np.ptp(arr_iso["x_kpc"]), 3e-3, rtol=1e-3)
        np.testing.assert_allclose(arr_iso["mass_msun"], 1e-4 * 1.989e43 / br.MSUN_G, rtol=1e-5)


def test_gadget4_parameters_cosmology_and_invalid_omega_no_fabrication():
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "g4_params_cosmo.hdf5")
        _write(
            p,
            {"BoxSize": 10000.0, "Redshift": 0.25, "Time": 0.8},
            params={
                "HubbleParam": 0.73,
                "Omega0": 0.25,
                "OmegaLambda": 0.75,
                "ComovingIntegrationOn": 1,
                "UnitLength_in_cm": KPC_CM,
                "UnitMass_in_g": 1e10 * 1.988409870698051e33,
                "UnitVelocity_in_cm_per_s": 1e5,
            },
            pt0=_gas(),
        )
        meta, _arr, stats = _load(p)
        assert abs(stats["hubble"] - 0.73) < 1e-12
        assert abs(stats["omega_m"] - 0.25) < 1e-12
        assert abs(stats["omega_lambda"] - 0.75) < 1e-12
        assert meta["cosmology"] is not None
        assert abs(meta["cosmology"][0] - 73.0) < 1e-12

        p_nan = os.path.join(d, "nan_omega.hdf5")
        _write(
            p_nan,
            {
                "BoxSize": 10000.0,
                "Redshift": 0.0,
                "Time": 1.0,
                "HubbleParam": 0.7,
                "Omega0": float("nan"),
                "OmegaLambda": "bad",
            },
            params={"ComovingIntegrationOn": 1},
            pt0=_gas(),
        )
        meta_nan, _arr, stats_nan = _load(p_nan)
        assert stats_nan["omega_m"] is None
        assert stats_nan["omega_lambda"] is None
        assert meta_nan["cosmology"] is None


def test_swift_sfr_1gyr_cgs_attrs_and_physical_aexp_zero():
    # Verify SWIFT U_t = 1 Gyr -> 1e10 Msun / Gyr = 10 Msun/yr, plus SWIFT's per-dataset
    # "Conversion factor to CGS (not including cosmological corrections)", "a-scale exponent" = 0,
    # and non-unity Unit temperature in cgs (U_T).
    gyr_s = 1.0e9 * br.YR_TO_S
    u_m = 1.0e10 * br.MSUN_G
    a = 0.5
    mu = 4.0 / (1.0 + 3.0 * br.XH_DEFAULT + 4.0 * br.XH_DEFAULT * 1.16)
    u_phys = _u_code(T_TRUE, mu, 1.0e5)
    with tempfile.TemporaryDirectory() as d:
        # 1. No per-dataset CGS attrs: SFR scales by U_M / U_t = 10 Msun/yr per code unit
        p1 = os.path.join(d, "swift_ut_sfr.hdf5")
        pt0_1 = {k.replace("SmoothingLength", "SmoothingLengths"): v for k, v in _gas(n=4).items()}
        pt0_1["InternalEnergies"] = np.full(4, u_phys * a * a)
        pt0_1["StarFormationRates"] = np.array([1.0, 2.0, -0.4, 0.0])
        _write(
            p1,
            {"BoxSize": [1.0, 1.0, 1.0], "Redshift": 1.0, "Time": a},
            units={"Unit length in cgs (U_L)": MPC_CM, "Unit mass in cgs (U_M)": u_m, "Unit time in cgs (U_t)": gyr_s},
            cosmo={"Cosmological run": 1, "h": 0.6777, "Redshift": 1.0, "Scale-factor": a},
            pt0=pt0_1,
        )
        _, arr1, _ = _load(p1)
        np.testing.assert_allclose(arr1["sfr_msun_yr"], [10.0, 20.0, 0.0, 0.0], rtol=1e-5)

        # 2. Explicit SWIFT CGS attributes with a-scale exponent = 0 (physical InternalEnergies) + non-unity U_T
        p2 = os.path.join(d, "swift_cgs_attrs.hdf5")
        with h5py.File(p2, "w") as f:
            hdr = f.create_group("Header")
            hdr.attrs["BoxSize"] = [1.0, 1.0, 1.0]
            hdr.attrs["Redshift"] = 1.0
            f.create_group("Code").attrs["Code"] = "SWIFT"
            u = f.create_group("Units")
            u.attrs["Unit length in cgs (U_L)"] = MPC_CM
            u.attrs["Unit mass in cgs (U_M)"] = u_m
            u.attrs["Unit time in cgs (U_t)"] = gyr_s
            u.attrs["Unit temperature in cgs (U_T)"] = 2.0
            c = f.create_group("Cosmology")
            c.attrs["Cosmological run"] = 1
            c.attrs["h"] = 0.6777
            c.attrs["Redshift"] = 1.0
            c.attrs["Scale-factor"] = a
            pt0 = f.create_group("PartType0")
            pt0.create_dataset("Coordinates", data=np.array([[0.0, 0.0, 0.0], [0.01, 0.0, 0.0], [0.0, 0.01, 0.0], [0.0, 0.0, 0.01]]))
            pt0.create_dataset("Velocities", data=np.zeros((4, 3)))
            pt0.create_dataset("Densities", data=np.full(4, 1.0e-5))
            pt0.create_dataset("Masses", data=np.full(4, 1.0e-4))
            pt0.create_dataset("SmoothingLengths", data=np.full(4, 0.002))
            ds_u = pt0.create_dataset("InternalEnergies", data=np.full(4, u_phys))
            ds_u.attrs["Conversion factor to CGS (not including cosmological corrections)"] = (1.0e5) ** 2
            ds_u.attrs["a-scale exponent"] = 0.0
            ds_u.attrs["h-scale exponent"] = 0.0
            ds_sfr = pt0.create_dataset("StarFormationRates", data=np.full(4, 0.5))
            ds_sfr.attrs["Conversion factor to CGS (not including cosmological corrections)"] = u_m / gyr_s
            ds_sfr.attrs["a-scale exponent"] = 0.0
            ds_sfr.attrs["h-scale exponent"] = 0.0
        _, arr2, _ = _load(p2)
        np.testing.assert_allclose(arr2["temp_k"], T_TRUE, rtol=1e-4)
        np.testing.assert_allclose(arr2["sfr_msun_yr"], 5.0, rtol=1e-5)

        # 3. Non-unity U_T on Temperatures without per-dataset CGS attr
        p3 = os.path.join(d, "swift_ut_temp.hdf5")
        pt0_3 = {k.replace("SmoothingLength", "SmoothingLengths"): v for k, v in _gas(n=4).items()}
        pt0_3["Temperatures"] = np.full(4, 5.0e3)
        _write(
            p3,
            {"BoxSize": [1.0, 1.0, 1.0], "Redshift": 0.0},
            units={"Unit length in cgs (U_L)": MPC_CM, "Unit mass in cgs (U_M)": u_m, "Unit time in cgs (U_t)": gyr_s, "Unit temperature in cgs (U_T)": 3.0},
            cosmo={"Cosmological run": 0, "h": 0.6777},
            pt0=pt0_3,
        )
        _, arr3, _ = _load(p3)
        np.testing.assert_allclose(arr3["temp_k"], 1.5e4, rtol=1e-5)


def test_swift_missing_units_scale_factor_only_and_non_cosmological():
    a = 0.5
    h = 0.7
    mu = 4.0 / (1.0 + 3.0 * br.XH_DEFAULT + 4.0 * br.XH_DEFAULT * 1.16)
    u_phys = _u_code(T_TRUE, mu, 1.0e5)
    with tempfile.TemporaryDirectory() as d:
        # 1. Code/Code = "SWIFT" WITHOUT Units group, Scale-factor only (no Redshift)
        p_no_units = os.path.join(d, "swift_stripped.hdf5")
        with h5py.File(p_no_units, "w") as f:
            hdr = f.create_group("Header")
            hdr.attrs["BoxSize"] = [2.0, 2.0, 2.0]
            f.create_group("Code").attrs["Code"] = "SWIFT"
            cosmo = f.create_group("Cosmology")
            cosmo.attrs["Cosmological run"] = 1
            cosmo.attrs["h"] = h
            cosmo.attrs["Scale-factor"] = a
            cosmo.attrs["Omega_m"] = 0.307
            cosmo.attrs["Omega_lambda"] = 0.693
            pt0 = f.create_group("PartType0")
            pt0.create_dataset("Coordinates", data=np.array([[0.0, 0.0, 0.0], [0.01, 0.0, 0.0], [0.0, 0.01, 0.0], [0.0, 0.0, 0.01]]))
            pt0.create_dataset("Velocities", data=np.array([[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]))
            pt0.create_dataset("Densities", data=np.full(4, 1.0e-5))
            pt0.create_dataset("InternalEnergies", data=np.full(4, u_phys * a * a))
            pt0.create_dataset("Masses", data=np.full(4, 1.0e-4))
            pt0.create_dataset("SmoothingLengths", data=np.full(4, 0.002))
            pt0.create_dataset("SmoothedMetalMassFractions", data=np.full(4, br.Z_SOLAR))

        meta, arr, stats = _load(p_no_units)
        assert meta["code_type"] == 13
        assert abs(meta["redshift"] - 1.0) < 1e-6
        assert any("Units group not found in SWIFT snapshot" in w for w in stats["unit_warnings"])
        # Default Mpc * a (no 1/h): 0.01 Mpc * 0.5 = 5.0 kpc
        pos = np.stack([arr["x_kpc"], arr["y_kpc"], arr["z_kpc"]], axis=1).astype(np.float64)
        np.testing.assert_allclose(np.linalg.norm(pos[1] - pos[0]), 5.0, rtol=1e-4)
        # Default 1e10 Msun (no 1/h)
        np.testing.assert_allclose(arr["mass_msun"], 1.0e-4 * 1.0e10, rtol=1e-5)
        # No sqrt(a) on SWIFT velocities
        v = np.stack([arr["vx_kms"], arr["vy_kms"], arr["vz_kms"]], axis=1).astype(np.float64)
        np.testing.assert_allclose(np.linalg.norm(v[1] - v[0]), 10.0, rtol=1e-4)
        # a^-2 applied to InternalEnergies
        np.testing.assert_allclose(arr["temp_k"], T_TRUE, rtol=1e-4)

        # 2. Non-cosmological SWIFT with Cosmological run = 0 AND omitted Cosmological run with Omega_m=0, Omega_lambda=0
        for label, cosmo_attrs in (
            ("explicit_zero", {"Cosmological run": 0, "h": h, "Redshift": 0.0, "Scale-factor": 1.0}),
            ("omitted_zero_omega", {"h": h, "Omega_m": 0.0, "Omega_lambda": 0.0, "Redshift": 0.0}),
        ):
            p_nc = os.path.join(d, f"swift_nc_{label}.hdf5")
            with h5py.File(p_nc, "w") as f:
                hdr = f.create_group("Header")
                hdr.attrs["BoxSize"] = [1.0, 1.0, 1.0]
                f.create_group("Code").attrs["Code"] = "SWIFT"
                u = f.create_group("Units")
                u.attrs["Unit length in cgs (U_L)"] = MPC_CM
                u.attrs["Unit mass in cgs (U_M)"] = br.UNIT_MASS_G
                u.attrs["Unit time in cgs (U_t)"] = MPC_CM / 1.0e5
                c = f.create_group("Cosmology")
                for k, v in cosmo_attrs.items():
                    c.attrs[k] = v
                pt0 = f.create_group("PartType0")
                pt0.create_dataset("Coordinates", data=np.array([[0.0, 0.0, 0.0], [0.4, 0.0, 0.0], [0.0, 0.4, 0.0], [0.0, 0.0, 0.4]]))
                pt0.create_dataset("Velocities", data=np.zeros((4, 3)))
                pt0.create_dataset("Densities", data=np.full(4, 1.0e-5))
                pt0.create_dataset("InternalEnergies", data=np.full(4, u_phys))
                pt0.create_dataset("Masses", data=np.full(4, 1.0e-4))
                pt0.create_dataset("SmoothingLengths", data=np.full(4, 0.002))
                pt0.create_dataset("SmoothedMetalMassFractions", data=np.full(4, br.Z_SOLAR))
            with h5py.File(p_nc, "r") as f_nc:
                _z_nc, _a_nc, _h_nc, box_nc, _om_nc, _ol_nc = br._extract_cosmology_and_box(f_nc, "SWIFT")
                np.testing.assert_allclose(box_nc, 1000.0, rtol=1e-5)
            meta_nc, arr_nc, stats_nc = _load(p_nc)
            assert stats_nc["comoving"] is False, label
            np.testing.assert_allclose(meta_nc["box_size_kpc"], 1000.0, rtol=1e-5)
            np.testing.assert_allclose(arr_nc["temp_k"], T_TRUE, rtol=1e-4)


def test_swift_electron_number_densities_and_virtual_shard_multifile():
    a = 0.5
    with tempfile.TemporaryDirectory() as d:
        s_virt = os.path.join(d, "colibre_0010.hdf5")
        s0 = os.path.join(d, "colibre_0010.0.hdf5")
        s1 = os.path.join(d, "colibre_0010.1.hdf5")
        ne_code = 1.0e68  # ~1.0e68 / Mpc^3 / a^3 in cm^-3
        expected_ne = ne_code / (MPC_CM ** 3) / (a ** 3)

        def write_shard(path, n_cells, x_off, num_files):
            with h5py.File(path, "w") as f:
                hdr = f.create_group("Header")
                hdr.attrs["BoxSize"] = [1.0, 1.0, 1.0]
                hdr.attrs["Redshift"] = 1.0
                hdr.attrs["NumFilesPerSnapshot"] = num_files
                hdr.attrs["NumPart_ThisFile"] = np.array([n_cells, 0, 0, 0, 0, 0], dtype=np.int64)
                hdr.attrs["NumPart_Total"] = np.array([6, 0, 0, 0, 0, 0], dtype=np.int64)
                f.create_group("Code").attrs["Code"] = "SWIFT"
                u = f.create_group("Units")
                u.attrs["Unit length in cgs (U_L)"] = MPC_CM
                u.attrs["Unit mass in cgs (U_M)"] = br.UNIT_MASS_G
                u.attrs["Unit time in cgs (U_t)"] = MPC_CM / 1.0e5
                c = f.create_group("Cosmology")
                c.attrs["Cosmological run"] = 1
                c.attrs["h"] = 0.6777
                c.attrs["Redshift"] = 1.0
                c.attrs["Scale-factor"] = a
                pt0 = f.create_group("PartType0")
                coords = np.array([[x_off + 0.01 * i, 0.1, 0.1] for i in range(n_cells)])
                pt0.create_dataset("Coordinates", data=coords)
                pt0.create_dataset("Velocities", data=np.zeros((n_cells, 3)))
                pt0.create_dataset("Densities", data=np.full(n_cells, 1.0e-5))
                pt0.create_dataset("Temperatures", data=np.full(n_cells, 1.0e5))
                pt0.create_dataset("Masses", data=np.full(n_cells, 1.0e-4))
                pt0.create_dataset("SmoothingLengths", data=np.full(n_cells, 0.002))
                pt0.create_dataset("SmoothedMetalMassFractions", data=np.full(n_cells, br.Z_SOLAR))
                pt0.create_dataset("ElectronNumberDensities", data=np.full(n_cells, ne_code))

        write_shard(s_virt, 1, 0.5, 1)
        write_shard(s0, 3, 0.1, 2)
        write_shard(s1, 3, 0.2, 2)

        meta, arr, _stars, stats = br.load_parttype0_multifile(d)
        assert meta["code_type"] == 13
        assert stats["shards_total"] == 2
        assert stats["shards_read"] == 2
        assert meta["num_cells"] == 6
        assert "ne_cm3" in arr
        np.testing.assert_allclose(arr["ne_cm3"], expected_ne, rtol=1e-5)
        np.testing.assert_allclose(arr["z_zsun"], 1.0, rtol=1e-5)


def test_detect_sim_code_gizmo_nonmetal_readme_and_starforge():
    with tempfile.TemporaryDirectory() as d:
        # 1. GIZMO without Metallicity (Flag_Sfr + SmoothingLength) -> GIZMO/FIRE-2 + 1e6 Gauss B-field scaling
        p_nonmetal = os.path.join(d, "gizmo_nonmetal.hdf5")
        hdr = {
            "BoxSize": 10000.0,
            "Redshift": 1.0,
            "Time": 0.5,
            "HubbleParam": 0.7,
            "Flag_Sfr": 1,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        pt0 = _gas(n=4, coord=10.0)
        pt0["MagneticField"] = np.tile([3.0e-6, 4.0e-6, 0.0], (4, 1))
        _write(p_nonmetal, hdr, pt0=pt0)
        with h5py.File(p_nonmetal, "r") as f:
            assert br.detect_sim_code(f, p_nonmetal) == ("GIZMO/FIRE-2", 2)
        meta, arrays, _stars, _stats = br.load_parttype0_multifile(p_nonmetal)
        assert meta["code_type"] == 2
        b_mag = np.sqrt(arrays["bx_ug"] ** 2 + arrays["by_ug"] ** 2 + arrays["bz_ug"] ** 2)
        np.testing.assert_allclose(b_mag, 5.0, rtol=1e-4)

        # 2. ReadMe = "campfire simulation" must NOT trigger GIZMO/FIRE-2 substring match
        p_campfire = os.path.join(d, "campfire.hdf5")
        _write(
            p_campfire,
            {"BoxSize": 1000.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 0.7, "ReadMe": "campfire test"},
            pt0={"Coordinates": np.zeros((4, 3)), "Density": np.ones(4), "ElectronAbundance": np.ones(4)},
        )
        with h5py.File(p_campfire, "r") as f:
            assert br.detect_sim_code(f, p_campfire) == ("AREPO/TNG", 0)

        p_fire_readme = os.path.join(d, "fire_readme.hdf5")
        _write(
            p_fire_readme,
            {"BoxSize": 1000.0, "Redshift": 0.0, "Time": 1.0, "HubbleParam": 0.7, "ReadMe": "FIRE-2 m12i"},
            pt0={"Coordinates": np.zeros((4, 3)), "Density": np.ones(4), "ElectronAbundance": np.ones(4)},
        )
        with h5py.File(p_fire_readme, "r") as f:
            assert br.detect_sim_code(f, p_fire_readme) == ("GIZMO/FIRE-2", 2)

        # 3. STARFORGE (PartType5/ProtoStellarStage + SmoothingLength + Metallicity) beats GIZMO/FIRE-2
        p_sf = os.path.join(d, "starforge.hdf5")
        pt0_sf = _gas(n=4, coord=1.0)
        pt0_sf["Metallicity"] = np.full((4, 11), 0.0127)
        pt0_sf["MagneticField"] = np.tile([0.0, 2.0e-6, 0.0], (4, 1))
        _write(
            p_sf,
            {"BoxSize": 10.0, "Redshift": 0.0, "Time": 0.1, "ComovingIntegrationOn": 0,
             "UnitLength_in_cm": KPC_CM, "UnitMass_in_g": 1.989e43, "UnitVelocity_in_cm_per_s": 1.0e5},
            pt0=pt0_sf,
        )
        with h5py.File(p_sf, "a") as f:
            pt5 = f.create_group("PartType5")
            pt5.create_dataset("Coordinates", data=np.zeros((2, 3)))
            pt5.create_dataset("ProtoStellarStage", data=np.array([1, 2], dtype=np.int32))
        with h5py.File(p_sf, "r") as f:
            assert br.detect_sim_code(f, p_sf) == ("GIZMO/STARFORGE", 2)
        meta_sf, arr_sf, _stars_sf, _ = br.load_parttype0_multifile(p_sf)
        assert meta_sf["code_type"] == 2
        np.testing.assert_allclose(arr_sf["by_ug"], 2.0, rtol=1e-4)


def test_fire2_isolated_non_cosmological_and_star_ages():
    with tempfile.TemporaryDirectory() as d:
        # Isolated ComovingIntegrationOn=0 GIZMO/FIRE-2 run with PartType4 code-time ages and 11-col Metallicity
        p_iso = os.path.join(d, "fire_isolated.hdf5")
        u_len = KPC_CM
        u_vel = 2.0e5
        t_now = 0.5
        sft = np.array([0.1, 0.3], dtype=np.float32)
        hdr = {
            "BoxSize": 200.0,
            "Redshift": 1.5,  # must be ignored for scaling when ComovingIntegrationOn=0
            "Time": t_now,
            "HubbleParam": 0.7,
            "ComovingIntegrationOn": 0,
            "Compactify_Version": 1,
            "UnitLength_in_cm": u_len,
            "UnitMass_in_g": 1.989e43,
            "UnitVelocity_in_cm_per_s": u_vel,
        }
        pt0 = _gas(n=4, coord=10.0)
        pt0["Coordinates"] = np.array([[10.0, 0.0, 0.0], [20.0, 0.0, 0.0], [10.0, 10.0, 0.0], [10.0, 0.0, 10.0]])
        met_g = np.zeros((4, 11), dtype=np.float32)
        met_g[:, 0] = 0.0127
        met_g[:, 1] = 0.25
        pt0["Metallicity"] = met_g
        _write(p_iso, hdr, pt0=pt0)
        with h5py.File(p_iso, "a") as f:
            pt4 = f.create_group("PartType4")
            pt4.create_dataset("Coordinates", data=np.array([[10.0, 0.0, 0.0], [12.0, 0.0, 0.0]], dtype=np.float32))
            pt4.create_dataset("Velocities", data=np.zeros((2, 3), dtype=np.float32))
            pt4.create_dataset("Masses", data=np.array([1e-4, 2e-4], dtype=np.float32))
            pt4.create_dataset("StellarFormationTime", data=sft)
            met_s = np.zeros((2, 11), dtype=np.float32)
            met_s[:, 0] = [0.0127, 0.0254]
            met_s[:, 1] = 0.25
            pt4.create_dataset("Metallicity", data=met_s)

        meta, arrays, stars, stats = br.load_parttype0_multifile(p_iso)
        assert meta["code_type"] == 2
        assert stats["comoving"] is False
        # Physical coordinates: 10 kpc spacing without a or 1/h scaling
        pos = np.stack([arrays["x_kpc"], arrays["y_kpc"], arrays["z_kpc"]], axis=1)
        np.testing.assert_allclose(np.linalg.norm(pos[1] - pos[0]), 10.0, rtol=1e-5)
        assert stars is not None
        unit_time_gyr = (u_len / u_vel) / (br.YR_TO_S * 1.0e9)
        expected_ages = (t_now - sft) * unit_time_gyr
        np.testing.assert_allclose(stars["age_gyr"], expected_ages, rtol=1e-5)
        np.testing.assert_allclose(stars["metallicity_zsun"], [1.0, 2.0], rtol=1e-5)


def test_fire3_extended_15_col_metallicity():
    with tempfile.TemporaryDirectory() as d:
        p_f3 = os.path.join(d, "fire3_15col.hdf5")
        hdr = {
            "BoxSize": 1000.0,
            "Redshift": 0.0,
            "Time": 1.0,
            "HubbleParam": 0.7,
            "ComovingIntegrationOn": 1,
            "Compactify_Version": 1,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": br.UNIT_MASS_G,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        pt0 = _gas(n=4, coord=10.0)
        met15 = np.zeros((4, 15), dtype=np.float32)
        met15[:, 0] = 0.0127  # Z_tot
        met15[:, 1] = 0.24    # He
        met15[:, 2] = 2.2e-3  # C
        met15[:, 3] = 7.0e-4  # N
        met15[:, 4] = 5.5e-3  # O
        met15[:, 5] = 1.1e-3  # Ne
        met15[:, 6] = 6.5e-4  # Mg
        met15[:, 7] = 6.0e-4  # Si
        met15[:, 10] = 1.2e-3 # Fe
        met15[:, 11:15] = 1e-5  # r-process / AGB extra FIRE-3 tracers
        pt0["Metallicity"] = met15
        _write(p_f3, hdr, pt0=pt0)

        meta, arrays, _stars, _stats = br.load_parttype0_multifile(p_f3)
        assert meta["code_type"] == 2
        np.testing.assert_allclose(arrays["z_zsun"], 1.0, rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_h_frac"], 1.0 - 0.0127 - 0.24, rtol=1e-6)
        np.testing.assert_allclose(arrays["elem_c_frac"], 2.2e-3, rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_o_frac"], 5.5e-3, rtol=1e-5)
        np.testing.assert_allclose(arrays["elem_fe_frac"], 1.2e-3, rtol=1e-5)


def test_write_cgs1_v4_elements_cosmology_periodic_vsys_and_basis():
    import io
    import struct

    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "v4_cosmo.hdf5")
        hdr = {
            "BoxSize": 250.0,
            "Redshift": 0.25,
            "Time": 0.8,
            "HubbleParam": 0.6774,
            "Omega0": 0.3089,
            "OmegaLambda": 0.6911,
            "ComovingIntegrationOn": 1,
            "Compactify_Version": 1,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": br.UNIT_MASS_G,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        pt0 = _gas(n=6, coord=20.0)
        met11 = np.zeros((6, 11), dtype=np.float32)
        met11[:, 0] = 0.0127
        met11[:, 1] = 0.24
        met11[:, 2] = 2.1e-3
        met11[:, 3] = 6.5e-4
        met11[:, 4] = 5.4e-3
        met11[:, 5] = 1.2e-3
        met11[:, 6] = 6.8e-4
        met11[:, 7] = 6.4e-4
        met11[:, 10] = 1.1e-3
        pt0["Metallicity"] = met11
        _write(p, hdr, pt0=pt0)

        meta, arrays, stars, _stats = br.load_parttype0_multifile(p)
        meta["periodic"] = True
        meta["vsys_kms"] = (12.5, -6.25, 3.75)
        meta["file_to_local_basis"] = (
            (0.8, 0.6, 0.0),
            (-0.6, 0.8, 0.0),
            (0.0, 0.0, 1.0),
        )
        assert "cosmology" in meta
        buf = io.BytesIO()
        br.write_cgs1(buf, meta, arrays, stars=stars)
        raw = buf.getvalue()

        magic, version, num_cells, redshift, box_kpc, _cx, _cy, _cz, _rvir, _code, flags = (
            struct.unpack_from("<4sIQddddddII", raw, 0)
        )
        assert magic == b"CGS1"
        assert version == 4
        assert num_cells == 6
        assert abs(redshift - 0.25) < 1e-9
        assert abs(box_kpc - meta["box_size_kpc"]) < 1e-6
        assert flags & br.CGS1_FLAG_ELEMENT_ABUNDANCES
        assert flags & br.CGS1_FLAG_H_MASS_FRACTION
        assert flags & br.CGS1_FLAG_PERIODIC
        assert flags & br.CGS1_FLAG_COSMOLOGY
        assert flags & br.CGS1_FLAG_VSYS
        assert flags & br.CGS1_FLAG_FILE_BASIS

        # The kernel record (u32 length + JSON) closes the file; the fixed-size trailers sit before it.
        if flags & br.CGS1_FLAG_GAS_KERNEL:
            raw = raw[: -4 - len(json.dumps(meta["gas_kernel"]))]
        # Verify v4 trailer (3x f64 cosmology + 3x f64 vsys + 9x f64 basis = 120 bytes)
        h0, om, ol = struct.unpack_from("<3d", raw, len(raw) - 120)
        assert abs(h0 - 67.74) < 1e-9
        assert abs(om - 0.3089) < 1e-9
        assert abs(ol - 0.6911) < 1e-9
        vx, vy, vz = struct.unpack_from("<3d", raw, len(raw) - 96)
        assert (vx, vy, vz) == (12.5, -6.25, 3.75)
        basis = struct.unpack_from("<9d", raw, len(raw) - 72)
        assert basis == (0.8, 0.6, 0.0, -0.6, 0.8, 0.0, 0.0, 0.0, 1.0)


def test_per_dataset_cgs_conversion_factor_without_units_group_for_idx_center_stars_bh_and_r200c():
    """Per-dataset CGSConversionFactor (Mpc coords without /Units) must scale consistently across
    PartType0, build_cgs_idx, _estimate_dense_center, _estimate_r200c_kpc, stars, and BHs."""
    MPC_CM = 1000.0 * KPC_CM
    MSUN_G = br.MSUN_G
    KMS_CMS = br.UNIT_VEL_CMS
    a = 0.5
    h = 0.7
    z = 1.0 / a - 1.0

    def tag_cgs(ds, cgs: float, aexp: float = 0.0, hexp: float = 0.0) -> None:
        ds.attrs["CGSConversionFactor"] = cgs
        ds.attrs["aexp-scale-exponent"] = aexp
        ds.attrs["h-scale-exponent"] = hexp

    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "mpc_cgs_attr_cutout.hdf5")
        idx_out = os.path.join(d, "mpc_cgs_attr_cutout.hdf5.cgs-idx")
        with h5py.File(p, "w") as f:
            hdr = f.create_group("Header").attrs
            # BoxSize = 2.0 cMpc/h -> physical ~ 1428.57 kpc, large enough to be > 2.2 * 2 * r_p95
            # so zoom R200c branch runs if uncropped, and coordinates are in cMpc/h via CGSConversionFactor!
            hdr["BoxSize"] = 2.0 * 1000.0  # kpc/h header box (approx 1428 kpc)
            hdr["Redshift"] = z
            hdr["Time"] = a
            hdr["HubbleParam"] = h
            hdr["Omega0"] = 0.3089
            hdr["OmegaLambda"] = 0.6911
            hdr["ComovingIntegrationOn"] = 1
            hdr["NumPart_ThisFile"] = np.array([120, 40, 0, 0, 4, 1], dtype=np.int32)
            hdr["NumPart_Total"] = np.array([120, 40, 0, 0, 4, 1], dtype=np.uint32)

            # Gas: 120 cells around 0.5 cMpc/h (= 357.143 kpc physical), with dense core tightly at [0.5, 0.5, 0.5]
            rng = np.random.default_rng(7)
            c_mpc = np.array([0.5, 0.5, 0.5]) + rng.normal(0.0, 0.02, (120, 3))
            c_mpc[:20] = np.array([0.5, 0.5, 0.5]) + rng.normal(0.0, 1e-5, (20, 3))
            pt0 = f.create_group("PartType0")
            tag_cgs(pt0.create_dataset("Coordinates", data=c_mpc.astype(np.float64)), MPC_CM, 1.0, -1.0)
            tag_cgs(pt0.create_dataset("Velocities", data=np.zeros((120, 3), dtype=np.float32)), KMS_CMS, 0.5, 0.0)
            rho_vals = np.full(120, 1e-6, dtype=np.float64)
            rho_vals[:20] = 1e-1
            tag_cgs(pt0.create_dataset("Density", data=rho_vals), 1e10 * MSUN_G / (MPC_CM ** 3), -3.0, 2.0)
            tag_cgs(pt0.create_dataset("Masses", data=np.full(120, 1e-5, dtype=np.float64)), 1e10 * MSUN_G, 0.0, -1.0)
            tag_cgs(pt0.create_dataset("Temperature", data=np.full(120, 1e4, dtype=np.float32)), 1.0, 0.0, 0.0)
            tag_cgs(pt0.create_dataset("SmoothingLength", data=np.full(120, 0.005, dtype=np.float32)), MPC_CM, 1.0, -1.0)
            pt0.create_dataset("Metallicity", data=np.full(120, 0.0127, dtype=np.float32))

            # DM: 40 particles around 0.5 cMpc/h
            c1_mpc = np.array([0.5, 0.5, 0.5]) + rng.normal(0.0, 0.02, (40, 3))
            pt1 = f.create_group("PartType1")
            tag_cgs(pt1.create_dataset("Coordinates", data=c1_mpc.astype(np.float64)), MPC_CM, 1.0, -1.0)
            tag_cgs(pt1.create_dataset("Masses", data=np.full(40, 1.0, dtype=np.float64)), 1e10 * MSUN_G, 0.0, -1.0)

            # Stars: 4 stars offset by +0.01 cMpc/h from (0.5, 0.5, 0.5)
            c4_mpc = np.tile([0.51, 0.5, 0.5], (4, 1))
            pt4 = f.create_group("PartType4")
            tag_cgs(pt4.create_dataset("Coordinates", data=c4_mpc.astype(np.float64)), MPC_CM, 1.0, -1.0)
            tag_cgs(pt4.create_dataset("Velocities", data=np.zeros((4, 3), dtype=np.float32)), KMS_CMS, 0.5, 0.0)
            tag_cgs(pt4.create_dataset("Masses", data=np.full(4, 2e-5, dtype=np.float64)), 1e10 * MSUN_G, 0.0, -1.0)
            tag_cgs(pt4.create_dataset("StellarHsml", data=np.full(4, 0.002, dtype=np.float32)), MPC_CM, 1.0, -1.0)
            pt4.create_dataset("StellarFormationTime", data=np.full(4, 0.3, dtype=np.float32))
            pt4.create_dataset("Metallicity", data=np.full(4, 0.0127, dtype=np.float32))

            # BH: 1 BH offset by -0.01 cMpc/h from (0.5, 0.5, 0.5)
            pt5 = f.create_group("PartType5")
            tag_cgs(pt5.create_dataset("Coordinates", data=np.array([[0.49, 0.5, 0.5]], dtype=np.float64)), MPC_CM, 1.0, -1.0)
            tag_cgs(pt5.create_dataset("Velocities", data=np.zeros((1, 3), dtype=np.float32)), KMS_CMS, 0.5, 0.0)
            tag_cgs(pt5.create_dataset("BH_Mass", data=np.array([1e-3], dtype=np.float64)), 1e10 * MSUN_G, 0.0, -1.0)
            tag_cgs(pt5.create_dataset("BH_Mdot", data=np.array([1e-4], dtype=np.float64)), MSUN_G / br.YR_TO_S, 0.0, 0.0)

        mpc_to_kpc = 1000.0 * (a / h)
        # 1. build_cgs_idx must place domain around 0.5 * 1000 * a / h ~ 357 kpc (not 0.357 kpc!)
        idx_summary = br.build_cgs_idx(p, idx_out, brick_cells=64)
        assert idx_summary["domain_min"][0] > 200.0, f"build_cgs_idx ignored CGSConversionFactor: {idx_summary}"

        # 2. _estimate_dense_center (used when radius_kpc is set without center_kpc) must find ~ 357 kpc
        meta_r, arr_r, stars_r, _stats_r = br.load_parttype0_multifile(p, radius_kpc=50.0)
        np.testing.assert_allclose(meta_r["center_kpc"], [0.5 * mpc_to_kpc] * 3, rtol=0.05)
        assert stars_r is not None and len(stars_r["x_kpc"]) == 4
        star_dist = np.sqrt(stars_r["x_kpc"][0] ** 2 + stars_r["y_kpc"][0] ** 2 + stars_r["z_kpc"][0] ** 2)
        assert abs(star_dist - 0.01 * mpc_to_kpc) < 2.0, f"star offset wrong (1000x mismatch?): {star_dist}"
        np.testing.assert_allclose(stars_r["hsml_kpc"], 0.002 * mpc_to_kpc, rtol=1e-4)
        np.testing.assert_allclose(stars_r["mass_msun"], 2e-5 * 1e10 / h, rtol=1e-4)

        # 3. Black holes loaded with same radius crop must be ~ 0.01 * mpc_to_kpc away, not 1000x off
        assert "_black_holes" in arr_r and arr_r["_black_holes"] is not None
        bh = arr_r["_black_holes"]
        bh_dist = np.sqrt(bh["x_kpc"][0] ** 2 + bh["y_kpc"][0] ** 2 + bh["z_kpc"][0] ** 2)
        assert abs(bh_dist - 0.01 * mpc_to_kpc) < 2.0, f"BH offset wrong (1000x mismatch?): {bh_dist}"
        np.testing.assert_allclose(bh["mass_msun"], 1e-3 * 1e10 / h, rtol=1e-4)
        np.testing.assert_allclose(bh["mdot_msun_yr"], 1e-4, rtol=1e-4)

        # 4. _estimate_r200c_kpc must scale PartType1 Mpc coords and masses via CGSConversionFactor
        r200, used_dm = br._estimate_r200c_kpc(
            r_gas_kpc=np.full(120, 10.0),
            m_gas_msun=np.full(120, 1e5),
            gas_stride_scale=1.0,
            shards=[p],
            active_shard_indices=[0],
            coord_scale=a / h,  # intentionally kpc fallback to verify PartType1 CGSConversionFactor wins!
            mass_scale_msun=1e10 / h,
            center=np.array([0.5 * mpc_to_kpc] * 3),
            periodic_box=0.0,
            a=a,
            h=h,
            omega_m=0.3089,
            omega_lambda=0.6911,
            r_max_kpc=200.0,
        )
        assert used_dm is True
        assert r200 is not None and r200 > 50.0, f"expected realistic R200c from Mpc-scaled DM, got {r200}"


def test_multifile_rejects_mismatched_cross_shard_headers():
    for bad_key, bad_val in [
        ("Redshift", 1.5),
        ("BoxSize", 500.0),
        ("HubbleParam", 0.5),
        ("NumFilesPerSnapshot", 4),
    ]:
        with tempfile.TemporaryDirectory() as d:
            base_hdr = {
                "BoxSize": 250.0,
                "Redshift": 0.25,
                "Time": 0.8,
                "HubbleParam": 0.6774,
                "Omega0": 0.3089,
                "OmegaLambda": 0.6911,
                "ComovingIntegrationOn": 1,
                "NumFilesPerSnapshot": 2,
                "UnitLength_in_cm": KPC_CM,
                "UnitMass_in_g": br.UNIT_MASS_G,
                "UnitVelocity_in_cm_per_s": 1.0e5,
            }
            bad_hdr = dict(base_hdr)
            bad_hdr[bad_key] = bad_val
            _write(os.path.join(d, "snap_010.0.hdf5"), base_hdr, pt0=_gas(n=4, coord=20.0))
            _write(os.path.join(d, "snap_010.1.hdf5"), bad_hdr, pt0=_gas(n=4, coord=30.0))
            try:
                br.load_parttype0_multifile(d)
                raise AssertionError(f"Expected ValueError for mismatched {bad_key}")
            except ValueError as exc:
                assert bad_key in str(exc), f"unexpected error: {exc}"


def test_detection_shard_skips_empty_parttype0():
    with tempfile.TemporaryDirectory() as d:
        hdr = {
            "BoxSize": 250.0,
            "Redshift": 0.0,
            "Time": 1.0,
            "HubbleParam": 0.7,
            "ComovingIntegrationOn": 1,
            "NumFilesPerSnapshot": 2,
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": br.UNIT_MASS_G,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        s0 = os.path.join(d, "snap_005.0.hdf5")
        s1 = os.path.join(d, "snap_005.1.hdf5")
        _write(s0, hdr, pt0={"Coordinates": np.zeros((0, 3), dtype=np.float32)})
        _write(s1, hdr, pt0=_gas(n=4, coord=10.0))
        assert br._detection_shard([s0, s1]) == s1


def test_inspect_path_multishard_part_types_and_numpart_thisfile_consistency():
    with tempfile.TemporaryDirectory() as d:
        hdr0 = {
            "BoxSize": 200.0,
            "Redshift": 0.0,
            "Time": 1.0,
            "HubbleParam": 0.7,
            "ComovingIntegrationOn": 0,
            "NumFilesPerSnapshot": 2,
            "NumPart_ThisFile": np.array([4, 0, 0, 0, 0, 0], dtype=np.int64),
            "UnitLength_in_cm": KPC_CM,
            "UnitMass_in_g": br.UNIT_MASS_G,
            "UnitVelocity_in_cm_per_s": 1.0e5,
        }
        hdr1 = dict(hdr0)
        hdr1["NumPart_ThisFile"] = np.array([0, 0, 0, 0, 3, 2], dtype=np.int64)
        _write(os.path.join(d, "snap_007.0.hdf5"), hdr0, pt0=_gas(n=4, coord=10.0))
        with h5py.File(os.path.join(d, "snap_007.1.hdf5"), "w") as f:
            hg = f.create_group("Header")
            for k, v in hdr1.items():
                hg.attrs[k] = v
            g4 = f.create_group("PartType4")
            g4.create_dataset("Coordinates", data=np.full((3, 3), 10.0, dtype=np.float32))
            g4.create_dataset("Masses", data=np.full(3, 1e-5, dtype=np.float32))
            g5 = f.create_group("PartType5")
            g5.create_dataset("Coordinates", data=np.full((2, 3), 10.0, dtype=np.float32))
            g5.create_dataset("BH_Mass", data=np.full(2, 1e-3, dtype=np.float32))

        info = br.inspect_path(d)
        assert "PartType0" in info["part_types_present"]
        assert "PartType4" in info["part_types_present"]
        assert "PartType5" in info["part_types_present"]
        assert info["part_counts"]["PartType0"] == 4
        assert info["part_counts"]["PartType4"] == 3
        assert info["part_counts"]["PartType5"] == 2


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
