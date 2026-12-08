"""Tests for cgs_client.galaxy_cosmic_inflation."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_cosmic_inflation as gci


# ---------------------------------------------------------------------------
# Primordial scalar power spectrum P_R(k)
# ---------------------------------------------------------------------------


def test_primordial_scalar_power_exact_at_pivot() -> None:
    """P_R(k_*) must equal A_s identically regardless of n_s and alpha_s."""
    p_default = gci.primordial_scalar_power(gci.PLANCK18_K_PIVOT_MPC_INV)
    assert p_default == gci.PLANCK18_A_S

    p_running = gci.primordial_scalar_power(
        0.002,
        a_s=2.2e-9,
        n_s=0.96,
        alpha_s=-0.01,
        k_pivot_mpc_inv=0.002,
    )
    assert p_running == 2.2e-9


def test_primordial_scalar_power_red_tilt_monotonic_decreasing() -> None:
    """For n_s < 1 and alpha_s = 0, P_R(k) decreases monotonically with k."""
    ks = [1.0e-4, 1.0e-3, 1.0e-2, 0.05, 0.1, 1.0, 10.0]
    vals = [gci.primordial_scalar_power(k, a_s=2.1e-9, n_s=0.9649, alpha_s=0.0, k_pivot_mpc_inv=0.05) for k in ks]
    for earlier, later in zip(vals, vals[1:]):
        assert earlier > later

    # Exact power-law check at k = 0.5 Mpc^-1 (10x pivot)
    expected = 2.1e-9 * (10.0 ** (0.9649 - 1.0))
    assert math.isclose(
        gci.primordial_scalar_power(0.5, a_s=2.1e-9, n_s=0.9649, alpha_s=0.0, k_pivot_mpc_inv=0.05),
        expected,
        rel_tol=1e-13,
    )


def test_primordial_scalar_power_scale_invariant_and_blue_tilt() -> None:
    """n_s = 1 gives flat Harrison-Zel'dovich spectrum; n_s > 1 increases with k."""
    assert math.isclose(
        gci.primordial_scalar_power(1.0, a_s=2.1e-9, n_s=1.0, alpha_s=0.0, k_pivot_mpc_inv=0.05),
        2.1e-9,
        rel_tol=1e-15,
    )
    p_low = gci.primordial_scalar_power(0.01, n_s=1.05, alpha_s=0.0, k_pivot_mpc_inv=0.05)
    p_high = gci.primordial_scalar_power(0.25, n_s=1.05, alpha_s=0.0, k_pivot_mpc_inv=0.05)
    assert p_high > gci.PLANCK18_A_S > p_low


def test_primordial_scalar_power_running_alpha_s() -> None:
    """Verify running term 0.5 * alpha_s * (ln(k/k_*))^2 and log-symmetry at n_s = 1."""
    k_pivot = 0.05
    factor = 10.0
    alpha_s = -0.02

    # At n_s = 1, exponent = 0.5 * alpha_s * (ln(k/k_*))^2 is even in ln(k/k_*)
    p_up = gci.primordial_scalar_power(k_pivot * factor, a_s=2.1e-9, n_s=1.0, alpha_s=alpha_s, k_pivot_mpc_inv=k_pivot)
    p_down = gci.primordial_scalar_power(
        k_pivot / factor, a_s=2.1e-9, n_s=1.0, alpha_s=alpha_s, k_pivot_mpc_inv=k_pivot
    )
    assert math.isclose(p_up, p_down, rel_tol=1e-14)
    assert p_up < 2.1e-9  # negative running suppresses power away from pivot

    # General check with both n_s != 1 and alpha_s != 0
    k = 0.5
    ln_ratio = math.log(k / k_pivot)
    expected = 2.1e-9 * ((k / k_pivot) ** (0.9649 - 1.0 + 0.5 * alpha_s * ln_ratio))
    actual = gci.primordial_scalar_power(k, a_s=2.1e-9, n_s=0.9649, alpha_s=alpha_s, k_pivot_mpc_inv=k_pivot)
    assert math.isclose(actual, expected, rel_tol=1e-13)


@pytest.mark.parametrize("bad_k", [0.0, -0.05, math.nan, math.inf, -math.inf, True, False, "0.05"])
def test_primordial_scalar_power_rejects_bad_k(bad_k: object) -> None:
    with pytest.raises(ValueError):
        gci.primordial_scalar_power(bad_k)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_as", [0.0, -2.1e-9, math.nan, math.inf, True, False, "2.1e-9"])
def test_primordial_scalar_power_rejects_bad_a_s(bad_as: object) -> None:
    with pytest.raises(ValueError):
        gci.primordial_scalar_power(0.05, a_s=bad_as)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_kp", [0.0, -0.05, math.nan, math.inf, True, False, "0.05"])
def test_primordial_scalar_power_rejects_bad_k_pivot(bad_kp: object) -> None:
    with pytest.raises(ValueError):
        gci.primordial_scalar_power(0.05, k_pivot_mpc_inv=bad_kp)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_real", [math.nan, math.inf, -math.inf, True, False, "0.96"])
def test_primordial_scalar_power_rejects_bad_n_s_and_alpha_s(bad_real: object) -> None:
    with pytest.raises(ValueError):
        gci.primordial_scalar_power(0.05, n_s=bad_real)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gci.primordial_scalar_power(0.05, alpha_s=bad_real)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# First-order slow-roll observables (n_s, r, n_t)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("eps", "eta"),
    [
        (1.0 / 120.0, 1.0 / 120.0),  # m^2 phi^2 chaotic inflation at N = 60
        (3.0 / (4.0 * 55.0 * 55.0), -1.0 / 55.0),  # Starobinsky R^2 at N = 55
        (0.005, 0.0),
        (1.0e-4, -0.018),
        (0.02, 0.03),
    ],
)
def test_slow_roll_observables_exact_relations_and_consistency(eps: float, eta: float) -> None:
    """Verify n_s = 1 - 6 eps + 2 eta, r = 16 eps, and exact n_t == -r / 8."""
    n_s, r, n_t = gci.slow_roll_observables(eps, eta)
    assert math.isclose(n_s, 1.0 - 6.0 * eps + 2.0 * eta, rel_tol=1e-15, abs_tol=1e-15)
    assert math.isclose(r, 16.0 * eps, rel_tol=1e-15, abs_tol=1e-15)
    assert math.isclose(n_t, -2.0 * eps, rel_tol=1e-15, abs_tol=1e-15)
    # Single-field consistency relation n_t == -r / 8 to < 1e-14
    assert abs(n_t - (-r / 8.0)) < 1e-14


def test_slow_roll_observables_chaotic_quadratic_benchmark() -> None:
    """For V ~ phi^2 at N = 60, eps = eta = 1/120 -> n_s = 1 - 2/60, r = 8/60."""
    n_efolds = 60.0
    eps = 1.0 / (2.0 * n_efolds)
    eta = 1.0 / (2.0 * n_efolds)
    n_s, r, n_t = gci.slow_roll_observables(eps, eta)
    assert math.isclose(n_s, 1.0 - 2.0 / n_efolds, rel_tol=1e-14)
    assert math.isclose(r, 8.0 / n_efolds, rel_tol=1e-14)
    assert math.isclose(n_t, -1.0 / n_efolds, rel_tol=1e-14)


@pytest.mark.parametrize("bad_eps", [0.0, -0.01, math.nan, math.inf, -math.inf, True, False, "0.01"])
def test_slow_roll_observables_rejects_bad_epsilon(bad_eps: object) -> None:
    with pytest.raises(ValueError):
        gci.slow_roll_observables(bad_eps, 0.0)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_eta", [math.nan, math.inf, -math.inf, True, False, "0.01"])
def test_slow_roll_observables_rejects_bad_eta(bad_eta: object) -> None:
    with pytest.raises(ValueError):
        gci.slow_roll_observables(0.01, bad_eta)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Starobinsky (1980) R^2 / Higgs inflation predictions
# ---------------------------------------------------------------------------


def test_starobinsky80_canonical_n55_in_planck_bicep_window() -> None:
    """At N_e = 55, n_s ~ 0.9636 and r ~ 0.00397, dead-center in Planck+BK18."""
    n_s, r = gci.starobinsky80_predictions()
    assert math.isclose(n_s, 1.0 - 2.0 / 55.0, rel_tol=1e-15)
    assert math.isclose(r, 12.0 / (55.0 * 55.0), rel_tol=1e-15)
    assert math.isclose(n_s, 0.9636363636363636, rel_tol=1e-12)
    assert math.isclose(r, 0.003966942148760331, rel_tol=1e-12)
    # Within 1-sigma of Planck 2018 n_s = 0.9649 +/- 0.0042 and well below BK18 r < 0.036
    assert abs(n_s - 0.9649) < 0.0042
    assert r < 0.036


def test_starobinsky80_n50_and_n60_and_monotonicity() -> None:
    """Verify N_e = 50, 60 exact values and monotonic scaling with N_e."""
    n_s_50, r_50 = gci.starobinsky80_predictions(50.0)
    n_s_60, r_60 = gci.starobinsky80_predictions(60.0)

    assert math.isclose(n_s_50, 0.96, rel_tol=1e-15)
    assert math.isclose(r_50, 0.0048, rel_tol=1e-15)
    assert math.isclose(n_s_60, 1.0 - 1.0 / 30.0, rel_tol=1e-15)
    assert math.isclose(r_60, 1.0 / 300.0, rel_tol=1e-15)
    assert n_s_60 > n_s_50
    assert r_60 < r_50


@pytest.mark.parametrize("bad_n", [0.0, -55.0, math.nan, math.inf, -math.inf, True, False, "55"])
def test_starobinsky80_rejects_bad_n_efolds(bad_n: object) -> None:
    with pytest.raises(ValueError):
        gci.starobinsky80_predictions(bad_n)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Inflationary energy scale V^(1/4) in GeV
# ---------------------------------------------------------------------------


def test_inflation_energy_scale_gut_benchmark_and_zero() -> None:
    """At r = 0.01 and A_s = 2.1e-9, V^(1/4) == 1.06e16 GeV (GUT scale)."""
    v_quarter = gci.inflation_energy_scale_gev(0.01)
    assert math.isclose(v_quarter, 1.06e16, rel_tol=1e-14)
    assert gci.inflation_energy_scale_gev(0.0) == 0.0


def test_inflation_energy_scale_quarter_power_scalings() -> None:
    """V^(1/4) scales strictly as r^(1/4) and A_s^(1/4)."""
    v_base = gci.inflation_energy_scale_gev(0.01, a_s=2.1e-9)
    v_16r = gci.inflation_energy_scale_gev(0.16, a_s=2.1e-9)
    v_16as = gci.inflation_energy_scale_gev(0.01, a_s=16.0 * 2.1e-9)

    assert math.isclose(v_16r / v_base, 2.0, rel_tol=1e-14)
    assert math.isclose(v_16as / v_base, 2.0, rel_tol=1e-14)


@pytest.mark.parametrize("bad_r", [-0.01, math.nan, math.inf, -math.inf, True, False, "0.01"])
def test_inflation_energy_scale_rejects_bad_r(bad_r: object) -> None:
    with pytest.raises(ValueError):
        gci.inflation_energy_scale_gev(bad_r)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_as", [0.0, -2.1e-9, math.nan, math.inf, True, False, "2.1e-9"])
def test_inflation_energy_scale_rejects_bad_a_s(bad_as: object) -> None:
    with pytest.raises(ValueError):
        gci.inflation_energy_scale_gev(0.01, a_s=bad_as)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Lyth (1997) inflaton field excursion bound
# ---------------------------------------------------------------------------


def test_lyth97_field_excursion_benchmarks_and_scalings() -> None:
    """Verify Delta phi / M_Pl >= sqrt(r / 8) * Delta N at CMB and total scales."""
    dphi_cmb = gci.lyth97_field_excursion_m_pl(0.01, delta_n_efolds=4.0)
    assert math.isclose(dphi_cmb, math.sqrt(0.01 / 8.0) * 4.0, rel_tol=1e-15)
    assert math.isclose(dphi_cmb, math.sqrt(2.0) / 10.0, rel_tol=1e-14)

    # Over total N_e = 50 e-folds, r = 0.01 implies super-Planckian excursion (> 1 M_Pl)
    dphi_total = gci.lyth97_field_excursion_m_pl(0.01, delta_n_efolds=50.0)
    assert dphi_total > 1.0
    assert math.isclose(dphi_total / dphi_cmb, 50.0 / 4.0, rel_tol=1e-14)

    # 4x r -> 2x field excursion
    dphi_4r = gci.lyth97_field_excursion_m_pl(0.04, delta_n_efolds=4.0)
    assert math.isclose(dphi_4r / dphi_cmb, 2.0, rel_tol=1e-14)

    # r == 0 -> 0.0
    assert gci.lyth97_field_excursion_m_pl(0.0) == 0.0


@pytest.mark.parametrize("bad_r", [-0.01, math.nan, math.inf, -math.inf, True, False, "0.01"])
def test_lyth97_rejects_bad_r(bad_r: object) -> None:
    with pytest.raises(ValueError):
        gci.lyth97_field_excursion_m_pl(bad_r)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_dn", [0.0, -4.0, math.nan, math.inf, -math.inf, True, False, "4"])
def test_lyth97_rejects_bad_delta_n(bad_dn: object) -> None:
    with pytest.raises(ValueError):
        gci.lyth97_field_excursion_m_pl(0.01, delta_n_efolds=bad_dn)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Tensor power amplitude A_t = r * A_s
# ---------------------------------------------------------------------------


def test_tensor_power_from_r() -> None:
    """A_t = r * A_s, returning 0.0 at r == 0."""
    assert math.isclose(gci.tensor_power_from_r(2.1e-9, 0.01), 2.1e-11, rel_tol=1e-15)
    assert gci.tensor_power_from_r(2.1e-9, 0.0) == 0.0


@pytest.mark.parametrize("bad_as", [0.0, -2.1e-9, math.nan, math.inf, True, False, "2.1e-9"])
def test_tensor_power_from_r_rejects_bad_a_s(bad_as: object) -> None:
    with pytest.raises(ValueError):
        gci.tensor_power_from_r(bad_as, 0.01)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_r", [-0.01, math.nan, math.inf, -math.inf, True, False, "0.01"])
def test_tensor_power_from_r_rejects_bad_r(bad_r: object) -> None:
    with pytest.raises(ValueError):
        gci.tensor_power_from_r(2.1e-9, bad_r)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Frozen summary dataclasses & evaluation helpers
# ---------------------------------------------------------------------------


def test_evaluate_slow_roll_inflation_summary_and_immutability() -> None:
    """SlowRollInflationSummary bundles consistent observables and is frozen."""
    summary = gci.evaluate_slow_roll_inflation(0.0025, -0.01, a_s=2.1e-9, delta_n_efolds=4.0)
    assert isinstance(summary, gci.SlowRollInflationSummary)
    assert math.isclose(summary.r, 0.04, rel_tol=1e-15)
    assert math.isclose(summary.n_s, 1.0 - 6.0 * 0.0025 + 2.0 * (-0.01), rel_tol=1e-15)
    assert abs(summary.n_t - (-summary.r / 8.0)) < 1e-14
    assert math.isclose(summary.a_t, summary.r * summary.a_s, rel_tol=1e-15)
    assert math.isclose(
        summary.energy_scale_gev,
        gci.inflation_energy_scale_gev(summary.r, a_s=summary.a_s),
        rel_tol=1e-15,
    )
    assert math.isclose(
        summary.lyth_delta_phi_m_pl,
        gci.lyth97_field_excursion_m_pl(summary.r, delta_n_efolds=4.0),
        rel_tol=1e-15,
    )

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.r = 0.0  # type: ignore[misc]


def test_evaluate_starobinsky80_inflation_summary_and_immutability() -> None:
    """StarobinskyInflationSummary bundles consistent diagnostics and is frozen."""
    summary = gci.evaluate_starobinsky80_inflation(55.0, a_s=2.1e-9, delta_n_efolds=4.0)
    assert isinstance(summary, gci.StarobinskyInflationSummary)
    assert summary.n_efolds == 55.0
    assert math.isclose(summary.n_s, 1.0 - 2.0 / 55.0, rel_tol=1e-15)
    assert math.isclose(summary.r, 12.0 / 3025.0, rel_tol=1e-15)
    assert abs(summary.n_t - (-summary.r / 8.0)) < 1e-14
    assert math.isclose(summary.a_t, summary.r * summary.a_s, rel_tol=1e-15)
    assert math.isclose(
        summary.energy_scale_gev,
        gci.inflation_energy_scale_gev(summary.r, a_s=summary.a_s),
        rel_tol=1e-15,
    )
    assert math.isclose(
        summary.lyth_delta_phi_m_pl,
        gci.lyth97_field_excursion_m_pl(summary.r, delta_n_efolds=4.0),
        rel_tol=1e-15,
    )

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.n_s = 1.0  # type: ignore[misc]


def test_module_all_exports_exist() -> None:
    """Every symbol listed in __all__ must be importable from the module."""
    for name in gci.__all__:
        assert hasattr(gci, name)
