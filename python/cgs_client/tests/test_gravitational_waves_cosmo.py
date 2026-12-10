"""Tests for ``cgs_client.gravitational_waves_cosmo``."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import units
from cgs_client.gravitational_waves_cosmo import (
    AU_CM,
    C_CM_S,
    DEFAULT_SIGMA_V_PEC_KMS,
    GM_SUN_CGS,
    G_CGS,
    MPC_CM,
    PC_CM,
    R_SUN_GEOM_CM,
    T_SUN_S,
    GWInspiralSummary,
    StandardSirenH0Result,
    chirp_mass_msun,
    gw_inclination_amplitudes,
    gw_inspiral_df_dt_hz_s,
    gw_inspiral_summary,
    gw_strain_amplitude_h0,
    gw_time_to_coalescence_s,
    redshifted_chirp_mass_msun,
    standard_siren_h0_kms_mpc,
    standard_siren_h0_summary,
    symmetric_mass_ratio,
)

# ---------------------------------------------------------------------------
# Constants consistency
# ---------------------------------------------------------------------------


def test_constants_match_units_module() -> None:
    assert C_CM_S == units.C_CM_S
    assert G_CGS == units.G_CGS
    assert AU_CM == units.AU_CM
    assert PC_CM == units.PC_CM
    assert MPC_CM == units.MPC_CM
    assert math.isclose(GM_SUN_CGS, units.G_CGS * units.MSUN_G, rel_tol=1e-14)
    assert math.isclose(T_SUN_S, 4.9254909476e-6, rel_tol=1e-9)
    assert math.isclose(R_SUN_GEOM_CM, 1.4766250381e5, rel_tol=1e-9)
    assert math.isclose(R_SUN_GEOM_CM / C_CM_S, T_SUN_S, rel_tol=1e-15)


# ---------------------------------------------------------------------------
# Chirp mass & symmetric mass ratio
# ---------------------------------------------------------------------------


def test_equal_mass_chirp_mass_and_eta() -> None:
    for m in (1.0, 1.4, 10.0, 30.0):
        mc = chirp_mass_msun(m, m)
        eta = symmetric_mass_ratio(m, m)
        assert math.isclose(mc, (2.0 ** (-0.2)) * m, rel_tol=1e-14)
        assert math.isclose(eta, 0.25, rel_tol=1e-15)


def test_gw170817_chirp_mass() -> None:
    mc = chirp_mass_msun(1.365, 1.365)
    assert math.isclose(mc, 1.1883015, rel_tol=1e-5)
    assert abs(mc - 1.188) < 5e-4


def test_gw150914_chirp_mass() -> None:
    mc = chirp_mass_msun(36.0, 29.0)
    assert math.isclose(mc, 28.0955558, rel_tol=1e-6)


def test_chirp_mass_and_eta_symmetry_and_identities() -> None:
    pairs = [(1.4, 1.2), (36.0, 29.0), (100.0, 1.0), (1e6, 1e4)]
    for m1, m2 in pairs:
        assert math.isclose(chirp_mass_msun(m1, m2), chirp_mass_msun(m2, m1), rel_tol=1e-15)
        assert math.isclose(symmetric_mass_ratio(m1, m2), symmetric_mass_ratio(m2, m1), rel_tol=1e-15)

        eta = symmetric_mass_ratio(m1, m2)
        assert 0.0 < eta <= 0.25
        mc = chirp_mass_msun(m1, m2)
        assert math.isclose(mc, (m1 + m2) * (eta**0.6), rel_tol=1e-14)

        scale = 3.7
        assert math.isclose(chirp_mass_msun(scale * m1, scale * m2), scale * mc, rel_tol=1e-14)


def test_chirp_mass_and_eta_overflow_safe() -> None:
    huge = 1.0e200
    assert math.isclose(symmetric_mass_ratio(huge, huge), 0.25, rel_tol=1e-15)
    assert math.isclose(chirp_mass_msun(huge, huge), (2.0 ** (-0.2)) * huge, rel_tol=1e-14)


# ---------------------------------------------------------------------------
# Redshifted chirp mass
# ---------------------------------------------------------------------------


def test_redshifted_chirp_mass() -> None:
    assert redshifted_chirp_mass_msun(1.188, 0.0) == pytest.approx(1.188, rel=1e-15)
    assert redshifted_chirp_mass_msun(28.1, 0.09) == pytest.approx(28.1 * 1.09, rel=1e-15)
    assert redshifted_chirp_mass_msun(10.0, 2.0) == pytest.approx(30.0, rel=1e-15)


# ---------------------------------------------------------------------------
# Chirping rate df/dt and time to coalescence t_c(f)
# ---------------------------------------------------------------------------


def test_tc_and_df_dt_exact_identity() -> None:
    for mc in (1.188, 10.0, 30.6, 1.0e5):
        for f_gw in (0.01, 10.0, 30.0, 100.0, 400.0):
            df_dt = gw_inspiral_df_dt_hz_s(mc, f_gw)
            tc = gw_time_to_coalescence_s(mc, f_gw)
            assert math.isclose(tc, (3.0 / 8.0) * f_gw / df_dt, rel_tol=1e-14)


def test_tc_derivative_matches_negative_inverse_df_dt() -> None:
    mc = 1.188
    f_gw = 50.0
    eps = 1.0e-5 * f_gw
    dtc_df_num = (gw_time_to_coalescence_s(mc, f_gw + eps) - gw_time_to_coalescence_s(mc, f_gw - eps)) / (2.0 * eps)
    expected = -1.0 / gw_inspiral_df_dt_hz_s(mc, f_gw)
    assert math.isclose(dtc_df_num, expected, rel_tol=1e-8)


def test_gw170817_time_to_coalescence() -> None:
    # GW170817 (M_c = 1.188 M_sun) at f = 30 Hz merges in ~56 s (~67 s at 28 Hz)
    tc_30 = gw_time_to_coalescence_s(1.188, 30.0)
    assert 50.0 < tc_30 < 65.0
    assert math.isclose(tc_30, 55.8767, rel_tol=1e-3)

    tc_28 = gw_time_to_coalescence_s(1.188, 28.0)
    assert 60.0 < tc_28 < 75.0


def test_df_dt_and_tc_power_law_scalings() -> None:
    mc = 10.0
    f_gw = 40.0
    df0 = gw_inspiral_df_dt_hz_s(mc, f_gw)
    tc0 = gw_time_to_coalescence_s(mc, f_gw)

    assert math.isclose(gw_inspiral_df_dt_hz_s(2.0 * mc, f_gw) / df0, 2.0 ** (5.0 / 3.0), rel_tol=1e-14)
    assert math.isclose(gw_inspiral_df_dt_hz_s(mc, 2.0 * f_gw) / df0, 2.0 ** (11.0 / 3.0), rel_tol=1e-14)
    assert math.isclose(gw_time_to_coalescence_s(2.0 * mc, f_gw) / tc0, 2.0 ** (-5.0 / 3.0), rel_tol=1e-14)
    assert math.isclose(gw_time_to_coalescence_s(mc, 2.0 * f_gw) / tc0, 2.0 ** (-8.0 / 3.0), rel_tol=1e-14)


# ---------------------------------------------------------------------------
# Characteristic strain amplitude h0
# ---------------------------------------------------------------------------


def test_gw170817_strain_amplitude_h0() -> None:
    h0_100 = gw_strain_amplitude_h0(1.188, 40.0, 100.0)
    assert 5.0e-23 < h0_100 < 2.0e-22
    assert math.isclose(h0_100, 8.5313e-23, rel_tol=1e-3)

    h0_200 = gw_strain_amplitude_h0(1.188, 40.0, 200.0)
    assert 1.0e-22 < h0_200 < 2.0e-22


def test_strain_amplitude_scalings_and_equivalence() -> None:
    mc = 30.6
    dl = 410.0
    f_gw = 150.0
    h0 = gw_strain_amplitude_h0(mc, dl, f_gw)

    # Equivalent expression using T_SUN_S and C_CM_S
    h0_alt = (4.0 * C_CM_S / (dl * MPC_CM)) * ((mc * T_SUN_S) ** (5.0 / 3.0)) * ((math.pi * f_gw) ** (2.0 / 3.0))
    assert math.isclose(h0, h0_alt, rel_tol=1e-14)

    assert math.isclose(gw_strain_amplitude_h0(2.0 * mc, dl, f_gw) / h0, 2.0 ** (5.0 / 3.0), rel_tol=1e-14)
    assert math.isclose(gw_strain_amplitude_h0(mc, 2.0 * dl, f_gw) / h0, 0.5, rel_tol=1e-14)
    assert math.isclose(gw_strain_amplitude_h0(mc, dl, 2.0 * f_gw) / h0, 2.0 ** (2.0 / 3.0), rel_tol=1e-14)


# ---------------------------------------------------------------------------
# Inclination polarization factors
# ---------------------------------------------------------------------------


def test_inclination_amplitudes_cardinal_angles() -> None:
    assert gw_inclination_amplitudes(0.0) == (1.0, 1.0)
    assert gw_inclination_amplitudes(90.0) == (0.5, 0.0)
    a_plus_180, a_cross_180 = gw_inclination_amplitudes(180.0)
    assert math.isclose(a_plus_180, 1.0, rel_tol=1e-15)
    assert math.isclose(a_cross_180, -1.0, rel_tol=1e-15)


def test_inclination_amplitudes_symmetries_and_bounds() -> None:
    for deg in (0.0, 15.0, 30.0, 45.0, 60.0, 75.0, 90.0):
        ap1, ax1 = gw_inclination_amplitudes(deg)
        ap2, ax2 = gw_inclination_amplitudes(180.0 - deg)
        assert 0.5 <= ap1 <= 1.0
        assert -1.0 <= ax1 <= 1.0
        assert math.isclose(ap1, 0.5 * (1.0 + ax1 * ax1), rel_tol=1e-15)
        assert math.isclose(ap1, ap2, rel_tol=1e-14)
        assert math.isclose(ax1, -ax2, rel_tol=1e-14, abs_tol=1e-15)

    # 60 deg: cos(60) = 0.5 => A_+ = 0.625, A_x = 0.5
    ap60, ax60 = gw_inclination_amplitudes(60.0)
    assert math.isclose(ap60, 0.625, rel_tol=1e-14)
    assert math.isclose(ax60, 0.5, rel_tol=1e-14)


# ---------------------------------------------------------------------------
# Standard siren H0
# ---------------------------------------------------------------------------


def test_gw170817_standard_siren_h0() -> None:
    # Abbott et al. (2017, Nature, 551, 85): NGC 4993 v_H ~ 3017 km/s, D_L ~ 43.8 Mpc
    h0, sigma_h0 = standard_siren_h0_kms_mpc(3327.0, 310.0, 43.8)
    assert math.isclose(h0, 3017.0 / 43.8, rel_tol=1e-14)
    assert math.isclose(h0, 68.8812785, rel_tol=1e-5)
    assert math.isclose(sigma_h0, DEFAULT_SIGMA_V_PEC_KMS / 43.8, rel_tol=1e-14)


def test_standard_siren_h0_error_propagation() -> None:
    v_rec = 3327.0
    v_pec = 310.0
    dl = 43.8
    sig_v = 150.0
    sig_dl = 6.0
    h0, sigma_h0 = standard_siren_h0_kms_mpc(
        v_rec,
        v_pec,
        dl,
        sigma_v_pec_kms=sig_v,
        sigma_dl_mpc=sig_dl,
    )
    v_h = v_rec - v_pec
    expected_sigma = h0 * math.hypot(sig_v / v_h, sig_dl / dl)
    assert math.isclose(sigma_h0, expected_sigma, rel_tol=1e-14)

    # Zero uncertainties -> zero sigma_H0
    h0_exact, sig_zero = standard_siren_h0_kms_mpc(v_rec, v_pec, dl, sigma_v_pec_kms=0.0, sigma_dl_mpc=0.0)
    assert math.isclose(h0_exact, h0, rel_tol=1e-15)
    assert sig_zero == 0.0

    # Negative peculiar velocity is valid as long as v_rec > v_pec
    h0_neg, _ = standard_siren_h0_kms_mpc(2500.0, -200.0, 40.0)
    assert math.isclose(h0_neg, 2700.0 / 40.0, rel_tol=1e-15)


# ---------------------------------------------------------------------------
# Frozen dataclasses & summary builders
# ---------------------------------------------------------------------------


def test_gw_inspiral_summary_consistency_and_immutability() -> None:
    summary = gw_inspiral_summary(
        1.365,
        1.365,
        43.8,
        100.0,
        redshift=0.0099,
        inclination_deg=30.0,
    )
    assert isinstance(summary, GWInspiralSummary)
    assert summary.total_mass_msun == pytest.approx(2.73, rel=1e-15)
    assert summary.symmetric_mass_ratio == pytest.approx(0.25, rel=1e-15)
    assert summary.chirp_mass_source_msun == pytest.approx(chirp_mass_msun(1.365, 1.365), rel=1e-15)
    assert summary.chirp_mass_det_msun == pytest.approx(
        redshifted_chirp_mass_msun(summary.chirp_mass_source_msun, 0.0099),
        rel=1e-15,
    )
    assert summary.df_dt_hz_s == pytest.approx(
        gw_inspiral_df_dt_hz_s(summary.chirp_mass_det_msun, 100.0),
        rel=1e-15,
    )
    assert summary.time_to_coalescence_s == pytest.approx(
        gw_time_to_coalescence_s(summary.chirp_mass_det_msun, 100.0),
        rel=1e-15,
    )
    assert summary.strain_amplitude_h0 == pytest.approx(
        gw_strain_amplitude_h0(summary.chirp_mass_det_msun, 43.8, 100.0),
        rel=1e-15,
    )
    assert summary.h_plus_amplitude == pytest.approx(summary.strain_amplitude_h0 * summary.a_plus, rel=1e-15)
    assert summary.h_cross_amplitude == pytest.approx(summary.strain_amplitude_h0 * summary.a_cross, rel=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.redshift = 0.2  # type: ignore[misc]


def test_standard_siren_h0_summary_consistency_and_immutability() -> None:
    res = standard_siren_h0_summary(3327.0, 310.0, 43.8, sigma_v_pec_kms=150.0, sigma_dl_mpc=5.0)
    assert isinstance(res, StandardSirenH0Result)
    h0, sig_h0 = standard_siren_h0_kms_mpc(3327.0, 310.0, 43.8, sigma_v_pec_kms=150.0, sigma_dl_mpc=5.0)
    assert res.v_hubble_kms == pytest.approx(3017.0, rel=1e-15)
    assert res.h0_kms_mpc == pytest.approx(h0, rel=1e-15)
    assert res.sigma_h0_kms_mpc == pytest.approx(sig_h0, rel=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        res.h0_kms_mpc = 70.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict input validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.4", None])
def test_invalid_positive_inputs_rejected(bad: object) -> None:
    with pytest.raises(ValueError):
        chirp_mass_msun(bad, 1.4)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        chirp_mass_msun(1.4, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        symmetric_mass_ratio(bad, 1.4)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        redshifted_chirp_mass_msun(bad, 0.1)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gw_inspiral_df_dt_hz_s(bad, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gw_inspiral_df_dt_hz_s(1.2, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gw_time_to_coalescence_s(bad, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gw_time_to_coalescence_s(1.2, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gw_strain_amplitude_h0(bad, 40.0, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gw_strain_amplitude_h0(1.2, bad, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gw_strain_amplitude_h0(1.2, 40.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        standard_siren_h0_kms_mpc(3327.0, 310.0, bad)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_z", [-0.01, -1.0, math.nan, math.inf, -math.inf, True, False, "0.1", None])
def test_invalid_redshift_rejected(bad_z: object) -> None:
    with pytest.raises(ValueError):
        redshifted_chirp_mass_msun(1.2, bad_z)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_inc", [-0.1, 180.1, -90.0, 360.0, math.nan, math.inf, True, False, "30", None])
def test_invalid_inclination_rejected(bad_inc: object) -> None:
    with pytest.raises(ValueError):
        gw_inclination_amplitudes(bad_inc)  # type: ignore[arg-type]


def test_standard_siren_validation() -> None:
    # v_recession_kms <= v_peculiar_kms
    with pytest.raises(ValueError):
        standard_siren_h0_kms_mpc(300.0, 300.0, 40.0)
    with pytest.raises(ValueError):
        standard_siren_h0_kms_mpc(200.0, 300.0, 40.0)

    # Negative or invalid sigmas
    for bad_sig in (-1.0, math.nan, math.inf, True, False, "10"):
        with pytest.raises(ValueError):
            standard_siren_h0_kms_mpc(3327.0, 310.0, 43.8, sigma_v_pec_kms=bad_sig)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            standard_siren_h0_kms_mpc(3327.0, 310.0, 43.8, sigma_dl_mpc=bad_sig)  # type: ignore[arg-type]

    # Boolean velocities
    with pytest.raises(ValueError):
        standard_siren_h0_kms_mpc(True, 0.0, 40.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        standard_siren_h0_kms_mpc(3000.0, False, 40.0)  # type: ignore[arg-type]


def test_dataclass_post_init_validation() -> None:
    with pytest.raises(ValueError):
        StandardSirenH0Result(
            v_recession_kms=100.0,
            v_peculiar_kms=200.0,
            v_hubble_kms=100.0,
            luminosity_distance_mpc=40.0,
            sigma_v_pec_kms=150.0,
            sigma_dl_mpc=0.0,
            h0_kms_mpc=70.0,
            sigma_h0_kms_mpc=3.0,
        )
    with pytest.raises(ValueError):
        GWInspiralSummary(
            m1_msun=1.4,
            m2_msun=1.4,
            total_mass_msun=2.8,
            symmetric_mass_ratio=0.3,  # invalid > 0.25
            chirp_mass_source_msun=1.2,
            redshift=0.0,
            chirp_mass_det_msun=1.2,
            luminosity_distance_mpc=40.0,
            freq_gw_hz=100.0,
            inclination_deg=0.0,
            df_dt_hz_s=1.0,
            time_to_coalescence_s=1.0,
            strain_amplitude_h0=1e-22,
            a_plus=1.0,
            a_cross=1.0,
            h_plus_amplitude=1e-22,
            h_cross_amplitude=1e-22,
        )
