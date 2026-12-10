"""Tests for cgs_client.galaxy_cosmic_quasar_luminosity."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_cosmic_quasar_luminosity import (
    DEFAULT_GAMMA1,
    DEFAULT_GAMMA2,
    DEFAULT_LOG10_L_STAR_ERG_S,
    DEFAULT_LOG10_PHI_STAR,
    MERLONI14_F_PIVOT,
    MERLONI14_LOG10_LX_PIVOT_ERG_S,
    MERLONI14_TRANSITION_WIDTH_DEX,
    DoublePowerLawQLFParameters,
    QuasarLuminositySummary,
    agn_duty_cycle,
    double_powerlaw_qlf_dex,
    merloni14_obscured_agn_fraction,
    qlf_bolometric_luminosity_density_erg_s_mpc3,
    qlf_cumulative_number_density_mpc3,
    quasar_luminosity_summary,
    quasar_mean_separation_mpc,
)


class TestDoublePowerLawQLF:
    """Tests for double_powerlaw_qlf_dex."""

    def test_exact_break_value(self) -> None:
        phi_break = double_powerlaw_qlf_dex(DEFAULT_LOG10_L_STAR_ERG_S)
        assert phi_break == 0.5 * (10.0**DEFAULT_LOG10_PHI_STAR)

        phi_custom = double_powerlaw_qlf_dex(
            45.2,
            log10_phi_star=-5.3,
            log10_l_star=45.2,
            gamma1=0.3,
            gamma2=2.8,
        )
        assert phi_custom == 0.5 * (10.0**-5.3)

    def test_faint_end_asymptotic_slope(self) -> None:
        g1 = 0.6
        g2 = 2.4
        phi_a = double_powerlaw_qlf_dex(40.0, log10_l_star=46.0, gamma1=g1, gamma2=g2)
        phi_b = double_powerlaw_qlf_dex(41.0, log10_l_star=46.0, gamma1=g1, gamma2=g2)
        measured_slope = -math.log10(phi_b / phi_a)
        assert measured_slope == pytest.approx(g1, rel=1e-6)

    def test_bright_end_asymptotic_slope(self) -> None:
        g1 = 0.5
        g2 = 2.5
        phi_a = double_powerlaw_qlf_dex(52.0, log10_l_star=46.0, gamma1=g1, gamma2=g2)
        phi_b = double_powerlaw_qlf_dex(53.0, log10_l_star=46.0, gamma1=g1, gamma2=g2)
        measured_slope = -math.log10(phi_b / phi_a)
        assert measured_slope == pytest.approx(g2, rel=1e-6)

    def test_monotonically_decreasing_for_positive_slopes(self) -> None:
        grid = [41.0, 43.0, 45.0, 46.0, 47.0, 49.0, 51.0]
        vals = [double_powerlaw_qlf_dex(x) for x in grid]
        for lo_v, hi_v in zip(vals, vals[1:]):
            assert lo_v > hi_v > 0.0

    def test_linear_scaling_with_phi_star(self) -> None:
        base = double_powerlaw_qlf_dex(46.7, log10_phi_star=-4.5)
        scaled = double_powerlaw_qlf_dex(46.7, log10_phi_star=-3.5)
        assert scaled == pytest.approx(10.0 * base, rel=1e-12)

    def test_extreme_luminosities_do_not_overflow(self) -> None:
        # Very bright end: naive 10**(gamma2 * delta) would overflow float64.
        phi_huge = double_powerlaw_qlf_dex(500.0)
        assert phi_huge == 0.0

        # Moderate bright end where value is tiny but positive.
        phi_bright = double_powerlaw_qlf_dex(100.0)
        assert 0.0 < phi_bright < 1e-100

        # Very faint end with negative gamma1 (turnover) also underflows cleanly.
        phi_faint_turnover = double_powerlaw_qlf_dex(-400.0, gamma1=-1.0, gamma2=2.0)
        assert phi_faint_turnover == 0.0

    def test_negative_faint_slope_allowed(self) -> None:
        phi_faint = double_powerlaw_qlf_dex(40.0, log10_l_star=46.0, gamma1=-0.4, gamma2=2.2)
        phi_break = double_powerlaw_qlf_dex(46.0, log10_l_star=46.0, gamma1=-0.4, gamma2=2.2)
        assert 0.0 < phi_faint < phi_break

    def test_float64_overflow_raises(self) -> None:
        with pytest.raises(ValueError, match="overflow"):
            double_powerlaw_qlf_dex(46.0, log10_phi_star=400.0)


class TestQLFCumulativeNumberDensity:
    """Tests for qlf_cumulative_number_density_mpc3."""

    def test_interval_additivity_across_knee(self) -> None:
        n_low = qlf_cumulative_number_density_mpc3(42.0, 46.0)
        n_high = qlf_cumulative_number_density_mpc3(46.0, 50.0)
        n_full = qlf_cumulative_number_density_mpc3(42.0, 50.0)
        assert n_low + n_high == pytest.approx(n_full, rel=1e-13)

    def test_monotonic_in_lower_threshold(self) -> None:
        n_42 = qlf_cumulative_number_density_mpc3(42.0, 50.0)
        n_45 = qlf_cumulative_number_density_mpc3(45.0, 50.0)
        n_47 = qlf_cumulative_number_density_mpc3(47.0, 50.0)
        assert n_42 > n_45 > n_47 > 0.0

    def test_bright_end_analytical_powerlaw_limit(self) -> None:
        # Deep in L >> L*, Phi(log L) ~= Phi* * 10**(-gamma2 * (log L - log L*)).
        lp = -4.5
        ll_star = 46.0
        g1 = 0.5
        g2 = 2.5
        lo, hi = 52.0, 56.0
        numerical = qlf_cumulative_number_density_mpc3(
            lo, hi, log10_phi_star=lp, log10_l_star=ll_star, gamma1=g1, gamma2=g2
        )
        analytical = (10.0**lp) / (g2 * math.log(10.0)) * (
            10.0 ** (-g2 * (lo - ll_star)) - 10.0 ** (-g2 * (hi - ll_star))
        )
        assert numerical == pytest.approx(analytical, rel=1e-9)

    def test_narrow_bin_matches_midpoint_rule(self) -> None:
        x0 = 46.3
        dx = 1e-4
        n_bin = qlf_cumulative_number_density_mpc3(x0 - 0.5 * dx, x0 + 0.5 * dx)
        expected = double_powerlaw_qlf_dex(x0) * dx
        assert n_bin == pytest.approx(expected, rel=1e-7)

    def test_linear_scaling_with_phi_star(self) -> None:
        n1 = qlf_cumulative_number_density_mpc3(43.0, 49.0, log10_phi_star=-5.0)
        n2 = qlf_cumulative_number_density_mpc3(43.0, 49.0, log10_phi_star=-4.0)
        assert n2 == pytest.approx(10.0 * n1, rel=1e-13)


class TestQLFBolometricLuminosityDensity:
    """Tests for qlf_bolometric_luminosity_density_erg_s_mpc3."""

    @pytest.mark.parametrize(
        ("gamma1", "gamma2"),
        [
            (0.5, 2.2),
            (0.2, 2.8),
            (0.7, 1.8),
            (-0.2, 2.5),
        ],
    )
    def test_matches_exact_analytical_improper_integral(self, gamma1: float, gamma2: float) -> None:
        # Exact closed-form integral over (-inf, +inf) when gamma1 < 1 < gamma2:
        # eps_inf = (Phi* * L*) / ((gamma2 - gamma1) * ln(10)) * pi / sin(pi * (1 - gamma1)/(gamma2 - gamma1))
        lp = -4.5
        ll_star = 46.0
        s = (1.0 - gamma1) / (gamma2 - gamma1)
        exact = (
            (10.0 ** (lp + ll_star))
            / ((gamma2 - gamma1) * math.log(10.0))
            * (math.pi / math.sin(math.pi * s))
        )
        numerical = qlf_bolometric_luminosity_density_erg_s_mpc3(
            10.0,
            80.0,
            log10_phi_star=lp,
            log10_l_star=ll_star,
            gamma1=gamma1,
            gamma2=gamma2,
        )
        assert numerical == pytest.approx(exact, rel=1e-10)

    def test_interval_additivity(self) -> None:
        e_low = qlf_bolometric_luminosity_density_erg_s_mpc3(42.0, 46.0)
        e_high = qlf_bolometric_luminosity_density_erg_s_mpc3(46.0, 50.0)
        e_full = qlf_bolometric_luminosity_density_erg_s_mpc3(42.0, 50.0)
        assert e_low + e_high == pytest.approx(e_full, rel=1e-13)

    def test_scaling_with_phi_star_and_l_star(self) -> None:
        base = qlf_bolometric_luminosity_density_erg_s_mpc3(
            42.0, 50.0, log10_phi_star=-4.5, log10_l_star=46.0
        )
        shifted = qlf_bolometric_luminosity_density_erg_s_mpc3(
            43.0, 51.0, log10_phi_star=-3.5, log10_l_star=47.0
        )
        # +1 dex in Phi* and +1 dex in L* (with shifted bounds) -> 100x emissivity.
        assert shifted == pytest.approx(100.0 * base, rel=1e-12)

    def test_finite_interval_works_outside_improper_convergence_slopes(self) -> None:
        # Over a finite window, gamma1 >= 1 or gamma2 <= 1 is still finite and well-defined.
        e1 = qlf_bolometric_luminosity_density_erg_s_mpc3(44.0, 48.0, gamma1=1.1, gamma2=2.5)
        e2 = qlf_bolometric_luminosity_density_erg_s_mpc3(44.0, 48.0, gamma1=0.2, gamma2=0.9)
        assert e1 > 0.0 and math.isfinite(e1)
        assert e2 > 0.0 and math.isfinite(e2)


class TestAGNDutyCycle:
    """Tests for agn_duty_cycle."""

    def test_nominal_and_boundary_values(self) -> None:
        assert agn_duty_cycle(1e-4, 1e-2) == pytest.approx(0.01, rel=1e-15)
        assert agn_duty_cycle(5e-5, 5e-5) == 1.0

    def test_validation(self) -> None:
        with pytest.raises(ValueError, match="cannot exceed"):
            agn_duty_cycle(2e-4, 1e-4)
        with pytest.raises(ValueError, match="strictly positive"):
            agn_duty_cycle(0.0, 1e-2)
        with pytest.raises(ValueError, match="strictly positive"):
            agn_duty_cycle(-1e-5, 1e-2)
        with pytest.raises(ValueError, match="strictly positive"):
            agn_duty_cycle(1e-5, 0.0)


class TestMerloni14ObscuredFraction:
    """Tests for merloni14_obscured_agn_fraction."""

    def test_exact_pivot_value(self) -> None:
        f_piv = merloni14_obscured_agn_fraction(MERLONI14_LOG10_LX_PIVOT_ERG_S)
        assert f_piv == pytest.approx(MERLONI14_F_PIVOT, rel=1e-15)

    def test_physical_regime_values(self) -> None:
        # Seyfert luminosity (10^42 erg/s): high obscuration.
        f_low = merloni14_obscured_agn_fraction(42.0)
        expected_low = 0.56 + (1.0 / math.pi) * math.atan((43.89 - 42.0) / 0.46)
        assert f_low == pytest.approx(expected_low, rel=1e-15)
        assert 0.8 < f_low <= 1.0

        # Luminous quasar (10^45 erg/s): low obscuration (~0.19).
        f_high = merloni14_obscured_agn_fraction(45.0)
        expected_high = 0.56 + (1.0 / math.pi) * math.atan((43.89 - 45.0) / 0.46)
        assert f_high == pytest.approx(expected_high, rel=1e-15)
        assert 0.1 < f_high < 0.25

    def test_monotonically_decreasing_with_luminosity(self) -> None:
        lx_grid = [41.5, 42.5, 43.5, 43.89, 44.5, 45.5, 46.5]
        vals = [merloni14_obscured_agn_fraction(x) for x in lx_grid]
        for f_lo, f_hi in zip(vals, vals[1:]):
            assert f_lo > f_hi

    def test_clamped_to_unit_interval(self) -> None:
        assert merloni14_obscured_agn_fraction(10.0) == 1.0
        assert merloni14_obscured_agn_fraction(100.0, f_max=0.2) == 0.0
        assert merloni14_obscured_agn_fraction(43.89, f_max=0.0) == 0.0
        assert merloni14_obscured_agn_fraction(43.89, f_max=1.0) == 1.0

    def test_custom_parameters_applied(self) -> None:
        f_custom = merloni14_obscured_agn_fraction(
            44.0,
            f_max=0.5,
            slope=0.3,
            log10_lx_pivot=44.0,
        )
        assert f_custom == pytest.approx(0.5, rel=1e-15)
        f_shifted = merloni14_obscured_agn_fraction(
            44.3,
            f_max=0.5,
            slope=0.3,
            log10_lx_pivot=44.0,
        )
        assert f_shifted == pytest.approx(0.25, rel=1e-15)

    def test_validation(self) -> None:
        with pytest.raises(ValueError, match="f_max"):
            merloni14_obscured_agn_fraction(44.0, f_max=-0.01)
        with pytest.raises(ValueError, match="f_max"):
            merloni14_obscured_agn_fraction(44.0, f_max=1.01)
        with pytest.raises(ValueError, match="strictly positive"):
            merloni14_obscured_agn_fraction(44.0, slope=0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            merloni14_obscured_agn_fraction(44.0, slope=-0.46)
        assert MERLONI14_TRANSITION_WIDTH_DEX == pytest.approx(0.46)


class TestQuasarMeanSeparation:
    """Tests for quasar_mean_separation_mpc."""

    def test_exact_cube_root_inverse(self) -> None:
        assert quasar_mean_separation_mpc(1e-6) == pytest.approx(100.0, rel=1e-14)
        assert quasar_mean_separation_mpc(1e-9) == pytest.approx(1000.0, rel=1e-14)
        assert quasar_mean_separation_mpc(1.0) == pytest.approx(1.0, rel=1e-15)

    def test_round_trip(self) -> None:
        n = 3.7e-5
        sep = quasar_mean_separation_mpc(n)
        assert sep**-3 == pytest.approx(n, rel=1e-14)

    def test_validation(self) -> None:
        with pytest.raises(ValueError, match="strictly positive"):
            quasar_mean_separation_mpc(0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            quasar_mean_separation_mpc(-1e-6)


class TestDataclassesAndSummary:
    """Tests for DoublePowerLawQLFParameters and QuasarLuminositySummary."""

    def test_parameters_dataclass_frozen_and_validated(self) -> None:
        p = DoublePowerLawQLFParameters()
        assert p.log10_phi_star == DEFAULT_LOG10_PHI_STAR
        assert p.log10_l_star == DEFAULT_LOG10_L_STAR_ERG_S
        assert p.gamma1 == DEFAULT_GAMMA1
        assert p.gamma2 == DEFAULT_GAMMA2

        with pytest.raises(dataclasses.FrozenInstanceError):
            p.gamma1 = 0.8  # type: ignore[misc]

        with pytest.raises(ValueError, match="gamma2"):
            DoublePowerLawQLFParameters(gamma1=2.0, gamma2=2.0)

        with pytest.raises(ValueError, match="gamma2"):
            DoublePowerLawQLFParameters(gamma1=2.5, gamma2=1.0)

    def test_quasar_luminosity_summary_consistency(self) -> None:
        summary = quasar_luminosity_summary(42.0, 50.0)
        assert isinstance(summary, QuasarLuminositySummary)
        assert summary.phi_at_l_star_mpc3_dex == 0.5 * (10.0**DEFAULT_LOG10_PHI_STAR)
        assert summary.mean_luminosity_erg_s == pytest.approx(
            summary.bolometric_luminosity_density_erg_s_mpc3 / summary.cumulative_number_density_mpc3,
            rel=1e-14,
        )
        assert 10.0**42.0 < summary.mean_luminosity_erg_s < 10.0**50.0
        assert summary.mean_separation_mpc == pytest.approx(
            summary.cumulative_number_density_mpc3 ** (-1.0 / 3.0),
            rel=1e-14,
        )

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.mean_separation_mpc = 1.0  # type: ignore[misc]

    def test_summary_custom_params_and_validation(self) -> None:
        params = DoublePowerLawQLFParameters(
            log10_phi_star=-5.0, log10_l_star=46.5, gamma1=0.4, gamma2=2.6
        )
        s = quasar_luminosity_summary(44.0, 49.0, params=params)
        assert s.log10_l_star == 46.5
        assert s.cumulative_number_density_mpc3 > 0.0

        with pytest.raises(ValueError, match="DoublePowerLawQLFParameters"):
            quasar_luminosity_summary(42.0, 50.0, params="bad")  # type: ignore[arg-type]

        # Extreme bright window where density underflows to 0.0.
        with pytest.raises(ValueError, match="underflowed"):
            quasar_luminosity_summary(500.0, 505.0)


class TestStrictInputValidation:
    """Reject non-finite values, booleans, wrong types, and inverted bounds."""

    @pytest.mark.parametrize("bad_val", [math.nan, math.inf, -math.inf, True, False, "46.0", None])
    def test_rejects_bad_inputs(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            double_powerlaw_qlf_dex(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            qlf_cumulative_number_density_mpc3(bad_val, 50.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            qlf_bolometric_luminosity_density_erg_s_mpc3(bad_val, 50.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            agn_duty_cycle(bad_val, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            merloni14_obscured_agn_fraction(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            quasar_mean_separation_mpc(bad_val)  # type: ignore[arg-type]

    def test_rejects_invalid_bounds_and_slopes(self) -> None:
        with pytest.raises(ValueError, match="gamma2"):
            double_powerlaw_qlf_dex(46.0, gamma1=1.5, gamma2=1.5)
        with pytest.raises(ValueError, match="gamma2"):
            double_powerlaw_qlf_dex(46.0, gamma1=2.0, gamma2=1.0)
        with pytest.raises(ValueError, match="strictly less"):
            qlf_cumulative_number_density_mpc3(48.0, 48.0)
        with pytest.raises(ValueError, match="strictly less"):
            qlf_cumulative_number_density_mpc3(49.0, 45.0)
        with pytest.raises(ValueError, match="strictly less"):
            qlf_bolometric_luminosity_density_erg_s_mpc3(50.0, 42.0)
