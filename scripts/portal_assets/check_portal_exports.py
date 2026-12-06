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
SCRIPT_MODULE_RE = re.compile(r"<script\b[^>]*\btype\s*=\s*[\"']module[\"'][^>]*>([\s\S]*?)</script>", re.I)

STATIC_IMPORT_RE = re.compile(
    r"""(?:^|[;\n])\s*import\s+(?!type\b)([\s\S]*?)\s+from\s+["']([^"']+)["']"""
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


def _strip_clause_comments(clause: str) -> str:
    return LINE_COMMENT_RE.sub("", BLOCK_COMMENT_RE.sub("", clause))


def _strip_spec_query(spec: str) -> str:
    return spec.split("?", 1)[0].split("#", 1)[0]


def _parse_direct_exports(text: str) -> set[str]:
    clean = BLOCK_COMMENT_RE.sub("", text)
    names: set[str] = set()

    for m in EXPORT_FN_CLASS_RE.finditer(clean):
        names.add(m.group(1))

    for m in EXPORT_VAR_RE.finditer(clean):
        decl = m.group(1)
        depth = 0
        in_name = True
        for tok in re.split(r"([{}()\[\],=])", decl):
            if tok in "{([":
                depth += 1
            elif tok in "})]":
                depth = max(0, depth - 1)
            elif depth == 0 and tok == "=":
                in_name = False
            elif depth == 0 and tok == ",":
                in_name = True
            elif depth == 0 and in_name:
                t = tok.strip()
                if IDENT_RE.match(t):
                    names.add(t)
                    in_name = False

    for m in EXPORT_BRACE_RE.finditer(clean):
        for part in _strip_clause_comments(m.group(1)).split(","):
            part = part.strip()
            if not part or part.startswith("type "):
                continue
            names.add(part.split(" as ", 1)[1].strip() if " as " in part else part)

    if EXPORT_DEFAULT_RE.search(clean):
        names.add("default")

    return names


def _parse_imports(text: str) -> tuple[list[tuple[str, list[str]]], list[str]]:
    """Return ([(spec, named_imports)], [dynamic_relative_or_portal_specs])."""
    clean = BLOCK_COMMENT_RE.sub("", text)
    imports: list[tuple[str, list[str]]] = []

    for m in STATIC_IMPORT_RE.finditer(clean):
        clause = _strip_clause_comments(m.group(1)).strip()
        spec = _strip_spec_query(m.group(2))
        names: list[str] = []
        bm = re.search(r"\{([^}]*)\}", clause)
        if bm:
            for part in bm.group(1).split(","):
                part = part.strip()
                if not part or part.startswith("type "):
                    continue
                names.append(part.split(" as ", 1)[0].strip() if " as " in part else part)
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
                part = part.strip()
                if not part or part.startswith("type "):
                    continue
                src_names.append(part.split(" as ", 1)[0].strip() if " as " in part else part)
            imports.append((spec, src_names))

    dynamic: list[str] = []
    for m in DYNAMIC_IMPORT_RE.finditer(clean):
        spec = _strip_spec_query(m.group(1))
        if spec.startswith((".", "/portals/")):
            dynamic.append(spec)

    return imports, dynamic


def _resolve_served(
    portals_dir: Path, fallback_portals_dir: Path | None, portal: str, inside: str
) -> Path | None:
    """Resolve `/portals/<portal>/<inside>` matching routes_hosted.rs fallback semantics."""
    def _root_for(tree: str) -> Path | None:
        if tree in SYNCED_TREES:
            return portals_dir
        if (portals_dir / tree).exists():
            return portals_dir
        return fallback_portals_dir

    def _check(tree: str, rel: str) -> Path | None:
        root = _root_for(tree)
        if root is None:
            return None
        cand = root / tree / rel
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


def _resolve_portal_spec(
    portals_dir: Path,
    fallback_portals_dir: Path | None,
    portal: str,
    importer_rel_dir: str,
    spec: str,
) -> Path | None:
    if spec.startswith("/portals/"):
        rel = spec[len("/portals/"):]
        parts = rel.split("/", 1)
        return _resolve_served(portals_dir, fallback_portals_dir, parts[0], parts[1] if len(parts) > 1 else "")
    if not spec.startswith("."):
        return None
    virt = Path(f"/{portal}") / importer_rel_dir / spec
    norm_parts: list[str] = []
    for part in virt.as_posix().split("/"):
        if not part or part == ".":
            continue
        if part == "..":
            if norm_parts:
                norm_parts.pop()
        else:
            norm_parts.append(part)
    if not norm_parts:
        return None
    return _resolve_served(portals_dir, fallback_portals_dir, norm_parts[0], "/".join(norm_parts[1:]))


def _resolve_ui_portal_spec(
    repo_root: Path, portals_dir: Path, importer: Path, spec: str
) -> Path | None:
    raw = (importer.parent / spec).resolve()
    repo_portals = (repo_root / "portals").resolve()
    try:
        rel = raw.relative_to(repo_portals)
    except ValueError:
        return raw if raw.is_file() else None
    parts = rel.as_posix().split("/", 1)
    tree = parts[0]
    inside = parts[1] if len(parts) > 1 else ""
    if tree in SYNCED_TREES:
        cand = portals_dir / tree / inside
        return cand if cand.is_file() else None
    return raw if raw.is_file() else None


def _collect_exports(
    module_path: Path,
    portals_dir: Path,
    fallback_portals_dir: Path | None,
    portal: str,
    cache: dict[Path, set[str]],
    visiting: set[Path] | None = None,
) -> set[str]:
    if module_path in cache:
        return cache[module_path]
    seen = set() if visiting is None else set(visiting)
    if module_path in seen:
        return set()
    seen.add(module_path)

    text = module_path.read_text(encoding="utf-8", errors="replace")
    names = _parse_direct_exports(text)

    # Determine virtual dir relative to portal for re-exports
    try:
        rel_to_portal = module_path.relative_to(portals_dir / portal).parent.as_posix()
        if rel_to_portal == ".":
            rel_to_portal = ""
    except ValueError:
        rel_to_portal = "js"

    clean = BLOCK_COMMENT_RE.sub("", text)
    for m in REEXPORT_FROM_RE.finditer(clean):
        clause = _strip_clause_comments(m.group(1)).strip()
        spec = _strip_spec_query(m.group(2))
        target = _resolve_portal_spec(portals_dir, fallback_portals_dir, portal, rel_to_portal, spec)
        if target is None:
            continue
        if clause == "*":
            names.update(
                _collect_exports(target, portals_dir, fallback_portals_dir, portal, cache, seen) - {"default"}
            )
        else:
            for part in clause.strip("{}").split(","):
                part = part.strip()
                if not part or part.startswith("type "):
                    continue
                exported_name = part.split(" as ", 1)[1].strip() if " as " in part else part
                names.add(exported_name)

    cache[module_path] = names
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
            else:
                if not spec.startswith((".", "/portals/")):
                    continue
                target = _resolve_portal_spec(target_portals, fallback_portals, portal, rel_dir, spec)
                target_portal = portal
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
            for m in SCRIPT_MODULE_RE.finditer(html):
                check_source(m.group(1), f"{portal}/index.html", portal, "")

    for tree in ("unified3d", "local3d"):
        idx = (target_portals / tree / "index.html")
        if not idx.is_file() and fallback_portals is not None:
            idx = fallback_portals / tree / "index.html"
        if idx.is_file():
            checked += 1
            html = idx.read_text(encoding="utf-8", errors="replace")
            for m in SCRIPT_MODULE_RE.finditer(html):
                check_source(m.group(1), f"portals/{tree}/index.html", tree, "")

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
