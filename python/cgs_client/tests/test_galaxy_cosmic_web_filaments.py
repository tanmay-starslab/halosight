"""Tests for ``cgs_client.galaxy_cosmic_web_filaments``."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_cosmic_web_filaments import (
    G_CGS,
    KM_CM,
    KPC_CM,
    MSUN_G,
    MYR_S,
    PC_CM,
    ColdStreamInstabilitySummary,
    FilamentStabilitySummary,
    evaluate_cold_stream_instability,
    evaluate_filament_stability,
    filament_freefall_collapse_time_myr,
    filament_line_mass_stability_ratio,
    kelvin_helmholtz_growth_time_myr,
    ostriker64_critical_line_mass_msun_pc,
    ostriker64_filament_density,
    ostriker64_scale_radius_pc,
    stream_sound_crossing_time_myr,
)


class _FakeNumpyBool:
    """Minimal stand-in to verify rejection of NumPy-style ``bool_`` scalars."""


_FakeNumpyBool.__name__ = "bool_"


def _simpson_integrate(func, a: float, b: float, n: int) -> float:
    """Composite Simpson's rule for pure-Python quadrature verification."""
    assert n % 2 == 0 and n > 0
    h = (b - a) / n
    total = func(a) + func(b)
    for i in range(1, n):
        weight = 4.0 if i % 2 == 1 else 2.0
        total += weight * func(a + i * h)
    return total * (h / 3.0)


class TestOstriker64CriticalLineMass:
    def test_molecular_gas_10k_benchmark(self) -> None:
        # T = 10 K molecular gas (mu ~ 2.33): c_s ~ 0.1889 - 0.19 km/s -> ~16.6 Msun/pc
        m_crit_exact = ostriker64_critical_line_mass_msun_pc(0.1889)
        assert math.isclose(m_crit_exact, 16.6, rel_tol=5e-3)

        m_crit_019 = ostriker64_critical_line_mass_msun_pc(0.19)
        assert 16.5 < m_crit_019 < 17.0

    def test_cgm_cold_stream_benchmark(self) -> None:
        # T ~ 10^4 K CGM cold stream: c_s = 15 km/s -> ~1.05e5 Msun/pc
        m_crit = ostriker64_critical_line_mass_msun_pc(15.0)
        assert math.isclose(m_crit, 1.04629e5, rel_tol=1e-4)

    def test_matches_direct_cgs_formula(self) -> None:
        cs_kms = 7.3
        expected = (2.0 * (cs_kms * KM_CM) ** 2 / G_CGS) * (PC_CM / MSUN_G)
        actual = ostriker64_critical_line_mass_msun_pc(cs_kms)
        assert math.isclose(actual, expected, rel_tol=1e-13)

    def test_quadratic_scaling_with_sound_speed(self) -> None:
        m1 = ostriker64_critical_line_mass_msun_pc(2.5)
        m2 = ostriker64_critical_line_mass_msun_pc(7.5)
        assert math.isclose(m2 / m1, 9.0, rel_tol=1e-13)


class TestOstriker64FilamentProfile:
    def test_exact_axis_and_scale_radius_values(self) -> None:
        rho_c = 3.5e-20
        r0 = 0.05
        assert ostriker64_filament_density(0.0, rho_c, r0) == rho_c
        assert math.isclose(
            ostriker64_filament_density(r0, rho_c, r0),
            rho_c / 4.0,
            rel_tol=1e-15,
        )

    def test_asymptotic_r_minus_4_power_law(self) -> None:
        rho_c = 1.0e-19
        r0 = 0.1
        rho_100 = ostriker64_filament_density(100.0 * r0, rho_c, r0)
        rho_200 = ostriker64_filament_density(200.0 * r0, rho_c, r0)
        # Doubling radius at r >> r0 drops density by factor 2^4 = 16
        assert math.isclose(rho_100 / rho_200, 16.0, rel_tol=2e-4)
        assert math.isclose(rho_100, rho_c * (100.0**-4), rel_tol=3e-4)

    def test_monotonically_decreasing(self) -> None:
        radii = [0.0, 0.01, 0.05, 0.1, 0.5, 1.0, 5.0, 20.0]
        densities = [ostriker64_filament_density(r, 2.0, 0.25) for r in radii]
        assert all(a > b for a, b in zip(densities, densities[1:]))

    def test_analytical_total_line_mass_via_quadrature(self) -> None:
        # Verify \int_0^\infty 2 pi r rho(r) dr = pi rho_c r0^2
        rho_c = 4.2
        r0 = 0.35
        expected_line_mass = math.pi * rho_c * r0 * r0

        # 1) Exact change of variables r = r0 * tan(theta), theta in [0, pi/2)
        def integrand_theta(theta: float) -> float:
            if theta >= math.pi / 2.0:
                return 0.0
            tan_t = math.tan(theta)
            r = r0 * tan_t
            sec2 = 1.0 + tan_t * tan_t
            return 2.0 * math.pi * r * ostriker64_filament_density(r, rho_c, r0) * r0 * sec2

        integral_exact_domain = _simpson_integrate(integrand_theta, 0.0, math.pi / 2.0, 2000)
        assert math.isclose(integral_exact_domain, expected_line_mass, rel_tol=1e-10)

        # 2) Direct radial quadrature out to R_max = 1000 * r0 (captures 1 - 1e-6 of mass)
        r_max = 1000.0 * r0
        # Split into fine inner core + outer wing for accuracy
        inner = _simpson_integrate(
            lambda r: 2.0 * math.pi * r * ostriker64_filament_density(r, rho_c, r0),
            0.0,
            10.0 * r0,
            4000,
        )
        outer = _simpson_integrate(
            lambda r: 2.0 * math.pi * r * ostriker64_filament_density(r, rho_c, r0),
            10.0 * r0,
            r_max,
            20000,
        )
        assert math.isclose(inner + outer, expected_line_mass, rel_tol=5e-6)

    def test_scale_radius_matches_critical_line_mass_identity(self) -> None:
        # Exact Ostriker (1964) identity: pi * rho_c * r0^2 == M_line,crit
        cs_kms = 12.0
        rho_c_g_cm3 = 1.0e-25
        r0_pc = ostriker64_scale_radius_pc(cs_kms, rho_c_g_cm3)
        r0_cm = r0_pc * PC_CM
        m_line_from_profile_msun_pc = (math.pi * rho_c_g_cm3 * r0_cm * r0_cm) * (PC_CM / MSUN_G)
        m_crit = ostriker64_critical_line_mass_msun_pc(cs_kms)
        assert math.isclose(m_line_from_profile_msun_pc, m_crit, rel_tol=1e-13)

    def test_large_radius_no_overflow(self) -> None:
        # Should underflow cleanly to 0.0 rather than raising OverflowError
        val = ostriker64_filament_density(1.0e200, 1.0, 1.0)
        assert val == 0.0


class TestFilamentStabilityRatio:
    def test_subcritical_and_supercritical_regimes(self) -> None:
        m_crit = ostriker64_critical_line_mass_msun_pc(0.19)

        ratio_sub, regime_sub = filament_line_mass_stability_ratio(0.5 * m_crit, 0.19)
        assert math.isclose(ratio_sub, 0.5, rel_tol=1e-14)
        assert regime_sub == "subcritical_stable"

        ratio_crit, regime_crit = filament_line_mass_stability_ratio(m_crit, 0.19)
        assert math.isclose(ratio_crit, 1.0, rel_tol=1e-14)
        assert regime_crit == "subcritical_stable"

        ratio_sup, regime_sup = filament_line_mass_stability_ratio(2.5 * m_crit, 0.19)
        assert math.isclose(ratio_sup, 2.5, rel_tol=1e-14)
        assert regime_sup == "supercritical_collapsing"


class TestKelvinHelmholtzAndStreamTimescales:
    def test_kh_symmetry_under_chi_inversion(self) -> None:
        for chi in (2.0, 10.0, 100.0, 1000.0):
            t_pos = kelvin_helmholtz_growth_time_myr(5.0, 200.0, chi)
            t_inv = kelvin_helmholtz_growth_time_myr(5.0, 200.0, 1.0 / chi)
            assert math.isclose(t_pos, t_inv, rel_tol=1e-14)

    def test_kh_minimum_at_chi_equals_one(self) -> None:
        t_eq = kelvin_helmholtz_growth_time_myr(10.0, 250.0, 1.0)
        for chi in (0.1, 0.5, 0.9, 1.1, 2.0, 100.0):
            assert kelvin_helmholtz_growth_time_myr(10.0, 250.0, chi) > t_eq

    def test_kh_dense_stream_sqrt_chi_scaling(self) -> None:
        t_1e4 = kelvin_helmholtz_growth_time_myr(10.0, 200.0, 1.0e4)
        t_4e4 = kelvin_helmholtz_growth_time_myr(10.0, 200.0, 4.0e4)
        assert math.isclose(t_4e4 / t_1e4, 2.0, rel_tol=1e-4)

    def test_kh_exact_formula_and_scalings(self) -> None:
        lam_kpc = 10.0
        v_sh_kms = 200.0
        chi = 100.0
        expected_s = (lam_kpc * KPC_CM / (2.0 * math.pi * v_sh_kms * KM_CM)) * ((1.0 + chi) / math.sqrt(chi))
        expected_myr = expected_s / MYR_S
        actual = kelvin_helmholtz_growth_time_myr(lam_kpc, v_sh_kms, chi)
        assert math.isclose(actual, expected_myr, rel_tol=1e-14)
        # Linear in wavelength, inverse in shear velocity
        assert math.isclose(
            kelvin_helmholtz_growth_time_myr(2.0 * lam_kpc, v_sh_kms, chi),
            2.0 * actual,
            rel_tol=1e-14,
        )
        assert math.isclose(
            kelvin_helmholtz_growth_time_myr(lam_kpc, 2.0 * v_sh_kms, chi),
            0.5 * actual,
            rel_tol=1e-14,
        )

    def test_stream_sound_crossing_time(self) -> None:
        r_s = 1.0
        cs = 15.0
        expected_myr = (2.0 * r_s * KPC_CM / (cs * KM_CM)) / MYR_S
        actual = stream_sound_crossing_time_myr(r_s, cs)
        assert math.isclose(actual, expected_myr, rel_tol=1e-14)
        assert 125.0 < actual < 135.0


class TestFilamentFreefallCollapseTime:
    def test_exact_formula_and_density_scaling(self) -> None:
        rho_c = 1.0e-19
        expected_myr = (1.0 / math.sqrt(2.0 * math.pi * G_CGS * rho_c)) / MYR_S
        t_ff = filament_freefall_collapse_time_myr(rho_c)
        assert math.isclose(t_ff, expected_myr, rel_tol=1e-14)
        # Quadrupling density halves the free-fall time
        t_ff_4x = filament_freefall_collapse_time_myr(4.0 * rho_c)
        assert math.isclose(t_ff / t_ff_4x, 2.0, rel_tol=1e-14)

    def test_identity_with_ostriker_scale_radius(self) -> None:
        # r0 / c_s = sqrt(2 / (pi G rho_c)) = 2 * sqrt(1 / (2 pi G rho_c)) = 2 * t_ff,cyl
        cs_kms = 10.0
        rho_c = 5.0e-25
        r0_pc = ostriker64_scale_radius_pc(cs_kms, rho_c)
        r0_cross_myr = (r0_pc * PC_CM / (cs_kms * KM_CM)) / MYR_S
        t_ff_myr = filament_freefall_collapse_time_myr(rho_c)
        assert math.isclose(r0_cross_myr, 2.0 * t_ff_myr, rel_tol=1e-13)


class TestFrozenSummaries:
    def test_filament_stability_summary(self) -> None:
        summary = evaluate_filament_stability(50.0, 0.19)
        assert isinstance(summary, FilamentStabilitySummary)
        assert summary.is_supercritical is True
        assert summary.regime == "supercritical_collapsing"
        assert math.isclose(
            summary.stability_ratio,
            50.0 / summary.critical_line_mass_msun_pc,
            rel_tol=1e-14,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.regime = "subcritical_stable"  # type: ignore[misc]

    def test_cold_stream_instability_summary(self) -> None:
        summary = evaluate_cold_stream_instability(
            stream_radius_kpc=2.0,
            wavelength_kpc=10.0,
            v_shear_kms=200.0,
            sound_speed_kms=15.0,
            density_contrast_chi=100.0,
        )
        assert isinstance(summary, ColdStreamInstabilitySummary)
        assert math.isclose(
            summary.kh_growth_time_myr,
            kelvin_helmholtz_growth_time_myr(10.0, 200.0, 100.0),
            rel_tol=1e-15,
        )
        assert math.isclose(
            summary.sound_crossing_time_myr,
            stream_sound_crossing_time_myr(2.0, 15.0),
            rel_tol=1e-15,
        )
        assert math.isclose(
            summary.kh_to_sound_crossing_ratio,
            summary.kh_growth_time_myr / summary.sound_crossing_time_myr,
            rel_tol=1e-15,
        )
        assert math.isclose(summary.mach_number, 200.0 / 15.0, rel_tol=1e-15)
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.mach_number = 1.0  # type: ignore[misc]


class TestInputValidation:
    @pytest.mark.parametrize(
        "bad",
        [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "1.0", None, _FakeNumpyBool()],
    )
    def test_positive_only_functions_reject_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            ostriker64_critical_line_mass_msun_pc(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ostriker64_scale_radius_pc(bad, 1.0e-20)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ostriker64_scale_radius_pc(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ostriker64_filament_density(1.0, bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ostriker64_filament_density(1.0, 1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            filament_line_mass_stability_ratio(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            filament_line_mass_stability_ratio(10.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            kelvin_helmholtz_growth_time_myr(bad, 100.0, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            kelvin_helmholtz_growth_time_myr(5.0, bad, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            kelvin_helmholtz_growth_time_myr(5.0, 100.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            stream_sound_crossing_time_myr(bad, 15.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            stream_sound_crossing_time_myr(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            filament_freefall_collapse_time_myr(bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_r",
        [-0.01, float("nan"), float("inf"), float("-inf"), True, False, "0.0", None, _FakeNumpyBool()],
    )
    def test_filament_density_rejects_invalid_radius(self, bad_r: object) -> None:
        with pytest.raises(ValueError):
            ostriker64_filament_density(bad_r, 1.0, 1.0)  # type: ignore[arg-type]
