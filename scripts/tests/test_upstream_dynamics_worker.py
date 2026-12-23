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
        timeout=600,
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
    for expected in ("agama", "galax", "gala", "galpy", "halox", "colossus", "emcee", "dynesty", "jax", "astropy"):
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


def test_hmf_preview_implements_watson13_and_honors_mdef() -> None:
    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    tinker_200m = udw._compute_hmf_preview({"z": 0.0, "hmf_model": "tinker08", "mdef": "200m", "n_mass_bins": 20})
    watson_200m = udw._compute_hmf_preview({"z": 0.0, "hmf_model": "watson13", "mdef": "200m", "n_mass_bins": 20})
    tinker_200c = udw._compute_hmf_preview({"z": 0.0, "hmf_model": "tinker08", "mdef": "200c", "n_mass_bins": 20})
    tinker_vir = udw._compute_hmf_preview({"z": 0.0, "hmf_model": "tinker08", "mdef": "vir", "n_mass_bins": 20})
    watson_200c = udw._compute_hmf_preview({"z": 0.0, "hmf_model": "watson13", "mdef": "200c", "n_mass_bins": 20})

    # Watson13 must not silently compute Tinker08
    assert any(a["dn_dlog10m_mpc3"] != b["dn_dlog10m_mpc3"] for a, b in zip(tinker_200m, watson_200m))
    # Changing mdef must change HMF values (200m vs vir vs 200c)
    assert any(a["dn_dlog10m_mpc3"] != b["dn_dlog10m_mpc3"] for a, b in zip(tinker_200m, tinker_200c))
    assert any(a["dn_dlog10m_mpc3"] != b["dn_dlog10m_mpc3"] for a, b in zip(tinker_200m, tinker_vir))
    assert any(a["dn_dlog10m_mpc3"] != b["dn_dlog10m_mpc3"] for a, b in zip(watson_200m, watson_200c))


def test_agama_pot_dict_preserves_isothermal_and_jaffe() -> None:
    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    iso = udw._agama_pot_dict({"kind": "isothermal", "mass_msun": 1.0e11, "scale_a_kpc": 5.0})
    assert iso["type"] == "Logarithmic"
    assert iso["scaleRadius"] == 5.0
    assert iso["v0"] > 0.0

    jaffe = udw._agama_pot_dict({"kind": "jaffe", "mass_msun": 2.0e10, "scale_a_kpc": 1.2})
    assert jaffe["type"] == "Spheroid"
    assert jaffe["alpha"] == 1.0 and jaffe["beta"] == 4.0 and jaffe["gamma"] == 2.0

    with pytest.raises(ValueError):
        udw._agama_pot_dict({"kind": "unknown_profile", "mass_msun": 1.0e10, "scale_a_kpc": 1.0})


def test_halox_never_relabels_colossus_and_dynamics_engines_dispatch(monkeypatch: pytest.MonkeyPatch) -> None:
    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    # If colossus returns an upstream HMF, requesting halox must NOT call colossus or relabel it as halox
    def fake_colossus(_cfg: dict) -> tuple[list[dict], str]:
        return udw._compute_hmf_preview({"n_mass_bins": 16}), "1.3.5"

    monkeypatch.setattr(udw, "_try_run_upstream_colossus_hmf", fake_colossus)
    monkeypatch.setattr(udw, "_try_run_upstream_halox_hmf", lambda _cfg: None)
    res_hx = udw.handle_run({"engine": "halox", "workflow": "hmf", "cosmology": {"n_mass_bins": 16}})
    assert res_hx["engine_mode"] == "builtin_preview"
    assert res_hx["upstream_version"] is None
    assert "halox" in (res_hx["fallback_reason"] or "")

    # Gala, galpy, and galax must dispatch to their own native hooks when available
    fake_orbits, fake_actions = udw._integrate_leapfrog_batch(
        udw.default_potential_components(), udw.default_initial_conditions()[:1], 0.3, 48
    )
    for eng, fn_name in (
        ("gala", "_try_run_upstream_gala"),
        ("galpy", "_try_run_upstream_galpy"),
        ("galax", "_try_run_upstream_galax"),
    ):
        monkeypatch.setattr(udw, fn_name, lambda *args, _e=eng: (fake_orbits, fake_actions, f"9.9-{_e}"))
        res = udw.handle_run({"engine": eng, "workflow": "orbit", "t_max_gyr": 0.3, "n_steps": 48})
        assert res["engine_mode"] == "upstream", f"{eng} did not dispatch natively"
        assert res["engine_used"] == eng
        assert res["upstream_version"] == f"9.9-{eng}"


def test_try_run_upstream_agama_native_dispatch_with_mock_module(monkeypatch: pytest.MonkeyPatch) -> None:
    import math
    import types
    import numpy as np

    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    recorded: dict = {}

    class FakePotential:
        def __init__(self, *pot_dicts: dict) -> None:
            recorded["pot_dicts"] = pot_dicts

        def potential(self, xyz: np.ndarray) -> np.ndarray:
            r = np.linalg.norm(xyz, axis=1)
            return -1.5e5 / np.maximum(r, 0.5)

    class FakeActionFinder:
        def __init__(self, pot: FakePotential) -> None:
            self.pot = pot

        def __call__(self, ic_mat: np.ndarray, angles: bool = False, frequencies: bool = True):
            n = ic_mat.shape[0]
            # Agama returns (J_r, J_z, J_phi) and (Omega_r, Omega_z, Omega_phi)
            acts = np.tile(np.array([[22.5, 6.2, 1850.0]]), (n, 1))
            freqs = np.tile(np.array([[36.0, 61.0, 27.5]]), (n, 1))
            return acts, freqs

    def fake_set_units(**kwargs: float) -> None:
        recorded["units"] = kwargs

    def fake_orbit(ic: np.ndarray, potential: FakePotential, time: float, trajsize: int):
        times = np.linspace(0.0, time, trajsize)
        phi = np.linspace(0.0, 2.0 * math.pi, trajsize)
        r0 = max(float(np.hypot(ic[0], ic[1])), 1.0)
        traj = np.zeros((trajsize, 6), dtype=float)
        traj[:, 0] = r0 * np.cos(phi)
        traj[:, 1] = r0 * np.sin(phi)
        traj[:, 2] = 0.2 * np.sin(2.0 * phi)
        traj[:, 3] = -220.0 * np.sin(phi)
        traj[:, 4] = 220.0 * np.cos(phi)
        traj[:, 5] = 12.0 * np.cos(2.0 * phi)
        return times, traj

    fake_agama = types.ModuleType("agama")
    fake_agama.__version__ = "1.0.9-mock"  # type: ignore[attr-defined]
    fake_agama.setUnits = fake_set_units  # type: ignore[attr-defined]
    fake_agama.Potential = FakePotential  # type: ignore[attr-defined]
    fake_agama.ActionFinder = FakeActionFinder  # type: ignore[attr-defined]
    fake_agama.orbit = fake_orbit  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "agama", fake_agama)
    monkeypatch.setattr(
        udw,
        "probe_library",
        lambda name, _mod=None: (True, "1.0.9-mock") if name == "agama" else (False, None),
    )

    c_nfw = 12.0
    fc = math.log(1.0 + c_nfw) - c_nfw / (1.0 + c_nfw)
    m_scale = 1.1e12
    m_vir = m_scale * fc

    res = udw.handle_run(
        {
            "engine": "agama",
            "workflow": "actions",
            "potential_components": [
                {"name": "bulge", "kind": "hernquist", "mass_msun": 9.0e9, "scale_a_kpc": 0.7, "scale_b_kpc": 0.0},
                {"name": "disk", "kind": "miyamoto_nagai", "mass_msun": 5.5e10, "scale_a_kpc": 3.0, "scale_b_kpc": 0.35},
                {"name": "halo", "kind": "nfw", "mass_msun": m_vir, "scale_a_kpc": 18.0, "scale_b_kpc": 0.0, "concentration": c_nfw},
            ],
            "initial_conditions": [
                {"label": "solar", "x_kpc": 8.2, "y_kpc": 0.0, "z_kpc": 0.02, "vx_kms": 11.1, "vy_kms": 228.0, "vz_kms": 7.25}
            ],
            "t_max_gyr": 0.5,
            "n_steps": 64,
        }
    )

    assert res["engine_mode"] == "upstream"
    assert res["engine_used"] == "agama"
    assert res["upstream_version"] == "1.0.9-mock"
    assert recorded["units"] == {"mass": 1.0, "length": 1.0, "velocity": 1.0}
    nfw_dict = [d for d in recorded["pot_dicts"] if d["type"] == "NFW"][0]
    assert math.isclose(nfw_dict["mass"], m_scale, rel_tol=1e-9)
    assert len(res["actions"]) == 1
    assert math.isclose(res["actions"][0]["j_r_kpc_kms"], 22.5, rel_tol=1e-6)
    assert math.isclose(res["actions"][0]["j_z_kpc_kms"], 6.2, rel_tol=1e-6)
    assert math.isclose(res["actions"][0]["l_z_kpc_kms"], 1850.0, rel_tol=1e-6)


def test_reproducible_script_matches_selected_workflow() -> None:
    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    # Cross-capability: colossus + orbit must NOT emit an HMF script
    res_co = udw.handle_run({"engine": "colossus", "workflow": "orbit", "t_max_gyr": 0.3, "n_steps": 48})
    assert "mass_function" not in res_co["reproducible_script"]
    assert "workflow=orbit" in res_co["reproducible_script"]

    # Cross-capability: agama + hmf must emit an HMF script, not agama.orbit
    res_ah = udw.handle_run({"engine": "agama", "workflow": "hmf", "cosmology": {"n_mass_bins": 16}})
    assert "workflow=hmf" in res_ah["reproducible_script"]
    assert "agama.orbit" not in res_ah["reproducible_script"]

    # halox + hmf must reference halox, not colossus
    res_hh = udw.handle_run({"engine": "halox", "workflow": "hmf", "cosmology": {"n_mass_bins": 16}})
    assert "import halox" in res_hh["reproducible_script"]
    assert "colossus" not in res_hh["reproducible_script"]


def test_b4_phys_01_upstream_action_summarizer_positive_and_no_np_trapz() -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    # Ensure deprecated np.trapz is not used anywhere in upstream_dynamics_worker.py
    src = (ROOT / "scripts" / "upstream_dynamics_worker.py").read_text(encoding="utf-8")
    assert "np.trapz" not in src

    # Construct a realistic eccentric + vertically oscillating orbit spanning >2 cycles
    t = np.linspace(0.0, 2.0, 400)
    r_cyl = 8.5 + 1.5 * np.cos(2.0 * np.pi * 3.0 * t)
    phi_ang = 2.0 * np.pi * 2.5 * t
    x = r_cyl * np.cos(phi_ang)
    y = r_cyl * np.sin(phi_ang)
    z = 0.8 * np.sin(2.0 * np.pi * 4.0 * t)
    dt_kpc = (t[1] - t[0]) * udw.KMS_GYR_TO_KPC
    vx = np.gradient(x, dt_kpc)
    vy = np.gradient(y, dt_kpc)
    vz = np.gradient(z, dt_kpc)
    phi_pot = np.full_like(t, -1.5e5)

    _, act = udw._summarize_upstream_orbit_and_actions("ecc_test", t, x, y, z, vx, vy, vz, phi_pot)
    assert act["j_r_kpc_kms"] > 10.0, f"expected positive radial action, got {act['j_r_kpc_kms']}"
    assert act["j_z_kpc_kms"] > 1.0, f"expected positive vertical action, got {act['j_z_kpc_kms']}"
    assert act["omega_r_kms_kpc"] > 0.0 and act["omega_z_kms_kpc"] > 0.0


def test_b4_phys_02_reproducible_scripts_cylindrical_galpy_and_user_potential() -> None:
    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    custom_comps = [
        {"name": "custom_disk", "kind": "miyamoto_nagai", "mass_msun": 5.5e10, "scale_a_kpc": 3.2, "scale_b_kpc": 0.35},
        {"name": "custom_halo", "kind": "nfw", "mass_msun": 9.2e11, "scale_a_kpc": 18.0, "concentration": 11.0},
    ]
    ic = [{"label": "Solar", "x_kpc": -8.122, "y_kpc": 0.0, "z_kpc": 0.021, "vx_kms": 12.9, "vy_kms": 245.6, "vz_kms": 7.78}]

    galpy_script = udw.build_reproducible_script("galpy", "orbit", custom_comps, ic, 1.5, 200, {})
    assert "MWPotential2014" not in galpy_script
    assert "custom_disk" in galpy_script
    assert "Orbit([8.122000 * u.kpc" in galpy_script  # positive cylindrical R, never -8.122

    gala_script = udw.build_reproducible_script("gala", "stream", custom_comps, ic, 1.5, 200, {}, progenitor_mass_msun=4.5e5)
    assert "MilkyWayPotential2022" not in gala_script
    assert "custom_halo" in gala_script
    assert "450000" in gala_script or "4.5e+05" in gala_script

    galax_script = udw.build_reproducible_script("galax", "orbit", custom_comps, ic, 1.5, 200, {})
    assert "gp.MilkyWayPotential()" not in galax_script
    assert "custom_disk" in galax_script


def test_b4_phys_03_04_analytical_disk_density_and_tinker10_mdef_bias() -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    # B4-PHYS-03: Miyamoto-Nagai disk analytical midplane density must be strictly positive at all radii
    mn_only = [{"name": "disk", "kind": "miyamoto_nagai", "mass_msun": 6.5e10, "scale_a_kpc": 3.0, "scale_b_kpc": 0.28}]
    prof = udw._compute_potential_profile(mn_only, n_radial=24)
    assert all(p["rho_msun_kpc3"] > 0.0 for p in prof)
    # Exact check at R=0.3, z=0: rho = (b^2 M / 4 pi) * (a R^2 + (a+3b)(a+b)^2) / ((R^2+(a+b)^2)^2.5 * b^3)
    rho_direct = float(udw._component_density(mn_only[0], np.array([0.3]), np.array([0.0]), np.array([0.0]))[0])
    assert prof[0]["rho_msun_kpc3"] == pytest.approx(rho_direct, rel=1e-3)

    # B4-PHYS-04: Tinker et al. (2010) bias must respond to mdef changes, while c_200 stays consistent (200c)
    rows_200m = udw._compute_hmf_preview({"z": 0.0, "hmf_model": "tinker08", "mdef": "200m", "n_mass_bins": 16})
    rows_200c = udw._compute_hmf_preview({"z": 0.0, "hmf_model": "tinker08", "mdef": "200c", "n_mass_bins": 16})
    b_200m = [r["bias"] for r in rows_200m]
    b_200c = [r["bias"] for r in rows_200c]
    assert any(abs(a - b) > 1e-3 for a, b in zip(b_200m, b_200c)), "Tinker10 bias must depend on mdef"
    c_200m = [r["c_200"] for r in rows_200m]
    c_200c = [r["c_200"] for r in rows_200c]
    assert c_200m == pytest.approx(c_200c, rel=1e-6), "c_200 must stay consistent (200c) across mdef"


def test_colossus_hmf_executes_upstream_when_installed() -> None:
    """89C: the colossus route used a non-existent Cosmology.lagrangianR and always fell back."""
    pytest.importorskip("colossus")
    rc, out, err = _run_worker("run", {"engine": "colossus", "workflow": "hmf"})
    assert rc == 0, err
    res = json.loads(out)
    assert res["engine_mode"] == "upstream", res.get("fallback_reason")
    assert all(r["sigma_m"] > 0 for r in res["hmf"])


def test_galpy_orbit_executes_upstream_when_installed() -> None:
    """89C: galpy returns floats unless quantity=True, so .to_value() failed and the route fell back."""
    pytest.importorskip("galpy")
    ic = {"label": "solar", "x_kpc": -8.122, "y_kpc": 0.0, "z_kpc": 0.021, "vx_kms": 12.9, "vy_kms": 245.6, "vz_kms": 7.78}
    payload = {"engine": "galpy", "workflow": "orbit", "t_max_gyr": 0.5, "n_steps": 64, "initial_conditions": [ic]}
    rc, out, err = _run_worker("run", payload)
    assert rc == 0, err
    res = json.loads(out)
    assert res["engine_mode"] == "upstream", res.get("fallback_reason")
    orb = res["orbits"][0]
    lz = ic["x_kpc"] * ic["vy_kms"] - ic["y_kpc"] * ic["vx_kms"]
    assert orb["lz_kpc_kms"] == pytest.approx(lz, rel=1e-3)


def test_galpy_orbit_actions_come_from_staeckel_in_kpc_kms() -> None:
    """89C: actionsFreqs ignores quantity=True, so the Staeckel block raised inside its try and the
    route silently reported HaloSight's own action estimate. Pin it to galpy's Staeckel result."""
    pytest.importorskip("galpy")
    import importlib.util

    import astropy.units as u
    from galpy.actionAngle import actionAngleStaeckel
    from galpy.orbit import Orbit
    from galpy.potential import PlummerPotential

    spec = importlib.util.spec_from_file_location("upstream_dynamics_worker", WORKER)
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    comp = {"kind": "plummer", "mass_msun": 1.0e11, "scale_a_kpc": 3.0}
    ic = {"label": "p", "x_kpc": 8.0, "y_kpc": 0.0, "z_kpc": 0.5, "vx_kms": 20.0, "vy_kms": 180.0, "vz_kms": 15.0}
    _, actions, _ = worker._try_run_upstream_galpy([comp], [ic], 0.2, 32)

    pot = PlummerPotential(amp=1.0e11 * u.Msun, b=3.0 * u.kpc)
    o = Orbit([8.0 * u.kpc, 20.0 * u.km / u.s, 180.0 * u.km / u.s, 0.5 * u.kpc, 15.0 * u.km / u.s, 0.0 * u.rad])
    jr, lz, jz, omr, _, _ = actionAngleStaeckel(pot=[pot], delta=0.45).actionsFreqs(o, use_physical=False)
    ro, vo = 8.0, 220.0  # galpy defaults, used by the worker's Orbit
    assert actions[0]["j_r_kpc_kms"] == pytest.approx(float(jr[0]) * ro * vo, rel=1e-3)
    assert actions[0]["j_z_kpc_kms"] == pytest.approx(float(jz[0]) * ro * vo, rel=1e-3)
    assert actions[0]["omega_r_kms_kpc"] == pytest.approx(abs(float(omr[0])) * vo / ro, rel=1e-3)


def test_galax_orbit_executes_upstream_when_installed() -> None:
    """Issue #1716: locked galax 0.1.0 must execute upstream (not fall back to builtin_preview)."""
    pytest.importorskip("galax")
    ic = {"label": "solar", "x_kpc": -8.122, "y_kpc": 0.0, "z_kpc": 0.021, "vx_kms": 12.9, "vy_kms": 245.6, "vz_kms": 7.78}
    payload = {"engine": "galax", "workflow": "orbit", "t_max_gyr": 0.3, "n_steps": 60, "initial_conditions": [ic]}
    rc, out, err = _run_worker("run", payload)
    assert rc == 0, err
    res = json.loads(out)
    assert res["engine_mode"] == "upstream", res.get("fallback_reason")
    assert res["engine_used"] == "galax"
    assert len(res["orbits"][0]["t_gyr"]) == 61

    # Also verify workflow="potential" computes upstream potential_profile and n_steps=1000 is not capped at 320
    payload_pot = {"engine": "galax", "workflow": "potential", "t_max_gyr": 0.2, "n_steps": 1000, "initial_conditions": [ic]}
    rc2, out2, err2 = _run_worker("run", payload_pot)
    assert rc2 == 0, err2
    res2 = json.loads(out2)
    assert res2["engine_mode"] == "upstream", res2.get("fallback_reason")
    assert res2["engine_used"] == "galax"
    assert len(res2["orbits"][0]["t_gyr"]) == 1001
    assert 150.0 < res2["summary"]["v_circ_solar_kms"] < 300.0


def test_galpy_polar_axis_ic_preserves_kinetic_energy_and_stream_radial_orbit() -> None:
    """Issue #1716: x=y=0 with nonzero (vx, vy) must preserve horizontal kinetic energy,
    and radial L=0 tidal streams must remain finite and well-spread."""
    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    r_cyl, phi_rad, v_r, v_t = udw._cartesian_to_cylindrical_ic(
        {"x_kpc": 0.0, "y_kpc": 0.0, "vx_kms": 150.0, "vy_kms": 0.0}
    )
    assert r_cyl > 0.0
    assert v_r * v_r + v_t * v_t == pytest.approx(150.0 * 150.0, rel=1e-12)

    r_cyl2, phi_rad2, v_r2, v_t2 = udw._cartesian_to_cylindrical_ic(
        {"x_kpc": 0.0, "y_kpc": 0.0, "vx_kms": 90.0, "vy_kms": 120.0}
    )
    assert v_r2 * v_r2 + v_t2 * v_t2 == pytest.approx(90.0**2 + 120.0**2, rel=1e-12)

    radial_ic = {"label": "radial", "x_kpc": 15.0, "y_kpc": 0.0, "z_kpc": 0.0, "vx_kms": -80.0, "vy_kms": 0.0, "vz_kms": 0.0}
    orbs, acts, stream = udw._generate_tidal_stream_spray(
        udw.default_potential_components(), radial_ic, 0.4, 80, 40, 2.0e4, seed=42
    )
    assert len(orbs) == 1 and len(acts) == 1 and len(stream) == 40
    assert all(
        all(abs(p[k]) < 1e6 for k in ("x_kpc", "y_kpc", "z_kpc", "vx_kms", "vy_kms", "vz_kms"))
        for p in stream
    )


def test_galax_min_version_matches_locked_uv_version() -> None:
    """Issue #1716: cgs_backends_probe.py min_version for galax must be <= locked version in toolkits/envs/jax/uv.lock."""
    import re

    sys.path.insert(0, str(ROOT / "scripts"))
    import cgs_backends_probe as probe  # type: ignore

    spec = next(b for b in probe.BACKEND_CATALOG if b.id == "galax")
    lock_text = (ROOT / "toolkits" / "envs" / "jax" / "uv.lock").read_text(encoding="utf-8")
    m = re.search(r'name = "galax"\s*\nversion = "([^"]+)"', lock_text)
    assert m is not None, "galax entry not found in toolkits/envs/jax/uv.lock"
    locked = tuple(int(x) for x in m.group(1).split(".")[:3])
    min_ver = tuple(int(x) for x in spec.min_version.split(".")[:3])
    assert min_ver <= locked, f"galax min_version {spec.min_version} exceeds uv.lock {m.group(1)}"


def test_upload_ic_supports_cartesian_and_rotation_curve_and_rejects_nul() -> None:
    rc, out, err = _run_worker(
        "upload-ic",
        {
            "file_name": "mw_rc.csv",
            "frame": "auto",
            "content": "r_kpc,v_circ_kms,v_err_kms\n4.0,220.0,5.0\n8.122,232.0,6.0\n15.0,218.0,7.0\n",
        },
    )
    assert rc == 0, err
    data = json.loads(out)
    assert data["detected_frame"] == "rotation_curve"
    assert data["count"] == 3
    assert len(data["observed_rotation_curve"]) == 3

    rc_bad, _, _ = _run_worker(
        "upload-ic",
        {"file_name": "bad.csv", "content": "x,y,z,vx,vy,vz\n1,2,3,4,5,6\x00\n"},
    )
    assert rc_bad != 0


def test_emcee_and_dynesty_fit_workflow_and_upstream_dispatch(monkeypatch: pytest.MonkeyPatch) -> None:
    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    obs_rc = [
        {"r_kpc": 4.0, "v_circ_kms": 218.0, "v_err_kms": 6.0},
        {"r_kpc": 8.122, "v_circ_kms": 231.0, "v_err_kms": 6.0},
        {"r_kpc": 14.0, "v_circ_kms": 222.0, "v_err_kms": 6.0},
        {"r_kpc": 20.0, "v_circ_kms": 212.0, "v_err_kms": 7.0},
    ]

    # When absent, must honestly label Analytical Preview
    monkeypatch.setattr(udw, "_try_run_upstream_emcee_fit", lambda *a, **k: None)
    res_prev = udw.handle_run({"engine": "emcee", "workflow": "fit", "observed_rotation_curve": obs_rc})
    assert res_prev["engine_mode"] == "builtin_preview"
    assert "Analytical Preview" in res_prev["engine_label"]
    assert res_prev["fit_result"]["sampler"] == "analytical_preview_grid"
    assert "import emcee" in res_prev["reproducible_script"]

    # When upstream sampler runs, must dispatch natively and record step provenance
    fake_fit = udw._compute_fit_preview(obs_rc, udw.default_potential_components())
    fake_fit["sampler"] = "dynesty"
    fake_fit["log_evidence"] = -4.25
    called = {"dynesty": False}

    def fake_dynesty(*_args, **_kwargs):
        called["dynesty"] = True
        return fake_fit, "3.2.0"

    monkeypatch.setattr(udw, "_try_run_upstream_dynesty_fit", fake_dynesty)
    res_up = udw.handle_run({"engine": "dynesty", "workflow": "fit", "observed_rotation_curve": obs_rc})
    assert called["dynesty"] is True
    assert res_up["engine_mode"] == "upstream"
    assert res_up["engine_label"] == "dynesty 3.2.0"
    assert any(s["step"] == "fit" and s["engine_mode"] == "upstream" for s in res_up["engine_steps"])


def test_galpy_and_gala_stream_dispatch_and_halox_tinker08(monkeypatch: pytest.MonkeyPatch) -> None:
    import types

    sys.path.insert(0, str(ROOT / "scripts"))
    import upstream_dynamics_worker as udw  # type: ignore

    # 1. gala & galpy stream dispatch
    fake_orbs, fake_acts, fake_stream = udw._generate_tidal_stream_spray(
        udw.default_potential_components(), udw.default_initial_conditions()[0], 0.4, 48, 24, 2.0e4
    )
    for eng, fn_name in (
        ("gala", "_try_run_upstream_gala_stream"),
        ("galpy", "_try_run_upstream_galpy_stream"),
    ):
        monkeypatch.setattr(udw, fn_name, lambda *a, _e=eng, **k: (fake_orbs, fake_acts, fake_stream, f"1.9-{_e}"))
        res = udw.handle_run({"engine": eng, "workflow": "stream", "t_max_gyr": 0.4, "n_steps": 48, "n_stream_particles": 24})
        assert res["engine_mode"] == "upstream"
        assert res["engine_label"] == f"{eng} 1.9-{eng}"
        assert len(res["stream"]) == len(fake_stream)

    # 2. halox real 2.1.1 tinker08_mass_function + bias + sigma_M API (mocked when halox is absent)
    fake_halox = types.ModuleType("halox")
    fake_hmf = types.ModuleType("halox.hmf")
    fake_lss = types.ModuleType("halox.lss")
    fake_bias = types.ModuleType("halox.bias")
    fake_cm = types.ModuleType("halox.cm")
    fake_cosmo = types.ModuleType("halox.cosmology")
    fake_cosmo.Planck18 = object()  # type: ignore[attr-defined]
    seen_calls = []

    def fake_tinker08(masses, z, cosmo, delta_c=200.0):
        seen_calls.append((len(masses), z, round(float(delta_c), 2)))
        return 1e-2 * (masses / 1e12) ** (-1.9)

    fake_hmf.tinker08_mass_function = fake_tinker08  # type: ignore[attr-defined]
    fake_lss.overdensity_m_to_c = lambda dm, z, c: 120.0  # type: ignore[attr-defined]
    fake_lss.sigma_M = lambda m, z, c: 1.5 * (m / 1e12) ** (-0.25)  # type: ignore[attr-defined]
    fake_bias.tinker10_bias = lambda m, z, c, delta_c=200.0: 1.2 * (m / 1e12) ** 0.15  # type: ignore[attr-defined]
    fake_cm.duffy08 = lambda: (lambda m, z: 5.71 * (m / 2e12) ** (-0.084) * (1.0 + z) ** (-0.47))  # type: ignore[attr-defined]
    fake_halox.hmf = fake_hmf  # type: ignore[attr-defined]
    fake_halox.lss = fake_lss  # type: ignore[attr-defined]
    fake_halox.bias = fake_bias  # type: ignore[attr-defined]
    fake_halox.cm = fake_cm  # type: ignore[attr-defined]
    fake_halox.cosmology = fake_cosmo  # type: ignore[attr-defined]
    fake_halox.__version__ = "2.1.1"  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "halox", fake_halox)
    monkeypatch.setitem(sys.modules, "halox.hmf", fake_hmf)
    monkeypatch.setitem(sys.modules, "halox.lss", fake_lss)
    monkeypatch.setitem(sys.modules, "halox.bias", fake_bias)
    monkeypatch.setitem(sys.modules, "halox.cm", fake_cm)
    monkeypatch.setitem(sys.modules, "halox.cosmology", fake_cosmo)
    # Force fallback branch without real jax_cosmo so fake_tinker08 receives delta_c
    monkeypatch.setitem(sys.modules, "jax_cosmo", None)

    res_hx = udw.handle_run({
        "engine": "halox",
        "workflow": "hmf",
        "cosmology": {"n_mass_bins": 16, "z": 0.2, "mdef": "500c", "hmf_model": "tinker08", "mass_unit": "msun_h"},
    })
    assert seen_calls == [(16, 0.2, 500.0)]
    assert res_hx["engine_mode"] == "upstream"
    assert res_hx["engine_label"] == "halox 2.1.1"
    assert "fkeruzore/halox" in res_hx["bibtex"]
    assert all(s["engine_mode"] == "upstream" for s in res_hx["engine_steps"] if s["step"].startswith("hmf_"))

    # Requesting tinker10 with halox must honestly fall back to builtin_preview (never mislabel tinker08)
    res_hx10 = udw.handle_run({
        "engine": "halox",
        "workflow": "hmf",
        "cosmology": {"n_mass_bins": 16, "z": 0.5, "mdef": "500c", "hmf_model": "tinker10"},
    })
    assert res_hx10["engine_mode"] == "builtin_preview"
    assert "tinker08" in (res_hx10["fallback_reason"] or "")


def test_halox_hmf_executes_upstream_when_installed() -> None:
    """Issue #1956: real halox 2.1.1 in the managed jax env must execute upstream."""
    pytest.importorskip("halox")
    pytest.importorskip("jax_cosmo")
    rc, out, err = _run_worker(
        "run",
        {
            "engine": "halox",
            "workflow": "hmf",
            "cosmology": {
                "z": 0.5,
                "log10_m_min": 12.5,
                "log10_m_max": 15.5,
                "n_mass_bins": 16,
                "hmf_model": "tinker08",
                "mdef": "500c",
                "omega_m": 0.3153,
                "omega_b": 0.0493,
                "h": 0.6736,
                "sigma8": 0.8111,
                "n_s": 0.9649,
                "mass_unit": "msun_h",
            },
        },
    )
    assert rc == 0, err
    res = json.loads(out)
    assert res["engine_mode"] == "upstream", res.get("fallback_reason")
    assert res["engine_used"] == "halox"
    assert len(res["hmf"]) == 16
    assert all(r["dn_dlnm_h3_mpc3"] > 0 and r["sigma_m"] > 0 and r["bias"] > 0 for r in res["hmf"])
    assert res["hmf"][-1]["dln_hmf_dsigma8"] > 0
    assert "fkeruzore/halox" in res["bibtex"]
