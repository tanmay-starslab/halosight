#!/usr/bin/env python3
"""Unit tests for scripts/verify_release_readiness.py (Wave-78D)."""

from __future__ import annotations

import json
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_release_readiness as vrr  # noqa: E402


def _scaffold_valid_repo(tmp: Path, version: str = "0.6.0") -> Path:
    """Create a minimal valid HaloSight repository layout inside tmp."""
    files = {
        "Cargo.toml": f'[workspace]\n[workspace.package]\nversion = "{version}"\n',
        "Cargo.lock": (
            f'[[package]]\nname = "cgs-cli"\nversion = "{version}"\n\n'
            f'[[package]]\nname = "cgs-core"\nversion = "{version}"\n\n'
            f'[[package]]\nname = "cgs-server"\nversion = "{version}"\n'
        ),
        "ui/package.json": json.dumps({"name": "halosight-ui", "version": version}),
        "src-tauri/tauri.conf.json": json.dumps({"productName": "HaloSight", "version": version}),
        "src-tauri/Cargo.lock": (
            f'[[package]]\nname = "cgs-core"\nversion = "{version}"\n\n'
            f'[[package]]\nname = "cgs-server"\nversion = "{version}"\n\n'
            f'[[package]]\nname = "halosight-desktop"\nversion = "{version}"\n'
        ),
        "python/cgs_client/pyproject.toml": f'[project]\nname = "cgs-client"\nversion = "{version}"\n',
        "python/cgs_client/cgs_client/__init__.py": f'__version__ = "{version}"\n',
        "python/cgs_client/cgs_client/client.py": "class CgsClient:\n    pass\n",
        "Dockerfile": "FROM scratch\n",
        ".dockerignore": ".git\ntarget\n",
        "packaging/halosight.def": f"Bootstrap: docker\n%labels\n    Version {version}\n",
        "scripts/halosight-hpc": "#!/usr/bin/env bash\necho ok\n",
        "docs/DEPLOYMENT.md": "# Deployment\n",
        "docs/GUIDE.md": f"# HaloSight — User Guide (v{version})\n",
        "docs-site/index.html": (
            f'<span class="brand-badge">v{version}</span>\n'
            f"<span>HaloSight v{version} | Docs</span>\n"
        ),
        "paper/paper.md": (
            f"**HaloSight** (v{version}, MIT License)\n"
            f"Table 1 summarizes metrics on HaloSight v{version}.\n"
        ),
        "README.md": f"  version      = {{{version}}},\n",
        "CITATION.cff": f'cff-version: 1.2.0\nversion: "{version}"\n',
        ".zenodo.json": json.dumps({"title": "HaloSight", "version": version}),
        "src-tauri/Cargo.toml": f'[package]\nname = "halosight-desktop"\nversion = "{version}"\n',
        "python/cgs_client/cgs_client/mcp.py": f'SERVER_VERSION = "{version}"\n',
        "scripts/cgs_live_client.py": f'SDK_VERSION = "{version}"\n',
        "ui/src/data/catalog.ts": f"export const APP_VERSION = '{version}';\n",
        "LICENSE": "MIT License\n",
        "CHANGELOG.md": (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "### Added\n- Release verifier.\n\n"
            f"## [{version}] - 2026-04-01\n\n"
            "### Added\n- Initial HaloSight release.\n\n"
            f"[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v{version}...HEAD\n"
            f"[{version}]: https://github.com/tanmay-starslab/halosight/releases/tag/v{version}\n"
        ),
        "crates/cgs-core/src/lib.rs": "pub fn compute() -> f64 { 42.0 }\n",
        "src-tauri/src/main.rs": "fn main() {}\n",
        "ui/src/components/LocalDataBrowserModal.ts": (
            'export const btn = `<button data-tip-title="Open" data-tip="Open local file">Open</button>`;\n'
        ),
    }
    for rel, content in files.items():
        path = tmp / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    hpc = tmp / "scripts" / "halosight-hpc"
    hpc.chmod(hpc.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return tmp


class TestVerifyReleaseReadiness(unittest.TestCase):
    def test_real_repository_passes_all_checks(self) -> None:
        report = vrr.run_all_checks(ROOT)
        self.assertTrue(report["passed"], f"Real repo failed release readiness: {json.dumps(report, indent=2)}")
        self.assertEqual(report["total_checks"], 4)
        self.assertEqual(report["total_violations"], 0)

    def test_cli_invocation_on_real_repo_exits_zero_and_emits_json(self) -> None:
        proc = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "verify_release_readiness.py"), "--json"],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"CLI failed:\nstdout={proc.stdout}\nstderr={proc.stderr}")
        payload = json.loads(proc.stdout)
        self.assertTrue(payload["passed"])
        self.assertEqual(payload["total_violations"], 0)

    def test_detects_todo_fixme_and_unimplemented_in_prod_code(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            (repo / "crates/cgs-core/src/lib.rs").write_text(
                "pub fn broken() {\n    // TODO: finish this\n    unimplemented!()\n}\n",
                encoding="utf-8",
            )
            (repo / "ui/src/main.ts").write_text(
                "// FIXME: clean up\nexport const x = 1;\n",
                encoding="utf-8",
            )
            # Test files should be ignored
            test_ts = repo / "ui/src/components/__tests__/demo.test.ts"
            test_ts.parent.mkdir(parents=True, exist_ok=True)
            test_ts.write_text("// TODO: allowed in tests\n", encoding="utf-8")

            _, violations = vrr.check_no_placeholders_in_prod(repo)
            self.assertEqual(len(violations), 3, f"Expected 3 violations, got: {violations}")
            joined = "\n".join(violations)
            self.assertIn("TODO", joined)
            self.assertIn("unimplemented!()", joined)
            self.assertIn("FIXME", joined)
            self.assertNotIn("demo.test.ts", joined)

    def test_ignores_cfg_test_block_in_rust_and_resumes_scanning_after(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            (repo / "crates/cgs-core/src/lib.rs").write_text(
                "pub fn ok() -> i32 { 1 }\n\n"
                "#[cfg(test)]\n"
                "fn test_only_helper() -> &'static str {\n"
                '    // TODO: allowed inside #[cfg(test)] item\n'
                '    "}"\n'
                "}\n\n"
                "pub fn prod_after_test_helper() -> i32 {\n"
                "    // TODO: must be caught after #[cfg(test)] item ends\n"
                "    2\n"
                "}\n",
                encoding="utf-8",
            )
            _, violations = vrr.check_no_placeholders_in_prod(repo)
            self.assertEqual(len(violations), 1, f"Expected 1 violation after #[cfg(test)] item, got: {violations}")
            self.assertIn("crates/cgs-core/src/lib.rs:10", violations[0])

    def test_detects_placeholders_in_src_tauri_and_python_sdk_and_handles_raw_strings_and_block_comments(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            (repo / "src-tauri/src/main.rs").write_text(
                "#[cfg(test)]\n"
                "mod tests {\n"
                '    fn raw() -> &\'static str { r#"}\\""# }\n'
                "    /* outer /* nested } */ /* TODO: in comment */ */\n"
                "    fn test_case() { /* unimplemented!() */ }\n"
                "}\n\n"
                "fn run_desktop() {\n"
                "    // FIXME: remove desktop stub\n"
                "}\n",
                encoding="utf-8",
            )
            (repo / "python/cgs_client/cgs_client/client.py").write_text(
                "class CgsClient:\n"
                "    # TODO: finish python client helper\n"
                "    pass\n",
                encoding="utf-8",
            )
            _, violations = vrr.check_no_placeholders_in_prod(repo)
            joined = "\n".join(violations)
            self.assertEqual(len(violations), 2, f"Expected 2 violations, got: {violations}")
            self.assertIn("src-tauri/src/main.rs:9", joined)
            self.assertIn("python/cgs_client/cgs_client/client.py:2", joined)

    def test_strip_rust_code_line_raw_strings_and_block_comments(self) -> None:
        code, depth = vrr._strip_rust_code_line('let s = r#"}{\\"#; /* start', 0)
        self.assertEqual(depth, 1)
        self.assertNotIn("{", code)
        self.assertNotIn("}", code)
        code2, depth2 = vrr._strip_rust_code_line("still comment } */ fn ok() {}", depth)
        self.assertEqual(depth2, 0)
        self.assertEqual(code2.strip(), "fn ok() {}")

    def test_detects_missing_packaging_artifact_and_version_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td), version="0.6.0")
            (repo / "packaging/halosight.def").unlink()
            (repo / "ui/package.json").write_text(json.dumps({"name": "halosight-ui", "version": "0.5.9"}), encoding="utf-8")
            (repo / "python/cgs_client/cgs_client/__init__.py").write_text('__version__ = "0.5.8"\n', encoding="utf-8")

            _, violations = vrr.check_packaging_artifacts(repo)
            joined = "\n".join(violations)
            self.assertIn("packaging/halosight.def", joined)
            self.assertIn("ui/package.json version (0.5.9) != Cargo.toml (0.6.0)", joined)
            self.assertIn(
                "python/cgs_client/cgs_client/__init__.py __version__ (0.5.8) != Cargo.toml (0.6.0)",
                joined,
            )

    def test_detects_version_drift_in_extended_manifests_and_docs(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td), version="0.8.2")
            (repo / "src-tauri/Cargo.toml").write_text('[package]\nversion = "0.8.1"\n', encoding="utf-8")
            (repo / ".zenodo.json").write_text(json.dumps({"version": "0.8.0"}), encoding="utf-8")
            (repo / "packaging/halosight.def").write_text("%labels\n    Version 0.8.0\n", encoding="utf-8")
            (repo / "python/cgs_client/cgs_client/mcp.py").write_text('SERVER_VERSION = "0.8.0"\n', encoding="utf-8")
            (repo / "scripts/cgs_live_client.py").write_text('SDK_VERSION = "0.8.0"\n', encoding="utf-8")
            (repo / "ui/src/data/catalog.ts").write_text("export const APP_VERSION = '0.8.0';\n", encoding="utf-8")
            (repo / "docs/GUIDE.md").write_text("# HaloSight — User Guide (v0.8.0)\n", encoding="utf-8")
            (repo / "docs-site/index.html").write_text(
                '<span class="brand-badge">v0.8.0</span>\nHaloSight v0.8.0 |\n',
                encoding="utf-8",
            )

            _, violations = vrr.check_packaging_artifacts(repo)
            joined = "\n".join(violations)
            for expected_file in (
                "src-tauri/Cargo.toml",
                ".zenodo.json",
                "packaging/halosight.def",
                "python/cgs_client/cgs_client/mcp.py",
                "scripts/cgs_live_client.py",
                "ui/src/data/catalog.ts",
                "docs/GUIDE.md",
                "docs-site/index.html",
            ):
                self.assertIn(expected_file, joined)

    def test_detects_stale_lockfiles_paper_readme_and_non_executable_hpc(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td), version="0.8.2")
            (repo / "Cargo.lock").write_text('[[package]]\nname = "cgs-core"\nversion = "0.8.1"\n', encoding="utf-8")
            (repo / "src-tauri/Cargo.lock").write_text(
                '[[package]]\nname = "halosight-desktop"\nversion = "0.8.1"\n',
                encoding="utf-8",
            )
            (repo / "paper/paper.md").write_text("**HaloSight** (v0.8.1, MIT)\nHaloSight v0.8.1.\n", encoding="utf-8")
            (repo / "README.md").write_text("  version      = {0.8.1},\n", encoding="utf-8")
            hpc = repo / "scripts" / "halosight-hpc"
            hpc.chmod(0o644)

            _, violations = vrr.check_packaging_artifacts(repo)
            joined = "\n".join(violations)
            self.assertIn("Cargo.lock package cgs-core (0.8.1)", joined)
            self.assertIn("src-tauri/Cargo.lock package halosight-desktop (0.8.1)", joined)
            self.assertIn("paper/paper.md", joined)
            self.assertIn("README.md BibTeX version (0.8.1)", joined)
            self.assertIn("scripts/halosight-hpc is not executable", joined)

    def test_fails_closed_when_git_base_ref_is_unavailable(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            subprocess.run(["git", "init"], cwd=str(repo), check=True, capture_output=True)
            _, violations = vrr.check_no_raw_title_in_new_ui_components(
                repo,
                base_ref="origin/nonexistent-branch",
            )
            self.assertTrue(
                any("could not be resolved" in v for v in violations),
                f"Expected fail-closed base_ref violation, got: {violations}",
            )

    def test_detects_missing_or_empty_changelog_version_section(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td), version="0.6.0")
            (repo / "CHANGELOG.md").write_text("# Changelog\n\n## [Unreleased]\n\n- Work in progress\n", encoding="utf-8")

            _, violations = vrr.check_changelog_has_current_version(repo)
            self.assertTrue(any("[0.6.0]" in v for v in violations), f"Unexpected violations: {violations}")

            # Empty section body should also fail
            (repo / "CHANGELOG.md").write_text(
                "# Changelog\n\n## [Unreleased]\n\n- WIP\n\n## [0.6.0] - 2026-04-01\n\n## [0.5.0] - 2026-03-15\n\n- Old\n",
                encoding="utf-8",
            )
            _, violations_empty = vrr.check_changelog_has_current_version(repo)
            self.assertTrue(any("no release notes content" in v for v in violations_empty), f"Unexpected: {violations_empty}")

            # Missing ## [Unreleased] and stale compare link should fail
            (repo / "CHANGELOG.md").write_text(
                "## [0.6.0] - 2026-04-01\n\n- Content\n\n"
                "[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v0.5.9...HEAD\n",
                encoding="utf-8",
            )
            _, violations_unrel = vrr.check_changelog_has_current_version(repo)
            joined_unrel = "\n".join(violations_unrel)
            self.assertIn("## [Unreleased]", joined_unrel)
            self.assertIn("compare/v0.6.0...HEAD", joined_unrel)
            self.assertIn("reference link for [0.6.0]", joined_unrel)

    def test_git_new_ui_component_paths_discovers_added_file_and_checks_title(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            subprocess.run(["git", "init", "-b", "main"], cwd=str(repo), check=True, capture_output=True)
            subprocess.run(["git", "config", "user.email", "ci@example.com"], cwd=str(repo), check=True, capture_output=True)
            subprocess.run(["git", "config", "user.name", "CI"], cwd=str(repo), check=True, capture_output=True)
            subprocess.run(["git", "add", "."], cwd=str(repo), check=True, capture_output=True)
            subprocess.run(["git", "commit", "-m", "base"], cwd=str(repo), check=True, capture_output=True)
            subprocess.run(["git", "checkout", "-b", "feat/new-ui"], cwd=str(repo), check=True, capture_output=True)

            added = repo / "ui/src/components/AddedByPrModal.ts"
            added.write_text('export const html = `<span title="bad">x</span>`;\n', encoding="utf-8")
            subprocess.run(["git", "add", str(added.relative_to(repo))], cwd=str(repo), check=True, capture_output=True)
            subprocess.run(["git", "commit", "-m", "add modal"], cwd=str(repo), check=True, capture_output=True)

            discovered, errors = vrr._git_new_ui_component_paths(repo, "main")
            self.assertEqual(errors, [])
            self.assertIn(added.resolve(), [p.resolve() for p in discovered])

            _, violations = vrr.check_no_raw_title_in_new_ui_components(repo, base_ref="main")
            self.assertTrue(any("AddedByPrModal.ts:1" in v for v in violations), f"Expected violation, got {violations}")

    def test_detects_raw_title_attribute_but_allows_data_tip_title(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            bad_comp = repo / "ui/src/components/NewWidgetModal.ts"
            bad_comp.write_text(
                'export const ok = `<button data-tip-title="Good" data-tip="Tooltip">OK</button>`;\n'
                'export const bad = `<button title="Native browser tooltip">Bad</button>`;\n',
                encoding="utf-8",
            )

            checked, violations = vrr.check_no_raw_title_in_new_ui_components(
                repo,
                extra_ui_paths=[bad_comp],
            )
            self.assertGreaterEqual(checked, 2)
            self.assertEqual(len(violations), 1, f"Expected 1 violation, got: {violations}")
            self.assertIn("NewWidgetModal.ts:2", violations[0])

    def test_ignores_local_title_variables_and_iframe_but_catches_spaced_and_multiline_html_title(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            comp = repo / "ui/src/components/NebularPlotModal.ts"
            comp.write_text(
                "export function render(mode: string, tip: string): string {\n"
                "  let title = 'Classic BPT ([N II]) Diagram';\n"
                "  if (mode === 'sii') {\n"
                "    title = 'VO87 [S II] Diagram';\n"
                "  }\n"
                "  const compact = 'ok';\n"
                "  let title='compact';\n"
                "  title='reassigned';\n"
                '  const bib = `title   = "{The IllustrisTNG simulations}",`;\n'
                '  const frame = `<iframe title="Interactive story" src="/story"></iframe>`;\n'
                '  const badSpaced = `<button class="x" title = "Spaced raw tooltip">A</button>`;\n'
                '  const badMultiline = `<button\n'
                '    class="y"\n'
                '    title="Multiline raw tooltip"\n'
                '  >B</button>`;\n'
                '  const badDynamic = `<span title=${tip}>C</span>`;\n'
                "  return title + compact + bib + frame + badSpaced + badMultiline + badDynamic;\n"
                "}\n",
                encoding="utf-8",
            )

            _, violations = vrr.check_no_raw_title_in_new_ui_components(
                repo,
                extra_ui_paths=[comp],
            )
            self.assertEqual(len(violations), 3, f"Expected 3 genuine HTML title violations, got: {violations}")
            joined = "\n".join(violations)
            self.assertIn("NebularPlotModal.ts:11", joined)
            self.assertIn("NebularPlotModal.ts:14", joined)
            self.assertIn("NebularPlotModal.ts:16", joined)
            self.assertNotIn("Classic BPT", joined)
            self.assertNotIn("VO87", joined)
            self.assertNotIn("Interactive story", joined)

    def test_real_jwst_nebular_modal_passes_raw_title_check(self) -> None:
        jwst_modal = ROOT / "ui/src/components/JwstNebularModal.ts"
        if not jwst_modal.is_file():
            self.skipTest("JwstNebularModal.ts not present")
        _, violations = vrr.check_no_raw_title_in_new_ui_components(
            ROOT,
            extra_ui_paths=[jwst_modal],
        )
        self.assertEqual(violations, [], f"Expected zero violations on JwstNebularModal.ts, got: {violations}")

    def test_cli_returns_nonzero_when_repo_fails(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            (repo / "CHANGELOG.md").unlink()
            rc = vrr.main(["--root", str(repo), "--json"])
            self.assertEqual(rc, 1)


if __name__ == "__main__":
    unittest.main()
