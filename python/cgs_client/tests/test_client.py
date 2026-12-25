"""Unit & live-server integration tests for `cgs_client` (Wave 33)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any
from unittest import mock

import pytest

# Ensure package importable without editable install
SDK_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = SDK_ROOT.parents[1]
if str(SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(SDK_ROOT))

from cgs_client import CgsClient, CgsError  # noqa: E402
from cgs_client.client import (  # noqa: E402
    _StdlibWebSocket,
    _decode_f32_le_b64,
    _encode_f32_le_b64,
)


def test_encode_decode_f32_roundtrip_pure_python_and_numpy() -> None:
    cube_list = [[[1.0, 2.0], [3.0, 4.0]], [[5.0, 6.0], [7.0, 8.0]]]
    b64, shape = _encode_f32_le_b64(cube_list)
    assert shape == (2, 2, 2)
    decoded = _decode_f32_le_b64(b64, shape=None, as_numpy=False)
    assert decoded == [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0]

    np = pytest.importorskip("numpy")
    arr = np.arange(24, dtype=np.float32).reshape(2, 3, 4)
    b64_np, shape_np = _encode_f32_le_b64(arr)
    assert shape_np == (2, 3, 4)
    decoded_np = _decode_f32_le_b64(b64_np, shape=(6, 4), as_numpy=True)
    assert decoded_np.shape == (6, 4)
    assert float(decoded_np[0, 0]) == 0.0
    assert float(decoded_np[-1, -1]) == 23.0


def test_client_rest_mock_payloads() -> None:
    client = CgsClient("http://127.0.0.1:19999")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        if path == "/api/health":
            return {"status": "ok", "engine": "cgs-core-rust", "version": "0.1.0"}
        if path == "/api/trident/load-lightray":
            return {"status": "ok", "num_cells_intersected": 12, "spectra": []}
        if path == "/api/ifu/load":
            return {"status": "ok", "metadata": {"nx": 64, "ny": 64, "nspec": 64}}
        return {"status": "ok"}

    with mock.patch.object(client, "_request_json", side_effect=fake_request):
        assert client.health()["status"] == "ok"
        assert client.load_trident_lightray("/tmp/ray.h5")["num_cells_intersected"] == 12
        assert client.load_ifu(demo="muse_halpha")["metadata"]["nx"] == 64

    assert [c[1] for c in calls] == [
        "/api/health",
        "/api/trident/load-lightray",
        "/api/ifu/load",
    ]


def test_trident_bridge_extract_lightray_h5(tmp_path: Path) -> None:
    """Verify scripts/tng_catalog_bridge.py --extract-lightray on a realistic mock Trident .h5."""
    h5py = pytest.importorskip("h5py")
    np = pytest.importorskip("numpy")

    h5_path = tmp_path / "mock_trident_lightray.h5"
    n = 25
    with h5py.File(h5_path, "w") as f:
        f.attrs["current_redshift"] = 0.25
        g = f.create_group("grid")
        dl = g.create_dataset("dl", data=np.full(n, 4.0 * 3.085677581491367e21))
        dl.attrs["units"] = "cm"
        dens = g.create_dataset("density", data=np.full(n, 2.2e-28))
        dens.attrs["units"] = "g/cm**3"
        temp = g.create_dataset("temperature", data=np.full(n, 3.0e5))
        temp.attrs["units"] = "K"
        g.create_dataset("metallicity", data=np.full(n, 0.00635))  # 0.5 Zsun
        vel = g.create_dataset("velocity_los", data=np.linspace(-120e5, 120e5, n))
        vel.attrs["units"] = "cm/s"
        g.create_dataset("O_p5_number_density", data=np.full(n, 1.5e-8))
        g.create_dataset("H_p0_number_density", data=np.full(n, 2.0e-7))

    bridge = REPO_ROOT / "scripts" / "tng_catalog_bridge.py"
    proc = subprocess.run(
        [sys.executable, str(bridge), "--extract-lightray", str(h5_path)],
        capture_output=True,
        text=True,
        check=True,
    )
    payload = json.loads(proc.stdout)
    assert payload["layout"] == "trident_grid"
    assert abs(payload["redshift"] - 0.25) < 1e-6
    assert len(payload["dl_kpc"]) == n
    assert abs(payload["dl_kpc"][0] - 4.0) < 1e-3
    assert abs(payload["v_los_kms"][0] - (-120.0)) < 1e-3
    assert abs(payload["z_zsun"][0] - 0.5) < 1e-3
    assert payload["nh_cm3"][0] > 5e-5 and payload["nh_cm3"][0] < 2e-4
    assert "O_p5_number_density" in payload["precomputed_ions"]
    assert "H_p0_number_density" in payload["precomputed_ions"]


@pytest.mark.skipif(
    not os.environ.get("CGS_TEST_SERVER_URL"),
    reason="Set CGS_TEST_SERVER_URL=http://127.0.0.1:19003 to run live-server integration tests",
)
def test_live_server_end_to_end_sdk(tmp_path: Path) -> None:
    """Full live-server round-trip against running cgs-server."""
    np = pytest.importorskip("numpy")
    h5py = pytest.importorskip("h5py")
    base_url = os.environ["CGS_TEST_SERVER_URL"]

    with CgsClient(base_url) as cgs:
        h = cgs.health()
        assert h["status"] == "ok"

        objs = cgs.list_objects(scale="CGM")
        assert isinstance(objs, dict)

        # 1. Push a 3D NumPy volume & cast a ray through it
        vol = np.full((8, 8, 8), 1.5e-3, dtype=np.float32)
        pushed = cgs.push_numpy_volume(vol, name="sdk-live-cube", field_name="nh", half_extent_kpc=60.0)
        assert pushed["status"] == "ok"
        assert pushed["num_cells"] == 512

        ray = cgs.cast_ray(
            origin_kpc=[-50.0, 0.0, 0.0],
            direction=[1.0, 0.0, 0.0],
            length_kpc=100.0,
            resolving_power=20_000.0,
            snr=30.0,
        )
        assert len(ray["spectra"]) == 16
        assert ray["total_nh_cm2"] > 0.0

        # 2. Radial profiles
        prof = cgs.radial_profiles(n_bins=12)
        assert "shells" in prof or "bins" in prof or isinstance(prof, dict)

        # 3. Trident .h5 LightRay upload -> 16-ion Voigt spectra
        h5_path = tmp_path / "live_trident_ray.h5"
        with h5py.File(h5_path, "w") as f:
            f.attrs["current_redshift"] = 0.2
            g = f.create_group("grid")
            dl = g.create_dataset("dl", data=np.full(16, 3.0 * 3.085677581491367e21))
            dl.attrs["units"] = "cm"
            dens = g.create_dataset("density", data=np.full(16, 3.0e-28))
            dens.attrs["units"] = "g/cm**3"
            g.create_dataset("temperature", data=np.full(16, 2.8e5))
            g.create_dataset("metallicity", data=np.full(16, 0.005))
            v = g.create_dataset("velocity_los", data=np.linspace(-80e5, 80e5, 16))
            v.attrs["units"] = "cm/s"
            g.create_dataset("O_p5_number_density", data=np.full(16, 2.0e-8))

        tr_res = cgs.load_trident_lightray(str(h5_path), model="c17-fg11")
        assert tr_res["status"] == "ok"
        assert len(tr_res["spectra"]) == 16
        assert tr_res["num_cells_intersected"] == 16

        # 4. 3D FITS IFU Demo MUSE disk + Moments + Spaxel
        ifu = cgs.load_ifu(demo="muse_halpha", sigma_clip=2.0)
        assert ifu["metadata"]["nx"] == 64
        moms = cgs.ifu_moments(ch_min=4, ch_max=32, channel=17, sigma_clip=2.5)
        assert moms["valid_spaxels"] > 300
        sp = cgs.ifu_spaxel(32, 32, box_radius=1)
        assert sp["npix_averaged"] == 9
        assert sp["peak_flux"] > 5.0

        # 5. Live /ws/live JSON-RPC 2.0 camera + frame round-trip
        cam = cgs.set_camera(preset="iso", projection="perspective", fov=42.0)
        assert isinstance(cam, dict)
        frame = cgs.get_frame(nx=24, ny=24, as_numpy=True)
        assert "value" in frame
        assert frame["value"].shape == (24, 24)


def test_client_url_validation_and_env_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    for bad_url in [
        "file:///etc/passwd",
        "ftp://127.0.0.1:8790",
        "javascript:alert(1)",
        "http://",
        "not-a-url",
    ]:
        with pytest.raises(ValueError):
            CgsClient(bad_url)

    monkeypatch.delenv("CGS_URL", raising=False)
    monkeypatch.delenv("CGS_AUTH_TOKEN", raising=False)
    monkeypatch.delenv("CGS_LIVE_TOKEN", raising=False)
    c_default = CgsClient()
    assert c_default.base_url == "http://127.0.0.1:8790"
    assert c_default.token is None

    monkeypatch.setenv("CGS_URL", "http://127.0.0.1:9999/")
    monkeypatch.setenv("CGS_LIVE_TOKEN", "live-tok")
    c_live = CgsClient()
    assert c_live.base_url == "http://127.0.0.1:9999"
    assert c_live.token == "live-tok"

    monkeypatch.setenv("CGS_AUTH_TOKEN", "auth-tok")
    c_auth = CgsClient()
    assert c_auth.token == "auth-tok"


def test_client_redirect_blocked_size_capped_and_errors_wrapped(monkeypatch: pytest.MonkeyPatch) -> None:
    import http.server
    import threading
    from cgs_client import client as client_mod

    monkeypatch.setattr(client_mod, "MAX_RESPONSE_BYTES", 1024)

    class _Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/redirect-evil":
                self.send_response(302)
                self.send_header("Location", "http://example.invalid/steal-token")
                self.end_headers()
            elif self.path == "/oversized":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b"x" * 2048)
            elif self.path == "/bad-json":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b"{not-json")
            else:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"status": "ok"}')

    httpd = http.server.HTTPServer(("127.0.0.1", 0), _Handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        c = CgsClient(f"http://127.0.0.1:{port}", token="secret-bearer", timeout=5.0)

        with pytest.raises(CgsError) as exc_redir:
            c._request_json("GET", "/redirect-evil")
        assert exc_redir.value.status == 302
        assert "Blocked cross-origin redirect" in exc_redir.value.message

        with pytest.raises(CgsError, match="exceeded"):
            c._request_json("GET", "/oversized")

        with pytest.raises(CgsError, match="Invalid JSON"):
            c._request_json("GET", "/bad-json")

        # Transport errors (URLError / OSError / TimeoutError) are wrapped in CgsError
        with mock.patch.object(c._opener, "open", side_effect=TimeoutError("timed out")):
            with pytest.raises(CgsError, match="Transport error"):
                c.health()

        with mock.patch.object(c._opener, "open", side_effect=OSError("boom")):
            with pytest.raises(CgsError, match="Transport error"):
                c.health()
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_websocket_crlf_handshake_cap_frame_cap_and_socket_cleanup() -> None:
    import struct

    # 1. CRLF injection rejected in path and token before opening any socket
    ws_bad_path = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live")
    ws_bad_path.path = "/ws/live\r\nX-Injected: 1"
    with pytest.raises(ValueError, match="CR or LF"):
        ws_bad_path.connect()

    ws_bad_tok = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", token="abc\r\nEvil: 1")
    with pytest.raises(ValueError, match="CR or LF"):
        ws_bad_tok.connect()

    # 2. Handshake header buffer cap closes socket (no leak)
    class _FakeSock:
        def __init__(self, chunks: list[bytes]) -> None:
            self._chunks = list(chunks)
            self.closed = False

        def settimeout(self, t: float) -> None:
            return

        def sendall(self, data: bytes) -> None:
            return

        def recv(self, n: int) -> bytes:
            return self._chunks.pop(0) if self._chunks else b""

        def close(self) -> None:
            self.closed = True

    oversized_sock = _FakeSock([b"X" * 8192] * 12)
    ws_hdr = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live")
    with mock.patch("socket.create_connection", return_value=oversized_sock):
        with pytest.raises(ConnectionError, match="handshake headers exceeded"):
            ws_hdr.connect()
    assert oversized_sock.closed is True
    assert ws_hdr._sock is None

    # 3. Failed status code closes socket cleanly
    reject_sock = _FakeSock([b"HTTP/1.1 403 Forbidden\r\n\r\n"])
    ws_rej = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live")
    with mock.patch("socket.create_connection", return_value=reject_sock):
        with pytest.raises(PermissionError, match="403"):
            ws_rej.connect()
    assert reject_sock.closed is True
    assert ws_rej._sock is None

    # 4. Oversized frame payload length rejected before reading payload
    ws_frame = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live")
    frame_sock = _FakeSock([])
    ws_frame._sock = frame_sock
    # FIN=1, opcode=1 (text), unmasked, length=127 -> 8-byte extended length = 64 MiB
    ws_frame._buf.extend(bytes([0x81, 127]) + struct.pack("!Q", 64 * 1024 * 1024))
    with pytest.raises(ConnectionError, match="exceeds"):
        ws_frame.recv_text()
    assert frame_sock.closed is True
    assert ws_frame._sock is None


def test_rpc_resets_ws_on_transport_error_and_bounds_notifications() -> None:
    import collections

    c = CgsClient("http://127.0.0.1:8790")
    assert isinstance(c.notifications, collections.deque)
    assert c.notifications.maxlen == 1000
    for i in range(1200):
        c.notifications.append({"i": i})
    assert len(c.notifications) == 1000
    assert c.notifications[0] == {"i": 200}

    closed_flags: list[bool] = []

    class _FlakyWs:
        def __init__(self, fail: bool) -> None:
            self.fail = fail

        def connect(self) -> None:
            return

        def send_text(self, text: str) -> None:
            self._last_id = json.loads(text)["id"]

        def recv_text(self) -> str:
            if self.fail:
                raise ConnectionError("broken pipe")
            return json.dumps({"jsonrpc": "2.0", "id": self._last_id, "result": {"ok": True}})

        def close(self) -> None:
            closed_flags.append(True)

    ws_instances = [_FlakyWs(fail=True), _FlakyWs(fail=False)]
    with mock.patch("cgs_client.client._StdlibWebSocket", side_effect=ws_instances):
        with pytest.raises(ConnectionError, match="broken pipe"):
            c.get_live_state()
        assert c._ws is None
        assert len(closed_flags) == 1

        # Next call reconnects cleanly using second instance
        res = c.get_live_state()
        assert res == {"ok": True}
        assert c._ws is not None


def test_new_typed_sdk_wrappers_and_slug_validation() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True, "path": path}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.agent_plan_and_run("Measure OVI", tool_policy="auto_readonly", confirmed=True, max_steps=3)
        c.ai_tools()
        c.ai_execute("raycast", {"impact_kpc": 50.0}, policy="auto_readonly", confirmed=False)
        c.ai_tasks()
        c.cancel_ai_task("task-123")
        c.camels_analyze({"set_kind": "LH", "a_agn1": 2.0})
        c.camels_export(format="csv")
        c.obs_archive_catalog()
        c.obs_archive_fetch(target_id="cos-halos-01")
        c.jwst_nebular_analyze(preset="ceers_z8")
        c.toolkit_status("cloudy")
        c.toolkit_run("rebound", {"n_steps": 100})

    assert [(m, p) for m, p, _ in calls] == [
        ("POST", "/api/ai/agent/plan-and-run"),
        ("GET", "/api/ai/tools"),
        ("POST", "/api/ai/execute"),
        ("GET", "/api/ai/tasks"),
        ("POST", "/api/ai/tasks/task-123/cancel"),
        ("POST", "/api/camels/analyze"),
        ("POST", "/api/camels/export"),
        ("GET", "/api/obs-archive/catalog"),
        ("POST", "/api/obs-archive/fetch"),
        ("POST", "/api/jwst-nebular/analyze"),
        ("GET", "/api/toolkits/cloudy/status"),
        ("POST", "/api/toolkits/rebound/run"),
    ]
    assert calls[0][2]["goal"] == "Measure OVI"
    assert calls[0][2]["confirmed"] is True

    # Slug / path traversal rejection
    for bad_slug in ["../health", "cloudy/../x", "CLOUDY", "bad slug", "", "a.b"]:
        with pytest.raises(ValueError, match="Invalid toolkit_id"):
            c.toolkit_status(bad_slug)
        with pytest.raises(ValueError, match="Invalid toolkit_id"):
            c.toolkit_run(bad_slug, {})

    for bad_task in ["../admin", "a/b", ""]:
        with pytest.raises(ValueError, match="Invalid task_id"):
            c.cancel_ai_task(bad_task)


def test_toolkit_status_routes_all_45_toolkits_including_bridge_and_engines() -> None:
    from cgs_client import CANONICAL_TOOLKIT_SLUGS, TOOLKIT_STATUS_SUBPATH

    assert len(CANONICAL_TOOLKIT_SLUGS) == 46
    assert "dsps" in CANONICAL_TOOLKIT_SLUGS
    assert "powderday" in CANONICAL_TOOLKIT_SLUGS
    assert "agama" in CANONICAL_TOOLKIT_SLUGS
    assert "smart" in CANONICAL_TOOLKIT_SLUGS
    assert "grizli" in CANONICAL_TOOLKIT_SLUGS
    assert "galapy" in CANONICAL_TOOLKIT_SLUGS
    assert "rascas" in CANONICAL_TOOLKIT_SLUGS
    assert "rbcodes" in CANONICAL_TOOLKIT_SLUGS
    assert "galax" in CANONICAL_TOOLKIT_SLUGS
    assert "halox" in CANONICAL_TOOLKIT_SLUGS
    assert "powderday" in CANONICAL_TOOLKIT_SLUGS
    assert "msaexp" in CANONICAL_TOOLKIT_SLUGS
    assert "pyigm" in CANONICAL_TOOLKIT_SLUGS
    assert "pianistpy" in CANONICAL_TOOLKIT_SLUGS
    assert "linetools" in CANONICAL_TOOLKIT_SLUGS
    assert "thor" in CANONICAL_TOOLKIT_SLUGS
    assert "rascas" in CANONICAL_TOOLKIT_SLUGS
    assert "smart" in CANONICAL_TOOLKIT_SLUGS
    assert "voigtfit" in CANONICAL_TOOLKIT_SLUGS
    assert TOOLKIT_STATUS_SUBPATH == {
        "prospector": "bridge",
        "vpfit": "bridge",
        "skirt": "engines",
        "eazy-sextractor": "engines",
    }

    c = CgsClient("http://127.0.0.1:8790")
    seen_paths: list[str] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        assert method == "GET"
        seen_paths.append(path)
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        for slug in CANONICAL_TOOLKIT_SLUGS:
            c.toolkit_status(slug)

    assert "/api/toolkits/prospector/bridge" in seen_paths
    assert "/api/toolkits/vpfit/bridge" in seen_paths
    assert "/api/toolkits/voigtfit/status" in seen_paths
    assert "/api/toolkits/skirt/engines" in seen_paths
    assert "/api/toolkits/eazy-sextractor/engines" in seen_paths
    assert "/api/toolkits/cloudy/status" in seen_paths
    assert "/api/toolkits/dsps/status" in seen_paths
    assert "/api/toolkits/galapy/status" in seen_paths
    assert "/api/toolkits/rbcodes/status" in seen_paths
    assert "/api/toolkits/galax/status" in seen_paths
    assert "/api/toolkits/halox/status" in seen_paths
    assert "/api/toolkits/powderday/status" in seen_paths
    assert "/api/toolkits/grizli/status" in seen_paths
    assert "/api/toolkits/msaexp/status" in seen_paths
    assert "/api/toolkits/pyigm/status" in seen_paths
    assert "/api/toolkits/pianistpy/status" in seen_paths
    assert "/api/toolkits/linetools/status" in seen_paths
    assert "/api/toolkits/rascas/status" in seen_paths
    assert "/api/toolkits/smart/status" in seen_paths
    assert "/api/toolkits/thor/status" in seen_paths
    assert "/api/toolkits/voigtfit/status" in seen_paths
    assert "/api/toolkits/agama/status" in seen_paths
    assert "/api/toolkits/grizli/status" in seen_paths
    assert "/api/toolkits/smart/status" in seen_paths
    assert len(seen_paths) == 46

    # Convenience methods rbcodes_status() and rbcodes_run()
    rb_calls: list[tuple[str, str, Any]] = []

    def fake_rb_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        rb_calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_rb_request):
        c.rbcodes_status()
        c.rbcodes_run(preset_id="hires_mgii_outflow", continuum_basis="chebyshev")

    assert rb_calls == [
        ("GET", "/api/toolkits/rbcodes/status", None),
        (
            "POST",
            "/api/toolkits/rbcodes/run",
            {"preset_id": "hires_mgii_outflow", "continuum_basis": "chebyshev"},
        ),
    ]

    run_calls: list[tuple[str, str, Any]] = []

    def fake_run(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        run_calls.append((method, path, body))
        return {"z_spec": 7.2}

    with mock.patch.object(c, "_request_json", side_effect=fake_run):
        c.msaexp_status()
        c.run_msaexp(grating="prism_clear", true_redshift=7.2)
        c.grizli_status()
        c.grizli_run(grism="niriss_gr150r", z_true=1.85)

    assert run_calls[0] == ("GET", "/api/toolkits/msaexp/status", None)
    assert run_calls[1] == (
        "POST",
        "/api/toolkits/msaexp/run",
        {"grating": "prism_clear", "true_redshift": 7.2},
    )
    assert run_calls[2] == ("GET", "/api/toolkits/grizli/status", None)
    assert run_calls[3] == (
        "POST",
        "/api/toolkits/grizli/run",
        {"grism": "niriss_gr150r", "z_true": 1.85},
    )


def test_smart_convenience_methods() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.smart_status()
        c.run_smart(preset_id="ceers_obscured_agn", redshift=2.4)

    assert calls == [
        ("GET", "/api/toolkits/smart/status", None),
        ("POST", "/api/toolkits/smart/run", {"preset_id": "ceers_obscured_agn", "redshift": 2.4}),
    ]


def test_galapy_convenience_methods() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.galapy_status()
        c.run_galapy(preset_id="highz_dsfg", redshift=2.5, sfh_kind="in_situ")

    assert calls == [
        ("GET", "/api/toolkits/galapy/status", None),
        (
            "POST",
            "/api/toolkits/galapy/run",
            {"preset_id": "highz_dsfg", "redshift": 2.5, "sfh_kind": "in_situ"},
        ),
    ]


def test_galax_client_methods_route_correctly() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"engine": "cgs-core::galax-symplectic"}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.galax_status()
        c.galax_run(preset_id="gd1_chen25", integrator="yoshida4")

    assert calls == [
        ("GET", "/api/toolkits/galax/status", None),
        ("POST", "/api/toolkits/galax/run", {"preset_id": "gd1_chen25", "integrator": "yoshida4"}),
    ]


def test_rascas_convenience_methods() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.rascas_status()
        c.run_rascas(preset_id="muse_lya_outflow_z3", redshift=3.15)

    assert calls == [
        ("GET", "/api/toolkits/rascas/status", None),
        ("POST", "/api/toolkits/rascas/run", {"preset_id": "muse_lya_outflow_z3", "redshift": 3.15}),
    ]


def test_thor_convenience_methods() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.thor_status()
        c.run_thor(preset_id="lya_outflow_shell", v_exp_kms=200.0)

    assert calls == [
        ("GET", "/api/toolkits/thor/status", None),
        ("POST", "/api/toolkits/thor/run", {"preset_id": "lya_outflow_shell", "v_exp_kms": 200.0}),
    ]


def test_pyigm_client_methods_route_correctly() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.pyigm_status()
        c.run_pyigm(cddf_model="inoue2014", redshift=3.0)

    assert calls[0] == ("GET", "/api/toolkits/pyigm/status", None)
    assert calls[1] == ("POST", "/api/toolkits/pyigm/run", {"cddf_model": "inoue2014", "redshift": 3.0})


def test_halox_client_status_and_run_helpers() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"engine": "halox-rust-autodiff"}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.halox_status()
        c.halox_run({"preset_id": "planck18_z0"}, sigma8=0.8111, mdef="200m")

    assert calls == [
        ("GET", "/api/toolkits/halox/status", None),
        ("POST", "/api/toolkits/halox/run", {"preset_id": "planck18_z0", "sigma8": 0.8111, "mdef": "200m"}),
    ]


def test_dsps_client_status_and_run_helpers() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"preset_id": "mw_starforming_z0"}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.dsps_status()
        c.dsps_run({"preset_id": "quenched_elliptical_z05"}, lgm_crit=11.9, a_v=0.2)

    assert calls == [
        ("GET", "/api/toolkits/dsps/status", None),
        ("POST", "/api/toolkits/dsps/run", {"preset_id": "quenched_elliptical_z05", "lgm_crit": 11.9, "a_v": 0.2}),
    ]


def test_powderday_client_status_and_run_helpers() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"engine": "powderday-firefly-rust-v1"}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.powderday_status()
        c.powderday_run({"preset_id": "fire2_m12i_z0"}, sfr_msun_yr=12.5, dust_law="calzetti")

    assert calls == [
        ("GET", "/api/toolkits/powderday/status", None),
        ("POST", "/api/toolkits/powderday/run", {"preset_id": "fire2_m12i_z0", "sfr_msun_yr": 12.5, "dust_law": "calzetti"}),
    ]


def test_pianistpy_client_methods() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.pianistpy_status()
        c.pianistpy_run(profile="dehnen", dehnen_gamma=1.5, anisotropy="cuddeford", beta_0=0.25)

    assert calls[0] == ("GET", "/api/toolkits/pianistpy/status", None)
    assert calls[1] == (
        "POST",
        "/api/toolkits/pianistpy/run",
        {"profile": "dehnen", "dehnen_gamma": 1.5, "anisotropy": "cuddeford", "beta_0": 0.25},
    )


def test_agama_client_methods() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.agama_status()
        c.agama_run(df_kind="double_power_law", halo_mass_msun=1.2e12, n_iterations=6, n_particles=256)

    assert calls[0] == ("GET", "/api/toolkits/agama/status", None)
    assert calls[1] == (
        "POST",
        "/api/toolkits/agama/run",
        {"df_kind": "double_power_law", "halo_mass_msun": 1.2e12, "n_iterations": 6, "n_particles": 256},
    )


def test_linetools_convenience_methods() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.linetools_status()
        c.run_linetools(preset_id="cos_halos_lstar", z_abs=0.226)

    assert calls == [
        ("GET", "/api/toolkits/linetools/status", None),
        ("POST", "/api/toolkits/linetools/run", {"preset_id": "cos_halos_lstar", "z_abs": 0.226}),
    ]


def test_voigtfit_client_helpers_route_correctly() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.voigtfit_status()
        c.voigtfit_run(preset_id="dla_z25", z_sys=2.5, resolving_power=45000.0, snr=40.0, run_lm_fit=True)

    assert calls[0] == ("GET", "/api/toolkits/voigtfit/status", None)
    assert calls[1] == (
        "POST",
        "/api/toolkits/voigtfit/run",
        {"preset_id": "dla_z25", "z_sys": 2.5, "resolving_power": 45000.0, "snr": 40.0, "run_lm_fit": True},
    )


def test_load_snapshot_demo_and_load_catalog_schemas() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"status": "ok"}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        # Demo load without positional path forwards path_or_preset + max_cells
        c.load_snapshot(demo="demo-cgm", max_cells=50_000)
        c.load_snapshot("/data/snap.hdf5", max_cells=25_000)
        # Catalog load wraps singular str into paths list and supports sequences / demo_bundle
        c.load_catalog("/data/cat.hdf5", snapshot=99, max_rows=5000)
        c.load_catalog(["/data/a.hdf5", "/data/b.hdf5"], append=True)
        c.load_catalog(demo_bundle="tng50-supp")

    assert calls[0] == ("POST", "/api/snapshot/open", {"path_or_preset": "demo-cgm", "max_cells": 50_000})
    assert calls[1] == ("POST", "/api/simulation/open", {"path": "/data/snap.hdf5", "max_cells": 25_000})
    assert calls[2] == ("POST", "/api/catalog/load", {"max_rows": 5000, "paths": ["/data/cat.hdf5"], "snapshot": 99})
    assert calls[3] == ("POST", "/api/catalog/load", {"max_rows": 100_000, "paths": ["/data/a.h5".replace("a.h5", "a.hdf5"), "/data/b.hdf5"], "append": True})
    assert calls[4] == ("POST", "/api/catalog/load", {"max_rows": 100_000, "demo_bundle": "tng50-supp"})

    with pytest.raises(ValueError, match="requires either 'path' or 'demo'"):
        c.load_snapshot()
    with pytest.raises(ValueError, match="requires 'path'"):
        c.load_catalog()


def test_radial_profiles_list_objects_and_set_camera_schema_parity() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    rest_calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        rest_calls.append((method, path, body))
        if path == "/api/catalogs":
            return {
                "atlases": [
                    {"scale": "CGM", "slug": "cgm"},
                    {"scale": "ICM", "slug": "icm"},
                ],
                "active_snapshot": None,
                "demo_presets": [
                    {"id": "demo-cgm", "scale": "CGM"},
                    {"id": "demo-icm", "scale": "ICM"},
                ],
            }
        return {"bins": []}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        c.radial_profiles(
            n_bins=16,
            demo_scale="icm",
            r_min_kpc=5.0,
            r_max_kpc=1200.0,
            r200c_kpc=1500.0,
            r500c_kpc=1000.0,
            m200c_msun=1e14,
            mstar_msun=1e12,
            engine_mode="rust",
        )
        objs = c.list_objects(scale="CGM")

    assert rest_calls[0][1] == "/api/analysis/radial-profiles"
    rp_body = rest_calls[0][2]
    assert rp_body["demo_scale"] == "icm"
    assert rp_body["r200c_kpc"] == 1500.0
    assert rp_body["engine_mode"] == "rust"
    assert "scale" not in rp_body
    assert "object_id" not in rp_body
    assert "suite" not in rp_body

    assert [a["slug"] for a in objs["atlases"]] == ["cgm"]
    assert [p["id"] for p in objs["demo_presets"]] == ["demo-cgm"]

    rpc_calls: list[tuple[str, Any]] = []

    def fake_rpc(method: str, params: Any = None) -> Any:
        rpc_calls.append((method, params))
        return {"ok": True, "method": method}

    with mock.patch.object(c, "_rpc", side_effect=fake_rpc):
        c.set_camera(preset="iso", fov=40.0, start_dist=0.1, dist_max=0.9, sequence=7)
        c.set_camera(start_dist=0.2, dist_max=0.8, sequence=9)
        c.set_projection_bounds(start_dist=0.05, dist_max=0.95)

    assert rpc_calls == [
        ("set_camera", {"preset": "iso", "fov": 40.0, "sequence": 7}),
        ("set_projection_bounds", {"start_dist": 0.1, "dist_max": 0.9}),
        ("set_projection_bounds", {"start_dist": 0.2, "dist_max": 0.8, "sequence": 9}),
        ("set_projection_bounds", {"start_dist": 0.05, "dist_max": 0.95}),
    ]


def test_maps_and_jwst_presets_wrappers() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    json_calls: list[tuple[str, str, Any]] = []
    bytes_calls: list[tuple[str, str, Any]] = []

    def fake_json(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        json_calls.append((method, path, body))
        return {"ok": True}

    def fake_bytes(method: str, path: str, body: Any = None, query: Any = None, accept: str = "") -> bytes:
        bytes_calls.append((method, path, body))
        return b"SIMPLE  =                    T"

    with mock.patch.object(c, "_request_json", side_effect=fake_json), mock.patch.object(
        c, "_request_bytes", side_effect=fake_bytes
    ):
        c.jwst_nebular_presets()
        c.maps_render(field="nH", n_pix=128)
        fits_raw = c.maps_fits(field="T", n_pix=64)
        c.maps_panel_grid(panels=["nH", "T"], n_pix=64)

    assert json_calls == [
        ("GET", "/api/jwst-nebular/presets", None),
        ("POST", "/api/maps/render", {"field": "nH", "n_pix": 128}),
        ("POST", "/api/maps/panel-grid", {"panels": ["nH", "T"], "n_pix": 64}),
    ]
    assert bytes_calls == [("POST", "/api/maps/fits", {"field": "T", "n_pix": 64})]
    assert fits_raw.startswith(b"SIMPLE")


def test_client_forwards_deposition_for_maps_and_projections() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    json_calls: list[tuple[str, str, Any]] = []
    bytes_calls: list[tuple[str, str, Any]] = []

    def fake_json(method: str, path: str, body: Any = None, **_kw: Any) -> dict[str, Any]:
        json_calls.append((method, path, body))
        return {"ok": True}

    def fake_bytes(method: str, path: str, body: Any = None, **_kw: Any) -> bytes:
        bytes_calls.append((method, path, body))
        return b"SIMPLE  =                    T"

    with mock.patch.object(c, "_request_json", side_effect=fake_json), mock.patch.object(
        c, "_request_bytes", side_effect=fake_bytes
    ):
        c.maps_render(field="nH", n_pix=64, deposition="exact_cubic")
        c.maps_fits(field="nH", n_pix=64, deposition="exact_wendland")
        c.maps_panel_grid(panels=["nH", "T"], n_pix=64, deposition="exact_cubic")
        c.projections_map(maps=["hi_column"], size=64, deposition="exact_cubic")
        c.projections_fits(map="hi_column", size=64, deposition="exact_wendland")

    assert json_calls == [
        ("POST", "/api/maps/render", {"field": "nH", "n_pix": 64, "deposition": "exact_cubic"}),
        ("POST", "/api/maps/panel-grid", {"panels": ["nH", "T"], "n_pix": 64, "deposition": "exact_cubic"}),
        ("POST", "/api/projections/map", {"maps": ["hi_column"], "size": 64, "deposition": "exact_cubic"}),
    ]
    assert bytes_calls == [
        ("POST", "/api/maps/fits", {"field": "nH", "n_pix": 64, "deposition": "exact_wendland"}),
        ("POST", "/api/projections/fits", {"map": "hi_column", "size": 64, "deposition": "exact_wendland"}),
    ]


def test_client_rejects_nan_and_inf_in_json_bodies_and_rpc() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    with pytest.raises(ValueError):
        c._request_json("POST", "/api/test", body={"value": float("nan")})
    with pytest.raises(ValueError):
        c._request_bytes("POST", "/api/test", body={"value": float("inf")})

    class _DummyWs:
        def send_text(self, _text: str) -> None:
            raise AssertionError("send_text must not be called for non-finite JSON")

        def close(self) -> None:
            return

    c._ws = _DummyWs()  # type: ignore[assignment]
    with pytest.raises(ValueError):
        c._rpc("set_camera", {"fov": float("-inf")})


def test_client_hardening_nan_http_error_close_ipv6_timeout_tls_retry() -> None:
    import io
    import ssl
    import urllib.error

    # 1. Timeout and CR/LF token validation
    for bad_t in (0, -5.0, float("nan"), float("inf"), True):
        with pytest.raises(ValueError):
            CgsClient("http://127.0.0.1:8790", timeout=bad_t)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        CgsClient("http://127.0.0.1:8790", token="tok\r\nX-Evil: 1")

    # 2. IPv6 bracketing and base path preservation in _ws_url()
    c_v6 = CgsClient("http://[::1]:8790")
    assert c_v6._ws_url() == "ws://[::1]:8790/ws/live"
    c_prefix = CgsClient("https://proxy.example.org/halosight/")
    assert c_prefix._ws_url() == "wss://proxy.example.org/halosight/ws/live"
    c_v6_prefix = CgsClient("https://[2001:db8::1]:8443/app")
    assert c_v6_prefix._ws_url() == "wss://[2001:db8::1]:8443/app/ws/live"

    # 3. NaN/Infinity rejected in JSON payloads
    c = CgsClient("http://127.0.0.1:8790")
    with pytest.raises(ValueError):
        c._request_json("POST", "/api/test", {"x": float("nan")})
    with pytest.raises(ValueError):
        c._request_bytes("POST", "/api/test", {"x": float("inf")})

    # 4. HTTPError response streams are closed on both _request_json and _request_bytes
    fp1 = io.BytesIO(b'{"error": "bad json req"}')
    err1 = urllib.error.HTTPError("http://127.0.0.1:8790/api/test", 400, "Bad Request", {}, fp1)  # type: ignore[arg-type]
    with mock.patch.object(c._opener, "open", side_effect=err1):
        with pytest.raises(CgsError) as exc1:
            c._request_json("GET", "/api/test")
    assert exc1.value.status == 400
    assert fp1.closed is True

    fp2 = io.BytesIO(b"fail bytes")
    err2 = urllib.error.HTTPError("http://127.0.0.1:8790/api/fits", 500, "Err", {}, fp2)  # type: ignore[arg-type]
    with mock.patch.object(c._opener, "open", side_effect=err2):
        with pytest.raises(CgsError) as exc2:
            c._request_bytes("GET", "/api/fits")
    assert exc2.value.status == 500
    assert fp2.closed is True

    # 5. Non-UTF-8 2xx response raises CgsError
    bad_utf8_resp = mock.MagicMock()
    bad_utf8_resp.__enter__.return_value = bad_utf8_resp
    bad_utf8_resp.read.return_value = b"\xff\xfe\xfd"
    with mock.patch.object(c._opener, "open", return_value=bad_utf8_resp):
        with pytest.raises(CgsError, match="Invalid JSON response"):
            c._request_json("GET", "/api/test")

    # 6. Custom ssl_context and retry on transient 503 (idempotent GET only; non-idempotent POST not retried)
    ctx = ssl.create_default_context()
    c_tls = CgsClient("https://127.0.0.1:8790", ssl_context=ctx, max_retries=1, retry_backoff_s=0.0)
    assert c_tls._ssl_context is ctx
    fp503 = io.BytesIO(b'{"error": "overloaded"}')
    err503 = urllib.error.HTTPError("https://127.0.0.1:8790/api/health", 503, "Unavailable", {}, fp503)  # type: ignore[arg-type]
    ok_resp = mock.MagicMock()
    ok_resp.__enter__.return_value = ok_resp
    ok_resp.read.return_value = b'{"status": "ok"}'
    with mock.patch.object(c_tls._opener, "open", side_effect=[err503, ok_resp]):
        assert c_tls.health() == {"status": "ok"}
    assert fp503.closed is True

    # Non-idempotent POST must NOT be retried on timeout or 503 even when max_retries > 0
    post_open = mock.MagicMock(side_effect=[TimeoutError("read timed out"), ok_resp])
    with mock.patch.object(c_tls._opener, "open", post_open):
        with pytest.raises(CgsError, match="Transport error"):
            c_tls._request_json("POST", "/api/ai/execute", {"tool": "demo"})
    assert post_open.call_count == 1

    # 7. jwst_nebular_analyze translates legacy preset -> preset_id
    captured: list[dict[str, Any]] = []
    with mock.patch.object(c, "_request_json", side_effect=lambda m, p, b=None: captured.append(b) or {"ok": True}):
        c.jwst_nebular_analyze(preset="ceers_z8")
    assert captured == [{"preset_id": "ceers_z8"}]


def test_wave72c_sdk_parity_methods_and_error_hardening() -> None:
    import io
    import urllib.error

    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_req(method: str, path: str, body: Any = None, query: Any = None) -> dict[str, Any]:
        calls.append((method, path, body))
        return {"ok": True}

    with mock.patch.object(c, "_request_json", side_effect=fake_req):
        # 1. Standardized <toolkit>_run methods + run_<toolkit> aliases + voigtfit_run **kwargs
        c.galapy_run(preset_id="highz_dsfg")
        c.run_galapy(preset_id="mw_spiral")
        c.msaexp_run(preset_id="jades_gs_z14")
        c.run_msaexp(preset_id="gn_z11")
        c.pyigm_run(preset_id="kbss_z24")
        c.linetools_run(preset_id="cos_halos_lstar")
        c.smart_run(preset_id="ceers_obscured_agn")
        c.thor_run(preset_id="lya_outflow_shell")
        c.voigtfit_run(preset_id="dla_z25", components=[{"v_kms": 0.0}])
        assert calls[-1] == ("POST", "/api/toolkits/voigtfit/run", {"preset_id": "dla_z25", "components": [{"v_kms": 0.0}]})

        # 2. Core REST wrappers
        c.telemetry()
        assert calls[-1] == ("GET", "/api/telemetry", None)
        c.ions()
        assert calls[-1] == ("GET", "/api/ions", None)
        c.voigt_fit(ion="OVI", velocity_kms=[0.0], flux=[1.0])
        assert calls[-1] == ("POST", "/api/voigt/fit", {"ion": "OVI", "velocity_kms": [0.0], "flux": [1.0]})
        c.survey_absorber_catalog(num_rays=16)
        assert calls[-1] == ("POST", "/api/survey/absorber-catalog", {"num_rays": 16})

        # 3. cast_ray and load_trident_lightray synthesis options
        c.cast_ray(step_kpc=2.5, run_voigt_fit=True, v_min_kms=-300.0, v_max_kms=300.0, num_pixels=301, noise_seed=99)
        ray_body = calls[-1][2]
        assert ray_body["ray"]["step_kpc"] == 2.5
        assert ray_body["synthesis"]["run_voigt_fit"] is True
        assert ray_body["synthesis"]["v_min_kms"] == -300.0
        assert ray_body["synthesis"]["num_pixels"] == 301
        assert ray_body["synthesis"]["noise_seed"] == 99
        assert ray_body["synthesis"]["b_turb_kms"] == 0.0
        c.cast_ray(b_turb_kms=5)
        assert calls[-1][2]["synthesis"]["b_turb_kms"] == 5.0
        assert "lines" not in ray_body and "line_list" not in ray_body

        # 3b. Named lines of the halosight-v1 list ride on the same ray request
        c.lines()
        assert calls[-1] == ("GET", "/api/lines", None)
        c.cast_ray(lines=["OVI_1037", " HI_1025 "], line_list="halosight-v1", model="c23-fg20")
        assert calls[-1][2]["lines"] == ["OVI_1037", "HI_1025"]
        assert calls[-1][2]["line_list"] == "halosight-v1"
        assert calls[-1][2]["model"] == "c23-fg20"
        c.cast_ray(lines=[])
        assert calls[-1][2]["lines"] == []
        for bad in ("OVI_1037", ["OVI_1037", ""], [1037], ["x"] * 65):
            with pytest.raises(ValueError):
                c.cast_ray(lines=bad)

        c.load_trident_lightray(path="/tmp/ray.h5", b_turb_kms=12.0, run_voigt_fit=True, num_pixels=201)
        trident_body = calls[-1][2]
        assert trident_body["synthesis"]["b_turb_kms"] == 12.0
        assert trident_body["synthesis"]["run_voigt_fit"] is True
        assert trident_body["synthesis"]["num_pixels"] == 201

        # 4. camels_analyze translates legacy `set` -> `set_kind`
        c.camels_analyze(set="LH", omega_m=0.31)
        assert calls[-1] == ("POST", "/api/camels/analyze", {"set_kind": "LH", "omega_m": 0.31})

    # 5. Live /ws/live RPC methods
    rpc_calls: list[tuple[str, Any]] = []
    with mock.patch.object(c, "_rpc", side_effect=lambda m, p=None: rpc_calls.append((m, p)) or {"status": "ok"}):
        c.ping_live()
        c.set_field("T", scale="CGM")
        c.sync_ui_state(scale="ICM", field="nH", projection="ortho")
        c.set_sightline(impact_b_kpc=35.0, azimuth_deg=45.0, sightline_id="sl-1")
    assert rpc_calls == [
        ("ping", None),
        ("set_field", {"field": "T", "scale": "CGM"}),
        ("sync_ui_state", {"scale": "ICM", "field": "nH", "projection": "ortho"}),
        ("set_sightline", {"impact_b_kpc": 35.0, "azimuth_deg": 45.0, "sightline_id": "sl-1"}),
    ]

    # 6. Non-dict JSON HTTP error response preserves parsed payload without AttributeError
    fp_list = io.BytesIO(b'["bad_request_detail"]')
    err_list = urllib.error.HTTPError("http://127.0.0.1:8790/api/test", 400, "Bad Request", {}, fp_list)  # type: ignore[arg-type]
    with mock.patch.object(c._opener, "open", side_effect=err_list):
        with pytest.raises(CgsError) as exc_info:
            c._request_json("GET", "/api/test")
    assert exc_info.value.status == 400
    assert exc_info.value.payload == ["bad_request_detail"]

    # 7. Non-finite JSON constants (NaN / Infinity) rejected on decode in _request_json
    nan_resp = mock.MagicMock()
    nan_resp.__enter__.return_value = nan_resp
    nan_resp.read.return_value = b'{"val": NaN}'
    with mock.patch.object(c._opener, "open", return_value=nan_resp):
        with pytest.raises(CgsError, match="Invalid JSON response"):
            c._request_json("GET", "/api/test")
def test_toolkits_31_40_sdk_run_aliases_and_voigtfit_kwargs() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body))
        return {"ok": True, "path": path, "body": body}

    toolkits = (
        "galapy",
        "rbcodes",
        "galax",
        "halox",
        "msaexp",
        "pyigm",
        "pianistpy",
        "linetools",
        "voigtfit",
        "thor",
    )
    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        for tk in toolkits:
            fn_a = getattr(c, f"{tk}_run")
            fn_b = getattr(c, f"run_{tk}")
            fn_a(preset_id="demo_a")
            fn_b(preset_id="demo_b")
        c.voigtfit_run(
            preset_id="sub_dla_z18",
            lsf_mode="cos_g160m_lp4",
            fit_temperature=True,
            line_tags=["HI_1215", "CIV_1548"],
        )

    assert len(calls) == 2 * len(toolkits) + 1
    for i, tk in enumerate(toolkits):
        assert calls[2 * i] == ("POST", f"/api/toolkits/{tk}/run", {"preset_id": "demo_a"})
        assert calls[2 * i + 1] == ("POST", f"/api/toolkits/{tk}/run", {"preset_id": "demo_b"})
    assert calls[-1] == (
        "POST",
        "/api/toolkits/voigtfit/run",
        {
            "preset_id": "sub_dla_z18",
            "lsf_mode": "cos_g160m_lp4",
            "fit_temperature": True,
            "line_tags": ["HI_1215", "CIV_1548"],
        },
    )


def test_phase_abc_sdk_status_and_orchestrator_methods() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[str, str, Any, Any]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path, body, query))
        return {"ok": True, "path": path, "query": query}

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        assert c.backends_status()["path"] == "/api/backends/status"
        assert c.backends_status(refresh=True)["query"] == {"refresh": "true"}
        assert c.cluster_status()["path"] == "/api/cluster/status"
        assert c.orchestrator_templates()["path"] == "/api/orchestrator/templates"
        assert c.yt_workbench_status()["path"] == "/api/yt-workbench/status"
        assert c.yt_workbench_status(refresh=True)["query"] == {"refresh": 1}
        assert c.upstream_spec_status()["path"] == "/api/upstream-spec/status"
        assert c.upstream_spec_status(refresh=True)["query"] == {"refresh": "true"}
        assert c.upstream_rt_status()["path"] == "/api/upstream-rt/status"
        assert c.upstream_rt_status(refresh=True)["query"] == {"refresh": "true"}
        assert c.upstream_dynamics_status()["path"] == "/api/upstream-dynamics/status"
        assert c.upstream_sed_status()["path"] == "/api/upstream-sed/status"

    assert calls == [
        ("GET", "/api/backends/status", None, None),
        ("GET", "/api/backends/status", None, {"refresh": "true"}),
        ("GET", "/api/cluster/status", None, None),
        ("GET", "/api/orchestrator/templates", None, None),
        ("GET", "/api/yt-workbench/status", None, None),
        ("GET", "/api/yt-workbench/status", None, {"refresh": 1}),
        ("GET", "/api/upstream-spec/status", None, None),
        ("GET", "/api/upstream-spec/status", None, {"refresh": "true"}),
        ("GET", "/api/upstream-rt/status", None, None),
        ("GET", "/api/upstream-rt/status", None, {"refresh": "true"}),
        ("GET", "/api/upstream-dynamics/status", None, None),
        ("GET", "/api/upstream-sed/status", None, None),
    ]


def test_splats_benchmark_summary_method() -> None:
    c = CgsClient("http://127.0.0.1:8790")
    expected_payload = {
        "format": "CGSSPLT1",
        "training_free": True,
        "moment_conservation_orders": [0, 1, 2],
        "scientific_scope": "3d_2d_rendering_only",
        "spectroscopy_1d_native_only": True,
        "supported_backends": ["webgpu_compute_ewa", "webgl2_instanced_fallback"],
        "loaded_packfiles": {
            "count": 2,
            "total_bytes": 4096,
            "max_splats": 64,
        },
    }
    calls: list[tuple[str, str]] = []

    def fake_request(method: str, path: str, body: Any = None, query: Any = None) -> Any:
        calls.append((method, path))
        return expected_payload

    with mock.patch.object(c, "_request_json", side_effect=fake_request):
        res = c.splats_benchmark_summary()

    assert calls == [("GET", "/api/splats/benchmark-summary")]
    assert res == expected_payload
    assert res["format"] == "CGSSPLT1"
    assert res["training_free"] is True
    assert res["moment_conservation_orders"] == [0, 1, 2]
    assert res["scientific_scope"] == "3d_2d_rendering_only"
    assert res["spectroscopy_1d_native_only"] is True
    assert res["supported_backends"] == ["webgpu_compute_ewa", "webgl2_instanced_fallback"]
    assert res["loaded_packfiles"]["count"] == 2


def test_binary_payload_decodes_the_rust_fixture_bit_exactly_and_over_http() -> None:
    """CGSBIN01 golden pair written by the Rust encoder (crates/cgs-server/src/binary_payload.rs)."""
    import http.server
    import pathlib
    import struct as _struct
    import threading

    from cgs_client.client import BINARY_MIME, decode_binary_payload

    fixture = pathlib.Path(__file__).resolve().parents[3] / "crates/cgs-server/tests/fixtures/binary_payload"
    if not fixture.is_dir():
        pytest.skip("repository fixture not available (installed package)")
    raw = (fixture / "payload.bin").read_bytes()
    expected = json.loads((fixture / "payload.json").read_text())

    def bits(v: Any) -> Any:
        if isinstance(v, float):
            return ("f", _struct.pack("<d", v))
        if isinstance(v, list):
            return [bits(x) for x in v]
        if isinstance(v, dict):
            return {k: bits(x) for k, x in v.items()}
        return v

    decoded = decode_binary_payload(raw)
    assert bits(decoded) == bits(expected)
    assert decoded["values"][5] is None
    assert decoded["counts"] == list(range(1, 17)) and all(type(x) is int for x in decoded["counts"])
    with pytest.raises(ValueError, match="overruns"):
        decode_binary_payload(raw[:-8])
    with pytest.raises(ValueError):
        decode_binary_payload(b'{"a": 1}')

    seen_accept: list[str] = []

    class _Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def do_POST(self) -> None:  # noqa: N802
            self.rfile.read(int(self.headers.get("Content-Length", "0")))
            accept = self.headers.get("Accept", "")
            seen_accept.append(accept)
            binary = BINARY_MIME in accept
            body = raw if binary else (fixture / "payload.json").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", BINARY_MIME if binary else "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    httpd = http.server.HTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        c = CgsClient(f"http://127.0.0.1:{httpd.server_address[1]}", timeout=5.0)
        as_json = c.maps_render(field="T", n_pix=4)
        as_bin = c.maps_render(field="T", n_pix=4, binary=True)
        grid_bin = c.maps_panel_grid(panels=["T", "density"], resolution=32, binary=True)
        assert bits(dict(as_bin)) == bits(dict(as_json)) == bits(expected)
        assert bits(dict(grid_bin)) == bits(expected)
        assert seen_accept[0] == "application/json"
        assert seen_accept[1].startswith(BINARY_MIME)
        assert seen_accept[2].startswith(BINARY_MIME)
    finally:
        httpd.shutdown()


def test_r12_http_exception_retry_and_bad_redirect_port() -> None:
    import http.client
    import http.server
    import threading

    # 1. http.client.IncompleteRead and BadStatusLine trigger retry on idempotent GET
    # and wrap in CgsError when retries are exhausted in both _request_json and _request_bytes.
    c = CgsClient("http://127.0.0.1:8790", max_retries=1, retry_backoff_s=0.0)

    ok_resp = mock.MagicMock()
    ok_resp.__enter__.return_value = ok_resp
    ok_resp.read.return_value = b'{"status": "ok"}'

    with mock.patch.object(
        c._opener,
        "open",
        side_effect=[http.client.IncompleteRead(b"part", 10), ok_resp],
    ) as m_open:
        assert c.health() == {"status": "ok"}
        assert m_open.call_count == 2

    with mock.patch.object(
        c._opener,
        "open",
        side_effect=[
            http.client.BadStatusLine("BAD"),
            http.client.IncompleteRead(b"part", 10),
        ],
    ) as m_open:
        with pytest.raises(CgsError, match="Transport error"):
            c._request_json("GET", "/api/health")
        assert m_open.call_count == 2

    # Same for _request_bytes (both on open() and inside resp.read())
    bytes_resp = mock.MagicMock()
    bytes_resp.__enter__.return_value = bytes_resp
    bytes_resp.read.return_value = b"FITS_OK"
    with mock.patch.object(
        c._opener,
        "open",
        side_effect=[http.client.IncompleteRead(b"part", 10), bytes_resp],
    ) as m_open:
        assert c._request_bytes("GET", "/api/fits") == b"FITS_OK"
        assert m_open.call_count == 2

    bad_read_resp = mock.MagicMock()
    bad_read_resp.__enter__.return_value = bad_read_resp
    bad_read_resp.read.side_effect = http.client.IncompleteRead(b"part", 10)
    with mock.patch.object(c._opener, "open", return_value=bad_read_resp):
        with pytest.raises(CgsError, match="Transport error"):
            c._request_bytes("GET", "/api/fits")

    # Non-idempotent POST must not retry on IncompleteRead
    with mock.patch.object(
        c._opener,
        "open",
        side_effect=[http.client.IncompleteRead(b"part", 10), ok_resp],
    ) as m_open:
        with pytest.raises(CgsError, match="Transport error"):
            c._request_json("POST", "/api/ai/execute", {"tool": "demo"})
        assert m_open.call_count == 1

    # 2. Malformed redirect Location port (:99999) raises CgsError (never raw ValueError or "Invalid JSON")
    class _BadRedirectHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            self.send_response(302)
            self.send_header("Location", "http://127.0.0.1:99999/bad")
            self.end_headers()

    httpd = http.server.HTTPServer(("127.0.0.1", 0), _BadRedirectHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        rc = CgsClient(f"http://127.0.0.1:{port}", max_retries=1, retry_backoff_s=0.0)
        with pytest.raises(CgsError) as exc_json:
            rc._request_json("GET", "/redirect")
        assert "Invalid JSON" not in exc_json.value.message
        assert exc_json.value.status == 302

        with pytest.raises(CgsError) as exc_bytes:
            rc._request_bytes("GET", "/redirect")
        assert exc_bytes.value.status == 302
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_r12_validation_and_codec_hardening(monkeypatch: pytest.MonkeyPatch) -> None:
    from cgs_client import CgsResponse, validate_base_url
    from cgs_client import client as client_mod

    # 1. validate_base_url rejects DEL and out-of-range/zero ports
    for bad_url in [
        "http://127.0.0.1:8790/\x7f",
        "http://127.0.0.1:99999",
        "http://127.0.0.1:0",
    ]:
        with pytest.raises(ValueError):
            validate_base_url(bad_url)

    c = CgsClient("http://127.0.0.1:8790")

    # 2. radial_profiles rejects r_min_kpc=0.0 (matching Rust route)
    with pytest.raises(ValueError):
        c.radial_profiles(r_min_kpc=0.0)

    # 3. bool and NaN/Inf rejected consistently across IFU / Trident / RPC / catalog / agent methods
    with pytest.raises(ValueError):
        c.load_trident_lightray("/tmp/ray.h5", num_pixels=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.load_trident_lightray("/tmp/ray.h5", v_min_kms=float("nan"))
    with pytest.raises(ValueError):
        c.load_trident_lightray("/tmp/ray.h5", noise_seed=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="requires 'path' or 'demo'"):
        c.load_ifu()
    with pytest.raises(ValueError):
        c.load_ifu(sigma_clip=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.load_ifu(sigma_clip=float("inf"))
    with pytest.raises(ValueError):
        c.ifu_moments(ch_min=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.ifu_moments(channel=-1)
    with pytest.raises(ValueError):
        c.ifu_spaxel(True, 0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.ifu_spaxel(0, 0, box_radius=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.set_field("nh", start_dist=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.sync_ui_state(dist_max=float("nan"))
    with pytest.raises(ValueError):
        c.set_sightline(impact_b_kpc=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.set_projection_bounds(sequence=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.set_camera(fov=float("inf"))
    with pytest.raises(ValueError):
        c.load_catalog(demo_bundle="tng", max_rows=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.load_snapshot(demo="demo-cgm", max_cells=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        c.agent_plan_and_run("hi", max_steps=True)  # type: ignore[arg-type]

    # 4. Pure-Python _encode_f32_le_b64 raises ValueError (not TypeError) on 1D/2D lists
    monkeypatch.setattr(client_mod, "_np", None)
    with pytest.raises(ValueError):
        _encode_f32_le_b64([1.0, 2.0])
    with pytest.raises(ValueError):
        _encode_f32_le_b64([[1.0, 2.0]])

    # 5. _decode_f32_le_b64 preserves 2D shape when as_numpy=False and validates base64
    b64, _ = _encode_f32_le_b64([[[1.0, 2.0], [3.0, 4.0]]])
    reshaped = _decode_f32_le_b64(b64, shape=(2, 2), as_numpy=False)
    assert reshaped == [[1.0, 2.0], [3.0, 4.0]]
    with pytest.raises(ValueError, match="Invalid base64"):
        _decode_f32_le_b64("not!valid!b64", as_numpy=False)

    # 6. get_frame returns CgsResponse wrapping dict
    with mock.patch.object(
        c,
        "_rpc",
        return_value={"nx": 2, "ny": 2, "value_f32_b64": b64},
    ):
        frame = c.get_frame(nx=2, ny=2, as_numpy=False)
    assert isinstance(frame, CgsResponse)
    assert frame["value"] == [[1.0, 2.0], [3.0, 4.0]]


def test_sdk_parity_envs_labs_exports_two_point_raycast_and_params() -> None:
    """Verify Wave 149 CgsClient parity methods, query params, validation, and Jupyter titles."""
    c = CgsClient("http://127.0.0.1:8790")
    calls: list[tuple[Any, ...]] = []

    def fake_json(method: str, path: str, body: Any = None, query: Any = None, binary: bool = False) -> dict[str, Any]:
        calls.append(("json", method, path, body, query, binary))
        return {"ok": True}

    def fake_bytes(
        method: str,
        path: str,
        body: Any = None,
        query: Any = None,
        accept: str = "application/octet-stream",
    ) -> bytes:
        calls.append(("bytes", method, path, body, query, accept))
        return b"SIMPLE  =                    T"

    with mock.patch.object(c, "_request_json", side_effect=fake_json), mock.patch.object(
        c, "_request_bytes", side_effect=fake_bytes
    ):
        # upstream_dynamics_status(refresh=...)
        c.upstream_dynamics_status()
        assert calls[-1] == ("json", "GET", "/api/upstream-dynamics/status", None, None, False)
        c.upstream_dynamics_status(refresh=True)
        assert calls[-1] == ("json", "GET", "/api/upstream-dynamics/status", None, {"refresh": "true"}, False)

        # agent_plan_and_run(task_id=...)
        c.agent_plan_and_run("resume job", task_id="task-42", confirmed=True)
        assert calls[-1][2] == "/api/ai/agent/plan-and-run"
        assert calls[-1][3]["task_id"] == "task-42"
        with pytest.raises(ValueError, match="Invalid task_id"):
            c.agent_plan_and_run("bad", task_id="../escape")

        # raycast_two_point
        c.raycast_two_point([-100.0, 20.0, 0.0], [100.0, 20.0, 0.0], snr=25.0, binary=True)
        assert calls[-1][1:3] == ("POST", "/api/raycast")
        assert calls[-1][5] is True
        body = calls[-1][3]
        assert body["ray"]["origin_kpc"] == [-100.0, 20.0, 0.0]
        assert body["ray"]["direction"] == [1.0, 0.0, 0.0]
        assert body["ray"]["length_kpc"] == 200.0
        assert body["synthesis"]["snr"] == 25.0
        assert body["synthesis"]["num_pixels"] == 601
        with pytest.raises(ValueError, match="distinct points"):
            c.raycast_two_point([1.0, 2.0, 3.0], [1.0, 2.0, 3.0])

        # Managed uv environments
        c.envs_status()
        assert calls[-1] == ("json", "GET", "/api/envs", None, None, False)
        c.envs_status(sizes=True)
        assert calls[-1] == ("json", "GET", "/api/envs", None, {"sizes": 1}, False)
        c.envs_action("cgm", "install")
        assert calls[-1] == ("json", "POST", "/api/envs/cgm/install", {}, None, False)
        with pytest.raises(ValueError, match="Invalid envs action"):
            c.envs_action("cgm", "destroy")
        with pytest.raises(ValueError, match="Invalid toolkit_id"):
            c.envs_action("../etc", "install")
        c.cancel_envs_op("op-123")
        assert calls[-1] == ("json", "POST", "/api/envs/ops/op-123/cancel", {}, None, False)
        with pytest.raises(ValueError, match="Invalid op_id"):
            c.cancel_envs_op("../bad")

        # Manifest-backed real-tool labs
        c.labs_list()
        assert calls[-1] == ("json", "GET", "/api/labs", None, None, False)
        c.labs_list("pyneb")
        assert calls[-1] == ("json", "GET", "/api/labs/pyneb", None, None, False)
        c.lab_run("pyneb", "diagnose", inputs={"lines": "example"}, timeout_s=30)
        assert calls[-1][1:3] == ("POST", "/api/labs/run")
        assert calls[-1][3] == {
            "toolkit": "pyneb",
            "action": "diagnose",
            "inputs": {"lines": "example"},
            "timeout_s": 30,
        }
        c.lab_jobs()
        assert calls[-1] == ("json", "GET", "/api/labs/jobs", None, None, False)
        c.lab_jobs("lab-abc-1")
        assert calls[-1] == ("json", "GET", "/api/labs/jobs/lab-abc-1", None, None, False)
        c.cancel_lab_job("lab-abc-1")
        assert calls[-1] == ("json", "POST", "/api/labs/jobs/lab-abc-1/cancel", {}, None, False)
        with pytest.raises(ValueError, match="must start with 'lab-'"):
            c.lab_jobs("not-a-lab")
        with pytest.raises(ValueError, match="must start with 'lab-'"):
            c.cancel_lab_job("not-a-lab")

        # FITS & spectrum exports
        out2d = c.export_fits_2d(field="nH", nx=16, ny=16)
        assert out2d.startswith(b"SIMPLE")
        assert calls[-1] == ("bytes", "POST", "/api/export/fits-2d", {"field": "nH", "nx": 16, "ny": 16}, None, "application/fits")
        out3d = c.export_fits_cube(field="T", grid_n=8)
        assert out3d.startswith(b"SIMPLE")
        assert calls[-1] == ("bytes", "POST", "/api/export/fits-cube", {"field": "T", "grid_n": 8}, None, "application/fits")
        c.export_spectrum(fmt="ascii", vel_kms=[-10.0, 10.0], flux=[1.0, 0.8])
        assert calls[-1] == (
            "bytes",
            "POST",
            "/api/spectrum/export",
            {"vel_kms": [-10.0, 10.0], "flux": [1.0, 0.8], "format": "ascii"},
            None,
            "text/plain",
        )
        c.export_spectrum(fmt="fits", vel_kms=[-10.0, 10.0], flux=[1.0, 0.8])
        assert calls[-1][5] == "application/fits"
        with pytest.raises(ValueError, match="Unsupported spectrum export format"):
            c.export_spectrum(fmt="csv", vel_kms=[-10.0, 10.0], flux=[1.0, 0.8])

    # Jupyter title inference for /api/analysis/radial-profiles, /api/envs, /api/labs
    from cgs_client.jupyter import CgsResponse

    assert "HaloSight Radial Profiles" in CgsResponse({"bins": []}, endpoint="/api/analysis/radial-profiles")._repr_html_()
    assert "HaloSight Managed Environments" in CgsResponse({"groups": []}, endpoint="/api/envs")._repr_html_()
    assert "HaloSight Real-Tool Labs" in CgsResponse({"labs": []}, endpoint="/api/labs")._repr_html_()


def test_wave151_157_hi_model_salsa_compat_prefer_upstream_and_local_viz() -> None:
    from cgs_client import (
        CANONICAL_TOOLKIT_SLUGS,
        REAL_UPSTREAM_TOOLKIT_SLUGS,
        VALID_ENGINE_MODES,
        VALID_HI_MODELS,
    )

    assert len(CANONICAL_TOOLKIT_SLUGS) == 46
    assert len(REAL_UPSTREAM_TOOLKIT_SLUGS) == 35
    assert set(REAL_UPSTREAM_TOOLKIT_SLUGS).issubset(set(CANONICAL_TOOLKIT_SLUGS))
    assert VALID_HI_MODELS == ("snapshot", "cloudy", "eeos")
    assert VALID_ENGINE_MODES == ("auto", "preview", "upstream")

    calls: list[tuple[str, str, Any, Any]] = []

    def fake_json(method: str, path: str, body: Any = None, query: Any = None, *, binary: bool = False) -> Any:
        calls.append((method, path, body, query))
        return {"ok": True}

    c = CgsClient("http://127.0.0.1:8790")
    with mock.patch.object(c, "_request_json", side_effect=fake_json):
        # 1. cast_ray with hi_model + include_absorbers + salsa_compat
        c.cast_ray(hi_model="cloudy", include_absorbers=True, salsa_compat=True)
        assert calls[-1][1] == "/api/ray/cast"
        assert calls[-1][2]["hi_model"] == "cloudy"
        assert "estimator" not in calls[-1][2]
        assert calls[-1][2]["include_absorbers"] is True
        assert calls[-1][2]["spice"] == {"salsa_compat": True}

        # 2. raycast_two_point with hi_model + merged spice + salsa_compat
        c.raycast_two_point(
            [-100.0, 0.0, 0.0],
            [100.0, 0.0, 0.0],
            hi_model="snapshot",
            estimator="nearest_cell",
            spice={"frac": 0.8},
            salsa_compat=True,
        )
        assert calls[-1][1] == "/api/raycast"
        assert calls[-1][2]["hi_model"] == "snapshot"
        assert calls[-1][2]["estimator"] == "nearest_cell"
        assert calls[-1][2]["spice"] == {"frac": 0.8, "salsa_compat": True}

        # 3. survey_absorber_catalog with salsa_compat
        c.survey_absorber_catalog(num_rays=8, salsa_compat=True)
        assert calls[-1][1] == "/api/survey/absorber-catalog"
        assert calls[-1][2]["num_rays"] == 8
        assert calls[-1][2]["spice"] == {"salsa_compat": True}

        # 4. toolkit_run with prefer_upstream + engine_mode, and toolkit_upstream
        c.toolkit_run("colossus", {"redshift": 0.5}, prefer_upstream=True, engine_mode="upstream")
        assert calls[-1] == (
            "POST",
            "/api/toolkits/colossus/run",
            {"redshift": 0.5, "prefer_upstream": True, "engine_mode": "upstream"},
            None,
        )
        c.toolkit_upstream("bagpipes", {"preset_id": "highz"})
        assert calls[-1] == ("POST", "/api/toolkits/bagpipes/upstream", {"preset_id": "highz"}, None)

        # 5. tng50-viz/2 local-viz helpers
        c.local_viz_manifest(n=64, object_id="cgm-488530", scale="CGM", model="c23-fg20", box_size=400.0)
        assert calls[-1] == (
            "GET",
            "/api/local-viz/manifest_v2.json",
            None,
            {"n": 64, "object_id": "cgm-488530", "scale": "CGM", "box_size": 400.0, "model": "c23-fg20"},
        )
        c.local_viz_luts()
        assert calls[-1] == ("GET", "/api/local-viz/luts/luts.json", None, None)
        c.local_viz_emissivity_meta()
        assert calls[-1] == ("GET", "/api/local-viz/cloudy_emissivity_meta.json", None, None)

        # Validation errors
        with pytest.raises(ValueError, match="Invalid hi_model"):
            c.cast_ray(hi_model="bogus")
        with pytest.raises(ValueError, match="Invalid estimator"):
            c.cast_ray(estimator="sph")
        with pytest.raises(ValueError, match="salsa_compat must be a bool"):
            c.cast_ray(salsa_compat="yes")  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="spice must be a dict"):
            c.cast_ray(spice=["bad"])  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="prefer_upstream must be a bool"):
            c.toolkit_run("colossus", {}, prefer_upstream=1)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="Invalid engine_mode"):
            c.toolkit_run("colossus", {}, engine_mode="invalid")
        with pytest.raises(ValueError, match="n must be"):
            c.local_viz_manifest(n=8)
        with pytest.raises(ValueError, match="n must be"):
            c.local_viz_manifest(n=512)


def test_wave157_sdk_tour_example_dry_run() -> None:
    import subprocess
    import sys

    script = Path(__file__).resolve().parents[1] / "examples" / "wave157_sdk_tour.py"
    assert script.is_file()
    proc = subprocess.run(
        [sys.executable, str(script), "--dry-run", "--hi-model", "cloudy", "--salsa-compat"],
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    summary = json.loads(proc.stdout)
    assert summary["dry_run"] is True
    assert summary["canonical_toolkits"] == 46
    assert summary["real_upstream_toolkits"] == 35
    assert summary["local_viz_schema"] == "tng50-viz/2"
    assert summary["hi_source"] == "cloudy_table"
    assert summary["survey_salsa_compat"] is True
    assert summary["toolkit_ok"] is True
    paths = [r["path"] for r in summary["recorded_requests"]]
    assert paths == [
        "/api/health",
        "/api/local-viz/manifest_v2.json",
        "/api/ray/cast",
        "/api/survey/absorber-catalog",
        "/api/toolkits/colossus/run",
    ]


def test_error_code_of_a_server_without_data() -> None:
    """The stable reason is on the exception; replies without one leave it None."""
    err = CgsError(409, "No snapshot is open.", {"error": "No snapshot is open.", "code": "no_snapshot"})
    assert err.code == "no_snapshot"
    assert CgsError(500, "boom").code is None
