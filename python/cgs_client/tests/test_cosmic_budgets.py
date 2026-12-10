"""Unit tests for pure-Python cosmic SFRD, SHMR, and CGM baryon/metal-budget utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.cosmic_budgets import (
    DEFAULT_COSMIC_BARYON_FRACTION,
    DEFAULT_OMEGA_B,
    DEFAULT_OMEGA_M,
    MADAU14_A,
    MADAU14_B,
    MADAU14_C,
    MADAU14_D,
    MOSTER13_BETA10,
    MOSTER13_GAMMA10,
    MOSTER13_M10,
    MOSTER13_M11,
    MOSTER13_N10,
    MOSTER13_N11,
    PEEPLES14_EFFECTIVE_YIELD_Z,
    cgm_missing_metal_fraction,
    cosmic_baryon_budget_msun,
    madau_dickinson14_sfrd,
    moster13_baryon_conversion_efficiency,
    moster13_stellar_mass_msun,
    peeples14_metals_produced_msun,
)


class _FakeBool_:
    """Minimal stand-in mimicking numpy.bool_ when numpy is not installed."""


_FakeBool_.__name__ = "bool_"


def test_madau_dickinson14_z0_and_cosmic_noon_peak() -> None:
    # Exact z = 0 value from Madau & Dickinson (2014, Eq. 15).
    expected_z0 = 0.015 / (1.0 + math.pow(1.0 / 2.9, 5.6))
    assert madau_dickinson14_sfrd(0.0) == pytest.approx(expected_z0, rel=1e-15)
    assert madau_dickinson14_sfrd(0) == pytest.approx(expected_z0, rel=1e-15)

    # Analytic peak redshift: d psi / dz = 0 => (1 + z_peak) = C * (B / (D - B))^(1 / D).
    z_peak_analytic = MADAU14_C * math.pow(MADAU14_B / (MADAU14_D - MADAU14_B), 1.0 / MADAU14_D) - 1.0
    assert z_peak_analytic == pytest.approx(1.86318, abs=1e-4)

    psi_peak = madau_dickinson14_sfrd(z_peak_analytic)
    assert 0.130 < psi_peak < 0.135

    # Peak beats neighbors on both sides.
    assert psi_peak > madau_dickinson14_sfrd(z_peak_analytic - 0.01)
    assert psi_peak > madau_dickinson14_sfrd(z_peak_analytic + 0.01)
    assert madau_dickinson14_sfrd(1.86) > madau_dickinson14_sfrd(1.0)
    assert madau_dickinson14_sfrd(1.86) > madau_dickinson14_sfrd(3.0)

    # Strictly rising up to cosmic noon and strictly falling afterward.
    rising_z = (0.0, 0.25, 0.5, 1.0, 1.5, z_peak_analytic)
    rising_vals = [madau_dickinson14_sfrd(z) for z in rising_z]
    for prev, curr in zip(rising_vals, rising_vals[1:]):
        assert curr > prev

    falling_z = (z_peak_analytic, 2.0, 3.0, 5.0, 8.0, 12.0)
    falling_vals = [madau_dickinson14_sfrd(z) for z in falling_z]
    for prev, curr in zip(falling_vals, falling_vals[1:]):
        assert curr < prev


def test_madau_dickinson14_high_z_asymptote_and_overflow_safety() -> None:
    # Continuity across the high-z asymptotic boundary (1 + z = 1e10).
    psi_below = madau_dickinson14_sfrd(1.0e10 - 1.0e4)
    psi_above = madau_dickinson14_sfrd(1.0e10 + 1.0e4)
    assert psi_below == pytest.approx(psi_above, rel=1e-5)

    # Very large redshift must not overflow float64 and must match A * C^D * (1 + z)^(B - D).
    z_huge = 1.0e50
    psi_huge = madau_dickinson14_sfrd(z_huge)
    expected_huge = MADAU14_A * math.pow(MADAU14_C, MADAU14_D) * math.pow(1.0 + z_huge, MADAU14_B - MADAU14_D)
    assert math.isfinite(psi_huge)
    assert psi_huge == pytest.approx(expected_huge, rel=1e-14)


def test_moster13_exact_m1_identity_and_peak_efficiency() -> None:
    # At M_h = M_1(z), (M_h / M_1)^(-beta) + (M_h / M_1)^gamma == 2, so M_* / M_h == N(z).
    for z in (0.0, 0.5, 1.0, 2.0, 4.0):
        z_factor = z / (1.0 + z)
        m1_z = math.pow(10.0, MOSTER13_M10 + MOSTER13_M11 * z_factor)
        n_z = MOSTER13_N10 + MOSTER13_N11 * z_factor
        m_star = moster13_stellar_mass_msun(m1_z, z)
        assert m_star / m1_z == pytest.approx(n_z, rel=1e-14)
        eff = moster13_baryon_conversion_efficiency(m1_z, z)
        assert eff == pytest.approx(n_z / DEFAULT_COSMIC_BARYON_FRACTION, rel=1e-14)

    # Peak baryon conversion efficiency near M_h ~ 1e12 Msun is ~20% (~22% at 1e12, ~24% at peak).
    eff_mw = moster13_baryon_conversion_efficiency(1.0e12, 0.0)
    assert 0.18 < eff_mw < 0.25

    # Exact analytic peak halo mass at z = 0: M_peak = M1 * (beta / gamma)^(1 / (beta + gamma)).
    m1_0 = math.pow(10.0, MOSTER13_M10)
    m_peak_0 = m1_0 * math.pow(MOSTER13_BETA10 / MOSTER13_GAMMA10, 1.0 / (MOSTER13_BETA10 + MOSTER13_GAMMA10))
    eff_peak = moster13_baryon_conversion_efficiency(m_peak_0, 0.0)
    assert eff_peak > moster13_baryon_conversion_efficiency(m_peak_0 * 0.95, 0.0)
    assert eff_peak > moster13_baryon_conversion_efficiency(m_peak_0 * 1.05, 0.0)

    # Efficiency drops sharply in both dwarf (1e10 Msun) and cluster (1e14 Msun) regimes.
    eff_dwarf = moster13_baryon_conversion_efficiency(1.0e10, 0.0)
    eff_cluster = moster13_baryon_conversion_efficiency(1.0e14, 0.0)
    assert eff_dwarf < 0.01
    assert eff_cluster < 0.03
    assert eff_mw > 10.0 * eff_dwarf
    assert eff_mw > 10.0 * eff_cluster


def test_moster13_redshift_evolution_custom_fb_and_extremes() -> None:
    # Exact consistency between stellar mass and baryon conversion efficiency.
    m_h = 1.0e12
    custom_fb = 0.16
    for z in (0.0, 1.0, 2.0, 3.0):
        m_star = moster13_stellar_mass_msun(m_h, z)
        eff = moster13_baryon_conversion_efficiency(m_h, z, f_b=custom_fb)
        assert eff == pytest.approx(m_star / (custom_fb * m_h), rel=1e-15)

    # Higher redshift shifts M_1 upward and lowers peak normalization N(z).
    assert moster13_baryon_conversion_efficiency(1.0e12, 2.0) < moster13_baryon_conversion_efficiency(1.0e12, 0.0)

    # Extreme halo masses do not raise OverflowError and return finite non-negative values.
    assert moster13_stellar_mass_msun(1.0e-250, 0.0) == 0.0
    assert moster13_baryon_conversion_efficiency(1.0e-250, 0.0) == 0.0
    eff_ultra_massive = moster13_baryon_conversion_efficiency(1.0e250, 0.0)
    assert math.isfinite(eff_ultra_massive)
    assert 0.0 <= eff_ultra_massive < 1.0e-100


def test_cosmic_baryon_budget_identities_and_consistency() -> None:
    m_h = 1.0e12
    m_bary = cosmic_baryon_budget_msun(m_h)
    expected = (DEFAULT_OMEGA_B / DEFAULT_OMEGA_M) * m_h
    assert m_bary == pytest.approx(expected, rel=1e-15)

    # Linearity and zero-mass limit.
    assert cosmic_baryon_budget_msun(0.0) == 0.0
    assert cosmic_baryon_budget_msun(2.5 * m_h) == pytest.approx(2.5 * m_bary, rel=1e-15)

    # Custom cosmology including boundary omega_b == omega_m.
    assert cosmic_baryon_budget_msun(m_h, omega_b=0.3, omega_m=0.3) == pytest.approx(m_h, rel=1e-15)

    # Consistency with Moster+13 baryon conversion efficiency when f_b = Omega_b / Omega_m.
    fb_planck = DEFAULT_OMEGA_B / DEFAULT_OMEGA_M
    m_star = moster13_stellar_mass_msun(m_h, 0.0)
    eff = moster13_baryon_conversion_efficiency(m_h, 0.0, f_b=fb_planck)
    assert m_star / m_bary == pytest.approx(eff, rel=1e-15)


def test_peeples14_metal_production_and_cgm_missing_metal_accounting() -> None:
    m_star = 5.0e10
    m_z_prod = peeples14_metals_produced_msun(m_star)
    assert m_z_prod == pytest.approx(PEEPLES14_EFFECTIVE_YIELD_Z * m_star, rel=1e-15)
    assert peeples14_metals_produced_msun(0.0) == 0.0
    assert peeples14_metals_produced_msun(m_star, effective_yield_z=0.02) == pytest.approx(0.02 * m_star, rel=1e-15)

    # Accounting identities:
    # 1) Nothing detected => 100% missing.
    assert cgm_missing_metal_fraction(0.0, 0.0, 0.0, m_z_prod) == 1.0

    # 2) Closed budget => 0% missing.
    assert cgm_missing_metal_fraction(0.2 * m_z_prod, 0.1 * m_z_prod, 0.7 * m_z_prod, m_z_prod) == pytest.approx(
        0.0, abs=1e-15
    )

    # 3) Representative Peeples et al. (2014) L* census (~20% stars, ~5% ISM, ~25% CGM => ~50% missing).
    m_z_stars = 0.20 * m_z_prod
    m_z_ism = 0.05 * m_z_prod
    m_z_cgm = 0.25 * m_z_prod
    f_miss = cgm_missing_metal_fraction(m_z_stars, m_z_ism, m_z_cgm, m_z_prod)
    assert f_miss == pytest.approx(0.50, rel=1e-15)

    # 4) Exact conservation identity and scale invariance.
    accounted_frac = (m_z_stars + m_z_ism + m_z_cgm) / m_z_prod
    assert accounted_frac + f_miss == pytest.approx(1.0, rel=1e-15)
    assert cgm_missing_metal_fraction(
        7.0 * m_z_stars, 7.0 * m_z_ism, 7.0 * m_z_cgm, 7.0 * m_z_prod
    ) == pytest.approx(f_miss, rel=1e-15)

    # 5) Over-budgeted census produces a negative missing fraction without clamping.
    assert cgm_missing_metal_fraction(0.6 * m_z_prod, 0.2 * m_z_prod, 0.4 * m_z_prod, m_z_prod) == pytest.approx(
        -0.2, rel=1e-15
    )


@pytest.mark.parametrize("bad", [True, False, _FakeBool_(), float("nan"), float("inf"), float("-inf"), "1.0", None])
def test_boolean_non_finite_and_type_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        madau_dickinson14_sfrd(bad)

    with pytest.raises(ValueError):
        moster13_stellar_mass_msun(bad, 0.0)
    with pytest.raises(ValueError):
        moster13_stellar_mass_msun(1.0e12, bad)

    with pytest.raises(ValueError):
        moster13_baryon_conversion_efficiency(bad, 0.0)
    with pytest.raises(ValueError):
        moster13_baryon_conversion_efficiency(1.0e12, bad)
    with pytest.raises(ValueError):
        moster13_baryon_conversion_efficiency(1.0e12, 0.0, f_b=bad)

    with pytest.raises(ValueError):
        cosmic_baryon_budget_msun(bad)
    with pytest.raises(ValueError):
        cosmic_baryon_budget_msun(1.0e12, omega_b=bad)
    with pytest.raises(ValueError):
        cosmic_baryon_budget_msun(1.0e12, omega_m=bad)

    with pytest.raises(ValueError):
        peeples14_metals_produced_msun(bad)
    with pytest.raises(ValueError):
        peeples14_metals_produced_msun(1.0e10, effective_yield_z=bad)

    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(bad, 1.0, 1.0, 10.0)
    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(1.0, bad, 1.0, 10.0)
    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(1.0, 1.0, bad, 10.0)
    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(1.0, 1.0, 1.0, bad)


def test_sign_and_physical_domain_guards() -> None:
    with pytest.raises(ValueError):
        madau_dickinson14_sfrd(-0.01)

    with pytest.raises(ValueError):
        moster13_stellar_mass_msun(0.0, 0.0)
    with pytest.raises(ValueError):
        moster13_stellar_mass_msun(-1.0e12, 0.0)
    with pytest.raises(ValueError):
        moster13_stellar_mass_msun(1.0e12, -0.1)

    with pytest.raises(ValueError):
        moster13_baryon_conversion_efficiency(0.0, 0.0)
    with pytest.raises(ValueError):
        moster13_baryon_conversion_efficiency(1.0e12, -0.1)
    with pytest.raises(ValueError):
        moster13_baryon_conversion_efficiency(1.0e12, 0.0, f_b=0.0)
    with pytest.raises(ValueError):
        moster13_baryon_conversion_efficiency(1.0e12, 0.0, f_b=-0.1)
    with pytest.raises(ValueError):
        moster13_baryon_conversion_efficiency(1.0e12, 0.0, f_b=1.01)

    with pytest.raises(ValueError):
        cosmic_baryon_budget_msun(-1.0)
    with pytest.raises(ValueError):
        cosmic_baryon_budget_msun(1.0e12, omega_b=0.0)
    with pytest.raises(ValueError):
        cosmic_baryon_budget_msun(1.0e12, omega_m=0.0)
    with pytest.raises(ValueError):
        cosmic_baryon_budget_msun(1.0e12, omega_b=0.4, omega_m=0.3)

    with pytest.raises(ValueError):
        peeples14_metals_produced_msun(-1.0)
    with pytest.raises(ValueError):
        peeples14_metals_produced_msun(1.0e10, effective_yield_z=0.0)
    with pytest.raises(ValueError):
        peeples14_metals_produced_msun(1.0e10, effective_yield_z=-0.03)

    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(-1.0, 0.0, 0.0, 10.0)
    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(0.0, -1.0, 0.0, 10.0)
    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(0.0, 0.0, -1.0, 10.0)
    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(0.0, 0.0, 0.0, 0.0)
    with pytest.raises(ValueError):
        cgm_missing_metal_fraction(0.0, 0.0, 0.0, -10.0)
