"""Unit tests for ``cgs_client.galaxy_supernova_rates``."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_supernova_rates import (
    GYR_TO_YR,
    K_CC_KROUPA_CHABRIER_PER_MSUN,
    K_CC_SALPETER_PER_MSUN,
    MAOZ14_DTD_NORM_1GYR,
    MAOZ14_DTD_SLOPE_S,
    MAOZ14_DTD_T_MIN_GYR,
    SCANNAPIECO05_A_YR_INV_MSUN_INV,
    SCANNAPIECO05_B_MSUN_INV,
    YIELD_FE_CCSN_MSUN,
    YIELD_FE_SNIA_MSUN,
    GalaxySupernovaBudget,
    SNIaDelayTimeModel,
    galaxy_supernova_budget,
    scannapieco05_snia_ab_rate_yr_inv,
    sn_iron_production_rate_msun_yr,
    snia_cumulative_yield_per_msun,
    snia_dtd_rate_yr_inv_msun_inv,
    snu_rate_from_yr_inv,
    snum_rate_from_yr_inv,
    volumetric_ccsn_rate_yr_mpc3,
)


def _simpson_integrate_dtd(
    t_min: float,
    t_max: float,
    *,
    norm_1gyr: float = MAOZ14_DTD_NORM_1GYR,
    slope_s: float = MAOZ14_DTD_SLOPE_S,
    n_panels: int = 2000,
) -> float:
    """Composite Simpson integration of Psi(t) in log-t for numerical cross-checking."""
    # Change variables u = ln(t), dt = t du to resolve the steep power law near t_min.
    u_min = math.log(t_min)
    u_max = math.log(t_max)
    h = (u_max - u_min) / n_panels
    total = 0.0
    for i in range(n_panels + 1):
        u = u_min + i * h
        t = math.exp(u)
        f = snia_dtd_rate_yr_inv_msun_inv(t, norm_1gyr=norm_1gyr, slope_s=slope_s, t_min_gyr=t_min) * t
        weight = 1.0 if i in (0, n_panels) else (4.0 if i % 2 == 1 else 2.0)
        total += weight * f
    return GYR_TO_YR * (h / 3.0) * total


class TestSNIaDTD:
    """Tests for Maoz, Mannucci & Nelemans (2014) power-law SN Ia DTD."""

    def test_exact_normalization_at_1gyr(self) -> None:
        assert snia_dtd_rate_yr_inv_msun_inv(1.0) == MAOZ14_DTD_NORM_1GYR
        assert snia_dtd_rate_yr_inv_msun_inv(1.0, norm_1gyr=2.6e-13, slope_s=1.25) == 2.6e-13

    def test_zero_below_t_min(self) -> None:
        assert snia_dtd_rate_yr_inv_msun_inv(0.0) == 0.0
        assert snia_dtd_rate_yr_inv_msun_inv(0.02) == 0.0
        assert snia_dtd_rate_yr_inv_msun_inv(MAOZ14_DTD_T_MIN_GYR - 1.0e-9) == 0.0

    def test_exact_power_law_at_and_above_t_min(self) -> None:
        rate_min = snia_dtd_rate_yr_inv_msun_inv(MAOZ14_DTD_T_MIN_GYR)
        assert rate_min == pytest.approx(
            MAOZ14_DTD_NORM_1GYR * (MAOZ14_DTD_T_MIN_GYR ** (-MAOZ14_DTD_SLOPE_S)),
            rel=1e-12,
        )
        rate_10 = snia_dtd_rate_yr_inv_msun_inv(10.0)
        assert rate_10 == pytest.approx(
            MAOZ14_DTD_NORM_1GYR * (10.0 ** (-MAOZ14_DTD_SLOPE_S)),
            rel=1e-12,
        )
        assert rate_min > snia_dtd_rate_yr_inv_msun_inv(1.0) > rate_10 > 0.0

    def test_t_min_greater_than_1gyr(self) -> None:
        assert snia_dtd_rate_yr_inv_msun_inv(1.0, t_min_gyr=2.0) == 0.0
        assert snia_dtd_rate_yr_inv_msun_inv(2.0, t_min_gyr=2.0) == pytest.approx(
            MAOZ14_DTD_NORM_1GYR * (2.0 ** (-MAOZ14_DTD_SLOPE_S)),
            rel=1e-12,
        )

    @pytest.mark.parametrize("bad_age", [-1e-6, -1.0, math.nan, math.inf, -math.inf, True, "1.0"])
    def test_invalid_age_raises(self, bad_age: object) -> None:
        with pytest.raises(ValueError):
            snia_dtd_rate_yr_inv_msun_inv(bad_age)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_param", [0.0, -1e-13, math.nan, math.inf, False])
    def test_invalid_norm_and_tmin_raise(self, bad_param: object) -> None:
        with pytest.raises(ValueError):
            snia_dtd_rate_yr_inv_msun_inv(1.0, norm_1gyr=bad_param)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            snia_dtd_rate_yr_inv_msun_inv(1.0, t_min_gyr=bad_param)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_slope", [math.nan, math.inf, -math.inf, True])
    def test_invalid_slope_raises(self, bad_slope: object) -> None:
        with pytest.raises(ValueError):
            snia_dtd_rate_yr_inv_msun_inv(1.0, slope_s=bad_slope)  # type: ignore[arg-type]


class TestSNIaCumulativeYield:
    """Tests for exact analytical cumulative SN Ia yield."""

    def test_zero_when_t_max_le_t_min(self) -> None:
        assert snia_cumulative_yield_per_msun(0.0) == 0.0
        assert snia_cumulative_yield_per_msun(0.02) == 0.0
        assert snia_cumulative_yield_per_msun(MAOZ14_DTD_T_MIN_GYR) == 0.0

    def test_hubble_time_physical_range(self) -> None:
        # Canonical Maoz+14 DTD integrated over a Hubble time (13.8 Gyr):
        # Field normalization (~2.6e-13) gives ~1.6e-3 Msun^-1;
        # cluster/default normalization (4.0e-13) gives ~2.44e-3 Msun^-1.
        n_default = snia_cumulative_yield_per_msun(13.8)
        assert 2.0e-3 < n_default < 2.6e-3
        n_field = snia_cumulative_yield_per_msun(13.8, norm_1gyr=2.6e-13)
        assert 1.3e-3 < n_field < 2.3e-3
        n_slope1 = snia_cumulative_yield_per_msun(13.8, slope_s=1.0)
        assert 2.0e-3 < n_slope1 < 2.4e-3

    def test_exact_log_case_at_slope_one(self) -> None:
        expected = GYR_TO_YR * MAOZ14_DTD_NORM_1GYR * math.log(13.8 / MAOZ14_DTD_T_MIN_GYR)
        assert snia_cumulative_yield_per_msun(13.8, slope_s=1.0) == pytest.approx(expected, rel=1e-14)

    def test_smooth_continuous_transition_across_slope_one(self) -> None:
        n_exact = snia_cumulative_yield_per_msun(13.8, slope_s=1.0)
        for eps in (1e-14, 1e-12, 1e-10, 1e-8, 5e-8):
            n_plus = snia_cumulative_yield_per_msun(13.8, slope_s=1.0 + eps)
            n_minus = snia_cumulative_yield_per_msun(13.8, slope_s=1.0 - eps)
            assert math.isfinite(n_plus) and math.isfinite(n_minus)
            assert n_plus == pytest.approx(n_exact, rel=1e-6)
            assert n_minus == pytest.approx(n_exact, rel=1e-6)
            # Integral of t^{-s} over [0.04, 13.8]: check strict monotonicity around s=1
            # Note: since t_min < 1 < t_max, derivative wrt s depends on balance of <1 and >1;
            # verify direct match against Simpson quadrature.
            if eps >= 1e-10:
                quad_plus = _simpson_integrate_dtd(0.04, 13.8, slope_s=1.0 + eps)
                assert n_plus == pytest.approx(quad_plus, rel=1e-10)
        # Boundary continuity right across the 1e-7 branch switch:
        n_below = snia_cumulative_yield_per_msun(13.8, slope_s=1.0 + 0.999e-7)
        n_above = snia_cumulative_yield_per_msun(13.8, slope_s=1.0 + 1.001e-7)
        assert n_below == pytest.approx(n_above, rel=1e-9)

    @pytest.mark.parametrize("slope", [0.7, 1.0, 1.0 + 1e-9, 1.1, 1.35])
    def test_matches_numerical_quadrature(self, slope: float) -> None:
        analytic = snia_cumulative_yield_per_msun(13.8, slope_s=slope)
        numeric = _simpson_integrate_dtd(MAOZ14_DTD_T_MIN_GYR, 13.8, slope_s=slope)
        assert analytic == pytest.approx(numeric, rel=1e-10)

    def test_fundamental_theorem_of_calculus(self) -> None:
        t0 = 2.5
        dt = 1e-5
        deriv = (snia_cumulative_yield_per_msun(t0 + dt) - snia_cumulative_yield_per_msun(t0 - dt)) / (2.0 * dt)
        expected = GYR_TO_YR * snia_dtd_rate_yr_inv_msun_inv(t0)
        assert deriv == pytest.approx(expected, rel=1e-8)

    def test_monotonic_in_t_max(self) -> None:
        ages = [0.04, 0.1, 0.5, 1.0, 5.0, 13.8]
        yields = [snia_cumulative_yield_per_msun(a) for a in ages]
        assert yields[0] == 0.0
        for prev, curr in zip(yields, yields[1:]):
            assert curr > prev

    @pytest.mark.parametrize("bad_tmax", [-0.1, math.nan, math.inf, True])
    def test_invalid_inputs_raise(self, bad_tmax: object) -> None:
        with pytest.raises(ValueError):
            snia_cumulative_yield_per_msun(bad_tmax)  # type: ignore[arg-type]


class TestScannapieco05ABModel:
    """Tests for Scannapieco & Bildsten (2005) A + B SN Ia rate model."""

    def test_exact_sum_of_channels(self) -> None:
        m_star = 5.0e10
        sfr = 2.0
        r_delayed = scannapieco05_snia_ab_rate_yr_inv(m_star, 0.0)
        r_prompt = scannapieco05_snia_ab_rate_yr_inv(0.0, sfr)
        r_total = scannapieco05_snia_ab_rate_yr_inv(m_star, sfr)
        assert r_delayed == pytest.approx(SCANNAPIECO05_A_YR_INV_MSUN_INV * m_star, rel=1e-14)
        assert r_prompt == pytest.approx(SCANNAPIECO05_B_MSUN_INV * sfr, rel=1e-14)
        assert r_total == pytest.approx(r_delayed + r_prompt, rel=1e-14)
        # Milky Way-like benchmark: ~7.4e-3 yr^-1 (1 SN Ia per ~135 yr)
        assert r_total == pytest.approx(0.0074, rel=1e-12)

    def test_zero_galaxy_gives_zero_rate(self) -> None:
        assert scannapieco05_snia_ab_rate_yr_inv(0.0, 0.0) == 0.0

    def test_custom_coefficients(self) -> None:
        rate = scannapieco05_snia_ab_rate_yr_inv(
            1.0e11,
            5.0,
            a_coeff_yr_inv_msun_inv=5.0e-14,
            b_coeff_msun_inv=2.0e-3,
        )
        assert rate == pytest.approx(0.005 + 0.010, rel=1e-14)

    @pytest.mark.parametrize("bad_val", [-1.0, math.nan, math.inf, True, "10"])
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            scannapieco05_snia_ab_rate_yr_inv(bad_val, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            scannapieco05_snia_ab_rate_yr_inv(1e10, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            scannapieco05_snia_ab_rate_yr_inv(
                1e10,
                1.0,
                a_coeff_yr_inv_msun_inv=bad_val,  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError):
            scannapieco05_snia_ab_rate_yr_inv(
                1e10,
                1.0,
                b_coeff_msun_inv=bad_val,  # type: ignore[arg-type]
            )


class TestVolumetricCCSNRate:
    """Tests for Madau & Dickinson (2014) volumetric CCSN rate."""

    def test_kroupa_chabrier_and_salpeter_imf(self) -> None:
        sfrd_z2 = 0.12  # cosmic noon SFRD [Msun yr^-1 Mpc^-3]
        r_kroupa = volumetric_ccsn_rate_yr_mpc3(sfrd_z2)
        r_salpeter = volumetric_ccsn_rate_yr_mpc3(sfrd_z2, k_cc_per_msun=K_CC_SALPETER_PER_MSUN)
        assert r_kroupa == pytest.approx(K_CC_KROUPA_CHABRIER_PER_MSUN * sfrd_z2, rel=1e-14)
        assert r_salpeter == pytest.approx(K_CC_SALPETER_PER_MSUN * sfrd_z2, rel=1e-14)
        assert r_kroupa > r_salpeter > 0.0

    def test_zero_sfrd(self) -> None:
        assert volumetric_ccsn_rate_yr_mpc3(0.0) == 0.0

    @pytest.mark.parametrize("bad_sfrd", [-0.01, math.nan, math.inf, False])
    def test_invalid_sfrd_raises(self, bad_sfrd: object) -> None:
        with pytest.raises(ValueError):
            volumetric_ccsn_rate_yr_mpc3(bad_sfrd)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_k", [0.0, -0.01, math.nan, math.inf, True])
    def test_invalid_k_cc_raises(self, bad_k: object) -> None:
        with pytest.raises(ValueError):
            volumetric_ccsn_rate_yr_mpc3(0.05, k_cc_per_msun=bad_k)  # type: ignore[arg-type]


class TestSNuAndSNuM:
    """Tests for SNu and SNuM rate normalizations."""

    def test_unit_definitions(self) -> None:
        # 1 SN per century (0.01 yr^-1) in 1e10 L_B,sun or 1e10 M_sun -> exactly 1.0
        assert snu_rate_from_yr_inv(0.01, 1.0e10) == pytest.approx(1.0, rel=1e-14)
        assert snum_rate_from_yr_inv(0.01, 1.0e10) == pytest.approx(1.0, rel=1e-14)

    def test_milky_way_values_and_scale_invariance(self) -> None:
        rate = 0.005  # 1 SN per 200 yr
        m_star = 5.0e10
        assert snum_rate_from_yr_inv(rate, m_star) == pytest.approx(0.1, rel=1e-14)
        assert snum_rate_from_yr_inv(2.0 * rate, 2.0 * m_star) == pytest.approx(0.1, rel=1e-14)
        assert snu_rate_from_yr_inv(0.0, 2.0e10) == 0.0
        assert snum_rate_from_yr_inv(0.0, 2.0e10) == 0.0

    @pytest.mark.parametrize("bad_rate", [-1e-4, math.nan, math.inf, True])
    def test_invalid_rate_raises(self, bad_rate: object) -> None:
        with pytest.raises(ValueError):
            snu_rate_from_yr_inv(bad_rate, 1e10)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            snum_rate_from_yr_inv(bad_rate, 1e10)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_denom", [0.0, -1e10, math.nan, math.inf, False])
    def test_invalid_denominator_raises(self, bad_denom: object) -> None:
        with pytest.raises(ValueError):
            snu_rate_from_yr_inv(0.01, bad_denom)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            snum_rate_from_yr_inv(0.01, bad_denom)  # type: ignore[arg-type]


class TestIronProductionRate:
    """Tests for combined CCSN + SN Ia iron mass injection rate."""

    def test_combined_and_single_channel_rates(self) -> None:
        r_cc = 0.02
        r_ia = 0.005
        fe_total = sn_iron_production_rate_msun_yr(r_cc, r_ia)
        expected = YIELD_FE_CCSN_MSUN * r_cc + YIELD_FE_SNIA_MSUN * r_ia
        assert fe_total == pytest.approx(expected, rel=1e-14)
        assert sn_iron_production_rate_msun_yr(r_cc, 0.0) == pytest.approx(0.07 * r_cc, rel=1e-14)
        assert sn_iron_production_rate_msun_yr(0.0, r_ia) == pytest.approx(0.70 * r_ia, rel=1e-14)
        assert sn_iron_production_rate_msun_yr(0.0, 0.0) == 0.0

    def test_custom_yields(self) -> None:
        assert sn_iron_production_rate_msun_yr(0.01, 0.01, y_fe_ccsn_msun=0.05, y_fe_snia_msun=0.65) == pytest.approx(
            0.007, rel=1e-14
        )

    @pytest.mark.parametrize("bad_val", [-0.1, math.nan, math.inf, True])
    def test_invalid_inputs_raise(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            sn_iron_production_rate_msun_yr(bad_val, 0.01)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sn_iron_production_rate_msun_yr(0.01, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sn_iron_production_rate_msun_yr(
                0.01,
                0.01,
                y_fe_ccsn_msun=bad_val,  # type: ignore[arg-type]
            )
        with pytest.raises(ValueError):
            sn_iron_production_rate_msun_yr(
                0.01,
                0.01,
                y_fe_snia_msun=bad_val,  # type: ignore[arg-type]
            )


class TestDataclassesAndBudget:
    """Tests for frozen dataclasses and galaxy_supernova_budget."""

    def test_dtd_model_dataclass_delegation_and_immutability(self) -> None:
        model = SNIaDelayTimeModel(norm_1gyr=3.0e-13, slope_s=1.05, t_min_gyr=0.05)
        assert model.rate_yr_inv_msun_inv(1.0) == 3.0e-13
        assert model.rate_yr_inv_msun_inv(0.02) == 0.0
        assert model.cumulative_yield_per_msun(13.8) == pytest.approx(
            snia_cumulative_yield_per_msun(13.8, norm_1gyr=3.0e-13, slope_s=1.05, t_min_gyr=0.05),
            rel=1e-14,
        )
        with pytest.raises(FrozenInstanceError):
            model.slope_s = 1.2  # type: ignore[misc]
        with pytest.raises(ValueError):
            SNIaDelayTimeModel(norm_1gyr=0.0)

    def test_galaxy_budget_milky_way(self) -> None:
        budget = galaxy_supernova_budget(5.0e10, 2.0)
        assert isinstance(budget, GalaxySupernovaBudget)
        assert budget.rate_snia_total_yr_inv == pytest.approx(
            budget.rate_snia_delayed_yr_inv + budget.rate_snia_prompt_yr_inv, rel=1e-14
        )
        assert budget.rate_ccsn_yr_inv == pytest.approx(0.02, rel=1e-14)
        assert budget.rate_total_yr_inv == pytest.approx(
            budget.rate_snia_total_yr_inv + budget.rate_ccsn_yr_inv, rel=1e-14
        )
        assert 0.0 < budget.snia_prompt_fraction < 1.0
        assert budget.snia_to_ccsn_ratio == pytest.approx(
            budget.rate_snia_total_yr_inv / budget.rate_ccsn_yr_inv, rel=1e-14
        )
        assert budget.snum_snia == pytest.approx(
            snum_rate_from_yr_inv(budget.rate_snia_total_yr_inv, 5.0e10), rel=1e-14
        )
        assert budget.snum_ccsn == pytest.approx(snum_rate_from_yr_inv(budget.rate_ccsn_yr_inv, 5.0e10), rel=1e-14)
        assert budget.iron_rate_total_msun_yr == pytest.approx(
            budget.iron_rate_ccsn_msun_yr + budget.iron_rate_snia_msun_yr, rel=1e-14
        )
        assert 0.5 < budget.iron_snia_fraction < 1.0
        with pytest.raises(FrozenInstanceError):
            budget.sfr_msun_yr = 5.0  # type: ignore[misc]

    def test_galaxy_budget_quenched_and_zero_mass_edge_cases(self) -> None:
        quenched = galaxy_supernova_budget(1.0e11, 0.0)
        assert quenched.rate_ccsn_yr_inv == 0.0
        assert quenched.snia_prompt_fraction == 0.0
        assert quenched.snia_to_ccsn_ratio is None
        assert quenched.iron_snia_fraction == pytest.approx(1.0, rel=1e-14)
        assert quenched.snum_snia is not None and quenched.snum_ccsn == 0.0

        starburst = galaxy_supernova_budget(0.0, 10.0)
        assert starburst.rate_snia_delayed_yr_inv == 0.0
        assert starburst.snia_prompt_fraction == pytest.approx(1.0, rel=1e-14)
        assert starburst.snum_snia is None and starburst.snum_ccsn is None

        empty = galaxy_supernova_budget(0.0, 0.0)
        assert empty.rate_total_yr_inv == 0.0
        assert empty.snia_prompt_fraction == 0.0
        assert empty.iron_snia_fraction == 0.0
        assert empty.snia_to_ccsn_ratio is None

    def test_budget_post_init_rejects_bad_fractions(self) -> None:
        with pytest.raises(ValueError):
            GalaxySupernovaBudget(
                m_star_msun=1e10,
                sfr_msun_yr=1.0,
                rate_snia_delayed_yr_inv=1e-3,
                rate_snia_prompt_yr_inv=1e-3,
                rate_snia_total_yr_inv=2e-3,
                rate_ccsn_yr_inv=1e-2,
                rate_total_yr_inv=1.2e-2,
                snia_prompt_fraction=1.5,
                snia_to_ccsn_ratio=0.2,
                snum_snia=0.2,
                snum_ccsn=1.0,
                iron_rate_ccsn_msun_yr=7e-4,
                iron_rate_snia_msun_yr=1.4e-3,
                iron_rate_total_msun_yr=2.1e-3,
                iron_snia_fraction=0.66,
            )
