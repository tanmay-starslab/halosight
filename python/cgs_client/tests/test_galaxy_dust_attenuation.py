"""Tests for cgs_client.galaxy_dust_attenuation."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.dust_extinction import calzetti00_k_lambda
from cgs_client.galaxy_dust_attenuation import (
    BALMER_INTRINSIC_CASE_B,
    CALZETTI00_K_HALPHA,
    CALZETTI00_K_HBETA,
    CALZETTI00_LAMBDA_MAX_ANGSTROM,
    CALZETTI00_LAMBDA_MIN_ANGSTROM,
    CALZETTI00_RV_DEFAULT,
    CALZETTI00_STELLAR_TO_NEBULAR_EBV,
    CF00_MU_ISM_DEFAULT,
    CF00_SLOPE_DEFAULT,
    LAMBDA_V_ANGSTROM,
    MAG_PER_TAU,
    UV_BUMP_FWHM_ANGSTROM,
    UV_BUMP_LAMBDA0_ANGSTROM,
    BalmerAttenuationSummary,
    CharlotFall00Model,
    Noll09Model,
    attenuation_mag_to_flux_factor,
    attenuation_mag_to_optical_depth,
    balmer_decrement_ebv,
    balmer_decrement_summary,
    calzetti00_stellar_from_nebular_ebv,
    charlot_fall00_optical_depth,
    charlot_fall00_transmission,
    drude_uv_bump_2175,
    flux_factor_to_attenuation_mag,
    kriek_conroy13_bump_from_slope,
    noll09_attenuation_k_lambda,
    optical_depth_to_attenuation_mag,
)


class TestCharlotFall00:
    def test_exact_tau_v_at_5500_angstrom(self) -> None:
        for tv in (0.0, 0.3, 1.0, 2.75):
            assert charlot_fall00_optical_depth(LAMBDA_V_ANGSTROM, tv) == tv
            assert charlot_fall00_optical_depth(5000.0, tv, lambda_v_angstrom=5000.0) == tv

    def test_power_law_scaling_and_monotonicity(self) -> None:
        tau_uv = charlot_fall00_optical_depth(1500.0, 1.0)
        tau_v = charlot_fall00_optical_depth(5500.0, 1.0)
        tau_ir = charlot_fall00_optical_depth(22000.0, 1.0)
        assert tau_uv > tau_v > tau_ir > 0.0
        assert math.isclose(tau_uv, (1500.0 / 5500.0) ** CF00_SLOPE_DEFAULT, rel_tol=1e-14)
        assert math.isclose(tau_ir, (22000.0 / 5500.0) ** CF00_SLOPE_DEFAULT, rel_tol=1e-14)

    def test_grey_screen_slope_zero(self) -> None:
        for wl in (1500.0, 5500.0, 12000.0):
            assert math.isclose(charlot_fall00_optical_depth(wl, 0.8, slope_n=0.0), 0.8, rel_tol=1e-15)

    def test_zero_tau_v_gives_zero_tau_and_unit_transmission(self) -> None:
        assert charlot_fall00_optical_depth(2000.0, 0.0) == 0.0
        assert charlot_fall00_transmission(2000.0, 0.0) == 1.0

    def test_transmission_matches_exp_minus_tau(self) -> None:
        for wl in (1500.0, 5500.0, 10000.0):
            tau = charlot_fall00_optical_depth(wl, 1.2, slope_n=-0.7)
            trans = charlot_fall00_transmission(wl, 1.2, slope_n=-0.7)
            assert math.isclose(trans, math.exp(-tau), rel_tol=1e-15)
            assert 0.0 < trans <= 1.0

    def test_charlot_fall00_model_young_vs_old(self) -> None:
        model = CharlotFall00Model(tau_v=1.5)
        assert model.mu_ism == CF00_MU_ISM_DEFAULT
        tau_y = model.optical_depth(3000.0, young_population=True)
        tau_o = model.optical_depth(3000.0, young_population=False)
        assert math.isclose(tau_o, CF00_MU_ISM_DEFAULT * tau_y, rel_tol=1e-14)
        assert math.isclose(tau_y, charlot_fall00_optical_depth(3000.0, 1.5), rel_tol=1e-14)
        assert math.isclose(
            model.transmission(3000.0, young_population=True),
            math.exp(-tau_y),
            rel_tol=1e-15,
        )
        assert math.isclose(
            model.attenuation_mag(3000.0, young_population=False),
            MAG_PER_TAU * tau_o,
            rel_tol=1e-15,
        )

    def test_charlot_fall00_model_distinct_slopes_and_frozen(self) -> None:
        model = CharlotFall00Model(tau_v=2.0, mu_ism=0.4, slope_bc=-1.3, slope_ism=-0.7)
        expected_y = charlot_fall00_optical_depth(2500.0, 1.2, slope_n=-1.3) + charlot_fall00_optical_depth(
            2500.0, 0.8, slope_n=-0.7
        )
        assert math.isclose(model.optical_depth(2500.0, young_population=True), expected_y)
        with pytest.raises(dataclasses.FrozenInstanceError):
            model.tau_v = 3.0  # type: ignore[misc]

    def test_charlot_fall00_overflow_raises(self) -> None:
        with pytest.raises(ValueError, match="overflow"):
            charlot_fall00_optical_depth(1.0, 1.0, slope_n=-1000.0)


class TestDrudeUVBump:
    def test_exact_peak_at_2175_angstrom(self) -> None:
        for eb in (0.5, 1.0, 2.75, 4.0):
            assert drude_uv_bump_2175(UV_BUMP_LAMBDA0_ANGSTROM, bump_strength_eb=eb) == eb

    def test_exact_zero_when_bump_strength_zero(self) -> None:
        for wl in (1200.0, 2175.0, 5500.0, 22000.0):
            assert drude_uv_bump_2175(wl, bump_strength_eb=0.0) == 0.0

    def test_exact_fwhm_half_maximum_points(self) -> None:
        lam0 = UV_BUMP_LAMBDA0_ANGSTROM
        fwhm = UV_BUMP_FWHM_ANGSTROM
        eb = 3.2
        disc = math.sqrt(fwhm * fwhm + 4.0 * lam0 * lam0)
        lam_minus = 0.5 * (-fwhm + disc)
        lam_plus = 0.5 * (fwhm + disc)
        assert math.isclose(lam_plus - lam_minus, fwhm, rel_tol=1e-14)
        assert math.isclose(drude_uv_bump_2175(lam_minus, bump_strength_eb=eb), 0.5 * eb, rel_tol=1e-14)
        assert math.isclose(drude_uv_bump_2175(lam_plus, bump_strength_eb=eb), 0.5 * eb, rel_tol=1e-14)

    def test_decays_away_from_peak_and_handles_extreme_wavelengths(self) -> None:
        peak = drude_uv_bump_2175(2175.0, bump_strength_eb=2.0)
        wing_blue = drude_uv_bump_2175(1500.0, bump_strength_eb=2.0)
        wing_red = drude_uv_bump_2175(5500.0, bump_strength_eb=2.0)
        assert peak > wing_blue > wing_red > 0.0
        assert drude_uv_bump_2175(1e200, bump_strength_eb=2.0) == 0.0


class TestNoll09Attenuation:
    def test_reproduces_calzetti00_exactly_for_zero_delta_and_bump(self) -> None:
        wavelengths = [
            CALZETTI00_LAMBDA_MIN_ANGSTROM,
            1500.0,
            2175.0,
            3500.0,
            4861.33,
            5500.0,
            6299.9,
            6300.0,
            6562.80,
            12500.0,
            CALZETTI00_LAMBDA_MAX_ANGSTROM,
        ]
        for wl in wavelengths:
            k_noll = noll09_attenuation_k_lambda(wl, delta_slope=0.0, bump_strength_eb=0.0)
            k_calz = calzetti00_k_lambda(wl, r_v=CALZETTI00_RV_DEFAULT)
            assert k_noll == k_calz

    def test_slope_pivot_invariance_at_5500_and_steepening(self) -> None:
        k_base_v = noll09_attenuation_k_lambda(5500.0, delta_slope=0.0)
        for delta in (-0.8, -0.3, 0.2, 0.5):
            assert noll09_attenuation_k_lambda(5500.0, delta_slope=delta) == k_base_v

        # Steeper curve (delta < 0) has higher UV k(lambda) and lower NIR k(lambda)
        k_uv_base = noll09_attenuation_k_lambda(1500.0, delta_slope=0.0)
        k_uv_steep = noll09_attenuation_k_lambda(1500.0, delta_slope=-0.4)
        k_uv_shallow = noll09_attenuation_k_lambda(1500.0, delta_slope=0.3)
        assert k_uv_steep > k_uv_base > k_uv_shallow

        k_ir_base = noll09_attenuation_k_lambda(16000.0, delta_slope=0.0)
        k_ir_steep = noll09_attenuation_k_lambda(16000.0, delta_slope=-0.4)
        k_ir_shallow = noll09_attenuation_k_lambda(16000.0, delta_slope=0.3)
        assert k_ir_steep < k_ir_base < k_ir_shallow

    def test_bump_addition_at_2175_angstrom(self) -> None:
        eb = 2.5
        delta = -0.25
        k_no_bump = noll09_attenuation_k_lambda(2175.0, delta_slope=delta, bump_strength_eb=0.0)
        k_with_bump = noll09_attenuation_k_lambda(2175.0, delta_slope=delta, bump_strength_eb=eb)
        expected_diff = eb * (2175.0 / 5500.0) ** delta
        assert math.isclose(k_with_bump - k_no_bump, expected_diff, rel_tol=1e-14)

    def test_wavelength_bounds_enforced(self) -> None:
        with pytest.raises(ValueError, match="outside"):
            noll09_attenuation_k_lambda(1199.9)
        with pytest.raises(ValueError, match="outside"):
            noll09_attenuation_k_lambda(22000.1)

    def test_kriek_conroy13_bump_from_slope(self) -> None:
        assert math.isclose(kriek_conroy13_bump_from_slope(0.0), 0.85, rel_tol=1e-15)
        assert math.isclose(kriek_conroy13_bump_from_slope(-0.5), 1.80, rel_tol=1e-15)
        assert kriek_conroy13_bump_from_slope(0.5) == 0.0

    def test_noll09_model_methods_and_frozen(self) -> None:
        model = Noll09Model(delta_slope=-0.2, bump_strength_eb=1.2)
        k_val = model.k_lambda(2175.0)
        ebv = 0.25
        a_mag = model.attenuation_mag(2175.0, ebv)
        assert math.isclose(a_mag, k_val * ebv, rel_tol=1e-15)
        assert math.isclose(
            model.flux_factor(2175.0, ebv),
            attenuation_mag_to_flux_factor(a_mag),
            rel_tol=1e-15,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            model.delta_slope = 0.1  # type: ignore[misc]


class TestBalmerDecrementAndDifferentialAttenuation:
    def test_exact_zero_at_intrinsic_ratio(self) -> None:
        assert balmer_decrement_ebv(BALMER_INTRINSIC_CASE_B) == 0.0
        assert balmer_decrement_ebv(BALMER_INTRINSIC_CASE_B, clamp_nonnegative=False) == 0.0

    def test_clamping_below_intrinsic_ratio(self) -> None:
        assert balmer_decrement_ebv(2.50, clamp_nonnegative=True) == 0.0
        unclamped = balmer_decrement_ebv(2.50, clamp_nonnegative=False)
        assert unclamped < 0.0
        expected = (2.5 / (CALZETTI00_K_HBETA - CALZETTI00_K_HALPHA)) * math.log10(2.50 / 2.86)
        assert math.isclose(unclamped, expected, rel_tol=1e-15)

    def test_exact_roundtrip_inversion(self) -> None:
        for ebv_true in (0.0, 0.15, 0.45, 1.2):
            ha_hb_obs = BALMER_INTRINSIC_CASE_B * math.pow(
                10.0, 0.4 * (CALZETTI00_K_HBETA - CALZETTI00_K_HALPHA) * ebv_true
            )
            ebv_rec = balmer_decrement_ebv(ha_hb_obs)
            assert math.isclose(ebv_rec, ebv_true, abs_tol=1e-14)

    def test_stellar_from_nebular_ebv(self) -> None:
        assert calzetti00_stellar_from_nebular_ebv(0.0) == 0.0
        assert math.isclose(
            calzetti00_stellar_from_nebular_ebv(0.5),
            0.5 * CALZETTI00_STELLAR_TO_NEBULAR_EBV,
            rel_tol=1e-15,
        )
        assert math.isclose(calzetti00_stellar_from_nebular_ebv(0.5, factor=0.7), 0.35, rel_tol=1e-15)

    def test_balmer_decrement_summary(self) -> None:
        summary = balmer_decrement_summary(4.2)
        assert isinstance(summary, BalmerAttenuationSummary)
        assert summary.ha_hb_obs == 4.2
        assert summary.intrinsic_ha_hb == BALMER_INTRINSIC_CASE_B
        assert math.isclose(summary.ebv_nebular, balmer_decrement_ebv(4.2), rel_tol=1e-15)
        assert math.isclose(
            summary.ebv_stellar,
            CALZETTI00_STELLAR_TO_NEBULAR_EBV * summary.ebv_nebular,
            rel_tol=1e-15,
        )
        assert math.isclose(
            summary.a_hbeta_mag - summary.a_halpha_mag,
            2.5 * math.log10(4.2 / BALMER_INTRINSIC_CASE_B),
            rel_tol=1e-14,
        )
        assert math.isclose(
            summary.a_v_stellar_mag,
            CALZETTI00_STELLAR_TO_NEBULAR_EBV * summary.a_v_nebular_mag,
            rel_tol=1e-15,
        )


class TestMagnitudeFluxAndTauConversions:
    def test_attenuation_mag_and_flux_factor_roundtrip(self) -> None:
        assert attenuation_mag_to_flux_factor(0.0) == 1.0
        zero_mag = flux_factor_to_attenuation_mag(1.0)
        assert zero_mag == 0.0
        assert not math.copysign(1.0, zero_mag) < 0.0  # ensure +0.0, not -0.0

        assert math.isclose(attenuation_mag_to_flux_factor(2.5), 0.1, rel_tol=1e-15)
        assert math.isclose(attenuation_mag_to_flux_factor(5.0), 0.01, rel_tol=1e-15)

        for a_mag in (0.0, 0.01, 0.4, 1.0, 2.5, 7.3, 15.0):
            ratio = attenuation_mag_to_flux_factor(a_mag)
            recovered = flux_factor_to_attenuation_mag(ratio)
            assert math.isclose(recovered, a_mag, abs_tol=1e-13)

    def test_optical_depth_and_magnitude_consistency(self) -> None:
        for tau in (0.0, 0.2, 1.0, 3.5):
            a_mag = optical_depth_to_attenuation_mag(tau)
            assert math.isclose(attenuation_mag_to_optical_depth(a_mag), tau, abs_tol=1e-15)
            assert math.isclose(attenuation_mag_to_flux_factor(a_mag), math.exp(-tau), rel_tol=1e-14)


class TestStrictValidation:
    @pytest.mark.parametrize("bad_val", [True, False, float("nan"), float("inf"), float("-inf")])
    def test_rejects_booleans_and_nonfinite(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            charlot_fall00_optical_depth(bad_val, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            charlot_fall00_optical_depth(5500.0, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            drude_uv_bump_2175(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            drude_uv_bump_2175(2175.0, bump_strength_eb=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            noll09_attenuation_k_lambda(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            balmer_decrement_ebv(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            calzetti00_stellar_from_nebular_ebv(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            attenuation_mag_to_flux_factor(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            flux_factor_to_attenuation_mag(bad_val)  # type: ignore[arg-type]

    def test_physical_domain_errors(self) -> None:
        with pytest.raises(ValueError):
            charlot_fall00_optical_depth(0.0, 1.0)
        with pytest.raises(ValueError):
            charlot_fall00_optical_depth(5500.0, -0.1)
        with pytest.raises(ValueError):
            drude_uv_bump_2175(2175.0, bump_strength_eb=-0.5)
        with pytest.raises(ValueError):
            drude_uv_bump_2175(2175.0, fwhm_angstrom=0.0)
        with pytest.raises(ValueError):
            noll09_attenuation_k_lambda(5500.0, r_v_calzetti=0.0)
        with pytest.raises(ValueError):
            noll09_attenuation_k_lambda(5500.0, bump_strength_eb=-1.0)
        with pytest.raises(ValueError, match="k_hb"):
            balmer_decrement_ebv(3.5, k_ha=4.60, k_hb=4.60)
        with pytest.raises(ValueError, match="k_hb"):
            balmer_decrement_ebv(3.5, k_ha=4.60, k_hb=3.33)
        with pytest.raises(ValueError):
            balmer_decrement_ebv(0.0)
        with pytest.raises(ValueError):
            balmer_decrement_ebv(-3.0)
        with pytest.raises(ValueError):
            balmer_decrement_ebv(3.5, clamp_nonnegative=1)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            calzetti00_stellar_from_nebular_ebv(-0.1)
        with pytest.raises(ValueError):
            calzetti00_stellar_from_nebular_ebv(0.2, factor=0.0)
        with pytest.raises(ValueError):
            attenuation_mag_to_flux_factor(-0.01)
        with pytest.raises(ValueError):
            flux_factor_to_attenuation_mag(0.0)
        with pytest.raises(ValueError):
            flux_factor_to_attenuation_mag(1.01)
        with pytest.raises(ValueError):
            CharlotFall00Model(tau_v=1.0, mu_ism=1.2)
        with pytest.raises(ValueError):
            CharlotFall00Model(tau_v=1.0, mu_ism=-0.1)
        with pytest.raises(ValueError):
            Noll09Model(bump_strength_eb=-0.2)
