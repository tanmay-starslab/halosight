"""Offline unit & real-repo parity tests for `scripts/verify_api_route_parity.py`."""

from __future__ import annotations

import json
import sys
import textwrap
from pathlib import Path
from typing import Dict

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SCRIPTS_DIR.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_api_route_parity as parity  # noqa: E402


def _make_synthetic_repo(
    tmp_path: Path,
    rust_files: Dict[str, str],
    ui_ts: str,
    py_client: str,
) -> Path:
    """Create a minimal synthetic HaloSight repo layout under `tmp_path`."""
    server_src = tmp_path / parity.SERVER_SRC_REL
    server_src.mkdir(parents=True, exist_ok=True)
    for rel_name, content in rust_files.items():
        target = server_src / rel_name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(textwrap.dedent(content), encoding="utf-8")

    ui_path = tmp_path / parity.UI_CLIENT_REL
    ui_path.parent.mkdir(parents=True, exist_ok=True)
    ui_path.write_text(textwrap.dedent(ui_ts), encoding="utf-8")

    py_path = tmp_path / parity.PY_CLIENT_REL
    py_path.parent.mkdir(parents=True, exist_ok=True)
    py_path.write_text(textwrap.dedent(py_client), encoding="utf-8")

    return tmp_path


# ---------------------------------------------------------------------------
# Real repository parity tests
# ---------------------------------------------------------------------------


def test_real_repo_has_zero_phantom_api_routes() -> None:
    report = parity.audit_api_route_parity(REPO_ROOT)
    assert report.ok, f"Unexpected API route parity violations: {report.violations}"
    assert len(report.violations) == 0

    summary = report.to_dict()["summary"]
    assert summary["server_route_declarations"] >= 500
    assert summary["server_routes_unique"] >= 500
    assert summary["ui_client_calls"] >= 15
    assert summary["python_sdk_calls"] >= 50

    server_norms = {r.normalized_path for r in report.server_routes}
    assert "/api/health" in server_norms
    assert "/api/hosted/raycast" in server_norms
    assert "/api/ai/tasks/{param}/cancel" in server_norms

    # Test-only mock routes must NOT leak into production server routes.
    assert "/api/toolkits/mock-probe/status" not in server_norms
    assert "/api/slow-test" not in server_norms


def test_real_repo_cli_json_and_human_output(capsys: pytest.CaptureFixture[str]) -> None:
    rc_json = parity.main(["--repo-root", str(REPO_ROOT), "--json"])
    assert rc_json == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert payload["violations"] == []
    assert payload["summary"]["server_route_declarations"] >= 500
    assert payload["summary"]["ui_client_calls"] >= 15
    assert payload["summary"]["python_sdk_calls"] >= 50

    rc_human = parity.main(["--repo-root", str(REPO_ROOT)])
    assert rc_human == 0
    out_human = capsys.readouterr().out
    assert "PASS:" in out_human
    assert "Violations:                0" in out_human


# ---------------------------------------------------------------------------
# Normalization & matching unit tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("/api/health", "/api/health"),
        ("/api/envs?sizes=1&refresh=true", "/api/envs"),
        ("/api/ai/tasks/{id}/cancel", "/api/ai/tasks/{param}/cancel"),
        ("/api/ai/tasks/:id/cancel", "/api/ai/tasks/{param}/cancel"),
        ("/api/hf/{*path}", "/api/hf/{*wildcard}"),
        ("/api/hf/*path", "/api/hf/{*wildcard}"),
        ("http://127.0.0.1:8000/api/stats#section", "/api/stats"),
    ],
)
def test_normalize_route_path(raw: str, expected: str) -> None:
    assert parity.normalize_route_path(raw) == expected


def test_route_matches_exact_param_and_wildcard() -> None:
    # Exact matches and typos
    assert parity.route_matches("/api/health", "/api/health")
    assert not parity.route_matches("/api/helth", "/api/health")

    # Server parameter matching concrete client segment or client param
    assert parity.route_matches("/api/ai/tasks/abc123/cancel", "/api/ai/tasks/{param}/cancel")
    assert parity.route_matches("/api/ai/tasks/{param}/cancel", "/api/ai/tasks/{param}/cancel")
    assert not parity.route_matches("/api/ai/tasks/abc123/stop", "/api/ai/tasks/{param}/cancel")

    # Parameterized client route matching concrete toolkit server route
    assert parity.route_matches("/api/toolkits/{param}/status", "/api/toolkits/athena/status")
    assert not parity.route_matches("/api/toolkits/{param}/stauts", "/api/toolkits/athena/status")

    # Wildcard server route requires at least one trailing segment
    assert parity.route_matches("/api/hf/org/repo/data.bin", "/api/hf/{*wildcard}")
    assert not parity.route_matches("/api/hf", "/api/hf/{*wildcard}")


# ---------------------------------------------------------------------------
# Synthetic broken fixtures (typo, missing route, test-only mock route)
# ---------------------------------------------------------------------------


def test_synthetic_ui_typo_helth_detected(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _make_synthetic_repo(
        tmp_path,
        rust_files={
            "lib.rs": """
                pub fn build_router() -> Router {
                    Router::new()
                        .route("/api/health", get(health_handler))
                        .route("/api/toolkits/athena/status", get(athena_status))
                }
            """
        },
        ui_ts="""
            export async function checkHealth() {
                return fetch(`${API_BASE}/api/helth`);
            }
            export async function toolkitStatus(slug: string) {
                return fetch(`/api/toolkits/${encodeURIComponent(slug)}/status`);
            }
        """,
        py_client="""
            class Client:
                def health(self):
                    return self._request_json("GET", "/api/health")
        """,
    )

    rc = parity.main(["--repo-root", str(repo), "--json"])
    assert rc == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is False
    assert payload["summary"]["violations"] == 1
    violation = payload["violations"][0]
    assert violation["client"] == "ui"
    assert violation["raw_path"] == "/api/helth"
    assert violation["normalized_path"] == "/api/helth"


def test_synthetic_python_missing_and_parameterized_typo_detected(tmp_path: Path) -> None:
    repo = _make_synthetic_repo(
        tmp_path,
        rust_files={
            "lib.rs": """
                pub fn build_router() -> Router {
                    Router::new()
                        .route("/api/health", get(health_handler))
                        .route("/api/toolkits/cigale/status", get(cigale_status))
                }
            """
        },
        ui_ts="""
            export const ping = () => fetch(`${API_BASE}/api/health`);
        """,
        py_client="""
            class Client:
                def missing(self):
                    return self._request_json("GET", "/api/does-not-exist")
                def bad_toolkit(self, slug: str):
                    return self._request_json("GET", f"/api/toolkits/{slug}/stauts")
        """,
    )

    report = parity.audit_api_route_parity(repo)
    assert not report.ok
    assert len(report.violations) == 2
    violated_paths = {v.normalized_path for v in report.violations}
    assert violated_paths == {"/api/does-not-exist", "/api/toolkits/{param}/stauts"}
    assert all(v.client == "python_sdk" for v in report.violations)


def test_cfg_test_mock_routes_do_not_satisfy_client_calls(tmp_path: Path) -> None:
    repo = _make_synthetic_repo(
        tmp_path,
        rust_files={
            "lib.rs": """
                pub fn build_router() -> Router {
                    Router::new()
                        .route("/api/health", get(health_handler))
                }

                #[cfg(test)]
                mod tests {
                    #[test]
                    fn mock_server() {
                        let _mock = Router::new()
                            .route("/api/only-in-tests", get(mock_handler));
                    }
                }
            """
        },
        ui_ts="""
            export const callMock = () => fetch('/api/only-in-tests');
        """,
        py_client="""
            class Client:
                def health(self):
                    return self._request_json("GET", "/api/health")
        """,
    )

    report = parity.audit_api_route_parity(repo)
    assert not report.ok
    assert len(report.violations) == 1
    assert report.violations[0].normalized_path == "/api/only-in-tests"


# ---------------------------------------------------------------------------
# Parameterized routes, nested routers, comments/docstrings, and CLI errors
# ---------------------------------------------------------------------------


def test_synthetic_parameterized_legacy_and_nested_routers(tmp_path: Path) -> None:
    repo = _make_synthetic_repo(
        tmp_path,
        rust_files={
            "lib.rs": """
                fn sub_fn_router() -> Router {
                    Router::new().route("/status", get(sub_status))
                }

                pub fn build_router() -> Router {
                    let v2_items = Router::new().route("/items/:id", get(get_item));
                    let _quote = '"';
                    Router::new()
                        .route("/api/toolkits/{slug}/status", get(toolkit_status))
                        .route("/api/raycast/compound", post(compound_handler))
                        .route("/api/hf/{*path}", get(hf_proxy))
                        .nest("/api/v2", v2_items)
                        .nest("/api/fn-nested", sub_fn_router())
                        .nest(
                            "/api/inline",
                            Router::new().route("/ping", get(inline_ping)),
                        )
                }
            """
        },
        ui_ts="""
            // Comment mentioning /api/fake-comment-route should be ignored.
            /* Block comment mentioning /api/fake-block-route should be ignored. */
            export function isApi(url: string) {
                return url.startsWith('/api/');
            }
            export async function calls(slug: string, qs: string) {
                statusCache.invalidate('/api/toolkits/');
                await fetch(`/api/toolkits/${encodeURIComponent(slug)}/status?refresh=true`);
                await fetch(`${API_BASE}/api/raycast/compound${qs}`);
                await fetch(`${API_BASE}/api/v2/items/${slug}`);
                await fetch(`${API_BASE}/api/fn-nested/status`);
                await fetch(`${API_BASE}/api/inline/ping`);
            }
        """,
        py_client='''
            """Module docstring mentioning /api/fake-docstring-route."""

            class Client:
                def fetch_all(self, slug: str, item_id: str):
                    """Docstring mentioning /api/another-fake-route."""
                    self._request_json("GET", f"/api/toolkits/{slug}/status")
                    self._request_json("GET", f"/api/v2/items/{item_id}")
                    self._request_json("GET", "/api/hf/org/repo/file.bin")
                    self._request_json("GET", "/api/fn-nested/status")
                    self._request_json("GET", "/api/inline/ping")
        ''',
    )

    report = parity.audit_api_route_parity(repo)
    assert report.ok, f"Expected 0 violations, got: {report.violations}"
    assert len(report.ui_calls) == 5
    assert len(report.python_calls) == 5


def test_missing_repo_returns_exit_code_2(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    missing = tmp_path / "does-not-exist"
    rc = parity.main(["--repo-root", str(missing), "--json"])
    assert rc == 2
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is False
    assert "error" in payload


def test_unmounted_dead_helper_router_is_not_counted(tmp_path: Path) -> None:
    """Dead helper functions and unmounted modules must not satisfy client calls."""
    repo = _make_synthetic_repo(
        tmp_path,
        rust_files={
            "lib.rs": """
                fn unused_helper() -> Router {
                    Router::new().route("/api/dead", get(dead_handler))
                }

                pub fn build_router() -> Router {
                    Router::new().route("/api/health", get(health_handler))
                }
            """,
            "routes_labs.rs": """
                pub fn mount_science_lab_routes(router: Router) -> Router {
                    router.route("/api/maps/render", post(render_handler))
                }
            """,
        },
        ui_ts="""
            export const callDead = () => fetch('/api/dead');
        """,
        py_client="""
            class Client:
                def maps(self):
                    return self._request_json("POST", "/api/maps/render")
        """,
    )

    report = parity.audit_api_route_parity(repo)
    assert not report.ok
    violated = {(v.client, v.normalized_path) for v in report.violations}
    assert violated == {("ui", "/api/dead"), ("python_sdk", "/api/maps/render")}


def test_nested_helper_with_trailing_comma_and_inner_nest(tmp_path: Path) -> None:
    """Trailing commas in `.nest(...)` and nested `.nest(...)` inside helpers preserve prefixes."""
    repo = _make_synthetic_repo(
        tmp_path,
        rust_files={
            "lib.rs": """
                fn sub() -> Router {
                    Router::new().nest(
                        "/v2",
                        Router::new().route("/ping", get(ping_handler)),
                    )
                }

                pub fn build_router() -> Router {
                    Router::new().nest(
                        "/api",
                        sub(),
                    )
                }
            """
        },
        ui_ts="""
            export const okCall = () => fetch(`${API_BASE}/api/v2/ping`);
            export const badCall = () => fetch(`${API_BASE}/api/ping`);
        """,
        py_client="""
            class Client:
                def ping(self):
                    return self._request_json("GET", "/api/v2/ping")
        """,
    )

    report = parity.audit_api_route_parity(repo)
    assert not report.ok
    assert len(report.violations) == 1
    assert report.violations[0].client == "ui"
    assert report.violations[0].normalized_path == "/api/ping"
    assert {r.normalized_path for r in report.server_routes} == {"/api/v2/ping"}

