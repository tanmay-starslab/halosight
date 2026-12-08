"""Tests for cgs_client.stellar_remnants (white dwarfs, neutron stars & Kerr BHs)."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import stellar_remnants as sr


class TestWhiteDwarfs:
    def test_chandrasekhar_mass_canonical_mu2(self) -> None:
        m_ch = sr.chandrasekhar_mass_msun()
        assert math.isclose(m_ch, 1.4575, rel_tol=1e-12)

    def test_chandrasekhar_mass_scales_inverse_square_mu_e(self) -> None:
        m1 = sr.chandrasekhar_mass_msun(1.0)
        m2 = sr.chandrasekhar_mass_msun(2.0)
        assert math.isclose(m1, 5.83, rel_tol=1e-12)
        assert math.isclose(m1 / m2, 4.0, rel_tol=1e-12)

    def test_white_dwarf_radius_canonical_06msun(self) -> None:
        # 0.6 M_sun CO white dwarf: R ~ 8730 km (~1.37 R_earth)
        r_km = sr.white_dwarf_radius_km(0.6, mu_e=2.0)
        x = 0.6 / 1.4575
        expected = 7795.0 * math.sqrt(x ** (-2.0 / 3.0) - x ** (2.0 / 3.0))
        assert math.isclose(r_km, expected, rel_tol=1e-12)
        assert 8500.0 < r_km < 9000.0

    def test_white_dwarf_radius_monotonic_decreasing_with_mass(self) -> None:
        masses = [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.45]
        radii = [sr.white_dwarf_radius_km(m) for m in masses]
        assert all(r1 > r2 for r1, r2 in zip(radii, radii[1:]))

    def test_white_dwarf_radius_nonrelativistic_scaling(self) -> None:
        # For M << M_Ch, R ~ M^{-1/3}
        r_low = sr.white_dwarf_radius_km(1.0e-4)
        r_higher = sr.white_dwarf_radius_km(8.0e-4)
        assert math.isclose(r_low / r_higher, 2.0, rel_tol=2e-3)

    def test_white_dwarf_radius_vanishes_near_chandrasekhar(self) -> None:
        m_ch = sr.chandrasekhar_mass_msun(2.0)
        r_near = sr.white_dwarf_radius_km(m_ch * (1.0 - 1.0e-6), mu_e=2.0)
        assert 0.0 < r_near < 15.0

    def test_white_dwarf_radius_mu_e_scaling(self) -> None:
        # At fixed M/M_Ch, R scales inversely with mu_e
        m_ch_2 = sr.chandrasekhar_mass_msun(2.0)
        m_ch_1 = sr.chandrasekhar_mass_msun(1.0)
        r_2 = sr.white_dwarf_radius_km(0.5 * m_ch_2, mu_e=2.0)
        r_1 = sr.white_dwarf_radius_km(0.5 * m_ch_1, mu_e=1.0)
        assert math.isclose(r_1 / r_2, 2.0, rel_tol=1e-12)

    def test_mestel_cooling_luminosity(self) -> None:
        l_ref = sr.mestel_cooling_luminosity_lsun(1.0, 1.0, mean_atomic_weight=12.0)
        assert math.isclose(l_ref, 2.0e-3, rel_tol=1e-12)
        # L ~ M * A^{-7/5} * t^{-7/5}
        l_double_mass = sr.mestel_cooling_luminosity_lsun(2.0, 1.0)
        assert math.isclose(l_double_mass / l_ref, 2.0, rel_tol=1e-12)
        l_older = sr.mestel_cooling_luminosity_lsun(1.0, 2.0)
        assert math.isclose(l_older / l_ref, 2.0 ** (-1.4), rel_tol=1e-12)
        l_he = sr.mestel_cooling_luminosity_lsun(1.0, 1.0, mean_atomic_weight=4.0)
        assert math.isclose(l_he / l_ref, 3.0 ** 1.4, rel_tol=1e-12)


class TestSchwarzschildAndCompactness:
    def test_schwarzschild_radius_solar_mass(self) -> None:
        r_s = sr.schwarzschild_radius_km(1.0)
        assert math.isclose(r_s, 2.9532500765, rel_tol=1e-8)

    def test_schwarzschild_radius_linear_in_mass(self) -> None:
        assert math.isclose(
            sr.schwarzschild_radius_km(10.0),
            10.0 * sr.schwarzschild_radius_km(1.0),
            rel_tol=1e-12,
        )

    def test_compactness_parameter_values(self) -> None:
        # At R = r_s, compactness = 0.5
        r_s = sr.schwarzschild_radius_km(1.4)
        assert math.isclose(sr.compactness_parameter(1.4, r_s), 0.5, rel_tol=1e-12)
        # Canonical 1.4 M_sun, 12 km neutron star: C ~ 0.1723
        c_ns = sr.compactness_parameter(1.4, 12.0)
        assert math.isclose(c_ns, r_s / 24.0, rel_tol=1e-12)
        assert 0.17 < c_ns < 0.175

    def test_gravitational_redshift_exact_and_weak_field(self) -> None:
        # At R = 2 r_s: z = (1 - 1/2)^{-1/2} - 1 = sqrt(2) - 1
        r_s = sr.schwarzschild_radius_km(1.0)
        z_strong = sr.gravitational_redshift(1.0, 2.0 * r_s)
        assert math.isclose(z_strong, math.sqrt(2.0) - 1.0, rel_tol=1e-12)

        # Canonical 1.4 M_sun, 12 km neutron star: z ~ 0.235
        z_ns = sr.gravitational_redshift(1.4, 12.0)
        expected_ns = (1.0 - sr.schwarzschild_radius_km(1.4) / 12.0) ** (-0.5) - 1.0
        assert math.isclose(z_ns, expected_ns, rel_tol=1e-12)
        assert 0.23 < z_ns < 0.24

        # Ultra-weak field (u = 1e-12): cancellation-free formula retains precision
        u = 1.0e-12
        z_weak = sr.gravitational_redshift(1.0, r_s / u)
        assert math.isclose(z_weak, 0.5 * u, rel_tol=1e-11)


class TestKerrBlackHoles:
    def test_kerr_isco_exact_limits(self) -> None:
        assert sr.kerr_isco_rg(0.0) == 6.0
        assert sr.kerr_isco_rg(0.0, prograde=False) == 6.0
        assert math.isclose(sr.kerr_isco_rg(1.0, prograde=True), 1.0, rel_tol=1e-12, abs_tol=1e-12)
        assert math.isclose(sr.kerr_isco_rg(1.0, prograde=False), 9.0, rel_tol=1e-12, abs_tol=1e-12)
        assert math.isclose(sr.kerr_isco_rg(-1.0, prograde=True), 9.0, rel_tol=1e-12, abs_tol=1e-12)
        assert math.isclose(sr.kerr_isco_rg(-1.0, prograde=False), 9.0, rel_tol=1e-12, abs_tol=1e-12)

    def test_kerr_isco_intermediate_literature_values(self) -> None:
        # BPT72 benchmarks: a_* = 0.5 prograde ~ 4.23300, retrograde ~ 7.55458
        assert math.isclose(sr.kerr_isco_rg(0.5, prograde=True), 4.23300253, rel_tol=1e-6)
        assert math.isclose(sr.kerr_isco_rg(0.5, prograde=False), 7.55458471, rel_tol=1e-6)
        # Signed spin matches prograde=False
        assert math.isclose(
            sr.kerr_isco_rg(-0.5),
            sr.kerr_isco_rg(0.5, prograde=False),
            rel_tol=1e-12,
        )
        # Thorne (1974) limit a_* = 0.998 prograde ~ 1.23697 r_g
        assert math.isclose(sr.kerr_isco_rg(0.998, prograde=True), 1.23697, rel_tol=1e-4)

    def test_kerr_isco_small_spin_continuity_and_monotonicity(self) -> None:
        # Smooth across the 1e-4 Taylor threshold
        r_below = sr.kerr_isco_rg(0.9999e-4, prograde=True)
        r_above = sr.kerr_isco_rg(1.0001e-4, prograde=True)
        assert abs(r_below - r_above) < 1.0e-7

        # Strictly decreasing with signed spin from -1 to +1
        spins = [-1.0, -0.9, -0.5, -1.0e-5, 0.0, 1.0e-5, 0.5, 0.9, 0.998, 1.0]
        iscos = [sr.kerr_isco_rg(a) for a in spins]
        assert all(r1 > r2 for r1, r2 in zip(iscos, iscos[1:]))

    def test_kerr_radiative_efficiency_exact_limits(self) -> None:
        eta_schw = sr.kerr_radiative_efficiency(0.0)
        assert math.isclose(eta_schw, 1.0 - math.sqrt(8.0 / 9.0), rel_tol=1e-12)
        assert math.isclose(eta_schw, 0.0571909584, rel_tol=1e-7)

        eta_max_pro = sr.kerr_radiative_efficiency(1.0, prograde=True)
        assert math.isclose(eta_max_pro, 1.0 - math.sqrt(1.0 / 3.0), rel_tol=1e-12)
        assert math.isclose(eta_max_pro, 0.4226497308, rel_tol=1e-7)

        eta_max_ret = sr.kerr_radiative_efficiency(1.0, prograde=False)
        assert math.isclose(eta_max_ret, 1.0 - math.sqrt(25.0 / 27.0), rel_tol=1e-12)
        assert math.isclose(eta_max_ret, 0.0377495514, rel_tol=1e-7)

        # Signed spin consistency
        assert math.isclose(
            sr.kerr_radiative_efficiency(-0.8),
            sr.kerr_radiative_efficiency(0.8, prograde=False),
            rel_tol=1e-12,
        )


class TestEddingtonAndSalpeter:
    def test_eddington_luminosity_pure_h_and_solar(self) -> None:
        l_h = sr.eddington_luminosity_erg_s(1.0, mu_e=1.0)
        assert math.isclose(l_h, 1.25706e38, rel_tol=1e-4)

        l_solar = sr.eddington_luminosity_erg_s(1.0)
        assert math.isclose(l_solar, 1.17 * l_h, rel_tol=1e-12)

        l_smbh = sr.eddington_luminosity_erg_s(1.0e8, mu_e=1.17)
        assert math.isclose(l_smbh, 1.0e8 * l_solar, rel_tol=1e-12)

    def test_salpeter_time_canonical_and_scalings(self) -> None:
        t_h = sr.salpeter_time_myr(efficiency=0.1, eddington_ratio=1.0, mu_e=1.0)
        assert math.isclose(t_h, 50.053, rel_tol=1e-3)

        t_default = sr.salpeter_time_myr()
        assert math.isclose(t_default, t_h / 1.17, rel_tol=1e-12)

        # Scales inversely with eddington_ratio
        t_half_edd = sr.salpeter_time_myr(efficiency=0.1, eddington_ratio=0.5, mu_e=1.17)
        assert math.isclose(t_half_edd, 2.0 * t_default, rel_tol=1e-12)

        # Scales as eta / (1 - eta)
        t_eta02 = sr.salpeter_time_myr(efficiency=0.2, eddington_ratio=1.0, mu_e=1.17)
        ratio = (0.2 / 0.8) / (0.1 / 0.9)
        assert math.isclose(t_eta02 / t_default, ratio, rel_tol=1e-12)


class TestFrozenModels:
    def test_white_dwarf_model_frozen_and_consistent(self) -> None:
        wd = sr.white_dwarf_model(0.6, mu_e=2.0)
        assert isinstance(wd, sr.WhiteDwarfModel)
        assert wd.mass_msun == 0.6
        assert wd.mu_e == 2.0
        assert math.isclose(wd.chandrasekhar_mass_msun, 1.4575, rel_tol=1e-12)
        assert math.isclose(wd.radius_km, sr.white_dwarf_radius_km(0.6, 2.0), rel_tol=1e-12)
        assert math.isclose(wd.compactness, sr.compactness_parameter(0.6, wd.radius_km), rel_tol=1e-12)
        assert math.isclose(wd.gravitational_redshift, sr.gravitational_redshift(0.6, wd.radius_km), rel_tol=1e-12)
        # Canonical 0.6 M_sun WD mean density ~ 4e5 g/cm^3, log10(g) ~ 8.0
        assert 1.0e5 < wd.mean_density_g_cm3 < 1.0e6
        assert 7.5 < math.log10(wd.surface_gravity_cm_s2) < 8.5
        with pytest.raises(FrozenInstanceError):
            wd.mass_msun = 0.8  # type: ignore[misc]

    def test_neutron_star_model_frozen_and_consistent(self) -> None:
        ns = sr.neutron_star_model(1.4, 12.0)
        assert isinstance(ns, sr.NeutronStarModel)
        assert ns.mass_msun == 1.4
        assert ns.radius_km == 12.0
        assert math.isclose(ns.schwarzschild_radius_km, sr.schwarzschild_radius_km(1.4), rel_tol=1e-12)
        assert math.isclose(ns.compactness, sr.compactness_parameter(1.4, 12.0), rel_tol=1e-12)
        assert math.isclose(ns.gravitational_redshift, sr.gravitational_redshift(1.4, 12.0), rel_tol=1e-12)
        assert math.isclose(ns.eddington_luminosity_erg_s, sr.eddington_luminosity_erg_s(1.4), rel_tol=1e-12)
        # Nuclear saturation density scale ~ 3.8e14 g/cm^3, g ~ 1.6e14 cm/s^2
        assert 1.0e14 < ns.mean_density_g_cm3 < 1.0e15
        assert 1.0e14 < ns.surface_gravity_cm_s2 < 3.0e14
        with pytest.raises(FrozenInstanceError):
            ns.radius_km = 10.0  # type: ignore[misc]

    def test_kerr_black_hole_model_frozen_and_consistent(self) -> None:
        bh = sr.kerr_black_hole_model(1.0e8, spin_a=0.9, prograde=True, eddington_ratio=0.5, mu_e=1.17)
        assert isinstance(bh, sr.KerrBlackHoleModel)
        assert bh.mass_msun == 1.0e8
        assert bh.spin_a == 0.9
        assert bh.prograde is True
        assert math.isclose(bh.event_horizon_rg, 1.0 + math.sqrt(1.0 - 0.81), rel_tol=1e-12)
        assert math.isclose(bh.isco_rg, sr.kerr_isco_rg(0.9, prograde=True), rel_tol=1e-12)
        assert math.isclose(bh.radiative_efficiency, sr.kerr_radiative_efficiency(0.9, prograde=True), rel_tol=1e-12)
        assert math.isclose(
            bh.salpeter_time_myr,
            sr.salpeter_time_myr(efficiency=bh.radiative_efficiency, eddington_ratio=0.5, mu_e=1.17),
            rel_tol=1e-12,
        )

        # Extremal Kerr BH: event horizon r_+ = 1 r_g
        bh_ext = sr.kerr_black_hole_model(10.0, spin_a=1.0, prograde=True)
        assert math.isclose(bh_ext.event_horizon_rg, 1.0, rel_tol=1e-12)
        assert math.isclose(bh_ext.isco_rg, 1.0, rel_tol=1e-12)

        # Negative spin sets effective prograde=False
        bh_ret = sr.kerr_black_hole_model(10.0, spin_a=-0.5)
        assert bh_ret.prograde is False
        assert math.isclose(bh_ret.isco_rg, sr.kerr_isco_rg(0.5, prograde=False), rel_tol=1e-12)

        with pytest.raises(FrozenInstanceError):
            bh.spin_a = 0.0  # type: ignore[misc]


class TestInputValidation:
    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.0", None])
    def test_positive_float_rejection(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            sr.chandrasekhar_mass_msun(bad)
        with pytest.raises(ValueError):
            sr.schwarzschild_radius_km(bad)
        with pytest.raises(ValueError):
            sr.eddington_luminosity_erg_s(bad)
        with pytest.raises(ValueError):
            sr.eddington_luminosity_erg_s(1.0, mu_e=bad)
        with pytest.raises(ValueError):
            sr.compactness_parameter(bad, 10.0)
        with pytest.raises(ValueError):
            sr.compactness_parameter(1.0, bad)
        with pytest.raises(ValueError):
            sr.mestel_cooling_luminosity_lsun(bad, 1.0)
        with pytest.raises(ValueError):
            sr.mestel_cooling_luminosity_lsun(1.0, bad)
        with pytest.raises(ValueError):
            sr.mestel_cooling_luminosity_lsun(1.0, 1.0, mean_atomic_weight=bad)

    def test_white_dwarf_mass_bounds(self) -> None:
        m_ch = sr.chandrasekhar_mass_msun(2.0)
        with pytest.raises(ValueError, match="Chandrasekhar"):
            sr.white_dwarf_radius_km(m_ch, mu_e=2.0)
        with pytest.raises(ValueError, match="Chandrasekhar"):
            sr.white_dwarf_radius_km(m_ch + 0.1, mu_e=2.0)
        with pytest.raises(ValueError):
            sr.white_dwarf_radius_km(0.0)
        with pytest.raises(ValueError):
            sr.white_dwarf_radius_km(-0.5)

    def test_gravitational_redshift_horizon_guard(self) -> None:
        r_s = sr.schwarzschild_radius_km(1.4)
        with pytest.raises(ValueError, match="Schwarzschild"):
            sr.gravitational_redshift(1.4, r_s)
        with pytest.raises(ValueError, match="Schwarzschild"):
            sr.gravitational_redshift(1.4, 0.5 * r_s)
        with pytest.raises(ValueError, match="Schwarzschild"):
            sr.neutron_star_model(1.4, r_s)

    @pytest.mark.parametrize("bad_spin", [-1.0001, 1.0001, math.nan, math.inf, -math.inf, True, "0.5", None])
    def test_kerr_spin_bounds(self, bad_spin: Any) -> None:
        with pytest.raises(ValueError):
            sr.kerr_isco_rg(bad_spin)
        with pytest.raises(ValueError):
            sr.kerr_radiative_efficiency(bad_spin)
        with pytest.raises(ValueError):
            sr.kerr_black_hole_model(10.0, spin_a=bad_spin)

    @pytest.mark.parametrize("bad_prograde", [1, 0, "yes", None])
    def test_kerr_prograde_type_guard(self, bad_prograde: Any) -> None:
        with pytest.raises(TypeError):
            sr.kerr_isco_rg(0.5, prograde=bad_prograde)
        with pytest.raises(TypeError):
            sr.kerr_radiative_efficiency(0.5, prograde=bad_prograde)
        with pytest.raises(TypeError):
            sr.kerr_black_hole_model(10.0, spin_a=0.5, prograde=bad_prograde)

    @pytest.mark.parametrize("bad_eta", [-0.1, 0.0, 1.0, 1.5, math.nan, math.inf, True, None])
    def test_salpeter_efficiency_bounds(self, bad_eta: Any) -> None:
        with pytest.raises(ValueError):
            sr.salpeter_time_myr(efficiency=bad_eta)

    @pytest.mark.parametrize("bad_ratio", [0.0, -0.5, math.nan, math.inf, False])
    def test_salpeter_eddington_ratio_and_mu_e_bounds(self, bad_ratio: Any) -> None:
        with pytest.raises(ValueError):
            sr.salpeter_time_myr(eddington_ratio=bad_ratio)
        with pytest.raises(ValueError):
            sr.salpeter_time_myr(mu_e=bad_ratio)

    def test_all_exports_accessible(self) -> None:
        for name in sr.__all__:
            assert hasattr(sr, name)
