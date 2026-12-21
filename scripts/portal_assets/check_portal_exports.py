#!/usr/bin/env python3
"""Verify ES module import/export integrity across vendored portals and HaloSight consumers."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

SYNCED_PORTALS = ("cgm", "icm", "igm", "ism")
SYNCED_TREES = frozenset((*SYNCED_PORTALS, "shared"))

BLOCK_COMMENT_RE = re.compile(r"/\*[\s\S]*?\*/")
LINE_COMMENT_RE = re.compile(r"//[^\n]*")
SCRIPT_MODULE_OPEN_RE = re.compile(r"<script\b[^>]*\btype\s*=\s*[\"']module[\"'][^>]*>", re.I)
SCRIPT_MODULE_CLOSE_RE = re.compile(r"</script\s*>", re.I)

STATIC_IMPORT_RE = re.compile(
    r"""(?:^|[;\n])\s*import\s+(?!type\b)([^;]*?)\s+from\s+["']([^"']+)["']"""
)
SIDE_EFFECT_IMPORT_RE = re.compile(r"""(?:^|[;\n])\s*import\s+["']([^"']+)["']""")
REEXPORT_FROM_RE = re.compile(
    r"""(?:^|[;\n])\s*export\s+(?!type\b)(\*|\{[^}]*\})\s+from\s+["']([^"']+)["']"""
)
DYNAMIC_IMPORT_RE = re.compile(r"""\bimport\(\s*["']([^"']+)["']\s*\)""")

EXPORT_FN_CLASS_RE = re.compile(
    r"(?:^|[;\n])\s*export\s+(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)"
)
EXPORT_VAR_RE = re.compile(r"(?:^|[;\n])\s*export\s+(?:const|let|var)\s+([^\n;]+)")
EXPORT_BRACE_RE = re.compile(r"(?:^|[;\n])\s*export\s*\{([^}]+)\}(?!\s*from\b)")
EXPORT_DEFAULT_RE = re.compile(r"(?:^|[;\n])\s*export\s+default\b")
IDENT_RE = re.compile(r"^[A-Za-z_$][\w$]*$")
AS_SPLIT_RE = re.compile(r"\s+as\s+")
TYPE_PREFIX_RE = re.compile(r"^type\s+")
_REGEX_PREV_CHARS = frozenset({"", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "\n"})
_REGEX_PREV_KEYWORDS = frozenset(
    {"return", "throw", "case", "typeof", "void", "delete", "in", "instanceof", "new", "of", "yield", "await"}
)


def _strip_clause_comments(clause: str) -> str:
    return LINE_COMMENT_RE.sub("", BLOCK_COMMENT_RE.sub("", clause))


def _scan_regex_literal(text: str, start: int) -> int | None:
    """Return the index after the closing `/` of a regex literal at `start`, or None."""
    n = len(text)
    if start + 1 >= n or text[start + 1] in ("/", "*"):
        return None
    j = start + 1
    in_class = False
    while j < n and text[j] != "\n":
        rc = text[j]
        if rc == "\\":
            if j + 1 >= n or text[j + 1] == "\n":
                return None
            j += 2
            continue
        if rc == "[":
            in_class = True
        elif rc == "]":
            in_class = False
        elif rc == "/" and not in_class:
            return j + 1
        j += 1
    return None


def _next_js_sig_state(ch: str, last_sig_char: str, last_word: str) -> tuple[str, str]:
    """Update `(last_sig_char, last_word)` after scanning a non-literal character."""
    if not ch.isspace():
        if ch.isalnum() or ch in ("_", "$"):
            next_word = (last_word + ch) if (last_sig_char.isalnum() or last_sig_char in ("_", "$")) else ch
        else:
            next_word = ""
        return ch, next_word
    if ch == "\n":
        return "\n", ""
    return last_sig_char, last_word


def _strip_js_comments(text: str) -> str:
    """Strip JS/TS line and block comments in O(n) while keeping newlines and literals intact."""
    out: list[str] = []
    i = 0
    n = len(text)
    last_sig_char = ""
    last_word = ""
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
            continue
        if ch == "/" and nxt == "*":
            i += 2
            while i < n:
                if text[i] == "\n":
                    out.append("\n")
                if text[i] == "*" and i + 1 < n and text[i + 1] == "/":
                    i += 2
                    break
                i += 1
            continue
        if ch in ("'", '"'):
            quote = ch
            out.append(ch)
            i += 1
            while i < n:
                c = text[i]
                out.append(c)
                i += 1
                if c == "\\" and i < n:
                    out.append(text[i])
                    i += 1
                    continue
                if c == quote or c == "\n":
                    break
            last_sig_char = quote
            last_word = ""
            continue
        if ch == "`":
            out.append(ch)
            i += 1
            while i < n:
                c = text[i]
                out.append(c)
                i += 1
                if c == "\\" and i < n:
                    out.append(text[i])
                    i += 1
                    continue
                if c == "`":
                    break
            last_sig_char = "`"
            last_word = ""
            continue
        if ch == "/" and (last_sig_char in _REGEX_PREV_CHARS or last_word in _REGEX_PREV_KEYWORDS):
            # Best-effort regex literal skipping so `/["']/` or `/\/\//` does not corrupt scanning.
            end = _scan_regex_literal(text, i)
            if end is not None:
                out.append(text[i:end])
                i = end
                last_sig_char = "/"
                last_word = ""
                continue
        out.append(ch)
        last_sig_char, last_word = _next_js_sig_state(ch, last_sig_char, last_word)
        i += 1
    return "".join(out)


def _iter_module_scripts(html: str) -> list[str]:
    """Extract inline `<script type=\"module\">` bodies in linear time."""
    bodies: list[str] = []
    pos = 0
    while True:
        open_m = SCRIPT_MODULE_OPEN_RE.search(html, pos)
        if open_m is None:
            break
        close_m = SCRIPT_MODULE_CLOSE_RE.search(html, open_m.end())
        if close_m is None:
            bodies.append(html[open_m.end() :])
            break
        bodies.append(html[open_m.end() : close_m.start()])
        pos = close_m.end()
    return bodies


def _split_as_spec(part: str) -> tuple[str, str] | None:
    """Parse an import/export specifier `local [as exported]`, skipping TS type entries."""
    item = part.strip()
    if not item or TYPE_PREFIX_RE.match(item):
        return None
    pieces = AS_SPLIT_RE.split(item, maxsplit=1)
    if len(pieces) == 2:
        return pieces[0].strip(), pieces[1].strip()
    return item, item


def _split_var_decls(decl: str) -> list[str]:
    """Split a comma-separated JS variable declaration at depth 0, ignoring strings/templates/regexes."""
    parts: list[str] = []
    buf: list[str] = []
    depth = 0
    quote = ""
    last_sig_char = ""
    last_word = ""
    i = 0
    n = len(decl)
    while i < n:
        ch = decl[i]
        if quote:
            buf.append(ch)
            if ch == "\\" and i + 1 < n:
                i += 1
                buf.append(decl[i])
            elif ch == quote:
                last_sig_char = quote
                last_word = ""
                quote = ""
        elif ch in ("'", '"', "`"):
            quote = ch
            buf.append(ch)
        elif ch == "/" and (last_sig_char in _REGEX_PREV_CHARS or last_word in _REGEX_PREV_KEYWORDS):
            end = _scan_regex_literal(decl, i)
            if end is not None:
                buf.append(decl[i:end])
                i = end
                last_sig_char = "/"
                last_word = ""
                continue
            buf.append(ch)
            last_sig_char, last_word = _next_js_sig_state(ch, last_sig_char, last_word)
        else:
            if ch in "{([":
                depth += 1
                buf.append(ch)
            elif ch in "})]":
                depth = max(0, depth - 1)
                buf.append(ch)
            elif ch == "," and depth == 0:
                parts.append("".join(buf))
                buf = []
            else:
                buf.append(ch)
            last_sig_char, last_word = _next_js_sig_state(ch, last_sig_char, last_word)
        i += 1
    if buf:
        parts.append("".join(buf))
    return parts


def _strip_spec_query(spec: str) -> str:
    return spec.split("?", 1)[0].split("#", 1)[0]


def _parse_direct_exports(text: str) -> set[str]:
    clean = _strip_js_comments(text)
    names: set[str] = set()

    for m in EXPORT_FN_CLASS_RE.finditer(clean):
        names.add(m.group(1))

    for m in EXPORT_VAR_RE.finditer(clean):
        for item in _split_var_decls(m.group(1)):
            lhs = item.split("=", 1)[0].strip()
            if IDENT_RE.match(lhs):
                names.add(lhs)

    for m in EXPORT_BRACE_RE.finditer(clean):
        for part in _strip_clause_comments(m.group(1)).split(","):
            parsed = _split_as_spec(part)
            if parsed is not None:
                names.add(parsed[1])

    if EXPORT_DEFAULT_RE.search(clean):
        names.add("default")

    return names


def _parse_imports(text: str) -> tuple[list[tuple[str, list[str]]], list[str]]:
    """Return ([(spec, named_imports)], [dynamic_relative_or_portal_specs])."""
    clean = _strip_js_comments(text)
    imports: list[tuple[str, list[str]]] = []

    for m in STATIC_IMPORT_RE.finditer(clean):
        clause = _strip_clause_comments(m.group(1)).strip()
        spec = _strip_spec_query(m.group(2))
        names: list[str] = []
        bm = re.search(r"\{([^}]*)\}", clause)
        if bm:
            for part in bm.group(1).split(","):
                parsed = _split_as_spec(part)
                if parsed is not None:
                    names.append(parsed[0])
        outside = re.sub(r"\{[^}]*\}", "", clause).strip().strip(",")
        if outside and not outside.startswith("*"):
            names.append("default")
        imports.append((spec, names))

    for m in SIDE_EFFECT_IMPORT_RE.finditer(clean):
        imports.append((_strip_spec_query(m.group(1)), []))

    for m in REEXPORT_FROM_RE.finditer(clean):
        clause = _strip_clause_comments(m.group(1)).strip()
        spec = _strip_spec_query(m.group(2))
        if clause == "*":
            imports.append((spec, []))
        else:
            src_names = []
            for part in clause.strip("{}").split(","):
                parsed = _split_as_spec(part)
                if parsed is not None:
                    src_names.append(parsed[0])
            imports.append((spec, src_names))

    dynamic: list[str] = []
    for m in DYNAMIC_IMPORT_RE.finditer(clean):
        spec = _strip_spec_query(m.group(1))
        if spec.startswith((".", "/portals/")):
            dynamic.append(spec)

    return imports, dynamic


def _is_safe_tree_name(tree: str) -> bool:
    return bool(tree) and tree not in (".", "..") and "/" not in tree and "\\" not in tree and "\x00" not in tree


def _resolve_served(
    portals_dir: Path, fallback_portals_dir: Path | None, portal: str, inside: str
) -> Path | None:
    """Resolve `/portals/<portal>/<inside>` matching routes_hosted.rs fallback semantics."""
    if not _is_safe_tree_name(portal) or "\x00" in inside or "\\" in inside:
        return None
    if any(seg == ".." for seg in inside.split("/")):
        return None

    def _root_for(tree: str) -> Path | None:
        if tree in SYNCED_TREES:
            return portals_dir
        if (portals_dir / tree).exists():
            return portals_dir
        return fallback_portals_dir

    def _check(tree: str, rel: str) -> Path | None:
        if not _is_safe_tree_name(tree):
            return None
        root = _root_for(tree)
        if root is None:
            return None
        tree_root = (root / tree).resolve()
        try:
            cand = (tree_root / rel).resolve()
        except (OSError, ValueError):
            return None
        if not cand.is_relative_to(tree_root):
            return None
        return cand if cand.is_file() else None

    direct = _check(portal, inside)
    if direct is not None:
        return direct

    if portal in ("local3d", "unified3d"):
        cgm_cand = _check("cgm", inside)
        if cgm_cand is not None:
            return cgm_cand

    if portal != "shared" and inside.startswith("js/"):
        sh_cand = _check("shared", inside)
        if sh_cand is not None:
            return sh_cand

    if portal != "learn" and (inside == "learn" or inside.startswith("learn/")):
        sub = inside[len("learn/"):] if inside.startswith("learn/") else ""
        learn_cand = _check("learn", sub)
        if learn_cand is not None:
            return learn_cand

    return None


def _resolve_portal_spec_ctx(
    portals_dir: Path,
    fallback_portals_dir: Path | None,
    portal: str,
    importer_rel_dir: str,
    spec: str,
) -> tuple[Path, str] | None:
    """Resolve a relative or `/portals/...` spec to `(resolved_path, served_portal)`."""
    if "\x00" in spec or "\\" in spec:
        return None
    if spec.startswith("/portals/"):
        rel = spec[len("/portals/"):]
        parts = rel.split("/", 1)
        req_portal = parts[0]
        resolved = _resolve_served(portals_dir, fallback_portals_dir, req_portal, parts[1] if len(parts) > 1 else "")
        return (resolved, req_portal) if resolved is not None else None
    if not spec.startswith(".") or not _is_safe_tree_name(portal):
        return None
    joined = "/".join(p for p in (portal, importer_rel_dir, spec) if p)
    norm_parts: list[str] = []
    for part in joined.split("/"):
        if not part or part == ".":
            continue
        if part == "..":
            if not norm_parts:
                return None
            norm_parts.pop()
        else:
            norm_parts.append(part)
    if not norm_parts:
        return None
    req_portal = norm_parts[0]
    resolved = _resolve_served(portals_dir, fallback_portals_dir, req_portal, "/".join(norm_parts[1:]))
    return (resolved, req_portal) if resolved is not None else None


def _resolve_portal_spec(
    portals_dir: Path,
    fallback_portals_dir: Path | None,
    portal: str,
    importer_rel_dir: str,
    spec: str,
) -> Path | None:
    res = _resolve_portal_spec_ctx(portals_dir, fallback_portals_dir, portal, importer_rel_dir, spec)
    return res[0] if res is not None else None


def _resolve_ui_portal_spec(
    repo_root: Path, portals_dir: Path, importer: Path, spec: str
) -> Path | None:
    if "\x00" in spec or "\\" in spec:
        return None
    try:
        raw = (importer.parent / spec).resolve()
    except (OSError, ValueError):
        return None
    repo_portals = (repo_root / "portals").resolve()
    try:
        rel = raw.relative_to(repo_portals)
    except ValueError:
        return raw if raw.is_file() else None
    parts = rel.as_posix().split("/", 1)
    tree = parts[0]
    inside = parts[1] if len(parts) > 1 else ""
    if tree in SYNCED_TREES:
        tree_root = (portals_dir / tree).resolve()
        try:
            cand = (tree_root / inside).resolve()
        except (OSError, ValueError):
            return None
        if not cand.is_relative_to(tree_root):
            return None
        return cand if cand.is_file() else None
    return raw if raw.is_file() else None


def _rel_dir_in_portal(
    module_path: Path, portals_dir: Path, fallback_portals_dir: Path | None, portal: str
) -> tuple[str, str]:
    """Return `(effective_portal, rel_dir)` for resolving relative re-exports from `module_path`."""
    bases = [portals_dir]
    if fallback_portals_dir is not None:
        bases.append(fallback_portals_dir)
    for base in bases:
        try:
            rel = module_path.resolve().relative_to(base.resolve())
        except ValueError:
            continue
        if len(rel.parts) >= 2:
            parent = Path(*rel.parts[1:]).parent.as_posix()
            return rel.parts[0], ("" if parent == "." else parent)
    return portal, "js"


def _effective_portal_and_rel_dir(
    module_path: Path, portals_dir: Path, fallback_portals_dir: Path | None, portal: str
) -> tuple[str, str]:
    """Preserve virtual `portal` for fallback-served modules; switch for non-fallback trees."""
    phys_tree, rel_to_portal = _rel_dir_in_portal(module_path, portals_dir, fallback_portals_dir, portal)
    if phys_tree == portal:
        return portal, rel_to_portal
    if portal in ("local3d", "unified3d") and phys_tree == "cgm":
        return portal, rel_to_portal
    if phys_tree == "shared" and (rel_to_portal == "js" or rel_to_portal.startswith("js/")):
        return portal, rel_to_portal
    return phys_tree, rel_to_portal


def _collect_exports_inner(
    module_path: Path,
    portals_dir: Path,
    fallback_portals_dir: Path | None,
    portal: str,
    cache: dict[Path, set[str]],
    visiting: set[Path],
    root_portal: str,
    cross_cache: dict[tuple[Path, str], set[str]],
) -> tuple[set[str], bool]:
    eff_portal, rel_to_portal = _effective_portal_and_rel_dir(module_path, portals_dir, fallback_portals_dir, portal)
    if eff_portal == root_portal:
        if module_path in cache:
            return cache[module_path], False
    elif (module_path, eff_portal) in cross_cache:
        return cross_cache[(module_path, eff_portal)], False
    if module_path in visiting:
        return set(), True
    seen = visiting | {module_path}

    text = module_path.read_text(encoding="utf-8", errors="replace")
    names = _parse_direct_exports(text)
    hit_cycle = False

    clean = _strip_js_comments(text)
    for m in REEXPORT_FROM_RE.finditer(clean):
        clause = _strip_clause_comments(m.group(1)).strip()
        spec = _strip_spec_query(m.group(2))
        resolved = _resolve_portal_spec_ctx(portals_dir, fallback_portals_dir, eff_portal, rel_to_portal, spec)
        if resolved is None:
            continue
        target, next_portal = resolved
        if clause == "*":
            sub_names, sub_cycle = _collect_exports_inner(
                target, portals_dir, fallback_portals_dir, next_portal, cache, seen, root_portal, cross_cache
            )
            names.update(sub_names - {"default"})
            hit_cycle = hit_cycle or sub_cycle
        else:
            for part in clause.strip("{}").split(","):
                parsed = _split_as_spec(part)
                if parsed is not None:
                    names.add(parsed[1])

    if not hit_cycle:
        if eff_portal == root_portal:
            cache[module_path] = names
        else:
            cross_cache[(module_path, eff_portal)] = names
    return names, hit_cycle


def _collect_exports(
    module_path: Path,
    portals_dir: Path,
    fallback_portals_dir: Path | None,
    portal: str,
    cache: dict[Path, set[str]],
    visiting: set[Path] | None = None,
) -> set[str]:
    names, _ = _collect_exports_inner(
        module_path,
        portals_dir,
        fallback_portals_dir,
        portal,
        cache,
        set() if visiting is None else set(visiting),
        portal,
        {},
    )
    return names


def _label(path: Path, repo_root: Path, portals_dir: Path) -> str:
    for base in (portals_dir, repo_root):
        try:
            return path.relative_to(base).as_posix()
        except ValueError:
            continue
    return path.as_posix()


def check_portal_exports(repo_root: Path, portals_dir: Path | None = None) -> tuple[int, list[str]]:
    """Validate all static/dynamic portal ES imports and exported symbols.

    Returns (checked_file_count, violations).
    """
    repo_root = repo_root.resolve()
    target_portals = (portals_dir or (repo_root / "portals")).resolve()
    fallback_portals = (repo_root / "portals").resolve()
    if fallback_portals == target_portals:
        fallback_portals = None

    violations: list[str] = []
    checked = 0
    export_cache: dict[tuple[Path, str], set[str]] = {}

    def get_exports(mod: Path, portal: str) -> set[str]:
        key = (mod, portal)
        if key not in export_cache:
            per_portal_cache: dict[Path, set[str]] = {}
            export_cache[key] = _collect_exports(mod, target_portals, fallback_portals, portal, per_portal_cache)
        return export_cache[key]

    def check_source(text: str, label: str, portal: str, rel_dir: str, is_ui: bool = False, src_path: Path | None = None) -> None:
        imports, dynamic = _parse_imports(text)
        for spec, names in imports:
            if is_ui:
                if "portals/" not in spec:
                    continue
                assert src_path is not None
                target = _resolve_ui_portal_spec(repo_root, target_portals, src_path, spec)
                target_portal = "cgm"
                if target is not None:
                    target_portal, _ = _rel_dir_in_portal(target, target_portals, fallback_portals, "cgm")
            else:
                if not spec.startswith((".", "/portals/")):
                    continue
                resolved = _resolve_portal_spec_ctx(target_portals, fallback_portals, portal, rel_dir, spec)
                if resolved is None:
                    target = None
                    target_portal = portal
                else:
                    target, target_portal = resolved
            if target is None:
                violations.append(f"[{portal}] {label}: missing imported module {spec!r}")
                continue
            if names:
                exps = get_exports(target, target_portal)
                missing = [n for n in names if n not in exps]
                if missing:
                    target_lbl = _label(target, repo_root, target_portals)
                    violations.append(
                        f"[{portal}] {label}: {spec!r} ({target_lbl}) does not export {', '.join(missing)}"
                    )
        if not is_ui:
            for spec in dynamic:
                target = _resolve_portal_spec(target_portals, fallback_portals, portal, rel_dir, spec)
                if target is None:
                    violations.append(f"[{portal}] {label}: missing dynamic-import module {spec!r}")

    for portal in SYNCED_PORTALS:
        p_js = target_portals / portal / "js"
        s_js = target_portals / "shared" / "js"
        seen_names: set[str] = set()
        if p_js.is_dir():
            for f in sorted(p_js.glob("*.js")):
                seen_names.add(f.name)
                checked += 1
                check_source(
                    f.read_text(encoding="utf-8", errors="replace"),
                    f"{portal}/js/{f.name}",
                    portal,
                    "js",
                )
        if s_js.is_dir():
            for f in sorted(s_js.glob("*.js")):
                if f.name in seen_names:
                    continue
                checked += 1
                check_source(
                    f.read_text(encoding="utf-8", errors="replace"),
                    f"shared/js/{f.name} (as {portal})",
                    portal,
                    "js",
                )
        idx = target_portals / portal / "index.html"
        if idx.is_file():
            checked += 1
            html = idx.read_text(encoding="utf-8", errors="replace")
            for body in _iter_module_scripts(html):
                check_source(body, f"{portal}/index.html", portal, "")

    for tree in ("unified3d", "local3d"):
        idx = (target_portals / tree / "index.html")
        if not idx.is_file() and fallback_portals is not None:
            idx = fallback_portals / tree / "index.html"
        if idx.is_file():
            checked += 1
            html = idx.read_text(encoding="utf-8", errors="replace")
            for body in _iter_module_scripts(html):
                check_source(body, f"portals/{tree}/index.html", tree, "")

    ui_src = repo_root / "ui" / "src"
    if ui_src.is_dir():
        for f in sorted(ui_src.rglob("*")):
            if f.suffix in (".ts", ".tsx", ".js", ".mjs"):
                checked += 1
                check_source(
                    f.read_text(encoding="utf-8", errors="replace"),
                    f.relative_to(repo_root).as_posix(),
                    "ui",
                    "",
                    is_ui=True,
                    src_path=f,
                )

    return checked, violations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--portals-dir", type=Path, default=None)
    args = parser.parse_args(argv)
    root = args.root.resolve()
    portals_dir = (args.portals_dir or (root / "portals")).resolve()
    if not root.is_dir():
        print(f"ERROR: repo root directory does not exist: {root}", file=sys.stderr)
        return 1
    if not portals_dir.is_dir():
        print(f"ERROR: portals directory does not exist: {portals_dir}", file=sys.stderr)
        return 1
    checked, violations = check_portal_exports(args.root, args.portals_dir)
    if violations:
        print(
            f"ERROR: broken portal ES module import/export contract ({len(violations)} violation(s)):",
            file=sys.stderr,
        )
        for v in violations:
            print(f"  {v}", file=sys.stderr)
        return 1
    print(f"Portal ES module import/export check passed ({checked} files checked, 0 violations).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
