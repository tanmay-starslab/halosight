#!/usr/bin/env python3
"""Unit tests for Cosmic Gas Studio Python SDK v2 (`scripts/cgs_live_client.py`).

Compatible with both `python3 -m unittest scripts/test_cgs_live_client.py` and `pytest`.
"""

from __future__ import annotations

import http.server
import json
import math
import os
import socket
import struct
import sys
import threading
import unittest
from typing import Any
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cgs_live_client  # noqa: E402
from cgs_live_client import (  # noqa: E402
    MAX_HTTP_RESPONSE_BYTES,
    MAX_WS_FRAME_PAYLOAD_BYTES,
    MAX_WS_HANDSHAKE_HEADER_BYTES,
    SDK_VERSION,
    CgsClient,
    CgsResult,
    CosmicGasLiveClient,
    _MinimalWebSocket,
    decode_f32_le_base64,
    encode_f32_le_base64,
)


class _RecordingHandler(http.server.BaseHTTPRequestHandler):
    recorded: list[tuple[str, str, Any]] = []

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _reply(self, method: str) -> None:
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b""
        payload = json.loads(raw.decode("utf-8")) if raw else None
        self.recorded.append((method, self.path, payload))

        resp: dict[str, Any] = {
            "ok": True,
            "method": method,
            "path": self.path,
            "echo": payload,
        }
        if self.path == "/api/analysis/radial-profiles":
            resp["shells"] = [
                {"r_mid_kpc": 15.0, "log_nh_median": -3.4, "log_t_median": 5.5},
                {"r_mid_kpc": 45.0, "log_nh_median": -4.1, "log_t_median": 5.8},
            ]
        elif self.path == "/api/voigt/fit":
            resp["converged"] = True
            resp["chi2_red"] = 1.04
            resp["components"] = [
                {"index": 0, "v_center_kms": -22.0, "log10_n_cm2": 14.12, "b_kms": 24.5}
            ]
        body = json.dumps(resp).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        self._reply("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._reply("POST")


class TestCgsClientV2(unittest.TestCase):
    server: http.server.HTTPServer
    thread: threading.Thread
    base_url: str

    @classmethod
    def setUpClass(cls) -> None:
        _RecordingHandler.recorded = []
        cls.server = http.server.HTTPServer(("127.0.0.1", 0), _RecordingHandler)
        port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self) -> None:
        _RecordingHandler.recorded.clear()
        self.client = CgsClient(self.base_url)

    def test_url_normalization_and_alias(self) -> None:
        self.assertEqual(SDK_VERSION, "2.0.0")
        self.assertTrue(issubclass(CgsClient, CosmicGasLiveClient))
        c_http = CgsClient("http://127.0.0.1:19061")
        self.assertEqual(c_http.base_url, "http://127.0.0.1:19061")
        self.assertEqual(c_http.url, "ws://127.0.0.1:19061/ws/live")

        c_ws = CgsClient("ws://127.0.0.1:19061/ws/live")
        self.assertEqual(c_ws.base_url, "http://127.0.0.1:19061")
        self.assertEqual(c_ws.url, "ws://127.0.0.1:19061/ws/live")

    def test_all_observatory_rest_endpoints(self) -> None:
        calls = [
            (self.client.health(), "GET", "/api/health"),
            (self.client.catalogs(), "GET", "/api/catalogs"),
            (self.client.radial_profiles(n_bins=18), "POST", "/api/analysis/radial-profiles"),
            (self.client.disk_ism(fallback_preset="demo-cgm"), "POST", "/api/analysis/galaxy-kinematics"),
            (self.client.hih2(model="BR06"), "POST", "/api/analysis/hih2"),
            (self.client.multi_messenger(nx=64, ny=64), "POST", "/api/projections/map"),
            (self.client.xray_microcalorimeter(instrument="XRISM"), "POST", "/api/xray/microcalorimeter"),
            (self.client.morph_env(mode="morphology"), "POST", "/api/analysis/morphology"),
            (self.client.morph_env(mode="environment"), "POST", "/api/analysis/environment"),
            (self.client.shocks_cavities(mode="shocks"), "POST", "/api/shocks/analyze"),
            (self.client.shocks_cavities(mode="rps"), "POST", "/api/rps/analyze"),
            (self.client.shocks_cavities(mode="cavities"), "POST", "/api/xray/cavities"),
            (self.client.radio_observatory(mode="synchrotron"), "POST", "/api/radio/synchrotron"),
            (self.client.radio_observatory(mode="hi21cm"), "POST", "/api/radio/hi21cm"),
            (self.client.timeseries(action="manifest"), "GET", "/api/timeseries/manifest"),
            (self.client.timeseries(action="frame", epoch=0), "POST", "/api/timeseries/frame"),
            (self.client.lensing(z_l=0.3, z_s=1.5), "POST", "/api/lensing/analyze"),
            (self.client.phase_space(), "POST", "/api/phase-space/analyze"),
            (self.client.voigt_fit({"transitions": []}), "POST", "/api/voigt/fit"),
            (self.client.voigt_aod({"vel_kms": []}), "POST", "/api/voigt/aod"),
            (self.client.voigt_parse_spectrum(preset="demo_cos_ovi"), "POST", "/api/voigt/parse-spectrum"),
            (self.client.voigt_line_catalog(z=0.2), "GET", "/api/voigt/line-catalog?z=0.2"),
            (self.client.nebular_sed(), "POST", "/api/nebular-sed/analyze"),
            (self.client.multisim_compare(field="K"), "POST", "/api/compare/multisim"),
            (self.client.tng_search(simulation="TNG50-1", limit=5), "POST", "/api/tng/search"),
            (self.client.vo_votable(kind="components"), "POST", "/api/vo/votable"),
            (self.client.vo_citations(suite="TNG50-1"), "POST", "/api/vo/citations"),
            (self.client.remote_status(), "GET", "/api/remote/status"),
            (self.client.notebook_status(), "GET", "/api/notebook/status"),
            (self.client.notebook_snippets(), "GET", "/api/notebook/snippets"),
            (self.client.notebook_execute("print(1+1)"), "POST", "/api/notebook/execute"),
            (self.client.set_sightline(impact_b_kpc=35.0, cast_now=True), "POST", "/api/ray/cast"),
        ]

        for res, expected_method, expected_path in calls:
            self.assertIsInstance(res, CgsResult)
            self.assertIsInstance(res, dict)
            self.assertEqual(res["method"], expected_method)
            self.assertEqual(res["path"], expected_path)

    def test_repr_html_and_f32_codec(self) -> None:
        res = CgsResult({"chi2_red": 1.042, "label": "<O VI>"}, title="Voigt Fit", endpoint="/api/voigt/fit")
        rendered = res._repr_html_()
        self.assertIn("Voigt Fit", rendered)
        self.assertIn("&lt;O VI&gt;", rendered)
        self.assertNotIn("<O VI>", rendered)

        b64 = encode_f32_le_base64([1.5, -2.25, 0.0, 42.0])
        decoded = decode_f32_le_base64(b64)
        self.assertEqual(len(decoded), 4)
        self.assertAlmostEqual(decoded[0], 1.5, places=5)
        self.assertAlmostEqual(decoded[1], -2.25, places=5)
        self.assertAlmostEqual(decoded[3], 42.0, places=5)

    def test_numpy_and_astropy_adapters_when_installed(self) -> None:
        prof = self.client.radial_profiles(n_bins=10)
        try:
            import astropy.table  # noqa: F401
        except ImportError:
            pass
        else:
            tbl = prof.to_astropy_table()
            self.assertEqual(len(tbl), 2)
            self.assertIn("r_mid_kpc", tbl.colnames)

        try:
            import numpy as np  # noqa: F401
        except ImportError:
            pass
        else:
            arr_res = CgsResult({"vel_kms": [-100.0, 0.0, 100.0], "flux": [1.0, 0.4, 1.0]})
            arr = arr_res.to_numpy("vel_kms")
            self.assertEqual(arr.shape, (3,))
            all_arrs = arr_res.to_numpy()
            self.assertIn("flux", all_arrs)

    def test_cast_ray_and_set_sightline_send_raycast_api_request_schema(self) -> None:
        res_explicit = self.client.cast_ray(
            origin_kpc=[-150.0, 25.0, 0.0],
            direction=[1.0, 0.0, 0.0],
            length_kpc=300.0,
            redshift=0.2,
            include_samples=False,
        )
        echo_explicit = res_explicit["echo"]
        self.assertIn("ray", echo_explicit)
        self.assertEqual(echo_explicit["ray"]["origin_kpc"], [-150.0, 25.0, 0.0])
        self.assertEqual(echo_explicit["ray"]["direction"], [1.0, 0.0, 0.0])
        self.assertEqual(echo_explicit["ray"]["length_kpc"], 300.0)
        self.assertEqual(echo_explicit["ray"]["redshift"], 0.2)
        self.assertFalse(echo_explicit["include_samples"])

        res_sl = self.client.set_sightline(
            impact_b_kpc=35.0,
            azimuth_deg=30.0,
            inclination_deg=60.0,
            cast_now=True,
            length_kpc=400.0,
        )
        echo_sl = res_sl["echo"]
        self.assertIn("ray", echo_sl)
        ray = echo_sl["ray"]
        self.assertEqual(set(ray.keys()), {"origin_kpc", "direction", "length_kpc"})
        self.assertEqual(len(ray["origin_kpc"]), 3)
        self.assertEqual(len(ray["direction"]), 3)
        self.assertAlmostEqual(ray["length_kpc"], 400.0, places=6)
        # Midpoint of the ray should be at distance impact_b_kpc = 35.0 from origin
        mid = [ray["origin_kpc"][i] + 0.5 * ray["length_kpc"] * ray["direction"][i] for i in range(3)]
        self.assertAlmostEqual(math.sqrt(sum(c * c for c in mid)), 35.0, places=5)

        # Canonical server sightline angle semantics (crates/cgs-server/src/ai_workspace.rs):
        # direction stays in x-z plane [sin(inc), 0, cos(inc)], azimuth rotates impact vector.
        res_canon = self.client.cast_ray(
            impact_b_kpc=50.0,
            azimuth_deg=90.0,
            inclination_deg=60.0,
            length_kpc=400.0,
        )
        ray_canon = res_canon["echo"]["ray"]
        self.assertAlmostEqual(ray_canon["direction"][0], math.sin(math.radians(60.0)), places=6)
        self.assertAlmostEqual(ray_canon["direction"][1], 0.0, places=6)
        self.assertAlmostEqual(ray_canon["direction"][2], math.cos(math.radians(60.0)), places=6)
        mid_canon = [
            ray_canon["origin_kpc"][i] + 0.5 * ray_canon["length_kpc"] * ray_canon["direction"][i]
            for i in range(3)
        ]
        self.assertAlmostEqual(mid_canon[0], 0.0, places=5)
        self.assertAlmostEqual(mid_canon[1], 50.0, places=5)
        self.assertAlmostEqual(mid_canon[2], 0.0, places=5)

    def test_default_token_env_precedence(self) -> None:
        with mock.patch.dict(os.environ, {"CGS_AUTH_TOKEN": "auth-tok", "CGS_LIVE_TOKEN": "live-tok"}, clear=True):
            c = CgsClient(self.base_url)
            self.assertEqual(c.token, "auth-tok")
        with mock.patch.dict(os.environ, {"CGS_LIVE_TOKEN": "live-tok"}, clear=True):
            c = CgsClient(self.base_url)
            self.assertEqual(c.token, "live-tok")
        with mock.patch.dict(os.environ, {}, clear=True):
            c = CgsClient(self.base_url)
            self.assertIsNone(c.token)

    def test_crlf_rejected_in_token_and_path(self) -> None:
        with self.assertRaises(ValueError):
            CgsClient(self.base_url, token="bad\r\nX-Injected: 1")
        with self.assertRaises(ValueError):
            CgsClient(self.base_url, token="bad\ntoken")
        with self.assertRaises(ValueError):
            self.client._http_json("GET", "/api/health\r\nX-Injected: 1")
        with self.assertRaises(ValueError):
            _MinimalWebSocket("ws://127.0.0.1:8790/ws/live\r\nEvil: 1")
        with self.assertRaises(ValueError):
            _MinimalWebSocket("ws://127.0.0.1:8790/ws/live", token="abc\r\ndef")

    def test_ws_and_http_response_caps(self) -> None:
        self.assertEqual(MAX_WS_HANDSHAKE_HEADER_BYTES, 64 * 1024)
        self.assertEqual(MAX_WS_FRAME_PAYLOAD_BYTES, 64 * 1024 * 1024)
        self.assertEqual(MAX_HTTP_RESPONSE_BYTES, 64 * 1024 * 1024)

        # HTTP response cap enforcement
        with mock.patch.object(cgs_live_client, "MAX_HTTP_RESPONSE_BYTES", 8):
            with self.assertRaises(ValueError):
                self.client.health()

        # WS handshake header cap enforcement against local loopback socket
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        port = srv.getsockname()[1]

        def _serve_oversized_headers() -> None:
            conn, _ = srv.accept()
            try:
                conn.recv(4096)
                conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nX-Pad: " + b"A" * (70 * 1024) + b"\r\n\r\n")
            except OSError:
                pass
            finally:
                conn.close()
                srv.close()

        t = threading.Thread(target=_serve_oversized_headers, daemon=True)
        t.start()
        ws = _MinimalWebSocket(f"ws://127.0.0.1:{port}/ws/live", timeout=5.0)
        with self.assertRaises(ValueError):
            ws.connect()
        t.join(timeout=2.0)

        # WS frame payload cap enforcement using fake buffered socket
        ws_frame = _MinimalWebSocket("ws://127.0.0.1:8790/ws/live")
        ws_frame._sock = mock.MagicMock()
        # FIN=1, text opcode=1; unmasked, 64-bit extended length = MAX_WS_FRAME_PAYLOAD_BYTES + 1
        ws_frame._buf = bytearray(
            bytes([0x81, 127]) + struct.pack("!Q", MAX_WS_FRAME_PAYLOAD_BYTES + 1)
        )
        with self.assertRaises(ValueError):
            ws_frame.recv_text()


if __name__ == "__main__":
    unittest.main()
