"""Unit tests for ``cgs_client.galaxy_cosmic_protoplanetary_disks``."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_cosmic_protoplanetary_disks import (
    AU_CM,
    G_CGS,
    JULIAN_YEAR_S,
    K_B_ERG_K,
    M_PROTON_G,
    MYR_S,
    ProtoplanetaryDiskPoint,
    alpha_disk_viscosity_cm2_s,
    disk_aspect_ratio,
    disk_scale_height_au,
    disk_sound_speed_cm_s,
    disk_toomre_q,
    epstein_stokes_number,
    evaluate_protoplanetary_disk,
    fragmentation_limit_stokes,
    irradiated_disk_temperature_k,
    keplerian_omega_s_inv,
    keplerian_velocity_cm_s,
    mmsn_surface_density_g_cm2,
    pebble_radial_drift_cm_s,
    pressure_support_eta,
    viscous_timescale_myr,
    water_snowline_au,
)


class TestMmsnSurfaceDensity:
    """Tests for Hayashi (1981) MMSN power-law surface density."""

    def test_mmsn_1au_benchmark(self) -> None:
        assert mmsn_surface_density_g_cm2(1.0) == pytest.approx(1700.0, rel=1e-12)

    def test_mmsn_radial_power_law_scaling(self) -> None:
        # At r = 4 AU, 4^(-3/2) = 1/8 => 1700 / 8 = 212.5 g cm^-2.
        assert mmsn_surface_density_g_cm2(4.0) == pytest.approx(212.5, rel=1e-12)
        # At r = 0.25 AU, 0.25^(-3/2) = 8 => 13600 g cm^-2.
        assert mmsn_surface_density_g_cm2(0.25) == pytest.approx(13600.0, rel=1e-12)

    def test_mmsn_custom_normalization_and_slope(self) -> None:
        assert mmsn_surface_density_g_cm2(
            10.0,
            sigma_1au=1000.0,
            slope=1.0,
        ) == pytest.approx(100.0, rel=1e-12)
        # Flat disk (slope = 0) and inner-cavity positive gradient (slope < 0).
        assert mmsn_surface_density_g_cm2(5.0, sigma_1au=500.0, slope=0.0) == pytest.approx(
            500.0,
            rel=1e-12,
        )
        assert mmsn_surface_density_g_cm2(2.0, sigma_1au=100.0, slope=-1.0) == pytest.approx(
            200.0,
            rel=1e-12,
        )


class TestIrradiatedTemperatureAndSnowline:
    """Tests for passive flared irradiated disk temperature and water snow line."""

    def test_solar_1au_irradiated_temperature_benchmark(self) -> None:
        t_1au = irradiated_disk_temperature_k(1.0, 1.0, flaring_angle=0.05)
        assert 155.0 < t_1au < 158.0

    def test_temperature_radial_luminosity_and_flaring_scalings(self) -> None:
        t1 = irradiated_disk_temperature_k(1.0, 1.0, flaring_angle=0.05)
        # T ~ r^(-1/2)
        t4 = irradiated_disk_temperature_k(4.0, 1.0, flaring_angle=0.05)
        assert t4 / t1 == pytest.approx(0.5, rel=1e-12)
        # T ~ L^(1/4)
        t_16l = irradiated_disk_temperature_k(1.0, 16.0, flaring_angle=0.05)
        assert t_16l / t1 == pytest.approx(2.0, rel=1e-12)
        # T ~ flaring_angle^(1/4)
        t_16phi = irradiated_disk_temperature_k(1.0, 1.0, flaring_angle=0.8)
        assert t_16phi / t1 == pytest.approx(2.0, rel=1e-12)

    def test_water_snowline_inverts_irradiated_temperature(self) -> None:
        for l_star in (0.1, 1.0, 4.0, 25.0):
            r_snow = water_snowline_au(l_star, t_snow_k=170.0, flaring_angle=0.05)
            t_at_snow = irradiated_disk_temperature_k(r_snow, l_star, flaring_angle=0.05)
            assert t_at_snow == pytest.approx(170.0, rel=1e-12)

    def test_water_snowline_luminosity_scaling(self) -> None:
        # r_snow ~ L_star^(1/2)
        r1 = water_snowline_au(1.0)
        r4 = water_snowline_au(4.0)
        r9 = water_snowline_au(9.0)
        assert r4 / r1 == pytest.approx(2.0, rel=1e-12)
        assert r9 / r1 == pytest.approx(3.0, rel=1e-12)

    def test_water_snowline_temperature_and_flaring_scalings(self) -> None:
        # r_snow ~ T_snow^(-2) and r_snow ~ flaring_angle^(1/2)
        r_ref = water_snowline_au(1.0, t_snow_k=170.0, flaring_angle=0.05)
        r_half_t = water_snowline_au(1.0, t_snow_k=85.0, flaring_angle=0.05)
        r_quad_phi = water_snowline_au(1.0, t_snow_k=170.0, flaring_angle=0.20)
        assert r_half_t / r_ref == pytest.approx(4.0, rel=1e-12)
        assert r_quad_phi / r_ref == pytest.approx(2.0, rel=1e-12)

    def test_blackbody_snowline_near_hayashi_benchmark(self) -> None:
        # flaring_angle = 0.5 yields 16 * pi * sigma_SB * r^2 (spherical blackbody
        # equilibrium: T_1au ~ 278.3 K => r_snow ~ 2.68 AU, matching Hayashi 1981).
        r_bb = water_snowline_au(1.0, t_snow_k=170.0, flaring_angle=0.5)
        assert 2.6 < r_bb < 2.8


class TestThermodynamicsAndKeplerianKinematics:
    """Tests for sound speed, Keplerian orbits, scale height, and aspect ratio."""

    def test_sound_speed_formula_and_scalings(self) -> None:
        t = 150.0
        mu = 2.33
        expected = math.sqrt((K_B_ERG_K * t) / (mu * M_PROTON_G))
        c_s = disk_sound_speed_cm_s(t, mu=mu)
        assert c_s == pytest.approx(expected, rel=1e-12)
        # c_s ~ T^(1/2)
        assert disk_sound_speed_cm_s(4.0 * t, mu=mu) / c_s == pytest.approx(2.0, rel=1e-12)
        # c_s ~ mu^(-1/2)
        assert disk_sound_speed_cm_s(t, mu=4.0 * mu) / c_s == pytest.approx(0.5, rel=1e-12)

    def test_keplerian_omega_and_velocity_1au_solar(self) -> None:
        omega = keplerian_omega_s_inv(1.0, 1.0)
        orbital_period_days = (2.0 * math.pi / omega) / 86400.0
        assert orbital_period_days == pytest.approx(365.256, rel=1e-4)

        v_k = keplerian_velocity_cm_s(1.0, 1.0)
        assert v_k == pytest.approx(omega * AU_CM, rel=1e-12)
        assert v_k / 1.0e5 == pytest.approx(29.785, rel=1e-3)

    def test_keplerian_mass_and_radius_scalings(self) -> None:
        omega_1 = keplerian_omega_s_inv(1.0, 1.0)
        # Omega ~ M^(1/2) r^(-3/2)
        assert keplerian_omega_s_inv(4.0, 1.0) / omega_1 == pytest.approx(0.125, rel=1e-12)
        assert keplerian_omega_s_inv(1.0, 4.0) / omega_1 == pytest.approx(2.0, rel=1e-12)

    def test_scale_height_and_aspect_ratio_consistency(self) -> None:
        r_au = 1.0
        temp_k = 280.0
        m_star = 1.0
        h_au = disk_scale_height_au(r_au, temp_k, m_star)
        h_over_r = disk_aspect_ratio(r_au, temp_k, m_star)
        c_s = disk_sound_speed_cm_s(temp_k)
        v_k = keplerian_velocity_cm_s(r_au, m_star)
        assert h_over_r == pytest.approx(h_au / r_au, rel=1e-12)
        assert h_over_r == pytest.approx(c_s / v_k, rel=1e-12)
        # Classic 1 AU MMSN aspect ratio is ~0.033 at 280 K.
        assert 0.030 < h_over_r < 0.036

    def test_flaring_aspect_ratio_increases_with_radius(self) -> None:
        # With T ~ r^(-1/2), H/r ~ r^(1/4), so 16x radius => 2x aspect ratio.
        t1 = irradiated_disk_temperature_k(1.0, 1.0)
        t16 = irradiated_disk_temperature_k(16.0, 1.0)
        hr1 = disk_aspect_ratio(1.0, t1, 1.0)
        hr16 = disk_aspect_ratio(16.0, t16, 1.0)
        assert hr16 / hr1 == pytest.approx(2.0, rel=1e-12)


class TestViscosityAndViscousTimescale:
    """Tests for Shakura-Sunyaev viscosity and viscous timescale."""

    def test_alpha_viscosity_definition_and_linearity(self) -> None:
        r_au = 5.0
        temp_k = 70.0
        m_star = 1.0
        alpha = 1.0e-3
        nu = alpha_disk_viscosity_cm2_s(alpha, temp_k, r_au, m_star)
        c_s = disk_sound_speed_cm_s(temp_k)
        h_cm = disk_scale_height_au(r_au, temp_k, m_star) * AU_CM
        assert nu == pytest.approx(alpha * c_s * h_cm, rel=1e-12)
        assert alpha_disk_viscosity_cm2_s(10.0 * alpha, temp_k, r_au, m_star) == pytest.approx(
            10.0 * nu,
            rel=1e-12,
        )

    def test_viscous_timescale_definition_and_magnitude(self) -> None:
        r_au = 10.0
        t_k = irradiated_disk_temperature_k(r_au, 1.0)
        nu = alpha_disk_viscosity_cm2_s(1.0e-3, t_k, r_au, 1.0)
        t_myr = viscous_timescale_myr(r_au, nu)
        expected = ((r_au * AU_CM) ** 2 / nu) / MYR_S
        assert t_myr == pytest.approx(expected, rel=1e-12)
        # At 10 AU with alpha = 1e-3, viscous timescale is ~few Myr.
        assert 0.5 < t_myr < 20.0
        assert MYR_S == pytest.approx(1.0e6 * JULIAN_YEAR_S, rel=1e-15)


class TestDustAerodynamicsAndRadialDrift:
    """Tests for Epstein Stokes number, Weidenschilling drift, and fragmentation."""

    def test_epstein_stokes_number_exact_and_scalings(self) -> None:
        st = epstein_stokes_number(0.1, 1.6, 1700.0)
        expected = (math.pi * 1.6 * 0.1) / (2.0 * 1700.0)
        assert st == pytest.approx(expected, rel=1e-12)
        # Linear in grain radius and density, inverse in gas surface density.
        assert epstein_stokes_number(1.0, 1.6, 1700.0) == pytest.approx(10.0 * st, rel=1e-12)
        assert epstein_stokes_number(0.1, 3.2, 1700.0) == pytest.approx(2.0 * st, rel=1e-12)
        assert epstein_stokes_number(0.1, 1.6, 170.0) == pytest.approx(10.0 * st, rel=1e-12)

    def test_weidenschilling_peak_drift_at_stokes_unity(self) -> None:
        eta = 2.0e-3
        v_k = 3.0e6
        v_peak = pebble_radial_drift_cm_s(1.0, eta, v_k)
        # At St = 1, v_r = -eta * v_K and |v_r| is maximal.
        assert v_peak == pytest.approx(-eta * v_k, rel=1e-12)
        for st in (1e-4, 1e-2, 0.2, 0.5, 2.0, 5.0, 100.0):
            assert abs(pebble_radial_drift_cm_s(st, eta, v_k)) < abs(v_peak)

    def test_weidenschilling_reciprocal_stokes_symmetry(self) -> None:
        eta = 1.5e-3
        v_k = 2.98e6
        for st in (1e-5, 1e-3, 0.05, 0.25, 0.7):
            v_lo = pebble_radial_drift_cm_s(st, eta, v_k)
            v_hi = pebble_radial_drift_cm_s(1.0 / st, eta, v_k)
            assert v_lo == pytest.approx(v_hi, rel=1e-12)

    def test_weidenschilling_asymptotic_and_pressure_trap_signs(self) -> None:
        eta = 2.0e-3
        v_k = 3.0e6
        # Small-Stokes limit: v_r ~ -2 * eta * v_K * St
        st_small = 1.0e-6
        assert pebble_radial_drift_cm_s(st_small, eta, v_k) == pytest.approx(
            -2.0 * eta * v_k * st_small,
            rel=1e-10,
        )
        # Large-Stokes limit: v_r ~ -2 * eta * v_K / St
        st_large = 1.0e6
        assert pebble_radial_drift_cm_s(st_large, eta, v_k) == pytest.approx(
            -2.0 * eta * v_k / st_large,
            rel=1e-10,
        )
        # Pressure bump (eta < 0) drives outward drift (v_r > 0); eta = 0 gives zero drift.
        assert pebble_radial_drift_cm_s(0.5, -eta, v_k) > 0.0
        assert pebble_radial_drift_cm_s(0.5, 0.0, v_k) == 0.0

    def test_pressure_support_eta(self) -> None:
        # For MMSN (p = 1.5, q = 0.5), d ln P / d ln r = -3.25 => eta = 1.625 * (H/r)^2.
        h_over_r = 0.04
        eta = pressure_support_eta(h_over_r, -3.25)
        assert eta == pytest.approx(1.625 * h_over_r * h_over_r, rel=1e-12)
        # Positive pressure gradient (pressure bump) gives negative eta.
        assert pressure_support_eta(h_over_r, 2.0) < 0.0

    def test_fragmentation_limit_stokes_analytic_and_calibrated(self) -> None:
        v_frag = 100.0
        alpha = 1.0e-3
        c_s = 7.5e4
        st_frag = fragmentation_limit_stokes(v_frag, alpha, c_s)
        expected = (v_frag * v_frag) / (3.0 * alpha * c_s * c_s)
        assert st_frag == pytest.approx(expected, rel=1e-12)

        # Birnstiel+12 empirical calibration factor f_f = 0.37.
        st_cal = fragmentation_limit_stokes(v_frag, alpha, c_s, calibration_factor=0.37)
        assert st_cal == pytest.approx(0.37 * st_frag, rel=1e-12)

        # 10x higher fragmentation velocity (icy vs silicate) yields 100x larger St_frag.
        st_icy = fragmentation_limit_stokes(1000.0, alpha, c_s)
        assert st_icy / st_frag == pytest.approx(100.0, rel=1e-12)


class TestToomreStability:
    """Tests for Toomre (1964) gravitational stability parameter Q."""

    def test_toomre_q_exact_and_mmsn_stability(self) -> None:
        r_au = 1.0
        t_k = irradiated_disk_temperature_k(r_au, 1.0)
        c_s = disk_sound_speed_cm_s(t_k)
        omega = keplerian_omega_s_inv(r_au, 1.0)
        sigma = mmsn_surface_density_g_cm2(r_au)
        q = disk_toomre_q(c_s, omega, sigma)
        assert q == pytest.approx((c_s * omega) / (math.pi * G_CGS * sigma), rel=1e-12)
        # Standard MMSN at 1 AU is strongly gravitationally stable (Q >> 1).
        assert q > 20.0

    def test_toomre_q_massive_cold_outer_disk_unstable(self) -> None:
        # Very massive, cold outer disk at 50 AU: Q < 1.
        r_au = 50.0
        t_k = irradiated_disk_temperature_k(r_au, 1.0)
        c_s = disk_sound_speed_cm_s(t_k)
        omega = keplerian_omega_s_inv(r_au, 1.0)
        q_unstable = disk_toomre_q(c_s, omega, sigma_gas_g_cm2=500.0)
        assert q_unstable < 1.0


class TestEvaluateProtoplanetaryDisk:
    """Tests for composite ProtoplanetaryDiskPoint evaluator."""

    def test_evaluate_returns_frozen_consistent_bundle(self) -> None:
        pt = evaluate_protoplanetary_disk(10.0)
        assert isinstance(pt, ProtoplanetaryDiskPoint)
        with pytest.raises(dataclasses.FrozenInstanceError):
            pt.r_au = 20.0  # type: ignore[misc]

        assert pt.sigma_gas_g_cm2 == pytest.approx(
            mmsn_surface_density_g_cm2(10.0),
            rel=1e-12,
        )
        assert pt.temperature_k == pytest.approx(
            irradiated_disk_temperature_k(10.0, 1.0),
            rel=1e-12,
        )
        assert pt.sound_speed_cm_s == pytest.approx(
            disk_sound_speed_cm_s(pt.temperature_k),
            rel=1e-12,
        )
        assert pt.keplerian_omega_s_inv == pytest.approx(
            keplerian_omega_s_inv(10.0, 1.0),
            rel=1e-12,
        )
        assert pt.keplerian_velocity_cm_s == pytest.approx(
            keplerian_velocity_cm_s(10.0, 1.0),
            rel=1e-12,
        )
        assert pt.scale_height_au == pytest.approx(
            disk_scale_height_au(10.0, pt.temperature_k, 1.0),
            rel=1e-12,
        )
        assert pt.aspect_ratio == pytest.approx(pt.scale_height_au / 10.0, rel=1e-12)
        assert pt.viscosity_cm2_s == pytest.approx(
            alpha_disk_viscosity_cm2_s(1.0e-3, pt.temperature_k, 10.0, 1.0),
            rel=1e-12,
        )
        assert pt.viscous_timescale_myr == pytest.approx(
            viscous_timescale_myr(10.0, pt.viscosity_cm2_s),
            rel=1e-12,
        )
        assert pt.stokes_number == pytest.approx(
            epstein_stokes_number(0.1, 1.6, pt.sigma_gas_g_cm2),
            rel=1e-12,
        )
        assert pt.radial_drift_cm_s == pytest.approx(
            pebble_radial_drift_cm_s(
                pt.stokes_number,
                pt.pressure_eta,
                pt.keplerian_velocity_cm_s,
            ),
            rel=1e-12,
        )
        assert pt.fragmentation_stokes == pytest.approx(
            fragmentation_limit_stokes(100.0, 1.0e-3, pt.sound_speed_cm_s),
            rel=1e-12,
        )
        assert pt.toomre_q == pytest.approx(
            disk_toomre_q(
                pt.sound_speed_cm_s,
                pt.keplerian_omega_s_inv,
                pt.sigma_gas_g_cm2,
            ),
            rel=1e-12,
        )
        assert pt.water_snowline_au == pytest.approx(water_snowline_au(1.0), rel=1e-12)
        assert pt.radial_drift_cm_s < 0.0
        assert pt.is_gravitationally_stable is True
        assert pt.is_outside_snowline is True

    def test_snowline_and_stability_and_fragmentation_flags(self) -> None:
        inner = evaluate_protoplanetary_disk(0.2, l_star_lsun=1.0)
        assert inner.is_outside_snowline is False

        massive_outer = evaluate_protoplanetary_disk(
            50.0,
            sigma_1au=2.0e5,
            sigma_slope=1.0,
        )
        assert massive_outer.toomre_q < 1.0
        assert massive_outer.is_gravitationally_stable is False

        # Large 10 cm boulder in turbulent disk exceeds silicate fragmentation limit.
        boulder = evaluate_protoplanetary_disk(
            10.0,
            alpha=1.0e-2,
            grain_radius_cm=10.0,
            v_frag_cm_s=100.0,
        )
        assert boulder.is_fragmentation_limited is True

        # Tiny 1 micron dust grain is well below fragmentation limit.
        micron_dust = evaluate_protoplanetary_disk(
            10.0,
            alpha=1.0e-3,
            grain_radius_cm=1.0e-4,
            v_frag_cm_s=100.0,
        )
        assert micron_dust.is_fragmentation_limited is False


class TestInputValidation:
    """Strict validation of non-finite, non-positive, out-of-range, and bool inputs."""

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), float("-inf")])
    def test_mmsn_rejects_invalid_r_and_sigma(self, bad: float) -> None:
        with pytest.raises(ValueError):
            mmsn_surface_density_g_cm2(bad)
        with pytest.raises(ValueError):
            mmsn_surface_density_g_cm2(1.0, sigma_1au=bad)

    @pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf")])
    def test_mmsn_rejects_nonfinite_slope(self, bad: float) -> None:
        with pytest.raises(ValueError):
            mmsn_surface_density_g_cm2(1.0, slope=bad)

    @pytest.mark.parametrize("bad", [0.0, -0.05, 1.01, float("nan"), float("inf")])
    def test_irradiated_temp_and_snowline_reject_bad_flaring_angle(self, bad: float) -> None:
        with pytest.raises(ValueError):
            irradiated_disk_temperature_k(1.0, 1.0, flaring_angle=bad)
        with pytest.raises(ValueError):
            water_snowline_au(1.0, flaring_angle=bad)

    @pytest.mark.parametrize("bad", [0.0, -10.0, float("nan"), float("inf")])
    def test_sound_speed_and_keplerian_reject_invalid(self, bad: float) -> None:
        with pytest.raises(ValueError):
            disk_sound_speed_cm_s(bad)
        with pytest.raises(ValueError):
            disk_sound_speed_cm_s(100.0, mu=bad)
        with pytest.raises(ValueError):
            keplerian_omega_s_inv(bad, 1.0)
        with pytest.raises(ValueError):
            keplerian_omega_s_inv(1.0, bad)
        with pytest.raises(ValueError):
            keplerian_velocity_cm_s(bad, 1.0)
        with pytest.raises(ValueError):
            keplerian_velocity_cm_s(1.0, bad)

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf")])
    def test_viscosity_and_timescale_reject_invalid(self, bad: float) -> None:
        with pytest.raises(ValueError):
            alpha_disk_viscosity_cm2_s(bad, 150.0, 1.0, 1.0)
        with pytest.raises(ValueError):
            viscous_timescale_myr(bad, 1.0e14)
        with pytest.raises(ValueError):
            viscous_timescale_myr(1.0, bad)

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf")])
    def test_stokes_drift_fragmentation_and_toomre_reject_invalid(self, bad: float) -> None:
        with pytest.raises(ValueError):
            epstein_stokes_number(bad, 1.6, 1700.0)
        with pytest.raises(ValueError):
            epstein_stokes_number(0.1, bad, 1700.0)
        with pytest.raises(ValueError):
            epstein_stokes_number(0.1, 1.6, bad)
        with pytest.raises(ValueError):
            pebble_radial_drift_cm_s(bad, 1e-3, 3e6)
        with pytest.raises(ValueError):
            pebble_radial_drift_cm_s(0.1, 1e-3, bad)
        with pytest.raises(ValueError):
            fragmentation_limit_stokes(bad, 1e-3, 1e5)
        with pytest.raises(ValueError):
            fragmentation_limit_stokes(100.0, bad, 1e5)
        with pytest.raises(ValueError):
            fragmentation_limit_stokes(100.0, 1e-3, bad)
        with pytest.raises(ValueError):
            fragmentation_limit_stokes(100.0, 1e-3, 1e5, calibration_factor=bad)
        with pytest.raises(ValueError):
            disk_toomre_q(bad, 2e-7, 1700.0)
        with pytest.raises(ValueError):
            disk_toomre_q(1e5, bad, 1700.0)
        with pytest.raises(ValueError):
            disk_toomre_q(1e5, 2e-7, bad)

    @pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf")])
    def test_drift_and_eta_reject_nonfinite_gradients(self, bad: float) -> None:
        with pytest.raises(ValueError):
            pebble_radial_drift_cm_s(1.0, bad, 3.0e6)
        with pytest.raises(ValueError):
            pressure_support_eta(0.05, bad)

    def test_bool_inputs_rejected(self) -> None:
        with pytest.raises(ValueError):
            mmsn_surface_density_g_cm2(True)
        with pytest.raises(ValueError):
            pebble_radial_drift_cm_s(1.0, True, 3.0e6)
        with pytest.raises(ValueError):
            evaluate_protoplanetary_disk(1.0, alpha=True)
