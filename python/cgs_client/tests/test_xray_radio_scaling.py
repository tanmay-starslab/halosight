"""Unit tests for pure-Python X-ray/radio galaxy scaling & BH Fundamental Plane."""

from __future__ import annotations

import math
from typing import Any

import pytest

import cgs_client.xray_radio_scaling as xrs
from cgs_client.xray_radio_scaling import (
    BELL03_LC_W_HZ,
    BELL03_LINEAR_COEFF_MSUN_YR_PER_W_HZ,
    BELL03_LOW_L_EXPONENT,
    BELL03_LOW_L_FLOOR,
    BELL03_LOW_L_SLOPE_WEIGHT,
    LEHMER10_ALPHA_ERG_S_PER_MSUN,
    LEHMER10_BETA_ERG_S_PER_SFR,
    MARCONI04_C0,
    MERLONI03_FP_INTERCEPT,
    MERLONI03_FP_XI_M,
    MERLONI03_FP_XI_X,
    MINEO12_HMXB_LX_PER_SFR_ERG_S,
    bell03_radio_1p4ghz_sfr_msun_yr,
    lehmer10_xrb_lx_erg_s,
    marconi04_xray_bolometric_correction,
    merloni03_bh_fundamental_plane_l5ghz_erg_s,
    mineo12_hmxb_lx_erg_s,
)


class _FakeBool_:
    """Mimics ``numpy.bool_`` without requiring NumPy."""

    def __init__(self, val: bool) -> None:
        self._val = val

    def __bool__(self) -> bool:
        return self._val


_FakeBool_.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in xrs.__all__:
        assert hasattr(xrs, name)


def test_mineo12_hmxb_reference_zero_and_additivity() -> None:
    assert mineo12_hmxb_lx_erg_s(0.0) == 0.0
    assert mineo12_hmxb_lx_erg_s(1.0) == pytest.approx(MINEO12_HMXB_LX_PER_SFR_ERG_S, rel=1e-15)
    assert mineo12_hmxb_lx_erg_s(10) == pytest.approx(2.61e40, rel=1e-15)

    # Strict linearity / additivity across composite star-forming populations.
    sfr_a, sfr_b = 1.75, 4.35
    assert mineo12_hmxb_lx_erg_s(sfr_a + sfr_b) == pytest.approx(
        mineo12_hmxb_lx_erg_s(sfr_a) + mineo12_hmxb_lx_erg_s(sfr_b),
        rel=1e-15,
    )
    assert mineo12_hmxb_lx_erg_s(3.0 * sfr_a) == pytest.approx(
        3.0 * mineo12_hmxb_lx_erg_s(sfr_a),
        rel=1e-15,
    )


def test_lehmer10_xrb_lmxb_hmxb_and_additivity() -> None:
    assert lehmer10_xrb_lx_erg_s(0.0, 0.0) == 0.0

    # Pure LMXB (quiescent elliptical, SFR = 0).
    assert lehmer10_xrb_lx_erg_s(1.0e11, 0.0) == pytest.approx(
        LEHMER10_ALPHA_ERG_S_PER_MSUN * 1.0e11,
        rel=1e-15,
    )
    # Pure HMXB (starburst, M_* = 0).
    assert lehmer10_xrb_lx_erg_s(0.0, 5.0) == pytest.approx(
        LEHMER10_BETA_ERG_S_PER_SFR * 5.0,
        rel=1e-15,
    )

    # Milky Way-like galaxy (M_* = 5e10 M_sun, SFR = 2 M_sun/yr).
    expected_mw = 9.05e28 * 5.0e10 + 1.62e39 * 2.0
    assert lehmer10_xrb_lx_erg_s(5.0e10, 2.0) == pytest.approx(expected_mw, rel=1e-15)

    # Full bilinear additivity: L_X(M1 + M2, SFR1 + SFR2) == L_X(M1, SFR1) + L_X(M2, SFR2).
    m1, s1 = 2.5e10, 0.8
    m2, s2 = 7.5e10, 3.2
    assert lehmer10_xrb_lx_erg_s(m1 + m2, s1 + s2) == pytest.approx(
        lehmer10_xrb_lx_erg_s(m1, s1) + lehmer10_xrb_lx_erg_s(m2, s2),
        rel=1e-15,
    )


def test_bell03_radio_1p4ghz_regimes_and_continuity_at_lc() -> None:
    # Zero radio luminosity -> zero SFR (no division by zero in low-L branch).
    assert bell03_radio_1p4ghz_sfr_msun_yr(0.0) == 0.0

    # Linear high-luminosity regime (L > L_c).
    l_high = 1.0e23
    assert bell03_radio_1p4ghz_sfr_msun_yr(l_high) == pytest.approx(
        BELL03_LINEAR_COEFF_MSUN_YR_PER_W_HZ * l_high,
        rel=1e-15,
    )

    # Low-luminosity non-linear regime (L < L_c): denominator < 1 boosts SFR above linear extrapolation.
    l_low = 1.0e20
    expected_low = (BELL03_LINEAR_COEFF_MSUN_YR_PER_W_HZ * l_low) / (
        BELL03_LOW_L_FLOOR
        + BELL03_LOW_L_SLOPE_WEIGHT * math.pow(l_low / BELL03_LC_W_HZ, BELL03_LOW_L_EXPONENT)
    )
    sfr_low = bell03_radio_1p4ghz_sfr_msun_yr(l_low)
    assert sfr_low == pytest.approx(expected_low, rel=1e-15)
    assert sfr_low > BELL03_LINEAR_COEFF_MSUN_YR_PER_W_HZ * l_low

    # Exact continuity across L_c = 6.4e21 W Hz^-1.
    sfr_at_lc = bell03_radio_1p4ghz_sfr_msun_yr(BELL03_LC_W_HZ)
    expected_at_lc = BELL03_LINEAR_COEFF_MSUN_YR_PER_W_HZ * BELL03_LC_W_HZ
    assert sfr_at_lc == pytest.approx(expected_at_lc, rel=1e-15)

    eps = 1.0e-12
    sfr_below_lc = bell03_radio_1p4ghz_sfr_msun_yr(BELL03_LC_W_HZ * (1.0 - eps))
    sfr_above_lc = bell03_radio_1p4ghz_sfr_msun_yr(BELL03_LC_W_HZ * (1.0 + eps))
    assert sfr_below_lc == pytest.approx(sfr_at_lc, rel=1e-11)
    assert sfr_above_lc == pytest.approx(sfr_at_lc, rel=1e-11)
    assert sfr_below_lc < sfr_at_lc < sfr_above_lc

    # Strict monotonicity across 6 decades spanning L_c.
    grid = (1.0e18, 1.0e19, 1.0e20, 1.0e21, BELL03_LC_W_HZ, 1.0e22, 1.0e23, 1.0e24)
    sfrs = [bell03_radio_1p4ghz_sfr_msun_yr(lum) for lum in grid]
    assert all(a < b for a, b in zip(sfrs, sfrs[1:]))


def test_merloni03_fundamental_plane_reference_and_power_law_exponents() -> None:
    # Reference SMBH: L_X = 1e42 erg/s, M_BH = 1e8 M_sun.
    lx_ref = 1.0e42
    mbh_ref = 1.0e8
    expected_log10_lr = (
        MERLONI03_FP_XI_X * 42.0 + MERLONI03_FP_XI_M * 8.0 + MERLONI03_FP_INTERCEPT
    )
    lr_ref = merloni03_bh_fundamental_plane_l5ghz_erg_s(lx_ref, mbh_ref)
    assert lr_ref == pytest.approx(math.pow(10.0, expected_log10_lr), rel=1e-14)
    assert math.log10(lr_ref) == pytest.approx(38.77, rel=1e-14)

    # Reference stellar-mass BH: L_X = 1e36 erg/s, M_BH = 10 M_sun.
    lr_xrb = merloni03_bh_fundamental_plane_l5ghz_erg_s(1.0e36, 10.0)
    assert math.log10(lr_xrb) == pytest.approx(0.60 * 36.0 + 0.78 * 1.0 + 7.33, rel=1e-14)

    # Verify exact power-law exponents xi_X = 0.60 and xi_M = 0.78.
    factor_x = 10.0
    lr_scaled_x = merloni03_bh_fundamental_plane_l5ghz_erg_s(lx_ref * factor_x, mbh_ref)
    measured_xi_x = math.log10(lr_scaled_x / lr_ref) / math.log10(factor_x)
    assert measured_xi_x == pytest.approx(0.60, rel=1e-14)

    factor_m = 100.0
    lr_scaled_m = merloni03_bh_fundamental_plane_l5ghz_erg_s(lx_ref, mbh_ref * factor_m)
    measured_xi_m = math.log10(lr_scaled_m / lr_ref) / math.log10(factor_m)
    assert measured_xi_m == pytest.approx(0.78, rel=1e-14)

    # Combined scaling check.
    lr_both = merloni03_bh_fundamental_plane_l5ghz_erg_s(lx_ref * 7.5, mbh_ref * 3.2)
    assert lr_both / lr_ref == pytest.approx(
        math.pow(7.5, 0.60) * math.pow(3.2, 0.78),
        rel=1e-13,
    )


def test_marconi04_xray_bolometric_correction_exact_pivot_and_trend() -> None:
    # Exact value at pivot L_bol = 1e12 L_sun (L_script = 0): 10**1.54 ~ 34.673685.
    k_pivot = marconi04_xray_bolometric_correction(1.0e12)
    assert k_pivot == pytest.approx(math.pow(10.0, MARCONI04_C0), rel=1e-15)
    assert k_pivot == pytest.approx(34.673685045253166, rel=1e-12)
    assert k_pivot > 1.0

    # Check literature AGN luminosity range 1e8 - 1e14 L_sun: k_X > 1 and increasing.
    benchmarks = (
        (1.0e8, 1.54 + 0.24 * (-4.0) + 0.012 * 16.0 - 0.0015 * (-64.0)),
        (1.0e10, 1.54 + 0.24 * (-2.0) + 0.012 * 4.0 - 0.0015 * (-8.0)),
        (1.0e12, 1.54),
        (1.0e14, 1.54 + 0.24 * 2.0 + 0.012 * 4.0 - 0.0015 * 8.0),
    )
    prev = 0.0
    for l_bol, expected_log10_k in benchmarks:
        k_val = marconi04_xray_bolometric_correction(l_bol)
        assert k_val == pytest.approx(math.pow(10.0, expected_log10_k), rel=1e-14)
        assert k_val > 1.0
        assert k_val > prev
        prev = k_val


@pytest.mark.parametrize(
    "bad_value",
    [
        True,
        False,
        _FakeBool_(True),
        math.nan,
        math.inf,
        -math.inf,
        "1.0",
        None,
        1.0 + 0.0j,
    ],
)
def test_strict_type_bool_and_non_finite_guards(bad_value: Any) -> None:
    with pytest.raises(ValueError):
        mineo12_hmxb_lx_erg_s(bad_value)
    with pytest.raises(ValueError):
        lehmer10_xrb_lx_erg_s(bad_value, 1.0)
    with pytest.raises(ValueError):
        lehmer10_xrb_lx_erg_s(1.0e10, bad_value)
    with pytest.raises(ValueError):
        bell03_radio_1p4ghz_sfr_msun_yr(bad_value)
    with pytest.raises(ValueError):
        merloni03_bh_fundamental_plane_l5ghz_erg_s(bad_value, 1.0e8)
    with pytest.raises(ValueError):
        merloni03_bh_fundamental_plane_l5ghz_erg_s(1.0e42, bad_value)
    with pytest.raises(ValueError):
        marconi04_xray_bolometric_correction(bad_value)


def test_sign_domain_and_overflow_guards() -> None:
    # Negative values rejected everywhere.
    with pytest.raises(ValueError, match="non-negative"):
        mineo12_hmxb_lx_erg_s(-1.0e-3)
    with pytest.raises(ValueError, match="non-negative"):
        lehmer10_xrb_lx_erg_s(-1.0, 1.0)
    with pytest.raises(ValueError, match="non-negative"):
        lehmer10_xrb_lx_erg_s(1.0e10, -0.1)
    with pytest.raises(ValueError, match="non-negative"):
        bell03_radio_1p4ghz_sfr_msun_yr(-1.0)

    # Zero and negative values rejected for strictly positive log-domain functions.
    for bad in (0.0, -1.0, -1.0e40):
        with pytest.raises(ValueError, match="strictly positive"):
            merloni03_bh_fundamental_plane_l5ghz_erg_s(bad, 1.0e8)
        with pytest.raises(ValueError, match="strictly positive"):
            merloni03_bh_fundamental_plane_l5ghz_erg_s(1.0e42, bad)
        with pytest.raises(ValueError, match="strictly positive"):
            marconi04_xray_bolometric_correction(bad)

    # Overflow guards raise ValueError rather than OverflowError or inf.
    with pytest.raises(ValueError):
        mineo12_hmxb_lx_erg_s(1.0e300)
    with pytest.raises(ValueError):
        lehmer10_xrb_lx_erg_s(1.0e300, 0.0)
    with pytest.raises(ValueError):
        merloni03_bh_fundamental_plane_l5ghz_erg_s(1.0e300, 1.0e300)
    with pytest.raises(ValueError):
        marconi04_xray_bolometric_correction(1.0e-300)
