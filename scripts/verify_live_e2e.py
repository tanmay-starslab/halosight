#!/usr/bin/env python3
"""Wave-80C Pure-Stdlib Live E2E API and UI Smoke Verifier for HaloSight.

Verifies a running HaloSight server's core HTTP APIs and portal UI assets
using only the Python standard library and emits a structured JSON pass/fail
report.

Checked endpoints (14):
  - /api/health
  - /
  - /portals/unified3d/index.html   (verifies standalone unifiedTooltip module import)
  - /portals/cgm/js/unifiedTooltip.js (verifies single unified tooltip module served)
  - /api/backends/status
  - /api/cluster/status
  - /api/orchestrator/templates
  - /api/yt-workbench/status
  - /api/upstream-spec/status
  - /api/upstream-rt/status
  - /api/upstream-dynamics/status
  - /api/upstream-sed/status
  - /api/workers
  - /api/terminal/sessions

Usage:
  python3 scripts/verify_live_e2e.py --url http://127.0.0.1:8790

Exit codes:
  0  All smoke checks passed.
  1  One or more smoke checks failed.
  2  Invalid CLI arguments or configuration.
"""

from __future__ import annotations

import argparse
import dataclasses
import datetime
import http.client
import json
import math
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

DEFAULT_SERVER_URL = "http://127.0.0.1:8790"
DEFAULT_TIMEOUT_SECONDS = 10.0
MAX_RESPONSE_BYTES = 16 * 1024 * 1024  # 16 MiB safety cap

UNIFIED_TOOLTIP_ATTR = "data-cgs-unified-tooltip"
UNIFIED_TOOLTIP_MODULE_MARKER = "installUnifiedTooltip"
_HTML_MARKER_RE = re.compile(r"<!doctype\s+html|<html\b", re.IGNORECASE)
_HF_TOKEN_RE = re.compile(r"\bhf_[A-Za-z0-9]{8,}\b")
_BEARER_RE = re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)


def _has_ctrl_or_space(text: str) -> bool:
    return any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in text)


def _redact_secrets(text: str, auth_token: Optional[str] = None) -> str:
    out = str(text)
    if isinstance(auth_token, str) and auth_token:
        for candidate in (auth_token, auth_token.strip()):
            if len(candidate) >= 4:
                out = out.replace(candidate, "***REDACTED***")
    out = _HF_TOKEN_RE.sub("hf_***REDACTED***", out)
    out = _BEARER_RE.sub(r"\1***REDACTED***", out)
    return out


def _reject_non_finite_json(token: str) -> Any:
    raise ValueError(f"non-finite JSON constant: {token!r}")


def _validate_check_path(path: str) -> str:
    if not isinstance(path, str) or not path.startswith("/") or path.startswith("//"):
        raise ValueError(f"Invalid check path {path!r}: must start with a single '/'")
    if "\\" in path or _has_ctrl_or_space(path):
        raise ValueError(f"Invalid check path {path!r}: contains disallowed characters")
    path_only = urllib.parse.urlsplit(path).path
    if any(seg == ".." for seg in path_only.split("/")):
        raise ValueError(f"Invalid check path {path!r}: path traversal is not allowed")
    return path


@dataclasses.dataclass(frozen=True)
class HttpFetchResult:
    """Result of a single HTTP GET probe."""

    status_code: Optional[int]
    content_type: str
    body: bytes
    duration_ms: float
    error: Optional[str] = None


@dataclasses.dataclass(frozen=True)
class CheckResult:
    """Structured outcome for one live smoke check."""

    name: str
    path: str
    ok: bool
    status_code: Optional[int]
    duration_ms: float
    content_type: str
    bytes: int
    detail: str

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "path": self.path,
            "ok": self.ok,
            "status_code": self.status_code,
            "duration_ms": round(self.duration_ms, 3),
            "content_type": self.content_type,
            "bytes": self.bytes,
            "detail": self.detail,
        }


ValidatorFn = Callable[[HttpFetchResult], Tuple[bool, str]]


@dataclasses.dataclass(frozen=True)
class CheckSpec:
    """Definition of one HTTP endpoint smoke check."""

    name: str
    path: str
    accept: str
    validator: ValidatorFn


def validate_base_url(raw_url: str) -> str:
    """Validate that a server URL uses http:// or https:// with a non-empty host."""
    if not isinstance(raw_url, str):
        raise ValueError(f"Invalid server URL {raw_url!r}: expected string")
    cleaned = raw_url.strip()
    if "\\" in cleaned or _has_ctrl_or_space(cleaned):
        raise ValueError("Invalid server URL: whitespace, control characters, and backslashes are not allowed")
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Invalid server URL: embedded credentials are not allowed")
    if (
        parsed.scheme.lower() not in ("http", "https")
        or not parsed.netloc
        or not parsed.hostname
    ):
        raise ValueError(
            _redact_secrets(
                f"Invalid server URL {raw_url!r}: only http:// and https:// URLs with a host are allowed"
            )
        )
    if parsed.query or parsed.fragment or "?" in cleaned or "#" in cleaned:
        raise ValueError(
            _redact_secrets(
                f"Invalid server URL {raw_url!r}: query and fragment components are not allowed"
            )
        )
    if any(seg == ".." for seg in parsed.path.split("/")):
        raise ValueError(
            _redact_secrets(f"Invalid server URL {raw_url!r}: path traversal is not allowed")
        )
    try:
        _ = parsed.port
    except ValueError as exc:
        raise ValueError(_redact_secrets(f"Invalid server URL {raw_url!r}: {exc}")) from exc
    return cleaned.rstrip("/")


def validate_timeout(value: float) -> float:
    """Validate that timeout is a finite positive number (rejecting booleans)."""
    if isinstance(value, bool):
        raise ValueError(f"timeout must be a finite positive number, got {value!r}")
    try:
        parsed = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"timeout must be a finite positive number, got {value!r}") from exc
    if not math.isfinite(parsed) or parsed <= 0.0:
        raise ValueError(f"timeout must be a finite positive number, got {value!r}")
    return parsed


def _validate_auth_token(token: Optional[str]) -> Optional[str]:
    if token is None:
        return None
    if not isinstance(token, str):
        raise ValueError("Invalid auth token: expected string")
    if "\r" in token or "\n" in token:
        raise ValueError("Invalid auth token: CR/LF characters are not allowed")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in token):
        raise ValueError("Invalid auth token: control characters are not allowed")
    stripped = token.strip()
    return stripped or None


def _build_ssl_context(
    ca_bundle: Optional[str], *, scheme: str = "https"
) -> Optional[ssl.SSLContext]:
    if scheme.lower() != "https":
        return None
    bundle = ca_bundle if ca_bundle is not None else os.environ.get("CGS_CA_BUNDLE")
    if not bundle:
        return None
    try:
        return ssl.create_default_context(cafile=bundle)
    except (OSError, ssl.SSLError, ValueError) as exc:
        raise ValueError(f"Invalid CA bundle {bundle!r}: {exc}") from exc


def _decode_utf8(body: bytes) -> str:
    return body.decode("utf-8", errors="replace")


def _parse_json_body(res: HttpFetchResult) -> Tuple[Optional[Any], Optional[str]]:
    if not res.body:
        return None, "empty response body"
    try:
        return json.loads(
            res.body.decode("utf-8"),
            parse_constant=_reject_non_finite_json,
        ), None
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        return None, f"invalid JSON payload: {exc}"


def _validate_health(res: HttpFetchResult) -> Tuple[bool, str]:
    payload, err = _parse_json_body(res)
    if err is not None:
        return False, err
    if not isinstance(payload, dict):
        return False, f"expected JSON object, got {type(payload).__name__}"
    status = payload.get("status")
    if status != "ok":
        return False, f"unexpected health status: {status!r}"
    engine = payload.get("engine")
    version = payload.get("version")
    parts = ["status=ok"]
    if isinstance(engine, str) and engine:
        parts.append(f"engine={engine}")
    if isinstance(version, str) and version:
        parts.append(f"version={version}")
    return True, f"ok ({', '.join(parts)})"


def _validate_root_html(res: HttpFetchResult) -> Tuple[bool, str]:
    text = _decode_utf8(res.body)
    if not text.strip():
        return False, "empty HTML body"
    if not _HTML_MARKER_RE.search(text):
        return False, "missing HTML document marker (<!doctype html> or <html>)"
    return True, "ok (HTML document served)"


def _validate_unified3d_html(res: HttpFetchResult) -> Tuple[bool, str]:
    text = _decode_utf8(res.body)
    if "/portals/shared/js/unifiedTooltip.js" not in text or UNIFIED_TOOLTIP_MODULE_MARKER not in text:
        return False, "missing standalone unifiedTooltip.js import/install"
    if "cgs-v3d-unified-tooltip" in text:
        return False, "unexpected inline #cgs-v3d-unified-tooltip engine remains"
    return True, "ok (loads standalone unifiedTooltip.js)"


def _validate_unified_tooltip_js(res: HttpFetchResult) -> Tuple[bool, str]:
    text = _decode_utf8(res.body)
    if UNIFIED_TOOLTIP_ATTR not in text:
        return False, f"missing unified tooltip marker '{UNIFIED_TOOLTIP_ATTR}'"
    if UNIFIED_TOOLTIP_MODULE_MARKER not in text:
        return False, f"missing '{UNIFIED_TOOLTIP_MODULE_MARKER}' export"
    return True, "ok (standalone unifiedTooltip.js served)"


def _validate_json_object(res: HttpFetchResult) -> Tuple[bool, str]:
    payload, err = _parse_json_body(res)
    if err is not None:
        return False, err
    if not isinstance(payload, dict):
        return False, f"expected JSON object, got {type(payload).__name__}"
    return True, f"ok (JSON object with {len(payload)} keys)"


def _validate_orchestrator_templates(res: HttpFetchResult) -> Tuple[bool, str]:
    payload, err = _parse_json_body(res)
    if err is not None:
        return False, err
    if isinstance(payload, dict):
        templates = payload.get("templates")
        if templates is not None and not isinstance(templates, list):
            return False, f"expected 'templates' list, got {type(templates).__name__}"
        count = len(templates) if isinstance(templates, list) else len(payload)
        return True, f"ok ({count} templates)"
    if isinstance(payload, list):
        return True, f"ok ({len(payload)} templates)"
    return False, f"expected JSON object or array, got {type(payload).__name__}"


def _validate_json_object_or_list(res: HttpFetchResult) -> Tuple[bool, str]:
    payload, err = _parse_json_body(res)
    if err is not None:
        return False, err
    if isinstance(payload, dict):
        return True, f"ok (JSON object with {len(payload)} keys)"
    if isinstance(payload, list):
        return True, f"ok (JSON array with {len(payload)} items)"
    return False, f"expected JSON object or array, got {type(payload).__name__}"


DEFAULT_CHECKS: Tuple[CheckSpec, ...] = (
    CheckSpec("api_health", "/api/health", "application/json", _validate_health),
    CheckSpec("root_ui", "/", "text/html, */*", _validate_root_html),
    CheckSpec(
        "portal_unified3d_html",
        "/portals/unified3d/index.html",
        "text/html, */*",
        _validate_unified3d_html,
    ),
    CheckSpec(
        "portal_unified_tooltip_js",
        "/portals/cgm/js/unifiedTooltip.js",
        "application/javascript, text/javascript, */*",
        _validate_unified_tooltip_js,
    ),
    CheckSpec(
        "api_backends_status",
        "/api/backends/status",
        "application/json",
        _validate_json_object,
    ),
    CheckSpec(
        "api_cluster_status",
        "/api/cluster/status",
        "application/json",
        _validate_json_object,
    ),
    CheckSpec(
        "api_orchestrator_templates",
        "/api/orchestrator/templates",
        "application/json",
        _validate_orchestrator_templates,
    ),
    CheckSpec(
        "api_yt_workbench_status",
        "/api/yt-workbench/status",
        "application/json",
        _validate_json_object,
    ),
    CheckSpec(
        "api_upstream_spec_status",
        "/api/upstream-spec/status",
        "application/json",
        _validate_json_object,
    ),
    CheckSpec(
        "api_upstream_rt_status",
        "/api/upstream-rt/status",
        "application/json",
        _validate_json_object,
    ),
    CheckSpec(
        "api_upstream_dynamics_status",
        "/api/upstream-dynamics/status",
        "application/json",
        _validate_json_object,
    ),
    CheckSpec(
        "api_upstream_sed_status",
        "/api/upstream-sed/status",
        "application/json",
        _validate_json_object,
    ),
    CheckSpec(
        "api_workers",
        "/api/workers",
        "application/json",
        _validate_json_object_or_list,
    ),
    CheckSpec(
        "api_terminal_sessions",
        "/api/terminal/sessions",
        "application/json",
        _validate_json_object_or_list,
    ),
)


def _origin_tuple(url: str) -> Tuple[str, str, int]:
    """Return normalized (scheme, host, port) origin for redirect checks."""
    parsed = urllib.parse.urlsplit(url)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    try:
        port = parsed.port
    except ValueError:
        port = None
    if port is None:
        port = 443 if scheme == "https" else 80
    return (scheme, host, port)


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Redirect handler that strips credentials on cross-origin redirects."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        new_req = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_req is None:
            return None
        if "\\" in new_req.full_url or _has_ctrl_or_space(new_req.full_url):
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                "disallowed redirect URL characters",
                headers,
                fp,
            )
        parsed_new = urllib.parse.urlsplit(new_req.full_url)
        if parsed_new.username is not None or parsed_new.password is not None:
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                "disallowed redirect URL credentials",
                headers,
                fp,
            )
        if parsed_new.scheme.lower() not in ("http", "https") or not parsed_new.hostname:
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"disallowed redirect scheme {parsed_new.scheme!r}",
                headers,
                fp,
            )
        try:
            _ = parsed_new.port
        except ValueError as exc:
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"invalid redirect port: {exc}",
                headers,
                fp,
            ) from exc
        if _origin_tuple(req.full_url) != _origin_tuple(new_req.full_url):
            sensitive = {"authorization", "proxy-authorization", "cookie"}
            for key in list(new_req.headers.keys()):
                if key.lower() in sensitive:
                    del new_req.headers[key]
            for key in list(new_req.unredirected_hdrs.keys()):
                if key.lower() in sensitive:
                    del new_req.unredirected_hdrs[key]
        return new_req


def fetch_url(
    url: str,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    accept: str = "*/*",
    auth_token: Optional[str] = None,
    ssl_context: Optional[ssl.SSLContext] = None,
    max_bytes: int = MAX_RESPONSE_BYTES,
) -> HttpFetchResult:
    """Perform a single bounded HTTP GET request using urllib."""
    valid_timeout = validate_timeout(timeout)
    if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes <= 0:
        raise ValueError(f"max_bytes must be a positive integer, got {max_bytes!r}")
    clean_token = _validate_auth_token(auth_token)
    if not isinstance(url, str) or "\\" in url or _has_ctrl_or_space(url):
        return HttpFetchResult(
            status_code=None,
            content_type="",
            body=b"",
            duration_ms=0.0,
            error="invalid URL: only http:// and https:// URLs with a host are allowed",
        )
    parsed_url = urllib.parse.urlsplit(url)
    try:
        _ = parsed_url.port
    except ValueError as exc:
        return HttpFetchResult(
            status_code=None,
            content_type="",
            body=b"",
            duration_ms=0.0,
            error=f"invalid URL port: {exc}",
        )
    if parsed_url.username is not None or parsed_url.password is not None:
        return HttpFetchResult(
            status_code=None,
            content_type="",
            body=b"",
            duration_ms=0.0,
            error="invalid URL: embedded credentials are not allowed",
        )
    if parsed_url.scheme.lower() not in ("http", "https") or not parsed_url.hostname:
        return HttpFetchResult(
            status_code=None,
            content_type="",
            body=b"",
            duration_ms=0.0,
            error=f"disallowed URL scheme {parsed_url.scheme!r}: only http:// and https:// URLs with a host are allowed",
        )

    headers = {
        "Accept": accept,
        "User-Agent": "halosight-verify-live-e2e/1.0",
    }
    if clean_token:
        headers["Authorization"] = f"Bearer {clean_token}"

    request = urllib.request.Request(url, headers=headers, method="GET")
    handlers: List[urllib.request.BaseHandler] = [_SafeRedirectHandler()]
    if ssl_context is not None:
        handlers.append(urllib.request.HTTPSHandler(context=ssl_context))
    opener = urllib.request.build_opener(*handlers)
    started = time.perf_counter()
    try:
        with opener.open(request, timeout=valid_timeout) as resp:
            status_code = getattr(resp, "status", None)
            if status_code is None:
                status_code = resp.getcode()
            content_type = resp.headers.get("Content-Type", "") if resp.headers else ""
            raw = resp.read(max_bytes + 1)
            elapsed_ms = (time.perf_counter() - started) * 1000.0
            if len(raw) > max_bytes:
                return HttpFetchResult(
                    status_code=status_code,
                    content_type=content_type,
                    body=raw[:max_bytes],
                    duration_ms=elapsed_ms,
                    error=f"response exceeded safety cap ({max_bytes} bytes)",
                )
            return HttpFetchResult(
                status_code=status_code,
                content_type=content_type,
                body=raw,
                duration_ms=elapsed_ms,
                error=None,
            )
    except urllib.error.HTTPError as exc:
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        content_type = exc.headers.get("Content-Type", "") if exc.headers else ""
        try:
            body = exc.read(min(max_bytes, 65536))
        except (OSError, http.client.HTTPException):
            body = b""
        return HttpFetchResult(
            status_code=exc.code,
            content_type=content_type,
            body=body,
            duration_ms=elapsed_ms,
            error=_redact_secrets(f"HTTP {exc.code} {exc.reason}".strip(), clean_token),
        )
    except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as exc:
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        reason = getattr(exc, "reason", exc)
        return HttpFetchResult(
            status_code=None,
            content_type="",
            body=b"",
            duration_ms=elapsed_ms,
            error=_redact_secrets(f"request failed: {reason}", clean_token),
        )


def run_check(
    base_url: str,
    spec: CheckSpec,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    auth_token: Optional[str] = None,
    ssl_context: Optional[ssl.SSLContext] = None,
) -> CheckResult:
    """Execute one CheckSpec against base_url and return its CheckResult."""
    try:
        safe_path = _validate_check_path(spec.path)
    except ValueError as exc:
        return CheckResult(
            name=spec.name,
            path=spec.path,
            ok=False,
            status_code=None,
            duration_ms=0.0,
            content_type="",
            bytes=0,
            detail=_redact_secrets(str(exc), auth_token),
        )
    target_url = f"{base_url}{safe_path}"
    fetched = fetch_url(
        target_url,
        timeout=timeout,
        accept=spec.accept,
        auth_token=auth_token,
        ssl_context=ssl_context,
    )
    if fetched.error is not None:
        return CheckResult(
            name=spec.name,
            path=safe_path,
            ok=False,
            status_code=fetched.status_code,
            duration_ms=fetched.duration_ms,
            content_type=fetched.content_type,
            bytes=len(fetched.body),
            detail=_redact_secrets(fetched.error, auth_token),
        )
    if fetched.status_code != 200:
        return CheckResult(
            name=spec.name,
            path=safe_path,
            ok=False,
            status_code=fetched.status_code,
            duration_ms=fetched.duration_ms,
            content_type=fetched.content_type,
            bytes=len(fetched.body),
            detail=f"expected HTTP 200, got HTTP {fetched.status_code}",
        )
    ok, detail = spec.validator(fetched)
    return CheckResult(
        name=spec.name,
        path=safe_path,
        ok=ok,
        status_code=fetched.status_code,
        duration_ms=fetched.duration_ms,
        content_type=fetched.content_type,
        bytes=len(fetched.body),
        detail=_redact_secrets(detail, auth_token),
    )


def verify_live_server(
    base_url: str = DEFAULT_SERVER_URL,
    *,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    auth_token: Optional[str] = None,
    ca_bundle: Optional[str] = None,
    checks: Sequence[CheckSpec] = DEFAULT_CHECKS,
) -> Dict[str, Any]:
    """Run all smoke checks against `base_url` and return a structured JSON report dict."""
    normalized_url = validate_base_url(base_url)
    valid_timeout = validate_timeout(timeout)
    clean_token = _validate_auth_token(auth_token)
    scheme = urllib.parse.urlsplit(normalized_url).scheme
    ssl_context = _build_ssl_context(ca_bundle, scheme=scheme)

    suite_start = time.perf_counter()
    results: List[CheckResult] = [
        run_check(
            normalized_url,
            spec,
            timeout=valid_timeout,
            auth_token=clean_token,
            ssl_context=ssl_context,
        )
        for spec in checks
    ]
    total_ms = (time.perf_counter() - suite_start) * 1000.0

    passed = sum(1 for r in results if r.ok)
    failed = len(results) - passed
    all_ok = failed == 0 and len(results) > 0

    checked_at = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "ok": all_ok,
        "status": "pass" if all_ok else "fail",
        "base_url": normalized_url,
        "checked_at_utc": checked_at,
        "duration_ms": round(total_ms, 3),
        "summary": {
            "total": len(results),
            "passed": passed,
            "failed": failed,
        },
        "checks": [r.to_dict() for r in results],
    }


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Verify a running HaloSight server's core APIs and portal UI assets.",
    )
    parser.add_argument(
        "--url",
        default=os.environ.get("CGS_URL", DEFAULT_SERVER_URL),
        help=f"Base URL of the HaloSight server (default: {DEFAULT_SERVER_URL})",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SECONDS,
        help=f"Per-request timeout in seconds (default: {DEFAULT_TIMEOUT_SECONDS})",
    )
    parser.add_argument(
        "--auth-token",
        default=os.environ.get("CGS_AUTH_TOKEN"),
        help="Optional Bearer auth token (defaults to CGS_AUTH_TOKEN env var)",
    )
    parser.add_argument(
        "--ca-bundle",
        default=None,
        help="Optional PEM CA bundle path for HTTPS targets (defaults to CGS_CA_BUNDLE)",
    )
    parser.add_argument(
        "--output",
        default=None,
        help="Optional file path to write the JSON report in addition to stdout",
    )
    parser.add_argument(
        "--compact",
        action="store_true",
        help="Emit compact single-line JSON instead of pretty-printed JSON",
    )
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = _build_arg_parser()
    args = parser.parse_args(argv)
    try:
        report = verify_live_server(
            base_url=args.url,
            timeout=args.timeout,
            auth_token=args.auth_token,
            ca_bundle=args.ca_bundle,
        )
    except ValueError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    rendered = json.dumps(
        report,
        allow_nan=False,
        indent=None if args.compact else 2,
    )
    if args.output:
        out_path = Path(args.output)
        try:
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(rendered + "\n", encoding="utf-8")
        except OSError as exc:
            print(f"ERROR: failed to write report to {args.output!r}: {exc}", file=sys.stderr)
            return 1
    print(rendered)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
