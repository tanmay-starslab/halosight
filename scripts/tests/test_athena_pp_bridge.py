"""Athena++ .athdf files through hdf5_mmap_bridge.py: units, periodicity, mesh layouts, inspect.

Fixtures are written by athdf_fixture.py to the Athena++ outputs/athena_hdf5.cpp layout.
Run: python3 -m pytest -q scripts/tests/test_athena_pp_bridge.py
"""

import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
import hdf5_mmap_bridge as bridge  # noqa: E402

try:
    import h5py  # noqa: F401
    import numpy as np
    import yt
    from unyt import unyt_quantity as Q
    from unyt.physical_constants import kb, mh
    from athdf_fixture import CONS, PRIM_ISOTHERMAL, write_athdf
except ImportError:  # pragma: no cover - yt is optional
    yt = None

UNITS = {"length_unit": [1, "kpc"], "mass_unit": [1e6, "Msun"], "time_unit": "1 Myr"}
# yt's athena_pp default mean molecular weight (compute_mu with no species fields) and gamma.
YT_DEFAULT_MU = 0.5924
GAMMA = 5.0 / 3.0


def _units(folder, **extra):
    with open(os.path.join(folder, bridge.ATHENA_UNITS_FILE), "w", encoding="utf-8") as fh:
        json.dump({**UNITS, **extra}, fh)


def _pressure_unit():
    return Q(1e6, "Msun") / (Q(1, "kpc") * Q(1, "Myr") ** 2)


def _t_expected(p_over_rho_code, mu):
    v2 = (Q(1, "kpc") / Q(1, "Myr")) ** 2
    return float((mu * mh * p_over_rho_code * v2 / kb).to("K").v)


@unittest.skipIf(yt is None, "yt not installed")
class AthenaUnitsTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = self._tmp.name
        self.addCleanup(self._tmp.cleanup)

    def _file(self, name="blast.out2.00010.athdf", **kw):
        path = os.path.join(self.dir, name)
        return path, write_athdf(path, **kw)

    def test_refuses_code_units_without_units(self):
        path, _ = self._file()
        with self.assertRaisesRegex(ValueError, r"code units.*athena_units\.json"):
            bridge.load_amr_via_yt(path)

    def test_physical_units_and_reported_assumptions(self):
        path, ncell = self._file()
        _units(self.dir)
        meta, arr, _, stats = bridge.load_amr_via_yt(path)
        self.assertEqual(ncell, 1024)
        self.assertEqual(meta["num_cells"], 1024)
        self.assertEqual(meta["code_type"], 5)
        self.assertAlmostEqual(meta["box_size_kpc"], 2.0, places=5)
        rho_cgs = float((Q(1e6, "Msun") / Q(1, "kpc") ** 3).to("g/cm**3").v)
        np.testing.assert_allclose(arr["nh_cm3"], rho_cgs * bridge.XH_DEFAULT / bridge.PROTON_MASS_G, rtol=1e-5)
        np.testing.assert_allclose(arr["temp_k"], _t_expected(1.0, YT_DEFAULT_MU), rtol=1e-4)
        np.testing.assert_allclose(arr["vx_kms"], float((0.1 * Q(1, "kpc") / Q(1, "Myr")).to("km/s").v), rtol=1e-5)
        np.testing.assert_allclose(arr["mass_msun"].sum(dtype=np.float64), 8e6, rtol=1e-5)
        warn = "\n".join(stats["unit_warnings"])
        self.assertIn("length 1 kpc, mass 1e+06 Msun, time 1 Myr", warn)
        self.assertIn("mu 0.5924 (yt default)", warn)
        self.assertIn("gamma 1.667 (yt default)", warn)
        self.assertEqual(stats["periodicity"], [False, False, False])

    def test_mu_and_gamma_from_units_file(self):
        path, _ = self._file(dataset=CONS, values={"dens": 1.0, "Etot": 1.0 / (1.4 - 1.0) + 0.005, "mom1": 0.1})
        _units(self.dir, mu=0.6, gamma=1.4)
        _, arr, _, stats = bridge.load_amr_via_yt(path)
        # cons-only dump: e = Etot - rho v^2 / 2, P = (gamma - 1) e = 1.
        np.testing.assert_allclose(arr["temp_k"], _t_expected(1.0, 0.6), rtol=1e-4)
        self.assertIn("mu 0.6 (athena_units.json), gamma 1.4 (athena_units.json)", "\n".join(stats["unit_warnings"]))

    def test_units_flag_overrides_missing_sidecar(self):
        path, _ = self._file()
        flag = os.path.join(self.dir, "elsewhere.json")
        with open(flag, "w", encoding="utf-8") as fh:
            json.dump(UNITS, fh)
        meta, _, _, _ = bridge.load_amr_via_yt(path, athena_units=flag)
        self.assertAlmostEqual(meta["box_size_kpc"], 2.0, places=5)

    def test_clipped_temperatures_are_counted(self):
        path, _ = self._file(values={"rho": 1.0, "press": 1e-12})
        _units(self.dir)
        _, arr, _, stats = bridge.load_amr_via_yt(path)
        np.testing.assert_allclose(arr["temp_k"], 10.0)
        self.assertIn("1024 of 1024 cells outside 10 K to 1e10 K", "\n".join(stats["unit_warnings"]))

    def test_no_cgs_fallback_when_root_attrs_unreadable(self):
        path, _ = self._file()
        _units(self.dir)
        with mock.patch.object(bridge, "_athena_root_attrs", return_value=None):
            with self.assertRaisesRegex(ValueError, "refusing cgs code units"):
                bridge.load_amr_via_yt(path)

    def test_non_cartesian_gr_coordinates_rejected(self):
        path, _ = self._file(coordinates=b"tilted")
        _units(self.dir)
        with self.assertRaisesRegex(ValueError, "tilted coordinates"):
            bridge.load_amr_via_yt(path)
        path, _ = self._file("mink.athdf", coordinates=b"minkowski")
        self.assertEqual(bridge.load_amr_via_yt(path)[0]["num_cells"], 1024)


@unittest.skipIf(yt is None, "yt not installed")
class AthenaPeriodicityTest(unittest.TestCase):
    def _crop_x(self, folder, units_extra=None, athinput=None):
        path = os.path.join(folder, "run.out1.00001.athdf")
        write_athdf(path)
        _units(folder, **(units_extra or {}))
        if athinput:
            with open(os.path.join(folder, "athinput.blast"), "w", encoding="utf-8") as fh:
                fh.write(athinput)
        _, arr, _, stats = bridge.load_amr_via_yt(path, center_kpc=(1.0, 0.0, 0.0))
        return float(arr["x_kpc"].min()), float(arr["x_kpc"].max()), stats

    def test_unknown_boundaries_do_not_wrap(self):
        with tempfile.TemporaryDirectory() as d:
            lo, hi, stats = self._crop_x(d)
        self.assertAlmostEqual(lo, -1.9375, places=5)
        self.assertAlmostEqual(hi, -0.0625, places=5)
        self.assertIn("periodic axes: none (default (not periodic))", "\n".join(stats["unit_warnings"]))

    def test_periodic_from_units_file_wraps(self):
        with tempfile.TemporaryDirectory() as d:
            lo, hi, stats = self._crop_x(d, {"periodicity": [True, True, True]})
        self.assertAlmostEqual(lo, -0.9375, places=5)
        self.assertAlmostEqual(hi, 0.9375, places=5)
        self.assertEqual(stats["periodicity"], [True, True, True])

    def test_bad_units_file_values_are_refused(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "run.out1.00001.athdf")
            write_athdf(path)
            for extra in ({"periodicity": ["false", "false", "false"]}, {"periodicity": [True, True]},
                          {"length_unit": 1.0}):
                _units(d, **extra)
                with self.assertRaisesRegex(ValueError, "periodicity needs 3 booleans|unit must be"):
                    bridge.load_amr_via_yt(path)

    def test_periodicity_and_gamma_from_athinput(self):
        athinput = (
            "<mesh>\nnx1 = 16 # cells\nix1_bc = periodic\nox1_bc = periodic\n"
            "ix2_bc = outflow\nox2_bc = outflow\nix3_bc = periodic\nox3_bc = periodic\n"
            "<hydro>\ngamma = 1.4\n"
        )
        with tempfile.TemporaryDirectory() as d:
            lo, hi, stats = self._crop_x(d, athinput=athinput)
        self.assertAlmostEqual(lo, -0.9375, places=5)
        self.assertEqual(stats["periodicity"], [True, False, True])
        warn = "\n".join(stats["unit_warnings"])
        self.assertIn("periodic axes: xz (athinput.blast)", warn)
        self.assertIn("gamma 1.4 (athinput.blast)", warn)


@unittest.skipIf(yt is None, "yt not installed")
class AthenaMeshLayoutsTest(unittest.TestCase):
    def _load(self, folder, name="d.athdf", **kw):
        path = os.path.join(folder, name)
        n = write_athdf(path, **kw)
        _units(folder)
        return n, bridge.load_amr_via_yt(path)

    def test_smr_reads_leaf_cells_and_conserves_mass(self):
        with tempfile.TemporaryDirectory() as d:
            n, (meta, arr, _, _) = self._load(d, refine_block=(1, 0, 0))
        self.assertEqual(n, 512 + 8 * 512)
        self.assertEqual(meta["num_cells"], n)
        np.testing.assert_allclose(arr["mass_msun"].sum(dtype=np.float64), 8e6, rtol=1e-5)
        dx = np.unique(np.round(arr["hsml_kpc"], 5))
        self.assertEqual(len(dx), 2)  # root and level-1 cells

    def test_stretched_grid(self):
        with tempfile.TemporaryDirectory() as d:
            n, (meta, arr, _, _) = self._load(d, ratio1=1.05)
        self.assertEqual(meta["num_cells"], n)
        np.testing.assert_allclose(arr["mass_msun"].sum(dtype=np.float64), 8e6, rtol=1e-5)
        self.assertGreater(float(arr["hsml_kpc"].max() / arr["hsml_kpc"].min()), 1.2)

    def test_isothermal_without_and_with_sound_speed(self):
        with tempfile.TemporaryDirectory() as d:
            _, (_, arr, _, stats) = self._load(d, dataset=PRIM_ISOTHERMAL, values={"rho": 1.0, "vel1": 0.1})
            np.testing.assert_allclose(arr["temp_k"], 1e5)
            self.assertIn("no temperature field", "\n".join(stats["unit_warnings"]))
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "athinput.iso"), "w", encoding="utf-8") as fh:
                fh.write("<hydro>\niso_sound_speed = 0.5\n")
            _, (_, arr, _, stats) = self._load(d, dataset=PRIM_ISOTHERMAL, values={"rho": 1.0, "vel1": 0.1})
            np.testing.assert_allclose(arr["temp_k"], _t_expected(0.25, YT_DEFAULT_MU), rtol=1e-4)
            self.assertIn("isothermal: c_s 0.5 code units (athinput.iso)", "\n".join(stats["unit_warnings"]))

    def test_cell_centred_b_in_microgauss(self):
        with tempfile.TemporaryDirectory() as d:
            _, (meta, arr, _, _) = self._load(d, bcc=(1.0, 0.0, 0.5))
        # Athena++ uses mu_0 = 1, P* = P + B^2/2 (Stone et al. 2020, ApJS 249, 4, Sec. 3.1), so
        # B_code^2/2 * P_unit = B_G^2/(8 pi), i.e. B_G = sqrt(4 pi P_unit) B_code.
        b_unit_ug = float(np.sqrt(4.0 * np.pi * _pressure_unit().to("dyn/cm**2").v)) * 1e6
        np.testing.assert_allclose(arr["bx_ug"], b_unit_ug, rtol=1e-4)
        np.testing.assert_allclose(arr["by_ug"], 0.0, atol=1e-6 * b_unit_ug)
        np.testing.assert_allclose(arr["bz_ug"], 0.5 * b_unit_ug, rtol=1e-4)
        buf = io.BytesIO()
        bridge.write_cgs1(buf, meta, arr)
        flags = struct.unpack_from("<4sIQddddddII", buf.getvalue())[-1]
        self.assertTrue(flags & bridge.CGS1_FLAG_BFIELD)


@unittest.skipIf(yt is None, "yt not installed")
class AthenaRoutingAndInspectTest(unittest.TestCase):
    def test_upper_case_and_renamed_files_route_to_athena(self):
        with tempfile.TemporaryDirectory() as d:
            for name in ("UP.ATHDF", "renamed.h5"):
                path = os.path.join(d, name)
                write_athdf(path)
                self.assertEqual(bridge._find_yt_output(path), path)
            _units(d)
            for name in ("UP.ATHDF", "renamed.h5"):
                self.assertEqual(bridge.load_amr_via_yt(os.path.join(d, name))[0]["num_cells"], 1024)

    def test_directory_resolves_to_latest_dump(self):
        with tempfile.TemporaryDirectory() as d:
            write_athdf(os.path.join(d, "run.out2.00002.athdf"), time=2.0)
            write_athdf(os.path.join(d, "run.out2.00010.athdf"), time=10.0)
            write_athdf(os.path.join(d, "run.out2.00003.athdf"), time=3.0)
            latest = os.path.join(d, "run.out2.00010.athdf")
            self.assertEqual(bridge._find_yt_output(d), latest)
            self.assertEqual(bridge.inspect_path(d)["resolved_path"], os.path.abspath(latest))

    def test_inspect_reports_mesh_and_no_cosmology(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "blast.out2.00010.athdf")
            write_athdf(path, refine_block=(1, 0, 0))
            m = bridge.inspect_path(path)
            self.assertEqual((m["sim_code"], m["code_type_id"], m["format"]), ("Athena++", 5, "athdf"))
            self.assertEqual(m["gas_count"], 9 * 512)
            self.assertEqual(m["num_meshblocks"], 9)
            self.assertEqual(m["max_level"], 1)
            self.assertEqual(m["root_grid_size"], [16, 8, 8])
            self.assertEqual(m["domain_left_code"], [-1.0, -1.0, -1.0])
            self.assertEqual(m["gas_fields"], ["rho", "press", "vel1", "vel2", "vel3"])
            for key in ("redshift", "hubble", "omega_m", "omega_lambda", "box_size_kpc", "code_units"):
                self.assertIsNone(m[key], key)
            self.assertIn("athena_units.json", m["units_error"])
            _units(d)
            m = bridge.inspect_path(path)
            self.assertAlmostEqual(m["box_size_kpc"], 2.0, places=6)
            self.assertIsNone(m["units_error"])

    def test_detection_needs_athena_root_attrs(self):
        class _F(dict):
            attrs = {k: 0 for k in bridge.ATHENA_ROOT_ATTRS}

        self.assertEqual(bridge.detect_sim_code(_F()), ("Athena++", 5))
        self.assertNotEqual(bridge.detect_sim_code({"prim": {}})[0], "Athena++")
        self.assertNotEqual(bridge.detect_sim_code({"rho": {}})[0], "Athena++")

    def test_cli_error_names_the_units_file(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "blast.out2.00010.athdf")
            write_athdf(path)
            res = subprocess.run(
                [sys.executable, os.path.join(HERE, "..", "hdf5_mmap_bridge.py"), path],
                capture_output=True, text=True, timeout=120,
            )
            self.assertEqual(res.returncode, 1)
            self.assertIn("athena_units.json", res.stderr)
            units = os.path.join(d, "u.json")
            with open(units, "w", encoding="utf-8") as fh:
                json.dump(UNITS, fh)
            res = subprocess.run(
                [sys.executable, os.path.join(HERE, "..", "hdf5_mmap_bridge.py"), path, "--athena-units", units],
                capture_output=True, timeout=120,
            )
            self.assertEqual(res.returncode, 0, res.stderr[-500:])
            self.assertEqual(res.stdout[:4], b"CGS1")


if __name__ == "__main__":
    unittest.main()
