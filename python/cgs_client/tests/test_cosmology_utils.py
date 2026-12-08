"""Unit tests for pure-Python flat Lambda-CDM cosmology and halo-scaling utilities."""

from __future__ import annotations

import math

import pytest

from cgs_client.cosmology_utils import (
    C_KMS,
    DEFAULT_H0_KMS_MPC,
    DEFAULT_OMEGA_LAMBDA,
    DEFAULT_OMEGA_M,
    MU_IONIZED_PRIMORDIAL,
    angular_diameter_distance_mpc,
    comoving_distance_mpc,
    hubble_e,
    hubble_kms_mpc,
    impact_parameter_kpc,
    kpc_per_arcsec,
    luminosity_distance_mpc,
    r200c_kpc,
    t200c_k,
    v200c_kms,
)

# High-precision flat Planck18 (H0=67.66, Om0=0.3111, Ode0=0.6889) reference table
# cross-checked against astropy.cosmology.FlatLambdaCDM(H0=67.66, Om0=0.3111).
_PLANCK18_REF: tuple[tuple[float, float, float, float, float], ...] = (
    # (z, D_C [Mpc], D_A [Mpc], D_L [Mpc], kpc/arcsec)
    (0.05, 218.934602, 208.509145, 229.881332, 1.010881),
    (0.20, 843.588732, 702.990610, 1012.306478, 3.408195),
    (0.50, 1946.482541, 1297.655027, 2919.723811, 6.291209),
    (1.00, 3395.867124, 1697.933562, 6791.734247, 8.231814),
    (2.00, 5308.862660, 1769.620887, 15926.587980, 8.579364),
    (6.00, 8427.426329, 1203.918047, 58991.984304, 5.836759),
)


def _simpson_comoving_mpc(z: float, h0: float, om: float, ol: float, steps: int = 8192) -> float:
    """Independent composite Simpson reference integrator for int_0^z dz'/E(z')."""
    if z == 0.0:
        return 0.0
    dz = z / steps

    def integrand(zp: float) -> float:
        zp1 = 1.0 + zp
        return 1.0 / math.sqrt(om * zp1 * zp1 * zp1 + ol)

    acc = integrand(0.0) + integrand(z)
    for idx in range(1, steps):
        weight = 2.0 if (idx % 2 == 0) else 4.0
        acc += weight * integrand(idx * dz)
    return (C_KMS / h0) * acc * (dz / 3.0)


def test_exact_z_zero_behavior() -> None:
    assert hubble_e(0.0) == pytest.approx(1.0, rel=0.0, abs=1e-15)
    assert hubble_kms_mpc(0.0) == pytest.approx(DEFAULT_H0_KMS_MPC, rel=0.0, abs=1e-14)
    assert comoving_distance_mpc(0.0) == 0.0
    assert angular_diameter_distance_mpc(0.0) == 0.0
    assert luminosity_distance_mpc(0.0) == 0.0
    assert kpc_per_arcsec(0.0) == 0.0
    assert impact_parameter_kpc(25.0, 0.0) == 0.0
    assert impact_parameter_kpc(0.0, 1.0) == 0.0

    # Halo scaling quantities are strictly positive and finite at z=0.
    r200 = r200c_kpc(1.0e12, 0.0)
    v200 = v200c_kms(1.0e12, 0.0)
    t200 = t200c_k(1.0e12, 0.0)
    assert r200 > 200.0
    assert v200 > 140.0
    assert t200 > 7.0e5


@pytest.mark.parametrize("z,dc_ref,da_ref,dl_ref,kpa_ref", _PLANCK18_REF)
def test_planck18_reference_distances_and_scale(
    z: float,
    dc_ref: float,
    da_ref: float,
    dl_ref: float,
    kpa_ref: float,
) -> None:
    assert comoving_distance_mpc(z) == pytest.approx(dc_ref, rel=1e-6)
    assert angular_diameter_distance_mpc(z) == pytest.approx(da_ref, rel=1e-6)
    assert luminosity_distance_mpc(z) == pytest.approx(dl_ref, rel=1e-6)
    assert kpc_per_arcsec(z) == pytest.approx(kpa_ref, rel=1e-6)


@pytest.mark.parametrize("z", [0.001, 0.05, 0.2, 0.5, 1.0, 2.0, 6.0, 15.0])
def test_comoving_distance_matches_high_order_simpson_across_z_0_to_15(z: float) -> None:
    dc_gl16 = comoving_distance_mpc(z)
    dc_simpson = _simpson_comoving_mpc(z, DEFAULT_H0_KMS_MPC, DEFAULT_OMEGA_M, DEFAULT_OMEGA_LAMBDA)
    assert dc_gl16 == pytest.approx(dc_simpson, rel=1e-11)


@pytest.mark.parametrize(
    "h0,om,ol",
    [
        (DEFAULT_H0_KMS_MPC, DEFAULT_OMEGA_M, DEFAULT_OMEGA_LAMBDA),
        (67.36, 0.3153, 0.6847),  # cgs-core Planck18
        (70.0, 0.3, 0.7),  # Concordance H70
        (70.0, 1.0, 0.0),  # Einstein-de Sitter
        (70.0, 0.0, 1.0),  # de Sitter
    ],
)
def test_etherington_distance_duality_exact(h0: float, om: float, ol: float) -> None:
    for z in (0.0, 0.05, 0.2, 0.5, 1.0, 2.0, 6.0, 15.0):
        da = angular_diameter_distance_mpc(z, h0=h0, omega_m=om, omega_lambda=ol)
        dl = luminosity_distance_mpc(z, h0=h0, omega_m=om, omega_lambda=ol)
        assert da == pytest.approx(dl / ((1.0 + z) ** 2), rel=1e-15, abs=1e-15)


def test_analytic_einstein_de_sitter_and_de_sitter_closed_forms() -> None:
    h0 = 70.0
    for z in (0.05, 0.5, 2.0, 10.0, 15.0):
        # Einstein-de Sitter: D_C(z) = (2 c / H0) * (1 - (1 + z)^(-1/2))
        dc_eds = comoving_distance_mpc(z, h0=h0, omega_m=1.0, omega_lambda=0.0)
        dc_eds_exact = (2.0 * C_KMS / h0) * (1.0 - 1.0 / math.sqrt(1.0 + z))
        assert dc_eds == pytest.approx(dc_eds_exact, rel=1e-14)

        # de Sitter: D_C(z) = (c / H0) * z
        dc_ds = comoving_distance_mpc(z, h0=h0, omega_m=0.0, omega_lambda=1.0)
        dc_ds_exact = (C_KMS / h0) * z
        assert dc_ds == pytest.approx(dc_ds_exact, rel=1e-14)


def test_cgs_core_planck18_parity() -> None:
    """Parity against crates/cgs-core/src/cosmology.rs Planck18 (H0=67.36, Om=0.3153, Ol=0.6847)."""
    h0, om, ol = 67.36, 0.3153, 0.6847
    dl_z1 = luminosity_distance_mpc(1.0, h0=h0, omega_m=om, omega_lambda=ol)
    assert dl_z1 == pytest.approx(6805.385, abs=0.5)

    t200_z0 = t200c_k(1.0e12, 0.0, h0=h0, omega_m=om, omega_lambda=ol)
    t200_z2 = t200c_k(1.0e12, 2.0, h0=h0, omega_m=om, omega_lambda=ol)
    assert t200_z0 == pytest.approx(7.263e5, rel=2e-3)
    assert t200_z2 == pytest.approx(1.522e6, rel=2e-3)


def test_impact_parameter_and_b_over_r200c_workflow() -> None:
    z = 0.2
    theta_arcsec = 30.0
    b_kpc = impact_parameter_kpc(theta_arcsec, z)
    assert b_kpc == pytest.approx(theta_arcsec * kpc_per_arcsec(z), rel=1e-15)
    assert impact_parameter_kpc(2.0 * theta_arcsec, z) == pytest.approx(2.0 * b_kpc, rel=1e-15)

    # Angular diameter distance turnover: kpc/arcsec peaks around z ~ 1.6.
    assert kpc_per_arcsec(2.0) > kpc_per_arcsec(1.0) > kpc_per_arcsec(6.0)

    # Milky-Way-mass halo at z=0.2: b / R_200c ~ 0.5 for theta=30".
    r200 = r200c_kpc(1.0e12, z)
    b_over_r200 = b_kpc / r200
    assert 0.45 < b_over_r200 < 0.60


def test_virial_scaling_laws_and_identities() -> None:
    m1 = 1.0e12
    m2 = 8.0e12  # 8x mass -> 2x R200c, 2x V200c, 4x T200c
    z1 = 0.0
    z2 = 2.0

    r_m1_z1 = r200c_kpc(m1, z1)
    r_m2_z1 = r200c_kpc(m2, z1)
    r_m1_z2 = r200c_kpc(m1, z2)

    v_m1_z1 = v200c_kms(m1, z1)
    v_m2_z1 = v200c_kms(m2, z1)
    v_m1_z2 = v200c_kms(m1, z2)

    t_m1_z1 = t200c_k(m1, z1)
    t_m2_z1 = t200c_k(m2, z1)
    t_m1_z2 = t200c_k(m1, z2)

    ez2 = hubble_e(z2)

    # Mass scalings: R200c ~ M^(1/3), V200c ~ M^(1/3), T200c ~ M^(2/3)
    assert r_m2_z1 / r_m1_z1 == pytest.approx(2.0, rel=1e-14)
    assert v_m2_z1 / v_m1_z1 == pytest.approx(2.0, rel=1e-14)
    assert t_m2_z1 / t_m1_z1 == pytest.approx(4.0, rel=1e-14)

    # Redshift scalings: R200c ~ E(z)^(-2/3), V200c ~ E(z)^(1/3), T200c ~ E(z)^(2/3)
    assert r_m1_z2 / r_m1_z1 == pytest.approx(ez2 ** (-2.0 / 3.0), rel=1e-14)
    assert v_m1_z2 / v_m1_z1 == pytest.approx(ez2 ** (1.0 / 3.0), rel=1e-14)
    assert t_m1_z2 / t_m1_z1 == pytest.approx(ez2 ** (2.0 / 3.0), rel=1e-14)

    # Exact identity V_200c = 10 * H(z) * R_200c (with H(z) in km/s/kpc)
    for z in (0.0, 0.5, 2.0, 6.0):
        hz_kms_kpc = hubble_kms_mpc(z) * 1.0e-3
        assert v200c_kms(m1, z) == pytest.approx(10.0 * hz_kms_kpc * r200c_kpc(m1, z), rel=1e-13)

    # Linear scaling of T_200c with mean molecular weight mu
    t_neutral = t200c_k(m1, z1, mu=1.22)
    assert t_neutral / t_m1_z1 == pytest.approx(1.22 / MU_IONIZED_PRIMORDIAL, rel=1e-14)


def test_invalid_and_negative_input_guards() -> None:
    # Negative or non-finite redshift
    for bad_z in (-0.1, float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValueError, match="z"):
            hubble_e(bad_z)
        with pytest.raises(ValueError, match="z"):
            comoving_distance_mpc(bad_z)
        with pytest.raises(ValueError, match="z"):
            r200c_kpc(1.0e12, bad_z)

    # Boolean rejection (bool is a subclass of int in Python)
    with pytest.raises(ValueError, match="z"):
        hubble_e(True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="m200c_msun"):
        r200c_kpc(True, 0.5)  # type: ignore[arg-type]

    # Non-positive H0
    for bad_h0 in (0.0, -70.0, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="h0"):
            hubble_kms_mpc(0.5, h0=bad_h0)
        with pytest.raises(ValueError, match="h0"):
            comoving_distance_mpc(0.5, h0=bad_h0)

    # Negative or non-flat density parameters
    with pytest.raises(ValueError, match="omega_m"):
        hubble_e(0.5, omega_m=-0.1, omega_lambda=1.1)
    with pytest.raises(ValueError, match="omega_lambda"):
        hubble_e(0.5, omega_m=1.1, omega_lambda=-0.1)
    with pytest.raises(ValueError, match="flat Lambda-CDM"):
        comoving_distance_mpc(0.5, omega_m=0.3, omega_lambda=0.6)

    # Negative angular separation
    with pytest.raises(ValueError, match="theta_arcsec"):
        impact_parameter_kpc(-1.0, 0.5)

    # Non-positive halo mass or mean molecular weight
    for bad_mass in (0.0, -1.0e12, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="m200c_msun"):
            r200c_kpc(bad_mass, 0.5)
        with pytest.raises(ValueError, match="m200c_msun"):
            v200c_kms(bad_mass, 0.5)
        with pytest.raises(ValueError, match="m200c_msun"):
            t200c_k(bad_mass, 0.5)

    for bad_mu in (0.0, -0.59, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="mu"):
            t200c_k(1.0e12, 0.5, mu=bad_mu)
