"""Shared HTTP security, validation, retry, and strict JSON helpers for HaloSight scripts."""

from __future__ import annotations

import array
import json
import math
import os
import re
import ssl
import struct
import sys
import urllib.parse
from typing import Any, Mapping, Optional

BINARY_MIME = "application/x-cgs-bin"
BINARY_ACCEPT = f"{BINARY_MIME}, application/json;q=0.9"
_BINARY_MAGIC = b"CGSBIN01"
_BINARY_DTYPES = {"f32": ("f", 4), "f64": ("d", 8)}


def _reject_non_finite_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token!r}")


def decode_binary_payload(raw: bytes | bytearray | memoryview) -> Any:
    """Decode a CGSBIN01 response body into plain JSON-compatible Python objects."""
    if not isinstance(raw, (bytes, bytearray, memoryview)):
        raise ValueError("not a CGSBIN01 payload: expected bytes-like input")
    buf = bytes(raw) if isinstance(raw, memoryview) else raw
    if len(buf) < 12 or buf[:8] != _BINARY_MAGIC:
        raise ValueError("not a CGSBIN01 payload")
    (head_len,) = struct.unpack_from("<I", buf, 8)
    start = 12 + head_len
    if start > len(buf):
        raise ValueError("CGSBIN01 header overruns the payload")
    head = json.loads(buf[12:start].decode("utf-8"), parse_constant=_reject_non_finite_json_constant)

    def block(ref: Any) -> list[float | None] | None:
        if not (isinstance(ref, list) and len(ref) == 3 and isinstance(ref[0], str) and ref[0] in _BINARY_DTYPES):
            return None
        _, off, n = ref
        if not all(isinstance(x, int) and not isinstance(x, bool) and x >= 0 for x in (off, n)):
            return None
        code, width = _BINARY_DTYPES[ref[0]]
        lo = start + off
        if lo + n * width > len(buf):
            raise ValueError("CGSBIN01 block overruns the payload")
        vals = array.array(code, buf[lo : lo + n * width])
        if sys.byteorder != "little":
            vals.byteswap()
        return [None if not math.isfinite(v) else v for v in vals]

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

_TOOLKIT_SLUG_RE = re.compile(r"^[a-z0-9_-]+$")
_TASK_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_TRANSIENT_HTTP_STATUSES = frozenset({429, 502, 503, 504})
_IDEMPOTENT_HTTP_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "PUT", "DELETE"})


def _is_retryable_request(method: str, headers: Optional[Mapping[str, str]] = None) -> bool:
    """Return True if the HTTP method is idempotent or carries a non-empty Idempotency-Key."""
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
    """Validate that `toolkit_id` is a safe slug (`[a-z0-9_-]+`) to prevent path traversal."""
    if not isinstance(toolkit_id, str) or not _TOOLKIT_SLUG_RE.fullmatch(toolkit_id):
        raise ValueError(f"Invalid toolkit_id {toolkit_id!r}: must match ^[a-z0-9_-]+$")
    return toolkit_id


def validate_task_id(task_id: Any) -> str:
    """Validate that `task_id` is a safe identifier (`[A-Za-z0-9._-]+`, no `..`)."""
    if (
        not isinstance(task_id, str)
        or not task_id
        or ".." in task_id
        or not _TASK_ID_RE.fullmatch(task_id)
    ):
        raise ValueError(f"Invalid task_id {task_id!r}")
    return task_id


def _validate_no_crlf(value: str, field_name: str = "value") -> str:
    """Reject CR/LF/NUL characters to prevent HTTP/WebSocket header or request-line injection."""
    if not isinstance(value, str):
        raise ValueError(f"Invalid {field_name}: expected a string")
    if "\r" in value or "\n" in value or "\x00" in value:
        raise ValueError(f"Invalid {field_name}: CR/LF characters are not allowed")
    return value


def _validate_timeout(value: float, name: str = "timeout") -> float:
    """Validate that a timeout value is a finite positive number (rejecting booleans)."""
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
    ssl_context: Optional[ssl.SSLContext],
    ca_bundle: str | os.PathLike[str] | None,
) -> Optional[ssl.SSLContext]:
    """Return explicit ssl_context or build one from ca_bundle / CGS_CA_BUNDLE env var."""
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
    """Serialize to strict RFC-8259 JSON, rejecting NaN/Infinity."""
    return json.dumps(obj, allow_nan=False, **kwargs)


def validate_base_url(raw_url: str, *, allow_query: bool = True) -> str:
    """Validate that a CGS URL uses http:// or https:// with a clean host and valid port."""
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


def validate_auth_token(auth_token: Optional[str]) -> Optional[str]:
    """Validate optional Bearer token (rejecting CR/LF injection; empty returns None)."""
    if auth_token is not None and not isinstance(auth_token, str):
        raise ValueError("Invalid CGS_AUTH_TOKEN: expected a string")
    if not auth_token:
        return None
    _validate_no_crlf(auth_token, "CGS_AUTH_TOKEN")
    return auth_token


def _origin_tuple(url: str) -> Optional[tuple[str, str, int]]:
    """Return normalized (scheme, hostname, effective_port) for http(s) URLs, else None."""
    if not isinstance(url, str):
        return None
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        return None
    parsed = urllib.parse.urlparse(url.strip())
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https") or not parsed.hostname or "\\" in parsed.netloc:
        return None
    try:
        port = parsed.port if parsed.port is not None else (443 if scheme == "https" else 80)
    except ValueError:
        return None
    if not (1 <= port <= 65535):
        return None
    return (scheme, parsed.hostname.lower(), port)


def is_same_origin(request_url: str, base_url: str) -> bool:
    """Return True iff request_url shares scheme, hostname, and effective port with base_url."""
    req_origin = _origin_tuple(request_url)
    base_origin = _origin_tuple(base_url)
    return req_origin is not None and req_origin == base_origin


def attach_origin_scoped_auth(context: object, base_url: str, auth_token: str) -> Any:
    """Attach Authorization: Bearer <token> only to requests matching base_url's origin."""
    _validate_no_crlf(auth_token, "CGS_AUTH_TOKEN")
    if not auth_token.strip():
        raise ValueError("Invalid CGS_AUTH_TOKEN: token must not be empty")
    target_origin = _origin_tuple(validate_base_url(base_url))
    if target_origin is None:
        raise ValueError(f"Invalid server URL {base_url!r}")

    def _route_handler(route: object) -> None:
        req = getattr(route, "request")
        req_url = str(getattr(req, "url", ""))
        if _origin_tuple(req_url) == target_origin:
            headers = dict(getattr(req, "headers", {}) or {})
            if not any(k.lower() == "authorization" for k in headers):
                headers["Authorization"] = f"Bearer {auth_token}"
            getattr(route, "continue_")(headers=headers)
        else:
            getattr(route, "continue_")()

    getattr(context, "route")("**/*", _route_handler)
    return _route_handler
