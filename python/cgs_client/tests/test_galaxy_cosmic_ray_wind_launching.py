"""Unit tests for cgs_client.galaxy_cosmic_ray_wind_launching."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_cosmic_ray_wind_launching import (
    C_CM_S,
    JULIAN_YEAR_S,
    KM_CM,
    KPC_CM,
    MSUN_G,
    CosmicRayWindLaunchSummary,
    classify_cr_transport_regime,
    cosmic_ray_wind_launch_summary,
    cr_eddington_flux_from_opacity_cgs,
    cr_eddington_ratio,
    cr_effective_opacity_cm2_g,
    cr_injection_flux_from_sigma_sfr_cgs,
    cr_pressure_scale_height_kpc,
    cr_streaming_diffusion_peclet,
    cr_wind_mass_loading_streaming_limit,
    socrates08_cr_eddington_flux_cgs,
)


class TestPecletAndRegime:
    """Tests for CR streaming-vs-diffusion Peclet number and classification."""

    def test_peclet_exact_formula(self) -> None:
        v_a_kms = 30.0
        h_kpc = 1.0
        d_cr = 3.0e28
        expected = (v_a_kms * KM_CM) * (h_kpc * KPC_CM) / d_cr
        pe = cr_streaming_diffusion_peclet(v_a_kms, h_kpc, d_cr)
        assert math.isclose(pe, expected, rel_tol=1e-12)
        assert math.isclose(pe, 0.3085677581491367, rel_tol=1e-12)

    def test_peclet_scaling_relations(self) -> None:
        base = cr_streaming_diffusion_peclet(50.0, 2.0, 1.0e28)
        assert math.isclose(
            cr_streaming_diffusion_peclet(100.0, 2.0, 1.0e28),
            2.0 * base,
            rel_tol=1e-12,
        )
        assert math.isclose(
            cr_streaming_diffusion_peclet(50.0, 6.0, 1.0e28),
            3.0 * base,
            rel_tol=1e-12,
        )
        assert math.isclose(
            cr_streaming_diffusion_peclet(50.0, 2.0, 4.0e28),
            0.25 * base,
            rel_tol=1e-12,
        )

    def test_classify_transport_regime_defaults(self) -> None:
        assert classify_cr_transport_regime(0.1) == "diffusion_dominated"
        assert classify_cr_transport_regime(0.4999) == "diffusion_dominated"
        assert classify_cr_transport_regime(0.5) == "transitional"
        assert classify_cr_transport_regime(1.0) == "transitional"
        assert classify_cr_transport_regime(2.0) == "transitional"
        assert classify_cr_transport_regime(2.0001) == "streaming_dominated"
        assert classify_cr_transport_regime(15.0) == "streaming_dominated"

    def test_classify_transport_regime_custom_thresholds(self) -> None:
        assert (
            classify_cr_transport_regime(0.9, low_threshold=1.0, high_threshold=1.0)
            == "diffusion_dominated"
        )
        assert (
            classify_cr_transport_regime(1.0, low_threshold=1.0, high_threshold=1.0)
            == "transitional"
        )
        assert (
            classify_cr_transport_regime(1.1, low_threshold=1.0, high_threshold=1.0)
            == "streaming_dominated"
        )

    def test_classify_invalid_threshold_order(self) -> None:
        with pytest.raises(ValueError, match="low_threshold"):
            classify_cr_transport_regime(1.0, low_threshold=3.0, high_threshold=1.0)


class TestSocrates08EddingtonLimit:
    """Tests for Socrates+08 CR Eddington flux, opacity, and Eddington ratio."""

    def test_socrates08_eddington_flux_exact(self) -> None:
        d_cr = 3.0e28
        rho = 1.0e-24
        g = 1.0e-8
        f_edd = socrates08_cr_eddington_flux_cgs(d_cr, rho, g)
        assert math.isclose(f_edd, 9.0e-4, rel_tol=1e-12)

    def test_effective_opacity_and_radiative_identity(self) -> None:
        d_cr = 2.5e28
        rho = 3.2e-25
        g = 4.5e-9
        kappa_cr = cr_effective_opacity_cm2_g(d_cr, rho)
        assert math.isclose(kappa_cr, C_CM_S / (3.0 * d_cr * rho), rel_tol=1e-12)

        f_edd_diff = socrates08_cr_eddington_flux_cgs(d_cr, rho, g)
        f_edd_opac = cr_eddington_flux_from_opacity_cgs(g, kappa_cr)
        assert math.isclose(f_edd_diff, f_edd_opac, rel_tol=1e-12)

    def test_cr_eddington_ratio(self) -> None:
        assert math.isclose(cr_eddington_ratio(5.0e-4, 5.0e-4), 1.0, rel_tol=1e-12)
        assert math.isclose(cr_eddington_ratio(1.5e-3, 5.0e-4), 3.0, rel_tol=1e-12)
        assert math.isclose(cr_eddington_ratio(2.5e-4, 5.0e-4), 0.5, rel_tol=1e-12)


class TestQuataert22MassLoading:
    """Tests for Quataert+22 CR wind mass-loading upper limit."""

    def test_mass_loading_reference_value(self) -> None:
        # eps_cr = 0.1, v_esc = 300 km/s, E_SN / Msun = 1e49 erg/Msun, f_loss = 0
        eta = cr_wind_mass_loading_streaming_limit(0.10, 300.0)
        expected = (2.0 * 0.10 * (1.0e49 / MSUN_G)) / ((300.0 * KM_CM) ** 2)
        assert math.isclose(eta, expected, rel_tol=1e-12)
        assert 1.1 < eta < 1.15

    def test_mass_loading_inverse_square_vesc_scaling(self) -> None:
        eta_100 = cr_wind_mass_loading_streaming_limit(0.10, 100.0)
        eta_200 = cr_wind_mass_loading_streaming_limit(0.10, 200.0)
        eta_500 = cr_wind_mass_loading_streaming_limit(0.10, 500.0)
        assert math.isclose(eta_100 / eta_200, 4.0, rel_tol=1e-12)
        assert math.isclose(eta_100 / eta_500, 25.0, rel_tol=1e-12)

    def test_mass_loading_loss_and_efficiency_scaling(self) -> None:
        eta_no_loss = cr_wind_mass_loading_streaming_limit(0.10, 300.0, f_loss=0.0)
        eta_half_loss = cr_wind_mass_loading_streaming_limit(0.10, 300.0, f_loss=0.5)
        eta_double_eps = cr_wind_mass_loading_streaming_limit(0.20, 300.0, f_loss=0.0)
        eta_double_esn = cr_wind_mass_loading_streaming_limit(
            0.10, 300.0, e_sn_per_msun_erg=2.0e49
        )
        assert math.isclose(eta_half_loss, 0.5 * eta_no_loss, rel_tol=1e-12)
        assert math.isclose(eta_double_eps, 2.0 * eta_no_loss, rel_tol=1e-12)
        assert math.isclose(eta_double_esn, 2.0 * eta_no_loss, rel_tol=1e-12)

    def test_mass_loading_boundary_values(self) -> None:
        # eps = 1.0 and f_loss = 0.0 are valid closed boundaries
        eta = cr_wind_mass_loading_streaming_limit(1.0, 300.0, f_loss=0.0)
        assert eta > 0.0


class TestScaleHeightAndInjectionFlux:
    """Tests for CR pressure scale height and disk CR injection flux."""

    def test_cr_pressure_scale_height_exact(self) -> None:
        p_cr = 1.0e-12
        rho = 1.0e-26
        g = 1.0e-8
        h_kpc = cr_pressure_scale_height_kpc(p_cr, rho, g)
        expected = (p_cr / (rho * g)) / KPC_CM
        assert math.isclose(h_kpc, expected, rel_tol=1e-12)
        assert 3.2 < h_kpc < 3.3

    def test_cr_injection_flux_one_sided_disk(self) -> None:
        sigma_sfr = 1.0
        eps_cr = 0.10
        e_sn = 1.0e49
        flux = cr_injection_flux_from_sigma_sfr_cgs(
            sigma_sfr, eps_cr=eps_cr, e_sn_per_msun_erg=e_sn
        )
        expected = 0.5 * eps_cr * (sigma_sfr / (JULIAN_YEAR_S * KPC_CM * KPC_CM)) * e_sn
        assert math.isclose(flux, expected, rel_tol=1e-12)
        assert 1.6e-3 < flux < 1.7e-3

    def test_cr_injection_flux_linearity(self) -> None:
        f1 = cr_injection_flux_from_sigma_sfr_cgs(0.01, eps_cr=0.10)
        f2 = cr_injection_flux_from_sigma_sfr_cgs(0.10, eps_cr=0.10)
        f3 = cr_injection_flux_from_sigma_sfr_cgs(0.01, eps_cr=0.20)
        assert math.isclose(f2, 10.0 * f1, rel_tol=1e-12)
        assert math.isclose(f3, 2.0 * f1, rel_tol=1e-12)


class TestSummaryDataclass:
    """Tests for CosmicRayWindLaunchSummary and summary helper."""

    def test_starburst_launches_wind_and_milky_way_sub_eddington(self) -> None:
        mw = cosmic_ray_wind_launch_summary(
            sigma_sfr_msun_yr_kpc2=3.0e-3,
            rho_g_cm3=1.0e-24,
            g_accel_cm_s2=1.0e-8,
            diffusion_cm2_s=3.0e28,
            v_alfven_kms=30.0,
            p_cr_cgs=1.0e-12,
            v_esc_kms=500.0,
        )
        assert isinstance(mw, CosmicRayWindLaunchSummary)
        assert mw.cr_eddington_ratio < 1.0
        assert mw.launches_cr_wind is False
        assert mw.transport_regime == "diffusion_dominated"

        sb = cosmic_ray_wind_launch_summary(
            sigma_sfr_msun_yr_kpc2=1.0,
            rho_g_cm3=1.0e-24,
            g_accel_cm_s2=1.0e-8,
            diffusion_cm2_s=3.0e28,
            v_alfven_kms=100.0,
            p_cr_cgs=1.0e-10,
            v_esc_kms=300.0,
        )
        assert sb.cr_eddington_ratio > 1.0
        assert sb.launches_cr_wind is True
        assert sb.transport_regime == "streaming_dominated"
        assert math.isclose(
            sb.cr_eddington_flux_cgs,
            cr_eddington_flux_from_opacity_cgs(1.0e-8, sb.cr_effective_opacity_cm2_g),
            rel_tol=1e-12,
        )

    def test_summary_is_frozen(self) -> None:
        summary = cosmic_ray_wind_launch_summary(
            sigma_sfr_msun_yr_kpc2=0.5,
            rho_g_cm3=1.0e-24,
            g_accel_cm_s2=1.0e-8,
            diffusion_cm2_s=3.0e28,
            v_alfven_kms=50.0,
            p_cr_cgs=1.0e-11,
            v_esc_kms=300.0,
        )
        with pytest.raises(FrozenInstanceError):
            summary.launches_cr_wind = False  # type: ignore[misc]


class TestInputValidation:
    """Strict validation of non-positive, non-finite, out-of-range, and bool inputs."""

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf])
    def test_reject_non_positive_or_non_finite(self, bad: float) -> None:
        with pytest.raises(ValueError):
            cr_streaming_diffusion_peclet(bad, 1.0, 1.0e28)
        with pytest.raises(ValueError):
            cr_streaming_diffusion_peclet(30.0, bad, 1.0e28)
        with pytest.raises(ValueError):
            cr_streaming_diffusion_peclet(30.0, 1.0, bad)
        with pytest.raises(ValueError):
            classify_cr_transport_regime(bad)
        with pytest.raises(ValueError):
            socrates08_cr_eddington_flux_cgs(bad, 1.0e-24, 1.0e-8)
        with pytest.raises(ValueError):
            socrates08_cr_eddington_flux_cgs(1.0e28, bad, 1.0e-8)
        with pytest.raises(ValueError):
            socrates08_cr_eddington_flux_cgs(1.0e28, 1.0e-24, bad)
        with pytest.raises(ValueError):
            cr_effective_opacity_cm2_g(bad, 1.0e-24)
        with pytest.raises(ValueError):
            cr_effective_opacity_cm2_g(1.0e28, bad)
        with pytest.raises(ValueError):
            cr_eddington_flux_from_opacity_cgs(bad, 1.0)
        with pytest.raises(ValueError):
            cr_eddington_flux_from_opacity_cgs(1.0e-8, bad)
        with pytest.raises(ValueError):
            cr_eddington_ratio(bad, 1.0)
        with pytest.raises(ValueError):
            cr_eddington_ratio(1.0, bad)
        with pytest.raises(ValueError):
            cr_wind_mass_loading_streaming_limit(0.1, bad)
        with pytest.raises(ValueError):
            cr_wind_mass_loading_streaming_limit(0.1, 300.0, e_sn_per_msun_erg=bad)
        with pytest.raises(ValueError):
            cr_pressure_scale_height_kpc(bad, 1.0e-24, 1.0e-8)
        with pytest.raises(ValueError):
            cr_pressure_scale_height_kpc(1.0e-12, bad, 1.0e-8)
        with pytest.raises(ValueError):
            cr_pressure_scale_height_kpc(1.0e-12, 1.0e-24, bad)
        with pytest.raises(ValueError):
            cr_injection_flux_from_sigma_sfr_cgs(bad)
        with pytest.raises(ValueError):
            cr_injection_flux_from_sigma_sfr_cgs(1.0, e_sn_per_msun_erg=bad)

    @pytest.mark.parametrize("bad_eps", [0.0, -0.1, 1.01, math.nan, math.inf])
    def test_reject_invalid_cr_efficiency(self, bad_eps: float) -> None:
        with pytest.raises(ValueError):
            cr_wind_mass_loading_streaming_limit(bad_eps, 300.0)
        with pytest.raises(ValueError):
            cr_injection_flux_from_sigma_sfr_cgs(1.0, eps_cr=bad_eps)

    @pytest.mark.parametrize("bad_loss", [-0.01, 1.0, 1.5, math.nan, math.inf])
    def test_reject_invalid_f_loss(self, bad_loss: float) -> None:
        with pytest.raises(ValueError):
            cr_wind_mass_loading_streaming_limit(0.1, 300.0, f_loss=bad_loss)

    @pytest.mark.parametrize("bad_type", [True, False, "1.0", None])
    def test_reject_booleans_and_non_numbers(self, bad_type: object) -> None:
        with pytest.raises(TypeError):
            cr_streaming_diffusion_peclet(bad_type, 1.0, 1.0e28)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            classify_cr_transport_regime(bad_type)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            socrates08_cr_eddington_flux_cgs(bad_type, 1.0e-24, 1.0e-8)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            cr_eddington_ratio(bad_type, 1.0)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            cr_wind_mass_loading_streaming_limit(bad_type, 300.0)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            cr_wind_mass_loading_streaming_limit(
                0.1, 300.0, f_loss=bad_type  # type: ignore[arg-type]
            )
        with pytest.raises(TypeError):
            cr_pressure_scale_height_kpc(bad_type, 1.0e-24, 1.0e-8)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            cr_injection_flux_from_sigma_sfr_cgs(bad_type)  # type: ignore[arg-type]
