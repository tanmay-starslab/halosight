"""Tests for ``cgs_client.galaxy_pulsar_dispersion``."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_pulsar_dispersion import (
    C_CM_S,
    DEFAULT_F_DIFFUSE,
    DEFAULT_F_E,
    DEFAULT_H0_KMS_MPC,
    DEFAULT_KOLMOGOROV_ALPHA_SCAT,
    DEFAULT_OMEGA_B,
    DEFAULT_OMEGA_LAMBDA,
    DEFAULT_OMEGA_M,
    DISPERSION_CONSTANT_MS_GHZ2,
    G_CGS,
    M_PROTON_G,
    MPC_CM,
    PC_CM,
    FrbDmBudget,
    column_density_from_dm_cm2,
    dispersion_delay_ms,
    dm_from_column_density_pc_cm3,
    frb_dm_budget_decomposition,
    frb_host_dm_observed,
    macquart20_cosmic_dm_pc_cm3,
    scattering_broadening_ms,
)


def _reference_simpson_integral(z: float, omega_m: float, omega_lambda: float, n_steps: int = 2000) -> float:
    """High-order composite Simpson reference integral for the Macquart integrand."""
    h = z / n_steps

    def f(zp: float) -> float:
        opz = 1.0 + zp
        return opz / math.sqrt(omega_m * (opz**3) + omega_lambda)

    total = f(0.0) + f(z)
    for i in range(1, n_steps):
        weight = 4.0 if i % 2 == 1 else 2.0
        total += weight * f(i * h)
    return total * h / 3.0


# ---------------------------------------------------------------------------
# dispersion_delay_ms
# ---------------------------------------------------------------------------


def test_dispersion_delay_ms_exact_zero_dm() -> None:
    assert dispersion_delay_ms(0.0, 0.4, 0.8) == 0.0


def test_dispersion_delay_ms_known_benchmarks() -> None:
    # 1.0 GHz to 2.0 GHz: (1^-2 - 2^-2) = 0.75
    dt = dispersion_delay_ms(100.0, 1.0, 2.0)
    expected = DISPERSION_CONSTANT_MS_GHZ2 * 100.0 * 0.75
    assert math.isclose(dt, expected, rel_tol=1e-14)

    # CHIME band: 400 MHz (0.4 GHz) to 800 MHz (0.8 GHz) at DM = 500 pc cm^-3
    # (0.4^-2 - 0.8^-2) = 6.25 - 1.5625 = 4.6875 -> ~9723.77 ms
    dt_chime = dispersion_delay_ms(500.0, 0.4, 0.8)
    assert math.isclose(dt_chime, DISPERSION_CONSTANT_MS_GHZ2 * 500.0 * 4.6875, rel_tol=1e-14)


def test_dispersion_delay_ms_subband_additivity_and_linearity() -> None:
    dm = 350.0
    dt_12 = dispersion_delay_ms(dm, 0.4, 0.6)
    dt_23 = dispersion_delay_ms(dm, 0.6, 1.4)
    dt_13 = dispersion_delay_ms(dm, 0.4, 1.4)
    assert math.isclose(dt_12 + dt_23, dt_13, rel_tol=1e-13)
    assert math.isclose(dispersion_delay_ms(2.5 * dm, 0.4, 1.4), 2.5 * dt_13, rel_tol=1e-14)


def test_dispersion_delay_ms_narrow_channel_stability() -> None:
    f_low = 1.4
    eps = 1e-8
    f_high = f_low * (1.0 + eps)
    # First-order expansion: 1/f_low^2 - 1/f_high^2 ~ 2*eps / f_low^2
    dt = dispersion_delay_ms(100.0, f_low, f_high)
    approx = DISPERSION_CONSTANT_MS_GHZ2 * 100.0 * (2.0 * eps / (f_low**2))
    assert math.isclose(dt, approx, rel_tol=1e-6)


@pytest.mark.parametrize(
    ("dm", "f_low", "f_high"),
    [
        (-1.0, 0.4, 0.8),
        (100.0, 0.0, 0.8),
        (100.0, -0.4, 0.8),
        (100.0, 0.8, 0.8),
        (100.0, 1.2, 0.8),
        (0.0, 1.2, 0.8),  # invalid band rejected even when dm == 0
        (math.nan, 0.4, 0.8),
        (math.inf, 0.4, 0.8),
        (100.0, math.nan, 0.8),
        (100.0, 0.4, math.inf),
        (True, 0.4, 0.8),
        (100.0, False, 0.8),
        (100.0, 0.4, True),
        ("100", 0.4, 0.8),  # type: ignore[arg-type]
    ],
)
def test_dispersion_delay_ms_validation(dm: float, f_low: float, f_high: float) -> None:
    with pytest.raises(ValueError):
        dispersion_delay_ms(dm, f_low, f_high)


# ---------------------------------------------------------------------------
# macquart20_cosmic_dm_pc_cm3
# ---------------------------------------------------------------------------


def test_macquart20_cosmic_dm_exact_zero_redshift() -> None:
    assert macquart20_cosmic_dm_pc_cm3(0.0) == 0.0


def test_macquart20_cosmic_dm_canonical_z1_benchmark() -> None:
    dm_z1 = macquart20_cosmic_dm_pc_cm3(1.0)
    # Canonical Macquart relation: ~850 - 950 pc cm^-3 at z = 1 (~900 z)
    assert 850.0 < dm_z1 < 950.0
    assert math.isclose(dm_z1, 916.3519, rel_tol=1e-4)


@pytest.mark.parametrize("z", [0.1, 0.3, 0.5, 1.0, 2.0, 5.0])
def test_macquart20_cosmic_dm_matches_reference_quadrature(z: float) -> None:
    dm_gl16 = macquart20_cosmic_dm_pc_cm3(z)
    h0_s_inv = (DEFAULT_H0_KMS_MPC * 1.0e5) / MPC_CM
    pref = (
        (3.0 * C_CM_S * h0_s_inv * DEFAULT_OMEGA_B)
        / (8.0 * math.pi * G_CGS * M_PROTON_G)
        * DEFAULT_F_DIFFUSE
        * DEFAULT_F_E
        / PC_CM
    )
    expected = pref * _reference_simpson_integral(z, DEFAULT_OMEGA_M, DEFAULT_OMEGA_LAMBDA)
    assert math.isclose(dm_gl16, expected, rel_tol=1e-11)


def test_macquart20_cosmic_dm_einstein_de_sitter_limit() -> None:
    # As Omega_Lambda -> 0+ with Omega_m = 1, integral = 2 * (sqrt(1 + z) - 1)
    z = 1.5
    dm = macquart20_cosmic_dm_pc_cm3(z, omega_m=1.0, omega_lambda=1e-15)
    h0_s_inv = (DEFAULT_H0_KMS_MPC * 1.0e5) / MPC_CM
    pref = (
        (3.0 * C_CM_S * h0_s_inv * DEFAULT_OMEGA_B)
        / (8.0 * math.pi * G_CGS * M_PROTON_G)
        * DEFAULT_F_DIFFUSE
        * DEFAULT_F_E
        / PC_CM
    )
    analytic = pref * 2.0 * (math.sqrt(1.0 + z) - 1.0)
    assert math.isclose(dm, analytic, rel_tol=1e-11)


def test_macquart20_cosmic_dm_monotonicity_and_linear_scalings() -> None:
    redshifts = [0.0, 0.1, 0.25, 0.5, 1.0, 2.0, 4.0]
    dms = [macquart20_cosmic_dm_pc_cm3(z) for z in redshifts]
    assert all(a < b for a, b in zip(dms, dms[1:]))

    base = macquart20_cosmic_dm_pc_cm3(0.7)
    assert math.isclose(
        macquart20_cosmic_dm_pc_cm3(0.7, omega_b=2.0 * DEFAULT_OMEGA_B),
        2.0 * base,
        rel_tol=1e-14,
    )
    assert math.isclose(
        macquart20_cosmic_dm_pc_cm3(0.7, h0_kms_mpc=1.1 * DEFAULT_H0_KMS_MPC),
        1.1 * base,
        rel_tol=1e-14,
    )
    assert math.isclose(
        macquart20_cosmic_dm_pc_cm3(0.7, f_diffuse=0.5 * DEFAULT_F_DIFFUSE),
        0.5 * base,
        rel_tol=1e-14,
    )
    assert math.isclose(
        macquart20_cosmic_dm_pc_cm3(0.7, f_e=0.5 * DEFAULT_F_E),
        0.5 * base,
        rel_tol=1e-14,
    )


@pytest.mark.parametrize(
    ("z", "kwargs"),
    [
        (-0.01, {}),
        (math.nan, {}),
        (math.inf, {}),
        (True, {}),
        (0.0, {"omega_b": 0.0}),  # invalid kwargs still rejected at z == 0
        (0.5, {"omega_b": -0.05}),
        (0.5, {"h0_kms_mpc": 0.0}),
        (0.5, {"omega_m": 0.0}),
        (0.5, {"omega_lambda": -0.1}),
        (0.5, {"f_diffuse": 0.0}),
        (0.5, {"f_diffuse": 1.01}),
        (0.5, {"f_e": 0.0}),
        (0.5, {"f_e": 1.2}),
        (0.5, {"f_diffuse": True}),
        (0.5, {"omega_m": math.nan}),
    ],
)
def test_macquart20_cosmic_dm_validation(z: float, kwargs: dict[str, float]) -> None:
    with pytest.raises(ValueError):
        macquart20_cosmic_dm_pc_cm3(z, **kwargs)


# ---------------------------------------------------------------------------
# frb_host_dm_observed
# ---------------------------------------------------------------------------


def test_frb_host_dm_observed_values() -> None:
    assert frb_host_dm_observed(120.0, 0.0) == 120.0
    assert frb_host_dm_observed(0.0, 1.5) == 0.0
    assert math.isclose(frb_host_dm_observed(100.0, 1.0), 50.0, rel_tol=1e-15)
    assert math.isclose(frb_host_dm_observed(200.0, 3.0), 50.0, rel_tol=1e-15)


@pytest.mark.parametrize(
    ("dm_rest", "z"),
    [
        (-10.0, 0.5),
        (100.0, -0.1),
        (math.nan, 0.5),
        (100.0, math.inf),
        (True, 0.5),
        (100.0, False),
    ],
)
def test_frb_host_dm_observed_validation(dm_rest: float, z: float) -> None:
    with pytest.raises(ValueError):
        frb_host_dm_observed(dm_rest, z)


# ---------------------------------------------------------------------------
# frb_dm_budget_decomposition & FrbDmBudget
# ---------------------------------------------------------------------------


def test_frb_dm_budget_decomposition_positive_excess() -> None:
    z = 0.3214
    dm_igm = macquart20_cosmic_dm_pc_cm3(z)
    budget = frb_dm_budget_decomposition(
        dm_total_pc_cm3=361.42,
        dm_mw_ism_pc_cm3=40.5,
        dm_mw_halo_pc_cm3=50.0,
        dm_igm_pc_cm3=dm_igm,
        redshift=z,
    )
    assert isinstance(budget, FrbDmBudget)
    assert math.isclose(budget.dm_mw_total_pc_cm3, 90.5, rel_tol=1e-14)
    assert math.isclose(budget.dm_extragalactic_pc_cm3, 361.42 - 90.5, rel_tol=1e-14)
    expected_excess = 361.42 - 90.5 - dm_igm
    assert math.isclose(budget.dm_excess_pc_cm3, expected_excess, rel_tol=1e-14)
    assert math.isclose(budget.dm_host_rest_pc_cm3, (1.0 + z) * expected_excess, rel_tol=1e-14)
    # Round-trip with frb_host_dm_observed when excess >= 0
    if budget.dm_excess_pc_cm3 >= 0.0:
        assert math.isclose(
            frb_host_dm_observed(budget.dm_host_rest_pc_cm3, z),
            budget.dm_excess_pc_cm3,
            rel_tol=1e-14,
        )


def test_frb_dm_budget_decomposition_underdense_negative_excess() -> None:
    # Underdense sightline where observed DM is below mean Macquart DM_IGM
    budget = frb_dm_budget_decomposition(
        dm_total_pc_cm3=300.0,
        dm_mw_ism_pc_cm3=35.0,
        dm_mw_halo_pc_cm3=50.0,
        dm_igm_pc_cm3=260.0,
        redshift=0.3,
    )
    assert math.isclose(budget.dm_mw_total_pc_cm3, 85.0, rel_tol=1e-14)
    assert math.isclose(budget.dm_extragalactic_pc_cm3, 215.0, rel_tol=1e-14)
    assert math.isclose(budget.dm_excess_pc_cm3, -45.0, rel_tol=1e-14)
    assert math.isclose(budget.dm_host_rest_pc_cm3, -45.0 * 1.3, rel_tol=1e-14)


def test_frb_dm_budget_is_frozen_dataclass() -> None:
    budget = frb_dm_budget_decomposition(500.0, 40.0, 50.0, 350.0, 0.4)
    with pytest.raises(dataclasses.FrozenInstanceError):
        budget.dm_excess_pc_cm3 = 0.0  # type: ignore[misc]


@pytest.mark.parametrize(
    ("args"),
    [
        (-1.0, 40.0, 50.0, 100.0, 0.2),
        (200.0, -1.0, 50.0, 100.0, 0.2),
        (200.0, 40.0, -1.0, 100.0, 0.2),
        (200.0, 40.0, 50.0, -1.0, 0.2),
        (200.0, 40.0, 50.0, 100.0, -0.1),
        (math.nan, 40.0, 50.0, 100.0, 0.2),
        (200.0, 40.0, 50.0, 100.0, math.inf),
        (True, 40.0, 50.0, 100.0, 0.2),
        (200.0, 40.0, 50.0, 100.0, False),
    ],
)
def test_frb_dm_budget_decomposition_validation(
    args: tuple[float, float, float, float, float],
) -> None:
    with pytest.raises(ValueError):
        frb_dm_budget_decomposition(*args)


# ---------------------------------------------------------------------------
# column_density_from_dm_cm2 & dm_from_column_density_pc_cm3
# ---------------------------------------------------------------------------


def test_column_density_dm_exact_values_and_roundtrip() -> None:
    assert column_density_from_dm_cm2(0.0) == 0.0
    assert dm_from_column_density_pc_cm3(0.0) == 0.0
    assert column_density_from_dm_cm2(1.0) == PC_CM
    assert dm_from_column_density_pc_cm3(PC_CM) == 1.0

    for dm in (1e-6, 1.0, 42.5, 500.0, 3500.0, 1e6):
        n_e = column_density_from_dm_cm2(dm)
        assert math.isclose(n_e, dm * 3.0856775814913673e18, rel_tol=1e-15)
        assert math.isclose(dm_from_column_density_pc_cm3(n_e), dm, rel_tol=1e-15)


@pytest.mark.parametrize("bad", [-1.0, math.nan, math.inf, -math.inf, True, False])
def test_column_density_dm_validation(bad: float) -> None:
    with pytest.raises(ValueError):
        column_density_from_dm_cm2(bad)
    with pytest.raises(ValueError):
        dm_from_column_density_pc_cm3(bad)


def test_column_density_from_dm_overflow() -> None:
    with pytest.raises(ValueError):
        column_density_from_dm_cm2(1e300)


# ---------------------------------------------------------------------------
# scattering_broadening_ms
# ---------------------------------------------------------------------------


def test_scattering_broadening_ms_exact_reference_and_zero() -> None:
    assert scattering_broadening_ms(0.0, 0.5) == 0.0
    assert scattering_broadening_ms(2.5, 1.0) == 2.5
    assert scattering_broadening_ms(2.5, 1.4, freq_ref_ghz=1.4) == 2.5


def test_scattering_broadening_ms_kolmogorov_and_thin_screen() -> None:
    # Default Kolmogorov alpha_s = -4.4: halving frequency multiplies tau by 2^4.4
    tau_half = scattering_broadening_ms(1.0, 0.5)
    assert math.isclose(tau_half, 2.0 ** (-DEFAULT_KOLMOGOROV_ALPHA_SCAT), rel_tol=1e-14)
    assert math.isclose(tau_half, 21.112126572366314, rel_tol=1e-12)

    # Thin Gaussian screen alpha_s = -4.0: halving frequency multiplies tau by 16
    tau_thin = scattering_broadening_ms(3.0, 0.7, freq_ref_ghz=1.4, alpha_scat=-4.0)
    assert math.isclose(tau_thin, 48.0, rel_tol=1e-14)


@pytest.mark.parametrize(
    ("tau_ref", "freq", "kwargs"),
    [
        (-0.5, 1.0, {}),
        (1.0, 0.0, {}),
        (1.0, -1.0, {}),
        (1.0, 1.0, {"freq_ref_ghz": 0.0}),
        (1.0, 1.0, {"freq_ref_ghz": -1.0}),
        (1.0, 1.0, {"alpha_scat": math.nan}),
        (1.0, 1.0, {"alpha_scat": math.inf}),
        (0.0, 0.0, {}),  # invalid freq still rejected when tau_ref == 0
        (True, 1.0, {}),
        (1.0, True, {}),
        (1.0, 1.0, {"freq_ref_ghz": True}),
        (1.0, 1.0, {"alpha_scat": False}),
        (1.0, 1e-100, {"alpha_scat": -10.0}),  # overflow
    ],
)
def test_scattering_broadening_ms_validation(tau_ref: float, freq: float, kwargs: dict[str, float]) -> None:
    with pytest.raises(ValueError):
        scattering_broadening_ms(tau_ref, freq, **kwargs)
