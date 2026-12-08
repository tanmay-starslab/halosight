"""Tests for cgs_client.nebular_continuum."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.nebular_continuum import (
    A_2S_1S_S_INV,
    ALPHA_2S_EFF_10K_CM3_S,
    C_LIGHT_CM_S,
    FREE_FREE_PREFACTOR_CGS,
    H_PLANCK_ERG_S,
    K_BOLTZMANN_ERG_K,
    LYMAN_ALPHA_ANGSTROM,
    N_CRIT_2S_DEFAULT_CM3,
    NS84_ALPHA,
    NS84_BETA,
    NS84_C_S_INV,
    RYDBERG_INF_CM_INV,
    NebularContinuumModel,
    NebularContinuumPoint,
    balmer_jump_mag,
    balmer_jump_ratio,
    hbeta_continuum_ew_angstrom,
    hydrogen_bound_free_gamma_nu,
    hydrogen_free_free_gamma_nu,
    hydrogen_series_limit_angstrom,
    two_photon_continuum_gamma_nu,
    two_photon_spectrum_a_y,
)


def _simpson_integrate(func, a: float, b: float, n_panels: int = 2000) -> float:
    """Composite Simpson's rule for pure-Python test quadrature."""
    assert n_panels % 2 == 0
    h = (b - a) / n_panels
    total = func(a) + func(b)
    for i in range(1, n_panels):
        weight = 4.0 if i % 2 == 1 else 2.0
        total += weight * func(a + i * h)
    return total * (h / 3.0)


class TestTwoPhotonSpectrumAY:
    """Tests for Nussbaumer & Schmutz (1984, Eq. 3) A(y)."""

    @pytest.mark.parametrize("y", [0.01, 0.05, 0.1, 0.2, 0.35, 0.49])
    def test_exact_symmetry(self, y: float) -> None:
        assert math.isclose(
            two_photon_spectrum_a_y(y),
            two_photon_spectrum_a_y(1.0 - y),
            rel_tol=1.0e-14,
        )

    def test_vanishes_near_endpoints(self) -> None:
        a_mid = two_photon_spectrum_a_y(0.5)
        assert two_photon_spectrum_a_y(1.0e-6) < 1.0e-3 * a_mid
        assert two_photon_spectrum_a_y(1.0 - 1.0e-6) < 1.0e-3 * a_mid

    def test_peaks_at_half(self) -> None:
        expected_peak = NS84_C_S_INV * NS84_ALPHA * (0.25**NS84_BETA)
        peak = two_photon_spectrum_a_y(0.5)
        assert math.isclose(peak, expected_peak, rel_tol=1.0e-14)
        for y in [0.05, 0.15, 0.25, 0.35, 0.45, 0.499, 0.501, 0.65, 0.85, 0.95]:
            assert two_photon_spectrum_a_y(y) < peak

    def test_integral_matches_a_2s_1s(self) -> None:
        eps = 1.0e-9
        integral = _simpson_integrate(two_photon_spectrum_a_y, eps, 1.0 - eps, n_panels=4000)
        a_total = 0.5 * integral
        assert math.isclose(a_total, A_2S_1S_S_INV, rel_tol=1.0e-3)
        assert math.isclose(a_total, 8.225, rel_tol=1.0e-3)

    @pytest.mark.parametrize("bad_y", [0.0, 1.0, -0.1, 1.5, math.nan, math.inf, -math.inf])
    def test_rejects_out_of_domain(self, bad_y: float) -> None:
        with pytest.raises(ValueError):
            two_photon_spectrum_a_y(bad_y)

    @pytest.mark.parametrize("bad_y", [True, False, "0.5", None])
    def test_rejects_non_numeric_or_bool(self, bad_y: object) -> None:
        with pytest.raises(ValueError):
            two_photon_spectrum_a_y(bad_y)  # type: ignore[arg-type]


class TestTwoPhotonContinuumGammaNu:
    """Tests for hydrogen two-photon continuous emission coefficient."""

    @pytest.mark.parametrize("lam", [500.0, 911.8, 1215.0, LYMAN_ALPHA_ANGSTROM])
    def test_zero_at_or_below_lyman_alpha(self, lam: float) -> None:
        assert two_photon_continuum_gamma_nu(lam) == 0.0

    def test_positive_redward_of_lyman_alpha_and_osterbrock_scale(self) -> None:
        # Osterbrock & Ferland (2006) Table 4.10: gamma_nu(2q) ~ 7.2e-40 at 2431 A, T=1e4 K
        lam_half = 2.0 * LYMAN_ALPHA_ANGSTROM
        gamma = two_photon_continuum_gamma_nu(lam_half, n_e_cm3=0.0)
        assert 6.5e-40 < gamma < 8.0e-40

        gamma_1500 = two_photon_continuum_gamma_nu(1500.0, n_e_cm3=0.0)
        assert 8.0e-40 < gamma_1500 < 1.05e-39

    def test_collisional_deexcitation_suppression(self) -> None:
        lam = 2000.0
        g0 = two_photon_continuum_gamma_nu(lam, n_e_cm3=0.0)
        g_crit = two_photon_continuum_gamma_nu(
            lam,
            n_e_cm3=N_CRIT_2S_DEFAULT_CM3,
            n_crit_2s_cm3=N_CRIT_2S_DEFAULT_CM3,
        )
        g_high = two_photon_continuum_gamma_nu(
            lam,
            n_e_cm3=99.0 * N_CRIT_2S_DEFAULT_CM3,
            n_crit_2s_cm3=N_CRIT_2S_DEFAULT_CM3,
        )
        assert math.isclose(g_crit / g0, 0.5, rel_tol=1.0e-12)
        assert math.isclose(g_high / g0, 0.01, rel_tol=1.0e-12)

    def test_total_energy_conservation(self) -> None:
        # Integral_0^{nu_Lya} gamma_nu dnu == alpha_eff(2s) * h * nu_Lya / (1 + n_e / n_crit)
        n_e = 100.0
        nu_lya = C_LIGHT_CM_S / (LYMAN_ALPHA_ANGSTROM * 1.0e-8)
        eps = 1.0e-6

        def integrand(y: float) -> float:
            lam = LYMAN_ALPHA_ANGSTROM / y
            return two_photon_continuum_gamma_nu(lam, n_e_cm3=n_e) * nu_lya

        integrated = _simpson_integrate(integrand, eps, 1.0 - eps, n_panels=4000)
        expected = (
            ALPHA_2S_EFF_10K_CM3_S
            * H_PLANCK_ERG_S
            * nu_lya
            / (1.0 + n_e / N_CRIT_2S_DEFAULT_CM3)
        )
        assert math.isclose(integrated, expected, rel_tol=2.0e-3)

    def test_input_validation(self) -> None:
        with pytest.raises(ValueError):
            two_photon_continuum_gamma_nu(0.0)
        with pytest.raises(ValueError):
            two_photon_continuum_gamma_nu(-1500.0)
        with pytest.raises(ValueError):
            two_photon_continuum_gamma_nu(1500.0, n_e_cm3=-1.0)
        with pytest.raises(ValueError):
            two_photon_continuum_gamma_nu(1500.0, n_crit_2s_cm3=0.0)
        with pytest.raises(ValueError):
            two_photon_continuum_gamma_nu(1500.0, alpha_2s_eff_cm3_s=0.0)
        with pytest.raises(ValueError):
            two_photon_continuum_gamma_nu(True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            two_photon_continuum_gamma_nu(1500.0, n_e_cm3=False)  # type: ignore[arg-type]


class TestHydrogenFreeFreeGammaNu:
    """Tests for thermal hydrogen free-free continuous emission."""

    def test_exact_formula_at_optical_wavelength(self) -> None:
        lam = 5000.0
        temp = 1.0e4
        gaunt = 1.2
        nu = C_LIGHT_CM_S / (lam * 1.0e-8)
        expected = (
            FREE_FREE_PREFACTOR_CGS
            * (temp**-0.5)
            * math.exp(-H_PLANCK_ERG_S * nu / (K_BOLTZMANN_ERG_K * temp))
            * gaunt
        )
        got = hydrogen_free_free_gamma_nu(lam, temp, gaunt_ff=gaunt)
        assert math.isclose(got, expected, rel_tol=1.0e-14)

    def test_gaunt_linearity_and_asymptotic_limits(self) -> None:
        g1 = hydrogen_free_free_gamma_nu(5000.0, 1.0e4, gaunt_ff=1.0)
        g2 = hydrogen_free_free_gamma_nu(5000.0, 1.0e4, gaunt_ff=1.5)
        assert math.isclose(g2 / g1, 1.5, rel_tol=1.0e-14)

        # Long-wavelength Rayleigh-Jeans limit: exp(-h nu / kT) -> 1
        g_radio = hydrogen_free_free_gamma_nu(1.0e10, 1.0e4, gaunt_ff=1.0)
        assert math.isclose(g_radio, FREE_FREE_PREFACTOR_CGS * 1.0e-2, rel_tol=1.0e-5)

        # Very short wavelength Wien cutoff underflows cleanly to 0.0
        g_xray = hydrogen_free_free_gamma_nu(1.0, 1.0e4)
        assert g_xray == 0.0

    def test_input_validation(self) -> None:
        with pytest.raises(ValueError):
            hydrogen_free_free_gamma_nu(0.0, 1.0e4)
        with pytest.raises(ValueError):
            hydrogen_free_free_gamma_nu(5000.0, 0.0)
        with pytest.raises(ValueError):
            hydrogen_free_free_gamma_nu(5000.0, -100.0)
        with pytest.raises(ValueError):
            hydrogen_free_free_gamma_nu(5000.0, 1.0e4, gaunt_ff=0.0)
        with pytest.raises(ValueError):
            hydrogen_free_free_gamma_nu(5000.0, True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hydrogen_free_free_gamma_nu(math.nan, 1.0e4)


class TestHydrogenSeriesLimitAngstrom:
    """Tests for Rydberg hydrogen series ionization edges."""

    def test_lyman_balmer_paschen_edges(self) -> None:
        lyman = hydrogen_series_limit_angstrom(1)
        balmer = hydrogen_series_limit_angstrom(2)
        paschen = hydrogen_series_limit_angstrom(3)

        assert math.isclose(lyman, 911.8, rel_tol=5.0e-4)
        assert math.isclose(balmer, 3646.0, rel_tol=5.0e-4)
        assert math.isclose(paschen, 8204.0, rel_tol=5.0e-4)

        # Exact n^2 scaling
        assert math.isclose(balmer / lyman, 4.0, rel_tol=1.0e-14)
        assert math.isclose(paschen / lyman, 9.0, rel_tol=1.0e-14)

    def test_infinite_mass_rydberg_option(self) -> None:
        balmer_inf = hydrogen_series_limit_angstrom(2, rydberg_cm_inv=RYDBERG_INF_CM_INV)
        assert math.isclose(balmer_inf, (4.0 / RYDBERG_INF_CM_INV) * 1.0e8, rel_tol=1.0e-14)

    @pytest.mark.parametrize("bad_n", [0, -1, -5, 1.5, 2.0, True, False, "2", None])
    def test_rejects_invalid_n_level(self, bad_n: object) -> None:
        with pytest.raises(ValueError):
            hydrogen_series_limit_angstrom(bad_n)  # type: ignore[arg-type]

    def test_rejects_invalid_rydberg(self) -> None:
        with pytest.raises(ValueError):
            hydrogen_series_limit_angstrom(1, rydberg_cm_inv=0.0)
        with pytest.raises(ValueError):
            hydrogen_series_limit_angstrom(1, rydberg_cm_inv=math.inf)


class TestHydrogenBoundFreeGammaNu:
    """Tests for hydrogen bound-free recombination continuum."""

    def test_balmer_edge_discontinuity_and_osterbrock_value(self) -> None:
        edge = hydrogen_series_limit_angstrom(2)
        g_blue = hydrogen_bound_free_gamma_nu(edge - 0.5, 1.0e4)
        g_red = hydrogen_bound_free_gamma_nu(edge + 0.5, 1.0e4)

        assert g_blue > 10.0 * g_red
        # Osterbrock & Ferland (2006) Table 4.7: ~2.7-2.8e-39 at 3646^- A, T=1e4 K
        assert 2.5e-39 < g_blue < 3.1e-39

    def test_gaunt_linearity(self) -> None:
        g1 = hydrogen_bound_free_gamma_nu(3000.0, 1.0e4, gaunt_bf=1.0)
        g2 = hydrogen_bound_free_gamma_nu(3000.0, 1.0e4, gaunt_bf=0.9)
        assert math.isclose(g2 / g1, 0.9, rel_tol=1.0e-14)

    def test_input_validation(self) -> None:
        with pytest.raises(ValueError):
            hydrogen_bound_free_gamma_nu(-100.0, 1.0e4)
        with pytest.raises(ValueError):
            hydrogen_bound_free_gamma_nu(3000.0, 0.0)
        with pytest.raises(ValueError):
            hydrogen_bound_free_gamma_nu(3000.0, 1.0e4, n_max=0)
        with pytest.raises(ValueError):
            hydrogen_bound_free_gamma_nu(3000.0, 1.0e4, n_max=True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hydrogen_bound_free_gamma_nu(3000.0, 1.0e4, gaunt_bf=-1.0)


class TestBalmerJump:
    """Tests for Balmer jump ratio and AB magnitude step."""

    def test_nebular_jump_vs_stellar_break_signs(self) -> None:
        # Pure nebular jump: F_nu(3646^-) > F_nu(3646^+) -> ratio > 1, delta_m < 0
        assert math.isclose(balmer_jump_ratio(2.5, 1.0), 2.5, rel_tol=1.0e-14)
        assert balmer_jump_mag(2.5, 1.0) < 0.0
        assert math.isclose(balmer_jump_mag(10.0, 1.0), -2.5, rel_tol=1.0e-14)

        # Stellar Balmer break: F_nu(3646^-) < F_nu(3646^+) -> ratio < 1, delta_m > 0
        assert math.isclose(balmer_jump_ratio(0.4, 1.0), 0.4, rel_tol=1.0e-14)
        assert balmer_jump_mag(0.4, 1.0) > 0.0
        assert math.isclose(balmer_jump_mag(0.1, 1.0), 2.5, rel_tol=1.0e-14)

        # Flat continuum
        assert balmer_jump_ratio(3.7, 3.7) == 1.0
        assert balmer_jump_mag(3.7, 3.7) == 0.0

    def test_scale_invariance(self) -> None:
        r1 = balmer_jump_ratio(4.2, 1.5)
        r2 = balmer_jump_ratio(4.2e-28, 1.5e-28)
        m1 = balmer_jump_mag(4.2, 1.5)
        m2 = balmer_jump_mag(4.2e-28, 1.5e-28)
        assert math.isclose(r1, r2, rel_tol=1.0e-14)
        assert math.isclose(m1, m2, rel_tol=1.0e-14)

    @pytest.mark.parametrize(
        ("f_blue", "f_red"),
        [
            (0.0, 1.0),
            (1.0, 0.0),
            (-1.0, 1.0),
            (1.0, -1.0),
            (math.nan, 1.0),
            (1.0, math.inf),
            (True, 1.0),
            (1.0, False),
        ],
    )
    def test_rejects_invalid_fluxes(self, f_blue: object, f_red: object) -> None:
        with pytest.raises(ValueError):
            balmer_jump_ratio(f_blue, f_red)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            balmer_jump_mag(f_blue, f_red)  # type: ignore[arg-type]


class TestHBetaContinuumEW:
    """Tests for rest-frame H-beta equivalent width."""

    def test_exact_ratio(self) -> None:
        ew = hbeta_continuum_ew_angstrom(5.0e41, 1.0e39)
        assert math.isclose(ew, 500.0, rel_tol=1.0e-14)

    @pytest.mark.parametrize(
        ("l_hb", "l_cont"),
        [
            (0.0, 1.0),
            (1.0, 0.0),
            (-1.0, 1.0),
            (1.0, -1.0),
            (math.inf, 1.0),
            (1.0, math.nan),
            (True, 1.0),
            (1.0, False),
        ],
    )
    def test_rejects_invalid_inputs(self, l_hb: object, l_cont: object) -> None:
        with pytest.raises(ValueError):
            hbeta_continuum_ew_angstrom(l_hb, l_cont)  # type: ignore[arg-type]


class TestNebularContinuumDataclasses:
    """Tests for frozen NebularContinuumPoint and NebularContinuumModel."""

    def test_point_immutability_and_total(self) -> None:
        pt = NebularContinuumPoint(
            wavelength_angstrom=3600.0,
            gamma_two_photon=4.5e-40,
            gamma_free_free=1.5e-41,
            gamma_bound_free=2.7e-39,
        )
        assert math.isclose(pt.gamma_total, 4.5e-40 + 1.5e-41 + 2.7e-39, rel_tol=1.0e-14)
        with pytest.raises(FrozenInstanceError):
            pt.wavelength_angstrom = 4000.0  # type: ignore[misc]

    def test_model_evaluates_strong_nebular_balmer_jump(self) -> None:
        model_low_ne = NebularContinuumModel(temp_k=1.0e4, n_e_cm3=100.0)
        ratio_low = model_low_ne.balmer_jump_ratio()
        mag_low = model_low_ne.balmer_jump_mag()

        # Pure nebular continuum at 10^4 K has a large negative Balmer jump (~ -1.7 mag)
        assert ratio_low > 3.5
        assert mag_low < -1.3

        # Higher n_e suppresses two-photon continuum, sharpening the Balmer jump contrast
        model_high_ne = NebularContinuumModel(temp_k=1.0e4, n_e_cm3=1.0e6)
        assert model_high_ne.balmer_jump_ratio() > ratio_low
        assert model_high_ne.balmer_jump_mag() < mag_low

    def test_model_validation_and_immutability(self) -> None:
        model = NebularContinuumModel()
        with pytest.raises(FrozenInstanceError):
            model.temp_k = 2.0e4  # type: ignore[misc]
        with pytest.raises(ValueError):
            NebularContinuumModel(temp_k=0.0)
        with pytest.raises(ValueError):
            NebularContinuumModel(n_e_cm3=-10.0)
        with pytest.raises(ValueError):
            model.balmer_jump_ratio(delta_angstrom=4000.0)
        with pytest.raises(ValueError):
            model.balmer_jump_mag(delta_angstrom=0.0)
