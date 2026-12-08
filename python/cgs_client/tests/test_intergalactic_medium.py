"""Unit tests for cgs_client.intergalactic_medium (IGM Ly-alpha forest & Gunn-Peterson physics)."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import intergalactic_medium
from cgs_client.intergalactic_medium import (
    ALPHA_A_HI_1E4K_CM3_S,
    BECKER13_Z_MAX,
    BECKER13_Z_MIN,
    OMEGA_B_H2_DEFAULT,
    OMEGA_M_H2_DEFAULT,
    X_H_DEFAULT,
    becker13_effective_tau_lya,
    cosmic_mean_nh_cm3,
    fgpa_lya_optical_depth,
    gunn_peterson_optical_depth,
    igm_temperature_density_relation,
    mean_igm_transmission,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in intergalactic_medium.__all__:
        assert hasattr(intergalactic_medium, name)


# ---------------------------------------------------------------------------
# Cosmic mean hydrogen number density n_H(z)
# ---------------------------------------------------------------------------


def test_cosmic_mean_nh_z0_benchmark() -> None:
    nh0 = cosmic_mean_nh_cm3(0.0)
    # Planck 2018 (Omega_b h^2 = 0.02242, X_H = 0.76) -> ~1.9135e-7 cm^-3
    assert nh0 == pytest.approx(1.913489e-7, rel=1e-5)


@pytest.mark.parametrize("z", [0.0, 0.5, 1.0, 2.0, 3.0, 6.0, 10.0])
def test_cosmic_mean_nh_scales_as_one_plus_z_cubed(z: float) -> None:
    nh0 = cosmic_mean_nh_cm3(0.0)
    nh_z = cosmic_mean_nh_cm3(z)
    assert nh_z == pytest.approx(nh0 * (1.0 + z) ** 3, rel=1e-14)


def test_cosmic_mean_nh_parameter_scalings() -> None:
    base = cosmic_mean_nh_cm3(3.0, omega_b_h2=OMEGA_B_H2_DEFAULT, x_h=X_H_DEFAULT)
    assert cosmic_mean_nh_cm3(
        3.0, omega_b_h2=2.0 * OMEGA_B_H2_DEFAULT, x_h=X_H_DEFAULT
    ) == pytest.approx(2.0 * base, rel=1e-14)
    assert cosmic_mean_nh_cm3(
        3.0, omega_b_h2=OMEGA_B_H2_DEFAULT, x_h=0.5 * X_H_DEFAULT
    ) == pytest.approx(0.5 * base, rel=1e-14)


# ---------------------------------------------------------------------------
# Gunn-Peterson (1965) Ly-alpha optical depth
# ---------------------------------------------------------------------------


def test_gunn_peterson_z6_fully_neutral_benchmark() -> None:
    tau_z6 = gunn_peterson_optical_depth(6.0, 1.0)
    # Exact Planck 2018 cosmological prefactor at z = 6: ~3.893e5 (~4e5)
    assert 3.5e5 < tau_z6 < 4.5e5
    assert tau_z6 == pytest.approx(3.893117e5, rel=1e-5)

    # Even x_HI = 1e-4 at z = 6 produces a complete Gunn-Peterson trough (tau >> 1)
    tau_trough = gunn_peterson_optical_depth(6.0, 1.0e-4)
    assert tau_trough == pytest.approx(1.0e-4 * tau_z6, rel=1e-14)
    assert tau_trough > 30.0
    assert mean_igm_transmission(tau_trough) < 1.0e-13


def test_gunn_peterson_zero_neutral_fraction() -> None:
    assert gunn_peterson_optical_depth(6.0, 0.0) == 0.0
    assert gunn_peterson_optical_depth(0.0, 0.0) == 0.0


def test_gunn_peterson_scalings() -> None:
    base = gunn_peterson_optical_depth(
        3.0,
        0.1,
        omega_b_h2=OMEGA_B_H2_DEFAULT,
        omega_m_h2=OMEGA_M_H2_DEFAULT,
        x_h=X_H_DEFAULT,
    )
    # Linear in x_HI
    assert gunn_peterson_optical_depth(3.0, 0.5) == pytest.approx(5.0 * base, rel=1e-14)
    # Scales as (1 + z)^(3/2)
    z_new = 8.0
    assert gunn_peterson_optical_depth(z_new, 0.1) == pytest.approx(
        base * ((1.0 + z_new) / 4.0) ** 1.5, rel=1e-14
    )
    # Linear in omega_b_h2, inverse sqrt in omega_m_h2, linear in x_h
    assert gunn_peterson_optical_depth(
        3.0, 0.1, omega_b_h2=1.5 * OMEGA_B_H2_DEFAULT
    ) == pytest.approx(1.5 * base, rel=1e-14)
    assert gunn_peterson_optical_depth(
        3.0, 0.1, omega_m_h2=4.0 * OMEGA_M_H2_DEFAULT
    ) == pytest.approx(0.5 * base, rel=1e-14)
    assert gunn_peterson_optical_depth(
        3.0, 0.1, x_h=0.5 * X_H_DEFAULT
    ) == pytest.approx(0.5 * base, rel=1e-14)


# ---------------------------------------------------------------------------
# Fluctuating Gunn-Peterson Approximation (FGPA)
# ---------------------------------------------------------------------------


def test_fgpa_reference_value_and_exact_scalings() -> None:
    base = fgpa_lya_optical_depth(
        overdensity=1.0,
        redshift=3.0,
        temp_k=1.0e4,
        gamma_hi_s=1.0e-12,
    )
    assert base == pytest.approx(0.933245, rel=1e-5)

    # Delta^2 scaling
    assert fgpa_lya_optical_depth(2.0, 3.0, 1.0e4, 1.0e-12) == pytest.approx(
        4.0 * base, rel=1e-14
    )
    assert fgpa_lya_optical_depth(0.5, 3.0, 1.0e4, 1.0e-12) == pytest.approx(
        0.25 * base, rel=1e-14
    )

    # T^-0.7 scaling
    assert fgpa_lya_optical_depth(1.0, 3.0, 2.0e4, 1.0e-12) == pytest.approx(
        base * (2.0 ** -0.7), rel=1e-14
    )

    # Gamma_HI^-1 scaling
    assert fgpa_lya_optical_depth(1.0, 3.0, 1.0e4, 2.0e-12) == pytest.approx(
        0.5 * base, rel=1e-14
    )

    # (1 + z)^(9/2) scaling
    assert fgpa_lya_optical_depth(1.0, 7.0, 1.0e4, 1.0e-12) == pytest.approx(
        base * (8.0 / 4.0) ** 4.5, rel=1e-14
    )

    # Cosmology: (Omega_b h^2)^2 * (Omega_m h^2)^(-1/2)
    assert fgpa_lya_optical_depth(
        1.0,
        3.0,
        1.0e4,
        1.0e-12,
        omega_b_h2=2.0 * OMEGA_B_H2_DEFAULT,
        omega_m_h2=4.0 * OMEGA_M_H2_DEFAULT,
    ) == pytest.approx(2.0 * base, rel=1e-14)


def test_fgpa_consistent_with_gunn_peterson_photoionization_equilibrium() -> None:
    z = 3.5
    delta = 1.5
    temp = 1.2e4
    gamma_hi = 8.0e-13

    nh_z = cosmic_mean_nh_cm3(z)
    chi_e = 1.0 + (1.0 - X_H_DEFAULT) / (4.0 * X_H_DEFAULT)
    alpha_a = ALPHA_A_HI_1E4K_CM3_S * (temp / 1.0e4) ** -0.7
    x_hi_eq = alpha_a * chi_e * (delta * nh_z) / gamma_hi

    tau_fgpa = fgpa_lya_optical_depth(delta, z, temp, gamma_hi)
    tau_from_gp = delta * gunn_peterson_optical_depth(z, x_hi_eq)
    assert tau_fgpa == pytest.approx(tau_from_gp, rel=1e-14)


# ---------------------------------------------------------------------------
# Becker et al. (2013) empirical tau_eff(z) & mean IGM transmission
# ---------------------------------------------------------------------------


def test_becker13_effective_tau_pivot_and_endpoints() -> None:
    # At z = 3.5, (1 + z) / 4.5 = 1.0 -> exact 0.751 - 0.132 = 0.619
    assert becker13_effective_tau_lya(3.5) == pytest.approx(0.619, rel=1e-15)
    assert becker13_effective_tau_lya(BECKER13_Z_MIN) == pytest.approx(
        0.751 * (3.0 / 4.5) ** 2.90 - 0.132, rel=1e-14
    )
    assert becker13_effective_tau_lya(BECKER13_Z_MAX) == pytest.approx(
        0.751 * (6.0 / 4.5) ** 2.90 - 0.132, rel=1e-14
    )


def test_becker13_strictly_monotonic_over_domain() -> None:
    redshifts = [2.0 + 0.25 * i for i in range(13)]  # 2.00, 2.25, ..., 5.00
    taus = [becker13_effective_tau_lya(z) for z in redshifts]
    transmissions = [mean_igm_transmission(tau) for tau in taus]

    assert all(tau > 0.0 for tau in taus)
    assert all(0.0 < f < 1.0 for f in transmissions)
    assert all(t1 < t2 for t1, t2 in zip(taus, taus[1:]))
    assert all(f1 > f2 for f1, f2 in zip(transmissions, transmissions[1:]))


def test_mean_igm_transmission_values() -> None:
    assert mean_igm_transmission(0.0) == 1.0
    assert mean_igm_transmission(1.0) == pytest.approx(math.exp(-1.0), rel=1e-15)
    assert mean_igm_transmission(2.5) == pytest.approx(math.exp(-2.5), rel=1e-15)
    assert mean_igm_transmission(1000.0) == 0.0


# ---------------------------------------------------------------------------
# Hui & Gnedin (1997) temperature-density relation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("gamma_tdr", [0.7, 1.0, 1.3, 1.4, 1.62])
def test_igm_tdr_mean_density_equals_t0(gamma_tdr: float) -> None:
    assert igm_temperature_density_relation(1.0, 1.2e4, gamma_tdr=gamma_tdr) == pytest.approx(
        1.2e4, rel=1e-15
    )


def test_igm_tdr_isothermal_and_power_law_scaling() -> None:
    # Isothermal (gamma = 1.0) -> constant T0 across overdensities
    for delta in [0.1, 0.5, 1.0, 3.0, 10.0]:
        assert igm_temperature_density_relation(delta, 1.5e4, gamma_tdr=1.0) == pytest.approx(
            1.5e4, rel=1e-15
        )

    # Default gamma = 1.4, T0 = 1e4 K
    assert igm_temperature_density_relation(10.0) == pytest.approx(
        1.0e4 * (10.0 ** 0.4), rel=1e-14
    )
    assert igm_temperature_density_relation(0.5, 8.0e3, gamma_tdr=1.6) == pytest.approx(
        8.0e3 * (0.5 ** 0.6), rel=1e-14
    )


def test_fgpa_with_hui_gnedin_effective_overdensity_exponent() -> None:
    # Substituting T(Delta) = T0 Delta^(gamma - 1) into FGPA yields tau ~ Delta^(2 - 0.7*(gamma - 1))
    gamma = 1.4
    t0 = 1.0e4
    tau_1 = fgpa_lya_optical_depth(
        1.0, 3.0, igm_temperature_density_relation(1.0, t0, gamma_tdr=gamma), 1.0e-12
    )
    delta = 3.0
    tau_d = fgpa_lya_optical_depth(
        delta, 3.0, igm_temperature_density_relation(delta, t0, gamma_tdr=gamma), 1.0e-12
    )
    expected_exponent = 2.0 - 0.7 * (gamma - 1.0)
    assert tau_d / tau_1 == pytest.approx(delta ** expected_exponent, rel=1e-14)


# ---------------------------------------------------------------------------
# Strict boolean / non-finite / sign / domain validation guards
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_val",
    [True, False, _FakeNumpyBool(1), float("nan"), float("inf"), float("-inf"), None, "3.0"],
)
def test_rejects_booleans_non_finite_and_non_real(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        cosmic_mean_nh_cm3(bad_val)
    with pytest.raises(ValueError):
        cosmic_mean_nh_cm3(3.0, omega_b_h2=bad_val)
    with pytest.raises(ValueError):
        cosmic_mean_nh_cm3(3.0, x_h=bad_val)

    with pytest.raises(ValueError):
        gunn_peterson_optical_depth(bad_val, 0.5)
    with pytest.raises(ValueError):
        gunn_peterson_optical_depth(3.0, bad_val)
    with pytest.raises(ValueError):
        gunn_peterson_optical_depth(3.0, 0.5, omega_b_h2=bad_val)
    with pytest.raises(ValueError):
        gunn_peterson_optical_depth(3.0, 0.5, omega_m_h2=bad_val)
    with pytest.raises(ValueError):
        gunn_peterson_optical_depth(3.0, 0.5, x_h=bad_val)

    with pytest.raises(ValueError):
        fgpa_lya_optical_depth(bad_val, 3.0, 1.0e4, 1.0e-12)
    with pytest.raises(ValueError):
        fgpa_lya_optical_depth(1.0, bad_val, 1.0e4, 1.0e-12)
    with pytest.raises(ValueError):
        fgpa_lya_optical_depth(1.0, 3.0, bad_val, 1.0e-12)
    with pytest.raises(ValueError):
        fgpa_lya_optical_depth(1.0, 3.0, 1.0e4, bad_val)
    with pytest.raises(ValueError):
        fgpa_lya_optical_depth(1.0, 3.0, 1.0e4, 1.0e-12, omega_b_h2=bad_val)
    with pytest.raises(ValueError):
        fgpa_lya_optical_depth(1.0, 3.0, 1.0e4, 1.0e-12, omega_m_h2=bad_val)

    with pytest.raises(ValueError):
        becker13_effective_tau_lya(bad_val)
    with pytest.raises(ValueError):
        mean_igm_transmission(bad_val)

    with pytest.raises(ValueError):
        igm_temperature_density_relation(bad_val)
    with pytest.raises(ValueError):
        igm_temperature_density_relation(1.0, bad_val)
    with pytest.raises(ValueError):
        igm_temperature_density_relation(1.0, 1.0e4, gamma_tdr=bad_val)


def test_domain_and_sign_guards() -> None:
    # cosmic_mean_nh_cm3
    with pytest.raises(ValueError, match="redshift"):
        cosmic_mean_nh_cm3(-0.01)
    with pytest.raises(ValueError, match="omega_b_h2"):
        cosmic_mean_nh_cm3(3.0, omega_b_h2=0.0)
    with pytest.raises(ValueError, match="omega_b_h2"):
        cosmic_mean_nh_cm3(3.0, omega_b_h2=-0.02)
    with pytest.raises(ValueError, match="x_h"):
        cosmic_mean_nh_cm3(3.0, x_h=0.0)
    with pytest.raises(ValueError, match="x_h"):
        cosmic_mean_nh_cm3(3.0, x_h=1.01)

    # gunn_peterson_optical_depth
    with pytest.raises(ValueError, match="redshift"):
        gunn_peterson_optical_depth(-1.0, 0.5)
    with pytest.raises(ValueError, match="x_hi"):
        gunn_peterson_optical_depth(6.0, -0.01)
    with pytest.raises(ValueError, match="x_hi"):
        gunn_peterson_optical_depth(6.0, 1.01)
    with pytest.raises(ValueError, match="omega_m_h2"):
        gunn_peterson_optical_depth(6.0, 0.5, omega_m_h2=0.0)
    with pytest.raises(ValueError, match="omega_m_h2"):
        gunn_peterson_optical_depth(6.0, 0.5, omega_m_h2=-0.1)

    # fgpa_lya_optical_depth
    with pytest.raises(ValueError, match="overdensity"):
        fgpa_lya_optical_depth(0.0, 3.0, 1.0e4, 1.0e-12)
    with pytest.raises(ValueError, match="overdensity"):
        fgpa_lya_optical_depth(-1.0, 3.0, 1.0e4, 1.0e-12)
    with pytest.raises(ValueError, match="redshift"):
        fgpa_lya_optical_depth(1.0, -0.5, 1.0e4, 1.0e-12)
    with pytest.raises(ValueError, match="temp_k"):
        fgpa_lya_optical_depth(1.0, 3.0, 0.0, 1.0e-12)
    with pytest.raises(ValueError, match="gamma_hi_s"):
        fgpa_lya_optical_depth(1.0, 3.0, 1.0e4, 0.0)

    # becker13_effective_tau_lya domain [2.0, 5.0]
    with pytest.raises(ValueError, match="redshift"):
        becker13_effective_tau_lya(1.999)
    with pytest.raises(ValueError, match="redshift"):
        becker13_effective_tau_lya(5.001)
    with pytest.raises(ValueError, match="redshift"):
        becker13_effective_tau_lya(0.0)

    # mean_igm_transmission
    with pytest.raises(ValueError, match="tau_eff"):
        mean_igm_transmission(-1.0e-6)

    # igm_temperature_density_relation
    with pytest.raises(ValueError, match="overdensity"):
        igm_temperature_density_relation(0.0)
    with pytest.raises(ValueError, match="overdensity"):
        igm_temperature_density_relation(-2.0)
    with pytest.raises(ValueError, match="t0_k"):
        igm_temperature_density_relation(1.0, 0.0)
    with pytest.raises(ValueError, match="t0_k"):
        igm_temperature_density_relation(1.0, -1.0e4)
