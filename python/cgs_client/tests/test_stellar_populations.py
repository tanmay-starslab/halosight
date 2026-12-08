"""Tests for cgs_client.stellar_populations."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.stellar_populations import (
    CHABRIER03_BREAK_MSUN,
    CHABRIER03_MC_MSUN,
    KROUPA01_ALPHA0,
    KROUPA01_ALPHA1,
    KROUPA01_ALPHA2,
    KROUPA01_BREAK1_MSUN,
    KROUPA01_BREAK2_MSUN,
    MS_LIFETIME_SOLAR_GYR,
    SALPETER_ALPHA,
    SUPPORTED_CONVERSION_QUANTITIES,
    SUPPORTED_IMFS,
    IMFParameters,
    SSPSummary,
    ccsn_yield_per_msun,
    imf_conversion_factor,
    imf_dn_dm,
    imf_mass_fraction,
    imf_mean_mass_msun,
    imf_parameters,
    main_sequence_lifetime_gyr,
    ssp_summary,
    turnoff_mass_msun,
)


def _salpeter_moment_exact(a: float, b: float, power: int) -> float:
    """Exact closed-form integral of m^power * m^(-2.35) dm over [a, b]."""
    exp = power + 1.0 - SALPETER_ALPHA
    return (math.pow(b, exp) - math.pow(a, exp)) / exp


def _kroupa_moment_exact(a: float, b: float, power: int) -> float:
    """Exact closed-form piecewise integral of m^power * xi_Kroupa(m) dm over [a, b]."""
    at_b2 = math.pow(KROUPA01_BREAK2_MSUN, -KROUPA01_ALPHA2)
    at_b1 = at_b2 * math.pow(KROUPA01_BREAK1_MSUN / KROUPA01_BREAK2_MSUN, -KROUPA01_ALPHA1)

    segments = [
        (0.0, KROUPA01_BREAK1_MSUN, at_b1 * math.pow(KROUPA01_BREAK1_MSUN, KROUPA01_ALPHA0), KROUPA01_ALPHA0),
        (KROUPA01_BREAK1_MSUN, KROUPA01_BREAK2_MSUN, at_b2 * math.pow(KROUPA01_BREAK2_MSUN, KROUPA01_ALPHA1), KROUPA01_ALPHA1),
        (KROUPA01_BREAK2_MSUN, math.inf, 1.0, KROUPA01_ALPHA2),
    ]
    total = 0.0
    for seg_lo, seg_hi, coeff, alpha in segments:
        lo = max(a, seg_lo)
        hi = min(b, seg_hi)
        if lo < hi:
            exp = power + 1.0 - alpha
            total += coeff * (math.pow(hi, exp) - math.pow(lo, exp)) / exp
    return total


class TestImfDnDm:
    @pytest.mark.parametrize("imf", SUPPORTED_IMFS)
    def test_anchored_to_unity_at_one_msun(self, imf: str) -> None:
        assert math.isclose(imf_dn_dm(1.0, imf=imf), 1.0, rel_tol=1e-15)

    def test_case_and_whitespace_insensitive_imf(self) -> None:
        assert imf_dn_dm(2.0, " KROUPA ") == imf_dn_dm(2.0, "kroupa")
        assert imf_dn_dm(2.0, "Salpeter") == imf_dn_dm(2.0, "salpeter")
        assert imf_dn_dm(2.0, "CHABRIER") == imf_dn_dm(2.0, "chabrier")

    def test_salpeter_exact_power_law(self) -> None:
        for mass in (0.1, 0.5, 1.0, 5.0, 50.0):
            expected = math.pow(mass, -SALPETER_ALPHA)
            assert math.isclose(imf_dn_dm(mass, "salpeter"), expected, rel_tol=1e-15)

    def test_kroupa_continuity_and_slopes(self) -> None:
        eps = 1e-9
        for brk in (KROUPA01_BREAK1_MSUN, KROUPA01_BREAK2_MSUN):
            left = imf_dn_dm(brk * (1.0 - eps), "kroupa")
            mid = imf_dn_dm(brk, "kroupa")
            right = imf_dn_dm(brk * (1.0 + eps), "kroupa")
            assert math.isclose(left, mid, rel_tol=1e-7)
            assert math.isclose(right, mid, rel_tol=1e-7)

        # Verify local power-law slopes in each of the 3 regimes.
        slope0 = -math.log(imf_dn_dm(0.06, "kroupa") / imf_dn_dm(0.02, "kroupa")) / math.log(0.06 / 0.02)
        slope1 = -math.log(imf_dn_dm(0.4, "kroupa") / imf_dn_dm(0.1, "kroupa")) / math.log(0.4 / 0.1)
        slope2 = -math.log(imf_dn_dm(10.0, "kroupa") / imf_dn_dm(1.0, "kroupa")) / math.log(10.0 / 1.0)
        assert math.isclose(slope0, KROUPA01_ALPHA0, rel_tol=1e-14)
        assert math.isclose(slope1, KROUPA01_ALPHA1, rel_tol=1e-14)
        assert math.isclose(slope2, KROUPA01_ALPHA2, rel_tol=1e-14)

    def test_chabrier_continuity_peak_and_high_mass_slope(self) -> None:
        eps = 1e-9
        left = imf_dn_dm(CHABRIER03_BREAK_MSUN * (1.0 - eps), "chabrier")
        mid = imf_dn_dm(CHABRIER03_BREAK_MSUN, "chabrier")
        right = imf_dn_dm(CHABRIER03_BREAK_MSUN * (1.0 + eps), "chabrier")
        assert math.isclose(left, mid, rel_tol=1e-7)
        assert math.isclose(right, mid, rel_tol=1e-7)

        # dN/dlog10(m) ~ m * xi(m) peaks at m_c = 0.079 Msun.
        peak_val = CHABRIER03_MC_MSUN * imf_dn_dm(CHABRIER03_MC_MSUN, "chabrier")
        lower_val = 0.05 * imf_dn_dm(0.05, "chabrier")
        upper_val = 0.15 * imf_dn_dm(0.15, "chabrier")
        assert peak_val > lower_val
        assert peak_val > upper_val

        # High-mass tail matches m^-2.3.
        slope_hi = -math.log(imf_dn_dm(20.0, "chabrier") / imf_dn_dm(2.0, "chabrier")) / math.log(10.0)
        assert math.isclose(slope_hi, 2.3, rel_tol=1e-14)


class TestImfMassFractionAndMoments:
    @pytest.mark.parametrize("imf", SUPPORTED_IMFS)
    def test_full_range_is_exact_one(self, imf: str) -> None:
        assert imf_mass_fraction(0.1, 100.0, imf=imf, m_min=0.1, m_max=100.0) == 1.0
        assert imf_mass_fraction(0.05, 50.0, imf=imf, m_min=0.05, m_max=50.0) == 1.0

    @pytest.mark.parametrize("imf", SUPPORTED_IMFS)
    def test_zero_width_interval_is_zero(self, imf: str) -> None:
        assert imf_mass_fraction(1.0, 1.0, imf=imf, m_min=0.1, m_max=100.0) == 0.0

    def test_salpeter_mass_fraction_matches_analytical(self) -> None:
        denom = _salpeter_moment_exact(0.1, 100.0, power=1)
        for lo, hi in ((0.1, 1.0), (1.0, 8.0), (8.0, 50.0), (0.3, 30.0)):
            expected = _salpeter_moment_exact(lo, hi, power=1) / denom
            got = imf_mass_fraction(lo, hi, imf="salpeter", m_min=0.1, m_max=100.0)
            assert math.isclose(got, expected, rel_tol=1e-14)

    def test_kroupa_mass_fraction_matches_analytical(self) -> None:
        denom = _kroupa_moment_exact(0.01, 100.0, power=1)
        for lo, hi in ((0.01, 0.08), (0.05, 0.5), (0.1, 10.0), (8.0, 50.0)):
            expected = _kroupa_moment_exact(lo, hi, power=1) / denom
            got = imf_mass_fraction(lo, hi, imf="kroupa", m_min=0.01, m_max=100.0)
            assert math.isclose(got, expected, rel_tol=1e-14)

    @pytest.mark.parametrize("imf", SUPPORTED_IMFS)
    def test_mass_fraction_additivity(self, imf: str) -> None:
        for split in (0.3, 0.5, 1.0, 8.0):
            f1 = imf_mass_fraction(0.1, split, imf=imf)
            f2 = imf_mass_fraction(split, 100.0, imf=imf)
            assert math.isclose(f1 + f2, 1.0, rel_tol=1e-14)

    def test_mean_mass_matches_analytical_and_literature(self) -> None:
        salp_exact = _salpeter_moment_exact(0.1, 100.0, 1) / _salpeter_moment_exact(0.1, 100.0, 0)
        kroupa_exact = _kroupa_moment_exact(0.1, 100.0, 1) / _kroupa_moment_exact(0.1, 100.0, 0)

        m_salp = imf_mean_mass_msun(imf="salpeter")
        m_kroupa = imf_mean_mass_msun(imf="kroupa")
        m_chabrier = imf_mean_mass_msun(imf="chabrier")

        assert math.isclose(m_salp, salp_exact, rel_tol=1e-14)
        assert math.isclose(m_kroupa, kroupa_exact, rel_tol=1e-14)
        assert 0.30 < m_salp < 0.40
        assert 0.55 < m_kroupa < 0.70
        assert 0.60 < m_chabrier < 0.75
        assert m_salp < m_kroupa < m_chabrier

    def test_ccsn_yield_literature_ranges_and_salpeter_exact(self) -> None:
        eta_kroupa = ccsn_yield_per_msun(imf="kroupa")
        eta_chabrier = ccsn_yield_per_msun(imf="chabrier")
        eta_salpeter = ccsn_yield_per_msun(imf="salpeter")

        assert 0.010 <= eta_kroupa <= 0.012
        assert 0.010 <= eta_chabrier <= 0.012
        assert 0.006 <= eta_salpeter <= 0.0075

        salp_exact = _salpeter_moment_exact(8.0, 50.0, 0) / _salpeter_moment_exact(0.1, 100.0, 1)
        assert math.isclose(eta_salpeter, salp_exact, rel_tol=1e-14)

        # Wider CCSN progenitor range increases yield.
        assert ccsn_yield_per_msun(imf="kroupa", m_sn_min=8.0, m_sn_max=100.0) > eta_kroupa
        assert ccsn_yield_per_msun(imf="kroupa", m_sn_min=10.0, m_sn_max=50.0) < eta_kroupa


class TestMainSequenceLifetimeAndTurnoff:
    def test_solar_calibration_exact(self) -> None:
        assert main_sequence_lifetime_gyr(1.0) == MS_LIFETIME_SOLAR_GYR
        assert turnoff_mass_msun(MS_LIFETIME_SOLAR_GYR) == 1.0

    def test_continuity_across_regimes(self) -> None:
        eps = 1e-9
        for brk in (0.43, 2.0, 20.0):
            left = main_sequence_lifetime_gyr(brk * (1.0 - eps))
            mid = main_sequence_lifetime_gyr(brk)
            right = main_sequence_lifetime_gyr(brk * (1.0 + eps))
            assert math.isclose(left, mid, rel_tol=1e-7)
            assert math.isclose(right, mid, rel_tol=1e-7)

    def test_strictly_monotonic(self) -> None:
        masses = [0.08, 0.2, 0.43, 0.8, 1.0, 1.5, 2.0, 5.0, 8.0, 20.0, 50.0, 100.0]
        lifetimes = [main_sequence_lifetime_gyr(m) for m in masses]
        assert all(lifetimes[i] > lifetimes[i + 1] for i in range(len(lifetimes) - 1))

        ages = [0.002, 0.005, 0.01, 0.05, 0.5, 2.0, 10.0, 50.0, 500.0]
        turnoffs = [turnoff_mass_msun(t) for t in ages]
        assert all(turnoffs[i] > turnoffs[i + 1] for i in range(len(turnoffs) - 1))

    @pytest.mark.parametrize(
        "mass",
        [0.08, 0.25, 0.43, 0.7, 1.0, 1.8, 2.0, 6.0, 15.0, 20.0, 45.0, 120.0],
    )
    def test_exact_roundtrip_mass_to_age_to_mass(self, mass: float) -> None:
        tau = main_sequence_lifetime_gyr(mass)
        recovered = turnoff_mass_msun(tau)
        assert math.isclose(recovered, mass, rel_tol=1e-14)

    @pytest.mark.parametrize(
        "age",
        [0.003, 0.008, 0.02, 0.2, 1.0, 5.0, 10.0, 13.8, 100.0, 1000.0],
    )
    def test_exact_roundtrip_age_to_mass_to_age(self, age: float) -> None:
        m_to = turnoff_mass_msun(age)
        recovered = main_sequence_lifetime_gyr(m_to)
        assert math.isclose(recovered, age, rel_tol=1e-14)

    def test_physical_timescale_bounds(self) -> None:
        # Low-mass M dwarf outlives Hubble time; 100 Msun O star lives only a few Myr.
        assert main_sequence_lifetime_gyr(0.1) > 100.0
        assert 0.001 < main_sequence_lifetime_gyr(100.0) < 0.01


class TestImfConversionFactor:
    @pytest.mark.parametrize("quantity", SUPPORTED_CONVERSION_QUANTITIES)
    @pytest.mark.parametrize("imf", SUPPORTED_IMFS)
    def test_identity_is_exact_one(self, imf: str, quantity: str) -> None:
        assert imf_conversion_factor(imf, imf, quantity=quantity) == 1.0

    @pytest.mark.parametrize("quantity", SUPPORTED_CONVERSION_QUANTITIES)
    def test_reciprocity_and_transitivity(self, quantity: str) -> None:
        for a in SUPPORTED_IMFS:
            for b in SUPPORTED_IMFS:
                prod = imf_conversion_factor(a, b, quantity=quantity) * imf_conversion_factor(
                    b, a, quantity=quantity
                )
                assert math.isclose(prod, 1.0, rel_tol=1e-15)
                for c in SUPPORTED_IMFS:
                    lhs = imf_conversion_factor(a, b, quantity=quantity) * imf_conversion_factor(
                        b, c, quantity=quantity
                    )
                    rhs = imf_conversion_factor(a, c, quantity=quantity)
                    assert math.isclose(lhs, rhs, rel_tol=1e-15)

    def test_madau_dickinson_2014_canonical_values(self) -> None:
        assert imf_conversion_factor("salpeter", "chabrier", "sfr") == pytest.approx(0.63)
        assert imf_conversion_factor("salpeter", "kroupa", "sfr") == pytest.approx(0.67)
        assert imf_conversion_factor("salpeter", "chabrier", "mass") == pytest.approx(0.61)
        assert imf_conversion_factor("salpeter", "kroupa", "mass") == pytest.approx(0.66)


class TestDataclassesAndSummaries:
    def test_imf_parameters_frozen_and_consistent(self) -> None:
        params = imf_parameters(imf="Chabrier", m_min=0.1, m_max=100.0)
        assert isinstance(params, IMFParameters)
        assert params.name == "chabrier"
        assert params.mean_mass_msun == imf_mean_mass_msun(imf="chabrier")
        assert params.ccsn_yield_per_msun == ccsn_yield_per_msun(imf="chabrier")
        assert params.massive_star_mass_fraction == imf_mass_fraction(8.0, 50.0, imf="chabrier")

        with pytest.raises(FrozenInstanceError):
            params.name = "kroupa"  # type: ignore[misc]

    def test_ssp_summary_age_regimes_and_frozen(self) -> None:
        young = ssp_summary(1e-4, imf="kroupa")
        mid_ccsn = ssp_summary(main_sequence_lifetime_gyr(20.0), imf="kroupa")
        mid = ssp_summary(1.0, imf="kroupa")
        old = ssp_summary(10.0, imf="kroupa")
        ancient = ssp_summary(1e5, imf="kroupa")
        full_ccsn = ccsn_yield_per_msun(imf="kroupa")

        assert isinstance(mid, SSPSummary)
        assert young.living_mass_fraction == 1.0
        assert young.ccsn_yield_per_msun == 0.0
        assert 0.0 < mid_ccsn.ccsn_yield_per_msun < full_ccsn
        assert math.isclose(
            mid_ccsn.ccsn_yield_per_msun,
            ccsn_yield_per_msun(imf="kroupa", m_sn_min=20.0, m_sn_max=50.0),
            rel_tol=1e-13,
        )
        assert mid.ccsn_yield_per_msun == full_ccsn
        assert old.ccsn_yield_per_msun == full_ccsn
        assert ancient.ccsn_yield_per_msun == full_ccsn
        assert 0.0 < old.living_mass_fraction < mid.living_mass_fraction < 1.0
        assert ancient.living_mass_fraction == 0.0
        assert math.isclose(old.turnoff_mass_msun, 1.0, rel_tol=1e-15)

        with pytest.raises(FrozenInstanceError):
            mid.age_gyr = 2.0  # type: ignore[misc]


class TestInputValidation:
    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.0", None])
    def test_rejects_invalid_masses_and_ages(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            imf_dn_dm(bad)
        with pytest.raises(ValueError):
            main_sequence_lifetime_gyr(bad)
        with pytest.raises(ValueError):
            turnoff_mass_msun(bad)
        with pytest.raises(ValueError):
            imf_mean_mass_msun(m_min=bad)
        with pytest.raises(ValueError):
            imf_mean_mass_msun(m_max=bad)

    @pytest.mark.parametrize("bad_imf", ["", "scalo", "baldry", 123, None, True])
    def test_rejects_invalid_imf_name(self, bad_imf: Any) -> None:
        with pytest.raises(ValueError):
            imf_dn_dm(1.0, imf=bad_imf)
        with pytest.raises(ValueError):
            imf_conversion_factor(bad_imf, "kroupa")
        with pytest.raises(ValueError):
            imf_conversion_factor("kroupa", bad_imf)

    @pytest.mark.parametrize("bad_qty", ["", "luminosity", "uv", 42, None, False])
    def test_rejects_invalid_conversion_quantity(self, bad_qty: Any) -> None:
        with pytest.raises(ValueError):
            imf_conversion_factor("salpeter", "kroupa", quantity=bad_qty)

    def test_rejects_invalid_mass_bounds(self) -> None:
        with pytest.raises(ValueError):
            imf_mean_mass_msun(m_min=10.0, m_max=10.0)
        with pytest.raises(ValueError):
            imf_mean_mass_msun(m_min=10.0, m_max=1.0)
        with pytest.raises(ValueError):
            imf_mass_fraction(5.0, 2.0)
        with pytest.raises(ValueError):
            imf_mass_fraction(0.05, 10.0, m_min=0.1, m_max=100.0)
        with pytest.raises(ValueError):
            imf_mass_fraction(1.0, 150.0, m_min=0.1, m_max=100.0)
        with pytest.raises(ValueError):
            ccsn_yield_per_msun(m_sn_min=50.0, m_sn_max=50.0)
        with pytest.raises(ValueError):
            ccsn_yield_per_msun(m_sn_min=50.0, m_sn_max=8.0)
        with pytest.raises(ValueError):
            ccsn_yield_per_msun(m_sn_min=8.0, m_sn_max=120.0, m_min=0.1, m_max=100.0)
        with pytest.raises(ValueError):
            ccsn_yield_per_msun(m_sn_min=0.05, m_sn_max=50.0, m_min=0.1, m_max=100.0)
