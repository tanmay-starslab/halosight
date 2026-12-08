"""Unit tests for cgs_client.galaxy_cosmic_dust_evolution."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_dust_evolution import (
    CARBONACEOUS_GRAIN_DENSITY_G_CM3,
    DEFAULT_ACCRETION_TAU0_MYR,
    DEFAULT_ASANO13_Z_CRIT_1GYR_ZSOLAR,
    DEFAULT_STELLAR_DTM_FLOOR,
    SILICATE_GRAIN_DENSITY_G_CM3,
    TSAI95_SPUTTERING_TAU0_GYR,
    CosmicDustLifecycleState,
    asano13_critical_metallicity_zsolar,
    cosmic_dust_lifecycle_state,
    equilibrium_dust_to_metals_ratio,
    grain_mass_g,
    ism_grain_accretion_time_myr,
    sn_dust_destruction_time_gyr,
    thermal_sputtering_time_gyr,
)


class TestSNDustDestructionTime:
    """Tests for McKee (1989) / Draine (2009) SN shock destruction timescale."""

    def test_milky_way_benchmark_one_gyr(self) -> None:
        tau = sn_dust_destruction_time_gyr(
            m_ism_msun=5.0e9,
            sn_rate_yr_inv=0.01,
            m_cleared_msun=1000.0,
            efficiency_eps=0.5,
        )
        assert math.isclose(tau, 1.0, rel_tol=1e-12)

    def test_milky_way_benchmark_half_gyr(self) -> None:
        tau = sn_dust_destruction_time_gyr(
            m_ism_msun=5.0e9,
            sn_rate_yr_inv=0.02,
            m_cleared_msun=1000.0,
            efficiency_eps=0.5,
        )
        assert math.isclose(tau, 0.5, rel_tol=1e-12)

    def test_default_parameters_and_scalings(self) -> None:
        base = sn_dust_destruction_time_gyr(5.0e9, 0.01)
        assert math.isclose(base, 5.0, rel_tol=1e-12)

        # Linear in M_ISM
        assert math.isclose(
            sn_dust_destruction_time_gyr(1.0e10, 0.01),
            2.0 * base,
            rel_tol=1e-12,
        )
        # Inverse in R_SN
        assert math.isclose(
            sn_dust_destruction_time_gyr(5.0e9, 0.02),
            0.5 * base,
            rel_tol=1e-12,
        )
        # Inverse in M_cleared
        assert math.isclose(
            sn_dust_destruction_time_gyr(5.0e9, 0.01, m_cleared_msun=2000.0),
            0.5 * base,
            rel_tol=1e-12,
        )
        # Inverse in efficiency_eps, including boundary eps=1.0
        assert math.isclose(
            sn_dust_destruction_time_gyr(5.0e9, 0.01, efficiency_eps=1.0),
            0.1 * base,
            rel_tol=1e-12,
        )

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.0", None])
    def test_rejects_invalid_positive_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            sn_dust_destruction_time_gyr(bad, 0.01)
        with pytest.raises(ValueError):
            sn_dust_destruction_time_gyr(5.0e9, bad)
        with pytest.raises(ValueError):
            sn_dust_destruction_time_gyr(5.0e9, 0.01, m_cleared_msun=bad)

    @pytest.mark.parametrize("bad_eps", [0.0, -0.2, 1.0001, 2.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_efficiency(self, bad_eps: Any) -> None:
        with pytest.raises(ValueError):
            sn_dust_destruction_time_gyr(5.0e9, 0.01, efficiency_eps=bad_eps)

    def test_overflow_raises(self) -> None:
        with pytest.raises(ValueError):
            sn_dust_destruction_time_gyr(1e308, 1e-300, m_cleared_msun=1e-100, efficiency_eps=1e-10)


class TestISMGrainAccretionTime:
    """Tests for Asano et al. (2013, Eq. 20) ISM grain accretion timescale."""

    def test_exact_reference_point(self) -> None:
        tau = ism_grain_accretion_time_myr(1.0)
        assert tau == DEFAULT_ACCRETION_TAU0_MYR

        custom = ism_grain_accretion_time_myr(
            1.0,
            n_h_cm3=100.0,
            temp_k=50.0,
            grain_radius_um=0.1,
            tau0_myr=35.0,
        )
        assert custom == 35.0

    def test_power_law_scalings(self) -> None:
        base = ism_grain_accretion_time_myr(1.0)
        # tau_acc proportional to a
        assert math.isclose(
            ism_grain_accretion_time_myr(1.0, grain_radius_um=0.2),
            2.0 * base,
            rel_tol=1e-12,
        )
        # tau_acc proportional to n_H^-1
        assert math.isclose(
            ism_grain_accretion_time_myr(1.0, n_h_cm3=400.0),
            0.25 * base,
            rel_tol=1e-12,
        )
        # tau_acc proportional to T^-1/2
        assert math.isclose(
            ism_grain_accretion_time_myr(1.0, temp_k=200.0),
            0.5 * base,
            rel_tol=1e-12,
        )
        # tau_acc proportional to Z^-1
        assert math.isclose(
            ism_grain_accretion_time_myr(0.1),
            10.0 * base,
            rel_tol=1e-12,
        )

    @pytest.mark.parametrize("bad", [0.0, -5.0, math.nan, math.inf, -math.inf, True, False, "10"])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            ism_grain_accretion_time_myr(bad)
        with pytest.raises(ValueError):
            ism_grain_accretion_time_myr(1.0, n_h_cm3=bad)
        with pytest.raises(ValueError):
            ism_grain_accretion_time_myr(1.0, temp_k=bad)
        with pytest.raises(ValueError):
            ism_grain_accretion_time_myr(1.0, grain_radius_um=bad)
        with pytest.raises(ValueError):
            ism_grain_accretion_time_myr(1.0, tau0_myr=bad)


class TestAsano13CriticalMetallicity:
    """Tests for Asano et al. (2013) critical metallicity Z_crit."""

    def test_reference_and_scaling(self) -> None:
        assert math.isclose(
            asano13_critical_metallicity_zsolar(1.0),
            DEFAULT_ASANO13_Z_CRIT_1GYR_ZSOLAR,
            rel_tol=1e-12,
        )
        # Faster SF (0.25 Gyr) -> 2x higher Z_crit
        assert math.isclose(
            asano13_critical_metallicity_zsolar(0.25),
            0.2,
            rel_tol=1e-12,
        )
        # Slower SF (4.0 Gyr) -> 0.5x lower Z_crit
        assert math.isclose(
            asano13_critical_metallicity_zsolar(4.0),
            0.05,
            rel_tol=1e-12,
        )
        # Custom normalization
        assert math.isclose(
            asano13_critical_metallicity_zsolar(1.0, z_crit_1gyr_zsolar=0.15),
            0.15,
            rel_tol=1e-12,
        )

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False, None])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            asano13_critical_metallicity_zsolar(bad)
        with pytest.raises(ValueError):
            asano13_critical_metallicity_zsolar(1.0, z_crit_1gyr_zsolar=bad)


class TestEquilibriumDustToMetalsRatio:
    """Tests for steady-state equilibrium dust-to-metals ratio."""

    def test_accretion_dominated_analytic_values(self) -> None:
        # tau_acc / tau_dest = 0.2 -> DTM = 0.8
        assert math.isclose(
            equilibrium_dust_to_metals_ratio(20.0, 100.0),
            0.8,
            rel_tol=1e-12,
        )
        # tau_acc / tau_dest = 0.02 -> DTM = 0.98
        assert math.isclose(
            equilibrium_dust_to_metals_ratio(20.0, 1000.0),
            0.98,
            rel_tol=1e-12,
        )

    def test_destruction_dominated_returns_floor(self) -> None:
        assert equilibrium_dust_to_metals_ratio(100.0, 100.0) == DEFAULT_STELLAR_DTM_FLOOR
        assert equilibrium_dust_to_metals_ratio(500.0, 100.0) == DEFAULT_STELLAR_DTM_FLOOR
        assert equilibrium_dust_to_metals_ratio(500.0, 100.0, stellar_dtm_floor=0.25) == 0.25

    def test_smooth_continuous_transition_and_bounds(self) -> None:
        floor = 0.15
        # Just below transition ratio (1 - floor = 0.85)
        below = equilibrium_dust_to_metals_ratio(84.999, 100.0, stellar_dtm_floor=floor)
        at_trans = equilibrium_dust_to_metals_ratio(85.0, 100.0, stellar_dtm_floor=floor)
        above = equilibrium_dust_to_metals_ratio(85.001, 100.0, stellar_dtm_floor=floor)
        assert below > floor
        assert math.isclose(below, floor, abs_tol=1e-4)
        assert math.isclose(at_trans, floor, rel_tol=1e-12)
        assert above == floor

        # Monotonicity across a grid of tau_acc / tau_dest
        ratios = [1e-6, 0.01, 0.2, 0.5, 0.84, 0.85, 0.9, 1.0, 2.0, 10.0]
        dtms = [equilibrium_dust_to_metals_ratio(r, 1.0, stellar_dtm_floor=floor) for r in ratios]
        for d in dtms:
            assert floor <= d < 1.0
        for earlier, later in zip(dtms, dtms[1:]):
            assert earlier >= later

    def test_extreme_accretion_strictly_below_one(self) -> None:
        dtm = equilibrium_dust_to_metals_ratio(1.0e-30, 1.0)
        assert DEFAULT_STELLAR_DTM_FLOOR <= dtm < 1.0

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_timescales(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            equilibrium_dust_to_metals_ratio(bad, 100.0)
        with pytest.raises(ValueError):
            equilibrium_dust_to_metals_ratio(20.0, bad)

    @pytest.mark.parametrize("bad_floor", [0.0, -0.1, 1.0, 1.5, math.nan, math.inf, True, False])
    def test_rejects_invalid_floor(self, bad_floor: Any) -> None:
        with pytest.raises(ValueError):
            equilibrium_dust_to_metals_ratio(20.0, 100.0, stellar_dtm_floor=bad_floor)


class TestThermalSputteringTime:
    """Tests for Tsai & Mathews (1995, Eq. 14) thermal sputtering timescale."""

    def test_reference_point_and_high_t_plateau(self) -> None:
        # At a=0.1 um, n_H=1e-3 cm^-3, T=2e6 K -> 0.17 * (1 + 1) = 0.34 Gyr
        tau_ref = thermal_sputtering_time_gyr(0.1, 1.0e-3, 2.0e6)
        assert math.isclose(tau_ref, 2.0 * TSAI95_SPUTTERING_TAU0_GYR, rel_tol=1e-12)

        # Very hot T = 1e9 K approaches plateau 0.17 Gyr
        tau_hot = thermal_sputtering_time_gyr(0.1, 1.0e-3, 1.0e9)
        assert math.isclose(tau_hot, TSAI95_SPUTTERING_TAU0_GYR, rel_tol=1e-5)

    def test_cluster_core_fast_vs_cool_gas_slow(self) -> None:
        # Dense hot cluster core: n_H = 0.1 cm^-3, T = 5e7 K -> ~1.7 Myr (0.0017 Gyr)
        tau_cluster = thermal_sputtering_time_gyr(0.1, 0.1, 5.0e7)
        assert tau_cluster < 0.005

        # Cool gas: T = 1e4 K, n_H = 1e-3 cm^-3 -> >> Hubble time (~1e5 Gyr)
        tau_cool = thermal_sputtering_time_gyr(0.1, 1.0e-3, 1.0e4)
        assert tau_cool > 1.0e4

    def test_linear_radius_and_inverse_density_scaling(self) -> None:
        base = thermal_sputtering_time_gyr(0.1, 1.0e-3, 2.0e6)
        assert math.isclose(thermal_sputtering_time_gyr(0.3, 1.0e-3, 2.0e6), 3.0 * base, rel_tol=1e-12)
        assert math.isclose(thermal_sputtering_time_gyr(0.1, 1.0e-2, 2.0e6), 0.1 * base, rel_tol=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(bad, 1.0e-3, 2.0e6)
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(0.1, bad, 2.0e6)
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(0.1, 1.0e-3, bad)

    def test_extreme_low_temp_overflow_raises(self) -> None:
        with pytest.raises(ValueError):
            thermal_sputtering_time_gyr(0.1, 1.0e-3, 1.0e-200)


class TestGrainMass:
    """Tests for spherical dust grain mass."""

    def test_silicate_and_carbonaceous_masses(self) -> None:
        m_sil = grain_mass_g(0.1)
        expected_sil = (4.0 / 3.0) * math.pi * (1.0e-5**3) * SILICATE_GRAIN_DENSITY_G_CM3
        assert math.isclose(m_sil, expected_sil, rel_tol=1e-12)

        m_carb = grain_mass_g(0.1, material_density_g_cm3=CARBONACEOUS_GRAIN_DENSITY_G_CM3)
        assert math.isclose(
            m_carb / m_sil,
            CARBONACEOUS_GRAIN_DENSITY_G_CM3 / SILICATE_GRAIN_DENSITY_G_CM3,
            rel_tol=1e-12,
        )

    def test_cubic_radius_scaling(self) -> None:
        m1 = grain_mass_g(0.1)
        m2 = grain_mass_g(0.2)
        assert math.isclose(m2, 8.0 * m1, rel_tol=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -0.1, math.nan, math.inf, True, False, "0.1"])
    def test_rejects_invalid_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            grain_mass_g(bad)
        with pytest.raises(ValueError):
            grain_mass_g(0.1, material_density_g_cm3=bad)


class TestCosmicDustLifecycleState:
    """Tests for the frozen CosmicDustLifecycleState summary and builder."""

    def test_milky_way_like_accretion_dominated_state(self) -> None:
        state = cosmic_dust_lifecycle_state(
            m_ism_msun=5.0e9,
            sn_rate_yr_inv=0.01,
            z_solar=1.0,
            star_formation_timescale_gyr=2.0,
            efficiency_eps=0.5,
        )
        assert isinstance(state, CosmicDustLifecycleState)
        assert math.isclose(state.tau_dest_gyr, 1.0, rel_tol=1e-12)
        assert math.isclose(state.tau_acc_myr, 20.0, rel_tol=1e-12)
        assert math.isclose(state.z_crit_zsolar, 0.1 / math.sqrt(2.0), rel_tol=1e-12)
        assert math.isclose(state.equilibrium_dtm, 1.0 - 20.0 / 1000.0, rel_tol=1e-12)
        assert math.isclose(state.tau_sput_gyr, 0.34, rel_tol=1e-12)
        assert state.is_accretion_dominated is True
        assert state.is_above_critical_metallicity is True

        # Verify frozen immutability
        with pytest.raises(FrozenInstanceError):
            state.z_solar = 2.0  # type: ignore[misc]

    def test_low_metallicity_destruction_dominated_state(self) -> None:
        state = cosmic_dust_lifecycle_state(
            m_ism_msun=1.0e8,
            sn_rate_yr_inv=0.05,
            z_solar=0.02,
            star_formation_timescale_gyr=0.25,
            efficiency_eps=0.5,
        )
        assert state.is_accretion_dominated is False
        assert state.is_above_critical_metallicity is False
        assert state.equilibrium_dtm == DEFAULT_STELLAR_DTM_FLOOR

    def test_dataclass_post_init_rejects_invalid_fields(self) -> None:
        with pytest.raises(ValueError):
            CosmicDustLifecycleState(
                z_solar=1.0,
                z_crit_zsolar=0.1,
                tau_dest_gyr=1.0,
                tau_acc_myr=20.0,
                equilibrium_dtm=1.0,  # must be < 1.0
                tau_sput_gyr=0.34,
                grain_mass_g=1.38e-14,
                is_accretion_dominated=True,
                is_above_critical_metallicity=True,
            )
        with pytest.raises(ValueError):
            CosmicDustLifecycleState(
                z_solar=1.0,
                z_crit_zsolar=0.1,
                tau_dest_gyr=1.0,
                tau_acc_myr=20.0,
                equilibrium_dtm=0.5,
                tau_sput_gyr=0.34,
                grain_mass_g=1.38e-14,
                is_accretion_dominated=1,  # type: ignore[arg-type]
                is_above_critical_metallicity=True,
            )
