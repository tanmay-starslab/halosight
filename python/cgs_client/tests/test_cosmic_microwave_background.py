"""Tests for cgs_client.cosmic_microwave_background."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.cosmic_microwave_background import (
    A_RAD_ERG_CM3_K4,
    C_KMS,
    G_TO_UG,
    KB_ERG_K,
    T_CMB0_K_DEFAULT,
    TSZ_NULL_X,
    ZETA_3,
    CmbRadiationState,
    SzDistortionState,
    cmb_energy_density_erg_cm3,
    cmb_equivalent_bfield_ug,
    cmb_photon_number_density_cm3,
    cmb_temperature_k,
    evaluate_cmb_radiation_state,
    evaluate_sz_distortion,
    ksz_delta_t_uk,
    tsz_delta_t_uk,
    tsz_dimensionless_x,
    tsz_null_frequency_ghz,
    tsz_spectral_function_g,
)


class TestCmbRadiationField:
    """Validate CMB temperature, energy density, B_CMB, and photon density."""

    def test_temperature_z0_and_scaling(self) -> None:
        assert cmb_temperature_k() == pytest.approx(2.72548, rel=1e-12)
        for z in (0.0, 0.5, 1.0, 2.0, 6.0, 1089.0):
            assert cmb_temperature_k(z) == pytest.approx(
                T_CMB0_K_DEFAULT * (1.0 + z), rel=1e-12
            )

    def test_temperature_custom_t0(self) -> None:
        assert cmb_temperature_k(1.5, t_cmb0_k=2.73) == pytest.approx(
            2.73 * 2.5, rel=1e-12
        )

    def test_energy_density_z0_and_scaling(self) -> None:
        u0 = cmb_energy_density_erg_cm3(0.0)
        # Fixsen (2009) T0 = 2.72548 K -> u_CMB(0) ~ 4.175e-13 erg cm^-3
        assert u0 == pytest.approx(4.1747e-13, rel=1e-4)
        for z in (0.5, 1.0, 3.0, 10.0):
            uz = cmb_energy_density_erg_cm3(z)
            assert uz / u0 == pytest.approx((1.0 + z) ** 4, rel=1e-12)

    def test_equivalent_bfield_z0_and_exact_z_scaling(self) -> None:
        b0 = cmb_equivalent_bfield_ug(0.0)
        # B_CMB(0) ~ 3.239 uG
        assert b0 == pytest.approx(3.2392, rel=1e-4)

        for z in (0.0, 0.25, 1.0, 2.5, 7.0, 20.0):
            bz = cmb_equivalent_bfield_ug(z)
            uz = cmb_energy_density_erg_cm3(z)
            # Exact (1 + z)^2 scaling
            assert bz / b0 == pytest.approx((1.0 + z) ** 2, rel=1e-13)
            # Exact equivalence B^2 / (8 pi) = u_CMB
            assert bz == pytest.approx(
                math.sqrt(8.0 * math.pi * uz) * G_TO_UG, rel=1e-12
            )

    def test_photon_number_density_z0_and_scaling(self) -> None:
        n0 = cmb_photon_number_density_cm3(0.0)
        # Fixsen (2009) T0 = 2.72548 K -> n_gamma(0) ~ 410.72 cm^-3
        assert n0 == pytest.approx(410.72, rel=1e-4)
        for z in (0.5, 1.0, 2.0, 5.0):
            nz = cmb_photon_number_density_cm3(z)
            assert nz / n0 == pytest.approx((1.0 + z) ** 3, rel=1e-12)

    def test_mean_photon_energy_identity(self) -> None:
        """For any blackbody, <E> = u / n = (pi^4 / (30 zeta(3))) k_B T."""
        expected_factor = (math.pi**4) / (30.0 * ZETA_3)
        for z in (0.0, 1.2, 5.5):
            u = cmb_energy_density_erg_cm3(z)
            n = cmb_photon_number_density_cm3(z)
            t = cmb_temperature_k(z)
            assert (u / n) / (KB_ERG_K * t) == pytest.approx(
                expected_factor, rel=1e-12
            )

    def test_a_rad_constant_value(self) -> None:
        assert A_RAD_ERG_CM3_K4 == pytest.approx(7.56573325e-15, rel=1e-8)


class TestThermalSunyaevZeldovich:
    """Validate dimensionless x, spectral function g(x), null, and tSZ Delta T."""

    def test_dimensionless_x_scaling(self) -> None:
        x_90 = tsz_dimensionless_x(90.0)
        x_180 = tsz_dimensionless_x(180.0)
        assert x_180 == pytest.approx(2.0 * x_90, rel=1e-13)
        # At 56.78 GHz, x ~ 1.0 for T0 = 2.72548 K
        assert tsz_dimensionless_x(56.78) == pytest.approx(1.0, rel=1e-3)
        # Inversely proportional to T0
        assert tsz_dimensionless_x(150.0, t_cmb0_k=2.0 * T_CMB0_K_DEFAULT) == pytest.approx(
            0.5 * tsz_dimensionless_x(150.0), rel=1e-13
        )

    def test_spectral_function_rayleigh_jeans_limit(self) -> None:
        # Very low frequency -> x << 1e-3 -> g(x) -> -2
        g_low = tsz_spectral_function_g(1.0e-5)
        assert g_low == pytest.approx(-2.0, abs=1e-12)
        assert g_low > -2.0

    def test_spectral_function_small_x_taylor_continuity(self) -> None:
        """Taylor branch (x < 1e-3) and exact branch (x >= 1e-3) join smoothly."""
        freq_boundary = (1.0e-3 * KB_ERG_K * T_CMB0_K_DEFAULT) / (
            6.626_070_15e-27 * 1.0e9
        )
        g_left = tsz_spectral_function_g(freq_boundary * (1.0 - 1e-7))
        g_right = tsz_spectral_function_g(freq_boundary * (1.0 + 1e-7))
        assert g_left == pytest.approx(g_right, abs=1e-11)

    def test_spectral_function_large_x_asymptotic_and_continuity(self) -> None:
        """Asymptotic branch (x > 500) returns x - 4 without overflow and joins smoothly."""
        freq_boundary = (500.0 * KB_ERG_K * T_CMB0_K_DEFAULT) / (
            6.626_070_15e-27 * 1.0e9
        )
        g_left = tsz_spectral_function_g(freq_boundary * (1.0 - 1e-9))
        g_right = tsz_spectral_function_g(freq_boundary * (1.0 + 1e-9))
        assert g_left == pytest.approx(g_right, rel=1e-8)

        # Extreme high frequency must not overflow
        x_huge = tsz_dimensionless_x(1.0e6)
        assert x_huge > 500.0
        assert tsz_spectral_function_g(1.0e6) == pytest.approx(x_huge - 4.0, rel=1e-15)

    def test_spectral_function_null_crossover_near_217_5_ghz(self) -> None:
        nu_null = tsz_null_frequency_ghz()
        assert nu_null == pytest.approx(217.508, abs=0.05)
        assert tsz_dimensionless_x(nu_null) == pytest.approx(TSZ_NULL_X, rel=1e-12)
        assert tsz_spectral_function_g(nu_null) == pytest.approx(0.0, abs=1e-12)
        assert tsz_spectral_function_g(217.0) < 0.0
        assert tsz_spectral_function_g(218.0) > 0.0

    def test_spectral_function_monotonicity(self) -> None:
        freqs = [1e-4, 1e-2, 1.0, 30.0, 90.0, 150.0, 217.5, 270.0, 350.0, 1000.0, 50000.0]
        vals = [tsz_spectral_function_g(f) for f in freqs]
        assert all(a < b for a, b in zip(vals, vals[1:]))

    def test_tsz_delta_t_sign_across_cmb_bands(self) -> None:
        y = 1.0e-4
        dt_90 = tsz_delta_t_uk(y, 90.0)
        dt_150 = tsz_delta_t_uk(y, 150.0)
        dt_270 = tsz_delta_t_uk(y, 270.0)
        dt_350 = tsz_delta_t_uk(y, 350.0)

        # Decrement below ~217.5 GHz, increment above
        assert dt_90 < 0.0
        assert dt_150 < 0.0
        assert dt_270 > 0.0
        assert dt_350 > 0.0
        # Canonical Coma-like cluster check at 150 GHz (~ -260 uK for y = 1e-4)
        assert -270.0 < dt_150 < -250.0
        # Exact linearity in Compton-y
        assert tsz_delta_t_uk(2.5 * y, 150.0) == pytest.approx(2.5 * dt_150, rel=1e-12)

    def test_tsz_delta_t_zero_compton_y(self) -> None:
        res = tsz_delta_t_uk(0.0, 150.0)
        assert res == 0.0
        assert not math.copysign(1.0, res) < 0.0


class TestKineticSunyaevZeldovich:
    """Validate kSZ temperature shift, sign convention, and linearity."""

    def test_ksz_sign_convention_and_magnitude(self) -> None:
        # Receding gas (v_los > 0) produces negative Delta T
        dt_receding = ksz_delta_t_uk(0.01, 500.0)
        assert dt_receding < 0.0
        expected = -T_CMB0_K_DEFAULT * 0.01 * (500.0 / C_KMS) * 1.0e6
        assert dt_receding == pytest.approx(expected, rel=1e-12)

        # Approaching gas (v_los < 0) produces positive Delta T of equal magnitude
        dt_approaching = ksz_delta_t_uk(0.01, -500.0)
        assert dt_approaching == pytest.approx(-dt_receding, rel=1e-13)

    def test_ksz_zero_cases_no_negative_zero(self) -> None:
        z1 = ksz_delta_t_uk(0.0, 500.0)
        z2 = ksz_delta_t_uk(0.01, 0.0)
        assert z1 == 0.0
        assert z2 == 0.0
        assert math.copysign(1.0, z1) > 0.0
        assert math.copysign(1.0, z2) > 0.0


class TestFrozenDataclasses:
    """Validate CmbRadiationState and SzDistortionState evaluators and immutability."""

    def test_evaluate_cmb_radiation_state(self) -> None:
        state = evaluate_cmb_radiation_state(2.0)
        assert isinstance(state, CmbRadiationState)
        assert state.redshift == 2.0
        assert state.t_cmb0_k == T_CMB0_K_DEFAULT
        assert state.temperature_k == pytest.approx(cmb_temperature_k(2.0), rel=1e-15)
        assert state.energy_density_erg_cm3 == pytest.approx(
            cmb_energy_density_erg_cm3(2.0), rel=1e-15
        )
        assert state.equivalent_bfield_ug == pytest.approx(
            cmb_equivalent_bfield_ug(2.0), rel=1e-15
        )
        assert state.photon_number_density_cm3 == pytest.approx(
            cmb_photon_number_density_cm3(2.0), rel=1e-15
        )
        with pytest.raises(FrozenInstanceError):
            state.redshift = 3.0  # type: ignore[misc]

    def test_evaluate_sz_distortion(self) -> None:
        state = evaluate_sz_distortion(
            150.0,
            compton_y=1.0e-4,
            optical_depth_tau=0.01,
            v_los_kms=300.0,
        )
        assert isinstance(state, SzDistortionState)
        assert state.freq_ghz == 150.0
        assert state.dimensionless_x == pytest.approx(
            tsz_dimensionless_x(150.0), rel=1e-15
        )
        assert state.spectral_function_g == pytest.approx(
            tsz_spectral_function_g(150.0), rel=1e-15
        )
        assert state.tsz_delta_t_uk == pytest.approx(
            tsz_delta_t_uk(1.0e-4, 150.0), rel=1e-15
        )
        assert state.ksz_delta_t_uk == pytest.approx(
            ksz_delta_t_uk(0.01, 300.0), rel=1e-15
        )
        assert state.total_delta_t_uk == pytest.approx(
            state.tsz_delta_t_uk + state.ksz_delta_t_uk, rel=1e-15
        )
        with pytest.raises(FrozenInstanceError):
            state.compton_y = 0.0  # type: ignore[misc]

    def test_evaluate_sz_distortion_at_null_isolates_ksz(self) -> None:
        nu_null = tsz_null_frequency_ghz()
        state = evaluate_sz_distortion(
            nu_null,
            compton_y=1.0e-4,
            optical_depth_tau=0.01,
            v_los_kms=-400.0,
        )
        assert state.tsz_delta_t_uk == pytest.approx(0.0, abs=1e-9)
        assert state.total_delta_t_uk == pytest.approx(state.ksz_delta_t_uk, rel=1e-9)


class TestInputValidation:
    """Validate strict rejection of invalid ranges, non-finite values, and booleans."""

    @pytest.mark.parametrize("bad_val", [True, False, "1.0", None, math.nan, math.inf, -math.inf])
    def test_rejects_booleans_non_numeric_and_non_finite(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            cmb_temperature_k(bad_val)
        with pytest.raises(ValueError):
            cmb_temperature_k(0.0, t_cmb0_k=bad_val)
        with pytest.raises(ValueError):
            tsz_dimensionless_x(bad_val)
        with pytest.raises(ValueError):
            tsz_spectral_function_g(bad_val)
        with pytest.raises(ValueError):
            tsz_delta_t_uk(bad_val, 150.0)
        with pytest.raises(ValueError):
            ksz_delta_t_uk(bad_val, 100.0)
        with pytest.raises(ValueError):
            ksz_delta_t_uk(0.01, bad_val)

    def test_domain_bounds(self) -> None:
        with pytest.raises(ValueError, match="redshift"):
            cmb_temperature_k(-0.01)
        with pytest.raises(ValueError, match="t_cmb0_k"):
            cmb_temperature_k(0.0, t_cmb0_k=0.0)
        with pytest.raises(ValueError, match="t_cmb0_k"):
            cmb_temperature_k(0.0, t_cmb0_k=-2.7)
        with pytest.raises(ValueError, match="freq_ghz"):
            tsz_dimensionless_x(0.0)
        with pytest.raises(ValueError, match="freq_ghz"):
            tsz_spectral_function_g(-90.0)
        with pytest.raises(ValueError, match="compton_y"):
            tsz_delta_t_uk(-1.0e-5, 150.0)
        with pytest.raises(ValueError, match="optical_depth_tau"):
            ksz_delta_t_uk(-0.001, 100.0)
        with pytest.raises(ValueError, match="v_los_kms"):
            ksz_delta_t_uk(0.01, C_KMS)
        with pytest.raises(ValueError, match="v_los_kms"):
            ksz_delta_t_uk(0.01, -C_KMS)
        with pytest.raises(ValueError, match="v_los_kms"):
            ksz_delta_t_uk(0.01, 1.5 * C_KMS)
        with pytest.raises(ValueError, match="t_cmb0_k"):
            tsz_null_frequency_ghz(t_cmb0_k=0.0)
