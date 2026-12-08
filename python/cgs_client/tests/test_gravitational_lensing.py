"""Unit tests for pure-Python gravitational lensing utilities (cgs_client.gravitational_lensing)."""

from __future__ import annotations

import math
from fractions import Fraction

import pytest

from cgs_client import gravitational_lensing as gl
from cgs_client.gravitational_lensing import (
    ARCSEC_PER_RAD,
    C_KMS,
    G_KPC_KMS2_MSUN,
    KPC_PER_MPC,
    critical_surface_density_msun_kpc2,
    nfw_convergence_kappa,
    nfw_tangential_shear,
    point_mass_einstein_radius_arcsec,
    sis_einstein_radius_arcsec,
    sis_magnification,
)


def _simpson(func: object, a: float, b: float, n: int = 2000) -> float:
    """Composite Simpson's rule for independent numerical verification."""
    assert callable(func)
    assert n % 2 == 0
    h = (b - a) / n
    total = float(func(a)) + float(func(b))
    for i in range(1, n):
        weight = 4.0 if i % 2 == 1 else 2.0
        total += weight * float(func(a + i * h))
    return total * (h / 3.0)


# ---------------------------------------------------------------------------
# Critical surface density
# ---------------------------------------------------------------------------


def test_critical_surface_density_reference_and_scaling() -> None:
    # D_l = 1000 Mpc, D_s = 1500 Mpc, D_ls = 750 Mpc -> D_s / (D_l D_ls) = 2e-3 Mpc^-1
    sigma_crit = critical_surface_density_msun_kpc2(1000.0, 1500.0, 750.0)
    expected = ((C_KMS * C_KMS) / (4.0 * math.pi * G_KPC_KMS2_MSUN)) * (1500.0 / (KPC_PER_MPC * 1000.0 * 750.0))
    assert math.isclose(sigma_crit, expected, rel_tol=1e-14)
    # Canonical textbook order of magnitude (~3.326e9 Msun kpc^-2 = 3326 Msun pc^-2)
    assert math.isclose(sigma_crit, 3.3258e9, rel_tol=1e-3)

    # Linear / inverse scaling in distances
    assert math.isclose(
        critical_surface_density_msun_kpc2(1000.0, 3000.0, 750.0),
        2.0 * sigma_crit,
        rel_tol=1e-14,
    )
    assert math.isclose(
        critical_surface_density_msun_kpc2(2000.0, 1500.0, 750.0),
        0.5 * sigma_crit,
        rel_tol=1e-14,
    )
    assert math.isclose(
        critical_surface_density_msun_kpc2(1000.0, 1500.0, 1500.0),
        0.5 * sigma_crit,
        rel_tol=1e-14,
    )


def test_critical_surface_density_allows_high_z_da_turnover() -> None:
    # In flat FLRW, D_A(z) turns over near z ~ 1.6, so D_l > D_s is physical.
    val = critical_surface_density_msun_kpc2(1750.0, 1400.0, 800.0)
    assert math.isfinite(val) and val > 0.0


# ---------------------------------------------------------------------------
# Point-mass Einstein radius
# ---------------------------------------------------------------------------


def test_point_mass_einstein_radius_microlensing_and_sigma_crit_identity() -> None:
    # Galactic bulge microlensing: M = 1 Msun, D_l = 4 kpc, D_s = 8 kpc, D_ls = 4 kpc
    # Famous benchmark: theta_E ~ 1.009 mas = 1.009e-3 arcsec
    theta_e = point_mass_einstein_radius_arcsec(1.0, 0.004, 0.008, 0.004)
    assert math.isclose(theta_e, 1.009e-3, rel_tol=2e-3)

    # Fundamental identity: pi * (D_l * theta_E)^2 * Sigma_crit == M
    mass = 3.5e11
    d_l, d_s, d_ls = 900.0, 1600.0, 850.0
    theta_e_rad = point_mass_einstein_radius_arcsec(mass, d_l, d_s, d_ls) / ARCSEC_PER_RAD
    sigma_crit = critical_surface_density_msun_kpc2(d_l, d_s, d_ls)
    r_e_kpc = (d_l * KPC_PER_MPC) * theta_e_rad
    enclosed_mass = math.pi * r_e_kpc * r_e_kpc * sigma_crit
    assert math.isclose(enclosed_mass, mass, rel_tol=1e-13)


def test_point_mass_einstein_radius_scaling_laws() -> None:
    base = point_mass_einstein_radius_arcsec(1.0e11, 1000.0, 2000.0, 1000.0)
    # theta_E proportional to M^(1/2)
    assert math.isclose(
        point_mass_einstein_radius_arcsec(4.0e11, 1000.0, 2000.0, 1000.0),
        2.0 * base,
        rel_tol=1e-14,
    )
    assert math.isclose(
        point_mass_einstein_radius_arcsec(9.0e11, 1000.0, 2000.0, 1000.0),
        3.0 * base,
        rel_tol=1e-14,
    )
    # Distance scaling: proportional to sqrt(D_ls / (D_l * D_s))
    assert math.isclose(
        point_mass_einstein_radius_arcsec(1.0e11, 1000.0, 2000.0, 4000.0),
        2.0 * base,
        rel_tol=1e-14,
    )
    assert math.isclose(
        point_mass_einstein_radius_arcsec(1.0e11, 4000.0, 2000.0, 1000.0),
        0.5 * base,
        rel_tol=1e-14,
    )


# ---------------------------------------------------------------------------
# SIS Einstein radius and magnification
# ---------------------------------------------------------------------------


def test_sis_einstein_radius_benchmark_and_scaling() -> None:
    # Canonical galaxy-scale benchmark: sigma_v = 220 km/s, D_ls / D_s = 1 -> ~1.396 arcsec
    theta_e = sis_einstein_radius_arcsec(220.0, 1000.0, 1000.0)
    assert math.isclose(theta_e, 1.396, rel_tol=1e-3)

    # Exact sigma_v^2 scaling
    assert math.isclose(
        sis_einstein_radius_arcsec(440.0, 1000.0, 1000.0),
        4.0 * theta_e,
        rel_tol=1e-14,
    )
    assert math.isclose(
        sis_einstein_radius_arcsec(110.0, 1000.0, 1000.0),
        0.25 * theta_e,
        rel_tol=1e-14,
    )
    # Linear in D_ls / D_s
    assert math.isclose(
        sis_einstein_radius_arcsec(220.0, 2000.0, 1000.0),
        0.5 * theta_e,
        rel_tol=1e-14,
    )


def test_sis_magnification_values_parity_symmetry_and_limits() -> None:
    theta_e = 1.5
    # Outside Einstein ring: positive parity, mu > 1
    assert math.isclose(sis_magnification(2.0 * theta_e, theta_e), 2.0, rel_tol=1e-14)
    assert math.isclose(sis_magnification(3.0 * theta_e, theta_e), 1.5, rel_tol=1e-14)
    # Inside Einstein ring: negative parity, mu < 0
    assert math.isclose(sis_magnification(0.5 * theta_e, theta_e), -1.0, rel_tol=1e-14)
    assert math.isclose(sis_magnification(0.25 * theta_e, theta_e), -1.0 / 3.0, rel_tol=1e-14)
    # Even symmetry: mu(-theta) == mu(+theta)
    for theta in (0.3, 0.9, 2.1, 10.0):
        assert math.isclose(
            sis_magnification(-theta, theta_e),
            sis_magnification(theta, theta_e),
            rel_tol=1e-14,
        )
    # Asymptotic weak-lensing limit: mu -> 1 as |theta| -> inf
    assert math.isclose(sis_magnification(1.0e8, theta_e), 1.0, rel_tol=1e-7)
    assert math.isclose(sis_magnification(-1.0e12, theta_e), 1.0, rel_tol=1e-11)
    # Close to pole (outside tolerance) remains finite and large with correct sign
    assert math.isclose(sis_magnification(theta_e * (1.0 + 1.0e-6), theta_e), 1.0e6 + 1.0, rel_tol=1e-6)
    assert math.isclose(sis_magnification(theta_e * (1.0 - 1.0e-6), theta_e), -(1.0e6 - 1.0), rel_tol=1e-6)


def test_sis_magnification_pole_and_origin_guards() -> None:
    with pytest.raises(ValueError, match="pole"):
        sis_magnification(1.5, 1.5)
    with pytest.raises(ValueError, match="pole"):
        sis_magnification(-1.5, 1.5)
    # Floating-point rounding at |theta| == theta_E
    with pytest.raises(ValueError, match="pole"):
        sis_magnification(0.1 + 0.2, 0.3)
    with pytest.raises(ValueError, match="non-zero"):
        sis_magnification(0.0, 1.5)


# ---------------------------------------------------------------------------
# NFW convergence kappa(x) and tangential shear gamma_t(x)
# ---------------------------------------------------------------------------


def test_nfw_exact_values_at_unity() -> None:
    kappa_s = 0.42
    assert math.isclose(nfw_convergence_kappa(1.0, kappa_s), (2.0 / 3.0) * kappa_s, rel_tol=1e-15)
    expected_gamma_1 = (10.0 / 3.0 + 4.0 * math.log(0.5)) * kappa_s
    assert math.isclose(nfw_tangential_shear(1.0, kappa_s), expected_gamma_1, rel_tol=1e-15)


@pytest.mark.parametrize("eps", [1.0e-3, 1.0e-6, 1.0e-9, 1.0e-12])
def test_nfw_continuity_across_x_equals_1(eps: float) -> None:
    kappa_s = 1.25
    k_minus = nfw_convergence_kappa(1.0 - eps, kappa_s)
    k_one = nfw_convergence_kappa(1.0, kappa_s)
    k_plus = nfw_convergence_kappa(1.0 + eps, kappa_s)

    # Strictly monotonic across x = 1: k(1 - eps) > k(1) > k(1 + eps)
    assert k_minus > k_one > k_plus
    # First derivative of kappa at x = 1 is d/dx [2 kappa_s (1/3 - u/5 + ...)]|_{x=1}
    # = 2 kappa_s * (-1/5) * (2x)|_{x=1} = -4/5 * kappa_s
    expected_dk_dx = -0.8 * kappa_s
    assert math.isclose(k_minus, k_one - expected_dk_dx * eps, rel_tol=1e-2 * eps + 1e-11)
    assert math.isclose(k_plus, k_one + expected_dk_dx * eps, rel_tol=1e-2 * eps + 1e-11)
    # Midpoint average equals k_one to O(eps^2) -> no cancellation jump!
    assert math.isclose(0.5 * (k_minus + k_plus), k_one, rel_tol=max(10.0 * eps * eps, 1e-14))

    g_minus = nfw_tangential_shear(1.0 - eps, kappa_s)
    g_one = nfw_tangential_shear(1.0, kappa_s)
    g_plus = nfw_tangential_shear(1.0 + eps, kappa_s)

    assert g_minus > g_one > g_plus
    assert math.isclose(0.5 * (g_minus + g_plus), g_one, rel_tol=max(20.0 * eps * eps, 1e-14))


def test_nfw_continuity_across_taylor_analytic_splice() -> None:
    # Splice is at |x^2 - 1| = 1e-2 -> x_lo = sqrt(0.99), x_hi = sqrt(1.01)
    kappa_s = 0.85
    delta = 1.0e-9
    for x_edge in (math.sqrt(0.99), math.sqrt(1.01)):
        k_left = nfw_convergence_kappa(x_edge - delta, kappa_s)
        k_right = nfw_convergence_kappa(x_edge + delta, kappa_s)
        assert math.isclose(k_left, k_right, rel_tol=1e-7)

        g_left = nfw_tangential_shear(x_edge - delta, kappa_s)
        g_right = nfw_tangential_shear(x_edge + delta, kappa_s)
        assert math.isclose(g_left, g_right, rel_tol=1e-7)


def test_nfw_closed_form_matches_wright_brainerd_2000() -> None:
    kappa_s = 0.35

    # x < 1: Wright & Brainerd (2000) Eq. (11) & (14) with arctanh(sqrt((1-x)/(1+x)))
    x_lt = 0.4
    s = math.sqrt(1.0 - x_lt * x_lt)
    atanh_term = math.atanh(math.sqrt((1.0 - x_lt) / (1.0 + x_lt)))
    expected_k_lt = (2.0 * kappa_s / (x_lt * x_lt - 1.0)) * (1.0 - (2.0 / s) * atanh_term)
    expected_g_lt = kappa_s * (
        (8.0 * atanh_term) / (x_lt * x_lt * s)
        + (4.0 / (x_lt * x_lt)) * math.log(0.5 * x_lt)
        - 2.0 / (x_lt * x_lt - 1.0)
        + (4.0 * atanh_term) / ((x_lt * x_lt - 1.0) * s)
    )
    assert math.isclose(nfw_convergence_kappa(x_lt, kappa_s), expected_k_lt, rel_tol=1e-13)
    assert math.isclose(nfw_tangential_shear(x_lt, kappa_s), expected_g_lt, rel_tol=1e-13)

    # x > 1: Wright & Brainerd (2000) Eq. (11) & (14) with arctan(sqrt((x-1)/(x+1)))
    x_gt = 2.5
    t = math.sqrt(x_gt * x_gt - 1.0)
    atan_term = math.atan(math.sqrt((x_gt - 1.0) / (x_gt + 1.0)))
    expected_k_gt = (2.0 * kappa_s / (x_gt * x_gt - 1.0)) * (1.0 - (2.0 / t) * atan_term)
    expected_g_gt = kappa_s * (
        (8.0 * atan_term) / (x_gt * x_gt * t)
        + (4.0 / (x_gt * x_gt)) * math.log(0.5 * x_gt)
        - 2.0 / (x_gt * x_gt - 1.0)
        + (4.0 * atan_term) / ((x_gt * x_gt - 1.0) * t)
    )
    assert math.isclose(nfw_convergence_kappa(x_gt, kappa_s), expected_k_gt, rel_tol=1e-13)
    assert math.isclose(nfw_tangential_shear(x_gt, kappa_s), expected_g_gt, rel_tol=1e-13)


def test_nfw_shear_matches_integral_of_convergence() -> None:
    # Verify axisymmetric identity: gamma_t(x) = (2/x^2) * int_0^x x' kappa(x') dx' - kappa(x)
    # Integrate over [a, b] using Simpson's rule for a = 1e-6 (contribution from [0, a] is O(a^2 ln(1/a)) < 1e-10)
    kappa_s = 0.7
    for x in (0.5, 1.0, 2.0):
        integral = _simpson(lambda xp: xp * nfw_convergence_kappa(xp, kappa_s), 1.0e-6, x, n=4000)
        mean_kappa_num = (2.0 / (x * x)) * integral
        gamma_num = mean_kappa_num - nfw_convergence_kappa(x, kappa_s)
        assert math.isclose(nfw_tangential_shear(x, kappa_s), gamma_num, rel_tol=1e-6)


def test_nfw_asymptotics_monotonicity_and_zero_kappa_s() -> None:
    kappa_s = 0.5
    # Small-x limit: gamma_t(x) -> kappa_s cleanly without cancellation blowup
    assert math.isclose(nfw_tangential_shear(1.0e-4, kappa_s), kappa_s, rel_tol=1e-6)
    assert math.isclose(nfw_tangential_shear(1.0e-8, kappa_s), kappa_s, rel_tol=1e-12)
    assert math.isclose(nfw_convergence_kappa(1.0e-6, kappa_s), 2.0 * kappa_s * (math.log(2.0e6) - 1.0), rel_tol=1e-10)

    # Large-x asymptotic decay: kappa(x) ~ 2 kappa_s / x^2
    x_big = 1.0e4
    assert math.isclose(nfw_convergence_kappa(x_big, kappa_s), 2.0 * kappa_s / (x_big * x_big), rel_tol=1e-3)
    expected_gamma_big = (4.0 * kappa_s / (x_big * x_big)) * (math.log(0.5 * x_big) - 0.5)
    assert math.isclose(nfw_tangential_shear(x_big, kappa_s), expected_gamma_big, rel_tol=1e-3)

    # Monotonically decreasing profiles
    xs = [0.05, 0.2, 0.5, 0.99, 1.0, 1.01, 2.0, 5.0, 20.0]
    kappas = [nfw_convergence_kappa(x, kappa_s) for x in xs]
    gammas = [nfw_tangential_shear(x, kappa_s) for x in xs]
    assert all(a > b > 0.0 for a, b in zip(kappas, kappas[1:]))
    assert all(a > b > 0.0 for a, b in zip(gammas, gammas[1:]))

    # Zero characteristic convergence returns exact 0.0
    assert nfw_convergence_kappa(1.0, 0.0) == 0.0
    assert nfw_tangential_shear(1.0, 0.0) == 0.0


# ---------------------------------------------------------------------------
# Strict input validation (booleans, non-finite, signs, types)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), 0.0, -1.0, "1.0", None])
def test_strict_positive_input_guards(bad: object) -> None:
    with pytest.raises(ValueError):
        critical_surface_density_msun_kpc2(bad, 1500.0, 750.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        critical_surface_density_msun_kpc2(1000.0, bad, 750.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        critical_surface_density_msun_kpc2(1000.0, 1500.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        point_mass_einstein_radius_arcsec(bad, 1000.0, 1500.0, 750.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        point_mass_einstein_radius_arcsec(1.0e11, bad, 1500.0, 750.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        point_mass_einstein_radius_arcsec(1.0e11, 1000.0, bad, 750.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        point_mass_einstein_radius_arcsec(1.0e11, 1000.0, 1500.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        sis_einstein_radius_arcsec(bad, 1500.0, 750.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        sis_einstein_radius_arcsec(220.0, bad, 750.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        sis_einstein_radius_arcsec(220.0, 1500.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        sis_magnification(2.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        nfw_convergence_kappa(bad, 0.5)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nfw_tangential_shear(bad, 0.5)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), -1e-6, "0.5", None])
def test_strict_non_negative_kappa_s_guards(bad: object) -> None:
    with pytest.raises(ValueError):
        nfw_convergence_kappa(1.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nfw_tangential_shear(1.0, bad)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), float("-inf"), "2.0", None])
def test_strict_sis_magnification_theta_guards(bad: object) -> None:
    with pytest.raises(ValueError):
        sis_magnification(bad, 1.0)  # type: ignore[arg-type]


def test_accepts_int_and_fraction_reals_and_exports_all() -> None:
    assert critical_surface_density_msun_kpc2(1000, 1500, 750) > 0.0
    assert math.isclose(
        nfw_convergence_kappa(Fraction(1, 1), Fraction(3, 2)),
        1.0,
        rel_tol=1e-15,
    )
    assert math.isclose(sis_magnification(2, 1), 2.0, rel_tol=1e-15)
    for name in gl.__all__:
        assert hasattr(gl, name)
