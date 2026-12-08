"""Pure-Python X-ray galaxy cluster scaling relations and hydrostatic mass utilities.

Zero-dependency, offline utilities implementing canonical X-ray galaxy cluster
mass–observable scaling relations, the isothermal :math:`\\beta`-model
hydrostatic equilibrium mass estimator, and the X-ray–Sunyaev-Zel'dovich
(:math:`Y_{\\mathrm{SZ}}`–:math:`Y_X`) calibration without requiring
``astropy`` or ``scipy``:

- **Flat :math:`\\Lambda`CDM expansion factor** :math:`E(z) = \\sqrt{\\Omega_m (1+z)^3 + \\Omega_\\Lambda}`.
- **Vikhlinin et al. (2009)** Chandra :math:`M_{500}`–:math:`T_X` and
  :math:`M_{500}`–:math:`Y_X` scaling relations (ApJ 692, 1033, Table 3).
- **Kravtsov, Vikhlinin & Nagai (2006)** low-scatter X-ray mass proxy
  :math:`Y_X = M_{\\mathrm{gas}} T_X` (ApJ 650, 128).
- **Cavaliere & Fusco-Femiano (1976)** isothermal :math:`\\beta`-model
  hydrostatic equilibrium mass :math:`M_{\\mathrm{HSE}}(<r)` (A&A 49, 137).
- **Pratt et al. (2009)** REXCESS Malmquist-corrected bolometric
  :math:`L_X`–:math:`T_X` scaling relation (A&A 498, 361).
- **Arnaud et al. (2010)** REXCESS :math:`Y_{\\mathrm{SZ}} D_A^2`–:math:`Y_X`
  scaling calibration (A&A 517, A92, Eq. 17).

All physical constants follow CODATA 2018 / SI 2019 exact CGS values and
IAU 2012/2015 astronomical definitions.

References
----------
- Cavaliere, A., & Fusco-Femiano, R. (1976), A&A, 49, 137
  (isothermal :math:`\\beta`-model for X-ray surface brightness and hydrostatic mass).
- Kravtsov, A. V., Vikhlinin, A., & Nagai, D. (2006), ApJ, 650, 128
  (the :math:`Y_X = M_{\\mathrm{gas}} T_X` low-scatter cluster mass proxy).
- Vikhlinin, A., et al. (2009), ApJ, 692, 1033, Table 3
  (Chandra cluster cosmology: :math:`M_{500}`–:math:`T_X` and :math:`M_{500}`–:math:`Y_X`).
- Pratt, G. W., et al. (2009), A&A, 498, 361, Table 2
  (REXCESS Malmquist-corrected bolometric :math:`L_X`–:math:`T_X` scaling relation).
- Arnaud, M., et al. (2010), A&A, 517, A92, Eq. 17
  (universal galaxy-cluster pressure profile and :math:`Y_{\\mathrm{SZ}} D_A^2 / (C_{\\mathrm{XSZ}} Y_X)`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ARNAUD10_C_XSZ_MPC2_PER_MSUN_KEV",
    "ARNAUD10_Y_SZ_TO_YX_RATIO",
    "AU_CM",
    "DEFAULT_BETA",
    "DEFAULT_H",
    "DEFAULT_MU_ICM",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "EV_ERG",
    "GM_SUN_CGS",
    "KEV_ERG",
    "KPC_CM",
    "MP_G",
    "PC_CM",
    "PRATT09_LX_NORM_ERG_S",
    "PRATT09_LX_TX_PIVOT_KEV",
    "PRATT09_LX_TX_SLOPE",
    "VIKHLININ09_MT_ALPHA",
    "VIKHLININ09_MT_M0_MSUN_H_INV",
    "VIKHLININ09_MT_TX_PIVOT_KEV",
    "VIKHLININ09_MYX_ALPHA",
    "VIKHLININ09_MYX_M0_MSUN_H_HALF",
    "VIKHLININ09_MYX_PIVOT_MSUN_KEV",
    "BetaModelProfile",
    "ClusterCosmology",
    "ClusterXRaySummary",
    "ez_flat_lcdm",
    "hydrostatic_beta_model_mass_msun",
    "kravtsov06_yx_msun_kev",
    "pratt09_lx_from_tx_erg_s",
    "summarize_cluster_xray",
    "sz_y_from_yx_mpc2",
    "vikhlinin09_m500_from_tx_msun",
    "vikhlinin09_m500_from_yx_msun",
]

# ---------------------------------------------------------------------------
# Fundamental & astronomical constants (CODATA 2018 / SI 2019 / IAU 2012-2015)
# ---------------------------------------------------------------------------

#: Exact electron-volt [erg] (SI 2019 / CODATA 2018).
EV_ERG: float = 1.602_176_634e-12

#: Exact kiloelectron-volt [erg] (10^3 eV).
KEV_ERG: float = 1.0e3 * EV_ERG

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Nominal solar mass parameter (GM)_sun^N [cm^3 s^-2] (IAU 2015 Resolution B3).
GM_SUN_CGS: float = 1.327_124_4e26

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

# ---------------------------------------------------------------------------
# Default cosmological & ICM parameters (Vikhlinin et al. 2009 baseline)
# ---------------------------------------------------------------------------

#: Default dimensionless Hubble parameter h = H_0 / (100 km s^-1 Mpc^-1).
DEFAULT_H: float = 0.72

#: Default flat-LCDM matter density parameter.
DEFAULT_OMEGA_M: float = 0.30

#: Default flat-LCDM dark-energy density parameter.
DEFAULT_OMEGA_LAMBDA: float = 0.70

#: Default isothermal beta-model slope parameter.
DEFAULT_BETA: float = 0.67

#: Default mean molecular weight for fully ionized primordial ICM gas.
DEFAULT_MU_ICM: float = 0.59

# ---------------------------------------------------------------------------
# Published scaling-relation constants
# ---------------------------------------------------------------------------

#: Vikhlinin et al. (2009, Table 3, free-slope fit) M_500-T_X normalization M_0 [h^-1 M_sun].
VIKHLININ09_MT_M0_MSUN_H_INV: float = 3.02e14

#: Vikhlinin et al. (2009, Table 3, free-slope fit) M_500-T_X power-law slope alpha.
VIKHLININ09_MT_ALPHA: float = 1.53

#: Vikhlinin et al. (2009, Table 3) M_500-T_X pivot temperature [keV].
VIKHLININ09_MT_TX_PIVOT_KEV: float = 5.0

#: Vikhlinin et al. (2009, Table 3) M_500-Y_X normalization M_0 [h^(1/2) M_sun].
VIKHLININ09_MYX_M0_MSUN_H_HALF: float = 5.77e14

#: Vikhlinin et al. (2009, Table 3) M_500-Y_X power-law slope alpha.
VIKHLININ09_MYX_ALPHA: float = 0.57

#: Vikhlinin et al. (2009, Table 3) M_500-Y_X pivot Y_X [M_sun keV].
VIKHLININ09_MYX_PIVOT_MSUN_KEV: float = 3.0e14

#: Pratt et al. (2009, A&A 498, 361) REXCESS Malmquist-corrected L_bol-T_X
#: normalization at T_X = 5 keV [erg s^-1].
PRATT09_LX_NORM_ERG_S: float = 6.07e44

#: Pratt et al. (2009, A&A 498, 361) L_X-T_X pivot temperature [keV].
PRATT09_LX_TX_PIVOT_KEV: float = 5.0

#: Pratt et al. (2009, A&A 498, 361) Malmquist-corrected L_bol-T_X slope.
PRATT09_LX_TX_SLOPE: float = 2.70

#: Arnaud et al. (2010, A&A 517, A92, Eq. 17) conversion factor
#: C_XSZ = (sigma_T / (m_e c^2)) * (1 / (mu_e m_p)) [Mpc^2 (M_sun keV)^-1].
ARNAUD10_C_XSZ_MPC2_PER_MSUN_KEV: float = 1.416e-19

#: Arnaud et al. (2010, A&A 517, A92, Eq. 17) universal ratio
#: Y_SZ D_A^2 / (C_XSZ Y_X) for the REXCESS universal pressure profile.
ARNAUD10_Y_SZ_TO_YX_RATIO: float = 0.924


# ---------------------------------------------------------------------------
# Strict input validators
# ---------------------------------------------------------------------------


def _is_bool_like(value: Any) -> bool:
    """Return True if *value* is a Python ``bool`` or NumPy-like ``bool_``."""
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    """Coerce *value* to a finite ``float``, rejecting booleans and non-reals."""
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(
            f"{name} must be a finite real number, got {type(value).__name__}"
        )
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    """Validate that *value* is a finite strictly positive real number."""
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    """Validate that *value* is a finite non-negative real number."""
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_flat_omega_m(omega_m: Any) -> float:
    """Validate ``omega_m`` for a flat LCDM universe (0 < omega_m <= 1)."""
    om = _validate_positive(omega_m, "omega_m")
    if om > 1.0:
        raise ValueError(
            f"omega_m must be in (0, 1] for flat LCDM, got {omega_m!r}"
        )
    return om


# ---------------------------------------------------------------------------
# Frozen dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ClusterCosmology:
    """Flat :math:`\\Lambda`CDM cosmological parameters for cluster scaling relations.

    Attributes
    ----------
    h : float
        Dimensionless Hubble parameter :math:`h = H_0 / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}})`.
    omega_m : float
        Present-day matter density parameter :math:`\\Omega_m \\ge 0`.
    omega_lambda : float
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.
    """

    h: float = DEFAULT_H
    omega_m: float = DEFAULT_OMEGA_M
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA

    def __post_init__(self) -> None:
        h_val = _validate_positive(self.h, "h")
        om_val = _validate_non_negative(self.omega_m, "omega_m")
        ol_val = _validate_non_negative(self.omega_lambda, "omega_lambda")
        if om_val + ol_val <= 0.0:
            raise ValueError(
                "omega_m + omega_lambda must be strictly positive"
            )
        object.__setattr__(self, "h", h_val)
        object.__setattr__(self, "omega_m", om_val)
        object.__setattr__(self, "omega_lambda", ol_val)

    def ez(self, redshift: float) -> float:
        """Evaluate :math:`E(z) = H(z) / H_0` at *redshift*."""
        return ez_flat_lcdm(
            redshift,
            omega_m=self.omega_m,
            omega_lambda=self.omega_lambda,
        )


@dataclass(frozen=True)
class BetaModelProfile:
    """Isothermal :math:`\\beta`-model ICM profile (Cavaliere & Fusco-Femiano 1976).

    Attributes
    ----------
    temp_kev : float
        Isothermal ICM gas temperature :math:`k_B T` [keV].
    r_core_kpc : float
        Core radius :math:`r_c` [kpc].
    beta : float
        Slope parameter :math:`\\beta` of the gas density profile
        :math:`n_e(r) = n_{e,0} [1 + (r/r_c)^2]^{-3\\beta/2}` (default ``0.67``).
    mu : float
        Mean molecular weight per particle (default ``0.59`` for fully ionized ICM).
    """

    temp_kev: float
    r_core_kpc: float
    beta: float = DEFAULT_BETA
    mu: float = DEFAULT_MU_ICM

    def __post_init__(self) -> None:
        t_val = _validate_positive(self.temp_kev, "temp_kev")
        rc_val = _validate_positive(self.r_core_kpc, "r_core_kpc")
        b_val = _validate_positive(self.beta, "beta")
        mu_val = _validate_positive(self.mu, "mu")
        object.__setattr__(self, "temp_kev", t_val)
        object.__setattr__(self, "r_core_kpc", rc_val)
        object.__setattr__(self, "beta", b_val)
        object.__setattr__(self, "mu", mu_val)

    def mass_msun(self, r_kpc: float) -> float:
        """Return enclosed hydrostatic equilibrium mass :math:`M_{\\mathrm{HSE}}(<r)` [M_sun]."""
        return hydrostatic_beta_model_mass_msun(
            r_kpc,
            self.temp_kev,
            self.r_core_kpc,
            beta=self.beta,
            mu=self.mu,
        )


@dataclass(frozen=True)
class ClusterXRaySummary:
    """Combined X-ray and SZ scaling-relation observables for a galaxy cluster.

    Attributes
    ----------
    tx_kev : float
        Core-excised X-ray spectroscopic temperature :math:`T_X` [keV].
    m_gas_msun : float
        ICM gas mass within :math:`R_{500}` [M_sun].
    redshift : float
        Cluster redshift :math:`z`.
    ez : float
        Dimensionless Hubble expansion factor :math:`E(z)`.
    yx_msun_kev : float
        Kravtsov et al. (2006) X-ray mass proxy :math:`Y_X = M_{\\mathrm{gas}} T_X` [M_sun keV].
    m500_from_tx_msun : float
        Vikhlinin et al. (2009) :math:`M_{500}` estimated from :math:`T_X` [M_sun].
    m500_from_yx_msun : float
        Vikhlinin et al. (2009) :math:`M_{500}` estimated from :math:`Y_X` [M_sun].
    lx_bol_erg_s : float
        Pratt et al. (2009) Malmquist-corrected bolometric X-ray luminosity [erg s^-1].
    y_sz_da2_mpc2 : float
        Arnaud et al. (2010) integrated Compton-Y parameter :math:`Y_{\\mathrm{SZ}} D_A^2` [Mpc^2].
    """

    tx_kev: float
    m_gas_msun: float
    redshift: float
    ez: float
    yx_msun_kev: float
    m500_from_tx_msun: float
    m500_from_yx_msun: float
    lx_bol_erg_s: float
    y_sz_da2_mpc2: float


# ---------------------------------------------------------------------------
# Core physical functions
# ---------------------------------------------------------------------------


def ez_flat_lcdm(
    redshift: float,
    *,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Compute the dimensionless Hubble expansion factor :math:`E(z) = H(z)/H_0`.

    In a flat :math:`\\Lambda`CDM cosmology (neglecting radiation):

    .. math::

        E(z) = \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_\\Lambda}

    Returns exact ``1.0`` at :math:`z = 0` when :math:`\\Omega_m + \\Omega_\\Lambda = 1`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    omega_m : float, optional
        Present-day matter density parameter :math:`\\Omega_m \\ge 0` (default ``0.30``).
    omega_lambda : float, optional
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`
        (default ``0.70``).

    Returns
    -------
    float
        Dimensionless Hubble expansion factor :math:`E(z)`.

    Raises
    ------
    ValueError
        If any input is non-finite, boolean, negative, or if
        :math:`\\Omega_m (1+z)^3 + \\Omega_\\Lambda \\le 0`.
    """
    z = _validate_non_negative(redshift, "redshift")
    om = _validate_non_negative(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    one_plus_z = 1.0 + z
    ez_sq = om * (one_plus_z * one_plus_z * one_plus_z) + ol
    if ez_sq <= 0.0 or not math.isfinite(ez_sq):
        raise ValueError(
            f"omega_m * (1 + z)^3 + omega_lambda must be finite and positive, got {ez_sq!r}"
        )
    return math.sqrt(ez_sq)


def kravtsov06_yx_msun_kev(m_gas_msun: float, tx_kev: float) -> float:
    """Compute the Kravtsov, Vikhlinin & Nagai (2006) X-ray mass proxy :math:`Y_X`.

    .. math::

        Y_X = M_{\\mathrm{gas}} T_X

    :math:`Y_X` is proportional to the total thermal energy of the ICM and
    exhibits remarkably low intrinsic scatter (~5–7%) with total cluster mass
    :math:`M_{500}`, even for unrelaxed/merging clusters (Kravtsov et al. 2006,
    ApJ 650, 128).

    Parameters
    ----------
    m_gas_msun : float
        ICM gas mass within :math:`R_{500}` [M_sun], strictly positive.
    tx_kev : float
        Core-excised X-ray spectroscopic temperature :math:`T_X` [keV],
        strictly positive.

    Returns
    -------
    float
        Cluster thermal energy proxy :math:`Y_X` [M_sun keV].

    Raises
    ------
    ValueError
        If *m_gas_msun* or *tx_kev* is not a finite strictly positive real number.
    """
    mg = _validate_positive(m_gas_msun, "m_gas_msun")
    tx = _validate_positive(tx_kev, "tx_kev")
    return mg * tx


def vikhlinin09_m500_from_tx_msun(
    tx_kev: float,
    *,
    redshift: float = 0.0,
    h: float = DEFAULT_H,
    omega_m: float = DEFAULT_OMEGA_M,
) -> float:
    """Estimate cluster total mass :math:`M_{500}` from X-ray temperature :math:`T_X`.

    Implements the Chandra :math:`M_{500}`–:math:`T_X` scaling relation of
    Vikhlinin et al. (2009, ApJ 692, 1033, Table 3):

    .. math::

        M_{500} = M_0 \\left(\\frac{T_X}{5\\,\\mathrm{keV}}\\right)^{\\alpha} E(z)^{-1}

    with :math:`M_0 = 3.02 \\times 10^{14} h^{-1}\\,M_\\odot` and
    :math:`\\alpha = 1.53` (the free-slope calibration in Table 3), assuming a
    flat :math:`\\Lambda`CDM cosmology with :math:`\\Omega_\\Lambda = 1 - \\Omega_m`.

    Parameters
    ----------
    tx_kev : float
        Core-excised X-ray spectroscopic temperature :math:`T_X` [keV],
        strictly positive.
    redshift : float, optional
        Cluster redshift :math:`z \\ge 0` (default ``0.0``).
    h : float, optional
        Dimensionless Hubble parameter :math:`h = H_0 / (100\\,\\mathrm{km\\,s^{-1}\\,Mpc^{-1}})`
        (default ``0.72``).
    omega_m : float, optional
        Flat-:math:`\\Lambda`CDM matter density parameter :math:`\\Omega_m \\in (0, 1]`
        (default ``0.30``).

    Returns
    -------
    float
        Total halo mass :math:`M_{500}` [M_sun].

    Raises
    ------
    ValueError
        If any parameter violates domain constraints or is boolean/non-finite.
    """
    tx = _validate_positive(tx_kev, "tx_kev")
    z = _validate_non_negative(redshift, "redshift")
    h_val = _validate_positive(h, "h")
    om = _validate_flat_omega_m(omega_m)

    ez = ez_flat_lcdm(z, omega_m=om, omega_lambda=1.0 - om)
    m0 = VIKHLININ09_MT_M0_MSUN_H_INV / h_val
    return (
        m0
        * math.pow(tx / VIKHLININ09_MT_TX_PIVOT_KEV, VIKHLININ09_MT_ALPHA)
        / ez
    )


def vikhlinin09_m500_from_yx_msun(
    yx_msun_kev: float,
    *,
    redshift: float = 0.0,
    h: float = DEFAULT_H,
    omega_m: float = DEFAULT_OMEGA_M,
) -> float:
    """Estimate cluster total mass :math:`M_{500}` from the :math:`Y_X` proxy.

    Implements the Chandra :math:`M_{500}`–:math:`Y_X` scaling relation of
    Vikhlinin et al. (2009, ApJ 692, 1033, Table 3):

    .. math::

        M_{500} = M_0 \\left(\\frac{Y_X}{3 \\times 10^{14}\\,M_\\odot\\,\\mathrm{keV}}\\right)^{\\alpha} E(z)^{-2/5}

    with :math:`M_0 = 5.77 \\times 10^{14} h^{1/2}\\,M_\\odot` and
    :math:`\\alpha = 0.57` (since :math:`M_{500} \\propto h^{-1}` while
    :math:`Y_X = M_{\\mathrm{gas}} T_X \\propto h^{-5/2}` gives
    :math:`M_0 \\propto h^{-1} / (h^{-5/2})^{3/5} = h^{1/2}`), assuming a flat
    :math:`\\Lambda`CDM cosmology with :math:`\\Omega_\\Lambda = 1 - \\Omega_m`.

    Parameters
    ----------
    yx_msun_kev : float
        X-ray thermal energy proxy :math:`Y_X = M_{\\mathrm{gas}} T_X` [M_sun keV],
        strictly positive.
    redshift : float, optional
        Cluster redshift :math:`z \\ge 0` (default ``0.0``).
    h : float, optional
        Dimensionless Hubble parameter :math:`h` (default ``0.72``).
    omega_m : float, optional
        Flat-:math:`\\Lambda`CDM matter density parameter :math:`\\Omega_m \\in (0, 1]`
        (default ``0.30``).

    Returns
    -------
    float
        Total halo mass :math:`M_{500}` [M_sun].

    Raises
    ------
    ValueError
        If any parameter violates domain constraints or is boolean/non-finite.
    """
    yx = _validate_positive(yx_msun_kev, "yx_msun_kev")
    z = _validate_non_negative(redshift, "redshift")
    h_val = _validate_positive(h, "h")
    om = _validate_flat_omega_m(omega_m)

    ez = ez_flat_lcdm(z, omega_m=om, omega_lambda=1.0 - om)
    m0 = VIKHLININ09_MYX_M0_MSUN_H_HALF * math.sqrt(h_val)
    return (
        m0
        * math.pow(yx / VIKHLININ09_MYX_PIVOT_MSUN_KEV, VIKHLININ09_MYX_ALPHA)
        * math.pow(ez, -0.4)
    )


def hydrostatic_beta_model_mass_msun(
    r_kpc: float,
    temp_kev: float,
    r_core_kpc: float,
    beta: float = DEFAULT_BETA,
    *,
    mu: float = DEFAULT_MU_ICM,
) -> float:
    """Compute enclosed hydrostatic mass for an isothermal :math:`\\beta`-model ICM.

    For an isothermal gas with density profile
    :math:`\\rho_{\\mathrm{gas}}(r) = \\rho_0 [1 + (r/r_c)^2]^{-3\\beta/2}`
    in spherical hydrostatic equilibrium (Cavaliere & Fusco-Femiano 1976,
    A&A 49, 137):

    .. math::

        M_{\\mathrm{HSE}}(<r) = \\frac{3 \\beta k_B T r}{\\mu m_p G}
        \\frac{(r / r_c)^2}{1 + (r / r_c)^2}

    In the inner core (:math:`r \\ll r_c`), :math:`M_{\\mathrm{HSE}}(<r) \\propto r^3`
    (constant-density core); at large radii (:math:`r \\gg r_c`),
    :math:`M_{\\mathrm{HSE}}(<r) \\propto r` (isothermal sphere).

    Parameters
    ----------
    r_kpc : float
        Cluster-centric radius :math:`r` [kpc], strictly positive.
    temp_kev : float
        Isothermal ICM gas temperature :math:`k_B T` [keV], strictly positive.
    r_core_kpc : float
        Beta-model core radius :math:`r_c` [kpc], strictly positive.
    beta : float, optional
        Beta-model density slope parameter :math:`\\beta > 0` (default ``0.67``).
    mu : float, optional
        Mean molecular weight per particle :math:`\\mu > 0` (default ``0.59``).

    Returns
    -------
    float
        Enclosed hydrostatic equilibrium mass :math:`M_{\\mathrm{HSE}}(<r)` [M_sun].

    Raises
    ------
    ValueError
        If any parameter is non-finite, boolean, or non-positive.
    """
    r_val = _validate_positive(r_kpc, "r_kpc")
    t_val = _validate_positive(temp_kev, "temp_kev")
    rc_val = _validate_positive(r_core_kpc, "r_core_kpc")
    beta_val = _validate_positive(beta, "beta")
    mu_val = _validate_positive(mu, "mu")

    # Overflow-safe evaluation of (r / r_c)^2 / (1 + (r / r_c)^2)
    if r_val >= rc_val:
        inv_x = rc_val / r_val
        profile_factor = 1.0 / (1.0 + inv_x * inv_x)
    else:
        x = r_val / rc_val
        x2 = x * x
        profile_factor = x2 / (1.0 + x2)

    kt_erg = t_val * KEV_ERG
    r_cm = r_val * KPC_CM
    prefactor_msun = (3.0 * beta_val * kt_erg * r_cm) / (
        mu_val * MP_G * GM_SUN_CGS
    )
    return prefactor_msun * profile_factor


def pratt09_lx_from_tx_erg_s(
    tx_kev: float,
    *,
    redshift: float = 0.0,
    omega_m: float = DEFAULT_OMEGA_M,
) -> float:
    """Compute bolometric X-ray luminosity :math:`L_X` from :math:`T_X` (Pratt et al. 2009).

    Implements the REXCESS Malmquist-bias-corrected bolometric
    :math:`L_X`–:math:`T_X` scaling relation of Pratt et al. (2009, A&A 498, 361):

    .. math::

        L_X = 6.07 \\times 10^{44}\\, E(z)
        \\left(\\frac{T_X}{5\\,\\mathrm{keV}}\\right)^{2.70}\\;\\mathrm{erg\\,s^{-1}}

    assuming a flat :math:`\\Lambda`CDM cosmology with
    :math:`\\Omega_\\Lambda = 1 - \\Omega_m`.

    Parameters
    ----------
    tx_kev : float
        Core-excised X-ray spectroscopic temperature :math:`T_X` [keV],
        strictly positive.
    redshift : float, optional
        Cluster redshift :math:`z \\ge 0` (default ``0.0``).
    omega_m : float, optional
        Flat-:math:`\\Lambda`CDM matter density parameter :math:`\\Omega_m \\in (0, 1]`
        (default ``0.30``).

    Returns
    -------
    float
        Bolometric X-ray luminosity :math:`L_X` [erg s^-1].

    Raises
    ------
    ValueError
        If any parameter violates domain constraints or is boolean/non-finite.
    """
    tx = _validate_positive(tx_kev, "tx_kev")
    z = _validate_non_negative(redshift, "redshift")
    om = _validate_flat_omega_m(omega_m)

    ez = ez_flat_lcdm(z, omega_m=om, omega_lambda=1.0 - om)
    return (
        PRATT09_LX_NORM_ERG_S
        * ez
        * math.pow(tx / PRATT09_LX_TX_PIVOT_KEV, PRATT09_LX_TX_SLOPE)
    )


def sz_y_from_yx_mpc2(
    yx_msun_kev: float,
    *,
    c_xsz: float = ARNAUD10_C_XSZ_MPC2_PER_MSUN_KEV,
    y_ratio: float = ARNAUD10_Y_SZ_TO_YX_RATIO,
) -> float:
    """Convert X-ray :math:`Y_X` to integrated Sunyaev-Zel'dovich signal :math:`Y_{\\mathrm{SZ}} D_A^2`.

    Implements the REXCESS calibration of Arnaud et al. (2010, A&A 517, A92, Eq. 17):

    .. math::

        Y_{\\mathrm{SZ}} D_A^2 = Y_{\\mathrm{ratio}}\\, C_{\\mathrm{XSZ}}\\, Y_X

    where

    .. math::

        C_{\\mathrm{XSZ}} = \\frac{\\sigma_T}{m_e c^2} \\frac{1}{\\mu_e m_p}
        \\approx 1.416 \\times 10^{-19}\\,\\mathrm{Mpc^2\\,(M_\\odot\\,keV)^{-1}}

    and :math:`Y_{\\mathrm{ratio}} = 0.924` accounts for the ratio of
    mass-weighted to spectroscopic X-ray temperature in the universal pressure
    profile.

    Parameters
    ----------
    yx_msun_kev : float
        X-ray thermal energy proxy :math:`Y_X = M_{\\mathrm{gas}} T_X` [M_sun keV],
        strictly positive.
    c_xsz : float, optional
        Physical conversion constant :math:`C_{\\mathrm{XSZ}}` [Mpc^2 (M_sun keV)^-1],
        strictly positive (default ``1.416e-19``).
    y_ratio : float, optional
        Dimensionless calibration ratio :math:`Y_{\\mathrm{SZ}} D_A^2 / (C_{\\mathrm{XSZ}} Y_X)`,
        strictly positive (default ``0.924``).

    Returns
    -------
    float
        Intrinsic integrated Compton-Y parameter :math:`Y_{\\mathrm{SZ}} D_A^2` [Mpc^2].

    Raises
    ------
    ValueError
        If any parameter is non-finite, boolean, or non-positive.
    """
    yx = _validate_positive(yx_msun_kev, "yx_msun_kev")
    cx = _validate_positive(c_xsz, "c_xsz")
    yr = _validate_positive(y_ratio, "y_ratio")
    return yr * cx * yx


def summarize_cluster_xray(
    tx_kev: float,
    m_gas_msun: float,
    *,
    redshift: float = 0.0,
    h: float = DEFAULT_H,
    omega_m: float = DEFAULT_OMEGA_M,
    c_xsz: float = ARNAUD10_C_XSZ_MPC2_PER_MSUN_KEV,
    y_ratio: float = ARNAUD10_Y_SZ_TO_YX_RATIO,
) -> ClusterXRaySummary:
    """Build a :class:`ClusterXRaySummary` combining all cluster scaling relations.

    Parameters
    ----------
    tx_kev : float
        Core-excised X-ray spectroscopic temperature :math:`T_X` [keV].
    m_gas_msun : float
        ICM gas mass within :math:`R_{500}` [M_sun].
    redshift : float, optional
        Cluster redshift :math:`z \\ge 0` (default ``0.0``).
    h : float, optional
        Dimensionless Hubble parameter :math:`h` (default ``0.72``).
    omega_m : float, optional
        Flat-:math:`\\Lambda`CDM matter density parameter :math:`\\Omega_m \\in (0, 1]`
        (default ``0.30``).
    c_xsz : float, optional
        Arnaud et al. (2010) :math:`C_{\\mathrm{XSZ}}` constant [Mpc^2 (M_sun keV)^-1].
    y_ratio : float, optional
        Arnaud et al. (2010) :math:`Y_{\\mathrm{SZ}} D_A^2 / (C_{\\mathrm{XSZ}} Y_X)` ratio.

    Returns
    -------
    ClusterXRaySummary
        Frozen dataclass containing :math:`E(z)`, :math:`Y_X`, :math:`M_{500}(T_X)`,
        :math:`M_{500}(Y_X)`, :math:`L_X`, and :math:`Y_{\\mathrm{SZ}} D_A^2`.
    """
    tx = _validate_positive(tx_kev, "tx_kev")
    mg = _validate_positive(m_gas_msun, "m_gas_msun")
    z = _validate_non_negative(redshift, "redshift")
    om = _validate_flat_omega_m(omega_m)

    ez = ez_flat_lcdm(z, omega_m=om, omega_lambda=1.0 - om)
    yx = kravtsov06_yx_msun_kev(mg, tx)
    m500_tx = vikhlinin09_m500_from_tx_msun(tx, redshift=z, h=h, omega_m=om)
    m500_yx = vikhlinin09_m500_from_yx_msun(yx, redshift=z, h=h, omega_m=om)
    lx_bol = pratt09_lx_from_tx_erg_s(tx, redshift=z, omega_m=om)
    y_sz = sz_y_from_yx_mpc2(yx, c_xsz=c_xsz, y_ratio=y_ratio)

    return ClusterXRaySummary(
        tx_kev=tx,
        m_gas_msun=mg,
        redshift=z,
        ez=ez,
        yx_msun_kev=yx,
        m500_from_tx_msun=m500_tx,
        m500_from_yx_msun=m500_yx,
        lx_bol_erg_s=lx_bol,
        y_sz_da2_mpc2=y_sz,
    )
