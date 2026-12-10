"""Unit tests for cgs_client.gas_depletion (KS law, depletion, pressure, gas regulator)."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import gas_depletion
from cgs_client.gas_depletion import (
    BIGIEL08_T_DEP_MOL_GYR,
    BLITZ_ROSOLOWSKY06_ALPHA_P,
    BLITZ_ROSOLOWSKY06_P0_K_CM3,
    G_CGS,
    KB_CGS,
    KENNICUTT98_A_KS,
    KENNICUTT98_N_KS,
    KM_CM,
    LILLY13_DEFAULT_RETURN_FRACTION,
    MSUN_G,
    PC2_PER_KPC2,
    PC_CM,
    TACCONI18_A_TDEP,
    TACCONI18_B_Z,
    TACCONI18_C_MS,
    TACCONI18_D_MSTAR,
    TACCONI18_LOG10_MSTAR_PIVOT,
    YR_PER_GYR,
    DiskStarFormationState,
    GasRegulatorState,
    bigiel08_molecular_sfr_surface_density,
    blitz_rosolowsky06_rmol,
    depletion_time_gyr,
    evaluate_disk_star_formation,
    evaluate_gas_regulator,
    hydrostatic_midplane_pressure_k_cm3,
    kennicutt98_sfr_surface_density,
    lilly13_equilibrium_metallicity,
    molecular_fraction_from_rmol,
    star_formation_efficiency_gyr_inv,
    tacconi18_molecular_depletion_time_gyr,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in gas_depletion.__all__:
        assert hasattr(gas_depletion, name)


# ---------------------------------------------------------------------------
# Kennicutt (1998) & Bigiel et al. (2008) star-formation surface density laws
# ---------------------------------------------------------------------------


def test_kennicutt98_sfr_surface_density_benchmarks() -> None:
    assert KENNICUTT98_A_KS == pytest.approx(2.5e-4, rel=1e-15)
    assert KENNICUTT98_N_KS == pytest.approx(1.4, rel=1e-15)

    # Unit reference: Sigma_gas = 1 Msun/pc^2 -> A_KS
    assert kennicutt98_sfr_surface_density(1.0) == pytest.approx(2.5e-4, rel=1e-15)

    # Normal spiral disk: Sigma_gas = 10 Msun/pc^2
    sfr_10 = kennicutt98_sfr_surface_density(10.0)
    assert sfr_10 == pytest.approx(2.5e-4 * (10.0**1.4), rel=1e-14)

    # Power-law scaling: doubling Sigma_gas multiplies Sigma_SFR by 2^1.4
    sfr_20 = kennicutt98_sfr_surface_density(20.0)
    assert sfr_20 / sfr_10 == pytest.approx(2.0**1.4, rel=1e-14)

    # Custom parameters (e.g. Chabrier IMF / linear law)
    assert kennicutt98_sfr_surface_density(50.0, a_ks=1.6e-4, n_ks=1.0) == pytest.approx(1.6e-4 * 50.0, rel=1e-14)


def test_bigiel08_molecular_sfr_surface_density() -> None:
    assert BIGIEL08_T_DEP_MOL_GYR == pytest.approx(2.0, rel=1e-15)
    # 10 Msun/pc^2 = 1e7 Msun/kpc^2; / (2 Gyr * 1e9 yr/Gyr) = 5e-3 Msun/yr/kpc^2
    assert bigiel08_molecular_sfr_surface_density(10.0) == pytest.approx(5.0e-3, rel=1e-15)
    # Linear in Sigma_H2 and inverse in t_dep_mol
    assert bigiel08_molecular_sfr_surface_density(20.0, t_dep_mol_gyr=1.0) == pytest.approx(2.0e-2, rel=1e-15)


# ---------------------------------------------------------------------------
# Gas depletion timescale & star-formation efficiency
# ---------------------------------------------------------------------------


def test_depletion_time_and_sfe_inverse_relation() -> None:
    # Milky Way-like: M_gas = 5e9 Msun, SFR = 2.0 Msun/yr -> t_dep = 2.5 Gyr
    t_dep = depletion_time_gyr(5.0e9, 2.0)
    sfe = star_formation_efficiency_gyr_inv(5.0e9, 2.0)
    assert t_dep == pytest.approx(2.5, rel=1e-15)
    assert sfe == pytest.approx(0.4, rel=1e-15)
    assert t_dep * sfe == pytest.approx(1.0, rel=1e-15)

    # Starburst: M_gas = 1e10 Msun, SFR = 100 Msun/yr -> t_dep = 0.1 Gyr, SFE = 10 Gyr^-1
    assert depletion_time_gyr(1.0e10, 100.0) == pytest.approx(0.1, rel=1e-15)
    assert star_formation_efficiency_gyr_inv(1.0e10, 100.0) == pytest.approx(10.0, rel=1e-15)
    assert YR_PER_GYR == 1.0e9
    assert PC2_PER_KPC2 == 1.0e6


# ---------------------------------------------------------------------------
# Tacconi et al. (2018) molecular depletion time scaling relation
# ---------------------------------------------------------------------------


def test_tacconi18_molecular_depletion_time_benchmarks_and_trends() -> None:
    assert TACCONI18_A_TDEP == pytest.approx(0.09, rel=1e-15)
    assert TACCONI18_B_Z == pytest.approx(-0.62, rel=1e-15)
    assert TACCONI18_C_MS == pytest.approx(-0.44, rel=1e-15)
    assert TACCONI18_D_MSTAR == pytest.approx(0.09, rel=1e-15)
    assert TACCONI18_LOG10_MSTAR_PIVOT == pytest.approx(10.7, rel=1e-15)

    # Fiducial z = 0, Delta_MS = 0, log10(M*/Msun) = 10.7 -> 10^0.09 ~ 1.2303 Gyr
    t_z0 = tacconi18_molecular_depletion_time_gyr(0.0)
    assert t_z0 == pytest.approx(10.0**0.09, rel=1e-15)
    assert t_z0 == pytest.approx(1.2302687708123812, rel=1e-12)

    # Decreases monotonically with redshift
    t_z1 = tacconi18_molecular_depletion_time_gyr(1.0)
    t_z2 = tacconi18_molecular_depletion_time_gyr(2.0)
    assert t_z0 > t_z1 > t_z2 > 0.0
    assert t_z1 == pytest.approx(10.0 ** (0.09 - 0.62 * math.log10(2.0)), rel=1e-14)
    assert t_z2 == pytest.approx(10.0 ** (0.09 - 0.62 * math.log10(3.0)), rel=1e-14)

    # Decreases with positive Delta_MS (starbursts above MS), increases below MS
    t_above_ms = tacconi18_molecular_depletion_time_gyr(0.0, delta_ms_dex=0.6)
    t_below_ms = tacconi18_molecular_depletion_time_gyr(0.0, delta_ms_dex=-0.5)
    assert t_below_ms > t_z0 > t_above_ms
    assert t_above_ms / t_z0 == pytest.approx(10.0 ** (-0.44 * 0.6), rel=1e-14)

    # Weak positive stellar mass dependence (+0.09 dex per dex in M*)
    t_low_m = tacconi18_molecular_depletion_time_gyr(0.0, log10_mstar_msun=9.7)
    t_high_m = tacconi18_molecular_depletion_time_gyr(0.0, log10_mstar_msun=11.7)
    assert t_low_m < t_z0 < t_high_m
    assert t_high_m / t_low_m == pytest.approx(10.0**0.18, rel=1e-14)


# ---------------------------------------------------------------------------
# Blitz & Rosolowsky (2006) R_mol, f_H2, and hydrostatic midplane pressure
# ---------------------------------------------------------------------------


def test_blitz_rosolowsky06_rmol_and_molecular_fraction() -> None:
    assert BLITZ_ROSOLOWSKY06_P0_K_CM3 == pytest.approx(4.3e4, rel=1e-15)
    assert BLITZ_ROSOLOWSKY06_ALPHA_P == pytest.approx(0.92, rel=1e-15)

    # At pivot pressure P = P_0 -> R_mol = 1.0, f_H2 = 0.5
    r_pivot = blitz_rosolowsky06_rmol(4.3e4)
    assert r_pivot == pytest.approx(1.0, rel=1e-15)
    assert molecular_fraction_from_rmol(r_pivot) == pytest.approx(0.5, rel=1e-15)

    # Power-law scaling with pressure
    r_high = blitz_rosolowsky06_rmol(4.3e5)
    assert r_high == pytest.approx(10.0**0.92, rel=1e-14)
    f_high = molecular_fraction_from_rmol(r_high)
    assert 0.5 < f_high < 1.0
    assert f_high == pytest.approx(r_high / (1.0 + r_high), rel=1e-15)

    # Low pressure -> atomic dominated
    r_low = blitz_rosolowsky06_rmol(4.3e3)
    f_low = molecular_fraction_from_rmol(r_low)
    assert 0.0 < f_low < 0.5
    assert r_low * r_high == pytest.approx(1.0, rel=1e-14)


def test_hydrostatic_midplane_pressure_first_principles_and_limits() -> None:
    # Solar neighborhood representative values:
    # Sigma_gas = 10 Msun/pc^2, Sigma_star = 35 Msun/pc^2, v_gas = 8 km/s, h_star = 300 pc
    sigma_gas = 10.0
    sigma_star = 35.0
    v_gas = 8.0
    h_star = 300.0

    p_k_cm3 = hydrostatic_midplane_pressure_k_cm3(sigma_gas, sigma_star, v_gas, h_star)

    # Direct CGS reference calculation
    conv = MSUN_G / (PC_CM * PC_CM)
    sg_cgs = sigma_gas * conv
    ss_cgs = sigma_star * conv
    vg_cgs = v_gas * KM_CM
    hs_cgs = h_star * PC_CM
    sigma_star_vel = math.sqrt(math.pi * G_CGS * ss_cgs * hs_cgs)
    expected_p = (0.5 * math.pi * G_CGS * sg_cgs * (sg_cgs + (vg_cgs / sigma_star_vel) * ss_cgs)) / KB_CGS
    assert p_k_cm3 == pytest.approx(expected_p, rel=1e-14)
    # Solar neighborhood midplane pressure is ~1e4 K cm^-3
    assert 5.0e3 < p_k_cm3 < 2.5e4

    # Pure gas self-gravity limit (Sigma_star -> tiny): P ~ (pi/2) G Sigma_gas^2 / k_B
    p_gas_only = hydrostatic_midplane_pressure_k_cm3(10.0, 1.0e-12, 8.0, 300.0)
    expected_gas_only = (0.5 * math.pi * G_CGS * (10.0 * conv) ** 2) / KB_CGS
    assert p_gas_only == pytest.approx(expected_gas_only, rel=1e-4)

    # Stellar-dominated limit: P scales as h_star^(-1/2) and linearly with v_gas
    p_base = hydrostatic_midplane_pressure_k_cm3(1.0, 1.0e4, 10.0, 200.0)
    p_tall = hydrostatic_midplane_pressure_k_cm3(1.0, 1.0e4, 10.0, 800.0)
    assert p_base / p_tall == pytest.approx(2.0, rel=1e-2)
    p_fast = hydrostatic_midplane_pressure_k_cm3(1.0, 1.0e4, 20.0, 200.0)
    assert p_fast / p_base == pytest.approx(2.0, rel=1e-2)


# ---------------------------------------------------------------------------
# Lilly et al. (2013) gas-regulator equilibrium metallicity
# ---------------------------------------------------------------------------


def test_lilly13_equilibrium_metallicity_limits_and_scaling() -> None:
    assert LILLY13_DEFAULT_RETURN_FRACTION == pytest.approx(0.4, rel=1e-15)

    # Steady-state closed-box (no outflow, eta = 0, gas_growth_term = 0): Z_eq = Z_0 + y
    assert lilly13_equilibrium_metallicity(0.03, 0.002, mass_loading_eta=0.0) == pytest.approx(0.032, rel=1e-15)

    # Pristine inflow (Z_0 = 0), eta = 1.0, R = 0.4 -> denom = 1 + 1/0.6 = 8/3
    z_eq = lilly13_equilibrium_metallicity(0.03, 0.0, mass_loading_eta=1.0, return_fraction_r=0.4)
    assert z_eq == pytest.approx(0.03 / (1.0 + 1.0 / 0.6), rel=1e-15)

    # Non-zero positive gas growth dilutes Z_eq; small negative growth raises Z_eq
    z_grow = lilly13_equilibrium_metallicity(
        0.03, 0.001, mass_loading_eta=1.0, return_fraction_r=0.4, gas_growth_term=0.5
    )
    z_steady = lilly13_equilibrium_metallicity(
        0.03, 0.001, mass_loading_eta=1.0, return_fraction_r=0.4, gas_growth_term=0.0
    )
    z_drain = lilly13_equilibrium_metallicity(
        0.03, 0.001, mass_loading_eta=1.0, return_fraction_r=0.4, gas_growth_term=-0.5
    )
    assert z_grow < z_steady < z_drain
    # Regression: gas_growth_term is normalized by (1 - R), i.e. 1 + (eta + growth) / (1 - R)
    assert z_grow == pytest.approx(0.001 + 0.03 / (1.0 + (1.0 + 0.5) / 0.6), rel=1e-15)
    assert z_grow == pytest.approx(0.009571428571428572, rel=1e-12)

    # Higher mass loading eta or higher return fraction R lowers Z_eq (for eta > 0)
    z_eta2 = lilly13_equilibrium_metallicity(0.03, 0.001, mass_loading_eta=2.0)
    z_r0 = lilly13_equilibrium_metallicity(0.03, 0.001, mass_loading_eta=1.0, return_fraction_r=0.0)
    assert z_eta2 < z_steady < z_r0


# ---------------------------------------------------------------------------
# Frozen dataclasses & composite evaluators
# ---------------------------------------------------------------------------


def test_evaluate_disk_star_formation_state_consistency_and_immutability() -> None:
    state = evaluate_disk_star_formation(10.0, 35.0, 8.0, 300.0)
    assert isinstance(state, DiskStarFormationState)

    # Mass conservation: Sigma_H2 + Sigma_HI = Sigma_gas
    assert state.sigma_h2_msun_pc2 + state.sigma_hi_msun_pc2 == pytest.approx(state.sigma_gas_msun_pc2, rel=1e-15)
    assert state.sigma_h2_msun_pc2 / state.sigma_hi_msun_pc2 == pytest.approx(state.r_mol, rel=1e-14)
    assert state.midplane_pressure_k_cm3 == pytest.approx(
        hydrostatic_midplane_pressure_k_cm3(10.0, 35.0, 8.0, 300.0), rel=1e-15
    )
    assert state.sigma_sfr_ks_msun_yr_kpc2 == pytest.approx(kennicutt98_sfr_surface_density(10.0), rel=1e-15)
    assert state.sigma_sfr_bigiel08_msun_yr_kpc2 == pytest.approx(
        bigiel08_molecular_sfr_surface_density(state.sigma_h2_msun_pc2), rel=1e-15
    )
    assert state.ks_depletion_time_gyr == pytest.approx(
        depletion_time_gyr(10.0 * PC2_PER_KPC2, state.sigma_sfr_ks_msun_yr_kpc2), rel=1e-15
    )

    with pytest.raises(FrozenInstanceError):
        state.r_mol = 99.0  # type: ignore[misc]


def test_evaluate_gas_regulator_state_consistency_and_immutability() -> None:
    reg = evaluate_gas_regulator(0.03, 0.002, mass_loading_eta=1.2, return_fraction_r=0.4, gas_growth_term=0.25)
    assert isinstance(reg, GasRegulatorState)
    expected_denom = 1.0 + (1.2 + 0.25) / 0.6
    assert reg.effective_mass_loading == pytest.approx(1.2 / 0.6, rel=1e-15)
    assert reg.regulator_denominator == pytest.approx(expected_denom, rel=1e-15)
    assert reg.metallicity_excess == pytest.approx(0.03 / expected_denom, rel=1e-15)
    assert reg.equilibrium_metallicity == pytest.approx(0.002 + 0.03 / expected_denom, rel=1e-15)
    assert reg.equilibrium_metallicity == pytest.approx(
        lilly13_equilibrium_metallicity(0.03, 0.002, mass_loading_eta=1.2, return_fraction_r=0.4, gas_growth_term=0.25),
        rel=1e-15,
    )

    with pytest.raises(FrozenInstanceError):
        reg.equilibrium_metallicity = 0.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict input validation (booleans, non-finite, domain errors)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_val",
    [True, False, _FakeNumpyBool(1), "10.0", None, math.nan, math.inf, -math.inf],
)
def test_rejects_booleans_strings_none_and_non_finite(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        kennicutt98_sfr_surface_density(bad_val)
    with pytest.raises(ValueError):
        bigiel08_molecular_sfr_surface_density(bad_val)
    with pytest.raises(ValueError):
        depletion_time_gyr(bad_val, 1.0)
    with pytest.raises(ValueError):
        star_formation_efficiency_gyr_inv(1.0e9, bad_val)
    with pytest.raises(ValueError):
        tacconi18_molecular_depletion_time_gyr(bad_val)
    with pytest.raises(ValueError):
        blitz_rosolowsky06_rmol(bad_val)
    with pytest.raises(ValueError):
        molecular_fraction_from_rmol(bad_val)
    with pytest.raises(ValueError):
        hydrostatic_midplane_pressure_k_cm3(bad_val, 35.0, 8.0, 300.0)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(bad_val, 0.0)


def test_domain_validation_errors() -> None:
    # Strictly positive requirements
    for non_pos in (0.0, -1.0):
        with pytest.raises(ValueError):
            kennicutt98_sfr_surface_density(non_pos)
        with pytest.raises(ValueError):
            kennicutt98_sfr_surface_density(10.0, a_ks=non_pos)
        with pytest.raises(ValueError):
            kennicutt98_sfr_surface_density(10.0, n_ks=non_pos)
        with pytest.raises(ValueError):
            bigiel08_molecular_sfr_surface_density(non_pos)
        with pytest.raises(ValueError):
            bigiel08_molecular_sfr_surface_density(10.0, t_dep_mol_gyr=non_pos)
        with pytest.raises(ValueError):
            depletion_time_gyr(non_pos, 1.0)
        with pytest.raises(ValueError):
            depletion_time_gyr(1.0e9, non_pos)
        with pytest.raises(ValueError):
            star_formation_efficiency_gyr_inv(non_pos, 1.0)
        with pytest.raises(ValueError):
            star_formation_efficiency_gyr_inv(1.0e9, non_pos)
        with pytest.raises(ValueError):
            blitz_rosolowsky06_rmol(non_pos)
        with pytest.raises(ValueError):
            blitz_rosolowsky06_rmol(4.3e4, p0_k_cm3=non_pos)
        with pytest.raises(ValueError):
            blitz_rosolowsky06_rmol(4.3e4, alpha_p=non_pos)
        with pytest.raises(ValueError):
            molecular_fraction_from_rmol(non_pos)
        with pytest.raises(ValueError):
            hydrostatic_midplane_pressure_k_cm3(non_pos, 35.0, 8.0, 300.0)
        with pytest.raises(ValueError):
            hydrostatic_midplane_pressure_k_cm3(10.0, non_pos, 8.0, 300.0)
        with pytest.raises(ValueError):
            hydrostatic_midplane_pressure_k_cm3(10.0, 35.0, non_pos, 300.0)
        with pytest.raises(ValueError):
            hydrostatic_midplane_pressure_k_cm3(10.0, 35.0, 8.0, non_pos)
        with pytest.raises(ValueError):
            lilly13_equilibrium_metallicity(non_pos, 0.0)

    # Non-negative / bounded requirements
    with pytest.raises(ValueError):
        tacconi18_molecular_depletion_time_gyr(-0.1)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(0.03, -0.001)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(0.03, 0.0, mass_loading_eta=-0.1)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(0.03, 0.0, return_fraction_r=-0.01)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(0.03, 0.0, return_fraction_r=1.0)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(0.03, 0.0, return_fraction_r=1.2)

    # Non-positive gas-regulator denominator (including negative growth normalized by 1 - R:
    # with eta=0, R=0.4, growth=-0.6 gives 1 + (-0.6)/0.6 = 0)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(0.03, 0.0, mass_loading_eta=0.0, return_fraction_r=0.4, gas_growth_term=-0.6)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(0.03, 0.0, mass_loading_eta=0.0, return_fraction_r=0.4, gas_growth_term=-1.0)
    with pytest.raises(ValueError):
        lilly13_equilibrium_metallicity(0.03, 0.0, mass_loading_eta=1.0, return_fraction_r=0.4, gas_growth_term=-1.6)
