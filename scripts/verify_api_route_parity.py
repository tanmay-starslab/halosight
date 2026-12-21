#!/usr/bin/env python3
"""Pure-stdlib REST API route & client parity auditor for HaloSight.

Verifies that every static `/api/*` route referenced by:
  * TypeScript UI client (`ui/src/api/coreClient.ts`)
  * Python SDK client (`python/cgs_client/cgs_client/client.py`)

is genuinely mounted in the Rust Axum server (`crates/cgs-server/src/**/*.rs`),
handling both direct `.route("/api/...", ...)` calls, nested `.nest(...)` /
`.nest_service(...)` routers, and path parameters (`{id}`, `:id`, `{*path}`,
`*path`).

All source files are parsed statically using only Python 3.9+ stdlib modules
without importing or executing target modules.

Usage:
  python3 scripts/verify_api_route_parity.py
  python3 scripts/verify_api_route_parity.py --json
  python3 scripts/verify_api_route_parity.py --repo-root /path/to/repo

Exit codes:
  0  All static client API calls match a mounted server route (0 violations).
  1  One or more phantom/dead/typo client API routes were detected.
  2  Invalid CLI arguments or missing/unparseable source files.
"""

from __future__ import annotations

import argparse
import ast
import dataclasses
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

SERVER_SRC_REL = Path("crates/cgs-server/src")
UI_CLIENT_REL = Path("ui/src/api/coreClient.ts")
PY_CLIENT_REL = Path("python/cgs_client/cgs_client/client.py")

PARAM_TOKEN = "{param}"
WILDCARD_TOKEN = "{*wildcard}"


@dataclasses.dataclass(frozen=True)
class ServerRoute:
    """A mounted `/api/...` route extracted from `crates/cgs-server/src/`."""

    path: str
    normalized_path: str
    file: str
    line: int


@dataclasses.dataclass(frozen=True)
class ClientCall:
    """A static `/api/...` call extracted from a client file."""

    client: str
    raw_path: str
    normalized_path: str
    file: str
    line: int


@dataclasses.dataclass(frozen=True)
class ParityViolation:
    """A client API call that does not match any mounted server route."""

    client: str
    raw_path: str
    normalized_path: str
    file: str
    line: int
    reason: str


@dataclasses.dataclass(frozen=True)
class AuditReport:
    """Complete REST API route parity audit report."""

    repo_root: str
    server_routes: Tuple[ServerRoute, ...]
    ui_calls: Tuple[ClientCall, ...]
    python_calls: Tuple[ClientCall, ...]
    violations: Tuple[ParityViolation, ...]

    @property
    def ok(self) -> bool:
        return len(self.violations) == 0

    def to_dict(self) -> Dict[str, Any]:
        unique_server = sorted({r.normalized_path for r in self.server_routes})
        unique_ui = sorted({c.normalized_path for c in self.ui_calls})
        unique_py = sorted({c.normalized_path for c in self.python_calls})
        return {
            "ok": self.ok,
            "repo_root": self.repo_root,
            "summary": {
                "server_route_declarations": len(self.server_routes),
                "server_routes_unique": len(unique_server),
                "ui_client_calls": len(self.ui_calls),
                "ui_client_routes_unique": len(unique_ui),
                "python_sdk_calls": len(self.python_calls),
                "python_sdk_routes_unique": len(unique_py),
                "violations": len(self.violations),
            },
            "violations": [dataclasses.asdict(v) for v in self.violations],
        }


# ---------------------------------------------------------------------------
# Path normalization & route matching
# ---------------------------------------------------------------------------


def _join_route_paths(prefix: str, subpath: str) -> str:
    """Join a `.nest(prefix, ...)` prefix with an inner `.route(subpath, ...)` path."""
    p = prefix.strip()
    s = subpath.strip()
    if not p or p == "/":
        return s if s.startswith("/") else f"/{s}"
    if not s or s == "/":
        return p
    return f"{p.rstrip('/')}/{s.lstrip('/')}"


def normalize_route_path(raw_path: str) -> str:
    """Normalize an API route path to canonical segment form.

    * Strips query strings (`?...`) and fragments (`#...`).
    * Normalizes Axum 0.8 `{id}` and Axum 0.7 `:id` parameters to `{param}`.
    * Normalizes Axum 0.8 `{*path}` and Axum 0.7 `*path` wildcards to `{*wildcard}`.
    """
    path = raw_path.strip()
    # Strip query string and fragment
    for sep in ("?", "#"):
        if sep in path:
            path = path.split(sep, 1)[0]

    # If a full URL or prefix precedes `/api/`, slice from `/api/`
    api_idx = path.find("/api/")
    if api_idx > 0:
        path = path[api_idx:]
    elif path.endswith("/api"):
        path = "/api"

    segments = [seg for seg in path.split("/") if seg]
    norm_segments: List[str] = []
    for seg in segments:
        if (seg.startswith("{*") and seg.endswith("}")) or (
            seg.startswith("*") and len(seg) > 1
        ):
            norm_segments.append(WILDCARD_TOKEN)
        elif (seg.startswith("{") and seg.endswith("}")) or (
            seg.startswith(":") and len(seg) > 1
        ):
            norm_segments.append(PARAM_TOKEN)
        else:
            norm_segments.append(seg)
    return "/" + "/".join(norm_segments)


def route_matches(client_norm: str, server_norm: str) -> bool:
    """Return True if a normalized client call path matches a normalized server route."""
    c_segs = [s for s in client_norm.split("/") if s]
    s_segs = [s for s in server_norm.split("/") if s]

    i = 0
    while i < len(c_segs) and i < len(s_segs):
        c_seg = c_segs[i]
        s_seg = s_segs[i]
        if s_seg == WILDCARD_TOKEN:
            # Wildcard on server matches one or more remaining client segments.
            return True
        if c_seg == WILDCARD_TOKEN:
            return True
        if c_seg == s_seg or s_seg == PARAM_TOKEN or c_seg == PARAM_TOKEN:
            i += 1
            continue
        return False

    return i == len(c_segs) and i == len(s_segs)


# ---------------------------------------------------------------------------
# Rust server route extraction (crates/cgs-server/src/**/*.rs)
# ---------------------------------------------------------------------------


_RUST_CHAR_LITERAL_RE = re.compile(
    r"'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^'\\\n])'"
)
_RUST_CFG_TEST_RE = re.compile(r"#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]")


def _skip_rust_string_or_comment(code: str, idx: int) -> Optional[int]:
    """If `code[idx]` starts a Rust comment, string, or char literal, return end index."""
    n = len(code)
    ch = code[idx]
    nxt = code[idx : idx + 2]

    # Line comment
    if nxt == "//":
        nl = code.find("\n", idx + 2)
        return n if nl == -1 else nl + 1

    # Nested block comment
    if nxt == "/*":
        depth = 1
        j = idx + 2
        while j < n and depth > 0:
            two = code[j : j + 2]
            if two == "/*":
                depth += 1
                j += 2
            elif two == "*/":
                depth -= 1
                j += 2
            else:
                j += 1
        return j

    # Character literal (e.g. `'"'`, `'{'`, `'\''`, `'\u{1F600}'`), not lifetimes like `'a`
    if ch == "'":
        char_m = _RUST_CHAR_LITERAL_RE.match(code, idx)
        if char_m is not None:
            return char_m.end()

    # Raw string literal: r"...", r#"..."#, br#"..."#
    if ch == "r" or (ch == "b" and idx + 1 < n and code[idx + 1] == "r"):
        j = idx + (2 if ch == "b" else 1)
        hashes = 0
        while j < n and code[j] == "#":
            hashes += 1
            j += 1
        if j < n and code[j] == '"':
            j += 1
            end_delim = '"' + ("#" * hashes)
            end_pos = code.find(end_delim, j)
            return n if end_pos == -1 else end_pos + len(end_delim)

    # Normal string literal
    if ch == '"':
        j = idx + 1
        while j < n:
            if code[j] == "\\":
                j += 2
                continue
            if code[j] == '"':
                return j + 1
            j += 1
        return n

    return None


def strip_rust_cfg_test_items(code: str) -> str:
    """Blank out `#[cfg(test)]` items while preserving newlines for accurate line numbers."""
    n = len(code)
    out: List[str] = []
    i = 0
    while i < n:
        skipped = _skip_rust_string_or_comment(code, i)
        if skipped is not None:
            out.append(code[i:skipped])
            i = skipped
            continue

        cfg_m = _RUST_CFG_TEST_RE.match(code, i)
        if cfg_m is not None:
            start = i
            j = cfg_m.end()
            depth = 0
            found_brace = False
            while j < n:
                sub_skip = _skip_rust_string_or_comment(code, j)
                if sub_skip is not None:
                    j = sub_skip
                    continue
                c = code[j]
                if c == "{":
                    depth += 1
                    found_brace = True
                    j += 1
                    continue
                if c == "}":
                    depth -= 1
                    j += 1
                    if found_brace and depth == 0:
                        break
                    continue
                if c in (";", ",") and not found_brace:
                    j += 1
                    break
                j += 1
            # Replace removed item with equivalent number of newlines
            out.append("\n" * code[start:j].count("\n"))
            i = j
            continue

        out.append(code[i])
        i += 1
    return "".join(out)


def strip_rust_comments(code: str) -> str:
    """Strip Rust `//` and `/* ... */` comments while preserving string literals and newlines."""
    n = len(code)
    out: List[str] = []
    i = 0
    while i < n:
        nxt = code[i : i + 2]
        if nxt == "//":
            nl = code.find("\n", i + 2)
            if nl == -1:
                break
            out.append("\n")
            i = nl + 1
            continue
        if nxt == "/*":
            depth = 1
            j = i + 2
            while j < n and depth > 0:
                two = code[j : j + 2]
                if two == "/*":
                    depth += 1
                    j += 2
                elif two == "*/":
                    depth -= 1
                    j += 2
                else:
                    j += 1
            out.append("\n" * code[i:j].count("\n"))
            i = j
            continue
        # Preserve string literals verbatim
        if code[i] == '"' or code[i] == "r" or (code[i] == "b" and i + 1 < n and code[i + 1] == "r"):
            skipped = _skip_rust_string_or_comment(code, i)
            if skipped is not None:
                out.append(code[i:skipped])
                i = skipped
                continue
        out.append(code[i])
        i += 1
    return "".join(out)


@dataclasses.dataclass(frozen=True)
class _RustRouterFn:
    """A parsed `fn ... -> ...Router... { ... }` definition in `crates/cgs-server/src/`."""

    key: str
    module: str
    name: str
    rel_file: str
    body: str
    body_base_line: int


@dataclasses.dataclass(frozen=True)
class _LocalLetBinding:
    """A `let <name> = <expr>;` binding inside a Rust function body."""

    name: str
    expr: str
    expr_base_line: int
    start: int
    end: int


def _find_matching_delimiter(code: str, open_idx: int, open_ch: str, close_ch: str) -> int:
    """Find the index of the closing delimiter matching `code[open_idx] == open_ch`."""
    n = len(code)
    depth = 0
    j = open_idx
    while j < n:
        skipped = _skip_rust_string_or_comment(code, j)
        if skipped is not None:
            j = skipped
            continue
        ch = code[j]
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return j
        j += 1
    return n - 1


def _find_matching_paren(code: str, open_paren_idx: int) -> int:
    """Find the index of the closing `)` matching `code[open_paren_idx] == '('`."""
    return _find_matching_delimiter(code, open_paren_idx, "(", ")")


def _find_statement_end(code: str, start_idx: int) -> int:
    """Find the terminating `;` of a Rust statement at delimiter depth 0."""
    n = len(code)
    depth_paren = 0
    depth_brace = 0
    depth_bracket = 0
    j = start_idx
    while j < n:
        skipped = _skip_rust_string_or_comment(code, j)
        if skipped is not None:
            j = skipped
            continue
        ch = code[j]
        if ch == "(":
            depth_paren += 1
        elif ch == ")":
            depth_paren = max(0, depth_paren - 1)
        elif ch == "{":
            depth_brace += 1
        elif ch == "}":
            depth_brace = max(0, depth_brace - 1)
        elif ch == "[":
            depth_bracket += 1
        elif ch == "]":
            depth_bracket = max(0, depth_bracket - 1)
        elif ch == ";" and depth_paren == 0 and depth_brace == 0 and depth_bracket == 0:
            return j
        j += 1
    return -1


def _collect_local_let_bindings(body: str, body_base_line: int) -> Dict[str, _LocalLetBinding]:
    """Collect `let <name> = <expr>;` bindings that construct or transform a Router."""
    bindings: Dict[str, _LocalLetBinding] = {}
    let_re = re.compile(r"\blet\s+(?:mut\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=;]+)?=\s*")
    for m in let_re.finditer(body):
        name = m.group(1)
        semi = _find_statement_end(body, m.end())
        if semi == -1:
            continue
        expr = body[m.end() : semi]
        if ".route" not in expr and ".nest" not in expr and ".merge" not in expr:
            continue
        expr_base_line = body_base_line + body[: m.end()].count("\n")
        bindings[name] = _LocalLetBinding(
            name=name,
            expr=expr,
            expr_base_line=expr_base_line,
            start=m.start(),
            end=semi + 1,
        )
    return bindings


def _parse_router_functions(
    clean_code: str,
    module_name: str,
    rel_file: str,
) -> List[_RustRouterFn]:
    """Extract all `fn name(...) -> ...Router... { ... }` definitions from cleaned Rust source."""
    fns: List[_RustRouterFn] = []
    fn_re = re.compile(
        r"\bfn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*->[^{;]*Router[^{;]*\{"
    )
    for m in fn_re.finditer(clean_code):
        name = m.group(1)
        brace_start = m.end() - 1
        brace_end = _find_matching_delimiter(clean_code, brace_start, "{", "}")
        body = clean_code[brace_start + 1 : brace_end]
        body_base_line = 1 + clean_code[: brace_start + 1].count("\n")
        fns.append(
            _RustRouterFn(
                key=f"{module_name}::{name}",
                module=module_name,
                name=name,
                rel_file=rel_file,
                body=body,
                body_base_line=body_base_line,
            )
        )
    return fns


def _resolve_router_fn(
    call_target: str,
    current_module: str,
    fn_index: Dict[str, _RustRouterFn],
    fn_by_name: Dict[str, List[_RustRouterFn]],
) -> Optional[_RustRouterFn]:
    """Resolve a Rust function call expression (`foo` or `mod::foo`) to a `_RustRouterFn`."""
    cleaned = call_target.strip()
    for prefix in ("crate::", "self::", "super::"):
        if cleaned.startswith(prefix):
            cleaned = cleaned[len(prefix) :]
    if "::" in cleaned:
        parts = cleaned.split("::")
        key = f"{parts[-2]}::{parts[-1]}"
        return fn_index.get(key)
    same_mod = fn_index.get(f"{current_module}::{cleaned}")
    if same_mod is not None:
        return same_mod
    candidates = fn_by_name.get(cleaned, [])
    if len(candidates) == 1:
        return candidates[0]
    return None


def _extract_routes_from_rust_expr(
    code: str,
    prefix: str,
    base_line: int,
    rel_file: str,
    current_module: str,
    local_lets: Dict[str, _LocalLetBinding],
    fn_index: Dict[str, _RustRouterFn],
    fn_by_name: Dict[str, List[_RustRouterFn]],
    visiting: Set[str],
    consumed_lets: Set[str],
) -> List[Tuple[str, str, int]]:
    """Extract `(full_path, rel_file, line)` tuples from a Rust expression, preserving `.nest(...)`."""
    results: List[Tuple[str, str, int]] = []
    call_re = re.compile(r"\.(route|nest|nest_service|merge)\s*\(")
    helper_arg_re = re.compile(
        r"^([A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)*)\s*(?:\([\s\S]*\))?$"
    )

    pos = 0
    n = len(code)
    while pos < n:
        m = call_re.search(code, pos)
        if not m:
            break
        kind = m.group(1)
        open_idx = m.end() - 1
        close_idx = _find_matching_paren(code, open_idx)
        args_text = code[open_idx + 1 : close_idx]
        call_line = base_line + code[: m.start()].count("\n")

        if kind == "merge":
            merge_arg = args_text.strip().rstrip(",").strip()
            inline_merged = _extract_routes_from_rust_expr(
                merge_arg,
                prefix=prefix,
                base_line=call_line,
                rel_file=rel_file,
                current_module=current_module,
                local_lets=local_lets,
                fn_index=fn_index,
                fn_by_name=fn_by_name,
                visiting=visiting,
                consumed_lets=consumed_lets,
            )
            if inline_merged:
                results.extend(inline_merged)
            else:
                hm = helper_arg_re.match(merge_arg)
                if hm:
                    target = hm.group(1)
                    if target in local_lets and target not in consumed_lets:
                        consumed_lets.add(target)
                        binding = local_lets[target]
                        results.extend(
                            _extract_routes_from_rust_expr(
                                binding.expr,
                                prefix=prefix,
                                base_line=binding.expr_base_line,
                                rel_file=rel_file,
                                current_module=current_module,
                                local_lets=local_lets,
                                fn_index=fn_index,
                                fn_by_name=fn_by_name,
                                visiting=visiting,
                                consumed_lets=consumed_lets,
                            )
                        )
                    else:
                        fn_def = _resolve_router_fn(target, current_module, fn_index, fn_by_name)
                        if fn_def is not None:
                            results.extend(
                                _extract_routes_from_router_fn(
                                    fn_def,
                                    prefix=prefix,
                                    fn_index=fn_index,
                                    fn_by_name=fn_by_name,
                                    visiting=visiting,
                                )
                            )
            pos = close_idx + 1
            continue

        path_match = re.match(r'\s*"([^"]+)"\s*,', args_text)
        if not path_match:
            pos = close_idx + 1
            continue

        arg_path = path_match.group(1)
        rest_args = args_text[path_match.end() :]
        rest_base_line = call_line + args_text[: path_match.end()].count("\n")

        if kind == "route":
            full_path = _join_route_paths(prefix, arg_path) if prefix else arg_path
            results.append((full_path, rel_file, call_line))
        else:
            # `.nest("/api/v2", ...)` or `.nest_service("/api/v2", ...)`
            nested_prefix = _join_route_paths(prefix, arg_path) if prefix else arg_path
            nested_inline = _extract_routes_from_rust_expr(
                rest_args,
                prefix=nested_prefix,
                base_line=rest_base_line,
                rel_file=rel_file,
                current_module=current_module,
                local_lets=local_lets,
                fn_index=fn_index,
                fn_by_name=fn_by_name,
                visiting=visiting,
                consumed_lets=consumed_lets,
            )
            if nested_inline:
                results.extend(nested_inline)
            else:
                # Strip optional trailing comma (e.g. `.nest("/api/v2", sub(),)`)
                cleaned_arg = rest_args.strip().rstrip(",").strip()
                hm = helper_arg_re.match(cleaned_arg)
                if hm:
                    target = hm.group(1)
                    if target in local_lets:
                        consumed_lets.add(target)
                        binding = local_lets[target]
                        results.extend(
                            _extract_routes_from_rust_expr(
                                binding.expr,
                                prefix=nested_prefix,
                                base_line=binding.expr_base_line,
                                rel_file=rel_file,
                                current_module=current_module,
                                local_lets=local_lets,
                                fn_index=fn_index,
                                fn_by_name=fn_by_name,
                                visiting=visiting,
                                consumed_lets=consumed_lets,
                            )
                        )
                    else:
                        fn_def = _resolve_router_fn(target, current_module, fn_index, fn_by_name)
                        if fn_def is not None:
                            results.extend(
                                _extract_routes_from_router_fn(
                                    fn_def,
                                    prefix=nested_prefix,
                                    fn_index=fn_index,
                                    fn_by_name=fn_by_name,
                                    visiting=visiting,
                                )
                            )

        pos = close_idx + 1

    return results


def _extract_routes_from_router_fn(
    fn_def: _RustRouterFn,
    prefix: str,
    fn_index: Dict[str, _RustRouterFn],
    fn_by_name: Dict[str, List[_RustRouterFn]],
    visiting: Set[str],
) -> List[Tuple[str, str, int]]:
    """Extract all routes reachable from `fn_def`, preserving mount prefixes."""
    visit_key = f"{fn_def.key}@{prefix}"
    if visit_key in visiting:
        return []
    visiting.add(visit_key)

    local_lets = _collect_local_let_bindings(fn_def.body, fn_def.body_base_line)
    consumed_lets: Set[str] = set()

    # First pass: collect `.nest(...)` / `.merge(...)` / direct `.route(...)` outside
    # local `let` bindings that are exclusively mounted via `.nest(...)`.
    # Identify which `let` bindings are passed to `.nest(...)` / `.nest_service(...)` / `.merge(...)`
    # so their inner relative routes are only emitted with the mount prefix.
    nest_or_merge_re = re.compile(r"\.(?:nest|nest_service|merge)\s*\(")
    for m in nest_or_merge_re.finditer(fn_def.body):
        open_idx = m.end() - 1
        close_idx = _find_matching_paren(fn_def.body, open_idx)
        args = fn_def.body[open_idx + 1 : close_idx]
        for ident in re.findall(r"\b([A-Za-z_][A-Za-z0-9_]*)\b", args):
            if ident in local_lets:
                consumed_lets.add(ident)

    # Blank out consumed `let` definitions from the top-level scan (preserving newlines)
    # so they are ONLY evaluated when referenced by `.nest(...)` / `.merge(...)`.
    body_for_scan = fn_def.body
    if consumed_lets:
        chars = list(body_for_scan)
        for name in consumed_lets:
            b = local_lets[name]
            for idx in range(b.start, b.end):
                if chars[idx] != "\n":
                    chars[idx] = " "
        body_for_scan = "".join(chars)

    results = _extract_routes_from_rust_expr(
        body_for_scan,
        prefix=prefix,
        base_line=fn_def.body_base_line,
        rel_file=fn_def.rel_file,
        current_module=fn_def.module,
        local_lets=local_lets,
        fn_index=fn_index,
        fn_by_name=fn_by_name,
        visiting=visiting,
        consumed_lets=set(),
    )

    # Also follow direct function calls to other Router-returning functions
    # (e.g. `build_router_with_cors_origins(...)`, `routes_labs::mount_science_lab_routes(...)`)
    # that are NOT inside `.nest(...)` / `.merge(...)` (which already resolved them with prefix).
    body_without_nest_args = list(body_for_scan)
    for m in nest_or_merge_re.finditer(body_for_scan):
        open_idx = m.end() - 1
        close_idx = _find_matching_paren(body_for_scan, open_idx)
        for idx in range(open_idx + 1, close_idx):
            if body_without_nest_args[idx] != "\n":
                body_without_nest_args[idx] = " "
    call_scan_text = "".join(body_without_nest_args)

    fn_call_re = re.compile(
        r"(?<![.\w])([A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)*)\s*\("
    )
    for cm in fn_call_re.finditer(call_scan_text):
        target = cm.group(1)
        called_fn = _resolve_router_fn(target, fn_def.module, fn_index, fn_by_name)
        if called_fn is not None and called_fn.key != fn_def.key:
            results.extend(
                _extract_routes_from_router_fn(
                    called_fn,
                    prefix=prefix,
                    fn_index=fn_index,
                    fn_by_name=fn_by_name,
                    visiting=visiting,
                )
            )

    return results


def extract_server_routes(server_src_dir: Path, repo_root: Path) -> List[ServerRoute]:
    """Extract production `/api/...` routes reachable from the server's main router."""
    if not server_src_dir.is_dir():
        raise FileNotFoundError(f"Server source directory not found: {server_src_dir}")

    fn_index: Dict[str, _RustRouterFn] = {}
    fn_by_name: Dict[str, List[_RustRouterFn]] = {}
    cleaned_files: List[Tuple[str, str, str]] = []

    for rs_path in sorted(server_src_dir.rglob("*.rs")):
        if rs_path.name == "tests.rs" or rs_path.name.endswith("_tests.rs"):
            continue
        raw = rs_path.read_text(encoding="utf-8")
        if ".route" not in raw and ".nest" not in raw and "Router" not in raw:
            continue
        no_tests = strip_rust_cfg_test_items(raw) if "cfg" in raw else raw
        if ".route" not in no_tests and ".nest" not in no_tests and "Router" not in no_tests:
            continue
        clean = strip_rust_comments(no_tests)
        rel_file = rs_path.relative_to(repo_root).as_posix()
        module_name = rs_path.stem
        cleaned_files.append((module_name, rel_file, clean))
        for fn_def in _parse_router_functions(clean, module_name, rel_file):
            fn_index[fn_def.key] = fn_def
            fn_by_name.setdefault(fn_def.name, []).append(fn_def)

    # Start from the production router entrypoint in `lib.rs` when present so
    # unmounted/dead helper routers cannot falsely satisfy client calls.
    entrypoint = fn_index.get("lib::build_router") or fn_index.get(
        "lib::build_router_with_cors_origins"
    )

    extracted: List[Tuple[str, str, int]] = []
    if entrypoint is not None:
        extracted = _extract_routes_from_router_fn(
            entrypoint,
            prefix="",
            fn_index=fn_index,
            fn_by_name=fn_by_name,
            visiting=set(),
        )
    else:
        for module_name, rel_file, clean in cleaned_files:
            local_lets = _collect_local_let_bindings(clean, 1)
            extracted.extend(
                _extract_routes_from_rust_expr(
                    clean,
                    prefix="",
                    base_line=1,
                    rel_file=rel_file,
                    current_module=module_name,
                    local_lets=local_lets,
                    fn_index=fn_index,
                    fn_by_name=fn_by_name,
                    visiting=set(),
                    consumed_lets=set(),
                )
            )

    routes: List[ServerRoute] = []
    for path, rel_file, line in extracted:
        if path == "/api" or path.startswith("/api/"):
            routes.append(
                ServerRoute(
                    path=path,
                    normalized_path=normalize_route_path(path),
                    file=rel_file,
                    line=line,
                )
            )
    return routes


# ---------------------------------------------------------------------------
# TypeScript UI client extraction (ui/src/api/coreClient.ts)
# ---------------------------------------------------------------------------


def _parse_ts_template_literal(code: str, start_idx: int) -> Tuple[str, int]:
    """Parse a TS template literal starting at ``code[start_idx] == '`'``.

    Returns `(reconstructed_string, end_idx_exclusive)` where `${...}` expressions
    are replaced with `{param}` (or stripped when leading before `/api/` or acting
    as an inline query suffix like `/api/raycast/compound${qs}`).
    """
    n = len(code)
    j = start_idx + 1
    parts: List[str] = []
    while j < n:
        ch = code[j]
        if ch == "\\":
            if j + 1 < n:
                parts.append(code[j : j + 2])
                j += 2
            else:
                j += 1
            continue
        if ch == "`":
            return "".join(parts), j + 1
        if ch == "$" and j + 1 < n and code[j + 1] == "{":
            # Scan balanced `${ ... }`
            k = j + 2
            brace_depth = 1
            while k < n and brace_depth > 0:
                c = code[k]
                if c == "\\":
                    k += 2
                    continue
                if c in ("'", '"'):
                    quote = c
                    k += 1
                    while k < n and code[k] != quote:
                        if code[k] == "\\":
                            k += 2
                            continue
                        k += 1
                    k += 1
                    continue
                if c == "{":
                    brace_depth += 1
                elif c == "}":
                    brace_depth -= 1
                k += 1
            parts.append("${EXPR}")
            j = k
            continue
        parts.append(ch)
        j += 1
    return "".join(parts), n


def _canonicalize_client_template(raw: str) -> Optional[str]:
    """Convert a TS template or string literal into a clean `/api/...` path, or None."""
    if "/api/" not in raw and not raw.endswith("/api"):
        return None

    # Slice from `/api/` (handles `${EXPR}/api/...` and `http://.../api/...`)
    idx = raw.find("/api/")
    if idx != -1:
        s = raw[idx:]
    else:
        return None

    # Strip query string and fragment before processing remaining `${EXPR}` tokens
    for sep in ("?", "#"):
        if sep in s:
            s = s.split(sep, 1)[0]

    # Replace `${EXPR}`:
    # - When preceded by `/` (e.g. `/api/toolkits/${EXPR}/status`), it's a path parameter.
    # - When attached directly to a static segment (e.g. `/api/raycast/compound${EXPR}`),
    #   it's a query-string/suffix variable (`${qs}`), so strip it.
    s = re.sub(r"/\$\{EXPR\}", f"/{PARAM_TOKEN}", s)
    s = s.replace("${EXPR}", "")

    # Ignore bare prefix checks (`'/api/'`) and trailing-slash cache invalidation
    # prefixes (`'/api/toolkits/'`).
    if s == "/api/" or s.endswith("/"):
        return None

    # Reject strings containing spaces or non-URL prose (e.g. error messages)
    if any(ch.isspace() for ch in s):
        return None

    return s


def extract_ui_client_calls(ui_client_path: Path, repo_root: Path) -> List[ClientCall]:
    """Extract all static `/api/...` endpoint calls from `ui/src/api/coreClient.ts`."""
    if not ui_client_path.is_file():
        raise FileNotFoundError(f"UI client file not found: {ui_client_path}")

    code = ui_client_path.read_text(encoding="utf-8")
    rel_file = ui_client_path.relative_to(repo_root).as_posix()
    calls: List[ClientCall] = []

    n = len(code)
    i = 0
    line = 1
    while i < n:
        ch = code[i]
        nxt = code[i : i + 2]

        if ch == "\n":
            line += 1
            i += 1
            continue

        # Line comment
        if nxt == "//":
            nl = code.find("\n", i + 2)
            if nl == -1:
                break
            i = nl
            continue

        # Block comment
        if nxt == "/*":
            end = code.find("*/", i + 2)
            if end == -1:
                break
            line += code[i : end + 2].count("\n")
            i = end + 2
            continue

        # Single- or double-quoted string literal
        if ch in ("'", '"'):
            quote = ch
            start_line = line
            j = i + 1
            buf: List[str] = []
            while j < n:
                c = code[j]
                if c == "\\":
                    if j + 1 < n:
                        buf.append(code[j + 1])
                        if code[j + 1] == "\n":
                            line += 1
                        j += 2
                    else:
                        j += 1
                    continue
                if c == quote:
                    j += 1
                    break
                if c == "\n":
                    line += 1
                buf.append(c)
                j += 1
            literal = "".join(buf)
            cleaned = _canonicalize_client_template(literal)
            if cleaned is not None:
                calls.append(
                    ClientCall(
                        client="ui",
                        raw_path=cleaned,
                        normalized_path=normalize_route_path(cleaned),
                        file=rel_file,
                        line=start_line,
                    )
                )
            i = j
            continue

        # Template literal
        if ch == "`":
            start_line = line
            tpl, end_idx = _parse_ts_template_literal(code, i)
            line += code[i:end_idx].count("\n")
            cleaned = _canonicalize_client_template(tpl)
            if cleaned is not None:
                calls.append(
                    ClientCall(
                        client="ui",
                        raw_path=cleaned,
                        normalized_path=normalize_route_path(cleaned),
                        file=rel_file,
                        line=start_line,
                    )
                )
            i = end_idx
            continue

        i += 1

    return calls


# ---------------------------------------------------------------------------
# Python SDK client extraction (python/cgs_client/cgs_client/client.py)
# ---------------------------------------------------------------------------


def _collect_docstring_node_ids(tree: ast.AST) -> Set[int]:
    """Return `id(node)` for all module/class/function docstring `ast.Constant` nodes."""
    doc_ids: Set[int] = set()
    for node in ast.walk(tree):
        if isinstance(
            node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
        ):
            if (
                node.body
                and isinstance(node.body[0], ast.Expr)
                and isinstance(node.body[0].value, ast.Constant)
                and isinstance(node.body[0].value.value, str)
            ):
                doc_ids.add(id(node.body[0].value))
    return doc_ids


class _PythonApiCallVisitor(ast.NodeVisitor):
    """AST visitor extracting static string & f-string `/api/...` paths."""

    def __init__(self, rel_file: str, doc_ids: Set[int]) -> None:
        self.rel_file = rel_file
        self.doc_ids = doc_ids
        self.calls: List[ClientCall] = []

    def visit_JoinedStr(self, node: ast.JoinedStr) -> None:
        parts: List[str] = []
        for value in node.values:
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                parts.append(value.value)
            else:
                parts.append("${EXPR}")
        reconstructed = "".join(parts)
        cleaned = _canonicalize_client_template(reconstructed)
        if cleaned is not None:
            self.calls.append(
                ClientCall(
                    client="python_sdk",
                    raw_path=cleaned,
                    normalized_path=normalize_route_path(cleaned),
                    file=self.rel_file,
                    line=node.lineno,
                )
            )
        # Do NOT descend into child `ast.Constant` fragments of the JoinedStr,
        # but do visit expressions inside `FormattedValue` in case of nested calls.
        for value in node.values:
            if isinstance(value, ast.FormattedValue):
                self.visit(value.value)

    def visit_Constant(self, node: ast.Constant) -> None:
        if id(node) in self.doc_ids or not isinstance(node.value, str):
            return
        cleaned = _canonicalize_client_template(node.value)
        if cleaned is not None:
            self.calls.append(
                ClientCall(
                    client="python_sdk",
                    raw_path=cleaned,
                    normalized_path=normalize_route_path(cleaned),
                    file=self.rel_file,
                    line=node.lineno,
                )
            )


def extract_python_client_calls(py_client_path: Path, repo_root: Path) -> List[ClientCall]:
    """Extract all static `/api/...` endpoint calls from `python/cgs_client/cgs_client/client.py`."""
    if not py_client_path.is_file():
        raise FileNotFoundError(f"Python SDK client file not found: {py_client_path}")

    source = py_client_path.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(py_client_path))
    rel_file = py_client_path.relative_to(repo_root).as_posix()
    doc_ids = _collect_docstring_node_ids(tree)
    visitor = _PythonApiCallVisitor(rel_file=rel_file, doc_ids=doc_ids)
    visitor.visit(tree)
    return visitor.calls


# ---------------------------------------------------------------------------
# Parity audit engine
# ---------------------------------------------------------------------------


def audit_api_route_parity(repo_root: Path) -> AuditReport:
    """Run the full REST API route parity audit against `repo_root`."""
    root = repo_root.resolve()
    server_routes = extract_server_routes(root / SERVER_SRC_REL, root)
    ui_calls = extract_ui_client_calls(root / UI_CLIENT_REL, root)
    python_calls = extract_python_client_calls(root / PY_CLIENT_REL, root)

    unique_server_norms = sorted({r.normalized_path for r in server_routes})

    violations: List[ParityViolation] = []
    for call in (*ui_calls, *python_calls):
        matched = any(
            route_matches(call.normalized_path, s_norm)
            for s_norm in unique_server_norms
        )
        if not matched:
            violations.append(
                ParityViolation(
                    client=call.client,
                    raw_path=call.raw_path,
                    normalized_path=call.normalized_path,
                    file=call.file,
                    line=call.line,
                    reason="no matching mounted /api/* route in crates/cgs-server/src/",
                )
            )

    return AuditReport(
        repo_root=str(root),
        server_routes=tuple(server_routes),
        ui_calls=tuple(ui_calls),
        python_calls=tuple(python_calls),
        violations=tuple(violations),
    )


def format_human_report(report: AuditReport) -> str:
    """Format a concise human-readable parity report."""
    summary = report.to_dict()["summary"]
    lines = [
        "REST API Route & Client Parity Audit",
        f"  Repo root:                 {report.repo_root}",
        f"  Server route declarations: {summary['server_route_declarations']} "
        f"({summary['server_routes_unique']} unique)",
        f"  UI client API calls:       {summary['ui_client_calls']} "
        f"({summary['ui_client_routes_unique']} unique)",
        f"  Python SDK API calls:      {summary['python_sdk_calls']} "
        f"({summary['python_sdk_routes_unique']} unique)",
        f"  Violations:                {summary['violations']}",
    ]
    if report.violations:
        lines.append("")
        lines.append("Unmatched client API calls:")
        for v in report.violations:
            lines.append(
                f"  - [{v.client}] {v.file}:{v.line}: {v.raw_path} "
                f"(normalized: {v.normalized_path}) -- {v.reason}"
            )
    else:
        lines.append("PASS: 100% of static UI and Python SDK API calls match a mounted server route.")
    return "\n".join(lines)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify REST API route parity between cgs-server and UI / Python SDK clients."
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Path to the repository root (default: parent of scripts/).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="as_json",
        help="Emit machine-readable JSON output.",
    )
    args = parser.parse_args(argv)

    try:
        report = audit_api_route_parity(args.repo_root)
    except (FileNotFoundError, SyntaxError, UnicodeDecodeError, ValueError, OSError, RecursionError) as exc:
        if args.as_json:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    if args.as_json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(format_human_report(report))

    return 0 if report.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
