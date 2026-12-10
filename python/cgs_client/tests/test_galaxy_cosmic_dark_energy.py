"""Unit tests for cgs_client.galaxy_cosmic_dark_energy."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client.galaxy_cosmic_dark_energy import (
    LCDM_W0,
    LCDM_WA,
    PLANCK18_OMEGA_DE0,
    PLANCK18_OMEGA_M0,
    DarkEnergyState,
    cpl_dark_energy_density_factor,
    cpl_hubble_ez,
    cpl_w_of_z,
    dark_energy_pivot_redshift,
    dark_energy_state,
    deceleration_parameter_q,
    lcdm_acceleration_transition_redshift,
)


class TestCPLWOfZ:
    """Tests for cpl_w_of_z."""

    @pytest.mark.parametrize("z", [0.0, 0.1, 0.5, 1.0, 2.5, 10.0, 1100.0])
    def test_lcdm_exact_minus_one(self, z: float) -> None:
        assert cpl_w_of_z(z) == -1.0

    @pytest.mark.parametrize(("w0", "wa"), [(-1.0, 0.0), (-0.727, -1.05), (-0.827, -0.75), (-1.15, 0.4)])
    def test_exact_w0_at_z_zero(self, w0: float, wa: float) -> None:
        assert cpl_w_of_z(0.0, w0=w0, wa=wa) == w0

    @pytest.mark.parametrize("z", [0.0, 0.5, 3.0, 100.0])
    def test_constant_wcdm_exact_w0(self, z: float) -> None:
        assert cpl_w_of_z(z, w0=-0.9, wa=0.0) == -0.9

    def test_midpoint_and_scale_factor_identity(self) -> None:
        w0, wa = -0.8, -0.6
        assert cpl_w_of_z(1.0, w0=w0, wa=wa) == pytest.approx(w0 + 0.5 * wa, rel=1e-15)
        for z in (0.2, 0.7, 2.0, 5.0):
            a = 1.0 / (1.0 + z)
            assert cpl_w_of_z(z, w0=w0, wa=wa) == pytest.approx(w0 + wa * (1.0 - a), rel=1e-15)

    def test_high_z_asymptote_approaches_w0_plus_wa(self) -> None:
        w0, wa = -0.727, -1.05
        assert cpl_w_of_z(1e9, w0=w0, wa=wa) == pytest.approx(w0 + wa, rel=1e-8)

    @pytest.mark.parametrize("bad_z", [-1e-9, -1.0, math.nan, math.inf, -math.inf, True, False])
    def test_invalid_redshift(self, bad_z: float) -> None:
        with pytest.raises(ValueError):
            cpl_w_of_z(bad_z)

    @pytest.mark.parametrize("bad_val", [math.nan, math.inf, -math.inf, True, False])
    def test_invalid_w0_wa(self, bad_val: float) -> None:
        with pytest.raises(ValueError):
            cpl_w_of_z(0.5, w0=bad_val)
        with pytest.raises(ValueError):
            cpl_w_of_z(0.5, wa=bad_val)

    def test_overflow_raises(self) -> None:
        with pytest.raises(ValueError):
            cpl_w_of_z(1.0, w0=1.5e308, wa=1.5e308)


class TestCPLDarkEnergyDensityFactor:
    """Tests for cpl_dark_energy_density_factor."""

    @pytest.mark.parametrize("z", [0.0, 0.25, 1.0, 5.0, 1000.0])
    def test_lcdm_exact_unity(self, z: float) -> None:
        assert cpl_dark_energy_density_factor(z) == 1.0

    @pytest.mark.parametrize(("w0", "wa"), [(-1.0, 0.0), (-0.727, -1.05), (-1.2, 0.5), (0.0, 0.0)])
    def test_exact_unity_at_z_zero(self, w0: float, wa: float) -> None:
        assert cpl_dark_energy_density_factor(0.0, w0=w0, wa=wa) == 1.0

    @pytest.mark.parametrize(
        ("w0", "expected_power"),
        [
            (0.0, 3.0),        # dust-like (1 + z)^3
            (1.0 / 3.0, 4.0),  # radiation-like (1 + z)^4
            (-1.0 / 3.0, 2.0), # curvature-like (1 + z)^2
            (-1.2, -0.6),      # phantom (1 + z)^(-0.6)
        ],
    )
    def test_constant_w_power_law(self, w0: float, expected_power: float) -> None:
        z = 1.5
        expected = (1.0 + z) ** expected_power
        assert cpl_dark_energy_density_factor(z, w0=w0, wa=0.0) == pytest.approx(expected, rel=1e-14)

    @pytest.mark.parametrize(("w0", "wa"), [(-0.727, -1.05), (-0.827, -0.75), (-0.9, 0.3)])
    def test_closed_form_cpl_formula(self, w0: float, wa: float) -> None:
        for z in (0.1, 0.5, 1.0, 3.0):
            expected = ((1.0 + z) ** (3.0 * (1.0 + w0 + wa))) * math.exp(-3.0 * wa * z / (1.0 + z))
            assert cpl_dark_energy_density_factor(z, w0=w0, wa=wa) == pytest.approx(expected, rel=1e-14)

    @pytest.mark.parametrize(("w0", "wa"), [(-0.727, -1.05), (-0.85, 0.25), (-1.1, -0.4)])
    def test_fluid_continuity_differential_identity(self, w0: float, wa: float) -> None:
        # d ln(f_DE) / d ln(1 + z) == 3 * (1 + w(z))
        z = 0.8
        eps = 1e-6
        zp = (1.0 + z) * math.exp(eps) - 1.0
        zm = (1.0 + z) * math.exp(-eps) - 1.0
        dlnf_dln1pz = (
            math.log(cpl_dark_energy_density_factor(zp, w0=w0, wa=wa))
            - math.log(cpl_dark_energy_density_factor(zm, w0=w0, wa=wa))
        ) / (2.0 * eps)
        expected = 3.0 * (1.0 + cpl_w_of_z(z, w0=w0, wa=wa))
        assert dlnf_dln1pz == pytest.approx(expected, rel=1e-9)

    @pytest.mark.parametrize("bad_z", [-0.1, math.nan, math.inf, True, False])
    def test_invalid_redshift(self, bad_z: float) -> None:
        with pytest.raises(ValueError):
            cpl_dark_energy_density_factor(bad_z)

    def test_overflow_and_underflow_raise(self) -> None:
        with pytest.raises(ValueError):
            cpl_dark_energy_density_factor(100.0, w0=100.0, wa=0.0)
        with pytest.raises(ValueError):
            cpl_dark_energy_density_factor(100.0, w0=-100.0, wa=0.0)


class TestCPLHubbleEz:
    """Tests for cpl_hubble_ez."""

    @pytest.mark.parametrize(
        ("om0", "ode0", "w0", "wa"),
        [
            (PLANCK18_OMEGA_M0, PLANCK18_OMEGA_DE0, LCDM_W0, LCDM_WA),
            (0.3, 0.65, -0.8, -0.5),
            (0.3, 0.8, -1.1, 0.2),
        ],
    )
    def test_exact_unity_at_z_zero(self, om0: float, ode0: float, w0: float, wa: float) -> None:
        assert cpl_hubble_ez(0.0, omega_m0=om0, omega_de0=ode0, w0=w0, wa=wa) == 1.0

    def test_planck18_flat_lcdm_reference_values(self) -> None:
        for z in (0.5, 1.0, 2.0, 10.0):
            expected = math.sqrt(PLANCK18_OMEGA_M0 * (1.0 + z) ** 3 + PLANCK18_OMEGA_DE0)
            assert cpl_hubble_ez(z) == pytest.approx(expected, rel=1e-15)

    def test_curved_universe_includes_omega_k(self) -> None:
        om0, ode0 = 0.3, 0.6  # ok0 = +0.1 (open)
        z = 1.2
        expected = math.sqrt(om0 * (1.0 + z) ** 3 + 0.1 * (1.0 + z) ** 2 + ode0)
        assert cpl_hubble_ez(z, omega_m0=om0, omega_de0=ode0) == pytest.approx(expected, rel=1e-15)

    def test_bouncing_closed_cosmology_raises(self) -> None:
        # Strongly closed cosmology where ok0 * (1+z)^2 dominates negatively at intermediate z
        with pytest.raises(ValueError, match="strictly positive"):
            cpl_hubble_ez(1.0, omega_m0=0.05, omega_de0=2.5)

    @pytest.mark.parametrize(
        ("z", "om0", "ode0"),
        [
            (-0.1, 0.3111, 0.6889),
            (0.5, 0.0, 0.6889),
            (0.5, -0.3, 0.6889),
            (0.5, 0.3111, 0.0),
            (0.5, 0.3111, -0.5),
            (math.nan, 0.3111, 0.6889),
            (0.5, math.inf, 0.6889),
            (True, 0.3111, 0.6889),
            (0.5, True, 0.6889),
            (0.5, 0.3111, False),
        ],
    )
    def test_invalid_inputs(self, z: float, om0: float, ode0: float) -> None:
        with pytest.raises(ValueError):
            cpl_hubble_ez(z, omega_m0=om0, omega_de0=ode0)


class TestDecelerationParameterQ:
    """Tests for deceleration_parameter_q."""

    def test_planck18_flat_lcdm_today_accelerating(self) -> None:
        q0 = deceleration_parameter_q(0.0)
        expected = 0.5 * PLANCK18_OMEGA_M0 - PLANCK18_OMEGA_DE0
        assert q0 == pytest.approx(expected, rel=1e-15)
        assert q0 == pytest.approx(-0.53335, abs=1e-5)
        assert q0 < 0.0

    def test_high_z_matter_dominated_limit(self) -> None:
        q_high = deceleration_parameter_q(100.0)
        assert q_high == pytest.approx(0.5, abs=1e-5)
        assert q_high > 0.0

    def test_desitter_limit(self) -> None:
        q_ds = deceleration_parameter_q(0.0, omega_m0=1e-12, omega_de0=1.0 - 1e-12)
        assert q_ds == pytest.approx(-1.0, abs=1e-11)

    @pytest.mark.parametrize(
        ("om0", "ode0", "w0", "wa"),
        [
            (PLANCK18_OMEGA_M0, PLANCK18_OMEGA_DE0, LCDM_W0, LCDM_WA),
            (0.3, 0.6, -1.0, 0.0),          # open LambdaCDM
            (0.3, 0.8, -1.0, 0.0),          # closed LambdaCDM
            (0.3111, 0.6889, -0.727, -1.05), # DESI 2024 CPL
            (0.28, 0.72, -0.9, 0.3),        # quintessence CPL
        ],
    )
    def test_matches_hubble_derivative_identity(
        self, om0: float, ode0: float, w0: float, wa: float
    ) -> None:
        # Exact Friedmann identity: q(z) = -1 + (1 + z) * (dE/dz) / E(z)
        z = 0.6
        dz = 1e-6
        ez = cpl_hubble_ez(z, omega_m0=om0, omega_de0=ode0, w0=w0, wa=wa)
        ez_p = cpl_hubble_ez(z + dz, omega_m0=om0, omega_de0=ode0, w0=w0, wa=wa)
        ez_m = cpl_hubble_ez(z - dz, omega_m0=om0, omega_de0=ode0, w0=w0, wa=wa)
        q_num = -1.0 + (1.0 + z) * ((ez_p - ez_m) / (2.0 * dz)) / ez
        q_exact = deceleration_parameter_q(z, omega_m0=om0, omega_de0=ode0, w0=w0, wa=wa)
        assert q_exact == pytest.approx(q_num, rel=1e-8, abs=1e-9)

    @pytest.mark.parametrize("bad_z", [-0.5, math.nan, math.inf, True])
    def test_invalid_redshift(self, bad_z: float) -> None:
        with pytest.raises(ValueError):
            deceleration_parameter_q(bad_z)


class TestLCDMAccelerationTransitionRedshift:
    """Tests for lcdm_acceleration_transition_redshift."""

    def test_planck18_default_value_and_zero_q(self) -> None:
        z_tr = lcdm_acceleration_transition_redshift()
        assert z_tr == pytest.approx(0.642209876, abs=1e-6)
        assert abs(deceleration_parameter_q(z_tr)) < 1e-13

    def test_sign_change_across_transition(self) -> None:
        z_tr = lcdm_acceleration_transition_redshift()
        assert deceleration_parameter_q(z_tr - 1e-3) < 0.0
        assert deceleration_parameter_q(z_tr + 1e-3) > 0.0

    def test_non_flat_lcdm_zero_q_at_transition(self) -> None:
        om0, ol0 = 0.3, 0.8
        z_tr = lcdm_acceleration_transition_redshift(omega_m0=om0, omega_lambda0=ol0)
        assert abs(deceleration_parameter_q(z_tr, omega_m0=om0, omega_de0=ol0)) < 1e-13

    def test_present_day_transition_boundary(self) -> None:
        z_tr = lcdm_acceleration_transition_redshift(omega_m0=2.0 / 3.0, omega_lambda0=1.0 / 3.0)
        assert z_tr == pytest.approx(0.0, abs=1e-15)

    def test_future_transition_when_matter_dominates(self) -> None:
        z_tr = lcdm_acceleration_transition_redshift(omega_m0=0.8, omega_lambda0=0.2)
        assert -1.0 < z_tr < 0.0

    @pytest.mark.parametrize(
        ("om0", "ol0"),
        [
            (0.0, 0.6889),
            (-0.3, 0.6889),
            (0.3111, 0.0),
            (0.3111, -0.7),
            (math.nan, 0.6889),
            (0.3111, math.inf),
            (True, 0.6889),
            (0.3111, False),
        ],
    )
    def test_invalid_inputs(self, om0: float, ol0: float) -> None:
        with pytest.raises(ValueError):
            lcdm_acceleration_transition_redshift(omega_m0=om0, omega_lambda0=ol0)


class TestDarkEnergyPivotRedshift:
    """Tests for dark_energy_pivot_redshift."""

    def test_uncorrelated_gives_exact_zero(self) -> None:
        assert dark_energy_pivot_redshift(0.0, 0.25) == 0.0

    def test_detf_anticorrelated_values(self) -> None:
        # cov = -0.25, var_wa = 1.0 => a_p = 0.75 => z_p = 1/3
        assert dark_energy_pivot_redshift(-0.25, 1.0) == pytest.approx(1.0 / 3.0, rel=1e-15)
        # cov = -0.05, var_wa = 0.25 => a_p = 0.8 => z_p = 0.25
        assert dark_energy_pivot_redshift(-0.05, 0.25) == pytest.approx(0.25, rel=1e-15)

    def test_pivot_decorrelation_identity(self) -> None:
        # At a_p = 1 / (1 + z_p), Cov(w(a_p), w_a) = Cov(w0 + (1 - a_p) * wa, wa) = cov + (1 - a_p) * var_wa == 0
        cov = -0.18
        var_wa = 0.64
        z_p = dark_energy_pivot_redshift(cov, var_wa)
        a_p = 1.0 / (1.0 + z_p)
        cov_wp_wa = cov + (1.0 - a_p) * var_wa
        assert cov_wp_wa == pytest.approx(0.0, abs=1e-15)

    @pytest.mark.parametrize(
        ("cov", "var_wa"),
        [
            (-0.1, 0.0),      # non-positive variance
            (-0.1, -0.5),     # negative variance
            (0.05, 0.25),     # a_p > 1 (positive covariance)
            (-0.25, 0.25),    # a_p == 0
            (-0.30, 0.25),    # a_p < 0
            (math.nan, 0.25),
            (-0.1, math.inf),
            (True, 0.25),
            (-0.1, True),
        ],
    )
    def test_invalid_inputs(self, cov: float, var_wa: float) -> None:
        with pytest.raises(ValueError):
            dark_energy_pivot_redshift(cov, var_wa)


class TestDarkEnergyState:
    """Tests for dark_energy_state and DarkEnergyState."""

    def test_planck18_state_consistency_and_closure(self) -> None:
        for z in (0.0, 0.5, 1.0, 3.0):
            state = dark_energy_state(z)
            assert isinstance(state, DarkEnergyState)
            assert state.redshift == z
            assert state.scale_factor == pytest.approx(1.0 / (1.0 + z), rel=1e-15)
            assert state.w_z == cpl_w_of_z(z)
            assert state.density_factor == cpl_dark_energy_density_factor(z)
            assert state.hubble_ez == pytest.approx(cpl_hubble_ez(z), rel=1e-15)
            assert state.deceleration_q == pytest.approx(deceleration_parameter_q(z), rel=1e-15)
            assert state.omega_m_z + state.omega_de_z + state.omega_k_z == pytest.approx(1.0, rel=1e-15)
            assert state.is_accelerating == (state.deceleration_q < 0.0)

    def test_acceleration_flag_flips_across_transition(self) -> None:
        assert dark_energy_state(0.0).is_accelerating is True
        assert dark_energy_state(1.0).is_accelerating is False

    def test_curved_cpl_closure(self) -> None:
        state = dark_energy_state(0.8, omega_m0=0.30, omega_de0=0.65, w0=-0.727, wa=-1.05)
        assert state.omega_k_z > 0.0
        assert state.omega_m_z + state.omega_de_z + state.omega_k_z == pytest.approx(1.0, rel=1e-15)

    def test_frozen_dataclass(self) -> None:
        state = dark_energy_state(0.5)
        with pytest.raises(FrozenInstanceError):
            state.w_z = -0.9  # type: ignore[misc]
