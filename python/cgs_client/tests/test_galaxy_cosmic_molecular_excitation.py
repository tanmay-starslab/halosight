"""Tests for cgs_client.galaxy_cosmic_molecular_excitation."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_cosmic_molecular_excitation import (
    C_CGS,
    CO_B0_GHZ,
    GHZ_TO_HZ,
    H_CGS,
    H_OVER_KB_K_S,
    KB_CGS,
    KM_CM,
    T_CMB_0_K,
    RotationalDiagramFit,
    RotationalDiagramPoint,
    RotationalTransitionSummary,
    evaluate_rotational_transition,
    fit_rotational_diagram,
    line_brightness_temp_k,
    lte_level_column_cm2,
    optical_depth_correction_factor_ctau,
    optically_thin_upper_column_cm2,
    radiation_temp_j_nu_k,
    rigid_rotor_energy_k,
    rigid_rotor_partition_function,
    rigid_rotor_partition_function_exact,
    rigid_rotor_transition_freq_ghz,
    rotational_diagram_point,
)

# Reference linear-rotor B_0 constants [GHz]
CS_B0_GHZ = 24.495562
HCN_B0_GHZ = 44.315975


class TestRadiationTempJNu:
    """Tests for Rayleigh-Jeans equivalent radiation temperature J_nu(T)."""

    def test_co10_at_10k_and_cmb(self) -> None:
        freq = 115.2712018
        t0 = H_OVER_KB_K_S * freq * GHZ_TO_HZ

        j_10 = radiation_temp_j_nu_k(freq, 10.0)
        assert j_10 == pytest.approx(t0 / math.expm1(t0 / 10.0), rel=1e-14)
        assert 7.0 < j_10 < 7.6  # J_nu(10 K) ~ 7.49 K at 115 GHz

        j_cmb = radiation_temp_j_nu_k(freq, T_CMB_0_K)
        assert j_cmb == pytest.approx(t0 / math.expm1(t0 / T_CMB_0_K), rel=1e-14)
        assert 0.80 < j_cmb < 0.86  # J_nu(2.725 K) ~ 0.836 K at 115 GHz

    def test_rayleigh_jeans_taylor_limit_and_continuity(self) -> None:
        # Very low frequency / high temperature: x = T_0 / T << 1e-5
        freq = 0.1  # GHz => T_0 ~ 4.8e-3 K
        temp = 1.0e4  # K => x ~ 4.8e-7 < 1e-5
        t0 = H_OVER_KB_K_S * freq * GHZ_TO_HZ
        j_val = radiation_temp_j_nu_k(freq, temp)
        assert j_val == pytest.approx(temp - 0.5 * t0, rel=1e-11)
        assert j_val == pytest.approx(temp - 0.5 * t0 + (t0 * t0) / (12.0 * temp), rel=1e-15)

        # Continuity across x = 1e-5 boundary
        temp_boundary = t0 / 1.0e-5
        j_below = radiation_temp_j_nu_k(freq, temp_boundary * (1.0 + 1.0e-12))
        j_above = radiation_temp_j_nu_k(freq, temp_boundary * (1.0 - 1.0e-12))
        assert j_below == pytest.approx(j_above, rel=1.0e-11)
        assert j_below > j_above

    def test_deep_wien_limit_returns_zero_without_overflow(self) -> None:
        # x = T_0 / T >> 700
        assert radiation_temp_j_nu_k(1.0e6, 1.0) == 0.0
        assert radiation_temp_j_nu_k(5.0e4, 2.72548) == 0.0

    def test_monotonicity_and_upper_bound(self) -> None:
        freq = 230.538
        temps = [3.0, 10.0, 30.0, 100.0, 1000.0]
        vals = [radiation_temp_j_nu_k(freq, t) for t in temps]
        for v, t in zip(vals, temps):
            assert 0.0 < v < t
        assert vals == sorted(vals)

        freqs = [10.0, 100.0, 300.0, 800.0]
        f_vals = [radiation_temp_j_nu_k(f, 20.0) for f in freqs]
        assert f_vals == sorted(f_vals, reverse=True)


class TestLineBrightnessTemp:
    """Tests for single-slab radiative-transfer line brightness temperature T_R."""

    def test_exact_zero_at_tau_zero_or_equilibrium(self) -> None:
        t_zero_tau = line_brightness_temp_k(115.27, 25.0, 0.0)
        assert t_zero_tau == 0.0
        assert not math.copysign(1.0, t_zero_tau) < 0.0

        t_eq = line_brightness_temp_k(115.27, T_CMB_0_K, 3.5)
        assert t_eq == 0.0
        assert not math.copysign(1.0, t_eq) < 0.0

        t_eq_custom = line_brightness_temp_k(115.27, 15.0, 2.0, t_bg_k=15.0)
        assert t_eq_custom == 0.0

    def test_emission_and_absorption_signs(self) -> None:
        t_em = line_brightness_temp_k(115.27, 20.0, 1.0)
        assert t_em > 0.0

        t_abs = line_brightness_temp_k(115.27, 2.0, 1.0, t_bg_k=T_CMB_0_K)
        assert t_abs < 0.0

        # Absorption against a bright continuum background
        t_abs_bright = line_brightness_temp_k(115.27, 10.0, 0.5, t_bg_k=50.0)
        assert t_abs_bright < 0.0

    def test_optically_thin_and_thick_limits(self) -> None:
        freq = 115.271936
        t_ex = 25.0
        j_diff = radiation_temp_j_nu_k(freq, t_ex) - radiation_temp_j_nu_k(freq, T_CMB_0_K)

        # Optically thin cancellation-free limit
        tau_thin = 1.0e-9
        t_thin = line_brightness_temp_k(freq, t_ex, tau_thin)
        assert t_thin == pytest.approx(j_diff * tau_thin, rel=1e-8)

        # Optically thick saturation limit
        t_thick = line_brightness_temp_k(freq, t_ex, 100.0)
        assert t_thick == pytest.approx(j_diff, rel=1e-14)


class TestRigidRotorSpectroscopy:
    """Tests for linear rigid-rotor energies, frequencies, and partition functions."""

    def test_co_reference_values(self) -> None:
        # CO B_0 = 57.635968 GHz => CO(1-0) = 115.271936 GHz, E_1/k_B ~ 5.53 K
        nu_10 = rigid_rotor_transition_freq_ghz(1, CO_B0_GHZ)
        assert nu_10 == pytest.approx(115.271936, rel=1e-12)
        assert rigid_rotor_transition_freq_ghz(2, CO_B0_GHZ) == pytest.approx(230.543872, rel=1e-12)

        assert rigid_rotor_energy_k(0, CO_B0_GHZ) == 0.0
        e1_k = rigid_rotor_energy_k(1, CO_B0_GHZ)
        assert e1_k == pytest.approx(5.53218, rel=1e-4)
        assert rigid_rotor_energy_k(2, CO_B0_GHZ) == pytest.approx(3.0 * e1_k, rel=1e-14)

    def test_energy_difference_equals_transition_frequency(self) -> None:
        for b0 in (CS_B0_GHZ, HCN_B0_GHZ, CO_B0_GHZ):
            for j_u in range(1, 11):
                de_k = rigid_rotor_energy_k(j_u, b0) - rigid_rotor_energy_k(j_u - 1, b0)
                nu_ghz = rigid_rotor_transition_freq_ghz(j_u, b0)
                assert de_k == pytest.approx(H_OVER_KB_K_S * nu_ghz * GHZ_TO_HZ, rel=1e-13)

    def test_partition_function_matches_direct_sum(self) -> None:
        # CS (B_0 = 24.495562 GHz): Euler-Maclaurin agrees to < 1e-4 for all T >= 10 K
        for temp in (10.0, 20.0, 50.0, 100.0, 300.0):
            q_em = rigid_rotor_partition_function(temp, CS_B0_GHZ)
            q_sum = rigid_rotor_partition_function_exact(temp, CS_B0_GHZ, j_max=200)
            assert q_em == pytest.approx(q_sum, rel=1e-4)

        # CO (B_0 = 57.635968 GHz): < 3e-4 at 10 K, < 1e-4 for T >= 15 K, < 1e-6 at 100 K
        q_co_10 = rigid_rotor_partition_function(10.0, CO_B0_GHZ)
        q_co_10_sum = rigid_rotor_partition_function_exact(10.0, CO_B0_GHZ, j_max=200)
        assert q_co_10 == pytest.approx(q_co_10_sum, rel=3e-4)

        for temp in (15.0, 20.0, 50.0, 100.0, 250.0):
            q_em = rigid_rotor_partition_function(temp, CO_B0_GHZ)
            q_sum = rigid_rotor_partition_function_exact(temp, CO_B0_GHZ, j_max=200)
            assert q_em == pytest.approx(q_sum, rel=1e-4)

        q_co_100 = rigid_rotor_partition_function(100.0, CO_B0_GHZ)
        q_co_100_sum = rigid_rotor_partition_function_exact(100.0, CO_B0_GHZ, j_max=200)
        assert q_co_100 == pytest.approx(q_co_100_sum, rel=1e-6)

    def test_partition_function_low_t_ground_state_limit(self) -> None:
        # Direct sum approaches g_0 = 1 as T -> 0
        q_cold = rigid_rotor_partition_function_exact(0.1, CO_B0_GHZ, j_max=50)
        assert q_cold == pytest.approx(1.0, rel=1e-12)


class TestColumnDensityAndOpticalDepth:
    """Tests for Goldsmith & Langer (1999) N_u^thin and C_tau."""

    def test_co10_optically_thin_upper_column_benchmark(self) -> None:
        nu_ghz = 115.2712018
        a_10 = 7.203e-8
        n_u = optically_thin_upper_column_cm2(1.0, nu_ghz, a_10)

        expected = (8.0 * math.pi * KB_CGS * (nu_ghz * GHZ_TO_HZ) ** 2 * KM_CM) / (
            H_CGS * (C_CGS**3) * a_10
        )
        assert n_u == pytest.approx(expected, rel=1e-14)
        assert n_u == pytest.approx(3.585364e14, rel=1e-5)

    def test_optically_thin_column_scaling(self) -> None:
        base = optically_thin_upper_column_cm2(2.0, 100.0, 1.0e-7)
        assert optically_thin_upper_column_cm2(6.0, 100.0, 1.0e-7) == pytest.approx(3.0 * base, rel=1e-14)
        assert optically_thin_upper_column_cm2(2.0, 200.0, 1.0e-7) == pytest.approx(4.0 * base, rel=1e-14)
        assert optically_thin_upper_column_cm2(2.0, 100.0, 2.0e-7) == pytest.approx(0.5 * base, rel=1e-14)

    def test_ctau_exact_and_limiting_behavior(self) -> None:
        assert optical_depth_correction_factor_ctau(0.0) == 1.0

        # Small tau Taylor branch (< 1e-5)
        tau_small = 1.0e-7
        assert optical_depth_correction_factor_ctau(tau_small) == pytest.approx(
            1.0 + 0.5 * tau_small + (tau_small**2) / 12.0,
            rel=1e-15,
        )

        # Continuity across tau = 1e-5
        c_below = optical_depth_correction_factor_ctau(9.9999e-6)
        c_above = optical_depth_correction_factor_ctau(1.00001e-5)
        assert c_below == pytest.approx(c_above, rel=1e-9)

        # tau = 1 exact reference
        assert optical_depth_correction_factor_ctau(1.0) == pytest.approx(
            1.0 / (1.0 - math.exp(-1.0)),
            rel=1e-14,
        )

        # Optically thick limit: C_tau -> tau
        assert optical_depth_correction_factor_ctau(100.0) == pytest.approx(100.0, rel=1e-14)
        assert optical_depth_correction_factor_ctau(1000.0) == pytest.approx(1000.0, rel=1e-14)

        # Strict monotonicity >= 1
        taus = [0.0, 1e-8, 1e-4, 0.1, 1.0, 5.0, 50.0]
        c_vals = [optical_depth_correction_factor_ctau(t) for t in taus]
        assert all(c >= 1.0 for c in c_vals)
        assert c_vals == sorted(c_vals)


class TestDataclassesAndRotationalDiagram:
    """Tests for frozen summaries, LTE level populations, and rotational-diagram fitting."""

    def test_lte_level_column_sum_conservation(self) -> None:
        n_tot = 1.0e16
        temp = 50.0
        summed = sum(lte_level_column_cm2(n_tot, j, temp, CO_B0_GHZ) for j in range(100))
        assert summed == pytest.approx(n_tot, rel=1e-4)

        # Very high J underflows cleanly to 0.0
        assert lte_level_column_cm2(n_tot, 1000, 10.0, CO_B0_GHZ) == 0.0

    def test_evaluate_rotational_transition_frozen_and_regimes(self) -> None:
        em = evaluate_rotational_transition(1, CO_B0_GHZ, 25.0, 0.5)
        assert isinstance(em, RotationalTransitionSummary)
        assert em.regime == "emission"
        assert em.upper_degeneracy == 3
        assert em.lower_energy_k == 0.0
        assert em.brightness_temp_k > 0.0
        assert em.ctau > 1.0

        ab = evaluate_rotational_transition(1, CO_B0_GHZ, 2.0, 0.5, t_bg_k=T_CMB_0_K)
        assert ab.regime == "absorption"
        assert ab.brightness_temp_k < 0.0

        eq = evaluate_rotational_transition(1, CO_B0_GHZ, T_CMB_0_K, 0.5, t_bg_k=T_CMB_0_K)
        assert eq.regime == "equilibrium"
        assert eq.brightness_temp_k == 0.0

        with pytest.raises(dataclasses.FrozenInstanceError):
            em.tau = 2.0  # type: ignore[misc]

    def test_rotational_diagram_round_trip_optically_thin_and_thick(self) -> None:
        t_true = 35.0
        n_tot_true = 5.0e16
        # Representative A_ul values [s^-1] for CO J=1..5
        a_ul_map = {
            1: 7.203e-8,
            2: 6.910e-7,
            3: 2.497e-6,
            4: 6.126e-6,
            5: 1.221e-5,
        }
        tau_map = {1: 0.2, 2: 0.8, 3: 1.5, 4: 0.9, 5: 0.3}

        thin_points: list[RotationalDiagramPoint] = []
        thick_points: list[RotationalDiagramPoint] = []

        for j_u, a_ul in a_ul_map.items():
            freq_ghz = rigid_rotor_transition_freq_ghz(j_u, CO_B0_GHZ)
            e_u_k = rigid_rotor_energy_k(j_u, CO_B0_GHZ)
            g_u = 2 * j_u + 1
            n_u_true = lte_level_column_cm2(n_tot_true, j_u, t_true, CO_B0_GHZ)

            # Invert N_u^thin = coeff * W_thin to synthesize exact W_thin
            w_unit_n_u = optically_thin_upper_column_cm2(1.0, freq_ghz, a_ul)
            w_thin = n_u_true / w_unit_n_u
            thin_points.append(
                rotational_diagram_point(w_thin, freq_ghz, a_ul, g_u, e_u_k, tau=0.0)
            )

            # With optical depth tau, observed W_obs = W_thin / C_tau
            tau = tau_map[j_u]
            w_obs = w_thin / optical_depth_correction_factor_ctau(tau)
            thick_points.append(
                rotational_diagram_point(w_obs, freq_ghz, a_ul, g_u, e_u_k, tau=tau)
            )

        for pts in (thin_points, thick_points):
            fit = fit_rotational_diagram(pts, CO_B0_GHZ)
            assert isinstance(fit, RotationalDiagramFit)
            assert fit.t_rot_k == pytest.approx(t_true, rel=1e-12)
            assert fit.n_tot_cm2 == pytest.approx(n_tot_true, rel=1e-12)
            assert fit.r_squared == pytest.approx(1.0, rel=1e-12)
            assert fit.n_lines == 5


class TestInputValidation:
    """Strict input validation across all public APIs."""

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "10"])
    def test_positive_float_validation(self, bad: object) -> None:
        with pytest.raises(ValueError):
            radiation_temp_j_nu_k(bad, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            radiation_temp_j_nu_k(115.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            line_brightness_temp_k(bad, 10.0, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            line_brightness_temp_k(115.0, bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            line_brightness_temp_k(115.0, 10.0, 1.0, t_bg_k=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            rigid_rotor_partition_function(bad, CO_B0_GHZ)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            rigid_rotor_partition_function(10.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            optically_thin_upper_column_cm2(bad, 115.0, 1e-7)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            optically_thin_upper_column_cm2(1.0, bad, 1e-7)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            optically_thin_upper_column_cm2(1.0, 115.0, bad)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_tau", [-1e-6, -5.0, math.nan, math.inf, -math.inf, True, False, "0"])
    def test_tau_non_negative_validation(self, bad_tau: object) -> None:
        with pytest.raises(ValueError):
            optical_depth_correction_factor_ctau(bad_tau)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            line_brightness_temp_k(115.0, 10.0, bad_tau)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_j", [-1, 1.5, True, False, "1"])
    def test_integer_quantum_number_validation(self, bad_j: object) -> None:
        with pytest.raises(ValueError):
            rigid_rotor_energy_k(bad_j, CO_B0_GHZ)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            rigid_rotor_transition_freq_ghz(bad_j, CO_B0_GHZ)  # type: ignore[arg-type]

    def test_j_upper_must_be_at_least_one(self) -> None:
        with pytest.raises(ValueError):
            rigid_rotor_transition_freq_ghz(0, CO_B0_GHZ)
        with pytest.raises(ValueError):
            evaluate_rotational_transition(0, CO_B0_GHZ, 10.0, 1.0)

    def test_fit_rotational_diagram_validation(self) -> None:
        pt1 = rotational_diagram_point(10.0, 115.27, 7.2e-8, 3, 5.53)
        pt2_same_e = rotational_diagram_point(8.0, 115.27, 7.2e-8, 3, 5.53)
        pt2_inverted = rotational_diagram_point(50.0, 230.54, 6.9e-7, 5, 16.6)

        with pytest.raises(ValueError, match="at least 2"):
            fit_rotational_diagram([pt1], CO_B0_GHZ)

        with pytest.raises(ValueError, match="distinct"):
            fit_rotational_diagram([pt1, pt2_same_e], CO_B0_GHZ)

        # Artificial inverted population (higher ln(N_u/g_u) at higher E_u)
        pt_low_e = RotationalDiagramPoint(5.0, 1e14, 1e14, 30.0, 1.0)
        pt_high_e = RotationalDiagramPoint(20.0, 1e15, 1e15, 32.0, 1.0)
        with pytest.raises(ValueError, match="strictly negative"):
            fit_rotational_diagram([pt_low_e, pt_high_e], CO_B0_GHZ)

        # Ensure valid descending pair works
        assert pt2_inverted.upper_energy_k > pt1.upper_energy_k
        with pytest.raises(ValueError, match="RotationalDiagramPoint"):
            fit_rotational_diagram([pt1, "bad"], CO_B0_GHZ)  # type: ignore[list-item]
