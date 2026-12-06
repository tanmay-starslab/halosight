"""Tests for scripts/cgs_upstream_inspect.py (Phase A2)."""

from __future__ import annotations

import json
import re
import subprocess
import sys
import types
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "cgs_upstream_inspect.py"
RUST_RUNNER_PATH = REPO_ROOT / "crates" / "cgs-server" / "src" / "upstream_runner.rs"

sys.path.insert(0, str(REPO_ROOT / "scripts"))
import cgs_upstream_inspect as cui  # noqa: E402


def test_allowlist_covers_all_46_toolkits_and_matches_rust_server() -> None:
    toolkits = set(cui.UPSTREAM_MODULE_TO_TOOLKIT.values())
    assert len(toolkits) == 46

    rust_src = RUST_RUNNER_PATH.read_text(encoding="utf-8")
    m = re.search(
        r"pub const ALLOWED_UPSTREAM_MODULES:\s*&\[&str\]\s*=\s*&\[(.*?)\];",
        rust_src,
        re.DOTALL,
    )
    assert m is not None, "ALLOWED_UPSTREAM_MODULES not found in upstream_runner.rs"
    rust_modules = set(re.findall(r'"([^"]+)"', m.group(1)))
    assert rust_modules == set(cui.ALLOWED_UPSTREAM_MODULES)


@pytest.mark.parametrize(
    "bad_module",
    [
        "os",
        "sys",
        "subprocess",
        "shutil",
        "builtins",
        "importlib",
        "pathlib",
        "ctypes",
        "os.path",
        "trident; import os",
        "trident.__builtins__",
        "trident..sub",
        "",
        "-c",
    ],
)
def test_disallowed_modules_rejected(bad_module: str) -> None:
    with pytest.raises(cui.ValidationError):
        cui.validate_module_name(bad_module)


@pytest.mark.parametrize(
    "bad_symbol",
    [
        "__import__",
        "__builtins__",
        "foo.__globals__",
        "__class__.__subclasses__",
        "a;b",
        "foo()",
        "",
    ],
)
def test_disallowed_symbols_rejected(bad_symbol: str) -> None:
    with pytest.raises(cui.ValidationError):
        cui.validate_symbol_name(bad_symbol)


def test_inspect_mock_installed_allowlisted_package(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_mod = types.ModuleType("rebound")
    fake_mod.__version__ = "4.4.3"
    fake_mod.__doc__ = "Fake REBOUND N-body package for unit testing."

    def integrate(
        tmax: float,
        exact_finish_time: int = 1,
        save_archive: bool = False,
        bounds: tuple[float, float] = (0.0, float("inf")),
    ) -> dict:
        """Integrate the N-body simulation forward to tmax."""
        return {
            "tmax": tmax,
            "exact": exact_finish_time,
            "archive": save_archive,
            "bounds": bounds,
        }

    class Simulation:
        """Primary REBOUND Simulation container."""

        def add(self, m: float = 1.0, a: float = 1.0) -> None:
            """Add a particle."""

    fake_mod.integrate = integrate  # type: ignore[attr-defined]
    fake_mod.Simulation = Simulation  # type: ignore[attr-defined]

    monkeypatch.setattr(cui.importlib.util, "find_spec", lambda name: object() if name == "rebound" else None)
    monkeypatch.setattr(cui.importlib, "import_module", lambda name: fake_mod)

    # Module-level inspection lists public callables/classes
    mod_info = cui.inspect_upstream("rebound")
    assert mod_info["ok"] is True
    assert mod_info["installed"] is True
    assert mod_info["version"] == "4.4.3"
    assert mod_info["toolkit_id"] == "rebound"
    names = {s["name"] for s in mod_info["symbols"]}
    assert {"integrate", "Simulation"} <= names

    # Symbol-level inspection extracts signature + inferred input types
    fn_info = cui.inspect_upstream("rebound", symbol="integrate")
    assert fn_info["ok"] is True
    assert fn_info["kind"] == "function"
    assert "Integrate the N-body" in (fn_info["docstring"] or "")
    params = {p["name"]: p for p in fn_info["signature"]["parameters"]}
    assert params["tmax"]["required"] is True
    assert params["tmax"]["input_type"] == "number"
    assert params["exact_finish_time"]["required"] is False
    assert params["exact_finish_time"]["input_type"] == "integer"
    assert params["exact_finish_time"]["default_json"] == 1
    assert params["save_archive"]["input_type"] == "boolean"
    assert params["save_archive"]["default_json"] is False
    assert params["bounds"]["default_json"] == [0.0, None]
    json.dumps(fn_info, allow_nan=False)


def test_run_mode_executes_callable_and_writes_result_artifact(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    fake_mod = types.ModuleType("colossus")
    fake_mod.__version__ = "1.3.6"

    def compute_rvir(mass: float, z: float = 0.0, dataset_path: str | None = None) -> dict:
        return {"mass": mass, "z": z, "dataset_path": dataset_path}

    fake_mod.compute_rvir = compute_rvir  # type: ignore[attr-defined]
    monkeypatch.setattr(cui.importlib.util, "find_spec", lambda name: object() if name == "colossus" else None)
    monkeypatch.setattr(cui.importlib, "import_module", lambda name: fake_mod)

    out_dir = tmp_path / "job_out"
    ds_file = tmp_path / "halo.h5"
    ds_file.write_bytes(b"h5")

    res = cui.run_upstream(
        module="colossus",
        method="compute_rvir",
        kwargs_json=json.dumps({"mass": 1e12, "z": 0.5}),
        dataset_path=str(ds_file),
        output_dir=str(out_dir),
    )
    assert res["ok"] is True
    assert res["result"]["mass"] == 1e12
    assert res["result"]["z"] == 0.5
    assert res["result"]["dataset_path"] == str(ds_file)
    artifact = Path(res["result_artifact"])
    assert artifact.is_file()
    saved = json.loads(artifact.read_text(encoding="utf-8"))
    assert saved["result"]["mass"] == 1e12


def test_cli_subprocess_allowlist_and_rejection() -> None:
    ok_proc = subprocess.run(
        [sys.executable, str(SCRIPT_PATH), "--mode", "allowlist"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ok_proc.returncode == 0
    data = json.loads(ok_proc.stdout)
    assert data["ok"] is True
    assert data["toolkit_count"] == 46

    bad_proc = subprocess.run(
        [sys.executable, str(SCRIPT_PATH), "--mode", "inspect", "--module", "os", "--symbol", "system"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert bad_proc.returncode == 2
    err = json.loads(bad_proc.stderr)
    assert err["ok"] is False
    assert err["code"] == "disallowed_module"


def test_run_mode_confines_kwargs_input_and_output_paths(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    fake_mod = types.ModuleType("yt")
    fake_mod.__version__ = "4.3.0"
    fake_mod.load = lambda fn=None, output_file=None: {"fn": fn, "out": output_file}  # type: ignore[attr-defined]
    monkeypatch.setattr(cui.importlib.util, "find_spec", lambda name: object() if name == "yt" else None)
    monkeypatch.setattr(cui.importlib, "import_module", lambda name: fake_mod)

    allowed_dir = tmp_path / "allowed"
    allowed_dir.mkdir()
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    ok_file = allowed_dir / "snap.h5"
    ok_file.write_bytes(b"h5")
    secret_file = outside_dir / "secret.h5"
    secret_file.write_bytes(b"nope")
    out_dir = tmp_path / "job_out"

    monkeypatch.setenv("CGS_ALLOWED_ROOTS", str(allowed_dir))

    # Input path outside CGS_ALLOWED_ROOTS rejected
    with pytest.raises(cui.ValidationError) as exc_in:
        cui.run_upstream(
            module="yt",
            method="load",
            kwargs_json=json.dumps({"fn": str(secret_file)}),
            output_dir=str(out_dir),
        )
    assert exc_in.value.code == "path_not_confined"

    # Absolute output path rejected
    with pytest.raises(cui.ValidationError) as exc_out:
        cui.run_upstream(
            module="yt",
            method="load",
            kwargs_json=json.dumps({"fn": str(ok_file), "output_file": "/tmp/escape.fits"}),
            output_dir=str(out_dir),
        )
    assert exc_out.value.code == "path_not_confined"

    # Confined input path + relative output path succeeds
    res = cui.run_upstream(
        module="yt",
        method="load",
        kwargs_json=json.dumps({"fn": str(ok_file), "output_file": "spectrum.fits"}),
        output_dir=str(out_dir),
    )
    assert res["ok"] is True
    assert res["result"]["fn"] == str(ok_file.resolve())
    assert res["result"]["out"] == "spectrum.fits"


def test_r13_confine_kwarg_rejects_nonexistent_outside_root(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    allowed_dir = tmp_path / "allowed"
    allowed_dir.mkdir()
    monkeypatch.setenv("CGS_ALLOWED_ROOTS", str(allowed_dir))
    with pytest.raises(cui.ValidationError) as exc:
        cui._confine_kwarg_value(
            "custom_arg",
            "/etc/nonexistent_secret_r13_test",
            [allowed_dir.resolve()],
            None,
        )
    assert exc.value.code == "path_not_confined"


def test_r13_noisy_stdout_import_and_call_do_not_corrupt_json_stdout(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    fake_mod = types.ModuleType("yt")
    fake_mod.__version__ = "4.4.0"

    def noisy_fn(x: int = 1) -> dict[str, object]:
        print("NOISY_CALL_BANNER_STDOUT")
        return {"x": x, "nan_val": float("nan"), "inf_val": float("inf")}

    fake_mod.noisy_fn = noisy_fn  # type: ignore[attr-defined]

    def noisy_import(name: str) -> types.ModuleType:
        print("NOISY_IMPORT_BANNER_STDOUT")
        return fake_mod

    monkeypatch.setattr(cui.importlib.util, "find_spec", lambda name: object() if name == "yt" else None)
    monkeypatch.setattr(cui.importlib, "import_module", noisy_import)

    # --mode inspect must keep stdout strictly valid JSON
    rc_inspect = cui.main(["--mode", "inspect", "--module", "yt"])
    captured = capsys.readouterr()
    assert rc_inspect == 0
    parsed = json.loads(captured.out)
    assert parsed["ok"] is True
    assert "NOISY_IMPORT_BANNER_STDOUT" in captured.err

    # --mode run must redirect both import and callable stdout prints to stderr and sanitize NaN/Inf
    rc_run = cui.main(
        [
            "--mode",
            "run",
            "--module",
            "yt",
            "--method",
            "noisy_fn",
            "--kwargs-json",
            '{"x": 7}',
            "--output-dir",
            str(tmp_path / "out"),
        ]
    )
    captured_run = capsys.readouterr()
    assert rc_run == 0
    run_payload = json.loads(captured_run.out)
    assert run_payload["ok"] is True
    assert run_payload["result"] == {"x": 7, "nan_val": None, "inf_val": None}
    assert "NOISY_CALL_BANNER_STDOUT" in captured_run.err
    assert "[halosight] invoking" in captured_run.err
    assert "[halosight] invoking" not in captured_run.out


def test_r13_worker_nan_sanitization_and_rt_isolated_timeout(tmp_path: Path) -> None:
    import upstream_cosmo_igm_worker as cosmo_w
    import upstream_grizli_worker as grizli_w
    import upstream_mcmc_sim_worker as mcmc_w
    import upstream_rt_worker as rt_w

    for mod in (cosmo_w, grizli_w, mcmc_w):
        sanitized = mod._sanitize_json(
            {"a": float("nan"), "b": [1.0, float("inf"), float("-inf")], "c": "ok"}
        )
        encoded = json.dumps(sanitized, allow_nan=False)
        assert json.loads(encoded) == {"a": None, "b": [1.0, None, None], "c": "ok"}

    # Verify _run_isolated_subprocess returns None on timeout instead of raising TimeoutExpired
    res = rt_w._run_isolated_subprocess(
        [sys.executable, "-c", "import time; time.sleep(5)"],
        cwd=str(tmp_path),
        timeout=0.2,
    )
    assert res is None
