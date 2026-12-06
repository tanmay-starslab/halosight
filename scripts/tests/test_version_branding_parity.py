"""Cross-package version & HaloSight branding parity checks."""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def test_cross_package_versions_match_workspace_cargo_toml() -> None:
    cargo_toml = _read("Cargo.toml")
    m = re.search(r'(?m)^version\s*=\s*"([^"]+)"', cargo_toml)
    assert m, "Missing workspace version in Cargo.toml"
    expected = m.group(1)

    ui_pkg = json.loads(_read("ui/package.json"))
    assert ui_pkg["version"] == expected

    tauri_conf = json.loads(_read("src-tauri/tauri.conf.json"))
    assert tauri_conf["version"] == expected

    tauri_cargo = _read("src-tauri/Cargo.toml")
    m_tauri = re.search(r'(?m)^version\s*=\s*"([^"]+)"', tauri_cargo)
    assert m_tauri and m_tauri.group(1) == expected

    citation = _read("CITATION.cff")
    m_cit = re.search(r'(?m)^version:\s*"([^"]+)"', citation)
    assert m_cit and m_cit.group(1) == expected

    pyproject = _read("python/cgs_client/pyproject.toml")
    m_py = re.search(r'(?m)^version\s*=\s*"([^"]+)"', pyproject)
    assert m_py and m_py.group(1) == expected

    py_init = _read("python/cgs_client/cgs_client/__init__.py")
    m_init = re.search(r'(?m)^__version__\s*=\s*"([^"]+)"', py_init)
    assert m_init and m_init.group(1) == expected

    mcp_py = _read("python/cgs_client/cgs_client/mcp.py")
    m_mcp = re.search(r'(?m)^SERVER_VERSION\s*=\s*"([^"]+)"', mcp_py)
    assert m_mcp and m_mcp.group(1) == expected

    live_py = _read("scripts/cgs_live_client.py")
    m_live = re.search(r'(?m)^SDK_VERSION\s*=\s*"([^"]+)"', live_py)
    assert m_live and m_live.group(1) == expected

    docs_html = _read("docs-site/index.html")
    assert f'<span class="brand-badge">v{expected}</span>' in docs_html
    assert f"HaloSight v{expected} |" in docs_html

    guide_md = _read("docs/GUIDE.md")
    assert f"# HaloSight — User Guide (v{expected})" in guide_md

    readme_md = _read("README.md")
    assert f"version      = {{{expected}}}," in readme_md


def test_canonical_metadata_uses_halosight_branding_and_repo_url() -> None:
    for rel in ("Cargo.toml", "CITATION.cff", "src-tauri/Cargo.toml"):
        text = _read(rel)
        assert "Cosmic Gas Studio" not in text, f"Stale branding in {rel}"
        assert "cosmic-gas-studio" not in text, f"Stale slug/URL in {rel}"

    assert "https://github.com/tanmay-starslab/halosight" in _read("Cargo.toml")
    assert "https://github.com/tanmay-starslab/halosight" in _read("CITATION.cff")


def test_no_old_brand_in_user_facing_strings() -> None:
    # Cache/config dirs keep the old `cosmic-gas-studio` slug on purpose (existing installs); only the
    # display name and the User-Agent product token must be HaloSight. Negative assertions are allowed.
    roots = ("crates", "ui/src", "ui/scripts", "src-tauri/src", "portals", "scripts")
    allowed = re.compile(r"(contains|includes)\(['\"]Cosmic Gas Studio['\"]\)|assertNotIn|not in ")
    hits = []
    for root in roots:
        for path in (ROOT / root).rglob("*"):
            if path.suffix not in {".rs", ".ts", ".js", ".mjs", ".py", ".html", ".toml"} or "node_modules" in path.parts:
                continue
            if path.resolve() == Path(__file__).resolve():
                continue
            for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                stale = "Cosmic Gas Studio" in line or "Cosmic-Gas-Studio" in line or '"cosmic-gas-studio/{' in line
                if stale and not allowed.search(line):
                    hits.append(f"{path.relative_to(ROOT)}:{n}")
    for rel in ("LICENSE", "crates/cgs-server/Cargo.toml"):
        if "Cosmic Gas Studio" in _read(rel):
            hits.append(rel)
    assert not hits, f"Old 'Cosmic Gas Studio' branding: {hits}"
