"""Unit tests for cgs_client.nebular_lines."""

from __future__ import annotations

import math

import pytest

from cgs_client import nebular_lines as nl
from cgs_client.nebular_lines import (
    BPT_CLASSIFICATIONS,
    KAUFFMANN03_NII_ASYMPTOTE,
    KEWLEY01_NII_ASYMPTOTE,
    SFR_HALPHA_COEFF_CHABRIER,
    SFR_HALPHA_COEFF_SALPETER,
    SOLAR_OXYGEN_ABUNDANCE,
    classify_bpt_nii,
    kauffmann03_nii_demarcation,
    kewley01_nii_demarcation,
    pp04_n2_metallicity,
    pp04_o3n2_metallicity,
    sfr_halpha_msun_yr,
)


class _FakeNumpyBool(int):
    """Minimal stand-in for numpy.bool_ to verify bool-like rejection without numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_public_exports_and_constants() -> None:
    for name in nl.__all__:
        assert hasattr(nl, name)
    assert KEWLEY01_NII_ASYMPTOTE == pytest.approx(0.47)
    assert KAUFFMANN03_NII_ASYMPTOTE == pytest.approx(0.05)
    assert SOLAR_OXYGEN_ABUNDANCE == pytest.approx(8.69)
    assert SFR_HALPHA_COEFF_SALPETER == pytest.approx(7.9e-42)
    assert SFR_HALPHA_COEFF_CHABRIER == pytest.approx(5.37e-42)
    assert BPT_CLASSIFICATIONS == ("star_forming", "composite", "agn")


def test_kewley01_nii_demarcation_values_and_monotonicity() -> None:
    assert kewley01_nii_demarcation(0.0) == pytest.approx(0.61 / -0.47 + 1.19, rel=1e-12)
    assert kewley01_nii_demarcation(-0.5) == pytest.approx(0.61 / -0.97 + 1.19, rel=1e-12)
    assert kewley01_nii_demarcation(-1.0) == pytest.approx(0.61 / -1.47 + 1.19, rel=1e-12)
    # Approaches -inf as log([N II]/Halpha) -> 0.47 from below
    xs = [-1.5, -1.0, -0.5, 0.0, 0.3, 0.46, 0.4699]
    ys = [kewley01_nii_demarcation(x) for x in xs]
    assert all(ys[i] > ys[i + 1] for i in range(len(ys) - 1))
    assert ys[-1] < -6000.0


def test_kauffmann03_nii_demarcation_values_and_monotonicity() -> None:
    assert kauffmann03_nii_demarcation(0.0) == pytest.approx(0.61 / -0.05 + 1.30, rel=1e-12)
    assert kauffmann03_nii_demarcation(-0.5) == pytest.approx(0.61 / -0.55 + 1.30, rel=1e-12)
    assert kauffmann03_nii_demarcation(-1.0) == pytest.approx(0.61 / -1.05 + 1.30, rel=1e-12)
    # Approaches -inf as log([N II]/Halpha) -> 0.05 from below
    xs = [-1.5, -1.0, -0.5, -0.1, 0.0, 0.04, 0.0499]
    ys = [kauffmann03_nii_demarcation(x) for x in xs]
    assert all(ys[i] > ys[i + 1] for i in range(len(ys) - 1))
    assert ys[-1] < -6000.0


@pytest.mark.parametrize("bad_x", [0.47, 0.470001, 1.0, 10.0])
def test_kewley01_domain_guard(bad_x: float) -> None:
    with pytest.raises(ValueError, match="0.47"):
        kewley01_nii_demarcation(bad_x)


@pytest.mark.parametrize("bad_x", [0.05, 0.050001, 0.47, 1.0])
def test_kauffmann03_domain_guard(bad_x: float) -> None:
    with pytest.raises(ValueError, match="0.05"):
        kauffmann03_nii_demarcation(bad_x)


def test_classify_bpt_nii_canonical_regions() -> None:
    # Classic H II / star-forming locus
    assert classify_bpt_nii(-0.8, -0.2) == "star_forming"
    assert classify_bpt_nii(-0.5, 0.0) == "star_forming"
    assert classify_bpt_nii(-1.2, 0.5) == "star_forming"

    # Composite region (between Kauffmann+03 and Kewley+01)
    assert classify_bpt_nii(-0.2, 0.1) == "composite"
    assert classify_bpt_nii(-0.1, -0.3) == "composite"
    assert classify_bpt_nii(0.0, -1.0) == "composite"

    # AGN (Seyfert / LINER) region
    assert classify_bpt_nii(0.1, 0.8) == "agn"
    assert classify_bpt_nii(-0.1, 0.7) == "agn"
    assert classify_bpt_nii(0.6, -0.5) == "agn"


def test_classify_bpt_nii_around_kauffmann_asymptote() -> None:
    # Just left of Kauffmann+03 asymptote (x = 0.05)
    x_left = KAUFFMANN03_NII_ASYMPTOTE - 1.0e-3
    ka_y = kauffmann03_nii_demarcation(x_left)
    ke_y = kewley01_nii_demarcation(x_left)
    assert ka_y < ke_y
    assert classify_bpt_nii(x_left, ka_y - 1.0e-3) == "star_forming"
    assert classify_bpt_nii(x_left, ka_y) == "star_forming"
    assert classify_bpt_nii(x_left, ka_y + 1.0e-3) == "composite"
    assert classify_bpt_nii(x_left, ke_y) == "composite"
    assert classify_bpt_nii(x_left, ke_y + 1.0e-3) == "agn"

    # Exactly on Kauffmann+03 asymptote: no ZeroDivisionError
    ke_at_005 = kewley01_nii_demarcation(KAUFFMANN03_NII_ASYMPTOTE)
    assert classify_bpt_nii(KAUFFMANN03_NII_ASYMPTOTE, -100.0) == "composite"
    assert classify_bpt_nii(KAUFFMANN03_NII_ASYMPTOTE, ke_at_005) == "composite"
    assert classify_bpt_nii(KAUFFMANN03_NII_ASYMPTOTE, ke_at_005 + 1.0e-6) == "agn"

    # Just right of Kauffmann+03 asymptote
    x_right = KAUFFMANN03_NII_ASYMPTOTE + 1.0e-3
    ke_right = kewley01_nii_demarcation(x_right)
    assert classify_bpt_nii(x_right, ke_right - 1.0e-3) == "composite"
    assert classify_bpt_nii(x_right, ke_right + 1.0e-3) == "agn"


def test_classify_bpt_nii_around_kewley_asymptote() -> None:
    # Just left of Kewley+01 asymptote (x = 0.47)
    x_left = KEWLEY01_NII_ASYMPTOTE - 1.0e-3
    ke_y = kewley01_nii_demarcation(x_left)
    assert classify_bpt_nii(x_left, ke_y - 1.0) == "composite"
    assert classify_bpt_nii(x_left, ke_y) == "composite"
    assert classify_bpt_nii(x_left, ke_y + 1.0) == "agn"

    # Exactly on and right of Kewley+01 asymptote: always AGN, no ZeroDivisionError
    for x in (KEWLEY01_NII_ASYMPTOTE, KEWLEY01_NII_ASYMPTOTE + 1.0e-6, 1.0):
        for y in (-100.0, 0.0, 10.0):
            assert classify_bpt_nii(x, y) == "agn"


def test_classify_bpt_nii_low_nii_crossover_and_int_inputs() -> None:
    # Below x ~ -1.2805, kewley01(x) < kauffmann03(x); Kewley+01 takes precedence.
    x_low = -1.5
    ke_low = kewley01_nii_demarcation(x_low)
    ka_low = kauffmann03_nii_demarcation(x_low)
    assert ke_low < ka_low
    assert classify_bpt_nii(x_low, ke_low - 0.1) == "star_forming"
    assert classify_bpt_nii(x_low, 0.5 * (ke_low + ka_low)) == "agn"
    assert classify_bpt_nii(x_low, ka_low + 0.1) == "agn"

    # Plain Python int inputs are valid real numbers
    assert classify_bpt_nii(0, 0) == "agn"
    assert classify_bpt_nii(-1, 0) == "star_forming"


def test_pp04_o3n2_metallicity_solar_and_trends() -> None:
    # O3N2 = 0.125 yields exact solar abundance 12 + log(O/H)_sun = 8.69
    z_solar = pp04_o3n2_metallicity(log_oiii_hb=-0.30, log_nii_ha=-0.425)
    assert z_solar == pytest.approx(SOLAR_OXYGEN_ABUNDANCE, abs=1e-12)

    # Exact Eq. (3) checks across calibrated range -1 < O3N2 < 1.9
    assert pp04_o3n2_metallicity(0.0, 0.0) == pytest.approx(8.73, abs=1e-12)
    assert pp04_o3n2_metallicity(1.0, 0.0) == pytest.approx(8.41, abs=1e-12)
    assert pp04_o3n2_metallicity(-0.5, 0.5) == pytest.approx(9.05, abs=1e-12)

    # Higher [O III]/Hbeta (higher ionization/lower Z) decreases 12 + log(O/H)
    assert pp04_o3n2_metallicity(0.5, -0.5) < pp04_o3n2_metallicity(-0.5, -0.5)
    # Higher [N II]/Halpha increases 12 + log(O/H)
    assert pp04_o3n2_metallicity(0.0, -0.3) > pp04_o3n2_metallicity(0.0, -1.0)


def test_pp04_n2_metallicity_linear_and_cubic_solar_reference() -> None:
    # Default method is cubic
    assert pp04_n2_metallicity(-0.5) == pytest.approx(pp04_n2_metallicity(-0.5, method="cubic"), rel=1e-15)

    # Solar-metallicity reference values (~8.69, Asplund+09)
    z_lin_solar = pp04_n2_metallicity(-0.37, method="linear")
    assert z_lin_solar == pytest.approx(SOLAR_OXYGEN_ABUNDANCE, abs=5e-3)
    assert z_lin_solar == pytest.approx(8.90 + 0.57 * (-0.37), rel=1e-12)

    z_cub_solar = pp04_n2_metallicity(-0.44, method="cubic")
    assert z_cub_solar == pytest.approx(SOLAR_OXYGEN_ABUNDANCE, abs=5e-3)
    expected_cub = 9.37 + 2.03 * (-0.44) + 1.26 * ((-0.44) ** 2) + 0.32 * ((-0.44) ** 3)
    assert z_cub_solar == pytest.approx(expected_cub, rel=1e-12)

    # Case-insensitive and whitespace-tolerant method parameter
    assert pp04_n2_metallicity(-1.0, method=" LINEAR ") == pytest.approx(8.33, rel=1e-12)
    assert pp04_n2_metallicity(-1.0, method="CUBIC") == pytest.approx(9.37 - 2.03 + 1.26 - 0.32, rel=1e-12)

    # Monotonically increasing across the PP04 empirical range [-2.5, -0.3]
    n2_grid = [-2.5, -2.0, -1.5, -1.0, -0.5, -0.3]
    for method in ("linear", "cubic"):
        zs = [pp04_n2_metallicity(n2, method=method) for n2 in n2_grid]
        assert all(zs[i] < zs[i + 1] for i in range(len(zs) - 1))


def test_pp04_n2_invalid_method_and_overflow() -> None:
    for bad_method in ("quadratic", "", "salpeter"):
        with pytest.raises(ValueError, match="Unknown PP04 N2 calibration method"):
            pp04_n2_metallicity(-0.5, method=bad_method)
    with pytest.raises(ValueError, match="method must be"):
        pp04_n2_metallicity(-0.5, method=123)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="overflowed"):
        pp04_n2_metallicity(1.0e150, method="cubic")


def test_sfr_halpha_msun_yr_calibrations_and_imf_ratio() -> None:
    # Default IMF is Chabrier (Murphy+11)
    assert sfr_halpha_msun_yr(1.0e42) == pytest.approx(5.37, rel=1e-12)
    assert sfr_halpha_msun_yr(1.0e42, imf="chabrier") == pytest.approx(5.37, rel=1e-12)
    assert sfr_halpha_msun_yr(1.0e42, imf="salpeter") == pytest.approx(7.9, rel=1e-12)

    # Case-insensitive / whitespace-tolerant IMF name
    assert sfr_halpha_msun_yr(1.0e42, imf=" Salpeter ") == pytest.approx(7.9, rel=1e-12)
    assert sfr_halpha_msun_yr(1.0e42, imf="CHABRIER") == pytest.approx(5.37, rel=1e-12)

    # Salpeter-to-Chabrier ratio is constant = 7.9 / 5.37 (~1.4711)
    expected_ratio = SFR_HALPHA_COEFF_SALPETER / SFR_HALPHA_COEFF_CHABRIER
    assert expected_ratio == pytest.approx(7.9 / 5.37, rel=1e-12)
    for lum in (1.0e39, 3.5e41, 1.0e43):
        sfr_salp = sfr_halpha_msun_yr(lum, imf="salpeter")
        sfr_chab = sfr_halpha_msun_yr(lum, imf="chabrier")
        assert sfr_salp / sfr_chab == pytest.approx(expected_ratio, rel=1e-12)

    # Zero luminosity yields zero SFR
    assert sfr_halpha_msun_yr(0.0) == 0.0
    assert sfr_halpha_msun_yr(0, imf="salpeter") == 0.0


def test_sfr_halpha_domain_and_imf_guards() -> None:
    with pytest.raises(ValueError, match="non-negative"):
        sfr_halpha_msun_yr(-1.0e40)
    with pytest.raises(ValueError, match="Unknown IMF"):
        sfr_halpha_msun_yr(1.0e42, imf="kroupa")
    with pytest.raises(ValueError, match="imf must be"):
        sfr_halpha_msun_yr(1.0e42, imf=None)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_val",
    [
        True,
        False,
        _FakeNumpyBool(1),
        math.nan,
        math.inf,
        -math.inf,
        None,
        "0.0",
        complex(0.0, 1.0),
    ],
)
def test_strict_boolean_and_non_finite_guards_all_functions(bad_val: object) -> None:
    with pytest.raises(ValueError):
        kewley01_nii_demarcation(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        kauffmann03_nii_demarcation(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        classify_bpt_nii(bad_val, 0.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        classify_bpt_nii(-0.5, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        pp04_o3n2_metallicity(bad_val, -0.5)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        pp04_o3n2_metallicity(0.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        pp04_n2_metallicity(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        sfr_halpha_msun_yr(bad_val)  # type: ignore[arg-type]
