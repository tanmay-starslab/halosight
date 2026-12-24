#!/usr/bin/env python3
"""Offline security and robustness unit tests for Wave 12 PR B upstream workers.

Covers:
  - scripts/upstream_mcmc_sim_worker.py
  - scripts/upstream_mesa_worker.py
  - scripts/upstream_phoebe_worker.py
  - scripts/upstream_pianistpy_worker.py

All tests run strictly offline without requiring optional upstream packages.
"""

from __future__ import annotations

import builtins
import importlib.util
import io
import json
import math
import os
import subprocess
import sys
import textwrap
import types
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"


def _load_worker(filename: str, mod_name: str) -> Any:
    path = SCRIPTS_DIR / filename
    spec = importlib.util.spec_from_file_location(mod_name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    try:
        spec.loader.exec_module(mod)
    except Exception:
        sys.modules.pop(mod_name, None)
        raise
    return mod


def _run_cli(
    script_name: str,
    args: list[str],
    stdin_text: str,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / script_name), *args],
        input=stdin_text,
        text=True,
        capture_output=True,
        env=env,
        timeout=600,
        check=False,
    )


def _assert_strict_error_json(
    proc: subprocess.CompletedProcess[str],
    *,
    expected_rc: int,
) -> dict[str, Any]:
    assert "Traceback" not in proc.stderr, proc.stderr
    assert "Traceback" not in proc.stdout, proc.stdout
    assert proc.returncode == expected_rc, (
        f"rc={proc.returncode} out={proc.stdout!r} err={proc.stderr!r}"
    )
    data = json.loads(proc.stdout)
    assert isinstance(data, dict)
    assert data.get("ok") is False
    assert isinstance(data.get("error"), str) and data["error"].strip()
    json.dumps(data, allow_nan=False)
    return data


def _sample_phoebe_payload(morphology: str = "detached") -> dict[str, Any]:
    phases = [-0.5 + i * 0.05 for i in range(21)]
    return {
        "config": {
            "target_name": "Test_EB",
            "morphology": morphology,
            "passband": "kepler",
            "period_days": 4.2,
            "mass_ratio_q": 0.78,
            "teff1_k": 6500.0,
            "teff2_k": 5650.0,
            "inclination_deg": 88.5,
            "eccentricity": 0.0,
            "omega_deg": 90.0,
            "gamma_kms": -8.5,
            "ld1_u1": 0.34,
            "ld1_u2": 0.28,
            "ld2_u1": 0.44,
            "ld2_u2": 0.23,
            "albedo1": 0.5,
            "albedo2": 0.5,
            "third_light": 0.0,
            "include_ellipsoidal": True,
            "include_reflection": True,
        },
        "roche": {
            "r1_eff_rsun": 1.45,
            "r2_eff_rsun": 1.08,
            "fillout_factor": 0.25 if morphology == "contact" else 0.0,
        },
        "derived": {
            "semi_major_axis_rsun": 14.2,
            "secondary_eclipse_phase": 0.5,
        },
        "phases": phases,
    }


def _make_fake_pianistpy(
    version: str = "1.0.2",
    *,
    noisy: bool = False,
    pos_override: Any = None,
    vel_override: Any = None,
    mass_override: Any = None,
    m_ref_override: float | None = None,
) -> types.ModuleType:
    import numpy as np

    mod = types.ModuleType("pianistpy")
    mod.__version__ = version  # type: ignore[attr-defined]

    class FakeProfile:
        def __init__(self, kind: str) -> None:
            self.kind = kind
            self.mass_total = 1.0 if m_ref_override is None else m_ref_override

        def mass(self, r: float) -> float:
            if m_ref_override is not None:
                return m_ref_override
            return float(np.log(1.0 + r) - r / (1.0 + r))

    class DoublePowerLaw:
        def __init__(self, rho_alpha: float = 1.0, rho_beta: float = 4.0, rho_gamma: float = 1.0) -> None:
            self.rho_gamma = rho_gamma
            self.mass_total = 1.0 if m_ref_override is None else m_ref_override

        @staticmethod
        def nfw() -> FakeProfile:
            return FakeProfile("nfw")

        @staticmethod
        def hernquist() -> FakeProfile:
            return FakeProfile("hernquist")

        @staticmethod
        def plummer() -> FakeProfile:
            return FakeProfile("plummer")

    class Anisotropy:
        def __init__(self, beta_c: float = 0.0, r_a: float | None = None, kind: str = "I") -> None:
            self.beta_c = beta_c
            self.r_a = r_a
            self.kind = kind

    class Component:
        def __init__(self, profile: Any, anisotropy: Any) -> None:
            self.profile = profile
            self.anisotropy = anisotropy

    class Truncation:
        def __init__(self, r_t: float) -> None:
            self.r_t = r_t

    class Validation:
        tier = "A"

    class Model:
        def __init__(self, component: Component, truncation: Truncation) -> None:
            self.component = component
            self.truncation = truncation
            self.validation = Validation()

    class Sampled:
        def __init__(self, n: int, seed: int) -> None:
            rng = np.random.default_rng(seed)
            self.position = pos_override if pos_override is not None else rng.normal(0.0, 1.0, size=(n, 3))
            self.velocity = vel_override if vel_override is not None else rng.normal(0.0, 0.5, size=(n, 3))
            self.mass = mass_override if mass_override is not None else np.full(n, 1.0 / n, dtype=float)

    class Sampler:
        def __init__(self, model: Model) -> None:
            self.model = model

        def sample(self, n: int, seed: int = 42) -> Sampled:
            if noisy:
                print("CHATTY_PIANISTPY_SAMPLE")
            return Sampled(n, seed)

    def solve(comp: Component, trunc: Truncation) -> Model:
        if noisy:
            print("CHATTY_PIANISTPY_SOLVE")
        return Model(comp, trunc)

    mod.DoublePowerLaw = DoublePowerLaw  # type: ignore[attr-defined]
    mod.Anisotropy = Anisotropy  # type: ignore[attr-defined]
    mod.Component = Component  # type: ignore[attr-defined]
    mod.Truncation = Truncation  # type: ignore[attr-defined]
    mod.solve = solve  # type: ignore[attr-defined]
    mod.Sampler = Sampler  # type: ignore[attr-defined]
    return mod


def _make_fake_phoebe(version: str = "2.5.4", *, noisy: bool = False) -> types.ModuleType:
    import numpy as np

    class FakeBundle:
        def __init__(self, contact_binary: bool = False) -> None:
            self.contact_binary = contact_binary
            self.times: Any = None

        def add_constraint(self, kind: str, component: str) -> None:
            pass

        def flip_constraint(self, qualifier: str, solve_for: str) -> None:
            pass

        def set_value(self, qualifier: str, value: Any = None, **kwargs: Any) -> None:
            pass

        def add_dataset(self, kind: str, compute_times: Any = None, **kwargs: Any) -> None:
            self.times = np.asarray(compute_times, dtype=float)

        def run_compute(self, **kwargs: Any) -> None:
            if noisy:
                print("CHATTY_PHOEBE_COMPUTE")

        def get_value(self, qualifier: str) -> Any:
            phases = self.times / 4.2
            if qualifier.startswith("fluxes@lc01"):
                return 2.0 * (1.0 - 0.2 * np.exp(-((phases / 0.06) ** 2)))
            if qualifier.startswith("rvs@primary@rv01"):
                return -8.5 + 80.0 * np.sin(2.0 * np.pi * phases)
            if qualifier.startswith("rvs@secondary@rv01"):
                return -8.5 - 102.5 * np.sin(2.0 * np.pi * phases)
            raise KeyError(qualifier)

    def _default_binary(contact_binary: bool = False) -> FakeBundle:
        return FakeBundle(contact_binary=contact_binary)

    fake_phoebe = types.ModuleType("phoebe")
    fake_phoebe.__version__ = version  # type: ignore[attr-defined]
    fake_phoebe.default_binary = _default_binary  # type: ignore[attr-defined]
    fake_phoebe.progressbars_off = lambda: None  # type: ignore[attr-defined]
    fake_phoebe.logger = lambda clevel="ERROR": None  # type: ignore[attr-defined]
    return fake_phoebe


def _write_mesa_stub(tmp_path: Path, body: str) -> dict[str, str]:
    stub = tmp_path / "mesa_reader.py"
    stub.write_text(textwrap.dedent(body), encoding="utf-8")
    env = dict(os.environ)
    env["PYTHONPATH"] = str(tmp_path)
    return env


# ---------------------------------------------------------------------------
# Cross-worker CLI stdin hardening (overflow literals, NaN/Inf, non-objects)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("script_name", "args", "expected_rc"),
    [
        ("upstream_mcmc_sim_worker.py", ["--mode", "run", "--toolkit", "swift"], 2),
        ("upstream_phoebe_worker.py", ["--mode", "run"], 1),
        ("upstream_pianistpy_worker.py", [], 0),
    ],
)
@pytest.mark.parametrize(
    "payload",
    [
        '{"x": 1e500}',
        '{"nested": [1, -1e400]}',
        '{"x": NaN}',
        '{"x": Infinity}',
        '{"x": -Infinity}',
        "null",
        "true",
        '"just a string"',
        "[1, 2, 3]",
        "{broken",
    ],
)
def test_cli_rejects_bad_and_overflow_json(
    script_name: str,
    args: list[str],
    expected_rc: int,
    payload: str,
) -> None:
    proc = _run_cli(script_name, args, payload)
    _assert_strict_error_json(proc, expected_rc=expected_rc)


@pytest.mark.parametrize(
    "payload",
    [
        '{"x": 1e500}',
        '{"nested": [1, -1e400]}',
        '{"content": NaN}',
        "null",
        "true",
        "[1, 2, 3]",
        "{broken",
    ],
)
def test_mesa_cli_rejects_bad_and_overflow_json_with_stub(tmp_path: Path, payload: str) -> None:
    env = _write_mesa_stub(tmp_path, "class MesaData:\n    pass\n")
    proc = _run_cli("upstream_mesa_worker.py", [], payload, env=env)
    _assert_strict_error_json(proc, expected_rc=1)


@pytest.mark.parametrize(
    ("script_name", "mod_name", "argv", "expected_rc"),
    [
        ("upstream_mcmc_sim_worker.py", "mcmc_oversize_c", ["prog", "--mode", "run", "--toolkit", "swift"], 2),
        ("upstream_mesa_worker.py", "mesa_oversize_c", ["prog"], 1),
        ("upstream_phoebe_worker.py", "phoebe_oversize_c", ["prog", "--mode", "run"], 1),
        ("upstream_pianistpy_worker.py", "pp_oversize_c", ["prog"], 0),
    ],
)
def test_main_rejects_oversized_stdin(
    monkeypatch: pytest.MonkeyPatch,
    script_name: str,
    mod_name: str,
    argv: list[str],
    expected_rc: int,
) -> None:
    mod = _load_worker(script_name, mod_name)
    if script_name == "upstream_mesa_worker.py":
        monkeypatch.setitem(sys.modules, "mesa_reader", types.ModuleType("mesa_reader"))
    monkeypatch.setattr(mod, "_MAX_STDIN_CHARS", 64)
    monkeypatch.setattr(sys, "stdin", io.StringIO("{" + " " * 128 + "}"))
    out_buf = io.StringIO()
    err_buf = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out_buf)
    monkeypatch.setattr(sys, "stderr", err_buf)
    monkeypatch.setattr(sys, "argv", argv)

    rc = mod.main()
    assert rc == expected_rc
    data = json.loads(out_buf.getvalue().strip())
    assert data["ok"] is False
    assert "character limit" in data["error"]


@pytest.mark.parametrize(
    ("script_name", "mod_name"),
    [
        ("upstream_mcmc_sim_worker.py", "mcmc_redact_c"),
        ("upstream_mesa_worker.py", "mesa_redact_c"),
        ("upstream_phoebe_worker.py", "phoebe_redact_c"),
        ("upstream_pianistpy_worker.py", "pp_redact_c"),
    ],
)
def test_redact_secrets_strips_tokens_and_env_values(
    monkeypatch: pytest.MonkeyPatch,
    script_name: str,
    mod_name: str,
) -> None:
    mod = _load_worker(script_name, mod_name)
    env_secret = "unit_test_secret_" + "value_44321"
    gh_pat = "ghp_" + "1234567890abcdef"
    sk_val = "sk-" + "abcdefghijklmnop1234"
    monkeypatch.setenv("HALOSIGHT_API_TOKEN", env_secret)
    raw = f"Bearer abc123def456 api_key=my_key_value {gh_pat} {sk_val} {env_secret}"
    redacted = mod._redact_secrets(raw)
    for leaked in ("abc123def456", "my_key_value", gh_pat, sk_val, env_secret):
        assert leaked not in redacted
    assert "[REDACTED]" in redacted


# ---------------------------------------------------------------------------
# upstream_pianistpy_worker.py
# ---------------------------------------------------------------------------


def test_pianistpy_missing_package_returns_honest_preview(monkeypatch: pytest.MonkeyPatch) -> None:
    mod = _load_worker("upstream_pianistpy_worker.py", "pp_missing_c")
    real_import = builtins.__import__

    def fake_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "pianistpy":
            raise ImportError("No module named 'pianistpy' Bearer secret_tok_12345")
        return real_import(name, *args, **kwargs)

    monkeypatch.delitem(sys.modules, "pianistpy", raising=False)
    monkeypatch.setattr(builtins, "__import__", fake_import)
    out = mod.run_upstream_pianistpy({"profile": "nfw"})
    assert out["ok"] is False
    assert out["engine_mode"] == "analytical_preview"
    assert "secret_tok_12345" not in out["error"]
    assert "[REDACTED]" in out["error"]


def test_pianistpy_rejects_bad_types_bools_overflow_and_bad_arrays(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    np = pytest.importorskip("numpy")
    mod = _load_worker("upstream_pianistpy_worker.py", "pp_val_c")
    monkeypatch.setitem(sys.modules, "pianistpy", _make_fake_pianistpy("1.0.2"))

    for bad in (
        "not-a-dict",
        {"mass_msun": True},
        {"mass_msun": 10**400},
        {"mass_msun": float("nan")},
        {"r_s_kpc": False},
        {"r_t_kpc": 5.0, "r_s_kpc": 10.0},
        {"r_a_kpc": 0.0, "anisotropy": "osipkov_merritt"},
        {"r_a_kpc": -2.0, "anisotropy": "cuddeford"},
        {"beta_0": float("inf")},
        {"n_particles": True},
        {"n_particles": 64.5},
        {"n_particles": "bad"},
        {"seed": False},
        {"seed": 1.25},
        {"profile": 123},
        {"profile": "nfw\x00bad"},
        {"anisotropy": ["isotropic"]},
    ):
        out = mod.run_upstream_pianistpy(bad)
        assert out["ok"] is False, f"expected failure for {bad!r}, got {out!r}"
        assert out["engine_mode"] == "analytical_preview"

    # Non-finite or negative mass / zero-particle outputs from fake upstream
    for pos, vel, mass in (
        (np.zeros((0, 3)), np.zeros((0, 3)), np.zeros((0,))),
        (np.full((8, 3), np.nan), np.zeros((8, 3)), np.ones(8)),
        (np.ones((8, 3)), np.full((8, 3), np.inf), np.ones(8)),
        (np.ones((8, 3)), np.zeros((8, 3)), np.array([-1.0] + [1.0] * 7)),
    ):
        monkeypatch.setitem(
            sys.modules,
            "pianistpy",
            _make_fake_pianistpy(pos_override=pos, vel_override=vel, mass_override=mass),
        )
        out = mod.run_upstream_pianistpy({"n_particles": 64})
        assert out["ok"] is False and out["engine_mode"] == "analytical_preview"

    # Unit scaling overflow guard
    monkeypatch.setitem(sys.modules, "pianistpy", _make_fake_pianistpy(m_ref_override=1e-100))
    out_ovf = mod.run_upstream_pianistpy({"mass_msun": 1e308, "n_particles": 64})
    assert out_ovf["ok"] is False and "non-finite" in out_ovf["error"].lower()


def test_pianistpy_main_isolates_chatty_stdout(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("numpy")
    mod = _load_worker("upstream_pianistpy_worker.py", "pp_stdout_c")
    monkeypatch.setitem(sys.modules, "pianistpy", _make_fake_pianistpy("1.0.2", noisy=True))
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps({"n_particles": 64, "profile": "hernquist"})))
    out_buf = io.StringIO()
    err_buf = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out_buf)
    monkeypatch.setattr(sys, "stderr", err_buf)

    assert mod.main() == 0
    assert "CHATTY_" not in out_buf.getvalue()
    assert "CHATTY_PIANISTPY_SOLVE" in err_buf.getvalue()
    data = json.loads(out_buf.getvalue())
    assert data["ok"] is True and data["engine_mode"] == "upstream"
    json.dumps(data, allow_nan=False)


# ---------------------------------------------------------------------------
# upstream_mesa_worker.py
# ---------------------------------------------------------------------------


def test_mesa_missing_package_exits_2(tmp_path: Path) -> None:
    env = _write_mesa_stub(tmp_path, "raise ImportError('no mesa_reader')\n")
    proc = _run_cli("upstream_mesa_worker.py", [], "{}", env=env)
    assert proc.returncode == 2
    assert json.loads(proc.stdout) == {"error": "mesa_reader_not_installed"}


def test_mesa_input_validation_and_secret_redaction(tmp_path: Path) -> None:
    env = _write_mesa_stub(
        tmp_path,
        """\
        import os
        class MesaData:
            def __init__(self, path):
                tok = os.environ.get("HALOSIGHT_API_TOKEN", "")
                raise RuntimeError(f"parse failed with Bearer secret_abc123 and {tok}")
        """,
    )
    secret = "mesa_env_secret_" + "778899"
    env["HALOSIGHT_API_TOKEN"] = secret

    for bad_payload in (
        {"filename": 123, "content": "log_L log_Teff\n"},
        {"filename": "bad\x00name.data", "content": "log_L log_Teff\n"},
        {"filename": "history.data", "content": 456},
        {"filename": "history.data", "content": "abc\x00def"},
        {"filename": "history.data", "content": "   "},
        {},
    ):
        proc = _run_cli("upstream_mesa_worker.py", [], json.dumps(bad_payload), env=env)
        _assert_strict_error_json(proc, expected_rc=1)

    proc_secret = _run_cli(
        "upstream_mesa_worker.py",
        [],
        json.dumps({"filename": "hist\n.data", "content": "header\nlog_L log_Teff\n0 3.7\n"}),
        env=env,
    )
    err = _assert_strict_error_json(proc_secret, expected_rc=1)
    assert secret not in proc_secret.stdout and secret not in proc_secret.stderr
    assert "secret_abc123" not in proc_secret.stdout and "secret_abc123" not in proc_secret.stderr
    assert "[REDACTED]" in err["error"]


def test_mesa_finite_float_and_column_mismatch(tmp_path: Path) -> None:
    mod = _load_worker("upstream_mesa_worker.py", "mesa_helpers_c")
    assert mod._finite_float(True, 9.0) == 9.0
    assert mod._finite_float(10**400, 9.0) == 9.0
    assert mod._finite_float(float("nan"), 9.0) == 9.0
    assert mod._clean_display_filename("dir/my\r\nfile.data") == "dir/myfile.data"
    with pytest.raises(ValueError):
        mod._clean_display_filename("a\x00b")

    env_mismatch = _write_mesa_stub(
        tmp_path,
        """\
        class MesaData:
            def __init__(self, path):
                self.bulk_names = ["log_L", "log_Teff", "star_mass"]
                self._cols = {
                    "log_L": [0.0, 0.1],
                    "log_Teff": [3.76, 3.75],
                    "star_mass": [1.0],
                }
            def data(self, name):
                return self._cols[name]
        """,
    )
    proc = _run_cli(
        "upstream_mesa_worker.py",
        [],
        json.dumps({"filename": "history.data", "content": "dummy"}),
        env=env_mismatch,
    )
    err = _assert_strict_error_json(proc, expected_rc=1)
    assert "length" in err["error"].lower()

    env_dirty = _write_mesa_stub(
        tmp_path,
        """\
        class MesaData:
            def __init__(self, path):
                print("CHATTY_MESA")
                self.bulk_names = ["model_number", "star_age", "star_mass", "log_L", "log_Teff", "log_R"]
                self._cols = {
                    "model_number": [1, 2],
                    "star_age": [1e6, "bad"],
                    "star_mass": [True, None],
                    "log_L": [0.0, float("inf")],
                    "log_Teff": [3.76, 400.0],
                    "log_R": [0.0, 10**400],
                }
            def data(self, name):
                return self._cols[name]
        """,
    )
    proc_ok = _run_cli(
        "upstream_mesa_worker.py",
        [],
        json.dumps({"filename": "history.data", "content": "dummy"}),
        env=env_dirty,
    )
    assert proc_ok.returncode == 0, proc_ok.stderr
    assert "CHATTY_MESA" not in proc_ok.stdout
    assert "CHATTY_MESA" in proc_ok.stderr
    data = json.loads(proc_ok.stdout)
    assert data["engine_mode"] == "upstream_mesa_reader"
    assert math.isfinite(data["summary"]["max_radius_rsun"])
    json.dumps(data, allow_nan=False)


# ---------------------------------------------------------------------------
# upstream_phoebe_worker.py
# ---------------------------------------------------------------------------


def test_phoebe_missing_package_reports_honest_error(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("numpy")
    mod = _load_worker("upstream_phoebe_worker.py", "phoebe_missing_c")
    real_import = builtins.__import__

    def fake_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == "phoebe":
            raise ModuleNotFoundError("No module named 'phoebe'")
        return real_import(name, *args, **kwargs)

    monkeypatch.delitem(sys.modules, "phoebe", raising=False)
    monkeypatch.setattr(builtins, "__import__", fake_import)
    with pytest.raises(ModuleNotFoundError, match="phoebe"):
        mod.run_upstream_phoebe(_sample_phoebe_payload())


def test_phoebe_validates_payload_types_and_domain(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("numpy")
    mod = _load_worker("upstream_phoebe_worker.py", "phoebe_val_c")
    monkeypatch.setitem(sys.modules, "phoebe", _make_fake_phoebe("2.5.4"))

    assert mod._finite_float(True, 5.0) == 5.0
    assert mod._finite_float(10**400, 5.0) == 5.0

    # Too few or too many phases, bool/overflow in phases
    for bad_phases in ([0.0, 0.5], [0.0, True, 0.5], [0.0, 10**400, 0.5], [0.0] * (mod._MAX_PHASES + 1)):
        p = _sample_phoebe_payload()
        p["phases"] = bad_phases
        with pytest.raises(ValueError):
            mod.run_upstream_phoebe(p)

    # Config / roche / derived validation
    mutations: list[tuple[str, str, Any]] = [
        ("config", "morphology", "invalid_morph"),
        ("config", "morphology", 42),
        ("config", "passband", ["kepler"]),
        ("config", "include_ellipsoidal", "true"),
        ("config", "include_reflection", 1),
        ("config", "period_days", 0.0),
        ("config", "period_days", True),
        ("config", "mass_ratio_q", -0.5),
        ("config", "eccentricity", 1.0),
        ("config", "eccentricity", -0.1),
        ("config", "teff1_k", float("nan")),
        ("config", "teff2_k", 0.0),
        ("derived", "semi_major_axis_rsun", -1.0),
        ("derived", "secondary_eclipse_phase", True),
        ("roche", "r1_eff_rsun", 0.0),
        ("roche", "r2_eff_rsun", 0.0),
    ]
    for section, key, value in mutations:
        p = _sample_phoebe_payload()
        p[section][key] = value
        with pytest.raises(ValueError):
            mod.run_upstream_phoebe(p)

    # Missing required numeric key
    p_missing = _sample_phoebe_payload()
    del p_missing["config"]["period_days"]
    with pytest.raises(ValueError, match="period_days"):
        mod.run_upstream_phoebe(p_missing)

    # Contact binary rejects negative fillout_factor, accepts 0.0
    p_neg_contact = _sample_phoebe_payload("contact")
    p_neg_contact["roche"]["fillout_factor"] = -0.1
    with pytest.raises(ValueError, match="fillout_factor"):
        mod.run_upstream_phoebe(p_neg_contact)


def test_phoebe_empty_stdin_and_bad_flag_and_valid_run(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("numpy")
    proc_empty = _run_cli("upstream_phoebe_worker.py", ["--mode", "run"], "   ")
    _assert_strict_error_json(proc_empty, expected_rc=2)

    proc_flag = _run_cli("upstream_phoebe_worker.py", ["--mode", "bogus"], "{}")
    data_flag = _assert_strict_error_json(proc_flag, expected_rc=2)
    assert data_flag["error_code"] == "ArgumentError"

    mod = _load_worker("upstream_phoebe_worker.py", "phoebe_ok_c")
    monkeypatch.setitem(sys.modules, "phoebe", _make_fake_phoebe("2.5.4", noisy=True))
    out_buf = io.StringIO()
    err_buf = io.StringIO()
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(_sample_phoebe_payload("contact"))))
    monkeypatch.setattr(sys, "stdout", out_buf)
    monkeypatch.setattr(sys, "stderr", err_buf)
    monkeypatch.setattr(sys, "argv", ["prog", "--mode", "run"])
    assert mod.main() == 0
    assert "CHATTY_PHOEBE_COMPUTE" not in out_buf.getvalue()
    assert "CHATTY_PHOEBE_COMPUTE" in err_buf.getvalue()
    data = json.loads(out_buf.getvalue())
    assert data["engine_mode"] == "upstream"
    json.dumps(data, allow_nan=False)


# ---------------------------------------------------------------------------
# upstream_mcmc_sim_worker.py
# ---------------------------------------------------------------------------


def test_mcmc_sim_safe_helpers_and_bounded_read(tmp_path: Path) -> None:
    mod = _load_worker("upstream_mcmc_sim_worker.py", "mcmc_helpers_c")
    assert mod._safe_float(True) is None
    assert mod._safe_float(False) is None
    assert mod._safe_float(10**400) is None
    assert mod._safe_float(float("nan")) is None
    assert mod._safe_float(float("inf")) is None
    assert mod._safe_float("3.5") == 3.5

    assert mod._param_int({}, "n", 10, 1, 20) == 10
    assert mod._param_int({"n": 50}, "n", 10, 1, 20) == 20
    assert mod._param_int({"n": None}, "n", 10, 1, 20, none_default=7) == 7
    assert mod._param_float({"x": None}, "x", 3.0, 0.0, 10.0, none_default=0.0) == 0.0
    assert mod._param_bool({"b": None}, "b", True) is True

    assert mod._param_int({"n": 10**400}, "n", 10, 1, 20) == 20
    for bad_int in (True, 1.5, float("nan"), float("inf"), "nope"):
        with pytest.raises(ValueError):
            mod._param_int({"n": bad_int}, "n", 10, 1, 20)
    for bad_float in (False, float("nan"), float("inf"), 10**400, "nope"):
        with pytest.raises(ValueError):
            mod._param_float({"x": bad_float}, "x", 1.0, 0.0, 10.0)
    for bad_bool in ("false", 1, []):
        with pytest.raises(ValueError):
            mod._param_bool({"b": bad_bool}, "b", False)

    big = tmp_path / "big.csv"
    big.write_text("a,b\n" + "1,2\n" * 40, encoding="utf-8")
    with pytest.raises(ValueError, match="byte limit"):
        mod._read_text_bounded(big, max_bytes=32)


def test_mcmc_sim_path_traversal_and_data_roots(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    mod = _load_worker("upstream_mcmc_sim_worker.py", "mcmc_paths_c")
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    ok_file = allowed / "table.csv"
    ok_file.write_text("x,y\n1,2\n", encoding="utf-8")
    bad_file = outside / "secret.csv"
    bad_file.write_text("x,y\n3,4\n", encoding="utf-8")
    escaped_link = allowed / "escape.csv"
    escaped_link.symlink_to(bad_file)

    monkeypatch.setenv("CGS_DATA_ROOTS", str(allowed))
    allowed_dir = allowed / "subdir"
    allowed_dir.mkdir()
    assert mod._validate_file_path(str(ok_file)) == ok_file
    assert mod._validate_file_path(str(allowed_dir), allow_dir=True) == allowed_dir
    with pytest.raises(ValueError, match="directory path is not permitted"):
        mod._validate_file_path(str(allowed_dir), allow_dir=False)
    with pytest.raises(ValueError, match="outside allowed data roots"):
        mod._validate_file_path(str(bad_file))
    with pytest.raises(ValueError, match="outside allowed data roots"):
        mod._validate_file_path(str(outside / "missing.csv"))
    with pytest.raises(ValueError, match="outside allowed data roots"):
        mod._validate_file_path(str(escaped_link))
    with pytest.raises(ValueError, match="outside allowed data roots"):
        mod._validate_file_path(str(outside), allow_dir=False)

    monkeypatch.setenv("CGS_DATA_ROOTS", str(tmp_path / "missing_root"))
    with pytest.raises(ValueError, match="no valid CGS_DATA_ROOTS"):
        mod._validate_file_path(str(ok_file))

    monkeypatch.delenv("CGS_DATA_ROOTS", raising=False)
    for bad_path in (123, "bad\x00.csv", "-flag.csv", "a/../b.csv"):
        with pytest.raises(ValueError):
            mod._validate_file_path(bad_path)
    for bad_name in (123, "bad\nname.csv", "bad\x00.csv", "../escape.csv"):
        with pytest.raises(ValueError):
            mod._validate_filename(bad_name)

    # Grackle data file resolver respects CGS_DATA_ROOTS and rejects bad GRACKLE_DATA_FILE env
    data_dir = allowed / "grackle"
    data_dir.mkdir()
    h5_ok = data_dir / "CloudyData_UVB=HM2012.h5"
    h5_ok.write_bytes(b"HDF5")
    h5_out = outside / "evil.h5"
    h5_out.write_bytes(b"HDF5")

    fake_grackle = types.ModuleType("gracklepy")
    monkeypatch.setenv("CGS_DATA_ROOTS", str(allowed))
    monkeypatch.setenv("GRACKLE_INPUT_DATA_DIR", str(data_dir))
    assert mod._resolve_grackle_data_file({"grackle_data_file": str(h5_ok)}, fake_grackle) == h5_ok
    assert mod._resolve_grackle_data_file({"grackle_data_file": str(h5_out)}, fake_grackle) is None
    assert mod._resolve_grackle_data_file({"grackle_data_file": 123}, fake_grackle) is None
    assert mod._resolve_grackle_data_file({"grackle_data_file": "../evil.h5"}, fake_grackle) is None

    monkeypatch.setenv("GRACKLE_DATA_FILE", str(tmp_path / "bad.txt"))
    assert mod._resolve_grackle_data_file({}, fake_grackle) == h5_ok
    monkeypatch.setenv("GRACKLE_DATA_FILE", "dir/../evil.h5")
    assert mod._resolve_grackle_data_file({}, fake_grackle) == h5_ok


def test_mcmc_sim_cli_rejects_bad_paths_params_and_max_rows(tmp_path: Path) -> None:
    sample = tmp_path / "rv.csv"
    sample.write_text("x,y\n1,2\n3,4\n", encoding="utf-8")

    for bad_payload in (
        {"file_path": 123},
        {"file_path": "../escape.csv"},
        {"filename": "bad\n.csv"},
        {"params": "not-a-dict"},
    ):
        proc = _run_cli(
            "upstream_mcmc_sim_worker.py",
            ["--mode", "run", "--toolkit", "swift"],
            json.dumps(bad_payload),
        )
        _assert_strict_error_json(proc, expected_rc=2)

    for bad_max_rows in (True, "bad"):
        proc = _run_cli(
            "upstream_mcmc_sim_worker.py",
            ["--mode", "inspect", "--toolkit", "swift"],
            json.dumps({"file_path": str(sample), "max_rows": bad_max_rows}),
        )
        assert proc.returncode == 2
        data = json.loads(proc.stdout)
        assert "max_rows" in data["error"]

    proc_ovf = _run_cli(
        "upstream_mcmc_sim_worker.py",
        ["--mode", "inspect", "--toolkit", "swift"],
        f'{{"file_path": {json.dumps(str(sample))}, "max_rows": 1e400}}',
    )
    _assert_strict_error_json(proc_ovf, expected_rc=2)

    proc_ok = _run_cli(
        "upstream_mcmc_sim_worker.py",
        ["--mode", "inspect", "--toolkit", "swift"],
        json.dumps({"file_path": str(sample), "filename": "rv.csv", "max_rows": 4}),
    )
    assert proc_ok.returncode == 0, proc_ok.stderr
    inspected = json.loads(proc_ok.stdout)
    assert inspected["row_count"] == 2 and inspected["format"] == "csv"


def test_mcmc_sim_galfit_inline_image_and_warning_redaction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pytest.importorskip("numpy")
    mod = _load_worker("upstream_mcmc_sim_worker.py", "mcmc_galfit_c")

    fake_astropy = types.ModuleType("astropy")
    fake_io = types.ModuleType("astropy.io")
    fake_fits = types.ModuleType("astropy.io.fits")
    fake_statmorph = types.ModuleType("statmorph")
    monkeypatch.setitem(sys.modules, "astropy", fake_astropy)
    monkeypatch.setitem(sys.modules, "astropy.io", fake_io)
    monkeypatch.setitem(sys.modules, "astropy.io.fits", fake_fits)
    monkeypatch.setitem(sys.modules, "statmorph", fake_statmorph)
    monkeypatch.setattr(
        mod,
        "probe_toolkit",
        lambda tk: {
            "toolkit": tk,
            "env_group": "sed",
            "packages": [
                {"name": "statmorph", "installed": True, "version": "0.5.7"},
                {"name": "astropy", "installed": True, "version": "6.1.0"},
            ],
            "upstream_available": True,
        },
    )

    bad_bool = mod.run_galfit(None, None, {"width": 8, "height": 8, "inline_image": [True] * 64})
    assert bad_bool["engine_mode"] == "analytical_preview" and bad_bool["result"] is None
    assert "booleans" in bad_bool["warnings"][0].lower()

    bad_dim = mod.run_galfit(None, None, {"width": True, "height": 8, "inline_image": [1.0] * 64})
    assert bad_dim["engine_mode"] == "analytical_preview" and bad_dim["result"] is None

    bad_str = mod.run_galfit(None, None, {"width": 8, "height": 8, "inline_image": ["x"] * 64})
    assert bad_str["engine_mode"] == "analytical_preview" and bad_str["result"] is None

    bad_overflow = mod.run_galfit(None, None, {"width": 8, "height": 8, "inline_image": [10**400] * 64})
    assert bad_overflow["engine_mode"] == "analytical_preview" and bad_overflow["result"] is None

    bad_none = mod.run_galfit(None, None, {"width": 8, "height": 8, "inline_image": [None] * 64})
    assert bad_none["engine_mode"] == "analytical_preview" and bad_none["result"] is None

    # main() redacts secrets from caught runner exceptions
    secret = "mcmc_runner_secret_" + "990011"
    monkeypatch.setenv("HALOSIGHT_API_TOKEN", secret)

    def boom(_fp: Any, _fn: Any, _params: Any) -> dict[str, Any]:
        print("CHATTY_RUNNER")
        raise RuntimeError(f"boom with Bearer abcdef123456 and {secret}")

    monkeypatch.setattr(mod, "run_swift", boom)
    out_buf = io.StringIO()
    err_buf = io.StringIO()
    monkeypatch.setattr(sys, "stdin", io.StringIO("{}"))
    monkeypatch.setattr(sys, "stdout", out_buf)
    monkeypatch.setattr(sys, "stderr", err_buf)
    monkeypatch.setattr(sys, "argv", ["prog", "--mode", "run", "--toolkit", "swift"])
    assert mod.main() == 0
    assert "CHATTY_RUNNER" not in out_buf.getvalue()
    assert secret not in out_buf.getvalue()
    assert "abcdef123456" not in out_buf.getvalue()
    data = json.loads(out_buf.getvalue())
    assert data["engine_mode"] == "analytical_preview"
    assert "[REDACTED]" in data["warnings"][0]


def test_mcmc_sim_param_clamping_eazy_zmax_and_emcee_seed(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    np = pytest.importorskip("numpy")
    mod = _load_worker("upstream_mcmc_sim_worker.py", "mcmc_params_c")

    # _param_float and _param_int clamp both default and none_default to [lo, hi]
    assert mod._param_float({}, "z_max", 12.0, 13.5, 15.0) == 13.5
    assert mod._param_float({"z_max": None}, "z_max", 12.0, 13.5, 15.0) == 13.5
    assert mod._param_float({"x": None}, "x", 5.0, 1.0, 3.0, none_default=0.0) == 1.0
    assert mod._param_int({}, "k", 1, 4, 10) == 4
    assert mod._param_int({"k": None}, "k", 1, 4, 10, none_default=20) == 10

    # _run_eazy_photoz_upstream clamps z_max >= z_min + 0.5 when z_min > 11.5 and z_max is omitted or None
    eazy_dir = tmp_path / "eazy_data"
    (eazy_dir / "templates").mkdir(parents=True)
    (eazy_dir / "templates" / "corr_sfhz_13.param").write_text("# templates\n", encoding="utf-8")

    seen_ez_params: list[dict[str, Any]] = []
    fake_eazy = types.ModuleType("eazy")
    fake_utils = types.ModuleType("eazy.utils")
    fake_utils.path_to_eazy_data = lambda: str(eazy_dir)  # type: ignore[attr-defined]
    fake_photoz = types.ModuleType("eazy.photoz")

    class FakePhotoZ:
        def __init__(self, *, params: dict[str, Any], **_kw: Any) -> None:
            seen_ez_params.append(dict(params))
            self.zgrid = np.linspace(params["Z_MIN"], params["Z_MAX"], 5)
            self.lnp = np.zeros((1, 5), dtype=float)
            self.chi2_best = np.array([1.0])
            self.fmodel = np.ones((1, 2), dtype=float)
            self.chi2_fit = np.ones((1, 5), dtype=float)

        def fit_catalog(self, **_kw: Any) -> None:
            return None

    fake_photoz.PhotoZ = FakePhotoZ  # type: ignore[attr-defined]
    fake_eazy.utils = fake_utils  # type: ignore[attr-defined]
    fake_eazy.photoz = fake_photoz  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "eazy", fake_eazy)
    monkeypatch.setitem(sys.modules, "eazy.utils", fake_utils)
    monkeypatch.setitem(sys.modules, "eazy.photoz", fake_photoz)

    bands = [
        {"band": "F150W", "lambda_um": 1.5, "flux_ujy": 1.2, "flux_err_ujy": 0.1},
        {"band": "F200W", "lambda_um": 2.0, "flux_ujy": 1.5, "flux_err_ujy": 0.1},
    ]
    for p_in in ({"z_min": 13}, {"z_min": 13, "z_max": None}):
        res, errs = mod._run_eazy_photoz_upstream(bands, "phot.csv", p_in)
        assert res is not None and not errs

    assert len(seen_ez_params) == 2
    for ezp in seen_ez_params:
        assert ezp["Z_MIN"] == 13.0
        assert ezp["Z_MAX"] == 13.5

    # run_emcee_dynesty accepts uint32 seeds up to 2**32 - 1 and clamps negative seeds to 0
    seen_rng_samples: list[float] = []
    fake_emcee = types.ModuleType("emcee")

    class FakeEnsembleSampler:
        def __init__(self, nwalkers: int, ndim: int, _log_prob: Any, moves: Any = None) -> None:
            self.nwalkers = nwalkers
            self.ndim = ndim
            self.acceptance_fraction = np.full(nwalkers, 0.4)

        def run_mcmc(self, p0: Any, nsteps: int, progress: bool = False) -> None:
            seen_rng_samples.append(float(p0[0, 0]))

        def get_chain(self, discard: int = 0, flat: bool = True) -> Any:
            return np.zeros((self.nwalkers * 4, self.ndim), dtype=float)

    class FakeMoves:
        StretchMove = staticmethod(lambda a=2.0: ("stretch", a))

    fake_emcee.EnsembleSampler = FakeEnsembleSampler  # type: ignore[attr-defined]
    fake_emcee.moves = FakeMoves  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "emcee", fake_emcee)
    monkeypatch.setitem(sys.modules, "dynesty", None)
    monkeypatch.setattr(
        mod,
        "probe_toolkit",
        lambda tk: {
            "toolkit": tk,
            "env_group": "cgm",
            "packages": [{"name": "emcee", "installed": True, "version": "3.1.4"}],
            "upstream_available": True,
        },
    )

    out_u32 = mod.run_emcee_dynesty(None, None, {"seed": 2**32 - 1, "n_walkers": 12, "n_steps": 80})
    out_i32 = mod.run_emcee_dynesty(None, None, {"seed": 2**31 - 1, "n_walkers": 12, "n_steps": 80})
    out_neg = mod.run_emcee_dynesty(None, None, {"seed": -5, "n_walkers": 12, "n_steps": 80})
    assert out_u32["engine_mode"] == "upstream"
    assert out_i32["engine_mode"] == "upstream"
    assert out_neg["engine_mode"] == "upstream"
    assert seen_rng_samples[0] != seen_rng_samples[1]

