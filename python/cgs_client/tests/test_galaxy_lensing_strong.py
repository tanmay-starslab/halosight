"""Unit tests for cgs_client.galaxy_lensing_strong."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from cgs_client import galaxy_lensing_strong as gls
from cgs_client import gravitational_lensing as gl


class TestCriticalSurfaceDensity:
    """Tests for critical_surface_density_msun_pc2."""

    def test_canonical_galaxy_lens_benchmark(self) -> None:
        # Typical galaxy-scale lens: D_d = 1000 Mpc, D_s = 1600 Mpc, D_ds = 800 Mpc
        sigma_crit = gls.critical_surface_density_msun_pc2(1000.0, 1600.0, 800.0)
        # Expected ~3.326e3 Msun pc^-2 (within ~5% of the textbook ~3.5e3 Msun pc^-2)
        assert 3200.0 < sigma_crit < 3500.0
        expected = ((gls.C_KMS**2) / (4.0 * math.pi * gls.G_PC_KMS2_MSUN)) * (
            1600.0 / (gls.PC_PER_MPC * 1000.0 * 800.0)
        )
        assert math.isclose(sigma_crit, expected, rel_tol=1e-14)

    def test_matches_gravitational_lensing_kpc2_conversion(self) -> None:
        d_d, d_s, d_ds = 950.0, 1700.0, 900.0
        sigma_pc2 = gls.critical_surface_density_msun_pc2(d_d, d_s, d_ds)
        sigma_kpc2 = gl.critical_surface_density_msun_kpc2(d_d, d_s, d_ds)
        # 1 kpc^2 = 10^6 pc^2
        assert math.isclose(sigma_pc2 * 1.0e6, sigma_kpc2, rel_tol=1e-12)

    def test_distance_scalings(self) -> None:
        base = gls.critical_surface_density_msun_pc2(1000.0, 1600.0, 800.0)
        assert math.isclose(
            gls.critical_surface_density_msun_pc2(2000.0, 1600.0, 800.0),
            0.5 * base,
            rel_tol=1e-14,
        )
        assert math.isclose(
            gls.critical_surface_density_msun_pc2(1000.0, 3200.0, 800.0),
            2.0 * base,
            rel_tol=1e-14,
        )
        assert math.isclose(
            gls.critical_surface_density_msun_pc2(1000.0, 1600.0, 1600.0),
            0.5 * base,
            rel_tol=1e-14,
        )


class TestSISEinsteinRadius:
    """Tests for sis_einstein_radius_arcsec and its inverse."""

    def test_slacs_galaxy_benchmark(self) -> None:
        # sigma_v = 250 km/s, D_ds / D_s = 0.8 -> theta_E ~= 1.442 arcsec
        theta_e = gls.sis_einstein_radius_arcsec(250.0, 800.0, 1000.0)
        assert math.isclose(theta_e, 1.441993, rel_tol=1e-5)

    def test_scaling_and_ratio_invariance(self) -> None:
        base = gls.sis_einstein_radius_arcsec(200.0, 600.0, 1200.0)
        # Scales as sigma_v^2
        doubled_v = gls.sis_einstein_radius_arcsec(400.0, 600.0, 1200.0)
        assert math.isclose(doubled_v, 4.0 * base, rel_tol=1e-14)
        # Depends only on D_ds / D_s
        scaled_d = gls.sis_einstein_radius_arcsec(200.0, 1800.0, 3600.0)
        assert math.isclose(scaled_d, base, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("sigma_v", "d_ds", "d_s"),
        [
            (120.0, 300.0, 1000.0),
            (250.0, 800.0, 1000.0),
            (320.0, 950.0, 1750.0),
            (1000.0, 700.0, 1500.0),
        ],
    )
    def test_round_trip_with_velocity_dispersion_inverse(
        self,
        sigma_v: float,
        d_ds: float,
        d_s: float,
    ) -> None:
        theta_e = gls.sis_einstein_radius_arcsec(sigma_v, d_ds, d_s)
        recovered = gls.sis_velocity_dispersion_from_theta_e_kms(theta_e, d_ds, d_s)
        assert math.isclose(recovered, sigma_v, rel_tol=1e-14)

        theta_e_again = gls.sis_einstein_radius_arcsec(recovered, d_ds, d_s)
        assert math.isclose(theta_e_again, theta_e, rel_tol=1e-14)


class TestPointMassAndEnclosedMass:
    """Tests for point_mass_einstein_radius_arcsec and einstein_enclosed_mass_msun."""

    @pytest.mark.parametrize(
        ("mass_msun", "d_d", "d_s", "d_ds"),
        [
            (1.0, 0.004, 0.008, 0.004),  # Galactic microlensing (~4 kpc / 8 kpc)
            (1.0e11, 1000.0, 1600.0, 800.0),  # Galaxy-scale strong lens
            (5.0e11, 800.0, 1700.0, 1100.0),  # Massive elliptical lens
            (1.0e14, 1200.0, 1800.0, 900.0),  # Galaxy cluster core
        ],
    )
    def test_exact_round_trip(
        self,
        mass_msun: float,
        d_d: float,
        d_s: float,
        d_ds: float,
    ) -> None:
        theta_e = gls.point_mass_einstein_radius_arcsec(mass_msun, d_d, d_s, d_ds)
        recovered_mass = gls.einstein_enclosed_mass_msun(theta_e, d_d, d_s, d_ds)
        assert math.isclose(recovered_mass, mass_msun, rel_tol=1e-13)

        theta_e_again = gls.point_mass_einstein_radius_arcsec(recovered_mass, d_d, d_s, d_ds)
        assert math.isclose(theta_e_again, theta_e, rel_tol=1e-13)

    def test_enclosed_mass_equals_pi_re2_sigma_crit(self) -> None:
        theta_e = 1.35
        d_d, d_s, d_ds = 900.0, 1650.0, 950.0
        sigma_crit = gls.critical_surface_density_msun_pc2(d_d, d_s, d_ds)
        r_e_pc = (theta_e / gls.ARCSEC_PER_RAD) * (d_d * gls.PC_PER_MPC)
        expected_mass = math.pi * r_e_pc * r_e_pc * sigma_crit
        actual_mass = gls.einstein_enclosed_mass_msun(theta_e, d_d, d_s, d_ds)
        assert math.isclose(actual_mass, expected_mass, rel_tol=1e-13)

    def test_sis_enclosed_mass_analytic_identity(self) -> None:
        # For an SIS, projected surface density Sigma(R) = sigma_v^2 / (2 G R),
        # so M(<R_E) = pi * sigma_v^2 * R_E / G.
        sigma_v = 260.0
        d_d, d_s, d_ds = 950.0, 1650.0, 900.0
        theta_e = gls.sis_einstein_radius_arcsec(sigma_v, d_ds, d_s)
        r_e_pc = (theta_e / gls.ARCSEC_PER_RAD) * (d_d * gls.PC_PER_MPC)
        expected_sis_mass = math.pi * (sigma_v**2) * r_e_pc / gls.G_PC_KMS2_MSUN
        actual_mass = gls.einstein_enclosed_mass_msun(theta_e, d_d, d_s, d_ds)
        assert math.isclose(actual_mass, expected_sis_mass, rel_tol=1e-13)

    def test_mass_and_radius_scalings(self) -> None:
        d_d, d_s, d_ds = 1000.0, 1600.0, 800.0
        theta_1 = gls.point_mass_einstein_radius_arcsec(1.0e11, d_d, d_s, d_ds)
        theta_4 = gls.point_mass_einstein_radius_arcsec(4.0e11, d_d, d_s, d_ds)
        assert math.isclose(theta_4, 2.0 * theta_1, rel_tol=1e-14)

        m_1 = gls.einstein_enclosed_mass_msun(1.0, d_d, d_s, d_ds)
        m_2 = gls.einstein_enclosed_mass_msun(2.0, d_d, d_s, d_ds)
        assert math.isclose(m_2, 4.0 * m_1, rel_tol=1e-14)


class TestSISImageMagnifications:
    """Tests for sis_image_magnifications."""

    def test_known_values_and_parity(self) -> None:
        mu_plus, mu_minus = gls.sis_image_magnifications(0.5, 1.0)
        assert math.isclose(mu_plus, 3.0, rel_tol=1e-14)
        assert math.isclose(mu_minus, -1.0, rel_tol=1e-14)
        assert mu_plus > 2.0
        assert mu_minus < 0.0
        assert math.isclose(abs(mu_plus) + abs(mu_minus), 4.0, rel_tol=1e-14)

    @pytest.mark.parametrize("frac", [0.01, 0.1, 0.25, 0.5, 0.9, 0.999])
    def test_universal_sis_identities(self, frac: float) -> None:
        theta_e = 1.5
        beta = frac * theta_e
        mu_plus, mu_minus = gls.sis_image_magnifications(beta, theta_e)
        assert mu_plus > 2.0
        assert mu_minus < 0.0
        assert math.isclose(mu_plus + mu_minus, 2.0, rel_tol=1e-13)
        assert math.isclose(abs(mu_plus) + abs(mu_minus), 2.0 * theta_e / beta, rel_tol=1e-13)

    def test_rejects_boundary_and_single_image_regime(self) -> None:
        with pytest.raises(ValueError, match="beta_arcsec < theta_e_arcsec"):
            gls.sis_image_magnifications(1.0, 1.0)
        with pytest.raises(ValueError, match="beta_arcsec < theta_e_arcsec"):
            gls.sis_image_magnifications(1.5, 1.0)


class TestCrossSectionAndConvergence:
    """Tests for lensing_cross_section_arcsec2 and convergence_kappa."""

    def test_cross_section(self) -> None:
        theta_e = 1.4
        cs = gls.lensing_cross_section_arcsec2(theta_e)
        assert math.isclose(cs, math.pi * theta_e * theta_e, rel_tol=1e-14)
        assert math.isclose(gls.lensing_cross_section_arcsec2(2.0 * theta_e), 4.0 * cs, rel_tol=1e-14)

    def test_convergence_kappa(self) -> None:
        assert gls.convergence_kappa(0.0, 3500.0) == 0.0
        assert math.isclose(gls.convergence_kappa(3500.0, 3500.0), 1.0, rel_tol=1e-14)
        assert math.isclose(gls.convergence_kappa(7000.0, 3500.0), 2.0, rel_tol=1e-14)


class TestFrozenDataclasses:
    """Tests for StrongLensingGeometry and SISLensSummary."""

    def test_strong_lensing_geometry_factory_and_immutability(self) -> None:
        geom = gls.strong_lensing_geometry(1000.0, 1600.0, 800.0)
        assert geom.d_d_mpc == 1000.0
        assert geom.d_s_mpc == 1600.0
        assert geom.d_ds_mpc == 800.0
        assert math.isclose(
            geom.sigma_crit_msun_pc2,
            gls.critical_surface_density_msun_pc2(1000.0, 1600.0, 800.0),
            rel_tol=1e-14,
        )
        with pytest.raises(FrozenInstanceError):
            geom.d_d_mpc = 500.0  # type: ignore[misc]

    def test_strong_lensing_geometry_direct_validation(self) -> None:
        with pytest.raises(ValueError, match="d_d_mpc"):
            gls.StrongLensingGeometry(-1.0, 1600.0, 800.0, 3000.0)
        with pytest.raises(ValueError, match="sigma_crit_msun_pc2"):
            gls.StrongLensingGeometry(1000.0, 1600.0, 800.0, 0.0)

    def test_sis_lens_summary_without_beta(self) -> None:
        summary = gls.sis_lens_summary(250.0, 1000.0, 1600.0, 800.0)
        assert summary.sigma_v_kms == 250.0
        assert math.isclose(
            summary.theta_e_arcsec,
            gls.sis_einstein_radius_arcsec(250.0, 800.0, 1600.0),
            rel_tol=1e-14,
        )
        expected_re_kpc = (summary.theta_e_arcsec / gls.ARCSEC_PER_RAD) * (1000.0 * gls.KPC_PER_MPC)
        assert math.isclose(summary.einstein_radius_kpc, expected_re_kpc, rel_tol=1e-14)
        assert math.isclose(
            summary.enclosed_mass_msun,
            gls.einstein_enclosed_mass_msun(summary.theta_e_arcsec, 1000.0, 1600.0, 800.0),
            rel_tol=1e-14,
        )
        assert math.isclose(
            summary.cross_section_arcsec2,
            gls.lensing_cross_section_arcsec2(summary.theta_e_arcsec),
            rel_tol=1e-14,
        )
        assert summary.mu_plus is None
        assert summary.mu_minus is None
        assert summary.total_magnification is None
        with pytest.raises(FrozenInstanceError):
            summary.sigma_v_kms = 300.0  # type: ignore[misc]

    def test_sis_lens_summary_with_beta(self) -> None:
        summary = gls.sis_lens_summary(250.0, 1000.0, 1600.0, 800.0, beta_arcsec=0.3)
        assert summary.mu_plus is not None
        assert summary.mu_minus is not None
        assert summary.total_magnification is not None
        mu_p, mu_m = gls.sis_image_magnifications(0.3, summary.theta_e_arcsec)
        assert math.isclose(summary.mu_plus, mu_p, rel_tol=1e-14)
        assert math.isclose(summary.mu_minus, mu_m, rel_tol=1e-14)
        assert math.isclose(
            summary.total_magnification,
            2.0 * summary.theta_e_arcsec / 0.3,
            rel_tol=1e-13,
        )


class TestInputValidation:
    """Strict input validation tests across all public functions."""

    @pytest.mark.parametrize(
        "bad",
        [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "100", None],
    )
    def test_rejects_invalid_positive_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            gls.critical_surface_density_msun_pc2(bad, 1600.0, 800.0)
        with pytest.raises(ValueError):
            gls.critical_surface_density_msun_pc2(1000.0, bad, 800.0)
        with pytest.raises(ValueError):
            gls.critical_surface_density_msun_pc2(1000.0, 1600.0, bad)
        with pytest.raises(ValueError):
            gls.sis_einstein_radius_arcsec(bad, 800.0, 1000.0)
        with pytest.raises(ValueError):
            gls.sis_velocity_dispersion_from_theta_e_kms(bad, 800.0, 1000.0)
        with pytest.raises(ValueError):
            gls.point_mass_einstein_radius_arcsec(bad, 1000.0, 1600.0, 800.0)
        with pytest.raises(ValueError):
            gls.einstein_enclosed_mass_msun(bad, 1000.0, 1600.0, 800.0)
        with pytest.raises(ValueError):
            gls.sis_image_magnifications(bad, 1.0)
        with pytest.raises(ValueError):
            gls.sis_image_magnifications(0.5, bad)
        with pytest.raises(ValueError):
            gls.lensing_cross_section_arcsec2(bad)
        with pytest.raises(ValueError):
            gls.convergence_kappa(1000.0, bad)

    @pytest.mark.parametrize(
        "bad",
        [-1.0, math.nan, math.inf, -math.inf, True, False, "100", None],
    )
    def test_convergence_surface_density_validation(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            gls.convergence_kappa(bad, 3500.0)

    def test_accepts_int_inputs(self) -> None:
        sigma_crit = gls.critical_surface_density_msun_pc2(1000, 1600, 800)
        assert sigma_crit > 0.0
        theta_e = gls.sis_einstein_radius_arcsec(250, 800, 1000)
        assert theta_e > 0.0
        assert gls.convergence_kappa(0, 3500) == 0.0
