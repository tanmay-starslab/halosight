"""Unit tests for cgs_client.galaxy_bar_instability."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from cgs_client import galaxy_bar_instability as gbi
from cgs_client.galaxy_bar_instability import (
    EFSTATHIOU82_GAS_THRESHOLD,
    EFSTATHIOU82_STELLAR_THRESHOLD,
    FAST_BAR_MAX_RATIO,
    FAST_BAR_MIN_RATIO,
    G_KPC_KMS2_MSUN,
    BarPatternSummary,
    BarResonances,
    BarStabilityAssessment,
    angular_pattern_period_myr,
    assess_bar_stability,
    bar_pattern_speed_ratio,
    classify_bar_stability,
    efstathiou82_bar_stability_param,
    flat_curve_resonance_radii_kpc,
    summarize_flat_curve_bar_pattern,
    tremaine_weinberg84_pattern_speed_kms_kpc,
)


class TestConstantsAndExports:
    def test_g_galactic_units(self) -> None:
        # Standard IAU value: 4.30091727e-6 kpc (km/s)^2 Msun^-1
        assert math.isclose(G_KPC_KMS2_MSUN, 4.30091727003628e-6, rel_tol=1e-9)

    def test_all_exports_exist(self) -> None:
        for name in gbi.__all__:
            assert hasattr(gbi, name), f"Missing export {name!r}"


class TestEfstathiou82BarStability:
    def test_milky_way_like_disk_is_bar_unstable(self) -> None:
        # Typical MW-like exponential disk: v_max ~ 220 km/s, M_d ~ 5e10 Msun, R_d ~ 3 kpc
        eps = efstathiou82_bar_stability_param(220.0, 5.0e10, 3.0)
        expected = 220.0 / math.sqrt(G_KPC_KMS2_MSUN * 5.0e10 / 3.0)
        assert math.isclose(eps, expected, rel_tol=1e-12)
        assert eps < EFSTATHIOU82_STELLAR_THRESHOLD
        assert classify_bar_stability(eps) == "bar_unstable"

    def test_dark_matter_dominated_disk_is_bar_stable(self) -> None:
        # Low-mass disk in a massive halo: v_max = 220 km/s, M_d = 1e10 Msun, R_d = 3 kpc
        eps = efstathiou82_bar_stability_param(220.0, 1.0e10, 3.0)
        assert eps > EFSTATHIOU82_STELLAR_THRESHOLD
        assert classify_bar_stability(eps) == "bar_stable"

    def test_scaling_relations(self) -> None:
        base = efstathiou82_bar_stability_param(200.0, 4.0e10, 3.0)
        # Linear in v_max
        assert math.isclose(
            efstathiou82_bar_stability_param(400.0, 4.0e10, 3.0),
            2.0 * base,
            rel_tol=1e-12,
        )
        # Inverse square root in M_d
        assert math.isclose(
            efstathiou82_bar_stability_param(200.0, 1.6e11, 3.0),
            0.5 * base,
            rel_tol=1e-12,
        )
        # Square root in R_d
        assert math.isclose(
            efstathiou82_bar_stability_param(200.0, 4.0e10, 12.0),
            2.0 * base,
            rel_tol=1e-12,
        )

    def test_classify_bar_stability_thresholds_and_boundaries(self) -> None:
        assert classify_bar_stability(1.09) == "bar_unstable"
        assert classify_bar_stability(EFSTATHIOU82_STELLAR_THRESHOLD) == "bar_unstable"
        assert classify_bar_stability(1.100001) == "bar_stable"

        # Gas disk threshold (0.9)
        assert (
            classify_bar_stability(0.85, threshold=EFSTATHIOU82_GAS_THRESHOLD)
            == "bar_unstable"
        )
        assert (
            classify_bar_stability(
                EFSTATHIOU82_GAS_THRESHOLD, threshold=EFSTATHIOU82_GAS_THRESHOLD
            )
            == "bar_unstable"
        )
        assert (
            classify_bar_stability(0.95, threshold=EFSTATHIOU82_GAS_THRESHOLD)
            == "bar_stable"
        )

    def test_assess_bar_stability_dataclass(self) -> None:
        assessment = assess_bar_stability(220.0, 5.0e10, 3.0)
        assert isinstance(assessment, BarStabilityAssessment)
        assert math.isclose(
            assessment.epsilon_m,
            efstathiou82_bar_stability_param(220.0, 5.0e10, 3.0),
            rel_tol=1e-12,
        )
        assert math.isclose(
            assessment.v_disk_char_kms * assessment.epsilon_m,
            220.0,
            rel_tol=1e-12,
        )
        assert assessment.threshold == EFSTATHIOU82_STELLAR_THRESHOLD
        assert assessment.stability_class == "bar_unstable"

        with pytest.raises(FrozenInstanceError):
            assessment.epsilon_m = 2.0  # type: ignore[misc]


class TestBarPatternSpeedRatio:
    def test_ultrafast_fast_slow_regimes(self) -> None:
        ratio_ultra, cls_ultra = bar_pattern_speed_ratio(3.5, 4.0)
        assert math.isclose(ratio_ultra, 0.875, rel_tol=1e-12)
        assert cls_ultra == "ultrafast_unphysical"

        ratio_fast_lo, cls_fast_lo = bar_pattern_speed_ratio(4.0, 4.0)
        assert math.isclose(ratio_fast_lo, FAST_BAR_MIN_RATIO, rel_tol=1e-12)
        assert cls_fast_lo == "fast"

        ratio_fast_mid, cls_fast_mid = bar_pattern_speed_ratio(4.8, 4.0)
        assert math.isclose(ratio_fast_mid, 1.2, rel_tol=1e-12)
        assert cls_fast_mid == "fast"

        ratio_fast_hi, cls_fast_hi = bar_pattern_speed_ratio(5.6, 4.0)
        assert math.isclose(ratio_fast_hi, FAST_BAR_MAX_RATIO, rel_tol=1e-12)
        assert cls_fast_hi == "fast"

        ratio_slow, cls_slow = bar_pattern_speed_ratio(6.0, 4.0)
        assert math.isclose(ratio_slow, 1.5, rel_tol=1e-12)
        assert cls_slow == "slow"


class TestFlatCurveResonances:
    def test_exact_analytical_ratios_and_symmetry(self) -> None:
        v_flat = 220.0
        omega_p = 40.0
        r_ilr, r_cr, r_olr = flat_curve_resonance_radii_kpc(v_flat, omega_p)

        assert math.isclose(r_cr, 5.5, rel_tol=1e-12)
        assert math.isclose(r_ilr / r_cr, 1.0 - 1.0 / math.sqrt(2.0), rel_tol=1e-12)
        assert math.isclose(r_olr / r_cr, 1.0 + 1.0 / math.sqrt(2.0), rel_tol=1e-12)
        assert math.isclose(r_ilr / r_cr, 0.2928932188134524, rel_tol=1e-12)
        assert math.isclose(r_olr / r_cr, 1.7071067811865475, rel_tol=1e-12)
        assert math.isclose(r_ilr + r_olr, 2.0 * r_cr, rel_tol=1e-12)
        assert 0.0 < r_ilr < r_cr < r_olr

    def test_resonance_frequency_conditions_satisfied(self) -> None:
        v_flat = 235.0
        omega_p = 33.5
        r_ilr, r_cr, r_olr = flat_curve_resonance_radii_kpc(v_flat, omega_p)

        omega_cr = v_flat / r_cr
        omega_ilr = v_flat / r_ilr
        kappa_ilr = math.sqrt(2.0) * omega_ilr
        omega_olr = v_flat / r_olr
        kappa_olr = math.sqrt(2.0) * omega_olr

        assert math.isclose(omega_cr, omega_p, rel_tol=1e-12)
        assert math.isclose(omega_ilr - 0.5 * kappa_ilr, omega_p, rel_tol=1e-12)
        assert math.isclose(omega_olr + 0.5 * kappa_olr, omega_p, rel_tol=1e-12)


class TestTremaineWeinberg84:
    def test_edge_on_and_inclined_cases(self) -> None:
        # Edge-on (sin 90 deg = 1)
        assert math.isclose(
            tremaine_weinberg84_pattern_speed_kms_kpc(40.0, 1.0, 90.0),
            40.0,
            rel_tol=1e-12,
        )
        # 30 deg -> sin(30 deg) = 0.5 -> Omega_p = 30 / (1.5 * 0.5) = 40.0
        assert math.isclose(
            tremaine_weinberg84_pattern_speed_kms_kpc(30.0, 1.5, 30.0),
            40.0,
            rel_tol=1e-12,
        )
        # Symmetry: sin(i) == sin(180 - i)
        assert math.isclose(
            tremaine_weinberg84_pattern_speed_kms_kpc(25.0, 1.2, 42.0),
            tremaine_weinberg84_pattern_speed_kms_kpc(25.0, 1.2, 138.0),
            rel_tol=1e-12,
        )

    def test_signed_kinematics_and_zero_velocity(self) -> None:
        # Both negative -> positive pattern speed
        assert math.isclose(
            tremaine_weinberg84_pattern_speed_kms_kpc(-30.0, -1.5, 30.0),
            40.0,
            rel_tol=1e-12,
        )
        # Opposite signs -> retrograde (negative) pattern speed
        assert math.isclose(
            tremaine_weinberg84_pattern_speed_kms_kpc(-30.0, 1.5, 30.0),
            -40.0,
            rel_tol=1e-12,
        )
        # Zero mean line-of-sight velocity -> zero pattern speed
        assert tremaine_weinberg84_pattern_speed_kms_kpc(0.0, 2.0, 60.0) == 0.0


class TestAngularPatternPeriod:
    def test_milky_way_pattern_period_range(self) -> None:
        # For Omega_p = 30 km/s/kpc, T_p ~ 204.79 Myr (in 200-250 Myr range)
        period_30 = angular_pattern_period_myr(30.0)
        assert 200.0 <= period_30 <= 250.0
        assert math.isclose(period_30, 204.78832418916207, rel_tol=1e-9)

    def test_inverse_scaling_with_omega_p(self) -> None:
        p1 = angular_pattern_period_myr(25.0)
        p2 = angular_pattern_period_myr(50.0)
        assert math.isclose(p1, 2.0 * p2, rel_tol=1e-12)


class TestSummarizeFlatCurveBarPattern:
    def test_summary_without_bar_radius(self) -> None:
        summary = summarize_flat_curve_bar_pattern(220.0, 40.0)
        assert isinstance(summary, BarPatternSummary)
        assert isinstance(summary.resonances, BarResonances)
        assert math.isclose(summary.resonances.r_cr_kpc, 5.5, rel_tol=1e-12)
        assert math.isclose(
            summary.pattern_period_myr, angular_pattern_period_myr(40.0), rel_tol=1e-12
        )
        assert summary.r_bar_kpc is None
        assert summary.pattern_speed_ratio is None
        assert summary.bar_speed_class is None

        with pytest.raises(FrozenInstanceError):
            summary.omega_pattern_kms_kpc = 50.0  # type: ignore[misc]

    def test_summary_with_bar_radius(self) -> None:
        summary = summarize_flat_curve_bar_pattern(220.0, 40.0, r_bar_kpc=4.5)
        assert summary.r_bar_kpc == 4.5
        assert summary.pattern_speed_ratio is not None
        assert math.isclose(summary.pattern_speed_ratio, 5.5 / 4.5, rel_tol=1e-12)
        assert summary.bar_speed_class == "fast"


class TestInputValidation:
    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1", None])
    def test_efstathiou82_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            efstathiou82_bar_stability_param(bad, 5.0e10, 3.0)
        with pytest.raises(ValueError):
            efstathiou82_bar_stability_param(220.0, bad, 3.0)
        with pytest.raises(ValueError):
            efstathiou82_bar_stability_param(220.0, 5.0e10, bad)

    @pytest.mark.parametrize("bad", [0.0, -0.5, math.nan, math.inf, True, False, "1.1", None])
    def test_classify_bar_stability_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            classify_bar_stability(bad)
        with pytest.raises(ValueError):
            classify_bar_stability(1.0, threshold=bad)

    @pytest.mark.parametrize("bad", [0.0, -2.0, math.nan, math.inf, True, False, None])
    def test_bar_pattern_speed_ratio_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            bar_pattern_speed_ratio(bad, 4.0)
        with pytest.raises(ValueError):
            bar_pattern_speed_ratio(5.0, bad)

    @pytest.mark.parametrize("bad", [0.0, -10.0, math.nan, math.inf, True, False, None])
    def test_flat_curve_resonance_radii_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            flat_curve_resonance_radii_kpc(bad, 40.0)
        with pytest.raises(ValueError):
            flat_curve_resonance_radii_kpc(220.0, bad)

    @pytest.mark.parametrize("bad", [0.0, -10.0, math.nan, math.inf, True, False, None])
    def test_angular_pattern_period_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            angular_pattern_period_myr(bad)

    @pytest.mark.parametrize("bad_inc", [0.0, -30.0, 180.0, 210.0, math.nan, math.inf, True, False, None])
    def test_tremaine_weinberg_rejects_invalid_inclination(self, bad_inc: Any) -> None:
        with pytest.raises(ValueError):
            tremaine_weinberg84_pattern_speed_kms_kpc(30.0, 1.0, bad_inc)

    @pytest.mark.parametrize("bad_x", [0.0, math.nan, math.inf, -math.inf, True, False, None])
    def test_tremaine_weinberg_rejects_invalid_mean_x(self, bad_x: Any) -> None:
        with pytest.raises(ValueError):
            tremaine_weinberg84_pattern_speed_kms_kpc(30.0, bad_x, 45.0)

    @pytest.mark.parametrize("bad_v", [math.nan, math.inf, -math.inf, True, False, "10", None])
    def test_tremaine_weinberg_rejects_invalid_mean_v(self, bad_v: Any) -> None:
        with pytest.raises(ValueError):
            tremaine_weinberg84_pattern_speed_kms_kpc(bad_v, 1.0, 45.0)

    def test_overflow_guards(self) -> None:
        with pytest.raises(ValueError, match="not finite"):
            efstathiou82_bar_stability_param(220.0, 1e308, 1e-308)
        with pytest.raises(ValueError, match="not finite"):
            assess_bar_stability(220.0, 1e308, 1e-308)
        with pytest.raises(ValueError, match="not finite"):
            bar_pattern_speed_ratio(1e308, 1e-308)
        with pytest.raises(ValueError, match="not finite"):
            flat_curve_resonance_radii_kpc(1e308, 1e-308)
        with pytest.raises(ValueError, match="not finite"):
            tremaine_weinberg84_pattern_speed_kms_kpc(1e308, 1e-308, 90.0)
        with pytest.raises(ValueError, match="underflowed|not finite"):
            tremaine_weinberg84_pattern_speed_kms_kpc(1.0, 1e-320, 1e-10)
        with pytest.raises(ValueError, match="not finite"):
            angular_pattern_period_myr(1e-308)
