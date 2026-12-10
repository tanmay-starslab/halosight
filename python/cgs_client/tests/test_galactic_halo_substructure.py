"""Unit tests for dark-matter halo substructure physics (galactic_halo_substructure)."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galactic_halo_substructure import (
    DEFAULT_BOOST_COEFF,
    DEFAULT_BOOST_GAMMA,
    DEFAULT_SHMF_CUTOFF_BETA,
    DEFAULT_SHMF_CUTOFF_GAMMA,
    DEFAULT_SHMF_NORM_A,
    DEFAULT_SHMF_SLOPE_ALPHA,
    DEFAULT_TIDAL_A_STRIP,
    DEFAULT_TIDAL_ZETA,
    SHMFParameters,
    SubhaloPopulationSummary,
    TidalEvolutionSummary,
    evolved_subhalo_bound_fraction,
    subhalo_boost_factor_annihilation,
    subhalo_cumulative_count,
    subhalo_mass_fraction,
    subhalo_population_summary,
    tidal_evolution_summary,
    tidal_mass_loss_timescale_gyr,
    unevolved_shmf_dn_dlnpsi,
)


class TestUnevolvedSHMF:
    """Tests for unevolved_shmf_dn_dlnpsi."""

    def test_exact_formula_and_endpoint(self) -> None:
        psi = 0.05
        expected = (
            DEFAULT_SHMF_NORM_A
            * (psi ** (-DEFAULT_SHMF_SLOPE_ALPHA))
            * math.exp(-DEFAULT_SHMF_CUTOFF_BETA * (psi**DEFAULT_SHMF_CUTOFF_GAMMA))
        )
        assert unevolved_shmf_dn_dlnpsi(psi) == pytest.approx(expected, rel=1e-14)
        assert unevolved_shmf_dn_dlnpsi(1.0) == pytest.approx(
            DEFAULT_SHMF_NORM_A * math.exp(-DEFAULT_SHMF_CUTOFF_BETA), rel=1e-14
        )

    def test_monotonically_decreasing_in_psi(self) -> None:
        psi_grid = [1e-6, 1e-5, 1e-4, 1e-3, 1e-2, 0.05, 0.1, 0.3, 0.6, 1.0]
        vals = [unevolved_shmf_dn_dlnpsi(p) for p in psi_grid]
        for earlier, later in zip(vals, vals[1:]):
            assert earlier > later

    def test_exponential_cutoff_suppression_near_unity(self) -> None:
        psi = 0.8
        with_cutoff = unevolved_shmf_dn_dlnpsi(psi)
        pure_power_law = unevolved_shmf_dn_dlnpsi(psi, cutoff_beta=0.0)
        assert with_cutoff < pure_power_law
        assert with_cutoff / pure_power_law == pytest.approx(
            math.exp(-DEFAULT_SHMF_CUTOFF_BETA * (psi**DEFAULT_SHMF_CUTOFF_GAMMA)),
            rel=1e-14,
        )

    def test_linear_scaling_in_norm_a(self) -> None:
        base = unevolved_shmf_dn_dlnpsi(0.02, norm_a=0.22)
        doubled = unevolved_shmf_dn_dlnpsi(0.02, norm_a=0.44)
        assert doubled == pytest.approx(2.0 * base, rel=1e-14)

    @pytest.mark.parametrize(
        "bad_psi",
        [0.0, -0.1, 1.0001, float("nan"), float("inf"), float("-inf"), True, False],
    )
    def test_invalid_psi_rejected(self, bad_psi: object) -> None:
        with pytest.raises(ValueError):
            unevolved_shmf_dn_dlnpsi(bad_psi)  # type: ignore[arg-type]

    def test_invalid_shmf_parameters_rejected(self) -> None:
        with pytest.raises(ValueError):
            unevolved_shmf_dn_dlnpsi(0.1, norm_a=0.0)
        with pytest.raises(ValueError):
            unevolved_shmf_dn_dlnpsi(0.1, slope_alpha=0.0)
        with pytest.raises(ValueError):
            unevolved_shmf_dn_dlnpsi(0.1, cutoff_beta=-1.0)
        with pytest.raises(ValueError):
            unevolved_shmf_dn_dlnpsi(0.1, cutoff_gamma=0.0)
        with pytest.raises(ValueError):
            unevolved_shmf_dn_dlnpsi(0.1, norm_a=True)  # type: ignore[arg-type]


class TestSubhaloCumulativeCount:
    """Tests for subhalo_cumulative_count."""

    def test_exact_power_law_limit_across_ten_decades(self) -> None:
        psi_min = 1e-10
        psi_max = 1.0
        a_val = 0.22
        alpha = 0.91
        expected = (a_val / alpha) * (psi_min ** (-alpha) - psi_max ** (-alpha))
        got = subhalo_cumulative_count(
            psi_min,
            psi_max=psi_max,
            norm_a=a_val,
            slope_alpha=alpha,
            cutoff_beta=0.0,
        )
        assert got == pytest.approx(expected, rel=1e-12)

    def test_interval_additivity(self) -> None:
        n_full = subhalo_cumulative_count(1e-5, psi_max=1.0)
        n_low = subhalo_cumulative_count(1e-5, psi_max=1e-2)
        n_high = subhalo_cumulative_count(1e-2, psi_max=1.0)
        assert n_full == pytest.approx(n_low + n_high, rel=1e-13)

    def test_fundamental_theorem_of_calculus(self) -> None:
        psi0 = 3e-2
        eps = 1e-6
        n_minus = subhalo_cumulative_count(psi0 * math.exp(-eps))
        n_plus = subhalo_cumulative_count(psi0 * math.exp(eps))
        dn_dlnpsi_num = -(n_plus - n_minus) / (2.0 * eps)
        dn_dlnpsi_exact = unevolved_shmf_dn_dlnpsi(psi0)
        assert dn_dlnpsi_num == pytest.approx(dn_dlnpsi_exact, rel=1e-9)

    def test_monotonically_increasing_as_psi_min_decreases(self) -> None:
        counts = [subhalo_cumulative_count(p) for p in (0.5, 0.1, 1e-2, 1e-4, 1e-6)]
        for smaller, larger in zip(counts, counts[1:]):
            assert larger > smaller

    def test_invalid_bounds_rejected(self) -> None:
        with pytest.raises(ValueError):
            subhalo_cumulative_count(0.0)
        with pytest.raises(ValueError):
            subhalo_cumulative_count(1.0, psi_max=1.0)
        with pytest.raises(ValueError):
            subhalo_cumulative_count(0.2, psi_max=0.1)
        with pytest.raises(ValueError):
            subhalo_cumulative_count(0.1, psi_max=1.2)
        with pytest.raises(ValueError):
            subhalo_cumulative_count(True)  # type: ignore[arg-type]


class TestSubhaloMassFraction:
    """Tests for subhalo_mass_fraction."""

    def test_exact_power_law_limit_alpha_lt_1(self) -> None:
        psi_min = 1e-8
        psi_max = 0.5
        a_val = 0.22
        alpha = 0.85
        expected = (a_val / (1.0 - alpha)) * (psi_max ** (1.0 - alpha) - psi_min ** (1.0 - alpha))
        got = subhalo_mass_fraction(
            psi_min,
            psi_max=psi_max,
            norm_a=a_val,
            slope_alpha=alpha,
            cutoff_beta=0.0,
        )
        assert got == pytest.approx(expected, rel=1e-12)

    def test_exact_power_law_limit_alpha_eq_1(self) -> None:
        psi_min = 1e-4
        psi_max = 1.0
        a_val = 0.22
        expected = a_val * math.log(psi_max / psi_min)
        got = subhalo_mass_fraction(
            psi_min,
            psi_max=psi_max,
            norm_a=a_val,
            slope_alpha=1.0,
            cutoff_beta=0.0,
        )
        assert got == pytest.approx(expected, rel=1e-12)

    def test_convergent_finite_integral_as_psi_min_to_zero_when_alpha_lt_1(self) -> None:
        # Analytic upper limit for integral over (0, inf):
        # (A / gamma) * beta^(-(1 - alpha)/gamma) * Gamma((1 - alpha) / gamma)
        a_val = DEFAULT_SHMF_NORM_A
        alpha = DEFAULT_SHMF_SLOPE_ALPHA
        beta = DEFAULT_SHMF_CUTOFF_BETA
        gamma = DEFAULT_SHMF_CUTOFF_GAMMA
        upper_bound = (a_val / gamma) * (beta ** (-(1.0 - alpha) / gamma)) * math.gamma((1.0 - alpha) / gamma)
        f_1e8 = subhalo_mass_fraction(1e-8)
        f_1e12 = subhalo_mass_fraction(1e-12)
        f_1e16 = subhalo_mass_fraction(1e-16)
        assert 0.0 < f_1e8 < f_1e12 < f_1e16 < upper_bound
        # With alpha = 0.80, convergence to the finite limit is even faster.
        f_fast_1 = subhalo_mass_fraction(1e-10, slope_alpha=0.80)
        f_fast_2 = subhalo_mass_fraction(1e-14, slope_alpha=0.80)
        assert abs(f_fast_2 - f_fast_1) / f_fast_2 < 1e-2

    def test_mean_value_inequality_and_additivity(self) -> None:
        psi_min = 1e-3
        psi_max = 0.2
        n_sub = subhalo_cumulative_count(psi_min, psi_max=psi_max)
        f_sub = subhalo_mass_fraction(psi_min, psi_max=psi_max)
        assert psi_min * n_sub < f_sub < psi_max * n_sub

        f_split = subhalo_mass_fraction(psi_min, psi_max=1e-2) + subhalo_mass_fraction(1e-2, psi_max=psi_max)
        assert f_sub == pytest.approx(f_split, rel=1e-13)

    def test_fundamental_theorem_of_calculus(self) -> None:
        psi0 = 2e-2
        eps = 1e-6
        f_minus = subhalo_mass_fraction(psi0 * math.exp(-eps))
        f_plus = subhalo_mass_fraction(psi0 * math.exp(eps))
        df_dlnpsi_num = -(f_plus - f_minus) / (2.0 * eps)
        df_dlnpsi_exact = psi0 * unevolved_shmf_dn_dlnpsi(psi0)
        assert df_dlnpsi_num == pytest.approx(df_dlnpsi_exact, rel=1e-9)


class TestTidalMassLossTimescale:
    """Tests for tidal_mass_loss_timescale_gyr."""

    def test_exact_formula(self) -> None:
        m_sub = 1e10
        m_host = 1e12
        t_dyn = 2.0
        expected = (t_dyn / DEFAULT_TIDAL_A_STRIP) * ((m_sub / m_host) ** (-DEFAULT_TIDAL_ZETA))
        got = tidal_mass_loss_timescale_gyr(m_sub, m_host, t_dyn)
        assert got == pytest.approx(expected, rel=1e-14)

    def test_more_massive_subhalo_strips_faster_when_zeta_positive(self) -> None:
        tau_small = tidal_mass_loss_timescale_gyr(1e9, 1e12, 1.5)
        tau_large = tidal_mass_loss_timescale_gyr(1e11, 1e12, 1.5)
        assert tau_large < tau_small

    def test_equal_mass_boundary_and_zeta_zero(self) -> None:
        t_dyn = 1.8
        a_strip = 1.18
        assert tidal_mass_loss_timescale_gyr(1e12, 1e12, t_dyn, a_strip=a_strip) == pytest.approx(
            t_dyn / a_strip, rel=1e-14
        )
        assert tidal_mass_loss_timescale_gyr(1e8, 1e12, t_dyn, a_strip=a_strip, zeta=0.0) == pytest.approx(
            t_dyn / a_strip, rel=1e-14
        )

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError):
            tidal_mass_loss_timescale_gyr(2e12, 1e12, 1.5)
        with pytest.raises(ValueError):
            tidal_mass_loss_timescale_gyr(0.0, 1e12, 1.5)
        with pytest.raises(ValueError):
            tidal_mass_loss_timescale_gyr(1e10, 0.0, 1.5)
        with pytest.raises(ValueError):
            tidal_mass_loss_timescale_gyr(1e10, 1e12, 0.0)
        with pytest.raises(ValueError):
            tidal_mass_loss_timescale_gyr(1e10, 1e12, 1.5, a_strip=0.0)
        with pytest.raises(ValueError):
            tidal_mass_loss_timescale_gyr(1e10, 1e12, 1.5, zeta=-0.01)
        with pytest.raises(ValueError):
            tidal_mass_loss_timescale_gyr(True, 1e12, 1.5)  # type: ignore[arg-type]


class TestEvolvedSubhaloBoundFraction:
    """Tests for evolved_subhalo_bound_fraction."""

    def test_exact_unity_at_t_zero(self) -> None:
        assert evolved_subhalo_bound_fraction(0.0, 1e10, 1e12, 1.5) == 1.0
        assert evolved_subhalo_bound_fraction(0.0, 1e10, 1e12, 1.5, zeta=0.0) == 1.0

    def test_exact_exponential_when_zeta_zero(self) -> None:
        t = 3.0
        tau = tidal_mass_loss_timescale_gyr(1e10, 1e12, 1.5, zeta=0.0)
        got = evolved_subhalo_bound_fraction(t, 1e10, 1e12, 1.5, zeta=0.0)
        assert got == pytest.approx(math.exp(-t / tau), rel=1e-14)

    def test_continuous_limit_as_zeta_approaches_zero(self) -> None:
        f_zero = evolved_subhalo_bound_fraction(4.0, 1e10, 1e12, 1.5, zeta=0.0)
        f_tiny = evolved_subhalo_bound_fraction(4.0, 1e10, 1e12, 1.5, zeta=1e-12)
        assert f_tiny == pytest.approx(f_zero, rel=1e-11)

    def test_strictly_decreasing_in_time(self) -> None:
        times = [0.0, 0.5, 1.0, 2.0, 5.0, 10.0]
        fracs = [evolved_subhalo_bound_fraction(t, 1e10, 1e12, 1.5) for t in times]
        for earlier, later in zip(fracs, fracs[1:]):
            assert earlier > later > 0.0

    @pytest.mark.parametrize("zeta", [0.0, 0.07, 0.25])
    def test_exact_ode_derivative_check(self, zeta: float) -> None:
        m0 = 5e10
        m_host = 1e12
        t_dyn = 1.8
        a_strip = 1.18
        for t in (0.5, 2.0, 6.0):
            dt = 1e-6
            m_minus = m0 * evolved_subhalo_bound_fraction(t - dt, m0, m_host, t_dyn, a_strip=a_strip, zeta=zeta)
            m_curr = m0 * evolved_subhalo_bound_fraction(t, m0, m_host, t_dyn, a_strip=a_strip, zeta=zeta)
            m_plus = m0 * evolved_subhalo_bound_fraction(t + dt, m0, m_host, t_dyn, a_strip=a_strip, zeta=zeta)
            dm_dt_num = (m_plus - m_minus) / (2.0 * dt)
            tau_curr = tidal_mass_loss_timescale_gyr(m_curr, m_host, t_dyn, a_strip=a_strip, zeta=zeta)
            dm_dt_ode = -m_curr / tau_curr
            assert dm_dt_num == pytest.approx(dm_dt_ode, rel=1e-9)

    def test_semigroup_composition_property(self) -> None:
        m0 = 1e10
        m_host = 1e12
        t_dyn = 1.5
        t1 = 2.3
        t2 = 3.7
        f1 = evolved_subhalo_bound_fraction(t1, m0, m_host, t_dyn)
        m1 = m0 * f1
        f2 = evolved_subhalo_bound_fraction(t2, m1, m_host, t_dyn)
        f_total = evolved_subhalo_bound_fraction(t1 + t2, m0, m_host, t_dyn)
        assert f1 * f2 == pytest.approx(f_total, rel=1e-13)

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError):
            evolved_subhalo_bound_fraction(-0.1, 1e10, 1e12, 1.5)
        with pytest.raises(ValueError):
            evolved_subhalo_bound_fraction(float("nan"), 1e10, 1e12, 1.5)
        with pytest.raises(ValueError):
            evolved_subhalo_bound_fraction(False, 1e10, 1e12, 1.5)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            evolved_subhalo_bound_fraction(1.0, 2e12, 1e12, 1.5)


class TestSubhaloBoostFactorAnnihilation:
    """Tests for subhalo_boost_factor_annihilation."""

    def test_exact_unity_at_zero_mass_fraction_and_zero_coeff(self) -> None:
        assert subhalo_boost_factor_annihilation(0.0) == 1.0
        assert subhalo_boost_factor_annihilation(0.25, c_boost=0.0) == 1.0

    def test_exact_formula_and_monotonicity(self) -> None:
        f_sub = 0.15
        expected = 1.0 + DEFAULT_BOOST_COEFF * (f_sub**DEFAULT_BOOST_GAMMA)
        assert subhalo_boost_factor_annihilation(f_sub) == pytest.approx(expected, rel=1e-14)
        boosts = [subhalo_boost_factor_annihilation(f) for f in (0.0, 0.05, 0.1, 0.2, 0.5, 1.0)]
        for smaller, larger in zip(boosts, boosts[1:]):
            assert larger > smaller

    @pytest.mark.parametrize(
        "bad_f_sub",
        [-0.01, 1.01, float("nan"), float("inf"), True, False],
    )
    def test_invalid_f_sub_rejected(self, bad_f_sub: object) -> None:
        with pytest.raises(ValueError):
            subhalo_boost_factor_annihilation(bad_f_sub)  # type: ignore[arg-type]

    def test_invalid_boost_params_rejected(self) -> None:
        with pytest.raises(ValueError):
            subhalo_boost_factor_annihilation(0.1, c_boost=-0.5)
        with pytest.raises(ValueError):
            subhalo_boost_factor_annihilation(0.1, gamma_b=0.0)
        with pytest.raises(ValueError):
            subhalo_boost_factor_annihilation(0.1, gamma_b=-0.7)


class TestDataclassesAndSummaries:
    """Tests for frozen dataclasses and summary helpers."""

    def test_shmf_parameters_frozen_and_validated(self) -> None:
        params = SHMFParameters()
        assert params.norm_a == DEFAULT_SHMF_NORM_A
        assert params.slope_alpha == DEFAULT_SHMF_SLOPE_ALPHA
        with pytest.raises(dataclasses.FrozenInstanceError):
            params.norm_a = 0.5  # type: ignore[misc]
        with pytest.raises(ValueError):
            SHMFParameters(norm_a=-0.1)

    def test_subhalo_population_summary_consistency(self) -> None:
        summary = subhalo_population_summary(1e-3, psi_max=0.5)
        assert isinstance(summary, SubhaloPopulationSummary)
        assert summary.psi_min == 1e-3
        assert summary.psi_max == 0.5
        assert summary.mean_mass_ratio == pytest.approx(summary.mass_fraction / summary.cumulative_count, rel=1e-14)
        assert summary.psi_min < summary.mean_mass_ratio < summary.psi_max
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.cumulative_count = 0.0  # type: ignore[misc]

    def test_tidal_evolution_summary_consistency(self) -> None:
        summary = tidal_evolution_summary(2.5, 1e10, 1e12, 1.5)
        assert isinstance(summary, TidalEvolutionSummary)
        assert summary.m_sub_evolved_msun == pytest.approx(summary.m_sub_init_msun * summary.bound_fraction, rel=1e-14)
        assert 0.0 < summary.bound_fraction < 1.0
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.bound_fraction = 1.0  # type: ignore[misc]
