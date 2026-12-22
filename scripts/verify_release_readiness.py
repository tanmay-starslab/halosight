#!/usr/bin/env python3
"""Wave-78D Automated Release Readiness Verifier for HaloSight.

Pure-stdlib Python 3 CLI gate that verifies four release-readiness invariants:
  1. Zero TODO, FIXME, or unimplemented!() placeholders in production Rust
     (crates/*/src/**/*.rs) and TypeScript (ui/src/**/*.ts[x], excluding tests).
  2. All required packaging & release artifacts exist and are non-empty
     (Dockerfile, .dockerignore, packaging/halosight.def, executable
     scripts/halosight-hpc, python/cgs_client packaging, docs/DEPLOYMENT.md,
     CITATION.cff, LICENSE, manifests, CHANGELOG.md) with cross-package
     version parity.
  3. CHANGELOG.md exists, follows Keep-a-Changelog structure, and contains a
     non-empty section for the current workspace version in Cargo.toml.
  4. Zero raw HTML `title=` attributes in new / modern UI components (enforcing
     HaloSight's accessible `data-tip` / `data-tip-title` tooltip system).

Exits 0 when all checks pass, 1 on any violation.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

PLACEHOLDER_RUST_RE = re.compile(r"\b(?:TODO|FIXME)\b|\bunimplemented!\s*\(")
PLACEHOLDER_TS_RE = re.compile(r"\b(?:TODO|FIXME)\b")
RAW_TITLE_ATTR_RE = re.compile(r"""(?<=[\s'"`])title=(?:["'`]|\$\{|\{)""")
HTML_TAG_SPACED_TITLE_RE = re.compile(
    r"""(?<![A-Za-z0-9_$])<([A-Za-z][A-Za-z0-9:-]*)\s+(?:[^>{};]|\$\{[^}]*\})*?(?<=\s)title\s*=\s*(?:["'`]|\$\{|\{)"""
)
JS_VAR_DECL_BEFORE_RE = re.compile(r"\b(?:let|const|var)\s+$")
IFRAME_TAG_OPEN_RE = re.compile(r"^<iframe(?:\s|$)", re.IGNORECASE)
CFG_TEST_RE = re.compile(r"^\s*#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]")
GIT_SUBPROCESS_TIMEOUT_S = 30
_SECRET_VALUE_RE = re.compile(
    r"(?i)\b(bearer\s+|(?:api[_-]?key|token|secret|password)\s*[:=]\s*['\"]?)"
    r"([A-Za-z0-9._+/=-]{8,})"
)
_KNOWN_TOKEN_RE = re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{16,})\b")


def _redact_secrets(text: str) -> str:
    """Mask common credential/token patterns before emitting snippets."""
    redacted = _SECRET_VALUE_RE.sub(lambda m: f"{m.group(1)}<redacted>", text)
    return _KNOWN_TOKEN_RE.sub("<redacted>", redacted)


def _is_within_root(path: Path, root: Path) -> bool:
    """Return True if ``path`` resolves inside ``root`` (prevents symlink traversal)."""
    try:
        return path.resolve().is_relative_to(root.resolve())
    except (OSError, RuntimeError, ValueError):
        return False


def _is_safe_git_ref(ref: str) -> bool:
    """Reject empty, whitespace-containing, NUL-containing, or option-like git refs."""
    if not ref or ref.startswith("-") or any(ch.isspace() or ch == "\x00" for ch in ref):
        return False
    return True

REQUIRED_PACKAGING_FILES: Tuple[str, ...] = (
    "Dockerfile",
    ".dockerignore",
    "packaging/halosight.def",
    "scripts/halosight-hpc",
    "python/cgs_client/pyproject.toml",
    "python/cgs_client/cgs_client/__init__.py",
    "python/cgs_client/cgs_client/client.py",
    "docs/DEPLOYMENT.md",
    "CITATION.cff",
    ".zenodo.json",
    "LICENSE",
    "Cargo.toml",
    "Cargo.lock",
    "src-tauri/Cargo.toml",
    "src-tauri/Cargo.lock",
    "ui/package.json",
    "src-tauri/tauri.conf.json",
    "CHANGELOG.md",
)

# Modern Wave-74+ UI components that must remain strictly free of native `title=` attributes.
MODERN_UI_COMPONENTS: Tuple[str, ...] = (
    "ui/src/components/LocalDataBrowserModal.ts",
    "ui/src/components/UpstreamSedWorkbenchModal.ts",
    "ui/src/components/WorkerSupervisorPanel.ts",
    "ui/src/components/UpstreamDynamicsWorkbenchModal.ts",
    "ui/src/components/UpstreamRtWorkbenchModal.ts",
)

MODERN_UI_COMPONENT_DIRS: Tuple[str, ...] = (
    "ui/src/components/analysis",
)


def _read_workspace_version(root: Path) -> str | None:
    cargo_toml = root / "Cargo.toml"
    if not _is_within_root(cargo_toml, root) or not cargo_toml.is_file():
        return None
    try:
        text = cargo_toml.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    match = re.search(r'(?m)^version\s*=\s*"([^"]+)"', text)
    return match.group(1) if match else None


def _is_test_ts_path(path: Path) -> bool:
    if "__tests__" in path.parts:
        return True
    name = path.name
    return name.endswith(".test.ts") or name.endswith(".test.tsx") or name.endswith(".spec.ts") or name.endswith(".spec.tsx")


def _strip_rust_code_line(line: str, block_comment_depth: int) -> Tuple[str, int]:
    """Return Rust code characters with comments and string/char literals removed."""
    out: List[str] = []
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        nxt = line[i + 1] if i + 1 < n else ""
        if block_comment_depth > 0:
            if ch == "/" and nxt == "*":
                block_comment_depth += 1
                i += 2
            elif ch == "*" and nxt == "/":
                block_comment_depth -= 1
                i += 2
            else:
                i += 1
            continue
        if ch == "/" and nxt == "/":
            break
        if ch == "/" and nxt == "*":
            block_comment_depth += 1
            i += 2
            continue
        if ch in ("r", "b") and (i == 0 or not (line[i - 1].isalnum() or line[i - 1] == "_")):
            k = i
            if ch == "b" and nxt == "r":
                k += 2
            elif ch == "r":
                k += 1
            if k > i:
                hashes = 0
                while k < n and line[k] == "#":
                    hashes += 1
                    k += 1
                if k < n and line[k] == '"':
                    i = k + 1
                    closing = '"' + ("#" * hashes)
                    end_idx = line.find(closing, i)
                    i = (end_idx + len(closing)) if end_idx != -1 else n
                    continue
        if ch == '"':
            i += 1
            while i < n:
                if line[i] == "\\":
                    i += 2
                    continue
                if line[i] == '"':
                    i += 1
                    break
                i += 1
            continue
        if ch == "'":
            # Skip char literal like '{' or '\''; lifetimes like 'a only consume the apostrophe.
            if i + 2 < n and line[i + 1] != "\\" and line[i + 2] == "'":
                i += 3
                continue
            if i + 3 < n and line[i + 1] == "\\" and line[i + 3] == "'":
                i += 4
                continue
        out.append(ch)
        i += 1
    return "".join(out), block_comment_depth


def _scan_rust_src_dir(root: Path, src_dir: Path, violations: List[str]) -> int:
    """Scan a Rust src/ directory for placeholder macros/comments outside #[cfg(test)]."""
    checked = 0
    if not src_dir.is_dir():
        return checked
    for path in sorted(src_dir.rglob("*.rs")):
        if "tests" in path.relative_to(src_dir).parts:
            continue
        rel = path.relative_to(root).as_posix()
        if not _is_within_root(path, root):
            violations.append(f"{rel}: path resolves outside repository root")
            continue
        checked += 1
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError as exc:
            violations.append(f"{rel}: failed to read file: {exc}")
            continue
        cfg_test_state = "none"  # "none" | "pending" | "in_block"
        brace_depth = 0
        block_comment_depth = 0
        for lineno, line in enumerate(lines, 1):
            if cfg_test_state == "none":
                cfg_match = CFG_TEST_RE.match(line)
                if cfg_match:
                    cfg_test_state = "pending"
                    brace_depth = 0
                    remainder = line[cfg_match.end() :]
                    code, block_comment_depth = _strip_rust_code_line(remainder, block_comment_depth)
                    for ch in code:
                        if ch == "{":
                            brace_depth += 1
                            cfg_test_state = "in_block"
                        elif ch == "}":
                            brace_depth = max(0, brace_depth - 1)
                            if cfg_test_state == "in_block" and brace_depth == 0:
                                cfg_test_state = "none"
                                break
                        elif ch == ";" and cfg_test_state == "pending" and brace_depth == 0:
                            cfg_test_state = "none"
                            break
                    continue

                _, block_comment_depth = _strip_rust_code_line(line, block_comment_depth)
                match = PLACEHOLDER_RUST_RE.search(line)
                if match:
                    violations.append(
                        f"{rel}:{lineno}: forbidden '{match.group(0)}' in production Rust: {_redact_secrets(line.strip())[:100]}"
                    )
                continue

            # Inside a #[cfg(test)] attributed item: track its scope and resume afterward.
            code, block_comment_depth = _strip_rust_code_line(line, block_comment_depth)
            for ch in code:
                if ch == "{":
                    brace_depth += 1
                    cfg_test_state = "in_block"
                elif ch == "}":
                    brace_depth = max(0, brace_depth - 1)
                    if cfg_test_state == "in_block" and brace_depth == 0:
                        cfg_test_state = "none"
                        break
                elif ch == ";" and cfg_test_state == "pending" and brace_depth == 0:
                    cfg_test_state = "none"
                    break
    return checked


def check_no_placeholders_in_prod(root: Path) -> Tuple[int, List[str]]:
    """Verify zero TODO / FIXME / unimplemented!() in production Rust, Python SDK, and TS files."""
    checked = 0
    violations: List[str] = []

    crates_dir = root / "crates"
    if crates_dir.is_dir():
        for crate_src in sorted(crates_dir.glob("*/src")):
            checked += _scan_rust_src_dir(root, crate_src, violations)

    checked += _scan_rust_src_dir(root, root / "src-tauri" / "src", violations)

    py_sdk_dir = root / "python" / "cgs_client" / "cgs_client"
    if py_sdk_dir.is_dir():
        for path in sorted(py_sdk_dir.rglob("*.py")):
            if not path.is_file():
                continue
            rel = path.relative_to(root).as_posix()
            if not _is_within_root(path, root):
                violations.append(f"{rel}: path resolves outside repository root")
                continue
            checked += 1
            try:
                py_lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError as exc:
                violations.append(f"{rel}: failed to read file: {exc}")
                continue
            for lineno, line in enumerate(py_lines, 1):
                match = PLACEHOLDER_TS_RE.search(line)
                if match:
                    violations.append(
                        f"{rel}:{lineno}: forbidden '{match.group(0)}' in production Python SDK: {_redact_secrets(line.strip())[:100]}"
                    )

    ui_src = root / "ui" / "src"
    if ui_src.is_dir():
        for path in sorted(ui_src.rglob("*")):
            if not path.is_file() or path.suffix not in (".ts", ".tsx"):
                continue
            if _is_test_ts_path(path):
                continue
            rel = path.relative_to(root).as_posix()
            if not _is_within_root(path, root):
                violations.append(f"{rel}: path resolves outside repository root")
                continue
            checked += 1
            try:
                ts_lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError as exc:
                violations.append(f"{rel}: failed to read file: {exc}")
                continue
            for lineno, line in enumerate(ts_lines, 1):
                match = PLACEHOLDER_TS_RE.search(line)
                if match:
                    violations.append(
                        f"{rel}:{lineno}: forbidden '{match.group(0)}' in production TypeScript: {_redact_secrets(line.strip())[:100]}"
                    )

    return checked, violations


def _parse_cargo_lock_versions(lock_path: Path) -> Dict[str, str]:
    versions: Dict[str, str] = {}
    current_name: str | None = None
    for raw_line in lock_path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw_line.strip()
        if line == "[[package]]":
            current_name = None
            continue
        m_name = re.match(r'^name\s*=\s*"([^"]+)"$', line)
        if m_name:
            current_name = m_name.group(1)
            continue
        if current_name is not None:
            m_ver = re.match(r'^version\s*=\s*"([^"]+)"$', line)
            if m_ver and current_name not in versions:
                versions[current_name] = m_ver.group(1)
    return versions


def check_packaging_artifacts(root: Path) -> Tuple[int, List[str]]:
    """Verify all required packaging artifacts exist, are non-empty, and match version."""
    violations: List[str] = []
    checked = 0

    for rel in REQUIRED_PACKAGING_FILES:
        checked += 1
        path = root / rel
        if not _is_within_root(path, root):
            violations.append(f"Packaging artifact path resolves outside repository root: {rel}")
            continue
        if not path.is_file():
            violations.append(f"Missing required packaging artifact: {rel}")
            continue
        try:
            size = path.stat().st_size
        except OSError as exc:
            violations.append(f"Failed to stat packaging artifact {rel}: {exc}")
            continue
        if size == 0:
            violations.append(f"Packaging artifact is empty: {rel}")

    hpc_script = root / "scripts" / "halosight-hpc"
    if _is_within_root(hpc_script, root) and hpc_script.is_file() and not os.access(hpc_script, os.X_OK):
        violations.append("scripts/halosight-hpc is not executable")

    ws_version = _read_workspace_version(root)
    if ws_version is None:
        violations.append("Could not parse workspace version from Cargo.toml")
        return checked, violations

    json_version_files = (
        "ui/package.json",
        "src-tauri/tauri.conf.json",
        ".zenodo.json",
    )
    for rel in json_version_files:
        path = root / rel
        if not _is_within_root(path, root):
            violations.append(f"{rel} resolves outside repository root")
            continue
        if not path.is_file():
            continue
        try:
            parsed = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError, json.JSONDecodeError, RecursionError) as exc:
            violations.append(f"Invalid JSON in {rel}: {exc}")
            continue
        if not isinstance(parsed, dict):
            violations.append(f"Invalid JSON in {rel}: top-level value must be an object")
            continue
        found_ver = parsed.get("version")
        if found_ver != ws_version:
            violations.append(f"{rel} version ({found_ver}) != Cargo.toml ({ws_version})")

    regex_version_specs = (
        ("src-tauri/Cargo.toml", "version", r'(?m)^version\s*=\s*"([^"]+)"'),
        ("python/cgs_client/pyproject.toml", "version", r'(?m)^version\s*=\s*"([^"]+)"'),
        ("python/cgs_client/cgs_client/__init__.py", "__version__", r'(?m)^__version__\s*=\s*["\']([^"\']+)["\']'),
        ("python/cgs_client/cgs_client/mcp.py", "SERVER_VERSION", r'(?m)^SERVER_VERSION\s*=\s*["\']([^"\']+)["\']'),
        ("scripts/cgs_live_client.py", "SDK_VERSION", r'(?m)^SDK_VERSION\s*=\s*["\']([^"\']+)["\']'),
        ("CITATION.cff", "version", r'(?m)^version:\s*"([^"]+)"'),
        ("packaging/halosight.def", "Version label", r'(?m)^\s+Version\s+(\S+)\s*$'),
        ("ui/src/data/catalog.ts", "APP_VERSION", r'(?m)^export\s+const\s+APP_VERSION\s*=\s*["\']([^"\']+)["\']'),
        ("docs/GUIDE.md", "title version", r'(?m)^#\s+HaloSight\s+—\s+User\s+Guide\s+\(v([^)]+)\)'),
    )
    for rel, field_label, pattern in regex_version_specs:
        path = root / rel
        if not _is_within_root(path, root):
            violations.append(f"{rel} resolves outside repository root")
            continue
        if not path.is_file():
            continue
        try:
            content = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            violations.append(f"Failed to read {rel}: {exc}")
            continue
        m_ver = re.search(pattern, content)
        if not m_ver or m_ver.group(1) != ws_version:
            found = m_ver.group(1) if m_ver else "<missing>"
            violations.append(f"{rel} {field_label} ({found}) != Cargo.toml ({ws_version})")

    docs_site_path = root / "docs-site" / "index.html"
    if not _is_within_root(docs_site_path, root):
        violations.append("docs-site/index.html resolves outside repository root")
    elif docs_site_path.is_file():
        try:
            docs_html = docs_site_path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            violations.append(f"Failed to read docs-site/index.html: {exc}")
        else:
            if f'<span class="brand-badge">v{ws_version}</span>' not in docs_html:
                violations.append(f"docs-site/index.html missing brand-badge v{ws_version}")
            if f"HaloSight v{ws_version} |" not in docs_html:
                violations.append(f"docs-site/index.html missing footer HaloSight v{ws_version}")

    lock_specs = (
        ("Cargo.lock", ("cgs-core", "cgs-server", "cgs-cli")),
        ("src-tauri/Cargo.lock", ("halosight-desktop", "cgs-core", "cgs-server")),
    )
    for rel, pkg_names in lock_specs:
        lock_path = root / rel
        if not _is_within_root(lock_path, root):
            violations.append(f"{rel} resolves outside repository root")
            continue
        if not lock_path.is_file():
            continue
        try:
            lock_versions = _parse_cargo_lock_versions(lock_path)
        except OSError as exc:
            violations.append(f"Failed to read {rel}: {exc}")
            continue
        for pkg in pkg_names:
            found_lock = lock_versions.get(pkg, "<missing>")
            if found_lock != ws_version:
                violations.append(f"{rel} package {pkg} ({found_lock}) != Cargo.toml ({ws_version})")

    paper_path = root / "paper" / "paper.md"
    if not _is_within_root(paper_path, root):
        violations.append("paper/paper.md resolves outside repository root")
    elif paper_path.is_file():
        try:
            paper_text = paper_path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            violations.append(f"Failed to read paper/paper.md: {exc}")
        else:
            if f"**HaloSight** (v{ws_version}," not in paper_text:
                violations.append(f"paper/paper.md summary missing **HaloSight** (v{ws_version},")
            if f"HaloSight v{ws_version}." not in paper_text:
                violations.append(f"paper/paper.md table caption missing HaloSight v{ws_version}.")

    return checked, violations


def check_changelog_has_current_version(root: Path) -> Tuple[int, List[str]]:
    """Verify CHANGELOG.md exists and contains a non-empty section for the current workspace version."""
    ws_version = _read_workspace_version(root)
    if ws_version is None:
        return 0, ["Could not parse workspace version from Cargo.toml"]

    changelog_path = root / "CHANGELOG.md"
    if not _is_within_root(changelog_path, root):
        return 0, ["CHANGELOG.md resolves outside repository root"]
    if not changelog_path.is_file():
        return 0, ["Missing root CHANGELOG.md"]

    try:
        text = changelog_path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return 0, [f"Failed to read CHANGELOG.md: {exc}"]
    violations: List[str] = []

    if not re.search(r"(?m)^##\s+\[Unreleased\]", text):
        violations.append("CHANGELOG.md is missing an '## [Unreleased]' section")

    unreleased_link_re = re.compile(
        rf"(?m)^\[Unreleased\]:\s*https://github\.com/tanmay-starslab/halosight/compare/v{re.escape(ws_version)}\.\.\.HEAD\s*$"
    )
    if not unreleased_link_re.search(text):
        violations.append(
            f"CHANGELOG.md is missing '[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v{ws_version}...HEAD'"
        )

    version_link_re = re.compile(
        rf"(?m)^\[{re.escape(ws_version)}\]:\s*https://github\.com/tanmay-starslab/halosight/(?:compare/\S+\.\.\.v{re.escape(ws_version)}|releases/tag/v{re.escape(ws_version)})\s*$"
    )
    if not version_link_re.search(text):
        violations.append(
            f"CHANGELOG.md is missing reference link for [{ws_version}]"
        )

    heading_re = re.compile(rf"(?m)^##\s+\[{re.escape(ws_version)}\](?:\s+-\s+\d{{4}}-\d{{2}}-\d{{2}})?\s*$")
    match = heading_re.search(text)
    if match is None:
        violations.append(f"CHANGELOG.md is missing a section heading for current version [{ws_version}]")
        return 1, violations

    after = text[match.end() :]
    next_section = re.search(r"(?m)^##\s+\[", after)
    section_body = after[: next_section.start()] if next_section else after
    meaningful_lines = [
        line.strip()
        for line in section_body.splitlines()
        if line.strip() and not line.strip().startswith("[")
    ]
    if not meaningful_lines:
        violations.append(f"CHANGELOG.md section [{ws_version}] has no release notes content")

    return 1, violations


def _resolve_git_base_ref(root: Path, base_ref: str) -> str | None:
    """Resolve the requested git base ref, falling back to local 'main' for default 'origin/main'."""
    if not _is_safe_git_ref(base_ref):
        return None
    candidates = [base_ref]
    if base_ref == "origin/main":
        candidates.append("main")
    for ref in candidates:
        if not _is_safe_git_ref(ref):
            continue
        try:
            proc = subprocess.run(
                ["git", "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"],
                cwd=str(root),
                capture_output=True,
                text=True,
                check=False,
                timeout=GIT_SUBPROCESS_TIMEOUT_S,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        if proc.returncode == 0:
            return ref
    return None


def _git_new_ui_component_paths(root: Path, base_ref: str) -> Tuple[List[Path], List[str]]:
    """Return newly added or untracked UI component files under ui/src/components/ and any discovery errors."""
    discovered: List[Path] = []
    errors: List[str] = []
    if not (root / ".git").exists():
        return discovered, errors

    resolved_ref = _resolve_git_base_ref(root, base_ref)
    if resolved_ref is None:
        errors.append(
            f"Unable to discover newly added UI components: git base ref '{base_ref}' could not be resolved"
        )
        return discovered, errors

    commands = [
        ["git", "diff", "--name-only", "--diff-filter=A", resolved_ref, "--", "ui/src/components"],
        ["git", "ls-files", "--others", "--exclude-standard", "--", "ui/src/components"],
    ]
    for cmd in commands:
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(root),
                capture_output=True,
                text=True,
                check=False,
                timeout=GIT_SUBPROCESS_TIMEOUT_S,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            errors.append(f"Unable to run {' '.join(cmd)}: {exc}")
            continue
        if proc.returncode != 0:
            stderr = proc.stderr.strip() or f"exit code {proc.returncode}"
            errors.append(f"Git UI discovery command failed ({' '.join(cmd)}): {stderr}")
            continue
        for rel in proc.stdout.splitlines():
            rel = rel.strip()
            if not rel:
                continue
            p = root / rel
            if not _is_within_root(p, root):
                errors.append(f"Git-discovered UI component escapes repository root: {rel}")
                continue
            if p.is_file() and p.suffix in (".ts", ".tsx") and not _is_test_ts_path(p):
                discovered.append(p)
    return discovered, errors


def _find_raw_title_attr_lines(text: str) -> List[Tuple[int, str]]:
    """Return sorted (lineno, stripped_line) pairs for raw HTML title= attributes in TS/TSX source.

    Avoids false positives on JavaScript/TypeScript local `title` variable declarations and
    assignments (e.g., `let title = '...'`, `title = '...'`), BibTeX strings, and accessible
    `<iframe title="...">` elements, while still catching raw HTML/JSX `title=` attributes
    (including spaced `title = "..."` inside HTML opening tags and multiline tags).
    """
    lines = text.splitlines()
    hits: Dict[int, str] = {}

    def _is_iframe_open_tag(pos: int) -> bool:
        lt = text.rfind("<", 0, pos)
        if lt == -1:
            return False
        seg = text[lt:pos]
        return ">" not in seg and IFRAME_TAG_OPEN_RE.match(seg) is not None

    for m in RAW_TITLE_ATTR_RE.finditer(text):
        pos = m.start()
        lineno = text.count("\n", 0, pos) + 1
        stripped = lines[lineno - 1].strip()
        if stripped.startswith(("//", "*", "/*")):
            continue
        line_start = text.rfind("\n", 0, pos) + 1
        prefix = text[line_start:pos]
        if JS_VAR_DECL_BEFORE_RE.search(prefix):
            continue
        if not prefix.strip() and stripped.endswith(";"):
            lt = text.rfind("<", 0, pos)
            if lt == -1 or ">" in text[lt:pos]:
                continue
        if _is_iframe_open_tag(pos):
            continue
        hits.setdefault(lineno, stripped)

    for m in HTML_TAG_SPACED_TITLE_RE.finditer(text):
        if m.group(1).lower() == "iframe":
            continue
        title_idx = m.group(0).rfind("title")
        pos = m.start() + title_idx
        lineno = text.count("\n", 0, pos) + 1
        stripped = lines[lineno - 1].strip()
        if stripped.startswith(("//", "*", "/*")):
            continue
        hits.setdefault(lineno, stripped)

    return sorted(hits.items())


def check_no_raw_title_in_new_ui_components(
    root: Path,
    base_ref: str = "origin/main",
    extra_ui_paths: Sequence[Path] | None = None,
) -> Tuple[int, List[str]]:
    """Verify zero raw HTML `title=` attributes in new and modern UI components."""
    targets: List[Path] = []
    violations: List[str] = []

    for rel in MODERN_UI_COMPONENTS:
        p = root / rel
        if not _is_within_root(p, root):
            violations.append(f"{rel}: path resolves outside repository root")
            continue
        if p.is_file():
            targets.append(p)

    for rel_dir in MODERN_UI_COMPONENT_DIRS:
        d = root / rel_dir
        if not _is_within_root(d, root):
            violations.append(f"{rel_dir}: path resolves outside repository root")
            continue
        if d.is_dir():
            for p in sorted(d.rglob("*")):
                if p.is_file() and p.suffix in (".ts", ".tsx") and not _is_test_ts_path(p):
                    if not _is_within_root(p, root):
                        violations.append(f"{p.relative_to(root).as_posix()}: path resolves outside repository root")
                        continue
                    targets.append(p)

    git_targets, discovery_errors = _git_new_ui_component_paths(root, base_ref)
    targets.extend(git_targets)
    violations.extend(discovery_errors)

    if extra_ui_paths:
        for raw_p in extra_ui_paths:
            p = raw_p if raw_p.is_absolute() else (root / raw_p)
            if not raw_p.is_absolute() and not _is_within_root(p, root):
                violations.append(f"{raw_p.as_posix()}: relative UI path escapes repository root")
                continue
            if p.is_file() and p.suffix in (".ts", ".tsx") and not _is_test_ts_path(p):
                targets.append(p)

    unique_targets = sorted({p.resolve() for p in targets})

    for path in unique_targets:
        try:
            rel = path.relative_to(root.resolve()).as_posix()
        except ValueError:
            rel = path.as_posix()
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            violations.append(f"{rel}: failed to read file: {exc}")
            continue
        for lineno, stripped in _find_raw_title_attr_lines(text):
            violations.append(
                f"{rel}:{lineno}: raw HTML title= attribute in new UI component "
                f"(use data-tip / data-tip-title): {_redact_secrets(stripped)[:100]}"
            )

    return len(unique_targets), violations


def run_all_checks(
    root: Path,
    base_ref: str = "origin/main",
    extra_ui_paths: Sequence[Path] | None = None,
) -> Dict[str, object]:
    """Run all release-readiness checks and return a structured report."""
    checks = [
        ("Zero TODO/FIXME/unimplemented!() in production Rust/TS", lambda: check_no_placeholders_in_prod(root)),
        ("All packaging artifacts present & version-aligned", lambda: check_packaging_artifacts(root)),
        ("CHANGELOG.md contains current workspace version section", lambda: check_changelog_has_current_version(root)),
        (
            "Zero raw title= attributes in new UI components",
            lambda: check_no_raw_title_in_new_ui_components(root, base_ref=base_ref, extra_ui_paths=extra_ui_paths),
        ),
    ]

    results = []
    all_violations: List[str] = []
    for label, fn in checks:
        checked, violations = fn()
        results.append(
            {
                "name": label,
                "passed": len(violations) == 0,
                "checked": checked,
                "violations": violations,
            }
        )
        all_violations.extend(violations)

    return {
        "root": str(root),
        "passed": len(all_violations) == 0,
        "total_checks": len(results),
        "total_violations": len(all_violations),
        "checks": results,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify HaloSight release readiness invariants.")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory (defaults to parent of scripts/)",
    )
    parser.add_argument(
        "--base-ref",
        default="origin/main",
        help="Git base ref for detecting newly added UI components (default: origin/main)",
    )
    parser.add_argument(
        "--new-ui-paths",
        nargs="*",
        type=Path,
        default=None,
        help="Optional explicit UI component file paths to audit for raw title= attributes",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON summary instead of human-readable report",
    )
    args = parser.parse_args(argv)
    try:
        root = args.root.resolve()
    except (OSError, RuntimeError, ValueError) as exc:
        if args.json:
            print(json.dumps({"passed": False, "error": str(exc)}, indent=2))
        else:
            print(f"ERROR: Invalid repository root: {exc}", file=sys.stderr)
        return 1

    report = run_all_checks(root, base_ref=args.base_ref, extra_ui_paths=args.new_ui_paths)

    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(f"=== HaloSight Release Readiness Verifier ({root}) ===")
        for item in report["checks"]:  # type: ignore[index]
            status = "PASS" if item["passed"] else "FAIL"
            print(f"[{status}] {item['name']} (checked={item['checked']}, violations={len(item['violations'])})")
            for v in item["violations"]:
                print(f"       - {v}")
        if report["passed"]:
            print(f"\nALL {report['total_checks']} RELEASE READINESS CHECKS PASSED.")
        else:
            print(f"\nRELEASE READINESS FAILED with {report['total_violations']} violation(s).")

    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
