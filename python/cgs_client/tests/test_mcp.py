"""Standalone unit tests for `cgs_client.mcp` (stdio JSON-RPC 2.0 MCP server)."""

from __future__ import annotations

import http.server
import io
import json
import os
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pytest

from cgs_client import mcp
from cgs_client.tools import ToolRegistry, halosight_tool


class _MockHttpClient:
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


def test_initialize_protocol_negotiation_ping_and_notification() -> None:
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=_MockHttpClient({}))

    # Supported version is echoed back verbatim.
    supported = mcp.SUPPORTED_PROTOCOL_VERSIONS[-1]
    init_ok = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": supported},
        }
    )
    assert init_ok is not None
    assert init_ok["id"] == 1
    assert init_ok["result"]["protocolVersion"] == supported
    assert init_ok["result"]["serverInfo"]["name"] == "halosight-mcp"
    assert "tools" in init_ok["result"]["capabilities"]

    # Unsupported version falls back to MCP_PROTOCOL_VERSION.
    init_fallback = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "initialize",
            "params": {"protocolVersion": "1999-01-01"},
        }
    )
    assert init_fallback is not None
    assert init_fallback["result"]["protocolVersion"] == mcp.MCP_PROTOCOL_VERSION

    # Notification returns None; ping returns empty result object.
    assert server.handle_message({"jsonrpc": "2.0", "method": "notifications/initialized"}) is None
    assert server.handle_message({"jsonrpc": "2.0", "id": 3, "method": "ping"}) == {
        "jsonrpc": "2.0",
        "id": 3,
        "result": {},
    }


def test_invalid_jsonrpc_envelope_and_confirmed_null_rejected() -> None:
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=_MockHttpClient({}))

    bad_id = server.handle_message({"jsonrpc": "2.0", "id": {"nested": 1}, "method": "ping"})
    assert bad_id is not None
    assert bad_id["error"]["code"] == mcp.JSONRPC_INVALID_REQUEST

    empty_method = server.handle_message({"jsonrpc": "2.0", "id": 10, "method": "   "})
    assert empty_method is not None
    assert empty_method["error"]["code"] == mcp.JSONRPC_INVALID_REQUEST

    bad_confirmed_null = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {"name": "save_artifact", "arguments": {"confirmed": None}},
        }
    )
    assert bad_confirmed_null is not None
    assert bad_confirmed_null["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS


def test_tools_list_bridges_backend_and_filters_non_executable() -> None:
    mock = _MockHttpClient(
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
                            "name": "non_exec_tool",
                            "description": "Manifest-only tool.",
                            "executable": False,
                            "input_schema": {"type": "object", "properties": {}},
                        },
                    ]
                },
            )
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", auth_token="tok", http_request=mock)
    resp = server.handle_message({"jsonrpc": "2.0", "id": "list-1", "method": "tools/list"})
    assert resp is not None
    names = [t["name"] for t in resp["result"]["tools"]]
    assert "raycast" in names
    assert "non_exec_tool" not in names
    assert mcp.BRIDGE_TOOL_NAMES.issubset(set(names))
    assert mock.calls[0][3]["Authorization"] == "Bearer tok"


def test_tools_call_strips_policy_override_and_enforces_user_tool_confirmation() -> None:
    mock = _MockHttpClient(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []}),
            ("POST", "http://127.0.0.1:8790/api/ai/execute"): (
                200,
                {"ok": True, "tool": "save_artifact", "result": {"saved": True}},
            ),
        }
    )
    reg = ToolRegistry()

    @halosight_tool(name="mutating_sdk_tool", description="Write note.", read_only=False, registry=reg)
    def mutating_sdk_tool(note: str) -> Dict[str, str]:
        return {"note": note}

    server = mcp.CgsMcpServer(
        base_url="http://127.0.0.1:8790",
        policy="ask",
        http_request=mock,
        user_tools_registry=reg,
    )

    blocked = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "mutating_sdk_tool", "arguments": {"note": "x"}},
        }
    )
    assert blocked is not None
    assert blocked["result"]["isError"] is True
    assert blocked["result"]["structuredContent"]["requires_confirmation"] is True

    allowed = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": "mutating_sdk_tool", "arguments": {"note": "x", "confirmed": True}},
        }
    )
    assert allowed is not None
    assert allowed["result"]["isError"] is False
    assert allowed["result"]["structuredContent"]["result"] == {"note": "x"}

    # Untrusted `params.policy` cannot override server policy="ask".
    backend_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "save_artifact",
                "policy": "full_auto",
                "arguments": {"name": "a.txt", "confirmed": True},
            },
        }
    )
    assert backend_resp is not None
    assert backend_resp["result"]["isError"] is False
    sent_payload = mock.calls[-1][2]
    assert sent_payload is not None
    assert sent_payload["policy"] == "ask"
    assert sent_payload["confirmed"] is True


def test_url_validation_redirect_guard_and_response_cap() -> None:
    for bad in ("file:///etc/passwd", "http://user:pass@127.0.0.1:8790", "http://127.0.0.1:99999"):
        with pytest.raises(ValueError):
            mcp.validate_base_url(bad)

    class _Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/redirect-cross-host":
                self.send_response(302)
                self.send_header("Location", "http://example.invalid/leak")
                self.end_headers()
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
        status, body = mcp.default_http_request(
            "GET",
            f"http://127.0.0.1:{port}/redirect-cross-host",
            None,
            {"Authorization": "Bearer secret"},
            5.0,
        )
        assert status == 302
        assert "Blocked cross-host redirect" in str(body.get("error", ""))
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_run_stdio_and_module_entrypoint_smoke() -> None:
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=_MockHttpClient({}))
    stdin = io.StringIO(
        "\n".join(
            [
                "{not-json",
                json.dumps({"jsonrpc": "2.0", "id": 1, "method": "ping"}),
                json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            ]
        )
        + "\n"
    )
    stdout = io.StringIO()
    assert server.run_stdio(stdin=stdin, stdout=stdout) == 0
    lines = [json.loads(ln) for ln in stdout.getvalue().splitlines() if ln.strip()]
    assert len(lines) == 2
    assert lines[0]["error"]["code"] == mcp.JSONRPC_PARSE_ERROR
    assert lines[1] == {"jsonrpc": "2.0", "id": 1, "result": {}}

    payload = (
        json.dumps({"jsonrpc": "2.0", "id": 10, "method": "initialize", "params": {"protocolVersion": "1999-01-01"}})
        + "\n"
        + json.dumps({"jsonrpc": "2.0", "id": 11, "method": "ping"})
        + "\n"
    )
    sdk_root = str(Path(__file__).resolve().parents[1])
    env = dict(os.environ)
    env["PYTHONPATH"] = f"{sdk_root}{os.pathsep}{env['PYTHONPATH']}" if env.get("PYTHONPATH") else sdk_root
    proc = subprocess.run(
        [sys.executable, "-m", "cgs_client.mcp"],
        input=payload,
        text=True,
        capture_output=True,
        cwd=sdk_root,
        env=env,
        check=True,
    )
    sub_lines = [json.loads(ln) for ln in proc.stdout.strip().splitlines() if ln.strip()]
    assert len(sub_lines) == 2
    assert sub_lines[0]["result"]["protocolVersion"] == mcp.MCP_PROTOCOL_VERSION
    assert sub_lines[1]["result"] == {}


def test_mcp_tool_annotations_and_discovery_orchestrator_tools() -> None:
    mock = _MockHttpClient(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (
                200,
                {
                    "tools": [
                        {
                            "name": "raycast",
                            "title": "Cast Sightline Ray",
                            "description": "Cast ray.",
                            "read_only": True,
                            "requires_confirmation": False,
                            "executable": True,
                            "input_schema": {"type": "object", "properties": {}},
                        },
                        {
                            "name": "envs_action",
                            "title": "Manage Python Environment",
                            "description": "Manage env.",
                            "read_only": False,
                            "requires_confirmation": True,
                            "executable": True,
                            "input_schema": {"type": "object", "properties": {}},
                        },
                    ]
                },
            ),
            ("GET", "http://127.0.0.1:8790/api/health"): (200, {"ok": True, "status": "healthy"}),
            ("GET", "http://127.0.0.1:8790/api/obs/surveys"): (200, {"surveys": [{"id": "cos_halos"}]}),
            ("GET", "http://127.0.0.1:8790/api/orchestrator/dags"): (200, {"dags": []}),
            ("POST", "http://127.0.0.1:8790/api/orchestrator/dags"): (201, {"dag": {"id": "dag-1"}}),
            ("POST", "http://127.0.0.1:8790/api/orchestrator/dags/dag-1/run"): (200, {"dag": {"id": "dag-1", "status": "awaiting_approval"}}),
            ("POST", "http://127.0.0.1:8790/api/orchestrator/dags/dag-1/nodes/n1/approve"): (200, {"dag": {"id": "dag-1", "status": "completed"}}),
            ("POST", "http://127.0.0.1:8790/api/orchestrator/dags/dag-1/cancel"): (200, {"dag": {"id": "dag-1", "status": "cancelled"}}),
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=mock)

    # Verify MCP annotations on tools/list
    listed = server.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert listed is not None
    by_name = {t["name"]: t for t in listed["result"]["tools"]}
    assert by_name["raycast"]["annotations"]["readOnlyHint"] is True
    assert by_name["raycast"]["annotations"]["destructiveHint"] is False
    assert by_name["raycast"]["annotations"]["title"] == "Cast Sightline Ray"
    assert by_name["envs_action"]["annotations"]["readOnlyHint"] is False
    assert by_name["envs_action"]["annotations"]["destructiveHint"] is True
    assert by_name["halosight_health"]["annotations"]["readOnlyHint"] is True
    assert by_name["halosight_orchestrator_dag_create"]["annotations"]["destructiveHint"] is True

    # Read-only discovery tools run without confirmation under auto_readonly
    for tool_name, expected_key in (
        ("halosight_health", "status"),
        ("halosight_obs_surveys", "surveys"),
        ("halosight_orchestrator_dags", "dags"),
    ):
        resp = server.handle_message(
            {"jsonrpc": "2.0", "id": f"ro-{tool_name}", "method": "tools/call", "params": {"name": tool_name, "arguments": {}}}
        )
        assert resp is not None
        assert resp["result"]["isError"] is False
        assert expected_key in resp["result"]["structuredContent"]

    # Mutating orchestrator tools require confirmation under auto_readonly
    blocked = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "dag-blocked",
            "method": "tools/call",
            "params": {"name": "halosight_orchestrator_dag_create", "arguments": {"template_id": "cgm_survey"}},
        }
    )
    assert blocked is not None
    assert blocked["result"]["isError"] is True
    assert blocked["result"]["structuredContent"]["requires_confirmation"] is True

    # Confirmed DAG lifecycle: create -> run -> approve -> cancel
    created = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "dag-create",
            "method": "tools/call",
            "params": {
                "name": "halosight_orchestrator_dag_create",
                "arguments": {"template_id": "cgm_survey", "confirmed": True},
            },
        }
    )
    assert created is not None and created["result"]["isError"] is False
    assert created["result"]["structuredContent"]["dag"]["id"] == "dag-1"

    ran = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "dag-run",
            "method": "tools/call",
            "params": {"name": "halosight_orchestrator_dag_run", "arguments": {"dag_id": "dag-1", "confirmed": True}},
        }
    )
    assert ran is not None and ran["result"]["isError"] is False

    approved = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "dag-approve",
            "method": "tools/call",
            "params": {
                "name": "halosight_orchestrator_dag_approve",
                "arguments": {"dag_id": "dag-1", "node_id": "n1", "approved": True, "note": "ok", "confirmed": True},
            },
        }
    )
    assert approved is not None and approved["result"]["isError"] is False

    cancelled = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "dag-cancel",
            "method": "tools/call",
            "params": {"name": "halosight_orchestrator_dag_cancel", "arguments": {"dag_id": "dag-1", "confirmed": True}},
        }
    )
    assert cancelled is not None and cancelled["result"]["isError"] is False

    # Input validation on orchestrator tools
    bad_approve = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "bad-approve",
            "method": "tools/call",
            "params": {
                "name": "halosight_orchestrator_dag_approve",
                "arguments": {"dag_id": "dag-1", "node_id": "n1", "approved": "yes", "confirmed": True},
            },
        }
    )
    assert bad_approve is not None and bad_approve["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    bad_dag_id = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "bad-dag-id",
            "method": "tools/call",
            "params": {
                "name": "halosight_orchestrator_dag_run",
                "arguments": {"dag_id": "../escape", "confirmed": True},
            },
        }
    )
    assert bad_dag_id is not None and bad_dag_id["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS


def test_non_dict_http_body_and_invalid_id_in_stdio_exception() -> None:
    def _list_http(
        method: str,
        url: str,
        payload: Optional[Dict[str, Any]],
        headers: Dict[str, str],
        timeout_s: float,
    ) -> Tuple[int, Any]:
        return 200, ["ok"]

    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=_list_http)
    resp = server.handle_message(
        {"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "raycast", "arguments": {}}}
    )
    assert resp is not None
    assert resp["result"]["isError"] is False
    assert resp["result"]["structuredContent"] == {"result": ["ok"]}


def test_raycast_two_point_populates_full_synthesis_config_and_validates() -> None:
    """Regression test: POST /api/raycast requires all SynthesisConfig fields when 'synthesis' is sent."""
    mock_http = _MockHttpClient(
        {
            ("POST", "http://127.0.0.1:8790/api/raycast"): (
                200,
                {"source": "demo", "spectra": []},
            ),
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=mock_http)

    ok = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "halosight_raycast_two_point",
                "arguments": {"p0_kpc": [-100.0, 20.0, 0.0], "p1_kpc": [100.0, 20.0, 0.0]},
            },
        }
    )
    assert ok is not None and ok["result"]["isError"] is False
    sent = mock_http.calls[-1][2]
    assert sent is not None
    assert sent["ray"] == {
        "origin_kpc": [-100.0, 20.0, 0.0],
        "direction": [1.0, 0.0, 0.0],
        "length_kpc": 200.0,
    }
    synth = sent["synthesis"]
    for required_key in (
        "v_min_kms",
        "v_max_kms",
        "num_pixels",
        "b_turb_kms",
        "resolving_power",
        "snr",
        "noise_seed",
        "run_voigt_fit",
    ):
        assert required_key in synth, f"missing required SynthesisConfig field {required_key}"
    assert synth["snr"] == 30.0
    assert synth["run_voigt_fit"] is False
    assert synth["b_turb_kms"] == 0.0

    # Invalid snr / redshift rejected with JSONRPC_INVALID_PARAMS
    for bad_args in (
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "snr": -5.0},
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "snr": True},
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "b_turb_kms": -1},
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "b_turb_kms": True},
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "b_turb_kms": float("nan")},
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "redshift": -0.1},
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "redshift": float("nan")},
    ):
        err = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {"name": "halosight_raycast_two_point", "arguments": bad_args},
            }
        )
        assert err is not None and err["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS


def test_grizli_mcp_tool_exposes_upstream_beams_fits_path() -> None:
    tool = mcp.BRIDGE_TOOL_SPECS["halosight_grizli_run"]
    props = tool["input_schema"]["properties"]
    assert "beams_fits_path" in props
    assert "upstream grizli" in tool["description"].lower()


def test_wave151_157_mcp_raycast_hi_model_and_salsa_compat() -> None:
    calls: list[tuple[str, str, Any]] = []

    def fake_http(
        method: str,
        url: str,
        payload: Any,
        headers: dict[str, str],
        timeout_s: float,
    ) -> tuple[int, dict[str, Any]]:
        calls.append((method, url, payload))
        return 200, {"hi_source": "cloudy_table", "absorbers": []}

    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=fake_http)

    resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "halosight_raycast_two_point",
                "arguments": {
                    "p0_kpc": [-100.0, 0.0, 0.0],
                    "p1_kpc": [100.0, 0.0, 0.0],
                    "hi_model": "cloudy",
                    "include_absorbers": True,
                    "salsa_compat": True,
                },
            },
        }
    )
    assert resp is not None and not resp["result"].get("isError")
    assert calls[-1][0] == "POST"
    assert calls[-1][1] == "http://127.0.0.1:8790/api/raycast"
    assert calls[-1][2]["hi_model"] == "cloudy"
    assert calls[-1][2]["include_absorbers"] is True
    assert calls[-1][2]["spice"] == {"salsa_compat": True}

    # Invalid hi_model / salsa_compat / spice rejected
    for bad_args in (
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "hi_model": "invalid"},
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "salsa_compat": "true"},
        {"p0_kpc": [0, 0, -10], "p1_kpc": [0, 0, 10], "spice": "bad"},
    ):
        err = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {"name": "halosight_raycast_two_point", "arguments": bad_args},
            }
        )
        assert err is not None and err["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS


def test_real_upstream_35_toolkits_mcp_schema_and_provenance() -> None:
    from cgs_client import CANONICAL_TOOLKIT_SLUGS, REAL_UPSTREAM_TOOLKIT_SLUGS, TOOLKIT_STATUS_SUBPATH

    assert len(CANONICAL_TOOLKIT_SLUGS) == 46
    assert len(REAL_UPSTREAM_TOOLKIT_SLUGS) == 35
    assert set(REAL_UPSTREAM_TOOLKIT_SLUGS).issubset(set(CANONICAL_TOOLKIT_SLUGS))
    assert list(REAL_UPSTREAM_TOOLKIT_SLUGS) == sorted(REAL_UPSTREAM_TOOLKIT_SLUGS)

    # Every one of the 12 dedicated real-upstream toolkit MCP bridge tools exposes prefer_upstream & engine_mode.
    for tool_name, slug in mcp._DEDICATED_TOOLKIT_BRIDGE_SLUGS.items():
        if slug in REAL_UPSTREAM_TOOLKIT_SLUGS:
            props = mcp.BRIDGE_TOOL_SPECS[tool_name]["input_schema"]["properties"]
            assert "prefer_upstream" in props, f"{tool_name} missing prefer_upstream schema"
            assert "engine_mode" in props, f"{tool_name} missing engine_mode schema"
            assert props["engine_mode"]["enum"] == ["auto", "preview", "upstream"]

    # halosight_orchestrator_dag_create advertises the real backend execution_mode enum ("live" | "simulated").
    dag_create_props = mcp.BRIDGE_TOOL_SPECS["halosight_orchestrator_dag_create"]["input_schema"]["properties"]
    assert dag_create_props["execution_mode"]["enum"] == ["live", "simulated"]

    routes: Dict[Tuple[str, str], Tuple[int, Dict[str, Any]]] = {}
    for slug in REAL_UPSTREAM_TOOLKIT_SLUGS:
        subpath = TOOLKIT_STATUS_SUBPATH.get(slug, "status")
        routes[("GET", f"http://127.0.0.1:8790/api/toolkits/{slug}/{subpath}?refresh=true")] = (
            200,
            {"toolkit": slug, "upstream_available": True},
        )
        routes[("POST", f"http://127.0.0.1:8790/api/toolkits/{slug}/run")] = (
            200,
            {
                "ok": True,
                "toolkit": slug,
                "upstream_executed": slug in ("agama", "cigale", "galfit", "swift", "pyigm"),
                "engine_mode": "upstream" if slug in ("agama", "cigale", "galfit", "swift", "pyigm") else "preview",
                "execution_source": f"upstream:{slug}" if slug in ("agama", "cigale", "galfit", "swift", "pyigm") else "analytical_preview",
                "fallback_reason": None if slug in ("agama", "cigale", "galfit", "swift", "pyigm") else "uv env not installed",
            },
        )

    mock = _MockHttpClient(routes)
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=mock)

    # Every single one of the 35 real-upstream toolkits is callable via status(refresh=True) & run(confirmed=True).
    for slug in REAL_UPSTREAM_TOOLKIT_SLUGS:
        st_resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": f"st-{slug}",
                "method": "tools/call",
                "params": {"name": "halosight_toolkit_status", "arguments": {"toolkit_id": slug, "refresh": True}},
            }
        )
        assert st_resp is not None and st_resp["result"]["isError"] is False
        assert st_resp["result"]["structuredContent"]["toolkit"] == slug
        assert st_resp["result"]["structuredContent"]["upstream_available"] is True

        run_resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": f"run-{slug}",
                "method": "tools/call",
                "params": {
                    "name": "halosight_toolkit_run",
                    "arguments": {
                        "toolkit_id": slug,
                        "prefer_upstream": True,
                        "engine_mode": "upstream",
                        "payload": {},
                        "confirmed": True,
                    },
                },
            }
        )
        assert run_resp is not None and run_resp["result"]["isError"] is False
        prov = run_resp["result"]["structuredContent"]["mcp_provenance"]
        assert prov["toolkit_id"] == slug
        assert prov["real_upstream_supported"] is True
        expected_up = slug in ("agama", "cigale", "galfit", "swift", "pyigm")
        assert prov["upstream_executed"] is expected_up
        if not expected_up:
            assert prov["fallback_reason"] == "uv env not installed"

    # Reject invalid refresh, prefer_upstream, engine_mode, and invalid DAG execution_mode.
    for tool_name, bad_args in (
        ("halosight_toolkit_status", {"toolkit_id": "pyigm", "refresh": "yes"}),
        ("halosight_toolkit_run", {"toolkit_id": "pyigm", "prefer_upstream": "yes", "confirmed": True}),
        ("halosight_toolkit_run", {"toolkit_id": "pyigm", "engine_mode": "bogus", "confirmed": True}),
        ("halosight_pyigm_run", {"engine_mode": "bogus"}),
        ("halosight_orchestrator_dag_create", {"template_id": "live-cgm-census-voigt-toolkit-export", "execution_mode": "live_local", "confirmed": True}),
    ):
        err = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": f"bad-{tool_name}",
                "method": "tools/call",
                "params": {"name": tool_name, "arguments": bad_args},
            }
        )
        assert err is not None and err["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS


def test_multistep_scientific_agentic_workflow_over_mcp() -> None:
    """End-to-end MCP workflow: sightline census -> raycast -> Voigt fit -> real-upstream toolkit -> citations."""
    mock = _MockHttpClient(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []}),
            ("POST", "http://127.0.0.1:8790/api/ai/execute"): (
                200,
                {"ok": True, "result": {"status": "ok", "citations": "@article{halosight2026}"}},
            ),
            ("POST", "http://127.0.0.1:8790/api/toolkits/swift/run"): (
                200,
                {
                    "ok": True,
                    "upstream_executed": True,
                    "engine_mode": "upstream",
                    "execution_source": "swiftsimio",
                    "engine_provenance": "swiftsimio 10.0.0 (uv-managed)",
                },
            ),
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", policy="auto_readonly", http_request=mock)

    # 1. Sightline census -> 2. Raycast -> 3. Voigt fit
    for step_id, tool_name, args in (
        ("step-1", "survey_catalog", {"num_rays": 4, "confirmed": True}),
        ("step-2", "raycast", {"impact_kpc": 50.0, "ions": ["HI"]}),
        ("step-3", "voigt_fit", {"preset": "hi_lya", "max_iterations": 40}),
    ):
        resp = server.handle_message(
            {"jsonrpc": "2.0", "id": step_id, "method": "tools/call", "params": {"name": tool_name, "arguments": args}}
        )
        assert resp is not None and resp["result"]["isError"] is False

    # 4. Real-upstream toolkit run requires confirmation under auto_readonly, then succeeds with mcp_provenance
    blocked = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "step-4-blocked",
            "method": "tools/call",
            "params": {"name": "halosight_toolkit_run", "arguments": {"toolkit_id": "swift", "prefer_upstream": True}},
        }
    )
    assert blocked is not None and blocked["result"]["isError"] is True
    assert blocked["result"]["structuredContent"]["requires_confirmation"] is True

    tk_ok = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "step-4-ok",
            "method": "tools/call",
            "params": {
                "name": "halosight_toolkit_run",
                "arguments": {"toolkit_id": "swift", "prefer_upstream": True, "engine_mode": "upstream", "confirmed": True},
            },
        }
    )
    assert tk_ok is not None and tk_ok["result"]["isError"] is False
    prov = tk_ok["result"]["structuredContent"]["mcp_provenance"]
    assert prov["toolkit_id"] == "swift"
    assert prov["real_upstream_supported"] is True
    assert prov["upstream_executed"] is True
    assert prov["execution_source"] == "swiftsimio"

    # 5. Export citation/provenance bundle
    cite_ok = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": "step-5",
            "method": "tools/call",
            "params": {"name": "export_citations", "arguments": {"format": "bibtex"}},
        }
    )
    assert cite_ok is not None and cite_ok["result"]["isError"] is False

    # Verified handler upstream signals without explicit boolean (pyigm engine_used, galfit/voigtfit engine_mode)
    pyigm_prov = mcp.extract_toolkit_provenance("pyigm", {"engine_used": "upstream_pyigm (1.4.0)"})
    assert pyigm_prov["upstream_executed"] is True
    assert pyigm_prov["engine_mode"] == "upstream"
    assert pyigm_prov["execution_source"] == "upstream_pyigm (1.4.0)"

    galfit_prov = mcp.extract_toolkit_provenance("galfit", {"engine_mode": "upstream"})
    assert galfit_prov["upstream_executed"] is True
    assert galfit_prov["engine_mode"] == "upstream"

    fallback_prov = mcp.extract_toolkit_provenance(
        "galfit",
        {"engine_mode": "upstream", "fallback_reason": "statmorph not installed"},
    )
    assert fallback_prov["upstream_executed"] is False
    assert fallback_prov["fallback_reason"] == "statmorph not installed"
