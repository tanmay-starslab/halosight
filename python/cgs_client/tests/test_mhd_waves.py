"""Unit tests for pure-Python ideal & resistive MHD wave speeds and reconnection."""

from __future__ import annotations

import math
from typing import Any

import pytest

import cgs_client.mhd_waves as mhd_waves
from cgs_client.mhd_waves import (
    DEFAULT_COULOMB_LOG,
    KM_CM,
    PC_CM,
    SPITZER_ETA_M_PREFACTOR_CM2_S,
    lundquist_number,
    magnetic_jeans_mass_ratio,
    magnetic_reynolds_number,
    magnetosonic_phase_speeds_kms,
    spitzer_magnetic_diffusivity_cm2_s,
    sweet_parker_reconnection_speed_kms,
)


class bool_:  # noqa: N801 - mimics numpy.bool_ type name without numpy dependency
    """Minimal stand-in for numpy.bool_ to verify bool-like rejection."""


def test_magnetosonic_exact_parallel_and_perpendicular_limits() -> None:
    # Parallel propagation (theta = 0, +-180, 360 deg): (min(c_s, v_A), max(c_s, v_A)).
    for theta in (0.0, 180.0, -180.0, 360.0, -360.0):
        v_slow, v_fast = magnetosonic_phase_speeds_kms(10.0, 25.0, theta)
        assert v_slow == 10.0
        assert v_fast == 25.0

        v_slow2, v_fast2 = magnetosonic_phase_speeds_kms(40.0, 12.0, theta)
        assert v_slow2 == 12.0
        assert v_fast2 == 40.0

        # Equal speeds c_s == v_A at parallel propagation: degenerate (c_s, c_s).
        v_slow3, v_fast3 = magnetosonic_phase_speeds_kms(15.0, 15.0, theta)
        assert v_slow3 == 15.0
        assert v_fast3 == 15.0

    # Perpendicular propagation (theta = 90, -90, 270 deg): (0, sqrt(c_s^2 + v_A^2)).
    for theta in (90.0, -90.0, 270.0, -270.0):
        v_slow, v_fast = magnetosonic_phase_speeds_kms(3.0, 4.0, theta)
        assert v_slow == 0.0
        assert v_fast == pytest.approx(5.0, rel=1e-15)

        v_slow2, v_fast2 = magnetosonic_phase_speeds_kms(12.0, 5.0, theta)
        assert v_slow2 == 0.0
        assert v_fast2 == pytest.approx(13.0, rel=1e-15)


def test_magnetosonic_ordering_and_exact_algebraic_identities() -> None:
    speed_pairs = (
        (10.0, 30.0),
        (30.0, 10.0),
        (20.0, 20.0),
        (0.5, 500.0),
        (500.0, 0.5),
    )
    angles = (0.0, 1.0, 15.0, 30.0, 45.0, 60.0, 75.0, 89.0, 89.9999, 90.0, 135.0, -45.0)

    for cs, va in speed_pairs:
        c_min = min(cs, va)
        c_max = max(cs, va)
        for theta in angles:
            v_slow, v_fast = magnetosonic_phase_speeds_kms(cs, va, theta)
            # Friedrichs ordering: 0 <= v_slow <= min(c_s, v_A) <= max(c_s, v_A) <= v_fast.
            assert 0.0 <= v_slow <= c_min + 1e-12 * c_max
            assert c_max - 1e-12 * c_max <= v_fast <= math.hypot(cs, va) + 1e-12 * c_max
            assert v_slow <= v_fast

            # Exact sum-of-squares identity: v_slow^2 + v_fast^2 == c_s^2 + v_A^2.
            assert (v_slow * v_slow + v_fast * v_fast) == pytest.approx(
                cs * cs + va * va, rel=1e-14
            )

            # Exact Vieta product identity: v_slow * v_fast == c_s * v_A * |cos(theta)|.
            expected_prod = cs * va * abs(math.cos(math.radians(theta)))
            if theta % 180.0 == 90.0:
                assert v_slow * v_fast == 0.0
            else:
                assert (v_slow * v_fast) == pytest.approx(expected_prod, rel=1e-14, abs=1e-15)


def test_magnetosonic_oblique_closed_form_symmetry_and_extreme_regimes() -> None:
    # Closed-form check at c_s = v_A = v0, theta = 45 deg:
    # discriminant = 4 v0^4 sin^2(45) = 2 v0^4 -> sqrt = sqrt(2) v0^2
    # v_pm^2 = v0^2 * (1 +- 1/sqrt(2)).
    v0 = 100.0
    v_slow, v_fast = magnetosonic_phase_speeds_kms(v0, v0, 45.0)
    assert v_slow == pytest.approx(v0 * math.sqrt(1.0 - math.sqrt(0.5)), rel=1e-15)
    assert v_fast == pytest.approx(v0 * math.sqrt(1.0 + math.sqrt(0.5)), rel=1e-15)

    # Symmetry in theta: evenness, 180-deg periodicity, and reflection across 90 deg.
    ref = magnetosonic_phase_speeds_kms(18.0, 32.0, 37.0)
    for equiv in (-37.0, 143.0, 217.0, -143.0, 397.0):
        got = magnetosonic_phase_speeds_kms(18.0, 32.0, equiv)
        assert got[0] == pytest.approx(ref[0], rel=1e-14)
        assert got[1] == pytest.approx(ref[1], rel=1e-14)

    # Zero-speed limits (cold plasma c_s = 0, unmagnetized v_A = 0, and both zero).
    assert magnetosonic_phase_speeds_kms(0.0, 25.0, 30.0) == (0.0, 25.0)
    assert magnetosonic_phase_speeds_kms(15.0, 0.0, 60.0) == (0.0, 15.0)
    assert magnetosonic_phase_speeds_kms(0.0, 0.0, 45.0) == (0.0, 0.0)

    # Cancellation safety at extreme speed ratio (v_A >> c_s) and near-perpendicular angle.
    cs_tiny = 1.0e-8
    va_huge = 1.0e8
    v_slow_ext, v_fast_ext = magnetosonic_phase_speeds_kms(cs_tiny, va_huge, 60.0)
    assert v_fast_ext == pytest.approx(va_huge, rel=1e-15)
    # In the low-beta limit c_s << v_A: v_slow -> c_s * |cos(theta)| = 0.5 * c_s.
    assert v_slow_ext == pytest.approx(cs_tiny * 0.5, rel=1e-12)

    # Overflow safety at huge finite speeds (where direct squaring would overflow float64).
    v_slow_big, v_fast_big = magnetosonic_phase_speeds_kms(3.0e200, 4.0e200, 30.0)
    assert math.isfinite(v_slow_big) and math.isfinite(v_fast_big)
    assert v_slow_big > 0.0 and v_fast_big > v_slow_big

    # Integer inputs accepted cleanly.
    assert magnetosonic_phase_speeds_kms(3, 4, 90) == (0.0, pytest.approx(5.0, rel=1e-15))


def test_spitzer_magnetic_diffusivity_benchmark_and_scaling() -> None:
    # Exact normalization at T = 10^6 K, ln(Lambda) = 20 -> 5.2e11 * 20 * 10^-9 = 1.04e4 cm^2 s^-1
    # (equivalent to 1.04 m^2 s^-1, matching Priest 2014: eta = 5.2e7 * ln(Lambda) * T^(-3/2) m^2/s).
    eta_1e6_default = spitzer_magnetic_diffusivity_cm2_s(1.0e6)
    assert DEFAULT_COULOMB_LOG == 20.0
    assert eta_1e6_default == pytest.approx(1.04e4, rel=1e-15)

    # Exact benchmark at T = 10^4 K, ln(Lambda) = 10 -> 5.2e11 * 10 * 10^-6 = 5.2e6 cm^2 s^-1.
    eta_1e4_ln10 = spitzer_magnetic_diffusivity_cm2_s(1.0e4, coulomb_ln=10.0)
    assert eta_1e4_ln10 == pytest.approx(5.2e6, rel=1e-15)

    # Default coulomb_ln = 20.0 doubles the ln(Lambda) = 10 value.
    eta_default = spitzer_magnetic_diffusivity_cm2_s(1.0e4)
    assert eta_default == pytest.approx(2.0 * eta_1e4_ln10, rel=1e-15)
    assert eta_default == pytest.approx(
        SPITZER_ETA_M_PREFACTOR_CM2_S * 20.0 * math.pow(1.0e4, -1.5), rel=1e-15
    )

    # Exact T^(-3/2) scaling: increasing T by 4x decreases eta_m by 8x; 100x decreases by 1000x.
    assert spitzer_magnetic_diffusivity_cm2_s(4.0e4) == pytest.approx(
        eta_default / 8.0, rel=1e-15
    )
    assert spitzer_magnetic_diffusivity_cm2_s(1.0e6) == pytest.approx(
        eta_default / 1000.0, rel=1e-15
    )

    # Exact linear scaling in coulomb_ln.
    assert spitzer_magnetic_diffusivity_cm2_s(1.0e6, coulomb_ln=40.0) == pytest.approx(
        2.0 * spitzer_magnetic_diffusivity_cm2_s(1.0e6, coulomb_ln=20.0), rel=1e-15
    )

    # Integer inputs accepted identically.
    assert spitzer_magnetic_diffusivity_cm2_s(10000, coulomb_ln=20) == pytest.approx(
        eta_default, rel=1e-15
    )


def test_magnetic_reynolds_and_lundquist_numbers() -> None:
    v_kms = 100.0
    length_pc = 10.0
    eta = spitzer_magnetic_diffusivity_cm2_s(1.0e6, coulomb_ln=20.0)

    rm = magnetic_reynolds_number(v_kms, length_pc, eta)
    expected = (v_kms * KM_CM) * (length_pc * PC_CM) / eta
    assert rm == pytest.approx(expected, rel=1e-14)
    # Astrophysical plasmas are overwhelmingly in the ideal-MHD regime (R_m >> 1).
    assert rm > 1.0e20

    # Lundquist number equals R_m when v_A == v.
    s = lundquist_number(v_kms, length_pc, eta)
    assert s == pytest.approx(rm, rel=1e-15)

    # Exact linear scaling in speed and length, inverse scaling in eta_m.
    assert magnetic_reynolds_number(2.0 * v_kms, length_pc, eta) == pytest.approx(
        2.0 * rm, rel=1e-15
    )
    assert magnetic_reynolds_number(v_kms, 3.0 * length_pc, eta) == pytest.approx(
        3.0 * rm, rel=1e-15
    )
    assert magnetic_reynolds_number(v_kms, length_pc, 4.0 * eta) == pytest.approx(
        0.25 * rm, rel=1e-15
    )

    assert lundquist_number(2.0 * v_kms, length_pc, eta) == pytest.approx(2.0 * s, rel=1e-15)
    assert lundquist_number(v_kms, 0.5 * length_pc, eta) == pytest.approx(0.5 * s, rel=1e-15)
    assert lundquist_number(v_kms, length_pc, 5.0 * eta) == pytest.approx(0.2 * s, rel=1e-15)

    # Zero velocity gives zero R_m / S.
    assert magnetic_reynolds_number(0.0, length_pc, eta) == 0.0
    assert lundquist_number(0.0, length_pc, eta) == 0.0

    # Integer inputs accepted identically.
    assert magnetic_reynolds_number(100, 10, 1000) == pytest.approx(
        magnetic_reynolds_number(100.0, 10.0, 1000.0), rel=1e-15
    )
    assert lundquist_number(100, 10, 1000) == pytest.approx(
        lundquist_number(100.0, 10.0, 1000.0), rel=1e-15
    )


def test_sweet_parker_reconnection_speed_scaling_and_limits() -> None:
    # Boundary S = 1 -> v_rec = v_A.
    assert sweet_parker_reconnection_speed_kms(50.0, 1.0) == pytest.approx(50.0, rel=1e-15)

    # Exact S^(-1/2) scaling: S = 10^4 -> v_A / 100; S = 10^8 -> v_A / 10^4.
    v_rec_1e4 = sweet_parker_reconnection_speed_kms(100.0, 1.0e4)
    assert v_rec_1e4 == pytest.approx(1.0, rel=1e-15)
    assert sweet_parker_reconnection_speed_kms(100.0, 1.0e8) == pytest.approx(1.0e-2, rel=1e-15)
    assert sweet_parker_reconnection_speed_kms(100.0, 4.0e4) == pytest.approx(
        0.5 * v_rec_1e4, rel=1e-15
    )

    # Exact linear scaling in v_A and zero v_A limit.
    assert sweet_parker_reconnection_speed_kms(250.0, 1.0e4) == pytest.approx(2.5, rel=1e-15)
    assert sweet_parker_reconnection_speed_kms(0.0, 1.0e6) == 0.0

    # Integer inputs accepted identically.
    assert sweet_parker_reconnection_speed_kms(100, 10000) == pytest.approx(1.0, rel=1e-15)


def test_magnetic_jeans_mass_ratio_benchmarks_and_asymptotics() -> None:
    # Equipartition beta = 1 -> (1 + 1)^(3/2) = 2*sqrt(2).
    assert magnetic_jeans_mass_ratio(1.0) == pytest.approx(2.0 * math.sqrt(2.0), rel=1e-15)

    # beta = 1/3 -> (1 + 3)^(3/2) = 4^(3/2) = 8.0 exactly.
    assert magnetic_jeans_mass_ratio(1.0 / 3.0) == pytest.approx(8.0, rel=1e-15)

    # High-beta hydrodynamic limit -> approaches 1.0 from above.
    assert magnetic_jeans_mass_ratio(1.0e6) == pytest.approx(1.0 + 1.5e-6, rel=1e-12)
    assert magnetic_jeans_mass_ratio(1.0e20) == pytest.approx(1.0, rel=1e-15)

    # Low-beta magnetically dominated regime -> scales as beta^(-3/2).
    assert magnetic_jeans_mass_ratio(1.0e-4) == pytest.approx(
        math.pow(1.0e4, 1.5) * math.pow(1.0 + 1.0e-4, 1.5), rel=1e-14
    )

    # Strictly monotonically decreasing with plasma beta.
    betas = (1.0e-3, 1.0e-2, 0.1, 0.5, 1.0, 5.0, 50.0, 1.0e4)
    ratios = [magnetic_jeans_mass_ratio(b) for b in betas]
    for prev, curr in zip(ratios, ratios[1:]):
        assert curr < prev
        assert curr > 1.0

    # Integer input accepted identically.
    assert magnetic_jeans_mass_ratio(1) == pytest.approx(2.0 * math.sqrt(2.0), rel=1e-15)


@pytest.mark.parametrize(
    "bad",
    [True, False, bool_(), "10", None, 1 + 2j, float("nan"), float("inf"), float("-inf")],
)
def test_validation_rejects_booleans_non_numeric_and_non_finite(bad: Any) -> None:
    with pytest.raises(ValueError):
        magnetosonic_phase_speeds_kms(bad, 10.0, 45.0)
    with pytest.raises(ValueError):
        magnetosonic_phase_speeds_kms(10.0, bad, 45.0)
    with pytest.raises(ValueError):
        magnetosonic_phase_speeds_kms(10.0, 10.0, bad)

    with pytest.raises(ValueError):
        spitzer_magnetic_diffusivity_cm2_s(bad)
    with pytest.raises(ValueError):
        spitzer_magnetic_diffusivity_cm2_s(1.0e4, coulomb_ln=bad)

    with pytest.raises(ValueError):
        magnetic_reynolds_number(bad, 1.0, 1.0e5)
    with pytest.raises(ValueError):
        magnetic_reynolds_number(10.0, bad, 1.0e5)
    with pytest.raises(ValueError):
        magnetic_reynolds_number(10.0, 1.0, bad)

    with pytest.raises(ValueError):
        lundquist_number(bad, 1.0, 1.0e5)
    with pytest.raises(ValueError):
        lundquist_number(10.0, bad, 1.0e5)
    with pytest.raises(ValueError):
        lundquist_number(10.0, 1.0, bad)

    with pytest.raises(ValueError):
        sweet_parker_reconnection_speed_kms(bad, 100.0)
    with pytest.raises(ValueError):
        sweet_parker_reconnection_speed_kms(10.0, bad)

    with pytest.raises(ValueError):
        magnetic_jeans_mass_ratio(bad)


def test_validation_domain_and_sign_guards() -> None:
    # Negative speeds in magnetosonic_phase_speeds_kms.
    with pytest.raises(ValueError, match="c_s_kms"):
        magnetosonic_phase_speeds_kms(-1.0, 10.0, 30.0)
    with pytest.raises(ValueError, match="v_a_kms"):
        magnetosonic_phase_speeds_kms(10.0, -1.0, 30.0)

    # Non-positive temp_k or coulomb_ln in spitzer_magnetic_diffusivity_cm2_s.
    for val in (0.0, -100.0):
        with pytest.raises(ValueError, match="temp_k"):
            spitzer_magnetic_diffusivity_cm2_s(val)
        with pytest.raises(ValueError, match="coulomb_ln"):
            spitzer_magnetic_diffusivity_cm2_s(1.0e4, coulomb_ln=val)

    # Domain guards for magnetic_reynolds_number and lundquist_number.
    with pytest.raises(ValueError, match="v_kms"):
        magnetic_reynolds_number(-1.0, 1.0, 1.0e5)
    with pytest.raises(ValueError, match="v_alfven_kms"):
        lundquist_number(-1.0, 1.0, 1.0e5)
    for val in (0.0, -5.0):
        with pytest.raises(ValueError, match="length_pc"):
            magnetic_reynolds_number(10.0, val, 1.0e5)
        with pytest.raises(ValueError, match="eta_m_cm2_s"):
            magnetic_reynolds_number(10.0, 1.0, val)
        with pytest.raises(ValueError, match="length_pc"):
            lundquist_number(10.0, val, 1.0e5)
        with pytest.raises(ValueError, match="eta_m_cm2_s"):
            lundquist_number(10.0, 1.0, val)

    # Domain guards for sweet_parker_reconnection_speed_kms (v_A >= 0, S >= 1).
    with pytest.raises(ValueError, match="v_alfven_kms"):
        sweet_parker_reconnection_speed_kms(-5.0, 10.0)
    for bad_s in (-10.0, 0.0, 0.5, 0.999999):
        with pytest.raises(ValueError, match="lundquist_s"):
            sweet_parker_reconnection_speed_kms(10.0, bad_s)

    # Domain guards for magnetic_jeans_mass_ratio (beta > 0).
    for val in (0.0, -0.5, -10.0):
        with pytest.raises(ValueError, match="beta_plasma"):
            magnetic_jeans_mass_ratio(val)


def test_module_all_exports_present() -> None:
    for name in mhd_waves.__all__:
        assert hasattr(mhd_waves, name)
