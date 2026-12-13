"""Verification tests for CI workflow hygiene, dependency pinning, cross-platform coverage, and E2E helpers."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
REQS = ROOT / ".github" / "requirements"

sys.path.insert(0, str(ROOT / "scripts"))
import release_checks  # noqa: E402


def _load_yaml(path: Path) -> dict:
    yaml = pytest.importorskip("yaml")
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def test_yt_formats_ray_parity_enabled_with_cgs_require_yt_in_ci() -> None:
    ci = _load_yaml(WORKFLOWS / "ci.yml")
    rust_job = ci["jobs"]["rust"]
    env = rust_job["steps"][-1].get("env", {})
    assert env.get("CGS_REQUIRE_H5") == "1"
    assert env.get("CGS_REQUIRE_YT") == "1"
    rust_reqs = (REQS / "rust.txt").read_text(encoding="utf-8")
    assert re.search(r"(?m)^yt==\S+", rust_reqs), "rust.txt must pin yt"


def test_cross_platform_ci_and_tauri_resource_validation() -> None:
    ci = _load_yaml(WORKFLOWS / "ci.yml")

    xp = ci["jobs"]["cross-platform"]
    assert set(xp["strategy"]["matrix"]["os"]) >= {"macos-latest", "windows-latest"}
    xp_runs = "\n".join(str(s.get("run", "")) for s in xp["steps"])
    assert "cargo test --locked --workspace" in xp_runs
    assert "cargo test --locked --manifest-path src-tauri/Cargo.toml" in xp_runs
    assert "cargo clippy --locked --workspace --all-targets -- -D warnings" in xp_runs
    assert "cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings" in xp_runs

    tauri = ci["jobs"]["tauri"]
    assert "ui" in tauri["needs"]
    tauri_uses = [str(s.get("uses", "")) for s in tauri["steps"]]
    assert any(u.startswith("actions/download-artifact@") for u in tauri_uses)
    tauri_runs = "\n".join(str(s.get("run", "")) for s in tauri["steps"])
    assert "<!doctype html>" not in tauri_runs, "tauri job must use ui-e2e-bundle instead of a 1-line stub"
    assert "release_checks.py tauri-resources" in tauri_runs


def test_check_tauri_resources_validates_dist_and_bundle_paths(tmp_path: Path) -> None:
    # Real repo resources exist; only frontendDist depends on ui/dist build output.
    repo_conf = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
    for src in repo_conf["bundle"]["resources"]:
        resolved = (ROOT / "src-tauri" / src).resolve()
        assert resolved.exists(), f"Missing bundled Tauri resource: {src}"

    # Synthetic passing and failing configs
    proj = tmp_path / "app"
    tauri_dir = proj / "src-tauri"
    tauri_dir.mkdir(parents=True)
    dist = proj / "ui" / "dist"
    dist.mkdir(parents=True)
    (dist / "index.html").write_text("<html></html>\n", encoding="utf-8")
    (proj / "LICENSE").write_text("MIT\n", encoding="utf-8")
    (proj / "portals").mkdir()
    (proj / "portals" / "index.html").write_text("ok\n", encoding="utf-8")

    conf_path = tauri_dir / "tauri.conf.json"
    conf_path.write_text(
        json.dumps(
            {
                "build": {"frontendDist": "../ui/dist"},
                "bundle": {"resources": {"../LICENSE": "LICENSE", "../portals": "portals"}},
            }
        ),
        encoding="utf-8",
    )
    assert release_checks.check_tauri_resources(conf_path) is None

    (dist / "index.html").unlink()
    assert "frontendDist" in (release_checks.check_tauri_resources(conf_path) or "")

    (dist / "index.html").write_text("<html></html>\n", encoding="utf-8")
    (proj / "LICENSE").unlink()
    assert "does not exist" in (release_checks.check_tauri_resources(conf_path) or "")


def test_python_ci_deps_pinned_and_pip_caches_keyed_on_requirements() -> None:
    ci_text = (WORKFLOWS / "ci.yml").read_text(encoding="utf-8")
    ci = _load_yaml(WORKFLOWS / "ci.yml")

    for req_file in sorted(REQS.glob("*.txt")):
        lines = [
            ln.strip()
            for ln in req_file.read_text(encoding="utf-8").splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        ]
        assert lines, f"{req_file} is empty"
        for ln in lines:
            if ln.startswith("-r "):
                continue
            assert "==" in ln, f"Unpinned requirement {ln!r} in {req_file.name}"

    pip_cache_paths = []
    for job_id, job in ci["jobs"].items():
        for step in job.get("steps", []):
            with_cfg = step.get("with", {}) or {}
            if with_cfg.get("cache") == "pip":
                dep_path = str(with_cfg.get("cache-dependency-path", ""))
                assert ".github/workflows/ci.yml" not in dep_path, (
                    f"Job {job_id} keys pip cache on ci.yml instead of requirements files"
                )
                assert ".github/requirements/" in dep_path, (
                    f"Job {job_id} must key pip cache on .github/requirements/"
                )
                pip_cache_paths.append(dep_path)
            run_cmd = str(step.get("run", ""))
            for line in run_cmd.splitlines():
                if "pip install" in line:
                    assert "-r .github/requirements/" in line or "cgs-dist" in line, (
                        f"Job {job_id} has unpinned pip install: {line!r}"
                    )
    assert len(pip_cache_paths) >= 6
    assert "cache-dependency-path: .github/workflows/ci.yml" not in ci_text


def test_python_sdk_ci_tests_sdist_wheel_and_halosight_mcp() -> None:
    ci = _load_yaml(WORKFLOWS / "ci.yml")
    sdk_steps = ci["jobs"]["python-sdk"]["steps"]
    smoke = "\n".join(str(s.get("run", "")) for s in sdk_steps)
    assert "*.tar.gz" in smoke
    assert "*.whl" in smoke
    assert "cgs_client.mcp" in smoke
    assert "halosight-mcp" in smoke
    assert (ROOT / "python" / "cgs_client" / "tests" / "test_mcp.py").is_file()


def test_workflow_actions_pinned_to_commit_shas_and_supply_chain_audited() -> None:
    sha_re = re.compile(r"^[^@]+@[0-9a-f]{40}$")
    for wf_file in ("ci.yml", "ruff.yml", "release.yml", "joss-paper.yml", "tooltip-sweep.yml", "openqodex.yml"):
        wf = _load_yaml(WORKFLOWS / wf_file)
        for job_id, job in wf["jobs"].items():
            if "uses" in job:
                assert str(job["uses"]).startswith("./.github/workflows/") or sha_re.match(str(job["uses"])), (
                    f"{wf_file}:{job_id} uses unpinned action {job['uses']!r}"
                )
            for step in job.get("steps", []):
                if "uses" in step:
                    uses = str(step["uses"])
                    assert sha_re.match(uses), f"{wf_file}:{job_id} uses unpinned action {uses!r}"

    dependabot = _load_yaml(ROOT / ".github" / "dependabot.yml")
    ecosystems = {(u["package-ecosystem"], u["directory"]) for u in dependabot["updates"]}
    assert ("cargo", "/") in ecosystems
    assert ("cargo", "/src-tauri") in ecosystems
    assert ("npm", "/ui") in ecosystems
    assert ("pip", "/.github/requirements") in ecosystems
    assert ("pip", "/python/cgs_client") in ecosystems
    assert ("github-actions", "/") in ecosystems

    deny = tomllib.loads((ROOT / "deny.toml").read_text(encoding="utf-8"))
    assert "advisories" in deny and "licenses" in deny and "sources" in deny

    ci = _load_yaml(WORKFLOWS / "ci.yml")
    sec_steps = ci["jobs"]["security-audit"]["steps"]
    sec_uses = [str(s.get("uses", "")) for s in sec_steps]
    sec_runs = "\n".join(str(s.get("run", "")) for s in sec_steps)
    assert any("cargo-deny-action@" in u for u in sec_uses)
    assert "npm audit" in sec_runs
    assert "pip_audit" in sec_runs


def test_ci_no_duplicate_tag_trigger_and_full_tooltip_sweep_sharded() -> None:
    ci = _load_yaml(WORKFLOWS / "ci.yml")
    on_block = ci[True]
    assert "tags" not in on_block["push"], "ci.yml must not double-trigger on v* tags (release.yml calls ci.yml)"
    assert "workflow_call" in on_block

    ui_e2e_runs = "\n".join(str(s.get("run", "")) for s in ci["jobs"]["ui-e2e"]["steps"])
    assert "scripts/tooltip_sweep.py" in ui_e2e_runs
    assert "--max-anchors" not in ui_e2e_runs
    # the required check must open the 3D frame, where duplicate tooltips came from (#2776)
    for state in ("tab:(cgm", "split-view", "page:/portals/unified3d"):
        assert state in ui_e2e_runs, f"ui-e2e tooltip sweep must cover {state}"

    sweep_wf = _load_yaml(WORKFLOWS / "tooltip-sweep.yml", "openqodex.yml")
    assert "schedule" in sweep_wf[True]
    pr_paths = sweep_wf[True]["pull_request"]["paths"]
    for path in ("ui/**", "portals/**", "scripts/tooltip_sweep.py", ".github/workflows/tooltip-sweep.yml"):
        assert path in pr_paths, f"full tooltip sweep must run on PRs touching {path}"
    sweep = sweep_wf["jobs"]["sweep"]
    assert sweep["strategy"]["matrix"]["shard"] == [0, 1, 2, 3, 4, 5, 6, 7]
    sweep_runs = "\n".join(str(s.get("run", "")) for s in sweep["steps"])
    assert "scripts/tooltip_sweep.py" in sweep_runs
    assert "--shard" in sweep_runs
    assert "--only" not in sweep_runs
    assert "--max-anchors" not in sweep_runs


def test_ci_e2e_with_server_fails_fast_and_dumps_log_on_crash_and_timeout(tmp_path: Path) -> None:
    script = ROOT / "scripts" / "ci_e2e_with_server.sh"
    assert script.is_file()
    if shutil.which("shellcheck") is not None:
        sc = subprocess.run(["shellcheck", str(script)], capture_output=True, text=True, check=False)
        assert sc.returncode == 0, sc.stdout + sc.stderr

    # 1. Crashing server: must fail fast and dump log contents to stderr
    crash_bin = tmp_path / "crash_server.sh"
    crash_bin.write_text("#!/usr/bin/env bash\necho 'FATAL_CRASH_MARKER' >&2\nexit 17\n", encoding="utf-8")
    crash_bin.chmod(0o755)
    log1 = tmp_path / "crash.log"
    res_crash = subprocess.run(
        [
            "bash",
            str(script),
            "--server-bin",
            str(crash_bin),
            "--bind",
            "127.0.0.1:1",
            "--log",
            str(log1),
            "--retries",
            "20",
            "--sleep",
            "0.2",
            "--",
            "true",
        ],
        capture_output=True,
        text=True,
        timeout=5,
    )
    assert res_crash.returncode != 0
    assert "exited unexpectedly" in res_crash.stderr
    assert "FATAL_CRASH_MARKER" in res_crash.stderr

    # 2. Hanging server (never binds /api/health): must fail after retries and dump log
    hang_bin = tmp_path / "hang_server.sh"
    hang_bin.write_text("#!/usr/bin/env bash\necho 'HANG_STARTUP_MARKER'\nsleep 30\n", encoding="utf-8")
    hang_bin.chmod(0o755)
    log2 = tmp_path / "hang.log"
    res_hang = subprocess.run(
        [
            "bash",
            str(script),
            "--server-bin",
            str(hang_bin),
            "--bind",
            "127.0.0.1:1",
            "--log",
            str(log2),
            "--retries",
            "2",
            "--sleep",
            "0.1",
            "--",
            "true",
        ],
        capture_output=True,
        text=True,
        timeout=5,
    )
    assert res_hang.returncode != 0
    assert "failed /api/health readiness check" in res_hang.stderr
    assert "HANG_STARTUP_MARKER" in res_hang.stderr


def test_tiered_ci_path_filter_nextest_and_gate() -> None:
    ci = _load_yaml(WORKFLOWS / "ci.yml")
    on_block = ci[True]
    assert "schedule" in on_block and on_block["schedule"], "ci.yml must include a nightly schedule trigger"
    assert "workflow_dispatch" in on_block, "ci.yml must include workflow_dispatch"

    concurrency = ci["concurrency"]
    assert "pull_request" in str(concurrency.get("cancel-in-progress", ""))

    jobs = ci["jobs"]
    assert "changes" in jobs, "ci.yml must define a changes path-filter job"
    outputs = set((jobs["changes"].get("outputs") or {}).keys())
    assert {"full", "rust", "ui", "python", "tauri", "grizli", "security"} <= outputs

    # requirements/* must match full_re (no trailing $ on directory prefix)
    filter_run = "\n".join(str(s.get("run", "")) for s in jobs["changes"]["steps"])
    assert r"\.github/requirements/|" in filter_run
    assert r"\.github/requirements/|" in filter_run and r"Makefile)$" not in filter_run

    # cross-platform must NOT trigger on ui or python alone
    xp_if = str(jobs["cross-platform"].get("if", ""))
    assert "needs.changes.outputs.full == 'true'" in xp_if
    assert "needs.changes.outputs.rust == 'true'" in xp_if
    assert "needs.changes.outputs.tauri == 'true'" in xp_if
    assert "needs.changes.outputs.ui" not in xp_if
    assert "needs.changes.outputs.python" not in xp_if

    # security-audit must trigger on dependency-manifest changes (security flag)
    sec_if = str(jobs["security-audit"].get("if", ""))
    assert "needs.changes.outputs.security == 'true'" in sec_if

    # ui must run whenever tauri or cross-platform runs so ui-e2e-bundle is always produced
    ui_if = str(jobs["ui"].get("if", ""))
    for flag in ("full", "ui", "rust", "tauri"):
        assert f"needs.changes.outputs.{flag} == 'true'" in ui_if

    # cargo-nextest + doctests in both rust and cross-platform; separate steps on cross-platform for Windows pwsh exit codes
    for job_id in ("rust", "cross-platform"):
        runs = "\n".join(str(s.get("run", "")) for s in jobs[job_id]["steps"])
        assert "cargo nextest run --locked --workspace" in runs
        assert "cargo test --locked --workspace --doc" in runs
    for step in jobs["cross-platform"]["steps"]:
        run_text = str(step.get("run", ""))
        assert not ("cargo nextest" in run_text and "cargo test --locked --workspace --doc" in run_text), (
            "cross-platform must run nextest and doctests in separate steps so Windows pwsh preserves exit codes"
        )

    # ci-gate must run with always() and depend on every other job in ci.yml
    gate = jobs["ci-gate"]
    assert str(gate.get("if", "")).strip() == "always()"
    expected_needs = set(jobs.keys()) - {"ci-gate"}
    assert set(gate["needs"]) == expected_needs

