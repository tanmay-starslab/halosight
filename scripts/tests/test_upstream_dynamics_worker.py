#!/usr/bin/env python3
"""Unit and contract tests for scripts/upstream_dynamics_worker.py (Phase B4)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / "scripts" / "upstream_dynamics_worker.py"


def _run_worker(cmd: str, payload: dict | None = None) -> tuple[int, str, str]:
    proc = subprocess.run(
        [sys.executable, str(WORKER), cmd],
        input=json.dumps(payload) if payload is not None else None,
        text=True,
        capture_output=True,
        timeout=30,
        check=False,
    )
    return proc.returncode, proc.stdout, proc.stderr


def test_status_probes_all_eight_libraries() -> None:
    rc, out, err = _run_worker("status")
    assert rc == 0, err
    data = json.loads(out)
    assert "python_version" in data
    assert "any_upstream_installed" in data
    names = {lib["name"] for lib in data["libraries"]}
    for expected in ("agama", "galax", "gala", "galpy", "halox", "colossus", "jax", "astropy"):
        assert expected in names


def test_load_ic_cartesian_and_icrs_csv(tmp_path: Path) -> None:
    cart_file = tmp_path / "cart.csv"
    cart_file.write_text(
        "label,x,y,z,vx,vy,vz\n"
        "Solar,-8.122,0.0,0.021,12.9,245.6,7.78\n"
        "Halo,-15.0,2.5,6.0,50.0,-180.0,-40.0\n",
        encoding="utf-8",
    )
    rc, out, err = _run_worker("load-ic", {"path": str(cart_file), "frame": "auto"})
    assert rc == 0, err
    data = json.loads(out)
    assert data["detected_frame"] == "galactocentric_cartesian"
    assert data["count"] == 2
    assert data["stars"][0]["label"] == "Solar"
    assert abs(data["stars"][0]["x_kpc"] - (-8.122)) < 1e-4

    icrs_file = tmp_path / "icrs.csv"
    icrs_file.write_text(
        "name,ra,dec,dist,pmra,pmdec,rv\n"
        "GD1_Star,148.5,36.2,8.4,-4.2,-12.5,-24.0\n",
        encoding="utf-8",
    )
    rc2, out2, err2 = _run_worker("load-ic", {"path": str(icrs_file), "frame": "icrs"})
    assert rc2 == 0, err2
    data2 = json.loads(out2)
    assert data2["detected_frame"] == "icrs_to_galactocentric"
    assert data2["count"] == 1
    assert data2["stars"][0]["r_kpc"] > 1.0


def test_run_orbit_and_actions_conserve_energy() -> None:
    rc, out, err = _run_worker(
        "run",
        {
            "engine": "agama",
            "workflow": "actions",
            "t_max_gyr": 1.2,
            "n_steps": 240,
        },
    )
    assert rc == 0, err
    data = json.loads(out)
    assert data["engine_mode"] in ("upstream", "builtin_preview")
    assert len(data["orbits"]) == 3
    assert len(data["actions"]) == 3
    assert data["summary"]["max_energy_drift_rel"] < 1e-2
    assert 150.0 < data["summary"]["v_circ_solar_kms"] < 300.0
    assert "import agama" in data["reproducible_script"]
    assert "Vasiliev2019Agama" in data["bibtex"]


def test_run_tidal_stream_and_hmf() -> None:
    rc_s, out_s, err_s = _run_worker(
        "run",
        {
            "engine": "gala",
            "workflow": "stream",
            "t_max_gyr": 0.8,
            "n_steps": 140,
            "n_stream_particles": 80,
        },
    )
    assert rc_s == 0, err_s
    data_s = json.loads(out_s)
    assert len(data_s["stream"]) == 80
    arms = {p["arm"] for p in data_s["stream"]}
    assert arms == {"leading", "trailing"}
    assert "gala" in data_s["reproducible_script"]

    rc_h, out_h, err_h = _run_worker(
        "run",
        {
            "engine": "colossus",
            "workflow": "hmf",
            "cosmology": {
                "z": 0.5,
                "log10_m_min": 10.0,
                "log10_m_max": 15.0,
                "n_mass_bins": 25,
                "hmf_model": "tinker08",
            },
        },
    )
    assert rc_h == 0, err_h
    data_h = json.loads(out_h)
    assert len(data_h["hmf"]) == 25
    # HMF decreases steeply from 10^10 to 10^15 M_sun
    assert data_h["hmf"][0]["dn_dlog10m_mpc3"] > data_h["hmf"][-1]["dn_dlog10m_mpc3"] * 1e4
    assert "colossus" in data_h["reproducible_script"]


@pytest.mark.parametrize("engine", ["agama", "galax", "gala", "galpy", "halox", "colossus"])
def test_reproducible_script_generated_for_every_engine(engine: str) -> None:
    wf = "hmf" if engine in ("colossus", "halox") else "orbit"
    rc, out, err = _run_worker("run", {"engine": engine, "workflow": wf, "t_max_gyr": 0.4, "n_steps": 64})
    assert rc == 0, err
    data = json.loads(out)
    assert data["engine_requested"] == engine
    assert data["reproducible_script"].startswith("#!/usr/bin/env python3")
    assert "@" in data["bibtex"]
