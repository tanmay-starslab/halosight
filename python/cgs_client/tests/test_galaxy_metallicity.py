"""Tests for pure-Python galaxy MZR and FMR utilities (cgs_client.galaxy_metallicity)."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_metallicity import (
    ANDREWS_MARTINI13_GAMMA,
    ANDREWS_MARTINI13_M_TO_MSUN,
    ANDREWS_MARTINI13_Z_ASM,
    ASPLUND09_SOLAR_OH12,
    MANNUCCI10_ALPHA_DEFAULT,
    MANNUCCI10_C0,
    TREMONTI04_MSTAR_MAX_MSUN,
    TREMONTI04_MSTAR_MIN_MSUN,
    ZAHID14_GAMMA,
    ZAHID14_LOG_M0_Z0,
    ZAHID14_M0_Z_SLOPE,
    ZAHID14_Z0,
    FMRProjection,
    GalaxyMetallicityResult,
    andrews_martini13_mzr_oh12,
    evaluate_galaxy_metallicity,
    evaluate_mannucci10_fmr,
    mannucci10_fmr_mu,
    mannucci10_fmr_oh12,
    oh12_to_z_solar,
    tremonti04_mzr_oh12,
    z_solar_to_oh12,
    zahid14_mzr_oh12,
    zahid14_turnover_mass_msun,
)


# ---------------------------------------------------------------------------
# Asplund et al. (2009) solar abundance conversions
# ---------------------------------------------------------------------------


class TestSolarAbundanceConversions:
    def test_exact_solar_and_decade_points(self) -> None:
        assert oh12_to_z_solar(ASPLUND09_SOLAR_OH12) == pytest.approx(1.0, rel=1e-15)
        assert oh12_to_z_solar(7.69) == pytest.approx(0.1, rel=1e-12)
        assert oh12_to_z_solar(9.69) == pytest.approx(10.0, rel=1e-12)

        assert z_solar_to_oh12(1.0) == pytest.approx(ASPLUND09_SOLAR_OH12, rel=1e-15)
        assert z_solar_to_oh12(0.1) == pytest.approx(7.69, rel=1e-12)
        assert z_solar_to_oh12(10.0) == pytest.approx(9.69, rel=1e-12)

    @pytest.mark.parametrize("oh12", [6.5, 7.2, 8.0, 8.69, 9.0, 9.5, 10.2])
    def test_oh12_round_trip(self, oh12: float) -> None:
        z_sol = oh12_to_z_solar(oh12)
        assert z_sol > 0.0
        assert z_solar_to_oh12(z_sol) == pytest.approx(oh12, rel=1e-14, abs=1e-14)

    @pytest.mark.parametrize("z_solar", [1e-4, 0.01, 0.25, 1.0, 2.5, 10.0])
    def test_z_solar_round_trip(self, z_solar: float) -> None:
        oh12 = z_solar_to_oh12(z_solar)
        assert oh12_to_z_solar(oh12) == pytest.approx(z_solar, rel=1e-14)

    def test_custom_solar_reference(self) -> None:
        custom_solar = 8.76
        assert oh12_to_z_solar(8.76, solar_oh12=custom_solar) == pytest.approx(1.0)
        assert z_solar_to_oh12(0.5, solar_oh12=custom_solar) == pytest.approx(custom_solar + math.log10(0.5))

    def test_overflow_and_invalid_inputs(self) -> None:
        with pytest.raises(ValueError, match="overflows"):
            oh12_to_z_solar(500.0)
        for bad in (float("nan"), float("inf"), float("-inf"), True, False, "8.69"):
            with pytest.raises(ValueError):
                oh12_to_z_solar(bad)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                oh12_to_z_solar(8.69, solar_oh12=bad)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                z_solar_to_oh12(bad)  # type: ignore[arg-type]
        for non_pos in (0.0, -1.0, -1e-9):
            with pytest.raises(ValueError):
                z_solar_to_oh12(non_pos)


# ---------------------------------------------------------------------------
# Tremonti et al. (2004) SDSS MZR
# ---------------------------------------------------------------------------


class TestTremonti04MZR:
    def test_benchmark_values(self) -> None:
        # x = 10.0: -1.492 + 18.47 - 8.026 = 8.952
        assert tremonti04_mzr_oh12(1e10) == pytest.approx(8.952, abs=1e-12)
        # x = 10.5: -1.492 + 1.847*10.5 - 0.08026*110.25 = 9.052835
        oh12_10p5 = tremonti04_mzr_oh12(10.0**10.5)
        assert oh12_10p5 == pytest.approx(9.052835, abs=1e-12)
        assert 8.99 < tremonti04_mzr_oh12(10.0**10.25) < 9.04
        # Endpoints of [8.5, 11.5]
        assert tremonti04_mzr_oh12(TREMONTI04_MSTAR_MIN_MSUN) == pytest.approx(
            -1.492 + 1.847 * 8.5 - 0.08026 * (8.5**2), abs=1e-12
        )
        assert tremonti04_mzr_oh12(TREMONTI04_MSTAR_MAX_MSUN) == pytest.approx(
            -1.492 + 1.847 * 11.5 - 0.08026 * (11.5**2), abs=1e-12
        )

    def test_monotonic_across_valid_domain(self) -> None:
        masses = [10.0 ** (8.5 + 0.25 * k) for k in range(13)]
        values = [tremonti04_mzr_oh12(m) for m in masses]
        assert all(a < b for a, b in zip(values, values[1:]))

    def test_domain_and_input_validation(self) -> None:
        with pytest.raises(ValueError, match="valid domain"):
            tremonti04_mzr_oh12(10.0**8.49)
        with pytest.raises(ValueError, match="valid domain"):
            tremonti04_mzr_oh12(10.0**11.51)
        for bad in (0.0, -1e10, float("nan"), float("inf"), True, False):
            with pytest.raises(ValueError):
                tremonti04_mzr_oh12(bad)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Andrews & Martini (2013) direct-T_e MZR
# ---------------------------------------------------------------------------


class TestAndrewsMartini13MZR:
    def test_turnover_point_and_asymptote(self) -> None:
        # At M_star == M_TO: OH12 = Z_asm - log10(2)
        expected_at_to = ANDREWS_MARTINI13_Z_ASM - math.log10(2.0)
        assert andrews_martini13_mzr_oh12(ANDREWS_MARTINI13_M_TO_MSUN) == pytest.approx(expected_at_to, abs=1e-14)
        # Asymptotic approach to Z_asm at high mass
        high_z = andrews_martini13_mzr_oh12(1e15)
        assert high_z < ANDREWS_MARTINI13_Z_ASM
        assert high_z == pytest.approx(ANDREWS_MARTINI13_Z_ASM, abs=1e-4)
        assert andrews_martini13_mzr_oh12(1e30) == pytest.approx(ANDREWS_MARTINI13_Z_ASM, abs=1e-13)

    def test_strictly_increasing_for_all_positive_masses(self) -> None:
        masses = [1e4, 1e6, 1e8, ANDREWS_MARTINI13_M_TO_MSUN, 1e10, 1e11, 1e12, 1e14]
        values = [andrews_martini13_mzr_oh12(m) for m in masses]
        assert all(a < b for a, b in zip(values, values[1:]))
        assert all(v <= ANDREWS_MARTINI13_Z_ASM for v in values)

    def test_numerical_stability_extreme_masses(self) -> None:
        # Very low mass must not overflow (M_TO / M_star)^gamma
        low_mass = 1e-200
        expected_low = ANDREWS_MARTINI13_Z_ASM - ANDREWS_MARTINI13_GAMMA * (
            math.log10(ANDREWS_MARTINI13_M_TO_MSUN) - math.log10(low_mass)
        )
        val_low = andrews_martini13_mzr_oh12(low_mass)
        assert math.isfinite(val_low)
        assert val_low == pytest.approx(expected_low, rel=1e-14)

        # Very high mass must converge smoothly to Z_asm without underflow errors
        val_high = andrews_martini13_mzr_oh12(1e200)
        assert val_high == ANDREWS_MARTINI13_Z_ASM

    def test_custom_parameters_and_validation(self) -> None:
        val = andrews_martini13_mzr_oh12(1e9, z_asm=8.9, m_to_msun=1e9, gamma=0.5)
        assert val == pytest.approx(8.9 - math.log10(2.0), abs=1e-14)

        for bad in (0.0, -1e9, float("nan"), float("inf"), True, False):
            with pytest.raises(ValueError):
                andrews_martini13_mzr_oh12(bad)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                andrews_martini13_mzr_oh12(1e10, m_to_msun=bad)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                andrews_martini13_mzr_oh12(1e10, gamma=bad)  # type: ignore[arg-type]
        for bad_z in (float("nan"), float("inf"), True):
            with pytest.raises(ValueError):
                andrews_martini13_mzr_oh12(1e10, z_asm=bad_z)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Zahid et al. (2014) universal redshift-evolving MZR
# ---------------------------------------------------------------------------


class TestZahid14MZR:
    def test_turnover_mass_evolution(self) -> None:
        assert zahid14_turnover_mass_msun(0.0) == pytest.approx(10.0**ZAHID14_LOG_M0_Z0, rel=1e-14)
        m0_z1 = zahid14_turnover_mass_msun(1.0)
        expected_log_m0_z1 = ZAHID14_LOG_M0_Z0 + ZAHID14_M0_Z_SLOPE * math.log10(2.0)
        assert math.log10(m0_z1) == pytest.approx(expected_log_m0_z1, rel=1e-14)
        assert m0_z1 > zahid14_turnover_mass_msun(0.0)

    def test_turnover_point_exact_value(self) -> None:
        for z in (0.0, 0.5, 1.5, 3.0):
            m0 = zahid14_turnover_mass_msun(z)
            expected = ZAHID14_Z0 + math.log10(-math.expm1(-1.0))
            assert zahid14_mzr_oh12(m0, redshift=z) == pytest.approx(expected, abs=1e-14)

    def test_decreases_with_redshift_and_increases_with_mass(self) -> None:
        redshifts = [0.0, 0.2, 0.5, 1.0, 2.0, 4.0, 6.0]
        oh12_at_1e10 = [zahid14_mzr_oh12(1e10, redshift=z) for z in redshifts]
        assert all(a > b for a, b in zip(oh12_at_1e10, oh12_at_1e10[1:]))

        masses = [1e7, 1e8, 1e9, 1e10, 1e11, 1e12]
        oh12_at_z1 = [zahid14_mzr_oh12(m, redshift=1.0) for m in masses]
        assert all(a < b for a, b in zip(oh12_at_z1, oh12_at_z1[1:]))

    def test_asymptotic_limits_and_cancellation_free_low_mass(self) -> None:
        # High mass saturates to Z_0 = 9.102
        assert zahid14_mzr_oh12(1e14, redshift=0.0) == pytest.approx(ZAHID14_Z0, abs=1e-6)
        assert zahid14_mzr_oh12(1e100, redshift=0.0) == ZAHID14_Z0

        # Tiny mass: 1 - exp(-r) == r, so OH12 -> Z_0 + gamma * (log10(M) - log10(M0))
        low_mass = 1e-40
        expected_low = ZAHID14_Z0 + ZAHID14_GAMMA * (math.log10(low_mass) - ZAHID14_LOG_M0_Z0)
        val_low = zahid14_mzr_oh12(low_mass, redshift=0.0)
        assert math.isfinite(val_low)
        assert val_low == pytest.approx(expected_low, rel=1e-14)

        # Continuity across ln_ratio = -40 transition
        m_below = 10.0 ** (ZAHID14_LOG_M0_Z0 + (-40.001) / (ZAHID14_GAMMA * math.log(10.0)))
        m_above = 10.0 ** (ZAHID14_LOG_M0_Z0 + (-39.999) / (ZAHID14_GAMMA * math.log(10.0)))
        assert zahid14_mzr_oh12(m_below) < zahid14_mzr_oh12(m_above)
        assert zahid14_mzr_oh12(m_below) == pytest.approx(zahid14_mzr_oh12(m_above), abs=2e-3)

    def test_input_validation(self) -> None:
        with pytest.raises(ValueError, match="non-negative"):
            zahid14_mzr_oh12(1e10, redshift=-0.01)
        with pytest.raises(ValueError, match="non-negative"):
            zahid14_turnover_mass_msun(-1.0)
        for bad in (0.0, -1e9, float("nan"), float("inf"), True, False):
            with pytest.raises(ValueError):
                zahid14_mzr_oh12(bad)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                zahid14_mzr_oh12(1e10, gamma=bad)  # type: ignore[arg-type]
        for bad_z in (float("nan"), float("inf"), True):
            with pytest.raises(ValueError):
                zahid14_mzr_oh12(1e10, redshift=bad_z)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                zahid14_mzr_oh12(1e10, z0=bad_z)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Mannucci et al. (2010) Fundamental Metallicity Relation (FMR)
# ---------------------------------------------------------------------------


class TestMannucci10FMR:
    def test_exact_pivot_and_projection_parameter(self) -> None:
        assert mannucci10_fmr_oh12(1e10, 1.0) == pytest.approx(MANNUCCI10_C0, abs=1e-15)
        assert mannucci10_fmr_oh12(1e10, 1.0) == 8.90

        assert mannucci10_fmr_mu(1e10, 1.0) == pytest.approx(10.0, abs=1e-15)
        assert mannucci10_fmr_mu(1e10, 10.0) == pytest.approx(10.0 - MANNUCCI10_ALPHA_DEFAULT, abs=1e-15)
        assert mannucci10_fmr_mu(1e10, 10.0, alpha=0.0) == pytest.approx(10.0, abs=1e-15)
        assert mannucci10_fmr_mu(1e10, 10.0, alpha=0.66) == pytest.approx(9.34, abs=1e-15)

    def test_sfr_anticorrelation_at_fixed_mass(self) -> None:
        sfrs = [0.1, 0.5, 1.0, 5.0, 10.0, 50.0]
        oh12_vals = [mannucci10_fmr_oh12(1e10, sfr) for sfr in sfrs]
        assert all(a > b for a, b in zip(oh12_vals, oh12_vals[1:]))

    def test_polynomial_terms(self) -> None:
        # m = 0.5, s = 1.0 -> 8.90 + 0.185 - 0.14 - 0.0475 + 0.06 - 0.054 = 8.9035
        expected = 8.90 + 0.37 * 0.5 - 0.14 * 1.0 - 0.19 * 0.25 + 0.12 * 0.5 - 0.054 * 1.0
        assert mannucci10_fmr_oh12(10.0**10.5, 10.0) == pytest.approx(expected, abs=1e-14)

    def test_input_validation(self) -> None:
        for bad in (0.0, -1.0, float("nan"), float("inf"), True, False):
            with pytest.raises(ValueError):
                mannucci10_fmr_mu(bad, 1.0)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                mannucci10_fmr_mu(1e10, bad)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                mannucci10_fmr_oh12(bad, 1.0)  # type: ignore[arg-type]
            with pytest.raises(ValueError):
                mannucci10_fmr_oh12(1e10, bad)  # type: ignore[arg-type]
        for bad_alpha in (float("nan"), float("inf"), True):
            with pytest.raises(ValueError):
                mannucci10_fmr_mu(1e10, 1.0, alpha=bad_alpha)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Frozen dataclasses and high-level evaluators
# ---------------------------------------------------------------------------


class TestDataclassesAndEvaluators:
    def test_evaluate_mannucci10_fmr_frozen(self) -> None:
        proj = evaluate_mannucci10_fmr(1e10, 1.0)
        assert isinstance(proj, FMRProjection)
        assert proj.oh12 == 8.90
        assert proj.mu_alpha == pytest.approx(10.0)
        assert proj.z_solar == pytest.approx(oh12_to_z_solar(8.90))
        with pytest.raises(dataclasses.FrozenInstanceError):
            proj.oh12 = 9.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        "relation",
        ["tremonti04", "andrews_martini13", "zahid14", "mannucci10"],
    )
    def test_evaluate_galaxy_metallicity_all_relations(self, relation: str) -> None:
        res = evaluate_galaxy_metallicity(
            1e10,
            relation=relation,
            redshift=0.5 if relation == "zahid14" else 0.0,
            sfr_msun_yr=2.0 if relation == "mannucci10" else None,
        )
        assert isinstance(res, GalaxyMetallicityResult)
        assert res.relation == relation
        assert res.z_solar == pytest.approx(oh12_to_z_solar(res.oh12))
        if relation == "mannucci10":
            assert res.sfr_msun_yr == 2.0
            assert res.mu_alpha == pytest.approx(mannucci10_fmr_mu(1e10, 2.0))
        else:
            assert res.sfr_msun_yr is None
            assert res.mu_alpha is None

        with pytest.raises(dataclasses.FrozenInstanceError):
            res.oh12 = 8.0  # type: ignore[misc]

    def test_evaluator_and_dataclass_validation(self) -> None:
        with pytest.raises(ValueError, match="relation must be one of"):
            evaluate_galaxy_metallicity(1e10, relation="unknown")
        with pytest.raises(ValueError, match="sfr_msun_yr is required"):
            evaluate_galaxy_metallicity(1e10, relation="mannucci10")
        with pytest.raises(ValueError, match="non-empty string"):
            GalaxyMetallicityResult(relation=" ", m_star_msun=1e10, oh12=8.9, z_solar=1.6)
        with pytest.raises(ValueError):
            FMRProjection(
                m_star_msun=-1.0,
                sfr_msun_yr=1.0,
                alpha=0.32,
                mu_alpha=10.0,
                oh12=8.9,
                z_solar=1.6,
            )
