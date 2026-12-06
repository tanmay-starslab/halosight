import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

WORKER = Path(__file__).resolve().parents[1] / "upstream_mcmc_sim_worker.py"


class TestUpstreamMcmcSimWorker(unittest.TestCase):
    def _run(self, mode: str, toolkit: str, payload: dict | None = None) -> dict:
        proc = subprocess.run(
            [sys.executable, str(WORKER), "--mode", mode, "--toolkit", toolkit],
            input=json.dumps(payload or {}),
            text=True,
            capture_output=True,
            timeout=20,
            check=True,
        )
        return json.loads(proc.stdout)

    def test_probe_all_five_toolkits(self) -> None:
        expected_groups = {
            "emcee-dynesty": "cgm",
            "galfit": "sed",
            "eazy-sextractor": "sed",
            "swift": "cgm",
            "enzo-grackle": "cgm",
        }
        for tk, grp in expected_groups.items():
            res = self._run("probe", tk)
            self.assertEqual(res["toolkit"], tk)
            self.assertEqual(res["env_group"], grp)
            self.assertIsInstance(res["packages"], list)
            self.assertIn("upstream_available", res)

    def test_inspect_csv_fits_and_hdf5(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)

            csv_p = td_path / "rv.csv"
            csv_p.write_text("x,y,yerr\n1.0,2.0,0.1\n2.0,4.1,0.1\n3.0,5.9,0.2\n", encoding="utf-8")
            csv_res = self._run("inspect", "emcee-dynesty", {"file_path": str(csv_p), "filename": "rv.csv"})
            self.assertEqual(csv_res["format"], "csv")
            self.assertEqual(csv_res["row_count"], 3)
            self.assertEqual(csv_res["columns"], ["x", "y", "yerr"])

            fits_p = td_path / "gal.fits"
            hdr = (
                f"{'SIMPLE  =                    T / standard FITS':<80}"
                f"{'BITPIX  =                    8 / byte':<80}"
                f"{'NAXIS   =                    2 / 2D':<80}"
                f"{'NAXIS1  =                   32 / width':<80}"
                f"{'NAXIS2  =                   32 / height':<80}"
                f"{'END':<80}"
            ).encode("ascii")
            fits_p.write_bytes(hdr + b" " * (2880 - len(hdr)) + b"\x00" * 2880)
            fits_res = self._run("inspect", "galfit", {"file_path": str(fits_p), "filename": "gal.fits"})
            self.assertEqual(fits_res["format"], "fits")
            self.assertEqual(fits_res["header_cards"].get("NAXIS1"), "32")

            h5_p = td_path / "snap.hdf5"
            h5_p.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 64)
            h5_res = self._run("inspect", "swift", {"file_path": str(h5_p), "filename": "snap.hdf5"})
            self.assertEqual(h5_res["format"], "hdf5")

    def test_honest_run_provenance_without_fake_upstream(self) -> None:
        for tk in ("emcee-dynesty", "galfit", "eazy-sextractor", "swift", "enzo-grackle"):
            res = self._run("run", tk, {"params": {}})
            self.assertIn(res["engine_mode"], ("upstream", "analytical_preview"))
            if not res["upstream_available"]:
                self.assertEqual(res["engine_mode"], "analytical_preview")
                self.assertIsNone(res["result"])

    def test_eazy_sextractor_fits_passes_rms_deblend_and_kron_params(self) -> None:
        """Verify run_eazy_sextractor forwards 2D bkg.rms(), deblend_cont, and kron_k to sep."""
        import importlib.util
        import types
        from unittest import mock

        spec = importlib.util.spec_from_file_location("upstream_mcmc_sim_worker", str(WORKER))
        assert spec is not None and spec.loader is not None
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)

        import numpy as np

        recorded: dict[str, object] = {}

        class FakeBackground:
            def __init__(self, img, bw=32, bh=32, fw=3, fh=3):
                recorded["bg_kwargs"] = {"bw": bw, "bh": bh, "fw": fw, "fh": fh}
                self._img = img
                self.globalback = 10.0
                self.globalrms = 1.5

            def rms(self):
                arr = np.full(self._img.shape, 1.5, dtype=np.float64)
                recorded["rms_2d"] = arr
                return arr

            def __rsub__(self, other):
                return other - self.globalback

        fake_sep = types.ModuleType("sep")
        fake_sep.Background = FakeBackground

        def fake_extract(data_sub, thresh, err=None, minarea=5, deblend_cont=0.005, segmentation_map=False):
            recorded["extract_kwargs"] = {
                "thresh": thresh,
                "err_ndim": getattr(err, "ndim", 0),
                "minarea": minarea,
                "deblend_cont": deblend_cont,
                "segmentation_map": segmentation_map,
            }
            dt = np.dtype([
                ("x", "f8"),
                ("y", "f8"),
                ("a", "f8"),
                ("b", "f8"),
                ("theta", "f8"),
                ("flux", "f8"),
                ("peak", "f8"),
                ("flag", "i4"),
            ])
            objs = np.array([(16.0, 16.0, 2.5, 1.8, 0.3, 420.0, 45.0, 0)], dtype=dt)
            seg = np.zeros(data_sub.shape, dtype=np.int32)
            return (objs, seg) if segmentation_map else objs

        def fake_kron_radius(data_sub, x, y, a, b, theta, r):
            recorded["kron_r"] = r
            return np.array([2.2]), np.array([0], dtype=np.int32)

        def fake_sum_ellipse(data_sub, x, y, a, b, theta, r, subpix=5, err=None, gain=1.0):
            recorded["sum_ellipse_r"] = float(r[0])
            recorded["sum_ellipse_err_ndim"] = getattr(err, "ndim", 0)
            return np.array([455.0]), np.array([12.5]), np.array([0], dtype=np.int32)

        def fake_flux_radius(data_sub, x, y, rmax, frac, normflux=None, subpix=5):
            recorded["flux_radius_normflux"] = float(normflux[0])
            return np.array([2.9]), np.array([0], dtype=np.int32)

        fake_sep.extract = fake_extract
        fake_sep.kron_radius = fake_kron_radius
        fake_sep.sum_ellipse = fake_sum_ellipse
        fake_sep.flux_radius = fake_flux_radius

        class FakeHDU:
            def __init__(self, data):
                self.data = data

        class FakeHDUList(list):
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        fake_fits = types.ModuleType("astropy.io.fits")
        fake_fits.open = lambda path, memmap=False: FakeHDUList([FakeHDU(np.full((32, 32), 12.0, dtype=np.float64))])
        fake_io = types.ModuleType("astropy.io")
        fake_io.fits = fake_fits
        fake_astropy = types.ModuleType("astropy")
        fake_astropy.io = fake_io

        fake_probe = {
            "toolkit": "eazy-sextractor",
            "env_group": "sed",
            "packages": [
                {"name": "eazy", "installed": False, "version": None},
                {"name": "sep", "installed": True, "version": "1.4.1"},
                {"name": "astropy", "installed": True, "version": "6.1.0"},
            ],
            "upstream_available": True,
        }

        with tempfile.TemporaryDirectory() as td:
            fits_p = Path(td) / "field.fits"
            fits_p.write_bytes(b"FAKEFITS")
            with mock.patch.object(worker, "probe_toolkit", return_value=fake_probe):
                with mock.patch.dict(
                    sys.modules,
                    {"sep": fake_sep, "astropy": fake_astropy, "astropy.io": fake_io, "astropy.io.fits": fake_fits},
                ):
                    out = worker.run_eazy_sextractor(
                        fits_p,
                        "field.fits",
                        {
                            "detect_thresh": 3.0,
                            "min_area": 6,
                            "back_size": 16,
                            "deblend_mincont": 0.02,
                            "kron_k": 3.0,
                        },
                    )

        self.assertEqual(out["engine_mode"], "upstream")
        self.assertEqual(recorded["extract_kwargs"]["err_ndim"], 2)
        self.assertAlmostEqual(recorded["extract_kwargs"]["deblend_cont"], 0.02)
        self.assertEqual(recorded["extract_kwargs"]["minarea"], 6)
        self.assertAlmostEqual(recorded["sum_ellipse_r"], 3.0 * 2.2)
        self.assertEqual(recorded["sum_ellipse_err_ndim"], 2)
        self.assertAlmostEqual(recorded["flux_radius_normflux"], 455.0)
        res = out["result"]
        self.assertEqual(res["mode"], "sep_extract")
        self.assertEqual(res["n_sources"], 1)
        src = res["sources"][0]
        self.assertAlmostEqual(src["flux_auto"], 455.0)
        self.assertAlmostEqual(src["fluxerr_auto"], 12.5)
        self.assertAlmostEqual(src["kron_radius"], 2.2)
        self.assertAlmostEqual(src["half_light_radius_px"], 2.9)
        self.assertIn("mag_auto", src)
        self.assertIn("ellipticity", src)

    def test_eazy_sextractor_csv_catalog_parses_bands_and_runs_or_falls_back_honestly(self) -> None:
        """Verify photometry CSV catalogs parse cleanly and never fake upstream eazy."""
        import importlib.util
        from unittest import mock

        spec = importlib.util.spec_from_file_location("upstream_mcmc_sim_worker", str(WORKER))
        assert spec is not None and spec.loader is not None
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)

        with tempfile.TemporaryDirectory() as td:
            csv_p = Path(td) / "phot.csv"
            csv_p.write_text(
                "band,lambda_um,flux_ujy,flux_err_ujy\n"
                "F090W,0.902,0.02,0.05\n"
                "F115W,1.154,0.05,0.05\n"
                "F150W,1.501,1.80,0.10\n"
                "F200W,1.989,2.10,0.12\n",
                encoding="utf-8",
            )
            bands = worker._parse_photometry_bands(csv_p)
            self.assertEqual(len(bands), 4)
            self.assertEqual(bands[0]["band"], "F090W")
            self.assertAlmostEqual(bands[2]["flux_ujy"], 1.80)

            # When sep is installed without eazy, CSV returns analytical_preview + parsed bands
            fake_probe_sep_only = {
                "toolkit": "eazy-sextractor",
                "env_group": "sed",
                "packages": [
                    {"name": "eazy", "installed": False, "version": None},
                    {"name": "sep", "installed": True, "version": "1.4.1"},
                    {"name": "astropy", "installed": True, "version": "6.1.0"},
                ],
                "upstream_available": True,
            }
            with mock.patch.object(worker, "probe_toolkit", return_value=fake_probe_sep_only):
                out = worker.run_eazy_sextractor(csv_p, "phot.csv", {"z_max": 12.0})
            self.assertEqual(out["engine_mode"], "analytical_preview")
            self.assertEqual(out["result"]["mode"], "catalog_bands")
            self.assertEqual(len(out["result"]["bands"]), 4)

    def test_galfit_probe_and_run_with_mocked_statmorph_fits_csv_preset_and_null_snr(self) -> None:
        import importlib.util
        import types
        from unittest import mock

        sys.path.insert(0, str(WORKER.parent))
        import upstream_mcmc_sim_worker as w

        # 1. probe_toolkit("galfit") must NOT report upstream_available=True when only galfit binary exists
        with (
            mock.patch.object(
                w,
                "_probe_package",
                side_effect=lambda imp, dist: {"name": imp, "installed": False, "version": None},
            ),
            mock.patch.object(w.shutil, "which", return_value="/usr/local/bin/galfit"),
        ):
            pr = w.probe_toolkit("galfit")
            self.assertFalse(pr["upstream_available"])
            self.assertTrue(any(p["name"] == "galfit" and p["installed"] for p in pr["packages"]))

        # 2. Full run_galfit execution paths (2D FITS, 2D CSV grid, non-2D CSV fallback, preset, snr=None)
        if importlib.util.find_spec("numpy") is None or importlib.util.find_spec("astropy") is None:
            self.skipTest("numpy/astropy not installed in test Python")

        import numpy as np
        from astropy.io import fits

        recorded_calls: list[dict] = []

        class _FakeMorph:
            gini = 0.56
            m20 = -2.1
            concentration = 3.4
            asymmetry = 0.04
            smoothness = 0.02
            sersic_n = 1.15
            sersic_rhalf = 7.8
            sersic_ellip = 0.25
            sersic_theta = 0.5
            rpetro_circ = 12.0
            rhalf_circ = 6.5
            flag = 0

        fake_statmorph = types.ModuleType("statmorph")

        def _fake_source_morphology(img_sub, segmap, **kwargs):
            recorded_calls.append(
                {
                    "shape": img_sub.shape,
                    "seg_unique": sorted(int(v) for v in np.unique(segmap)),
                    "gain": kwargs.get("gain"),
                    "has_psf": "psf" in kwargs and kwargs["psf"] is not None,
                }
            )
            return [_FakeMorph()]

        fake_statmorph.source_morphology = _fake_source_morphology  # type: ignore[attr-defined]

        def _probe_ok(imp: str, dist: str) -> dict:
            return {
                "name": imp,
                "installed": imp in ("statmorph", "astropy", "photutils"),
                "version": "1.0.0" if imp in ("statmorph", "astropy", "photutils") else None,
            }

        with (
            mock.patch.dict(sys.modules, {"statmorph": fake_statmorph}),
            mock.patch.object(w, "_probe_package", side_effect=_probe_ok),
            tempfile.TemporaryDirectory() as td,
        ):
            td_path = Path(td)

            # 2a. 2D FITS with two disconnected islands + snr=None + psf_fwhm_px=2.4
            ny, nx = 48, 48
            yy, xx = np.mgrid[0:ny, 0:nx]
            img = 200.0 * np.exp(-((xx - 24) ** 2 + (yy - 24) ** 2) / 18.0)
            img += 120.0 * np.exp(-((xx - 5) ** 2 + (yy - 5) ** 2) / 3.0)  # disconnected island
            fits_p = td_path / "galaxy.fits"
            fits.PrimaryHDU(img.astype(np.float32)).writeto(fits_p, overwrite=True)

            res_fits = w.run_galfit(
                fits_p,
                "galaxy.fits",
                {"snr": None, "psf_fwhm_px": 2.4},
            )
            self.assertEqual(res_fits["engine_mode"], "upstream")
            self.assertTrue(res_fits["upstream_available"])
            self.assertEqual(res_fits["result"]["morph_class"], "Early-Type (E/S0)")
            self.assertEqual(res_fits["result"]["gain"], 100.0)  # explicit gain default, not snr
            self.assertTrue(recorded_calls[-1]["has_psf"])
            self.assertEqual(recorded_calls[-1]["seg_unique"], [0, 1])

            # 2b. Non-2D CSV catalog upload must NOT crash or flip upstream_available to False
            cat_p = td_path / "catalog.csv"
            cat_p.write_text("id,ra,dec\n1,10.5,-2.1\n2,10.6,-2.0\n", encoding="utf-8")
            res_cat = w.run_galfit(cat_p, "catalog.csv", {"snr": 80.0})
            self.assertEqual(res_cat["engine_mode"], "analytical_preview")
            self.assertTrue(res_cat["upstream_available"])
            self.assertIsNone(res_cat["result"])
            self.assertTrue(len(res_cat["warnings"]) >= 1)

            # 2c. Built-in preset run (file_path=None) synthesizes preset and runs upstream statmorph
            res_preset = w.run_galfit(
                None,
                None,
                {"preset": "devaucouleurs_n4", "psf_fwhm_px": 2.0, "snr": 80.0, "gain": 250.0},
            )
            self.assertEqual(res_preset["engine_mode"], "upstream")
            self.assertTrue(res_preset["upstream_available"])
            self.assertEqual(res_preset["result"]["source"], "preset")
            self.assertEqual(res_preset["result"]["preset"], "devaucouleurs_n4")
            self.assertEqual(recorded_calls[-1]["gain"], 250.0)


if __name__ == "__main__":
    unittest.main()
