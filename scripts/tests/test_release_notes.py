"""Release body from CHANGELOG.md (scripts/release_notes.py) and its wiring in release.yml."""

from __future__ import annotations

import os
from pathlib import Path
import re
import subprocess
import sys

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import release_notes  # noqa: E402

DEMO = """# Changelog

## [Unreleased]

## [1.0.0] - 2027-01-01

### Highlights

- Pick any ion from the full line list.
- 2D maps open faster.

### Added

- **Line picker** in `ui/src/x.ts`: any line of the list. Internal detail
  on a wrapped line ([#12](https://github.com/o/r/pull/12), #13).
- Second.

### Fixed

- Third (#14).

## [0.9.4] - 2026-12-19

### Added

- Old entry.
"""


def demo_with(highlight: str) -> str:
    return DEMO.replace("2D maps open faster.", highlight)


def step(job: str, name: str) -> dict:
    yaml = pytest.importorskip("yaml")
    wf = yaml.safe_load((ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))
    return next(s for s in wf["jobs"][job]["steps"] if s.get("name", "").startswith(name))


def test_body_has_highlights_then_installers_then_collapsed_changes():
    body, problems = release_notes.build(DEMO, "1.0.0")
    assert problems == []
    assert body.startswith(
        "### Highlights\n\n- Pick any ion from the full line list.\n- 2D maps open faster.\n\n2 added, 1 fixed. [Full changelog]("
    )
    assert "/blob/v1.0.0/CHANGELOG.md)" in body
    assert "<summary>Added (2)</summary>\n\n- Line picker in `ui/src/x.ts`: any line of the list (#12, #13)\n- Second\n" in body
    assert "- Third (#14)\n\n</details>" in body
    assert "Old entry" not in body and "Internal detail" not in body
    assert body.count("<details>") == body.count("</details>") == 2
    assert body.index("### Installers") < body.index("<details>")


def test_short_form_is_the_full_form_without_the_change_list():
    full, _ = release_notes.build(DEMO, "1.0.0")
    short, problems = release_notes.build(DEMO, "1.0.0", short=True)
    assert problems == [] and full.startswith(short) and "<details>" not in short
    assert short.rstrip().endswith("`SHA256SUMS` lists the checksum of every file in this release.")


def test_popover_blocks_end_before_the_html():
    """autoUpdate.ts shows 8 blocks of this text and prints tags as text, so none may come that early."""
    for n in range(1, release_notes.MAX_HIGHLIGHTS + 1):
        text = re.sub(r"(?<=### Highlights\n\n).*?(?=\n### )", "- One.\n" * n, DEMO, count=1, flags=re.S)
        body, problems = release_notes.build(text, "1.0.0")
        assert problems == []
        blocks = [ln for ln in body.splitlines() if ln.strip()]
        assert blocks[0] == "### Highlights" and blocks[n + 1].startswith("2 added")
        assert n + 2 <= 8 and not any("<" in b for b in blocks[:8])


@pytest.mark.parametrize(
    ("highlight", "expected"),
    [
        ("Fixed in #2925.", "names a PR"),
        ("Edits `Settings`.", "names a PR"),
        ("Reads data/dataset_registry.json now.", "names a PR"),
        ("Rewrote autoUpdate.ts for speed.", "names a PR"),
        ("Calls build() once.", "names a PR"),
        ("x" * 141, "141 characters, at most 140"),
        ("a\n- b\n- c\n- d\n- e\n- f", "7 highlights, at most 6"),
        ("Stars, dust and/or gas maps at 1.5 kpc.", None),
    ],
)
def test_highlight_rules(highlight, expected):
    _, problems = release_notes.build(demo_with(highlight), "1.0.0")
    assert (problems == []) if expected is None else (len(problems) == 1 and expected in problems[0]), problems


def test_missing_highlights_section_or_changes_fail(tmp_path, capsys):
    log = tmp_path / "CHANGELOG.md"
    log.write_text(DEMO, encoding="utf-8")

    def run(v: str) -> int:
        return release_notes.main(["--version", v, "--changelog", str(log)])

    assert run("1.0.0") == 0
    capsys.readouterr()
    assert run("0.9.4") == 1
    out, err = capsys.readouterr()
    assert "no '### Highlights' block" in err and "1 added" in out and "### Highlights" not in out
    assert run("2.0.0") == 1 and "no '## [2.0.0]' section" in capsys.readouterr().err
    assert run("Unreleased") == 1 and "no changes listed" in capsys.readouterr().err


def test_long_entries_are_cut_without_breaking_markdown():
    cap = release_notes.MAX_DETAIL_CHARS
    code = release_notes.one_line("word " * 30 + "`a very long code span that crosses the cut point` tail (#7)")
    assert code.count("`") % 2 == 0 and code.endswith("… (#7)") and len(code) <= cap + 10
    paren = release_notes.one_line("word " * 30 + "(one two three four five six seven)")
    assert paren.count("(") == paren.count(")") and paren.endswith("…")
    assert release_notes.one_line("Entry (`a` first; `b` second). More.") == "Entry"
    assert release_notes.one_line("TNG-Cluster vs. SIMBA scope. More.") == "TNG-Cluster vs. SIMBA scope"
    # Cutting at the bracket of f() leaves its backtick open, which leaves the outer bracket open.
    nested = release_notes.one_line("Wired (`f()` reading `A`, " + "`B`, " * 40 + "and `~/x`) into tests (#9)")
    assert nested == "Wired… (#9)"


def test_bullets_outside_the_known_headings_fail():
    text = DEMO.replace("- Third (#14).", "- Third (#14).\n\n### Performance\n\n- Faster.\n\n### Fixed\n\n- Fourth.")
    body, problems = release_notes.build(text, "1.0.0")
    assert "Faster" not in body and "Fourth" not in body
    assert len(problems) == 1 and problems[0].startswith("2 bullets would be left out"), problems


def test_oversized_body_fails():
    text = DEMO.replace("- Second.", "- Second.\n" + "- filler\n" * 12_000)
    _, problems = release_notes.build(text, "1.0.0")
    assert any("at most 100000" in p for p in problems), problems


def test_real_changelog_sections_are_ready_to_release():
    """Every release after 0.9.4 needs highlights; [Unreleased] is held to the rules once it has some."""
    text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    versions = re.findall(r"^## \[([^\]]+)\]", text, flags=re.M)
    for version in versions[: versions.index("0.9.4")]:
        if version == "Unreleased" and not release_notes.bullets(release_notes.section(text, version), "Highlights"):
            continue
        body, problems = release_notes.build(text, version)
        assert problems == [], version
        for line in body.splitlines():
            assert line.count("`") % 2 == 0 and line.count("(") <= line.count(")"), line


def test_workflow_wiring():
    yaml = pytest.importorskip("yaml")
    jobs = yaml.safe_load((ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))["jobs"]
    assert jobs["prepare-release"]["outputs"]["notes"] == "${{ steps.notes.outputs.notes }}"
    tauri = step("publish-tauri", "Build & publish Tauri")["with"]
    assert tauri["releaseBody"] == "${{ needs.prepare-release.outputs.notes }}"
    assert tauri["releaseName"] == "HaloSight __VERSION__"
    # Publishing leans on the build condition for the CI gate: a failed CI must leave the builds skipped.
    assert jobs["publish-tauri"]["if"] == (
        "${{ !cancelled() && needs.prepare-release.result == 'success' && needs.ci.result == 'success'"
        " && (needs.clean-draft.result == 'success' || needs.clean-draft.result == 'skipped') }}"
    )
    # clean-draft is skipped on a normal release; without an explicit condition the skip spreads to publishing.
    cond = jobs["publish-release"]["if"]
    assert cond == (
        "${{ !cancelled() && needs.prepare-release.result == 'success' && needs.publish-tauri.result == 'success' }}"
    )
    assert set(jobs["publish-release"]["needs"]) == {"prepare-release", "publish-tauri"}
    # Notes are data: they may never be pasted into a shell script.
    for job in jobs.values():
        for s in job.get("steps") or []:
            assert "outputs.notes" not in s.get("run", "")


def test_prepare_step_writes_the_short_notes_as_one_output(tmp_path):
    (tmp_path / "scripts").symlink_to(ROOT / "scripts")
    (tmp_path / "CHANGELOG.md").write_text(DEMO, encoding="utf-8")
    script = step("prepare-release", "Check and write the release notes")["run"]

    def run(version: str) -> tuple[int, str]:
        out = tmp_path / f"out-{version}"
        env = {
            **os.environ,
            "VERSION": version,
            "RUNNER_TEMP": str(tmp_path),
            "GITHUB_OUTPUT": str(out),
            "GITHUB_STEP_SUMMARY": str(tmp_path / "summary"),
        }
        rc = subprocess.run(["bash", "-e", "-c", script], cwd=tmp_path, env=env, capture_output=True).returncode
        return rc, out.read_text(encoding="utf-8") if out.exists() else ""

    rc, text = run("1.0.0")
    head, _, rest = text.partition("\n")
    mark = head.removeprefix("notes<<")
    assert rc == 0 and mark != head and rest == release_notes.build(DEMO, "1.0.0", short=True)[0] + mark + "\n"
    assert run("0.9.4") == (1, "")  # no highlights: the release stops here, before any build


def test_publish_step_sets_the_full_body_and_undrafts(tmp_path):
    (tmp_path / "scripts").symlink_to(ROOT / "scripts")
    (tmp_path / "CHANGELOG.md").write_text(DEMO, encoding="utf-8")
    (tmp_path / "bin").mkdir()
    gh = tmp_path / "bin" / "gh"
    gh.write_text('#!/bin/sh\necho "$@" > gh-args\n', encoding="utf-8")
    gh.chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{tmp_path / 'bin'}:{os.environ['PATH']}",
        "TAG": "v1.0.0",
        "VERSION": "1.0.0",
        "GITHUB_REPOSITORY": "o/r",
        "RUNNER_TEMP": str(tmp_path),
    }
    subprocess.run(["bash", "-e", "-c", step("publish-release", "Undraft")["run"]], cwd=tmp_path, env=env, check=True)
    args = (tmp_path / "gh-args").read_text(encoding="utf-8")
    assert args.startswith("release edit v1.0.0 ") and f"--notes-file {tmp_path}/notes.md" in args and "--draft=false" in args
    assert (tmp_path / "notes.md").read_text(encoding="utf-8") == release_notes.build(DEMO, "1.0.0")[0]


def test_asset_check_step_extracts_the_appimage(tmp_path):
    """The extraction changes directory, so a relative AppImage path is not found there."""
    (tmp_path / "bin").mkdir()
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts" / "release_checks.py").write_text("", encoding="utf-8")
    appimage = "#!/bin/sh\nmkdir -p squashfs-root/usr/bin && touch squashfs-root/usr/bin/halosight\n"
    (tmp_path / "bin" / "gh").write_text(f"#!/bin/sh\ncat > release-files/H.AppImage <<'E'\n{appimage}E\n", encoding="utf-8")
    (tmp_path / "bin" / "gh").chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{tmp_path / 'bin'}:{os.environ['PATH']}",
        "TAG": "v1.0.0",
        "VERSION": "1.0.0",
        "ALLOW_UNSIGNED": "true",
        "GITHUB_REPOSITORY": "o/r",
        "RUNNER_TEMP": str(tmp_path / "tmp"),
    }
    script = step("publish-release", "Verify release assets")["run"]
    run = subprocess.run(["bash", "-e", "-c", script], cwd=tmp_path, env=env, capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    assert (tmp_path / "tmp/linux-pkg-check/appimage/squashfs-root/usr/bin/halosight").exists()
