#!/usr/bin/env python3
"""HaloSight Python SDK (`cgs_live_client.py`) — Zero-dependency
full-observatory REST & `/ws/live` JSON-RPC 2.0 client.

Designed for Jupyter notebooks, the embedded HaloSight Notebook Console Drawer,
automated astrophysics pipelines, and MCP agents driving an open HaloSight
workstation session in real time.

Note: `scripts/cgs_live_client.py` is the standalone zero-dependency observatory
script; for the installable PyPI package, see `python/cgs_client`. Both share
strict RFC-8259 JSON serialization, bounded notification queues, TLS/retry
controls, and IPv6-safe WebSocket URL handling.

Usage:
    from cgs_live_client import CgsClient

    cgs = CgsClient("http://127.0.0.1:8790")
    print(cgs.health())
    prof = cgs.radial_profiles(n_bins=20)
    fit = cgs.voigt_fit({...})

    # Live WebSocket JSON-RPC 2.0 control:
    with CgsClient("ws://127.0.0.1:8790/ws/live") as client:
        state = client.get_state()
        client.set_3d_field("OVI")
        client.set_camera(projection="ortho", fov=35.0, preset="edge-on")
        frame = client.get_frame(nx=32, ny=32, components=("value", "weight"))

CLI self-test:
    python3 scripts/cgs_live_client.py --self-test
    python3 scripts/cgs_live_client.py --self-test --url ws://127.0.0.1:8790/ws/live
"""

from __future__ import annotations

import argparse
import array
import base64
import collections
import contextlib
import hashlib
import html
import http.client
import json
import math
import os
import re
import socket
import ssl
import struct
import sys
import threading
import time
import urllib.parse
from typing import Any, Iterable, Mapping, Sequence

SDK_VERSION = "0.9.4"
_WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_WS_HANDSHAKE_HEADER_BYTES = 64 * 1024  # 64 KiB
MAX_WS_FRAME_PAYLOAD_BYTES = 64 * 1024 * 1024  # 64 MiB
MAX_WS_CONTROL_FRAMES = 64
MAX_SKIPPED_NOTIFICATIONS = 256
MAX_HTTP_RESPONSE_BYTES = 64 * 1024 * 1024  # 64 MiB
MAX_NOTIFICATIONS = 1000

try:
    from _cgs_http_common import (
        BINARY_ACCEPT,
        BINARY_MIME,
        _IDEMPOTENT_HTTP_METHODS,
        _TASK_ID_RE,
        _TOOLKIT_SLUG_RE,
        _TRANSIENT_HTTP_STATUSES,
        _is_retryable_request,
        _json_dumps_strict,
        _resolve_ssl_context,
        _validate_no_crlf,
        _validate_timeout,
        decode_binary_payload,
        validate_base_url,
        validate_task_id,
        validate_toolkit_id,
    )
except ImportError:
    try:
        from scripts._cgs_http_common import (
            BINARY_ACCEPT,
            BINARY_MIME,
            _IDEMPOTENT_HTTP_METHODS,
            _TASK_ID_RE,
            _TOOLKIT_SLUG_RE,
            _TRANSIENT_HTTP_STATUSES,
            _is_retryable_request,
            _json_dumps_strict,
            _resolve_ssl_context,
            _validate_no_crlf,
            _validate_timeout,
            decode_binary_payload,
            validate_base_url,
            validate_task_id,
            validate_toolkit_id,
        )
    except ImportError:
        _script_dir = os.path.dirname(os.path.abspath(__file__))
        if _script_dir not in sys.path:
            sys.path.insert(0, _script_dir)
        try:
            from _cgs_http_common import (
                BINARY_ACCEPT,
                BINARY_MIME,
                _IDEMPOTENT_HTTP_METHODS,
                _TASK_ID_RE,
                _TOOLKIT_SLUG_RE,
                _TRANSIENT_HTTP_STATUSES,
                _is_retryable_request,
                _json_dumps_strict,
                _resolve_ssl_context,
                _validate_no_crlf,
                _validate_timeout,
                decode_binary_payload,
                validate_base_url,
                validate_task_id,
                validate_toolkit_id,
            )
        except ImportError:
            # Standalone single-file fallback when copied without sibling `_cgs_http_common.py`.
            BINARY_MIME = "application/x-cgs-bin"
            BINARY_ACCEPT = f"{BINARY_MIME}, application/json;q=0.9"
            _TOOLKIT_SLUG_RE = re.compile(r"^[a-z0-9_-]+$")
            _TASK_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")
            _TRANSIENT_HTTP_STATUSES = frozenset({429, 502, 503, 504})
            _IDEMPOTENT_HTTP_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "PUT", "DELETE"})

            def decode_binary_payload(raw: bytes) -> Any:
                raise RuntimeError("CGSBIN01 decoder requires scripts/_cgs_http_common.py")

            def _is_retryable_request(method: str, headers: Any = None) -> bool:
                if not isinstance(method, str):
                    return False
                verb = method.strip().upper()
                if not verb:
                    return False
                if verb in _IDEMPOTENT_HTTP_METHODS:
                    return True
                if headers:
                    for k, v in headers.items():
                        if isinstance(k, str) and k.lower() == "idempotency-key" and isinstance(v, str) and v.strip():
                            return True
                return False

            def validate_toolkit_id(toolkit_id: Any) -> str:
                if not isinstance(toolkit_id, str) or not _TOOLKIT_SLUG_RE.fullmatch(toolkit_id):
                    raise ValueError(f"Invalid toolkit_id {toolkit_id!r}: must match ^[a-z0-9_-]+$")
                return toolkit_id

            def validate_task_id(task_id: Any) -> str:
                if (
                    not isinstance(task_id, str)
                    or not task_id
                    or ".." in task_id
                    or not _TASK_ID_RE.fullmatch(task_id)
                ):
                    raise ValueError(f"Invalid task_id {task_id!r}")
                return task_id

            def _validate_no_crlf(value: str, field_name: str = "value") -> str:
                if not isinstance(value, str):
                    raise ValueError(f"Invalid {field_name}: expected a string")
                if "\r" in value or "\n" in value or "\x00" in value:
                    raise ValueError(f"Invalid {field_name}: CR/LF characters are not allowed")
                return value

            def _validate_timeout(value: float, name: str = "timeout") -> float:
                if isinstance(value, bool):
                    raise ValueError(f"{name} must be a finite positive number, got {value!r}")
                try:
                    val = float(value)
                except (TypeError, ValueError) as exc:
                    raise ValueError(f"{name} must be a finite positive number, got {value!r}") from exc
                if not math.isfinite(val) or val <= 0.0:
                    raise ValueError(f"{name} must be a finite positive number, got {value!r}")
                return val

            def _resolve_ssl_context(
                ssl_context: ssl.SSLContext | None,
                ca_bundle: str | os.PathLike[str] | None,
            ) -> ssl.SSLContext | None:
                if ssl_context is not None:
                    return ssl_context
                raw_bundle = ca_bundle if ca_bundle is not None else os.environ.get("CGS_CA_BUNDLE")
                if raw_bundle is None:
                    return None
                bundle = os.fspath(raw_bundle)
                if isinstance(bundle, str):
                    if "\x00" in bundle:
                        raise ValueError("Invalid CA bundle path: NUL byte is not allowed")
                    if ca_bundle is None:
                        bundle = bundle.strip()
                if bundle:
                    return ssl.create_default_context(cafile=bundle)
                return None

            def _json_dumps_strict(obj: Any, **kwargs: Any) -> str:
                return json.dumps(obj, allow_nan=False, **kwargs)

            def validate_base_url(raw_url: str, *, allow_query: bool = True) -> str:
                if not isinstance(raw_url, str):
                    raise ValueError(f"Invalid CGS_URL {raw_url!r}: expected a string")
                if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in raw_url):
                    raise ValueError("Invalid CGS_URL: control characters are not allowed")
                cleaned = raw_url.strip()
                parsed = urllib.parse.urlsplit(cleaned)
                if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
                    raise ValueError(
                        f"Invalid CGS_URL '{raw_url}': only http:// and https:// URLs with a host are allowed"
                    )
                if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
                    raise ValueError("Invalid CGS_URL: embedded credentials (userinfo) are not allowed")
                if "\\" in parsed.netloc:
                    raise ValueError("Invalid CGS_URL: backslash is not allowed in host authority")
                if parsed.fragment or (not allow_query and parsed.query):
                    raise ValueError("Invalid CGS_URL: query strings and fragments are not allowed")
                try:
                    port = parsed.port
                except ValueError as exc:
                    raise ValueError(f"Invalid port in CGS_URL '{raw_url}': {exc}") from exc
                if port is not None and not (1 <= port <= 65535):
                    raise ValueError(f"Invalid port {port} in CGS_URL '{raw_url}': must be in 1..=65535")
                return cleaned.rstrip("/")

CANONICAL_TOOLKIT_SLUGS: tuple[str, ...] = (
    "agama",
    "arepo-sublink",
    "athena",
    "bagpipes",
    "camb-class",
    "cigale",
    "cloudy",
    "colossus",
    "dsps",
    "eazy-sextractor",
    "emcee-dynesty",
    "enzo-grackle",
    "galax",
    "galfit",
    "galapy",
    "galpy-gala",
    "gizmo-fire",
    "grizli",
    "halotools",
    "halox",
    "lenstronomy",
    "linetools",
    "mesa",
    "msaexp",
    "phoebe",
    "pianistpy",
    "powderday",
    "ppxf",
    "prospector",
    "pyigm",
    "pynbody-tangos",
    "pyneb",
    "radex",
    "ramses",
    "rascas",
    "rbcodes",
    "rebound",
    "rockstar",
    "skirt",
    "smart",
    "swift",
    "thor",
    "trident-yt",
    "voigtfit",
    "vpfit",
    "xspec",
)

TOOLKIT_STATUS_SUBPATH: dict[str, str] = {
    "prospector": "bridge",
    "vpfit": "bridge",
    "skirt": "engines",
    "eazy-sextractor": "engines",
}


_MAX_ERROR_BODY_PREVIEW = 2048
_SENSITIVE_QUERY_KEYS = frozenset(
    {"token", "auth", "auth_token", "live_token", "api_key", "apikey", "key", "secret", "password", "ticket"}
)
_SENSITIVE_HEADER_KEYS = frozenset({"authorization", "x-tng-api-key", "x-api-key", "api-key", "cookie"})
_SECRET_TOKEN_RE = re.compile(r"(?i)(Bearer\s+)[^\s\"',;]+|(\bhf_[A-Za-z0-9]{8,})")
_URL_IN_TEXT_RE = re.compile(r"(?:https?|wss?)://[^\s\"'<>]+")


def _reject_non_finite_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token!r}")


def _redact_url(url: str) -> str:
    """Strip userinfo and redact sensitive query parameters from a URL for safe error/log display."""
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError:
        return "<invalid-url>"
    netloc = parsed.netloc
    if "@" in netloc:
        netloc = "***@" + netloc.rsplit("@", 1)[1]
    query = parsed.query
    if query:
        pairs = urllib.parse.parse_qsl(query, keep_blank_values=True)
        redacted_pairs = [
            (k, "***" if k.lower() in _SENSITIVE_QUERY_KEYS else v) for k, v in pairs
        ]
        query = urllib.parse.urlencode(redacted_pairs)
    return urllib.parse.urlunsplit((parsed.scheme, netloc, parsed.path, query, ""))


def _redact_path_query(path: str) -> str:
    """Redact sensitive query parameters from a request path before embedding in error messages."""
    if "?" not in path:
        return path
    base, query = path.split("?", 1)
    pairs = urllib.parse.parse_qsl(query, keep_blank_values=True)
    redacted_pairs = [
        (k, "***" if k.lower() in _SENSITIVE_QUERY_KEYS else v) for k, v in pairs
    ]
    return f"{base}?{urllib.parse.urlencode(redacted_pairs)}"


def _redact_secrets(text: str, *, extra_secrets: Iterable[str | None] = ()) -> str:
    """Redact known bearer/API tokens and sensitive URL parameters from error or log strings."""
    out = _URL_IN_TEXT_RE.sub(lambda m: _redact_url(m.group(0)), text)
    out = _SECRET_TOKEN_RE.sub(lambda m: f"{m.group(1)}***" if m.group(1) else "hf_***", out)
    for secret in extra_secrets:
        if isinstance(secret, str) and secret:
            out = out.replace(secret, "***")
    return out


class LiveRpcError(RuntimeError):
    """Raised when the `/ws/live` JSON-RPC 2.0 server returns an error object."""

    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(f"JSON-RPC error {code}: {message}")
        self.code = code
        self.message = message
        self.data = data

    @property
    def is_superseded(self) -> bool:
        return self.code == -32001 or self.message == "Superseded"


class CgsResult(dict):
    """Dict-compatible observatory result with optional NumPy, Astropy & JupyterLab HTML helpers.

    Subclasses `dict` directly so every standard dictionary access (`res["key"]`,
    `json.dumps(res)`, `.get(...)`) works seamlessly while adding scientific adapters.
    """

    def __init__(
        self,
        data: dict[str, Any] | None = None,
        *,
        title: str = "CGS Result",
        endpoint: str = "",
    ) -> None:
        super().__init__(data or {})
        self._cgs_title = title
        self._cgs_endpoint = endpoint

    def to_numpy(self, key: str | None = None) -> Any:
        """Convert a numeric sequence key (or all top-level numeric arrays) to `numpy.ndarray`."""
        try:
            import numpy as np  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ImportError(
                "numpy is required for .to_numpy(). Install with `pip install numpy`."
            ) from exc

        if key is not None:
            if key not in self:
                raise KeyError(f"Key {key!r} not found in result")
            return np.asarray(self[key])

        arrays: dict[str, Any] = {}
        for k, v in self.items():
            if isinstance(v, list) and v and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v):
                arrays[k] = np.asarray(v, dtype=float)
        return arrays

    def to_astropy_table(self, key: str | None = None) -> Any:
        """Convert list-of-dicts rows or parallel numeric arrays into an `astropy.table.Table`."""
        try:
            from astropy.table import Table  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ImportError(
                "astropy is required for .to_astropy_table(). Install with `pip install astropy`."
            ) from exc

        target: Any = self[key] if key is not None else None
        if target is None:
            for candidate in ("shells", "bins", "components", "rows", "entries", "lines", "matches"):
                val = self.get(candidate)
                if isinstance(val, list) and val and isinstance(val[0], dict):
                    target = val
                    break

        if isinstance(target, list) and target and isinstance(target[0], dict):
            return Table(rows=target)

        # Fallback: collect equal-length top-level numeric/string lists
        cols: dict[str, list[Any]] = {}
        ref_len: int | None = None
        for k, v in self.items():
            if isinstance(v, list) and v and not isinstance(v[0], (dict, list)):
                if ref_len is None:
                    ref_len = len(v)
                if len(v) == ref_len:
                    cols[k] = v
        if cols:
            return Table(cols)
        return Table([{"key": str(k), "value": str(v)[:120]} for k, v in self.items()])

    def to_quantity(self, key: str, unit: str) -> Any:
        """Return `astropy.units.Quantity` for a numeric scalar or array field."""
        try:
            import astropy.units as u  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ImportError(
                "astropy is required for .to_quantity(). Install with `pip install astropy`."
            ) from exc
        if key not in self:
            raise KeyError(f"Key {key!r} not found in result")
        return self[key] * u.Unit(unit)

    def _repr_html_(self) -> str:
        """Rich JupyterLab HTML summary card (escaped, theme-neutral)."""
        title = html.escape(self._cgs_title)
        endpoint = html.escape(self._cgs_endpoint)
        rows_html: list[str] = []
        for k, v in list(self.items())[:12]:
            key_s = html.escape(str(k))
            if isinstance(v, list):
                val_s = f"list[{len(v)}]"
            elif isinstance(v, dict):
                val_s = f"dict({len(v)} keys)"
            elif isinstance(v, float):
                val_s = f"{v:.4g}"
            else:
                val_s = html.escape(str(v)[:96])
            rows_html.append(
                f"<tr><td style='padding:3px 10px;font-family:monospace;opacity:0.8'>{key_s}</td>"
                f"<td style='padding:3px 10px;font-family:monospace'>{val_s}</td></tr>"
            )
        ep_badge = (
            f" <span style='font-size:11px;opacity:0.7;font-family:monospace'>{endpoint}</span>"
            if endpoint
            else ""
        )
        return (
            "<div style='border:1px solid rgba(148,163,184,0.35);border-radius:8px;"
            "padding:10px 12px;max-width:640px;font-family:system-ui,sans-serif;font-size:12px'>"
            f"<div style='font-weight:600;margin-bottom:6px'>{title}{ep_badge}</div>"
            "<table style='border-collapse:collapse;width:100%'>"
            + "".join(rows_html)
            + "</table></div>"
        )


class _MinimalWebSocket:
    """Zero-dependency RFC 6455 client WebSocket over stdlib `socket`/`ssl`."""

    def __init__(
        self,
        url: str,
        token: str | None = None,
        timeout: float = 10.0,
        *,
        ssl_context: ssl.SSLContext | None = None,
    ) -> None:
        _validate_no_crlf(url, "url")
        if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
            raise ValueError("Invalid WebSocket URL: control characters are not allowed")
        cleaned_url = url.strip()
        parsed = urllib.parse.urlsplit(cleaned_url)
        scheme = parsed.scheme.lower()
        if scheme not in ("ws", "wss") or not parsed.netloc or not parsed.hostname:
            raise ValueError(f"Expected WebSocket (ws or wss) URL with a host, got {_redact_url(cleaned_url)!r}")
        if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
            raise ValueError("Invalid WebSocket URL: embedded credentials (userinfo) are not allowed")
        if "\\" in parsed.netloc:
            raise ValueError("Invalid WebSocket URL: backslash is not allowed in host authority")
        if parsed.fragment:
            raise ValueError("Invalid WebSocket URL: fragments are not allowed")
        try:
            explicit_port = parsed.port
        except ValueError as exc:
            raise ValueError(f"Invalid port in WebSocket URL: {exc}") from exc
        if explicit_port is not None and not (1 <= explicit_port <= 65535):
            raise ValueError(f"Invalid port {explicit_port} in WebSocket URL: must be in 1..=65535")
        self.scheme = scheme
        self.host = parsed.hostname
        self.port = explicit_port if explicit_port is not None else (443 if scheme == "wss" else 80)
        path = parsed.path or "/ws/live"
        if parsed.query:
            path = f"{path}?{parsed.query}"
        self.path = _validate_no_crlf(path, "path")
        self.token = _validate_no_crlf(token, "token") if token is not None else None
        self.timeout = _validate_timeout(timeout, "timeout")
        self.ssl_context = ssl_context
        self._sock: socket.socket | None = None
        self._buf = bytearray()

    def _close_sock_raw(self) -> None:
        if self._sock is not None:
            with contextlib.suppress(OSError):
                self._sock.close()
            self._sock = None

    def connect(self) -> None:
        _validate_no_crlf(self.path, "path")
        if self.token is not None:
            _validate_no_crlf(self.token, "token")
        self._buf.clear()
        raw_sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        self._sock = raw_sock
        try:
            if self.scheme == "wss":
                ctx = self.ssl_context if self.ssl_context is not None else ssl.create_default_context()
                raw_sock = ctx.wrap_socket(raw_sock, server_hostname=self.host)
                self._sock = raw_sock
            raw_sock.settimeout(self.timeout)

            key_bytes = os.urandom(16)
            sec_key = base64.b64encode(key_bytes).decode("ascii")
            expected_accept = base64.b64encode(
                hashlib.sha1((sec_key + _WS_MAGIC).encode("ascii"), usedforsecurity=False).digest()
            ).decode("ascii")

            host_hdr = f"[{self.host}]" if ":" in self.host else self.host
            headers = [
                f"GET {self.path} HTTP/1.1",
                f"Host: {host_hdr}:{self.port}",
                "Upgrade: websocket",
                "Connection: Upgrade",
                f"Sec-WebSocket-Key: {sec_key}",
                "Sec-WebSocket-Version: 13",
            ]
            if self.token:
                headers.append(f"Authorization: Bearer {self.token}")
            handshake = ("\r\n".join(headers) + "\r\n\r\n").encode("ascii")
            self._sock.sendall(handshake)

            while b"\r\n\r\n" not in self._buf:
                if len(self._buf) > MAX_WS_HANDSHAKE_HEADER_BYTES:
                    raise ValueError(
                        f"WebSocket handshake headers exceed {MAX_WS_HANDSHAKE_HEADER_BYTES} bytes"
                    )
                chunk = self._sock.recv(4096)
                if not chunk:
                    raise ConnectionError("WebSocket handshake closed before response headers")
                self._buf.extend(chunk)
                if b"\r\n\r\n" not in self._buf and len(self._buf) > MAX_WS_HANDSHAKE_HEADER_BYTES:
                    raise ValueError(
                        f"WebSocket handshake headers exceed {MAX_WS_HANDSHAKE_HEADER_BYTES} bytes"
                    )

            sep = self._buf.index(b"\r\n\r\n")
            if sep > MAX_WS_HANDSHAKE_HEADER_BYTES:
                raise ValueError(
                    f"WebSocket handshake headers exceed {MAX_WS_HANDSHAKE_HEADER_BYTES} bytes"
                )
            header_block = bytes(self._buf[:sep]).decode("latin-1")
            del self._buf[: sep + 4]

            lines = header_block.split("\r\n")
            status_line = lines[0] if lines else ""
            parts = status_line.split(" ", 2)
            status_code = int(parts[1]) if len(parts) >= 2 and parts[1].isascii() and parts[1].isdigit() else 0
            if status_code != 101:
                safe_line = _redact_secrets(
                    status_line[:_MAX_ERROR_BODY_PREVIEW],
                    extra_secrets=(self.token,),
                )
                raise PermissionError(
                    f"WebSocket upgrade rejected with HTTP {status_code}: {safe_line}"
                )

            resp_headers: dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    resp_headers[k.strip().lower()] = v.strip()

            got_accept = resp_headers.get("sec-websocket-accept", "")
            if got_accept != expected_accept:
                raise ConnectionError("Invalid Sec-WebSocket-Accept header during handshake")
        except Exception:
            self._close_sock_raw()
            raise

    def _read_exact(self, n: int, *, deadline: float | None = None) -> bytes:
        sock = self._sock
        if sock is None:
            raise ConnectionError("WebSocket is not connected")
        while len(self._buf) < n:
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0.0:
                    raise TimeoutError("WebSocket receive timed out")
                sock.settimeout(remaining)
            chunk = sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise ConnectionError("WebSocket connection closed unexpectedly")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        sock = self._sock
        if sock is None:
            raise ConnectionError("WebSocket is not connected")
        header = bytearray()
        header.append(0x80 | (opcode & 0x0F))
        length = len(payload)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        mask = os.urandom(4)
        header.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        sock.sendall(bytes(header) + masked)

    def send_text(self, text: str) -> None:
        self._send_frame(0x1, text.encode("utf-8"))

    def recv_text(self, *, deadline: float | None = None) -> str:
        effective_deadline = (
            deadline if deadline is not None else time.monotonic() + self.timeout
        )
        fragments: list[bytes] = []
        total_bytes = 0
        control_frames = 0
        while True:
            if effective_deadline - time.monotonic() <= 0.0:
                raise TimeoutError("WebSocket receive timed out")
            b1, b2 = self._read_exact(2, deadline=effective_deadline)
            fin = bool(b1 & 0x80)
            opcode = b1 & 0x0F
            masked = bool(b2 & 0x80)
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2, deadline=effective_deadline))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8, deadline=effective_deadline))[0]
            if length > MAX_WS_FRAME_PAYLOAD_BYTES:
                self.close()
                raise ValueError(
                    f"WebSocket frame payload length {length} exceeds {MAX_WS_FRAME_PAYLOAD_BYTES} bytes"
                )
            mask = self._read_exact(4, deadline=effective_deadline) if masked else b""
            payload = self._read_exact(length, deadline=effective_deadline) if length > 0 else b""
            if masked:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))

            if opcode == 0x8:  # Close
                self.close()
                raise ConnectionError("WebSocket closed by server")
            if opcode in (0x9, 0xA):  # Ping / Pong
                control_frames += 1
                if control_frames > MAX_WS_CONTROL_FRAMES:
                    self.close()
                    raise ConnectionError(
                        f"WebSocket exceeded {MAX_WS_CONTROL_FRAMES} consecutive control frames"
                    )
                if opcode == 0x9:
                    self._send_frame(0xA, payload)
                continue
            if opcode in (0x1, 0x2, 0x0):
                if opcode == 0x0 and not fragments:
                    self.close()
                    raise ConnectionError("Unexpected WebSocket continuation frame")
                total_bytes += len(payload)
                if total_bytes > MAX_WS_FRAME_PAYLOAD_BYTES:
                    self.close()
                    raise ValueError(
                        f"WebSocket message payload exceeds {MAX_WS_FRAME_PAYLOAD_BYTES} bytes"
                    )
                fragments.append(payload)
                if fin:
                    return b"".join(fragments).decode("utf-8")
                continue
            self.close()
            raise ConnectionError(f"Unsupported WebSocket opcode: 0x{opcode:x}")

    def close(self) -> None:
        if self._sock is not None:
            with contextlib.suppress(OSError):
                self._send_frame(0x8, b"")
            with contextlib.suppress(OSError):
                self._sock.close()
            self._sock = None


def decode_f32_le_base64(b64_str: str) -> list[float]:
    """Decode a little-endian float32 base64 plane into a Python list of floats."""
    raw = base64.b64decode("".join(b64_str.split()), validate=True)
    arr = array.array("f")
    arr.frombytes(raw)
    if sys.byteorder != "little":
        arr.byteswap()
    return list(arr)


def encode_f32_le_base64(values: Sequence[float]) -> str:
    """Encode a sequence of floats into a little-endian float32 base64 payload."""
    arr = array.array("f", (float(v) for v in values))
    if sys.byteorder != "little":
        arr.byteswap()
    return base64.b64encode(arr.tobytes()).decode("ascii")


def _clean_payload(mapping: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in mapping.items() if v is not None}


class HaloSightLiveClient:
    """Full-Observatory Python SDK for HaloSight (REST + `/ws/live` JSON-RPC 2.0)."""

    sdk_version: str = SDK_VERSION

    def __init__(
        self,
        url: str = "http://127.0.0.1:8790",
        *,
        token: str | None = None,
        live_token: str | None = None,
        timeout: float = 30.0,
        ssl_context: ssl.SSLContext | None = None,
        ca_bundle: str | os.PathLike[str] | None = None,
        max_retries: int = 0,
        retry_backoff_s: float = 0.25,
    ) -> None:
        raw_url = _validate_no_crlf(url, "url").strip() or "http://127.0.0.1:8790"
        if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in raw_url):
            raise ValueError("Invalid CGS_URL: control characters are not allowed")
        if "://" not in raw_url:
            raw_url = f"http://{raw_url}"
        parsed = urllib.parse.urlparse(raw_url)
        scheme = parsed.scheme.lower()
        if scheme not in ("http", "https", "ws", "wss"):
            raise ValueError(f"Unsupported CGS server URL scheme: {_redact_url(raw_url)!r}")

        is_tls = scheme in ("https", "wss")
        self._http_scheme = "https" if is_tls else "http"
        ws_scheme = "wss" if is_tls else "ws"

        # Validate host, port, absence of control chars, and absence of embedded userinfo.
        if scheme in ("http", "https"):
            validate_base_url(raw_url, allow_query=False)
        else:
            http_equiv = urllib.parse.urlunsplit(
                (self._http_scheme, parsed.netloc, parsed.path, "", "")
            )
            validate_base_url(http_equiv, allow_query=False)
            if parsed.fragment:
                raise ValueError("Invalid CGS_URL: fragments are not allowed")

        self._host = parsed.hostname or "127.0.0.1"
        host_fmt = f"[{self._host}]" if ":" in self._host else self._host
        self._port = parsed.port or (443 if is_tls else 80)

        base_path = ""
        if scheme in ("http", "https"):
            base_path = parsed.path.rstrip("/")
            ws_path = f"{base_path}/ws/live"
        else:
            ws_path = parsed.path or "/ws/live"
            if parsed.query:
                ws_path = f"{ws_path}?{parsed.query}"
        _validate_no_crlf(base_path, "path")
        _validate_no_crlf(ws_path, "path")
        self._base_path = base_path

        self.base_url = f"{self._http_scheme}://{host_fmt}:{self._port}{base_path}"
        self.url = f"{ws_scheme}://{host_fmt}:{self._port}{ws_path}"
        resolved_token = (
            token
            if token is not None
            else (os.environ.get("CGS_AUTH_TOKEN") or os.environ.get("CGS_LIVE_TOKEN") or None)
        )
        self.token = _validate_no_crlf(resolved_token, "token") if resolved_token is not None else None
        if live_token is not None:
            resolved_live_token: str | None = live_token or None
        elif token is not None:
            resolved_live_token = self.token
        else:
            resolved_live_token = (
                os.environ.get("CGS_LIVE_TOKEN") or os.environ.get("CGS_AUTH_TOKEN") or None
            )
        self.live_token = (
            _validate_no_crlf(resolved_live_token, "live_token")
            if resolved_live_token is not None
            else None
        )
        self.timeout = _validate_timeout(timeout, "timeout")
        if isinstance(max_retries, bool) or not isinstance(max_retries, int) or max_retries < 0:
            raise ValueError(f"max_retries must be a non-negative integer, got {max_retries!r}")
        self.max_retries = max_retries
        if isinstance(retry_backoff_s, bool):
            raise ValueError(f"retry_backoff_s must be a non-negative finite number, got {retry_backoff_s!r}")
        try:
            backoff_val = float(retry_backoff_s)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"retry_backoff_s must be a non-negative finite number, got {retry_backoff_s!r}") from exc
        if not math.isfinite(backoff_val) or backoff_val < 0.0:
            raise ValueError(f"retry_backoff_s must be a non-negative finite number, got {retry_backoff_s!r}")
        self.retry_backoff_s = backoff_val
        self._ssl_context = _resolve_ssl_context(ssl_context, ca_bundle)
        self._ws: _MinimalWebSocket | None = None
        self._next_id = 1
        self.notifications: collections.deque[dict[str, Any]] = collections.deque(
            maxlen=MAX_NOTIFICATIONS
        )

    def connect(self) -> HaloSightLiveClient:
        if self._ws is None:
            ws = _MinimalWebSocket(
                self.url,
                token=self.live_token if self.live_token is not None else self.token,
                timeout=self.timeout,
                ssl_context=self._ssl_context,
            )
            ws.connect()
            self._ws = ws
        return self

    def close(self) -> None:
        if self._ws is not None:
            self._ws.close()
            self._ws = None

    def __enter__(self) -> HaloSightLiveClient:
        return self.connect()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def create_embed_ticket(self) -> CgsResult:
        """Mint a short-lived, single-use browser authentication handoff ticket via `POST /api/auth/embed-ticket`."""
        return self._http_json("POST", "/api/auth/embed-ticket", {}, title="Embed Auth Ticket")

    def embed(
        self,
        workspace: str | None = None,
        object_id: str | None = None,
        height: int = 680,
        *,
        width: int | str = "100%",
        title: str = "HaloSight Workbench",
        authenticate: bool = True,
    ) -> Any:
        """Return a Jupyter/IPython-displayable iframe widget for this HaloSight server.

        When `self.token` is set and `authenticate=True`, mints a single-use handoff ticket via
        `POST /api/auth/embed-ticket` so the iframe establishes an `HttpOnly` `cgs_token` cookie
        without embedding `CGS_AUTH_TOKEN` in HTML or notebook outputs.
        """
        import html as _html

        query_params: dict[str, str] = {}
        if workspace:
            query_params["workspace"] = str(workspace)
        if object_id:
            query_params["object_id"] = str(object_id)
        next_path = "/"
        if query_params:
            next_path = "/?" + urllib.parse.urlencode(query_params)

        src = f"{self.base_url}{next_path}"
        if self.token and authenticate:
            resp = self.create_embed_ticket()
            ticket = resp.get("ticket") if isinstance(resp, Mapping) else None
            redeem_path = resp.get("redeem_path") if isinstance(resp, Mapping) else "/auth/embed"
            if isinstance(ticket, str) and ticket.strip():
                redeem = redeem_path.strip() if isinstance(redeem_path, str) and redeem_path.strip() else "/auth/embed"
                if (
                    not redeem.startswith("/")
                    or redeem.startswith("//")
                    or "\\" in redeem
                    or "?" in redeem
                    or "#" in redeem
                    or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in redeem)
                ):
                    safe_redeem = _redact_secrets(
                        _redact_path_query(redeem.split("#", 1)[0]) + ("#<redacted>" if "#" in redeem else ""),
                        extra_secrets=(self.token, self.live_token),
                    )
                    raise ValueError(f"Invalid embed redeem_path returned by server: {safe_redeem!r}")
                qs = urllib.parse.urlencode({"ticket": ticket.strip(), "next": next_path})
                src = f"{self.base_url}{redeem}?{qs}"

        w_str = f"{width}px" if isinstance(width, int) else str(width)
        h_str = f"{int(height)}px"
        iframe_html = (
            f'<iframe src="{_html.escape(src, quote=True)}" '
            f'title="{_html.escape(title, quote=True)}" '
            f'style="width:{_html.escape(w_str, quote=True)};height:{_html.escape(h_str, quote=True)};border:0;border-radius:8px;" '
            f'allow="fullscreen"></iframe>'
        )

        class _EmbedIframe:
            def __init__(self, html_str: str, url_str: str) -> None:
                self.html = html_str
                self.url = url_str

            def _repr_html_(self) -> str:
                return self.html

            def __repr__(self) -> str:
                return f"<HaloSightEmbed url={self.url!r}>"

        return _EmbedIframe(iframe_html, src)

    # ------------------------------------------------------------------
    # Live JSON-RPC 2.0 WebSocket Control
    # ------------------------------------------------------------------

    def rpc(self, method: str, params: dict[str, Any] | None = None) -> Any:
        """Send a JSON-RPC 2.0 request over `/ws/live` and wait for matching `id`.

        Transparently reconnects once if a previously open WebSocket was closed while idle.
        """
        for attempt in range(2):
            reused_socket = self._ws is not None
            if self._ws is None:
                self.connect()
            ws = self._ws
            if ws is None:
                raise ConnectionError("WebSocket is not connected")

            req_id = self._next_id
            self._next_id += 1
            req = {
                "jsonrpc": "2.0",
                "id": req_id,
                "method": method,
                "params": params or {},
            }
            encoded = _json_dumps_strict(req)
            deadline = time.monotonic() + self.timeout
            skipped_notifications = 0
            received_any_frame = False
            try:
                ws.send_text(encoded)

                while True:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(f"JSON-RPC call '{method}' timed out")
                    raw = (
                        ws.recv_text(deadline=deadline)
                        if isinstance(ws, _MinimalWebSocket)
                        else ws.recv_text()
                    )
                    received_any_frame = True
                    msg = json.loads(raw, parse_constant=_reject_non_finite_json_constant)
                    if not isinstance(msg, dict):
                        raise ValueError("Expected JSON-RPC object frame")
                    if msg.get("id") == req_id:
                        if "error" in msg and msg["error"] is not None:
                            err = msg["error"]
                            if isinstance(err, dict):
                                raw_code = err.get("code", -32000)
                                try:
                                    err_code = -32000 if isinstance(raw_code, bool) else int(raw_code)
                                except (TypeError, ValueError):
                                    err_code = -32000
                                err_msg = _redact_secrets(
                                    str(err.get("message", "Unknown JSON-RPC error")),
                                    extra_secrets=(self.token, self.live_token),
                                )
                                raise LiveRpcError(err_code, err_msg, err.get("data"))
                            raise LiveRpcError(
                                -32000,
                                _redact_secrets(str(err), extra_secrets=(self.token, self.live_token)),
                            )
                        res = msg.get("result")
                        if isinstance(res, dict):
                            return CgsResult(res, title=f"RPC {method}", endpoint="/ws/live")
                        return res
                    skipped_notifications += 1
                    if skipped_notifications > MAX_SKIPPED_NOTIFICATIONS:
                        raise ConnectionError(
                            f"JSON-RPC call '{method}' exceeded {MAX_SKIPPED_NOTIFICATIONS} skipped notifications"
                        )
                    self.notifications.append(msg)
            except LiveRpcError:
                raise
            except TimeoutError:
                self.close()
                raise
            except (ConnectionError, OSError):
                self.close()
                if reused_socket and attempt == 0 and not received_any_frame:
                    continue
                raise
            except Exception:
                self.close()
                raise
        raise ConnectionError(f"JSON-RPC call '{method}' failed after reconnect")

    def get_state(self) -> CgsResult:
        return self.rpc("get_state")

    def set_projection_bounds(
        self,
        start_dist: float,
        dist_max: float,
        *,
        sequence: int | None = None,
    ) -> CgsResult:
        params: dict[str, Any] = {
            "start_dist": float(start_dist),
            "dist_max": float(dist_max),
        }
        if sequence is not None:
            params["sequence"] = int(sequence)
        return self.rpc("set_projection_bounds", params)

    def set_camera(
        self,
        *,
        preset: str | None = None,
        projection: str | None = None,
        fov: float | None = None,
        azimuth: float | None = None,
        elevation: float | None = None,
        distance: float | None = None,
        sequence: int | None = None,
    ) -> CgsResult:
        params = _clean_payload(
            {
                "preset": preset,
                "projection": projection,
                "fov": float(fov) if fov is not None else None,
                "azimuth": float(azimuth) if azimuth is not None else None,
                "elevation": float(elevation) if elevation is not None else None,
                "distance": float(distance) if distance is not None else None,
                "sequence": int(sequence) if sequence is not None else None,
            }
        )
        return self.rpc("set_camera", params)

    def set_3d_field(
        self,
        field: str,
        *,
        scale: str | None = None,
        halo: str | None = None,
        object_id: str | None = None,
        sequence: int | None = None,
    ) -> CgsResult:
        """Switch the active 3D volume field (e.g. `nH`, `T`, `Z`, `OVI`, `K`) via live RPC."""
        params = _clean_payload(
            {
                "field": str(field),
                "scale": scale,
                "halo": halo,
                "object_id": object_id,
                "sequence": int(sequence) if sequence is not None else None,
            }
        )
        return self.rpc("set_field", params)

    def open_lab(self, lab: str, *, tab: str | None = None) -> CgsResult:
        """Broadcast an `open_lab` directive over `/ws/live` to open an observatory modal in the UI."""
        params = _clean_payload({"lab": str(lab), "tab": tab})
        return self.rpc("open_lab", params)

    def set_sightline(
        self,
        *,
        impact_b_kpc: float | None = None,
        azimuth_deg: float | None = None,
        inclination_deg: float | None = None,
        sightline_id: str | None = None,
        cast_now: bool = False,
        length_kpc: float = 400.0,
    ) -> CgsResult:
        """Update the active sightline geometry via `/ws/live` (and optionally cast via REST)."""
        params = _clean_payload(
            {
                "impact_b_kpc": float(impact_b_kpc) if impact_b_kpc is not None else None,
                "azimuth_deg": float(azimuth_deg) if azimuth_deg is not None else None,
                "inclination_deg": float(inclination_deg) if inclination_deg is not None else None,
                "sightline_id": sightline_id,
            }
        )
        if cast_now:
            return self.cast_ray(
                impact_b_kpc=impact_b_kpc if impact_b_kpc is not None else 50.0,
                azimuth_deg=azimuth_deg if azimuth_deg is not None else 0.0,
                inclination_deg=inclination_deg if inclination_deg is not None else 45.0,
                length_kpc=length_kpc,
            )
        return self.rpc("set_sightline", params)

    def get_frame(
        self,
        *,
        nx: int = 32,
        ny: int = 32,
        field: str | None = None,
        components: Iterable[str] = ("value", "weight"),
        sequence: int | None = None,
        include_data: bool = True,
        decode_arrays: bool = True,
    ) -> CgsResult:
        params: dict[str, Any] = {
            "nx": int(nx),
            "ny": int(ny),
            "components": list(components),
            "include_data": bool(include_data),
        }
        if field is not None:
            params["field"] = field
        if sequence is not None:
            params["sequence"] = int(sequence)
        res = self.rpc("get_frame", params)
        if decode_arrays:
            if "value_f32_b64" in res:
                res["value"] = decode_f32_le_base64(res["value_f32_b64"])
            if "weight_f32_b64" in res:
                res["weight"] = decode_f32_le_base64(res["weight_f32_b64"])
        return res

    # ------------------------------------------------------------------
    # Low-Level HTTP JSON Transport
    # ------------------------------------------------------------------

    def _http_json(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        *,
        extra_headers: dict[str, str] | None = None,
        title: str | None = None,
        binary: bool = False,
    ) -> CgsResult:
        _validate_no_crlf(path, "path")
        if self.token is not None:
            _validate_no_crlf(self.token, "token")
        full_path = f"{self._base_path}{path}" if self._base_path else path
        headers = {"Accept": BINARY_ACCEPT if binary else "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if extra_headers:
            for hk, hv in extra_headers.items():
                _validate_no_crlf(hk, "header name")
                _validate_no_crlf(hv, "header value")
            headers.update(extra_headers)
        secrets: list[str | None] = [self.token, self.live_token]
        if extra_headers:
            for hk, hv in extra_headers.items():
                if hk.lower() in _SENSITIVE_HEADER_KEYS:
                    secrets.append(hv)
        safe_path = _redact_path_query(full_path)
        body: bytes | None = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            body = _json_dumps_strict(payload).encode("utf-8")

        can_retry = _is_retryable_request(method, headers)
        attempt = 0
        while True:
            conn: http.client.HTTPConnection
            if self._http_scheme == "https":
                conn = http.client.HTTPSConnection(
                    self._host,
                    self._port,
                    timeout=self.timeout,
                    context=self._ssl_context,
                )
            else:
                conn = http.client.HTTPConnection(self._host, self._port, timeout=self.timeout)
            try:
                conn.request(method, full_path, body=body, headers=headers)
                resp = conn.getresponse()
                raw = resp.read(MAX_HTTP_RESPONSE_BYTES + 1)
                if len(raw) > MAX_HTTP_RESPONSE_BYTES:
                    raise ValueError(
                        f"{method} {safe_path} response exceeds {MAX_HTTP_RESPONSE_BYTES} bytes limit"
                    )
                if can_retry and resp.status in _TRANSIENT_HTTP_STATUSES and attempt < self.max_retries:
                    delay = self.retry_backoff_s * (2**attempt)
                    if delay > 0.0:
                        time.sleep(delay)
                    attempt += 1
                    continue
                if resp.status >= 400:
                    preview = _redact_secrets(
                        raw[: _MAX_ERROR_BODY_PREVIEW * 4].decode("utf-8", "replace"),
                        extra_secrets=secrets,
                    )[:_MAX_ERROR_BODY_PREVIEW]
                    raise RuntimeError(f"{method} {safe_path} returned HTTP {resp.status}: {preview}")
                ct = (resp.getheader("Content-Type") or "").split(";")[0].strip().lower()
                try:
                    if ct == BINARY_MIME:
                        parsed = decode_binary_payload(raw)
                    else:
                        text = raw.decode("utf-8")
                        parsed = json.loads(text, parse_constant=_reject_non_finite_json_constant) if text.strip() else {}
                except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
                    safe_exc = _redact_secrets(str(exc), extra_secrets=secrets)
                    raise RuntimeError(
                        f"{method} {safe_path} returned non-JSON HTTP {resp.status} response: {safe_exc}"
                    ) from exc
                if isinstance(parsed, dict):
                    return CgsResult(parsed, title=title or f"{method} {path}", endpoint=path)
                return CgsResult({"data": parsed}, title=title or f"{method} {path}", endpoint=path)
            except (http.client.HTTPException, TimeoutError, OSError):
                if can_retry and attempt < self.max_retries:
                    delay = self.retry_backoff_s * (2**attempt)
                    if delay > 0.0:
                        time.sleep(delay)
                    attempt += 1
                    continue
                raise
            finally:
                conn.close()

    def _http_bytes(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        *,
        extra_headers: dict[str, str] | None = None,
        accept: str = "application/octet-stream",
    ) -> bytes:
        _validate_no_crlf(path, "path")
        if self.token is not None:
            _validate_no_crlf(self.token, "token")
        full_path = f"{self._base_path}{path}" if self._base_path else path
        headers = {"Accept": accept}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if extra_headers:
            for hk, hv in extra_headers.items():
                _validate_no_crlf(hk, "header name")
                _validate_no_crlf(hv, "header value")
            headers.update(extra_headers)
        secrets: list[str | None] = [self.token, self.live_token]
        if extra_headers:
            for hk, hv in extra_headers.items():
                if hk.lower() in _SENSITIVE_HEADER_KEYS:
                    secrets.append(hv)
        safe_path = _redact_path_query(full_path)
        body: bytes | None = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            body = _json_dumps_strict(payload).encode("utf-8")

        can_retry = _is_retryable_request(method, headers)
        attempt = 0
        while True:
            conn: http.client.HTTPConnection
            if self._http_scheme == "https":
                conn = http.client.HTTPSConnection(
                    self._host,
                    self._port,
                    timeout=self.timeout,
                    context=self._ssl_context,
                )
            else:
                conn = http.client.HTTPConnection(self._host, self._port, timeout=self.timeout)
            try:
                conn.request(method, full_path, body=body, headers=headers)
                resp = conn.getresponse()
                raw = resp.read(MAX_HTTP_RESPONSE_BYTES + 1)
                if len(raw) > MAX_HTTP_RESPONSE_BYTES:
                    raise ValueError(
                        f"{method} {safe_path} response exceeds {MAX_HTTP_RESPONSE_BYTES} bytes limit"
                    )
                if can_retry and resp.status in _TRANSIENT_HTTP_STATUSES and attempt < self.max_retries:
                    delay = self.retry_backoff_s * (2**attempt)
                    if delay > 0.0:
                        time.sleep(delay)
                    attempt += 1
                    continue
                if resp.status >= 400:
                    preview = _redact_secrets(
                        raw[: _MAX_ERROR_BODY_PREVIEW * 4].decode("utf-8", "replace"),
                        extra_secrets=secrets,
                    )[:_MAX_ERROR_BODY_PREVIEW]
                    raise RuntimeError(f"{method} {safe_path} returned HTTP {resp.status}: {preview}")
                return raw
            except (http.client.HTTPException, TimeoutError, OSError):
                if can_retry and attempt < self.max_retries:
                    delay = self.retry_backoff_s * (2**attempt)
                    if delay > 0.0:
                        time.sleep(delay)
                    attempt += 1
                    continue
                raise
            finally:
                conn.close()

    # ------------------------------------------------------------------
    # Core Server, Atlas, Snapshots & Sightline Raycasting
    # ------------------------------------------------------------------

    def health(self) -> CgsResult:
        return self._http_json("GET", "/api/health", title="Server Health")

    def telemetry(self) -> CgsResult:
        return self._http_json("GET", "/api/telemetry", title="Server Telemetry")

    def catalogs(self) -> CgsResult:
        return self._http_json("GET", "/api/catalogs", title="Cosmic Atlas Catalogs")

    def ions(self) -> CgsResult:
        return self._http_json("GET", "/api/ions", title="16-Ion Catalog")

    def emission_lines(self) -> CgsResult:
        return self._http_json("GET", "/api/emission-lines", title="CLOUDY Emission Lines")

    def cloudy_models(self) -> CgsResult:
        return self._http_json("GET", "/api/cloudy/models", title="CLOUDY Ionization Grids")

    def open_snapshot(self, path_or_preset: str, **kwargs: Any) -> CgsResult:
        payload = {"path_or_preset": path_or_preset, **kwargs}
        return self._http_json("POST", "/api/snapshot/open", payload, title="Open Snapshot")

    def cast_ray(
        self,
        *,
        origin_kpc: Sequence[float] | None = None,
        direction: Sequence[float] | None = None,
        length_kpc: float = 400.0,
        step_kpc: float | None = None,
        num_samples: int | None = None,
        redshift: float | None = None,
        hubble_flow: bool | None = None,
        impact_b_kpc: float | None = None,
        azimuth_deg: float = 0.0,
        inclination_deg: float = 45.0,
        hi_model: str | None = None,
        include_absorbers: bool = False,
        spice: dict[str, Any] | None = None,
        salsa_compat: bool | None = None,
        binary: bool = False,
        **kwargs: Any,
    ) -> CgsResult:
        """Cast a 3D sightline via `POST /api/ray/cast` using `RayCastApiRequest` schema."""
        length = float(length_kpc)
        if origin_kpc is None and direction is None:
            b = float(impact_b_kpc if impact_b_kpc is not None else 50.0)
            az = math.radians(float(azimuth_deg))
            inc = math.radians(float(inclination_deg))
            # Match crates/cgs-server/src/ai_workspace.rs canonical sightline semantics:
            # rotate the observer frame around the y-axis by inclination_deg (keeping
            # direction in the x-z plane) and rotate the sky-plane impact vector by azimuth_deg.
            dx = math.sin(inc)
            dy = 0.0
            dz = math.cos(inc)
            ux = math.cos(az) * math.cos(inc)
            uy = math.sin(az)
            uz = -math.cos(az) * math.sin(inc)
            origin_vec = [
                b * ux - 0.5 * length * dx,
                b * uy - 0.5 * length * dy,
                b * uz - 0.5 * length * dz,
            ]
            dir_vec = [dx, dy, dz]
        else:
            origin_vec = [float(v) for v in (origin_kpc if origin_kpc is not None else (-0.5 * length, 50.0, 0.0))]
            dir_vec = [float(v) for v in (direction if direction is not None else (1.0, 0.0, 0.0))]
            if len(origin_vec) != 3 or len(dir_vec) != 3:
                raise ValueError("origin_kpc and direction must each have 3 elements")

        ray: dict[str, Any] = {
            "origin_kpc": origin_vec,
            "direction": dir_vec,
            "length_kpc": length,
        }
        if step_kpc is not None:
            ray["step_kpc"] = float(step_kpc)
        if num_samples is not None:
            ray["num_samples"] = int(num_samples)
        if redshift is not None:
            ray["redshift"] = float(redshift)
        if hubble_flow is not None:
            ray["hubble_flow"] = bool(hubble_flow)

        payload: dict[str, Any] = {"ray": ray, **kwargs}
        if hi_model is not None:
            if hi_model not in ("snapshot", "cloudy", "eeos"):
                raise ValueError(f"Invalid hi_model {hi_model!r}: expected 'snapshot', 'cloudy' or 'eeos'")
            payload["hi_model"] = hi_model
        if include_absorbers:
            payload["include_absorbers"] = True
        if spice is not None or salsa_compat is not None:
            if spice is not None and not isinstance(spice, dict):
                raise ValueError(f"spice must be a dict, got {type(spice).__name__}")
            if salsa_compat is not None and not isinstance(salsa_compat, bool):
                raise ValueError(f"salsa_compat must be a bool, got {salsa_compat!r}")
            merged_spice: dict[str, Any] = dict(spice) if spice is not None else {}
            if salsa_compat is not None:
                merged_spice["salsa_compat"] = salsa_compat
            payload["spice"] = merged_spice
        return self._http_json(
            "POST",
            "/api/ray/cast",
            payload,
            title="Sightline Ray Cast",
            **({"binary": True} if binary else {}),
        )

    def spectrum(self, payload: dict[str, Any] | None = None, *, binary: bool = False) -> CgsResult:
        opts: dict[str, Any] = {"binary": True} if binary else {}
        if payload is None:
            return self._http_json("GET", "/api/spectrum", title="16-Ion Absorption Spectrum", **opts)
        return self._http_json("POST", "/api/spectrum", payload, title="16-Ion Absorption Spectrum", **opts)

    def roi_histogram(self, payload: dict[str, Any]) -> CgsResult:
        """Call `POST /api/roi/histogram` for 3D ROI cell distributions."""
        return self._http_json("POST", "/api/roi/histogram", payload, title="3D ROI Histogram")

    def ray_bundle(self, payload: dict[str, Any], *, binary: bool = False) -> CgsResult:
        """Call `POST /api/ray/bundle` for n x n 16-ion sightline bundles."""
        return self._http_json(
            "POST",
            "/api/ray/bundle",
            payload,
            title="16-Ion Ray Bundle",
            **({"binary": True} if binary else {}),
        )

    # ------------------------------------------------------------------
    # Waves 28B–42A Full-Observatory Typed API Methods
    # ------------------------------------------------------------------

    def radial_profiles(
        self,
        *,
        n_bins: int = 24,
        r_min_kpc: float | None = None,
        r_max_kpc: float | None = None,
        sector: str | None = None,
        r200c_kpc: float | None = None,
        r500c_kpc: float | None = None,
        m200c_msun: float | None = None,
        mstar_msun: float | None = None,
        **kwargs: Any,
    ) -> CgsResult:
        """Call `POST /api/analysis/radial-profiles` for thermodynamic & Voit+15 radial shells."""
        payload = _clean_payload(
            {
                "n_bins": int(n_bins),
                "r_min_kpc": r_min_kpc,
                "r_max_kpc": r_max_kpc,
                "sector": sector,
                "r200c_kpc": r200c_kpc,
                "r500c_kpc": r500c_kpc,
                "m200c_msun": m200c_msun,
                "mstar_msun": mstar_msun,
                **kwargs,
            }
        )
        return self._http_json(
            "POST", "/api/analysis/radial-profiles", payload, title="Radial Profiles"
        )

    def disk_ism(
        self,
        *,
        aperture_kpc: float | None = None,
        m200c_msun: float | None = None,
        radial_bins: int | None = None,
        subhalo_id: int | None = None,
        fallback_preset: str | None = None,
        include_hih2: bool = False,
        h2_model: str = "BR06",
        **kwargs: Any,
    ) -> CgsResult:
        """Call `POST /api/analysis/galaxy-kinematics` (and optionally `POST /api/analysis/hih2`)."""
        payload = _clean_payload(
            {
                "aperture_kpc": aperture_kpc,
                "m200c_msun": m200c_msun,
                "radial_bins": radial_bins,
                "subhalo_id": subhalo_id,
                "fallback_preset": fallback_preset,
                **kwargs,
            }
        )
        kin = self._http_json(
            "POST", "/api/analysis/galaxy-kinematics", payload, title="Disk/ISM Kinematics"
        )
        if include_hih2:
            hih2_res = self.hih2(
                model=h2_model,
                subhalo_id=subhalo_id,
                fallback_preset=fallback_preset,
            )
            return CgsResult(
                {"kinematics": dict(kin), "hih2": dict(hih2_res)},
                title="Disk/ISM Kinematics & HI/H2",
                endpoint="/api/analysis/galaxy-kinematics",
            )
        return kin

    def hih2(
        self,
        *,
        model: str = "BR06",
        pixel_kpc: float | None = None,
        max_radius_kpc: float | None = None,
        subhalo_id: int | None = None,
        fallback_preset: str | None = None,
        **kwargs: Any,
    ) -> CgsResult:
        """Call `POST /api/analysis/hih2` for BR06/K13/GK11 HI/H2 partitioning & KS law."""
        payload = _clean_payload(
            {
                "model": model,
                "pixel_kpc": pixel_kpc,
                "max_radius_kpc": max_radius_kpc,
                "subhalo_id": subhalo_id,
                "fallback_preset": fallback_preset,
                **kwargs,
            }
        )
        return self._http_json("POST", "/api/analysis/hih2", payload, title="HI/H2 & KS Lab")

    def multi_messenger(
        self,
        *,
        maps: Sequence[str] | None = None,
        size: int | None = None,
        view: str | None = None,
        half_extent_kpc: float | None = None,
        demo_scale: str | None = None,
        right: Sequence[float] | None = None,
        up: Sequence[float] | None = None,
        los: Sequence[float] | None = None,
        # Backwards-compatible aliases mapped to canonical ProjectionMapRequest fields:
        preset: str | None = None,
        nx: int | None = None,
        ny: int | None = None,
        binary: bool = False,
        **kwargs: Any,
    ) -> CgsResult:
        """Call `POST /api/projections/map` for X-Ray SB, Compton-y, FRB DM & Faraday RM maps."""
        resolved_size: int | None = int(size) if size is not None else None
        if resolved_size is None:
            if nx is not None and ny is not None:
                resolved_size = max(int(nx), int(ny))
            elif nx is not None:
                resolved_size = int(nx)
            elif ny is not None:
                resolved_size = int(ny)
        resolved_demo_scale = demo_scale if demo_scale is not None else preset
        payload = _clean_payload(
            {
                "maps": list(maps) if maps is not None else None,
                "size": resolved_size,
                "view": view,
                "half_extent_kpc": float(half_extent_kpc) if half_extent_kpc is not None else None,
                "demo_scale": resolved_demo_scale,
                "right": [float(v) for v in right] if right is not None else None,
                "up": [float(v) for v in up] if up is not None else None,
                "los": [float(v) for v in los] if los is not None else None,
                **kwargs,
            }
        )
        return self._http_json(
            "POST",
            "/api/projections/map",
            payload,
            title="Multi-Messenger Maps",
            **({"binary": True} if binary else {}),
        )

    def xray_microcalorimeter(
        self,
        *,
        instrument: str = "XRISM",
        line_complex: str | None = None,
        x_kpc: float | None = None,
        y_kpc: float | None = None,
        aperture_kpc: float | None = None,
        view: str | None = None,
        demo_scale: str | None = None,
        half_extent_kpc: float | None = None,
        **kwargs: Any,
    ) -> CgsResult:
        """Call `POST /api/xray/microcalorimeter` for mock XRISM / Athena X-IFU / LEM spectra."""
        payload = _clean_payload(
            {
                "instrument": instrument,
                "line_complex": line_complex,
                "x_kpc": float(x_kpc) if x_kpc is not None else None,
                "y_kpc": float(y_kpc) if y_kpc is not None else None,
                "aperture_kpc": float(aperture_kpc) if aperture_kpc is not None else None,
                "view": view,
                "demo_scale": demo_scale,
                "half_extent_kpc": float(half_extent_kpc) if half_extent_kpc is not None else None,
                **kwargs,
            }
        )
        return self._http_json(
            "POST", "/api/xray/microcalorimeter", payload, title="X-Ray Microcalorimeter"
        )

    def morph_env(self, *, mode: str = "morphology", **kwargs: Any) -> CgsResult:
        """Call `POST /api/analysis/morphology` and/or `POST /api/analysis/environment`."""
        mode_l = mode.strip().lower()
        if mode_l == "environment":
            return self._http_json(
                "POST", "/api/analysis/environment", dict(kwargs), title="Cosmic Web Environment"
            )
        if mode_l == "both":
            morph = self._http_json(
                "POST", "/api/analysis/morphology", dict(kwargs), title="Optical Morphology"
            )
            env = self._http_json(
                "POST", "/api/analysis/environment", dict(kwargs), title="Cosmic Web Environment"
            )
            return CgsResult(
                {"morphology": dict(morph), "environment": dict(env)},
                title="Morphology & Cosmic Web",
                endpoint="/api/analysis/morphology",
            )
        return self._http_json(
            "POST", "/api/analysis/morphology", dict(kwargs), title="Optical Morphology"
        )

    def shocks_cavities(self, *, mode: str = "shocks", **kwargs: Any) -> CgsResult:
        """Call `/api/shocks/analyze`, `/api/rps/analyze`, or `/api/xray/cavities`."""
        mode_l = mode.strip().lower()
        if mode_l == "rps":
            return self.rps_analyze(**kwargs)
        if mode_l == "cavities":
            return self.xray_cavities(**kwargs)
        return self._http_json("POST", "/api/shocks/analyze", dict(kwargs), title="Shocks Analysis")

    def rps_analyze(self, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/rps/analyze", dict(kwargs), title="Ram-Pressure RPS")

    def xray_cavities(self, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/xray/cavities", dict(kwargs), title="X-Ray Cavities")

    def radio_observatory(self, *, mode: str = "synchrotron", **kwargs: Any) -> CgsResult:
        """Call `POST /api/radio/synchrotron` (or `POST /api/radio/hi21cm` when `mode='hi21cm'`)."""
        if mode.strip().lower() in ("hi21cm", "21cm", "hi"):
            return self.radio_hi21cm(**kwargs)
        return self._http_json(
            "POST", "/api/radio/synchrotron", dict(kwargs), title="Radio Synchrotron"
        )

    def radio_hi21cm(self, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/radio/hi21cm", dict(kwargs), title="HI 21 cm & BTFR")

    def timeseries(self, *, action: str = "manifest", **kwargs: Any) -> CgsResult:
        """Interact with Multi-Epoch Time-Series Studio (`manifest`, `open`, or `frame`)."""
        act = action.strip().lower()
        if act == "open":
            return self._http_json(
                "POST", "/api/timeseries/open", dict(kwargs), title="Time-Series Open"
            )
        if act == "frame":
            return self._http_json(
                "POST", "/api/timeseries/frame", dict(kwargs), title="Time-Series Frame"
            )
        return self._http_json("GET", "/api/timeseries/manifest", title="Time-Series Manifest")

    def lensing(self, **kwargs: Any) -> CgsResult:
        """Call `POST /api/lensing/analyze` for 2D FFT convergence, shear, Einstein rings & arcs."""
        return self._http_json(
            "POST", "/api/lensing/analyze", dict(kwargs), title="Gravitational Lensing"
        )

    def lensing_raytrace(self, **kwargs: Any) -> CgsResult:
        return self._http_json(
            "POST", "/api/lensing/raytrace", dict(kwargs), title="Lensing Raytrace"
        )

    def phase_space(self, **kwargs: Any) -> CgsResult:
        """Call `POST /api/phase-space/analyze` for Rhee+17 cluster phase-space infall lab."""
        return self._http_json(
            "POST", "/api/phase-space/analyze", dict(kwargs), title="Cluster Phase-Space"
        )

    def voigt_fit(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        """Call `POST /api/voigt/fit` for damped Levenberg-Marquardt Voigt multiplet fitting."""
        body = {**(payload or {}), **kwargs}
        return self._http_json("POST", "/api/voigt/fit", body, title="Voigt LM Fit")

    def voigt_aod(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        """Call `POST /api/voigt/aod` for Savage & Sembach (1991) N_a(v) saturation analysis."""
        body = {**(payload or {}), **kwargs}
        return self._http_json("POST", "/api/voigt/aod", body, title="Apparent Optical Depth")

    def voigt_parse_spectrum(self, **kwargs: Any) -> CgsResult:
        """Call `POST /api/voigt/parse-spectrum` to parse 1D FITS/ASCII or load a demo doublet."""
        return self._http_json(
            "POST", "/api/voigt/parse-spectrum", dict(kwargs), title="Parsed 1D Spectrum"
        )

    def voigt_line_catalog(
        self,
        *,
        obs_wave_a: float | None = None,
        z: float | None = None,
        tol_a: float | None = None,
    ) -> CgsResult:
        """Call `GET /api/voigt/line-catalog` for the 54-line rest-wavelength atomic catalog."""
        q = _clean_payload({"obs_wave_a": obs_wave_a, "z": z, "tol_a": tol_a})
        qs = f"?{urllib.parse.urlencode(q)}" if q else ""
        return self._http_json("GET", f"/api/voigt/line-catalog{qs}", title="Atomic Line Catalog")

    def nebular_sed(self, *, mode: str = "full", **kwargs: Any) -> CgsResult:
        """Call `POST /api/nebular-sed/analyze` (or `mode='bpt'` / `mode='sed'`)."""
        mode_l = mode.strip().lower()
        if mode_l == "bpt":
            return self._http_json("POST", "/api/nebular/bpt", dict(kwargs), title="Nebular BPT")
        if mode_l == "sed":
            return self._http_json("POST", "/api/nebular/sed", dict(kwargs), title="UV-ALMA SED")
        return self._http_json(
            "POST", "/api/nebular-sed/analyze", dict(kwargs), title="JWST/ALMA Nebular & SED"
        )

    def multisim_compare(
        self,
        *,
        sim_a: dict[str, Any] | None = None,
        sim_b: dict[str, Any] | None = None,
        field: str = "nH",
        grid_size: int = 48,
        n_radial_bins: int = 16,
        **kwargs: Any,
    ) -> CgsResult:
        """Call `POST /api/compare/multisim` for synchronized dual-sim comparison & KS/EMD."""
        payload = _clean_payload(
            {
                "sim_a": sim_a,
                "sim_b": sim_b,
                "field": field,
                "grid_size": int(grid_size),
                "n_radial_bins": int(n_radial_bins),
                **kwargs,
            }
        )
        return self._http_json(
            "POST", "/api/compare/multisim", payload, title="Multi-Sim Comparison"
        )

    def tng_simulations(self) -> CgsResult:
        return self._http_json("GET", "/api/tng/simulations", title="IllustrisTNG Simulations")

    def tng_search_fields(self) -> CgsResult:
        return self._http_json("GET", "/api/tng/search-fields", title="TNG Search Fields")

    def tng_search(
        self,
        *,
        simulation: str = "TNG50-1",
        snapshot: int = 99,
        filters: Sequence[dict[str, Any]] | None = None,
        limit: int = 10,
        offset: int | None = None,
        order_by: str | None = None,
        api_key: str | None = None,
        **kwargs: Any,
    ) -> CgsResult:
        """Call `POST /api/tng/search` to query IllustrisTNG subhalos."""
        if isinstance(filters, dict):
            raise TypeError(
                "tng_search() 'filters' must be a sequence of {field, min?, max?, eq?} dicts, not a dict"
            )
        extra = dict(kwargs)
        sim_val = extra.pop("sim", simulation)
        snap_val = extra.pop("snap", snapshot)
        payload = _clean_payload(
            {
                "sim": sim_val,
                "snap": int(snap_val),
                "filters": list(filters) if filters is not None else [],
                "limit": int(limit),
                "offset": int(offset) if offset is not None else None,
                "order_by": order_by,
                **extra,
            }
        )
        extra_headers = {"X-TNG-API-Key": _validate_no_crlf(api_key, "api_key")} if api_key else None
        return self._http_json(
            "POST",
            "/api/tng/search",
            payload,
            extra_headers=extra_headers,
            title="IllustrisTNG Search",
        )

    def vo_votable(
        self,
        *,
        kind: str = "components",
        response_format: str = "json",
        **kwargs: Any,
    ) -> CgsResult:
        """Call `POST /api/vo/votable` to export IVOA VOTable 1.4 XML + metadata."""
        payload = {"kind": kind, "response_format": response_format, **kwargs}
        return self._http_json("POST", "/api/vo/votable", payload, title="IVOA VOTable 1.4")

    def vo_citations(self, **kwargs: Any) -> CgsResult:
        """Call `POST /api/vo/citations` for context-aware ADS BibTeX & AAS Methods."""
        return self._http_json("POST", "/api/vo/citations", dict(kwargs), title="Auto-BibTeX")

    def remote_status(self) -> CgsResult:
        """Call `GET /api/remote/status` for active local vs. Remote SSH/HPC cluster target."""
        return self._http_json("GET", "/api/remote/status", title="Remote Compute Status")

    # ------------------------------------------------------------------
    # Wave 46B Notebook Bridge Helpers
    # ------------------------------------------------------------------

    def notebook_status(self) -> CgsResult:
        return self._http_json("GET", "/api/notebook/status", title="Notebook Bridge Status")

    def notebook_snippets(self) -> CgsResult:
        return self._http_json("GET", "/api/notebook/snippets", title="Notebook Snippets")

    def notebook_execute(
        self,
        code: str,
        *,
        timeout_secs: int | None = None,
        context: dict[str, Any] | None = None,
    ) -> CgsResult:
        payload = _clean_payload(
            {"code": code, "timeout_secs": timeout_secs, "context": context}
        )
        return self._http_json("POST", "/api/notebook/execute", payload, title="Notebook Execution")

    # ------------------------------------------------------------------
    # Dual-Engine Toolkits, AI Workspace, Maps, CAMELS, Obs Archive & JWST
    # ------------------------------------------------------------------

    def toolkit_status(self, toolkit_id: str) -> CgsResult:
        """Query dual-engine toolkit availability and status."""
        slug = validate_toolkit_id(toolkit_id)
        subpath = TOOLKIT_STATUS_SUBPATH.get(slug, "status")
        return self._http_json("GET", f"/api/toolkits/{slug}/{subpath}", title=f"Toolkit Status ({slug})")

    def toolkit_run(
        self,
        toolkit_id: str,
        payload: dict[str, Any] | None = None,
        *,
        prefer_upstream: bool | None = None,
        engine_mode: str | None = None,
        **kwargs: Any,
    ) -> CgsResult:
        """Run a HaloSight dual-engine toolkit (`POST /api/toolkits/{toolkit_id}/run`)."""
        slug = validate_toolkit_id(toolkit_id)
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if prefer_upstream is not None:
            if not isinstance(prefer_upstream, bool):
                raise ValueError(f"prefer_upstream must be a bool, got {prefer_upstream!r}")
            body["prefer_upstream"] = prefer_upstream
        if engine_mode is not None:
            if engine_mode not in ("auto", "preview", "upstream"):
                raise ValueError(f"Invalid engine_mode {engine_mode!r}: expected 'auto', 'preview', or 'upstream'")
            body["engine_mode"] = engine_mode
        return self._http_json("POST", f"/api/toolkits/{slug}/run", body, title=f"Toolkit Run ({slug})")

    def toolkit_upstream(
        self,
        toolkit_id: str,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> CgsResult:
        """Run a toolkit's dedicated upstream route (`POST /api/toolkits/{toolkit_id}/upstream`)."""
        slug = validate_toolkit_id(toolkit_id)
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self._http_json("POST", f"/api/toolkits/{slug}/upstream", body, title=f"Toolkit Upstream ({slug})")

    def local_viz_manifest(
        self,
        *,
        n: int | None = None,
        object_id: str | None = None,
        scale: str | None = None,
        suite: str | None = None,
        box_size: float | None = None,
        stretch: str | None = None,
        model: str | None = None,
    ) -> CgsResult:
        """Fetch the live `tng50-viz/2` volume manifest (`GET /api/local-viz/manifest_v2.json`)."""
        q: dict[str, Any] = {}
        if n is not None:
            if isinstance(n, bool) or not isinstance(n, int) or not (16 <= n <= 256):
                raise ValueError(f"n must be an integer in [16, 256], got {n!r}")
            q["n"] = n
        if object_id is not None:
            q["object_id"] = object_id
        if scale is not None:
            q["scale"] = scale
        if suite is not None:
            q["suite"] = suite
        if box_size is not None:
            if isinstance(box_size, bool) or not math.isfinite(float(box_size)) or float(box_size) <= 0.0:
                raise ValueError(f"box_size must be a finite positive number, got {box_size!r}")
            q["box_size"] = float(box_size)
        if stretch is not None:
            q["stretch"] = stretch
        if model is not None:
            q["model"] = model
        qs = urllib.parse.urlencode(q)
        path = f"/api/local-viz/manifest_v2.json?{qs}" if qs else "/api/local-viz/manifest_v2.json"
        return self._http_json("GET", path, title="Local-Viz Manifest (tng50-viz/2)")

    def ai_tools(self) -> CgsResult:
        """Fetch the MCP-compatible AI tool manifest (`GET /api/ai/tools`)."""
        return self._http_json("GET", "/api/ai/tools", title="AI Tool Manifest")

    def ai_execute(
        self,
        tool: str,
        arguments: dict[str, Any] | None = None,
        *,
        policy: str | None = None,
        confirmed: bool = False,
        task_id: str | None = None,
    ) -> CgsResult:
        """Execute a registered HaloSight AI tool (`POST /api/ai/execute`)."""
        body = _clean_payload(
            {
                "tool": tool,
                "arguments": dict(arguments) if arguments is not None else {},
                "confirmed": bool(confirmed),
                "policy": policy,
                "task_id": task_id,
            }
        )
        return self._http_json("POST", "/api/ai/execute", body, title=f"AI Execute ({tool})")

    def agent_plan_and_run(
        self,
        goal: str,
        *,
        tool_policy: str | None = None,
        tool_allowlist: Sequence[str] | None = None,
        confirmed: bool = False,
        confirmed_tool: str | None = None,
        max_steps: int | None = None,
        provider: str | None = None,
        model: str | None = None,
        api_key: str | None = None,
        extra: dict[str, Any] | None = None,
    ) -> CgsResult:
        """Plan and execute a multi-step scientific workflow (`POST /api/ai/agent/plan-and-run`)."""
        body: dict[str, Any] = dict(extra) if extra else {}
        body["goal"] = goal
        body["confirmed"] = bool(confirmed)
        if tool_policy is not None:
            body["tool_policy"] = tool_policy
        if tool_allowlist is not None:
            body["tool_allowlist"] = list(tool_allowlist)
        if confirmed_tool is not None:
            body["confirmed_tool"] = confirmed_tool
        if max_steps is not None:
            body["max_steps"] = int(max_steps)
        if provider is not None:
            body["provider"] = provider
        if model is not None:
            body["model"] = model
        if api_key is not None:
            body["api_key"] = api_key
        return self._http_json("POST", "/api/ai/agent/plan-and-run", body, title="AI Agent Plan & Run")

    def ai_tasks(self) -> CgsResult:
        """List AI workspace tasks (`GET /api/ai/tasks`)."""
        return self._http_json("GET", "/api/ai/tasks", title="AI Workspace Tasks")

    def cancel_ai_task(self, task_id: str) -> CgsResult:
        """Cancel a running AI workspace task (`POST /api/ai/tasks/{id}/cancel`)."""
        tid = validate_task_id(task_id)
        return self._http_json(
            "POST",
            f"/api/ai/tasks/{urllib.parse.quote(tid, safe='')}/cancel",
            {},
            title="Cancel AI Task",
        )

    def camels_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        """Run a CAMELS cosmological suite analysis (`POST /api/camels/analyze`)."""
        body = {**(payload or {}), **kwargs}
        return self._http_json("POST", "/api/camels/analyze", body, title="CAMELS Analysis")

    def camels_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        """Export CAMELS cosmological suite analysis results (`POST /api/camels/export`)."""
        body = {**(payload or {}), **kwargs}
        return self._http_json("POST", "/api/camels/export", body, title="CAMELS Export")

    def obs_archive_catalog(self) -> CgsResult:
        """List curated observational archive targets (`GET /api/obs-archive/catalog`)."""
        return self._http_json("GET", "/api/obs-archive/catalog", title="Obs Archive Catalog")

    def obs_archive_fetch(
        self,
        *,
        target_id: str | None = None,
        url: str | None = None,
        extra: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> CgsResult:
        """Fetch an observational spectrum from allowlisted archives (`POST /api/obs-archive/fetch`)."""
        body = _clean_payload({**(extra or {}), "target_id": target_id, "url": url, **kwargs})
        return self._http_json("POST", "/api/obs-archive/fetch", body, title="Obs Archive Fetch")

    def jwst_nebular_presets(self) -> CgsResult:
        """List curated JWST nebular line diagnostic presets (`GET /api/jwst-nebular/presets`)."""
        return self._http_json("GET", "/api/jwst-nebular/presets", title="JWST Nebular Presets")

    def jwst_nebular_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        """Run JWST nebular line diagnostic analysis (`POST /api/jwst-nebular/analyze`)."""
        body = {**(payload or {}), **kwargs}
        if "preset" in body:
            alias_preset = body.pop("preset")
            if "preset_id" not in body and alias_preset is not None:
                body["preset_id"] = alias_preset
        return self._http_json("POST", "/api/jwst-nebular/analyze", body, title="JWST Nebular Analysis")

    def maps_render(
        self, payload: dict[str, Any] | None = None, *, binary: bool = False, **kwargs: Any
    ) -> CgsResult:
        """Render a 2D temet-style field map (`POST /api/maps/render`)."""
        body = {**(payload or {}), **kwargs}
        return self._http_json(
            "POST",
            "/api/maps/render",
            body,
            title="2D Field Map",
            **({"binary": True} if binary else {}),
        )

    def maps_fits(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> bytes:
        """Render a 2D field map as raw FITS/WCS bytes (`POST /api/maps/fits`)."""
        body = {**(payload or {}), **kwargs}
        return self._http_bytes("POST", "/api/maps/fits", body, accept="application/fits")

    def maps_panel_grid(
        self, payload: dict[str, Any] | None = None, *, binary: bool = False, **kwargs: Any
    ) -> CgsResult:
        """Render a synchronized multi-panel 2D field map grid (`POST /api/maps/panel-grid`)."""
        body = {**(payload or {}), **kwargs}
        return self._http_json(
            "POST",
            "/api/maps/panel-grid",
            body,
            title="2D Map Panel Grid",
            **({"binary": True} if binary else {}),
        )

    # ------------------------------------------------------------------
    # Waves 59B-65B Science Labs & Standard FITS Exporters
    # ------------------------------------------------------------------

    def reionization_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/reionization/analyze", {**(payload or {}), **kwargs}, title="Reionization Lab")

    def reionization_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/reionization/benchmarks", title="Reionization Benchmarks")

    def reionization_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/reionization/export", {**(payload or {}), **kwargs}, title="Reionization Export")

    def neutron_star_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/neutron-star/analyze", {**(payload or {}), **kwargs}, title="Neutron Star EoS")

    def neutron_star_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/neutron-star/benchmarks", title="Neutron Star Benchmarks")

    def neutron_star_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/neutron-star/export", {**(payload or {}), **kwargs}, title="Neutron Star Export")

    def stellar_evo_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/stellar-evo/analyze", {**(payload or {}), **kwargs}, title="Stellar Evolution")

    def stellar_evo_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/stellar-evo/benchmarks", title="Stellar Evolution Benchmarks")

    def stellar_evo_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/stellar-evo/export", {**(payload or {}), **kwargs}, title="Stellar Evolution Export")

    def cmb_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/cmb/analyze", {**(payload or {}), **kwargs}, title="CMB Power Spectra")

    def cmb_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/cmb/benchmarks", title="CMB Benchmarks")

    def cmb_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/cmb/export", {**(payload or {}), **kwargs}, title="CMB Export")

    def cosmo_evo_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/cosmo-evo/analyze", {**(payload or {}), **kwargs}, title="Cosmo Evolution")

    def cosmo_evo_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/cosmo-evo/benchmarks", title="Cosmo Evolution Benchmarks")

    def cosmo_evo_scan_dir(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/cosmo-evo/scan-dir", {**(payload or {}), **kwargs}, title="Cosmo Evolution Scan")

    def cosmo_evo_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/cosmo-evo/export", {**(payload or {}), **kwargs}, title="Cosmo Evolution Export")

    def galactic_dynamics_integrate(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/galactic-dynamics/integrate", {**(payload or {}), **kwargs}, title="Galactic Dynamics")

    def galactic_dynamics_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/galactic-dynamics/benchmarks", title="Galactic Dynamics Benchmarks")

    def galactic_dynamics_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/galactic-dynamics/export", {**(payload or {}), **kwargs}, title="Galactic Dynamics Export")

    def xray_binary_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/xray-binary/analyze", {**(payload or {}), **kwargs}, title="X-Ray Binary")

    def xray_binary_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/xray-binary/benchmarks", title="X-Ray Binary Benchmarks")

    def xray_binary_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/xray-binary/export", {**(payload or {}), **kwargs}, title="X-Ray Binary Export")

    def grb_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/grb/analyze", {**(payload or {}), **kwargs}, title="GRB Afterglow")

    def grb_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/grb/benchmarks", title="GRB Benchmarks")

    def grb_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/grb/export", {**(payload or {}), **kwargs}, title="GRB Export")

    def stellar_wind_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/stellar-wind/analyze", {**(payload or {}), **kwargs}, title="Stellar Wind")

    def stellar_wind_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/stellar-wind/benchmarks", title="Stellar Wind Benchmarks")

    def stellar_wind_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/stellar-wind/export", {**(payload or {}), **kwargs}, title="Stellar Wind Export")

    def blazar_neutrino_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/blazar-neutrino/analyze", {**(payload or {}), **kwargs}, title="Blazar Neutrino")

    def blazar_neutrino_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/blazar-neutrino/benchmarks", title="Blazar Neutrino Benchmarks")

    def blazar_neutrino_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/blazar-neutrino/export", {**(payload or {}), **kwargs}, title="Blazar Neutrino Export")

    def pdr_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/pdr/analyze", {**(payload or {}), **kwargs}, title="PDR Astrochemistry")

    def pdr_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/pdr/benchmarks", title="PDR Benchmarks")

    def pdr_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/pdr/export", {**(payload or {}), **kwargs}, title="PDR Export")

    def export_fits_2d(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> bytes:
        """Export a 2D FITS 4.0 WCS image (`POST /api/export/fits-2d`)."""
        return self._http_bytes("POST", "/api/export/fits-2d", {**(payload or {}), **kwargs}, accept="application/fits")

    def export_fits_cube(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> bytes:
        """Export a 3D FITS 4.0 WCS datacube (`POST /api/export/fits-cube`)."""
        return self._http_bytes("POST", "/api/export/fits-cube", {**(payload or {}), **kwargs}, accept="application/fits")

    def habitability_analyze(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/habitability/analyze", {**(payload or {}), **kwargs}, title="Planetary Habitability")

    def habitability_benchmarks(self) -> CgsResult:
        return self._http_json("GET", "/api/habitability/benchmarks", title="Habitability Benchmarks")

    def habitability_export(self, payload: dict[str, Any] | None = None, **kwargs: Any) -> CgsResult:
        return self._http_json("POST", "/api/habitability/export", {**(payload or {}), **kwargs}, title="Habitability Export")


# Backward-compatible alias for earlier CosmicGasLiveClient imports.
CosmicGasLiveClient = HaloSightLiveClient


class CgsClient(HaloSightLiveClient):
    """Canonical v2 entry point (`from cgs_live_client import CgsClient`)."""


def _run_offline_mock_self_test() -> None:
    """Spin up an in-process RFC 6455 mock server to self-test the Python client standalone."""
    server_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server_sock.bind(("127.0.0.1", 0))
    port = server_sock.getsockname()[1]
    server_sock.settimeout(5.0)
    server_sock.listen(2)

    state: dict[str, Any] = {
        "sequence": 0,
        "scale": "CGM",
        "halo": "cgm-488530",
        "projection": "perspective",
        "depth_bounds": {"start_dist": 0.0, "dist_max": 1.0},
        "camera": {
            "preset": "iso",
            "projection": "perspective",
            "fov": 45.0,
            "azimuth": 38.0,
            "elevation": 26.0,
            "distance": 1.85,
            "start_dist": 0.0,
            "dist_max": 1.0,
        },
        "capabilities": {
            "projection_bounds_supported": True,
            "roi_bundle_supported": True,
            "ions_supported": 16,
        },
    }

    def _send_server_text(conn: socket.socket, text: str) -> None:
        data = text.encode("utf-8")
        hdr = bytearray([0x81])
        if len(data) < 126:
            hdr.append(len(data))
        elif len(data) < 65536:
            hdr.append(126)
            hdr.extend(struct.pack("!H", len(data)))
        else:
            hdr.append(127)
            hdr.extend(struct.pack("!Q", len(data)))
        conn.sendall(bytes(hdr) + data)

    def _recv_exact(conn: socket.socket, n: int) -> bytes:
        buf = bytearray()
        while len(buf) < n:
            chunk = conn.recv(n - len(buf))
            if not chunk:
                raise EOFError
            buf.extend(chunk)
        return bytes(buf)

    def _serve_once() -> None:
        conn: socket.socket | None = None
        try:
            conn, _ = server_sock.accept()
            conn.settimeout(5.0)
            raw = b""
            while b"\r\n\r\n" not in raw:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                raw += chunk
            key = ""
            for line in raw.decode("latin-1").split("\r\n"):
                if line.lower().startswith("sec-websocket-key:"):
                    key = line.split(":", 1)[1].strip()
            accept = base64.b64encode(
                hashlib.sha1((key + _WS_MAGIC).encode("ascii"), usedforsecurity=False).digest()
            ).decode("ascii")
            conn.sendall(
                (
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    "Upgrade: websocket\r\n"
                    "Connection: Upgrade\r\n"
                    f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
                ).encode("ascii")
            )
            while True:
                try:
                    b1, b2 = _recv_exact(conn, 2)
                except EOFError:
                    break
                opcode = b1 & 0x0F
                if opcode == 0x8:
                    break
                length = b2 & 0x7F
                if length == 126:
                    length = struct.unpack("!H", _recv_exact(conn, 2))[0]
                mask = _recv_exact(conn, 4) if (b2 & 0x80) else b""
                payload = _recv_exact(conn, length)
                if mask:
                    payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
                req = json.loads(payload.decode("utf-8"))
                rid = req["id"]
                method = req["method"]
                params = req.get("params") or {}
                if method == "get_state":
                    resp = {"jsonrpc": "2.0", "id": rid, "result": state}
                elif method == "set_projection_bounds":
                    seq = params.get("sequence")
                    if seq is not None and seq <= state["sequence"]:
                        resp = {
                            "jsonrpc": "2.0",
                            "id": rid,
                            "error": {"code": -32001, "message": "Superseded"},
                        }
                    else:
                        state["depth_bounds"] = {
                            "start_dist": params["start_dist"],
                            "dist_max": params["dist_max"],
                        }
                        state["sequence"] = seq if seq is not None else state["sequence"] + 1
                        resp = {
                            "jsonrpc": "2.0",
                            "id": rid,
                            "result": {
                                "status": "ok",
                                "sequence": state["sequence"],
                                "depth_bounds": state["depth_bounds"],
                            },
                        }
                elif method == "get_frame":
                    vals = struct.pack("<4f", -3.5, -2.1, -1.0, -4.2)
                    wts = struct.pack("<4f", 1.0, 2.0, 3.0, 4.0)
                    resp = {
                        "jsonrpc": "2.0",
                        "id": rid,
                        "result": {
                            "status": "ok",
                            "sequence": state["sequence"],
                            "nx": 2,
                            "ny": 2,
                            "value_f32_b64": base64.b64encode(vals).decode("ascii"),
                            "weight_f32_b64": base64.b64encode(wts).decode("ascii"),
                        },
                    }
                else:
                    resp = {
                        "jsonrpc": "2.0",
                        "id": rid,
                        "error": {"code": -32601, "message": f"Method not found: {method}"},
                    }
                _send_server_text(conn, _json_dumps_strict(resp))
        finally:
            if conn is not None:
                with contextlib.suppress(OSError):
                    conn.close()
            server_sock.close()

    t = threading.Thread(target=_serve_once, daemon=True)
    t.start()

    with CgsClient(f"ws://127.0.0.1:{port}/ws/live") as client:
        st = client.get_state()
        if st["capabilities"]["projection_bounds_supported"] is not True:
            raise RuntimeError("Expected projection_bounds_supported=True")
        if st["capabilities"]["ions_supported"] != 16:
            raise RuntimeError("Expected ions_supported=16")

        res = client.set_projection_bounds(0.15, 0.85, sequence=2)
        if res["sequence"] != 2:
            raise RuntimeError(f"Expected sequence 2, got {res['sequence']!r}")
        if abs(res["depth_bounds"]["start_dist"] - 0.15) >= 1e-9:
            raise RuntimeError(f"Unexpected start_dist: {res['depth_bounds']['start_dist']!r}")

        superseded = False
        try:
            client.set_projection_bounds(0.2, 0.7, sequence=1)
        except LiveRpcError as err:
            superseded = err.is_superseded
        if not superseded:
            raise RuntimeError("Expected Superseded error on stale sequence")

        frame = client.get_frame(nx=2, ny=2)
        if len(frame["value"]) != 4:
            raise RuntimeError(f"Expected 4 frame values, got {len(frame['value'])}")
        if abs(frame["value"][0] - (-3.5)) >= 1e-5:
            raise RuntimeError(f"Unexpected frame value[0]: {frame['value'][0]!r}")
        if abs(frame["weight"][3] - 4.0) >= 1e-5:
            raise RuntimeError(f"Unexpected frame weight[3]: {frame['weight'][3]!r}")

    t.join(timeout=2.0)


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def _run_live_self_test(url: str, token: str | None) -> None:
    with CgsClient(url, token=token) as client:
        st = client.get_state()
        caps = st.get("capabilities") or {}
        _require(caps.get("projection_bounds_supported") is True, f"Bad capabilities: {caps}")
        _require(caps.get("roi_bundle_supported") is True, f"Bad capabilities: {caps}")
        _require(caps.get("ions_supported") == 16, f"Bad ions_supported: {caps}")

        seq0 = int(st.get("sequence", 0))
        upd = client.set_projection_bounds(0.15, 0.85, sequence=seq0 + 2)
        _require(upd["sequence"] == seq0 + 2, f"Unexpected sequence: {upd.get('sequence')!r}")
        _require(abs(upd["depth_bounds"]["start_dist"] - 0.15) < 1e-9, "Unexpected start_dist")
        _require(abs(upd["depth_bounds"]["dist_max"] - 0.85) < 1e-9, "Unexpected dist_max")

        superseded = False
        try:
            client.set_projection_bounds(0.25, 0.75, sequence=seq0 + 1)
        except LiveRpcError as err:
            superseded = err.is_superseded
        _require(superseded, "Expected Superseded error on stale sequence")

        cam = client.set_camera(projection="ortho", fov=38.0, preset="edge-on")
        _require(cam["projection"] == "ortho", f"Unexpected projection: {cam.get('projection')!r}")

        frame = client.get_frame(nx=8, ny=8, components=("value", "weight"))
        _require(frame["nx"] == 8 and frame["ny"] == 8, "Unexpected frame dimensions")
        _require(len(frame["value"]) == 64, "Unexpected frame value length")
        _require(len(frame["weight"]) == 64, "Unexpected frame weight length")

        client.set_projection_bounds(0.0, 1.0)
        client.set_camera(projection="perspective", fov=45.0, preset="reset")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="HaloSight Python SDK (REST + Live JSON-RPC 2.0)"
    )
    parser.add_argument(
        "--url",
        default=None,
        help="Server URL (e.g. http://127.0.0.1:8790 or ws://127.0.0.1:8790/ws/live).",
    )
    parser.add_argument(
        "--token",
        default=None,
        help="Optional bearer secret (defaults to CGS_AUTH_TOKEN or CGS_LIVE_TOKEN env var).",
    )
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="Run self-test against --url (or standalone loopback mock if --url omitted).",
    )
    args = parser.parse_args(argv)
    extra_secrets = (
        args.token,
        os.environ.get("CGS_AUTH_TOKEN"),
        os.environ.get("CGS_LIVE_TOKEN"),
    )

    try:
        if args.self_test:
            if args.url:
                _run_live_self_test(args.url, args.token)
                print(f"PASS: live self-test succeeded against {_redact_url(args.url)}")
            else:
                _run_offline_mock_self_test()
                print("PASS: standalone offline RFC 6455 + JSON-RPC self-test succeeded")
            return 0

        target = args.url or "ws://127.0.0.1:8790/ws/live"
        with CgsClient(target, token=args.token) as client:
            print(_json_dumps_strict(client.get_state(), indent=2))
        return 0
    except ValueError as exc:
        print(f"ERROR: {_redact_secrets(str(exc), extra_secrets=extra_secrets)}", file=sys.stderr)
        return 2
    except (
        RuntimeError,
        LiveRpcError,
        ConnectionError,
        PermissionError,
        TimeoutError,
        OSError,
        json.JSONDecodeError,
        AssertionError,
    ) as exc:
        print(f"ERROR: {_redact_secrets(str(exc), extra_secrets=extra_secrets)}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
