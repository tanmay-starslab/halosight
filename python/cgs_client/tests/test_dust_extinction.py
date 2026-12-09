"""Unit tests for pure-Python dust extinction & Balmer decrement utilities."""

from __future__ import annotations

import math

import pytest

from cgs_client.dust_extinction import (
    BALMER_INTRINSIC_CASE_B,
    CALZETTI00_LAMBDA_MAX_A,
    CALZETTI00_LAMBDA_MIN_A,
    CALZETTI00_RV_DEFAULT,
    CCM89_LAMBDA_MAX_A,
    CCM89_LAMBDA_MIN_A,
    CCM89_RV_DEFAULT,
    HALPHA_AIR_A,
    HBETA_AIR_A,
    NH_PER_AV_GALACTIC_CM2_MAG,
    attenuate_flux,
    calzetti00_k_lambda,
    ccm89_a_lambda_over_a_v,
    deredden_flux,
    ebv_from_balmer_decrement,
    nh_from_av_bohlin78,
)


def test_ccm89_v_band_and_four_regimes() -> None:
    # Exact V-band normalization: A(5500 A) / A(V) ~ 1.0, exact 1.0 at x = 1.82 um^-1.
    assert ccm89_a_lambda_over_a_v(5500.0) == pytest.approx(1.0, abs=2.0e-3)
    assert ccm89_a_lambda_over_a_v(10_000.0 / 1.82) == pytest.approx(1.0, rel=1e-15)

    # Infrared (K-band 2.2 um ~ 0.114, J-band 1.25 um ~ 0.282 for R_V = 3.1).
    a_k = ccm89_a_lambda_over_a_v(22_000.0)
    a_j = ccm89_a_lambda_over_a_v(12_500.0)
    assert 0.10 < a_k < 0.13
    assert 0.26 < a_j < 0.30
    assert a_k < a_j < 1.0

    # Optical: B-band (4400 A) > V-band (5500 A) > H-alpha (6562.8 A).
    a_b = ccm89_a_lambda_over_a_v(4400.0)
    a_ha = ccm89_a_lambda_over_a_v(HALPHA_AIR_A)
    assert a_b == pytest.approx(1.324, abs=0.02)
    assert a_ha == pytest.approx(0.818, abs=0.01)
    assert a_ha < 1.0 < a_b

    # UV and FUV regimes are strongly rising toward shorter wavelengths.
    a_1500 = ccm89_a_lambda_over_a_v(1500.0)
    a_1100 = ccm89_a_lambda_over_a_v(1100.0)
    a_1000 = ccm89_a_lambda_over_a_v(1000.0)
    assert 2.5 < a_1500 < 2.8
    assert a_1500 < a_1100 < a_1000

    # Exact endpoints of the CCM89 validity domain must evaluate cleanly.
    assert math.isfinite(ccm89_a_lambda_over_a_v(CCM89_LAMBDA_MIN_A))
    assert math.isfinite(ccm89_a_lambda_over_a_v(33_333.0))
    assert math.isfinite(ccm89_a_lambda_over_a_v(CCM89_LAMBDA_MAX_A))


def test_ccm89_2175_uv_bump_and_rv_dependence() -> None:
    # Prominent 2175 A carbonaceous UV bump peaks above flanking UV continuum.
    a_1900 = ccm89_a_lambda_over_a_v(1900.0)
    a_2175 = ccm89_a_lambda_over_a_v(2175.0)
    a_2500 = ccm89_a_lambda_over_a_v(2500.0)
    assert a_2175 > a_1900
    assert a_2175 > a_2500
    assert a_2175 == pytest.approx(3.17, abs=0.10)

    # Dense-cloud sightlines (larger R_V) have flatter UV extinction curves.
    a_uv_diffuse = ccm89_a_lambda_over_a_v(1500.0, r_v=3.1)
    a_uv_dense = ccm89_a_lambda_over_a_v(1500.0, r_v=5.0)
    assert a_uv_dense < a_uv_diffuse


def test_calzetti00_benchmarks_monotonicity_and_rv_shift() -> None:
    # At V-band (5500 A), k'(5500 A) ~ R_V' = 4.05.
    k_v = calzetti00_k_lambda(5500.0)
    assert k_v == pytest.approx(CALZETTI00_RV_DEFAULT, abs=5.0e-3)

    # Literature UV/optical/NIR values for R_V' = 4.05.
    k_1500 = calzetti00_k_lambda(1500.0)
    k_hb = calzetti00_k_lambda(HBETA_AIR_A)
    k_ha = calzetti00_k_lambda(HALPHA_AIR_A)
    k_22000 = calzetti00_k_lambda(22_000.0)
    assert k_1500 == pytest.approx(10.33, abs=0.05)
    assert k_hb == pytest.approx(4.598, abs=0.02)
    assert k_ha == pytest.approx(3.326, abs=0.02)
    assert k_22000 == pytest.approx(0.37, abs=0.05)

    # Strictly decreasing across wavelength (no 2175 A bump in Calzetti+ 2000).
    grid_a = (1200.0, 1500.0, 1900.0, 2175.0, 2500.0, 3500.0, 4861.33, 6299.0, 6300.0, 10_000.0, 22_000.0)
    vals = [calzetti00_k_lambda(wl) for wl in grid_a]
    for earlier, later in zip(vals, vals[1:]):
        if earlier == calzetti00_k_lambda(6299.0) and later == calzetti00_k_lambda(6300.0):
            # Known ~0.025 step at the 0.63 um piecewise join in Calzetti+ 2000 Eq. 4.
            assert abs(later - earlier) < 0.03
        else:
            assert later < earlier

    # Custom R_V' shifts k'(lambda) additively by exact Delta R_V'.
    delta_rv = 0.75
    assert calzetti00_k_lambda(4000.0, r_v=CALZETTI00_RV_DEFAULT + delta_rv) == pytest.approx(
        calzetti00_k_lambda(4000.0) + delta_rv,
        rel=1e-15,
    )

    # Exact endpoints evaluate cleanly.
    assert math.isfinite(calzetti00_k_lambda(CALZETTI00_LAMBDA_MIN_A))
    assert math.isfinite(calzetti00_k_lambda(CALZETTI00_LAMBDA_MAX_A))


def test_attenuate_and_deredden_flux_exact_round_trips() -> None:
    # Exact magnitude-to-flux scaling identities.
    assert attenuate_flux(10.0, 0.0) == 10.0
    assert deredden_flux(10.0, 0.0) == 10.0
    assert attenuate_flux(100.0, 2.5) == pytest.approx(10.0, rel=1e-15)
    assert deredden_flux(10.0, 2.5) == pytest.approx(100.0, rel=1e-15)
    assert attenuate_flux(1.0, 5.0) == pytest.approx(0.01, rel=1e-15)
    assert deredden_flux(0.01, 5.0) == pytest.approx(1.0, rel=1e-15)

    # Exact round-trips across positive, zero, and negative continuum-subtracted fluxes.
    for flux in (0.0, 1.0e-17, 3.14159265, 1.0e6, -2.5e-16):
        for a_mag in (0.0, 0.05, 0.8, 2.5, 12.0):
            reddened = attenuate_flux(flux, a_mag)
            recovered = deredden_flux(reddened, a_mag)
            assert recovered == pytest.approx(flux, rel=1e-14, abs=1e-30)
            re_attenuated = attenuate_flux(deredden_flux(flux, a_mag), a_mag)
            assert re_attenuated == pytest.approx(flux, rel=1e-14, abs=1e-30)


@pytest.mark.parametrize("curve,r_v", [("ccm89", 3.1), ("ccm89", 4.05), ("calzetti00", 4.05), ("calzetti00", 3.1)])
def test_ebv_from_balmer_decrement_synthetic_recovery(curve: str, r_v: float) -> None:
    f_hb_int = 1.0e-15
    f_ha_int = BALMER_INTRINSIC_CASE_B * f_hb_int

    for ebv_true in (0.0, 0.05, 0.25, 0.75, 1.8):
        if curve == "ccm89":
            a_v = r_v * ebv_true
            a_ha = a_v * ccm89_a_lambda_over_a_v(HALPHA_AIR_A, r_v=r_v)
            a_hb = a_v * ccm89_a_lambda_over_a_v(HBETA_AIR_A, r_v=r_v)
        else:
            a_ha = ebv_true * calzetti00_k_lambda(HALPHA_AIR_A, r_v=r_v)
            a_hb = ebv_true * calzetti00_k_lambda(HBETA_AIR_A, r_v=r_v)

        ratio_obs = attenuate_flux(f_ha_int, a_ha) / attenuate_flux(f_hb_int, a_hb)
        ebv_est = ebv_from_balmer_decrement(ratio_obs, curve=curve, r_v=r_v)
        assert ebv_est == pytest.approx(ebv_true, rel=1e-13, abs=1e-15)


def test_ebv_from_balmer_decrement_clamping_and_options() -> None:
    # Ratio <= intrinsic clamps cleanly to exact +0.0 by default.
    eq_val = ebv_from_balmer_decrement(BALMER_INTRINSIC_CASE_B)
    low_val = ebv_from_balmer_decrement(2.2)
    assert eq_val == 0.0 and not math.copysign(1.0, eq_val) < 0.0
    assert low_val == 0.0 and not math.copysign(1.0, low_val) < 0.0

    # allow_negative=True returns signed negative E(B-V) for sub-intrinsic ratios.
    neg_val = ebv_from_balmer_decrement(2.2, allow_negative=True)
    assert neg_val < 0.0
    assert ebv_from_balmer_decrement(BALMER_INTRINSIC_CASE_B, allow_negative=True) == 0.0

    # Curve names are case- and whitespace-insensitive.
    assert ebv_from_balmer_decrement(4.0, curve=" CCM89 ") == pytest.approx(
        ebv_from_balmer_decrement(4.0, curve="ccm89"),
        rel=1e-15,
    )
    assert ebv_from_balmer_decrement(4.0, curve="Calzetti00") == pytest.approx(
        ebv_from_balmer_decrement(4.0, curve="calzetti00"),
        rel=1e-15,
    )

    # Calzetti delta-k is algebraically independent of R_V'.
    assert ebv_from_balmer_decrement(4.0, curve="calzetti00", r_v=3.1) == pytest.approx(
        ebv_from_balmer_decrement(4.0, curve="calzetti00", r_v=4.05),
        rel=1e-14,
    )

    # Custom intrinsic ratio (e.g., AGN NLR = 3.1).
    assert ebv_from_balmer_decrement(3.1, intrinsic_ratio=3.1) == 0.0
    assert ebv_from_balmer_decrement(4.5, intrinsic_ratio=3.1) < ebv_from_balmer_decrement(4.5, intrinsic_ratio=2.86)


def test_nh_from_av_bohlin78_scaling() -> None:
    assert nh_from_av_bohlin78(0.0) == 0.0
    assert nh_from_av_bohlin78(1.0) == pytest.approx(NH_PER_AV_GALACTIC_CM2_MAG, rel=1e-15)
    assert nh_from_av_bohlin78(2.5) == pytest.approx(2.5 * NH_PER_AV_GALACTIC_CM2_MAG, rel=1e-15)
    # Low-metallicity CGM/dwarf gas requires 10x higher N_H per unit A_V at 0.1 Z_sun.
    assert nh_from_av_bohlin78(1.0, metallicity_zsun=0.1) == pytest.approx(
        10.0 * NH_PER_AV_GALACTIC_CM2_MAG,
        rel=1e-15,
    )


def test_wavelength_out_of_range_raises_value_error() -> None:
    for bad_ccm in (999.9, 500.0, 33_334.0, 50_000.0):
        with pytest.raises(ValueError, match="CCM89"):
            ccm89_a_lambda_over_a_v(bad_ccm)

    for bad_cal in (1199.9, 900.0, 22_000.1, 30_000.0):
        with pytest.raises(ValueError, match="Calzetti"):
            calzetti00_k_lambda(bad_cal)


def test_strict_boolean_nonfinite_sign_and_type_guards() -> None:
    bad_reals: tuple[object, ...] = (True, False, float("nan"), float("inf"), float("-inf"), "5500", None)

    for bad in bad_reals:
        with pytest.raises(ValueError):
            ccm89_a_lambda_over_a_v(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ccm89_a_lambda_over_a_v(5500.0, r_v=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            calzetti00_k_lambda(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            calzetti00_k_lambda(5500.0, r_v=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            attenuate_flux(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            attenuate_flux(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            deredden_flux(bad, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            deredden_flux(1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ebv_from_balmer_decrement(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ebv_from_balmer_decrement(3.5, intrinsic_ratio=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ebv_from_balmer_decrement(3.5, r_v=bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nh_from_av_bohlin78(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            nh_from_av_bohlin78(1.0, metallicity_zsun=bad)  # type: ignore[arg-type]

    # Sign guards.
    with pytest.raises(ValueError):
        ccm89_a_lambda_over_a_v(0.0)
    with pytest.raises(ValueError):
        ccm89_a_lambda_over_a_v(-5500.0)
    with pytest.raises(ValueError):
        ccm89_a_lambda_over_a_v(5500.0, r_v=0.0)
    with pytest.raises(ValueError):
        ccm89_a_lambda_over_a_v(5500.0, r_v=-3.1)
    with pytest.raises(ValueError):
        calzetti00_k_lambda(0.0)
    with pytest.raises(ValueError):
        calzetti00_k_lambda(5500.0, r_v=0.0)
    with pytest.raises(ValueError):
        attenuate_flux(1.0, -0.1)
    with pytest.raises(ValueError):
        deredden_flux(1.0, -0.1)
    with pytest.raises(ValueError):
        deredden_flux(1.0, 1000.0)
    with pytest.raises(ValueError):
        ebv_from_balmer_decrement(0.0)
    with pytest.raises(ValueError):
        ebv_from_balmer_decrement(-3.0)
    with pytest.raises(ValueError):
        ebv_from_balmer_decrement(3.5, intrinsic_ratio=0.0)
    with pytest.raises(ValueError):
        ebv_from_balmer_decrement(3.5, r_v=0.0)
    with pytest.raises(ValueError):
        ebv_from_balmer_decrement(3.5, curve="smc")
    with pytest.raises(ValueError):
        ebv_from_balmer_decrement(3.5, curve=123)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        ebv_from_balmer_decrement(3.5, allow_negative=1)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nh_from_av_bohlin78(-0.5)
    with pytest.raises(ValueError):
        nh_from_av_bohlin78(1.0, metallicity_zsun=0.0)
    with pytest.raises(ValueError):
        nh_from_av_bohlin78(1.0, metallicity_zsun=-0.2)
    assert CCM89_RV_DEFAULT == 3.1
