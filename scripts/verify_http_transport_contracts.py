#!/usr/bin/env python3
"""Pure-stdlib HTTP compression, cache-header, and CORS transport contract verifier.

Verifies anti-lag HTTP transport contracts for remote/SSH HaloSight deployments:
  1. ``GET /`` returns ``200 OK`` HTML with ``no-cache`` / revalidation
     ``Cache-Control`` headers so clients never receive a stale ``index.html``.
  2. Hashed Vite assets (``/assets/*.js``, ``/assets/*.css`` parsed from
     ``index.html``) return ``200 OK``, valid ``gzip`` compression when
     ``Accept-Encoding: gzip`` is sent, and immutable long-lived
     ``Cache-Control`` headers.
  3. Core JSON API endpoints (``/api/health``, ``/api/backends/status``,
     ``/api/envs``) return ``200 OK``, valid ``gzip`` encoding when requested,
     valid JSON payloads, and ``x-cgs-cache`` (``MISS``/``HIT``) +
     ``?refresh=true`` cache bypass on ``/api/backends/status``.
  4. CORS ``Access-Control-Expose-Headers`` includes ``x-cgs-cache``, ``etag``,
     and ``cache-control``.

Usage:
  python3 scripts/verify_http_transport_contracts.py --url http://127.0.0.1:8790
  python3 scripts/verify_http_transport_contracts.py --url http://127.0.0.1:8790 --json

Exit codes:
  0  All transport contract checks passed.
  1  One or more transport contract checks failed.
  2  Invalid CLI arguments or configuration.
"""

from __future__ import annotations

import argparse
import dataclasses
import gzip
import html.parser
import http.client
import io
import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

DEFAULT_SERVER_URL = "http://127.0.0.1:8790"
DEFAULT_TIMEOUT_SECONDS = 10.0
DEFAULT_ORIGIN = "http://localhost:5173"
MIN_IMMUTABLE_MAX_AGE_SECONDS = 86400
MAX_RESPONSE_BYTES = 16 * 1024 * 1024  # 16 MiB safety cap
MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024  # 64 MiB gzip-bomb cap
_SENSITIVE_QUERY_KEYS = frozenset(
    {"token", "auth", "auth_token", "live_token", "api_key", "apikey", "key", "secret", "password"}
)
_SECRET_TOKEN_RE = re.compile(r"(?i)(Bearer\s+)[^\s\"',;]+|(\bhf_[A-Za-z0-9]{8,})")
_URL_IN_TEXT_RE = re.compile(r"(?:https?|wss?)://[^\s\"'<>]+")


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token!r}")


def _validate_no_ctl(value: str, field_name: str) -> str:
    if not isinstance(value, str):
        raise ValueError(f"Invalid {field_name}: expected a string")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
        raise ValueError(f"Invalid {field_name}: control characters are not allowed")
    return value


def _validate_timeout(timeout: float) -> float:
    if isinstance(timeout, bool):
        raise ValueError(f"--timeout must be a finite positive number, got {timeout!r}")
    try:
        val = float(timeout)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"--timeout must be a finite positive number, got {timeout!r}") from exc
    if not math.isfinite(val) or val <= 0.0:
        raise ValueError(f"--timeout must be a finite positive number, got {timeout!r}")
    return val


def _redact_url(url: str) -> str:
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
        query = urllib.parse.urlencode(
            [(k, "***" if k.lower() in _SENSITIVE_QUERY_KEYS else v) for k, v in pairs]
        )
    return urllib.parse.urlunsplit((parsed.scheme, netloc, parsed.path, query, ""))


def _redact_secrets(text: str) -> str:
    out = _URL_IN_TEXT_RE.sub(lambda m: _redact_url(m.group(0)), text)
    return _SECRET_TOKEN_RE.sub(lambda m: f"{m.group(1)}***" if m.group(1) else "hf_***", out)


def _validate_http_url(url: str, *, allow_query: bool = True, label: str = "HTTP(S) URL") -> str:
    if not isinstance(url, str):
        raise ValueError(f"Invalid {label}: expected a string")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        raise ValueError(f"Invalid {label}: control characters are not allowed")
    cleaned = url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc or not parsed.hostname:
        raise ValueError(f"Invalid {label}: {_redact_url(cleaned)!r}")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError(f"Invalid {label}: embedded credentials are not allowed")
    if "\\" in parsed.netloc:
        raise ValueError(f"Invalid {label}: backslash is not allowed in host authority")
    if parsed.fragment or (not allow_query and parsed.query):
        raise ValueError(f"Invalid {label}: query strings and fragments are not allowed")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"Invalid port in {label}: {exc}") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError(f"Invalid port {port} in {label}: must be in 1..=65535")
    return cleaned


def _origin_tuple(url: str) -> Tuple[str, str, int]:
    parsed = urllib.parse.urlsplit(url)
    scheme = parsed.scheme.lower()
    port = parsed.port if parsed.port is not None else (443 if scheme == "https" else 80)
    return (scheme, (parsed.hostname or "").lower(), port)


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Redirect handler that permits only validated http(s) targets and strips auth cross-origin."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        try:
            safe_url = _validate_http_url(newurl, allow_query=True, label="redirect URL")
        except ValueError:
            fp.close()
            raise
        redirected = super().redirect_request(req, fp, code, msg, headers, safe_url)
        if redirected is not None and _origin_tuple(req.full_url) != _origin_tuple(safe_url):
            for hdr_name in list(redirected.headers.keys()):
                if hdr_name.lower() in {"authorization", "cookie", "x-tng-api-key", "x-api-key", "api-key"}:
                    del redirected.headers[hdr_name]
        return redirected

REQUIRED_CORS_EXPOSE_HEADERS: Tuple[str, ...] = (
    "x-cgs-cache",
    "etag",
    "cache-control",
)
CORE_JSON_ENDPOINTS: Tuple[str, ...] = (
    "/api/health",
    "/api/backends/status",
    "/api/envs",
)

_HTML_MARKER_RE = re.compile(r"<!doctype\s+html|<html\b", re.IGNORECASE)
_ASSET_PATH_RE = re.compile(r"^/assets/[^/?#]+\.(?:js|css)$", re.IGNORECASE)


@dataclasses.dataclass(frozen=True)
class HttpResponse:
    """Raw HTTP response captured without transparent gzip decoding."""

    url: str
    status: Optional[int]
    headers: Dict[str, str]
    raw_body: bytes
    elapsed_ms: float
    error: Optional[str] = None


@dataclasses.dataclass(frozen=True)
class CheckResult:
    """Structured outcome for a single HTTP transport contract check."""

    name: str
    endpoint: str
    passed: bool
    status_code: Optional[int]
    elapsed_ms: float
    wire_bytes: int
    decoded_bytes: int
    compression_ratio: Optional[float]
    content_encoding: str
    cache_control: str
    details: Dict[str, Any] = dataclasses.field(default_factory=dict)
    errors: List[str] = dataclasses.field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return dataclasses.asdict(self)


@dataclasses.dataclass(frozen=True)
class VerificationReport:
    """Aggregate report across all HTTP transport contract checks."""

    base_url: str
    passed: bool
    total_checks: int
    passed_checks: int
    failed_checks: int
    checks: List[CheckResult]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "base_url": self.base_url,
            "passed": self.passed,
            "total_checks": self.total_checks,
            "passed_checks": self.passed_checks,
            "failed_checks": self.failed_checks,
            "checks": [check.to_dict() for check in self.checks],
        }


class _ViteAssetParser(html.parser.HTMLParser):
    """HTML parser extracting Vite /assets/*.js and /assets/*.css references."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.assets: List[str] = []
        self._seen: Set[str] = set()

    def handle_starttag(
        self,
        tag: str,
        attrs: List[Tuple[str, Optional[str]]],
    ) -> None:
        tag_lower = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        candidate: Optional[str] = None
        if tag_lower == "script":
            candidate = attr_map.get("src")
        elif tag_lower == "link":
            candidate = attr_map.get("href")
        if not candidate:
            return
        normalized = _normalize_vite_asset_ref(candidate)
        if normalized and normalized not in self._seen:
            self._seen.add(normalized)
            self.assets.append(normalized)


def _normalize_vite_asset_ref(ref: str) -> Optional[str]:
    """Resolve relative/absolute asset references to a canonical /assets/... path."""
    cleaned = ref.strip()
    if not cleaned or "\\" in cleaned or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in cleaned):
        return None
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme or parsed.netloc:
        return None
    resolved = urllib.parse.urljoin("http://local.invalid/", parsed.path)
    path = urllib.parse.urlsplit(resolved).path
    if _ASSET_PATH_RE.match(path):
        return path
    return None


def extract_vite_assets(html_text: str) -> List[str]:
    """Parse ``index.html`` and return deduplicated ``/assets/*.js`` and ``*.css`` paths."""
    parser = _ViteAssetParser()
    parser.feed(html_text)
    parser.close()
    return parser.assets


def normalize_base_url(url: str) -> str:
    """Validate and normalize a base HTTP(S) URL."""
    return _validate_http_url(url, allow_query=False, label="HTTP(S) base URL").rstrip("/")


def parse_header_tokens(header_value: str) -> Set[str]:
    """Parse a comma-separated HTTP header value into lowercased tokens."""
    if not header_value:
        return set()
    return {
        token.strip().lower()
        for token in header_value.split(",")
        if token.strip()
    }


def parse_cache_control(header_value: str) -> Dict[str, Optional[str]]:
    """Parse an RFC 9111 Cache-Control header into lowercased directives."""
    directives: Dict[str, Optional[str]] = {}
    if not header_value:
        return directives
    for raw_part in header_value.split(","):
        part = raw_part.strip()
        if not part:
            continue
        if "=" in part:
            key, val = part.split("=", 1)
            directives[key.strip().lower()] = val.strip().strip('"')
        else:
            directives[part.lower()] = None
    return directives


def has_revalidation_cache_control(cache_control: str) -> bool:
    """Return True if Cache-Control requires revalidation (no stale index.html)."""
    directives = parse_cache_control(cache_control)
    if not directives:
        return False
    if "immutable" in directives:
        return False
    if "no-cache" in directives or "no-store" in directives:
        return True
    max_age_raw = directives.get("max-age")
    if max_age_raw is not None:
        try:
            max_age = int(max_age_raw)
        except ValueError:
            return False
        if max_age == 0 and "must-revalidate" in directives:
            return True
    return False


def has_immutable_long_lived_cache_control(
    cache_control: str,
    min_max_age: int = MIN_IMMUTABLE_MAX_AGE_SECONDS,
) -> Tuple[bool, Optional[int]]:
    """Verify Cache-Control includes ``immutable`` and a long-lived ``max-age``."""
    directives = parse_cache_control(cache_control)
    if not directives:
        return False, None
    if "no-cache" in directives or "no-store" in directives:
        return False, None
    if "immutable" not in directives:
        return False, None
    max_age_raw = directives.get("max-age")
    if max_age_raw is None:
        return False, None
    try:
        max_age = int(max_age_raw)
    except ValueError:
        return False, None
    return max_age >= min_max_age, max_age


def check_cors_expose_headers(
    expose_header_value: str,
    required: Sequence[str] = REQUIRED_CORS_EXPOSE_HEADERS,
) -> Tuple[bool, List[str]]:
    """Verify required headers are present in Access-Control-Expose-Headers."""
    tokens = parse_header_tokens(expose_header_value)
    if "*" in tokens:
        return True, []
    missing = [hdr.lower() for hdr in required if hdr.lower() not in tokens]
    return len(missing) == 0, missing


def decompress_if_gzip(
    raw_body: bytes,
    content_encoding: str,
    *,
    max_bytes: int = MAX_DECOMPRESSED_BYTES,
) -> Tuple[bytes, bool, Optional[str]]:
    """Decompress gzip body when Content-Encoding advertises gzip (bounded against bombs)."""
    encodings = parse_header_tokens(content_encoding)
    if "gzip" not in encodings:
        return raw_body, False, None
    try:
        with gzip.GzipFile(fileobj=io.BytesIO(raw_body)) as gz:
            data = gz.read(max_bytes + 1)
        if len(data) > max_bytes:
            return raw_body, True, f"gzip decompression exceeded {max_bytes} byte safety limit"
        return data, True, None
    except (OSError, EOFError, zlib.error) as exc:
        return raw_body, True, f"gzip decompression failed: {exc}"


def _compression_ratio(wire_bytes: int, decoded_bytes: int) -> Optional[float]:
    if wire_bytes <= 0:
        return None
    return round(decoded_bytes / wire_bytes, 3)


def _extract_lowercased_headers(headers_obj: Any) -> Dict[str, str]:
    merged: Dict[str, List[str]] = {}
    if headers_obj is None:
        return {}
    for key, value in headers_obj.items():
        k = key.lower()
        merged.setdefault(k, []).append(value)
    return {k: ", ".join(vals) for k, vals in merged.items()}


def http_get(
    base_url: str,
    path: str,
    *,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    max_bytes: int = MAX_RESPONSE_BYTES,
) -> HttpResponse:
    """Perform a raw HTTP GET request without transparent gzip decoding."""
    safe_base = normalize_base_url(base_url)
    _validate_no_ctl(path, "request path")
    if not path.startswith("/") or path.startswith("//") or "\\" in path:
        raise ValueError(f"Invalid request path: {path!r}")
    timeout_s = _validate_timeout(timeout)
    if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes <= 0:
        raise ValueError(f"max_bytes must be a positive integer, got {max_bytes!r}")
    url = f"{safe_base}{path}"
    safe_url = _redact_url(url)
    req_headers: Dict[str, str] = {}
    if headers:
        for hk, hv in headers.items():
            req_headers[_validate_no_ctl(hk, "header name")] = _validate_no_ctl(hv, "header value")
    request = urllib.request.Request(url, headers=req_headers, method="GET")
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    redirect_handler = _SafeRedirectHandler()
    opener = (
        urllib.request.build_opener(urllib.request.ProxyHandler({}), redirect_handler)
        if host in {"127.0.0.1", "localhost", "::1"}
        else urllib.request.build_opener(redirect_handler)
    )
    t0 = time.perf_counter()
    try:
        with opener.open(request, timeout=timeout_s) as resp:
            raw_body = resp.read(max_bytes + 1)
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            resp_headers = _extract_lowercased_headers(resp.headers)
            if len(raw_body) > max_bytes:
                return HttpResponse(
                    url=safe_url,
                    status=resp.status,
                    headers=resp_headers,
                    raw_body=raw_body[:max_bytes],
                    elapsed_ms=elapsed_ms,
                    error=f"Response exceeded {max_bytes} byte safety limit",
                )
            return HttpResponse(
                url=safe_url,
                status=resp.status,
                headers=resp_headers,
                raw_body=raw_body,
                elapsed_ms=elapsed_ms,
            )
    except urllib.error.HTTPError as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        try:
            body = exc.read(max_bytes)
        except (OSError, http.client.HTTPException):
            body = b""
        finally:
            exc.close()
        return HttpResponse(
            url=safe_url,
            status=exc.code,
            headers=_extract_lowercased_headers(exc.headers),
            raw_body=body,
            elapsed_ms=elapsed_ms,
            error=_redact_secrets(f"HTTP {exc.code}: {exc.reason}"),
        )
    except http.client.IncompleteRead as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        partial = (exc.partial or b"")[:max_bytes]
        return HttpResponse(
            url=safe_url,
            status=None,
            headers={},
            raw_body=partial,
            elapsed_ms=elapsed_ms,
            error=_redact_secrets(f"Incomplete HTTP response: {exc}"),
        )
    except (
        urllib.error.URLError,
        http.client.HTTPException,
        TimeoutError,
        OSError,
        ValueError,
    ) as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return HttpResponse(
            url=safe_url,
            status=None,
            headers={},
            raw_body=b"",
            elapsed_ms=elapsed_ms,
            error=_redact_secrets(str(exc)),
        )


def _request_headers(origin: str) -> Dict[str, str]:
    return {
        "Accept-Encoding": "gzip",
        "Origin": origin,
    }


def verify_index_html(
    base_url: str,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    origin: str = DEFAULT_ORIGIN,
) -> Tuple[CheckResult, List[str]]:
    """Verify ``GET /`` HTML, revalidation Cache-Control, CORS, and discover assets."""
    resp = http_get(base_url, "/", headers=_request_headers(origin), timeout=timeout)
    errors: List[str] = []
    content_encoding = resp.headers.get("content-encoding", "")
    cache_control = resp.headers.get("cache-control", "")
    content_type = resp.headers.get("content-type", "")
    expose_headers = resp.headers.get("access-control-expose-headers", "")

    if resp.error:
        errors.append(resp.error)
    if resp.status != 200:
        errors.append(f"Expected status 200, got {resp.status}")

    decoded_body, is_gzip, gzip_err = decompress_if_gzip(resp.raw_body, content_encoding)
    if gzip_err:
        errors.append(gzip_err)

    if "text/html" not in content_type.lower():
        errors.append(f"Expected text/html Content-Type, got {content_type!r}")

    html_text = decoded_body.decode("utf-8", errors="replace")
    if not _HTML_MARKER_RE.search(html_text):
        errors.append("Response body does not appear to be valid HTML")

    if not has_revalidation_cache_control(cache_control):
        errors.append(
            f"Expected no-cache/revalidation Cache-Control on /, got {cache_control!r}"
        )

    cors_ok, missing_cors = check_cors_expose_headers(expose_headers)
    if not cors_ok:
        errors.append(
            f"Access-Control-Expose-Headers missing required tokens: {missing_cors}"
        )

    assets = extract_vite_assets(html_text)
    js_assets = [a for a in assets if a.lower().endswith(".js")]
    css_assets = [a for a in assets if a.lower().endswith(".css")]
    if not js_assets:
        errors.append("No hashed /assets/*.js bundles discovered in index.html")
    if not css_assets:
        errors.append("No hashed /assets/*.css stylesheets discovered in index.html")

    result = CheckResult(
        name="index_html_revalidation",
        endpoint="/",
        passed=len(errors) == 0,
        status_code=resp.status,
        elapsed_ms=resp.elapsed_ms,
        wire_bytes=len(resp.raw_body),
        decoded_bytes=len(decoded_body),
        compression_ratio=_compression_ratio(len(resp.raw_body), len(decoded_body)),
        content_encoding=content_encoding,
        cache_control=cache_control,
        details={
            "content_type": content_type,
            "gzip_encoded": is_gzip,
            "discovered_js_assets": len(js_assets),
            "discovered_css_assets": len(css_assets),
            "assets": assets,
            "missing_cors_expose_headers": missing_cors,
        },
        errors=errors,
    )
    return result, assets


def verify_vite_asset(
    base_url: str,
    asset_path: str,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    origin: str = DEFAULT_ORIGIN,
    min_max_age: int = MIN_IMMUTABLE_MAX_AGE_SECONDS,
) -> CheckResult:
    """Verify a hashed Vite asset for 200 OK, gzip encoding, and immutable caching."""
    resp = http_get(
        base_url,
        asset_path,
        headers=_request_headers(origin),
        timeout=timeout,
    )
    errors: List[str] = []
    content_encoding = resp.headers.get("content-encoding", "")
    cache_control = resp.headers.get("cache-control", "")
    content_type = resp.headers.get("content-type", "")

    if resp.error:
        errors.append(resp.error)
    if resp.status != 200:
        errors.append(f"Expected status 200, got {resp.status}")

    decoded_body, is_gzip, gzip_err = decompress_if_gzip(resp.raw_body, content_encoding)
    if not is_gzip:
        errors.append(
            f"Expected Content-Encoding: gzip when Accept-Encoding: gzip sent, got {content_encoding!r}"
        )
    if gzip_err:
        errors.append(gzip_err)
    if len(decoded_body) == 0:
        errors.append("Asset decoded body is empty")

    if asset_path.lower().endswith(".js"):
        if "javascript" not in content_type.lower():
            errors.append(f"Expected JavaScript Content-Type, got {content_type!r}")
    elif asset_path.lower().endswith(".css"):
        if "text/css" not in content_type.lower():
            errors.append(f"Expected text/css Content-Type, got {content_type!r}")

    immutable_ok, max_age = has_immutable_long_lived_cache_control(
        cache_control,
        min_max_age=min_max_age,
    )
    if not immutable_ok:
        errors.append(
            f"Expected immutable long-lived Cache-Control (max-age>={min_max_age}), "
            f"got {cache_control!r}"
        )

    return CheckResult(
        name=f"vite_asset:{asset_path}",
        endpoint=asset_path,
        passed=len(errors) == 0,
        status_code=resp.status,
        elapsed_ms=resp.elapsed_ms,
        wire_bytes=len(resp.raw_body),
        decoded_bytes=len(decoded_body),
        compression_ratio=_compression_ratio(len(resp.raw_body), len(decoded_body)),
        content_encoding=content_encoding,
        cache_control=cache_control,
        details={
            "content_type": content_type,
            "gzip_encoded": is_gzip,
            "max_age_seconds": max_age,
        },
        errors=errors,
    )


def verify_json_api_endpoint(
    base_url: str,
    endpoint: str,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    origin: str = DEFAULT_ORIGIN,
) -> CheckResult:
    """Verify a core JSON API endpoint for 200 OK, gzip encoding, JSON, and CORS."""
    resp = http_get(
        base_url,
        endpoint,
        headers=_request_headers(origin),
        timeout=timeout,
    )
    errors: List[str] = []
    content_encoding = resp.headers.get("content-encoding", "")
    cache_control = resp.headers.get("cache-control", "")
    content_type = resp.headers.get("content-type", "")
    expose_headers = resp.headers.get("access-control-expose-headers", "")

    if resp.error:
        errors.append(resp.error)
    if resp.status != 200:
        errors.append(f"Expected status 200, got {resp.status}")

    if "application/json" not in content_type.lower():
        errors.append(f"Expected application/json Content-Type, got {content_type!r}")

    decoded_body, is_gzip, gzip_err = decompress_if_gzip(resp.raw_body, content_encoding)
    if not is_gzip:
        errors.append(
            f"Expected Content-Encoding: gzip when Accept-Encoding: gzip sent, got {content_encoding!r}"
        )
    if gzip_err:
        errors.append(gzip_err)

    json_type: Optional[str] = None
    try:
        parsed = json.loads(
            decoded_body.decode("utf-8"),
            parse_constant=_reject_json_constant,
        )
        json_type = type(parsed).__name__
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        errors.append(f"Invalid JSON payload: {exc}")

    cors_ok, missing_cors = check_cors_expose_headers(expose_headers)
    if not cors_ok:
        errors.append(
            f"Access-Control-Expose-Headers missing required tokens: {missing_cors}"
        )

    return CheckResult(
        name=f"json_api:{endpoint}",
        endpoint=endpoint,
        passed=len(errors) == 0,
        status_code=resp.status,
        elapsed_ms=resp.elapsed_ms,
        wire_bytes=len(resp.raw_body),
        decoded_bytes=len(decoded_body),
        compression_ratio=_compression_ratio(len(resp.raw_body), len(decoded_body)),
        content_encoding=content_encoding,
        cache_control=cache_control,
        details={
            "content_type": content_type,
            "gzip_encoded": is_gzip,
            "json_type": json_type,
            "x_cgs_cache": resp.headers.get("x-cgs-cache", ""),
            "missing_cors_expose_headers": missing_cors,
        },
        errors=errors,
    )


def verify_backends_status_cache_lifecycle(
    base_url: str,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    origin: str = DEFAULT_ORIGIN,
) -> CheckResult:
    """Verify ``/api/backends/status`` ``x-cgs-cache`` MISS/HIT and ``?refresh=true`` bypass."""
    steps = (
        ("prime_refresh", "/api/backends/status?refresh=true", "MISS"),
        ("cached_hit", "/api/backends/status", "HIT"),
        ("bypass_refresh", "/api/backends/status?refresh=true", "MISS"),
    )
    errors: List[str] = []
    step_details: List[Dict[str, Any]] = []
    total_elapsed = 0.0
    last_status: Optional[int] = None
    last_wire = 0
    last_decoded = 0
    last_encoding = ""
    last_cache_control = ""

    for step_name, path, expected_cache in steps:
        resp = http_get(
            base_url,
            path,
            headers=_request_headers(origin),
            timeout=timeout,
        )
        total_elapsed += resp.elapsed_ms
        last_status = resp.status
        last_wire = len(resp.raw_body)
        last_encoding = resp.headers.get("content-encoding", "")
        last_cache_control = resp.headers.get("cache-control", "")
        actual_cache = resp.headers.get("x-cgs-cache", "").strip().upper()
        expose_headers = resp.headers.get("access-control-expose-headers", "")

        decoded_body, is_gzip, gzip_err = decompress_if_gzip(
            resp.raw_body,
            last_encoding,
        )
        last_decoded = len(decoded_body)

        if resp.error:
            errors.append(f"{step_name} ({path}): {resp.error}")
        if resp.status != 200:
            errors.append(f"{step_name} ({path}): expected status 200, got {resp.status}")
        if not is_gzip:
            errors.append(
                f"{step_name} ({path}): expected gzip encoding, got {last_encoding!r}"
            )
        if gzip_err:
            errors.append(f"{step_name} ({path}): {gzip_err}")
        if actual_cache != expected_cache:
            errors.append(
                f"{step_name} ({path}): expected x-cgs-cache={expected_cache!r}, "
                f"got {actual_cache!r}"
            )
        cors_ok, missing_cors = check_cors_expose_headers(expose_headers)
        if not cors_ok:
            errors.append(
                f"{step_name} ({path}): Access-Control-Expose-Headers missing {missing_cors}"
            )

        step_details.append(
            {
                "step": step_name,
                "path": path,
                "status": resp.status,
                "expected_x_cgs_cache": expected_cache,
                "actual_x_cgs_cache": actual_cache,
                "elapsed_ms": resp.elapsed_ms,
                "wire_bytes": len(resp.raw_body),
                "decoded_bytes": len(decoded_body),
                "compression_ratio": _compression_ratio(
                    len(resp.raw_body),
                    len(decoded_body),
                ),
            }
        )

    return CheckResult(
        name="backends_status_cache_lifecycle",
        endpoint="/api/backends/status",
        passed=len(errors) == 0,
        status_code=last_status,
        elapsed_ms=round(total_elapsed, 2),
        wire_bytes=last_wire,
        decoded_bytes=last_decoded,
        compression_ratio=_compression_ratio(last_wire, last_decoded),
        content_encoding=last_encoding,
        cache_control=last_cache_control,
        details={"steps": step_details},
        errors=errors,
    )


def run_verification(
    base_url: str,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    origin: str = DEFAULT_ORIGIN,
    min_max_age: int = MIN_IMMUTABLE_MAX_AGE_SECONDS,
) -> VerificationReport:
    """Run all HTTP transport & caching contract checks against ``base_url``."""
    normalized_url = normalize_base_url(base_url)
    timeout_s = _validate_timeout(timeout)
    _validate_no_ctl(origin, "origin")
    if isinstance(min_max_age, bool) or not isinstance(min_max_age, int) or min_max_age < 0:
        raise ValueError(f"min_max_age must be a non-negative integer, got {min_max_age!r}")
    checks: List[CheckResult] = []

    index_check, assets = verify_index_html(
        normalized_url,
        timeout=timeout_s,
        origin=origin,
    )
    checks.append(index_check)

    for asset_path in assets:
        checks.append(
            verify_vite_asset(
                normalized_url,
                asset_path,
                timeout=timeout_s,
                origin=origin,
                min_max_age=min_max_age,
            )
        )

    for endpoint in CORE_JSON_ENDPOINTS:
        checks.append(
            verify_json_api_endpoint(
                normalized_url,
                endpoint,
                timeout=timeout_s,
                origin=origin,
            )
        )

    checks.append(
        verify_backends_status_cache_lifecycle(
            normalized_url,
            timeout=timeout_s,
            origin=origin,
        )
    )

    passed_count = sum(1 for c in checks if c.passed)
    failed_count = len(checks) - passed_count
    return VerificationReport(
        base_url=normalized_url,
        passed=failed_count == 0,
        total_checks=len(checks),
        passed_checks=passed_count,
        failed_checks=failed_count,
        checks=checks,
    )


def format_report_text(report: VerificationReport) -> str:
    """Render a concise human-readable summary of contract check results."""
    lines = [
        f"HTTP Transport Contracts: {report.base_url}",
        f"Summary: {report.passed_checks}/{report.total_checks} passed, "
        f"{report.failed_checks} failed",
        "",
    ]
    for check in report.checks:
        status_label = "PASS" if check.passed else "FAIL"
        ratio_str = (
            f"{check.compression_ratio:.2f}x"
            if check.compression_ratio is not None
            else "n/a"
        )
        lines.append(
            f"  [{status_label}] {check.name} "
            f"(status={check.status_code}, {check.wire_bytes}B->{check.decoded_bytes}B, "
            f"ratio={ratio_str}, enc={check.content_encoding or 'none'}, "
            f"cc={check.cache_control or 'none'}, {check.elapsed_ms:.1f}ms)"
        )
        for err in check.errors:
            lines.append(f"         ERROR: {err}")
    return "\n".join(lines)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Verify HaloSight HTTP compression, cache-header, and CORS transport contracts.",
    )
    parser.add_argument(
        "--url",
        "--base-url",
        dest="url",
        default=DEFAULT_SERVER_URL,
        help=f"Target server base URL (default: {DEFAULT_SERVER_URL}).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SECONDS,
        help=f"Per-request timeout in seconds (default: {DEFAULT_TIMEOUT_SECONDS}).",
    )
    parser.add_argument(
        "--origin",
        default=DEFAULT_ORIGIN,
        help=f"Origin header sent on requests to verify CORS (default: {DEFAULT_ORIGIN}).",
    )
    parser.add_argument(
        "--min-max-age",
        type=int,
        default=MIN_IMMUTABLE_MAX_AGE_SECONDS,
        help=(
            "Minimum max-age (seconds) required on immutable Vite assets "
            f"(default: {MIN_IMMUTABLE_MAX_AGE_SECONDS})."
        ),
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit the full verification report as JSON to stdout.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional file path to write the JSON report.",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    try:
        timeout = _validate_timeout(args.timeout)
        _validate_no_ctl(args.origin, "--origin")
        if args.min_max_age < 0:
            raise ValueError("--min-max-age must be non-negative.")
        base_url = normalize_base_url(args.url)
        if args.output is not None and args.output.is_symlink():
            raise ValueError(f"Refusing to write report through symlink: {args.output}")
    except ValueError as exc:
        print(f"Error: {_redact_secrets(str(exc))}", file=sys.stderr)
        return 2

    report = run_verification(
        base_url,
        timeout=timeout,
        origin=args.origin,
        min_max_age=args.min_max_age,
    )
    report_json = json.dumps(report.to_dict(), indent=2, allow_nan=False)

    if args.output is not None:
        try:
            if args.output.is_symlink():
                raise ValueError(f"Refusing to write report through symlink: {args.output}")
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(report_json + "\n", encoding="utf-8")
        except (OSError, ValueError) as exc:
            print(f"Error writing report: {_redact_secrets(str(exc))}", file=sys.stderr)
            return 2

    if args.json:
        print(report_json)
    else:
        print(format_report_text(report))

    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
