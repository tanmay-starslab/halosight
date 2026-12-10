"""Unit tests for pure-Python galaxy-galaxy weak lensing utilities (cgs_client.weak_lensing)."""

from __future__ import annotations

import math
from fractions import Fraction

import pytest

from cgs_client import gravitational_lensing as gl
from cgs_client import weak_lensing as wl
from cgs_client.weak_lensing import (
    G_KPC_KMS2_MSUN,
    PC2_PER_KPC2,
    PC_PER_KPC,
    nfw_excess_surface_density_msun_pc2,
    reduced_shear,
    shape_noise_delta_sigma_err_msun_pc2,
    sis_excess_surface_density_msun_pc2,
    tangential_shear_from_delta_sigma,
)


# ---------------------------------------------------------------------------
# SIS excess surface density Delta-Sigma(R)
# ---------------------------------------------------------------------------


def test_sis_excess_surface_density_benchmark_and_scaling() -> None:
    # Milky Way / L* galaxy benchmark: sigma_v = 200 km/s at R = 100 kpc
    # Delta_Sigma = sigma_v^2 / (2 G R) / 1e6 ~ 46.50 Msun pc^-2
    ds = sis_excess_surface_density_msun_pc2(100.0, 200.0)
    expected = ((200.0 * 200.0) / (2.0 * G_KPC_KMS2_MSUN * 100.0)) / PC2_PER_KPC2
    assert math.isclose(ds, expected, rel_tol=1e-14)
    assert math.isclose(ds, 46.50, rel_tol=1e-3)

    # Exact R^-1 scaling
    assert math.isclose(
        sis_excess_surface_density_msun_pc2(50.0, 200.0),
        2.0 * ds,
        rel_tol=1e-14,
    )
    assert math.isclose(
        sis_excess_surface_density_msun_pc2(400.0, 200.0),
        0.25 * ds,
        rel_tol=1e-14,
    )

    # Exact sigma_v^2 scaling
    assert math.isclose(
        sis_excess_surface_density_msun_pc2(100.0, 400.0),
        4.0 * ds,
        rel_tol=1e-14,
    )
    assert math.isclose(
        sis_excess_surface_density_msun_pc2(100.0, 100.0),
        0.25 * ds,
        rel_tol=1e-14,
    )


def test_sis_delta_sigma_consistency_with_einstein_radius() -> None:
    # At the physical Einstein radius R_E = D_l * theta_E of an SIS lens,
    # kappa(R_E) = Sigma(R_E) / Sigma_crit = Delta_Sigma(R_E) / Sigma_crit = 1/2.
    sigma_v = 220.0
    d_l_mpc, d_s_mpc, d_ls_mpc = 900.0, 1600.0, 850.0
    theta_e_rad = gl.sis_einstein_radius_arcsec(sigma_v, d_s_mpc, d_ls_mpc) / gl.ARCSEC_PER_RAD
    r_e_kpc = (d_l_mpc * gl.KPC_PER_MPC) * theta_e_rad
    sigma_crit_pc2 = gl.critical_surface_density_msun_kpc2(d_l_mpc, d_s_mpc, d_ls_mpc) / PC2_PER_KPC2
    ds_re = sis_excess_surface_density_msun_pc2(r_e_kpc, sigma_v)
    gamma_t_re = tangential_shear_from_delta_sigma(ds_re, sigma_crit_pc2)
    assert math.isclose(gamma_t_re, 0.5, rel_tol=1e-13)


# ---------------------------------------------------------------------------
# NFW excess surface density Delta-Sigma(R)
# ---------------------------------------------------------------------------


def test_nfw_exact_value_at_scale_radius() -> None:
    m200c = 1.0e12
    r200c = 200.0
    c = 10.0
    r_s = r200c / c  # 20 kpc
    f_c = math.log1p(c) - c / (1.0 + c)
    rs_rhos_pc2 = (m200c / (4.0 * math.pi * r_s * r_s * f_c)) / PC2_PER_KPC2
    expected = rs_rhos_pc2 * (10.0 / 3.0 + 4.0 * math.log(0.5))

    got = nfw_excess_surface_density_msun_pc2(r_s, m200c, r200c, c)
    assert math.isclose(got, expected, rel_tol=1e-14)
    assert got > 0.0


@pytest.mark.parametrize("eps", [1.0e-3, 1.0e-6, 1.0e-9, 1.0e-12])
def test_nfw_smooth_continuity_across_x_equals_1(eps: float) -> None:
    m200c = 5.0e13
    r200c = 750.0
    c = 6.0
    r_s = r200c / c

    ds_minus = nfw_excess_surface_density_msun_pc2(r_s * (1.0 - eps), m200c, r200c, c)
    ds_one = nfw_excess_surface_density_msun_pc2(r_s, m200c, r200c, c)
    ds_plus = nfw_excess_surface_density_msun_pc2(r_s * (1.0 + eps), m200c, r200c, c)

    # Strictly positive and monotonically declining across x = 1
    assert ds_minus > ds_one > ds_plus > 0.0
    # Midpoint average equals ds_one to O(eps^2) -> no removable-singularity jump
    assert math.isclose(0.5 * (ds_minus + ds_plus), ds_one, rel_tol=max(20.0 * eps * eps, 1e-13))


def test_nfw_continuity_across_taylor_analytic_splice() -> None:
    m200c = 1.0e14
    r200c = 1000.0
    c = 5.0
    r_s = r200c / c
    delta = 1.0e-9
    for x_edge in (math.sqrt(0.99), math.sqrt(1.01)):
        left = nfw_excess_surface_density_msun_pc2(r_s * (x_edge - delta), m200c, r200c, c)
        right = nfw_excess_surface_density_msun_pc2(r_s * (x_edge + delta), m200c, r200c, c)
        assert math.isclose(left, right, rel_tol=1e-7)


def test_nfw_positive_monotone_decline_and_asymptotics() -> None:
    m200c = 1.0e12
    r200c = 210.0
    c = 8.0
    r_s = r200c / c
    f_c = math.log1p(c) - c / (1.0 + c)
    rs_rhos_pc2 = (m200c / (4.0 * math.pi * r_s * r_s * f_c)) / PC2_PER_KPC2

    # Monotonic positive decline across 3+ decades in radius
    xs = [0.02, 0.1, 0.5, 0.99, 1.0, 1.01, 2.0, 5.0, 20.0, 50.0]
    vals = [nfw_excess_surface_density_msun_pc2(r_s * x, m200c, r200c, c) for x in xs]
    assert all(a > b > 0.0 for a, b in zip(vals, vals[1:]))

    # Small-x asymptotic limit: Delta_Sigma(R) -> r_s * rho_s (in Msun pc^-2)
    assert math.isclose(
        nfw_excess_surface_density_msun_pc2(r_s * 1.0e-8, m200c, r200c, c),
        rs_rhos_pc2,
        rel_tol=1e-11,
    )

    # Large-x asymptotic limit: Delta_Sigma(x) ~ (4 r_s rho_s / x^2) * (ln(x/2) - 1/2)
    x_big = 1.0e4
    expected_big = (4.0 * rs_rhos_pc2 / (x_big * x_big)) * (math.log(0.5 * x_big) - 0.5)
    assert math.isclose(
        nfw_excess_surface_density_msun_pc2(r_s * x_big, m200c, r200c, c),
        expected_big,
        rel_tol=1e-3,
    )

    # Linear mass scaling
    ds_base = nfw_excess_surface_density_msun_pc2(50.0, m200c, r200c, c)
    assert math.isclose(
        nfw_excess_surface_density_msun_pc2(50.0, 3.0 * m200c, r200c, c),
        3.0 * ds_base,
        rel_tol=1e-14,
    )

    # Small-concentration Taylor branch (c < 1e-4) remains finite and positive
    ds_low_c = nfw_excess_surface_density_msun_pc2(100.0, m200c, r200c, 1.0e-5)
    assert math.isfinite(ds_low_c) and ds_low_c > 0.0


def test_nfw_delta_sigma_matches_gravitational_lensing_nfw_tangential_shear() -> None:
    # Exact cross-module consistency:
    # gamma_t(x) = Delta_Sigma(R) / Sigma_crit == gl.nfw_tangential_shear(x, kappa_s)
    m200c = 2.5e13
    r200c = 600.0
    c = 5.5
    r_s = r200c / c
    f_c = math.log1p(c) - c / (1.0 + c)
    rs_rhos_kpc2 = m200c / (4.0 * math.pi * r_s * r_s * f_c)

    sigma_crit_kpc2 = gl.critical_surface_density_msun_kpc2(900.0, 1700.0, 950.0)
    sigma_crit_pc2 = sigma_crit_kpc2 / PC2_PER_KPC2
    kappa_s = rs_rhos_kpc2 / sigma_crit_kpc2

    for x in (1.0e-7, 0.05, 0.4, 0.999999, 1.0, 1.000001, 2.5, 15.0):
        r_kpc = r_s * x
        ds_pc2 = nfw_excess_surface_density_msun_pc2(r_kpc, m200c, r200c, c)
        gamma_from_wl = tangential_shear_from_delta_sigma(ds_pc2, sigma_crit_pc2)
        gamma_from_gl = gl.nfw_tangential_shear(x, kappa_s)
        assert math.isclose(gamma_from_wl, gamma_from_gl, rel_tol=1e-13)


# ---------------------------------------------------------------------------
# Reduced shear & tangential shear
# ---------------------------------------------------------------------------


def test_reduced_shear_weak_field_and_exact_values() -> None:
    # Exact weak-field limit: g -> gamma_t as kappa -> 0
    gamma_t = 0.015
    assert reduced_shear(gamma_t, 0.0) == gamma_t
    assert math.isclose(reduced_shear(gamma_t, 1.0e-8), gamma_t, rel_tol=1e-7)

    # Exact formula g = gamma_t / (1 - kappa) across positive, negative (void), and >1 kappa
    assert math.isclose(reduced_shear(0.2, 0.2), 0.25, rel_tol=1e-15)
    assert math.isclose(reduced_shear(-0.05, -0.25), -0.04, rel_tol=1e-15)
    assert math.isclose(reduced_shear(0.3, 1.5), -0.6, rel_tol=1e-15)
    assert reduced_shear(0.0, 0.3) == 0.0


def test_reduced_shear_pole_guard() -> None:
    with pytest.raises(ValueError, match="pole"):
        reduced_shear(0.1, 1.0)
    with pytest.raises(ValueError, match="pole"):
        reduced_shear(0.1, 1.0 + 1.0e-13)
    with pytest.raises(ValueError, match="pole"):
        reduced_shear(0.1, 1.0 - 1.0e-13)


def test_tangential_shear_from_delta_sigma_values() -> None:
    assert math.isclose(tangential_shear_from_delta_sigma(35.0, 3500.0), 0.01, rel_tol=1e-15)
    assert tangential_shear_from_delta_sigma(0.0, 3500.0) == 0.0
    assert math.isclose(tangential_shear_from_delta_sigma(-17.5, 3500.0), -0.005, rel_tol=1e-15)


# ---------------------------------------------------------------------------
# Shape-noise uncertainty
# ---------------------------------------------------------------------------


def test_shape_noise_delta_sigma_err_scaling_and_forecast() -> None:
    # Rubin/Euclid-like bin: sigma_e = 0.3, N_pairs = 1e6, Sigma_crit = 3000 Msun pc^-2
    # -> sigma_Delta_Sigma = 3000 * 0.3 / 1000 = 0.9 Msun pc^-2
    err = shape_noise_delta_sigma_err_msun_pc2(0.3, 1_000_000, 3000.0)
    assert math.isclose(err, 0.9, rel_tol=1e-14)

    # Exact N^(-1/2) scaling
    assert math.isclose(
        shape_noise_delta_sigma_err_msun_pc2(0.3, 4_000_000, 3000.0),
        0.5 * err,
        rel_tol=1e-14,
    )
    assert math.isclose(
        shape_noise_delta_sigma_err_msun_pc2(0.3, 250_000, 3000.0),
        2.0 * err,
        rel_tol=1e-14,
    )

    # Linear in sigma_e and sigma_crit; noiseless limit sigma_e = 0 -> 0.0
    assert math.isclose(
        shape_noise_delta_sigma_err_msun_pc2(0.6, 1_000_000, 3000.0),
        2.0 * err,
        rel_tol=1e-14,
    )
    assert math.isclose(
        shape_noise_delta_sigma_err_msun_pc2(0.3, 1_000_000, 6000.0),
        2.0 * err,
        rel_tol=1e-14,
    )
    assert shape_noise_delta_sigma_err_msun_pc2(0.0, 1_000_000, 3000.0) == 0.0


# ---------------------------------------------------------------------------
# Strict input validation (booleans, non-finite, signs, types)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), 0.0, -1.0, "1.0", None])
def test_strict_positive_input_guards(bad: object) -> None:
    with pytest.raises(ValueError):
        sis_excess_surface_density_msun_pc2(bad, 200.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        sis_excess_surface_density_msun_pc2(100.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        nfw_excess_surface_density_msun_pc2(bad, 1.0e12, 200.0, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nfw_excess_surface_density_msun_pc2(50.0, bad, 200.0, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nfw_excess_surface_density_msun_pc2(50.0, 1.0e12, bad, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nfw_excess_surface_density_msun_pc2(50.0, 1.0e12, 200.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        tangential_shear_from_delta_sigma(50.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        shape_noise_delta_sigma_err_msun_pc2(0.3, 1000, bad)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), "0.1", None])
def test_strict_finite_real_guards(bad: object) -> None:
    with pytest.raises(ValueError):
        reduced_shear(bad, 0.1)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        reduced_shear(0.1, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        tangential_shear_from_delta_sigma(bad, 3000.0)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), -1.0e-6, "0.3", None])
def test_strict_non_negative_sigma_e_guards(bad: object) -> None:
    with pytest.raises(ValueError):
        shape_noise_delta_sigma_err_msun_pc2(bad, 1000, 3000.0)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad", [True, False, 0, -10, 10.5, 10.0, float("nan"), float("inf"), "100", None])
def test_strict_positive_int_n_source_pairs_guards(bad: object) -> None:
    with pytest.raises(ValueError):
        shape_noise_delta_sigma_err_msun_pc2(0.3, bad, 3000.0)  # type: ignore[arg-type]


def test_accepts_int_and_fraction_reals_and_exports_all() -> None:
    assert sis_excess_surface_density_msun_pc2(100, 200) > 0.0
    assert nfw_excess_surface_density_msun_pc2(Fraction(20, 1), 10**12, 200, 10) > 0.0
    assert math.isclose(reduced_shear(Fraction(1, 5), Fraction(1, 5)), 0.25, rel_tol=1e-15)
    assert math.isclose(tangential_shear_from_delta_sigma(30, 3000), 0.01, rel_tol=1e-15)
    assert math.isclose(
        shape_noise_delta_sigma_err_msun_pc2(Fraction(3, 10), 100, 3000),
        90.0,
        rel_tol=1e-14,
    )
    assert PC_PER_KPC == 1_000.0
    assert PC2_PER_KPC2 == 1_000_000.0
    for name in wl.__all__:
        assert hasattr(wl, name)
