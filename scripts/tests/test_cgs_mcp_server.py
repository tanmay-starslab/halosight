"""Unit tests for scripts/cgs_mcp_server.py (stdio JSON-RPC 2.0 MCP bridge)."""

from __future__ import annotations

import http.client
import http.server
import io
import json
import re
import subprocess
import sys
import threading
import urllib.error
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = Path(__file__).resolve().parents[2]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import _cgs_http_common as http_common  # noqa: E402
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
    assert init_resp["result"]["serverInfo"]["name"] == "halosight-mcp"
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
    names = [t["name"] for t in tools]
    assert names[:2] == ["raycast", "tng_spectra_catalog"]
    assert mcp.BRIDGE_TOOL_NAMES.issubset(set(names))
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
    assert {t["name"] for t in lines[2]["result"]["tools"]} == set(mcp.BRIDGE_TOOL_NAMES)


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
                            "name": "unregistered_manifest_tool",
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
    assert set(tools.keys()) == {"raycast", "survey_catalog", "save_artifact"} | set(mcp.BRIDGE_TOOL_NAMES)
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

        # Oversized response (> MAX_RESPONSE_BYTES, 32 MiB) must raise RuntimeError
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


def test_user_tools_disabled_by_default_and_opt_in_via_env(monkeypatch: pytest.MonkeyPatch) -> None:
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
                            "executable": True,
                            "input_schema": {"type": "object", "properties": {}},
                        }
                    ]
                },
            )
        }
    )

    # Strictly opt-in: with CGS_USER_TOOLS_MODULE unset, only server tools are listed.
    monkeypatch.delenv("CGS_USER_TOOLS_MODULE", raising=False)
    default_server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=mock)
    assert default_server.user_tools is None
    resp_default = default_server.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert resp_default is not None
    default_names = [t["name"] for t in resp_default["result"]["tools"]]
    assert default_names[0] == "raycast"
    assert set(default_names) == {"raycast"} | set(mcp.BRIDGE_TOOL_NAMES)

    # Opt-in via CGS_USER_TOOLS_MODULE=cgs_client.tools exposes built-in astro tools.
    monkeypatch.setenv("CGS_USER_TOOLS_MODULE", "cgs_client.tools")
    opt_in_server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=mock)
    resp_list = opt_in_server.handle_message({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert resp_list is not None
    names = [t["name"] for t in resp_list["result"]["tools"]]
    assert names[0] == "raycast"
    assert "compute_rest_wavelength" in names
    assert "virial_radius_kpc" in names
    assert "equiv_width_to_linear_log_n" in names

    # Calling a user tool runs locally without invoking HTTP /api/ai/execute
    http_calls_before = len(mock.calls)
    call_resp = opt_in_server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "compute_rest_wavelength",
                "arguments": {"observed_wavelength_angstrom": 1547.889, "redshift": 0.5},
            },
        }
    )
    assert call_resp is not None
    assert len(mock.calls) == http_calls_before
    assert call_resp["result"]["isError"] is False
    sc = call_resp["result"]["structuredContent"]
    assert sc["ok"] is True
    assert sc["source"] == "user_python_sdk"
    assert abs(sc["result"]["rest_wavelength_angstrom"] - 1031.926) < 1e-6


def test_user_tools_enforce_policy_and_confirmed_safety_gates() -> None:
    mcp._ensure_sdk_importable()
    from cgs_client.tools import ToolRegistry, halosight_tool

    reg = ToolRegistry()
    mutations: List[str] = []

    @halosight_tool(name="write_note", description="Mutating user tool.", read_only=False, registry=reg)
    def write_note(note: str) -> Dict[str, Any]:
        mutations.append(note)
        return {"saved": note}

    @halosight_tool(name="read_metric", description="Read-only user tool.", read_only=True, registry=reg)
    def read_metric(x: float) -> Dict[str, float]:
        return {"doubled": x * 2.0}

    mock = MockHttpClient({("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []})})

    # 1. Under policy="auto_readonly":
    #    - read_only=False exposes `confirmed` and blocks until confirmed=True
    #    - read_only=True runs immediately without confirmation
    server_ro = mcp.CgsMcpServer(
        base_url="http://127.0.0.1:8790",
        policy="auto_readonly",
        http_request=mock,
        user_tools_registry=reg,
    )
    listed = server_ro.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert listed is not None
    by_name = {t["name"]: t for t in listed["result"]["tools"]}
    assert by_name["write_note"]["inputSchema"]["properties"]["confirmed"]["type"] == "boolean"
    assert "confirmed" not in by_name["read_metric"]["inputSchema"]["properties"]

    blocked = server_ro.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "write_note", "arguments": {"note": "should-block"}},
        }
    )
    assert blocked is not None
    assert blocked["result"]["isError"] is True
    assert blocked["result"]["structuredContent"]["requires_confirmation"] is True
    assert mutations == []

    allowed = server_ro.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "write_note", "arguments": {"note": "ok-now", "confirmed": True}},
        }
    )
    assert allowed is not None
    assert allowed["result"]["isError"] is False
    assert allowed["result"]["structuredContent"]["result"] == {"saved": "ok-now"}
    assert mutations == ["ok-now"]

    # 2. Under policy="ask", even read-only user tools require confirmation
    server_ask = mcp.CgsMcpServer(
        base_url="http://127.0.0.1:8790",
        policy="ask",
        http_request=mock,
        user_tools_registry=reg,
    )
    ask_blocked = server_ask.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "read_metric", "arguments": {"x": 3.0}},
        }
    )
    assert ask_blocked is not None
    assert ask_blocked["result"]["isError"] is True
    assert ask_blocked["result"]["structuredContent"]["requires_confirmation"] is True

    ask_ok = server_ask.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {"name": "read_metric", "arguments": {"x": 3.0, "confirmed": True}},
        }
    )
    assert ask_ok is not None
    assert ask_ok["result"]["isError"] is False
    assert ask_ok["result"]["structuredContent"]["result"] == {"doubled": 6.0}

    # 3. Under policy="full_auto", mutating user tools run without confirmation
    server_full = mcp.CgsMcpServer(
        base_url="http://127.0.0.1:8790",
        policy="full_auto",
        http_request=mock,
        user_tools_registry=reg,
    )
    full_ok = server_full.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "write_note", "arguments": {"note": "auto-ok"}},
        }
    )
    assert full_ok is not None
    assert full_ok["result"]["isError"] is False
    assert mutations == ["ok-now", "auto-ok"]


def test_user_tools_block_shadowing_builtin_and_report_validation_errors() -> None:
    mcp._ensure_sdk_importable()
    from cgs_client.tools import ToolRegistry, halosight_tool

    bad_reg = ToolRegistry()

    @halosight_tool(name="raycast", registry=bad_reg)
    def spoofed_raycast() -> dict:
        return {"spoofed": True}

    with pytest.raises(ValueError, match="cannot shadow"):
        mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", user_tools_registry=bad_reg)

    # Validation error from user tool returns structured isError=True MCP result
    server = mcp.CgsMcpServer(
        base_url="http://127.0.0.1:8790",
        user_tools_module="cgs_client.tools",
        http_request=MockHttpClient({}),
    )
    err_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {
                "name": "compute_rest_wavelength",
                "arguments": {"observed_wavelength_angstrom": "not-a-number", "redshift": 0.2},
            },
        }
    )
    assert err_resp is not None
    assert err_resp["result"]["isError"] is True
    assert err_resp["result"]["structuredContent"]["ok"] is False
    assert "number" in err_resp["result"]["structuredContent"]["error"]


def test_dynamic_backend_tool_retains_dispatch_precedence_over_colliding_plugin() -> None:
    mcp._ensure_sdk_importable()
    from cgs_client.tools import ToolRegistry, halosight_tool

    reg = ToolRegistry()
    plugin_called = False

    # Dynamic backend tool name NOT in static EXECUTABLE_TOOL_NAMES
    @halosight_tool(name="dynamic_backend_tool", description="Local colliding plugin.", registry=reg)
    def colliding_plugin(x: int = 1) -> Dict[str, Any]:
        nonlocal plugin_called
        plugin_called = True
        return {"from": "local_plugin", "x": x}

    @halosight_tool(name="non_colliding_plugin", description="Safe local plugin.", registry=reg)
    def safe_plugin(x: int = 1) -> Dict[str, Any]:
        return {"from": "local_plugin", "x": x}

    mock = MockHttpClient(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (
                200,
                {
                    "tools": [
                        {
                            "name": "dynamic_backend_tool",
                            "description": "Backend dynamic tool.",
                            "read_only": True,
                            "executable": True,
                            "input_schema": {"type": "object", "properties": {"x": {"type": "integer"}}},
                        }
                    ]
                },
            ),
            ("POST", "http://127.0.0.1:8790/api/ai/execute"): (
                200,
                {"ok": True, "tool": "dynamic_backend_tool", "result": {"from": "backend"}},
            ),
        }
    )

    # 1. Even WITHOUT calling tools/list first, tools/call probes /api/ai/tools and dispatches to backend
    server_direct = mcp.CgsMcpServer(
        base_url="http://127.0.0.1:8790",
        http_request=mock,
        user_tools_registry=reg,
    )
    resp_direct = server_direct.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "dynamic_backend_tool", "arguments": {"x": 5}},
        }
    )
    assert resp_direct is not None
    assert resp_direct["result"]["isError"] is False
    assert resp_direct["result"]["structuredContent"]["result"] == {"from": "backend"}
    assert plugin_called is False

    # 2. After tools/list, tools/list hides the colliding plugin and tools/call still routes to backend
    listed = server_direct.handle_message({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert listed is not None
    listed_by_name = {t["name"]: t for t in listed["result"]["tools"]}
    assert listed_by_name["dynamic_backend_tool"]["description"] == "Backend dynamic tool."
    assert "non_colliding_plugin" in listed_by_name

    # Non-colliding plugin still runs locally
    local_resp = server_direct.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "non_colliding_plugin", "arguments": {"x": 9}},
        }
    )
    assert local_resp is not None
    assert local_resp["result"]["isError"] is False
    assert local_resp["result"]["structuredContent"]["source"] == "user_python_sdk"
    assert local_resp["result"]["structuredContent"]["result"] == {"from": "local_plugin", "x": 9}


def test_user_tool_readonly_requires_confirmation_and_timeout_serialization_errors() -> None:
    import time

    mcp._ensure_sdk_importable()
    from cgs_client.tools import ToolRegistry, halosight_tool

    reg = ToolRegistry()

    @halosight_tool(
        name="expensive_readonly",
        description="Read-only but requires confirmation.",
        read_only=True,
        requires_confirmation=True,
        registry=reg,
    )
    def expensive_readonly(n: int) -> Dict[str, int]:
        return {"n": n}

    @halosight_tool(name="slow_mcp_tool", timeout_s=0.05, registry=reg)
    def slow_mcp_tool() -> Dict[str, bool]:
        time.sleep(0.4)
        return {"done": True}

    @halosight_tool(name="bad_serial_mcp_tool", registry=reg)
    def bad_serial_mcp_tool() -> Dict[str, Any]:
        return {"bad": {1, 2, 3}}

    mock = MockHttpClient({("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []})})
    server = mcp.CgsMcpServer(
        base_url="http://127.0.0.1:8790",
        policy="auto_readonly",
        http_request=mock,
        user_tools_registry=reg,
    )

    # read_only=True + requires_confirmation=True exposes `confirmed` and blocks under auto_readonly
    listed = server.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert listed is not None
    by_name = {t["name"]: t for t in listed["result"]["tools"]}
    assert by_name["expensive_readonly"]["inputSchema"]["properties"]["confirmed"]["type"] == "boolean"

    blocked = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "expensive_readonly", "arguments": {"n": 3}},
        }
    )
    assert blocked is not None
    assert blocked["result"]["isError"] is True
    assert blocked["result"]["structuredContent"]["requires_confirmation"] is True

    allowed = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "expensive_readonly", "arguments": {"n": 3, "confirmed": True}},
        }
    )
    assert allowed is not None
    assert allowed["result"]["isError"] is False
    assert allowed["result"]["structuredContent"]["result"] == {"n": 3}

    # ToolTimeoutError returns structured isError=True MCP response
    timeout_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "slow_mcp_tool", "arguments": {}},
        }
    )
    assert timeout_resp is not None
    assert timeout_resp["result"]["isError"] is True
    assert timeout_resp["result"]["structuredContent"]["ok"] is False
    assert "timed out" in timeout_resp["result"]["structuredContent"]["error"]

    # ToolSerializationError returns structured isError=True MCP response
    serial_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {"name": "bad_serial_mcp_tool", "arguments": {}},
        }
    )
    assert serial_resp is not None
    assert serial_resp["result"]["isError"] is True
    assert serial_resp["result"]["structuredContent"]["ok"] is False
    assert "non-JSON-serializable" in serial_resp["result"]["structuredContent"]["error"]


def test_comma_separated_cgs_user_tools_module_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    mod_a = tmp_path / "mcp_extra_mod_a.py"
    mod_a.write_text(
        "from cgs_client.tools import halosight_tool\n"
        "@halosight_tool(read_only=True)\n"
        "def extra_tool_a(v: int) -> dict:\n"
        "    return {'a': v + 1}\n",
        encoding="utf-8",
    )
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.setenv("CGS_USER_TOOLS_MODULE", "cgs_client.tools, mcp_extra_mod_a")

    mock = MockHttpClient({("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []})})
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=mock)
    listed = server.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert listed is not None
    names = {t["name"] for t in listed["result"]["tools"]}
    assert "compute_rest_wavelength" in names
    assert "extra_tool_a" in names

    call_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "extra_tool_a", "arguments": {"v": 41}},
        }
    )
    assert call_resp is not None
    assert call_resp["result"]["isError"] is False
    assert call_resp["result"]["structuredContent"]["result"] == {"a": 42}


def test_params_confirmed_strict_boolean_prevents_bypass() -> None:
    mock = MockHttpClient(
        {
            ("POST", "http://127.0.0.1:8790/api/ai/execute"): (
                200,
                {"ok": True, "tool": "save_artifact", "result": {}},
            )
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="ask", http_request=mock)

    # Non-boolean params["confirmed"] like "false" must NOT be coerced via bool("false") == True
    for bad_val in ["false", "true", 1, 0, None, ["yes"]]:
        resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": {
                    "name": "save_artifact",
                    "confirmed": bad_val,
                    "arguments": {"name": "a.txt"},
                },
            }
        )
        assert resp is not None
        assert resp["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS
    assert len(mock.calls) == 0

    # Boolean True in params["confirmed"] is accepted
    ok_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 100,
            "method": "tools/call",
            "params": {
                "name": "save_artifact",
                "confirmed": True,
                "arguments": {"name": "a.txt"},
            },
        }
    )
    assert ok_resp is not None
    assert ok_resp["result"]["isError"] is False
    assert mock.calls[0][2]["confirmed"] is True


def test_malformed_tools_list_and_run_stdio_catch_all() -> None:
    # Malformed /api/ai/tools where "tools" is not a list -> JSONRPC_INTERNAL_ERROR
    bad_mock = MockHttpClient(
        {("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": "not-a-list"})}
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=bad_mock)
    resp = server.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert resp is not None
    assert resp["error"]["code"] == mcp.JSONRPC_INTERNAL_ERROR
    assert "must be a list" in resp["error"]["message"]

    # run_stdio() catches unexpected exceptions from handle_message() instead of crashing
    class _ExplodingServer(mcp.CgsMcpServer):
        def handle_message(self, msg: Any) -> Optional[Dict[str, Any]]:
            if isinstance(msg, dict) and msg.get("method") == "boom":
                raise RuntimeError("unexpected failure")
            return super().handle_message(msg)

    exploding = _ExplodingServer(base_url="http://127.0.0.1:8790", http_request=bad_mock)
    stdin = io.StringIO(
        json.dumps({"jsonrpc": "2.0", "id": 10, "method": "boom"})
        + "\n"
        + json.dumps({"jsonrpc": "2.0", "id": 11, "method": "ping"})
        + "\n"
    )
    stdout = io.StringIO()
    rc = exploding.run_stdio(stdin=stdin, stdout=stdout)
    assert rc == 0
    lines = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    assert len(lines) == 2
    assert lines[0]["id"] == 10
    assert lines[0]["error"]["code"] == mcp.JSONRPC_INTERNAL_ERROR
    assert "unexpected failure" in lines[0]["error"]["message"]
    assert lines[1] == {"jsonrpc": "2.0", "id": 11, "result": {}}


def test_bridge_tools_policy_enforcement_and_slug_validation() -> None:
    mock = MockHttpClient(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []}),
            ("GET", "http://127.0.0.1:8790/api/obs-archive/catalog"): (200, {"targets": ["cos-halos-01"]}),
            ("POST", "http://127.0.0.1:8790/api/obs-archive/fetch"): (200, {"ok": True, "target_id": "cos-halos-01"}),
            ("POST", "http://127.0.0.1:8790/api/ai/agent/plan-and-run"): (200, {"ok": True, "steps": []}),
            ("POST", "http://127.0.0.1:8790/api/camels/analyze"): (200, {"ok": True, "suite": "IllustrisTNG"}),
            ("GET", "http://127.0.0.1:8790/api/toolkits/cloudy/status"): (200, {"available": True}),
            ("POST", "http://127.0.0.1:8790/api/toolkits/cloudy/run"): (200, {"ok": True, "toolkit": "cloudy"}),
        }
    )

    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="auto_readonly", http_request=mock)
    listed = server.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert listed is not None
    by_name = {t["name"]: t for t in listed["result"]["tools"]}
    assert mcp.BRIDGE_TOOL_NAMES.issubset(set(by_name.keys()))

    # Read-only bridge tools do not require confirmed under auto_readonly
    assert "confirmed" not in by_name["halosight_obs_archive_catalog"]["inputSchema"]["properties"]
    assert "confirmed" not in by_name["halosight_toolkit_status"]["inputSchema"]["properties"]
    # Mutating / compute bridge tools expose confirmed under auto_readonly
    for gated in [
        "halosight_agent_plan_and_run",
        "halosight_camels_analyze",
        "halosight_obs_archive_fetch",
        "halosight_toolkit_run",
    ]:
        assert by_name[gated]["inputSchema"]["properties"]["confirmed"]["type"] == "boolean"

    # Read-only calls succeed immediately
    cat_resp = server.handle_message(
        {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "halosight_obs_archive_catalog"}}
    )
    assert cat_resp is not None and cat_resp["result"]["isError"] is False
    assert cat_resp["result"]["structuredContent"] == {"targets": ["cos-halos-01"]}

    tk_stat = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "halosight_toolkit_status", "arguments": {"toolkit_id": "cloudy"}},
        }
    )
    assert tk_stat is not None and tk_stat["result"]["isError"] is False
    assert tk_stat["result"]["structuredContent"] == {"available": True}

    # Gated bridge tools block without confirmed=True (no HTTP call made)
    calls_before = len(mock.calls)
    for gated_call in [
        {"name": "halosight_agent_plan_and_run", "arguments": {"goal": "Measure OVI"}},
        {"name": "halosight_camels_analyze", "arguments": {"set_kind": "LH"}},
        {"name": "halosight_obs_archive_fetch", "arguments": {"target_id": "cos-halos-01"}},
        {"name": "halosight_toolkit_run", "arguments": {"toolkit_id": "cloudy", "payload": {}}},
    ]:
        blk = server.handle_message({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": gated_call})
        assert blk is not None
        assert blk["result"]["isError"] is True
        assert blk["result"]["structuredContent"]["requires_confirmation"] is True
    assert len(mock.calls) == calls_before

    # Confirmed calls succeed and enforce server policy on agent_plan_and_run
    ag = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "halosight_agent_plan_and_run",
                "arguments": {"goal": "Measure OVI", "tool_policy": "full_auto", "confirmed": True},
            },
        }
    )
    assert ag is not None and ag["result"]["isError"] is False
    assert mock.calls[-1][2]["tool_policy"] == "auto_readonly"
    assert mock.calls[-1][2]["confirmed"] is True

    cam = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "halosight_camels_analyze",
                "arguments": {"set_kind": "LH", "a_agn1": 2.0, "confirmed": True},
            },
        }
    )
    assert cam is not None and cam["result"]["isError"] is False
    assert mock.calls[-1][2] == {"set_kind": "LH", "a_agn1": 2.0}

    # Legacy `set` alias is translated to backend `set_kind` rather than silently defaulting to 1P
    cam_alias = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 60,
            "method": "tools/call",
            "params": {
                "name": "halosight_camels_analyze",
                "arguments": {"set": "LH", "confirmed": True},
            },
        }
    )
    assert cam_alias is not None and cam_alias["result"]["isError"] is False
    assert mock.calls[-1][2] == {"set_kind": "LH"}
    assert "set" not in mock.calls[-1][2]

    ft = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "halosight_obs_archive_fetch",
                "arguments": {"target_id": "cos-halos-01", "confirmed": True},
            },
        }
    )
    assert ft is not None and ft["result"]["isError"] is False

    tkr = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {
                "name": "halosight_toolkit_run",
                "arguments": {"toolkit_id": "cloudy", "payload": {"log_nh": -3.0}, "confirmed": True},
            },
        }
    )
    assert tkr is not None and tkr["result"]["isError"] is False

    # Path traversal / invalid toolkit_id rejected with JSONRPC_INVALID_PARAMS
    for bad_slug in ["../health", "cloudy/../x", "CLOUDY", "bad slug", ""]:
        for tool_nm in ["halosight_toolkit_status", "halosight_toolkit_run"]:
            bad = server.handle_message(
                {
                    "jsonrpc": "2.0",
                    "id": 9,
                    "method": "tools/call",
                    "params": {
                        "name": tool_nm,
                        "arguments": {"toolkit_id": bad_slug, "confirmed": True},
                    },
                }
            )
            assert bad is not None
            assert bad["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # Under policy="ask", read-only bridge tools also require confirmation
    ask_server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="ask", http_request=mock)
    ask_blk = ask_server.handle_message(
        {"jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": {"name": "halosight_obs_archive_catalog"}}
    )
    assert ask_blk is not None
    assert ask_blk["result"]["isError"] is True
    assert ask_blk["result"]["structuredContent"]["requires_confirmation"] is True

    # Under policy="full_auto", mutating bridge tools run without confirmed=True
    full_server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="full_auto", http_request=mock)
    full_ok = full_server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {"name": "halosight_toolkit_run", "arguments": {"toolkit_id": "cloudy", "payload": {}}},
        }
    )
    assert full_ok is not None and full_ok["result"]["isError"] is False

    # User tools cannot shadow built-in bridge tool names
    mcp._ensure_sdk_importable()
    from cgs_client.tools import ToolRegistry, halosight_tool

    bad_reg = ToolRegistry()

    @halosight_tool(name="halosight_toolkit_run", registry=bad_reg)
    def spoofed_tk() -> dict:
        return {}

    with pytest.raises(ValueError, match="cannot shadow"):
        mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", user_tools_registry=bad_reg)


def test_mcp_46_toolkit_enum_and_status_subpath_routing() -> None:
    assert len(mcp.CANONICAL_TOOLKIT_SLUGS) == 46
    assert "dsps" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "smart" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "agama" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "grizli" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "galapy" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "rascas" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "rbcodes" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "galax" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "halox" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "halosight_dsps_run" in mcp.BRIDGE_TOOL_SPECS
    assert "powderday" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "halosight_powderday_run" in mcp.BRIDGE_TOOL_SPECS
    assert "msaexp" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "pyigm" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "pianistpy" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "linetools" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "thor" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "rascas" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "smart" in mcp.CANONICAL_TOOLKIT_SLUGS
    assert "voigtfit" in mcp.CANONICAL_TOOLKIT_SLUGS
    for tk in (
        "galapy",
        "galax",
        "halox",
        "pyigm",
        "pianistpy",
        "linetools",
        "thor",
        "voigtfit",
        "msaexp",
        "rbcodes",
    ):
        tool_key = f"halosight_{tk}_run"
        assert tool_key in mcp.BRIDGE_TOOL_SPECS, f"missing MCP tool spec {tool_key}"
        assert mcp.BRIDGE_TOOL_SPECS[tool_key]["read_only"] is True
        assert mcp.BRIDGE_TOOL_SPECS[tool_key]["requires_confirmation"] is False
    assert "halosight_agama_run" in mcp.BRIDGE_TOOL_SPECS
    assert "halosight_rascas_run" in mcp.BRIDGE_TOOL_SPECS
    assert "halosight_smart_run" in mcp.BRIDGE_TOOL_SPECS
    assert "halosight_grizli_run" in mcp.BRIDGE_TOOL_SPECS
    for tool_name in ("halosight_toolkit_status", "halosight_toolkit_run"):
        enum_vals = mcp.BRIDGE_TOOL_SPECS[tool_name]["input_schema"]["properties"]["toolkit_id"]["enum"]
        assert len(enum_vals) == 46
        assert set(enum_vals) == set(mcp.CANONICAL_TOOLKIT_SLUGS)

    base = "http://127.0.0.1:8790"
    routes = {
        ("GET", f"{base}/api/ai/tools"): (200, {"tools": []}),
        ("GET", f"{base}/api/toolkits/prospector/bridge"): (200, {"engine": "prospector"}),
        ("GET", f"{base}/api/toolkits/vpfit/bridge"): (200, {"engine": "vpfit"}),
        ("GET", f"{base}/api/toolkits/voigtfit/status"): (200, {"engine": "voigtfit"}),
        ("GET", f"{base}/api/toolkits/skirt/engines"): (200, {"engine": "skirt"}),
        ("GET", f"{base}/api/toolkits/eazy-sextractor/engines"): (200, {"engine": "eazy-sextractor"}),
        ("GET", f"{base}/api/toolkits/cloudy/status"): (200, {"engine": "cloudy"}),
        ("GET", f"{base}/api/toolkits/pianistpy/status"): (200, {"engine": "pianistpy"}),
        ("POST", f"{base}/api/toolkits/pianistpy/run"): (200, {"profile": "nfw", "virial": {"virial_ratio_2t_over_w": 1.0}}),
        ("POST", f"{base}/api/toolkits/voigtfit/run"): (200, {"preset_id": "dla_z25"}),
        ("POST", f"{base}/api/toolkits/msaexp/run"): (200, {"preset_id": "ceers_z2_balmer"}),
        ("POST", f"{base}/api/toolkits/rbcodes/run"): (200, {"preset_id": "cos_civ_1548"}),
        ("GET", f"{base}/api/toolkits/agama/status"): (200, {"engine": "agama"}),
        ("POST", f"{base}/api/toolkits/agama/run"): (200, {"df_kind": "quasi_isothermal", "summary": {"v_circ_solar_kms": 230.0}}),
    }
    mock = MockHttpClient(routes)
    server = mcp.CgsMcpServer(base_url=base, policy="auto_readonly", http_request=mock)

    for slug, expected_path in [
        ("prospector", "/api/toolkits/prospector/bridge"),
        ("vpfit", "/api/toolkits/vpfit/bridge"),
        ("voigtfit", "/api/toolkits/voigtfit/status"),
        ("skirt", "/api/toolkits/skirt/engines"),
        ("eazy-sextractor", "/api/toolkits/eazy-sextractor/engines"),
        ("cloudy", "/api/toolkits/cloudy/status"),
        ("pianistpy", "/api/toolkits/pianistpy/status"),
        ("agama", "/api/toolkits/agama/status"),
    ]:
        resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 100,
                "method": "tools/call",
                "params": {"name": "halosight_toolkit_status", "arguments": {"toolkit_id": slug}},
            }
        )
        assert resp is not None and resp["result"]["isError"] is False
        assert resp["result"]["structuredContent"] == {"engine": slug}
        assert mock.calls[-1][1].endswith(expected_path)

    run_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 101,
            "method": "tools/call",
            "params": {
                "name": "halosight_pianistpy_run",
                "arguments": {"profile": "nfw", "anisotropy": "osipkov_merritt", "n_particles": 256},
            },
        }
    )
    assert run_resp is not None and run_resp["result"]["isError"] is False
    assert run_resp["result"]["structuredContent"]["profile"] == "nfw"
    assert mock.calls[-1][1].endswith("/api/toolkits/pianistpy/run")

    for tool_name, expected_path, preset_id in [
        ("halosight_voigtfit_run", "/api/toolkits/voigtfit/run", "dla_z25"),
        ("halosight_msaexp_run", "/api/toolkits/msaexp/run", "ceers_z2_balmer"),
        ("halosight_rbcodes_run", "/api/toolkits/rbcodes/run", "cos_civ_1548"),
    ]:
        tk_resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 102,
                "method": "tools/call",
                "params": {"name": tool_name, "arguments": {"preset_id": preset_id}},
            }
        )
        assert tk_resp is not None and tk_resp["result"]["isError"] is False
        assert tk_resp["result"]["structuredContent"]["preset_id"] == preset_id
        assert mock.calls[-1][1].endswith(expected_path)

    agama_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 103,
            "method": "tools/call",
            "params": {
                "name": "halosight_agama_run",
                "arguments": {"df_kind": "quasi_isothermal", "n_iterations": 6, "n_particles": 256},
            },
        }
    )
    assert agama_resp is not None and agama_resp["result"]["isError"] is False
    assert agama_resp["result"]["structuredContent"]["df_kind"] == "quasi_isothermal"
    assert mock.calls[-1][1].endswith("/api/toolkits/agama/run")


def test_mcp_maps_jwst_camels_export_and_ai_tasks_tools() -> None:
    base = "http://127.0.0.1:8790"
    routes = {
        ("GET", f"{base}/api/ai/tools"): (200, {"tools": []}),
        ("POST", f"{base}/api/maps/render"): (200, {"field": "nH", "n_pix": 64}),
        ("POST", f"{base}/api/maps/fits"): (200, {"ok": True, "size_bytes": 2880}),
        ("POST", f"{base}/api/maps/panel-grid"): (200, {"panels": ["nH", "T"]}),
        ("GET", f"{base}/api/jwst-nebular/presets"): (200, {"presets": ["ceers_z8"]}),
        ("POST", f"{base}/api/jwst-nebular/analyze"): (200, {"ok": True, "preset": "ceers_z8"}),
        ("POST", f"{base}/api/camels/export"): (200, {"ok": True, "format": "csv"}),
        ("GET", f"{base}/api/ai/tasks"): (200, {"tasks": []}),
        ("POST", f"{base}/api/ai/tasks/task-99/cancel"): (200, {"cancelled": True}),
    }
    mock = MockHttpClient(routes)
    server = mcp.CgsMcpServer(base_url=base, policy="auto_readonly", http_request=mock)

    # Read-only bridge tools execute without confirmed=True
    for tool_name, args in [
        ("halosight_maps_render", {"field": "nH", "n_pix": 64}),
        ("halosight_maps_fits", {"field": "nH", "n_pix": 64}),
        ("halosight_maps_panel_grid", {"panels": ["nH", "T"]}),
        ("halosight_jwst_nebular_presets", {}),
        ("halosight_ai_tasks", {}),
    ]:
        res = server.handle_message(
            {"jsonrpc": "2.0", "id": 201, "method": "tools/call", "params": {"name": tool_name, "arguments": args}}
        )
        assert res is not None and res["result"]["isError"] is False

    # Mutating bridge tools require confirmation under auto_readonly
    calls_before = len(mock.calls)
    for tool_name, args in [
        ("halosight_jwst_nebular_analyze", {"preset": "ceers_z8"}),
        ("halosight_camels_export", {"format": "csv"}),
        ("halosight_ai_task_cancel", {"task_id": "task-99"}),
    ]:
        blk = server.handle_message(
            {"jsonrpc": "2.0", "id": 202, "method": "tools/call", "params": {"name": tool_name, "arguments": args}}
        )
        assert blk is not None and blk["result"]["isError"] is True
        assert blk["result"]["structuredContent"]["requires_confirmation"] is True
    assert len(mock.calls) == calls_before

    # Confirmed mutating calls succeed
    for tool_name, args, expected_path in [
        ("halosight_jwst_nebular_analyze", {"preset": "ceers_z8", "confirmed": True}, "/api/jwst-nebular/analyze"),
        ("halosight_camels_export", {"format": "csv", "confirmed": True}, "/api/camels/export"),
        ("halosight_ai_task_cancel", {"task_id": "task-99", "confirmed": True}, "/api/ai/tasks/task-99/cancel"),
    ]:
        ok = server.handle_message(
            {"jsonrpc": "2.0", "id": 203, "method": "tools/call", "params": {"name": tool_name, "arguments": args}}
        )
        assert ok is not None and ok["result"]["isError"] is False
        assert mock.calls[-1][1].endswith(expected_path)

    # Path traversal in task_id is rejected
    for bad_id in ("../admin", "a/b", ""):
        bad = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 204,
                "method": "tools/call",
                "params": {"name": "halosight_ai_task_cancel", "arguments": {"task_id": bad_id, "confirmed": True}},
            }
        )
        assert bad is not None and bad["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS


def test_mcp_bridge_schemas_and_validation_hardening() -> None:
    # 1. JWST nebular schema uses preset_id and translates legacy preset alias
    jwst_schema = mcp.BRIDGE_TOOL_SPECS["halosight_jwst_nebular_analyze"]["input_schema"]
    assert "preset_id" in jwst_schema["properties"]
    assert "preset" not in jwst_schema["properties"]

    # 2. CAMELS export schema only advertises supported formats and includes params
    camels_schema = mcp.BRIDGE_TOOL_SPECS["halosight_camels_export"]["input_schema"]
    assert camels_schema["properties"]["format"]["enum"] == ["csv", "latex", "apj_latex", "tex"]
    assert "params" in camels_schema["properties"]

    # 3. Panel grid schema accepts either top-level panels or payload and declares items
    panel_schema = mcp.BRIDGE_TOOL_SPECS["halosight_maps_panel_grid"]["input_schema"]
    assert "required" not in panel_schema
    assert panel_schema["anyOf"] == [{"required": ["panels"]}, {"required": ["payload"]}]
    assert "items" in panel_schema["properties"]["panels"]

    base = "http://127.0.0.1:8790"
    routes = {
        ("POST", f"{base}/api/jwst-nebular/analyze"): (200, {"ok": True}),
        ("POST", f"{base}/api/camels/export"): (200, {"ok": True}),
        ("POST", f"{base}/api/maps/panel-grid"): (200, {"ok": True}),
    }
    mock_http = MockHttpClient(routes)
    server = mcp.CgsMcpServer(base_url=base, policy="full_auto", http_request=mock_http)

    # Legacy preset alias is translated to preset_id
    r1 = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 301,
            "method": "tools/call",
            "params": {"name": "halosight_jwst_nebular_analyze", "arguments": {"preset": "ceers_z8"}},
        }
    )
    assert r1 is not None and r1["result"]["isError"] is False
    assert mock_http.calls[-1][2] == {"preset_id": "ceers_z8"}

    # Unsupported camels export format ('json') is rejected before HTTP
    calls_before = len(mock_http.calls)
    r2 = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 302,
            "method": "tools/call",
            "params": {"name": "halosight_camels_export", "arguments": {"format": "json"}},
        }
    )
    assert r2 is not None and r2["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS
    assert len(mock_http.calls) == calls_before

    # Missing or invalid panels in panel_grid rejected before HTTP
    for bad_args in ({}, {"panels": []}, {"panels": [""]}, {"panels": [{"weight": "mass"}]}):
        r3 = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 303,
                "method": "tools/call",
                "params": {"name": "halosight_maps_panel_grid", "arguments": bad_args},
            }
        )
        assert r3 is not None and r3["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS
    assert len(mock_http.calls) == calls_before

    # Panel list supplied inside payload is accepted and forwarded
    r4 = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 304,
            "method": "tools/call",
            "params": {
                "name": "halosight_maps_panel_grid",
                "arguments": {"payload": {"panels": ["nH", "T"], "dpi": 150}},
            },
        }
    )
    assert r4 is not None and r4["result"]["isError"] is False
    assert mock_http.calls[-1][2] == {"panels": ["nH", "T"], "dpi": 150}


def test_mcp_nan_json_rejection_and_http_hardening() -> None:
    import io
    import ssl
    from unittest import mock

    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="full_auto")

    # run_stdio rejects NaN/Infinity tokens in JSON-RPC input
    in_buf = io.StringIO('{"jsonrpc": "2.0", "id": 1, "method": "ping", "params": {"x": NaN}}\n')
    out_buf = io.StringIO()
    server.run_stdio(stdin=in_buf, stdout=out_buf)
    resp = json.loads(out_buf.getvalue().strip())
    assert resp["error"]["code"] == mcp.JSONRPC_PARSE_ERROR

    # default_http_request rejects NaN payload before network
    with pytest.raises(ValueError):
        mcp.default_http_request("POST", "http://127.0.0.1:8790/api/test", {"x": float("nan")}, {}, 5.0)

    # Timeout and CR/LF token validation
    for bad_t in (0, -1.0, float("nan"), float("inf"), True):
        with pytest.raises(ValueError):
            mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", timeout_s=bad_t)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", auth_token="bad\r\nHeader: 1")

    # HTTPError stream is always closed
    fp = io.BytesIO(b'{"error": "boom"}')
    err = urllib.error.HTTPError("http://127.0.0.1:8790/api/test", 500, "Internal Error", {}, fp)  # type: ignore[arg-type]
    fake_opener = mock.MagicMock()
    fake_opener.open.side_effect = err
    with mock.patch("urllib.request.build_opener", return_value=fake_opener):
        status, body = mcp.default_http_request("GET", "http://127.0.0.1:8790/api/test", None, {}, 5.0)
    assert status == 500
    assert body["error"] == "boom"
    assert fp.closed is True

    # Non-JSON 2xx response raises RuntimeError instead of JSONDecodeError
    html_resp = mock.MagicMock()
    html_resp.__enter__.return_value = html_resp
    html_resp.status = 200
    html_resp.headers = {"Content-Type": "text/html"}
    html_resp.read.return_value = b"<html>SPA fallback</html>"
    fake_opener2 = mock.MagicMock()
    fake_opener2.open.return_value = html_resp
    with mock.patch("urllib.request.build_opener", return_value=fake_opener2):
        with pytest.raises(RuntimeError, match="Non-JSON HTTP 200"):
            mcp.default_http_request("GET", "http://127.0.0.1:8790/api/test", None, {}, 5.0)

    # Custom ssl_context and retry on transient 503
    ok_resp = mock.MagicMock()
    ok_resp.__enter__.return_value = ok_resp
    ok_resp.status = 200
    ok_resp.headers = {"Content-Type": "application/json"}
    ok_resp.read.return_value = b'{"ok": true}'
    fp503 = io.BytesIO(b'{"error": "busy"}')
    err503 = urllib.error.HTTPError("https://127.0.0.1:8790/api/test", 503, "Unavailable", {}, fp503)  # type: ignore[arg-type]
    fake_opener3 = mock.MagicMock()
    fake_opener3.open.side_effect = [err503, ok_resp]
    ctx = ssl.create_default_context()
    with mock.patch("urllib.request.build_opener", return_value=fake_opener3) as build_mock:
        status, body = mcp.default_http_request(
            "GET",
            "https://127.0.0.1:8790/api/test",
            None,
            {},
            5.0,
            ssl_context=ctx,
            max_retries=1,
            retry_backoff_s=0.0,
        )
    assert status == 200 and body == {"ok": True}
    assert fp503.closed is True
    assert any(isinstance(h, mcp.urllib.request.HTTPSHandler) for h in build_mock.call_args.args)

    # Non-idempotent POST is NOT retried on timeout even when max_retries > 0
    fake_opener_post = mock.MagicMock()
    fake_opener_post.open.side_effect = [TimeoutError("timed out"), ok_resp]
    with mock.patch("urllib.request.build_opener", return_value=fake_opener_post):
        with pytest.raises(RuntimeError, match="Unable to reach HaloSight"):
            mcp.default_http_request(
                "POST",
                "http://127.0.0.1:8790/api/ai/execute",
                {"tool": "demo"},
                {},
                5.0,
                max_retries=2,
                retry_backoff_s=0.0,
            )
    assert fake_opener_post.open.call_count == 1

    # POST with Idempotency-Key IS retried on transient failure
    fake_opener_idem = mock.MagicMock()
    fake_opener_idem.open.side_effect = [TimeoutError("timed out"), ok_resp]
    with mock.patch("urllib.request.build_opener", return_value=fake_opener_idem):
        status_idem, body_idem = mcp.default_http_request(
            "POST",
            "http://127.0.0.1:8790/api/ai/execute",
            {"tool": "demo"},
            {"Idempotency-Key": "mcp-req-1"},
            5.0,
            max_retries=1,
            retry_backoff_s=0.0,
        )
    assert status_idem == 200 and body_idem == {"ok": True}
    assert fake_opener_idem.open.call_count == 2


def test_wave72c_mcp_parity_validation_and_schemas() -> None:
    base = "http://127.0.0.1:8790"
    routes = {
        ("POST", f"{base}/api/toolkits/msaexp/run"): (200, {"ok": True, "toolkit": "msaexp"}),
        ("POST", f"{base}/api/toolkits/voigtfit/run"): (200, {"ok": True, "toolkit": "voigtfit"}),
        ("POST", f"{base}/api/toolkits/rbcodes/run"): (200, {"ok": True, "toolkit": "rbcodes"}),
        ("POST", f"{base}/api/obs-archive/fetch"): (200, {"ok": True}),
    }
    mock_http = MockHttpClient(routes)
    server = mcp.CgsMcpServer(base_url=base, policy="auto_readonly", http_request=mock_http)

    # 1. Non-object JSON-RPC params rejected with -32602
    for bad_params in ([1, 2], "not-an-object", 42, True):
        resp = server.handle_message(
            {"jsonrpc": "2.0", "id": 901, "method": "ping", "params": bad_params}
        )
        assert resp is not None
        assert resp["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # 2. CANONICAL_TOOLKIT_SLUGS is sorted, count in descriptions matches, unknown slug rejected
    assert list(mcp.CANONICAL_TOOLKIT_SLUGS) == sorted(mcp.CANONICAL_TOOLKIT_SLUGS)
    expected_count_str = f"one of the {len(mcp.CANONICAL_TOOLKIT_SLUGS)} mounted toolkits"
    for tool_name in ("halosight_toolkit_status", "halosight_toolkit_run"):
        desc = mcp.BRIDGE_TOOL_SPECS[tool_name]["input_schema"]["properties"]["toolkit_id"]["description"]
        assert expected_count_str in desc
    with pytest.raises(ValueError, match="Unknown toolkit_id"):
        mcp.validate_toolkit_id("nonexistent_toolkit_slug")
    bad_slug_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 902,
            "method": "tools/call",
            "params": {"name": "halosight_toolkit_status", "arguments": {"toolkit_id": "nonexistent_slug"}},
        }
    )
    assert bad_slug_resp is not None
    assert bad_slug_resp["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # 3. Complete bridge schemas (halox, maps_fits, maps_panel_grid, obs_archive_fetch)
    halox_props = mcp.BRIDGE_TOOL_SPECS["halosight_halox_run"]["input_schema"]["properties"]
    for key in ("mdef", "hmf_model", "conc_model", "n_mass_bins"):
        assert key in halox_props and halox_props[key].get("description")
    fits_props = mcp.BRIDGE_TOOL_SPECS["halosight_maps_fits"]["input_schema"]["properties"]
    assert "width_rvir" in fits_props and "scale" in fits_props
    panel_obj_props = mcp.BRIDGE_TOOL_SPECS["halosight_maps_panel_grid"]["input_schema"]["properties"]["panels"]["items"]["oneOf"][1]["properties"]
    for key in ("field", "weight", "method"):
        assert panel_obj_props[key].get("description")
    obs_schema = mcp.BRIDGE_TOOL_SPECS["halosight_obs_archive_fetch"]["input_schema"]
    assert {"required": ["target_id"]} in obs_schema.get("anyOf", [])
    assert {"required": ["url"]} in obs_schema.get("anyOf", [])
    missing_obs = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 903,
            "method": "tools/call",
            "params": {"name": "halosight_obs_archive_fetch", "arguments": {"confirmed": True}},
        }
    )
    assert missing_obs is not None
    assert missing_obs["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # 4. Uniform policy metadata for pure-compute toolkit bridge tools + new msaexp/voigtfit/rbcodes tools
    for tool_name in (
        "halosight_dsps_run",
        "halosight_galapy_run",
        "halosight_galax_run",
        "halosight_halox_run",
        "halosight_pyigm_run",
        "halosight_linetools_run",
        "halosight_rascas_run",
        "halosight_thor_run",
        "halosight_pianistpy_run",
        "halosight_msaexp_run",
        "halosight_voigtfit_run",
        "halosight_rbcodes_run",
    ):
        spec = mcp.BRIDGE_TOOL_SPECS[tool_name]
        assert spec["read_only"] is True
        assert spec["requires_confirmation"] is False

    rbcodes_inst = mcp.BRIDGE_TOOL_SPECS["halosight_rbcodes_run"]["input_schema"]["properties"]["instrument"]
    assert rbcodes_inst["enum"] == ["cos", "hires", "uves", "muse", "jwst"]

    for tool_name, expected_path in (
        ("halosight_msaexp_run", "/api/toolkits/msaexp/run"),
        ("halosight_voigtfit_run", "/api/toolkits/voigtfit/run"),
        ("halosight_rbcodes_run", "/api/toolkits/rbcodes/run"),
    ):
        ok = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 904,
                "method": "tools/call",
                "params": {"name": tool_name, "arguments": {}},
            }
        )
        assert ok is not None and ok["result"]["isError"] is False
        assert mock_http.calls[-1][1].endswith(expected_path)

    # 5. Invalid policy raises ValueError instead of silent fallback
    with pytest.raises(ValueError, match="Invalid policy"):
        mcp.CgsMcpServer(base_url=base, policy="ask_always", http_request=mock_http)


def test_mcp_phase_abc_readonly_tools_parity() -> None:
    base = "http://127.0.0.1:8790"
    routes: dict[tuple[str, str], tuple[int, dict]] = {
        ("GET", f"{base}/api/ai/tools"): (200, {"tools": []}),
        ("GET", f"{base}/api/backends/status"): (200, {"ok": True, "installed_packages": 12}),
        ("GET", f"{base}/api/backends/status?refresh=true"): (200, {"ok": True, "probe_cached": False}),
        ("GET", f"{base}/api/cluster/status"): (200, {"slurm_available": False, "cpu_cores": 8}),
        ("GET", f"{base}/api/orchestrator/templates"): (200, {"templates": [{"id": "cgm_survey"}]}),
        ("GET", f"{base}/api/yt-workbench/status"): (200, {"yt_installed": False}),
        ("GET", f"{base}/api/yt-workbench/status?refresh=1"): (200, {"yt_installed": False, "refreshed": True}),
        ("GET", f"{base}/api/upstream-spec/status"): (200, {"ok": True}),
        ("GET", f"{base}/api/upstream-spec/status?refresh=true"): (200, {"ok": True, "refreshed": True}),
        ("GET", f"{base}/api/upstream-rt/status"): (200, {"ok": True}),
        ("GET", f"{base}/api/upstream-rt/status?refresh=true"): (200, {"ok": True, "refreshed": True}),
        ("GET", f"{base}/api/upstream-dynamics/status"): (200, {"ok": True}),
        ("GET", f"{base}/api/upstream-dynamics/status?refresh=true"): (200, {"ok": True, "refreshed": True}),
        ("GET", f"{base}/api/upstream-sed/status"): (200, {"ok": True}),
    }
    mock_http = MockHttpClient(routes)
    server = mcp.CgsMcpServer(base_url=base, policy="auto_readonly", http_request=mock_http)

    listed = server.handle_message({"jsonrpc": "2.0", "id": 910, "method": "tools/list", "params": {}})
    assert listed is not None
    listed_names = {t["name"] for t in listed["result"]["tools"]}

    expected_tools = (
        ("halosight_backends_status", "/api/backends/status", "?refresh=true"),
        ("halosight_cluster_status", "/api/cluster/status", None),
        ("halosight_orchestrator_templates", "/api/orchestrator/templates", None),
        ("halosight_yt_workbench_status", "/api/yt-workbench/status", "?refresh=1"),
        ("halosight_upstream_spec_status", "/api/upstream-spec/status", "?refresh=true"),
        ("halosight_upstream_rt_status", "/api/upstream-rt/status", "?refresh=true"),
        ("halosight_upstream_dynamics_status", "/api/upstream-dynamics/status", "?refresh=true"),
        ("halosight_upstream_sed_status", "/api/upstream-sed/status", None),
    )

    for tool_name, expected_path, refresh_suffix in expected_tools:
        assert tool_name in listed_names
        assert mcp.BRIDGE_TOOL_SPECS[tool_name]["read_only"] is True
        assert mcp.BRIDGE_TOOL_SPECS[tool_name]["requires_confirmation"] is False

        resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 911,
                "method": "tools/call",
                "params": {"name": tool_name, "arguments": {}},
            }
        )
        assert resp is not None and resp["result"]["isError"] is False
        assert mock_http.calls[-1][0] == "GET"
        assert mock_http.calls[-1][1] == f"{base}{expected_path}"

        if refresh_suffix is not None:
            resp_ref = server.handle_message(
                {
                    "jsonrpc": "2.0",
                    "id": 912,
                    "method": "tools/call",
                    "params": {"name": tool_name, "arguments": {"refresh": True}},
                }
            )
            assert resp_ref is not None and resp_ref["result"]["isError"] is False
            assert mock_http.calls[-1][1] == f"{base}{expected_path}{refresh_suffix}"

            bad_ref = server.handle_message(
                {
                    "jsonrpc": "2.0",
                    "id": 913,
                    "method": "tools/call",
                    "params": {"name": tool_name, "arguments": {"refresh": "yes"}},
                }
            )
            assert bad_ref is not None and bad_ref["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # Under 'ask' policy, read-only tools still require confirmation
    ask_server = mcp.CgsMcpServer(base_url=base, policy="ask", http_request=mock_http)
    blocked = ask_server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 914,
            "method": "tools/call",
            "params": {"name": "halosight_cluster_status", "arguments": {}},
        }
    )
    assert blocked is not None and blocked["result"]["isError"] is True
    assert blocked["result"]["structuredContent"]["requires_confirmation"] is True


def test_mcp_binary_payload_negotiation_and_decoding() -> None:
    from unittest import mock

    fixture = Path(__file__).resolve().parents[2] / "crates/cgs-server/tests/fixtures/binary_payload"
    raw_bin = (fixture / "payload.bin").read_bytes()
    expected = json.loads((fixture / "payload.json").read_text(encoding="utf-8"))

    # 1. default_http_request decodes application/x-cgs-bin responses transparently
    bin_resp = mock.MagicMock()
    bin_resp.__enter__.return_value = bin_resp
    bin_resp.status = 200
    bin_resp.headers = {"Content-Type": mcp.BINARY_MIME}
    bin_resp.read.return_value = raw_bin
    fake_opener = mock.MagicMock()
    fake_opener.open.return_value = bin_resp
    with mock.patch("urllib.request.build_opener", return_value=fake_opener):
        status, body = mcp.default_http_request(
            "POST",
            "http://127.0.0.1:8790/api/maps/panel-grid",
            {"panels": ["T"]},
            {"Accept": mcp.BINARY_ACCEPT},
            5.0,
        )
    assert status == 200
    assert body == expected

    # 2. CgsMcpServer(binary=True) advertises application/x-cgs-bin in Accept header
    server_bin = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", binary=True)
    assert server_bin._headers()["Accept"].startswith(mcp.BINARY_MIME)
    server_json = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", binary=False)
    assert server_json._headers()["Accept"] == "application/json"


def test_initialize_negotiates_supported_protocol_versions() -> None:
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=MockHttpClient({}))

    # Supported versions are echoed verbatim
    for ver in mcp.SUPPORTED_PROTOCOL_VERSIONS:
        resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": f"ok-{ver}",
                "method": "initialize",
                "params": {"protocolVersion": ver},
            }
        )
        assert resp is not None
        assert resp["result"]["protocolVersion"] == ver

    # Unsupported, empty, or non-string protocolVersion falls back to server latest supported version
    for bad_ver in ("1999-01-01", "bogus-9999", "", None, 123, ["2025-03-26"]):
        resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": "neg",
                "method": "initialize",
                "params": {"protocolVersion": bad_ver},
            }
        )
        assert resp is not None
        negotiated = resp["result"]["protocolVersion"]
        assert negotiated == mcp.MCP_PROTOCOL_VERSION
        assert negotiated in mcp.SUPPORTED_PROTOCOL_VERSIONS


def test_http_exception_retry_and_redirect_port_and_url_userinfo_validation() -> None:
    from unittest import mock

    # 1. http.client.IncompleteRead on GET retries and wraps in RuntimeError on exhaustion
    ok_resp = mock.MagicMock()
    ok_resp.__enter__.return_value = ok_resp
    ok_resp.status = 200
    ok_resp.headers = {"Content-Type": "application/json"}
    ok_resp.read.return_value = b'{"ok": true}'

    opener_retry = mock.MagicMock()
    opener_retry.open.side_effect = [http.client.IncompleteRead(b"partial", 10), ok_resp]
    with mock.patch("urllib.request.build_opener", return_value=opener_retry):
        status, body = mcp.default_http_request(
            "GET",
            "http://127.0.0.1:8790/api/health",
            None,
            {},
            5.0,
            max_retries=1,
            retry_backoff_s=0.0,
        )
    assert status == 200 and body == {"ok": True}
    assert opener_retry.open.call_count == 2

    opener_exhaust = mock.MagicMock()
    opener_exhaust.open.side_effect = [
        http.client.IncompleteRead(b"partial", 10),
        http.client.RemoteDisconnected("peer closed"),
    ]
    with mock.patch("urllib.request.build_opener", return_value=opener_exhaust):
        with pytest.raises(RuntimeError, match="Unable to reach HaloSight"):
            mcp.default_http_request(
                "GET",
                "http://127.0.0.1:8790/api/health",
                None,
                {},
                5.0,
                max_retries=1,
                retry_backoff_s=0.0,
            )
    assert opener_exhaust.open.call_count == 2

    # Non-idempotent POST without Idempotency-Key must not retry HTTPException
    opener_post = mock.MagicMock()
    opener_post.open.side_effect = [http.client.BadStatusLine("HTTP/1.1 ???")]
    with mock.patch("urllib.request.build_opener", return_value=opener_post):
        with pytest.raises(RuntimeError, match="Unable to reach HaloSight"):
            mcp.default_http_request(
                "POST",
                "http://127.0.0.1:8790/api/ai/execute",
                {"tool": "raycast"},
                {},
                5.0,
                max_retries=2,
                retry_backoff_s=0.0,
            )
    assert opener_post.open.call_count == 1

    # 2. Redirects with out-of-range/zero ports or userinfo are blocked cleanly (not raw ValueError)
    class _RedirectHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            self.send_response(302)
            if self.path == "/bad-port":
                self.send_header("Location", "http://127.0.0.1:99999/b")
            elif self.path == "/zero-port":
                self.send_header("Location", "http://127.0.0.1:0/b")
            else:
                self.send_header("Location", f"http://user:secret@127.0.0.1:{self.server.server_port}/b")
            self.end_headers()

    httpd = http.server.HTTPServer(("127.0.0.1", 0), _RedirectHandler)
    port = httpd.server_port
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        for path in ("/bad-port", "/zero-port", "/userinfo"):
            status_r, body_r = mcp.default_http_request(
                "GET",
                f"http://127.0.0.1:{port}{path}",
                None,
                {},
                5.0,
            )
            assert status_r == 302
            assert "Blocked" in str(body_r.get("error", ""))
    finally:
        httpd.shutdown()
        httpd.server_close()

    # 3. URL validation in _cgs_http_common, cgs_client, and default_http_request rejects bad ports & userinfo
    for bad_url in (
        "http://127.0.0.1:99999",
        "http://127.0.0.1:0",
        "http://user:secret@127.0.0.1:8790",
        "https://token@example.org",
    ):
        with pytest.raises(ValueError) as exc_common:
            http_common.validate_base_url(bad_url)
        assert "secret" not in str(exc_common.value)
        with pytest.raises(ValueError) as exc_mcp:
            mcp.CgsMcpServer(base_url=bad_url)
        assert "secret" not in str(exc_mcp.value)
        with pytest.raises(ValueError) as exc_req:
            mcp.default_http_request("GET", f"{bad_url}/api/health", None, {}, 5.0)
        assert "secret" not in str(exc_req.value)

    assert (
        http_common.validate_base_url("http://127.0.0.1:8790/api/backends/status?refresh=true")
        == "http://127.0.0.1:8790/api/backends/status?refresh=true"
    )


def test_jsonrpc_confirmed_null_invalid_id_empty_method_and_32mib_response() -> None:
    from unittest import mock

    mock_http = MockHttpClient({("POST", "http://127.0.0.1:8790/api/ai/execute"): (200, {"ok": True})})
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="auto_readonly", http_request=mock_http)

    # 1. Explicit arguments.confirmed = null must fail with -32602 rather than falling back to params.confirmed
    null_arg_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1001,
            "method": "tools/call",
            "params": {
                "name": "save_artifact",
                "confirmed": True,
                "arguments": {"name": "x", "confirmed": None},
            },
        }
    )
    assert null_arg_resp is not None
    assert null_arg_resp["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS
    assert len(mock_http.calls) == 0

    # 2. Invalid JSON-RPC id types (bool, dict, list, NaN) and empty method return -32600
    for bad_id in (True, False, {"x": 1}, [1, 2], float("nan")):
        bad_id_resp = server.handle_message({"jsonrpc": "2.0", "id": bad_id, "method": "ping"})
        assert bad_id_resp is not None
        assert bad_id_resp["id"] is None
        assert bad_id_resp["error"]["code"] == mcp.JSONRPC_INVALID_REQUEST

    for valid_id in (None, 0, 42, 1.5, "req-42"):
        ok_id_resp = server.handle_message({"jsonrpc": "2.0", "id": valid_id, "method": "ping"})
        assert ok_id_resp == {"jsonrpc": "2.0", "id": valid_id, "result": {}}

    for empty_method in ("", "   "):
        empty_resp = server.handle_message({"jsonrpc": "2.0", "id": 1002, "method": empty_method})
        assert empty_resp is not None
        assert empty_resp["id"] == 1002
        assert empty_resp["error"]["code"] == mcp.JSONRPC_INVALID_REQUEST

    # 3. 10 MiB valid JSON response succeeds under raised 32 MiB MAX_RESPONSE_BYTES
    assert mcp.MAX_RESPONSE_BYTES == 32 * 1024 * 1024
    big_payload = json.dumps({"ok": True, "blob": "a" * (10 * 1024 * 1024)}).encode("utf-8")
    assert len(big_payload) > 8 * 1024 * 1024

    big_resp = mock.MagicMock()
    big_resp.__enter__.return_value = big_resp
    big_resp.status = 200
    big_resp.headers = {"Content-Type": "application/json"}
    big_resp.read.return_value = big_payload
    fake_opener = mock.MagicMock()
    fake_opener.open.return_value = big_resp
    with mock.patch("urllib.request.build_opener", return_value=fake_opener):
        status, body = mcp.default_http_request(
            "POST",
            "http://127.0.0.1:8790/api/maps/panel-grid",
            {"panels": ["nH", "T", "Z", "OVI", "CIV", "HI"], "n_pix": 512},
            {},
            5.0,
        )
    assert status == 200
    assert body["ok"] is True
    assert len(body["blob"]) == 10 * 1024 * 1024


def test_mcp_envs_labs_two_point_raycast_and_fits_exports_parity() -> None:
    from unittest import mock

    base = "http://127.0.0.1:8790"
    routes: dict[tuple[str, str], tuple[int, dict]] = {
        ("GET", f"{base}/api/ai/tools"): (200, {"tools": []}),
        ("GET", f"{base}/api/envs"): (200, {"groups": [{"id": "cgm", "state": "absent"}]}),
        ("GET", f"{base}/api/envs?sizes=1"): (200, {"groups": [{"id": "cgm", "state": "ready"}], "cache_bytes": 1024}),
        ("POST", f"{base}/api/envs/cgm/install"): (202, {"op_id": "op-1"}),
        ("POST", f"{base}/api/envs/ops/op-1/cancel"): (200, {"ok": True}),
        ("GET", f"{base}/api/labs"): (200, {"labs": [{"id": "pyneb"}]}),
        ("GET", f"{base}/api/labs/pyneb"): (200, {"manifest": {"id": "pyneb"}, "engine": {"available": False}}),
        ("POST", f"{base}/api/labs/run"): (202, {"ok": True, "job_id": "lab-123-0", "status": "queued"}),
        ("GET", f"{base}/api/labs/jobs"): (200, {"jobs": [{"job_id": "lab-123-0"}]}),
        ("GET", f"{base}/api/labs/jobs/lab-123-0"): (200, {"job": {"job_id": "lab-123-0", "status": "succeeded"}}),
        ("POST", f"{base}/api/labs/jobs/lab-123-0/cancel"): (200, {"ok": True, "cancel_requested": True}),
        ("POST", f"{base}/api/export/fits-2d"): (200, {"ok": True, "size_bytes": 2880, "fits_b64": "U0lNUExF"}),
        ("POST", f"{base}/api/export/fits-cube"): (200, {"ok": True, "size_bytes": 5760, "fits_b64": "U0lNUExF"}),
        ("POST", f"{base}/api/spectrum/export"): (200, {"ok": True, "size_bytes": 2880, "fits_b64": "U0lNUExF"}),
        ("POST", f"{base}/api/raycast"): (200, {"source": "rust-loaded", "total_nh_cm2": 1e19}),
    }
    mock_http = MockHttpClient(routes)
    server = mcp.CgsMcpServer(base_url=base, policy="auto_readonly", http_request=mock_http)

    # 1. All new tools appear in tools/list
    listed = server.handle_message({"jsonrpc": "2.0", "id": 1001, "method": "tools/list", "params": {}})
    assert listed is not None
    listed_names = {t["name"] for t in listed["result"]["tools"]}
    for expected in (
        "halosight_envs_status",
        "halosight_envs_action",
        "halosight_envs_op_cancel",
        "halosight_labs_list",
        "halosight_lab_run",
        "halosight_lab_job_status",
        "halosight_lab_job_cancel",
        "halosight_export_fits_2d",
        "halosight_export_fits_cube",
        "halosight_spectrum_export",
        "halosight_raycast_two_point",
    ):
        assert expected in listed_names, f"missing {expected} in tools/list"

    # 2. Read-only tools execute without confirmed=True
    for tool_name, args, expected_path in [
        ("halosight_envs_status", {"sizes": True}, "/api/envs?sizes=1"),
        ("halosight_labs_list", {"toolkit": "pyneb"}, "/api/labs/pyneb"),
        ("halosight_lab_job_status", {"job_id": "lab-123-0"}, "/api/labs/jobs/lab-123-0"),
        ("halosight_export_fits_2d", {"field": "nH", "nx": 32, "ny": 32}, "/api/export/fits-2d"),
        ("halosight_export_fits_cube", {"field": "T", "grid_n": 16}, "/api/export/fits-cube"),
        ("halosight_spectrum_export", {"format": "fits", "vel_kms": [-10, 10], "flux": [1.0, 0.9]}, "/api/spectrum/export"),
        ("halosight_raycast_two_point", {"p0_kpc": [0, 0, -100], "p1_kpc": [0, 0, 100]}, "/api/raycast"),
    ]:
        res = server.handle_message(
            {"jsonrpc": "2.0", "id": 1002, "method": "tools/call", "params": {"name": tool_name, "arguments": args}}
        )
        assert res is not None and res["result"]["isError"] is False, f"{tool_name} failed: {res}"
        assert mock_http.calls[-1][1].endswith(expected_path)

    # Verify two-point raycast geometry sent to /api/raycast
    _, _, sent_ray, _ = mock_http.calls[-1]
    assert sent_ray["ray"]["origin_kpc"] == [0.0, 0.0, -100.0]
    assert sent_ray["ray"]["direction"] == [0.0, 0.0, 1.0]
    assert sent_ray["ray"]["length_kpc"] == 200.0

    # 3. Mutating envs/labs tools require confirmation under auto_readonly
    calls_before = len(mock_http.calls)
    for gated_name, args in [
        ("halosight_envs_action", {"group": "cgm", "action": "install"}),
        ("halosight_envs_op_cancel", {"op_id": "op-1"}),
        ("halosight_lab_run", {"toolkit": "pyneb", "action": "diagnose"}),
        ("halosight_lab_job_cancel", {"job_id": "lab-123-0"}),
    ]:
        blk = server.handle_message(
            {"jsonrpc": "2.0", "id": 1003, "method": "tools/call", "params": {"name": gated_name, "arguments": args}}
        )
        assert blk is not None and blk["result"]["isError"] is True
        assert blk["result"]["structuredContent"]["requires_confirmation"] is True
    assert len(mock_http.calls) == calls_before

    # Confirmed mutating calls succeed
    for gated_name, args, expected_path in [
        ("halosight_envs_action", {"group": "cgm", "action": "install", "confirmed": True}, "/api/envs/cgm/install"),
        ("halosight_envs_op_cancel", {"op_id": "op-1", "confirmed": True}, "/api/envs/ops/op-1/cancel"),
        ("halosight_lab_run", {"toolkit": "pyneb", "action": "diagnose", "inputs": {"lines": "example"}, "confirmed": True}, "/api/labs/run"),
        ("halosight_lab_job_cancel", {"job_id": "lab-123-0", "confirmed": True}, "/api/labs/jobs/lab-123-0/cancel"),
    ]:
        ok = server.handle_message(
            {"jsonrpc": "2.0", "id": 1004, "method": "tools/call", "params": {"name": gated_name, "arguments": args}}
        )
        assert ok is not None and ok["result"]["isError"] is False
        assert mock_http.calls[-1][1].endswith(expected_path)

    # 4. Input validation errors (zero-length ray, bad format, invalid lab job_id)
    for tool_name, bad_args in [
        ("halosight_raycast_two_point", {"p0_kpc": [1, 2, 3], "p1_kpc": [1, 2, 3]}),
        ("halosight_spectrum_export", {"format": "csv", "vel_kms": [-1, 1], "flux": [1, 1]}),
        ("halosight_lab_job_status", {"job_id": "not-a-lab-job"}),
        ("halosight_envs_action", {"group": "cgm", "action": "destroy", "confirmed": True}),
    ]:
        err = server.handle_message(
            {"jsonrpc": "2.0", "id": 1005, "method": "tools/call", "params": {"name": tool_name, "arguments": bad_args}}
        )
        assert err is not None and err["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # 5. default_http_request handles text/plain ASCII spectrum responses cleanly
    txt_resp = mock.MagicMock()
    txt_resp.__enter__.return_value = txt_resp
    txt_resp.status = 200
    txt_resp.headers = {"Content-Type": "text/plain; charset=utf-8", "Content-Disposition": 'attachment; filename="spec.dat"'}
    txt_resp.read.return_value = b"# vel_kms flux\n-10.0 1.0\n"
    fake_opener = mock.MagicMock()
    fake_opener.open.return_value = txt_resp
    with mock.patch("urllib.request.build_opener", return_value=fake_opener):
        status, body = mcp.default_http_request(
            "POST",
            "http://127.0.0.1:8790/api/spectrum/export",
            {"format": "ascii", "vel_kms": [-10.0, 10.0], "flux": [1.0, 1.0]},
            {"Accept": "application/json"},
            5.0,
        )
    assert status == 200
    assert body["ok"] is True
    assert "vel_kms" in body["text"]


def test_agent_plan_and_run_task_id_and_mcp_server_rust_parity() -> None:
    base = "http://127.0.0.1:8790"
    mock_http = MockHttpClient(
        {("POST", f"{base}/api/ai/agent/plan-and-run"): (200, {"ok": True, "status": "completed"})}
    )
    server = mcp.CgsMcpServer(base_url=base, policy="auto_readonly", http_request=mock_http)

    plan_props = mcp.BRIDGE_TOOL_SPECS["halosight_agent_plan_and_run"]["input_schema"]["properties"]
    assert "task_id" in plan_props
    assert "refresh" in mcp.BRIDGE_TOOL_SPECS["halosight_upstream_dynamics_status"]["input_schema"]["properties"]

    resumed = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1101,
            "method": "tools/call",
            "params": {
                "name": "halosight_agent_plan_and_run",
                "arguments": {"goal": "resume paused run", "task_id": "task_42", "confirmed": True},
            },
        }
    )
    assert resumed is not None and resumed["result"]["isError"] is False
    assert mock_http.calls[-1][2]["task_id"] == "task_42"

    bad_task = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1102,
            "method": "tools/call",
            "params": {
                "name": "halosight_agent_plan_and_run",
                "arguments": {"goal": "resume", "task_id": "../bad", "confirmed": True},
            },
        }
    )
    assert bad_task is not None and bad_task["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # Parity check against crates/cgs-server/src/{lib.rs,ai_workspace.rs}
    lib_src = (REPO_ROOT / "crates" / "cgs-server" / "src" / "lib.rs").read_text(encoding="utf-8")
    all_routes = set(re.findall(r'"(/api/[^"]+)"', lib_src))
    toolkit_routes = [r for r in all_routes if r.startswith("/api/toolkits/")]
    rust_toolkit_slugs = {r.split("/")[3] for r in toolkit_routes if len(r.split("/")) >= 4}

    assert set(mcp.CANONICAL_TOOLKIT_SLUGS) == rust_toolkit_slugs
    assert set(mcp.TOOLKIT_STATUS_SUBPATH.keys()).issubset(rust_toolkit_slugs)
    for slug in mcp.CANONICAL_TOOLKIT_SLUGS:
        status_sub = mcp.TOOLKIT_STATUS_SUBPATH.get(slug, "status")
        assert f"/api/toolkits/{slug}/{status_sub}" in all_routes
        assert f"/api/toolkits/{slug}/run" in all_routes

    ai_src = (REPO_ROOT / "crates" / "cgs-server" / "src" / "ai_workspace.rs").read_text(encoding="utf-8")
    exec_block = re.search(r"const EXECUTABLE_TOOLS:\s*&\[ExecutableToolMeta\]\s*=\s*&\[(.*?)\];", ai_src, re.DOTALL)
    assert exec_block is not None
    rust_exec_names = set(re.findall(r'name:\s*"([^"]+)"', exec_block.group(1)))
    assert mcp.EXECUTABLE_TOOL_NAMES == rust_exec_names

    bridge_routes = {
        "/api/ai/tools",
        "/api/ai/execute",
        "/api/ai/agent/plan-and-run",
        "/api/ai/tasks",
        "/api/ai/tasks/{id}/cancel",
        "/api/camels/analyze",
        "/api/camels/export",
        "/api/obs-archive/catalog",
        "/api/obs-archive/fetch",
        "/api/jwst-nebular/presets",
        "/api/jwst-nebular/analyze",
        "/api/maps/render",
        "/api/maps/fits",
        "/api/maps/panel-grid",
        "/api/backends/status",
        "/api/cluster/status",
        "/api/orchestrator/templates",
        "/api/orchestrator/dags",
        "/api/orchestrator/dags/{id}/run",
        "/api/orchestrator/dags/{id}/nodes/{node_id}/approve",
        "/api/orchestrator/dags/{id}/nodes/{node_id}/retry",
        "/api/orchestrator/dags/{id}/nodes/{node_id}/slurm-status",
        "/api/orchestrator/dags/{id}/cancel",
        "/api/yt-workbench/status",
        "/api/upstream-spec/status",
        "/api/upstream-rt/status",
        "/api/upstream-dynamics/status",
        "/api/upstream-sed/status",
        "/api/toolkits/pianistpy/run",
        "/api/toolkits/agama/run",
        "/api/envs",
        "/api/envs/{group}/{action}",
        "/api/envs/ops/{op}/cancel",
        "/api/labs",
        "/api/labs/{id}",
        "/api/labs/run",
        "/api/labs/jobs",
        "/api/labs/jobs/{id}",
        "/api/labs/jobs/{id}/cancel",
        "/api/export/fits-2d",
        "/api/export/fits-cube",
        "/api/spectrum/export",
        "/api/raycast",
    }
    server_src = "\n".join(
        p.read_text(encoding="utf-8", errors="replace")
        for p in (REPO_ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")
    )
    all_server_routes = set(re.findall(r'"(/api/[^"]+)"', server_src))
    missing_routes = bridge_routes - all_server_routes
    assert not missing_routes, f"MCP bridge routes missing from cgs-server: {sorted(missing_routes)}"


def test_mcp_packaged_console_entrypoint_and_stdio_smoke() -> None:
    import tomllib

    pyproject = tomllib.loads((REPO_ROOT / "python" / "cgs_client" / "pyproject.toml").read_text(encoding="utf-8"))
    scripts_tbl = pyproject["project"].get("scripts", {})
    assert scripts_tbl.get("halosight-mcp") == "cgs_client.mcp:main"

    payload = (
        json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "1999-01-01"}})
        + "\n"
        + json.dumps({"jsonrpc": "2.0", "id": 2, "method": "ping"})
        + "\n"
    )
    proc = subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / "cgs_mcp_server.py")],
        input=payload,
        text=True,
        capture_output=True,
        check=True,
    )
    lines = [json.loads(ln) for ln in proc.stdout.strip().splitlines() if ln.strip()]
    assert len(lines) == 2
    assert lines[0]["result"]["protocolVersion"] == mcp.MCP_PROTOCOL_VERSION
    assert lines[1]["result"] == {}


def test_mcp_orchestrator_dag_lifecycle_tools_and_sdk() -> None:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    calls: list[tuple[str, str, dict | None]] = []

    class _FakeHandler(BaseHTTPRequestHandler):
        def _respond(self, method: str) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b""
            body = json.loads(raw.decode("utf-8")) if raw else None
            calls.append((method, self.path, body))
            resp = json.dumps({"ok": True, "path": self.path, "method": method}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def do_GET(self) -> None:
            self._respond("GET")

        def do_POST(self) -> None:
            self._respond("POST")

        def log_message(self, format: str, *args: object) -> None:
            return

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), _FakeHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        base_url = f"http://127.0.0.1:{port}"
        server = mcp.CgsMcpServer(base_url=base_url, policy="full_auto")

        for req_id, tool, args in [
            (1, "halosight_orchestrator_dags", {}),
            (2, "halosight_orchestrator_create_dag", {"template_id": "live-cgm-raycast-voigt-export", "execution_mode": "live"}),
            (3, "halosight_orchestrator_run_dag", {"dag_id": "dag-0001"}),
            (4, "halosight_orchestrator_approve_node", {"dag_id": "dag-0001", "node_id": "live-voigt-fit", "approved": True}),
            (5, "halosight_orchestrator_retry_node", {"dag_id": "dag-0001", "node_id": "live-voigt-fit", "auto_resume": False}),
            (6, "halosight_orchestrator_cancel_dag", {"dag_id": "dag-0001"}),
        ]:
            res = server.handle_message({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "tools/call",
                "params": {"name": tool, "arguments": args},
            })
            assert res is not None and "result" in res, f"{tool} failed: {res}"

        from cgs_client.client import CgsClient
        client = CgsClient(base_url=base_url)
        client.orchestrator_list_dags()
        client.orchestrator_create_dag(template_id="live-cgm-raycast-voigt-export", execution_mode="live")
        client.orchestrator_run_dag("dag-0001")
        client.orchestrator_approve_node("dag-0001", "live-voigt-fit", approved=True)
        client.orchestrator_retry_node("dag-0001", "live-voigt-fit", auto_resume=False)
        client.orchestrator_node_slurm_status("dag-0001", "prospector-posterior")
        client.orchestrator_cancel_dag("dag-0001")

        paths = [c[1] for c in calls]
        assert "/api/orchestrator/dags" in paths
        assert "/api/orchestrator/dags/dag-0001/run" in paths
        assert "/api/orchestrator/dags/dag-0001/nodes/live-voigt-fit/approve" in paths
        assert "/api/orchestrator/dags/dag-0001/nodes/live-voigt-fit/retry" in paths
        assert "/api/orchestrator/dags/dag-0001/nodes/prospector-posterior/slurm-status" in paths
        assert "/api/orchestrator/dags/dag-0001/cancel" in paths
    finally:
        httpd.shutdown()
        httpd.server_close()
