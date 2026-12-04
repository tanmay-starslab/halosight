#!/usr/bin/env python3
"""Unit and CLI contract tests for Phase B3 scripts/upstream_rt_worker.py."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import upstream_rt_worker as worker  # noqa: E402


def test_probe_status_returns_all_six_engines_and_dependencies() -> None:
    st = worker.probe_status()
    assert st["python_available"] is True
    assert st["worker_script_ready"] is True
    ids = [e["id"] for e in st["engines"]]
    assert ids == ["cloudy", "pyneb", "rascas", "powderday", "thor", "smart"]
    for dep in ("astropy", "scipy", "numpy"):
        assert dep in st["dependencies"]
        assert "available" in st["dependencies"][dep]
    # Ensure no raw host path separators leak in executable field
    for eng in st["engines"]:
        if eng["executable"] is not None:
            assert "/" not in eng["executable"]
            assert "\\" not in eng["executable"]


@pytest.mark.parametrize(
    ("engine", "expected_file", "expected_snippet"),
    [
        ("cloudy", "cloudy.in", "hden -2.500 log"),
        ("pyneb", "run_pyneb.py", "import pyneb as pn"),
        ("rascas", "params_RASCAS.cfg", "[PhotonsFromStars]"),
        ("powderday", "parameters_model.py", "dust_grid_type = 'dtm'"),
        ("thor", "thor_config.toml", "[radiative_transfer]"),
        ("smart", "smart_config.yaml", "wavelength_grid_um:"),
    ],
)
def test_generate_deck_all_six_engines(
    engine: str, expected_file: str, expected_snippet: str
) -> None:
    resp = worker.generate_deck(
        {
            "engine": engine,
            "cloudy_version": "c23",
            "model_name": "unit_test_model",
            "log_hden": -2.5,
            "log_u": -1.8,
            "log_z_solar": -0.4,
            "redshift": 1.2,
        }
    )
    assert resp["engine"] == engine
    assert resp["filename"] == expected_file
    assert expected_snippet in resp["deck_text"]
    assert resp["reproducible_script"].strip()
    assert "@article{" in resp["bibtex"]


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"engine": "cloudy", "model_name": "bad; rm -rf /"},
        {"engine": "cloudy", "model_name": "bad$(whoami)"},
        {"engine": "cloudy", "model_name": "bad\nline"},
        {"engine": "nonexistent_engine"},
        {"engine": "cloudy", "cloudy_version": "c99"},
        {"engine": "cloudy", "radiation_field": "evil_rf"},
        {"engine": "cloudy", "log_hden": float("nan")},
        {"engine": "cloudy", "log_u": 42.0},
        {"engine": "rascas", "n_photons": 5},
    ],
)
def test_validate_params_rejects_injection_and_out_of_range(bad_payload: dict) -> None:
    with pytest.raises(ValueError):
        worker.validate_params(bad_payload)


def test_run_pipeline_returns_provenance_and_physics_tables() -> None:
    res = worker.run_pipeline(
        {
            "engine": "cloudy",
            "prefer_upstream": False,
            "params": {
                "engine": "cloudy",
                "log_hden": -2.0,
                "log_u": -2.0,
                "log_z_solar": -0.5,
                "redshift": 0.5,
            },
        }
    )
    assert res["engine"] == "cloudy"
    assert res["engine_mode"] == "builtin_preview"
    assert len(res["cooling_curve"]) >= 20
    assert len(res["ionization_fractions"]) >= 6
    assert len(res["line_ratios"]) >= 8
    assert len(res["emergent_spectrum"]) >= 20
    assert res["summary"]["equilibrium_temp_k"] > 0
    assert 0.0 < res["summary"]["escape_fraction"] <= 1.0


def test_run_pipeline_rascas_emergent_spectrum_is_velocity_space() -> None:
    res = worker.run_pipeline(
        {
            "engine": "rascas",
            "prefer_upstream": False,
            "params": {"engine": "rascas", "v_exp_kms": 200.0, "tau_dust": 0.3},
        }
    )
    assert res["engine"] == "rascas"
    assert res["emergent_spectrum"][0]["coord_unit"] == "km/s"


def test_cli_status_and_generate_deck_roundtrip() -> None:
    script = ROOT / "scripts" / "upstream_rt_worker.py"
    p1 = subprocess.run(
        [sys.executable, str(script), "status"],
        capture_output=True,
        text=True,
        check=True,
        timeout=10,
    )
    data1 = json.loads(p1.stdout)
    assert len(data1["engines"]) == 6

    p2 = subprocess.run(
        [sys.executable, str(script), "generate-deck"],
        input=json.dumps({"engine": "cloudy", "cloudy_version": "c17", "model_name": "cli_test"}),
        capture_output=True,
        text=True,
        check=True,
        timeout=10,
    )
    data2 = json.loads(p2.stdout)
    assert data2["filename"] == "cloudy.in"
    assert "CLOUDY c17" in data2["deck_text"]


def test_cloudy_fg20_emits_distinct_non_hm12_continuum() -> None:
    hm12 = worker.generate_deck({"engine": "cloudy", "radiation_field": "hm12", "redshift": 2.5})
    fg20 = worker.generate_deck({"engine": "cloudy", "radiation_field": "fg20", "redshift": 2.5})
    assert "table HM12 redshift 2.500" in hm12["deck_text"]
    assert "table HM12" not in fg20["deck_text"]
    assert "interpolate " in fg20["deck_text"]
    assert "continue " in fg20["deck_text"]


def test_run_pipeline_honors_custom_pyneb_deck_and_builds_matching_driver() -> None:
    custom_pyneb = (
        "import pyneb as pn\n"
        "Te = 16500.0\n"
        "ne = 850.0\n"
        "print('custom pyneb deck')\n"
    )
    res = worker.run_pipeline(
        {
            "engine": "pyneb",
            "prefer_upstream": False,
            "deck_text": custom_pyneb,
            "params": {"engine": "pyneb", "temperature_k": 9000.0, "electron_density_cm3": 50.0},
        }
    )
    assert res["summary"]["equilibrium_temp_k"] == pytest.approx(16500.0)
    assert res["summary"]["electron_density_cm3"] == pytest.approx(850.0)
    assert res["reproducible_script"] == custom_pyneb

    # Reject custom PyNeb decks missing numeric Te/ne assignments
    with pytest.raises(ValueError, match="Te"):
        worker.run_pipeline(
            {
                "engine": "pyneb",
                "prefer_upstream": False,
                "deck_text": "import pyneb as pn\nprint('no params')\n",
                "params": {"engine": "pyneb"},
            }
        )


def test_run_pipeline_reproducible_script_embeds_submitted_custom_deck() -> None:
    custom_cloudy = 'title "edited_custom"\nhden -1.234 log\nstop column density 20.100\n'
    res = worker.run_pipeline(
        {
            "engine": "cloudy",
            "prefer_upstream": False,
            "deck_text": custom_cloudy,
            "params": {"engine": "cloudy", "model_name": "edited_custom", "log_hden": -3.0},
        }
    )
    assert res["deck_text"] == custom_cloudy
    assert "hden -1.234 log" in res["reproducible_script"]
    assert "hden -3.000 log" not in res["reproducible_script"]


def test_probe_status_never_claims_upstream_for_engines_without_a_run_path(monkeypatch) -> None:
    """RASCAS, Powderday, THOR and SMART have no execution path in run_pipeline(), so an installed
    package must not advertise upstream as the default mode (89C honest labelling)."""
    monkeypatch.setattr(worker, "_pkg_version", lambda *_a, **_k: (True, "9.9.9"))
    monkeypatch.setattr(worker, "_find_binary", lambda *_a, **_k: (True, "/opt/bin/x", "x"))
    monkeypatch.setattr(worker, "_probe_binary_version", lambda *_a, **_k: "9.9.9")
    modes = {e["id"]: e["default_mode"] for e in worker.probe_status()["engines"]}
    assert modes == {
        "cloudy": "upstream",
        "pyneb": "upstream",
        "rascas": "builtin_preview",
        "powderday": "builtin_preview",
        "thor": "builtin_preview",
        "smart": "builtin_preview",
    }
