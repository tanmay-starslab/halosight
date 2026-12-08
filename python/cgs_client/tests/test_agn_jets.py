"""Unit tests for cgs_client.agn_jets."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.agn_jets import (
    C_CM_S,
    DEFAULT_KAPPA_BZ,
    DEFAULT_SPECTRAL_INDEX_ALPHA,
    R_G_SUN_CM,
    BlandfordZnajekSummary,
    RelativisticJetKinematics,
    apparent_superluminal_beta,
    beamed_flux_boost,
    beta_from_lorentz_factor,
    blandford_znajek_power_erg_s,
    doppler_factor,
    jet_counterjet_flux_ratio,
    lorentz_factor_from_beta,
    min_lorentz_for_beta_app,
    summarize_blandford_znajek,
    summarize_jet_kinematics,
)


class TestLorentzAndBeta:
    def test_exact_rest_limits(self) -> None:
        assert lorentz_factor_from_beta(0.0) == 1.0
        assert beta_from_lorentz_factor(1.0) == 0.0

    @pytest.mark.parametrize(
        ("beta", "expected_gamma"),
        [
            (0.6, 1.25),
            (0.8, 5.0 / 3.0),
            (0.99, 1.0 / math.sqrt(0.01 * 1.99)),
        ],
    )
    def test_canonical_values(self, beta: float, expected_gamma: float) -> None:
        assert math.isclose(lorentz_factor_from_beta(beta), expected_gamma, rel_tol=1e-14)
        assert math.isclose(beta_from_lorentz_factor(expected_gamma), beta, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("gamma", "rel_tol"),
        [
            (1.0 + 1e-10, 1e-12),
            (1.5, 1e-14),
            (10.0, 1e-13),
            (100.0, 1e-11),
            (1e4, 1e-7),
            (1e6, 1e-4),
        ],
    )
    def test_round_trip_precision(self, gamma: float, rel_tol: float) -> None:
        beta = beta_from_lorentz_factor(gamma)
        assert 0.0 < beta < 1.0
        recovered = lorentz_factor_from_beta(beta)
        assert math.isclose(recovered, gamma, rel_tol=rel_tol)

    def test_cancellation_free_ultra_relativistic_and_near_rest(self) -> None:
        # Near beta -> 1: (1 - beta)*(1 + beta) matches exact (1 - beta) of the float64 input
        beta_ur = 1.0 - 1e-12
        actual_eps = 1.0 - beta_ur
        gamma = lorentz_factor_from_beta(beta_ur)
        expected = 1.0 / math.sqrt(actual_eps * (2.0 - actual_eps))
        assert math.isclose(gamma, expected, rel_tol=1e-14)

        # Near gamma -> 1+: sqrt((gamma - 1)*(gamma + 1)) / gamma avoids 1 - 1/gamma^2 loss
        gamma_nr = 1.0 + 1e-12
        actual_dg = gamma_nr - 1.0
        beta = beta_from_lorentz_factor(gamma_nr)
        expected_beta = math.sqrt(actual_dg * (2.0 + actual_dg)) / gamma_nr
        assert math.isclose(beta, expected_beta, rel_tol=1e-14)

    def test_extreme_gamma_no_overflow(self) -> None:
        assert beta_from_lorentz_factor(1e200) == 1.0


class TestDopplerFactor:
    @pytest.mark.parametrize("beta", [0.0, 0.5, 0.9, 0.995, 1.0 - 1e-8])
    def test_cardinal_angles(self, beta: float) -> None:
        gamma = lorentz_factor_from_beta(beta)
        delta_0 = doppler_factor(beta, 0.0)
        delta_90 = doppler_factor(beta, 90.0)
        delta_180 = doppler_factor(beta, 180.0)

        assert math.isclose(delta_0, math.sqrt((1.0 + beta) / (1.0 - beta)), rel_tol=1e-13)
        assert math.isclose(delta_90, 1.0 / gamma, rel_tol=1e-14)
        assert math.isclose(delta_180, math.sqrt((1.0 - beta) / (1.0 + beta)), rel_tol=1e-13)
        assert math.isclose(delta_0 * delta_180, 1.0, rel_tol=1e-13)

    def test_critical_angle_equals_gamma(self) -> None:
        gamma = 15.0
        beta = beta_from_lorentz_factor(gamma)
        theta_crit_deg = math.degrees(math.acos(beta))
        assert math.isclose(doppler_factor(beta, theta_crit_deg), gamma, rel_tol=1e-12)

    def test_ultra_relativistic_small_angle_stability(self) -> None:
        # At gamma = 1e4 and cos(theta) = beta, delta equals gamma(beta) to machine precision
        beta = beta_from_lorentz_factor(1.0e4)
        gamma_exact = lorentz_factor_from_beta(beta)
        theta_deg = math.degrees(math.acos(beta))
        delta = doppler_factor(beta, theta_deg)
        assert math.isclose(delta, gamma_exact, rel_tol=1e-12)

    def test_non_relativistic_isotropic(self) -> None:
        for angle in (0.0, 30.0, 90.0, 145.0, 180.0):
            assert doppler_factor(0.0, angle) == 1.0


class TestSuperluminalMotion:
    def test_line_of_sight_and_anti_aligned_zero(self) -> None:
        assert apparent_superluminal_beta(0.99, 0.0) == 0.0
        assert apparent_superluminal_beta(0.99, 180.0) == 0.0
        assert apparent_superluminal_beta(0.0, 45.0) == 0.0

    @pytest.mark.parametrize("gamma", [2.0, 5.0, 10.0, 50.0])
    def test_peak_at_critical_angle(self, gamma: float) -> None:
        beta = beta_from_lorentz_factor(gamma)
        theta_crit_deg = math.degrees(math.acos(beta))
        b_app_max = apparent_superluminal_beta(beta, theta_crit_deg)
        expected_peak = beta * gamma

        assert math.isclose(b_app_max, expected_peak, rel_tol=1e-12)
        assert math.isclose(b_app_max, math.sqrt(gamma * gamma - 1.0), rel_tol=1e-12)
        assert apparent_superluminal_beta(beta, theta_crit_deg * 0.5) < b_app_max
        assert apparent_superluminal_beta(beta, min(180.0, theta_crit_deg * 1.5)) < b_app_max

        # Minimum Lorentz factor recovers gamma at the peak
        assert math.isclose(min_lorentz_for_beta_app(b_app_max), gamma, rel_tol=1e-12)

    def test_min_lorentz_values(self) -> None:
        assert min_lorentz_for_beta_app(0.0) == 1.0
        assert math.isclose(min_lorentz_for_beta_app(3.0), math.sqrt(10.0), rel_tol=1e-15)
        assert math.isclose(min_lorentz_for_beta_app(10.0), math.sqrt(101.0), rel_tol=1e-15)


class TestJetCounterjetAndBeaming:
    def test_perpendicular_exact_unity(self) -> None:
        for beta in (0.0, 0.5, 0.95, 0.999):
            assert jet_counterjet_flux_ratio(beta, 90.0) == 1.0
            assert jet_counterjet_flux_ratio(beta, 90.0, continuous_jet=False) == 1.0

    @pytest.mark.parametrize("theta_deg", [5.0, 20.0, 45.0, 75.0])
    @pytest.mark.parametrize("continuous_jet", [True, False])
    def test_reciprocal_symmetry_and_doppler_consistency(
        self, theta_deg: float, continuous_jet: bool
    ) -> None:
        beta = 0.92
        alpha = -0.7
        r_fwd = jet_counterjet_flux_ratio(
            beta, theta_deg, spectral_index_alpha=alpha, continuous_jet=continuous_jet
        )
        r_rev = jet_counterjet_flux_ratio(
            beta, 180.0 - theta_deg, spectral_index_alpha=alpha, continuous_jet=continuous_jet
        )
        assert r_fwd > 1.0
        assert r_rev < 1.0
        assert math.isclose(r_fwd * r_rev, 1.0, rel_tol=1e-13)

        # Must equal ratio of beamed flux boosts for approaching vs receding jets
        d_fwd = doppler_factor(beta, theta_deg)
        d_rev = doppler_factor(beta, 180.0 - theta_deg)
        boost_ratio = beamed_flux_boost(
            d_fwd, spectral_index_alpha=alpha, continuous_jet=continuous_jet
        ) / beamed_flux_boost(
            d_rev, spectral_index_alpha=alpha, continuous_jet=continuous_jet
        )
        assert math.isclose(r_fwd, boost_ratio, rel_tol=1e-12)

    def test_continuous_vs_discrete_exponents(self) -> None:
        delta = 10.0
        assert math.isclose(
            beamed_flux_boost(delta, spectral_index_alpha=-0.7, continuous_jet=True),
            10.0**2.7,
            rel_tol=1e-14,
        )
        assert math.isclose(
            beamed_flux_boost(delta, spectral_index_alpha=-0.7, continuous_jet=False),
            10.0**3.7,
            rel_tol=1e-14,
        )
        assert beamed_flux_boost(1.0) == 1.0

    def test_zero_beta_ratio_is_unity(self) -> None:
        assert jet_counterjet_flux_ratio(0.0, 15.0) == 1.0


class TestBlandfordZnajekPower:
    def test_schwarzschild_zero_spin_vanishes(self) -> None:
        assert blandford_znajek_power_erg_s(1e9, 0.0, 1e4) == 0.0

    def test_retrograde_spin_symmetry(self) -> None:
        p_pos = blandford_znajek_power_erg_s(1e9, 0.85, 1e4)
        p_neg = blandford_znajek_power_erg_s(1e9, -0.85, 1e4)
        assert p_pos > 0.0
        assert math.isclose(p_pos, p_neg, rel_tol=1e-15)

    def test_quadratic_scaling_with_mass_and_magnetic_field(self) -> None:
        p_base = blandford_znajek_power_erg_s(1e8, 0.9, 1e3, kappa_bz=0.05)
        p_2m = blandford_znajek_power_erg_s(2e8, 0.9, 1e3, kappa_bz=0.05)
        p_3b = blandford_znajek_power_erg_s(1e8, 0.9, 3e3, kappa_bz=0.05)
        p_2k = blandford_znajek_power_erg_s(1e8, 0.9, 1e3, kappa_bz=0.10)

        assert math.isclose(p_2m / p_base, 4.0, rel_tol=1e-14)
        assert math.isclose(p_3b / p_base, 9.0, rel_tol=1e-14)
        assert math.isclose(p_2k / p_base, 2.0, rel_tol=1e-14)

    def test_extremal_kerr_and_canonical_smbh_benchmark(self) -> None:
        # Extremal Kerr (a = 1): r_H = r_g, P_BZ = pi * kappa * c * r_g^2 * B_H^2
        m_bh = 1.0e9
        b_h = 1.0e4
        r_g = m_bh * R_G_SUN_CM
        expected_extremal = math.pi * DEFAULT_KAPPA_BZ * C_CM_S * (r_g * r_g) * (b_h * b_h)
        assert math.isclose(
            blandford_znajek_power_erg_s(m_bh, 1.0, b_h),
            expected_extremal,
            rel_tol=1e-14,
        )

        # Canonical blazar SMBH: M = 10^9 Msun, a = 0.9, B_H = 10^4 G -> ~1.71e46 erg/s
        p_blazar = blandford_znajek_power_erg_s(1.0e9, 0.9, 1.0e4)
        assert 1.5e46 < p_blazar < 2.0e46


class TestFrozenSummaries:
    def test_summarize_jet_kinematics(self) -> None:
        summary = summarize_jet_kinematics(0.99, 5.0)
        assert isinstance(summary, RelativisticJetKinematics)
        assert summary.beta == 0.99
        assert summary.viewing_angle_deg == 5.0
        assert summary.spectral_index_alpha == DEFAULT_SPECTRAL_INDEX_ALPHA
        assert summary.continuous_jet is True
        assert summary.gamma == lorentz_factor_from_beta(0.99)
        assert summary.doppler_factor == doppler_factor(0.99, 5.0)
        assert summary.apparent_beta == apparent_superluminal_beta(0.99, 5.0)
        assert summary.min_gamma_for_apparent_beta == min_lorentz_for_beta_app(
            summary.apparent_beta
        )
        assert summary.jet_counterjet_ratio == jet_counterjet_flux_ratio(0.99, 5.0)
        assert summary.flux_boost == beamed_flux_boost(summary.doppler_factor)

        with pytest.raises(FrozenInstanceError):
            summary.beta = 0.5  # type: ignore[misc]

    def test_summarize_blandford_znajek(self) -> None:
        summary = summarize_blandford_znajek(1.0e9, 0.9, 1.0e4)
        assert isinstance(summary, BlandfordZnajekSummary)
        assert summary.gravitational_radius_cm == 1.0e9 * R_G_SUN_CM
        assert summary.horizon_radius_cm > summary.gravitational_radius_cm
        assert summary.horizon_angular_velocity_rad_s > 0.0
        assert summary.horizon_magnetic_flux_maxwell > 0.0
        assert summary.jet_power_erg_s == blandford_znajek_power_erg_s(1.0e9, 0.9, 1.0e4)

        with pytest.raises(FrozenInstanceError):
            summary.spin_a = 0.0  # type: ignore[misc]


class TestInputValidation:
    @pytest.mark.parametrize("bad_beta", [-0.1, 1.0, 1.5, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_beta(self, bad_beta: object) -> None:
        with pytest.raises(ValueError):
            lorentz_factor_from_beta(bad_beta)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            doppler_factor(bad_beta, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            apparent_superluminal_beta(bad_beta, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            jet_counterjet_flux_ratio(bad_beta, 10.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_gamma", [0.999, 0.0, -5.0, math.nan, math.inf, True, False])
    def test_invalid_gamma(self, bad_gamma: object) -> None:
        with pytest.raises(ValueError):
            beta_from_lorentz_factor(bad_gamma)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_angle", [-0.1, 180.1, math.nan, math.inf, True, False])
    def test_invalid_viewing_angle(self, bad_angle: object) -> None:
        with pytest.raises(ValueError):
            doppler_factor(0.5, bad_angle)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            apparent_superluminal_beta(0.5, bad_angle)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            jet_counterjet_flux_ratio(0.5, bad_angle)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_beta_app", [-1e-6, -2.0, math.nan, math.inf, True])
    def test_invalid_beta_app(self, bad_beta_app: object) -> None:
        with pytest.raises(ValueError):
            min_lorentz_for_beta_app(bad_beta_app)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_delta", [0.0, -1.0, math.nan, math.inf, True])
    def test_invalid_doppler_delta(self, bad_delta: object) -> None:
        with pytest.raises(ValueError):
            beamed_flux_boost(bad_delta)  # type: ignore[arg-type]

    def test_invalid_spectral_index_and_continuous_flag(self) -> None:
        with pytest.raises(ValueError):
            jet_counterjet_flux_ratio(0.5, 30.0, spectral_index_alpha=math.nan)
        with pytest.raises(ValueError):
            jet_counterjet_flux_ratio(0.5, 30.0, continuous_jet=1)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            beamed_flux_boost(5.0, spectral_index_alpha=math.inf)
        with pytest.raises(ValueError):
            beamed_flux_boost(5.0, continuous_jet="yes")  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        ("m_bh", "spin_a", "b_h", "kappa"),
        [
            (0.0, 0.5, 1e4, 0.05),
            (-1e8, 0.5, 1e4, 0.05),
            (True, 0.5, 1e4, 0.05),
            (1e8, 1.01, 1e4, 0.05),
            (1e8, -1.01, 1e4, 0.05),
            (1e8, False, 1e4, 0.05),
            (1e8, 0.5, 0.0, 0.05),
            (1e8, 0.5, -1e3, 0.05),
            (1e8, 0.5, 1e4, 0.0),
            (1e8, 0.5, 1e4, -0.05),
            (1e8, math.nan, 1e4, 0.05),
            (1e8, 0.5, math.inf, 0.05),
        ],
    )
    def test_invalid_blandford_znajek_inputs(
        self, m_bh: object, spin_a: object, b_h: object, kappa: object
    ) -> None:
        with pytest.raises(ValueError):
            blandford_znajek_power_erg_s(
                m_bh,  # type: ignore[arg-type]
                spin_a,  # type: ignore[arg-type]
                b_h,  # type: ignore[arg-type]
                kappa_bz=kappa,  # type: ignore[arg-type]
            )
