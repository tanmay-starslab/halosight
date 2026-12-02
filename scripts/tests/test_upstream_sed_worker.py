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
            astropy_fits.Column(name="WAVELENGTH", format="D", array=np.array([1.1, 2.0, 3.2, 4.4])),
            astropy_fits.Column(name="FLUX", format="D", array=np.array([0.14, 0.22, 0.35, 0.39])),
            astropy_fits.Column(name="FLUX_ERROR", format="D", array=np.array([0.02, 0.02, 0.03, 0.03])),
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
    assert data["engine_mode"] in ("upstream", "builtin_preview")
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
