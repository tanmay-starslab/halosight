"""Offline unit tests for scripts/verify_http_transport_contracts.py."""

from __future__ import annotations

import contextlib
import dataclasses
import gzip
import http.server
import json
import sys
import threading
import urllib.parse
from pathlib import Path
from typing import Dict, Iterator, Optional

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_http_transport_contracts as verifier  # noqa: E402


SAMPLE_INDEX_HTML = """<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>HaloSight Test</title>
    <link rel="icon" href="./brand/halosight-mark.svg" />
    <script type="module" crossorigin src="./assets/index-AbC12345.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-XyZ98765.js">
    <link rel="stylesheet" crossorigin href="./assets/index-DeF67890.css">
    <script src="https://cdn.example.com/assets/external-000.js"></script>
  </head>
  <body><div id="app"></div></body>
</html>
"""

SAMPLE_JS_BODY = ("export const halo = 'multi-scale astrophysics workbench';\n" * 80).encode("utf-8")
SAMPLE_CSS_BODY = (".halosight-panel { display: grid; gap: 12px; color: #e2e8f0; }\n" * 60).encode("utf-8")
SAMPLE_HEALTH_JSON = json.dumps({"status": "ok", "version": "0.9.0", "uptime_s": 42}).encode("utf-8")
SAMPLE_BACKENDS_JSON = json.dumps(
    {
        "backends": [
            {"name": f"backend-{i}", "available": True, "version": "1.2.3"}
            for i in range(40)
        ]
    }
).encode("utf-8")
SAMPLE_ENVS_JSON = json.dumps(
    {
        "envs": [
            {"name": f"env-{i}", "python": "3.11.9", "packages": ["numpy", "scipy", "astropy"]}
            for i in range(15)
        ]
    }
).encode("utf-8")


@dataclasses.dataclass
class MockServerConfig:
    """Configurable knobs for simulating compliant or broken HTTP servers."""

    index_cache_control: str = "no-cache"
    asset_cache_control: str = "public, max-age=31536000, immutable"
    expose_headers: str = "cache-control, content-type, etag, x-cgs-cache"
    gzip_index: bool = True
    gzip_assets: bool = True
    gzip_api: bool = True
    corrupt_health_gzip: bool = False
    truncate_envs_chunked: bool = False
    backends_always_miss: bool = False
    backends_ignore_refresh: bool = False
    index_html: str = SAMPLE_INDEX_HTML


@contextlib.contextmanager
def run_mock_server(config: Optional[MockServerConfig] = None) -> Iterator[str]:
    """Start an ephemeral localhost ThreadingHTTPServer for offline contract tests."""
    cfg = config or MockServerConfig()
    state = {"backends_cached": False}
    state_lock = threading.Lock()

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            return

        def _send_payload(
            self,
            status: int,
            body: bytes,
            content_type: str,
            *,
            cache_control: Optional[str] = None,
            allow_gzip: bool = True,
            corrupt_gzip: bool = False,
            extra_headers: Optional[Dict[str, str]] = None,
        ) -> None:
            accept_enc = (self.headers.get("Accept-Encoding") or "").lower()
            use_gzip = allow_gzip and ("gzip" in accept_enc)
            if use_gzip:
                wire = b"not-valid-gzip-stream" if corrupt_gzip else gzip.compress(body)
            else:
                wire = body

            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(wire)))
            if use_gzip:
                self.send_header("Content-Encoding", "gzip")
            if cache_control is not None:
                self.send_header("Cache-Control", cache_control)
            if cfg.expose_headers:
                self.send_header("Access-Control-Expose-Headers", cfg.expose_headers)
            origin = self.headers.get("Origin")
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(wire)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            query = urllib.parse.parse_qs(parsed.query)

            if path == "/":
                self._send_payload(
                    200,
                    cfg.index_html.encode("utf-8"),
                    "text/html; charset=utf-8",
                    cache_control=cfg.index_cache_control,
                    allow_gzip=cfg.gzip_index,
                )
                return

            if path in {"/assets/index-AbC12345.js", "/assets/vendor-XyZ98765.js"}:
                self._send_payload(
                    200,
                    SAMPLE_JS_BODY,
                    "text/javascript; charset=utf-8",
                    cache_control=cfg.asset_cache_control,
                    allow_gzip=cfg.gzip_assets,
                )
                return

            if path == "/assets/index-DeF67890.css":
                self._send_payload(
                    200,
                    SAMPLE_CSS_BODY,
                    "text/css; charset=utf-8",
                    cache_control=cfg.asset_cache_control,
                    allow_gzip=cfg.gzip_assets,
                )
                return

            if path == "/api/health":
                self._send_payload(
                    200,
                    SAMPLE_HEALTH_JSON,
                    "application/json",
                    allow_gzip=cfg.gzip_api,
                    corrupt_gzip=cfg.corrupt_health_gzip,
                )
                return

            if path == "/api/backends/status":
                refresh_requested = query.get("refresh", ["false"])[0].lower() in {
                    "1",
                    "true",
                    "yes",
                }
                with state_lock:
                    if cfg.backends_always_miss:
                        cache_status = "MISS"
                    elif refresh_requested and not cfg.backends_ignore_refresh:
                        state["backends_cached"] = True
                        cache_status = "MISS"
                    elif state["backends_cached"]:
                        cache_status = "HIT"
                    else:
                        state["backends_cached"] = True
                        cache_status = "MISS"
                self._send_payload(
                    200,
                    SAMPLE_BACKENDS_JSON,
                    "application/json",
                    allow_gzip=cfg.gzip_api,
                    extra_headers={"x-cgs-cache": cache_status},
                )
                return

            if path == "/api/envs":
                if cfg.truncate_envs_chunked:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    # Advertise a 64-byte chunk (0x40) but close after 4 bytes.
                    self.wfile.write(b"40\r\n{\"en")
                    self.wfile.flush()
                    return
                self._send_payload(
                    200,
                    SAMPLE_ENVS_JSON,
                    "application/json",
                    allow_gzip=cfg.gzip_api,
                )
                return

            self._send_payload(404, b"Not Found", "text/plain", allow_gzip=False)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    host, port = server.server_address
    thread = threading.Thread(
        target=server.serve_forever,
        kwargs={"poll_interval": 0.01},
        daemon=True,
    )
    thread.start()
    try:
        yield f"http://{host}:{port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2.0)


# ---------------------------------------------------------------------------
# Pure helper unit tests
# ---------------------------------------------------------------------------


def test_normalize_base_url() -> None:
    assert verifier.normalize_base_url("http://127.0.0.1:8790/") == "http://127.0.0.1:8790"
    assert verifier.normalize_base_url("https://example.org/app/") == "https://example.org/app"
    with pytest.raises(ValueError):
        verifier.normalize_base_url("ftp://127.0.0.1:8790")
    with pytest.raises(ValueError):
        verifier.normalize_base_url("127.0.0.1:8790")


def test_revalidation_cache_control_parsing() -> None:
    assert verifier.has_revalidation_cache_control("no-cache")
    assert verifier.has_revalidation_cache_control("no-store, must-revalidate")
    assert verifier.has_revalidation_cache_control("max-age=0, must-revalidate")
    assert not verifier.has_revalidation_cache_control("")
    assert not verifier.has_revalidation_cache_control("public, max-age=3600")
    assert not verifier.has_revalidation_cache_control("public, max-age=31536000, immutable")
    assert not verifier.has_revalidation_cache_control("no-cache, immutable")


def test_immutable_long_lived_cache_control_parsing() -> None:
    ok, max_age = verifier.has_immutable_long_lived_cache_control(
        "public, max-age=31536000, immutable"
    )
    assert ok is True
    assert max_age == 31536000

    assert verifier.has_immutable_long_lived_cache_control("public, max-age=31536000")[0] is False
    assert verifier.has_immutable_long_lived_cache_control("public, max-age=60, immutable")[0] is False
    assert verifier.has_immutable_long_lived_cache_control("no-cache, max-age=31536000, immutable")[0] is False
    assert verifier.has_immutable_long_lived_cache_control("immutable, max-age=notanint")[0] is False


def test_cors_expose_headers_check() -> None:
    ok, missing = verifier.check_cors_expose_headers("Cache-Control, ETag, X-CGS-Cache")
    assert ok is True
    assert missing == []

    ok_star, missing_star = verifier.check_cors_expose_headers("*")
    assert ok_star is True
    assert missing_star == []

    ok_fail, missing_fail = verifier.check_cors_expose_headers("content-type, etag")
    assert ok_fail is False
    assert missing_fail == ["x-cgs-cache", "cache-control"]


def test_extract_vite_assets() -> None:
    assets = verifier.extract_vite_assets(SAMPLE_INDEX_HTML)
    assert assets == [
        "/assets/index-AbC12345.js",
        "/assets/vendor-XyZ98765.js",
        "/assets/index-DeF67890.css",
    ]


def test_decompress_if_gzip() -> None:
    payload = b'{"ok": true}' * 20
    gz = gzip.compress(payload)
    decoded, is_gz, err = verifier.decompress_if_gzip(gz, "gzip")
    assert decoded == payload
    assert is_gz is True
    assert err is None

    raw_dec, raw_gz, raw_err = verifier.decompress_if_gzip(payload, "")
    assert raw_dec == payload
    assert raw_gz is False
    assert raw_err is None

    _, bad_gz, bad_err = verifier.decompress_if_gzip(b"corrupt", "gzip")
    assert bad_gz is True
    assert bad_err is not None


# ---------------------------------------------------------------------------
# Offline mocked ThreadingHTTPServer contract tests
# ---------------------------------------------------------------------------


def test_full_verification_passes_on_compliant_server() -> None:
    with run_mock_server() as base_url:
        report = verifier.run_verification(base_url)

    assert report.passed is True
    assert report.failed_checks == 0
    assert report.total_checks == 8  # index + 3 assets + 3 json apis + cache lifecycle
    assert report.passed_checks == 8

    by_name = {c.name: c for c in report.checks}
    assert by_name["index_html_revalidation"].cache_control == "no-cache"
    assert by_name["vite_asset:/assets/index-AbC12345.js"].compression_ratio is not None
    assert by_name["vite_asset:/assets/index-AbC12345.js"].compression_ratio > 1.0
    assert by_name["vite_asset:/assets/index-DeF67890.css"].compression_ratio is not None
    assert by_name["vite_asset:/assets/index-DeF67890.css"].compression_ratio > 1.0

    lifecycle_steps = by_name["backends_status_cache_lifecycle"].details["steps"]
    assert [s["actual_x_cgs_cache"] for s in lifecycle_steps] == ["MISS", "HIT", "MISS"]


def test_fails_when_index_html_is_immutable() -> None:
    cfg = MockServerConfig(index_cache_control="public, max-age=31536000, immutable")
    with run_mock_server(cfg) as base_url:
        report = verifier.run_verification(base_url)

    assert report.passed is False
    by_name = {c.name: c for c in report.checks}
    assert by_name["index_html_revalidation"].passed is False
    assert any("no-cache" in err for err in by_name["index_html_revalidation"].errors)


def test_fails_when_vite_assets_lack_gzip_or_immutable_cache() -> None:
    cfg = MockServerConfig(gzip_assets=False, asset_cache_control="public, max-age=60")
    with run_mock_server(cfg) as base_url:
        report = verifier.run_verification(base_url)

    assert report.passed is False
    asset_checks = [c for c in report.checks if c.name.startswith("vite_asset:")]
    assert len(asset_checks) == 3
    for chk in asset_checks:
        assert chk.passed is False
        assert any("gzip" in err for err in chk.errors)
        assert any("immutable" in err for err in chk.errors)


def test_fails_when_api_returns_corrupt_gzip() -> None:
    cfg = MockServerConfig(corrupt_health_gzip=True)
    with run_mock_server(cfg) as base_url:
        report = verifier.run_verification(base_url)

    assert report.passed is False
    by_name = {c.name: c for c in report.checks}
    assert by_name["json_api:/api/health"].passed is False
    assert any("gzip decompression failed" in err for err in by_name["json_api:/api/health"].errors)


def test_fails_when_backends_cache_never_hits() -> None:
    cfg = MockServerConfig(backends_always_miss=True)
    with run_mock_server(cfg) as base_url:
        report = verifier.run_verification(base_url)

    assert report.passed is False
    by_name = {c.name: c for c in report.checks}
    lifecycle = by_name["backends_status_cache_lifecycle"]
    assert lifecycle.passed is False
    assert any("expected x-cgs-cache='HIT'" in err for err in lifecycle.errors)


def test_fails_when_refresh_does_not_bypass_cache() -> None:
    cfg = MockServerConfig(backends_ignore_refresh=True)
    with run_mock_server(cfg) as base_url:
        report = verifier.run_verification(base_url)

    assert report.passed is False
    by_name = {c.name: c for c in report.checks}
    lifecycle = by_name["backends_status_cache_lifecycle"]
    assert lifecycle.passed is False
    assert any("bypass_refresh" in err for err in lifecycle.errors)


def test_fails_when_cors_expose_headers_incomplete() -> None:
    cfg = MockServerConfig(expose_headers="content-type, etag")
    with run_mock_server(cfg) as base_url:
        report = verifier.run_verification(base_url)

    assert report.passed is False
    by_name = {c.name: c for c in report.checks}
    assert by_name["index_html_revalidation"].passed is False
    assert by_name["json_api:/api/health"].passed is False
    assert any("Access-Control-Expose-Headers" in err for err in by_name["json_api:/api/health"].errors)


def test_truncated_chunked_response_reported_as_failed_check(tmp_path: Path) -> None:
    cfg = MockServerConfig(truncate_envs_chunked=True)
    out_file = tmp_path / "truncated_report.json"
    with run_mock_server(cfg) as base_url:
        rc = verifier.main(["--url", base_url, "--output", str(out_file)])

    assert rc == 1
    payload = json.loads(out_file.read_text(encoding="utf-8"))
    assert payload["passed"] is False
    by_name = {c["name"]: c for c in payload["checks"]}
    assert by_name["json_api:/api/envs"]["passed"] is False
    assert any("Incomplete HTTP response" in err for err in by_name["json_api:/api/envs"]["errors"])
    # Remaining checks still executed and passed.
    assert by_name["index_html_revalidation"]["passed"] is True
    assert by_name["json_api:/api/health"]["passed"] is True
    assert by_name["backends_status_cache_lifecycle"]["passed"] is True


def test_cli_json_output_and_exit_codes(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out_file = tmp_path / "transport_report.json"
    with run_mock_server() as base_url:
        rc = verifier.main(["--url", base_url, "--json", "--output", str(out_file)])

    assert rc == 0
    captured = capsys.readouterr()
    stdout_payload = json.loads(captured.out)
    file_payload = json.loads(out_file.read_text(encoding="utf-8"))
    assert stdout_payload["passed"] is True
    assert file_payload == stdout_payload

    with run_mock_server(MockServerConfig(gzip_api=False)) as bad_url:
        rc_fail = verifier.main(["--url", bad_url])
    assert rc_fail == 1

    assert verifier.main(["--url", "ftp://invalid"]) == 2
    assert verifier.main(["--timeout", "0"]) == 2
    assert verifier.main(["--min-max-age", "-5"]) == 2
