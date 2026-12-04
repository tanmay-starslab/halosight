#!/usr/bin/env python3
"""Pytest suite for Phase B5 Upstream JWST Spectroscopy, Broadband SED & Cosmology Worker."""

from __future__ import annotations

import json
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
        timeout=30,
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
        "lenstronomy",
        "emcee",
        "dynesty",
        "astropy",
    }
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


@pytest.mark.parametrize("engine", ["msaexp", "grizli", "galapy", "dsps", "prospector", "bagpipes", "ppxf", "lenstronomy"])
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
    assert data["engine_mode"] == "builtin_preview"
    assert len(data["sed_curve"]) == 140
    assert len(data["posterior_summary"]) == 5
    for q in data["posterior_summary"]:
        assert q["p16"] <= q["p50"] <= q["p84"]
    assert len(data["corner_marginals"]["params"]) == 4
    assert len(data["corner_marginals"]["pairs_2d"]) == 6
    assert data["reproducible_script"].strip()
    assert "@" in data["bibtex"]


def test_run_rejects_invalid_engine_and_inverted_priors() -> None:
    rc, _, err = _run_worker("run", {"engine": "invalid_engine"})
    assert rc != 0
    assert "Unsupported engine" in err

    rc2, _, err2 = _run_worker("run", {"engine": "bagpipes", "priors": {"z": [8.0, 2.0]}})
    assert rc2 != 0
    assert "Invalid prior bounds" in err2


def test_b5_phys_01_age_cannot_exceed_universe_age_at_high_z() -> None:
    import importlib.util
    import math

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
