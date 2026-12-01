#!/usr/bin/env python3
"""Zero-dependency Python 3 stdio JSON-RPC 2.0 MCP bridge for Cosmic Gas Studio.

Bridges external MCP clients (Orca, Claude Code, Codex, Antigravity) to a running
Cosmic Gas Studio server (`CGS_URL`, default `http://127.0.0.1:8790`) via:
  - `GET /api/ai/tools`    -> MCP `tools/list`
  - `POST /api/ai/execute` -> MCP `tools/call`

Environment variables:
  - `CGS_URL`               Base URL of the CGS server (default: http://127.0.0.1:8790)
  - `CGS_AUTH_TOKEN`        Optional Bearer token if the CGS server requires auth
  - `CGS_TOOL_POLICY`       Execution policy: ask | auto_readonly | full_auto (default: auto_readonly)
  - `CGS_TIMEOUT_S`         HTTP request timeout in seconds (default: 60)
  - `CGS_USER_TOOLS_MODULE` Opt-in dotted Python module path(s) (comma-separated) exporting
                            `@halosight_tool` user tools. Unset by default (never loads
                            arbitrary code unless explicitly configured).
"""

from __future__ import annotations

import copy
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

MCP_PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "cosmic-gas-studio-mcp"
SERVER_VERSION = "0.1.0"

MAX_RESPONSE_BYTES = 8 * 1024 * 1024  # 8 MiB cap on HTTP response reads

# Fallback allowlist matching `EXECUTABLE_TOOLS` in crates/cgs-server/src/ai_workspace.rs
# when talking to a server manifest that omits the `executable` boolean field.
EXECUTABLE_TOOL_NAMES = frozenset(
    {
        "raycast",
        "voigt_fit",
        "tng_spectra_catalog",
        "obs_crossmatch",
        "survey_catalog",
        "export_citations",
        "list_artifacts",
        "save_artifact",
    }
)

JSONRPC_PARSE_ERROR = -32700
JSONRPC_INVALID_REQUEST = -32600
JSONRPC_METHOD_NOT_FOUND = -32601
JSONRPC_INVALID_PARAMS = -32602
JSONRPC_INTERNAL_ERROR = -32603

HttpRequester = Callable[[str, str, Optional[Dict[str, Any]], Dict[str, str], float], Tuple[int, Dict[str, Any]]]


def validate_base_url(raw_url: str) -> str:
    """Validate that a CGS URL uses http:// or https:// with a non-empty host."""
    cleaned = raw_url.strip()
    parsed = urllib.parse.urlsplit(cleaned)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc or not parsed.hostname:
        raise ValueError(
            f"Invalid CGS_URL '{raw_url}': only http:// and https:// URLs with a host are allowed"
        )
    return cleaned.rstrip("/")


class _SameOriginRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Block cross-host, cross-port, or scheme-changing redirects to prevent Bearer token leaks."""

    def redirect_request(  # type: ignore[override]
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> Optional[urllib.request.Request]:
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        orig = urllib.parse.urlsplit(req.full_url)
        dest = urllib.parse.urlsplit(resolved)
        if dest.scheme.lower() not in ("http", "https") or (
            dest.scheme.lower(),
            (dest.hostname or "").lower(),
            dest.port,
        ) != (
            orig.scheme.lower(),
            (orig.hostname or "").lower(),
            orig.port,
        ):
            raise urllib.error.HTTPError(
                req.full_url,
                code,
                f"Blocked cross-host redirect to {resolved}",
                headers,
                fp,
            )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _read_bounded(stream: Any, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    """Read at most `max_bytes` from an HTTP response stream."""
    data = stream.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise RuntimeError(f"HTTP response exceeded {max_bytes} byte limit")
    return data


def default_http_request(
    method: str,
    url: str,
    payload: Optional[Dict[str, Any]],
    headers: Dict[str, str],
    timeout_s: float,
) -> Tuple[int, Dict[str, Any]]:
    """Perform an HTTP request using Python stdlib urllib only."""
    validate_base_url(url)
    data = None
    req_headers = dict(headers)
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    opener = urllib.request.build_opener(_SameOriginRedirectHandler)
    try:
        with opener.open(req, timeout=timeout_s) as resp:
            raw = _read_bounded(resp, MAX_RESPONSE_BYTES).decode("utf-8", errors="replace")
            body = json.loads(raw) if raw.strip() else {}
            return int(resp.status), body if isinstance(body, dict) else {"result": body}
    except urllib.error.HTTPError as err:
        raw_bytes = err.read(MAX_RESPONSE_BYTES) if err.fp is not None else b""
        raw = raw_bytes.decode("utf-8", errors="replace")
        try:
            body = json.loads(raw) if raw.strip() else {"error": str(err)}
        except json.JSONDecodeError:
            body = {"error": raw or str(err)}
        return int(err.code), body if isinstance(body, dict) else {"error": str(body)}
    except urllib.error.URLError as err:
        raise RuntimeError(f"Unable to reach Cosmic Gas Studio at {url}: {err.reason}") from err


def _is_executable_tool(spec: Dict[str, Any]) -> bool:
    """Return True if a `/api/ai/tools` spec is executable via `/api/ai/execute`."""
    if "executable" in spec:
        return bool(spec.get("executable"))
    return str(spec.get("name", "")) in EXECUTABLE_TOOL_NAMES


def _tool_needs_confirmation(spec: Dict[str, Any], policy: str) -> bool:
    if policy == "ask":
        return True
    if policy == "auto_readonly":
        return (not bool(spec.get("read_only", True))) or bool(spec.get("requires_confirmation", False))
    return False


def _convert_manifest_tool(spec: Dict[str, Any], policy: str = "auto_readonly") -> Dict[str, Any]:
    """Convert a CGS `/api/ai/tools` tool spec to an MCP Tool descriptor."""
    raw_schema = spec.get("input_schema")
    if isinstance(raw_schema, dict):
        schema = copy.deepcopy(raw_schema)
    else:
        schema = {"type": "object", "properties": {}}
    if _tool_needs_confirmation(spec, policy):
        props = schema.get("properties")
        if not isinstance(props, dict):
            props = {}
            schema["properties"] = props
        props.setdefault(
            "confirmed",
            {
                "type": "boolean",
                "description": "Set to true to explicitly confirm execution when required by server policy.",
            },
        )
    return {
        "name": str(spec.get("name", "")),
        "description": str(spec.get("description") or spec.get("title") or ""),
        "inputSchema": schema,
    }


def _ensure_sdk_importable() -> None:
    """Ensure the in-repo `python/cgs_client` package is on `sys.path` if not installed."""
    sdk_dir = Path(__file__).resolve().parents[1] / "python" / "cgs_client"
    if sdk_dir.is_dir() and str(sdk_dir) not in sys.path:
        sys.path.insert(0, str(sdk_dir))


def _load_opt_in_user_tools(module_spec: str) -> Any:
    """Safely load opt-in `@halosight_tool` user tools from `CGS_USER_TOOLS_MODULE`."""
    cleaned = module_spec.strip()
    if not cleaned:
        return None
    _ensure_sdk_importable()
    from cgs_client.tools import load_user_tools_module

    return load_user_tools_module(cleaned, reserved_names=EXECUTABLE_TOOL_NAMES)


class CgsMcpServer:
    """Stateless JSON-RPC 2.0 MCP server delegating to a live CGS HTTP backend."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        auth_token: Optional[str] = None,
        policy: Optional[str] = None,
        timeout_s: Optional[float] = None,
        http_request: HttpRequester = default_http_request,
        user_tools_module: Optional[str] = None,
        user_tools_registry: Optional[Any] = None,
    ) -> None:
        raw_url = base_url if base_url is not None else os.environ.get("CGS_URL", "http://127.0.0.1:8790")
        self.base_url = validate_base_url(raw_url)
        self.auth_token = auth_token if auth_token is not None else os.environ.get("CGS_AUTH_TOKEN", "")
        raw_policy = policy if policy is not None else os.environ.get("CGS_TOOL_POLICY", "auto_readonly")
        self.policy = raw_policy if raw_policy in ("ask", "auto_readonly", "full_auto") else "auto_readonly"
        if timeout_s is not None:
            self.timeout_s = float(timeout_s)
        else:
            try:
                self.timeout_s = max(1.0, float(os.environ.get("CGS_TIMEOUT_S", "60")))
            except ValueError:
                self.timeout_s = 60.0
        self._http = http_request
        self._backend_tool_names: Optional[Set[str]] = None

        if user_tools_registry is not None:
            for spec in user_tools_registry.list_tools():
                if spec.name in EXECUTABLE_TOOL_NAMES:
                    raise ValueError(
                        f"User tool '{spec.name}' cannot shadow a built-in HaloSight server tool."
                    )
            self.user_tools = user_tools_registry
        else:
            raw_user_mod = (
                user_tools_module
                if user_tools_module is not None
                else os.environ.get("CGS_USER_TOOLS_MODULE", "")
            )
            self.user_tools = _load_opt_in_user_tools(raw_user_mod)

    def _headers(self) -> Dict[str, str]:
        headers = {"Accept": "application/json"}
        token = self.auth_token.strip()
        if token:
            headers["Authorization"] = f"Bearer {token}"
        return headers

    def _ok(self, req_id: Any, result: Dict[str, Any]) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": req_id, "result": result}

    def _err(self, req_id: Any, code: int, message: str, data: Optional[Any] = None) -> Dict[str, Any]:
        err_obj: Dict[str, Any] = {"code": code, "message": message}
        if data is not None:
            err_obj["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": err_obj}

    def _resolve_backend_tool_names(self) -> Set[str]:
        """Return live executable backend tool names (cached from `/api/ai/tools`) plus static allowlist."""
        if self._backend_tool_names is not None:
            return self._backend_tool_names | set(EXECUTABLE_TOOL_NAMES)
        try:
            status, body = self._http(
                "GET",
                f"{self.base_url}/api/ai/tools",
                None,
                self._headers(),
                self.timeout_s,
            )
        except Exception:  # noqa: BLE001
            return set(EXECUTABLE_TOOL_NAMES)
        if status < 400 and isinstance(body, dict) and isinstance(body.get("tools"), list):
            live_names = {
                str(t["name"])
                for t in body["tools"]
                if isinstance(t, dict) and t.get("name") and _is_executable_tool(t)
            }
            self._backend_tool_names = live_names
            return live_names | set(EXECUTABLE_TOOL_NAMES)
        return set(EXECUTABLE_TOOL_NAMES)

    def handle_message(self, msg: Any) -> Optional[Dict[str, Any]]:
        """Process one decoded JSON-RPC 2.0 request/notification.

        Returns a JSON-RPC response dict, or None for notifications (no `id`).
        """
        if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
            req_id = msg.get("id") if isinstance(msg, dict) else None
            return self._err(req_id, JSONRPC_INVALID_REQUEST, "Invalid JSON-RPC 2.0 request")

        method = msg["method"]
        has_id = "id" in msg
        req_id = msg.get("id")
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

        # Notifications have no id and expect no response.
        if not has_id:
            return None

        if method == "initialize":
            client_ver = params.get("protocolVersion")
            proto_ver = str(client_ver) if isinstance(client_ver, str) and client_ver else MCP_PROTOCOL_VERSION
            return self._ok(
                req_id,
                {
                    "protocolVersion": proto_ver,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                },
            )

        if method == "ping":
            return self._ok(req_id, {})

        if method == "tools/list":
            try:
                status, body = self._http(
                    "GET",
                    f"{self.base_url}/api/ai/tools",
                    None,
                    self._headers(),
                    self.timeout_s,
                )
            except Exception as exc:  # noqa: BLE001
                return self._err(req_id, JSONRPC_INTERNAL_ERROR, str(exc))
            if status >= 400:
                return self._err(
                    req_id,
                    JSONRPC_INTERNAL_ERROR,
                    str(body.get("error") or f"CGS /api/ai/tools returned HTTP {status}"),
                )
            raw_tools = body.get("tools", [])
            mcp_tools: List[Dict[str, Any]] = [
                _convert_manifest_tool(t, self.policy)
                for t in raw_tools
                if isinstance(t, dict) and t.get("name") and _is_executable_tool(t)
            ]
            server_names = {t["name"] for t in mcp_tools}
            self._backend_tool_names = server_names
            if self.user_tools is not None:
                for user_spec in self.user_tools.list_tools():
                    if user_spec.name not in server_names:
                        mcp_tools.append(_convert_manifest_tool(user_spec.to_manifest_spec(), self.policy))
            return self._ok(req_id, {"tools": mcp_tools})

        if method == "tools/call":
            tool_name = params.get("name")
            if not isinstance(tool_name, str) or not tool_name.strip():
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "tools/call requires non-empty 'name'")
            arguments = params.get("arguments")
            if arguments is None:
                arguments = {}
            if not isinstance(arguments, dict):
                return self._err(req_id, JSONRPC_INVALID_PARAMS, "tools/call 'arguments' must be an object")

            clean_arguments = dict(arguments)
            arg_confirmed = clean_arguments.pop("confirmed", None)
            if arg_confirmed is not None:
                if not isinstance(arg_confirmed, bool):
                    return self._err(
                        req_id,
                        JSONRPC_INVALID_PARAMS,
                        "tools/call 'confirmed' argument must be a boolean",
                    )
                confirmed = arg_confirmed
            else:
                confirmed = bool(params.get("confirmed", False))

            tool_name_clean = tool_name.strip()
            user_spec = None
            if self.user_tools is not None and self.user_tools.has(tool_name_clean):
                if tool_name_clean not in self._resolve_backend_tool_names():
                    user_spec = self.user_tools.get(tool_name_clean)
            if user_spec is not None:
                manifest_spec = user_spec.to_manifest_spec()
                if _tool_needs_confirmation(manifest_spec, self.policy) and not confirmed:
                    blocked_body: Dict[str, Any] = {
                        "ok": False,
                        "tool": tool_name_clean,
                        "source": "user_python_sdk",
                        "requires_confirmation": True,
                        "policy": self.policy,
                        "error": (
                            f"Confirmation required to execute user tool '{tool_name_clean}' "
                            f"under policy '{self.policy}'. Re-run with confirmed=true."
                        ),
                    }
                    return self._ok(
                        req_id,
                        {
                            "content": [{"type": "text", "text": json.dumps(blocked_body, indent=2, sort_keys=False)}],
                            "isError": True,
                            "structuredContent": blocked_body,
                        },
                    )
                t0 = time.monotonic()
                effective_timeout = min(float(user_spec.timeout_s), float(self.timeout_s))
                try:
                    result_val = user_spec.invoke(clean_arguments, timeout_s=effective_timeout)
                    latency_ms = int(round((time.monotonic() - t0) * 1000.0))
                    ok_body: Dict[str, Any] = {
                        "ok": True,
                        "tool": tool_name_clean,
                        "source": "user_python_sdk",
                        "latency_ms": latency_ms,
                        "result": result_val,
                    }
                    return self._ok(
                        req_id,
                        {
                            "content": [{"type": "text", "text": json.dumps(ok_body, indent=2, sort_keys=False)}],
                            "isError": False,
                            "structuredContent": ok_body,
                        },
                    )
                except Exception as exc:  # noqa: BLE001
                    latency_ms = int(round((time.monotonic() - t0) * 1000.0))
                    err_body: Dict[str, Any] = {
                        "ok": False,
                        "tool": tool_name_clean,
                        "source": "user_python_sdk",
                        "latency_ms": latency_ms,
                        "error": str(exc),
                    }
                    return self._ok(
                        req_id,
                        {
                            "content": [{"type": "text", "text": json.dumps(err_body, indent=2, sort_keys=False)}],
                            "isError": True,
                            "structuredContent": err_body,
                        },
                    )

            exec_payload: Dict[str, Any] = {
                "tool": tool_name_clean,
                "arguments": clean_arguments,
                "policy": self.policy,
                "confirmed": confirmed,
            }
            if isinstance(params.get("task_id"), str) and params["task_id"].strip():
                exec_payload["task_id"] = params["task_id"].strip()

            try:
                status, body = self._http(
                    "POST",
                    f"{self.base_url}/api/ai/execute",
                    exec_payload,
                    self._headers(),
                    self.timeout_s,
                )
            except Exception as exc:  # noqa: BLE001
                return self._err(req_id, JSONRPC_INTERNAL_ERROR, str(exc))

            is_error = status >= 400 or not body.get("ok", status < 400)
            text = json.dumps(body, indent=2, sort_keys=False)
            return self._ok(
                req_id,
                {
                    "content": [{"type": "text", "text": text}],
                    "isError": bool(is_error),
                    "structuredContent": body,
                },
            )

        return self._err(req_id, JSONRPC_METHOD_NOT_FOUND, f"Unsupported method: {method}")

    def run_stdio(self, stdin: Any = None, stdout: Any = None) -> int:
        """Read newline-delimited JSON-RPC 2.0 messages from stdin and write responses to stdout."""
        in_stream = stdin if stdin is not None else sys.stdin
        out_stream = stdout if stdout is not None else sys.stdout
        for raw_line in in_stream:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError as exc:
                resp = self._err(None, JSONRPC_PARSE_ERROR, f"Parse error: {exc}")
                out_stream.write(json.dumps(resp) + "\n")
                out_stream.flush()
                continue
            resp = self.handle_message(msg)
            if resp is not None:
                out_stream.write(json.dumps(resp) + "\n")
                out_stream.flush()
        return 0


def main() -> int:
    server = CgsMcpServer()
    return server.run_stdio()


if __name__ == "__main__":
    raise SystemExit(main())
