"""Unit tests for cgs_client.molecular_ism (molecular ISM & Kennicutt-Schmidt)."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import molecular_ism
from cgs_client.molecular_ism import (
    ALPHA_CO_MW_DEFAULT,
    G_PC_KMS2_MSUN,
    KENNICUTT_SCHMIDT_A_DEFAULT,
    KENNICUTT_SCHMIDT_N_DEFAULT,
    SOLOMON_VANDEN_BOUT_COEFF,
    X_CO_MW_DEFAULT,
    YR_PER_GYR,
    co_luminosity_prime_k_kms_pc2,
    gas_depletion_time_gyr,
    h2_column_from_co_cm2,
    kennicutt_schmidt_sigma_sfr,
    molecular_gas_mass_msun,
    virial_parameter_alpha_vir,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in molecular_ism.__all__:
        assert hasattr(molecular_ism, name)


# ---------------------------------------------------------------------------
# Solomon & Vanden Bout (2005) CO line luminosity L'_CO
# ---------------------------------------------------------------------------


def test_co_luminosity_prime_unit_and_nulls() -> None:
    # Unit reference at z = 0: S*dv=1, nu_obs=1, D_L=1 -> 3.25e7 K km/s pc^2
    l_unit = co_luminosity_prime_k_kms_pc2(1.0, 1.0, 1.0)
    assert l_unit == pytest.approx(SOLOMON_VANDEN_BOUT_COEFF, rel=1e-15)
    assert l_unit == pytest.approx(3.25e7, rel=1e-15)

    # Zero flux or zero luminosity distance -> zero luminosity
    assert co_luminosity_prime_k_kms_pc2(0.0, 115.271, 100.0, redshift=0.1) == 0.0
    assert co_luminosity_prime_k_kms_pc2(5.0, 115.271, 0.0, redshift=0.1) == 0.0


def test_co_luminosity_prime_scaling_laws() -> None:
    # Base galaxy: S*dv = 2.0 Jy km/s, nu_obs = 100 GHz, D_L = 500 Mpc, z = 0
    l_base = co_luminosity_prime_k_kms_pc2(2.0, 100.0, 500.0, redshift=0.0)
    expected_base = 3.25e7 * 2.0 * (500.0**2) / (100.0**2)
    assert l_base == pytest.approx(expected_base, rel=1e-14)

    # Linear in S_CO * dv
    assert co_luminosity_prime_k_kms_pc2(6.0, 100.0, 500.0, redshift=0.0) == pytest.approx(
        3.0 * l_base, rel=1e-14
    )
    # Inverse-square in nu_obs
    assert co_luminosity_prime_k_kms_pc2(2.0, 200.0, 500.0, redshift=0.0) == pytest.approx(
        l_base / 4.0, rel=1e-14
    )
    # Quadratic in D_L
    assert co_luminosity_prime_k_kms_pc2(2.0, 100.0, 1000.0, redshift=0.0) == pytest.approx(
        4.0 * l_base, rel=1e-14
    )
    # Inverse-cubic in (1 + z)
    assert co_luminosity_prime_k_kms_pc2(2.0, 100.0, 500.0, redshift=1.0) == pytest.approx(
        l_base / 8.0, rel=1e-14
    )
    assert co_luminosity_prime_k_kms_pc2(2.0, 100.0, 500.0, redshift=2.0) == pytest.approx(
        l_base / 27.0, rel=1e-14
    )


def test_co_luminosity_prime_high_z_co_benchmark() -> None:
    # Realistic z = 2.0 CO(3-2) source: nu_rest = 345.796 GHz -> nu_obs = 115.265 GHz,
    # D_L = 15800 Mpc, S_CO * dv = 1.5 Jy km/s
    nu_obs = 345.796 / 3.0
    l_prime = co_luminosity_prime_k_kms_pc2(1.5, nu_obs, 15_800.0, redshift=2.0)
    expected = 3.25e7 * 1.5 * (15_800.0**2) / ((nu_obs**2) * (3.0**3))
    assert l_prime == pytest.approx(expected, rel=1e-14)
    assert l_prime > 1.0e10


# ---------------------------------------------------------------------------
# Bolatto, Wolfire & Leroy (2013) M_mol and N(H2)
# ---------------------------------------------------------------------------


def test_molecular_gas_mass_bolatto13_scaling() -> None:
    assert ALPHA_CO_MW_DEFAULT == 4.3
    assert molecular_gas_mass_msun(0.0) == 0.0

    # Default Milky Way alpha_CO = 4.3
    m_unit = molecular_gas_mass_msun(1.0)
    assert m_unit == pytest.approx(4.3, rel=1e-15)

    m_gal = molecular_gas_mass_msun(1.0e9)
    assert m_gal == pytest.approx(4.3e9, rel=1e-15)
    assert molecular_gas_mass_msun(3.5e9) == pytest.approx(3.5 * m_gal, rel=1e-14)

    # ULIRG / starburst conversion factor alpha_CO = 0.8
    m_ulirg = molecular_gas_mass_msun(1.0e10, alpha_co=0.8)
    assert m_ulirg == pytest.approx(8.0e9, rel=1e-15)


def test_h2_column_from_co_bolatto13_scaling() -> None:
    assert X_CO_MW_DEFAULT == 2.0e20
    assert h2_column_from_co_cm2(0.0) == 0.0

    n_unit = h2_column_from_co_cm2(1.0)
    assert n_unit == pytest.approx(2.0e20, rel=1e-15)

    n_cloud = h2_column_from_co_cm2(25.0)
    assert n_cloud == pytest.approx(5.0e21, rel=1e-15)
    assert h2_column_from_co_cm2(50.0) == pytest.approx(2.0 * n_cloud, rel=1e-15)

    # Custom metal-poor X_CO
    assert h2_column_from_co_cm2(10.0, x_co=4.0e20) == pytest.approx(4.0e21, rel=1e-15)


# ---------------------------------------------------------------------------
# Kennicutt-Schmidt (1998) star-formation scaling law
# ---------------------------------------------------------------------------


def test_kennicutt_schmidt_scaling_and_benchmarks() -> None:
    assert KENNICUTT_SCHMIDT_A_DEFAULT == 2.5e-4
    assert KENNICUTT_SCHMIDT_N_DEFAULT == 1.4

    assert kennicutt_schmidt_sigma_sfr(0.0) == 0.0
    assert kennicutt_schmidt_sigma_sfr(1.0) == pytest.approx(2.5e-4, rel=1e-15)

    # Power-law scaling: increasing Sigma_gas by 10x increases Sigma_SFR by 10^1.4
    s_10 = kennicutt_schmidt_sigma_sfr(10.0)
    s_100 = kennicutt_schmidt_sigma_sfr(100.0)
    assert s_10 == pytest.approx(2.5e-4 * math.pow(10.0, 1.4), rel=1e-14)
    assert s_100 / s_10 == pytest.approx(math.pow(10.0, 1.4), rel=1e-14)

    # Custom normalization and slope (e.g., linear molecular KS law N=1)
    assert kennicutt_schmidt_sigma_sfr(50.0, a_ks=5.0e-4, n_ks=1.0) == pytest.approx(
        2.5e-2, rel=1e-14
    )


# ---------------------------------------------------------------------------
# Gas depletion time t_dep
# ---------------------------------------------------------------------------


def test_gas_depletion_time_gyr_benchmarks_and_scaling() -> None:
    assert YR_PER_GYR == 1.0e9

    # Exact canonical benchmark: 10^9 M_sun / (1 M_sun/yr) = 1.0 Gyr
    assert gas_depletion_time_gyr(1.0e9, 1.0) == pytest.approx(1.0, rel=1e-15)

    # Zero gas mass -> zero depletion time
    assert gas_depletion_time_gyr(0.0, 2.5) == 0.0

    # Linear in M_gas, inverse in SFR
    t_mw = gas_depletion_time_gyr(4.0e9, 2.0)
    assert t_mw == pytest.approx(2.0, rel=1e-15)
    assert gas_depletion_time_gyr(8.0e9, 2.0) == pytest.approx(2.0 * t_mw, rel=1e-15)
    assert gas_depletion_time_gyr(4.0e9, 4.0) == pytest.approx(0.5 * t_mw, rel=1e-15)

    # Starburst regime (~0.1 Gyr)
    assert gas_depletion_time_gyr(5.0e9, 50.0) == pytest.approx(0.1, rel=1e-15)


# ---------------------------------------------------------------------------
# Bertoldi & McKee (1992) GMC virial parameter alpha_vir
# ---------------------------------------------------------------------------


def test_virial_parameter_alpha_vir_scaling_and_equilibrium() -> None:
    # Exact virial equilibrium (alpha_vir == 1.0) when M = 5 * sigma_v^2 * R / G
    sigma_v = 3.0  # km/s
    radius = 15.0  # pc
    m_vir = (5.0 * sigma_v * sigma_v * radius) / G_PC_KMS2_MSUN
    alpha_eq = virial_parameter_alpha_vir(sigma_v, radius, m_vir)
    assert alpha_eq == pytest.approx(1.0, rel=1e-15)

    # Zero velocity dispersion -> alpha_vir == 0
    assert virial_parameter_alpha_vir(0.0, radius, m_vir) == 0.0

    # Quadratic in sigma_v
    assert virial_parameter_alpha_vir(2.0 * sigma_v, radius, m_vir) == pytest.approx(
        4.0, rel=1e-14
    )
    # Linear in R
    assert virial_parameter_alpha_vir(sigma_v, 2.0 * radius, m_vir) == pytest.approx(
        2.0, rel=1e-14
    )
    # Inverse in M
    assert virial_parameter_alpha_vir(sigma_v, radius, 2.0 * m_vir) == pytest.approx(
        0.5, rel=1e-14
    )

    # Bound threshold check: doubling kinetic energy relative to virial gives alpha_vir = 2
    assert virial_parameter_alpha_vir(
        sigma_v * math.sqrt(2.0), radius, m_vir
    ) == pytest.approx(2.0, rel=1e-14)


# ---------------------------------------------------------------------------
# Input validation: booleans, non-finite values, wrong types, sign/domain guards
# ---------------------------------------------------------------------------


_BAD_SCALARS: list[Any] = [
    True,
    False,
    _FakeNumpyBool(1),
    _FakeNumpyBool(0),
    float("nan"),
    float("inf"),
    float("-inf"),
    "10.0",
    None,
]


@pytest.mark.parametrize("bad", _BAD_SCALARS)
def test_bad_scalars_rejected_everywhere(bad: Any) -> None:
    with pytest.raises(ValueError):
        co_luminosity_prime_k_kms_pc2(bad, 115.0, 100.0)
    with pytest.raises(ValueError):
        co_luminosity_prime_k_kms_pc2(1.0, bad, 100.0)
    with pytest.raises(ValueError):
        co_luminosity_prime_k_kms_pc2(1.0, 115.0, bad)
    with pytest.raises(ValueError):
        co_luminosity_prime_k_kms_pc2(1.0, 115.0, 100.0, redshift=bad)

    with pytest.raises(ValueError):
        molecular_gas_mass_msun(bad)
    with pytest.raises(ValueError):
        molecular_gas_mass_msun(1.0e9, alpha_co=bad)

    with pytest.raises(ValueError):
        h2_column_from_co_cm2(bad)
    with pytest.raises(ValueError):
        h2_column_from_co_cm2(10.0, x_co=bad)

    with pytest.raises(ValueError):
        kennicutt_schmidt_sigma_sfr(bad)
    with pytest.raises(ValueError):
        kennicutt_schmidt_sigma_sfr(10.0, a_ks=bad)
    with pytest.raises(ValueError):
        kennicutt_schmidt_sigma_sfr(10.0, n_ks=bad)

    with pytest.raises(ValueError):
        gas_depletion_time_gyr(bad, 1.0)
    with pytest.raises(ValueError):
        gas_depletion_time_gyr(1.0e9, bad)

    with pytest.raises(ValueError):
        virial_parameter_alpha_vir(bad, 10.0, 1.0e5)
    with pytest.raises(ValueError):
        virial_parameter_alpha_vir(2.0, bad, 1.0e5)
    with pytest.raises(ValueError):
        virial_parameter_alpha_vir(2.0, 10.0, bad)


def test_domain_and_sign_guards() -> None:
    # co_luminosity_prime_k_kms_pc2
    with pytest.raises(ValueError, match="s_co_dv_jy_kms"):
        co_luminosity_prime_k_kms_pc2(-0.1, 115.0, 100.0)
    with pytest.raises(ValueError, match="nu_obs_ghz"):
        co_luminosity_prime_k_kms_pc2(1.0, 0.0, 100.0)
    with pytest.raises(ValueError, match="nu_obs_ghz"):
        co_luminosity_prime_k_kms_pc2(1.0, -115.0, 100.0)
    with pytest.raises(ValueError, match="luminosity_distance_mpc"):
        co_luminosity_prime_k_kms_pc2(1.0, 115.0, -1.0)
    with pytest.raises(ValueError, match="redshift"):
        co_luminosity_prime_k_kms_pc2(1.0, 115.0, 100.0, redshift=-0.01)

    # molecular_gas_mass_msun
    with pytest.raises(ValueError, match="l_prime_co"):
        molecular_gas_mass_msun(-1.0)
    with pytest.raises(ValueError, match="alpha_co"):
        molecular_gas_mass_msun(1.0e8, alpha_co=0.0)
    with pytest.raises(ValueError, match="alpha_co"):
        molecular_gas_mass_msun(1.0e8, alpha_co=-4.3)

    # h2_column_from_co_cm2
    with pytest.raises(ValueError, match="i_co_k_kms"):
        h2_column_from_co_cm2(-1.0)
    with pytest.raises(ValueError, match="x_co"):
        h2_column_from_co_cm2(10.0, x_co=0.0)
    with pytest.raises(ValueError, match="x_co"):
        h2_column_from_co_cm2(10.0, x_co=-2.0e20)

    # kennicutt_schmidt_sigma_sfr
    with pytest.raises(ValueError, match="sigma_gas_msun_pc2"):
        kennicutt_schmidt_sigma_sfr(-1.0)
    with pytest.raises(ValueError, match="a_ks"):
        kennicutt_schmidt_sigma_sfr(10.0, a_ks=0.0)
    with pytest.raises(ValueError, match="a_ks"):
        kennicutt_schmidt_sigma_sfr(10.0, a_ks=-1.0e-4)
    with pytest.raises(ValueError, match="n_ks"):
        kennicutt_schmidt_sigma_sfr(10.0, n_ks=0.0)
    with pytest.raises(ValueError, match="n_ks"):
        kennicutt_schmidt_sigma_sfr(10.0, n_ks=-1.4)

    # gas_depletion_time_gyr
    with pytest.raises(ValueError, match="m_gas_msun"):
        gas_depletion_time_gyr(-1.0e8, 1.0)
    with pytest.raises(ValueError, match="sfr_msun_yr"):
        gas_depletion_time_gyr(1.0e9, 0.0)
    with pytest.raises(ValueError, match="sfr_msun_yr"):
        gas_depletion_time_gyr(1.0e9, -1.0)

    # virial_parameter_alpha_vir
    with pytest.raises(ValueError, match="sigma_v_kms"):
        virial_parameter_alpha_vir(-1.0, 10.0, 1.0e5)
    with pytest.raises(ValueError, match="radius_pc"):
        virial_parameter_alpha_vir(2.0, 0.0, 1.0e5)
    with pytest.raises(ValueError, match="radius_pc"):
        virial_parameter_alpha_vir(2.0, -10.0, 1.0e5)
    with pytest.raises(ValueError, match="mass_msun"):
        virial_parameter_alpha_vir(2.0, 10.0, 0.0)
    with pytest.raises(ValueError, match="mass_msun"):
        virial_parameter_alpha_vir(2.0, 10.0, -1.0e5)
