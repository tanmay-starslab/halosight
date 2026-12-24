#!/usr/bin/env python3
"""Offline security and robustness unit tests for Wave 12 PR D upstream workers.

Covers:
  - scripts/upstream_ppxf_worker.py
  - scripts/upstream_radex_worker.py
  - scripts/upstream_rebound_worker.py
  - scripts/upstream_rockstar_worker.py

All tests run strictly offline without network access or optional upstream packages.
"""

from __future__ import annotations

import base64
import builtins
import importlib.util
import io
import json
import math
import os
import stat
import subprocess
import sys
import types
from pathlib import Path
from typing import Any

import numpy as np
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


def _install_fake_ppxf(
    monkeypatch: pytest.MonkeyPatch,
    *,
    chatty: bool = False,
    nan_outputs: bool = False,
    with_gas: bool = False,
) -> None:
    fake_pkg = types.ModuleType("ppxf")
    fake_pkg.__version__ = "9.9.9-fake"  # type: ignore[attr-defined]
    fake_util = types.ModuleType("ppxf.ppxf_util")
    fake_solver_mod = types.ModuleType("ppxf.ppxf")

    def _log_rebin(lam: np.ndarray, spec: np.ndarray, velscale: float = 65.0) -> tuple[np.ndarray, np.ndarray, float]:
        if chatty:
            print("CHATTY_PPXF_LOG_REBIN")
        ln_lam = np.linspace(math.log(float(lam[0])), math.log(float(lam[-1])), len(spec))
        return np.asarray(spec, dtype=float), ln_lam, float(velscale)

    def _emission_lines(
        ln_lam_temp: np.ndarray,
        _lam_range: Any,
        _fwhm: Any,
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        if with_gas:
            col = np.zeros(len(ln_lam_temp), dtype=float)
            col[len(ln_lam_temp) // 2] = 1.0
            return col[:, None], np.array(["[OIII]5007"]), np.array([5007.0])
        return np.empty((0, 0)), np.array([]), np.array([])

    class _FakePpxf:
        def __init__(
            self,
            templates: np.ndarray,
            galaxy: np.ndarray,
            noise: np.ndarray,
            velscale: float,
            start: Any,
            **kw: Any,
        ) -> None:
            if chatty:
                print("CHATTY_PPXF_SOLVE")
            n = len(galaxy)
            n_t = templates.shape[1]
            self.chi2 = float("nan") if nan_outputs else 1.2
            if (
                with_gas
                and kw.get("gas_component") is not None
                and isinstance(start, list)
                and len(start) == 2
                and isinstance(start[0], list)
            ):
                self.sol = [np.array([15.0, 120.0, 0.01, -0.02]), np.array([25.0, 80.0])]
                self.error = [np.array([2.0, 5.0, 0.01, 0.01]), np.array([3.0, 4.0])]
                self.gas_bestfit = np.zeros(n, dtype=float)
                self.gas_flux = np.array([float("inf") if nan_outputs else 0.5])
                self.gas_flux_error = np.array([0.05])
            else:
                self.sol = (
                    np.array([float("nan"), 140.0, 0.0, 0.0])
                    if nan_outputs
                    else np.array([12.0, 140.0, 0.0, 0.0])
                )
                self.error = (
                    np.array([float("inf"), 4.0, 0.01, 0.01])
                    if nan_outputs
                    else np.array([1.5, 4.0, 0.01, 0.01])
                )
                self.gas_bestfit = None
            bf = np.asarray(galaxy, dtype=float).copy()
            if nan_outputs:
                bf[0] = float("nan")
            self.bestfit = bf
            weights = np.ones(n_t, dtype=float)
            if nan_outputs and n_t > 0:
                weights[0] = float("inf")
            self.weights = weights
            self.nfev = 7
            self.status = 1

    fake_util.log_rebin = _log_rebin  # type: ignore[attr-defined]
    fake_util.emission_lines = _emission_lines  # type: ignore[attr-defined]
    fake_solver_mod.ppxf = _FakePpxf  # type: ignore[attr-defined]
    fake_pkg.ppxf_util = fake_util  # type: ignore[attr-defined]
    fake_pkg.ppxf = fake_solver_mod  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "ppxf", fake_pkg)
    monkeypatch.setitem(sys.modules, "ppxf.ppxf_util", fake_util)
    monkeypatch.setitem(sys.modules, "ppxf.ppxf", fake_solver_mod)


def _install_fake_pythonradex(
    monkeypatch: pytest.MonkeyPatch,
    *,
    chatty: bool = False,
    nan_outputs: bool = False,
    empty_transitions: bool = False,
) -> None:
    fake_pkg = types.ModuleType("pythonradex")
    fake_pkg.__version__ = "1.2.3-fake"  # type: ignore[attr-defined]
    fake_helpers = types.ModuleType("pythonradex.helpers")
    fake_rt = types.ModuleType("pythonradex.radiative_transfer")
    fake_helpers.B_nu = lambda nu, T: 1.0e-18  # type: ignore[attr-defined]

    class _Level:
        def __init__(self, idx: int, g: int, energy: float) -> None:
            self.index = idx
            self.g = g
            self.E = energy

    class _Trans:
        def __init__(self, nu0: float, a21: float, up: _Level, low: _Level) -> None:
            self.nu0 = nu0
            self.A21 = a21
            self.up = up
            self.low = low

    class _FakeSource:
        def __init__(self, **_kw: Any) -> None:
            if chatty:
                print("CHATTY_RADEX_SOURCE")
            levels = [_Level(i, 2 * i + 1, i * 5.5 * 1.380649e-23) for i in range(4)]
            rad = [] if empty_transitions else [
                _Trans(115.27e9, 7.2e-8, levels[1], levels[0]),
                _Trans(230.54e9, 6.9e-7, levels[2], levels[1]),
                _Trans(345.80e9, 2.5e-6, levels[3], levels[2]),
            ]
            self.emitting_molecule = types.SimpleNamespace(
                coll_transitions={"H2": []},
                rad_transitions=rad,
            )

        def update_parameters(self, **_kw: Any) -> None:
            return None

        def solve_radiative_transfer(self) -> None:
            if chatty:
                print("CHATTY_RADEX_SOLVE")
            if nan_outputs:
                self.level_pop = [0.6, float("nan"), 0.3, float("inf")]
                self.tau_nu0_individual_transitions = [0.4, float("inf"), float("nan")]
                self.Tex = [12.0, float("nan"), float("-inf")]
            else:
                self.level_pop = [0.6, 0.25, 0.1, 0.05]
                self.tau_nu0_individual_transitions = [0.4, 0.8, 0.2]
                self.Tex = [12.0, 18.0, 22.0]

    fake_rt.Source = _FakeSource  # type: ignore[attr-defined]
    fake_pkg.helpers = fake_helpers  # type: ignore[attr-defined]
    fake_pkg.radiative_transfer = fake_rt  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "pythonradex", fake_pkg)
    monkeypatch.setitem(sys.modules, "pythonradex.helpers", fake_helpers)
    monkeypatch.setitem(sys.modules, "pythonradex.radiative_transfer", fake_rt)


def _install_fake_rebound(
    monkeypatch: pytest.MonkeyPatch,
    *,
    chatty: bool = False,
    nan_outputs: bool = False,
    megno_val: float = 2.0,
) -> dict[str, Any]:
    recorded: dict[str, Any] = {}
    fake_rebound = types.ModuleType("rebound")
    fake_rebound.__version__ = "4.4.4-fake"  # type: ignore[attr-defined]

    class _Particle:
        def __init__(self, x: float, y: float, z: float) -> None:
            self.x = x
            self.y = y
            self.z = z

    class _Orbit:
        def __init__(self) -> None:
            self.a = float("nan") if nan_outputs else 1.0
            self.e = float("inf") if nan_outputs else 0.05
            self.inc = 0.2
            self.omega = float("nan") if nan_outputs else 0.5
            self.Omega = 1.0

    class _FakeSim:
        def __init__(self) -> None:
            if chatty:
                print("CHATTY_REBOUND_SIM")
            self.G = 1.0
            self.integrator = ""
            self.dt = 0.0
            self.softening = 0.0
            self.t = 0.0
            self.steps_done = 12
            self.particles: list[_Particle] = []
            recorded["sim"] = self

        def add(self, **kw: Any) -> None:
            px = float("nan") if (nan_outputs and len(self.particles) == 1) else float(kw.get("x", 0.0))
            self.particles.append(_Particle(px, float(kw.get("y", 0.0)), float(kw.get("z", 0.0))))

        def move_to_com(self) -> None:
            return None

        def init_megno(self) -> None:
            recorded["megno_init"] = True

        def energy(self) -> float:
            return float("nan") if nan_outputs else -0.5

        def angular_momentum(self) -> list[float]:
            return [0.0, 0.0, float("inf") if nan_outputs else 1.0]

        def megno(self) -> float:
            return float("nan") if nan_outputs else megno_val

        def orbits(self, **_kw: Any) -> list[_Orbit]:
            return [_Orbit() for _ in range(max(0, len(self.particles) - 1))]

        def integrate(self, t: float, **_kw: Any) -> None:
            self.t = t

    fake_rebound.Simulation = _FakeSim  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "rebound", fake_rebound)
    return recorded


def _block_import(monkeypatch: pytest.MonkeyPatch, blocked_prefixes: tuple[str, ...]) -> None:
    real_import = builtins.__import__

    def _guarded_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if any(name == p or name.startswith(p + ".") for p in blocked_prefixes):
            fake_tok = "ghp_" + "1234567890abcdef"
            raise ModuleNotFoundError(f"Blocked optional package '{name}' (token={fake_tok})")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _guarded_import)


def _valid_ppxf_payload(n: int = 40) -> dict[str, Any]:
    return {
        "wavelength_a": np.linspace(4000.0, 5000.0, n).tolist(),
        "flux": [1.0] * n,
        "flux_err": [0.1] * n,
        "fit_gas": False,
    }


def _valid_rebound_payload() -> dict[str, Any]:
    return {
        "bodies": [
            {"name": "Primary", "color": "#fde047", "mass": 1.0},
            {"name": "Companion", "color": "#38bdf8", "mass": 1.0e-3, "x": 1.0, "vy": 1.0},
        ],
        "integrator": "whfast",
        "t_end_code": 6.28,
        "dt_code": 0.1,
        "n_samples": 4,
    }


CLI_WORKERS: list[tuple[str, list[str], int]] = [
    ("upstream_ppxf_worker.py", [], 1),
    ("upstream_radex_worker.py", ["--mode", "run"], 1),
    ("upstream_radex_worker.py", ["--mode", "parse-upload"], 1),
    ("upstream_rebound_worker.py", [], 1),
    ("upstream_rockstar_worker.py", [], 0),
]


@pytest.mark.parametrize(("script_name", "args", "expected_rc"), CLI_WORKERS)
@pytest.mark.parametrize(
    "payload",
    [
        "",
        "   \n\t  ",
        "{not-json",
        "[]",
        "42",
        "true",
        "null",
        '"hello"',
        '{"x": NaN}',
        '{"x": Infinity}',
        '{"x": -Infinity}',
        '{"x": 1e500}',
    ],
)
def test_cli_rejects_empty_bad_non_object_and_overflow_json(
    script_name: str,
    args: list[str],
    expected_rc: int,
    payload: str,
) -> None:
    proc = _run_cli(script_name, args, payload)
    _assert_strict_error_json(proc, expected_rc=expected_rc)


@pytest.mark.parametrize("bad_args", [[], ["--mode", "unknown"], ["--bogus"]])
def test_radex_cli_rejects_invalid_arguments_with_json(bad_args: list[str]) -> None:
    proc = _run_cli("upstream_radex_worker.py", bad_args, "{}")
    data = _assert_strict_error_json(proc, expected_rc=2)
    assert data["error_code"] == "ArgumentError"


@pytest.mark.parametrize(
    ("filename", "mod_name", "argv", "expected_rc"),
    [
        ("upstream_ppxf_worker.py", "uw_d_ppxf_size", ["upstream_ppxf_worker.py"], 1),
        ("upstream_radex_worker.py", "uw_d_radex_size", ["upstream_radex_worker.py", "--mode", "run"], 1),
        ("upstream_rebound_worker.py", "uw_d_rebound_size", ["upstream_rebound_worker.py"], 1),
        ("upstream_rockstar_worker.py", "uw_d_rockstar_size", ["upstream_rockstar_worker.py"], 0),
    ],
)
def test_main_rejects_oversized_stdin(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    filename: str,
    mod_name: str,
    argv: list[str],
    expected_rc: int,
) -> None:
    mod = _load_worker(filename, mod_name)
    monkeypatch.setattr(mod, "_MAX_STDIN_CHARS", 16)
    monkeypatch.setattr(sys, "stdin", io.StringIO('{"payload":"' + "a" * 32 + '"}'))
    monkeypatch.setattr(sys, "argv", argv)
    rc = mod.main()
    assert rc == expected_rc
    out = capsys.readouterr().out
    data = json.loads(out)
    assert data["ok"] is False
    assert "limit" in data["error"]
    json.dumps(data, allow_nan=False)


@pytest.mark.parametrize(
    ("filename", "mod_name"),
    [
        ("upstream_ppxf_worker.py", "uw_d_ppxf_redact"),
        ("upstream_radex_worker.py", "uw_d_radex_redact"),
        ("upstream_rebound_worker.py", "uw_d_rebound_redact"),
        ("upstream_rockstar_worker.py", "uw_d_rockstar_redact"),
    ],
)
def test_redact_secrets_strips_tokens_and_env_values(
    monkeypatch: pytest.MonkeyPatch,
    filename: str,
    mod_name: str,
) -> None:
    mod = _load_worker(filename, mod_name)
    secret_env_val = "SuperSecretEnvValue98765"
    monkeypatch.setenv("HALOSIGHT_TEST_API_TOKEN", secret_env_val)
    ghp_fake = "ghp_" + "0123456789abcdef"
    sk_fake = "sk-" + "abcdefghijklmnop"
    aws_fake = "AKIA" + "1234567890ABCDEF"
    raw = (
        f"Bearer my-jwt-token {ghp_fake} {sk_fake} "
        f"{aws_fake} password=hunter2 {secret_env_val}"
    )
    redacted = mod._redact_secrets(raw)
    for needle in (
        "my-jwt-token",
        ghp_fake,
        sk_fake,
        aws_fake,
        "hunter2",
        secret_env_val,
    ):
        assert needle not in redacted
    assert "[REDACTED]" in redacted


def test_ppxf_missing_package_reports_honest_redacted_error(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load_worker("upstream_ppxf_worker.py", "uw_d_ppxf_missing")
    _block_import(monkeypatch, ("ppxf",))
    fake_tok = "ghp_" + "1234567890abcdef"
    with pytest.raises(RuntimeError, match="not importable") as exc_info:
        mod.run_upstream_ppxf(_valid_ppxf_payload())
    assert fake_tok not in str(exc_info.value)

    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(_valid_ppxf_payload())))
    rc = mod.main()
    assert rc == 1
    data = json.loads(capsys.readouterr().out)
    assert data["ok"] is False
    assert data["error_code"] == "RuntimeError"
    assert fake_tok not in data["error"]


def test_ppxf_validates_params_arrays_templates_and_helpers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_ppxf_worker.py", "uw_d_ppxf_val")
    _install_fake_ppxf(monkeypatch)

    assert mod._finite_float(True, 9.0) == 9.0
    assert mod._finite_float(float("nan"), 3.0) == 3.0
    assert mod._finite_float(10**400, 4.0) == 4.0
    assert mod._is_uniform_log_grid(np.array([0.0, 1.0]), 65.0) is False
    assert mod._is_uniform_log_grid(np.array([4000.0, 4001.0]), -5.0) is False
    assert mod._is_uniform_log_grid(np.exp(np.linspace(8.0, 8.1, 10)), (0.1 / 9.0) * mod.C_KMS) is True

    with pytest.raises(ValueError, match="object"):
        mod.run_upstream_ppxf(["not-a-dict"])  # type: ignore[arg-type]

    for key in ("wavelength_a", "flux", "flux_err"):
        bad = _valid_ppxf_payload()
        del bad[key]
        with pytest.raises(ValueError, match="Missing required field"):
            mod.run_upstream_ppxf(bad)

    bad_cases: list[tuple[dict[str, Any], str]] = [
        ({**_valid_ppxf_payload(), "wavelength_a": "not-array"}, "1D numeric array"),
        ({**_valid_ppxf_payload(), "wavelength_a": [[4000.0] * 40]}, "1D numeric array"),
        ({**_valid_ppxf_payload(), "flux": [True] * 40}, "finite numbers"),
        ({**_valid_ppxf_payload(), "flux": [None] * 40}, "finite numbers"),
        ({**_valid_ppxf_payload(), "flux": [1.0] * 10}, "equal length >= 32"),
        ({**_valid_ppxf_payload(), "flux": [float("nan")] * 40}, "finite values"),
        ({**_valid_ppxf_payload(), "wavelength_a": np.linspace(-10.0, 10.0, 40).tolist()}, "strictly positive"),
        ({**_valid_ppxf_payload(), "wavelength_a": np.linspace(5000.0, 4000.0, 40).tolist()}, "strictly increasing"),
        ({**_valid_ppxf_payload(), "flux_err": [0.0] * 40}, "strictly positive"),
        ({**_valid_ppxf_payload(), "velscale_kms": True}, "not bool"),
        ({**_valid_ppxf_payload(), "velscale_kms": float("inf")}, "finite"),
        ({**_valid_ppxf_payload(), "velscale_kms": 0.0}, "positive"),
        ({**_valid_ppxf_payload(), "velscale_kms": 0.01}, "0.1"),
        ({**_valid_ppxf_payload(), "degree": True}, "not bool"),
        ({**_valid_ppxf_payload(), "degree": 1.5}, "integer"),
        ({**_valid_ppxf_payload(), "degree": -2}, "degree"),
        ({**_valid_ppxf_payload(), "degree": 51}, "degree"),
        ({**_valid_ppxf_payload(), "mdegree": -1}, "mdegree"),
        ({**_valid_ppxf_payload(), "fit_gas": "false"}, "boolean"),
        ({**_valid_ppxf_payload(), "tie_gas_kinematics": 1}, "boolean"),
        ({**_valid_ppxf_payload(), "fit_moments_4": "yes"}, "boolean"),
        ({**_valid_ppxf_payload(), "start_v_kms": 500_000.0}, "< c"),
        ({**_valid_ppxf_payload(), "start_sigma_kms": 0.0}, "dispersion"),
        ({**_valid_ppxf_payload(), "start_gas_sigma_kms": 400_000.0}, "dispersion"),
        ({**_valid_ppxf_payload(), "flux": [0.0] * 40}, "flux scale"),
        ({**_valid_ppxf_payload(), "stellar_template_meta": "bad"}, "list of objects"),
        ({**_valid_ppxf_payload(), "stellar_template_meta": ["bad"]}, "objects"),
        ({**_valid_ppxf_payload(), "stellar_templates": "bad"}, "list of 1D arrays"),
        ({**_valid_ppxf_payload(), "stellar_templates": ["bad"]}, "1D numeric arrays"),
    ]
    for bad_payload, msg in bad_cases:
        with pytest.raises(ValueError, match=msg):
            mod.run_upstream_ppxf(bad_payload)

    # Mismatched or non-finite custom stellar templates matching padded length
    n_pix = 40
    velscale = 65.0
    pad_pix = max(64, int(math.ceil(3200.0 / velscale)))
    n_temp = n_pix + 2 * pad_pix
    bad_mismatch = {**_valid_ppxf_payload(), "stellar_templates": [[1.0] * n_temp, [1.0] * (n_temp - 1)]}
    with pytest.raises(ValueError, match="padded wavelength grid length"):
        mod.run_upstream_ppxf(bad_mismatch)

    bad_nan_tmpl = {**_valid_ppxf_payload(), "stellar_templates": [[float("nan")] * n_temp]}
    with pytest.raises(ValueError, match="finite values"):
        mod.run_upstream_ppxf(bad_nan_tmpl)


def test_ppxf_main_isolates_chatty_stdout_and_sanitizes_outputs(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load_worker("upstream_ppxf_worker.py", "uw_d_ppxf_run")
    _install_fake_ppxf(monkeypatch, chatty=True, nan_outputs=True, with_gas=True)
    payload = {
        **_valid_ppxf_payload(),
        "fit_gas": True,
        "stellar_template_meta": [{"id": "partial_ssp"}],
    }
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(payload)))
    rc = mod.main()
    captured = capsys.readouterr()
    assert rc == 0
    assert "CHATTY_" not in captured.out
    assert "CHATTY_PPXF_LOG_REBIN" in captured.err
    assert "CHATTY_PPXF_SOLVE" in captured.err
    out = json.loads(captured.out)
    json.dumps(out, allow_nan=False)
    assert out["engine_mode"] == "upstream"
    assert out["template_weights"][0]["id"] == "partial_ssp"
    assert out["emission_lines"][0]["label"] == "[OIII]5007"
    assert math.isfinite(out["emission_lines"][0]["integrated_flux"])


def test_radex_missing_package_reports_honest_redacted_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_radex_worker.py", "uw_d_radex_missing")
    _block_import(monkeypatch, ("pythonradex",))
    with pytest.raises(RuntimeError, match="not importable") as exc_info:
        mod.run_upstream_pythonradex({"molecule": "co"})
    assert ("ghp_" + "1234567890abcdef") not in str(exc_info.value)


def test_radex_validates_run_inputs_and_isolates_chatty_stdout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_radex_worker.py", "uw_d_radex_run")
    _install_fake_pythonradex(monkeypatch, chatty=True, nan_outputs=True)

    with pytest.raises(ValueError, match="object"):
        mod.run_upstream_pythonradex(42)  # type: ignore[arg-type]

    for bad_req, msg in [
        ({"molecule": 123}, "molecule"),
        ({"geometry": ["lvg"]}, "geometry"),
        ({"t_kin_k": True}, "not bool"),
        ({"t_kin_k": float("nan")}, "finite"),
        ({"t_kin_k": -5.0}, "positive"),
        ({"line_width_kms": 0.0}, "positive"),
        ({"t_bg_k": -1.0}, "positive"),
        ({"log_n_h2": 500.0}, "within"),
        ({"log_col_density": -50.0}, "within"),
        ({"lamda_dat_content": 123}, "string"),
        ({"lamda_dat_content": "!MOLECULE\x00\nCO\n"}, "NUL"),
        ({"lamda_filename": "../evil.dat"}, "path traversal"),
        ({"lamda_filename": "bad\nname.dat"}, "control"),
        ({"observed_sled": "not-list"}, "list"),
        ({"observed_sled": ["not-dict"]}, "objects"),
    ]:
        with pytest.raises(ValueError, match=msg):
            mod.run_upstream_pythonradex(bad_req)

    # Valid run with unknown molecule/geometry falls back to co/lvg and sanitizes NaN/Inf
    custom_dat = "!MOLECULE\nCO\x07\n!NUMBER OF ENERGY LEVELS\n2\n"
    buf_err = io.StringIO()
    monkeypatch.setattr(sys, "stderr", buf_err)
    out = mod.run_upstream_pythonradex(
        {
            "molecule": "unknown_species",
            "geometry": "unknown_geom",
            "lamda_dat_content": custom_dat,
            "lamda_filename": "dir/custom.dat",
            "observed_sled": [
                {"j_upper": True, "flux_cgs": 1.0},
                {"j_upper": 1, "t_r_k": 5.0, "uncertainty": "bad"},
                {"j_upper": 2, "flux_cgs": 1.0e-6, "uncertainty": 2.0e-7},
            ],
        }
    )
    json.dumps(out, allow_nan=False)
    assert "CHATTY_RADEX_SOLVE" in buf_err.getvalue()
    assert out["summary"]["molecule"] == "CO"
    assert out["observed_comparison"]["matched_lines"] == 2
    assert out["observed_comparison"]["reduced_chi2"] is not None

    # Empty radiative transitions raise honest RuntimeError
    _install_fake_pythonradex(monkeypatch, empty_transitions=True)
    with pytest.raises(RuntimeError, match="no radiative transitions"):
        mod.run_upstream_pythonradex({"molecule": "co"})


def test_radex_parse_upload_and_lamda_hardening(monkeypatch: pytest.MonkeyPatch) -> None:
    mod = _load_worker("upstream_radex_worker.py", "uw_d_radex_upload")

    assert mod._sanitize_filename("dir/sub/co.dat") == "co.dat"
    assert mod._sanitize_filename("a..b.csv") == "a..b.csv"
    for bad_name in ("../../etc/passwd", "..\\..\\evil.dat", "bad\x00.dat", "bad\n.csv", ".", "..", 123):
        with pytest.raises(ValueError):
            mod._sanitize_filename(bad_name)

    with pytest.raises(ValueError, match="object"):
        mod.parse_upload([])  # type: ignore[arg-type]

    for bad_payload in [
        {"filename": "a.csv"},
        {"filename": "a.csv", "content_base64": ""},
        {"filename": "a.csv", "content_base64": 123},
        {"filename": "a.csv", "content_base64": "%%%bad%%%"},
        {"filename": "a.csv", "content_base64": base64.b64encode(b"").decode("ascii")},
        {"filename": "a.exe", "content_base64": base64.b64encode(b"abc").decode("ascii")},
        {"filename": "../../evil.csv", "content_base64": base64.b64encode(b"j_upper,t_r_k\n1,2\n").decode("ascii")},
        {"filename": "a.json", "content_base64": base64.b64encode(b"42").decode("ascii")},
        {"filename": "a.json", "content_base64": base64.b64encode(b'[{"j_upper":1,"t_r_k":NaN}]').decode("ascii")},
        {"filename": "a.json", "content_base64": base64.b64encode(b'[{"j_upper":1,"t_r_k":1e500}]').decode("ascii")},
        {"filename": "a.json", "content_base64": base64.b64encode(b'["not-an-object"]').decode("ascii")},
        {"filename": "a.json", "content_base64": base64.b64encode(b'{"transitions":"nope"}').decode("ascii")},
        {"filename": "a.csv", "content_base64": base64.b64encode(b"# comment only\n").decode("ascii")},
    ]:
        with pytest.raises(ValueError):
            mod.parse_upload(bad_payload)

    # Row cap enforcement
    monkeypatch.setattr(mod, "_MAX_TABLE_ROWS", 2)
    too_many_csv = "j_upper,t_r_k\n1,1.0\n2,2.0\n3,3.0\n"
    with pytest.raises(ValueError, match="row limit"):
        mod.parse_upload(
            {"filename": "big.csv", "content_base64": base64.b64encode(too_many_csv.encode("utf-8")).decode("ascii")}
        )
    monkeypatch.setattr(mod, "_MAX_TABLE_ROWS", 50_000)

    # Tabular .dat, TSV, and whitespace .txt SLED parsing skip bool/non-finite rows
    txt_data = "j_upper t_r_k uncertainty\n1 5.0 0.5\n2 nan 0.5\n"
    res_txt = mod.parse_upload(
        {"filename": "sled.dat", "content_base64": base64.b64encode(txt_data.encode("utf-8")).decode("ascii")}
    )
    assert res_txt["kind"] == "observed_sled"
    assert res_txt["row_count"] == 1

    # LAMDA parser hardening
    with pytest.raises(ValueError, match="NUL"):
        mod.parse_lamda_dat("!MOLECULE\x00\nCO\n", "co.dat")
    with pytest.raises(ValueError, match="malformed"):
        mod.parse_lamda_dat("!NUMBER OF ENERGY LEVELS\nabc\n", "co.dat")
    with pytest.raises(ValueError, match="maximum"):
        mod.parse_lamda_dat("!NUMBER OF ENERGY LEVELS\n99999\n!NUMBER OF RADIATIVE TRANSITIONS\n10\n", "co.dat")
    bad_freq_dat = mod.synthesize_lamda_datafile("co", 50.0).replace(
        f"{mod._transition_freq_ghz('co', 1):14.6f}", f"{'nan':>14}", 1
    )
    parsed_bad_freq = mod.parse_lamda_dat(bad_freq_dat, "sub/co.dat")
    assert parsed_bad_freq["filename"] == "co.dat"
    assert parsed_bad_freq["freq_min_ghz"] is not None and math.isfinite(parsed_bad_freq["freq_min_ghz"])
    assert parsed_bad_freq["freq_min_ghz"] > 200.0

    # Missing optional astropy/h5py reported honestly
    _block_import(monkeypatch, ("astropy", "h5py"))
    b64_dummy = base64.b64encode(b"FAKEBYTES").decode("ascii")
    with pytest.raises(RuntimeError, match="astropy"):
        mod.parse_upload({"filename": "sled.fits", "content_base64": b64_dummy})
    with pytest.raises(RuntimeError, match="h5py"):
        mod.parse_upload({"filename": "sled.h5", "content_base64": b64_dummy})


def test_rebound_missing_package_and_validation_and_sanitization(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load_worker("upstream_rebound_worker.py", "uw_d_rebound")
    assert mod._safe_float(True, 5.0) == 5.0
    assert mod._safe_float(10**400, 6.0) == 6.0

    # Honest error when rebound missing
    _block_import(monkeypatch, ("rebound",))
    with pytest.raises(RuntimeError, match="not available") as exc_info:
        mod.run_upstream_rebound(_valid_rebound_payload())
    assert ("ghp_" + "1234567890abcdef") not in str(exc_info.value)

    # Restore import and install stub
    monkeypatch.undo()
    recorded = _install_fake_rebound(monkeypatch, chatty=True, nan_outputs=True, megno_val=3.5)

    bad_cases: list[tuple[Any, str]] = [
        ("not-dict", "object"),
        ({"bodies": []}, "at least 2"),
        ({"bodies": [{"mass": 1.0}] * 600}, "maximum"),
        ({**_valid_rebound_payload(), "integrator": 123}, "string"),
        ({**_valid_rebound_payload(), "integrator": "rk4"}, "Unsupported"),
        ({**_valid_rebound_payload(), "t_end_code": True}, "not bool"),
        ({**_valid_rebound_payload(), "dt_code": float("nan")}, "finite"),
        ({**_valid_rebound_payload(), "time_scale": -1.0}, "positive"),
        ({**_valid_rebound_payload(), "softening": -0.1}, "non-negative"),
        ({**_valid_rebound_payload(), "n_samples": True}, "not bool"),
        ({**_valid_rebound_payload(), "n_samples": 4.5}, "integer"),
        ({**_valid_rebound_payload(), "enable_megno": "false"}, "boolean"),
        ({**_valid_rebound_payload(), "tracked_body_index": "bad"}, "integer"),
        ({**_valid_rebound_payload(), "bodies": ["bad", {"mass": 1.0}]}, "object"),
        ({**_valid_rebound_payload(), "bodies": [{"mass": True}, {"mass": 1.0}]}, "not bool"),
        ({**_valid_rebound_payload(), "bodies": [{"mass": -1.0}, {"mass": 1.0}]}, "invalid mass"),
        ({**_valid_rebound_payload(), "bodies": [{"mass": 1.0, "x": float("inf")}, {"mass": 1.0}]}, "finite"),
        ({**_valid_rebound_payload(), "bodies": [{"mass": 1.0, "name": 123}, {"mass": 1.0}]}, "string"),
        ({**_valid_rebound_payload(), "bodies": [{"mass": 1.0, "color": ["red"]}, {"mass": 1.0}]}, "string"),
    ]
    for bad_payload, msg in bad_cases:
        with pytest.raises(ValueError, match=msg):
            mod.run_upstream_rebound(bad_payload)

    # Valid run with chatty stdout and NaN upstream outputs
    capsys.readouterr()
    payload = {**_valid_rebound_payload(), "integrator": "velocity_verlet", "tracked_body_index": 99}
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(payload)))
    rc = mod.main()
    captured = capsys.readouterr()
    assert rc == 0
    assert "CHATTY_" not in captured.out
    assert "CHATTY_REBOUND_SIM" in captured.err
    assert recorded["sim"].integrator == "leapfrog"
    assert recorded.get("megno_init") is True
    out = json.loads(captured.out)
    json.dumps(out, allow_nan=False)
    assert out["diagnostics"]["tracked_body_name"] == "Companion"

    # Chaotic regime when megno > 2.6
    _install_fake_rebound(monkeypatch, chatty=False, nan_outputs=False, megno_val=4.0)
    res_chaos = mod.run_upstream_rebound(_valid_rebound_payload())
    assert res_chaos["diagnostics"]["chaos_regime"] == "Chaotic"
    assert res_chaos["diagnostics"]["lyapunov_time"] is not None

    # Disabled MEGNO
    res_dis = mod.run_upstream_rebound({**_valid_rebound_payload(), "enable_megno": False})
    assert res_dis["diagnostics"]["chaos_regime"] == "Disabled"
    assert res_dis["diagnostics"]["lyapunov_time"] is None


def test_rockstar_honest_missing_packages_and_yt_only_is_not_upstream(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load_worker("upstream_rockstar_worker.py", "uw_d_rockstar_missing")

    def _probe_only_yt(name: str, dist: str | None = None) -> dict[str, Any]:
        return {"name": name, "installed": name == "yt", "version": "4.3.0" if name == "yt" else None}

    monkeypatch.setattr(mod, "_probe_pkg", _probe_only_yt)
    monkeypatch.setattr(mod, "_find_rockstar_binary", lambda: None)
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps({"params": {"log_host_mass": 12.1}})))
    rc = mod.main()
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is False
    assert out["engine_mode"] == "analytical_preview"
    assert out["upstream_available"] is False


def test_rockstar_path_traversal_data_roots_and_param_validation(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> None:
    mod = _load_worker("upstream_rockstar_worker.py", "uw_d_rockstar_val")

    assert mod._safe_float(True, 1.5) == 1.5
    assert mod._safe_float(10**400, 2.5) == 2.5
    assert mod._safe_int(True, 7, 1, 10) == 7
    assert mod._safe_int(float("nan"), 8, 1, 10) == 8

    allowed_root = tmp_path / "allowed"
    allowed_root.mkdir()
    good_file = allowed_root / "halos.h5"
    good_file.write_bytes(b"HDF")
    outside_file = tmp_path / "outside.h5"
    outside_file.write_bytes(b"HDF")
    subdir = allowed_root / "subdir"
    subdir.mkdir()

    monkeypatch.setenv("CGS_DATA_ROOTS", str(allowed_root))
    assert mod._validate_file_path(str(good_file)) == str(good_file)
    for bad_path in (
        123,
        "bad\x00.h5",
        "-flag.h5",
        "../outside.h5",
        str(allowed_root / ".." / "outside.h5"),
        str(outside_file),
        str(subdir),
    ):
        with pytest.raises(ValueError):
            mod._validate_file_path(bad_path)

    monkeypatch.setenv("CGS_DATA_ROOTS", str(tmp_path / "nonexistent_root"))
    with pytest.raises(ValueError, match="CGS_DATA_ROOTS"):
        mod._validate_file_path(str(good_file))
    monkeypatch.delenv("CGS_DATA_ROOTS", raising=False)

    # CLI validation rejects wrong-typed params, uploaded_rows, file_path, and extreme log_host_mass
    for bad_payload in (
        {"params": "not-dict"},
        {"uploaded_rows": "not-list"},
        {"file_path": "../secret.h5"},
        {"file_path": 123},
        {"params": {"log_host_mass": True}},
        {"params": {"log_host_mass": 500.0}},
        {"params": {"redshift": "high"}},
    ):
        monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(bad_payload)))
        rc = mod.main()
        assert rc == 0
        out = json.loads(capsys.readouterr().out)
        assert out["ok"] is False
        assert out["engine_mode"] == "analytical_preview"

    # Uploaded rows helper handles overflow log_m_vir and non-dict entries safely
    rows_res = mod._analyze_uploaded_rows(
        [
            "bad",
            {"is_subhalo": False, "m_vir_msun": 1e12},
            {"log_m_vir": 500.0},
            {"m_sub": 1e11},
            {"m_sub": 3e10},
            {"m_sub": 1e10},
        ],
        1e12,
    )
    assert rows_res is not None
    assert rows_res["uploaded_shmf_alpha"] >= 0.2


def test_rockstar_binary_env_isolation_stdout_redirect_and_hdf5_warning(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> None:
    mod = _load_worker("upstream_rockstar_worker.py", "uw_d_rockstar_bin")
    secret_val = "SecretRockstarToken12345"
    monkeypatch.setenv("ROCKSTAR_API_TOKEN", secret_val)
    monkeypatch.setattr(mod.shutil, "which", lambda _name: None)
    non_exec = tmp_path / "not_exec_rockstar"
    non_exec.write_text("#!/bin/sh\n", encoding="utf-8")
    monkeypatch.setenv("ROCKSTAR_EXE", str(non_exec))
    assert mod._find_rockstar_binary() is None
    monkeypatch.setenv("ROCKSTAR_EXE", str(tmp_path))
    assert mod._find_rockstar_binary() is None
    monkeypatch.setattr(mod.os, "environ", {**os.environ, "ROCKSTAR_EXE": "/bad\x00/rockstar"})
    assert mod._find_rockstar_binary() is None
    monkeypatch.setattr(mod.os, "environ", dict(os.environ))

    fake_bin = tmp_path / "rockstar"
    leak_file = tmp_path / "seen_env.txt"
    fake_bin.write_text(
        f"""#!/usr/bin/env python3
import os, sys
from pathlib import Path
Path({str(leak_file)!r}).write_text(os.environ.get("ROCKSTAR_API_TOKEN", "MISSING"), encoding="utf-8")
cfg = Path(sys.argv[2]).read_text(encoding="utf-8")
outbase = next(ln.split("=", 1)[1].strip().strip('"') for ln in cfg.splitlines() if ln.startswith("OUTBASE"))
Path(outbase).mkdir(parents=True, exist_ok=True)
(Path(outbase) / "halos_0.0.ascii").write_text("# id\\n0 100 1e12\\n", encoding="utf-8")
""",
        encoding="utf-8",
    )
    fake_bin.chmod(fake_bin.stat().st_mode | stat.S_IXUSR)
    res = mod._try_run_rockstar_binary(str(fake_bin), {"log_host_mass": 12.08})
    assert res == {"rockstar_binary_executed": True, "rockstar_halos_found": 1}
    assert leak_file.read_text(encoding="utf-8") == "MISSING"

    # Chatty stdout during probe + HDF5 failure turns into redacted warning, not crash
    bad_h5 = tmp_path / "corrupt.h5"
    bad_h5.write_bytes(b"NOT_HDF5")

    def _chatty_probe(name: str, dist: str | None = None) -> dict[str, Any]:
        print("CHATTY_ROCKSTAR_PROBE")
        return {"name": name, "installed": False, "version": None}

    def _exploding_h5(_path: str) -> dict[str, Any] | None:
        raise RuntimeError(f"bad hdf5 with {secret_val}")

    monkeypatch.setattr(mod, "_probe_pkg", _chatty_probe)
    monkeypatch.setattr(mod, "_find_rockstar_binary", lambda: str(fake_bin))
    monkeypatch.setattr(mod, "_inspect_hdf5_file", _exploding_h5)
    stdin_payload = json.dumps({"params": {"log_host_mass": 12.08}, "file_path": str(bad_h5)})
    monkeypatch.setattr(sys, "stdin", io.StringIO(stdin_payload))
    rc = mod.main()
    captured = capsys.readouterr()
    assert rc == 0
    assert "CHATTY_" not in captured.out
    assert "CHATTY_ROCKSTAR_PROBE" in captured.err
    out = json.loads(captured.out)
    assert out["ok"] is True
    assert out["engine_mode"] == "upstream"
    assert out["summary"]["rockstar_halos_found"] == 1
    assert out["warnings"] and secret_val not in out["warnings"][0]
    assert "[REDACTED]" in out["warnings"][0]
    assert os.environ["ROCKSTAR_API_TOKEN"] == secret_val


def test_r1_fixes_radex_rms_overflow_rockstar_log_mass_and_ppxf_empty_meta(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    radex_mod = _load_worker("upstream_radex_worker.py", "uw_d_radex_r1")
    comp = radex_mod._compute_observed_comparison(
        [{"j_upper": 1, "label": "CO 1-0", "surface_flux_cgs": 0.0}],
        [{"j_upper": 1, "flux_cgs": 1e200}],
    )
    assert comp is not None
    assert math.isfinite(comp["rms_residual"])
    assert comp["rms_residual"] == pytest.approx(1e200)

    rockstar_mod = _load_worker("upstream_rockstar_worker.py", "uw_d_rockstar_r1")
    sub = rockstar_mod._analyze_uploaded_rows(
        [{"log_m_vir": 10.0}, {"log_m_vir": 299.0}, {"log_m_vir": 300.0}],
        host_mass=10.0**-50.0,
    )
    assert sub is not None
    assert "uploaded_shmf_alpha" in sub
    assert math.isfinite(sub["uploaded_shmf_alpha"])

    ppxf_mod = _load_worker("upstream_ppxf_worker.py", "uw_d_ppxf_r1")
    _install_fake_ppxf(monkeypatch)
    res = ppxf_mod.run_upstream_ppxf({**_valid_ppxf_payload(), "stellar_template_meta": []})
    assert [w["id"] for w in res["template_weights"]] == ["ssp_young", "ssp_inter", "ssp_old"]
