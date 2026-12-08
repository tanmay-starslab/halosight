"""Unit tests for starburst cosmic-ray electron calorimetry and cooling physics."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_ray_calorimetry import (
    C_CM_S,
    DEFAULT_T_BREM_1CM3_MYR,
    DEFAULT_T_ION_1GEV_1CM3_MYR,
    GEV_ERG,
    M_E_C2_ERG,
    M_E_G,
    MYR_S,
    SIGMA_T_CM2,
    UG_TO_G,
    ElectronCoolingBudget,
    cr_electron_bremsstrahlung_time_myr,
    cr_electron_ic_time_myr,
    cr_electron_ionization_time_myr,
    cr_electron_synchrotron_time_myr,
    critical_bfield_for_synchrotron_dominance_ug,
    electron_cooling_channel_fractions,
    evaluate_cr_electron_calorimetry,
    magnetic_energy_density_erg_cm3,
)

_INVALID_POSITIVE_VALUES: list[Any] = [
    0,
    0.0,
    -1.0,
    -1e-12,
    float("nan"),
    float("inf"),
    float("-inf"),
    True,
    False,
    "1.0",
    None,
]


class TestBremsstrahlungAndIonization:
    """Tests for relativistic bremsstrahlung and ionization/Coulomb cooling."""

    def test_bremsstrahlung_canonical_value_and_scaling(self) -> None:
        t1 = cr_electron_bremsstrahlung_time_myr(1.0)
        assert t1 == pytest.approx(DEFAULT_T_BREM_1CM3_MYR, rel=1e-12)
        assert t1 == pytest.approx(39.6, rel=1e-12)

        # Inverse scaling with hydrogen number density n_H.
        t100 = cr_electron_bremsstrahlung_time_myr(100.0)
        assert t100 == pytest.approx(t1 / 100.0, rel=1e-12)

        # Dense starburst ISM (n_H = 1000 cm^-3).
        t_sb = cr_electron_bremsstrahlung_time_myr(1000.0)
        assert t_sb == pytest.approx(0.0396, rel=1e-12)

    def test_bremsstrahlung_custom_reference(self) -> None:
        assert cr_electron_bremsstrahlung_time_myr(
            2.0, t_brem_1cm3_myr=40.0
        ) == pytest.approx(20.0, rel=1e-12)

    def test_ionization_canonical_value_and_scaling(self) -> None:
        t1 = cr_electron_ionization_time_myr(1.0, 1.0)
        assert t1 == pytest.approx(DEFAULT_T_ION_1GEV_1CM3_MYR, rel=1e-12)
        assert t1 == pytest.approx(120.0, rel=1e-12)

        # Linear in E, inverse in n_H.
        t_scaled = cr_electron_ionization_time_myr(5.0, 10.0)
        assert t_scaled == pytest.approx(120.0 * 5.0 / 10.0, rel=1e-12)

    def test_ionization_custom_reference(self) -> None:
        assert cr_electron_ionization_time_myr(
            2.0, 4.0, t_ion_1gev_1cm3_myr=100.0
        ) == pytest.approx(50.0, rel=1e-12)

    def test_ionization_bremsstrahlung_crossover_energy(self) -> None:
        # t_ion == t_brem at E = 39.6 / 120.0 = 0.33 GeV independent of n_H.
        e_cross = DEFAULT_T_BREM_1CM3_MYR / DEFAULT_T_ION_1GEV_1CM3_MYR
        for n_h in (0.1, 1.0, 50.0, 1e4):
            assert cr_electron_ionization_time_myr(e_cross, n_h) == pytest.approx(
                cr_electron_bremsstrahlung_time_myr(n_h), rel=1e-12
            )


class TestSynchrotronAndInverseCompton:
    """Tests for exact relativistic synchrotron and Thomson-regime IC cooling."""

    def test_synchrotron_reference_1gev_1ug(self) -> None:
        t_syn = cr_electron_synchrotron_time_myr(1.0, 1.0)
        # Literature benchmark: ~1.253e4 Myr at E = 1 GeV, B = 1 uG.
        assert 1.25e4 < t_syn < 1.26e4

        # Exact first-principles verification.
        gamma = (1.0 * GEV_ERG) / M_E_C2_ERG
        u_b = (1.0 * UG_TO_G) ** 2 / (8.0 * math.pi)
        expected = (3.0 * M_E_G * C_CM_S) / (4.0 * SIGMA_T_CM2 * gamma * u_b) / MYR_S
        assert t_syn == pytest.approx(expected, rel=1e-14)

    def test_synchrotron_scaling_energy_and_bfield(self) -> None:
        t_base = cr_electron_synchrotron_time_myr(1.0, 1.0)
        # Scales strictly as E^-1 B^-2.
        for energy_gev in (0.5, 3.0, 10.0):
            for b_ug in (2.0, 10.0, 250.0):
                t_val = cr_electron_synchrotron_time_myr(energy_gev, b_ug)
                assert t_val == pytest.approx(
                    t_base / (energy_gev * b_ug * b_ug), rel=1e-12
                )

    def test_ic_first_principles_and_scaling(self) -> None:
        u_cmb = 4.17e-13  # erg cm^-3 at z = 0
        t_ic = cr_electron_ic_time_myr(1.0, u_cmb)
        gamma = (1.0 * GEV_ERG) / M_E_C2_ERG
        expected = (3.0 * M_E_G * C_CM_S) / (4.0 * SIGMA_T_CM2 * gamma * u_cmb) / MYR_S
        assert t_ic == pytest.approx(expected, rel=1e-14)

        # Scales strictly as E^-1 u_rad^-1.
        t_scaled = cr_electron_ic_time_myr(4.0, 10.0 * u_cmb)
        assert t_scaled == pytest.approx(t_ic / 40.0, rel=1e-12)

    def test_exact_ic_to_synchrotron_ratio_equals_ub_over_urad(self) -> None:
        for energy_gev in (0.2, 1.0, 25.0):
            for b_ug in (1.0, 6.0, 150.0):
                u_b = magnetic_energy_density_erg_cm3(b_ug)
                for u_rad in (4.17e-13, 1.0e-11, 1.0e-8):
                    t_syn = cr_electron_synchrotron_time_myr(energy_gev, b_ug)
                    t_ic = cr_electron_ic_time_myr(energy_gev, u_rad)
                    assert (t_ic / t_syn) == pytest.approx(u_b / u_rad, rel=1e-13)


class TestCriticalBField:
    """Tests for critical magnetic field where u_B == u_rad."""

    def test_critical_bfield_exact_energy_density_match(self) -> None:
        for u_rad in (1e-15, 4.17e-13, 1e-11, 1e-7):
            b_crit = critical_bfield_for_synchrotron_dominance_ug(u_rad)
            assert magnetic_energy_density_erg_cm3(b_crit) == pytest.approx(
                u_rad, rel=1e-13
            )
            # At B_crit, synchrotron and IC cooling timescales are identical.
            assert cr_electron_synchrotron_time_myr(3.0, b_crit) == pytest.approx(
                cr_electron_ic_time_myr(3.0, u_rad), rel=1e-13
            )

    def test_critical_bfield_cmb_benchmark(self) -> None:
        # Present-day CMB u_CMB ~ 4.17e-13 erg cm^-3 => B_crit ~ 3.24 uG.
        b_cmb = critical_bfield_for_synchrotron_dominance_ug(4.17e-13)
        assert b_cmb == pytest.approx(3.237, rel=1e-3)

    def test_critical_bfield_dominance_flip(self) -> None:
        u_rad = 1.0e-10
        b_crit = critical_bfield_for_synchrotron_dominance_ug(u_rad)
        t_ic = cr_electron_ic_time_myr(2.0, u_rad)
        assert cr_electron_synchrotron_time_myr(2.0, b_crit * 1.1) < t_ic
        assert cr_electron_synchrotron_time_myr(2.0, b_crit * 0.9) > t_ic


class TestCoolingChannelBudget:
    """Tests for five-channel cooling fractions and calorimetry budget."""

    def test_budget_is_frozen_dataclass(self) -> None:
        budget = electron_cooling_channel_fractions(10.0, 20.0, 30.0, 40.0, 50.0)
        assert isinstance(budget, ElectronCoolingBudget)
        assert dataclasses.is_dataclass(budget)
        with pytest.raises(dataclasses.FrozenInstanceError):
            budget.f_syn = 0.5  # type: ignore[misc]

    def test_fractions_sum_to_unity_and_harmonic_total_time(self) -> None:
        times = (2.0, 5.0, 10.0, 25.0, 50.0)
        budget = electron_cooling_channel_fractions(*times)

        inv_sum = sum(1.0 / t for t in times)
        expected_tot = 1.0 / inv_sum
        assert budget.t_tot_myr == pytest.approx(expected_tot, rel=1e-14)

        frac_sum = (
            budget.f_syn
            + budget.f_ic
            + budget.f_brem
            + budget.f_ion
            + budget.f_esc
        )
        assert frac_sum == pytest.approx(1.0, abs=1e-15)
        assert budget.calorimetric_fraction == pytest.approx(
            1.0 - budget.f_esc, rel=1e-14
        )
        assert budget.calorimetric_fraction == pytest.approx(
            budget.f_syn + budget.f_ic + budget.f_brem + budget.f_ion, rel=1e-14
        )
        assert budget.dominant_channel == "synchrotron"

    @pytest.mark.parametrize(
        ("times", "expected_dominant"),
        [
            ((1.0, 10.0, 10.0, 10.0, 10.0), "synchrotron"),
            ((10.0, 1.0, 10.0, 10.0, 10.0), "ic"),
            ((10.0, 10.0, 1.0, 10.0, 10.0), "bremsstrahlung"),
            ((10.0, 10.0, 10.0, 1.0, 10.0), "ionization"),
            ((10.0, 10.0, 10.0, 10.0, 1.0), "escape"),
        ],
    )
    def test_each_dominant_channel(
        self, times: tuple[float, float, float, float, float], expected_dominant: str
    ) -> None:
        budget = electron_cooling_channel_fractions(*times)
        assert budget.dominant_channel == expected_dominant

    def test_equal_timescales_symmetry(self) -> None:
        budget = electron_cooling_channel_fractions(10.0, 10.0, 10.0, 10.0, 10.0)
        assert budget.t_tot_myr == pytest.approx(2.0, rel=1e-14)
        for frac in (
            budget.f_syn,
            budget.f_ic,
            budget.f_brem,
            budget.f_ion,
            budget.f_esc,
        ):
            assert frac == pytest.approx(0.2, rel=1e-14)
        assert budget.calorimetric_fraction == pytest.approx(0.8, rel=1e-14)
        # Deterministic tie-break selects first channel in canonical order.
        assert budget.dominant_channel == "synchrotron"

    def test_extreme_dynamic_range_no_overflow_or_underflow(self) -> None:
        # Very large timescales that would underflow naive 1/t^2 or extreme inversions.
        budget_large = electron_cooling_channel_fractions(
            1e150, 2e150, 5e150, 1e151, 1e151
        )
        assert math.isfinite(budget_large.t_tot_myr)
        assert (
            budget_large.f_syn
            + budget_large.f_ic
            + budget_large.f_brem
            + budget_large.f_ion
            + budget_large.f_esc
        ) == pytest.approx(1.0, abs=1e-15)

        # Very small timescales.
        budget_small = electron_cooling_channel_fractions(
            1e-150, 2e-150, 5e-150, 1e-149, 1e-149
        )
        assert math.isfinite(budget_small.t_tot_myr)
        assert budget_small.dominant_channel == "synchrotron"


class TestEndToEndCalorimetry:
    """Physical end-to-end tests for spiral vs starburst calorimeter regimes."""

    def test_dense_starburst_is_calorimetric(self) -> None:
        # Dense starburst (e.g., Arp 220-like): B = 500 uG, u_rad = 1e-8 erg cm^-3,
        # n_H = 1000 cm^-3, t_esc = 5 Myr, E = 2 GeV.
        budget = evaluate_cr_electron_calorimetry(
            energy_gev=2.0,
            b_ug=500.0,
            u_rad_erg_cm3=1.0e-8,
            n_h_cm3=1000.0,
            t_esc_myr=5.0,
        )
        assert budget.calorimetric_fraction > 0.99
        assert budget.t_tot_myr < 0.05
        assert budget.f_esc < 0.01

    def test_evaluate_matches_individual_functions(self) -> None:
        energy_gev = 3.5
        b_ug = 15.0
        u_rad = 5.0e-12
        n_h = 5.0
        t_esc = 20.0

        budget = evaluate_cr_electron_calorimetry(
            energy_gev=energy_gev,
            b_ug=b_ug,
            u_rad_erg_cm3=u_rad,
            n_h_cm3=n_h,
            t_esc_myr=t_esc,
        )
        assert budget.t_syn_myr == pytest.approx(
            cr_electron_synchrotron_time_myr(energy_gev, b_ug), rel=1e-14
        )
        assert budget.t_ic_myr == pytest.approx(
            cr_electron_ic_time_myr(energy_gev, u_rad), rel=1e-14
        )
        assert budget.t_brem_myr == pytest.approx(
            cr_electron_bremsstrahlung_time_myr(n_h), rel=1e-14
        )
        assert budget.t_ion_myr == pytest.approx(
            cr_electron_ionization_time_myr(energy_gev, n_h), rel=1e-14
        )
        assert budget.t_esc_myr == pytest.approx(t_esc, rel=1e-14)


class TestInputValidation:
    """Strict input validation: reject <= 0, non-finite, booleans, non-numbers."""

    @pytest.mark.parametrize("bad", _INVALID_POSITIVE_VALUES)
    def test_bremsstrahlung_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_electron_bremsstrahlung_time_myr(bad)
        with pytest.raises(ValueError):
            cr_electron_bremsstrahlung_time_myr(1.0, t_brem_1cm3_myr=bad)

    @pytest.mark.parametrize("bad", _INVALID_POSITIVE_VALUES)
    def test_ionization_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_electron_ionization_time_myr(bad, 1.0)
        with pytest.raises(ValueError):
            cr_electron_ionization_time_myr(1.0, bad)
        with pytest.raises(ValueError):
            cr_electron_ionization_time_myr(1.0, 1.0, t_ion_1gev_1cm3_myr=bad)

    @pytest.mark.parametrize("bad", _INVALID_POSITIVE_VALUES)
    def test_synchrotron_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_electron_synchrotron_time_myr(bad, 1.0)
        with pytest.raises(ValueError):
            cr_electron_synchrotron_time_myr(1.0, bad)

    @pytest.mark.parametrize("bad", _INVALID_POSITIVE_VALUES)
    def test_ic_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_electron_ic_time_myr(bad, 1e-12)
        with pytest.raises(ValueError):
            cr_electron_ic_time_myr(1.0, bad)

    @pytest.mark.parametrize("bad", _INVALID_POSITIVE_VALUES)
    def test_critical_bfield_and_ub_reject_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            critical_bfield_for_synchrotron_dominance_ug(bad)
        with pytest.raises(ValueError):
            magnetic_energy_density_erg_cm3(bad)

    @pytest.mark.parametrize("bad", _INVALID_POSITIVE_VALUES)
    def test_channel_fractions_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            electron_cooling_channel_fractions(bad, 1.0, 1.0, 1.0, 1.0)
        with pytest.raises(ValueError):
            electron_cooling_channel_fractions(1.0, bad, 1.0, 1.0, 1.0)
        with pytest.raises(ValueError):
            electron_cooling_channel_fractions(1.0, 1.0, bad, 1.0, 1.0)
        with pytest.raises(ValueError):
            electron_cooling_channel_fractions(1.0, 1.0, 1.0, bad, 1.0)
        with pytest.raises(ValueError):
            electron_cooling_channel_fractions(1.0, 1.0, 1.0, 1.0, bad)
