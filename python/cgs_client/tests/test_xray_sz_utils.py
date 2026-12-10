"""Unit tests for pure-Python multi-messenger X-ray / SZ / FRB CGM diagnostics."""

from __future__ import annotations

import math

import pytest

from cgs_client.xray_sz_utils import (
    C_KMS,
    FARADAY_RM_COEFF,
    H_PLANCK_ERG_S,
    KB_ERG_K,
    KPC_CM,
    M_E_C2_ERG,
    SIGMA_T_CM2,
    T_CMB_K_DEFAULT,
    compton_y_increment,
    faraday_rm_rad_m2,
    frb_dm_pc_cm3,
    ksz_delta_t_uk,
    sz_delta_t_uk,
    sz_spectral_function_g,
    tolman_sb_dimming,
)


def test_compton_y_increment_reference_and_linearity() -> None:
    # Typical galaxy cluster core: n_e = 1e-3 cm^-3, T = 5e7 K, dl = 1000 kpc (1 Mpc).
    n_e = 1.0e-3
    temp_k = 5.0e7
    dl_kpc = 1000.0
    expected = (SIGMA_T_CM2 / M_E_C2_ERG) * n_e * KB_ERG_K * temp_k * (dl_kpc * KPC_CM)
    y_val = compton_y_increment(n_e, temp_k, dl_kpc)

    assert y_val == pytest.approx(expected, rel=1e-14)
    assert 1.7e-5 < y_val < 1.8e-5

    # Exact multilinearity in n_e, T, and dl.
    assert compton_y_increment(2.0 * n_e, temp_k, dl_kpc) == pytest.approx(2.0 * y_val, rel=1e-15)
    assert compton_y_increment(n_e, 3.0 * temp_k, dl_kpc) == pytest.approx(3.0 * y_val, rel=1e-15)
    assert compton_y_increment(n_e, temp_k, 0.5 * dl_kpc) == pytest.approx(0.5 * y_val, rel=1e-15)

    # Zero inputs produce exact zero.
    assert compton_y_increment(0.0, temp_k, dl_kpc) == 0.0
    assert compton_y_increment(n_e, 0.0, dl_kpc) == 0.0
    assert compton_y_increment(n_e, temp_k, 0.0) == 0.0


def test_sz_spectral_function_rayleigh_jeans_limit_and_null() -> None:
    # Exact Rayleigh-Jeans limit: g(x -> 0) = -2.
    assert sz_spectral_function_g(0.0) == -2.0
    assert sz_spectral_function_g(1.0e-6) == pytest.approx(-2.0, rel=1e-12)
    assert sz_spectral_function_g(1.0e-3) == pytest.approx(-2.0, rel=1e-8)

    # Exact tSZ null near 217.5 GHz for T_CMB = 2.7255 K.
    assert sz_spectral_function_g(217.0) < 0.0
    assert sz_spectral_function_g(218.0) > 0.0
    assert abs(sz_spectral_function_g(217.515)) < 1.0e-3

    # Decrement below null, increment above null, and strict monotonicity.
    freqs = (0.0, 30.0, 90.0, 150.0, 217.0, 218.0, 270.0, 353.0, 545.0, 857.0)
    g_vals = [sz_spectral_function_g(f) for f in freqs]
    for prev, curr in zip(g_vals, g_vals[1:]):
        assert curr > prev
    assert all(sz_spectral_function_g(f) < 0.0 for f in (30.0, 90.0, 150.0, 217.0))
    assert all(sz_spectral_function_g(f) > 0.0 for f in (218.0, 270.0, 353.0, 545.0))


def test_sz_spectral_function_branch_continuity_and_high_freq_stability() -> None:
    # Continuity across the small-x Taylor boundary (x = 1e-4).
    x_to_ghz = (KB_ERG_K * T_CMB_K_DEFAULT) / (H_PLANCK_ERG_S * 1.0e9)
    f_below = 0.9999e-4 * x_to_ghz
    f_above = 1.0001e-4 * x_to_ghz
    assert sz_spectral_function_g(f_below) == pytest.approx(sz_spectral_function_g(f_above), rel=1e-12)

    # Continuity across the large-x asymptotic boundary (x = 40).
    f_hi_below = 39.9999 * x_to_ghz
    f_hi_above = 40.0001 * x_to_ghz
    assert sz_spectral_function_g(f_hi_below) == pytest.approx(sz_spectral_function_g(f_hi_above), rel=1e-5)

    # Very high frequency must not overflow and must match asymptotic g(x) = x - 4.
    f_extreme = 1.0e5  # GHz (x ~ 1760)
    x_extreme = (H_PLANCK_ERG_S * (f_extreme * 1.0e9)) / (KB_ERG_K * T_CMB_K_DEFAULT)
    g_extreme = sz_spectral_function_g(f_extreme)
    assert math.isfinite(g_extreme)
    assert g_extreme == pytest.approx(x_extreme - 4.0, rel=1e-14)


def test_sz_delta_t_uk_physics_and_custom_t_cmb() -> None:
    y_cluster = 1.0e-4

    # Rayleigh-Jeans limit: Delta T = -2 * y * T_CMB * 1e6 uK.
    dt_rj = sz_delta_t_uk(y_cluster, 0.0)
    assert dt_rj == pytest.approx(-2.0 * y_cluster * T_CMB_K_DEFAULT * 1.0e6, rel=1e-15)

    # Decrement at 150 GHz, increment at 353 GHz.
    dt_150 = sz_delta_t_uk(y_cluster, 150.0)
    dt_353 = sz_delta_t_uk(y_cluster, 353.0)
    assert dt_150 < 0.0
    assert dt_353 > 0.0
    assert dt_150 == pytest.approx(
        sz_spectral_function_g(150.0) * y_cluster * T_CMB_K_DEFAULT * 1.0e6,
        rel=1e-15,
    )

    # Zero Compton-y returns positive +0.0 even when g(x) < 0.
    dt_zero = sz_delta_t_uk(0.0, 150.0)
    assert dt_zero == 0.0
    assert math.copysign(1.0, dt_zero) == 1.0

    # Custom T_CMB shifts the dimensionless frequency x proportionally.
    t_cmb_z1 = 2.0 * T_CMB_K_DEFAULT
    assert sz_spectral_function_g(300.0, t_cmb_k=t_cmb_z1) == pytest.approx(
        sz_spectral_function_g(150.0, t_cmb_k=T_CMB_K_DEFAULT),
        rel=1e-15,
    )
    assert sz_delta_t_uk(y_cluster, 300.0, t_cmb_k=t_cmb_z1) == pytest.approx(
        2.0 * dt_150,
        rel=1e-15,
    )


def test_ksz_delta_t_uk_odd_symmetry_and_reference() -> None:
    n_e = 1.0e-3
    v_los = 300.0  # km/s receding
    dl_kpc = 1000.0

    dt_receding = ksz_delta_t_uk(n_e, v_los, dl_kpc)
    dt_approaching = ksz_delta_t_uk(n_e, -v_los, dl_kpc)

    # Exact odd sign-symmetry under v_los -> -v_los.
    assert dt_receding < 0.0
    assert dt_approaching > 0.0
    assert dt_approaching == -dt_receding

    # Exact analytical formula check.
    expected = -SIGMA_T_CM2 * n_e * (dl_kpc * KPC_CM) * (v_los / C_KMS) * T_CMB_K_DEFAULT * 1.0e6
    assert dt_receding == pytest.approx(expected, rel=1e-15)

    # Zero velocity, density, or path length returns exact +0.0.
    for args in ((n_e, 0.0, dl_kpc), (0.0, v_los, dl_kpc), (n_e, v_los, 0.0)):
        val = ksz_delta_t_uk(*args)
        assert val == 0.0
        assert math.copysign(1.0, val) == 1.0


@pytest.mark.parametrize("z", [0.0, 0.25, 0.5, 1.0, 2.0, 5.0])
def test_frb_dm_pc_cm3_redshift_scaling(z: float) -> None:
    n_e = 2.5e-4
    dl_kpc = 200.0
    dm_z0 = frb_dm_pc_cm3(n_e, dl_kpc, redshift=0.0)
    dm_z = frb_dm_pc_cm3(n_e, dl_kpc, redshift=z)

    assert dm_z0 == pytest.approx(n_e * dl_kpc * 1.0e3, rel=1e-15)
    assert dm_z == pytest.approx(dm_z0 / (1.0 + z), rel=1e-15)


def test_frb_dm_pc_cm3_zero_cases() -> None:
    assert frb_dm_pc_cm3(0.0, 100.0, redshift=0.5) == 0.0
    assert frb_dm_pc_cm3(1.0e-3, 0.0, redshift=0.5) == 0.0


@pytest.mark.parametrize("z", [0.0, 0.25, 0.5, 1.0, 2.0, 5.0])
def test_faraday_rm_rad_m2_odd_symmetry_and_redshift_scaling(z: float) -> None:
    n_e = 1.0e-3
    b_los = 2.5  # uG
    dl_kpc = 100.0

    rm_z0 = faraday_rm_rad_m2(n_e, b_los, dl_kpc, redshift=0.0)
    rm_pos = faraday_rm_rad_m2(n_e, b_los, dl_kpc, redshift=z)
    rm_neg = faraday_rm_rad_m2(n_e, -b_los, dl_kpc, redshift=z)

    # Exact odd sign-symmetry under B_parallel -> -B_parallel.
    assert rm_pos > 0.0
    assert rm_neg < 0.0
    assert rm_neg == -rm_pos

    # Exact (1+z)^-2 redshift scaling and formula match.
    assert rm_z0 == pytest.approx(FARADAY_RM_COEFF * n_e * b_los * dl_kpc * 1.0e3, rel=1e-15)
    assert rm_pos == pytest.approx(rm_z0 / ((1.0 + z) ** 2), rel=1e-15)

    # Multi-messenger RM / DM ratio identity: RM / DM = 0.812 * B_los / (1 + z).
    dm_obs = frb_dm_pc_cm3(n_e, dl_kpc, redshift=z)
    assert rm_pos / dm_obs == pytest.approx((FARADAY_RM_COEFF * b_los) / (1.0 + z), rel=1e-15)


def test_faraday_rm_rad_m2_zero_cases() -> None:
    for args in ((0.0, 1.5, 100.0), (1.0e-3, 0.0, 100.0), (1.0e-3, -1.5, 0.0)):
        val = faraday_rm_rad_m2(*args, redshift=0.5)
        assert val == 0.0
        assert math.copysign(1.0, val) == 1.0


def test_tolman_sb_dimming_exact_values_and_monotonicity() -> None:
    assert tolman_sb_dimming(0.0) == 1.0
    assert tolman_sb_dimming(1.0) == pytest.approx(1.0 / 16.0, rel=1e-15)
    assert tolman_sb_dimming(2.0) == pytest.approx(1.0 / 81.0, rel=1e-15)
    assert tolman_sb_dimming(3.0) == pytest.approx(1.0 / 256.0, rel=1e-15)
    assert tolman_sb_dimming(9.0) == pytest.approx(1.0e-4, rel=1e-15)

    zs = (0.0, 0.1, 0.5, 1.0, 2.0, 6.0, 10.0)
    vals = [tolman_sb_dimming(z) for z in zs]
    for prev, curr in zip(vals, vals[1:]):
        assert 0.0 < curr < prev


def test_integer_inputs_accepted() -> None:
    assert compton_y_increment(1, 1000000, 10) > 0.0
    assert sz_spectral_function_g(150, t_cmb_k=3) < 0.0
    assert sz_delta_t_uk(1, 150, t_cmb_k=3) < 0.0
    assert ksz_delta_t_uk(1, 100, 10, t_cmb_k=3) < 0.0
    assert frb_dm_pc_cm3(1, 10, redshift=1) == pytest.approx(5000.0, rel=1e-15)
    assert faraday_rm_rad_m2(1, 2, 10, redshift=1) == pytest.approx(0.812 * 5000.0, rel=1e-15)
    assert tolman_sb_dimming(1) == pytest.approx(0.0625, rel=1e-15)


def test_non_finite_negative_and_boolean_input_guards() -> None:
    non_finite = (float("nan"), float("inf"), float("-inf"))

    # compton_y_increment
    for bad in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="n_e_cm3"):
            compton_y_increment(bad, 1.0e7, 100.0)
        with pytest.raises(ValueError, match="temp_k"):
            compton_y_increment(1.0e-3, bad, 100.0)
        with pytest.raises(ValueError, match="dl_kpc"):
            compton_y_increment(1.0e-3, 1.0e7, bad)

    # sz_spectral_function_g & sz_delta_t_uk
    for bad in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="freq_ghz"):
            sz_spectral_function_g(bad)
        with pytest.raises(ValueError, match="compton_y"):
            sz_delta_t_uk(bad, 150.0)
    for bad_tcmb in (0.0, -2.7255, *non_finite):
        with pytest.raises(ValueError, match="t_cmb_k"):
            sz_spectral_function_g(150.0, t_cmb_k=bad_tcmb)
        with pytest.raises(ValueError, match="t_cmb_k"):
            sz_delta_t_uk(1.0e-4, 150.0, t_cmb_k=bad_tcmb)

    # ksz_delta_t_uk
    for bad in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="n_e_cm3"):
            ksz_delta_t_uk(bad, 100.0, 10.0)
        with pytest.raises(ValueError, match="dl_kpc"):
            ksz_delta_t_uk(1.0e-3, 100.0, bad)
    for bad_v in non_finite:
        with pytest.raises(ValueError, match="v_los_kms"):
            ksz_delta_t_uk(1.0e-3, bad_v, 10.0)
    for bad_tcmb in (0.0, -1.0, *non_finite):
        with pytest.raises(ValueError, match="t_cmb_k"):
            ksz_delta_t_uk(1.0e-3, 100.0, 10.0, t_cmb_k=bad_tcmb)

    # frb_dm_pc_cm3
    for bad in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="n_e_cm3"):
            frb_dm_pc_cm3(bad, 10.0)
        with pytest.raises(ValueError, match="dl_kpc"):
            frb_dm_pc_cm3(1.0e-3, bad)
        with pytest.raises(ValueError, match="redshift"):
            frb_dm_pc_cm3(1.0e-3, 10.0, redshift=bad)

    # faraday_rm_rad_m2
    for bad in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="n_e_cm3"):
            faraday_rm_rad_m2(bad, 1.0, 10.0)
        with pytest.raises(ValueError, match="dl_kpc"):
            faraday_rm_rad_m2(1.0e-3, 1.0, bad)
        with pytest.raises(ValueError, match="redshift"):
            faraday_rm_rad_m2(1.0e-3, 1.0, 10.0, redshift=bad)
    for bad_b in non_finite:
        with pytest.raises(ValueError, match="b_los_ug"):
            faraday_rm_rad_m2(1.0e-3, bad_b, 10.0)

    # tolman_sb_dimming
    for bad in (-0.01, *non_finite):
        with pytest.raises(ValueError, match="redshift"):
            tolman_sb_dimming(bad)

    # Boolean and non-real type rejection across all functions.
    for bad_type in (True, False, "1.0", None, 1 + 2j):
        with pytest.raises(ValueError, match="n_e_cm3"):
            compton_y_increment(bad_type, 1.0e7, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="freq_ghz"):
            sz_spectral_function_g(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="compton_y"):
            sz_delta_t_uk(bad_type, 150.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="v_los_kms"):
            ksz_delta_t_uk(1.0e-3, bad_type, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="redshift"):
            frb_dm_pc_cm3(1.0e-3, 10.0, redshift=bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="b_los_ug"):
            faraday_rm_rad_m2(1.0e-3, bad_type, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="redshift"):
            tolman_sb_dimming(bad_type)  # type: ignore[arg-type]
