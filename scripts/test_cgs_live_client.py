#!/usr/bin/env python3
"""Unit tests for HaloSight Python SDK (`scripts/cgs_live_client.py`).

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
        self.assertEqual(SDK_VERSION, "0.8.2")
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

    def test_tng_search_multi_messenger_and_xray_microcalorimeter_schemas(self) -> None:
        # 1. tng_search sends sim, snap, filters: list (never simulation/snapshot/filters:{})
        res_tng = self.client.tng_search(
            simulation="TNG50-1",
            snapshot=99,
            filters=[{"field": "log_mstar", "min": 10.0, "max": 11.5}],
            limit=5,
            offset=2,
            order_by="-mass_stars",
        )
        echo_tng = res_tng["echo"]
        self.assertEqual(echo_tng["sim"], "TNG50-1")
        self.assertEqual(echo_tng["snap"], 99)
        self.assertEqual(echo_tng["filters"], [{"field": "log_mstar", "min": 10.0, "max": 11.5}])
        self.assertEqual(echo_tng["limit"], 5)
        self.assertEqual(echo_tng["offset"], 2)
        self.assertEqual(echo_tng["order_by"], "-mass_stars")
        self.assertNotIn("simulation", echo_tng)
        self.assertNotIn("snapshot", echo_tng)

        with self.assertRaises(TypeError):
            self.client.tng_search(filters={"log_mstar": 10.0})  # type: ignore[arg-type]

        # 2. multi_messenger sends canonical ProjectionMapRequest fields (never preset/nx/ny)
        res_mm = self.client.multi_messenger(
            maps=["xray_sb", "compton_y"],
            size=128,
            view="edge-on",
            half_extent_kpc=500.0,
            demo_scale="icm",
        )
        echo_mm = res_mm["echo"]
        self.assertEqual(
            echo_mm,
            {
                "maps": ["xray_sb", "compton_y"],
                "size": 128,
                "view": "edge-on",
                "half_extent_kpc": 500.0,
                "demo_scale": "icm",
            },
        )
        # Legacy aliases nx/ny/preset map cleanly to size/demo_scale
        res_mm_legacy = self.client.multi_messenger(preset="cgm", nx=64, ny=96)
        echo_mm_legacy = res_mm_legacy["echo"]
        self.assertEqual(echo_mm_legacy, {"size": 96, "demo_scale": "cgm"})
        self.assertNotIn("preset", echo_mm_legacy)
        self.assertNotIn("nx", echo_mm_legacy)
        self.assertNotIn("ny", echo_mm_legacy)

        # 3. xray_microcalorimeter sends canonical XrayMicrocalorimeterRequest fields (no exposure_ks)
        res_xr = self.client.xray_microcalorimeter(
            instrument="XRISM",
            line_complex="fe_k",
            x_kpc=10.0,
            y_kpc=-5.0,
            aperture_kpc=30.0,
            view="xy",
            demo_scale="icm",
        )
        echo_xr = res_xr["echo"]
        self.assertEqual(echo_xr["instrument"], "XRISM")
        self.assertEqual(echo_xr["line_complex"], "fe_k")
        self.assertEqual(echo_xr["aperture_kpc"], 30.0)
        self.assertNotIn("exposure_ks", echo_xr)

    def test_parity_wrappers_toolkits_ai_maps_camels_obs_jwst_and_waves_59b_65b(self) -> None:
        self.assertEqual(len(cgs_live_client.CANONICAL_TOOLKIT_SLUGS), 46)
        self.assertIn("dsps", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("powderday", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("agama", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("smart", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("grizli", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("galapy", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("rascas", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("rbcodes", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("galax", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("halox", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("powderday", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("pyigm", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("pianistpy", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("linetools", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("thor", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("rascas", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("smart", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("voigtfit", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertIn("msaexp", cgs_live_client.CANONICAL_TOOLKIT_SLUGS)
        self.assertEqual(self.client.toolkit_status("msaexp")["path"], "/api/toolkits/msaexp/status")
        self.assertEqual(self.client.toolkit_run("msaexp", {"grating": "prism_clear"})["path"], "/api/toolkits/msaexp/run")

        # Toolkit status routing for /bridge, /engines, and /status
        self.assertEqual(self.client.toolkit_status("prospector")["path"], "/api/toolkits/prospector/bridge")
        self.assertEqual(self.client.toolkit_status("vpfit")["path"], "/api/toolkits/vpfit/bridge")
        self.assertEqual(self.client.toolkit_status("skirt")["path"], "/api/toolkits/skirt/engines")
        self.assertEqual(self.client.toolkit_status("eazy-sextractor")["path"], "/api/toolkits/eazy-sextractor/engines")
        self.assertEqual(self.client.toolkit_status("cloudy")["path"], "/api/toolkits/cloudy/status")
        self.assertEqual(self.client.toolkit_status("galax")["path"], "/api/toolkits/galax/status")
        self.assertEqual(self.client.toolkit_run("galax", {"preset_id": "gd1_chen25"})["path"], "/api/toolkits/galax/run")
        self.assertEqual(self.client.toolkit_run("cloudy", {"log_nh": -3.0})["path"], "/api/toolkits/cloudy/run")

        with self.assertRaises(ValueError):
            self.client.toolkit_status("../health")
        with self.assertRaises(ValueError):
            self.client.cancel_ai_task("../admin")

        # AI workspace, CAMELS, Obs Archive, JWST Nebular, 2D Field Maps, and Waves 59B-65B labs
        endpoint_checks = [
            (self.client.ai_tools(), "GET", "/api/ai/tools"),
            (self.client.ai_execute("raycast", {"impact_kpc": 40.0}), "POST", "/api/ai/execute"),
            (self.client.agent_plan_and_run("Measure OVI"), "POST", "/api/ai/agent/plan-and-run"),
            (self.client.ai_tasks(), "GET", "/api/ai/tasks"),
            (self.client.cancel_ai_task("task-42"), "POST", "/api/ai/tasks/task-42/cancel"),
            (self.client.camels_analyze(set_kind="LH"), "POST", "/api/camels/analyze"),
            (self.client.camels_export(format="csv"), "POST", "/api/camels/export"),
            (self.client.obs_archive_catalog(), "GET", "/api/obs-archive/catalog"),
            (self.client.obs_archive_fetch(target_id="cos-halos-01"), "POST", "/api/obs-archive/fetch"),
            (self.client.jwst_nebular_presets(), "GET", "/api/jwst-nebular/presets"),
            (self.client.jwst_nebular_analyze(preset_id="ceers_z8"), "POST", "/api/jwst-nebular/analyze"),
            (self.client.maps_render(field="nH", n_pix=64), "POST", "/api/maps/render"),
            (self.client.maps_panel_grid(panels=["nH", "T"]), "POST", "/api/maps/panel-grid"),
            (self.client.reionization_analyze(), "POST", "/api/reionization/analyze"),
            (self.client.reionization_benchmarks(), "GET", "/api/reionization/benchmarks"),
            (self.client.reionization_export(), "POST", "/api/reionization/export"),
            (self.client.neutron_star_analyze(), "POST", "/api/neutron-star/analyze"),
            (self.client.neutron_star_benchmarks(), "GET", "/api/neutron-star/benchmarks"),
            (self.client.neutron_star_export(), "POST", "/api/neutron-star/export"),
            (self.client.stellar_evo_analyze(), "POST", "/api/stellar-evo/analyze"),
            (self.client.stellar_evo_benchmarks(), "GET", "/api/stellar-evo/benchmarks"),
            (self.client.stellar_evo_export(), "POST", "/api/stellar-evo/export"),
            (self.client.cmb_analyze(), "POST", "/api/cmb/analyze"),
            (self.client.cmb_benchmarks(), "GET", "/api/cmb/benchmarks"),
            (self.client.cmb_export(), "POST", "/api/cmb/export"),
            (self.client.cosmo_evo_analyze(), "POST", "/api/cosmo-evo/analyze"),
            (self.client.cosmo_evo_benchmarks(), "GET", "/api/cosmo-evo/benchmarks"),
            (self.client.cosmo_evo_scan_dir(), "POST", "/api/cosmo-evo/scan-dir"),
            (self.client.cosmo_evo_export(), "POST", "/api/cosmo-evo/export"),
            (self.client.galactic_dynamics_integrate(), "POST", "/api/galactic-dynamics/integrate"),
            (self.client.galactic_dynamics_benchmarks(), "GET", "/api/galactic-dynamics/benchmarks"),
            (self.client.galactic_dynamics_export(), "POST", "/api/galactic-dynamics/export"),
            (self.client.xray_binary_analyze(), "POST", "/api/xray-binary/analyze"),
            (self.client.xray_binary_benchmarks(), "GET", "/api/xray-binary/benchmarks"),
            (self.client.xray_binary_export(), "POST", "/api/xray-binary/export"),
            (self.client.grb_analyze(), "POST", "/api/grb/analyze"),
            (self.client.grb_benchmarks(), "GET", "/api/grb/benchmarks"),
            (self.client.grb_export(), "POST", "/api/grb/export"),
            (self.client.stellar_wind_analyze(), "POST", "/api/stellar-wind/analyze"),
            (self.client.stellar_wind_benchmarks(), "GET", "/api/stellar-wind/benchmarks"),
            (self.client.stellar_wind_export(), "POST", "/api/stellar-wind/export"),
            (self.client.blazar_neutrino_analyze(), "POST", "/api/blazar-neutrino/analyze"),
            (self.client.blazar_neutrino_benchmarks(), "GET", "/api/blazar-neutrino/benchmarks"),
            (self.client.blazar_neutrino_export(), "POST", "/api/blazar-neutrino/export"),
            (self.client.pdr_analyze(), "POST", "/api/pdr/analyze"),
            (self.client.pdr_benchmarks(), "GET", "/api/pdr/benchmarks"),
            (self.client.pdr_export(), "POST", "/api/pdr/export"),
            (self.client.habitability_analyze(), "POST", "/api/habitability/analyze"),
            (self.client.habitability_benchmarks(), "GET", "/api/habitability/benchmarks"),
            (self.client.habitability_export(), "POST", "/api/habitability/export"),
        ]
        for res, expected_method, expected_path in endpoint_checks:
            self.assertEqual(res["method"], expected_method)
            self.assertEqual(res["path"], expected_path)

        # Binary FITS endpoints return bytes
        raw_maps_fits = self.client.maps_fits(field="nH", n_pix=32)
        raw_2d = self.client.export_fits_2d(field="nH", size=32)
        raw_cube = self.client.export_fits_cube(field="nH", grid_n=16)
        self.assertIsInstance(raw_maps_fits, bytes)
        self.assertIsInstance(raw_2d, bytes)
        self.assertIsInstance(raw_cube, bytes)
        self.assertEqual(json.loads(raw_maps_fits.decode("utf-8"))["path"], "/api/maps/fits")
        self.assertEqual(json.loads(raw_2d.decode("utf-8"))["path"], "/api/export/fits-2d")
        self.assertEqual(json.loads(raw_cube.decode("utf-8"))["path"], "/api/export/fits-cube")

    def test_w63_hardening_branding_ipv6_nan_ws_cleanup_notifications_and_timeout(self) -> None:
        import collections
        import ssl

        # 1. HaloSight branding and backward-compatible alias
        self.assertIs(cgs_live_client.CosmicGasLiveClient, cgs_live_client.HaloSightLiveClient)
        self.assertTrue(issubclass(CgsClient, cgs_live_client.HaloSightLiveClient))

        # 2. Bounded notifications deque
        self.assertIsInstance(self.client.notifications, collections.deque)
        self.assertEqual(self.client.notifications.maxlen, cgs_live_client.MAX_NOTIFICATIONS)

        # 3. IPv6 bracketing and base path preservation
        c_v6 = CgsClient("http://[::1]:8790")
        self.assertEqual(c_v6.base_url, "http://[::1]:8790")
        self.assertEqual(c_v6.url, "ws://[::1]:8790/ws/live")

        c_prefix = CgsClient("https://proxy.example.org:8443/halosight")
        self.assertEqual(c_prefix.base_url, "https://proxy.example.org:8443/halosight")
        self.assertEqual(c_prefix.url, "wss://proxy.example.org:8443/halosight/ws/live")

        # 4. Timeout validation
        for bad_t in (0, -1.0, float("nan"), float("inf"), True):
            with self.assertRaises(ValueError):
                CgsClient("http://127.0.0.1:8790", timeout=bad_t)  # type: ignore[arg-type]

        # 5. NaN/Infinity rejected in JSON serialization
        with self.assertRaises(ValueError):
            self.client._http_json("POST", "/api/test", {"x": float("nan")})
        with self.assertRaises(ValueError):
            self.client._http_bytes("POST", "/api/test", {"x": float("inf")})

        # 6. Legacy preset alias translates to preset_id
        res = self.client.jwst_nebular_analyze(preset="ceers_z8")
        self.assertEqual(res["echo"], {"preset_id": "ceers_z8"})

        # 7. _MinimalWebSocket.connect() closes socket on handshake failure
        fake_sock = mock.MagicMock()
        fake_sock.recv.return_value = b""  # EOF during handshake
        ws = _MinimalWebSocket("ws://127.0.0.1:8790/ws/live")
        with mock.patch("socket.create_connection", return_value=fake_sock):
            with self.assertRaises(ConnectionError):
                ws.connect()
        fake_sock.close.assert_called_once()
        self.assertIsNone(ws._sock)

        # 8. rpc() closes and resets _ws on transport or JSON decode errors
        c_rpc = CgsClient("ws://127.0.0.1:8790/ws/live")
        fake_ws = mock.MagicMock()
        fake_ws.recv_text.return_value = "not-json"
        c_rpc._ws = fake_ws
        with self.assertRaises(json.JSONDecodeError):
            c_rpc.rpc("get_state")
        fake_ws.close.assert_called_once()
        self.assertIsNone(c_rpc._ws)

        # 9. Custom ssl_context accepted and non-idempotent POST is not retried without Idempotency-Key
        ctx = ssl.create_default_context()
        c_tls = CgsClient("https://127.0.0.1:8790", ssl_context=ctx, max_retries=1, retry_backoff_s=0.0)
        self.assertIs(c_tls._ssl_context, ctx)

        c_retry = CgsClient("http://127.0.0.1:8790", max_retries=1, retry_backoff_s=0.0)
        fake_conn_post = mock.MagicMock()
        fake_conn_post.request.side_effect = TimeoutError("timed out")
        with mock.patch("http.client.HTTPConnection", return_value=fake_conn_post):
            with self.assertRaises(TimeoutError):
                c_retry._http_json("POST", "/api/ai/execute", {"tool": "demo"})
        self.assertEqual(fake_conn_post.request.call_count, 1)

        # POST with explicit Idempotency-Key IS retried
        ok_resp = mock.MagicMock()
        ok_resp.status = 200
        ok_resp.read.return_value = b'{"ok": true}'
        fake_conn_idem = mock.MagicMock()
        fake_conn_idem.request.side_effect = [TimeoutError("timed out"), None]
        fake_conn_idem.getresponse.return_value = ok_resp
        with mock.patch("http.client.HTTPConnection", return_value=fake_conn_idem):
            res_idem = c_retry._http_json(
                "POST",
                "/api/ai/execute",
                {"tool": "demo"},
                extra_headers={"Idempotency-Key": "req-123"},
            )
        self.assertEqual(res_idem["ok"], True)
        self.assertEqual(fake_conn_idem.request.call_count, 2)

    def test_binary_payload_decoding_and_negotiation(self) -> None:
        from pathlib import Path
        from scripts._cgs_http_common import BINARY_MIME

        fixture = Path(__file__).resolve().parents[1] / "crates/cgs-server/tests/fixtures/binary_payload"
        raw_bin = (fixture / "payload.bin").read_bytes()
        expected = json.loads((fixture / "payload.json").read_text(encoding="utf-8"))

        bin_resp = mock.MagicMock()
        bin_resp.status = 200
        bin_resp.read.return_value = raw_bin
        bin_resp.getheader.side_effect = lambda k, d=None: BINARY_MIME if k.lower() == "content-type" else d
        fake_conn = mock.MagicMock()
        fake_conn.getresponse.return_value = bin_resp

        c = CgsClient("http://127.0.0.1:8790")
        with mock.patch("http.client.HTTPConnection", return_value=fake_conn):
            res = c.maps_panel_grid({"panels": ["T", "density"]}, binary=True)
        self.assertEqual(dict(res), expected)
        sent_headers = fake_conn.request.call_args.kwargs["headers"]
        self.assertTrue(sent_headers["Accept"].startswith(BINARY_MIME))

    def test_url_validation_rejects_userinfo_control_chars_and_bad_ports(self) -> None:
        from scripts._cgs_http_common import validate_base_url

        for bad in (
            "http://user:pass@127.0.0.1:8790",
            "http://127.0.0.1:99999",
            "http://127.0.0.1:8790?foo=bar",
            "http://127.0.0.1:8790#frag",
            "http://127.0.0.1:8790\x00",
        ):
            with self.assertRaises(ValueError, msg=f"validate_base_url should reject {bad!r}"):
                validate_base_url(bad, allow_query=False)
            with self.assertRaises(ValueError, msg=f"CgsClient should reject {bad!r}"):
                CgsClient(bad)

        with self.assertRaises(ValueError):
            CgsClient("ws://user:pass@127.0.0.1:8790/ws/live")

    def test_ws_unknown_opcode_and_control_frame_and_notification_caps(self) -> None:
        from cgs_live_client import MAX_WS_CONTROL_FRAMES, _MinimalWebSocket

        def _make_frame(opcode: int, payload: bytes = b"") -> bytes:
            return bytes([0x80 | (opcode & 0x0F), len(payload)]) + payload

        # Unknown opcode 0x3 must raise ConnectionError instead of being silently skipped.
        ws = _MinimalWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
        fake_sock = mock.MagicMock()
        ws._sock = fake_sock
        ws._buf = bytearray(_make_frame(0x3, b"x") + _make_frame(0x1, b"hello"))
        with self.assertRaises(ConnectionError):
            ws.recv_text()

        # Exceeding MAX_WS_CONTROL_FRAMES consecutive Pong frames must raise ConnectionError.
        ws2 = _MinimalWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
        ws2._sock = mock.MagicMock()
        ws2._buf = bytearray(_make_frame(0xA, b"") * (MAX_WS_CONTROL_FRAMES + 2))
        with self.assertRaises(ConnectionError):
            ws2.recv_text()

        # Exceeding MAX_SKIPPED_NOTIFICATIONS in rpc() must raise ConnectionError.
        class _FloodWs:
            def send_text(self, _text: str) -> None:
                pass

            def recv_text(self) -> str:
                return json.dumps({"jsonrpc": "2.0", "method": "state_updated", "params": {}})

            def close(self) -> None:
                pass

        c = CgsClient("http://127.0.0.1:8790", timeout=2.0)
        c._ws = _FloodWs()  # type: ignore[assignment]
        with self.assertRaisesRegex(ConnectionError, "skipped notifications"):
            c.rpc("ping")

    def test_create_embed_ticket_and_embed_parity(self) -> None:
        c = CgsClient("http://127.0.0.1:8790", token="secret-auth-tok")
        with mock.patch.object(
            c,
            "create_embed_ticket",
            return_value={"auth_required": True, "ticket": "ticket-abc123", "redeem_path": "/auth/embed"},
        ) as mocked:
            widget = c.embed(workspace="spectra", object_id="cgm-488530", height=500)
        mocked.assert_called_once()
        html_out = widget._repr_html_()
        self.assertIn("/auth/embed?", html_out)
        self.assertIn("ticket=ticket-abc123", html_out)
        self.assertNotIn("secret-auth-tok", html_out)

    def test_rpc_reconnects_once_on_idle_closed_socket(self) -> None:
        class _DeadWs:
            def __init__(self) -> None:
                self.closed = False

            def send_text(self, _text: str) -> None:
                raise ConnectionError("WebSocket closed by server")

            def close(self) -> None:
                self.closed = True

        class _FreshWs:
            def __init__(self) -> None:
                self.last_id: int | None = None

            def send_text(self, text: str) -> None:
                self.last_id = json.loads(text)["id"]

            def recv_text(self) -> str:
                return json.dumps({"jsonrpc": "2.0", "id": self.last_id, "result": {"status": "ok"}})

            def close(self) -> None:
                pass

        c = CgsClient("http://127.0.0.1:8790", token="auth-tok", live_token="live-tok")
        dead = _DeadWs()
        fresh = _FreshWs()
        c._ws = dead  # type: ignore[assignment]

        def _fake_connect() -> CgsClient:
            c._ws = fresh  # type: ignore[assignment]
            return c

        with mock.patch.object(c, "connect", side_effect=_fake_connect) as m_conn:
            res = c.rpc("ping")
        self.assertTrue(dead.closed)
        m_conn.assert_called_once()
        self.assertEqual(res["status"], "ok")

    def test_wave151_157_hi_model_salsa_compat_prefer_upstream_and_local_viz(self) -> None:
        c = CgsClient("http://127.0.0.1:8790")
        calls: list[tuple[str, str, Any]] = []

        def fake_http_json(
            method: str,
            path: str,
            body: Any = None,
            *,
            title: str = "",
            binary: bool = False,
        ) -> Any:
            calls.append((method, path, body))
            return {"ok": True}

        with mock.patch.object(c, "_http_json", side_effect=fake_http_json):
            c.cast_ray(hi_model="cloudy", include_absorbers=True, salsa_compat=True)
            self.assertEqual(calls[-1][1], "/api/ray/cast")
            self.assertEqual(calls[-1][2]["hi_model"], "cloudy")
            self.assertTrue(calls[-1][2]["include_absorbers"])
            self.assertEqual(calls[-1][2]["spice"], {"salsa_compat": True})

            c.toolkit_run("colossus", {}, prefer_upstream=True, engine_mode="upstream")
            self.assertEqual(calls[-1][1], "/api/toolkits/colossus/run")
            self.assertEqual(calls[-1][2], {"prefer_upstream": True, "engine_mode": "upstream"})

            c.toolkit_upstream("bagpipes", {"preset_id": "highz"})
            self.assertEqual(calls[-1][1], "/api/toolkits/bagpipes/upstream")
            self.assertEqual(calls[-1][2], {"preset_id": "highz"})

            c.local_viz_manifest(n=64, model="c23-fg20", object_id="cgm-488530")
            self.assertEqual(calls[-1][0], "GET")
            self.assertTrue(calls[-1][1].startswith("/api/local-viz/manifest_v2.json?"))
            self.assertIn("n=64", calls[-1][1])
            self.assertIn("model=c23-fg20", calls[-1][1])

            with self.assertRaises(ValueError):
                c.cast_ray(hi_model="bogus")
            with self.assertRaises(ValueError):
                c.toolkit_run("colossus", {}, engine_mode="bad")
            with self.assertRaises(ValueError):
                c.local_viz_manifest(n=8)


if __name__ == "__main__":
    unittest.main()
