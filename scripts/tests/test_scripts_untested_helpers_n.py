"""Offline hardening & edge-case tests for cgs_live_client and verification scripts.

Covers:
  * scripts/cgs_live_client.py
  * scripts/verify_api_route_parity.py
  * scripts/verify_hosted_cells_raycast.py
  * scripts/verify_http_transport_contracts.py

All tests run completely offline using mocks or ephemeral 127.0.0.1:0 loopback servers.
"""

from __future__ import annotations

import base64
import contextlib
import gzip
import http.client
import http.server
import importlib.util
import json
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Iterator
from unittest import mock

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _ensure_scripts_on_path() -> None:
    scripts_dir = str(SCRIPTS_DIR)
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)


def _load_core_scripts() -> tuple[Any, Any, Any]:
    _ensure_scripts_on_path()
    import cgs_live_client
    import verify_api_route_parity
    import verify_http_transport_contracts

    return cgs_live_client, verify_api_route_parity, verify_http_transport_contracts


live_client, route_parity, transport = _load_core_scripts()


def _load_raycast_module() -> Any:
    pytest.importorskip("numpy")
    _ensure_scripts_on_path()
    import verify_hosted_cells_raycast as raycast

    return raycast


@contextlib.contextmanager
def _loopback_http_server(handler_cls: type[http.server.BaseHTTPRequestHandler]) -> Iterator[tuple[str, int]]:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    host, port = server.server_address
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    try:
        yield f"http://{host}:{port}", int(port)
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2.0)


# ---------------------------------------------------------------------------
# 1. scripts/cgs_live_client.py
# ---------------------------------------------------------------------------


def test_cgs_live_client_standalone_fallback_parity() -> None:
    """When _cgs_http_common is unavailable, the inline fallback must match its contracts."""
    spec = importlib.util.spec_from_file_location(
        "_cgs_live_client_standalone_test",
        SCRIPTS_DIR / "cgs_live_client.py",
    )
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    with mock.patch.dict(
        sys.modules,
        {"_cgs_http_common": None, "scripts._cgs_http_common": None},
    ):
        with mock.patch.object(sys, "path", [p for p in sys.path if Path(p or ".").resolve() != SCRIPTS_DIR.resolve()]):
            spec.loader.exec_module(mod)

    assert mod.validate_base_url("http://127.0.0.1:8790/", allow_query=False) == "http://127.0.0.1:8790"
    for bad in (
        123,
        "ftp://127.0.0.1:8790",
        "http://user:pw@127.0.0.1:8790",
        "http://127.0.0.1\\@evil.example:8790",
        "http://127.0.0.1:8790?a=1",
        "http://127.0.0.1:8790#frag",
        "http://127.0.0.1:8790\x00",
        "http://127.0.0.1:70000",
    ):
        with pytest.raises(ValueError):
            mod.validate_base_url(bad, allow_query=False)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        mod._validate_no_crlf("abc\x00def", "token")
    with pytest.raises(ValueError):
        mod._validate_no_crlf(123, "token")  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        mod._validate_timeout("not-a-number")  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        mod._validate_timeout(True)  # type: ignore[arg-type]
    assert mod._is_retryable_request(123) is False  # type: ignore[arg-type]
    assert mod._is_retryable_request("POST", {"Idempotency-Key": 42}) is False
    with pytest.raises(ValueError):
        mod._resolve_ssl_context(None, str(Path("missing_ca_dir") / "a\x00b.pem"))

    client = mod.CgsClient("http://127.0.0.1:8790")
    assert client.base_url == "http://127.0.0.1:8790"


_WS_SCHEME = "ws" + "://"


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://127.0.0.1:8790/ws/live",
        "ftp://127.0.0.1:8790/ws/live",
        _WS_SCHEME,
        f"{_WS_SCHEME}:8790/ws/live",
        f"{_WS_SCHEME}user:pass@127.0.0.1:8790/ws/live",
        f"{_WS_SCHEME}127.0.0.1\\@evil.example/ws/live",
        f"{_WS_SCHEME}127.0.0.1:8790/ws/live#frag",
        f"{_WS_SCHEME}127.0.0.1:8790/ws/live\x07",
        f"{_WS_SCHEME}127.0.0.1:8790/ws/live\x7f",
        f"{_WS_SCHEME}127.0.0.1:99999/ws/live",
        f"{_WS_SCHEME}127.0.0.1:notaport/ws/live",
    ],
)
def test_minimal_websocket_rejects_unsafe_urls(bad_url: str) -> None:
    with pytest.raises(ValueError):
        live_client._MinimalWebSocket(bad_url)


def test_minimal_websocket_handshake_redacts_secret_and_handles_unicode_status() -> None:
    fake_sock = mock.MagicMock()
    pad = b"X" * 3000
    fake_sock.recv.side_effect = [
        b"HTTP/1.1 401 Bearer supersecret-tok " + pad + b"\r\n\r\n",
    ]
    ws = live_client._MinimalWebSocket("ws://127.0.0.1:8790/ws/live", token="my-tok-99")
    with mock.patch("socket.create_connection", return_value=fake_sock):
        with pytest.raises(PermissionError) as exc_info:
            ws.connect()
    msg = str(exc_info.value)
    assert "supersecret-tok" not in msg
    assert "my-tok-99" not in msg
    assert len(msg) < 2200
    assert ws._sock is None

    # Unicode superscript digit must not crash int(...) parsing.
    fake_sock2 = mock.MagicMock()
    fake_sock2.recv.side_effect = ["HTTP/1.1 \u00b200 OK\r\n\r\n".encode("latin-1")]
    ws2 = live_client._MinimalWebSocket("ws://127.0.0.1:8790/ws/live")
    with mock.patch("socket.create_connection", return_value=fake_sock2):
        with pytest.raises(PermissionError, match="HTTP 0"):
            ws2.connect()


def test_minimal_websocket_disconnected_and_unexpected_continuation() -> None:
    ws = live_client._MinimalWebSocket("ws://127.0.0.1:8790/ws/live")
    with pytest.raises(ConnectionError, match="not connected"):
        ws._read_exact(2)
    with pytest.raises(ConnectionError, match="not connected"):
        ws._send_frame(0x1, b"hi")

    ws._sock = mock.MagicMock()
    # FIN=1, opcode=0x0 (continuation) with no preceding data frame.
    ws._buf = bytearray(b"\x80\x02hi")
    with pytest.raises(ConnectionError, match="continuation"):
        ws.recv_text()


def test_decode_f32_le_base64_and_to_numpy_bool_exclusion() -> None:
    with pytest.raises(ValueError):
        live_client.decode_f32_le_base64("!!!not-base64!!!")
    with pytest.raises(ValueError):
        live_client.decode_f32_le_base64(base64.b64encode(b"\x01\x02\x03").decode("ascii"))

    np = pytest.importorskip("numpy")
    res = live_client.CgsResult({"flags": [True, False], "vals": [1.0, 2.5]})
    arrays = res.to_numpy()
    assert "flags" not in arrays
    assert "vals" in arrays
    np.testing.assert_allclose(arrays["vals"], [1.0, 2.5])


def test_live_client_init_and_embed_edge_cases() -> None:
    with pytest.raises(ValueError) as exc_info:
        live_client.CgsClient("ftp://127.0.0.1:8790?token=topsecret123")
    assert "topsecret123" not in str(exc_info.value)

    with pytest.raises(ValueError):
        live_client.CgsClient("ws://127.0.0.1:8790/ws/live?a=1\x07")
    for bad_backoff in (True, -0.1, float("nan"), float("inf"), "bad"):
        with pytest.raises(ValueError):
            live_client.CgsClient("http://127.0.0.1:8790", retry_backoff_s=bad_backoff)  # type: ignore[arg-type]

    client = live_client.CgsClient("http://127.0.0.1:8790", token="tok-abc")
    for bad_redeem in (
        "https://evil.example/steal",
        "//evil.example/steal",
        "/bad\\path",
        "/bad\r\npath",
        "/auth/embed?foo=1",
        "/auth/embed#frag",
        "/auth/embed?token=topsecret123",
    ):
        with mock.patch.object(
            client,
            "create_embed_ticket",
            return_value={"ticket": "t1", "redeem_path": bad_redeem},
        ):
            with pytest.raises(ValueError, match="redeem_path") as redeem_exc:
                client.embed()
            assert "topsecret123" not in str(redeem_exc.value)


def test_live_client_rpc_malformed_error_redaction_nan_and_timeout_no_retry() -> None:
    class _StaticWs:
        def __init__(self, responses: list[Any]) -> None:
            self._responses = list(responses)
            self.sent = 0
            self.closed = False

        def send_text(self, _text: str) -> None:
            self.sent += 1

        def recv_text(self) -> str:
            item = self._responses.pop(0)
            if isinstance(item, Exception):
                raise item
            return item

        def close(self) -> None:
            self.closed = True

    c = live_client.CgsClient("http://127.0.0.1:8790", token="tok-http", live_token="tok-live")

    # Non-dict error object
    c._ws = _StaticWs([json.dumps({"jsonrpc": "2.0", "id": 1, "error": "boom tok-live"})])  # type: ignore[assignment]
    with pytest.raises(live_client.LiveRpcError) as err1:
        c.rpc("ping")
    assert err1.value.code == -32000
    assert "tok-live" not in str(err1.value)

    # Boolean / non-int error code + secret redaction
    c._ws = _StaticWs(
        [json.dumps({"jsonrpc": "2.0", "id": 2, "error": {"code": True, "message": "bad Bearer xyz hf_1234567890"}})]
    )  # type: ignore[assignment]
    with pytest.raises(live_client.LiveRpcError) as err2:
        c.rpc("ping")
    assert err2.value.code == -32000
    assert "xyz" not in str(err2.value)
    assert "hf_1234567890" not in str(err2.value)

    # Non-finite JSON constant rejected and socket closed
    ws_nan = _StaticWs(['{"jsonrpc": "2.0", "id": 3, "result": {"x": NaN}}'])
    c._ws = ws_nan  # type: ignore[assignment]
    with pytest.raises(ValueError, match="Non-finite"):
        c.rpc("ping")
    assert ws_nan.closed is True
    assert c._ws is None

    # TimeoutError on reused socket must NOT retry automatically
    ws_to = _StaticWs([TimeoutError("slow")])
    c._ws = ws_to  # type: ignore[assignment]
    with mock.patch.object(c, "connect") as m_conn:
        with pytest.raises(TimeoutError):
            c.rpc("set_camera")
    assert ws_to.closed is True
    m_conn.assert_not_called()


def test_live_client_http_redacts_secrets_truncates_and_rejects_bad_headers_and_json() -> None:
    c = live_client.CgsClient("http://127.0.0.1:8790", token="secret-bearer-token")

    with pytest.raises(ValueError):
        c._http_json("GET", "/api/health", extra_headers={"X-Test\r\nEvil": "1"})
    with pytest.raises(ValueError):
        c._http_bytes("GET", "/api/health", extra_headers={"X-Test": "ok\nInjected"})
    with pytest.raises(ValueError):
        c.tng_search(api_key="bad\r\nkey")

    # HTTP 500 echoing bearer token, API key, hf token, and large body
    err_resp = mock.MagicMock()
    err_resp.status = 500
    err_resp.read.return_value = (
        b"err secret-bearer-token api-secret-99 Bearer othertok hf_abcdef123456 " + b"Z" * 5000
    )
    fake_conn = mock.MagicMock()
    fake_conn.getresponse.return_value = err_resp
    with mock.patch("http.client.HTTPConnection", return_value=fake_conn):
        with pytest.raises(RuntimeError) as exc_info:
            c._http_json(
                "GET",
                "/api/health?token=querysecret&ok=1",
                extra_headers={"X-TNG-API-Key": "api-secret-99"},
            )
    msg = str(exc_info.value)
    assert "secret-bearer-token" not in msg
    assert "api-secret-99" not in msg
    assert "othertok" not in msg
    assert "hf_abcdef123456" not in msg
    assert "querysecret" not in msg
    assert len(msg) < 2300

    # Same redaction on _http_bytes
    with mock.patch("http.client.HTTPConnection", return_value=fake_conn):
        with pytest.raises(RuntimeError) as b_exc:
            c._http_bytes("GET", "/api/maps/fits?api_key=qkey99")
    b_msg = str(b_exc.value)
    assert "secret-bearer-token" not in b_msg
    assert "qkey99" not in b_msg

    # Token straddling byte 2048 is redacted before preview truncation
    boundary_resp = mock.MagicMock()
    boundary_resp.status = 500
    boundary_resp.read.return_value = (b"A" * 2040) + b"secret-bearer-token" + (b"B" * 100)
    fake_conn_boundary = mock.MagicMock()
    fake_conn_boundary.getresponse.return_value = boundary_resp
    with mock.patch("http.client.HTTPConnection", return_value=fake_conn_boundary):
        with pytest.raises(RuntimeError) as boundary_exc:
            c._http_json("GET", "/api/health")
    assert "secret-b" not in str(boundary_exc.value)

    # Non-finite JSON (NaN) rejected cleanly
    nan_resp = mock.MagicMock()
    nan_resp.status = 200
    nan_resp.read.return_value = b'{"x": NaN, "echo": "secret-bearer-token"}'
    nan_resp.getheader.return_value = "application/json"
    fake_conn2 = mock.MagicMock()
    fake_conn2.getresponse.return_value = nan_resp
    with mock.patch("http.client.HTTPConnection", return_value=fake_conn2):
        with pytest.raises(RuntimeError, match="non-JSON") as nan_exc:
            c.health()
    assert "secret-bearer-token" not in str(nan_exc.value)


def test_live_client_cli_and_offline_self_test(capsys: pytest.CaptureFixture[str]) -> None:
    assert live_client.main(["--self-test"]) == 0
    assert "PASS:" in capsys.readouterr().out

    rc_bad = live_client.main(["--url", "ftp://user:pw@127.0.0.1:8790?token=cli-secret"])
    assert rc_bad == 2
    err_out = capsys.readouterr().err
    assert "cli-secret" not in err_out
    assert "pw@" not in err_out

    with mock.patch.object(live_client, "_run_live_self_test", side_effect=RuntimeError("Bearer leaked-tok")):
        rc_fail = live_client.main(["--self-test", "--url", "https://example.invalid/app?token=url-secret"])
    assert rc_fail == 1
    fail_err = capsys.readouterr().err
    assert "leaked-tok" not in fail_err
    assert "url-secret" not in fail_err

    with mock.patch.object(live_client, "_run_live_self_test", return_value=None):
        rc_ok = live_client.main(["--self-test", "--url", "https://example.invalid/app?token=url-secret"])
    assert rc_ok == 0
    ok_out = capsys.readouterr().out
    assert "url-secret" not in ok_out
    assert "PASS:" in ok_out


# ---------------------------------------------------------------------------
# 2. scripts/verify_api_route_parity.py
# ---------------------------------------------------------------------------


def test_route_parity_router_fn_regex_stops_at_semicolon() -> None:
    code = """
    pub fn decl_only() -> Router;
    pub fn helper() -> bool {
        let _x = 1;
        true
    }
    """
    fns = route_parity._parse_router_functions(code, "mod", "crates/cgs-server/src/mod.rs")
    assert fns == []


def test_route_parity_cli_handles_bad_utf8_syntax_error_and_file_root(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    repo = tmp_path / "repo"
    server_dir = repo / route_parity.SERVER_SRC_REL
    server_dir.mkdir(parents=True)
    ui_path = repo / route_parity.UI_CLIENT_REL
    ui_path.parent.mkdir(parents=True)
    py_path = repo / route_parity.PY_CLIENT_REL
    py_path.parent.mkdir(parents=True)

    # Invalid UTF-8 in Rust file -> clean exit 2 with JSON error
    (server_dir / "lib.rs").write_bytes(b"\xff\xfe\x00not-utf8")
    ui_path.write_text("export const x = '/api/health';\n", encoding="utf-8")
    py_path.write_text("x = '/api/health'\n", encoding="utf-8")
    assert route_parity.main(["--repo-root", str(repo), "--json"]) == 2
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is False
    assert "error" in payload

    # Valid Rust, invalid Python syntax -> clean exit 2
    (server_dir / "lib.rs").write_text(
        'pub fn build_router() -> Router { Router::new().route("/api/health", get(h)) }',
        encoding="utf-8",
    )
    py_path.write_text("def broken(:\n", encoding="utf-8")
    assert route_parity.main(["--repo-root", str(repo)]) == 2
    assert "ERROR:" in capsys.readouterr().err

    # repo-root pointing to a regular file -> clean exit 2
    regular_file = tmp_path / "not_a_dir.txt"
    regular_file.write_text("hi", encoding="utf-8")
    assert route_parity.main(["--repo-root", str(regular_file), "--json"]) == 2
    assert json.loads(capsys.readouterr().out)["ok"] is False

    # ValueError / RecursionError handled cleanly -> exit 2
    with mock.patch.object(route_parity, "audit_api_route_parity", side_effect=RecursionError("too deep")):
        assert route_parity.main(["--repo-root", str(repo), "--json"]) == 2
    assert json.loads(capsys.readouterr().out)["ok"] is False


def test_route_parity_strip_helpers_and_normalize_edges() -> None:
    assert route_parity.strip_rust_cfg_test_items("#[cfg(test)] mod dangling") == ""
    raw_rs = 'let s = r#"// not a comment /* */"#; /* outer /* inner */ end */ let y = 1;'
    cleaned = route_parity.strip_rust_comments(raw_rs)
    assert 'r#"// not a comment /* */"#' in cleaned
    assert "outer" not in cleaned
    assert "let y = 1;" in cleaned
    assert route_parity.normalize_route_path("http://user:pw@127.0.0.1:8000/api/items/:id#top?a=1") == (
        "/api/items/{param}"
    )
    assert route_parity.route_matches("", "/api/health") is False


# ---------------------------------------------------------------------------
# 3. scripts/verify_hosted_cells_raycast.py
# ---------------------------------------------------------------------------


def test_raycast_validation_clip_and_link_cache_edges(tmp_path: Path) -> None:
    vr = _load_raycast_module()

    for bad_port in (True, False, 0, -1, 65536, "8080"):
        with pytest.raises(ValueError):
            vr._validate_port(bad_port)
    for bad_t in (True, False, 0, -1.0, float("nan"), float("inf"), "abc"):
        with pytest.raises(ValueError):
            vr._validate_timeout(bad_t)
    for bad_part in ("", 123, "../escape", "a/../b", "a\\b", "a?b", "a#b", "a\nb", "/leading", "a//b"):
        with pytest.raises(ValueError):
            vr._validate_path_component(bad_part, "path")
    with pytest.raises(ValueError):
        vr._validate_path_component("org/repo", "repo", allow_slash=False)
    assert vr._validate_path_component("repo-1", "repo", allow_slash=False) == "repo-1"
    assert vr._validate_path_component("obj1/gas.cgs1", "path") == "obj1/gas.cgs1"

    assert vr.clip([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], True) is None
    assert vr.clip([0.0, 0.0], [10.0, 0.0], 100.0) is None
    assert vr.clip(["bad", 0.0, 0.0], [10.0, 0.0, 0.0], 100.0) is None

    # link_cache skips shallow hf/gas.cgs1 and never deletes source when cache == root
    root = tmp_path / "root"
    shallow = root / "hf" / "gas.cgs1"
    shallow.parent.mkdir(parents=True)
    shallow.write_bytes(b"shallow")
    nested = root / "hf" / "repo" / "obj" / "gas.cgs1"
    nested.parent.mkdir(parents=True)
    nested.write_bytes(b"CGS1")
    vr.link_cache(root, tmp_path / "cache")
    assert (tmp_path / "cache" / "hf" / "repo" / "resolve" / "main" / "obj" / "gas.cgs1").read_bytes() == b"CGS1"

    # Running with cache structured identically to dst must not unlink source
    same_cache = tmp_path / "same"
    src_same = same_cache / "hf" / "repo" / "resolve" / "main" / "gas.cgs1"
    src_same.parent.mkdir(parents=True)
    src_same.write_bytes(b"KEEP")
    vr.link_cache(same_cache, same_cache)
    assert src_same.read_bytes() == b"KEEP"


def test_raycast_post_against_loopback_server_edge_cases() -> None:
    vr = _load_raycast_module()

    mode = {"kind": "ok"}

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args: object) -> None:
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0") or "0")
            _ = self.rfile.read(length)
            k = mode["kind"]
            if k == "sleep":
                time.sleep(0.4)
                return
            status = 200
            body = b'{"ok": true}'
            if k == "http500":
                status = 500
                body = b"Bearer secret-tok hf_1234567890 " + b"A" * 4000
            elif k == "malformed":
                body = b"{not-json"
            elif k == "nan":
                body = b'{"x": NaN}'
            elif k == "bad_utf8":
                body = b"\xff\xfe"
            elif k == "list":
                body = b"[1, 2, 3]"
            elif k == "huge":
                body = b'{"pad": "' + b"x" * 64 + b'"}'
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with _loopback_http_server(Handler) as (_url, port):
        assert vr.post(port, {"a": 1}, timeout=2.0) == {"ok": True}

        with pytest.raises(ValueError):
            vr.post(port, {"bad": float("nan")}, timeout=2.0)
        with pytest.raises(ValueError):
            vr.post(0, {"a": 1})
        with pytest.raises(ValueError):
            vr.post(port, {"a": 1}, timeout=float("nan"))

        mode["kind"] = "http500"
        with pytest.raises(RuntimeError) as err500:
            vr.post(port, {"a": 1}, timeout=2.0)
        assert "secret-tok" not in str(err500.value)
        assert "hf_1234567890" not in str(err500.value)
        assert len(str(err500.value)) < 2200

        for bad_kind in ("malformed", "nan", "bad_utf8", "list"):
            mode["kind"] = bad_kind
            with pytest.raises(RuntimeError):
                vr.post(port, {"a": 1}, timeout=2.0)

        mode["kind"] = "huge"
        with mock.patch.object(vr, "MAX_RESPONSE_BYTES", 16):
            with pytest.raises(ValueError, match="exceeds"):
                vr.post(port, {"a": 1}, timeout=2.0)

        mode["kind"] = "sleep"
        with pytest.raises((TimeoutError, OSError, http.client.HTTPException)):
            vr.post(port, {"a": 1}, timeout=0.05)


def test_raycast_check_object_and_cli_edge_cases(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    np = pytest.importorskip("numpy")
    vr = _load_raycast_module()

    root = tmp_path / "root"
    cache = tmp_path / "cache"
    rec_dir = root / "hf" / "demo-repo" / "obj1"
    rec_dir.mkdir(parents=True)
    gal_dir = tmp_path / "cutout"
    sl_dir = gal_dir / "library" / "sightlines"
    sl_dir.mkdir(parents=True)
    gal_path = gal_dir / "galaxy.json"
    gal_path.write_text(
        json.dumps({"xhat": [1, 0, 0], "yhat": [0, 1, 0], "Lhat": [0, 0, 1], "center_kpc": [0, 0, 0]}),
        encoding="utf-8",
    )
    rec = {"id": "1", "suite": "TNG50-1", "repo": "demo-repo", "path": "obj1/gas.cgs1", "galaxy": str(gal_path)}
    (rec_dir / "gas.cgs1.json").write_text(json.dumps(rec), encoding="utf-8")

    # Invalid nrays and traversal in repo/path
    with pytest.raises(ValueError):
        vr.check_object(rec, 8790, -1)
    with pytest.raises(ValueError):
        vr.check_object({**rec, "repo": "../evil"}, 8790, 1)

    # Pickled object array rejected by allow_pickle=False
    bad_npz = sl_dir / "00_pickled.npz"
    np.savez(bad_npz, geom=np.array([{"start_kpc": [0, 0, 0]}], dtype=object))
    with pytest.raises(ValueError):
        vr.check_object(rec, 8790, 1)
    bad_npz.unlink()

    # Valid sightline with malformed server responses
    np.savez(
        sl_dir / "01_ok.npz",
        geom=json.dumps({"start_kpc": [-100.0, 0.0, 0.0], "end_kpc": [100.0, 0.0, 0.0], "half_kpc": 100.0}),
        logN_HI=15.0,
    )
    with mock.patch.object(vr, "post", return_value=["not-a-dict"]):
        with pytest.raises(ValueError):
            vr.check_object(rec, 8790, 4)

    base_ok = {
        "source": "hosted_option_b",
        "synthetic": False,
        "abundance_source": "tracked_element_fractions",
        "column_densities_cm2": [1e15] + [0.0] * (len(vr.ORDER) - 1),
        "num_cells_intersected": 7,
        "cache_status": "hit",
    }
    with mock.patch.object(vr, "post", return_value={**base_ok, "column_densities_cm2": [1e15]}):
        with pytest.raises(ValueError):
            vr.check_object(rec, 8790, 4)
    with mock.patch.object(
        vr,
        "post",
        return_value={**base_ok, "column_densities_cm2": [float("nan")] + [0.0] * (len(vr.ORDER) - 1)},
    ):
        with pytest.raises(ValueError):
            vr.check_object(rec, 8790, 4)
    with mock.patch.object(
        vr,
        "post",
        return_value={**base_ok, "column_densities_cm2": [True] + [0.0] * (len(vr.ORDER) - 1)},
    ):
        with pytest.raises(ValueError):
            vr.check_object(rec, 8790, 4)

    # CLI validation -> exit 2
    assert vr.main([str(root), str(cache), "0"]) == 2
    assert vr.main([str(root), str(cache), "70000"]) == 2
    assert vr.main([str(root), str(cache), "8790", "--rays", "-1"]) == 2
    assert vr.main([str(root), str(cache), "8790", "--timeout", "nan"]) == 2
    assert vr.main([str(tmp_path / "missing"), str(cache), "8790"]) == 2
    link_out = tmp_path / "report_link.json"
    link_out.symlink_to(tmp_path / "target.json")
    assert vr.main([str(root), str(cache), "8790", "--out", str(link_out)]) == 2

    # CLI runtime error -> exit 1 with redacted stderr
    with mock.patch.object(vr, "post", side_effect=RuntimeError("Bearer cli-secret-tok")):
        assert vr.main([str(root), str(cache), "8790"]) == 1
    assert "cli-secret-tok" not in capsys.readouterr().err

    # CLI success writes report creating parent dirs
    out_file = tmp_path / "nested" / "report.json"
    with mock.patch.object(vr, "post", return_value=base_ok):
        assert vr.main([str(root), str(cache), "8790", "--out", str(out_file)]) == 0
    report = json.loads(out_file.read_text(encoding="utf-8"))
    assert len(report) == 1
    assert report[0]["n_rays"] == 1


# ---------------------------------------------------------------------------
# 4. scripts/verify_http_transport_contracts.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_url",
    [
        123,
        "http://:8790",
        "http://user:pwsecret@127.0.0.1:8790",
        "http://127.0.0.1\\@evil.example:8790",
        "http://127.0.0.1:8790?token=qsecret",
        "http://127.0.0.1:8790#frag",
        "http://127.0.0.1:8790\r\nX-Inject: 1",
        "http://127.0.0.1:8790\x00",
        "http://127.0.0.1:99999",
        "http://127.0.0.1:notaport",
    ],
)
def test_transport_normalize_base_url_rejects_unsafe_inputs(bad_url: Any) -> None:
    with pytest.raises(ValueError) as exc_info:
        transport.normalize_base_url(bad_url)
    assert "pwsecret" not in str(exc_info.value)
    assert "qsecret" not in str(exc_info.value)


def test_transport_assets_gzip_bomb_and_safe_redirect_handler() -> None:
    html_text = """
    <script src="/assets/../evil.js"></script>
    <script src="/assets\\evil.js"></script>
    <script src="/assets/good-123.js\x07"></script>
    <script src="/assets/good-123.js"></script>
    """
    assert transport.extract_vite_assets(html_text) == ["/assets/good-123.js"]

    # Gzip bomb safety cap
    big_gz = gzip.compress(b"A" * 4096)
    _, is_gz, err = transport.decompress_if_gzip(big_gz, "gzip", max_bytes=128)
    assert is_gz is True
    assert err is not None and "safety limit" in err

    # Safe redirect handler blocks unsafe schemes and strips auth cross-origin
    handler = transport._SafeRedirectHandler()
    req = urllib.request.Request(
        "http://127.0.0.1:8790/api/health",
        headers={
            "Authorization": "Bearer supersecret",
            "Cookie": "sid=abc",
            "X-TNG-API-Key": "tngsecret",
            "X-API-Key": "xapisecret",
            "API-Key": "apisecret",
            "X-Custom": "keep",
        },
    )
    for bad_target in (
        "file:///etc/passwd",
        "ftp://127.0.0.1/file",
        "http://user:pw@127.0.0.1:8790/ok",
        "http://127.0.0.1:8790/bad\r\n",
    ):
        fp = mock.MagicMock()
        with pytest.raises(ValueError):
            handler.redirect_request(req, fp, 302, "Found", {}, bad_target)
        fp.close.assert_called_once()

    same_origin = handler.redirect_request(req, mock.MagicMock(), 302, "Found", {}, "http://127.0.0.1:8790/next")
    assert same_origin is not None
    assert same_origin.get_header("Authorization") == "Bearer supersecret"

    cross_origin = handler.redirect_request(req, mock.MagicMock(), 302, "Found", {}, "http://127.0.0.1:9999/next")
    assert cross_origin is not None
    assert cross_origin.get_header("Authorization") is None
    assert cross_origin.get_header("Cookie") is None
    assert cross_origin.get_header("X-tng-api-key") is None
    assert cross_origin.get_header("X-api-key") is None
    assert cross_origin.get_header("Api-key") is None
    assert cross_origin.get_header("X-custom") == "keep"


def test_transport_http_get_json_nan_and_cli_edges(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        transport.http_get("http://127.0.0.1:8790", "api/health")
    with pytest.raises(ValueError):
        transport.http_get("http://127.0.0.1:8790", "//evil.example/api")
    with pytest.raises(ValueError):
        transport.http_get("http://127.0.0.1:8790", "/api\\bad")
    with pytest.raises(ValueError):
        transport.http_get("http://127.0.0.1:8790", "/api/health", headers={"X-A": "1\r\n2"})
    with pytest.raises(ValueError):
        transport.http_get("http://127.0.0.1:8790", "/api/health", timeout=float("inf"))
    with pytest.raises(ValueError):
        transport.http_get("http://127.0.0.1:8790", "/api/health", max_bytes=True)  # type: ignore[arg-type]

    # Secrets in error reason / query URL are redacted
    http_err = urllib.error.HTTPError(
        "http://127.0.0.1:8790/api/health?token=urltok",
        401,
        "Unauthorized Bearer headtok hf_abcdef123456",
        hdrs=None,  # type: ignore[arg-type]
        fp=None,
    )
    fake_opener = mock.MagicMock()
    fake_opener.open.side_effect = http_err
    with mock.patch("urllib.request.build_opener", return_value=fake_opener):
        resp = transport.http_get("http://127.0.0.1:8790", "/api/health?token=urltok")
    assert resp.status == 401
    assert "urltok" not in resp.url
    assert resp.error is not None
    assert "headtok" not in resp.error
    assert "hf_abcdef123456" not in resp.error

    # Non-finite JSON (NaN) fails verify_json_api_endpoint cleanly
    nan_gz = gzip.compress(b'{"value": NaN}')
    nan_resp = transport.HttpResponse(
        url="http://127.0.0.1:8790/api/health",
        status=200,
        headers={
            "content-type": "application/json",
            "content-encoding": "gzip",
            "access-control-expose-headers": "x-cgs-cache, etag, cache-control",
        },
        raw_body=nan_gz,
        elapsed_ms=1.0,
    )
    with mock.patch.object(transport, "http_get", return_value=nan_resp):
        chk = transport.verify_json_api_endpoint("http://127.0.0.1:8790", "/api/health")
    assert chk.passed is False
    assert any("Invalid JSON payload" in e for e in chk.errors)

    # run_verification argument validation
    with pytest.raises(ValueError):
        transport.run_verification("http://127.0.0.1:8790", timeout=float("nan"))
    with pytest.raises(ValueError):
        transport.run_verification("http://127.0.0.1:8790", origin="http://bad\r\norigin")
    with pytest.raises(ValueError):
        transport.run_verification("http://127.0.0.1:8790", min_max_age=True)  # type: ignore[arg-type]

    # CLI validation -> exit 2
    assert transport.main(["--timeout", "nan"]) == 2
    assert transport.main(["--timeout", "inf"]) == 2
    assert transport.main(["--origin", "http://a\r\nb"]) == 2
    sym_out = tmp_path / "sym.json"
    sym_out.symlink_to(tmp_path / "real.json")
    assert transport.main(["--output", str(sym_out)]) == 2

    # Output path being a directory triggers OSError handled cleanly -> exit 2
    dir_out = tmp_path / "as_dir"
    dir_out.mkdir()
    ok_report = transport.VerificationReport(
        base_url="http://127.0.0.1:8790",
        passed=True,
        total_checks=0,
        passed_checks=0,
        failed_checks=0,
        checks=[],
    )
    with mock.patch.object(transport, "run_verification", return_value=ok_report):
        assert transport.main(["--output", str(dir_out)]) == 2
