"""Unit tests for scripts/cgs_mcp_server.py (stdio JSON-RPC 2.0 MCP bridge)."""

from __future__ import annotations

import io
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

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
