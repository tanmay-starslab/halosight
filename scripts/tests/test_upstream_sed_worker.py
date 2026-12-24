#!/usr/bin/env python3
"""Pytest suite for Phase B5 Upstream JWST Spectroscopy, Broadband SED & Cosmology Worker."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / "scripts" / "upstream_sed_worker.py"


def _run_worker(mode: str, payload: dict | None = None) -> tuple[int, str, str]:
    stdin_text = json.dumps(payload) if payload is not None else None
    proc = subprocess.run(
        [sys.executable, str(WORKER), "--mode", mode],
        input=stdin_text,
        text=True,
        capture_output=True,
        timeout=600,
        check=False,
    )
    return proc.returncode, proc.stdout, proc.stderr


def test_status_probes_all_11_upstream_packages() -> None:
    rc, out, err = _run_worker("status")
    assert rc == 0, err
    data = json.loads(out)
    assert data["total_count"] == 11
    assert len(data["packages"]) == 11
    names = {p["name"] for p in data["packages"]}
    assert names == {
        "msaexp",
        "grizli",
        "galapy",
        "dsps",
        "prospect",
        "bagpipes",
        "ppxf",
        "emcee",
        "dynesty",
        "nautilus",
        "astropy",
    }
    assert "lenstronomy" not in names
    assert isinstance(data["python_version"], str) and data["python_version"]


def test_load_photometry_csv_and_1d_spectrum(tmp_path: Path) -> None:
    phot_csv = tmp_path / "jades_phot.csv"
    phot_csv.write_text(
        "band,flux_ujy,err_ujy\n"
        "F090W,0.015,0.010\n"
        "F115W,0.160,0.015\n"
        "F200W,0.220,0.020\n"
        "F356W,0.380,0.030\n"
        "F444W,0.420,0.035\n",
        encoding="utf-8",
    )
    rc, out, err = _run_worker("load-photometry", {"path": str(phot_csv)})
    assert rc == 0, err
    phot = json.loads(out)
    assert phot["data_kind"] == "photometry"
    assert phot["source_format"] == "csv"
    assert phot["n_points"] == 5
    assert phot["wave_min_um"] == pytest.approx(0.902, abs=1e-3)
    assert phot["wave_max_um"] == pytest.approx(4.421, abs=1e-3)

    spec_csv = tmp_path / "nirspec_x1d.csv"
    spec_csv.write_text(
        "wave_um,flux_ujy,err_ujy\n"
        "1.0,0.12,0.02\n"
        "2.0,0.25,0.02\n"
        "3.5,0.41,0.03\n"
        "4.8,0.33,0.03\n",
        encoding="utf-8",
    )
    rc2, out2, err2 = _run_worker("load-photometry", {"path": str(spec_csv)})
    assert rc2 == 0, err2
    spec = json.loads(out2)
    assert spec["data_kind"] == "spectrum_1d"
    assert spec["n_points"] == 4


def test_load_photometry_fits_when_astropy_installed(tmp_path: Path) -> None:
    astropy_fits = pytest.importorskip("astropy.io.fits")
    import numpy as np

    fits_path = tmp_path / "jwst_prism_x1d.fits"
    cols = astropy_fits.ColDefs(
        [
            astropy_fits.Column(name="WAVELENGTH", format="D", unit="um", array=np.array([1.1, 2.0, 3.2, 4.4])),
            astropy_fits.Column(name="FLUX", format="D", unit="uJy", array=np.array([0.14, 0.22, 0.35, 0.39])),
            astropy_fits.Column(name="FLUX_ERROR", format="D", unit="uJy", array=np.array([0.02, 0.02, 0.03, 0.03])),
        ]
    )
    hdu = astropy_fits.BinTableHDU.from_columns(cols, name="EXTRACT1D")
    astropy_fits.HDUList([astropy_fits.PrimaryHDU(), hdu]).writeto(fits_path)

    rc, out, err = _run_worker("load-photometry", {"path": str(fits_path)})
    assert rc == 0, err
    res = json.loads(out)
    assert res["source_format"] == "fits"
    assert res["data_kind"] == "spectrum_1d"
    assert res["n_points"] == 4
    assert res["points"][0]["flux_ujy"] == pytest.approx(0.14, rel=1e-4)

    # Jy -> uJy conversion (1e-6 Jy = 1.0 uJy)
    jy_path = tmp_path / "jwst_jy.fits"
    jy_cols = astropy_fits.ColDefs(
        [
            astropy_fits.Column(name="WAVELENGTH", format="D", unit="um", array=np.array([1.5, 3.0])),
            astropy_fits.Column(name="FLUX", format="D", unit="Jy", array=np.array([2.5e-6, 4.0e-6])),
            astropy_fits.Column(name="FLUX_ERROR", format="D", unit="Jy", array=np.array([0.2e-6, 0.3e-6])),
        ]
    )
    astropy_fits.HDUList([astropy_fits.PrimaryHDU(), astropy_fits.BinTableHDU.from_columns(jy_cols)]).writeto(jy_path)
    rc_jy, out_jy, err_jy = _run_worker("load-photometry", {"path": str(jy_path)})
    assert rc_jy == 0, err_jy
    res_jy = json.loads(out_jy)
    assert res_jy["points"][0]["flux_ujy"] == pytest.approx(2.5, rel=1e-4)
    assert res_jy["points"][0]["err_ujy"] == pytest.approx(0.2, rel=1e-4)

    # FLAM (erg / (s cm2 Angstrom)) -> uJy conversion at wavelength 2.0 um
    flam_path = tmp_path / "jwst_flam.fits"
    flam_cols = astropy_fits.ColDefs(
        [
            astropy_fits.Column(name="WAVELENGTH", format="D", unit="um", array=np.array([2.0, 3.0])),
            astropy_fits.Column(
                name="FLAM",
                format="D",
                unit="erg / (s cm2 Angstrom)",
                array=np.array([7.49481145e-20, 3.33102731e-20]),
            ),
        ]
    )
    astropy_fits.HDUList([astropy_fits.PrimaryHDU(), astropy_fits.BinTableHDU.from_columns(flam_cols)]).writeto(flam_path)
    rc_fl, out_fl, err_fl = _run_worker("load-photometry", {"path": str(flam_path)})
    assert rc_fl == 0, err_fl
    res_fl = json.loads(out_fl)
    assert res_fl["points"][0]["flux_ujy"] == pytest.approx(1.0, rel=1e-3)
    assert res_fl["points"][1]["flux_ujy"] == pytest.approx(1.0, rel=1e-3)

    # Reject incompatible surface-brightness units (MJy/sr) and missing TUNIT on FLUX
    mjysr_path = tmp_path / "jwst_mjysr.fits"
    mjysr_cols = astropy_fits.ColDefs(
        [
            astropy_fits.Column(name="WAVELENGTH", format="D", unit="um", array=np.array([1.5, 3.0])),
            astropy_fits.Column(name="FLUX", format="D", unit="MJy/sr", array=np.array([1.0, 2.0])),
        ]
    )
    astropy_fits.HDUList([astropy_fits.PrimaryHDU(), astropy_fits.BinTableHDU.from_columns(mjysr_cols)]).writeto(mjysr_path)
    rc_bad, _, err_bad = _run_worker("load-photometry", {"path": str(mjysr_path)})
    assert rc_bad != 0
    assert "Incompatible FITS flux unit" in err_bad

    nounit_path = tmp_path / "jwst_nounit.fits"
    nounit_cols = astropy_fits.ColDefs(
        [
            astropy_fits.Column(name="WAVELENGTH", format="D", unit="um", array=np.array([1.5, 3.0])),
            astropy_fits.Column(name="FLUX", format="D", array=np.array([1.0, 2.0])),
        ]
    )
    astropy_fits.HDUList([astropy_fits.PrimaryHDU(), astropy_fits.BinTableHDU.from_columns(nounit_cols)]).writeto(nounit_path)
    rc_nu, _, err_nu = _run_worker("load-photometry", {"path": str(nounit_path)})
    assert rc_nu != 0
    assert "missing a TUNIT header" in err_nu


def test_resample_weighted_posterior_preserves_dynesty_weights() -> None:
    import importlib.util
    import numpy as np

    spec = importlib.util.spec_from_file_location("upstream_sed_worker", WORKER)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    # 90 low-weight prior points near 0.0 and 10 high-weight posterior points near 10.0
    raw = np.vstack([np.zeros((90, 2)), np.full((10, 2), 10.0)])
    logwt = np.concatenate([np.full(90, -50.0), np.full(10, 0.0)])
    resampled = np.array(mod._resample_weighted_posterior(raw, logwt, 0.0, np.random.default_rng(7)))
    assert resampled.shape == raw.shape
    p50 = float(np.percentile(resampled[:, 0], 50))
    assert p50 == pytest.approx(10.0, abs=1e-6)


@pytest.mark.parametrize("engine", ["msaexp", "grizli", "galapy", "dsps", "prospector", "bagpipes", "ppxf"])
def test_run_generates_provenance_posterior_corner_and_script(engine: str) -> None:
    rc, out, err = _run_worker(
        "run",
        {
            "engine": engine,
            "sampler": "auto",
            "data_kind": "photometry",
            "n_walkers": 12,
            "n_steps": 45,
            "seed": 17,
        },
    )
    assert rc == 0, err
    data = json.loads(out)
    assert data["engine"] == engine
    # Without the managed sed/jax envs (or with photometry for msaexp), fallback is analytical_preview.
    assert data["engine_mode"] in ("upstream", "analytical_preview")
    if data["engine_mode"] == "analytical_preview":
        assert data["fallback_reason"]
    assert len(data["sed_curve"]) == 140
    assert len(data["posterior_summary"]) == 5
    for q in data["posterior_summary"]:
        assert q["p16"] <= q["p50"] <= q["p84"]
    assert len(data["corner_marginals"]["params"]) == 4
    assert len(data["corner_marginals"]["pairs_2d"]) == 6
    assert data["reproducible_script"].strip()
    assert "@" in data["bibtex"]
    if engine == "dsps":
        assert "10.1093/mnras/stad456" in data["bibtex"]
        assert "volume  = {521}" in data["bibtex"]
        assert "pages   = {1741-1756}" in data["bibtex"]
    if engine == "ppxf":
        assert data["engine_mode"] == "analytical_preview"
        assert "10.1093/mnras/stad2597" in data["bibtex"]
        assert "Cappellari2017MNRAS.466..798C" in data["bibtex"]
        assert "10.1093/mnras/stw3020" in data["bibtex"]
        assert "ppxf_util.log_rebin" in data["reproducible_script"]


def test_run_rejects_lenstronomy_in_sed_workbench() -> None:
    rc, _out, err = _run_worker(
        "run",
        {
            "engine": "lenstronomy",
            "sampler": "auto",
            "data_kind": "photometry",
            "n_walkers": 8,
            "n_steps": 20,
            "seed": 17,
        },
    )
    assert rc != 0
    assert "Unsupported" in err or "lenstronomy" in err


@pytest.mark.parametrize("sampler", ["emcee", "dynesty"])
def test_missing_requested_sampler_is_named_in_the_provenance_note(tmp_path: Path, sampler: str) -> None:
    for name in ("emcee", "dynesty"):  # hide both, as in a managed env without them
        (tmp_path / f"{name}.py").write_text("raise ImportError('hidden by test')\n")
    proc = subprocess.run(
        [sys.executable, str(WORKER), "--mode", "run"],
        input=json.dumps({"engine": "bagpipes", "sampler": sampler, "n_walkers": 12, "n_steps": 30, "seed": 3}),
        text=True,
        capture_output=True,
        timeout=600,
        check=False,
        env={**os.environ, "PYTHONPATH": str(tmp_path)},
    )
    assert proc.returncode == 0, proc.stderr
    data = json.loads(proc.stdout)
    assert data["sampler_used"] == "builtin_affine_mcmc"
    assert f"Requested sampler '{sampler}' is not installed" in data["provenance_note"]


def test_run_rejects_invalid_engine_and_inverted_priors() -> None:
    rc, _, err = _run_worker("run", {"engine": "invalid_engine"})
    assert rc != 0
    assert "Unsupported engine" in err

    rc2, _, err2 = _run_worker("run", {"engine": "bagpipes", "priors": {"z": [8.0, 2.0]}})
    assert rc2 != 0
    assert "Invalid prior bounds" in err2


def test_b5_phys_01_age_cannot_exceed_universe_age_at_high_z() -> None:
    import importlib.util

    spec = importlib.util.spec_from_file_location("upstream_sed_worker", WORKER)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    # Planck18 age of Universe at z=7.3 is ~0.71 Gyr
    t_u_73 = mod._age_of_universe_gyr(7.3)
    assert 0.65 < t_u_73 < 0.78

    # Run at z ~ 7.3 with wide age prior up to 6.3 Gyr (log_age_gyr = 0.8)
    rc, out, err = _run_worker(
        "run",
        {
            "engine": "prospector",
            "sampler": "builtin_affine_mcmc",
            "data_kind": "photometry",
            "priors": {"z": [6.5, 8.0], "log_age_gyr": [-2.0, 0.8]},
            "n_walkers": 14,
            "n_steps": 50,
            "seed": 42,
        },
    )
    assert rc == 0, err
    data = json.loads(out)
    z_best = data["best_fit"]["z"]
    age_best = 10.0 ** data["best_fit"]["log_age_gyr"]
    assert age_best <= mod._age_of_universe_gyr(z_best) + 1e-6

    age_q = next(q for q in data["posterior_summary"] if q["name"] == "log_age_gyr")
    assert 10.0 ** age_q["p84"] <= mod._age_of_universe_gyr(6.5) + 1e-3

    # Empty joint (z, log_age_gyr) prior support must be rejected rather than silently violating age_lo
    rc_empty, _, err_empty = _run_worker(
        "run",
        {
            "engine": "prospector",
            "sampler": "builtin_affine_mcmc",
            "data_kind": "photometry",
            "priors": {"z": [10.0, 12.0], "log_age_gyr": [0.0, 0.8]},
            "n_walkers": 12,
            "n_steps": 40,
            "seed": 42,
        },
    )
    assert rc_empty != 0
    assert "No physical support" in err_empty


def test_b5_phys_02_single_igm_attenuation_and_resolution_scaled_line_width() -> None:
    import importlib.util

    spec = importlib.util.spec_from_file_location("upstream_sed_worker", WORKER)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    # At rest-frame Ly-alpha blue wing (0.1210 um, z=7.0 -> igm_trans << 1),
    # ratio total/continuum must be independent of igm_trans (IGM applied once, not squared)
    z = 7.0
    wave_obs_blue = 0.1214 * (1.0 + z)
    tot_hi_z, cont_hi_z = mod._eval_sed_flux_ujy(wave_obs_blue, z, 9.0, 0.1, -1.0, -0.5, include_lines=True)
    wave_obs_lo_z = 0.1214 * (1.0 + 0.1)
    tot_lo_z, cont_lo_z = mod._eval_sed_flux_ujy(wave_obs_lo_z, 0.1, 9.0, 0.1, -1.0, -0.5, include_lines=True)
    ratio_hi = tot_hi_z / cont_hi_z
    ratio_lo = tot_lo_z / cont_lo_z
    assert ratio_hi == pytest.approx(ratio_lo, rel=1e-4)

    # Resolution-scaled line width: at R=100, 0.005 um away from Ly-alpha (0.12157 um) is >9 sigma away
    tot_off, cont_off = mod._eval_sed_flux_ujy(0.1270 * (1.0 + 2.0), 2.0, 9.0, 0.1, -1.0, -0.5, include_lines=True, spectral_r=100.0)
    assert tot_off == pytest.approx(cont_off, rel=1e-6)


def test_b5_phys_03_preserves_far_ir_submm_micron_wavelengths(tmp_path: Path) -> None:
    submm_csv = tmp_path / "galapy_far_ir.csv"
    submm_csv.write_text(
        "band,wave_um,flux_ujy,err_ujy\n"
        "F444W,4.421,12.5,0.8\n"
        "SPIRE_250,250.0,4200.0,350.0\n"
        "SPIRE_500,500.0,2900.0,300.0\n"
        "ALMA_1200,1200.0,850.0,90.0\n",
        encoding="utf-8",
    )
    rc, out, err = _run_worker("load-photometry", {"path": str(submm_csv)})
    assert rc == 0, err
    data = json.loads(out)
    waves = [p["wave_um"] for p in data["points"]]
    assert waves == pytest.approx([4.421, 250.0, 500.0, 1200.0], rel=1e-5)


def _load_worker_module():
    import importlib.util

    spec = importlib.util.spec_from_file_location("upstream_sed_worker", WORKER)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _g235m_points(z: float = 2.55, n: int = 1200) -> list[dict]:
    import numpy as np

    w = np.linspace(1.66, 3.17, n)
    f = np.full_like(w, 1.1)
    for lam, amp in [(0.486268, 3.0), (0.496030, 4.0), (0.500824, 12.0), (0.656461, 9.0)]:
        mu = lam * (1 + z)
        sig = mu / (2.3548 * 1500.0)
        f += amp * np.exp(-0.5 * ((w - mu) / sig) ** 2)
    f += np.random.default_rng(1).normal(0.0, 0.05, w.size)
    return [
        {"label": f"p{i}", "wave_um": float(a), "flux_ujy": float(b), "err_ujy": 0.05}
        for i, (a, b) in enumerate(zip(w, f))
    ]


def test_infer_nirspec_grating_from_sampling_and_coverage() -> None:
    import numpy as np

    mod = _load_worker_module()
    assert mod.infer_nirspec_grating(np.linspace(0.6, 5.3, 435)) == "prism"
    assert mod.infer_nirspec_grating(np.linspace(1.66, 3.17, 1200)) == "g235m"
    assert mod.infer_nirspec_grating(np.linspace(2.70, 5.45, 1486)) == "g395m"
    assert mod.infer_nirspec_grating(np.linspace(0.97, 1.89, 1200)) == "g140m"
    assert mod._normalize_msaexp_grating("G395M/F290LP") == "g395m"
    assert mod._normalize_msaexp_grating("prism_clear") == "prism"
    assert mod._normalize_msaexp_grating("g999x") is None


def test_write_msaexp_spec1d_round_trips_columns_and_headers(tmp_path: Path) -> None:
    pytest.importorskip("astropy")
    from astropy.io import fits

    mod = _load_worker_module()
    path = str(tmp_path / "x.spec.fits")
    mod.write_msaexp_spec1d(path, [1.0, 2.0, 3.0], [0.5, 0.6, 0.7], [0.1, 0.1, 0.2], "G395M/F290LP")
    with fits.open(path) as hdul:
        hdr, tab = hdul["SPEC1D"].header, hdul["SPEC1D"].data
        assert (hdr["GRATING"], hdr["FILTER"]) == ("G395M", "F290LP")
        assert hdul["SPEC1D"].columns["wave"].unit == "um"
        assert hdul["SPEC1D"].columns["flux"].unit == "uJy"
        assert list(tab["err"]) == pytest.approx([0.1, 0.1, 0.2])
    with pytest.raises(ValueError):
        mod.write_msaexp_spec1d(path, [1.0], [1.0], [1.0], "nircam")


def test_msaexp_spectrum_runs_upstream_fit_redshift_not_builtin(monkeypatch: pytest.MonkeyPatch) -> None:
    """Audit r2: with msaexp importable the worker must call spectrum.fit_redshift on a
    temporary SPEC1D file and report engine_mode=upstream, with no fabricated M*/age.

    msaexp, astropy and PyYAML are faked so this runs in CI; the SPEC1D writer has its own
    test above and the real package is exercised by test_msaexp_real_upstream_recovers_redshift.
    """
    import types

    import numpy as np

    calls: dict = {}

    def fake_writer(path, wave_um, flux_ujy, err_ujy, grating):
        with open(path, "w") as fp:
            json.dump({"wave": list(wave_um), "flux": list(flux_ujy), "grating": grating}, fp)
        return path

    def fake_fit_redshift(file, z0=None, is_prism=False, **kwargs):
        print("msaexp line table noise on stdout")
        with open(file) as fp:
            spec = json.load(fp)
        wave, flux = np.asarray(spec["wave"]), np.asarray(spec["flux"])
        calls.update(grating=spec["grating"], n=len(wave), z0=list(z0), is_prism=is_prism)
        zg = np.linspace(2.54, 2.56, 41)
        # JSON is valid YAML, so the real yaml.safe_load reads this too.
        with open(file.split(".spec.fits")[0] + ".zfit.yaml", "w") as fp:
            json.dump(
                {
                    "zg0": np.linspace(z0[0], z0[1], 30).tolist(),
                    "chi0": (1000.0 + np.zeros(30)).tolist(),
                    "zg1": zg.tolist(),
                    "chi1": (500.0 + ((zg - 2.55) / 0.001) ** 2).tolist(),
                },
                fp,
            )
        data = {
            "z": 2.55,
            "wave": wave.tolist(),
            "flux": flux.tolist(),
            "err": [0.05] * len(wave),
            "escale": [1.0] * len(wave),
            "model": flux.tolist(),
            "mline": [0.0] * len(wave),
            "dof": len(wave),
            "fullchi2": 1234.5,
            "coeffs": {"a": [1.0, 0.1], "b": [2.0, 0.2]},
        }
        return None, None, data

    fake_yaml = types.ModuleType("yaml")
    fake_yaml.safe_load = json.load
    monkeypatch.setitem(sys.modules, "yaml", fake_yaml)
    fake_pkg = types.ModuleType("msaexp")
    fake_pkg.__version__ = "0.9.20-fake"
    fake_spec = types.ModuleType("msaexp.spectrum")
    fake_spec.fit_redshift = fake_fit_redshift
    fake_pkg.spectrum = fake_spec
    monkeypatch.setitem(sys.modules, "msaexp", fake_pkg)
    monkeypatch.setitem(sys.modules, "msaexp.spectrum", fake_spec)

    mod = _load_worker_module()
    monkeypatch.setattr(mod, "write_msaexp_spec1d", fake_writer)
    monkeypatch.setattr(mod, "_msaexp_pixels_per_resel", lambda path: 2.0)
    pts = _g235m_points()
    out = mod.handle_run(
        {"engine": "msaexp", "data_kind": "spectrum_1d", "points": pts, "priors": {"z": [2.3, 2.8]}}
    )
    json.dumps(out, allow_nan=False)
    assert out["engine_mode"] == "upstream"
    assert out["engine_version"] == "0.9.20-fake"
    assert calls == {"grating": "g235m", "n": len(pts), "z0": [2.3, 2.8], "is_prism": False}
    assert out["best_fit"]["z"] == pytest.approx(2.55)
    for k in ("log_mstar", "av_mag", "log_age_gyr", "log_z_zsun", "sfr_msun_yr", "m_uv"):
        assert out["best_fit"][k] is None
    assert out["log_evidence"] is None
    (q,) = out["posterior_summary"]
    assert q["name"] == "z" and q["p16"] < q["p50"] < q["p84"]
    # chi2 = 500 + ((z - 2.55) / 0.001)^2 is a Gaussian p(z) with sigma = 0.001.
    assert 0.5 * (q["p84"] - q["p16"]) == pytest.approx(0.001, rel=0.05)
    assert out["dof"] == len(pts) - 2
    assert "fit_redshift" in out["reproducible_script"]
    assert "fig, sp, data" in out["reproducible_script"]

    # An explicit grating overrides inference, and PRISM sets is_prism.
    mod.handle_run(
        {"engine": "msaexp", "data_kind": "spectrum_1d", "points": pts, "grating": "prism", "priors": {"z": [2.3, 2.8]}}
    )
    assert calls["grating"] == "prism" and calls["is_prism"] is True

    # Undersampled input (below one pixel per resolution element) must not report the
    # upstream z: the worker falls back to the built-in preview and says why.
    calls.clear()
    monkeypatch.setattr(mod, "_msaexp_pixels_per_resel", lambda path: 0.3)
    out = mod.handle_run(
        {"engine": "msaexp", "data_kind": "spectrum_1d", "points": pts, "priors": {"z": [2.3, 2.8]}, "n_steps": 40, "n_walkers": 10}
    )
    assert calls == {}
    assert out["engine_mode"] == "analytical_preview"
    assert "fit_redshift not run" in out["provenance_note"]
    assert "0.30 pixels per G235M/F170LP resolution element" in out["provenance_note"]


@pytest.mark.skipif(
    __import__("importlib").util.find_spec("msaexp") is None,
    reason="real msaexp not installed (pip install msaexp); upstream run takes ~30-100 s",
)
def test_msaexp_real_upstream_recovers_redshift() -> None:
    payload = {"engine": "msaexp", "data_kind": "spectrum_1d", "points": _g235m_points(), "priors": {"z": [2.3, 2.8]}}
    proc = subprocess.run(
        [sys.executable, str(WORKER), "--mode", "run"],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        timeout=600,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr[-2000:]
    data = json.loads(proc.stdout)
    assert data["engine_mode"] == "upstream"
    assert abs(data["best_fit"]["z"] - 2.55) < 0.005

    # The built-in 80-channel PRISM benchmark (truth z = 7.28) undersamples the PRISM LSF;
    # upstream msaexp returns z = 3.03 on it, so it must fall back with a note.
    bench = {"engine": "msaexp", "data_kind": "spectrum_1d", "n_steps": 40, "n_walkers": 10}
    proc = subprocess.run(
        [sys.executable, str(WORKER), "--mode", "run"],
        input=json.dumps(bench),
        text=True,
        capture_output=True,
        timeout=600,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr[-2000:]
    data = json.loads(proc.stdout)
    assert data["engine_mode"] == "analytical_preview"
    assert "fit_redshift not run" in data["provenance_note"]


def _grizli_calls(src: str) -> list:
    """(dotted callee, kwarg names, n positional) for every call in an exported grizli script."""
    import ast

    calls = []
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            parts, f = [], node.func
            while isinstance(f, ast.Attribute):
                parts.append(f.attr)
                f = f.value
            if isinstance(f, ast.Name):
                parts.append(f.id)
            calls.append((".".join(reversed(parts)), [k.arg for k in node.keywords], len(node.args)))
    return calls


def test_grizli_export_targets_grizli_1_14_3_api_and_is_marked_export_only() -> None:
    rc, out, err = _run_worker(
        "run",
        {"engine": "grizli", "sampler": "builtin_affine_mcmc", "n_walkers": 10, "n_steps": 40, "seed": 3},
    )
    assert rc == 0, err
    data = json.loads(out)
    script = data["reproducible_script"]
    # fit_redshift returns (fit_data, fig) and stores the best redshift under 'zbest'.
    assert "fit, fig = mb.fit_redshift(" in script
    assert "fit['zbest']" in script and "fit['zmax']" not in script
    assert "not executed" in data["provenance_note"] and "not photometry" in data["provenance_note"]

    calls = {name: (kw, npos) for name, kw, npos in _grizli_calls(script)}
    assert {"multifit.MultiBeam", "utils.load_templates", "mb.fit_redshift"} <= set(calls)

    grizli = pytest.importorskip("grizli")
    import inspect
    from grizli import multifit, utils  # noqa: F401

    targets = {
        "multifit.MultiBeam": inspect.signature(multifit.MultiBeam.__init__),
        "utils.load_templates": inspect.signature(utils.load_templates),
        "mb.fit_redshift": inspect.signature(multifit.MultiBeam.fit_redshift),
    }
    for name, sig in targets.items():
        kw, npos = calls[name]
        args = [None] * (npos + (1 if "self" in sig.parameters else 0))
        sig.bind(*args, **{k: None for k in kw})  # raises TypeError on a bad keyword
    assert grizli.__version__


def test_galapy_provenance_is_analytical_preview_when_absent_and_bibtex_has_doi() -> None:
    rc, out, err = _run_worker(
        "run",
        {
            "engine": "galapy",
            "sampler": "builtin_affine_mcmc",
            "force_analytical_preview": True,
            "n_walkers": 10,
            "n_steps": 40,
            "seed": 5,
        },
    )
    assert rc == 0, err
    data = json.loads(out)
    assert data["engine"] == "galapy"
    assert data["engine_mode"] == "analytical_preview"
    assert data["fallback_reason"]
    assert "10.1051/0004-6361/202346978" in data["bibtex"]
    assert "Ronconi2024galapy" in data["bibtex"]
    assert "from galapy.Galaxy import GXY" in data["reproducible_script"]


def test_probe_survives_a_package_that_exits_on_import(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """pymultinest calls sys.exit when libmultinest is missing; that ended the whole worker."""
    (tmp_path / "exits_on_import.py").write_text("import sys\nsys.exit('no libmultinest')\n")
    monkeypatch.syspath_prepend(str(tmp_path))
    assert _load_worker_module().probe_package(["exits_on_import"]) == (False, None)


def test_bagpipes_runs_real_upstream_fit_and_model_galaxy(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify BAGPIPES calls real bagpipes.galaxy + bagpipes.fit (nautilus) and model_galaxy."""
    import ast
    import types
    import numpy as np

    calls: dict = {"galaxy": 0, "fit": 0, "model_galaxy": 0}

    class FakeModelGalaxy:
        def __init__(self, comp, filt_list=None, spec_wavs=None):
            calls["model_galaxy"] += 1
            calls["comp"] = comp
            self.wavelengths = np.geomspace(1000.0, 20000.0, 120)
            self.spectrum_full = np.full_like(self.wavelengths, 1e-19)
            if filt_list is not None:
                self.photometry = np.full(len(filt_list), 1e-19)
            else:
                self.photometry = None
            if spec_wavs is not None:
                self.spectrum = np.column_stack([spec_wavs, np.full_like(spec_wavs, 1e-19)])
            else:
                self.spectrum = None

    class FakeGalaxy:
        def __init__(self, obj_id, load_data, filt_list=None, spectrum_exists=False, photometry_exists=True, phot_units="mujy"):
            calls["galaxy"] += 1
            self.data = load_data(obj_id)
            self.filt_list = filt_list

    class FakePosterior:
        def __init__(self, sfh_key: str):
            rng = np.random.default_rng(11)
            n = 60
            self.samples = {
                "redshift": rng.normal(2.1, 0.05, n),
                "stellar_mass": rng.normal(10.2, 0.1, n),
                f"{sfh_key}:massformed": rng.normal(10.3, 0.1, n),
                f"{sfh_key}:tau": rng.uniform(0.2, 4.0, n),
                "dust:Av": np.clip(rng.normal(0.5, 0.08, n), 0.05, 3.0),
                f"{sfh_key}:age": np.clip(rng.normal(1.2, 0.1, n), 0.1, 3.0),
                f"{sfh_key}:metallicity": np.clip(rng.normal(0.5, 0.05, n), 0.05, 2.0),
                "sfr": np.clip(rng.normal(12.0, 2.0, n), 0.1, 100.0),
                "chisq_phot": rng.uniform(5.0, 12.0, n),
            }

    class FakeFit:
        def __init__(self, galaxy, fit_instructions, run="halosight_run"):
            self.sfh_key = "delayed" if "delayed" in fit_instructions else "exponential"
            self.posterior = FakePosterior(self.sfh_key)
            # The posterior is a random subset of the sampler's draws, in the order of `indices`.
            n = len(self.posterior.samples["redshift"])
            self.posterior.indices = np.arange(n)[::-1]
            self.results = {"lnz": (-14.2, 0.3), "lnlike": np.where(np.arange(n) == 20, 5.0, -9.0)}
            calls["last_fit"] = self

        def fit(self, verbose=False, sampler="nautilus", n_live=100):
            calls["fit"] += 1
            calls["dirs"] = (fake_utils.working_dir, os.getcwd())
            sys.modules["bagpipes.fitting.fit"].Sampler("prior")
            calls["sampler"] = sampler

    fake_pipes = types.ModuleType("bagpipes")
    fake_pipes.__version__ = "1.4.1-fake"
    fake_pipes.galaxy = FakeGalaxy
    fake_pipes.fit = FakeFit
    fake_pipes.model_galaxy = FakeModelGalaxy

    fake_utils = types.SimpleNamespace(working_dir="/where/bagpipes/was/imported")
    fake_pipes.utils = fake_utils
    fake_fit = types.ModuleType("bagpipes.fitting.fit")
    fake_fit.Sampler = lambda *a, **k: calls.update(sampler_seed=k.get("seed"))
    monkeypatch.setitem(sys.modules, "bagpipes.fitting.fit", fake_fit)

    fake_naut = types.ModuleType("nautilus")
    fake_naut.__version__ = "1.0.5-fake"
    monkeypatch.setitem(sys.modules, "bagpipes", fake_pipes)
    monkeypatch.setitem(sys.modules, "nautilus", fake_naut)

    mod = _load_worker_module()
    pts = [
        {"label": "F115W", "wave_um": 1.154, "flux_ujy": 0.25, "err_ujy": 0.02},
        {"label": "F200W", "wave_um": 1.989, "flux_ujy": 0.52, "err_ujy": 0.03},
        {"label": "F356W", "wave_um": 3.568, "flux_ujy": 0.78, "err_ujy": 0.04},
        {"label": "F444W", "wave_um": 4.421, "flux_ujy": 0.91, "err_ujy": 0.05},
    ]
    out = mod.handle_run(
        {
            "engine": "bagpipes",
            "sampler": "auto",
            "data_kind": "photometry",
            "sfh_model": "delayed",
            "dust_law": "Salim",
            "points": pts,
            "priors": {"z": [1.5, 3.0]},
            "n_walkers": 12,
            "n_steps": 40,
            "seed": 7,
        }
    )
    json.dumps(out, allow_nan=False)
    assert out["engine_mode"] == "upstream"
    assert out["engine_version"] == "1.4.1-fake"
    assert out["sampler_used"] == "nautilus"
    assert out["fallback_reason"] is None
    assert calls["galaxy"] == 1 and calls["fit"] == 1 and calls["model_galaxy"] >= 1
    assert calls["sampler"] == "nautilus"
    # bagpipes writes under utils.working_dir: the fit fails unless that is the job's own folder.
    assert calls["dirs"][0] == calls["dirs"][1] != "/where/bagpipes/was/imported"
    assert fake_utils.working_dir == "/where/bagpipes/was/imported"
    assert calls["sampler_seed"] == 7
    # The best model is one posterior draw, the most likely one, with its own tau and mass formed.
    draw = {k: v[calls["last_fit"].posterior.indices.tolist().index(20)] for k, v in calls["last_fit"].posterior.samples.items()}
    assert calls["comp"]["redshift"] == draw["redshift"]
    assert calls["comp"]["delayed"]["tau"] == draw["delayed:tau"]
    assert calls["comp"]["delayed"]["massformed"] == draw["delayed:massformed"]
    ast.parse(out["reproducible_script"])

    # Also test Path 2 (explicit builtin_affine_mcmc -> bagpipes.model_galaxy forward SPS)
    calls.update(galaxy=0, fit=0, model_galaxy=0)
    out2 = mod.handle_run(
        {
            "engine": "bagpipes",
            "sampler": "builtin_affine_mcmc",
            "data_kind": "photometry",
            "points": pts,
            "priors": {"z": [1.5, 3.0]},
            "n_walkers": 10,
            "n_steps": 40,
            "seed": 7,
        }
    )
    assert out2["engine_mode"] == "upstream"
    assert calls["fit"] == 0 and calls["model_galaxy"] > 10

    # Explicit force_analytical_preview must bypass upstream
    calls.update(galaxy=0, fit=0, model_galaxy=0)
    out3 = mod.handle_run(
        {
            "engine": "bagpipes",
            "force_analytical_preview": True,
            "points": pts,
            "n_walkers": 10,
            "n_steps": 40,
            "seed": 7,
        }
    )
    assert out3["engine_mode"] == "analytical_preview"
    assert calls["fit"] == 0 and calls["model_galaxy"] == 0


def test_prospector_runs_real_upstream_and_falls_back_without_sps_home(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify Prospector invokes CSPSpecBasis + SpecModel + sedpy, and falls back honestly without SPS_HOME."""
    import ast
    import types
    import numpy as np

    calls = {"sps": 0, "predict": 0}

    class FakeFilter:
        def __init__(self, data=None, nick="f"):
            self.wavelength = np.asarray(data[0], dtype=float)
            self.transmission = np.asarray(data[1], dtype=float)
            self.nick = nick

    class FakeSPS:
        def __init__(self, zcontinuous=1):
            calls["sps"] += 1
            self.wavelengths = np.geomspace(1000.0, 20000.0, 100)

    class FakeSpecModel:
        def __init__(self, params):
            self.params = params
            self.free_params = ["zred", "mass", "dust2", "tage", "logzsol"]

        def predict(self, theta, obs=None, sps=None):
            calls["predict"] += 1
            n_phot = len(obs["filters"]) if obs and obs.get("filters") else 0
            spec = np.full(len(sps.wavelengths), 1e-10)
            phot = np.full(n_phot, 1e-10) if n_phot else None
            return spec, phot, 0.85

    fake_prospect = types.ModuleType("prospect")
    fake_prospect.__version__ = "1.4.1-fake"
    fake_models = types.ModuleType("prospect.models")
    fake_models.SpecModel = FakeSpecModel
    fake_priors = types.ModuleType("prospect.models.priors")
    fake_priors.TopHat = lambda mini, maxi: ("TopHat", mini, maxi)
    fake_priors.LogUniform = lambda mini, maxi: ("LogUniform", mini, maxi)
    fake_models.priors = fake_priors
    fake_templates = types.ModuleType("prospect.models.templates")
    fake_templates.TemplateLibrary = {
        "parametric_sfh": {
            "zred": {"isfree": False, "init": 1.0},
            "mass": {"isfree": True, "init": 1e10},
            "dust2": {"isfree": True, "init": 0.2},
            "tage": {"isfree": True, "init": 1.0},
            "logzsol": {"isfree": True, "init": -0.5},
            "tau": {"isfree": True, "init": 1.0},
        }
    }
    fake_sources = types.ModuleType("prospect.sources")
    fake_sources.CSPSpecBasis = FakeSPS
    fake_sedpy = types.ModuleType("sedpy")
    fake_sedpy_obs = types.ModuleType("sedpy.observate")
    fake_sedpy_obs.Filter = FakeFilter
    fake_sedpy_obs.load_filters = lambda names: [FakeFilter((np.linspace(8000, 12000, 20), np.ones(20)), n) for n in names]
    fake_sedpy.observate = fake_sedpy_obs

    for name, m in [
        ("prospect", fake_prospect),
        ("prospect.models", fake_models),
        ("prospect.models.priors", fake_priors),
        ("prospect.models.templates", fake_templates),
        ("prospect.sources", fake_sources),
        ("sedpy", fake_sedpy),
        ("sedpy.observate", fake_sedpy_obs),
    ]:
        monkeypatch.setitem(sys.modules, name, m)

    mod = _load_worker_module()
    pts = [
        {"label": "F115W", "wave_um": 1.154, "flux_ujy": 0.25, "err_ujy": 0.02},
        {"label": "F200W", "wave_um": 1.989, "flux_ujy": 0.45, "err_ujy": 0.03},
        {"label": "F356W", "wave_um": 3.568, "flux_ujy": 0.65, "err_ujy": 0.04},
    ]
    out = mod.handle_run(
        {"engine": "prospector", "sampler": "builtin_affine_mcmc", "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 3}
    )
    json.dumps(out, allow_nan=False)
    assert out["engine_mode"] == "upstream"
    assert out["engine_version"] == "1.4.1-fake"
    assert calls["sps"] == 1 and calls["predict"] > 10
    ast.parse(out["reproducible_script"])

    # Simulate missing SPS_HOME -> honest analytical_preview fallback
    def broken_sps(zcontinuous=1):
        raise RuntimeError("SPS_HOME environment variable is not set")

    fake_sources.CSPSpecBasis = broken_sps
    out_fb = mod.handle_run(
        {"engine": "prospector", "sampler": "builtin_affine_mcmc", "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 3}
    )
    assert out_fb["engine_mode"] == "analytical_preview"
    assert "SPS_HOME" in (out_fb["fallback_reason"] or "")


def test_dsps_runs_real_upstream_with_ssp_file_and_falls_back_without_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Verify DSPS invokes load_ssp_templates + calc_rest_sed_sfh_table_lognormal_mdf when SSP file exists."""
    import ast
    import types
    import numpy as np

    calls = {"load": 0, "calc": 0, "dust": 0}
    ssp_path = tmp_path / "ssp_test.h5"
    ssp_path.write_bytes(b"fake-hdf5")

    class FakeSSPData:
        ssp_wave = np.geomspace(1000.0, 20000.0, 80)
        ssp_lgmet = np.linspace(-2.0, 0.2, 5)
        ssp_lg_age_gyr = np.linspace(-2.0, 1.0, 6)
        ssp_flux = np.ones((5, 6, 80))

    class FakeSedInfo:
        def __init__(self, n: int):
            self.rest_sed = np.full(n, 1e-18)

    fake_dsps = types.ModuleType("dsps")
    fake_dsps.__version__ = "0.4.8-fake"

    def fake_load(path):
        calls["load"] += 1
        return FakeSSPData()

    def fake_calc(t_tab, sfr_tab, lgmet, lgmet_scat, ssp_lgmet, ssp_lg_age, ssp_flux, t_obs):
        calls["calc"] += 1
        return FakeSedInfo(ssp_flux.shape[-1])

    def fake_calzetti(wave_um):
        calls["dust"] += 1
        return np.full_like(np.asarray(wave_um, dtype=float), 4.05)

    fake_dsps.load_ssp_templates = fake_load
    fake_dsps.calc_rest_sed_sfh_table_lognormal_mdf = fake_calc
    fake_dust = types.ModuleType("dsps.dust")
    fake_att = types.ModuleType("dsps.dust.att_curves")
    fake_att.calzetti00_k_lambda = fake_calzetti
    fake_dust.att_curves = fake_att
    fake_jax = types.ModuleType("jax")
    fake_jax.numpy = np

    for name, m in [
        ("dsps", fake_dsps),
        ("dsps.dust", fake_dust),
        ("dsps.dust.att_curves", fake_att),
        ("jax", fake_jax),
        ("jax.numpy", np),
    ]:
        monkeypatch.setitem(sys.modules, name, m)

    mod = _load_worker_module()
    pts = [
        {"label": "F115W", "wave_um": 1.154, "flux_ujy": 0.25, "err_ujy": 0.02},
        {"label": "F200W", "wave_um": 1.989, "flux_ujy": 0.45, "err_ujy": 0.03},
        {"label": "F356W", "wave_um": 3.568, "flux_ujy": 0.65, "err_ujy": 0.04},
    ]
    out = mod.handle_run(
        {
            "engine": "dsps",
            "sampler": "builtin_affine_mcmc",
            "ssp_file": str(ssp_path),
            "allowed_roots": [str(tmp_path)],
            "points": pts,
            "n_walkers": 10,
            "n_steps": 40,
            "seed": 5,
        }
    )
    json.dumps(out, allow_nan=False)
    assert out["engine_mode"] == "upstream"
    assert out["engine_version"] == "0.4.8-fake"
    assert calls["load"] == 1 and calls["calc"] > 10 and calls["dust"] > 10
    ast.parse(out["reproducible_script"])

    # Without ssp_file and without CGS_DSPS_SSP_FILE -> honest analytical_preview fallback
    monkeypatch.delenv("CGS_DSPS_SSP_FILE", raising=False)
    monkeypatch.delenv("DSPS_SSP_FILE", raising=False)
    out_fb = mod.handle_run(
        {"engine": "dsps", "sampler": "builtin_affine_mcmc", "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 5}
    )
    assert out_fb["engine_mode"] == "analytical_preview"
    assert "SSP template" in (out_fb["fallback_reason"] or "")


def test_galapy_runs_real_upstream_gxy_and_falls_back_without_db(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify GalaPy invokes galapy.Galaxy.GXY and falls back honestly if its database is missing."""
    import ast
    import types
    import numpy as np

    calls = {"init": 0, "set_params": 0, "sed": 0}

    class FakeGXY:
        def __init__(self, age=1e9, redshift=2.0):
            calls["init"] += 1
            self._z = redshift
            self.sfh = lambda t: np.ones_like(np.asarray(t, dtype=float))

        def set_parameters(self, **kwargs):
            calls["set_params"] += 1
            if "redshift" in kwargs:
                self._z = kwargs["redshift"]

        def wl(self, obs=True):
            base = np.geomspace(1000.0, 1e6, 90)
            return base * (1.0 + self._z) if obs else base

        def get_SED(self):
            calls["sed"] += 1
            return np.full(90, 5e-4)  # mJy -> 0.5 uJy

    fake_galapy = types.ModuleType("galapy")
    fake_galapy.__version__ = "0.6.2-fake"
    fake_galaxy_mod = types.ModuleType("galapy.Galaxy")
    fake_galaxy_mod.GXY = FakeGXY
    fake_galapy.Galaxy = fake_galaxy_mod
    monkeypatch.setitem(sys.modules, "galapy", fake_galapy)
    monkeypatch.setitem(sys.modules, "galapy.Galaxy", fake_galaxy_mod)

    mod = _load_worker_module()
    pts = [
        {"label": "F115W", "wave_um": 1.154, "flux_ujy": 0.45, "err_ujy": 0.05},
        {"label": "F356W", "wave_um": 3.568, "flux_ujy": 0.52, "err_ujy": 0.05},
        {"label": "SPIRE250", "wave_um": 250.0, "flux_ujy": 0.55, "err_ujy": 0.06},
    ]
    out = mod.handle_run(
        {"engine": "galapy", "sampler": "builtin_affine_mcmc", "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 9}
    )
    json.dumps(out, allow_nan=False)
    assert out["engine_mode"] == "upstream"
    assert out["engine_version"] == "0.6.2-fake"
    assert calls["init"] == 1 and calls["set_params"] > 10 and calls["sed"] > 10
    ast.parse(out["reproducible_script"])

    # Simulate missing GalaPy SSP database -> honest analytical_preview fallback
    class BrokenGXY:
        def __init__(self, **kwargs):
            raise FileNotFoundError("GalaPy SSP database not found")

    fake_galaxy_mod.GXY = BrokenGXY
    out_fb = mod.handle_run(
        {"engine": "galapy", "sampler": "builtin_affine_mcmc", "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 9}
    )
    assert out_fb["engine_mode"] == "analytical_preview"
    assert "GalaPy" in (out_fb["fallback_reason"] or "")


def test_ppxf_upstream_dispatch_and_photometry_grizli_fallback_reasons(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify pPXF executes upstream on 1D spectra, and pPXF/grizli set honest fallback_reason on photometry."""
    import types
    import numpy as np

    calls = {"log_rebin": 0, "ppxf": 0}

    class FakePPXF:
        def __init__(self, templates, galaxy, noise, velscale, start, **kwargs):
            calls["ppxf"] += 1
            self.sol = [120.0, 145.0]
            self.error = [18.0, 12.0]
            self.bestfit = np.asarray(galaxy, dtype=float) * 0.98
            self.chi2 = 1.12

    def fake_log_rebin(lam_range, spec):
        calls["log_rebin"] += 1
        arr = np.asarray(spec, dtype=float)
        log_lam = np.linspace(np.log(lam_range[0]), np.log(lam_range[1]), len(arr))
        return arr, log_lam, 70.0

    fake_ppxf_pkg = types.ModuleType("ppxf")
    fake_ppxf_pkg.__version__ = "9.1.0-fake"
    fake_ppxf_mod = types.ModuleType("ppxf.ppxf")
    fake_ppxf_mod.ppxf = FakePPXF
    fake_ppxf_util = types.ModuleType("ppxf.ppxf_util")
    fake_ppxf_util.log_rebin = fake_log_rebin
    fake_grizli = types.ModuleType("grizli")
    fake_grizli.__version__ = "1.9.0-fake"

    monkeypatch.setitem(sys.modules, "ppxf", fake_ppxf_pkg)
    monkeypatch.setitem(sys.modules, "ppxf.ppxf", fake_ppxf_mod)
    monkeypatch.setitem(sys.modules, "ppxf.ppxf_util", fake_ppxf_util)
    monkeypatch.setitem(sys.modules, "grizli", fake_grizli)

    mod = _load_worker_module()
    spec_pts = [
        {"label": f"ch_{i}", "wave_um": 0.7 + i * 0.08, "flux_ujy": 0.4 + 0.01 * i, "err_ujy": 0.03}
        for i in range(24)
    ]
    out_spec = mod.handle_run(
        {
            "engine": "ppxf",
            "data_kind": "spectrum_1d",
            "points": spec_pts,
            "priors": {"z": [1.0, 3.0]},
        }
    )
    json.dumps(out_spec, allow_nan=False)
    assert out_spec["engine"] == "ppxf"
    assert out_spec["engine_mode"] == "upstream"
    assert out_spec["engine_version"] == "9.1.0-fake"
    assert out_spec["fallback_reason"] is None
    assert calls["ppxf"] == 1 and calls["log_rebin"] >= 2

    # pPXF on broadband photometry must fall back with an explicit fallback_reason
    phot_pts = [
        {"label": "F115W", "wave_um": 1.154, "flux_ujy": 0.25, "err_ujy": 0.02},
        {"label": "F200W", "wave_um": 1.989, "flux_ujy": 0.45, "err_ujy": 0.03},
        {"label": "F356W", "wave_um": 3.568, "flux_ujy": 0.65, "err_ujy": 0.04},
    ]
    out_phot = mod.handle_run(
        {
            "engine": "ppxf",
            "data_kind": "photometry",
            "points": phot_pts,
            "n_walkers": 10,
            "n_steps": 40,
            "seed": 5,
        }
    )
    assert out_phot["engine_mode"] == "analytical_preview"
    assert "1D spectrum" in (out_phot["fallback_reason"] or "")

    # grizli installed on 1D/broadband data must also set an explicit fallback_reason
    out_grizli = mod.handle_run(
        {
            "engine": "grizli",
            "data_kind": "photometry",
            "points": phot_pts,
            "n_walkers": 10,
            "n_steps": 40,
            "seed": 5,
        }
    )
    assert out_grizli["engine_mode"] == "analytical_preview"
    assert "grizli" in (out_grizli["fallback_reason"] or "").lower()


def test_nautilus_sampler_and_null_muv_tolerance(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify nautilus is invoked in _run_posterior_sampler/handle_run and _compute_muv_from_curve handles out-of-range wavelengths."""
    import types
    import numpy as np

    calls = {"run": 0}

    class FakePrior:
        def __init__(self):
            self.params = []

        def add_parameter(self, name, dist):
            self.params.append((name, dist))

    class FakeSampler:
        def __init__(self, prior, logl, n_live=50, seed=None):
            self.prior = prior
            self.logl = logl
            self.log_z = -4.2

        def run(self, verbose=False):
            calls["run"] += 1
            # Evaluate logl at midpoint of each prior to verify dict interface
            mid = {name: 0.5 * (lo + hi) for name, (lo, hi) in self.prior.params}
            self.logl(mid)

        def posterior(self, equal_weight=False):
            pts = np.array(
                [
                    [2.0 + 0.01 * i, 9.5, 0.3, -0.5, -0.3]
                    for i in range(40)
                ],
                dtype=float,
            )
            logw = np.full(len(pts), -np.log(len(pts)), dtype=float)
            logl = np.linspace(-6.0, -3.5, len(pts))
            return pts, logw, logl

    fake_nautilus = types.ModuleType("nautilus")
    fake_nautilus.__version__ = "1.0.4-fake"
    fake_nautilus.Prior = FakePrior
    fake_nautilus.Sampler = FakeSampler
    monkeypatch.setitem(sys.modules, "nautilus", fake_nautilus)

    mod = _load_worker_module()
    pts = [
        {"label": "F115W", "wave_um": 1.154, "flux_ujy": 0.25, "err_ujy": 0.02},
        {"label": "F200W", "wave_um": 1.989, "flux_ujy": 0.45, "err_ujy": 0.03},
        {"label": "F356W", "wave_um": 3.568, "flux_ujy": 0.65, "err_ujy": 0.04},
    ]
    out = mod.handle_run(
        {
            "engine": "prospector",
            "sampler": "nautilus",
            "force_analytical_preview": True,
            "points": pts,
            "n_walkers": 10,
            "n_steps": 40,
            "seed": 11,
        }
    )
    assert calls["run"] == 1
    assert out["sampler_used"] == "nautilus"
    assert out["sampler_version"] == "1.0.4-fake"

    # _compute_muv_from_curve returns None when 0.15*(1+z) is outside the SED wavelength range
    nir_only_curve = [
        {"wave_um": 3.0, "model_ujy": 1.0, "continuum_ujy": 1.0},
        {"wave_um": 5.0, "model_ujy": 1.2, "continuum_ujy": 1.2},
    ]
    assert mod._compute_muv_from_curve(0.5, nir_only_curve) is None


def test_bagpipes_dust_law_case_insensitive_normalization(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify lowercase dust_law='salim' from UI modal normalizes to BAGPIPES 'Salim' instead of falling back to Calzetti."""
    import types
    import numpy as np

    seen_dust_types: list[str] = []

    class FakeModelGalaxy:
        def __init__(self, comp, filt_list=None, spec_wavs=None):
            seen_dust_types.append(comp["dust"]["type"])
            n_f = len(filt_list) if filt_list else 0
            self.photometry = np.full(n_f, 1e-19, dtype=float)
            self.wavelengths = np.geomspace(1000.0, 40000.0, 60)
            self.spectrum_full = np.full(60, 1e-19, dtype=float)

    fake_pipes = types.ModuleType("bagpipes")
    fake_pipes.__version__ = "1.2.0-fake"
    fake_pipes.model_galaxy = FakeModelGalaxy
    monkeypatch.setitem(sys.modules, "bagpipes", fake_pipes)
    monkeypatch.setitem(sys.modules, "nautilus", None)
    monkeypatch.setitem(sys.modules, "pymultinest", None)

    mod = _load_worker_module()
    pts = [
        {"label": "F115W", "wave_um": 1.154, "flux_ujy": 0.25, "err_ujy": 0.02},
        {"label": "F200W", "wave_um": 1.989, "flux_ujy": 0.45, "err_ujy": 0.03},
        {"label": "F356W", "wave_um": 3.568, "flux_ujy": 0.65, "err_ujy": 0.04},
    ]
    out = mod.handle_run(
        {
            "engine": "bagpipes",
            "sampler": "builtin_affine_mcmc",
            "dust_law": "salim",
            "points": pts,
            "n_walkers": 10,
            "n_steps": 40,
            "seed": 7,
        }
    )
    assert out["engine_mode"] == "upstream"
    assert len(seen_dust_types) > 0
    assert all(dt == "Salim" for dt in seen_dust_types)


@pytest.mark.parametrize("engine", ["dsps", "galapy"])
def test_dsps_and_galapy_honor_engine_mode_and_prefer_upstream_flags(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, engine: str
) -> None:
    """Verify upstream_sed_worker honors prefer_upstream and engine_mode parity for dsps and galapy."""
    import types
    import numpy as np

    calls = {"upstream": 0}
    pts = [
        {"label": "F115W", "wave_um": 1.154, "flux_ujy": 0.35, "err_ujy": 0.04},
        {"label": "F200W", "wave_um": 1.989, "flux_ujy": 0.50, "err_ujy": 0.05},
        {"label": "F356W", "wave_um": 3.568, "flux_ujy": 0.65, "err_ujy": 0.06},
    ]
    extra: dict = {}

    if engine == "dsps":
        ssp_path = tmp_path / "ssp_parity.h5"
        ssp_path.write_bytes(b"fake-hdf5")
        extra = {"ssp_file": str(ssp_path), "allowed_roots": [str(tmp_path)]}

        class _SSP:
            ssp_wave = np.geomspace(1000.0, 20000.0, 60)
            ssp_lgmet = np.linspace(-2.0, 0.2, 4)
            ssp_lg_age_gyr = np.linspace(-2.0, 1.0, 5)
            ssp_flux = np.ones((4, 5, 60))

        class _SedInfo:
            rest_sed = np.full(60, 1e-18)

        fake_dsps = types.ModuleType("dsps")
        fake_dsps.__version__ = "0.4.8-mock"
        fake_dsps.load_ssp_templates = lambda _p: _SSP()

        def _calc(*_a):
            calls["upstream"] += 1
            return _SedInfo()

        fake_dsps.calc_rest_sed_sfh_table_lognormal_mdf = _calc
        fake_dust = types.ModuleType("dsps.dust")
        fake_att = types.ModuleType("dsps.dust.att_curves")
        fake_att.calzetti00_k_lambda = lambda w: np.full_like(np.asarray(w, dtype=float), 4.05)
        fake_dust.att_curves = fake_att
        fake_jax = types.ModuleType("jax")
        fake_jax.numpy = np
        for name, m in [
            ("dsps", fake_dsps),
            ("dsps.dust", fake_dust),
            ("dsps.dust.att_curves", fake_att),
            ("jax", fake_jax),
            ("jax.numpy", np),
        ]:
            monkeypatch.setitem(sys.modules, name, m)
    else:
        class _GXY:
            def __init__(self, age=1e9, redshift=2.0):
                self._z = redshift
                self.sfh = lambda t: np.ones_like(np.asarray(t, dtype=float))

            def set_parameters(self, **kwargs):
                if "redshift" in kwargs:
                    self._z = kwargs["redshift"]

            def wl(self, obs=True):
                base = np.geomspace(1000.0, 1e6, 60)
                return base * (1.0 + self._z) if obs else base

            def get_SED(self):
                calls["upstream"] += 1
                return np.full(60, 5e-4)

        fake_galapy = types.ModuleType("galapy")
        fake_galapy.__version__ = "0.6.3-mock"
        fake_galaxy = types.ModuleType("galapy.Galaxy")
        fake_galaxy.GXY = _GXY
        fake_galapy.Galaxy = fake_galaxy
        monkeypatch.setitem(sys.modules, "galapy", fake_galapy)
        monkeypatch.setitem(sys.modules, "galapy.Galaxy", fake_galaxy)

    mod = _load_worker_module()

    # 1. prefer_upstream=False and preview engine_mode variants skip upstream completely
    #    (even if strict_upstream=True is also passed in the payload)
    for flags in (
        {"prefer_upstream": False},
        {"engine_mode": "preview", "prefer_upstream": True},
        {"engine_mode": "preview", "strict_upstream": True},
        {"engine_mode": "native_analytical_preview"},
        {"engine_mode": "native_rust"},
    ):
        calls["upstream"] = 0
        out = mod.handle_run(
            {"engine": engine, "sampler": "builtin_affine_mcmc", "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 3, **extra, **flags}
        )
        assert out.get("ok") is not False
        assert out["engine_mode"] == "analytical_preview"
        assert calls["upstream"] == 0

    # 2. prefer_upstream=True and engine_mode="upstream" run upstream when available
    for flags in ({"prefer_upstream": True}, {"engine_mode": "upstream"}):
        calls["upstream"] = 0
        out = mod.handle_run(
            {"engine": engine, "sampler": "builtin_affine_mcmc", "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 3, **extra, **flags}
        )
        assert out["engine_mode"] == "upstream"
        assert calls["upstream"] > 0

    # 3. engine_mode="upstream" fails strictly (ok=False) when upstream is unavailable
    if engine == "dsps":
        monkeypatch.delenv("CGS_DSPS_SSP_FILE", raising=False)
        monkeypatch.delenv("DSPS_SSP_FILE", raising=False)
        monkeypatch.delenv("DSPS_DRN", raising=False)
        fail_extra: dict = {}
    else:
        class _BrokenGXY:
            def __init__(self, **_kw):
                raise FileNotFoundError("GalaPy SSP database missing")

        sys.modules["galapy.Galaxy"].GXY = _BrokenGXY  # type: ignore[attr-defined]
        fail_extra = {}

    out_strict = mod.handle_run(
        {"engine": engine, "engine_mode": "upstream", "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 3, **fail_extra}
    )
    assert out_strict["ok"] is False
    assert out_strict["engine_mode"] == "analytical_preview"
    assert out_strict["fallback_reason"]

    out_fallback = mod.handle_run(
        {"engine": engine, "prefer_upstream": True, "points": pts, "n_walkers": 10, "n_steps": 40, "seed": 3, **fail_extra}
    )
    assert out_fallback["engine_mode"] == "analytical_preview"
    assert out_fallback["fallback_reason"]


def _managed_env_python(group: str) -> str | None:
    root = os.environ.get("CGS_TEST_ENVS_ROOT")
    if not root:
        return None
    cur_file = Path(root) / "envs" / group / "current"
    if not cur_file.is_file():
        return None
    cur = cur_file.read_text(encoding="utf-8").strip()
    py = Path(root) / "envs" / group / cur / "venv" / "bin" / "python"
    return str(py) if py.is_file() else None


@pytest.mark.parametrize("engine,group,expected_ver", [("dsps", "jax", "0.4.8"), ("galapy", "sed", "0.6.3")])
def test_dsps_and_galapy_real_managed_env_routing_parity(
    engine: str, group: str, expected_ver: str
) -> None:
    """Real-env parity check against CGS_TEST_ENVS_ROOT (jax=dsps 0.4.8, sed=galapy-fit 0.6.3)."""
    py = _managed_env_python(group)
    if py is None:
        pytest.skip(f"CGS_TEST_ENVS_ROOT managed '{group}' env not configured")

    def _run_managed(payload: dict) -> dict:
        proc = subprocess.run(
            [py, "-I", str(WORKER), "--mode", "run"],
            input=json.dumps(payload),
            text=True,
            capture_output=True,
            timeout=180,
            check=False,
        )
        assert proc.returncode == 0, proc.stderr[-1200:]
        return json.loads(proc.stdout)

    base = {
        "engine": engine,
        "sampler": "builtin_affine_mcmc",
        "data_kind": "photometry",
        "n_walkers": 10,
        "n_steps": 40,
        "seed": 11,
    }
    prev = _run_managed({**base, "engine_mode": "preview"})
    assert prev["engine_mode"] == "analytical_preview"

    prev_false = _run_managed({**base, "prefer_upstream": False})
    assert prev_false["engine_mode"] == "analytical_preview"

    up = _run_managed({**base, "prefer_upstream": True})
    if up["engine_mode"] == "upstream":
        assert expected_ver in str(up["engine_version"])
    else:
        assert up["fallback_reason"]
        strict = _run_managed({**base, "engine_mode": "upstream"})
        assert strict["ok"] is False
        assert strict["engine_mode"] == "analytical_preview"
        assert strict["fallback_reason"]



