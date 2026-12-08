"""Unit tests for pure-Python CGM/IGM photoionization, recombination, Jeans, and self-shielding utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.photoionization import (
    C_CM_S,
    DEFAULT_FG_UNIVERSAL,
    DEFAULT_GAMMA_MONATOMIC,
    DEFAULT_MU_IONIZED,
    DEFAULT_X_H,
    G_CGS,
    KB_ERG_K,
    KPC_CM,
    LYMAN_LIMIT_CROSS_SECTION_CM2,
    MAX_RECOMBINATION_TEMP_K,
    MIN_RECOMBINATION_TEMP_K,
    MP_G,
    MSUN_G,
    RAHMATI13_ALPHA_1,
    RAHMATI13_ALPHA_2,
    RAHMATI13_BETA,
    RAHMATI13_F,
    RAHMATI13_N_SSH_REF_CM3,
    RAHMATI13_SIGMA_BAR_REF_CM2,
    case_a_recombination_alpha_a,
    case_b_recombination_alpha_b,
    ionization_parameter_u,
    jeans_length_kpc,
    jeans_mass_msun,
    lyman_limit_optical_depth,
    rahmati13_self_shielding_density_cm3,
    rahmati13_shielded_gamma_ratio,
    stromgren_radius_kpc,
)


class _FakeNumpyBool(int):
    """Minimal stand-in whose type name is ``bool_`` to exercise the numpy-bool guard."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Ionization parameter U
# ---------------------------------------------------------------------------


def test_ionization_parameter_reference_and_scaling() -> None:
    phi = 1.0e5
    n_h = 1.0e-3
    expected = phi / (n_h * C_CM_S)
    assert ionization_parameter_u(phi, n_h) == pytest.approx(expected, rel=1e-14)
    # Zero ionizing flux yields U = 0.
    assert ionization_parameter_u(0.0, n_h) == 0.0
    # Accepts integer inputs cleanly.
    assert ionization_parameter_u(10**5, 1) == pytest.approx(1.0e5 / C_CM_S, rel=1e-14)
    # Linear in Phi_H, inverse in n_H.
    assert ionization_parameter_u(3.0 * phi, n_h) == pytest.approx(3.0 * expected, rel=1e-14)
    assert ionization_parameter_u(phi, 4.0 * n_h) == pytest.approx(0.25 * expected, rel=1e-14)


# ---------------------------------------------------------------------------
# Case A & Case B H II recombination coefficients (Hui & Gnedin 1997)
# ---------------------------------------------------------------------------


def test_recombination_reference_values_at_1e4_k() -> None:
    alpha_b_1e4 = case_b_recombination_alpha_b(1.0e4)
    alpha_a_1e4 = case_a_recombination_alpha_a(1.0e4)
    # Osterbrock & Ferland (2006) Table 2.1: alpha_B(10^4 K) = 2.59e-13 cm^3 s^-1
    assert alpha_b_1e4 == pytest.approx(2.59e-13, rel=1e-2)
    # Hui & Gnedin (1997): alpha_A(10^4 K) ~ 4.30e-13 cm^3 s^-1 (within ~3% of 4.18e-13)
    assert alpha_a_1e4 == pytest.approx(4.30e-13, rel=1e-2)
    assert alpha_a_1e4 > alpha_b_1e4
    # Integer input works.
    assert case_b_recombination_alpha_b(10_000) == pytest.approx(alpha_b_1e4, rel=1e-14)


def test_recombination_strict_positivity_monotonicity_and_ordering() -> None:
    # Dense log-spaced grid over [10^2, 10^8] K including exact endpoints.
    log_temps = [2.0 + 0.05 * i for i in range(121)]
    temps = [10.0**lt for lt in log_temps]
    temps[0] = MIN_RECOMBINATION_TEMP_K
    temps[-1] = MAX_RECOMBINATION_TEMP_K

    vals_a = [case_a_recombination_alpha_a(t) for t in temps]
    vals_b = [case_b_recombination_alpha_b(t) for t in temps]

    for a_val, b_val in zip(vals_a, vals_b):
        assert math.isfinite(a_val) and a_val > 0.0
        assert math.isfinite(b_val) and b_val > 0.0
        assert a_val > b_val

    # Strictly monotonically decreasing with temperature.
    for a_lo, a_hi in zip(vals_a, vals_a[1:]):
        assert a_lo > a_hi
    for b_lo, b_hi in zip(vals_b, vals_b[1:]):
        assert b_lo > b_hi


def test_recombination_domain_bounds() -> None:
    assert case_a_recombination_alpha_a(MIN_RECOMBINATION_TEMP_K) > 0.0
    assert case_a_recombination_alpha_a(MAX_RECOMBINATION_TEMP_K) > 0.0
    assert case_b_recombination_alpha_b(MIN_RECOMBINATION_TEMP_K) > 0.0
    assert case_b_recombination_alpha_b(MAX_RECOMBINATION_TEMP_K) > 0.0

    for bad_t in (99.999, 10.0, 1.0e8 * 1.0001, 1.0e9):
        with pytest.raises(ValueError, match="temp_k"):
            case_a_recombination_alpha_a(bad_t)
        with pytest.raises(ValueError, match="temp_k"):
            case_b_recombination_alpha_b(bad_t)


# ---------------------------------------------------------------------------
# Strömgren sphere radius
# ---------------------------------------------------------------------------


def test_stromgren_radius_reference_and_scaling() -> None:
    q0 = 1.0e49  # typical O-star ionizing photon rate [s^-1]
    n_h = 1.0  # ISM density [cm^-3]
    alpha_b = case_b_recombination_alpha_b(1.0e4)
    expected_kpc = (((3.0 * q0) / (4.0 * math.pi * n_h * n_h * alpha_b)) ** (1.0 / 3.0)) / KPC_CM
    r_s = stromgren_radius_kpc(q0, n_h)
    assert r_s == pytest.approx(expected_kpc, rel=1e-14)
    # Typical O-star Stromgren radius in n_H = 1 cm^-3 is ~67.5 pc = 0.0675 kpc.
    assert 0.06 < r_s < 0.075

    # Exact scaling: R_S proportional to Q_0^(1/3) * n_H^(-2/3).
    for q_factor in (2.0, 8.0, 27.0, 1000.0):
        assert stromgren_radius_kpc(q0 * q_factor, n_h) / r_s == pytest.approx(
            q_factor ** (1.0 / 3.0), rel=1e-13
        )
    for n_factor in (2.0, 8.0, 64.0, 0.1):
        assert stromgren_radius_kpc(q0, n_h * n_factor) / r_s == pytest.approx(
            n_factor ** (-2.0 / 3.0), rel=1e-13
        )

    # Higher temperature lowers alpha_B and therefore increases R_S.
    assert stromgren_radius_kpc(q0, n_h, temp_k=2.0e4) > r_s


# ---------------------------------------------------------------------------
# Lyman-limit optical depth
# ---------------------------------------------------------------------------


def test_lyman_limit_optical_depth_lls_threshold_and_scaling() -> None:
    # Exact tau_LL = 1 at N_HI = 1 / sigma_LL ~ 1.5863e17 cm^-2 (log N_HI ~ 17.2004).
    n_hi_lls = 1.586e17
    tau_at_1586 = lyman_limit_optical_depth(math.log10(n_hi_lls))
    assert tau_at_1586 == pytest.approx(1.0, rel=1e-3)

    exact_log_n_lls = -math.log10(LYMAN_LIMIT_CROSS_SECTION_CM2)
    assert lyman_limit_optical_depth(exact_log_n_lls) == pytest.approx(1.0, rel=1e-14)

    # Optically thin Ly-alpha forest vs optically thick DLA.
    assert lyman_limit_optical_depth(14.0) == pytest.approx(6.304e-4, rel=1e-13)
    assert lyman_limit_optical_depth(20.3) > 1.0e3

    # Exact decade scaling.
    tau_16 = lyman_limit_optical_depth(16.0)
    tau_17 = lyman_limit_optical_depth(17.0)
    assert tau_17 / tau_16 == pytest.approx(10.0, rel=1e-13)

    # Overflow guard for unphysically huge log N_HI.
    with pytest.raises(ValueError, match="overflows"):
        lyman_limit_optical_depth(400.0)


# ---------------------------------------------------------------------------
# Rahmati et al. (2013) self-shielding prescription
# ---------------------------------------------------------------------------


def test_rahmati13_self_shielding_density_reference_and_scaling() -> None:
    n_ref = rahmati13_self_shielding_density_cm3(1.0e-12, 1.0e4, f_g=DEFAULT_FG_UNIVERSAL)
    assert n_ref == pytest.approx(RAHMATI13_N_SSH_REF_CM3, rel=1e-14)

    # Exact Eq. 13 power-law scalings.
    assert rahmati13_self_shielding_density_cm3(8.0e-12, 1.0e4) / n_ref == pytest.approx(
        8.0 ** (2.0 / 3.0), rel=1e-13
    )
    assert rahmati13_self_shielding_density_cm3(1.0e-12, 1.0e5) / n_ref == pytest.approx(
        10.0**0.17, rel=1e-13
    )
    assert rahmati13_self_shielding_density_cm3(
        1.0e-12, 1.0e4, f_g=0.34
    ) / n_ref == pytest.approx(2.0 ** (-1.0 / 3.0), rel=1e-13)
    assert rahmati13_self_shielding_density_cm3(
        1.0e-12, 1.0e4, sigma_bar_cm2=2.0 * RAHMATI13_SIGMA_BAR_REF_CM2
    ) / n_ref == pytest.approx(2.0 ** (-2.0 / 3.0), rel=1e-13)


def test_rahmati13_shielded_gamma_ratio_limits_and_monotonicity() -> None:
    n_ssh = RAHMATI13_N_SSH_REF_CM3

    # Exact 1.0 at n_H = 0.
    assert rahmati13_shielded_gamma_ratio(0.0, n_ssh) == 1.0

    # Optically thin limit: n_H << n_SSh -> 1.
    ratio_thin = rahmati13_shielded_gamma_ratio(1.0e-4 * n_ssh, n_ssh)
    assert ratio_thin == pytest.approx(1.0, rel=1e-4)
    assert 0.0 < ratio_thin <= 1.0

    # At n_H = n_SSh, matches closed-form Table A1 value (~0.2128).
    expected_at_nssh = (1.0 - RAHMATI13_F) * (2.0**RAHMATI13_ALPHA_1) + RAHMATI13_F * (
        2.0**RAHMATI13_ALPHA_2
    )
    assert rahmati13_shielded_gamma_ratio(n_ssh, n_ssh) == pytest.approx(
        expected_at_nssh, rel=1e-14
    )

    # Strongly self-shielded limit: n_H >> n_SSh -> 0.
    ratio_thick = rahmati13_shielded_gamma_ratio(1.0e4 * n_ssh, n_ssh)
    assert 0.0 < ratio_thick < 1.0e-4

    # Extreme density ratio uses asymptotic branch without OverflowError.
    ratio_extreme = rahmati13_shielded_gamma_ratio(1.0e30 * n_ssh, n_ssh)
    assert math.isfinite(ratio_extreme)
    assert 0.0 <= ratio_extreme < 1.0e-20

    # Strictly decreasing over [1e-4, 1e4] * n_SSh and bounded in (0, 1].
    ratios = [rahmati13_shielded_gamma_ratio((10.0 ** (-4.0 + 0.25 * i)) * n_ssh, n_ssh) for i in range(33)]
    assert all(0.0 < r <= 1.0 for r in ratios)
    for r_lo, r_hi in zip(ratios, ratios[1:]):
        assert r_lo > r_hi

    # Check beta exponent actually governs the transition slope.
    x = 2.5
    expected_x = (1.0 - RAHMATI13_F) * ((1.0 + x**RAHMATI13_BETA) ** RAHMATI13_ALPHA_1) + (
        RAHMATI13_F * ((1.0 + x) ** RAHMATI13_ALPHA_2)
    )
    assert rahmati13_shielded_gamma_ratio(x * n_ssh, n_ssh) == pytest.approx(expected_x, rel=1e-14)


# ---------------------------------------------------------------------------
# Thermal Jeans length and Jeans mass
# ---------------------------------------------------------------------------


def test_jeans_length_and_mass_reference_and_consistency() -> None:
    temp_k = 1.0e4
    n_h = 1.0e-2
    lam_kpc = jeans_length_kpc(temp_k, n_h)
    m_msun = jeans_mass_msun(temp_k, n_h)

    rho = (n_h * MP_G) / DEFAULT_X_H
    c_s = math.sqrt((DEFAULT_GAMMA_MONATOMIC * KB_ERG_K * temp_k) / (DEFAULT_MU_IONIZED * MP_G))
    expected_lam_cm = c_s * math.sqrt(math.pi / (G_CGS * rho))
    expected_lam_kpc = expected_lam_cm / KPC_CM
    expected_m_msun = ((math.pi / 6.0) * rho * (expected_lam_cm**3)) / MSUN_G

    assert lam_kpc == pytest.approx(expected_lam_kpc, rel=1e-14)
    assert m_msun == pytest.approx(expected_m_msun, rel=1e-14)
    # Physical sanity for pure-gas warm CGM (T=10^4 K, n_H=10^-2 cm^-3): ~22.9 kpc, ~2.0e9 Msun.
    assert 20.0 < lam_kpc < 25.0
    assert 1.0e9 < m_msun < 3.0e9


def test_jeans_scaling_relations() -> None:
    t0 = 1.0e4
    n0 = 1.0e-2
    lam0 = jeans_length_kpc(t0, n0)
    m0 = jeans_mass_msun(t0, n0)

    # lambda_J proportional to T^(1/2) * n_H^(-1/2).
    # M_J proportional to T^(3/2) * n_H^(-1/2).
    for t_factor in (2.0, 4.0, 9.0, 100.0):
        assert jeans_length_kpc(t0 * t_factor, n0) / lam0 == pytest.approx(
            t_factor**0.5, rel=1e-13
        )
        assert jeans_mass_msun(t0 * t_factor, n0) / m0 == pytest.approx(
            t_factor**1.5, rel=1e-13
        )

    for n_factor in (2.0, 4.0, 16.0, 100.0):
        assert jeans_length_kpc(t0, n0 * n_factor) / lam0 == pytest.approx(
            n_factor**-0.5, rel=1e-13
        )
        assert jeans_mass_msun(t0, n0 * n_factor) / m0 == pytest.approx(
            n_factor**-0.5, rel=1e-13
        )

    # Parameter scalings: mu, x_h, gamma.
    assert jeans_length_kpc(t0, n0, mu=2.0 * DEFAULT_MU_IONIZED) / lam0 == pytest.approx(
        2.0**-0.5, rel=1e-13
    )
    assert jeans_mass_msun(t0, n0, mu=2.0 * DEFAULT_MU_IONIZED) / m0 == pytest.approx(
        2.0**-1.5, rel=1e-13
    )
    assert jeans_length_kpc(t0, n0, x_h=0.5 * DEFAULT_X_H) / lam0 == pytest.approx(
        0.5**0.5, rel=1e-13
    )
    assert jeans_mass_msun(t0, n0, x_h=0.5 * DEFAULT_X_H) / m0 == pytest.approx(
        0.5**0.5, rel=1e-13
    )
    assert jeans_length_kpc(t0, n0, gamma=1.0) / lam0 == pytest.approx(
        (1.0 / DEFAULT_GAMMA_MONATOMIC) ** 0.5, rel=1e-13
    )
    assert jeans_mass_msun(t0, n0, gamma=1.0) / m0 == pytest.approx(
        (1.0 / DEFAULT_GAMMA_MONATOMIC) ** 1.5, rel=1e-13
    )


# ---------------------------------------------------------------------------
# Input validation guards (booleans, non-finite, non-numeric, signs, fractions)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_val",
    [
        True,
        False,
        _FakeNumpyBool(1),
        _FakeNumpyBool(0),
        float("nan"),
        float("inf"),
        float("-inf"),
        "1000",
        None,
        1 + 2j,
    ],
)
def test_rejects_booleans_non_finite_and_non_numeric(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        ionization_parameter_u(bad_val, 1.0)
    with pytest.raises(ValueError):
        ionization_parameter_u(1.0, bad_val)
    with pytest.raises(ValueError):
        case_a_recombination_alpha_a(bad_val)
    with pytest.raises(ValueError):
        case_b_recombination_alpha_b(bad_val)
    with pytest.raises(ValueError):
        stromgren_radius_kpc(bad_val, 1.0)
    with pytest.raises(ValueError):
        stromgren_radius_kpc(1.0e49, bad_val)
    with pytest.raises(ValueError):
        stromgren_radius_kpc(1.0e49, 1.0, bad_val)
    with pytest.raises(ValueError):
        lyman_limit_optical_depth(bad_val)
    with pytest.raises(ValueError):
        rahmati13_self_shielding_density_cm3(bad_val)
    with pytest.raises(ValueError):
        rahmati13_self_shielding_density_cm3(1.0e-12, bad_val)
    with pytest.raises(ValueError):
        rahmati13_self_shielding_density_cm3(1.0e-12, 1.0e4, f_g=bad_val)
    with pytest.raises(ValueError):
        rahmati13_self_shielding_density_cm3(1.0e-12, 1.0e4, sigma_bar_cm2=bad_val)
    with pytest.raises(ValueError):
        rahmati13_shielded_gamma_ratio(bad_val, 1.0e-2)
    with pytest.raises(ValueError):
        rahmati13_shielded_gamma_ratio(1.0e-2, bad_val)
    with pytest.raises(ValueError):
        jeans_length_kpc(bad_val, 1.0e-2)
    with pytest.raises(ValueError):
        jeans_length_kpc(1.0e4, bad_val)
    with pytest.raises(ValueError):
        jeans_length_kpc(1.0e4, 1.0e-2, mu=bad_val)
    with pytest.raises(ValueError):
        jeans_length_kpc(1.0e4, 1.0e-2, x_h=bad_val)
    with pytest.raises(ValueError):
        jeans_length_kpc(1.0e4, 1.0e-2, gamma=bad_val)
    with pytest.raises(ValueError):
        jeans_mass_msun(bad_val, 1.0e-2)
    with pytest.raises(ValueError):
        jeans_mass_msun(1.0e4, bad_val)


def test_rejects_invalid_signs_and_fractions() -> None:
    with pytest.raises(ValueError, match="phi_h_cm2_s"):
        ionization_parameter_u(-1.0, 1.0)
    for bad_pos in (0.0, -1.0):
        with pytest.raises(ValueError, match="n_h_cm3"):
            ionization_parameter_u(1.0e5, bad_pos)
        with pytest.raises(ValueError, match="q_ion_s"):
            stromgren_radius_kpc(bad_pos, 1.0)
        with pytest.raises(ValueError, match="n_h_cm3"):
            stromgren_radius_kpc(1.0e49, bad_pos)
        with pytest.raises(ValueError, match="gamma_uvb_s"):
            rahmati13_self_shielding_density_cm3(bad_pos)
        with pytest.raises(ValueError, match="temp_k"):
            rahmati13_self_shielding_density_cm3(1.0e-12, bad_pos)
        with pytest.raises(ValueError, match="sigma_bar_cm2"):
            rahmati13_self_shielding_density_cm3(1.0e-12, 1.0e4, sigma_bar_cm2=bad_pos)
        with pytest.raises(ValueError, match="n_ssh_cm3"):
            rahmati13_shielded_gamma_ratio(1.0e-2, bad_pos)
        with pytest.raises(ValueError, match="temp_k"):
            jeans_length_kpc(bad_pos, 1.0e-2)
        with pytest.raises(ValueError, match="n_h_cm3"):
            jeans_length_kpc(1.0e4, bad_pos)
        with pytest.raises(ValueError, match="mu"):
            jeans_length_kpc(1.0e4, 1.0e-2, mu=bad_pos)
        with pytest.raises(ValueError, match="gamma"):
            jeans_length_kpc(1.0e4, 1.0e-2, gamma=bad_pos)
        with pytest.raises(ValueError, match="temp_k"):
            jeans_mass_msun(bad_pos, 1.0e-2)

    with pytest.raises(ValueError, match="n_h_cm3"):
        rahmati13_shielded_gamma_ratio(-1.0e-5, 1.0e-2)

    for bad_frac in (0.0, -0.1, 1.0001, 2.0):
        with pytest.raises(ValueError, match="f_g"):
            rahmati13_self_shielding_density_cm3(1.0e-12, 1.0e4, f_g=bad_frac)
        with pytest.raises(ValueError, match="x_h"):
            jeans_length_kpc(1.0e4, 1.0e-2, x_h=bad_frac)
        with pytest.raises(ValueError, match="x_h"):
            jeans_mass_msun(1.0e4, 1.0e-2, x_h=bad_frac)
