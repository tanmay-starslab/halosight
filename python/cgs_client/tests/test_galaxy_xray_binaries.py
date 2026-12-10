"""Tests for cgs_client.galaxy_xray_binaries."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.galaxy_xray_binaries import (
    AGN_XRAY_EXCESS_THRESHOLD,
    HMXB_METALLICITY_SLOPE_GAMMA,
    LEHMER10_ALPHA_LMXB_ERG_S_PER_MSUN,
    LEHMER10_BETA_HMXB_ERG_S_PER_SFR,
    LEHMER16_ALPHA0_ERG_S_PER_MSUN,
    LEHMER16_BETA0_ERG_S_PER_SFR,
    LEHMER16_DELTA_Z,
    LEHMER16_GAMMA_Z,
    MINEO12_HMXB_LX_PER_SFR_ERG_S,
    MINEO12_XLF_L_CUT_ERG_S,
    MINEO12_XLF_L_PIVOT_ERG_S,
    MINEO12_XLF_NORM_A,
    MINEO12_XLF_SLOPE_GAMMA,
    AGNXRayExcess,
    GalaxyXRBBudget,
    agn_xray_excess_ratio,
    classify_agn_xray_excess,
    galaxy_xrb_budget,
    hmxb_metallicity_boost_factor,
    hmxb_xlf_cumulative_count,
    lehmer10_galaxy_lx_erg_s,
    lehmer16_xrb_lx_z_erg_s,
    mineo12_hmxb_lx_erg_s,
)


class TestLehmer10GalaxyLx:
    def test_exact_sum_of_lmxb_and_hmxb(self) -> None:
        m_star = 5.0e10
        sfr = 2.0
        lx = lehmer10_galaxy_lx_erg_s(m_star, sfr)
        expected = 9.05e28 * m_star + 1.62e39 * sfr
        assert lx == pytest.approx(expected, rel=1e-12)
        assert lx == pytest.approx(
            lehmer10_galaxy_lx_erg_s(m_star, 0.0) + lehmer10_galaxy_lx_erg_s(0.0, sfr),
            rel=1e-12,
        )

    def test_linear_scaling_mstar_and_sfr(self) -> None:
        m_star = 1.0e10
        sfr = 3.0
        base = lehmer10_galaxy_lx_erg_s(m_star, sfr)
        assert lehmer10_galaxy_lx_erg_s(4.0 * m_star, 4.0 * sfr) == pytest.approx(4.0 * base, rel=1e-12)
        assert lehmer10_galaxy_lx_erg_s(2.0 * m_star, 0.0) == pytest.approx(
            2.0 * lehmer10_galaxy_lx_erg_s(m_star, 0.0), rel=1e-12
        )
        assert lehmer10_galaxy_lx_erg_s(0.0, 5.0 * sfr) == pytest.approx(
            5.0 * lehmer10_galaxy_lx_erg_s(0.0, sfr), rel=1e-12
        )

    def test_custom_coefficients(self) -> None:
        lx = lehmer10_galaxy_lx_erg_s(1.0e10, 1.0, alpha_lmxb=1.0e29, beta_hmxb=2.0e39)
        assert lx == pytest.approx(3.0e39, rel=1e-12)

    @pytest.mark.parametrize(
        ("m_star", "sfr"),
        [
            (0.0, 0.0),
            (-1.0e10, 1.0),
            (1.0e10, -0.5),
            (math.nan, 1.0),
            (1.0e10, math.inf),
            (True, 1.0),
            (1.0e10, False),
        ],
    )
    def test_invalid_inputs_rejected(self, m_star: object, sfr: object) -> None:
        with pytest.raises(ValueError):
            lehmer10_galaxy_lx_erg_s(m_star, sfr)  # type: ignore[arg-type]

    def test_invalid_coefficients_and_overflow(self) -> None:
        with pytest.raises(ValueError):
            lehmer10_galaxy_lx_erg_s(1.0e10, 1.0, alpha_lmxb=0.0)
        with pytest.raises(ValueError):
            lehmer10_galaxy_lx_erg_s(1.0e10, 1.0, beta_hmxb=-1.0)
        with pytest.raises(ValueError):
            lehmer10_galaxy_lx_erg_s(1.0e300, 1.0)


class TestLehmer16XrbLxZ:
    def test_z_zero_reference(self) -> None:
        m_star = 1.0e10
        sfr = 1.0
        lx = lehmer16_xrb_lx_z_erg_s(m_star, sfr, redshift=0.0)
        expected = (10.0**29.37) * m_star + (10.0**39.28) * sfr
        assert lx == pytest.approx(expected, rel=1e-12)

    def test_redshift_evolution_monotonic(self) -> None:
        m_star = 3.0e10
        sfr = 5.0
        redshifts = [0.0, 0.5, 1.0, 2.0, 4.0]
        values = [lehmer16_xrb_lx_z_erg_s(m_star, sfr, z) for z in redshifts]
        assert all(a < b for a, b in zip(values, values[1:]))

        z = 2.0
        expected = (
            LEHMER16_ALPHA0_ERG_S_PER_MSUN * (3.0**LEHMER16_GAMMA_Z) * m_star
            + LEHMER16_BETA0_ERG_S_PER_SFR * (3.0**LEHMER16_DELTA_Z) * sfr
        )
        assert lehmer16_xrb_lx_z_erg_s(m_star, sfr, z) == pytest.approx(expected, rel=1e-12)

    def test_lmxb_evolves_steeper_than_hmxb(self) -> None:
        z = 1.5
        lmxb_boost = lehmer16_xrb_lx_z_erg_s(1.0e10, 0.0, z) / lehmer16_xrb_lx_z_erg_s(1.0e10, 0.0, 0.0)
        hmxb_boost = lehmer16_xrb_lx_z_erg_s(0.0, 1.0, z) / lehmer16_xrb_lx_z_erg_s(0.0, 1.0, 0.0)
        assert lmxb_boost > hmxb_boost

    @pytest.mark.parametrize(
        ("m_star", "sfr", "z"),
        [
            (0.0, 0.0, 0.0),
            (-1.0, 1.0, 0.5),
            (1.0e10, -1.0, 0.5),
            (1.0e10, 1.0, -0.1),
            (1.0e10, 1.0, math.nan),
            (1.0e10, 1.0, math.inf),
            (1.0e10, 1.0, True),
        ],
    )
    def test_invalid_inputs_rejected(self, m_star: object, sfr: object, z: object) -> None:
        with pytest.raises(ValueError):
            lehmer16_xrb_lx_z_erg_s(m_star, sfr, z)  # type: ignore[arg-type]

    def test_overflow_rejected(self) -> None:
        with pytest.raises(ValueError):
            lehmer16_xrb_lx_z_erg_s(1.0e10, 1.0, redshift=10.0, gamma_z=1000.0)


class TestMineo12HmxbLx:
    def test_canonical_value_and_linearity(self) -> None:
        assert mineo12_hmxb_lx_erg_s(1.0) == pytest.approx(2.61e39, rel=1e-12)
        assert mineo12_hmxb_lx_erg_s(10.0) == pytest.approx(2.61e40, rel=1e-12)
        assert mineo12_hmxb_lx_erg_s(0.0) == 0.0

    def test_custom_coeff(self) -> None:
        assert mineo12_hmxb_lx_erg_s(2.5, coeff_erg_s_per_sfr=2.0e39) == pytest.approx(5.0e39, rel=1e-12)

    @pytest.mark.parametrize("bad_sfr", [-0.1, math.nan, math.inf, True, False, "1.0"])
    def test_invalid_sfr_rejected(self, bad_sfr: object) -> None:
        with pytest.raises(ValueError):
            mineo12_hmxb_lx_erg_s(bad_sfr)  # type: ignore[arg-type]

    def test_invalid_coeff_and_overflow(self) -> None:
        with pytest.raises(ValueError):
            mineo12_hmxb_lx_erg_s(1.0, coeff_erg_s_per_sfr=0.0)
        with pytest.raises(ValueError):
            mineo12_hmxb_lx_erg_s(1.0e300)


class TestHmxbMetallicityBoost:
    def test_exact_unity_at_solar(self) -> None:
        assert hmxb_metallicity_boost_factor(1.0) == 1.0
        assert hmxb_metallicity_boost_factor(1.0, slope_gamma=-0.8) == 1.0

    def test_rises_at_low_metallicity(self) -> None:
        z_grid = [0.05, 0.1, 0.3, 1.0, 2.0]
        boosts = [hmxb_metallicity_boost_factor(z) for z in z_grid]
        assert all(a > b for a, b in zip(boosts, boosts[1:]))
        assert hmxb_metallicity_boost_factor(0.1) == pytest.approx(10.0**0.6, rel=1e-12)

    @pytest.mark.parametrize("bad_z", [0.0, -0.5, math.nan, math.inf, True, False])
    def test_invalid_z_solar_rejected(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            hmxb_metallicity_boost_factor(bad_z)  # type: ignore[arg-type]

    def test_invalid_slope_rejected(self) -> None:
        with pytest.raises(ValueError):
            hmxb_metallicity_boost_factor(0.5, slope_gamma=math.nan)
        with pytest.raises(ValueError):
            hmxb_metallicity_boost_factor(0.5, slope_gamma=True)  # type: ignore[arg-type]


class TestHmxbXlfCumulativeCount:
    def test_exact_analytic_value(self) -> None:
        l_min = 1.0e38
        sfr = 2.0
        count = hmxb_xlf_cumulative_count(l_min, sfr)
        expected = (
            sfr
            * (MINEO12_XLF_NORM_A / (MINEO12_XLF_SLOPE_GAMMA - 1.0))
            * (
                (l_min / MINEO12_XLF_L_PIVOT_ERG_S) ** (1.0 - MINEO12_XLF_SLOPE_GAMMA)
                - (MINEO12_XLF_L_CUT_ERG_S / MINEO12_XLF_L_PIVOT_ERG_S) ** (1.0 - MINEO12_XLF_SLOPE_GAMMA)
            )
        )
        assert count == pytest.approx(expected, rel=1e-12)

    def test_zero_at_and_above_cutoff_and_zero_sfr(self) -> None:
        assert hmxb_xlf_cumulative_count(1.0e40, 5.0) == 0.0
        assert hmxb_xlf_cumulative_count(2.5e40, 5.0) == 0.0
        assert hmxb_xlf_cumulative_count(1.0e37, 0.0) == 0.0

    def test_strictly_decreasing_with_l_min(self) -> None:
        l_grid = [1.0e36, 1.0e37, 1.0e38, 1.0e39, 5.0e39]
        counts = [hmxb_xlf_cumulative_count(l_min, 3.0) for l_min in l_grid]
        assert all(c > 0.0 for c in counts)
        assert all(a > b for a, b in zip(counts, counts[1:]))

    def test_linear_in_sfr(self) -> None:
        c1 = hmxb_xlf_cumulative_count(1.0e38, 1.0)
        c7 = hmxb_xlf_cumulative_count(1.0e38, 7.0)
        assert c7 == pytest.approx(7.0 * c1, rel=1e-12)

    @pytest.mark.parametrize(
        ("kwargs"),
        [
            {"l_min_erg_s": 0.0, "sfr_msun_yr": 1.0},
            {"l_min_erg_s": -1.0e38, "sfr_msun_yr": 1.0},
            {"l_min_erg_s": 1.0e38, "sfr_msun_yr": -1.0},
            {"l_min_erg_s": 1.0e38, "sfr_msun_yr": 1.0, "slope_gamma": 1.0},
            {"l_min_erg_s": 1.0e38, "sfr_msun_yr": 1.0, "slope_gamma": 0.8},
            {"l_min_erg_s": 1.0e38, "sfr_msun_yr": 1.0, "norm_a": 0.0},
            {"l_min_erg_s": 1.0e38, "sfr_msun_yr": 1.0, "l_cut_erg_s": 0.0},
            {"l_min_erg_s": 1.0e38, "sfr_msun_yr": 1.0, "l_pivot_erg_s": -1.0},
            {"l_min_erg_s": True, "sfr_msun_yr": 1.0},
            {"l_min_erg_s": 1.0e38, "sfr_msun_yr": math.nan},
        ],
    )
    def test_invalid_inputs_rejected(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            hmxb_xlf_cumulative_count(**kwargs)  # type: ignore[arg-type]


class TestAgNXRayExcess:
    def test_ratio_and_threshold_boundary(self) -> None:
        ratio_low, is_agn_low = agn_xray_excess_ratio(2.99e40, 1.0e40)
        assert ratio_low == pytest.approx(2.99, rel=1e-12)
        assert is_agn_low is False

        ratio_eq, is_agn_eq = agn_xray_excess_ratio(3.0e40, 1.0e40)
        assert ratio_eq == pytest.approx(3.0, rel=1e-12)
        assert is_agn_eq is True

        ratio_high, is_agn_high = agn_xray_excess_ratio(5.0e42, 1.0e40)
        assert ratio_high == pytest.approx(500.0, rel=1e-12)
        assert is_agn_high is True

    def test_custom_threshold(self) -> None:
        ratio, is_agn = agn_xray_excess_ratio(4.0e40, 1.0e40, agn_threshold=5.0)
        assert ratio == pytest.approx(4.0, rel=1e-12)
        assert is_agn is False

    @pytest.mark.parametrize(
        ("l_obs", "l_xrb"),
        [
            (0.0, 1.0e40),
            (1.0e40, 0.0),
            (-1.0e40, 1.0e40),
            (math.nan, 1.0e40),
            (1.0e40, math.inf),
            (True, 1.0e40),
            (1.0e40, False),
        ],
    )
    def test_invalid_inputs_rejected(self, l_obs: object, l_xrb: object) -> None:
        with pytest.raises(ValueError):
            agn_xray_excess_ratio(l_obs, l_xrb)  # type: ignore[arg-type]

    def test_classify_agn_xray_excess_dataclass(self) -> None:
        res = classify_agn_xray_excess(1.0e42, 2.0e40)
        assert isinstance(res, AGNXRayExcess)
        assert res.excess_ratio == pytest.approx(50.0, rel=1e-12)
        assert res.agn_threshold == AGN_XRAY_EXCESS_THRESHOLD
        assert res.is_agn_dominated is True
        assert res.lx_agn_excess_erg_s == pytest.approx(9.8e41, rel=1e-12)

        sub = classify_agn_xray_excess(1.0e40, 2.0e40)
        assert sub.is_agn_dominated is False
        assert sub.lx_agn_excess_erg_s == 0.0

        with pytest.raises(FrozenInstanceError):
            res.is_agn_dominated = False  # type: ignore[misc]

    def test_agn_dataclass_post_init_validation(self) -> None:
        with pytest.raises(ValueError):
            AGNXRayExcess(
                l_x_obs_erg_s=-1.0,
                l_x_xrb_expected_erg_s=1.0e40,
                excess_ratio=1.0,
                agn_threshold=3.0,
                is_agn_dominated=False,
                lx_agn_excess_erg_s=0.0,
            )


class TestGalaxyXRBBudget:
    def test_solar_matches_lehmer16(self) -> None:
        budget = galaxy_xrb_budget(5.0e10, 4.0, redshift=1.2, z_solar=1.0)
        assert isinstance(budget, GalaxyXRBBudget)
        expected_total = lehmer16_xrb_lx_z_erg_s(5.0e10, 4.0, redshift=1.2)
        assert budget.lx_total_erg_s == pytest.approx(expected_total, rel=1e-12)
        assert budget.lx_lmxb_erg_s + budget.lx_hmxb_erg_s == pytest.approx(budget.lx_total_erg_s, rel=1e-12)
        assert budget.metallicity_boost == 1.0
        assert 0.0 < budget.hmxb_fraction < 1.0

    def test_low_metallicity_boosts_hmxb_only(self) -> None:
        solar = galaxy_xrb_budget(5.0e10, 4.0, redshift=1.0, z_solar=1.0)
        metal_poor = galaxy_xrb_budget(5.0e10, 4.0, redshift=1.0, z_solar=0.2)
        assert metal_poor.lx_lmxb_erg_s == pytest.approx(solar.lx_lmxb_erg_s, rel=1e-12)
        assert metal_poor.lx_hmxb_erg_s == pytest.approx(
            solar.lx_hmxb_erg_s * hmxb_metallicity_boost_factor(0.2), rel=1e-12
        )
        assert metal_poor.hmxb_fraction > solar.hmxb_fraction

    def test_quiescent_and_starburst_limits(self) -> None:
        quiescent = galaxy_xrb_budget(1.0e11, 0.0)
        assert quiescent.hmxb_fraction == 0.0
        assert quiescent.lx_hmxb_erg_s == 0.0

        starburst = galaxy_xrb_budget(0.0, 20.0)
        assert starburst.hmxb_fraction == 1.0
        assert starburst.lx_lmxb_erg_s == 0.0

    def test_frozen_and_validation(self) -> None:
        budget = galaxy_xrb_budget(1.0e10, 1.0)
        with pytest.raises(FrozenInstanceError):
            budget.redshift = 2.0  # type: ignore[misc]

        with pytest.raises(ValueError):
            GalaxyXRBBudget(
                m_star_msun=1.0e10,
                sfr_msun_yr=1.0,
                redshift=0.0,
                z_solar=1.0,
                lx_lmxb_erg_s=1.0e39,
                lx_hmxb_erg_s=1.0e39,
                lx_total_erg_s=2.0e39,
                hmxb_fraction=1.5,
                metallicity_boost=1.0,
            )


def test_exported_constants_match_literature() -> None:
    assert LEHMER10_ALPHA_LMXB_ERG_S_PER_MSUN == 9.05e28
    assert LEHMER10_BETA_HMXB_ERG_S_PER_SFR == 1.62e39
    assert MINEO12_HMXB_LX_PER_SFR_ERG_S == 2.61e39
    assert HMXB_METALLICITY_SLOPE_GAMMA == -0.6
