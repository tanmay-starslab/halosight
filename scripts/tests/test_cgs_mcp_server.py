"""Unit tests for scripts/cgs_mcp_server.py (stdio JSON-RPC 2.0 MCP bridge)."""

from __future__ import annotations

import http.server
import io
import json
import sys
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import cgs_mcp_server as mcp  # noqa: E402


class MockHttpClient:
    def __init__(self, routes: Dict[Tuple[str, str], Tuple[int, Dict[str, Any]]]) -> None:
        self.routes = routes
        self.calls: List[Tuple[str, str, Optional[Dict[str, Any]], Dict[str, str]]] = []

    def __call__(
        self,
        method: str,
        url: str,
        payload: Optional[Dict[str, Any]],
        headers: Dict[str, str],
        timeout_s: float,
    ) -> Tuple[int, Dict[str, Any]]:
        self.calls.append((method, url, payload, headers))
        if (method, url) in self.routes:
            return self.routes[(method, url)]
        return 404, {"error": f"unmocked route {method} {url}"}


def test_initialize_and_ping_and_notification() -> None:
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=MockHttpClient({}))

    init_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26"},
        }
    )
    assert init_resp is not None
    assert init_resp["id"] == 1
    assert init_resp["result"]["protocolVersion"] == "2025-03-26"
    assert init_resp["result"]["serverInfo"]["name"] == "cosmic-gas-studio-mcp"
    assert "tools" in init_resp["result"]["capabilities"]

    # Notification (no id) returns None
    notif = server.handle_message({"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert notif is None

    ping = server.handle_message({"jsonrpc": "2.0", "id": 2, "method": "ping"})
    assert ping == {"jsonrpc": "2.0", "id": 2, "result": {}}


def test_tools_list_bridges_get_api_ai_tools_with_auth() -> None:
    mock = MockHttpClient(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (
                200,
                {
                    "schema_version": "2025-03-26",
                    "mcp_compatible": True,
                    "tools": [
                        {
                            "name": "raycast",
                            "title": "Cast Sightline Ray",
                            "description": "Cast a physical sightline.",
                            "input_schema": {
                                "type": "object",
                                "properties": {"impact_kpc": {"type": "number"}},
                                "required": ["impact_kpc"],
                            },
                        },
                        {
                            "name": "tng_spectra_catalog",
                            "description": "List SALSA TNG spectra.",
                            "input_schema": {"type": "object", "properties": {}},
                        },
                    ],
                },
            )
        }
    )
    server = mcp.CgsMcpServer(
        base_url="http://127.0.0.1:8790/",
        auth_token="secret-token",
        http_request=mock,
    )

    resp = server.handle_message({"jsonrpc": "2.0", "id": "list-1", "method": "tools/list"})
    assert resp is not None
    tools = resp["result"]["tools"]
    assert [t["name"] for t in tools] == ["raycast", "tng_spectra_catalog"]
    assert tools[0]["inputSchema"]["required"] == ["impact_kpc"]
    assert mock.calls[0][3]["Authorization"] == "Bearer secret-token"


def test_tools_call_bridges_post_api_ai_execute_and_handles_policy_block() -> None:
    mock = MockHttpClient(
        {
            ("POST", "http://127.0.0.1:8790/api/ai/execute"): (
                200,
                {
                    "ok": True,
                    "tool": "export_citations",
                    "latency_ms": 3,
                    "result": {"format": "bibtex", "content": "@article{cgs2026}"},
                },
            )
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="auto_readonly", http_request=mock)

    resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {"name": "export_citations", "arguments": {"format": "bibtex"}},
        }
    )
    assert resp is not None
    assert resp["result"]["isError"] is False
    assert resp["result"]["structuredContent"]["ok"] is True
    assert "@article{cgs2026}" in resp["result"]["content"][0]["text"]
    sent_payload = mock.calls[0][2]
    assert sent_payload is not None
    assert sent_payload["tool"] == "export_citations"
    assert sent_payload["policy"] == "auto_readonly"

    # Policy 409 Conflict -> MCP tool response with isError=True
    blocked_mock = MockHttpClient(
        {
            ("POST", "http://127.0.0.1:8790/api/ai/execute"): (
                409,
                {"ok": False, "requires_confirmation": True, "error": "Confirmation required"},
            )
        }
    )
    blocked_server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=blocked_mock)
    blocked = blocked_server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {"name": "save_artifact", "arguments": {"name": "x.txt", "format": "text", "content": "hi"}},
        }
    )
    assert blocked is not None
    assert blocked["result"]["isError"] is True
    assert blocked["result"]["structuredContent"]["requires_confirmation"] is True


def test_stdio_loop_and_error_handling() -> None:
    mock = MockHttpClient(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []}),
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=mock)
    stdin = io.StringIO(
        "\n".join(
            [
                "{not valid json",
                json.dumps({"jsonrpc": "2.0", "id": 1, "method": "unknown/method"}),
                json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
                json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            ]
        )
        + "\n"
    )
    stdout = io.StringIO()
    rc = server.run_stdio(stdin=stdin, stdout=stdout)
    assert rc == 0

    lines = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    assert len(lines) == 3
    assert lines[0]["error"]["code"] == mcp.JSONRPC_PARSE_ERROR
    assert lines[1]["error"]["code"] == mcp.JSONRPC_METHOD_NOT_FOUND
    assert lines[2]["id"] == 2
    assert lines[2]["result"] == {"tools": []}


def test_tools_list_filters_non_executable_tools_and_exposes_confirmed_argument() -> None:
    mock = MockHttpClient(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (
                200,
                {
                    "tools": [
                        {
                            "name": "raycast",
                            "description": "Cast ray.",
                            "read_only": True,
                            "requires_confirmation": False,
                            "executable": True,
                            "input_schema": {"type": "object", "properties": {"impact_kpc": {"type": "number"}}},
                        },
                        {
                            "name": "tng_spectra",
                            "description": "Non-executable manifest tool.",
                            "read_only": True,
                            "requires_confirmation": True,
                            "executable": False,
                            "input_schema": {"type": "object", "properties": {}},
                        },
                        {
                            "name": "field_map",
                            "description": "Non-executable tool without executable flag.",
                            "read_only": True,
                            "requires_confirmation": False,
                            "input_schema": {"type": "object", "properties": {}},
                        },
                        {
                            "name": "survey_catalog",
                            "description": "Heavy survey.",
                            "read_only": True,
                            "requires_confirmation": True,
                            "executable": True,
                            "input_schema": {"type": "object", "properties": {"num_rays": {"type": "integer"}}},
                        },
                        {
                            "name": "save_artifact",
                            "description": "Mutating artifact save.",
                            "read_only": False,
                            "requires_confirmation": False,
                            "executable": True,
                            "input_schema": {"type": "object", "properties": {"name": {"type": "string"}}},
                        },
                    ]
                },
            )
        }
    )

    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="auto_readonly", http_request=mock)
    resp = server.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert resp is not None
    tools = {t["name"]: t for t in resp["result"]["tools"]}
    assert set(tools.keys()) == {"raycast", "survey_catalog", "save_artifact"}
    assert "confirmed" not in tools["raycast"]["inputSchema"]["properties"]
    assert tools["survey_catalog"]["inputSchema"]["properties"]["confirmed"]["type"] == "boolean"
    assert tools["save_artifact"]["inputSchema"]["properties"]["confirmed"]["type"] == "boolean"

    # Under policy="ask", even read-only tools expose `confirmed` in inputSchema
    ask_server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="ask", http_request=mock)
    ask_resp = ask_server.handle_message({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert ask_resp is not None
    ask_tools = {t["name"]: t for t in ask_resp["result"]["tools"]}
    assert ask_tools["raycast"]["inputSchema"]["properties"]["confirmed"]["type"] == "boolean"


def test_tools_call_blocks_policy_override_and_extracts_confirmed_from_arguments() -> None:
    mock = MockHttpClient(
        {
            ("POST", "http://127.0.0.1:8790/api/ai/execute"): (
                200,
                {"ok": True, "tool": "save_artifact", "result": {"artifact": {"name": "a.txt"}}},
            )
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="ask", http_request=mock)

    # Untrusted client attempts to bypass `policy="ask"` with `params.policy = "full_auto"`
    resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "save_artifact",
                "policy": "full_auto",
                "arguments": {
                    "name": "a.txt",
                    "format": "text",
                    "content": "hello",
                    "confirmed": True,
                },
            },
        }
    )
    assert resp is not None
    assert resp["result"]["isError"] is False
    sent_payload = mock.calls[0][2]
    assert sent_payload is not None
    assert sent_payload["policy"] == "ask"
    assert sent_payload["confirmed"] is True
    assert "confirmed" not in sent_payload["arguments"]
    assert sent_payload["arguments"] == {"name": "a.txt", "format": "text", "content": "hello"}

    # Non-boolean `confirmed` in arguments returns JSON-RPC invalid params
    bad = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {
                "name": "save_artifact",
                "arguments": {"name": "a.txt", "confirmed": "yes"},
            },
        }
    )
    assert bad is not None
    assert bad["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS


def test_url_scheme_validation_blocks_non_http_and_missing_host() -> None:
    for bad_url in [
        "file:///etc/passwd",
        "ftp://127.0.0.1:8790",
        "javascript:alert(1)",
        "http://",
        "not-a-url",
    ]:
        with pytest.raises(ValueError):
            mcp.CgsMcpServer(base_url=bad_url)
        with pytest.raises(ValueError):
            mcp.default_http_request("GET", bad_url, None, {}, 5.0)


def test_cross_host_redirect_blocked_and_response_capped() -> None:
    class _Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/redirect-evil":
                self.send_response(302)
                self.send_header("Location", "http://example.invalid/steal-token")
                self.end_headers()
            elif self.path == "/oversized":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b"x" * (mcp.MAX_RESPONSE_BYTES + 16))
            else:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"ok": true}')

    httpd = http.server.HTTPServer(("127.0.0.1", 0), _Handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        # Cross-host redirect must be blocked (returns 302 error without following)
        status, body = mcp.default_http_request(
            "GET",
            f"http://127.0.0.1:{port}/redirect-evil",
            None,
            {"Authorization": "Bearer super-secret"},
            5.0,
        )
        assert status == 302
        assert "Blocked cross-host redirect" in str(body.get("error", ""))

        # Oversized response (> 8 MiB) must raise RuntimeError
        with pytest.raises(RuntimeError, match="exceeded"):
            mcp.default_http_request(
                "GET",
                f"http://127.0.0.1:{port}/oversized",
                None,
                {},
                5.0,
            )
    finally:
        httpd.shutdown()
        httpd.server_close()
