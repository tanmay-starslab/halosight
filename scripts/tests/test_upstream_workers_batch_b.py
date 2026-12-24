#!/usr/bin/env python3
"""Offline security and robustness unit tests for Wave 6 PR B upstream workers.

Covers:
  - scripts/upstream_eazy_sextractor_worker.py
  - scripts/upstream_emcee_dynesty_worker.py
  - scripts/upstream_galapy_worker.py
  - scripts/upstream_lenstronomy_worker.py

All tests run strictly offline without network access or optional upstream packages.
"""

from __future__ import annotations

import base64
import importlib.metadata
import importlib.util
import io
import json
import subprocess
import sys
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


def _run_cli(script_name: str, args: list[str], stdin_text: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / script_name), *args],
        input=stdin_text,
        text=True,
        capture_output=True,
        timeout=600,
        check=False,
    )


def _assert_strict_error_json(proc: subprocess.CompletedProcess[str], *, expected_rc: int) -> dict[str, Any]:
    assert "Traceback" not in proc.stderr, proc.stderr
    assert "Traceback" not in proc.stdout, proc.stdout
    assert proc.returncode == expected_rc, f"rc={proc.returncode} out={proc.stdout!r} err={proc.stderr!r}"
    data = json.loads(proc.stdout)
    assert isinstance(data, dict)
    assert data.get("ok") is False
    assert isinstance(data.get("error"), str) and data["error"].strip()
    json.dumps(data, allow_nan=False)
    return data


def _valid_lenstronomy_payload(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "z_lens": 0.295,
        "z_source": 0.654,
        "h0_kms_mpc": 73.3,
        "omega_m": 0.30,
        "theta_e_arcsec": 1.63,
        "axis_ratio_q": 0.78,
        "lens_pa_deg": -32.0,
        "gamma_ext": 0.089,
        "gamma_ext_pa_deg": 24.0,
        "subhalo_enabled": False,
        "subhalo_log10_m200": 9.2,
        "subhalo_c200": 18.0,
        "subhalo_x_arcsec": 1.15,
        "subhalo_y_arcsec": 0.75,
        "source_x_arcsec": 0.14,
        "source_y_arcsec": -0.06,
        "source_r_eff_arcsec": 0.22,
        "source_sersic_n": 1.5,
        "source_axis_ratio": 0.75,
        "source_pa_deg": 20.0,
        "fov_half_arcsec": 3.6,
        "grid_size": 32,
    }
    base.update(overrides)
    return base


def _valid_emcee_payload(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "sampler": "emcee",
        "model": "exoplanet_rv",
        "n_walkers": 12,
        "n_steps": 45,
        "n_live": 32,
        "seed": 7,
        "data": [
            {"x": 0.1, "y_obs": 1.0, "y_err": 0.1},
            {"x": 0.5, "y_obs": 2.1, "y_err": 0.2},
            {"x": 1.2, "y_obs": -0.8, "y_err": 0.15},
        ],
        "parameters": [
            {
                "name": "K",
                "mcmc_median": 5.0,
                "mcmc_err_plus": 0.5,
                "mcmc_err_minus": 0.5,
                "prior_min": 0.0,
                "prior_max": 20.0,
            },
            {
                "name": "P",
                "mcmc_median": 3.0,
                "mcmc_err_plus": 0.2,
                "mcmc_err_minus": 0.2,
                "prior_min": 1.0,
                "prior_max": 10.0,
            },
            {
                "name": "phi",
                "mcmc_median": 0.0,
                "mcmc_err_plus": 0.3,
                "mcmc_err_minus": 0.3,
                "prior_min": -3.2,
                "prior_max": 3.2,
            },
        ],
    }
    base.update(overrides)
    return base


# ---------------------------------------------------------------------------
# Cross-worker CLI stdin hardening (overflow literals, non-objects, oversize)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("script_name", "args", "expected_rc"),
    [
        ("upstream_eazy_sextractor_worker.py", [], 0),
        ("upstream_emcee_dynesty_worker.py", [], 0),
        ("upstream_galapy_worker.py", [], 0),
        ("upstream_lenstronomy_worker.py", ["--mode", "run"], 1),
        ("upstream_lenstronomy_worker.py", ["--mode", "load-data"], 1),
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
        "42",
        "[1, 2, 3]",
        "{broken",
    ],
)
def test_cli_rejects_overflow_literals_and_bad_json(
    script_name: str, args: list[str], expected_rc: int, payload: str
) -> None:
    proc = _run_cli(script_name, args, payload)
    _assert_strict_error_json(proc, expected_rc=expected_rc)


@pytest.mark.parametrize(
    ("script_name", "args", "expected_rc"),
    [
        ("upstream_eazy_sextractor_worker.py", [], 0),
        ("upstream_emcee_dynesty_worker.py", [], 0),
        ("upstream_galapy_worker.py", [], 0),
        ("upstream_lenstronomy_worker.py", ["--mode", "run"], 1),
        ("upstream_lenstronomy_worker.py", ["--mode", "load-data"], 1),
    ],
)
def test_cli_handles_empty_and_deeply_nested_stdin(
    script_name: str, args: list[str], expected_rc: int
) -> None:
    for empty in ("", "   \n\t "):
        proc = _run_cli(script_name, args, empty)
        _assert_strict_error_json(proc, expected_rc=expected_rc)

    deep = "[" * 2000 + "0" + "]" * 2000
    proc_deep = _run_cli(script_name, args, deep)
    _assert_strict_error_json(proc_deep, expected_rc=expected_rc)


@pytest.mark.parametrize(
    ("script_name", "mod_name", "argv", "expected_rc"),
    [
        ("upstream_eazy_sextractor_worker.py", "eazy_oversize_b", ["prog"], 0),
        ("upstream_emcee_dynesty_worker.py", "emcee_oversize_b", ["prog"], 0),
        ("upstream_galapy_worker.py", "galapy_oversize_b", ["prog"], 0),
        ("upstream_lenstronomy_worker.py", "lens_oversize_b", ["prog", "--mode", "run"], 1),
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
    monkeypatch.setattr(mod, "_MAX_STDIN_CHARS", 64)
    monkeypatch.setattr(sys, "stdin", io.StringIO("{" + " " * 128 + "}"))
    monkeypatch.setattr(sys, "argv", argv)
    out_buf = io.StringIO()
    err_buf = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out_buf)
    monkeypatch.setattr(sys, "stderr", err_buf)

    rc = mod.main()
    assert rc == expected_rc
    data = json.loads(out_buf.getvalue().strip())
    assert data["ok"] is False
    assert "character limit" in data["error"]


# ---------------------------------------------------------------------------
# upstream_eazy_sextractor_worker.py
# ---------------------------------------------------------------------------


def test_eazy_sextractor_validates_params_and_sextractor_object() -> None:
    mod = _load_worker("upstream_eazy_sextractor_worker.py", "eazy_val_b")

    for bad_payload in (
        {"sextractor": "not-a-dict"},
        {"sextractor": 123},
        {"detect_thresh_sigma": True},
        {"detect_thresh_sigma": "2.5"},
        {"detect_thresh_sigma": None},
        {"detect_thresh_sigma": float("nan")},
        {"detect_thresh_sigma": 10**400},
        {"detect_minarea_px": 5.5},
        {"detect_minarea_px": False},
        {"detect_minarea_px": "5"},
        {"aperture_radius_px": float("inf")},
        {"mag_zeropoint": []},
        {"image_size_px": 64.2},
        {"sky_level_adu": "120"},
        {"sky_rms_adu": float("-inf")},
        {"psf_fwhm_px": True},
        {"n_synthetic_sources": 3.1},
        {"seed": -1},
        {"seed": 2**80},
        {"seed": 4.5},
    ):
        res = mod.run_upstream_sep(bad_payload)
        assert res["ok"] is False
        assert res["toolkit"] == "eazy-sextractor"
        assert res["engine_mode"] == "analytical_preview"
        json.dumps(res, allow_nan=False)


def test_eazy_sextractor_missing_sep_and_mocked_upstream_hardening(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_eazy_sextractor_worker.py", "eazy_mock_b")
    secret_val = "eazy_secret_" + "value_123456"
    gh_sample = "ghp_" + "abcdefghijklmnop"
    monkeypatch.setenv("EAZY_API_TOKEN", secret_val)

    monkeypatch.setitem(sys.modules, "sep", None)
    missing = mod.run_upstream_sep({"detect_thresh_sigma": 2.5})
    assert missing["ok"] is False
    assert missing["engine_mode"] == "analytical_preview"
    assert "not available" in missing["error"]

    np = pytest.importorskip("numpy")
    fake_sep = types.ModuleType("sep")
    fake_sep.__version__ = "/usr/local/lib/sep"

    class _FakeBkg:
        def __init__(self, data: Any) -> None:
            print("noisy stdout from sep.Background")
            self.globalback = float("nan")
            self.globalrms = -1.0

        def __rsub__(self, other: Any) -> Any:
            return other

    fake_sep.Background = _FakeBkg  # type: ignore[attr-defined]

    seen_rms: list[float] = []

    def _fake_extract(*args: Any, **kwargs: Any) -> Any:
        seen_rms.append(float(kwargs["err"]))
        return np.array(
            [(1.25, 2.5, float("inf"), 0.8, 0.1)],
            dtype=[("x", "f8"), ("y", "f8"), ("a", "f8"), ("b", "f8"), ("theta", "f8")],
        )

    fake_sep.extract = _fake_extract  # type: ignore[attr-defined]
    fake_sep.sum_circle = lambda *a, **kw: (  # type: ignore[attr-defined]
        np.array([float("nan")]),
        np.array([float("-inf")]),
        np.array([0]),
    )
    monkeypatch.setitem(sys.modules, "sep", fake_sep)

    # Bad image_2d inputs rejected cleanly
    for bad_img in (
        "not-a-list",
        [],
        [[]],
        [[1.0, 2.0], [3.0]],
        [[True, 1.0], [2.0, 3.0]],
        [[1.0, "2.0"], [3.0, 4.0]],
        [[1.0, float("nan")], [3.0, 4.0]],
        [[1.0, 10**400], [3.0, 4.0]],
        [[1.0] * (mod._MAX_IMAGE_DIM + 1)],
    ):
        res_bad = mod.run_upstream_sep({"image_2d": bad_img})
        assert res_bad["ok"] is False and "image" in res_bad["error"].lower()

    res = mod.run_upstream_sep({"image_2d": [[1.0, 2.0], [3.0, 4.0]], "detect_minarea_px": 4.0})
    assert res["ok"] is True
    assert res["engine_mode"] == "upstream"
    assert res["version"] == "installed"
    assert res["global_background_adu"] is None
    assert seen_rms == [pytest.approx(1e-6)]
    assert res["global_rms_adu"] == 0.0
    assert res["n_detected"] == 1
    assert res["sources"][0]["a_px"] is None
    assert res["sources"][0]["flux_adu"] is None
    assert res["sources"][0]["snr"] is None
    assert res["sources"][0]["mag_auto"] is None
    json.dumps(res, allow_nan=False)

    # Redact secrets on worker failure in main()
    monkeypatch.setattr(
        mod,
        "run_upstream_sep",
        lambda _p: (_ for _ in ()).throw(RuntimeError(f"boom {secret_val} {gh_sample}")),
    )
    monkeypatch.setattr(sys, "stdin", io.StringIO("{}"))
    out_buf = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out_buf)
    assert mod.main() == 0
    err_data = json.loads(out_buf.getvalue().strip())
    assert err_data["ok"] is False
    assert secret_val not in err_data["error"]
    assert gh_sample not in err_data["error"]
    assert "[REDACTED]" in err_data["error"]


# ---------------------------------------------------------------------------
# upstream_emcee_dynesty_worker.py
# ---------------------------------------------------------------------------


def test_emcee_dynesty_validates_types_bounds_and_missing_packages(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_emcee_dynesty_worker.py", "emcee_val_b")

    for bad in (
        _valid_emcee_payload(sampler=123),
        _valid_emcee_payload(sampler=None),
        _valid_emcee_payload(model=99),
        _valid_emcee_payload(model=None),
        _valid_emcee_payload(seed=-1),
        _valid_emcee_payload(seed=True),
        _valid_emcee_payload(seed=2.5),
        _valid_emcee_payload(n_walkers="12"),
        _valid_emcee_payload(n_walkers=12.5),
        _valid_emcee_payload(n_steps=False),
        _valid_emcee_payload(n_live=10**400),
        _valid_emcee_payload(
            data=[
                {"x": True, "y_obs": 1.0, "y_err": 0.1},
                {"x": 0.2, "y_obs": 1.1, "y_err": 0.1},
                {"x": 0.3, "y_obs": 1.2, "y_err": 0.1},
            ]
        ),
        _valid_emcee_payload(
            data=[
                {"x": 0.1, "y_obs": "1.0", "y_err": 0.1},
                {"x": 0.2, "y_obs": 1.1, "y_err": 0.1},
                {"x": 0.3, "y_obs": 1.2, "y_err": 0.1},
            ]
        ),
        _valid_emcee_payload(
            data=[
                {"x": 0.1, "y_obs": 1.0, "y_err": -0.5},
                {"x": 0.2, "y_obs": 1.1, "y_err": 0.1},
                {"x": 0.3, "y_obs": 1.2, "y_err": 0.1},
            ]
        ),
        _valid_emcee_payload(
            data=[
                {"x": 0.1, "y_obs": 10**400, "y_err": 0.1},
                {"x": 0.2, "y_obs": 1.1, "y_err": 0.1},
                {"x": 0.3, "y_obs": 1.2, "y_err": 0.1},
            ]
        ),
        _valid_emcee_payload(
            parameters=[
                {"name": 123, "median": 1.0},
                {"name": "P", "median": 3.0},
                {"name": "phi", "median": 0.0},
            ]
        ),
        _valid_emcee_payload(
            parameters=[
                {"name": "K", "median": True},
                {"name": "P", "median": 3.0},
                {"name": "phi", "median": 0.0},
            ]
        ),
        _valid_emcee_payload(
            parameters=[
                {"name": "K", "median": 1.0, "prior_min": 5.0, "prior_max": 2.0},
                {"name": "P", "median": 3.0},
                {"name": "phi", "median": 0.0},
            ]
        ),
        _valid_emcee_payload(
            parameters=[
                {"name": "K", "median": 1.0, "prior_min": None, "prior_max": 2.0},
                {"name": "P", "median": 3.0},
                {"name": "phi", "median": 0.0},
            ]
        ),
    ):
        res = mod.run_upstream_sampler(bad)
        assert res["ok"] is False
        assert res["engine_mode"] == "analytical_preview"
        json.dumps(res, allow_nan=False)

    monkeypatch.setitem(sys.modules, "emcee", None)
    miss_emcee = mod.run_upstream_sampler(_valid_emcee_payload(sampler="emcee"))
    assert miss_emcee["ok"] is False
    assert "not installed" in miss_emcee["error"]

    monkeypatch.setitem(sys.modules, "dynesty", None)
    miss_dynesty = mod.run_upstream_sampler(_valid_emcee_payload(sampler="dynesty"))
    assert miss_dynesty["ok"] is False
    assert "not installed" in miss_dynesty["error"]

    monkeypatch.setitem(sys.modules, "numpy", None)
    miss_np = mod.run_upstream_sampler(_valid_emcee_payload())
    assert miss_np["ok"] is False
    assert "numpy" in miss_np["error"].lower()


def test_emcee_dynesty_mocked_samplers_sanitize_and_redact(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    np = pytest.importorskip("numpy")
    mod = _load_worker("upstream_emcee_dynesty_worker.py", "emcee_mock_b")
    secret_val = "emcee_secret_" + "value_654321"
    monkeypatch.setenv("SAMPLER_API_TOKEN", secret_val)

    # Mock emcee with tight prior width (< 2e-5), noisy stdout, and non-finite acceptance
    fake_emcee = types.ModuleType("emcee")
    fake_emcee.__version__ = "/opt/emcee/3.1"
    seen_p0: list[Any] = []

    class _FakeEnsembleSampler:
        def __init__(self, nwalkers: int, ndim: int, log_prob: Any, moves: Any = None) -> None:
            self.nwalkers = nwalkers
            self.ndim = ndim
            self.log_prob = log_prob
            self.acceptance_fraction = np.array([float("nan")] * nwalkers)

        def run_mcmc(self, p0: Any, nsteps: int, progress: bool = False) -> None:
            print("noisy stdout from emcee")
            seen_p0.append(np.asarray(p0, dtype=float))
            self.log_prob(p0[0])

        def get_chain(self, discard: int = 0, flat: bool = True) -> Any:
            return np.column_stack([np.full(10, 5.0), np.full(10, 3.0), np.full(10, 0.0)])

    fake_emcee.EnsembleSampler = _FakeEnsembleSampler  # type: ignore[attr-defined]
    fake_emcee.moves = types.SimpleNamespace(StretchMove=lambda a: a)  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "emcee", fake_emcee)

    tight = _valid_emcee_payload(
        parameters=[
            {"name": "K", "mcmc_median": 1.0, "prior_min": 1.0, "prior_max": 1.0 + 1e-6},
            {"name": "P", "mcmc_median": 3.0, "prior_min": 2.0, "prior_max": 4.0},
            {"name": "phi", "mcmc_median": 0.0, "prior_min": -1.0, "prior_max": 1.0},
        ]
    )
    res = mod.run_upstream_sampler(tight)
    assert res["ok"] is True
    assert res["version"] == "installed"
    assert res["acceptance_fraction"] is None
    assert np.all(seen_p0[0][:, 0] >= 1.0) and np.all(seen_p0[0][:, 0] <= 1.0 + 1e-6)
    json.dumps(res, allow_nan=False)

    # Empty emcee chain fails cleanly
    class _EmptyChainSampler:
        def __init__(self, *a: Any, **kw: Any) -> None:
            pass

        def run_mcmc(self, *a: Any, **kw: Any) -> None:
            return None

        def get_chain(self, discard: int = 0, flat: bool = True) -> Any:
            return np.empty((0, 3), dtype=np.float64)

    fake_emcee.EnsembleSampler = _EmptyChainSampler  # type: ignore[attr-defined]
    empty_res = mod.run_upstream_sampler(_valid_emcee_payload())
    assert empty_res["ok"] is False
    assert "empty" in empty_res["error"].lower()

    # Secret redaction on emcee failure
    class _BoomSampler:
        def __init__(self, *a: Any, **kw: Any) -> None:
            pass

        def run_mcmc(self, *a: Any, **kw: Any) -> None:
            raise RuntimeError(f"auth failed with {secret_val}")

    fake_emcee.EnsembleSampler = _BoomSampler  # type: ignore[attr-defined]
    err_res = mod.run_upstream_sampler(_valid_emcee_payload())
    assert err_res["ok"] is False
    assert secret_val not in err_res["error"]
    assert "[REDACTED]" in err_res["error"]

    # Mock dynesty: verifies log_like rejects non-finite output and degenerate weights fail cleanly
    fake_dynesty = types.ModuleType("dynesty")
    fake_dynesty.__version__ = "2.1.0"
    ll_results: list[float] = []

    class _FakeNestedSampler:
        def __init__(self, log_like: Any, prior_transform: Any, ndim: int, nlive: int, rstate: Any) -> None:
            ll_results.append(log_like(np.array([1e300, 3.0, 0.0])))
            self.results = types.SimpleNamespace(
                samples=np.array([[5.0, 3.0, 0.0], [5.1, 3.1, 0.1]]),
                logwt=np.array([float("-inf"), float("-inf")]),
                logz=np.array([0.0]),
                logzerr=np.array([0.1]),
            )

        def run_nested(self, **kwargs: Any) -> None:
            print("noisy stdout from dynesty")

    fake_dynesty.NestedSampler = _FakeNestedSampler  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "dynesty", fake_dynesty)

    res_dyn = mod.run_upstream_sampler(_valid_emcee_payload(sampler="dynesty"))
    assert res_dyn["ok"] is False
    assert "degenerate" in res_dyn["error"]
    assert ll_results[0] == float("-inf")


# ---------------------------------------------------------------------------
# upstream_galapy_worker.py
# ---------------------------------------------------------------------------


def test_galapy_validates_params_and_redacts_secrets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_galapy_worker.py", "galapy_val_b")
    secret_val = "galapy_secret_" + "value_456789"
    monkeypatch.setenv("GALAPY_SECRET_TOKEN", secret_val)

    for bad in (
        {"redshift": True},
        {"redshift": "2.0"},
        {"redshift": None},
        {"redshift": float("nan")},
        {"redshift": float("inf")},
        {"redshift": 10**400},
        {"age_gyr": "bad"},
        {"tau_star_gyr": False},
        {"psi_max_msun_yr": float("-inf")},
        {"tau_v_ism": "bad"},
        {"preset_id": 123},
        {"sfh_kind": 42},
        {"sfh_kind": None},
    ):
        res = mod.run_upstream_galapy(bad)
        assert res["ok"] is False
        assert res["toolkit"] == "galapy"
        assert res["engine_mode"] == "analytical_preview"
        json.dumps(res, allow_nan=False)

    # _galapy_version handles PackageNotFoundError and path-bearing __version__
    def _not_found(_name: str) -> str:
        raise importlib.metadata.PackageNotFoundError(_name)

    monkeypatch.setattr(mod.importlib.metadata, "version", _not_found)
    assert mod._galapy_version(types.SimpleNamespace(__version__="/opt/galapy")) == "installed"

    # Secret inside GXY error must be redacted in CSM/SFH provenance_note
    fake_galapy = types.ModuleType("galapy")
    fake_galapy.__version__ = "0.6.2"
    fake_galaxy = types.ModuleType("galapy.Galaxy")

    class _SecretBoomGXY:
        def __init__(self, **_kw: Any) -> None:
            raise RuntimeError(f"missing db for {secret_val}")

    fake_galaxy.GXY = _SecretBoomGXY  # type: ignore[attr-defined]
    fake_cosmo = types.ModuleType("galapy.Cosmology")

    class _FakeCSM:
        def __init__(self, _name: str = "Planck18") -> None:
            pass

        def DL(self, z: float) -> float:
            return 1000.0 * z

    fake_cosmo.CSM = _FakeCSM  # type: ignore[attr-defined]
    fake_sfh = types.ModuleType("galapy.StarFormationHistory")

    class _FakeSFH:
        def __init__(self, model: str = "insitu") -> None:
            self.model = model

        def __call__(self, age_yr: float) -> float:
            return 12.5

    fake_sfh.SFH = _FakeSFH  # type: ignore[attr-defined]

    monkeypatch.setitem(sys.modules, "galapy", fake_galapy)
    monkeypatch.setitem(sys.modules, "galapy.Galaxy", fake_galaxy)
    monkeypatch.setitem(sys.modules, "galapy.Cosmology", fake_cosmo)
    monkeypatch.setitem(sys.modules, "galapy.StarFormationHistory", fake_sfh)

    res_ok = mod.run_upstream_galapy({"redshift": 2.0, "age_gyr": 0.4})
    assert res_ok["ok"] is True
    assert res_ok["execution_path"] == "galapy.Cosmology.CSM+StarFormationHistory.SFH"
    assert secret_val not in res_ok["provenance_note"]
    assert "[REDACTED]" in res_ok["provenance_note"]
    json.dumps(res_ok, allow_nan=False)

    # Mismatched GXY arrays trigger clean fallback to CSM/SFH
    np = pytest.importorskip("numpy")

    class _MismatchGXY:
        def __init__(self, **_kw: Any) -> None:
            pass

        def set_parameters(self, **_kw: Any) -> None:
            pass

        def wl(self, obs: bool = True) -> Any:
            return np.linspace(1000.0, 20000.0, 16)

        def get_SED(self) -> Any:
            return np.ones(10)

    fake_galaxy.GXY = _MismatchGXY  # type: ignore[attr-defined]
    res_mm = mod.run_upstream_galapy({"redshift": 2.0})
    assert res_mm["ok"] is True
    assert "mismatched" in res_mm["provenance_note"]


# ---------------------------------------------------------------------------
# upstream_lenstronomy_worker.py
# ---------------------------------------------------------------------------


def test_lenstronomy_status_and_run_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    mod = _load_worker("upstream_lenstronomy_worker.py", "lens_val_b")

    # --mode status works cleanly without numpy and sanitizes path-bearing version
    monkeypatch.setattr(mod, "np", None)
    fake_ls = types.ModuleType("lenstronomy")
    fake_ls.__version__ = "/usr/local/lenstronomy"
    monkeypatch.setitem(sys.modules, "lenstronomy", fake_ls)
    st = mod.probe_status()
    assert st == {"installed": True, "version": "installed"}

    monkeypatch.setitem(sys.modules, "lenstronomy", None)
    assert mod.probe_status() == {"installed": False, "version": None}

    # Unknown CLI flag returns rc=2 structured JSON
    proc_arg = _run_cli("upstream_lenstronomy_worker.py", ["--mode", "invalid"], "")
    arg_err = _assert_strict_error_json(proc_arg, expected_rc=2)
    assert arg_err["error_code"] == "ArgumentError"

    # Parameter validation runs before importing lenstronomy
    for bad_payload in (
        {},
        _valid_lenstronomy_payload(z_lens=-0.1),
        _valid_lenstronomy_payload(z_lens=0.7, z_source=0.5),
        _valid_lenstronomy_payload(h0_kms_mpc=0.0),
        _valid_lenstronomy_payload(omega_m=1.5),
        _valid_lenstronomy_payload(theta_e_arcsec=0.0),
        _valid_lenstronomy_payload(axis_ratio_q=0.0),
        _valid_lenstronomy_payload(axis_ratio_q=1.2),
        _valid_lenstronomy_payload(gamma_ext=-0.1),
        _valid_lenstronomy_payload(subhalo_enabled="false"),
        _valid_lenstronomy_payload(subhalo_c200=0.0),
        _valid_lenstronomy_payload(source_r_eff_arcsec=0.0),
        _valid_lenstronomy_payload(source_sersic_n=-1.0),
        _valid_lenstronomy_payload(source_axis_ratio=0.0),
        _valid_lenstronomy_payload(fov_half_arcsec=0.0),
        _valid_lenstronomy_payload(grid_size=2),
        _valid_lenstronomy_payload(grid_size=512),
        _valid_lenstronomy_payload(grid_size=32.5),
        _valid_lenstronomy_payload(grid_size=True),
        _valid_lenstronomy_payload(observed_images="bad"),
        _valid_lenstronomy_payload(observed_images=[{"x_arcsec": True, "y_arcsec": 0.0}]),
        _valid_lenstronomy_payload(observed_images=[{"x_arcsec": 1.0}]),
        _valid_lenstronomy_payload(observed_cutout="bad"),
        _valid_lenstronomy_payload(observed_cutout={"pixels": [float("nan")] * 16, "grid_size": 4}),
        _valid_lenstronomy_payload(observed_cutout={"pixels": [0.0] * 16, "grid_size": 2}),
        _valid_lenstronomy_payload(observed_cutout={"pixels": [0.0] * 16, "name": 123}),
    ):
        with pytest.raises(ValueError):
            mod.run_upstream_lenstronomy(bad_payload)

    # Valid payload with missing lenstronomy raises honest RuntimeError
    pytest.importorskip("numpy")
    real_np = __import__("numpy")
    monkeypatch.setattr(mod, "np", real_np)
    monkeypatch.setitem(sys.modules, "lenstronomy", None)
    with pytest.raises(RuntimeError, match="not importable"):
        mod.run_upstream_lenstronomy(_valid_lenstronomy_payload())

    # main() redacts secrets on stdout and stderr
    secret_val = "lens_secret_" + "value_112233"
    monkeypatch.setenv("LENS_API_TOKEN", secret_val)
    monkeypatch.setattr(
        mod,
        "run_upstream_lenstronomy",
        lambda _p: (_ for _ in ()).throw(RuntimeError(f"failed with {secret_val}")),
    )
    monkeypatch.setattr(sys, "argv", ["prog", "--mode", "run"])
    monkeypatch.setattr(sys, "stdin", io.StringIO("{}"))
    out_buf = io.StringIO()
    err_buf = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out_buf)
    monkeypatch.setattr(sys, "stderr", err_buf)
    assert mod.main() == 1
    assert secret_val not in out_buf.getvalue()
    assert secret_val not in err_buf.getvalue()
    assert "[REDACTED]" in out_buf.getvalue()


def test_lenstronomy_load_data_path_traversal_and_format_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_lenstronomy_worker.py", "lens_load_b")
    csv_b64 = base64.b64encode(b"x,y\n1.0,2.0\n").decode("ascii")

    for bad_name in (
        "../../etc/passwd.csv",
        "/etc/passwd.csv",
        "subdir/obs.csv",
        "sub\\obs.csv",
        "obs\x00.csv",
        "obs\n.csv",
        "..",
        ".",
        "",
        "   ",
        "a" * 260 + ".csv",
        "payload.exe",
        "script.py",
        123,
    ):
        with pytest.raises(ValueError):
            mod.load_observed_data({"filename": bad_name, "content_base64": csv_b64})

    for bad_b64 in (None, "", 123, "%%%not-base64%%%", base64.b64encode(b"").decode("ascii")):
        with pytest.raises(ValueError):
            mod.load_observed_data({"filename": "obs.csv", "content_base64": bad_b64})

    monkeypatch.setattr(mod, "_MAX_UPLOAD_BASE64_BYTES", 16)
    with pytest.raises(ValueError, match="base64 payload exceeds"):
        mod.load_observed_data({"filename": "obs.csv", "content_base64": "A" * 32})
    monkeypatch.setattr(mod, "_MAX_UPLOAD_BASE64_BYTES", 16 * 1024 * 1024)

    monkeypatch.setattr(mod, "_MAX_UPLOAD_DECODED_BYTES", 4)
    with pytest.raises(ValueError, match="Decoded upload exceeds"):
        mod.load_observed_data({"filename": "obs.csv", "content_base64": csv_b64})
    monkeypatch.setattr(mod, "_MAX_UPLOAD_DECODED_BYTES", 12 * 1024 * 1024)

    for bad_grid in (True, "64", 64.5):
        with pytest.raises(ValueError):
            mod.load_observed_data({"filename": "obs.csv", "content_base64": csv_b64, "grid_size": bad_grid})

    # JSON non-finite, overflow literal, wrong types
    for bad_json in (
        b'[{"x": NaN, "y": 1.0}]',
        b'[{"x": 1e500, "y": 1.0}]',
        b'[{"x": true, "y": 1.0}]',
        b'[{"x": "1.0", "y": 1.0}]',
        b'[{"label": 99, "x": 1.0, "y": 2.0}]',
        b'{"images": ["not-an-object"]}',
    ):
        b64 = base64.b64encode(bad_json).decode("ascii")
        with pytest.raises(ValueError):
            mod.load_observed_data({"filename": "obs.json", "content_base64": b64})

    # Valid CSV with non-finite row skipped cleanly
    csv_mixed = b"# comment\nlabel,x,y,flux,delay\nA,1.0,-0.5,1.2,3.4\nB,inf,0.2,1.0,0.0\n"
    parsed = mod.load_observed_data(
        {"filename": "obs.csv", "content_base64": base64.b64encode(csv_mixed).decode("ascii")}
    )
    assert parsed["kind"] == "positions"
    assert len(parsed["observed_images"]) == 1
    assert parsed["observed_images"][0]["label"] == "A"


def test_lenstronomy_fits_and_hdf5_safety_guards(monkeypatch: pytest.MonkeyPatch) -> None:
    np = pytest.importorskip("numpy")
    mod = _load_worker("upstream_lenstronomy_worker.py", "lens_bin_b")

    # FITS header guard prevents decompression bomb / shadow bypasses before touching .data
    assert mod._fits_hdu_within_pixel_limit(types.SimpleNamespace(header=None), mod._MAX_IMAGE_PIXELS) is False
    big_hdu = types.SimpleNamespace(header={"NAXIS": 2, "NAXIS1": 10000, "NAXIS2": 10000})
    assert mod._fits_hdu_within_pixel_limit(big_hdu, mod._MAX_IMAGE_PIXELS) is False
    comp_hdu = types.SimpleNamespace(header={"NAXIS": 2, "ZNAXIS": 2, "ZNAXIS1": 10000, "ZNAXIS2": 10000})
    assert mod._fits_hdu_within_pixel_limit(comp_hdu, mod._MAX_IMAGE_PIXELS) is False
    shadow_naxis_hdu = types.SimpleNamespace(
        header={"NAXIS": 2, "NAXIS1": 5000, "NAXIS2": 5000, "ZNAXIS": 2, "ZNAXIS1": 4, "ZNAXIS2": 4}
    )
    assert mod._fits_hdu_within_pixel_limit(shadow_naxis_hdu, mod._MAX_IMAGE_PIXELS) is False
    assert (
        mod._fits_hdu_within_pixel_limit(
            types.SimpleNamespace(
                header={"NAXIS": 2, "NAXIS1": 100, "NAXIS2": 100, "ZNAXIS": 2, "ZNAXIS1": 4, "ZNAXIS2": 4}
            ),
            16,
        )
        is False
    )
    shadow_znaxis_hdu = types.SimpleNamespace(
        header={"NAXIS": 2, "NAXIS1": 4, "NAXIS2": 4, "ZNAXIS": 2, "ZNAXIS1": 5000, "ZNAXIS2": 5000}
    )
    assert mod._fits_hdu_within_pixel_limit(shadow_znaxis_hdu, mod._MAX_IMAGE_PIXELS) is False
    ok_hdu = types.SimpleNamespace(header={"NAXIS": 2, "NAXIS1": 32, "NAXIS2": 32})
    assert mod._fits_hdu_within_pixel_limit(ok_hdu, mod._MAX_IMAGE_PIXELS) is True

    # Real astropy CompImageHDU & truncated PrimaryHDU regression check (when astropy is installed)
    try:
        from astropy.io import fits as real_fits  # type: ignore
    except ImportError:
        real_fits = None
    if real_fits is not None:
        comp_buf = io.BytesIO()
        real_fits.HDUList(
            [real_fits.PrimaryHDU(), real_fits.CompImageHDU(np.ones((8, 8), dtype=np.float32))]
        ).writeto(comp_buf)
        comp_out = mod.load_observed_data(
            {
                "filename": "comp.fits",
                "content_base64": base64.b64encode(comp_buf.getvalue()).decode("ascii"),
                "grid_size": 32,
            }
        )
        assert comp_out["kind"] == "cutout"
        assert len(comp_out["observed_cutout"]["pixels"]) == 32 * 32

        # Truncated 5000x5000 PrimaryHDU with bogus ZNAXIS=2,4x4 must be rejected by header guard without touching .data
        hdr_only = real_fits.PrimaryHDU().header
        hdr_only["NAXIS"] = 2
        hdr_only["NAXIS1"] = 5000
        hdr_only["NAXIS2"] = 5000
        hdr_only["ZNAXIS"] = 2
        hdr_only["ZNAXIS1"] = 4
        hdr_only["ZNAXIS2"] = 4
        raw_trunc = hdr_only.tostring().encode("ascii")
        trunc_b64 = base64.b64encode(raw_trunc).decode("ascii")
        with pytest.raises(ValueError, match="within safety limits"):
            mod.load_observed_data({"filename": "trunc.fits", "content_base64": trunc_b64})

    # Mocked FITS verifies memmap=False and non-finite PIXSCALE handling
    memmap_flags: list[Any] = []
    fake_astropy = types.ModuleType("astropy")
    fake_io = types.ModuleType("astropy.io")
    fake_fits = types.ModuleType("astropy.io.fits")

    class _FakeHdul:
        def __enter__(self) -> list[Any]:
            img = np.ones((8, 8), dtype=np.float32)
            return [
                types.SimpleNamespace(
                    header={"NAXIS": 2, "NAXIS1": 8, "NAXIS2": 8, "PIXSCALE": float("nan")},
                    data=img,
                )
            ]

        def __exit__(self, *args: Any) -> None:
            return None

    def _fake_open(_buf: Any, memmap: bool = True) -> _FakeHdul:
        memmap_flags.append(memmap)
        return _FakeHdul()

    fake_fits.open = _fake_open  # type: ignore[attr-defined]
    fake_io.fits = fake_fits  # type: ignore[attr-defined]
    fake_astropy.io = fake_io  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "astropy", fake_astropy)
    monkeypatch.setitem(sys.modules, "astropy.io", fake_io)
    monkeypatch.setitem(sys.modules, "astropy.io.fits", fake_fits)

    fits_out = mod.load_observed_data(
        {"filename": "cutout.fits", "content_base64": base64.b64encode(b"FAKEFITS").decode("ascii"), "grid_size": 32}
    )
    assert memmap_flags == [False]
    assert fits_out["kind"] == "cutout"
    assert fits_out["observed_cutout"]["fov_half_arcsec"] is None
    assert len(fits_out["observed_cutout"]["pixels"]) == 32 * 32

    # Mocked HDF5 verifies ExternalLink is skipped and valid HardLink dataset is loaded
    fake_h5py = types.ModuleType("h5py")

    class _HardLink:
        pass

    class _SoftLink:
        pass

    class _ExternalLink:
        pass

    class _Dataset:
        def __init__(self, arr: Any) -> None:
            self._arr = arr
            self.ndim = arr.ndim
            self.dtype = arr.dtype
            self.size = arr.size

        def __getitem__(self, _key: Any) -> Any:
            return self._arr

    class _FakeH5File:
        def __init__(self, _name: str, _mode: str) -> None:
            self._objs = {
                "ext": _Dataset(np.zeros((8, 8), dtype=np.float32)),
                "soft": _Dataset(np.zeros((8, 8), dtype=np.float32)),
                "img": _Dataset(np.full((8, 8), 2.5, dtype=np.float32)),
            }
            self._links = {
                "ext": _ExternalLink(),
                "soft": _SoftLink(),
                "img": _HardLink(),
            }

        def __enter__(self) -> _FakeH5File:
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def visit(self, cb: Any) -> None:
            for k in ("ext", "soft", "img"):
                cb(k)

        def get(self, name: str, getlink: bool = False) -> Any:
            if getlink:
                return self._links[name]
            if name in ("ext", "soft"):
                raise AssertionError(f"{type(self._links[name]).__name__} must not be dereferenced")
            return self._objs[name]

    fake_h5py.HardLink = _HardLink  # type: ignore[attr-defined]
    fake_h5py.SoftLink = _SoftLink  # type: ignore[attr-defined]
    fake_h5py.ExternalLink = _ExternalLink  # type: ignore[attr-defined]
    fake_h5py.Dataset = _Dataset  # type: ignore[attr-defined]
    fake_h5py.File = _FakeH5File  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "h5py", fake_h5py)

    h5_out = mod.load_observed_data(
        {"filename": "cutout.h5", "content_base64": base64.b64encode(b"FAKEH5").decode("ascii"), "grid_size": 32}
    )
    assert h5_out["kind"] == "cutout"
    assert h5_out["observed_cutout"]["pixels"][0] == pytest.approx(2.5)
