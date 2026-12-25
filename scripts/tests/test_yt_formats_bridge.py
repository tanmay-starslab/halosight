"""Tests for the generic yt path of hdf5_mmap_bridge.py (formats other than RAMSES/Enzo).

Offline: a hand-written Gadget binary snapshot (particle path, no file extension) and a ytdata
HDF5 grid (HDF5 without PartType0). Set YT_SAMPLE_DIR to a directory holding the yt sample data
(Sedov3D, Gadget3-snap-format2, TipsyGalaxy) to also run them.

Run: python3 -m pytest -q scripts/tests/test_yt_formats_bridge.py
"""

import os
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hdf5_mmap_bridge as bridge  # noqa: E402
import yt_formats_fixture as fx  # noqa: E402

BRIDGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "hdf5_mmap_bridge.py")

try:
    import h5py
    import numpy as np
    import yt
except ImportError:  # pragma: no cover - yt is optional
    yt = None


def _write_gadget_binary(path, pos_kpc, vel_kms, mass_1e10msun, u_kms2, rho, hsml_kpc, box_kpc):
    """Gadget format-1 snapshot with gas only (h = 1, a = 1, so code units are kpc, 1e10 Msun, km/s)."""
    n = len(pos_kpc)

    def block(payload: bytes) -> bytes:
        return struct.pack("<i", len(payload)) + payload + struct.pack("<i", len(payload))

    header = struct.pack("<6i6dddii6iiidddd", n, 0, 0, 0, 0, 0, *([0.0] * 6), 1.0, 0.0, 0, 0,
                         n, 0, 0, 0, 0, 0, 0, 1, box_kpc, 0.0, 0.0, 1.0)
    header += b"\0" * (256 - len(header))
    f4 = lambda a: np.ascontiguousarray(a, dtype="<f4").tobytes()  # noqa: E731
    with open(path, "wb") as f:
        f.write(block(header))
        f.write(block(f4(pos_kpc)))
        f.write(block(f4(vel_kms)))
        f.write(block(np.arange(n, dtype="<u4").tobytes()))
        f.write(block(f4(mass_1e10msun)))
        for arr in (u_kms2, rho, hsml_kpc):
            f.write(block(f4(arr)))


def _run_bridge(path, *args):
    proc = subprocess.run(
        [sys.executable, BRIDGE, "--emit-stats", *args, "--", path], capture_output=True, timeout=600
    )
    return proc.returncode, proc.stdout, proc.stderr.decode("utf-8", "replace")


def _cgs1_arrays(buf: bytes):
    n, code_type = struct.unpack_from("<Q", buf, 8)[0], struct.unpack_from("<I", buf, 64)[0]
    off = struct.calcsize("<4sIQddddddII")
    keys = ("x_kpc", "y_kpc", "z_kpc", "vx_kms", "vy_kms", "vz_kms", "nh_cm3", "temp_k", "z_zsun",
            "hsml_kpc", "mass_msun", "x_hi")
    out = {}
    for k in keys:
        out[k] = np.frombuffer(buf, dtype="<f4", count=n, offset=off)
        off += 4 * n
    return code_type, out


class FindYtOutputTest(unittest.TestCase):
    def test_routes_only_what_the_native_reader_cannot_open(self):
        with tempfile.TemporaryDirectory() as root:
            npz = os.path.join(root, "cells.npz")
            open(npz, "wb").close()
            self.assertIsNone(bridge._find_yt_output(npz))

            binary = os.path.join(root, "snapshot_000")
            open(binary, "wb").close()
            self.assertEqual(bridge._find_yt_output(binary), binary)

            plotfile = os.path.join(root, "plt00100")
            os.mkdir(plotfile)
            open(os.path.join(plotfile, "Header"), "w").close()
            self.assertEqual(bridge._find_yt_output(plotfile), plotfile)

            info = os.path.join(root, "output_00080", "info_00080.txt")
            os.mkdir(os.path.dirname(info))
            open(info, "w").close()
            self.assertEqual(bridge._find_yt_output(os.path.dirname(info)), info)

    @unittest.skipIf(yt is None, "yt/h5py not installed")
    def test_hdf5_without_parttype0_goes_to_yt(self):
        with tempfile.TemporaryDirectory() as root:
            snap = os.path.join(root, "snap_099.hdf5")
            with h5py.File(snap, "w") as f:
                f.create_group("Header")
                f.create_group("PartType0")
            self.assertIsNone(bridge._find_yt_output(snap))
            self.assertIsNone(bridge._find_yt_output(root))
            # Multi-file Gadget/AREPO: shard 0 may hold no gas, but its Header keeps it native.
            snapdir = os.path.join(root, "snapdir_099")
            os.mkdir(snapdir)
            for i in range(2):
                with h5py.File(os.path.join(snapdir, f"snap_099.{i}.hdf5"), "w") as f:
                    f.create_group("Header").attrs["NumPart_ThisFile"] = np.array([8 * i, 8, 0, 0, 0, 0])
                    if i:
                        f.create_group("PartType0")
            self.assertIsNone(bridge._find_yt_output(os.path.join(snapdir, "snap_099.0.hdf5")))
            self.assertIsNone(bridge._find_yt_output(snapdir))
            flash = os.path.join(root, "sub", "sloshing_hdf5_plt_cnt_0100.hdf5")
            os.mkdir(os.path.dirname(flash))
            with h5py.File(flash, "w") as f:
                f.create_dataset("dens", data=np.zeros(4))
            self.assertEqual(bridge._find_yt_output(flash), flash)
            self.assertEqual(bridge._find_yt_output(os.path.dirname(flash)), flash)


class CodeTypeTest(unittest.TestCase):
    def test_other_codes_are_not_labelled_athena(self):
        class _Ds:
            def __init__(self, t):
                self.dataset_type = t

        for t, want in (("flash_hdf5", 11), ("gadget_binary", 11), ("tipsy", 11), ("enzo_e", 11),
                        ("athena", 11), ("athena_pp", 5), ("enzo_packed_3d", 10), ("ramses", 6)):
            self.assertEqual(bridge._amr_code_type_from_yt_dataset(_Ds(t)), want, t)


@unittest.skipIf(yt is None, "yt/h5py not installed")
class YtFormatsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def _gadget(self, n=4000, seed=3):
        rng = np.random.default_rng(seed)
        box = 100.0
        pos = rng.uniform(0.0, box, (n, 3))
        vel = rng.normal(0.0, 50.0, (n, 3))
        mass = np.full(n, 1e-4)  # 1e6 Msun
        u = np.full(n, 300.0)  # (km/s)^2
        rho = rng.uniform(1e-9, 1e-7, n)  # 1e10 Msun / kpc^3
        hsml = rng.uniform(0.5, 4.0, n)
        path = os.path.join(self.tmp.name, "snapshot_000")
        _write_gadget_binary(path, pos, vel, mass, u, rho, hsml, box)
        return path, dict(pos=pos, vel=vel, mass=mass, rho=rho, hsml=hsml, box=box)

    def test_gadget_binary_sph_through_the_cli(self):
        path, truth = self._gadget()
        ds = yt.load(path)
        self.assertEqual(ds.dataset_type, "gadget_binary")
        rc, out, err = _run_bridge(path)
        self.assertEqual(rc, 0, err)
        self.assertIn('"reader": "yt ', err)
        self.assertIn("no metallicity field", err)
        code_type, arr = _cgs1_arrays(out)
        self.assertEqual(code_type, bridge.YT_GENERIC_CODE_TYPE)
        n = len(truth["mass"])
        self.assertEqual(len(arr["x_kpc"]), n)
        # Total mass and the smoothing-length distribution are preserved exactly.
        np.testing.assert_allclose(arr["mass_msun"].astype(np.float64).sum(), n * 1e6, rtol=1e-5)
        np.testing.assert_allclose(np.sort(arr["hsml_kpc"]), np.sort(truth["hsml"].astype("<f4")), rtol=1e-5)
        # n_H from the SPH density: rho [1e10 Msun/kpc^3] -> g/cm^3 -> X_H rho / m_p.
        kpc_cm, msun_g = 3.0856775814913673e21, 1.988409870698051e33
        nh = np.sort(truth["rho"]) * 1e10 * msun_g / kpc_cm**3 * bridge.XH_DEFAULT / bridge.PROTON_MASS_G
        np.testing.assert_allclose(np.sort(arr["nh_cm3"]), nh, rtol=2e-3)
        # Temperature is yt's, not a default.
        t_yt = np.sort(yt.load(path).all_data()["Gas", "temperature"].to("K").d)
        np.testing.assert_allclose(np.sort(arr["temp_k"]), np.clip(t_yt, 10.0, 1e10), rtol=1e-5)
        # Coordinates recentred on the box centre with minimum-image wrapping.
        self.assertLessEqual(float(np.abs(arr["x_kpc"]).max()), truth["box"] / 2 + 1e-3)

    def test_gadget_binary_sphere_crop_and_budget(self):
        path, truth = self._gadget()
        rc, out, err = _run_bridge(path, "--center", "50,50,50", "--radius", "20", "--max-cells", "100")
        self.assertEqual(rc, 0, err)
        _, arr = _cgs1_arrays(out)
        r = np.sqrt(arr["x_kpc"] ** 2 + arr["y_kpc"] ** 2 + arr["z_kpc"] ** 2)
        self.assertGreater(len(r), 0)
        self.assertLessEqual(len(r), 100)
        # yt keeps SPH particles whose kernel overlaps the sphere.
        self.assertLessEqual(float((r - arr["hsml_kpc"]).max()), 20.0 + 1e-3)
        self.assertIn('"strided_by_budget": true', err)

    def test_ytdata_grid_hdf5_without_parttype0(self):
        n = 8
        shape = (n, n, n)
        data = {
            "density": (np.full(shape, 1e-26), "g/cm**3"),
            "temperature": (np.full(shape, 3e5), "K"),
            "velocity_x": (np.zeros(shape), "km/s"),
            "velocity_y": (np.zeros(shape), "km/s"),
            "velocity_z": (np.zeros(shape), "km/s"),
        }
        bbox = np.array([[0.0, 80.0]] * 3)
        src = yt.load_uniform_grid(data, shape, length_unit="kpc", bbox=bbox)
        cg = src.covering_grid(0, src.domain_left_edge, src.domain_dimensions)
        path = cg.save_as_dataset(
            os.path.join(self.tmp.name, "grid.h5"),
            fields=[("gas", f) for f in ("density", "temperature", "velocity_x", "velocity_y", "velocity_z")],
        )
        self.assertEqual(bridge._find_yt_output(path), path)
        rc, out, err = _run_bridge(path)
        self.assertEqual(rc, 0, err)
        code_type, arr = _cgs1_arrays(out)
        self.assertEqual(code_type, bridge.YT_GENERIC_CODE_TYPE)
        self.assertEqual(len(arr["x_kpc"]), n**3)
        np.testing.assert_allclose(arr["temp_k"], 3e5, rtol=1e-6)
        kpc_cm, msun_g = 3.0856775814913673e21, 1.988409870698051e33
        np.testing.assert_allclose(
            arr["mass_msun"].astype(np.float64).sum(), 1e-26 * (80.0 * kpc_cm) ** 3 / msun_g, rtol=1e-4
        )

    def test_honest_errors(self):
        junk = os.path.join(self.tmp.name, "notes.dat")
        with open(junk, "w") as f:
            f.write("not a simulation\n")
        rc, out, err = _run_bridge(junk)
        self.assertNotEqual(rc, 0)
        self.assertEqual(out, b"")
        self.assertIn("does not recognise", err)

        def fake_load(ds):
            fake = mock.MagicMock(wraps=yt)
            fake.__version__ = yt.__version__
            fake.load.return_value = ds
            return mock.patch.dict(sys.modules, {"yt": fake})

        flat = yt.load_uniform_grid({"density": (np.ones((8, 8, 1)), "g/cm**3")}, (8, 8, 1))
        with fake_load(flat), self.assertRaisesRegex(ValueError, "2D data"):
            bridge.load_amr_via_yt("x")

        no_rho = yt.load_uniform_grid({"temperature": (np.ones((4, 4, 4)), "K")}, (4, 4, 4))
        with fake_load(no_rho), self.assertRaisesRegex(ValueError, "no gas density"):
            bridge.load_amr_via_yt("x")

        dm = yt.load_particles({"particle_position_x": np.ones(4), "particle_position_y": np.ones(4),
                                "particle_position_z": np.ones(4), "particle_mass": np.ones(4)})
        with fake_load(dm), self.assertRaisesRegex(ValueError, "no SPH gas particles"):
            bridge.load_amr_via_yt("x")

    def test_astrophysical_flash_hdf5(self):
        path = fx.write_flash_astro(os.path.join(self.tmp.name, "flash"))
        self.assertEqual(bridge._find_yt_output(path), path)
        rc, out, err = _run_bridge(path)
        self.assertEqual(rc, 0, err)
        self.assertIn("(flash_hdf5)", err)
        code_type, arr = _cgs1_arrays(out)
        self.assertEqual(code_type, bridge.YT_GENERIC_CODE_TYPE)
        self.assertEqual(len(arr["x_kpc"]), 8**3)
        np.testing.assert_allclose(arr["temp_k"], 2.5e5, rtol=1e-5)
        np.testing.assert_allclose(arr["vx_kms"], 40.0, rtol=1e-5)
        ds = yt.load(path)
        m_yt = ds.all_data()["gas", "mass"].to("Msun").d.sum()
        np.testing.assert_allclose(arr["mass_msun"].astype(np.float64).sum(), m_yt, rtol=1e-4)

    def test_amrex_plotfile_directory(self):
        plt = fx.write_amrex_plotfile(os.path.join(self.tmp.name, "amrex"))
        self.assertEqual(bridge._find_yt_output(plt), plt)
        rc, out, err = _run_bridge(plt)
        self.assertEqual(rc, 0, err)
        self.assertIn("(boxlib_native)", err)
        code_type, arr = _cgs1_arrays(out)
        self.assertEqual(code_type, bridge.YT_GENERIC_CODE_TYPE)
        self.assertEqual(len(arr["x_kpc"]), 8**3)
        np.testing.assert_allclose(arr["temp_k"], 2.0e5, rtol=1e-5)
        np.testing.assert_allclose(arr["vx_kms"], 30.0, rtol=1e-5)
        ds = yt.load(plt)
        m_yt = ds.all_data()["gas", "mass"].to("Msun").d.sum()
        np.testing.assert_allclose(arr["mass_msun"].astype(np.float64).sum(), m_yt, rtol=1e-4)

    def test_cholla_hdf5(self):
        path = fx.write_cholla_hdf5(os.path.join(self.tmp.name, "cholla"))
        self.assertEqual(bridge._find_yt_output(path), path)
        rc, out, err = _run_bridge(path)
        self.assertEqual(rc, 0, err)
        self.assertIn("(cholla)", err)
        code_type, arr = _cgs1_arrays(out)
        self.assertEqual(code_type, bridge.YT_GENERIC_CODE_TYPE)
        self.assertEqual(len(arr["x_kpc"]), 8**3)
        ds = yt.load(path)
        vx_yt = ds.all_data()["gas", "velocity_x"].to("km/s").d
        np.testing.assert_allclose(arr["vx_kms"], vx_yt, rtol=1e-4)
        m_yt = ds.all_data()["gas", "mass"].to("Msun").d.sum()
        np.testing.assert_allclose(arr["mass_msun"].astype(np.float64).sum(), m_yt, rtol=1e-4)
        # the energies of the file give about 2e5 K for mu 0.6, also when yt itself derives no temperature
        self.assertTrue(np.all((arr["temp_k"] > 1.8e5) & (arr["temp_k"] < 4e5)), arr["temp_k"][:3])

    def test_multifile_gadget_binary_shard_and_dir(self):
        gdir = os.path.join(self.tmp.name, "gadget_multi")
        shard0 = fx.write_gadget_multi(gdir)
        for target in (shard0, gdir):
            with self.subTest(target=os.path.basename(target)):
                self.assertEqual(bridge._find_yt_output(target), target)
                rc, out, err = _run_bridge(target)
                self.assertEqual(rc, 0, err)
                self.assertIn("(gadget_binary)", err)
                code_type, arr = _cgs1_arrays(out)
                self.assertEqual(code_type, bridge.YT_GENERIC_CODE_TYPE)
                self.assertEqual(len(arr["x_kpc"]), 1000)
                np.testing.assert_allclose(arr["vx_kms"], 35.0, rtol=1e-4)
                ds = yt.load(shard0)
                m_yt = ds.all_data()["Gas", "particle_mass"].to("Msun").d.sum()
                np.testing.assert_allclose(arr["mass_msun"].astype(np.float64).sum(), m_yt, rtol=1e-4)

    def test_native_h_p0_number_density_populates_x_hi(self):
        path = fx.write_ytdata_with_hi(os.path.join(self.tmp.name, "hi"), x_hi=0.25)
        rc, out, err = _run_bridge(path)
        self.assertEqual(rc, 0, err)
        _, arr = _cgs1_arrays(out)
        np.testing.assert_allclose(arr["x_hi"], 0.25, rtol=1e-5)

    def test_offline_tipsy_binary_loads_via_yt(self):
        path = fx.write_tipsy_binary(os.path.join(self.tmp.name, "tipsy"), box_kpc=80.0)
        rc, out, err = _run_bridge(path)
        self.assertEqual(rc, 0, err)
        self.assertIn("(tipsy)", err)
        code_type, arr = _cgs1_arrays(out)
        self.assertEqual(code_type, bridge.YT_GENERIC_CODE_TYPE)
        self.assertEqual(len(arr["x_kpc"]), 1000)
        np.testing.assert_allclose(arr["vx_kms"], 25.0, rtol=1e-4)

    def test_isolated_sph_run_is_centred_on_its_gas(self):
        # A galaxy far from the domain centre: a clump of 1/r^2 density at (23, -17, 31) kpc.
        # The view origin was yt's domain centre, 1 Mpc from the galaxy in the public TipsyGalaxy.
        path = fx.write_tipsy_binary(os.path.join(self.tmp.name, "tipsy_off"), box_kpc=80.0)
        clump = np.array([23.0, -17.0, 31.0])
        with open(path, "r+b") as f:
            head = f.read(32)
            rows = np.frombuffer(f.read(), dtype="<f4").reshape(1000, 12).copy()
            unit = np.random.default_rng(3).normal(size=(900, 3))
            r = np.linspace(0.05, 3.0, 900)[:, None]
            rows[:900, 1:4] = (clump + r * unit / np.linalg.norm(unit, axis=1)[:, None]) / 80.0
            rows[:900, 7] *= (100.0 / r[:, 0]) ** 2
            f.seek(0)
            f.write(head + rows.tobytes())
        with open(os.path.join(os.path.dirname(path), "galaxy.param"), "w", encoding="ascii") as f:
            f.write("dKpcUnit = 80.0\ndMsolUnit = 1e12\nbComove = 0\nbPeriodic = 0\n")
        import yt

        ds = yt.load(path)
        self.assertFalse(any(ds.periodicity))
        meta, arrays, _, _ = bridge.amr_cells_from_yt(ds, code_type=bridge.YT_GENERIC_CODE_TYPE, ptype="Gas")
        np.testing.assert_allclose(meta["center_kpc"], clump, atol=0.2)
        peak = int(np.argmax(arrays["nh_cm3"]))
        self.assertLess(max(abs(float(arrays[f"{ax}_kpc"][peak])) for ax in "xyz"), 0.3)
        # A region keeps that centre; around the domain centre it held one particle of the real galaxy.
        crop, _, _, stats = bridge.amr_cells_from_yt(
            ds, code_type=bridge.YT_GENERIC_CODE_TYPE, ptype="Gas", radius_kpc=5.0
        )
        self.assertEqual((crop["center_kpc"], stats["center_source"]), (meta["center_kpc"], "densest gas"))
        # A centre the user gives is kept.
        meta, _, _, _ = bridge.amr_cells_from_yt(
            ds, code_type=bridge.YT_GENERIC_CODE_TYPE, ptype="Gas", center_kpc=(1.0, 2.0, 3.0)
        )
        np.testing.assert_allclose(meta["center_kpc"], (1.0, 2.0, 3.0))

    def test_inspect_path_yt_backed_formats_accurate_and_no_fabricated_boxsize(self):
        flash_path = fx.write_flash_astro(os.path.join(self.tmp.name, "ins_flash"), box_kpc=80.0)
        amrex_path = fx.write_amrex_plotfile(os.path.join(self.tmp.name, "ins_amrex"), box_kpc=80.0)
        cholla_path = fx.write_cholla_hdf5(os.path.join(self.tmp.name, "ins_cholla"), box_kpc=80.0)
        ytdata_path = fx.write_ytdata_with_hi(os.path.join(self.tmp.name, "ins_ytdata"), box_kpc=80.0)
        gadget_path = fx.write_gadget_multi(os.path.join(self.tmp.name, "ins_gadget"), box_kpc=80.0)
        tipsy_path = fx.write_tipsy_binary(os.path.join(self.tmp.name, "ins_tipsy"), box_kpc=80.0)

        cases = [
            (flash_path, "FLASH", 8**3, "dens"),
            (amrex_path, "AMReX/BoxLib", 8**3, "density"),
            (cholla_path, "Cholla", 8**3, "density"),
            (ytdata_path, "ytdata", 8**3, "density"),
            (gadget_path, "Gadget-binary", 1000, None),
            (tipsy_path, "tipsy", None, None),
        ]
        for p, expected_code, expected_gas, expected_field in cases:
            with self.subTest(code=expected_code):
                info = bridge.inspect_path(p)
                self.assertEqual(info["sim_code"], expected_code)
                self.assertAlmostEqual(info["box_size_kpc"], 80.0, places=3)
                self.assertNotAlmostEqual(info["box_size_kpc"], 1000.0, places=1)
                if expected_gas is not None:
                    self.assertEqual(info["gas_count"], expected_gas)
                if expected_field is not None:
                    self.assertIn(expected_field, info["gas_fields"])


SAMPLES = {
    "Sedov_3d/sedov_hdf5_chk_0003": "flash_hdf5",
    "Gadget3-snap-format2/Gadget3-snap-format2": "gadget_binary",
    "TipsyGalaxy/galaxy.00300": "tipsy",
}


@unittest.skipIf(yt is None or not os.environ.get("YT_SAMPLE_DIR"), "set YT_SAMPLE_DIR to the yt sample data")
class YtSampleDataTest(unittest.TestCase):
    def test_samples_keep_every_cell_and_the_gas_mass(self):
        """Without a crop or budget, CGS1 holds every leaf cell or particle and yt's total gas mass."""
        for rel, dtype in SAMPLES.items():
            path = os.path.join(os.environ["YT_SAMPLE_DIR"], rel)
            if not os.path.exists(path):
                continue
            with self.subTest(rel):
                ds = yt.load(path)
                self.assertEqual(ds.dataset_type, dtype)
                ptype = (ds._sph_ptypes or (None,))[0] if hasattr(ds, "_sph_ptypes") else None
                field = ("gas", "mass") if ptype is None else (ptype, "particle_mass")
                m_yt = ds.all_data()[field].to("Msun").d
                rc, out, err = _run_bridge(path)
                self.assertEqual(rc, 0, err)
                code_type, arr = _cgs1_arrays(out)
                self.assertEqual(code_type, bridge.YT_GENERIC_CODE_TYPE)
                self.assertIn(f"({dtype})", err)
                self.assertEqual(len(arr["mass_msun"]), len(m_yt))
                if m_yt.min() > 1e-30:  # lab-unit tests (Sedov) underflow float32 Msun
                    np.testing.assert_allclose(arr["mass_msun"].astype(np.float64).sum(), m_yt.sum(), rtol=1e-4)


if __name__ == "__main__":
    unittest.main()
