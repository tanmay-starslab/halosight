"""Unit tests for cgs_client.galaxy_cosmic_starlight."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

import cgs_client.galaxy_cosmic_starlight as gcs
from cgs_client.galaxy_cosmic_starlight import (
    BELL03_CHABRIER_IMF_OFFSET_DEX,
    BELL03_GR_COEFFICIENTS,
    DEFAULT_SOLAR_R_AB_MAG,
    SOLAR_AB_ABS_MAG,
    TAYLOR11_COLOR_SLOPE,
    TAYLOR11_MAG_SLOPE,
    TAYLOR11_ZERO_POINT,
    ZIBETTI09_GI_COEFFICIENTS,
    ColorMLRelation,
    StellarMassEstimate,
    abs_mag_from_luminosity_solar,
    bell03_ml_ratio_from_gr,
    evaluate_bell03_stellar_mass,
    evaluate_taylor11_stellar_mass,
    evaluate_zibetti09_stellar_mass,
    get_bell03_relation,
    get_zibetti09_relation,
    luminosity_solar_from_abs_mag,
    solar_ab_abs_mag,
    stellar_mass_from_mag_and_ml_msun,
    taylor11_gama_stellar_mass_msun,
    zibetti09_ml_ratio_from_gi,
)


# ---------------------------------------------------------------------------
# Solar AB absolute magnitudes (Willmer 2018, Table 3)
# ---------------------------------------------------------------------------


def test_solar_ab_abs_mag_table_values_and_immutability() -> None:
    expected = {
        "u": 6.39,
        "g": 5.11,
        "r": 4.65,
        "i": 4.53,
        "z": 4.50,
        "J": 4.54,
        "H": 4.66,
        "K": 5.14,
    }
    assert dict(SOLAR_AB_ABS_MAG) == expected
    assert DEFAULT_SOLAR_R_AB_MAG == 4.65
    for band, mag in expected.items():
        assert solar_ab_abs_mag(band) == mag  # type: ignore[arg-type]

    # MappingProxyType must be immutable
    with pytest.raises(TypeError):
        SOLAR_AB_ABS_MAG["r"] = 4.60  # type: ignore[index]


@pytest.mark.parametrize("bad_band", ["V", "B", "Ks", "", "R"])
def test_solar_ab_abs_mag_rejects_unknown_band(bad_band: str) -> None:
    with pytest.raises(ValueError, match="band must be one of"):
        solar_ab_abs_mag(bad_band)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_band", [None, 1, True, 4.65])
def test_solar_ab_abs_mag_rejects_non_str(bad_band: Any) -> None:
    with pytest.raises(TypeError, match="band must be a str"):
        solar_ab_abs_mag(bad_band)


# ---------------------------------------------------------------------------
# Luminosity <-> absolute magnitude conversions
# ---------------------------------------------------------------------------


def test_luminosity_solar_identity_and_pogson_steps() -> None:
    assert luminosity_solar_from_abs_mag(4.65) == pytest.approx(1.0, rel=1e-12)
    assert luminosity_solar_from_abs_mag(4.65 - 2.5) == pytest.approx(10.0, rel=1e-12)
    assert luminosity_solar_from_abs_mag(4.65 - 5.0) == pytest.approx(100.0, rel=1e-12)
    assert luminosity_solar_from_abs_mag(4.65 + 2.5) == pytest.approx(0.1, rel=1e-12)

    # Custom solar magnitude (e.g., i-band)
    m_sun_i = SOLAR_AB_ABS_MAG["i"]
    assert luminosity_solar_from_abs_mag(m_sun_i, m_sun_band=m_sun_i) == pytest.approx(
        1.0, rel=1e-12
    )


@pytest.mark.parametrize("abs_mag", [-26.0, -21.5, -15.0, 0.0, 4.65, 12.3])
@pytest.mark.parametrize("band", ["u", "g", "r", "i", "z", "J", "H", "K"])
def test_luminosity_abs_mag_exact_round_trip(abs_mag: float, band: str) -> None:
    m_sun = SOLAR_AB_ABS_MAG[band]  # type: ignore[index]
    lum = luminosity_solar_from_abs_mag(abs_mag, m_sun_band=m_sun)
    assert lum > 0.0
    recovered = abs_mag_from_luminosity_solar(lum, m_sun_band=m_sun)
    assert recovered == pytest.approx(abs_mag, abs=1e-12)


def test_luminosity_monotonic_brighter_is_more_luminous() -> None:
    mags = [-23.0, -21.0, -19.0, -17.0, 4.65]
    lums = [luminosity_solar_from_abs_mag(m) for m in mags]
    assert all(a > b for a, b in zip(lums, lums[1:]))


@pytest.mark.parametrize("bad_val", [math.nan, math.inf, -math.inf])
def test_luminosity_and_abs_mag_reject_non_finite(bad_val: float) -> None:
    with pytest.raises(ValueError, match="must be finite"):
        luminosity_solar_from_abs_mag(bad_val)
    with pytest.raises(ValueError, match="must be finite"):
        luminosity_solar_from_abs_mag(-20.0, m_sun_band=bad_val)
    with pytest.raises(ValueError, match="must be finite"):
        abs_mag_from_luminosity_solar(bad_val)
    with pytest.raises(ValueError, match="must be finite"):
        abs_mag_from_luminosity_solar(1e10, m_sun_band=bad_val)


@pytest.mark.parametrize("bad_val", [True, False, "10.0", None])
def test_luminosity_and_abs_mag_reject_booleans_and_non_numbers(bad_val: Any) -> None:
    with pytest.raises(TypeError, match="must be a real number"):
        luminosity_solar_from_abs_mag(bad_val)
    with pytest.raises(TypeError, match="must be a real number"):
        luminosity_solar_from_abs_mag(-20.0, m_sun_band=bad_val)
    with pytest.raises(TypeError, match="must be a real number"):
        abs_mag_from_luminosity_solar(bad_val)
    with pytest.raises(TypeError, match="must be a real number"):
        abs_mag_from_luminosity_solar(1e10, m_sun_band=bad_val)


@pytest.mark.parametrize("bad_lum", [0.0, -1e-10, -10.0])
def test_abs_mag_rejects_non_positive_luminosity(bad_lum: float) -> None:
    with pytest.raises(ValueError, match="luminosity_lsun must be > 0"):
        abs_mag_from_luminosity_solar(bad_lum)


def test_luminosity_overflow_and_underflow_raise_value_error() -> None:
    with pytest.raises(ValueError, match="overflowed"):
        luminosity_solar_from_abs_mag(-1000.0)
    with pytest.raises(ValueError, match="underflowed"):
        luminosity_solar_from_abs_mag(1000.0)


# ---------------------------------------------------------------------------
# Bell et al. (2003) Table 7 (g - r) M/L relation
# ---------------------------------------------------------------------------


def test_bell03_coefficients_and_exact_values() -> None:
    expected_coeffs = {
        "g": (-0.499, 1.519),
        "r": (-0.306, 1.097),
        "i": (-0.222, 0.864),
        "z": (-0.223, 0.689),
    }
    assert dict(BELL03_GR_COEFFICIENTS) == expected_coeffs
    assert BELL03_CHABRIER_IMF_OFFSET_DEX == -0.10

    with pytest.raises(TypeError):
        BELL03_GR_COEFFICIENTS["r"] = (0.0, 1.0)  # type: ignore[index]

    g_r = 0.75
    for band, (a_b, b_b) in expected_coeffs.items():
        expected_chabrier = 10.0 ** (a_b + b_b * g_r - 0.10)
        expected_diet_salp = 10.0 ** (a_b + b_b * g_r)
        ml_chab = bell03_ml_ratio_from_gr(g_r, band=band)  # type: ignore[arg-type]
        ml_diet = bell03_ml_ratio_from_gr(
            g_r, band=band, imf_offset_dex=0.0  # type: ignore[arg-type]
        )
        assert ml_chab == pytest.approx(expected_chabrier, rel=1e-12)
        assert ml_diet == pytest.approx(expected_diet_salp, rel=1e-12)
        assert ml_chab / ml_diet == pytest.approx(10.0**-0.10, rel=1e-12)


def test_bell03_monotonic_with_color_and_band_slope_ordering() -> None:
    # Bluer bands have steeper (g - r) color sensitivity
    slopes = [BELL03_GR_COEFFICIENTS[b][1] for b in ("g", "r", "i", "z")]  # type: ignore[index]
    assert slopes[0] > slopes[1] > slopes[2] > slopes[3] > 0.0

    for band in ("g", "r", "i", "z"):
        ml_blue = bell03_ml_ratio_from_gr(0.3, band=band)  # type: ignore[arg-type]
        ml_green = bell03_ml_ratio_from_gr(0.6, band=band)  # type: ignore[arg-type]
        ml_red = bell03_ml_ratio_from_gr(0.9, band=band)  # type: ignore[arg-type]
        assert ml_blue < ml_green < ml_red


def test_bell03_relation_metadata_and_validation() -> None:
    rel = get_bell03_relation("r")
    assert isinstance(rel, ColorMLRelation)
    assert rel.band == "r"
    assert rel.color_name == "g - r"
    assert rel.intercept == -0.306
    assert rel.slope == 1.097
    assert rel.imf_offset_dex == -0.10
    assert "Bell et al. (2003" in rel.reference

    with pytest.raises(FrozenInstanceError):
        rel.slope = 2.0  # type: ignore[misc]

    with pytest.raises(ValueError, match="band must be one of"):
        bell03_ml_ratio_from_gr(0.5, band="u")  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="band must be a str"):
        bell03_ml_ratio_from_gr(0.5, band=123)  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="must be a real number"):
        bell03_ml_ratio_from_gr(True)  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="must be a real number"):
        bell03_ml_ratio_from_gr(0.5, imf_offset_dex=False)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="must be finite"):
        bell03_ml_ratio_from_gr(math.nan)


# ---------------------------------------------------------------------------
# Zibetti, Charlot & Rix (2009) Table B1 (g - i) M/L relation
# ---------------------------------------------------------------------------


def test_zibetti09_coefficients_and_exact_values() -> None:
    expected_coeffs = {
        "i": (-0.963, 1.032),
        "r": (-1.077, 1.157),
        "H": (-1.135, 0.567),
    }
    assert dict(ZIBETTI09_GI_COEFFICIENTS) == expected_coeffs

    with pytest.raises(TypeError):
        ZIBETTI09_GI_COEFFICIENTS["i"] = (0.0, 1.0)  # type: ignore[index]

    g_i = 1.05
    for band, (a_b, b_b) in expected_coeffs.items():
        expected = 10.0 ** (a_b + b_b * g_i)
        ml = zibetti09_ml_ratio_from_gi(g_i, band=band)  # type: ignore[arg-type]
        assert ml == pytest.approx(expected, rel=1e-12)


def test_zibetti09_monotonic_and_nir_shallower_slope() -> None:
    # Near-IR H-band has weaker color dependence than optical r/i bands
    assert (
        ZIBETTI09_GI_COEFFICIENTS["H"][1]
        < ZIBETTI09_GI_COEFFICIENTS["i"][1]
        < ZIBETTI09_GI_COEFFICIENTS["r"][1]
    )

    for band in ("i", "r", "H"):
        ml_blue = zibetti09_ml_ratio_from_gi(0.4, band=band)  # type: ignore[arg-type]
        ml_red = zibetti09_ml_ratio_from_gi(1.2, band=band)  # type: ignore[arg-type]
        assert ml_blue < ml_red


def test_zibetti09_relation_metadata_and_validation() -> None:
    rel = get_zibetti09_relation("H")
    assert isinstance(rel, ColorMLRelation)
    assert rel.band == "H"
    assert rel.color_name == "g - i"
    assert rel.intercept == -1.135
    assert rel.slope == 0.567
    assert rel.imf_offset_dex == 0.0
    assert "Zibetti, Charlot & Rix (2009" in rel.reference

    with pytest.raises(ValueError, match="band must be one of"):
        zibetti09_ml_ratio_from_gi(1.0, band="g")  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="band must be a str"):
        zibetti09_ml_ratio_from_gi(1.0, band=None)  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="must be a real number"):
        zibetti09_ml_ratio_from_gi(False)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="must be finite"):
        zibetti09_ml_ratio_from_gi(math.inf)


# ---------------------------------------------------------------------------
# Taylor et al. (2011) GAMA stellar mass estimator
# ---------------------------------------------------------------------------


def test_taylor11_benchmark_and_scalings() -> None:
    assert TAYLOR11_ZERO_POINT == 1.15
    assert TAYLOR11_COLOR_SLOPE == 0.70
    assert TAYLOR11_MAG_SLOPE == -0.40

    # Benchmark: M_i = -21.0, g - i = 1.0 -> log10(M*) = 10.25
    mstar = taylor11_gama_stellar_mass_msun(-21.0, 1.0)
    assert math.log10(mstar) == pytest.approx(10.25, abs=1e-12)
    assert mstar == pytest.approx(10.0**10.25, rel=1e-12)

    # Brighter (more negative M_i) -> higher M* by 10**0.4 per magnitude
    mstar_brighter = taylor11_gama_stellar_mass_msun(-22.0, 1.0)
    assert mstar_brighter > mstar
    assert mstar_brighter / mstar == pytest.approx(10.0**0.4, rel=1e-12)

    # Redder (larger g - i) -> higher M* by 10**0.70 per magnitude of color
    mstar_redder = taylor11_gama_stellar_mass_msun(-21.0, 2.0)
    assert mstar_redder > mstar
    assert mstar_redder / mstar == pytest.approx(10.0**0.70, rel=1e-12)


@pytest.mark.parametrize(
    ("m_i", "g_i", "exc_type"),
    [
        (True, 1.0, TypeError),
        (-21.0, False, TypeError),
        ("21", 1.0, TypeError),
        (math.nan, 1.0, ValueError),
        (-21.0, math.inf, ValueError),
        (-1000.0, 1.0, ValueError),
        (1000.0, 1.0, ValueError),
    ],
)
def test_taylor11_validation(m_i: Any, g_i: Any, exc_type: type[Exception]) -> None:
    with pytest.raises(exc_type):
        taylor11_gama_stellar_mass_msun(m_i, g_i)


# ---------------------------------------------------------------------------
# Direct stellar mass from magnitude & M/L
# ---------------------------------------------------------------------------


def test_stellar_mass_from_mag_and_ml_exact_and_scaling() -> None:
    m_r = -21.0
    ml = 2.5
    lum = luminosity_solar_from_abs_mag(m_r, m_sun_band=4.65)
    mstar = stellar_mass_from_mag_and_ml_msun(m_r, ml)
    assert mstar == pytest.approx(ml * lum, rel=1e-12)

    # Linear in M/L
    assert stellar_mass_from_mag_and_ml_msun(m_r, 2.0 * ml) == pytest.approx(
        2.0 * mstar, rel=1e-12
    )

    # Custom solar magnitude
    mstar_i = stellar_mass_from_mag_and_ml_msun(
        -21.0, 1.8, m_sun_band=SOLAR_AB_ABS_MAG["i"]
    )
    lum_i = luminosity_solar_from_abs_mag(-21.0, m_sun_band=SOLAR_AB_ABS_MAG["i"])
    assert mstar_i == pytest.approx(1.8 * lum_i, rel=1e-12)


@pytest.mark.parametrize("bad_ml", [0.0, -0.5, math.nan, math.inf])
def test_stellar_mass_from_mag_and_ml_rejects_bad_ml(bad_ml: float) -> None:
    with pytest.raises(ValueError):
        stellar_mass_from_mag_and_ml_msun(-20.0, bad_ml)


@pytest.mark.parametrize("bad_arg", [True, False, "2.0", None])
def test_stellar_mass_from_mag_and_ml_rejects_booleans_and_non_numbers(
    bad_arg: Any,
) -> None:
    with pytest.raises(TypeError):
        stellar_mass_from_mag_and_ml_msun(bad_arg, 1.5)
    with pytest.raises(TypeError):
        stellar_mass_from_mag_and_ml_msun(-20.0, bad_arg)
    with pytest.raises(TypeError):
        stellar_mass_from_mag_and_ml_msun(-20.0, 1.5, m_sun_band=bad_arg)


# ---------------------------------------------------------------------------
# Structured evaluators and cross-calibration consistency
# ---------------------------------------------------------------------------


def test_evaluate_bell03_zibetti09_taylor11_consistency() -> None:
    # Typical L* early-type / green-valley galaxy:
    # M_r = -21.0, M_i = -21.35, g - r = 0.70, g - i = 1.05
    est_b03 = evaluate_bell03_stellar_mass(-21.0, 0.70, band="r")
    est_z09 = evaluate_zibetti09_stellar_mass(-21.35, 1.05, band="i")
    est_t11 = evaluate_taylor11_stellar_mass(-21.35, 1.05)

    for est in (est_b03, est_z09, est_t11):
        assert isinstance(est, StellarMassEstimate)
        assert est.luminosity_lsun > 0.0
        assert est.ml_ratio > 0.0
        assert est.stellar_mass_msun == pytest.approx(
            est.luminosity_lsun * est.ml_ratio, rel=1e-12
        )
        assert est.log10_ml_ratio == pytest.approx(math.log10(est.ml_ratio), abs=1e-12)
        assert est.log10_stellar_mass_msun == pytest.approx(
            math.log10(est.stellar_mass_msun), abs=1e-12
        )

    assert est_b03.method == "bell03"
    assert est_b03.m_sun_band == SOLAR_AB_ABS_MAG["r"]
    assert est_z09.method == "zibetti09"
    assert est_z09.m_sun_band == SOLAR_AB_ABS_MAG["i"]
    assert est_t11.method == "taylor11"
    assert est_t11.m_sun_band == SOLAR_AB_ABS_MAG["i"]

    # All three Chabrier-IMF estimators agree within 0.30 dex for an L* galaxy
    logs = [
        est_b03.log10_stellar_mass_msun,
        est_z09.log10_stellar_mass_msun,
        est_t11.log10_stellar_mass_msun,
    ]
    assert max(logs) - min(logs) < 0.30

    # Frozen dataclass immutability
    with pytest.raises(FrozenInstanceError):
        est_b03.stellar_mass_msun = 0.0  # type: ignore[misc]


def test_evaluate_custom_m_sun_override() -> None:
    est_b03 = evaluate_bell03_stellar_mass(-20.0, 0.6, band="r", m_sun_band=4.70)
    assert est_b03.m_sun_band == 4.70
    assert est_b03.luminosity_lsun == pytest.approx(
        luminosity_solar_from_abs_mag(-20.0, m_sun_band=4.70), rel=1e-12
    )

    est_z09 = evaluate_zibetti09_stellar_mass(-21.0, 0.9, band="H", m_sun_band=4.60)
    assert est_z09.band == "H"
    assert est_z09.m_sun_band == 4.60

    est_t11 = evaluate_taylor11_stellar_mass(-21.0, 1.0, m_sun_i=4.58)
    assert est_t11.m_sun_band == 4.58
    assert est_t11.log10_stellar_mass_msun == pytest.approx(10.25, abs=1e-12)


def test_all_exports_present() -> None:
    for name in gcs.__all__:
        assert hasattr(gcs, name), f"Missing exported symbol: {name}"
