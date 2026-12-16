"""CI gate, concurrency and path-filter coverage of .github/workflows/ci.yml."""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
CI_YML = ROOT / ".github" / "workflows" / "ci.yml"
sys.path.insert(0, str(ROOT / "scripts"))
import ci_gate  # noqa: E402

FLAG_TERM = re.compile(r"^needs\.changes\.outputs\.(\w+) == 'true'$")


def _ci() -> dict:
    yaml = pytest.importorskip("yaml")
    return yaml.safe_load(CI_YML.read_text(encoding="utf-8"))


def _needs(flags: dict[str, bool], **results: str) -> dict:
    needs = {
        "changes": {
            "result": "success",
            "outputs": {k: "true" if v else "false" for k, v in flags.items()},
        }
    }
    for job in ci_gate.JOB_FLAGS:
        needs[job] = {"result": results.get(job.replace("-", "_"), "success"), "outputs": {}}
    return needs


NO_FLAGS = dict.fromkeys(("full", "rust", "ui", "python", "tauri", "grizli", "security", "datasets"), False)


def test_job_flags_match_every_gated_job_if_expression() -> None:
    jobs = _ci()["jobs"]
    gated = set(jobs["ci-gate"]["needs"]) - {"changes"}
    assert set(ci_gate.JOB_FLAGS) == gated
    for job in gated:
        terms = [t.strip() for t in str(jobs[job]["if"]).split("||")]
        flags = []
        for term in terms:
            m = FLAG_TERM.match(term)
            assert m, f"{job}: unexpected if term {term!r}; update scripts/ci_gate.py"
            flags.append(m.group(1))
        assert set(flags) == set(ci_gate.JOB_FLAGS[job]), job


def test_gate_runs_the_script_with_needs_context() -> None:
    gate = _ci()["jobs"]["ci-gate"]
    runs = "\n".join(str(s.get("run", "")) for s in gate["steps"])
    envs = [s.get("env", {}) for s in gate["steps"]]
    assert "python3 scripts/ci_gate.py" in runs
    assert any(e.get("NEEDS_JSON") == "${{ toJSON(needs) }}" for e in envs)


def test_python_job_runs_on_ui_and_tauri_only_changes() -> None:
    # scripts/tests scans ui/src (e.g. test_verify_modal_pro_ux_coverage.py) and src-tauri.
    assert {"ui", "tauri"} <= set(ci_gate.JOB_FLAGS["python"])


def test_fast_ci_concurrency_only_cancels_in_progress_pr_runs() -> None:
    # Owner's fast-CI design: per-ref group; a newer main push only supersedes the still-pending run.
    conc = _ci()["concurrency"]
    assert str(conc["group"]) == "ci-${{ github.workflow }}-${{ github.ref }}"
    assert str(conc["cancel-in-progress"]) == "${{ github.event_name == 'pull_request' }}"


def test_gate_passes_when_all_selected_jobs_succeed_and_others_skip() -> None:
    flags = dict(NO_FLAGS, python=True)
    selected = {j for j, f in ci_gate.JOB_FLAGS.items() if "python" in f}
    results = {j.replace("-", "_"): "skipped" for j in ci_gate.JOB_FLAGS if j not in selected}
    assert ci_gate.evaluate(_needs(flags, **results)) == []


def test_gate_fails_when_a_job_whose_paths_changed_was_skipped() -> None:
    errors = ci_gate.evaluate(_needs(dict(NO_FLAGS, ui=True), python="skipped"))
    assert errors == ["python: skipped but its paths changed, so it had to run"]


def test_gate_fails_on_failure_cancelled_and_failed_path_filter() -> None:
    # A failure is never allowed, even for a job the path filter did not select.
    assert ci_gate.evaluate(_needs(NO_FLAGS, rust="failure")) == ["rust: failure"]
    assert ci_gate.evaluate(_needs(dict(NO_FLAGS, full=True))) == []
    assert ci_gate.evaluate(_needs(dict(NO_FLAGS, full=True), ui_e2e="cancelled")) == [
        "ui-e2e: cancelled"
    ]
    broken = _needs(dict(NO_FLAGS, full=True))
    broken["changes"] = {"result": "failure", "outputs": {}}
    assert ci_gate.evaluate(broken) == ["changes: failure (path filter did not succeed)"]


def test_gate_treats_unknown_jobs_as_required() -> None:
    needs = _needs(NO_FLAGS, **{j.replace("-", "_"): "skipped" for j in ci_gate.JOB_FLAGS})
    needs["new-job"] = {"result": "skipped"}
    assert ci_gate.evaluate(needs) == ["new-job: skipped (job missing from JOB_FLAGS)"]
