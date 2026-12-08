"""Unit tests for cgs_client.pdr_chemistry (PDR & H2 self-shielding astrochemistry)."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import pdr_chemistry
from cgs_client.pdr_chemistry import (
    BAKES_TIELENS94_ALPHA_HIGH,
    BAKES_TIELENS94_ALPHA_LOW,
    DRAINE_BERTOLDI96_NH2_REF_CM2,
    DRAINE_TO_HABING_RATIO,
    HABING_FUV_FLUX_CGS,
    bakes_tielens94_pe_efficiency,
    draine_bertoldi96_h2_self_shielding,
    draine_chi_from_habing_g0,
    habing_g0_from_draine_chi,
    habing_g0_from_fuv_flux_cgs,
    two_level_critical_density_cm3,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in pdr_chemistry.__all__:
        assert hasattr(pdr_chemistry, name)


# ---------------------------------------------------------------------------
# Habing (1968) G0 & Draine (1978) chi FUV radiation field conversions
# ---------------------------------------------------------------------------


def test_habing_g0_from_fuv_flux_cgs_benchmarks() -> None:
    assert HABING_FUV_FLUX_CGS == 1.6e-3
    assert habing_g0_from_fuv_flux_cgs(0.0) == 0.0
    assert habing_g0_from_fuv_flux_cgs(1.6e-3) == pytest.approx(1.0, rel=1e-15)
    assert habing_g0_from_fuv_flux_cgs(1.6) == pytest.approx(1.0e3, rel=1e-15)
    # Linearity
    g0_base = habing_g0_from_fuv_flux_cgs(4.8e-3)
    assert g0_base == pytest.approx(3.0, rel=1e-15)
    assert habing_g0_from_fuv_flux_cgs(4.8e-2) == pytest.approx(10.0 * g0_base, rel=1e-15)


def test_draine_chi_and_habing_g0_exact_roundtrip() -> None:
    assert DRAINE_TO_HABING_RATIO == 1.71
    assert draine_chi_from_habing_g0(0.0) == 0.0
    assert habing_g0_from_draine_chi(0.0) == 0.0

    # Canonical solar-neighborhood equivalence: G0 = 1.71 <-> chi = 1.0
    assert draine_chi_from_habing_g0(1.71) == pytest.approx(1.0, rel=1e-15)
    assert habing_g0_from_draine_chi(1.0) == pytest.approx(1.71, rel=1e-15)

    for g0 in (0.0, 1.0e-3, 1.0, 1.71, 42.5, 1.0e5):
        chi = draine_chi_from_habing_g0(g0)
        assert habing_g0_from_draine_chi(chi) == pytest.approx(g0, rel=1e-15, abs=0.0)

    for chi in (0.0, 1.0e-4, 1.0, 10.0, 3.14159, 1.0e6):
        g0 = habing_g0_from_draine_chi(chi)
        assert draine_chi_from_habing_g0(g0) == pytest.approx(chi, rel=1e-15, abs=0.0)


# ---------------------------------------------------------------------------
# Draine & Bertoldi (1996, Eq. 37) H2 Lyman-Werner self-shielding
# ---------------------------------------------------------------------------


def test_draine_bertoldi96_unshielded_exact_one() -> None:
    assert DRAINE_BERTOLDI96_NH2_REF_CM2 == 5.0e14
    assert draine_bertoldi96_h2_self_shielding(0.0) == 1.0
    assert draine_bertoldi96_h2_self_shielding(0.0, b_doppler_kms=1.0) == 1.0
    assert draine_bertoldi96_h2_self_shielding(0.0, b_doppler_kms=10.0) == 1.0


def test_draine_bertoldi96_monotonic_drop_and_bounds() -> None:
    # Monotonic drop from N_H2 = 0 through [1e13, 1e22] cm^-2
    columns = [0.0] + [10.0**exp for exp in range(13, 23)]
    values = [draine_bertoldi96_h2_self_shielding(n_h2) for n_h2 in columns]

    assert values[0] == 1.0
    for f_shield in values:
        assert 0.0 < f_shield <= 1.0
    for earlier, later in zip(values, values[1:]):
        assert earlier > later

    # At N_H2 = 1e13 cm^-2 (optically thin), still nearly unshielded
    assert values[1] > 0.98
    # At N_H2 = 1e22 cm^-2 (deep molecular cloud), strongly shielded (~1.75e-7 in damping wings)
    assert values[-1] < 1.0e-6


def test_draine_bertoldi96_analytic_reference_and_doppler_scaling() -> None:
    # Exact Eq. 37 check at x = 1 (N_H2 = 5e14 cm^-2), b = 3.0 km/s
    n_ref = 5.0e14
    b5 = 3.0
    x = 1.0
    expected = 0.965 / ((1.0 + x / b5) ** 2) + (0.035 / math.sqrt(2.0)) * math.exp(
        -8.5e-4 * math.sqrt(2.0)
    )
    assert draine_bertoldi96_h2_self_shielding(n_ref, b_doppler_kms=b5) == pytest.approx(
        expected, rel=1e-15
    )

    # Larger Doppler b broadens Lyman-Werner lines, reducing self-shielding
    # (larger f_shield) at fixed column density N_H2 = 1e16 cm^-2
    f_narrow = draine_bertoldi96_h2_self_shielding(1.0e16, b_doppler_kms=1.0)
    f_mid = draine_bertoldi96_h2_self_shielding(1.0e16, b_doppler_kms=3.0)
    f_broad = draine_bertoldi96_h2_self_shielding(1.0e16, b_doppler_kms=10.0)
    assert f_narrow < f_mid < f_broad


# ---------------------------------------------------------------------------
# Bakes & Tielens (1994, Eq. 43) PAH photoelectric heating efficiency
# ---------------------------------------------------------------------------


def test_bakes_tielens94_low_gamma_plateau_and_high_gamma_suppression() -> None:
    assert BAKES_TIELENS94_ALPHA_LOW == 4.87e-2
    assert BAKES_TIELENS94_ALPHA_HIGH == 3.65e-2

    # Neutral-grain, cold-gas low-gamma plateau (~0.0487-0.049)
    eps_zero_g0_cold = bakes_tielens94_pe_efficiency(0.0, 10.0, 1.0)
    assert eps_zero_g0_cold == pytest.approx(0.0487, abs=5.0e-4)

    eps_low_gamma = bakes_tielens94_pe_efficiency(1.0, 10.0, 1.0e3)
    assert eps_low_gamma == pytest.approx(0.0487, rel=2.0e-2)

    # Exact Eq. 43 check at PDR benchmark: G0 = 1e3, T = 100 K, n_e = 1 cm^-3 -> gamma = 1e4
    gamma = 1.0e3 * math.sqrt(100.0) / 1.0
    expected = 4.87e-2 / (1.0 + 4.0e-3 * math.pow(gamma, 0.73)) + (
        3.65e-2 * math.pow(100.0 / 1.0e4, 0.7)
    ) / (1.0 + 2.0e-4 * gamma)
    eps_pdr = bakes_tielens94_pe_efficiency(1.0e3, 100.0, 1.0)
    assert eps_pdr == pytest.approx(expected, rel=1e-15)

    # High-gamma grain charging suppression: strictly decreasing with G0 at fixed T, n_e
    g0_grid = (0.0, 1.0, 10.0, 1.0e2, 1.0e3, 1.0e4, 1.0e5)
    eps_grid = [bakes_tielens94_pe_efficiency(g0, 100.0, 0.1) for g0 in g0_grid]
    for earlier, later in zip(eps_grid, eps_grid[1:]):
        assert earlier > later
    # Strong charging suppression at very high gamma (~1e7)
    assert eps_grid[-1] < 1.0e-3


# ---------------------------------------------------------------------------
# Two-level radiative-collisional critical density n_crit = A_ul / q_ul
# ---------------------------------------------------------------------------


def test_two_level_critical_density_cii_158um_and_scaling() -> None:
    # [C II] 158 um benchmark: A_ul = 2.3e-6 s^-1, q_ul = 8.0e-10 cm^3 s^-1
    n_crit_cii = two_level_critical_density_cm3(2.3e-6, 8.0e-10)
    assert n_crit_cii == pytest.approx(2875.0, rel=1e-15)
    assert n_crit_cii == pytest.approx(2900.0, rel=1.0e-2)

    # [O I] 63 um benchmark: A_ul = 8.9e-5 s^-1, q_ul = 2.0e-10 cm^3 s^-1
    assert two_level_critical_density_cm3(8.9e-5, 2.0e-10) == pytest.approx(4.45e5, rel=1e-15)

    # Linear in A_ul, inverse in q_ul
    assert two_level_critical_density_cm3(4.6e-6, 8.0e-10) == pytest.approx(
        2.0 * n_crit_cii, rel=1e-15
    )
    assert two_level_critical_density_cm3(2.3e-6, 1.6e-9) == pytest.approx(
        0.5 * n_crit_cii, rel=1e-15
    )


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
        habing_g0_from_fuv_flux_cgs(bad)
    with pytest.raises(ValueError):
        draine_chi_from_habing_g0(bad)
    with pytest.raises(ValueError):
        habing_g0_from_draine_chi(bad)

    with pytest.raises(ValueError):
        draine_bertoldi96_h2_self_shielding(bad)
    with pytest.raises(ValueError):
        draine_bertoldi96_h2_self_shielding(1.0e15, b_doppler_kms=bad)

    with pytest.raises(ValueError):
        bakes_tielens94_pe_efficiency(bad, 100.0, 1.0)
    with pytest.raises(ValueError):
        bakes_tielens94_pe_efficiency(10.0, bad, 1.0)
    with pytest.raises(ValueError):
        bakes_tielens94_pe_efficiency(10.0, 100.0, bad)

    with pytest.raises(ValueError):
        two_level_critical_density_cm3(bad, 8.0e-10)
    with pytest.raises(ValueError):
        two_level_critical_density_cm3(2.3e-6, bad)


def test_domain_and_sign_guards() -> None:
    # Habing / Draine conversions (non-negative)
    with pytest.raises(ValueError, match="fuv_flux_erg_s_cm2"):
        habing_g0_from_fuv_flux_cgs(-1.0e-3)
    with pytest.raises(ValueError, match="g0"):
        draine_chi_from_habing_g0(-0.5)
    with pytest.raises(ValueError, match="chi"):
        habing_g0_from_draine_chi(-0.5)

    # Draine & Bertoldi (1996) H2 self-shielding
    with pytest.raises(ValueError, match="n_h2_cm2"):
        draine_bertoldi96_h2_self_shielding(-1.0e14)
    with pytest.raises(ValueError, match="b_doppler_kms"):
        draine_bertoldi96_h2_self_shielding(1.0e15, b_doppler_kms=0.0)
    with pytest.raises(ValueError, match="b_doppler_kms"):
        draine_bertoldi96_h2_self_shielding(1.0e15, b_doppler_kms=-3.0)

    # Bakes & Tielens (1994) PAH PE efficiency
    with pytest.raises(ValueError, match="g0"):
        bakes_tielens94_pe_efficiency(-1.0, 100.0, 1.0)
    with pytest.raises(ValueError, match="temp_k"):
        bakes_tielens94_pe_efficiency(10.0, 0.0, 1.0)
    with pytest.raises(ValueError, match="temp_k"):
        bakes_tielens94_pe_efficiency(10.0, -50.0, 1.0)
    with pytest.raises(ValueError, match="n_e_cm3"):
        bakes_tielens94_pe_efficiency(10.0, 100.0, 0.0)
    with pytest.raises(ValueError, match="n_e_cm3"):
        bakes_tielens94_pe_efficiency(10.0, 100.0, -0.1)

    # Two-level critical density
    with pytest.raises(ValueError, match="a_ul_s"):
        two_level_critical_density_cm3(0.0, 8.0e-10)
    with pytest.raises(ValueError, match="a_ul_s"):
        two_level_critical_density_cm3(-2.3e-6, 8.0e-10)
    with pytest.raises(ValueError, match="q_ul_cm3_s"):
        two_level_critical_density_cm3(2.3e-6, 0.0)
    with pytest.raises(ValueError, match="q_ul_cm3_s"):
        two_level_critical_density_cm3(2.3e-6, -8.0e-10)
