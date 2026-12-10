"""Tests for pure-Python star-forming galaxy gamma-ray and neutrino calorimetry."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_ray_gamma import (
    DEFAULT_ACKERMANN12_ALPHA,
    DEFAULT_ACKERMANN12_BETA,
    DEFAULT_E_SN_PER_MSUN_ERG,
    DEFAULT_ETA_CR,
    DEFAULT_GAMMA_TO_ALL_FLAVOR_NU_RATIO,
    DEFAULT_INELASTICITY_K,
    DEFAULT_MEAN_PHOTON_GEV,
    DEFAULT_PI0_FRACTION,
    DEFAULT_SIGMA_PP_CM2,
    GEV_ERG,
    JULIAN_YEAR_S,
    MPC_CM,
    PROTON_MASS_G,
    GammaCalorimetryParams,
    GammaCalorimetrySummary,
    ackermann12_gamma_luminosity_erg_s,
    calorimetric_gamma_luminosity_erg_s,
    gamma_calorimetric_efficiency,
    gamma_calorimetry_summary,
    gamma_photon_flux_from_luminosity,
    hadronic_neutrino_from_gamma_luminosity_erg_s,
    proton_pion_optical_depth,
)


class TestAckermann12Relation:
    def test_exact_pivot_normalization(self) -> None:
        l_gamma = ackermann12_gamma_luminosity_erg_s(1.0e10)
        assert l_gamma == pytest.approx(10.0**39.28, rel=1e-12)
        assert math.log10(l_gamma) == pytest.approx(39.28, abs=1e-12)

    def test_superlinear_scaling_with_l_ir(self) -> None:
        l_disk = ackermann12_gamma_luminosity_erg_s(1.0e10)
        l_sb = ackermann12_gamma_luminosity_erg_s(1.0e11)
        l_ulirg = ackermann12_gamma_luminosity_erg_s(1.0e12)

        assert l_sb / l_disk == pytest.approx(10.0**1.17, rel=1e-12)
        assert l_ulirg / l_disk == pytest.approx(10.0 ** (2.0 * 1.17), rel=1e-12)
        # Rising L_gamma / L_IR ratio reflects rising calorimetry in starbursts
        assert (l_ulirg / 1.0e12) > (l_sb / 1.0e11) > (l_disk / 1.0e10)

    def test_custom_alpha_and_beta(self) -> None:
        l_gamma = ackermann12_gamma_luminosity_erg_s(1.0e11, alpha=1.0, beta=39.0)
        assert l_gamma == pytest.approx(1.0e40, rel=1e-12)

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            ackermann12_gamma_luminosity_erg_s(1.0e20, alpha=100.0, beta=39.28)

    @pytest.mark.parametrize("bad_l_ir", [0.0, -1.0e10, math.nan, math.inf, -math.inf, True, False, "1e10"])
    def test_invalid_l_ir_rejected(self, bad_l_ir: Any) -> None:
        with pytest.raises(ValueError):
            ackermann12_gamma_luminosity_erg_s(bad_l_ir)

    @pytest.mark.parametrize("bad_param", [math.nan, math.inf, -math.inf, True, False, "1.17"])
    def test_invalid_alpha_or_beta_rejected(self, bad_param: Any) -> None:
        with pytest.raises(ValueError):
            ackermann12_gamma_luminosity_erg_s(1.0e10, alpha=bad_param)
        with pytest.raises(ValueError):
            ackermann12_gamma_luminosity_erg_s(1.0e10, beta=bad_param)


class TestCalorimetricLimitAndEfficiency:
    def test_canonical_unit_sfr_calorimetric_limit(self) -> None:
        l_cal = calorimetric_gamma_luminosity_erg_s(1.0)
        expected = (1.0 / 3.0) * 0.10 * (1.0 / JULIAN_YEAR_S) * 1.0e49
        assert l_cal == pytest.approx(expected, rel=1e-12)
        # ~1.06e40 erg/s per M_sun/yr for eta_cr = 0.10
        assert l_cal == pytest.approx(1.0562696e40, rel=1e-5)

    def test_linear_scaling_with_parameters(self) -> None:
        base = calorimetric_gamma_luminosity_erg_s(2.0)
        doubled_sfr = calorimetric_gamma_luminosity_erg_s(4.0)
        doubled_eta = calorimetric_gamma_luminosity_erg_s(2.0, eta_cr=0.20)
        doubled_esn = calorimetric_gamma_luminosity_erg_s(2.0, e_sn_per_msun_erg=2.0e49)
        doubled_pi0 = calorimetric_gamma_luminosity_erg_s(2.0, pi0_fraction=2.0 / 3.0)

        assert doubled_sfr == pytest.approx(2.0 * base, rel=1e-12)
        assert doubled_eta == pytest.approx(2.0 * base, rel=1e-12)
        assert doubled_esn == pytest.approx(2.0 * base, rel=1e-12)
        assert doubled_pi0 == pytest.approx(2.0 * base, rel=1e-12)

    def test_unit_interval_upper_boundaries_allowed(self) -> None:
        l_cal = calorimetric_gamma_luminosity_erg_s(1.0, eta_cr=1.0, pi0_fraction=1.0)
        assert l_cal == pytest.approx(1.0e49 / JULIAN_YEAR_S, rel=1e-12)

    @pytest.mark.parametrize("bad_frac", [0.0, -0.1, 1.01, math.nan, math.inf, True, False])
    def test_invalid_eta_cr_and_pi0_fraction(self, bad_frac: Any) -> None:
        with pytest.raises(ValueError):
            calorimetric_gamma_luminosity_erg_s(1.0, eta_cr=bad_frac)
        with pytest.raises(ValueError):
            calorimetric_gamma_luminosity_erg_s(1.0, pi0_fraction=bad_frac)

    @pytest.mark.parametrize("bad_pos", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_sfr_and_e_sn(self, bad_pos: Any) -> None:
        with pytest.raises(ValueError):
            calorimetric_gamma_luminosity_erg_s(bad_pos)
        with pytest.raises(ValueError):
            calorimetric_gamma_luminosity_erg_s(1.0, e_sn_per_msun_erg=bad_pos)

    def test_efficiency_mw_vs_starburst_benchmarks(self) -> None:
        # Milky Way: SFR ~ 1.5 M_sun/yr, L_gamma ~ 1.5e39 erg/s -> f_cal ~ 0.1
        mw_cal = calorimetric_gamma_luminosity_erg_s(1.5)
        mw_eff = gamma_calorimetric_efficiency(1.5e39, mw_cal)
        assert 0.05 < mw_eff < 0.2

        # M82: SFR ~ 3-4 M_sun/yr, L_gamma ~ 1.5e40 erg/s -> f_cal ~ 0.4-0.5
        m82_cal = calorimetric_gamma_luminosity_erg_s(3.5)
        m82_eff = gamma_calorimetric_efficiency(1.5e40, m82_cal)
        assert 0.3 < m82_eff < 0.7

        # Unclamped super-calorimetric excess (e.g., AGN contribution)
        assert gamma_calorimetric_efficiency(2.0e41, 1.0e41) == pytest.approx(2.0, rel=1e-12)

    @pytest.mark.parametrize("bad_val", [0.0, -1.0e39, math.nan, math.inf, True, False])
    def test_invalid_efficiency_inputs(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            gamma_calorimetric_efficiency(bad_val, 1.0e40)
        with pytest.raises(ValueError):
            gamma_calorimetric_efficiency(1.0e39, bad_val)


class TestHadronicNeutrinoLuminosity:
    def test_default_three_halves_ratio(self) -> None:
        l_gamma = 1.5e40
        l_nu_all = hadronic_neutrino_from_gamma_luminosity_erg_s(l_gamma)
        assert l_nu_all == pytest.approx(1.5 * l_gamma, rel=1e-12)
        # Single flavor after 1:1:1 oscillations is (1/2) L_gamma
        assert l_nu_all / 3.0 == pytest.approx(0.5 * l_gamma, rel=1e-12)

    def test_custom_ratio(self) -> None:
        assert hadronic_neutrino_from_gamma_luminosity_erg_s(
            2.0e40, gamma_to_all_flavor_nu_ratio=1.2
        ) == pytest.approx(2.4e40, rel=1e-12)

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_inputs(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            hadronic_neutrino_from_gamma_luminosity_erg_s(bad_val)
        with pytest.raises(ValueError):
            hadronic_neutrino_from_gamma_luminosity_erg_s(1.0e40, gamma_to_all_flavor_nu_ratio=bad_val)


class TestProtonPionOpticalDepth:
    def test_exact_formula_and_physical_regimes(self) -> None:
        sigma_gas = 10.0  # g/cm^2 (extreme ULIRG core like Arp 220)
        tau = proton_pion_optical_depth(sigma_gas)
        expected = (DEFAULT_INELASTICITY_K * DEFAULT_SIGMA_PP_CM2 * sigma_gas) / PROTON_MASS_G
        assert tau == pytest.approx(expected, rel=1e-12)
        assert 0.05 < tau < 0.2

        # Milky Way disk Sigma_gas ~ 2e-3 g/cm^2 -> optically thin per single crossing
        tau_mw = proton_pion_optical_depth(2.0e-3)
        assert 1.0e-5 < tau_mw < 1.0e-4

    def test_inelasticity_upper_boundary_allowed(self) -> None:
        tau = proton_pion_optical_depth(1.0, inelasticity_k=1.0)
        assert tau == pytest.approx(DEFAULT_SIGMA_PP_CM2 / PROTON_MASS_G, rel=1e-12)

    @pytest.mark.parametrize("bad_pos", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_sigma_gas_or_sigma_pp(self, bad_pos: Any) -> None:
        with pytest.raises(ValueError):
            proton_pion_optical_depth(bad_pos)
        with pytest.raises(ValueError):
            proton_pion_optical_depth(1.0, sigma_pp_cm2=bad_pos)

    @pytest.mark.parametrize("bad_k", [0.0, -0.5, 1.1, math.nan, math.inf, True, False])
    def test_invalid_inelasticity(self, bad_k: Any) -> None:
        with pytest.raises(ValueError):
            proton_pion_optical_depth(1.0, inelasticity_k=bad_k)


class TestGammaPhotonFlux:
    def test_m82_benchmark_and_exact_formula(self) -> None:
        l_gamma = 1.5e40
        d_mpc = 3.5
        flux = gamma_photon_flux_from_luminosity(l_gamma, d_mpc)
        d_cm = d_mpc * MPC_CM
        expected = l_gamma / (4.0 * math.pi * d_cm * d_cm * (1.0 * GEV_ERG))
        assert flux == pytest.approx(expected, rel=1e-12)
        # M82 Fermi-LAT flux ~ few x 10^-9 ph cm^-2 s^-1
        assert 1.0e-9 < flux < 2.0e-8

    def test_inverse_square_distance_and_energy_scaling(self) -> None:
        f1 = gamma_photon_flux_from_luminosity(1.0e40, 5.0, mean_photon_gev=1.0)
        f_far = gamma_photon_flux_from_luminosity(1.0e40, 10.0, mean_photon_gev=1.0)
        f_hard = gamma_photon_flux_from_luminosity(1.0e40, 5.0, mean_photon_gev=2.0)

        assert f_far == pytest.approx(f1 / 4.0, rel=1e-12)
        assert f_hard == pytest.approx(f1 / 2.0, rel=1e-12)

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, True, False])
    def test_invalid_flux_inputs(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            gamma_photon_flux_from_luminosity(bad_val, 3.5)
        with pytest.raises(ValueError):
            gamma_photon_flux_from_luminosity(1.0e40, bad_val)
        with pytest.raises(ValueError):
            gamma_photon_flux_from_luminosity(1.0e40, 3.5, mean_photon_gev=bad_val)


class TestDataclassesAndSummary:
    def test_params_defaults_and_immutability(self) -> None:
        params = GammaCalorimetryParams()
        assert params.alpha == DEFAULT_ACKERMANN12_ALPHA
        assert params.beta == DEFAULT_ACKERMANN12_BETA
        assert params.eta_cr == DEFAULT_ETA_CR
        assert params.e_sn_per_msun_erg == DEFAULT_E_SN_PER_MSUN_ERG
        assert params.pi0_fraction == DEFAULT_PI0_FRACTION
        assert params.gamma_to_all_flavor_nu_ratio == DEFAULT_GAMMA_TO_ALL_FLAVOR_NU_RATIO
        assert params.sigma_pp_cm2 == DEFAULT_SIGMA_PP_CM2
        assert params.inelasticity_k == DEFAULT_INELASTICITY_K
        assert params.mean_photon_gev == DEFAULT_MEAN_PHOTON_GEV

        with pytest.raises(dataclasses.FrozenInstanceError):
            params.alpha = 1.0  # type: ignore[misc]

    def test_params_validation_in_post_init(self) -> None:
        with pytest.raises(ValueError):
            GammaCalorimetryParams(eta_cr=1.5)
        with pytest.raises(ValueError):
            GammaCalorimetryParams(inelasticity_k=0.0)
        with pytest.raises(ValueError):
            GammaCalorimetryParams(pi0_fraction=True)  # type: ignore[arg-type]

    def test_summary_default_ackermann12_path(self) -> None:
        summary = gamma_calorimetry_summary(
            l_ir_lsun=5.0e10,
            sfr_msun_yr=4.0,
            luminosity_distance_mpc=3.5,
            sigma_gas_g_cm2=0.1,
        )
        assert isinstance(summary, GammaCalorimetrySummary)
        assert summary.l_gamma_used_erg_s == summary.l_gamma_ackermann12_erg_s
        assert summary.calorimetric_efficiency == pytest.approx(
            summary.l_gamma_ackermann12_erg_s / summary.l_gamma_calorimetric_erg_s, rel=1e-12
        )
        assert summary.l_neutrino_all_flavor_erg_s == pytest.approx(
            1.5 * summary.l_gamma_used_erg_s, rel=1e-12
        )
        assert summary.l_neutrino_single_flavor_erg_s == pytest.approx(
            0.5 * summary.l_gamma_used_erg_s, rel=1e-12
        )
        assert summary.gamma_photon_flux_cm2_s == pytest.approx(
            gamma_photon_flux_from_luminosity(summary.l_gamma_used_erg_s, 3.5), rel=1e-12
        )
        assert summary.proton_pion_optical_depth == pytest.approx(
            proton_pion_optical_depth(0.1), rel=1e-12
        )

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.calorimetric_efficiency = 0.5  # type: ignore[misc]

    def test_summary_with_observed_l_gamma_and_custom_params(self) -> None:
        custom = GammaCalorimetryParams(eta_cr=0.15, mean_photon_gev=2.0)
        summary = gamma_calorimetry_summary(
            l_ir_lsun=5.0e10,
            sfr_msun_yr=4.0,
            luminosity_distance_mpc=3.5,
            sigma_gas_g_cm2=0.1,
            l_gamma_obs_erg_s=1.5e40,
            params=custom,
        )
        assert summary.l_gamma_used_erg_s == pytest.approx(1.5e40, rel=1e-12)
        assert summary.l_gamma_used_erg_s != summary.l_gamma_ackermann12_erg_s
        assert summary.gamma_photon_flux_cm2_s == pytest.approx(
            gamma_photon_flux_from_luminosity(1.5e40, 3.5, mean_photon_gev=2.0), rel=1e-12
        )
        assert summary.l_gamma_calorimetric_erg_s == pytest.approx(
            calorimetric_gamma_luminosity_erg_s(4.0, eta_cr=0.15), rel=1e-12
        )

    def test_summary_rejects_bad_params_type(self) -> None:
        with pytest.raises(ValueError, match="GammaCalorimetryParams"):
            gamma_calorimetry_summary(
                1.0e10, 1.0, 10.0, 0.01, params={"alpha": 1.17}  # type: ignore[arg-type]
            )
