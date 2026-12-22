"""Offline edge-case and security hardening tests for verifier scripts (Wave 13 PR C).

Covers:
  * scripts/verify_obs_catalog_integrity.py
  * scripts/verify_release_readiness.py
  * scripts/verify_uv_env_manifests.py
  * scripts/verify_modal_pro_ux_coverage.py

All tests run strictly offline using pytest ``tmp_path`` fixtures and mocks.
"""

from __future__ import annotations

import json
import stat
import subprocess
import sys
from pathlib import Path
from types import ModuleType
from typing import Tuple
from unittest import mock

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]


def _load_verifiers() -> Tuple[ModuleType, ModuleType, ModuleType, ModuleType]:
    scripts_str = str(SCRIPTS_DIR)
    if scripts_str not in sys.path:
        sys.path.insert(0, scripts_str)
    import verify_modal_pro_ux_coverage
    import verify_obs_catalog_integrity
    import verify_release_readiness
    import verify_uv_env_manifests

    return (
        verify_obs_catalog_integrity,
        verify_release_readiness,
        verify_uv_env_manifests,
        verify_modal_pro_ux_coverage,
    )


obs_audit, rel_audit, uv_audit, modal_audit = _load_verifiers()

SAMPLE_SHA256 = "a" * 64
SAMPLE_SHA256_B = "b" * 64
SAMPLE_GIT_REV = "d8034ac0c6640e07f817095406a77858d34a4433"
SYNTH_GH_TOKEN = "ghp_" + "A" * 24
SYNTH_API_SECRET = "superSecretValue987654"
SYNTH_URL_USER = "ciuser"
SYNTH_URL_PASS = "s3cr3tPassValue"


def _scaffold_uv_repo(root: Path) -> Path:
    envs_rs = root / "crates" / "cgs-server" / "src" / "envs.rs"
    envs_rs.parent.mkdir(parents=True, exist_ok=True)
    envs_rs.write_text(
        'pub const PYTHON_VERSION: &str = "3.12";\n'
        'const BUNDLED: &[(&str, &str, &str)] = bundled!("alpha");\n'
        "const TOOLKIT_GROUPS: &[(&str, &str)] = &[\n"
        '    ("numpy", "alpha"),\n'
        '    ("mygitpkg", "alpha"),\n'
        "];\n",
        encoding="utf-8",
    )
    uv_pins = root / "toolkits" / "envs" / "uv-pins.txt"
    uv_pins.parent.mkdir(parents=True, exist_ok=True)
    uv_pins.write_text(
        "0.12.19\n"
        f"{SAMPLE_SHA256}  uv-x86_64-unknown-linux-musl.tar.gz\n",
        encoding="utf-8",
    )
    grp_dir = root / "toolkits" / "envs" / "alpha"
    grp_dir.mkdir(parents=True, exist_ok=True)
    (grp_dir / "pyproject.toml").write_text(
        "[project]\n"
        'name = "halosight-env-alpha"\n'
        'version = "0"\n'
        'description = "Test env"\n'
        'requires-python = "==3.12.*"\n'
        "dependencies = [\n"
        '    "numpy>=2.0.0",\n'
        f'    "mygitpkg @ git+https://github.com/example/mygitpkg@{SAMPLE_GIT_REV}",\n'
        "]\n"
        "[tool.halosight]\n"
        'selftest-imports = ["numpy", "mygitpkg"]\n',
        encoding="utf-8",
    )
    (grp_dir / "uv.lock").write_text(
        "version = 1\n"
        'requires-python = "==3.12.*"\n'
        "[[package]]\n"
        'name = "halosight-env-alpha"\n'
        'version = "0"\n'
        'source = { virtual = "." }\n'
        "[[package]]\n"
        'name = "mygitpkg"\n'
        'version = "1.0.0"\n'
        f'source = {{ git = "https://github.com/example/mygitpkg?rev={SAMPLE_GIT_REV}#{SAMPLE_GIT_REV}" }}\n'
        "[[package]]\n"
        'name = "numpy"\n'
        'version = "2.2.1"\n'
        'source = { registry = "https://pypi.org/simple" }\n'
        f'sdist = {{ url = "https://files.pythonhosted.org/numpy-2.2.1.tar.gz", hash = "sha256:{SAMPLE_SHA256}" }}\n',
        encoding="utf-8",
    )
    lab = root / "toolkits" / "numpy_lab" / "toolkit.toml"
    lab.parent.mkdir(parents=True, exist_ok=True)
    lab.write_text('id = "numpy_lab"\nenv = "alpha"\n[upstream]\npackage = "numpy"\n', encoding="utf-8")
    return root


def _scaffold_release_repo(root: Path, version: str = "0.6.0") -> Path:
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
        "src-tauri/Cargo.toml": f'[package]\nname = "halosight-desktop"\nversion = "{version}"\n',
        "python/cgs_client/pyproject.toml": f'[project]\nname = "cgs-client"\nversion = "{version}"\n',
        "python/cgs_client/cgs_client/__init__.py": f'__version__ = "{version}"\n',
        "python/cgs_client/cgs_client/client.py": "class CgsClient:\n    pass\n",
        "python/cgs_client/cgs_client/mcp.py": f'SERVER_VERSION = "{version}"\n',
        "scripts/cgs_live_client.py": f'SDK_VERSION = "{version}"\n',
        "scripts/halosight-hpc": "#!/usr/bin/env bash\necho ok\n",
        "Dockerfile": "FROM scratch\n",
        ".dockerignore": ".git\n",
        "packaging/halosight.def": f"Bootstrap: docker\n%labels\n    Version {version}\n",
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
        "ui/src/data/catalog.ts": f"export const APP_VERSION = '{version}';\n",
        "CITATION.cff": f'cff-version: 1.2.0\nversion: "{version}"\n',
        ".zenodo.json": json.dumps({"title": "HaloSight", "version": version}),
        "LICENSE": "MIT License\n",
        "CHANGELOG.md": (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "- Notes.\n\n"
            f"## [{version}] - 2026-04-01\n\n"
            "- Release.\n\n"
            f"[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v{version}...HEAD\n"
            f"[{version}]: https://github.com/tanmay-starslab/halosight/releases/tag/v{version}\n"
        ),
        "crates/cgs-core/src/lib.rs": "pub fn compute() -> f64 { 42.0 }\n",
        "src-tauri/src/main.rs": "fn main() {}\n",
        "ui/src/components/LocalDataBrowserModal.ts": (
            'export const btn = `<button data-tip-title="Open" data-tip="Open">Open</button>`;\n'
        ),
    }
    for rel, content in files.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    hpc = root / "scripts" / "halosight-hpc"
    hpc.chmod(hpc.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return root


# ---------------------------------------------------------------------------
# 1. scripts/verify_obs_catalog_integrity.py
# ---------------------------------------------------------------------------


def test_obs_handles_deeply_nested_json_and_iterative_tree(tmp_path: Path) -> None:
    deep_json = tmp_path / "deep.json"
    deep_json.write_text("[]", encoding="utf-8")
    with mock.patch.object(obs_audit.json, "loads", side_effect=RecursionError("max depth")):
        summary = obs_audit.audit_obs_json_file(deep_json)
    assert not summary.ok
    assert any(v.code == "invalid_json" for v in summary.violations)

    depth = 1500
    nested: object = 1.5
    for _ in range(depth):
        nested = [nested]
    iter_summary = obs_audit.CatalogAuditSummary(source="mem", kind="obs_json_catalog")
    assert obs_audit._check_finite_tree(nested, "root", iter_summary) == 1
    assert iter_summary.ok


def test_obs_handles_invalid_utf8_and_oserror_cleanly(tmp_path: Path) -> None:
    bad_rs = tmp_path / "obs_benchmarks.rs"
    bad_rs.write_bytes(b"\xff\xfe\x80\x81")
    s_rs = obs_audit.audit_rust_obs_benchmarks(bad_rs)
    assert not s_rs.ok
    assert any(v.code == "read_error" for v in s_rs.violations)

    bad_ts = tmp_path / "literatureRegistry.ts"
    bad_ts.write_bytes(b"\xff\xfe\x80")
    s_ts = obs_audit.audit_literature_registry_ts(bad_ts)
    assert not s_ts.ok
    assert any(v.code == "read_error" for v in s_ts.violations)

    bad_csv = tmp_path / "bad.csv"
    bad_csv.write_bytes(b"\xff\xfe\x80")
    s_csv = obs_audit.audit_obs_csv_file(bad_csv)
    assert not s_csv.ok
    assert any(v.code == "read_error" for v in s_csv.violations)

    bad_json = tmp_path / "bad.json"
    bad_json.write_bytes(b"\xff\xfe\x80")
    s_json = obs_audit.audit_obs_json_file(bad_json)
    assert not s_json.ok
    assert any(v.code == "invalid_json" for v in s_json.violations)


def test_obs_csv_rejects_nul_bytes_and_duplicate_headers(tmp_path: Path) -> None:
    nul_csv = tmp_path / "nul.csv"
    nul_csv.write_text("# citation: Ref+26\nid,z,b_kpc,logN\nS1\x00,0.1,10,14.2\n", encoding="utf-8")
    s_nul = obs_audit.audit_obs_csv_file(nul_csv)
    assert not s_nul.ok
    assert any(v.code == "invalid_csv" for v in s_nul.violations)

    dup_hdr = tmp_path / "dup_hdr.csv"
    dup_hdr.write_text(
        "# citation: Ref+26\nid,z,Z,b_kpc,logN\nS1,-0.5,0.2,10.0,14.2\n",
        encoding="utf-8",
    )
    s_dup = obs_audit.audit_obs_csv_file(dup_hdr)
    assert not s_dup.ok
    assert any(v.code == "invalid_csv" for v in s_dup.violations)


def test_obs_rust_parser_handles_malformed_numbers_and_unclosed_pt(tmp_path: Path) -> None:
    rs_file = tmp_path / "obs_bad_nums.rs"
    rs_file.write_text(
        """
pub fn builtin_obs_surveys() -> Vec<ObsSurvey> {
    vec![build_malformed()]
}

fn build_malformed() -> ObsSurvey {
    const BAD: (f64, f64, &str) = (foo + 1.0, 40.0, "S1");
    let stacked: &[(f64, f64, f64, f64, &str)] = &[(not_a_num, 1.0, 0.1, 0.1, "BIN1")];
    let points = vec![
        pt(0.1, Some(10.0), 14.0, 0.1, 0.1, Detection, "OVI", "SF", "S2"
    ];
    let bands = vec![ObsEnvelopeBand {
        band_x: vec![0.1, bad_tok],
        band_lo: vec![14.0, 14.0],
        band_med: vec![14.2, 14.2],
        band_hi: vec![14.5, 14.5],
    }];
    ObsSurvey {
        id: "malformed".to_string(),
        name: "Malformed".to_string(),
        citation: "Ref 2026".to_string(),
        bibcode: "2026ApJ...900...10A".to_string(),
        bibtex: "@ARTICLE{2026ApJ...900...10A, year={2026}}".to_string(),
        redshift_range: "0.1 - 0.5".to_string(),
        domain: ObsDomain::CgmRadial,
        points,
        bands,
    }
}
""",
        encoding="utf-8",
    )
    summary = obs_audit.audit_rust_obs_benchmarks(rs_file)
    codes = {v.code for v in summary.violations}
    assert not summary.ok
    assert "invalid_number" in codes
    assert "invalid_schema" in codes
    assert "non_finite_value" not in codes


def test_obs_cosmic_web_null_id_and_record_field_types(tmp_path: Path) -> None:
    cw = tmp_path / "cosmic_web_halos.json"
    cw.write_text(
        json.dumps({"suite": [{"id": None, "kind": None, "R200c_kpc": 100.0}]}),
        encoding="utf-8",
    )
    s_cw = obs_audit.audit_cosmic_web_halos_json(cw)
    assert not s_cw.ok
    assert any(v.code == "missing_id" for v in s_cw.violations)

    seen: set[str] = set()
    rec_summary = obs_audit.CatalogAuditSummary(source="mem", kind="obs_json_catalog")
    obs_audit._validate_obs_record_fields({"id": 0, "citation": "Ref 2026"}, "r0", seen, rec_summary, True)
    assert rec_summary.ok
    assert "0" in seen

    rec_bad = obs_audit.CatalogAuditSummary(source="mem", kind="obs_json_catalog")
    obs_audit._validate_obs_record_fields({"id": True, "citation": 123}, "r1", seen, rec_bad, True)
    bad_codes = {v.code for v in rec_bad.violations}
    assert "missing_id" in bad_codes
    assert "missing_citation" in bad_codes


def test_obs_blocks_symlink_traversal_and_handles_resolve_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    outside = tmp_path / "outside.json"
    outside.write_text(json.dumps({"bad": True}), encoding="utf-8")
    repo = tmp_path / "repo"
    target = repo / "portals" / "cgm" / "data" / "catalog.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.symlink_to(outside)

    report = obs_audit.audit_repository(repo)
    assert not report.ok
    cgm_summary = next(s for s in report.summaries if s.source == "portals/cgm/data/catalog.json")
    assert any(v.code == "path_traversal" for v in cgm_summary.violations)

    orig_resolve = Path.resolve

    def _fail_on_repo(self: Path, *args: object, **kwargs: object) -> Path:
        if self == repo:
            raise RuntimeError("symlink loop")
        return orig_resolve(self, *args, **kwargs)

    with mock.patch.object(Path, "resolve", _fail_on_repo):
        rc_json = obs_audit.main(["--repo-root", str(repo), "--json"])
        payload = json.loads(capsys.readouterr().out)
        assert rc_json == 1
        assert payload["ok"] is False

        rc_txt = obs_audit.main(["--repo-root", str(repo)])
        assert rc_txt == 1
        assert "symlink loop" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# 2. scripts/verify_release_readiness.py
# ---------------------------------------------------------------------------


def test_release_git_ref_sanitization_and_subprocess_timeout(tmp_path: Path) -> None:
    repo = _scaffold_release_repo(tmp_path)
    (repo / ".git").mkdir()

    for bad_ref in ("", "-q", "--exec=id", "main branch", "main\x00evil"):
        assert rel_audit._resolve_git_base_ref(repo, bad_ref) is None

    with mock.patch.object(
        rel_audit.subprocess,
        "run",
        side_effect=subprocess.TimeoutExpired(cmd=["git"], timeout=30),
    ) as m_run:
        assert rel_audit._resolve_git_base_ref(repo, "origin/main") is None
        assert m_run.call_args.kwargs["timeout"] == rel_audit.GIT_SUBPROCESS_TIMEOUT_S

    with mock.patch.object(rel_audit, "_resolve_git_base_ref", return_value="main"), mock.patch.object(
        rel_audit.subprocess,
        "run",
        side_effect=subprocess.TimeoutExpired(cmd=["git", "diff"], timeout=30),
    ):
        discovered, errors = rel_audit._git_new_ui_component_paths(repo, "main")
        assert discovered == []
        assert len(errors) == 2


def test_release_blocks_symlink_and_relative_path_traversal(tmp_path: Path) -> None:
    outside = tmp_path / "outside.ts"
    outside.write_text('export const x = `<span title="leak">x</span>`;\n', encoding="utf-8")
    repo = _scaffold_release_repo(tmp_path / "repo")

    rel_target = repo / "ui/src/components/LocalDataBrowserModal.ts"
    rel_target.unlink()
    rel_target.symlink_to(outside)

    changelog = repo / "CHANGELOG.md"
    changelog.unlink()
    changelog.symlink_to(outside)

    dockerfile = repo / "Dockerfile"
    dockerfile.unlink()
    dockerfile.symlink_to(outside)

    _, ui_violations = rel_audit.check_no_raw_title_in_new_ui_components(
        repo,
        extra_ui_paths=[Path("../../outside.ts")],
    )
    assert any("outside repository root" in v for v in ui_violations)
    assert any("escapes repository root" in v for v in ui_violations)

    _, cl_violations = rel_audit.check_changelog_has_current_version(repo)
    assert any("outside repository root" in v for v in cl_violations)

    _, pkg_violations = rel_audit.check_packaging_artifacts(repo)
    assert any("Dockerfile" in v and "outside repository root" in v for v in pkg_violations)


def test_release_reports_out_of_root_optional_version_files(tmp_path: Path) -> None:
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    repo = _scaffold_release_repo(tmp_path / "repo", version="0.6.0")
    external_targets = {
        "scripts/cgs_live_client.py": 'SDK_VERSION = "0.0.1"\n',
        "python/cgs_client/cgs_client/mcp.py": 'SERVER_VERSION = "0.0.1"\n',
        "ui/src/data/catalog.ts": "export const APP_VERSION = '0.0.1';\n",
        "docs/GUIDE.md": "# HaloSight — User Guide (v0.0.1)\n",
        "ui/package.json": json.dumps({"name": "halosight-ui", "version": "0.0.1"}),
        "Cargo.lock": '[[package]]\nname = "cgs-core"\nversion = "0.0.1"\n',
    }
    for rel, content in external_targets.items():
        ext = outside_dir / rel.replace("/", "_")
        ext.write_text(content, encoding="utf-8")
        target = repo / rel
        target.unlink()
        target.symlink_to(ext)

    _, pkg_violations = rel_audit.check_packaging_artifacts(repo)
    for rel in external_targets:
        assert any(rel in v and "outside repository root" in v for v in pkg_violations), (rel, pkg_violations)


def test_release_redacts_secrets_crossing_truncation_boundary(tmp_path: Path) -> None:
    repo = _scaffold_release_repo(tmp_path)
    pad = "x" * 85
    (repo / "crates/cgs-core/src/lib.rs").write_text(
        f"// TODO: {pad} {SYNTH_GH_TOKEN}\n",
        encoding="utf-8",
    )
    (repo / "python/cgs_client/cgs_client/client.py").write_text(
        f"# TODO: {pad} {SYNTH_GH_TOKEN}\n",
        encoding="utf-8",
    )
    (repo / "ui/src/main.ts").write_text(
        f"// FIXME: {pad} {SYNTH_GH_TOKEN}\n",
        encoding="utf-8",
    )
    (repo / "ui/src/components/LocalDataBrowserModal.ts").write_text(
        f'<button title="{pad} {SYNTH_GH_TOKEN}">x</button>\n',
        encoding="utf-8",
    )

    _, prod_violations = rel_audit.check_no_placeholders_in_prod(repo)
    joined_prod = "\n".join(prod_violations)
    assert len(prod_violations) == 3
    assert "ghp_" not in joined_prod
    assert SYNTH_GH_TOKEN not in joined_prod

    _, ui_violations = rel_audit.check_no_raw_title_in_new_ui_components(repo)
    joined_ui = "\n".join(ui_violations)
    assert len(ui_violations) == 1
    assert "ghp_" not in joined_ui
    assert SYNTH_GH_TOKEN not in joined_ui


def test_release_handles_non_dict_json_read_errors_and_redacts_secrets(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _scaffold_release_repo(tmp_path)
    (repo / "ui/package.json").write_text("[]", encoding="utf-8")
    (repo / ".zenodo.json").write_text('"not-an-object"', encoding="utf-8")
    (repo / "src-tauri/tauri.conf.json").write_bytes(b"\xff\xfe")
    (repo / "crates/cgs-core/src/lib.rs").write_text(
        f"// TODO: api_key={SYNTH_API_SECRET} {SYNTH_GH_TOKEN}\n",
        encoding="utf-8",
    )
    (repo / "ui/src/components/LocalDataBrowserModal.ts").write_text(
        f'export const h = `<button title="Bearer {SYNTH_API_SECRET}">x</button>`;\n',
        encoding="utf-8",
    )

    _, pkg_violations = rel_audit.check_packaging_artifacts(repo)
    assert any("top-level value must be an object" in v for v in pkg_violations)
    assert any("src-tauri/tauri.conf.json" in v for v in pkg_violations)

    _, prod_violations = rel_audit.check_no_placeholders_in_prod(repo)
    joined_prod = "\n".join(prod_violations)
    assert "<redacted>" in joined_prod
    assert SYNTH_API_SECRET not in joined_prod
    assert SYNTH_GH_TOKEN not in joined_prod

    _, ui_violations = rel_audit.check_no_raw_title_in_new_ui_components(repo)
    joined_ui = "\n".join(ui_violations)
    assert "<redacted>" in joined_ui
    assert SYNTH_API_SECRET not in joined_ui

    orig_resolve = Path.resolve

    def _fail_on_repo(self: Path, *args: object, **kwargs: object) -> Path:
        if self == repo:
            raise OSError("bad root")
        return orig_resolve(self, *args, **kwargs)

    with mock.patch.object(Path, "resolve", _fail_on_repo):
        assert rel_audit.main(["--root", str(repo), "--json"]) == 1
        assert json.loads(capsys.readouterr().out)["passed"] is False


# ---------------------------------------------------------------------------
# 3. scripts/verify_uv_env_manifests.py
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url,expect_ok",
    [
        ("https://pypi.org/simple", True),
        ("https://files.pythonhosted.org/pkg-1.0.tar.gz", True),
        ("http://pypi.org/simple", False),
        ("ftp://files.example.org/pkg.whl", False),
        ("ssh://git@github.com/example/repo", False),
        ("file:///local/pkg.whl", False),
        ("https://", False),
        ("https:///missing-host", False),
        ("https://pypi.org/simple with space", False),
        ("https://pypi.org/\x00bad", False),
        (f"https://{SYNTH_URL_USER}:{SYNTH_URL_PASS}@pypi.org/simple", False),
        (123, False),
    ],
)
def test_uv_validate_https_url_strict(url: object, expect_ok: bool) -> None:
    err = uv_audit._validate_https_url(url)
    if expect_ok:
        assert err is None
    else:
        assert err is not None
        assert SYNTH_URL_PASS not in err


def test_uv_rejects_non_https_direct_urls_and_embedded_credentials(tmp_path: Path) -> None:
    repo = _scaffold_uv_repo(tmp_path)
    py_path = repo / "toolkits" / "envs" / "alpha" / "pyproject.toml"
    py_path.write_text(
        "[project]\n"
        'name = "halosight-env-alpha"\n'
        'version = "0"\n'
        'description = "Test env"\n'
        'requires-python = "==3.12.*"\n'
        "dependencies = [\n"
        '    "ftppkg @ ftp://example.org/ftppkg-1.0.whl",\n'
        f'    "credgit @ git+https://{SYNTH_URL_USER}:{SYNTH_URL_PASS}@github.com/example/repo@{SAMPLE_GIT_REV}",\n'
        "]\n"
        "[tool.halosight]\n"
        'selftest-imports = ["ftppkg"]\n',
        encoding="utf-8",
    )
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"
    lock_path.write_text(
        "version = 1\n"
        'requires-python = "==3.12.*"\n'
        "[[package]]\n"
        'name = "halosight-env-alpha"\n'
        'version = "0"\n'
        'source = { virtual = "." }\n'
        "[[package]]\n"
        'name = "ftppkg"\n'
        'version = "1.0.0"\n'
        f'source = {{ registry = "https://{SYNTH_URL_USER}:{SYNTH_URL_PASS}@pypi.org/simple", '
        'url = "http://evil.example/pkg.whl" }\n'
        f'sdist = {{ url = "https://", hash = "sha256:{SAMPLE_SHA256}" }}\n',
        encoding="utf-8",
    )
    report = uv_audit.audit_repository(repo)
    assert not report.ok
    codes = {v.code for v in report.all_violations}
    assert "NON_HTTPS_DIRECT_URL" in codes
    assert "NON_HTTPS_GIT_URL" in codes
    assert "INSECURE_REGISTRY_URL" in codes
    assert "INSECURE_ARTIFACT_URL" in codes
    assert "INSECURE_DIRECT_SOURCE" in codes
    rendered = json.dumps(report.to_dict())
    assert SYNTH_URL_PASS not in rendered


def test_uv_blocks_group_name_traversal_and_symlinks(tmp_path: Path) -> None:
    outside = tmp_path / "secret.toml"
    outside.write_text('token = "' + SYNTH_GH_TOKEN + '"\n', encoding="utf-8")
    repo = _scaffold_uv_repo(tmp_path / "repo")

    envs_rs = repo / "crates" / "cgs-server" / "src" / "envs.rs"
    envs_rs.write_text(
        envs_rs.read_text(encoding="utf-8").replace('bundled!("alpha")', 'bundled!("../escape")'),
        encoding="utf-8",
    )
    uv_pins = repo / "toolkits" / "envs" / "uv-pins.txt"
    uv_pins.unlink()
    uv_pins.symlink_to(outside)

    lab = repo / "toolkits" / "numpy_lab" / "toolkit.toml"
    lab.unlink()
    lab.symlink_to(outside)

    report = uv_audit.audit_repository(repo)
    assert not report.ok
    codes = {v.code for v in report.all_violations}
    assert "INVALID_ENV_GROUP_NAME" in codes
    assert "PATH_TRAVERSAL" in codes
    assert SYNTH_GH_TOKEN not in json.dumps(report.to_dict())


def test_uv_handles_invalid_utf8_deep_toml_and_resolve_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _scaffold_uv_repo(tmp_path)
    (repo / "crates" / "cgs-server" / "src" / "envs.rs").write_bytes(b"\xff\xfe\x80")
    (repo / "toolkits" / "envs" / "uv-pins.txt").write_bytes(b"\xff\xfe\x80")
    grp_dir = repo / "toolkits" / "envs" / "alpha"
    (grp_dir / "pyproject.toml").write_bytes(b"\xff\xfe\x80")
    (grp_dir / "uv.lock").write_bytes(b"\xff\xfe\x80")
    (repo / "toolkits" / "numpy_lab" / "toolkit.toml").write_bytes(b"\xff\xfe\x80")

    report = uv_audit.audit_repository(repo)
    assert not report.ok
    codes = {v.code for v in report.all_violations}
    assert "ENVS_RS_READ_ERROR" in codes
    assert "UV_PINS_READ_ERROR" in codes

    grp_summary, _ = uv_audit.audit_env_group("alpha", grp_dir, "3.12", {}, repo)
    grp_codes = {v.code for v in grp_summary.violations}
    assert "READ_ERROR" in grp_codes
    assert "MISSING_PROJECT_TABLE" not in grp_codes
    assert "MISSING_HALOSIGHT_TOOL" not in grp_codes

    nl_summary, _ = uv_audit.audit_env_group("alpha\n", grp_dir, "3.12", {}, repo)
    assert "INVALID_ENV_GROUP_NAME" in {v.code for v in nl_summary.violations}
    assert uv_audit.SAFE_GROUP_NAME_RE.match("alpha\n") is None

    _, lab_violations = uv_audit.audit_lab_manifests(repo, {"alpha"}, {"alpha": set()})
    assert any(v.code == "READ_ERROR" for v in lab_violations)

    deep_toml = "a = " + "[" * 1500 + "1" + "]" * 1500
    with mock.patch.object(uv_audit, "_stdlib_tomllib", None), pytest.raises(uv_audit.TomlParseError):
        uv_audit.parse_toml(deep_toml)

    orig_resolve = Path.resolve

    def _fail_on_repo(self: Path, *args: object, **kwargs: object) -> Path:
        if self == repo:
            raise RuntimeError("boom")
        return orig_resolve(self, *args, **kwargs)

    with mock.patch.object(Path, "resolve", _fail_on_repo):
        assert uv_audit.main(["--repo-root", str(repo), "--json"]) == 1
        assert json.loads(capsys.readouterr().out)["ok"] is False


def test_uv_scan_text_hygiene_redacts_secrets() -> None:
    violations: list[object] = []
    uv_audit._scan_text_hygiene(
        f'url = "http://{SYNTH_URL_USER}:{SYNTH_URL_PASS}@example.org/x" # {SYNTH_GH_TOKEN}\n',
        "pyproject.toml",
        violations,
    )
    assert violations
    joined = " ".join(v.message for v in violations)
    assert SYNTH_URL_PASS not in joined
    assert SYNTH_GH_TOKEN not in joined
    assert "<redacted>" in joined

    long_pad = "x" * 95
    boundary_violations: list[object] = []
    uv_audit._scan_text_hygiene(
        f'url = "http://{SYNTH_URL_USER}:{SYNTH_URL_PASS}{long_pad}@example.org/x"\n',
        "pyproject.toml",
        boundary_violations,
    )
    uv_audit._scan_text_hygiene(
        f'url = "http://example.org/{long_pad}/{SYNTH_GH_TOKEN}"\n',
        "pyproject.toml",
        boundary_violations,
    )
    assert len(boundary_violations) == 2
    boundary_joined = " ".join(v.message for v in boundary_violations)
    assert SYNTH_URL_USER not in boundary_joined
    assert SYNTH_URL_PASS not in boundary_joined
    assert "ghp_" not in boundary_joined
    assert SYNTH_GH_TOKEN not in boundary_joined

    at_pass = "p@ssword123"
    redacted_at = uv_audit._redact_secrets(
        f"https://{SYNTH_URL_USER}:{at_pass}@example.org/pkg"
    )
    assert redacted_at == "https://<redacted>@example.org/pkg"
    assert "ssword123" not in redacted_at


# ---------------------------------------------------------------------------
# 4. scripts/verify_modal_pro_ux_coverage.py
# ---------------------------------------------------------------------------


def test_modal_blocks_symlink_escape_skips_dir_and_handles_invalid_utf8(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    outside = tmp_path / "outside.ts"
    outside.write_text("export const x = 1;\n", encoding="utf-8")
    repo = tmp_path / "repo"
    components = repo / "ui" / "src" / "components"
    components.mkdir(parents=True)

    # Directory ending in Modal.ts should be skipped cleanly.
    (components / "FolderModal.ts").mkdir()

    # Symlink escaping repo root must fail with exit code 2 (both valid and dangling).
    escape = components / "EscapeModal.ts"
    escape.symlink_to(outside)
    assert modal_audit.main(["--repo-root", str(repo)]) == 2
    assert "escapes repository root" in capsys.readouterr().err
    escape.unlink()

    dangling = components / "DanglingEscapeModal.ts"
    dangling.symlink_to(tmp_path / "nonexistent_outside.ts")
    assert modal_audit.main(["--repo-root", str(repo)]) == 2
    assert "escapes repository root" in capsys.readouterr().err
    dangling.unlink()

    # Invalid UTF-8 modal must emit unreadable-file violation and exit 1 with valid JSON.
    bad_utf8 = components / "CorruptModal.ts"
    bad_utf8.write_bytes(b"\xff\xfe\x80\x81")
    rc = modal_audit.main(["--repo-root", str(repo), "--json"])
    payload = json.loads(capsys.readouterr().out)
    assert rc == 1
    assert payload["passed"] is False
    assert [v["rule"] for v in payload["violations"]] == ["unreadable-file"]


def test_modal_redacts_secrets_in_snippet_and_handles_resolve_error(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    snip = modal_audit._snippet(f'title="Bearer {SYNTH_API_SECRET} {SYNTH_GH_TOKEN}"')
    assert SYNTH_API_SECRET not in snip
    assert SYNTH_GH_TOKEN not in snip
    assert "<redacted>" in snip

    orig_resolve = Path.resolve

    def _fail_on_target(self: Path, *args: object, **kwargs: object) -> Path:
        if self == tmp_path:
            raise RuntimeError("resolve fail")
        return orig_resolve(self, *args, **kwargs)

    with mock.patch.object(Path, "resolve", _fail_on_target):
        assert modal_audit.main(["--repo-root", str(tmp_path)]) == 2
        assert "resolve fail" in capsys.readouterr().err
