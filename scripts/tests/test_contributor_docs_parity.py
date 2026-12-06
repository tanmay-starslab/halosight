"""Contributor docs (ARCHITECTURE, CONTRIBUTING, GUIDE, QA, DEMO, JOSS paper), container and CI parity with the code."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
THEME_DOCS = ("ARCHITECTURE.md", "CONTRIBUTING.md", "DEMO.md", "docs/GUIDE.md", "docs/QA.md", "paper/paper.md")


def _read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def _strip_ts_comments(source: str) -> str:
    """Remove // and /* ... */ comments while preserving string literals."""
    pattern = re.compile(
        r"""('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|//[^\n]*|/\*[\s\S]*?\*/"""
    )
    return pattern.sub(lambda m: m.group(1) or "", source)


def _icon_style_count() -> int:
    m = re.search(r"export type IconStyleId\s*=([^;]+);", _read("ui/src/state/settingsStore.ts"))
    assert m, "IconStyleId union not found"
    return len(re.findall(r"'[a-z0-9-]+'", m.group(1)))


def _labs_hub_count() -> int:
    m = re.search(r"LABS_HUB_IDS: readonly string\[\] = \[(.*?)\n\];", _read("ui/src/data/defaultShortcuts.ts"), re.S)
    assert m, "LABS_HUB_IDS not found"
    return len(re.findall(r"^\s*'[^']+'", m.group(1), re.M))


def _lazy_modal_count(source: str | None = None) -> int:
    cleaned = _strip_ts_comments(_read("ui/src/main.ts") if source is None else source)
    return len(re.findall(r"\bcreateLazyModal\s*\(", cleaned))


def _pub_mod_count() -> int:
    return len(re.findall(r"^pub mod\s+\w+;", _read("crates/cgs-core/src/lib.rs"), re.MULTILINE))


def _server_rs_count() -> int:
    return len(list((ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")))


def _server_toolkit_route_count() -> int:
    lib_rs = _read("crates/cgs-server/src/lib.rs")
    m_router = re.search(r"pub fn build_router_with_cors_origins.*?\n\}", lib_rs, re.S)
    assert m_router is not None, "build_router_with_cors_origins not found"
    return len(re.findall(r'\.route\(\s*"(/api/toolkits/[^"]+)"', m_router.group(0)))


def _cli_subcommands() -> list[str]:
    cli_rs = _read("crates/cgs-cli/src/main.rs")
    cmd_m = re.search(r"enum Commands\s*\{(.*?)\n\}", cli_rs, re.S)
    assert cmd_m is not None, "Commands enum not found in cgs-cli/src/main.rs"
    variants = re.findall(r"^\s*(?:#\[.*?\]\s*)*([A-Z][A-Za-z0-9]+)\s*(?:\{|\(|,)", cmd_m.group(1), re.M)
    return [re.sub(r"(?<!^)(?=[A-Z])", "-", v).lower() for v in variants]


def _canonical_toolkit_slugs() -> set[str]:
    sdk_py = _read("python/cgs_client/cgs_client/client.py")
    slugs_m = re.search(r"CANONICAL_TOOLKIT_SLUGS.*?=\s*[\(\[](.*?)[\)\]]", sdk_py, re.S)
    assert slugs_m is not None, "CANONICAL_TOOLKIT_SLUGS not found"
    return {a or b for a, b in re.findall(r'"([^"]+)"|\'([^\']+)\'', slugs_m.group(1))}


def _qa_step_count() -> int:
    return len(set(re.findall(r"record_step\(\s*[\"']([^\"']+)", _read("scripts/qa_visual_suite.py"))))


def test_architecture_counts_match_code() -> None:
    arch = _read("ARCHITECTURE.md")
    pub_mods = _pub_mod_count()
    server_files = _server_rs_count()
    tk_routes = _server_toolkit_route_count()
    cli_cmds = _cli_subcommands()
    canonical = _canonical_toolkit_slugs()
    dedicated_cli = sum(1 for c in cli_cmds if c in canonical)
    core_cli = len(cli_cmds) - dedicated_cli

    assert f"**{pub_mods} public scientific modules**" in arch
    assert f"Modular **{server_files}-file** Axum 0.8 router" in arch
    assert f"`{tk_routes}` `/api/toolkits/*` Dual-Engine routes" in arch
    assert f"**{len(cli_cmds)} CLI subcommands**: {core_cli} core/workflow commands" in arch
    assert f"plus {dedicated_cli} dedicated Dual-Engine toolkit subcommands" in arch
    for cmd in cli_cmds:
        assert f"`{cmd}`" in arch, f"ARCHITECTURE.md missing CLI subcommand `{cmd}`"
    assert f"**{_icon_style_count()}-Style live-switchable Icon System**" in arch
    assert f"**{_labs_hub_count()} Labs Hub tools**" in arch
    assert f"**{_lazy_modal_count()} registered lazy-split modals**" in arch


def test_lazy_modal_count_ignores_block_and_trailing_comments() -> None:
    sample = """
    const real = createLazyModal(() => import('./A')); // createLazyModal(ignored)
    /* createLazyModal(ignoredInBlock)
       createLazyModal(ignoredInBlock2) */
    const label = "createLazyModal";
    const second = createLazyModal(() => import('./B'));
    """
    assert _lazy_modal_count(sample) == 2


def test_guide_and_contributing_counts_match_code() -> None:
    guide = _read("docs/GUIDE.md")
    assert f"({_icon_style_count()}-Style Icon System," in guide
    assert "Spectra Focus (`Alt+3`)" not in guide
    assert "Spectra Focus Layout (within `3D View`)" not in guide
    assert "View → Toggle GPU / FPS Perf HUD" not in _read("docs/TROUBLESHOOTING.md")

    qa_steps = _qa_step_count()
    assert f"| {qa_steps}-step Playwright QA |" in _read("CONTRIBUTING.md")
    qa_md = _read("docs/QA.md")
    assert f"# HaloSight — {qa_steps}-Step Playwright QA" in qa_md
    assert f"## 2. Global Assertions Enforced Across All {qa_steps} Steps" in qa_md
    assert "68-Step" not in qa_md
    assert "All 68 Steps" not in qa_md


def test_docs_use_one_theme_vocabulary() -> None:
    # The code calls the themes dark/light; the docs name them Calm Graphite / Warm-Neutral (README, CSS).
    for rel in THEME_DOCS:
        text = _read(rel)
        for stale in ("Alabaster", "Obsidian Dark", "Dark Obsidian", "Atomic Obsidian"):
            assert stale not in text, f"{rel} still uses the old theme name {stale!r}"


def test_container_node_major_matches_ci() -> None:
    ci_nodes = set(re.findall(r"node-version:\s*\"?(\d+)", _read(".github/workflows/ci.yml")))
    assert len(ci_nodes) == 1, ci_nodes
    major = ci_nodes.pop()
    assert re.search(rf"(?m)^FROM node:{major}-\S+ AS ui-builder", _read("Dockerfile"))
    assert re.search(rf"(?m)^From: node:{major}-", _read("packaging/halosight.def"))
    assert f"node:{major}-bookworm-slim" in _read("docs/DEPLOYMENT.md")


def test_make_check_runs_every_ci_command() -> None:
    ci = _read(".github/workflows/ci.yml")
    check = re.search(r"(?ms)^check:\n(.*?)(?:\n\S|\Z)", _read("Makefile")).group(1)
    for cmd in (
        "clippy --locked --workspace --all-targets -- -D warnings",
        "test --locked --workspace",
        "npm run build",
        "npm test",
        "clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings",
        "test --locked --manifest-path src-tauri/Cargo.toml",
        "scripts/audit_ui_invariants.py",
        "scripts/verify_release_readiness.py",
        "-m pytest -q scripts/tests python/cgs_client/tests scripts/test_cgs_live_client.py",
        "scripts/benchmark_astro_3dgs.py --counts 2000 --ratios 1 4 16 --grid-size 64",
        "scripts/generate_ac_paper_figures.py --bench-json /tmp/astro3dgs-ci-bench.json --out-dir /tmp/astro3dgs-ci-figures --quiet",
    ):
        assert cmd in ci, f"ci.yml no longer runs {cmd!r}; update this test"
        if cmd.startswith("npm "):
            assert f"$(NPM) {cmd[4:]}" in check, f"make check is missing {cmd!r}"
        else:
            assert cmd in check, f"make check is missing {cmd!r}"


def test_ci_workflow_gates_present() -> None:
    ci = _read(".github/workflows/ci.yml")
    assert "cargo test --locked --release -p cgs-core --test build_flag_parity" in ci
    assert "mypy --strict python/cgs_client/cgs_client" in ci


def test_ci_runs_on_every_pull_request_base() -> None:
    m = re.search(r"(?ms)^  pull_request:\n(.*?)^\S", _read(".github/workflows/ci.yml"))
    assert m, "ci.yml has no pull_request trigger"
    assert "branches" not in m.group(1), "pull_request base filter skips PRs stacked on other branches"
