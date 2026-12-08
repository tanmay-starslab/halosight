"""Pure-Python cosmic star-formation, stellar mass, metal, and EBL density budget.

Zero-dependency, offline utilities implementing the Madau & Dickinson (2014)
cosmic star-formation rate density (SFRD) history and its integrated stellar
mass, metal production, baryon-lockup, and extragalactic background light (EBL)
budgets:

- Madau & Dickinson (2014, ARA&A, 52, 415, Eq. 15) parametric cosmic SFRD
  :math:`\\psi(z)` with IMF conversion factor (Chabrier 2003 default
  ``imf_scale = 0.63``; Salpeter 1955 ``imf_scale = 1.0``), evaluated in
  overflow-safe log space for arbitrarily large redshift.
- Madau & Fragos (2017, ApJ, 840, 39, Eq. 6) mass-weighted mean gas-phase
  metallicity of star-forming galaxies :math:`\\log_{10}(Z / Z_\\odot) = 0.153
  - 0.074\\,z^{1.34}`.
- Exact surviving comoving stellar mass density
  :math:`\\rho_\\star(z) = (1 - R) \\int_z^{z_{\\max}} \\psi(z') (dt / dz')\\,dz'`
  evaluated via composite 16-point Gauss-Legendre quadrature in
  :math:`u = \\ln(1 + z')`.
- Total comoving metal mass density produced by stars
  :math:`\\rho_Z = [y_Z / (1 - R)]\\,\\rho_\\star` (Madau & Dickinson 2014, §4.2;
  Peeples et al. 2014).
- Cosmic stellar baryon fraction :math:`\\Omega_\\star / \\Omega_b =
  \\rho_\\star / (\\Omega_b \\rho_{\\rm crit,0})` under Planck Collaboration
  (2020) cosmological parameters.
- Order-of-magnitude nuclear-burning EBL bolometric intensity
  :math:`I_{\\rm EBL} = (c / 4\\pi)\\,\\epsilon_{\\rm rad}\\,\\rho_\\star c^2 /
  \\langle 1 + z \\rangle` in :math:`\\mathrm{nW\\,m^{-2}\\,sr^{-1}}` (Madau &
  Dickinson 2014, §4.3; Driver et al. 2016).

References
----------
- Madau, P., & Dickinson, M. (2014), ARA&A, 52, 415 (cosmic star-formation
  history Eq. 15, integrated stellar mass density Fig. 11, metal production
  §4.2, and EBL energy budget §4.3).
- Madau, P., & Fragos, T. (2017), ApJ, 840, 39 (cosmic mean gas-phase
  metallicity evolution Eq. 6).
- Peeples, M. S., Werk, J. K., Tumlinson, J., et al. (2014), ApJ, 786, 54
  (budget of metals in stars, ISM, dust, and CGM of :math:`L^\\star` galaxies).
- Driver, S. P., Andrews, S. K., Davies, L. J., et al. (2016), ApJ, 827, 108
  (measurements of extragalactic background light from UV to far-IR).
- Planck Collaboration, Aghanim, N., Akrami, Y., et al. (2020), A&A, 641, A6
  (Planck 2018 cosmological parameters: TT,TE,EE+lowE+lensing+BAO).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "CHABRIER_IMF_SCALE",
    "CHABRIER_RETURN_FRACTION",
    "C_M_S",
    "DEFAULT_EBL_MEAN_REDSHIFT_FACTOR",
    "DEFAULT_EBL_RADIATIVE_EFFICIENCY",
    "DEFAULT_METAL_YIELD",
    "DEFAULT_Z_MAX",
    "GM_SUN_SI",
    "G_SI",
    "JULIAN_YEAR_S",
    "MPC_KM",
    "MPC_M",
    "M_SUN_KG",
    "PLANCK20_H0_KMS_MPC",
    "PLANCK20_OMEGA_B",
    "PLANCK20_OMEGA_LAMBDA",
    "PLANCK20_OMEGA_M",
    "SALPETER_IMF_SCALE",
    "SALPETER_RETURN_FRACTION",
    "CosmicBudgetCosmology",
    "CosmicStarFormationBudget",
    "cosmic_critical_density_msun_mpc3",
    "cosmic_dt_dz_yr",
    "cosmic_ebl_bolometric_intensity_nw_m2_sr",
    "cosmic_metal_density_msun_mpc3",
    "cosmic_star_formation_budget",
    "cosmic_stellar_baryon_fraction",
    "cosmic_stellar_mass_density_msun_mpc3",
    "madau_dickinson14_sfrd",
    "madau_fragos17_mean_metallicity_zsolar",
]

#: Exact speed of light in vacuum [m s^-1] (SI 2019 / CODATA 2018).
C_M_S: float = 299_792_458.0

#: Newtonian constant of gravitation [m^3 kg^-1 s^-2] (CODATA 2018).
G_SI: float = 6.674_30e-11

#: Nominal solar mass parameter :math:`(GM)_\\odot^{\\rm N}` [m^3 s^-2]
#: (IAU 2015 Resolution B3).
GM_SUN_SI: float = 1.327_124_4e20

#: Solar mass [kg], derived from :math:`(GM)_\\odot^{\\rm N} / G`.
M_SUN_KG: float = GM_SUN_SI / G_SI

#: Exact megaparsec [m] (IAU 2012 Resolution B2).
MPC_M: float = 3.085_677_581_491_367_3e22

#: Exact megaparsec [km] (IAU 2012 Resolution B2).
MPC_KM: float = MPC_M * 1.0e-3

#: Exact Julian year [s] (365.25 * 86400 s).
JULIAN_YEAR_S: float = 365.25 * 86_400.0

#: Planck Collaboration (2020) TT,TE,EE+lowE+lensing+BAO Hubble constant
#: :math:`H_0` [km s^-1 Mpc^-1].
PLANCK20_H0_KMS_MPC: float = 67.66

#: Planck Collaboration (2020) total matter density parameter :math:`\\Omega_m`.
PLANCK20_OMEGA_M: float = 0.3111

#: Planck Collaboration (2020) dark-energy density parameter :math:`\\Omega_\\Lambda`.
PLANCK20_OMEGA_LAMBDA: float = 0.6889

#: Planck Collaboration (2020) baryon density parameter :math:`\\Omega_b`.
PLANCK20_OMEGA_B: float = 0.04897

#: Madau & Dickinson (2014) SFRD conversion factor from Salpeter (1955) to
#: Chabrier (2003) IMF.
CHABRIER_IMF_SCALE: float = 0.63

#: Madau & Dickinson (2014) baseline Salpeter (1955) IMF scale factor.
SALPETER_IMF_SCALE: float = 1.0

#: Madau & Dickinson (2014) instantaneous stellar mass return fraction
#: :math:`R` for a Chabrier (2003) IMF.
CHABRIER_RETURN_FRACTION: float = 0.41

#: Madau & Dickinson (2014) instantaneous stellar mass return fraction
#: :math:`R` for a Salpeter (1955) IMF.
SALPETER_RETURN_FRACTION: float = 0.27

#: Fiducial net stellar metal yield :math:`y_Z` (Madau & Dickinson 2014, §4.2;
#: Peeples et al. 2014).
DEFAULT_METAL_YIELD: float = 0.030

#: Order-of-magnitude nuclear-burning radiative efficiency
#: :math:`\\epsilon_{\\rm rad}` (fraction of stellar rest-mass energy radiated).
DEFAULT_EBL_RADIATIVE_EFFICIENCY: float = 0.001

#: Fiducial mean redshift energy-dilution factor :math:`\\langle 1 + z \\rangle`
#: for cosmic starlight contributing to the EBL.
DEFAULT_EBL_MEAN_REDSHIFT_FACTOR: float = 2.0

#: Default upper redshift integration limit :math:`z_{\\max}` for cosmic
#: stellar mass buildup.
DEFAULT_Z_MAX: float = 20.0

#: Madau & Dickinson (2014, Eq. 15) SFRD normalization [M_sun yr^-1 Mpc^-3]
#: for a Salpeter (1955) IMF.
_MD14_NORM: float = 0.015
_MD14_ALPHA: float = 2.7
_MD14_Z_PIVOT: float = 2.9
_MD14_BETA: float = 5.6
_LN_MD14_NORM: float = math.log(_MD14_NORM)
_LN_MD14_Z_PIVOT: float = math.log(_MD14_Z_PIVOT)

#: Madau & Fragos (2017, Eq. 6) mean gas-phase metallicity parameters.
_MF17_INTERCEPT: float = 0.153
_MF17_SLOPE: float = 0.074
_MF17_EXPONENT: float = 1.34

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

#: Number of composite 16-point Gauss-Legendre panels in u = ln(1 + z').
_DEFAULT_COMPOSITE_PANELS: int = 16


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_return_fraction(value: Any, name: str = "return_fraction_r") -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out >= 1.0:
        raise ValueError(f"{name} must lie in [0, 1), got {value!r}")
    return out


def _validate_omega_b(value: Any, name: str = "omega_b") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _softplus(x: float) -> float:
    """Overflow-safe evaluation of :math:`\\ln(1 + e^x)`."""
    if x <= 0.0:
        return math.log1p(math.exp(x))
    return x + math.log1p(math.exp(-x))


def _ln_sfrd_from_ln_one_plus_z(ln_one_plus_z: float, ln_imf_scale: float) -> float:
    """Evaluate :math:`\\ln \\psi(z)` directly from :math:`u = \\ln(1 + z)`."""
    t = _MD14_BETA * (ln_one_plus_z - _LN_MD14_Z_PIVOT)
    return ln_imf_scale + _LN_MD14_NORM + _MD14_ALPHA * ln_one_plus_z - _softplus(t)


def _ln_hubble_e_from_ln_one_plus_z(
    ln_one_plus_z: float,
    omega_m: float,
    omega_k: float,
    omega_lambda: float,
) -> float:
    """Overflow-safe :math:`\\ln E(z)` from :math:`u = \\ln(1 + z)` for :math:`\\Omega_m > 0`."""
    inv_a = math.exp(-ln_one_plus_z)
    inv_a3 = inv_a * inv_a * inv_a
    scaled_e2 = omega_m + omega_k * inv_a + omega_lambda * inv_a3
    if not math.isfinite(scaled_e2) or scaled_e2 <= 0.0:
        raise ValueError(
            "Cosmological E(z)^2 must be strictly positive over [redshift, z_max]; "
            f"got scaled E^2/(1+z)^3={scaled_e2!r} at ln(1+z)={ln_one_plus_z!r}"
        )
    return 1.5 * ln_one_plus_z + 0.5 * math.log(scaled_e2)


@dataclass(frozen=True)
class CosmicBudgetCosmology:
    """Flat or curved :math:`\\Lambda`CDM cosmological parameters for cosmic budgets.

    Defaults correspond to Planck Collaboration (2020, A&A, 641, A6, Table 2,
    TT,TE,EE+lowE+lensing+BAO).

    Attributes
    ----------
    h0_kms_mpc : float
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m : float
        Present-day total matter density parameter :math:`\\Omega_m`.
    omega_lambda : float
        Present-day dark-energy density parameter :math:`\\Omega_\\Lambda`.
    omega_b : float
        Present-day baryon density parameter :math:`\\Omega_b`.
    """

    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC
    omega_m: float = PLANCK20_OMEGA_M
    omega_lambda: float = PLANCK20_OMEGA_LAMBDA
    omega_b: float = PLANCK20_OMEGA_B

    def __post_init__(self) -> None:
        h0 = _validate_positive(self.h0_kms_mpc, "h0_kms_mpc")
        om = _validate_positive(self.omega_m, "omega_m")
        ol = _validate_non_negative(self.omega_lambda, "omega_lambda")
        ob = _validate_omega_b(self.omega_b, "omega_b")
        object.__setattr__(self, "h0_kms_mpc", h0)
        object.__setattr__(self, "omega_m", om)
        object.__setattr__(self, "omega_lambda", ol)
        object.__setattr__(self, "omega_b", ob)

    @property
    def omega_k(self) -> float:
        """Spatial curvature density parameter :math:`\\Omega_k = 1 - \\Omega_m - \\Omega_\\Lambda`."""
        return 1.0 - self.omega_m - self.omega_lambda


@dataclass(frozen=True)
class CosmicStarFormationBudget:
    """Integrated cosmic star-formation, stellar mass, metal, and EBL budget at redshift :math:`z`.

    Attributes
    ----------
    redshift : float
        Evaluation redshift :math:`z \\ge 0`.
    sfrd_msun_yr_mpc3 : float
        Instantaneous cosmic SFRD :math:`\\psi(z)` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}`.
    mean_metallicity_zsolar : float
        Mass-weighted mean gas-phase metallicity :math:`Z(z) / Z_\\odot`
        (Madau & Fragos 2017, Eq. 6).
    rho_star_msun_mpc3 : float
        Surviving comoving stellar mass density :math:`\\rho_\\star(z)` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`.
    rho_metal_msun_mpc3 : float
        Total comoving metal mass density :math:`\\rho_Z(z)` produced by stars
        in :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`.
    stellar_baryon_fraction : float
        Fraction of all cosmic baryons locked in surviving stars
        :math:`\\Omega_\\star(z) / \\Omega_b`.
    ebl_bolometric_intensity_nw_m2_sr : float
        Order-of-magnitude nuclear-burning EBL bolometric intensity
        :math:`I_{\\rm EBL}` in :math:`\\mathrm{nW\\,m^{-2}\\,sr^{-1}}`.
    imf_scale : float
        IMF conversion factor applied to the Salpeter Madau & Dickinson (2014) SFRD.
    return_fraction_r : float
        Instantaneous stellar mass return fraction :math:`R \\in [0, 1)`.
    yield_y : float
        Net stellar metal yield :math:`y_Z`.
    z_max : float
        Upper redshift limit :math:`z_{\\max}` of the stellar mass integral.
    h0_kms_mpc : float
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m : float
        Total matter density parameter :math:`\\Omega_m`.
    omega_lambda : float
        Dark-energy density parameter :math:`\\Omega_\\Lambda`.
    omega_b : float
        Baryon density parameter :math:`\\Omega_b`.
    eps_rad_c2 : float
        Nuclear-burning radiative efficiency :math:`\\epsilon_{\\rm rad}`.
    mean_redshift_factor : float
        Mean redshift dilution factor :math:`\\langle 1 + z \\rangle` for the EBL.
    """

    redshift: float
    sfrd_msun_yr_mpc3: float
    mean_metallicity_zsolar: float
    rho_star_msun_mpc3: float
    rho_metal_msun_mpc3: float
    stellar_baryon_fraction: float
    ebl_bolometric_intensity_nw_m2_sr: float
    imf_scale: float
    return_fraction_r: float
    yield_y: float
    z_max: float
    h0_kms_mpc: float
    omega_m: float
    omega_lambda: float
    omega_b: float
    eps_rad_c2: float
    mean_redshift_factor: float


def madau_dickinson14_sfrd(redshift: float, *, imf_scale: float = CHABRIER_IMF_SCALE) -> float:
    """Compute the Madau & Dickinson (2014) cosmic star-formation rate density :math:`\\psi(z)`.

    Evaluates Eq. 15 of Madau & Dickinson (2014, ARA&A, 52, 415):

    .. math::

        \\psi(z) = f_{\\rm IMF} \\cdot 0.015 \\,
        \\frac{(1 + z)^{2.7}}{1 + [(1 + z) / 2.9]^{5.6}}
        \\; M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}

    in overflow-safe log space so arbitrarily high redshifts smoothly approach
    zero without floating-point overflow.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    imf_scale : float, optional
        IMF conversion factor relative to the Salpeter (1955) baseline
        (default ``0.63`` for Chabrier 2003; ``1.0`` for Salpeter 1955).

    Returns
    -------
    float
        Cosmic SFRD :math:`\\psi(z)` in
        :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If ``redshift < 0``, ``imf_scale <= 0``, or any input is boolean or
        non-finite.
    """
    z = _validate_non_negative(redshift, "redshift")
    scale = _validate_positive(imf_scale, "imf_scale")
    ln_u = math.log1p(z)
    ln_psi = _ln_sfrd_from_ln_one_plus_z(ln_u, math.log(scale))
    return math.exp(ln_psi)


def madau_fragos17_mean_metallicity_zsolar(redshift: float) -> float:
    """Compute the Madau & Fragos (2017) mean gas-phase metallicity :math:`Z(z) / Z_\\odot`.

    Evaluates Eq. 6 of Madau & Fragos (2017, ApJ, 840, 39) for the
    mass-weighted mean gas-phase metallicity of star-forming galaxies:

    .. math::

        \\log_{10}(Z / Z_\\odot) = 0.153 - 0.074\\,z^{1.34}

    returning the linear ratio :math:`Z / Z_\\odot`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Mean gas-phase metallicity :math:`Z(z) / Z_\\odot` (monotonically
        decreasing for :math:`z \\ge 0`).

    Raises
    ------
    ValueError
        If ``redshift < 0`` or input is boolean or non-finite.
    """
    z = _validate_non_negative(redshift, "redshift")
    if z == 0.0:
        return math.pow(10.0, _MF17_INTERCEPT)
    # Guard against overflow in z**1.34 for astronomical/extreme test redshifts:
    # if 1.34 * log10(z) > 6.0, then 0.074 * z**1.34 > 7.4e4 and 10**(-7.4e4) == 0.0.
    if _MF17_EXPONENT * math.log10(z) > 6.0:
        return 0.0
    log10_z_over_zsun = _MF17_INTERCEPT - _MF17_SLOPE * math.pow(z, _MF17_EXPONENT)
    return math.pow(10.0, log10_z_over_zsun)


def cosmic_critical_density_msun_mpc3(h0_kms_mpc: float = PLANCK20_H0_KMS_MPC) -> float:
    """Compute the present-day critical density :math:`\\rho_{\\rm crit,0}` in :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`.

    .. math::

        \\rho_{\\rm crit,0} = \\frac{3 H_0^2}{8 \\pi G}

    Parameters
    ----------
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (default ``67.66``, Planck Collaboration 2020).

    Returns
    -------
    float
        Present-day critical density :math:`\\rho_{\\rm crit,0}` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If ``h0_kms_mpc <= 0`` or input is boolean or non-finite.
    """
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    h0_m_s = h0 * 1.0e3
    # Using GM_SUN_SI directly avoids separate G * M_sun rounding:
    # rho_crit [Msun Mpc^-3] = 3 * (H0 [m s^-1 Mpc^-1])^2 * MPC_M / (8 * pi * GM_SUN_SI)
    return (3.0 * h0_m_s * h0_m_s * MPC_M) / (8.0 * math.pi * GM_SUN_SI)


def cosmic_dt_dz_yr(
    redshift: float,
    *,
    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC,
    omega_m: float = PLANCK20_OMEGA_M,
    omega_lambda: float = PLANCK20_OMEGA_LAMBDA,
) -> float:
    """Compute the cosmic time-redshift Jacobian :math:`|dt / dz|` in years.

    .. math::

        \\left|\\frac{dt}{dz}\\right| = \\frac{1}{H_0 (1 + z) E(z)},
        \\qquad E(z) = \\sqrt{\\Omega_m (1 + z)^3 + \\Omega_k (1 + z)^2 + \\Omega_\\Lambda}

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m : float, optional
        Total matter density parameter :math:`\\Omega_m > 0`.
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.

    Returns
    -------
    float
        Differential lookback time :math:`|dt / dz|` in Julian years.

    Raises
    ------
    ValueError
        If inputs violate domain bounds or :math:`E(z)^2 \\le 0`.
    """
    z = _validate_non_negative(redshift, "redshift")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_positive(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    ok = 1.0 - om - ol
    ln_u = math.log1p(z)
    ln_e = _ln_hubble_e_from_ln_one_plus_z(ln_u, om, ok, ol)
    t_hubble_yr = MPC_KM / (h0 * JULIAN_YEAR_S)
    return t_hubble_yr * math.exp(-ln_u - ln_e)


def cosmic_stellar_mass_density_msun_mpc3(
    redshift: float,
    *,
    return_fraction_r: float = CHABRIER_RETURN_FRACTION,
    imf_scale: float = CHABRIER_IMF_SCALE,
    z_max: float = DEFAULT_Z_MAX,
    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC,
    omega_m: float = PLANCK20_OMEGA_M,
    omega_lambda: float = PLANCK20_OMEGA_LAMBDA,
) -> float:
    """Compute the surviving comoving stellar mass density :math:`\\rho_\\star(z)`.

    Integrates the Madau & Dickinson (2014, §4.1, Fig. 11) cosmic SFRD over
    cosmic time from :math:`z_{\\max}` to :math:`z`:

    .. math::

        \\rho_\\star(z) = (1 - R) \\int_z^{z_{\\max}} \\psi(z')
        \\left|\\frac{dt}{dz'}\\right| dz'
        = \\frac{1 - R}{H_0} \\int_{\\ln(1 + z)}^{\\ln(1 + z_{\\max})}
        \\frac{\\psi(e^u - 1)}{E(e^u - 1)}\\,du

    using composite 16-point Gauss-Legendre quadrature in :math:`u = \\ln(1 + z')`.
    For the default Chabrier (2003) IMF (``imf_scale = 0.63``,
    ``return_fraction_r = 0.41``) and Planck Collaboration (2020) cosmology,
    :math:`\\rho_\\star(0) \\approx 3.0 \\times 10^8\\,M_\\odot\\,\\mathrm{Mpc}^{-3}`.

    Parameters
    ----------
    redshift : float
        Evaluation redshift :math:`0 \\le z < z_{\\max}`.
    return_fraction_r : float, optional
        Instantaneous stellar mass return fraction :math:`R \\in [0, 1)`
        (default ``0.41`` for Chabrier 2003; ``0.27`` for Salpeter 1955).
    imf_scale : float, optional
        IMF scale factor relative to Salpeter (1955) (default ``0.63``).
    z_max : float, optional
        Upper redshift integration limit :math:`z_{\\max} > z` (default ``20.0``).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m : float, optional
        Total matter density parameter :math:`\\Omega_m > 0`.
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.

    Returns
    -------
    float
        Surviving comoving stellar mass density :math:`\\rho_\\star(z)` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If ``redshift < 0``, ``redshift >= z_max``, ``return_fraction_r`` is
        outside ``[0, 1)``, cosmological or IMF parameters are invalid, or
        :math:`E(z')^2 \\le 0` on the integration interval.
    """
    z = _validate_non_negative(redshift, "redshift")
    z_hi = _validate_positive(z_max, "z_max")
    if z >= z_hi:
        raise ValueError(f"redshift must be strictly less than z_max, got {z!r} >= {z_hi!r}")
    r_ret = _validate_return_fraction(return_fraction_r, "return_fraction_r")
    scale = _validate_positive(imf_scale, "imf_scale")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_positive(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    ok = 1.0 - om - ol

    u_lo = math.log1p(z)
    u_hi = math.log1p(z_hi)
    ln_scale = math.log(scale)

    # Validate endpoints as well as all quadrature nodes.
    _ln_hubble_e_from_ln_one_plus_z(u_lo, om, ok, ol)
    _ln_hubble_e_from_ln_one_plus_z(u_hi, om, ok, ol)

    # Scale panel count gently with log-interval width so even very large z_max
    # remains accurate to ~1e-14.
    n_panels = max(_DEFAULT_COMPOSITE_PANELS, int(math.ceil(4.0 * (u_hi - u_lo))))
    panel_width = (u_hi - u_lo) / float(n_panels)

    integral = 0.0
    for i in range(n_panels):
        a = u_lo + i * panel_width
        b = u_hi if i == n_panels - 1 else a + panel_width
        mid = 0.5 * (a + b)
        half = 0.5 * (b - a)
        panel_sum = 0.0
        for x_node, weight in zip(_GL16_HALF_X, _GL16_HALF_W):
            dx = half * x_node
            u_minus = mid - dx
            u_plus = mid + dx
            ln_f_minus = _ln_sfrd_from_ln_one_plus_z(u_minus, ln_scale) - _ln_hubble_e_from_ln_one_plus_z(
                u_minus, om, ok, ol
            )
            ln_f_plus = _ln_sfrd_from_ln_one_plus_z(u_plus, ln_scale) - _ln_hubble_e_from_ln_one_plus_z(
                u_plus, om, ok, ol
            )
            panel_sum += weight * (math.exp(ln_f_minus) + math.exp(ln_f_plus))
        integral += half * panel_sum

    t_hubble_yr = MPC_KM / (h0 * JULIAN_YEAR_S)
    return (1.0 - r_ret) * t_hubble_yr * integral


def cosmic_metal_density_msun_mpc3(
    rho_star_msun_mpc3: float,
    *,
    yield_y: float = DEFAULT_METAL_YIELD,
    return_fraction_r: float = CHABRIER_RETURN_FRACTION,
) -> float:
    """Compute the total comoving metal mass density :math:`\\rho_Z` produced by stars.

    Follows Madau & Dickinson (2014, ARA&A, 52, 415, §4.2) and Peeples et al.
    (2014, ApJ, 786, 54):

    .. math::

        \\rho_Z = \\frac{y_Z}{1 - R}\\,\\rho_\\star

    where :math:`\\rho_\\star / (1 - R) = \\int \\psi\\,dt` is the total mass
    formed into stars and :math:`y_Z` is the net IMF-averaged metal yield.

    Parameters
    ----------
    rho_star_msun_mpc3 : float
        Surviving comoving stellar mass density :math:`\\rho_\\star` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` (must be strictly positive).
    yield_y : float, optional
        Net stellar metal yield :math:`y_Z > 0` (default ``0.030``).
    return_fraction_r : float, optional
        Instantaneous stellar mass return fraction :math:`R \\in [0, 1)`
        (default ``0.41``).

    Returns
    -------
    float
        Total comoving metal mass density :math:`\\rho_Z` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If ``rho_star_msun_mpc3 <= 0``, ``yield_y <= 0``,
        ``return_fraction_r`` is outside ``[0, 1)``, or any input is boolean
        or non-finite.
    """
    rho_star = _validate_positive(rho_star_msun_mpc3, "rho_star_msun_mpc3")
    y_z = _validate_positive(yield_y, "yield_y")
    r_ret = _validate_return_fraction(return_fraction_r, "return_fraction_r")
    return (y_z / (1.0 - r_ret)) * rho_star


def cosmic_stellar_baryon_fraction(
    rho_star_msun_mpc3: float,
    *,
    omega_b: float = PLANCK20_OMEGA_B,
    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC,
) -> float:
    """Compute the fraction of cosmic baryons locked in stars :math:`\\Omega_\\star / \\Omega_b`.

    .. math::

        f_{\\star,b} = \\frac{\\Omega_\\star}{\\Omega_b}
        = \\frac{\\rho_\\star}{\\Omega_b \\, \\rho_{\\rm crit,0}}

    Parameters
    ----------
    rho_star_msun_mpc3 : float
        Comoving stellar mass density :math:`\\rho_\\star` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` (must be strictly positive).
    omega_b : float, optional
        Present-day cosmic baryon density parameter :math:`\\Omega_b \\in (0, 1]`
        (default ``0.04897``, Planck Collaboration 2020).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`
        (default ``67.66``, Planck Collaboration 2020).

    Returns
    -------
    float
        Dimensionless stellar baryon fraction :math:`\\Omega_\\star / \\Omega_b`.

    Raises
    ------
    ValueError
        If ``rho_star_msun_mpc3 <= 0``, ``omega_b`` is outside ``(0, 1]``,
        ``h0_kms_mpc <= 0``, or any input is boolean or non-finite.
    """
    rho_star = _validate_positive(rho_star_msun_mpc3, "rho_star_msun_mpc3")
    ob = _validate_omega_b(omega_b, "omega_b")
    rho_crit = cosmic_critical_density_msun_mpc3(h0_kms_mpc)
    return rho_star / (ob * rho_crit)


def cosmic_ebl_bolometric_intensity_nw_m2_sr(
    rho_star_msun_mpc3: float,
    *,
    eps_rad_c2: float = DEFAULT_EBL_RADIATIVE_EFFICIENCY,
    mean_redshift_factor: float = DEFAULT_EBL_MEAN_REDSHIFT_FACTOR,
) -> float:
    """Compute the order-of-magnitude nuclear-burning EBL bolometric intensity.

    Follows Madau & Dickinson (2014, ARA&A, 52, 415, §4.3) and Driver et al.
    (2016, ApJ, 827, 108):

    .. math::

        I_{\\rm EBL} = \\frac{c}{4\\pi} \\,
        \\frac{\\epsilon_{\\rm rad} \\, \\rho_\\star \\, c^2}{\\langle 1 + z \\rangle}

    converted to :math:`\\mathrm{nW\\,m^{-2}\\,sr^{-1}}`.

    Parameters
    ----------
    rho_star_msun_mpc3 : float
        Comoving stellar mass density :math:`\\rho_\\star` in
        :math:`M_\\odot\\,\\mathrm{Mpc}^{-3}` (must be strictly positive).
    eps_rad_c2 : float, optional
        Effective nuclear-burning radiative efficiency
        :math:`\\epsilon_{\\rm rad} > 0` (fraction of stellar rest-mass energy
        radiated; default ``0.001``).
    mean_redshift_factor : float, optional
        Mean cosmological redshift dilution factor
        :math:`\\langle 1 + z \\rangle > 0` (default ``2.0``).

    Returns
    -------
    float
        Bolometric EBL intensity :math:`I_{\\rm EBL}` in
        :math:`\\mathrm{nW\\,m^{-2}\\,sr^{-1}}`.

    Raises
    ------
    ValueError
        If any input is non-positive, boolean, or non-finite.
    """
    rho_star = _validate_positive(rho_star_msun_mpc3, "rho_star_msun_mpc3")
    eps = _validate_positive(eps_rad_c2, "eps_rad_c2")
    z_factor = _validate_positive(mean_redshift_factor, "mean_redshift_factor")

    rho_star_kg_m3 = rho_star * (M_SUN_KG / (MPC_M * MPC_M * MPC_M))
    u_ebl_j_m3 = (eps * rho_star_kg_m3 * C_M_S * C_M_S) / z_factor
    intensity_w_m2_sr = (C_M_S / (4.0 * math.pi)) * u_ebl_j_m3
    return intensity_w_m2_sr * 1.0e9


def cosmic_star_formation_budget(
    redshift: float,
    *,
    return_fraction_r: float = CHABRIER_RETURN_FRACTION,
    imf_scale: float = CHABRIER_IMF_SCALE,
    yield_y: float = DEFAULT_METAL_YIELD,
    z_max: float = DEFAULT_Z_MAX,
    h0_kms_mpc: float = PLANCK20_H0_KMS_MPC,
    omega_m: float = PLANCK20_OMEGA_M,
    omega_lambda: float = PLANCK20_OMEGA_LAMBDA,
    omega_b: float = PLANCK20_OMEGA_B,
    eps_rad_c2: float = DEFAULT_EBL_RADIATIVE_EFFICIENCY,
    mean_redshift_factor: float = DEFAULT_EBL_MEAN_REDSHIFT_FACTOR,
) -> CosmicStarFormationBudget:
    """Compute the complete cosmic star-formation, metal, baryon, and EBL budget at redshift :math:`z`.

    Parameters
    ----------
    redshift : float
        Evaluation redshift :math:`0 \\le z < z_{\\max}`.
    return_fraction_r : float, optional
        Instantaneous stellar mass return fraction :math:`R \\in [0, 1)`.
    imf_scale : float, optional
        IMF scale factor relative to Salpeter (1955).
    yield_y : float, optional
        Net stellar metal yield :math:`y_Z > 0`.
    z_max : float, optional
        Upper redshift integration limit :math:`z_{\\max} > z`.
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0` in :math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`.
    omega_m : float, optional
        Total matter density parameter :math:`\\Omega_m > 0`.
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`.
    omega_b : float, optional
        Baryon density parameter :math:`\\Omega_b \\in (0, 1]`.
    eps_rad_c2 : float, optional
        Nuclear-burning radiative efficiency :math:`\\epsilon_{\\rm rad} > 0`.
    mean_redshift_factor : float, optional
        Mean redshift dilution factor :math:`\\langle 1 + z \\rangle > 0`.

    Returns
    -------
    CosmicStarFormationBudget
        Frozen summary dataclass containing all derived cosmic density and
        intensity quantities together with the input parameters.
    """
    z = _validate_non_negative(redshift, "redshift")
    r_ret = _validate_return_fraction(return_fraction_r, "return_fraction_r")
    scale = _validate_positive(imf_scale, "imf_scale")
    y_z = _validate_positive(yield_y, "yield_y")
    z_hi = _validate_positive(z_max, "z_max")
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_positive(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    ob = _validate_omega_b(omega_b, "omega_b")
    eps = _validate_positive(eps_rad_c2, "eps_rad_c2")
    z_fac = _validate_positive(mean_redshift_factor, "mean_redshift_factor")

    sfrd = madau_dickinson14_sfrd(z, imf_scale=scale)
    metallicity = madau_fragos17_mean_metallicity_zsolar(z)
    rho_star = cosmic_stellar_mass_density_msun_mpc3(
        z,
        return_fraction_r=r_ret,
        imf_scale=scale,
        z_max=z_hi,
        h0_kms_mpc=h0,
        omega_m=om,
        omega_lambda=ol,
    )
    rho_metal = cosmic_metal_density_msun_mpc3(
        rho_star,
        yield_y=y_z,
        return_fraction_r=r_ret,
    )
    baryon_frac = cosmic_stellar_baryon_fraction(
        rho_star,
        omega_b=ob,
        h0_kms_mpc=h0,
    )
    ebl = cosmic_ebl_bolometric_intensity_nw_m2_sr(
        rho_star,
        eps_rad_c2=eps,
        mean_redshift_factor=z_fac,
    )

    return CosmicStarFormationBudget(
        redshift=z,
        sfrd_msun_yr_mpc3=sfrd,
        mean_metallicity_zsolar=metallicity,
        rho_star_msun_mpc3=rho_star,
        rho_metal_msun_mpc3=rho_metal,
        stellar_baryon_fraction=baryon_frac,
        ebl_bolometric_intensity_nw_m2_sr=ebl,
        imf_scale=scale,
        return_fraction_r=r_ret,
        yield_y=y_z,
        z_max=z_hi,
        h0_kms_mpc=h0,
        omega_m=om,
        omega_lambda=ol,
        omega_b=ob,
        eps_rad_c2=eps,
        mean_redshift_factor=z_fac,
    )
