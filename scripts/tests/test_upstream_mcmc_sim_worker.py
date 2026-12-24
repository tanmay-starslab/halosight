import contextlib
import importlib.util
import json
import math
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

WORKER = Path(__file__).resolve().parents[1] / "upstream_mcmc_sim_worker.py"


@contextlib.contextmanager
def _patch_sys_modules(overrides: dict[str, object]):
    """Temporarily set specific sys.modules keys without evicting unrelated imports on exit."""
    sentinel = object()
    previous = {k: sys.modules.get(k, sentinel) for k in overrides}
    sys.modules.update(overrides)
    try:
        yield
    finally:
        for k, old in previous.items():
            if old is sentinel:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = old


def _load_worker_module():
    name = "upstream_mcmc_sim_worker"
    spec = importlib.util.spec_from_file_location(name, WORKER)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    try:
        spec.loader.exec_module(mod)
    except Exception:
        sys.modules.pop(name, None)
        raise
    return mod


class TestUpstreamMcmcSimWorker(unittest.TestCase):
    def _run(self, mode: str, toolkit: str, payload: dict | None = None) -> dict:
        proc = subprocess.run(
            [sys.executable, str(WORKER), "--mode", mode, "--toolkit", toolkit],
            input=json.dumps(payload or {}),
            text=True,
            capture_output=True,
            timeout=600,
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

    def test_load_xy_table_astrophysics_headers_no_swap_or_duplicate(self) -> None:
        mod = _load_worker_module()
        cases = [
            (
                "sed.csv",
                "wavelength,flux,flux_err\n0.5,1.2,0.1\n1.0,2.4,0.2\n1.5,3.1,0.2\n2.0,4.0,0.3\n",
                ["wavelength", "flux", "flux_err"],
                [0.5, 1.0, 1.5, 2.0],
                [1.2, 2.4, 3.1, 4.0],
            ),
            (
                "exoplanet.csv",
                "phase,rv,rv_err\n0.1,12.5,1.2\n0.3,45.0,1.5\n0.6,-38.2,1.1\n0.9,-10.4,1.3\n",
                ["phase", "rv", "rv_err"],
                [0.1, 0.3, 0.6, 0.9],
                [12.5, 45.0, -38.2, -10.4],
            ),
            (
                "rotation.csv",
                "kpc,v_circ,v_err\n2.0,110.0,8.0\n6.0,185.0,9.0\n12.0,210.0,10.0\n20.0,215.0,11.0\n",
                ["kpc", "v_circ", "v_err"],
                [2.0, 6.0, 12.0, 20.0],
                [110.0, 185.0, 210.0, 215.0],
            ),
        ]
        with tempfile.TemporaryDirectory() as td:
            for fname, body, expected_cols, exp_x, exp_y in cases:
                p = Path(td) / fname
                p.write_text(body, encoding="utf-8")
                xs, ys, es, used = mod._load_xy_table(p, fname)
                self.assertEqual(used, expected_cols, f"wrong columns for {fname}: {used}")
                self.assertEqual(len(set(used)), len(used), f"duplicate column in {used}")
                self.assertEqual(xs, exp_x)
                self.assertEqual(ys, exp_y)
                self.assertEqual(len(es), 4)

    def test_load_xy_table_json_hdf5_and_fits(self) -> None:
        mod = _load_worker_module()
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)

            # JSON dict of arrays
            j1 = td_path / "spec.json"
            j1.write_text(
                json.dumps(
                    {
                        "wavelength": [1.0, 2.0, 3.0, 4.0],
                        "flux": [10.0, 20.0, 30.0, 40.0],
                        "flux_err": [0.5, 0.6, 0.7, 0.8],
                    }
                ),
                encoding="utf-8",
            )
            xs, ys, es, used = mod._load_xy_table(j1, "spec.json")
            self.assertEqual(used, ["wavelength", "flux", "flux_err"])
            self.assertEqual(xs, [1.0, 2.0, 3.0, 4.0])
            self.assertEqual(ys, [10.0, 20.0, 30.0, 40.0])

            # JSON list of dicts
            j2 = td_path / "rv.json"
            j2.write_text(
                json.dumps(
                    [
                        {"phase": 0.1, "rv": 5.0, "rv_err": 0.5},
                        {"phase": 0.2, "rv": 9.0, "rv_err": 0.5},
                        {"phase": 0.3, "rv": -4.0, "rv_err": 0.5},
                        {"phase": 0.4, "rv": -8.0, "rv_err": 0.5},
                    ]
                ),
                encoding="utf-8",
            )
            xs2, ys2, _, used2 = mod._load_xy_table(j2, "rv.json")
            self.assertEqual(used2, ["phase", "rv", "rv_err"])
            self.assertEqual(xs2, [0.1, 0.2, 0.3, 0.4])
            self.assertEqual(ys2, [5.0, 9.0, -4.0, -8.0])

            # HDF5 1D datasets (when h5py is available)
            if importlib.util.find_spec("h5py") is not None:
                import h5py  # type: ignore

                h5_p = td_path / "rot.h5"
                with h5py.File(h5_p, "w") as f:
                    grp = f.create_group("RotationCurve")
                    grp.create_dataset("kpc", data=[1.0, 5.0, 10.0, 15.0, 20.0])
                    grp.create_dataset("v_circ", data=[90.0, 175.0, 205.0, 212.0, 214.0])
                    grp.create_dataset("v_err", data=[6.0, 7.0, 8.0, 8.0, 9.0])
                xh, yh, eh, used_h = mod._load_xy_table(h5_p, "rot.h5")
                self.assertEqual(used_h, ["kpc", "v_circ", "v_err"])
                self.assertEqual(xh, [1.0, 5.0, 10.0, 15.0, 20.0])
                self.assertEqual(yh, [90.0, 175.0, 205.0, 212.0, 214.0])
                self.assertEqual(len(eh), 5)

            # FITS binary table (when astropy is available)
            if importlib.util.find_spec("astropy") is not None:
                from astropy.io import fits  # type: ignore
                import numpy as np  # type: ignore

                fits_p = td_path / "table.fits"
                c1 = fits.Column(name="wavelength", format="D", array=np.array([1.0, 2.0, 3.0, 4.0]))
                c2 = fits.Column(name="flux", format="D", array=np.array([5.0, 6.0, 7.0, 8.0]))
                c3 = fits.Column(name="flux_err", format="D", array=np.array([0.2, 0.2, 0.3, 0.3]))
                fits.BinTableHDU.from_columns([c1, c2, c3]).writeto(fits_p, overwrite=True)
                xf, yf, ef, used_f = mod._load_xy_table(fits_p, "table.fits")
                self.assertEqual(used_f, ["wavelength", "flux", "flux_err"])
                self.assertEqual(xf, [1.0, 2.0, 3.0, 4.0])
                self.assertEqual(yf, [5.0, 6.0, 7.0, 8.0])
                self.assertEqual(len(ef), 4)

    def test_run_emcee_dynesty_gaussian_norm_sampler_flags_and_presets(self) -> None:
        if importlib.util.find_spec("numpy") is None:
            self.skipTest("numpy not installed")
        import numpy as np  # type: ignore

        mod = _load_worker_module()
        recorded: dict[str, object] = {}

        fake_emcee = types.ModuleType("emcee")
        fake_moves = types.SimpleNamespace()

        class FakeStretchMove:
            def __init__(self, a: float = 2.0) -> None:
                self.a = a
                recorded["stretch_a"] = a

        fake_moves.StretchMove = FakeStretchMove
        fake_emcee.moves = fake_moves  # type: ignore[attr-defined]

        class FakeEnsembleSampler:
            def __init__(self, nwalkers: int, ndim: int, log_prob_fn, moves=None) -> None:
                self.nwalkers = nwalkers
                self.ndim = ndim
                self.log_prob_fn = log_prob_fn
                self.moves = moves
                recorded["emcee_ndim"] = ndim
                self.acceptance_fraction = np.full(nwalkers, 0.42)
                self._chain = None

            def run_mcmc(self, p0, nsteps: int, progress: bool = False) -> None:
                recorded["log_prob_at_p0"] = float(self.log_prob_fn(p0[0]))
                self._chain = np.repeat(p0[None, :, :], nsteps, axis=0)

            def get_chain(self, discard: int = 0, flat: bool = False):
                assert self._chain is not None
                sliced = self._chain[discard:]
                if flat:
                    return sliced.reshape((-1, self.ndim))
                return sliced

        fake_emcee.EnsembleSampler = FakeEnsembleSampler  # type: ignore[attr-defined]

        fake_dynesty = types.ModuleType("dynesty")

        class FakeDynestyResults:
            def __init__(self, ndim: int, logz_val: float) -> None:
                self.logz = np.array([logz_val])
                self.logzerr = np.array([0.12])
                self.niter = 45
                self.samples = np.zeros((20, ndim), dtype=float)
                self.logwt = np.zeros(20, dtype=float)

            def importance_weights(self):
                return np.full(20, 1.0 / 20.0)

        class FakeDynamicNestedSampler:
            def __init__(self, loglikelihood, prior_transform, ndim: int, rstate=None) -> None:
                # DynamicNestedSampler.__init__ MUST NOT receive nlive=...
                recorded["dynesty_cls"] = "DynamicNestedSampler"
                recorded["dynesty_ndim"] = ndim
                theta_mid = prior_transform(np.full(ndim, 0.5))
                recorded["dynesty_ll_mid"] = float(loglikelihood(theta_mid))
                self.results = FakeDynestyResults(ndim, recorded["dynesty_ll_mid"])

            def run_nested(self, nlive_init: int, dlogz_init: float, print_progress: bool = False) -> None:
                recorded["nlive_init"] = nlive_init
                recorded["dlogz_init"] = dlogz_init

        class FakeStaticNestedSampler:
            def __init__(self, loglikelihood, prior_transform, ndim: int, nlive: int, rstate=None) -> None:
                recorded["dynesty_cls"] = "NestedSampler"
                recorded["nlive_static"] = nlive
                theta_mid = prior_transform(np.full(ndim, 0.5))
                recorded["dynesty_ll_mid"] = float(loglikelihood(theta_mid))
                self.results = FakeDynestyResults(ndim, recorded["dynesty_ll_mid"])

            def run_nested(self, dlogz: float, print_progress: bool = False) -> None:
                recorded["dlogz_static"] = dlogz

        fake_dynesty.DynamicNestedSampler = FakeDynamicNestedSampler  # type: ignore[attr-defined]
        fake_dynesty.NestedSampler = FakeStaticNestedSampler  # type: ignore[attr-defined]

        fake_probe = {
            "toolkit": "emcee-dynesty",
            "env_group": "cgm",
            "packages": [
                {"name": "emcee", "installed": True, "version": "3.1.6"},
                {"name": "dynesty", "installed": True, "version": "3.2.0"},
            ],
            "upstream_available": True,
        }

        with mock.patch.object(mod, "probe_toolkit", return_value=fake_probe), mock.patch.dict(
            sys.modules, {"emcee": fake_emcee, "dynesty": fake_dynesty}
        ):
            # 1. Preset-only run (file_path=None) with dynamic_nested=True and custom stretch_a
            for preset in ("exoplanet_rv", "galaxy_rotation", "schechter_lf", "powerlaw_sed"):
                recorded.clear()
                out = mod.run_emcee_dynesty(
                    None,
                    None,
                    {
                        "preset": preset,
                        "model": preset,
                        "n_walkers": 16,
                        "n_steps": 100,
                        "stretch_a": 2.4,
                        "n_live": 40,
                        "dlogz_tol": 0.15,
                        "dynamic_nested": True,
                        "seed": 42,
                    },
                )
                self.assertEqual(out["engine_mode"], "upstream")
                self.assertEqual(out["result"]["model"], preset)
                self.assertEqual(out["result"]["data_source"], f"preset:{preset}")
                self.assertEqual(len(out["result"]["param_names"]), 3)
                self.assertAlmostEqual(recorded["stretch_a"], 2.4)
                self.assertEqual(recorded["dynesty_cls"], "DynamicNestedSampler")
                self.assertEqual(recorded["nlive_init"], 40)
                self.assertAlmostEqual(recorded["dlogz_init"], 0.15)
                self.assertTrue(math.isfinite(out["result"]["reduced_chi2"]))

            # 2. Uploaded linear CSV verifies exact Gaussian log-normalization in log_likelihood
            with tempfile.TemporaryDirectory() as td:
                csv_p = Path(td) / "exact_line.csv"
                # Exact y = 2*x + 1 with yerr = 1.0 -> chi2 = 0 at (2, 1),
                # so log_likelihood MUST equal -0.5 * 4 * ln(2*pi*1^2) = -2 * ln(2*pi)
                csv_p.write_text(
                    "x,y,yerr\n1.0,3.0,1.0\n2.0,5.0,1.0\n3.0,7.0,1.0\n4.0,9.0,1.0\n",
                    encoding="utf-8",
                )
                recorded.clear()
                out_lin = mod.run_emcee_dynesty(
                    csv_p,
                    "exact_line.csv",
                    {"dynamic_nested": False, "n_live": 30, "dlogz_tol": 0.2},
                )
                self.assertEqual(out_lin["engine_mode"], "upstream")
                self.assertEqual(out_lin["result"]["model"], "linear_y_eq_mx_plus_b")
                self.assertEqual(recorded["dynesty_cls"], "NestedSampler")
                self.assertEqual(recorded["nlive_static"], 30)
                expected_log_norm = -0.5 * 4.0 * math.log(2.0 * math.pi)
                self.assertAlmostEqual(recorded["dynesty_ll_mid"], expected_log_norm, places=6)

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
                    "psf": kwargs.get("psf"),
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
            _patch_sys_modules({"statmorph": fake_statmorph}),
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
            # statmorph does arithmetic on the PSF: an astropy kernel object raised TypeError.
            self.assertIs(type(recorded_calls[-1]["psf"]), np.ndarray)
            self.assertAlmostEqual(float(recorded_calls[-1]["psf"].sum()), 1.0, places=9)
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

            # 2d. Empty statmorph.source_morphology return falls back cleanly instead of IndexError
            fake_statmorph.source_morphology = lambda img_arr, segmap, **kwargs: []  # type: ignore[attr-defined]
            res_empty = w.run_galfit(None, None, {"preset": "exp_disk_n1"})
            self.assertEqual(res_empty["engine_mode"], "analytical_preview")
            self.assertTrue(res_empty["upstream_available"])
            self.assertIsNone(res_empty["result"])
            self.assertTrue(any("no valid source morphologies" in msg for msg in res_empty["warnings"]))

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

    def test_inspect_enzo_param_parses_key_values_and_legacy_lw_key(self) -> None:
        mod = _load_worker_module()
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "enzo.param"
            p.write_text(
                "# Enzo header\n"
                "ProblemType = 30 // CosmologySimulation\n"
                "TopGridDimensions = 128 128 128\n"
                "CosmologyFinalRedshift = 15.000\n"
                "MaximumRefinementLevel = 16\n"
                "primordial_chemistry = 2\n"
                "metal_cooling = 0\n"
                "UVbackground = 0\n"
                "LWbackground_intensity = 1000.000\n",
                encoding="utf-8",
            )
            res = self._run("inspect", "enzo-grackle", {"file_path": str(p), "filename": "enzo.param"})
            self.assertEqual(res["format"], "enzo_param")
            self.assertEqual(res["columns"], ["parameter", "value"])
            self.assertEqual(res["header_cards"]["ProblemType"], "30")
            self.assertEqual(res["header_cards"]["CosmologyFinalRedshift"], "15.000")
            self.assertEqual(res["header_cards"]["LWbackground_intensity"], "1000.000")

            # Legacy LW_background_J21 fallback compatibility
            p_legacy = Path(td) / "legacy.param"
            p_legacy.write_text("LW_background_J21 = 250.0\n", encoding="utf-8")
            legacy_res = mod.inspect_file(p_legacy, "legacy.param")
            self.assertEqual(legacy_res["header_cards"]["LWbackground_intensity"], "250.0")
            self.assertTrue(any("LW_background_J21" in w for w in legacy_res["warnings"]))

    def test_run_enzo_grackle_mocked_pygrackle_initializes_and_computes_cooling(self) -> None:
        if importlib.util.find_spec("numpy") is None:
            self.skipTest("numpy not installed")
        import numpy as np  # type: ignore

        mod = _load_worker_module()
        recorded: dict[str, object] = {}

        with tempfile.TemporaryDirectory() as td:
            data_file = Path(td) / "CloudyData_UVB=HM2012.h5"
            data_file.write_bytes(b"FAKEHDF5")

            class FakeChem:
                SolarMetalFractionByMass = 0.01295

                def __init__(self) -> None:
                    self.use_grackle = 0
                    self.with_radiative_cooling = 0
                    self.primordial_chemistry = 0
                    self.metal_cooling = 0
                    self.UVbackground = 0
                    self.LWbackground_intensity = 0.0
                    self.H2_self_shielding = 0
                    self.grackle_data_file = ""
                    self.comoving_coordinates = 1
                    self.a_units = 0.0
                    self.a_value = 0.0
                    self.density_units = 0.0
                    self.length_units = 0.0
                    self.time_units = 0.0

                def set_velocity_units(self) -> None:
                    recorded["set_velocity_units"] = True

                def initialize(self) -> int:
                    recorded["initialized"] = True
                    recorded["h2_self_shielding"] = self.H2_self_shielding
                    recorded["lw_intensity"] = self.LWbackground_intensity
                    recorded["data_file"] = self.grackle_data_file
                    recorded["density_units"] = self.density_units
                    return 1

            class FakeFluidContainer(dict):
                def calculate_cooling_time(self) -> None:
                    recorded["calc_tcool"] = True
                    n = len(self["temperature"])
                    self["cooling_time"] = np.full(n, -0.5, dtype=float)

                def calculate_temperature(self) -> None:
                    recorded["calc_temp"] = True

                def calculate_mean_molecular_weight(self) -> None:
                    recorded["calc_mu"] = True
                    n = len(self["temperature"])
                    self["mean_molecular_weight"] = np.full(n, 1.22, dtype=float)

            def fake_setup_fc(chem, density, temperature, metal_mass_fraction=0.0, converge=True):
                recorded["fc_len"] = len(temperature)
                recorded["fc_converge"] = converge
                fc = FakeFluidContainer()
                fc["temperature"] = temperature
                fc["density"] = density
                return fc

            fake_pygrackle = types.ModuleType("pygrackle")
            fake_pygrackle.__file__ = str(Path(td) / "pygrackle" / "__init__.py")
            fake_pygrackle.chemistry_data = FakeChem  # type: ignore[attr-defined]
            fake_pygrackle.setup_fluid_container = fake_setup_fc  # type: ignore[attr-defined]
            fake_utils = types.ModuleType("pygrackle.utilities")
            fake_consts = types.ModuleType("pygrackle.utilities.physical_constants")
            fake_consts.mass_hydrogen_cgs = 1.6726219e-24  # type: ignore[attr-defined]
            fake_consts.sec_per_Myr = 3.15576e13  # type: ignore[attr-defined]

            fake_probe = {
                "toolkit": "enzo-grackle",
                "env_group": "cgm",
                "packages": [
                    {"name": "pygrackle", "installed": True, "version": "3.2.0"},
                    {"name": "yt", "installed": True, "version": "4.4.4"},
                ],
                "upstream_available": True,
            }

            with (
                mock.patch.object(mod, "probe_toolkit", return_value=fake_probe),
                mock.patch.dict(
                    sys.modules,
                    {
                        "pygrackle": fake_pygrackle,
                        "pygrackle.utilities": fake_utils,
                        "pygrackle.utilities.physical_constants": fake_consts,
                    },
                ),
            ):
                out = mod.run_enzo_grackle(
                    None,
                    None,
                    {
                        "redshift": 15.0,
                        "j21_lw": 1000.0,
                        "uv_background": True,
                        "metal_cooling": True,
                        "grackle_data_file": str(data_file),
                    },
                )
                self.assertEqual(out["engine_mode"], "upstream")
                self.assertTrue(out["result"]["grackle_initialized"])
                self.assertEqual(recorded["initialized"], True)
                self.assertEqual(recorded["h2_self_shielding"], 3)
                self.assertAlmostEqual(recorded["lw_intensity"], 1000.0)
                self.assertTrue(recorded["set_velocity_units"])
                self.assertTrue(recorded["calc_tcool"])
                self.assertTrue(recorded["calc_temp"])
                self.assertTrue(recorded["calc_mu"])
                self.assertEqual(len(out["result"]["cooling_curve"]), 32)

                # Missing data file with UVbackground=True must fail initialization honestly -> analytical_preview
                out_fail = mod.run_enzo_grackle(
                    None,
                    None,
                    {"uv_background": True, "metal_cooling": True},
                )
                self.assertEqual(out_fail["engine_mode"], "analytical_preview")
                self.assertIsNone(out_fail["result"])

    def test_probe_enzo_grackle_detects_gracklepy_only_and_legacy_pygrackle_fallback(self) -> None:
        mod = _load_worker_module()

        def fake_find_spec(only_name: str):
            def _find(name: str):
                return object() if name == only_name else None

            return _find

        def fake_version(only_dist: str, ver: str):
            def _ver(dist: str):
                if dist == only_dist:
                    return ver
                raise importlib.metadata.PackageNotFoundError(dist)

            return _ver

        with (
            mock.patch.object(mod.importlib.util, "find_spec", side_effect=fake_find_spec("gracklepy")),
            mock.patch.object(mod.importlib.metadata, "version", side_effect=fake_version("gracklepy", "1.2")),
        ):
            probe_gp = mod.probe_toolkit("enzo-grackle")
        self.assertTrue(probe_gp["upstream_available"])
        by_name = {p["name"]: p for p in probe_gp["packages"]}
        self.assertTrue(by_name["gracklepy"]["installed"])
        self.assertEqual(by_name["gracklepy"]["version"], "1.2")
        self.assertFalse(by_name["pygrackle"]["installed"])

        with (
            mock.patch.object(mod.importlib.util, "find_spec", side_effect=fake_find_spec("pygrackle")),
            mock.patch.object(mod.importlib.metadata, "version", side_effect=fake_version("pygrackle", "3.2.0")),
        ):
            probe_pg = mod.probe_toolkit("enzo-grackle")
        self.assertTrue(probe_pg["upstream_available"])
        by_name_pg = {p["name"]: p for p in probe_pg["packages"]}
        self.assertFalse(by_name_pg["gracklepy"]["installed"])
        self.assertTrue(by_name_pg["pygrackle"]["installed"])
        self.assertEqual(by_name_pg["pygrackle"]["version"], "3.2.0")

    def test_run_enzo_grackle_mocked_gracklepy_uses_submodule_api_without_pygrackle(self) -> None:
        if importlib.util.find_spec("numpy") is None:
            self.skipTest("numpy not installed")
        import numpy as np  # type: ignore

        mod = _load_worker_module()
        recorded: dict[str, object] = {}

        with tempfile.TemporaryDirectory() as td:
            data_file = Path(td) / "CloudyData_UVB=HM2012.h5"
            data_file.write_bytes(b"FAKEHDF5")

            class FakeChem:
                SolarMetalFractionByMass = 0.01295

                def __init__(self) -> None:
                    self.use_grackle = 0
                    self.with_radiative_cooling = 0
                    self.primordial_chemistry = 0
                    self.metal_cooling = 0
                    self.UVbackground = 0
                    self.LWbackground_intensity = 0.0
                    self.H2_self_shielding = 0
                    self.grackle_data_file = ""
                    self.comoving_coordinates = 1
                    self.a_units = 0.0
                    self.a_value = 0.0
                    self.density_units = 0.0
                    self.length_units = 0.0
                    self.time_units = 0.0

                def set_velocity_units(self) -> None:
                    recorded["set_velocity_units"] = True

                def initialize(self) -> int:
                    recorded["initialized"] = True
                    return 1

            class FakeFluidContainer(dict):
                def calculate_cooling_time(self) -> None:
                    n = len(self["temperature"])
                    self["cooling_time"] = np.full(n, -0.25, dtype=float)

                def calculate_temperature(self) -> None:
                    pass

                def calculate_mean_molecular_weight(self) -> None:
                    n = len(self["temperature"])
                    self["mean_molecular_weight"] = np.full(n, 1.24, dtype=float)

            def fake_setup_fc(chem, density, temperature, metal_mass_fraction=0.0, converge=True):
                fc = FakeFluidContainer()
                fc["temperature"] = temperature
                fc["density"] = density
                return fc

            # Match real gracklepy==1.2 layout where chemistry_data and setup_fluid_container
            # live under submodules rather than package root, with no legacy pygrackle installed.
            fake_gracklepy = types.ModuleType("gracklepy")
            fake_gracklepy.__file__ = str(Path(td) / "gracklepy" / "__init__.py")
            fake_wrapper = types.ModuleType("gracklepy.grackle_wrapper")
            fake_wrapper.chemistry_data = FakeChem  # type: ignore[attr-defined]
            fake_utils = types.ModuleType("gracklepy.utilities")
            fake_conv = types.ModuleType("gracklepy.utilities.convenience")
            fake_conv.setup_fluid_container = fake_setup_fc  # type: ignore[attr-defined]
            fake_consts = types.ModuleType("gracklepy.utilities.physical_constants")
            fake_consts.mass_hydrogen_cgs = 1.6726219e-24  # type: ignore[attr-defined]
            fake_consts.sec_per_Myr = 3.15576e13  # type: ignore[attr-defined]

            fake_probe = {
                "toolkit": "enzo-grackle",
                "env_group": "cgm",
                "packages": [
                    {"name": "gracklepy", "installed": True, "version": "1.2"},
                    {"name": "pygrackle", "installed": False, "version": None},
                    {"name": "yt", "installed": False, "version": None},
                ],
                "upstream_available": True,
            }

            with (
                mock.patch.object(mod, "probe_toolkit", return_value=fake_probe),
                mock.patch.dict(
                    sys.modules,
                    {
                        "gracklepy": fake_gracklepy,
                        "gracklepy.grackle_wrapper": fake_wrapper,
                        "gracklepy.utilities": fake_utils,
                        "gracklepy.utilities.convenience": fake_conv,
                        "gracklepy.utilities.physical_constants": fake_consts,
                        "pygrackle": None,
                    },
                ),
            ):
                out = mod.run_enzo_grackle(
                    None,
                    None,
                    {
                        "redshift": 12.0,
                        "uv_background": True,
                        "metal_cooling": True,
                        "grackle_data_file": str(data_file),
                    },
                )
                self.assertEqual(out["engine_mode"], "upstream")
                self.assertEqual(out["result"]["engine"], "gracklepy")
                self.assertTrue(out["result"]["grackle_initialized"])
                self.assertTrue(recorded.get("initialized"))
                self.assertEqual(len(out["result"]["cooling_curve"]), 32)

    def test_run_enzo_grackle_mocked_yt_guards_non_hdf5_uploads(self) -> None:
        mod = _load_worker_module()
        yt_calls: list[str] = []

        class FakeDs:
            current_redshift = 2.5
            domain_dimensions = [64, 64, 64]
            field_list = [("gas", "density"), ("gas", "temperature")]

        fake_yt = types.ModuleType("yt")

        def fake_load(path: str):
            yt_calls.append(path)
            return FakeDs()

        fake_yt.load = fake_load  # type: ignore[attr-defined]

        fake_probe_yt_only = {
            "toolkit": "enzo-grackle",
            "env_group": "cgm",
            "packages": [
                {"name": "pygrackle", "installed": False, "version": None},
                {"name": "yt", "installed": True, "version": "4.4.4"},
            ],
            "upstream_available": True,
        }

        with (
            mock.patch.object(mod, "probe_toolkit", return_value=fake_probe_yt_only),
            mock.patch.dict(sys.modules, {"yt": fake_yt}),
            tempfile.TemporaryDirectory() as td,
        ):
            td_path = Path(td)
            param_p = td_path / "enzo.param"
            param_p.write_text("CosmologyFinalRedshift = 12.0\n", encoding="utf-8")
            csv_p = td_path / "cooling.csv"
            csv_p.write_text("T,Lambda\n100,1e-25\n", encoding="utf-8")
            h5_p = td_path / "DD0010.hdf5"
            h5_p.write_bytes(b"\x89HDF\r\n\x1a\n")

            # .param and .csv must NOT call yt.load() and must preserve upstream_available=True
            res_param = mod.run_enzo_grackle(param_p, "enzo.param", {})
            self.assertEqual(yt_calls, [])
            self.assertEqual(res_param["engine_mode"], "analytical_preview")
            self.assertTrue(res_param["upstream_available"])

            res_csv = mod.run_enzo_grackle(csv_p, "cooling.csv", {})
            self.assertEqual(yt_calls, [])
            self.assertEqual(res_csv["engine_mode"], "analytical_preview")
            self.assertTrue(res_csv["upstream_available"])

            # .hdf5 calls yt.load() and returns upstream metadata
            res_h5 = mod.run_enzo_grackle(h5_p, "DD0010.hdf5", {})
            self.assertEqual(len(yt_calls), 1)
            self.assertEqual(res_h5["engine_mode"], "upstream")
            self.assertEqual(res_h5["result"]["engine"], "yt")
            self.assertAlmostEqual(res_h5["result"]["current_redshift"], 2.5)
            self.assertEqual(res_h5["result"]["domain_dimensions"], [64, 64, 64])

    def test_gizmo_fire_runs_upstream_on_hdf5_and_falls_back_honestly(self) -> None:
        """Verify gizmo-fire worker probes cleanly and runs gizmo_analysis.io.Read on HDF5 snapshots."""
        import sys
        import types
        import importlib.util
        import numpy as np
        from unittest import mock

        spec = importlib.util.spec_from_file_location("upstream_mcmc_sim_worker", str(WORKER))
        assert spec is not None and spec.loader is not None
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)

        # 1. Without a snapshot file -> honest analytical_preview
        fake_probe_ok = {
            "toolkit": "gizmo-fire",
            "env_group": "cgm",
            "packages": [
                {"name": "gizmo_analysis", "installed": True, "version": "1.1"},
                {"name": "halo_analysis", "installed": True, "version": "1.1"},
                {"name": "firestudio", "installed": True, "version": "2.1.0"},
                {"name": "h5py", "installed": True, "version": "3.16.0"},
            ],
            "upstream_available": True,
        }
        with mock.patch.object(worker, "probe_toolkit", return_value=fake_probe_ok):
            no_file = worker.run_gizmo_fire(None, None, {})
        self.assertEqual(no_file["engine_mode"], "analytical_preview")
        self.assertIsNone(no_file["result"])

        # 2. With a staged HDF5 snapshot and fake gizmo_analysis module -> upstream execution
        class FakeSpecies(dict):
            def __init__(self, data, props):
                super().__init__(data)
                self._props = props

            def prop(self, key):
                return self._props[key]

        fake_read = types.SimpleNamespace(
            read_header=lambda **kw: {
                "redshift": 0.5,
                "box.length": 60000.0,
                "hubble": 0.702,
                "particle.numbers.total": [4, 0, 0, 0, 2, 0],
            },
            read_snapshots=lambda **kw: {
                "gas": FakeSpecies(
                    {
                        "position": np.array([[50.0, 0.0, 0.0], [-50.0, 0.0, 0.0], [0.0, 50.0, 0.0], [0.0, 200.0, 0.0]]),
                        "velocity": np.array([[300.0, 0.0, 0.0], [-250.0, 0.0, 0.0], [0.0, 280.0, 0.0], [0.0, -50.0, 0.0]]),
                        "mass": np.array([1.0e6, 1.0e6, 1.0e6, 1.0e6]),
                    },
                    {"massfraction.metals": np.array([0.02, 0.02, 0.02, 0.01])},
                ),
                "star": FakeSpecies(
                    {
                        "position": np.array([[0.1, 0.0, 0.0], [-0.1, 0.0, 0.0]]),
                        "mass": np.array([5.0e6, 5.0e6]),
                    },
                    {"age": np.array([0.005, 0.008])},
                ),
            },
        )
        fake_gizmo = types.ModuleType("gizmo_analysis")
        fake_gizmo.io = types.SimpleNamespace(Read=fake_read)  # type: ignore[attr-defined]

        with tempfile.TemporaryDirectory() as td:
            snap = Path(td) / "snap_500.hdf5"
            snap.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
            with mock.patch.object(worker, "probe_toolkit", return_value=fake_probe_ok), mock.patch.dict(
                sys.modules, {"gizmo_analysis": fake_gizmo}
            ):
                out = worker.run_gizmo_fire(snap, "snap_500.hdf5", {"r_vir_kpc": 200.0})

        self.assertEqual(out["engine_mode"], "upstream")
        self.assertEqual(out["env_group"], "cgm")
        res = out["result"]
        self.assertEqual(res["gizmo_analysis_version"], "1.1")
        self.assertAlmostEqual(res["redshift"], 0.5)
        self.assertAlmostEqual(res["sfr_10myr_msun_yr"], 1.0)
        self.assertGreater(res["eta_m_025rvir"], 0.0)
        self.assertGreater(res["v_out_95_025rvir_kms"], 200.0)

    def test_run_swift_executes_swiftsimio_with_unit_conversion_and_phase_histogram(self) -> None:
        """Verify run_swift converts boxsize to Mpc, computes gas-phase stats, and rejects non-HDF5 safely."""
        import unyt

        worker = _load_worker_module()
        fake_probe = {
            "toolkit": "swift",
            "env_group": "cgm",
            "packages": [
                {"name": "swiftsimio", "installed": True, "version": "12.4.0"},
                {"name": "unyt", "installed": True, "version": "3.2.0"},
            ],
            "upstream_available": True,
        }

        class _FakeMeta:
            redshift = 0.25
            scale_factor = 0.8
            boxsize = unyt.unyt_array([50000.0, 50000.0, 50000.0], "kpc")
            n_gas = 4
            n_dark_matter = 4
            n_stars = 2
            n_black_holes = 1

        class _FakeGas:
            masses = unyt.unyt_array([1e9, 1e9, 2e9, 2e9], "Msun")
            densities = unyt.unyt_array([1e-28, 1e-26, 1e-25, 1e-24], "g/cm**3")
            temperatures = unyt.unyt_array([1e4, 5e4, 2e6, 5e7], "K")

        class _FakeDm:
            masses = unyt.unyt_array([1e10, 1e10, 1e10, 1e10], "Msun")

        class _FakeStars:
            masses = unyt.unyt_array([5e8, 5e8], "Msun")

        class _FakeDataset:
            metadata = _FakeMeta()
            gas = _FakeGas()
            dark_matter = _FakeDm()
            stars = _FakeStars()

        fake_sw = types.ModuleType("swiftsimio")
        loaded_paths: list[str] = []

        def _fake_load(path: str):
            loaded_paths.append(path)
            return _FakeDataset()

        fake_sw.load = _fake_load  # type: ignore[attr-defined]

        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            h5_p = td_path / "flamingo_snap.hdf5"
            h5_p.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 64)
            csv_p = td_path / "catalog.csv"
            csv_p.write_text("log_m500c_msun,f_gas\n14.5,0.12\n", encoding="utf-8")

            with mock.patch.object(worker, "probe_toolkit", return_value=fake_probe):
                with _patch_sys_modules({"swiftsimio": fake_sw}):
                    out_h5 = worker.run_swift(h5_p, "flamingo_snap.hdf5", {"preset": "flamingo_l1_m8"})
                    out_csv = worker.run_swift(csv_p, "catalog.csv", {"preset": "flamingo_l1_m8"})

        self.assertEqual(loaded_paths, [str(h5_p)])
        self.assertEqual(out_h5["engine_mode"], "upstream")
        self.assertTrue(out_h5["upstream_available"])
        self.assertEqual(out_h5["upstream_version"], "12.4.0")
        res = out_h5["result"]
        self.assertAlmostEqual(res["redshift"], 0.25)
        self.assertAlmostEqual(res["scale_factor"], 0.8)
        # 50000 kpc must convert to 50.0 Mpc (never raw 50000.0)
        self.assertEqual(len(res["boxsize_mpc"]), 3)
        for v in res["boxsize_mpc"]:
            self.assertAlmostEqual(v, 50.0, places=5)
        self.assertEqual(res["n_gas"], 4)
        self.assertEqual(res["n_dark_matter"], 4)
        self.assertEqual(res["n_stars"], 2)
        self.assertEqual(res["n_black_holes"], 1)
        self.assertAlmostEqual(res["gas_mass_total_msun"], 6e9)
        self.assertAlmostEqual(res["f_gas_global"], 6e9 / 4.7e10, places=5)
        self.assertAlmostEqual(res["f_baryon_global"], 7e9 / 4.7e10, places=5)
        self.assertAlmostEqual(res["hot_gas_fraction"], 4e9 / 6e9, places=5)
        self.assertAlmostEqual(res["cool_gas_fraction"], 2e9 / 6e9, places=5)
        self.assertIsInstance(res["phase_histogram"], list)
        self.assertEqual(len(res["phase_histogram"]), 36 * 32)
        self.assertAlmostEqual(sum(res["phase_histogram"]), 1.0, places=4)

        # Non-HDF5 upload must NOT crash into sw.load() or claim upstream_available=False
        self.assertEqual(out_csv["engine_mode"], "analytical_preview")
        self.assertTrue(out_csv["upstream_available"])
        self.assertIsNone(out_csv["result"])
        self.assertTrue(any("HDF5" in w for w in out_csv["warnings"]))

    def test_grackle_data_file_resolver_blocks_path_traversal(self) -> None:
        """Verify grackle_data_file from untrusted .param inputs cannot escape allowed data dirs."""
        import os

        worker = _load_worker_module()
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            data_dir = td_path / "grackle_input"
            data_dir.mkdir()
            valid_table = data_dir / "CloudyData_UVB=HM2012.h5"
            valid_table.write_bytes(b"\x89HDF\r\n\x1a\n")
            secret = td_path / "secret.h5"
            secret.write_bytes(b"\x89HDF\r\n\x1a\n")

            fake_mod = types.SimpleNamespace(__file__=str(td_path / "fake_pkg" / "__init__.py"))
            with mock.patch.dict(os.environ, {"GRACKLE_INPUT_DATA_DIR": str(data_dir)}, clear=False):
                # Valid bare filename resolves inside GRACKLE_INPUT_DATA_DIR
                resolved = worker._resolve_grackle_data_file(
                    {"grackle_data_file": "CloudyData_UVB=HM2012.h5"}, fake_mod
                )
                self.assertEqual(resolved, valid_table.resolve())

                # Traversal, absolute path from .param card, leading-dash, and non-HDF5 directives are rejected
                for bad in (
                    "../secret.h5",
                    str(secret),
                    "/etc/passwd",
                    "-evil.h5",
                    "table.txt",
                ):
                    merged = worker._merge_enzo_param_cards({}, {"grackle_data_file": bad})
                    self.assertIsNone(
                        worker._resolve_grackle_data_file(merged, fake_mod),
                        f"expected None for unsafe .param grackle_data_file={bad!r}",
                    )


if __name__ == "__main__":
    unittest.main()
