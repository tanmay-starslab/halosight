"""Offline edge-case and hardening unit tests for _hdf5_common, cgs_backends_probe, and cgs_upstream_inspect."""

from __future__ import annotations

import array
import importlib.util
import json
import os
import subprocess
import sys
import types
from pathlib import Path
from typing import Any

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load(name: str) -> Any:
    mod_name = f"{name}_r8_t9w6_e"
    spec = importlib.util.spec_from_file_location(mod_name, SCRIPTS_DIR / f"{name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


# ---------------------------------------------------------------------------
# scripts/_hdf5_common.py
# ---------------------------------------------------------------------------


class _BrokenContainsAttrs:
    def __contains__(self, _key: object) -> bool:
        raise OSError("corrupt HDF5 attribute table")

    def __getitem__(self, _key: object) -> Any:
        raise OSError("corrupt HDF5 attribute table")


class _BrokenGetItemAttrs:
    def __contains__(self, key: object) -> bool:
        return key == "Broken"

    def __getitem__(self, _key: object) -> Any:
        raise RuntimeError("HDF5 read failure")


class _NonCallableItem:
    item = "not-callable"

    def __str__(self) -> str:
        return "scalar-fallback"


class _BrokenItemProperty:
    @property
    def item(self) -> Any:
        raise RuntimeError("broken item property")

    def __str__(self) -> str:
        return "recovered"


class _SelfToList:
    def tolist(self) -> Any:
        return self


class _BrokenToList:
    def tolist(self) -> Any:
        raise ValueError("corrupt buffer")


class _SelfItem:
    def item(self) -> Any:
        return self


class _BrokenItem:
    def item(self) -> Any:
        raise RuntimeError("bad scalar")


class _BrokenToListProperty:
    @property
    def tolist(self) -> Any:
        raise RuntimeError("bad descriptor")


class _FakeScalarBytes:
    def item(self) -> bytes:
        return b"TNG100\xff"


class _FakeArray:
    def __init__(self, values: list[Any]) -> None:
        self._values = values

    def ravel(self) -> list[Any]:
        return list(self._values)

    def tolist(self) -> list[Any]:
        return list(self._values)


def test_hdf5_common_decode_and_corrupt_attrs_edges() -> None:
    common = _load("_hdf5_common")

    assert common._attr_str(b"ok\xff") == "ok"
    assert common._attr_str(bytearray(b"abc")) == "abc"
    assert common._attr_str(_FakeScalarBytes()) == "TNG100"
    assert common._attr_str({"Name": _FakeScalarBytes()}, "Name", "d") == "TNG100\ufffd"
    assert common._attr_str(_NonCallableItem()) == "scalar-fallback"
    assert common._attr_str(_BrokenItemProperty()) == "recovered"

    # Raising __contains__ / __getitem__ or string container must return default
    assert common._attr_str(_BrokenContainsAttrs(), "Name", "fallback") == "fallback"
    assert common._attr_str(_BrokenGetItemAttrs(), "Broken", "fallback") == "fallback"
    assert common._attr_str("abc", "a", "fallback") == "fallback"
    assert common._attr_str(b"abc", "a", "fallback") == "fallback"

    assert common._attr_float(_BrokenContainsAttrs(), "Z", 0.5) == 0.5
    assert common._attr_float(_BrokenGetItemAttrs(), "Broken", 0.5) == 0.5
    assert common._attr_float("123", "1", 0.5) == 0.5
    assert common._attr_float(b"123", "1", 0.5) == 0.5


def test_hdf5_common_float_parsing_edges() -> None:
    common = _load("_hdf5_common")

    assert common._attr_float({0: 42.0}, 9.0) == 9.0
    assert common._attr_float({1.0}, 9.0) == 9.0
    assert common._attr_float(frozenset({2.0}), 9.0) == 9.0
    assert common._attr_float(memoryview(b"1.5"), 9.0) == 1.5
    assert common._attr_float(memoryview(b"xyz"), 9.0) == 9.0
    assert common._attr_float(memoryview(array.array("d", [1.5])), 9.0) == 1.5
    assert common._attr_float(memoryview(array.array("d", [])), 9.0) == 9.0
    assert common._attr_float(_FakeArray([]), 1.25) == 1.25
    assert common._attr_float(_FakeArray([b" 2.5 "]), 0.0) == 2.5
    assert common._attr_float(_FakeArray([float("nan")]), 0.7) == 0.7
    assert common._attr_float(True, 0.0) == 1.0  # preserve HDF5 bool flag contract
    assert common._attr_float(False, 1.0) == 0.0
    assert common._attr_float(1 + 2j, 3.0) == 3.0
    assert common._attr_float("inf", 3.0) == 3.0
    assert common._attr_float("-inf", 3.0) == 3.0
    assert common._attr_float("nan", 3.0) == 3.0
    assert common._attr_float("not-a-float", 3.0) == 3.0
    assert common._attr_float([], 3.0) == 3.0
    assert common._attr_float((), 3.0) == 3.0
    assert common._attr_float({"A": "  3.25 "}, "A", 0.0) == 3.25
    assert common._attr_float({"A": 3.25}, "Missing", None) is None


def test_hdf5_common_sanitize_json_cycles_depth_and_broken_adapters() -> None:
    common = _load("_hdf5_common")

    # Self-referential dict and list must not trigger RecursionError
    cyclic_dict: dict[str, Any] = {"ok": 1}
    cyclic_dict["self"] = cyclic_dict
    assert common._sanitize_json(cyclic_dict) == {"ok": 1, "self": None}

    cyclic_list: list[Any] = [1]
    cyclic_list.append(cyclic_list)
    assert common._sanitize_json(cyclic_list) == [1, None]

    # Shared non-cyclic references must still serialize in full
    shared = [1.0, float("nan")]
    assert common._sanitize_json([shared, shared]) == [[1.0, None], [1.0, None]]

    # Deeply nested containers collapse cleanly at depth cap
    deep: Any = 42
    for _ in range(80):
        deep = [deep]
    encoded = json.dumps(common._sanitize_json(deep), allow_nan=False)
    assert "null" in encoded

    # Broken/self-returning tolist/item adapters collapse cleanly to None
    payload = {
        "self_tolist": _SelfToList(),
        "broken_tolist": _BrokenToList(),
        "broken_tolist_prop": _BrokenToListProperty(),
        "self_item": _SelfItem(),
        "broken_item": _BrokenItem(),
        "arr": _FakeArray([1.0, float("inf"), b"hi\xff"]),
    }
    sanitized = common._sanitize_json(payload)
    assert sanitized == {
        "self_tolist": None,
        "broken_tolist": None,
        "broken_tolist_prop": None,
        "self_item": None,
        "broken_item": None,
        "arr": [1.0, None, "hi\ufffd"],
    }
    assert json.loads(json.dumps(sanitized, allow_nan=False)) == sanitized


# ---------------------------------------------------------------------------
# scripts/cgs_backends_probe.py
# ---------------------------------------------------------------------------


def test_backends_probe_env_info_trailing_slashes_and_empty_executable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe = _load("cgs_backends_probe")

    monkeypatch.delenv("MAMBA_ROOT_PREFIX", raising=False)
    monkeypatch.delenv("CONDA_DEFAULT_ENV", raising=False)
    monkeypatch.delenv("VIRTUAL_ENV", raising=False)
    monkeypatch.setenv("CONDA_PREFIX", "/opt/conda/envs/astro///")
    monkeypatch.setattr(sys, "prefix", "/opt/conda/envs/astro/")
    monkeypatch.setattr(sys, "base_prefix", "/usr")
    monkeypatch.setattr(sys, "executable", "")

    assert probe.detect_env_info() == ("conda", "astro")

    monkeypatch.setenv("MAMBA_ROOT_PREFIX", "/opt/mamba/")
    assert probe.detect_env_info() == ("mamba", "astro")

    # Empty CONDA_PREFIX/CONDA_DEFAULT_ENV/sys.prefix must fall back to "mamba" rather than "."
    monkeypatch.setenv("CONDA_PREFIX", "")
    monkeypatch.setattr(sys, "prefix", "")
    assert probe.detect_env_info() == ("mamba", "mamba")

    monkeypatch.delenv("MAMBA_ROOT_PREFIX", raising=False)
    monkeypatch.delenv("CONDA_PREFIX", raising=False)
    venv_dir = tmp_path / "my-venv"
    monkeypatch.setenv("VIRTUAL_ENV", f"{venv_dir}/")
    monkeypatch.setattr(sys, "prefix", f"{venv_dir}/")
    assert probe.detect_env_info() == ("venv", "my-venv")

    # Empty VIRTUAL_ENV/sys.prefix with differing sys.base_prefix falls back to "venv"
    monkeypatch.setenv("VIRTUAL_ENV", "")
    monkeypatch.setattr(sys, "prefix", "")
    monkeypatch.setattr(sys, "base_prefix", "/usr")
    assert probe.detect_env_info() == ("venv", "venv")

    monkeypatch.delenv("VIRTUAL_ENV", raising=False)
    monkeypatch.setattr(sys, "prefix", "/usr")
    monkeypatch.setattr(sys, "base_prefix", "/usr")
    monkeypatch.setattr(sys, "executable", None)
    assert probe.detect_env_info() == ("system", None)


def test_backends_probe_lookup_dist_version_skips_blank_and_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = _load("cgs_backends_probe")
    spec = probe.BackendSpec(
        id="fake",
        toolkit_id="fake",
        name="Fake",
        category="Test",
        import_name="fake_mod",
        pip_package="fake-pkg",
        install_cmd="pip install fake-pkg",
        upgrade_cmd="pip install -U fake-pkg",
        mamba_cmd="mamba install fake-pkg",
        dist_names=("blank-dist", "broken-dist", "good-dist"),
    )

    def fake_version(name: str) -> str:
        if name == "blank-dist":
            return "   \t  "
        if name == "broken-dist":
            raise RuntimeError("corrupt dist-info")
        if name == "good-dist":
            return "  1.2.3.4." + "9" * 60
        raise probe.importlib_metadata.PackageNotFoundError(name)

    monkeypatch.setattr(probe.importlib_metadata, "version", fake_version)
    ver = probe._lookup_dist_version(spec)
    assert ver is not None
    assert len(ver) == 48
    assert ver.startswith("1.2.3.4.")


def test_backends_probe_subprocess_timeout_non_utf8_and_nul_safety(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = _load("cgs_backends_probe")

    assert probe._is_executable_file("") is False
    assert probe._is_executable_file("/bin/sh\x00evil") is False
    assert probe._probe_binary_version("") is None
    assert probe._probe_binary_version("/bin/sh\x00evil") is None
    assert probe._probe_binary_banner("/bin/sh\x00evil") == ""
    assert probe._safe_which("sh\x00evil") is None

    def timeout_run(*_args: Any, **_kwargs: Any) -> Any:
        raise subprocess.TimeoutExpired(cmd="fake", timeout=0.75)

    monkeypatch.setattr(probe.subprocess, "run", timeout_run)
    assert probe._probe_binary_version("/fake/bin") is None
    assert probe._probe_binary_banner("/fake/bin") == ""

    def non_utf8_run(*_args: Any, **kwargs: Any) -> Any:
        assert kwargs.get("encoding") == "utf-8"
        assert kwargs.get("errors") == "replace"
        return types.SimpleNamespace(stdout=None, stderr="Tool 4.5.6 \ufffd banner")

    monkeypatch.setattr(probe.subprocess, "run", non_utf8_run)
    assert probe._probe_binary_version("/fake/bin") == "4.5.6"
    assert "4.5.6" in probe._probe_binary_banner("/fake/bin")


def test_backends_probe_resolve_binary_rejects_nul_and_traversal_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    probe = _load("cgs_backends_probe")
    which_calls: list[str] = []

    def tracking_which(name: str) -> str | None:
        which_calls.append(name)
        return None

    monkeypatch.setattr(probe.shutil, "which", tracking_which)

    spec = probe.BackendSpec(
        id="testbin",
        toolkit_id="testbin",
        name="TestBin",
        category="Test",
        import_name="testbin",
        pip_package="testbin",
        install_cmd="none",
        upgrade_cmd="none",
        mamba_cmd="none",
        kind="binary",
        binary_names=("", ".", "..", "../evil", "a/b", "bad\x00name", "valid_bin"),
        env_var="TESTBIN_EXE",
        env_bin_dirs=("TESTBIN_HOME",),
    )

    monkeypatch.setattr(
        probe.os,
        "environ",
        {"TESTBIN_EXE": "bad\x00path", "TESTBIN_HOME": str(tmp_path)},
    )
    assert probe._resolve_binary_executable(spec) == (None, None)
    assert which_calls == ["valid_bin"]

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    valid_bin = bin_dir / "valid_bin"
    valid_bin.write_text("#!/bin/sh\necho 'TestBin 2.3.4'\n", encoding="utf-8")
    valid_bin.chmod(0o755)
    monkeypatch.setattr(probe.os, "environ", {"TESTBIN_HOME": str(tmp_path)})
    monkeypatch.setattr(
        probe.subprocess,
        "run",
        lambda *_a, **_k: types.SimpleNamespace(stdout="TestBin 2.3.4\n", stderr=""),
    )
    assert probe._resolve_binary_executable(spec) == (str(valid_bin), "2.3.4")


def test_backends_probe_whitespace_filter_and_clock_clamp(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = _load("cgs_backends_probe")
    monkeypatch.setattr(probe, "probe_spec", lambda s: {"id": s.id, "installed": False})
    ticks = iter([10.0, 9.5, 1.0, 1.0])
    monkeypatch.setattr(probe.time, "monotonic", lambda: next(ticks))

    res = probe.probe_all(package_filter="   ")
    assert res["ok"] is True
    assert res["total_packages"] == len(probe.BACKEND_CATALOG)
    assert res["probe_duration_ms"] == 0

    missing = probe.probe_all(package_filter="definitely-not-a-real-backend")
    assert missing["total_packages"] == 0
    assert missing["installed_packages"] == 0
    assert missing["packages"] == []


# ---------------------------------------------------------------------------
# scripts/cgs_upstream_inspect.py
# ---------------------------------------------------------------------------


def test_upstream_inspect_redact_secrets_and_error_output(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    cui = _load("cgs_upstream_inspect")

    sample = (
        "Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig "
        "ghp_1234567890abcdefghijklmnopqrstuv "
        "sk-1234567890abcdefghijklmnop "
        "https://alice:hunter2@example.com/api "
        'api_key="my secret key" token=tok123 password=pw99 '
        "secret='unclosed_single_secret\n"
        'passwd="unclosed_double_secret'
    )
    redacted = cui._redact_secrets(sample)
    for leaked in (
        "eyJhbGciOiJIUzI1NiJ9",
        "ghp_1234567890abcdefghijklmnopqrstuv",
        "sk-1234567890abcdefghijklmnop",
        "hunter2",
        "my secret key",
        "tok123",
        "pw99",
        "unclosed_single_secret",
        "unclosed_double_secret",
    ):
        assert leaked not in redacted
    assert "[REDACTED]" in redacted

    # Normal diagnostic messages remain intact
    normal = "ModuleNotFoundError: No module named 'secret' (token_count=3)"
    assert cui._redact_secrets(normal) == normal

    # Secrets inside raised upstream exceptions are redacted from stderr JSON
    fake_mod = types.ModuleType("yt")

    def boom() -> None:
        raise RuntimeError("auth failed: Bearer super_secret_token_999 token=raw_tok_abc")

    fake_mod.boom = boom  # type: ignore[attr-defined]
    monkeypatch.setattr(cui.importlib.util, "find_spec", lambda name: object() if name == "yt" else None)
    monkeypatch.setattr(cui.importlib, "import_module", lambda _name: fake_mod)

    rc = cui.main(["--mode", "run", "--module", "yt", "--method", "boom"])
    assert rc == 1
    captured = capsys.readouterr()
    err = json.loads(captured.err.strip().splitlines()[-1])
    assert err["ok"] is False
    assert err["code"] == "execution_error"
    assert "super_secret_token_999" not in err["error"]
    assert "raw_tok_abc" not in err["error"]
    assert "super_secret_token_999" not in err["traceback"]
    assert "raw_tok_abc" not in err["traceback"]


def test_upstream_inspect_validation_and_corrupt_metadata_edges(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cui = _load("cgs_upstream_inspect")

    # Rejects trailing newline / invalid max_symbols / bool max_symbols
    assert cui._IDENT_RE.match("valid_name\n") is None
    with pytest.raises(cui.ValidationError):
        cui.inspect_upstream("yt", max_symbols=True)  # type: ignore[arg-type]
    with pytest.raises(cui.ValidationError):
        cui.inspect_upstream("yt", max_symbols="10")  # type: ignore[arg-type]

    # find_spec raising ValueError behaves as uninstalled
    monkeypatch.setattr(
        cui.importlib.util,
        "find_spec",
        lambda _name: (_ for _ in ()).throw(ValueError("broken __spec__")),
    )
    info = cui.inspect_upstream("yt")
    assert info["ok"] is True
    assert info["installed"] is False

    # Blank distribution version falls back to module __version__
    fake_mod = types.ModuleType("rebound")
    fake_mod.__version__ = "4.1.0"
    monkeypatch.setattr(cui.importlib.metadata, "version", lambda _name: "   ")
    assert cui._resolve_version("rebound", fake_mod) == "4.1.0"

    # Broken __repr__ does not crash _to_json_safe
    class _BrokenRepr:
        def __repr__(self) -> str:
            raise RuntimeError("repr exploded")

    assert cui._to_json_safe(_BrokenRepr()) == "<unrepresentable _BrokenRepr>"
    deep: Any = _BrokenRepr()
    for _ in range(8):
        deep = [deep]
    assert json.loads(json.dumps(cui._to_json_safe(deep), allow_nan=False))

    # Broken descriptor / signature inside _collect_public_symbols does not abort
    class _Quirky:
        __doc__ = property(lambda _self: (_ for _ in ()).throw(RuntimeError("no doc")))

        def __call__(self) -> int:
            return 1

    fake_target = types.SimpleNamespace(good=lambda: 1, quirky=_Quirky())
    symbols = cui._collect_public_symbols(fake_target, max_symbols=10)
    names = {s["name"] for s in symbols}
    assert {"good", "quirky"} <= names


def test_upstream_inspect_path_confinement_backslash_tilde_and_symlink_loop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cui = _load("cgs_upstream_inspect")
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    out_dir = tmp_path / "out"
    out_dir.mkdir()

    # Backslash traversal rejected for both input and output path keys on Linux
    with pytest.raises(cui.ValidationError) as exc_out:
        cui._confine_kwarg_value("output_file", r"sub\..\..\escape.fits", [allowed.resolve()], out_dir)
    assert exc_out.value.code == "path_not_confined"

    with pytest.raises(cui.ValidationError) as exc_in:
        cui._confine_kwarg_value("input_file", r"sub\..\..\secret.h5", [allowed.resolve()], out_dir)
    assert exc_in.value.code == "path_not_confined"

    with pytest.raises(cui.ValidationError) as exc_trailing_bs:
        cui._confine_kwarg_value("note", r"a\..", [allowed.resolve()], out_dir)
    assert exc_trailing_bs.value.code == "path_not_confined"

    # Tuple values are traversed recursively just like lists
    with pytest.raises(cui.ValidationError) as exc_tup:
        cui._confine_kwarg_value("output_file", ("ok.fits", "/etc/passwd"), [allowed.resolve()], out_dir)
    assert exc_tup.value.code == "path_not_confined"

    # ~user/... treated as path and confined, while numeric "~10 kpc" is left untouched
    assert cui._confine_kwarg_value("note", "~10 kpc", [allowed.resolve()], out_dir) == "~10 kpc"
    with pytest.raises(cui.ValidationError) as exc_tilde:
        cui._confine_kwarg_value("note", "~root/.ssh/id_rsa", [allowed.resolve()], out_dir)
    assert exc_tilde.value.code == "path_not_confined"

    # Symlink loop raises ValidationError(path_not_confined) instead of RuntimeError
    # (mock non-strict Path.resolve failure on loop_a so Python 3.14+ is also deterministic)
    loop_a = out_dir / "loop_a"
    loop_b = out_dir / "loop_b"
    loop_a.symlink_to(loop_b)
    loop_b.symlink_to(loop_a)
    orig_resolve = Path.resolve

    def failing_loop_resolve(self: Path, strict: bool = False) -> Path:
        if self.name == "loop_a":
            raise RuntimeError("Symlink loop")
        return orig_resolve(self, strict=strict)

    with pytest.raises(cui.ValidationError) as exc_loop_in:
        cui._confine_kwarg_value("input_file", str(loop_a), [out_dir.resolve()], out_dir)
    assert exc_loop_in.value.code == "path_not_confined"

    # Symlink escaping output_dir rejected
    outside = tmp_path / "outside.fits"
    outside.write_text("secret", encoding="utf-8")
    escape_link = out_dir / "escape.fits"
    escape_link.symlink_to(outside)
    with pytest.raises(cui.ValidationError) as exc_sym:
        cui._confine_kwarg_value("output_file", "escape.fits", [allowed.resolve()], out_dir)
    assert exc_sym.value.code == "path_not_confined"

    with monkeypatch.context() as mp:
        mp.setattr(Path, "resolve", failing_loop_resolve)

        with pytest.raises(cui.ValidationError) as exc_loop:
            cui._confine_kwarg_value("output_file", "loop_a", [allowed.resolve()], out_dir)
        assert exc_loop.value.code == "path_not_confined"

        # Resolution failure in CGS_ALLOWED_ROOTS is skipped when another valid root exists
        mp.setenv("CGS_ALLOWED_ROOTS", f"{loop_a}{os.pathsep}{allowed}")
        assert cui._parse_allowed_roots() == [allowed.resolve()]

        # Sole unresolvable entry in CGS_ALLOWED_ROOTS fails closed
        mp.setenv("CGS_ALLOWED_ROOTS", str(loop_a))
        with pytest.raises(cui.ValidationError) as exc_roots:
            cui._parse_allowed_roots()
        assert exc_roots.value.code == "path_not_confined"

    monkeypatch.setenv("CGS_ALLOWED_ROOTS", os.pathsep)
    with pytest.raises(cui.ValidationError) as exc_sep:
        cui._parse_allowed_roots()
    assert exc_sep.value.code == "path_not_confined"


def test_upstream_inspect_run_invalid_json_output_dir_and_env_restore(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cui = _load("cgs_upstream_inspect")

    for bad_json in ("{broken", "[]", "123", "[" * 1500 + "]" * 1500, 123):
        with pytest.raises(cui.ValidationError):
            cui.run_upstream("yt", "load", bad_json)  # type: ignore[arg-type]

    with pytest.raises(cui.ValidationError) as exc_out:
        cui.run_upstream("yt", "load", "{}", output_dir=str(tmp_path / "bad\x00dir"))
    assert exc_out.value.code == "path_not_confined"

    fake_mod = types.ModuleType("yt")
    fake_mod.__version__ = "4.4.0"
    seen_env: dict[str, str | None] = {}

    def run_fn(ds: str) -> dict[str, Any]:
        seen_env["ds"] = os.environ.get("CGS_DATASET_PATH")
        seen_env["out"] = os.environ.get("CGS_OUTPUT_DIR")
        return {"ds": ds}

    fake_mod.run_fn = run_fn  # type: ignore[attr-defined]
    monkeypatch.setattr(cui.importlib.util, "find_spec", lambda name: object() if name == "yt" else None)
    monkeypatch.setattr(cui.importlib, "import_module", lambda _name: fake_mod)

    monkeypatch.setenv("CGS_DATASET_PATH", "prev_ds")
    monkeypatch.delenv("CGS_OUTPUT_DIR", raising=False)
    ds_file = tmp_path / "snap.h5"
    ds_file.write_bytes(b"h5")
    out_dir = tmp_path / "job_out"
    cwd_before = Path.cwd()

    res = cui.run_upstream("yt", "run_fn", "{}", dataset_path=str(ds_file), output_dir=str(out_dir))
    assert res["ok"] is True
    assert res["result"]["ds"] == str(ds_file)
    assert seen_env == {"ds": str(ds_file), "out": str(out_dir.resolve())}
    assert os.environ.get("CGS_DATASET_PATH") == "prev_ds"
    assert "CGS_OUTPUT_DIR" not in os.environ
    assert Path.cwd() == cwd_before

    # Empty or whitespace-only output_dir must be treated as None (no cwd artifact/mkdir)
    caller_cwd = tmp_path / "caller_cwd"
    caller_cwd.mkdir()
    monkeypatch.chdir(caller_cwd)
    for empty_out in ("", "   "):
        seen_env.clear()
        res_empty = cui.run_upstream(
            "yt", "run_fn", "{}", dataset_path=str(ds_file), output_dir=empty_out
        )
        assert res_empty["ok"] is True
        assert res_empty.get("result_artifact") is None
        assert seen_env["out"] is None
        assert list(caller_cwd.iterdir()) == []
    monkeypatch.chdir(cwd_before)


def test_upstream_inspect_run_large_result_with_broken_repr_truncates_safely(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cui = _load("cgs_upstream_inspect")

    class _HugeBrokenRepr:
        def tolist(self) -> dict[str, str]:
            return {"blob": "x" * (cui.MAX_RESULT_JSON_BYTES + 2048)}

        def __repr__(self) -> str:
            raise RuntimeError("cannot repr huge object")

    fake_mod = types.ModuleType("yt")
    fake_mod.big = lambda: _HugeBrokenRepr()  # type: ignore[attr-defined]
    monkeypatch.setattr(cui.importlib.util, "find_spec", lambda name: object() if name == "yt" else None)
    monkeypatch.setattr(cui.importlib, "import_module", lambda _name: fake_mod)

    out_dir = tmp_path / "big_out"
    res = cui.run_upstream("yt", "big", "{}", output_dir=str(out_dir))
    assert res["ok"] is True
    assert res["result_truncated"] is True
    assert res["result"] == "<unrepresentable _HugeBrokenRepr>"
    saved = json.loads(Path(res["result_artifact"]).read_text(encoding="utf-8"))
    assert saved["result_truncated"] is True
    assert saved["result"] == "<unrepresentable _HugeBrokenRepr>"
