"""Unit tests for cgs_client.stellar_mass_halo_mass."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.stellar_mass_halo_mass import (
    DEFAULT_COSMIC_BARYON_FRACTION,
    Behroozi13Params,
    Moster13Params,
    baryon_conversion_efficiency,
    behroozi13_params,
    behroozi13_shmr_ratio,
    behroozi13_stellar_mass_msun,
    moster13_halo_mass_from_stellar_mass_msun,
    moster13_params,
    moster13_peak_efficiency_halo_mass_msun,
    moster13_shmr_ratio,
    moster13_stellar_mass_msun,
)


class TestMoster13Params:
    def test_exact_z0_values(self) -> None:
        p = moster13_params(0.0)
        assert isinstance(p, Moster13Params)
        assert p.redshift == 0.0
        assert p.log10_m1_msun == pytest.approx(11.590, rel=1e-12)
        assert p.m1_msun == pytest.approx(10.0**11.590, rel=1e-12)
        assert p.n_norm == pytest.approx(0.0351, rel=1e-12)
        assert p.beta == pytest.approx(1.376, rel=1e-12)
        assert p.gamma == pytest.approx(0.608, rel=1e-12)

    def test_default_redshift_is_zero(self) -> None:
        assert moster13_params() == moster13_params(0.0)

    @pytest.mark.parametrize("z", [0.5, 1.0, 2.0, 4.0])
    def test_redshift_evolution_exact(self, z: float) -> None:
        x = z / (1.0 + z)
        p = moster13_params(z)
        assert p.redshift == pytest.approx(z)
        assert p.log10_m1_msun == pytest.approx(11.590 + 1.195 * x, rel=1e-12)
        assert p.m1_msun == pytest.approx(10.0 ** (11.590 + 1.195 * x), rel=1e-12)
        assert p.n_norm == pytest.approx(0.0351 - 0.0247 * x, rel=1e-12)
        assert p.beta == pytest.approx(1.376 - 0.826 * x, rel=1e-12)
        assert p.gamma == pytest.approx(0.608 + 0.329 * x, rel=1e-12)
        # Strict monotonicity condition 1 - gamma(z) > 0 holds everywhere
        assert p.gamma < 0.88
        assert 1.0 - p.gamma > 0.0
        assert p.n_norm > 0.0
        assert p.beta > 0.0

    def test_frozen_dataclass(self) -> None:
        p = moster13_params(0.0)
        with pytest.raises(dataclasses.FrozenInstanceError):
            p.beta = 2.0  # type: ignore[misc]

    def test_high_redshift_asymptote_well_behaved(self) -> None:
        p = moster13_params(1e6)
        assert p.n_norm > 0.01
        assert p.beta > 0.54
        assert p.gamma < 0.94
        assert 1.0 - p.gamma > 0.06


class TestMoster13SHMR:
    @pytest.mark.parametrize("z", [0.0, 1.0, 2.0, 4.0])
    def test_exact_value_at_characteristic_mass_m1(self, z: float) -> None:
        p = moster13_params(z)
        # At M_h = M_1, (M_h/M_1)^(-beta) + (M_h/M_1)^gamma = 2 => ratio = N(z)
        ratio = moster13_shmr_ratio(p.m1_msun, z)
        assert ratio == pytest.approx(p.n_norm, rel=1e-12)

    def test_z0_lstar_halo_ratio_and_peak(self) -> None:
        # Near L* halos (10^11.9 - 10^12.0 Msun), M*/M_h ~ 0.034 - 0.037
        r_119 = moster13_shmr_ratio(10.0**11.9, 0.0)
        r_120 = moster13_shmr_ratio(1e12, 0.0)
        assert 0.032 < r_120 < 0.036
        assert 0.035 < r_119 < 0.038

    def test_asymptotic_power_law_slopes(self) -> None:
        p = moster13_params(0.0)
        # Low-mass slope: d ln(M*/M_h) / d ln(M_h) -> +beta
        m_lo1 = 1e7
        m_lo2 = 1e8
        slope_lo = math.log(
            moster13_shmr_ratio(m_lo2, 0.0) / moster13_shmr_ratio(m_lo1, 0.0)
        ) / math.log(m_lo2 / m_lo1)
        assert slope_lo == pytest.approx(p.beta, rel=1e-4)

        # High-mass slope: d ln(M*/M_h) / d ln(M_h) -> -gamma
        m_hi1 = 1e16
        m_hi2 = 1e17
        slope_hi = math.log(
            moster13_shmr_ratio(m_hi2, 0.0) / moster13_shmr_ratio(m_hi1, 0.0)
        ) / math.log(m_hi2 / m_hi1)
        assert slope_hi == pytest.approx(-p.gamma, rel=1e-4)

    def test_extreme_halo_masses_no_overflow(self) -> None:
        for mh in [1e-100, 1e-10, 1.0, 1e50, 1e250]:
            ratio = moster13_shmr_ratio(mh, 0.0)
            assert math.isfinite(ratio)
            assert ratio >= 0.0

    def test_stellar_mass_equals_mh_times_ratio(self) -> None:
        for z in [0.0, 1.0, 3.0]:
            for log10_mh in [9.0, 11.0, 12.0, 13.5, 15.0]:
                mh = 10.0**log10_mh
                mstar = moster13_stellar_mass_msun(mh, z)
                expected = mh * moster13_shmr_ratio(mh, z)
                assert mstar == pytest.approx(expected, rel=1e-12)

    @pytest.mark.parametrize("z", [0.0, 0.5, 1.0, 2.0, 4.0])
    def test_stellar_mass_strictly_monotonic_in_halo_mass(self, z: float) -> None:
        log10_masses = [8.0 + 0.25 * i for i in range(33)]  # 10^8 to 10^16 Msun
        mstars = [moster13_stellar_mass_msun(10.0**lm, z) for lm in log10_masses]
        for a, b in zip(mstars, mstars[1:]):
            assert b > a

    @pytest.mark.parametrize("z", [0.0, 2.0, 4.0])
    def test_stellar_mass_log_derivative_matches_asymptotes(self, z: float) -> None:
        p = moster13_params(z)
        eps = 1e-4
        # High-mass d ln M* / d ln M_h -> 1 - gamma(z) > 0
        m_hi = 1e20
        deriv_hi = (
            math.log(moster13_stellar_mass_msun(m_hi * (1.0 + eps), z))
            - math.log(moster13_stellar_mass_msun(m_hi * (1.0 - eps), z))
        ) / math.log((1.0 + eps) / (1.0 - eps))
        assert deriv_hi > 0.0
        assert deriv_hi == pytest.approx(1.0 - p.gamma, rel=1e-3)

    def test_stellar_mass_extreme_high_halo_mass_no_underflow(self) -> None:
        # At M_h = 1e250, M* ~ M_h^(1 - gamma) ~ 1e98, finite and strictly positive
        mstar = moster13_stellar_mass_msun(1e250, 0.0)
        assert math.isfinite(mstar)
        assert mstar > 0.0


class TestMoster13PeakEfficiency:
    @pytest.mark.parametrize("z", [0.0, 0.5, 1.0, 2.0, 4.0])
    def test_peak_analytical_formula_and_zero_derivative(self, z: float) -> None:
        p = moster13_params(z)
        m_peak = moster13_peak_efficiency_halo_mass_msun(z)
        expected = p.m1_msun * ((p.beta / p.gamma) ** (1.0 / (p.beta + p.gamma)))
        assert m_peak == pytest.approx(expected, rel=1e-12)

        # Numerical central derivative d(M*/M_h)/d(ln M_h) == 0 at peak
        h = 1e-5
        r_plus = moster13_shmr_ratio(m_peak * math.exp(h), z)
        r_minus = moster13_shmr_ratio(m_peak * math.exp(-h), z)
        r_peak = moster13_shmr_ratio(m_peak, z)
        deriv = (r_plus - r_minus) / (2.0 * h)
        assert abs(deriv) < 1e-9

        # Peak value strictly exceeds neighbors
        for delta in [1e-4, 1e-2, 0.1]:
            assert r_peak > moster13_shmr_ratio(m_peak * (1.0 + delta), z)
            assert r_peak > moster13_shmr_ratio(m_peak * (1.0 - delta), z)

    def test_peak_halo_mass_increases_with_redshift(self) -> None:
        m0 = moster13_peak_efficiency_halo_mass_msun(0.0)
        m1 = moster13_peak_efficiency_halo_mass_msun(1.0)
        m2 = moster13_peak_efficiency_halo_mass_msun(2.0)
        assert 5e11 < m0 < 7e11
        assert m0 < m1 < m2


class TestMoster13Inversion:
    @pytest.mark.parametrize("z", [0.0, 0.5, 1.0, 2.0, 4.0])
    @pytest.mark.parametrize("log10_mstar", [7.0, 8.0, 9.0, 10.0, 10.5, 11.0, 11.5, 12.0])
    def test_roundtrip_stellar_to_halo_to_stellar(
        self, z: float, log10_mstar: float
    ) -> None:
        mstar = 10.0**log10_mstar
        mh = moster13_halo_mass_from_stellar_mass_msun(mstar, z)
        mstar_rt = moster13_stellar_mass_msun(mh, z)
        assert abs(mstar_rt - mstar) / mstar < 1e-9

    @pytest.mark.parametrize("z", [0.0, 1.0, 3.0])
    @pytest.mark.parametrize("log10_mh", [9.5, 11.0, 12.0, 13.5, 15.0])
    def test_roundtrip_halo_to_stellar_to_halo(self, z: float, log10_mh: float) -> None:
        mh = 10.0**log10_mh
        mstar = moster13_stellar_mass_msun(mh, z)
        mh_rt = moster13_halo_mass_from_stellar_mass_msun(mstar, z)
        assert abs(mh_rt - mh) / mh < 1e-9

    def test_dynamic_bracket_expansion_extreme_stellar_masses(self) -> None:
        for mstar in [1e2, 1e4, 1e14]:
            mh = moster13_halo_mass_from_stellar_mass_msun(mstar, 0.0)
            mstar_rt = moster13_stellar_mass_msun(mh, 0.0)
            assert abs(mstar_rt - mstar) / mstar < 1e-9

    def test_custom_rtol(self) -> None:
        mstar = 5e10
        mh = moster13_halo_mass_from_stellar_mass_msun(mstar, 0.0, rtol=1e-12)
        mstar_rt = moster13_stellar_mass_msun(mh, 0.0)
        assert abs(mstar_rt - mstar) / mstar < 1e-11

    def test_unrepresentable_stellar_mass_raises(self) -> None:
        with pytest.raises(ValueError, match="above float64 range"):
            moster13_halo_mass_from_stellar_mass_msun(1e300, 0.0)


class TestBehroozi13SHMR:
    def test_exact_z0_params(self) -> None:
        p = behroozi13_params(0.0)
        assert isinstance(p, Behroozi13Params)
        assert p.redshift == 0.0
        assert p.scale_factor == pytest.approx(1.0)
        assert p.log10_m1_msun == pytest.approx(11.514, rel=1e-12)
        assert p.log10_epsilon == pytest.approx(-1.777, rel=1e-12)
        assert p.alpha == pytest.approx(-1.412, rel=1e-12)
        assert p.delta == pytest.approx(3.508, rel=1e-12)
        assert p.gamma == pytest.approx(0.316, rel=1e-12)

    @pytest.mark.parametrize("z", [0.0, 1.0, 2.0, 4.0])
    def test_exact_identity_at_m1(self, z: float) -> None:
        p = behroozi13_params(z)
        m1 = 10.0**p.log10_m1_msun
        ratio = behroozi13_shmr_ratio(m1, z)
        assert ratio == pytest.approx(10.0**p.log10_epsilon, rel=1e-12)
        assert behroozi13_stellar_mass_msun(m1, z) == pytest.approx(
            m1 * ratio, rel=1e-12
        )

    def test_z0_lstar_agreement_with_moster13(self) -> None:
        r_b13 = behroozi13_shmr_ratio(1e12, 0.0)
        r_m13 = moster13_shmr_ratio(1e12, 0.0)
        # Both peak around 2.5-3.5% at L* halos
        assert 0.020 < r_b13 < 0.035
        assert abs(r_b13 - r_m13) / r_m13 < 0.30

    def test_extreme_halo_masses_no_overflow(self) -> None:
        for mh in [1e5, 1e10, 1e12, 1e16, 1e20]:
            mstar = behroozi13_stellar_mass_msun(mh, 0.0)
            ratio = behroozi13_shmr_ratio(mh, 0.0)
            assert math.isfinite(mstar) and mstar > 0.0
            assert math.isfinite(ratio) and ratio > 0.0


class TestBaryonConversionEfficiency:
    def test_exact_formula(self) -> None:
        eff = baryon_conversion_efficiency(3e10, 1e12)
        expected = 3e10 / (DEFAULT_COSMIC_BARYON_FRACTION * 1e12)
        assert eff == pytest.approx(expected, rel=1e-12)

    def test_lstar_halo_efficiency_near_20_to_25_percent(self) -> None:
        mh_lstar = 1e12
        mstar_lstar = moster13_stellar_mass_msun(mh_lstar, 0.0)
        eff_lstar = baryon_conversion_efficiency(mstar_lstar, mh_lstar)
        assert 0.20 <= eff_lstar <= 0.23

        mh_peak = moster13_peak_efficiency_halo_mass_msun(0.0)
        mstar_peak = moster13_stellar_mass_msun(mh_peak, 0.0)
        eff_peak = baryon_conversion_efficiency(mstar_peak, mh_peak)
        assert 0.22 <= eff_peak <= 0.25
        assert eff_peak > eff_lstar

    def test_custom_cosmic_baryon_fraction(self) -> None:
        eff = baryon_conversion_efficiency(2e10, 1e12, cosmic_baryon_fraction=1.0)
        assert eff == pytest.approx(0.02, rel=1e-12)


class TestInputValidation:
    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1e12", None])
    def test_rejects_invalid_masses(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            moster13_shmr_ratio(bad_val, 0.0)
        with pytest.raises(ValueError):
            moster13_stellar_mass_msun(bad_val, 0.0)
        with pytest.raises(ValueError):
            moster13_halo_mass_from_stellar_mass_msun(bad_val, 0.0)
        with pytest.raises(ValueError):
            behroozi13_stellar_mass_msun(bad_val, 0.0)
        with pytest.raises(ValueError):
            behroozi13_shmr_ratio(bad_val, 0.0)
        with pytest.raises(ValueError):
            baryon_conversion_efficiency(bad_val, 1e12)
        with pytest.raises(ValueError):
            baryon_conversion_efficiency(1e10, bad_val)

    @pytest.mark.parametrize("bad_z", [-0.1, -1.0, math.nan, math.inf, -math.inf, True, False, "0.0", None])
    def test_rejects_invalid_redshift(self, bad_z: Any) -> None:
        with pytest.raises(ValueError):
            moster13_params(bad_z)
        with pytest.raises(ValueError):
            moster13_shmr_ratio(1e12, bad_z)
        with pytest.raises(ValueError):
            moster13_stellar_mass_msun(1e12, bad_z)
        with pytest.raises(ValueError):
            moster13_peak_efficiency_halo_mass_msun(bad_z)
        with pytest.raises(ValueError):
            moster13_halo_mass_from_stellar_mass_msun(1e10, bad_z)
        with pytest.raises(ValueError):
            behroozi13_params(bad_z)

    @pytest.mark.parametrize("bad_fb", [0.0, -0.1, 1.01, math.nan, math.inf, True, False, "0.15"])
    def test_rejects_invalid_cosmic_baryon_fraction(self, bad_fb: Any) -> None:
        with pytest.raises(ValueError):
            baryon_conversion_efficiency(1e10, 1e12, cosmic_baryon_fraction=bad_fb)

    @pytest.mark.parametrize("bad_rtol", [0.0, -1e-6, 1.0, 2.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_rtol(self, bad_rtol: Any) -> None:
        with pytest.raises(ValueError):
            moster13_halo_mass_from_stellar_mass_msun(1e10, 0.0, rtol=bad_rtol)

    def test_accepts_integer_inputs(self) -> None:
        assert moster13_params(0) == moster13_params(0.0)
        assert moster13_shmr_ratio(10**12, 0) == pytest.approx(
            moster13_shmr_ratio(1e12, 0.0)
        )
        assert baryon_conversion_efficiency(10**10, 10**12, cosmic_baryon_fraction=1) == pytest.approx(
            0.01
        )
