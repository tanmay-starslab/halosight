"""Unit tests for cgs_client.radio_21cm (21 cm H I and EoR radio diagnostics)."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import radio_21cm
from cgs_client.radio_21cm import (
    EOR_DELTA_TB_PREFACTOR_MK,
    HI_21CM_COLUMN_COEFF_CM2_PER_K_KMS,
    HI_21CM_MASS_COEFF_MSUN,
    HI_21CM_REST_FREQ_MHZ,
    T_CMB_K_DEFAULT,
    eor_21cm_delta_tb_mk,
    hi_21cm_obs_frequency_mhz,
    hi_column_from_21cm_tb_cm2,
    hi_mass_from_21cm_flux_msun,
    rayleigh_jeans_tb_to_flux_jy,
    redshift_from_21cm_frequency_mhz,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in radio_21cm.__all__:
        assert hasattr(radio_21cm, name)


# ---------------------------------------------------------------------------
# 21 cm frequency <-> redshift round-trips
# ---------------------------------------------------------------------------


def test_hi_21cm_rest_frequency_exact() -> None:
    assert HI_21CM_REST_FREQ_MHZ == 1420.405751768
    assert hi_21cm_obs_frequency_mhz(0.0) == pytest.approx(1420.405751768, rel=1e-15)
    assert redshift_from_21cm_frequency_mhz(1420.405751768) == pytest.approx(0.0, abs=1e-15)


@pytest.mark.parametrize("z", [-0.001, 0.0, 0.1, 0.5, 1.0, 6.0, 9.0, 15.0, 20.0])
def test_hi_21cm_frequency_redshift_round_trip(z: float) -> None:
    nu_obs = hi_21cm_obs_frequency_mhz(z)
    assert nu_obs == pytest.approx(1420.405751768 / (1.0 + z), rel=1e-14)
    z_rec = redshift_from_21cm_frequency_mhz(nu_obs)
    assert z_rec == pytest.approx(z, rel=1e-14, abs=1e-14)


def test_hi_21cm_frequency_eor_benchmarks() -> None:
    # At z = 9, 1 + z = 10 -> exact 142.0405751768 MHz
    assert hi_21cm_obs_frequency_mhz(9.0) == pytest.approx(142.0405751768, rel=1e-15)
    assert redshift_from_21cm_frequency_mhz(142.0405751768) == pytest.approx(9.0, rel=1e-14)


# ---------------------------------------------------------------------------
# Optically thin H I column density (Dickey & Lockman 1990 / Draine 2011)
# ---------------------------------------------------------------------------


def test_hi_column_from_21cm_tb_linear_scaling() -> None:
    assert hi_column_from_21cm_tb_cm2(0.0) == 0.0
    n_unit = hi_column_from_21cm_tb_cm2(1.0)
    assert n_unit == pytest.approx(HI_21CM_COLUMN_COEFF_CM2_PER_K_KMS, rel=1e-15)
    assert n_unit == pytest.approx(1.82243e18, rel=1e-15)

    n_100 = hi_column_from_21cm_tb_cm2(100.0)
    assert n_100 == pytest.approx(100.0 * n_unit, rel=1e-15)
    assert hi_column_from_21cm_tb_cm2(55.0) == pytest.approx(55.0 * n_unit, rel=1e-15)


# ---------------------------------------------------------------------------
# Extragalactic H I mass (Meyer et al. 2017)
# ---------------------------------------------------------------------------


def test_hi_mass_from_21cm_flux_scaling_and_redshift() -> None:
    # Unit reference at z = 0
    m_unit = hi_mass_from_21cm_flux_msun(1.0, 1.0)
    assert m_unit == pytest.approx(HI_21CM_MASS_COEFF_MSUN, rel=1e-15)
    assert m_unit == pytest.approx(2.356e5, rel=1e-15)

    # Zero flux or zero distance -> zero mass
    assert hi_mass_from_21cm_flux_msun(0.0, 50.0, redshift=0.02) == 0.0
    assert hi_mass_from_21cm_flux_msun(5.0, 0.0, redshift=0.02) == 0.0

    # Quadratic scaling in D_L, linear in S_int, inverse in (1 + z)
    m_base = hi_mass_from_21cm_flux_msun(2.5, 100.0, redshift=0.0)
    assert hi_mass_from_21cm_flux_msun(5.0, 100.0, redshift=0.0) == pytest.approx(
        2.0 * m_base, rel=1e-14
    )
    assert hi_mass_from_21cm_flux_msun(2.5, 200.0, redshift=0.0) == pytest.approx(
        4.0 * m_base, rel=1e-14
    )
    assert hi_mass_from_21cm_flux_msun(2.5, 100.0, redshift=1.0) == pytest.approx(
        0.5 * m_base, rel=1e-14
    )
    assert hi_mass_from_21cm_flux_msun(2.5, 100.0, redshift=0.25) == pytest.approx(
        m_base / 1.25, rel=1e-14
    )


# ---------------------------------------------------------------------------
# EoR differential 21 cm brightness temperature (Furlanetto, Oh & Briggs 2006)
# ---------------------------------------------------------------------------


def test_eor_21cm_delta_tb_saturation_at_z9() -> None:
    # Planck 2018 defaults: z=9, x_HI=1, delta_b=0, T_S >> T_CMB -> ~27 mK
    dtb_planck = eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, 1.0e9)
    assert dtb_planck == pytest.approx(27.01, rel=1e-3)

    # Fiducial Furlanetto+06 cosmology (omega_b_h2=0.023, omega_m_h2=0.15):
    # saturates to exactly 27.0 mK as T_S -> infinity
    dtb_fob = eor_21cm_delta_tb_mk(
        9.0,
        1.0,
        0.0,
        1.0e12,
        omega_b_h2=0.023,
        omega_m_h2=0.15,
    )
    assert dtb_fob == pytest.approx(EOR_DELTA_TB_PREFACTOR_MK, rel=1e-8)


def test_eor_21cm_delta_tb_emission_absorption_and_nulls() -> None:
    z = 10.0
    t_cmb_z = T_CMB_K_DEFAULT * (1.0 + z)

    # Null when T_S == T_CMB(z)
    assert eor_21cm_delta_tb_mk(z, 1.0, 0.0, t_cmb_z) == pytest.approx(0.0, abs=1e-14)

    # Null when x_HI == 0 (fully ionized)
    assert eor_21cm_delta_tb_mk(z, 0.0, 0.5, 500.0) == 0.0

    # Null when delta_b == -1 (empty void)
    assert eor_21cm_delta_tb_mk(z, 1.0, -1.0, 500.0) == 0.0

    # Emission when T_S > T_CMB(z)
    dtb_em = eor_21cm_delta_tb_mk(z, 0.8, 0.2, 2.0 * t_cmb_z)
    assert dtb_em > 0.0

    # Absorption when T_S < T_CMB(z)
    dtb_abs = eor_21cm_delta_tb_mk(z, 0.8, 0.2, 0.5 * t_cmb_z)
    assert dtb_abs < 0.0
    # Spin contrast: (1 - 1/0.5) = -1 vs (1 - 1/2) = +0.5 -> ratio is -2
    assert dtb_abs == pytest.approx(-2.0 * dtb_em, rel=1e-14)


def test_eor_21cm_delta_tb_parameter_scalings() -> None:
    base = eor_21cm_delta_tb_mk(
        9.0,
        0.5,
        0.0,
        1.0e6,
        omega_b_h2=0.023,
        omega_m_h2=0.15,
        h=0.70,
    )
    # Linear in x_HI
    assert eor_21cm_delta_tb_mk(
        9.0, 1.0, 0.0, 1.0e6, omega_b_h2=0.023, omega_m_h2=0.15, h=0.70
    ) == pytest.approx(2.0 * base, rel=1e-14)
    # Linear in (1 + delta_b)
    assert eor_21cm_delta_tb_mk(
        9.0, 0.5, 1.0, 1.0e6, omega_b_h2=0.023, omega_m_h2=0.15, h=0.70
    ) == pytest.approx(2.0 * base, rel=1e-14)
    # Linear in omega_b_h2
    assert eor_21cm_delta_tb_mk(
        9.0, 0.5, 0.0, 1.0e6, omega_b_h2=0.046, omega_m_h2=0.15, h=0.70
    ) == pytest.approx(2.0 * base, rel=1e-14)
    # Inverse sqrt in omega_m_h2
    assert eor_21cm_delta_tb_mk(
        9.0, 0.5, 0.0, 1.0e6, omega_b_h2=0.023, omega_m_h2=0.60, h=0.70
    ) == pytest.approx(0.5 * base, rel=1e-14)


# ---------------------------------------------------------------------------
# Rayleigh-Jeans brightness temperature to flux density
# ---------------------------------------------------------------------------


def test_rayleigh_jeans_tb_to_flux_textbook_and_scaling() -> None:
    # Textbook relation: T_b [K] = 1.2222e6 * S [Jy] / (nu_GHz^2 * theta_arcsec^2)
    s_ref = rayleigh_jeans_tb_to_flux_jy(1.2222e6, 1.0, 1.0)
    assert s_ref == pytest.approx(1.0, rel=1e-4)

    # Zero and negative (absorption) brightness temperature
    assert rayleigh_jeans_tb_to_flux_jy(0.0, 1.42, 10.0) == 0.0
    s_pos = rayleigh_jeans_tb_to_flux_jy(100.0, 1.42, 10.0)
    s_neg = rayleigh_jeans_tb_to_flux_jy(-100.0, 1.42, 10.0)
    assert s_pos > 0.0
    assert s_neg == pytest.approx(-s_pos, rel=1e-15)

    # Scaling: S_nu proportional to T_b * nu^2 * theta^2
    assert rayleigh_jeans_tb_to_flux_jy(200.0, 1.42, 10.0) == pytest.approx(
        2.0 * s_pos, rel=1e-14
    )
    assert rayleigh_jeans_tb_to_flux_jy(100.0, 2.84, 10.0) == pytest.approx(
        4.0 * s_pos, rel=1e-14
    )
    assert rayleigh_jeans_tb_to_flux_jy(100.0, 1.42, 20.0) == pytest.approx(
        4.0 * s_pos, rel=1e-14
    )


# ---------------------------------------------------------------------------
# Strict boolean, non-finite, type, and domain validation guards
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_val",
    [True, False, _FakeNumpyBool(1), float("nan"), float("inf"), float("-inf"), "1.0", None],
)
def test_boolean_non_finite_and_type_guards(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        hi_21cm_obs_frequency_mhz(bad_val)
    with pytest.raises(ValueError):
        redshift_from_21cm_frequency_mhz(bad_val)
    with pytest.raises(ValueError):
        hi_column_from_21cm_tb_cm2(bad_val)
    with pytest.raises(ValueError):
        hi_mass_from_21cm_flux_msun(bad_val, 10.0)
    with pytest.raises(ValueError):
        hi_mass_from_21cm_flux_msun(1.0, bad_val)
    with pytest.raises(ValueError):
        hi_mass_from_21cm_flux_msun(1.0, 10.0, redshift=bad_val)
    with pytest.raises(ValueError):
        eor_21cm_delta_tb_mk(bad_val, 1.0, 0.0, 100.0)
    with pytest.raises(ValueError):
        eor_21cm_delta_tb_mk(9.0, bad_val, 0.0, 100.0)
    with pytest.raises(ValueError):
        eor_21cm_delta_tb_mk(9.0, 1.0, bad_val, 100.0)
    with pytest.raises(ValueError):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, bad_val)
    with pytest.raises(ValueError):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, 100.0, omega_b_h2=bad_val)
    with pytest.raises(ValueError):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, 100.0, omega_m_h2=bad_val)
    with pytest.raises(ValueError):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, 100.0, h=bad_val)
    with pytest.raises(ValueError):
        rayleigh_jeans_tb_to_flux_jy(bad_val, 1.4, 10.0)
    with pytest.raises(ValueError):
        rayleigh_jeans_tb_to_flux_jy(100.0, bad_val, 10.0)
    with pytest.raises(ValueError):
        rayleigh_jeans_tb_to_flux_jy(100.0, 1.4, bad_val)


def test_domain_guards() -> None:
    # Frequency <-> redshift
    with pytest.raises(ValueError, match="redshift"):
        hi_21cm_obs_frequency_mhz(-1.0)
    with pytest.raises(ValueError, match="redshift"):
        hi_21cm_obs_frequency_mhz(-2.5)
    with pytest.raises(ValueError, match="freq_mhz"):
        redshift_from_21cm_frequency_mhz(0.0)
    with pytest.raises(ValueError, match="freq_mhz"):
        redshift_from_21cm_frequency_mhz(-100.0)

    # Column density
    with pytest.raises(ValueError, match="integrated_tb_k_kms"):
        hi_column_from_21cm_tb_cm2(-0.1)

    # H I mass
    with pytest.raises(ValueError, match="s_int_jy_kms"):
        hi_mass_from_21cm_flux_msun(-1.0, 10.0)
    with pytest.raises(ValueError, match="luminosity_distance_mpc"):
        hi_mass_from_21cm_flux_msun(1.0, -10.0)
    with pytest.raises(ValueError, match="redshift"):
        hi_mass_from_21cm_flux_msun(1.0, 10.0, redshift=-0.01)

    # EoR delta T_b
    with pytest.raises(ValueError, match="redshift"):
        eor_21cm_delta_tb_mk(-0.1, 1.0, 0.0, 100.0)
    with pytest.raises(ValueError, match="x_hi"):
        eor_21cm_delta_tb_mk(9.0, -0.01, 0.0, 100.0)
    with pytest.raises(ValueError, match="x_hi"):
        eor_21cm_delta_tb_mk(9.0, 1.01, 0.0, 100.0)
    with pytest.raises(ValueError, match="delta_b"):
        eor_21cm_delta_tb_mk(9.0, 1.0, -1.01, 100.0)
    with pytest.raises(ValueError, match="t_spin_k"):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, 0.0)
    with pytest.raises(ValueError, match="t_spin_k"):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, -5.0)
    with pytest.raises(ValueError, match="omega_b_h2"):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, 100.0, omega_b_h2=0.0)
    with pytest.raises(ValueError, match="omega_m_h2"):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, 100.0, omega_m_h2=-0.1)
    with pytest.raises(ValueError, match="h"):
        eor_21cm_delta_tb_mk(9.0, 1.0, 0.0, 100.0, h=0.0)

    # Rayleigh-Jeans
    with pytest.raises(ValueError, match="freq_ghz"):
        rayleigh_jeans_tb_to_flux_jy(100.0, 0.0, 10.0)
    with pytest.raises(ValueError, match="freq_ghz"):
        rayleigh_jeans_tb_to_flux_jy(100.0, -1.4, 10.0)
    with pytest.raises(ValueError, match="beam_fwhm_arcsec"):
        rayleigh_jeans_tb_to_flux_jy(100.0, 1.4, 0.0)
    with pytest.raises(ValueError, match="beam_fwhm_arcsec"):
        rayleigh_jeans_tb_to_flux_jy(100.0, 1.4, -5.0)


def test_outputs_always_finite_floats() -> None:
    vals = [
        hi_21cm_obs_frequency_mhz(6.0),
        redshift_from_21cm_frequency_mhz(200.0),
        hi_column_from_21cm_tb_cm2(12.5),
        hi_mass_from_21cm_flux_msun(3.2, 45.0, redshift=0.01),
        eor_21cm_delta_tb_mk(8.5, 0.6, 0.1, 150.0),
        rayleigh_jeans_tb_to_flux_jy(50.0, 1.42, 15.0),
    ]
    for v in vals:
        assert isinstance(v, float)
        assert math.isfinite(v)
