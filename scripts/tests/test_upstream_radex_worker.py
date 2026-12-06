"""Tests for scripts/upstream_radex_worker.py (real pythonradex execution & LAMDA/SLED upload parsing)."""

from __future__ import annotations

import base64
import importlib.util
import io
import json
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKER_PATH = REPO_ROOT / "scripts" / "upstream_radex_worker.py"


def _load_worker():
    spec = importlib.util.spec_from_file_location("upstream_radex_worker", WORKER_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_synthesize_and_parse_lamda_datafile() -> None:
    mod = _load_worker()
    dat = mod.synthesize_lamda_datafile("co", 85.0)
    assert "!MOLECULE" in dat
    assert "!NUMBER OF ENERGY LEVELS" in dat
    assert "!NUMBER OF RADIATIVE TRANSITIONS" in dat

    parsed = mod.parse_lamda_dat(dat, "co_synth.dat")
    assert parsed["kind"] == "lamda_dat"
    assert parsed["molecule_name"] == "CO"
    assert parsed["n_levels"] >= 13
    assert parsed["n_transitions"] >= 12
    assert parsed["freq_min_ghz"] == pytest.approx(115.271, abs=0.05)


def test_parse_upload_csv_json_and_lamda_dat() -> None:
    mod = _load_worker()

    # 1. Observed SLED CSV
    csv_text = "j_upper,flux_cgs,uncertainty\n1,1.2e-7,1.0e-8\n2,8.5e-7,5.0e-8\n3,2.1e-6,2.0e-7\n"
    res_csv = mod.parse_upload({
        "filename": "arp220_co_sled.csv",
        "content_base64": base64.b64encode(csv_text.encode()).decode(),
    })
    assert res_csv["kind"] == "observed_sled"
    assert res_csv["row_count"] == 3
    assert res_csv["observed_sled"][0]["j_upper"] == 1
    assert res_csv["observed_sled"][0]["flux_cgs"] == pytest.approx(1.2e-7)

    # 2. Observed SLED JSON
    json_payload = json.dumps([
        {"j_upper": 1, "integrated_intensity_k_kms": 45.0, "uncertainty": 3.0},
        {"j_upper": 2, "integrated_intensity_k_kms": 90.0, "uncertainty": 5.0},
    ])
    res_json = mod.parse_upload({
        "filename": "sled.json",
        "content_base64": base64.b64encode(json_payload.encode()).decode(),
    })
    assert res_json["kind"] == "observed_sled"
    assert res_json["row_count"] == 2

    # 3. LAMDA .dat
    dat_text = mod.synthesize_lamda_datafile("hcn", 35.0)
    res_dat = mod.parse_upload({
        "filename": "hcn.dat",
        "content_base64": base64.b64encode(dat_text.encode()).decode(),
    })
    assert res_dat["kind"] == "lamda_dat"
    assert res_dat["molecule_name"] == "HCN"


def test_parse_upload_fits_table() -> None:
    astropy_fits = pytest.importorskip("astropy.io.fits")
    np = pytest.importorskip("numpy")
    mod = _load_worker()

    col1 = astropy_fits.Column(name="j_upper", format="K", array=np.array([1, 2, 3]))
    col2 = astropy_fits.Column(name="flux_cgs", format="D", array=np.array([1.0e-7, 7.0e-7, 1.8e-6]))
    col3 = astropy_fits.Column(name="uncertainty", format="D", array=np.array([1.0e-8, 5.0e-8, 1.0e-7]))
    hdu = astropy_fits.BinTableHDU.from_columns([col1, col2, col3])
    buf = io.BytesIO()
    astropy_fits.HDUList([astropy_fits.PrimaryHDU(), hdu]).writeto(buf)

    res = mod.parse_upload({
        "filename": "observed_sled.fits",
        "content_base64": base64.b64encode(buf.getvalue()).decode(),
    })
    assert res["kind"] == "observed_sled"
    assert res["row_count"] == 3
    assert res["observed_sled"][2]["j_upper"] == 3


def test_run_upstream_pythonradex_all_geometries_and_custom_lamda() -> None:
    pytest.importorskip("pythonradex")
    mod = _load_worker()

    for geom in ("lvg", "uniform_sphere", "plane_parallel_slab"):
        out = mod.run_upstream_pythonradex({
            "molecule": "co",
            "geometry": geom,
            "t_kin_k": 85.0,
            "log_n_h2": 4.3,
            "log_col_density": 18.0,
            "line_width_kms": 10.0,
            "t_bg_k": 2.7255,
        })
        assert out["engine_mode"] == "upstream"
        assert out["engine_used"] == "upstream_pythonradex"
        assert out["summary"]["converged"] is True
        assert len(out["transitions"]) == 12
        assert abs(out["summary"]["population_sum"] - 1.0) < 1e-6

    # Custom uploaded LAMDA .dat + observed SLED comparison
    custom_dat = mod.synthesize_lamda_datafile("hcn", 35.0)
    out_custom = mod.run_upstream_pythonradex({
        "molecule": "hcn",
        "geometry": "uniform_sphere",
        "t_kin_k": 35.0,
        "log_n_h2": 5.5,
        "log_col_density": 14.5,
        "line_width_kms": 3.0,
        "t_bg_k": 2.7255,
        "lamda_dat_content": custom_dat,
        "lamda_filename": "custom_hcn.dat",
        "observed_sled": [
            {"j_upper": 1, "t_r_k": 10.0, "uncertainty": 1.0},
            {"j_upper": 2, "t_r_k": 8.0, "uncertainty": 1.0},
        ],
    })
    assert out_custom["collision_rate_model"] == "uploaded_lamda_table"
    assert out_custom["observed_comparison"] is not None
    assert out_custom["observed_comparison"]["matched_lines"] == 2
    assert out_custom["observed_comparison"]["reduced_chi2"] is not None
