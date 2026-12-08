"""Unit tests for cgs_client.galaxy_cosmic_ray_electrons."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client.galaxy_cosmic_ray_electrons import (
    C_LIGHT_CM_S,
    CMB_ENERGY_DENSITY_Z0_ERG_CM3,
    ELECTRON_MASS_G,
    ELECTRON_REST_ENERGY_ERG,
    GEV_ERG,
    MYR_S,
    THOMSON_CROSS_SECTION_CM2,
    CRElectronCoolingParams,
    CRElectronCoolingSummary,
    cmb_energy_density_erg_cm3,
    cr_electron_cooling_summary,
    electron_gamma_from_synchrotron_freq,
    equivalent_cmb_bfield_ug,
    inverse_compton_power_erg_s,
    magnetic_energy_density_erg_cm3,
    radiative_cooling_time_myr,
    synchrotron_cooling_break_freq_ghz,
    synchrotron_critical_freq_ghz,
    synchrotron_ic_ratio,
    synchrotron_power_erg_s,
    synchrotron_spectral_index_from_p,
)


class TestSynchrotronCriticalFrequency:
    """Tests for synchrotron_critical_freq_ghz and its inverse."""

    def test_canonical_benchmark_gamma1e4_b10ug(self) -> None:
        nu_c = synchrotron_critical_freq_ghz(1.0e4, 10.0, pitch_angle_deg=90.0)
        assert nu_c == pytest.approx(4.1988735, rel=1e-5)
        assert 4.1 < nu_c < 4.3

    def test_pitch_angle_sine_scaling(self) -> None:
        nu_90 = synchrotron_critical_freq_ghz(1.0e4, 10.0, pitch_angle_deg=90.0)
        nu_30 = synchrotron_critical_freq_ghz(1.0e4, 10.0, pitch_angle_deg=30.0)
        assert nu_30 / nu_90 == pytest.approx(0.5, rel=1e-13)

    def test_gamma_squared_and_linear_b_scaling(self) -> None:
        nu_base = synchrotron_critical_freq_ghz(2.0e3, 5.0)
        nu_2g = synchrotron_critical_freq_ghz(4.0e3, 5.0)
        nu_3b = synchrotron_critical_freq_ghz(2.0e3, 15.0)
        assert nu_2g / nu_base == pytest.approx(4.0, rel=1e-13)
        assert nu_3b / nu_base == pytest.approx(3.0, rel=1e-13)

    @pytest.mark.parametrize("gamma", [1.0, 1.5, 10.0, 1.0e3, 1.0e4, 1.0e6])
    @pytest.mark.parametrize("b_ug", [0.5, 5.0, 10.0, 500.0])
    @pytest.mark.parametrize("pitch_deg", [15.0, 45.0, 90.0])
    def test_exact_roundtrip_inverse(
        self,
        gamma: float,
        b_ug: float,
        pitch_deg: float,
    ) -> None:
        nu_c = synchrotron_critical_freq_ghz(gamma, b_ug, pitch_angle_deg=pitch_deg)
        recovered = electron_gamma_from_synchrotron_freq(
            nu_c,
            b_ug,
            pitch_angle_deg=pitch_deg,
        )
        assert recovered == pytest.approx(gamma, rel=1e-13, abs=0.0)

    def test_inverse_rejects_sub_unity_gamma_frequency(self) -> None:
        min_nu = synchrotron_critical_freq_ghz(1.0, 10.0)
        with pytest.raises(ValueError, match="gamma=1"):
            electron_gamma_from_synchrotron_freq(0.5 * min_nu, 10.0)


class TestRadiativePowers:
    """Tests for synchrotron_power_erg_s and inverse_compton_power_erg_s."""

    def test_exact_zero_at_gamma_one(self) -> None:
        assert synchrotron_power_erg_s(1.0, 10.0) == 0.0
        assert inverse_compton_power_erg_s(1.0, 1.0e-12) == 0.0

    def test_exact_zero_at_zero_field_or_radiation(self) -> None:
        assert synchrotron_power_erg_s(1.0e4, 0.0) == 0.0
        assert inverse_compton_power_erg_s(1.0e4, 0.0) == 0.0

    def test_synchrotron_power_formula_and_scaling(self) -> None:
        gamma = 1.0e4
        b_ug = 10.0
        u_b = ((b_ug * 1.0e-6) ** 2) / (8.0 * math.pi)
        beta2 = 1.0 - 1.0 / (gamma * gamma)
        expected = (4.0 / 3.0) * THOMSON_CROSS_SECTION_CM2 * C_LIGHT_CM_S * beta2 * (gamma**2) * u_b
        assert synchrotron_power_erg_s(gamma, b_ug) == pytest.approx(expected, rel=1e-13)
        assert synchrotron_power_erg_s(gamma, 2.0 * b_ug) / synchrotron_power_erg_s(gamma, b_ug) == pytest.approx(
            4.0, rel=1e-13
        )

    @pytest.mark.parametrize("gamma", [1.01, 10.0, 1.0e3, 1.0e4, 1.0e6])
    @pytest.mark.parametrize("b_ug", [1.0, 5.0, 25.0, 100.0])
    @pytest.mark.parametrize("u_rad", [4.17e-13, 1.0e-12, 1.0e-10])
    def test_power_ratio_equals_energy_density_ratio(
        self,
        gamma: float,
        b_ug: float,
        u_rad: float,
    ) -> None:
        p_syn = synchrotron_power_erg_s(gamma, b_ug)
        p_ic = inverse_compton_power_erg_s(gamma, u_rad)
        ratio_direct = synchrotron_ic_ratio(b_ug, u_rad)
        u_b = magnetic_energy_density_erg_cm3(b_ug)
        assert p_syn / p_ic == pytest.approx(u_b / u_rad, rel=1e-13)
        assert p_syn / p_ic == pytest.approx(ratio_direct, rel=1e-13)


class TestRadiativeCoolingTimescale:
    """Tests for radiative_cooling_time_myr and cooling break frequency."""

    def test_benchmark_gamma1e4_b5ug_in_10_to_100_myr(self) -> None:
        t_pure_syn = radiative_cooling_time_myr(1.0e4, 5.0, 0.0)
        t_with_cmb = radiative_cooling_time_myr(1.0e4, 5.0, CMB_ENERGY_DENSITY_Z0_ERG_CM3)
        assert 10.0 <= t_pure_syn <= 100.0
        assert 10.0 <= t_with_cmb <= 100.0
        assert t_with_cmb < t_pure_syn

    def test_relativistic_agreement_with_energy_over_power(self) -> None:
        gamma = 1.0e4
        b_ug = 10.0
        u_rad = CMB_ENERGY_DENSITY_Z0_ERG_CM3
        t_cool_myr = radiative_cooling_time_myr(gamma, b_ug, u_rad)
        p_tot = synchrotron_power_erg_s(gamma, b_ug) + inverse_compton_power_erg_s(gamma, u_rad)
        t_from_p_myr = (gamma * ELECTRON_REST_ENERGY_ERG / p_tot) / MYR_S
        # Differs only by beta^2 = 1 - gamma^-2 = 1 - 1e-8.
        assert t_cool_myr == pytest.approx(t_from_p_myr, rel=1e-7)

    def test_inverse_gamma_and_energy_density_scaling(self) -> None:
        t1 = radiative_cooling_time_myr(1.0e4, 10.0, 1.0e-12)
        t2 = radiative_cooling_time_myr(2.0e4, 10.0, 1.0e-12)
        assert t2 / t1 == pytest.approx(0.5, rel=1e-13)

        t_pure_ic = radiative_cooling_time_myr(1.0e4, 0.0, 1.0e-12)
        t_pure_ic_2x = radiative_cooling_time_myr(1.0e4, 0.0, 2.0e-12)
        assert t_pure_ic_2x / t_pure_ic == pytest.approx(0.5, rel=1e-13)

    def test_cooling_break_frequency_roundtrip(self) -> None:
        age_myr = 25.0
        b_ug = 10.0
        u_rad = CMB_ENERGY_DENSITY_Z0_ERG_CM3
        nu_break = synchrotron_cooling_break_freq_ghz(age_myr, b_ug, u_rad)
        gamma_break = electron_gamma_from_synchrotron_freq(nu_break, b_ug)
        t_check = radiative_cooling_time_myr(gamma_break, b_ug, u_rad)
        assert t_check == pytest.approx(age_myr, rel=1e-12)

        nu_break_2t = synchrotron_cooling_break_freq_ghz(2.0 * age_myr, b_ug, u_rad)
        assert nu_break_2t / nu_break == pytest.approx(0.25, rel=1e-13)


class TestCMBAndSpectralIndex:
    """Tests for CMB energy density, equivalent B_CMB, and spectral index."""

    def test_cmb_z0_and_redshift_scaling(self) -> None:
        u0 = cmb_energy_density_erg_cm3(0.0)
        u1 = cmb_energy_density_erg_cm3(1.0)
        assert u0 == pytest.approx(4.175e-13, rel=1e-3)
        assert u1 / u0 == pytest.approx(16.0, rel=1e-13)

        b_cmb0 = equivalent_cmb_bfield_ug(0.0)
        b_cmb2 = equivalent_cmb_bfield_ug(2.0)
        assert b_cmb0 == pytest.approx(3.24, rel=1e-2)
        assert b_cmb2 / b_cmb0 == pytest.approx(9.0, rel=1e-13)
        assert synchrotron_ic_ratio(b_cmb0, u0) == pytest.approx(1.0, rel=1e-13)

    def test_spectral_index_canonical_and_cooling_steepening(self) -> None:
        alpha_26 = synchrotron_spectral_index_from_p(2.6)
        assert alpha_26 == pytest.approx(-0.8, rel=1e-13)

        alpha_20 = synchrotron_spectral_index_from_p(2.0)
        assert alpha_20 == pytest.approx(-0.5, rel=1e-13)

        for p in (2.0, 2.2, 2.6, 3.0):
            delta_alpha = synchrotron_spectral_index_from_p(p + 1.0) - synchrotron_spectral_index_from_p(p)
            assert delta_alpha == pytest.approx(-0.5, rel=1e-13)


class TestDataclassesAndSummary:
    """Tests for CRElectronCoolingParams, CRElectronCoolingSummary, and summary helper."""

    def test_default_summary_consistency(self) -> None:
        summary = cr_electron_cooling_summary(1.0e4)
        assert isinstance(summary, CRElectronCoolingSummary)
        assert summary.lorentz_gamma == 1.0e4
        assert summary.electron_energy_gev == pytest.approx(
            (1.0e4 * ELECTRON_MASS_G * C_LIGHT_CM_S**2) / GEV_ERG,
            rel=1e-13,
        )
        assert summary.critical_freq_ghz == pytest.approx(4.1988735, rel=1e-5)
        assert summary.total_radiative_power_erg_s == pytest.approx(
            summary.synchrotron_power_erg_s + summary.inverse_compton_power_erg_s,
            rel=1e-13,
        )
        assert summary.synchrotron_fraction == pytest.approx(
            summary.u_b_erg_cm3 / (summary.u_b_erg_cm3 + summary.u_rad_erg_cm3),
            rel=1e-13,
        )
        assert summary.spectral_index_uncooled == pytest.approx(-0.8, rel=1e-13)
        assert summary.spectral_index_cooled == pytest.approx(-1.3, rel=1e-13)

    def test_zero_radiation_summary_gives_infinite_ratio_and_unit_syn_fraction(self) -> None:
        params = CRElectronCoolingParams(b_ug=15.0, u_rad_erg_cm3=0.0, electron_index_p=2.2)
        summary = cr_electron_cooling_summary(5.0e3, params)
        assert math.isinf(summary.synchrotron_ic_ratio)
        assert summary.synchrotron_fraction == 1.0
        assert summary.inverse_compton_power_erg_s == 0.0

    def test_dataclasses_are_frozen(self) -> None:
        params = CRElectronCoolingParams()
        with pytest.raises(FrozenInstanceError):
            params.b_ug = 20.0  # type: ignore[misc]

        summary = cr_electron_cooling_summary(1.0e4, params)
        with pytest.raises(FrozenInstanceError):
            summary.lorentz_gamma = 2.0e4  # type: ignore[misc]


class TestInputValidation:
    """Strict validation tests across all public functions and dataclasses."""

    @pytest.mark.parametrize("bad", [True, False, math.nan, math.inf, -math.inf, "10"])
    def test_rejects_booleans_and_non_finite(self, bad: object) -> None:
        with pytest.raises(ValueError):
            synchrotron_critical_freq_ghz(bad, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            synchrotron_critical_freq_ghz(1.0e4, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            synchrotron_critical_freq_ghz(1.0e4, 10.0, pitch_angle_deg=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            synchrotron_power_erg_s(bad, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            inverse_compton_power_erg_s(1.0e4, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            radiative_cooling_time_myr(bad, 10.0, 1.0e-12)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            synchrotron_ic_ratio(10.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            synchrotron_spectral_index_from_p(bad)  # type: ignore[arg-type]

    def test_domain_boundaries(self) -> None:
        with pytest.raises(ValueError):
            synchrotron_critical_freq_ghz(0.99, 10.0)
        with pytest.raises(ValueError):
            synchrotron_critical_freq_ghz(1.0e4, 0.0)
        with pytest.raises(ValueError):
            synchrotron_critical_freq_ghz(1.0e4, -5.0)
        with pytest.raises(ValueError):
            synchrotron_critical_freq_ghz(1.0e4, 10.0, pitch_angle_deg=0.0)
        with pytest.raises(ValueError):
            synchrotron_critical_freq_ghz(1.0e4, 10.0, pitch_angle_deg=90.1)

        with pytest.raises(ValueError):
            synchrotron_power_erg_s(0.5, 10.0)
        with pytest.raises(ValueError):
            synchrotron_power_erg_s(10.0, -1.0)

        with pytest.raises(ValueError):
            inverse_compton_power_erg_s(0.5, 1.0e-12)
        with pytest.raises(ValueError):
            inverse_compton_power_erg_s(10.0, -1.0e-12)

        with pytest.raises(ValueError):
            radiative_cooling_time_myr(1.0, 10.0, 1.0e-12)
        with pytest.raises(ValueError):
            radiative_cooling_time_myr(1.0e4, 0.0, 0.0)
        with pytest.raises(ValueError):
            radiative_cooling_time_myr(1.0e4, -1.0, 1.0e-12)
        with pytest.raises(ValueError):
            radiative_cooling_time_myr(1.0e4, 10.0, -1.0e-12)

        with pytest.raises(ValueError):
            synchrotron_ic_ratio(10.0, 0.0)
        with pytest.raises(ValueError):
            synchrotron_ic_ratio(-1.0, 1.0e-12)

        with pytest.raises(ValueError):
            synchrotron_spectral_index_from_p(0.0)
        with pytest.raises(ValueError):
            synchrotron_spectral_index_from_p(-2.6)

        with pytest.raises(ValueError):
            cmb_energy_density_erg_cm3(-0.1)

        with pytest.raises(ValueError):
            synchrotron_cooling_break_freq_ghz(1.0e12, 100.0, 1.0e-10)

        with pytest.raises(ValueError):
            CRElectronCoolingParams(b_ug=0.0)
        with pytest.raises(ValueError):
            cr_electron_cooling_summary(1.0)
        with pytest.raises(ValueError):
            cr_electron_cooling_summary(1.0e4, params="invalid")  # type: ignore[arg-type]
