#!/usr/bin/env python3
"""Targeted regression tests for README, GUIDE, API, and JOSS paper accuracy."""

from __future__ import annotations

import ast
import json
import re
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _strip_ts_comments(source: str) -> str:
    """Remove // and /* ... */ comments while preserving string literals."""
    pattern = re.compile(
        r"""('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|//[^\n]*|/\*[\s\S]*?\*/"""
    )
    return pattern.sub(lambda m: m.group(1) or "", source)


def _cli_subcommands() -> list[str]:
    cli_rs = (ROOT / "crates" / "cgs-cli" / "src" / "main.rs").read_text(encoding="utf-8")
    cmd_m = re.search(r"enum Commands\s*\{(.*?)\n\}", cli_rs, re.S)
    assert cmd_m is not None, "Commands enum not found in cgs-cli/src/main.rs"
    variants = re.findall(r"^\s*(?:#\[.*?\]\s*)*([A-Z][A-Za-z0-9]+)\s*(?:\{|\(|,)", cmd_m.group(1), re.M)
    return [re.sub(r"(?<!^)(?=[A-Z])", "-", v).lower() for v in variants]


def _mcp_tools() -> list[str]:
    mcp_py = (ROOT / "python" / "cgs_client" / "cgs_client" / "mcp.py").read_text(encoding="utf-8")
    return list(dict.fromkeys(re.findall(r'"name"\s*:\s*"(halosight_[^"]+)"', mcp_py)))


def _server_toolkit_routes() -> list[str]:
    lib_rs = (ROOT / "crates" / "cgs-server" / "src" / "lib.rs").read_text(encoding="utf-8")
    m_router = re.search(r"pub fn build_router_with_cors_origins.*?\n\}", lib_rs, re.S)
    assert m_router is not None, "build_router_with_cors_origins not found in cgs-server/src/lib.rs"
    return re.findall(r'\.route\(\s*"(/api/toolkits/[^"]+)"', m_router.group(0))


def _ui_audit_invariant_count() -> int:
    audit_src = (ROOT / "scripts" / "audit_ui_invariants.py").read_text(encoding="utf-8")
    tree = ast.parse(audit_src)
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == "main":
            for stmt in node.body:
                if isinstance(stmt, ast.Assign) and any(
                    isinstance(t, ast.Name) and t.id == "checks" for t in stmt.targets
                ):
                    if isinstance(stmt.value, ast.List):
                        return len(stmt.value.elts)
    raise AssertionError("checks list not found in scripts/audit_ui_invariants.py:main")


class TestDocsAccuracy(unittest.TestCase):
    def test_paper_module_modal_server_and_test_counts(self) -> None:
        paper = (ROOT / "paper" / "paper.md").read_text(encoding="utf-8")

        core_lib = (ROOT / "crates" / "cgs-core" / "src" / "lib.rs").read_text(encoding="utf-8")
        pub_mod_count = len(re.findall(r"^pub mod\s+\w+;", core_lib, re.MULTILINE))
        self.assertIn(f"{pub_mod_count} public scientific modules", paper)
        self.assertIn(f"{pub_mod_count} public modules", paper)

        main_ts = _strip_ts_comments((ROOT / "ui" / "src" / "main.ts").read_text(encoding="utf-8"))
        lazy_modal_count = len(re.findall(r"\bcreateLazyModal\s*\(", main_ts))
        self.assertIn(f"{lazy_modal_count} registered interactive studio modals", paper)
        self.assertIn(f"{lazy_modal_count} registered lazy modals", paper)

        server_rs_count = len(list((ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")))
        self.assertIn(f"{server_rs_count}-file Tokio/Axum", paper)

        rust_tests = 0
        for rs in (ROOT / "crates").rglob("*.rs"):
            rust_tests += len(re.findall(r"#\[(?:tokio::)?test\]", rs.read_text(encoding="utf-8", errors="replace")))
        self.assertGreaterEqual(rust_tests, 2000)
        self.assertIn("`2,000+` Rust unit, physics, and full-observatory API contract tests", paper)

        ts_tests = 0
        for ts in (ROOT / "ui" / "src").rglob("*.test.ts"):
            cleaned = _strip_ts_comments(ts.read_text(encoding="utf-8", errors="replace"))
            ts_tests += len(re.findall(r"^\s*(?:await\s+)?(?:it|test)\s*\(", cleaned, re.MULTILINE))
        self.assertGreaterEqual(ts_tests, 900)
        self.assertIn("`900+` TypeScript unit tests", paper)
        ui_audit_count = _ui_audit_invariant_count()
        self.assertIn(f"{ui_audit_count}-invariant static UI/README audits", paper)

    def test_paper_table1_matches_benchmark_summary(self) -> None:
        paper = (ROOT / "paper" / "paper.md").read_text(encoding="utf-8")
        summary_json = json.loads((ROOT / "paper" / "benchmark_summary.json").read_text(encoding="utf-8"))
        by_id = {b["id"]: b["measured_value"] for b in summary_json["benchmarks"]}

        voigt_batch, voigt_norm = [p.strip() for p in by_id["voigt_faddeeva"].split("/")]
        self.assertIn(f"`{voigt_batch}` batch diff / `{voigt_norm}` norm err.", paper)

        mcmc_nh, mcmc_z = [p.strip() for p in by_id["bayesian_mcmc_recovery"].split(",")]
        self.assertIn(f"`{mcmc_nh}` $\\log n_{{\\mathrm{{H}}}}$, `{mcmc_z}` $\\log Z$", paper)

        fft_p, fft_rt = [p.strip() for p in by_id["igm_fft_parseval"].split("/")]
        self.assertIn(f"`{fft_p}` Parseval / `{fft_rt}` round-trip", paper)

        chem_5, chem_cb = [p.strip() for p in by_id["chem_evo_conservation"].split("/")]
        self.assertIn(f"`{chem_5}` 5-res. / `{chem_cb}` closed-box", paper)

        culled, speedup = [p.strip() for p in by_id["spatial_morton_kdtree"].split("/")]
        culled_pct = culled.split()[0]
        speedup_x = speedup.split()[0]
        self.assertIn(f"`{culled_pct}` culled / `{speedup_x}` NN speedup", paper)

    def test_guide_labs_hub_counts_and_46_toolkits(self) -> None:
        guide = (ROOT / "docs" / "GUIDE.md").read_text(encoding="utf-8")
        labs_ts = (ROOT / "ui" / "src" / "data" / "labsHubCatalog.ts").read_text(encoding="utf-8")
        cats = Counter(re.findall(r"category:\s*['\"]([^'\"]+)['\"]", labs_ts))
        total_tools = sum(cats.values())

        self.assertIn(f"Labs Hub ({total_tools} Astrophysics Tools)", guide)
        self.assertIn(f"**{total_tools} astrophysics tools**", guide)
        self.assertIn(f"all {total_tools} Labs Hub tools", guide)
        for stale in ("107", "108", "113"):
            self.assertNotIn(f"all {stale} Labs Hub tools", guide)
        self.assertIn(f"CGM &amp; Spectroscopy (`{cats['cgm-spectroscopy']}` tools)", guide)
        self.assertIn(f"Galaxy, ISM &amp; Stars (`{cats['galaxy-ism']}` tools)", guide)
        self.assertIn(f"High-Energy &amp; Clusters (`{cats['high-energy']}` tools)", guide)
        self.assertIn(f"Cosmology &amp; Exoplanets (`{cats['cosmology-exoplanets']}` tools)", guide)
        self.assertIn(f"Data &amp; Compute (`{cats['data-compute']}` tools)", guide)

        server_slugs = {
            m.group(1)
            for p in (ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")
            for m in re.finditer(r"/api/toolkits/([a-z0-9_-]+)/", p.read_text(encoding="utf-8", errors="replace"))
        }
        self.assertEqual(len(server_slugs), 46)
        self.assertIn("46/46 Dual-Engine", guide)
        self.assertNotIn("47/47 Dual-Engine", guide)

        # Verify all 11 previously omitted toolkits + newest toolkits are documented in GUIDE.md
        for token in (
            "RADEX",
            "Enzo / Grackle",
            "RAMSES",
            "CAMB / CLASS",
            "lenstronomy",
            "emcee / dynesty",
            "AREPO / SubLink",
            "ROCKSTAR",
            "GIZMO / FIRE-2",
            "MESA",
            "SWIFT",
            "GalaPy",
            "rbcodes",
            "galax",
            "halox",
            "DSPS / Diffstar",
            "Powderday / Firefly",
            "grizli",
            "msaexp",
            "pyigm",
            "PIANISTpy",
            "Agama",
            "linetools",
            "RASCAS / COLT",
            "SMART",
            "VoigtFit",
            "THOR",
        ):
            self.assertIn(token, guide, f"Missing toolkit '{token}' in docs/GUIDE.md")

        # Verify pPXF is in CGM & Spectroscopy and pynbody is in Galaxy, ISM & Stars
        cgm_line = next(l for l in guide.splitlines() if "CGM &amp; Spectroscopy (" in l)
        gal_line = next(l for l in guide.splitlines() if "Galaxy, ISM &amp; Stars (" in l)
        self.assertIn("pPXF", cgm_line)
        self.assertNotIn("pPXF", gal_line)
        self.assertIn("pynbody", gal_line)

    def test_citation_cff_parity(self) -> None:
        citation = (ROOT / "CITATION.cff").read_text(encoding="utf-8")
        core_lib = (ROOT / "crates" / "cgs-core" / "src" / "lib.rs").read_text(encoding="utf-8")
        pub_mod_count = len(re.findall(r"^pub mod\s+\w+;", core_lib, re.MULTILINE))
        server_rs_count = len(list((ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")))
        main_ts = _strip_ts_comments((ROOT / "ui" / "src" / "main.ts").read_text(encoding="utf-8"))
        lazy_modal_count = len(re.findall(r"\bcreateLazyModal\s*\(", main_ts))

        labs_ts = (ROOT / "ui" / "src" / "data" / "labsHubCatalog.ts").read_text(encoding="utf-8")
        total_tools = sum(Counter(re.findall(r"category:\s*['\"]([^'\"]+)['\"]", labs_ts)).values())

        self.assertIn(f"{pub_mod_count} public modules", citation)
        self.assertIn(f"{server_rs_count}-file Tokio/Axum", citation)
        self.assertIn(f"{lazy_modal_count} registered lazy-split modals", citation)
        self.assertIn("46 Dual-Engine Astronomy Toolkits", citation)
        self.assertNotIn("47 Dual-Engine Astronomy Toolkits", citation)
        self.assertIn(f"{total_tools} Labs Hub", citation)
        self.assertIn("6-Tab Pro 3D Render Studio", citation)
        self.assertIn("7-Style live-switchable Icon System", citation)

        tk_routes = _server_toolkit_routes()
        cli_names = _cli_subcommands()
        catalog = json.loads((ROOT / "ui" / "src" / "data" / "catalog_901.json").read_text(encoding="utf-8"))
        suite_count = len({entry["suite"] for entry in catalog if isinstance(entry, dict) and entry.get("suite")})
        self.assertIn(f"{len(tk_routes)} /api/toolkits/* dual-engine routes", citation)
        self.assertIn(f"{len(cli_names)}-subcommand headless", citation)
        self.assertIn(f"{suite_count} hosted simulation suites ({len(catalog)} objects)", citation)
        self.assertNotIn("96 /api/toolkits/*", citation)
        self.assertNotIn("30-subcommand", citation)
        self.assertNotIn("11 hosted simulation suites", citation)

    def test_cross_doc_toolkit_and_labs_hub_count_parity(self) -> None:
        labs_ts = (ROOT / "ui" / "src" / "data" / "labsHubCatalog.ts").read_text(encoding="utf-8")
        total_tools = sum(Counter(re.findall(r"category:\s*['\"]([^'\"]+)['\"]", labs_ts)).values())
        server_slugs = {
            m.group(1)
            for p in (ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")
            for m in re.finditer(r"/api/toolkits/([a-z0-9_-]+)/", p.read_text(encoding="utf-8", errors="replace"))
        }
        toolkit_count = len(server_slugs)
        self.assertEqual(toolkit_count, 46)

        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        api_md = (ROOT / "docs" / "API.md").read_text(encoding="utf-8")
        guide = (ROOT / "docs" / "GUIDE.md").read_text(encoding="utf-8")
        deploy = (ROOT / "docs" / "DEPLOYMENT.md").read_text(encoding="utf-8")
        citation = (ROOT / "CITATION.cff").read_text(encoding="utf-8")
        paper = (ROOT / "paper" / "paper.md").read_text(encoding="utf-8")
        py_readme = (ROOT / "python" / "cgs_client" / "README.md").read_text(encoding="utf-8")

        # The README carries no Labs Hub or toolkit counts; a stale one must not come back.
        self.assertNotRegex(readme, r"\d+ Labs Hub|\d+ Dual-Engine")

        self.assertIn(f"**{toolkit_count} Dual-Engine Astronomy Toolkits**", api_md)
        self.assertIn(f"{toolkit_count}/46 Dual-Engine", guide)
        self.assertIn(f"all {toolkit_count} Dual-Engine Astronomy Toolkits", deploy)
        self.assertIn(f"{toolkit_count} Dual-Engine Astronomy Toolkits", citation)
        self.assertIn(f"{total_tools} Labs Hub", citation)
        self.assertIn(f"{total_tools} categorized Labs Hub tools including {toolkit_count} Dual-Engine Astronomy Toolkits", paper)
        self.assertIn(f"across all {toolkit_count} toolkits", paper)
        self.assertIn(f"inside its {total_tools}-tool Labs Hub", paper)
        self.assertNotIn("115-tool Labs Hub", paper)
        self.assertNotIn("47 Dual-Engine", paper)
        self.assertIn(f"**{toolkit_count} Dual-Engine Astronomy Toolkits:**", py_readme)
        self.assertIn(f"any of the {toolkit_count} Dual-Engine Toolkits", py_readme)
        self.assertIn(f"all {toolkit_count} canonical slugs", py_readme)

    def test_api_md_46_toolkits_cli_and_mcp_parity(self) -> None:
        api_md = (ROOT / "docs" / "API.md").read_text(encoding="utf-8")

        # 1. All 46 canonical toolkit slugs from Python SDK
        sdk_py = (ROOT / "python" / "cgs_client" / "cgs_client" / "client.py").read_text(encoding="utf-8")
        slugs_m = re.search(r"CANONICAL_TOOLKIT_SLUGS.*?=\s*[\(\[](.*?)[\)\]]", sdk_py, re.S)
        self.assertIsNotNone(slugs_m)
        slugs = [a or b for a, b in re.findall(r'"([^"]+)"|\'([^\']+)\'', slugs_m.group(1))]
        self.assertEqual(len(slugs), 46)
        for slug in slugs:
            self.assertIn(f"`{slug}`", api_md, f"Missing toolkit slug '{slug}' in docs/API.md")

        # 2. All 31 cgs-cli Commands variants
        cli_names = _cli_subcommands()
        self.assertEqual(len(cli_names), 31)
        for cli_name in cli_names:
            self.assertIn(f"cgs {cli_name}", api_md, f"Missing CLI subcommand 'cgs {cli_name}' in docs/API.md")

        # 3. All 49 unique MCP server tools
        mcp_tools = _mcp_tools()
        self.assertEqual(len(mcp_tools), 49)
        for tool in mcp_tools:
            self.assertIn(f"`{tool}`", api_md, f"Missing MCP tool '{tool}' in docs/API.md")

        # 4. All mounted /api/toolkits/* routes and 6 upstream-capable toolkit endpoints
        tk_routes = _server_toolkit_routes()
        self.assertEqual(len(tk_routes), 107)
        self.assertIn(f"**{len(tk_routes)} HTTP routes**", api_md)
        extra_routes = [r for r in tk_routes if not r.endswith("/status") and not r.endswith("/run")]
        self.assertEqual(len(extra_routes), 15)
        for route in extra_routes:
            self.assertIn(route, api_md, f"Missing toolkit route '{route}' in docs/API.md")

        guide_md = (ROOT / "docs" / "GUIDE.md").read_text(encoding="utf-8")
        matrix_md = (ROOT / "docs" / "TOOLKIT_UPSTREAM_MATRIX.md").read_text(encoding="utf-8")
        docs_html = (ROOT / "docs-site" / "index.html").read_text(encoding="utf-8")
        for label, content in (
            ("docs/API.md", api_md),
            ("docs/GUIDE.md", guide_md),
            ("docs/TOOLKIT_UPSTREAM_MATRIX.md", matrix_md),
            ("docs-site/index.html", docs_html),
        ):
            self.assertNotIn("only pyneb and rbcodes", content.lower(), f"Stale upstream claim in {label}")
            for tk in ("pyneb", "rbcodes", "lenstronomy", "ppxf", "radex", "phoebe"):
                self.assertIn(tk, content, f"Missing upstream-capable toolkit '{tk}' in {label}")

        # All upstream-capable /api/toolkits/<slug>/run endpoints must be listed in docs/API.md & docs-site/index.html
        upstream_run_toolkits = (
            "pyneb",
            "rbcodes",
            "lenstronomy",
            "ppxf",
            "radex",
            "phoebe",
            "colossus",
            "pyigm",
            "rebound",
            "grizli",
            "powderday",
            "camb-class",
            "rockstar",
            "rascas",
        )
        api_tk_block = api_md.split("## 3C. Dual-Engine Astronomy Toolkits", 1)[1].split("## 4.", 1)[0]
        docs_tk_block = docs_html.split('id="dual-engine-toolkits"', 1)[1].split('<div class="table-wrap">', 1)[0]
        for tk in upstream_run_toolkits:
            self.assertIn(f"`{tk}`", api_tk_block, f"Missing upstream-capable /run toolkit '{tk}' in docs/API.md 3C")
            self.assertIn(f"<code>{tk}</code>", docs_tk_block, f"Missing upstream-capable /run toolkit '{tk}' in docs-site")

        # CLOUDY c17.03 / c23.01 model parameter parity in docs/API.md Section 2
        self.assertNotIn("## 2. Physics, CLOUDY c17.03 & Kinematics Endpoints", api_md)
        for endpoint in ("/api/cloudy/ion-fractions", "/api/cloudy/emissivities"):
            row = next(l for l in api_md.splitlines() if f"`{endpoint}`" in l)
            self.assertIn("model=c17-fg11", row, f"{endpoint} row in docs/API.md must document ?model=c17-fg11|c23-fg20")
            self.assertIn("c23-fg20", row, f"{endpoint} row in docs/API.md must document c23-fg20")

    def test_render_studio_and_icon_styles_documented(self) -> None:
        guide = (ROOT / "docs" / "GUIDE.md").read_text(encoding="utf-8")

        for tab in ("Volume", "Stars", "Camera", "Post-FX", "Slice", "Presets"):
            self.assertIn(tab, guide, f"Missing Render Studio tab '{tab}' in docs/GUIDE.md")

        ss = (ROOT / "ui" / "src" / "state" / "settingsStore.ts").read_text(encoding="utf-8")
        m = re.search(r"ICON_STYLE_OPTIONS.*?=\s*\[(.*?)\];", ss, re.S)
        self.assertIsNotNone(m)
        labels = re.findall(r"label:\s*'([^']+)'", m.group(1))
        self.assertEqual(len(labels), 7)
        for label in labels:
            self.assertIn(label, guide, f"Missing icon style '{label}' in docs/GUIDE.md")

    def test_guide_four_workspace_tabs_and_shortcuts(self) -> None:
        guide = (ROOT / "docs" / "GUIDE.md").read_text(encoding="utf-8")
        router = (ROOT / "ui" / "src" / "state" / "workspaceRouter.ts").read_text(encoding="utf-8")

        for label in ("3D View", "2D Maps", "Spectra", "Studio"):
            self.assertIn(f"label: '{label}'", router)
            self.assertIn(f"**{label}", guide)

        for idx in range(1, 5):
            self.assertIn(f"Alt+Shift+{idx}", guide)
        self.assertIn("`Alt+Shift+1` / `2` / `3` / `4`", guide)

    def test_api_vo_citations_halosight_branding(self) -> None:
        api_md = (ROOT / "docs" / "API.md").read_text(encoding="utf-8")
        citations_line = next(l for l in api_md.splitlines() if "`/api/vo/citations`" in l)
        self.assertIn("HaloSight", citations_line)
        self.assertNotIn("Cosmic Gas Studio", citations_line)

    def test_paper_bib_and_benchmark_summary_citations(self) -> None:
        paper = (ROOT / "paper" / "paper.md").read_text(encoding="utf-8")
        bib = (ROOT / "paper" / "paper.bib").read_text(encoding="utf-8")
        summary_md = (ROOT / "paper" / "benchmark_summary.md").read_text(encoding="utf-8")
        summary_json = json.loads((ROOT / "paper" / "benchmark_summary.json").read_text(encoding="utf-8"))

        bib_keys = set(re.findall(r"@\w+\{([^,\s]+),", bib))
        cited_keys = set(re.findall(r"@([A-Za-z0-9_:-]+)", paper)) & bib_keys
        unused = bib_keys - cited_keys
        self.assertEqual(unused, set(), f"Unused BibTeX entries found: {sorted(unused)}")
        self.assertNotIn("Chatzikos2023", bib_keys)

        n = len(cited_keys)
        self.assertIn(f"JOSS Citations Resolved:** `{n} / {n}` (0 unresolved)", summary_md)
        pv = summary_json["paper_validation"]
        self.assertEqual(pv["cited_count"], n)
        self.assertEqual(pv["bib_entries_count"], n)
        self.assertEqual(pv["unresolved_citations"], [])
        self.assertEqual(pv["unused_bib_entries"], [])

    def test_readme_media_all_present_and_used(self) -> None:
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        used = set(re.findall(r"""(?:src|srcset)=["'](docs/readme/[^"']+)["']""", readme))
        on_disk = {f"docs/readme/{p.name}" for p in (ROOT / "docs" / "readme").iterdir()}
        self.assertEqual(sorted(used - on_disk), [], "README references missing media")
        self.assertEqual(sorted(on_disk - used), [], "docs/readme has media the README does not use")
        for name in on_disk:
            self.assertLessEqual((ROOT / name).stat().st_size, 10 * 1024 * 1024, f"{name} is over 10 MB")
        other_media = set(re.findall(r"""(?:src|srcset)=["']((?:docs/media|assets/diagrams)/[^"']+)["']""", readme))
        self.assertIn("docs/media/halosight-icon.png", other_media)
        self.assertIn("assets/diagrams/architecture.svg", other_media)
        for rel in sorted(other_media):
            p = ROOT / rel
            self.assertTrue(p.is_file(), f"README references missing media '{rel}'")
            self.assertLessEqual(p.stat().st_size, 10 * 1024 * 1024, f"{rel} is over 10 MB")

    def test_all_relative_markdown_links_resolve(self) -> None:
        md_link_re = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)")
        html_link_re = re.compile(r"""(?:src|srcset|href)=["']([^"']+)["']""")
        docs = sorted(
            list(ROOT.glob("*.md"))
            + list((ROOT / "docs").glob("*.md"))
            + list((ROOT / "paper").glob("*.md"))
        )
        broken: list[str] = []
        for doc in docs:
            text = doc.read_text(encoding="utf-8")
            for link in md_link_re.findall(text) + html_link_re.findall(text):
                if link.startswith(("http://", "https://", "mailto:", "data:", "#")):
                    continue
                clean = link.split("#", 1)[0].split("?", 1)[0].strip()
                if not clean:
                    continue
                target = (doc.parent / clean).resolve()
                if not target.exists():
                    broken.append(f"{doc.relative_to(ROOT)}: broken link '{link}'")
        self.assertEqual(broken, [], "\n".join(broken))

    def test_docs_site_completeness_and_zero_cdn(self) -> None:
        docs_dir = ROOT / "docs-site"
        index_html = (docs_dir / "index.html").read_text(encoding="utf-8")
        styles_css = (docs_dir / "styles.css").read_text(encoding="utf-8")
        docs_js = (docs_dir / "docs.js").read_text(encoding="utf-8")

        # Zero external CDN dependencies and zero forbidden middle dots
        for name, content in (
            ("index.html", index_html),
            ("styles.css", styles_css),
            ("docs.js", docs_js),
        ):
            self.assertNotIn("\u00b7", content, f"Forbidden middle dot in docs-site/{name}")
            self.assertNotIn("\u2022", content, f"Forbidden bullet in docs-site/{name}")
            for cdn in ("cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com", "fonts.googleapis.com"):
                self.assertNotIn(cdn, content, f"External CDN '{cdn}' found in docs-site/{name}")

        # Verify all required documentation domains (including Wave 86A macOS & Offline-Pack guides) are present
        self.assertNotRegex(index_html, r"\btitle=", "Raw HTML title= attribute found in docs-site/index.html")
        for marker in (
            "Getting Started",
            "macos-desktop-install",
            "./scripts/build-macos-dmg.sh",
            "xattr -cr",
            "offline-packs-lod",
            "CGSPACK1",
            ".cgs-pack",
            "scripts/build_offline_preview_pack.py",
            "cgs serve --snapshot demo-cgm",
            "Hugging Face",
            "ASU Sol",
            "3D Render Studio",
            "2D Maps",
            "yt",
            "46 Dual-Engine",
            "Astro-Orca",
            "cgs_client",
            "cgs-cli",
            "MCP",
            "REST API",
            ".halosight.json",
            "Golden Science",
            # Wave 93C: Astro-3DGS & CGSSPLT1, yt 2D Maps + DS9 .reg + Blink, Literature + CLOUDY c23.01 + IFU
            "astro-3dgs",
            "astro-3dgs-physics",
            "cgssplt1-packs",
            "CGSSPLT1",
            "Beer-Lambert",
            "strictly training-free",
            "real-time 3D and 2D rendering only",
            "native simulation particles and Voronoi cells",
            "modeling degeneracy",
            "maps-ds9-blink",
            "yt-2d-maps",
            "ds9-regions-blink",
            "ProjectionPlot",
            "SlicePlot",
            "DS9 v4.1",
            "Frame Blink",
            "literature-cloudy-ifu",
            "literature-table-ingestion",
            "cloudy-c23-grid",
            "multi-instrument-ifu",
            "c23.01",
            "grid_ions.hdf5",
            "/api/science/synthetic-ifu",
            "exposure_time_s",
            "JWST/NIRSpec",
            "XRISM/Resolve",
        ):
            self.assertIn(marker, index_html, f"Missing '{marker}' in docs-site/index.html")

        # Verify rejected inaccurate docs claims remain absent
        for forbidden in (
            "Analytical 1D Sightlines",
            "custom camera axes",
            "single-step forward/backward",
            '"snr":20.0',
        ):
            self.assertNotIn(forbidden, index_html, f"Inaccurate claim '{forbidden}' found in docs-site/index.html")

        # Verify zero emojis in docs-site assets
        emoji_re = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")
        for name, content in (
            ("index.html", index_html),
            ("styles.css", styles_css),
            ("docs.js", docs_js),
        ):
            self.assertIsNone(emoji_re.search(content), f"Emoji character found in docs-site/{name}")

        # Verify Wave 93C search normalization helper is wired in docs.js
        self.assertIn("normalizeSearchText", docs_js)
        self.assertIn("search: (query) => searchEntries(query, searchIndex)", docs_js)

        # Verify CLI (31) and MCP (49) parity, internal #anchor targets, unique IDs, and session bundle attribution
        cli_names = _cli_subcommands()
        self.assertEqual(len(cli_names), 31)
        self.assertIn("cgs-cli (31 Subcommands)", index_html)
        self.assertIn('<div class="stat-value">31</div>', index_html)
        self.assertIn("All 31 cgs-cli subcommands", index_html)
        for cli_name in cli_names:
            self.assertIn(f'<span class="tag">{cli_name}</span>', index_html, f"Missing CLI tag '{cli_name}' in docs-site/index.html")

        mcp_tools = _mcp_tools()
        self.assertEqual(len(mcp_tools), 49)
        self.assertIn("MCP Server (49 Tools)", index_html)
        self.assertIn('<div class="stat-value">49</div>', index_html)
        self.assertIn("49 HaloSight MCP tools", index_html)
        self.assertIn("All 49 MCP server tools", index_html)
        for tool in mcp_tools:
            self.assertIn(f'<span class="tag">{tool}</span>', index_html, f"Missing MCP tag '{tool}' in docs-site/index.html")

        ids = re.findall(r'\bid="([^"]+)"', index_html)
        dups = {k: v for k, v in Counter(ids).items() if v > 1}
        self.assertEqual(dups, {}, f"Duplicate HTML IDs in docs-site/index.html: {dups}")
        id_set = set(ids)
        missing_anchors = [h for h in re.findall(r'href="#([^"]+)"', index_html) if h not in id_set]
        self.assertEqual(missing_anchors, [], f"Unresolved #anchor links in docs-site/index.html: {missing_anchors}")

        paper_pkg_block = index_html.split('id="paper-packages"', 1)[1].split('id="golden-benchmarks"', 1)[0]
        self.assertIn("halosight.workspace-session", paper_pkg_block)
        self.assertIn("CgsSessionBundleV1", paper_pkg_block)
        self.assertIn(".cgs.json", paper_pkg_block)

    def test_docs_site_toolkit_routes_sdk_and_benchmark_parity(self) -> None:
        import ast
        import html as html_mod

        index_html = (ROOT / "docs-site" / "index.html").read_text(encoding="utf-8")

        # 1. All 46 canonical toolkit slugs in docs-site/index.html
        sdk_py = (ROOT / "python" / "cgs_client" / "cgs_client" / "client.py").read_text(encoding="utf-8")
        slugs_m = re.search(r"CANONICAL_TOOLKIT_SLUGS.*?=\s*[\(\[](.*?)[\)\]]", sdk_py, re.S)
        self.assertIsNotNone(slugs_m)
        slugs = [a or b for a, b in re.findall(r'"([^"]+)"|\'([^\']+)\'', slugs_m.group(1))]
        self.assertEqual(len(slugs), 46)
        for slug in slugs:
            self.assertIn(f"<code>{slug}</code>", index_html, f"Missing toolkit slug '{slug}' in docs-site/index.html")

        # 2. All REST/WS routes in #rest-api table exist in cgs-server
        rest_block = index_html.split('id="rest-api"', 1)[1].split("</table>", 1)[0]
        documented_routes = [html_mod.unescape(r) for r in re.findall(r"<code>(/(?:api|ws)/[^<]+)</code>", rest_block)]
        self.assertGreaterEqual(len(documented_routes), 15)
        server_src = "\n".join(
            p.read_text(encoding="utf-8", errors="replace")
            for p in (ROOT / "crates" / "cgs-server" / "src").rglob("*.rs")
        )
        for route in documented_routes:
            if "<slug>" in route:
                self.assertTrue("/api/toolkits/" in server_src)
                continue
            self.assertTrue(
                f'"{route}"' in server_src,
                f"Documented REST/WS route '{route}' in docs-site/index.html not found in cgs-server",
            )

        # 3. Python SDK snippet parses and uses valid VoigtFit preset_id / schema
        py_m = re.search(
            r'<div class="code-block" data-lang="python">\s*<pre><code>([\s\S]*?)</code></pre>',
            index_html,
        )
        self.assertIsNotNone(py_m, "Missing Python SDK snippet in docs-site/index.html")
        tree = ast.parse(py_m.group(1))
        voigtfit_rs = (ROOT / "crates" / "cgs-core" / "src" / "voigtfit_toolkit.rs").read_text(encoding="utf-8")
        preset_m = re.search(r"VOIGTFIT_PRESET_IDS:\s*&\[&str\]\s*=\s*&\[(.*?)\];", voigtfit_rs, re.S)
        self.assertIsNotNone(preset_m)
        valid_presets = set(re.findall(r'"([^"]+)"', preset_m.group(1)))
        raw_struct_m = re.search(r"struct RawVoigtfitToolkitRequest\s*\{(.*?)\}", voigtfit_rs, re.S)
        self.assertIsNotNone(raw_struct_m)
        valid_fields = set(re.findall(r"^\s*([a-z0-9_]+):", raw_struct_m.group(1), re.M))

        saw_voigtfit = False
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id == "cgs"
                and node.func.attr == "toolkit_run"
                and len(node.args) >= 2
            ):
                if ast.literal_eval(node.args[0]) == "voigtfit":
                    saw_voigtfit = True
                    payload = ast.literal_eval(node.args[1])
                    self.assertIsInstance(payload, dict)
                    for key in payload:
                        self.assertIn(key, valid_fields)
                    self.assertIn(payload.get("preset_id"), valid_presets)
        self.assertTrue(saw_voigtfit, "docs-site/index.html must exercise valid voigtfit toolkit_run payload")

        # 4. Benchmark counts match #[test] functions in golden_science_benchmarks.rs & golden_toolkits_benchmarks.rs
        golden_sci_count = len(
            re.findall(
                r"#\[(?:tokio::)?test\]",
                (ROOT / "crates" / "cgs-core" / "tests" / "golden_science_benchmarks.rs").read_text(encoding="utf-8"),
            )
        )
        golden_tk_count = len(
            re.findall(
                r"#\[(?:tokio::)?test\]",
                (ROOT / "crates" / "cgs-core" / "tests" / "golden_toolkits_benchmarks.rs").read_text(encoding="utf-8"),
            )
        )
        self.assertIn(f"{golden_sci_count} Golden Science Benchmarks", index_html)
        self.assertIn(f'<div class="stat-value">{golden_sci_count} (&lt;1%)</div>', index_html)
        self.assertIn(f"{golden_sci_count} Golden Science Validation Benchmarks", index_html)
        self.assertIn(f"{golden_tk_count} dedicated toolkit golden benchmarks", index_html)

        # 5. External https:// links include target="_blank" and rel="noopener noreferrer"
        ext_links = re.findall(r'<a\b[^>]*href="https://[^"]*"[^>]*>', index_html)
        self.assertGreaterEqual(len(ext_links), 2)
        for tag in ext_links:
            self.assertIn('target="_blank"', tag, f"External link missing target=_blank: {tag}")
            self.assertIn('rel="noopener noreferrer"', tag, f"External link missing rel=noopener noreferrer: {tag}")

    def test_useofdata_and_license_cloudy_provenance(self) -> None:
        lic = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("MIT License", lic)
        self.assertLessEqual(len(lic.splitlines()), 25, "LICENSE should stay pure MIT so GitHub detects MIT")

        meta = json.loads(
            (ROOT / "crates" / "cgs-core" / "data" / "cloudy_ions_c23_fg20_meta.json").read_text(encoding="utf-8")
        )
        c23_ver = meta["provenance"]["cloudy_version"]
        self.assertEqual(c23_ver, "c23.01")

        useofdata = (ROOT / "USEOFDATA.md").read_text(encoding="utf-8")
        for marker in (
            "c17.03",
            "c23.01",
            "Chatzikos",
            "FG11",
            "FG20",
            "cloudy_ions_16_c23_fg20.bin",
            "10.1093/mnras/staa302",
        ):
            self.assertIn(marker, useofdata, f"Missing '{marker}' in USEOFDATA.md")

    def test_ac_astro3dgs_manuscript_matches_webgpu_and_range_streaming(self) -> None:
        manuscript = (ROOT / "paper" / "ac_astro3dgs" / "manuscript.tex").read_text(encoding="utf-8")
        webgpu_js = (ROOT / "portals" / "shared" / "js" / "gaussianSplatWebGPU.js").read_text(encoding="utf-8")
        stage_js = (ROOT / "portals" / "shared" / "js" / "astroSplatStageController.js").read_text(encoding="utf-8")

        stride_f32 = re.search(r"ASTRO_SPLAT_STORAGE_STRIDE_F32\s*=\s*(\d+)", webgpu_js)
        proj_bytes = re.search(r"ASTRO_SPLAT_PROJECTED_STRIDE_BYTES\s*=\s*(\d+)", webgpu_js)
        self.assertIsNotNone(stride_f32)
        self.assertIsNotNone(proj_bytes)
        storage_bytes = int(stride_f32.group(1)) * 4
        projected_bytes = int(proj_bytes.group(1))

        self.assertIn(f"{storage_bytes}-byte aligned storage records", manuscript)
        self.assertIn(f"{stride_f32.group(1)} x f32", manuscript)
        self.assertIn(f"{projected_bytes}-byte", manuscript)
        self.assertIn("/api/splats/range", stage_js)
        self.assertIn("/api/splats/range", manuscript)
        self.assertIn("payloadCrc32", manuscript)
        self.assertNotIn("payload CRC32 at header offset~32", manuscript)
        self.assertNotIn("pre-colored \\texttt{16 x f32}", manuscript)

    def test_docs_site_docker_envs_voigtfit_c23_and_benchmark_counts(self) -> None:
        index_html = (ROOT / "docs-site" / "index.html").read_text(encoding="utf-8")

        # 1. Docker quickstart must not fail closed on CGS_BIND=0.0.0.0:8790 without CGS_AUTH_TOKEN
        dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn('CGS_BIND="0.0.0.0:8790"', dockerfile)
        docker_block = index_html.split('id="install-docker"', 1)[1].split('id="install-hpc"', 1)[0]
        self.assertIn("CGS_AUTH_TOKEN", docker_block)
        self.assertIn("Authorization: Bearer $CGS_AUTH_TOKEN", docker_block)
        self.assertIn("CGS_ALLOW_UNAUTHENTICATED_REMOTE=1", docker_block)

        # 2. Managed uv env groups + Analytical Preview fallback in docs-site
        envs_dir = ROOT / "toolkits" / "envs"
        env_groups = sorted(p.name for p in envs_dir.iterdir() if p.is_dir())
        self.assertEqual(env_groups, ["cgm", "cigale", "dyn", "jax", "ppxf", "radex", "sed"])
        tk_block = index_html.split('id="dual-engine-toolkits"', 1)[1].split('id="literature-cloudy-ifu"', 1)[0]
        for grp in env_groups:
            self.assertIn(f"<code>{grp}</code>", tk_block, f"Missing managed uv env '{grp}' in docs-site")
        self.assertIn("Analytical Preview", tk_block)

        # 3. Embedded CLOUDY c23.01 / FG20 LUT (not approximate)
        cloudy_block = index_html.split('id="cloudy-c23-grid"', 1)[1].split('id="multi-instrument-ifu"', 1)[0]
        self.assertNotIn("approximate", cloudy_block.lower())
        self.assertIn("cloudy_ions_16_c23_fg20.bin", cloudy_block)
        self.assertNotIn("civ_doublet", index_html)

    def test_changelog_no_duplicate_bullets_or_1864_across_releases(self) -> None:
        changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        bullets = [line.strip() for line in changelog.splitlines() if line.strip().startswith("- **")]
        dup_bullets = {b: c for b, c in Counter(bullets).items() if c > 1}
        self.assertEqual(dup_bullets, {}, f"Duplicate CHANGELOG bullets found: {list(dup_bullets.keys())}")

        sections = re.split(r"^##\s+\[([^\]]+)\]", changelog, flags=re.MULTILINE)
        # sections = [preamble, heading1, body1, heading2, body2, ...]
        sections_with_1864 = [
            sections[i] for i in range(1, len(sections), 2) if "#1864" in sections[i + 1]
        ]
        self.assertEqual(
            sections_with_1864,
            ["Unreleased"],
            f"PR #1864 should appear only under [Unreleased], found in: {sections_with_1864}",
        )


if __name__ == "__main__":
    unittest.main()
