"""Offline unit & repository integrity tests for scripts/verify_uv_env_manifests.py."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Set

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_uv_env_manifests as mod  # noqa: E402

SAMPLE_SHA256 = "a" * 64
SAMPLE_SHA256_B = "b" * 64
SAMPLE_GIT_REV = "d8034ac0c6640e07f817095406a77858d34a4433"


def _violation_codes(report: mod.AuditReport) -> Set[str]:
    return {v.code for v in report.all_violations}


def _build_minimal_repo(tmp_path: Path) -> Path:
    """Create a valid minimal synthetic repository fixture that passes with 0 violations."""
    envs_rs = tmp_path / "crates" / "cgs-server" / "src" / "envs.rs"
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

    uv_pins = tmp_path / "toolkits" / "envs" / "uv-pins.txt"
    uv_pins.parent.mkdir(parents=True, exist_ok=True)
    uv_pins.write_text(
        "# Pinned uv release\n"
        "0.12.19\n"
        f"{SAMPLE_SHA256}  uv-x86_64-unknown-linux-musl.tar.gz\n"
        f"{SAMPLE_SHA256_B}  uv-aarch64-apple-darwin.tar.gz\n",
        encoding="utf-8",
    )

    grp_dir = tmp_path / "toolkits" / "envs" / "alpha"
    grp_dir.mkdir(parents=True, exist_ok=True)
    (grp_dir / "pyproject.toml").write_text(
        "[project]\n"
        'name = "halosight-env-alpha"\n'
        'version = "0"\n'
        'description = "Synthetic test environment"\n'
        'requires-python = "==3.12.*"\n'
        "dependencies = [\n"
        '    "numpy>=2.0.0",\n'
        f'    "mygitpkg @ git+https://github.com/example/mygitpkg@{SAMPLE_GIT_REV}",\n'
        "]\n"
        "\n"
        "[tool.halosight]\n"
        'selftest-imports = ["numpy", "mygitpkg"]\n',
        encoding="utf-8",
    )
    (grp_dir / "uv.lock").write_text(
        "version = 1\n"
        "revision = 3\n"
        'requires-python = "==3.12.*"\n'
        "\n"
        "[[package]]\n"
        'name = "halosight-env-alpha"\n'
        'version = "0"\n'
        'source = { virtual = "." }\n'
        "dependencies = [\n"
        '    { name = "mygitpkg" },\n'
        '    { name = "numpy" },\n'
        "]\n"
        "\n"
        "[[package]]\n"
        'name = "mygitpkg"\n'
        'version = "1.0.0"\n'
        f'source = {{ git = "https://github.com/example/mygitpkg?rev={SAMPLE_GIT_REV}#{SAMPLE_GIT_REV}" }}\n'
        "\n"
        "[[package]]\n"
        'name = "numpy"\n'
        'version = "2.2.1"\n'
        'source = { registry = "https://pypi.org/simple" }\n'
        f'sdist = {{ url = "https://files.pythonhosted.org/numpy-2.2.1.tar.gz", hash = "sha256:{SAMPLE_SHA256}", size = 1000 }}\n'
        "wheels = [\n"
        f'    {{ url = "https://files.pythonhosted.org/numpy-2.2.1-cp312-cp312-manylinux_2_17_x86_64.whl", hash = "sha256:{SAMPLE_SHA256_B}", size = 500 }},\n'
        "]\n",
        encoding="utf-8",
    )

    lab_manifest = tmp_path / "toolkits" / "numpy_lab" / "toolkit.toml"
    lab_manifest.parent.mkdir(parents=True, exist_ok=True)
    lab_manifest.write_text(
        'id = "numpy_lab"\n'
        'env = "alpha"\n'
        "\n"
        "[upstream]\n"
        'package = "numpy"\n'
        'import = "numpy"\n',
        encoding="utf-8",
    )

    return tmp_path


# ---------------------------------------------------------------------------
# 1. Real repository integrity tests (must pass with 0 violations)
# ---------------------------------------------------------------------------


def test_real_repository_passes_with_zero_violations() -> None:
    report = mod.audit_repository(REPO_ROOT)
    assert report.ok, f"Unexpected violations: {[v.to_dict() for v in report.all_violations]}"
    assert report.declared_groups == ["cgm", "sed", "dyn", "jax", "ppxf", "radex", "cigale"]
    assert sorted(report.discovered_groups) == sorted(report.declared_groups)
    assert len(report.groups) == 7
    assert report.total_locked_packages == 410
    assert report.total_direct_deps >= 50
    assert report.total_artifact_hashes > 1000
    assert report.toolkit_group_mappings >= 70
    assert report.lab_manifests_checked >= 1
    assert report.uv_pins_platforms == 6
    assert mod.SEMVER_RE.match(report.uv_pins_version)
    for grp in report.groups:
        assert grp.ok, f"Group {grp.group} failed: {grp.violations}"
        assert grp.locked_packages_count > 0
        assert grp.direct_deps_count > 0
        assert grp.selftest_imports_count > 0


def test_cli_json_and_quiet_modes_on_real_repository(capsys: pytest.CaptureFixture[str]) -> None:
    rc_json = mod.main(["--repo-root", str(REPO_ROOT), "--json"])
    assert rc_json == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert payload["violation_count"] == 0
    assert payload["total_locked_packages"] == 410
    assert len(payload["groups"]) == 7

    rc_quiet = mod.main(["--repo-root", str(REPO_ROOT), "--quiet"])
    assert rc_quiet == 0
    assert capsys.readouterr().out == ""


def test_fallback_toml_parser_matches_tomllib_on_all_real_manifests() -> None:
    if mod._stdlib_tomllib is None:  # pragma: no cover - Python 3.9/3.10
        pytest.skip("tomllib not available on Python < 3.11")
    files = (
        sorted((REPO_ROOT / "toolkits" / "envs").glob("*/*.toml"))
        + sorted((REPO_ROOT / "toolkits" / "envs").glob("*/uv.lock"))
        + sorted((REPO_ROOT / "toolkits").glob("*/toolkit.toml"))
    )
    assert len(files) >= 15
    for path in files:
        text = path.read_text(encoding="utf-8")
        expected = mod._stdlib_tomllib.loads(text)
        actual = mod._parse_toml_fallback(text)
        assert actual == expected, f"Fallback TOML parser diverged from tomllib on {path}"


# ---------------------------------------------------------------------------
# 2. Helper unit tests
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "version,expected",
    [
        ("0", True),
        ("1.2.3", True),
        ("2025.1", True),
        ("0.1.dev0", True),
        ("2.0.0rc1", True),
        ("1.2.3.post1", True),
        ("1!2.0.0+local.1", True),
        ("", False),
        ("not-a-version", False),
        ("1.2.3-foo", False),
    ],
)
def test_pep440_version_validation(version: str, expected: bool) -> None:
    assert mod.is_valid_pep440_version(version) is expected


@pytest.mark.parametrize(
    "req,expect_ok,expected_name",
    [
        ("numpy", True, "numpy"),
        ("PyNeb>=1.1.30,<2.0", True, "pyneb"),
        ("astropy[all]>=6.0; sys_platform != 'win32'", True, "astropy"),
        (
            "mpich; (sys_platform == 'linux' or sys_platform == 'darwin') and python_version >= '3.12'",
            True,
            "mpich",
        ),
        (f"pyigm @ git+https://github.com/pyigm/pyigm@{SAMPLE_GIT_REV}", True, "pyigm"),
        ("", False, None),
        ("numpy;", False, None),
        ("numpy>=2.0.0; this is not a marker", False, None),
        ("numpy; unknown_marker_var == 'linux'", False, None),
        ("numpy; (sys_platform == 'linux'", False, None),
        ("numpy===not_a_ver", False, None),
        ("bad pkg name>=1.0", False, None),
        ("numpy @ ", False, None),
    ],
)
def test_pep508_requirement_parsing(
    req: str, expect_ok: bool, expected_name: str | None
) -> None:
    name, _url, _marker, err = mod.parse_pep508_requirement(req)
    if expect_ok:
        assert err is None
        assert name == expected_name
    else:
        assert err is not None


# ---------------------------------------------------------------------------
# 3. Synthetic fixture & corruption detection tests
# ---------------------------------------------------------------------------


def test_minimal_synthetic_repo_passes(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    report = mod.audit_repository(repo)
    assert report.ok, [v.to_dict() for v in report.all_violations]
    assert report.total_locked_packages == 2


def test_detects_missing_lockfile(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    (repo / "toolkits" / "envs" / "alpha" / "uv.lock").unlink()
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "MISSING_LOCKFILE" in _violation_codes(report)


def test_detects_missing_pyproject(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    (repo / "toolkits" / "envs" / "alpha" / "pyproject.toml").unlink()
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "MISSING_PYPROJECT" in _violation_codes(report)


def test_detects_insecure_git_http_in_pyproject(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    py_path = repo / "toolkits" / "envs" / "alpha" / "pyproject.toml"
    py_path.write_text(
        py_path.read_text(encoding="utf-8").replace("git+https://", "git+http://"),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    codes = _violation_codes(report)
    assert "INSECURE_HTTP_URL" in codes
    assert "INSECURE_GIT_URL" in codes


def test_detects_unpinned_git_branch_in_pyproject(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    py_path = repo / "toolkits" / "envs" / "alpha" / "pyproject.toml"
    py_path.write_text(
        py_path.read_text(encoding="utf-8").replace(SAMPLE_GIT_REV, "main"),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "UNPINNED_GIT_DEPENDENCY" in _violation_codes(report)


def test_detects_insecure_http_url_in_lockfile(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"
    lock_path.write_text(
        lock_path.read_text(encoding="utf-8").replace(
            "https://files.pythonhosted.org/numpy-2.2.1.tar.gz",
            "http://files.pythonhosted.org/numpy-2.2.1.tar.gz",
        ),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    codes = _violation_codes(report)
    assert "INSECURE_HTTP_URL" in codes
    assert "INSECURE_ARTIFACT_URL" in codes


def test_detects_unpinned_git_source_in_lockfile(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"
    lock_path.write_text(
        lock_path.read_text(encoding="utf-8").replace(f"#{SAMPLE_GIT_REV}", ""),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "UNPINNED_GIT_LOCK_SOURCE" in _violation_codes(report)


def test_detects_missing_sha256_hash_in_lockfile(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"
    lock_path.write_text(
        lock_path.read_text(encoding="utf-8").replace(f"sha256:{SAMPLE_SHA256}", "md5:deadbeef"),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "MISSING_OR_INVALID_SHA256" in _violation_codes(report)


@pytest.mark.parametrize(
    "leaked_line",
    [
        'source = { path = "/home/alice/dev/numpy" }',
        'source = { directory = "/Users/bob/src/numpy" }',
        'source = { editable = "/home/carol/numpy" }',
        'source = { url = "file:///Users/bob/wheels/numpy.whl" }',
    ],
)
def test_detects_hardcoded_local_paths_in_lockfile(tmp_path: Path, leaked_line: str) -> None:
    repo = _build_minimal_repo(tmp_path)
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"
    lock_path.write_text(
        lock_path.read_text(encoding="utf-8").replace(
            'source = { registry = "https://pypi.org/simple" }',
            leaked_line,
        ),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    codes = _violation_codes(report)
    assert "HARDCODED_LOCAL_PATH" in codes


def test_detects_duplicate_conflicting_package_in_lockfile(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"
    extra_pkg = (
        "\n[[package]]\n"
        'name = "numpy"\n'
        'version = "1.26.4"\n'
        'source = { registry = "https://pypi.org/simple" }\n'
        f'sdist = {{ url = "https://files.pythonhosted.org/numpy-1.26.4.tar.gz", hash = "sha256:{SAMPLE_SHA256}", size = 900 }}\n'
    )
    lock_path.write_text(lock_path.read_text(encoding="utf-8") + extra_pkg, encoding="utf-8")
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "DUPLICATE_PACKAGE_CONFLICT" in _violation_codes(report)


def test_allows_disjoint_universal_resolution_markers_in_lockfile(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"
    base = lock_path.read_text(encoding="utf-8").replace(
        'source = { registry = "https://pypi.org/simple" }\n',
        'source = { registry = "https://pypi.org/simple" }\n'
        'resolution-markers = ["sys_platform != \'darwin\'"]\n',
        1,
    )
    fork_pkg = (
        "\n[[package]]\n"
        'name = "numpy"\n'
        'version = "2.1.3"\n'
        'source = { registry = "https://pypi.org/simple" }\n'
        'resolution-markers = ["sys_platform == \'darwin\'"]\n'
        f'sdist = {{ url = "https://files.pythonhosted.org/numpy-2.1.3.tar.gz", hash = "sha256:{SAMPLE_SHA256}", size = 900 }}\n'
    )
    lock_path.write_text(base + fork_pkg, encoding="utf-8")
    report = mod.audit_repository(repo)
    assert report.ok, [v.to_dict() for v in report.all_violations]


def test_detects_duplicate_dependency_in_pyproject(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    py_path = repo / "toolkits" / "envs" / "alpha" / "pyproject.toml"
    py_path.write_text(
        py_path.read_text(encoding="utf-8").replace(
            '"numpy>=2.0.0",',
            '"numpy>=2.0.0",\n    "NumPy<2.5",',
        ),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "DUPLICATE_DEPENDENCY" in _violation_codes(report)


def test_detects_direct_dep_missing_from_lock(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    py_path = repo / "toolkits" / "envs" / "alpha" / "pyproject.toml"
    py_path.write_text(
        py_path.read_text(encoding="utf-8").replace(
            '"numpy>=2.0.0",',
            '"numpy>=2.0.0",\n    "scipy>=1.14",',
        ),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "DIRECT_DEP_MISSING_FROM_LOCK" in _violation_codes(report)


def test_detects_undeclared_orphan_env_directory(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    (repo / "toolkits" / "envs" / "rogue").mkdir(parents=True)
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "UNDECLARED_ENV_DIR" in _violation_codes(report)


def test_detects_toolkit_group_mismatch_and_unknown_group(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    envs_rs = repo / "crates" / "cgs-server" / "src" / "envs.rs"
    envs_rs.write_text(
        envs_rs.read_text(encoding="utf-8").replace(
            '("mygitpkg", "alpha"),',
            '("mygitpkg", "ghost"),\n    ("BadCase", "alpha"),',
        ),
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    codes = _violation_codes(report)
    assert "UNKNOWN_TOOLKIT_ENV_GROUP" in codes
    assert "NON_LOWERCASE_TOOLKIT_KEY" in codes
    assert "SELFTEST_TOOLKIT_GROUP_MISMATCH" in codes


def test_detects_corrupted_uv_pins(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    uv_pins = repo / "toolkits" / "envs" / "uv-pins.txt"
    uv_pins.write_text(
        "not-semver\n"
        "badhash  uv-x86_64-unknown-linux-musl.tar.gz\n"
        f"{SAMPLE_SHA256}  uv-aarch64-apple-darwin.tar.gz\n"
        f"{SAMPLE_SHA256}  uv-aarch64-apple-darwin.tar.gz\n",
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    codes = _violation_codes(report)
    assert "INVALID_UV_VERSION" in codes
    assert "INVALID_UV_PIN_ENTRY" in codes
    assert "DUPLICATE_UV_PIN_ASSET" in codes


def test_detects_lab_manifest_env_and_package_mismatch(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    lab_manifest = repo / "toolkits" / "numpy_lab" / "toolkit.toml"
    lab_manifest.write_text(
        'id = "numpy_lab"\n'
        'env = "alpha"\n'
        "\n"
        "[upstream]\n"
        'package = "nonexistent-pkg"\n',
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "LAB_UPSTREAM_PKG_MISSING_FROM_LOCK" in _violation_codes(report)

    lab_manifest.write_text('id = "numpy_lab"\nenv = "missing_group"\n', encoding="utf-8")
    report2 = mod.audit_repository(repo)
    assert not report2.ok
    assert "UNKNOWN_LAB_ENV_GROUP" in _violation_codes(report2)


def test_lab_manifest_allows_platform_wheel_caveat_registered_in_labs_api(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    labs_api = repo / "crates" / "cgs-server" / "src" / "labs_api.rs"
    labs_api.write_text(
        'pub const LAB_PREFLIGHT_CAVEATS: &[LabPreflightCaveat] = &[LabPreflightCaveat {\n'
        '    toolkit: "enzo-grackle",\n'
        '    package: "gracklepy",\n'
        '    pinned_version: "1.2",\n'
        '    python_abi: "cp312",\n'
        '    wheel_platforms: &["linux-x86_64"],\n'
        '    no_wheel_platforms: &["windows", "linux-aarch64"],\n'
        '    caveat: "test",\n'
        '}];\n',
        encoding="utf-8",
    )
    eg_manifest = repo / "toolkits" / "enzo-grackle" / "toolkit.toml"
    eg_manifest.parent.mkdir(parents=True, exist_ok=True)
    eg_manifest.write_text(
        'id = "enzo-grackle"\n'
        'env = "alpha"\n'
        "[upstream]\n"
        'package = "gracklepy"\n',
        encoding="utf-8",
    )
    report = mod.audit_repository(repo)
    assert report.ok, [v.to_dict() for v in report.all_violations]

    # Unregistered missing package in the same repo must still fail.
    other = repo / "toolkits" / "other_lab" / "toolkit.toml"
    other.parent.mkdir(parents=True, exist_ok=True)
    other.write_text('id = "other_lab"\nenv = "alpha"\n[upstream]\npackage = "missing_pkg"\n', encoding="utf-8")
    report2 = mod.audit_repository(repo)
    assert not report2.ok
    assert "LAB_UPSTREAM_PKG_MISSING_FROM_LOCK" in _violation_codes(report2)

    # Empty or comment-only no_wheel_platforms must not exempt a missing package.
    labs_api.write_text(
        'pub const LAB_PREFLIGHT_CAVEATS: &[LabPreflightCaveat] = &[LabPreflightCaveat {\n'
        '    toolkit: "enzo-grackle",\n'
        '    package: "gracklepy",\n'
        '    pinned_version: "1.2",\n'
        '    python_abi: "cp312",\n'
        '    wheel_platforms: &["linux-x86_64"],\n'
        '    no_wheel_platforms: &[ /* none */ ],\n'
        '    caveat: "test",\n'
        '}];\n',
        encoding="utf-8",
    )
    other.unlink()
    report3 = mod.audit_repository(repo)
    assert not report3.ok
    assert "LAB_UPSTREAM_PKG_MISSING_FROM_LOCK" in _violation_codes(report3)


def test_fallback_toml_parser_rejects_duplicate_keys() -> None:
    with pytest.raises(mod.TomlParseError, match="Duplicate TOML key"):
        mod._parse_toml_fallback('[project]\nversion = "0"\nversion = "1"\n')
    with pytest.raises(mod.TomlParseError, match="Duplicate inline table key"):
        mod._parse_toml_fallback('source = { registry = "a", registry = "b" }\n')


def test_detects_intersecting_resolution_markers_in_lockfile(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"
    base = lock_path.read_text(encoding="utf-8").replace(
        'source = { registry = "https://pypi.org/simple" }\n',
        'source = { registry = "https://pypi.org/simple" }\n'
        'resolution-markers = ["sys_platform == \'linux\'", "sys_platform == \'darwin\'"]\n',
        1,
    )
    overlapping_pkg = (
        "\n[[package]]\n"
        'name = "numpy"\n'
        'version = "2.1.3"\n'
        'source = { registry = "https://pypi.org/simple" }\n'
        'resolution-markers = ["sys_platform == \'linux\'"]\n'
        f'sdist = {{ url = "https://files.pythonhosted.org/numpy-2.1.3.tar.gz", hash = "sha256:{SAMPLE_SHA256}", size = 900 }}\n'
    )
    lock_path.write_text(base + overlapping_pkg, encoding="utf-8")
    report = mod.audit_repository(repo)
    assert not report.ok
    assert "DUPLICATE_PACKAGE_CONFLICT" in _violation_codes(report)


def test_cli_returns_nonzero_on_corrupted_repo(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _build_minimal_repo(tmp_path)
    (repo / "toolkits" / "envs" / "alpha" / "uv.lock").unlink()
    rc = mod.main(["--repo-root", str(repo)])
    assert rc == 1
    out = capsys.readouterr().out
    assert "FAIL" in out
    assert "MISSING_LOCKFILE" in out


def test_allows_per_group_python_versions_and_tool_overrides(tmp_path: Path) -> None:
    repo = _build_minimal_repo(tmp_path)
    py_path = repo / "toolkits" / "envs" / "alpha" / "pyproject.toml"
    lock_path = repo / "toolkits" / "envs" / "alpha" / "uv.lock"

    # 1. Group pins Python 3.11 via requires-python = "==3.11.*" in both pyproject and uv.lock.
    py_path.write_text(
        py_path.read_text(encoding="utf-8").replace('requires-python = "==3.12.*"', 'requires-python = "==3.11.*"'),
        encoding="utf-8",
    )
    lock_path.write_text(
        lock_path.read_text(encoding="utf-8").replace('requires-python = "==3.12.*"', 'requires-python = "==3.11.*"'),
        encoding="utf-8",
    )
    report_311 = mod.audit_repository(repo)
    assert report_311.ok, [v.to_dict() for v in report_311.all_violations]
    assert report_311.groups[0].python_version == "3.11"

    # 2. Universal requires-python >=3.10 with [tool.halosight].python-version = "3.13".
    py_path.write_text(
        py_path.read_text(encoding="utf-8")
        .replace('requires-python = "==3.11.*"', 'requires-python = ">=3.10"')
        .replace("[tool.halosight]\n", '[tool.halosight]\npython-version = "3.13"\n'),
        encoding="utf-8",
    )
    lock_path.write_text(
        lock_path.read_text(encoding="utf-8").replace('requires-python = "==3.11.*"', 'requires-python = ">=3.10"'),
        encoding="utf-8",
    )
    report_313 = mod.audit_repository(repo)
    assert report_313.ok, [v.to_dict() for v in report_313.all_violations]
    assert report_313.groups[0].python_version == "3.13"

    # 3. Rejects < 3.10 override or requires-python.
    py_path.write_text(
        py_path.read_text(encoding="utf-8").replace('python-version = "3.13"', 'python-version = "3.9"'),
        encoding="utf-8",
    )
    report_bad = mod.audit_repository(repo)
    assert not report_bad.ok
    assert "INVALID_GROUP_PYTHON_VERSION" in _violation_codes(report_bad)
