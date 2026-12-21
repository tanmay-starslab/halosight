#!/usr/bin/env python3
"""Offline security and robustness unit tests for Wave 6 PR A upstream workers.

Covers:
  - scripts/upstream_bagpipes_prospector_worker.py
  - scripts/upstream_cosmo_igm_worker.py
  - scripts/upstream_dsps_worker.py
  - scripts/upstream_dynamics_worker.py

All tests run strictly offline without requiring any optional upstream packages.
"""

from __future__ import annotations

import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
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
        timeout=20,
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


# ---------------------------------------------------------------------------
# Cross-worker CLI stdin hardening (overflow literals, non-objects, oversize)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("script_name", "args", "expected_rc"),
    [
        ("upstream_bagpipes_prospector_worker.py", [], 0),
        ("upstream_cosmo_igm_worker.py", ["--toolkit", "colossus"], 2),
        ("upstream_dsps_worker.py", [], 0),
        ("upstream_dynamics_worker.py", ["run"], 1),
    ],
)
@pytest.mark.parametrize(
    "payload",
    [
        '{"x": 1e500}',
        '{"nested": [1, -1e400]}',
        "null",
        "true",
        '"just a string"',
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
    ("script_name", "mod_name", "argv", "expected_rc"),
    [
        ("upstream_bagpipes_prospector_worker.py", "bp_oversize", [], 0),
        ("upstream_cosmo_igm_worker.py", "cosmo_oversize", ["prog", "--toolkit", "colossus"], 2),
        ("upstream_dsps_worker.py", "dsps_oversize", [], 0),
        ("upstream_dynamics_worker.py", "dyn_oversize", ["prog", "run"], 1),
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
    out_buf = io.StringIO()
    if hasattr(mod, "_REAL_STDOUT"):
        monkeypatch.setattr(mod, "_REAL_STDOUT", out_buf)
    monkeypatch.setattr(sys, "stdout", out_buf)
    monkeypatch.setattr(sys, "argv", argv or ["prog"])

    if script_name == "upstream_cosmo_igm_worker.py":
        with pytest.raises(SystemExit) as exc:
            mod.main()
        assert exc.value.code == expected_rc
    elif script_name == "upstream_dynamics_worker.py":
        assert mod.main(argv) == expected_rc
    elif script_name == "upstream_dsps_worker.py":
        assert mod.main() == expected_rc
    else:
        assert mod.main([]) == expected_rc

    data = json.loads(out_buf.getvalue().strip())
    assert data["ok"] is False
    assert "character limit" in data["error"]


# ---------------------------------------------------------------------------
# upstream_bagpipes_prospector_worker.py
# ---------------------------------------------------------------------------


def test_bagpipes_prospector_cli_toolkit_validation_and_redaction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    proc_bad_type = _run_cli("upstream_bagpipes_prospector_worker.py", [], '{"toolkit": 123}')
    data_type = _assert_strict_error_json(proc_bad_type, expected_rc=0)
    assert "string" in data_type["error"].lower()

    proc_unknown = _run_cli("upstream_bagpipes_prospector_worker.py", [], '{"toolkit": "bogus"}')
    data_unk = _assert_strict_error_json(proc_unknown, expected_rc=0)
    assert "Unsupported toolkit" in data_unk["error"]

    mod = _load_worker("upstream_bagpipes_prospector_worker.py", "bp_batch_a")
    monkeypatch.setenv("HALOSIGHT_API_TOKEN", "super_secret_token_987654")
    redacted = mod._redact_secrets(
        "Bearer abcdef123456 failed with ghp_1234567890abcdef and super_secret_token_987654"
    )
    assert "abcdef123456" not in redacted
    assert "ghp_1234567890abcdef" not in redacted
    assert "super_secret_token_987654" not in redacted
    assert "[REDACTED]" in redacted


def test_bagpipes_prospector_param_validation_and_clamp_hardening() -> None:
    mod = _load_worker("upstream_bagpipes_prospector_worker.py", "bp_val_a")

    assert mod._clamp(True, 0.0, 10.0, 5.0) == 5.0
    assert mod._clamp(10**400, 0.0, 10.0, 5.0) == 5.0
    assert mod._clamp(float("nan"), 0.0, 10.0, 5.0) == 5.0

    for bad in (
        {"redshift": True},
        {"redshift": "bad"},
        {"redshift": float("nan")},
        {"redshift": float("inf")},
        {"redshift": 10**400},
        {"include_nebular": "false"},
        {"sfh_kind": 42},
        {"dust_law": ["Salim"]},
    ):
        res = mod.run_upstream_bagpipes(bad)
        assert res["ok"] is False and res["engine_mode"] == "analytical_preview"

    for bad in (
        {"redshift": False},
        {"log_mass": float("-inf")},
        {"add_neb_emission": "yes"},
        {"sfh_model": 99},
        {"logsfr_ratios": "not-a-list"},
        {"logsfr_ratios": [0.0, True]},
        {"logsfr_ratios": [0.0, float("nan")]},
    ):
        res = mod.run_upstream_prospector(bad)
        assert res["ok"] is False and res["engine_mode"] == "analytical_preview"


def test_bagpipes_missing_and_mocked_edge_cases(monkeypatch: pytest.MonkeyPatch) -> None:
    mod = _load_worker("upstream_bagpipes_prospector_worker.py", "bp_mock_a")
    monkeypatch.setitem(sys.modules, "bagpipes", None)
    missing = mod.run_upstream_bagpipes({"redshift": 1.0})
    assert missing["ok"] is False
    assert missing["engine_mode"] == "analytical_preview"
    assert "not installed" in missing["error"]

    np = pytest.importorskip("numpy")
    fake_pipes = types.ModuleType("bagpipes")
    fake_pipes.__version__ = "9.9.9"

    class _FakeModelGalaxy:
        def __init__(self, components: dict[str, Any], filt_list: list[str], spec_wavs: Any, phot_units: str = "mujy") -> None:
            print("noisy stdout from upstream bagpipes")
            self.sfh = None
            self.photometry = None
            wavs = np.asarray(spec_wavs, dtype=float)
            flam = np.full_like(wavs, 1e-18)
            flam[0] = 1e305  # overflows when multiplied by w_a**2 * 1e29
            self.spectrum = np.column_stack([wavs, flam])

    fake_pipes.model_galaxy = _FakeModelGalaxy  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "bagpipes", fake_pipes)
    monkeypatch.setattr(mod, "_dist_version", lambda d, m: "9.9.9")

    res = mod.run_upstream_bagpipes({"redshift": 1.0, "sfh_kind": "delayed", "dust_law": "Calzetti"})
    assert res["ok"] is True
    assert res["engine_mode"] == "upstream"
    assert res["photometry"] == []
    assert len(res["spectrum"]) == 179
    json.dumps(res, allow_nan=False)


def test_prospector_scoped_sps_home_does_not_leak_tempdir_or_env(monkeypatch: pytest.MonkeyPatch) -> None:
    np = pytest.importorskip("numpy")
    mod = _load_worker("upstream_bagpipes_prospector_worker.py", "bp_sps_a")

    created_dirs: list[str] = []
    real_tmpdir = tempfile.TemporaryDirectory

    class _SpyTmpDir(real_tmpdir):  # type: ignore[misc, valid-type]
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            created_dirs.append(self.name)

    monkeypatch.setattr(mod.tempfile, "TemporaryDirectory", _SpyTmpDir)
    monkeypatch.delenv("SPS_HOME", raising=False)

    fake_prospect = types.ModuleType("prospect")
    fake_models = types.ModuleType("prospect.models")
    fake_templates = types.ModuleType("prospect.models.templates")
    fake_transforms = types.ModuleType("prospect.models.transforms")
    seen_sps: list[str | None] = []

    class _FakeSpecModel:
        def __init__(self, params: dict[str, Any]) -> None:
            seen_sps.append(os.environ.get("SPS_HOME"))
            self.params = {k: v.get("init") if isinstance(v, dict) else v for k, v in params.items()}
            self.free_params = ["zred"]
            self.theta = np.array([0.7], dtype=float)

        def prior_product(self, theta: Any) -> float:
            return float("nan")

    fake_models.SpecModel = _FakeSpecModel  # type: ignore[attr-defined]
    fake_models.transforms = fake_transforms  # type: ignore[attr-defined]
    fake_templates.TemplateLibrary = {  # type: ignore[attr-defined]
        "continuity_sfh": {"zred": {"init": 0.5}, "logsfr_ratios": {"init": np.zeros(5), "N": 5}},
        "nebular": {"gas_logu": {"init": -2.5}, "gas_logz": {"init": 0.0}},
    }
    monkeypatch.setitem(sys.modules, "prospect", fake_prospect)
    monkeypatch.setitem(sys.modules, "prospect.models", fake_models)
    monkeypatch.setitem(sys.modules, "prospect.models.templates", fake_templates)
    monkeypatch.setitem(sys.modules, "prospect.models.transforms", fake_transforms)

    res = mod.run_upstream_prospector({"redshift": 0.7})
    assert res["ok"] is True
    assert res["ln_prior"] is None
    assert "SPS_HOME" not in os.environ
    assert seen_sps and seen_sps[0] and seen_sps[0] in created_dirs
    for d in created_dirs:
        assert not os.path.exists(d), f"TemporaryDirectory leaked: {d}"
    json.dumps(res, allow_nan=False)

    # Also test NUL-bearing SPS_HOME (via mocked os.environ.get) does not raise ValueError
    real_env_get = os.environ.get
    monkeypatch.setattr(
        mod.os.environ,
        "get",
        lambda k, default=None: "/bad\x00path" if k == "SPS_HOME" else real_env_get(k, default),
    )
    res2 = mod.run_upstream_prospector({"redshift": 0.7})
    assert res2["ok"] is True
    assert "FSPS data not installed" in res2["fsps_note"]


# ---------------------------------------------------------------------------
# upstream_cosmo_igm_worker.py
# ---------------------------------------------------------------------------


def test_cosmo_igm_parsers_reject_bool_overflow_and_fractional_ints(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_cosmo_igm_worker.py", "cosmo_parse_a")
    buf = io.StringIO()
    monkeypatch.setattr(mod, "_REAL_STDOUT", buf)

    with pytest.raises(SystemExit) as exc:
        mod._parse_bounded_float("colossus", {"x": 10**400}, "x", 1.0, 0.0, 10.0)
    assert exc.value.code == 2
    assert json.loads(buf.getvalue().splitlines()[-1])["ok"] is False

    buf.truncate(0)
    buf.seek(0)
    with pytest.raises(SystemExit) as exc2:
        mod._parse_bounded_int("colossus", {"n": 3.5}, "n", 4, 1, 10)
    assert exc2.value.code == 2

    # Exact integer float remains accepted
    assert mod._parse_bounded_int("colossus", {"n": 4.0}, "n", 2, 1, 10) == 4
    assert mod._parse_bool("colossus", {"flag": None}, "flag", True) is True
    assert mod._finite_or_none(True) is None
    assert mod._finite_or_none(10**400) is None

    buf.truncate(0)
    buf.seek(0)
    with pytest.raises(SystemExit) as exc3:
        mod._parse_bool("colossus", {"flag": "false"}, "flag", True)
    assert exc3.value.code == 2


def test_cosmo_igm_halotools_and_camb_class_reject_bad_types(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mod = _load_worker("upstream_cosmo_igm_worker.py", "cosmo_types_a")
    buf = io.StringIO()
    monkeypatch.setattr(mod, "_REAL_STDOUT", buf)

    fake_ht = types.ModuleType("halotools")
    monkeypatch.setitem(sys.modules, "halotools", fake_ht)
    monkeypatch.setitem(sys.modules, "halomod", None)
    pytest.importorskip("numpy")

    for bad_req in (
        {"redshift": "abc"},
        {"redshift": True},
        {"log_m_min": 10**400},
        {"modulate_with_cen": "false"},
        {"halo_model": 123},
        {"uploaded_rows": "not-a-list"},
        {"omega_m": 0.2, "omega_b": 0.11},
    ):
        buf.truncate(0)
        buf.seek(0)
        with pytest.raises(SystemExit) as exc:
            mod.run_halotools(bad_req)
        assert exc.value.code == 2
        assert json.loads(buf.getvalue().strip())["ok"] is False

    for bad_camb in (
        {"code_target": "bogus"},
        {"code_target": 123},
        {"nonlinear_model": ["linear"]},
        {"uploaded_rows": {"not": "list"}},
        {"h0": 10**400},
        {"l_max": 10**400},
    ):
        buf.truncate(0)
        buf.seek(0)
        with pytest.raises(SystemExit) as exc:
            mod.run_camb_class(bad_camb)
        assert exc.value.code == 2
        assert json.loads(buf.getvalue().strip())["ok"] is False


def test_cosmo_igm_cigale_blocks_ini_injection_secret_leaks_and_timeouts(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    mod = _load_worker("upstream_cosmo_igm_worker.py", "cosmo_cigale_a")
    buf = io.StringIO()
    monkeypatch.setattr(mod, "_REAL_STDOUT", buf)

    obs_path = tmp_path / "observations.txt"
    wrote, bands = mod._write_cigale_observations(
        str(obs_path),
        [
            {"band": "sdss.gp\ncores = 999\nparameters_file = /etc/passwd", "flux_mjy": 1.2},
            {"band": "good_band", "flux_mjy": True},  # bool skipped
            {"band": "galex.FUV", "flux_mjy": 0.5, "flux_err_mjy": 0.05},
        ],
        0.1,
    )
    assert wrote is True
    assert bands == ["galex.FUV"]
    obs_text = obs_path.read_text(encoding="utf-8")
    assert "parameters_file" not in obs_text
    assert "good_band" not in obs_text

    # Wide-table injection attempt + id sanitization
    obs_wide = tmp_path / "obs_wide.txt"
    wrote_w, bands_w = mod._write_cigale_observations(
        str(obs_wide),
        [{"id": "obj 1\n#injected", "z": True, "sdss.rp": 2.3, "bad\ncol": 5.0}],
        0.2,
    )
    assert wrote_w is True
    assert bands_w == ["sdss.rp"]
    wide_lines = obs_wide.read_text(encoding="utf-8").splitlines()
    assert len(wide_lines) == 2
    assert "bad" not in wide_lines[0]
    assert "0.200000" in wide_lines[1]

    # _patch_cigale_ini also filters unsafe obs_bands independently
    patched, _ = mod._patch_cigale_ini(
        "data_file = x\nbands = a\n",
        has_observations=True,
        obs_bands=["galex.FUV", "evil\ncores=64", "../escape"],
        redshift=0.1,
    )
    assert "cores=64" not in patched
    assert "../escape" not in patched
    assert "bands = galex.FUV" in patched

    # run_cigale rejects bad ini, bad redshift, strips secrets from env, handles TimeoutExpired
    fake_pcigale = types.ModuleType("pcigale")
    fake_pcigale.__version__ = "2022.1"
    monkeypatch.setitem(sys.modules, "pcigale", fake_pcigale)
    monkeypatch.setenv("HALOSIGHT_SECRET_TOKEN", "very_secret_cigale_tok_12345")

    for bad_req in (
        {"pcigale_ini": 123},
        {"pcigale_ini": "data_file =\x00"},
        {"pcigale_ini": "x" * (mod._MAX_CIGALE_INI_BYTES + 1)},
        {"pcigale_ini": "data_file =", "redshift": "bad"},
        {"pcigale_ini": "data_file =", "redshift": True},
        {"pcigale_ini": "data_file =", "uploaded_rows": "bad"},
    ):
        buf.truncate(0)
        buf.seek(0)
        with pytest.raises(SystemExit) as exc:
            mod.run_cigale(bad_req)
        assert exc.value.code == 2

    seen_env: list[dict[str, str]] = []

    def fake_run_secret(cmd: list[str], cwd: str, env: dict[str, str], capture_output: bool, text: bool, timeout: int, check: bool) -> subprocess.CompletedProcess[str]:
        seen_env.append(dict(env))
        return subprocess.CompletedProcess(
            cmd, 1, stdout="", stderr="auth failed: very_secret_cigale_tok_12345 Bearer zzz999888"
        )

    monkeypatch.setattr(mod.subprocess, "run", fake_run_secret)
    buf.truncate(0)
    buf.seek(0)
    with pytest.raises(SystemExit) as exc:
        mod.run_cigale({"pcigale_ini": "data_file =", "redshift": 0.1})
    assert exc.value.code == 2
    assert "HALOSIGHT_SECRET_TOKEN" not in seen_env[0]
    err_out = json.loads(buf.getvalue().strip())["error"]
    assert "very_secret_cigale_tok_12345" not in err_out
    assert "zzz999888" not in err_out
    assert "[REDACTED]" in err_out

    def fake_run_timeout(*args: Any, **kwargs: Any) -> Any:
        raise subprocess.TimeoutExpired(cmd=args[0], timeout=30)

    monkeypatch.setattr(mod.subprocess, "run", fake_run_timeout)
    buf.truncate(0)
    buf.seek(0)
    with pytest.raises(SystemExit) as exc_t:
        mod.run_cigale({"pcigale_ini": "data_file =", "redshift": 0.1})
    assert exc_t.value.code == 2
    assert "timed out" in json.loads(buf.getvalue().strip())["error"]


def test_cosmo_igm_extract_cigale_blocks_symlink_escape(tmp_path: Path) -> None:
    astropy_table = pytest.importorskip("astropy.table")
    mod = _load_worker("upstream_cosmo_igm_worker.py", "cosmo_cigale_sym_a")
    outside = tmp_path / "outside"
    out_dir = tmp_path / "out"
    outside.mkdir()
    out_dir.mkdir()
    secret_fits = outside / "results.fits"
    astropy_table.Table({"best.stellar.m_star": [1.0e10]}).write(secret_fits, overwrite=True)
    link = out_dir / "results.fits"
    try:
        link.symlink_to(secret_fits)
    except OSError:
        pytest.skip("symlinks unavailable")

    metrics, sed, phot = mod._extract_cigale_outputs(str(out_dir))
    assert metrics == {}
    assert sed == []
    assert phot == []


# ---------------------------------------------------------------------------
# upstream_dsps_worker.py
# ---------------------------------------------------------------------------


def test_dsps_ssp_path_traversal_and_input_validation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    mod = _load_worker("upstream_dsps_worker.py", "dsps_batch_a")

    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    good_h5 = allowed / "ssp.h5"
    good_h5.write_bytes(b"fake")
    bad_h5 = outside / "secret.h5"
    bad_h5.write_bytes(b"fake")
    bad_txt = allowed / "not_h5.txt"
    bad_txt.write_text("x", encoding="utf-8")
    link = allowed / "escape.h5"
    try:
        link.symlink_to(bad_h5)
    except OSError:
        link = None  # type: ignore[assignment]

    monkeypatch.setenv("CGS_DATA_ROOTS", str(allowed))
    assert mod._find_ssp_file({"ssp_file": str(good_h5)}) == str(good_h5.resolve())
    assert mod._find_ssp_file({"ssp_file": str(allowed / "missing.h5")}) is None

    for bad_path in (
        123,
        "a\x00.h5",
        "-flag.h5",
        str(allowed / ".." / "outside" / "secret.h5"),
        str(bad_txt),
        str(bad_h5),
        *([str(link)] if link is not None else []),
    ):
        res = mod.run_upstream_dsps({"ssp_file": bad_path})
        assert res["ok"] is False and res["engine_mode"] == "analytical_preview"

    # NUL byte in env vars handled safely
    real_env_get = os.environ.get
    monkeypatch.setattr(
        mod.os.environ,
        "get",
        lambda k, default=None: "/tmp/bad\x00dir" if k == "DSPS_DRN" else real_env_get(k, default),
    )
    assert mod._find_ssp_file({}) is None

    for bad_payload in (
        {"redshift": 10**400},
        {"redshift": True},
        {"dust_law": 123},
        {"sfh_t_gyr": "not-a-list"},
        {"sfh_t_gyr": [0.1, float("nan")]},
        {"sfh_sfr_msun_yr": [1.0, True]},
        {"sfh_sfr_msun_yr": [1.0, 10**400]},
    ):
        res = mod.run_upstream_dsps(bad_payload)
        assert res["ok"] is False and res["engine_mode"] == "analytical_preview"

    monkeypatch.setitem(sys.modules, "dsps", None)
    missing = mod.run_upstream_dsps({"redshift": 0.5})
    assert missing["ok"] is False
    assert missing["engine_mode"] == "analytical_preview"
    assert "not available" in missing["error"]


def test_dsps_mocked_upstream_redacts_secrets_and_filters_non_finite(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    np = pytest.importorskip("numpy")
    mod = _load_worker("upstream_dsps_worker.py", "dsps_mock_a")

    ssp_path = tmp_path / "ssp.h5"
    ssp_path.write_bytes(b"h5")
    monkeypatch.setenv("CGS_DATA_ROOTS", str(tmp_path))
    monkeypatch.setenv("DSPS_SECRET_TOKEN", "dsps_tok_secret_654321")

    fake_dsps = types.ModuleType("dsps")
    fake_dsps.__version__ = "0.5.0"
    fake_cosmo_pkg = types.ModuleType("dsps.cosmology")
    fake_wcdm = types.ModuleType("dsps.cosmology.flat_wcdm")
    fake_wcdm.age_at_z = lambda z, om, w0, wa, h: np.array(8.5)  # type: ignore[attr-defined]
    fake_dust_pkg = types.ModuleType("dsps.dust")
    fake_att = types.ModuleType("dsps.dust.att_curves")
    fake_att.calzetti00_k_lambda = lambda w: np.full_like(np.asarray(w, dtype=float), 2.5)  # type: ignore[attr-defined]
    fake_const = types.ModuleType("dsps.constants")
    fake_const.L_SUN_CGS = 3.828e33  # type: ignore[attr-defined]

    class _FakeSsp:
        ssp_lgmet = np.array([0.0])
        ssp_lg_age_gyr = np.array([0.0])
        ssp_flux = np.ones((1, 1, 3))
        ssp_wave = np.array([1500.0, 5500.0, 12000.0])

    class _FakeSed:
        rest_sed = np.array([1.0, float("nan"), float("inf")])

    fake_dsps.load_ssp_templates = lambda p: _FakeSsp()  # type: ignore[attr-defined]
    fake_dsps.calc_rest_sed_sfh_table_lognormal_mdf = lambda *a: _FakeSed()  # type: ignore[attr-defined]

    fake_jax = types.ModuleType("jax")
    fake_jax.__version__ = "0.4.30"
    fake_jax.device_get = lambda x: np.asarray(x, dtype=float)  # type: ignore[attr-defined]
    fake_jnp = types.ModuleType("jax.numpy")
    fake_jnp.float32 = np.float32  # type: ignore[attr-defined]
    fake_jnp.asarray = np.asarray  # type: ignore[attr-defined]

    for name, m in (
        ("dsps", fake_dsps),
        ("dsps.cosmology", fake_cosmo_pkg),
        ("dsps.cosmology.flat_wcdm", fake_wcdm),
        ("dsps.dust", fake_dust_pkg),
        ("dsps.dust.att_curves", fake_att),
        ("dsps.constants", fake_const),
        ("jax", fake_jax),
        ("jax.numpy", fake_jnp),
    ):
        monkeypatch.setitem(sys.modules, name, m)

    res = mod.run_upstream_dsps(
        {
            "redshift": 0.5,
            "sfh_t_gyr": [0.1, 1.0],
            "sfh_sfr_msun_yr": [10.0, 5.0],
            "ssp_file": str(ssp_path),
        }
    )
    assert res["ok"] is True
    assert res["upstream_scope"] == "sps"
    assert len(res["sed_samples"]) == 1
    json.dumps(res, allow_nan=False)

    # Secret in SPS exception must be redacted in sps_note
    fake_dsps.load_ssp_templates = lambda p: (_ for _ in ()).throw(RuntimeError("leak dsps_tok_secret_654321"))  # type: ignore[attr-defined]
    res_err = mod.run_upstream_dsps(
        {
            "redshift": 0.5,
            "sfh_t_gyr": [0.1, 1.0],
            "sfh_sfr_msun_yr": [10.0, 5.0],
            "ssp_file": str(ssp_path),
        }
    )
    assert res_err["ok"] is True
    assert "dsps_tok_secret_654321" not in res_err["sps_note"]
    assert "[REDACTED]" in res_err["sps_note"]


# ---------------------------------------------------------------------------
# upstream_dynamics_worker.py
# ---------------------------------------------------------------------------


def test_dynamics_path_size_type_and_run_validation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    pytest.importorskip("numpy")
    mod = _load_worker("upstream_dynamics_worker.py", "dyn_batch_a")

    csv_path = tmp_path / "ic.csv"
    csv_path.write_text("x,y,z,vx,vy,vz\n1,2,3,4,5,6\n" + "1,2,3,4,5,6\n" * 10, encoding="utf-8")

    # Reject non-string path / frame / file_name and NUL byte
    for bad_load in (
        {"path": 123},
        {"path": str(csv_path), "frame": 99},
        {"path": str(csv_path), "allowed_roots": [123, "bad\x00root"]},
    ):
        with pytest.raises(ValueError):
            mod.handle_load_ic(bad_load)

    for bad_up in (
        {"content": "x,y,z,vx,vy,vz\n1,2,3,4,5,6\n", "file_name": 123},
        {"content": "x,y,z,vx,vy,vz\n1,2,3,4,5,6\n", "file_name": "a\x00.csv"},
        {"content": "x,y,z,vx,vy,vz\n1,2,3,4,5,6\n", "frame": ["auto"]},
    ):
        with pytest.raises(ValueError):
            mod.handle_upload_ic(bad_up)

    # File size guard
    monkeypatch.setattr(mod, "_MAX_IC_TEXT_BYTES", 16)
    with pytest.raises(ValueError, match="byte limit"):
        mod._parse_rows_from_file(csv_path)

    # handle_run parameter validation
    for bad_run in (
        {"engine": 123},
        {"workflow": ["orbit"]},
        {"t_max_gyr": 0.0},
        {"t_max_gyr": float("nan")},
        {"t_max_gyr": True},
        {"n_steps": 0},
        {"n_steps": 999999},
        {"n_steps": 12.5},
        {"n_stream_particles": 1},
        {"progenitor_mass_msun": -1.0},
        {"seed": -5},
        {"n_walkers": 0},
        {"n_live": 99999},
        {"cosmology": "not-a-dict"},
        {"cosmology": {"hmf_model": "tinker08', foo='bar"}},
        {"cosmology": {"mdef": "200m'); import os; #"}},
        {"cosmology": {"n_mass_bins": 1}},
        {"cosmology": {"log10_m_min": 14.0, "log10_m_max": 12.0}},
        {"cosmology": {"omega_m": 1.2}},
        {"potential_components": [{"kind": "evil", "mass_msun": 1e11, "scale_a_kpc": 1.0}]},
        {"potential_components": [{"kind": "nfw", "mass_msun": -1.0, "scale_a_kpc": 1.0}]},
        {"initial_conditions": [{"x_kpc": 1.0}]},
        {"initial_conditions": [{"x_kpc": float("nan"), "y_kpc": 0.0, "z_kpc": 0.0, "vx_kms": 0.0, "vy_kms": 0.0, "vz_kms": 0.0}]},
        {"observed_rotation_curve": [{"r_kpc": -1.0, "v_circ_kms": 200.0, "v_err_kms": 5.0}]},
    ):
        with pytest.raises(ValueError):
            mod.handle_run(bad_run)


def test_dynamics_script_repr_and_secret_redaction(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("numpy")
    mod = _load_worker("upstream_dynamics_worker.py", "dyn_sec_a")

    script = mod.build_reproducible_script(
        "colossus",
        "hmf",
        mod.default_potential_components(),
        mod.default_initial_conditions(),
        1.0,
        64,
        {"z": 0.5, "hmf_model": "tinker08', x='1", "mdef": "200m' + x"},
    )
    assert "model=\"tinker08', x='1\"" in script
    assert "mdef=\"200m' + x\"" in script

    monkeypatch.setenv("DYN_API_SECRET", "dyn_secret_value_778899")

    def fake_boom(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("boom with dyn_secret_value_778899 Bearer tok_999999")

    monkeypatch.setattr(mod, "_try_run_upstream_agama", fake_boom)
    res = mod.handle_run({"engine": "agama", "workflow": "orbit", "t_max_gyr": 0.1, "n_steps": 16})
    assert res["engine_mode"] == "builtin_preview"
    assert "dyn_secret_value_778899" not in (res["fallback_reason"] or "")
    assert "tok_999999" not in (res["fallback_reason"] or "")
    assert "[REDACTED]" in (res["fallback_reason"] or "")
    json.dumps(res, allow_nan=False)

    # Check stderr redaction on secret-bearing exception in main(), plus _sanitize_json
    monkeypatch.setattr(mod, "handle_run", lambda _p: {"ok": True, "bad": float("nan")})
    monkeypatch.setattr(sys, "stdin", io.StringIO("{}"))
    out_buf = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out_buf)
    assert mod.main(["prog", "run"]) == 0
    assert json.loads(out_buf.getvalue())["bad"] is None

    monkeypatch.setattr(mod, "handle_run", lambda _p: (_ for _ in ()).throw(RuntimeError("err dyn_secret_value_778899")))
    monkeypatch.setattr(sys, "stdin", io.StringIO("{}"))
    out_buf2 = io.StringIO()
    err_buf2 = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out_buf2)
    monkeypatch.setattr(sys, "stderr", err_buf2)
    assert mod.main(["prog", "run"]) == 1
    assert "dyn_secret_value_778899" not in out_buf2.getvalue()
    assert "dyn_secret_value_778899" not in err_buf2.getvalue()
    assert "[REDACTED]" in out_buf2.getvalue()
