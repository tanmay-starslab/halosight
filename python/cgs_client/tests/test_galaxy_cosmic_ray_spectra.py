"""Tests for pure-Python diffusive shock acceleration (DSA) and cosmic-ray spectra."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_cosmic_ray_spectra import (
    C_M_S,
    EV_PER_GEV,
    GAMMA_MONATOMIC,
    GAMMA_RELATIVISTIC,
    PC_M,
    PROTON_REST_MASS_GEV,
    TESLA_PER_UG,
    DSAShockState,
    HillasConfinementEstimate,
    dsa_energy_index_p,
    dsa_momentum_index_q,
    dsa_shock_state,
    hillas84_confinement_estimate,
    hillas84_max_energy_ev,
    magnetic_rigidity_gv,
    powerlaw_cr_energy_density_integral,
    rankine_hugoniot_compression_ratio,
    shock_downstream_temp_ratio,
)


def _simpson_integrate(func, a: float, b: float, n: int = 2000) -> float:
    """Composite Simpson's rule for independent numerical quadrature checks."""
    h = (b - a) / n
    total = func(a) + func(b)
    for i in range(1, n):
        weight = 4.0 if (i % 2 == 1) else 2.0
        total += weight * func(a + i * h)
    return total * (h / 3.0)


# ---------------------------------------------------------------------------
# Rankine-Hugoniot compression ratio
# ---------------------------------------------------------------------------


def test_rankine_hugoniot_weak_and_strong_limits() -> None:
    # Weak shock limit: M -> 1+ => r -> 1+
    r_weak = rankine_hugoniot_compression_ratio(1.0 + 1e-9)
    assert r_weak == pytest.approx(1.0, rel=1e-8)
    assert r_weak > 1.0

    # Strong shock limit for monatomic gas (gamma = 5/3): r -> 4.0
    assert rankine_hugoniot_compression_ratio(1e6) == pytest.approx(4.0, rel=1e-11)
    assert rankine_hugoniot_compression_ratio(1e200) == pytest.approx(4.0, rel=1e-15)

    # Strong shock limit for relativistic gas (gamma = 4/3): r -> 7.0
    assert rankine_hugoniot_compression_ratio(
        1e6, gamma_ad=GAMMA_RELATIVISTIC
    ) == pytest.approx(7.0, rel=1e-11)


def test_rankine_hugoniot_exact_finite_mach_values() -> None:
    # M = 2, gamma = 5/3: r = (8/3 * 4) / (2/3 * 4 + 2) = (32/3) / (14/3) = 16/7
    assert rankine_hugoniot_compression_ratio(2.0) == pytest.approx(16.0 / 7.0, rel=1e-15)
    # M = 3, gamma = 5/3: r = (8/3 * 9) / (2/3 * 9 + 2) = 24 / 8 = 3.0
    assert rankine_hugoniot_compression_ratio(3.0) == pytest.approx(3.0, rel=1e-15)


def test_rankine_hugoniot_monotonicity() -> None:
    machs = [1.05, 1.5, 2.0, 4.0, 10.0, 100.0]
    ratios = [rankine_hugoniot_compression_ratio(m) for m in machs]
    assert all(a < b for a, b in zip(ratios, ratios[1:]))
    assert all(1.0 < r < 4.0 for r in ratios)

    # Softer EOS (smaller gamma) yields higher compression at fixed Mach
    r_rel = rankine_hugoniot_compression_ratio(5.0, gamma_ad=GAMMA_RELATIVISTIC)
    r_mon = rankine_hugoniot_compression_ratio(5.0, gamma_ad=GAMMA_MONATOMIC)
    assert r_rel > r_mon


# ---------------------------------------------------------------------------
# DSA spectral indices q and p
# ---------------------------------------------------------------------------


def test_dsa_indices_canonical_strong_shock() -> None:
    assert dsa_momentum_index_q(4.0) == pytest.approx(4.0, rel=1e-15)
    assert dsa_energy_index_p(4.0) == pytest.approx(2.0, rel=1e-15)

    # Relativistic strong shock r = 7 -> q = 21/6 = 3.5, p = 9/6 = 1.5
    assert dsa_momentum_index_q(7.0) == pytest.approx(3.5, rel=1e-15)
    assert dsa_energy_index_p(7.0) == pytest.approx(1.5, rel=1e-15)


def test_dsa_indices_identity_and_asymptotics() -> None:
    for r in [1.05, 1.5, 2.0, 3.0, 4.0, 7.0, 100.0]:
        q = dsa_momentum_index_q(r)
        p = dsa_energy_index_p(r)
        assert p == pytest.approx(q - 2.0, rel=1e-14)
        assert q > 3.0
        assert p > 1.0

    # Weak shocks produce very steep spectra
    assert dsa_momentum_index_q(1.01) > 300.0
    assert dsa_energy_index_p(1.01) > 300.0

    # Ultra-high compression limit: q -> 3, p -> 1
    assert dsa_momentum_index_q(1e9) == pytest.approx(3.0, rel=1e-8)
    assert dsa_energy_index_p(1e9) == pytest.approx(1.0, rel=1e-8)


# ---------------------------------------------------------------------------
# Hillas (1984) geometric confinement limit
# ---------------------------------------------------------------------------


def test_hillas84_canonical_1ug_1pc_value() -> None:
    e_max = hillas84_max_energy_ev(1.0, 1.0)
    expected = TESLA_PER_UG * PC_M * C_M_S
    assert e_max == pytest.approx(expected, rel=1e-15)
    # Canonical ~0.925e15 eV (~0.93 PeV)
    assert e_max == pytest.approx(0.925062865884e15, rel=1e-9)
    assert 0.9e15 < e_max < 1.0e15


def test_hillas84_linear_scalings() -> None:
    base = hillas84_max_energy_ev(1.0, 1.0, shock_beta=1.0, charge_z=1.0)
    assert hillas84_max_energy_ev(10.0, 1.0) == pytest.approx(10.0 * base, rel=1e-15)
    assert hillas84_max_energy_ev(1.0, 5.0) == pytest.approx(5.0 * base, rel=1e-15)
    assert hillas84_max_energy_ev(1.0, 1.0, shock_beta=0.01) == pytest.approx(
        0.01 * base, rel=1e-15
    )
    # Iron nucleus (Z = 26)
    assert hillas84_max_energy_ev(1.0, 1.0, charge_z=26.0) == pytest.approx(
        26.0 * base, rel=1e-15
    )


# ---------------------------------------------------------------------------
# Power-law CR energy density integral
# ---------------------------------------------------------------------------


def test_powerlaw_integral_exact_p_equals_2() -> None:
    u = powerlaw_cr_energy_density_integral(1.0, 1e6, 2.5, 2.0)
    assert u == pytest.approx(2.5 * math.log(1e6), rel=1e-15)


def test_powerlaw_integral_smooth_transition_near_p_2() -> None:
    e_min = 0.5
    e_max = 1.0e5
    k = 3.0
    u_exact_2 = powerlaw_cr_energy_density_integral(e_min, e_max, k, 2.0)

    for eps in [1e-12, 1e-10, 1e-8, 5e-8, 1e-7, 1e-6]:
        u_plus = powerlaw_cr_energy_density_integral(e_min, e_max, k, 2.0 + eps)
        u_minus = powerlaw_cr_energy_density_integral(e_min, e_max, k, 2.0 - eps)
        # Increasing p makes E^(1-p) smaller for E > 1 (and larger for E < 1);
        # here E_max >> 1 so steeper p gives strictly smaller integral.
        assert u_plus < u_exact_2 < u_minus
        # Average of symmetric perturbations matches p=2 to O(eps^2)
        midpoint = 0.5 * (u_plus + u_minus)
        assert midpoint == pytest.approx(u_exact_2, rel=max(1e-11, 100.0 * eps * eps))


def test_powerlaw_integral_analytical_and_quadrature_checks() -> None:
    # p = 3.0: int K E^-2 dE = K (1/E_min - 1/E_max)
    assert powerlaw_cr_energy_density_integral(2.0, 10.0, 4.0, 3.0) == pytest.approx(
        4.0 * (0.5 - 0.1), rel=1e-14
    )
    # p = 1.5: int K E^-0.5 dE = 2 K (sqrt(E_max) - sqrt(E_min))
    assert powerlaw_cr_energy_density_integral(4.0, 9.0, 1.5, 1.5) == pytest.approx(
        3.0 * (3.0 - 2.0), rel=1e-14
    )
    # p = 0.0: int K E dE = 0.5 K (E_max^2 - E_min^2)
    assert powerlaw_cr_energy_density_integral(1.0, 5.0, 2.0, 0.0) == pytest.approx(
        24.0, rel=1e-14
    )

    # Independent Simpson's rule quadrature cross-check
    for slope_p in [1.2, 1.99999995, 2.0, 2.00000005, 2.7]:
        k = 1.7
        analytic = powerlaw_cr_energy_density_integral(1.0, 8.0, k, slope_p)
        numeric = _simpson_integrate(lambda e: k * (e ** (1.0 - slope_p)), 1.0, 8.0)
        assert analytic == pytest.approx(numeric, rel=1e-10)


def test_powerlaw_integral_additivity_and_large_range() -> None:
    u_12 = powerlaw_cr_energy_density_integral(1.0, 10.0, 2.0, 2.3)
    u_23 = powerlaw_cr_energy_density_integral(10.0, 1000.0, 2.0, 2.3)
    u_13 = powerlaw_cr_energy_density_integral(1.0, 1000.0, 2.0, 2.3)
    assert u_12 + u_23 == pytest.approx(u_13, rel=1e-14)

    # Huge dynamic range where e_max / e_min would overflow float64
    u_wide = powerlaw_cr_energy_density_integral(1e-200, 1e200, 1.0, 2.0)
    assert u_wide == pytest.approx(400.0 * math.log(10.0), rel=1e-14)


# ---------------------------------------------------------------------------
# Relativistic magnetic rigidity
# ---------------------------------------------------------------------------


def test_magnetic_rigidity_regimes_and_cancellation_free() -> None:
    # Ultra-relativistic proton: R -> E_k / Z
    assert magnetic_rigidity_gv(1e6) == pytest.approx(1e6, rel=1e-6)

    # Non-relativistic proton: R -> sqrt(2 * m_p * E_k) / Z without cancellation
    e_tiny = 1e-12
    r_tiny = magnetic_rigidity_gv(e_tiny)
    expected_nr = math.sqrt(2.0 * PROTON_REST_MASS_GEV * e_tiny)
    assert r_tiny == pytest.approx(expected_nr, rel=1e-11)

    # Massless limit: exact E_k / Z
    assert magnetic_rigidity_gv(10.0, charge_z=2.0, rest_mass_gev=0.0) == pytest.approx(
        5.0, rel=1e-15
    )

    # Exact charge scaling R(Z) = R(1) / Z
    r_z1 = magnetic_rigidity_gv(5.0, charge_z=1.0)
    r_z6 = magnetic_rigidity_gv(5.0, charge_z=6.0)
    assert r_z6 == pytest.approx(r_z1 / 6.0, rel=1e-15)

    # Overflow-safe at huge kinetic energies
    r_huge = magnetic_rigidity_gv(1e200)
    assert math.isfinite(r_huge)
    assert r_huge == pytest.approx(1e200, rel=1e-14)


# ---------------------------------------------------------------------------
# Rankine-Hugoniot downstream temperature ratio
# ---------------------------------------------------------------------------


def test_shock_downstream_temp_ratio_limits_and_exact_values() -> None:
    # Weak shock limit: M -> 1+ => T2/T1 -> 1
    t_weak = shock_downstream_temp_ratio(1.0 + 1e-9)
    assert t_weak == pytest.approx(1.0, rel=1e-8)
    assert t_weak > 1.0

    # Exact M = 2, gamma = 5/3:
    # P2/P1 = (2*(5/3)*4 - 2/3) / (8/3) = (38/3) / (8/3) = 19/4
    # r = 16/7  =>  T2/T1 = (19/4) / (16/7) = 133/64
    assert shock_downstream_temp_ratio(2.0) == pytest.approx(133.0 / 64.0, rel=1e-15)

    # Strong shock asymptotic for gamma = 5/3: T2/T1 ~ (5/16) * M^2
    mach_strong = 1e4
    t_strong = shock_downstream_temp_ratio(mach_strong)
    assert t_strong / (mach_strong**2) == pytest.approx(5.0 / 16.0, rel=1e-7)

    # Thermodynamic consistency: T2/T1 == (P2/P1) / r
    for mach in [1.2, 2.5, 10.0, 50.0]:
        for gamma in [GAMMA_RELATIVISTIC, GAMMA_MONATOMIC]:
            p_ratio = (2.0 * gamma * mach * mach - (gamma - 1.0)) / (gamma + 1.0)
            r = rankine_hugoniot_compression_ratio(mach, gamma_ad=gamma)
            assert shock_downstream_temp_ratio(mach, gamma_ad=gamma) == pytest.approx(
                p_ratio / r, rel=1e-14
            )

    # Large Mach without M^4 overflow
    t_huge = shock_downstream_temp_ratio(1e100)
    assert math.isfinite(t_huge)
    assert t_huge == pytest.approx((5.0 / 16.0) * 1e200, rel=1e-14)


# ---------------------------------------------------------------------------
# Frozen summary dataclasses
# ---------------------------------------------------------------------------


def test_dsa_shock_state_and_hillas_estimate_dataclasses() -> None:
    state = dsa_shock_state(10.0)
    assert isinstance(state, DSAShockState)
    assert state.mach == 10.0
    assert state.gamma_ad == pytest.approx(GAMMA_MONATOMIC)
    assert state.compression_ratio_r == pytest.approx(
        rankine_hugoniot_compression_ratio(10.0)
    )
    assert state.momentum_index_q == pytest.approx(
        dsa_momentum_index_q(state.compression_ratio_r)
    )
    assert state.energy_index_p == pytest.approx(
        dsa_energy_index_p(state.compression_ratio_r)
    )
    assert state.downstream_temp_ratio == pytest.approx(
        shock_downstream_temp_ratio(10.0)
    )
    with pytest.raises(FrozenInstanceError):
        state.mach = 20.0  # type: ignore[misc]

    est = hillas84_confinement_estimate(100.0, 3.0, shock_beta=0.01, charge_z=2.0)
    assert isinstance(est, HillasConfinementEstimate)
    assert est.max_energy_ev == pytest.approx(
        hillas84_max_energy_ev(100.0, 3.0, shock_beta=0.01, charge_z=2.0)
    )
    assert est.max_energy_gev == pytest.approx(est.max_energy_ev / EV_PER_GEV)
    assert est.max_rigidity_gv == pytest.approx(est.max_energy_gev / 2.0)
    with pytest.raises(FrozenInstanceError):
        est.b_ug = 50.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict input validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_val",
    [True, False, float("nan"), float("inf"), float("-inf"), "2.0", None],
)
def test_rejects_booleans_non_finite_and_wrong_types(bad_val: object) -> None:
    with pytest.raises(ValueError):
        rankine_hugoniot_compression_ratio(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dsa_momentum_index_q(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dsa_energy_index_p(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        hillas84_max_energy_ev(bad_val, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        powerlaw_cr_energy_density_integral(1.0, 10.0, 1.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        magnetic_rigidity_gv(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        shock_downstream_temp_ratio(bad_val)  # type: ignore[arg-type]


def test_domain_boundary_validation() -> None:
    for bad_mach in [-2.0, 0.0, 0.5, 1.0]:
        with pytest.raises(ValueError):
            rankine_hugoniot_compression_ratio(bad_mach)
        with pytest.raises(ValueError):
            shock_downstream_temp_ratio(bad_mach)
        with pytest.raises(ValueError):
            dsa_shock_state(bad_mach)

    for bad_gamma in [-1.0, 0.0, 0.5, 1.0]:
        with pytest.raises(ValueError):
            rankine_hugoniot_compression_ratio(3.0, gamma_ad=bad_gamma)
        with pytest.raises(ValueError):
            shock_downstream_temp_ratio(3.0, gamma_ad=bad_gamma)

    for bad_r in [-1.0, 0.0, 0.9, 1.0]:
        with pytest.raises(ValueError):
            dsa_momentum_index_q(bad_r)
        with pytest.raises(ValueError):
            dsa_energy_index_p(bad_r)

    with pytest.raises(ValueError):
        hillas84_max_energy_ev(0.0, 1.0)
    with pytest.raises(ValueError):
        hillas84_max_energy_ev(1.0, 0.0)
    with pytest.raises(ValueError):
        hillas84_max_energy_ev(1.0, 1.0, shock_beta=0.0)
    with pytest.raises(ValueError):
        hillas84_max_energy_ev(1.0, 1.0, shock_beta=1.01)
    with pytest.raises(ValueError):
        hillas84_max_energy_ev(1.0, 1.0, charge_z=0.0)

    with pytest.raises(ValueError):
        powerlaw_cr_energy_density_integral(0.0, 10.0, 1.0, 2.0)
    with pytest.raises(ValueError):
        powerlaw_cr_energy_density_integral(10.0, 10.0, 1.0, 2.0)
    with pytest.raises(ValueError):
        powerlaw_cr_energy_density_integral(10.0, 5.0, 1.0, 2.0)
    with pytest.raises(ValueError):
        powerlaw_cr_energy_density_integral(1.0, 10.0, 0.0, 2.0)

    with pytest.raises(ValueError):
        magnetic_rigidity_gv(0.0)
    with pytest.raises(ValueError):
        magnetic_rigidity_gv(1.0, charge_z=0.0)
    with pytest.raises(ValueError):
        magnetic_rigidity_gv(1.0, rest_mass_gev=-0.1)
