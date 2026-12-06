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


def _load_worker_module():
    spec = importlib.util.spec_from_file_location("upstream_mcmc_sim_worker", WORKER)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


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


if __name__ == "__main__":
    unittest.main()
