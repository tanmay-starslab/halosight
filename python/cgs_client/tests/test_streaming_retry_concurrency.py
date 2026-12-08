"""Reliability tests for WebSocket streaming, HTTP timeouts/retries, cleanup, and concurrency."""

from __future__ import annotations

import asyncio
import base64
import concurrent.futures
import hashlib
import http.client
import http.server
import io
import json
import socket
import struct
import threading
import time
import urllib.error
from typing import Any
from unittest import mock

import pytest

from cgs_client import CgsClient, CgsError, LiveRpcError
from cgs_client.client import _WS_MAGIC, _StdlibWebSocket
from cgs_client.tools import ToolRegistry, halosight_tool


def _make_server_frame(
    opcode: int,
    payload: bytes = b"",
    *,
    fin: bool = True,
    rsv: int = 0,
) -> bytes:
    b1 = (0x80 if fin else 0x00) | ((rsv & 0x07) << 4) | (opcode & 0x0F)
    length = len(payload)
    if length < 126:
        return bytes([b1, length]) + payload
    if length < 65536:
        return bytes([b1, 126]) + struct.pack("!H", length) + payload
    return bytes([b1, 127]) + struct.pack("!Q", length) + payload


class _FakeSocket:
    def __init__(self, chunks: list[bytes] | bytes = b"") -> None:
        if isinstance(chunks, bytes):
            self._chunks: list[bytes] = [chunks] if chunks else []
        else:
            self._chunks = list(chunks)
        self.sent = bytearray()
        self.timeouts: list[float | None] = []
        self.closed = False

    def settimeout(self, t: float | None) -> None:
        self.timeouts.append(t)

    def recv(self, n: int) -> bytes:
        if not self._chunks:
            return b""
        chunk = self._chunks.pop(0)
        if len(chunk) > n:
            self._chunks.insert(0, chunk[n:])
            return chunk[:n]
        return chunk

    def sendall(self, data: bytes) -> None:
        self.sent.extend(data)

    def close(self) -> None:
        self.closed = True


class _LoopbackWsServer:
    """Minimal RFC 6455 loopback server for real socket streaming & concurrency tests."""

    def __init__(self, *, response_delay_s: float = 0.0) -> None:
        self.response_delay_s = response_delay_s
        self._srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._srv.bind(("127.0.0.1", 0))
        self._srv.listen(16)
        self._srv.settimeout(0.2)
        self.port: int = self._srv.getsockname()[1]
        self._stop = threading.Event()
        self.connections = 0
        self.requests_seen = 0
        self._lock = threading.Lock()
        self._threads: list[threading.Thread] = []
        self._accept_thread = threading.Thread(target=self._accept_loop, daemon=True)

    def start(self) -> None:
        self._accept_thread.start()

    def stop(self) -> None:
        self._stop.set()
        try:
            self._srv.close()
        except OSError:
            pass
        self._accept_thread.join(timeout=2.0)
        for t in self._threads:
            t.join(timeout=2.0)

    def _accept_loop(self) -> None:
        while not self._stop.is_set():
            try:
                conn, _ = self._srv.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            with self._lock:
                self.connections += 1
            t = threading.Thread(target=self._handle_conn, args=(conn,), daemon=True)
            self._threads.append(t)
            t.start()

    @staticmethod
    def _recv_exact(conn: socket.socket, n: int) -> bytes:
        buf = bytearray()
        while len(buf) < n:
            chunk = conn.recv(n - len(buf))
            if not chunk:
                raise EOFError
            buf.extend(chunk)
        return bytes(buf)

    def _handle_conn(self, conn: socket.socket) -> None:
        conn.settimeout(2.0)
        try:
            hdr_buf = bytearray()
            while b"\r\n\r\n" not in hdr_buf:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                hdr_buf.extend(chunk)
            sep = hdr_buf.index(b"\r\n\r\n")
            lines = bytes(hdr_buf[:sep]).decode("latin-1").split("\r\n")
            headers: dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()
            sec_key = headers["sec-websocket-key"]
            accept = base64.b64encode(hashlib.sha1((sec_key + _WS_MAGIC).encode("ascii")).digest()).decode("ascii")
            conn.sendall(
                (
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    "Upgrade: websocket\r\n"
                    "Connection: Upgrade\r\n"
                    f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
                ).encode("ascii")
            )
            while not self._stop.is_set():
                try:
                    b1, b2 = self._recv_exact(conn, 2)
                except (EOFError, socket.timeout, OSError):
                    break
                opcode = b1 & 0x0F
                masked = bool(b2 & 0x80)
                length = b2 & 0x7F
                if length == 126:
                    length = struct.unpack("!H", self._recv_exact(conn, 2))[0]
                elif length == 127:
                    length = struct.unpack("!Q", self._recv_exact(conn, 8))[0]
                mask = self._recv_exact(conn, 4) if masked else b""
                payload = self._recv_exact(conn, length) if length > 0 else b""
                if masked:
                    payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
                if opcode == 0x8:
                    conn.sendall(_make_server_frame(0x8, b""))
                    break
                if opcode == 0x1:
                    req = json.loads(payload.decode("utf-8"))
                    with self._lock:
                        self.requests_seen += 1
                    if self.response_delay_s > 0.0:
                        time.sleep(self.response_delay_s)
                    resp = {
                        "jsonrpc": "2.0",
                        "id": req["id"],
                        "result": {
                            "status": "ok",
                            "echo_id": req["id"],
                            "method": req["method"],
                            "params": req.get("params", {}),
                        },
                    }
                    conn.sendall(_make_server_frame(0x1, json.dumps(resp).encode("utf-8")))
        except Exception:
            pass
        finally:
            try:
                conn.close()
            except OSError:
                pass


# ── 1. WebSocket timeouts & deadline restoration ────────────────────────────


def test_ws_connect_enforces_total_handshake_deadline() -> None:
    """Slow-trickle handshake must fail with TimeoutError within timeout and close socket."""
    class _TrickleSock(_FakeSocket):
        def recv(self, n: int) -> bytes:
            time.sleep(0.06)
            return b"H"

    sock = _TrickleSock()
    ws = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=0.12)
    with mock.patch("socket.create_connection", return_value=sock):
        with pytest.raises(TimeoutError, match="handshake timed out"):
            ws.connect()
    assert sock.closed is True
    assert ws._sock is None


def test_ws_recv_text_restores_socket_timeout_and_send_sets_timeout() -> None:
    """_read_exact lowers socket timeout to remaining deadline; recv_text/_send_frame must restore it."""
    sock = _FakeSocket(_make_server_frame(0x1, b'{"ok":true}'))
    ws = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=12.5)
    ws._sock = sock  # type: ignore[assignment]

    text = ws.recv_text(deadline=time.monotonic() + 0.5)
    assert text == '{"ok":true}'
    assert sock.timeouts[-1] == 12.5

    ws.send_text("ping")
    assert sock.timeouts[-1] == 12.5


def test_rpc_does_not_retry_on_timeout_for_reused_websocket() -> None:
    """TimeoutError / socket.timeout on a reused WS must NOT reconnect or re-send the RPC."""
    send_calls = 0

    class _TimeoutWs:
        def __init__(self) -> None:
            self.closed = False

        def send_text(self, text: str) -> None:
            nonlocal send_calls
            send_calls += 1

        def recv_text(self, *, deadline: float | None = None) -> str:
            raise TimeoutError("timed out")

        def close(self) -> None:
            self.closed = True

    c = CgsClient("http://127.0.0.1:8790", timeout=1.0)
    first_ws = _TimeoutWs()
    c._ws = first_ws  # type: ignore[assignment]

    with mock.patch("cgs_client.client._StdlibWebSocket") as ws_ctor:
        with pytest.raises(TimeoutError):
            c.set_camera(preset="iso")

    assert send_calls == 1
    assert first_ws.closed is True
    assert c._ws is None
    ws_ctor.assert_not_called()


# ── 2. WebSocket reconnects & session cleanup ───────────────────────────────


def test_rpc_reconnects_once_on_idle_drop_but_not_after_frame_received() -> None:
    """Reused WS reconnects once if broken before any frame; never retries after a frame arrives."""
    class _StaleThenFreshWs:
        def __init__(self, mode: str) -> None:
            self.mode = mode
            self.closed = False
            self._last_id = 0
            self._recv_count = 0

        def connect(self) -> None:
            return

        def send_text(self, text: str) -> None:
            self._last_id = json.loads(text)["id"]

        def recv_text(self, *, deadline: float | None = None) -> str:
            self._recv_count += 1
            if self.mode == "idle_drop":
                raise ConnectionResetError("peer closed idle socket")
            if self.mode == "notify_then_drop":
                if self._recv_count == 1:
                    return json.dumps({"jsonrpc": "2.0", "method": "state_changed", "params": {}})
                raise ConnectionResetError("dropped mid-response")
            return json.dumps({"jsonrpc": "2.0", "id": self._last_id, "result": {"reconnected": True}})

        def close(self) -> None:
            self.closed = True

    c = CgsClient("http://127.0.0.1:8790", timeout=2.0)
    stale = _StaleThenFreshWs("idle_drop")
    fresh = _StaleThenFreshWs("ok")
    c._ws = stale  # type: ignore[assignment]

    with mock.patch("cgs_client.client._StdlibWebSocket", return_value=fresh):
        res = c.ping_live()
    assert res == {"reconnected": True}
    assert stale.closed is True
    assert c._ws is fresh

    # If a frame (notification) was already received before the disconnect, do NOT silently retry
    mid_drop = _StaleThenFreshWs("notify_then_drop")
    c._ws = mid_drop  # type: ignore[assignment]
    with mock.patch("cgs_client.client._StdlibWebSocket") as ctor:
        with pytest.raises(ConnectionResetError):
            c.ping_live()
    assert mid_drop.closed is True
    assert c._ws is None
    ctor.assert_not_called()


def test_ws_connect_closes_prior_socket_and_disconnected_ops_raise_connection_error() -> None:
    old_sock = _FakeSocket()
    new_sock = _FakeSocket([b"HTTP/1.1 500 Err\r\n\r\n"])
    ws = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
    ws._sock = old_sock  # type: ignore[assignment]
    ws._buf.extend(b"stale")

    with mock.patch("socket.create_connection", return_value=new_sock):
        with pytest.raises(PermissionError):
            ws.connect()

    assert old_sock.closed is True
    assert new_sock.closed is True
    assert ws._sock is None
    assert len(ws._buf) == 0

    with pytest.raises(ConnectionError, match="not connected"):
        ws.send_text("hello")
    with pytest.raises(ConnectionError, match="not connected"):
        ws.recv_text()


def test_client_close_is_idempotent_and_context_manager_cleans_up_on_error() -> None:
    sock = _FakeSocket()
    with pytest.raises(RuntimeError, match="boom"):
        with CgsClient("http://127.0.0.1:8790") as c:
            ws = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live")
            ws._sock = sock  # type: ignore[assignment]
            ws._buf.extend(b"leftover")
            c._ws = ws
            raise RuntimeError("boom")
    assert sock.closed is True
    assert c._ws is None
    assert len(ws._buf) == 0
    # Calling close() again is a safe no-op
    c.close()


# ── 3. Malformed WebSocket & JSON-RPC frames ────────────────────────────────


@pytest.mark.parametrize(
    ("frame", "match"),
    [
        (_make_server_frame(0x1, b"hi", rsv=0x4), "RSV"),
        (_make_server_frame(0x9, b"ping", fin=False), "Fragmented WebSocket control frame"),
        (_make_server_frame(0x9, b"x" * 126, fin=True), "exceeds 125"),
        (_make_server_frame(0x0, b"orphan", fin=True), "Unexpected WebSocket continuation frame"),
        (
            _make_server_frame(0x1, b"part1", fin=False) + _make_server_frame(0x1, b"part2", fin=True),
            "before previous fragmented message completed",
        ),
    ],
)
def test_ws_rejects_malformed_rfc6455_frames_and_closes_socket(frame: bytes, match: str) -> None:
    sock = _FakeSocket(frame)
    ws = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
    ws._sock = sock  # type: ignore[assignment]
    with pytest.raises(ConnectionError, match=match):
        ws.recv_text()
    assert sock.closed is True
    assert ws._sock is None


def test_ws_reassembles_fragmented_text_with_interleaved_ping_and_rejects_bad_utf8() -> None:
    stream = (
        _make_server_frame(0x1, b'{"hello":', fin=False)
        + _make_server_frame(0x9, b"hb", fin=True)
        + _make_server_frame(0x0, b'"world"}', fin=True)
    )
    sock = _FakeSocket(stream)
    ws = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
    ws._sock = sock  # type: ignore[assignment]
    assert ws.recv_text() == '{"hello":"world"}'
    # Pong (0x8A) was sent in reply to Ping
    assert len(sock.sent) >= 6 and sock.sent[0] == 0x8A

    # Invalid UTF-8 closes socket and raises UnicodeDecodeError
    bad_utf8_sock = _FakeSocket(_make_server_frame(0x1, b"\xff\xfe\xfd", fin=True))
    ws2 = _StdlibWebSocket("ws://127.0.0.1:8790/ws/live", timeout=2.0)
    ws2._sock = bad_utf8_sock  # type: ignore[assignment]
    with pytest.raises(UnicodeDecodeError):
        ws2.recv_text()
    assert bad_utf8_sock.closed is True
    assert ws2._sock is None


def test_rpc_handles_malformed_jsonrpc_error_and_bool_id_confusion() -> None:
    class _ScriptedWs:
        def __init__(self, frames: list[str]) -> None:
            self._frames = list(frames)
            self.closed = False

        def send_text(self, text: str) -> None:
            return

        def recv_text(self, *, deadline: float | None = None) -> str:
            return self._frames.pop(0)

        def close(self) -> None:
            self.closed = True

    # 1. `id: true` must NOT match `req_id == 1` (Python `True == 1`); real id=1 frame follows
    c = CgsClient("http://127.0.0.1:8790", timeout=2.0)
    ws_bool = _ScriptedWs([
        json.dumps({"jsonrpc": "2.0", "id": True, "result": {"wrong": True}}),
        json.dumps({"jsonrpc": "2.0", "id": 1, "result": {"right": True}}),
    ])
    c._ws = ws_bool  # type: ignore[assignment]
    res = c.ping_live()
    assert res == {"right": True}
    assert len(c.notifications) == 1

    # 2. Non-dict `error` field raises ValueError and closes socket cleanly (no AttributeError)
    ws_bad_err = _ScriptedWs([json.dumps({"jsonrpc": "2.0", "id": 2, "error": "plain string"})])
    c._ws = ws_bad_err  # type: ignore[assignment]
    with pytest.raises(ValueError, match="JSON-RPC error object"):
        c.ping_live()
    assert ws_bad_err.closed is True
    assert c._ws is None

    # 3. Valid JSON-RPC error raises LiveRpcError without tearing down socket
    ws_rpc_err = _ScriptedWs([
        json.dumps({"jsonrpc": "2.0", "id": 3, "error": {"code": -32001, "message": "Superseded"}})
    ])
    c._ws = ws_rpc_err  # type: ignore[assignment]
    with pytest.raises(LiveRpcError) as exc_info:
        c.ping_live()
    assert exc_info.value.code == -32001
    assert ws_rpc_err.closed is False


# ── 4. HTTP timeout & retry behavior ────────────────────────────────────────


def test_http_error_truncated_body_retries_on_503_and_wraps_in_cgs_error() -> None:
    """IncompleteRead during HTTPError.read() must not escape retry or CgsError wrapping."""
    class _BrokenErrStream(io.BytesIO):
        def read(self, size: int | None = -1) -> bytes:
            raise http.client.IncompleteRead(b"partial", 64)

    c = CgsClient("http://127.0.0.1:8790", max_retries=1, retry_backoff_s=0.0)
    fp1 = _BrokenErrStream()
    err1 = urllib.error.HTTPError("http://127.0.0.1:8790/api/health", 503, "Unavailable", {}, fp1)  # type: ignore[arg-type]
    ok_resp = mock.MagicMock()
    ok_resp.__enter__.return_value = ok_resp
    ok_resp.read.return_value = b'{"status": "ok"}'

    with mock.patch.object(c._opener, "open", side_effect=[err1, ok_resp]) as m_open:
        assert c.health() == {"status": "ok"}
    assert m_open.call_count == 2
    assert fp1.closed is True

    # When retries are exhausted, wraps in CgsError(503, ...) instead of raw IncompleteRead
    fp2 = _BrokenErrStream()
    fp3 = _BrokenErrStream()
    err2 = urllib.error.HTTPError("http://127.0.0.1:8790/api/health", 503, "Unavailable", {}, fp2)  # type: ignore[arg-type]
    err3 = urllib.error.HTTPError("http://127.0.0.1:8790/api/health", 503, "Unavailable", {}, fp3)  # type: ignore[arg-type]
    with mock.patch.object(c._opener, "open", side_effect=[err2, err3]):
        with pytest.raises(CgsError) as exc_info:
            c.health()
    assert exc_info.value.status == 503
    assert fp2.closed is True and fp3.closed is True


def test_http_retry_backoff_and_live_server_timeout() -> None:
    """Verify exponential backoff on transient 429/502/503/504 and real socket timeout."""
    sleep_calls: list[float] = []
    c = CgsClient("http://127.0.0.1:8790", max_retries=2, retry_backoff_s=0.1)

    errs = [
        urllib.error.HTTPError("http://127.0.0.1:8790/api/health", 429, "Too Many", {}, io.BytesIO(b"slow")),  # type: ignore[arg-type]
        urllib.error.HTTPError("http://127.0.0.1:8790/api/health", 504, "Gateway", {}, io.BytesIO(b"timeout")),  # type: ignore[arg-type]
    ]
    ok_resp = mock.MagicMock()
    ok_resp.__enter__.return_value = ok_resp
    ok_resp.read.return_value = b'{"status": "ok"}'

    with mock.patch("cgs_client.client.time.sleep", side_effect=sleep_calls.append), mock.patch.object(
        c._opener, "open", side_effect=[*errs, ok_resp]
    ):
        assert c.health() == {"status": "ok"}
    assert sleep_calls == [pytest.approx(0.1), pytest.approx(0.2)]

    # Real local slow server triggers CgsError timeout cleanly
    attempts = 0

    class _SlowHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                time.sleep(0.35)
                try:
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b'{"status": "late"}')
                except OSError:
                    pass
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"status": "recovered"}')

    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _SlowHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        rc = CgsClient(f"http://127.0.0.1:{port}", timeout=0.12, max_retries=1, retry_backoff_s=0.0)
        assert rc.health() == {"status": "recovered"}
        assert attempts == 2
    finally:
        httpd.shutdown()
        httpd.server_close()


# ── 5. Concurrent thread & async safety ─────────────────────────────────────


def test_concurrent_threaded_and_async_rpc_over_real_loopback_websocket() -> None:
    """Shared CgsClient handles concurrent threads + asyncio.to_thread over a single WS safely."""
    srv = _LoopbackWsServer(response_delay_s=0.002)
    srv.start()
    try:
        with CgsClient(f"http://127.0.0.1:{srv.port}", timeout=5.0) as c:
            def _worker(idx: int) -> int:
                res = c._rpc("echo", {"idx": idx})
                assert res["status"] == "ok"
                assert res["params"] == {"idx": idx}
                return idx

            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
                results = list(ex.map(_worker, range(24)))
            assert results == list(range(24))

            async def _run_async() -> list[dict[str, Any]]:
                return await asyncio.gather(*[asyncio.to_thread(c._rpc, "ping", {"n": i}) for i in range(12)])

            async_results = asyncio.run(_run_async())
            assert len(async_results) == 12
            assert all(r["status"] == "ok" for r in async_results)

        assert srv.connections == 1
        assert srv.requests_seen == 36
    finally:
        srv.stop()


def test_concurrent_close_racing_with_rpc_never_corrupts_state() -> None:
    """Interleaving close() with active _rpc() calls from multiple threads must stay clean."""
    srv = _LoopbackWsServer(response_delay_s=0.003)
    srv.start()
    try:
        c = CgsClient(f"http://127.0.0.1:{srv.port}", timeout=3.0)
        unexpected_errors: list[Exception] = []

        def _caller(i: int) -> None:
            try:
                if i % 4 == 0:
                    c.close()
                else:
                    res = c.ping_live()
                    assert res["status"] == "ok"
            except (ConnectionError, OSError):
                # Acceptable if closed mid-call
                pass
            except Exception as exc:  # noqa: BLE001
                unexpected_errors.append(exc)

        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
            list(ex.map(_caller, range(24)))
        c.close()
        assert unexpected_errors == []
        assert c._ws is None
    finally:
        srv.stop()


def test_tool_registry_thread_safety() -> None:
    """Concurrent register/list_tools/call/unregister on ToolRegistry must not raise RuntimeError."""
    reg = ToolRegistry()

    @halosight_tool(name="base_add", registry=reg)
    def base_add(a: int, b: int) -> int:
        return a + b

    errors: list[Exception] = []

    def _mutator(i: int) -> None:
        try:
            name = f"dyn_tool_{i % 5}"

            def _fn(x: int) -> int:
                return x * 2

            halosight_tool(_fn, name=name, registry=reg, replace=True)
            _ = reg.list_tools()
            _ = reg.names()
            assert reg.call("base_add", {"a": i, "b": 1}) == i + 1
            if i % 3 == 0:
                reg.unregister(name)
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        list(ex.map(_mutator, range(32)))

    assert errors == []
