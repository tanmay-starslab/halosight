#!/usr/bin/env python3
"""Pure-stdlib UI Modal Pro-UX & accessibility static auditor for HaloSight.

Audits every ``ui/src/components/*Modal.ts`` file to report Pro-Studio UX
adoption metrics and enforce strict accessibility invariants on upgraded modals:

Coverage metrics (informational, reported across all ``*Modal.ts`` files):
  * Total ``*Modal.ts`` components discovered.
  * Modals importing ``skeletonMarkup.ts`` (``renderSkeleton*`` / ``createSkeleton*``).
  * Modals referencing ``.cgs-skeleton-*`` CSS classes.
  * Modals adopting either skeleton mechanism.
  * Modals adopting semantic ``data-cursor=`` attributes (or DOM ``data-cursor``).

Strict hard-fail invariants (enforced only on modals that have already opted in,
so in-flight PRs on remaining unmigrated modals never cause false CI failures):
  1. ``aria-busy-live-collision`` (on ``skeletonMarkup``-adopting modals):
     Zero HTML tags that declare both ``aria-busy="true"`` and
     ``aria-live="polite"`` on the same element.
  2. ``skeleton-missing-label`` (on ``skeletonMarkup``-adopting modals):
     Every ``renderSkeleton*`` / ``createSkeleton*`` call site must pass a
     non-empty ``label`` option (string literal, template expression, variable,
     or ES object shorthand ``{ label }``).
  3. ``unguarded-status-role`` (on ``skeletonMarkup``-adopting modals):
     Zero inline ``role="status"`` skeleton/busy containers (carrying
     ``aria-busy="true"`` or ``cgs-skeleton-``) without a non-empty
     ``aria-label`` / ``aria-labelledby`` or visible text label.
  4. ``raw-cursor-pointer-with-data-cursor`` (on ``data-cursor``-adopting modals):
     Zero raw inline ``style="...cursor:pointer..."`` attributes once a modal
     has adopted semantic ``data-cursor``.

All source files are parsed statically using only Python 3.9+ stdlib modules.

Usage:
  python3 scripts/verify_modal_pro_ux_coverage.py
  python3 scripts/verify_modal_pro_ux_coverage.py --json
  python3 scripts/verify_modal_pro_ux_coverage.py --repo-root /path/to/repo

Exit codes:
  0  All hard-fail invariants passed (0 violations).
  1  One or more hard-fail invariant violations were detected.
  2  Invalid CLI arguments or missing target directory.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

COMPONENTS_REL = Path("ui/src/components")
SKELETON_HELPER_REL = Path("ui/src/lib/skeletonMarkup.ts")

# Coverage detection patterns.
_SKELETON_IMPORT_RE = re.compile(
    r"""(?:import\s+[\s\S]*?from\s+|import\s*\(\s*)['"][^'"]*skeletonMarkup(?:\.[jt]s)?['"]""",
    re.MULTILINE,
)
_SKELETON_CLASS_RE = re.compile(r"\bcgs-skeleton-[a-z0-9_-]+\b", re.IGNORECASE)
_DATA_CURSOR_RE = re.compile(
    r"""\bdata-cursor\s*=\s*['"][^'"]+['"]"""
    r"""|setAttribute\s*\(\s*['"]data-cursor['"]"""
    r"""|\bdataset\.cursor\b""",
)

# HTML tag scanner: matches opening HTML tags (including multiline template-literal tags)
# in guaranteed linear time (disjoint character classes, zero catastrophic backtracking),
# ignoring TypeScript generic type annotations by requiring a lowercase HTML tag name.
_HTML_OPEN_TAG_RE = re.compile(
    r"""<(?P<tag>[a-z][a-z0-9-]*)(?P<attrs>(?:\s(?:"[^"]*"|'[^']*'|[^<>"'])*)?)>""",
    re.DOTALL,
)
_ARIA_BUSY_TRUE_RE = re.compile(
    r"""\baria-busy\s*=\s*(?:"true"|'true')""",
    re.IGNORECASE,
)
_ARIA_LIVE_POLITE_RE = re.compile(
    r"""\baria-live\s*=\s*(?:"polite"|'polite')""",
    re.IGNORECASE,
)
_ROLE_STATUS_RE = re.compile(
    r"""\brole\s*=\s*(?:"status"|'status')""",
    re.IGNORECASE,
)
_ARIA_LABEL_NONEMPTY_RE = re.compile(
    r"""\baria-label\s*=\s*(?:"(?P<dq>[^"]*)"|'(?P<sq>[^']*)')""",
    re.IGNORECASE,
)
_ARIA_LABELLEDBY_NONEMPTY_RE = re.compile(
    r"""\baria-labelledby\s*=\s*(?:"(?P<dq>[^"]*)"|'(?P<sq>[^']*)')""",
    re.IGNORECASE,
)
_INLINE_STYLE_CURSOR_POINTER_RE = re.compile(
    r"""\bstyle\s*=\s*(?:"[^"]*\bcursor\s*:\s*pointer\b[^"]*"|'[^']*\bcursor\s*:\s*pointer\b[^']*')""",
    re.IGNORECASE,
)

# Skeleton helper call-site detector.
_SKELETON_CALL_RE = re.compile(
    r"\b(?P<fn>(?:render|create)Skeleton[A-Za-z0-9_]*)\s*\(",
)
_LABEL_KEY_RE = re.compile(
    r"(?:[{,\s])label\s*:\s*(?P<val>[^,}]+)",
    re.DOTALL,
)
_LABEL_SHORTHAND_RE = re.compile(
    r"(?:[{,\s])label\s*(?:,|\})",
)
_EMPTY_STRING_LITERAL_RE = re.compile(
    r"""^(?:""|''|``|"\s*"|'\s*'|`\s*`)$""",
    re.DOTALL,
)
_NULLISH_LITERAL_RE = re.compile(r"^(?:null|undefined)\b")


@dataclasses.dataclass(frozen=True)
class Violation:
    """Single hard-fail accessibility or Pro-UX invariant violation."""

    rule: str
    file: str
    line: int
    message: str
    snippet: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return dataclasses.asdict(self)


@dataclasses.dataclass(frozen=True)
class ModalAuditSummary:
    """Per-modal coverage flags and audit counts."""

    file: str
    uses_skeleton_import: bool
    uses_skeleton_class: bool
    uses_data_cursor: bool
    skeleton_helper_calls: int
    violation_count: int

    def to_dict(self) -> Dict[str, Any]:
        return dataclasses.asdict(self)


@dataclasses.dataclass(frozen=True)
class AuditReport:
    """Aggregate coverage metrics and invariant violations across all modals."""

    repo_root: str
    passed: bool
    total_modals: int
    skeleton_import_count: int
    skeleton_class_count: int
    skeleton_any_count: int
    data_cursor_count: int
    skeleton_helper_call_count: int
    violation_count: int
    violations: List[Violation]
    modals: List[ModalAuditSummary]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "repo_root": self.repo_root,
            "passed": self.passed,
            "summary": {
                "total_modals": self.total_modals,
                "skeleton_import_count": self.skeleton_import_count,
                "skeleton_class_count": self.skeleton_class_count,
                "skeleton_any_count": self.skeleton_any_count,
                "data_cursor_count": self.data_cursor_count,
                "skeleton_helper_call_count": self.skeleton_helper_call_count,
                "violation_count": self.violation_count,
            },
            "violations": [v.to_dict() for v in self.violations],
            "modals": [m.to_dict() for m in self.modals],
        }


_TS_TOKEN_RE = re.compile(
    r"""(?P<str>'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)"""
    r"""|(?P<comment>//[^\n]*|/\*[\s\S]*?\*/)""",
)


def _strip_ts_comments(source: str) -> str:
    """Replace JS/TS comments with spaces while preserving line numbers and strings.

    This avoids false positives on commented-out code without shifting line numbers.
    """

    def _replace(match: re.Match[str]) -> str:
        comment = match.group("comment")
        if comment is None:
            return match.group(0)
        return re.sub(r"[^\n]", " ", comment)

    return _TS_TOKEN_RE.sub(_replace, source)


def _line_number(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


def _is_within_root(path: Path, root: Path) -> bool:
    """Return True if ``path`` resolves inside ``root`` (prevents symlink traversal)."""
    try:
        return path.resolve().is_relative_to(root.resolve())
    except (OSError, RuntimeError, ValueError):
        return False


_SECRET_VALUE_RE = re.compile(
    r"(?i)\b(bearer\s+|(?:api[_-]?key|token|secret|password)\s*[:=]\s*['\"]?)"
    r"([A-Za-z0-9._+/=-]{8,})"
)
_KNOWN_TOKEN_RE = re.compile(
    r"\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{16,})\b"
)


def _snippet(text: str, max_len: int = 120) -> str:
    compact = " ".join(text.split())
    compact = _SECRET_VALUE_RE.sub(lambda m: f"{m.group(1)}<redacted>", compact)
    compact = _KNOWN_TOKEN_RE.sub("<redacted>", compact)
    if len(compact) <= max_len:
        return compact
    return compact[: max_len - 3] + "..."


def _extract_balanced_call_args(source: str, open_paren_idx: int) -> Tuple[str, int]:
    """Return ``(args_text, close_paren_idx)`` starting at ``open_paren_idx``."""
    depth = 0
    i = open_paren_idx
    n = len(source)
    while i < n:
        ch = source[i]
        if ch in ("'", '"', "`"):
            quote = ch
            i += 1
            while i < n:
                c = source[i]
                if c == "\\" and i + 1 < n:
                    i += 2
                    continue
                if c == quote:
                    i += 1
                    break
                i += 1
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return source[open_paren_idx + 1 : i], i
        i += 1
    return source[open_paren_idx + 1 :], n - 1


def _has_nonempty_attr(pattern: re.Pattern[str], attrs: str) -> bool:
    match = pattern.search(attrs)
    if not match:
        return False
    value = match.group("dq") if match.group("dq") is not None else match.group("sq")
    return bool(value and value.strip())


def _has_visible_inner_text(source: str, tag_name: str, after_open_idx: int) -> bool:
    """Check whether an element has visible text before its matching closing tag.

    Tracks nested tags of the same ``tag_name`` so inner child elements (e.g.
    ``<div aria-hidden="true"></div><span>Loading</span></div>``) do not
    prematurely terminate the enclosing container.
    """
    tag_token_re = re.compile(
        rf"<(?P<close>/)?{re.escape(tag_name)}(?P<rest>(?:\s(?:\"[^\"]*\"|'[^']*'|[^<>\"'])*)?)\s*(?P<self>/)?>",
        re.IGNORECASE | re.DOTALL,
    )
    depth = 1
    close_start: Optional[int] = None
    for tok in tag_token_re.finditer(source, after_open_idx):
        if tok.group("close"):
            depth -= 1
            if depth == 0:
                close_start = tok.start()
                break
        elif not tok.group("self"):
            depth += 1

    if close_start is None:
        return False

    inner = source[after_open_idx:close_start]
    # Remove any aria-hidden="true" child elements, then strip remaining HTML tags.
    inner_no_hidden = re.sub(
        r"""<[a-z][a-z0-9-]*\b[^>]*\baria-hidden\s*=\s*(?:"true"|'true')[^>]*>.*?</[a-z][a-z0-9-]*>""",
        "",
        inner,
        flags=re.IGNORECASE | re.DOTALL,
    )
    text_only = re.sub(r"<[^>]+>", "", inner_no_hidden)
    return bool(text_only.strip())


def _validate_skeleton_call_args(args_text: str) -> Optional[str]:
    """Validate that a ``renderSkeleton*`` / ``createSkeleton*`` call passes a non-empty label.

    Returns an error message string if invalid, or ``None`` if valid.
    """
    stripped = args_text.strip()
    if not stripped:
        return "missing options object with non-empty `label`"

    # If the argument is a variable/identifier (not an inline object literal),
    # e.g. `renderSkeletonCardStack(opts)`, we cannot statically prove it is missing.
    if not stripped.startswith("{"):
        return None

    # Check explicit `label: <value>` first.
    key_match = _LABEL_KEY_RE.search(stripped)
    if key_match:
        raw_val = key_match.group("val").strip()
        if not raw_val or _EMPTY_STRING_LITERAL_RE.match(raw_val):
            return "`label` must be a non-empty string"
        if _NULLISH_LITERAL_RE.match(raw_val):
            return "`label` must not be null or undefined"
        return None

    # Check ES object property shorthand `{ label, ... }` or `{ label }`.
    if _LABEL_SHORTHAND_RE.search(stripped):
        return None

    return "missing required non-empty `label` property"


def audit_modal_source(rel_path: str, raw_source: str) -> Tuple[ModalAuditSummary, List[Violation]]:
    """Audit a single ``*Modal.ts`` file's source text."""
    # Sound fast-path: stripping comments can only remove tokens, never introduce them.
    if (
        "skeletonMarkup" not in raw_source
        and "cgs-skeleton-" not in raw_source.lower()
        and "data-cursor" not in raw_source
        and "dataset.cursor" not in raw_source
    ):
        return (
            ModalAuditSummary(
                file=rel_path,
                uses_skeleton_import=False,
                uses_skeleton_class=False,
                uses_data_cursor=False,
                skeleton_helper_calls=0,
                violation_count=0,
            ),
            [],
        )

    source = _strip_ts_comments(raw_source)
    uses_skeleton_import = bool(_SKELETON_IMPORT_RE.search(source))
    uses_skeleton_class = bool(_SKELETON_CLASS_RE.search(source))
    uses_data_cursor = bool(_DATA_CURSOR_RE.search(source))

    violations: List[Violation] = []
    skeleton_helper_calls = 0

    if uses_skeleton_import:
        # 1. Check HTML tags for aria-busy="true" + aria-live="polite" collisions
        #    and unguarded inline role="status" skeleton/busy containers.
        for tag_match in _HTML_OPEN_TAG_RE.finditer(source):
            tag_text = tag_match.group(0)
            tag_name = tag_match.group("tag")
            attrs = tag_match.group("attrs")
            line = _line_number(source, tag_match.start())

            has_busy = bool(_ARIA_BUSY_TRUE_RE.search(attrs))
            has_polite = bool(_ARIA_LIVE_POLITE_RE.search(attrs))
            if has_busy and has_polite:
                violations.append(
                    Violation(
                        rule="aria-busy-live-collision",
                        file=rel_path,
                        line=line,
                        message=(
                            'Element declares both aria-busy="true" and '
                            'aria-live="polite" on the same tag'
                        ),
                        snippet=_snippet(tag_text),
                    )
                )

            has_status = bool(_ROLE_STATUS_RE.search(attrs))
            if has_status and (has_busy or bool(_SKELETON_CLASS_RE.search(attrs))):
                has_label = _has_nonempty_attr(_ARIA_LABEL_NONEMPTY_RE, attrs) or (
                    _has_nonempty_attr(_ARIA_LABELLEDBY_NONEMPTY_RE, attrs)
                )
                if not has_label and not _has_visible_inner_text(
                    source, tag_name, tag_match.end()
                ):
                    violations.append(
                        Violation(
                            rule="unguarded-status-role",
                            file=rel_path,
                            line=line,
                            message=(
                                'Inline role="status" skeleton/busy element is missing '
                                "a non-empty aria-label, aria-labelledby, or visible label"
                            ),
                            snippet=_snippet(tag_text),
                        )
                    )

        # 2. Check every renderSkeleton* / createSkeleton* call site for a non-empty label.
        for call_match in _SKELETON_CALL_RE.finditer(source):
            line_start = source.rfind("\n", 0, call_match.start()) + 1
            line_prefix = source[line_start : call_match.start()]
            # Skip import specifiers and local function definitions of the helper itself,
            # while still auditing calls inside `export const ... = renderSkeleton*()`
            # or single-line `export function foo() { return renderSkeleton*(); }`.
            if re.match(r"^\s*import\b", line_prefix) or re.search(
                r"\bfunction\s+$", line_prefix
            ):
                continue

            skeleton_helper_calls += 1
            open_paren_idx = call_match.end() - 1
            args_text, close_idx = _extract_balanced_call_args(source, open_paren_idx)
            err = _validate_skeleton_call_args(args_text)
            if err is not None:
                fn_name = call_match.group("fn")
                line = _line_number(source, call_match.start())
                violations.append(
                    Violation(
                        rule="skeleton-missing-label",
                        file=rel_path,
                        line=line,
                        message=f"{fn_name}() call site invalid: {err}",
                        snippet=_snippet(source[call_match.start() : close_idx + 1]),
                    )
                )

    if uses_data_cursor:
        # 3. Disallow raw inline style="...cursor:pointer..." once semantic data-cursor is adopted.
        for style_match in _INLINE_STYLE_CURSOR_POINTER_RE.finditer(source):
            line = _line_number(source, style_match.start())
            violations.append(
                Violation(
                    rule="raw-cursor-pointer-with-data-cursor",
                    file=rel_path,
                    line=line,
                    message=(
                        'Raw inline style="...cursor:pointer..." found in modal that '
                        "already uses semantic data-cursor attributes"
                    ),
                    snippet=_snippet(style_match.group(0)),
                )
            )

    summary = ModalAuditSummary(
        file=rel_path,
        uses_skeleton_import=uses_skeleton_import,
        uses_skeleton_class=uses_skeleton_class,
        uses_data_cursor=uses_data_cursor,
        skeleton_helper_calls=skeleton_helper_calls,
        violation_count=len(violations),
    )
    return summary, violations


def audit_repository(repo_root: Path) -> AuditReport:
    """Audit all ``ui/src/components/*Modal.ts`` files under ``repo_root``."""
    resolved_root = repo_root.resolve()
    components_dir = resolved_root / COMPONENTS_REL
    if not _is_within_root(components_dir, resolved_root):
        raise ValueError(f"Components directory escapes repository root: {components_dir}")
    if not components_dir.is_dir():
        raise FileNotFoundError(f"Components directory not found: {components_dir}")

    modal_paths = sorted(components_dir.glob("*Modal.ts"))
    modal_summaries: List[ModalAuditSummary] = []
    all_violations: List[Violation] = []

    for modal_path in modal_paths:
        if not modal_path.is_file():
            continue
        rel_path = modal_path.relative_to(resolved_root).as_posix()
        if not _is_within_root(modal_path, resolved_root):
            raise ValueError(f"Modal file escapes repository root: {rel_path}")
        try:
            raw_source = modal_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            err_violation = Violation(
                rule="unreadable-file",
                file=rel_path,
                line=1,
                message=f"Failed to read modal file: {exc}",
            )
            all_violations.append(err_violation)
            modal_summaries.append(
                ModalAuditSummary(
                    file=rel_path,
                    uses_skeleton_import=False,
                    uses_skeleton_class=False,
                    uses_data_cursor=False,
                    skeleton_helper_calls=0,
                    violation_count=1,
                )
            )
            continue
        summary, violations = audit_modal_source(rel_path, raw_source)
        modal_summaries.append(summary)
        all_violations.extend(violations)

    skeleton_import_count = sum(1 for m in modal_summaries if m.uses_skeleton_import)
    skeleton_class_count = sum(1 for m in modal_summaries if m.uses_skeleton_class)
    skeleton_any_count = sum(
        1 for m in modal_summaries if m.uses_skeleton_import or m.uses_skeleton_class
    )
    data_cursor_count = sum(1 for m in modal_summaries if m.uses_data_cursor)
    skeleton_helper_call_count = sum(m.skeleton_helper_calls for m in modal_summaries)

    return AuditReport(
        repo_root=str(resolved_root),
        passed=len(all_violations) == 0,
        total_modals=len(modal_summaries),
        skeleton_import_count=skeleton_import_count,
        skeleton_class_count=skeleton_class_count,
        skeleton_any_count=skeleton_any_count,
        data_cursor_count=data_cursor_count,
        skeleton_helper_call_count=skeleton_helper_call_count,
        violation_count=len(all_violations),
        violations=all_violations,
        modals=modal_summaries,
    )


def format_human_report(report: AuditReport) -> str:
    """Format an ``AuditReport`` into a concise human-readable summary."""
    total = report.total_modals

    def _pct(count: int) -> str:
        return f"{(100.0 * count / total):.1f}%" if total > 0 else "0.0%"

    lines = [
        "HaloSight Modal Pro-UX & Accessibility Audit",
        f"  Repo root:                 {report.repo_root}",
        f"  Total *Modal.ts files:     {total}",
        f"  skeletonMarkup.ts imports: {report.skeleton_import_count} ({_pct(report.skeleton_import_count)})",
        f"  .cgs-skeleton-* classes:   {report.skeleton_class_count} ({_pct(report.skeleton_class_count)})",
        f"  Any skeleton adoption:     {report.skeleton_any_count} ({_pct(report.skeleton_any_count)})",
        f"  Semantic data-cursor=:     {report.data_cursor_count} ({_pct(report.data_cursor_count)})",
        f"  Skeleton helper calls:     {report.skeleton_helper_call_count}",
        f"  Violations:                {report.violation_count}",
        f"  Status:                    {'PASS' if report.passed else 'FAIL'}",
    ]
    if report.violations:
        lines.append("")
        lines.append("Violations:")
        for v in report.violations:
            lines.append(f"  - [{v.rule}] {v.file}:{v.line}: {v.message}")
            if v.snippet:
                lines.append(f"      {v.snippet}")
    return "\n".join(lines)


def _default_repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Audit ui/src/components/*Modal.ts for Pro-Studio UX coverage "
            "and accessibility invariants."
        )
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=_default_repo_root(),
        help="Path to the HaloSight repository root (default: auto-detected).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON report to stdout.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = parse_args(argv)
    try:
        report = audit_repository(args.repo_root)
    except (FileNotFoundError, OSError, RuntimeError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(format_human_report(report))

    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
