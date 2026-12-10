"""Unit tests for cgs_client.galaxy_cosmic_magnetic_dynamo."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_cosmic_magnetic_dynamo import (
    C_LIGHT_CM_S,
    DYNAMO_CRITICAL_NUMBER_DEFAULT,
    E_CHARGE_ESU,
    GYR_IN_S,
    K_BOLTZMANN_ERG_K,
    KM_IN_CM,
    KPC_IN_CM,
    PC_IN_CM,
    FaradayDepolarizationSummary,
    GalacticDynamoState,
    alpha_omega_dynamo_number,
    biermann_battery_rate_gauss_s,
    burn66_beam_depolarization,
    burn66_slab_depolarization,
    faraday_depolarization_summary,
    faraday_depolarization_wavelength_m,
    galactic_dynamo_state,
    turbulent_magnetic_diffusivity_cm2_s,
)


class TestBurn66SlabDepolarization:
    """Tests for Burn (1966) uniform-slab internal Faraday depolarization."""

    def test_zero_rm_returns_exact_p0(self) -> None:
        assert burn66_slab_depolarization(0.0, 0.21, p0=1.0) == 1.0
        assert burn66_slab_depolarization(0.0, 0.21, p0=0.72) == 0.72
        assert burn66_slab_depolarization(0.0, 0.21, p0=0.0) == 0.0

    @pytest.mark.parametrize("n", [1, 2, 3, 5])
    def test_exact_zeros_at_integer_pi_multiples(self, n: int) -> None:
        wavelength = 0.2
        rm = (n * math.pi) / (wavelength**2)
        p_pos = burn66_slab_depolarization(rm, wavelength, p0=1.0)
        p_neg = burn66_slab_depolarization(-rm, wavelength, p0=1.0)
        assert p_pos == pytest.approx(0.0, abs=1e-14)
        assert p_neg == pytest.approx(0.0, abs=1e-14)

    def test_known_analytic_quarter_wave_value(self) -> None:
        wavelength = 0.25
        rm = (0.5 * math.pi) / (wavelength**2)
        expected = 0.7 * (2.0 / math.pi)
        assert burn66_slab_depolarization(rm, wavelength, p0=0.7) == pytest.approx(
            expected, rel=1e-14
        )

    def test_even_symmetry_in_rm(self) -> None:
        p_pos = burn66_slab_depolarization(42.5, 0.18, p0=0.65)
        p_neg = burn66_slab_depolarization(-42.5, 0.18, p0=0.65)
        assert p_pos == p_neg

    @pytest.mark.parametrize("x", [1e-12, 1e-9, 1e-6, 9.9e-6])
    def test_small_angle_taylor_branch_accuracy(self, x: float) -> None:
        wavelength = 0.1
        rm = x / (wavelength**2)
        result = burn66_slab_depolarization(rm, wavelength, p0=1.0)
        expected = 1.0 - (x * x) / 6.0 + (x**4) / 120.0
        assert result == pytest.approx(expected, rel=1e-15, abs=1e-15)
        assert result <= 1.0

    def test_continuity_across_taylor_threshold(self) -> None:
        wavelength = 1.0
        below = burn66_slab_depolarization(0.999999e-5, wavelength)
        above = burn66_slab_depolarization(1.000001e-5, wavelength)
        assert below == pytest.approx(above, rel=1e-12)

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError, match="rm_rad_m2"):
            burn66_slab_depolarization(math.nan, 0.2)
        with pytest.raises(ValueError, match="rm_rad_m2"):
            burn66_slab_depolarization(True, 0.2)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="wavelength_m"):
            burn66_slab_depolarization(10.0, 0.0)
        with pytest.raises(ValueError, match="wavelength_m"):
            burn66_slab_depolarization(10.0, -0.1)
        with pytest.raises(ValueError, match="p0"):
            burn66_slab_depolarization(10.0, 0.2, p0=-0.01)
        with pytest.raises(ValueError, match="p0"):
            burn66_slab_depolarization(10.0, 0.2, p0=1.01)
        with pytest.raises(ValueError, match="p0"):
            burn66_slab_depolarization(10.0, 0.2, p0=False)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="overflowed"):
            burn66_slab_depolarization(1e200, 1e100)


class TestBurn66BeamDepolarization:
    """Tests for Burn (1966) / Sokoloff et al. (1998) external beam depolarization."""

    def test_zero_sigma_rm_returns_exact_p0(self) -> None:
        assert burn66_beam_depolarization(0.0, 0.21, p0=1.0) == 1.0
        assert burn66_beam_depolarization(0.0, 0.21, p0=0.68) == 0.68

    def test_strictly_decreasing_with_wavelength(self) -> None:
        wavelengths = [0.03, 0.06, 0.10, 0.15, 0.21, 0.30]
        values = [burn66_beam_depolarization(25.0, lam, p0=0.7) for lam in wavelengths]
        for earlier, later in zip(values, values[1:]):
            assert earlier > later

    def test_known_analytic_value(self) -> None:
        sigma_rm = 15.0
        lam = 0.2
        p0 = 0.72
        expected = p0 * math.exp(-2.0 * (sigma_rm**2) * (lam**4))
        assert burn66_beam_depolarization(sigma_rm, lam, p0=p0) == pytest.approx(
            expected, rel=1e-15
        )

    def test_extreme_dispersion_underflows_cleanly_to_zero(self) -> None:
        assert burn66_beam_depolarization(1e10, 1.0) == 0.0
        assert burn66_beam_depolarization(1e200, 1e100) == 0.0

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError, match="sigma_rm_rad_m2"):
            burn66_beam_depolarization(-1.0, 0.2)
        with pytest.raises(ValueError, match="sigma_rm_rad_m2"):
            burn66_beam_depolarization(math.inf, 0.2)
        with pytest.raises(ValueError, match="sigma_rm_rad_m2"):
            burn66_beam_depolarization(False, 0.2)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="wavelength_m"):
            burn66_beam_depolarization(10.0, 0.0)
        with pytest.raises(ValueError, match="p0"):
            burn66_beam_depolarization(10.0, 0.2, p0=1.5)


class TestFaradayDepolarizationWavelength:
    """Tests for half-power external Faraday depolarization wavelength."""

    @pytest.mark.parametrize("sigma_rm", [1e-4, 0.5, 10.0, 50.0, 1e3, 1e8])
    def test_exact_half_power_roundtrip(self, sigma_rm: float) -> None:
        lam_half = faraday_depolarization_wavelength_m(sigma_rm)
        p_half = burn66_beam_depolarization(sigma_rm, lam_half, p0=1.0)
        assert abs(p_half - 0.5) < 1e-13

    def test_half_power_with_custom_p0(self) -> None:
        lam_half = faraday_depolarization_wavelength_m(32.0)
        assert burn66_beam_depolarization(32.0, lam_half, p0=0.74) == pytest.approx(
            0.37, rel=1e-13
        )

    def test_inverse_sqrt_scaling(self) -> None:
        lam1 = faraday_depolarization_wavelength_m(10.0)
        lam4 = faraday_depolarization_wavelength_m(40.0)
        assert lam1 / lam4 == pytest.approx(2.0, rel=1e-15)

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError, match="sigma_rm_rad_m2"):
            faraday_depolarization_wavelength_m(0.0)
        with pytest.raises(ValueError, match="sigma_rm_rad_m2"):
            faraday_depolarization_wavelength_m(-5.0)
        with pytest.raises(ValueError, match="sigma_rm_rad_m2"):
            faraday_depolarization_wavelength_m(math.nan)
        with pytest.raises(ValueError, match="sigma_rm_rad_m2"):
            faraday_depolarization_wavelength_m(True)  # type: ignore[arg-type]


class TestFaradayDepolarizationSummary:
    """Tests for FaradayDepolarizationSummary frozen dataclass and builder."""

    def test_summary_fields_and_frozen(self) -> None:
        summary = faraday_depolarization_summary(40.0, 15.0, 0.18, p0=0.7)
        assert isinstance(summary, FaradayDepolarizationSummary)
        assert summary.slab_polarization == pytest.approx(
            burn66_slab_depolarization(40.0, 0.18, p0=0.7), rel=1e-15
        )
        assert summary.beam_polarization == pytest.approx(
            burn66_beam_depolarization(15.0, 0.18, p0=0.7), rel=1e-15
        )
        assert summary.combined_polarization == pytest.approx(
            (summary.slab_polarization * summary.beam_polarization) / 0.7,
            rel=1e-15,
        )
        assert summary.depolarization_wavelength_m == pytest.approx(
            faraday_depolarization_wavelength_m(15.0), rel=1e-15
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.p0 = 0.5  # type: ignore[misc]

    def test_summary_zero_sigma_rm_and_zero_p0(self) -> None:
        summary = faraday_depolarization_summary(20.0, 0.0, 0.2, p0=0.0)
        assert summary.depolarization_wavelength_m is None
        assert summary.slab_polarization == 0.0
        assert summary.beam_polarization == 0.0
        assert summary.combined_polarization == 0.0


class TestAlphaOmegaDynamoNumber:
    """Tests for thin-disk alpha-Omega mean-field dynamo number."""

    def test_milky_way_solar_neighborhood_supercritical(self) -> None:
        # Omega = 220 / 8 = 27.5 km s^-1 kpc^-1, H = 0.5 kpc, v_turb = 10 km s^-1, q = 1
        d_dyn = alpha_omega_dynamo_number(27.5, 0.5, 10.0, shear_q=1.0)
        expected = 9.0 * 1.0 * ((27.5 * 0.5) / 10.0) ** 2
        assert d_dyn == pytest.approx(expected, rel=1e-15)
        assert d_dyn > 10.0  # Supercritical (|D_dyn| > D_crit ~ 7-10)

    def test_shear_scaling_and_solid_body(self) -> None:
        d_flat = alpha_omega_dynamo_number(25.0, 0.4, 10.0, shear_q=1.0)
        d_kepler = alpha_omega_dynamo_number(25.0, 0.4, 10.0, shear_q=1.5)
        d_solid = alpha_omega_dynamo_number(25.0, 0.4, 10.0, shear_q=0.0)
        d_neg = alpha_omega_dynamo_number(25.0, 0.4, 10.0, shear_q=-1.0)
        assert d_kepler == pytest.approx(1.5 * d_flat, rel=1e-15)
        assert d_solid == 0.0
        assert d_neg == pytest.approx(-d_flat, rel=1e-15)

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError, match="omega_kms_kpc"):
            alpha_omega_dynamo_number(0.0, 0.5, 10.0)
        with pytest.raises(ValueError, match="scale_height_kpc"):
            alpha_omega_dynamo_number(25.0, -0.5, 10.0)
        with pytest.raises(ValueError, match="v_turb_kms"):
            alpha_omega_dynamo_number(25.0, 0.5, 0.0)
        with pytest.raises(ValueError, match="shear_q"):
            alpha_omega_dynamo_number(25.0, 0.5, 10.0, shear_q=math.inf)
        with pytest.raises(ValueError, match="omega_kms_kpc"):
            alpha_omega_dynamo_number(True, 0.5, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="overflowed"):
            alpha_omega_dynamo_number(1e200, 1e200, 1.0)


class TestTurbulentMagneticDiffusivity:
    """Tests for mixing-length turbulent magnetic diffusivity."""

    def test_milky_way_canonical_value(self) -> None:
        # v_turb = 10 km/s, l_0 = 100 pc => eta_t ~ 1.03e26 cm^2 s^-1
        eta_t = turbulent_magnetic_diffusivity_cm2_s(10.0, 100.0)
        expected = (1.0 / 3.0) * (10.0 * KM_IN_CM) * (100.0 * PC_IN_CM)
        assert eta_t == pytest.approx(expected, rel=1e-15)
        assert 1.0e26 < eta_t < 1.1e26

    def test_linear_scaling(self) -> None:
        base = turbulent_magnetic_diffusivity_cm2_s(10.0, 100.0)
        assert turbulent_magnetic_diffusivity_cm2_s(20.0, 100.0) == pytest.approx(
            2.0 * base, rel=1e-15
        )
        assert turbulent_magnetic_diffusivity_cm2_s(10.0, 50.0) == pytest.approx(
            0.5 * base, rel=1e-15
        )

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError, match="v_turb_kms"):
            turbulent_magnetic_diffusivity_cm2_s(0.0, 100.0)
        with pytest.raises(ValueError, match="eddy_scale_pc"):
            turbulent_magnetic_diffusivity_cm2_s(10.0, -50.0)
        with pytest.raises(ValueError, match="v_turb_kms"):
            turbulent_magnetic_diffusivity_cm2_s(True, 100.0)  # type: ignore[arg-type]


class TestGalacticDynamoState:
    """Tests for GalacticDynamoState frozen dataclass and builder."""

    def test_supercritical_milky_way_state(self) -> None:
        state = galactic_dynamo_state(27.5, 0.5, 10.0, 100.0)
        assert isinstance(state, GalacticDynamoState)
        assert state.critical_dynamo_number == DYNAMO_CRITICAL_NUMBER_DEFAULT
        assert state.is_supercritical is True
        expected_tau_gyr = ((0.5 * KPC_IN_CM) ** 2 / state.turbulent_diffusivity_cm2_s) / GYR_IN_S
        assert state.diffusion_timescale_gyr == pytest.approx(expected_tau_gyr, rel=1e-15)
        assert 0.5 < state.diffusion_timescale_gyr < 1.0
        with pytest.raises(dataclasses.FrozenInstanceError):
            state.is_supercritical = False  # type: ignore[misc]

    def test_subcritical_dwarf_galaxy_state(self) -> None:
        state = galactic_dynamo_state(10.0, 0.3, 10.0, 100.0, shear_q=0.5)
        assert state.dynamo_number < DYNAMO_CRITICAL_NUMBER_DEFAULT
        assert state.is_supercritical is False

    def test_negative_shear_uses_abs_dynamo_number(self) -> None:
        state = galactic_dynamo_state(27.5, 0.5, 10.0, 100.0, shear_q=-1.0)
        assert state.dynamo_number < -DYNAMO_CRITICAL_NUMBER_DEFAULT
        assert state.is_supercritical is True

    def test_invalid_critical_number_rejected(self) -> None:
        with pytest.raises(ValueError, match="critical_dynamo_number"):
            galactic_dynamo_state(27.5, 0.5, 10.0, 100.0, critical_dynamo_number=0.0)


class TestBiermannBatteryRate:
    """Tests for Biermann (1950) baroclinic battery seed-field generation rate."""

    def test_galactic_scale_order_of_magnitude(self) -> None:
        # T = 1e4 K, L_T = L_n = 1 kpc => ~2.86e-19 G Gyr^-1
        rate_1kpc_gs = biermann_battery_rate_gauss_s(1.0e4, 1.0, 1.0)
        rate_1kpc_ggyr = rate_1kpc_gs * GYR_IN_S
        assert 1.0e-19 < rate_1kpc_ggyr < 5.0e-19

        # T = 1e4 K, L_T = L_n = 10 kpc => ~2.86e-21 G Gyr^-1
        rate_10kpc_gs = biermann_battery_rate_gauss_s(1.0e4, 10.0, 10.0)
        rate_10kpc_ggyr = rate_10kpc_gs * GYR_IN_S
        assert 1.0e-21 < rate_10kpc_ggyr < 5.0e-21

    def test_exact_cgs_formula(self) -> None:
        temp = 2.5e5
        l_t = 2.0
        l_n = 3.0
        sin_th = 0.6
        expected = (
            (C_LIGHT_CM_S * K_BOLTZMANN_ERG_K * temp)
            / (E_CHARGE_ESU * (l_t * KPC_IN_CM) * (l_n * KPC_IN_CM))
            * sin_th
        )
        result = biermann_battery_rate_gauss_s(temp, l_t, l_n, sin_angle=sin_th)
        assert result == pytest.approx(expected, rel=1e-14)

    def test_aligned_gradients_return_exact_zero(self) -> None:
        assert biermann_battery_rate_gauss_s(1.0e4, 1.0, 1.0, sin_angle=0.0) == 0.0

    def test_invalid_inputs_rejected(self) -> None:
        with pytest.raises(ValueError, match="temp_k"):
            biermann_battery_rate_gauss_s(0.0, 1.0, 1.0)
        with pytest.raises(ValueError, match="l_temp_kpc"):
            biermann_battery_rate_gauss_s(1e4, -1.0, 1.0)
        with pytest.raises(ValueError, match="l_density_kpc"):
            biermann_battery_rate_gauss_s(1e4, 1.0, 0.0)
        with pytest.raises(ValueError, match="sin_angle"):
            biermann_battery_rate_gauss_s(1e4, 1.0, 1.0, sin_angle=-0.1)
        with pytest.raises(ValueError, match="sin_angle"):
            biermann_battery_rate_gauss_s(1e4, 1.0, 1.0, sin_angle=1.01)
        with pytest.raises(ValueError, match="sin_angle"):
            biermann_battery_rate_gauss_s(1e4, 1.0, 1.0, sin_angle=True)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="temp_k"):
            biermann_battery_rate_gauss_s("10000", 1.0, 1.0)  # type: ignore[arg-type]
