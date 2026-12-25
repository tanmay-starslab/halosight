"""Tests for the RAMSES/Enzo yt path of hdf5_mmap_bridge.py.

Run: python3 -m pytest -q scripts/tests/test_amr_yt_bridge.py
"""

import io
import json
import os
import struct
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import hdf5_mmap_bridge as bridge  # noqa: E402


def _touch(path: str) -> None:
    with open(path, "wb") as f:
        f.write(b"x")


class FindAmrOutputTest(unittest.TestCase):
    def test_ramses_and_enzo_targets(self):
        with tempfile.TemporaryDirectory() as root:
            ram = os.path.join(root, "output_00080")
            os.mkdir(ram)
            info = os.path.join(ram, "info_00080.txt")
            _touch(info)
            _touch(os.path.join(ram, "amr_00080.out00001"))
            self.assertEqual(bridge._find_amr_output(ram), info)
            self.assertEqual(bridge._find_amr_output(info), info)

            enzo = os.path.join(root, "DD0046")
            os.mkdir(enzo)
            param = os.path.join(enzo, "DD0046")
            _touch(param)
            _touch(param + ".hierarchy")
            for target in (enzo, param, param + ".hierarchy"):
                self.assertEqual(bridge._find_amr_output(target), param)

            snap = os.path.join(root, "snap_099.hdf5")
            notes = os.path.join(root, "snapdir_099")
            os.mkdir(notes)
            _touch(os.path.join(notes, "info_notes.txt"))
            _touch(os.path.join(notes, "info_rt_00080.txt"))
            self.assertIsNone(bridge._find_amr_output(notes))
            _touch(snap)
            self.assertIsNone(bridge._find_amr_output(snap))

    def test_flat_enzo_run_opens_latest_output(self):
        with tempfile.TemporaryDirectory() as run:
            for name in ("DD0000", "DD0001", "DD0002", "RD0000", "RD0001"):
                _touch(os.path.join(run, name))
                _touch(os.path.join(run, name + ".hierarchy"))
            self.assertEqual(bridge._find_amr_output(run), os.path.join(run, "DD0002"))

        with tempfile.TemporaryDirectory() as wide:
            for name in ("DD9999", "DD10000"):
                _touch(os.path.join(wide, name))
                _touch(os.path.join(wide, name + ".hierarchy"))
            self.assertEqual(bridge._find_amr_output(wide), os.path.join(wide, "DD10000"))

        with tempfile.TemporaryDirectory() as timed:
            with open(os.path.join(timed, "DD0002"), "w", encoding="utf-8") as f:
                f.write("InitialTime = 1.5\n")
            _touch(os.path.join(timed, "DD0002.hierarchy"))
            with open(os.path.join(timed, "RD0005"), "w", encoding="utf-8") as f:
                f.write("InitialTime = 4.25\n")
            _touch(os.path.join(timed, "RD0005.hierarchy"))
            self.assertEqual(bridge._find_amr_output(timed), os.path.join(timed, "RD0005"))

    def test_main_dispatches_amr_targets_to_yt(self):
        with tempfile.TemporaryDirectory() as ram:
            info = os.path.join(ram, "info_00080.txt")
            _touch(info)
            argv = ["hdf5_mmap_bridge.py", ram, "--max-cells", "1000", "--radius", "50"]
            with mock.patch.object(sys, "argv", argv), mock.patch.object(
                bridge, "load_amr_via_yt", return_value=({}, {}, None, {})
            ) as load, mock.patch.object(bridge, "load_parttype0_multifile") as hdf5, mock.patch.object(
                bridge, "write_cgs1"
            ):
                self.assertEqual(bridge.main(), 0)
            hdf5.assert_not_called()
            load.assert_called_once()
            self.assertEqual(load.call_args.args, (info,))
            self.assertEqual(load.call_args.kwargs["max_cells"], 1000)
            self.assertEqual(load.call_args.kwargs["radius_kpc"], 50.0)

    def test_missing_yt_message(self):
        with mock.patch.dict(sys.modules, {"yt": None}):
            with self.assertRaisesRegex(RuntimeError, r"pip install yt"):
                bridge.load_amr_via_yt("/nonexistent/info_00001.txt")

    def test_amr_code_type_distinguishes_enzo_ramses_and_athenapp(self):
        class _FakeDs:
            dimensionality = 3
            geometry = "cartesian"
            index = None
            derived_field_list = [("gas", "density")]

            def __init__(self, dataset_type: str):
                self.dataset_type = dataset_type

        self.assertEqual(bridge._amr_code_type_from_yt_dataset(_FakeDs("enzo_packed_3d")), 10)
        self.assertEqual(bridge._amr_code_type_from_yt_dataset(_FakeDs("enzo")), 10)
        self.assertEqual(bridge._amr_code_type_from_yt_dataset(_FakeDs("ramses")), 6)
        self.assertEqual(bridge._amr_code_type_from_yt_dataset(_FakeDs("athena_pp")), 5)

        fake_yt = mock.MagicMock()
        fake_yt.__version__ = "4.4.0"
        fake_yt.load.return_value = _FakeDs("enzo_packed_3d")
        with mock.patch.dict(sys.modules, {"yt": fake_yt}), mock.patch.object(
            bridge, "amr_cells_from_yt", return_value=({"code_type": 10}, {}, None, {})
        ) as amr_fn:
            meta, _, _, _ = bridge.load_amr_via_yt("/tmp/DD0046/DD0046")
        amr_fn.assert_called_once()
        self.assertEqual(amr_fn.call_args.args[1], 10)
        self.assertEqual(meta["code_type"], 10)

    def test_detect_sim_code_identifies_enzo_grid_hdf5(self):
        self.assertEqual(bridge.detect_sim_code({"Grid00000001": {}}), ("Enzo", 10))
        self.assertEqual(bridge.detect_sim_code({"Grid00010000": {}}), ("Enzo", 10))
        self.assertEqual(bridge.detect_sim_code({"Grid12345678": {}}), ("Enzo", 10))
        self.assertNotEqual(bridge.detect_sim_code({"Grid": {}})[0], "Enzo")
        self.assertNotEqual(bridge.detect_sim_code({"GridData": {}})[0], "Enzo")
        self.assertNotEqual(bridge.detect_sim_code({"Grid0001_meta": {}})[0], "Enzo")
        class _FakeAthena(dict):  # .athdf root attributes (outputs/athena_hdf5.cpp)
            attrs = {k: 0 for k in bridge.ATHENA_ROOT_ATTRS}

        self.assertEqual(bridge.detect_sim_code(_FakeAthena(prim={})), ("Athena++", 5))
        self.assertNotEqual(bridge.detect_sim_code({"prim": {}})[0], "Athena++")
        fake_ramses = {"hydro": {}}
        self.assertEqual(bridge.detect_sim_code(fake_ramses), ("RAMSES", 6))


try:
    import numpy as np
    import yt
except ImportError:  # pragma: no cover - yt is optional
    yt = None


@unittest.skipIf(yt is None, "yt not installed")
class AmrCellsFromYtTest(unittest.TestCase):
    def _uniform_ds(self, nprocs=1):
        n = 8
        shape = (n, n, n)
        rho = 1e-26  # g/cm^3
        data = {
            "density": (np.full(shape, rho), "g/cm**3"),
            "temperature": (np.full(shape, 2e5), "K"),
            "metallicity": (np.full(shape, 0.5 * bridge.Z_SOLAR), "dimensionless"),
            "velocity_x": (np.full(shape, 120.0), "km/s"),
            "velocity_y": (np.zeros(shape), "km/s"),
            "velocity_z": (np.zeros(shape), "km/s"),
        }
        bbox = np.array([[0.0, 80.0], [0.0, 80.0], [0.0, 80.0]])
        return yt.load_uniform_grid(data, shape, length_unit="kpc", bbox=bbox, nprocs=nprocs), rho

    def test_units_and_conventions(self):
        ds, rho = self._uniform_ds()
        meta, arrays, stars, stats = bridge.amr_cells_from_yt(ds, code_type=6)
        self.assertIsNone(stars)
        self.assertEqual(meta["num_cells"], 512)
        self.assertEqual(meta["code_type"], 6)
        self.assertAlmostEqual(meta["box_size_kpc"], 80.0, places=4)
        self.assertEqual(meta["center_kpc"], (40.0, 40.0, 40.0))
        nh = rho * bridge.XH_DEFAULT / bridge.PROTON_MASS_G
        np.testing.assert_allclose(arrays["nh_cm3"], nh, rtol=1e-5)
        np.testing.assert_allclose(arrays["temp_k"], 2e5, rtol=1e-6)
        np.testing.assert_allclose(arrays["z_zsun"], 0.5, rtol=1e-5)
        np.testing.assert_allclose(arrays["vx_kms"], 120.0, rtol=1e-5)
        # 10 kpc cells: mass = rho * V, hsml = 2 * volume-equivalent radius
        dx_kpc = 10.0
        np.testing.assert_allclose(
            arrays["hsml_kpc"], 2.0 * (3.0 / (4.0 * np.pi)) ** (1.0 / 3.0) * dx_kpc, rtol=1e-5
        )
        kpc_cm = 3.0856775814913673e21
        msun_g = 1.988409870698051e33
        np.testing.assert_allclose(
            arrays["mass_msun"], rho * (dx_kpc * kpc_cm) ** 3 / msun_g, rtol=1e-4
        )
        # Coordinates are recentred on the domain centre.
        self.assertLess(float(np.max(np.abs(arrays["x_kpc"]))), 40.0)
        self.assertEqual(stats["cells_loaded"], 512)
        self.assertFalse(stats["strided_by_budget"])

    def test_sphere_crop_stride_and_cgs1_roundtrip(self):
        ds, _ = self._uniform_ds()
        meta, arrays, _, stats = bridge.amr_cells_from_yt(
            ds, code_type=10, max_cells=50, center_kpc=(40.0, 40.0, 40.0), radius_kpc=25.0
        )
        self.assertTrue(stats["cropped_by_radius"])
        self.assertTrue(stats["strided_by_budget"])
        self.assertLessEqual(meta["num_cells"], 50)
        self.assertEqual(meta["code_type"], 10)
        r = np.sqrt(arrays["x_kpc"] ** 2 + arrays["y_kpc"] ** 2 + arrays["z_kpc"] ** 2)
        self.assertLessEqual(float(r.max()), 25.0 + 1e-3)

        buf = io.BytesIO()
        bridge.write_cgs1(buf, meta, arrays)
        unpacked = struct.unpack_from("<4sIQddddddII", buf.getvalue())
        magic, n, code_type = unpacked[0], unpacked[2], unpacked[9]
        self.assertEqual((magic, n, code_type), (b"CGS1", meta["num_cells"], 10))

    def test_field_data_not_retained(self):
        """Peak RAM must follow --max-cells: no full-resolution field may stay cached on the region."""
        ds, _ = self._uniform_ds()
        regions = []
        all_data = ds.all_data

        def capture():
            regions.append(all_data())
            return regions[-1]

        with mock.patch.object(ds, "all_data", capture):
            meta, _, _, stats = bridge.amr_cells_from_yt(ds, code_type=6, max_cells=64)
        self.assertEqual(stats["raw_cells_scanned"], 512)
        self.assertEqual(meta["num_cells"], 64)
        self.assertEqual(len(regions[0].field_data), 0)

    def test_radius_and_bbox_intersect(self):
        ds, _ = self._uniform_ds()
        meta, arrays, _, _ = bridge.amr_cells_from_yt(
            ds, code_type=6, center_kpc=(40.0, 40.0, 40.0), radius_kpc=25.0,
            bbox=(40.0, 0.0, 0.0, 80.0, 80.0, 80.0),
        )
        self.assertGreater(meta["num_cells"], 0)
        self.assertGreaterEqual(float(arrays["x_kpc"].min()), 0.0)  # only the x > 40 half of the sphere

    def test_stride_is_global_across_chunks(self):
        ds, _ = self._uniform_ds(nprocs=8)  # 8 grids of 64 cells, read as separate io chunks
        meta, _, _, _ = bridge.amr_cells_from_yt(ds, code_type=6, max_cells=50)
        # step = ceil(512 / 50) = 11 -> ceil(512 / 11) = 47 cells; a per-chunk restart gives 48.
        self.assertEqual(meta["num_cells"], 47)

    def test_multilevel_reads_leaf_cells_only(self):
        """Parent cells under a refined patch must not be counted twice."""
        rho = 1e-26
        n = 8

        def fields(shape):
            return {
                "density": (np.full(shape, rho), "g/cm**3"),
                "temperature": (np.full(shape, 2e5), "K"),
                "metallicity": (np.full(shape, 0.5 * bridge.Z_SOLAR), "dimensionless"),
                "velocity_x": (np.zeros(shape), "km/s"),
                "velocity_y": (np.zeros(shape), "km/s"),
                "velocity_z": (np.zeros(shape), "km/s"),
            }

        grids = [
            dict(left_edge=[0.0] * 3, right_edge=[80.0] * 3, level=0, dimensions=[n] * 3, **fields((n,) * 3)),
            # Refines the [0, 40]^3 octant: 64 root cells become 512 cells of 5 kpc.
            dict(left_edge=[0.0] * 3, right_edge=[40.0] * 3, level=1, dimensions=[n] * 3, **fields((n,) * 3)),
        ]
        bbox = np.array([[0.0, 80.0]] * 3)
        ds = yt.load_amr_grids(grids, [n] * 3, length_unit="kpc", bbox=bbox)
        meta, arrays, _, _ = bridge.amr_cells_from_yt(ds, code_type=6)
        self.assertEqual(meta["num_cells"], n**3 - 64 + n**3)
        kpc_cm = 3.0856775814913673e21
        msun_g = 1.988409870698051e33
        np.testing.assert_allclose(
            float(np.sum(arrays["mass_msun"], dtype=np.float64)), rho * (80.0 * kpc_cm) ** 3 / msun_g, rtol=1e-4
        )
        # The record gives back every cell's faces: whole numbers of its own side from the origin.
        rec = meta["gas_kernel"]
        self.assertEqual((rec["kernel"], rec["radius"]), ("cube", "cell_sphere"))
        side = arrays["hsml_kpc"] / bridge.SPHERE_DIAMETER_PER_SIDE
        self.assertEqual(sorted(set(np.round(side, 4))), [5.0, 10.0])
        at = rec["lattice"]["at"]
        self.assertAlmostEqual(at["unit_kpc"], 10.0)
        k = (arrays["x_kpc"] - at["origin_kpc"][0]) / side - 0.5
        np.testing.assert_allclose(k, np.rint(k), atol=1e-4)
        self.assertNotIn("sampling_factor", rec)
        # A crop about a point that is not a whole number of cells from the domain corner.
        crop, cut, _, _ = bridge.amr_cells_from_yt(ds, code_type=6, center_kpc=(33.3, 41.7, 38.1), radius_kpc=30.0)
        for ax, lo in zip("xyz", crop["gas_kernel"]["lattice"]["at"]["origin_kpc"]):
            k = (cut[f"{ax}_kpc"] - lo) / (cut["hsml_kpc"] / bridge.SPHERE_DIAMETER_PER_SIDE) - 0.5
            np.testing.assert_allclose(k, np.rint(k), atol=1e-4)
        strided = bridge.amr_cells_from_yt(ds, code_type=6, max_cells=100)[0]["gas_kernel"]
        self.assertGreater(strided["sampling_factor"], 1.0)

    def test_cells_that_are_not_known_cubes_say_why(self):
        shape = (8, 8, 8)
        data = {"density": (np.full(shape, 1e-26), "g/cm**3"), "temperature": (np.full(shape, 2e5), "K")}
        for side, word in ((40.0, "differ"), (80.0, None), (4e-3, "floor")):
            bbox = np.array([[0.0, 80.0 if word != "floor" else side], [0.0, 80.0 if word != "floor" else side], [0.0, side]])
            ds = yt.load_uniform_grid(data, shape, length_unit="kpc", bbox=bbox)
            rec = bridge.amr_cells_from_yt(ds, code_type=11)[0]["gas_kernel"]
            self.assertEqual(rec["radius"], "unknown" if word else "cell_sphere")
            self.assertIn(word or "yt", rec["source"])

    def test_cgs1_periodic_flag_propagation(self):
        ds, _ = self._uniform_ds()
        meta, arrays, _, _ = bridge.amr_cells_from_yt(ds, code_type=6)
        self.assertTrue(meta["periodic"])
        buf = io.BytesIO()
        bridge.write_cgs1(buf, meta, arrays)
        flags = struct.unpack_from("<4sIQddddddII", buf.getvalue())[10]
        self.assertTrue(flags & bridge.CGS1_FLAG_PERIODIC)

        # Cropped or non-periodic datasets must not advertise CGS1_FLAG_PERIODIC
        meta_crop, _, _, _ = bridge.amr_cells_from_yt(
            ds, code_type=6, center_kpc=(40.0, 40.0, 40.0), radius_kpc=25.0
        )
        self.assertFalse(meta_crop["periodic"])
        n = 8
        ds_nonper = yt.load_uniform_grid(
            {"density": (np.full((n, n, n), 1e-26), "g/cm**3"), "temperature": (np.full((n, n, n), 2e5), "K")},
            (n, n, n),
            length_unit="kpc",
            bbox=np.array([[0.0, 80.0]] * 3),
            periodicity=(False, False, False),
        )
        meta_np, arrays_np, _, _ = bridge.amr_cells_from_yt(ds_nonper, code_type=6)
        self.assertFalse(meta_np["periodic"])
        buf_np = io.BytesIO()
        bridge.write_cgs1(buf_np, meta_np, arrays_np)
        flags_np = struct.unpack_from("<4sIQddddddII", buf_np.getvalue())[10]
        self.assertFalse(flags_np & bridge.CGS1_FLAG_PERIODIC)

    def test_cgs1_cosmology_propagation_from_yt(self):
        ds, _ = self._uniform_ds()
        # Non-cosmological dataset must not emit CGS1_FLAG_COSMOLOGY or stats cosmology
        meta_nc, arrays_nc, _, stats_nc = bridge.amr_cells_from_yt(ds, code_type=6)
        self.assertNotIn("cosmology", meta_nc)
        self.assertNotIn("hubble", stats_nc)
        buf_nc = io.BytesIO()
        bridge.write_cgs1(buf_nc, meta_nc, arrays_nc)
        flags_nc = struct.unpack_from("<4sIQddddddII", buf_nc.getvalue())[10]
        self.assertFalse(flags_nc & bridge.CGS1_FLAG_COSMOLOGY)

        # Cosmological dataset (e.g. TNG/Planck 2015) must propagate cosmology to both
        # CGS1 v4 trailer (CGS1_FLAG_COSMOLOGY) and CGS_STREAM_STATS
        ds.cosmological_simulation = 1
        ds.hubble_constant = 0.6774
        ds.omega_matter = 0.3089
        ds.omega_lambda = 0.6911
        meta_c, arrays_c, _, stats_c = bridge.amr_cells_from_yt(ds, code_type=6)
        self.assertIn("cosmology", meta_c)
        self.assertAlmostEqual(meta_c["cosmology"][0], 67.74, places=4)
        self.assertAlmostEqual(meta_c["cosmology"][1], 0.3089, places=6)
        self.assertAlmostEqual(meta_c["cosmology"][2], 0.6911, places=6)
        self.assertTrue(stats_c["comoving"])
        self.assertAlmostEqual(stats_c["hubble"], 0.6774, places=6)
        self.assertAlmostEqual(stats_c["omega_m"], 0.3089, places=6)
        self.assertAlmostEqual(stats_c["omega_lambda"], 0.6911, places=6)

        buf_c = io.BytesIO()
        bridge.write_cgs1(buf_c, meta_c, arrays_c)
        raw = buf_c.getvalue()
        raw = raw[: -4 - len(json.dumps(meta_c["gas_kernel"]))]  # the cell record comes last
        flags_c = struct.unpack_from("<4sIQddddddII", raw)[10]
        self.assertTrue(flags_c & bridge.CGS1_FLAG_COSMOLOGY)
        after_cosmo = (
            (24 if (flags_c & bridge.CGS1_FLAG_VSYS) else 0)
            + (72 if (flags_c & bridge.CGS1_FLAG_FILE_BASIS) else 0)
            + (24 if (flags_c & bridge.CGS1_FLAG_PERIODIC_ORIGIN) else 0)
            + (8 if (flags_c & bridge.CGS1_FLAG_CROP_RADIUS) else 0)
        )
        h0, om, ol = struct.unpack_from("<3d", raw, len(raw) - after_cosmo - 24)
        self.assertAlmostEqual(h0, 67.74, places=4)
        self.assertAlmostEqual(om, 0.3089, places=6)
        self.assertAlmostEqual(ol, 0.6911, places=6)

    def test_a_cosmological_box_and_its_crops_share_the_densest_gas_as_centre(self):
        rho = np.full((8, 8, 8), 1e-29)
        rho[1, 6, 2] = 1e-25  # cell centre (15, 65, 25) kpc
        ds = yt.load_uniform_grid(
            {"density": (rho, "g/cm**3"), "temperature": (np.full(rho.shape, 2e5), "K")},
            rho.shape, length_unit="kpc", bbox=np.array([[0.0, 80.0]] * 3),
        )
        ds.cosmological_simulation = 1
        for crop in ({}, {"radius_kpc": 20.0}, {"radius_kpc": 30.0}):
            meta, arrays, _, stats = bridge.amr_cells_from_yt(ds, code_type=6, **crop)
            self.assertEqual(stats["center_source"], "densest gas")
            np.testing.assert_allclose(meta["center_kpc"], (15.0, 65.0, 25.0), atol=1e-6)
            peak = int(np.argmax(arrays["nh_cm3"]))
            self.assertLess(abs(arrays["x_kpc"][peak]) + abs(arrays["y_kpc"][peak]) + abs(arrays["z_kpc"][peak]), 1e-3)

    def test_a_cosmological_box_reports_a_halo_radius_or_says_it_has_none(self):
        rho = np.full((32, 32, 32), 1e-33)
        for peak in (1e-27, 1e-33):
            rho[5, 20, 11] = peak  # one 100 kpc cell holds the whole halo
            ds = yt.load_uniform_grid(
                {"density": (rho, "g/cm**3"), "temperature": (np.full(rho.shape, 2e5), "K")},
                rho.shape, length_unit="kpc", bbox=np.array([[0.0, 3200.0]] * 3),
            )
            ds.cosmological_simulation, ds.current_redshift = 1, 0.0
            ds.hubble_constant, ds.omega_matter, ds.omega_lambda = 0.7, 0.3, 0.7
            meta, _, _, stats = bridge.amr_cells_from_yt(ds, code_type=6)
            says_none = bridge.NO_HALO_WARNING in stats["unit_warnings"]
            if peak == 1e-27:
                # M / 0.157 inside R at 200 rho_crit(h = 0.7) = 200 * 136 Msun / kpc^3.
                mass = 1e-27 * (100 * 3.0857e21) ** 3 / 1.989e33 / 0.157
                self.assertAlmostEqual(meta["rvir_kpc"], (3 * mass / (4 * np.pi * 200 * 136.0)) ** (1 / 3), delta=5.0)
            self.assertEqual(says_none, peak != 1e-27)

    def test_periodic_wrapped_and_negative_bbox_queries(self):
        ds, _ = self._uniform_ds()
        # 1. Wrapped periodic bbox: xmin > xmax -> [70, 80] U [0, 10] => 2 * 8 * 8 = 128 cells
        meta_w, arr_w, _, stats_w = bridge.amr_cells_from_yt(
            ds, code_type=6, bbox=(70.0, 0.0, 0.0, 10.0, 80.0, 80.0)
        )
        self.assertEqual(meta_w["num_cells"], 128)
        self.assertEqual(meta_w["center_kpc"], (0.0, 40.0, 40.0))
        self.assertAlmostEqual(float(np.max(np.abs(arr_w["x_kpc"]))), 5.0, places=5)
        self.assertTrue(stats_w["cropped_by_radius"])

        # 2. Negative periodic bbox crossing 0 -> [-10, 10] => [70, 80] U [0, 10] => 128 cells
        meta_neg, arr_neg, _, _ = bridge.amr_cells_from_yt(
            ds, code_type=6, bbox=(-10.0, 0.0, 0.0, 10.0, 80.0, 80.0)
        )
        self.assertEqual(meta_neg["num_cells"], 128)
        self.assertEqual(meta_neg["center_kpc"], (0.0, 40.0, 40.0))
        self.assertAlmostEqual(float(np.max(np.abs(arr_neg["x_kpc"]))), 5.0, places=5)

        # 3. Non-periodic inverted bbox must raise ValueError
        n = 8
        ds_nonper = yt.load_uniform_grid(
            {"density": (np.full((n, n, n), 1e-26), "g/cm**3")},
            (n, n, n),
            length_unit="kpc",
            bbox=np.array([[0.0, 80.0]] * 3),
            periodicity=(False, False, False),
        )
        with self.assertRaises(ValueError):
            bridge.amr_cells_from_yt(
                ds_nonper, code_type=6, bbox=(70.0, 0.0, 0.0, 10.0, 80.0, 80.0)
            )

    def test_nan_coords_guard_and_stride_stats(self):
        n = 8
        shape = (n, n, n)
        data = {
            "density": (np.full(shape, 1e-26), "g/cm**3"),
            "x": (np.full(shape, np.nan), "kpc"),
            "temperature": (np.full(shape, 2e5), "K"),
        }
        ds_nan = yt.load_uniform_grid(
            data, shape, length_unit="kpc", bbox=np.array([[0.0, 80.0]] * 3)
        )
        meta_nan, _, _, _ = bridge.amr_cells_from_yt(ds_nan, code_type=6)
        self.assertTrue(np.isfinite(meta_nan["rvir_kpc"]))

        ds, _ = self._uniform_ds(nprocs=8)
        meta, _, _, stats = bridge.amr_cells_from_yt(ds, code_type=6, max_cells=50)
        self.assertEqual(stats["sampling"], "stride")
        self.assertIsNotNone(stats["stride_factor"])
        self.assertGreater(stats["stride_factor"], 1.0)
        self.assertTrue(
            any("stride_factor=" in w for w in stats["unit_warnings"]),
            stats["unit_warnings"],
        )
        # Unstrided run emits sampling="full" and stride_factor=None
        _, _, _, stats_full = bridge.amr_cells_from_yt(ds, code_type=6)
        self.assertEqual(stats_full["sampling"], "full")
        self.assertIsNone(stats_full["stride_factor"])

    def test_stride_conserves_mass_and_the_local_frame_is_marked(self):
        ds, _ = self._uniform_ds(nprocs=8)
        meta_full, full, _, stats_full = bridge.amr_cells_from_yt(ds, code_type=6)
        meta, sub, _, stats = bridge.amr_cells_from_yt(ds, code_type=6, max_cells=50)
        self.assertFalse(stats_full["extensive_rescaled"])
        self.assertTrue(stats["extensive_rescaled"])
        self.assertAlmostEqual(stats["stride_factor"], 512 / meta["num_cells"])
        # Equal cells: the scaled subset has the full mass (it had 1/stride of it).
        np.testing.assert_allclose(
            sub["mass_msun"].sum(dtype=np.float64), full["mass_msun"].sum(dtype=np.float64), rtol=1e-5
        )
        np.testing.assert_allclose(sub["hsml_kpc"], full["hsml_kpc"][: meta["num_cells"]], rtol=1e-6)
        np.testing.assert_allclose(sub["nh_cm3"], full["nh_cm3"][: meta["num_cells"]], rtol=1e-6)
        # Cells are recentred on the origin and keep the file axes; center_kpc stays a box coordinate.
        for m in (meta_full, meta):
            self.assertEqual(m["file_to_local_basis"], ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)))
            np.testing.assert_allclose(m["center_kpc"], (40.0, 40.0, 40.0))

    def test_subkpc_ism_box_and_invalid_radius_or_bbox_validation(self):
        n = 8
        shape = (n, n, n)
        data = {
            "density": (np.full(shape, 1e-24), "g/cm**3"),
            "temperature": (np.full(shape, 100.0), "K"),
        }
        ds = yt.load_uniform_grid(
            data, shape, length_unit="kpc", bbox=np.array([[0.0, 0.06]] * 3)
        )
        meta, *_ = bridge.amr_cells_from_yt(ds, code_type=5)
        self.assertAlmostEqual(meta["box_size_kpc"], 0.06, places=5)
        self.assertAlmostEqual(meta["view_extent_kpc"], 0.06, places=5)
        self.assertGreater(meta["rvir_kpc"], 0.0)
        self.assertLess(meta["rvir_kpc"], 0.06)

        meta_r, *_ = bridge.amr_cells_from_yt(
            ds, code_type=5, center_kpc=(0.03, 0.03, 0.03), radius_kpc=0.02
        )
        self.assertAlmostEqual(meta_r["view_extent_kpc"], 0.04, places=5)
        self.assertLessEqual(meta_r["rvir_kpc"], 0.02 + 1e-9)

        meta_b, *_ = bridge.amr_cells_from_yt(
            ds, code_type=5, bbox=(0.01, 0.01, 0.01, 0.04, 0.04, 0.04)
        )
        self.assertAlmostEqual(meta_b["view_extent_kpc"], 0.03, places=5)
        self.assertLessEqual(meta_b["rvir_kpc"], 0.015 + 1e-9)

        for bad_r in (0.0, -0.05, float("nan"), float("inf")):
            with self.assertRaisesRegex(ValueError, "radius_kpc"):
                bridge.amr_cells_from_yt(ds, code_type=5, radius_kpc=bad_r)
        with self.assertRaisesRegex(ValueError, "extent must be finite and positive"):
            bridge.amr_cells_from_yt(ds, code_type=5, bbox=(0.02, 0.02, 0.02, 0.02, 0.02, 0.02))
        with self.assertRaisesRegex(ValueError, "center_kpc"):
            bridge.amr_cells_from_yt(ds, code_type=5, center_kpc=(float("nan"), 0.0, 0.0))

    def test_periodic_flag_and_native_ramses_mhd_via_yt(self):
        # 1. Full-box periodic yt dataset sets meta["periodic"] == True -> CGS1_FLAG_PERIODIC;
        # cropped loads clear meta["periodic"].
        ds_u, _ = self._uniform_ds()
        meta_full, arrays_full, _, _ = bridge.amr_cells_from_yt(ds_u, code_type=6)
        self.assertTrue(meta_full["periodic"])
        buf = io.BytesIO()
        bridge.write_cgs1(buf, meta_full, arrays_full)
        flags = struct.unpack_from("<4sIQddddddII", buf.getvalue())[10]
        self.assertTrue(flags & bridge.CGS1_FLAG_PERIODIC)

        meta_crop, _, _, _ = bridge.amr_cells_from_yt(
            ds_u, code_type=6, center_kpc=(40.0, 40.0, 40.0), radius_kpc=25.0
        )
        self.assertFalse(meta_crop["periodic"])

        # 2. Native RAMSES output_00001/ with MHD B-fields opened end-to-end via yt.load
        import yt_formats_fixture as fx

        with tempfile.TemporaryDirectory() as root:
            info_path = fx.write_ramses_output(root, box_kpc=80.0, levelmin=3, mhd=True)
            meta, arrays, stars, stats = bridge.load_amr_via_yt(info_path)
            self.assertIsNone(stars)
            self.assertEqual(meta["code_type"], 6)
            self.assertEqual(meta["num_cells"], 512)
            self.assertTrue(meta["periodic"])
            self.assertIn("ramses", stats["reader"])
            self.assertIn("bx_ug", arrays)
            self.assertIn("by_ug", arrays)
            self.assertIn("bz_ug", arrays)
            np.testing.assert_allclose(arrays["bx_ug"], 3.5, rtol=1e-4)
            np.testing.assert_allclose(arrays["by_ug"], -7.0, rtol=1e-4)
            np.testing.assert_allclose(arrays["bz_ug"], 1.75, rtol=1e-4)


@unittest.skipIf(yt is None, "yt not installed")
class RamsesBinaryYtLoadE2ETest(unittest.TestCase):
    def test_real_ramses_binary_output_loads_via_yt_and_inspects(self):
        import yt_formats_fixture as fx

        with tempfile.TemporaryDirectory() as root:
            info_path = fx.write_ramses_binary(root, box_kpc=80.0)
            out_dir = os.path.dirname(info_path)

            for target in (out_dir, info_path):
                self.assertEqual(bridge._find_amr_output(target), info_path)
                info = bridge.inspect_path(target)
                self.assertEqual(info["sim_code"], "RAMSES")
                self.assertEqual(info["code_type_id"], 6)
                self.assertAlmostEqual(info["box_size_kpc"], 80.0, places=4)
                self.assertIn("Density", info["gas_fields"])

                meta, arrays, stars, stats = bridge.load_amr_via_yt(info_path)
                self.assertIsNone(stars)
                self.assertEqual(meta["code_type"], 6)
                self.assertEqual(meta["num_cells"], 8)
                self.assertTrue(meta["periodic"])
                self.assertAlmostEqual(meta["box_size_kpc"], 80.0, places=4)
                self.assertIn("(ramses)", stats["reader"])
                np.testing.assert_allclose(arrays["vx_kms"], 30.0, rtol=1e-4)


@unittest.skipIf(yt is None, "yt not installed")
class EnzoYtLoadE2ETest(unittest.TestCase):
    def test_real_enzo_dd_directory_loads_via_yt_and_inspects_grid_hdf5(self):
        import h5py
        import yt_formats_fixture as fx

        with tempfile.TemporaryDirectory() as root:
            param = fx.write_enzo_amr(root, box_kpc=80.0, n=8)
            dd_dir = os.path.dirname(param)
            cpu_file = param + ".cpu0000"

            # 1. yt.load path through load_amr_via_yt (for DDxxxx dir, param file, and .hierarchy)
            for target in (dd_dir, param, param + ".hierarchy"):
                resolved = bridge._find_amr_output(target)
                self.assertEqual(resolved, param)
                meta, arrays, stars, stats = bridge.load_amr_via_yt(resolved)
                self.assertIsNone(stars)
                self.assertEqual(meta["code_type"], 10)
                self.assertEqual(meta["num_cells"], 512)
                self.assertAlmostEqual(meta["box_size_kpc"], 80.0, places=4)
                self.assertTrue(stats["reader"].startswith("yt "), stats["reader"])
                self.assertIn("(enzo_packed_3d)", stats["reader"])
                expected_nh = np.linspace(0.6e-26, 1.8e-26, 8) * bridge.XH_DEFAULT / bridge.PROTON_MASS_G
                self.assertAlmostEqual(float(arrays["nh_cm3"].min()), float(expected_nh[0]), places=5)
                self.assertAlmostEqual(float(arrays["nh_cm3"].max()), float(expected_nh[-1]), places=5)
                kpc_cm = 3.0856775814913673e21
                msun_g = 1.988409870698051e33
                total_mass_msun = float(np.sum(arrays["mass_msun"], dtype=np.float64))
                expected_mass = float(np.mean(np.linspace(0.6e-26, 1.8e-26, 8))) * (80.0 * kpc_cm) ** 3 / msun_g
                self.assertAlmostEqual(total_mass_msun / expected_mass, 1.0, places=4)

            # 2. Standalone Enzo Grid HDF5 inspection must report Enzo fields/cells without Gadget defaults
            standalone_h5 = os.path.join(root, "enzo_grid.hdf5")
            with h5py.File(cpu_file, "r") as src, h5py.File(standalone_h5, "w") as dst:
                src.copy("Grid00000001", dst)
            info = bridge.inspect_path(standalone_h5)
            self.assertEqual(info["sim_code"], "Enzo")
            self.assertEqual(info["code_type_id"], 10)
            self.assertEqual(info["gas_count"], 512)
            self.assertIsNone(info["box_size_kpc"])
            self.assertIsNone(info["redshift"])
            self.assertIsNone(info["hubble"])
            self.assertIn("Density", info["gas_fields"])
            self.assertIn("Temperature", info["gas_fields"])
            self.assertEqual(info["part_counts"], {})


if __name__ == "__main__":
    unittest.main()
