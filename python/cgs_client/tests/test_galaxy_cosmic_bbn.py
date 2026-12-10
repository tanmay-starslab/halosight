"""Unit tests for cgs_client.galaxy_cosmic_bbn."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client.galaxy_cosmic_bbn import (
    BBN_REF_D_OVER_H,
    BBN_REF_ETA10,
    BBN_REF_YP,
    ETA10_PER_OMEGA_B_H2,
    FIXSEN09_T_CMB0_K,
    NEUTRINO_TO_PHOTON_PER_NEFF,
    PDG_NEUTRON_LIFETIME_S,
    PLANCK18_OMEGA_B_H2,
    STANDARD_N_EFF,
    BBNSummary,
    bbn_deuterium_to_hydrogen,
    bbn_helium_mass_fraction_yp,
    bbn_summary,
    eta10_from_omega_b_h2,
    neutrino_to_photon_energy_ratio,
    omega_b_h2_from_deuterium,
    omega_b_h2_from_eta10,
    omega_gamma_h2,
    omega_rad_h2,
)


class TestEta10OmegaBH2Conversions:
    """Tests for eta10_from_omega_b_h2 and omega_b_h2_from_eta10."""

    def test_planck18_baryon_to_photon_ratio(self) -> None:
        eta10 = eta10_from_omega_b_h2(PLANCK18_OMEGA_B_H2)
        assert eta10 == pytest.approx(273.9 * 0.02242, rel=1e-15)
        assert eta10 == pytest.approx(6.141, abs=1e-3)

    @pytest.mark.parametrize("omega_b_h2", [0.005, 0.015, PLANCK18_OMEGA_B_H2, 0.025, 0.05])
    def test_exact_round_trip(self, omega_b_h2: float) -> None:
        eta10 = eta10_from_omega_b_h2(omega_b_h2)
        recovered = omega_b_h2_from_eta10(eta10)
        assert recovered == pytest.approx(omega_b_h2, rel=1e-14)

    def test_inverse_at_reference_eta10(self) -> None:
        assert omega_b_h2_from_eta10(BBN_REF_ETA10) == pytest.approx(BBN_REF_ETA10 / ETA10_PER_OMEGA_B_H2, rel=1e-15)

    def test_linear_scaling(self) -> None:
        assert eta10_from_omega_b_h2(0.04) / eta10_from_omega_b_h2(0.02) == pytest.approx(2.0, rel=1e-15)

    @pytest.mark.parametrize(
        "bad_val",
        [0.0, -0.02242, math.nan, math.inf, -math.inf, True, False, 1e308],
    )
    def test_eta10_from_omega_b_h2_rejects_invalid(self, bad_val: float) -> None:
        with pytest.raises(ValueError):
            eta10_from_omega_b_h2(bad_val)

    @pytest.mark.parametrize(
        "bad_val",
        [0.0, -6.14, math.nan, math.inf, -math.inf, True, False],
    )
    def test_omega_b_h2_from_eta10_rejects_invalid(self, bad_val: float) -> None:
        with pytest.raises(ValueError):
            omega_b_h2_from_eta10(bad_val)


class TestBBNHeliumMassFractionYp:
    """Tests for bbn_helium_mass_fraction_yp."""

    def test_exact_default_at_planck_sm(self) -> None:
        yp = bbn_helium_mass_fraction_yp()
        assert yp == BBN_REF_YP
        assert yp == pytest.approx(0.2471, rel=1e-15)

    def test_sensitivity_coefficients(self) -> None:
        # Delta eta10 by factor e -> +0.0096
        yp_eta = bbn_helium_mass_fraction_yp(eta10=BBN_REF_ETA10 * math.e)
        assert yp_eta - BBN_REF_YP == pytest.approx(0.0096, rel=1e-12)

        # Delta N_eff = +1.0 -> +0.0137
        yp_neff = bbn_helium_mass_fraction_yp(n_eff=STANDARD_N_EFF + 1.0)
        assert yp_neff - BBN_REF_YP == pytest.approx(0.0137, rel=1e-12)

        # Delta tau_n = +10.0 s -> +0.0021
        yp_tau = bbn_helium_mass_fraction_yp(tau_n_s=PDG_NEUTRON_LIFETIME_S + 10.0)
        assert yp_tau - BBN_REF_YP == pytest.approx(0.0021, rel=1e-12)

    def test_monotonically_increasing_in_all_parameters(self) -> None:
        etas = [4.0, 5.5, 6.14, 7.0, 9.0]
        yps_eta = [bbn_helium_mass_fraction_yp(eta10=e) for e in etas]
        assert yps_eta == sorted(yps_eta)
        assert len(set(yps_eta)) == len(etas)

        neffs = [0.0, 2.0, 3.044, 4.0, 5.0]
        yps_neff = [bbn_helium_mass_fraction_yp(n_eff=n) for n in neffs]
        assert yps_neff == sorted(yps_neff)
        assert len(set(yps_neff)) == len(neffs)

        taus = [850.0, 870.0, 879.4, 890.0, 920.0]
        yps_tau = [bbn_helium_mass_fraction_yp(tau_n_s=t) for t in taus]
        assert yps_tau == sorted(yps_tau)
        assert len(set(yps_tau)) == len(taus)

    def test_zero_neutrinos_boundary_is_valid(self) -> None:
        yp = bbn_helium_mass_fraction_yp(n_eff=0.0)
        assert 0.0 < yp < BBN_REF_YP

    @pytest.mark.parametrize(
        ("eta10", "n_eff", "tau_n_s"),
        [
            (0.0, 3.044, 879.4),
            (-6.14, 3.044, 879.4),
            (6.14, -0.1, 879.4),
            (6.14, 3.044, 0.0),
            (6.14, 3.044, -879.4),
            (math.nan, 3.044, 879.4),
            (6.14, math.inf, 879.4),
            (6.14, 3.044, math.nan),
            (True, 3.044, 879.4),
            (6.14, False, 879.4),
            (6.14, 3.044, True),
            # Outside physical (0, 1) domain of local expansion:
            (6.14, 100.0, 879.4),
            (6.14, 3.044, 10000.0),
            (1e-20, 3.044, 879.4),
        ],
    )
    def test_rejects_invalid_and_out_of_domain_inputs(self, eta10: float, n_eff: float, tau_n_s: float) -> None:
        with pytest.raises(ValueError):
            bbn_helium_mass_fraction_yp(eta10=eta10, n_eff=n_eff, tau_n_s=tau_n_s)


class TestBBNDeuteriumBaryometer:
    """Tests for bbn_deuterium_to_hydrogen and omega_b_h2_from_deuterium."""

    def test_exact_default_at_planck_sm(self) -> None:
        dh = bbn_deuterium_to_hydrogen()
        assert dh == pytest.approx(BBN_REF_D_OVER_H, rel=1e-15)

    def test_steep_power_law_decrease_with_eta10(self) -> None:
        dh_1 = bbn_deuterium_to_hydrogen(eta10=5.0)
        dh_2 = bbn_deuterium_to_hydrogen(eta10=10.0)
        assert dh_2 < dh_1
        assert dh_2 / dh_1 == pytest.approx(2.0 ** (-1.62), rel=1e-13)

    def test_increases_with_n_eff(self) -> None:
        dh_low = bbn_deuterium_to_hydrogen(n_eff=2.0)
        dh_std = bbn_deuterium_to_hydrogen(n_eff=STANDARD_N_EFF)
        dh_high = bbn_deuterium_to_hydrogen(n_eff=4.0)
        assert dh_low < dh_std < dh_high
        assert dh_high / dh_std == pytest.approx(1.0 + 0.135 * (4.0 - STANDARD_N_EFF), rel=1e-13)

    @pytest.mark.parametrize("omega_b_h2", [0.015, 0.020, PLANCK18_OMEGA_B_H2, 0.025, 0.035])
    @pytest.mark.parametrize("n_eff", [0.0, 2.5, STANDARD_N_EFF, 4.0])
    def test_exact_round_trip_baryometer(self, omega_b_h2: float, n_eff: float) -> None:
        eta10 = eta10_from_omega_b_h2(omega_b_h2)
        dh = bbn_deuterium_to_hydrogen(eta10, n_eff=n_eff)
        recovered_obh2 = omega_b_h2_from_deuterium(dh, n_eff=n_eff)
        assert recovered_obh2 == pytest.approx(omega_b_h2, rel=1e-13)

    def test_cooke18_dla_deuterium_measurement(self) -> None:
        # Cooke, Pettini & Steidel (2018): (D/H)_p = (2.527 +/- 0.030)e-5
        omega_b_h2 = omega_b_h2_from_deuterium(2.527e-5)
        assert omega_b_h2 == pytest.approx(0.02199, abs=1e-4)

    @pytest.mark.parametrize(
        ("eta10", "n_eff"),
        [
            (0.0, 3.044),
            (-6.14, 3.044),
            (6.14, -1.0),
            (math.nan, 3.044),
            (6.14, math.inf),
            (True, 3.044),
            (6.14, True),
            (1e-300, 3.044),
            (1e300, 3.044),
        ],
    )
    def test_bbn_deuterium_rejects_invalid(self, eta10: float, n_eff: float) -> None:
        with pytest.raises(ValueError):
            bbn_deuterium_to_hydrogen(eta10=eta10, n_eff=n_eff)

    @pytest.mark.parametrize(
        ("d_over_h", "n_eff"),
        [
            (0.0, 3.044),
            (-2.45e-5, 3.044),
            (2.45e-5, -0.5),
            (math.nan, 3.044),
            (2.45e-5, math.inf),
            (False, 3.044),
            (2.45e-5, True),
        ],
    )
    def test_omega_b_h2_from_deuterium_rejects_invalid(self, d_over_h: float, n_eff: float) -> None:
        with pytest.raises(ValueError):
            omega_b_h2_from_deuterium(d_over_h, n_eff=n_eff)


class TestRadiationDensityAndNeutrinos:
    """Tests for neutrino_to_photon_energy_ratio, omega_gamma_h2, and omega_rad_h2."""

    def test_neutrino_to_photon_ratio_standard_model(self) -> None:
        ratio = neutrino_to_photon_energy_ratio()
        expected = (7.0 / 8.0) * (4.0 / 11.0) ** (4.0 / 3.0) * STANDARD_N_EFF
        assert ratio == pytest.approx(expected, rel=1e-15)
        assert ratio == pytest.approx(0.6914, abs=1e-4)

    def test_neutrino_to_photon_ratio_zero_and_linear(self) -> None:
        assert neutrino_to_photon_energy_ratio(0.0) == 0.0
        assert neutrino_to_photon_energy_ratio(1.0) == pytest.approx(NEUTRINO_TO_PHOTON_PER_NEFF, rel=1e-15)
        assert neutrino_to_photon_energy_ratio(6.0) / neutrino_to_photon_energy_ratio(3.0) == pytest.approx(
            2.0, rel=1e-15
        )

    def test_omega_gamma_h2_fixsen09(self) -> None:
        og_h2 = omega_gamma_h2()
        assert og_h2 == pytest.approx(2.473e-5, rel=5e-4)

    def test_omega_rad_h2_planck18(self) -> None:
        or_h2 = omega_rad_h2()
        assert or_h2 == pytest.approx(4.183e-5, rel=5e-4)
        expected = omega_gamma_h2() * (1.0 + neutrino_to_photon_energy_ratio())
        assert or_h2 == pytest.approx(expected, rel=1e-15)

    def test_omega_rad_h2_zero_neutrinos_equals_photons(self) -> None:
        assert omega_rad_h2(n_eff=0.0) == pytest.approx(omega_gamma_h2(), rel=1e-15)

    def test_t_cmb_fourth_power_scaling(self) -> None:
        og_1 = omega_gamma_h2(t_cmb0_k=FIXSEN09_T_CMB0_K)
        og_2 = omega_gamma_h2(t_cmb0_k=2.0 * FIXSEN09_T_CMB0_K)
        assert og_2 / og_1 == pytest.approx(16.0, rel=1e-13)

        or_1 = omega_rad_h2(t_cmb0_k=FIXSEN09_T_CMB0_K)
        or_2 = omega_rad_h2(t_cmb0_k=2.0 * FIXSEN09_T_CMB0_K)
        assert or_2 / or_1 == pytest.approx(16.0, rel=1e-13)

    @pytest.mark.parametrize("bad_neff", [-0.1, math.nan, math.inf, -math.inf, True, False])
    def test_neutrino_ratio_rejects_invalid(self, bad_neff: float) -> None:
        with pytest.raises(ValueError):
            neutrino_to_photon_energy_ratio(bad_neff)

    @pytest.mark.parametrize("bad_t", [0.0, -2.725, math.nan, math.inf, True, False, 1e100])
    def test_omega_gamma_and_rad_reject_invalid_t(self, bad_t: float) -> None:
        with pytest.raises(ValueError):
            omega_gamma_h2(t_cmb0_k=bad_t)
        with pytest.raises(ValueError):
            omega_rad_h2(t_cmb0_k=bad_t)

    @pytest.mark.parametrize("bad_neff", [-1.0, math.nan, math.inf, True, False])
    def test_omega_rad_rejects_invalid_neff(self, bad_neff: float) -> None:
        with pytest.raises(ValueError):
            omega_rad_h2(n_eff=bad_neff)


class TestBBNSummary:
    """Tests for BBNSummary frozen dataclass and bbn_summary helper."""

    def test_planck18_default_summary(self) -> None:
        summary = bbn_summary()
        assert isinstance(summary, BBNSummary)
        assert summary.omega_b_h2 == PLANCK18_OMEGA_B_H2
        assert summary.eta10 == pytest.approx(eta10_from_omega_b_h2(PLANCK18_OMEGA_B_H2), rel=1e-15)
        assert summary.y_p == pytest.approx(bbn_helium_mass_fraction_yp(summary.eta10), rel=1e-15)
        assert summary.d_over_h == pytest.approx(bbn_deuterium_to_hydrogen(summary.eta10), rel=1e-15)
        assert summary.neutrino_to_photon_ratio == pytest.approx(neutrino_to_photon_energy_ratio(), rel=1e-15)
        assert summary.omega_gamma_h2 == pytest.approx(omega_gamma_h2(), rel=1e-15)
        assert summary.omega_rad_h2 == pytest.approx(omega_rad_h2(), rel=1e-15)

    def test_frozen_immutability(self) -> None:
        summary = bbn_summary()
        with pytest.raises(FrozenInstanceError):
            summary.y_p = 0.25  # type: ignore[misc]

    def test_rejects_invalid_parameters(self) -> None:
        with pytest.raises(ValueError):
            bbn_summary(omega_b_h2=-0.02)
        with pytest.raises(ValueError):
            bbn_summary(n_eff=-1.0)
        with pytest.raises(ValueError):
            bbn_summary(tau_n_s=0.0)
        with pytest.raises(ValueError):
            bbn_summary(t_cmb0_k=0.0)
