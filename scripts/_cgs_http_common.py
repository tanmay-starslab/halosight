"""Shared HTTP security, validation, retry, and strict JSON helpers for HaloSight scripts."""

from __future__ import annotations

import json
import math
import os
import re
import ssl
import urllib.parse
from typing import Any, Mapping, Optional

_TOOLKIT_SLUG_RE = re.compile(r"^[a-z0-9_-]+$")
_TASK_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_TRANSIENT_HTTP_STATUSES = frozenset({429, 502, 503, 504})
_IDEMPOTENT_HTTP_METHODS = frozenset({"GET", "HEAD", "OPTIONS", "PUT", "DELETE"})


def _is_retryable_request(method: str, headers: Optional[Mapping[str, str]] = None) -> bool:
    """Return True if the HTTP method is idempotent or carries a non-empty Idempotency-Key."""
    if method.upper() in _IDEMPOTENT_HTTP_METHODS:
        return True
    if headers:
        for k, v in headers.items():
            if k.lower() == "idempotency-key" and str(v).strip():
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
    """Reject CR/LF characters to prevent HTTP/WebSocket header or request-line injection."""
    if "\r" in value or "\n" in value:
        raise ValueError(f"Invalid {field_name}: CR/LF characters are not allowed")
    return value


def _validate_timeout(value: float, name: str = "timeout") -> float:
    """Validate that a timeout value is a finite positive number (rejecting booleans)."""
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite positive number, got {value!r}")
    val = float(value)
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
    bundle = ca_bundle if ca_bundle is not None else os.environ.get("CGS_CA_BUNDLE")
    if bundle:
        return ssl.create_default_context(cafile=os.fspath(bundle))
    return None


def _json_dumps_strict(obj: Any, **kwargs: Any) -> str:
    """Serialize to strict RFC-8259 JSON, rejecting NaN/Infinity."""
    return json.dumps(obj, allow_nan=False, **kwargs)


def validate_base_url(raw_url: str) -> str:
    """Validate that a CGS URL uses http:// or https:// with a non-empty host."""
    cleaned = raw_url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(
            f"Invalid CGS_URL '{raw_url}': only http:// and https:// URLs with a host are allowed"
        )
    return cleaned.rstrip("/")
