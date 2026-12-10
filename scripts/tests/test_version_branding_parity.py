"""Cross-package version & HaloSight branding parity checks."""

from __future__ import annotations

import json
import re
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

BRAND_SCAN_ROOTS = (
    "crates",
    "ui/src",
    "ui/scripts",
    "src-tauri/src",
    "portals",
    "scripts",
    "docs",
    "docs-site",
    "paper",
    "packaging",
    "python",
    ".github",
)
BRAND_SCAN_ROOT_FILES = (
    "README.md",
    "ARCHITECTURE.md",
    "CONTRIBUTING.md",
    "DEMO.md",
    "USEOFDATA.md",
    "CHANGELOG.md",
    "THIRD_PARTY_LICENSES.md",
    "CODE_OF_CONDUCT.md",
    "CITATION.cff",
    ".zenodo.json",
    "Cargo.toml",
    "Dockerfile",
    "Makefile",
    "LICENSE",
)
BRAND_SCAN_EXTS = {
    ".rs",
    ".ts",
    ".js",
    ".mjs",
    ".py",
    ".html",
    ".toml",
    ".md",
    ".json",
    ".css",
    ".sh",
    ".def",
    ".tex",
    ".cff",
    ".yml",
    ".yaml",
}

STALE_BRAND_RE = re.compile(r"cosmic[ -]gas[ -]studio|tanmay-starslab/cosmic-gas-studio", re.IGNORECASE)
PRESERVED_PATH_RE = re.compile(
    r"""(?:~/\.(?:cache|config)|\.\./lib)/cosmic-gas-studio"""
    r"""|\.join\(\s*["']cosmic-gas-studio(?:-config)?["']\s*\)"""
    r"""|/\s*["']\.cache["']\s*/\s*["']cosmic-gas-studio["']"""
    r"""|["']cosmic-gas-studio-cache(?:-[^"']*)?["']"""
    r"""|^\s*['"]cosmic-gas-studio['"]\s*:\s*\{"""
    r"""|\bmcpServers\[['"]cosmic-gas-studio['"]\]"""
)
NEGATIVE_ASSERTION_RE = re.compile(
    r"""(?:contains|includes)\(\s*['"]Cosmic Gas Studio['"]\s*\)|assertNotIn\(\s*['"]Cosmic Gas Studio['"]|['"]Cosmic Gas Studio['"]\s+not\s+in\b"""
)


def _read(rel: str, root: Path = ROOT) -> str:
    return (root / rel).read_text(encoding="utf-8")


def collect_version_mismatches(root: Path = ROOT) -> list[str]:
    cargo_toml = _read("Cargo.toml", root)
    m = re.search(r'(?m)^version\s*=\s*"([^"]+)"', cargo_toml)
    if not m:
        return ["Missing workspace version in Cargo.toml"]
    expected = m.group(1)
    errors: list[str] = []

    ui_pkg = json.loads(_read("ui/package.json", root))
    if ui_pkg.get("version") != expected:
        errors.append(f"ui/package.json: {ui_pkg.get('version')} != {expected}")

    ui_lock = json.loads(_read("ui/package-lock.json", root))
    if ui_lock.get("version") != expected:
        errors.append(f"ui/package-lock.json root version: {ui_lock.get('version')} != {expected}")
    root_pkg_ver = ui_lock.get("packages", {}).get("", {}).get("version")
    if root_pkg_ver != expected:
        errors.append(f"ui/package-lock.json packages[''].version: {root_pkg_ver} != {expected}")

    tauri_conf = json.loads(_read("src-tauri/tauri.conf.json", root))
    if tauri_conf.get("version") != expected:
        errors.append(f"src-tauri/tauri.conf.json: {tauri_conf.get('version')} != {expected}")

    zenodo = json.loads(_read(".zenodo.json", root))
    if zenodo.get("version") != expected:
        errors.append(f".zenodo.json: {zenodo.get('version')} != {expected}")

    regex_checks = (
        ("src-tauri/Cargo.toml", r'(?m)^version\s*=\s*"([^"]+)"'),
        ("CITATION.cff", r'(?m)^version:\s*"([^"]+)"'),
        ("packaging/halosight.def", r"(?m)^\s+Version\s+(\S+)\s*$"),
        ("ui/src/data/catalog.ts", r"""(?m)^export\s+const\s+APP_VERSION\s*=\s*["']([^"']+)["']"""),
        ("python/cgs_client/pyproject.toml", r'(?m)^version\s*=\s*"([^"]+)"'),
        ("python/cgs_client/cgs_client/__init__.py", r'(?m)^__version__\s*=\s*"([^"]+)"'),
        ("python/cgs_client/cgs_client/mcp.py", r'(?m)^SERVER_VERSION\s*=\s*"([^"]+)"'),
        ("scripts/cgs_live_client.py", r'(?m)^SDK_VERSION\s*=\s*"([^"]+)"'),
    )
    for rel, pattern in regex_checks:
        found = re.search(pattern, _read(rel, root))
        if not found or found.group(1) != expected:
            errors.append(f"{rel}: {found.group(1) if found else '<missing>'} != {expected}")

    docs_html = _read("docs-site/index.html", root)
    if f'<span class="brand-badge">v{expected}</span>' not in docs_html:
        errors.append(f"docs-site/index.html missing brand-badge v{expected}")
    if f"HaloSight v{expected} |" not in docs_html:
        errors.append(f"docs-site/index.html missing footer HaloSight v{expected}")

    guide_md = _read("docs/GUIDE.md", root)
    if f"# HaloSight — User Guide (v{expected})" not in guide_md:
        errors.append(f"docs/GUIDE.md missing heading v{expected}")

    readme_md = _read("README.md", root)
    if f"version      = {{{expected}}}," not in readme_md:
        errors.append(f"README.md missing BibTeX version {expected}")

    changelog_md = _read("CHANGELOG.md", root)
    cl_m = re.search(rf"(?m)^##\s+\[{re.escape(expected)}\](?:\s+-\s+\d{{4}}-\d{{2}}-\d{{2}})?\s*$", changelog_md)
    if not cl_m:
        errors.append(f"CHANGELOG.md missing section ## [{expected}]")
    else:
        after = changelog_md[cl_m.end() :]
        next_sec = re.search(r"(?m)^##\s+\[", after)
        body = after[: next_sec.start()] if next_sec else after
        if not [ln for ln in body.splitlines() if ln.strip() and not ln.strip().startswith("[")]:
            errors.append(f"CHANGELOG.md section [{expected}] is empty")

    paper_md = _read("paper/paper.md", root)
    if f"**HaloSight** (v{expected}, " not in paper_md:
        errors.append(f"paper/paper.md Summary missing v{expected}")
    if f"on HaloSight v{expected}." not in paper_md:
        errors.append(f"paper/paper.md Table 1 caption missing v{expected}")

    bench_json = json.loads(_read("paper/benchmark_summary.json", root))
    if bench_json.get("software_version") != expected:
        errors.append(f"paper/benchmark_summary.json software_version: {bench_json.get('software_version')} != {expected}")
    cff_ver = bench_json.get("citation_cff", {}).get("version")
    if cff_ver != expected:
        errors.append(f"paper/benchmark_summary.json citation_cff.version: {cff_ver} != {expected}")

    bench_md = _read("paper/benchmark_summary.md", root)
    if f"- **Software Version:** `{expected}`" not in bench_md:
        errors.append(f"paper/benchmark_summary.md missing Software Version `{expected}`")

    ac_tex = _read("paper/ac_astro3dgs/manuscript.tex", root)
    ac_tex_vers = re.findall(r"\\halosight\{\}\s*\(v(\d+\.\d+\.\d+)\)", ac_tex)
    if not ac_tex_vers or any(v != expected for v in ac_tex_vers):
        errors.append(f"paper/ac_astro3dgs/manuscript.tex versions {ac_tex_vers} != [{expected}]")

    ac_readme = _read("paper/ac_astro3dgs/README.md", root)
    ac_readme_vers = re.findall(r"\*\*HaloSight\*\*\s*\(v(\d+\.\d+\.\d+)\)", ac_readme)
    if not ac_readme_vers or any(v != expected for v in ac_readme_vers):
        errors.append(f"paper/ac_astro3dgs/README.md versions {ac_readme_vers} != [{expected}]")

    return errors


def find_old_brand_hits(root: Path = ROOT) -> list[str]:
    hits: list[str] = []
    seen_paths: set[Path] = set()
    skip_dirs = {"node_modules", "target", ".pytest_cache", "__pycache__", "dist"}

    candidates: list[Path] = []
    for rel_dir in BRAND_SCAN_ROOTS:
        d = root / rel_dir
        if d.is_dir():
            for path in sorted(d.rglob("*")):
                if path.is_file() and path.suffix in BRAND_SCAN_EXTS and not any(part in skip_dirs for part in path.parts):
                    candidates.append(path)
    for rel_file in BRAND_SCAN_ROOT_FILES:
        p = root / rel_file
        if p.is_file():
            candidates.append(p)

    self_path = Path(__file__).resolve()
    for path in candidates:
        resolved = path.resolve()
        if resolved in seen_paths or resolved == self_path:
            continue
        seen_paths.add(resolved)
        rel = path.relative_to(root).as_posix()
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            cleaned = PRESERVED_PATH_RE.sub("", line)
            cleaned = NEGATIVE_ASSERTION_RE.sub("", cleaned)
            if STALE_BRAND_RE.search(cleaned):
                hits.append(f"{rel}:{n}")
    for rel in ("LICENSE", "crates/cgs-server/Cargo.toml"):
        p = root / rel
        if p.is_file() and "Cosmic Gas Studio" in p.read_text(encoding="utf-8"):
            if rel not in {h.split(":")[0] for h in hits}:
                hits.append(rel)
    return sorted(hits)


def test_cross_package_versions_match_workspace_cargo_toml() -> None:
    errors = collect_version_mismatches(ROOT)
    assert not errors, f"Cross-package version mismatches: {errors}"


def test_canonical_metadata_uses_halosight_branding_and_repo_url() -> None:
    for rel in ("Cargo.toml", "CITATION.cff", "src-tauri/Cargo.toml"):
        text = _read(rel)
        assert "Cosmic Gas Studio" not in text, f"Stale branding in {rel}"
        assert "cosmic-gas-studio" not in text, f"Stale slug/URL in {rel}"

    assert "https://github.com/tanmay-starslab/halosight" in _read("Cargo.toml")
    assert "https://github.com/tanmay-starslab/halosight" in _read("CITATION.cff")


def test_no_old_brand_in_user_facing_strings() -> None:
    # Cache/config dirs keep the old `cosmic-gas-studio` slug on purpose (existing installs); only the
    # display name, User-Agent/server tokens, and repo/API URLs must be HaloSight.
    hits = find_old_brand_hits(ROOT)
    assert not hits, f"Old 'Cosmic Gas Studio' branding or legacy URLs: {hits}"


def test_version_parity_catches_lockfile_benchmark_and_ac_paper_drift() -> None:
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        ver = "0.8.2"
        files = {
            "Cargo.toml": f'[workspace.package]\nversion = "{ver}"\n',
            "ui/package.json": json.dumps({"version": ver}),
            "ui/package-lock.json": json.dumps({"version": "0.8.0", "packages": {"": {"version": "0.8.0"}}}),
            "src-tauri/tauri.conf.json": json.dumps({"version": ver}),
            ".zenodo.json": json.dumps({"version": "0.8.1"}),
            "src-tauri/Cargo.toml": f'version = "{ver}"\n',
            "CITATION.cff": f'version: "{ver}"\n',
            "packaging/halosight.def": "    Version 0.8.0\n",
            "ui/src/data/catalog.ts": "export const APP_VERSION = '0.8.0';\n",
            "python/cgs_client/pyproject.toml": f'version = "{ver}"\n',
            "python/cgs_client/cgs_client/__init__.py": f'__version__ = "{ver}"\n',
            "python/cgs_client/cgs_client/mcp.py": f'SERVER_VERSION = "{ver}"\n',
            "scripts/cgs_live_client.py": f'SDK_VERSION = "{ver}"\n',
            "docs-site/index.html": f'<span class="brand-badge">v{ver}</span>\nHaloSight v{ver} |\n',
            "docs/GUIDE.md": f"# HaloSight — User Guide (v{ver})\n",
            "README.md": f"version      = {{{ver}}},\n",
            "CHANGELOG.md": f"## [{ver}] - 2026-12-03\n- Release.\n",
            "paper/paper.md": f"**HaloSight** (v{ver}, MIT)\non HaloSight v{ver}.\n",
            "paper/benchmark_summary.json": json.dumps({"software_version": "0.8.0", "citation_cff": {"version": "0.8.1"}}),
            "paper/benchmark_summary.md": "- **Software Version:** `0.8.0`\n",
            "paper/ac_astro3dgs/manuscript.tex": "\\halosight{} (v0.8.0)\n",
            "paper/ac_astro3dgs/README.md": "**HaloSight** (v0.8.0)\n",
        }
        for rel, content in files.items():
            p = tmp / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(content, encoding="utf-8")

        errs = collect_version_mismatches(tmp)
        joined = "\n".join(errs)
        for expected_file in (
            "ui/package-lock.json",
            ".zenodo.json",
            "packaging/halosight.def",
            "ui/src/data/catalog.ts",
            "paper/benchmark_summary.json",
            "paper/benchmark_summary.md",
            "paper/ac_astro3dgs/manuscript.tex",
            "paper/ac_astro3dgs/README.md",
        ):
            assert expected_file in joined, f"Expected drift in {expected_file} to be caught: {errs}"


def test_old_brand_scanner_catches_docs_urls_and_overbroad_not_in() -> None:
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        bad_files = {
            "docs/LEGACY.md": "Use cosmic gas studio or https://github.com/tanmay-starslab/cosmic-gas-studio\n",
            "docs-site/styles.css": "/* https://api.github.com/repos/tanmay-starslab/cosmic-gas-studio */\n",
            "scripts/example.py": "msg = 'Cosmic Gas Studio'  # not in production\n",
            "ui/src/agent.ts": "const ua = 'cosmic-gas-studio/1.0';\n",
            "docs/OK.md": "Cache lives at ~/.cache/cosmic-gas-studio/hf/ and ~/.config/cosmic-gas-studio/skills\n",
            "scripts/tests/ok_test.py": "assert 'Cosmic Gas Studio' not in output\n",
        }
        for rel, content in bad_files.items():
            p = tmp / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(content, encoding="utf-8")

        hits = find_old_brand_hits(tmp)
        assert hits == [
            "docs-site/styles.css:1",
            "docs/LEGACY.md:1",
            "scripts/example.py:1",
            "ui/src/agent.ts:1",
        ], f"Unexpected hits: {hits}"
