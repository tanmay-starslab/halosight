"""Pure-Python galaxy-cluster ICM & hydrostatic mass-scaling utilities for HaloSight.

Zero-dependency, offline utilities implementing canonical intracluster medium
(ICM) and galaxy-cluster mass-observable scaling relations without requiring
``astropy`` or ``scipy``:

- **Hydrostatic equilibrium enclosed mass** :math:`M_{\\mathrm{HSE}}(<r)` from
  radial electron-density and temperature logarithmic slopes (Sarazin 1988).
- **Overdensity radius** :math:`R_{500c}(M_{500c}, z)` in physical kpc for flat
  :math:`\\Lambda`CDM cosmology.
- **Evrard et al. (2008)** dark-matter virial velocity-dispersion scaling
  :math:`\\sigma_{\\mathrm{DM}}(M_{200c}, z)`.
- **Arnaud et al. (2010)** universal ICM generalized-NFW (gNFW) pressure
  profile :math:`\\mathbb{P}(x)` for :math:`x = r / R_{500c}`.
- **Self-similar cluster temperature scaling** :math:`T_{500}(M_{500c}, z)`
  scaling as :math:`[E(z) M_{500c}]^{2/3}` (Kaiser 1986; Vikhlinin et al. 2009).

All physical constants follow CODATA 2018 / SI 2019 and IAU 2012/2015
conventions, matching ``cgs_client.units`` and ``cgs_client.cosmology_utils``.
Default cosmological parameters follow flat Planck 2018
(Planck Collaboration VI 2020, Table 2, TT,TE,EE+lowE+lensing+BAO):
:math:`H_0 = 67.66\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`,
:math:`\\Omega_m = 0.3111`, :math:`\\Omega_\\Lambda = 0.6889`.

References
----------
- Kaiser, N. (1986), MNRAS, 222, 323 (self-similar cluster scaling relations).
- Sarazin, C. L. (1988), *X-Ray Emission from Clusters of Galaxies*
  (Cambridge University Press; spherical hydrostatic equilibrium).
- Nagai, D., Kravtsov, A. V., & Vikhlinin, A. (2007), ApJ, 668, 1
  (generalized-NFW ICM pressure profile).
- Evrard, A. E., et al. (2008), ApJ, 672, 122, Table 3
  (virial scaling of massive dark-matter halos).
- Vikhlinin, A., et al. (2009), ApJ, 692, 1033 (Chandra cluster cosmology
  and :math:`M_{500}`–:math:`T_X` scaling).
- Arnaud, M., et al. (2010), A&A, 517, A92, Eqs. 11–12
  (REXCESS universal galaxy-cluster pressure profile).
- Planck Collaboration VI (2020), A&A, 641, A6 (Planck 2018 cosmology).
"""

from __future__ import annotations

import math
import numbers
from typing import Any

__all__ = [
    "ARNAUD10_ALPHA",
    "ARNAUD10_BETA",
    "ARNAUD10_C500",
    "ARNAUD10_GAMMA",
    "ARNAUD10_P0",
    "AU_CM",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_MU_ICM",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "EVRARD08_ALPHA",
    "EVRARD08_SIGMA_DM15_KMS",
    "EV_ERG",
    "GM_SUN_CGS",
    "G_KPC_KMS2_MSUN",
    "KEV_ERG",
    "KPC_CM",
    "MP_G",
    "PC_CM",
    "arnaud10_universal_pressure_gnfw",
    "evrard08_velocity_dispersion_kms",
    "hydrostatic_mass_msun",
    "r500c_kpc",
    "self_similar_t500_kev",
]

#: Default Planck 2018 Hubble constant [km s^-1 Mpc^-1] (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_H0_KMS_MPC: float = 67.66

#: Default Planck 2018 matter density parameter.
DEFAULT_OMEGA_M: float = 0.3111

#: Default Planck 2018 dark energy density parameter (1 - Omega_m).
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Default mean molecular weight for fully ionized primordial ICM gas (X=0.76, Y=0.24).
DEFAULT_MU_ICM: float = 0.59

#: Exact electron-volt [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact kiloelectron-volt [erg] (10^3 eV).
KEV_ERG: float = 1.0e3 * EV_ERG

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA),
#: matching ``cgs_client.cosmology_utils.G_KPC_KMS2_MSUN``.
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Evrard et al. (2008, ApJ, 672, 122, Table 3) normalization sigma_DM,15 [km s^-1].
EVRARD08_SIGMA_DM15_KMS: float = 1082.9

#: Evrard et al. (2008, ApJ, 672, 122, Table 3) virial scaling slope alpha.
EVRARD08_ALPHA: float = 0.3361

#: Arnaud et al. (2010, A&A, 517, A92, Eq. 12) universal gNFW normalization P_0 (h_70 = 1).
ARNAUD10_P0: float = 8.403

#: Arnaud et al. (2010, A&A, 517, A92, Eq. 12) concentration parameter c_500.
ARNAUD10_C500: float = 1.177

#: Arnaud et al. (2010, A&A, 517, A92, Eq. 12) inner slope gamma.
ARNAUD10_GAMMA: float = 0.3081

#: Arnaud et al. (2010, A&A, 517, A92, Eq. 12) intermediate transition slope alpha.
ARNAUD10_ALPHA: float = 1.0510

#: Arnaud et al. (2010, A&A, 517, A92, Eq. 12) outer slope beta.
ARNAUD10_BETA: float = 5.4905

#: Flatness tolerance |Omega_m + Omega_Lambda - 1| matching ``cgs_client.cosmology_utils``.
_FLATNESS_TOL: float = 1.0e-3

#: Log-space fallback threshold for (c_500 * x)^alpha to prevent float64 overflow/underflow.
_GNFW_LOG_THRESHOLD: float = 300.0

#: Conversion factor (1 km/s)^2 in cm^2 s^-2.
_KMS2_TO_CM2S2: float = 1.0e10


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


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


def _validate_flat_cosmology(
    redshift: float,
    h0_kms_mpc: float,
    omega_m: float,
    omega_lambda: float,
) -> tuple[float, float, float, float]:
    z_val = _validate_non_negative(redshift, "redshift")
    h0_val = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_non_negative(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    if om + ol <= 0.0:
        raise ValueError("omega_m + omega_lambda must be strictly positive")
    if abs((om + ol) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m + omega_lambda - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m={om!r}, omega_lambda={ol!r} (sum={om + ol!r})"
        )
    return z_val, h0_val, om, ol


def _hubble_e_flat(z_val: float, om: float, ol: float) -> float:
    zp1 = 1.0 + z_val
    return math.sqrt(om * zp1 * zp1 * zp1 + ol)


def hydrostatic_mass_msun(
    r_kpc: float,
    temp_kev: float,
    dln_ne_dln_r: float,
    dln_t_dln_r: float,
    *,
    mu: float = DEFAULT_MU_ICM,
) -> float:
    """Spherical hydrostatic equilibrium enclosed mass :math:`M_{\\mathrm{HSE}}(<r)`.

    Evaluates the standard spherical hydrostatic equilibrium mass estimator for
    an ideal intracluster plasma (Sarazin 1988):

    .. math::
        M_{\\mathrm{HSE}}(<r) = -\\frac{k_B T(r)\\,r}{G \\mu m_p}
        \\left(\\frac{d\\ln n_e}{d\\ln r} + \\frac{d\\ln T}{d\\ln r}\\right)
        \\quad [M_\\odot].

    Hydrostatic balance against inward gravity requires a strictly negative
    radial thermal pressure gradient
    :math:`d\\ln P / d\\ln r = d\\ln n_e / d\\ln r + d\\ln T / d\\ln r < 0`.

    Parameters
    ----------
    r_kpc : float
        Clustercentric radius :math:`r` in physical kpc (:math:`> 0`).
    temp_kev : float
        ICM thermal temperature :math:`k_B T(r)` in keV (:math:`> 0`).
    dln_ne_dln_r : float
        Logarithmic radial electron-density slope :math:`d\\ln n_e / d\\ln r`.
    dln_t_dln_r : float
        Logarithmic radial temperature slope :math:`d\\ln T / d\\ln r`.
    mu : float, optional
        Mean molecular weight per gas particle (:math:`> 0`). Default is
        ``0.59`` for fully ionized primordial gas.

    Returns
    -------
    float
        Enclosed hydrostatic mass :math:`M_{\\mathrm{HSE}}(<r)` in solar masses
        (:math:`M_\\odot`).

    Raises
    ------
    ValueError
        If any input is non-finite or boolean, if ``r_kpc <= 0``,
        ``temp_kev <= 0``, ``mu <= 0``, or if the total pressure gradient
        ``dln_ne_dln_r + dln_t_dln_r >= 0``.
    """
    r_val = _validate_positive(r_kpc, "r_kpc")
    t_val = _validate_positive(temp_kev, "temp_kev")
    dln_ne = _require_finite_float(dln_ne_dln_r, "dln_ne_dln_r")
    dln_t = _require_finite_float(dln_t_dln_r, "dln_t_dln_r")
    mu_val = _validate_positive(mu, "mu")

    total_pressure_grad = dln_ne + dln_t
    if total_pressure_grad >= 0.0:
        raise ValueError(
            "total pressure gradient dln_ne_dln_r + dln_t_dln_r must be strictly negative "
            f"for hydrostatic equilibrium, got {total_pressure_grad!r}"
        )

    kt_erg = t_val * KEV_ERG
    r_cm = r_val * KPC_CM
    mass = -(kt_erg * r_cm) / (GM_SUN_CGS * mu_val * MP_G) * total_pressure_grad
    if not math.isfinite(mass):
        raise ValueError(f"hydrostatic_mass_msun overflowed to non-finite value {mass!r}")
    return mass


def r500c_kpc(
    m500c_msun: float,
    redshift: float = 0.0,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Overdensity radius :math:`R_{500c}` in physical kpc.

    Computes the spherical radius enclosing a mean matter density of
    :math:`500\\,\\rho_{\\mathrm{crit}}(z)` in a flat :math:`\\Lambda`CDM
    universe:

    .. math::
        R_{500c} = \\left(\\frac{3 M_{500c}}
        {4\\pi \\cdot 500\\,\\rho_{\\mathrm{crit}}(z)}\\right)^{1/3},
        \\qquad
        \\rho_{\\mathrm{crit}}(z) = \\frac{3 H(z)^2}{8\\pi G}.

    Parameters
    ----------
    m500c_msun : float
        Cluster mass :math:`M_{500c}` enclosed within :math:`R_{500c}` in
        :math:`M_\\odot` (:math:`> 0`).
    redshift : float, optional
        Cluster cosmological redshift :math:`z \\ge 0`. Default is ``0.0``.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (:math:`> 0`). Default is ``67.66`` (Planck 2018).
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`. Default
        is ``0.3111`` (Planck 2018).
    omega_lambda : float, optional
        Present-day dark energy density parameter :math:`\\Omega_\\Lambda \\ge 0`
        satisfying flat :math:`\\Lambda`CDM
        (:math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`). Default is
        ``0.6889`` (Planck 2018).

    Returns
    -------
    float
        Physical overdensity radius :math:`R_{500c}` in kpc.
    """
    mass = _validate_positive(m500c_msun, "m500c_msun")
    z_val, h0_val, om, ol = _validate_flat_cosmology(redshift, h0_kms_mpc, omega_m, omega_lambda)
    e_z = _hubble_e_flat(z_val, om, ol)
    h_kms_kpc = (h0_val * e_z) * 1.0e-3
    rho_crit_msun_kpc3 = (3.0 * h_kms_kpc * h_kms_kpc) / (8.0 * math.pi * G_KPC_KMS2_MSUN)
    return math.pow((3.0 * mass) / (4.0 * math.pi * 500.0 * rho_crit_msun_kpc3), 1.0 / 3.0)


def evrard08_velocity_dispersion_kms(
    m200c_msun: float,
    redshift: float = 0.0,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Evrard et al. (2008) dark-matter virial velocity dispersion :math:`\\sigma_{\\mathrm{DM}}`.

    Evaluates the one-dimensional dark-matter velocity dispersion scaling
    calibrated from cosmological N-body simulations by Evrard et al.
    (2008, ApJ, 672, 122, Table 3):

    .. math::
        \\sigma_{\\mathrm{DM}} = 1082.9
        \\left(\\frac{h(z)\\,M_{200c}}{10^{15}\\,M_\\odot}\\right)^{0.3361}
        \\quad [\\mathrm{km\\,s^{-1}}],

    where :math:`h(z) = H(z) / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}})
    = (H_0 / 100)\\,E(z)`.

    Parameters
    ----------
    m200c_msun : float
        Halo mass :math:`M_{200c}` in :math:`M_\\odot` (:math:`> 0`).
    redshift : float, optional
        Cluster cosmological redshift :math:`z \\ge 0`. Default is ``0.0``.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (:math:`> 0`). Default is ``67.66`` (Planck 2018).
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`. Default
        is ``0.3111`` (Planck 2018).
    omega_lambda : float, optional
        Present-day dark energy density parameter :math:`\\Omega_\\Lambda \\ge 0`
        satisfying flat :math:`\\Lambda`CDM. Default is ``0.6889`` (Planck 2018).

    Returns
    -------
    float
        One-dimensional dark-matter velocity dispersion :math:`\\sigma_{\\mathrm{DM}}`
        in :math:`\\mathrm{km\\,s^{-1}}`.
    """
    mass = _validate_positive(m200c_msun, "m200c_msun")
    z_val, h0_val, om, ol = _validate_flat_cosmology(redshift, h0_kms_mpc, omega_m, omega_lambda)
    h_z = (h0_val / 100.0) * _hubble_e_flat(z_val, om, ol)
    return EVRARD08_SIGMA_DM15_KMS * math.pow((h_z * mass) / 1.0e15, EVRARD08_ALPHA)


def arnaud10_universal_pressure_gnfw(
    x: float,
    *,
    p0: float = ARNAUD10_P0,
    c500: float = ARNAUD10_C500,
    gamma: float = ARNAUD10_GAMMA,
    alpha: float = ARNAUD10_ALPHA,
    beta: float = ARNAUD10_BETA,
) -> float:
    """Arnaud et al. (2010) universal ICM generalized-NFW pressure profile :math:`\\mathbb{P}(x)`.

    Evaluates the dimensionless generalized-NFW (gNFW) ICM thermal pressure
    profile (Nagai, Kravtsov & Vikhlinin 2007; Arnaud et al. 2010, A&A, 517,
    A92, Eqs. 11–12):

    .. math::
        \\mathbb{P}(x) = \\frac{P_0}
        {(c_{500} x)^\\gamma \\left[1 + (c_{500} x)^\\alpha\\right]^{(\\beta - \\gamma)/\\alpha}},
        \\qquad x = \\frac{r}{R_{500c}} > 0.

    Default parameters correspond to the REXCESS universal pressure profile
    (:math:`P_0 = 8.403`, :math:`c_{500} = 1.177`, :math:`\\gamma = 0.3081`,
    :math:`\\alpha = 1.0510`, :math:`\\beta = 5.4905`, for :math:`h_{70} = 1`).

    Parameters
    ----------
    x : float
        Dimensionless radius :math:`x = r / R_{500c} > 0`.
    p0 : float, optional
        Dimensionless pressure normalization :math:`P_0 > 0`. Default is ``8.403``.
    c500 : float, optional
        Concentration parameter :math:`c_{500} > 0`. Default is ``1.177``.
    gamma : float, optional
        Inner logarithmic slope :math:`\\gamma \\ge 0`. Default is ``0.3081``.
    alpha : float, optional
        Intermediate transition sharpness :math:`\\alpha > 0`. Default is ``1.0510``.
    beta : float, optional
        Outer logarithmic slope :math:`\\beta > 0`. Default is ``5.4905``.

    Returns
    -------
    float
        Dimensionless universal pressure profile value :math:`\\mathbb{P}(x) > 0`.
    """
    x_val = _validate_positive(x, "x")
    p0_val = _validate_positive(p0, "p0")
    c500_val = _validate_positive(c500, "c500")
    gamma_val = _validate_non_negative(gamma, "gamma")
    alpha_val = _validate_positive(alpha, "alpha")
    beta_val = _validate_positive(beta, "beta")

    y = c500_val * x_val
    log_y = math.log(y)
    a_log_y = alpha_val * log_y
    outer_exp = (beta_val - gamma_val) / alpha_val

    if abs(a_log_y) < _GNFW_LOG_THRESHOLD:
        try:
            y_gamma = math.pow(y, gamma_val)
            bracket = math.pow(1.0 + math.pow(y, alpha_val), outer_exp)
            denom = y_gamma * bracket
            if denom > 0.0 and math.isfinite(denom):
                result = p0_val / denom
                if math.isfinite(result):
                    return result
        except OverflowError:
            pass

    if a_log_y > 700.0:
        log_one_plus_ya = a_log_y
    elif a_log_y < -700.0:
        log_one_plus_ya = 0.0
    elif a_log_y > 0.0:
        log_one_plus_ya = a_log_y + math.log1p(math.exp(-a_log_y))
    else:
        log_one_plus_ya = math.log1p(math.exp(a_log_y))

    log_p = math.log(p0_val) - gamma_val * log_y - outer_exp * log_one_plus_ya
    try:
        result = math.exp(log_p)
    except OverflowError as exc:
        raise ValueError(
            f"arnaud10_universal_pressure_gnfw overflowed at x={x!r} (log P={log_p!r})"
        ) from exc
    if not math.isfinite(result):
        raise ValueError(f"arnaud10_universal_pressure_gnfw produced non-finite value {result!r}")
    return result


def self_similar_t500_kev(
    m500c_msun: float,
    redshift: float = 0.0,
    *,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Self-similar virial ICM temperature :math:`k_B T_{500}` in keV.

    Evaluates the self-similar gravitational virial temperature at
    :math:`R_{500c}` (Kaiser 1986; Vikhlinin et al. 2009):

    .. math::
        k_B T_{500} = \\frac{G M_{500c} \\mu m_p}{2 R_{500c}(M_{500c}, z)}
        \\propto \\left[E(z)\\,M_{500c}\\right]^{2/3}
        \\quad [\\mathrm{keV}],

    assuming fully ionized primordial ICM gas (:math:`\\mu = 0.59`).

    Parameters
    ----------
    m500c_msun : float
        Cluster mass :math:`M_{500c}` in :math:`M_\\odot` (:math:`> 0`).
    redshift : float, optional
        Cluster cosmological redshift :math:`z \\ge 0`. Default is ``0.0``.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (:math:`> 0`). Default is ``67.66`` (Planck 2018).
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`. Default
        is ``0.3111`` (Planck 2018).
    omega_lambda : float, optional
        Present-day dark energy density parameter :math:`\\Omega_\\Lambda \\ge 0`
        satisfying flat :math:`\\Lambda`CDM. Default is ``0.6889`` (Planck 2018).

    Returns
    -------
    float
        Self-similar ICM virial temperature :math:`k_B T_{500}` in keV.
    """
    mass = _validate_positive(m500c_msun, "m500c_msun")
    r500 = r500c_kpc(
        mass,
        redshift,
        h0_kms_mpc=h0_kms_mpc,
        omega_m=omega_m,
        omega_lambda=omega_lambda,
    )
    v500_kms2 = (G_KPC_KMS2_MSUN * mass) / r500
    kt_erg = 0.5 * DEFAULT_MU_ICM * MP_G * (v500_kms2 * _KMS2_TO_CM2S2)
    return kt_erg / KEV_ERG
