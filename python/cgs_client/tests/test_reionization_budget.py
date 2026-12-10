"""Unit tests for pure-Python EoR photon budget and mean-free-path utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import reionization_budget as rb


class _FakeNumpyBool:
    """Minimal stand-in mimicking ``numpy.bool_`` without importing numpy."""

    __name__ = "bool_"


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# igm_recombination_time_gyr
# ---------------------------------------------------------------------------


def test_igm_recombination_time_z6_canonical_range() -> None:
    t_rec = rb.igm_recombination_time_gyr(6.0)
    assert 0.9 <= t_rec <= 1.2
    assert math.isclose(t_rec, 0.936, rel_tol=2.0e-2)


def test_igm_recombination_time_scaling_clumping_and_redshift() -> None:
    t_base = rb.igm_recombination_time_gyr(6.0, clumping_factor_c=3.0)
    t_double_c = rb.igm_recombination_time_gyr(6.0, clumping_factor_c=6.0)
    assert math.isclose(t_double_c, 0.5 * t_base, rel_tol=1.0e-12)

    t_z3 = rb.igm_recombination_time_gyr(3.0)
    t_z7 = rb.igm_recombination_time_gyr(7.0)
    # ((1 + 7) / (1 + 3))^-3 = 2^-3 = 1/8
    assert math.isclose(t_z7 / t_z3, math.pow(4.0 / 8.0, 3.0), rel_tol=1.0e-12)


def test_igm_recombination_time_scaling_temp_baryon_and_composition() -> None:
    t_1e4 = rb.igm_recombination_time_gyr(6.0, temp_k=1.0e4)
    t_2e4 = rb.igm_recombination_time_gyr(6.0, temp_k=2.0e4)
    assert math.isclose(t_2e4 / t_1e4, math.pow(2.0, 0.7), rel_tol=1.0e-12)

    t_ob_lo = rb.igm_recombination_time_gyr(6.0, omega_b_h2=0.02)
    t_ob_hi = rb.igm_recombination_time_gyr(6.0, omega_b_h2=0.04)
    assert math.isclose(t_ob_hi / t_ob_lo, 0.5, rel_tol=1.0e-12)

    t_pure_h = rb.igm_recombination_time_gyr(6.0, x_h=0.76, y_he=0.0)
    t_with_he = rb.igm_recombination_time_gyr(6.0, x_h=0.76, y_he=0.24)
    chi_e = 1.0 + 0.24 / (4.0 * 0.76)
    assert math.isclose(t_pure_h / t_with_he, chi_e, rel_tol=1.0e-12)


def test_igm_recombination_time_zero_redshift() -> None:
    t_z0 = rb.igm_recombination_time_gyr(0.0)
    t_z6 = rb.igm_recombination_time_gyr(6.0)
    assert math.isclose(t_z0 / t_z6, 7.0**3, rel_tol=1.0e-12)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"redshift": -0.1},
        {"redshift": float("nan")},
        {"redshift": float("inf")},
        {"redshift": True},
        {"redshift": _FakeNumpyBool()},
        {"redshift": "6.0"},
        {"redshift": 6.0, "clumping_factor_c": 0.0},
        {"redshift": 6.0, "clumping_factor_c": -1.0},
        {"redshift": 6.0, "clumping_factor_c": False},
        {"redshift": 6.0, "temp_k": 0.0},
        {"redshift": 6.0, "temp_k": -1.0e4},
        {"redshift": 6.0, "temp_k": float("inf")},
        {"redshift": 6.0, "omega_b_h2": 0.0},
        {"redshift": 6.0, "omega_b_h2": -0.02},
        {"redshift": 6.0, "x_h": 0.0},
        {"redshift": 6.0, "x_h": -0.5},
        {"redshift": 6.0, "y_he": -0.01},
        {"redshift": 6.0, "x_h": 0.8, "y_he": 0.25},
    ],
)
def test_igm_recombination_time_validation(kwargs: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        rb.igm_recombination_time_gyr(**kwargs)


# ---------------------------------------------------------------------------
# madau99_critical_emissivity_s_mpc3
# ---------------------------------------------------------------------------


def test_madau99_critical_emissivity_z6_canonical_range() -> None:
    n_dot_crit = rb.madau99_critical_emissivity_s_mpc3(6.0)
    log10_val = math.log10(n_dot_crit)
    assert 50.2 <= log10_val <= 50.6


def test_madau99_critical_emissivity_scaling_and_consistency() -> None:
    nd_c3 = rb.madau99_critical_emissivity_s_mpc3(6.0, clumping_factor_c=3.0)
    nd_c9 = rb.madau99_critical_emissivity_s_mpc3(6.0, clumping_factor_c=9.0)
    assert math.isclose(nd_c9 / nd_c3, 3.0, rel_tol=1.0e-12)

    nd_z3 = rb.madau99_critical_emissivity_s_mpc3(3.0)
    nd_z7 = rb.madau99_critical_emissivity_s_mpc3(7.0)
    assert math.isclose(nd_z7 / nd_z3, math.pow(8.0 / 4.0, 3.0), rel_tol=1.0e-12)

    nd_1e4 = rb.madau99_critical_emissivity_s_mpc3(6.0, temp_k=1.0e4)
    nd_2e4 = rb.madau99_critical_emissivity_s_mpc3(6.0, temp_k=2.0e4)
    assert math.isclose(nd_2e4 / nd_1e4, math.pow(2.0, -0.7), rel_tol=1.0e-12)

    # Exact identity: n_dot_crit * t_rec = n_H_comov
    t_rec_s = rb.igm_recombination_time_gyr(6.0) * rb.GYR_S
    n_h_comov = (
        rb.X_H_DEFAULT
        * rb.OMEGA_B_H2_DEFAULT
        * rb.RHO_CRIT_H2_G_CM3
        / rb.M_P_G
        * (rb.MPC_CM**3)
    )
    assert math.isclose(nd_c3 * t_rec_s, n_h_comov, rel_tol=1.0e-12)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"redshift": -1.0},
        {"redshift": True},
        {"redshift": 6.0, "clumping_factor_c": 0.0},
        {"redshift": 6.0, "temp_k": float("nan")},
        {"redshift": 6.0, "x_h": 0.9, "y_he": 0.2},
    ],
)
def test_madau99_critical_emissivity_validation(kwargs: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        rb.madau99_critical_emissivity_s_mpc3(**kwargs)


# ---------------------------------------------------------------------------
# ionizing_emissivity_from_uv_s_mpc3
# ---------------------------------------------------------------------------


def test_robertson15_emissivity_canonical_and_linear_scaling() -> None:
    rho_uv = 1.0e26
    log10_xi = 25.2
    f_esc = 0.2

    n_dot = rb.ionizing_emissivity_from_uv_s_mpc3(rho_uv, log10_xi, f_esc)
    expected = f_esc * math.pow(10.0, log10_xi) * rho_uv
    assert math.isclose(n_dot, expected, rel_tol=1.0e-12)
    # Canonical z=6 star-forming galaxies exceed the Madau+99 critical threshold
    assert n_dot > rb.madau99_critical_emissivity_s_mpc3(6.0)

    # Linear in f_esc
    assert math.isclose(
        rb.ionizing_emissivity_from_uv_s_mpc3(rho_uv, log10_xi, 0.4),
        2.0 * n_dot,
        rel_tol=1.0e-12,
    )
    # Linear in rho_uv
    assert math.isclose(
        rb.ionizing_emissivity_from_uv_s_mpc3(3.0 * rho_uv, log10_xi, f_esc),
        3.0 * n_dot,
        rel_tol=1.0e-12,
    )
    # Exact decade scaling in log10(xi_ion)
    assert math.isclose(
        rb.ionizing_emissivity_from_uv_s_mpc3(rho_uv, log10_xi + 1.0, f_esc),
        10.0 * n_dot,
        rel_tol=1.0e-12,
    )


def test_robertson15_emissivity_boundaries() -> None:
    assert rb.ionizing_emissivity_from_uv_s_mpc3(1.0e26, 25.2, 0.0) == 0.0
    assert rb.ionizing_emissivity_from_uv_s_mpc3(0.0, 25.2, 0.2) == 0.0
    assert math.isclose(
        rb.ionizing_emissivity_from_uv_s_mpc3(1.0e26, 25.0, 1.0),
        1.0e51,
        rel_tol=1.0e-12,
    )


@pytest.mark.parametrize(
    ("rho_uv", "log10_xi", "f_esc"),
    [
        (-1.0e25, 25.2, 0.2),
        (float("nan"), 25.2, 0.2),
        (float("inf"), 25.2, 0.2),
        (True, 25.2, 0.2),
        (1.0e26, float("nan"), 0.2),
        (1.0e26, float("inf"), 0.2),
        (1.0e26, False, 0.2),
        (1.0e26, 400.0, 0.2),
        (1.0e26, 25.2, -0.01),
        (1.0e26, 25.2, 1.01),
        (1.0e26, 25.2, True),
        (1.0e26, 25.2, float("nan")),
        ("1e26", 25.2, 0.2),
    ],
)
def test_robertson15_emissivity_validation(
    rho_uv: Any,
    log10_xi: Any,
    f_esc: Any,
) -> None:
    with pytest.raises(ValueError):
        rb.ionizing_emissivity_from_uv_s_mpc3(rho_uv, log10_xi, f_esc)


# ---------------------------------------------------------------------------
# worseck14_ionizing_mfp_pmpc
# ---------------------------------------------------------------------------


def test_worseck14_mfp_exact_anchor_and_steep_decline() -> None:
    assert rb.worseck14_ionizing_mfp_pmpc(4.0) == 37.0

    mfp_23 = rb.worseck14_ionizing_mfp_pmpc(2.3)
    mfp_30 = rb.worseck14_ionizing_mfp_pmpc(3.0)
    mfp_40 = rb.worseck14_ionizing_mfp_pmpc(4.0)
    mfp_50 = rb.worseck14_ionizing_mfp_pmpc(5.0)
    mfp_55 = rb.worseck14_ionizing_mfp_pmpc(5.5)

    assert mfp_23 > mfp_30 > mfp_40 > mfp_50 > mfp_55 > 0.0
    assert math.isclose(mfp_55, 37.0 * math.pow(6.5 / 5.0, -5.4), rel_tol=1.0e-12)
    assert math.isclose(mfp_50 / mfp_30, math.pow(6.0 / 4.0, -5.4), rel_tol=1.0e-12)


@pytest.mark.parametrize(
    "bad_z",
    [
        -1.0,
        0.0,
        2.2999,
        5.5001,
        6.0,
        float("nan"),
        float("inf"),
        float("-inf"),
        True,
        False,
        _FakeNumpyBool(),
        "4.0",
        None,
    ],
)
def test_worseck14_mfp_validation(bad_z: Any) -> None:
    with pytest.raises(ValueError):
        rb.worseck14_ionizing_mfp_pmpc(bad_z)


# ---------------------------------------------------------------------------
# uvb_gamma_from_emissivity_and_mfp_s
# ---------------------------------------------------------------------------


def test_uvb_gamma_z4_physical_benchmark_and_scaling() -> None:
    mfp_z4 = rb.worseck14_ionizing_mfp_pmpc(4.0)
    n_dot = 6.0e50

    gamma_z4 = rb.uvb_gamma_from_emissivity_and_mfp_s(n_dot, mfp_z4, 4.0)
    # Typical z=4 UVB photoionization rate is ~1e-12 s^-1
    assert 5.0e-13 <= gamma_z4 <= 2.0e-12

    # Strictly proportional to n_dot_ion
    assert math.isclose(
        rb.uvb_gamma_from_emissivity_and_mfp_s(2.5 * n_dot, mfp_z4, 4.0),
        2.5 * gamma_z4,
        rel_tol=1.0e-12,
    )
    # Strictly proportional to mfp_pmpc
    assert math.isclose(
        rb.uvb_gamma_from_emissivity_and_mfp_s(n_dot, 0.5 * mfp_z4, 4.0),
        0.5 * gamma_z4,
        rel_tol=1.0e-12,
    )
    # Strictly proportional to (1 + z)^3
    gamma_z1 = rb.uvb_gamma_from_emissivity_and_mfp_s(n_dot, mfp_z4, 1.0)
    assert math.isclose(gamma_z4 / gamma_z1, math.pow(5.0 / 2.0, 3.0), rel_tol=1.0e-12)


def test_uvb_gamma_spectral_factor_and_zero_limits() -> None:
    n_dot = 1.0e51
    mfp = 37.0
    z = 4.0

    # At beta_nhi = 1.0, alpha_bg == alpha_s and spectral factor is alpha_s / (alpha_s + 3)
    gamma_unfiltered = rb.uvb_gamma_from_emissivity_and_mfp_s(
        n_dot,
        mfp,
        z,
        alpha_s=2.0,
        beta_nhi=1.0,
    )
    expected_unfiltered = (
        rb.LYMAN_LIMIT_CROSS_SECTION_CM2
        * (2.0 / 5.0)
        * (n_dot * (5.0**3) / (rb.MPC_CM**3))
        * (mfp * rb.MPC_CM)
    )
    assert math.isclose(gamma_unfiltered, expected_unfiltered, rel_tol=1.0e-12)

    # Hardening from beta_nhi = 1.3 increases Gamma_HI by (alpha_s + 3) / (alpha_bg + 3)
    gamma_filtered = rb.uvb_gamma_from_emissivity_and_mfp_s(
        n_dot,
        mfp,
        z,
        alpha_s=2.0,
        beta_nhi=1.3,
    )
    assert math.isclose(gamma_filtered / gamma_unfiltered, 5.0 / 4.1, rel_tol=1.0e-12)

    # Zero emissivity or zero mean free path gives zero Gamma_HI
    assert rb.uvb_gamma_from_emissivity_and_mfp_s(0.0, mfp, z) == 0.0
    assert rb.uvb_gamma_from_emissivity_and_mfp_s(n_dot, 0.0, z) == 0.0


@pytest.mark.parametrize(
    "kwargs",
    [
        {"n_dot_ion_s_mpc3": -1.0, "mfp_pmpc": 37.0, "redshift": 4.0},
        {"n_dot_ion_s_mpc3": float("nan"), "mfp_pmpc": 37.0, "redshift": 4.0},
        {"n_dot_ion_s_mpc3": True, "mfp_pmpc": 37.0, "redshift": 4.0},
        {"n_dot_ion_s_mpc3": 1.0e51, "mfp_pmpc": -5.0, "redshift": 4.0},
        {"n_dot_ion_s_mpc3": 1.0e51, "mfp_pmpc": False, "redshift": 4.0},
        {"n_dot_ion_s_mpc3": 1.0e51, "mfp_pmpc": 37.0, "redshift": -0.5},
        {"n_dot_ion_s_mpc3": 1.0e51, "mfp_pmpc": 37.0, "redshift": float("inf")},
        {"n_dot_ion_s_mpc3": 1.0e51, "mfp_pmpc": 37.0, "redshift": 4.0, "alpha_s": 0.0},
        {"n_dot_ion_s_mpc3": 1.0e51, "mfp_pmpc": 37.0, "redshift": 4.0, "alpha_s": -1.0},
        {"n_dot_ion_s_mpc3": 1.0e51, "mfp_pmpc": 37.0, "redshift": 4.0, "beta_nhi": 0.0},
        {"n_dot_ion_s_mpc3": 1.0e51, "mfp_pmpc": 37.0, "redshift": 4.0, "beta_nhi": -0.5},
        # alpha_bg + 3 = 1.0 - 3*(2.5 - 1) + 3 = -0.5 <= 0
        {
            "n_dot_ion_s_mpc3": 1.0e51,
            "mfp_pmpc": 37.0,
            "redshift": 4.0,
            "alpha_s": 1.0,
            "beta_nhi": 2.5,
        },
        # Exact pole: alpha_bg + 3 = 1.0 - 3*(7/3 - 1) + 3 = 0.0
        {
            "n_dot_ion_s_mpc3": 1.0e51,
            "mfp_pmpc": 37.0,
            "redshift": 4.0,
            "alpha_s": 1.0,
            "beta_nhi": 7.0 / 3.0,
        },
    ],
)
def test_uvb_gamma_validation(kwargs: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        rb.uvb_gamma_from_emissivity_and_mfp_s(**kwargs)


# ---------------------------------------------------------------------------
# Module API sanity
# ---------------------------------------------------------------------------


def test_public_all_exports_exist() -> None:
    for symbol in rb.__all__:
        assert hasattr(rb, symbol), f"Missing exported symbol: {symbol}"
