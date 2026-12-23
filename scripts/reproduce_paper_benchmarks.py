#!/usr/bin/env python3
"""Reproducible JOSS & ApJS Publication Validation & Benchmark Runner (Issue #222).

Pure Python standard-library script (zero third-party dependencies) that:
1. Validates CITATION.cff against CFF 1.2.0 metadata requirements.
2. Validates paper/paper.md JOSS YAML frontmatter, checks zero middle-dot hygiene,
   and verifies 100% of @citation keys resolve in paper/paper.bib.
3. Optionally runs `cargo test -p cgs-core --test paper_benchmarks -- --nocapture`,
   parses structured `PAPER_BENCHMARK_JSON:{...}` records, and writes reproducible
   reports to `paper/benchmark_summary.json` and `paper/benchmark_summary.md`.

Usage:
  python3 scripts/reproduce_paper_benchmarks.py                # run Rust suite + validate + write reports
  python3 scripts/reproduce_paper_benchmarks.py --verify-only  # validate CFF, paper.md, paper.bib & existing summary; warns when it is older than the code
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


REPO_ROOT = Path(__file__).resolve().parent.parent
CITATION_PATH = REPO_ROOT / "CITATION.cff"
PAPER_MD_PATH = REPO_ROOT / "paper" / "paper.md"
PAPER_BIB_PATH = REPO_ROOT / "paper" / "paper.bib"
SUMMARY_JSON_PATH = REPO_ROOT / "paper" / "benchmark_summary.json"
SUMMARY_MD_PATH = REPO_ROOT / "paper" / "benchmark_summary.md"

REQUIRED_CFF_KEYS = {
    "cff-version",
    "title",
    "message",
    "type",
    "version",
    "license",
    "repository-code",
    "authors",
    "keywords",
    "abstract",
}

REQUIRED_JOSS_FRONTMATTER_KEYS = {
    "title",
    "tags",
    "authors",
    "affiliations",
    "date",
    "bibliography",
}


def _reject_non_finite_json(token: str) -> Any:
    raise ValueError(f"Non-finite JSON constant: {token!r}")


def _check_finite_json(value: Any, label: str) -> None:
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError(f"{label} contains non-finite number: {value!r}")
    if isinstance(value, dict):
        for k, v in value.items():
            _check_finite_json(v, f"{label}.{k}")
    elif isinstance(value, list):
        for idx, item in enumerate(value):
            _check_finite_json(item, f"{label}[{idx}]")


def _target_file_mode(path: Path) -> int:
    try:
        return stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask


def _atomic_write_text(path: Path, text: str) -> None:
    target_mode = _target_file_mode(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as fh:
            tmp_path = Path(fh.name)
            fh.write(text)
            fh.flush()
        os.chmod(tmp_path, target_mode)
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def find_cargo() -> str:
    """Locate the cargo binary on PATH or standard user install directories."""
    found = shutil.which("cargo")
    if found:
        return found
    candidates: list[Path] = []
    cargo_home = os.environ.get("CARGO_HOME", "").strip()
    if cargo_home:
        candidates.append(Path(cargo_home) / "bin" / "cargo")
    try:
        home_dir: Path | None = Path.home()
    except RuntimeError:
        home_dir = None
    if home_dir is not None:
        candidates.append(home_dir / ".cargo" / "bin" / "cargo")
    for cand in candidates:
        if cand.is_file() and os.access(cand, os.X_OK):
            return str(cand)
    raise FileNotFoundError("Could not locate `cargo` executable in PATH or ~/.cargo/bin.")


def validate_yaml_lines(text: str, label: str) -> dict[str, Any]:
    """Minimal stdlib structural validator for simple YAML documents (CFF / JOSS frontmatter)."""
    if "\x00" in text:
        raise ValueError(f"{label}: Contains NUL byte.")
    top_keys: dict[str, str] = {}
    lines = text.splitlines()
    for lineno, line in enumerate(lines, start=1):
        if "\t" in line:
            raise ValueError(f"{label}:{lineno}: Tab indentation is invalid in YAML.")
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if not line.startswith(" "):
            if ":" not in line:
                raise ValueError(f"{label}:{lineno}: Expected top-level `key: value` mapping, got: {line!r}")
            key, val = line.split(":", 1)
            key = key.strip()
            if not key:
                raise ValueError(f"{label}:{lineno}: Empty YAML key.")
            if key in top_keys:
                raise ValueError(f"{label}:{lineno}: Duplicate top-level YAML key {key!r}.")
            top_keys[key] = val.strip().strip('"').strip("'")
    return top_keys


def _display_path(path: Path) -> str:
    return str(path.relative_to(REPO_ROOT)) if path.is_relative_to(REPO_ROOT) else str(path)


def validate_citation_cff(path: Path) -> dict[str, Any]:
    """Validate CITATION.cff against CFF 1.2.0 schema essentials."""
    if not path.is_file():
        raise FileNotFoundError(f"Missing {path}")
    text = path.read_text(encoding="utf-8")
    if "\u00b7" in text or "\u2022" in text:
        raise ValueError(f"{path}: Contains prohibited middle-dot/bullet characters.")

    top_keys = validate_yaml_lines(text, _display_path(path))
    missing = REQUIRED_CFF_KEYS - set(top_keys.keys())
    if missing:
        raise ValueError(f"{path}: Missing required CFF 1.2.0 keys: {sorted(missing)}")
    for scalar_key in ("cff-version", "title", "message", "type", "version", "license", "repository-code"):
        if not top_keys.get(scalar_key):
            raise ValueError(f"{path}: Required CFF 1.2.0 key {scalar_key!r} must not be empty.")
    if top_keys.get("cff-version") != "1.2.0":
        raise ValueError(f"{path}: cff-version must be 1.2.0, got {top_keys.get('cff-version')!r}")
    if top_keys.get("type") != "software":
        raise ValueError(f"{path}: type must be 'software', got {top_keys.get('type')!r}")
    if "family-names:" not in text or "given-names:" not in text:
        raise ValueError(f"{path}: authors entry must specify family-names and given-names.")

    # Verify version matches workspace Cargo.toml
    cargo_toml = (REPO_ROOT / "Cargo.toml").read_text(encoding="utf-8")
    m = re.search(r'^version\s*=\s*"([^"]+)"', cargo_toml, re.MULTILINE)
    if m and top_keys.get("version") != m.group(1):
        raise ValueError(
            f"{path}: version {top_keys.get('version')!r} does not match Cargo.toml {m.group(1)!r}"
        )

    return {
        "path": _display_path(path),
        "cff_version": top_keys["cff-version"],
        "version": top_keys["version"],
        "license": top_keys["license"],
        "title": top_keys["title"],
        "valid": True,
    }


def parse_bibtex_entries(path: Path) -> dict[str, dict[str, Any]]:
    """Parse BibTeX entries, verifying balanced braces and unique keys."""
    if not path.is_file():
        raise FileNotFoundError(f"Missing {path}")
    text = path.read_text(encoding="utf-8")
    if "\x00" in text:
        raise ValueError(f"{path}: Contains NUL byte.")
    if "\u00b7" in text or "\u2022" in text:
        raise ValueError(f"{path}: Contains prohibited middle-dot/bullet characters.")

    # Verify global brace balance (ignoring backslash-escaped braces)
    depth = 0
    escaped = False
    for idx, ch in enumerate(text):
        if escaped:
            escaped = False
            continue
        if ch == "\\":
            escaped = True
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth < 0:
                raise ValueError(f"{path}: Unmatched closing brace near byte {idx}.")
    if depth != 0:
        raise ValueError(f"{path}: Unbalanced braces (net depth {depth}).")

    entries: dict[str, dict[str, Any]] = {}
    pattern = re.compile(r"@([a-zA-Z]+)\s*\{\s*([^,\s]+)\s*,")
    for match in pattern.finditer(text):
        entry_type = match.group(1).lower()
        key = match.group(2).strip()
        if entry_type in {"comment", "preamble", "string"}:
            continue
        if key in entries:
            raise ValueError(f"{path}: Duplicate BibTeX key {key!r}.")
        entries[key] = {"type": entry_type}

    if not entries:
        raise ValueError(f"{path}: No BibTeX entries found.")
    return entries


def validate_joss_paper(md_path: Path, bib_path: Path) -> dict[str, Any]:
    """Validate JOSS paper.md frontmatter and check 100% citation resolution against paper.bib."""
    if not md_path.is_file():
        raise FileNotFoundError(f"Missing {md_path}")
    text = md_path.read_text(encoding="utf-8").replace("\r\n", "\n")
    if "\x00" in text:
        raise ValueError(f"{md_path}: Contains NUL byte.")
    if "\u00b7" in text or "\u2022" in text:
        raise ValueError(f"{md_path}: Contains prohibited middle-dot/bullet characters.")

    fm_match = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.DOTALL)
    if not fm_match:
        raise ValueError(f"{md_path}: Missing valid JOSS YAML frontmatter delimited by `---`.")
    fm_text, body = fm_match.group(1), fm_match.group(2)
    fm_keys = validate_yaml_lines(fm_text, f"{_display_path(md_path)}[frontmatter]")

    missing_fm = REQUIRED_JOSS_FRONTMATTER_KEYS - set(fm_keys.keys())
    if missing_fm:
        raise ValueError(f"{md_path}: Missing required JOSS frontmatter keys: {sorted(missing_fm)}")
    if fm_keys.get("bibliography") != "paper.bib":
        raise ValueError(f"{md_path}: bibliography must be 'paper.bib', got {fm_keys.get('bibliography')!r}")

    # Verify required JOSS sections exist
    for required_heading in ("# Summary", "# Statement of Need", "# References"):
        if required_heading not in body:
            raise ValueError(f"{md_path}: Missing required section heading `{required_heading}`.")

    bib_entries = parse_bibtex_entries(bib_path)

    # Strip inline code and fenced code blocks before extracting Pandoc @cite keys
    clean_body = re.sub(r"```.*?```", "", body, flags=re.DOTALL)
    clean_body = re.sub(r"`[^`]+`", "", clean_body)
    # Match Pandoc citation keys like @Key2020 or [@Key2020; @Other2021], ignoring emails (word@domain)
    cited_keys = sorted(set(re.findall(r"(?<![A-Za-z0-9_.-])@([A-Za-z][A-Za-z0-9_:-]*)", clean_body)))
    if not cited_keys:
        raise ValueError(f"{md_path}: No Pandoc @citation keys found in manuscript body.")

    unresolved = [k for k in cited_keys if k not in bib_entries]
    if unresolved:
        raise ValueError(f"{md_path}: Unresolved citation keys missing from paper.bib: {unresolved}")

    unused = sorted(set(bib_entries.keys()) - set(cited_keys))
    word_count = len(re.findall(r"\b\w+\b", clean_body))

    return {
        "paper_path": _display_path(md_path),
        "bib_path": _display_path(bib_path),
        "cited_count": len(cited_keys),
        "bib_entries_count": len(bib_entries),
        "unresolved_citations": unresolved,
        "unused_bib_entries": unused,
        "word_count_approx": word_count,
        "valid": True,
    }


def run_rust_benchmarks(timeout_sec: int = 600) -> list[dict[str, Any]]:
    """Run `cargo test -p cgs-core --test paper_benchmarks -- --nocapture` and parse results."""
    if isinstance(timeout_sec, bool) or not isinstance(timeout_sec, int) or timeout_sec < 1:
        raise ValueError(f"timeout_sec must be a positive integer, got {timeout_sec!r}")
    cargo = find_cargo()
    cmd = [cargo, "test", "-p", "cgs-core", "--test", "paper_benchmarks", "--", "--nocapture", "--test-threads=1"]
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
            timeout=timeout_sec,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"Rust benchmark test suite timed out after {timeout_sec}s") from exc
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout)
        sys.stderr.write(proc.stderr)
        raise RuntimeError(f"Rust benchmark test suite failed with exit code {proc.returncode}")

    results: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    prefix = "PAPER_BENCHMARK_JSON:"
    for line in proc.stdout.splitlines():
        if prefix in line:
            payload = line.split(prefix, 1)[1].strip()
            try:
                rec = json.loads(payload, parse_constant=_reject_non_finite_json)
                _check_finite_json(rec, f"{prefix} record")
            except ValueError as exc:
                raise ValueError(f"Malformed {prefix} record: {exc}") from exc
            if not isinstance(rec, dict) or "id" not in rec:
                raise ValueError(f"{prefix} record must be a JSON object with an 'id' key")
            rec_id = rec["id"]
            if not isinstance(rec_id, str) or not rec_id.strip():
                raise ValueError(f"{prefix} record 'id' must be a non-empty string")
            if rec_id in seen_ids:
                raise ValueError(f"Duplicate benchmark id {rec_id!r}")
            seen_ids.add(rec_id)
            results.append(rec)

    if not results:
        raise RuntimeError("No PAPER_BENCHMARK_JSON records parsed from cargo test output.")
    results.sort(key=lambda r: r["id"])
    return results


RECORD_KEYS = {"id", "name", "module", "measured_value", "tolerance", "status", "metric_label", "details"}
SUMMARY_KEYS = {
    "schema", "generated_utc", "software_version", "git_sha", "command", "all_passed",
    "passed_count", "benchmark_count", "citation_cff", "paper_validation", "benchmarks",
}


def validate_summary_schema(summary: dict[str, Any]) -> None:
    """Check the recorded summary has every key the paper and tests read, with a stamped SHA."""
    if not isinstance(summary, dict):
        raise ValueError("benchmark summary must be a JSON object")
    _check_finite_json(summary, "benchmark summary")
    missing = SUMMARY_KEYS - set(summary)
    if missing:
        raise ValueError(f"benchmark summary missing keys: {sorted(missing)}")
    if not re.fullmatch(r"[0-9a-f]{40}", str(summary["git_sha"])):
        raise ValueError(f"benchmark summary git_sha is not a 40-char SHA: {summary['git_sha']!r}")
    benchmarks = summary["benchmarks"]
    if not isinstance(benchmarks, list):
        raise ValueError("benchmark summary 'benchmarks' must be a list")
    benchmark_count = summary["benchmark_count"]
    if isinstance(benchmark_count, bool) or not isinstance(benchmark_count, int) or benchmark_count < 0:
        raise ValueError(f"benchmark summary 'benchmark_count' must be a non-negative integer: {benchmark_count!r}")
    if len(benchmarks) != benchmark_count:
        raise ValueError("benchmark_count does not match the number of records")
    seen_ids: set[str] = set()
    for rec in benchmarks:
        if not isinstance(rec, dict):
            raise ValueError("each benchmark record must be a JSON object")
        gap = RECORD_KEYS - set(rec)
        if gap:
            raise ValueError(f"benchmark record {rec.get('id')!r} missing keys: {sorted(gap)}")
        rec_id = rec["id"]
        if not isinstance(rec_id, str) or not rec_id.strip():
            raise ValueError(f"benchmark record 'id' must be a non-empty string: {rec_id!r}")
        if rec_id in seen_ids:
            raise ValueError(f"duplicate benchmark record id: {rec_id!r}")
        seen_ids.add(rec_id)
    if not isinstance(summary["all_passed"], bool):
        raise ValueError("benchmark summary 'all_passed' must be a boolean")
    passed_count = summary["passed_count"]
    if (
        isinstance(passed_count, bool)
        or not isinstance(passed_count, int)
        or passed_count < 0
        or passed_count > benchmark_count
    ):
        raise ValueError(
            f"benchmark summary 'passed_count' must be an integer in [0, {benchmark_count}]: {passed_count!r}"
        )


# What the benchmark numbers depend on; a change here makes a recorded summary out of date.
BENCHMARK_INPUTS = ("crates/cgs-core", "Cargo.lock")


def _git_lines(*args: str) -> list[str]:
    out = subprocess.run(
        ["git", *args, "--", *BENCHMARK_INPUTS], cwd=REPO_ROOT, capture_output=True, text=True, check=True, timeout=60
    )
    return out.stdout.splitlines()


def require_committed_inputs() -> None:
    """Refuse to stamp HEAD on numbers that came from uncommitted code."""
    dirty = _git_lines("status", "--porcelain")
    if dirty:
        raise RuntimeError(f"commit the benchmark inputs first, git_sha would name other code: {dirty[:5]}")


def commits_since(sha: str) -> int | None:
    """Commits after `sha` that touched the benchmark inputs; None when `sha` is not in this history."""
    try:
        subprocess.run(
            ["git", "merge-base", "--is-ancestor", sha, "HEAD"],
            cwd=REPO_ROOT, capture_output=True, check=True, timeout=60,
        )
        return len(_git_lines("rev-list", "--no-merges", f"{sha}..HEAD"))
    except (OSError, subprocess.SubprocessError):
        return None


def git_sha() -> str:
    """HEAD SHA of the checkout the benchmarks ran on."""
    out = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    sha = out.stdout.strip()
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError(f"git rev-parse HEAD returned invalid SHA: {sha!r}")
    return sha


def write_summary_reports(
    benchmarks: list[dict[str, Any]],
    cff_info: dict[str, Any],
    paper_info: dict[str, Any],
) -> None:
    """Write machine-readable JSON and publication-ready Markdown summary tables."""
    _check_finite_json(benchmarks, "benchmarks")
    _check_finite_json(cff_info, "citation_cff")
    _check_finite_json(paper_info, "paper_validation")
    generated_utc = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    sha = git_sha()

    passed_count = sum(1 for b in benchmarks if b.get("status") == "PASS")
    total_count = len(benchmarks)
    pass_pct = (100.0 * passed_count / total_count) if total_count > 0 else 0.0

    summary_payload = {
        "schema": "cgs-paper-benchmark-summary-v1",
        "generated_utc": generated_utc,
        "software_version": cff_info["version"],
        "git_sha": sha,
        "command": "cargo test -p cgs-core --test paper_benchmarks -- --nocapture --test-threads=1",
        "all_passed": total_count > 0 and passed_count == total_count,
        "passed_count": passed_count,
        "benchmark_count": total_count,
        "citation_cff": cff_info,
        "paper_validation": paper_info,
        "benchmarks": benchmarks,
    }
    json_text = json.dumps(summary_payload, indent=2, allow_nan=False) + "\n"

    md_lines = [
        "# HaloSight Reproducible Verification Benchmark Summary",
        "",
        f"- **Software Version:** `{cff_info['version']}` (MIT License)",
        f"- **Git SHA:** `{sha}`",
        f"- **Generated (UTC):** `{generated_utc}`",
        "- **Reproduction Command:** `python3 scripts/reproduce_paper_benchmarks.py`",
        f"- **Benchmarks Passed:** `{passed_count} / {total_count}` ({pass_pct:.0f}%)",
        f"- **JOSS Citations Resolved:** `{paper_info['cited_count']} / {paper_info['cited_count']}` (0 unresolved)",
        "",
        "| Verification Benchmark | `cgs-core` Module | Measured Metric | Acceptance Bound | Status |",
        "| :--- | :--- | :--- | :--- | :---: |",
    ]
    for b in benchmarks:
        md_lines.append(
            f"| {b['name']} | `{b['module']}` | `{b['measured_value']}` | `{b['tolerance']}` | {b['status']} |"
        )
    md_lines.append("")
    _atomic_write_text(SUMMARY_JSON_PATH, json_text)
    _atomic_write_text(SUMMARY_MD_PATH, "\n".join(md_lines))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="HaloSight JOSS & ApJS validation & benchmark runner.")
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="Validate CITATION.cff, paper/paper.md, paper/paper.bib, and existing benchmark summaries without running cargo test.",
    )
    args = parser.parse_args(argv)

    cff_info = validate_citation_cff(CITATION_PATH)
    print(f"[OK] CITATION.cff valid (CFF {cff_info['cff_version']}, v{cff_info['version']}, {cff_info['license']})")

    paper_info = validate_joss_paper(PAPER_MD_PATH, PAPER_BIB_PATH)
    print(
        f"[OK] paper/paper.md & paper/paper.bib valid "
        f"({paper_info['cited_count']} cited keys resolved, {paper_info['bib_entries_count']} BibTeX entries, "
        f"~{paper_info['word_count_approx']} words)"
    )
    if paper_info["unused_bib_entries"]:
        print(f"[WARN] Unused BibTeX entries in paper/paper.bib: {paper_info['unused_bib_entries']}")

    if args.verify_only:
        if SUMMARY_JSON_PATH.is_file():
            existing = json.loads(
                SUMMARY_JSON_PATH.read_text(encoding="utf-8"),
                parse_constant=_reject_non_finite_json,
            )
            validate_summary_schema(existing)
            if existing.get("all_passed") is not True or existing.get("benchmark_count", 0) < 10:
                raise ValueError(f"{SUMMARY_JSON_PATH}: Existing benchmark summary is incomplete or failing.")
            print(
                f"[OK] Existing benchmark summary verified "
                f"({existing['benchmark_count']} benchmarks PASS in {SUMMARY_JSON_PATH.relative_to(REPO_ROOT)})"
            )
            behind = commits_since(existing["git_sha"])
            if behind is None:
                print(f"[WARN] Summary commit {existing['git_sha'][:9]} is not in this checkout's history.")
            elif behind:
                print(
                    f"[WARN] Summary is from {existing['git_sha'][:9]}; {behind} later commits changed "
                    "the benchmark inputs. Rerun without --verify-only before a release."
                )
        else:
            raise FileNotFoundError(
                f"Missing {SUMMARY_JSON_PATH}. Run without --verify-only first to generate benchmark summaries."
            )
        return 0

    require_committed_inputs()
    benchmarks = run_rust_benchmarks()
    write_summary_reports(benchmarks, cff_info, paper_info)
    passed_count = sum(1 for b in benchmarks if b.get("status") == "PASS")
    print(
        f"[OK] Ran {len(benchmarks)} Rust physics benchmarks ({passed_count}/{len(benchmarks)} PASS) -> "
        f"{SUMMARY_JSON_PATH.relative_to(REPO_ROOT)}, {SUMMARY_MD_PATH.relative_to(REPO_ROOT)}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
