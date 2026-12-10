"""Unit tests for cgs_client.lya_forest (Ly-alpha forest, FGPA, IGM TDR & GP trough)."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import lya_forest
from cgs_client.lya_forest import (
    BECKER13_BETA_DEFAULT,
    BECKER13_C_OFFSET_DEFAULT,
    BECKER13_TAU0_DEFAULT,
    BECKER13_Z0_DEFAULT,
    BECKER13_Z_MAX,
    BECKER13_Z_MIN,
    FG08_A_NORM_DEFAULT,
    FG08_GAMMA_SLOPE_DEFAULT,
    FGPA_TAU_NORM,
    GP_TAU_NORM_Z6,
    IGMThermalState,
    LyaForestSnapshot,
    becker13_mean_flux,
    becker13_tau_eff_lya,
    evaluate_lya_forest_state,
    faucher_giguere08_tau_eff_lya,
    fgpa_lya_optical_depth,
    gunn_peterson_tau_from_xhi,
    igm_temperature_density_k,
    lya_thermal_line_width_kms,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"

_INVALID_NON_NUMERICS: list[Any] = [
    True,
    False,
    _FakeNumpyBool(1),
    _FakeNumpyBool(0),
    "3.0",
    None,
    [3.0],
    3.0 + 0.0j,
]

_NON_FINITES: list[float] = [math.nan, math.inf, -math.inf]


def test_module_all_exports_present() -> None:
    for name in lya_forest.__all__:
        assert hasattr(lya_forest, name)


# ---------------------------------------------------------------------------
# Becker et al. (2013) effective optical depth & mean flux
# ---------------------------------------------------------------------------


def test_becker13_pivot_redshift_exact_benchmark() -> None:
    tau_pivot = becker13_tau_eff_lya(3.5)
    expected = BECKER13_TAU0_DEFAULT + BECKER13_C_OFFSET_DEFAULT
    assert expected == pytest.approx(0.619, rel=1e-15)
    assert tau_pivot == pytest.approx(0.619, rel=1e-15)

    flux_pivot = becker13_mean_flux(3.5)
    assert flux_pivot == pytest.approx(math.exp(-0.619), rel=1e-15)
    assert 0.0 < flux_pivot < 1.0


def test_becker13_monotonic_and_positive_over_calibration_domain() -> None:
    redshifts = [2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0]
    taus = [becker13_tau_eff_lya(z) for z in redshifts]
    fluxes = [becker13_mean_flux(z) for z in redshifts]

    for tau, flux in zip(taus, fluxes):
        assert tau > 0.0
        assert 0.0 < flux < 1.0
        assert flux == pytest.approx(math.exp(-tau), rel=1e-15)

    assert all(a < b for a, b in zip(taus, taus[1:]))
    assert all(a > b for a, b in zip(fluxes, fluxes[1:]))


def test_becker13_custom_parameters_and_non_positive_guard() -> None:
    tau_custom = becker13_tau_eff_lya(3.0, tau0=0.8, beta=3.0, c_offset=-0.1, z0=3.0)
    assert tau_custom == pytest.approx(0.7, rel=1e-15)
    assert becker13_mean_flux(3.0, tau0=0.8, beta=3.0, c_offset=-0.1, z0=3.0) == pytest.approx(
        math.exp(-0.7), rel=1e-15
    )

    with pytest.raises(ValueError, match="non-positive"):
        becker13_tau_eff_lya(2.0, tau0=0.1, beta=3.0, c_offset=-0.5, z0=3.5)


@pytest.mark.parametrize("bad_z", [-1.0, 0.0, 1.999, 5.001, 6.0, *_NON_FINITES])
def test_becker13_rejects_out_of_domain_and_non_finite_redshift(bad_z: float) -> None:
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(bad_z)
    with pytest.raises(ValueError):
        becker13_mean_flux(bad_z)


@pytest.mark.parametrize("bad_val", _INVALID_NON_NUMERICS)
def test_becker13_rejects_non_numeric_and_booleans(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(bad_val)
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, tau0=bad_val)
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, beta=bad_val)
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, c_offset=bad_val)
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, z0=bad_val)


def test_becker13_rejects_invalid_keyword_parameters() -> None:
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, tau0=0.0)
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, tau0=-0.5)
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, beta=0.0)
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, beta=-1.0)
    with pytest.raises(ValueError):
        becker13_tau_eff_lya(3.5, z0=-0.1)


# ---------------------------------------------------------------------------
# Faucher-Giguere et al. (2008) power-law effective optical depth
# ---------------------------------------------------------------------------


def test_faucher_giguere08_benchmarks_and_scalings() -> None:
    assert faucher_giguere08_tau_eff_lya(0.0) == pytest.approx(FG08_A_NORM_DEFAULT, rel=1e-15)

    tau_z3 = faucher_giguere08_tau_eff_lya(3.0)
    expected_z3 = 0.0018 * math.pow(4.0, 3.92)
    assert tau_z3 == pytest.approx(expected_z3, rel=1e-15)
    assert tau_z3 == pytest.approx(0.412428, rel=1e-5)

    # Consistent with Becker et al. (2013) within ~15% at z = 3.0
    assert tau_z3 == pytest.approx(becker13_tau_eff_lya(3.0), rel=0.15)

    # Linear in a_norm
    assert faucher_giguere08_tau_eff_lya(3.0, a_norm=2.0 * FG08_A_NORM_DEFAULT) == pytest.approx(
        2.0 * tau_z3, rel=1e-15
    )

    # Exact power-law ratio between two redshifts
    tau_z5 = faucher_giguere08_tau_eff_lya(5.0)
    assert tau_z5 / tau_z3 == pytest.approx(
        math.pow(6.0 / 4.0, FG08_GAMMA_SLOPE_DEFAULT), rel=1e-14
    )


@pytest.mark.parametrize("bad_z", [-0.01, -5.0, *_NON_FINITES])
def test_faucher_giguere08_rejects_invalid_redshift(bad_z: float) -> None:
    with pytest.raises(ValueError):
        faucher_giguere08_tau_eff_lya(bad_z)


@pytest.mark.parametrize("bad_val", _INVALID_NON_NUMERICS)
def test_faucher_giguere08_rejects_non_numeric_and_booleans(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        faucher_giguere08_tau_eff_lya(bad_val)
    with pytest.raises(ValueError):
        faucher_giguere08_tau_eff_lya(3.0, a_norm=bad_val)
    with pytest.raises(ValueError):
        faucher_giguere08_tau_eff_lya(3.0, gamma_slope=bad_val)


def test_faucher_giguere08_rejects_non_positive_params() -> None:
    with pytest.raises(ValueError):
        faucher_giguere08_tau_eff_lya(3.0, a_norm=0.0)
    with pytest.raises(ValueError):
        faucher_giguere08_tau_eff_lya(3.0, a_norm=-0.001)
    with pytest.raises(ValueError):
        faucher_giguere08_tau_eff_lya(3.0, gamma_slope=0.0)
    with pytest.raises(ValueError):
        faucher_giguere08_tau_eff_lya(3.0, gamma_slope=-2.0)


# ---------------------------------------------------------------------------
# Hui & Gnedin (1997) IGM temperature-density relation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("gamma_tdr", [0.7, 1.0, 1.4, 1.6])
def test_igm_tdr_exact_t0_at_mean_density(gamma_tdr: float) -> None:
    assert igm_temperature_density_k(1.0, t0_k=1.25e4, gamma_tdr=gamma_tdr) == 1.25e4


@pytest.mark.parametrize("delta", [0.1, 0.5, 1.0, 3.0, 10.0])
def test_igm_tdr_isothermal_when_gamma_is_one(delta: float) -> None:
    assert igm_temperature_density_k(delta, t0_k=1.5e4, gamma_tdr=1.0) == 1.5e4


def test_igm_tdr_power_law_and_inverted_regimes() -> None:
    # Standard positive TDR (gamma = 1.4): T(10) = 1e4 * 10^0.4
    assert igm_temperature_density_k(10.0, t0_k=1.0e4, gamma_tdr=1.4) == pytest.approx(
        1.0e4 * math.pow(10.0, 0.4), rel=1e-14
    )
    assert igm_temperature_density_k(0.5) < 1.0e4 < igm_temperature_density_k(2.0)

    # Inverted TDR (gamma = 0.7): denser gas is cooler
    assert igm_temperature_density_k(2.0, t0_k=1.0e4, gamma_tdr=0.7) < 1.0e4
    assert igm_temperature_density_k(0.5, t0_k=1.0e4, gamma_tdr=0.7) > 1.0e4


@pytest.mark.parametrize("bad_val", [0.0, -1.0, *_NON_FINITES, *_INVALID_NON_NUMERICS])
def test_igm_tdr_validation(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        igm_temperature_density_k(bad_val)
    with pytest.raises(ValueError):
        igm_temperature_density_k(1.0, t0_k=bad_val)


@pytest.mark.parametrize("bad_gamma", [*_NON_FINITES, *_INVALID_NON_NUMERICS])
def test_igm_tdr_rejects_bad_gamma(bad_gamma: Any) -> None:
    with pytest.raises(ValueError):
        igm_temperature_density_k(2.0, gamma_tdr=bad_gamma)


# ---------------------------------------------------------------------------
# Fluctuating Gunn-Peterson Approximation (FGPA) optical depth
# ---------------------------------------------------------------------------


def test_fgpa_fiducial_normalization_and_exact_scalings() -> None:
    # Fiducial point: Delta=1, z=3, Gamma_HI=1e-12 s^-1, T0=1e4 K -> tau = 0.36
    base = fgpa_lya_optical_depth(1.0, 3.0)
    assert base == pytest.approx(FGPA_TAU_NORM, rel=1e-15)

    # Exact (1 + z)^4.5 scaling
    tau_z5 = fgpa_lya_optical_depth(1.0, 5.0)
    assert tau_z5 / base == pytest.approx(math.pow(6.0 / 4.0, 4.5), rel=1e-14)
    tau_z0 = fgpa_lya_optical_depth(1.0, 0.0)
    assert tau_z0 / base == pytest.approx(math.pow(1.0 / 4.0, 4.5), rel=1e-14)

    # Exact inverse Gamma_HI scaling
    assert fgpa_lya_optical_depth(1.0, 3.0, gamma_hi_1e12_s=2.5) == pytest.approx(
        base / 2.5, rel=1e-15
    )

    # Exact T0^(-0.7) scaling
    assert fgpa_lya_optical_depth(1.0, 3.0, t0_1e4_k=2.0) == pytest.approx(
        base * math.pow(2.0, -0.7), rel=1e-15
    )

    # Exact Delta^(2 - 0.7*(gamma - 1)) scaling
    assert fgpa_lya_optical_depth(5.0, 3.0, gamma_tdr=1.4) == pytest.approx(
        base * math.pow(5.0, 2.0 - 0.7 * 0.4), rel=1e-14
    )
    assert fgpa_lya_optical_depth(5.0, 3.0, gamma_tdr=1.0) == pytest.approx(
        base * 25.0, rel=1e-14
    )


def test_fgpa_validation() -> None:
    for bad_pos in (0.0, -1.0, *_NON_FINITES, *_INVALID_NON_NUMERICS):
        with pytest.raises(ValueError):
            fgpa_lya_optical_depth(bad_pos, 3.0)
        with pytest.raises(ValueError):
            fgpa_lya_optical_depth(1.0, 3.0, gamma_hi_1e12_s=bad_pos)
        with pytest.raises(ValueError):
            fgpa_lya_optical_depth(1.0, 3.0, t0_1e4_k=bad_pos)

    for bad_z in (-0.1, *_NON_FINITES, *_INVALID_NON_NUMERICS):
        with pytest.raises(ValueError):
            fgpa_lya_optical_depth(1.0, bad_z)

    for bad_gamma in (*_NON_FINITES, *_INVALID_NON_NUMERICS):
        with pytest.raises(ValueError):
            fgpa_lya_optical_depth(1.0, 3.0, gamma_tdr=bad_gamma)


# ---------------------------------------------------------------------------
# Gunn-Peterson (1965) high-z homogeneous optical depth
# ---------------------------------------------------------------------------


def test_gunn_peterson_z6_trough_benchmark_and_scalings() -> None:
    # Zero neutral fraction gives zero optical depth
    assert gunn_peterson_tau_from_xhi(0.0, 6.0) == 0.0

    # Exact reference normalization at Omega_b h^2 = 0.022, Omega_m h^2 = 0.14, z = 6
    assert gunn_peterson_tau_from_xhi(
        1.0, 6.0, omega_b_h2=0.022, omega_m_h2=0.14
    ) == pytest.approx(GP_TAU_NORM_Z6, rel=1e-15)

    # Complete Gunn-Peterson trough at z = 6 for x_HI = 1e-4 (tau_GP ~ 50)
    tau_trough = gunn_peterson_tau_from_xhi(1.0e-4, 6.0)
    assert 45.0 < tau_trough < 55.0
    assert math.exp(-tau_trough) < 1.0e-20

    # Exact scalings in x_HI, Omega_b h^2, Omega_m h^2, and (1 + z)^(3/2)
    tau_base = gunn_peterson_tau_from_xhi(1.0e-3, 6.0)
    assert gunn_peterson_tau_from_xhi(2.5e-3, 6.0) == pytest.approx(2.5 * tau_base, rel=1e-14)
    assert gunn_peterson_tau_from_xhi(1.0e-3, 6.0, omega_b_h2=0.04484) == pytest.approx(
        2.0 * tau_base, rel=1e-14
    )
    assert gunn_peterson_tau_from_xhi(1.0e-3, 6.0, omega_m_h2=0.5696) == pytest.approx(
        0.5 * tau_base, rel=1e-14
    )
    assert gunn_peterson_tau_from_xhi(1.0e-3, 13.0) == pytest.approx(
        tau_base * math.pow(14.0 / 7.0, 1.5), rel=1e-14
    )


def test_gunn_peterson_validation() -> None:
    for bad_x in (-1.0e-6, 1.0001, 2.0, *_NON_FINITES, *_INVALID_NON_NUMERICS):
        with pytest.raises(ValueError):
            gunn_peterson_tau_from_xhi(bad_x, 6.0)

    for bad_z in (-0.1, *_NON_FINITES, *_INVALID_NON_NUMERICS):
        with pytest.raises(ValueError):
            gunn_peterson_tau_from_xhi(1.0e-4, bad_z)

    for bad_cosmo in (0.0, -0.02, *_NON_FINITES, *_INVALID_NON_NUMERICS):
        with pytest.raises(ValueError):
            gunn_peterson_tau_from_xhi(1.0e-4, 6.0, omega_b_h2=bad_cosmo)
        with pytest.raises(ValueError):
            gunn_peterson_tau_from_xhi(1.0e-4, 6.0, omega_m_h2=bad_cosmo)


# ---------------------------------------------------------------------------
# Thermal Doppler line width b_th(T)
# ---------------------------------------------------------------------------


def test_lya_thermal_line_width_benchmark_and_scaling() -> None:
    b_1e4 = lya_thermal_line_width_kms(1.0e4)
    assert b_1e4 == pytest.approx(12.84506, rel=1e-5)
    assert b_1e4 == pytest.approx(12.85, rel=1e-3)

    # Exact sqrt(T) scaling
    assert lya_thermal_line_width_kms(4.0e4) == pytest.approx(2.0 * b_1e4, rel=1e-14)
    assert lya_thermal_line_width_kms(2.5e3) == pytest.approx(0.5 * b_1e4, rel=1e-14)


@pytest.mark.parametrize("bad_t", [0.0, -100.0, *_NON_FINITES, *_INVALID_NON_NUMERICS])
def test_lya_thermal_line_width_validation(bad_t: Any) -> None:
    with pytest.raises(ValueError):
        lya_thermal_line_width_kms(bad_t)


# ---------------------------------------------------------------------------
# Frozen dataclasses: IGMThermalState & LyaForestSnapshot
# ---------------------------------------------------------------------------


def test_igm_thermal_state_frozen_and_methods() -> None:
    state = IGMThermalState(t0_k=1.2e4, gamma_tdr=1.5, gamma_hi_1e12_s=0.8)
    with pytest.raises(FrozenInstanceError):
        state.t0_k = 2.0e4  # type: ignore[misc]

    assert state.temperature_k(2.0) == pytest.approx(
        igm_temperature_density_k(2.0, t0_k=1.2e4, gamma_tdr=1.5), rel=1e-15
    )
    assert state.thermal_b_kms(2.0) == pytest.approx(
        lya_thermal_line_width_kms(state.temperature_k(2.0)), rel=1e-15
    )
    assert state.fgpa_optical_depth(2.0, 3.5) == pytest.approx(
        fgpa_lya_optical_depth(2.0, 3.5, gamma_hi_1e12_s=0.8, t0_1e4_k=1.2, gamma_tdr=1.5),
        rel=1e-15,
    )

    with pytest.raises(ValueError):
        IGMThermalState(t0_k=0.0)
    with pytest.raises(ValueError):
        IGMThermalState(gamma_hi_1e12_s=-1.0)
    with pytest.raises(ValueError):
        IGMThermalState(gamma_tdr=math.nan)


def test_evaluate_lya_forest_state_inside_and_outside_becker13_domain() -> None:
    snap_in = evaluate_lya_forest_state(1.0, 3.5)
    assert isinstance(snap_in, LyaForestSnapshot)
    assert snap_in.becker13_tau_eff == pytest.approx(0.619, rel=1e-15)
    assert snap_in.becker13_mean_flux == pytest.approx(math.exp(-0.619), rel=1e-15)
    assert snap_in.fg08_tau_eff == pytest.approx(faucher_giguere08_tau_eff_lya(3.5), rel=1e-15)
    assert snap_in.fgpa_transmission == pytest.approx(math.exp(-snap_in.fgpa_tau), rel=1e-15)
    assert snap_in.temperature_k == 1.0e4
    assert snap_in.thermal_b_kms == pytest.approx(12.84506, rel=1e-5)

    with pytest.raises(FrozenInstanceError):
        snap_in.redshift = 4.0  # type: ignore[misc]

    # Outside Becker13 [2.0, 5.0] domain -> becker13 fields are None
    snap_low = evaluate_lya_forest_state(1.5, 1.0)
    assert snap_low.becker13_tau_eff is None
    assert snap_low.becker13_mean_flux is None
    assert snap_low.fg08_tau_eff > 0.0

    snap_high = evaluate_lya_forest_state(1.5, 6.0)
    assert snap_high.becker13_tau_eff is None
    assert snap_high.becker13_mean_flux is None

    # Rejects invalid thermal_state type
    with pytest.raises(ValueError, match="IGMThermalState"):
        evaluate_lya_forest_state(1.0, 3.0, thermal_state="invalid")  # type: ignore[arg-type]


def test_lya_forest_snapshot_direct_validation() -> None:
    assert BECKER13_Z_MIN == 2.0
    assert BECKER13_Z_MAX == 5.0
    assert BECKER13_Z0_DEFAULT == 3.5
    assert BECKER13_BETA_DEFAULT == 2.90

    with pytest.raises(ValueError):
        LyaForestSnapshot(
            redshift=-1.0,
            overdensity_delta=1.0,
            temperature_k=1.0e4,
            thermal_b_kms=12.85,
            fgpa_tau=0.36,
            fgpa_transmission=0.7,
            fg08_tau_eff=0.4,
            becker13_tau_eff=None,
            becker13_mean_flux=None,
        )
    with pytest.raises(ValueError):
        LyaForestSnapshot(
            redshift=3.0,
            overdensity_delta=1.0,
            temperature_k=1.0e4,
            thermal_b_kms=12.85,
            fgpa_tau=0.36,
            fgpa_transmission=1.5,
            fg08_tau_eff=0.4,
            becker13_tau_eff=0.38,
            becker13_mean_flux=0.68,
        )
