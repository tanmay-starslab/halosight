"""Offline HTTP tests for Hosted Option B raycast, gzip decompression, and status refresh."""

from __future__ import annotations

import gzip
import http.server
import json
import struct
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

SDK_ROOT = Path(__file__).resolve().parents[1]
if str(SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(SDK_ROOT))

from cgs_client import CgsClient, CgsError, HostedRayCastUnavailableError  # noqa: E402
from cgs_client import client as client_mod  # noqa: E402


def _make_cgsbin01(head_obj: dict[str, Any], float_bytes: bytes = b"") -> bytes:
    head_json = json.dumps(head_obj).encode("utf-8")
    return b"CGSBIN01" + struct.pack("<I", len(head_json)) + head_json + float_bytes


def _start_mock_server(handler_cls: type[http.server.BaseHTTPRequestHandler]) -> tuple[http.server.HTTPServer, str]:
    httpd = http.server.HTTPServer(("127.0.0.1", 0), handler_cls)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{port}"


def test_hosted_raycast_success_two_point_ions_and_gzip_response() -> None:
    captured: dict[str, Any] = {}

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(length)
            captured["path"] = self.path
            captured["accept_encoding"] = self.headers.get("Accept-Encoding")
            captured["body"] = json.loads(raw_body.decode("utf-8"))

            resp_obj = {
                "available": True,
                "source": "hosted_option_b",
                "object_id": captured["body"]["object_id"],
                "snapshot_source": "https://huggingface.co/datasets/tanmay-starslab/halosight-atlas/resolve/main/tng50_halo_342447/gas.cgs1",
                "bundle_url": "https://huggingface.co/datasets/tanmay-starslab/halosight-atlas/resolve/main/tng50_halo_342447/gas.cgs1",
                "cache_status": "memory_hit",
                "oracle_proxied": False,
                "synthetic": False,
                "model": "cloudy",
                "model_label": "CLOUDY",
                "hi_source": "cloudy",
                "abundance_source": "snapshot",
                "raycast_ms": 1.2,
                "voigt_ms": 2.4,
                "total_ms": 3.6,
                "total_nh_cm2": 1.5e19,
                "column_densities_cm2": [1.5e19] + [0.0] * 15,
                "num_cells_intersected": 42,
                "samples": [],
                "los_profile": [],
                "spectra": [],
                "noise_seed": "2026",
            }
            payload = gzip.compress(json.dumps(resp_obj).encode("utf-8"))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd, base_url = _start_mock_server(_Handler)
    try:
        client = CgsClient(base_url)
        res = client.hosted_raycast(
            "cgm-tng50_halo_342447",
            base_url="https://huggingface.co/datasets/tanmay-starslab/halosight-atlas/resolve/main",
            p0=(-200.0, 45.0, 0.0),
            p1=(200.0, 45.0, 0.0),
            ions=["H I", "O VI"],
            instrument="COS-G130M",
            snr=30.0,
            hi_model="cloudy",
            salsa_compat=True,
            prefer_local=True,
        )
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert captured["path"] == "/api/hosted/raycast"
    assert captured["accept_encoding"] == "gzip"
    assert captured["body"] == {
        "object_id": "cgm-tng50_halo_342447",
        "base_url": "https://huggingface.co/datasets/tanmay-starslab/halosight-atlas/resolve/main",
        "p0": [-200.0, 45.0, 0.0],
        "p1": [200.0, 45.0, 0.0],
        "ions": ["H I", "O VI"],
        "instrument": "COS-G130M",
        "snr": 30.0,
        "hi_model": "cloudy",
        "spice": {"salsa_compat": True},
        "prefer_local": True,
        "include_samples": False,
        "include_flux_true": True,
        "include_flux_lsf": True,
        "include_absorbers": True,
    }
    assert res["available"] is True
    assert res["source"] == "hosted_option_b"
    assert res["cache_status"] == "memory_hit"
    assert res["num_cells_intersected"] == 42


def test_hosted_raycast_galaxy_id_alias_and_angular_params() -> None:
    captured: dict[str, Any] = {}

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            captured["body"] = json.loads(self.rfile.read(length).decode("utf-8"))
            payload = json.dumps({"available": True, "source": "hosted_option_b", "object_id": "tng50_halo_342447"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd, base_url = _start_mock_server(_Handler)
    try:
        client = CgsClient(base_url)
        res = client.hosted_raycast(
            galaxy_id="tng50_halo_342447",
            impact_b=0.35,
            azimuth_deg=45.0,
            inclination_deg=60.0,
            num_samples=128,
            scale="cgm",
            suite="TNG50-1",
            box_size=400.0,
            include_absorbers=False,
        )
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert res["available"] is True
    assert captured["body"]["object_id"] == "tng50_halo_342447"
    assert captured["body"]["impact_b"] == 0.35
    assert captured["body"]["azimuth_deg"] == 45.0
    assert captured["body"]["inclination_deg"] == 60.0
    assert captured["body"]["num_samples"] == 128
    assert captured["body"]["scale"] == "cgm"
    assert captured["body"]["suite"] == "TNG50-1"
    assert captured["body"]["box_size"] == 400.0
    assert captured["body"]["include_absorbers"] is False


@pytest.mark.parametrize("status_code", [404, 503])
def test_hosted_raycast_unavailable_structured_error_and_fallback_mode(status_code: int) -> None:
    unavail_payload = {
        "available": False,
        "source": "hosted_option_b_unavailable",
        "object_id": "cgm-missing_halo_999",
        "fallback_reason": "No Option B CGS1 gas bundle is published on Hugging Face yet for cgm-missing_halo_999.",
        "checked_urls": [
            "https://huggingface.co/datasets/tanmay-starslab/halosight-atlas/resolve/main/missing_halo_999/gas.cgs1"
        ],
        "oracle_note": "oracle proxy not configured",
        "error": "HTTP 404 Not Found",
    }

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            _ = self.rfile.read(length)
            # Compress error body too so we verify gzip decoding on HTTPError!
            payload = gzip.compress(json.dumps(unavail_payload).encode("utf-8"))
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd, base_url = _start_mock_server(_Handler)
    try:
        client = CgsClient(base_url)
        with pytest.raises(HostedRayCastUnavailableError) as exc_info:
            client.hosted_raycast("cgm-missing_halo_999")

        err = exc_info.value
        assert isinstance(err, CgsError)
        assert err.status == status_code
        assert err.available is False
        assert err.source == "hosted_option_b_unavailable"
        assert err.object_id == "cgm-missing_halo_999"
        assert "No Option B CGS1 gas bundle" in err.fallback_reason
        assert len(err.checked_urls) == 1
        assert err.oracle_note == "oracle proxy not configured"
        assert err.error == "HTTP 404 Not Found"

        # Opt-out returns structured response dict directly
        fallback = client.hosted_raycast("cgm-missing_halo_999", raise_on_unavailable=False)
        assert fallback["available"] is False
        assert fallback["source"] == "hosted_option_b_unavailable"
        assert fallback["object_id"] == "cgm-missing_halo_999"
        assert fallback["checked_urls"] == unavail_payload["checked_urls"]
    finally:
        httpd.shutdown()
        httpd.server_close()


@pytest.mark.parametrize(
    ("timeout", "asks_for", "calls"),
    [
        (30.0, 1, 2),  # waits and gets the ray
        (30.0, 143, 1),  # the wait does not fit in `timeout`: says so at once
        (30.0, None, 1),  # no hint, no second try
    ],
)
def test_hosted_raycast_waits_as_long_as_the_server_asks(
    timeout: float, asks_for: int | None, calls: int, caplog: pytest.LogCaptureFixture
) -> None:
    seen: list[float] = []

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers.get("Content-Length", "0")))
            seen.append(time.monotonic())
            limited = {
                "available": False,
                "source": "hosted_option_b_unavailable",
                "object_id": "cgm-488530",
                "fallback_reason": "Hugging Face limits the requests from this network address.",
                "checked_urls": [],
                "error": "HTTP 429",
            }
            if asks_for is not None:
                limited["retry_after_s"] = asks_for
            first = len(seen) == 1
            payload = json.dumps(limited if first else {"available": True, "num_cells_intersected": 145}).encode()
            self.send_response(503 if first else 200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd, base_url = _start_mock_server(_Handler)
    try:
        client = CgsClient(base_url, timeout=timeout)
        if calls == 2:
            assert client.hosted_raycast("cgm-488530")["num_cells_intersected"] == 145
            assert seen[1] - seen[0] >= 1.0
            assert "Hugging Face limits the requests" in caplog.text and "Waiting 1 s" in caplog.text
        else:
            with pytest.raises(HostedRayCastUnavailableError) as exc_info:
                client.hosted_raycast("cgm-488530")
            assert exc_info.value.retry_after_s == asks_for
        assert len(seen) == calls
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_hosted_raycast_validation_errors() -> None:
    client = CgsClient("http://127.0.0.1:19999")
    with pytest.raises(ValueError, match="non-empty object_id"):
        client.hosted_raycast()
    with pytest.raises(ValueError, match="Conflicting object_id"):
        client.hosted_raycast("halo_a", galaxy_id="halo_b")
    with pytest.raises(ValueError, match="Both p0 and p1"):
        client.hosted_raycast("halo_a", p0=(0.0, 0.0, 0.0))
    with pytest.raises(ValueError, match="non-zero ray segment"):
        client.hosted_raycast("halo_a", p0=(1.0, 2.0, 3.0), p1=(1.0, 2.0, 3.0))
    with pytest.raises(ValueError, match="not a single string"):
        client.hosted_raycast("halo_a", ions="H I")
    with pytest.raises(ValueError, match="Invalid hi_model"):
        client.hosted_raycast("halo_a", hi_model="invalid")
    with pytest.raises(ValueError, match="prefer_local must be a bool"):
        client.hosted_raycast("halo_a", prefer_local="yes")  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="snr must be >= 0.0"):
        client.hosted_raycast("halo_a", snr=-1.0)


def test_gzip_decompression_binary_bytes_multimember_opt_out_and_zip_bomb(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen_accept_encodings: list[str | None] = []

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen_accept_encodings.append(self.headers.get("Accept-Encoding"))
            if self.path == "/api/health":
                # Concatenated two-member gzip stream
                part1 = gzip.compress(b'{"status":')
                part2 = gzip.compress(b'"ok","compressed":true}')
                payload = part1 + part2
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            if self.path == "/api/raw-bytes":
                payload = gzip.compress(b"FITS_BINARY_PAYLOAD_123456")
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Encoding", "x-gzip")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            if self.path == "/api/corrupt-gzip":
                payload = b"\x1f\x8b\x08\x00not-valid-gzip"
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            if self.path == "/api/zip-bomb":
                # Small compressed payload (~40 bytes) expanding to 4096 bytes
                payload = gzip.compress(b"A" * 4096)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
                return
            self.send_response(404)
            self.end_headers()

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            _ = self.rfile.read(length)
            seen_accept_encodings.append(self.headers.get("Accept-Encoding"))
            # Gzipped CGSBIN01 binary payload
            vals = struct.pack("<2d", 1.25, 2.5)
            bin_body = _make_cgsbin01({"available": True, "flux": {"$cgsbin": ["f64", 0, 2]}}, vals)
            payload = gzip.compress(bin_body)
            self.send_response(200)
            self.send_header("Content-Type", client_mod.BINARY_MIME)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd, base_url = _start_mock_server(_Handler)
    try:
        client = CgsClient(base_url)
        # 1. Multi-member gzipped JSON
        assert client.health() == {"status": "ok", "compressed": True}
        # 2. x-gzip raw bytes
        assert client._request_bytes("GET", "/api/raw-bytes") == b"FITS_BINARY_PAYLOAD_123456"
        # 3. Gzipped CGSBIN01 binary hosted_raycast
        bin_res = client.hosted_raycast("tng50_halo_342447", binary=True)
        assert bin_res == {"available": True, "flux": [1.25, 2.5]}
        # 4. Corrupt gzip raises CgsError
        with pytest.raises(CgsError, match="Invalid gzip HTTP response"):
            client._request_json("GET", "/api/corrupt-gzip")
        # 5. Zip bomb exceeding MAX_RESPONSE_BYTES raises CgsError
        monkeypatch.setattr(client_mod, "MAX_RESPONSE_BYTES", 512)
        with pytest.raises(CgsError, match="Decompressed HTTP response exceeded 512 byte limit"):
            client._request_json("GET", "/api/zip-bomb")
        monkeypatch.setattr(client_mod, "MAX_RESPONSE_BYTES", 32 * 1024 * 1024)
        # 6. compress=False omits Accept-Encoding: gzip
        no_gzip_client = CgsClient(base_url, compress=False)
        assert no_gzip_client.health() == {"status": "ok", "compressed": True}
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert seen_accept_encodings[0] == "gzip"
    assert seen_accept_encodings[1] == "gzip"
    assert seen_accept_encodings[2] == "gzip"
    assert "gzip" not in (seen_accept_encodings[-1] or "").lower()


def test_status_probe_refresh_query_forwarding() -> None:
    seen_paths: list[str] = []

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen_paths.append(self.path)
            payload = json.dumps({"ok": True, "path": self.path}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd, base_url = _start_mock_server(_Handler)
    try:
        client = CgsClient(base_url)
        client.backends_status()
        client.backends_status(refresh=True)
        client.toolkit_status("cloudy")
        client.toolkit_status("cloudy", refresh=True)
        client.toolkit_status("prospector", refresh=True)
        client.toolkit_status("skirt", refresh=True)
        client.agama_status(refresh=True)
        client.voigtfit_status(refresh=True)
        client.galapy_status(refresh=True)

        with pytest.raises(ValueError, match="refresh must be a bool"):
            client.toolkit_status("cloudy", refresh="true")  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="refresh must be a bool"):
            client.backends_status(refresh=1)  # type: ignore[arg-type]
    finally:
        httpd.shutdown()
        httpd.server_close()

    assert seen_paths == [
        "/api/backends/status",
        "/api/backends/status?refresh=true",
        "/api/toolkits/cloudy/status",
        "/api/toolkits/cloudy/status?refresh=true",
        "/api/toolkits/prospector/bridge?refresh=true",
        "/api/toolkits/skirt/engines?refresh=true",
        "/api/toolkits/agama/status?refresh=true",
        "/api/toolkits/voigtfit/status?refresh=true",
        "/api/toolkits/galapy/status?refresh=true",
    ]
