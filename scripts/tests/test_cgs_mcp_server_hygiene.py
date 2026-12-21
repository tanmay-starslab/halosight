"""Fast offline hygiene tests for scripts/cgs_mcp_server.py."""

from __future__ import annotations

import io
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from unittest import mock

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import cgs_mcp_server as mcp  # noqa: E402


class _MockHttp:
    def __init__(self, routes: Optional[Dict[Tuple[str, str], Tuple[int, Dict[str, Any]]]] = None) -> None:
        self.routes = routes or {}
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


def test_malformed_jsonrpc_envelopes_methods_and_params() -> None:
    http = _MockHttp({("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []})})
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=http)

    # Non-dict / wrong jsonrpc / missing or invalid method -> -32600
    for bad_msg in (
        None,
        "ping",
        42,
        [],
        [{"jsonrpc": "2.0", "id": 1, "method": "ping"}],
        {"id": 1, "method": "ping"},
        {"jsonrpc": "1.0", "id": 1, "method": "ping"},
        {"jsonrpc": "2.0", "id": 2},
        {"jsonrpc": "2.0", "id": 3, "method": None},
        {"jsonrpc": "2.0", "id": 4, "method": 123},
        {"jsonrpc": "2.0", "id": 5, "method": ""},
        {"jsonrpc": "2.0", "id": 6, "method": "   "},
        {"jsonrpc": "2.0", "id": 7, "method": "ping\x00evil"},
        {"jsonrpc": "2.0", "id": 8, "method": "ping\n"},
    ):
        resp = server.handle_message(bad_msg)
        assert resp is not None
        assert resp["jsonrpc"] == "2.0"
        assert resp["error"]["code"] == mcp.JSONRPC_INVALID_REQUEST

    # Invalid id types including huge int (> int_max_str_digits) -> -32600 with id=None
    for bad_id in (True, False, {"a": 1}, [1], float("nan"), float("inf"), float("-inf"), 10**5000):
        resp = server.handle_message({"jsonrpc": "2.0", "id": bad_id, "method": "ping"})
        assert resp is not None
        assert resp["id"] is None
        assert resp["error"]["code"] == mcp.JSONRPC_INVALID_REQUEST

    # Invalid params types -> -32602
    for bad_params in ([1, 2], "bad", 7, True, False):
        resp = server.handle_message({"jsonrpc": "2.0", "id": 9, "method": "tools/list", "params": bad_params})
        assert resp is not None
        assert resp["id"] == 9
        assert resp["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # Unknown method -> -32601; notification (no id) -> None
    unk_method = server.handle_message({"jsonrpc": "2.0", "id": 10, "method": "resources/list"})
    assert unk_method is not None
    assert unk_method["error"]["code"] == mcp.JSONRPC_METHOD_NOT_FOUND
    assert server.handle_message({"jsonrpc": "2.0", "method": "unknown/notify"}) is None


def test_unknown_tool_and_invalid_tools_call_params() -> None:
    http = _MockHttp({("GET", "http://127.0.0.1:8790/api/ai/tools"): (200, {"tools": []})})
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=http)

    for bad_params in (
        None,
        {},
        {"name": ""},
        {"name": "   "},
        {"name": 42},
        {"name": "raycast\x00bad"},
        {"name": "raycast", "arguments": "not-a-dict"},
        {"name": "raycast", "arguments": [1, 2]},
        {"name": "raycast", "arguments": {"confirmed": "true"}},
        {"name": "raycast", "confirmed": 1},
    ):
        resp = server.handle_message({"jsonrpc": "2.0", "id": 20, "method": "tools/call", "params": bad_params})
        assert resp is not None
        assert resp["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS

    # Unknown tool name returns clean -32602 without calling POST /api/ai/execute
    unknown = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 21,
            "method": "tools/call",
            "params": {"name": "definitely_not_a_real_tool", "arguments": {}},
        }
    )
    assert unknown is not None
    assert unknown["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS
    assert "Unknown tool" in unknown["error"]["message"]
    assert all(call[0] != "POST" for call in http.calls)

    # Overflowing numeric arguments in halosight_raycast_two_point return -32602 (no OverflowError)
    for bad_ray_args in (
        {"p0_kpc": [10**400, 0, 0], "p1_kpc": [0, 0, 1]},
        {"p0_kpc": [0, 0, 0], "p1_kpc": [0, 0, 1], "redshift": 10**400},
        {"p0_kpc": [0, 0, 0], "p1_kpc": [0, 0, 1], "snr": 10**400},
    ):
        resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 22,
                "method": "tools/call",
                "params": {"name": "halosight_raycast_two_point", "arguments": bad_ray_args},
            }
        )
        assert resp is not None
        assert resp["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS


def test_secret_redaction_in_error_strings_and_error_bodies() -> None:
    secret_tok = "tok_live_SuperSecretTokenValue_99"
    # Assemble synthetic JWT at runtime so static secret scanners do not flag test fixtures.
    jwt_tok = ".".join(["eyJ" + "hbGciOiJIUzI1NiJ9", "eyJ" + "zdWIiOiJ1c2VyMTIzNCJ9", "signaturePart98765"])
    gh_tok = "ghp_1234567890abcdefghijklmnopqrstuv"
    sk_tok = "sk-abcdef1234567890abcdef123456"

    sample = (
        f"Failed connecting to https://alice:hunter2@host.example/api?api_key=abc123&token=xyz789 "
        f"with Authorization: Bearer {secret_tok} and CGS_AUTH_TOKEN={secret_tok} "
        f"and {jwt_tok} and {gh_tok} and {sk_tok}"
    )
    redacted = mcp.redact_secrets(sample, [secret_tok])
    for leaked in ("alice", "hunter2", "abc123", "xyz789", secret_tok, jwt_tok, gh_tok, sk_tok):
        assert leaked not in redacted
    assert "<redacted>" in redacted

    # Server redacts secrets from raised HTTP exceptions, error responses, and unknown tool names
    def _leaking_http(
        method: str,
        url: str,
        payload: Optional[Dict[str, Any]],
        headers: Dict[str, str],
        timeout_s: float,
    ) -> Tuple[int, Dict[str, Any]]:
        if url.endswith("/api/ai/tools"):
            raise RuntimeError(f"boom Authorization: Bearer {secret_tok} raw={secret_tok} https://u:p@x.test/")
        return (
            401,
            {
                "ok": False,
                "error": f"unauthorized for {secret_tok}",
                "api_key": "inline-api-key-val",
                "authorization": f"Bearer {secret_tok}",
                "nested": {"detail": f"token={gh_tok}"},
            },
        )

    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", auth_token=secret_tok, http_request=_leaking_http)

    list_err = server.handle_message({"jsonrpc": "2.0", "id": 30, "method": "tools/list"})
    assert list_err is not None
    assert list_err["error"]["code"] == mcp.JSONRPC_INTERNAL_ERROR
    assert secret_tok not in list_err["error"]["message"]
    assert "u:p@" not in list_err["error"]["message"]
    assert "<redacted>" in list_err["error"]["message"]

    call_err = server.handle_message(
        {"jsonrpc": "2.0", "id": 31, "method": "tools/call", "params": {"name": "raycast", "arguments": {}}}
    )
    assert call_err is not None
    assert call_err["result"]["isError"] is True
    serialized = json.dumps(call_err)
    for leaked in (secret_tok, "inline-api-key-val", gh_tok):
        assert leaked not in serialized

    # Unknown tool echoing token is also redacted
    unk_tok = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 32,
            "method": "tools/call",
            "params": {"name": f"bad_{secret_tok}", "arguments": {}},
        }
    )
    assert unk_tok is not None
    assert unk_tok["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS
    assert secret_tok not in unk_tok["error"]["message"]

    # default_http_request redacts secrets from raised RuntimeError
    fake_opener = mock.MagicMock()
    fake_opener.open.side_effect = RuntimeError(f"upstream failed: Authorization: Bearer {secret_tok}")
    with mock.patch("urllib.request.build_opener", return_value=fake_opener):
        with pytest.raises(RuntimeError) as exc_info:
            mcp.default_http_request(
                "GET",
                "http://127.0.0.1:8790/api/health",
                None,
                {"Authorization": f"Bearer {secret_tok}"},
                5.0,
            )
    assert secret_tok not in str(exc_info.value)
    assert "<redacted>" in str(exc_info.value)

    # default_http_request redacts quoted secret with spaces and 302/401 error bodies
    spaced_redacted = mcp.redact_secrets('{"token": "my spaced secret value", "ok": false}')
    assert "my spaced secret value" not in spaced_redacted
    assert '"token": "<redacted>"' in spaced_redacted

    # Edge cases: Authorization schemes/unprefixed headers, escaped quotes, @ in password, wss/ftp userinfo
    for raw_text, leaked_vals in (
        ('{"Authorization": "Token MyPlainWordSecret"}', ("MyPlainWordSecret",)),
        ('{"Authorization": "Digest mydigestword"}', ("mydigestword",)),
        ('Authorization: Digest username="admin", response="deadbeef1234"', ("username", "admin", "deadbeef1234")),
        ("Authorization: rawtok123456", ("rawtok123456",)),
        ('{"token": "first\\"secondPart", "ok": false}', ("first", "secondPart")),
        ("https://alice:p@ssword@host.example/api", ("alice", "p@ssword", "ssword")),
        ("wss://alice:hunter2@host.example/ws", ("alice", "hunter2")),
        ("ftp://alice:hunter2@host.example/file", ("alice", "hunter2")),
    ):
        cleaned = mcp.redact_secrets(raw_text)
        for leaked in leaked_vals:
            assert leaked not in cleaned
        assert "<redacted>" in cleaned

    # Ensure Digest header redacts all parameters without leaking trailing response values or eating subsequent text
    digest_and_more = mcp.redact_secrets(
        'Authorization: Digest username="admin", realm="example", response="deadbeef1234" and CGS_AUTH_TOKEN=tok1234'
    )
    assert digest_and_more == "Authorization: Digest <redacted> and CGS_AUTH_TOKEN=<redacted>"

    # Subclass/handler returning isError=True with content[*].text and no structuredContent is redacted
    class _ContentOnlyErrorServer(mcp.CgsMcpServer):
        def handle_message(self, msg: Any) -> Optional[Dict[str, Any]]:
            return super()._sanitize_response(
                msg.get("id") if isinstance(msg, dict) else None,
                {
                    "jsonrpc": "2.0",
                    "id": msg.get("id") if isinstance(msg, dict) else None,
                    "result": {
                        "isError": True,
                        "content": [{"type": "text", "text": f"failed Authorization: Bearer {secret_tok}"}],
                    },
                },
            )

    content_only_server = _ContentOnlyErrorServer(
        base_url="http://127.0.0.1:8790", auth_token=secret_tok, http_request=_MockHttp()
    )
    content_err = content_only_server.handle_message({"jsonrpc": "2.0", "id": 33, "method": "ping"})
    assert content_err is not None
    assert secret_tok not in content_err["result"]["content"][0]["text"]
    assert "<redacted>" in content_err["result"]["content"][0]["text"]

    with mock.patch(
        "cgs_mcp_server._sdk_default_http_request",
        return_value=(302, {"error": "Blocked cross-host redirect to http://u:p@evil.test/?token=qtok999"}),
    ):
        status_r, body_r = mcp.default_http_request(
            "GET",
            "http://127.0.0.1:8790/redirect",
            None,
            {"Authorization": f"Bearer {secret_tok}"},
            5.0,
        )
    assert status_r == 302
    assert "u:p@" not in str(body_r["error"])
    assert "qtok999" not in str(body_r["error"])
    assert "Blocked cross-host redirect" in str(body_r["error"])


def test_dynamic_backend_tool_still_dispatches_and_non_exec_rejected() -> None:
    http = _MockHttp(
        {
            ("GET", "http://127.0.0.1:8790/api/ai/tools"): (
                200,
                {
                    "tools": [
                        {
                            "name": "dyn_live_tool",
                            "executable": True,
                            "read_only": True,
                            "input_schema": {"type": "object"},
                        },
                        {
                            "name": "manifest_only_tool",
                            "executable": False,
                            "read_only": True,
                            "input_schema": {"type": "object"},
                        },
                    ]
                },
            ),
            ("POST", "http://127.0.0.1:8790/api/ai/execute"): (
                200,
                {"ok": True, "tool": "dyn_live_tool", "result": {"v": 7}},
            ),
        }
    )
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=http)

    ok = server.handle_message(
        {"jsonrpc": "2.0", "id": 40, "method": "tools/call", "params": {"name": "dyn_live_tool", "arguments": {}}}
    )
    assert ok is not None and ok["result"]["isError"] is False
    assert ok["result"]["structuredContent"]["result"] == {"v": 7}

    denied = server.handle_message(
        {"jsonrpc": "2.0", "id": 41, "method": "tools/call", "params": {"name": "manifest_only_tool", "arguments": {}}}
    )
    assert denied is not None and denied["error"]["code"] == mcp.JSONRPC_INVALID_PARAMS
    assert "Unknown tool" in denied["error"]["message"]


def test_stdio_oversized_line_deep_nesting_and_bytes_parse_safety() -> None:
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=_MockHttp())

    # Oversized single line followed by deep nesting and a valid ping still handles the ping cleanly
    oversized = "{" + ("a" * (mcp.MAX_REQUEST_LINE_BYTES + 128)) + "}"
    deep_nested = "[" * 2500 + "]" * 2500
    stdin = io.StringIO(
        "\n".join(
            [
                oversized,
                deep_nested,
                json.dumps({"jsonrpc": "2.0", "id": 101, "method": "ping"}),
            ]
        )
        + "\n"
    )
    stdout = io.StringIO()
    assert server.run_stdio(stdin=stdin, stdout=stdout) == 0

    lines = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    assert len(lines) == 3
    assert lines[0]["error"]["code"] == mcp.JSONRPC_INVALID_REQUEST
    assert "exceeded" in lines[0]["error"]["message"]
    # Python 3.11 hits RecursionError (-32700); Python >=3.12 decodes 2,500 arrays and returns -32600.
    assert lines[1]["error"]["code"] in (mcp.JSONRPC_PARSE_ERROR, mcp.JSONRPC_INVALID_REQUEST)
    assert lines[2] == {"jsonrpc": "2.0", "id": 101, "result": {}}

    # Deterministically exercise the RecursionError recovery path regardless of interpreter JSON depth limit
    real_loads = json.loads

    def _loads_with_recursion_error(s: str, *args: Any, **kwargs: Any) -> Any:
        if s == '{"deep":true}':
            raise RecursionError("maximum recursion depth exceeded")
        return real_loads(s, *args, **kwargs)

    rec_stdin = io.StringIO(
        "\n".join(
            [
                '{"deep":true}',
                json.dumps({"jsonrpc": "2.0", "id": 102, "method": "ping"}),
            ]
        )
        + "\n"
    )
    rec_stdout = io.StringIO()
    with mock.patch.object(mcp.json, "loads", side_effect=_loads_with_recursion_error):
        assert server.run_stdio(stdin=rec_stdin, stdout=rec_stdout) == 0
    rec_lines = [json.loads(line) for line in rec_stdout.getvalue().splitlines() if line.strip()]
    assert len(rec_lines) == 2
    assert rec_lines[0]["error"]["code"] == mcp.JSONRPC_PARSE_ERROR
    assert rec_lines[1] == {"jsonrpc": "2.0", "id": 102, "result": {}}

    # Exact max_bytes payload + trailing '\n' is accepted; max_bytes + 1 is rejected
    exact_str = "a" * 16 + "\n"
    line_ok, over_ok = mcp._readline_bounded(io.StringIO(exact_str), 16)
    assert (line_ok, over_ok) == (exact_str, False)
    line_b_ok, over_b_ok = mcp._readline_bounded(io.BytesIO(exact_str.encode("utf-8")), 16)
    assert (line_b_ok, over_b_ok) == (exact_str, False)
    _, over_too_long = mcp._readline_bounded(io.StringIO("a" * 17 + "\n"), 16)
    assert over_too_long is True

    # Invalid UTF-8 on bytes stream emits parse error (-32700) without aborting subsequent valid requests
    bytes_stream = io.BytesIO(
        b"\xff\xfe\xfd\n" + json.dumps({"jsonrpc": "2.0", "id": 103, "method": "ping"}).encode("utf-8") + b"\n"
    )
    bytes_stdout = io.StringIO()
    assert server.run_stdio(stdin=bytes_stream, stdout=bytes_stdout) == 0
    bytes_lines = [json.loads(line) for line in bytes_stdout.getvalue().splitlines() if line.strip()]
    assert len(bytes_lines) == 2
    assert bytes_lines[0]["error"]["code"] == mcp.JSONRPC_PARSE_ERROR
    assert bytes_lines[1] == {"jsonrpc": "2.0", "id": 103, "result": {}}


def test_oversized_error_truncation_and_oversized_payload_guards() -> None:
    secret_tok = "tok_boundary_SecretValue_888"

    # Secret placed past truncation boundary is redacted BEFORE slicing
    long_err = ("x" * (mcp.MAX_ERROR_MESSAGE_CHARS + 50)) + secret_tok
    truncated = mcp.redact_secrets(long_err, [secret_tok])
    assert len(truncated) == mcp.MAX_ERROR_MESSAGE_CHARS
    assert truncated.endswith("... [truncated]")
    assert secret_tok not in truncated

    # Oversized outbound HTTP POST payload is rejected cleanly before network
    with pytest.raises(ValueError, match="exceeded"):
        mcp.default_http_request(
            "POST",
            "http://127.0.0.1:8790/api/ai/execute",
            {"blob": "z" * (mcp.MAX_REQUEST_LINE_BYTES + 64)},
            {},
            5.0,
        )

    # Oversized timeout / retry_backoff_s raises ValueError (not OverflowError)
    with pytest.raises(ValueError):
        mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", timeout_s=10**400)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        mcp.default_http_request("GET", "http://127.0.0.1:8790/api/health", None, {}, 10**400)  # type: ignore[arg-type]

    # _read_bounded rejects negative/bool max_bytes
    with pytest.raises(ValueError):
        mcp._read_bounded(io.BytesIO(b"abc"), -1)
    with pytest.raises(ValueError):
        mcp._read_bounded(io.BytesIO(b"abc"), True)  # type: ignore[arg-type]

    # Huge tool response (> MAX_RESPONSE_BYTES) returns clean JSON-RPC internal error
    big_blob = "b" * (mcp.MAX_RESPONSE_BYTES + 64)
    big_http = _MockHttp({("POST", "http://127.0.0.1:8790/api/ai/execute"): (200, {"ok": True, "blob": big_blob})})
    server = mcp.CgsMcpServer(base_url="http://127.0.0.1:8790", http_request=big_http)
    resp = server.handle_message(
        {"jsonrpc": "2.0", "id": 50, "method": "tools/call", "params": {"name": "raycast", "arguments": {}}}
    )
    assert resp is not None
    assert resp["error"]["code"] == mcp.JSONRPC_INTERNAL_ERROR
    assert "exceeded" in resp["error"]["message"]


def test_stdio_unserializable_id_and_main_startup_error_redaction(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    secret_tok = "tok_startup_Secret_42"

    # run_stdio handles circular response returned by subclass without crashing
    class _CircularServer(mcp.CgsMcpServer):
        def handle_message(self, msg: Any) -> Optional[Dict[str, Any]]:
            cyclic: Dict[str, Any] = {}
            cyclic["self"] = cyclic
            return {"jsonrpc": "2.0", "id": msg.get("id") if isinstance(msg, dict) else None, "result": cyclic}

    cyclic_server = _CircularServer(base_url="http://127.0.0.1:8790", auth_token=secret_tok, http_request=_MockHttp())
    out = io.StringIO()
    assert cyclic_server.run_stdio(stdin=io.StringIO('{"jsonrpc":"2.0","id":7,"method":"ping"}\n'), stdout=out) == 0
    resp = json.loads(out.getvalue().strip())
    assert resp["id"] == 7
    assert resp["error"]["code"] == mcp.JSONRPC_INTERNAL_ERROR
    assert "serialization" in resp["error"]["message"].lower()

    # main() returns 1 and redacts secrets if CgsMcpServer() startup validation fails
    monkeypatch.setenv("CGS_URL", f"http://admin:{secret_tok}@127.0.0.1:8790")
    monkeypatch.setenv("CGS_AUTH_TOKEN", secret_tok)
    rc = mcp.main()
    assert rc == 1
    captured = capsys.readouterr()
    assert secret_tok not in captured.err
    assert "halosight-mcp failed to start" in captured.err


def test_redact_secrets_url_userinfo_linear_time() -> None:
    """Regression test: _URL_USERINFO_RE and _AUTH_HEADER_RE stay linear-time on long adversarial inputs."""
    samples = (
        "x" * 50000,
        "https://" + "a" * 50000,
        "a://" * 10000,
        '{"token": "' + "a" * 50000,
        "Authorization: Digest " + "a=b, " * 10000,
        "Authorization: Digest " + 'a="' + "x" * 50000,
    )
    for sample in samples:
        start = time.monotonic()
        mcp.redact_secrets(sample, max_chars=None)
        elapsed = time.monotonic() - start
        assert elapsed < 0.5, f"redact_secrets took {elapsed:.3f}s on adversarial input of len {len(sample)}"

    # Confirm valid URL userinfo redaction remains intact with the leading scheme boundary anchor
    for raw_url, leaked_parts in (
        ("https://alice:hunter2@host.example/api", ("alice", "hunter2")),
        ("url=https://bob:s3cret@host.example/path", ("bob", "s3cret")),
        ("wss://carol:pass123@host.example/ws", ("carol", "pass123")),
        ("ftp://dave:p@ssword@host.example/file", ("dave", "p@ssword", "ssword")),
    ):
        redacted = mcp.redact_secrets(raw_url)
        for leaked in leaked_parts:
            assert leaked not in redacted
        assert "<redacted>@" in redacted
