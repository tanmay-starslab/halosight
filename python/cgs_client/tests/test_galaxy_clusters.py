"""Unit tests for pure-Python galaxy-cluster ICM & hydrostatic scaling utilities."""

from __future__ import annotations

import math
from fractions import Fraction
from typing import Any

import pytest

from cgs_client import cosmology_utils as cu
from cgs_client import galaxy_clusters as gc
from cgs_client.galaxy_clusters import (
    ARNAUD10_ALPHA,
    ARNAUD10_BETA,
    ARNAUD10_C500,
    ARNAUD10_GAMMA,
    ARNAUD10_P0,
    DEFAULT_H0_KMS_MPC,
    DEFAULT_MU_ICM,
    DEFAULT_OMEGA_LAMBDA,
    DEFAULT_OMEGA_M,
    EVRARD08_ALPHA,
    EVRARD08_SIGMA_DM15_KMS,
    GM_SUN_CGS,
    G_KPC_KMS2_MSUN,
    KEV_ERG,
    KPC_CM,
    MP_G,
    arnaud10_universal_pressure_gnfw,
    evrard08_velocity_dispersion_kms,
    hydrostatic_mass_msun,
    r500c_kpc,
    self_similar_t500_kev,
)


class _FakeNumpyBool:
    """Minimal stand-in for numpy.bool_ when numpy is not installed."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Hydrostatic equilibrium mass
# ---------------------------------------------------------------------------


def test_hydrostatic_mass_reference_and_scaling() -> None:
    # Typical rich cluster at r = 1000 kpc, kT = 5 keV, dln(ne)/dln(r) = -2.0, dln(T)/dln(r) = -0.2
    m_hse = hydrostatic_mass_msun(1000.0, 5.0, -2.0, -0.2)
    expected = (5.0 * KEV_ERG * 1000.0 * KPC_CM) / (GM_SUN_CGS * DEFAULT_MU_ICM * MP_G) * 2.2
    assert math.isclose(m_hse, expected, rel_tol=1e-14)
    # Sarazin (1988) benchmark: ~4.15e14 Msun
    assert math.isclose(m_hse, 4.152e14, rel_tol=2e-3)

    # Linear scaling in r and T
    assert math.isclose(hydrostatic_mass_msun(2000.0, 5.0, -2.0, -0.2), 2.0 * m_hse, rel_tol=1e-14)
    assert math.isclose(hydrostatic_mass_msun(1000.0, 10.0, -2.0, -0.2), 2.0 * m_hse, rel_tol=1e-14)
    assert math.isclose(hydrostatic_mass_msun(500.0, 2.5, -2.0, -0.2), 0.25 * m_hse, rel_tol=1e-14)

    # Inverse linear scaling in mean molecular weight mu
    assert math.isclose(
        hydrostatic_mass_msun(1000.0, 5.0, -2.0, -0.2, mu=2.0 * DEFAULT_MU_ICM),
        0.5 * m_hse,
        rel_tol=1e-14,
    )

    # Linear scaling in total pressure gradient -(dln_ne + dln_t)
    assert math.isclose(hydrostatic_mass_msun(1000.0, 5.0, -4.0, -0.4), 2.0 * m_hse, rel_tol=1e-14)


def test_hydrostatic_mass_allows_positive_temp_slope_in_cool_core() -> None:
    # Cool-core clusters have dln(T)/dln(r) > 0, valid when dln(ne)/dln(r) + dln(T)/dln(r) < 0
    m_cc = hydrostatic_mass_msun(100.0, 3.0, -1.5, 0.4)
    m_iso = hydrostatic_mass_msun(100.0, 3.0, -1.1, 0.0)
    assert math.isclose(m_cc, m_iso, rel_tol=1e-14)
    assert m_cc > 0.0


def test_hydrostatic_mass_rejects_non_negative_pressure_gradient() -> None:
    # Zero total pressure gradient
    with pytest.raises(ValueError, match="strictly negative"):
        hydrostatic_mass_msun(500.0, 5.0, 0.0, 0.0)
    with pytest.raises(ValueError, match="strictly negative"):
        hydrostatic_mass_msun(500.0, 5.0, -0.5, 0.5)
    # Positive total pressure gradient
    with pytest.raises(ValueError, match="strictly negative"):
        hydrostatic_mass_msun(500.0, 5.0, 0.2, 0.1)
    with pytest.raises(ValueError, match="strictly negative"):
        hydrostatic_mass_msun(500.0, 5.0, -0.3, 0.5)


# ---------------------------------------------------------------------------
# R_500c overdensity radius
# ---------------------------------------------------------------------------


def test_r500c_reference_and_scaling() -> None:
    # Massive cluster M_500c = 1e15 Msun at z = 0 -> R_500c ~ 1.55 Mpc (~1555 kpc)
    r500 = r500c_kpc(1.0e15, redshift=0.0)
    assert 1450.0 < r500 < 1650.0
    assert math.isclose(r500, 1554.6, rel_tol=1e-3)

    # Exact mass scaling: R_500c proportional to M^(1/3)
    r500_8x = r500c_kpc(8.0e15, redshift=0.0)
    assert math.isclose(r500_8x, 2.0 * r500, rel_tol=1e-14)
    r500_0125x = r500c_kpc(1.25e14, redshift=0.0)
    assert math.isclose(r500_0125x, 0.5 * r500, rel_tol=1e-14)

    # Exact redshift scaling: R_500c proportional to E(z)^(-2/3)
    z = 0.7
    e_z = cu.hubble_e(z, omega_m=DEFAULT_OMEGA_M, omega_lambda=DEFAULT_OMEGA_LAMBDA)
    r500_z = r500c_kpc(1.0e15, redshift=z)
    assert math.isclose(r500_z / r500, math.pow(e_z, -2.0 / 3.0), rel_tol=1e-14)

    # Exact H_0 scaling: R_500c proportional to H_0^(-2/3)
    r500_h70 = r500c_kpc(1.0e15, redshift=0.0, h0_kms_mpc=70.0)
    assert math.isclose(
        r500_h70 / r500,
        math.pow(70.0 / DEFAULT_H0_KMS_MPC, -2.0 / 3.0),
        rel_tol=1e-14,
    )


def test_r500c_consistent_with_cosmology_utils_r200c() -> None:
    # For fixed mass and redshift, R_500c / R_200c = (200 / 500)^(1/3) identically
    for mass in (5.0e13, 3.0e14, 1.0e15):
        for z in (0.0, 0.3, 1.2):
            r500 = r500c_kpc(mass, redshift=z)
            r200 = cu.r200c_kpc(mass, z)
            assert math.isclose(r500 / r200, math.pow(200.0 / 500.0, 1.0 / 3.0), rel_tol=1e-14)


# ---------------------------------------------------------------------------
# Evrard et al. (2008) dark-matter virial velocity dispersion
# ---------------------------------------------------------------------------


def test_evrard08_velocity_dispersion_reference_and_scaling() -> None:
    # Exact anchor at h(z) = 1.0 (H_0 = 100, z = 0) and M_200c = 1e15 Msun
    sigma_h100 = evrard08_velocity_dispersion_kms(1.0e15, redshift=0.0, h0_kms_mpc=100.0)
    assert math.isclose(sigma_h100, EVRARD08_SIGMA_DM15_KMS, rel_tol=1e-14)

    # H_0 = 70 km/s/Mpc, z = 0, M_200c = 1e15 Msun -> ~960.5 km/s
    sigma_h70 = evrard08_velocity_dispersion_kms(1.0e15, redshift=0.0, h0_kms_mpc=70.0)
    assert 960.0 <= sigma_h70 <= 1100.0
    assert math.isclose(sigma_h70, 1082.9 * math.pow(0.7, 0.3361), rel_tol=1e-14)

    # Planck 2018 default at z = 0 and z = 0.5
    sigma_z0 = evrard08_velocity_dispersion_kms(1.0e15, redshift=0.0)
    assert math.isclose(sigma_z0, 1082.9 * math.pow(DEFAULT_H0_KMS_MPC / 100.0, 0.3361), rel_tol=1e-14)

    z = 0.5
    e_z = cu.hubble_e(z)
    sigma_z = evrard08_velocity_dispersion_kms(1.0e15, redshift=z)
    assert 960.0 <= sigma_z <= 1100.0
    assert math.isclose(sigma_z / sigma_z0, math.pow(e_z, EVRARD08_ALPHA), rel_tol=1e-14)

    # Mass scaling: sigma_DM proportional to M_200c^0.3361
    sigma_low = evrard08_velocity_dispersion_kms(1.0e14, redshift=0.0)
    assert math.isclose(sigma_low / sigma_z0, math.pow(0.1, EVRARD08_ALPHA), rel_tol=1e-14)


# ---------------------------------------------------------------------------
# Arnaud et al. (2010) universal ICM gNFW pressure profile
# ---------------------------------------------------------------------------


def test_arnaud10_gnfw_reference_and_monotonicity() -> None:
    # Exact anchor at x = 1 / c_500 where y = c_500 * x = 1
    x_scale = 1.0 / ARNAUD10_C500
    p_scale = arnaud10_universal_pressure_gnfw(x_scale)
    expected_scale = ARNAUD10_P0 * math.pow(2.0, -(ARNAUD10_BETA - ARNAUD10_GAMMA) / ARNAUD10_ALPHA)
    assert math.isclose(p_scale, expected_scale, rel_tol=1e-14)

    # Strictly monotonically decreasing with radius across 6 decades
    radii = [1.0e-3, 1.0e-2, 0.05, 0.1, 0.3, 0.5, 1.0, 2.0, 5.0, 10.0, 100.0, 1.0e3]
    values = [arnaud10_universal_pressure_gnfw(x) for x in radii]
    assert all(math.isfinite(v) and v > 0.0 for v in values)
    for earlier, later in zip(values, values[1:]):
        assert earlier > later


def test_arnaud10_gnfw_inner_and_outer_asymptotic_slopes() -> None:
    # Inner slope: P(x) proportional to x^(-gamma) for x << 1 / c_500
    x1, x2 = 1.0e-6, 1.0e-5
    slope_inner = -math.log(
        arnaud10_universal_pressure_gnfw(x2) / arnaud10_universal_pressure_gnfw(x1)
    ) / math.log(x2 / x1)
    assert math.isclose(slope_inner, ARNAUD10_GAMMA, rel_tol=1e-4)

    # Outer steep slope: P(x) proportional to x^(-beta) for x >> 1 / c_500
    x3, x4 = 1.0e3, 1.0e4
    slope_outer = -math.log(
        arnaud10_universal_pressure_gnfw(x4) / arnaud10_universal_pressure_gnfw(x3)
    ) / math.log(x4 / x3)
    assert math.isclose(slope_outer, ARNAUD10_BETA, rel_tol=1e-3)


def test_arnaud10_gnfw_custom_params_and_extreme_radii() -> None:
    # Flat-core profile (gamma = 0) approaches P_0 as x -> 0
    p_core = arnaud10_universal_pressure_gnfw(1.0e-8, gamma=0.0)
    assert math.isclose(p_core, ARNAUD10_P0, rel_tol=1e-6)

    # Extreme large x exercises log-space fallback without spurious OverflowError
    p_far = arnaud10_universal_pressure_gnfw(1.0e20)
    assert math.isfinite(p_far) and p_far > 0.0
    expected_far = ARNAUD10_P0 * math.pow(ARNAUD10_C500 * 1.0e20, -ARNAUD10_BETA)
    assert math.isclose(p_far, expected_far, rel_tol=1e-12)


# ---------------------------------------------------------------------------
# Self-similar T_500 cluster temperature scaling
# ---------------------------------------------------------------------------


def test_self_similar_t500_reference_and_scaling() -> None:
    # Massive 1e15 Msun cluster at z = 0 -> ~8.52 keV (Kaiser 1986; Vikhlinin+ 2009)
    t500 = self_similar_t500_kev(1.0e15, redshift=0.0)
    assert 8.0 < t500 < 9.0
    assert math.isclose(t500, 8.519, rel_tol=2e-3)

    # Exact mass scaling: T_500 proportional to M_500c^(2/3)
    t500_8x = self_similar_t500_kev(8.0e15, redshift=0.0)
    assert math.isclose(t500_8x, 4.0 * t500, rel_tol=1e-14)
    t500_0125x = self_similar_t500_kev(1.25e14, redshift=0.0)
    assert math.isclose(t500_0125x, 0.25 * t500, rel_tol=1e-14)

    # Exact redshift scaling: T_500 proportional to E(z)^(2/3)
    z = 1.0
    e_z = cu.hubble_e(z)
    t500_z = self_similar_t500_kev(1.0e15, redshift=z)
    assert math.isclose(t500_z / t500, math.pow(e_z, 2.0 / 3.0), rel_tol=1e-14)

    # Exact combined [E(z) * M_500c]^(2/3) invariance
    m_scaled = 1.0e15 / e_z
    assert math.isclose(self_similar_t500_kev(m_scaled, redshift=z), t500, rel_tol=1e-14)


def test_self_similar_t500_virial_and_cosmology_utils_identities() -> None:
    mass = 4.0e14
    z = 0.4
    r500 = r500c_kpc(mass, redshift=z)
    t500 = self_similar_t500_kev(mass, redshift=z)

    # Exact virial identity: k_B T_500 = G M_500c mu m_p / (2 R_500c)
    v500_sq_cm2s2 = ((G_KPC_KMS2_MSUN * mass) / r500) * 1.0e10
    expected_kev = (0.5 * DEFAULT_MU_ICM * MP_G * v500_sq_cm2s2) / KEV_ERG
    assert math.isclose(t500, expected_kev, rel_tol=1e-14)

    # Cross-check against cosmology_utils.t200c_k: T_500 / T_200c = (500 / 200)^(1/3)
    t200_k = cu.t200c_k(mass, z)
    t200_kev = (t200_k * 1.380_649e-16) / KEV_ERG
    assert math.isclose(t500 / t200_kev, math.pow(500.0 / 200.0, 1.0 / 3.0), rel_tol=1e-13)


# ---------------------------------------------------------------------------
# Strict input validation guards (booleans, non-finite, signs, domains)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [True, False, _FakeNumpyBool(), float("nan"), float("inf"), float("-inf"), "1.0", None])
def test_boolean_non_finite_and_non_real_rejected(bad: Any) -> None:
    with pytest.raises(ValueError):
        hydrostatic_mass_msun(bad, 5.0, -2.0, -0.2)
    with pytest.raises(ValueError):
        hydrostatic_mass_msun(500.0, bad, -2.0, -0.2)
    with pytest.raises(ValueError):
        hydrostatic_mass_msun(500.0, 5.0, bad, -0.2)
    with pytest.raises(ValueError):
        hydrostatic_mass_msun(500.0, 5.0, -2.0, bad)
    with pytest.raises(ValueError):
        hydrostatic_mass_msun(500.0, 5.0, -2.0, -0.2, mu=bad)

    with pytest.raises(ValueError):
        r500c_kpc(bad)
    with pytest.raises(ValueError):
        r500c_kpc(1.0e15, redshift=bad)
    with pytest.raises(ValueError):
        r500c_kpc(1.0e15, h0_kms_mpc=bad)
    with pytest.raises(ValueError):
        r500c_kpc(1.0e15, omega_m=bad)
    with pytest.raises(ValueError):
        r500c_kpc(1.0e15, omega_lambda=bad)

    with pytest.raises(ValueError):
        evrard08_velocity_dispersion_kms(bad)
    with pytest.raises(ValueError):
        evrard08_velocity_dispersion_kms(1.0e15, redshift=bad)

    with pytest.raises(ValueError):
        arnaud10_universal_pressure_gnfw(bad)
    with pytest.raises(ValueError):
        arnaud10_universal_pressure_gnfw(1.0, p0=bad)
    with pytest.raises(ValueError):
        arnaud10_universal_pressure_gnfw(1.0, c500=bad)
    with pytest.raises(ValueError):
        arnaud10_universal_pressure_gnfw(1.0, gamma=bad)
    with pytest.raises(ValueError):
        arnaud10_universal_pressure_gnfw(1.0, alpha=bad)
    with pytest.raises(ValueError):
        arnaud10_universal_pressure_gnfw(1.0, beta=bad)

    with pytest.raises(ValueError):
        self_similar_t500_kev(bad)
    with pytest.raises(ValueError):
        self_similar_t500_kev(1.0e15, redshift=bad)


def test_sign_and_domain_guards() -> None:
    # hydrostatic_mass_msun
    for bad_pos in (0.0, -1.0):
        with pytest.raises(ValueError):
            hydrostatic_mass_msun(bad_pos, 5.0, -2.0, -0.2)
        with pytest.raises(ValueError):
            hydrostatic_mass_msun(500.0, bad_pos, -2.0, -0.2)
        with pytest.raises(ValueError):
            hydrostatic_mass_msun(500.0, 5.0, -2.0, -0.2, mu=bad_pos)

    # r500c_kpc, evrard08, self_similar_t500_kev
    for fn in (r500c_kpc, evrard08_velocity_dispersion_kms, self_similar_t500_kev):
        with pytest.raises(ValueError):
            fn(0.0)
        with pytest.raises(ValueError):
            fn(-1.0e14)
        with pytest.raises(ValueError):
            fn(1.0e15, redshift=-0.01)
        with pytest.raises(ValueError):
            fn(1.0e15, h0_kms_mpc=0.0)
        with pytest.raises(ValueError):
            fn(1.0e15, h0_kms_mpc=-70.0)
        with pytest.raises(ValueError):
            fn(1.0e15, omega_m=-0.1, omega_lambda=1.1)
        with pytest.raises(ValueError):
            fn(1.0e15, omega_m=0.3, omega_lambda=0.3)  # non-flat

    # arnaud10_universal_pressure_gnfw
    for bad_pos in (0.0, -0.5):
        with pytest.raises(ValueError):
            arnaud10_universal_pressure_gnfw(bad_pos)
        with pytest.raises(ValueError):
            arnaud10_universal_pressure_gnfw(1.0, p0=bad_pos)
        with pytest.raises(ValueError):
            arnaud10_universal_pressure_gnfw(1.0, c500=bad_pos)
        with pytest.raises(ValueError):
            arnaud10_universal_pressure_gnfw(1.0, alpha=bad_pos)
        with pytest.raises(ValueError):
            arnaud10_universal_pressure_gnfw(1.0, beta=bad_pos)
    with pytest.raises(ValueError):
        arnaud10_universal_pressure_gnfw(1.0, gamma=-0.1)


def test_accepts_int_and_fraction_real_numbers() -> None:
    assert hydrostatic_mass_msun(1000, 5, -2, Fraction(-1, 5)) > 0.0
    assert r500c_kpc(10**15, 0) > 0.0
    assert evrard08_velocity_dispersion_kms(10**15, Fraction(1, 2)) > 0.0
    assert arnaud10_universal_pressure_gnfw(Fraction(1, 2)) > 0.0
    assert self_similar_t500_kev(10**15, 1) > 0.0


def test_public_exports_complete() -> None:
    for name in gc.__all__:
        assert hasattr(gc, name), f"missing export {name}"
