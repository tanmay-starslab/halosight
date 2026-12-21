"""Offline hardening tests for upload_hybrid_zoom_hf, verify_live_e2e, run_v080_smoke_suite, and generate_ac_paper_figures."""

from __future__ import annotations

import hashlib
import http.client
import io
import json
import math
import socket
import sys
import types
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent


def _import_targets() -> tuple[Any, Any, Any, Any]:
    scripts_str = str(SCRIPTS_DIR)
    if scripts_str not in sys.path:
        sys.path.insert(0, scripts_str)
    import generate_ac_paper_figures as gen
    import run_v080_smoke_suite as smoke
    import upload_hybrid_zoom_hf as uh
    import verify_live_e2e as verifier

    return uh, verifier, smoke, gen


@pytest.fixture(autouse=True)
def _block_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def _deny(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("network access is forbidden in offline unit tests")

    monkeypatch.setattr(socket, "create_connection", _deny)
    monkeypatch.setattr(socket, "socket", _deny)


class _FakeResponse:
    def __init__(
        self,
        body: bytes,
        *,
        status: int = 200,
        headers: dict[str, str] | None = None,
    ) -> None:
        self._body = body
        self.status = status
        self.headers = headers if headers is not None else {"Content-Type": "application/json"}

    def __enter__(self) -> "_FakeResponse":
        return self

    def __exit__(self, *_exc: Any) -> bool:
        return False

    def getcode(self) -> int | None:
        return self.status

    def read(self, n: int = -1) -> bytes:
        return self._body if n < 0 else self._body[:n]


class _FakeOpener:
    def __init__(self, handler: Any) -> None:
        self._handler = handler

    def open(self, req: urllib.request.Request, timeout: float = 0.0) -> Any:
        return self._handler(req, timeout)


def _make_native_pack(pack_dir: Path, n_cells: int = 1) -> None:
    pack_dir.mkdir(parents=True, exist_ok=True)
    gas = b"\x00" * (56 * n_cells)
    idx = b"CGSI" + b"\x00" * 44
    (pack_dir / "gas.cgsn").write_bytes(gas)
    (pack_dir / "gas.cgs-idx").write_bytes(idx)
    meta = {
        "schema": "cgs-native-pack/1",
        "n_cells": n_cells,
        "files": {
            "gas.cgsn": {"bytes": len(gas), "sha256": hashlib.sha256(gas).hexdigest()},
            "gas.cgs-idx": {"bytes": len(idx), "sha256": hashlib.sha256(idx).hexdigest()},
        },
    }
    (pack_dir / "pack.json").write_text(json.dumps(meta), encoding="utf-8")


def _minimal_bench_report() -> dict[str, Any]:
    return {
        "config": {
            "seed": 42,
            "grid_size": 32,
            "fov_kpc": 70.0,
            "grid_256_f32_mb": 64.0,
            "grid_256_u8_mb": 16.0,
        },
        "summary": {
            "max_moment_rel_err": 1.0e-14,
            "cgssplt1_max_f32_moment_rel_err": 1.0e-6,
        },
        "results": [
            {
                "n_particles": 500,
                "target_ratio": 1.0,
                "achieved_ratio": 1.0,
                "n_splats": 500,
                "build_time_ms": 1.25,
                "moments": {"mass_rel_err": 0.0, "com_rel_err": 1.0e-15, "cov_rel_err": 1.0e-14},
                "cgssplt1_moments": {"mass_rel_err": 0.0, "com_rel_err": 1.0e-6, "cov_rel_err": 1.0e-6},
                "projection_2d": {"rel_l2": 0.0, "psnr_db": None},
                "memory": {"splat_mb": 0.031, "vs_grid_256_f32_ratio": 2064.5},
            },
            {
                "n_particles": 500,
                "target_ratio": 4.0,
                "achieved_ratio": 4.0,
                "n_splats": 125,
                "build_time_ms": 0.9,
                "moments": {"mass_rel_err": 1.0e-15, "com_rel_err": 2.0e-15, "cov_rel_err": 5.0e-15},
                "cgssplt1_moments": {"mass_rel_err": 1.0e-15, "com_rel_err": 5.0e-7, "cov_rel_err": 8.0e-7},
                "projection_2d": {"rel_l2": 0.05, "psnr_db": 32.5},
                "memory": {"splat_mb": 0.008, "vs_grid_256_f32_ratio": 8000.0},
            },
        ],
    }


# ---------------------------------------------------------------------------
# 1. upload_hybrid_zoom_hf.py
# ---------------------------------------------------------------------------


def test_upload_hybrid_zoom_dreams_stays_private_and_token_redacted(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    uh, _verifier, _smoke, _gen = _import_targets()
    pack = tmp_path / "pack"
    _make_native_pack(pack, n_cells=1)

    with pytest.raises(SystemExit, match="DREAMS datasets must remain private"):
        uh.main([str(pack), "--repo", "tanmay-starslab/DREAMS-zoom-test", "--public", "--dry-run"])

    # Whitespace-padded and alternative HF env token names are redacted.
    monkeypatch.setenv("HF_TOKEN", "  tok_env_padded_9999  ")
    monkeypatch.setenv("HUGGINGFACE_TOKEN", "tok_hf_alt_7777")
    monkeypatch.setenv("HF_HUB_TOKEN", "tok_hub_alt_6666")
    msg = uh._redact_secrets("fail tok_env_padded_9999 tok_hf_alt_7777 tok_hub_alt_6666 hf_AbCdEfGh1234")
    for secret in ("tok_env_padded_9999", "tok_hf_alt_7777", "tok_hub_alt_6666", "hf_AbCdEfGh1234"):
        assert secret not in msg
    assert "***REDACTED***" in msg

    # Repo validation error redacts embedded secret tokens.
    with pytest.raises(ValueError) as exc_info:
        uh._validate_repo("tanmay-starslab/bad hf_SecretRepoToken1234")
    assert "hf_SecretRepoToken1234" not in str(exc_info.value)
    assert "hf_***REDACTED***" in str(exc_info.value)

    # Whitespace-only HF_TOKEN is normalized to None before constructing HfApi.
    seen: dict[str, Any] = {}
    fake_dc = types.ModuleType("dataset_conformance")
    fake_dc.require_registered_repo = lambda _repo, _skip: None
    monkeypatch.setitem(sys.modules, "dataset_conformance", fake_dc)

    class _FakeHfApi:
        def __init__(self, token: Any = None) -> None:
            seen["token"] = token

        def whoami(self) -> dict[str, str]:
            return {"name": "owner"}

        def create_repo(self, repo_id: str, *, repo_type: str, private: bool, exist_ok: bool) -> None:
            seen["create"] = (repo_id, repo_type, private, exist_ok)

        def upload_folder(
            self,
            *,
            folder_path: str,
            repo_id: str,
            repo_type: str,
            allow_patterns: list[str],
            commit_message: str,
        ) -> None:
            seen["upload"] = (folder_path, repo_id, repo_type, allow_patterns, commit_message)

    fake_hf = types.ModuleType("huggingface_hub")
    fake_hf.HfApi = _FakeHfApi
    monkeypatch.setitem(sys.modules, "huggingface_hub", fake_hf)
    monkeypatch.setenv("HF_TOKEN", "   \t  ")
    assert uh.main([str(pack), "--repo", "tanmay-starslab/dreams-private-test", "--skip-conformance"]) == 0
    assert seen["token"] is None
    assert seen["create"][2] is True
    assert seen["upload"][0] == str(pack.resolve())
    assert "logged in as owner" in capsys.readouterr().out


def test_upload_hybrid_zoom_pack_edge_cases(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    uh, _verifier, _smoke, _gen = _import_targets()
    pack = tmp_path / "pack"
    _make_native_pack(pack, n_cells=1)

    # bytes os.PathLike is rejected cleanly.
    class _BytesPath:
        def __fspath__(self) -> bytes:
            return b"bytes-pack"

    with pytest.raises(SystemExit, match="invalid pack directory"):
        uh.check_pack(_BytesPath())  # type: ignore[arg-type]

    # Symlink loop inside pack directory fails cleanly without RuntimeError traceback.
    loop_dir = tmp_path / "loop_pack"
    _make_native_pack(loop_dir, n_cells=1)
    (loop_dir / "gas.cgsn").unlink()
    (loop_dir / "gas.cgsn").symlink_to(loop_dir / "gas.cgsn")
    with pytest.raises(SystemExit, match="symlink"):
        uh.check_pack(str(loop_dir))

    # Oversized pack.json is rejected before reading into memory.
    with monkeypatch.context() as mp:
        mp.setattr(uh, "MAX_PACK_JSON_BYTES", 32)
        with pytest.raises(SystemExit, match="byte limit"):
            uh.check_pack(str(pack))

    # Unreadable gas.cgsn raises clean SystemExit.
    def _boom(_path: str) -> str:
        raise OSError("permission denied")

    with monkeypatch.context() as mp:
        mp.setattr(uh, "sha256", _boom)
        with pytest.raises(SystemExit, match="cannot read"):
            uh.check_pack(str(pack))

    # Huge n_cells fails fast with exact existing message.
    meta_huge = {"schema": "cgs-native-pack/1", "n_cells": 10**100}
    (pack / "pack.json").write_text(json.dumps(meta_huge), encoding="utf-8")
    with pytest.raises(SystemExit, match=r"56 \* n_cells"):
        uh.check_pack(str(pack))


# ---------------------------------------------------------------------------
# 2. verify_live_e2e.py
# ---------------------------------------------------------------------------


def test_verify_live_e2e_url_token_timeout_and_path_guards() -> None:
    _uh, verifier, _smoke, _gen = _import_targets()

    for bad_url in (
        "ftp://example.org",
        "file:///etc/passwd",
        "http://user:secretpass@127.0.0.1:8790",
        "http://127.0.0.1:8790/a/../b",
        "http://127.0.0.1:8790\r\nX-Inject: 1",
        "http://127.0.0.1:8790\\evil",
        "http://127.0.0.1:notaport",
    ):
        with pytest.raises(ValueError) as exc_info:
            verifier.validate_base_url(bad_url)
        assert "secretpass" not in str(exc_info.value)

    for bad_timeout in (True, False, None, "abc", 0, -1, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="timeout"):
            verifier.validate_timeout(bad_timeout)

    for bad_token in (123, "bad\r\ntok", "bad\x00tok", "bad\x1ftok"):
        with pytest.raises(ValueError) as exc_info:
            verifier._validate_auth_token(bad_token)
        assert "bad" not in str(exc_info.value)

    for bad_path in ("api/health", "//evil.example/api", "/api/../secret", "/api\\bad", "/api/x y"):
        res = verifier.run_check(
            "http://127.0.0.1:8790",
            verifier.CheckSpec("bad", bad_path, "*/*", lambda _r: (True, "ok")),
            auth_token=123,  # type: ignore[arg-type]
        )
        assert res.ok is False
        assert res.status_code is None


def test_verify_live_e2e_fetch_mocked_edge_cases(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _uh, verifier, _smoke, _gen = _import_targets()

    # Direct fetch_url blocks non-http/https schemes and embedded credentials without calling opener.
    for bad_url in ("file:///etc/passwd", "gopher://127.0.0.1:70/1", "http://u:mysecret@127.0.0.1:8790/api/health"):
        res = verifier.fetch_url(bad_url, timeout=1.0)
        assert res.status_code is None
        assert res.error is not None
        assert "mysecret" not in res.error

    # Non-finite JSON (NaN/Infinity) is rejected strictly.
    secret_tok = "e2e_secret_tok_9876"
    nan_res = verifier.HttpFetchResult(200, "application/json", b'{"status":"ok","x":NaN}', 1.0, None)
    ok, detail = verifier._validate_health(nan_res)
    assert ok is False
    assert "non-finite" in detail

    # HTTPError echoing the auth token has token redacted.
    def _http_401(_req: urllib.request.Request, _timeout: float) -> Any:
        raise urllib.error.HTTPError(
            "http://127.0.0.1:8790/api/health",
            401,
            f"Unauthorized token={secret_tok} Bearer jwt.abc.def",
            {},
            io.BytesIO(b""),
        )

    monkeypatch.setattr(urllib.request, "build_opener", lambda *_h: _FakeOpener(_http_401))
    res_401 = verifier.fetch_url("http://127.0.0.1:8790/api/health", auth_token=secret_tok)
    assert res_401.status_code == 401
    assert res_401.error is not None
    assert secret_tok not in res_401.error
    assert "jwt.abc.def" not in res_401.error
    assert "***REDACTED***" in res_401.error

    # http.client.HTTPException is converted to clean failure result.
    def _bad_status(_req: urllib.request.Request, _timeout: float) -> Any:
        raise http.client.BadStatusLine("CORRUPT")

    monkeypatch.setattr(urllib.request, "build_opener", lambda *_h: _FakeOpener(_bad_status))
    res_http_exc = verifier.fetch_url("http://127.0.0.1:8790/api/health")
    assert res_http_exc.status_code is None
    assert res_http_exc.error is not None
    assert res_http_exc.error.startswith("request failed:")

    # Redirect handler blocks non-http scheme, embedded credentials, and strips sensitive headers cross-origin.
    redir = verifier._SafeRedirectHandler()
    orig_req = urllib.request.Request(
        "https://127.0.0.1:8790/api/health",
        headers={"Authorization": f"Bearer {secret_tok}", "Cookie": "sid=abc"},
    )
    with pytest.raises(urllib.error.HTTPError, match="disallowed redirect scheme"):
        redir.redirect_request(orig_req, io.BytesIO(b""), 302, "Found", {}, "file:///etc/passwd")
    with pytest.raises(urllib.error.HTTPError, match="disallowed redirect URL credentials"):
        redir.redirect_request(orig_req, io.BytesIO(b""), 302, "Found", {}, "https://u:pw@other.example/api/health")

    cross_req = redir.redirect_request(orig_req, io.BytesIO(b""), 302, "Found", {}, "http://other.example/api/health")
    assert cross_req is not None
    assert "Authorization" not in cross_req.headers
    assert "Cookie" not in cross_req.headers

    # Unwritable --output (existing directory) returns clean non-zero exit code without traceback.
    monkeypatch.setattr(
        verifier,
        "verify_live_server",
        lambda **_kw: {"ok": True, "status": "pass", "summary": {"total": 0, "passed": 0, "failed": 0}, "checks": []},
    )
    rc = verifier.main(["--url", "http://127.0.0.1:8790", "--output", str(tmp_path)])
    assert rc == 1
    assert "failed to write report" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# 3. run_v080_smoke_suite.py
# ---------------------------------------------------------------------------


def test_run_v080_smoke_suite_hardened_guards_and_redirects(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _uh, _verifier, smoke, _gen = _import_targets()

    for bad_url in (
        "file:///etc/passwd",
        "http://user:pwsecret@127.0.0.1:8790",
        "http://127.0.0.1:8790?foo=bar",
        "http://127.0.0.1:8790/#frag",
        "http://127.0.0.1:8790/a/../b",
        "http://127.0.0.1:8790\r\nEvil: 1",
        "http://127.0.0.1:badport",
    ):
        with pytest.raises(ValueError) as exc_info:
            smoke.validate_base_url(bad_url)
        assert "pwsecret" not in str(exc_info.value)

    # Invalid auth token in CLI exits 2 without echoing secret.
    rc = smoke.main(["--offline", "--auth-token", "tok_secret\r\ninject"])
    assert rc == 2
    err = capsys.readouterr().err
    assert "CR/LF" in err
    assert "tok_secret" not in err

    # Direct probe_live_endpoint guards scheme, path, timeout, token, NaN JSON, HTTPException, and redacts secrets.
    bad_scheme = smoke.probe_live_endpoint("file:///etc", "bad", "/api/health", True, 1.0)
    assert bad_scheme.ok is False

    bad_path = smoke.probe_live_endpoint("http://127.0.0.1:8790", "bad", "/api/../x", True, 1.0)
    assert bad_path.ok is False

    bad_timeout = smoke.probe_live_endpoint("http://127.0.0.1:8790", "bad", "/api/health", True, float("nan"))
    assert bad_timeout.ok is False

    monkeypatch.setattr(
        urllib.request,
        "build_opener",
        lambda *_h: _FakeOpener(lambda _req, _t: _FakeResponse(b'{"ok":true,"x":NaN}')),
    )
    nan_probe = smoke.probe_live_endpoint("http://127.0.0.1:8790", "nan", "/api/health", True, 1.0)
    assert nan_probe.ok is False
    assert "non-finite" in nan_probe.detail

    smoke_tok = "smoke_bearer_secret_4321"

    def _fail_with_secret(_req: urllib.request.Request, _t: float) -> Any:
        raise urllib.error.HTTPError(
            "http://127.0.0.1:8790/api/health",
            401,
            f"denied {smoke_tok} Bearer tok.xyz",
            {},
            io.BytesIO(b""),
        )

    monkeypatch.setattr(urllib.request, "build_opener", lambda *_h: _FakeOpener(_fail_with_secret))
    unauth = smoke.probe_live_endpoint("http://127.0.0.1:8790", "auth", "/api/health", True, 1.0, auth_token=smoke_tok)
    assert unauth.ok is False
    assert smoke_tok not in unauth.detail
    assert "tok.xyz" not in unauth.detail
    assert "***REDACTED***" in unauth.detail

    def _http_exc(_req: urllib.request.Request, _t: float) -> Any:
        raise http.client.BadStatusLine("BAD")

    monkeypatch.setattr(urllib.request, "build_opener", lambda *_h: _FakeOpener(_http_exc))
    exc_probe = smoke.probe_live_endpoint("http://127.0.0.1:8790", "exc", "/api/health", True, 1.0)
    assert exc_probe.ok is False
    assert exc_probe.data["status_code"] is None

    # Redirect handler blocks file://, embedded credentials, and strips auth cross-origin.
    redir = smoke._SafeRedirectHandler()
    req = urllib.request.Request(
        "https://127.0.0.1:8790/api/health",
        headers={"Authorization": f"Bearer {smoke_tok}", "Cookie": "c=1"},
    )
    with pytest.raises(urllib.error.HTTPError, match="disallowed redirect scheme"):
        redir.redirect_request(req, io.BytesIO(b""), 302, "Found", {}, "file:///etc/passwd")
    with pytest.raises(urllib.error.HTTPError, match="disallowed redirect URL credentials"):
        redir.redirect_request(req, io.BytesIO(b""), 302, "Found", {}, "https://u:pw@external.example/api/health")
    moved = redir.redirect_request(req, io.BytesIO(b""), 302, "Found", {}, "http://external.example/api/health")
    assert moved is not None
    assert "Authorization" not in moved.headers
    assert "Cookie" not in moved.headers

    # Non-numeric or overflowing f64_tol returns failed SmokeCheckResult cleanly.
    for bad_tol in ("bad", None, True, 10**400):
        bad_mom = smoke.check_cgssplt1_moment_conservation(tmp_path, f64_tol=bad_tol)  # type: ignore[arg-type]
        assert bad_mom.ok is False
        assert "Invalid f64_tol" in bad_mom.detail

    # Missing/non-finite summary metrics produce strict RFC-8259 JSON (null instead of inf/nan).
    fake_bench = types.SimpleNamespace(run_benchmark=lambda **_kw: {"schema_version": "test", "summary": {"max_moment_rel_err": math.inf}})
    monkeypatch.setattr(smoke, "_load_benchmark_module", lambda _root: fake_bench)
    monkeypatch.setattr(smoke, "_verify_cgssplt1_wire_roundtrip", lambda _root, f64_tol: {"wire_roundtrip_passed": True, "wire_bytes": 100})
    mom = smoke.check_cgssplt1_moment_conservation(tmp_path)
    assert mom.ok is False
    assert mom.data["max_moment_rel_err"] is None
    json.dumps(mom.to_dict(), allow_nan=False)

    # Invalid timeout on check_ui_invariants fails cleanly.
    ui_res = smoke.check_ui_invariants(tmp_path, timeout_s=float("inf"))
    assert ui_res.ok is False

    # Unwritable --json-out returns exit code 1 without traceback.
    monkeypatch.setattr(
        smoke,
        "run_smoke_suite",
        lambda **_kw: {"passed": True, "checks": [], "total_checks": 0, "passed_checks": 0, "failed_checks": 0},
    )
    rc_io = smoke.main(["--offline", "--json-out", str(tmp_path)])
    assert rc_io == 1
    assert "failed to write report" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# 4. generate_ac_paper_figures.py
# ---------------------------------------------------------------------------


def test_generate_ac_paper_figures_validation_and_cli_errors(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _uh, _verifier, _smoke, gen = _import_targets()

    # Valid report passes and renders LaTeX table even with +inf psnr_db and None optional keys.
    report = _minimal_bench_report()
    gen.validate_benchmark_report(report)
    report["results"][0]["projection_2d"]["psnr_db"] = float("inf")
    report["config"]["seed"] = None
    report["config"]["grid_256_f32_mb"] = None
    report["config"]["grid_256_u8_mb"] = None
    report["summary"]["max_moment_rel_err"] = None
    report["snapshot"] = {"path": "", "sim_code": ""}
    tex = gen.render_latex_table(report)
    assert r"$\infty$" in tex
    assert "snapshot.hdf5" in tex
    artifacts = gen.generate_all_artifacts(report, tmp_path / "null_cfg_figs")
    assert artifacts["table1_tex"].is_file()
    assert artifacts["fig2_pdf"].is_file()
    assert artifacts["fig3_pdf"].is_file()

    # Direct render_latex_table with -inf formats as $-\infty$, while validation rejects -inf.
    neg_inf_report = _minimal_bench_report()
    neg_inf_report["results"][0]["projection_2d"]["psnr_db"] = float("-inf")
    assert r"$-\infty$" in gen.render_latex_table(neg_inf_report)

    # Malformed / non-finite / boolean / negative / zero / overflowing report variants are rejected.
    bad_mutations = [
        lambda r: r.__setitem__("config", []),
        lambda r: r.__setitem__("summary", None),
        lambda r: r["summary"].__setitem__("max_moment_rel_err", "bad"),
        lambda r: r["summary"].__setitem__("cgssplt1_max_f32_moment_rel_err", True),
        lambda r: r["config"].__setitem__("grid_size", True),
        lambda r: r["config"].__setitem__("fov_kpc", float("nan")),
        lambda r: r["results"].__setitem__(0, "not-a-dict"),
        lambda r: r["results"][0].__setitem__("n_particles", 0),
        lambda r: r["results"][0].__setitem__("n_splats", False),
        lambda r: r["results"][0].__setitem__("target_ratio", 0.0),
        lambda r: r["results"][0].__setitem__("achieved_ratio", float("inf")),
        lambda r: r["results"][0].__setitem__("build_time_ms", -1.0),
        lambda r: r["results"][0].__setitem__("build_time_ms", 10**400),
        lambda r: r["results"][0]["moments"].__setitem__("mass_rel_err", float("nan")),
        lambda r: r["results"][0]["cgssplt1_moments"].__setitem__("cov_rel_err", -0.1),
        lambda r: r["results"][0]["projection_2d"].__setitem__("psnr_db", float("nan")),
        lambda r: r["results"][0]["projection_2d"].__setitem__("psnr_db", float("-inf")),
        lambda r: r["results"][0]["projection_2d"].__setitem__("psnr_db", 10**400),
        lambda r: r["results"][0]["memory"].__setitem__("splat_mb", float("inf")),
    ]
    for mutate in bad_mutations:
        bad = _minimal_bench_report()
        mutate(bad)
        with pytest.raises(ValueError):
            gen.validate_benchmark_report(bad)

    # Overflowing JSON integer returns CLI exit 2 without traceback.
    huge_json = tmp_path / "huge_int.json"
    huge_report = _minimal_bench_report()
    huge_report["results"][0]["build_time_ms"] = 10**400
    huge_json.write_text(json.dumps(huge_report), encoding="utf-8")
    assert gen.main(["--bench-json", str(huge_json), "--out-dir", str(tmp_path / "out_huge")]) == 2
    assert "ERROR:" in capsys.readouterr().err

    # Missing file -> CLI exit 2 without traceback.
    missing = tmp_path / "missing.json"
    assert gen.main(["--bench-json", str(missing), "--out-dir", str(tmp_path / "out")]) == 2
    assert "ERROR:" in capsys.readouterr().err

    # Non-finite JSON constant (NaN) -> CLI exit 2 without traceback.
    nan_json = tmp_path / "nan.json"
    nan_json.write_text('{"config":{},"summary":{},"results":[{"x":NaN}]}', encoding="utf-8")
    assert gen.main(["--bench-json", str(nan_json), "--out-dir", str(tmp_path / "out")]) == 2
    assert "Non-finite" in capsys.readouterr().err

    # Oversized JSON file rejected before loading.
    ok_json = tmp_path / "ok.json"
    ok_json.write_text(json.dumps(_minimal_bench_report()), encoding="utf-8")
    with monkeypatch.context() as mp:
        mp.setattr(gen, "MAX_BENCH_JSON_BYTES", 10)
        with pytest.raises(ValueError, match="byte limit"):
            gen.load_or_run_benchmark(ok_json)

    # --out-dir pointing at an existing file -> CLI exit 2 cleanly.
    out_file = tmp_path / "not_a_dir"
    out_file.write_text("file", encoding="utf-8")
    assert gen.main(["--bench-json", str(ok_json), "--out-dir", str(out_file)]) == 2
    assert "not a directory" in capsys.readouterr().err

    # _save_figure closes the figure even if savefig raises OSError.
    closed: list[Any] = []

    class _FakeFig:
        def savefig(self, *_a: Any, **_kw: Any) -> None:
            raise OSError("disk full")

    monkeypatch.setattr(gen.plt, "close", closed.append)
    with pytest.raises(OSError, match="disk full"):
        gen._save_figure(_FakeFig(), tmp_path / "figout", "fig1")
    assert len(closed) == 1
