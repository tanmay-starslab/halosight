"""Tests for cgs_client.radiative_transfer."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import radiative_transfer as rt
from cgs_client.radiative_transfer import (
    BREMSSTRAHLUNG_BOLOMETRIC_COEFF_CGS,
    BREMSSTRAHLUNG_EMISSIVITY_COEFF_CGS,
    C_CM_S,
    H_PLANCK_ERG_S,
    KB_ERG_K,
    KRAMERS_FF_COEFF_CGS,
    MP_G,
    SIGMA_T_CM2,
    BremsstrahlungSummary,
    PlasmaOpacitySummary,
    RadiativeTransferState,
    bremsstrahlung_cooling_cgs,
    bremsstrahlung_emissivity_cgs,
    evaluate_bremsstrahlung,
    evaluate_radiative_transfer,
    formal_solution_constant_source,
    kramers_free_free_opacity_cm2_g,
    photon_diffusion_time_s,
    plasma_opacity_summary,
    sobolev_escape_probability,
    sphere_escape_probability,
    thomson_opacity_cm2_g,
)


class TestFormalSolutionConstantSource:
    """Tests for formal_solution_constant_source."""

    def test_zero_optical_depth_returns_i0(self) -> None:
        assert formal_solution_constant_source(2.5, 10.0, 0.0) == 2.5
        assert formal_solution_constant_source(0.0, 10.0, 0.0) == 0.0

    def test_optically_thin_cancellation_safe(self) -> None:
        tau = 1.0e-12
        source = 3.5
        result = formal_solution_constant_source(0.0, source, tau)
        assert math.isclose(result, source * tau, rel_tol=1e-11, abs_tol=0.0)

        # Even at tau = 1e-15 where naive 1 - exp(-tau) loses ~15 digits:
        tau_tiny = 1.0e-15
        result_tiny = formal_solution_constant_source(0.0, 2.0, tau_tiny)
        assert math.isclose(result_tiny, 2.0 * tau_tiny, rel_tol=1e-14, abs_tol=0.0)

    def test_isothermal_equilibrium_i0_equals_source(self) -> None:
        for tau in (0.0, 1e-10, 0.5, 2.0, 50.0, 1000.0):
            assert math.isclose(
                formal_solution_constant_source(4.2, 4.2, tau),
                4.2,
                rel_tol=1e-15,
            )

    def test_optically_thick_limit_approaches_source(self) -> None:
        assert math.isclose(formal_solution_constant_source(1e20, 7.5, 1000.0), 7.5, rel_tol=1e-15)
        assert math.isclose(formal_solution_constant_source(1e5, 3.0, 1e100), 3.0, rel_tol=1e-15)

    def test_pure_absorption_source_zero(self) -> None:
        assert math.isclose(
            formal_solution_constant_source(5.0, 0.0, 2.0),
            5.0 * math.exp(-2.0),
            rel_tol=1e-15,
        )

    def test_monotonic_approach_to_source(self) -> None:
        taus = [0.0, 0.1, 0.5, 1.0, 3.0, 10.0]
        vals_rising = [formal_solution_constant_source(1.0, 5.0, t) for t in taus]
        vals_falling = [formal_solution_constant_source(5.0, 1.0, t) for t in taus]
        assert all(a < b for a, b in zip(vals_rising, vals_rising[1:]))
        assert all(a > b for a, b in zip(vals_falling, vals_falling[1:]))

    @pytest.mark.parametrize(
        ("i0", "source", "tau"),
        [
            (-1.0, 1.0, 1.0),
            (1.0, -0.1, 1.0),
            (1.0, 1.0, -1e-9),
            (float("nan"), 1.0, 1.0),
            (1.0, float("inf"), 1.0),
            (1.0, 1.0, float("inf")),
            (True, 1.0, 1.0),
            (1.0, False, 1.0),
            (1.0, 1.0, True),
            ("1.0", 1.0, 1.0),  # type: ignore[arg-type]
        ],
    )
    def test_invalid_inputs_raise(self, i0: float, source: float, tau: float) -> None:
        with pytest.raises(ValueError):
            formal_solution_constant_source(i0, source, tau)


class TestThomsonAndKramersOpacities:
    """Tests for thomson_opacity_cm2_g and kramers_free_free_opacity_cm2_g."""

    def test_thomson_opacity_canonical_values(self) -> None:
        base = SIGMA_T_CM2 / (2.0 * MP_G)
        assert math.isclose(thomson_opacity_cm2_g(0.0), base, rel_tol=1e-15)
        assert math.isclose(thomson_opacity_cm2_g(0.70), base * 1.70, rel_tol=1e-15)
        assert math.isclose(thomson_opacity_cm2_g(1.0), base * 2.0, rel_tol=1e-15)
        # Canonical textbook values ~0.20, ~0.34, ~0.40 cm^2/g
        assert math.isclose(thomson_opacity_cm2_g(0.0), 0.198863, rel_tol=1e-4)
        assert math.isclose(thomson_opacity_cm2_g(0.70), 0.338067, rel_tol=1e-4)
        assert math.isclose(thomson_opacity_cm2_g(1.0), 0.397726, rel_tol=1e-4)

    @pytest.mark.parametrize("bad_x", [-0.01, 1.01, float("nan"), float("inf"), True, False])
    def test_thomson_invalid_x_raises(self, bad_x: float) -> None:
        with pytest.raises(ValueError):
            thomson_opacity_cm2_g(bad_x)

    def test_kramers_free_free_exact_and_scalings(self) -> None:
        rho = 1.0e-2
        temp = 1.0e6
        expected = KRAMERS_FF_COEFF_CGS * 1.0 * (1.0 - 0.02) * (1.0 + 0.70) * rho * (temp**-3.5)
        val = kramers_free_free_opacity_cm2_g(rho, temp)
        assert math.isclose(val, expected, rel_tol=1e-15)

        # Linear in rho and gaunt_ff
        assert math.isclose(kramers_free_free_opacity_cm2_g(2.0 * rho, temp), 2.0 * val, rel_tol=1e-15)
        assert math.isclose(
            kramers_free_free_opacity_cm2_g(rho, temp, gaunt_ff=1.5),
            1.5 * val,
            rel_tol=1e-15,
        )
        # T^(-7/2) scaling: doubling T reduces opacity by 2^(-3.5)
        assert math.isclose(
            kramers_free_free_opacity_cm2_g(rho, 2.0 * temp),
            val * math.pow(2.0, -3.5),
            rel_tol=1e-15,
        )

    def test_kramers_composition_boundaries(self) -> None:
        # X + Z = 1.0 is valid (Y = 0)
        val = kramers_free_free_opacity_cm2_g(1.0, 1e6, hydrogen_mass_fraction_x=0.98, metallicity_z=0.02)
        assert val > 0.0
        # Pure metals (X = 0, Z = 1) gives 0.0 in the (1 - Z) Kramers form
        assert kramers_free_free_opacity_cm2_g(1.0, 1e6, hydrogen_mass_fraction_x=0.0, metallicity_z=1.0) == 0.0

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"rho_g_cm3": 0.0, "temp_k": 1e6},
            {"rho_g_cm3": -1.0, "temp_k": 1e6},
            {"rho_g_cm3": 1.0, "temp_k": 0.0},
            {"rho_g_cm3": 1.0, "temp_k": -1e4},
            {"rho_g_cm3": 1.0, "temp_k": 1e6, "hydrogen_mass_fraction_x": -0.1},
            {"rho_g_cm3": 1.0, "temp_k": 1e6, "metallicity_z": 1.1},
            {"rho_g_cm3": 1.0, "temp_k": 1e6, "hydrogen_mass_fraction_x": 0.8, "metallicity_z": 0.3},
            {"rho_g_cm3": 1.0, "temp_k": 1e6, "gaunt_ff": 0.0},
            {"rho_g_cm3": True, "temp_k": 1e6},
            {"rho_g_cm3": 1.0, "temp_k": float("nan")},
        ],
    )
    def test_kramers_invalid_inputs_raise(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            kramers_free_free_opacity_cm2_g(**kwargs)  # type: ignore[arg-type]


class TestEscapeProbabilities:
    """Tests for sobolev_escape_probability and sphere_escape_probability."""

    def test_sobolev_limits_and_continuity(self) -> None:
        assert sobolev_escape_probability(0.0) == 1.0

        # Small tau matches 1 - tau/2 + tau^2/6
        for tau in (1e-12, 1e-8, 1e-6):
            expected = 1.0 - 0.5 * tau + (tau * tau) / 6.0
            got = sobolev_escape_probability(tau)
            assert math.isclose(got, expected, rel_tol=1e-15)
            assert 0.0 < got < 1.0

        # Continuity across crossover tau = 1e-5
        tau_c = 1.0e-5
        left = sobolev_escape_probability(tau_c * (1.0 - 1e-12))
        right = sobolev_escape_probability(tau_c * (1.0 + 1e-12))
        assert math.isclose(left, right, rel_tol=1e-14)

        # Moderate tau = 1
        assert math.isclose(sobolev_escape_probability(1.0), 1.0 - math.exp(-1.0), rel_tol=1e-15)

        # Large tau asymptote 1 / tau
        assert math.isclose(sobolev_escape_probability(1000.0), 1.0e-3, rel_tol=1e-15)

    def test_sphere_limits_and_zero_cancellation(self) -> None:
        assert sphere_escape_probability(0.0) == 1.0

        # Small tau: exact Taylor 1 - 3/8 tau + 1/10 tau^2 - 1/48 tau^3 (no cancellation!)
        for tau in (1e-12, 1e-8, 1e-5, 1e-3):
            expected = 1.0 - (3.0 / 8.0) * tau + 0.1 * (tau**2) - (tau**3) / 48.0
            got = sphere_escape_probability(tau)
            assert math.isclose(got, expected, rel_tol=1e-11)
            assert 0.0 < got < 1.0

        # Equivalent radial optical depth tau_R = tau / 2 matches 1 - 3/4 tau_R + 2/5 tau_R^2 - 1/6 tau_R^3
        tau_r = 1.0e-4
        expected_radial = 1.0 - 0.75 * tau_r + 0.4 * (tau_r**2) - (tau_r**3) / 6.0
        assert math.isclose(sphere_escape_probability(2.0 * tau_r), expected_radial, rel_tol=1e-14)

        # Continuity across crossover tau = 0.2
        tau_c = 0.2
        left = sphere_escape_probability(tau_c - 1e-12)
        right = sphere_escape_probability(tau_c + 1e-12)
        assert math.isclose(left, right, rel_tol=1e-12)

        # Large tau asymptote 3 / (2 * tau)
        assert math.isclose(sphere_escape_probability(1.0e5), 1.5e-5, rel_tol=1e-9)

    def test_escape_probabilities_monotone_and_ordered(self) -> None:
        taus = [0.0, 1e-9, 1e-4, 0.05, 0.2, 1.0, 5.0, 50.0, 1000.0]
        sob = [sobolev_escape_probability(t) for t in taus]
        sph = [sphere_escape_probability(t) for t in taus]
        assert all(a > b for a, b in zip(sob, sob[1:]))
        assert all(a > b for a, b in zip(sph, sph[1:]))
        # For all tau > 0, sphere escape probability (diameter tau) > Sobolev escape probability
        assert all(s_sph > s_sob for s_sph, s_sob in zip(sph[1:], sob[1:]))

    @pytest.mark.parametrize("bad_tau", [-1e-12, -5.0, float("nan"), float("inf"), True, False])
    def test_escape_probabilities_invalid_tau_raise(self, bad_tau: float) -> None:
        with pytest.raises(ValueError):
            sobolev_escape_probability(bad_tau)
        with pytest.raises(ValueError):
            sphere_escape_probability(bad_tau)


class TestPhotonDiffusionTime:
    """Tests for photon_diffusion_time_s."""

    def test_light_crossing_time_at_tau_one(self) -> None:
        r_sun_cm = 6.957e10
        assert math.isclose(photon_diffusion_time_s(r_sun_cm, 1.0), r_sun_cm / C_CM_S, rel_tol=1e-15)

    def test_zero_tau_and_scaling(self) -> None:
        assert photon_diffusion_time_s(1.0e15, 0.0) == 0.0
        t1 = photon_diffusion_time_s(1.0e12, 10.0)
        t2 = photon_diffusion_time_s(2.0e12, 30.0)
        assert math.isclose(t2, 6.0 * t1, rel_tol=1e-15)

    @pytest.mark.parametrize(
        ("radius", "tau"),
        [
            (0.0, 1.0),
            (-1.0, 1.0),
            (1.0, -0.5),
            (float("nan"), 1.0),
            (1.0, float("inf")),
            (True, 1.0),
            (1.0, False),
        ],
    )
    def test_invalid_inputs_raise(self, radius: float, tau: float) -> None:
        with pytest.raises(ValueError):
            photon_diffusion_time_s(radius, tau)


class TestBremsstrahlung:
    """Tests for bremsstrahlung_emissivity_cgs and bremsstrahlung_cooling_cgs."""

    def test_emissivity_formula_and_cutoff(self) -> None:
        temp = 1.0e7
        n_e = 1.0e-3
        n_i = 1.0e-3
        cutoff_freq = (KB_ERG_K * temp) / H_PLANCK_ERG_S

        # Radio/low-frequency flat plateau (h nu << k_B T)
        low_freq = 1.0e9
        eps_low = bremsstrahlung_emissivity_cgs(low_freq, temp, n_e, n_i)
        expected_plateau = BREMSSTRAHLUNG_EMISSIVITY_COEFF_CGS * n_e * n_i * (temp**-0.5) * 1.2
        assert math.isclose(eps_low, expected_plateau, rel_tol=1e-6)

        # At h nu = k_B T, emissivity drops by exactly e^-1 relative to plateau
        eps_cut = bremsstrahlung_emissivity_cgs(cutoff_freq, temp, n_e, n_i)
        assert math.isclose(eps_cut, expected_plateau * math.exp(-1.0), rel_tol=1e-14)

        # Extreme high frequency underflows cleanly to 0.0
        assert bremsstrahlung_emissivity_cgs(1000.0 * cutoff_freq, temp, n_e, n_i) == 0.0

    def test_emissivity_and_cooling_scalings(self) -> None:
        temp = 1.0e7
        n_e = 1.0e-2
        n_i = 5.0e-3
        cool_h = bremsstrahlung_cooling_cgs(temp, n_e, n_i, z_ion=1.0, gaunt_b=1.2)
        expected = BREMSSTRAHLUNG_BOLOMETRIC_COEFF_CGS * math.sqrt(temp) * n_e * n_i * 1.2
        assert math.isclose(cool_h, expected, rel_tol=1e-15)

        # Positional call works identically
        assert bremsstrahlung_cooling_cgs(temp, n_e, n_i, 2.0, 1.5) == bremsstrahlung_cooling_cgs(
            temp, n_e, n_i, z_ion=2.0, gaunt_b=1.5
        )

        # Z^2 scaling
        cool_he = bremsstrahlung_cooling_cgs(temp, n_e, n_i, z_ion=2.0, gaunt_b=1.2)
        assert math.isclose(cool_he, 4.0 * cool_h, rel_tol=1e-15)

    def test_frequency_integral_matches_bolometric_cooling(self) -> None:
        # Analytically: integral_0^inf eps_nu dnu = eps_nu(0) * (k_B T / h)
        # Rybicki & Lightman Eqs. 5.14b & 5.15b agree to ~0.22% (rounding of 6.8 vs 1.42)
        temp = 3.0e7
        n_e = 2.0e-3
        n_i = 2.0e-3
        eps_plateau = bremsstrahlung_emissivity_cgs(1.0, temp, n_e, n_i, gaunt_ff=1.2)
        analytic_integral = eps_plateau * (KB_ERG_K * temp / H_PLANCK_ERG_S)
        bolometric = bremsstrahlung_cooling_cgs(temp, n_e, n_i, gaunt_b=1.2)
        assert math.isclose(analytic_integral, bolometric, rel_tol=3e-3)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"freq_hz": 0.0, "temp_k": 1e7, "n_e_cm3": 1.0, "n_i_cm3": 1.0},
            {"freq_hz": 1e9, "temp_k": 0.0, "n_e_cm3": 1.0, "n_i_cm3": 1.0},
            {"freq_hz": 1e9, "temp_k": 1e7, "n_e_cm3": -1.0, "n_i_cm3": 1.0},
            {"freq_hz": 1e9, "temp_k": 1e7, "n_e_cm3": 1.0, "n_i_cm3": 0.0},
            {"freq_hz": 1e9, "temp_k": 1e7, "n_e_cm3": 1.0, "n_i_cm3": 1.0, "z_ion": 0.0},
            {"freq_hz": 1e9, "temp_k": 1e7, "n_e_cm3": 1.0, "n_i_cm3": 1.0, "gaunt_ff": -1.0},
            {"freq_hz": True, "temp_k": 1e7, "n_e_cm3": 1.0, "n_i_cm3": 1.0},
            {"freq_hz": 1e9, "temp_k": float("inf"), "n_e_cm3": 1.0, "n_i_cm3": 1.0},
        ],
    )
    def test_emissivity_invalid_inputs_raise(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            bremsstrahlung_emissivity_cgs(**kwargs)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "args",
        [
            (0.0, 1.0, 1.0, 1.0, 1.2),
            (1e7, 0.0, 1.0, 1.0, 1.2),
            (1e7, 1.0, -1.0, 1.0, 1.2),
            (1e7, 1.0, 1.0, 0.0, 1.2),
            (1e7, 1.0, 1.0, 1.0, 0.0),
            (1e7, True, 1.0, 1.0, 1.2),
            (float("nan"), 1.0, 1.0, 1.0, 1.2),
        ],
    )
    def test_cooling_invalid_inputs_raise(self, args: tuple[object, ...]) -> None:
        with pytest.raises(ValueError):
            bremsstrahlung_cooling_cgs(*args)  # type: ignore[arg-type]


class TestFrozenDataclasses:
    """Tests for frozen dataclasses and evaluator helpers."""

    def test_radiative_transfer_state(self) -> None:
        state = evaluate_radiative_transfer(2.0, 8.0, 1.5)
        assert isinstance(state, RadiativeTransferState)
        assert math.isclose(state.transmission + state.absorbed_fraction, 1.0, rel_tol=1e-15)
        assert state.emergent_intensity == formal_solution_constant_source(2.0, 8.0, 1.5)
        assert state.sobolev_beta == sobolev_escape_probability(1.5)
        assert state.sphere_beta == sphere_escape_probability(1.5)

        with pytest.raises(FrozenInstanceError):
            state.tau = 2.0  # type: ignore[misc]

        with pytest.raises(ValueError):
            RadiativeTransferState(
                i0=1.0,
                source_fn=1.0,
                tau=1.0,
                emergent_intensity=1.0,
                transmission=1.5,
                absorbed_fraction=0.5,
                sobolev_beta=0.5,
                sphere_beta=0.5,
            )

    def test_plasma_opacity_summary(self) -> None:
        summary = plasma_opacity_summary(1e-2, 1e6)
        assert isinstance(summary, PlasmaOpacitySummary)
        assert math.isclose(
            summary.kappa_total_cm2_g,
            summary.kappa_es_cm2_g + summary.kappa_ff_cm2_g,
            rel_tol=1e-15,
        )

        with pytest.raises(FrozenInstanceError):
            summary.temp_k = 2e6  # type: ignore[misc]

        with pytest.raises(ValueError):
            PlasmaOpacitySummary(
                rho_g_cm3=1.0,
                temp_k=1e6,
                hydrogen_mass_fraction_x=0.8,
                metallicity_z=0.3,
                gaunt_ff=1.0,
                kappa_es_cm2_g=0.3,
                kappa_ff_cm2_g=0.1,
                kappa_total_cm2_g=0.4,
            )

    def test_bremsstrahlung_summary(self) -> None:
        summary = evaluate_bremsstrahlung(1e15, 1e7, 1e-3, 1e-3, z_ion=1.0)
        assert isinstance(summary, BremsstrahlungSummary)
        assert math.isclose(summary.cutoff_freq_hz, KB_ERG_K * 1e7 / H_PLANCK_ERG_S, rel_tol=1e-15)
        assert summary.emissivity_nu_cgs == bremsstrahlung_emissivity_cgs(1e15, 1e7, 1e-3, 1e-3)
        assert summary.cooling_bolometric_cgs == bremsstrahlung_cooling_cgs(1e7, 1e-3, 1e-3)

        with pytest.raises(FrozenInstanceError):
            summary.z_ion = 2.0  # type: ignore[misc]


def test_module_all_exports_exist() -> None:
    for name in rt.__all__:
        assert hasattr(rt, name), f"Missing exported symbol: {name}"
