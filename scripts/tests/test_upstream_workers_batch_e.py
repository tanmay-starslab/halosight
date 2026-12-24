"""Offline security and robustness unit tests for Wave 7 PR B upstream workers.

Covers:
  - scripts/upstream_rt_worker.py
  - scripts/upstream_spec_worker.py
  - scripts/upstream_wave3d_worker.py
  - scripts/yt_workbench_worker.py

All tests run strictly offline without requiring optional upstream packages or network access.
"""

from __future__ import annotations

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
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


def _load_rt_worker() -> Any:
    import upstream_rt_worker

    return upstream_rt_worker


def _load_spec_worker() -> Any:
    pytest.importorskip("numpy")
    import upstream_spec_worker

    return upstream_spec_worker


def _load_wave3d_worker() -> Any:
    import upstream_wave3d_worker

    return upstream_wave3d_worker


def _load_yt_worker() -> Any:
    import yt_workbench_worker

    return yt_workbench_worker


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
        timeout=600,
        env=env,
        check=False,
    )


def _reject_non_finite(token: str) -> Any:
    raise AssertionError(f"Non-standard JSON constant emitted: {token!r}")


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
    data = json.loads(proc.stdout, parse_constant=_reject_non_finite)
    assert isinstance(data, dict)
    assert data.get("ok") is False
    error_val = data.get("error")
    if isinstance(error_val, dict):
        assert isinstance(error_val.get("message"), str) and error_val["message"].strip()
    else:
        assert isinstance(error_val, str) and error_val.strip()
    json.dumps(data, allow_nan=False)
    return data


def _assert_strict_json(raw: str) -> dict[str, Any]:
    data = json.loads(raw, parse_constant=_reject_non_finite)
    assert isinstance(data, dict)
    json.dumps(data, allow_nan=False)
    return data


# ---------------------------------------------------------------------------
# 1. upstream_rt_worker.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("cmd", ["generate-deck", "upload-input", "run"])
@pytest.mark.parametrize(
    "bad_stdin",
    [
        "{not-json",
        "[1, 2, 3]",
        "42",
        "null",
        '{"engine": "cloudy", "log_hden": NaN}',
        '{"engine": "cloudy", "log_hden": Infinity}',
        '{"engine": "cloudy", "log_hden": -Infinity}',
        "[" * 1200 + "]" * 1200,
    ],
)
def test_rt_cli_rejects_bad_stdin_with_clean_json(cmd: str, bad_stdin: str) -> None:
    proc = _run_cli("upstream_rt_worker.py", [cmd], bad_stdin)
    _assert_strict_error_json(proc, expected_rc=1)
    assert proc.stderr.startswith("Validation error:")


def test_rt_cli_unknown_command_and_secret_hygiene(monkeypatch: pytest.MonkeyPatch) -> None:
    proc = _run_cli("upstream_rt_worker.py", ["unknown-cmd"], "")
    data = _assert_strict_error_json(proc, expected_rc=2)
    assert data["error_code"] == "ArgumentError"

    canary = "rt_secret_canary_987654"
    monkeypatch.setenv("HALOSIGHT_API_TOKEN", canary)
    st = _run_cli("upstream_rt_worker.py", ["status"], "")
    assert st.returncode == 0
    assert canary not in st.stdout
    assert canary not in st.stderr
    parsed = _assert_strict_json(st.stdout)
    assert len(parsed["engines"]) == 7


@pytest.mark.parametrize(
    "bad_params",
    [
        {"engine": 123},
        {"engine": ["cloudy"]},
        {"cloudy_version": 23},
        {"radiation_field": True},
        {"model_name": 12345},
        {"model_name": "bad\nname"},
        {"line": 1216},
        {"n_photons": True},
        {"n_photons": 1000.5},
        {"n_photons": float("inf")},
        {"n_photons": 1e309},
        {"log_hden": True},
        {"log_hden": float("nan")},
        {"log_hden": float("inf")},
        {"log_hden": 1e309},
    ],
)
def test_rt_validate_params_rejects_wrong_types_and_non_finite(bad_params: dict[str, Any]) -> None:
    rt = _load_rt_worker()
    assert rt.MODEL_NAME_RE.fullmatch("valid_name\n") is None
    with pytest.raises(ValueError):
        rt.validate_params(bad_params)


@pytest.mark.parametrize(
    "bad_smart",
    [
        "not-a-dict",
        {"preset_id": "ok\nevil: true"},
        {"preset_id": "bad id with spaces"},
        {"preset_id": 123},
        {"preset_id": "   "},
        {"initial_params": ["bad"]},
        {"photometry": {"band": "F444W"}},
        {"redshift": float("nan")},
        {"redshift": True},
        {"n_walkers": 1},
        {"n_walkers": 16.5},
        {"n_walkers": True},
        {"n_steps": 0},
        {"n_steps": 10**8},
        {"burn_in_frac": 0.99},
        {"seed": -1},
        {"initial_params": {"f_agn": 1.5}},
        {"initial_params": {"tau_v": float("inf")}},
        {"initial_params": {"log10_m_star": True}},
    ],
)
def test_rt_smart_params_validation_and_yaml_injection_block(bad_smart: Any) -> None:
    rt = _load_rt_worker()
    with pytest.raises(ValueError):
        rt.generate_deck({"engine": "smart", "model_name": "smart_ok", "smart_params": bad_smart})


def test_rt_run_pipeline_rejects_wrong_typed_top_level_fields() -> None:
    rt = _load_rt_worker()
    bad_payloads: list[dict[str, Any]] = [
        {"engine": "cloudy", "params": "invalid"},
        {"engine": "cloudy", "prefer_upstream": "yes"},
        {"engine": "cloudy", "observed_lines": "not-a-list"},
        {"engine": "cloudy", "observed_spectrum_text": 123},
        {"engine": "cloudy", "observed_spectrum_text": "bad\x00spec"},
        {"engine": "cloudy", "observed_spectrum_text": "1\n" * (rt.MAX_DECK_BYTES + 10)},
        {"engine": "cloudy", "smart_params": [1, 2]},
        {"engine": "cloudy", "deck_text": 99},
    ]
    for payload in bad_payloads:
        with pytest.raises(ValueError):
            rt.run_pipeline(payload)


def test_rt_upload_input_sanitizes_names_and_handles_comment_only() -> None:
    rt = _load_rt_worker()
    with pytest.raises(ValueError, match="no non-comment"):
        rt.handle_upload_input({"content": "# only comment\n   \n", "file_name": "obs.csv"})
    with pytest.raises(ValueError, match="NUL"):
        rt.handle_upload_input({"content": "a\x00b", "file_name": "obs.csv"})
    with pytest.raises(ValueError):
        rt.handle_upload_input({"content": "hden -2\n", "file_name": 123})
    with pytest.raises(ValueError):
        rt.handle_upload_input({"content": "hden -2\n", "file_name": "ok.in", "kind": []})

    out = rt.handle_upload_input(
        {"content": "hden -2\n", "file_name": "../../etc/passwd\n\r", "kind": "deck"}
    )
    assert out["file_name"] == "passwd"
    out_dot = rt.handle_upload_input({"content": "hden -2\n", "file_name": "..", "kind": "deck"})
    assert out_dot["file_name"] == "uploaded_input.txt"


def test_rt_parsers_and_powderday_timeout_and_honest_fallback(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rt = _load_rt_worker()
    cool_file = tmp_path / "m.cool"
    cool_file.write_text(
        "# header\n1.0\t1e4\tnan\t1e-23\n2.0\t1e4\t1e-24\tinf\n3.0\t1e4\t1e-24\t2e-23\n",
        encoding="utf-8",
    )
    cool_rows = rt._parse_cloudy_cool_file(cool_file)
    assert len(cool_rows) == 1

    ovr_file = tmp_path / "m.ovr"
    ovr_file.write_text("# hdr\n1\tinf\t0\t0\t10\n2\t12000\t0\t0\t50\n", encoding="utf-8")
    con_file = tmp_path / "m.con"
    con_file.write_text(
        "# hdr\n5000\tnan\t0\t0\t0\t0\t1.0\n5000\t1.0\t0\t0\t0\t0\t2.0\n",
        encoding="utf-8",
    )
    parsed = rt._parse_cloudy_outputs(tmp_path, model_prefix="m")
    assert parsed["t_eq"] == pytest.approx(12000.0)
    assert parsed["ne_cm3"] == pytest.approx(50.0)
    assert len(parsed["emergent_spectrum"]) == 1

    pd_rows = rt._normalize_powderday_sed_rows(
        [True, 1.0, float("nan"), "bad", 2.0],
        [1.0, 2.0, 3.0, 4.0, float("inf")],
    )
    assert len(pd_rows) == 1

    # _try_run_real_powderday uses _run_isolated_subprocess and handles timeouts cleanly
    called: list[list[str]] = []

    def fake_isolated(cmd: list[str], cwd: str, timeout: float) -> None:
        called.append(cmd)
        assert cwd
        assert timeout > 0
        return None

    fake_pd = types.ModuleType("powderday")
    monkeypatch.setitem(sys.modules, "powderday", fake_pd)
    monkeypatch.setattr(rt, "_pkg_version", lambda name, _d=(): (name == "powderday", "1.0"))
    monkeypatch.setattr(rt, "_find_binary", lambda *_a, **_k: (True, "pd_front_end.py", "pd_front_end.py"))
    monkeypatch.setattr(rt, "_run_isolated_subprocess", fake_isolated)
    p = rt.validate_params({"engine": "powderday"})
    assert rt._try_run_real_powderday(p, "model_name = 'x'\n") is None
    assert len(called) == 1

    # Direct _try_run_real_radmc3d rejects NUL/oversized observed_spectrum_text
    with pytest.raises(ValueError, match="NUL"):
        rt._try_run_real_radmc3d(p, "nphot = 100\n", observed_spectrum_text="1\x002")

    # Honest builtin_preview fallback when upstream packages are absent
    monkeypatch.setattr(rt, "_pkg_version", lambda *_a, **_k: (False, None))
    monkeypatch.setattr(rt, "_find_binary", lambda *_a, **_k: (False, None, None))
    res = rt.run_pipeline({"engine": "cloudy", "prefer_upstream": True})
    assert res["engine_mode"] == "builtin_preview"
    assert res["upstream_version"] is None
    json.dumps(res, allow_nan=False)

    # _run_upstream_smart rejects bad params and skips boolean/non-finite SED points
    fake_smart = types.ModuleType("SMART")
    fake_smart.run_sed_fit = lambda _cfg: {  # type: ignore[attr-defined]
        "sed_curve": [
            {"coord": True, "flux_emergent": 1.0},
            {"coord": 1.0, "flux_emergent": float("nan")},
            {"coord": 2.0, "flux_emergent": "bad"},
            {"coord": 3.0, "flux_emergent": 4.0},
        ]
    }
    monkeypatch.setitem(sys.modules, "SMART", fake_smart)
    monkeypatch.setattr(rt, "_pkg_version", lambda name, _d=(): (name in ("SMART", "smart"), "1.0"))
    smart_out = rt._run_upstream_smart(rt.validate_params({"engine": "smart"}), {"n_steps": 10}, "z: 1\n")
    assert smart_out is not None
    assert len(smart_out[1]) == 1
    with pytest.raises(ValueError):
        rt._run_upstream_smart(rt.validate_params({"engine": "smart"}), {"preset_id": "a\nb: 1"}, "z: 1\n")


# ---------------------------------------------------------------------------
# 2. upstream_spec_worker.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("flag", ["--load-spectrum", "--run-step"])
@pytest.mark.parametrize(
    "bad_stdin",
    [
        "",
        "   \n",
        "{bad-json",
        "[1, 2]",
        "99",
        "null",
        '{"step": "ew_limit", "z_abs": NaN}',
        '{"step": "ew_limit", "z_abs": Infinity}',
        '{"step": "ew_limit", "z_abs": -Infinity}',
    ],
)
def test_spec_cli_rejects_bad_or_empty_stdin(flag: str, bad_stdin: str) -> None:
    proc = _run_cli("upstream_spec_worker.py", [flag], bad_stdin)
    _assert_strict_error_json(proc, expected_rc=1)


def test_spec_cli_preserves_prefixes_and_hides_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    bad_json = _run_cli("upstream_spec_worker.py", ["--run-step"], "{bad")
    _assert_strict_error_json(bad_json, expected_rc=1)
    assert bad_json.stderr.startswith("JSONDecodeError:")

    non_obj = _run_cli("upstream_spec_worker.py", ["--run-step"], "[]")
    _assert_strict_error_json(non_obj, expected_rc=1)
    assert non_obj.stderr.startswith("ValueError:")

    unknown = _run_cli("upstream_spec_worker.py", ["--nope"], "")
    data = _assert_strict_error_json(unknown, expected_rc=2)
    assert data["error_code"] == "ArgumentError"

    canary = "spec_secret_canary_123456"
    monkeypatch.setenv("HALOSIGHT_SPEC_TOKEN", canary)
    st = _run_cli("upstream_spec_worker.py", ["--status"], "")
    assert st.returncode == 0
    assert canary not in st.stdout
    assert canary not in st.stderr
    _assert_strict_json(st.stdout)


def test_spec_opt_helpers_and_path_confinement(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    usw = _load_spec_worker()

    assert usw._opt_int({}, "k", 5) == 5
    assert usw._opt_int({"k": None}, "k", 5) == 5
    assert usw._opt_int({"k": 4.0}, "k", 5) == 4
    assert usw._opt_int({"k": "7"}, "k", 5) == 7
    for bad_i in (True, False, 3.5, float("nan"), float("inf"), 1e309, "abc"):
        with pytest.raises(ValueError):
            usw._opt_int({"k": bad_i}, "k", 5)

    assert usw._opt_float({}, "x", 1.5) == 1.5
    assert usw._opt_float({"x": None}, "x", 1.5) == 1.5
    assert usw._opt_float({"x": "2.5"}, "x", 1.5) == 2.5
    for bad_f in (True, False, float("nan"), float("inf"), float("-inf"), 1e309, "bad"):
        with pytest.raises(ValueError):
            usw._opt_float({"x": bad_f}, "x", 1.5)

    for bad_s in (123, True, ["a"], {"a": 1}):
        with pytest.raises(ValueError):
            usw._opt_str({"s": bad_s}, "s", "ok")

    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    ok_file = allowed / "spec.csv"
    ok_file.write_text("wave,flux\n1215,1.0\n1216,0.9\n1217,0.8\n1218,1.0\n", encoding="utf-8")
    secret = outside / "secret.csv"
    secret.write_text("secret", encoding="utf-8")
    link = allowed / "escape.csv"
    link.symlink_to(secret)

    assert usw._validate_confined_path(str(ok_file), [str(allowed)]) == ok_file.resolve()
    with pytest.raises(ValueError):
        usw._validate_confined_path(str(ok_file), str(allowed))  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        usw._validate_confined_path(str(ok_file), [])
    with pytest.raises(ValueError):
        usw._validate_confined_path(str(allowed / ".." / "outside" / "secret.csv"), [str(allowed)])
    with pytest.raises(ValueError) as exc_esc:
        usw._validate_confined_path(str(link), [str(allowed)])
    assert str(outside) not in str(exc_esc.value)
    with pytest.raises(ValueError):
        usw._validate_confined_path("bad\x00path", [str(allowed)])
    with pytest.raises(ValueError):
        usw._validate_confined_path("-flag.csv", [str(allowed)])

    monkeypatch.setenv("CGS_DATA_ROOTS", str(allowed))
    with pytest.raises(ValueError):
        usw._validate_confined_path(str(secret))


def test_spec_load_and_array_and_step_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    usw = _load_spec_worker()

    with pytest.raises(ValueError):
        usw.handle_load_spectrum({"path": 123})
    spec_file = tmp_path / "line\nbreak.csv"
    spec_file.write_text(
        "wave_a,flux,err\n1215.0,1.0,0.05\n1215.5,0.9,0.05\n1216.0,0.8,0.05\n1216.5,1.0,0.05\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError):
        usw.handle_load_spectrum({"path": str(spec_file), "hdu": True})
    with pytest.raises(ValueError):
        usw.handle_load_spectrum({"path": str(spec_file), "max_points": True})
    loaded = usw.handle_load_spectrum({"path": str(spec_file)})
    comment_lines = [ln for ln in loaded["python_script"].splitlines() if ln.startswith("# Loaded from ")]
    assert len(comment_lines) == 1
    assert "\n" not in comment_lines[0]

    # _extract_arrays rejects wrong types, 2D arrays, bools, NaN/Inf, non-positive wave
    good_w = [1214.0, 1215.0, 1216.0, 1217.0, 1218.0]
    good_f = [1.0, 0.9, 0.5, 0.9, 1.0]
    for bad_arr_payload in (
        {"wave_a": "abcd", "flux": good_f},
        {"wave_a": [[1214, 1215], [1216, 1217]], "flux": good_f[:4]},
        {"wave_a": [True, 1215.0, 1216.0, 1217.0], "flux": good_f[:4]},
        {"wave_a": [1214.0, float("nan"), 1216.0, 1217.0], "flux": good_f[:4]},
        {"wave_a": [0.0, 1215.0, 1216.0, 1217.0], "flux": good_f[:4]},
        {"wave_a": good_w, "flux": [1.0, float("inf"), 0.5, 0.9, 1.0]},
        {"wave_a": good_w, "flux": good_f, "err": "not-a-list"},
        {"wave_a": good_w, "flux": good_f, "continuum": 123},
        {"source_path": 99},
    ):
        with pytest.raises(ValueError):
            usw._extract_arrays(bad_arr_payload)

    with pytest.raises(ValueError):
        usw._safe_filename({"filename": 42})
    assert usw._safe_filename({"filename": "../../bad\nname.fits"}) == "bad_name.fits"

    with pytest.raises(ValueError):
        usw.handle_run_step({"step": 123})

    # ew_limit and salsa_absorbers validate physics bounds
    for step_name in ("ew_limit", "salsa_absorbers", "trident_ray"):
        with pytest.raises(ValueError):
            usw.handle_run_step(
                {
                    "step": step_name,
                    "wave_a": good_w,
                    "flux": good_f,
                    "rest_wave_a": -10.0,
                }
            )
        with pytest.raises(ValueError):
            usw.handle_run_step(
                {
                    "step": step_name,
                    "wave_a": good_w,
                    "flux": good_f,
                    "v_min_kms": 100.0,
                    "v_max_kms": -100.0,
                }
            )

    with pytest.raises(ValueError):
        usw._step_trident_ray({"wave_a": good_w, "flux": good_f, "snr": True})
    with pytest.raises(ValueError):
        usw._step_trident_ray({"wave_a": good_w, "flux": good_f, "snapshot_path": 123})
    with pytest.raises(ValueError):
        usw._parse_ray_endpoints({"ray_start": [True, 0.5, 0.5]})
    with pytest.raises(ValueError):
        usw._parse_ray_endpoints({"ray_start": "0.1,0.5,0.5"})

    # Honest builtin_preview fallback when optional packages are absent
    monkeypatch.setattr(usw, "_probe_module", lambda *_a, **_k: (False, None))
    wave = [1214.0 + 0.05 * i for i in range(120)]
    flux = [0.95 for _ in wave]
    out = usw.handle_run_step(
        {
            "step": "ew_limit",
            "wave_a": wave,
            "flux": flux,
            "rest_wave_a": 1215.6701,
            "f_osc": 0.4164,
            "v_min_kms": -120.0,
            "v_max_kms": 120.0,
        }
    )
    assert out["engine_mode"] == "builtin_preview"
    assert out["engine_version"] is None
    json.dumps(out, allow_nan=False)


# ---------------------------------------------------------------------------
# 3. upstream_wave3d_worker.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("mode", ["inspect", "run"])
@pytest.mark.parametrize(
    "bad_stdin",
    [
        "{not-json",
        "[1, 2, 3]",
        "42",
        "null",
        '{"params": {"x": NaN}}',
        '{"params": {"x": Infinity}}',
        '{"params": {"x": -Infinity}}',
    ],
)
def test_wave3d_cli_rejects_bad_stdin(mode: str, bad_stdin: str) -> None:
    proc = _run_cli("upstream_wave3d_worker.py", ["--mode", mode, "--toolkit", "galpy"], bad_stdin)
    _assert_strict_error_json(proc, expected_rc=2)


def test_wave3d_cli_bad_args_and_secret_hygiene(monkeypatch: pytest.MonkeyPatch) -> None:
    proc = _run_cli("upstream_wave3d_worker.py", ["--mode", "bogus", "--toolkit", "galpy"], "{}")
    data = _assert_strict_error_json(proc, expected_rc=2)
    assert data["error_code"] == "ArgumentError"

    canary = "wave3d_secret_canary_456789"
    monkeypatch.setenv("HALOSIGHT_W3D_TOKEN", canary)
    st = _run_cli("upstream_wave3d_worker.py", ["--mode", "probe", "--toolkit", "galpy"], "")
    assert st.returncode == 0
    assert canary not in st.stdout
    assert canary not in st.stderr
    _assert_strict_json(st.stdout)


def test_wave3d_safe_helpers_confinement_and_inspect(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w3d = _load_wave3d_worker()

    assert w3d._safe_float(True, 9.0) == 9.0
    assert w3d._safe_float(float("nan"), 9.0) == 9.0
    assert w3d._safe_float(1e309, 9.0) == 9.0
    assert w3d._safe_int(True, 5, 1, 10) == 5
    assert w3d._safe_int(2.5, 5, 1, 10) == 5
    assert w3d._safe_int(1e309, 5, 1, 10) == 5

    for bad_mr in (True, 2.5, float("nan"), float("inf"), "bad"):
        with pytest.raises(ValueError):
            w3d._require_bounded_int(bad_mr, "max_rows", 8, 1, 32)

    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    csv_file = allowed / "orbits.csv"
    csv_file.write_text("r_kpc,vr_kms,vt_kms\n8.0,0.0,220.0\n", encoding="utf-8")
    secret = outside / "secret.csv"
    secret.write_text("a,b\n1,2\n", encoding="utf-8")
    link = allowed / "escape.csv"
    link.symlink_to(secret)
    nan_json = allowed / "nan.json"
    nan_json.write_text('[{"a": NaN}]', encoding="utf-8")

    with pytest.raises(ValueError):
        w3d.inspect_upload({})
    with pytest.raises(ValueError):
        w3d.inspect_upload({"file_path": str(csv_file), "allowed_roots": str(allowed)})
    with pytest.raises(ValueError):
        w3d.inspect_upload({"file_path": str(csv_file), "allowed_roots": []})
    with pytest.raises(ValueError):
        w3d.inspect_upload({"file_path": str(allowed / ".." / "outside" / "secret.csv")})
    with pytest.raises(ValueError) as exc_esc:
        w3d.inspect_upload({"file_path": str(link), "allowed_roots": [str(allowed)]})
    assert str(outside) not in str(exc_esc.value)
    with pytest.raises(ValueError):
        w3d.inspect_upload({"file_path": str(csv_file), "max_rows": "bad"})
    with pytest.raises(ValueError):
        w3d.inspect_upload({"file_path": str(csv_file), "filename": 123})
    with pytest.raises(ValueError, match="Non-finite"):
        w3d.inspect_upload({"file_path": str(nan_json), "allowed_roots": [str(allowed)]})

    inspected = w3d.inspect_upload(
        {"file_path": str(csv_file), "filename": "../../dir/clean\n.csv", "allowed_roots": [str(allowed)]}
    )
    assert inspected["filename"] == "clean.csv"
    assert inspected["row_count"] == 1

    # CGS_DATA_ROOTS confinement
    monkeypatch.setenv("CGS_DATA_ROOTS", str(allowed))
    with pytest.raises(ValueError):
        w3d.inspect_upload({"file_path": str(secret)})
    monkeypatch.delenv("CGS_DATA_ROOTS", raising=False)

    # run_upstream validates toolkit, payload, params, file_path
    with pytest.raises(ValueError):
        w3d.run_upstream("unknown", {})
    with pytest.raises(ValueError):
        w3d.run_upstream("galpy", [])  # type: ignore[arg-type]
    monkeypatch.setattr(
        w3d,
        "probe_toolkit",
        lambda tk: ("dyn", [{"name": "galpy", "installed": True, "version": "1.0"}], True),
    )
    with pytest.raises(ValueError):
        w3d.run_upstream("galpy", {"params": "bad"})
    with pytest.raises(ValueError):
        w3d.run_upstream("galpy", {"file_path": 123})
    with pytest.raises(ValueError):
        w3d.run_upstream("galpy", {"file_path": str(secret), "allowed_roots": [str(allowed)]})

    # Honest analytical_preview when required package is absent
    monkeypatch.setattr(
        w3d,
        "probe_toolkit",
        lambda tk: ("dyn", [{"name": "galpy", "installed": False, "version": None}], False),
    )
    absent = w3d.run_upstream("galpy", {"params": {}})
    assert absent["engine_mode"] == "analytical_preview"
    assert absent["upstream_available"] is False
    assert absent["result"] is None

    # probe_package tolerates find_spec raising ValueError
    def boom_find_spec(_name: str) -> Any:
        raise ValueError("broken spec")

    with monkeypatch.context() as mp:
        mp.setattr(w3d.importlib.util, "find_spec", boom_find_spec)
        mp.setattr(
            w3d.importlib.metadata,
            "version",
            lambda _n: (_ for _ in ()).throw(w3d.importlib.metadata.PackageNotFoundError("trident")),
        )
        assert w3d.probe_package("trident", "trident")["installed"] is False

    # _run_galpy rejects non-positive ro_kpc / vo_kms (avoid ZeroDivisionError)
    fake_galpy = types.ModuleType("galpy")
    fake_orbit = types.ModuleType("galpy.orbit")
    fake_orbit.Orbit = object  # type: ignore[attr-defined]
    fake_pot = types.ModuleType("galpy.potential")
    fake_pot.DehnenBarPotential = object  # type: ignore[attr-defined]
    fake_pot.MWPotential2014 = []  # type: ignore[attr-defined]
    fake_pot.vcirc = lambda *_a, **_k: 220.0  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "galpy", fake_galpy)
    monkeypatch.setitem(sys.modules, "galpy.orbit", fake_orbit)
    monkeypatch.setitem(sys.modules, "galpy.potential", fake_pot)
    pytest.importorskip("numpy")
    with pytest.raises(ValueError, match="ro_kpc"):
        w3d._run_galpy({"ro_kpc": 0.0}, None)
    with pytest.raises(ValueError, match="vo_kms"):
        w3d._run_galpy({"vo_kms": -100.0}, None)


# ---------------------------------------------------------------------------
# 4. yt_workbench_worker.py
# ---------------------------------------------------------------------------


def test_yt_serve_stdio_survives_malformed_and_non_finite_requests(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    yw = _load_yt_worker()
    monkeypatch.setenv("HALOSIGHT_YT_SECRET", "yt_secret_canary_654321")
    lines = [
        "{bad json",
        "[1, 2, 3]",
        "42",
        "null",
        '{"id":"nan","op":"status","params":{"x":NaN}}',
        '{"id":"inf","op":"status","params":{"x":Infinity}}',
        '{"id":"ninf","op":"status","params":{"x":-Infinity}}',
        '{"id":"badp","op":"status","params":["wrong"]}',
        '{"id":"badop","op":123}',
        '{"id":"ok","op":"status"}',
    ]
    fake_stdin = io.StringIO("\n".join(lines) + "\n")
    fake_stdout = io.StringIO()
    monkeypatch.setattr(sys, "stdin", fake_stdin)
    monkeypatch.setattr(sys, "stdout", fake_stdout)

    rc = yw.serve_stdio()
    assert rc == 0
    raw_out = fake_stdout.getvalue()
    assert "yt_secret_canary_654321" not in raw_out
    responses = [_assert_strict_json(ln) for ln in raw_out.splitlines() if ln.strip()]
    assert len(responses) == len(lines)
    for resp in responses[:-1]:
        assert resp["ok"] is False
        assert resp["error"]["code"] in ("BAD_JSON", "UNKNOWN_OP")
    assert responses[-1]["id"] == "ok"
    assert responses[-1]["ok"] is True


def test_yt_handle_request_sanitizes_traceback_and_isolates_stdout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    yw = _load_yt_worker()
    worker = yw.YtWorkbenchWorker()

    assert worker.handle_request("not-a-dict")["error"]["code"] == "BAD_JSON"  # type: ignore[arg-type]
    r_none_id = worker.handle_request({"id": None, "op": "bogus"})
    assert r_none_id["id"] == ""
    assert r_none_id["error"]["code"] == "UNKNOWN_OP"

    def noisy_status() -> dict[str, Any]:
        print("CHATTY_YT_STDOUT")
        raise RuntimeError("boom")

    monkeypatch.setattr(worker, "op_status", noisy_status)
    buf = io.StringIO()
    monkeypatch.setattr(sys, "stdout", buf)
    err_resp = worker.handle_request({"id": "e1", "op": "status"})
    assert "CHATTY_YT_STDOUT" not in buf.getvalue()
    assert err_resp["ok"] is False
    assert err_resp["error"]["code"] == "INTERNAL_ERROR"
    tb = err_resp["error"]["traceback_summary"]
    assert str(SCRIPTS_DIR) not in tb


def test_yt_security_validation_helpers_and_missing_yt(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    yw = _load_yt_worker()

    # Invalid CGS_YT_MAX_RSS_MB falls back cleanly
    monkeypatch.setenv("CGS_YT_MAX_RSS_MB", "invalid")
    assert yw.YtWorkbenchWorker().max_rss_mb == yw.DEFAULT_MAX_RSS_MB
    monkeypatch.setenv("CGS_YT_MAX_RSS_MB", "-5")
    assert yw.YtWorkbenchWorker().max_rss_mb == yw.DEFAULT_MAX_RSS_MB
    monkeypatch.delenv("CGS_YT_MAX_RSS_MB", raising=False)

    # Path confinement checks
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    snap = allowed / "snap.h5"
    snap.write_bytes(b"data")
    with pytest.raises(yw.WorkerError) as e_str:
        yw.validate_confined_path(str(snap), str(allowed))  # type: ignore[arg-type]
    assert e_str.value.code == "PATH_CONFINEMENT"

    # Huge integer constant overflowing float64 in AST
    with pytest.raises(yw.WorkerError) as e_ovf:
        yw.validate_derived_field_ast("9" * 400, ["rho"])
    assert e_ovf.value.code == "INVALID_FIELD"

    # Bool must not alias to x/y axis
    assert yw._in_plane_axes(True) == (0, 1, "x", "y")
    assert yw._in_plane_axes(False) == (0, 1, "x", "y")
    fake_ds = types.SimpleNamespace(
        domain_center=[0.5, 0.5, 0.5],
        derived_field_list=[("gas", "density")],
        field_list=[("gas", "density")],
        all_data=lambda: object(),
    )
    with pytest.raises(yw.WorkerError):
        yw._build_container(fake_ds, {"kind": "ortho_ray", "axis": True, "coords": [0.5, 0.5]}, object())
    with pytest.raises(yw.WorkerError):
        yw._build_container(fake_ds, {"kind": "box", "left_edge": [True, 0.0, 0.0], "right_edge": [1.0, 1.0, 1.0]}, object())
    with pytest.raises(yw.WorkerError):
        yw._build_container(fake_ds, {"kind": "sphere", "radius": True}, object())

    # generate_reproducible_script blocks unvalidated formulas, bad ops, and docstring breaks
    with pytest.raises(yw.WorkerError):
        yw.generate_reproducible_script(
            "snap.h5",
            {"kind": "all_data"},
            [{"name": "evil", "formula": "__import__('os').system('id')", "aliases": {}}],
            {"mode": "slice"},
        )
    with pytest.raises(yw.WorkerError):
        yw.generate_reproducible_script(
            "snap.h5",
            {"kind": "cut_region", "conditions": [{"field": ["gas", "density"], "op": "in", "value": 1.0}]},
            [],
            {"mode": "slice"},
        )
    script, _nb = yw.generate_reproducible_script(
        "snap.h5",
        {"kind": "all_data"},
        [],
        {"mode": "slice"},
        yt_version='4.3"""\nprint("pwn")',
    )
    assert 'print("pwn")' not in script

    # _ensure_yt fails honestly when yt/unyt are absent
    monkeypatch.setattr(yw.importlib.util, "find_spec", lambda _n: None)
    with pytest.raises(yw.WorkerError) as e_yt:
        yw._ensure_yt()
    assert e_yt.value.code == "YT_NOT_INSTALLED"

    # op_close and op_execute validate param types before hitting yt
    worker = yw.YtWorkbenchWorker()
    with pytest.raises(yw.WorkerError) as e_close:
        worker.op_close({"dataset_id": 123})
    assert e_close.value.code == "BAD_JSON"

    # Stub yt/unyt/numpy presence for op_execute input validation
    fake_unyt = types.SimpleNamespace(
        kb_cgs=1.0,
        mp_cgs=1.0,
        me_cgs=1.0,
        G_cgs=1.0,
        c_cgs=1.0,
        Msun_cgs=1.0,
        unyt_quantity=lambda val, _u: val,
    )
    fake_np = types.SimpleNamespace(
        abs=abs,
        sqrt=lambda x: x,
        exp=lambda x: x,
        log=lambda x: x,
        log10=lambda x: x,
        log2=lambda x: x,
        sin=lambda x: x,
        cos=lambda x: x,
        tan=lambda x: x,
        arcsin=lambda x: x,
        arccos=lambda x: x,
        arctan=lambda x: x,
        arctan2=lambda x, y: x,
        minimum=min,
        maximum=max,
        clip=lambda x, a, b: x,
        where=lambda c, a, b: a,
    )
    monkeypatch.setattr(yw, "_ensure_yt", lambda: (object(), fake_unyt, fake_np))
    worker.register_dataset_instance("ds1", fake_ds, "ds1")
    with pytest.raises(yw.WorkerError) as e_ds:
        worker.op_execute({"dataset_id": 123})
    assert e_ds.value.code == "BAD_JSON"
    with pytest.raises(yw.WorkerError) as e_df:
        worker.op_execute({"dataset_id": "ds1", "derived_fields": "bad"})
    assert e_df.value.code == "INVALID_FIELD"
    with pytest.raises(yw.WorkerError) as e_plot:
        worker.op_execute({"dataset_id": "ds1", "plot": ["bad"]})
    assert e_plot.value.code == "PLOT_ERROR"
    for bad_plot in (
        {"field": ["gas", "density"], "axis": True},
        {"field": ["gas", "density"], "zlim": [1.0, 1.0]},
        {"field": ["gas", "density"], "zlim": [float("nan"), 2.0]},
        {"field": ["gas", "density"], "zlim": "bad"},
        {"field": ["gas", "density"], "resolution": True},
        {"field": ["gas", "density"], "n_bins": 12.5},
        {"field": ["gas", "density"], "width": -1.0},
        {"field": ["gas", "density"], "width": True},
    ):
        with pytest.raises(yw.WorkerError) as e_bp:
            worker.op_execute({"dataset_id": "ds1", "plot": bad_plot})
        assert e_bp.value.code == "PLOT_ERROR"
