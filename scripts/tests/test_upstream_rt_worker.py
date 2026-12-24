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


def test_probe_status_returns_all_seven_engines_and_dependencies() -> None:
    st = worker.probe_status()
    assert st["python_available"] is True
    assert st["worker_script_ready"] is True
    ids = [e["id"] for e in st["engines"]]
    assert ids == ["cloudy", "pyneb", "radmc3d", "rascas", "powderday", "thor", "smart"]
    for dep in ("astropy", "scipy", "numpy", "pyCloudy", "radmc3dPy"):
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
        ("radmc3d", "radmc3d.inp", "scattering_mode_max = 1"),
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
    assert "@article{" in resp["bibtex"] or "@misc{" in resp["bibtex"]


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
    assert res["deck_text"].startswith("!")
    assert "nbundle" in res["deck_text"]


def test_run_pipeline_rascas_static_and_inflow_symmetry() -> None:
    static_res = worker.run_pipeline(
        {
            "engine": "rascas",
            "prefer_upstream": False,
            "params": {"engine": "rascas", "v_exp_kms": 0.0, "tau_dust": 0.2},
        }
    )
    spec = static_res["emergent_spectrum"]
    blue_sum = sum(r["flux_emergent"] for r in spec if r["coord"] < 0)
    red_sum = sum(r["flux_emergent"] for r in spec if r["coord"] > 0)
    assert blue_sum == pytest.approx(red_sum, rel=1e-4)

    inflow_res = worker.run_pipeline(
        {
            "engine": "rascas",
            "prefer_upstream": False,
            "params": {"engine": "rascas", "v_exp_kms": -150.0, "tau_dust": 0.2},
        }
    )
    in_spec = inflow_res["emergent_spectrum"]
    in_blue = sum(r["flux_emergent"] for r in in_spec if r["coord"] < 0)
    in_red = sum(r["flux_emergent"] for r in in_spec if r["coord"] > 0)
    assert in_blue > in_red


def test_run_pipeline_rascas_executes_local_binary_via_env(tmp_path: Path, monkeypatch) -> None:
    fake_bin = tmp_path / "fake_rascas.sh"
    fake_bin.write_text(
        "#!/bin/sh\n"
        "cat <<'EOF' > rascas_spectrum.dat\n"
        "! f_esc = 0.62\n"
        "-300.0 0.1\n"
        "-150.0 0.3\n"
        "0.0 0.2\n"
        "150.0 0.9\n"
        "300.0 0.25\n"
        "EOF\n"
        "exit 0\n",
        encoding="utf-8",
    )
    fake_bin.chmod(0o755)
    monkeypatch.setenv("RASCAS_EXE", str(fake_bin))

    res = worker.run_pipeline(
        {
            "engine": "rascas",
            "prefer_upstream": True,
            "params": {"engine": "rascas", "v_exp_kms": 150.0, "tau_dust": 0.2},
        }
    )
    assert res["engine_mode"] == "upstream"
    assert res["summary"]["escape_fraction"] == pytest.approx(0.62, rel=1e-3)
    assert len(res["emergent_spectrum"]) == 5


def test_cli_status_and_generate_deck_roundtrip() -> None:
    script = ROOT / "scripts" / "upstream_rt_worker.py"
    p1 = subprocess.run(
        [sys.executable, str(script), "status"],
        capture_output=True,
        text=True,
        check=True,
        timeout=600,
    )
    data1 = json.loads(p1.stdout)
    assert len(data1["engines"]) == 7

    p2 = subprocess.run(
        [sys.executable, str(script), "generate-deck"],
        input=json.dumps({"engine": "cloudy", "cloudy_version": "c17", "model_name": "cli_test"}),
        capture_output=True,
        text=True,
        check=True,
        timeout=600,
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
    """THOR has no execution path in run_pipeline(), so an installed package must not advertise
    upstream as the default mode (89C honest labelling). RASCAS, Powderday, and SMART have real
    run_pipeline() paths, so they report upstream when installed."""
    monkeypatch.setattr(worker, "_pkg_version", lambda *_a, **_k: (True, "9.9.9"))
    monkeypatch.setattr(worker, "_find_binary", lambda *_a, **_k: (True, "/opt/bin/x", "x"))
    monkeypatch.setattr(worker, "_probe_binary_version", lambda *_a, **_k: "9.9.9")
    modes = {e["id"]: e["default_mode"] for e in worker.probe_status()["engines"]}
    assert modes == {
        "cloudy": "upstream",
        "pyneb": "upstream",
        "radmc3d": "upstream",
        "rascas": "upstream",
        "powderday": "upstream",
        "thor": "builtin_preview",
        "smart": "upstream",
    }


def test_probe_status_does_not_treat_hyperion_alone_as_powderday_available(monkeypatch) -> None:
    monkeypatch.setattr(
        worker,
        "_pkg_version",
        lambda name, *_a, **_k: (True, "0.9.10") if name == "hyperion" else (False, None),
    )
    monkeypatch.setattr(worker, "_find_binary", lambda *_a, **_k: (False, None, None))
    pd = next(e for e in worker.probe_status()["engines"] if e["id"] == "powderday")
    assert pd["available"] is False
    assert pd["default_mode"] == "builtin_preview"


def test_run_pipeline_powderday_preview_and_real_upstream(monkeypatch) -> None:
    import types

    # 1. Preview mode writes both parameters_master.py and parameters_model.py in reproducible_script
    res_preview = worker.run_pipeline(
        {
            "engine": "powderday",
            "prefer_upstream": False,
            "params": {
                "engine": "powderday",
                "model_name": "fire2_m12i",
                "redshift": 0.5,
                "inclination_deg": 45.0,
                "dust_to_gas_ratio": 0.0054,
            },
        }
    )
    assert res_preview["engine"] == "powderday"
    assert res_preview["engine_mode"] == "builtin_preview"
    assert "parameters_master.py" in res_preview["reproducible_script"]
    assert "parameters_model.py" in res_preview["reproducible_script"]

    # 2. Real upstream powderday run via mocked powderday.run_sed
    fake_pd = types.ModuleType("powderday")
    fake_pd.__version__ = "0.9.2"
    fake_pd.run_sed = lambda tmpdir, master_file, model_file, params: {  # type: ignore[attr-defined]
        "wavelength_um": [0.15, 0.62, 4.4, 100.0, 870.0],
        "flux": [1.2e9, 4.5e9, 2.8e9, 1.8e10, 6.0e8],
    }
    monkeypatch.setitem(sys.modules, "powderday", fake_pd)
    monkeypatch.setattr(
        worker,
        "_pkg_version",
        lambda name, *_a, **_k: (True, "0.9.2") if name == "powderday" else (False, None),
    )

    res_up = worker.run_pipeline(
        {
            "engine": "powderday",
            "prefer_upstream": True,
            "params": {
                "engine": "powderday",
                "model_name": "tng50_starburst",
                "redshift": 2.0,
                "inclination_deg": 55.0,
                "dust_to_gas_ratio": 0.004473,
            },
        }
    )
    assert res_up["engine_mode"] == "upstream"
    assert res_up["upstream_version"] == "0.9.2"
    assert len(res_up["emergent_spectrum"]) == 5
    em_step = next(s for s in res_up["engine_steps"] if s["step"] == "emergent_spectrum")
    assert em_step["package"] == "powderday"
    assert em_step["engine_mode"] == "upstream"


def test_upload_input_parses_observed_lines_and_spectrum_out_and_rejects_nul() -> None:
    res_lines = worker.handle_upload_input(
        {
            "file_name": "nebula_lines.csv",
            "content": "line_id,wavelength_aa,flux\nOIII_4363,4363.21,0.08\nOIII_5007,5006.84,5.2\nSII_6716,6716.44,0.45\nSII_6731,6730.82,0.42\n",
        }
    )
    assert res_lines["detected_kind"] == "observed_lines"
    assert res_lines["count"] == 4

    res_spec = worker.handle_upload_input(
        {
            "file_name": "spectrum.out",
            "content": "1\n3\n\n0.5 1.0e-12\n1.0 2.5e-12\n10.0 5.0e-12\n",
        }
    )
    assert res_spec["detected_kind"] == "spectrum_out"
    assert res_spec["observed_spectrum_text"] is not None

    with pytest.raises(ValueError, match="NUL"):
        worker.handle_upload_input({"file_name": "bad.in", "content": "hden -2\x00\n"})


def test_radmc3dpy_reads_user_spectrum_out_and_pyneb_solves_observed_lines(monkeypatch: pytest.MonkeyPatch) -> None:
    import types

    # 1. Mock radmc3dPy.analyze.readSpectrum on user spectrum.out
    fake_r3d = types.ModuleType("radmc3dPy")
    fake_analyze = types.ModuleType("radmc3dPy.analyze")
    called = {"radmc": False, "pyneb_diag": False}

    def fake_read_spectrum(fname: str):
        called["radmc"] = True
        assert Path(fname).is_file()
        return [[0.5, 1.0e-12], [2.0, 4.0e-12], [20.0, 2.0e-12]]

    fake_analyze.readSpectrum = fake_read_spectrum  # type: ignore[attr-defined]
    fake_r3d.analyze = fake_analyze  # type: ignore[attr-defined]
    fake_r3d.__version__ = "0.30.2"  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "radmc3dPy", fake_r3d)
    monkeypatch.setattr(worker, "_pkg_version", lambda name, *a, **k: (True, "0.30.2") if name == "radmc3dPy" else (False, None))

    res_r3d = worker.run_pipeline(
        {
            "engine": "radmc3d",
            "prefer_upstream": True,
            "observed_spectrum_text": "1\n3\n0.5 1e-12\n2.0 4e-12\n20.0 2e-12\n",
            "params": {"engine": "radmc3d"},
        }
    )
    assert called["radmc"] is True
    assert res_r3d["engine_mode"] == "upstream"
    assert "radmc3dPy 0.30.2" in res_r3d["engine_label"]
    assert any(s["step"] == "emergent_spectrum" and s["engine_mode"] == "upstream" for s in res_r3d["engine_steps"])

    # 2. Mock PyNeb with Diagnostics.getCrossTemDen on user observed lines
    fake_pn = types.ModuleType("pyneb")
    fake_pn.__version__ = "1.1.32"  # type: ignore[attr-defined]

    class FakeAtom:
        def __init__(self, _el, _stage):
            pass

        def getEmissivity(self, te, ne, **_kw):
            return 1e-24 * (te / 1e4)

    class FakeDiag:
        def getCrossTemDen(self, _d1, _d2, _r1, _r2):
            called["pyneb_diag"] = True
            return 13450.0, 420.0

    fake_pn.Atom = FakeAtom  # type: ignore[attr-defined]
    fake_pn.RecAtom = FakeAtom  # type: ignore[attr-defined]
    fake_pn.Diagnostics = FakeDiag  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "pyneb", fake_pn)

    res_pn = worker.run_pipeline(
        {
            "engine": "pyneb",
            "prefer_upstream": True,
            "observed_lines": [
                {"line_id": "OIII_4363", "wavelength_aa": 4363.21, "flux": 0.08},
                {"line_id": "OIII_5007", "wavelength_aa": 5006.84, "flux": 5.2},
                {"line_id": "SII_6716", "wavelength_aa": 6716.44, "flux": 0.45},
                {"line_id": "SII_6731", "wavelength_aa": 6730.82, "flux": 0.42},
            ],
            "params": {"engine": "pyneb"},
        }
    )
    assert called["pyneb_diag"] is True
    assert res_pn["engine_mode"] == "upstream"
    assert res_pn["diagnostics"]["from_observed_lines"] is True
    assert res_pn["diagnostics"]["solved_te_k"] == pytest.approx(13450.0)
    assert res_pn["diagnostics"]["solved_ne_cm3"] == pytest.approx(420.0)


def test_parse_cloudy_outputs_uses_pycloudy_when_installed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import types

    fake_pc = types.ModuleType("pyCloudy")
    fake_pc.__version__ = "0.9.15"  # type: ignore[attr-defined]

    class FakeCloudyModel:
        def __init__(self, _prefix, read_emis=True, read_cont=True):
            self.te = [11000.0, 10500.0]
            self.ne = [0.02, 0.018]
            self.cool = [1e-22, 9e-23]
            self.heat = [1e-22, 9.2e-23]

        def get_ionic(self, elem, stage_idx):
            return [0.25, 0.30] if elem == "H" else [0.15, 0.20]

        def get_cont_x(self, unit="mu"):
            return [0.2, 1.0, 10.0]

        def get_cont_y(self, cont="total", unit="nuFnu"):
            return [1.0, 2.0, 0.5]

    fake_pc.CloudyModel = FakeCloudyModel  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "pyCloudy", fake_pc)

    parsed = worker._parse_cloudy_outputs(tmp_path, "model")
    assert parsed["parser"] == "pyCloudy"
    assert parsed["pycloudy_version"] == "0.9.15"
    assert parsed["t_eq"] == pytest.approx(10750.0)
    assert len(parsed["cooling_curve"]) == 2
    assert len(parsed["ionization_fractions"]) == 4
    assert len(parsed["emergent_spectrum"]) == 3


def test_cloudy_hm12_deck_omits_conflicting_ionization_parameter() -> None:
    deck_default = worker.generate_deck(
        {"engine": "cloudy", "radiation_field": "hm12", "redshift": 1.0}
    )["deck_text"]
    assert "table HM12 redshift 1.000" in deck_default
    assert "ionization parameter" not in deck_default

    deck_scaled = worker.generate_deck(
        {"engine": "cloudy", "radiation_field": "hm12", "redshift": 1.0, "log_u": -1.5, "log_hden": -3.0}
    )["deck_text"]
    assert "table HM12 redshift 1.000 factor=" in deck_scaled
    assert "ionization parameter" not in deck_scaled

    # Non-HM12 SEDs still emit ionization parameter
    deck_fg20 = worker.generate_deck(
        {"engine": "cloudy", "radiation_field": "fg20", "redshift": 1.0, "log_u": -1.5}
    )["deck_text"]
    assert "ionization parameter -1.500 log" in deck_fg20


def test_cloudy_real_execution_parses_all_outputs_with_model_name_prefix(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mock a real CLOUDY binary run with custom model_name and verify prefix matching,
    real coolant split, line_ratios, ionization_fractions, emergent_spectrum, and summary cooling."""
    model_name = "cgm_custom_prefix"
    captured_cmd: list[str] = []

    def fake_subprocess(cmd: list[str], cwd: str, timeout: float):
        captured_cmd.extend(cmd)
        tmp = Path(cwd)
        assert (tmp / f"{model_name}.in").is_file()
        (tmp / f"{model_name}.ovr").write_text(
            "#depth\tTe\tHtot\thden\teden\n"
            "1.0e18\t12000.0\t5.0e-23\t1.0e-2\t1.1e-2\n"
            "2.0e18\t12500.0\t4.8e-23\t1.0e-2\t1.1e-2\n",
            encoding="utf-8",
        )
        # Real coolant breakdown: 20% H 1, 80% O 3 (must NOT be hardcoded 55%/45%)
        (tmp / f"{model_name}.cool").write_text(
            "#depth\tTemp\tHtot\tCtot\tcoolant1\tfrac1\tcoolant2\tfrac2\n"
            "1.0e18\t12000.0\t5.0e-23\t6.0e-23\tH  1\t0.20\tO  3\t0.80\n"
            "2.0e18\t12500.0\t4.8e-23\t5.5e-23\tH  1\t0.25\tO  3\t0.75\n",
            encoding="utf-8",
        )
        (tmp / f"{model_name}.con").write_text(
            "#cont\tincid\ttrans\tdiff\tnet\tref\ttotal\n"
            "1216.0\t1.0\t0.5\t0.2\t0.7\t0.1\t0.8\n"
            "5007.0\t2.0\t1.5\t0.4\t1.9\t0.1\t2.0\n"
            "10000.0\t1.2\t1.0\t0.1\t1.1\t0.0\t1.1\n",
            encoding="utf-8",
        )
        (tmp / f"{model_name}.hyd").write_text(
            "#depth\tH1\tH2\n1.0e18\t0.05\t0.95\n",
            encoding="utf-8",
        )
        (tmp / f"{model_name}.oxy").write_text(
            "#depth\tO1\tO2\tO3\tO4\tO5\tO6\n1.0e18\t0.0\t0.1\t0.65\t0.1\t0.05\t0.10\n",
            encoding="utf-8",
        )
        (tmp / f"{model_name}.lin").write_text(
            "#depth\tH  1 4861.33A\tO  3 5006.84A\tN  2 6583.45A\n"
            "1.0e18\t1.0e-21\t4.5e-21\t0.3e-21\n",
            encoding="utf-8",
        )
        return 0, "Cloudy OK", ""

    monkeypatch.setattr(worker, "_find_binary", lambda *_a, **_k: (True, "/usr/local/bin/cloudy", "cloudy"))
    monkeypatch.setattr(worker, "_probe_binary_version", lambda *_a, **_k: "c23.01")
    monkeypatch.setattr(worker, "_run_isolated_subprocess", fake_subprocess)

    res = worker.run_pipeline(
        {
            "engine": "cloudy",
            "prefer_upstream": True,
            "params": {
                "engine": "cloudy",
                "model_name": model_name,
                "radiation_field": "hm12",
                "log_hden": -2.0,
                "log_z_solar": -0.3,
                "redshift": 0.5,
            },
        }
    )
    assert captured_cmd == ["/usr/local/bin/cloudy", "-r", model_name]
    assert res["engine_mode"] == "upstream"
    assert res["summary"]["equilibrium_temp_k"] == pytest.approx(12250.0, rel=1e-3)
    assert res["summary"]["total_cooling_erg_cm3_s"] == pytest.approx(6.0e-23, rel=0.15)
    assert len(res["cooling_curve"]) == 2
    # Verify real 20%/80% coolant split rather than hardcoded 55%/45%
    c0 = res["cooling_curve"][0]
    assert c0["log_lambda_metals"] > c0["log_lambda_h_he"]
    assert c0["log_lambda_h_he"] == pytest.approx(-22.9208, abs=0.01)
    assert c0["log_lambda_metals"] == pytest.approx(-22.3188, abs=0.01)
    assert len(res["ionization_fractions"]) == 4
    assert len(res["line_ratios"]) == 3
    o3_line = next(r for r in res["line_ratios"] if "5006.84" in r["line_id"])
    assert o3_line["flux_over_hb"] == pytest.approx(4.5, rel=1e-3)
    assert len(res["emergent_spectrum"]) == 3
    steps = {s["step"]: s["engine_mode"] for s in res["engine_steps"]}
    assert steps == {
        "cooling_curve": "upstream",
        "ionization_fractions": "upstream",
        "line_ratios": "upstream",
        "emergent_spectrum": "upstream",
    }


def test_cloudy_real_execution_empty_outputs_stays_builtin_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(worker, "_find_binary", lambda *_a, **_k: (True, "/usr/local/bin/cloudy", "cloudy"))
    monkeypatch.setattr(worker, "_probe_binary_version", lambda *_a, **_k: "c23.01")
    monkeypatch.setattr(worker, "_run_isolated_subprocess", lambda *_a, **_k: (0, "empty", ""))

    res = worker.run_pipeline(
        {
            "engine": "cloudy",
            "prefer_upstream": True,
            "params": {"engine": "cloudy", "model_name": "empty_test"},
        }
    )
    assert res["engine_mode"] == "builtin_preview"
    assert "Analytical Preview" in res["engine_label"]


def test_run_pipeline_thor_static_infalling_low_nh_and_line_selection() -> None:
    # 1. Static halo (v_exp = 0.0) produces symmetric double-peaked emergent spectrum
    res_static = worker.run_pipeline(
        {
            "engine": "thor",
            "prefer_upstream": False,
            "params": {
                "engine": "thor",
                "line": "lya",
                "log_nh_stop": 19.5,
                "v_exp_kms": 0.0,
                "tau_dust": 0.1,
            },
        }
    )
    assert res_static["engine"] == "thor"
    assert res_static["engine_mode"] == "builtin_preview"
    spec_s = res_static["emergent_spectrum"]
    assert spec_s[0]["coord_unit"] == "km/s"
    blue_sum = sum(p["flux_emergent"] for p in spec_s if p["coord"] < 0)
    red_sum = sum(p["flux_emergent"] for p in spec_s if p["coord"] > 0)
    assert blue_sum == pytest.approx(red_sum, rel=1e-4)

    # 2. Infalling halo (v_exp < 0) produces blue-dominated spectrum
    res_infall = worker.run_pipeline(
        {
            "engine": "thor",
            "prefer_upstream": False,
            "params": {
                "engine": "thor",
                "line": "mgii",
                "log_nh_stop": 12.5,
                "v_exp_kms": -150.0,
                "tau_dust": 0.15,
            },
        }
    )
    assert 'line = "MgII-2796/2803"' in res_infall["deck_text"]
    spec_i = res_infall["emergent_spectrum"]
    blue_i = sum(p["flux_emergent"] for p in spec_i if p["coord"] < 0)
    red_i = sum(p["flux_emergent"] for p in spec_i if p["coord"] > 0)
    assert blue_i > red_i


def test_run_pipeline_smart_executes_upstream_when_installed_and_falls_back_honestly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import types

    captured: dict = {}
    fake_smart = types.ModuleType("SMART")
    fake_smart.__version__ = "1.0.4"  # type: ignore[attr-defined]

    def _run_sed_fit(cfg: dict) -> dict:
        captured.update(cfg)
        return {
            "sed_curve": [
                {"wavelength_obs_um": 1.0, "total_ujy": 2.5},
                {"wavelength_obs_um": 10.0, "total_ujy": 15.0},
                {"wavelength_obs_um": 100.0, "total_ujy": 120.0},
            ],
            "best_fit": {"log10_m_star": 10.7, "f_agn": 0.45},
        }

    fake_smart.run_sed_fit = _run_sed_fit  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "SMART", fake_smart)
    monkeypatch.setattr(
        worker,
        "_pkg_version",
        lambda name, _dists=(): (True, "1.0.4") if name in ("SMART", "smart") else (False, None),
    )

    res = worker.run_pipeline(
        {
            "engine": "smart",
            "prefer_upstream": True,
            "smart_params": {
                "preset_id": "ceers_obscured_agn",
                "redshift": 2.4,
                "n_walkers": 16,
                "n_steps": 240,
                "seed": 99,
                "initial_params": {"log10_m_star": 10.65, "f_agn": 0.42},
                "photometry": [{"band": "F444W", "flux_ujy": 7.8, "err_ujy": 0.7}],
            },
            "params": {"engine": "smart", "model_name": "ceers_obscured_agn", "redshift": 2.4},
        }
    )
    assert res["engine"] == "smart"
    assert res["engine_mode"] == "upstream"
    assert res["upstream_version"] == "1.0.4"
    assert len(res["emergent_spectrum"]) == 3
    assert res["emergent_spectrum"][0]["coord_unit"] == "um"
    assert captured["preset_id"] == "ceers_obscured_agn"
    assert captured["n_walkers"] == 16
    assert captured["seed"] == 99

    # When SMART has no compatible entrypoint, fall back honestly to builtin_preview
    empty_smart = types.ModuleType("SMART")
    empty_smart.__version__ = "1.0.4"  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "SMART", empty_smart)
    fallback = worker.run_pipeline(
        {
            "engine": "smart",
            "prefer_upstream": True,
            "params": {"engine": "smart", "model_name": "ceers_obscured_agn", "redshift": 2.4},
        }
    )
    assert fallback["engine_mode"] == "builtin_preview"
    assert "Analytical Preview" in fallback["provenance_note"]


def test_radmc3d_binary_case_b_runs_mctherm_before_sed_and_writes_grid_inputs(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_bin = tmp_path / "radmc3d"
    fake_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    fake_bin.chmod(0o755)

    calls: list[list[str]] = []
    seen_files: set[str] = set()

    def fake_run_subprocess(cmd: list[str], cwd: str, timeout: int):
        calls.append(cmd)
        work = Path(cwd)
        if cmd[1] == "mctherm":
            for req in (
                "radmc3d.inp",
                "wavelength_micron.inp",
                "amr_grid.inp",
                "dust_density.inp",
                "stars.inp",
                "dustopac.inp",
                "dustkappa_halosight.inp",
            ):
                if (work / req).is_file():
                    seen_files.add(req)
            (work / "dust_temperature.dat").write_text("1\n64\n1\n", encoding="utf-8")
            return 0, "mctherm ok", ""
        if cmd[1] == "sed":
            assert (work / "dust_temperature.dat").is_file(), "mctherm must run before sed"
            (work / "spectrum.out").write_text(
                "1\n3\n\n0.55 1.2e-12\n2.20 3.4e-12\n870.0 9.5e-11\n",
                encoding="utf-8",
            )
            return 0, "sed ok", ""
        return 1, "", "unexpected subcommand"

    monkeypatch.setattr(worker, "_pkg_version", lambda *a, **k: (False, None))
    monkeypatch.setattr(worker, "_find_binary", lambda names, env_var=None: (True, str(fake_bin), "radmc3d"))
    monkeypatch.setattr(worker, "_run_isolated_subprocess", fake_run_subprocess)

    res = worker.run_pipeline(
        {
            "engine": "radmc3d",
            "prefer_upstream": True,
            "params": {"engine": "radmc3d", "inclination_deg": 65.0},
        }
    )
    assert res["engine_mode"] == "upstream"
    assert [c[1] for c in calls] == ["mctherm", "sed"]
    assert {
        "radmc3d.inp",
        "wavelength_micron.inp",
        "amr_grid.inp",
        "dust_density.inp",
        "stars.inp",
        "dustopac.inp",
        "dustkappa_halosight.inp",
    }.issubset(seen_files)
    assert len(res["emergent_spectrum"]) == 3


def test_pyneb_real_path_responds_to_metallicity_and_ionization_param(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify _try_run_real_pyneb applies log_z_solar and log_u when no observed_lines are supplied."""
    import sys
    import types

    class FakeAtom:
        def __init__(self, elem, spec):
            self.elem = elem
            self.spec = spec

        def getEmissivity(self, te, ne, wave=None, label=None):
            return 1.0e-21

    fake_pyneb = types.ModuleType("pyneb")
    fake_pyneb.__version__ = "1.1.18-fake"
    fake_pyneb.Atom = FakeAtom
    fake_pyneb.RecAtom = FakeAtom
    monkeypatch.setitem(sys.modules, "pyneb", fake_pyneb)

    base_params = worker.validate_params(
        {"engine": "pyneb", "log_z_solar": 0.0, "log_u": -2.5, "temperature_k": 10000.0, "electron_density_cm3": 100.0}
    )
    low_z_params = worker.validate_params(
        {"engine": "pyneb", "log_z_solar": -1.0, "log_u": -2.5, "temperature_k": 10000.0, "electron_density_cm3": 100.0}
    )
    high_u_params = worker.validate_params(
        {"engine": "pyneb", "log_z_solar": 0.0, "log_u": -1.0, "temperature_k": 10000.0, "electron_density_cm3": 100.0}
    )

    _, rows_base, _, _ = worker._try_run_real_pyneb(base_params, None)
    _, rows_low_z, _, _ = worker._try_run_real_pyneb(low_z_params, None)
    _, rows_high_u, _, _ = worker._try_run_real_pyneb(high_u_params, None)

    o3_base = next(r["flux_over_hb"] for r in rows_base if r["line_id"] == "[O III] 5007")
    o3_low_z = next(r["flux_over_hb"] for r in rows_low_z if r["line_id"] == "[O III] 5007")
    o3_high_u = next(r["flux_over_hb"] for r in rows_high_u if r["line_id"] == "[O III] 5007")
    o2_base = next(r["flux_over_hb"] for r in rows_base if r["line_id"] == "[O II] 3726")
    o2_high_u = next(r["flux_over_hb"] for r in rows_high_u if r["line_id"] == "[O II] 3726")

    assert o3_low_z < o3_base, "Lower metallicity must reduce metal-line flux/H-beta"
    assert o3_high_u > o3_base, "Higher log U must increase [O III] 5007/H-beta"
    assert o2_high_u < o2_base, "Higher log U must decrease low-ionization [O II] 3726/H-beta"


def test_radmc3d_minimal_inputs_use_bb_temp_k_and_preserve_custom_deck_and_fallback(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import types

    # 1. _write_minimal_radmc3d_inputs must use bb_temp_k (not hardcoded 5800 K)
    p = worker.validate_params({"engine": "radmc3d", "bb_temp_k": 28500.0})
    min_dir = tmp_path / "min_inputs"
    min_dir.mkdir()
    worker._write_minimal_radmc3d_inputs(min_dir, p)
    stars_txt = (min_dir / "stars.inp").read_text(encoding="utf-8")
    assert "-28500.0" in stars_txt

    # 2. Custom radmc3d.inp deck must survive radmc3dPy.setup.problemSetupDust overwriting it
    fake_bin = tmp_path / "radmc3d"
    fake_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    fake_bin.chmod(0o755)

    seen_inp: list[str] = []
    fake_r3d = types.ModuleType("radmc3dPy")
    fake_analyze = types.ModuleType("radmc3dPy.analyze")
    fake_setup = types.ModuleType("radmc3dPy.setup")
    fake_r3d.__version__ = "0.30.2"  # type: ignore[attr-defined]
    fake_analyze.writeDefaultParfile = lambda _m: None  # type: ignore[attr-defined]
    fake_analyze.readSpectrum = lambda fname: [[1.0, 1e-12], [10.0, 5e-12]]  # type: ignore[attr-defined]

    def fake_problem_setup(_model: str, binary: bool = False) -> None:
        Path("radmc3d.inp").write_text("nphot = 999\n# clobbered by problemSetupDust\n", encoding="utf-8")

    fake_setup.problemSetupDust = fake_problem_setup  # type: ignore[attr-defined]
    fake_r3d.analyze = fake_analyze  # type: ignore[attr-defined]
    fake_r3d.setup = fake_setup  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "radmc3dPy", fake_r3d)
    monkeypatch.setattr(worker, "_pkg_version", lambda name, *a, **k: (True, "0.30.2") if name == "radmc3dPy" else (False, None))
    monkeypatch.setattr(worker, "_find_binary", lambda names, env_var=None: (True, str(fake_bin), "radmc3d"))

    def fake_run_subprocess(cmd: list[str], cwd: str, timeout: int):
        work = Path(cwd)
        if cmd[1] == "mctherm":
            seen_inp.append((work / "radmc3d.inp").read_text(encoding="utf-8"))
            return 0, "mctherm ok", ""
        if cmd[1] == "sed":
            (work / "spectrum.out").write_text("1\n2\n1.0 1e-12\n10.0 5e-12\n", encoding="utf-8")
            return 0, "sed ok", ""
        return 1, "", "unexpected"

    monkeypatch.setattr(worker, "_run_isolated_subprocess", fake_run_subprocess)
    res = worker.run_pipeline(
        {
            "engine": "radmc3d",
            "prefer_upstream": True,
            "deck_text": "nphot = 42424\nscattering_mode_max = 1\n",
            "params": {"engine": "radmc3d", "inclination_deg": 40.0},
        }
    )
    assert res["engine_mode"] == "upstream"
    assert seen_inp and "nphot = 42424" in seen_inp[0]

    # 3. Malformed spectrum.out raising in readSpectrum must fall back cleanly to builtin_preview
    def failing_read_spectrum(fname: str):
        raise ValueError("corrupt spectrum.out")

    fake_analyze.readSpectrum = failing_read_spectrum  # type: ignore[attr-defined]
    monkeypatch.setattr(worker, "_find_binary", lambda names, env_var=None: (False, None, None))
    fallback = worker.run_pipeline(
        {
            "engine": "radmc3d",
            "prefer_upstream": True,
            "observed_spectrum_text": "not-a-spectrum",
            "params": {"engine": "radmc3d"},
        }
    )
    assert fallback["engine_mode"] == "builtin_preview"
    assert "Analytical Preview" in fallback["provenance_note"]


