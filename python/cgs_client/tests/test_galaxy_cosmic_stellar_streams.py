"""Unit tests for cgs_client.galaxy_cosmic_stellar_streams."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_cosmic_stellar_streams as ss


class TestPhysicalConstants:
    """Verify CODATA 2018 / IAU 2012-2015 dynamical constants."""

    def test_gravitational_constant_in_galactic_units(self) -> None:
        # Canonical galactic G ~ 4.300917e-6 kpc (km/s)^2 / M_sun.
        assert math.isclose(ss.G_KPC_KM2_S2_MSUN, 4.30091727e-6, rel_tol=1.0e-6)

    def test_velocity_conversion_km_s_to_kpc_gyr(self) -> None:
        # 1 km/s ~ 1.022712 kpc/Gyr.
        assert math.isclose(ss.KM_S_TO_KPC_GYR, 1.022712165, rel_tol=1.0e-6)

    def test_msun_derived_from_gm_over_g(self) -> None:
        assert math.isclose(ss.MSUN_G, ss.GM_SUN_CGS / ss.G_CGS, rel_tol=1.0e-12)


class TestTidalScaleAndJacobiRadius:
    """Tests for tidal_scale_parameter and jacobi_tidal_radius_kpc."""

    def test_keplerian_default_exact_value(self) -> None:
        # m_prog / (3 * M_enc) = 27e4 / (3 * 9e10) = 1e-6 -> s = 0.01.
        s = ss.tidal_scale_parameter(2.7e5, 9.0e10)
        assert math.isclose(s, 0.01, rel_tol=1.0e-12)

    def test_logarithmic_halo_potential_slope_one(self) -> None:
        # For gamma=1 (flat rotation curve), denominator is 2 * M_enc.
        s_kep = ss.tidal_scale_parameter(1.0e4, 1.0e11, potential_slope=0.0)
        s_log = ss.tidal_scale_parameter(1.0e4, 1.0e11, potential_slope=1.0)
        assert math.isclose(s_log / s_kep, math.pow(1.5, 1.0 / 3.0), rel_tol=1.0e-12)

    def test_mass_and_radius_scaling_laws(self) -> None:
        r1 = ss.jacobi_tidal_radius_kpc(15.0, 1.0e4, 1.5e11)
        # 8x progenitor mass -> 2x tidal radius.
        r_8m = ss.jacobi_tidal_radius_kpc(15.0, 8.0e4, 1.5e11)
        assert math.isclose(r_8m, 2.0 * r1, rel_tol=1.0e-12)
        # 8x enclosed host mass -> 0.5x tidal radius.
        r_8host = ss.jacobi_tidal_radius_kpc(15.0, 1.0e4, 1.2e12)
        assert math.isclose(r_8host, 0.5 * r1, rel_tol=1.0e-12)
        # 2x Galactocentric radius (at fixed M_enc) -> 2x tidal radius.
        r_2rad = ss.jacobi_tidal_radius_kpc(30.0, 1.0e4, 1.5e11)
        assert math.isclose(r_2rad, 2.0 * r1, rel_tol=1.0e-12)

    def test_pal5_gd1_and_orphan_physical_benchmarks(self) -> None:
        # Pal 5-like globular cluster: m ~ 1e4 Msun, R ~ 18.5 kpc, M_enc ~ 1.5e11 Msun.
        r_pal5 = ss.jacobi_tidal_radius_kpc(18.5, 1.0e4, 1.5e11, potential_slope=1.0)
        assert 0.04 < r_pal5 < 0.08  # ~50-60 pc

        # GD-1-like globular cluster: m ~ 2e4 Msun, R ~ 14 kpc, M_enc ~ 1.2e11 Msun.
        r_gd1 = ss.jacobi_tidal_radius_kpc(14.0, 2.0e4, 1.2e11, potential_slope=1.0)
        assert 0.04 < r_gd1 < 0.08

        # Orphan-like dwarf galaxy: m ~ 1e7 Msun, R ~ 30 kpc, M_enc ~ 3e11 Msun.
        r_orphan = ss.jacobi_tidal_radius_kpc(30.0, 1.0e7, 3.0e11, potential_slope=1.0)
        assert 0.5 < r_orphan < 1.0  # ~0.77 kpc
        assert r_orphan > 10.0 * r_pal5


class TestEnergyVelocityWidthAndLength:
    """Tests for energy spread, velocity dispersion, stream width, and angular length."""

    def test_tidal_energy_spread_exact_identity(self) -> None:
        s = ss.tidal_scale_parameter(2.0e4, 1.5e11, potential_slope=1.0)
        v_c = 220.0
        d_e = ss.tidal_energy_spread_km2_s2(2.0e4, 1.5e11, v_c, potential_slope=1.0)
        assert math.isclose(d_e, s * v_c * v_c, rel_tol=1.0e-12)

    def test_tidal_velocity_dispersion_matches_self_gravity(self) -> None:
        # Check sigma_v = sqrt(G * m_prog / r_t) when v_c^2 = G * M_enc / R_gal.
        r_gal = 16.0
        m_prog = 2.5e4
        m_enc = 1.8e11
        v_c = math.sqrt(ss.G_KPC_KM2_S2_MSUN * m_enc / r_gal)
        for gamma in (0.0, 1.0, 2.0):
            r_t = ss.jacobi_tidal_radius_kpc(r_gal, m_prog, m_enc, potential_slope=gamma)
            sig_v = ss.tidal_velocity_dispersion_km_s(m_prog, m_enc, v_c, potential_slope=gamma)
            expected = math.sqrt(ss.G_KPC_KM2_S2_MSUN * m_prog / r_t)
            assert math.isclose(sig_v, expected, rel_tol=1.0e-12)

    def test_stream_width_scales_with_jacobi_radius_and_factor(self) -> None:
        r_t = ss.jacobi_tidal_radius_kpc(15.0, 2.0e4, 1.5e11, potential_slope=1.0)
        w1 = ss.stream_width_kpc(15.0, 2.0e4, 1.5e11, potential_slope=1.0)
        w2 = ss.stream_width_kpc(15.0, 2.0e4, 1.5e11, potential_slope=1.0, width_factor=1.5)
        assert math.isclose(w1, r_t, rel_tol=1.0e-12)
        assert math.isclose(w2, 1.5 * r_t, rel_tol=1.0e-12)

    def test_stream_angular_length_zero_at_t_zero(self) -> None:
        length = ss.stream_angular_length_rad(0.0, 15.0, 220.0, 2.0e4, 1.5e11)
        assert length == 0.0

    def test_stream_angular_length_flat_rotation_curve_exact(self) -> None:
        # For gamma=1, shear=1, both_arms=True: Delta_psi = 4 * s * Omega * t.
        r_gal = 14.0
        v_c = 220.0
        m_prog = 2.0e4
        m_enc = 1.2e11
        age_gyr = 2.0
        s = ss.tidal_scale_parameter(m_prog, m_enc, potential_slope=1.0)
        omega = (v_c * ss.KM_S_TO_KPC_GYR) / r_gal
        expected = 4.0 * s * omega * age_gyr
        got = ss.stream_angular_length_rad(age_gyr, r_gal, v_c, m_prog, m_enc, potential_slope=1.0, both_arms=True)
        assert math.isclose(got, expected, rel_tol=1.0e-12)
        # Single arm is exactly half.
        one_arm = ss.stream_angular_length_rad(age_gyr, r_gal, v_c, m_prog, m_enc, potential_slope=1.0, both_arms=False)
        assert math.isclose(one_arm, 0.5 * got, rel_tol=1.0e-12)

    def test_stream_angular_length_keplerian_and_time_scaling(self) -> None:
        # For gamma=0, shear=3 -> both_arms gives 12 * s * Omega * t.
        r_gal = 20.0
        v_c = 200.0
        m_prog = 1.0e4
        m_enc = 2.0e11
        s = ss.tidal_scale_parameter(m_prog, m_enc, potential_slope=0.0)
        omega = (v_c * ss.KM_S_TO_KPC_GYR) / r_gal
        l1 = ss.stream_angular_length_rad(1.0, r_gal, v_c, m_prog, m_enc, potential_slope=0.0)
        l3 = ss.stream_angular_length_rad(3.0, r_gal, v_c, m_prog, m_enc, potential_slope=0.0)
        assert math.isclose(l1, 12.0 * s * omega, rel_tol=1.0e-12)
        assert math.isclose(l3, 3.0 * l1, rel_tol=1.0e-12)


class TestEpicyclicOverdensitySpacing:
    """Tests for Küpper, Lane & Heggie (2012) epicyclic overdensity spacing."""

    def test_flat_rotation_curve_exact_ratio(self) -> None:
        # For gamma=1 (kappa = sqrt(2) * Omega): y_epi = 2 * sqrt(2) * pi * r_t.
        r_t = ss.jacobi_tidal_radius_kpc(18.5, 1.0e4, 1.5e11, potential_slope=1.0)
        y_epi = ss.epicyclic_overdensity_spacing_kpc(18.5, 1.0e4, 1.5e11, potential_slope=1.0)
        assert math.isclose(y_epi, 2.0 * math.sqrt(2.0) * math.pi * r_t, rel_tol=1.0e-12)

    def test_keplerian_exact_ratio(self) -> None:
        # For gamma=0 (kappa = Omega): y_epi = 12 * pi * r_t.
        r_t = ss.jacobi_tidal_radius_kpc(18.5, 1.0e4, 1.5e11, potential_slope=0.0)
        y_epi = ss.epicyclic_overdensity_spacing_kpc(18.5, 1.0e4, 1.5e11, potential_slope=0.0)
        assert math.isclose(y_epi, 12.0 * math.pi * r_t, rel_tol=1.0e-12)

    def test_spacing_decreases_toward_solid_body_limit(self) -> None:
        y_0 = ss.epicyclic_overdensity_spacing_kpc(15.0, 1.0e4, 1.5e11, potential_slope=0.0)
        y_1 = ss.epicyclic_overdensity_spacing_kpc(15.0, 1.0e4, 1.5e11, potential_slope=1.0)
        y_2 = ss.epicyclic_overdensity_spacing_kpc(15.0, 1.0e4, 1.5e11, potential_slope=2.0)
        y_near3 = ss.epicyclic_overdensity_spacing_kpc(15.0, 1.0e4, 1.5e11, potential_slope=2.99)
        assert y_0 > y_1 > y_2 > y_near3 > 0.0


class TestSubhaloFlybyAndGapEvolution:
    """Tests for Erkal & Belokurov (2015) subhalo impulse and gap dynamics."""

    def test_point_mass_spitzer_impulse_limit(self) -> None:
        m_sub = 1.0e7
        b = 0.5
        w = 200.0
        dv = ss.subhalo_velocity_kick_km_s(m_sub, b, w, plummer_scale_radius_kpc=0.0)
        expected = (2.0 * ss.G_KPC_KM2_S2_MSUN * m_sub) / (w * b)
        assert math.isclose(dv, expected, rel_tol=1.0e-12)

    def test_plummer_softening_peaks_at_b_equals_rs(self) -> None:
        m_sub = 1.0e7
        r_s = 0.4
        w = 250.0
        dv_peak = ss.subhalo_velocity_kick_km_s(m_sub, r_s, w, plummer_scale_radius_kpc=r_s)
        expected_peak = (ss.G_KPC_KM2_S2_MSUN * m_sub) / (w * r_s)
        assert math.isclose(dv_peak, expected_peak, rel_tol=1.0e-12)

        # Strictly smaller for b < r_s and b > r_s.
        dv_inner = ss.subhalo_velocity_kick_km_s(m_sub, 0.2, w, plummer_scale_radius_kpc=r_s)
        dv_outer = ss.subhalo_velocity_kick_km_s(m_sub, 0.8, w, plummer_scale_radius_kpc=r_s)
        assert dv_inner < dv_peak
        assert dv_outer < dv_peak

    def test_plummer_direct_hit_gives_zero_net_perpendicular_kick(self) -> None:
        dv = ss.subhalo_velocity_kick_km_s(1.0e7, 0.0, 200.0, plummer_scale_radius_kpc=0.3)
        assert dv == 0.0

    def test_velocity_kick_mass_and_speed_scaling(self) -> None:
        dv1 = ss.subhalo_velocity_kick_km_s(1.0e7, 0.5, 200.0, plummer_scale_radius_kpc=0.25)
        dv_2m = ss.subhalo_velocity_kick_km_s(2.0e7, 0.5, 200.0, plummer_scale_radius_kpc=0.25)
        dv_2w = ss.subhalo_velocity_kick_km_s(1.0e7, 0.5, 400.0, plummer_scale_radius_kpc=0.25)
        assert math.isclose(dv_2m, 2.0 * dv1, rel_tol=1.0e-12)
        assert math.isclose(dv_2w, 0.5 * dv1, rel_tol=1.0e-12)

    def test_gap_timescale_scaling_and_physical_magnitude(self) -> None:
        t1 = ss.subhalo_gap_timescale_gyr(1.0e7, 0.5, 200.0, plummer_scale_radius_kpc=0.3, potential_slope=1.0)
        # Typical 10^7 M_sun subhalo gives t_gap ~ 0.5 - 1.0 Gyr.
        assert 0.5 < t1 < 1.0
        # 2x mass -> 0.5x timescale; 2x velocity -> 2x timescale.
        t_2m = ss.subhalo_gap_timescale_gyr(2.0e7, 0.5, 200.0, plummer_scale_radius_kpc=0.3, potential_slope=1.0)
        t_2w = ss.subhalo_gap_timescale_gyr(1.0e7, 0.5, 400.0, plummer_scale_radius_kpc=0.3, potential_slope=1.0)
        assert math.isclose(t_2m, 0.5 * t1, rel_tol=1.0e-12)
        assert math.isclose(t_2w, 2.0 * t1, rel_tol=1.0e-12)

    def test_gap_size_identity_and_linear_growth(self) -> None:
        m_sub = 1.0e7
        b = 0.5
        r_s = 0.3
        w = 200.0
        r_gal = 15.0
        t_gap = ss.subhalo_gap_timescale_gyr(m_sub, b, w, plummer_scale_radius_kpc=r_s, potential_slope=1.0)
        # Zero at t = 0.
        assert ss.subhalo_gap_size_rad(0.0, m_sub, b, w, r_gal, plummer_scale_radius_kpc=r_s) == 0.0
        # At t = t_gap, Delta_psi_gap = sqrt(b^2 + r_s^2) / R_gal.
        gap_at_tgap = ss.subhalo_gap_size_rad(t_gap, m_sub, b, w, r_gal, plummer_scale_radius_kpc=r_s)
        assert math.isclose(gap_at_tgap, math.hypot(b, r_s) / r_gal, rel_tol=1.0e-12)
        # Linear growth in time.
        gap_2x = ss.subhalo_gap_size_rad(2.0 * t_gap, m_sub, b, w, r_gal, plummer_scale_radius_kpc=r_s)
        assert math.isclose(gap_2x, 2.0 * gap_at_tgap, rel_tol=1.0e-12)
        # Physical benchmark: 1 Gyr after 10^7 M_sun impact -> ~2-4 deg gap.
        gap_1gyr_deg = math.degrees(ss.subhalo_gap_size_rad(1.0, m_sub, b, w, r_gal, plummer_scale_radius_kpc=r_s))
        assert 1.5 < gap_1gyr_deg < 5.0


class TestStreamOrbitMisalignment:
    """Tests for Sanders & Binney (2013) action-angle misalignment."""

    def test_parallel_and_antiparallel_vectors_give_zero(self) -> None:
        omega = (25.0, 18.0, 21.0)
        assert math.isclose(
            ss.stream_orbit_misalignment_rad(omega, (50.0, 36.0, 42.0)),
            0.0,
            abs_tol=1.0e-7,
        )
        assert math.isclose(
            ss.stream_orbit_misalignment_rad(omega, (-25.0, -18.0, -21.0)),
            0.0,
            abs_tol=1.0e-7,
        )

    def test_orthogonal_vectors_give_half_pi(self) -> None:
        phi = ss.stream_orbit_misalignment_rad((1.0, 0.0, 0.0), (0.0, 1.0, 0.0))
        assert math.isclose(phi, 0.5 * math.pi, rel_tol=1.0e-12)

    def test_known_angle_and_small_mw_misalignment(self) -> None:
        # 45 degrees exactly in 2D.
        phi_45 = ss.stream_orbit_misalignment_rad((1.0, 0.0), (1.0, 1.0))
        assert math.isclose(phi_45, 0.25 * math.pi, rel_tol=1.0e-12)
        # Small realistic misalignment (~2 degrees).
        angle = math.radians(2.0)
        phi_small = ss.stream_orbit_misalignment_rad((1.0, 0.0, 0.0), (math.cos(angle), math.sin(angle), 0.0))
        assert math.isclose(phi_small, angle, rel_tol=1.0e-10)

    def test_scale_invariance(self) -> None:
        a = (12.3, -4.5, 6.7)
        b = (11.8, -3.9, 7.1)
        phi1 = ss.stream_orbit_misalignment_rad(a, b)
        phi2 = ss.stream_orbit_misalignment_rad(tuple(3.7 * x for x in a), tuple(-0.25 * y for y in b))
        assert math.isclose(phi1, phi2, rel_tol=1.0e-12)


class TestSummaryEvaluators:
    """Tests for StellarStreamSummary and SubhaloImpactSummary."""

    def test_evaluate_stellar_stream_consistency_and_frozen(self) -> None:
        summary = ss.evaluate_stellar_stream(
            galactocentric_radius_kpc=14.0,
            circular_velocity_km_s=220.0,
            progenitor_mass_msun=2.0e4,
            enclosed_host_mass_msun=1.2e11,
            age_gyr=2.5,
            potential_slope=1.0,
            width_factor=1.2,
        )
        assert isinstance(summary, ss.StellarStreamSummary)
        assert math.isclose(
            summary.jacobi_tidal_radius_kpc,
            ss.jacobi_tidal_radius_kpc(14.0, 2.0e4, 1.2e11, potential_slope=1.0),
            rel_tol=1.0e-12,
        )
        assert math.isclose(
            summary.stream_width_kpc,
            1.2 * summary.jacobi_tidal_radius_kpc,
            rel_tol=1.0e-12,
        )
        assert math.isclose(
            summary.epicyclic_overdensity_spacing_kpc,
            ss.epicyclic_overdensity_spacing_kpc(14.0, 2.0e4, 1.2e11, potential_slope=1.0),
            rel_tol=1.0e-12,
        )
        as_dict = summary.to_dict()
        assert len(as_dict) == 13
        assert all(isinstance(v, float) and math.isfinite(v) for v in as_dict.values())
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.age_gyr = 5.0  # type: ignore[misc]

    def test_evaluate_subhalo_impact_consistency_and_density_ratio(self) -> None:
        t_gap = ss.subhalo_gap_timescale_gyr(1.0e7, 0.5, 200.0, plummer_scale_radius_kpc=0.3, potential_slope=1.0)
        summary = ss.evaluate_subhalo_impact(
            subhalo_mass_msun=1.0e7,
            impact_parameter_kpc=0.5,
            relative_velocity_km_s=200.0,
            galactocentric_radius_kpc=15.0,
            time_since_impact_gyr=t_gap,
            plummer_scale_radius_kpc=0.3,
            potential_slope=1.0,
        )
        assert isinstance(summary, ss.SubhaloImpactSummary)
        assert math.isclose(summary.gap_timescale_gyr, t_gap, rel_tol=1.0e-12)
        assert math.isclose(summary.central_density_ratio, 0.5, rel_tol=1.0e-12)
        as_dict = summary.to_dict()
        assert len(as_dict) == 11
        assert all(isinstance(v, float) and math.isfinite(v) for v in as_dict.values())

        # At t = 0, central density ratio is 1.0 and gap size is 0.0.
        s0 = ss.evaluate_subhalo_impact(1.0e7, 0.5, 200.0, 15.0, 0.0, plummer_scale_radius_kpc=0.3)
        assert s0.central_density_ratio == 1.0
        assert s0.gap_size_rad == 0.0
        with pytest.raises(dataclasses.FrozenInstanceError):
            s0.gap_size_rad = 1.0  # type: ignore[misc]


class TestValidationAndEdgeCases:
    """Verify strict finite-input and physical-bound validation."""

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf])
    def test_tidal_scale_rejects_invalid_masses(self, bad: float) -> None:
        with pytest.raises(ValueError):
            ss.tidal_scale_parameter(bad, 1.0e11)
        with pytest.raises(ValueError):
            ss.tidal_scale_parameter(1.0e4, bad)

    @pytest.mark.parametrize("bad_slope", [-0.1, 3.0, 3.5, math.nan, math.inf])
    def test_potential_slope_bounds(self, bad_slope: float) -> None:
        with pytest.raises(ValueError):
            ss.tidal_scale_parameter(1.0e4, 1.0e11, potential_slope=bad_slope)
        with pytest.raises(ValueError):
            ss.epicyclic_overdensity_spacing_kpc(15.0, 1.0e4, 1.0e11, potential_slope=bad_slope)

    @pytest.mark.parametrize("bad", [0.0, -5.0, math.nan, math.inf])
    def test_jacobi_radius_and_width_reject_invalid_radius_or_factor(self, bad: float) -> None:
        with pytest.raises(ValueError):
            ss.jacobi_tidal_radius_kpc(bad, 1.0e4, 1.0e11)
        with pytest.raises(ValueError):
            ss.stream_width_kpc(15.0, 1.0e4, 1.0e11, width_factor=bad)

    @pytest.mark.parametrize("bad", [0.0, -100.0, math.nan, math.inf])
    def test_energy_and_velocity_dispersion_reject_invalid_vc(self, bad: float) -> None:
        with pytest.raises(ValueError):
            ss.tidal_energy_spread_km2_s2(1.0e4, 1.0e11, bad)
        with pytest.raises(ValueError):
            ss.tidal_velocity_dispersion_km_s(1.0e4, 1.0e11, bad)

    @pytest.mark.parametrize("bad_t", [-0.1, math.nan, math.inf])
    def test_stream_length_and_gap_size_reject_invalid_time(self, bad_t: float) -> None:
        with pytest.raises(ValueError):
            ss.stream_angular_length_rad(bad_t, 15.0, 220.0, 1.0e4, 1.0e11)
        with pytest.raises(ValueError):
            ss.subhalo_gap_size_rad(bad_t, 1.0e7, 0.5, 200.0, 15.0)

    def test_subhalo_singular_direct_hit_raises(self) -> None:
        with pytest.raises(ValueError, match="cannot both be zero"):
            ss.subhalo_velocity_kick_km_s(1.0e7, 0.0, 200.0, plummer_scale_radius_kpc=0.0)
        with pytest.raises(ValueError, match="cannot both be zero"):
            ss.subhalo_gap_timescale_gyr(1.0e7, 0.0, 200.0, plummer_scale_radius_kpc=0.0)
        with pytest.raises(ValueError, match="cannot both be zero"):
            ss.subhalo_gap_size_rad(1.0, 1.0e7, 0.0, 200.0, 15.0, plummer_scale_radius_kpc=0.0)

    @pytest.mark.parametrize("bad", [-0.1, math.nan, math.inf])
    def test_subhalo_rejects_negative_or_nonfinite_b_and_rs(self, bad: float) -> None:
        with pytest.raises(ValueError):
            ss.subhalo_velocity_kick_km_s(1.0e7, bad, 200.0, plummer_scale_radius_kpc=0.3)
        with pytest.raises(ValueError):
            ss.subhalo_velocity_kick_km_s(1.0e7, 0.5, 200.0, plummer_scale_radius_kpc=bad)

    def test_misalignment_rejects_invalid_vectors(self) -> None:
        with pytest.raises(ValueError):
            ss.stream_orbit_misalignment_rad((1.0,), (1.0,))
        with pytest.raises(ValueError):
            ss.stream_orbit_misalignment_rad((1.0, 2.0), (1.0, 2.0, 3.0))
        with pytest.raises(ValueError):
            ss.stream_orbit_misalignment_rad((0.0, 0.0, 0.0), (1.0, 0.0, 0.0))
        with pytest.raises(ValueError):
            ss.stream_orbit_misalignment_rad((1.0, 0.0, 0.0), (0.0, 0.0, 0.0))
        with pytest.raises(ValueError):
            ss.stream_orbit_misalignment_rad((math.nan, 1.0), (1.0, 0.0))
        with pytest.raises(ValueError):
            ss.stream_orbit_misalignment_rad((1.0, 0.0), (1.0, math.inf))
