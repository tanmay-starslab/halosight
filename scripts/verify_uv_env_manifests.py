#!/usr/bin/env python3
"""uv Environment Lockfile & Toolkit Manifest Integrity Auditor for HaloSight.

Fast, stdlib-only Python 3.9+ CLI and library that validates the reproducibility,
supply-chain hygiene, and cross-file consistency of all bundled ``uv`` upstream
environment manifests and lockfiles in the repository:

  1. ``crates/cgs-server/src/envs.rs`` declarations:
     - ``BUNDLED`` environment groups (``cgm``, ``sed``, ``dyn``, ``jax``,
       ``ppxf``, ``radex``, ``cigale``) and ``PYTHON_VERSION``.
     - ``TOOLKIT_GROUPS`` toolkit-id/import-root to env-group routing table.
  2. ``toolkits/envs/<group>/{pyproject.toml,uv.lock}``:
     - Valid TOML syntax (uses ``tomllib`` on Python 3.11+ with a built-in
       stdlib fallback parser for Python 3.9/3.10).
     - Non-empty pinned packages with valid PEP 440 versions and PEP 508
       requirement syntax.
     - Matching ``requires-python`` between ``envs.rs``, ``pyproject.toml``,
       and ``uv.lock``.
     - Every direct dependency in ``pyproject.toml`` is present in ``uv.lock``.
     - Every ``[tool.halosight] selftest-imports`` root maps to its own group
       in ``TOOLKIT_GROUPS``.
     - Zero duplicate conflicting package definitions within the same
       environment group (universal ``uv`` resolution forks with distinct
       ``resolution-markers`` are permitted).
     - Zero insecure ``http://`` / ``git+http://`` URLs, unpinned git refs
       (must be full 40-hex commit SHAs), missing ``sha256:`` artifact hashes,
       local ``path``/``directory``/``editable`` sources, or leaked local
       filesystem paths (``/Users/``, ``/home/``, ``/root/``, ``C:\\Users\\``,
       ``file://``).
  3. ``toolkits/envs/uv-pins.txt``:
     - Valid semver ``uv`` release version and 64-hex SHA-256 checksums for
       platform archives with zero duplicate assets.
  4. ``toolkits/*/toolkit.toml`` lab manifests:
     - Declared ``env`` group exists in ``BUNDLED`` and ``[upstream].package``
       is present in that group's ``uv.lock``.

Usage:
  python3 scripts/verify_uv_env_manifests.py
  python3 scripts/verify_uv_env_manifests.py --json
  python3 scripts/verify_uv_env_manifests.py --repo-root /path/to/repo

Exits 0 when all checks pass, 1 on any violation.
"""

from __future__ import annotations

import argparse
import collections
import dataclasses
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from urllib.parse import urlsplit

try:
    import tomllib as _stdlib_tomllib  # type: ignore[import-not-found]
except ImportError:  # pragma: no cover - Python 3.9/3.10 fallback
    _stdlib_tomllib = None


# ---------------------------------------------------------------------------
# Regular expressions & constants
# ---------------------------------------------------------------------------

ENVS_RS_RELPATH = "crates/cgs-server/src/envs.rs"
LABS_API_RS_RELPATH = "crates/cgs-server/src/labs_api.rs"
TOOLKITS_ENVS_RELPATH = "toolkits/envs"
UV_PINS_RELPATH = "toolkits/envs/uv-pins.txt"
TOOLKITS_DIR_RELPATH = "toolkits"

# PEP 503 / PEP 508 distribution name
PKG_NAME_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$")

# PEP 440 valid version (Appendix B)
PEP440_VERSION_RE = re.compile(
    r"^v?(?:(?:(?P<epoch>[0-9]+)!)?(?P<release>[0-9]+(?:\.[0-9]+)*)"
    r"(?P<pre>[-_\.]?(?P<pre_l>alpha|a|beta|b|preview|pre|c|rc)[-_\.]?(?P<pre_n>[0-9]+)?)?"
    r"(?P<post>(?:-(?P<post_n1>[0-9]+))|(?:[-_\.]?(?P<post_l>post|rev|r)[-_\.]?(?P<post_n2>[0-9]+)?))?"
    r"(?P<dev>[-_\.]?(?P<dev_l>dev)[-_\.]?(?P<dev_n>[0-9]+)?)?)"
    r"(?:\+(?P<local>[a-z0-9]+(?:[-_\.][a-z0-9]+)*))?$",
    re.IGNORECASE,
)

# PEP 440 specifier clause (e.g. ">=1.2.3", "==3.12.*", "~=2.0", "!=1.0.*")
SPECIFIER_CLAUSE_RE = re.compile(
    r"^(===|==|!=|<=|>=|~=|<|>)\s*([A-Za-z0-9!._+\-*]+)$"
)

# PEP 508 requirement: name[extras] (specifiers | @ url) (; marker)?
PEP508_REQ_RE = re.compile(
    r"^(?P<name>[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)"
    r"(?:\s*\[\s*(?P<extras>[A-Za-z0-9._\-,\s]+)\s*\])?"
    r"(?P<rest>.*)$"
)

PEP508_MARKER_VARS: Set[str] = {
    "os_name",
    "sys_platform",
    "platform_machine",
    "platform_python_implementation",
    "platform_release",
    "platform_system",
    "platform_version",
    "python_version",
    "python_full_version",
    "implementation_name",
    "implementation_version",
    "extra",
}
_MARKER_TOKEN_RE = re.compile(
    r"""
    \s*(?:
        (?P<LPAREN>\()
      | (?P<RPAREN>\))
      | (?P<OP>===|==|!=|<=|>=|~=|<=|<|>|\bnot\s+in\b|\bin\b)
      | (?P<BOOL>\band\b|\bor\b)
      | (?P<STR>'[^']*'|"[^"]*")
      | (?P<IDENT>[A-Za-z_][A-Za-z0-9_]*)
      | (?P<BAD>\S)
    )
    """,
    re.VERBOSE,
)

PYTHON_MODULE_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$")
SHA256_HASH_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
HEX40_RE = re.compile(r"^[0-9a-f]{40}$")
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+$")
UV_PIN_LINE_RE = re.compile(r"^([0-9a-f]{64})  (uv-[A-Za-z0-9._\-]+)$")
SAFE_GROUP_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*\Z")
_SECRET_VALUE_RE = re.compile(
    r"(?i)\b(bearer\s+|(?:api[_-]?key|token|secret|password)\s*[:=]\s*['\"]?)"
    r"([A-Za-z0-9._+/=-]{8,})"
)
_KNOWN_TOKEN_RE = re.compile(
    r"\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{16,})\b"
)
_URL_USERINFO_RE = re.compile(r"([a-zA-Z][a-zA-Z0-9+.-]*://)([^/\s?#]+)@")

# Hygiene patterns
INSECURE_HTTP_RE = re.compile(r"(?:git\+)?http://", re.IGNORECASE)
LOCAL_PATH_PATTERNS: Tuple[Tuple[str, re.Pattern[str]], ...] = (
    ("macos_users_path", re.compile(r"(?<![A-Za-z0-9_])/Users/[A-Za-z0-9._-]+")),
    ("linux_home_path", re.compile(r"(?<![A-Za-z0-9_])/home/[A-Za-z0-9._-]+")),
    ("linux_root_path", re.compile(r"(?<![A-Za-z0-9_])/root/[A-Za-z0-9._-]+")),
    ("windows_users_path", re.compile(r"[A-Za-z]:\\Users\\[A-Za-z0-9._-]+", re.IGNORECASE)),
    ("file_url_scheme", re.compile(r"\bfile://", re.IGNORECASE)),
)

# Rust parser patterns for crates/cgs-server/src/envs.rs
RUST_BUNDLED_RE = re.compile(
    r"const\s+BUNDLED\b[^=]*=\s*bundled!\s*\((?P<body>[^)]*)\)\s*;",
    re.DOTALL,
)
RUST_PYTHON_VERSION_RE = re.compile(
    r'pub\s+const\s+PYTHON_VERSION\s*:\s*&str\s*=\s*"([^"]+)"\s*;'
)
RUST_MIN_HOST_PYTHON_RE = re.compile(
    r"pub\s+const\s+MIN_HOST_PYTHON\s*:\s*\(\s*u32\s*,\s*u32\s*\)\s*=\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*;"
)
RUST_TOOLKIT_GROUPS_RE = re.compile(
    r"const\s+TOOLKIT_GROUPS\b[^=]*=\s*&\[(?P<body>.*?)\]\s*;",
    re.DOTALL,
)
RUST_PAIR_RE = re.compile(r'\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*\)')
RUST_QUOTED_STR_RE = re.compile(r'"([^"]+)"')


# ---------------------------------------------------------------------------
# Pure-stdlib TOML parser (uses tomllib on 3.11+, stdlib fallback on 3.9/3.10)
# ---------------------------------------------------------------------------


class TomlParseError(ValueError):
    """Raised when a TOML document cannot be parsed."""


def _strip_toml_comment(line: str) -> str:
    """Strip an unquoted ``# ...`` comment from a TOML line."""
    in_double = False
    in_single = False
    escaped = False
    for idx, ch in enumerate(line):
        if escaped:
            escaped = False
            continue
        if in_double:
            if ch == "\\":
                escaped = True
            elif ch == '"':
                in_double = False
        elif in_single:
            if ch == "'":
                in_single = False
        else:
            if ch == '"':
                in_double = True
            elif ch == "'":
                in_single = True
            elif ch == "#":
                return line[:idx]
    return line


def _split_top_level(text: str, sep: str = ",") -> List[str]:
    """Split ``text`` by ``sep`` ignoring separators inside quotes/brackets/braces."""
    parts: List[str] = []
    buf: List[str] = []
    depth_sq = 0
    depth_cu = 0
    in_double = False
    in_single = False
    escaped = False
    for ch in text:
        if escaped:
            buf.append(ch)
            escaped = False
            continue
        if in_double:
            buf.append(ch)
            if ch == "\\":
                escaped = True
            elif ch == '"':
                in_double = False
            continue
        if in_single:
            buf.append(ch)
            if ch == "'":
                in_single = False
            continue
        if ch == '"':
            in_double = True
            buf.append(ch)
        elif ch == "'":
            in_single = True
            buf.append(ch)
        elif ch == "[":
            depth_sq += 1
            buf.append(ch)
        elif ch == "]":
            depth_sq -= 1
            buf.append(ch)
        elif ch == "{":
            depth_cu += 1
            buf.append(ch)
        elif ch == "}":
            depth_cu -= 1
            buf.append(ch)
        elif ch == sep and depth_sq == 0 and depth_cu == 0:
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
    if depth_sq != 0 or depth_cu != 0 or in_double or in_single:
        raise TomlParseError(f"Unbalanced delimiters in TOML expression: {text[:80]!r}")
    tail = "".join(buf)
    if tail or parts:
        parts.append(tail)
    return parts


def _parse_toml_value(raw: str) -> Any:
    """Parse a single TOML value (string, int, float, bool, array, inline table)."""
    s = raw.strip()
    if not s:
        raise TomlParseError("Empty TOML value")
    if s == "true":
        return True
    if s == "false":
        return False
    if s.startswith('"') and s.endswith('"') and len(s) >= 2:
        try:
            return json.loads(s)
        except json.JSONDecodeError as exc:
            raise TomlParseError(f"Invalid basic string {s!r}: {exc}") from exc
    if s.startswith("'") and s.endswith("'") and len(s) >= 2:
        return s[1:-1]
    if s.startswith("[") and s.endswith("]"):
        inner = s[1:-1].strip()
        if not inner:
            return []
        items: List[Any] = []
        for elem in _split_top_level(inner, ","):
            elem_s = elem.strip()
            if not elem_s:
                continue
            items.append(_parse_toml_value(elem_s))
        return items
    if s.startswith("{") and s.endswith("}"):
        inner = s[1:-1].strip()
        if not inner:
            return {}
        tbl: Dict[str, Any] = {}
        for pair in _split_top_level(inner, ","):
            pair_s = pair.strip()
            if not pair_s:
                continue
            eq_parts = _split_top_level(pair_s, "=")
            if len(eq_parts) < 2:
                raise TomlParseError(f"Invalid inline table entry: {pair_s!r}")
            k = eq_parts[0].strip().strip('"').strip("'")
            if k in tbl:
                raise TomlParseError(f"Duplicate inline table key: {k!r}")
            v_str = "=".join(eq_parts[1:]).strip()
            tbl[k] = _parse_toml_value(v_str)
        return tbl
    # Numeric (int or float, allowing underscores)
    cleaned = s.replace("_", "")
    if re.fullmatch(r"[+-]?\d+", cleaned):
        return int(cleaned)
    if re.fullmatch(r"[+-]?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?", cleaned):
        return float(cleaned)
    raise TomlParseError(f"Unsupported or invalid TOML value: {s!r}")


def _bracket_balance(text: str) -> int:
    """Return net open bracket/brace depth outside quoted strings."""
    depth = 0
    in_double = False
    in_single = False
    escaped = False
    for ch in text:
        if escaped:
            escaped = False
            continue
        if in_double:
            if ch == "\\":
                escaped = True
            elif ch == '"':
                in_double = False
            continue
        if in_single:
            if ch == "'":
                in_single = False
            continue
        if ch == '"':
            in_double = True
        elif ch == "'":
            in_single = True
        elif ch in "[{":
            depth += 1
        elif ch in "]}":
            depth -= 1
    return depth


def _parse_toml_fallback(text: str) -> Dict[str, Any]:
    """Minimal stdlib-only TOML parser for Python 3.9/3.10 compatibility."""
    root: Dict[str, Any] = {}
    current: Dict[str, Any] = root
    lines = text.splitlines()
    idx = 0
    n_lines = len(lines)

    def _navigate_table(parts: List[str], is_array: bool) -> Dict[str, Any]:
        node: Any = root
        for part in parts[:-1]:
            if part not in node:
                node[part] = {}
            nxt = node[part]
            if isinstance(nxt, list):
                if not nxt or not isinstance(nxt[-1], dict):
                    raise TomlParseError(f"Cannot navigate into array table {part!r}")
                node = nxt[-1]
            elif isinstance(nxt, dict):
                node = nxt
            else:
                raise TomlParseError(f"Key conflict on table path {'.'.join(parts)!r}")
        last = parts[-1]
        if is_array:
            if last not in node:
                node[last] = []
            if not isinstance(node[last], list):
                raise TomlParseError(f"Expected array-of-tables for {last!r}")
            new_tbl: Dict[str, Any] = {}
            node[last].append(new_tbl)
            return new_tbl
        if last not in node:
            node[last] = {}
        if not isinstance(node[last], dict):
            raise TomlParseError(f"Expected table for {last!r}")
        return node[last]

    while idx < n_lines:
        raw_line = _strip_toml_comment(lines[idx]).strip()
        idx += 1
        if not raw_line:
            continue
        if raw_line.startswith("[[") and raw_line.endswith("]]"):
            header = raw_line[2:-2].strip()
            parts = [p.strip().strip('"').strip("'") for p in header.split(".") if p.strip()]
            if not parts:
                raise TomlParseError(f"Empty array table header at line {idx}")
            current = _navigate_table(parts, is_array=True)
            continue
        if raw_line.startswith("[") and raw_line.endswith("]"):
            header = raw_line[1:-1].strip()
            parts = [p.strip().strip('"').strip("'") for p in header.split(".") if p.strip()]
            if not parts:
                raise TomlParseError(f"Empty table header at line {idx}")
            current = _navigate_table(parts, is_array=False)
            continue

        # Key = value (possibly spanning multiple lines for arrays/inline tables)
        eq_idx = raw_line.find("=")
        if eq_idx < 0:
            raise TomlParseError(f"Expected '=' at line {idx}: {raw_line!r}")
        key = raw_line[:eq_idx].strip().strip('"').strip("'")
        val_buf = raw_line[eq_idx + 1 :].strip()
        balance = _bracket_balance(val_buf)
        while balance > 0 and idx < n_lines:
            cont = _strip_toml_comment(lines[idx]).strip()
            idx += 1
            if cont:
                val_buf = val_buf + " " + cont
                balance = _bracket_balance(val_buf)
        if balance != 0:
            raise TomlParseError(f"Unclosed bracket/brace for key {key!r}")
        if not key:
            raise TomlParseError(f"Empty key at line {idx}")
        if key in current:
            raise TomlParseError(f"Duplicate TOML key {key!r} at line {idx}")
        current[key] = _parse_toml_value(val_buf)

    return root


def parse_toml(text: str) -> Dict[str, Any]:
    """Parse TOML text using stdlib ``tomllib`` when available, else fallback."""
    if _stdlib_tomllib is not None:
        try:
            data = _stdlib_tomllib.loads(text)
            if not isinstance(data, dict):
                raise TomlParseError("TOML root must be a table")
            return data
        except Exception as exc:
            raise TomlParseError(str(exc)) from exc
    try:
        return _parse_toml_fallback(text)
    except RecursionError as exc:
        raise TomlParseError(f"TOML nesting too deep: {exc}") from exc


def _is_within_root(path: Path, root: Path) -> bool:
    """Return True if ``path`` resolves inside ``root`` (prevents symlink traversal)."""
    try:
        return path.resolve().is_relative_to(root.resolve())
    except (OSError, RuntimeError, ValueError):
        return False


def _redact_secrets(text: str) -> str:
    """Redact common credential/token patterns and URL userinfo from diagnostic output."""
    redacted = _URL_USERINFO_RE.sub(r"\1<redacted>@", text)
    redacted = _SECRET_VALUE_RE.sub(lambda m: f"{m.group(1)}<redacted>", redacted)
    return _KNOWN_TOKEN_RE.sub("<redacted>", redacted)


def _validate_https_url(url: Any) -> Optional[str]:
    """Validate that ``url`` is a well-formed ``https://`` URL without embedded credentials.

    Returns an error message (never echoing raw credentials) or ``None`` if valid.
    """
    if not isinstance(url, str):
        return f"URL must be a string, got {type(url).__name__}"
    if not url or any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in url):
        return "URL must be non-empty without whitespace or control characters"
    try:
        parsed = urlsplit(url)
    except ValueError as exc:
        return f"malformed URL: {exc}"
    if parsed.scheme.lower() != "https":
        return f"URL scheme must be https://, got {_redact_secrets(url)}"
    if not parsed.hostname:
        return f"HTTPS URL is missing a hostname: {_redact_secrets(url)}"
    if parsed.username is not None or parsed.password is not None:
        return "HTTPS URL must not contain embedded credentials"
    return None


# ---------------------------------------------------------------------------
# Normalization & syntax validation helpers
# ---------------------------------------------------------------------------


def normalize_pkg_name(name: str) -> str:
    """PEP 503 package name normalization."""
    return re.sub(r"[-_.]+", "-", name.strip()).lower()


def is_valid_pep440_version(version: str) -> bool:
    """Return True if ``version`` is a valid PEP 440 version string."""
    return bool(version and PEP440_VERSION_RE.match(version.strip()))


def is_valid_pep508_marker(marker: str) -> bool:
    """Validate PEP 508 environment marker expression grammar."""
    tokens: List[Tuple[str, str]] = []
    for m in _MARKER_TOKEN_RE.finditer(marker):
        kind = m.lastgroup
        if kind is None or kind == "BAD":
            return False
        tokens.append((kind, m.group(kind)))
    if not tokens:
        return False

    pos = 0
    n = len(tokens)

    def _parse_expr() -> bool:
        nonlocal pos
        if not _parse_term():
            return False
        while pos < n and tokens[pos] == ("BOOL", "or"):
            pos += 1
            if not _parse_term():
                return False
        return True

    def _parse_term() -> bool:
        nonlocal pos
        if not _parse_item():
            return False
        while pos < n and tokens[pos] == ("BOOL", "and"):
            pos += 1
            if not _parse_item():
                return False
        return True

    def _is_marker_atom(tok: Tuple[str, str]) -> bool:
        return tok[0] == "STR" or (tok[0] == "IDENT" and tok[1] in PEP508_MARKER_VARS)

    def _parse_item() -> bool:
        nonlocal pos
        if pos >= n:
            return False
        if tokens[pos][0] == "LPAREN":
            pos += 1
            if not _parse_expr():
                return False
            if pos >= n or tokens[pos][0] != "RPAREN":
                return False
            pos += 1
            return True
        if pos + 2 >= n:
            return False
        lhs, op, rhs = tokens[pos], tokens[pos + 1], tokens[pos + 2]
        if not _is_marker_atom(lhs) or op[0] != "OP" or not _is_marker_atom(rhs):
            return False
        pos += 3
        return True

    return _parse_expr() and pos == n


def parse_pep508_requirement(req: str) -> Tuple[Optional[str], Optional[str], Optional[str], Optional[str]]:
    """Parse and validate a PEP 508 requirement string.

    Returns ``(normalized_name, direct_url, marker, error_message)``.
    If ``error_message`` is not None, the requirement is syntactically invalid.
    """
    raw = req.strip()
    if not raw:
        return None, None, None, "empty dependency string"

    # Split off optional environment marker on first ';'
    marker: Optional[str] = None
    if ";" in raw:
        req_part, marker_part = raw.split(";", 1)
        marker = marker_part.strip()
        if not marker:
            return None, None, None, f"empty environment marker in {req!r}"
        if not is_valid_pep508_marker(marker):
            return None, None, None, f"invalid environment marker {marker!r} in {req!r}"
    else:
        req_part = raw

    req_part = req_part.strip()
    match = PEP508_REQ_RE.match(req_part)
    if not match:
        return None, None, marker, f"invalid package name or requirement syntax: {req!r}"

    name = match.group("name")
    extras_raw = match.group("extras")
    if extras_raw is not None:
        extras = [e.strip() for e in extras_raw.split(",")]
        if not extras or any(not PKG_NAME_RE.match(e) for e in extras):
            return None, None, marker, f"invalid extras in requirement: {req!r}"

    rest = match.group("rest").strip()
    direct_url: Optional[str] = None
    if rest:
        if rest.startswith("@"):
            direct_url = rest[1:].strip()
            if not direct_url or any(ch.isspace() for ch in direct_url):
                return None, None, marker, f"invalid direct URL in requirement: {req!r}"
        else:
            # Version specifiers (optionally wrapped in parentheses)
            spec_str = rest
            if spec_str.startswith("(") and spec_str.endswith(")"):
                spec_str = spec_str[1:-1].strip()
            clauses = [c.strip() for c in spec_str.split(",") if c.strip()]
            if not clauses:
                return None, None, marker, f"empty version specifier in requirement: {req!r}"
            for clause in clauses:
                cm = SPECIFIER_CLAUSE_RE.match(clause)
                if not cm:
                    return None, None, marker, f"invalid version specifier {clause!r} in {req!r}"
                ver_token = cm.group(2)
                ver_check = ver_token[:-2] if ver_token.endswith(".*") else ver_token
                if not is_valid_pep440_version(ver_check):
                    return None, None, marker, f"invalid PEP 440 version {ver_token!r} in {req!r}"

    return normalize_pkg_name(name), direct_url, marker, None


def _scan_text_hygiene(
    text: str,
    source: str,
    violations: List["AuditViolation"],
) -> None:
    """Scan raw manifest/lockfile text for leaked local paths or insecure HTTP URLs."""
    for lineno, raw_line in enumerate(text.splitlines(), start=1):
        stripped = _strip_toml_comment(raw_line).strip()
        if not stripped:
            continue
        if INSECURE_HTTP_RE.search(stripped):
            violations.append(
                AuditViolation(
                    source=source,
                    code="INSECURE_HTTP_URL",
                    message=f"line {lineno}: insecure http:// or git+http:// URL found: {_redact_secrets(stripped)[:120]}",
                )
            )
        for kind, pat in LOCAL_PATH_PATTERNS:
            if pat.search(stripped):
                violations.append(
                    AuditViolation(
                        source=source,
                        code="HARDCODED_LOCAL_PATH",
                        message=f"line {lineno}: hardcoded local path ({kind}) leaked: {_redact_secrets(stripped)[:120]}",
                    )
                )


# ---------------------------------------------------------------------------
# Report dataclasses
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class AuditViolation:
    """Single integrity violation."""

    source: str
    code: str
    message: str

    def to_dict(self) -> Dict[str, str]:
        return {
            "source": self.source,
            "code": self.code,
            "message": self.message,
        }


@dataclasses.dataclass
class EnvGroupSummary:
    """Audit summary for one uv environment group."""

    group: str
    pyproject_path: str
    lock_path: str
    python_version: str = ""
    direct_deps_count: int = 0
    locked_packages_count: int = 0
    virtual_packages_count: int = 0
    git_packages_count: int = 0
    artifact_hashes_checked: int = 0
    selftest_imports_count: int = 0
    violations: List[AuditViolation] = dataclasses.field(default_factory=list)

    @property
    def ok(self) -> bool:
        return len(self.violations) == 0

    def add(self, source: str, code: str, message: str) -> None:
        self.violations.append(AuditViolation(source=source, code=code, message=message))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "group": self.group,
            "pyproject_path": self.pyproject_path,
            "lock_path": self.lock_path,
            "python_version": self.python_version,
            "ok": self.ok,
            "direct_deps_count": self.direct_deps_count,
            "locked_packages_count": self.locked_packages_count,
            "virtual_packages_count": self.virtual_packages_count,
            "git_packages_count": self.git_packages_count,
            "artifact_hashes_checked": self.artifact_hashes_checked,
            "selftest_imports_count": self.selftest_imports_count,
            "violation_count": len(self.violations),
            "violations": [v.to_dict() for v in self.violations],
        }


@dataclasses.dataclass
class AuditReport:
    """Aggregated audit report across the entire repository."""

    repo_root: str
    python_version: str
    declared_groups: List[str] = dataclasses.field(default_factory=list)
    discovered_groups: List[str] = dataclasses.field(default_factory=list)
    toolkit_group_mappings: int = 0
    lab_manifests_checked: int = 0
    uv_pins_version: str = ""
    uv_pins_platforms: int = 0
    groups: List[EnvGroupSummary] = dataclasses.field(default_factory=list)
    global_violations: List[AuditViolation] = dataclasses.field(default_factory=list)

    @property
    def total_locked_packages(self) -> int:
        return sum(g.locked_packages_count for g in self.groups)

    @property
    def total_direct_deps(self) -> int:
        return sum(g.direct_deps_count for g in self.groups)

    @property
    def total_artifact_hashes(self) -> int:
        return sum(g.artifact_hashes_checked for g in self.groups)

    @property
    def all_violations(self) -> List[AuditViolation]:
        out: List[AuditViolation] = list(self.global_violations)
        for g in self.groups:
            out.extend(g.violations)
        return out

    @property
    def ok(self) -> bool:
        return len(self.all_violations) == 0

    def to_dict(self) -> Dict[str, Any]:
        all_v = self.all_violations
        return {
            "repo_root": self.repo_root,
            "ok": self.ok,
            "python_version": self.python_version,
            "declared_groups": self.declared_groups,
            "discovered_groups": self.discovered_groups,
            "toolkit_group_mappings": self.toolkit_group_mappings,
            "lab_manifests_checked": self.lab_manifests_checked,
            "uv_pins_version": self.uv_pins_version,
            "uv_pins_platforms": self.uv_pins_platforms,
            "total_direct_deps": self.total_direct_deps,
            "total_locked_packages": self.total_locked_packages,
            "total_artifact_hashes": self.total_artifact_hashes,
            "violation_count": len(all_v),
            "global_violations": [v.to_dict() for v in self.global_violations],
            "groups": [g.to_dict() for g in self.groups],
        }


# ---------------------------------------------------------------------------
# Rust envs.rs parser
# ---------------------------------------------------------------------------


def parse_envs_rs(
    envs_rs_path: Path,
) -> Tuple[List[str], List[Tuple[str, str]], str, List[AuditViolation]]:
    """Parse ``BUNDLED``, ``TOOLKIT_GROUPS``, and ``PYTHON_VERSION`` from ``envs.rs``."""
    violations: List[AuditViolation] = []
    source = ENVS_RS_RELPATH
    if not envs_rs_path.is_file():
        violations.append(
            AuditViolation(
                source=source,
                code="MISSING_ENVS_RS",
                message=f"Required server environment registry not found: {envs_rs_path}",
            )
        )
        return [], [], "3.12", violations

    try:
        text = envs_rs_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        violations.append(
            AuditViolation(
                source=source,
                code="ENVS_RS_READ_ERROR",
                message=f"Failed to read envs.rs: {exc}",
            )
        )
        return [], [], "3.12", violations

    py_match = RUST_PYTHON_VERSION_RE.search(text)
    python_version = py_match.group(1) if py_match else "3.12"
    if not py_match:
        violations.append(
            AuditViolation(
                source=source,
                code="MISSING_PYTHON_VERSION",
                message="Could not find `pub const PYTHON_VERSION` in envs.rs",
            )
        )

    bundled_match = RUST_BUNDLED_RE.search(text)
    declared_groups: List[str] = []
    if not bundled_match:
        violations.append(
            AuditViolation(
                source=source,
                code="MISSING_BUNDLED_GROUPS",
                message="Could not find `const BUNDLED = bundled!(...)` in envs.rs",
            )
        )
    else:
        declared_groups = RUST_QUOTED_STR_RE.findall(bundled_match.group("body"))
        if not declared_groups:
            violations.append(
                AuditViolation(
                    source=source,
                    code="EMPTY_BUNDLED_GROUPS",
                    message="`BUNDLED` macro in envs.rs declares zero environment groups",
                )
            )
        seen_groups: Set[str] = set()
        for grp in declared_groups:
            if grp in seen_groups:
                violations.append(
                    AuditViolation(
                        source=source,
                        code="DUPLICATE_BUNDLED_GROUP",
                        message=f"Duplicate environment group {grp!r} in BUNDLED",
                    )
                )
            seen_groups.add(grp)

    tg_match = RUST_TOOLKIT_GROUPS_RE.search(text)
    toolkit_groups: List[Tuple[str, str]] = []
    if not tg_match:
        violations.append(
            AuditViolation(
                source=source,
                code="MISSING_TOOLKIT_GROUPS",
                message="Could not find `const TOOLKIT_GROUPS` in envs.rs",
            )
        )
    else:
        toolkit_groups = RUST_PAIR_RE.findall(tg_match.group("body"))
        if not toolkit_groups:
            violations.append(
                AuditViolation(
                    source=source,
                    code="EMPTY_TOOLKIT_GROUPS",
                    message="`TOOLKIT_GROUPS` in envs.rs is empty",
                )
            )

    return declared_groups, toolkit_groups, python_version, violations


# ---------------------------------------------------------------------------
# uv-pins.txt validator
# ---------------------------------------------------------------------------


def audit_uv_pins(uv_pins_path: Path) -> Tuple[str, int, List[AuditViolation]]:
    """Validate ``toolkits/envs/uv-pins.txt`` version and platform SHA-256 hashes."""
    violations: List[AuditViolation] = []
    source = UV_PINS_RELPATH
    if not uv_pins_path.is_file():
        violations.append(
            AuditViolation(
                source=source,
                code="MISSING_UV_PINS",
                message=f"Missing uv release pin file: {uv_pins_path}",
            )
        )
        return "", 0, violations

    try:
        text = uv_pins_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        violations.append(
            AuditViolation(
                source=source,
                code="UV_PINS_READ_ERROR",
                message=f"Failed to read uv-pins.txt: {exc}",
            )
        )
        return "", 0, violations
    _scan_text_hygiene(text, source, violations)

    non_empty = [
        (lineno, line.strip())
        for lineno, line in enumerate(text.splitlines(), start=1)
        if line.strip() and not line.strip().startswith("#")
    ]
    if not non_empty:
        violations.append(
            AuditViolation(
                source=source,
                code="EMPTY_UV_PINS",
                message="uv-pins.txt contains no version or platform hashes",
            )
        )
        return "", 0, violations

    ver_lineno, version = non_empty[0]
    if not SEMVER_RE.match(version):
        violations.append(
            AuditViolation(
                source=source,
                code="INVALID_UV_VERSION",
                message=f"line {ver_lineno}: invalid uv version {version!r} (expected X.Y.Z)",
            )
        )

    seen_assets: Set[str] = set()
    platforms = 0
    for lineno, line in non_empty[1:]:
        m = UV_PIN_LINE_RE.match(line)
        if not m:
            violations.append(
                AuditViolation(
                    source=source,
                    code="INVALID_UV_PIN_ENTRY",
                    message=f"line {lineno}: expected `<64-hex-sha256>  uv-<asset>`, got {line!r}",
                )
            )
            continue
        asset = m.group(2)
        if asset in seen_assets:
            violations.append(
                AuditViolation(
                    source=source,
                    code="DUPLICATE_UV_PIN_ASSET",
                    message=f"line {lineno}: duplicate uv asset {asset!r}",
                )
            )
        seen_assets.add(asset)
        platforms += 1

    if platforms == 0:
        violations.append(
            AuditViolation(
                source=source,
                code="NO_UV_PIN_HASHES",
                message="uv-pins.txt has a version but zero platform sha256 entries",
            )
        )

    return version, platforms, violations


# ---------------------------------------------------------------------------
# Single environment group auditor
# ---------------------------------------------------------------------------


EXACT_REQ_PY_RE = re.compile(r"^==\s*(\d+)\.(\d+)(?:\.\*)?$")
PY_MAJOR_MINOR_RE = re.compile(r"^(\d+)\.(\d+)(?:\.\d+)?$")


def _parse_python_major_minor(raw: str) -> Optional[Tuple[int, int]]:
    m = PY_MAJOR_MINOR_RE.match(raw.strip())
    if not m:
        return None
    return (int(m.group(1)), int(m.group(2)))


def _parse_exact_requires_python(raw: str) -> Optional[Tuple[int, int]]:
    m = EXACT_REQ_PY_RE.match(raw.strip())
    if not m:
        return None
    return (int(m.group(1)), int(m.group(2)))


def _specifier_allows_major_minor(spec: str, ver: Tuple[int, int]) -> bool:
    """Return True if all comma-separated PEP 440 major.minor clauses allow `ver`."""
    clauses = [c.strip() for c in spec.split(",") if c.strip()]
    if not clauses:
        return False
    for clause in clauses:
        m = SPECIFIER_CLAUSE_RE.match(clause)
        if not m:
            return False
        op, raw_v = m.group(1), m.group(2)
        wildcard = raw_v.endswith(".*")
        base_v = raw_v[:-2] if wildcard else raw_v
        target = _parse_python_major_minor(base_v)
        if target is None:
            return False
        if op in ("==", "==="):
            if ver != target:
                return False
        elif op == "!=":
            if ver == target:
                return False
        elif op == ">=":
            if ver < target:
                return False
        elif op == "<=":
            if ver > target:
                return False
        elif op == ">":
            if ver <= target:
                return False
        elif op == "<":
            if ver >= target:
                return False
        elif op == "~=":
            if ver[0] != target[0] or ver < target:
                return False
    return True


def _parse_min_host_python(envs_rs_path: Path) -> Tuple[int, int]:
    if not envs_rs_path.is_file():
        return (3, 10)
    try:
        text = envs_rs_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return (3, 10)
    m = RUST_MIN_HOST_PYTHON_RE.search(text)
    if not m:
        return (3, 10)
    return (int(m.group(1)), int(m.group(2)))


def audit_env_group(
    group: str,
    group_dir: Path,
    expected_python_version: str,
    toolkit_group_map: Dict[str, str],
    repo_root: Path,
    min_python: Tuple[int, int] = (3, 10),
) -> Tuple[EnvGroupSummary, Set[str]]:
    """Audit one environment group's ``pyproject.toml`` and ``uv.lock``.

    Returns ``(EnvGroupSummary, locked_normalized_package_names)``.
    """
    pyproject_path = group_dir / "pyproject.toml"
    lock_path = group_dir / "uv.lock"
    try:
        py_rel = str(pyproject_path.relative_to(repo_root))
    except ValueError:
        py_rel = str(pyproject_path)
    try:
        lock_rel = str(lock_path.relative_to(repo_root))
    except ValueError:
        lock_rel = str(lock_path)

    summary = EnvGroupSummary(
        group=group,
        pyproject_path=py_rel,
        lock_path=lock_rel,
    )
    if not SAFE_GROUP_NAME_RE.fullmatch(group):
        summary.add(py_rel, "INVALID_ENV_GROUP_NAME", f"Invalid environment group name {group!r}")
        return summary, set()
    if not _is_within_root(group_dir, repo_root):
        summary.add(py_rel, "PATH_TRAVERSAL", f"Environment group directory escapes repository root: {group!r}")
        return summary, set()
    expected_req_py = f"=={expected_python_version}.*"
    expected_proj_name = f"halosight-env-{group}"

    direct_deps: List[str] = []
    selftest_imports: List[str] = []
    pyproject_req_py: Optional[str] = None
    group_py_ver: str = expected_python_version

    # --- 1. Audit pyproject.toml ---
    if not _is_within_root(pyproject_path, repo_root):
        summary.add(py_rel, "PATH_TRAVERSAL", f"pyproject.toml escapes repository root for group {group!r}")
    elif not pyproject_path.is_file():
        summary.add(py_rel, "MISSING_PYPROJECT", f"Missing pyproject.toml for group {group!r}")
    else:
        py_text: Optional[str] = None
        try:
            py_text = pyproject_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            summary.add(py_rel, "READ_ERROR", f"Failed to read pyproject.toml: {exc}")

        if py_text is not None:
            _scan_text_hygiene(py_text, py_rel, summary.violations)
            py_data: Optional[Dict[str, Any]] = None
            try:
                py_data = parse_toml(py_text)
            except TomlParseError as exc:
                summary.add(py_rel, "INVALID_TOML", f"Failed to parse pyproject.toml: {exc}")
        else:
            py_data = None

        if py_data is not None:
            tool_hs = (py_data.get("tool") or {}).get("halosight") if isinstance(py_data.get("tool"), dict) else None
            override_py_tuple: Optional[Tuple[int, int]] = None
            if isinstance(tool_hs, dict):
                raw_override = tool_hs.get("python-version")
                if raw_override is None:
                    raw_override = tool_hs.get("python_version")
                if raw_override is not None:
                    if not isinstance(raw_override, str) or not raw_override.strip():
                        summary.add(
                            py_rel,
                            "INVALID_GROUP_PYTHON_VERSION",
                            f"[tool.halosight].python-version must be a non-empty string, got {raw_override!r}",
                        )
                    else:
                        parsed_override = _parse_python_major_minor(raw_override)
                        if parsed_override is None:
                            summary.add(
                                py_rel,
                                "INVALID_GROUP_PYTHON_VERSION",
                                f"[tool.halosight].python-version {raw_override!r} is not a valid X.Y version",
                            )
                        elif parsed_override < min_python:
                            summary.add(
                                py_rel,
                                "INVALID_GROUP_PYTHON_VERSION",
                                f"[tool.halosight].python-version {raw_override!r} is below minimum {min_python[0]}.{min_python[1]}",
                            )
                        else:
                            override_py_tuple = parsed_override
                            group_py_ver = f"{parsed_override[0]}.{parsed_override[1]}"

            proj = py_data.get("project")
            if not isinstance(proj, dict):
                summary.add(py_rel, "MISSING_PROJECT_TABLE", "[project] table missing in pyproject.toml")
            else:
                proj_name = proj.get("name")
                if proj_name != expected_proj_name:
                    summary.add(
                        py_rel,
                        "INVALID_PROJECT_NAME",
                        f"[project].name is {proj_name!r}, expected {expected_proj_name!r}",
                    )
                desc = proj.get("description")
                if not isinstance(desc, str) or not desc.strip():
                    summary.add(py_rel, "MISSING_DESCRIPTION", "[project].description must be non-empty")

                req_py = proj.get("requires-python")
                if not isinstance(req_py, str) or not req_py.strip():
                    summary.add(py_rel, "MISSING_REQUIRES_PYTHON", "[project].requires-python is missing")
                else:
                    pyproject_req_py = req_py.strip()
                    exact_ver = _parse_exact_requires_python(pyproject_req_py)
                    if exact_ver is not None:
                        if exact_ver < min_python:
                            summary.add(
                                py_rel,
                                "REQUIRES_PYTHON_MISMATCH",
                                f"[project].requires-python is {pyproject_req_py!r}, below minimum {min_python[0]}.{min_python[1]}",
                            )
                        else:
                            expected_req_py = pyproject_req_py
                            if override_py_tuple is None:
                                group_py_ver = f"{exact_ver[0]}.{exact_ver[1]}"
                            elif not _specifier_allows_major_minor(pyproject_req_py, override_py_tuple):
                                summary.add(
                                    py_rel,
                                    "GROUP_PYTHON_VERSION_CONFLICT",
                                    f"[tool.halosight].python-version ({group_py_ver!r}) does not satisfy [project].requires-python ({pyproject_req_py!r})",
                                )
                    elif override_py_tuple is not None and _specifier_allows_major_minor(
                        pyproject_req_py, override_py_tuple
                    ):
                        expected_req_py = pyproject_req_py
                    else:
                        summary.add(
                            py_rel,
                            "REQUIRES_PYTHON_MISMATCH",
                            f"[project].requires-python is {pyproject_req_py!r}, expected '==X.Y.*' (>= {min_python[0]}.{min_python[1]}) or compatible specifier with [tool.halosight].python-version",
                        )

                deps = proj.get("dependencies")
                if not isinstance(deps, list) or len(deps) == 0:
                    summary.add(
                        py_rel,
                        "EMPTY_DEPENDENCIES",
                        "[project].dependencies must be a non-empty list",
                    )
                else:
                    # Track (normalized_name -> list of markers) to detect duplicate conflicting deps
                    seen_dep_markers: Dict[str, List[Optional[str]]] = collections.defaultdict(list)
                    for raw_dep in deps:
                        if not isinstance(raw_dep, str):
                            summary.add(
                                py_rel,
                                "INVALID_DEPENDENCY_TYPE",
                                f"Dependency entry must be a string, got {type(raw_dep).__name__}",
                            )
                            continue
                        norm_name, direct_url, marker, err = parse_pep508_requirement(raw_dep)
                        if err is not None or norm_name is None:
                            summary.add(py_rel, "INVALID_REQUIREMENT_SYNTAX", err or f"invalid requirement {raw_dep!r}")
                            continue

                        direct_deps.append(norm_name)
                        prev_markers = seen_dep_markers[norm_name]
                        if prev_markers:
                            # Conflict if either current or any previous lacks a marker, or shares identical marker
                            if marker is None or any(m is None or m == marker for m in prev_markers):
                                summary.add(
                                    py_rel,
                                    "DUPLICATE_DEPENDENCY",
                                    f"Duplicate conflicting dependency {norm_name!r} in pyproject.toml",
                                )
                        prev_markers.append(marker)

                        if direct_url is not None:
                            safe_url = _redact_secrets(direct_url)
                            if direct_url.lower().startswith("git+"):
                                if direct_url.lower().startswith("git+http://"):
                                    summary.add(
                                        py_rel,
                                        "INSECURE_GIT_URL",
                                        f"Dependency {norm_name!r} uses insecure git+http:// URL: {safe_url}",
                                    )
                                elif not direct_url.lower().startswith("git+https://"):
                                    summary.add(
                                        py_rel,
                                        "NON_HTTPS_GIT_URL",
                                        f"Dependency {norm_name!r} must use git+https:// URL: {safe_url}",
                                    )
                                else:
                                    url_err = _validate_https_url(direct_url[4:])
                                    if url_err is not None:
                                        summary.add(
                                            py_rel,
                                            "NON_HTTPS_GIT_URL",
                                            f"Dependency {norm_name!r} git URL invalid: {url_err}",
                                        )
                                # Require full 40-hex commit SHA after '@'
                                url_no_frag = direct_url.split("#", 1)[0]
                                at_idx = url_no_frag.rfind("@")
                                rev = url_no_frag[at_idx + 1 :] if at_idx != -1 else ""
                                if not HEX40_RE.match(rev):
                                    summary.add(
                                        py_rel,
                                        "UNPINNED_GIT_DEPENDENCY",
                                        f"Git dependency {norm_name!r} is not pinned to a 40-char commit SHA: {safe_url}",
                                    )
                            elif direct_url.lower().startswith("http://"):
                                summary.add(
                                    py_rel,
                                    "INSECURE_DIRECT_URL",
                                    f"Dependency {norm_name!r} uses insecure http:// URL: {safe_url}",
                                )
                            elif direct_url.lower().startswith("file://"):
                                summary.add(
                                    py_rel,
                                    "LOCAL_FILE_DEPENDENCY",
                                    f"Dependency {norm_name!r} uses local file:// URL: {safe_url}",
                                )
                            else:
                                url_err = _validate_https_url(direct_url)
                                if url_err is not None:
                                    summary.add(
                                        py_rel,
                                        "NON_HTTPS_DIRECT_URL",
                                        f"Dependency {norm_name!r} direct URL invalid: {url_err}",
                                    )

                    summary.direct_deps_count = len(direct_deps)

            tool_hs = (py_data.get("tool") or {}).get("halosight") if isinstance(py_data.get("tool"), dict) else None
            if not isinstance(tool_hs, dict):
                summary.add(py_rel, "MISSING_HALOSIGHT_TOOL", "[tool.halosight] table missing in pyproject.toml")
            else:
                st = tool_hs.get("selftest-imports")
                if not isinstance(st, list) or len(st) == 0:
                    summary.add(
                        py_rel,
                        "EMPTY_SELFTEST_IMPORTS",
                        "[tool.halosight].selftest-imports must be a non-empty list",
                    )
                else:
                    for mod in st:
                        if not isinstance(mod, str) or not PYTHON_MODULE_RE.match(mod.strip()):
                            summary.add(
                                py_rel,
                                "INVALID_SELFTEST_IMPORT",
                                f"Invalid Python module name in selftest-imports: {mod!r}",
                            )
                            continue
                        selftest_imports.append(mod.strip())
                        if toolkit_group_map:
                            root_mod = mod.strip().split(".", 1)[0].lower()
                            mapped = toolkit_group_map.get(root_mod)
                            if mapped != group:
                                summary.add(
                                    py_rel,
                                    "SELFTEST_TOOLKIT_GROUP_MISMATCH",
                                    f"selftest-import {mod!r} (root {root_mod!r}) maps to {mapped!r} in TOOLKIT_GROUPS, expected {group!r}",
                                )
                    summary.selftest_imports_count = len(selftest_imports)

    summary.python_version = group_py_ver

    # --- 2. Audit uv.lock ---
    locked_names: Set[str] = set()
    if not _is_within_root(lock_path, repo_root):
        summary.add(lock_rel, "PATH_TRAVERSAL", f"uv.lock escapes repository root for group {group!r}")
        return summary, locked_names
    if not lock_path.is_file():
        summary.add(lock_rel, "MISSING_LOCKFILE", f"Missing uv.lock for group {group!r}")
        return summary, locked_names

    try:
        lock_text = lock_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        summary.add(lock_rel, "READ_ERROR", f"Failed to read uv.lock: {exc}")
        return summary, locked_names
    _scan_text_hygiene(lock_text, lock_rel, summary.violations)
    try:
        lock_data = parse_toml(lock_text)
    except TomlParseError as exc:
        summary.add(lock_rel, "INVALID_TOML", f"Failed to parse uv.lock: {exc}")
        return summary, locked_names

    lock_ver = lock_data.get("version")
    if not isinstance(lock_ver, int) or lock_ver < 1:
        summary.add(lock_rel, "INVALID_LOCK_VERSION", f"uv.lock `version` must be a positive int, got {lock_ver!r}")

    lock_req_py = lock_data.get("requires-python")
    if not isinstance(lock_req_py, str) or not lock_req_py.strip():
        summary.add(lock_rel, "MISSING_LOCK_REQUIRES_PYTHON", "uv.lock is missing `requires-python`")
    else:
        lock_req_py_s = lock_req_py.strip()
        if lock_req_py_s != expected_req_py:
            summary.add(
                lock_rel,
                "LOCK_REQUIRES_PYTHON_MISMATCH",
                f"uv.lock requires-python is {lock_req_py_s!r}, expected {expected_req_py!r}",
            )
        if pyproject_req_py is not None and lock_req_py_s != pyproject_req_py:
            summary.add(
                lock_rel,
                "LOCK_PYPROJECT_PYTHON_DRIFT",
                f"uv.lock requires-python ({lock_req_py_s!r}) differs from pyproject.toml ({pyproject_req_py!r})",
            )

    packages = lock_data.get("package")
    if not isinstance(packages, list) or len(packages) == 0:
        summary.add(lock_rel, "EMPTY_LOCKFILE", "uv.lock contains no [[package]] entries")
        return summary, locked_names

    # Group packages by normalized name to check duplicate conflicts
    by_norm_name: Dict[str, List[Dict[str, Any]]] = collections.defaultdict(list)
    found_virtual_root = False

    for idx, pkg in enumerate(packages):
        if not isinstance(pkg, dict):
            summary.add(lock_rel, "INVALID_PACKAGE_ENTRY", f"[[package]] #{idx} is not a table")
            continue

        raw_name = pkg.get("name")
        if not isinstance(raw_name, str) or not PKG_NAME_RE.match(raw_name.strip()):
            summary.add(lock_rel, "INVALID_PACKAGE_NAME", f"[[package]] #{idx} has invalid name {raw_name!r}")
            continue
        norm_name = normalize_pkg_name(raw_name)

        version = pkg.get("version")
        if not isinstance(version, str) or not is_valid_pep440_version(version):
            summary.add(
                lock_rel,
                "INVALID_PACKAGE_VERSION",
                f"Package {raw_name!r} has invalid PEP 440 version {version!r}",
            )

        src = pkg.get("source")
        if not isinstance(src, dict) or not src:
            summary.add(lock_rel, "MISSING_PACKAGE_SOURCE", f"Package {raw_name!r} is missing `source` table")
            src = {}

        # Forbid local path / editable / directory sources in production lockfiles
        for forbidden_key in ("path", "directory", "editable"):
            if forbidden_key in src:
                summary.add(
                    lock_rel,
                    "LOCAL_SOURCE_IN_LOCK",
                    f"Package {raw_name!r} uses local `{forbidden_key}` source: {src[forbidden_key]!r}",
                )

        if "virtual" in src:
            summary.virtual_packages_count += 1
            if norm_name == normalize_pkg_name(expected_proj_name):
                found_virtual_root = True
            by_norm_name[norm_name].append(pkg)
            continue

        summary.locked_packages_count += 1
        locked_names.add(norm_name)
        by_norm_name[norm_name].append(pkg)

        if "registry" in src:
            reg_err = _validate_https_url(src["registry"])
            if reg_err is not None:
                summary.add(
                    lock_rel,
                    "INSECURE_REGISTRY_URL",
                    f"Package {raw_name!r} registry URL invalid: {reg_err}",
                )
            sdist = pkg.get("sdist")
            wheels = pkg.get("wheels")
            artifacts: List[Tuple[str, Any]] = []
            if sdist is not None:
                artifacts.append(("sdist", sdist))
            if isinstance(wheels, list):
                for w_idx, w in enumerate(wheels):
                    artifacts.append((f"wheels[{w_idx}]", w))
            if not artifacts:
                summary.add(
                    lock_rel,
                    "MISSING_PACKAGE_ARTIFACTS",
                    f"Registry package {raw_name!r} ({version!r}) has neither sdist nor wheels",
                )
            for art_label, art in artifacts:
                if not isinstance(art, dict):
                    summary.add(
                        lock_rel,
                        "INVALID_ARTIFACT_ENTRY",
                        f"Package {raw_name!r} {art_label} is not a table",
                    )
                    continue
                art_err = _validate_https_url(art.get("url", ""))
                art_hash = str(art.get("hash", ""))
                if art_err is not None:
                    summary.add(
                        lock_rel,
                        "INSECURE_ARTIFACT_URL",
                        f"Package {raw_name!r} {art_label} URL invalid: {art_err}",
                    )
                if not SHA256_HASH_RE.match(art_hash):
                    summary.add(
                        lock_rel,
                        "MISSING_OR_INVALID_SHA256",
                        f"Package {raw_name!r} {art_label} has invalid/missing sha256 hash: {art_hash!r}",
                    )
                else:
                    summary.artifact_hashes_checked += 1

        if "git" in src:
            summary.git_packages_count += 1
            git_url = str(src["git"])
            git_err = _validate_https_url(src["git"])
            if git_err is not None:
                summary.add(
                    lock_rel,
                    "INSECURE_GIT_SOURCE",
                    f"Git package {raw_name!r} URL invalid: {git_err}",
                )
            frag = git_url.split("#", 1)[1] if "#" in git_url else ""
            if not HEX40_RE.match(frag):
                summary.add(
                    lock_rel,
                    "UNPINNED_GIT_LOCK_SOURCE",
                    f"Git package {raw_name!r} in uv.lock is not pinned to a 40-char commit SHA fragment: "
                    f"{_redact_secrets(git_url)!r}",
                )

        if "url" in src:
            url_err = _validate_https_url(src["url"])
            if url_err is not None:
                summary.add(
                    lock_rel,
                    "INSECURE_DIRECT_SOURCE",
                    f"Direct URL package {raw_name!r} URL invalid: {url_err}",
                )

    if summary.locked_packages_count == 0:
        summary.add(lock_rel, "NO_LOCKED_PACKAGES", "uv.lock contains zero non-virtual locked packages")

    if not found_virtual_root:
        summary.add(
            lock_rel,
            "MISSING_VIRTUAL_ROOT_PACKAGE",
            f"uv.lock is missing virtual root package {expected_proj_name!r}",
        )

    # Check duplicate conflicting package definitions
    for norm_name, entries in sorted(by_norm_name.items()):
        if len(entries) <= 1:
            continue
        seen_markers: Set[str] = set()
        for entry in entries:
            raw_markers = entry.get("resolution-markers")
            if not isinstance(raw_markers, list) or not raw_markers or not all(
                isinstance(m, str) and m.strip() for m in raw_markers
            ):
                summary.add(
                    lock_rel,
                    "DUPLICATE_PACKAGE_CONFLICT",
                    f"Duplicate package {norm_name!r} (version {entry.get('version')!r}) in uv.lock without resolution-markers",
                )
                continue
            entry_markers = [m.strip() for m in raw_markers]
            overlap = sorted(m for m in entry_markers if m in seen_markers)
            if overlap:
                summary.add(
                    lock_rel,
                    "DUPLICATE_PACKAGE_CONFLICT",
                    f"Duplicate package {norm_name!r} (version {entry.get('version')!r}) with overlapping resolution-markers {overlap}",
                )
            seen_markers.update(entry_markers)

    # Check every direct dependency in pyproject.toml is present in uv.lock
    for dep_name in direct_deps:
        if dep_name not in locked_names:
            summary.add(
                lock_rel,
                "DIRECT_DEP_MISSING_FROM_LOCK",
                f"Direct dependency {dep_name!r} from pyproject.toml is missing in uv.lock",
            )

    return summary, locked_names


# ---------------------------------------------------------------------------
# Lab manifests (toolkits/*/toolkit.toml) auditor
# ---------------------------------------------------------------------------


def _parse_lab_preflight_caveat_packages(labs_api_path: Path) -> Set[Tuple[str, str]]:
    """Return ``(toolkit_id, normalized_package)`` pairs with wheel caveats in ``labs_api.rs``."""
    if not labs_api_path.is_file():
        return set()
    try:
        text = labs_api_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return set()
    block_match = re.search(
        r"const\s+LAB_PREFLIGHT_CAVEATS\b[^=]*=\s*&\[(?P<body>.*?)\]\s*;",
        text,
        re.DOTALL,
    )
    if not block_match:
        return set()
    out: Set[Tuple[str, str]] = set()
    for entry in re.finditer(r"LabPreflightCaveat\s*\{(?P<fields>.*?)\}", block_match.group("body"), re.DOTALL):
        fields = entry.group("fields")
        tk_m = re.search(r'\btoolkit:\s*"([^"]+)"', fields)
        pkg_m = re.search(r'\bpackage:\s*"([^"]+)"', fields)
        no_whl_m = re.search(r"\bno_wheel_platforms:\s*&\[([^\]]*)\]", fields)
        if tk_m and pkg_m and no_whl_m and re.search(r'"[^"]+"', no_whl_m.group(1)):
            out.add((tk_m.group(1).strip(), normalize_pkg_name(pkg_m.group(1).strip())))
    return out


def audit_lab_manifests(
    repo_root: Path,
    declared_group_set: Set[str],
    locked_by_group: Dict[str, Set[str]],
) -> Tuple[int, List[AuditViolation]]:
    """Verify every ``toolkits/*/toolkit.toml`` references a valid env group and locked package."""
    violations: List[AuditViolation] = []
    toolkits_dir = repo_root / TOOLKITS_DIR_RELPATH
    if not toolkits_dir.is_dir():
        return 0, violations

    labs_api_path = repo_root / LABS_API_RS_RELPATH
    caveat_exempt = (
        _parse_lab_preflight_caveat_packages(labs_api_path)
        if _is_within_root(labs_api_path, repo_root)
        else set()
    )

    checked = 0
    for manifest_path in sorted(toolkits_dir.glob("*/toolkit.toml")):
        if manifest_path.parent.name in ("envs", "_runtime"):
            continue
        checked += 1
        try:
            rel = str(manifest_path.relative_to(repo_root))
        except ValueError:
            rel = str(manifest_path)

        if not _is_within_root(manifest_path, repo_root):
            violations.append(
                AuditViolation(
                    source=rel,
                    code="PATH_TRAVERSAL",
                    message=f"toolkit.toml resolves outside repository root: {rel}",
                )
            )
            continue

        try:
            text = manifest_path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            violations.append(
                AuditViolation(source=rel, code="READ_ERROR", message=f"Failed to read toolkit.toml: {exc}")
            )
            continue
        try:
            data = parse_toml(text)
        except TomlParseError as exc:
            violations.append(AuditViolation(source=rel, code="INVALID_TOML", message=f"Failed to parse toolkit.toml: {exc}"))
            continue

        env_group = data.get("env")
        if env_group is not None:
            if not isinstance(env_group, str) or env_group not in declared_group_set:
                violations.append(
                    AuditViolation(
                        source=rel,
                        code="UNKNOWN_LAB_ENV_GROUP",
                        message=f"toolkit.toml declares env={env_group!r}, which is not in BUNDLED groups {sorted(declared_group_set)}",
                    )
                )
                continue
            upstream = data.get("upstream")
            if isinstance(upstream, dict):
                pkg = upstream.get("package")
                if isinstance(pkg, str) and pkg.strip():
                    norm_pkg = normalize_pkg_name(pkg)
                    toolkit_id = str(data.get("id") or manifest_path.parent.name)
                    if (
                        env_group in locked_by_group
                        and norm_pkg not in locked_by_group[env_group]
                        and (toolkit_id, norm_pkg) not in caveat_exempt
                    ):
                        violations.append(
                            AuditViolation(
                                source=rel,
                                code="LAB_UPSTREAM_PKG_MISSING_FROM_LOCK",
                                message=f"toolkit.toml upstream.package {pkg!r} is not locked in env group {env_group!r}",
                            )
                        )

    return checked, violations


# ---------------------------------------------------------------------------
# Full repository audit entry point
# ---------------------------------------------------------------------------


def audit_repository(repo_root: Path) -> AuditReport:
    """Run the full uv environment manifest & lockfile integrity audit on ``repo_root``."""
    repo_root = repo_root.resolve()
    envs_rs_path = repo_root / ENVS_RS_RELPATH
    if not _is_within_root(envs_rs_path, repo_root):
        declared_groups, toolkit_groups, python_version = [], [], "3.12"
        envs_rs_violations = [
            AuditViolation(
                source=ENVS_RS_RELPATH,
                code="PATH_TRAVERSAL",
                message="envs.rs resolves outside repository root",
            )
        ]
    else:
        declared_groups, toolkit_groups, python_version, envs_rs_violations = parse_envs_rs(envs_rs_path)
    report = AuditReport(
        repo_root=str(repo_root),
        python_version=python_version,
        declared_groups=list(declared_groups),
        toolkit_group_mappings=len(toolkit_groups),
        global_violations=list(envs_rs_violations),
    )

    declared_set: Set[str] = set(declared_groups)

    # Validate TOOLKIT_GROUPS consistency
    toolkit_group_map: Dict[str, str] = {}
    for tk_key, tk_grp in toolkit_groups:
        if not tk_key or tk_key != tk_key.lower():
            report.global_violations.append(
                AuditViolation(
                    source=ENVS_RS_RELPATH,
                    code="NON_LOWERCASE_TOOLKIT_KEY",
                    message=f"TOOLKIT_GROUPS key {tk_key!r} must be non-empty lowercase",
                )
            )
        if tk_key in toolkit_group_map:
            report.global_violations.append(
                AuditViolation(
                    source=ENVS_RS_RELPATH,
                    code="DUPLICATE_TOOLKIT_GROUP_KEY",
                    message=f"Duplicate TOOLKIT_GROUPS key {tk_key!r} (mapped to {toolkit_group_map[tk_key]!r} and {tk_grp!r})",
                )
            )
        else:
            toolkit_group_map[tk_key] = tk_grp

        if declared_set and tk_grp not in declared_set:
            report.global_violations.append(
                AuditViolation(
                    source=ENVS_RS_RELPATH,
                    code="UNKNOWN_TOOLKIT_ENV_GROUP",
                    message=f"TOOLKIT_GROUPS maps {tk_key!r} to undeclared group {tk_grp!r}",
                )
            )

    # Discover directories under toolkits/envs/
    envs_dir = repo_root / TOOLKITS_ENVS_RELPATH
    discovered_groups: List[str] = []
    if not envs_dir.is_dir():
        report.global_violations.append(
            AuditViolation(
                source=TOOLKITS_ENVS_RELPATH,
                code="MISSING_ENVS_DIR",
                message=f"Managed environments directory not found: {envs_dir}",
            )
        )
    else:
        for child in sorted(envs_dir.iterdir()):
            if child.is_dir() and not child.name.startswith("."):
                discovered_groups.append(child.name)
    report.discovered_groups = discovered_groups

    discovered_set = set(discovered_groups)
    for orphan in sorted(discovered_set - declared_set):
        report.global_violations.append(
            AuditViolation(
                source=f"{TOOLKITS_ENVS_RELPATH}/{orphan}",
                code="UNDECLARED_ENV_DIR",
                message=f"Environment directory toolkits/envs/{orphan} is not declared in envs.rs BUNDLED",
            )
        )

    # Audit uv-pins.txt
    uv_pins_path = repo_root / UV_PINS_RELPATH
    if not _is_within_root(uv_pins_path, repo_root):
        uv_ver, uv_platforms = "", 0
        uv_pin_violations = [
            AuditViolation(
                source=UV_PINS_RELPATH,
                code="PATH_TRAVERSAL",
                message="uv-pins.txt resolves outside repository root",
            )
        ]
    else:
        uv_ver, uv_platforms, uv_pin_violations = audit_uv_pins(uv_pins_path)
    report.uv_pins_version = uv_ver
    report.uv_pins_platforms = uv_platforms
    report.global_violations.extend(uv_pin_violations)

    min_python = _parse_min_host_python(envs_rs_path) if _is_within_root(envs_rs_path, repo_root) else (3, 10)

    # Audit every declared group (preserving declared order)
    locked_by_group: Dict[str, Set[str]] = {}
    for group in declared_groups:
        grp_summary, locked_names = audit_env_group(
            group=group,
            group_dir=envs_dir / group,
            expected_python_version=python_version,
            toolkit_group_map=toolkit_group_map,
            repo_root=repo_root,
            min_python=min_python,
        )
        report.groups.append(grp_summary)
        locked_by_group[group] = locked_names

    # Audit lab manifests (toolkits/*/toolkit.toml)
    lab_count, lab_violations = audit_lab_manifests(repo_root, declared_set, locked_by_group)
    report.lab_manifests_checked = lab_count
    report.global_violations.extend(lab_violations)

    return report


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _format_text_report(report: AuditReport) -> str:
    lines: List[str] = []
    status = "PASS" if report.ok else "FAIL"
    lines.append(
        f"uv Environment Manifest & Lockfile Audit: {status} "
        f"({len(report.groups)} groups, {report.total_locked_packages} locked packages, "
        f"{report.total_direct_deps} direct deps, {report.toolkit_group_mappings} toolkit mappings, "
        f"{len(report.all_violations)} violations)"
    )
    for g in report.groups:
        g_status = "OK" if g.ok else f"FAIL ({len(g.violations)})"
        lines.append(
            f"  [{g_status}] {g.group:8s} direct={g.direct_deps_count:2d} "
            f"locked={g.locked_packages_count:3d} git={g.git_packages_count} "
            f"hashes={g.artifact_hashes_checked:4d} selftest={g.selftest_imports_count:2d}"
        )
    if report.all_violations:
        lines.append("Violations:")
        for v in report.all_violations:
            lines.append(f"  - [{v.code}] {v.source}: {v.message}")
    return "\n".join(lines)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify integrity, reproducibility, and hygiene of HaloSight uv environment manifests and lockfiles."
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Path to repository root (default: parent of scripts/).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON audit report to stdout.",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress output when the audit passes.",
    )
    args = parser.parse_args(argv)

    try:
        report = audit_repository(args.repo_root)
    except (OSError, RuntimeError, ValueError) as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    elif not args.quiet or not report.ok:
        print(_format_text_report(report))

    return 0 if report.ok else 1


if __name__ == "__main__":
    sys.exit(main())
