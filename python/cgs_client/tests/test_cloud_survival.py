"""Unit tests for cgs_client.cloud_survival."""

from __future__ import annotations

import math

import pytest

from cgs_client import cloud_survival as cs
from cgs_client import units


# ---------------------------------------------------------------------------
# Module exports & constant consistency
# ---------------------------------------------------------------------------


def test_public_api_exports_and_unit_consistency() -> None:
    expected_funcs = {
        "cloud_crushing_time_myr",
        "gronke_oh_survival_ratio",
        "gronke_oh_critical_radius_pc",
        "ram_pressure_cgs",
        "gunn_gott_stripping_ratio",
        "toomre_q_gas",
    }
    assert expected_funcs.issubset(set(cs.__all__))
    for name in cs.__all__:
        assert hasattr(cs, name)

    assert cs.G_CGS == units.G_CGS
    assert cs.PC_CM == units.PC_CM
    assert cs.KPC_CM == units.KPC_CM
    assert cs.KM_CM == units.KM_CM
    assert cs.MSUN_G == units.MSUN_G
    assert cs.JULIAN_YEAR_S == units.JULIAN_YEAR_S
    assert cs.MYR_S == pytest.approx(units.GYR_S / 1.0e3, rel=1e-15)


# ---------------------------------------------------------------------------
# Klein, McKee & Colella (1994) cloud-crushing timescale
# ---------------------------------------------------------------------------


def test_cloud_crushing_time_exact_value_and_scaling() -> None:
    # 100 pc cloud, 100 km/s wind, chi = 100 -> sqrt(100) * 100 pc / (100 km/s)
    # = 10 * (PC_CM / (KM_CM * MYR_S)) Myr ~= 9.777922217 Myr
    expected_myr = 10.0 * cs.PC_CM / (cs.KM_CM * cs.MYR_S)
    t_cc = cs.cloud_crushing_time_myr(r_cloud_pc=100.0, v_wind_kms=100.0, chi=100.0)
    assert t_cc == pytest.approx(expected_myr, rel=1e-14)
    assert t_cc == pytest.approx(9.777922217, rel=1e-6)

    # Linear in r_cloud_pc
    t_cc_2r = cs.cloud_crushing_time_myr(200.0, 100.0, 100.0)
    assert t_cc_2r == pytest.approx(2.0 * t_cc, rel=1e-14)

    # Inversely proportional to v_wind_kms
    t_cc_2v = cs.cloud_crushing_time_myr(100.0, 200.0, 100.0)
    assert t_cc_2v == pytest.approx(0.5 * t_cc, rel=1e-14)

    # Scales as sqrt(chi): 4x chi -> 2x t_cc
    t_cc_4chi = cs.cloud_crushing_time_myr(100.0, 100.0, 400.0)
    assert t_cc_4chi == pytest.approx(2.0 * t_cc, rel=1e-14)

    # Accepts integer inputs cleanly
    assert cs.cloud_crushing_time_myr(100, 100, 100) == pytest.approx(t_cc, rel=1e-15)


# ---------------------------------------------------------------------------
# Gronke & Oh (2018) survival criterion & critical radius
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("t_cool", "t_cc", "expected_ratio", "expected_regime"),
    [
        (0.1, 10.0, 0.01, "survives_and_grows"),
        (9.999999, 10.0, 0.9999999, "survives_and_grows"),
        (10.0, 10.0, 1.0, "marginal"),
        (15.0, 10.0, 1.5, "marginal"),
        (20.0, 10.0, 2.0, "marginal"),
        (20.00001, 10.0, 2.000001, "destroyed"),
        (50.0, 10.0, 5.0, "destroyed"),
    ],
)
def test_gronke_oh_survival_regimes(
    t_cool: float,
    t_cc: float,
    expected_ratio: float,
    expected_regime: str,
) -> None:
    ratio, regime = cs.gronke_oh_survival_ratio(t_cool, t_cc)
    assert ratio == pytest.approx(expected_ratio, rel=1e-14)
    assert regime == expected_regime


@pytest.mark.parametrize(
    ("t_cool_mix_myr", "v_wind_kms", "chi"),
    [
        (1.0, 100.0, 100.0),
        (0.25, 300.0, 1000.0),
        (5.5, 50.0, 10.0),
        (12.0, 800.0, 1.01),
        (0.01, 1500.0, 1.0e4),
    ],
)
def test_gronke_oh_critical_radius_exact_identity(
    t_cool_mix_myr: float,
    v_wind_kms: float,
    chi: float,
) -> None:
    r_crit = cs.gronke_oh_critical_radius_pc(t_cool_mix_myr, v_wind_kms, chi)
    t_cc_at_rcrit = cs.cloud_crushing_time_myr(r_crit, v_wind_kms, chi)
    ratio, _ = cs.gronke_oh_survival_ratio(t_cool_mix_myr, t_cc_at_rcrit)
    assert ratio == pytest.approx(1.0, rel=1e-14)

    # Larger cloud than r_crit survives and grows
    t_cc_large = cs.cloud_crushing_time_myr(1.5 * r_crit, v_wind_kms, chi)
    ratio_large, regime_large = cs.gronke_oh_survival_ratio(t_cool_mix_myr, t_cc_large)
    assert ratio_large == pytest.approx(1.0 / 1.5, rel=1e-14)
    assert regime_large == "survives_and_grows"

    # Cloud smaller than r_crit / 2 is destroyed
    t_cc_small = cs.cloud_crushing_time_myr(0.4 * r_crit, v_wind_kms, chi)
    ratio_small, regime_small = cs.gronke_oh_survival_ratio(t_cool_mix_myr, t_cc_small)
    assert ratio_small == pytest.approx(2.5, rel=1e-14)
    assert regime_small == "destroyed"


# ---------------------------------------------------------------------------
# Gunn & Gott (1972) ram pressure & stripping criterion
# ---------------------------------------------------------------------------


def test_ram_pressure_cgs_exact_and_limits() -> None:
    # rho = 1e-27 g/cm^3, v = 1000 km/s = 1e8 cm/s -> P_ram = 1e-11 dyn/cm^2
    assert cs.ram_pressure_cgs(1.0e-27, 1000.0) == pytest.approx(1.0e-11, rel=1e-15)
    # Zero density or zero velocity -> zero ram pressure
    assert cs.ram_pressure_cgs(0.0, 1000.0) == 0.0
    assert cs.ram_pressure_cgs(1.0e-27, 0.0) == 0.0
    assert cs.ram_pressure_cgs(0.0, 0.0) == 0.0
    # Quadratic scaling in velocity, linear in density
    p0 = cs.ram_pressure_cgs(2.0e-27, 500.0)
    assert cs.ram_pressure_cgs(2.0e-27, 1500.0) == pytest.approx(9.0 * p0, rel=1e-14)
    assert cs.ram_pressure_cgs(6.0e-27, 500.0) == pytest.approx(3.0 * p0, rel=1e-14)


def test_gunn_gott_stripping_threshold_and_regimes() -> None:
    sigma_star = 100.0  # Msun / pc^2
    sigma_gas = 10.0  # Msun / pc^2
    p_restoring = (
        2.0
        * math.pi
        * cs.G_CGS
        * (sigma_star * cs.MSUN_PC2_TO_G_CM2)
        * (sigma_gas * cs.MSUN_PC2_TO_G_CM2)
    )

    # Construct exact threshold density for v_rel = 1000 km/s so ratio == 1.0
    v_rel = 1000.0
    rho_crit = p_restoring / ((v_rel * cs.KM_CM) ** 2)

    ratio_exact, stripped_exact = cs.gunn_gott_stripping_ratio(
        rho_crit, v_rel, sigma_star, sigma_gas
    )
    assert ratio_exact == pytest.approx(1.0, rel=1e-14)
    # Exact threshold is not strictly > 1 (ratio > 1 triggers stripping)
    ratio_below, stripped_below = cs.gunn_gott_stripping_ratio(
        0.999 * rho_crit, v_rel, sigma_star, sigma_gas
    )
    assert ratio_below < 1.0
    assert stripped_below is False

    ratio_above, stripped_above = cs.gunn_gott_stripping_ratio(
        1.001 * rho_crit, v_rel, sigma_star, sigma_gas
    )
    assert ratio_above > 1.0
    assert stripped_above is True

    # Realistic cluster regimes: MW disk at v=1000 km/s vs v=1500 km/s in rho=1e-27 g/cm^3
    r_slow, s_slow = cs.gunn_gott_stripping_ratio(1.0e-27, 1000.0, sigma_star, sigma_gas)
    assert r_slow < 1.0
    assert s_slow is False

    r_fast, s_fast = cs.gunn_gott_stripping_ratio(1.0e-27, 1500.0, sigma_star, sigma_gas)
    assert r_fast == pytest.approx(2.25 * r_slow, rel=1e-14)
    assert r_fast > 1.0
    assert s_fast is True

    # Zero ram pressure is never stripped
    assert cs.gunn_gott_stripping_ratio(0.0, 1000.0, sigma_star, sigma_gas) == (0.0, False)
    assert cs.gunn_gott_stripping_ratio(1.0e-27, 0.0, sigma_star, sigma_gas) == (0.0, False)


def test_gunn_gott_exact_boundary_is_not_stripped() -> None:
    # Directly verify ratio == 1.0 returns is_stripped is False when ratio is <= 1.0
    # Pick values where restoring pressure is computed identically
    sigma_star = 50.0
    sigma_gas = 5.0
    p_rest = (
        2.0
        * math.pi
        * cs.G_CGS
        * (sigma_star * cs.MSUN_PC2_TO_G_CM2)
        * (sigma_gas * cs.MSUN_PC2_TO_G_CM2)
    )
    # Using v_rel = 1e-5 km/s => v_cm_s = 1.0 cm/s => p_ram == rho exactly
    ratio, is_stripped = cs.gunn_gott_stripping_ratio(p_rest, 1.0e-5, sigma_star, sigma_gas)
    assert ratio == 1.0
    assert is_stripped is False


# ---------------------------------------------------------------------------
# Toomre (1964) gaseous disk stability parameter Q
# ---------------------------------------------------------------------------


def test_toomre_q_gas_stable_unstable_and_scaling() -> None:
    # Solar neighborhood of Milky Way: c_s = 10 km/s, kappa = 36 km/s/kpc, Sigma_gas = 10 Msun/pc^2
    q_mw = cs.toomre_q_gas(sound_speed_kms=10.0, kappa_kms_kpc=36.0, sigma_gas_msun_pc2=10.0)
    expected_mw = (
        (10.0 * cs.KM_CM)
        * (36.0 * cs.KM_CM / cs.KPC_CM)
        / (math.pi * cs.G_CGS * 10.0 * cs.MSUN_PC2_TO_G_CM2)
    )
    assert q_mw == pytest.approx(expected_mw, rel=1e-14)
    assert q_mw > 1.0  # gravitationally stable

    # High-z gas-rich disk (Sigma_gas = 50 Msun/pc^2): gravitationally unstable (Q < 1)
    q_highz = cs.toomre_q_gas(sound_speed_kms=10.0, kappa_kms_kpc=36.0, sigma_gas_msun_pc2=50.0)
    assert q_highz == pytest.approx(q_mw / 5.0, rel=1e-14)
    assert q_highz < 1.0

    # Exact Q = 1 threshold check
    sigma_crit = 10.0 * q_mw
    assert cs.toomre_q_gas(10.0, 36.0, sigma_crit) == pytest.approx(1.0, rel=1e-14)

    # Linear in sound_speed_kms and kappa_kms_kpc
    assert cs.toomre_q_gas(20.0, 36.0, 10.0) == pytest.approx(2.0 * q_mw, rel=1e-14)
    assert cs.toomre_q_gas(10.0, 72.0, 10.0) == pytest.approx(2.0 * q_mw, rel=1e-14)


# ---------------------------------------------------------------------------
# Input validation: booleans, non-finite, non-numeric, sign/domain, overflow
# ---------------------------------------------------------------------------


class _FakeBool:
    """Mimics numpy.bool_ by type name without requiring numpy."""


_FakeBool.__name__ = "bool_"


@pytest.mark.parametrize(
    "bad_val",
    [True, False, _FakeBool(), float("nan"), float("inf"), float("-inf"), "10.0", None, 1 + 0j],
)
def test_rejects_booleans_non_finite_and_non_numeric(bad_val: object) -> None:
    with pytest.raises(ValueError):
        cs.cloud_crushing_time_myr(bad_val, 100.0, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.cloud_crushing_time_myr(100.0, bad_val, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.cloud_crushing_time_myr(100.0, 100.0, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cs.gronke_oh_survival_ratio(bad_val, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.gronke_oh_survival_ratio(10.0, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cs.gronke_oh_critical_radius_pc(bad_val, 100.0, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.gronke_oh_critical_radius_pc(1.0, bad_val, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.gronke_oh_critical_radius_pc(1.0, 100.0, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cs.ram_pressure_cgs(bad_val, 1000.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.ram_pressure_cgs(1.0e-27, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cs.gunn_gott_stripping_ratio(bad_val, 1000.0, 100.0, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.gunn_gott_stripping_ratio(1.0e-27, bad_val, 100.0, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.gunn_gott_stripping_ratio(1.0e-27, 1000.0, bad_val, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.gunn_gott_stripping_ratio(1.0e-27, 1000.0, 100.0, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cs.toomre_q_gas(bad_val, 36.0, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.toomre_q_gas(10.0, bad_val, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cs.toomre_q_gas(10.0, 36.0, bad_val)  # type: ignore[arg-type]


def test_domain_and_sign_guards() -> None:
    # cloud_crushing_time_myr: r > 0, v > 0, chi > 1
    for non_pos in (0.0, -1.0):
        with pytest.raises(ValueError, match="r_cloud_pc"):
            cs.cloud_crushing_time_myr(non_pos, 100.0, 100.0)
        with pytest.raises(ValueError, match="v_wind_kms"):
            cs.cloud_crushing_time_myr(100.0, non_pos, 100.0)
    for bad_chi in (-5.0, 0.0, 0.5, 1.0):
        with pytest.raises(ValueError, match="chi"):
            cs.cloud_crushing_time_myr(100.0, 100.0, bad_chi)

    # gronke_oh_survival_ratio: t_cool_mix > 0, t_cc > 0
    for non_pos in (0.0, -0.5):
        with pytest.raises(ValueError, match="t_cool_mix_myr"):
            cs.gronke_oh_survival_ratio(non_pos, 10.0)
        with pytest.raises(ValueError, match="t_cc_myr"):
            cs.gronke_oh_survival_ratio(10.0, non_pos)

    # gronke_oh_critical_radius_pc: t_cool_mix > 0, v > 0, chi > 1
    for non_pos in (0.0, -1.0):
        with pytest.raises(ValueError, match="t_cool_mix_myr"):
            cs.gronke_oh_critical_radius_pc(non_pos, 100.0, 100.0)
        with pytest.raises(ValueError, match="v_wind_kms"):
            cs.gronke_oh_critical_radius_pc(1.0, non_pos, 100.0)
    for bad_chi in (-2.0, 0.0, 0.99, 1.0):
        with pytest.raises(ValueError, match="chi"):
            cs.gronke_oh_critical_radius_pc(1.0, 100.0, bad_chi)

    # ram_pressure_cgs: rho >= 0, v >= 0
    with pytest.raises(ValueError, match="rho_icm_g_cm3"):
        cs.ram_pressure_cgs(-1.0e-27, 1000.0)
    with pytest.raises(ValueError, match="v_rel_kms"):
        cs.ram_pressure_cgs(1.0e-27, -10.0)

    # gunn_gott_stripping_ratio: rho >= 0, v >= 0, sigma_star > 0, sigma_gas > 0
    with pytest.raises(ValueError, match="rho_icm_g_cm3"):
        cs.gunn_gott_stripping_ratio(-1.0e-27, 1000.0, 100.0, 10.0)
    with pytest.raises(ValueError, match="v_rel_kms"):
        cs.gunn_gott_stripping_ratio(1.0e-27, -10.0, 100.0, 10.0)
    for non_pos in (0.0, -10.0):
        with pytest.raises(ValueError, match="sigma_star_msun_pc2"):
            cs.gunn_gott_stripping_ratio(1.0e-27, 1000.0, non_pos, 10.0)
        with pytest.raises(ValueError, match="sigma_gas_msun_pc2"):
            cs.gunn_gott_stripping_ratio(1.0e-27, 1000.0, 100.0, non_pos)

    # toomre_q_gas: c_s > 0, kappa > 0, sigma_gas > 0
    for non_pos in (0.0, -1.0):
        with pytest.raises(ValueError, match="sound_speed_kms"):
            cs.toomre_q_gas(non_pos, 36.0, 10.0)
        with pytest.raises(ValueError, match="kappa_kms_kpc"):
            cs.toomre_q_gas(10.0, non_pos, 10.0)
        with pytest.raises(ValueError, match="sigma_gas_msun_pc2"):
            cs.toomre_q_gas(10.0, 36.0, non_pos)


def test_overflow_guards() -> None:
    with pytest.raises(OverflowError):
        cs.cloud_crushing_time_myr(1.0e308, 1.0e-308, 100.0)
    with pytest.raises(OverflowError):
        cs.gronke_oh_survival_ratio(1.0e308, 1.0e-308)
    with pytest.raises(OverflowError):
        cs.gronke_oh_critical_radius_pc(1.0e308, 1.0e308, 10.0)
    with pytest.raises(OverflowError):
        cs.ram_pressure_cgs(1.0e300, 1.0e100)
    with pytest.raises(OverflowError):
        cs.gunn_gott_stripping_ratio(1.0e200, 1.0e100, 1.0e-100, 1.0e-100)
    with pytest.raises(OverflowError):
        cs.toomre_q_gas(1.0e200, 1.0e200, 1.0e-200)
