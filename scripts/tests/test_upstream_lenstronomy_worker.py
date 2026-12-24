#!/usr/bin/env python3
"""Pytest suite for scripts/upstream_lenstronomy_worker.py."""

from __future__ import annotations

import base64
import io
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / "scripts" / "upstream_lenstronomy_worker.py"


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


def test_status_mode_returns_json_without_paths() -> None:
    rc, out, err = _run_worker("status")
    assert rc == 0, err
    data = json.loads(out)
    assert isinstance(data["installed"], bool)
    assert "/usr/" not in out and "/home/" not in out


def test_load_data_parses_csv_dat_and_json() -> None:
    csv_text = "label,x_arcsec,y_arcsec,flux_ratio,time_delay_days\nA,-1.55,0.62,1.0,0.0\nB,1.21,-0.98,0.84,12.4\n"
    rc, out, err = _run_worker(
        "load-data",
        {
            "filename": "rxj1131_obs.csv",
            "content_base64": base64.b64encode(csv_text.encode("utf-8")).decode("ascii"),
        },
    )
    assert rc == 0, err
    parsed = json.loads(out)
    assert parsed["kind"] == "positions"
    assert len(parsed["observed_images"]) == 2
    assert parsed["observed_images"][0]["label"] == "A"
    assert parsed["observed_images"][1]["time_delay_days"] == pytest.approx(12.4)

    dat_text = "# x y\n-1.1 0.4\n1.2 -0.5\n"
    rc2, out2, err2 = _run_worker(
        "load-data",
        {
            "filename": "quad.dat",
            "content_base64": base64.b64encode(dat_text.encode("utf-8")).decode("ascii"),
        },
    )
    assert rc2 == 0, err2
    parsed2 = json.loads(out2)
    assert len(parsed2["observed_images"]) == 2
    assert parsed2["observed_images"][0]["label"] == "A"

    json_text = json.dumps({"images": [{"label": "A", "x_arcsec": 0.5, "y_arcsec": -0.3}]})
    rc3, out3, err3 = _run_worker(
        "load-data",
        {
            "filename": "lens.json",
            "content_base64": base64.b64encode(json_text.encode("utf-8")).decode("ascii"),
        },
    )
    assert rc3 == 0, err3
    assert len(json.loads(out3)["observed_images"]) == 1


def test_load_data_parses_fits_cutout_when_astropy_installed() -> None:
    astropy_fits = pytest.importorskip("astropy.io.fits")
    img = np.zeros((32, 32), dtype=np.float32)
    img[14:18, 14:18] = 5.0
    hdu = astropy_fits.PrimaryHDU(img)
    hdu.header["PIXSCALE"] = 0.08
    buf = io.BytesIO()
    hdu.writeto(buf)
    rc, out, err = _run_worker(
        "load-data",
        {
            "filename": "hst_rxj1131.fits",
            "content_base64": base64.b64encode(buf.getvalue()).decode("ascii"),
            "grid_size": 32,
        },
    )
    assert rc == 0, err
    parsed = json.loads(out)
    assert parsed["kind"] == "cutout"
    assert parsed["format"] == "fits"
    assert len(parsed["observed_cutout"]["pixels"]) == 32 * 32
    assert parsed["observed_cutout"]["fov_half_arcsec"] == pytest.approx(1.28, abs=1e-4)


def test_upstream_lenstronomy_run_when_installed() -> None:
    pytest.importorskip("lenstronomy")
    payload = {
        "z_lens": 0.295,
        "z_source": 0.654,
        "h0_kms_mpc": 73.3,
        "omega_m": 0.30,
        "theta_e_arcsec": 1.63,
        "axis_ratio_q": 0.78,
        "lens_pa_deg": -32.0,
        "gamma_ext": 0.089,
        "gamma_ext_pa_deg": 24.0,
        "subhalo_enabled": False,
        "subhalo_log10_m200": 9.2,
        "subhalo_c200": 18.0,
        "subhalo_x_arcsec": 1.15,
        "subhalo_y_arcsec": 0.75,
        "source_x_arcsec": 0.14,
        "source_y_arcsec": -0.06,
        "source_r_eff_arcsec": 0.22,
        "source_sersic_n": 1.5,
        "source_axis_ratio": 0.75,
        "source_pa_deg": 20.0,
        "fov_half_arcsec": 3.6,
        "grid_size": 64,
    }
    rc, out, err = _run_worker("run", payload)
    assert rc == 0, err
    res = json.loads(out)
    assert res["engine_mode"] == "upstream"
    assert res["engine_used"] == "upstream"
    assert res["upstream_version"]
    assert res["summary"]["num_images"] == 4
    assert len(res["radial_caustic"]) >= 32
    assert len(res["tangential_caustic"]) > 0
    assert res["summary"]["max_time_delay_days"] > 1.0
    assert len(res["lensed_image"]) == 64 * 64
