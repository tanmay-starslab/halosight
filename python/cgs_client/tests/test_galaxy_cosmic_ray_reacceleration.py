"""Unit tests for second-order Fermi turbulent re-acceleration in galaxy clusters."""

from __future__ import annotations

import ast
import dataclasses
import inspect
import math
from typing import Any

import pytest

from cgs_client import galaxy_cosmic_ray_reacceleration as reaccel
from cgs_client.galaxy_cosmic_ray_reacceleration import (
    A_RAD_CGS,
    C_CM_S,
    E_CHARGE_ESU,
    Fermi2ReaccelerationState,
    GHZ_HZ,
    KEV_ERG,
    KM_S_TO_CM_S,
    KPC_CM,
    M_E_G,
    M_P_G,
    MYR_S,
    SIGMA_T_CM2,
    UG_TO_G,
    cmb_equivalent_b_field_ug,
    evaluate_fermi2_reacceleration,
    fermi2_reacceleration_time_myr,
    icm_sound_speed_kms,
    optimal_bfield_for_max_cutoff_ug,
    radiative_cooling_time_myr,
    radio_halo_steepening_freq_ghz,
    reacceleration_equilibrium_gamma,
    turbulent_eddy_turnover_time_myr,
    turbulent_mach_number,
)


class TestModulePurity:
    """Verify zero third-party dependencies and clean public exports."""

    def test_only_allowed_stdlib_imports(self) -> None:
        source = inspect.getsource(reaccel)
        tree = ast.parse(source)
        imported_roots: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imported_roots.add(alias.name.split(".")[0])
            elif isinstance(node, ast.ImportFrom) and node.module is not None:
                imported_roots.add(node.module.split(".")[0])
        assert imported_roots <= {"__future__", "dataclasses", "math", "typing", "units"}

    def test_all_exports_exist(self) -> None:
        for name in reaccel.__all__:
            assert hasattr(reaccel, name)


class TestFermi2ReaccelerationTime:
    """Tests for fermi2_reacceleration_time_myr."""

    def test_canonical_icm_order_100_myr(self) -> None:
        tau_myr = fermi2_reacceleration_time_myr(300.0, 0.1)
        assert 100.0 < tau_myr < 500.0
        expected = (3.0 * C_CM_S * 0.1 * KPC_CM) / (
            4.0 * 1.0 * (300.0 * KM_S_TO_CM_S) ** 2
        ) / MYR_S
        assert math.isclose(tau_myr, expected, rel_tol=1e-13)
        assert math.isclose(tau_myr, 244.279_6, rel_tol=1e-4)

    def test_inverse_square_velocity_scaling(self) -> None:
        t1 = fermi2_reacceleration_time_myr(250.0, 0.1)
        t2 = fermi2_reacceleration_time_myr(500.0, 0.1)
        assert math.isclose(t1 / t2, 4.0, rel_tol=1e-13)

    def test_linear_mfp_and_inverse_efficiency_scaling(self) -> None:
        t_base = fermi2_reacceleration_time_myr(300.0, 0.1, efficiency_eta=1.0)
        t_mfp = fermi2_reacceleration_time_myr(300.0, 0.3, efficiency_eta=1.0)
        t_eta = fermi2_reacceleration_time_myr(300.0, 0.1, efficiency_eta=0.25)
        assert math.isclose(t_mfp / t_base, 3.0, rel_tol=1e-13)
        assert math.isclose(t_eta / t_base, 4.0, rel_tol=1e-13)


class TestEquilibriumGammaAndCoolingBalance:
    """Tests for reacceleration_equilibrium_gamma and radiative_cooling_time_myr."""

    @pytest.mark.parametrize(
        ("tau_acc_myr", "b_ug", "redshift"),
        [
            (250.0, 2.0, 0.0),
            (100.0, 5.0, 0.25),
            (500.0, 0.5, 1.0),
            (50.0, 10.0, 3.0),
        ],
    )
    def test_exact_cooling_reacceleration_balance(
        self,
        tau_acc_myr: float,
        b_ug: float,
        redshift: float,
    ) -> None:
        gamma_eq = reacceleration_equilibrium_gamma(tau_acc_myr, b_ug, redshift=redshift)
        t_cool = radiative_cooling_time_myr(gamma_eq, b_ug, redshift=redshift)
        assert math.isclose(t_cool, tau_acc_myr, rel_tol=1e-13)

    def test_high_redshift_cmb_dominated_scaling(self) -> None:
        # At very weak B and high z, u_CMB(z) >> u_B so gamma_eq ~ (1 + z)^(-4).
        z1, z2 = 2.0, 5.0
        g1 = reacceleration_equilibrium_gamma(200.0, 1.0e-3, redshift=z1)
        g2 = reacceleration_equilibrium_gamma(200.0, 1.0e-3, redshift=z2)
        expected_ratio = ((1.0 + z2) / (1.0 + z1)) ** 4
        assert math.isclose(g1 / g2, expected_ratio, rel_tol=1e-7)

    def test_strong_bfield_synchrotron_dominated_scaling(self) -> None:
        # When B >> B_CMB(0), u_B >> u_CMB so gamma_eq ~ B^(-2).
        g1 = reacceleration_equilibrium_gamma(200.0, 100.0, redshift=0.0)
        g2 = reacceleration_equilibrium_gamma(200.0, 200.0, redshift=0.0)
        assert math.isclose(g1 / g2, 4.0, rel_tol=1e-3)

    def test_direct_cgs_formula_check(self) -> None:
        tau_acc_myr = 244.28
        b_ug = 2.0
        z = 0.2
        t0 = 2.72548
        u_b = (b_ug * UG_TO_G) ** 2 / (8.0 * math.pi)
        u_cmb = A_RAD_CGS * (t0 * (1.0 + z)) ** 4
        expected = (3.0 * M_E_G * C_CM_S) / (
            4.0 * SIGMA_T_CM2 * (u_b + u_cmb) * tau_acc_myr * MYR_S
        )
        got = reacceleration_equilibrium_gamma(tau_acc_myr, b_ug, redshift=z, t_cmb0_k=t0)
        assert math.isclose(got, expected, rel_tol=1e-13)


class TestSteepeningFrequencyAndOptimalBField:
    """Tests for radio_halo_steepening_freq_ghz and optimal_bfield_for_max_cutoff_ug."""

    def test_steepening_freq_formula_and_scalings(self) -> None:
        gamma_eq = 7000.0
        b_ug = 2.0
        z = 0.3
        xi = 7.0
        nu_s = radio_halo_steepening_freq_ghz(gamma_eq, b_ug, redshift=z, xi_factor=xi)
        expected = (
            xi
            * (3.0 * E_CHARGE_ESU * (b_ug * UG_TO_G))
            / (4.0 * math.pi * M_E_G * C_CM_S * GHZ_HZ)
            * (gamma_eq**2)
            / (1.0 + z)
        )
        assert math.isclose(nu_s, expected, rel_tol=1e-13)
        # Scaling: nu_s ~ xi * B * gamma_eq^2 / (1 + z)
        nu_double_gamma = radio_halo_steepening_freq_ghz(2.0 * gamma_eq, b_ug, redshift=z, xi_factor=xi)
        nu_double_b = radio_halo_steepening_freq_ghz(gamma_eq, 2.0 * b_ug, redshift=z, xi_factor=xi)
        nu_double_xi = radio_halo_steepening_freq_ghz(gamma_eq, b_ug, redshift=z, xi_factor=2.0 * xi)
        nu_z0 = radio_halo_steepening_freq_ghz(gamma_eq, b_ug, redshift=0.0, xi_factor=xi)
        assert math.isclose(nu_double_gamma / nu_s, 4.0, rel_tol=1e-13)
        assert math.isclose(nu_double_b / nu_s, 2.0, rel_tol=1e-13)
        assert math.isclose(nu_double_xi / nu_s, 2.0, rel_tol=1e-13)
        assert math.isclose(nu_z0 / nu_s, 1.0 + z, rel_tol=1e-13)

    def test_cmb_equivalent_and_optimal_bfield_values(self) -> None:
        b_cmb0 = cmb_equivalent_b_field_ug(0.0)
        b_opt0 = optimal_bfield_for_max_cutoff_ug(0.0)
        assert math.isclose(b_cmb0, 3.2383, rel_tol=1e-3)
        assert math.isclose(b_opt0, b_cmb0 / math.sqrt(3.0), rel_tol=1e-13)
        assert math.isclose(b_opt0, 1.8696, rel_tol=1e-3)
        # Redshift scaling (1 + z)^2
        b_opt_z1 = optimal_bfield_for_max_cutoff_ug(1.0)
        assert math.isclose(b_opt_z1 / b_opt0, 4.0, rel_tol=1e-13)

    @pytest.mark.parametrize("redshift", [0.0, 0.25, 0.8, 2.0])
    def test_optimal_bfield_strictly_maximizes_steepening_freq(self, redshift: float) -> None:
        tau_acc_myr = 250.0
        b_opt = optimal_bfield_for_max_cutoff_ug(redshift)

        def nu_at(b_val: float) -> float:
            g_eq = reacceleration_equilibrium_gamma(tau_acc_myr, b_val, redshift=redshift)
            return radio_halo_steepening_freq_ghz(g_eq, b_val, redshift=redshift)

        nu_opt = nu_at(b_opt)
        nu_minus = nu_at(b_opt * (1.0 - 1.0e-3))
        nu_plus = nu_at(b_opt * (1.0 + 1.0e-3))
        nu_weak = nu_at(0.1 * b_opt)
        nu_strong = nu_at(10.0 * b_opt)

        assert nu_opt > nu_minus
        assert nu_opt > nu_plus
        assert nu_opt > nu_weak
        assert nu_opt > nu_strong


class TestTurbulenceKinematics:
    """Tests for eddy turnover time, sound speed, and turbulent Mach number."""

    def test_eddy_turnover_time_benchmark_and_scaling(self) -> None:
        t_eddy = turbulent_eddy_turnover_time_myr(300.0, 300.0)
        expected = (300.0 * KPC_CM) / (300.0 * KM_S_TO_CM_S) / MYR_S
        assert math.isclose(t_eddy, expected, rel_tol=1e-13)
        assert math.isclose(t_eddy, 977.792, rel_tol=1e-4)
        assert math.isclose(
            turbulent_eddy_turnover_time_myr(600.0, 300.0) / t_eddy,
            2.0,
            rel_tol=1e-13,
        )
        assert math.isclose(
            turbulent_eddy_turnover_time_myr(300.0, 600.0) / t_eddy,
            0.5,
            rel_tol=1e-13,
        )

    def test_sound_speed_and_mach_number(self) -> None:
        cs = icm_sound_speed_kms(8.0)
        expected_cs = math.sqrt((5.0 / 3.0) * 8.0 * KEV_ERG / (0.59 * M_P_G)) / KM_S_TO_CM_S
        assert math.isclose(cs, expected_cs, rel_tol=1e-13)
        assert math.isclose(cs, 1471.3, rel_tol=1e-3)

        mach = turbulent_mach_number(300.0, 8.0)
        assert math.isclose(mach, 300.0 / cs, rel_tol=1e-13)
        assert 0.15 < mach < 0.30

        # Scaling: M_t ~ v_turb * T^(-1/2)
        mach_4x_temp = turbulent_mach_number(300.0, 32.0)
        assert math.isclose(mach / mach_4x_temp, 2.0, rel_tol=1e-13)


class TestEvaluateState:
    """Tests for Fermi2ReaccelerationState and evaluate_fermi2_reacceleration."""

    def test_frozen_dataclass_and_consistency(self) -> None:
        state = evaluate_fermi2_reacceleration(
            v_turb_kms=300.0,
            mfp_kpc=0.1,
            b_ug=2.0,
            scale_kpc=300.0,
            temp_kev=8.0,
            redshift=0.2,
        )
        assert isinstance(state, Fermi2ReaccelerationState)
        assert dataclasses.is_dataclass(state)
        assert state.is_subsonic is True
        assert state.is_ic_dominated is True  # B_CMB(0.2) ~ 4.66 uG > 2.0 uG

        assert math.isclose(
            state.tau_acc_myr,
            fermi2_reacceleration_time_myr(300.0, 0.1),
            rel_tol=1e-14,
        )
        assert math.isclose(
            state.t_eddy_myr,
            turbulent_eddy_turnover_time_myr(300.0, 300.0),
            rel_tol=1e-14,
        )
        assert math.isclose(
            state.mach_number,
            turbulent_mach_number(300.0, 8.0),
            rel_tol=1e-14,
        )
        assert math.isclose(
            state.b_opt_ug,
            optimal_bfield_for_max_cutoff_ug(0.2),
            rel_tol=1e-14,
        )

        with pytest.raises(dataclasses.FrozenInstanceError):
            state.tau_acc_myr = 1.0  # type: ignore[misc]

    def test_supersonic_and_synchrotron_dominated_flags(self) -> None:
        state = evaluate_fermi2_reacceleration(
            v_turb_kms=2000.0,
            mfp_kpc=0.1,
            b_ug=10.0,
            temp_kev=4.0,
            redshift=0.0,
        )
        assert state.is_subsonic is False
        assert state.is_ic_dominated is False


class TestInputValidation:
    """Strict input validation: finite positive inputs, redshift >= 0, reject booleans."""

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1", None])
    def test_positive_input_rejection(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            fermi2_reacceleration_time_myr(bad, 0.1)
        with pytest.raises(ValueError):
            fermi2_reacceleration_time_myr(300.0, bad)
        with pytest.raises(ValueError):
            fermi2_reacceleration_time_myr(300.0, 0.1, efficiency_eta=bad)
        with pytest.raises(ValueError):
            reacceleration_equilibrium_gamma(bad, 2.0)
        with pytest.raises(ValueError):
            reacceleration_equilibrium_gamma(200.0, bad)
        with pytest.raises(ValueError):
            reacceleration_equilibrium_gamma(200.0, 2.0, t_cmb0_k=bad)
        with pytest.raises(ValueError):
            radiative_cooling_time_myr(bad, 2.0)
        with pytest.raises(ValueError):
            radio_halo_steepening_freq_ghz(bad, 2.0)
        with pytest.raises(ValueError):
            radio_halo_steepening_freq_ghz(5000.0, bad)
        with pytest.raises(ValueError):
            radio_halo_steepening_freq_ghz(5000.0, 2.0, xi_factor=bad)
        with pytest.raises(ValueError):
            optimal_bfield_for_max_cutoff_ug(0.0, t_cmb0_k=bad)
        with pytest.raises(ValueError):
            turbulent_eddy_turnover_time_myr(bad, 300.0)
        with pytest.raises(ValueError):
            turbulent_eddy_turnover_time_myr(300.0, bad)
        with pytest.raises(ValueError):
            turbulent_mach_number(bad, 8.0)
        with pytest.raises(ValueError):
            turbulent_mach_number(300.0, bad)
        with pytest.raises(ValueError):
            turbulent_mach_number(300.0, 8.0, mu=bad)
        with pytest.raises(ValueError):
            turbulent_mach_number(300.0, 8.0, gamma_ad=bad)

    @pytest.mark.parametrize("bad_z", [-0.1, -1, math.nan, math.inf, -math.inf, True, False, "0", None])
    def test_redshift_validation(self, bad_z: Any) -> None:
        with pytest.raises(ValueError):
            reacceleration_equilibrium_gamma(200.0, 2.0, redshift=bad_z)
        with pytest.raises(ValueError):
            radiative_cooling_time_myr(5000.0, 2.0, redshift=bad_z)
        with pytest.raises(ValueError):
            radio_halo_steepening_freq_ghz(5000.0, 2.0, redshift=bad_z)
        with pytest.raises(ValueError):
            optimal_bfield_for_max_cutoff_ug(bad_z)
        with pytest.raises(ValueError):
            cmb_equivalent_b_field_ug(bad_z)

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError):
            cmb_equivalent_b_field_ug(1.0e200)
        with pytest.raises(ValueError):
            radio_halo_steepening_freq_ghz(1.0e200, 1.0)
        with pytest.raises(ValueError):
            fermi2_reacceleration_time_myr(1.0e-200, 1.0e200)
