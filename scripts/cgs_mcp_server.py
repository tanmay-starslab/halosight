#!/usr/bin/env python3
"""Zero-dependency Python 3 stdio JSON-RPC 2.0 MCP bridge for HaloSight.

Thin CLI launcher and compatibility re-export for ``cgs_client.mcp``.
Install ``python/cgs_client`` (``pip install ./python/cgs_client``) to expose
the packaged ``halosight-mcp`` console entrypoint directly on ``PATH``.
"""

from __future__ import annotations

import json
import math
import os
import re
import ssl
import sys
import urllib.parse
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Set, Tuple

_SDK_DIR = Path(__file__).resolve().parents[1] / "python" / "cgs_client"
if _SDK_DIR.is_dir() and str(_SDK_DIR) not in sys.path:
    sys.path.insert(0, str(_SDK_DIR))

from cgs_client.mcp import (  # noqa: E402, F401
    BINARY_ACCEPT,
    BINARY_MIME,
    BRIDGE_TOOL_NAMES,
    BRIDGE_TOOL_SPECS,
    CANONICAL_TOOLKIT_SLUGS,
    EXECUTABLE_TOOL_NAMES,
    JSONRPC_INTERNAL_ERROR,
    JSONRPC_INVALID_PARAMS,
    JSONRPC_INVALID_REQUEST,
    JSONRPC_METHOD_NOT_FOUND,
    JSONRPC_PARSE_ERROR,
    MAX_RESPONSE_BYTES,
    MCP_PROTOCOL_VERSION,
    SERVER_NAME,
    SERVER_VERSION,
    SUPPORTED_PROTOCOL_VERSIONS,
    TOOLKIT_STATUS_SUBPATH,
    CgsMcpServer as _SdkCgsMcpServer,
    _SameOriginRedirectHandler,
    _ensure_sdk_importable,
    _is_executable_tool,
    _read_bounded as _sdk_read_bounded,
    _validate_request_url,
    default_http_request as _sdk_default_http_request,
    parse_args,
    urllib,
    validate_base_url,
    validate_task_id,
    validate_toolkit_id,
)

MAX_REQUEST_LINE_BYTES = 16 * 1024 * 1024  # 16 MiB cap on inbound stdio JSON-RPC lines & outbound POST bodies
MAX_ERROR_MESSAGE_CHARS = 4096
_TRUNCATION_SUFFIX = "... [truncated]"
_REDACTED = "<redacted>"
_DRAIN_CHUNK_CHARS = 65536
_MAX_ID_BIT_LENGTH = 13000  # Safely below Python's 4300-digit int->str conversion limit
_MAX_REDACT_DEPTH = 32

_URL_USERINFO_RE = re.compile(r"(?i)(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*://)([^/\s?#\"'<>]+)@")
_DIGEST_PARAM = r"""[a-z0-9_-]+\s*=\s*(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|[^\s,"';}\]]+)"""
_AUTH_HEADER_RE = re.compile(
    r"(?i)(\b(?:proxy-)?authorization\s*[:=]\s*)"
    rf"(?:(digest\s+)(?:{_DIGEST_PARAM}(?:\s*,\s*{_DIGEST_PARAM})*|[^\s\"',;}}\]]+)"
    r"|((?:bearer|basic|token)\s+)[^\s\"',;}\]]+)"
)
_BEARER_TOKEN_RE = re.compile(r"(?i)(\bbearer\s+)([A-Za-z0-9._~+/=-]+)")
_BASIC_TOKEN_RE = re.compile(
    r"(?i)(\bbasic\s+)([A-Za-z0-9+/=]{12,}|[A-Za-z0-9._~+/=-]*[0-9+/=-][A-Za-z0-9._~+/=-]*)"
)
_SECRET_KV_RE = re.compile(
    r"(?i)(?<![A-Za-z0-9_-])([\"']?)"
    r"((?:proxy-)?authorization|cgs_auth_token|auth[_-]?token|access[_-]?token|refresh[_-]?token|api[_-]?key|x-api-key"
    r"|client[_-]?secret|password|passwd|secret[_-]?key|secret|token)"
    r"\1(\s*[=:]\s*)(?:([\"'])((?:\\[^\r\n]|(?!\4)[^\\\r\n])+)\4|([^\"'\s&;,}\]]+))"
)
_KNOWN_TOKEN_PREFIX_RE = re.compile(
    r"\b(?:"
    r"gh[pousr]_[A-Za-z0-9_]{10,}"
    r"|github_pat_[A-Za-z0-9_]{10,}"
    r"|sk-[A-Za-z0-9_-]{16,}"
    r"|hf_[A-Za-z0-9]{16,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
    r")\b"
)
_SENSITIVE_KEY_NAMES = frozenset(
    {
        "authorization",
        "proxy-authorization",
        "x-api-key",
        "cgs_auth_token",
        "auth_token",
        "access_token",
        "refresh_token",
        "api_key",
        "client_secret",
        "password",
        "passwd",
        "secret_key",
        "secret",
        "token",
    }
)


def _reject_non_finite_json_constant(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


def _json_dumps_strict(obj: Any, **kwargs: Any) -> str:
    """Serialize to strict RFC-8259 JSON, rejecting NaN/Infinity."""
    return json.dumps(obj, allow_nan=False, **kwargs)


def _has_control_chars(text: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in text)


def _is_valid_jsonrpc_id(req_id: Any) -> bool:
    """Return True if `req_id` is a valid JSON-RPC 2.0 id safe for strict serialization."""
    if req_id is None or isinstance(req_id, str):
        return True
    if isinstance(req_id, bool):
        return False
    if isinstance(req_id, int):
        return req_id.bit_length() <= _MAX_ID_BIT_LENGTH
    if isinstance(req_id, float):
        return math.isfinite(req_id)
    return False


def _collect_secrets(
    extra: Iterable[Optional[str]] = (),
    headers: Optional[Mapping[str, str]] = None,
) -> List[str]:
    """Collect deduplicated secret candidates (longest first) for redaction."""
    found: Set[str] = set()
    candidates: List[Optional[str]] = [os.environ.get("CGS_AUTH_TOKEN", ""), *extra]
    if headers:
        for key, value in headers.items():
            if not isinstance(key, str) or not isinstance(value, str):
                continue
            key_l = key.lower().strip()
            if key_l in ("authorization", "proxy-authorization", "x-api-key"):
                stripped = value.strip()
                candidates.append(stripped)
                parts = stripped.split(None, 1)
                if len(parts) == 2 and parts[0].lower() in ("bearer", "basic", "token", "digest"):
                    candidates.append(parts[1].strip())
    for raw in candidates:
        if not isinstance(raw, str):
            continue
        cleaned = raw.strip()
        if len(cleaned) >= 4:
            found.add(cleaned)
            quoted = urllib.parse.quote(cleaned, safe="")
            if len(quoted) >= 4:
                found.add(quoted)
    return sorted(found, key=len, reverse=True)


def _truncate_text(text: str, max_chars: int = MAX_ERROR_MESSAGE_CHARS) -> str:
    if len(text) <= max_chars:
        return text
    keep = max(0, max_chars - len(_TRUNCATION_SUFFIX))
    return text[:keep] + _TRUNCATION_SUFFIX


def redact_secrets(
    text: str,
    secrets: Iterable[Optional[str]] = (),
    *,
    max_chars: Optional[int] = MAX_ERROR_MESSAGE_CHARS,
) -> str:
    """Redact credentials, tokens, and URL userinfo from error text before truncation."""
    redacted = str(text)
    for secret in _collect_secrets(secrets):
        if secret in redacted:
            redacted = redacted.replace(secret, _REDACTED)
    if "://" in redacted:
        redacted = _URL_USERINFO_RE.sub(lambda m: f"{m.group(1)}{_REDACTED}@", redacted)
    redacted = _AUTH_HEADER_RE.sub(lambda m: f"{m.group(1)}{m.group(2) or m.group(3)}{_REDACTED}", redacted)
    redacted = _BEARER_TOKEN_RE.sub(lambda m: f"{m.group(1)}{_REDACTED}", redacted)
    redacted = _BASIC_TOKEN_RE.sub(lambda m: f"{m.group(1)}{_REDACTED}", redacted)
    def _sub_kv(m: re.Match[str]) -> str:
        quote = m.group(4) or ""
        if (
            not quote
            and m.group(2).lower() in ("authorization", "proxy-authorization")
            and m.group(6).lower() in ("bearer", "basic", "token", "digest")
            and m.string[m.end() :].lstrip().startswith(_REDACTED)
        ):
            return m.group(0)
        return f"{m.group(1)}{m.group(2)}{m.group(1)}{m.group(3)}{quote}{_REDACTED}{quote}"

    redacted = _SECRET_KV_RE.sub(_sub_kv, redacted)
    redacted = _KNOWN_TOKEN_PREFIX_RE.sub(_REDACTED, redacted)
    if max_chars is not None:
        redacted = _truncate_text(redacted, max_chars)
    return redacted


def _redact_error_value(
    value: Any,
    secrets: Tuple[str, ...],
    *,
    truncate_strings: bool = True,
    _seen: Optional[Set[int]] = None,
    _depth: int = 0,
) -> Any:
    """Recursively redact secrets inside error payloads without mutating the original."""
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return redact_secrets(value, secrets, max_chars=MAX_ERROR_MESSAGE_CHARS if truncate_strings else None)
    if _depth >= _MAX_REDACT_DEPTH:
        return "[max depth exceeded]"
    if _seen is None:
        _seen = set()
    obj_id = id(value)
    if isinstance(value, (dict, list, tuple)):
        if obj_id in _seen:
            return "[circular reference]"
        _seen.add(obj_id)
        try:
            if isinstance(value, dict):
                cleaned: Dict[Any, Any] = {}
                for k, v in value.items():
                    key_norm = k.lower().replace("-", "_").strip() if isinstance(k, str) else ""
                    if (
                        isinstance(v, str)
                        and v
                        and (key_norm in _SENSITIVE_KEY_NAMES or key_norm.replace("_", "-") in _SENSITIVE_KEY_NAMES)
                    ):
                        cleaned[k] = _REDACTED
                    else:
                        cleaned[k] = _redact_error_value(
                            v, secrets, truncate_strings=truncate_strings, _seen=_seen, _depth=_depth + 1
                        )
                return cleaned
            items = [
                _redact_error_value(v, secrets, truncate_strings=truncate_strings, _seen=_seen, _depth=_depth + 1)
                for v in value
            ]
            return tuple(items) if isinstance(value, tuple) else items
        finally:
            _seen.discard(obj_id)
    return redact_secrets(str(value), secrets, max_chars=MAX_ERROR_MESSAGE_CHARS if truncate_strings else None)


def _reraise_redacted(exc: BaseException, secrets: Tuple[str, ...]) -> None:
    clean_msg = redact_secrets(str(exc), secrets)
    try:
        new_exc = type(exc)(clean_msg)
    except TypeError:
        new_exc = RuntimeError(clean_msg)
    raise new_exc from None


def _read_bounded(stream: Any, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    """Read at most `max_bytes` from an HTTP response stream."""
    if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes < 0:
        raise ValueError(f"max_bytes must be a non-negative integer, got {max_bytes!r}")
    return _sdk_read_bounded(stream, max_bytes)


def _check_finite_number(value: Any, name: str) -> None:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite positive number, got {value!r}")
    try:
        num = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"{name} must be a finite number, got {value!r}") from exc
    if not math.isfinite(num):
        raise ValueError(f"{name} must be a finite number, got {value!r}")


def default_http_request(
    method: str,
    url: str,
    payload: Optional[Dict[str, Any]],
    headers: Dict[str, str],
    timeout_s: float,
    *,
    ssl_context: Optional[ssl.SSLContext] = None,
    max_retries: int = 0,
    retry_backoff_s: float = 0.25,
) -> Tuple[int, Dict[str, Any]]:
    """Perform an HTTP request with payload-size bounds and secret-redacted error reporting."""
    secrets = tuple(_collect_secrets(headers=headers))
    try:
        _check_finite_number(timeout_s, "timeout_s")
        _check_finite_number(retry_backoff_s, "retry_backoff_s")
        if payload is not None:
            encoded_payload = _json_dumps_strict(payload).encode("utf-8")
            if len(encoded_payload) > MAX_REQUEST_LINE_BYTES:
                raise ValueError(f"HTTP request payload exceeded {MAX_REQUEST_LINE_BYTES} byte limit")
    except RecursionError as exc:
        raise ValueError(f"HTTP request payload nesting too deep: {exc}") from None
    except ValueError as exc:
        _reraise_redacted(exc, secrets)

    try:
        status, body = _sdk_default_http_request(
            method,
            url,
            payload,
            headers,
            timeout_s,
            ssl_context=ssl_context,
            max_retries=max_retries,
            retry_backoff_s=retry_backoff_s,
        )
    except Exception as exc:  # noqa: BLE001
        _reraise_redacted(exc, secrets)

    if status >= 300 or (isinstance(body, dict) and body.get("ok") is False):
        body = _redact_error_value(body, secrets, truncate_strings=True)
    return status, body


def _drain_oversized_line(stream: Any) -> None:
    """Discard the remainder of an oversized line in fixed-size chunks without buffering it."""
    while True:
        try:
            chunk = stream.readline(_DRAIN_CHUNK_CHARS)
        except (UnicodeDecodeError, OSError):
            return
        if not chunk:
            return
        if isinstance(chunk, bytes):
            if chunk.endswith(b"\n"):
                return
        elif chunk.endswith("\n"):
            return


def _readline_bounded(stream: Any, max_bytes: int) -> Tuple[Optional[str], bool]:
    """Read one line bounded by `max_bytes`; returns (line_or_none, was_oversized)."""
    raw = stream.readline(max_bytes + 1)
    if not raw:
        return None, False
    if isinstance(raw, bytes):
        has_nl = raw.endswith(b"\n")
        payload = raw[:-1] if has_nl else raw
        if len(payload) > max_bytes:
            if not has_nl:
                _drain_oversized_line(stream)
            return "", True
        return raw.decode("utf-8"), False
    has_nl = raw.endswith("\n")
    payload_str = raw[:-1] if has_nl else raw
    if len(payload_str) > max_bytes:
        if not has_nl:
            _drain_oversized_line(stream)
        return "", True
    # Guard multi-byte UTF-8 payloads whose byte length exceeds max_bytes even if char count does not.
    if len(payload_str) > max_bytes // 4 and len(payload_str.encode("utf-8", errors="surrogatepass")) > max_bytes:
        if not has_nl:
            _drain_oversized_line(stream)
        return "", True
    return raw, False


def _validate_raycast_numeric_args(arguments: Dict[str, Any]) -> Optional[str]:
    """Pre-validate numeric fields in `halosight_raycast_two_point` to prevent OverflowError."""
    for key in ("p0_kpc", "p1_kpc"):
        vec = arguments.get(key)
        if not isinstance(vec, list) or len(vec) != 3:
            continue
        for item in vec:
            if isinstance(item, bool):
                return "p0_kpc and p1_kpc must contain finite numbers"
            try:
                val = float(item)
            except (TypeError, ValueError, OverflowError):
                return "p0_kpc and p1_kpc must contain finite numbers"
            if not math.isfinite(val):
                return "p0_kpc and p1_kpc must contain finite numbers"
    for key, msg, must_be_positive in (
        ("redshift", "halosight_raycast_two_point 'redshift' must be a finite non-negative number", False),
        ("snr", "halosight_raycast_two_point 'snr' must be a finite positive number", True),
    ):
        if key not in arguments or arguments[key] is None:
            continue
        raw = arguments[key]
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            return msg
        try:
            val = float(raw)
        except OverflowError:
            return msg
        if not math.isfinite(val) or (val <= 0.0 if must_be_positive else val < 0.0):
            return msg
    return None


class CgsMcpServer(_SdkCgsMcpServer):
    """Hardened stdio JSON-RPC 2.0 MCP server wrapper preserving all `cgs_client.mcp` contracts."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        auth_token: Optional[str] = None,
        policy: Optional[str] = None,
        timeout_s: Optional[float] = None,
        http_request: Any = default_http_request,
        user_tools_module: Optional[str] = None,
        user_tools_registry: Optional[Any] = None,
        ssl_context: Optional[ssl.SSLContext] = None,
        ca_bundle: Optional[str] = None,
        max_retries: Optional[int] = None,
        retry_backoff_s: float = 0.25,
        binary: Optional[bool] = None,
    ) -> None:
        init_secrets = tuple(_collect_secrets([auth_token]))
        try:
            if timeout_s is not None:
                _check_finite_number(timeout_s, "timeout_s")
            _check_finite_number(retry_backoff_s, "retry_backoff_s")
            super().__init__(
                base_url=base_url,
                auth_token=auth_token,
                policy=policy,
                timeout_s=timeout_s,
                http_request=http_request,
                user_tools_module=user_tools_module,
                user_tools_registry=user_tools_registry,
                ssl_context=ssl_context,
                ca_bundle=ca_bundle,
                max_retries=max_retries,
                retry_backoff_s=retry_backoff_s,
                binary=binary,
            )
        except Exception as exc:  # noqa: BLE001
            _reraise_redacted(exc, init_secrets)

        if http_request is default_http_request and (self._ssl_context is not None or self.max_retries > 0):
            _ctx = self._ssl_context
            _retries = self.max_retries
            _backoff = self.retry_backoff_s

            def _bound_http(
                method: str,
                url: str,
                payload: Optional[Dict[str, Any]],
                headers: Dict[str, str],
                req_timeout: float,
            ) -> Tuple[int, Dict[str, Any]]:
                return default_http_request(
                    method,
                    url,
                    payload,
                    headers,
                    req_timeout,
                    ssl_context=_ctx,
                    max_retries=_retries,
                    retry_backoff_s=_backoff,
                )

            self._http = _bound_http

    def _secrets(self) -> Tuple[str, ...]:
        return tuple(_collect_secrets([self.auth_token], headers=self._headers()))

    def _err(self, req_id: Any, code: int, message: str, data: Optional[Any] = None) -> Dict[str, Any]:
        secrets = self._secrets()
        safe_id = req_id if _is_valid_jsonrpc_id(req_id) else None
        safe_msg = redact_secrets(message, secrets, max_chars=MAX_ERROR_MESSAGE_CHARS)
        safe_data = _redact_error_value(data, secrets, truncate_strings=True) if data is not None else None
        return super()._err(safe_id, code, safe_msg, safe_data)

    def _sanitize_response(self, req_id: Any, resp: Dict[str, Any]) -> Dict[str, Any]:
        secrets = self._secrets()
        if "error" in resp and isinstance(resp["error"], dict):
            err_obj = dict(resp["error"])
            if "message" in err_obj:
                err_obj["message"] = redact_secrets(str(err_obj["message"]), secrets, max_chars=MAX_ERROR_MESSAGE_CHARS)
            if "data" in err_obj:
                err_obj["data"] = _redact_error_value(err_obj["data"], secrets, truncate_strings=True)
            return {"jsonrpc": "2.0", "id": req_id if _is_valid_jsonrpc_id(req_id) else None, "error": err_obj}

        result = resp.get("result")
        if isinstance(result, dict) and result.get("isError") is True:
            if "structuredContent" in result:
                redacted_sc = _redact_error_value(result["structuredContent"], secrets, truncate_strings=True)
                try:
                    text = _json_dumps_strict(redacted_sc, indent=2, sort_keys=False)
                except (TypeError, ValueError, RecursionError) as exc:
                    return self._err(req_id, JSONRPC_INTERNAL_ERROR, f"Response serialization error: {exc}")
                new_result = dict(result)
                new_result["structuredContent"] = redacted_sc
                new_result["content"] = [{"type": "text", "text": text}]
                resp = {"jsonrpc": "2.0", "id": resp.get("id"), "result": new_result}
                result = new_result
            elif isinstance(result.get("content"), list):
                new_result = dict(result)
                new_result["content"] = _redact_error_value(result["content"], secrets, truncate_strings=True)
                resp = {"jsonrpc": "2.0", "id": resp.get("id"), "result": new_result}
                result = new_result

        if isinstance(result, dict):
            content = result.get("content")
            if isinstance(content, list) and content and isinstance(content[0], dict):
                first_text = content[0].get("text")
                if isinstance(first_text, str) and len(first_text) > MAX_RESPONSE_BYTES // 4:
                    if len(first_text.encode("utf-8", errors="surrogatepass")) > MAX_RESPONSE_BYTES:
                        return self._err(
                            req_id,
                            JSONRPC_INTERNAL_ERROR,
                            f"MCP tool response exceeded {MAX_RESPONSE_BYTES} byte limit",
                        )
        return resp

    def handle_message(self, msg: Any) -> Optional[Dict[str, Any]]:
        """Process one JSON-RPC 2.0 message with strict validation, redaction, and size guards."""
        if (
            not isinstance(msg, dict)
            or msg.get("jsonrpc") != "2.0"
            or not isinstance(msg.get("method"), str)
            or not msg["method"].strip()
            or _has_control_chars(msg["method"])
        ):
            raw_id = msg.get("id") if isinstance(msg, dict) else None
            safe_id = raw_id if _is_valid_jsonrpc_id(raw_id) else None
            return self._err(safe_id, JSONRPC_INVALID_REQUEST, "Invalid JSON-RPC 2.0 request")

        has_id = "id" in msg
        req_id = msg.get("id")
        if has_id and not _is_valid_jsonrpc_id(req_id):
            return self._err(None, JSONRPC_INVALID_REQUEST, "Invalid JSON-RPC 2.0 'id'")
        if not has_id:
            return None

        raw_params = msg.get("params")
        if raw_params is not None and not isinstance(raw_params, dict):
            return self._err(req_id, JSONRPC_INVALID_PARAMS, "JSON-RPC 'params' must be an object")
        params = raw_params if isinstance(raw_params, dict) else {}

        if msg["method"] == "tools/call":
            raw_name = params.get("name")
            if not isinstance(raw_name, str) or not raw_name.strip() or _has_control_chars(raw_name):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "tools/call requires non-empty 'name'")
            arguments = params.get("arguments")
            if arguments is not None and not isinstance(arguments, dict):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "tools/call 'arguments' must be an object")
            if (
                isinstance(arguments, dict)
                and "confirmed" in arguments
                and not isinstance(arguments["confirmed"], bool)
            ):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "tools/call 'confirmed' argument must be a boolean",
                )
            if (
                not (isinstance(arguments, dict) and "confirmed" in arguments)
                and "confirmed" in params
                and not isinstance(params["confirmed"], bool)
            ):
                return self._err(
                    req_id,
                    JSONRPC_INVALID_PARAMS,
                    "tools/call 'confirmed' parameter must be a boolean",
                )

            tool_name = raw_name.strip()
            if tool_name == "halosight_raycast_two_point" and isinstance(arguments, dict):
                ray_err = _validate_raycast_numeric_args(arguments)
                if ray_err is not None:
                    return self._err(req_id, JSONRPC_INVALID_PARAMS, ray_err)

            if (
                tool_name not in BRIDGE_TOOL_SPECS
                and not (self.user_tools is not None and self.user_tools.has(tool_name))
                and tool_name not in EXECUTABLE_TOOL_NAMES
                and tool_name not in self._resolve_backend_tool_names()
            ):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, f"Unknown tool: {tool_name}")

        try:
            resp = super().handle_message(msg)
        except Exception as exc:  # noqa: BLE001
            return self._err(req_id, JSONRPC_INTERNAL_ERROR, f"Internal MCP server error: {exc}")

        if resp is None:
            return None
        return self._sanitize_response(req_id, resp)

    def _safe_encode_response(self, resp: Dict[str, Any], raw_id: Any) -> str:
        try:
            encoded = _json_dumps_strict(resp)
        except (TypeError, ValueError, RecursionError) as exc:
            safe_id = raw_id if _is_valid_jsonrpc_id(raw_id) else None
            try:
                _json_dumps_strict(safe_id)
            except (TypeError, ValueError, RecursionError):
                safe_id = None
            return _json_dumps_strict(
                self._err(safe_id, JSONRPC_INTERNAL_ERROR, f"Response serialization error: {exc}")
            )
        if len(encoded) > MAX_RESPONSE_BYTES:
            safe_id = raw_id if _is_valid_jsonrpc_id(raw_id) else None
            return _json_dumps_strict(
                self._err(
                    safe_id,
                    JSONRPC_INTERNAL_ERROR,
                    f"MCP response exceeded {MAX_RESPONSE_BYTES} byte limit",
                )
            )
        return encoded

    def run_stdio(self, stdin: Any = None, stdout: Any = None) -> int:
        """Read bounded newline-delimited JSON-RPC 2.0 messages and write safe responses."""
        in_stream = stdin if stdin is not None else sys.stdin
        out_stream = stdout if stdout is not None else sys.stdout
        has_readline = callable(getattr(in_stream, "readline", None))
        iterator = None if has_readline else iter(in_stream)

        while True:
            raw_line: Optional[str]
            oversized = False
            try:
                if has_readline:
                    raw_line, oversized = _readline_bounded(in_stream, MAX_REQUEST_LINE_BYTES)
                else:
                    nxt = next(iterator)  # type: ignore[arg-type]
                    if isinstance(nxt, bytes):
                        payload_b = nxt[:-1] if nxt.endswith(b"\n") else nxt
                        if len(payload_b) > MAX_REQUEST_LINE_BYTES:
                            raw_line, oversized = "", True
                        else:
                            raw_line, oversized = nxt.decode("utf-8"), False
                    else:
                        payload_s = nxt[:-1] if nxt.endswith("\n") else nxt
                        if len(payload_s) > MAX_REQUEST_LINE_BYTES or (
                            len(payload_s) > MAX_REQUEST_LINE_BYTES // 4
                            and len(payload_s.encode("utf-8", errors="surrogatepass")) > MAX_REQUEST_LINE_BYTES
                        ):
                            raw_line, oversized = "", True
                        else:
                            raw_line = nxt
            except StopIteration:
                break
            except UnicodeDecodeError as exc:
                err_resp = self._err(None, JSONRPC_PARSE_ERROR, f"Parse error: {exc}")
                out_stream.write(_json_dumps_strict(err_resp) + "\n")
                out_stream.flush()
                continue

            if raw_line is None:
                break
            if oversized:
                size_err = self._err(
                    None,
                    JSONRPC_INVALID_REQUEST,
                    f"Invalid Request: request payload exceeded {MAX_REQUEST_LINE_BYTES} byte limit",
                )
                out_stream.write(_json_dumps_strict(size_err) + "\n")
                out_stream.flush()
                continue

            line = raw_line.strip()
            if not line:
                continue

            try:
                msg = json.loads(line, parse_constant=_reject_non_finite_json_constant)
            except (json.JSONDecodeError, ValueError, RecursionError) as exc:
                parse_err_resp = self._err(None, JSONRPC_PARSE_ERROR, f"Parse error: {exc}")
                out_stream.write(_json_dumps_strict(parse_err_resp) + "\n")
                out_stream.flush()
                continue

            resp: Optional[Dict[str, Any]]
            raw_id = msg.get("id") if isinstance(msg, dict) else None
            try:
                resp = self.handle_message(msg)
            except Exception as exc:  # noqa: BLE001
                safe_id = raw_id if _is_valid_jsonrpc_id(raw_id) else None
                resp = self._err(safe_id, JSONRPC_INTERNAL_ERROR, f"Internal MCP server error: {exc}")

            if resp is not None:
                encoded = self._safe_encode_response(resp, raw_id)
                out_stream.write(encoded + "\n")
                out_stream.flush()
        return 0


def main() -> int:
    parse_args()
    try:
        server = CgsMcpServer()
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write(f"halosight-mcp failed to start: {redact_secrets(str(exc))}\n")
        return 1
    return server.run_stdio()


if __name__ == "__main__":
    raise SystemExit(main())
