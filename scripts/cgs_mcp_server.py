#!/usr/bin/env python3
"""Zero-dependency Python 3 stdio JSON-RPC 2.0 MCP bridge for Cosmic Gas Studio.

Bridges external MCP clients (Orca, Claude Code, Codex, Antigravity) to a running
Cosmic Gas Studio server (`CGS_URL`, default `http://127.0.0.1:8790`) via:
  - `GET /api/ai/tools`    -> MCP `tools/list`
  - `POST /api/ai/execute` -> MCP `tools/call`

Environment variables:
  - `CGS_URL`         Base URL of the CGS server (default: http://127.0.0.1:8790)
  - `CGS_AUTH_TOKEN`  Optional Bearer token if the CGS server requires auth
  - `CGS_TOOL_POLICY` Execution policy: ask | auto_readonly | full_auto (default: auto_readonly)
  - `CGS_TIMEOUT_S`   HTTP request timeout in seconds (default: 60)
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

MCP_PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "cosmic-gas-studio-mcp"
SERVER_VERSION = "0.1.0"

JSONRPC_PARSE_ERROR = -32700
JSONRPC_INVALID_REQUEST = -32600
JSONRPC_METHOD_NOT_FOUND = -32601
JSONRPC_INVALID_PARAMS = -32602
JSONRPC_INTERNAL_ERROR = -32603

HttpRequester = Callable[[str, str, Optional[Dict[str, Any]], Dict[str, str], float], Tuple[int, Dict[str, Any]]]


def default_http_request(
    method: str,
    url: str,
    payload: Optional[Dict[str, Any]],
    headers: Dict[str, str],
    timeout_s: float,
) -> Tuple[int, Dict[str, Any]]:
    """Perform an HTTP request using Python stdlib urllib only."""
    data = None
    req_headers = dict(headers)
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            body = json.loads(raw) if raw.strip() else {}
            return int(resp.status), body if isinstance(body, dict) else {"result": body}
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            body = json.loads(raw) if raw.strip() else {"error": str(err)}
        except json.JSONDecodeError:
            body = {"error": raw or str(err)}
        return int(err.code), body if isinstance(body, dict) else {"error": str(body)}
    except urllib.error.URLError as err:
        raise RuntimeError(f"Unable to reach Cosmic Gas Studio at {url}: {err.reason}") from err


def _convert_manifest_tool(spec: Dict[str, Any]) -> Dict[str, Any]:
    """Convert a CGS `/api/ai/tools` tool spec to an MCP Tool descriptor."""
    schema = spec.get("input_schema")
    if not isinstance(schema, dict):
        schema = {"type": "object", "properties": {}}
    return {
        "name": str(spec.get("name", "")),
        "description": str(spec.get("description") or spec.get("title") or ""),
        "inputSchema": schema,
    }


class CgsMcpServer:
    """Stateless JSON-RPC 2.0 MCP server delegating to a live CGS HTTP backend."""

    def __init__(
        self,
        base_url: Optional[str] = None,
        auth_token: Optional[str] = None,
        policy: Optional[str] = None,
        timeout_s: Optional[float] = None,
        http_request: HttpRequester = default_http_request,
    ) -> None:
        raw_url = base_url if base_url is not None else os.environ.get("CGS_URL", "http://127.0.0.1:8790")
        self.base_url = raw_url.rstrip("/")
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
                _convert_manifest_tool(t) for t in raw_tools if isinstance(t, dict) and t.get("name")
            ]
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

            exec_payload: Dict[str, Any] = {
                "tool": tool_name.strip(),
                "arguments": arguments,
                "policy": params.get("policy") or self.policy,
                "confirmed": bool(params.get("confirmed", False)),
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
