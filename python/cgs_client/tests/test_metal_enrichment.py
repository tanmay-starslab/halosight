"""Tests for cgs_client.metal_enrichment (Jenkins 2009, Peeples+14, [alpha/Fe])."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.metal_enrichment import (
    DEFAULT_ALPHA_FE_CCSN_DEX,
    DEFAULT_ALPHA_FE_SNIA_DEX,
    DEFAULT_DUST_TO_METALS_RATIO,
    DEFAULT_METAL_YIELD_PEEPLES14,
    JENKINS09_ELEMENTS,
    JENKINS09_TABLE4,
    SOLAR_METALLICITY_ASPLUND09,
    Jenkins09DepletionParams,
    MetalBudgetSummary,
    ccsn_fraction_from_alpha_fe,
    dust_corrected_metallicity_dex,
    dust_phase_fraction_from_depletion,
    dust_to_gas_ratio,
    gas_phase_fraction_from_depletion,
    jenkins09_depletion_dex,
    peeples14_metal_budget,
)


# ---------------------------------------------------------------------------
# Jenkins (2009) Table 4 & dust depletion
# ---------------------------------------------------------------------------


def test_jenkins09_table4_is_frozen_and_complete() -> None:
    expected = ("C", "N", "O", "Mg", "Si", "S", "Fe", "Zn", "Ni", "Ti")
    assert JENKINS09_ELEMENTS == expected
    assert len(JENKINS09_TABLE4) == len(expected)
    assert isinstance(JENKINS09_TABLE4, tuple)

    sample = JENKINS09_TABLE4[0]
    assert isinstance(sample, Jenkins09DepletionParams)
    with pytest.raises(dataclasses.FrozenInstanceError):
        sample.a_x = -9.9  # type: ignore[misc]


def test_jenkins09_pivot_values_match_table4_b_x() -> None:
    for row in JENKINS09_TABLE4:
        dep = jenkins09_depletion_dex(row.element, row.z_x)
        assert dep == pytest.approx(row.b_x, rel=0.0, abs=1e-15)


def test_jenkins09_endpoints_f_star_0_and_1() -> None:
    # Jenkins (2009, ApJ, 700, 1299, Table 4) [X/H]_0 and [X/H]_1 benchmarks
    assert jenkins09_depletion_dex("Fe", 0.0) == pytest.approx(-0.951, abs=1e-3)
    assert jenkins09_depletion_dex("Fe", 1.0) == pytest.approx(-2.236, abs=1e-3)
    assert jenkins09_depletion_dex("Ti", 0.0) == pytest.approx(-1.076, abs=1e-3)
    assert jenkins09_depletion_dex("Ti", 1.0) == pytest.approx(-3.124, abs=1e-3)
    assert jenkins09_depletion_dex("Ni", 0.0) == pytest.approx(-0.936, abs=1e-3)
    assert jenkins09_depletion_dex("Ni", 1.0) == pytest.approx(-2.426, abs=1e-3)
    assert jenkins09_depletion_dex("Zn", 0.0) == pytest.approx(0.060, abs=1e-3)
    assert jenkins09_depletion_dex("Zn", 1.0) == pytest.approx(-0.550, abs=1e-3)
    assert jenkins09_depletion_dex("N", 0.0) == pytest.approx(-0.109, abs=1e-12)
    assert jenkins09_depletion_dex("N", 1.0) == pytest.approx(-0.109, abs=1e-12)


def test_refractory_depletes_more_strongly_than_volatile() -> None:
    f_star = 1.0
    dep_ti = jenkins09_depletion_dex("Ti", f_star)
    dep_fe = jenkins09_depletion_dex("Fe", f_star)
    dep_zn = jenkins09_depletion_dex("Zn", f_star)
    dep_o = jenkins09_depletion_dex("O", f_star)
    dep_n = jenkins09_depletion_dex("N", f_star)

    # Refractory Ti & Fe deplete far more strongly (more negative) than Zn, O, N
    assert dep_ti < dep_fe < dep_zn < dep_o < dep_n < 0.0

    # Stronger depletion slope with increasing F_* for Fe/Ti than Zn/O/N
    delta_ti = jenkins09_depletion_dex("Ti", 1.0) - jenkins09_depletion_dex("Ti", 0.0)
    delta_fe = jenkins09_depletion_dex("Fe", 1.0) - jenkins09_depletion_dex("Fe", 0.0)
    delta_zn = jenkins09_depletion_dex("Zn", 1.0) - jenkins09_depletion_dex("Zn", 0.0)
    delta_o = jenkins09_depletion_dex("O", 1.0) - jenkins09_depletion_dex("O", 0.0)
    delta_n = jenkins09_depletion_dex("N", 1.0) - jenkins09_depletion_dex("N", 0.0)
    assert delta_ti < delta_fe < delta_zn < delta_o < delta_n == 0.0


def test_jenkins09_monotonic_non_increasing_with_f_star() -> None:
    for el in JENKINS09_ELEMENTS:
        d0 = jenkins09_depletion_dex(el, 0.0)
        d05 = jenkins09_depletion_dex(el, 0.5)
        d1 = jenkins09_depletion_dex(el, 1.0)
        assert d1 <= d05 <= d0


def test_gas_and_dust_phase_fractions() -> None:
    assert gas_phase_fraction_from_depletion(0.0) == 1.0
    f_dust_zero = dust_phase_fraction_from_depletion(0.0)
    assert f_dust_zero == 0.0
    assert math.copysign(1.0, f_dust_zero) > 0.0  # not -0.0

    assert gas_phase_fraction_from_depletion(-1.0) == pytest.approx(0.1, rel=1e-12)
    assert dust_phase_fraction_from_depletion(-1.0) == pytest.approx(0.9, rel=1e-12)

    assert gas_phase_fraction_from_depletion(-2.0) == pytest.approx(0.01, rel=1e-12)
    assert dust_phase_fraction_from_depletion(-2.0) == pytest.approx(0.99, rel=1e-12)

    # High-precision cancellation-free check near 0 dex
    tiny = -1e-12
    assert dust_phase_fraction_from_depletion(tiny) == pytest.approx(
        -tiny * math.log(10.0), rel=1e-10
    )

    # Conservation across representative depletions
    for dep in (0.0, -0.05, -0.3, -1.0, -2.5, -4.0):
        fg = gas_phase_fraction_from_depletion(dep)
        fd = dust_phase_fraction_from_depletion(dep)
        assert 0.0 < fg <= 1.0
        assert 0.0 <= fd < 1.0
        assert fg + fd == pytest.approx(1.0, abs=1e-15)


def test_dust_corrected_metallicity_dex() -> None:
    # Fe at F_* = 0.5 has depletion -1.513 - 1.285 * (0.5 - 0.437) = -1.593955 dex
    obs_fe_h = -2.0
    tot_fe_h = dust_corrected_metallicity_dex(obs_fe_h, "Fe", 0.5)
    assert tot_fe_h > obs_fe_h
    assert tot_fe_h == pytest.approx(obs_fe_h - jenkins09_depletion_dex("Fe", 0.5), abs=1e-15)

    # Round-trip recovery of true metallicity across all elements
    true_z = -0.35
    for el in JENKINS09_ELEMENTS:
        obs = true_z + jenkins09_depletion_dex(el, 0.7)
        assert dust_corrected_metallicity_dex(obs, el, 0.7) == pytest.approx(true_z, abs=1e-14)


# ---------------------------------------------------------------------------
# Peeples et al. (2014) galaxy + CGM metal budget
# ---------------------------------------------------------------------------


def test_peeples14_metal_budget_lstar_galaxy() -> None:
    m_star = 3.0e10  # ~L* star-forming galaxy
    mz_stars = 1.2e8
    mz_ism = 5.0e7
    mz_dust = 2.8e7
    mz_cgm = 2.7e8

    summary = peeples14_metal_budget(
        m_star_msun=m_star,
        m_z_stars_msun=mz_stars,
        m_z_ism_msun=mz_ism,
        m_z_dust_msun=mz_dust,
        m_z_cgm_msun=mz_cgm,
    )
    assert isinstance(summary, MetalBudgetSummary)
    assert summary.yield_y == DEFAULT_METAL_YIELD_PEEPLES14
    expected_prod = 0.030 * m_star  # 9.0e8 Msun
    expected_gal = mz_stars + mz_ism + mz_dust  # 1.98e8 Msun
    expected_missing = expected_prod - expected_gal - mz_cgm  # 4.32e8 Msun

    assert summary.m_z_produced_msun == pytest.approx(expected_prod, rel=1e-15)
    assert summary.m_z_galaxy_msun == pytest.approx(expected_gal, rel=1e-15)
    assert summary.m_z_cgm_msun == pytest.approx(mz_cgm, rel=1e-15)
    assert summary.m_z_missing_msun == pytest.approx(expected_missing, rel=1e-15)

    assert summary.f_galaxy == pytest.approx(0.22, rel=1e-12)
    assert summary.f_cgm == pytest.approx(0.30, rel=1e-12)
    assert summary.f_missing == pytest.approx(0.48, rel=1e-12)
    assert summary.f_galaxy + summary.f_cgm + summary.f_missing == pytest.approx(1.0, abs=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.f_missing = 0.0  # type: ignore[misc]


def test_peeples14_metal_budget_edge_cases() -> None:
    # Zero retained/CGM metals -> 100% missing
    empty = peeples14_metal_budget(1.0e10, 0.0, 0.0, 0.0, 0.0, yield_y=0.025)
    assert empty.m_z_produced_msun == pytest.approx(2.5e8)
    assert empty.f_galaxy == 0.0
    assert empty.f_cgm == 0.0
    assert empty.f_missing == 1.0

    # Observed metals exceeding fiducial yield -> negative f_missing, still sums to 1
    over = peeples14_metal_budget(1.0e10, 2.0e8, 1.0e8, 0.5e8, 1.0e8, yield_y=0.030)
    assert over.f_missing == pytest.approx(-0.5, rel=1e-12)
    assert over.f_galaxy + over.f_cgm + over.f_missing == pytest.approx(1.0, abs=1e-15)


# ---------------------------------------------------------------------------
# Dust-to-gas ratio
# ---------------------------------------------------------------------------


def test_dust_to_gas_ratio_solar_and_scaling() -> None:
    dtg_solar = dust_to_gas_ratio(SOLAR_METALLICITY_ASPLUND09)
    assert dtg_solar == pytest.approx(0.00603, rel=1e-12)
    assert abs(dtg_solar - 0.006) < 1e-4

    assert dust_to_gas_ratio(0.0) == 0.0
    assert dust_to_gas_ratio(SOLAR_METALLICITY_ASPLUND09, 0.0) == 0.0
    assert dust_to_gas_ratio(1.0, 1.0) == 1.0
    assert dust_to_gas_ratio(0.02, DEFAULT_DUST_TO_METALS_RATIO) == pytest.approx(0.009)


# ---------------------------------------------------------------------------
# [alpha/Fe] two-component supernova mixing
# ---------------------------------------------------------------------------


def test_ccsn_fraction_endpoints_and_intermediate() -> None:
    assert ccsn_fraction_from_alpha_fe(DEFAULT_ALPHA_FE_CCSN_DEX) == 1.0
    assert ccsn_fraction_from_alpha_fe(DEFAULT_ALPHA_FE_SNIA_DEX) == 0.0

    # Analytic check at solar [alpha/Fe] = 0.0
    expected_solar = (1.0 - 10.0 ** (-0.30)) / (10.0**0.45 - 10.0 ** (-0.30))
    assert ccsn_fraction_from_alpha_fe(0.0) == pytest.approx(expected_solar, rel=1e-12)


def test_ccsn_fraction_round_trip_and_monotonicity() -> None:
    cc = 0.45
    ia = -0.30
    prev = -1.0
    for f_true in (0.05, 0.2, 0.5, 0.8, 0.95):
        ratio = f_true * (10.0**cc) + (1.0 - f_true) * (10.0**ia)
        afe = math.log10(ratio)
        f_rec = ccsn_fraction_from_alpha_fe(afe, alpha_fe_ccsn_dex=cc, alpha_fe_snia_dex=ia)
        assert f_rec == pytest.approx(f_true, abs=1e-12)
        assert f_rec > prev
        prev = f_rec


def test_ccsn_fraction_large_dex_overflow_safe() -> None:
    # Shifted exponent formulation stays finite even at huge dex values
    f_cc = ccsn_fraction_from_alpha_fe(499.5, alpha_fe_ccsn_dex=500.0, alpha_fe_snia_dex=499.0)
    expected = (10.0 ** (-0.5) - 10.0 ** (-1.0)) / (1.0 - 10.0 ** (-1.0))
    assert f_cc == pytest.approx(expected, rel=1e-12)


# ---------------------------------------------------------------------------
# Strict input validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_element", ["He", "fe", "FE", "", " Fe", 123, None, True])
def test_invalid_element_rejected(bad_element: object) -> None:
    with pytest.raises(ValueError):
        jenkins09_depletion_dex(bad_element, 0.5)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dust_corrected_metallicity_dex(-1.0, bad_element, 0.5)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_num", [True, False, math.nan, math.inf, -math.inf, "0.5", None])
def test_non_finite_and_bool_rejected(bad_num: object) -> None:
    with pytest.raises(ValueError):
        jenkins09_depletion_dex("Fe", bad_num)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gas_phase_fraction_from_depletion(bad_num)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dust_phase_fraction_from_depletion(bad_num)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dust_corrected_metallicity_dex(bad_num, "Fe", 0.5)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dust_to_gas_ratio(bad_num)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dust_to_gas_ratio(0.0134, bad_num)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        ccsn_fraction_from_alpha_fe(bad_num)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        peeples14_metal_budget(bad_num, 1.0, 1.0, 1.0, 1.0)  # type: ignore[arg-type]


def test_domain_validation_errors() -> None:
    # Positive depletion rejected for phase fractions
    with pytest.raises(ValueError, match="<= 0.0"):
        gas_phase_fraction_from_depletion(0.05)
    with pytest.raises(ValueError, match="<= 0.0"):
        dust_phase_fraction_from_depletion(1e-9)

    # Peeples+14 masses and yield
    with pytest.raises(ValueError, match="strictly positive"):
        peeples14_metal_budget(0.0, 0.0, 0.0, 0.0, 0.0)
    with pytest.raises(ValueError, match="strictly positive"):
        peeples14_metal_budget(-1.0e10, 0.0, 0.0, 0.0, 0.0)
    with pytest.raises(ValueError, match="strictly positive"):
        peeples14_metal_budget(1.0e10, 0.0, 0.0, 0.0, 0.0, yield_y=0.0)
    with pytest.raises(ValueError, match="non-negative"):
        peeples14_metal_budget(1.0e10, -1.0, 0.0, 0.0, 0.0)
    with pytest.raises(ValueError, match="non-negative"):
        peeples14_metal_budget(1.0e10, 0.0, -1.0, 0.0, 0.0)
    with pytest.raises(ValueError, match="non-negative"):
        peeples14_metal_budget(1.0e10, 0.0, 0.0, -1.0, 0.0)
    with pytest.raises(ValueError, match="non-negative"):
        peeples14_metal_budget(1.0e10, 0.0, 0.0, 0.0, -1.0)

    # Dust-to-gas unit-interval bounds
    with pytest.raises(ValueError, match=r"\[0, 1\]"):
        dust_to_gas_ratio(-0.01)
    with pytest.raises(ValueError, match=r"\[0, 1\]"):
        dust_to_gas_ratio(1.01)
    with pytest.raises(ValueError, match=r"\[0, 1\]"):
        dust_to_gas_ratio(0.0134, -0.1)
    with pytest.raises(ValueError, match=r"\[0, 1\]"):
        dust_to_gas_ratio(0.0134, 1.1)

    # [alpha/Fe] mixing bounds and end-member ordering
    with pytest.raises(ValueError, match="strictly greater"):
        ccsn_fraction_from_alpha_fe(0.0, alpha_fe_ccsn_dex=-0.30, alpha_fe_snia_dex=-0.30)
    with pytest.raises(ValueError, match="strictly greater"):
        ccsn_fraction_from_alpha_fe(0.0, alpha_fe_ccsn_dex=-0.40, alpha_fe_snia_dex=-0.30)
    with pytest.raises(ValueError, match="must lie within"):
        ccsn_fraction_from_alpha_fe(0.50)
    with pytest.raises(ValueError, match="must lie within"):
        ccsn_fraction_from_alpha_fe(-0.35)
