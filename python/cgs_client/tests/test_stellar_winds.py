"""Unit tests for pure-Python stellar wind bubble, shell, and bow-shock utilities."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.stellar_winds import (
    AU_CM,
    DEFAULT_MU_H,
    G_CGS,
    JULIAN_YEAR_S,
    KM_CM,
    MP_G,
    MSUN_G,
    MYR_S,
    PC_CM,
    STEIGMAN75_RADIUS_COEFF,
    VINK01_ALPHA_MDOT,
    VINK01_ALPHA_VINF,
    WEAVER77_RADIUS_COEFF,
    StellarWindProperties,
    WindBubbleState,
    bow_shock_standoff_radius_pc,
    momentum_driven_bubble_radius_pc,
    vink01_metallicity_wind_scaling,
    weaver77_bubble_radius_pc,
    weaver77_bubble_velocity_kms,
    wind_mechanical_luminosity_erg_s,
    wind_momentum_rate_dyn,
)
from cgs_client.units import AU_CM as UNITS_AU_CM
from cgs_client.units import G_CGS as UNITS_G_CGS
from cgs_client.units import JULIAN_YEAR_S as UNITS_JULIAN_YEAR_S
from cgs_client.units import KM_CM as UNITS_KM_CM
from cgs_client.units import MP_G as UNITS_MP_G
from cgs_client.units import MSUN_G as UNITS_MSUN_G
from cgs_client.units import PC_CM as UNITS_PC_CM


class _FakeBool_:
    """Minimal stand-in mimicking numpy.bool_ when numpy is not installed."""


_FakeBool_.__name__ = "bool_"


def test_constants_match_cgs_client_units() -> None:
    assert AU_CM == UNITS_AU_CM
    assert PC_CM == UNITS_PC_CM
    assert G_CGS == UNITS_G_CGS
    assert MSUN_G == UNITS_MSUN_G
    assert MP_G == UNITS_MP_G
    assert JULIAN_YEAR_S == UNITS_JULIAN_YEAR_S
    assert MYR_S == pytest.approx(1.0e6 * UNITS_JULIAN_YEAR_S, rel=1e-15)
    assert KM_CM == UNITS_KM_CM
    assert DEFAULT_MU_H == 1.4
    assert WEAVER77_RADIUS_COEFF == pytest.approx(0.7628653404809428, rel=1e-12)
    assert math.pow(WEAVER77_RADIUS_COEFF, 5.0) == pytest.approx(
        125.0 / (154.0 * math.pi),
        rel=1e-14,
    )
    assert math.pow(STEIGMAN75_RADIUS_COEFF, 4.0) == pytest.approx(
        3.0 / (2.0 * math.pi),
        rel=1e-14,
    )


def test_wind_mechanical_luminosity_and_momentum_rate_exact_relation() -> None:
    mdot = 1.0e-6  # Msun / yr (typical O-star wind)
    v_inf = 2000.0  # km / s

    pdot = wind_momentum_rate_dyn(mdot, v_inf)
    l_wind = wind_mechanical_luminosity_erg_s(mdot, v_inf)

    # Exact identity: L_w = 0.5 * pdot * v_inf (with v_inf in cm/s).
    assert l_wind == pytest.approx(0.5 * pdot * (v_inf * KM_CM), rel=1e-15)

    # Direct CGS check (~1.26e36 erg/s and ~1.26e28 dyn).
    expected_pdot = (mdot * MSUN_G / JULIAN_YEAR_S) * (v_inf * KM_CM)
    assert pdot == pytest.approx(expected_pdot, rel=1e-15)
    assert 1.25e36 < l_wind < 1.27e36

    # Scaling: L_w ~ Mdot * v_inf^2, pdot ~ Mdot * v_inf.
    assert wind_momentum_rate_dyn(3.0 * mdot, v_inf) == pytest.approx(3.0 * pdot, rel=1e-15)
    assert wind_momentum_rate_dyn(mdot, 2.0 * v_inf) == pytest.approx(2.0 * pdot, rel=1e-15)
    assert wind_mechanical_luminosity_erg_s(3.0 * mdot, v_inf) == pytest.approx(
        3.0 * l_wind,
        rel=1e-15,
    )
    assert wind_mechanical_luminosity_erg_s(mdot, 2.0 * v_inf) == pytest.approx(
        4.0 * l_wind,
        rel=1e-15,
    )


def test_weaver77_bubble_radius_benchmark_and_scalings() -> None:
    # Benchmark: t = 1 Myr, L_w = 1e36 erg/s, n_H = 1 cm^-3.
    # For mu_h = 1.4, R_b ~ 26.25 pc; for mu_h = 1.0, R_b ~ 28.08 pc;
    # for mu_h = 1.27 (Weaver+77 fiducial), R_b ~ 26.77 pc (~27 pc).
    r_default = weaver77_bubble_radius_pc(1.0, 1.0e36, 1.0)
    r_mu1 = weaver77_bubble_radius_pc(1.0, 1.0e36, 1.0, mu_h=1.0)
    r_fid = weaver77_bubble_radius_pc(1.0, 1.0e36, 1.0, mu_h=1.27)

    assert 26.0 < r_default < 26.5
    assert 27.8 < r_mu1 < 28.4
    assert 26.5 < r_fid < 27.1

    # Exact power-law scalings: t^(3/5), L_w^(1/5), n_H^(-1/5), mu_h^(-1/5).
    assert weaver77_bubble_radius_pc(10.0, 1.0e36, 1.0) == pytest.approx(
        r_default * math.pow(10.0, 0.6),
        rel=1e-14,
    )
    assert weaver77_bubble_radius_pc(1.0, 32.0e36, 1.0) == pytest.approx(
        r_default * 2.0,
        rel=1e-14,
    )
    assert weaver77_bubble_radius_pc(1.0, 1.0e36, 32.0) == pytest.approx(
        r_default * 0.5,
        rel=1e-14,
    )
    assert r_default / r_mu1 == pytest.approx(math.pow(DEFAULT_MU_H, -0.2), rel=1e-14)


def test_weaver77_bubble_velocity_exact_derivative_and_scalings() -> None:
    t_myr = 1.5
    l_wind = 2.0e36
    n_h = 0.5

    r_pc = weaver77_bubble_radius_pc(t_myr, l_wind, n_h)
    v_kms = weaver77_bubble_velocity_kms(t_myr, l_wind, n_h)

    # Exact identity: v_b = (3/5) * R_b / t.
    expected_v_kms = 0.6 * (r_pc * PC_CM) / (t_myr * MYR_S * KM_CM)
    assert v_kms == pytest.approx(expected_v_kms, rel=1e-14)

    # Numerical central-difference check of dR_b / dt.
    dt = 1.0e-6 * t_myr
    r_plus = weaver77_bubble_radius_pc(t_myr + dt, l_wind, n_h)
    r_minus = weaver77_bubble_radius_pc(t_myr - dt, l_wind, n_h)
    dr_dt_kms = ((r_plus - r_minus) * PC_CM) / (2.0 * dt * MYR_S * KM_CM)
    assert v_kms == pytest.approx(dr_dt_kms, rel=1e-9)

    # Power-law scalings: v_b ~ t^(-2/5), L_w^(1/5), n_H^(-1/5).
    assert weaver77_bubble_velocity_kms(10.0 * t_myr, l_wind, n_h) == pytest.approx(
        v_kms * math.pow(10.0, -0.4),
        rel=1e-14,
    )
    assert weaver77_bubble_velocity_kms(t_myr, 32.0 * l_wind, n_h) == pytest.approx(
        v_kms * 2.0,
        rel=1e-14,
    )
    assert weaver77_bubble_velocity_kms(t_myr, l_wind, 32.0 * n_h) == pytest.approx(
        v_kms * 0.5,
        rel=1e-14,
    )


def test_momentum_driven_bubble_radius_exact_formula_and_scalings() -> None:
    t_myr = 1.0
    mdot = 1.0e-6
    v_inf = 2000.0
    n_h = 1.0

    pdot = wind_momentum_rate_dyn(mdot, v_inf)
    l_wind = wind_mechanical_luminosity_erg_s(mdot, v_inf)
    r_mom = momentum_driven_bubble_radius_pc(t_myr, pdot, n_h)
    r_eng = weaver77_bubble_radius_pc(t_myr, l_wind, n_h)

    # Direct closed-form check.
    rho_0 = DEFAULT_MU_H * MP_G * n_h
    expected_r_pc = (
        math.pow(3.0 * pdot / (2.0 * math.pi * rho_0), 0.25) * math.sqrt(t_myr * MYR_S) / PC_CM
    )
    assert r_mom == pytest.approx(expected_r_pc, rel=1e-14)

    # At 1 Myr for a fast O-star wind, energy-driven bubble is larger than momentum-driven shell.
    assert r_eng > r_mom > 0.0

    # Exact power-law scalings: t^(1/2), pdot^(1/4), n_H^(-1/4), mu_h^(-1/4).
    assert momentum_driven_bubble_radius_pc(4.0 * t_myr, pdot, n_h) == pytest.approx(
        2.0 * r_mom,
        rel=1e-14,
    )
    assert momentum_driven_bubble_radius_pc(t_myr, 16.0 * pdot, n_h) == pytest.approx(
        2.0 * r_mom,
        rel=1e-14,
    )
    assert momentum_driven_bubble_radius_pc(t_myr, pdot, 16.0 * n_h) == pytest.approx(
        0.5 * r_mom,
        rel=1e-14,
    )
    assert momentum_driven_bubble_radius_pc(
        t_myr,
        pdot,
        n_h,
        mu_h=16.0 * DEFAULT_MU_H,
    ) == pytest.approx(0.5 * r_mom, rel=1e-14)


def test_bow_shock_standoff_radius_ram_pressure_balance_and_scalings() -> None:
    mdot = 1.0e-6
    v_inf = 2000.0
    n_h = 1.0
    v_star = 30.0

    r0_pc = bow_shock_standoff_radius_pc(mdot, v_inf, n_h, v_star)
    r0_cm = r0_pc * PC_CM

    # Exact ram-pressure balance: pdot / (4 pi R_0^2) == rho_0 v_star^2.
    pdot = wind_momentum_rate_dyn(mdot, v_inf)
    rho_0 = DEFAULT_MU_H * MP_G * n_h
    p_wind = pdot / (4.0 * math.pi * r0_cm * r0_cm)
    p_ism = rho_0 * (v_star * KM_CM) ** 2
    assert p_wind == pytest.approx(p_ism, rel=1e-14)

    # Physical scale for a strong O-star wind (1e-6 Msun/yr, 2000 km/s) in n_H = 1 cm^-3
    # moving at 30 km/s (~2.24 pc).
    assert 2.0 < r0_pc < 2.5

    # Exact scalings: Mdot^(1/2), v_inf^(1/2), n_H^(-1/2), v_star^(-1).
    assert bow_shock_standoff_radius_pc(4.0 * mdot, v_inf, n_h, v_star) == pytest.approx(
        2.0 * r0_pc,
        rel=1e-14,
    )
    assert bow_shock_standoff_radius_pc(mdot, 4.0 * v_inf, n_h, v_star) == pytest.approx(
        2.0 * r0_pc,
        rel=1e-14,
    )
    assert bow_shock_standoff_radius_pc(mdot, v_inf, 4.0 * n_h, v_star) == pytest.approx(
        0.5 * r0_pc,
        rel=1e-14,
    )
    assert bow_shock_standoff_radius_pc(mdot, v_inf, n_h, 2.0 * v_star) == pytest.approx(
        0.5 * r0_pc,
        rel=1e-14,
    )


def test_vink01_metallicity_wind_scaling() -> None:
    # Exact (1.0, 1.0, 1.0) at solar metallicity (including int 1 and custom exponents).
    assert vink01_metallicity_wind_scaling(1.0) == (1.0, 1.0, 1.0)
    assert vink01_metallicity_wind_scaling(1) == (1.0, 1.0, 1.0)
    assert vink01_metallicity_wind_scaling(1.0, alpha_mdot=0.69, alpha_vinf=0.19) == (
        1.0,
        1.0,
        1.0,
    )

    # Sub-solar metallicity (0.1 Zsun): wind power drops steeply as Z^(0.85 + 2*0.13) = Z^1.11.
    f_mdot, f_vinf, f_l = vink01_metallicity_wind_scaling(0.1)
    assert f_mdot == pytest.approx(math.pow(0.1, VINK01_ALPHA_MDOT), rel=1e-15)
    assert f_vinf == pytest.approx(math.pow(0.1, VINK01_ALPHA_VINF), rel=1e-15)
    assert f_l == pytest.approx(
        math.pow(0.1, VINK01_ALPHA_MDOT + 2.0 * VINK01_ALPHA_VINF),
        rel=1e-14,
    )
    assert f_l < f_mdot < f_vinf < 1.0

    # Consistency with wind_mechanical_luminosity_erg_s.
    mdot0, vinf0 = 1.0e-6, 2500.0
    l0 = wind_mechanical_luminosity_erg_s(mdot0, vinf0)
    l_scaled = wind_mechanical_luminosity_erg_s(mdot0 * f_mdot, vinf0 * f_vinf)
    assert l_scaled / l0 == pytest.approx(f_l, rel=1e-14)

    # Zero exponents yield unity factors at any metallicity.
    assert vink01_metallicity_wind_scaling(0.2, alpha_mdot=0.0, alpha_vinf=0.0) == pytest.approx(
        (1.0, 1.0, 1.0),
        rel=1e-15,
    )


def test_frozen_dataclasses_construction_and_immutability() -> None:
    wind = StellarWindProperties.from_wind_parameters(1.0e-6, 2000.0)
    assert wind.mdot_msun_yr == 1.0e-6
    assert wind.v_inf_kms == 2000.0
    assert wind.l_wind_erg_s == pytest.approx(
        wind_mechanical_luminosity_erg_s(1.0e-6, 2000.0),
        rel=1e-15,
    )
    assert wind.pdot_wind_dyn == pytest.approx(
        wind_momentum_rate_dyn(1.0e-6, 2000.0),
        rel=1e-15,
    )

    state = WindBubbleState.from_wind_parameters(1.0, 1.0e-6, 2000.0, 1.0)
    assert state.time_myr == 1.0
    assert state.n_h_cm3 == 1.0
    assert state.mu_h == DEFAULT_MU_H
    assert state.radius_energy_pc == pytest.approx(
        weaver77_bubble_radius_pc(1.0, wind.l_wind_erg_s, 1.0),
        rel=1e-15,
    )
    assert state.velocity_energy_kms == pytest.approx(
        weaver77_bubble_velocity_kms(1.0, wind.l_wind_erg_s, 1.0),
        rel=1e-15,
    )
    assert state.radius_momentum_pc == pytest.approx(
        momentum_driven_bubble_radius_pc(1.0, wind.pdot_wind_dyn, 1.0),
        rel=1e-15,
    )

    # Frozen dataclasses reject mutation.
    with pytest.raises(FrozenInstanceError):
        wind.v_inf_kms = 1000.0  # type: ignore[misc]
    with pytest.raises(FrozenInstanceError):
        state.time_myr = 2.0  # type: ignore[misc]

    # Direct construction validates fields.
    with pytest.raises(ValueError, match="mdot_msun_yr"):
        StellarWindProperties(-1.0, 2000.0, 1.0e36, 1.0e28)
    with pytest.raises(ValueError, match="radius_energy_pc"):
        WindBubbleState(1.0, 1.0, 1.4, 0.0, 15.0, 10.0)


@pytest.mark.parametrize(
    "bad",
    [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, _FakeBool_(), "1.0", None],
)
def test_strict_positive_validation_rejects_invalid_inputs(bad: Any) -> None:
    with pytest.raises(ValueError):
        wind_momentum_rate_dyn(bad, 2000.0)
    with pytest.raises(ValueError):
        wind_momentum_rate_dyn(1.0e-6, bad)
    with pytest.raises(ValueError):
        wind_mechanical_luminosity_erg_s(bad, 2000.0)
    with pytest.raises(ValueError):
        wind_mechanical_luminosity_erg_s(1.0e-6, bad)
    with pytest.raises(ValueError):
        weaver77_bubble_radius_pc(bad, 1.0e36, 1.0)
    with pytest.raises(ValueError):
        weaver77_bubble_radius_pc(1.0, bad, 1.0)
    with pytest.raises(ValueError):
        weaver77_bubble_radius_pc(1.0, 1.0e36, bad)
    with pytest.raises(ValueError):
        weaver77_bubble_radius_pc(1.0, 1.0e36, 1.0, mu_h=bad)
    with pytest.raises(ValueError):
        weaver77_bubble_velocity_kms(bad, 1.0e36, 1.0)
    with pytest.raises(ValueError):
        momentum_driven_bubble_radius_pc(bad, 1.0e28, 1.0)
    with pytest.raises(ValueError):
        momentum_driven_bubble_radius_pc(1.0, bad, 1.0)
    with pytest.raises(ValueError):
        momentum_driven_bubble_radius_pc(1.0, 1.0e28, bad)
    with pytest.raises(ValueError):
        momentum_driven_bubble_radius_pc(1.0, 1.0e28, 1.0, mu_h=bad)
    with pytest.raises(ValueError):
        bow_shock_standoff_radius_pc(bad, 2000.0, 1.0, 30.0)
    with pytest.raises(ValueError):
        bow_shock_standoff_radius_pc(1.0e-6, bad, 1.0, 30.0)
    with pytest.raises(ValueError):
        bow_shock_standoff_radius_pc(1.0e-6, 2000.0, bad, 30.0)
    with pytest.raises(ValueError):
        bow_shock_standoff_radius_pc(1.0e-6, 2000.0, 1.0, bad)
    with pytest.raises(ValueError):
        bow_shock_standoff_radius_pc(1.0e-6, 2000.0, 1.0, 30.0, mu_h=bad)
    with pytest.raises(ValueError):
        vink01_metallicity_wind_scaling(bad)


@pytest.mark.parametrize("bad_exp", [math.nan, math.inf, -math.inf, True, False, _FakeBool_(), "1"])
def test_vink01_rejects_invalid_exponents(bad_exp: Any) -> None:
    with pytest.raises(ValueError):
        vink01_metallicity_wind_scaling(0.5, alpha_mdot=bad_exp)
    with pytest.raises(ValueError):
        vink01_metallicity_wind_scaling(0.5, alpha_vinf=bad_exp)


def test_overflow_raises_overflow_error() -> None:
    with pytest.raises(OverflowError):
        wind_momentum_rate_dyn(1.0e300, 1.0e20)
    with pytest.raises(OverflowError):
        wind_mechanical_luminosity_erg_s(1.0e200, 1.0e100)
    with pytest.raises(OverflowError):
        vink01_metallicity_wind_scaling(10.0, alpha_mdot=1000.0)
