"""Unit tests for pure-Python Rankine-Hugoniot shock and Sedov-Taylor blast-wave physics."""

from __future__ import annotations

import math

import pytest

from cgs_client.shock_physics import (
    DEFAULT_GAMMA_MONATOMIC,
    DEFAULT_MU_IONIZED,
    DEFAULT_SEDOV_XI0,
    DEFAULT_X_H,
    KB_ERG_K,
    KM_CM,
    KYR_S,
    MP_G,
    PC_CM,
    mach_from_density_ratio,
    rankine_hugoniot_density_ratio,
    rankine_hugoniot_pressure_ratio,
    rankine_hugoniot_temperature_ratio,
    sedov_taylor_radius_pc,
    sedov_taylor_velocity_kms,
    strong_shock_temperature_k,
)


def test_rankine_hugoniot_sonic_unity_jump() -> None:
    for gamma in (5.0 / 3.0, 7.0 / 5.0, 4.0 / 3.0, 2.0):
        assert rankine_hugoniot_density_ratio(1.0, gamma=gamma) == pytest.approx(1.0, rel=1e-15)
        assert rankine_hugoniot_pressure_ratio(1.0, gamma=gamma) == pytest.approx(1.0, rel=1e-15)
        assert rankine_hugoniot_temperature_ratio(1.0, gamma=gamma) == pytest.approx(
            1.0, rel=1e-15
        )
        assert mach_from_density_ratio(1.0, gamma=gamma) == pytest.approx(1.0, rel=1e-15)

    # Integer Mach input should be accepted identically.
    assert rankine_hugoniot_density_ratio(1) == pytest.approx(1.0, rel=1e-15)
    assert rankine_hugoniot_pressure_ratio(1) == pytest.approx(1.0, rel=1e-15)
    assert rankine_hugoniot_temperature_ratio(1) == pytest.approx(1.0, rel=1e-15)


def test_rankine_hugoniot_strong_shock_limits_and_monotonicity() -> None:
    # Monatomic ideal gas (gamma = 5/3): rho2/rho1 -> 4.
    assert rankine_hugoniot_density_ratio(1.0e4) == pytest.approx(4.0, rel=1e-7)
    assert rankine_hugoniot_density_ratio(1.0e8) == pytest.approx(4.0, rel=1e-14)
    # Very large Mach number must not overflow float64.
    assert rankine_hugoniot_density_ratio(1.0e200) == pytest.approx(4.0, rel=1e-15)

    # Diatomic gas (gamma = 7/5): rho2/rho1 -> 6.
    assert rankine_hugoniot_density_ratio(1.0e8, gamma=1.4) == pytest.approx(6.0, rel=1e-14)

    # Relativistic gas (gamma = 4/3): rho2/rho1 -> 7.
    assert rankine_hugoniot_density_ratio(1.0e8, gamma=4.0 / 3.0) == pytest.approx(7.0, rel=1e-14)

    # Strict monotonicity in Mach number for density, pressure, and temperature jumps.
    machs = (1.0, 1.2, 2.0, 3.5, 10.0, 50.0)
    rho_vals = [rankine_hugoniot_density_ratio(m) for m in machs]
    p_vals = [rankine_hugoniot_pressure_ratio(m) for m in machs]
    t_vals = [rankine_hugoniot_temperature_ratio(m) for m in machs]
    for seq in (rho_vals, p_vals, t_vals):
        for prev, curr in zip(seq, seq[1:]):
            assert curr > prev


def test_rankine_hugoniot_exact_values_and_thermodynamic_identity() -> None:
    # Exact analytical values for gamma = 5/3 at M = 2:
    # rho2/rho1 = (8/3 * 4) / (2/3 * 4 + 2) = (32/3) / (14/3) = 16/7
    # P2/P1     = (10/3 * 4 - 2/3) / (8/3)  = (38/3) / (8/3)  = 19/4
    # T2/T1     = (19/4) / (16/7)           = 133/64
    assert rankine_hugoniot_density_ratio(2.0) == pytest.approx(16.0 / 7.0, rel=1e-15)
    assert rankine_hugoniot_pressure_ratio(2.0) == pytest.approx(19.0 / 4.0, rel=1e-15)
    assert rankine_hugoniot_temperature_ratio(2.0) == pytest.approx(133.0 / 64.0, rel=1e-15)

    # Verify exact ideal-gas identity T2/T1 == (P2/P1) / (rho2/rho1) across parameters.
    for gamma in (5.0 / 3.0, 7.0 / 5.0, 4.0 / 3.0):
        for mach in (1.0, 1.5, 3.0, 10.0, 100.0):
            rho_r = rankine_hugoniot_density_ratio(mach, gamma=gamma)
            p_r = rankine_hugoniot_pressure_ratio(mach, gamma=gamma)
            t_r = rankine_hugoniot_temperature_ratio(mach, gamma=gamma)
            assert t_r == pytest.approx(p_r / rho_r, rel=1e-15)


def test_mach_from_density_ratio_round_trip() -> None:
    for gamma in (5.0 / 3.0, 7.0 / 5.0, 4.0 / 3.0):
        for mach in (1.0, 1.01, 1.5, 2.0, 3.5, 10.0, 50.0, 500.0):
            r = rankine_hugoniot_density_ratio(mach, gamma=gamma)
            recovered = mach_from_density_ratio(r, gamma=gamma)
            assert recovered == pytest.approx(mach, rel=1e-11)


def test_mach_from_density_ratio_rejects_out_of_domain() -> None:
    # Below sonic compression ratio (< 1).
    for bad_r in (-2.0, 0.0, 0.5, 0.999999999):
        with pytest.raises(ValueError, match="density_ratio"):
            mach_from_density_ratio(bad_r)

    # At or above strong-shock asymptote (gamma + 1) / (gamma - 1) = 4 for gamma = 5/3.
    for bad_r in (4.0, 4.0 + 1e-12, 5.0, 100.0):
        with pytest.raises(ValueError, match="strong-shock limit"):
            mach_from_density_ratio(bad_r)

    # At or above strong-shock asymptote = 6 for gamma = 7/5, and 7 for gamma = 4/3.
    with pytest.raises(ValueError, match="strong-shock limit"):
        mach_from_density_ratio(6.0, gamma=1.4)
    with pytest.raises(ValueError, match="strong-shock limit"):
        mach_from_density_ratio(6.1, gamma=1.4)
    with pytest.raises(ValueError, match="strong-shock limit"):
        mach_from_density_ratio(7.0, gamma=4.0 / 3.0)


def test_strong_shock_temperature_k_reference_and_asymptotic_consistency() -> None:
    # v_s = 1000 km/s, mu = 0.59, gamma = 5/3 -> (3/16) * (mu * m_p / k_B) * v_s^2
    t_1000 = strong_shock_temperature_k(1000.0)
    expected = (3.0 / 16.0) * (DEFAULT_MU_IONIZED * MP_G / KB_ERG_K) * (1000.0 * KM_CM) ** 2
    assert t_1000 == pytest.approx(expected, rel=1e-15)
    assert 1.33e7 < t_1000 < 1.35e7

    # For mu = 0.61 (solar metallicity ionized gas), T2(1000 km/s) ~ 1.385e7 K.
    t_1000_solar = strong_shock_temperature_k(1000.0, mu=0.61)
    assert t_1000_solar == pytest.approx(1.385e7, rel=5e-3)

    # Exact v_s^2 and linear mu scaling, and zero velocity -> zero temperature.
    assert strong_shock_temperature_k(0.0) == 0.0
    assert strong_shock_temperature_k(2000.0) == pytest.approx(4.0 * t_1000, rel=1e-15)
    assert strong_shock_temperature_k(1000.0, mu=2.0 * DEFAULT_MU_IONIZED) == pytest.approx(
        2.0 * t_1000, rel=1e-15
    )

    # Diatomic gas (gamma = 7/5): 2*(gamma-1)/(gamma+1)^2 = 0.8 / 5.76 = 5/36.
    t_diatomic = strong_shock_temperature_k(1000.0, gamma=1.4)
    expected_diatomic = (
        (5.0 / 36.0) * (DEFAULT_MU_IONIZED * MP_G / KB_ERG_K) * (1000.0 * KM_CM) ** 2
    )
    assert t_diatomic == pytest.approx(expected_diatomic, rel=1e-15)

    # Cross-check against exact Rankine-Hugoniot temperature jump at high Mach number:
    # c_s = sqrt(gamma * k_B * T1 / (mu * m_p)), v_s = M * c_s -> T1 * (T2/T1) -> T2_strong.
    t1_k = 1.0e4
    mach = 1.0e4
    c_s_kms = (
        math.sqrt(DEFAULT_GAMMA_MONATOMIC * KB_ERG_K * t1_k / (DEFAULT_MU_IONIZED * MP_G))
        / KM_CM
    )
    t2_rh = t1_k * rankine_hugoniot_temperature_ratio(mach)
    t2_strong = strong_shock_temperature_k(mach * c_s_kms)
    assert t2_rh == pytest.approx(t2_strong, rel=1e-7)


def test_sedov_taylor_radius_velocity_and_scaling() -> None:
    # Canonical core-collapse SNR: E = 1e51 erg, n_H = 1 cm^-3, age = 10 kyr.
    e0 = 1.0e51
    n0 = 1.0
    t0 = 10.0

    r_pc = sedov_taylor_radius_pc(e0, n0, t0)
    v_kms = sedov_taylor_velocity_kms(e0, n0, t0)

    # Direct analytical formula check.
    rho0 = (n0 * MP_G) / DEFAULT_X_H
    expected_r_pc = DEFAULT_SEDOV_XI0 * math.pow(e0 * (t0 * KYR_S) ** 2 / rho0, 0.2) / PC_CM
    expected_v_kms = 0.4 * (expected_r_pc * PC_CM) / (t0 * KYR_S) / KM_CM

    assert r_pc == pytest.approx(expected_r_pc, rel=1e-14)
    assert v_kms == pytest.approx(expected_v_kms, rel=1e-14)
    assert 12.0 < r_pc < 13.5
    assert 470.0 < v_kms < 530.0

    # Exact kinematic identity: v_s = 0.4 * R / t.
    assert v_kms == pytest.approx(0.4 * (r_pc * PC_CM) / (t0 * KYR_S * KM_CM), rel=1e-15)

    # Exact self-similar power-law scalings:
    # R ~ E^(1/5) * n_H^(-1/5) * t^(2/5) * xi0 * X_H^(1/5)
    assert sedov_taylor_radius_pc(32.0 * e0, n0, t0) == pytest.approx(2.0 * r_pc, rel=1e-14)
    assert sedov_taylor_radius_pc(e0, 32.0 * n0, t0) == pytest.approx(0.5 * r_pc, rel=1e-14)
    assert sedov_taylor_radius_pc(e0, n0, 32.0 * t0) == pytest.approx(4.0 * r_pc, rel=1e-14)
    assert sedov_taylor_radius_pc(e0, n0, t0, xi0=2.0 * DEFAULT_SEDOV_XI0) == pytest.approx(
        2.0 * r_pc, rel=1e-14
    )
    assert sedov_taylor_radius_pc(e0, n0, t0, x_h=DEFAULT_X_H / 32.0) == pytest.approx(
        0.5 * r_pc, rel=1e-14
    )

    # Velocity scalings: v_s ~ E^(1/5) * n_H^(-1/5) * t^(-3/5)
    assert sedov_taylor_velocity_kms(32.0 * e0, n0, t0) == pytest.approx(2.0 * v_kms, rel=1e-14)
    assert sedov_taylor_velocity_kms(e0, 32.0 * n0, t0) == pytest.approx(0.5 * v_kms, rel=1e-14)
    assert sedov_taylor_velocity_kms(e0, n0, 32.0 * t0) == pytest.approx(v_kms / 8.0, rel=1e-14)

    # Extreme AGN outburst energy must remain finite without intermediate overflow.
    r_agn = sedov_taylor_radius_pc(1.0e62, 1.0e-3, 1.0e5)
    v_agn = sedov_taylor_velocity_kms(1.0e62, 1.0e-3, 1.0e5)
    assert math.isfinite(r_agn) and r_agn > 0.0
    assert math.isfinite(v_agn) and v_agn > 0.0


def test_validation_guards_booleans_non_finite_and_domains() -> None:
    class _FakeNumpyBool(int):
        pass

    _FakeNumpyBool.__name__ = "bool_"
    fake_bool = _FakeNumpyBool(1)

    bad_scalars: tuple[object, ...] = (
        True,
        False,
        fake_bool,
        float("nan"),
        float("inf"),
        float("-inf"),
        "2.0",
        None,
    )

    for bad in bad_scalars:
        with pytest.raises(ValueError):
            rankine_hugoniot_density_ratio(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            rankine_hugoniot_pressure_ratio(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            rankine_hugoniot_temperature_ratio(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            mach_from_density_ratio(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            strong_shock_temperature_k(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sedov_taylor_radius_pc(bad, 1.0, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sedov_taylor_radius_pc(1e51, bad, 10.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sedov_taylor_radius_pc(1e51, 1.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sedov_taylor_velocity_kms(bad, 1.0, 10.0)  # type: ignore[arg-type]

    # Invalid Mach (< 1) and invalid gamma (<= 1).
    for bad_mach in (-1.0, 0.0, 0.5, 0.999999):
        with pytest.raises(ValueError, match="mach"):
            rankine_hugoniot_density_ratio(bad_mach)
        with pytest.raises(ValueError, match="mach"):
            rankine_hugoniot_pressure_ratio(bad_mach)
        with pytest.raises(ValueError, match="mach"):
            rankine_hugoniot_temperature_ratio(bad_mach)

    for bad_gamma in (-1.0, 0.0, 0.5, 1.0):
        with pytest.raises(ValueError, match="gamma"):
            rankine_hugoniot_density_ratio(2.0, gamma=bad_gamma)
        with pytest.raises(ValueError, match="gamma"):
            rankine_hugoniot_pressure_ratio(2.0, gamma=bad_gamma)
        with pytest.raises(ValueError, match="gamma"):
            rankine_hugoniot_temperature_ratio(2.0, gamma=bad_gamma)
        with pytest.raises(ValueError, match="gamma"):
            mach_from_density_ratio(2.0, gamma=bad_gamma)
        with pytest.raises(ValueError, match="gamma"):
            strong_shock_temperature_k(1000.0, gamma=bad_gamma)

    # Invalid velocity / mu for strong_shock_temperature_k.
    with pytest.raises(ValueError, match="v_shock_kms"):
        strong_shock_temperature_k(-10.0)
    for bad_mu in (-0.5, 0.0):
        with pytest.raises(ValueError, match="mu"):
            strong_shock_temperature_k(1000.0, mu=bad_mu)

    # Invalid Sedov-Taylor domain arguments.
    for bad_pos in (-1.0, 0.0):
        with pytest.raises(ValueError, match="energy_erg"):
            sedov_taylor_radius_pc(bad_pos, 1.0, 10.0)
        with pytest.raises(ValueError, match="n_h_cm3"):
            sedov_taylor_radius_pc(1e51, bad_pos, 10.0)
        with pytest.raises(ValueError, match="age_kyr"):
            sedov_taylor_radius_pc(1e51, 1.0, bad_pos)
        with pytest.raises(ValueError, match="xi0"):
            sedov_taylor_radius_pc(1e51, 1.0, 10.0, xi0=bad_pos)
        with pytest.raises(ValueError, match="energy_erg"):
            sedov_taylor_velocity_kms(bad_pos, 1.0, 10.0)

    for bad_xh in (-0.1, 0.0, 1.0001, 2.0):
        with pytest.raises(ValueError, match="x_h"):
            sedov_taylor_radius_pc(1e51, 1.0, 10.0, x_h=bad_xh)
        with pytest.raises(ValueError, match="x_h"):
            sedov_taylor_velocity_kms(1e51, 1.0, 10.0, x_h=bad_xh)
