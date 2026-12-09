"""Unit tests for pure-Python CGM/ICM plasma microphysics and Spitzer-Braginskii transport."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.plasma_microphysics import (
    COULOMB_LOG_HIGH_T_OFFSET,
    COULOMB_LOG_LOW_T_OFFSET,
    COULOMB_LOG_MIN,
    COULOMB_LOG_QUANTUM_TRANSITION_K,
    DEFAULT_COULOMB_LOG,
    E_ESU,
    KB_ERG_K,
    ME_G,
    SARAZIN88_PROTON_MFP_REF_KPC,
    SPITZER62_TEP_REF_MYR,
    SPITZER62_VISCOSITY_REF_CGS,
    coulomb_logarithm_spitzer,
    debye_length_cm,
    electron_ion_equilibration_myr,
    electron_plasma_frequency_hz,
    proton_mean_free_path_kpc,
    spitzer_dynamic_viscosity_cgs,
)


class bool_:  # noqa: N801 - intentionally mimics numpy.bool_ type name without numpy dependency
    """Minimal stand-in for numpy.bool_ to verify bool-like rejection."""


def test_debye_length_exact_formula_and_scaling() -> None:
    # Direct analytical formula check at T = 10^8 K, n_e = 10^-3 cm^-3 (canonical ICM).
    t0 = 1.0e8
    ne0 = 1.0e-3
    lam_d = debye_length_cm(t0, ne0)
    expected = math.sqrt(KB_ERG_K * t0 / (4.0 * math.pi * ne0 * E_ESU * E_ESU))
    assert lam_d == pytest.approx(expected, rel=1e-15)
    # Canonical prefactor ~ 6.901 cm * sqrt(T / n_e) -> ~ 2.182e6 cm for ICM.
    assert debye_length_cm(1.0, 1.0) == pytest.approx(6.901, rel=1e-3)
    assert lam_d == pytest.approx(2.1823e6, rel=1e-3)

    # Exact scaling: lambda_D proportional to T^(1/2) * n_e^(-1/2).
    assert debye_length_cm(4.0 * t0, ne0) == pytest.approx(2.0 * lam_d, rel=1e-15)
    assert debye_length_cm(t0, 4.0 * ne0) == pytest.approx(0.5 * lam_d, rel=1e-15)
    assert debye_length_cm(9.0 * t0, 4.0 * ne0) == pytest.approx(1.5 * lam_d, rel=1e-15)

    # Integer inputs accepted identically.
    assert debye_length_cm(10000, 1) == pytest.approx(debye_length_cm(1.0e4, 1.0), rel=1e-15)

    # Overflow safety for extreme finite T and tiny n_e (where T / n_e would overflow float64).
    lam_extreme = debye_length_cm(1.0e200, 1.0e-200)
    assert math.isfinite(lam_extreme)
    assert lam_extreme > 0.0


def test_electron_plasma_frequency_benchmark_and_scaling() -> None:
    # nu_p(1 cm^-3) = (1 / 2pi) * sqrt(4 pi e^2 / m_e) ~= 8978.663 Hz (~8979 Hz).
    nu_1 = electron_plasma_frequency_hz(1.0)
    expected = (1.0 / (2.0 * math.pi)) * math.sqrt(4.0 * math.pi * 1.0 * E_ESU * E_ESU / ME_G)
    assert nu_1 == pytest.approx(expected, rel=1e-15)
    assert nu_1 == pytest.approx(8979.0, rel=1e-4)

    # Exact sqrt(n_e) scaling.
    assert electron_plasma_frequency_hz(4.0) == pytest.approx(2.0 * nu_1, rel=1e-15)
    assert electron_plasma_frequency_hz(1.0e-4) == pytest.approx(1.0e-2 * nu_1, rel=1e-15)
    assert electron_plasma_frequency_hz(1.0e-3) == pytest.approx(
        nu_1 * math.sqrt(1.0e-3), rel=1e-15
    )

    # Integer input accepted identically.
    assert electron_plasma_frequency_hz(1) == pytest.approx(nu_1, rel=1e-15)


def test_coulomb_logarithm_spitzer_regimes_transition_and_clamping() -> None:
    # High-T ICM benchmark: T = 10^8 K, n_e = 10^-3 cm^-3 -> 37.8.
    assert coulomb_logarithm_spitzer(1.0e8, 1.0e-3) == pytest.approx(
        COULOMB_LOG_HIGH_T_OFFSET, rel=1e-15
    )

    # Low-T warm photoionized benchmark: T = 10^4 K, n_e = 1 cm^-3 -> 23.2.
    assert coulomb_logarithm_spitzer(1.0e4, 1.0) == pytest.approx(
        COULOMB_LOG_LOW_T_OFFSET, rel=1e-15
    )

    # Check high-T scaling: +ln(T/1e8) - 0.5*ln(n_e/1e-3).
    assert coulomb_logarithm_spitzer(math.e * 1.0e8, 1.0e-3) == pytest.approx(
        37.8 + 1.0, rel=1e-14
    )
    assert coulomb_logarithm_spitzer(1.0e8, (math.e * math.e) * 1.0e-3) == pytest.approx(
        37.8 - 1.0, rel=1e-14
    )

    # Check low-T scaling: +1.5*ln(T/1e4) - 0.5*ln(n_e).
    assert coulomb_logarithm_spitzer(math.e * 1.0e4, 1.0) == pytest.approx(
        23.2 + 1.5, rel=1e-14
    )
    assert coulomb_logarithm_spitzer(1.0e4, math.e * math.e) == pytest.approx(
        23.2 - 1.0, rel=1e-14
    )

    # Near-continuity at the quantum-diffraction transition T = 4.2e5 K (~0.067 offset).
    t_q = COULOMB_LOG_QUANTUM_TRANSITION_K
    below = coulomb_logarithm_spitzer(t_q, 1.0)
    above = coulomb_logarithm_spitzer(t_q * (1.0 + 1.0e-12), 1.0)
    assert abs(above - below) < 0.08
    assert below > 28.0
    assert above > 28.0

    # Strict monotonicity in T (increasing) and n_e (decreasing) across regimes.
    temps = (1.0e3, 1.0e4, 1.0e5, 4.2e5, 1.0e6, 1.0e7, 1.0e8)
    vals_t = [coulomb_logarithm_spitzer(t, 1.0e-3) for t in temps]
    for prev, curr in zip(vals_t, vals_t[1:]):
        assert curr > prev

    densities = (1.0e-5, 1.0e-3, 1.0e-1, 1.0, 1.0e2, 1.0e4)
    vals_ne = [coulomb_logarithm_spitzer(1.0e7, ne) for ne in densities]
    for prev, curr in zip(vals_ne, vals_ne[1:]):
        assert curr < prev

    # Positivity and >= 1.0 clamping at extreme cold / dense plasma conditions.
    assert coulomb_logarithm_spitzer(1.0, 1.0e30) == COULOMB_LOG_MIN
    assert coulomb_logarithm_spitzer(1.0e-6, 1.0e10) == COULOMB_LOG_MIN
    assert coulomb_logarithm_spitzer(1.0e6, 1.0e100) == COULOMB_LOG_MIN


def test_sarazin_icm_benchmarks_and_transport_scalings() -> None:
    # Canonical Sarazin (1988) ICM cluster benchmark: T = 10^8 K, n_e = 10^-3 cm^-3, ln Lambda = 40.
    t_icm = 1.0e8
    ne_icm = 1.0e-3

    mfp_icm = proton_mean_free_path_kpc(t_icm, ne_icm)
    tep_icm = electron_ion_equilibration_myr(t_icm, ne_icm)
    mu_icm = spitzer_dynamic_viscosity_cgs(t_icm)

    assert mfp_icm == pytest.approx(SARAZIN88_PROTON_MFP_REF_KPC, rel=1e-15)
    assert mfp_icm == pytest.approx(23.0, rel=1e-15)

    assert tep_icm == pytest.approx(SPITZER62_TEP_REF_MYR, rel=1e-15)
    assert tep_icm == pytest.approx(630.0, rel=1e-15)

    assert mu_icm == pytest.approx(SPITZER62_VISCOSITY_REF_CGS, rel=1e-15)
    assert mu_icm == pytest.approx(5500.0, rel=1e-15)

    # Proton mean free path scaling: T^2 * n_e^-1 * (40 / ln Lambda).
    assert proton_mean_free_path_kpc(2.0 * t_icm, ne_icm) == pytest.approx(4.0 * mfp_icm, rel=1e-15)
    assert proton_mean_free_path_kpc(t_icm, 2.0 * ne_icm) == pytest.approx(0.5 * mfp_icm, rel=1e-15)
    assert proton_mean_free_path_kpc(t_icm, ne_icm, coulomb_ln=20.0) == pytest.approx(
        2.0 * mfp_icm, rel=1e-15
    )

    # Electron-ion equilibration scaling: T_e^(3/2) * n_e^-1 * (40 / ln Lambda).
    assert electron_ion_equilibration_myr(4.0 * t_icm, ne_icm) == pytest.approx(
        8.0 * tep_icm, rel=1e-15
    )
    assert electron_ion_equilibration_myr(t_icm, 4.0 * ne_icm) == pytest.approx(
        0.25 * tep_icm, rel=1e-15
    )
    assert electron_ion_equilibration_myr(t_icm, ne_icm, coulomb_ln=80.0) == pytest.approx(
        0.5 * tep_icm, rel=1e-15
    )

    # Spitzer dynamic viscosity scaling: T^(5/2) * (40 / ln Lambda).
    assert spitzer_dynamic_viscosity_cgs(4.0 * t_icm) == pytest.approx(32.0 * mu_icm, rel=1e-15)
    assert spitzer_dynamic_viscosity_cgs(0.25 * t_icm) == pytest.approx(
        mu_icm / 32.0, rel=1e-15
    )
    assert spitzer_dynamic_viscosity_cgs(t_icm, coulomb_ln=20.0) == pytest.approx(
        2.0 * mu_icm, rel=1e-15
    )

    # Self-consistent pipeline using coulomb_logarithm_spitzer(T, n_e).
    ln_icm = coulomb_logarithm_spitzer(t_icm, ne_icm)
    assert proton_mean_free_path_kpc(t_icm, ne_icm, coulomb_ln=ln_icm) == pytest.approx(
        23.0 * (DEFAULT_COULOMB_LOG / 37.8), rel=1e-14
    )
    assert electron_ion_equilibration_myr(t_icm, ne_icm, coulomb_ln=ln_icm) == pytest.approx(
        630.0 * (DEFAULT_COULOMB_LOG / 37.8), rel=1e-14
    )
    assert spitzer_dynamic_viscosity_cgs(t_icm, coulomb_ln=ln_icm) == pytest.approx(
        5500.0 * (DEFAULT_COULOMB_LOG / 37.8), rel=1e-14
    )


@pytest.mark.parametrize(
    "bad_val",
    [
        True,
        False,
        bool_(),
        0.0,
        -1.0,
        -1.0e8,
        float("nan"),
        float("inf"),
        float("-inf"),
        "1e8",
        None,
    ],
)
def test_strict_domain_boolean_nonfinite_and_type_guards(bad_val: Any) -> None:
    with pytest.raises(ValueError, match="temp_k"):
        debye_length_cm(bad_val, 1.0e-3)
    with pytest.raises(ValueError, match="n_e_cm3"):
        debye_length_cm(1.0e8, bad_val)

    with pytest.raises(ValueError, match="n_e_cm3"):
        electron_plasma_frequency_hz(bad_val)

    with pytest.raises(ValueError, match="temp_k"):
        coulomb_logarithm_spitzer(bad_val, 1.0e-3)
    with pytest.raises(ValueError, match="n_e_cm3"):
        coulomb_logarithm_spitzer(1.0e8, bad_val)

    with pytest.raises(ValueError, match="temp_k"):
        proton_mean_free_path_kpc(bad_val, 1.0e-3)
    with pytest.raises(ValueError, match="n_e_cm3"):
        proton_mean_free_path_kpc(1.0e8, bad_val)
    with pytest.raises(ValueError, match="coulomb_ln"):
        proton_mean_free_path_kpc(1.0e8, 1.0e-3, coulomb_ln=bad_val)

    with pytest.raises(ValueError, match="temp_e_k"):
        electron_ion_equilibration_myr(bad_val, 1.0e-3)
    with pytest.raises(ValueError, match="n_e_cm3"):
        electron_ion_equilibration_myr(1.0e8, bad_val)
    with pytest.raises(ValueError, match="coulomb_ln"):
        electron_ion_equilibration_myr(1.0e8, 1.0e-3, coulomb_ln=bad_val)

    with pytest.raises(ValueError, match="temp_k"):
        spitzer_dynamic_viscosity_cgs(bad_val)
    with pytest.raises(ValueError, match="coulomb_ln"):
        spitzer_dynamic_viscosity_cgs(1.0e8, coulomb_ln=bad_val)
