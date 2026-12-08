"""Unit tests for cgs_client.curve_of_growth (Voigt profile, CoG & inversion)."""

from __future__ import annotations

import math

import pytest

from cgs_client.atomic_data import (
    AtomicTransition,
    doublet_saturation_diagnostic,
    get_transition,
)
from cgs_client.curve_of_growth import (
    INV_SQRT_PI,
    SPEED_OF_LIGHT_KMS,
    SQRT_PI_E2_OVER_MEC,
    curve_of_growth_ew_ma,
    damping_parameter_a,
    invert_curve_of_growth_log_n,
    line_center_tau0,
    voigt_h,
)


def _integrate_voigt_h_over_all_u(a: float) -> float:
    """High-precision numerical integral of H(a, u) over (-inf, +inf) with analytic tail."""
    # Integrate 2 * int_0^{u_cut} H(a, u) du via composite Simpson on linear + log grids,
    # then add exact Lorentzian tail 2 * int_{u_cut}^inf (a / (sqrt(pi) * u^2)) du.
    u_core = max(20.0, 20.0 * a)
    n_core = 2000  # even
    du = u_core / n_core
    core_acc = voigt_h(a, 0.0) + voigt_h(a, u_core)
    for idx in range(1, n_core):
        weight = 4.0 if (idx % 2 == 1) else 2.0
        core_acc += weight * voigt_h(a, idx * du)
    half_integral = (du / 3.0) * core_acc

    u_cut = max(1.0e5, 1.0e4 * a)
    t0 = math.log(u_core)
    t1 = math.log(u_cut)
    n_wing = 1000  # even
    dt = (t1 - t0) / n_wing
    wing_acc = u_core * voigt_h(a, u_core) + u_cut * voigt_h(a, u_cut)
    for idx in range(1, n_wing):
        weight = 4.0 if (idx % 2 == 1) else 2.0
        u_pt = math.exp(t0 + idx * dt)
        wing_acc += weight * u_pt * voigt_h(a, u_pt)
    half_integral += (dt / 3.0) * wing_acc

    if a > 0.0:
        half_integral += INV_SQRT_PI * a / u_cut

    return 2.0 * half_integral


class TestVoigtH:
    """Verify Voigt function accuracy, normalization, symmetry, and overflow guards."""

    @pytest.mark.parametrize("a", [0.0, 1.0e-5, 1.0e-3, 1.0e-2, 0.1, 1.0, 3.0, 10.0])
    def test_voigt_normalization_sqrt_pi(self, a: float) -> None:
        integral = _integrate_voigt_h_over_all_u(a)
        assert integral == pytest.approx(math.sqrt(math.pi), rel=1.0e-6)

    @pytest.mark.parametrize("a", [0.0, 1.0e-5, 1.0e-3, 0.05, 0.5, 1.0, 5.0, 10.0])
    def test_voigt_u_zero_exact_erfc_identity(self, a: float) -> None:
        # Exact analytic identity: H(a, 0) = exp(a^2) * erfc(a).
        if a <= 25.0:
            expected = math.exp(a * a) * math.erfc(a)
            assert voigt_h(a, 0.0) == pytest.approx(expected, rel=1.0e-11, abs=1.0e-13)

    @pytest.mark.parametrize("u", [0.0, 0.5, 1.0, 2.5, 5.0, 10.0, 20.0])
    def test_pure_gaussian_limit_a_zero(self, u: float) -> None:
        assert voigt_h(0.0, u) == pytest.approx(math.exp(-u * u), rel=1.0e-14, abs=1.0e-15)

    @pytest.mark.parametrize("a", [1.0e-5, 0.1, 2.0, 10.0])
    @pytest.mark.parametrize("u", [0.25, 3.5, 9.999, 10.001, 50.0, 1.0e4])
    def test_even_symmetry_in_u(self, a: float, u: float) -> None:
        assert voigt_h(a, -u) == pytest.approx(voigt_h(a, u), rel=0.0, abs=1.0e-15)

    @pytest.mark.parametrize("a", [1.0e-5, 1.0e-2, 0.5, 5.0])
    def test_continuity_across_wing_crossover_r10(self, a: float) -> None:
        u_cross = math.sqrt(100.0 - a * a)
        h_left = voigt_h(a, u_cross - 1.0e-6)
        h_right = voigt_h(a, u_cross + 1.0e-6)
        assert h_left == pytest.approx(h_right, rel=1.0e-5)

    @pytest.mark.parametrize("u", [1.0e6, 1.0e40, 1.0e80, 1.0e150, 1.0e250])
    def test_large_u_asymptote_no_overflow(self, u: float) -> None:
        a = 0.05
        val = voigt_h(a, u)
        assert math.isfinite(val)
        assert val >= 0.0
        # For u = 1e6..1e150, a / (sqrt(pi) * u^2) is representable without underflow.
        if u <= 1.0e140:
            expected = (INV_SQRT_PI * a / u) / u
            assert val == pytest.approx(expected, rel=1.0e-10)

    def test_large_a_asymptote_no_overflow(self) -> None:
        a = 1.0e200
        val = voigt_h(a, 1.0e199)
        expected = (INV_SQRT_PI / (1.0 + 0.01)) / a
        assert math.isfinite(val)
        assert val == pytest.approx(expected, rel=1.0e-12)


class TestOpticalDepthAndDamping:
    """Verify line_center_tau0 and damping_parameter_a formulas and scaling."""

    def test_line_center_tau0_exact_formula(self) -> None:
        lya = get_transition("HI_1216")
        log_n = 14.0
        b_kms = 25.0
        expected = (
            SQRT_PI_E2_OVER_MEC
            * lya.f_osc
            * (lya.lambda_rest_a * 1.0e-8)
            * (10.0**log_n)
            / (b_kms * 1.0e5)
        )
        got = line_center_tau0(
            log_n, b_kms, lambda_rest_a=lya.lambda_rest_a, f_osc=lya.f_osc
        )
        assert got == pytest.approx(expected, rel=1.0e-14)

        # Scaling: +1 dex in N -> 10x tau0; 2x b -> 0.5x tau0.
        got_10x = line_center_tau0(
            log_n + 1.0, b_kms, lambda_rest_a=lya.lambda_rest_a, f_osc=lya.f_osc
        )
        got_2b = line_center_tau0(
            log_n, 2.0 * b_kms, lambda_rest_a=lya.lambda_rest_a, f_osc=lya.f_osc
        )
        assert got_10x == pytest.approx(10.0 * got, rel=1.0e-13)
        assert got_2b == pytest.approx(0.5 * got, rel=1.0e-13)

    def test_damping_parameter_a_exact_formula(self) -> None:
        lya = get_transition("HI_1216")
        b_kms = 20.0
        expected = (lya.gamma_s * (lya.lambda_rest_a * 1.0e-8)) / (
            4.0 * math.pi * (b_kms * 1.0e5)
        )
        got = damping_parameter_a(
            b_kms, lambda_rest_a=lya.lambda_rest_a, gamma_s=lya.gamma_s
        )
        assert got == pytest.approx(expected, rel=1.0e-14)
        assert damping_parameter_a(b_kms, lambda_rest_a=lya.lambda_rest_a, gamma_s=0.0) == 0.0


class TestCurveOfGrowthPhysics:
    """Verify linear, flat-saturated, and DLA square-root regimes and O VI doublet."""

    def test_lya_linear_optically_thin_regime(self) -> None:
        lya = get_transition("HI_1216")
        ew_10 = curve_of_growth_ew_ma(10.0, 25.0, lya)
        ew_11 = curve_of_growth_ew_ma(11.0, 25.0, lya)
        ew_11_b50 = curve_of_growth_ew_ma(11.0, 50.0, lya)

        # Analytic linear limit: W_r [mA] = 1000 * (lambda0 / c) * b * sqrt(pi) * tau0.
        tau0_10 = line_center_tau0(
            10.0, 25.0, lambda_rest_a=lya.lambda_rest_a, f_osc=lya.f_osc
        )
        expected_10 = (
            1000.0
            * (lya.lambda_rest_a / SPEED_OF_LIGHT_KMS)
            * 25.0
            * math.sqrt(math.pi)
            * tau0_10
        )
        assert ew_10 == pytest.approx(expected_10, rel=5.0e-4)
        # Linear scaling W_r ~ N and b-independence.
        assert ew_11 / ew_10 == pytest.approx(10.0, rel=2.0e-3)
        assert ew_11_b50 == pytest.approx(ew_11, rel=1.0e-3)

    def test_lya_flat_saturated_regime_b_scaling(self) -> None:
        # At log10(N_HI) = 15.5, LyA is squarely on the flat (saturated) part of the CoG:
        # W_r ~ 2 * (lambda0 / c) * b * sqrt(ln(tau0)), so doubling b nearly doubles W_r.
        ew_b15 = curve_of_growth_ew_ma(15.5, 15.0, "HI_1216")
        ew_b30 = curve_of_growth_ew_ma(15.5, 30.0, "HI_1216")
        ratio = ew_b30 / ew_b15
        assert 1.75 < ratio < 2.05

        # Weak dependence on N in the flat regime: +1 dex increases W_r by < 30%.
        ew_165 = curve_of_growth_ew_ma(16.5, 25.0, "HI_1216")
        ew_155 = curve_of_growth_ew_ma(15.5, 25.0, "HI_1216")
        assert 1.05 < (ew_165 / ew_155) < 1.35

    def test_lya_dla_square_root_damping_wing_regime(self) -> None:
        lya = get_transition("HI_1216")
        ew_203_b15 = curve_of_growth_ew_ma(20.3, 15.0, lya)
        ew_203_b50 = curve_of_growth_ew_ma(20.3, 50.0, lya)
        ew_213_b15 = curve_of_growth_ew_ma(21.3, 15.0, lya)

        # DLA damping wing: W_r ~ sqrt(N), so +1 dex in N multiplies W_r by sqrt(10).
        assert ew_213_b15 / ew_203_b15 == pytest.approx(math.sqrt(10.0), rel=1.0e-2)
        # Damping wing is independent of Doppler parameter b.
        assert ew_203_b50 == pytest.approx(ew_203_b15, rel=1.0e-2)

        # Cross-check against exact analytic Lorentzian damping asymptote:
        # W_r [mA] = 1000 * (lambda0 / c) * (lambda_cm / 1e5) * sqrt((e^2 / (m_e c)) * N * f * Gamma)
        e2_over_mec = SQRT_PI_E2_OVER_MEC * INV_SQRT_PI
        lambda_cm = lya.lambda_rest_a * 1.0e-8
        expected_213 = (
            1000.0
            * (lya.lambda_rest_a / SPEED_OF_LIGHT_KMS)
            * (lambda_cm / 1.0e5)
            * math.sqrt(e2_over_mec * (10.0**21.3) * lya.f_osc * lya.gamma_s)
        )
        assert ew_213_b15 == pytest.approx(expected_213, rel=1.0e-2)

    def test_ovi_doublet_ratio_2_to_1_toward_1_to_1(self) -> None:
        b_kms = 20.0
        # Optically thin: W(1032) / W(1038) -> (f_1032 * lam_1032^2) / (f_1038 * lam_1038^2) ~ 1.99
        ew_thin_strong = curve_of_growth_ew_ma(12.5, b_kms, "OVI_1032")
        ew_thin_weak = curve_of_growth_ew_ma(12.5, b_kms, "OVI_1038")
        thin_diag = doublet_saturation_diagnostic(ew_thin_strong, ew_thin_weak)
        assert thin_diag.doublet_ratio == pytest.approx(2.0, rel=0.03)
        assert thin_diag.regime == "optically_thin"

        # Partially saturated intermediate column density
        ew_mid_strong = curve_of_growth_ew_ma(14.5, b_kms, "OVI_1032")
        ew_mid_weak = curve_of_growth_ew_ma(14.5, b_kms, "OVI_1038")
        mid_diag = doublet_saturation_diagnostic(ew_mid_strong, ew_mid_weak)
        assert 1.15 < mid_diag.doublet_ratio < 1.85
        assert mid_diag.regime == "partially_saturated"

        # Saturated flat regime: W(1032) / W(1038) -> ~1.0
        ew_sat_strong = curve_of_growth_ew_ma(16.0, b_kms, "OVI_1032")
        ew_sat_weak = curve_of_growth_ew_ma(16.0, b_kms, "OVI_1038")
        sat_diag = doublet_saturation_diagnostic(ew_sat_strong, ew_sat_weak)
        assert sat_diag.doublet_ratio == pytest.approx(1.0, abs=0.1)
        assert sat_diag.regime == "saturated"

    def test_string_alias_matches_atomic_transition_object(self) -> None:
        lya = get_transition("HI_1216")
        assert curve_of_growth_ew_ma(14.2, 25.0, "LyA") == pytest.approx(
            curve_of_growth_ew_ma(14.2, 25.0, lya), rel=0.0, abs=1.0e-14
        )
        assert curve_of_growth_ew_ma(14.2, 25.0, "H I 1215.67") == pytest.approx(
            curve_of_growth_ew_ma(14.2, 25.0, lya), rel=0.0, abs=1.0e-14
        )


class TestCurveOfGrowthInversion:
    """Verify exact round-trip CoG inversion across all regimes and transitions."""

    @pytest.mark.parametrize(
        ("transition", "b_kms", "log_n_true"),
        [
            # H I LyA: linear, knee, flat-saturated, transition to damping, full DLA
            ("HI_1216", 25.0, 11.5),
            ("HI_1216", 25.0, 13.0),
            ("HI_1216", 25.0, 15.5),
            ("HI_1216", 25.0, 18.0),
            ("HI_1216", 25.0, 20.5),
            ("HI_1216", 25.0, 21.8),
            # O VI 1032 across regimes
            ("OVI_1032", 18.0, 12.2),
            ("OVI_1032", 18.0, 14.4),
            ("OVI_1032", 18.0, 16.5),
            ("OVI_1032", 18.0, 19.5),
            # C IV 1548 and Mg II 2796
            ("CIV_1548", 12.0, 13.8),
            ("CIV_1548", 35.0, 16.2),
            ("MgII_2796", 10.0, 12.0),
            ("MgII_2796", 10.0, 15.0),
            ("MgII_2796", 10.0, 19.0),
        ],
    )
    def test_round_trip_invert_matches_true_log_n(
        self, transition: str, b_kms: float, log_n_true: float
    ) -> None:
        ew = curve_of_growth_ew_ma(log_n_true, b_kms, transition)
        log_n_rec = invert_curve_of_growth_log_n(ew, b_kms, transition)
        assert log_n_rec == pytest.approx(log_n_true, rel=0.0, abs=1.0e-8)

    def test_round_trip_pure_gaussian_zero_gamma(self) -> None:
        gauss_tr = AtomicTransition(
            name="TEST_GAUSS",
            ion="Test",
            lambda_rest_a=1500.0,
            f_osc=0.25,
            gamma_s=0.0,
            atomic_mass_amu=12.0,
            reference="synthetic",
        )
        for log_n_true in (12.0, 14.5, 17.0):
            ew = curve_of_growth_ew_ma(log_n_true, 20.0, gauss_tr)
            log_n_rec = invert_curve_of_growth_log_n(ew, 20.0, gauss_tr)
            assert log_n_rec == pytest.approx(log_n_true, rel=0.0, abs=1.0e-8)

    def test_strict_monotonicity_in_log_n(self) -> None:
        log_ns = [11.0 + 0.5 * k for k in range(23)]  # 11.0 .. 22.0
        ews = [curve_of_growth_ew_ma(ln, 20.0, "HI_1216") for ln in log_ns]
        for prev, curr in zip(ews, ews[1:]):
            assert curr > prev


class TestValidationGuards:
    """Verify invalid, non-finite, boolean, and out-of-range input guards."""

    @pytest.mark.parametrize("bad_a", [-1.0e-6, -1.0, math.nan, math.inf, -math.inf, True])
    def test_voigt_h_rejects_invalid_a(self, bad_a: object) -> None:
        with pytest.raises(ValueError):
            voigt_h(bad_a, 0.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_u", [math.nan, math.inf, -math.inf, False])
    def test_voigt_h_rejects_invalid_u(self, bad_u: object) -> None:
        with pytest.raises(ValueError):
            voigt_h(0.1, bad_u)  # type: ignore[arg-type]

    def test_tau0_and_damping_reject_invalid_inputs(self) -> None:
        with pytest.raises(ValueError):
            line_center_tau0(14.0, 0.0, lambda_rest_a=1215.67, f_osc=0.4164)
        with pytest.raises(ValueError):
            line_center_tau0(14.0, -5.0, lambda_rest_a=1215.67, f_osc=0.4164)
        with pytest.raises(ValueError):
            line_center_tau0(math.nan, 20.0, lambda_rest_a=1215.67, f_osc=0.4164)
        with pytest.raises(ValueError):
            line_center_tau0(14.0, 20.0, lambda_rest_a=-1.0, f_osc=0.4164)
        with pytest.raises(ValueError):
            line_center_tau0(14.0, 20.0, lambda_rest_a=1215.67, f_osc=0.0)
        with pytest.raises(ValueError):
            line_center_tau0(400.0, 20.0, lambda_rest_a=1215.67, f_osc=0.4164)

        with pytest.raises(ValueError):
            damping_parameter_a(0.0, lambda_rest_a=1215.67, gamma_s=6.265e8)
        with pytest.raises(ValueError):
            damping_parameter_a(20.0, lambda_rest_a=1215.67, gamma_s=-1.0)
        with pytest.raises(ValueError):
            damping_parameter_a(True, lambda_rest_a=1215.67, gamma_s=6.265e8)  # type: ignore[arg-type]

    def test_cog_and_invert_reject_invalid_inputs(self) -> None:
        with pytest.raises(ValueError):
            curve_of_growth_ew_ma(14.0, 0.0, "HI_1216")
        with pytest.raises(ValueError):
            curve_of_growth_ew_ma(math.inf, 20.0, "HI_1216")
        with pytest.raises(KeyError):
            curve_of_growth_ew_ma(14.0, 20.0, "UNKNOWN_ION_9999")
        with pytest.raises(ValueError):
            curve_of_growth_ew_ma(14.0, 20.0, 1234)  # type: ignore[arg-type]

        with pytest.raises(ValueError):
            invert_curve_of_growth_log_n(0.0, 20.0, "HI_1216")
        with pytest.raises(ValueError):
            invert_curve_of_growth_log_n(-10.0, 20.0, "HI_1216")
        with pytest.raises(ValueError):
            invert_curve_of_growth_log_n(100.0, -5.0, "HI_1216")
        with pytest.raises(ValueError):
            invert_curve_of_growth_log_n(100.0, 20.0, "HI_1216", log_n_min=20.0, log_n_max=10.0)
        with pytest.raises(ValueError):
            invert_curve_of_growth_log_n(1.0e12, 20.0, "HI_1216", log_n_min=10.0, log_n_max=15.0)
        with pytest.raises(ValueError):
            invert_curve_of_growth_log_n(1.0e-12, 20.0, "HI_1216", log_n_min=12.0, log_n_max=20.0)
