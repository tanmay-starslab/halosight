"""Zero-dependency stdlib-first Python SDK for HaloSight (`cgs-server`).

Communicates over HTTP/JSON (`urllib.request`) and RFC 6455 WebSocket (`/ws/live` JSON-RPC 2.0)
using only the Python standard library, with optional `numpy` acceleration for 3D volume uploads
and 2D live frame arrays.
"""

from __future__ import annotations

import array
import base64
import collections
import hashlib
import http.client
import importlib
import json
import logging
import math
import numbers
import os
import re
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from typing import Any, Callable, Iterable, Mapping, Sequence, cast

from .jupyter import (
    CgsResponse,  # noqa: F401  (re-exported for `from cgs_client.client import CgsResponse`)
    HaloSightWidget,
    embed_workbench,
    render_client_html,
    wrap_response,
)

_np: Any = None
try:
    _np = importlib.import_module("numpy")
except ImportError:  # pragma: no cover
    _np = None

_WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_RESPONSE_BYTES = 32 * 1024 * 1024  # 32 MiB cap on HTTP response / error reads
MAX_WS_HANDSHAKE_BYTES = 64 * 1024  # 64 KiB cap on WebSocket upgrade response headers
MAX_WS_FRAME_BYTES = 32 * 1024 * 1024  # 32 MiB cap on WebSocket frame / message payloads
MAX_WS_CONTROL_FRAMES = 64  # Cap consecutive ping/pong frames per recv_text() call
MAX_SKIPPED_NOTIFICATIONS = 1000  # Cap skipped JSON-RPC notifications per _rpc() call
MAX_VOLUME_VOXELS = 128 ** 3  # 2,097,152 voxels max for push_numpy_volume
MAX_NOTIFICATIONS = 1000
# Turbulent broadening added by default [km/s]; same as DEFAULT_B_TURB_KMS in cgs-core.
DEFAULT_B_TURB_KMS = 0.0
_TOOLKIT_SLUG_RE = re.compile(r"^[a-z0-9_-]+$")
_TASK_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_TRANSIENT_HTTP_STATUSES = frozenset({429, 502, 503, 504})
_IDEMPOTENT_HTTP_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "PUT", "DELETE"})


BINARY_MIME = "application/x-cgs-bin"
#: Longest total wait of one `hosted_raycast` call: a full 5 minute Hugging Face limit window and a bit.
_MAX_HOSTED_WAIT_S = 330.0
_BINARY_ACCEPT = f"{BINARY_MIME}, application/json;q=0.9"
_BINARY_MAGIC = b"CGSBIN01"
_BINARY_DTYPES = {"f32": ("f", 4), "f64": ("d", 8)}


def decode_binary_payload(raw: bytes) -> Any:
    """Decode a CGSBIN01 body to the JSON tree the server would have sent as text.

    Layout: ``crates/cgs-server/src/binary_payload.rs``. Float blocks become lists of ``float``,
    and NaN becomes ``None``, because JSON writes non-finite numbers as ``null``. f64 fields are
    bit-identical to the JSON text. f32 fields (map pixels) arrive as the exact f32 widened to a
    double, where JSON gives the shortest f32 decimal; both round to the same f32.
    """
    if len(raw) < 12 or raw[:8] != _BINARY_MAGIC:
        raise ValueError("not a CGSBIN01 payload")
    (head_len,) = struct.unpack_from("<I", raw, 8)
    start = 12 + head_len
    if start > len(raw):
        raise ValueError("CGSBIN01 header overruns the payload")
    head = json.loads(raw[12:start].decode("utf-8"), parse_constant=_reject_non_finite_json_constant)

    def block(ref: Any) -> list[float | None] | None:
        if not (isinstance(ref, list) and len(ref) == 3 and ref[0] in _BINARY_DTYPES):
            return None
        _, off, n = ref
        if not all(isinstance(x, int) and not isinstance(x, bool) and x >= 0 for x in (off, n)):
            return None
        code, width = _BINARY_DTYPES[ref[0]]
        lo = start + off
        if lo + n * width > len(raw):
            raise ValueError("CGSBIN01 block overruns the payload")
        vals = array.array(code, raw[lo : lo + n * width])
        if sys.byteorder != "little":
            vals.byteswap()
        return [None if v != v else v for v in vals]

    def walk(v: Any) -> Any:
        if isinstance(v, list):
            return [walk(x) for x in v]
        if isinstance(v, dict):
            if len(v) == 1 and "$cgsbin" in v:
                arr = block(v["$cgsbin"])
                if arr is not None:
                    return arr
            return {k: walk(x) for k, x in v.items()}
        return v

    return walk(head)


def _content_type(resp: Any) -> str:
    return (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()


def _is_retryable_request(method: str, headers: dict[str, str] | None = None) -> bool:
    if method.upper() in _IDEMPOTENT_HTTP_METHODS:
        return True
    if headers:
        for k, v in headers.items():
            if k.lower() == "idempotency-key" and str(v).strip():
                return True
    return False


def _validate_timeout(value: float, name: str = "timeout") -> float:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite positive number, got {value!r}")
    val = float(value)
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"{name} must be a finite positive number, got {value!r}")
    return val


def _validate_no_crlf(value: str, name: str) -> str:
    if "\r" in value or "\n" in value:
        raise ValueError(f"Invalid {name}: CR/LF characters are not allowed")
    return value


def _resolve_ssl_context(
    ssl_context: ssl.SSLContext | None,
    ca_bundle: str | os.PathLike[str] | None,
) -> ssl.SSLContext | None:
    if ssl_context is not None:
        return ssl_context
    bundle = ca_bundle if ca_bundle is not None else os.environ.get("CGS_CA_BUNDLE")
    if bundle:
        return ssl.create_default_context(cafile=os.fspath(bundle))
    return None


def _reject_non_finite_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _json_dumps_strict(obj: Any) -> str:
    return json.dumps(obj, allow_nan=False)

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
    "galapy",
    "galax",
    "galfit",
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

# Toolkits whose server status/capability handler is canonically mounted under
# `/bridge` or `/engines` (in addition to the `/status` alias).
TOOLKIT_STATUS_SUBPATH: dict[str, str] = {
    "prospector": "bridge",
    "vpfit": "bridge",
    "skirt": "engines",
    "eazy-sextractor": "engines",
}

# The 35/46 canonical toolkits that support direct real-upstream execution via
# `prefer_upstream=True`, `engine_mode="upstream"`, or `/api/toolkits/{slug}/upstream`
# (see `docs/TOOLKIT_UPSTREAM_MATRIX.md`).
REAL_UPSTREAM_TOOLKIT_SLUGS: tuple[str, ...] = (
    "agama",
    "arepo-sublink",
    "bagpipes",
    "camb-class",
    "cigale",
    "colossus",
    "dsps",
    "eazy-sextractor",
    "emcee-dynesty",
    "galapy",
    "galax",
    "galfit",
    "galpy-gala",
    "gizmo-fire",
    "grizli",
    "halotools",
    "halox",
    "lenstronomy",
    "linetools",
    "msaexp",
    "phoebe",
    "pianistpy",
    "ppxf",
    "prospector",
    "pyigm",
    "pynbody-tangos",
    "pyneb",
    "radex",
    "ramses",
    "rbcodes",
    "rebound",
    "rockstar",
    "swift",
    "trident-yt",
    "voigtfit",
)

VALID_HI_MODELS: tuple[str, ...] = ("snapshot", "cloudy", "eeos")
VALID_ESTIMATORS: tuple[str, ...] = ("auto", "kernel", "nearest_cell")
VALID_ENGINE_MODES: tuple[str, ...] = ("auto", "preview", "upstream")


MAX_LINES_PER_REQUEST = 64


def _validate_line_ids(lines: Any) -> list[str]:
    """Line ids of the ``halosight-v1`` list for a ray request (``GET /api/lines`` lists them)."""
    if isinstance(lines, (str, bytes)) or not isinstance(lines, Sequence):
        raise ValueError("lines must be a sequence of line ids such as ['OVI_1037', 'HI_1025']")
    ids = list(lines)
    if len(ids) > MAX_LINES_PER_REQUEST:
        raise ValueError(f"{len(ids)} lines requested; at most {MAX_LINES_PER_REQUEST} per request")
    for line_id in ids:
        if not isinstance(line_id, str) or not line_id.strip():
            raise ValueError(f"Invalid line id {line_id!r}: expected a non-empty string")
    return [line_id.strip() for line_id in ids]


def _validate_hi_model(hi_model: Any) -> str:
    if not isinstance(hi_model, str) or hi_model not in VALID_HI_MODELS:
        raise ValueError(
            f"Invalid hi_model {hi_model!r}: expected one of {', '.join(VALID_HI_MODELS)}"
        )
    return hi_model


def _validate_estimator(estimator: Any) -> str:
    if not isinstance(estimator, str) or estimator not in VALID_ESTIMATORS:
        raise ValueError(f"Invalid estimator {estimator!r}: expected one of {', '.join(VALID_ESTIMATORS)}")
    return estimator


def _validate_engine_mode(engine_mode: Any) -> str:
    if not isinstance(engine_mode, str) or engine_mode not in VALID_ENGINE_MODES:
        raise ValueError(
            f"Invalid engine_mode {engine_mode!r}: expected one of {', '.join(VALID_ENGINE_MODES)}"
        )
    return engine_mode


def _merge_spice_config(
    spice: dict[str, Any] | None,
    salsa_compat: bool | None,
) -> dict[str, Any] | None:
    if spice is not None and not isinstance(spice, dict):
        raise ValueError(f"spice must be a dict, got {type(spice).__name__}")
    if salsa_compat is not None and not isinstance(salsa_compat, bool):
        raise ValueError(f"salsa_compat must be a bool, got {salsa_compat!r}")
    if spice is None and salsa_compat is None:
        return None
    merged: dict[str, Any] = dict(spice) if spice is not None else {}
    if salsa_compat is not None:
        merged["salsa_compat"] = salsa_compat
    return merged


def _validate_finite_float(
    value: Any,
    name: str,
    *,
    min_val: float | None = None,
    exclusive_min: bool = False,
) -> float:
    if isinstance(value, bool) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite number, got {value!r}")
    fval = float(value)
    if not math.isfinite(fval):
        raise ValueError(f"{name} must be finite, got {value!r}")
    if min_val is not None:
        if exclusive_min and fval <= min_val:
            raise ValueError(f"{name} must be > {min_val}, got {fval}")
        if not exclusive_min and fval < min_val:
            raise ValueError(f"{name} must be >= {min_val}, got {fval}")
    return fval


def _validate_int(
    value: Any,
    name: str,
    *,
    min_val: int | None = None,
    max_val: int | None = None,
) -> int:
    if isinstance(value, bool) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be an integer, got {value!r}")
    ival = int(value)
    if min_val is not None and ival < min_val:
        raise ValueError(f"{name} must be >= {min_val}, got {ival}")
    if max_val is not None and ival > max_val:
        raise ValueError(f"{name} must be <= {max_val}, got {ival}")
    return ival


def _validate_positive_int(
    value: Any,
    name: str,
    *,
    max_val: int | None = None,
) -> int:
    if isinstance(value, bool) or not isinstance(value, numbers.Integral):
        raise ValueError(f"{name} must be a positive integer, got {value!r}")
    return _validate_int(value, name, min_val=1, max_val=max_val)


def _validate_vec3(value: Sequence[float], name: str) -> list[float]:
    if isinstance(value, (str, bytes)):
        raise ValueError(f"{name} must be a 3-element numeric sequence")
    items = list(value)
    if len(items) != 3:
        raise ValueError(f"{name} must have exactly 3 elements, got {len(items)}")
    return [_validate_finite_float(v, f"{name}[{idx}]") for idx, v in enumerate(items)]


def _encode_query_params(query: dict[str, Any]) -> dict[str, str]:
    clean_q: dict[str, str] = {}
    for k, v in query.items():
        if v is None:
            continue
        if isinstance(v, numbers.Real) and not isinstance(v, bool) and not math.isfinite(float(v)):
            raise ValueError(f"Query parameter '{k}' must be finite, got {v!r}")
        clean_q[k] = str(v)
    return clean_q


def validate_base_url(raw_url: str) -> str:
    """Validate that a HaloSight URL uses http:// or https:// with a clean host/path."""
    if not isinstance(raw_url, str):
        raise ValueError(f"Invalid CGS_URL {raw_url!r}: expected a string")
    if "\r" in raw_url or "\n" in raw_url or any(ord(ch) < 32 or ord(ch) == 127 for ch in raw_url):
        raise ValueError(f"Invalid CGS_URL {raw_url!r}: control characters are not permitted")
    cleaned = raw_url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(
            f"Invalid CGS_URL '{raw_url}': only http:// and https:// URLs with a host are allowed"
        )
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Invalid CGS_URL: embedded credentials are not permitted")
    if parsed.query or parsed.fragment:
        raise ValueError("Invalid CGS_URL: query strings and fragments are not permitted in base URL")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid CGS_URL '{raw_url}': invalid port ({exc})") from exc
    if port is not None and port < 1:
        raise ValueError(f"Invalid CGS_URL '{raw_url}': port must be between 1 and 65535")
    return cleaned.rstrip("/")


def validate_toolkit_id(toolkit_id: str) -> str:
    """Validate that `toolkit_id` is a safe slug (`[a-z0-9_-]+`) to prevent path traversal."""
    if not isinstance(toolkit_id, str) or not _TOOLKIT_SLUG_RE.fullmatch(toolkit_id):
        raise ValueError(
            f"Invalid toolkit_id {toolkit_id!r}: must match ^[a-z0-9_-]+$"
        )
    return toolkit_id


def _validate_safe_id(value: str, name: str = "task_id") -> str:
    """Validate that an identifier is path-safe (`[A-Za-z0-9._-]+`, no `..`)."""
    if (
        not isinstance(value, str)
        or not value
        or ".." in value
        or not _TASK_ID_RE.fullmatch(value)
    ):
        raise ValueError(f"Invalid {name} {value!r}")
    return value


class _SameOriginRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Block cross-origin or scheme-changing redirects to prevent Bearer token leaks."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        orig = urllib.parse.urlsplit(req.full_url)
        dest = urllib.parse.urlsplit(resolved)
        try:
            orig_port = orig.port if orig.port is not None else (443 if orig.scheme.lower() == "https" else 80)
            dest_port = dest.port if dest.port is not None else (443 if dest.scheme.lower() == "https" else 80)
        except ValueError as exc:
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"Blocked invalid redirect URL {resolved}: {exc}",
                headers,
                fp,
            ) from exc
        if dest_port < 1 or dest.scheme.lower() not in ("http", "https") or (
            dest.scheme.lower(),
            (dest.hostname or "").lower(),
            dest_port,
        ) != (
            orig.scheme.lower(),
            (orig.hostname or "").lower(),
            orig_port,
        ):
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"Blocked cross-origin redirect to {resolved}",
                headers,
                fp,
            )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class CgsError(RuntimeError):
    """Raised when a HaloSight REST request fails."""

    def __init__(self, status: int, message: str, payload: Any = None) -> None:
        super().__init__(f"CGS HTTP {status}: {message}")
        self.status = status
        self.message = message
        self.payload = payload
        #: Stable reason the server gives, e.g. ``"no_snapshot"`` or ``"no_object_cells"``.
        self.code: str | None = payload.get("code") if isinstance(payload, dict) else None


class HostedRayCastUnavailableError(CgsError):
    """Raised when `POST /api/hosted/raycast` reports no Option B gas bundle is available.

    Exposes the structured fields of `HostedRayCastUnavailable` (`object_id`, `source`,
    `fallback_reason`, `checked_urls`, `oracle_note`, `error`, `available=False`) while
    remaining a subclass of :class:`CgsError`.
    """

    def __init__(self, status: int, payload: Mapping[str, Any]) -> None:
        self.available: bool = bool(payload.get("available", False))
        self.source: str = str(payload.get("source", "hosted_option_b_unavailable"))
        self.object_id: str = str(payload.get("object_id", ""))
        self.fallback_reason: str = str(payload.get("fallback_reason", ""))
        raw_urls = payload.get("checked_urls")
        self.checked_urls: list[str] = (
            [str(u) for u in raw_urls] if isinstance(raw_urls, list) else []
        )
        raw_note = payload.get("oracle_note")
        self.oracle_note: str | None = str(raw_note) if raw_note is not None else None
        self.error: str = str(payload.get("error", ""))
        #: Seconds to wait before asking again, when the server knows that a later try can work.
        self.retry_after_s: int | None = payload.get("retry_after_s")
        msg = (
            self.fallback_reason
            or self.error
            or f"Hosted Option B raycast unavailable for {self.object_id}"
        )
        super().__init__(status, msg, dict(payload))


def _read_bounded(stream: Any, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    """Read at most `max_bytes` from an HTTP response stream."""
    data = bytes(stream.read(max_bytes + 1))
    if len(data) > max_bytes:
        raise CgsError(0, f"HTTP response exceeded {max_bytes} byte limit")
    return data


def _has_gzip_encoding(headers: Any) -> bool:
    """Return True if HTTP response headers advertise gzip Content-Encoding."""
    if headers is None:
        return False
    raw = headers.get("Content-Encoding") if hasattr(headers, "get") else None
    if not raw or not isinstance(raw, str):
        return False
    tokens = [tok.strip().lower() for tok in raw.split(",") if tok.strip()]
    return bool(tokens) and tokens[-1] in ("gzip", "x-gzip")


def _decompress_gzip_bounded(raw: bytes, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    """Decompress a gzip stream (single or concatenated members) with a strict byte cap."""
    if not raw:
        return b""
    chunks: list[bytes] = []
    total = 0
    remaining = raw
    try:
        while remaining:
            decomp = zlib.decompressobj(16 + zlib.MAX_WBITS)
            limit = max_bytes - total + 1
            chunk = decomp.decompress(remaining, limit)
            total += len(chunk)
            if total > max_bytes or decomp.unconsumed_tail:
                raise CgsError(0, f"Decompressed HTTP response exceeded {max_bytes} byte limit")
            if chunk:
                chunks.append(chunk)
            flushed = decomp.flush()
            total += len(flushed)
            if total > max_bytes:
                raise CgsError(0, f"Decompressed HTTP response exceeded {max_bytes} byte limit")
            if flushed:
                chunks.append(flushed)
            if not decomp.eof:
                raise zlib.error("truncated gzip stream")
            remaining = decomp.unused_data
    except zlib.error as exc:
        raise CgsError(0, f"Invalid gzip HTTP response: {exc}") from exc
    return b"".join(chunks)


def _read_response_bytes(resp: Any, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    """Read a bounded HTTP response body, transparently decompressing gzip when indicated."""
    raw = _read_bounded(resp, max_bytes)
    if _has_gzip_encoding(getattr(resp, "headers", None)):
        return _decompress_gzip_bounded(raw, max_bytes)
    return raw


class LiveRpcError(RuntimeError):
    """Raised when the `/ws/live` JSON-RPC 2.0 bridge returns an error."""

    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(f"CGS JSON-RPC error {code}: {message}")
        self.code = code
        self.message = message
        self.data = data


class _StdlibWebSocket:
    """Minimal zero-dependency RFC 6455 client WebSocket over stdlib `socket`/`ssl`."""

    def __init__(
        self,
        ws_url: str,
        token: str | None = None,
        timeout: float = 15.0,
        *,
        ssl_context: ssl.SSLContext | None = None,
    ) -> None:
        parsed = urllib.parse.urlparse(ws_url)
        if parsed.scheme not in ("ws", "wss"):
            raise ValueError(f"Expected ws:// or wss:// URL, got {ws_url!r}")
        self.scheme = parsed.scheme
        self.host = parsed.hostname or "127.0.0.1"
        self.port = parsed.port or (443 if parsed.scheme == "wss" else 80)
        path = parsed.path or "/ws/live"
        if parsed.query:
            path = f"{path}?{parsed.query}"
        self.path = path
        self.token = token
        self.timeout = _validate_timeout(timeout, "timeout")
        self.ssl_context = ssl_context
        self._sock: socket.socket | None = None
        self._buf = bytearray()

    def _close_sock_raw(self) -> None:
        self._buf.clear()
        if self._sock is not None:
            try:
                self._sock.close()
            except Exception:  # noqa: BLE001
                pass
            self._sock = None

    def connect(self) -> None:
        if any(ch in self.path for ch in ("\r", "\n")):
            raise ValueError("WebSocket path must not contain CR or LF characters")
        if self.token is not None and any(ch in self.token for ch in ("\r", "\n")):
            raise ValueError("WebSocket token must not contain CR or LF characters")
        if any(ch in self.host for ch in ("\r", "\n")):
            raise ValueError("WebSocket host must not contain CR or LF characters")

        self._close_sock_raw()
        deadline = time.monotonic() + self.timeout
        sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        self._sock = sock
        try:
            if self.scheme == "wss":
                ctx = self.ssl_context if self.ssl_context is not None else ssl.create_default_context()
                sock = ctx.wrap_socket(sock, server_hostname=self.host)
                self._sock = sock
            remaining = deadline - time.monotonic()
            if remaining <= 0.0:
                raise TimeoutError("WebSocket handshake timed out")
            sock.settimeout(remaining)

            sec_key = base64.b64encode(os.urandom(16)).decode("ascii")
            expected_accept = base64.b64encode(
                hashlib.sha1((sec_key + _WS_MAGIC).encode("ascii")).digest()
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
            self._sock.sendall(("\r\n".join(headers) + "\r\n\r\n").encode("ascii"))

            while b"\r\n\r\n" not in self._buf:
                if len(self._buf) > MAX_WS_HANDSHAKE_BYTES:
                    raise ConnectionError(
                        f"WebSocket handshake headers exceeded {MAX_WS_HANDSHAKE_BYTES} byte limit"
                    )
                remaining = deadline - time.monotonic()
                if remaining <= 0.0:
                    raise TimeoutError("WebSocket handshake timed out")
                self._sock.settimeout(remaining)
                chunk = self._sock.recv(4096)
                if not chunk:
                    raise ConnectionError("WebSocket handshake closed before response headers")
                self._buf.extend(chunk)
                if b"\r\n\r\n" not in self._buf and len(self._buf) > MAX_WS_HANDSHAKE_BYTES:
                    raise ConnectionError(
                        f"WebSocket handshake headers exceeded {MAX_WS_HANDSHAKE_BYTES} byte limit"
                    )

            sep = self._buf.index(b"\r\n\r\n")
            if sep > MAX_WS_HANDSHAKE_BYTES:
                raise ConnectionError(
                    f"WebSocket handshake headers exceeded {MAX_WS_HANDSHAKE_BYTES} byte limit"
                )
            header_block = bytes(self._buf[:sep]).decode("latin-1")
            del self._buf[: sep + 4]
            lines = header_block.split("\r\n")
            parts = (lines[0] if lines else "").split(" ", 2)
            status_code = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0
            if status_code != 101:
                raise PermissionError(f"WebSocket upgrade rejected with HTTP {status_code}: {lines[0]}")

            resp_headers: dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    resp_headers[k.strip().lower()] = v.strip()
            if resp_headers.get("sec-websocket-accept", "") != expected_accept:
                raise ConnectionError("Invalid Sec-WebSocket-Accept during WebSocket handshake")
            self._sock.settimeout(self.timeout)
        except Exception:
            self._close_sock_raw()
            raise

    def _read_exact(self, n: int, *, deadline: float | None = None) -> bytes:
        if self._sock is None:
            raise ConnectionError("WebSocket is not connected")
        while len(self._buf) < n:
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0.0:
                    raise TimeoutError("WebSocket receive timed out")
                self._sock.settimeout(remaining)
            chunk = self._sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise ConnectionError("WebSocket connection closed unexpectedly")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        if self._sock is None:
            raise ConnectionError("WebSocket is not connected")
        self._sock.settimeout(self.timeout)
        hdr = bytearray([0x80 | (opcode & 0x0F)])
        length = len(payload)
        if length < 126:
            hdr.append(0x80 | length)
        elif length < 65536:
            hdr.append(0x80 | 126)
            hdr.extend(struct.pack("!H", length))
        else:
            hdr.append(0x80 | 127)
            hdr.extend(struct.pack("!Q", length))
        mask = os.urandom(4)
        hdr.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self._sock.sendall(bytes(hdr) + masked)

    def send_text(self, text: str) -> None:
        self._send_frame(0x1, text.encode("utf-8"))

    def recv_text(self, *, deadline: float | None = None) -> str:
        effective_deadline = (
            deadline if deadline is not None else time.monotonic() + self.timeout
        )
        fragments: list[bytes] = []
        total_bytes = 0
        control_frames = 0
        try:
            while True:
                remaining = effective_deadline - time.monotonic()
                if remaining <= 0.0:
                    raise TimeoutError("WebSocket receive timed out")
                b1, b2 = self._read_exact(2, deadline=effective_deadline)
                if b1 & 0x70:
                    self._close_sock_raw()
                    raise ConnectionError("Unsupported non-zero WebSocket RSV bits")
                fin = bool(b1 & 0x80)
                opcode = b1 & 0x0F
                masked = bool(b2 & 0x80)
                length = b2 & 0x7F
                if length == 126:
                    length = struct.unpack("!H", self._read_exact(2, deadline=effective_deadline))[0]
                elif length == 127:
                    length = struct.unpack("!Q", self._read_exact(8, deadline=effective_deadline))[0]
                if opcode in (0x8, 0x9, 0xA):
                    if not fin:
                        self._close_sock_raw()
                        raise ConnectionError("Fragmented WebSocket control frame is not allowed")
                    if length > 125:
                        self._close_sock_raw()
                        raise ConnectionError(
                            f"WebSocket control frame payload length {length} exceeds 125 byte limit"
                        )
                if length > MAX_WS_FRAME_BYTES:
                    self._close_sock_raw()
                    raise ConnectionError(
                        f"WebSocket frame payload length {length} exceeds {MAX_WS_FRAME_BYTES} byte limit"
                    )
                mask = self._read_exact(4, deadline=effective_deadline) if masked else b""
                payload = self._read_exact(length, deadline=effective_deadline) if length > 0 else b""
                if masked:
                    payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))

                if opcode == 0x8:
                    self.close()
                    raise ConnectionError("WebSocket closed by server")
                if opcode in (0x9, 0xA):
                    control_frames += 1
                    if control_frames > MAX_WS_CONTROL_FRAMES:
                        self._close_sock_raw()
                        raise ConnectionError(
                            f"WebSocket exceeded {MAX_WS_CONTROL_FRAMES} consecutive control frames"
                        )
                    if opcode == 0x9:
                        self._send_frame(0xA, payload)
                    continue
                if opcode in (0x0, 0x1, 0x2):
                    if opcode == 0x0 and not fragments:
                        self._close_sock_raw()
                        raise ConnectionError("Unexpected WebSocket continuation frame")
                    if opcode in (0x1, 0x2) and fragments:
                        self._close_sock_raw()
                        raise ConnectionError(
                            "Received new WebSocket data frame before previous fragmented message completed"
                        )
                    total_bytes += len(payload)
                    if total_bytes > MAX_WS_FRAME_BYTES:
                        self._close_sock_raw()
                        raise ConnectionError(
                            f"WebSocket message payload exceeded {MAX_WS_FRAME_BYTES} byte limit"
                        )
                    fragments.append(payload)
                    if fin:
                        try:
                            return b"".join(fragments).decode("utf-8")
                        except UnicodeDecodeError:
                            self._close_sock_raw()
                            raise
                else:
                    self._close_sock_raw()
                    raise ConnectionError(f"Unsupported WebSocket opcode 0x{opcode:x}")
        finally:
            if self._sock is not None:
                try:
                    self._sock.settimeout(self.timeout)
                except Exception:  # noqa: BLE001
                    pass

    def close(self) -> None:
        if self._sock is not None:
            try:
                self._send_frame(0x8, b"")
            except Exception:  # noqa: BLE001
                pass
            try:
                self._sock.close()
            except Exception:  # noqa: BLE001
                pass
            self._sock = None
        self._buf.clear()


def _encode_f32_le_b64(values: Sequence[float] | Any) -> tuple[str, tuple[int, int, int]]:
    """Encode a 3D nested sequence or NumPy array as little-endian float32 base64."""
    if _np is not None and isinstance(values, _np.ndarray):
        arr = _np.ascontiguousarray(values, dtype="<f4")
        if arr.ndim != 3:
            raise ValueError(f"Expected 3D array, got shape {arr.shape}")
        nx, ny, nz = (int(arr.shape[0]), int(arr.shape[1]), int(arr.shape[2]))
        if nx == 0 or ny == 0 or nz == 0:
            raise ValueError("3D volume cannot be empty")
        if nx * ny * nz > MAX_VOLUME_VOXELS:
            raise ValueError(
                f"3D volume voxel count {nx * ny * nz} exceeds maximum {MAX_VOLUME_VOXELS} (128^3)"
            )
        if not bool(_np.isfinite(arr).all()):
            raise ValueError("3D volume contains non-finite (NaN or Inf) values")
        return base64.b64encode(arr.tobytes()).decode("ascii"), (nx, ny, nz)

    # Pure-Python 3D nested list/tuple fallback (zero NumPy required)
    if isinstance(values, (str, bytes)) or not isinstance(values, Sequence):
        raise ValueError("Expected 3D sequence for volume")
    nx = len(values)
    if nx == 0:
        raise ValueError("3D volume cannot be empty")
    first_plane = values[0]
    if isinstance(first_plane, (str, bytes)) or not isinstance(first_plane, Sequence):
        raise ValueError("Expected 3D sequence for volume")
    ny = len(first_plane)
    if ny == 0:
        raise ValueError("3D volume cannot be empty")
    first_row = first_plane[0]
    if isinstance(first_row, (str, bytes)) or not isinstance(first_row, Sequence):
        raise ValueError("Expected 3D sequence for volume")
    nz = len(first_row)
    if nz == 0:
        raise ValueError("3D volume cannot be empty")
    if nx * ny * nz > MAX_VOLUME_VOXELS:
        raise ValueError(
            f"3D volume voxel count {nx * ny * nz} exceeds maximum {MAX_VOLUME_VOXELS} (128^3)"
        )

    flat = array.array("f")
    for plane in values:
        if isinstance(plane, (str, bytes)) or not isinstance(plane, Sequence) or len(plane) != ny:
            raise ValueError("Ragged 3D volume along axis 1")
        for row in plane:
            if isinstance(row, (str, bytes)) or not isinstance(row, Sequence) or len(row) != nz:
                raise ValueError("Ragged 3D volume along axis 2")
            for v in row:
                fv = _validate_finite_float(v, "volume voxel")
                flat.append(fv)
    if sys.byteorder != "little":
        flat.byteswap()
    return base64.b64encode(flat.tobytes()).decode("ascii"), (nx, ny, nz)


def _decode_f32_le_b64(b64_str: str, shape: tuple[int, int] | None = None, as_numpy: bool = True) -> Any:
    try:
        raw = base64.b64decode(b64_str, validate=True)
    except (ValueError, TypeError) as exc:
        raise ValueError(f"Invalid base64 float32 buffer: {exc}") from exc
    if len(raw) > MAX_WS_FRAME_BYTES:
        raise ValueError(
            f"Decoded float32 buffer length {len(raw)} exceeds {MAX_WS_FRAME_BYTES} byte limit"
        )
    if len(raw) % 4 != 0:
        raise ValueError(
            f"Decoded float32 buffer length {len(raw)} is not a multiple of 4 bytes"
        )
    if as_numpy and _np is not None:
        arr = _np.frombuffer(raw, dtype="<f4").copy()
        if shape is not None and arr.size == shape[0] * shape[1]:
            return arr.reshape(shape)
        return arr
    vals = array.array("f")
    vals.frombytes(raw)
    if sys.byteorder != "little":
        vals.byteswap()
    flat = list(vals)
    if shape is not None and shape[0] > 0 and shape[1] > 0 and len(flat) == shape[0] * shape[1]:
        cols = shape[1]
        return [flat[i * cols : (i + 1) * cols] for i in range(shape[0])]
    return flat


_TOML_BARE_KEY_RE = re.compile(r"^[A-Za-z0-9_-]+$")


def _toml_key(key: str) -> str:
    return key if _TOML_BARE_KEY_RE.match(key) else json.dumps(key)


def _toml_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, numbers.Integral):
        return str(int(value))
    if isinstance(value, numbers.Real):
        if not math.isfinite(float(value)):
            raise ValueError(f"survey spec numbers must be finite, got {value!r}")
        return repr(float(value))
    if isinstance(value, str):
        return json.dumps(value)
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(_toml_value(v) for v in value) + "]"
    raise ValueError(f"unsupported value in survey spec: {value!r}")


def _toml_emit(data: Mapping[str, Any], path: tuple[str, ...], out: list[str]) -> None:
    tables: list[tuple[str, Mapping[str, Any]]] = []
    arrays: list[tuple[str, list[Mapping[str, Any]]]] = []
    for key, value in data.items():
        if value is None:
            continue
        if isinstance(value, Mapping):
            tables.append((key, value))
        elif isinstance(value, (list, tuple)) and value and all(isinstance(v, Mapping) for v in value):
            arrays.append((key, list(value)))
        else:
            out.append(f"{_toml_key(key)} = {_toml_value(value)}")
    for key, value in tables:
        sub = path + (key,)
        out.append("")
        out.append("[" + ".".join(_toml_key(k) for k in sub) + "]")
        _toml_emit(value, sub, out)
    for key, items in arrays:
        sub = path + (key,)
        for item in items:
            out.append("")
            out.append("[[" + ".".join(_toml_key(k) for k in sub) + "]]")
            _toml_emit(item, sub, out)


def survey_spec_to_toml(spec: Mapping[str, Any]) -> str:
    """Serialize a survey spec dict (same keys as the TOML grammar in docs/BATCH_SURVEY.md) to TOML.

    ``object`` and ``suite`` are lists of dicts; ``None`` values are omitted. Range tables such as
    ``{"min": 10, "max": 100, "step": 10}`` are written as sub-tables, which the CLI reads identically.
    """
    out: list[str] = []
    _toml_emit(spec, (), out)
    return "\n".join(out).lstrip("\n") + "\n"


def read_survey_table(out_dir: str | os.PathLike[str], name: str = "rays") -> list[dict[str, Any]]:
    """Read ``<out_dir>/<name>.csv`` from a finished ``cgs survey run`` (``rays``, ``components``,
    ``covering_fraction``, ``attribution_cells``) as a list of dicts; numeric cells become floats or ints
    and empty cells become ``None``. Every row carries its ``provenance`` (``real_cells`` or ``stand_in``).
    """
    import csv

    if not re.fullmatch(r"[a-z_]+", name):
        raise ValueError(f"invalid table name {name!r}")
    path = os.path.join(os.fspath(out_dir), f"{name}.csv")
    rows: list[dict[str, Any]] = []
    with open(path, newline="", encoding="utf-8") as fh:
        for raw in csv.DictReader(fh):
            row: dict[str, Any] = {}
            for key, cell in raw.items():
                if cell == "":
                    row[key] = None
                    continue
                try:
                    row[key] = int(cell)
                except ValueError:
                    try:
                        row[key] = float(cell)
                    except ValueError:
                        row[key] = cell
            rows.append(row)
    return rows



def run_survey(
    spec: Mapping[str, Any] | str | os.PathLike[str],
    out_dir: str | os.PathLike[str],
    *,
    allow_standin: bool = False,
    workers: int = 0,
    shard: str | None = None,
    collect: bool = True,
    collect_only: bool = False,
    client: CgsClient | None = None,
    cgs_bin: str = "cgs",
    timeout: float | None = None,
) -> dict[str, Any]:
    """Run a batch survey (`cgs survey run`) and return its JSON summary.

    ``spec`` is a path to a TOML spec or a dict with the same keys (see docs/BATCH_SURVEY.md).
    With ``client`` given, a dict spec without ``server.url`` is cast on that client's server; the
    client's token, if any, is passed through the ``CGS_AUTH_TOKEN`` environment variable of the child
    process, never on its command line and never written to the results. Without ``client`` the
    in-process engine of the ``cgs`` binary is used.
    Real-cell and stand-in rays are never mixed in the tables unless ``allow_standin=True``.
    Re-running with the same ``out_dir`` resumes: finished rays are skipped.

    Raises :class:`CgsError` (status 0) with the CLI's message when the survey fails or is refused.
    """
    if not isinstance(out_dir, (str, os.PathLike)) or not os.fspath(out_dir):
        raise ValueError("out_dir must be a non-empty path")
    out_path = os.fspath(out_dir)
    os.makedirs(out_path, exist_ok=True)
    if isinstance(spec, Mapping):
        body = {k: (dict(v) if isinstance(v, Mapping) else v) for k, v in spec.items()}
        server = dict(body.get("server") or {})
        if client is not None and "url" not in server:
            server["url"] = client.base_url
        if server:
            body["server"] = server
        spec_path = os.path.join(out_path, "spec_input.toml")
        with open(spec_path, "w", encoding="utf-8") as fh:
            fh.write(survey_spec_to_toml(body))
    else:
        spec_path = os.fspath(spec)
    cmd = [cgs_bin, "survey", "run", spec_path, "--out", out_path, "--json", "--workers", str(int(workers))]
    if allow_standin:
        cmd.append("--allow-standin")
    if shard is not None:
        cmd += ["--shard", str(shard)]
    if not collect:
        cmd.append("--no-collect")
    if collect_only:
        cmd.append("--collect-only")
    env = dict(os.environ)
    if client is not None and client.token:
        env["CGS_AUTH_TOKEN"] = client.token
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CgsError(0, f"could not run {cgs_bin!r}: {exc}") from exc
    if proc.returncode != 0:
        text = (proc.stdout or proc.stderr).strip()
        message = text.splitlines()[-1] if text else f"cgs survey run exited with {proc.returncode}"
        try:  # with --json the CLI reports failures as {"error": ..., "ok": false}
            parsed = json.loads(text)
            if isinstance(parsed, dict) and parsed.get("error"):
                message = str(parsed["error"])
        except ValueError:
            pass
        raise CgsError(0, message, {"stdout": proc.stdout, "stderr": proc.stderr})
    try:
        summary = json.loads(proc.stdout)
    except ValueError as exc:
        raise CgsError(0, "cgs survey run did not return JSON", {"stdout": proc.stdout}) from exc
    return cast("dict[str, Any]", summary)


class CgsClient:
    """Zero-dependency Python client for HaloSight (`cgs-server`)."""

    def __init__(
        self,
        base_url: str | None = None,
        *,
        token: str | None = None,
        live_token: str | None = None,
        timeout: float = 30.0,
        ssl_context: ssl.SSLContext | None = None,
        ca_bundle: str | os.PathLike[str] | None = None,
        max_retries: int = 0,
        retry_backoff_s: float = 0.25,
        compress: bool = True,
    ) -> None:
        raw_url = base_url if base_url is not None else os.environ.get("CGS_URL", "http://127.0.0.1:8790")
        self.base_url = validate_base_url(raw_url)
        if token is not None:
            resolved_token: str | None = token or None
        else:
            resolved_token = os.environ.get("CGS_AUTH_TOKEN") or os.environ.get("CGS_LIVE_TOKEN") or None
        if live_token is not None:
            resolved_live_token: str | None = live_token or None
        elif token is not None:
            resolved_live_token = resolved_token
        else:
            resolved_live_token = (
                os.environ.get("CGS_LIVE_TOKEN") or os.environ.get("CGS_AUTH_TOKEN") or None
            )
        self.live_token = (
            _validate_no_crlf(resolved_live_token, "live_token")
            if resolved_live_token is not None
            else None
        )
        self.token: str | None = _validate_no_crlf(resolved_token, "token") if resolved_token is not None else None
        self.timeout = _validate_timeout(timeout, "timeout")
        if isinstance(max_retries, bool) or not isinstance(max_retries, int) or max_retries < 0:
            raise ValueError(f"max_retries must be a non-negative integer, got {max_retries!r}")
        self.max_retries = max_retries
        if isinstance(retry_backoff_s, bool) or not math.isfinite(float(retry_backoff_s)) or float(retry_backoff_s) < 0.0:
            raise ValueError(f"retry_backoff_s must be a non-negative finite number, got {retry_backoff_s!r}")
        self.retry_backoff_s = float(retry_backoff_s)
        if not isinstance(compress, bool):
            raise ValueError(f"compress must be a bool, got {compress!r}")
        self.compress = compress
        self._ssl_context = _resolve_ssl_context(ssl_context, ca_bundle)
        self._ws: _StdlibWebSocket | None = None
        self._ws_lock = threading.RLock()
        self._rpc_id = 1
        self.notifications: collections.deque[dict[str, Any]] = collections.deque(
            maxlen=MAX_NOTIFICATIONS
        )
        handlers: list[Any] = [_SameOriginRedirectHandler]
        if self._ssl_context is not None:
            handlers.append(urllib.request.HTTPSHandler(context=self._ssl_context))
        self._opener = urllib.request.build_opener(*handlers)

    def close(self) -> None:
        with self._ws_lock:
            ws = self._ws
            self._ws = None
            if ws is not None:
                ws.close()

    def __enter__(self) -> CgsClient:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def _repr_html_(self) -> str:
        """Render a rich HTML connection summary card in JupyterLab / IPython."""
        return render_client_html(
            base_url=self.base_url,
            timeout=self.timeout,
            has_token=bool(self.token),
            ws_connected=self._ws is not None,
            notification_count=len(self.notifications),
        )

    def create_embed_ticket(self) -> dict[str, Any]:
        """Mint a short-lived, single-use browser authentication handoff ticket.

        Calls `POST /api/auth/embed-ticket` using this client's configured bearer token so an
        embedded JupyterLab iframe can establish an `HttpOnly` `cgs_token` cookie without placing
        the long-lived `CGS_AUTH_TOKEN` in HTML or notebook outputs.
        """
        return self._request_json("POST", "/api/auth/embed-ticket", body={})

    def embed(
        self,
        workspace: str | None = None,
        object_id: str | None = None,
        height: int = 680,
        *,
        width: int | str = "100%",
        title: str = "HaloSight Workbench",
        status: str | None = None,
        theme: str | None = None,
        toolkit: str | None = None,
        extra_params: Mapping[str, Any] | None = None,
        authenticate: bool = True,
    ) -> HaloSightWidget:
        """Return a `HaloSightWidget` iframe pointing at this client's `base_url`.

        When this client is configured with a bearer token (`token` / `CGS_AUTH_TOKEN`) and
        `authenticate=True` (the default), a short-lived single-use handoff ticket is minted via
        `POST /api/auth/embed-ticket` so the iframe establishes an `HttpOnly` `cgs_token` cookie
        without exposing the bearer token in HTML or URLs.
        """
        resolved_status = status if status is not None else ("connected" if self._ws is not None else "ready")
        auth_ticket: str | None = None
        auth_redeem_path = "/auth/embed"
        ticket_refresher: Callable[[], str | None] | None = None
        if self.token and authenticate:
            def _mint_ticket() -> tuple[str | None, str | None]:
                resp = self.create_embed_ticket()
                if not isinstance(resp, Mapping):
                    return None, None
                raw_t = resp.get("ticket")
                t_val = raw_t.strip() if isinstance(raw_t, str) and raw_t.strip() else None
                raw_r = resp.get("redeem_path")
                r_val = raw_r.strip() if isinstance(raw_r, str) and raw_r.strip() else None
                return t_val, r_val

            auth_ticket, minted_redeem = _mint_ticket()
            if minted_redeem is not None:
                auth_redeem_path = minted_redeem
            def _refresh_ticket() -> str | None:
                return _mint_ticket()[0]

            ticket_refresher = _refresh_ticket
        return embed_workbench(
            self.base_url,
            workspace=workspace,
            object_id=object_id,
            height=height,
            width=width,
            title=title,
            status=resolved_status,
            theme=theme,
            toolkit=toolkit,
            extra_params=extra_params,
            auth_ticket=auth_ticket,
            auth_redeem_path=auth_redeem_path,
            _ticket_refresher=ticket_refresher,
        )

    def _ws_url(self) -> str:
        parsed = urllib.parse.urlparse(self.base_url)
        scheme = "wss" if parsed.scheme == "https" else "ws"
        host = parsed.hostname or "127.0.0.1"
        host_fmt = f"[{host}]" if ":" in host else host
        port = f":{parsed.port}" if parsed.port else ""
        base_path = parsed.path.rstrip("/")
        return f"{scheme}://{host_fmt}{port}{base_path}/ws/live"

    def _execute_request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None,
        query: dict[str, Any] | None,
        headers: dict[str, str],
        response_handler: Callable[[Any, str], Any],
    ) -> Any:
        url = f"{self.base_url}{path}"
        if query:
            clean_q = _encode_query_params(query)
            if clean_q:
                url = f"{url}?{urllib.parse.urlencode(clean_q)}"

        req_headers = dict(headers)
        if self.compress and not any(k.lower() == "accept-encoding" for k in req_headers):
            req_headers["Accept-Encoding"] = "gzip"
        data: bytes | None = None
        if body is not None:
            req_headers["Content-Type"] = "application/json"
            data = _json_dumps_strict(body).encode("utf-8")
        if self.token:
            _validate_no_crlf(self.token, "token")
            req_headers["Authorization"] = f"Bearer {self.token}"

        can_retry = _is_retryable_request(method, req_headers)
        attempt = 0
        while True:
            req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
            try:
                with self._opener.open(req, timeout=self.timeout) as resp:
                    return response_handler(resp, url)
            except urllib.error.HTTPError as exc:
                try:
                    raw_bytes = exc.read(MAX_RESPONSE_BYTES) if exc.fp is not None else b""
                except (http.client.HTTPException, OSError, TimeoutError):
                    raw_bytes = b""
                finally:
                    try:
                        exc.close()
                    except Exception:  # noqa: BLE001
                        pass
                if can_retry and exc.code in _TRANSIENT_HTTP_STATUSES and attempt < self.max_retries:
                    delay = self.retry_backoff_s * (2**attempt)
                    if delay > 0.0:
                        time.sleep(delay)
                    attempt += 1
                    continue
                if raw_bytes and _has_gzip_encoding(getattr(exc, "headers", None)):
                    try:
                        raw_bytes = _decompress_gzip_bounded(raw_bytes, MAX_RESPONSE_BYTES)
                    except CgsError:
                        pass
                raw_err = raw_bytes.decode("utf-8", errors="replace")
                try:
                    err_payload = json.loads(raw_err, parse_constant=_reject_non_finite_json_constant)
                    if isinstance(err_payload, dict):
                        msg = str(err_payload.get("error", raw_err))
                    else:
                        msg = raw_err or str(exc.reason)
                except Exception:  # noqa: BLE001
                    err_payload = raw_err
                    msg = raw_err or str(exc.reason)
                raise CgsError(exc.code, msg, err_payload) from exc
            except urllib.error.URLError as exc:
                if can_retry and attempt < self.max_retries:
                    delay = self.retry_backoff_s * (2**attempt)
                    if delay > 0.0:
                        time.sleep(delay)
                    attempt += 1
                    continue
                raise CgsError(0, f"Unable to reach HaloSight at {url}: {exc.reason}") from exc
            except (TimeoutError, OSError, http.client.HTTPException) as exc:
                if can_retry and attempt < self.max_retries:
                    delay = self.retry_backoff_s * (2**attempt)
                    if delay > 0.0:
                        time.sleep(delay)
                    attempt += 1
                    continue
                raise CgsError(0, f"Transport error reaching HaloSight at {url}: {exc}") from exc

    def _request_json(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        query: dict[str, Any] | None = None,
        binary: bool = False,
    ) -> dict[str, Any]:
        headers = {"Accept": _BINARY_ACCEPT if binary else "application/json"}

        def _handle_json(resp: Any, url: str) -> dict[str, Any]:
            raw = _read_response_bytes(resp, MAX_RESPONSE_BYTES)
            try:
                if binary and raw and _content_type(resp) == BINARY_MIME:
                    parsed = decode_binary_payload(raw)
                else:
                    parsed = (
                        json.loads(raw.decode("utf-8"), parse_constant=_reject_non_finite_json_constant)
                        if raw
                        else {}
                    )
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
                raise CgsError(0, f"Invalid JSON response from HaloSight at {url}: {exc}") from exc
            return cast(dict[str, Any], wrap_response(parsed, endpoint=path))

        return cast(dict[str, Any], self._execute_request(method, path, body, query, headers, _handle_json))

    def _request_bytes(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        query: dict[str, Any] | None = None,
        accept: str = "application/octet-stream",
    ) -> bytes:
        headers = {"Accept": accept}

        def _handle_bytes(resp: Any, _url: str) -> bytes:
            return _read_response_bytes(resp, MAX_RESPONSE_BYTES)

        return cast(bytes, self._execute_request(method, path, body, query, headers, _handle_bytes))

    def _rpc(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """Send a JSON-RPC 2.0 request over `/ws/live` and return the decoded `result`.

        Transparently reconnects once if a previously open WebSocket was closed while idle.

        Raises:
            LiveRpcError: When the server returns a JSON-RPC error object.
            PermissionError: When the WebSocket upgrade is rejected (HTTP 401/403).
            ConnectionError / TimeoutError / OSError: On WebSocket transport failures.
            ValueError / json.JSONDecodeError: On malformed, non-object, or non-finite JSON frames.
        """
        ws_token = self.live_token if self.live_token is not None else self.token
        with self._ws_lock:
            for attempt in range(2):
                reused_socket = self._ws is not None
                if self._ws is None:
                    ws = _StdlibWebSocket(
                        self._ws_url(),
                        token=ws_token,
                        timeout=self.timeout,
                        ssl_context=self._ssl_context,
                    )
                    ws.connect()
                    self._ws = ws

                req_id = self._rpc_id
                self._rpc_id += 1
                deadline = time.monotonic() + self.timeout
                skipped_notifications = 0
                received_any_frame = False
                try:
                    self._ws.send_text(
                        _json_dumps_strict(
                            {
                                "jsonrpc": "2.0",
                                "id": req_id,
                                "method": method,
                                "params": params or {},
                            }
                        )
                    )
                    while True:
                        if time.monotonic() >= deadline:
                            raise TimeoutError(f"JSON-RPC call '{method}' timed out")
                        raw_text = (
                            self._ws.recv_text(deadline=deadline)
                            if isinstance(_StdlibWebSocket, type) and isinstance(self._ws, _StdlibWebSocket)
                            else self._ws.recv_text()
                        )
                        received_any_frame = True
                        msg = json.loads(raw_text, parse_constant=_reject_non_finite_json_constant)
                        if not isinstance(msg, dict):
                            raise ValueError("Expected JSON-RPC object frame")
                        msg_id = msg.get("id")
                        if not isinstance(msg_id, bool) and msg_id == req_id:
                            if "error" in msg and msg["error"] is not None:
                                err = msg["error"]
                                if not isinstance(err, dict):
                                    raise ValueError("Expected JSON-RPC error object")
                                raw_code = err.get("code", -32000)
                                code = int(raw_code) if isinstance(raw_code, int) and not isinstance(raw_code, bool) else -32000
                                raise LiveRpcError(
                                    code,
                                    str(err.get("message", "Unknown JSON-RPC error")),
                                    err.get("data"),
                                )
                            return cast(dict[str, Any], wrap_response(msg.get("result"), endpoint=f"rpc:{method}"))
                        skipped_notifications += 1
                        if skipped_notifications > MAX_SKIPPED_NOTIFICATIONS:
                            raise ConnectionError(
                                f"JSON-RPC call '{method}' exceeded {MAX_SKIPPED_NOTIFICATIONS} skipped notifications"
                            )
                        self.notifications.append(msg)
                except LiveRpcError:
                    raise
                except (TimeoutError, socket.timeout):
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

    # ── Core REST Methods ──────────────────────────────────────────────────

    def health(self) -> dict[str, Any]:
        """Return server health, engine version, and active status (`GET /api/health`)."""
        return self._request_json("GET", "/api/health")

    def telemetry(self) -> dict[str, Any]:
        """Return server runtime telemetry and cache/session metrics (`GET /api/telemetry`)."""
        return self._request_json("GET", "/api/telemetry")

    def ions(self) -> dict[str, Any]:
        """Return the canonical 16-ion atomic transition catalog (`GET /api/ions`)."""
        return self._request_json("GET", "/api/ions")

    def lines(self) -> dict[str, Any]:
        """Return the cited ``halosight-v1`` line list (`GET /api/lines`).

        Each line carries its atomic data, its citation and, per ionization model, whether it
        can be synthesized (``availability[model]["available"]``) and the reason when it cannot.
        Pass ids from this list as ``lines=[...]`` to :meth:`raycast`, :meth:`raycast_two_point`
        or :meth:`hosted_raycast`; the response then has one ``line_spectra`` entry per id.
        """
        return self._request_json("GET", "/api/lines")

    def voigt_fit(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Fit multi-component Voigt absorption profiles (`POST /api/voigt/fit`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self._request_json("POST", "/api/voigt/fit", body)

    def survey_absorber_catalog(
        self,
        payload: dict[str, Any] | None = None,
        *,
        salsa_compat: bool | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run a multi-sightline absorber catalog survey (`POST /api/survey/absorber-catalog`).

        Pass ``salsa_compat=True`` to opt into literal ``biboyd/SALSA`` (``5fa2162``)
        SPICE extraction semantics via ``spice.salsa_compat``.
        """
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if salsa_compat is not None:
            merged_spice = _merge_spice_config(body.get("spice"), salsa_compat)
            if merged_spice is not None:
                body["spice"] = merged_spice
        return self._request_json("POST", "/api/survey/absorber-catalog", body)

    def list_objects(self, scale: str | None = None) -> dict[str, Any]:
        """List available catalog objects from `/api/catalogs` (optionally filtered by scale)."""
        data = self._request_json("GET", "/api/catalogs")
        if scale is None or not isinstance(data, dict):
            return data
        target = scale.strip().upper()
        result = dict(data)
        if isinstance(data.get("atlases"), list):
            result["atlases"] = [
                a for a in data["atlases"]
                if isinstance(a, dict) and str(a.get("scale", "")).upper() == target
            ]
        if isinstance(data.get("demo_presets"), list):
            result["demo_presets"] = [
                p for p in data["demo_presets"]
                if isinstance(p, dict) and str(p.get("scale", "")).upper() == target
            ]
        if isinstance(data.get("entries"), list):
            filtered = [
                e for e in data["entries"]
                if isinstance(e, dict) and str(e.get("scale", "")).upper() == target
            ]
            result["entries"] = filtered
            result["count"] = len(filtered)
        return cast(dict[str, Any], wrap_response(result, endpoint="/api/catalogs"))

    def load_snapshot(
        self,
        path: str | None = None,
        *,
        max_cells: int | None = None,
        demo: str | None = None,
    ) -> dict[str, Any]:
        """Load a local simulation snapshot (`.hdf5`, `.fits`, `.npz`, `.cgs-snap`) or demo."""
        if demo is not None:
            payload: dict[str, Any] = {"path_or_preset": demo}
            if max_cells is not None:
                payload["max_cells"] = _validate_positive_int(max_cells, "max_cells")
            return self._request_json("POST", "/api/snapshot/open", payload)
        if path is None:
            raise ValueError("load_snapshot() requires either 'path' or 'demo'")
        payload = {"path": path}
        if max_cells is not None:
            payload["max_cells"] = _validate_positive_int(max_cells, "max_cells")
        return self._request_json("POST", "/api/simulation/open", payload)

    @staticmethod
    def _build_synthesis_params(
        *,
        resolving_power: float | None,
        snr: float | None,
        b_turb_kms: float,
        v_min_kms: float,
        v_max_kms: float,
        num_pixels: int,
        noise_seed: int,
        run_voigt_fit: bool,
    ) -> dict[str, Any]:
        b_turb_val = _validate_finite_float(b_turb_kms, "b_turb_kms", min_val=0.0)
        rp_val = (
            _validate_finite_float(resolving_power, "resolving_power", min_val=0.0, exclusive_min=True)
            if resolving_power is not None
            else None
        )
        snr_val = (
            _validate_finite_float(snr, "snr", min_val=0.0, exclusive_min=True)
            if snr is not None
            else None
        )
        v_min_val = _validate_finite_float(v_min_kms, "v_min_kms")
        v_max_val = _validate_finite_float(v_max_kms, "v_max_kms")
        if v_max_val <= v_min_val:
            raise ValueError(f"v_max_kms ({v_max_val}) must be > v_min_kms ({v_min_val})")
        num_pixels_val = _validate_positive_int(num_pixels, "num_pixels")
        noise_seed_val = _validate_int(noise_seed, "noise_seed", min_val=0)
        return {
            "v_min_kms": v_min_val,
            "v_max_kms": v_max_val,
            "num_pixels": num_pixels_val,
            "b_turb_kms": b_turb_val,
            "resolving_power": rp_val,
            "snr": snr_val,
            "noise_seed": noise_seed_val,
            "run_voigt_fit": bool(run_voigt_fit),
        }

    def cast_ray(
        self,
        *,
        origin_kpc: Sequence[float] = (-200.0, 45.0, 0.0),
        direction: Sequence[float] = (1.0, 0.0, 0.0),
        length_kpc: float = 400.0,
        step_kpc: float | None = None,
        object_id: str | None = None,
        scale: str | None = None,
        suite: str | None = None,
        box_size: float | None = None,
        redshift: float | None = None,
        resolving_power: float | None = 20_000.0,
        snr: float | None = 30.0,
        b_turb_kms: float = DEFAULT_B_TURB_KMS,
        v_min_kms: float = -600.0,
        v_max_kms: float = 600.0,
        num_pixels: int = 601,
        noise_seed: int = 2026,
        run_voigt_fit: bool = False,
        model: str | None = None,
        hi_model: str | None = None,
        estimator: str | None = None,
        lines: Sequence[str] | None = None,
        line_list: str | None = None,
        include_samples: bool = False,
        include_absorbers: bool = False,
        spice: dict[str, Any] | None = None,
        salsa_compat: bool | None = None,
        binary: bool = False,
    ) -> dict[str, Any]:
        """Trace a 3D sightline and synthesize all 16 ions via `POST /api/ray/cast`.

        ``hi_model`` selects the H I neutral-fraction source (``"snapshot"`` default or
        ``"cloudy"``). ``estimator`` is ``"auto"`` (default: the line integral of each particle's
        smoothing kernel for particle data that records it, the box of each cell for recorded
        grids, the nearest cell otherwise),
        ``"kernel"`` or ``"nearest_cell"``; the reply's ``estimator`` says which one was used and
        why. ``salsa_compat=True`` opts into literal ``biboyd/SALSA`` SPICE
        extraction via ``spice.salsa_compat`` (which also enables SPICE absorber extraction).
        ``binary=True`` fetches the arrays as lossless raw floats (about half the bytes of JSON);
        f64 values are bit-identical to the JSON response.
        """
        origin_vec = _validate_vec3(origin_kpc, "origin_kpc")
        dir_vec = _validate_vec3(direction, "direction")
        if math.sqrt(dir_vec[0] ** 2 + dir_vec[1] ** 2 + dir_vec[2] ** 2) <= 1e-12:
            raise ValueError("direction must be non-zero")
        length_val = _validate_finite_float(length_kpc, "length_kpc", min_val=0.0, exclusive_min=True)
        ray: dict[str, Any] = {
            "origin_kpc": origin_vec,
            "direction": dir_vec,
            "length_kpc": length_val,
        }
        if step_kpc is not None:
            ray["step_kpc"] = _validate_finite_float(step_kpc, "step_kpc", min_val=0.0, exclusive_min=True)
        if redshift is not None:
            ray["redshift"] = _validate_finite_float(redshift, "redshift", min_val=0.0)

        synthesis = self._build_synthesis_params(
            resolving_power=resolving_power,
            snr=snr,
            b_turb_kms=b_turb_kms,
            v_min_kms=v_min_kms,
            v_max_kms=v_max_kms,
            num_pixels=num_pixels,
            noise_seed=noise_seed,
            run_voigt_fit=run_voigt_fit,
        )
        body: dict[str, Any] = {
            "ray": ray,
            "synthesis": synthesis,
            "include_samples": bool(include_samples),
        }
        if object_id is not None:
            body["object_id"] = object_id
        if scale is not None:
            body["scale"] = scale
        if suite is not None:
            body["suite"] = suite
        if box_size is not None:
            body["box_size"] = _validate_finite_float(box_size, "box_size", min_val=0.0, exclusive_min=True)
        if model is not None:
            body["model"] = model
        if hi_model is not None:
            body["hi_model"] = _validate_hi_model(hi_model)
        if estimator is not None:
            body["estimator"] = _validate_estimator(estimator)
        if lines is not None:
            body["lines"] = _validate_line_ids(lines)
        if line_list is not None:
            body["line_list"] = line_list
        if include_absorbers:
            body["include_absorbers"] = True
        merged_spice = _merge_spice_config(spice, salsa_compat)
        if merged_spice is not None:
            body["spice"] = merged_spice
        # Default calls keep the plain signature that callers and test doubles rely on.
        if binary:
            return self._request_json("POST", "/api/ray/cast", body, binary=True)
        return self._request_json("POST", "/api/ray/cast", body)

    def raycast_two_point(
        self,
        p0_kpc: Sequence[float],
        p1_kpc: Sequence[float],
        *,
        step_kpc: float | None = None,
        object_id: str | None = None,
        scale: str | None = None,
        suite: str | None = None,
        box_size: float | None = None,
        redshift: float | None = None,
        resolving_power: float | None = 20_000.0,
        snr: float | None = 30.0,
        b_turb_kms: float = DEFAULT_B_TURB_KMS,
        v_min_kms: float = -600.0,
        v_max_kms: float = 600.0,
        num_pixels: int = 601,
        noise_seed: int = 2026,
        run_voigt_fit: bool = False,
        model: str | None = None,
        hi_model: str | None = None,
        estimator: str | None = None,
        lines: Sequence[str] | None = None,
        line_list: str | None = None,
        include_samples: bool = False,
        include_absorbers: bool = False,
        spice: dict[str, Any] | None = None,
        salsa_compat: bool | None = None,
        binary: bool = False,
    ) -> dict[str, Any]:
        """Trace a 2-point 3D sightline from `p0_kpc` to `p1_kpc` via `POST /api/raycast`."""
        p0 = _validate_vec3(p0_kpc, "p0_kpc")
        p1 = _validate_vec3(p1_kpc, "p1_kpc")
        dx, dy, dz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        seg_len = math.sqrt(dx * dx + dy * dy + dz * dz)
        if not math.isfinite(seg_len) or seg_len <= 1e-6:
            raise ValueError("p0_kpc and p1_kpc must be distinct points (length > 1e-6 kpc)")
        ray: dict[str, Any] = {
            "origin_kpc": p0,
            "direction": [dx / seg_len, dy / seg_len, dz / seg_len],
            "length_kpc": seg_len,
        }
        if step_kpc is not None:
            ray["step_kpc"] = _validate_finite_float(step_kpc, "step_kpc", min_val=0.0, exclusive_min=True)
        if redshift is not None:
            ray["redshift"] = _validate_finite_float(redshift, "redshift", min_val=0.0)
        synthesis = self._build_synthesis_params(
            resolving_power=resolving_power,
            snr=snr,
            b_turb_kms=b_turb_kms,
            v_min_kms=v_min_kms,
            v_max_kms=v_max_kms,
            num_pixels=num_pixels,
            noise_seed=noise_seed,
            run_voigt_fit=run_voigt_fit,
        )
        body: dict[str, Any] = {
            "ray": ray,
            "synthesis": synthesis,
            "include_samples": bool(include_samples),
        }
        if object_id is not None:
            body["object_id"] = object_id
        if scale is not None:
            body["scale"] = scale
        if suite is not None:
            body["suite"] = suite
        if box_size is not None:
            body["box_size"] = _validate_finite_float(box_size, "box_size", min_val=0.0, exclusive_min=True)
        if model is not None:
            body["model"] = model
        if hi_model is not None:
            body["hi_model"] = _validate_hi_model(hi_model)
        if estimator is not None:
            body["estimator"] = _validate_estimator(estimator)
        if lines is not None:
            body["lines"] = _validate_line_ids(lines)
        if line_list is not None:
            body["line_list"] = line_list
        if include_absorbers:
            body["include_absorbers"] = True
        merged_spice = _merge_spice_config(spice, salsa_compat)
        if merged_spice is not None:
            body["spice"] = merged_spice
        if binary:
            return self._request_json("POST", "/api/raycast", body, binary=True)
        return self._request_json("POST", "/api/raycast", body)

    def hosted_raycast(
        self,
        object_id: str | None = None,
        *,
        galaxy_id: str | None = None,
        base_url: str | None = None,
        bundle_url: str | None = None,
        p0: Sequence[float] | None = None,
        p1: Sequence[float] | None = None,
        ray: dict[str, Any] | None = None,
        impact_b: float | None = None,
        azimuth_deg: float | None = None,
        inclination_deg: float | None = None,
        num_samples: int | None = None,
        scale: str | None = None,
        suite: str | None = None,
        box_size: float | None = None,
        ions: Sequence[str] | None = None,
        instrument: str | None = None,
        snr: float | None = None,
        b_turb_kms: float | None = None,
        synthesis: dict[str, Any] | None = None,
        model: str | None = None,
        hi_model: str | None = None,
        estimator: str | None = None,
        lines: Sequence[str] | None = None,
        line_list: str | None = None,
        include_samples: bool = False,
        include_flux_true: bool = True,
        include_flux_lsf: bool = True,
        include_absorbers: bool = True,
        spice: dict[str, Any] | None = None,
        salsa_compat: bool | None = None,
        attribution: dict[str, Any] | None = None,
        prefer_local: bool | None = None,
        binary: bool = False,
        raise_on_unavailable: bool = True,
    ) -> dict[str, Any]:
        """Run live Rust `cgs-core` raycasting on a Hosted Option B (`CGS1`) gas bundle (`POST /api/hosted/raycast`).

        Accepts either ``object_id`` (canonical server field) or ``galaxy_id`` (convenience alias).
        Sightline geometry may be specified via two-point ``p0``/``p1`` (kpc), explicit ``ray``,
        or angular parameters (``impact_b``, ``azimuth_deg``, ``inclination_deg``).

        When no Option B bundle exists yet (HTTP 404) or upstream is unreachable (HTTP 503),
        raises :class:`HostedRayCastUnavailableError` (a :class:`CgsError` subclass exposing
        ``object_id``, ``fallback_reason``, ``checked_urls``, and ``oracle_note``) by default,
        or returns the structured ``available=False`` response when ``raise_on_unavailable=False``.

        When Hugging Face limits requests or fails for a moment, the server says how long to wait
        (``retry_after_s``). This call then logs a warning, waits and asks again, as long as that
        fits in ``timeout`` and in 330 s in total.
        """
        if object_id is not None and not isinstance(object_id, str):
            raise ValueError(f"object_id must be a string, got {type(object_id).__name__}")
        if galaxy_id is not None and not isinstance(galaxy_id, str):
            raise ValueError(f"galaxy_id must be a string, got {type(galaxy_id).__name__}")
        clean_obj = object_id.strip() if object_id is not None else ""
        clean_gal = galaxy_id.strip() if galaxy_id is not None else ""
        if clean_obj and clean_gal and clean_obj != clean_gal:
            raise ValueError(
                f"Conflicting object_id ({clean_obj!r}) and galaxy_id ({clean_gal!r})"
            )
        resolved_id = clean_obj or clean_gal
        if not resolved_id:
            raise ValueError("hosted_raycast requires a non-empty object_id (or galaxy_id)")

        for flag_name, flag_val in (
            ("include_samples", include_samples),
            ("include_flux_true", include_flux_true),
            ("include_flux_lsf", include_flux_lsf),
            ("include_absorbers", include_absorbers),
            ("binary", binary),
            ("raise_on_unavailable", raise_on_unavailable),
        ):
            if not isinstance(flag_val, bool):
                raise ValueError(f"{flag_name} must be a bool, got {flag_val!r}")

        body: dict[str, Any] = {
            "object_id": resolved_id,
            "include_samples": include_samples,
            "include_flux_true": include_flux_true,
            "include_flux_lsf": include_flux_lsf,
            "include_absorbers": include_absorbers,
        }

        if base_url is not None:
            if not isinstance(base_url, str) or not base_url.strip():
                raise ValueError("base_url must be a non-empty string")
            body["base_url"] = base_url.strip()
        if bundle_url is not None:
            if not isinstance(bundle_url, str) or not bundle_url.strip():
                raise ValueError("bundle_url must be a non-empty string")
            body["bundle_url"] = bundle_url.strip()

        if (p0 is None) != (p1 is None):
            raise ValueError("Both p0 and p1 must be provided for two-point hosted raycast")
        if p0 is not None and p1 is not None:
            p0_vec = _validate_vec3(p0, "p0")
            p1_vec = _validate_vec3(p1, "p1")
            dx, dy, dz = p1_vec[0] - p0_vec[0], p1_vec[1] - p0_vec[1], p1_vec[2] - p0_vec[2]
            seg_len = math.sqrt(dx * dx + dy * dy + dz * dz)
            if not math.isfinite(seg_len) or seg_len <= 1e-6:
                raise ValueError("p0 and p1 must define a non-zero ray segment (length > 1e-6 kpc)")
            body["p0"] = p0_vec
            body["p1"] = p1_vec

        if ray is not None:
            if not isinstance(ray, dict):
                raise ValueError(f"ray must be a dict, got {type(ray).__name__}")
            body["ray"] = dict(ray)
        if impact_b is not None:
            body["impact_b"] = _validate_finite_float(impact_b, "impact_b")
        if azimuth_deg is not None:
            body["azimuth_deg"] = _validate_finite_float(azimuth_deg, "azimuth_deg")
        if inclination_deg is not None:
            body["inclination_deg"] = _validate_finite_float(inclination_deg, "inclination_deg")
        if num_samples is not None:
            body["num_samples"] = _validate_positive_int(num_samples, "num_samples")
        if scale is not None:
            body["scale"] = scale
        if suite is not None:
            body["suite"] = suite
        if box_size is not None:
            body["box_size"] = _validate_finite_float(box_size, "box_size", min_val=0.0, exclusive_min=True)
        if ions is not None:
            if isinstance(ions, (str, bytes)):
                raise ValueError("ions must be a sequence of ion name strings, not a single string")
            ion_list: list[str] = []
            for idx, ion in enumerate(ions):
                if not isinstance(ion, str) or not ion.strip():
                    raise ValueError(f"ions[{idx}] must be a non-empty string, got {ion!r}")
                ion_list.append(ion.strip())
            body["ions"] = ion_list
        if instrument is not None:
            if not isinstance(instrument, str) or not instrument.strip():
                raise ValueError("instrument must be a non-empty string")
            body["instrument"] = instrument.strip()
        if snr is not None:
            body["snr"] = _validate_finite_float(snr, "snr", min_val=0.0)
        if b_turb_kms is not None:
            body["b_turb_kms"] = _validate_finite_float(b_turb_kms, "b_turb_kms", min_val=0.0)
        if synthesis is not None:
            if not isinstance(synthesis, dict):
                raise ValueError(f"synthesis must be a dict, got {type(synthesis).__name__}")
            body["synthesis"] = dict(synthesis)
        if model is not None:
            body["model"] = model
        if hi_model is not None:
            body["hi_model"] = _validate_hi_model(hi_model)
        if estimator is not None:
            body["estimator"] = _validate_estimator(estimator)
        if lines is not None:
            body["lines"] = _validate_line_ids(lines)
        if line_list is not None:
            body["line_list"] = line_list
        merged_spice = _merge_spice_config(spice, salsa_compat)
        if merged_spice is not None:
            body["spice"] = merged_spice
        if attribution is not None:
            if not isinstance(attribution, dict):
                raise ValueError(f"attribution must be a dict, got {type(attribution).__name__}")
            body["attribution"] = dict(attribution)
        if prefer_local is not None:
            if not isinstance(prefer_local, bool):
                raise ValueError(f"prefer_local must be a bool, got {prefer_local!r}")
            body["prefer_local"] = prefer_local

        deadline = time.monotonic() + min(self.timeout, _MAX_HOSTED_WAIT_S)
        while True:
            try:
                if binary:
                    return self._request_json("POST", "/api/hosted/raycast", body, binary=True)
                return self._request_json("POST", "/api/hosted/raycast", body)
            except CgsError as exc:
                payload = exc.payload
                if isinstance(payload, dict) and (
                    payload.get("source") == "hosted_option_b_unavailable"
                    or payload.get("available") is False
                ):
                    wait = payload.get("retry_after_s")
                    if isinstance(wait, int) and wait > 0 and time.monotonic() + wait <= deadline:
                        logging.getLogger("cgs_client").warning(
                            "%s Waiting %d s before the next try.", payload.get("fallback_reason", exc), wait
                        )
                        time.sleep(wait)
                        continue
                    if raise_on_unavailable:
                        raise HostedRayCastUnavailableError(exc.status, payload) from exc
                    return cast(dict[str, Any], wrap_response(payload, endpoint="/api/hosted/raycast"))
                raise

    def radial_profiles(
        self,
        *,
        n_bins: int = 24,
        r_min_kpc: float | None = None,
        r_max_kpc: float | None = None,
        demo_scale: str | None = None,
        sector: dict[str, Any] | None = None,
        r200c_kpc: float | None = None,
        r500c_kpc: float | None = None,
        m200c_msun: float | None = None,
        mstar_msun: float | None = None,
        engine_mode: str | None = None,
        halo_meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Compute thermodynamic & metallic radial shell profiles (`POST /api/analysis/radial-profiles`).

        Reads the opened snapshot; ``demo_scale`` (``"cgm"``, ``"icm"``, ``"ism"``, ``"igm"``) asks for demo gas.
        ``halo_meta`` names the object on screen; the server answers ``no_object_cells`` for one whose cells it lacks.
        """
        body: dict[str, Any] = {"n_bins": _validate_positive_int(n_bins, "n_bins")}
        if demo_scale is not None:
            body["demo_scale"] = demo_scale
        r_min_val = (
            _validate_finite_float(r_min_kpc, "r_min_kpc", min_val=0.0, exclusive_min=True)
            if r_min_kpc is not None
            else None
        )
        r_max_val = (
            _validate_finite_float(r_max_kpc, "r_max_kpc", min_val=0.0, exclusive_min=True)
            if r_max_kpc is not None
            else None
        )
        if r_min_val is not None and r_max_val is not None and r_min_val >= r_max_val:
            raise ValueError(f"r_min_kpc ({r_min_val}) must be < r_max_kpc ({r_max_val})")
        if r_min_val is not None:
            body["r_min_kpc"] = r_min_val
        if r_max_val is not None:
            body["r_max_kpc"] = r_max_val
        if sector is not None:
            body["sector"] = sector
        if r200c_kpc is not None:
            body["r200c_kpc"] = _validate_finite_float(r200c_kpc, "r200c_kpc", min_val=0.0, exclusive_min=True)
        if r500c_kpc is not None:
            body["r500c_kpc"] = _validate_finite_float(r500c_kpc, "r500c_kpc", min_val=0.0, exclusive_min=True)
        if m200c_msun is not None:
            body["m200c_msun"] = _validate_finite_float(m200c_msun, "m200c_msun", min_val=0.0, exclusive_min=True)
        if mstar_msun is not None:
            body["mstar_msun"] = _validate_finite_float(mstar_msun, "mstar_msun", min_val=0.0, exclusive_min=True)
        if engine_mode is not None:
            body["engine_mode"] = engine_mode
        if halo_meta is not None:
            body["halo_meta"] = halo_meta
        return self._request_json("POST", "/api/analysis/radial-profiles", body)

    def load_catalog(
        self,
        path: str | Sequence[str] | None = None,
        *,
        snapshot: int | None = None,
        group: str | None = None,
        max_rows: int = 100_000,
        demo_bundle: str | None = None,
        join_mode: str | None = None,
        append: bool = False,
    ) -> dict[str, Any]:
        """Load a supplementary TNG / CAESAR / SIMBA HDF5 catalog (`POST /api/catalog/load`)."""
        if path is None and demo_bundle is None:
            raise ValueError("load_catalog() requires 'path' (str or sequence of paths) or 'demo_bundle'")
        body: dict[str, Any] = {"max_rows": _validate_positive_int(max_rows, "max_rows")}
        if path is not None:
            body["paths"] = [path] if isinstance(path, str) else [str(p) for p in path]
        if demo_bundle is not None:
            body["demo_bundle"] = demo_bundle
        if snapshot is not None:
            body["snapshot"] = _validate_int(snapshot, "snapshot")
        if group is not None:
            body["group"] = group
        if join_mode is not None:
            body["join_mode"] = join_mode
        if append:
            body["append"] = True
        return self._request_json("POST", "/api/catalog/load", body)

    # ── Wave 33 Interop: Trident LightRay, 3D FITS IFU, NumPy Volume Push ──

    def load_trident_lightray(
        self,
        path: str | None = None,
        *,
        payload: dict[str, Any] | None = None,
        model: str | None = None,
        resolving_power: float | None = 20_000.0,
        snr: float | None = 30.0,
        b_turb_kms: float = DEFAULT_B_TURB_KMS,
        v_min_kms: float = -600.0,
        v_max_kms: float = 600.0,
        num_pixels: int = 601,
        noise_seed: int = 2026,
        run_voigt_fit: bool = False,
        include_samples: bool = False,
    ) -> dict[str, Any]:
        """Import a `yt`/`Trident` `.h5` or JSON LightRay into CGS's 16-ion exact Voigt synthesizer."""
        synthesis = self._build_synthesis_params(
            resolving_power=resolving_power,
            snr=snr,
            b_turb_kms=b_turb_kms,
            v_min_kms=v_min_kms,
            v_max_kms=v_max_kms,
            num_pixels=num_pixels,
            noise_seed=noise_seed,
            run_voigt_fit=run_voigt_fit,
        )
        body: dict[str, Any] = {
            "include_samples": bool(include_samples),
            "synthesis": synthesis,
        }
        if path is not None:
            body["path"] = path
        if payload is not None:
            body["payload"] = payload
        if model is not None:
            body["model"] = model
        return self._request_json("POST", "/api/trident/load-lightray", body)

    def load_ifu(
        self,
        path: str | None = None,
        *,
        demo: str | None = None,
        sigma_clip: float = 2.5,
    ) -> dict[str, Any]:
        """Load a 3D FITS IFU/radio datacube (MUSE, KCWI, MaNGA, ALMA, VLA) or `demo='muse_halpha'`."""
        body: dict[str, Any] = {"sigma_clip": _validate_finite_float(sigma_clip, "sigma_clip", min_val=0.0)}
        if path is not None:
            body["path"] = path
        elif demo is not None:
            body["demo"] = demo
        else:
            raise ValueError("load_ifu() requires 'path' or 'demo'")
        return self._request_json("POST", "/api/ifu/load", body)

    def ifu_moments(
        self,
        *,
        ch_min: int | None = None,
        ch_max: int | None = None,
        channel: int | None = None,
        sigma_clip: float = 2.5,
    ) -> dict[str, Any]:
        """Recompute Moment-0/1/2 maps and channel slice on the active IFU datacube."""
        body: dict[str, Any] = {"sigma_clip": _validate_finite_float(sigma_clip, "sigma_clip", min_val=0.0)}
        if ch_min is not None:
            body["ch_min"] = _validate_int(ch_min, "ch_min", min_val=0)
        if ch_max is not None:
            body["ch_max"] = _validate_int(ch_max, "ch_max", min_val=0)
        if channel is not None:
            body["channel"] = _validate_int(channel, "channel", min_val=0)
        return self._request_json("POST", "/api/ifu/moments", body)

    def ifu_spaxel(
        self,
        x: int,
        y: int,
        *,
        box_radius: int = 0,
        ch_min: int | None = None,
        ch_max: int | None = None,
    ) -> dict[str, Any]:
        """Extract 1D spaxel spectrum at `(x, y)` averaged over `(2*box_radius + 1)^2` pixels."""
        body: dict[str, Any] = {
            "x": _validate_int(x, "x", min_val=0),
            "y": _validate_int(y, "y", min_val=0),
            "box_radius": _validate_int(box_radius, "box_radius", min_val=0),
        }
        if ch_min is not None:
            body["ch_min"] = _validate_int(ch_min, "ch_min", min_val=0)
        if ch_max is not None:
            body["ch_max"] = _validate_int(ch_max, "ch_max", min_val=0)
        return self._request_json("POST", "/api/ifu/spaxel", body)

    def push_numpy_volume(
        self,
        arr: Any,
        *,
        name: str = "numpy-volume",
        field_name: str = "nh",
        half_extent_kpc: float = 100.0,
        redshift: float = 0.0,
        temp_k: float | None = None,
        metallicity_zsun: float | None = None,
        periodic: bool = False,
    ) -> dict[str, Any]:
        """Push an arbitrary 3D NumPy array (or nested 3D list) into the active CGS server session.

        Set ``periodic=True`` only when the grid is a full periodic covering box on
        ``[-half_extent_kpc, half_extent_kpc)^3`` so compound light-rays can wrap across it.
        """
        half_extent_val = _validate_finite_float(
            half_extent_kpc, "half_extent_kpc", min_val=0.0, exclusive_min=True
        )
        redshift_val = _validate_finite_float(redshift, "redshift", min_val=0.0)
        temp_val = (
            _validate_finite_float(temp_k, "temp_k", min_val=0.0, exclusive_min=True)
            if temp_k is not None
            else None
        )
        z_val = (
            _validate_finite_float(metallicity_zsun, "metallicity_zsun", min_val=0.0)
            if metallicity_zsun is not None
            else None
        )
        data_b64, (nx, ny, nz) = _encode_f32_le_b64(arr)
        body: dict[str, Any] = {
            "name": name,
            "nx": nx,
            "ny": ny,
            "nz": nz,
            "field_name": field_name,
            "half_extent_kpc": half_extent_val,
            "data_b64": data_b64,
            "redshift": redshift_val,
            "periodic": bool(periodic),
        }
        if temp_val is not None:
            body["temp_k"] = temp_val
        if z_val is not None:
            body["metallicity_zsun"] = z_val
        return self._request_json("POST", "/api/volume/push-raw", body)

    # ── Live `/ws/live` JSON-RPC 2.0 Control Plane ─────────────────────────

    def ping_live(self) -> dict[str, Any]:
        """Ping the `/ws/live` JSON-RPC 2.0 control plane and return engine status/version."""
        return self._rpc("ping")

    def get_live_state(self) -> dict[str, Any]:
        """Fetch live session state via `/ws/live` JSON-RPC 2.0."""
        return self._rpc("get_state")

    def set_field(
        self,
        field: str,
        *,
        scale: str | None = None,
        halo: str | None = None,
        object_id: str | None = None,
        projection: str | None = None,
        start_dist: float | None = None,
        dist_max: float | None = None,
    ) -> dict[str, Any]:
        """Update the active 3D volume field (and optional UI context) via `/ws/live` `set_field`."""
        params: dict[str, Any] = {"field": field}
        if scale is not None:
            params["scale"] = scale
        if halo is not None:
            params["halo"] = halo
        if object_id is not None:
            params["object_id"] = object_id
        if projection is not None:
            params["projection"] = projection
        if start_dist is not None:
            params["start_dist"] = _validate_finite_float(start_dist, "start_dist")
        if dist_max is not None:
            params["dist_max"] = _validate_finite_float(dist_max, "dist_max")
        return self._rpc("set_field", params)

    def sync_ui_state(
        self,
        *,
        scale: str | None = None,
        halo: str | None = None,
        object_id: str | None = None,
        field: str | None = None,
        projection: str | None = None,
        start_dist: float | None = None,
        dist_max: float | None = None,
    ) -> dict[str, Any]:
        """Synchronize UI scale/halo/object/field/projection state via `/ws/live` `sync_ui_state`."""
        params: dict[str, Any] = {}
        if scale is not None:
            params["scale"] = scale
        if halo is not None:
            params["halo"] = halo
        if object_id is not None:
            params["object_id"] = object_id
        if field is not None:
            params["field"] = field
        if projection is not None:
            params["projection"] = projection
        if start_dist is not None:
            params["start_dist"] = _validate_finite_float(start_dist, "start_dist")
        if dist_max is not None:
            params["dist_max"] = _validate_finite_float(dist_max, "dist_max")
        return self._rpc("sync_ui_state", params)

    def set_sightline(
        self,
        *,
        impact_b_kpc: float | None = None,
        azimuth_deg: float | None = None,
        inclination_deg: float | None = None,
        sightline_id: str | None = None,
    ) -> dict[str, Any]:
        """Broadcast a sightline update via `/ws/live` `set_sightline`."""
        params: dict[str, Any] = {}
        if impact_b_kpc is not None:
            params["impact_b_kpc"] = _validate_finite_float(impact_b_kpc, "impact_b_kpc")
        if azimuth_deg is not None:
            params["azimuth_deg"] = _validate_finite_float(azimuth_deg, "azimuth_deg")
        if inclination_deg is not None:
            params["inclination_deg"] = _validate_finite_float(inclination_deg, "inclination_deg")
        if sightline_id is not None:
            params["sightline_id"] = sightline_id
        return self._rpc("set_sightline", params)

    def set_projection_bounds(
        self,
        *,
        start_dist: float | None = None,
        dist_max: float | None = None,
        sequence: int | None = None,
    ) -> dict[str, Any]:
        """Update live 3D raymarch projection depth bounds over `/ws/live` JSON-RPC 2.0."""
        params: dict[str, Any] = {}
        if start_dist is not None:
            params["start_dist"] = _validate_finite_float(start_dist, "start_dist")
        if dist_max is not None:
            params["dist_max"] = _validate_finite_float(dist_max, "dist_max")
        if sequence is not None:
            params["sequence"] = _validate_int(sequence, "sequence", min_val=0)
        return self._rpc("set_projection_bounds", params)

    def set_camera(
        self,
        *,
        preset: str | None = None,
        projection: str | None = None,
        fov: float | None = None,
        azimuth: float | None = None,
        elevation: float | None = None,
        distance: float | None = None,
        start_dist: float | None = None,
        dist_max: float | None = None,
        sequence: int | None = None,
    ) -> dict[str, Any]:
        """Update the live 3D camera over `/ws/live` JSON-RPC 2.0.

        `start_dist` / `dist_max` are routed to `set_projection_bounds` because the
        server's `set_camera` RPC does not accept projection-bounds fields.
        """
        params: dict[str, Any] = {}
        if preset is not None:
            params["preset"] = preset
        if projection is not None:
            params["projection"] = projection
        if fov is not None:
            params["fov"] = _validate_finite_float(fov, "fov")
        if azimuth is not None:
            params["azimuth"] = _validate_finite_float(azimuth, "azimuth")
        if elevation is not None:
            params["elevation"] = _validate_finite_float(elevation, "elevation")
        if distance is not None:
            params["distance"] = _validate_finite_float(distance, "distance")
        has_camera_params = bool(params)
        has_bounds_params = start_dist is not None or dist_max is not None
        if sequence is not None:
            params["sequence"] = _validate_int(sequence, "sequence", min_val=0)
        if has_camera_params or not has_bounds_params:
            res = self._rpc("set_camera", params)
            if has_bounds_params:
                # Do not reuse `sequence`: the preceding `set_camera` RPC already
                # validated and advanced the server's monotonic sequence guard, so
                # reusing the same `sequence` would be rejected as Superseded (-32001).
                res = self.set_projection_bounds(
                    start_dist=start_dist,
                    dist_max=dist_max,
                )
            return res
        return self.set_projection_bounds(
            start_dist=start_dist,
            dist_max=dist_max,
            sequence=sequence,
        )

    def get_frame(
        self,
        *,
        nx: int = 48,
        ny: int = 48,
        field: str | None = None,
        components: Iterable[str] = ("value", "weight"),
        as_numpy: bool = True,
    ) -> dict[str, Any]:
        """Retrieve a live 2D projection frame from `/ws/live` (`numpy.ndarray` when numpy is installed)."""
        nx_val = _validate_positive_int(nx, "nx")
        ny_val = _validate_positive_int(ny, "ny")
        params: dict[str, Any] = {
            "nx": nx_val,
            "ny": ny_val,
            "components": list(components),
        }
        if field is not None:
            params["field"] = field
        res = self._rpc("get_frame", params)
        shape = (int(res.get("ny", ny)), int(res.get("nx", nx)))
        out = dict(res)
        if "value_f32_b64" in res:
            out["value"] = _decode_f32_le_b64(res["value_f32_b64"], shape=shape, as_numpy=as_numpy)
        if "weight_f32_b64" in res:
            out["weight"] = _decode_f32_le_b64(res["weight_f32_b64"], shape=shape, as_numpy=as_numpy)
        return cast(dict[str, Any], wrap_response(out, endpoint="rpc:get_frame"))

    # ── AI Workspace, CAMELS, Obs Archive, JWST Nebular & Toolkits ─────────

    def agent_plan_and_run(
        self,
        goal: str,
        *,
        tool_policy: str | None = None,
        tool_allowlist: Sequence[str] | None = None,
        confirmed: bool = False,
        confirmed_tool: str | None = None,
        task_id: str | None = None,
        max_steps: int | None = None,
        provider: str | None = None,
        model: str | None = None,
        api_key: str | None = None,
        extra: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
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
        if task_id is not None:
            body["task_id"] = _validate_safe_id(task_id, "task_id")
        if max_steps is not None:
            body["max_steps"] = _validate_positive_int(max_steps, "max_steps")
        if provider is not None:
            body["provider"] = provider
        if model is not None:
            body["model"] = model
        if api_key is not None:
            body["api_key"] = api_key
        return self._request_json("POST", "/api/ai/agent/plan-and-run", body)

    def ai_tools(self) -> dict[str, Any]:
        """Fetch the MCP-compatible AI tool manifest (`GET /api/ai/tools`)."""
        return self._request_json("GET", "/api/ai/tools")

    def ai_execute(
        self,
        tool: str,
        arguments: dict[str, Any] | None = None,
        *,
        policy: str | None = None,
        confirmed: bool = False,
        task_id: str | None = None,
    ) -> dict[str, Any]:
        """Execute a registered HaloSight AI tool (`POST /api/ai/execute`)."""
        body: dict[str, Any] = {
            "tool": tool,
            "arguments": dict(arguments) if arguments is not None else {},
            "confirmed": bool(confirmed),
        }
        if policy is not None:
            body["policy"] = policy
        if task_id is not None:
            body["task_id"] = task_id
        return self._request_json("POST", "/api/ai/execute", body)

    def ai_tasks(self) -> dict[str, Any]:
        """List AI workspace tasks (`GET /api/ai/tasks`)."""
        return self._request_json("GET", "/api/ai/tasks")

    def cancel_ai_task(self, task_id: str) -> dict[str, Any]:
        """Cancel a running AI workspace task (`POST /api/ai/tasks/{id}/cancel`)."""
        safe_id = _validate_safe_id(task_id, "task_id")
        return self._request_json("POST", f"/api/ai/tasks/{urllib.parse.quote(safe_id, safe='')}/cancel", {})

    def camels_analyze(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run a CAMELS cosmological suite analysis (`POST /api/camels/analyze`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if "set" in body:
            alias_set = body.pop("set")
            if "set_kind" not in body and alias_set is not None:
                body["set_kind"] = alias_set
        return self._request_json("POST", "/api/camels/analyze", body)

    def camels_export(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Export CAMELS suite analysis results (`POST /api/camels/export`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self._request_json("POST", "/api/camels/export", body)

    def obs_archive_catalog(self) -> dict[str, Any]:
        """List curated observational archive targets (`GET /api/obs-archive/catalog`)."""
        return self._request_json("GET", "/api/obs-archive/catalog")

    def obs_archive_fetch(
        self,
        *,
        target_id: str | None = None,
        url: str | None = None,
        extra: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Fetch an observational spectrum from allowlisted archives (`POST /api/obs-archive/fetch`)."""
        body: dict[str, Any] = dict(extra) if extra else {}
        if target_id is not None:
            body["target_id"] = target_id
        if url is not None:
            body["url"] = url
        return self._request_json("POST", "/api/obs-archive/fetch", body)

    def jwst_nebular_presets(self) -> dict[str, Any]:
        """List curated JWST nebular diagnostic presets (`GET /api/jwst-nebular/presets`)."""
        return self._request_json("GET", "/api/jwst-nebular/presets")

    def jwst_nebular_analyze(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run JWST nebular line diagnostic analysis (`POST /api/jwst-nebular/analyze`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if "preset" in body:
            alias_preset = body.pop("preset")
            if "preset_id" not in body and alias_preset is not None:
                body["preset_id"] = alias_preset
        return self._request_json("POST", "/api/jwst-nebular/analyze", body)

    def maps_render(
        self,
        payload: dict[str, Any] | None = None,
        *,
        binary: bool = False,
        deposition: str | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Render a 2D temet-style field map (`POST /api/maps/render`).

        ``binary=True`` fetches the pixels as lossless raw floats. f32 pixels arrive as the exact
        f32 rather than its shortest decimal, so they can differ from the JSON values below f32
        precision. ``deposition`` selects ``"fast"`` (default), ``"exact_cubic"``, or
        ``"exact_wendland"``.
        """
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if deposition is not None:
            body["deposition"] = deposition
        # Default calls keep the plain signature that callers and test doubles rely on.
        if binary:
            return self._request_json("POST", "/api/maps/render", body, binary=True)
        return self._request_json("POST", "/api/maps/render", body)

    def maps_fits(
        self,
        payload: dict[str, Any] | None = None,
        *,
        deposition: str | None = None,
        **kwargs: Any,
    ) -> bytes:
        """Render a 2D field map and return raw FITS/WCS bytes (`POST /api/maps/fits`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if deposition is not None:
            body["deposition"] = deposition
        return self._request_bytes("POST", "/api/maps/fits", body, accept="application/fits")

    def maps_panel_grid(
        self,
        payload: dict[str, Any] | None = None,
        *,
        binary: bool = False,
        deposition: str | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Render a synchronized multi-panel 2D field map grid (`POST /api/maps/panel-grid`).

        ``binary=True`` fetches panel pixel arrays as lossless raw floats (`application/x-cgs-bin`).
        """
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if deposition is not None:
            body["deposition"] = deposition
        if binary:
            return self._request_json("POST", "/api/maps/panel-grid", body, binary=True)
        return self._request_json("POST", "/api/maps/panel-grid", body)

    def projections_map(
        self,
        payload: dict[str, Any] | None = None,
        *,
        binary: bool = False,
        deposition: str | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Render multi-messenger 2D sky projection maps (`POST /api/projections/map`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if deposition is not None:
            body["deposition"] = deposition
        if binary:
            return self._request_json("POST", "/api/projections/map", body, binary=True)
        return self._request_json("POST", "/api/projections/map", body)

    def projections_fits(
        self,
        payload: dict[str, Any] | None = None,
        *,
        deposition: str | None = None,
        **kwargs: Any,
    ) -> bytes:
        """Export a single multi-messenger 2D sky projection map as FITS (`POST /api/projections/fits`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if deposition is not None:
            body["deposition"] = deposition
        return self._request_bytes("POST", "/api/projections/fits", body, accept="application/fits")

    def toolkit_status(self, toolkit_id: str, *, refresh: bool = False) -> dict[str, Any]:
        """Query dual-engine toolkit availability and status."""
        if not isinstance(refresh, bool):
            raise ValueError(f"refresh must be a bool, got {refresh!r}")
        slug = validate_toolkit_id(toolkit_id)
        subpath = TOOLKIT_STATUS_SUBPATH.get(slug, "status")
        if refresh:
            return self._request_json("GET", f"/api/toolkits/{slug}/{subpath}", query={"refresh": "true"})
        return self._request_json("GET", f"/api/toolkits/{slug}/{subpath}")

    def toolkit_run(
        self,
        toolkit_id: str,
        payload: dict[str, Any] | None = None,
        *,
        prefer_upstream: bool | None = None,
        engine_mode: str | None = None,
    ) -> dict[str, Any]:
        """Run a HaloSight dual-engine toolkit (`POST /api/toolkits/{toolkit_id}/run`).

        For any of the 35/46 real-upstream toolkits in :data:`REAL_UPSTREAM_TOOLKIT_SLUGS`,
        pass ``prefer_upstream=True`` or ``engine_mode="upstream"`` to dispatch to the
        uv-managed upstream Python package when installed.
        """
        slug = validate_toolkit_id(toolkit_id)
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        if prefer_upstream is not None:
            if not isinstance(prefer_upstream, bool):
                raise ValueError(f"prefer_upstream must be a bool, got {prefer_upstream!r}")
            body["prefer_upstream"] = prefer_upstream
        if engine_mode is not None:
            body["engine_mode"] = _validate_engine_mode(engine_mode)
        return self._request_json("POST", f"/api/toolkits/{slug}/run", body)

    def toolkit_upstream(
        self,
        toolkit_id: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Run a toolkit's dedicated upstream route (`POST /api/toolkits/{toolkit_id}/upstream`)."""
        slug = validate_toolkit_id(toolkit_id)
        return self._request_json(
            "POST",
            f"/api/toolkits/{slug}/upstream",
            dict(payload) if payload is not None else {},
        )

    def galapy_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Check Dual-Engine GalaPy availability (`GET /api/toolkits/galapy/status`)."""
        return self.toolkit_status("galapy", refresh=refresh)

    def galapy_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine GalaPy panchromatic UV-to-radio SED synthesis (`POST /api/toolkits/galapy/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("galapy", body)

    def run_galapy(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for :meth:`galapy_run`."""
        return self.galapy_run(payload, **kwargs)

    def rbcodes_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine rbcodes CGM spectroscopy bridge status (`GET /api/toolkits/rbcodes/status`)."""
        return self.toolkit_status("rbcodes", refresh=refresh)

    def rbcodes_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine rbcodes continuum fitting, W_r, AODM log N, and v_90 kinematics."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("rbcodes", body)

    def run_rbcodes(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for `rbcodes_run` (`POST /api/toolkits/rbcodes/run`)."""
        return self.rbcodes_run(payload, **kwargs)

    def galax_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine galax (GalacticDynamics/galax) status (`GET /api/toolkits/galax/status`)."""
        return self.toolkit_status("galax", refresh=refresh)

    def galax_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine galax symplectic orbit, tidal stream spray, and autodiff gradient analysis."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("galax", body)

    def run_galax(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for `galax_run` (`POST /api/toolkits/galax/run`)."""
        return self.galax_run(payload, **kwargs)

    def halox_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine halox native autodiff and optional Python/JAX bridge status."""
        return self.toolkit_status("halox", refresh=refresh)

    def halox_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine halox differentiable HMF, bias, c(M,z), and sensitivity solver."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("halox", body)

    def run_halox(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for `halox_run` (`POST /api/toolkits/halox/run`)."""
        return self.halox_run(payload, **kwargs)

    def dsps_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine DSPS/Diffstar native engine and optional Python/JAX bridge status."""
        return self.toolkit_status("dsps", refresh=refresh)

    def dsps_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine DSPS/Diffstar differentiable SFH(t), SSP SED, photometry, and gradients."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("dsps", body)

    def powderday_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine Powderday/Firefly native dust-RT and optional Python bridge status."""
        return self.toolkit_status("powderday", refresh=refresh)

    def powderday_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine Powderday/Firefly 3D dust-RT, mock imaging, and Firefly full-spectrum inversion."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("powderday", body)

    def grizli_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Report the synthetic grism engine and whether Python grizli is installed (`GET /api/toolkits/grizli/status`)."""
        return self.toolkit_status("grizli", refresh=refresh)

    def grizli_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine grizli grism forward model, or real upstream grizli when `beams_fits_path` is supplied."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("grizli", body)

    def msaexp_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine msaexp JWST NIRSpec MSA bridge readiness (`GET /api/toolkits/msaexp/status`)."""
        return self.toolkit_status("msaexp", refresh=refresh)

    def msaexp_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine msaexp JWST NIRSpec MSA spectroscopy & redshift fitting (`POST /api/toolkits/msaexp/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("msaexp", body)

    def run_msaexp(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for :meth:`msaexp_run`."""
        return self.msaexp_run(payload, **kwargs)

    def pyigm_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine pyigm bridge availability (`GET /api/toolkits/pyigm/status`)."""
        return self.toolkit_status("pyigm", refresh=refresh)

    def pyigm_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine pyigm IGM/CGM H I CDDF, incidence, covering fraction, and mean free path."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("pyigm", body)

    def run_pyigm(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for :meth:`pyigm_run`."""
        return self.pyigm_run(payload, **kwargs)

    def pianistpy_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine PIANISTpy native & Python/JAX bridge availability (`GET /api/toolkits/pianistpy/status`)."""
        return self.toolkit_status("pianistpy", refresh=refresh)

    def pianistpy_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Solve a velocity-anisotropic, radially tapered equilibrium halo and sample N-body ICs (`POST /api/toolkits/pianistpy/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("pianistpy", body)

    def run_pianistpy(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for `pianistpy_run` (`POST /api/toolkits/pianistpy/run`)."""
        return self.pianistpy_run(payload, **kwargs)

    def agama_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine Agama native & local Python `agama` bridge availability (`GET /api/toolkits/agama/status`)."""
        return self.toolkit_status("agama", refresh=refresh)

    def agama_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine Agama Staeckel-fudge action-angle & self-consistent galaxy solver (`POST /api/toolkits/agama/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("agama", body)

    def linetools_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Check Dual-Engine linetools availability (`GET /api/toolkits/linetools/status`)."""
        return self.toolkit_status("linetools", refresh=refresh)

    def linetools_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine linetools UV/optical absorption line analysis (`POST /api/toolkits/linetools/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("linetools", body)

    def run_linetools(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for :meth:`linetools_run`."""
        return self.linetools_run(payload, **kwargs)

    def rascas_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Check Dual-Engine RASCAS/COLT availability (`GET /api/toolkits/rascas/status`)."""
        return self.toolkit_status("rascas", refresh=refresh)

    def rascas_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine RASCAS/COLT resonant-line MCRT & mock MUSE/KCWI IFU cube synthesis (`POST /api/toolkits/rascas/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("rascas", body)

    def run_rascas(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for :meth:`rascas_run`."""
        return self.rascas_run(payload, **kwargs)

    def smart_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Check Dual-Engine SMART availability (`GET /api/toolkits/smart/status`)."""
        return self.toolkit_status("smart", refresh=refresh)

    def smart_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine SMART Bayesian MCMC radiative-transfer SED fit (`POST /api/toolkits/smart/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("smart", body)

    def run_smart(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for :meth:`smart_run`."""
        return self.smart_run(payload, **kwargs)

    def voigtfit_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Dual-Engine VoigtFit native/Python bridge status (`GET /api/toolkits/voigtfit/status`)."""
        return self.toolkit_status("voigtfit", refresh=refresh)

    def voigtfit_run(
        self,
        payload: dict[str, Any] | None = None,
        *,
        preset_id: str | None = None,
        z_sys: float | None = None,
        resolving_power: float | None = None,
        snr: float | None = None,
        run_lm_fit: bool | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine VoigtFit QSO/CGM/DLA multi-component fitting (`POST /api/toolkits/voigtfit/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        if preset_id is not None:
            body["preset_id"] = preset_id
        if z_sys is not None:
            body["z_sys"] = z_sys
        if resolving_power is not None:
            body["resolving_power"] = resolving_power
        if snr is not None:
            body["snr"] = snr
        if run_lm_fit is not None:
            body["run_lm_fit"] = run_lm_fit
        body.update(kwargs)
        return self.toolkit_run("voigtfit", body)

    def run_voigtfit(
        self,
        payload: dict[str, Any] | None = None,
        *,
        preset_id: str | None = None,
        z_sys: float | None = None,
        resolving_power: float | None = None,
        snr: float | None = None,
        run_lm_fit: bool | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for `voigtfit_run` (`POST /api/toolkits/voigtfit/run`)."""
        return self.voigtfit_run(
            payload,
            preset_id=preset_id,
            z_sys=z_sys,
            resolving_power=resolving_power,
            snr=snr,
            run_lm_fit=run_lm_fit,
            **kwargs,
        )

    def thor_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Check Dual-Engine THOR Voronoi MCRT availability (`GET /api/toolkits/thor/status`)."""
        return self.toolkit_status("thor", refresh=refresh)

    def thor_run(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Run Dual-Engine THOR Voronoi Monte Carlo radiative transfer (`POST /api/toolkits/thor/run`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self.toolkit_run("thor", body)

    def run_thor(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        """Alias for :meth:`thor_run`."""
        return self.thor_run(payload, **kwargs)

    # ── Phase A/B/C: Backends, HPC Cluster, Orchestrator & Upstream Status ────

    def backends_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query local Python/native backend availability and execution modes (`GET /api/backends/status`)."""
        if not isinstance(refresh, bool):
            raise ValueError(f"refresh must be a bool, got {refresh!r}")
        query = {"refresh": "true"} if refresh else None
        return self._request_json("GET", "/api/backends/status", query=query)

    def cluster_status(self) -> dict[str, Any]:
        """Query local host & Slurm HPC cluster status (`GET /api/cluster/status`)."""
        return self._request_json("GET", "/api/cluster/status")

    def orchestrator_templates(self) -> dict[str, Any]:
        """List curated multi-step Agent Orchestrator DAG templates (`GET /api/orchestrator/templates`)."""
        return self._request_json("GET", "/api/orchestrator/templates")

    def yt_workbench_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Phase B1 native yt Workbench environment status (`GET /api/yt-workbench/status`)."""
        query = {"refresh": 1} if refresh else None
        return self._request_json("GET", "/api/yt-workbench/status", query=query)

    def upstream_spec_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Phase B2 upstream absorption spectroscopy pipeline status (`GET /api/upstream-spec/status`)."""
        query = {"refresh": "true"} if refresh else None
        return self._request_json("GET", "/api/upstream-spec/status", query=query)

    def upstream_rt_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Phase B3 upstream radiative-transfer pipeline status (`GET /api/upstream-rt/status`)."""
        query = {"refresh": "true"} if refresh else None
        return self._request_json("GET", "/api/upstream-rt/status", query=query)

    def upstream_dynamics_status(self, *, refresh: bool = False) -> dict[str, Any]:
        """Query Phase B4 upstream galactic dynamics pipeline status (`GET /api/upstream-dynamics/status`)."""
        query = {"refresh": "true"} if refresh else None
        return self._request_json("GET", "/api/upstream-dynamics/status", query=query)

    def upstream_sed_status(self) -> dict[str, Any]:
        """Query Phase B5 upstream panchromatic SED pipeline status (`GET /api/upstream-sed/status`)."""
        return self._request_json("GET", "/api/upstream-sed/status")

    # ── Managed uv Environments, Real-Tool Labs & FITS/Spectrum Exports ─────

    def envs_status(self, *, sizes: bool = False) -> dict[str, Any]:
        """Inspect managed uv Python environments and installed packages (`GET /api/envs`)."""
        query = {"sizes": 1} if sizes else None
        return self._request_json("GET", "/api/envs", query=query)

    def envs_action(self, group: str, action: str) -> dict[str, Any]:
        """Install, update, repair, or remove a managed uv environment (`POST /api/envs/{group}/{action}`)."""
        slug = validate_toolkit_id(group)
        if action not in ("install", "update", "repair", "remove"):
            raise ValueError(
                f"Invalid envs action {action!r}: expected one of 'install', 'update', 'repair', 'remove'"
            )
        return self._request_json("POST", f"/api/envs/{urllib.parse.quote(slug, safe='')}/{action}", {})

    def cancel_envs_op(self, op_id: str) -> dict[str, Any]:
        """Cancel a running managed environment operation (`POST /api/envs/ops/{op_id}/cancel`)."""
        safe_id = _validate_safe_id(op_id, "op_id")
        return self._request_json("POST", f"/api/envs/ops/{urllib.parse.quote(safe_id, safe='')}/cancel", {})

    def labs_list(self, toolkit: str | None = None) -> dict[str, Any]:
        """List all manifest-backed real-tool labs (`GET /api/labs`) or inspect one (`GET /api/labs/{toolkit}`)."""
        if toolkit is not None:
            slug = validate_toolkit_id(toolkit)
            return self._request_json("GET", f"/api/labs/{urllib.parse.quote(slug, safe='')}")
        return self._request_json("GET", "/api/labs")

    def lab_run(
        self,
        toolkit: str,
        action: str,
        *,
        session_id: str | None = None,
        inputs: Mapping[str, str] | None = None,
        options: Mapping[str, Any] | None = None,
        timeout_s: int | None = None,
        target: str | None = None,
    ) -> dict[str, Any]:
        """Run a manifest-backed real upstream toolkit action (`POST /api/labs/run`)."""
        body: dict[str, Any] = {
            "toolkit": validate_toolkit_id(toolkit),
            "action": validate_toolkit_id(action),
        }
        if session_id is not None:
            body["session_id"] = session_id
        if inputs is not None:
            body["inputs"] = dict(inputs)
        if options is not None:
            body["options"] = dict(options)
        if timeout_s is not None:
            body["timeout_s"] = _validate_positive_int(timeout_s, "timeout_s")
        if target is not None:
            body["target"] = target
        return self._request_json("POST", "/api/labs/run", body)

    def lab_jobs(self, job_id: str | None = None) -> dict[str, Any]:
        """List recent real-tool lab jobs (`GET /api/labs/jobs`) or inspect one (`GET /api/labs/jobs/{job_id}`)."""
        if job_id is not None:
            safe_id = _validate_safe_id(job_id, "job_id")
            if not safe_id.startswith("lab-"):
                raise ValueError(f"Invalid lab job_id {job_id!r}: must start with 'lab-'")
            return self._request_json("GET", f"/api/labs/jobs/{urllib.parse.quote(safe_id, safe='')}")
        return self._request_json("GET", "/api/labs/jobs")

    def cancel_lab_job(self, job_id: str) -> dict[str, Any]:
        """Cancel a queued or running real-tool lab job (`POST /api/labs/jobs/{job_id}/cancel`)."""
        safe_id = _validate_safe_id(job_id, "job_id")
        if not safe_id.startswith("lab-"):
            raise ValueError(f"Invalid lab job_id {job_id!r}: must start with 'lab-'")
        return self._request_json("POST", f"/api/labs/jobs/{urllib.parse.quote(safe_id, safe='')}/cancel", {})

    def export_fits_2d(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> bytes:
        """Render or wrap a 2D projected gas/ion/X-ray image as FITS 4.0 WCS (`POST /api/export/fits-2d`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self._request_bytes("POST", "/api/export/fits-2d", body, accept="application/fits")

    def export_fits_cube(
        self,
        payload: dict[str, Any] | None = None,
        **kwargs: Any,
    ) -> bytes:
        """Voxelize a 3D physical datacube and export as FITS 4.0 WCS (`POST /api/export/fits-cube`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        return self._request_bytes("POST", "/api/export/fits-cube", body, accept="application/fits")

    def export_spectrum(
        self,
        payload: dict[str, Any] | None = None,
        *,
        fmt: str | None = None,
        **kwargs: Any,
    ) -> bytes:
        """Export a 1D absorption spectrum as FITS or ASCII bytes (`POST /api/spectrum/export`)."""
        body: dict[str, Any] = dict(payload) if payload is not None else {}
        body.update(kwargs)
        if fmt is not None and "format" not in body:
            body["format"] = fmt
        raw_fmt = body.get("format")
        if raw_fmt is not None:
            if not isinstance(raw_fmt, str) or raw_fmt.strip().lower() not in ("fits", "ascii"):
                raise ValueError(f"Unsupported spectrum export format {raw_fmt!r}: expected 'fits' or 'ascii'")
            norm_fmt = raw_fmt.strip().lower()
            body["format"] = norm_fmt
        else:
            norm_fmt = "fits"
        accept = "text/plain" if norm_fmt == "ascii" else "application/fits"
        return self._request_bytes("POST", "/api/spectrum/export", body, accept=accept)

    # ── Wave 102C: Astro-3DGS Splats Benchmark Summary ───────────────────────

    def splats_benchmark_summary(self) -> dict[str, Any]:
        """Query training-free Astro-3DGS (`CGSSPLT1`) benchmark metadata and indexed packfile summary (`GET /api/splats/benchmark-summary`)."""
        return self._request_json("GET", "/api/splats/benchmark-summary")

    # ── Dynamic `tng50-viz/2` Local-HDF5 Volume Server ────────────────────────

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
    ) -> dict[str, Any]:
        """Fetch the live `tng50-viz/2` volume manifest (`GET /api/local-viz/manifest_v2.json`)."""
        query: dict[str, Any] = {}
        if n is not None:
            query["n"] = _validate_int(n, "n", min_val=16, max_val=256)
        if object_id is not None:
            query["object_id"] = object_id
        if scale is not None:
            query["scale"] = scale
        if suite is not None:
            query["suite"] = suite
        if box_size is not None:
            query["box_size"] = _validate_finite_float(box_size, "box_size", min_val=0.0, exclusive_min=True)
        if stretch is not None:
            query["stretch"] = stretch
        if model is not None:
            query["model"] = model
        return self._request_json("GET", "/api/local-viz/manifest_v2.json", query=query or None)

    def local_viz_luts(self) -> dict[str, Any]:
        """Fetch the `tng50-viz/2` transfer-function LUTs (`GET /api/local-viz/luts/luts.json`)."""
        return self._request_json("GET", "/api/local-viz/luts/luts.json")

    def local_viz_emissivity_meta(self) -> dict[str, Any]:
        """Fetch CLOUDY emissivity cube metadata (`GET /api/local-viz/cloudy_emissivity_meta.json`)."""
        return self._request_json("GET", "/api/local-viz/cloudy_emissivity_meta.json")
