"""Unit tests for cgs_client.galaxy_cosmic_magnetar_spindown."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.galaxy_cosmic_magnetar_spindown import (
    ARNETT_BETA,
    DAY_S,
    DEFAULT_MOMENT_OF_INERTIA_CGS,
    DEFAULT_NS_RADIUS_KM,
    DEFAULT_OPACITY_CM2_G,
    MagnetarEngineParams,
    MagnetarEngineSummary,
    evaluate_magnetar_engine,
    magnetar_cumulative_energy_erg,
    magnetar_flare_energy_budget_ratio,
    magnetar_magnetic_energy_erg,
    magnetar_rotational_energy_erg,
    magnetar_spindown_luminosity_erg_s,
    magnetar_spindown_time_days,
    slsn_bolometric_luminosity_erg_s,
    slsn_diffusion_time_days,
    slsn_peak_luminosity_and_time,
)


# ---------------------------------------------------------------------------
# Rotational energy reservoir
# ---------------------------------------------------------------------------


def test_rotational_energy_canonical_1ms() -> None:
    e_rot = magnetar_rotational_energy_erg(1.0)
    expected = 2.0 * math.pi * math.pi * DEFAULT_MOMENT_OF_INERTIA_CGS * 1.0e6
    assert math.isclose(e_rot, expected, rel_tol=1.0e-12)
    assert 1.9e52 < e_rot < 2.0e52


def test_rotational_energy_period_scaling() -> None:
    e_1 = magnetar_rotational_energy_erg(1.0)
    e_2 = magnetar_rotational_energy_erg(2.0)
    e_5 = magnetar_rotational_energy_erg(5.0)
    assert math.isclose(e_2 / e_1, 0.25, rel_tol=1.0e-12)
    assert math.isclose(e_5 / e_1, 0.04, rel_tol=1.0e-12)


def test_rotational_energy_moment_of_inertia_scaling() -> None:
    e_std = magnetar_rotational_energy_erg(2.0, moment_of_inertia_cgs=1.0e45)
    e_heavy = magnetar_rotational_energy_erg(2.0, moment_of_inertia_cgs=2.5e45)
    assert math.isclose(e_heavy / e_std, 2.5, rel_tol=1.0e-12)


# ---------------------------------------------------------------------------
# Dipole spin-down timescale
# ---------------------------------------------------------------------------


def test_spindown_time_kasen_bildsten_benchmark() -> None:
    # Kasen & Bildsten (2010) Eq. 2: t_p ~ 4.7 d * B_14^-2 * P_ms^2
    # For B_14 = 1, P_0 = 2 ms -> ~18.96 days
    t_p = magnetar_spindown_time_days(1.0, 2.0)
    assert 18.5 < t_p < 19.5


def test_spindown_time_b_and_p_scalings() -> None:
    t_base = magnetar_spindown_time_days(1.0, 2.0)
    t_2b = magnetar_spindown_time_days(2.0, 2.0)
    t_3p = magnetar_spindown_time_days(1.0, 6.0)
    assert math.isclose(t_2b / t_base, 0.25, rel_tol=1.0e-12)
    assert math.isclose(t_3p / t_base, 9.0, rel_tol=1.0e-12)


def test_spindown_time_radius_inclination_and_inertia_scalings() -> None:
    t_base = magnetar_spindown_time_days(1.0, 2.0, sin2_alpha=1.0, radius_km=10.0)
    t_r12 = magnetar_spindown_time_days(1.0, 2.0, sin2_alpha=1.0, radius_km=12.0)
    t_inc = magnetar_spindown_time_days(1.0, 2.0, sin2_alpha=0.5, radius_km=10.0)
    t_i2 = magnetar_spindown_time_days(1.0, 2.0, moment_of_inertia_cgs=2.0 * DEFAULT_MOMENT_OF_INERTIA_CGS)
    assert math.isclose(t_r12 / t_base, math.pow(10.0 / 12.0, 6.0), rel_tol=1.0e-12)
    assert math.isclose(t_inc / t_base, 2.0, rel_tol=1.0e-12)
    assert math.isclose(t_i2 / t_base, 2.0, rel_tol=1.0e-12)


# ---------------------------------------------------------------------------
# Spin-down luminosity & exact energy conservation
# ---------------------------------------------------------------------------


def test_spindown_luminosity_values_and_decay() -> None:
    e_rot = 5.0e51
    t_p = 20.0
    l0 = magnetar_spindown_luminosity_erg_s(0.0, e_rot, t_p)
    assert math.isclose(l0, e_rot / (t_p * DAY_S), rel_tol=1.0e-12)

    l_tp = magnetar_spindown_luminosity_erg_s(t_p, e_rot, t_p)
    assert math.isclose(l_tp, 0.25 * l0, rel_tol=1.0e-12)

    # Late-time t^-2 scaling
    l_100 = magnetar_spindown_luminosity_erg_s(100.0 * t_p, e_rot, t_p)
    l_200 = magnetar_spindown_luminosity_erg_s(200.0 * t_p, e_rot, t_p)
    assert math.isclose(l_200 / l_100, (101.0 / 201.0) ** 2, rel_tol=1.0e-12)


def test_spindown_luminosity_strictly_decreasing() -> None:
    e_rot = 5.0e51
    t_p = 15.0
    times = [0.0, 1.0, 5.0, 15.0, 50.0, 200.0, 1000.0]
    lums = [magnetar_spindown_luminosity_erg_s(t, e_rot, t_p) for t in times]
    for a, b in zip(lums, lums[1:]):
        assert a > b


def test_cumulative_energy_limits() -> None:
    e_rot = 4.0e51
    t_p = 10.0
    assert magnetar_cumulative_energy_erg(0.0, e_rot, t_p) == 0.0
    assert math.isclose(
        magnetar_cumulative_energy_erg(t_p, e_rot, t_p),
        0.5 * e_rot,
        rel_tol=1.0e-12,
    )
    e_far = magnetar_cumulative_energy_erg(1.0e9 * t_p, e_rot, t_p)
    assert math.isclose(e_far, e_rot, rel_tol=1.0e-8)


def test_exact_energy_conservation_integral_over_zero_to_infinity() -> None:
    # Substitute u = t / (t + t_p) in [0, 1), so t = t_p * u / (1 - u)
    # and dt = t_p / (1 - u)^2 du. Then int_0^inf L_p(t) dt = E_rot exactly.
    e_rot = magnetar_rotational_energy_erg(2.0)
    t_p = magnetar_spindown_time_days(1.0, 2.0)
    n = 1000
    h = 1.0 / float(n)
    total = 0.0
    for i in range(n):
        u_mid = (float(i) + 0.5) * h
        t_days = t_p * u_mid / (1.0 - u_mid)
        dt_du_s = (t_p * DAY_S) / ((1.0 - u_mid) * (1.0 - u_mid))
        total += magnetar_spindown_luminosity_erg_s(t_days, e_rot, t_p) * dt_du_s * h
    assert math.isclose(total, e_rot, rel_tol=1.0e-10)


def test_cumulative_energy_matches_numerical_quadrature() -> None:
    e_rot = 3.0e51
    t_p = 12.0
    t_end = 36.0
    n = 400
    h = t_end / float(n)
    # Composite Simpson's rule on [0, t_end]
    total = magnetar_spindown_luminosity_erg_s(0.0, e_rot, t_p) + magnetar_spindown_luminosity_erg_s(t_end, e_rot, t_p)
    for i in range(1, n):
        t_i = float(i) * h
        w = 4.0 if (i % 2 == 1) else 2.0
        total += w * magnetar_spindown_luminosity_erg_s(t_i, e_rot, t_p)
    e_num = (h * DAY_S / 3.0) * total
    e_exact = magnetar_cumulative_energy_erg(t_end, e_rot, t_p)
    assert math.isclose(e_num, e_exact, rel_tol=1.0e-9)


# ---------------------------------------------------------------------------
# Ejecta diffusion timescale
# ---------------------------------------------------------------------------


def test_diffusion_time_benchmark() -> None:
    t_d = slsn_diffusion_time_days(5.0, 10000.0, DEFAULT_OPACITY_CM2_G)
    assert 35.0 < t_d < 37.0


def test_diffusion_time_scaling_laws() -> None:
    t_base = slsn_diffusion_time_days(5.0, 10000.0, 0.2, beta=ARNETT_BETA)
    t_4m = slsn_diffusion_time_days(20.0, 10000.0, 0.2, beta=ARNETT_BETA)
    t_4v = slsn_diffusion_time_days(5.0, 40000.0, 0.2, beta=ARNETT_BETA)
    t_4k = slsn_diffusion_time_days(5.0, 10000.0, 0.8, beta=ARNETT_BETA)
    t_4b = slsn_diffusion_time_days(5.0, 10000.0, 0.2, beta=4.0 * ARNETT_BETA)

    assert math.isclose(t_4m / t_base, 2.0, rel_tol=1.0e-12)
    assert math.isclose(t_4v / t_base, 0.5, rel_tol=1.0e-12)
    assert math.isclose(t_4k / t_base, 2.0, rel_tol=1.0e-12)
    assert math.isclose(t_4b / t_base, 0.5, rel_tol=1.0e-12)


# ---------------------------------------------------------------------------
# Arnett-integral SLSN bolometric light curve
# ---------------------------------------------------------------------------


def test_bolometric_luminosity_zero_at_t0() -> None:
    assert slsn_bolometric_luminosity_erg_s(0.0, 5.0e51, 20.0, 35.0) == 0.0


def test_bolometric_luminosity_kasen_bildsten_2010_benchmark() -> None:
    # Kasen & Bildsten (2010): P_0 = 2 ms, B = 1e14 G, M_ej = 5 M_sun,
    # v_ej = 1e4 km/s, kappa = 0.2 cm^2/g -> L_peak ~ 10^44 erg/s
    e_rot = magnetar_rotational_energy_erg(2.0)
    t_p = magnetar_spindown_time_days(1.0, 2.0)
    t_d = slsn_diffusion_time_days(5.0, 10000.0, 0.2)
    t_peak, l_peak = slsn_peak_luminosity_and_time(e_rot, t_p, t_d)

    assert 20.0 < t_peak < 60.0
    assert 1.0e44 < l_peak < 5.0e44


def test_bolometric_luminosity_arnett_rule_near_peak() -> None:
    # Arnett's rule: L_bol(t_peak) == L_p(t_peak) in the exact Arnett integral
    # (differentiating L_bol(t) = (2/t_d) e^(-x^2) int_0^t L_p e^(y^2) y dt'
    # yields dL_bol/dt = (2t/t_d^2) * [L_p(t) - L_bol(t)], so at the extremum
    # dL_bol/dt = 0 => L_bol(t_peak) = L_p(t_peak) identically!).
    e_rot = magnetar_rotational_energy_erg(2.0)
    t_p = magnetar_spindown_time_days(1.0, 2.0)
    t_d = slsn_diffusion_time_days(5.0, 10000.0, 0.2)
    t_peak, l_peak = slsn_peak_luminosity_and_time(e_rot, t_p, t_d, n_quad=256)
    l_p_at_peak = magnetar_spindown_luminosity_erg_s(t_peak, e_rot, t_p)
    assert math.isclose(l_peak, l_p_at_peak, rel_tol=1.0e-5)


def test_bolometric_luminosity_constant_heating_analytic_limit() -> None:
    # For t_p >> t_d and t ~ t_d, L_p(t') ~ L_0 is constant, so
    # L_bol(t) -> L_0 * (1 - exp(-(t/t_d)^2))
    e_rot = 1.0e52
    t_p = 1.0e6
    t_d = 30.0
    l0 = e_rot / (t_p * DAY_S)
    for t_days in (5.0, 30.0, 90.0):
        l_num = slsn_bolometric_luminosity_erg_s(t_days, e_rot, t_p, t_d)
        x = t_days / t_d
        l_analytic = l0 * (1.0 - math.exp(-x * x))
        assert math.isclose(l_num, l_analytic, rel_tol=1.0e-3)


def test_bolometric_luminosity_overflow_safety_at_extreme_late_times() -> None:
    e_rot = 5.0e51
    t_p = 20.0
    t_d = 30.0
    for mult in (10.0, 100.0, 1000.0, 1.0e5):
        t_days = mult * t_d
        l_bol = slsn_bolometric_luminosity_erg_s(t_days, e_rot, t_p, t_d)
        l_p = magnetar_spindown_luminosity_erg_s(t_days, e_rot, t_p)
        assert math.isfinite(l_bol)
        assert l_bol > 0.0
        # Optically thin late-time tracking: L_bol(t) -> L_p(t)
        assert math.isclose(l_bol, l_p, rel_tol=5.0e-2 if mult == 10.0 else 1.0e-3)


def test_bolometric_luminosity_continuity_across_regime_switch() -> None:
    # Switch happens at x^2 = 20 -> x = sqrt(20)
    e_rot = 5.0e51
    t_p = 20.0
    t_d = 30.0
    x_switch = math.sqrt(20.0)
    t_below = (x_switch - 1.0e-6) * t_d
    t_above = (x_switch + 1.0e-6) * t_d
    l_below = slsn_bolometric_luminosity_erg_s(t_below, e_rot, t_p, t_d, n_quad=256)
    l_above = slsn_bolometric_luminosity_erg_s(t_above, e_rot, t_p, t_d, n_quad=256)
    assert math.isclose(l_below, l_above, rel_tol=1.0e-5)


def test_bolometric_luminosity_quadrature_convergence_and_odd_n() -> None:
    e_rot = 5.0e51
    t_p = 20.0
    t_d = 35.0
    l_64 = slsn_bolometric_luminosity_erg_s(40.0, e_rot, t_p, t_d, n_quad=64)
    l_65 = slsn_bolometric_luminosity_erg_s(40.0, e_rot, t_p, t_d, n_quad=65)
    l_256 = slsn_bolometric_luminosity_erg_s(40.0, e_rot, t_p, t_d, n_quad=256)
    assert math.isclose(l_64, l_256, rel_tol=1.0e-6)
    assert math.isclose(l_65, l_256, rel_tol=1.0e-6)


def test_bolometric_radiated_energy_less_than_rotational_energy() -> None:
    # Due to adiabatic PdV losses in Arnett (1982), 0 < int_0^inf L_bol dt < E_rot
    e_rot = magnetar_rotational_energy_erg(2.0)
    t_p = magnetar_spindown_time_days(1.0, 2.0)
    t_d = slsn_diffusion_time_days(5.0, 10000.0, 0.2)
    # Integrate on a log-spaced grid from 0.1 d to 1e4 d using trapezoids
    n_pts = 120
    log_min = math.log(0.1)
    log_max = math.log(1.0e4)
    ts = [math.exp(log_min + (log_max - log_min) * (float(i) / float(n_pts - 1))) for i in range(n_pts)]
    ls = [slsn_bolometric_luminosity_erg_s(t, e_rot, t_p, t_d, n_quad=64) for t in ts]
    e_rad = 0.0
    for i in range(n_pts - 1):
        dt_s = (ts[i + 1] - ts[i]) * DAY_S
        e_rad += 0.5 * (ls[i] + ls[i + 1]) * dt_s
    assert 0.0 < e_rad < e_rot


# ---------------------------------------------------------------------------
# Magnetic energy reservoir & flare budget ratio
# ---------------------------------------------------------------------------


def test_magnetic_energy_canonical_b15() -> None:
    e_mag = magnetar_magnetic_energy_erg(1.0, radius_km=DEFAULT_NS_RADIUS_KM)
    expected = (1.0e30 * 1.0e18) / 6.0
    assert math.isclose(e_mag, expected, rel_tol=1.0e-12)
    assert 1.6e47 < e_mag < 1.7e47


def test_magnetic_energy_scaling_laws() -> None:
    e_base = magnetar_magnetic_energy_erg(1.0, radius_km=10.0)
    e_2b = magnetar_magnetic_energy_erg(2.0, radius_km=10.0)
    e_2r = magnetar_magnetic_energy_erg(1.0, radius_km=20.0)
    assert math.isclose(e_2b / e_base, 4.0, rel_tol=1.0e-12)
    assert math.isclose(e_2r / e_base, 8.0, rel_tol=1.0e-12)


def test_flare_energy_budget_ratio() -> None:
    ratio = magnetar_flare_energy_budget_ratio(1.0e46, 1.0)
    assert math.isclose(ratio, 0.06, rel_tol=1.0e-12)
    assert magnetar_flare_energy_budget_ratio(0.0, 1.0) == 0.0


# ---------------------------------------------------------------------------
# Dataclasses & evaluate_magnetar_engine
# ---------------------------------------------------------------------------


def test_evaluate_magnetar_engine_radiative_efficient_regime() -> None:
    params = MagnetarEngineParams(
        p0_ms=2.0,
        b14_gauss=1.0,
        m_ej_msun=5.0,
        v_ej_kms=10000.0,
    )
    summary = evaluate_magnetar_engine(params)
    assert isinstance(summary, MagnetarEngineSummary)
    assert summary.regime == "radiative_efficient"
    assert 0.3 <= summary.spindown_to_diffusion_ratio <= 3.0
    assert 1.0e44 < summary.peak_bolometric_luminosity_erg_s < 5.0e44
    assert summary.initial_spindown_luminosity_erg_s > summary.peak_bolometric_luminosity_erg_s

    as_dict = summary.to_dict()
    assert set(as_dict.keys()) == {
        "rotational_energy_erg",
        "spindown_time_days",
        "initial_spindown_luminosity_erg_s",
        "diffusion_time_days",
        "spindown_to_diffusion_ratio",
        "peak_time_days",
        "peak_bolometric_luminosity_erg_s",
        "magnetic_energy_erg",
        "flare_energy_budget_ratio",
        "regime",
    }


def test_evaluate_magnetar_engine_adiabatic_and_slow_regimes() -> None:
    # Strong B -> short t_p << t_d -> adiabatic_loss_dominated
    fast_params = MagnetarEngineParams(
        p0_ms=1.5,
        b14_gauss=10.0,
        m_ej_msun=8.0,
        v_ej_kms=8000.0,
    )
    fast_summary = evaluate_magnetar_engine(fast_params)
    assert fast_summary.regime == "adiabatic_loss_dominated"
    assert fast_summary.spindown_to_diffusion_ratio < 0.3

    # Weak B -> long t_p >> t_d -> slow_spindown
    slow_params = MagnetarEngineParams(
        p0_ms=5.0,
        b14_gauss=0.3,
        m_ej_msun=3.0,
        v_ej_kms=12000.0,
    )
    slow_summary = evaluate_magnetar_engine(slow_params)
    assert slow_summary.regime == "slow_spindown"
    assert slow_summary.spindown_to_diffusion_ratio > 3.0


def test_dataclasses_are_frozen() -> None:
    params = MagnetarEngineParams(p0_ms=2.0, b14_gauss=1.0, m_ej_msun=5.0, v_ej_kms=10000.0)
    with pytest.raises(FrozenInstanceError):
        setattr(params, "p0_ms", 3.0)

    summary = evaluate_magnetar_engine(params)
    with pytest.raises(FrozenInstanceError):
        setattr(summary, "regime", "other")


# ---------------------------------------------------------------------------
# Input validation & edge cases
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf])
def test_rotational_energy_validation(bad: float) -> None:
    with pytest.raises(ValueError):
        magnetar_rotational_energy_erg(bad)
    with pytest.raises(ValueError):
        magnetar_rotational_energy_erg(2.0, moment_of_inertia_cgs=bad)


@pytest.mark.parametrize("bad", [0.0, -0.5, math.nan, math.inf])
def test_spindown_time_validation(bad: float) -> None:
    with pytest.raises(ValueError):
        magnetar_spindown_time_days(bad, 2.0)
    with pytest.raises(ValueError):
        magnetar_spindown_time_days(1.0, bad)
    with pytest.raises(ValueError):
        magnetar_spindown_time_days(1.0, 2.0, radius_km=bad)
    with pytest.raises(ValueError):
        magnetar_spindown_time_days(1.0, 2.0, moment_of_inertia_cgs=bad)


@pytest.mark.parametrize("bad_sin2", [0.0, -0.2, 1.01, math.nan, math.inf])
def test_spindown_time_sin2_alpha_validation(bad_sin2: float) -> None:
    with pytest.raises(ValueError):
        magnetar_spindown_time_days(1.0, 2.0, sin2_alpha=bad_sin2)


@pytest.mark.parametrize("bad_t", [-0.1, math.nan, math.inf, -math.inf])
def test_spindown_luminosity_and_cumulative_time_validation(bad_t: float) -> None:
    with pytest.raises(ValueError):
        magnetar_spindown_luminosity_erg_s(bad_t, 1.0e51, 10.0)
    with pytest.raises(ValueError):
        magnetar_cumulative_energy_erg(bad_t, 1.0e51, 10.0)
    with pytest.raises(ValueError):
        slsn_bolometric_luminosity_erg_s(bad_t, 1.0e51, 10.0, 20.0)


@pytest.mark.parametrize("bad", [0.0, -2.0, math.nan, math.inf])
def test_diffusion_time_validation(bad: float) -> None:
    with pytest.raises(ValueError):
        slsn_diffusion_time_days(bad, 10000.0, 0.2)
    with pytest.raises(ValueError):
        slsn_diffusion_time_days(5.0, bad, 0.2)
    with pytest.raises(ValueError):
        slsn_diffusion_time_days(5.0, 10000.0, bad)
    with pytest.raises(ValueError):
        slsn_diffusion_time_days(5.0, 10000.0, 0.2, beta=bad)


@pytest.mark.parametrize("bad_n", [0, 1, -4, True, False])
def test_bolometric_luminosity_n_quad_validation(bad_n: int) -> None:
    with pytest.raises(ValueError):
        slsn_bolometric_luminosity_erg_s(10.0, 1.0e51, 10.0, 20.0, n_quad=bad_n)


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf])
def test_magnetic_energy_validation(bad: float) -> None:
    with pytest.raises(ValueError):
        magnetar_magnetic_energy_erg(bad)
    with pytest.raises(ValueError):
        magnetar_magnetic_energy_erg(1.0, radius_km=bad)


@pytest.mark.parametrize("bad_flare", [-1.0e45, math.nan, math.inf])
def test_flare_ratio_validation(bad_flare: float) -> None:
    with pytest.raises(ValueError):
        magnetar_flare_energy_budget_ratio(bad_flare, 1.0)


def test_params_post_init_rejects_invalid_fields() -> None:
    with pytest.raises(ValueError):
        MagnetarEngineParams(p0_ms=-1.0, b14_gauss=1.0, m_ej_msun=5.0, v_ej_kms=10000.0)
    with pytest.raises(ValueError):
        MagnetarEngineParams(p0_ms=2.0, b14_gauss=1.0, m_ej_msun=5.0, v_ej_kms=10000.0, sin2_alpha=1.5)
    with pytest.raises(ValueError):
        MagnetarEngineParams(
            p0_ms=2.0,
            b14_gauss=1.0,
            m_ej_msun=5.0,
            v_ej_kms=10000.0,
            flare_energy_erg=-1.0,
        )
