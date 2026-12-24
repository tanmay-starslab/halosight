"""Fast offline error-hygiene tests across non-grizli/non-sed upstream worker scripts."""

from __future__ import annotations

import base64
import importlib.util
import json
import subprocess
import sys
import types
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"


def _run_cli(script_name: str, args: list[str], stdin_text: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / script_name), *args],
        input=stdin_text,
        text=True,
        capture_output=True,
        timeout=600,
        check=False,
    )


def _assert_clean_json_error(proc: subprocess.CompletedProcess[str], *, expect_rc: int | None = None) -> dict[str, Any]:
    assert "Traceback" not in proc.stderr, proc.stderr
    assert "Traceback" not in proc.stdout, proc.stdout
    if expect_rc is not None:
        assert proc.returncode == expect_rc, f"rc={proc.returncode} out={proc.stdout!r} err={proc.stderr!r}"
    data = json.loads(proc.stdout)
    assert isinstance(data, dict), f"expected JSON object, got {data!r}"
    assert "error" in data and isinstance(data["error"], str) and data["error"].strip()
    if "ok" in data:
        assert data["ok"] is False
    # Re-serialize strictly to guarantee no NaN/Inf leaked out.
    json.dumps(data, allow_nan=False)
    return data


def _load_module(script_name: str, mod_name: str) -> Any:
    path = SCRIPTS_DIR / script_name
    spec = importlib.util.spec_from_file_location(mod_name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


WORKER_CASES: list[tuple[str, list[str], int]] = [
    ("upstream_bagpipes_prospector_worker.py", [], 0),
    ("upstream_cosmo_igm_worker.py", ["--toolkit", "colossus"], 2),
    ("upstream_dsps_worker.py", [], 0),
    ("upstream_dynamics_worker.py", ["run"], 1),
    ("upstream_eazy_sextractor_worker.py", [], 0),
    ("upstream_emcee_dynesty_worker.py", [], 0),
    ("upstream_galapy_worker.py", [], 0),
    ("upstream_lenstronomy_worker.py", ["--mode", "run"], 1),
    ("upstream_mcmc_sim_worker.py", ["--mode", "run", "--toolkit", "swift"], 2),
    ("upstream_phoebe_worker.py", ["--mode", "run"], 1),
    ("upstream_pianistpy_worker.py", [], 0),
    ("upstream_ppxf_worker.py", [], 1),
    ("upstream_radex_worker.py", ["--mode", "run"], 1),
    ("upstream_radex_worker.py", ["--mode", "parse-upload"], 1),
    ("upstream_rebound_worker.py", [], 1),
    ("upstream_rockstar_worker.py", [], 0),
    ("upstream_rt_worker.py", ["run"], 1),
    ("upstream_spec_worker.py", ["--run-step"], 1),
    ("upstream_wave3d_worker.py", ["--mode", "run", "--toolkit", "trident-yt"], 2),
]


@pytest.mark.parametrize(("script_name", "args", "expected_rc"), WORKER_CASES)
@pytest.mark.parametrize(
    ("label", "payload"),
    [
        ("malformed_json", "{not valid json"),
        ("non_object_array", "[1, 2, 3]"),
        ("non_object_scalar", "42"),
        ("nan_constant", '{"x": NaN}'),
        ("pos_inf_constant", '{"x": Infinity}'),
        ("neg_inf_constant", '{"x": -Infinity}'),
    ],
)
def test_workers_reject_bad_or_non_finite_stdin_with_structured_json(
    script_name: str,
    args: list[str],
    expected_rc: int,
    label: str,
    payload: str,
) -> None:
    proc = _run_cli(script_name, args, payload)
    _assert_clean_json_error(proc, expect_rc=expected_rc)


@pytest.mark.parametrize(
    ("script_name", "args", "expected_rc"),
    [
        ("upstream_phoebe_worker.py", ["--mode", "run"], 2),
        ("upstream_ppxf_worker.py", [], 1),
        ("upstream_rebound_worker.py", [], 1),
        ("upstream_spec_worker.py", ["--run-step"], 1),
    ],
)
def test_workers_handle_empty_stdin_with_structured_json(
    script_name: str,
    args: list[str],
    expected_rc: int,
) -> None:
    for empty in ("", "   \n\t  "):
        proc = _run_cli(script_name, args, empty)
        _assert_clean_json_error(proc, expect_rc=expected_rc)


@pytest.mark.parametrize(
    ("script_name", "args"),
    [
        ("upstream_bagpipes_prospector_worker.py", ["--toolkit", "bogus"]),
        ("upstream_cosmo_igm_worker.py", ["--toolkit", "bogus"]),
        ("upstream_lenstronomy_worker.py", ["--mode", "bogus"]),
        ("upstream_mcmc_sim_worker.py", ["--mode", "bogus", "--toolkit", "swift"]),
        ("upstream_phoebe_worker.py", ["--mode", "bogus"]),
        ("upstream_radex_worker.py", ["--mode", "bogus"]),
        ("upstream_spec_worker.py", ["--bogus-flag"]),
        ("upstream_wave3d_worker.py", ["--mode", "bogus", "--toolkit", "trident-yt"]),
        ("upstream_dynamics_worker.py", []),
        ("upstream_rt_worker.py", ["bogus"]),
    ],
)
def test_workers_reject_unknown_cli_modes_with_structured_json(script_name: str, args: list[str]) -> None:
    proc = _run_cli(script_name, args, "")
    _assert_clean_json_error(proc, expect_rc=2)


def test_dynamics_rejects_unknown_command_with_structured_json() -> None:
    proc = _run_cli("upstream_dynamics_worker.py", ["bogus"], "{}")
    data = _assert_clean_json_error(proc, expect_rc=1)
    assert "Unknown command" in data["error"]


def test_rt_and_spec_preserve_stderr_prefixes_for_rust_callers() -> None:
    rt = _run_cli("upstream_rt_worker.py", ["run"], "{bad")
    _assert_clean_json_error(rt, expect_rc=1)
    assert rt.stderr.startswith("Validation error:")

    sp = _run_cli("upstream_spec_worker.py", ["--run-step"], "{bad")
    _assert_clean_json_error(sp, expect_rc=1)
    assert sp.stderr.startswith("JSONDecodeError:")

    sp_arr = _run_cli("upstream_spec_worker.py", ["--run-step"], "[]")
    _assert_clean_json_error(sp_arr, expect_rc=1)
    assert sp_arr.stderr.startswith("ValueError:")


def test_ppxf_missing_keys_and_non_finite_params_return_value_error(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("numpy")
    proc_missing = _run_cli("upstream_ppxf_worker.py", [], json.dumps({"wavelength_a": [4000.0] * 32}))
    # ppxf may or may not be installed in CLI subprocess; stdout must still be structured JSON without traceback.
    data = _assert_clean_json_error(proc_missing, expect_rc=1)
    if data["error_code"] == "ValueError":
        assert "Missing required field" in data["error"]

    mod = _load_module("upstream_ppxf_worker.py", "ppxf_hygiene")
    fake_ppxf = types.ModuleType("ppxf")
    fake_util = types.ModuleType("ppxf.ppxf_util")
    fake_solver_mod = types.ModuleType("ppxf.ppxf")
    fake_solver_mod.ppxf = lambda *a, **kw: None  # type: ignore[attr-defined]
    fake_ppxf.ppxf_util = fake_util  # type: ignore[attr-defined]
    fake_ppxf.ppxf = fake_solver_mod  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "ppxf", fake_ppxf)
    monkeypatch.setitem(sys.modules, "ppxf.ppxf_util", fake_util)
    monkeypatch.setitem(sys.modules, "ppxf.ppxf", fake_solver_mod)

    with pytest.raises(ValueError, match="Missing required field"):
        mod.run_upstream_ppxf({"wavelength_a": [4000.0] * 32})

    with pytest.raises(ValueError, match="velscale_kms must be finite"):
        mod.run_upstream_ppxf(
            {
                "wavelength_a": [4000.0 + i for i in range(32)],
                "flux": [1.0] * 32,
                "flux_err": [0.1] * 32,
                "velscale_kms": float("nan"),
            }
        )

    with pytest.raises(ValueError, match="finite values"):
        mod.run_upstream_ppxf(
            {
                "wavelength_a": [4000.0 + i for i in range(32)],
                "flux": [float("inf")] * 32,
                "flux_err": [0.1] * 32,
            }
        )


def test_ppxf_bad_json_maps_to_value_error_code() -> None:
    proc = _run_cli("upstream_ppxf_worker.py", [], "{bad json")
    data = _assert_clean_json_error(proc, expect_rc=1)
    assert data["error_code"] == "ValueError"


def test_emcee_dynesty_rejects_unknown_mode_and_bad_data_keys() -> None:
    pytest.importorskip("numpy")
    mod = _load_module("upstream_emcee_dynesty_worker.py", "emcee_dynesty_hygiene")
    good_data = [
        {"x": 0.1, "y": 1.0, "y_err": 0.1},
        {"x": 0.2, "y": 1.1, "y_err": 0.1},
        {"x": 0.3, "y": 1.2, "y_err": 0.1},
    ]
    good_params = [{"name": f"p{i}", "median": 1.0} for i in range(3)]

    bad_sampler = mod.run_upstream_sampler(
        {"sampler": "bogus", "model": "exoplanet_rv", "data": good_data, "parameters": good_params}
    )
    assert bad_sampler["ok"] is False and "Unsupported sampler" in bad_sampler["error"]

    bad_model = mod.run_upstream_sampler(
        {"sampler": "emcee", "model": "bogus_model", "data": good_data, "parameters": good_params}
    )
    assert bad_model["ok"] is False and "Unsupported model" in bad_model["error"]

    missing_key = mod.run_upstream_sampler(
        {"sampler": "emcee", "model": "exoplanet_rv", "data": [{"x": 0.1}] * 3, "parameters": good_params}
    )
    assert missing_key["ok"] is False and "must contain" in missing_key["error"]

    nan_data = mod.run_upstream_sampler(
        {
            "sampler": "emcee",
            "model": "exoplanet_rv",
            "data": [{"x": float("nan"), "y": 1.0}] * 3,
            "parameters": good_params,
        }
    )
    assert nan_data["ok"] is False and "finite" in nan_data["error"]


def test_dsps_eazy_pianistpy_reject_non_finite_numeric_params() -> None:
    dsps_mod = _load_module("upstream_dsps_worker.py", "dsps_hygiene")
    out_dsps = dsps_mod.run_upstream_dsps({"redshift": float("nan")})
    assert out_dsps["ok"] is False and "finite" in out_dsps["error"]

    eazy_mod = _load_module("upstream_eazy_sextractor_worker.py", "eazy_hygiene")
    out_eazy = eazy_mod.run_upstream_sep({"detect_thresh_sigma": float("inf")})
    assert out_eazy["ok"] is False and "finite" in out_eazy["error"]

    pianist_mod = _load_module("upstream_pianistpy_worker.py", "pianist_hygiene")
    fake_pp = types.ModuleType("pianistpy")
    prev = sys.modules.get("pianistpy")
    sys.modules["pianistpy"] = fake_pp
    try:
        out_pp = pianist_mod.run_upstream_pianistpy({"beta_0": float("nan")})
        assert out_pp["ok"] is False and "finite" in out_pp["error"]
    finally:
        if prev is None:
            sys.modules.pop("pianistpy", None)
        else:
            sys.modules["pianistpy"] = prev


def test_phoebe_missing_keys_and_non_finite_phases_return_clean_error(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("numpy")
    mod = _load_module("upstream_phoebe_worker.py", "phoebe_hygiene")
    monkeypatch.setitem(sys.modules, "phoebe", types.ModuleType("phoebe"))

    with pytest.raises(ValueError, match="missing required"):
        mod.run_upstream_phoebe({"config": {}})

    with pytest.raises(ValueError, match="finite"):
        mod.run_upstream_phoebe({"config": {}, "roche": {}, "derived": {}, "phases": [0.0, float("nan"), 0.5]})


def test_radex_parse_upload_rejects_bad_base64_and_scalar_json() -> None:
    mod = _load_module("upstream_radex_worker.py", "radex_hygiene")
    with pytest.raises(ValueError):
        mod.parse_upload({"filename": "sled.csv", "content_base64": "%%%not-base64%%%"})

    b64_scalar = base64.b64encode(b"42").decode("ascii")
    with pytest.raises(ValueError, match="JSON upload"):
        mod.parse_upload({"filename": "sled.json", "content_base64": b64_scalar})

    b64_nan = base64.b64encode(b'{"observed_sled": [{"j_upper": 1, "flux_cgs": NaN}]}').decode("ascii")
    with pytest.raises(ValueError, match="Non-finite JSON constant"):
        mod.parse_upload({"filename": "sled.json", "content_base64": b64_nan})


def test_mcmc_sim_inspect_rejects_non_finite_max_rows(tmp_path: Path) -> None:
    dummy = tmp_path / "data.csv"
    dummy.write_text("a,b\n1,2\n", encoding="utf-8")
    proc = _run_cli(
        "upstream_mcmc_sim_worker.py",
        ["--mode", "inspect", "--toolkit", "swift"],
        json.dumps({"file_path": str(dummy), "max_rows": "not-an-int"}),
    )
    data = _assert_clean_json_error(proc, expect_rc=2)
    assert "max_rows" in data["error"]


def test_mesa_worker_rejects_bad_json_and_non_object_with_stub(tmp_path: Path) -> None:
    import os

    stub = tmp_path / "mesa_reader.py"
    stub.write_text("class MesaData:\n    pass\n", encoding="utf-8")
    env = dict(os.environ)
    env["PYTHONPATH"] = str(tmp_path)
    for bad in ("{bad", "[1, 2]", '{"content": NaN}'):
        proc = subprocess.run(
            [sys.executable, str(SCRIPTS_DIR / "upstream_mesa_worker.py")],
            input=bad,
            text=True,
            capture_output=True,
            env=env,
            timeout=600,
            check=False,
        )
        _assert_clean_json_error(proc, expect_rc=1)
        assert "Invalid JSON" in proc.stderr


def test_lenstronomy_load_data_rejects_non_object_json_entry() -> None:
    mod = _load_module("upstream_lenstronomy_worker.py", "lenstronomy_hygiene")
    b64 = base64.b64encode(json.dumps({"images": ["not-an-object"]}).encode("utf-8")).decode("ascii")
    with pytest.raises(ValueError, match="JSON object"):
        mod.load_observed_data({"filename": "obs.json", "content_base64": b64})
