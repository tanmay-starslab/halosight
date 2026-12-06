"""Unit tests for scripts/upstream_wave3d_worker.py."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

WORKER = Path(__file__).resolve().parents[1] / "upstream_wave3d_worker.py"
TOOLKITS = ["galpy", "pyneb", "linetools", "pynbody", "trident-yt"]


def _run_worker(mode: str, toolkit: str, payload: dict) -> dict:
    proc = subprocess.run(
        [sys.executable, str(WORKER), "--mode", mode, "--toolkit", toolkit],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(proc.stdout)


def test_probe_reports_all_five_toolkits():
    for tk in TOOLKITS:
        out = _run_worker("probe", tk, {})
        assert out["toolkit"] == tk
        assert out["env_group"] in ("dyn", "cgm")
        assert isinstance(out["packages"], list) and len(out["packages"]) >= 1
        assert isinstance(out["upstream_available"], bool)


def test_inspect_csv_and_json():
    with tempfile.TemporaryDirectory() as tmp:
        csv_path = Path(tmp) / "orbits.csv"
        csv_path.write_text("r_kpc,vr_kms,vt_kms\n8.2,-11.1,232.2\n10.5,4.0,218.0\n", encoding="utf-8")
        out = _run_worker("inspect", "galpy", {"file_path": str(csv_path), "filename": "orbits.csv", "max_rows": 4})
        assert out["format"] == "csv"
        assert out["columns"] == ["r_kpc", "vr_kms", "vt_kms"]
        assert out["row_count"] == 2
        assert len(out["preview_rows"]) == 2

        tsv_path = Path(tmp) / "spec.tsv"
        tsv_path.write_text("wavelength\tflux\tsigma\n1215.5\t0.98\t0.02\n1215.7\t0.42\t0.02\n", encoding="utf-8")
        tout = _run_worker("inspect", "linetools", {"file_path": str(tsv_path), "filename": "spec.tsv", "max_rows": 4})
        assert tout["format"] == "tsv"
        assert tout["columns"] == ["wavelength", "flux", "sigma"]
        assert tout["row_count"] == 2

        json_path = Path(tmp) / "lines.json"
        json_path.write_text(json.dumps([{"o3_4363_5007": 0.0085, "s2_6731_6716": 0.85}]), encoding="utf-8")
        jout = _run_worker("inspect", "pyneb", {"file_path": str(json_path), "filename": "lines.json", "max_rows": 4})
        assert jout["format"] == "json"
        assert jout["row_count"] == 1


def test_inspect_hdf5_when_h5py_available():
    try:
        import h5py  # type: ignore
        import numpy as np  # type: ignore
    except Exception:
        return
    with tempfile.TemporaryDirectory() as tmp:
        h5_path = Path(tmp) / "snap.hdf5"
        with h5py.File(h5_path, "w") as hf:
            grp = hf.create_group("PartType0")
            grp.create_dataset("Density", data=np.array([1e-26, 2e-26], dtype=float))
        out = _run_worker("inspect", "pynbody", {"file_path": str(h5_path), "filename": "snap.hdf5", "max_rows": 4})
        assert out["format"] == "hdf5"
        assert "PartType0" in out["hdf5_groups"]
        assert "PartType0/Density" in out["columns"]


def test_run_returns_honest_provenance_for_all_five_toolkits():
    for tk in TOOLKITS:
        out = _run_worker("run", tk, {"params": {}})
        assert out["engine_mode"] in ("upstream", "analytical_preview")
        assert out["env_group"] in ("dyn", "cgm")
        if out["engine_mode"] == "upstream":
            assert out["upstream_available"] is True
            assert isinstance(out["result"], dict)
        else:
            assert out["result"] is None
            assert isinstance(out["warnings"], list) and len(out["warnings"]) >= 1


def test_pyneb_and_yt_uploaded_tables_when_installed():
    probe_pyneb = _run_worker("probe", "pyneb", {})
    if probe_pyneb["upstream_available"]:
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / "neb_lines.csv"
            csv_path.write_text("o3_4363_5007,s2_6731_6716\n0.012,1.10\n", encoding="utf-8")
            out = _run_worker("run", "pyneb", {"file_path": str(csv_path), "params": {"primary_temp_diag": "oiii4363_5007"}})
            assert out["engine_mode"] == "upstream"
            assert out["result"]["input_source"] == "uploaded_table"
            assert out["result"]["uploaded_rows"] == 1
            assert out["result"]["te_k"] > 5000.0
            assert out["result"]["ne_cm3"] > 10.0

    probe_yt = _run_worker("probe", "trident-yt", {})
    if probe_yt["upstream_available"]:
        with tempfile.TemporaryDirectory() as tmp:
            ray_csv = Path(tmp) / "sightline.csv"
            ray_csv.write_text("density,temperature\n1.0e-27,3.0e5\n2.0e-27,4.0e5\n1.5e-27,3.5e5\n", encoding="utf-8")
            out = _run_worker("run", "trident-yt", {"file_path": str(ray_csv), "params": {"box_kpc": 200.0}})
            assert out["engine_mode"] == "upstream"
            assert out["result"]["input_source"] == "uploaded_sightline_table"
            assert out["result"]["uploaded_rows"] == 3
            assert out["result"]["mean_temperature_k"] > 1.0e5
