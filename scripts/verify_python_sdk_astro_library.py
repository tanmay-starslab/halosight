#!/usr/bin/env python3
"""Pure-stdlib static integrity auditor for the HaloSight Python SDK astrophysics library.

Audits every pure-Python astrophysics module in ``python/cgs_client/cgs_client/*.py``
(excluding ``__init__.py`` and core non-physics client/integration modules:
``client.py``, ``jupyter.py``, ``mcp.py``, and ``tools.py``).

Strict hard-fail invariants:
  1. ``syntax-error``:
     Every astrophysics module must decode as valid UTF-8 and parse cleanly with
     Python's ``ast`` module.
  2. ``missing-test-file``:
     Every astrophysics module ``<stem>.py`` must have a matching test suite at
     ``python/cgs_client/tests/test_<stem>.py``.
  3. ``missing-module-docstring``:
     Every astrophysics module must have a non-empty module-level docstring.
  4. ``third-party-import``:
     Every import statement (top-level or nested) must reference only the Python
     standard library or internal ``cgs_client`` modules (zero third-party runtime
     dependencies such as ``numpy``, ``scipy``, or ``astropy``).
  5. ``empty-module-stub``:
     Every astrophysics module must define at least one top-level public function
     or class (name not starting with ``_``).

Informational coverage metrics (reported without causing hard failures):
  * Modules declaring ``from __future__ import annotations``.
  * Modules declaring a top-level ``__all__`` export list.

All source files are parsed statically using only Python 3.9+ stdlib modules.

Usage:
  python3 scripts/verify_python_sdk_astro_library.py
  python3 scripts/verify_python_sdk_astro_library.py --json
  python3 scripts/verify_python_sdk_astro_library.py --repo-root /path/to/repo

Exit codes:
  0  All hard-fail invariants passed (0 violations).
  1  One or more hard-fail invariant violations were detected.
  2  Invalid CLI arguments or missing target directory.
"""

from __future__ import annotations

import argparse
import ast
import dataclasses
import json
import sys
from pathlib import Path
from typing import Any, Dict, FrozenSet, List, Optional, Sequence, Tuple

PACKAGE_REL = Path("python/cgs_client/cgs_client")
TESTS_REL = Path("python/cgs_client/tests")

# Core package and non-physics integration modules excluded from the pure-Python
# astrophysics library audit.
EXCLUDED_MODULES: FrozenSet[str] = frozenset(
    {
        "__init__.py",
        "client.py",
        "jupyter.py",
        "mcp.py",
        "tools.py",
    }
)

# Clean fallback set of Python 3.9 standard library top-level module names used
# when ``sys.stdlib_module_names`` (added in Python 3.10) is unavailable.
_PY39_STDLIB_FALLBACK: FrozenSet[str] = frozenset(
    {
        "__future__",
        "_thread",
        "abc",
        "aifc",
        "argparse",
        "array",
        "ast",
        "asynchat",
        "asyncio",
        "asyncore",
        "atexit",
        "audioop",
        "base64",
        "bdb",
        "binascii",
        "binhex",
        "bisect",
        "builtins",
        "bz2",
        "calendar",
        "cgi",
        "cgitb",
        "chunk",
        "cmath",
        "cmd",
        "code",
        "codecs",
        "codeop",
        "collections",
        "colorsys",
        "compileall",
        "concurrent",
        "configparser",
        "contextlib",
        "contextvars",
        "copy",
        "copyreg",
        "cProfile",
        "crypt",
        "csv",
        "ctypes",
        "curses",
        "dataclasses",
        "datetime",
        "dbm",
        "decimal",
        "difflib",
        "dis",
        "distutils",
        "doctest",
        "email",
        "encodings",
        "ensurepip",
        "enum",
        "errno",
        "faulthandler",
        "fcntl",
        "filecmp",
        "fileinput",
        "fnmatch",
        "formatter",
        "fractions",
        "ftplib",
        "functools",
        "gc",
        "getopt",
        "getpass",
        "gettext",
        "glob",
        "graphlib",
        "grp",
        "gzip",
        "hashlib",
        "heapq",
        "hmac",
        "html",
        "http",
        "imaplib",
        "imghdr",
        "imp",
        "importlib",
        "inspect",
        "io",
        "ipaddress",
        "itertools",
        "json",
        "keyword",
        "lib2to3",
        "linecache",
        "locale",
        "logging",
        "lzma",
        "mailbox",
        "mailcap",
        "marshal",
        "math",
        "mimetypes",
        "mmap",
        "modulefinder",
        "multiprocessing",
        "netrc",
        "nis",
        "nntplib",
        "numbers",
        "operator",
        "optparse",
        "os",
        "ossaudiodev",
        "parser",
        "pathlib",
        "pdb",
        "pickle",
        "pickletools",
        "pipes",
        "pkgutil",
        "platform",
        "plistlib",
        "poplib",
        "posix",
        "posixpath",
        "pprint",
        "profile",
        "pstats",
        "pty",
        "pwd",
        "py_compile",
        "pyclbr",
        "pydoc",
        "queue",
        "quopri",
        "random",
        "re",
        "readline",
        "reprlib",
        "resource",
        "rlcompleter",
        "runpy",
        "sched",
        "secrets",
        "select",
        "selectors",
        "shelve",
        "shlex",
        "shutil",
        "signal",
        "site",
        "smtpd",
        "smtplib",
        "sndhdr",
        "socket",
        "socketserver",
        "spwd",
        "sqlite3",
        "ssl",
        "stat",
        "statistics",
        "string",
        "stringprep",
        "struct",
        "subprocess",
        "sunau",
        "symbol",
        "symtable",
        "sys",
        "sysconfig",
        "syslog",
        "tabnanny",
        "tarfile",
        "telnetlib",
        "tempfile",
        "termios",
        "test",
        "textwrap",
        "threading",
        "time",
        "timeit",
        "tkinter",
        "token",
        "tokenize",
        "trace",
        "traceback",
        "tracemalloc",
        "tty",
        "turtle",
        "turtledemo",
        "types",
        "typing",
        "unicodedata",
        "unittest",
        "urllib",
        "uu",
        "uuid",
        "venv",
        "warnings",
        "wave",
        "weakref",
        "webbrowser",
        "wsgiref",
        "xdrlib",
        "xml",
        "xmlrpc",
        "zipapp",
        "zipfile",
        "zipimport",
        "zlib",
        "zoneinfo",
    }
)


def get_stdlib_module_names() -> FrozenSet[str]:
    """Return the set of top-level Python stdlib module names (Py 3.10+ or Py 3.9 fallback)."""
    names = getattr(sys, "stdlib_module_names", None)
    if names is not None:
        return frozenset(names)
    return _PY39_STDLIB_FALLBACK


@dataclasses.dataclass(frozen=True)
class Violation:
    """Single hard-fail integrity violation."""

    rule: str
    file: str
    line: int
    message: str
    snippet: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return dataclasses.asdict(self)


@dataclasses.dataclass(frozen=True)
class ModuleAuditSummary:
    """Per-module audit metadata and invariant flags."""

    file: str
    stem: str
    test_file: str
    has_test_file: bool
    has_docstring: bool
    has_future_annotations: bool
    has_all: bool
    public_symbol_count: int
    imports: List[str]
    violation_count: int

    def to_dict(self) -> Dict[str, Any]:
        return dataclasses.asdict(self)


@dataclasses.dataclass(frozen=True)
class AuditReport:
    """Aggregate integrity metrics and violations across the astrophysics library."""

    repo_root: str
    passed: bool
    module_count: int
    test_file_count: int
    public_symbol_count: int
    violation_count: int
    future_annotations_count: int
    explicit_all_count: int
    skipped_modules: List[str]
    violations: List[Violation]
    modules: List[ModuleAuditSummary]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "repo_root": self.repo_root,
            "passed": self.passed,
            "module_count": self.module_count,
            "test_file_count": self.test_file_count,
            "public_symbol_count": self.public_symbol_count,
            "violation_count": self.violation_count,
            "future_annotations_count": self.future_annotations_count,
            "explicit_all_count": self.explicit_all_count,
            "skipped_modules": list(self.skipped_modules),
            "violations": [v.to_dict() for v in self.violations],
            "modules": [m.to_dict() for m in self.modules],
        }


def _line_snippet(lines: Sequence[str], lineno: int) -> str:
    if 1 <= lineno <= len(lines):
        return lines[lineno - 1].strip()
    return ""


def _has_explicit_all(tree: ast.Module) -> bool:
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "__all__":
                    return True
        elif isinstance(node, ast.AnnAssign):
            if isinstance(node.target, ast.Name) and node.target.id == "__all__":
                return True
    return False


def _audit_module(
    module_path: Path,
    tests_dir: Path,
    repo_root: Path,
    stdlib_names: FrozenSet[str],
) -> Tuple[ModuleAuditSummary, List[Violation]]:
    rel_file = module_path.relative_to(repo_root).as_posix()
    stem = module_path.stem
    expected_test = tests_dir / f"test_{stem}.py"
    rel_test = expected_test.relative_to(repo_root).as_posix()
    has_test_file = expected_test.is_file()

    violations: List[Violation] = []
    if not has_test_file:
        violations.append(
            Violation(
                rule="missing-test-file",
                file=rel_file,
                line=1,
                message=f"Expected matching unit test file '{rel_test}' does not exist.",
            )
        )

    try:
        source = module_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        violations.append(
            Violation(
                rule="syntax-error",
                file=rel_file,
                line=1,
                message=f"Failed to read UTF-8 source: {exc}",
            )
        )
        summary = ModuleAuditSummary(
            file=rel_file,
            stem=stem,
            test_file=rel_test,
            has_test_file=has_test_file,
            has_docstring=False,
            has_future_annotations=False,
            has_all=False,
            public_symbol_count=0,
            imports=[],
            violation_count=len(violations),
        )
        return summary, violations

    source_lines = source.splitlines()
    try:
        tree = ast.parse(source, filename=rel_file)
    except SyntaxError as exc:
        lineno = exc.lineno or 1
        violations.append(
            Violation(
                rule="syntax-error",
                file=rel_file,
                line=lineno,
                message=f"Python syntax error: {exc.msg}",
                snippet=_line_snippet(source_lines, lineno),
            )
        )
        summary = ModuleAuditSummary(
            file=rel_file,
            stem=stem,
            test_file=rel_test,
            has_test_file=has_test_file,
            has_docstring=False,
            has_future_annotations=False,
            has_all=False,
            public_symbol_count=0,
            imports=[],
            violation_count=len(violations),
        )
        return summary, violations

    docstring = ast.get_docstring(tree)
    has_docstring = bool(docstring and docstring.strip())
    if not has_docstring:
        violations.append(
            Violation(
                rule="missing-module-docstring",
                file=rel_file,
                line=1,
                message="Pure-Python astrophysics module must define a non-empty module docstring.",
                snippet=_line_snippet(source_lines, 1),
            )
        )

    has_future_annotations = False
    has_all = _has_explicit_all(tree)
    top_level_imports: set[str] = set()

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top_pkg = alias.name.split(".", 1)[0]
                top_level_imports.add(top_pkg)
                if top_pkg not in stdlib_names and top_pkg != "cgs_client":
                    violations.append(
                        Violation(
                            rule="third-party-import",
                            file=rel_file,
                            line=node.lineno,
                            message=(
                                f"Disallowed non-stdlib import '{alias.name}' "
                                f"(only Python stdlib and 'cgs_client' are permitted)."
                            ),
                            snippet=_line_snippet(source_lines, node.lineno),
                        )
                    )
        elif isinstance(node, ast.ImportFrom):
            if node.module == "__future__" and any(a.name == "annotations" for a in node.names):
                has_future_annotations = True
            if node.level > 0:
                if node.level > 1:
                    rel_target = "." * node.level + (node.module or "")
                    violations.append(
                        Violation(
                            rule="third-party-import",
                            file=rel_file,
                            line=node.lineno,
                            message=(
                                f"Relative import '{rel_target}' escapes the 'cgs_client' package."
                            ),
                            snippet=_line_snippet(source_lines, node.lineno),
                        )
                    )
                else:
                    top_level_imports.add("cgs_client")
                continue

            if node.module:
                top_pkg = node.module.split(".", 1)[0]
                top_level_imports.add(top_pkg)
                if top_pkg not in stdlib_names and top_pkg != "cgs_client":
                    violations.append(
                        Violation(
                            rule="third-party-import",
                            file=rel_file,
                            line=node.lineno,
                            message=(
                                f"Disallowed non-stdlib import from '{node.module}' "
                                f"(only Python stdlib and 'cgs_client' are permitted)."
                            ),
                            snippet=_line_snippet(source_lines, node.lineno),
                        )
                    )

    public_symbols = [
        node.name
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
        and not node.name.startswith("_")
    ]
    if not public_symbols:
        violations.append(
            Violation(
                rule="empty-module-stub",
                file=rel_file,
                line=1,
                message=(
                    "Pure-Python astrophysics module must define at least one "
                    "top-level public function or class."
                ),
            )
        )

    summary = ModuleAuditSummary(
        file=rel_file,
        stem=stem,
        test_file=rel_test,
        has_test_file=has_test_file,
        has_docstring=has_docstring,
        has_future_annotations=has_future_annotations,
        has_all=has_all,
        public_symbol_count=len(public_symbols),
        imports=sorted(top_level_imports),
        violation_count=len(violations),
    )
    return summary, violations


def audit_repository(
    repo_root: Path,
    stdlib_names: Optional[FrozenSet[str]] = None,
) -> AuditReport:
    """Audit all pure-Python astrophysics modules under ``repo_root``."""
    resolved_root = repo_root.resolve()
    package_dir = resolved_root / PACKAGE_REL
    tests_dir = resolved_root / TESTS_REL

    if not package_dir.is_dir():
        raise FileNotFoundError(f"SDK package directory not found: {package_dir}")
    if not tests_dir.is_dir():
        raise FileNotFoundError(f"SDK tests directory not found: {tests_dir}")

    allowed_stdlib = stdlib_names if stdlib_names is not None else get_stdlib_module_names()

    all_py_files = sorted(package_dir.glob("*.py"))
    skipped_modules = [p.name for p in all_py_files if p.name in EXCLUDED_MODULES]
    astro_files = [p for p in all_py_files if p.name not in EXCLUDED_MODULES]

    module_summaries: List[ModuleAuditSummary] = []
    all_violations: List[Violation] = []

    for module_path in astro_files:
        summary, violations = _audit_module(
            module_path=module_path,
            tests_dir=tests_dir,
            repo_root=resolved_root,
            stdlib_names=allowed_stdlib,
        )
        module_summaries.append(summary)
        all_violations.extend(violations)

    test_file_count = sum(1 for m in module_summaries if m.has_test_file)
    public_symbol_count = sum(m.public_symbol_count for m in module_summaries)
    future_annotations_count = sum(1 for m in module_summaries if m.has_future_annotations)
    explicit_all_count = sum(1 for m in module_summaries if m.has_all)

    return AuditReport(
        repo_root=str(resolved_root),
        passed=len(all_violations) == 0,
        module_count=len(module_summaries),
        test_file_count=test_file_count,
        public_symbol_count=public_symbol_count,
        violation_count=len(all_violations),
        future_annotations_count=future_annotations_count,
        explicit_all_count=explicit_all_count,
        skipped_modules=skipped_modules,
        violations=all_violations,
        modules=module_summaries,
    )


def format_human_report(report: AuditReport) -> str:
    """Format an ``AuditReport`` into a concise human-readable summary."""
    total = report.module_count

    def _pct(count: int) -> str:
        return f"{(100.0 * count / total):.1f}%" if total > 0 else "0.0%"

    lines = [
        "HaloSight Python SDK Astrophysics Library Integrity Audit",
        f"  Repo root:                 {report.repo_root}",
        f"  Astro modules audited:     {total}",
        f"  Matching test files:       {report.test_file_count} ({_pct(report.test_file_count)})",
        f"  Public symbols (fn/cls):   {report.public_symbol_count}",
        f"  __future__.annotations:    {report.future_annotations_count} ({_pct(report.future_annotations_count)})",
        f"  Explicit __all__:          {report.explicit_all_count} ({_pct(report.explicit_all_count)})",
        f"  Skipped core modules:      {len(report.skipped_modules)}",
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
            "Audit python/cgs_client/cgs_client/*.py pure-Python astrophysics "
            "modules for test parity, docstrings, stdlib-only imports, and public API."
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
    except FileNotFoundError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(format_human_report(report))

    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
