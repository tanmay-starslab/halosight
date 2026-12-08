"""Pure-Python BAO distance-scale & Alcock-Paczynski utilities for HaloSight.

Zero-dependency, offline utilities for Baryon Acoustic Oscillation (BAO)
distance scales, the Alcock-Paczynski anisotropy test, drag-epoch sound
horizon fitting, and DESI/BOSS-style BAO observable vectors in flat
:math:`\\Lambda`CDM cosmology without requiring ``astropy`` or ``scipy``.

Default cosmological parameters follow flat Planck 2018
(Planck Collaboration VI 2020, Table 2, TT,TE,EE+lowE+lensing+BAO):
:math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`,
:math:`\\Omega_m = 0.3111`, :math:`\\Omega_\\Lambda = 0.6889`,
:math:`\\Omega_m h^2 = 0.1424`, :math:`\\Omega_b h^2 = 0.02242`,
:math:`N_{\\mathrm{eff}} = 3.046`, :math:`r_d = 147.09\\,\\mathrm{Mpc}`.

References
----------
- Alcock, C., & Paczynski, B. (1979), Nature, 281, 358 (Alcock-Paczynski
  geometric distortion test :math:`F_{\\mathrm{AP}}(z) = D_M(z) / D_H(z)`).
- Eisenstein, D. J., & Hu, W. (1998), ApJ, 496, 605 (baryon acoustic
  oscillations and sound horizon at the drag epoch).
- Eisenstein, D. J., et al. (2005), ApJ, 633, 560 (spherically averaged
  BAO distance scale :math:`D_V(z) = [z D_M(z)^2 D_H(z)]^{1/3}`).
- Aubourg, E., et al. (2015), Phys. Rev. D, 92, 123516, Eq. (16) (fitting
  formula for the drag-epoch sound horizon :math:`r_d`).
- DESI Collaboration (2024), JCAP, 2025(02), 021 (DESI Year 1 BAO data
  vector conventions :math:`D_M/r_d, D_H/r_d, D_V/r_d, F_{\\mathrm{AP}}`).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "C_KMS",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_N_EFF",
    "DEFAULT_OMEGA_B_H2",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "DEFAULT_OMEGA_M_H2",
    "DEFAULT_OMEGA_NU_H2",
    "DEFAULT_R_D_MPC",
    "alcock_paczynski_f_ap",
    "aubourg15_sound_horizon_rd_mpc",
    "bao_dv_mpc",
    "bao_observables",
    "hubble_distance_dh_mpc",
]

#: Exact speed of light in vacuum [km s^-1] (SI 2019 / CODATA 2018).
C_KMS: float = 299_792.458

#: Default Planck 2018 Hubble constant [km s^-1 Mpc^-1] (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_H0_KMS_MPC: float = 67.66

#: Default Planck 2018 total matter density parameter Omega_m.
DEFAULT_OMEGA_M: float = 0.3111

#: Default Planck 2018 dark energy density parameter Omega_Lambda (1 - Omega_m).
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Default Planck 2018 physical total matter density Omega_m h^2.
DEFAULT_OMEGA_M_H2: float = 0.1424

#: Default Planck 2018 physical baryon density Omega_b h^2.
DEFAULT_OMEGA_B_H2: float = 0.02242

#: Default Standard Model effective number of relativistic neutrino species N_eff.
DEFAULT_N_EFF: float = 3.046

#: Default minimal normal-hierarchy physical neutrino density Omega_nu h^2 = 0.06 eV / 93.14 eV.
DEFAULT_OMEGA_NU_H2: float = 0.06 / 93.14

#: Default Planck 2018 drag-epoch comoving sound horizon r_d [Mpc].
DEFAULT_R_D_MPC: float = 147.09

#: Flatness tolerance |Omega_m + Omega_Lambda - 1| matching cosmology_utils.py.
_FLATNESS_TOL: float = 1.0e-3

#: Relativistic neutrino-to-photon energy-density factor per species: (7/8) (4/11)^(4/3).
_NEUTRINO_SPECIES_FACTOR: float = (7.0 / 8.0) * math.pow(4.0 / 11.0, 4.0 / 3.0)

#: Effective radiation-density exponent for N_eff scaling of r_d around N_eff = 3.046.
_RD_NEFF_RAD_EXPONENT: float = 0.23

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


def _validate_non_negative(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_flat_cosmology(
    h0_kms_mpc: float,
    omega_m: float,
    omega_lambda: float,
) -> tuple[float, float, float]:
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_non_negative(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    if om + ol <= 0.0:
        raise ValueError("omega_m + omega_lambda must be strictly positive")
    if abs((om + ol) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m + omega_lambda - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m={om!r}, omega_lambda={ol!r} (sum={om + ol!r})"
        )
    return h0, om, ol


def _hubble_e(z: float, omega_m: float, omega_lambda: float) -> float:
    """Dimensionless expansion rate :math:`E(z) = \\sqrt{\\Omega_m (1+z)^3 + \\Omega_\\Lambda}`."""
    zp1 = 1.0 + z
    return math.sqrt(omega_m * zp1 * zp1 * zp1 + omega_lambda)


def _comoving_dimensionless_gl16(z_pos: float, omega_m: float, omega_lambda: float) -> float:
    """Evaluate :math:`\\int_0^z dz'/E(z')` via 16-point Gauss-Legendre quadrature.

    Uses the bounded substitution :math:`w = (1 + z')^{-1/2} \\in [(1+z)^{-1/2}, 1]`:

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


def _comoving_distance_mpc_validated(
    z: float,
    h0: float,
    omega_m: float,
    omega_lambda: float,
) -> float:
    """Flat-:math:`\\Lambda`CDM transverse comoving distance :math:`D_M(z) = D_C(z)` in Mpc."""
    if z == 0.0:
        return 0.0
    return (C_KMS / h0) * _comoving_dimensionless_gl16(z, omega_m, omega_lambda)


def hubble_distance_dh_mpc(
    redshift: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Return the line-of-sight Hubble distance :math:`D_H(z) = c / H(z)` in Mpc.

    Evaluates:

    .. math::

        D_H(z) = \\frac{c}{H_0 \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_\\Lambda}},

    which equals :math:`c / H_0 \\approx 4430.87\\,\\mathrm{Mpc}` at :math:`z = 0`
    for flat Planck 2018 defaults.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    h0_kms_mpc:
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (strictly positive; default Planck 2018 ``67.66``).
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m` (non-negative;
        default Planck 2018 ``0.3111``).
    omega_lambda:
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda`
        (non-negative, with :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`;
        default Planck 2018 ``0.6889``).

    Returns
    -------
    float
        Hubble distance :math:`D_H(z)` in Mpc.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        flat-:math:`\\Lambda`CDM physical domain.
    """
    z = _validate_non_negative(redshift, "redshift")
    h0, om, ol = _validate_flat_cosmology(h0_kms_mpc, omega_m, omega_lambda)
    return (C_KMS / h0) / _hubble_e(z, om, ol)


def bao_dv_mpc(
    redshift: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Return the Eisenstein et al. (2005) spherically averaged BAO distance :math:`D_V(z)` in Mpc.

    Evaluates:

    .. math::

        D_V(z) = \\left[ z \\, D_M(z)^2 \\, D_H(z) \\right]^{1/3},

    where :math:`D_M(z) = D_C(z)` is the flat-:math:`\\Lambda`CDM transverse
    comoving distance computed via 16-point Gauss-Legendre quadrature and
    :math:`D_H(z) = c / H(z)`. At :math:`z = 0`, :math:`D_V(0) = 0`.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    h0_kms_mpc:
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (strictly positive; default Planck 2018 ``67.66``).
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m` (non-negative;
        default Planck 2018 ``0.3111``).
    omega_lambda:
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda`
        (non-negative, with :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`;
        default Planck 2018 ``0.6889``).

    Returns
    -------
    float
        Spherically averaged BAO distance :math:`D_V(z)` in Mpc.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        flat-:math:`\\Lambda`CDM physical domain.
    """
    z = _validate_non_negative(redshift, "redshift")
    h0, om, ol = _validate_flat_cosmology(h0_kms_mpc, omega_m, omega_lambda)
    if z == 0.0:
        return 0.0
    dm = _comoving_distance_mpc_validated(z, h0, om, ol)
    dh = (C_KMS / h0) / _hubble_e(z, om, ol)
    return math.pow(z, 1.0 / 3.0) * math.pow(dm, 2.0 / 3.0) * math.pow(dh, 1.0 / 3.0)


def alcock_paczynski_f_ap(
    redshift: float,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Return the Alcock-Paczynski (1979) anisotropy parameter :math:`F_{\\mathrm{AP}}(z) = D_M(z) / D_H(z)`.

    In flat :math:`\\Lambda`CDM:

    .. math::

        F_{\\mathrm{AP}}(z) = \\frac{D_M(z)}{D_H(z)} = E(z) \\int_0^z \\frac{dz'}{E(z')},

    which is independent of :math:`H_0`, vanishes identically at :math:`z = 0`,
    scales as :math:`F_{\\mathrm{AP}}(z) \\approx z` for :math:`z \\ll 1`,
    and is strictly increasing with redshift.

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    h0_kms_mpc:
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (strictly positive; validated for API consistency though it cancels in
        :math:`D_M / D_H`).
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m` (non-negative;
        default Planck 2018 ``0.3111``).
    omega_lambda:
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda`
        (non-negative, with :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`;
        default Planck 2018 ``0.6889``).

    Returns
    -------
    float
        Dimensionless Alcock-Paczynski parameter :math:`F_{\\mathrm{AP}}(z)`.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        flat-:math:`\\Lambda`CDM physical domain.
    """
    z = _validate_non_negative(redshift, "redshift")
    _h0, om, ol = _validate_flat_cosmology(h0_kms_mpc, omega_m, omega_lambda)
    if z == 0.0:
        return 0.0
    return _hubble_e(z, om, ol) * _comoving_dimensionless_gl16(z, om, ol)


def aubourg15_sound_horizon_rd_mpc(
    *,
    omega_m_h2: float = DEFAULT_OMEGA_M_H2,
    omega_b_h2: float = DEFAULT_OMEGA_B_H2,
    n_eff: float = DEFAULT_N_EFF,
    omega_nu_h2: float = DEFAULT_OMEGA_NU_H2,
) -> float:
    """Return the Aubourg et al. (2015, Eq. 16) drag-epoch sound horizon :math:`r_d` in Mpc.

    Evaluates the Aubourg et al. (2015, Phys. Rev. D 92, 123516, Eq. 16)
    fitting formula for the comoving sound horizon at the baryon drag epoch:

    .. math::

        r_d = \\frac{55.154 \\exp\\!\\left[-72.3 (\\Omega_\\nu h^2 + 0.0006)^2\\right]}
                    {(\\Omega_{cb} h^2)^{0.25351} (\\Omega_b h^2)^{0.12807}}
              \\left(\\frac{1 + c_\\nu N_{\\mathrm{eff}}}{1 + c_\\nu N_{\\mathrm{eff,0}}}\\right)^{-0.23}
              \\,\\mathrm{Mpc},

    where :math:`\\Omega_{cb} h^2 = \\Omega_m h^2 - \\Omega_\\nu h^2`,
    :math:`c_\\nu = \\frac{7}{8}(4/11)^{4/3}`, and
    :math:`N_{\\mathrm{eff,0}} = 3.046`. At :math:`N_{\\mathrm{eff}} = 3.046`
    the relativistic-species factor is identically unity, reproducing
    Aubourg et al. (2015) Eq. (16) directly and yielding
    :math:`r_d \\approx 147.18\\,\\mathrm{Mpc}` for Planck 2018 defaults
    (:math:`\\Omega_m h^2 = 0.1424`, :math:`\\Omega_b h^2 = 0.02242`,
    :math:`\\sum m_\\nu = 0.06\\,\\mathrm{eV}`).

    Parameters
    ----------
    omega_m_h2:
        Physical total matter density :math:`\\Omega_m h^2` (strictly positive;
        default Planck 2018 ``0.1424``).
    omega_b_h2:
        Physical baryon density :math:`\\Omega_b h^2` (strictly positive;
        default Planck 2018 ``0.02242``).
    n_eff:
        Effective number of relativistic neutrino species :math:`N_{\\mathrm{eff}}`
        (non-negative; default Standard Model ``3.046``).
    omega_nu_h2:
        Physical massive-neutrino density :math:`\\Omega_\\nu h^2` (non-negative;
        default minimal normal-hierarchy ``0.06 / 93.14``). Must satisfy
        ``omega_b_h2 + omega_nu_h2 <= omega_m_h2``.

    Returns
    -------
    float
        Drag-epoch comoving sound horizon :math:`r_d` in Mpc.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or violates the
        physical density/sign bounds.
    """
    om_h2 = _validate_positive(omega_m_h2, "omega_m_h2")
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    neff = _validate_non_negative(n_eff, "n_eff")
    onu_h2 = _validate_non_negative(omega_nu_h2, "omega_nu_h2")

    if ob_h2 + onu_h2 > om_h2:
        raise ValueError(
            "omega_b_h2 + omega_nu_h2 must not exceed omega_m_h2, "
            f"got omega_b_h2={omega_b_h2!r}, omega_nu_h2={omega_nu_h2!r}, omega_m_h2={omega_m_h2!r}"
        )

    ocb_h2 = om_h2 - onu_h2
    nu_exp = math.exp(-72.3 * math.pow(onu_h2 + 0.0006, 2.0))
    denom = math.pow(ocb_h2, 0.25351) * math.pow(ob_h2, 0.12807)
    rd_std = (55.154 * nu_exp) / denom

    rad_ratio = (1.0 + _NEUTRINO_SPECIES_FACTOR * neff) / (1.0 + _NEUTRINO_SPECIES_FACTOR * DEFAULT_N_EFF)
    return rd_std * math.pow(rad_ratio, -_RD_NEFF_RAD_EXPONENT)


def bao_observables(
    redshift: float,
    *,
    r_d_mpc: float = DEFAULT_R_D_MPC,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> dict[str, float]:
    """Return DESI/BOSS-style dimensionless BAO observables at redshift :math:`z`.

    Computes the standard BAO distance-ratio vector in one call:

    - ``"dm_over_rd"``: :math:`D_M(z) / r_d`
    - ``"dh_over_rd"``: :math:`D_H(z) / r_d`
    - ``"dv_over_rd"``: :math:`D_V(z) / r_d`
    - ``"f_ap"``: :math:`F_{\\mathrm{AP}}(z) = D_M(z) / D_H(z)`

    Parameters
    ----------
    redshift:
        Cosmological redshift :math:`z` (non-negative).
    r_d_mpc:
        Comoving sound horizon at the baryon drag epoch :math:`r_d` in Mpc
        (strictly positive; default Planck 2018 ``147.09``).
    h0_kms_mpc:
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (strictly positive; default Planck 2018 ``67.66``).
    omega_m:
        Present-day matter density parameter :math:`\\Omega_m` (non-negative;
        default Planck 2018 ``0.3111``).
    omega_lambda:
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda`
        (non-negative, with :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`;
        default Planck 2018 ``0.6889``).

    Returns
    -------
    dict[str, float]
        Dictionary with keys ``"dm_over_rd"``, ``"dh_over_rd"``,
        ``"dv_over_rd"``, and ``"f_ap"``.

    Raises
    ------
    ValueError
        If any argument is boolean, non-numeric, non-finite, or outside its
        physical domain.
    """
    z = _validate_non_negative(redshift, "redshift")
    rd = _validate_positive(r_d_mpc, "r_d_mpc")
    h0, om, ol = _validate_flat_cosmology(h0_kms_mpc, omega_m, omega_lambda)

    ez = _hubble_e(z, om, ol)
    dh = (C_KMS / h0) / ez
    if z == 0.0:
        return {
            "dm_over_rd": 0.0,
            "dh_over_rd": dh / rd,
            "dv_over_rd": 0.0,
            "f_ap": 0.0,
        }

    chi = _comoving_dimensionless_gl16(z, om, ol)
    dm = (C_KMS / h0) * chi
    dv = math.pow(z, 1.0 / 3.0) * math.pow(dm, 2.0 / 3.0) * math.pow(dh, 1.0 / 3.0)
    f_ap = ez * chi

    return {
        "dm_over_rd": dm / rd,
        "dh_over_rd": dh / rd,
        "dv_over_rd": dv / rd,
        "f_ap": f_ap,
    }
