"""Tests for cgs_client.galaxy_starburst_winds."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_starburst_winds as gsw


# ---------------------------------------------------------------------------
# Murray, Quataert & Thompson (2005) Eddington luminosity L_M
# ---------------------------------------------------------------------------


def test_murray05_eddington_luminosity_canonical_value() -> None:
    """Verify MQT05 Eq. (12) L_M = (4 f_g c / G) sigma^4 at sigma=200 km/s."""
    l_m_016 = gsw.murray05_eddington_luminosity_erg_s(200.0, gas_fraction_fg=0.16)
    expected = (4.0 * 0.16 * gsw.C_CM_S / gsw.G_CGS) * (200.0 * gsw.KM_CM) ** 4
    assert math.isclose(l_m_016, expected, rel_tol=1e-12)
    # ~4.60e46 erg/s for f_g = 0.16, sigma = 200 km/s (~2.87e46 for f_g = 0.10, MQT05 Eq. 12)
    assert math.isclose(l_m_016, 4.599546e46, rel_tol=1e-5)

    l_m_010 = gsw.murray05_eddington_luminosity_erg_s(200.0, gas_fraction_fg=0.10)
    assert math.isclose(l_m_010, 2.874716e46, rel_tol=1e-5)


def test_murray05_eddington_luminosity_exact_sigma4_and_fg_scaling() -> None:
    """L_M must scale strictly as sigma^4 and linearly with f_g."""
    l_base = gsw.murray05_eddington_luminosity_erg_s(100.0, gas_fraction_fg=0.16)
    l_2sigma = gsw.murray05_eddington_luminosity_erg_s(200.0, gas_fraction_fg=0.16)
    l_half_fg = gsw.murray05_eddington_luminosity_erg_s(100.0, gas_fraction_fg=0.08)

    assert math.isclose(l_2sigma / l_base, 16.0, rel_tol=1e-12)
    assert math.isclose(l_half_fg / l_base, 0.5, rel_tol=1e-12)


def test_murray05_eddington_luminosity_fg_upper_bound_allowed() -> None:
    """gas_fraction_fg == 1.0 is the valid upper boundary of (0, 1]."""
    l_full = gsw.murray05_eddington_luminosity_erg_s(150.0, gas_fraction_fg=1.0)
    l_half = gsw.murray05_eddington_luminosity_erg_s(150.0, gas_fraction_fg=0.5)
    assert math.isclose(l_full / l_half, 2.0, rel_tol=1e-12)


@pytest.mark.parametrize("bad_sigma", [0.0, -50.0, math.nan, math.inf, -math.inf, True, False, "200"])
def test_murray05_eddington_luminosity_rejects_bad_sigma(bad_sigma: object) -> None:
    with pytest.raises(ValueError):
        gsw.murray05_eddington_luminosity_erg_s(bad_sigma)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_fg", [0.0, -0.1, 1.01, math.nan, math.inf, True, False, "0.16"])
def test_murray05_eddington_luminosity_rejects_bad_fg(bad_fg: object) -> None:
    with pytest.raises(ValueError):
        gsw.murray05_eddington_luminosity_erg_s(200.0, gas_fraction_fg=bad_fg)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Thompson, Quataert & Murray (2005) Eddington flux & IR optical depth
# ---------------------------------------------------------------------------


def test_eddington_flux_dust_and_ir_optical_depth_ulirg() -> None:
    """Verify TQM05 Eq. (20) F_Edd and tau_IR for a dense ULIRG starburst disk."""
    sigma_gas = 1.0e4  # Msun pc^-2
    kappa_ir = 5.0  # cm^2 g^-1

    f_edd = gsw.eddington_flux_dust_erg_s_cm2(sigma_gas, kappa_ir_cm2_g=kappa_ir)
    tau_ir = gsw.ir_optical_depth(sigma_gas, kappa_ir_cm2_g=kappa_ir)

    sigma_cgs = sigma_gas * gsw.MSUN_PER_PC2_CGS
    assert math.isclose(tau_ir, kappa_ir * sigma_cgs, rel_tol=1e-12)
    assert tau_ir > 10.0  # optically thick in the IR (~10.44)

    expected_f_edd = (2.0 * math.pi * gsw.G_CGS * gsw.C_CM_S * sigma_cgs) / kappa_ir
    assert math.isclose(f_edd, expected_f_edd, rel_tol=1e-12)
    # Cross-check exact algebraic identity: F_Edd * tau_IR == 2 * pi * G * c * Sigma_gas_cgs^2
    assert math.isclose(
        f_edd * tau_ir,
        2.0 * math.pi * gsw.G_CGS * gsw.C_CM_S * sigma_cgs * sigma_cgs,
        rel_tol=1e-12,
    )


def test_eddington_flux_dust_and_ir_optical_depth_scalings() -> None:
    """F_Edd scales as Sigma_gas / kappa_IR; tau_IR scales as kappa_IR * Sigma_gas."""
    f1 = gsw.eddington_flux_dust_erg_s_cm2(100.0, kappa_ir_cm2_g=5.0)
    f2 = gsw.eddington_flux_dust_erg_s_cm2(300.0, kappa_ir_cm2_g=10.0)
    assert math.isclose(f2 / f1, 3.0 / 2.0, rel_tol=1e-12)

    t1 = gsw.ir_optical_depth(100.0, kappa_ir_cm2_g=5.0)
    t2 = gsw.ir_optical_depth(300.0, kappa_ir_cm2_g=10.0)
    assert math.isclose(t2 / t1, 6.0, rel_tol=1e-12)


@pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, None])
def test_dust_eddington_and_tau_ir_validation(bad_val: object) -> None:
    with pytest.raises(ValueError):
        gsw.eddington_flux_dust_erg_s_cm2(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gsw.eddington_flux_dust_erg_s_cm2(100.0, kappa_ir_cm2_g=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gsw.ir_optical_depth(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gsw.ir_optical_depth(100.0, kappa_ir_cm2_g=bad_val)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Radiation-pressure momentum force boost
# ---------------------------------------------------------------------------


def test_radiation_pressure_force_boost_regimes() -> None:
    """Check zero, optically thin UV (cancellation-free), optically thick UV, and IR trapping."""
    assert gsw.radiation_pressure_force_boost(0.0, 0.0) == 0.0

    # Optically thin UV limit: 1 - exp(-tau) = tau - tau^2/2 + ...
    tiny_uv = 1.0e-12
    boost_thin = gsw.radiation_pressure_force_boost(tiny_uv, 0.0)
    assert math.isclose(boost_thin, tiny_uv * (1.0 - 0.5 * tiny_uv), rel_tol=1e-14)

    # Single-scattering UV saturation: 1 - exp(-tau_UV) <= 1.0
    boost_uv_thick = gsw.radiation_pressure_force_boost(1000.0, 0.0)
    assert math.isclose(boost_uv_thick, 1.0, rel_tol=1e-15)
    assert boost_uv_thick <= 1.0

    # Combined UV + multiple-scattering IR boost
    boost_combined = gsw.radiation_pressure_force_boost(100.0, 12.5)
    assert math.isclose(boost_combined, 13.5, rel_tol=1e-14)

    # Pure IR with zero UV
    assert math.isclose(gsw.radiation_pressure_force_boost(0.0, 3.2), 3.2, rel_tol=1e-15)


@pytest.mark.parametrize("bad_tau", [-1e-9, -5.0, math.nan, math.inf, -math.inf, True, False, "1.0"])
def test_radiation_pressure_force_boost_validation(bad_tau: object) -> None:
    with pytest.raises(ValueError):
        gsw.radiation_pressure_force_boost(bad_tau, 0.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gsw.radiation_pressure_force_boost(0.0, bad_tau)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Heckman (2002) / Heckman et al. (2015) wind breakout threshold
# ---------------------------------------------------------------------------


def test_heckman15_wind_breakout_ratio_below_at_above() -> None:
    """Verify ratio and boolean breakout flag across the canonical 0.1 Msun/yr/kpc^2 boundary."""
    ratio_below, flag_below = gsw.heckman15_wind_breakout_ratio(0.02)
    assert math.isclose(ratio_below, 0.2, rel_tol=1e-12)
    assert flag_below is False

    ratio_at, flag_at = gsw.heckman15_wind_breakout_ratio(0.1)
    assert math.isclose(ratio_at, 1.0, rel_tol=1e-12)
    assert flag_at is True

    ratio_above, flag_above = gsw.heckman15_wind_breakout_ratio(2.5)
    assert math.isclose(ratio_above, 25.0, rel_tol=1e-12)
    assert flag_above is True


def test_heckman15_wind_breakout_ratio_custom_threshold() -> None:
    ratio, is_breakout = gsw.heckman15_wind_breakout_ratio(0.4, threshold_msun_yr_kpc2=0.5)
    assert math.isclose(ratio, 0.8, rel_tol=1e-12)
    assert is_breakout is False


@pytest.mark.parametrize("bad_val", [0.0, -0.1, math.nan, math.inf, True, False, "0.1"])
def test_heckman15_wind_breakout_ratio_validation(bad_val: object) -> None:
    with pytest.raises(ValueError):
        gsw.heckman15_wind_breakout_ratio(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gsw.heckman15_wind_breakout_ratio(0.2, threshold_msun_yr_kpc2=bad_val)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Murray et al. (2005, Eq. 25) momentum-driven shell velocity
# ---------------------------------------------------------------------------


def test_momentum_driven_wind_velocity_exact_and_scaling() -> None:
    """Check exact 0.0 at r == r0 and closed-form scaling for r > r0."""
    v0 = gsw.momentum_driven_wind_velocity_kms(200.0, 2.0, 1.0)
    assert v0 == 0.0

    # At r / r0 = e, ln(r/r0) = 1 => v = 2 * v_c * sqrt(Gamma - 1)
    v_e = gsw.momentum_driven_wind_velocity_kms(200.0, 2.0, math.e)
    assert math.isclose(v_e, 400.0, rel_tol=1e-12)

    # At Gamma = 5 (Gamma - 1 = 4) and r / r0 = e^4 (ln = 4): sqrt(4 * 4) = 4 => v = 8 * v_c
    v_scaled = gsw.momentum_driven_wind_velocity_kms(150.0, 5.0, math.exp(4.0))
    assert math.isclose(v_scaled, 1200.0, rel_tol=1e-12)


@pytest.mark.parametrize("bad_vc", [0.0, -100.0, math.nan, math.inf, True, False])
def test_momentum_driven_wind_velocity_rejects_bad_vc(bad_vc: object) -> None:
    with pytest.raises(ValueError):
        gsw.momentum_driven_wind_velocity_kms(bad_vc, 2.0, 10.0)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_gamma", [1.0, 0.99, 0.0, -2.0, math.nan, math.inf, True, False])
def test_momentum_driven_wind_velocity_rejects_bad_gamma(bad_gamma: object) -> None:
    with pytest.raises(ValueError):
        gsw.momentum_driven_wind_velocity_kms(200.0, bad_gamma, 10.0)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_ratio", [0.999, 0.0, -5.0, math.nan, math.inf, True, False])
def test_momentum_driven_wind_velocity_rejects_bad_r_over_r0(bad_ratio: object) -> None:
    with pytest.raises(ValueError):
        gsw.momentum_driven_wind_velocity_kms(200.0, 2.0, bad_ratio)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Starburst SFR surface density within R_e
# ---------------------------------------------------------------------------


def test_starburst_sfr_surface_density() -> None:
    """Verify Sigma_SFR = SFR / (2 pi R_e^2) and inverse-square scaling with R_e."""
    sigma_sfr = gsw.starburst_sfr_surface_density(10.0, 2.0)
    assert math.isclose(sigma_sfr, 10.0 / (8.0 * math.pi), rel_tol=1e-12)

    sigma_sfr_half_r = gsw.starburst_sfr_surface_density(10.0, 1.0)
    assert math.isclose(sigma_sfr_half_r / sigma_sfr, 4.0, rel_tol=1e-12)


@pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, True, False, "1.0"])
def test_starburst_sfr_surface_density_validation(bad_val: object) -> None:
    with pytest.raises(ValueError):
        gsw.starburst_sfr_surface_density(bad_val, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gsw.starburst_sfr_surface_density(1.0, bad_val)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Frozen summary dataclass & integrated evaluator
# ---------------------------------------------------------------------------


def test_evaluate_starburst_wind_launch_consistency_and_immutability() -> None:
    """evaluate_starburst_wind_launch matches individual functions and returns a frozen dataclass."""
    summary = gsw.evaluate_starburst_wind_launch(
        sfr_msun_yr=50.0,
        r_eff_kpc=1.0,
        sigma_kms=200.0,
        sigma_gas_msun_pc2=5.0e3,
        tau_uv=100.0,
    )

    assert dataclasses.is_dataclass(summary)
    assert summary.is_breakout is True
    assert math.isclose(
        summary.sigma_sfr_msun_yr_kpc2,
        gsw.starburst_sfr_surface_density(50.0, 1.0),
        rel_tol=1e-14,
    )
    expected_ratio, expected_flag = gsw.heckman15_wind_breakout_ratio(summary.sigma_sfr_msun_yr_kpc2)
    assert math.isclose(summary.breakout_ratio, expected_ratio, rel_tol=1e-14)
    assert summary.is_breakout is expected_flag
    assert math.isclose(
        summary.murray_eddington_luminosity_erg_s,
        gsw.murray05_eddington_luminosity_erg_s(200.0),
        rel_tol=1e-14,
    )
    assert math.isclose(
        summary.eddington_flux_dust_erg_s_cm2,
        gsw.eddington_flux_dust_erg_s_cm2(5.0e3),
        rel_tol=1e-14,
    )
    assert math.isclose(summary.tau_ir, gsw.ir_optical_depth(5.0e3), rel_tol=1e-14)
    assert math.isclose(
        summary.radiation_force_boost,
        gsw.radiation_pressure_force_boost(100.0, summary.tau_ir),
        rel_tol=1e-14,
    )

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.is_breakout = False  # type: ignore[misc]


def test_evaluate_starburst_wind_launch_quiescent_disk_below_breakout() -> None:
    """A Milky Way-like disk (SFR=1 Msun/yr, R_e=4 kpc) lies well below breakout."""
    summary = gsw.evaluate_starburst_wind_launch(
        sfr_msun_yr=1.0,
        r_eff_kpc=4.0,
        sigma_kms=100.0,
        sigma_gas_msun_pc2=15.0,
        tau_uv=1.0,
    )
    assert summary.is_breakout is False
    assert summary.breakout_ratio < 0.2
    assert summary.tau_ir < 0.05
    assert summary.radiation_force_boost < 1.0
