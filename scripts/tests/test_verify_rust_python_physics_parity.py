"""Offline unit tests for scripts/verify_rust_python_physics_parity.py."""

from __future__ import annotations

import json
import math
import re
import shutil
import sys
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = SCRIPTS_DIR.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_rust_python_physics_parity as auditor  # noqa: E402

SOURCE_REL_PATHS = (
    auditor.RUST_COSMOLOGY_REL,
    auditor.RUST_VOIGT_FIT_REL,
    auditor.RUST_IONIZATION_REL,
    auditor.RUST_KINEMATICS_REL,
    auditor.PY_COSMOLOGY_REL,
    auditor.PY_ATOMIC_DATA_REL,
    auditor.PY_SPECTRA_UTILS_REL,
    auditor.PY_DIAGNOSTICS_REL,
    auditor.PY_UNITS_REL,
)


def _clone_physics_sources(tmp_path: Path) -> Path:
    """Copy the 8 audited Rust and Python source files into an isolated temp repo."""
    fake_root = tmp_path / "repo"
    for rel in SOURCE_REL_PATHS:
        src = REPO_ROOT / rel
        dst = fake_root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    return fake_root


def _replace_once(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    assert old in text, f"Expected snippet not found in {path}: {old!r}"
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


# ---------------------------------------------------------------------------
# 1. Real repository parity (0 drift violations)
# ---------------------------------------------------------------------------


def test_real_repo_has_zero_physics_parity_violations() -> None:
    report = auditor.audit_repository(REPO_ROOT)

    assert report.passed is True, auditor.format_human_report(report)
    assert report.counts["violation_count"] == 0
    assert report.violations == ()
    assert report.counts["total_checks"] == report.counts["passed_checks"]
    assert report.counts["cosmology_checks"] >= 26
    assert report.counts["python_atomic_transitions"] == 32
    assert report.counts["rust_ion_specs"] == 16
    assert report.counts["rust_line_id_catalog"] >= 54
    assert report.counts["constant_checks"] >= 7


def test_cli_real_repo_human_and_json_output(capsys: pytest.CaptureFixture[str]) -> None:
    rc_human = auditor.main(["--repo-root", str(REPO_ROOT)])
    out_human = capsys.readouterr().out
    assert rc_human == 0
    assert "Rust-Python Physics Parity Audit: PASS" in out_human
    assert "violations=0" in out_human

    rc_json = auditor.main(["--repo-root", str(REPO_ROOT), "--json"])
    out_json = capsys.readouterr().out
    assert rc_json == 0
    payload = json.loads(out_json)
    assert payload["passed"] is True
    assert payload["counts"]["violation_count"] == 0
    assert len(payload["checks"]) == payload["counts"]["total_checks"]


def test_strict_planck18_exact_flags_documented_table2_split() -> None:
    report = auditor.audit_repository(REPO_ROOT, strict_planck18_exact=True)
    assert report.passed is False
    violated_names = {v.name for v in report.violations}
    assert violated_names == {
        "cosmology.planck18.H0",
        "cosmology.planck18.omega_m",
        "cosmology.planck18.omega_lambda",
    }


# ---------------------------------------------------------------------------
# 2. Synthetic cosmology drift fixtures
# ---------------------------------------------------------------------------


def test_synthetic_mismatched_h0_in_python_fails(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    _replace_once(
        fake_root / auditor.PY_COSMOLOGY_REL,
        "DEFAULT_H0_KMS_MPC: float = 67.66",
        "DEFAULT_H0_KMS_MPC: float = 70.0",
    )

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    violated_names = [v.name for v in report.violations]
    assert violated_names == ["cosmology.planck18.H0"]

    rc = auditor.main(["--repo-root", str(fake_root)])
    out = capsys.readouterr().out
    assert rc == 1
    assert "FAIL" in out
    assert "cosmology.planck18.H0" in out


def test_synthetic_mismatched_h0_in_rust_fails(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    _replace_once(
        fake_root / auditor.RUST_COSMOLOGY_REL,
        "pub const PLANCK18_H0_KMS_MPC: f64 = 67.36;",
        "pub const PLANCK18_H0_KMS_MPC: f64 = 68.50;",
    )

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    assert [v.name for v in report.violations] == ["cosmology.planck18.H0"]


def test_synthetic_unified_planck18_passes_strict_mode(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    py_cosmo = fake_root / auditor.PY_COSMOLOGY_REL
    _replace_once(py_cosmo, "DEFAULT_H0_KMS_MPC: float = 67.66", "DEFAULT_H0_KMS_MPC: float = 67.36")
    _replace_once(py_cosmo, "DEFAULT_OMEGA_M: float = 0.3111", "DEFAULT_OMEGA_M: float = 0.3153")
    _replace_once(py_cosmo, "DEFAULT_OMEGA_LAMBDA: float = 0.6889", "DEFAULT_OMEGA_LAMBDA: float = 0.6847")

    report = auditor.audit_repository(fake_root, strict_planck18_exact=True)
    assert report.passed is True
    assert report.violations == ()
    assert report.notes == ()


def test_synthetic_broken_flatness_and_drifted_c_kms(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    py_cosmo = fake_root / auditor.PY_COSMOLOGY_REL
    _replace_once(py_cosmo, "DEFAULT_OMEGA_LAMBDA: float = 0.6889", "DEFAULT_OMEGA_LAMBDA: float = 0.7000")
    _replace_once(py_cosmo, "C_KMS: float = 299_792.458", "C_KMS: float = 300_000.0")

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    violated = {v.name for v in report.violations}
    assert "cosmology.planck18.python_flatness" in violated
    assert "cosmology.planck18.omega_lambda" in violated
    assert "cosmology.C_KMS" in violated
    assert "constants.C_KMS.kinematics_vs_cosmology" in violated


def test_synthetic_drifted_gl16_quadrature_node_fails(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    _replace_once(
        fake_root / auditor.PY_COSMOLOGY_REL,
        "0.095_012_509_837_637_44,",
        "0.095_999_999_999_999_99,",
    )

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    assert [v.name for v in report.violations] == ["cosmology.GL16_HALF_X[0]"]


# ---------------------------------------------------------------------------
# 3. Synthetic atomic transition drift & missing transition fixtures
# ---------------------------------------------------------------------------


def test_synthetic_mismatched_f_osc_fails(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    _replace_once(
        fake_root / auditor.PY_ATOMIC_DATA_REL,
        'name="OVI_1032",\n        ion="O VI",\n        lambda_rest_a=1031.9261,\n        f_osc=0.1325,',
        'name="OVI_1032",\n        ion="O VI",\n        lambda_rest_a=1031.9261,\n        f_osc=0.1450,',
    )

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    violated = {v.name for v in report.violations}
    assert violated == {
        "atomic.voigt_fit.OVI_1032.f_osc",
        "atomic.ionization.OVI.f_osc",
    }


def test_synthetic_mismatched_wavelength_and_gamma_and_mass_fails(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    _replace_once(
        fake_root / auditor.RUST_VOIGT_FIT_REL,
        'id: "CIV_1548",\n        ion: "C IV",\n        label: "C IV 1548.20",\n        band: "UV",\n        lambda_rest_a: 1548.2040,',
        'id: "CIV_1548",\n        ion: "C IV",\n        label: "C IV 1548.20",\n        band: "UV",\n        lambda_rest_a: 1548.1950,',
    )
    _replace_once(
        fake_root / auditor.PY_ATOMIC_DATA_REL,
        'name="HI_1216",\n        ion="H I",\n        lambda_rest_a=1215.6701,\n        f_osc=0.4164,\n        gamma_s=6.265e8,',
        'name="HI_1216",\n        ion="H I",\n        lambda_rest_a=1215.6701,\n        f_osc=0.4164,\n        gamma_s=6.500e8,',
    )
    _replace_once(
        fake_root / auditor.PY_ATOMIC_DATA_REL,
        'name="MgII_2796",\n        ion="Mg II",\n        lambda_rest_a=2796.3543,\n        f_osc=0.6155,\n        gamma_s=2.625e8,\n        atomic_mass_amu=24.305,',
        'name="MgII_2796",\n        ion="Mg II",\n        lambda_rest_a=2796.3543,\n        f_osc=0.6155,\n        gamma_s=2.625e8,\n        atomic_mass_amu=25.000,',
    )

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    violated = {v.name for v in report.violations}
    assert "atomic.voigt_fit.CIV_1548.lambda_rest_a" in violated
    assert "atomic.voigt_fit.HI_1216.gamma_s" in violated
    assert "atomic.ionization.HI.gamma_s" in violated
    assert "atomic.voigt_fit.MgII_2796.mass_amu" in violated
    assert "atomic.ionization.MgII.mass_amu" in violated


def test_synthetic_missing_transition_in_rust_line_id_catalog_fails(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    _replace_once(
        fake_root / auditor.PY_ATOMIC_DATA_REL,
        '    AtomicTransition(\n        name="FeXVII_15.01",',
        (
            '    AtomicTransition(\n'
            '        name="FakeIon_9999",\n'
            '        ion="Fake I",\n'
            '        lambda_rest_a=9999.0,\n'
            '        f_osc=0.5,\n'
            '        gamma_s=1.0e8,\n'
            '        atomic_mass_amu=12.0,\n'
            '        reference=_MORTON_2003,\n'
            '    ),\n'
            '    AtomicTransition(\n        name="FeXVII_15.01",'
        ),
    )

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    assert [v.name for v in report.violations] == ["atomic.voigt_fit.FakeIon_9999.present"]


def test_synthetic_missing_core_ion_in_python_atomic_data_fails(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    py_atomic = fake_root / auditor.PY_ATOMIC_DATA_REL
    text = py_atomic.read_text(encoding="utf-8")
    # Remove both Ne VIII transitions from ATOMIC_TRANSITIONS
    updated = re.sub(
        r"    # --- Ne VIII EUV doublet ---.*?    # --- X-ray resonance transitions ---",
        "    # --- X-ray resonance transitions ---",
        text,
        count=1,
        flags=re.DOTALL,
    )
    assert updated != text
    py_atomic.write_text(updated, encoding="utf-8")

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    assert [v.name for v in report.violations] == ["atomic.ionization.NeVIII.present"]


# ---------------------------------------------------------------------------
# 4. Synthetic fundamental physical constants drift fixtures
# ---------------------------------------------------------------------------


def test_synthetic_drifted_fundamental_constants_fail(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    rust_kin = fake_root / auditor.RUST_KINEMATICS_REL
    _replace_once(
        rust_kin,
        "pub const TWO_KB_OVER_MP_KMS2_PER_K: f64 = 0.016_628_925;",
        "pub const TWO_KB_OVER_MP_KMS2_PER_K: f64 = 0.016_500_000;",
    )
    _replace_once(
        rust_kin,
        "pub const AOD_CONST: f64 = 3.767_885e14;",
        "pub const AOD_CONST: f64 = 3.760_000e14;",
    )
    _replace_once(
        fake_root / auditor.PY_DIAGNOSTICS_REL,
        "v95 = _interp_velocity_at_cdf(vel, norm_cdf, 0.95)",
        "v95 = _interp_velocity_at_cdf(vel, norm_cdf, 0.90)",
    )

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    violated = {v.name for v in report.violations}
    assert violated == {
        "constants.TWO_KB_OVER_U_KMS2_PER_K",
        "constants.AOD_PREFACTOR_CM2_KMS_A",
        "constants.DV90_UPPER_QUANTILE",
    }


# ---------------------------------------------------------------------------
# 5. Error handling & safe parser unit tests
# ---------------------------------------------------------------------------


def test_missing_source_file_returns_exit_code_2(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    (fake_root / auditor.RUST_KINEMATICS_REL).unlink()

    with pytest.raises(auditor.ParityParseError):
        auditor.audit_repository(fake_root)

    rc_plain = auditor.main(["--repo-root", str(fake_root)])
    err_plain = capsys.readouterr().err
    assert rc_plain == 2
    assert "ERROR:" in err_plain

    rc_json = auditor.main(["--repo-root", str(fake_root), "--json"])
    out_json = capsys.readouterr().out
    assert rc_json == 2
    payload = json.loads(out_json)
    assert payload["passed"] is False
    assert "Missing Rust source file" in payload["error"]


def test_rust_block_comments_do_not_mask_drifted_live_constant(tmp_path: Path) -> None:
    fake_root = _clone_physics_sources(tmp_path)
    _replace_once(
        fake_root / auditor.RUST_KINEMATICS_REL,
        "pub const AOD_CONST: f64 = 3.767_885e14;",
        (
            "/* Legacy value kept in nested block comment:\n"
            "   /* nested: pub const AOD_CONST: f64 = 3.767_885e14; */\n"
            "   pub const AOD_CONST: f64 = 3.767_885e14;\n"
            "*/\n"
            "pub const AOD_CONST: f64 = 9.0e14;"
        ),
    )

    report = auditor.audit_repository(fake_root)
    assert report.passed is False
    assert [v.name for v in report.violations] == ["constants.AOD_PREFACTOR_CM2_KMS_A"]
    assert report.violations[0].rust_value == pytest.approx(9.0e14)


def test_rust_numeric_expr_evaluator() -> None:
    val = auditor._eval_rust_numeric_expr(
        "(1.672_621_923_69e-24 * 1.0e10) / (2.0 * 1.380_649e-16)",
        {},
    )
    expected = (1.67262192369e-24 * 1.0e10) / (2.0 * 1.380649e-16)
    assert math.isclose(val, expected, rel_tol=1e-15)

    pi_val = auditor._eval_rust_numeric_expr("2.0_f64 * std::f64::consts::PI // comment", {})
    assert math.isclose(pi_val, 2.0 * math.pi, rel_tol=1e-15)

    with pytest.raises(ValueError):
        auditor._eval_rust_numeric_expr("unknown_ident + 1.0", {})


def test_extract_python_constants_follows_units_imports(tmp_path: Path) -> None:
    (tmp_path / "units.py").write_text("C_CM_S: float = 2.997_924_58e10\nKM_CM: float = 1.0e5\n", encoding="utf-8")
    module = tmp_path / "spectra_utils.py"
    module.write_text(
        "from .units import C_CM_S as SPEED_OF_LIGHT_CMS, KM_CM\n"
        "SPEED_OF_LIGHT_KMS: float = SPEED_OF_LIGHT_CMS / KM_CM\n",
        encoding="utf-8",
    )
    scalars, _ = auditor.extract_python_constants(module)
    assert scalars["SPEED_OF_LIGHT_CMS"] == 2.99792458e10
    assert scalars["SPEED_OF_LIGHT_KMS"] == pytest.approx(299792.458, rel=1e-15)
