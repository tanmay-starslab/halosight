"""Unit tests for cgs_client.galaxy_stellar_initial_mass_observables."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.galaxy_stellar_initial_mass_observables import (
    CAPPELLARI13_DEFAULT_LOG10_ALPHA_PIVOT,
    CAPPELLARI13_DEFAULT_SIGMA_PIVOT_KMS,
    CAPPELLARI13_DEFAULT_SLOPE,
    CHABRIER_TO_SALPETER_MASS_RATIO,
    IMF_REGIME_MILKY_WAY_MAX_ALPHA,
    IMF_REGIME_SALPETER_MAX_ALPHA,
    IMF_REGIME_TOP_HEAVY_MAX_ALPHA,
    IMF_REGIMES,
    SALPETER_TO_CHABRIER_ALPHA,
    SALPETER_TO_CHABRIER_LOG10_DEX,
    Cappellari13IMFPrediction,
    IMFDynamicalBudget,
    IMFMismatchMeasurement,
    cappellari13_imf_alpha_from_sigma,
    cappellari13_imf_prediction,
    classify_imf_regime,
    imf_adjusted_dm_fraction,
    imf_dynamical_budget,
    imf_mismatch_alpha,
    imf_mismatch_log10_alpha,
    imf_mismatch_measurement,
    max_physical_imf_alpha,
    salpeter_to_chabrier_alpha_ratio,
    stellar_mass_with_imf_mismatch_msun,
)


class _FakeNumpyBool:
    """Minimal stand-in whose type name is 'bool_' to test numpy bool rejection."""


_FakeNumpyBool.__name__ = "bool_"


def test_salpeter_to_chabrier_alpha_ratio_canonical() -> None:
    ratio = salpeter_to_chabrier_alpha_ratio()
    assert ratio == pytest.approx(1.0 / 0.63, rel=1e-12)
    assert ratio == pytest.approx(1.5873015873015872, rel=1e-12)
    assert ratio == SALPETER_TO_CHABRIER_ALPHA
    assert CHABRIER_TO_SALPETER_MASS_RATIO == pytest.approx(0.63, rel=1e-12)
    assert math.log10(ratio) == pytest.approx(0.2006594505464183, rel=1e-12)
    assert SALPETER_TO_CHABRIER_LOG10_DEX == pytest.approx(math.log10(ratio), rel=1e-12)


def test_imf_mismatch_alpha_and_log10() -> None:
    # Milky Way reference -> exact 1.0 and 0.0 dex
    assert imf_mismatch_alpha(3.2, 3.2) == 1.0
    assert imf_mismatch_log10_alpha(3.2, 3.2) == 0.0

    # Salpeter-like massive early-type galaxy
    alpha_salp = imf_mismatch_alpha(5.08, 3.2)
    assert alpha_salp == pytest.approx(1.5875, rel=1e-12)
    assert imf_mismatch_log10_alpha(5.08, 3.2) == pytest.approx(math.log10(alpha_salp), rel=1e-12)

    # Bottom-heavy massive elliptical (van Dokkum & Conroy 2010)
    alpha_bh = imf_mismatch_alpha(7.2, 3.6)
    assert alpha_bh == pytest.approx(2.0, rel=1e-12)
    assert imf_mismatch_log10_alpha(7.2, 3.6) == pytest.approx(math.log10(2.0), rel=1e-12)

    # Top-heavy / light IMF
    assert imf_mismatch_alpha(1.8, 3.0) == pytest.approx(0.6, rel=1e-12)
    assert imf_mismatch_log10_alpha(1.8, 3.0) < 0.0


def test_cappellari13_imf_alpha_from_sigma_pivot_and_scaling() -> None:
    # Exact 1.0 at pivot sigma_e = 130 km/s with default Chabrier reference
    assert cappellari13_imf_alpha_from_sigma(130.0) == 1.0
    assert cappellari13_imf_alpha_from_sigma(CAPPELLARI13_DEFAULT_SIGMA_PIVOT_KMS) == 1.0

    # Monotonic rise toward Salpeter-like values at 250-300 km/s
    a_80 = cappellari13_imf_alpha_from_sigma(80.0)
    a_130 = cappellari13_imf_alpha_from_sigma(130.0)
    a_200 = cappellari13_imf_alpha_from_sigma(200.0)
    a_250 = cappellari13_imf_alpha_from_sigma(250.0)
    a_300 = cappellari13_imf_alpha_from_sigma(300.0)

    assert a_80 < a_130 < a_200 < a_250 < a_300
    assert a_250 == pytest.approx((250.0 / 130.0) ** 0.35, rel=1e-12)
    assert a_300 == pytest.approx((300.0 / 130.0) ** 0.35, rel=1e-12)
    assert 1.20 < a_250 < 1.35
    assert 1.30 < a_300 < 1.40

    # Custom pivot, zero-point, and slope
    custom = cappellari13_imf_alpha_from_sigma(
        260.0,
        log10_alpha_pivot=0.1,
        slope=0.5,
        sigma_pivot_kms=130.0,
    )
    assert custom == pytest.approx(10.0 ** (0.1 + 0.5 * math.log10(2.0)), rel=1e-12)

    # Zero slope gives constant 10**log10_alpha_pivot
    flat = cappellari13_imf_alpha_from_sigma(300.0, log10_alpha_pivot=0.2, slope=0.0)
    assert flat == pytest.approx(10.0**0.2, rel=1e-12)

    # Negative slope decreases with sigma
    assert cappellari13_imf_alpha_from_sigma(260.0, slope=-0.2) < 1.0


def test_cappellari13_defaults_constants() -> None:
    assert CAPPELLARI13_DEFAULT_SIGMA_PIVOT_KMS == 130.0
    assert CAPPELLARI13_DEFAULT_SLOPE == 0.35
    assert CAPPELLARI13_DEFAULT_LOG10_ALPHA_PIVOT == 0.0


def test_cappellari13_keyword_only_parameters() -> None:
    with pytest.raises(TypeError):
        cappellari13_imf_alpha_from_sigma(200.0, 0.0)  # type: ignore[misc]


@pytest.mark.parametrize(
    ("alpha", "expected"),
    [
        (0.25, "top_heavy_or_light"),
        (0.849999, "top_heavy_or_light"),
        (IMF_REGIME_TOP_HEAVY_MAX_ALPHA, "milky_way_like"),
        (1.0, "milky_way_like"),
        (1.299999, "milky_way_like"),
        (IMF_REGIME_MILKY_WAY_MAX_ALPHA, "salpeter_like"),
        (SALPETER_TO_CHABRIER_ALPHA, "salpeter_like"),
        (1.799999, "salpeter_like"),
        (IMF_REGIME_SALPETER_MAX_ALPHA, "bottom_heavy"),
        (2.5, "bottom_heavy"),
    ],
)
def test_classify_imf_regime_boundaries(alpha: float, expected: str) -> None:
    assert classify_imf_regime(alpha) == expected
    assert expected in IMF_REGIMES


def test_stellar_mass_with_imf_mismatch_msun() -> None:
    m_mw = 1.0e11
    assert stellar_mass_with_imf_mismatch_msun(m_mw, 1.0) == pytest.approx(m_mw, rel=1e-12)
    m_salp = stellar_mass_with_imf_mismatch_msun(m_mw, salpeter_to_chabrier_alpha_ratio())
    assert m_salp == pytest.approx(m_mw / 0.63, rel=1e-12)
    assert stellar_mass_with_imf_mismatch_msun(5.0e10, 2.0) == pytest.approx(1.0e11, rel=1e-12)


def test_dm_fraction_and_max_physical_imf_alpha() -> None:
    m_star_mw = 1.0e11
    m_dyn = 2.0e11

    alpha_max = max_physical_imf_alpha(m_star_mw, m_dyn)
    assert alpha_max == pytest.approx(2.0, rel=1e-12)

    # At Milky Way IMF (alpha=1.0), f_DM = 0.5
    assert imf_adjusted_dm_fraction(m_star_mw, m_dyn, 1.0) == pytest.approx(0.5, rel=1e-12)

    # At Salpeter IMF (alpha~1.5873), f_DM ~ 0.2063
    f_dm_salp = imf_adjusted_dm_fraction(m_star_mw, m_dyn, salpeter_to_chabrier_alpha_ratio())
    assert f_dm_salp == pytest.approx(1.0 - 0.5 / 0.63, rel=1e-12)
    assert 0.0 < f_dm_salp < 0.5

    # At maximum-disk upper bound, f_DM == 0.0
    assert imf_adjusted_dm_fraction(m_star_mw, m_dyn, alpha_max) == pytest.approx(0.0, abs=1e-15)

    # Above maximum-disk upper bound, f_DM < 0 (dynamically unphysical)
    assert imf_adjusted_dm_fraction(m_star_mw, m_dyn, 2.4) == pytest.approx(-0.2, rel=1e-12)


def test_imf_mismatch_measurement_dataclass_and_factory() -> None:
    meas = imf_mismatch_measurement(ml_true=6.35, ml_reference_mw=4.0)
    assert isinstance(meas, IMFMismatchMeasurement)
    assert meas.ml_true == 6.35
    assert meas.ml_reference_mw == 4.0
    assert meas.alpha_imf == pytest.approx(1.5875, rel=1e-12)
    assert meas.log10_alpha_imf == pytest.approx(math.log10(1.5875), rel=1e-12)
    assert meas.regime == "salpeter_like"
    assert meas.alpha_relative_to_salpeter == pytest.approx(1.5875 / SALPETER_TO_CHABRIER_ALPHA, rel=1e-12)

    with pytest.raises(FrozenInstanceError):
        meas.alpha_imf = 1.0  # type: ignore[misc]


def test_cappellari13_imf_prediction_dataclass_and_factory() -> None:
    pred = cappellari13_imf_prediction(300.0)
    assert isinstance(pred, Cappellari13IMFPrediction)
    assert pred.sigma_e_kms == 300.0
    assert pred.alpha_imf == pytest.approx((300.0 / 130.0) ** 0.35, rel=1e-12)
    assert pred.log10_alpha_imf == pytest.approx(0.35 * math.log10(300.0 / 130.0), rel=1e-12)
    assert pred.regime == "salpeter_like"
    assert pred.sigma_pivot_kms == 130.0
    assert pred.slope == 0.35
    assert pred.log10_alpha_pivot == 0.0

    with pytest.raises(FrozenInstanceError):
        pred.slope = 0.0  # type: ignore[misc]


def test_imf_dynamical_budget_dataclass_and_factory() -> None:
    budget_ok = imf_dynamical_budget(m_star_mw_msun=1.0e11, m_dyn_msun=2.0e11, alpha_imf=1.5)
    assert isinstance(budget_ok, IMFDynamicalBudget)
    assert budget_ok.m_star_true_msun == pytest.approx(1.5e11, rel=1e-12)
    assert budget_ok.f_dm == pytest.approx(0.25, rel=1e-12)
    assert budget_ok.max_physical_alpha == pytest.approx(2.0, rel=1e-12)
    assert budget_ok.is_dynamically_physical is True
    assert budget_ok.regime == "salpeter_like"

    budget_over = imf_dynamical_budget(m_star_mw_msun=1.0e11, m_dyn_msun=1.5e11, alpha_imf=2.0)
    assert budget_over.f_dm == pytest.approx(-1.0 / 3.0, rel=1e-12)
    assert budget_over.max_physical_alpha == pytest.approx(1.5, rel=1e-12)
    assert budget_over.is_dynamically_physical is False
    assert budget_over.regime == "bottom_heavy"

    with pytest.raises(FrozenInstanceError):
        budget_ok.f_dm = 0.0  # type: ignore[misc]


@pytest.mark.parametrize(
    "bad_val",
    [
        0.0,
        -1.0,
        float("nan"),
        float("inf"),
        float("-inf"),
        True,
        False,
        _FakeNumpyBool(),
        None,
        "1.5",
    ],
)
def test_strict_positive_input_validation(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        imf_mismatch_alpha(bad_val, 3.0)
    with pytest.raises(ValueError):
        imf_mismatch_alpha(3.0, bad_val)
    with pytest.raises(ValueError):
        cappellari13_imf_alpha_from_sigma(bad_val)
    with pytest.raises(ValueError):
        cappellari13_imf_alpha_from_sigma(200.0, sigma_pivot_kms=bad_val)
    with pytest.raises(ValueError):
        classify_imf_regime(bad_val)
    with pytest.raises(ValueError):
        stellar_mass_with_imf_mismatch_msun(bad_val, 1.2)
    with pytest.raises(ValueError):
        stellar_mass_with_imf_mismatch_msun(1.0e11, bad_val)
    with pytest.raises(ValueError):
        max_physical_imf_alpha(bad_val, 2.0e11)
    with pytest.raises(ValueError):
        max_physical_imf_alpha(1.0e11, bad_val)
    with pytest.raises(ValueError):
        imf_adjusted_dm_fraction(bad_val, 2.0e11, 1.0)
    with pytest.raises(ValueError):
        imf_adjusted_dm_fraction(1.0e11, bad_val, 1.0)
    with pytest.raises(ValueError):
        imf_adjusted_dm_fraction(1.0e11, 2.0e11, bad_val)


@pytest.mark.parametrize(
    "bad_finite",
    [
        float("nan"),
        float("inf"),
        float("-inf"),
        True,
        False,
        _FakeNumpyBool(),
        None,
        "0.35",
    ],
)
def test_strict_finite_parameter_validation(bad_finite: Any) -> None:
    with pytest.raises(ValueError):
        cappellari13_imf_alpha_from_sigma(200.0, log10_alpha_pivot=bad_finite)
    with pytest.raises(ValueError):
        cappellari13_imf_alpha_from_sigma(200.0, slope=bad_finite)


def test_overflow_and_underflow_guards() -> None:
    with pytest.raises(ValueError):
        cappellari13_imf_alpha_from_sigma(200.0, log10_alpha_pivot=400.0)
    with pytest.raises(ValueError):
        cappellari13_imf_alpha_from_sigma(200.0, log10_alpha_pivot=-400.0)
    with pytest.raises(ValueError):
        imf_mismatch_alpha(1e308, 1e-308)
    with pytest.raises(ValueError):
        stellar_mass_with_imf_mismatch_msun(1e308, 1e10)
    with pytest.raises(ValueError):
        max_physical_imf_alpha(1e-308, 1e308)
    with pytest.raises(ValueError):
        imf_adjusted_dm_fraction(1e308, 1e-10, 1e10)


def test_dataclass_post_init_validation() -> None:
    with pytest.raises(ValueError):
        IMFMismatchMeasurement(
            ml_true=3.0,
            ml_reference_mw=3.0,
            alpha_imf=1.0,
            log10_alpha_imf=0.0,
            regime="invalid_regime",
            alpha_relative_to_salpeter=0.63,
        )
    with pytest.raises(ValueError):
        Cappellari13IMFPrediction(
            sigma_e_kms=130.0,
            alpha_imf=1.0,
            log10_alpha_imf=0.0,
            regime="unknown",
            sigma_pivot_kms=130.0,
            slope=0.35,
            log10_alpha_pivot=0.0,
        )
    with pytest.raises(ValueError):
        IMFDynamicalBudget(
            m_star_mw_msun=1.0e11,
            m_dyn_msun=2.0e11,
            alpha_imf=1.0,
            m_star_true_msun=1.0e11,
            f_dm=0.5,
            max_physical_alpha=2.0,
            is_dynamically_physical="yes",  # type: ignore[arg-type]
            regime="milky_way_like",
        )
    with pytest.raises(ValueError):
        IMFDynamicalBudget(
            m_star_mw_msun=1.0e11,
            m_dyn_msun=2.0e11,
            alpha_imf=1.0,
            m_star_true_msun=1.0e11,
            f_dm=0.5,
            max_physical_alpha=2.0,
            is_dynamically_physical=True,
            regime="unknown",
        )
