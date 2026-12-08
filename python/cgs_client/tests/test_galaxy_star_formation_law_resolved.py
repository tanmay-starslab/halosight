"""Unit tests for spatially resolved galaxy star-formation laws."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.galaxy_star_formation_law_resolved import (
    BIGIEL08_DEFAULT_T_DEP_H2_GYR,
    KPC_PER_KMS_IN_GYR,
    SHI11_DEFAULT_ALPHA_GAS,
    SHI11_DEFAULT_ALPHA_STAR,
    SHI11_DEFAULT_LOG10_NORM,
    SIGMA_TO_SFR_FACTOR,
    SILK_ELMEGREEN_DEFAULT_EPS_ORB,
    Bigiel08MolecularLaw,
    ResolvedStarFormationSummary,
    Shi11ExtendedKSLaw,
    SilkElmegreenLaw,
    bigiel08_molecular_sigma_sfr,
    molecular_star_formation_efficiency_per_orbit,
    orbital_period_gyr,
    resolved_gas_depletion_time_gyr,
    shi11_extended_ks_sigma_sfr,
    silk_elmegreen_sigma_sfr,
)

# ---------------------------------------------------------------------------
# Physical constants & canonical defaults
# ---------------------------------------------------------------------------


def test_physical_constants_and_defaults() -> None:
    assert SIGMA_TO_SFR_FACTOR == pytest.approx(1.0e-3, rel=0.0, abs=0.0)
    assert KPC_PER_KMS_IN_GYR == pytest.approx(0.9777922216807891, rel=1e-12)
    assert BIGIEL08_DEFAULT_T_DEP_H2_GYR == 2.0
    assert SILK_ELMEGREEN_DEFAULT_EPS_ORB == 0.10
    assert SHI11_DEFAULT_LOG10_NORM == -4.76
    assert SHI11_DEFAULT_ALPHA_STAR == 0.48
    assert SHI11_DEFAULT_ALPHA_GAS == 1.0


# ---------------------------------------------------------------------------
# Bigiel et al. (2008) / Leroy et al. (2008) molecular star-formation law
# ---------------------------------------------------------------------------


def test_bigiel08_canonical_benchmark() -> None:
    # Sigma_H2 = 10 Msun/pc^2, t_dep = 2.0 Gyr => 0.005 Msun/yr/kpc^2
    sfr = bigiel08_molecular_sigma_sfr(10.0, t_dep_h2_gyr=2.0)
    assert sfr == pytest.approx(0.005, rel=1e-15)
    assert bigiel08_molecular_sigma_sfr(10.0) == pytest.approx(0.005, rel=1e-15)


def test_bigiel08_linear_scaling_and_depletion_scaling() -> None:
    s1 = bigiel08_molecular_sigma_sfr(25.0, t_dep_h2_gyr=2.0)
    s2 = bigiel08_molecular_sigma_sfr(100.0, t_dep_h2_gyr=2.0)
    s3 = bigiel08_molecular_sigma_sfr(25.0, t_dep_h2_gyr=1.0)
    assert s2 == pytest.approx(4.0 * s1, rel=1e-15)
    assert s3 == pytest.approx(2.0 * s1, rel=1e-15)


@pytest.mark.parametrize(
    ("sigma_h2", "t_dep"),
    [
        (1.0, 2.0),
        (10.0, 2.0),
        (150.0, 1.5),
        (500.0, 0.4),
        (0.05, 3.2),
    ],
)
def test_bigiel08_exact_inverse_with_depletion_time(sigma_h2: float, t_dep: float) -> None:
    sfr = bigiel08_molecular_sigma_sfr(sigma_h2, t_dep_h2_gyr=t_dep)
    recovered = resolved_gas_depletion_time_gyr(sigma_h2, sfr)
    assert recovered == pytest.approx(t_dep, rel=1e-14)


# ---------------------------------------------------------------------------
# Orbital period & Silk-Elmegreen dynamical star-formation law
# ---------------------------------------------------------------------------


def test_orbital_period_milky_way_solar_circle() -> None:
    # R = 8.2 kpc, v_c = 220 km/s => t_orb ~ 0.229 Gyr
    t_orb = orbital_period_gyr(8.2, 220.0)
    assert t_orb == pytest.approx(0.22899058050027998, rel=1e-12)
    assert round(t_orb, 3) == 0.229


def test_orbital_period_scaling() -> None:
    t1 = orbital_period_gyr(5.0, 200.0)
    t2 = orbital_period_gyr(10.0, 200.0)
    t3 = orbital_period_gyr(5.0, 100.0)
    assert t2 == pytest.approx(2.0 * t1, rel=1e-15)
    assert t3 == pytest.approx(2.0 * t1, rel=1e-15)


def test_silk_elmegreen_canonical_values() -> None:
    # Sigma_gas = 20 Msun/pc^2, t_orb = 0.2 Gyr, eps_orb = 0.10 => 0.01 Msun/yr/kpc^2
    sfr = silk_elmegreen_sigma_sfr(20.0, 0.2, eps_orb=0.10)
    assert sfr == pytest.approx(0.01, rel=1e-15)
    assert silk_elmegreen_sigma_sfr(20.0, 0.2) == pytest.approx(0.01, rel=1e-15)

    # Boundary eps_orb = 1.0 (100% conversion per orbit) is permitted
    sfr_max = silk_elmegreen_sigma_sfr(20.0, 0.2, eps_orb=1.0)
    assert sfr_max == pytest.approx(0.10, rel=1e-15)


@pytest.mark.parametrize(
    ("sigma_gas", "t_orb", "eps_orb"),
    [
        (10.0, 0.229, 0.10),
        (100.0, 0.05, 0.05),
        (5.0, 0.5, 0.20),
        (50.0, 0.12, 1.0),
    ],
)
def test_silk_elmegreen_roundtrip_efficiency_per_orbit(
    sigma_gas: float, t_orb: float, eps_orb: float
) -> None:
    sfr = silk_elmegreen_sigma_sfr(sigma_gas, t_orb, eps_orb=eps_orb)
    t_dep = resolved_gas_depletion_time_gyr(sigma_gas, sfr)
    assert t_dep == pytest.approx(t_orb / eps_orb, rel=1e-14)
    eps_recovered = molecular_star_formation_efficiency_per_orbit(t_orb, t_dep)
    assert eps_recovered == pytest.approx(eps_orb, rel=1e-14)


def test_milky_way_solar_circle_bigiel_vs_silk_elmegreen_consistency() -> None:
    # At the solar circle (R=8.2 kpc, v_c=220 km/s), t_orb ~ 0.229 Gyr.
    # Silk-Elmegreen with eps_orb=0.10 predicts t_dep ~ 2.29 Gyr, close to
    # Bigiel+08's 2.0 Gyr molecular depletion time.
    t_orb = orbital_period_gyr(8.2, 220.0)
    sfr_bigiel = bigiel08_molecular_sigma_sfr(10.0)
    sfr_se = silk_elmegreen_sigma_sfr(10.0, t_orb)
    assert sfr_se / sfr_bigiel == pytest.approx(2.0 * 0.10 / t_orb, rel=1e-14)
    assert 0.8 < sfr_se / sfr_bigiel < 1.0


# ---------------------------------------------------------------------------
# Shi et al. (2011) extended Kennicutt-Schmidt law
# ---------------------------------------------------------------------------


def test_shi11_extended_ks_benchmark() -> None:
    # Sigma_gas = 10, Sigma_star = 100 Msun/pc^2:
    # 10^(-4.76) * 100^0.48 * 10^1.0 = 10^(-4.76 + 0.96 + 1.0) = 10^(-2.80)
    sfr = shi11_extended_ks_sigma_sfr(10.0, 100.0)
    assert sfr == pytest.approx(10.0 ** (-2.80), rel=1e-14)


def test_shi11_stellar_gravity_suppression_in_outer_disk() -> None:
    # At fixed Sigma_gas, lower Sigma_star (outer disk / dwarf) yields lower Sigma_SFR
    # and longer gas depletion time.
    sfr_inner = shi11_extended_ks_sigma_sfr(10.0, 500.0)
    sfr_outer = shi11_extended_ks_sigma_sfr(10.0, 5.0)
    assert sfr_inner > sfr_outer
    assert sfr_inner / sfr_outer == pytest.approx(100.0**0.48, rel=1e-14)

    t_dep_inner = resolved_gas_depletion_time_gyr(10.0, sfr_inner)
    t_dep_outer = resolved_gas_depletion_time_gyr(10.0, sfr_outer)
    assert t_dep_outer > t_dep_inner


def test_shi11_reduces_to_pure_gas_ks_when_alpha_star_zero() -> None:
    s1 = shi11_extended_ks_sigma_sfr(
        20.0, 10.0, log10_norm=-3.6, alpha_star=0.0, alpha_gas=1.4
    )
    s2 = shi11_extended_ks_sigma_sfr(
        20.0, 1000.0, log10_norm=-3.6, alpha_star=0.0, alpha_gas=1.4
    )
    assert s1 == pytest.approx(s2, rel=1e-15)
    assert s1 == pytest.approx((10.0**-3.6) * (20.0**1.4), rel=1e-14)


# ---------------------------------------------------------------------------
# Frozen dataclasses & summary objects
# ---------------------------------------------------------------------------


def test_bigiel08_dataclass_behavior() -> None:
    law = Bigiel08MolecularLaw(t_dep_h2_gyr=2)
    assert isinstance(law.t_dep_h2_gyr, float)
    assert law.sfe_h2_per_gyr == pytest.approx(0.5, rel=1e-15)
    assert law.sigma_sfr(10.0) == pytest.approx(0.005, rel=1e-15)

    summary = law.evaluate(10.0)
    assert isinstance(summary, ResolvedStarFormationSummary)
    assert summary.model == "bigiel08_molecular"
    assert summary.sigma_gas_msun_pc2 == 10.0
    assert summary.sigma_sfr_msun_yr_kpc2 == pytest.approx(0.005, rel=1e-15)
    assert summary.t_dep_gyr == pytest.approx(2.0, rel=1e-14)
    assert summary.sfe_per_gyr == pytest.approx(0.5, rel=1e-14)
    assert summary.t_orb_gyr is None
    assert summary.eps_orb is None
    assert summary.sigma_star_msun_pc2 is None

    summary_orb = law.evaluate(10.0, t_orb_gyr=0.2)
    assert summary_orb.t_orb_gyr == pytest.approx(0.2)
    assert summary_orb.eps_orb == pytest.approx(0.1, rel=1e-14)

    with pytest.raises(dataclasses.FrozenInstanceError):
        law.t_dep_h2_gyr = 1.5  # type: ignore[misc]


def test_silk_elmegreen_dataclass_behavior() -> None:
    law = SilkElmegreenLaw(eps_orb=0.10)
    t_orb = orbital_period_gyr(8.2, 220.0)
    assert law.sigma_sfr_at_radius(10.0, 8.2, 220.0) == pytest.approx(
        law.sigma_sfr(10.0, t_orb), rel=1e-15
    )

    summary = law.evaluate(20.0, 0.2)
    assert summary.model == "silk_elmegreen"
    assert summary.sigma_sfr_msun_yr_kpc2 == pytest.approx(0.01, rel=1e-15)
    assert summary.t_dep_gyr == pytest.approx(2.0, rel=1e-14)
    assert summary.t_orb_gyr == pytest.approx(0.2)
    assert summary.eps_orb == pytest.approx(0.10, rel=1e-14)
    assert summary.sigma_star_msun_pc2 is None

    with pytest.raises(dataclasses.FrozenInstanceError):
        law.eps_orb = 0.2  # type: ignore[misc]


def test_shi11_dataclass_behavior() -> None:
    law = Shi11ExtendedKSLaw()
    sfr = law.sigma_sfr(10.0, 100.0)
    assert sfr == pytest.approx(10.0 ** (-2.80), rel=1e-14)
    t_dep = law.depletion_time_gyr(10.0, 100.0)
    assert t_dep == pytest.approx(resolved_gas_depletion_time_gyr(10.0, sfr), rel=1e-15)

    summary = law.evaluate(10.0, 100.0, t_orb_gyr=0.25)
    assert summary.model == "shi11_extended_ks"
    assert summary.sigma_star_msun_pc2 == 100.0
    assert summary.t_dep_gyr == pytest.approx(t_dep, rel=1e-15)
    assert summary.t_orb_gyr == 0.25
    assert summary.eps_orb == pytest.approx(0.25 / t_dep, rel=1e-14)

    with pytest.raises(dataclasses.FrozenInstanceError):
        law.alpha_star = 0.5  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict input validation (non-positive, non-finite, booleans, bounds)
# ---------------------------------------------------------------------------


_BAD_POSITIVE: list[Any] = [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "10", None]


@pytest.mark.parametrize("bad", _BAD_POSITIVE)
def test_bigiel08_rejects_invalid_inputs(bad: Any) -> None:
    with pytest.raises(ValueError):
        bigiel08_molecular_sigma_sfr(bad)
    with pytest.raises(ValueError):
        bigiel08_molecular_sigma_sfr(10.0, t_dep_h2_gyr=bad)
    with pytest.raises(ValueError):
        Bigiel08MolecularLaw(t_dep_h2_gyr=bad)


@pytest.mark.parametrize("bad", _BAD_POSITIVE)
def test_silk_elmegreen_rejects_invalid_gas_and_orbit(bad: Any) -> None:
    with pytest.raises(ValueError):
        silk_elmegreen_sigma_sfr(bad, 0.2)
    with pytest.raises(ValueError):
        silk_elmegreen_sigma_sfr(10.0, bad)


@pytest.mark.parametrize(
    "bad_eps",
    [0.0, -0.05, 1.0001, 2.0, math.nan, math.inf, -math.inf, True, False, "0.1", None],
)
def test_silk_elmegreen_rejects_invalid_eps_orb(bad_eps: Any) -> None:
    with pytest.raises(ValueError):
        silk_elmegreen_sigma_sfr(10.0, 0.2, eps_orb=bad_eps)
    with pytest.raises(ValueError):
        SilkElmegreenLaw(eps_orb=bad_eps)


@pytest.mark.parametrize("bad", _BAD_POSITIVE)
def test_shi11_rejects_invalid_inputs(bad: Any) -> None:
    with pytest.raises(ValueError):
        shi11_extended_ks_sigma_sfr(bad, 100.0)
    with pytest.raises(ValueError):
        shi11_extended_ks_sigma_sfr(10.0, bad)
    with pytest.raises(ValueError):
        shi11_extended_ks_sigma_sfr(10.0, 100.0, alpha_gas=bad)


@pytest.mark.parametrize("bad_norm", [math.nan, math.inf, -math.inf, True, False, "-4.76", None])
def test_shi11_rejects_invalid_log10_norm(bad_norm: Any) -> None:
    with pytest.raises(ValueError):
        shi11_extended_ks_sigma_sfr(10.0, 100.0, log10_norm=bad_norm)
    with pytest.raises(ValueError):
        Shi11ExtendedKSLaw(log10_norm=bad_norm)


@pytest.mark.parametrize("bad_alpha_star", [-0.1, math.nan, math.inf, True, False, "0.48", None])
def test_shi11_rejects_invalid_alpha_star(bad_alpha_star: Any) -> None:
    with pytest.raises(ValueError):
        shi11_extended_ks_sigma_sfr(10.0, 100.0, alpha_star=bad_alpha_star)
    with pytest.raises(ValueError):
        Shi11ExtendedKSLaw(alpha_star=bad_alpha_star)


@pytest.mark.parametrize("bad", _BAD_POSITIVE)
def test_orbital_period_and_depletion_and_sfe_reject_invalid(bad: Any) -> None:
    with pytest.raises(ValueError):
        orbital_period_gyr(bad, 220.0)
    with pytest.raises(ValueError):
        orbital_period_gyr(8.2, bad)
    with pytest.raises(ValueError):
        resolved_gas_depletion_time_gyr(bad, 0.005)
    with pytest.raises(ValueError):
        resolved_gas_depletion_time_gyr(10.0, bad)
    with pytest.raises(ValueError):
        molecular_star_formation_efficiency_per_orbit(bad, 2.0)
    with pytest.raises(ValueError):
        molecular_star_formation_efficiency_per_orbit(0.2, bad)


def test_summary_validation_rejects_invalid_fields() -> None:
    with pytest.raises(ValueError):
        ResolvedStarFormationSummary(
            model="   ",
            sigma_gas_msun_pc2=10.0,
            sigma_sfr_msun_yr_kpc2=0.005,
            t_dep_gyr=2.0,
            sfe_per_gyr=0.5,
        )
    with pytest.raises(ValueError):
        ResolvedStarFormationSummary(
            model="bigiel08_molecular",
            sigma_gas_msun_pc2=10.0,
            sigma_sfr_msun_yr_kpc2=0.005,
            t_dep_gyr=2.0,
            sfe_per_gyr=0.5,
            t_orb_gyr=-0.2,
        )
