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
        "ui/package.json": json.dumps({"name": "halosight-ui", "version": version}),
        "src-tauri/tauri.conf.json": json.dumps({"productName": "HaloSight", "version": version}),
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
            "### Added\n- Initial HaloSight release.\n"
        ),
        "crates/cgs-core/src/lib.rs": "pub fn compute() -> f64 { 42.0 }\n",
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

    def test_cli_returns_nonzero_when_repo_fails(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = _scaffold_valid_repo(Path(td))
            (repo / "CHANGELOG.md").unlink()
            rc = vrr.main(["--root", str(repo), "--json"])
            self.assertEqual(rc, 1)


if __name__ == "__main__":
    unittest.main()
