"""Tests for high-energy astrophysical neutrino utilities."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client import galaxy_cosmic_neutrinos as gcn
from cgs_client.galaxy_cosmic_neutrinos import (
    DiffuseNeutrinoSpectrumSummary,
    FlavorComposition,
    GEV_TO_ERG,
    GEV_TO_PEV,
    ICECUBE_2022_GAMMA,
    ICECUBE_2022_PHI0_100TEV,
    ICECUBE_PIVOT_ENERGY_GEV,
    MPC_TO_CM,
    M_E_GEV,
    M_W_GEV,
    NeutrinoFlavorMixingResult,
    SOURCE_FLAVOR_MUON_DAMPED,
    SOURCE_FLAVOR_NEUTRON_DECAY,
    SOURCE_FLAVOR_PION_DECAY,
    TRIBIMAXIMAL_PROBABILITY_MATRIX,
    WAXMAN_BAHCALL98_BASE_GEV_CM2_S_SR,
    WAXMAN_BAHCALL98_XI_Z_NO_EVOLUTION,
    WAXMAN_BAHCALL98_XI_Z_SFR,
    diffuse_neutrino_spectrum_summary,
    evaluate_tribimaximal_mixing,
    glashow_resonance_energy_pev,
    icecube_diffuse_flux_gev_inv_cm2_s_sr,
    integrated_neutrino_energy_flux_erg_cm2_s_sr,
    neutrino_point_source_luminosity_erg_s,
    tribimaximal_earth_flavor_ratios,
    waxman_bahcall98_bound_gev_cm2_s_sr,
)


def _simpson_log_integral(
    e_min: float,
    e_max: float,
    phi0: float,
    gamma: float,
    n_steps: int = 2000,
) -> float:
    """Composite Simpson integration of E * Phi(E) dE in log-energy."""
    # Change variable u = ln(E): dE = E du, so E * Phi(E) dE = E^2 * Phi(E) du.
    u_min = math.log(e_min)
    u_max = math.log(e_max)
    h = (u_max - u_min) / n_steps

    def integrand(u: float) -> float:
        e = math.exp(u)
        return (e * e) * icecube_diffuse_flux_gev_inv_cm2_s_sr(e, phi0_100tev=phi0, gamma_index=gamma)

    acc = integrand(u_min) + integrand(u_max)
    for idx in range(1, n_steps):
        weight = 4.0 if idx % 2 == 1 else 2.0
        acc += weight * integrand(u_min + idx * h)
    return (h / 3.0) * acc * GEV_TO_ERG


class TestGlashowResonance:
    """Tests for Glashow (1960) resonance lab energy."""

    def test_default_pdg_value_is_6_32_pev(self) -> None:
        energy_pev = glashow_resonance_energy_pev()
        expected = (M_W_GEV**2 / (2.0 * M_E_GEV)) * GEV_TO_PEV
        assert math.isclose(energy_pev, expected, rel_tol=1e-14, abs_tol=0.0)
        assert math.isclose(energy_pev, 6.3214045, rel_tol=1e-6)

    def test_scaling_with_masses(self) -> None:
        base = glashow_resonance_energy_pev(m_w_gev=80.0, m_e_gev=0.0005)
        double_mw = glashow_resonance_energy_pev(m_w_gev=160.0, m_e_gev=0.0005)
        double_me = glashow_resonance_energy_pev(m_w_gev=80.0, m_e_gev=0.001)
        assert math.isclose(double_mw / base, 4.0, rel_tol=1e-14)
        assert math.isclose(double_me / base, 0.5, rel_tol=1e-14)

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf])
    def test_rejects_non_positive_or_non_finite(self, bad_val: float) -> None:
        with pytest.raises(ValueError):
            glashow_resonance_energy_pev(m_w_gev=bad_val)
        with pytest.raises(ValueError):
            glashow_resonance_energy_pev(m_e_gev=bad_val)

    @pytest.mark.parametrize("bad_type", [True, False, "80.377", None])
    def test_rejects_booleans_and_non_numeric(self, bad_type: object) -> None:
        with pytest.raises(TypeError):
            glashow_resonance_energy_pev(m_w_gev=bad_type)  # type: ignore[arg-type]
        with pytest.raises(TypeError):
            glashow_resonance_energy_pev(m_e_gev=bad_type)  # type: ignore[arg-type]


class TestIceCubeDiffuseFlux:
    """Tests for IceCube Collaboration (2022) per-flavor diffuse flux."""

    def test_exact_pivot_at_100_tev(self) -> None:
        flux = icecube_diffuse_flux_gev_inv_cm2_s_sr(ICECUBE_PIVOT_ENERGY_GEV)
        assert flux == ICECUBE_2022_PHI0_100TEV

    def test_custom_pivot_exactness(self) -> None:
        flux = icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e5, phi0_100tev=2.1e-18, gamma_index=2.5)
        assert flux == 2.1e-18

    def test_power_law_decade_scaling(self) -> None:
        f_100tev = icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e5)
        f_1pev = icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e6)
        assert math.isclose(f_1pev / f_100tev, 10.0 ** (-ICECUBE_2022_GAMMA), rel_tol=1e-14)

    def test_monotonic_decrease_for_positive_gamma(self) -> None:
        f_low = icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e4)
        f_mid = icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e5)
        f_high = icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e6)
        assert f_low > f_mid > f_high > 0.0

    @pytest.mark.parametrize("bad_energy", [0.0, -1e5, math.nan, math.inf])
    def test_rejects_invalid_energy(self, bad_energy: float) -> None:
        with pytest.raises(ValueError):
            icecube_diffuse_flux_gev_inv_cm2_s_sr(bad_energy)

    @pytest.mark.parametrize("bad_phi0", [0.0, -1e-18, math.nan, math.inf])
    def test_rejects_invalid_phi0(self, bad_phi0: float) -> None:
        with pytest.raises(ValueError):
            icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e5, phi0_100tev=bad_phi0)

    @pytest.mark.parametrize("bad_gamma", [math.nan, math.inf, -math.inf])
    def test_rejects_non_finite_gamma(self, bad_gamma: float) -> None:
        with pytest.raises(ValueError):
            icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e5, gamma_index=bad_gamma)

    def test_rejects_booleans(self) -> None:
        with pytest.raises(TypeError):
            icecube_diffuse_flux_gev_inv_cm2_s_sr(True)
        with pytest.raises(TypeError):
            icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e5, phi0_100tev=True)
        with pytest.raises(TypeError):
            icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e5, gamma_index=False)


class TestIntegratedNeutrinoEnergyFlux:
    """Tests for analytical integrated neutrino energy flux."""

    def test_exact_gamma_two_logarithmic_limit(self) -> None:
        e_min, e_max = 1.0e4, 1.0e7
        phi0 = 1.44e-18
        result = integrated_neutrino_energy_flux_erg_cm2_s_sr(e_min, e_max, phi0_100tev=phi0, gamma_index=2.0)
        expected = phi0 * (ICECUBE_PIVOT_ENERGY_GEV**2) * math.log(e_max / e_min) * GEV_TO_ERG
        assert math.isclose(result, expected, rel_tol=1e-14)

    @pytest.mark.parametrize("delta", [1e-15, -1e-15, 1e-11, -1e-11, 1e-8, -1e-8])
    def test_smooth_expm1_transition_near_gamma_two(self, delta: float) -> None:
        e_min, e_max = 1.0e4, 1.0e7
        exact_g2 = integrated_neutrino_energy_flux_erg_cm2_s_sr(e_min, e_max, gamma_index=2.0)
        near_g2 = integrated_neutrino_energy_flux_erg_cm2_s_sr(e_min, e_max, gamma_index=2.0 + delta)
        assert math.isfinite(near_g2)
        assert near_g2 > 0.0
        # First-order relative shift is O(|delta| * ln(e_max / e_min)).
        assert math.isclose(near_g2, exact_g2, rel_tol=max(1e-12, 20.0 * abs(delta)))

    def test_continuity_across_threshold_boundary(self) -> None:
        e_min, e_max = 1.0e4, 1.0e7
        below = integrated_neutrino_energy_flux_erg_cm2_s_sr(e_min, e_max, gamma_index=2.0 + 0.999e-7)
        above = integrated_neutrino_energy_flux_erg_cm2_s_sr(e_min, e_max, gamma_index=2.0 + 1.001e-7)
        assert math.isclose(below, above, rel_tol=1e-8)

    @pytest.mark.parametrize("gamma", [1.5, 2.0, 2.37, 2.8, 3.2])
    def test_matches_numerical_simpson_quadrature(self, gamma: float) -> None:
        e_min, e_max = 1.0e4, 1.0e7
        analytical = integrated_neutrino_energy_flux_erg_cm2_s_sr(e_min, e_max, gamma_index=gamma)
        numerical = _simpson_log_integral(e_min, e_max, ICECUBE_2022_PHI0_100TEV, gamma)
        assert math.isclose(analytical, numerical, rel_tol=1e-10)

    def test_band_additivity(self) -> None:
        f_full = integrated_neutrino_energy_flux_erg_cm2_s_sr(1.0e4, 1.0e7)
        f_low = integrated_neutrino_energy_flux_erg_cm2_s_sr(1.0e4, 1.0e5)
        f_high = integrated_neutrino_energy_flux_erg_cm2_s_sr(1.0e5, 1.0e7)
        assert math.isclose(f_low + f_high, f_full, rel_tol=1e-14)

    def test_rejects_invalid_energy_bounds(self) -> None:
        with pytest.raises(ValueError):
            integrated_neutrino_energy_flux_erg_cm2_s_sr(1.0e5, 1.0e5)
        with pytest.raises(ValueError):
            integrated_neutrino_energy_flux_erg_cm2_s_sr(1.0e6, 1.0e5)
        with pytest.raises(ValueError):
            integrated_neutrino_energy_flux_erg_cm2_s_sr(0.0, 1.0e5)
        with pytest.raises(ValueError):
            integrated_neutrino_energy_flux_erg_cm2_s_sr(-1.0e4, 1.0e5)
        with pytest.raises(TypeError):
            integrated_neutrino_energy_flux_erg_cm2_s_sr(True, 1.0e5)


class TestTribimaximalFlavorMixing:
    """Tests for long-baseline tribimaximal vacuum neutrino flavor mixing."""

    def test_matrix_is_symmetric_and_doubly_stochastic(self) -> None:
        mat = TRIBIMAXIMAL_PROBABILITY_MATRIX
        for i in range(3):
            assert math.isclose(sum(mat[i]), 1.0, rel_tol=0.0, abs_tol=1e-15)
            col_sum = mat[0][i] + mat[1][i] + mat[2][i]
            assert math.isclose(col_sum, 1.0, rel_tol=0.0, abs_tol=1e-15)
            for j in range(3):
                assert mat[i][j] == mat[j][i]

    def test_pion_decay_equipartition(self) -> None:
        earth = tribimaximal_earth_flavor_ratios(*SOURCE_FLAVOR_PION_DECAY)
        for frac in earth:
            assert math.isclose(frac, 1.0 / 3.0, rel_tol=0.0, abs_tol=1e-14)
        assert math.isclose(sum(earth), 1.0, rel_tol=0.0, abs_tol=1e-15)

    def test_unnormalized_pion_decay_ratios(self) -> None:
        earth = tribimaximal_earth_flavor_ratios(1.0, 2.0, 0.0)
        for frac in earth:
            assert math.isclose(frac, 1.0 / 3.0, rel_tol=0.0, abs_tol=1e-14)

    def test_neutron_decay_ratios(self) -> None:
        earth = tribimaximal_earth_flavor_ratios(*SOURCE_FLAVOR_NEUTRON_DECAY)
        assert math.isclose(earth[0], 5.0 / 9.0, rel_tol=0.0, abs_tol=1e-15)
        assert math.isclose(earth[1], 2.0 / 9.0, rel_tol=0.0, abs_tol=1e-15)
        assert math.isclose(earth[2], 2.0 / 9.0, rel_tol=0.0, abs_tol=1e-15)
        assert math.isclose(sum(earth), 1.0, rel_tol=0.0, abs_tol=1e-15)

    def test_muon_damped_ratios(self) -> None:
        earth = tribimaximal_earth_flavor_ratios(*SOURCE_FLAVOR_MUON_DAMPED)
        assert math.isclose(earth[0], 2.0 / 9.0, rel_tol=0.0, abs_tol=1e-15)
        assert math.isclose(earth[1], 7.0 / 18.0, rel_tol=0.0, abs_tol=1e-15)
        assert math.isclose(earth[2], 7.0 / 18.0, rel_tol=0.0, abs_tol=1e-15)
        assert math.isclose(sum(earth), 1.0, rel_tol=0.0, abs_tol=1e-15)

    def test_flux_conservation_and_scale_invariance(self) -> None:
        base = tribimaximal_earth_flavor_ratios(0.2, 0.5, 0.3)
        scaled = tribimaximal_earth_flavor_ratios(20.0, 50.0, 30.0)
        assert math.isclose(sum(base), 1.0, rel_tol=0.0, abs_tol=1e-15)
        for a, b in zip(base, scaled):
            assert math.isclose(a, b, rel_tol=1e-14, abs_tol=1e-15)

    def test_evaluate_tribimaximal_mixing_dataclass(self) -> None:
        res = evaluate_tribimaximal_mixing(1.0, 2.0, 0.0)
        assert isinstance(res, NeutrinoFlavorMixingResult)
        assert isinstance(res.source_normalized, FlavorComposition)
        assert isinstance(res.earth, FlavorComposition)
        assert math.isclose(res.source_normalized.f_e, 1.0 / 3.0, abs_tol=1e-15)
        assert math.isclose(res.source_normalized.f_mu, 2.0 / 3.0, abs_tol=1e-15)
        assert res.source_normalized.f_tau == 0.0
        assert res.earth.as_tuple() == tribimaximal_earth_flavor_ratios(1.0, 2.0, 0.0)
        with pytest.raises(FrozenInstanceError):
            res.earth = FlavorComposition(0.0, 0.0, 1.0)  # type: ignore[misc]

    def test_rejects_invalid_flavor_inputs(self) -> None:
        with pytest.raises(ValueError):
            tribimaximal_earth_flavor_ratios(0.0, 0.0, 0.0)
        with pytest.raises(ValueError):
            tribimaximal_earth_flavor_ratios(-0.1, 0.5, 0.6)
        with pytest.raises(ValueError):
            tribimaximal_earth_flavor_ratios(0.5, math.nan, 0.5)
        with pytest.raises(ValueError):
            tribimaximal_earth_flavor_ratios(0.5, 0.5, math.inf)
        with pytest.raises(TypeError):
            tribimaximal_earth_flavor_ratios(True, 0.0, 0.0)
        with pytest.raises(ValueError):
            evaluate_tribimaximal_mixing(0.0, 0.0, 0.0)


class TestPointSourceLuminosity:
    """Tests for isotropic-equivalent neutrino point-source luminosity."""

    def test_exact_inverse_square_formula(self) -> None:
        flux = 1.0e-11  # erg cm^-2 s^-1
        d_l_mpc = 100.0
        lum = neutrino_point_source_luminosity_erg_s(flux, d_l_mpc)
        expected = 4.0 * math.pi * (d_l_mpc * MPC_TO_CM) ** 2 * flux
        assert math.isclose(lum, expected, rel_tol=1e-14)

    def test_scaling_with_flux_and_distance(self) -> None:
        base = neutrino_point_source_luminosity_erg_s(1.0e-12, 10.0)
        double_flux = neutrino_point_source_luminosity_erg_s(2.0e-12, 10.0)
        double_dist = neutrino_point_source_luminosity_erg_s(1.0e-12, 20.0)
        assert math.isclose(double_flux / base, 2.0, rel_tol=1e-14)
        assert math.isclose(double_dist / base, 4.0, rel_tol=1e-14)

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf])
    def test_rejects_invalid_values(self, bad_val: float) -> None:
        with pytest.raises(ValueError):
            neutrino_point_source_luminosity_erg_s(bad_val, 10.0)
        with pytest.raises(ValueError):
            neutrino_point_source_luminosity_erg_s(1.0e-12, bad_val)

    def test_rejects_booleans(self) -> None:
        with pytest.raises(TypeError):
            neutrino_point_source_luminosity_erg_s(True, 10.0)
        with pytest.raises(TypeError):
            neutrino_point_source_luminosity_erg_s(1.0e-12, False)


class TestWaxmanBahcall98Bound:
    """Tests for Waxman & Bahcall (1998) UHECR neutrino flux bound."""

    def test_default_sfr_evolution(self) -> None:
        bound = waxman_bahcall98_bound_gev_cm2_s_sr()
        expected = WAXMAN_BAHCALL98_BASE_GEV_CM2_S_SR * WAXMAN_BAHCALL98_XI_Z_SFR
        assert math.isclose(bound, expected, rel_tol=1e-14)
        assert math.isclose(bound, 4.5e-8, rel_tol=1e-14)

    def test_no_evolution_limit(self) -> None:
        bound = waxman_bahcall98_bound_gev_cm2_s_sr(evolution_xi_z=WAXMAN_BAHCALL98_XI_Z_NO_EVOLUTION)
        assert math.isclose(bound, 0.9e-8, rel_tol=1e-14)

    @pytest.mark.parametrize("bad_xi", [0.0, -0.6, math.nan, math.inf])
    def test_rejects_invalid_xi_z(self, bad_xi: float) -> None:
        with pytest.raises(ValueError):
            waxman_bahcall98_bound_gev_cm2_s_sr(evolution_xi_z=bad_xi)

    def test_rejects_boolean_xi_z(self) -> None:
        with pytest.raises(TypeError):
            waxman_bahcall98_bound_gev_cm2_s_sr(evolution_xi_z=True)


class TestDiffuseSpectrumSummaryAndExports:
    """Tests for summary dataclass and module exports."""

    def test_summary_fields_match_functions(self) -> None:
        summary = diffuse_neutrino_spectrum_summary(1.0e4, 1.0e7)
        assert isinstance(summary, DiffuseNeutrinoSpectrumSummary)
        assert summary.e_min_gev == 1.0e4
        assert summary.e_max_gev == 1.0e7
        assert summary.phi0_100tev == ICECUBE_2022_PHI0_100TEV
        assert summary.gamma_index == ICECUBE_2022_GAMMA
        assert summary.flux_at_e_min_gev_inv_cm2_s_sr == (icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e4))
        assert summary.flux_at_e_max_gev_inv_cm2_s_sr == (icecube_diffuse_flux_gev_inv_cm2_s_sr(1.0e7))
        assert summary.integrated_energy_flux_erg_cm2_s_sr == (
            integrated_neutrino_energy_flux_erg_cm2_s_sr(1.0e4, 1.0e7)
        )
        assert summary.glashow_resonance_pev == glashow_resonance_energy_pev()
        assert summary.waxman_bahcall98_bound_gev_cm2_s_sr == waxman_bahcall98_bound_gev_cm2_s_sr()
        with pytest.raises(FrozenInstanceError):
            summary.gamma_index = 2.0  # type: ignore[misc]

    def test_all_exports_exist(self) -> None:
        for name in gcn.__all__:
            assert hasattr(gcn, name)
