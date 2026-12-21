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
  python3 scripts/reproduce_paper_benchmarks.py --verify-only  # validate CFF, paper.md, paper.bib & existing summary
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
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


def find_cargo() -> str:
    """Locate the cargo binary on PATH or standard user install directories."""
    found = shutil.which("cargo")
    if found:
        return found
    candidates: list[Path] = []
    cargo_home = os.environ.get("CARGO_HOME", "").strip()
    if cargo_home:
        candidates.append(Path(cargo_home) / "bin" / "cargo")
    candidates.append(Path.home() / ".cargo" / "bin" / "cargo")
    for cand in candidates:
        if cand.is_file() and os.access(cand, os.X_OK):
            return str(cand)
    raise FileNotFoundError("Could not locate `cargo` executable in PATH or ~/.cargo/bin.")


def validate_yaml_lines(text: str, label: str) -> dict[str, Any]:
    """Minimal stdlib structural validator for simple YAML documents (CFF / JOSS frontmatter)."""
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
    if "\u00b7" in text or "\u2022" in text:
        raise ValueError(f"{path}: Contains prohibited middle-dot/bullet characters.")

    # Verify global brace balance
    depth = 0
    for idx, ch in enumerate(text):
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
    text = md_path.read_text(encoding="utf-8")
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


def run_rust_benchmarks() -> list[dict[str, Any]]:
    """Run `cargo test -p cgs-core --test paper_benchmarks -- --nocapture` and parse results."""
    cargo = find_cargo()
    cmd = [cargo, "test", "-p", "cgs-core", "--test", "paper_benchmarks", "--", "--nocapture", "--test-threads=1"]
    proc = subprocess.run(
        cmd,
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout)
        sys.stderr.write(proc.stderr)
        raise RuntimeError(f"Rust benchmark test suite failed with exit code {proc.returncode}")

    results: list[dict[str, Any]] = []
    prefix = "PAPER_BENCHMARK_JSON:"
    for line in proc.stdout.splitlines():
        if prefix in line:
            payload = line.split(prefix, 1)[1].strip()
            try:
                rec = json.loads(payload)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Malformed {prefix} record: {exc}") from exc
            if not isinstance(rec, dict) or "id" not in rec:
                raise ValueError(f"{prefix} record must be a JSON object with an 'id' key")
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
    missing = SUMMARY_KEYS - set(summary)
    if missing:
        raise ValueError(f"benchmark summary missing keys: {sorted(missing)}")
    if not re.fullmatch(r"[0-9a-f]{40}", str(summary["git_sha"])):
        raise ValueError(f"benchmark summary git_sha is not a 40-char SHA: {summary['git_sha']!r}")
    benchmarks = summary["benchmarks"]
    if not isinstance(benchmarks, list):
        raise ValueError("benchmark summary 'benchmarks' must be a list")
    if len(benchmarks) != summary["benchmark_count"]:
        raise ValueError("benchmark_count does not match the number of records")
    for rec in benchmarks:
        if not isinstance(rec, dict):
            raise ValueError("each benchmark record must be a JSON object")
        gap = RECORD_KEYS - set(rec)
        if gap:
            raise ValueError(f"benchmark record {rec.get('id')!r} missing keys: {sorted(gap)}")


def git_sha() -> str:
    """HEAD SHA of the checkout the benchmarks ran on."""
    out = subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True, check=True)
    return out.stdout.strip()


def write_summary_reports(
    benchmarks: list[dict[str, Any]],
    cff_info: dict[str, Any],
    paper_info: dict[str, Any],
) -> None:
    """Write machine-readable JSON and publication-ready Markdown summary tables."""
    SUMMARY_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
    generated_utc = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    passed_count = sum(1 for b in benchmarks if b.get("status") == "PASS")
    total_count = len(benchmarks)
    pass_pct = (100.0 * passed_count / total_count) if total_count > 0 else 0.0

    summary_payload = {
        "schema": "cgs-paper-benchmark-summary-v1",
        "generated_utc": generated_utc,
        "software_version": cff_info["version"],
        "git_sha": git_sha(),
        "command": "cargo test -p cgs-core --test paper_benchmarks -- --nocapture --test-threads=1",
        "all_passed": total_count > 0 and passed_count == total_count,
        "passed_count": passed_count,
        "benchmark_count": total_count,
        "citation_cff": cff_info,
        "paper_validation": paper_info,
        "benchmarks": benchmarks,
    }
    SUMMARY_JSON_PATH.write_text(json.dumps(summary_payload, indent=2) + "\n", encoding="utf-8")

    md_lines = [
        "# HaloSight Reproducible Verification Benchmark Summary",
        "",
        f"- **Software Version:** `{cff_info['version']}` (MIT License)",
        f"- **Git SHA:** `{git_sha()}`",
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
    SUMMARY_MD_PATH.write_text("\n".join(md_lines), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="HaloSight JOSS & ApJS validation & benchmark runner.")
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="Validate CITATION.cff, paper/paper.md, paper/paper.bib, and existing benchmark summaries without running cargo test.",
    )
    args = parser.parse_args()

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
            existing = json.loads(SUMMARY_JSON_PATH.read_text(encoding="utf-8"))
            validate_summary_schema(existing)
            if not existing.get("all_passed") or existing.get("benchmark_count", 0) < 10:
                raise ValueError(f"{SUMMARY_JSON_PATH}: Existing benchmark summary is incomplete or failing.")
            print(
                f"[OK] Existing benchmark summary verified "
                f"({existing['benchmark_count']} benchmarks PASS in {SUMMARY_JSON_PATH.relative_to(REPO_ROOT)})"
            )
        else:
            raise FileNotFoundError(
                f"Missing {SUMMARY_JSON_PATH}. Run without --verify-only first to generate benchmark summaries."
            )
        return 0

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
