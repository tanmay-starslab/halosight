"""The recorded paper benchmark summary must name the code its numbers came from."""

from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture()
def rpb():
    spec = importlib.util.spec_from_file_location("rpb", ROOT / "scripts" / "reproduce_paper_benchmarks.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture()
def repo(tmp_path: Path, rpb, monkeypatch: pytest.MonkeyPatch):
    """A small checkout with one benchmark input and one unrelated file."""

    def git(*args: str) -> str:
        cmd = ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args]
        return subprocess.run(cmd, cwd=tmp_path, check=True, capture_output=True, text=True).stdout.strip()

    def commit(path: str, text: str) -> str:
        f = tmp_path / path
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text, encoding="utf-8")
        git("add", "-A")
        git("commit", "-q", "-m", path)
        return git("rev-parse", "HEAD")

    git("init", "-q")
    monkeypatch.setattr(rpb, "REPO_ROOT", tmp_path)
    return tmp_path, commit


def test_commits_since_counts_only_the_benchmark_inputs(rpb, repo) -> None:
    _, commit = repo
    sha = commit("crates/cgs-core/src/lib.rs", "1")
    assert rpb.commits_since(sha) == 0
    commit("README.md", "x")
    assert rpb.commits_since(sha) == 0
    commit("crates/cgs-core/src/lib.rs", "2")
    commit("Cargo.lock", "3")
    assert rpb.commits_since(sha) == 2
    assert rpb.commits_since("0" * 40) is None


def test_uncommitted_inputs_are_refused(rpb, repo) -> None:
    root, commit = repo
    commit("crates/cgs-core/src/lib.rs", "1")
    (root / "notes.txt").write_text("unrelated", encoding="utf-8")
    rpb.require_committed_inputs()
    (root / "crates/cgs-core/src/lib.rs").write_text("2", encoding="utf-8")
    with pytest.raises(RuntimeError, match="commit the benchmark inputs first"):
        rpb.require_committed_inputs()


def test_generator_checks_the_inputs_before_it_runs_or_writes(rpb, monkeypatch: pytest.MonkeyPatch) -> None:
    def must_not_run(*_args):
        raise AssertionError("ran on uncommitted code")

    monkeypatch.setattr(rpb, "_git_lines", lambda *_args: [" M crates/cgs-core/src/lib.rs"])
    monkeypatch.setattr(rpb, "run_rust_benchmarks", must_not_run)
    monkeypatch.setattr(rpb, "write_summary_reports", must_not_run)
    with pytest.raises(RuntimeError, match="commit the benchmark inputs first"):
        rpb.main([])


@pytest.mark.parametrize(
    ("behind", "message"), [(0, None), (3, "3 later commits changed the benchmark inputs"), (None, "not in this checkout")]
)
def test_verify_only_says_when_the_summary_is_old(rpb, monkeypatch, capsys, behind, message) -> None:
    monkeypatch.setattr(rpb, "commits_since", lambda _sha: behind)
    assert rpb.main(["--verify-only"]) == 0
    out = capsys.readouterr().out
    assert ("[WARN]" in out) == (message is not None)
    if message:
        sha = json.loads(rpb.SUMMARY_JSON_PATH.read_text(encoding="utf-8"))["git_sha"]
        assert message in out and sha[:9] in out
