"""Pytest suite for Phase B2: scripts/upstream_spec_worker.py."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / "scripts" / "upstream_spec_worker.py"

sys.path.insert(0, str(ROOT / "scripts"))
import upstream_spec_worker as usw  # noqa: E402


def _make_synthetic_ovi_spectrum(n: int = 160) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    z_abs = 0.226
    obs_c = 1031.9261 * (1.0 + z_abs)
    wave = np.linspace(obs_c - 4.0, obs_c + 4.0, n)
    dv = 299792.458 * (wave - obs_c) / obs_c
    cont = 1.0 + 0.04 * ((wave - obs_c) / 4.0)
    tau = 1.2 * np.exp(-((dv / 30.0) ** 2))
    flux = cont * np.exp(-tau)
    err = np.full(n, 0.03)
    return wave, flux, err


def test_status_probes_all_seven_packages():
    res = usw.handle_status()
    assert res["total_packages_count"] == 7
    for pkg in ("trident", "linetools", "VoigtFit", "rbcodes", "pyigm", "pianistpy", "astropy"):
        assert pkg in res["packages"]
        entry = res["packages"][pkg]
        assert isinstance(entry["installed"], bool)
        assert entry["pip_install"].startswith("pip install ")
    assert set(res["supported_steps"]) == {
        "continuum_fit",
        "line_id",
        "aodm",
        "voigt_fit",
        "trident_ray",
        "pianist_ew",
    }


def test_load_spectrum_csv_and_ascii(tmp_path: Path):
    wave, flux, err = _make_synthetic_ovi_spectrum(120)
    csv_path = tmp_path / "cos_ovi.csv"
    with csv_path.open("w", encoding="utf-8") as fh:
        fh.write("wave_a,flux,err\n")
        for w, f, e in zip(wave, flux, err):
            fh.write(f"{w:.6f},{f:.6f},{e:.5f}\n")

    loaded = usw.handle_load_spectrum({"path": str(csv_path)})
    assert len(loaded["wave_a"]) == 120
    assert len(loaded["flux"]) == 120
    assert len(loaded["err"]) == 120
    assert len(loaded["continuum"]) == 120
    assert loaded["snr_median"] > 10.0
    assert loaded["metadata"]["filename"] == "cos_ovi.csv"
    assert loaded["metadata"]["format"] == "csv"
    assert loaded["metadata"]["has_file_error"] is True


def test_load_spectrum_fits_x1d_and_wcs(tmp_path: Path):
    astropy_fits = pytest.importorskip("astropy.io.fits")
    wave, flux, err = _make_synthetic_ovi_spectrum(100)

    # 1. Binary table x1d style FITS
    x1d_path = tmp_path / "hst_cos_x1d.fits"
    cols = [
        astropy_fits.Column(name="WAVELENGTH", format="D", array=wave),
        astropy_fits.Column(name="FLUX", format="D", array=flux),
        astropy_fits.Column(name="ERROR", format="D", array=err),
    ]
    hdul = astropy_fits.HDUList(
        [
            astropy_fits.PrimaryHDU(),
            astropy_fits.BinTableHDU.from_columns(cols, name="SCI"),
        ]
    )
    hdul[0].header["OBJECT"] = "PG 1116+215"
    hdul[0].header["INSTRUME"] = "COS"
    hdul.writeto(x1d_path, overwrite=True)

    loaded_x1d = usw.handle_load_spectrum({"path": str(x1d_path)})
    assert loaded_x1d["metadata"]["format"] == "fits"
    assert loaded_x1d["metadata"]["object_name"] == "PG 1116+215"
    assert loaded_x1d["metadata"]["instrument"] == "COS"
    assert len(loaded_x1d["wave_a"]) == 100

    # 2. 1D primary image FITS with WCS
    wcs_path = tmp_path / "spec1d_wcs.fits"
    hdu = astropy_fits.PrimaryHDU(data=flux)
    hdu.header["CRVAL1"] = float(wave[0])
    hdu.header["CDELT1"] = float(wave[1] - wave[0])
    hdu.header["CRPIX1"] = 1.0
    hdu.writeto(wcs_path, overwrite=True)

    loaded_wcs = usw.handle_load_spectrum({"path": str(wcs_path)})
    assert loaded_wcs["metadata"]["format"] == "fits"
    assert len(loaded_wcs["wave_a"]) == 100
    assert abs(loaded_wcs["wave_a"][0] - float(wave[0])) < 1e-3


def test_load_spectrum_hdf5(tmp_path: Path):
    h5py = pytest.importorskip("h5py")
    wave, flux, err = _make_synthetic_ovi_spectrum(80)
    h5_path = tmp_path / "trident_spec.h5"
    with h5py.File(h5_path, "w") as f:
        f.attrs["object"] = "TNG50_ray_01"
        f.create_dataset("wavelength", data=wave)
        f.create_dataset("flux", data=flux)
        f.create_dataset("error", data=err)

    loaded = usw.handle_load_spectrum({"path": str(h5_path)})
    assert loaded["metadata"]["format"] == "hdf5"
    assert loaded["metadata"]["object_name"] == "TNG50_ray_01"
    assert len(loaded["wave_a"]) == 80


@pytest.mark.parametrize(
    "step",
    ["continuum_fit", "line_id", "aodm", "voigt_fit", "trident_ray", "pianist_ew"],
)
def test_run_step_all_six_operations(step: str):
    wave, flux, err = _make_synthetic_ovi_spectrum(140)
    payload = {
        "step": step,
        "wave_a": wave.tolist(),
        "flux": flux.tolist(),
        "err": err.tolist(),
        "filename": "cos_ovi.fits",
        "z_abs": 0.226,
        "ion_name": "O VI 1031.93",
        "rest_wave_a": 1031.9261,
        "f_osc": 0.13254,
        "gamma_s_inv": 4.149e8,
        "v_min_kms": -150.0,
        "v_max_kms": 150.0,
        "n_components": 1,
        "fwhm_kms": 17.0,
    }
    res = usw.handle_run_step(payload)
    assert res["step"] == step
    assert res["engine_mode"] in ("upstream", "builtin_preview")
    assert res["provenance_label"] in ("Native Upstream", "Built-in Preview")
    assert isinstance(res["python_script"], str) and len(res["python_script"]) > 30
    assert len(res["plot"]["x_values"]) == len(res["plot"]["residual"])
    assert len(res["plot"]["x_values"]) >= 4

    if step == "line_id":
        assert res["summary"]["n_detected"] >= 1
    elif step == "aodm":
        assert res["summary"]["ew_rest_ma"] > 20.0
        assert res["summary"]["log_n_aodm"] > 13.0
    elif step == "voigt_fit":
        assert len(res["components"]) == 1
        assert 12.0 < res["components"][0]["log_n"] < 17.0


def test_cli_roundtrip_status_and_invalid_step():
    proc = subprocess.run(
        [sys.executable, str(WORKER), "--status"],
        capture_output=True,
        text=True,
        timeout=45,
        check=False,
    )
    assert proc.returncode == 0
    data = json.loads(proc.stdout)
    assert data["total_packages_count"] == 7

    bad = subprocess.run(
        [sys.executable, str(WORKER), "--run-step"],
        input=json.dumps({"step": "bogus", "wave_a": [1, 2, 3, 4], "flux": [1, 1, 1, 1]}),
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert bad.returncode != 0
    assert "Unsupported step" in bad.stderr
