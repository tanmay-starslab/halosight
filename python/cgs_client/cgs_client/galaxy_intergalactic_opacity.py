"""Pure-Python cosmic intergalactic medium (IGM) attenuation and EBL pair-production utilities.

Zero-dependency, offline utilities for evaluating line-of-sight intergalactic
neutral-hydrogen absorption and extragalactic background light (EBL) gamma-ray
pair-production thresholds without requiring ``astropy`` or ``scipy``:

- **Hydrogen Lyman-series wavelengths**: Exact Rydberg transition wavelengths
  :math:`\\lambda_n = \\lambda_{\\mathrm{LL}} / (1 - n^{-2})` for :math:`n \\ge 2`
  with :math:`\\lambda_{\\mathrm{LL}} = 911.753\\,\\text{Å}`.
- **Madau (1995) IGM attenuation**: Analytic Lyman-series line-blanketing
  optical depth (:math:`\\mathrm{Ly}\\alpha` through :math:`\\mathrm{Ly}\\delta`),
  Lyman-limit photoelectric continuum optical depth (Madau 1995, Footnote 3),
  and total transmission :math:`T(\\lambda_{\\mathrm{obs}}, z_s) = \\exp(-\\tau)`.
- **Lyman-break galaxy (LBG) dropout wavelengths**: Observed-frame Lyman-limit
  (:math:`911.753\\,(1+z)\\,\\text{Å}`) and :math:`\\mathrm{Ly}\\alpha`
  (:math:`1215.67\\,(1+z)\\,\\text{Å}`) spectral breaks governing U-, B-, V-,
  i-, z-, Y-, J-, and H-band dropout selection (Steidel et al. 1996).
- **EBL :math:`\\gamma\\gamma \\to e^+e^-` pair-production threshold**:
  Head-on kinematic threshold photon energy :math:`E_{\\mathrm{th}} = (m_e c^2)^2 / E_\\gamma`
  and corresponding infrared/optical EBL wavelength (Gould & Schréder 1967;
  Franceschini, Rodighiero & Vaccari 2008).

References
----------
- Madau, P. (1995), ApJ, 441, 18 (Radiative transfer in a clumpy universe: the
  colors of high-redshift galaxies; §2 Lyman-series line blanketing and
  Footnote 3 Lyman-continuum optical depth approximation).
- Inoue, A. K., Shimizu, I., Iwata, I., & Tanaka, M. (2014), MNRAS, 442, 1805
  (Updated analytic IGM transmission model extending Madau 1995).
- Steidel, C. C., Giavalisco, M., Pettini, M., Dickinson, M., & Adelberger,
  K. L. (1996), ApJ, 462, L17 (Spectroscopic confirmation of a population of
  normal star-forming galaxies at redshifts :math:`z > 3` via the Lyman break).
- Gould, R. J., & Schréder, G. P. (1967), Phys. Rev., 155, 1404 (Pair
  production in photon-photon collisions).
- Franceschini, A., Rodighiero, G., & Vaccari, M. (2008), A&A, 487, 837
  (Extragalactic optical-infrared background radiation, its time evolution and
  the cosmic photon-photon opacity).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "ELECTRON_REST_ENERGY_EV",
    "LYMAN_ALPHA_ANGSTROM",
    "LYMAN_LIMIT_ANGSTROM",
    "MADAU95_LINE_EXPONENT",
    "MADAU95_LYMAN_COEFFICIENTS",
    "MAG_PER_TAU",
    "PLANCK_C_EV_MICRON",
    "EblPairProductionThreshold",
    "IgmOpacityBreakdown",
    "LymanBreakDropoutSummary",
    "ebl_pair_production_summary",
    "ebl_pair_production_threshold_ev",
    "ebl_pair_production_threshold_wavelength_micron",
    "lyman_break_dropout_summary",
    "lyman_break_observed_wavelengths_angstrom",
    "lyman_series_wavelength_angstrom",
    "madau95_igm_opacity_breakdown",
    "madau95_igm_transmission",
    "madau95_lyman_continuum_tau",
    "madau95_lyman_line_tau",
]

#: Hydrogen Lyman-limit vacuum wavelength [Angstrom] (n -> infinity).
LYMAN_LIMIT_ANGSTROM: float = 911.753

#: Hydrogen Lyman-alpha vacuum wavelength [Angstrom] (n = 2 -> 1).
LYMAN_ALPHA_ANGSTROM: float = LYMAN_LIMIT_ANGSTROM / (1.0 - 0.25)

#: Madau (1995, §2) Lyman-series line-blanketing coefficients (n_upper, A_j)
#: for Ly-alpha (n=2), Ly-beta (n=3), Ly-gamma (n=4), and Ly-delta (n=5).
MADAU95_LYMAN_COEFFICIENTS: tuple[tuple[int, float], ...] = (
    (2, 0.0036),
    (3, 0.0017),
    (4, 0.0012),
    (5, 0.00093),
)

#: Madau (1995, §2) redshift evolution exponent for Lyman-series line blanketing.
MADAU95_LINE_EXPONENT: float = 3.46

#: Electron rest-mass energy m_e c^2 [eV] (CODATA 2022).
ELECTRON_REST_ENERGY_EV: float = 510_998.95069

#: Product h * c [eV * micron] from exact 2019 SI definitions.
PLANCK_C_EV_MICRON: float = 1.2398419843320026

#: Exact conversion factor A_lambda / tau_lambda = 2.5 / ln(10) [mag].
MAG_PER_TAU: float = 2.5 / math.log(10.0)


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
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


def _validate_lyman_upper_level(n_upper: int) -> int:
    if _is_bool_like(n_upper) or not isinstance(n_upper, int):
        raise ValueError(f"n_upper must be an integer >= 2, got {type(n_upper).__name__}")
    if n_upper < 2:
        raise ValueError(f"n_upper must be >= 2 for the Lyman series, got {n_upper!r}")
    return n_upper


def lyman_series_wavelength_angstrom(n_upper: int) -> float:
    """Exact Rydberg hydrogen Lyman-series transition wavelength in Angstroms.

    Evaluates the vacuum wavelength for the :math:`n \\to 1` transition of
    atomic hydrogen:

    .. math::
        \\lambda_n = \\frac{\\lambda_{\\mathrm{LL}}}{1 - n^{-2}},

    where :math:`\\lambda_{\\mathrm{LL}} = 911.753\\,\\text{Å}` is the Lyman
    limit (:math:`n \\to \\infty`). For :math:`n = 2` this yields
    :math:`\\mathrm{Ly}\\alpha \\approx 1215.67\\,\\text{Å}`, and for
    :math:`n = 3` it yields :math:`\\mathrm{Ly}\\beta \\approx 1025.72\\,\\text{Å}`.

    Parameters
    ----------
    n_upper : int
        Upper principal quantum number (:math:`n \\ge 2`).

    Returns
    -------
    float
        Rest-frame vacuum transition wavelength :math:`\\lambda_n` in Angstroms.

    Raises
    ------
    ValueError
        If ``n_upper`` is not an integer (or is a ``bool``) or is ``< 2``.
    """
    n = _validate_lyman_upper_level(n_upper)
    return LYMAN_LIMIT_ANGSTROM / (1.0 - 1.0 / (n * n))


#: Precomputed (lambda_rest_angstrom, A_j) pairs for Madau (1995, §2) transitions.
_MADAU95_LINES: tuple[tuple[float, float], ...] = tuple(
    (lyman_series_wavelength_angstrom(n_upper), coeff) for n_upper, coeff in MADAU95_LYMAN_COEFFICIENTS
)


def madau95_lyman_line_tau(lambda_obs_angstrom: float, z_source: float) -> float:
    """Madau (1995, §2) Lyman-series line-blanketing optical depth :math:`\\tau_{\\mathrm{lines}}`.

    Sums the resonant absorption optical depth from the first four hydrogen
    Lyman-series transitions (:math:`\\mathrm{Ly}\\alpha`, :math:`\\mathrm{Ly}\\beta`,
    :math:`\\mathrm{Ly}\\gamma`, :math:`\\mathrm{Ly}\\delta`) with Madau (1995,
    ApJ, 441, 18, §2) coefficients
    :math:`A_j = (0.0036, 0.0017, 0.0012, 0.00093)`:

    .. math::
        \\tau_{\\mathrm{lines}}(\\lambda_{\\mathrm{obs}}, z_s) =
        \\sum_{j:\\,\\lambda_j \\le \\lambda_{\\mathrm{obs}} \\le \\lambda_j(1+z_s)}
        A_j \\left(\\frac{\\lambda_{\\mathrm{obs}}}{\\lambda_j}\\right)^{3.46}.

    Returns exact ``0.0`` when :math:`z_s = 0` or when
    :math:`\\lambda_{\\mathrm{obs}} > \\lambda_{\\mathrm{Ly}\\alpha}(1 + z_s)`.

    Parameters
    ----------
    lambda_obs_angstrom : float
        Observed-frame wavelength :math:`\\lambda_{\\mathrm{obs}} > 0` in Angstroms.
    z_source : float
        Source redshift :math:`z_s \\ge 0`.

    Returns
    -------
    float
        Effective Lyman-series line-blanketing optical depth
        :math:`\\tau_{\\mathrm{lines}} \\ge 0`.

    Raises
    ------
    ValueError
        If ``lambda_obs_angstrom`` is not strictly positive and finite, or
        ``z_source`` is negative or non-finite.
    """
    lam_obs = _validate_positive(lambda_obs_angstrom, "lambda_obs_angstrom")
    z_s = _validate_non_negative(z_source, "z_source")
    if z_s == 0.0:
        return 0.0

    one_plus_z = 1.0 + z_s
    tau = 0.0
    for lam_j, coeff_j in _MADAU95_LINES:
        if lam_j <= lam_obs <= lam_j * one_plus_z:
            tau += coeff_j * (lam_obs / lam_j) ** MADAU95_LINE_EXPONENT
    return tau


def madau95_lyman_continuum_tau(lambda_obs_angstrom: float, z_source: float) -> float:
    """Madau (1995, Footnote 3) Lyman-limit photoelectric continuum optical depth.

    Evaluates the analytic approximation to the cumulative H I Lyman-continuum
    photoelectric optical depth along the line of sight to a source at redshift
    :math:`z_s` (Madau 1995, ApJ, 441, 18, Footnote 3; cf. Inoue et al. 2014):

    .. math::
        \\tau_{\\mathrm{cont}} =
        0.25\\,x_c^3 \\left(x_{\\mathrm{em}}^{0.46} - x_c^{0.46}\\right)
        + 9.4\\,x_c^{1.5} \\left(x_{\\mathrm{em}}^{0.18} - x_c^{0.18}\\right)
        - 0.7\\,x_c^3 \\left(x_c^{-1.32} - x_{\\mathrm{em}}^{-1.32}\\right)
        - 0.023 \\left(x_{\\mathrm{em}}^{1.68} - x_c^{1.68}\\right),

    where :math:`x_c = \\lambda_{\\mathrm{obs}} / \\lambda_{\\mathrm{LL}}` and
    :math:`x_{\\mathrm{em}} = 1 + z_s`. Returns exact ``0.0`` for
    :math:`\\lambda_{\\mathrm{obs}} \\ge \\lambda_{\\mathrm{LL}}(1 + z_s)` and
    clamps any small negative numerical excursion to ``0.0``.

    Parameters
    ----------
    lambda_obs_angstrom : float
        Observed-frame wavelength :math:`\\lambda_{\\mathrm{obs}} > 0` in Angstroms.
    z_source : float
        Source redshift :math:`z_s \\ge 0`.

    Returns
    -------
    float
        Lyman-continuum photoelectric optical depth :math:`\\tau_{\\mathrm{cont}} \\ge 0`.

    Raises
    ------
    ValueError
        If ``lambda_obs_angstrom`` is not strictly positive and finite, or
        ``z_source`` is negative or non-finite.
    """
    lam_obs = _validate_positive(lambda_obs_angstrom, "lambda_obs_angstrom")
    z_s = _validate_non_negative(z_source, "z_source")
    x_em = 1.0 + z_s
    if z_s == 0.0 or lam_obs >= LYMAN_LIMIT_ANGSTROM * x_em:
        return 0.0

    x_c = lam_obs / LYMAN_LIMIT_ANGSTROM
    tau: float = (
        0.25 * (x_c**3) * (math.pow(x_em, 0.46) - math.pow(x_c, 0.46))
        + 9.4 * math.pow(x_c, 1.5) * (math.pow(x_em, 0.18) - math.pow(x_c, 0.18))
        - 0.7 * (x_c**3) * (math.pow(x_c, -1.32) - math.pow(x_em, -1.32))
        - 0.023 * (math.pow(x_em, 1.68) - math.pow(x_c, 1.68))
    )
    return max(0.0, tau)


def madau95_igm_transmission(lambda_obs_angstrom: float, z_source: float) -> float:
    """Total Madau (1995) IGM transmission factor :math:`T(\\lambda_{\\mathrm{obs}}, z_s)`.

    Computes the mean intergalactic transmission combining Lyman-series line
    blanketing and Lyman-continuum photoelectric absorption:

    .. math::
        T(\\lambda_{\\mathrm{obs}}, z_s) =
        \\exp\\left[-\\left(\\tau_{\\mathrm{lines}} + \\tau_{\\mathrm{cont}}\\right)\\right].

    Returns exact ``1.0`` redward of :math:`\\lambda_{\\mathrm{Ly}\\alpha}(1 + z_s)`,
    drops across the :math:`\\mathrm{Ly}\\alpha` forest, and approaches ``0``
    blueward of the Lyman limit at :math:`z_s \\ge 3`.

    Parameters
    ----------
    lambda_obs_angstrom : float
        Observed-frame wavelength :math:`\\lambda_{\\mathrm{obs}} > 0` in Angstroms.
    z_source : float
        Source redshift :math:`z_s \\ge 0`.

    Returns
    -------
    float
        Dimensionless IGM transmission :math:`T \\in [0, 1]`.

    Raises
    ------
    ValueError
        If ``lambda_obs_angstrom`` is not strictly positive and finite, or
        ``z_source`` is negative or non-finite.
    """
    tau_total = madau95_lyman_line_tau(lambda_obs_angstrom, z_source) + madau95_lyman_continuum_tau(
        lambda_obs_angstrom, z_source
    )
    return math.exp(-tau_total)


def lyman_break_observed_wavelengths_angstrom(z_source: float) -> tuple[float, float]:
    """Observed-frame Lyman-limit and :math:`\\mathrm{Ly}\\alpha` break wavelengths.

    Returns ``(lambda_lyman_limit_obs, lambda_lya_obs)`` in Angstroms:

    .. math::
        \\lambda_{\\mathrm{LL,obs}} = 911.753\\,(1 + z_s)\\,\\text{Å}, \\qquad
        \\lambda_{\\mathrm{Ly}\\alpha,\\mathrm{obs}} = 1215.67\\,(1 + z_s)\\,\\text{Å},

    which set the photometric dropout bands (U, B, V, i, z, Y, J, H) used to
    select high-redshift Lyman-break galaxies (Steidel et al. 1996, ApJ, 462, L17).

    Parameters
    ----------
    z_source : float
        Source redshift :math:`z_s \\ge 0`.

    Returns
    -------
    tuple[float, float]
        ``(lambda_lyman_limit_obs_angstrom, lambda_lya_obs_angstrom)`` in Angstroms.

    Raises
    ------
    ValueError
        If ``z_source`` is negative, non-finite, or boolean.
    """
    z_s = _validate_non_negative(z_source, "z_source")
    one_plus_z = 1.0 + z_s
    return (LYMAN_LIMIT_ANGSTROM * one_plus_z, LYMAN_ALPHA_ANGSTROM * one_plus_z)


def ebl_pair_production_threshold_ev(gamma_energy_tev: float) -> float:
    """Gould & Schréder (1967) head-on :math:`\\gamma\\gamma \\to e^+e^-` threshold energy.

    Computes the minimum extragalactic background light (EBL) target photon
    energy :math:`E_{\\mathrm{th}}` (in eV) required to pair-produce an
    electron-positron pair in a head-on collision (:math:`\\cos\\theta = -1`)
    with a very-high-energy :math:`\\gamma`-ray of energy :math:`E_\\gamma`
    (Gould & Schréder 1967, Phys. Rev., 155, 1404; Franceschini, Rodighiero &
    Vaccari 2008, A&A, 487, 837):

    .. math::
        E_{\\mathrm{th}} = \\frac{(m_e c^2)^2}{E_\\gamma}.

    For a :math:`1\\,\\mathrm{TeV}` :math:`\\gamma`-ray, this gives
    :math:`E_{\\mathrm{th}} \\approx 0.261\\,\\mathrm{eV}`
    (:math:`\\lambda \\approx 4.75\\,\\mu\\mathrm{m}` in the near-infrared).

    Parameters
    ----------
    gamma_energy_tev : float
        Gamma-ray energy :math:`E_\\gamma > 0` in TeV (:math:`10^{12}\\,\\mathrm{eV}`).

    Returns
    -------
    float
        Head-on EBL target photon threshold energy :math:`E_{\\mathrm{th}}` in eV.

    Raises
    ------
    ValueError
        If ``gamma_energy_tev`` is not strictly positive and finite.
    """
    e_tev = _validate_positive(gamma_energy_tev, "gamma_energy_tev")
    e_gamma_ev = e_tev * 1.0e12
    return (ELECTRON_REST_ENERGY_EV * ELECTRON_REST_ENERGY_EV) / e_gamma_ev


def ebl_pair_production_threshold_wavelength_micron(gamma_energy_tev: float) -> float:
    """Maximum EBL photon wavelength (in microns) capable of pair production.

    Converts the Gould & Schréder (1967) head-on threshold energy
    :math:`E_{\\mathrm{th}}` into the maximum target photon wavelength
    :math:`\\lambda_{\\mathrm{th}} = h c / E_{\\mathrm{th}}` in :math:`\\mu\\mathrm{m}`
    (Franceschini, Rodighiero & Vaccari 2008). Photons with
    :math:`\\lambda \\le \\lambda_{\\mathrm{th}}` exceed the pair-production
    threshold for head-on collisions.

    Parameters
    ----------
    gamma_energy_tev : float
        Gamma-ray energy :math:`E_\\gamma > 0` in TeV.

    Returns
    -------
    float
        Maximum EBL target photon wavelength :math:`\\lambda_{\\mathrm{th}}` in microns.

    Raises
    ------
    ValueError
        If ``gamma_energy_tev`` is not strictly positive and finite.
    """
    e_th_ev = ebl_pair_production_threshold_ev(gamma_energy_tev)
    return PLANCK_C_EV_MICRON / e_th_ev


@dataclass(frozen=True)
class IgmOpacityBreakdown:
    """Component breakdown of Madau (1995) IGM opacity at a single wavelength and redshift.

    Attributes
    ----------
    lambda_obs_angstrom : float
        Observed-frame wavelength in Angstroms.
    z_source : float
        Source redshift.
    tau_lines : float
        Lyman-series line-blanketing optical depth (:math:`\\mathrm{Ly}\\alpha`–:math:`\\mathrm{Ly}\\delta`).
    tau_continuum : float
        Lyman-limit photoelectric continuum optical depth.
    tau_total : float
        Total IGM optical depth :math:`\\tau_{\\mathrm{lines}} + \\tau_{\\mathrm{cont}}`.
    transmission : float
        Total flux transmission :math:`T = \\exp(-\\tau_{\\mathrm{total}}) \\in [0, 1]`.
    attenuation_mag : float
        Equivalent attenuation in magnitudes :math:`A = (2.5 / \\ln 10)\\,\\tau_{\\mathrm{total}}`.
    """

    lambda_obs_angstrom: float
    z_source: float
    tau_lines: float
    tau_continuum: float
    tau_total: float
    transmission: float
    attenuation_mag: float


def madau95_igm_opacity_breakdown(lambda_obs_angstrom: float, z_source: float) -> IgmOpacityBreakdown:
    """Compute a full Madau (1995) IGM opacity breakdown at ``(lambda_obs_angstrom, z_source)``.

    Parameters
    ----------
    lambda_obs_angstrom : float
        Observed-frame wavelength :math:`\\lambda_{\\mathrm{obs}} > 0` in Angstroms.
    z_source : float
        Source redshift :math:`z_s \\ge 0`.

    Returns
    -------
    IgmOpacityBreakdown
        Frozen dataclass containing line, continuum, and total optical depths,
        transmission, and magnitude attenuation.
    """
    lam_obs = _validate_positive(lambda_obs_angstrom, "lambda_obs_angstrom")
    z_s = _validate_non_negative(z_source, "z_source")
    tau_lines = madau95_lyman_line_tau(lam_obs, z_s)
    tau_cont = madau95_lyman_continuum_tau(lam_obs, z_s)
    tau_total = tau_lines + tau_cont
    transmission = math.exp(-tau_total)
    attenuation_mag = MAG_PER_TAU * tau_total
    return IgmOpacityBreakdown(
        lambda_obs_angstrom=lam_obs,
        z_source=z_s,
        tau_lines=tau_lines,
        tau_continuum=tau_cont,
        tau_total=tau_total,
        transmission=transmission,
        attenuation_mag=attenuation_mag,
    )


@dataclass(frozen=True)
class LymanBreakDropoutSummary:
    """Summary of Lyman-break observed wavelengths and characteristic IGM transmission.

    Attributes
    ----------
    z_source : float
        Source redshift.
    lambda_lyman_limit_obs_angstrom : float
        Observed-frame Lyman-limit wavelength :math:`911.753\\,(1 + z_s)` in Angstroms.
    lambda_lya_obs_angstrom : float
        Observed-frame :math:`\\mathrm{Ly}\\alpha` wavelength :math:`1215.67\\,(1 + z_s)` in Angstroms.
    transmission_lya_forest_mid : float
        Madau (1995) transmission at rest-frame :math:`1120\\,\\text{Å}` (midpoint
        between :math:`\\mathrm{Ly}\\beta` and :math:`\\mathrm{Ly}\\alpha`).
    transmission_blueward_lyman_limit : float
        Madau (1995) transmission at rest-frame :math:`880\\,\\text{Å}` (just
        blueward of the Lyman limit).
    """

    z_source: float
    lambda_lyman_limit_obs_angstrom: float
    lambda_lya_obs_angstrom: float
    transmission_lya_forest_mid: float
    transmission_blueward_lyman_limit: float


def lyman_break_dropout_summary(z_source: float) -> LymanBreakDropoutSummary:
    """Summarize observed Lyman-break wavelengths and characteristic IGM transmission.

    Parameters
    ----------
    z_source : float
        Source redshift :math:`z_s \\ge 0`.

    Returns
    -------
    LymanBreakDropoutSummary
        Frozen dataclass with observed-frame Lyman-limit and :math:`\\mathrm{Ly}\\alpha`
        wavelengths alongside Madau (1995) transmission in the :math:`\\mathrm{Ly}\\alpha`
        forest (rest-frame :math:`1120\\,\\text{Å}`) and blueward of the Lyman limit
        (rest-frame :math:`880\\,\\text{Å}`).
    """
    z_s = _validate_non_negative(z_source, "z_source")
    lam_ll_obs, lam_lya_obs = lyman_break_observed_wavelengths_angstrom(z_s)
    one_plus_z = 1.0 + z_s
    t_forest = madau95_igm_transmission(1120.0 * one_plus_z, z_s)
    t_ll_blue = madau95_igm_transmission(880.0 * one_plus_z, z_s)
    return LymanBreakDropoutSummary(
        z_source=z_s,
        lambda_lyman_limit_obs_angstrom=lam_ll_obs,
        lambda_lya_obs_angstrom=lam_lya_obs,
        transmission_lya_forest_mid=t_forest,
        transmission_blueward_lyman_limit=t_ll_blue,
    )


@dataclass(frozen=True)
class EblPairProductionThreshold:
    """Head-on :math:`\\gamma\\gamma \\to e^+e^-` EBL pair-production threshold summary.

    Attributes
    ----------
    gamma_energy_tev : float
        Incident :math:`\\gamma`-ray energy in TeV.
    threshold_photon_energy_ev : float
        Minimum head-on EBL target photon energy :math:`E_{\\mathrm{th}}` in eV.
    threshold_wavelength_micron : float
        Maximum head-on EBL target photon wavelength :math:`\\lambda_{\\mathrm{th}}`
        in microns.
    """

    gamma_energy_tev: float
    threshold_photon_energy_ev: float
    threshold_wavelength_micron: float


def ebl_pair_production_summary(gamma_energy_tev: float) -> EblPairProductionThreshold:
    """Compute head-on EBL pair-production threshold energy and wavelength.

    Parameters
    ----------
    gamma_energy_tev : float
        Incident :math:`\\gamma`-ray energy :math:`E_\\gamma > 0` in TeV.

    Returns
    -------
    EblPairProductionThreshold
        Frozen dataclass containing the gamma-ray energy, threshold EBL photon
        energy in eV, and maximum EBL photon wavelength in microns.
    """
    e_tev = _validate_positive(gamma_energy_tev, "gamma_energy_tev")
    e_th_ev = ebl_pair_production_threshold_ev(e_tev)
    lam_th_um = PLANCK_C_EV_MICRON / e_th_ev
    return EblPairProductionThreshold(
        gamma_energy_tev=e_tev,
        threshold_photon_energy_ev=e_th_ev,
        threshold_wavelength_micron=lam_th_um,
    )
