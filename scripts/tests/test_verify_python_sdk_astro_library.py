"""Offline unit and repository-integration tests for verify_python_sdk_astro_library.py."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Optional

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SCRIPTS_DIR.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_python_sdk_astro_library as mod  # noqa: E402


def _setup_sdk_dirs(tmp_path: Path) -> tuple[Path, Path]:
    pkg_dir = tmp_path / "python" / "cgs_client" / "cgs_client"
    tests_dir = tmp_path / "python" / "cgs_client" / "tests"
    pkg_dir.mkdir(parents=True, exist_ok=True)
    tests_dir.mkdir(parents=True, exist_ok=True)
    return pkg_dir, tests_dir


def _write_astro_module(
    tmp_path: Path,
    stem: str,
    content: str,
    *,
    create_test: bool = True,
    test_content: Optional[str] = None,
) -> Path:
    pkg_dir, tests_dir = _setup_sdk_dirs(tmp_path)
    mod_path = pkg_dir / f"{stem}.py"
    mod_path.write_text(content, encoding="utf-8")
    if create_test:
        test_path = tests_dir / f"test_{stem}.py"
        test_path.write_text(
            test_content if test_content is not None else "def test_placeholder() -> None:\n    assert True\n",
            encoding="utf-8",
        )
    return mod_path


# ---------------------------------------------------------------------------
# Real repository integration tests
# ---------------------------------------------------------------------------


def test_real_repository_passes_with_zero_violations() -> None:
    """The live HaloSight repository must pass all astrophysics library invariants."""
    report = mod.audit_repository(REPO_ROOT)

    assert report.passed is True, (
        f"Expected 0 violations on real repo, found {report.violation_count}: "
        f"{report.violations}"
    )
    assert report.violation_count == 0
    assert report.violations == []
    assert report.module_count >= 100
    assert report.test_file_count == report.module_count
    assert report.public_symbol_count >= 500
    assert set(report.skipped_modules) == set(mod.EXCLUDED_MODULES)


def test_cli_real_repository_human_and_json(capsys: pytest.CaptureFixture[str]) -> None:
    """CLI exits 0 on the real repo in both human-readable and --json modes."""
    rc_human = mod.main(["--repo-root", str(REPO_ROOT)])
    out_human = capsys.readouterr().out
    assert rc_human == 0
    assert "HaloSight Python SDK Astrophysics Library Integrity Audit" in out_human
    assert "Status:                    PASS" in out_human

    rc_json = mod.main(["--repo-root", str(REPO_ROOT), "--json"])
    out_json = capsys.readouterr().out
    assert rc_json == 0
    payload = json.loads(out_json)
    assert payload["passed"] is True
    assert payload["module_count"] >= 100
    assert payload["test_file_count"] == payload["module_count"]
    assert payload["public_symbol_count"] >= 500
    assert payload["violations"] == []
    assert payload["violation_count"] == 0
    assert len(payload["modules"]) == payload["module_count"]


# ---------------------------------------------------------------------------
# CLI error handling & directory validation
# ---------------------------------------------------------------------------


def test_missing_package_dir_returns_exit_code_2(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    rc = mod.main(["--repo-root", str(tmp_path)])
    err = capsys.readouterr().err
    assert rc == 2
    assert "SDK package directory not found" in err


def test_missing_tests_dir_returns_exit_code_2(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (tmp_path / "python" / "cgs_client" / "cgs_client").mkdir(parents=True)
    rc = mod.main(["--repo-root", str(tmp_path)])
    err = capsys.readouterr().err
    assert rc == 2
    assert "SDK tests directory not found" in err


# ---------------------------------------------------------------------------
# Clean fixtures, exclusions, and informational metrics
# ---------------------------------------------------------------------------


def test_clean_fixture_allows_stdlib_and_cgs_client_imports_and_skips_core(
    tmp_path: Path,
) -> None:
    pkg_dir, _ = _setup_sdk_dirs(tmp_path)

    # Core non-physics modules must be skipped even if they import third-party libs.
    for core_name in mod.EXCLUDED_MODULES:
        (pkg_dir / core_name).write_text("import httpx\nimport numpy\n", encoding="utf-8")

    _write_astro_module(
        tmp_path,
        "good_physics",
        '''"""Pure-Python radiative transfer helpers."""

from __future__ import annotations

import math
from dataclasses import dataclass
from cgs_client import units
from . import atomic_data
from .units import KPC_TO_CM

__all__ = ["HaloModel", "virial_temperature"]


@dataclass(frozen=True)
class HaloModel:
    mass_msun: float


def virial_temperature(mass_msun: float) -> float:
    return math.log10(max(mass_msun, 1.0)) * 1e6 + KPC_TO_CM * 0.0 + (0.0 if units and atomic_data else 0.0)
''',
    )

    # Module without __future__.annotations or __all__ must still pass (informational only).
    _write_astro_module(
        tmp_path,
        "legacy_physics",
        '''"""Legacy physics module without __all__ or future annotations."""

import math


def sound_speed(temp_k: float) -> float:
    return math.sqrt(max(temp_k, 0.0))
''',
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is True
    assert report.module_count == 2
    assert report.test_file_count == 2
    assert report.public_symbol_count == 3
    assert report.future_annotations_count == 1
    assert report.explicit_all_count == 1
    assert set(report.skipped_modules) == set(mod.EXCLUDED_MODULES)
    assert report.violations == []


# ---------------------------------------------------------------------------
# Hard-fail violation detection
# ---------------------------------------------------------------------------


def test_catches_missing_test_file(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    _write_astro_module(
        tmp_path,
        "orphan_module",
        '''"""Orphan module with no matching test file."""

def compute(x: float) -> float:
    return x * 2.0
''',
        create_test=False,
    )

    rc = mod.main(["--repo-root", str(tmp_path), "--json"])
    payload = json.loads(capsys.readouterr().out)
    assert rc == 1
    assert payload["passed"] is False
    assert payload["module_count"] == 1
    assert payload["test_file_count"] == 0
    assert [v["rule"] for v in payload["violations"]] == ["missing-test-file"]
    assert "test_orphan_module.py" in payload["violations"][0]["message"]


def test_catches_missing_and_whitespace_docstrings(tmp_path: Path) -> None:
    _write_astro_module(
        tmp_path,
        "no_doc",
        """import math

def radius(x: float) -> float:
    return math.sqrt(x)
""",
    )
    _write_astro_module(
        tmp_path,
        "blank_doc",
        '''"""   \n\t  """

def flux(x: float) -> float:
    return x
''',
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is False
    rules_by_file = {v.file: v.rule for v in report.violations}
    assert rules_by_file == {
        "python/cgs_client/cgs_client/blank_doc.py": "missing-module-docstring",
        "python/cgs_client/cgs_client/no_doc.py": "missing-module-docstring",
    }


def test_catches_third_party_imports_top_level_and_nested(tmp_path: Path) -> None:
    _write_astro_module(
        tmp_path,
        "bad_imports",
        '''"""Module accidentally importing third-party packages."""

import numpy as np
from scipy.integrate import quad
from ..outside import secret


def integrate_flux(x: float) -> float:
    import astropy.units as u
    return float(np.sum([x])) + float(quad(lambda t: t, 0, 1)[0]) + float(bool(u)) + float(bool(secret))
''',
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is False
    rules = [v.rule for v in report.violations]
    assert rules == ["third-party-import"] * 4
    messages = " | ".join(v.message for v in report.violations)
    assert "numpy" in messages
    assert "scipy.integrate" in messages
    assert "astropy.units" in messages
    assert "..outside" in messages
    lines = sorted(v.line for v in report.violations)
    assert lines == [3, 4, 5, 9]


def test_catches_empty_stub_module(tmp_path: Path) -> None:
    _write_astro_module(
        tmp_path,
        "stub_only",
        '''"""Stub module with only private helpers and constants."""

SPEED_OF_LIGHT = 2.99792458e10


def _internal_helper(x: float) -> float:
    return x + 1.0
''',
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is False
    assert report.public_symbol_count == 0
    assert [v.rule for v in report.violations] == ["empty-module-stub"]


def test_catches_syntax_error_gracefully(tmp_path: Path) -> None:
    _write_astro_module(
        tmp_path,
        "broken_syntax",
        '''"""Broken module."""

def invalid(
''',
        create_test=False,
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is False
    assert sorted(v.rule for v in report.violations) == [
        "missing-test-file",
        "syntax-error",
    ]


def test_py39_stdlib_fallback(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """When sys.stdlib_module_names is absent (Python 3.9), the fallback set works cleanly."""
    monkeypatch.delattr(sys, "stdlib_module_names", raising=False)
    stdlib_names = mod.get_stdlib_module_names()
    assert stdlib_names is mod._PY39_STDLIB_FALLBACK
    assert "math" in stdlib_names
    assert "dataclasses" in stdlib_names
    assert "numpy" not in stdlib_names

    _write_astro_module(
        tmp_path,
        "py39_ok",
        '''"""Module using standard library under Py 3.9 fallback."""

from __future__ import annotations

import math
from dataclasses import dataclass


@dataclass(frozen=True)
class SpectrumPoint:
    wavelength_aa: float
    flux: float


def log_flux(pt: SpectrumPoint) -> float:
    return math.log10(max(pt.flux, 1e-30))
''',
    )

    report = mod.audit_repository(tmp_path)
    assert report.passed is True
    assert report.violations == []
