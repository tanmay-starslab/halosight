"""Unit tests for cgs_client.galaxy_agn_narrow_line_region."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_agn_narrow_line_region import (
    CARNIANI15_REF_LOIII_ERG_S,
    CARNIANI15_REF_MASS_MSUN,
    CARNIANI15_REF_NE_CM3,
    CASE_B_ALPHA_HB_EFF_1E4K_CM3_S,
    DEFAULT_IONIZED_MEAN_MOLECULAR_WEIGHT,
    GAUSSIAN_W80_TO_SIGMA,
    HBETA_ENERGY_ERG,
    HBETA_MASS_PREFACTOR_MSUN_CM3_PER_ERG_S,
    HECKMAN04_C_OIII_DUST_CORRECTED,
    HECKMAN04_C_OIII_OBSERVED,
    JULIAN_YEAR_S,
    LAMASTRA09_C_OIII_HIGH,
    LAMASTRA09_C_OIII_LOW,
    LAMASTRA09_C_OIII_MID,
    PARSEC_CM,
    PROTON_MASS_G,
    SOLAR_MASS_G,
    SPEED_OF_LIGHT_CM_S,
    AGNNLRSummary,
    OutflowEnergetics,
    carniani15_ionized_mass_from_oiii_msun,
    heckman04_lbol_from_oiii_erg_s,
    ionized_gas_mass_from_hbeta_msun,
    lamastra09_lbol_from_oiii_erg_s,
    liu13_nlr_radius_pc,
    liu13_oiii_luminosity_from_radius_erg_s,
    nlr_outflow_coupling_efficiency,
    nlr_outflow_energetics,
    oiii_w80_to_velocity_dispersion_kms,
    summarize_agn_nlr,
    velocity_dispersion_to_oiii_w80_kms,
)

INVALID_POSITIVE_INPUTS = [
    0,
    0.0,
    -1.0,
    -1e42,
    float("nan"),
    float("inf"),
    float("-inf"),
    True,
    False,
    "1e42",
    None,
]


class TestBolometricCorrections:
    """Tests for [O III] 5007 Å bolometric luminosity estimators."""

    def test_heckman04_observed_default(self) -> None:
        l_oiii = 1.0e42
        l_bol = heckman04_lbol_from_oiii_erg_s(l_oiii)
        assert l_bol == pytest.approx(HECKMAN04_C_OIII_OBSERVED * l_oiii, rel=1e-12)
        assert l_bol == pytest.approx(3.5e45, rel=1e-12)

    def test_heckman04_dust_corrected(self) -> None:
        l_oiii = 1.0e42
        l_bol = heckman04_lbol_from_oiii_erg_s(l_oiii, dust_corrected=True)
        assert l_bol == pytest.approx(HECKMAN04_C_OIII_DUST_CORRECTED * l_oiii, rel=1e-12)
        assert l_bol == pytest.approx(6.0e44, rel=1e-12)

    def test_heckman04_rejects_non_bool_flag(self) -> None:
        with pytest.raises(ValueError, match="dust_corrected"):
            heckman04_lbol_from_oiii_erg_s(1.0e42, dust_corrected=1)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_heckman04_rejects_invalid_luminosity(self, bad: object) -> None:
        with pytest.raises(ValueError):
            heckman04_lbol_from_oiii_erg_s(bad)  # type: ignore[arg-type]

    def test_lamastra09_three_luminosity_bins(self) -> None:
        assert lamastra09_lbol_from_oiii_erg_s(1.0e39) == pytest.approx(LAMASTRA09_C_OIII_LOW * 1.0e39, rel=1e-12)
        assert lamastra09_lbol_from_oiii_erg_s(1.0e40) == pytest.approx(LAMASTRA09_C_OIII_MID * 1.0e40, rel=1e-12)
        assert lamastra09_lbol_from_oiii_erg_s(5.0e41) == pytest.approx(LAMASTRA09_C_OIII_MID * 5.0e41, rel=1e-12)
        assert lamastra09_lbol_from_oiii_erg_s(1.0e42) == pytest.approx(LAMASTRA09_C_OIII_HIGH * 1.0e42, rel=1e-12)
        assert lamastra09_lbol_from_oiii_erg_s(1.0e43) == pytest.approx(LAMASTRA09_C_OIII_HIGH * 1.0e43, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_lamastra09_rejects_invalid_luminosity(self, bad: object) -> None:
        with pytest.raises(ValueError):
            lamastra09_lbol_from_oiii_erg_s(bad)  # type: ignore[arg-type]


class TestLiu13NLRSizeLuminosity:
    """Tests for Liu et al. (2013, Eq. 2) NLR size-luminosity relation."""

    def test_reference_radius_at_1e42(self) -> None:
        r_pc = liu13_nlr_radius_pc(1.0e42)
        assert r_pc == pytest.approx(10.0**3.746, rel=1e-12)
        assert r_pc / 1000.0 == pytest.approx(5.571857, rel=1e-5)

    def test_monotonic_increasing_and_power_law_scaling(self) -> None:
        lums = [1.0e39, 1.0e40, 1.0e41, 1.0e42, 1.0e43, 1.0e44]
        radii = [liu13_nlr_radius_pc(lum) for lum in lums]
        assert all(r1 < r2 for r1, r2 in zip(radii, radii[1:]))
        # Slope = 0.25 -> 16x luminosity yields exactly 2x radius.
        assert liu13_nlr_radius_pc(16.0e42) == pytest.approx(2.0 * liu13_nlr_radius_pc(1.0e42), rel=1e-12)

    def test_round_trip_inverse(self) -> None:
        for lum in (1.0e39, 3.5e41, 1.0e42, 7.2e43, 1.0e45):
            r_pc = liu13_nlr_radius_pc(lum)
            recovered = liu13_oiii_luminosity_from_radius_erg_s(r_pc)
            assert recovered == pytest.approx(lum, rel=1e-12)

    def test_custom_parameters(self) -> None:
        r_pc = liu13_nlr_radius_pc(1.0e43, log10_r0_pc=3.5, slope=0.5, log10_l0_erg_s=41.0)
        assert r_pc == pytest.approx(10.0**4.5, rel=1e-12)
        assert liu13_oiii_luminosity_from_radius_erg_s(
            r_pc, log10_r0_pc=3.5, slope=0.5, log10_l0_erg_s=41.0
        ) == pytest.approx(1.0e43, rel=1e-12)

    def test_inverse_rejects_zero_slope(self) -> None:
        with pytest.raises(ValueError, match="slope"):
            liu13_oiii_luminosity_from_radius_erg_s(5000.0, slope=0.0)

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflow"):
            liu13_nlr_radius_pc(1.0e42, log10_r0_pc=400.0)
        with pytest.raises(ValueError, match="overflow"):
            liu13_oiii_luminosity_from_radius_erg_s(1.0e10, slope=1.0e-4)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            liu13_nlr_radius_pc(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            liu13_oiii_luminosity_from_radius_erg_s(bad)  # type: ignore[arg-type]


class TestIonizedGasMass:
    """Tests for Hβ Case B and Carniani et al. (2015) [O III] ionized gas mass estimators."""

    def test_hbeta_first_principles_value(self) -> None:
        m_ion = ionized_gas_mass_from_hbeta_msun(1.0e41, 100.0)
        expected = (
            DEFAULT_IONIZED_MEAN_MOLECULAR_WEIGHT
            * PROTON_MASS_G
            * 1.0e41
            / (HBETA_ENERGY_ERG * CASE_B_ALPHA_HB_EFF_1E4K_CM3_S * 100.0 * SOLAR_MASS_G)
        )
        assert m_ion == pytest.approx(expected, rel=1e-12)
        assert m_ion == pytest.approx(HBETA_MASS_PREFACTOR_MSUN_CM3_PER_ERG_S * 1.0e39, rel=1e-12)
        # Order-of-magnitude physical check: ~9.5e6 M_sun (~1e7 M_sun) at L_Hb=1e41, n_e=100.
        assert 9.0e6 < m_ion < 1.1e7

    def test_hbeta_scaling_relations(self) -> None:
        base = ionized_gas_mass_from_hbeta_msun(1.0e41, 100.0)
        assert ionized_gas_mass_from_hbeta_msun(2.0e41, 100.0) == pytest.approx(2.0 * base, rel=1e-12)
        assert ionized_gas_mass_from_hbeta_msun(1.0e41, 200.0) == pytest.approx(0.5 * base, rel=1e-12)
        assert ionized_gas_mass_from_hbeta_msun(1.0e41, 100.0, mu=2.8) == pytest.approx(2.0 * base, rel=1e-12)
        assert ionized_gas_mass_from_hbeta_msun(
            1.0e41, 100.0, alpha_hb_eff_cm3_s=2.0 * CASE_B_ALPHA_HB_EFF_1E4K_CM3_S
        ) == pytest.approx(0.5 * base, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_hbeta_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            ionized_gas_mass_from_hbeta_msun(bad, 100.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ionized_gas_mass_from_hbeta_msun(1.0e41, bad)  # type: ignore[arg-type]

    def test_carniani15_exact_reference(self) -> None:
        m_ion = carniani15_ionized_mass_from_oiii_msun(CARNIANI15_REF_LOIII_ERG_S, CARNIANI15_REF_NE_CM3)
        assert m_ion == pytest.approx(CARNIANI15_REF_MASS_MSUN, rel=1e-12)
        assert m_ion == pytest.approx(4.0e7, rel=1e-12)

    def test_carniani15_scalings(self) -> None:
        base = carniani15_ionized_mass_from_oiii_msun(1.0e44, 500.0, z_solar=1.0)
        assert carniani15_ionized_mass_from_oiii_msun(2.5e44, 500.0) == pytest.approx(2.5 * base, rel=1e-12)
        assert carniani15_ionized_mass_from_oiii_msun(1.0e44, 1000.0) == pytest.approx(0.5 * base, rel=1e-12)
        assert carniani15_ionized_mass_from_oiii_msun(1.0e44, 500.0, z_solar=0.5) == pytest.approx(
            2.0 * base, rel=1e-12
        )

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_carniani15_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            carniani15_ionized_mass_from_oiii_msun(bad, 500.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            carniani15_ionized_mass_from_oiii_msun(1.0e44, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            carniani15_ionized_mass_from_oiii_msun(1.0e44, 500.0, z_solar=bad)  # type: ignore[arg-type]


class TestKinematicsAndOutflowEnergetics:
    """Tests for W80 conversion, coupling efficiency, and outflow energetics."""

    def test_gaussian_w80_constant_satisfies_erf_definition(self) -> None:
        assert math.erf(GAUSSIAN_W80_TO_SIGMA / (2.0 * math.sqrt(2.0))) == pytest.approx(0.8, abs=1e-15)

    def test_w80_to_sigma_exact_and_round_trip(self) -> None:
        assert oiii_w80_to_velocity_dispersion_kms(2.56310313) == pytest.approx(1.0, rel=1e-8)
        assert oiii_w80_to_velocity_dispersion_kms(GAUSSIAN_W80_TO_SIGMA) == pytest.approx(1.0, rel=1e-15)
        for w80 in (150.0, 600.0, 1450.0):
            sigma = oiii_w80_to_velocity_dispersion_kms(w80)
            assert velocity_dispersion_to_oiii_w80_kms(sigma) == pytest.approx(w80, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_w80_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            oiii_w80_to_velocity_dispersion_kms(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            velocity_dispersion_to_oiii_w80_kms(bad)  # type: ignore[arg-type]

    def test_coupling_efficiency(self) -> None:
        eps = nlr_outflow_coupling_efficiency(5.0e43, 1.0e46)
        assert eps == pytest.approx(0.005, rel=1e-12)

    @pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
    def test_coupling_efficiency_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            nlr_outflow_coupling_efficiency(bad, 1.0e46)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nlr_outflow_coupling_efficiency(5.0e43, bad)  # type: ignore[arg-type]

    def test_outflow_energetics_cgs_consistency(self) -> None:
        m_out = 1.0e7
        v_out = 1000.0
        r_out = 1000.0
        l_bol = 1.0e46
        energetics = nlr_outflow_energetics(m_out, v_out, r_out, geometry_factor=3.0, l_bol_erg_s=l_bol)
        assert isinstance(energetics, OutflowEnergetics)

        v_cm_s = v_out * 1.0e5
        m_dot_g_s = 3.0 * (m_out * SOLAR_MASS_G) * v_cm_s / (r_out * PARSEC_CM)
        expected_mdot = m_dot_g_s * JULIAN_YEAR_S / SOLAR_MASS_G
        expected_ekin = 0.5 * m_dot_g_s * v_cm_s**2
        expected_pdot = m_dot_g_s * v_cm_s

        assert energetics.mass_outflow_rate_msun_yr == pytest.approx(expected_mdot, rel=1e-12)
        assert energetics.kinetic_power_erg_s == pytest.approx(expected_ekin, rel=1e-12)
        assert energetics.momentum_rate_dyne == pytest.approx(expected_pdot, rel=1e-12)
        assert energetics.coupling_efficiency == pytest.approx(expected_ekin / l_bol, rel=1e-12)
        assert energetics.momentum_boost_factor == pytest.approx(
            expected_pdot / (l_bol / SPEED_OF_LIGHT_CM_S), rel=1e-12
        )

        # Frozen dataclass immutability check.
        with pytest.raises(dataclasses.FrozenInstanceError):
            energetics.v_out_kms = 500.0  # type: ignore[misc]

    def test_outflow_energetics_without_lbol(self) -> None:
        energetics = nlr_outflow_energetics(1.0e7, 800.0, 2000.0, geometry_factor=1.0)
        assert energetics.coupling_efficiency is None
        assert energetics.momentum_boost_factor is None


class TestSummarizeAGNNLR:
    """Tests for the consolidated AGNNLRSummary helper."""

    def test_minimal_summary(self) -> None:
        summary = summarize_agn_nlr(1.0e42)
        assert isinstance(summary, AGNNLRSummary)
        assert summary.l_oiii_erg_s == pytest.approx(1.0e42)
        assert summary.dust_corrected is False
        assert summary.l_bol_erg_s == pytest.approx(3.5e45, rel=1e-12)
        assert summary.r_nlr_pc == pytest.approx(liu13_nlr_radius_pc(1.0e42), rel=1e-12)
        assert summary.m_ion_oiii_msun is None
        assert summary.m_ion_hbeta_msun is None
        assert summary.sigma_v_kms is None
        assert summary.outflow is None

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.l_bol_erg_s = 0.0  # type: ignore[misc]

    def test_full_summary_with_outflow(self) -> None:
        summary = summarize_agn_nlr(
            1.0e43,
            dust_corrected=True,
            n_e_cm3=500.0,
            z_solar=1.0,
            l_hbeta_erg_s=1.0e42,
            w80_kms=1281.5515655446006,
            v_out_kms=1000.0,
        )
        assert summary.l_bol_erg_s == pytest.approx(6.0e45, rel=1e-12)
        assert summary.m_ion_oiii_msun == pytest.approx(4.0e6, rel=1e-12)
        assert summary.m_ion_hbeta_msun == pytest.approx(ionized_gas_mass_from_hbeta_msun(1.0e42, 500.0), rel=1e-12)
        assert summary.sigma_v_kms == pytest.approx(500.0, rel=1e-12)
        assert summary.outflow is not None
        assert summary.outflow.r_out_pc == pytest.approx(summary.r_nlr_pc, rel=1e-12)
        assert summary.outflow.coupling_efficiency is not None
        assert summary.outflow.coupling_efficiency > 0.0

    def test_summary_validates_optional_parameters_even_when_unused(self) -> None:
        with pytest.raises(ValueError, match="z_solar"):
            summarize_agn_nlr(1.0e42, z_solar=-1.0)
        with pytest.raises(ValueError, match="geometry_factor"):
            summarize_agn_nlr(1.0e42, geometry_factor=0.0)
        with pytest.raises(ValueError, match="l_hbeta_erg_s"):
            summarize_agn_nlr(1.0e42, l_hbeta_erg_s=-10.0)
        with pytest.raises(ValueError, match="r_out_pc"):
            summarize_agn_nlr(1.0e42, r_out_pc=0.0)
