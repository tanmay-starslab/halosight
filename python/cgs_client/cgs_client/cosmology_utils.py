"""Pure-Python flat Lambda-CDM cosmology and halo-scaling utilities for HaloSight.

Zero-dependency, offline utilities so astronomers working with ``CgsClient``
sightline catalogs can convert angular separations into physical impact
parameters :math:`b` (kpc) and normalized impact parameters :math:`b / R_{200c}`
without requiring ``astropy`` or ``scipy``.

Default cosmological parameters follow flat Planck 2018
(Planck Collaboration VI 2020, Table 2, TT,TE,EE+lowE+lensing+BAO):
:math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`,
:math:`\\Omega_m = 0.3111`, :math:`\\Omega_\\Lambda = 0.6889`.
All functions accept custom flat :math:`\\Lambda`CDM parameters.
"""

from __future__ import annotations

import math
import numbers
from typing import Any
from .units import KB_ERG_K, MP_G

__all__ = [
    "ARCSEC_PER_RAD",
    "C_KMS",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "G_KPC_KMS2_MSUN",
    "MP_OVER_2KB_K_PER_KMS2",
    "MU_IONIZED_PRIMORDIAL",
    "angular_diameter_distance_mpc",
    "comoving_distance_mpc",
    "hubble_e",
    "hubble_kms_mpc",
    "impact_parameter_kpc",
    "kpc_per_arcsec",
    "luminosity_distance_mpc",
    "r200c_kpc",
    "t200c_k",
    "v200c_kms",
]

#: Exact speed of light in vacuum [km/s].
C_KMS: float = 299_792.458

#: Arcseconds per radian (180 * 3600 / pi).
ARCSEC_PER_RAD: float = 648_000.0 / math.pi

#: Default Planck 2018 Hubble constant [km/s/Mpc] (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_H0_KMS_MPC: float = 67.66

#: Default Planck 2018 matter density parameter.
DEFAULT_OMEGA_M: float = 0.3111

#: Default Planck 2018 dark energy density parameter (1 - Omega_m).
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA).
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Mean molecular weight for fully ionized primordial gas (X=0.76, Y=0.24).
MU_IONIZED_PRIMORDIAL: float = 0.59

#: Conversion factor m_p / (2 k_B) in K / (km/s)^2 (CODATA 2018).
MP_OVER_2KB_K_PER_KMS2: float = (MP_G * 1.0e10) / (2.0 * KB_ERG_K)

#: Flatness tolerance |Omega_m + Omega_Lambda - 1| matching crates/cgs-core/src/cosmology.rs.
_FLATNESS_TOL: float = 1.0e-3

#: Positive half of 16-point Gauss-Legendre quadrature nodes on [-1, 1].
_GL16_HALF_X: tuple[float, ...] = (
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
)

#: Corresponding 16-point Gauss-Legendre quadrature weights on [-1, 1].
_GL16_HALF_W: tuple[float, ...] = (
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_58,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_74,
    0.124_628_971_255_533_88,
    0.095_158_511_682_492_79,
    0.062_253_523_938_647_894,
    0.027_152_459_411_754_096,
)


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_redshift(z: float) -> float:
    z_val = _require_finite_float(z, "z")
    if z_val < 0.0:
        raise ValueError(f"z must be non-negative, got {z!r}")
    return z_val


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_flat_density_params(omega_m: float, omega_lambda: float) -> tuple[float, float]:
    om = _validate_non_negative(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    if om + ol <= 0.0:
        raise ValueError("omega_m + omega_lambda must be strictly positive")
    if abs((om + ol) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m + omega_lambda - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m={om!r}, omega_lambda={ol!r} (sum={om + ol!r})"
        )
    return om, ol


def hubble_e(
    z: float,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Dimensionless Hubble parameter :math:`E(z) = H(z)/H_0 = \\sqrt{\\Omega_m (1+z)^3 + \\Omega_\\Lambda}`."""
    z_val = _validate_redshift(z)
    om, ol = _validate_flat_density_params(omega_m, omega_lambda)
    zp1 = 1.0 + z_val
    return math.sqrt(om * zp1 * zp1 * zp1 + ol)


def hubble_kms_mpc(
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Hubble expansion rate :math:`H(z) = H_0 E(z)` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`."""
    h0_val = _validate_positive(h0, "h0")
    return h0_val * hubble_e(z, omega_m=omega_m, omega_lambda=omega_lambda)


def _comoving_dimensionless_gl16(z_pos: float, omega_m: float, omega_lambda: float) -> float:
    """Evaluate :math:`\\int_0^z dz'/E(z')` via 16-point Gauss-Legendre quadrature.

    Uses the bounded substitution :math:`w = (1 + z')^{-1/2} \\in [(1+z)^{-1/2}, 1]`,
    matching ``crates/cgs-core/src/cosmology.rs``:

    .. math::
        \\int_0^z \\frac{dz'}{\\sqrt{\\Omega_m (1+z')^3 + \\Omega_\\Lambda}}
        = \\int_{(1+z)^{-1/2}}^1 \\frac{2\\,dw}{\\sqrt{\\Omega_m + \\Omega_\\Lambda w^6}}.
    """
    if omega_m == 0.0:
        return z_pos / math.sqrt(omega_lambda)

    sqrt_zp1 = math.sqrt(1.0 + z_pos)
    w_lo = 1.0 / sqrt_zp1
    one_minus_w_lo = (1.0 - w_lo) if z_pos > 1.0e100 else (z_pos / (sqrt_zp1 * (sqrt_zp1 + 1.0)))
    w_half = 0.5 * one_minus_w_lo
    w_mid = 0.5 * (1.0 + w_lo)

    total = 0.0
    for x_node, weight in zip(_GL16_HALF_X, _GL16_HALF_W):
        dw = w_half * x_node
        wm = w_mid - dw
        wp = w_mid + dw
        wm2 = wm * wm
        wp2 = wp * wp
        sm = math.sqrt(omega_m + omega_lambda * wm2 * wm2 * wm2)
        sp = math.sqrt(omega_m + omega_lambda * wp2 * wp2 * wp2)
        total += weight * ((sm + sp) / (sm * sp))

    return 2.0 * w_half * total


def comoving_distance_mpc(
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Line-of-sight (and transverse, in flat cosmology) comoving distance :math:`D_C(z)` in Mpc."""
    z_val = _validate_redshift(z)
    h0_val = _validate_positive(h0, "h0")
    om, ol = _validate_flat_density_params(omega_m, omega_lambda)
    if z_val == 0.0:
        return 0.0
    return (C_KMS / h0_val) * _comoving_dimensionless_gl16(z_val, om, ol)


def angular_diameter_distance_mpc(
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Angular diameter distance :math:`D_A(z) = D_C(z) / (1 + z)` in Mpc."""
    dc = comoving_distance_mpc(z, h0=h0, omega_m=omega_m, omega_lambda=omega_lambda)
    return dc / (1.0 + float(z))


def luminosity_distance_mpc(
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Luminosity distance :math:`D_L(z) = (1 + z) D_C(z)` in Mpc.

    Satisfies the Etherington distance-duality relation
    :math:`D_A(z) = D_L(z) / (1 + z)^2` identically.
    """
    dc = comoving_distance_mpc(z, h0=h0, omega_m=omega_m, omega_lambda=omega_lambda)
    return dc * (1.0 + float(z))


def kpc_per_arcsec(
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Proper transverse scale in physical kpc per arcsecond at redshift :math:`z`."""
    da_mpc = angular_diameter_distance_mpc(z, h0=h0, omega_m=omega_m, omega_lambda=omega_lambda)
    return (da_mpc * 1000.0) / ARCSEC_PER_RAD


def impact_parameter_kpc(
    theta_arcsec: float,
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Physical impact parameter :math:`b = \\theta\\,(\\mathrm{kpc/arcsec})` in kpc."""
    theta = _validate_non_negative(theta_arcsec, "theta_arcsec")
    return theta * kpc_per_arcsec(z, h0=h0, omega_m=omega_m, omega_lambda=omega_lambda)


def _rho_crit_msun_kpc3(
    z: float,
    h0: float,
    omega_m: float,
    omega_lambda: float,
) -> float:
    """Critical density :math:`\\rho_{\\mathrm{crit}}(z) = 3 H(z)^2 / (8\\pi G)` in Msun / kpc^3."""
    h_kms_kpc = hubble_kms_mpc(z, h0=h0, omega_m=omega_m, omega_lambda=omega_lambda) * 1.0e-3
    return (3.0 * h_kms_kpc * h_kms_kpc) / (8.0 * math.pi * G_KPC_KMS2_MSUN)


def r200c_kpc(
    m200c_msun: float,
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Virial radius :math:`R_{200c}` in physical kpc for overdensity :math:`200\\,\\rho_{\\mathrm{crit}}(z)`."""
    mass = _validate_positive(m200c_msun, "m200c_msun")
    rho_c = _rho_crit_msun_kpc3(z, h0=h0, omega_m=omega_m, omega_lambda=omega_lambda)
    return math.pow((3.0 * mass) / (4.0 * math.pi * 200.0 * rho_c), 1.0 / 3.0)


def v200c_kms(
    m200c_msun: float,
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Circular virial velocity :math:`V_{200c} = \\sqrt{G M_{200c} / R_{200c}}` in km/s."""
    mass = _validate_positive(m200c_msun, "m200c_msun")
    r200 = r200c_kpc(mass, z, h0=h0, omega_m=omega_m, omega_lambda=omega_lambda)
    return math.sqrt((G_KPC_KMS2_MSUN * mass) / r200)


def t200c_k(
    m200c_msun: float,
    z: float,
    h0: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
    mu: float = MU_IONIZED_PRIMORDIAL,
) -> float:
    """Virial temperature :math:`T_{200c} = \\mu m_p V_{200c}^2 / (2 k_B)` in Kelvin."""
    mu_val = _validate_positive(mu, "mu")
    v200 = v200c_kms(m200c_msun, z, h0=h0, omega_m=omega_m, omega_lambda=omega_lambda)
    return mu_val * MP_OVER_2KB_K_PER_KMS2 * v200 * v200
