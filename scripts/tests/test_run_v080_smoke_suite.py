"""Unit tests for scripts/run_v080_smoke_suite.py (Wave 104A v0.8.0 smoke suite)."""

from __future__ import annotations

import contextlib
import http.server
import inspect
import json
import socket
import subprocess
import sys
import threading
from pathlib import Path
from typing import Dict, Iterator, Tuple

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SCRIPTS_DIR.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import run_v080_smoke_suite as smoke  # noqa: E402


def _default_live_routes() -> Dict[str, Tuple[int, str, bytes]]:
    return {
        "/api/health": (
            200,
            "application/json",
            json.dumps({"status": "ok", "version": "0.8.2"}).encode("utf-8"),
        ),
        "/api/check-update": (
            200,
            "application/json",
            json.dumps({"update_available": False, "current_version": "0.8.2"}).encode("utf-8"),
        ),
        "/api/cloudy/models": (
            200,
            "application/json",
            json.dumps({"models": ["c17.03", "c23.01"]}).encode("utf-8"),
        ),
        "/api/cloudy/emissivities": (
            200,
            "application/json",
            json.dumps({"model": "c17.03", "lines": []}).encode("utf-8"),
        ),
        "/docs/": (
            200,
            "text/html; charset=utf-8",
            b"<!doctype html><html><head><base href='/docs/'></head><body>HaloSight Docs</body></html>",
        ),
        "/api/splats/status": (
            200,
            "application/json",
            json.dumps({"available": True, "packs": [], "total_splats": 0}).encode("utf-8"),
        ),
    }


@contextlib.contextmanager
def _ephemeral_http_server(
    routes: Dict[str, Tuple[int, str, bytes]],
) -> Iterator[str]:
    """Start a local ephemeral HTTP server bound to 127.0.0.1:0 (never touches port 8790)."""

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if self.path in routes:
                status, ctype, body = routes[self.path]
            else:
                status, ctype, body = (404, "text/plain; charset=utf-8", b"not found")
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    assert port != 8790, "Ephemeral test server must never bind port 8790"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5.0)


def _write_minimal_clean_boundary_repo(root: Path) -> None:
    files = {
        "crates/cgs-core/src/raycast.rs": (
            "// Native Voronoi raycast; never uses gaussian_splat\n"
            "pub fn trace_sightline() -> f64 { 1.0 }\n"
        ),
        "crates/cgs-core/src/gaussian_splat.rs": (
            "// Astro-3DGS 3D/2D rendering only; no routes_spectra here\n"
            "pub struct AstroGaussianSplat;\n"
        ),
        "crates/cgs-server/src/splats_api.rs": (
            "pub async fn splats_status_handler() {}\n"
        ),
        "crates/cgs-server/src/lib.rs": (
            'router.route("/api/splats/status", get(splats_api::splats_status_handler))\n'
            '      .route("/api/spectrum", post(routes_spectra::spectrum_handler));\n'
        ),
        "scripts/tng_spectra_bridge.py": (
            "# Native 1D spectroscopy bridge (no gaussian_splat)\n"
            "def extract_los() -> int:\n"
            "    return 1\n"
        ),
    }
    for rel, content in files.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")


@pytest.fixture(scope="module")
def repo_audit() -> smoke.SmokeCheckResult:
    """The one real UI audit of this repository; it costs over 30 CPU seconds."""
    return smoke.check_ui_invariants(REPO_ROOT, timeout_s=3600.0)


@pytest.fixture
def shared_audit(repo_audit: smoke.SmokeCheckResult, monkeypatch: pytest.MonkeyPatch) -> None:
    """Give smoke-suite runs on this repository the result of the one real audit."""

    def reuse(root: Path) -> smoke.SmokeCheckResult:
        assert root == REPO_ROOT
        return repo_audit

    monkeypatch.setattr(smoke, "check_ui_invariants", reuse)


def test_real_repo_offline_smoke_suite_passes(shared_audit: None) -> None:
    report = smoke.run_smoke_suite(REPO_ROOT)
    expected_release, expected_schema = smoke.resolve_release_metadata(REPO_ROOT)
    assert report["schema_version"] == expected_schema
    assert report["release"] == expected_release
    assert report["mode"] == "offline"
    assert report["base_url"] is None
    assert report["passed"] is True, json.dumps(report, indent=2)
    assert report["total_checks"] == 4
    assert report["passed_checks"] == 4
    assert report["failed_checks"] == 0

    by_name = {c["name"]: c for c in report["checks"]}
    assert by_name["ui_invariants"]["ok"] is True
    assert by_name["cgssplt1_moment_conservation"]["ok"] is True
    assert by_name["cgssplt1_moment_conservation"]["data"]["max_moment_rel_err"] <= 1.0e-12
    assert by_name["cgssplt1_moment_conservation"]["data"]["cgssplt1_max_mass_rel_err"] <= 1.0e-12
    assert by_name["cgssplt1_moment_conservation"]["data"]["wire_roundtrip_passed"] is True
    assert by_name["cgssplt1_moment_conservation"]["data"]["wire_bytes"] == 40 + 32 * 64
    assert by_name["release_docs_and_paper"]["ok"] is True
    assert by_name["astro_3dgs_scientific_boundary"]["ok"] is True


def test_cli_offline_and_json_out(
    tmp_path: Path, shared_audit: None, capsys: pytest.CaptureFixture[str]
) -> None:
    out_file = tmp_path / "reports" / "v080_smoke.json"
    # No `--root`: the default must be this repository (`shared_audit` checks it).
    rc = smoke.main(["--offline", "--json-out", str(out_file), "--quiet"])
    captured = capsys.readouterr()
    assert rc == 0, f"stderr={captured.err}\nstdout={captured.out}"
    assert captured.out == ""
    assert out_file.is_file()

    payload = json.loads(out_file.read_text(encoding="utf-8"))
    assert payload["passed"] is True
    assert payload["mode"] == "offline"
    assert payload["total_checks"] == 4


def test_script_entry_point_writes_the_report_and_returns_the_exit_code(tmp_path: Path) -> None:
    # An empty repository fails every offline check, so the exit code must be 1.
    out_file = tmp_path / "report.json"
    proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS_DIR / "run_v080_smoke_suite.py"),
            "--root",
            str(tmp_path),
            "--offline",
            "--json-out",
            str(out_file),
            "--quiet",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 1, f"stderr={proc.stderr}\nstdout={proc.stdout}"
    assert proc.stdout == ""
    assert json.loads(out_file.read_text(encoding="utf-8"))["passed"] is False


def test_cli_rejects_invalid_arguments() -> None:
    # --offline + --base-url cannot be combined
    rc = smoke.main(["--offline", "--base-url", "http://127.0.0.1:9999"])
    assert rc == 2

    # Invalid scheme
    rc = smoke.main(["--base-url", "file:///etc/passwd"])
    assert rc == 2

    # Non-positive timeout
    rc = smoke.main(["--offline", "--timeout", "0"])
    assert rc == 2

    # NaN timeout
    rc = smoke.main(["--offline", "--timeout", "nan"])
    assert rc == 2


def test_release_docs_and_paper_checks(tmp_path: Path) -> None:
    # Missing CHANGELOG.md fails
    res = smoke.check_release_docs_and_paper(tmp_path)
    assert res.ok is False
    assert "CHANGELOG.md is missing" in res.detail

    # Valid CHANGELOG.md without paper/ac_astro3dgs/ passes (paper dir is optional)
    (tmp_path / "CHANGELOG.md").write_text(
        "# Changelog\n\n## [0.8.0] - 2026-05-01\n\n### Added\n- Astro-3DGS.\n",
        encoding="utf-8",
    )
    res = smoke.check_release_docs_and_paper(tmp_path)
    assert res.ok is True
    assert res.data["paper_ac_astro3dgs_present"] is False

    # Partial paper/ac_astro3dgs/ fails
    paper_dir = tmp_path / "paper" / "ac_astro3dgs"
    paper_dir.mkdir(parents=True)
    (paper_dir / "README.md").write_text("# Paper\n", encoding="utf-8")
    res = smoke.check_release_docs_and_paper(tmp_path)
    assert res.ok is False
    assert "manuscript.tex is missing" in res.detail

    # Complete paper/ac_astro3dgs/ passes
    (paper_dir / "manuscript.tex").write_text("\\documentclass{article}\n", encoding="utf-8")
    (paper_dir / "references.bib").write_text("@article{k,title={T}}\n", encoding="utf-8")
    res = smoke.check_release_docs_and_paper(tmp_path)
    assert res.ok is True
    assert res.data["paper_ac_astro3dgs_present"] is True
    assert len(res.data["paper_ac_astro3dgs_files"]) == 3

    # When Cargo.toml is present, CHANGELOG.md must contain its current version section
    (tmp_path / "Cargo.toml").write_text('[workspace.package]\nversion = "0.8.2"\n', encoding="utf-8")
    missing_ver = smoke.check_release_docs_and_paper(tmp_path)
    assert missing_ver.ok is False
    assert "[0.8.2]" in missing_ver.detail

    (tmp_path / "CHANGELOG.md").write_text(
        "# Changelog\n\n## [0.8.2] - 2026-12-01\n\n### Added\n- Release.\n",
        encoding="utf-8",
    )
    with_ver = smoke.check_release_docs_and_paper(tmp_path)
    assert with_ver.ok is True


def test_scientific_boundary_clean_and_violations(tmp_path: Path) -> None:
    _write_minimal_clean_boundary_repo(tmp_path)
    clean = smoke.check_astro_3dgs_scientific_boundary(tmp_path)
    assert clean.ok is True, clean.detail
    assert clean.data["violations"] == []

    # Inject a splat import into 1D spectroscopy raycast.rs
    (tmp_path / "crates/cgs-core/src/raycast.rs").write_text(
        "use crate::gaussian_splat::AstroGaussianSplat;\n",
        encoding="utf-8",
    )
    bad_1d = smoke.check_astro_3dgs_scientific_boundary(tmp_path)
    assert bad_1d.ok is False
    assert any("raycast.rs" in v for v in bad_1d.data["violations"])

    # Restore raycast.rs and inject a 1D route into splats_api.rs
    _write_minimal_clean_boundary_repo(tmp_path)
    (tmp_path / "crates/cgs-server/src/splats_api.rs").write_text(
        'pub const BAD: &str = "/api/spectrum";\n',
        encoding="utf-8",
    )
    bad_splat = smoke.check_astro_3dgs_scientific_boundary(tmp_path)
    assert bad_splat.ok is False
    assert any("splats_api.rs" in v for v in bad_splat.data["violations"])

    # Restore and inject build_astro_splat_pack reference into Python 1D spectroscopy bridge
    _write_minimal_clean_boundary_repo(tmp_path)
    (tmp_path / "scripts/tng_spectra_bridge.py").write_text(
        "from build_astro_splat_pack import extract_analytical_1d_sightline\n",
        encoding="utf-8",
    )
    bad_py = smoke.check_astro_3dgs_scientific_boundary(tmp_path)
    assert bad_py.ok is False
    assert any("tng_spectra_bridge.py" in v for v in bad_py.data["violations"])

    # Restore and inject 1D sightline extractor into scripts/build_astro_splat_pack.py
    _write_minimal_clean_boundary_repo(tmp_path)
    (tmp_path / "scripts/build_astro_splat_pack.py").write_text(
        "def extract_analytical_1d_sightline():\n    return None\n",
        encoding="utf-8",
    )
    bad_splat_py = smoke.check_astro_3dgs_scientific_boundary(tmp_path)
    assert bad_splat_py.ok is False
    assert any("build_astro_splat_pack.py" in v for v in bad_splat_py.data["violations"])

    # Restore and inject bad router dispatch in lib.rs
    _write_minimal_clean_boundary_repo(tmp_path)
    (tmp_path / "crates/cgs-server/src/lib.rs").write_text(
        'router.route("/api/spectrum", get(splats_api::splats_status_handler));\n',
        encoding="utf-8",
    )
    bad_route = smoke.check_astro_3dgs_scientific_boundary(tmp_path)
    assert bad_route.ok is False
    assert any("routed through splats_api" in v for v in bad_route.data["violations"])

    # Chained .route("/api/spectrum", get(...).post(splats_api::...)) must NOT truncate at first ')'
    _write_minimal_clean_boundary_repo(tmp_path)
    (tmp_path / "crates/cgs-server/src/lib.rs").write_text(
        'router.route("/api/spectrum", get(routes_spectra::spectrum_get_handler).post(splats_api::splats_status_handler));\n',
        encoding="utf-8",
    )
    chained_bad = smoke.check_astro_3dgs_scientific_boundary(tmp_path)
    assert chained_bad.ok is False
    assert any("routed through splats_api" in v for v in chained_bad.data["violations"])


def test_ui_invariants_failure_handled_cleanly(tmp_path: Path) -> None:
    # Missing script
    res_missing = smoke.check_ui_invariants(tmp_path)
    assert res_missing.ok is False
    assert res_missing.data["returncode"] is None

    # Failing script
    script = tmp_path / "scripts" / "audit_ui_invariants.py"
    script.parent.mkdir(parents=True)
    script.write_text("import sys\nprint('VIOLATION FOUND')\nsys.exit(1)\n", encoding="utf-8")
    res_fail = smoke.check_ui_invariants(tmp_path)
    assert res_fail.ok is False
    assert res_fail.data["returncode"] == 1
    assert "VIOLATION FOUND" in res_fail.detail

    # A hung audit is killed and reported; the default limit leaves room for a slow host.
    script.write_text("import time\ntime.sleep(600)\n", encoding="utf-8")
    res_hung = smoke.check_ui_invariants(tmp_path, timeout_s=0.2)
    assert res_hung.ok is False
    assert res_hung.data["returncode"] is None
    assert "timed out" in res_hung.detail
    default_limit = inspect.signature(smoke.check_ui_invariants).parameters["timeout_s"].default
    assert default_limit >= 10 * 36.0, "the audit takes 36 s on a free core"


def test_live_server_ephemeral_all_pass(tmp_path: Path, shared_audit: None) -> None:
    out_file = tmp_path / "live_report.json"
    with _ephemeral_http_server(_default_live_routes()) as base_url:
        rc = smoke.main(
            [
                "--root",
                str(REPO_ROOT),
                "--base-url",
                base_url,
                "--timeout",
                "3.0",
                "--json-out",
                str(out_file),
                "--quiet",
            ]
        )
    assert rc == 0
    payload = json.loads(out_file.read_text(encoding="utf-8"))
    assert payload["mode"] == "live"
    assert payload["passed"] is True
    assert payload["total_checks"] == 10
    assert payload["passed_checks"] == 10

    live_checks = {c["name"]: c for c in payload["checks"] if c["category"] == "live"}
    assert set(live_checks.keys()) == {
        "live_api_health",
        "live_check_update",
        "live_cloudy_models",
        "live_cloudy_emissivities",
        "live_docs",
        "live_splats_status",
    }
    for item in live_checks.values():
        assert item["ok"] is True
        assert item["data"]["status_code"] == 200


def test_live_server_ephemeral_http_error_and_bad_json() -> None:
    routes = _default_live_routes()
    routes["/api/splats/status"] = (503, "application/json", b'{"error":"unavailable"}')
    routes["/api/health"] = (200, "application/json", b"not-json")

    with _ephemeral_http_server(routes) as base_url:
        health = smoke.probe_live_endpoint(base_url, "live_api_health", "/api/health", True, 2.0)
        docs = smoke.probe_live_endpoint(base_url, "live_docs", "/docs/", False, 2.0)
        splats = smoke.probe_live_endpoint(
            base_url, "live_splats_status", "/api/splats/status", True, 2.0
        )

    assert health.ok is False
    assert health.data["status_code"] == 200
    assert "invalid JSON" in health.detail

    assert docs.ok is True
    assert docs.data["status_code"] == 200

    assert splats.ok is False
    assert splats.data["status_code"] == 503


def test_live_server_connection_refused_reports_cleanly() -> None:
    # Reserve an ephemeral port and immediately close it so nothing listens on it.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        unused_port = sock.getsockname()[1]
    assert unused_port != 8790

    res = smoke.probe_live_endpoint(
        f"http://127.0.0.1:{unused_port}",
        "live_api_health",
        "/api/health",
        True,
        timeout_s=1.0,
    )
    assert res.ok is False
    assert res.data["status_code"] is None
    assert res.detail


def test_live_server_auth_token_bearer_for_api_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, shared_audit: None
) -> None:
    expected_token = "smoke-secret-token-v080"
    routes = _default_live_routes()
    seen_auth_headers: Dict[str, str | None] = {}

    class AuthHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            auth_hdr = self.headers.get("Authorization")
            seen_auth_headers[self.path] = auth_hdr
            if self.path.startswith("/api/") and auth_hdr != f"Bearer {expected_token}":
                body = b'{"error":"unauthorized"}'
                self.send_response(401)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            status, ctype, body = routes.get(
                self.path, (404, "text/plain; charset=utf-8", b"not found")
            )
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), AuthHandler)
    port = server.server_address[1]
    assert port != 8790
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        base_url = f"http://127.0.0.1:{port}"
        # Without token -> 401 on /api/health
        unauth = smoke.probe_live_endpoint(base_url, "live_api_health", "/api/health", True, 2.0)
        assert unauth.ok is False
        assert unauth.data["status_code"] == 401

        # With CGS_AUTH_TOKEN env var -> all 7 checks pass, /docs/ does not receive token,
        # and the secret token is never written to the JSON report.
        monkeypatch.setenv("CGS_AUTH_TOKEN", expected_token)
        out_file = tmp_path / "auth_report.json"
        rc = smoke.main(
            [
                "--root",
                str(REPO_ROOT),
                "--base-url",
                base_url,
                "--timeout",
                "3.0",
                "--json-out",
                str(out_file),
                "--quiet",
            ]
        )
        assert rc == 0
        raw_report = out_file.read_text(encoding="utf-8")
        assert expected_token not in raw_report
        assert seen_auth_headers["/api/health"] == f"Bearer {expected_token}"
        assert seen_auth_headers["/api/check-update"] == f"Bearer {expected_token}"
        assert seen_auth_headers["/api/cloudy/models"] == f"Bearer {expected_token}"
        assert seen_auth_headers["/api/cloudy/emissivities"] == f"Bearer {expected_token}"
        assert seen_auth_headers["/api/splats/status"] == f"Bearer {expected_token}"
        assert seen_auth_headers["/docs/"] is None
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5.0)
