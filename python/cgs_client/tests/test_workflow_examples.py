"""Offline end-to-end tests for Python SDK science workflow example scripts."""

from __future__ import annotations

import csv
import gzip
import http.server
import importlib.util
import io
import json
import sys
import threading
from pathlib import Path
from typing import Any

import pytest

SDK_ROOT = Path(__file__).resolve().parents[1]
EXAMPLES_DIR = SDK_ROOT / "examples"
if str(SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(SDK_ROOT))


def _load_example_module(filename: str) -> Any:
    path = EXAMPLES_DIR / filename
    assert path.is_file(), f"Missing example script: {path}"
    spec = importlib.util.spec_from_file_location(path.stem, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _start_threaded_mock_server(
    handler_cls: type[http.server.BaseHTTPRequestHandler],
) -> tuple[http.server.ThreadingHTTPServer, str]:
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{port}"


def _send_json_response(
    handler: http.server.BaseHTTPRequestHandler,
    status: int,
    obj: dict[str, Any],
    *,
    use_gzip: bool = True,
) -> None:
    raw = json.dumps(obj).encode("utf-8")
    payload = gzip.compress(raw) if use_gzip else raw
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    if use_gzip:
        handler.send_header("Content-Encoding", "gzip")
    handler.send_header("Content-Length", str(len(payload)))
    handler.end_headers()
    handler.wfile.write(payload)


def test_hosted_option_b_sightline_workflow_e2e_gzip_and_csv(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load_example_module("hosted_option_b_sightline_workflow.py")
    requests_seen: list[dict[str, Any]] = []

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            requests_seen.append(
                {
                    "method": "GET",
                    "path": self.path,
                    "accept_encoding": self.headers.get("Accept-Encoding"),
                }
            )
            if self.path == "/api/health":
                _send_json_response(self, 200, {"status": "ok", "version": "0.8.2"}, use_gzip=True)
                return
            _send_json_response(self, 404, {"error": "not found"}, use_gzip=False)

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            requests_seen.append(
                {
                    "method": "POST",
                    "path": self.path,
                    "accept_encoding": self.headers.get("Accept-Encoding"),
                    "body": body,
                }
            )
            if self.path == "/api/hosted/raycast":
                b_val = float(body["p0"][1])
                _send_json_response(
                    self,
                    200,
                    {
                        "available": True,
                        "source": "hosted_option_b",
                        "object_id": body["object_id"],
                        "snapshot_source": "https://huggingface.co/datasets/tanmay-starslab/halosight-atlas/resolve/main/tng50_halo_342447/gas.cgs1",
                        "bundle_url": "https://huggingface.co/datasets/tanmay-starslab/halosight-atlas/resolve/main/tng50_halo_342447/gas.cgs1",
                        "cache_status": "memory_hit",
                        "synthetic": False,
                        "hi_source": "cloudy",
                        "num_cells_intersected": int(100 - b_val * 0.2),
                        "total_nh_cm2": 1.0e19 / max(b_val / 25.0, 1.0),
                        "total_ms": 3.5,
                        "spectra": [
                            {"name": "HI", "log10_n_cm2": round(16.0 - b_val * 0.01, 2), "ew_angstrom": 0.45},
                            {"name": "OVI", "log10_n_cm2": round(14.5 - b_val * 0.005, 2), "ew_angstrom": 0.18},
                        ],
                    },
                    use_gzip=True,
                )
                return
            _send_json_response(self, 404, {"error": "unexpected path"}, use_gzip=False)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    out_csv = tmp_path / "sightlines.csv"
    httpd, base_url = _start_threaded_mock_server(_Handler)
    try:
        rc = mod.main(
            [
                "--url",
                base_url,
                "--object-id",
                "cgm-tng50_halo_342447",
                "--impact-b-kpc",
                "25",
                "75",
                "150",
                "--output-csv",
                str(out_csv),
            ]
        )
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert rc == 0
    captured = capsys.readouterr()
    assert out_csv.is_file()
    assert out_csv.read_text(encoding="utf-8") == captured.out

    # Verify gzip Accept-Encoding was sent on every request
    assert len(requests_seen) == 4  # 1 health + 3 hosted_raycast
    assert all(req["accept_encoding"] == "gzip" for req in requests_seen)
    assert requests_seen[0]["path"] == "/api/health"
    assert [r["path"] for r in requests_seen[1:]] == ["/api/hosted/raycast"] * 3

    # Verify CSV schema and values
    rows = list(csv.DictReader(io.StringIO(captured.out)))
    assert len(rows) == 3
    assert tuple(rows[0].keys()) == mod.CSV_COLUMNS
    assert [float(r["impact_b_kpc"]) for r in rows] == [25.0, 75.0, 150.0]
    for row in rows:
        assert row["object_id"] == "cgm-tng50_halo_342447"
        assert row["mode"] == "hosted_option_b"
        assert row["source"] == "hosted_option_b"
        assert row["fallback_used"] == "false"
        assert row["fallback_reason"] == ""
        assert row["cache_status"] == "memory_hit"
        assert row["hi_source"] == "cloudy"
        assert row["synthetic"] == "false"
        assert row["hi_log10_n_cm2"] != ""
        assert row["ovi_log10_n_cm2"] != ""
        assert "gas.cgs1" in row["bundle_url"]


def test_hosted_option_b_sightline_workflow_graceful_404_fallback(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load_example_module("hosted_option_b_sightline_workflow.py")
    seen_paths: list[str] = []
    seen_encodings: list[str | None] = []

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen_paths.append(self.path)
            seen_encodings.append(self.headers.get("Accept-Encoding"))
            if self.path == "/api/health":
                _send_json_response(self, 200, {"status": "ok"}, use_gzip=False)
                return
            _send_json_response(self, 404, {"error": "not found"}, use_gzip=False)

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            seen_paths.append(self.path)
            seen_encodings.append(self.headers.get("Accept-Encoding"))

            if self.path == "/api/hosted/raycast":
                # Return gzipped HTTP 404 HostedRayCastUnavailable
                _send_json_response(
                    self,
                    404,
                    {
                        "available": False,
                        "source": "hosted_option_b_unavailable",
                        "object_id": body["object_id"],
                        "fallback_reason": "No Option B CGS1 gas bundle published for cgm-missing_halo_999.",
                        "checked_urls": [
                            "https://huggingface.co/datasets/tanmay-starslab/halosight-atlas/resolve/main/missing_halo_999/gas.cgs1"
                        ],
                        "oracle_note": "oracle proxy not configured",
                        "error": "HTTP 404 Not Found",
                    },
                    use_gzip=True,
                )
                return
            if self.path == "/api/ray/cast":
                _send_json_response(
                    self,
                    200,
                    {
                        "object_id": body["object_id"],
                        "source": "catalog_spectra",
                        "hi_source": "cloudy_table",
                        "synthetic": True,
                        "num_cells_intersected": 24,
                        "total_nh_cm2": 2.5e18,
                        "total_ms": 1.1,
                        "spectra": [
                            {"name": "HI", "log10_n_cm2": 15.1, "ew_angstrom": 0.31},
                            {"name": "OVI", "log10_n_cm2": 13.9, "ew_angstrom": 0.09},
                        ],
                    },
                    use_gzip=True,
                )
                return
            _send_json_response(self, 404, {"error": "unexpected path"}, use_gzip=False)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    out_csv = tmp_path / "fallback.csv"
    httpd, base_url = _start_threaded_mock_server(_Handler)
    try:
        rc = mod.main(
            [
                "--url",
                base_url,
                "--object-id",
                "cgm-missing_halo_999",
                "--impact-b-kpc",
                "30",
                "90",
                "--no-compress",
                "--output-csv",
                str(out_csv),
            ]
        )
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert rc == 0
    captured = capsys.readouterr()
    assert seen_paths == [
        "/api/health",
        "/api/hosted/raycast",
        "/api/ray/cast",
        "/api/hosted/raycast",
        "/api/ray/cast",
    ]
    # --no-compress must omit gzip from Accept-Encoding
    assert all("gzip" not in (enc or "").lower() for enc in seen_encodings)

    rows = list(csv.DictReader(io.StringIO(captured.out)))
    assert len(rows) == 2
    assert tuple(rows[0].keys()) == mod.CSV_COLUMNS
    for row in rows:
        assert row["object_id"] == "cgm-missing_halo_999"
        assert row["mode"] == "catalog_fallback"
        assert row["source"] == "catalog_spectra"
        assert row["fallback_used"] == "true"
        assert "No Option B CGS1 gas bundle" in row["fallback_reason"]
        assert row["synthetic"] == "true"
        assert row["hi_log10_n_cm2"] == "15.1"
        assert row["ovi_log10_n_cm2"] == "13.9"


def test_upstream_toolkit_provenance_workflow_e2e_json_report(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    mod = _load_example_module("upstream_toolkit_provenance_workflow.py")
    requests_seen: list[dict[str, Any]] = []

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            requests_seen.append(
                {
                    "method": "GET",
                    "path": self.path,
                    "accept_encoding": self.headers.get("Accept-Encoding"),
                }
            )
            if self.path == "/api/health":
                _send_json_response(self, 200, {"status": "ok"}, use_gzip=True)
                return
            if self.path.startswith("/api/backends/status"):
                _send_json_response(
                    self,
                    200,
                    {
                        "uv_available": True,
                        "real_upstream_count": 35,
                        "canonical_count": 46,
                    },
                    use_gzip=True,
                )
                return
            if self.path.startswith("/api/toolkits/colossus/status"):
                _send_json_response(
                    self,
                    200,
                    {
                        "toolkit": "colossus",
                        "colossus_available": True,
                        "external_bridge_ready": True,
                        "engine_mode": "upstream_ready",
                    },
                    use_gzip=True,
                )
                return
            if self.path.startswith("/api/toolkits/pyigm/status"):
                _send_json_response(
                    self,
                    200,
                    {
                        "toolkit": "pyigm",
                        "python_bridge_available": True,
                        "engine_mode": "upstream_ready",
                    },
                    use_gzip=True,
                )
                return
            if self.path.startswith("/api/toolkits/cloudy/status"):
                _send_json_response(
                    self,
                    200,
                    {"toolkit": "cloudy", "upstream_available": False, "engine_mode": "analytical_preview"},
                    use_gzip=True,
                )
                return
            _send_json_response(self, 404, {"error": f"unexpected path: {self.path}"}, use_gzip=False)

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            requests_seen.append(
                {
                    "method": "POST",
                    "path": self.path,
                    "accept_encoding": self.headers.get("Accept-Encoding"),
                    "body": body,
                }
            )
            if self.path == "/api/toolkits/colossus/run":
                _send_json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "upstream_executed": True,
                        "engine_mode": "upstream",
                        "execution_source": "upstream_uv_colossus",
                        "engine_provenance": "colossus 1.3.5 (uv)",
                        "r200m_kpc": 215.4,
                    },
                    use_gzip=True,
                )
                return
            _send_json_response(self, 404, {"error": f"unexpected POST: {self.path}"}, use_gzip=False)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    out_json = tmp_path / "provenance_report.json"
    httpd, base_url = _start_threaded_mock_server(_Handler)
    try:
        rc = mod.main(
            [
                "--url",
                base_url,
                "--toolkits",
                "colossus",
                "pyigm",
                "cloudy",
                "--run-toolkit",
                "colossus",
                "--refresh",
                "--output-json",
                str(out_json),
            ]
        )
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert rc == 0
    captured = capsys.readouterr()
    assert out_json.is_file()
    assert out_json.read_text(encoding="utf-8") == captured.out

    # Verify gzip Accept-Encoding and ?refresh=true forwarding
    assert all(req["accept_encoding"] == "gzip" for req in requests_seen)
    assert [req["path"] for req in requests_seen] == [
        "/api/health",
        "/api/backends/status?refresh=true",
        "/api/toolkits/colossus/status?refresh=true",
        "/api/toolkits/pyigm/status?refresh=true",
        "/api/toolkits/cloudy/status?refresh=true",
        "/api/toolkits/colossus/run",
    ]
    assert requests_seen[-1]["body"] == {"prefer_upstream": True, "engine_mode": "upstream"}

    report = json.loads(captured.out)
    assert report["schema"] == "halosight.provenance-report/1"
    assert report["refresh_probes"] is True
    assert report["compress"] is True
    assert report["catalog_counts"] == {
        "canonical_toolkits": 46,
        "real_upstream_capable": 35,
        "analytical_preview_only": 11,
    }
    assert report["provenance_summary"] == {
        "inspected_count": 3,
        "real_upstream_ready": ["colossus", "pyigm"],
        "analytical_preview_only": ["cloudy"],
    }
    assert report["workflow_run"]["toolkit_id"] == "colossus"
    assert report["workflow_run"]["provenance_class"] == "real_upstream"
    assert report["workflow_run"]["provenance"]["upstream_executed"] is True
    assert report["workflow_run"]["provenance"]["execution_source"] == "upstream_uv_colossus"
    assert report["workflow_run"]["ok"] is True


def test_upstream_toolkit_provenance_workflow_honest_preview_fallback(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """When a server falls back to analytical preview, report must NOT claim real_upstream."""
    mod = _load_example_module("upstream_toolkit_provenance_workflow.py")
    seen_paths: list[str] = []

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen_paths.append(self.path)
            if self.path == "/api/health":
                _send_json_response(self, 200, {"status": "ok"}, use_gzip=True)
                return
            if self.path == "/api/backends/status":
                _send_json_response(self, 200, {"uv_available": False}, use_gzip=True)
                return
            if self.path == "/api/toolkits/colossus/status":
                _send_json_response(
                    self,
                    200,
                    {"toolkit": "colossus", "upstream_available": False, "execution_mode": "analytical_preview"},
                    use_gzip=True,
                )
                return
            _send_json_response(self, 404, {"error": "not found"}, use_gzip=False)

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            _ = self.rfile.read(length)
            seen_paths.append(self.path)
            if self.path == "/api/toolkits/colossus/run":
                _send_json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "engine_mode": "upstream",
                        "fallback_reason": "uv env not installed",
                    },
                    use_gzip=True,
                )
                return
            _send_json_response(self, 404, {"error": "not found"}, use_gzip=False)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd, base_url = _start_threaded_mock_server(_Handler)
    try:
        rc = mod.main(
            [
                "--url",
                base_url,
                "--toolkits",
                "colossus",
                "--run-toolkit",
                "colossus",
                "--no-refresh",
            ]
        )
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert rc == 0
    assert seen_paths == [
        "/api/health",
        "/api/backends/status",
        "/api/toolkits/colossus/status",
        "/api/toolkits/colossus/run",
    ]
    report = json.loads(capsys.readouterr().out)
    assert report["refresh_probes"] is False
    assert report["provenance_summary"]["real_upstream_ready"] == []
    assert report["provenance_summary"]["analytical_preview_only"] == ["colossus"]
    assert report["workflow_run"]["provenance_class"] == "analytical_preview"
    assert report["workflow_run"]["provenance"]["upstream_executed"] is False
    assert report["workflow_run"]["provenance"]["fallback_reason"] == "uv env not installed"


def test_hosted_option_b_omitted_hi_does_not_substitute_total_nh(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """When H I is omitted from requested ions, hi_log10_n_cm2 must stay empty (not log10(total_nh_cm2))."""
    mod = _load_example_module("hosted_option_b_sightline_workflow.py")

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/api/health":
                _send_json_response(self, 200, {"status": "ok"}, use_gzip=True)
                return
            _send_json_response(self, 404, {"error": "not found"}, use_gzip=False)

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if self.path == "/api/hosted/raycast":
                _send_json_response(
                    self,
                    200,
                    {
                        "available": True,
                        "source": "hosted_option_b",
                        "object_id": body["object_id"],
                        "synthetic": False,
                        "hi_source": "cloudy",
                        "total_nh_cm2": 1.0e20,
                        "spectra": [
                            {"name": "OVI", "log10_n_cm2": 14.3, "ew_angstrom": 0.16},
                        ],
                    },
                    use_gzip=True,
                )
                return
            _send_json_response(self, 404, {"error": "not found"}, use_gzip=False)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd, base_url = _start_threaded_mock_server(_Handler)
    try:
        rc = mod.main(
            [
                "--url",
                base_url,
                "--object-id",
                "cgm-tng50_halo_342447",
                "--impact-b-kpc",
                "50",
                "--ions",
                "O VI",
            ]
        )
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert rc == 0
    rows = list(csv.DictReader(io.StringIO(capsys.readouterr().out)))
    assert len(rows) == 1
    assert rows[0]["total_nh_cm2"] == "1e+20"
    assert rows[0]["hi_log10_n_cm2"] == ""
    assert rows[0]["hi_ew_angstrom"] == ""
    assert rows[0]["ovi_log10_n_cm2"] == "14.3"

