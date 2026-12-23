"""Contributor docs (ARCHITECTURE, CONTRIBUTING, GUIDE, QA, DEMO, JOSS paper), container and CI parity with the code."""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
THEME_DOCS = ("ARCHITECTURE.md", "CONTRIBUTING.md", "DEMO.md", "docs/GUIDE.md", "docs/QA.md", "paper/paper.md")
CONTRIB_DOCS = ("CONTRIBUTING.md", "ARCHITECTURE.md", "DEMO.md", "CODE_OF_CONDUCT.md", "CHANGELOG.md", "SECURITY.md")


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
    assert f"**{len(cli_cmds)} CLI subcommands**: {core_cli} core/workflow" in arch
    assert f"plus {dedicated_cli} dedicated Dual-Engine toolkit subcommands" in arch
    for cmd in cli_cmds:
        assert f"`{cmd}`" in arch, f"ARCHITECTURE.md missing CLI subcommand `{cmd}`"
    assert f"**{_icon_style_count()}-Style live-switchable Icon System**" in arch
    assert f"**{_labs_hub_count()} Labs Hub tools**" in arch
    assert f"**{_lazy_modal_count()} registered lazy-split modals**" in arch

    assert "`cgs:camera-preset`" in arch
    assert "cgs-camera-preset" not in arch
    assert "(`File | Edit | View | Scale | Help`)" in arch
    assert "`cloudy_ions_16_c23_fg20.bin`" in arch
    assert "cos_lsf/" in arch
    assert "G130M_1291_LP4.txt" in arch
    assert "G160M_1611_LP4.txt" in arch
    assert "CGS_AUTH_TOKEN" in arch

    arch_mmd = _read("assets/diagrams/architecture.mmd")
    arch_svg = _read("assets/diagrams/architecture.svg")
    pipe_mmd = _read("assets/diagrams/physics-pipeline.mmd")
    pipe_svg = _read("assets/diagrams/physics-pipeline.svg")
    for label, text in (
        ("architecture.mmd", arch_mmd),
        ("architecture.svg", arch_svg),
        ("physics-pipeline.mmd", pipe_mmd),
        ("physics-pipeline.svg", pipe_svg),
    ):
        assert "c23" in text, f"{label} omits CLOUDY c23.01"
    for svg_path in sorted((ROOT / "assets" / "diagrams").glob("*.svg")):
        ET.fromstring(svg_path.read_text(encoding="utf-8"))


def test_architecture_diagram_sources_agree_and_counts_are_visible() -> None:
    """Both SVGs and the .mmd say the same words, with the catalog's object counts in text a reader sees."""
    svg_text = "{http://www.w3.org/2000/svg}text"

    def visible(name: str) -> list[str]:
        return sorted("".join(t.itertext()) for t in ET.fromstring(_read(f"assets/diagrams/{name}")).iter(svg_text))

    dark = visible("architecture.svg")
    assert visible("architecture-light.svg") == dark
    mmd = _read("assets/diagrams/architecture.mmd")
    labels = [part for label in re.findall(r'\["([^"]+)"\]', mmd) for part in label.split("<br/>")]
    assert sorted(labels) == dark
    # A cache time needs a source and a machine; the diagram gives neither.
    assert not re.search(r"\d\s*ms\b", mmd)
    assert " | " not in mmd

    per_scale = Counter(o["scale"] for o in json.loads(_read("ui/src/data/catalog_901.json")))
    footer = next(t for t in dark if t.startswith("HF "))
    assert f"HF {sum(per_scale.values())}-Object Atlases" in footer
    for scale, n in per_scale.items():
        assert f"{scale} ({n})" in footer, f"architecture.svg has a stale {scale} count (catalog: {n})"


def test_turbulent_broadening_has_one_default_and_the_docs_state_it() -> None:
    """The engine, survey file, client, MCP tools, app and documents once disagreed on this number."""

    def number(path: str, pattern: str) -> float:
        found = re.findall(pattern, _read(path), re.S)
        assert len(found) == 1, f"{path}: {pattern} matched {len(found)} times"
        return float(found[0])

    core = "crates/cgs-core/src/voigt.rs"
    default = number(core, r"pub const DEFAULT_B_TURB_KMS: f64 = ([\d.]+);")
    assert default == 0.0
    assert number("python/cgs_client/cgs_client/client.py", r"\nDEFAULT_B_TURB_KMS = ([\d.]+)") == default
    assert number("ui/src/data/catalog.ts", r"export const DEFAULT_B_TURB_KMS = ([\d.]+);") == default

    # Every place that needs the default takes it from the constant of its language.
    for path, use in {
        core: "            b_turb_kms: DEFAULT_B_TURB_KMS,",
        "crates/cgs-cli/src/survey_run/spec.rs": "fn default_b_turb() -> f64 {\n    cgs_core::voigt::DEFAULT_B_TURB_KMS\n}",
        "crates/cgs-cli/src/main.rs": "default_value_t = cgs_core::voigt::DEFAULT_B_TURB_KMS",
        "crates/cgs-server/src/vo_api.rs": "req.b_turb_kms.unwrap_or(DEFAULT_B_TURB_KMS)",
        "python/cgs_client/cgs_client/client.py": "b_turb_kms: float = DEFAULT_B_TURB_KMS",
        "python/cgs_client/cgs_client/mcp.py": "b_turb_val = DEFAULT_B_TURB_KMS",
        "ui/src/api/coreClient.ts": "b_turb_kms: controls.bTurbKms ?? DEFAULT_B_TURB_KMS",
        "ui/src/components/analysis/analysis3dThermoProfile.ts": "b_turb_kms: spectraControls.bTurbKms ?? DEFAULT_B_TURB_KMS",
        "ui/src/state/store.ts": "bTurbKms: DEFAULT_B_TURB_KMS",
    }.items():
        assert use in _read(path), f"{path}: no longer takes the default from the constant"
    client = _read("python/cgs_client/cgs_client/client.py") + _read("python/cgs_client/cgs_client/mcp.py")
    assert not re.search(r"b_turb_kms\W+(?:float = )?\d", client)

    # The 3D-selection overlay and the blind line finder each once hardcoded their own value.
    for path in sorted((ROOT / "crates").glob("*/src/**/*.rs")):
        if "toolkit" in path.name or "tests" in path.name:
            continue  # the toolkits take a turbulent width per fitted component
        production = path.read_text(encoding="utf-8").split("#[cfg(test)]\nmod tests")[0]
        assert not re.search(r"\bb_turb_kms: [\d.]+,", production), f"{path}: a fixed turbulent broadening"

    fit = "crates/cgs-core/src/voigt_fit.rs"
    b_min, b_max = (number(fit, rf"pub const B_KMS_{end}: f64 = ([\d.]+);") for end in ("MIN", "MAX"))
    assert f"const B_LIM = [{b_min:g}, {b_max:g}] as const;" in _read("ui/src/components/spectra/sightlineFit.ts")
    assert f"Fitted b is limited to {b_min:g} to {b_max:g} km/s." in _read("docs/LINE_WIDTHS.md")

    stated = f"{default:g}"
    assert f"of {stated} km/s is added in quadrature by default" in _read("USEOFDATA.md")
    assert f"{stated} km/s of turbulent broadening is added by default" in _read("README.md")
    assert f"| `b_turb_kms` | {stated} | Turbulent broadening" in _read("docs/BATCH_SURVEY.md")
    assert f"The default is b_turb = {stated}." in _read("docs/LINE_WIDTHS.md")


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
        "-m pytest -q scripts/tests python/cgs_client/tests scripts/test_cgs_live_client.py",
        "scripts/verify_release_readiness.py",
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


def test_contributing_commands_and_portals_accurate() -> None:
    contrib = _read("CONTRIBUTING.md")
    assert "--bin cgs-server -- --port" not in contrib
    assert "CGS_BIND=127.0.0.1:8790 cargo run --bin cgs-server" in contrib
    assert "portals/** linguist-vendored" in _read(".gitattributes")
    assert "`portals/**`" in contrib
    assert "SYNC_MANIFEST.json" in contrib
    for omitted in ("CGS_REQUIRE_H5=1", "build-flag-parity", "python-sdk", "grizli-signatures", "docs-site", "ui-e2e"):
        assert omitted in contrib, f"CONTRIBUTING.md omits CI job {omitted!r} from make check caveats"


def test_demo_md_shortcuts_and_analysis_tabs_match_code() -> None:
    main_ts = _read("ui/src/main.ts")
    assert "store.patch({ layoutMode: 'split' })" in main_ts
    assert "store.patch({ railCollapsed: !st.railCollapsed })" in main_ts
    assert "applyCameraPreset('face-on')" in main_ts
    assert "applyCameraPreset('edge-on')" in main_ts
    assert "openExportStudio('figure')" in main_ts
    assert "toggleCurrentFavorite()" in main_ts

    analysis_ts = _read("ui/src/components/AnalysisView.ts")
    assert ">Radial &amp; Phase</button>" in analysis_ts
    assert ">Covering &amp; Ratios</button>" in analysis_ts

    demo = _read("DEMO.md")
    assert "Split layout (`Alt+1`)" in demo
    assert "Object Rail open (`\\`)" in demo
    assert "**`Edge`** (`2`) then **`Face`** (`1`)" in demo
    assert "(`Radial & Phase`)" in demo
    assert "**`Covering & Ratios`**" in demo
    assert "`Alt+1` for Split layout" in demo
    for stale in (
        "Split layout (`1`)",
        "`1` for Split layout",
        "open (`[`)",
        "**`Edge`** (`E`)",
        "**`Face`** (`F`)",
        "Radial + Phase",
        "f_c + Ion-Ion",
    ):
        assert stale not in demo, f"DEMO.md still contains stale cue {stale!r}"


def test_security_policy_and_changelog_subsections() -> None:
    sec_path = ROOT / "SECURITY.md"
    assert sec_path.is_file(), "Root SECURITY.md is missing"
    sec = sec_path.read_text(encoding="utf-8")
    assert sec.strip()
    for token in ("CGS_AUTH_TOKEN", "CGS_LIVE_TOKEN", "CGS_TRUSTED_PROXIES"):
        assert token in sec

    changelog = _read("CHANGELOG.md")
    section_re = re.compile(r"(?m)^##\s+\[([^\]]+)\]")
    matches = list(section_re.finditer(changelog))
    assert matches, "No release sections found in CHANGELOG.md"
    for idx, m in enumerate(matches):
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(changelog)
        body = changelog[start:end]
        subs = re.findall(r"(?m)^###\s+(.+?)\s*$", body)
        assert len(subs) == len(set(subs)), f"Duplicate Keep-a-Changelog subsections in [{m.group(1)}]: {subs}"


def test_contributor_markdown_links_and_typography() -> None:
    md_link_re = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)")
    html_link_re = re.compile(r"""(?:src|srcset|href)=["']([^"']+)["']""")
    broken: list[str] = []
    for rel in CONTRIB_DOCS:
        doc = ROOT / rel
        assert doc.is_file(), f"Missing contributor doc {rel}"
        text = doc.read_text(encoding="utf-8")
        if rel != "CONTRIBUTING.md":
            assert "\u00b7" not in text and "\u2022" not in text, f"Forbidden middle dot/bullet in {rel}"
        for link in md_link_re.findall(text) + html_link_re.findall(text):
            if link.startswith(("http://", "https://", "mailto:", "data:", "#")):
                continue
            clean = link.split("#", 1)[0].split("?", 1)[0].strip()
            if not clean:
                continue
            if not (doc.parent / clean).resolve().exists():
                broken.append(f"{rel}: broken link '{link}'")
    assert broken == [], "\n".join(broken)


def test_ci_runs_on_every_pull_request_base() -> None:
    m = re.search(r"(?ms)^  pull_request:\n(.*?)^\S", _read(".github/workflows/ci.yml"))
    assert m, "ci.yml has no pull_request trigger"
    assert "branches" not in m.group(1), "pull_request base filter skips PRs stacked on other branches"
