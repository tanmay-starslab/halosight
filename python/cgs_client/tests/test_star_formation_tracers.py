"""Unit tests for ``cgs_client.star_formation_tracers``."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import star_formation_tracers as sft
from cgs_client.star_formation_tracers import (
    COMPOSITE_A_FUV_24UM,
    COMPOSITE_A_FUV_TIR,
    COMPOSITE_A_HA_24UM,
    COMPOSITE_A_HA_TIR,
    KE12_LOG10_C_24UM,
    KE12_LOG10_C_70UM,
    KE12_LOG10_C_FUV,
    KE12_LOG10_C_HA,
    KE12_LOG10_C_NUV,
    KE12_LOG10_C_TIR,
    YR_PER_GYR,
    CompositeSFRSummary,
    KE12Calibration,
    MainSequenceSummary,
    composite_dust_corrected_luminosity_erg_s,
    delta_main_sequence_dex,
    evaluate_composite_sfr,
    evaluate_main_sequence,
    get_ke12_calibration,
    ke12_luminosity_from_sfr_erg_s,
    ke12_sfr_from_luminosity_msun_yr,
    mass_doubling_time_gyr,
    speagle14_main_sequence_sfr_msun_yr,
    specific_sfr_yr_inv,
    supported_composite_modes,
    supported_ke12_tracers,
)


class _FakeNumpyBool(int):
    """Mimics ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Kennicutt & Evans (2012, Table 1) single-band SFR calibrations
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tracer", "expected_log10_cx"),
    [
        ("ha", KE12_LOG10_C_HA),
        ("fuv", KE12_LOG10_C_FUV),
        ("nuv", KE12_LOG10_C_NUV),
        ("tir", KE12_LOG10_C_TIR),
        ("24um", KE12_LOG10_C_24UM),
        ("70um", KE12_LOG10_C_70UM),
    ],
)
def test_ke12_unit_sfr_and_exact_inverse(tracer: str, expected_log10_cx: float) -> None:
    l_unit = math.pow(10.0, expected_log10_cx)
    assert math.isclose(ke12_sfr_from_luminosity_msun_yr(l_unit, tracer), 1.0, rel_tol=1e-12)
    assert math.isclose(ke12_luminosity_from_sfr_erg_s(1.0, tracer), l_unit, rel_tol=1e-12)

    for sfr in (1e-3, 0.25, 1.0, 12.5, 500.0):
        lum = ke12_luminosity_from_sfr_erg_s(sfr, tracer)
        recovered = ke12_sfr_from_luminosity_msun_yr(lum, tracer)
        assert math.isclose(recovered, sfr, rel_tol=1e-12)


def test_ke12_linear_scaling_and_case_insensitivity() -> None:
    sfr1 = ke12_sfr_from_luminosity_msun_yr(1.0e41, "ha")
    sfr2 = ke12_sfr_from_luminosity_msun_yr(1.0e42, "HA")
    sfr3 = ke12_sfr_from_luminosity_msun_yr(1.0e42, " ha ")
    assert math.isclose(sfr2 / sfr1, 10.0, rel_tol=1e-12)
    assert math.isclose(sfr2, sfr3, rel_tol=1e-15)


def test_ke12_calibration_metadata_and_immutability() -> None:
    tracers = supported_ke12_tracers()
    assert set(tracers) == {"ha", "fuv", "nuv", "tir", "24um", "70um"}

    cal = get_ke12_calibration("FUV")
    assert isinstance(cal, KE12Calibration)
    assert cal.tracer == "fuv"
    assert cal.log10_c_x == pytest.approx(43.35)
    assert cal.timescale_myr > 0.0

    with pytest.raises(FrozenInstanceError):
        cal.log10_c_x = 40.0  # type: ignore[misc]


@pytest.mark.parametrize(
    "bad_val",
    [0.0, -1.0e41, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(1), "1e41", None],
)
def test_ke12_invalid_numeric_inputs(bad_val: object) -> None:
    with pytest.raises(ValueError):
        ke12_sfr_from_luminosity_msun_yr(bad_val, "ha")  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        ke12_luminosity_from_sfr_erg_s(bad_val, "ha")  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_tracer", ["", "ir", "halpha", "160um", 24, None, True])
def test_ke12_invalid_tracer(bad_tracer: object) -> None:
    with pytest.raises(ValueError):
        ke12_sfr_from_luminosity_msun_yr(1.0e41, bad_tracer)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        ke12_luminosity_from_sfr_erg_s(1.0, bad_tracer)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        get_ke12_calibration(bad_tracer)  # type: ignore[arg-type]


def test_ke12_overflow_raises_value_error() -> None:
    with pytest.raises(ValueError):
        ke12_luminosity_from_sfr_erg_s(1.0e280, "tir")


# ---------------------------------------------------------------------------
# Composite UV/optical + IR dust-corrected luminosity (Kennicutt+09; Hao+11)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("mode", "a_coeff", "base_tracer"),
    [
        ("ha_24um", COMPOSITE_A_HA_24UM, "ha"),
        ("ha_tir", COMPOSITE_A_HA_TIR, "ha"),
        ("fuv_24um", COMPOSITE_A_FUV_24UM, "fuv"),
        ("fuv_tir", COMPOSITE_A_FUV_TIR, "fuv"),
    ],
)
def test_composite_dust_corrected_luminosity_modes(mode: str, a_coeff: float, base_tracer: str) -> None:
    l_obs = 2.0e41
    l_ir = 5.0e42
    expected = l_obs + a_coeff * l_ir
    l_corr = composite_dust_corrected_luminosity_erg_s(l_obs, l_ir, mode=mode)
    assert math.isclose(l_corr, expected, rel_tol=1e-12)

    # Dust-free limit (L_IR == 0) must return L_obs identically
    assert composite_dust_corrected_luminosity_erg_s(l_obs, 0.0, mode=mode) == l_obs

    summary = evaluate_composite_sfr(l_obs, l_ir, mode=mode)
    assert isinstance(summary, CompositeSFRSummary)
    assert summary.mode == mode
    assert summary.base_tracer == base_tracer
    assert summary.a_lambda == a_coeff
    assert math.isclose(summary.l_corr_erg_s, expected, rel_tol=1e-12)
    assert math.isclose(
        summary.sfr_corrected_msun_yr,
        ke12_sfr_from_luminosity_msun_yr(expected, base_tracer),
        rel_tol=1e-12,
    )
    assert summary.sfr_corrected_msun_yr > summary.sfr_uncorrected_msun_yr
    assert 0.0 < summary.obscured_fraction < 1.0
    assert math.isclose(summary.attenuation_mag, 2.5 * math.log10(expected / l_obs), rel_tol=1e-12)


def test_composite_default_mode_and_dust_free_summary() -> None:
    assert set(supported_composite_modes()) == {"ha_24um", "ha_tir", "fuv_24um", "fuv_tir"}

    l_obs = 1.0e41
    l_ir = 1.0e43
    assert math.isclose(
        composite_dust_corrected_luminosity_erg_s(l_obs, l_ir),
        composite_dust_corrected_luminosity_erg_s(l_obs, l_ir, mode="ha_24um"),
        rel_tol=1e-15,
    )

    dust_free = evaluate_composite_sfr(l_obs, 0.0, mode="FUV_TIR")
    assert dust_free.l_corr_erg_s == l_obs
    assert dust_free.sfr_corrected_msun_yr == dust_free.sfr_uncorrected_msun_yr
    assert dust_free.obscured_fraction == 0.0
    assert dust_free.attenuation_mag == 0.0

    with pytest.raises(FrozenInstanceError):
        dust_free.attenuation_mag = 1.0  # type: ignore[misc]


@pytest.mark.parametrize(
    "bad_obs",
    [0.0, -1.0e40, float("nan"), float("inf"), True, False, _FakeNumpyBool(1), "1e40", None],
)
def test_composite_invalid_l_obs(bad_obs: object) -> None:
    with pytest.raises(ValueError):
        composite_dust_corrected_luminosity_erg_s(bad_obs, 1.0e42)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_ir",
    [-1.0, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(0), "0", None],
)
def test_composite_invalid_l_ir(bad_ir: object) -> None:
    with pytest.raises(ValueError):
        composite_dust_corrected_luminosity_erg_s(1.0e41, bad_ir)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_mode", ["", "nuv_24um", "ha_70um", 123, None, False])
def test_composite_invalid_mode(bad_mode: object) -> None:
    with pytest.raises(ValueError):
        composite_dust_corrected_luminosity_erg_s(1.0e41, 1.0e42, mode=bad_mode)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Specific SFR & Mass-Doubling Time
# ---------------------------------------------------------------------------


def test_ssfr_and_mass_doubling_time_identity() -> None:
    ssfr = specific_sfr_yr_inv(1.0, 1.0e10)
    t_double = mass_doubling_time_gyr(1.0, 1.0e10)
    assert math.isclose(ssfr, 1.0e-10, rel_tol=1e-12)
    assert math.isclose(t_double, 10.0, rel_tol=1e-12)
    assert math.isclose(t_double, 1.0 / (ssfr * YR_PER_GYR), rel_tol=1e-12)

    # Higher SFR -> higher sSFR and shorter doubling time
    ssfr_sb = specific_sfr_yr_inv(20.0, 1.0e10)
    t_double_sb = mass_doubling_time_gyr(20.0, 1.0e10)
    assert math.isclose(ssfr_sb / ssfr, 20.0, rel_tol=1e-12)
    assert math.isclose(t_double_sb, 0.5, rel_tol=1e-12)


@pytest.mark.parametrize(
    "bad_val",
    [0.0, -5.0, float("nan"), float("inf"), True, False, _FakeNumpyBool(1), "1e10", None],
)
def test_ssfr_and_doubling_time_invalid_inputs(bad_val: object) -> None:
    with pytest.raises(ValueError):
        specific_sfr_yr_inv(bad_val, 1.0e10)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        specific_sfr_yr_inv(1.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        mass_doubling_time_gyr(bad_val, 1.0e10)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        mass_doubling_time_gyr(1.0, bad_val)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Speagle et al. (2014, Eq. 28) Star-Forming Main Sequence & Delta MS
# ---------------------------------------------------------------------------


def test_speagle14_z0_and_cosmic_noon_benchmarks() -> None:
    # M* = 1e10 Msun at t = 13.8 Gyr (z ~ 0): log10(SFR) = 0.4812*10 - 4.992 = -0.18 -> ~0.6607 Msun/yr
    sfr_z0 = speagle14_main_sequence_sfr_msun_yr(1.0e10, 13.8)
    assert math.isclose(sfr_z0, math.pow(10.0, -0.18), rel_tol=1e-12)
    assert 0.64 < sfr_z0 < 0.68

    # M* = 1e10 Msun at t = 3.3 Gyr (z ~ 2): log10(SFR) = 0.7542*10 - 6.147 = 1.395 -> ~24.83 Msun/yr
    sfr_z2 = speagle14_main_sequence_sfr_msun_yr(1.0e10, 3.3)
    assert math.isclose(sfr_z2, math.pow(10.0, 1.395), rel_tol=1e-12)
    assert sfr_z2 > 30.0 * sfr_z0


def test_speagle14_monotonicity() -> None:
    # Strictly increases with stellar mass at fixed cosmic age
    masses = [1.0e9, 3.0e9, 1.0e10, 3.0e10, 1.0e11]
    sfrs_mass = [speagle14_main_sequence_sfr_msun_yr(m, 13.8) for m in masses]
    assert all(sfrs_mass[i] < sfrs_mass[i + 1] for i in range(len(sfrs_mass) - 1))

    # Strictly decreases with cosmic age at M* = 1e10 Msun
    ages = [1.0, 2.0, 3.3, 6.0, 10.0, 13.8]
    sfrs_age = [speagle14_main_sequence_sfr_msun_yr(1.0e10, t) for t in ages]
    assert all(sfrs_age[i] > sfrs_age[i + 1] for i in range(len(sfrs_age) - 1))


def test_delta_main_sequence_classifications_and_boundaries() -> None:
    m_star = 1.0e10
    age = 13.8
    sfr_ms = speagle14_main_sequence_sfr_msun_yr(m_star, age)

    # Exactly on the main sequence
    delta_0, label_0 = delta_main_sequence_dex(sfr_ms, m_star, age)
    assert math.isclose(delta_0, 0.0, abs_tol=1e-12)
    assert label_0 == "main_sequence"

    # Starburst: delta >= +0.6
    delta_sb, label_sb = delta_main_sequence_dex(sfr_ms * math.pow(10.0, 0.8), m_star, age)
    assert math.isclose(delta_sb, 0.8, abs_tol=1e-12)
    assert label_sb == "starburst"

    # Boundary around +0.6
    _, label_just_below_sb = delta_main_sequence_dex(sfr_ms * math.pow(10.0, 0.6 - 1e-6), m_star, age)
    _, label_at_sb = delta_main_sequence_dex(sfr_ms * math.pow(10.0, 0.6 + 1e-12), m_star, age)
    assert label_just_below_sb == "main_sequence"
    assert label_at_sb == "starburst"

    # Boundary around -0.6 (main_sequence vs green_valley)
    _, label_just_above_gv = delta_main_sequence_dex(sfr_ms * math.pow(10.0, -0.6 + 1e-6), m_star, age)
    _, label_at_gv = delta_main_sequence_dex(sfr_ms * math.pow(10.0, -0.6 - 1e-12), m_star, age)
    assert label_just_above_gv == "main_sequence"
    assert label_at_gv == "green_valley"

    # Mid green valley
    delta_gv, label_gv = delta_main_sequence_dex(sfr_ms * math.pow(10.0, -0.9), m_star, age)
    assert math.isclose(delta_gv, -0.9, abs_tol=1e-12)
    assert label_gv == "green_valley"

    # Boundary around -1.2 (green_valley vs quiescent)
    _, label_just_above_q = delta_main_sequence_dex(sfr_ms * math.pow(10.0, -1.2 + 1e-6), m_star, age)
    _, label_at_q = delta_main_sequence_dex(sfr_ms * math.pow(10.0, -1.2 - 1e-12), m_star, age)
    assert label_just_above_q == "green_valley"
    assert label_at_q == "quiescent"

    # Deep quiescent
    delta_q, label_q = delta_main_sequence_dex(sfr_ms * math.pow(10.0, -2.0), m_star, age)
    assert math.isclose(delta_q, -2.0, abs_tol=1e-12)
    assert label_q == "quiescent"


def test_evaluate_main_sequence_summary_and_immutability() -> None:
    summary = evaluate_main_sequence(5.0, 1.0e10, 13.8)
    assert isinstance(summary, MainSequenceSummary)
    assert summary.sfr_msun_yr == 5.0
    assert summary.m_star_msun == 1.0e10
    assert summary.cosmic_age_gyr == 13.8
    assert summary.classification == "starburst"
    assert summary.delta_ms_dex > 0.6
    assert math.isclose(summary.ssfr_yr_inv, 5.0e-10, rel_tol=1e-12)
    assert math.isclose(summary.mass_doubling_time_gyr, 2.0, rel_tol=1e-12)

    with pytest.raises(FrozenInstanceError):
        summary.classification = "quiescent"  # type: ignore[misc]


@pytest.mark.parametrize(
    "bad_val",
    [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(1), "13.8", None],
)
def test_speagle14_and_delta_ms_invalid_inputs(bad_val: object) -> None:
    with pytest.raises(ValueError):
        speagle14_main_sequence_sfr_msun_yr(bad_val, 13.8)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        speagle14_main_sequence_sfr_msun_yr(1.0e10, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        delta_main_sequence_dex(bad_val, 1.0e10, 13.8)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        delta_main_sequence_dex(1.0, bad_val, 13.8)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        delta_main_sequence_dex(1.0, 1.0e10, bad_val)  # type: ignore[arg-type]


def test_module_all_exports_present() -> None:
    for name in sft.__all__:
        assert hasattr(sft, name)
