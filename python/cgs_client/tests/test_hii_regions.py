"""Unit tests for pure-Python H II region expansion, radiation pressure, and emission diagnostics."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.hii_regions import (
    AU_CM,
    C_CM_S,
    DEFAULT_ALPHA_B_CM3_S,
    DEFAULT_C_HALPHA_ERG,
    DEFAULT_C_IONIZED_KMS,
    DEFAULT_F_TRAP,
    DEFAULT_MEAN_PHOTON_EV,
    DEFAULT_PHI_ION,
    DEFAULT_TEMP_K,
    EV_ERG,
    FREE_FREE_TAU_COEFF,
    HOSOKAWA_INUTSUKA06_FACTOR,
    JULIAN_YEAR_S,
    KM_CM,
    MP_G,
    MYR_S,
    PC_CM,
    HIIRegionExpansionState,
    emission_measure_pc_cm6,
    free_free_optical_depth,
    halpha_luminosity_from_q0_erg_s,
    hii_expansion_state,
    hosokawa_inutsuka06_radius_pc,
    krumholz_matzner09_rch_pc,
    spitzer78_hii_radius_pc,
    spitzer78_hii_velocity_kms,
)
from cgs_client.units import AU_CM as UNITS_AU_CM
from cgs_client.units import C_CM_S as UNITS_C_CM_S
from cgs_client.units import EV_ERG as UNITS_EV_ERG
from cgs_client.units import JULIAN_YEAR_S as UNITS_JULIAN_YEAR_S
from cgs_client.units import KM_CM as UNITS_KM_CM
from cgs_client.units import MP_G as UNITS_MP_G
from cgs_client.units import PC_CM as UNITS_PC_CM


class _FakeBool_:
    """Minimal stand-in mimicking numpy.bool_ when numpy is not installed."""


_FakeBool_.__name__ = "bool_"


def test_physical_constants_match_units_module() -> None:
    assert C_CM_S == UNITS_C_CM_S
    assert EV_ERG == UNITS_EV_ERG
    assert MP_G == UNITS_MP_G
    assert AU_CM == UNITS_AU_CM
    assert PC_CM == UNITS_PC_CM
    assert JULIAN_YEAR_S == UNITS_JULIAN_YEAR_S
    assert KM_CM == UNITS_KM_CM
    assert MYR_S == pytest.approx(1.0e6 * JULIAN_YEAR_S, rel=1e-15)


def test_spitzer78_radius_and_velocity_boundary_and_monotonicity() -> None:
    r_s = 0.5
    # Exact boundary values at t == 0.0.
    assert spitzer78_hii_radius_pc(0.0, r_s) == r_s
    assert spitzer78_hii_velocity_kms(0.0, r_s) == DEFAULT_C_IONIZED_KMS
    assert spitzer78_hii_velocity_kms(0.0, r_s, c_ionized_kms=13.0) == 13.0

    # Integer inputs accepted.
    assert spitzer78_hii_radius_pc(0, 2) == 2.0
    assert spitzer78_hii_velocity_kms(0, 2, c_ionized_kms=10) == 10.0

    times = (0.0, 0.01, 0.1, 0.5, 1.0, 3.0, 10.0)
    radii = [spitzer78_hii_radius_pc(t, r_s) for t in times]
    vels = [spitzer78_hii_velocity_kms(t, r_s) for t in times]

    for r_prev, r_curr in zip(radii, radii[1:]):
        assert r_curr > r_prev > 0.0
    for v_prev, v_curr in zip(vels, vels[1:]):
        assert 0.0 < v_curr < v_prev


def test_spitzer78_velocity_matches_numerical_time_derivative() -> None:
    r_s = 0.25
    c_i = 12.0
    for t_myr in (0.05, 0.5, 2.0, 8.0):
        dt = t_myr * 1.0e-6
        r_plus = spitzer78_hii_radius_pc(t_myr + dt, r_s, c_ionized_kms=c_i)
        r_minus = spitzer78_hii_radius_pc(t_myr - dt, r_s, c_ionized_kms=c_i)
        dr_dt_pc_myr = (r_plus - r_minus) / (2.0 * dt)
        v_num_kms = (dr_dt_pc_myr * PC_CM / MYR_S) / KM_CM
        v_exact_kms = spitzer78_hii_velocity_kms(t_myr, r_s, c_ionized_kms=c_i)
        assert v_num_kms == pytest.approx(v_exact_kms, rel=1e-8)


def test_spitzer78_late_time_power_law_asymptotics() -> None:
    r_s = 0.01
    t1, t2 = 100.0, 1000.0
    r1 = spitzer78_hii_radius_pc(t1, r_s)
    r2 = spitzer78_hii_radius_pc(t2, r_s)
    v1 = spitzer78_hii_velocity_kms(t1, r_s)
    v2 = spitzer78_hii_velocity_kms(t2, r_s)

    r_slope = math.log(r2 / r1) / math.log(t2 / t1)
    v_slope = math.log(v2 / v1) / math.log(t2 / t1)
    assert r_slope == pytest.approx(4.0 / 7.0, rel=1e-4)
    assert v_slope == pytest.approx(-3.0 / 7.0, rel=1e-4)


def test_hosokawa_inutsuka06_always_exceeds_spitzer78_for_positive_time() -> None:
    r_s = 0.4
    assert hosokawa_inutsuka06_radius_pc(0.0, r_s) == r_s

    for t_myr in (1.0e-4, 0.01, 0.1, 1.0, 5.0, 50.0):
        r_sp = spitzer78_hii_radius_pc(t_myr, r_s)
        r_hi = hosokawa_inutsuka06_radius_pc(t_myr, r_s)
        assert r_hi > r_sp

    # At very late times, R_HI06 / R_Sp78 -> (4/3)^(2/7).
    t_late = 1.0e5
    ratio_late = hosokawa_inutsuka06_radius_pc(t_late, r_s) / spitzer78_hii_radius_pc(t_late, r_s)
    expected_ratio = math.pow(HOSOKAWA_INUTSUKA06_FACTOR, 4.0 / 7.0)
    assert ratio_late == pytest.approx(expected_ratio, rel=1e-6)


def test_hii_expansion_state_frozen_dataclass() -> None:
    state = hii_expansion_state(1.5, 0.3, c_ionized_kms=10.5)
    assert isinstance(state, HIIRegionExpansionState)
    assert state.time_myr == 1.5
    assert state.r_stromgren_pc == 0.3
    assert state.c_ionized_kms == 10.5
    assert state.spitzer78_radius_pc == spitzer78_hii_radius_pc(1.5, 0.3, c_ionized_kms=10.5)
    assert state.spitzer78_velocity_kms == spitzer78_hii_velocity_kms(1.5, 0.3, c_ionized_kms=10.5)
    assert state.hosokawa_inutsuka06_radius_pc == hosokawa_inutsuka06_radius_pc(1.5, 0.3, c_ionized_kms=10.5)
    assert state.hosokawa_inutsuka06_radius_pc > state.spitzer78_radius_pc

    with pytest.raises(dataclasses.FrozenInstanceError):
        state.time_myr = 2.0  # type: ignore[misc]

    # Direct dataclass validation rejects invalid field values.
    with pytest.raises(ValueError, match="time_myr"):
        HIIRegionExpansionState(
            time_myr=-0.1,
            r_stromgren_pc=0.3,
            c_ionized_kms=11.4,
            spitzer78_radius_pc=1.0,
            spitzer78_velocity_kms=5.0,
            hosokawa_inutsuka06_radius_pc=1.1,
        )


def test_krumholz_matzner09_exact_pressure_equality() -> None:
    """Verify P_rad(r_ch) == P_gas(r_ch) to < 1e-12 across parameter combinations."""
    cases = (
        (1.0e49, DEFAULT_F_TRAP, DEFAULT_PHI_ION, DEFAULT_C_IONIZED_KMS, DEFAULT_MEAN_PHOTON_EV, DEFAULT_ALPHA_B_CM3_S),
        (1.0e51, 2.5, 0.73, 11.4, 18.0, 2.54e-13),
        (5.0e52, 1.0, 0.5, 13.0, 22.0, 2.59e-13),
        (3.0e48, 3.0, 0.9, 9.5, 15.0, 3.0e-13),
    )
    for q0, f_trap, phi_ion, c_i_kms, e_ev, alpha_b in cases:
        r_ch_pc = krumholz_matzner09_rch_pc(
            q0,
            f_trap=f_trap,
            phi_ion=phi_ion,
            c_ionized_kms=c_i_kms,
            mean_photon_ev=e_ev,
            alpha_b_cm3_s=alpha_b,
        )
        r_ch_cm = r_ch_pc * PC_CM
        e_ph_erg = e_ev * EV_ERG
        c_i_cm_s = c_i_kms * KM_CM

        p_rad = (f_trap * q0 * e_ph_erg) / (4.0 * math.pi * r_ch_cm * r_ch_cm * C_CM_S)
        n_h = math.sqrt((3.0 * phi_ion * q0) / (4.0 * math.pi * (r_ch_cm**3) * alpha_b))
        p_gas = MP_G * n_h * c_i_cm_s * c_i_cm_s

        assert math.isclose(p_rad, p_gas, rel_tol=1e-12, abs_tol=0.0)

        # Radiation pressure dominates inside r_ch; gas pressure dominates outside r_ch.
        for scale, expect_rad_dom in ((0.5, True), (2.0, False)):
            r_test = r_ch_cm * scale
            p_rad_test = (f_trap * q0 * e_ph_erg) / (4.0 * math.pi * r_test * r_test * C_CM_S)
            n_h_test = math.sqrt((3.0 * phi_ion * q0) / (4.0 * math.pi * (r_test**3) * alpha_b))
            p_gas_test = MP_G * n_h_test * c_i_cm_s * c_i_cm_s
            assert (p_rad_test > p_gas_test) is expect_rad_dom


def test_krumholz_matzner09_parameter_scalings() -> None:
    r0 = krumholz_matzner09_rch_pc(1.0e50)
    assert r0 > 0.0
    assert krumholz_matzner09_rch_pc(2.0e50) == pytest.approx(2.0 * r0, rel=1e-14)
    assert krumholz_matzner09_rch_pc(1.0e50, f_trap=2.0 * DEFAULT_F_TRAP) == pytest.approx(4.0 * r0, rel=1e-14)
    assert krumholz_matzner09_rch_pc(1.0e50, mean_photon_ev=2.0 * DEFAULT_MEAN_PHOTON_EV) == pytest.approx(
        4.0 * r0, rel=1e-14
    )
    assert krumholz_matzner09_rch_pc(1.0e50, alpha_b_cm3_s=2.0 * DEFAULT_ALPHA_B_CM3_S) == pytest.approx(
        2.0 * r0, rel=1e-14
    )
    assert krumholz_matzner09_rch_pc(1.0e50, phi_ion=2.0 * DEFAULT_PHI_ION) == pytest.approx(0.5 * r0, rel=1e-14)
    assert krumholz_matzner09_rch_pc(1.0e50, c_ionized_kms=2.0 * DEFAULT_C_IONIZED_KMS) == pytest.approx(
        r0 / 16.0, rel=1e-14
    )


def test_emission_measure_pc_cm6() -> None:
    assert emission_measure_pc_cm6(100.0, 2.0) == pytest.approx(2.0e4, rel=1e-15)
    assert emission_measure_pc_cm6(10, 5) == pytest.approx(500.0, rel=1e-15)
    # Quadratic in n_e, linear in path_length_pc.
    em0 = emission_measure_pc_cm6(50.0, 1.5)
    assert emission_measure_pc_cm6(100.0, 1.5) == pytest.approx(4.0 * em0, rel=1e-15)
    assert emission_measure_pc_cm6(50.0, 4.5) == pytest.approx(3.0 * em0, rel=1e-15)


def test_halpha_luminosity_from_q0_erg_s() -> None:
    q0 = 1.0e50
    l0 = halpha_luminosity_from_q0_erg_s(q0)
    assert l0 == pytest.approx(DEFAULT_C_HALPHA_ERG * q0, rel=1e-15)

    # Partial escape and dust absorption.
    l_att = halpha_luminosity_from_q0_erg_s(q0, f_esc=0.2, f_dust=0.3)
    assert l_att == pytest.approx(0.8 * 0.7 * l0, rel=1e-15)

    # Complete escape or complete dust absorption yields exactly 0.0.
    assert halpha_luminosity_from_q0_erg_s(q0, f_esc=1.0) == 0.0
    assert halpha_luminosity_from_q0_erg_s(q0, f_dust=1.0) == 0.0

    # Custom conversion coefficient.
    assert halpha_luminosity_from_q0_erg_s(q0, c_halpha_erg=1.4e-12) == pytest.approx(1.4e38, rel=1e-15)


def test_free_free_optical_depth_values_and_scalings() -> None:
    # At T = 10^4 K, nu = 1 GHz, EM = 10^7 pc cm^-6 -> tau_ff = 3.28.
    tau_ref = free_free_optical_depth(1.0, 1.0e7)
    assert tau_ref == pytest.approx(FREE_FREE_TAU_COEFF * 1.0e7, rel=1e-15)
    assert tau_ref > 1.0  # Optically thick ultracompact H II region at 1 GHz.

    # Optically thin at high radio frequency (e.g. 10 GHz).
    tau_10ghz = free_free_optical_depth(10.0, 1.0e7)
    assert tau_10ghz == pytest.approx(tau_ref * math.pow(10.0, -2.1), rel=1e-14)
    assert tau_10ghz < 0.1

    # Temperature scaling T^-1.35.
    tau_2e4 = free_free_optical_depth(1.0, 1.0e7, temp_k=2.0 * DEFAULT_TEMP_K)
    assert tau_2e4 == pytest.approx(tau_ref * math.pow(2.0, -1.35), rel=1e-14)

    # Linear in EM.
    assert free_free_optical_depth(5.0, 2.0e6) == pytest.approx(2.0 * free_free_optical_depth(5.0, 1.0e6), rel=1e-15)


@pytest.mark.parametrize(
    "bad_val",
    [math.nan, math.inf, -math.inf, True, False, _FakeBool_(), "1.0", None],
)
def test_non_finite_and_invalid_types_rejected(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        spitzer78_hii_radius_pc(bad_val, 1.0)
    with pytest.raises(ValueError):
        spitzer78_hii_radius_pc(1.0, bad_val)
    with pytest.raises(ValueError):
        spitzer78_hii_radius_pc(1.0, 1.0, c_ionized_kms=bad_val)
    with pytest.raises(ValueError):
        spitzer78_hii_velocity_kms(bad_val, 1.0)
    with pytest.raises(ValueError):
        hosokawa_inutsuka06_radius_pc(bad_val, 1.0)
    with pytest.raises(ValueError):
        krumholz_matzner09_rch_pc(bad_val)
    with pytest.raises(ValueError):
        emission_measure_pc_cm6(bad_val, 1.0)
    with pytest.raises(ValueError):
        emission_measure_pc_cm6(1.0, bad_val)
    with pytest.raises(ValueError):
        halpha_luminosity_from_q0_erg_s(bad_val)
    with pytest.raises(ValueError):
        halpha_luminosity_from_q0_erg_s(1.0e50, f_esc=bad_val)
    with pytest.raises(ValueError):
        halpha_luminosity_from_q0_erg_s(1.0e50, f_dust=bad_val)
    with pytest.raises(ValueError):
        free_free_optical_depth(bad_val, 1.0e5)
    with pytest.raises(ValueError):
        free_free_optical_depth(1.4, bad_val)
    with pytest.raises(ValueError):
        free_free_optical_depth(1.4, 1.0e5, temp_k=bad_val)


def test_domain_bounds_rejected() -> None:
    # Negative time_myr.
    with pytest.raises(ValueError, match="time_myr"):
        spitzer78_hii_radius_pc(-0.1, 1.0)
    with pytest.raises(ValueError, match="time_myr"):
        spitzer78_hii_velocity_kms(-0.1, 1.0)
    with pytest.raises(ValueError, match="time_myr"):
        hosokawa_inutsuka06_radius_pc(-0.1, 1.0)
    with pytest.raises(ValueError, match="time_myr"):
        hii_expansion_state(-0.1, 1.0)

    # Non-positive strictly positive parameters.
    for bad in (0.0, -1.0):
        with pytest.raises(ValueError, match="r_stromgren_pc"):
            spitzer78_hii_radius_pc(1.0, bad)
        with pytest.raises(ValueError, match="c_ionized_kms"):
            spitzer78_hii_radius_pc(1.0, 1.0, c_ionized_kms=bad)
        with pytest.raises(ValueError, match="r_stromgren_pc"):
            spitzer78_hii_velocity_kms(1.0, bad)
        with pytest.raises(ValueError, match="r_stromgren_pc"):
            hosokawa_inutsuka06_radius_pc(1.0, bad)
        with pytest.raises(ValueError, match="q0_photons_s"):
            krumholz_matzner09_rch_pc(bad)
        with pytest.raises(ValueError, match="f_trap"):
            krumholz_matzner09_rch_pc(1.0e50, f_trap=bad)
        with pytest.raises(ValueError, match="phi_ion"):
            krumholz_matzner09_rch_pc(1.0e50, phi_ion=bad)
        with pytest.raises(ValueError, match="c_ionized_kms"):
            krumholz_matzner09_rch_pc(1.0e50, c_ionized_kms=bad)
        with pytest.raises(ValueError, match="mean_photon_ev"):
            krumholz_matzner09_rch_pc(1.0e50, mean_photon_ev=bad)
        with pytest.raises(ValueError, match="alpha_b_cm3_s"):
            krumholz_matzner09_rch_pc(1.0e50, alpha_b_cm3_s=bad)
        with pytest.raises(ValueError, match="n_e_cm3"):
            emission_measure_pc_cm6(bad, 1.0)
        with pytest.raises(ValueError, match="path_length_pc"):
            emission_measure_pc_cm6(10.0, bad)
        with pytest.raises(ValueError, match="q0_photons_s"):
            halpha_luminosity_from_q0_erg_s(bad)
        with pytest.raises(ValueError, match="c_halpha_erg"):
            halpha_luminosity_from_q0_erg_s(1.0e50, c_halpha_erg=bad)
        with pytest.raises(ValueError, match="freq_ghz"):
            free_free_optical_depth(bad, 1.0e5)
        with pytest.raises(ValueError, match="emission_measure_pc_cm6"):
            free_free_optical_depth(1.4, bad)
        with pytest.raises(ValueError, match="temp_k"):
            free_free_optical_depth(1.4, 1.0e5, temp_k=bad)

    # Out-of-range fractions for f_esc and f_dust.
    for bad_frac in (-1.0e-6, -0.5, 1.0 + 1.0e-6, 2.0):
        with pytest.raises(ValueError, match="f_esc"):
            halpha_luminosity_from_q0_erg_s(1.0e50, f_esc=bad_frac)
        with pytest.raises(ValueError, match="f_dust"):
            halpha_luminosity_from_q0_erg_s(1.0e50, f_dust=bad_frac)
