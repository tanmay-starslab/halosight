"""Unit tests for scripts/verify_live_e2e.py (Wave-80C live E2E smoke verifier)."""

from __future__ import annotations

import contextlib
import http.server
import json
import socket
import sys
import threading
from pathlib import Path
from typing import Any, Dict, Iterator, List, Tuple

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SCRIPTS_DIR.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_live_e2e as verifier  # noqa: E402


EXPECTED_PATHS = (
    "/api/health",
    "/",
    "/portals/unified3d/index.html",
    "/portals/cgm/js/tips.js",
    "/api/backends/status",
    "/api/cluster/status",
    "/api/orchestrator/templates",
    "/api/yt-workbench/status",
    "/api/upstream-spec/status",
    "/api/upstream-rt/status",
    "/api/upstream-dynamics/status",
    "/api/upstream-sed/status",
    "/api/workers",
    "/api/terminal/sessions",
)


def _default_routes() -> Dict[str, Tuple[int, str, bytes]]:
    return {
        "/api/health": (
            200,
            "application/json",
            json.dumps(
                {
                    "status": "ok",
                    "engine": "cgs-core-rust",
                    "version": "1.0.0",
                    "chat": {"configured": False},
                }
            ).encode("utf-8"),
        ),
        "/": (
            200,
            "text/html; charset=utf-8",
            b"<!doctype html><html lang='en'><head><title>HaloSight</title></head><body><div id='app'></div></body></html>",
        ),
        "/portals/unified3d/index.html": (
            200,
            "text/html; charset=utf-8",
            (
                b"<!doctype html><html><body><script>"
                b'document.documentElement.setAttribute("data-cgs-unified-tooltip", "1");'
                b"</script></body></html>"
            ),
        ),
        "/portals/cgm/js/tips.js": (
            200,
            "application/javascript; charset=utf-8",
            (
                b"export function initTips(doc = document) {\n"
                b'  const unifiedActive = !!(doc && doc.documentElement?.hasAttribute?.("data-cgs-unified-tooltip"));\n'
                b"  if (unifiedActive) {\n"
                b"    return { show() {}, hide() {}, get current() { return null; }, el: null };\n"
                b"  }\n"
                b"}\n"
            ),
        ),
        "/api/backends/status": (
            200,
            "application/json",
            json.dumps({"ok": True, "packages": []}).encode("utf-8"),
        ),
        "/api/cluster/status": (
            200,
            "application/json",
            json.dumps({"connected": False, "profiles": []}).encode("utf-8"),
        ),
        "/api/orchestrator/templates": (
            200,
            "application/json",
            json.dumps({"templates": [{"id": "cgm-sightline"}]}).encode("utf-8"),
        ),
        "/api/yt-workbench/status": (
            200,
            "application/json",
            json.dumps({"available": False, "python": "python3"}).encode("utf-8"),
        ),
        "/api/upstream-spec/status": (
            200,
            "application/json",
            json.dumps({"available": False, "packages": {}}).encode("utf-8"),
        ),
        "/api/upstream-rt/status": (
            200,
            "application/json",
            json.dumps({"available": False, "packages": {}}).encode("utf-8"),
        ),
        "/api/upstream-dynamics/status": (
            200,
            "application/json",
            json.dumps({"available": False, "packages": {}}).encode("utf-8"),
        ),
        "/api/upstream-sed/status": (
            200,
            "application/json",
            json.dumps({"available": False, "packages": {}}).encode("utf-8"),
        ),
        "/api/workers": (
            200,
            "application/json",
            json.dumps({"workers": []}).encode("utf-8"),
        ),
        "/api/terminal/sessions": (
            200,
            "application/json",
            json.dumps({"enabled": False, "sessions": []}).encode("utf-8"),
        ),
    }


@contextlib.contextmanager
def _mock_server(
    routes: Dict[str, Tuple[int, str, bytes]],
    received_headers: List[Dict[str, str]] | None = None,
) -> Iterator[str]:
    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            if received_headers is not None:
                received_headers.append(
                    {k.lower(): v for k, v in self.headers.items()}
                )
            entry = routes.get(self.path)
            if entry is None:
                self.send_response(404)
                self.send_header("Content-Type", "application/json")
                body = b'{"error":"not found"}'
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            status, content_type, body = entry
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2.0)


def test_default_checks_cover_all_required_endpoints() -> None:
    paths = tuple(spec.path for spec in verifier.DEFAULT_CHECKS)
    assert paths == EXPECTED_PATHS


def test_verify_live_server_all_pass_against_mock_server() -> None:
    routes = _default_routes()
    with _mock_server(routes) as base_url:
        report = verifier.verify_live_server(base_url, timeout=5.0)

    assert report["ok"] is True
    assert report["status"] == "pass"
    assert report["base_url"] == base_url
    assert report["summary"] == {"total": 14, "passed": 14, "failed": 0}
    assert len(report["checks"]) == 14
    assert all(check["ok"] is True for check in report["checks"])
    assert all(check["status_code"] == 200 for check in report["checks"])
    # Ensure report is strictly RFC-8259 JSON serializable
    json.dumps(report, allow_nan=False)


def test_repo_portal_assets_satisfy_live_validators() -> None:
    routes = _default_routes()
    unified3d_path = REPO_ROOT / "portals" / "unified3d" / "index.html"
    tips_js_path = REPO_ROOT / "portals" / "shared" / "js" / "tips.js"
    routes["/portals/unified3d/index.html"] = (
        200,
        "text/html; charset=utf-8",
        unified3d_path.read_bytes(),
    )
    routes["/portals/cgm/js/tips.js"] = (
        200,
        "application/javascript; charset=utf-8",
        tips_js_path.read_bytes(),
    )
    with _mock_server(routes) as base_url:
        report = verifier.verify_live_server(base_url, timeout=5.0)

    assert report["ok"] is True
    assert report["summary"]["failed"] == 0


def test_missing_unified_tooltip_and_noop_guard_fail_specifically() -> None:
    routes = _default_routes()
    routes["/portals/unified3d/index.html"] = (
        200,
        "text/html",
        b"<!doctype html><html><body>no marker here</body></html>",
    )
    routes["/portals/cgm/js/tips.js"] = (
        200,
        "application/javascript",
        b"export function initTips() { return { show() { console.log('tip'); } }; }",
    )
    with _mock_server(routes) as base_url:
        report = verifier.verify_live_server(base_url, timeout=5.0)

    assert report["ok"] is False
    assert report["status"] == "fail"
    assert report["summary"] == {"total": 14, "passed": 12, "failed": 2}
    by_path = {c["path"]: c for c in report["checks"]}
    assert by_path["/portals/unified3d/index.html"]["ok"] is False
    assert "data-cgs-unified-tooltip" in by_path["/portals/unified3d/index.html"]["detail"]
    assert by_path["/portals/cgm/js/tips.js"]["ok"] is False


def test_api_http_error_bad_json_and_degraded_health_reported() -> None:
    routes = _default_routes()
    routes["/api/health"] = (
        200,
        "application/json",
        json.dumps({"status": "degraded"}).encode("utf-8"),
    )
    routes["/api/backends/status"] = (503, "application/json", b'{"error":"busy"}')
    routes["/api/upstream-sed/status"] = (200, "application/json", b"{not-valid-json")
    with _mock_server(routes) as base_url:
        report = verifier.verify_live_server(base_url, timeout=5.0)

    assert report["ok"] is False
    assert report["summary"] == {"total": 14, "passed": 11, "failed": 3}
    by_path = {c["path"]: c for c in report["checks"]}
    assert by_path["/api/health"]["ok"] is False
    assert "degraded" in by_path["/api/health"]["detail"]
    assert by_path["/api/backends/status"]["ok"] is False
    assert by_path["/api/backends/status"]["status_code"] == 503
    assert by_path["/api/upstream-sed/status"]["ok"] is False
    assert "invalid JSON" in by_path["/api/upstream-sed/status"]["detail"]


def test_unreachable_server_returns_structured_failure_report() -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    unused_port = sock.getsockname()[1]
    sock.close()

    report = verifier.verify_live_server(f"http://127.0.0.1:{unused_port}", timeout=1.0)
    assert report["ok"] is False
    assert report["status"] == "fail"
    assert report["summary"] == {"total": 14, "passed": 0, "failed": 14}
    assert all(c["status_code"] is None for c in report["checks"])
    assert all("request failed" in c["detail"] for c in report["checks"])


def test_auth_token_header_sent_and_crlf_rejected() -> None:
    headers_log: List[Dict[str, str]] = []
    routes = _default_routes()
    with _mock_server(routes, received_headers=headers_log) as base_url:
        report = verifier.verify_live_server(
            base_url,
            timeout=5.0,
            auth_token="secret-token-123",
        )
    assert report["ok"] is True
    assert len(headers_log) == 14
    assert all(h.get("authorization") == "Bearer secret-token-123" for h in headers_log)

    with pytest.raises(ValueError, match="CR/LF"):
        verifier.verify_live_server("http://127.0.0.1:8790", auth_token="bad\r\ntoken")


def test_cli_main_pass_fail_output_and_invalid_args(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    routes = _default_routes()
    out_file = tmp_path / "report.json"
    with _mock_server(routes) as base_url:
        rc = verifier.main(
            ["--url", base_url, "--compact", "--output", str(out_file)]
        )
    assert rc == 0
    stdout_payload = json.loads(capsys.readouterr().out)
    file_payload = json.loads(out_file.read_text(encoding="utf-8"))
    assert stdout_payload == file_payload
    assert stdout_payload["ok"] is True

    # Failing route -> exit code 1
    routes["/api/workers"] = (500, "text/plain", b"boom")
    with _mock_server(routes) as base_url:
        rc_fail = verifier.main(["--url", base_url])
    assert rc_fail == 1
    fail_payload = json.loads(capsys.readouterr().out)
    assert fail_payload["ok"] is False
    assert fail_payload["summary"]["failed"] == 1

    # Invalid URL -> exit code 2
    rc_bad_url = verifier.main(["--url", "file:///etc/passwd"])
    assert rc_bad_url == 2
    assert "Invalid server URL" in capsys.readouterr().err

    # Invalid timeout -> exit code 2
    rc_bad_timeout = verifier.main(["--url", "http://127.0.0.1:8790", "--timeout", "0"])
    assert rc_bad_timeout == 2
    assert "timeout" in capsys.readouterr().err


def test_base_url_rejects_query_and_fragment_components(
    capsys: pytest.CaptureFixture[str],
) -> None:
    for bad_url in (
        "http://127.0.0.1:8790?tenant=x",
        "http://127.0.0.1:8790/#section",
        "http://127.0.0.1:8790?",
        "http://127.0.0.1:8790#",
    ):
        with pytest.raises(ValueError, match="query and fragment"):
            verifier.validate_base_url(bad_url)
        rc = verifier.main(["--url", bad_url])
        assert rc == 2
        assert "query and fragment" in capsys.readouterr().err


def test_invalid_ca_bundle_returns_config_error_and_skipped_for_http(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    missing_ca = tmp_path / "does-not-exist.pem"
    bad_pem = tmp_path / "invalid.pem"
    bad_pem.write_text("not a valid pem certificate\n", encoding="utf-8")

    # Missing or invalid CA bundle on HTTPS target -> ValueError / CLI exit code 2
    for ca_path in (missing_ca, bad_pem):
        with pytest.raises(ValueError, match="Invalid CA bundle"):
            verifier.verify_live_server(
                "https://127.0.0.1:8790",
                ca_bundle=str(ca_path),
            )
        rc = verifier.main(["--url", "https://127.0.0.1:8790", "--ca-bundle", str(ca_path)])
        assert rc == 2
        assert "Invalid CA bundle" in capsys.readouterr().err

    # HTTP target ignores CGS_CA_BUNDLE / --ca-bundle and succeeds
    monkeypatch.setenv("CGS_CA_BUNDLE", str(missing_ca))
    routes = _default_routes()
    with _mock_server(routes) as base_url:
        report = verifier.verify_live_server(base_url, timeout=5.0)
    assert report["ok"] is True


def test_cross_origin_redirect_strips_authorization_header() -> None:
    origin_a_headers: List[Dict[str, str]] = []
    origin_b_headers: List[Dict[str, str]] = []

    routes_b = {
        "/api/health": (
            200,
            "application/json",
            json.dumps({"status": "ok"}).encode("utf-8"),
        ),
    }

    with _mock_server(routes_b, received_headers=origin_b_headers) as url_b:
        class _RedirectHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                origin_a_headers.append(
                    {k.lower(): v for k, v in self.headers.items()}
                )
                if self.path == "/api/health":
                    self.send_response(302)
                    self.send_header("Location", f"{url_b}/api/health")
                    self.end_headers()
                    return
                if self.path == "/same-origin":
                    self.send_response(302)
                    self.send_header("Location", "/same-origin-target")
                    self.end_headers()
                    return
                body = b'{"status":"ok"}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

        server_a = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _RedirectHandler)
        port_a = server_a.server_address[1]
        thread_a = threading.Thread(target=server_a.serve_forever, daemon=True)
        thread_a.start()
        try:
            url_a = f"http://127.0.0.1:{port_a}"
            # Cross-origin redirect strips Authorization
            res_cross = verifier.fetch_url(
                f"{url_a}/api/health",
                timeout=5.0,
                auth_token="secret-token-123",
            )
            assert res_cross.error is None
            assert res_cross.status_code == 200
            assert origin_a_headers[0].get("authorization") == "Bearer secret-token-123"
            assert len(origin_b_headers) == 1
            assert "authorization" not in origin_b_headers[0]

            # Same-origin redirect preserves Authorization
            origin_a_headers.clear()
            res_same = verifier.fetch_url(
                f"{url_a}/same-origin",
                timeout=5.0,
                auth_token="secret-token-123",
            )
            assert res_same.error is None
            assert res_same.status_code == 200
            assert len(origin_a_headers) == 2
            assert origin_a_headers[0].get("authorization") == "Bearer secret-token-123"
            assert origin_a_headers[1].get("authorization") == "Bearer secret-token-123"
        finally:
            server_a.shutdown()
            server_a.server_close()
            thread_a.join(timeout=2.0)
