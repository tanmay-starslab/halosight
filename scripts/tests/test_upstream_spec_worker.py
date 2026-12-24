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


def test_status_probes_all_eight_packages():
    res = usw.handle_status()
    assert res["total_packages_count"] == 8
    for pkg in ("trident", "linetools", "VoigtFit", "rbcodes", "pyigm", "specutils", "salsa", "astropy"):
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
        "salsa_absorbers",
        "ew_limit",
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
    ["continuum_fit", "line_id", "aodm", "voigt_fit", "trident_ray", "salsa_absorbers", "ew_limit"],
)
def test_run_step_all_seven_operations(step: str):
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
        timeout=600,
        check=False,
    )
    assert proc.returncode == 0
    data = json.loads(proc.stdout)
    assert data["total_packages_count"] == 8

    bad = subprocess.run(
        [sys.executable, str(WORKER), "--run-step"],
        input=json.dumps({"step": "bogus", "wave_a": [1, 2, 3, 4], "flux": [1, 1, 1, 1]}),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert bad.returncode != 0
    assert "Unsupported step" in bad.stderr


def test_load_ascii_headered_wavelength_flux_continuum_no_err_fallback(tmp_path: Path):
    """P2 regression: headered 3-col file without err column must not treat continuum as err."""
    wave, flux, _ = _make_synthetic_ovi_spectrum(80)
    cont = np.full_like(wave, 1.02)
    csv_path = tmp_path / "no_err_with_cont.csv"
    with csv_path.open("w", encoding="utf-8") as fh:
        fh.write("wavelength,flux,continuum\n")
        for w, f, c in zip(wave, flux, cont):
            fh.write(f"{w:.6f},{f:.6f},{c:.5f}\n")

    loaded = usw.handle_load_spectrum({"path": str(csv_path)})
    assert loaded["metadata"]["has_file_error"] is False
    assert loaded["metadata"]["has_file_continuum"] is True
    # Continuum is ~1.02 while MAD-estimated error must be much smaller than 0.5
    assert float(np.median(loaded["err"])) < 0.2
    assert abs(float(np.median(loaded["continuum"])) - 1.02) < 1e-3


def test_load_spectrum_rebin_preserves_narrow_absorption_and_full_res_source(tmp_path: Path):
    """P1 regression: flux-conserving rebinning preserves narrow lines and source_path runs at full res."""
    z_abs = 0.226
    obs_c = 1031.9261 * (1.0 + z_abs)
    n = 8192
    wave = np.linspace(obs_c - 40.0, obs_c + 40.0, n)
    dv = 299792.458 * (wave - obs_c) / obs_c
    # Very narrow absorption line (~6 pixels wide out of 8192, stride=16 would skip it!)
    tau = 2.5 * np.exp(-((dv / 6.0) ** 2))
    flux = np.exp(-tau)
    err = np.full(n, 0.02)

    csv_path = tmp_path / "highres_narrow.csv"
    with csv_path.open("w", encoding="utf-8") as fh:
        fh.write("wave_a,flux,err\n")
        for w, f, e in zip(wave, flux, err):
            fh.write(f"{w:.6f},{f:.6f},{e:.5f}\n")

    loaded = usw.handle_load_spectrum({"path": str(csv_path), "max_points": 512})
    assert loaded["metadata"]["rebinned"] is True
    assert loaded["metadata"]["original_n_pixels"] == n
    assert len(loaded["wave_a"]) == 512
    # Flux-conserving rebin must retain a clear dip below 0.90 (never disappear)
    assert min(loaded["flux"]) < 0.90

    # Running AODM with source_path must analyze the full-resolution spectrum
    aodm_full = usw.handle_run_step(
        {
            "step": "aodm",
            "wave_a": loaded["wave_a"],
            "flux": loaded["flux"],
            "err": loaded["err"],
            "continuum": loaded["continuum"],
            "source_path": str(csv_path),
            "z_abs": z_abs,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "v_min_kms": -50.0,
            "v_max_kms": 50.0,
        }
    )
    assert aodm_full["summary"]["ew_rest_ma"] > 30.0
    assert len(aodm_full["plot"]["x_values"]) > 20


@pytest.mark.parametrize("step", ["aodm", "voigt_fit", "trident_ray", "ew_limit"])
def test_run_step_rejects_out_of_coverage_transition(step: str):
    """P1 regression: out-of-coverage transition must raise ValueError instead of grabbing edge pixels."""
    wave, flux, err = _make_synthetic_ovi_spectrum(140)
    payload = {
        "step": step,
        "wave_a": wave.tolist(),
        "flux": flux.tolist(),
        "err": err.tolist(),
        "z_abs": 0.226,
        "ion_name": "Mg II 2796.35",
        "rest_wave_a": 2796.3543,
        "f_osc": 0.6155,
        "gamma_s_inv": 2.625e8,
        "v_min_kms": -150.0,
        "v_max_kms": 150.0,
    }
    with pytest.raises(ValueError, match="fewer than 4 pixels"):
        usw.handle_run_step(payload)


@pytest.mark.parametrize("step", ["continuum_fit", "aodm", "voigt_fit", "ew_limit"])
def test_builtin_steps_never_claim_upstream_when_package_only_importable(
    monkeypatch: pytest.MonkeyPatch, step: str
):
    """P1 regression: builtin SciPy/NumPy steps must report builtin_preview even if packages are importable."""
    monkeypatch.setattr(usw, "_probe_module", lambda _imp, _dist: (True, "9.9.9"))
    wave, flux, err = _make_synthetic_ovi_spectrum(140)
    res = usw.handle_run_step(
        {
            "step": step,
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "z_abs": 0.226,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "gamma_s_inv": 4.149e8,
            "v_min_kms": -150.0,
            "v_max_kms": 150.0,
        }
    )
    assert res["engine_mode"] == "builtin_preview"
    assert res["provenance_label"] == "Built-in Preview"


# ---------------------------------------------------------------------------
# Wave-74D Phase B2 Hardening Regression Tests
# ---------------------------------------------------------------------------


def test_b2_sec_01_rejects_ion_name_code_injection():
    wave, flux, err = _make_synthetic_ovi_spectrum(100)
    for step in ("aodm", "voigt_fit", "trident_ray", "ew_limit"):
        with pytest.raises(ValueError, match="ion_name"):
            usw.handle_run_step(
                {
                    "step": step,
                    "wave_a": wave.tolist(),
                    "flux": flux.tolist(),
                    "err": err.tolist(),
                    "z_abs": 0.226,
                    "ion_name": 'O VI"); import os; os.system("id") #',
                    "rest_wave_a": 1031.9261,
                    "f_osc": 0.13254,
                    "gamma_s_inv": 4.149e8,
                }
            )


def test_b2_confinement_01_and_02_worker_path_and_numeric_bounds(tmp_path: Path):
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    secret = outside / "secret.csv"
    secret.write_text("wave_a,flux\n1200,1\n1201,1\n1202,1\n1203,1\n", encoding="utf-8")

    with pytest.raises(ValueError, match="outside allowed"):
        usw.handle_load_spectrum({"path": str(secret), "allowed_roots": [str(allowed)]})

    with pytest.raises(ValueError, match="No valid allowed data roots"):
        usw.handle_load_spectrum({"path": str(secret), "allowed_roots": []})

    wave, flux, err = _make_synthetic_ovi_spectrum(100)
    with pytest.raises(ValueError, match="gamma_s_inv"):
        usw.handle_run_step(
            {
                "step": "voigt_fit",
                "wave_a": wave.tolist(),
                "flux": flux.tolist(),
                "err": err.tolist(),
                "z_abs": 0.226,
                "rest_wave_a": 1031.9261,
                "f_osc": 0.13254,
                "gamma_s_inv": -10.0,
            }
        )
    with pytest.raises(ValueError, match="log_n"):
        usw.handle_run_step(
            {
                "step": "trident_ray",
                "wave_a": wave.tolist(),
                "flux": flux.tolist(),
                "err": err.tolist(),
                "z_abs": 0.226,
                "rest_wave_a": 1031.9261,
                "f_osc": 0.13254,
                "log_n": 500.0,
            }
        )
    with pytest.raises(ValueError, match="z_abs"):
        usw.handle_run_step(
            {
                "step": "aodm",
                "wave_a": wave.tolist(),
                "flux": flux.tolist(),
                "err": err.tolist(),
                "z_abs": -1.0,
                "rest_wave_a": 1031.9261,
                "f_osc": 0.13254,
            }
        )


def test_b2_phys_02_aodm_unbiased_on_pure_noise_and_pianist_upper_limit():
    rng = np.random.default_rng(12345)
    obs_c = 1031.9261 * 1.226
    wave = np.linspace(obs_c - 4.0, obs_c + 4.0, 200)
    # Pure symmetric zero-mean noise around continuum 1.0
    noise = rng.normal(0.0, 0.05, size=wave.size)
    noise -= np.mean(noise)
    flux = 1.0 + noise
    err = np.full_like(wave, 0.05)
    cont = np.ones_like(wave)

    aodm = usw.handle_run_step(
        {
            "step": "aodm",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "continuum": cont.tolist(),
            "z_abs": 0.226,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "v_min_kms": -150.0,
            "v_max_kms": 150.0,
        }
    )
    assert aodm["summary"]["is_detection_3sigma"] is False
    assert aodm["summary"]["v_90_kms"] == 0.0
    assert 0.0 <= aodm["summary"]["log_n_aodm_err"] <= 2.0
    assert aodm["summary"]["log_n_aodm"] == aodm["summary"]["log_n_3sigma_upper"]
    # Signed tau_a must include negative values for F > 1
    assert min(aodm["tau_a"]) < 0.0

    # B2-PHYS-05: built-in EW-limit non-detection reports log_n_3sigma_upper and None for log_n_linear_cog
    pianist = usw.handle_run_step(
        {
            "step": "ew_limit",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "continuum": cont.tolist(),
            "z_abs": 0.226,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "v_min_kms": -150.0,
            "v_max_kms": 150.0,
        }
    )
    assert pianist["summary"]["is_detection_3sigma"] is False
    assert pianist["summary"]["log_n_linear_cog"] is None
    assert pianist["summary"]["log_n_3sigma_upper"] > 12.0


def test_b2_phys_03_fits_multisegment_sdss_model_and_nm_units(tmp_path: Path):
    astropy_fits = pytest.importorskip("astropy.io.fits")

    # 1. 2D multi-segment overlapping HST/COS x1d table (2 segments, 60 pixels each)
    w_seg0 = np.linspace(1250.0, 1270.0, 60)
    w_seg1 = np.linspace(1260.0, 1280.0, 60)
    f_seg0 = np.ones(60)
    f_seg1 = np.ones(60)
    e_seg0 = np.full(60, 0.02)
    e_seg1 = np.full(60, 0.02)
    x1d_2d = tmp_path / "cos_2seg_x1d.fits"
    cols = [
        astropy_fits.Column(name="WAVELENGTH", format="60D", array=np.vstack([w_seg0, w_seg1]), unit="nm"),
        astropy_fits.Column(name="FLUX", format="60D", array=np.vstack([f_seg0, f_seg1])),
        astropy_fits.Column(name="ERROR", format="60D", array=np.vstack([e_seg0, e_seg1])),
        astropy_fits.Column(name="MODEL", format="60D", array=np.full((2, 60), 0.1)),
    ]
    hdul = astropy_fits.HDUList([astropy_fits.PrimaryHDU(), astropy_fits.BinTableHDU.from_columns(cols, name="SCI")])
    hdul.writeto(x1d_2d, overwrite=True)

    loaded = usw.handle_load_spectrum({"path": str(x1d_2d)})
    # nm -> Angstrom conversion (1250 nm == 12500 A)
    assert loaded["wave_a"][0] == pytest.approx(12500.0, rel=1e-3)
    assert loaded["wave_a"][-1] == pytest.approx(12800.0, rel=1e-3)
    # MODEL column must NOT be treated as continuum (continuum should be ~1.0, not 0.1)
    assert loaded["metadata"]["has_file_continuum"] is False
    assert float(np.median(loaded["continuum"])) > 0.9
    # Coadded grid must be strictly increasing (no interleaved duplicates)
    assert np.all(np.diff(loaded["wave_a"]) > 0.0)

    # 2. WCS 1D image with CUNIT1='nm'
    wcs_nm = tmp_path / "xshooter_nm.fits"
    hdu = astropy_fits.PrimaryHDU(data=np.ones(50))
    hdu.header["CRVAL1"] = 500.0
    hdu.header["CDELT1"] = 0.1
    hdu.header["CRPIX1"] = 1.0
    hdu.header["CUNIT1"] = "nm"
    hdu.writeto(wcs_nm, overwrite=True)
    loaded_nm = usw.handle_load_spectrum({"path": str(wcs_nm)})
    assert loaded_nm["wave_a"][0] == pytest.approx(5000.0, rel=1e-4)


def test_b2_phys_04_voigtfit_and_trident_exported_script_syntax():
    wave, flux, err = _make_synthetic_ovi_spectrum(140)
    vf = usw.handle_run_step(
        {
            "step": "voigt_fit",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "z_abs": 0.226,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "gamma_s_inv": 4.149e8,
        }
    )
    assert 'dataset.add_component("OVI"' in vf["python_script"]

    tr = usw.handle_run_step(
        {
            "step": "trident_ray",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "z_abs": 0.226,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "gamma_s_inv": 4.149e8,
        }
    )
    assert 'sg.apply_lsf(function="gaussian", width=' in tr["python_script"]


def test_aodm_v90_cdf_excludes_signed_continuum_noise():
    """Codex P1 regression: upward continuum noise (F > 1 => tau_a < 0) in the window
    must still cancel in column density integration without shifting v_90_kms or v_centroid_kms."""
    z_abs = 0.226
    obs_c = 1031.9261 * (1.0 + z_abs)
    wave = np.linspace(obs_c - 1.5, obs_c + 1.5, 400)
    vel = 299792.458 * (wave - obs_c) / obs_c
    # Clean Gaussian absorption centered at v=0 with sigma=25 km/s
    tau = 0.8 * np.exp(-0.5 * (vel / 25.0) ** 2)
    clean_flux = np.exp(-tau)
    err = np.full_like(wave, 0.02)

    base = usw.handle_run_step(
        {
            "step": "aodm",
            "wave_a": wave.tolist(),
            "flux": clean_flux.tolist(),
            "err": err.tolist(),
            "continuum": np.ones_like(wave).tolist(),
            "z_abs": z_abs,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "v_min_kms": -180.0,
            "v_max_kms": 180.0,
        }
    )

    # Inject substantial upward continuum noise (F = 1.25 => tau_a < 0) in the blue wing
    noisy_flux = clean_flux.copy()
    noisy_flux[(vel > -160.0) & (vel < -90.0)] = 1.25
    noisy = usw.handle_run_step(
        {
            "step": "aodm",
            "wave_a": wave.tolist(),
            "flux": noisy_flux.tolist(),
            "err": err.tolist(),
            "continuum": np.ones_like(wave).tolist(),
            "z_abs": z_abs,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "v_min_kms": -180.0,
            "v_max_kms": 180.0,
        }
    )

    # Signed column density must decrease due to negative tau_a in the blue wing
    assert noisy["summary"]["log_n_aodm"] < base["summary"]["log_n_aodm"]
    # Non-negative CDF for v_90 and v_centroid must remain unaffected by F > 1 wing pixels
    assert abs(noisy["summary"]["v_90_kms"] - base["summary"]["v_90_kms"]) < 1.0
    assert abs(noisy["summary"]["v_centroid_kms"] - base["summary"]["v_centroid_kms"]) < 1.0


def test_ew_limit_is_builtin_and_its_script_reproduces_the_summary(tmp_path: Path):
    """The EW-limit step names no upstream package and its export recomputes the same numbers."""
    wave, flux, err = _make_synthetic_ovi_spectrum()
    res = usw.handle_run_step(
        {
            "step": "ew_limit",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "filename": "sample_qso_ovi.csv",
            "z_abs": 0.226,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "v_min_kms": -150.0,
            "v_max_kms": 150.0,
        }
    )
    assert res["engine_package"] == "numpy"
    assert res["engine_mode"] == "builtin_preview"
    assert "pianistpy" not in json.dumps(res).lower()
    script = tmp_path / "ew_limit.py"
    script.write_text(res["python_script"], encoding="utf-8")
    proc = subprocess.run([sys.executable, str(script)], capture_output=True, text=True, timeout=60, check=False)
    assert proc.returncode == 0, proc.stderr
    s = res["summary"]
    assert f"W_r = {s['ew_rest_ma']:.2f} +/- {s['ew_rest_err_ma']:.2f} mA" in proc.stdout
    assert f"3-sigma log N < {s['log_n_3sigma_upper']:.3f}" in proc.stdout


# ---------------------------------------------------------------------------
# Real Upstream CGM Execution & Anti-Stub Honesty Tests (#1710)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("step", ["trident_ray", "salsa_absorbers"])
def test_sim_steps_without_snapshot_never_claim_upstream(
    monkeypatch: pytest.MonkeyPatch, step: str
):
    """Atomic-data lookup or 1D fallback without a real snapshot/ray must never claim upstream."""
    monkeypatch.setattr(usw, "_probe_module", lambda _imp, _dist: (True, "9.9.9"))
    wave, flux, err = _make_synthetic_ovi_spectrum(140)
    res = usw.handle_run_step(
        {
            "step": step,
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "z_abs": 0.226,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": 1031.9261,
            "f_osc": 0.13254,
            "gamma_s_inv": 4.149e8,
            "v_min_kms": -150.0,
            "v_max_kms": 150.0,
        }
    )
    assert res["engine_mode"] == "builtin_preview"
    assert res["provenance_label"] == "Built-in Preview"
    assert res["engine_version"] is None


def test_line_id_atomic_lookup_only_never_claims_upstream(monkeypatch: pytest.MonkeyPatch):
    """If linetools AbsLine measurement fails, line_id must fall back to builtin_preview (never upstream)."""
    import types

    class _FakeLineList:
        def __init__(self, _name: str):
            pass

        def available_transitions(self, _wvlim, **_kwargs):
            return [{"name": "OVI 1031", "wrest": 1031.9261, "f": 0.13254, "gamma": 4.149e8}]

    class _FakeXSpec:
        @classmethod
        def from_tuple(cls, _t):
            return cls()

    class _BrokenAbsLine:
        def __init__(self, *args, **kwargs):
            raise RuntimeError("simulated AbsLine failure")

    fake_lt = types.ModuleType("linetools")
    fake_lists = types.ModuleType("linetools.lists")
    fake_ll = types.ModuleType("linetools.lists.linelist")
    fake_ll.LineList = _FakeLineList  # type: ignore[attr-defined]
    fake_spec = types.ModuleType("linetools.spectra")
    fake_xspec = types.ModuleType("linetools.spectra.xspectrum1d")
    fake_xspec.XSpectrum1D = _FakeXSpec  # type: ignore[attr-defined]
    fake_sl = types.ModuleType("linetools.spectralline")
    fake_sl.AbsLine = _BrokenAbsLine  # type: ignore[attr-defined]

    for mod_name, mod in [
        ("linetools", fake_lt),
        ("linetools.lists", fake_lists),
        ("linetools.lists.linelist", fake_ll),
        ("linetools.spectra", fake_spec),
        ("linetools.spectra.xspectrum1d", fake_xspec),
        ("linetools.spectralline", fake_sl),
    ]:
        monkeypatch.setitem(sys.modules, mod_name, mod)
    monkeypatch.setattr(usw, "_probe_module", lambda imp, _dist: (imp == "linetools", "0.3.2" if imp == "linetools" else None))

    wave, flux, err = _make_synthetic_ovi_spectrum(140)
    res = usw.handle_run_step(
        {
            "step": "line_id",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "z_abs": 0.226,
        }
    )
    assert res["engine_mode"] == "builtin_preview"
    assert res["provenance_label"] == "Built-in Preview"
    assert any("never labelled upstream" in w or "fallback" in w for w in res["warnings"])


def test_trident_and_salsa_reject_unconfined_paths(tmp_path: Path):
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    secret_h5 = outside / "secret.h5"
    secret_h5.write_bytes(b"not-a-real-h5")

    for step in ("trident_ray", "salsa_absorbers"):
        for key in ("snapshot_path", "ray_path"):
            with pytest.raises(ValueError, match="outside allowed"):
                usw.handle_run_step(
                    {
                        "step": step,
                        key: str(secret_h5),
                        "allowed_roots": [str(allowed)],
                        "ion_name": "H I",
                    }
                )


def test_real_specutils_load_spectrum_fits_wcs_and_table(tmp_path: Path):
    pytest.importorskip("specutils")
    astropy_fits = pytest.importorskip("astropy.io.fits")
    wave, flux, err = _make_synthetic_ovi_spectrum(120)

    # Tabular FITS with physical units -> read by real specutils.Spectrum.read
    tab_path = tmp_path / "specutils_cos.fits"
    cols = [
        astropy_fits.Column(name="WAVELENGTH", format="D", array=wave, unit="Angstrom"),
        astropy_fits.Column(name="FLUX", format="D", array=flux, unit="erg / (cm2 s Angstrom)"),
        astropy_fits.Column(name="ERROR", format="D", array=err, unit="erg / (cm2 s Angstrom)"),
    ]
    hdul = astropy_fits.HDUList(
        [astropy_fits.PrimaryHDU(), astropy_fits.BinTableHDU.from_columns(cols, name="SCI")]
    )
    hdul[0].header["OBJECT"] = "QSO_SPECUTILS"
    hdul.writeto(tab_path, overwrite=True)

    loaded = usw.handle_load_spectrum({"path": str(tab_path)})
    assert loaded["engine_mode"] == "upstream"
    assert loaded["engine_package"] == "specutils"
    assert loaded["provenance_label"] == "Native Upstream"
    assert loaded["metadata"]["reader"].startswith("specutils.")
    assert loaded["metadata"]["object_name"] == "QSO_SPECUTILS"
    assert len(loaded["wave_a"]) == 120
    assert loaded["wave_a"][0] == pytest.approx(float(wave[0]), rel=1e-5)

    # Plain CSV must remain builtin_preview (specutils did not parse it)
    csv_path = tmp_path / "plain.csv"
    csv_path.write_text(
        "wave_a,flux,err\n" + "\n".join(f"{w:.5f},{f:.6f},{e:.4f}" for w, f, e in zip(wave, flux, err)) + "\n",
        encoding="utf-8",
    )
    loaded_csv = usw.handle_load_spectrum({"path": str(csv_path)})
    assert loaded_csv["engine_mode"] == "builtin_preview"
    assert loaded_csv["provenance_label"] == "Built-in Preview"


def test_real_linetools_line_id_measures_ew_aodm_and_handoff():
    pytest.importorskip("linetools")
    wave, flux, err = _make_synthetic_ovi_spectrum(180)
    res = usw.handle_run_step(
        {
            "step": "line_id",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "continuum": np.ones_like(wave).tolist(),
            "z_abs": 0.226,
            "linelist": "ISM",
            "velocity_tol_kms": 150.0,
        }
    )
    assert res["engine_mode"] == "upstream"
    assert res["engine_package"] == "linetools"
    assert res["provenance_label"] == "Native Upstream"
    assert res["engine_version"] is not None
    assert res["summary"]["n_detected"] >= 1
    top = res["identified_lines"][0]
    assert top["detected"] is True
    assert top["ew_est_ma"] > 50.0
    assert top["ew_err_ma"] > 0.0
    assert top["log_n_aodm"] > 13.5
    assert res["handoff_abssystem"]["schema"] == "halosight.abssystem.v1"
    assert len(res["handoff_abssystem"]["lines"]) >= 1

    # Verify CLI subprocess stdout is clean JSON with zero linetools stdout chatter
    proc = subprocess.run(
        [sys.executable, str(WORKER), "--run-step"],
        input=json.dumps(
            {
                "step": "line_id",
                "wave_a": wave.tolist(),
                "flux": flux.tolist(),
                "err": err.tolist(),
                "z_abs": 0.226,
            }
        ),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    cli_out = json.loads(proc.stdout)
    assert cli_out["engine_mode"] == "upstream"
    assert cli_out["engine_package"] == "linetools"


def test_line_id_exported_script_handles_single_row_dict_and_relativistic_vel():
    wave = np.linspace(1485.0, 1495.0, 61)
    z_abs = 0.226
    obs_w = 1215.6701 * (1.0 + z_abs)
    vel = 299792.458 * ((wave / obs_w) ** 2 - 1.0) / ((wave / obs_w) ** 2 + 1.0)
    flux = np.exp(-0.9 * np.exp(-((vel / 25.0) ** 2)))
    err = np.full_like(wave, 0.03)
    res = usw.handle_run_step(
        {
            "step": "line_id",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "z_abs": z_abs,
            "linelist": "ISM",
            "velocity_tol_kms": 150.0,
        }
    )
    script = res["python_script"]
    assert "isinstance(avail, dict)" in script
    assert "for row in rows:" in script
    compile(script, "line_id_export.py", "exec")


def test_real_trident_and_salsa_on_real_lightray_hdf5(tmp_path: Path):
    yt = pytest.importorskip("yt")
    trident = pytest.importorskip("trident")
    pytest.importorskip("salsa")

    yt.set_log_level(50)
    n = 16
    grid_x = np.linspace(-1.0, 1.0, n)
    xx, yy, zz = np.meshgrid(grid_x, grid_x, grid_x, indexing="ij")
    r2 = xx**2 + yy**2 + zz**2
    dens = 1e-26 * np.exp(-r2 / 0.25) + 1e-29
    temp = 1.5e4 * np.ones((n, n, n))
    h_p0 = 1e-7 * np.exp(-r2 / 0.25) + 1e-11
    vx = 30e5 * xx
    vy = np.zeros((n, n, n))
    vz = np.zeros((n, n, n))
    ds = yt.load_uniform_grid(
        {
            ("gas", "density"): (dens, "g/cm**3"),
            ("gas", "temperature"): (temp, "K"),
            ("gas", "H_p0_number_density"): (h_p0, "cm**-3"),
            ("gas", "velocity_x"): (vx, "cm/s"),
            ("gas", "velocity_y"): (vy, "cm/s"),
            ("gas", "velocity_z"): (vz, "cm/s"),
        },
        (n, n, n),
        length_unit=(100.0, "kpc"),
        bbox=np.array([[0.0, 1.0], [0.0, 1.0], [0.0, 1.0]]),
    )
    ray_h5 = tmp_path / "ray0.h5"
    trident.make_simple_ray(
        ds,
        start_position=[0.05, 0.5, 0.5],
        end_position=[0.95, 0.5, 0.5],
        lines=["H I"],
        fields=[("gas", "density"), ("gas", "temperature"), ("gas", "H_p0_number_density")],
        ftype="gas",
        data_filename=str(ray_h5),
    )

    # 1. Real upstream trident_ray via CLI subprocess (checks clean JSON stdout too)
    tr_proc = subprocess.run(
        [sys.executable, str(WORKER), "--run-step"],
        input=json.dumps(
            {
                "step": "trident_ray",
                "ray_path": str(ray_h5),
                "allowed_roots": [str(tmp_path)],
                "ion_name": "H I",
                "rest_wave_a": 1215.6701,
                "z_abs": 0.0,
                "v_min_kms": -200.0,
                "v_max_kms": 200.0,
                "fwhm_kms": 17.0,
                "dlambda_a": 0.05,
            }
        ),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert tr_proc.returncode == 0, tr_proc.stderr
    tr_out = json.loads(tr_proc.stdout)
    assert tr_out["engine_mode"] == "upstream"
    assert tr_out["engine_package"] == "trident"
    assert tr_out["provenance_label"] == "Native Upstream"
    assert tr_out["summary"]["max_tau"] > 0.0
    assert tr_out["summary"]["min_flux"] < 0.99
    assert tr_out["handoff_spectrum"]["schema"] == "halosight.spectrum1d.v1"
    assert len(tr_out["ray_profiles"]["l_kpc"]) > 0

    # 2. Real upstream salsa_absorbers via CLI subprocess
    sa_proc = subprocess.run(
        [sys.executable, str(WORKER), "--run-step"],
        input=json.dumps(
            {
                "step": "salsa_absorbers",
                "ray_path": str(ray_h5),
                "allowed_roots": [str(tmp_path)],
                "ion_name": "H I",
                "velocity_res_kms": 10.0,
                "absorber_min_log_n": 12.0,
                "salsa_frac": 0.8,
            }
        ),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    assert sa_proc.returncode == 0, sa_proc.stderr
    sa_out = json.loads(sa_proc.stdout)
    assert sa_out["engine_mode"] == "upstream"
    assert sa_out["engine_package"] == "astro-salsa"
    assert sa_out["provenance_label"] == "Native Upstream"
    assert sa_out["summary"]["n_absorbers"] >= 1
    assert sa_out["absorbers"][0]["log_n"] >= 12.0
    assert sa_out["handoff_absorbers"]["schema"] == "halosight.salsa_absorbers.v1"
    assert "log_n" in sa_out["handoff_absorbers"]["csv"]


def test_r14_aodm_symmetric_profile_percentiles_zero_half_pixel_bias():
    rest_wave_a = 1215.6701
    for dv, half_n in [(2.5, 80), (18.0, 15)]:
        vel = np.arange(-half_n, half_n + 1, dtype=float) * dv
        wave = rest_wave_a * (1.0 + vel / usw.C_KMS)
        tau = 1.2 * np.exp(-0.5 * (vel / 20.0) ** 2)
        flux = np.exp(-tau)
        err = np.full_like(wave, 0.01)
        cont = np.ones_like(wave)

        out = usw.handle_run_step(
            {
                "step": "aodm",
                "wave_a": wave.tolist(),
                "flux": flux.tolist(),
                "err": err.tolist(),
                "continuum": cont.tolist(),
                "z_abs": 0.0,
                "ion_name": "H I 1215.67",
                "rest_wave_a": rest_wave_a,
                "f_osc": 0.4164,
                "v_min_kms": -150.0,
                "v_max_kms": 150.0,
            }
        )
        summary = out["summary"]
        assert abs(summary["v_50_kms"]) < 1e-6, f"dv={dv}: expected v_50=0, got {summary['v_50_kms']}"
        assert (
            abs(summary["v_05_kms"] + summary["v_95_kms"]) < 1e-6
        ), f"dv={dv}: expected v_05 + v_95 = 0, got {summary['v_05_kms']}, {summary['v_95_kms']}"


def test_r14_aodm_executes_installed_rbcodes_upstream_and_exports_v3_script(monkeypatch):
    import types

    rest_wave_a = 1031.9261
    z_abs = 0.226
    obs_c = rest_wave_a * (1.0 + z_abs)
    vel = np.linspace(-300.0, 300.0, 241)
    wave = obs_c * (1.0 + vel / usw.C_KMS)
    flux = np.exp(-0.9 * np.exp(-0.5 * (vel / 25.0) ** 2))
    err = np.full_like(wave, 0.02)
    cont = np.ones_like(wave)

    class FakeRbSpec:
        def __init__(self, w, f, e):
            self.flux_slice = np.asarray(f, dtype=float)
            self.error_slice = np.asarray(e, dtype=float)

        @classmethod
        def from_data(cls, w, f, e):
            return cls(w, f, e)

        def shift_spec(self, z):
            self.z = z

        def slice_spec(self, lam, vmin, vmax, use_vel=True):
            self.trans_wave = float(lam)

        def compute_EW(self, lam, vmin=-150.0, vmax=150.0, SNR=True):
            self.W = 0.195
            self.W_e = 0.011
            self.logN = 14.35
            self.logN_e = 0.03
            self.vel_centroid = -1.5
            self.v90 = 84.0
            self.fval = 0.13254
            self.trans_wave = float(lam)

    rb_mod = types.ModuleType("rbcodes")
    rb_mod.__version__ = "3.1.0-mock"
    guis_mod = types.ModuleType("rbcodes.GUIs")
    rb_spec_mod = types.ModuleType("rbcodes.GUIs.rb_spec")
    rb_spec_mod.rb_spec = FakeRbSpec

    monkeypatch.setitem(sys.modules, "rbcodes", rb_mod)
    monkeypatch.setitem(sys.modules, "rbcodes.GUIs", guis_mod)
    monkeypatch.setitem(sys.modules, "rbcodes.GUIs.rb_spec", rb_spec_mod)
    monkeypatch.setattr(
        usw,
        "_probe_module",
        lambda mod, dist: (True, "3.1.0-mock") if mod == "rbcodes" else (False, None),
    )

    out = usw.handle_run_step(
        {
            "step": "aodm",
            "wave_a": wave.tolist(),
            "flux": flux.tolist(),
            "err": err.tolist(),
            "continuum": cont.tolist(),
            "z_abs": z_abs,
            "ion_name": "O VI 1031.93",
            "rest_wave_a": rest_wave_a,
            "f_osc": 0.13254,
            "v_min_kms": -150.0,
            "v_max_kms": 150.0,
        }
    )
    assert out["engine_mode"] == "upstream"
    assert out["engine_package"] == "rbcodes"
    assert out["engine_version"] == "3.1.0-mock"
    assert out["provenance_label"] == "Native Upstream"
    assert out["summary"]["ew_rest_ma"] == 195.0
    assert out["summary"]["log_n_aodm"] == 14.35
    assert "from rbcodes.GUIs.rb_spec import rb_spec" in out["python_script"]
    assert "Legendre=" in out["python_script"]
    assert "f0=" not in out["python_script"]
    assert "from rbcodes.IGM" not in out["python_script"]


def test_extract_arrays_replaces_nonpositive_continuum() -> None:
    """Zero or negative continuum values must not survive into flux / continuum normalization."""
    wave = [1210.0 + 0.5 * i for i in range(20)]
    flux = [1.0 for _ in range(20)]
    cont = [1.0] * 10 + [0.0] + [-0.5] + [1.0] * 8
    _, _, _, clean_cont = usw._extract_arrays({"wave_a": wave, "flux": flux, "continuum": cont})
    assert np.all(np.isfinite(clean_cont))
    assert np.all(clean_cont > 0.0)

