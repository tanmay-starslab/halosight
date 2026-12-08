"""Pure-Python Gamma-Ray Burst (GRB) prompt emission, Amati correlation, and jet collimation physics.

Zero-dependency, offline utilities for evaluating isotropic-equivalent prompt
:math:`\\gamma`-ray energetics (:math:`E_{\\gamma,\\mathrm{iso}}`), two-sided
collimated jet beaming fractions (:math:`f_b = 1 - \\cos\\theta_j`), true
beaming-corrected energies (:math:`E_\\gamma = f_b E_{\\gamma,\\mathrm{iso}}`),
the Amati :math:`E_{p,i}`--:math:`E_{\\gamma,\\mathrm{iso}}` correlation,
ISM jet-break half-opening angles (:math:`\\theta_j`), and rest-frame
:math:`T_{90}` duration / Kouveliotou et al. (1993) short--long GRB
classification without requiring ``astropy`` or ``scipy``.

All astronomical length constants follow IAU 2012/2015 exact definitions.

References
----------
- Kouveliotou, C., Meegan, C. A., Fishman, G. J., Bhat, N. P., Briggs, M. S.,
  Koshut, T. M., Paciesas, W. S., & Pendleton, G. N. (1993), ApJ, 413, L101
  (bimodal observer-frame :math:`T_{90}` duration distribution separating
  short/hard and long/soft GRBs at :math:`T_{90,\\mathrm{obs}} = 2\\,\\mathrm{s}`).
- Sari, R., Piran, T., & Halpern, J. P. (1999), ApJ, 519, L17 (jets in
  gamma-ray bursts; achromatic afterglow jet-break geometry and hydrodynamics).
- Frail, D. A., Kulkarni, S. R., Sari, R., Djorgovski, S. G., Bloom, J. S.,
  Galama, T. J., Reichart, D. E., Berger, E., Harrison, F. A., Price, P. A.,
  Yost, S. A., Diercks, A., Goodrich, R. W., & Chaffee, F. (2001), ApJ, 562,
  L55 (beaming in gamma-ray bursts: evidence for a standard energy reservoir
  :math:`E_\\gamma \\sim 10^{51}\\,\\mathrm{erg}` and ISM jet-break opening
  angle Eq. 1).
- Amati, L., Frontera, F., Tavani, M., in't Zand, J. J. M., Antonelli, A.,
  Costa, E., Feroci, M., Guidorzi, C., Heise, J., Masetti, N., Montanari, E.,
  Nicastro, L., Palazzi, E., Pian, E., Piro, L., & Soffitta, P. (2002), A&A,
  390, 81 (intrinsic spectra and energetics of BeppoSAX GRBs; discovery of the
  rest-frame :math:`E_{p,i}`--:math:`E_{\\gamma,\\mathrm{iso}}` correlation).
- Amati, L. (2006), MNRAS, 372, 233 (updated :math:`E_{p,i}`--:math:`E_{\\mathrm{iso}}`
  calibration :math:`E_{p,i} \\simeq 95\\,(E_{\\mathrm{iso}}/10^{52}\\,\\mathrm{erg})^{0.52}\\,\\mathrm{keV}`).
- Ghirlanda, G., Ghisellini, G., & Lazzati, D. (2004), ApJ, 616, 331
  (tight collimation-corrected :math:`E_{p,i}`--:math:`E_\\gamma` relation
  linking prompt peak energy and beaming-corrected energetics).
- Kumar, P., & Zhang, B. (2015), Physics Reports, 561, 1 (comprehensive review
  of gamma-ray burst prompt emission, relativistic jets, beaming corrections,
  and afterglow jet breaks).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

__all__ = [
    "AMATI02_E_PIVOT_ERG",
    "AMATI02_NORM_KEV",
    "AMATI02_SLOPE",
    "AU_CM",
    "FRAIL01_E_ISO_REF_ERG",
    "FRAIL01_ETA_GAMMA_REF",
    "FRAIL01_N_ISM_REF_CM3",
    "FRAIL01_THETA_REF_RAD",
    "KOUVELIOTOU93_T90_SPLIT_S",
    "MPC_CM",
    "PC_CM",
    "GrbDurationClass",
    "GrbPromptSummary",
    "amati02_ep_rest_kev",
    "frail01_jet_opening_angle_deg",
    "grb_beaming_factor",
    "grb_collimated_energy_erg",
    "grb_e_iso_erg",
    "grb_prompt_summary",
    "grb_rest_t90_and_class",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Megaparsec [cm] (= 10^6 pc).
MPC_CM: float = 1.0e6 * PC_CM

#: Default Amati (2002, 2006) rest-frame peak energy normalization [keV] at 10^52 erg.
AMATI02_NORM_KEV: float = 95.0

#: Default Amati (2002, 2006) power-law slope :math:`m`.
AMATI02_SLOPE: float = 0.52

#: Default Amati (2002, 2006) pivot isotropic energy [erg].
AMATI02_E_PIVOT_ERG: float = 1.0e52

#: Frail et al. (2001, Eq. 1) reference ISM jet half-opening angle [rad].
FRAIL01_THETA_REF_RAD: float = 0.057

#: Frail et al. (2001, Eq. 1) reference isotropic-equivalent energy [erg].
FRAIL01_E_ISO_REF_ERG: float = 1.0e53

#: Frail et al. (2001, Eq. 1) reference circumburst ISM number density [cm^-3].
FRAIL01_N_ISM_REF_CM3: float = 0.1

#: Frail et al. (2001, Eq. 1) reference prompt gamma-ray radiative efficiency.
FRAIL01_ETA_GAMMA_REF: float = 0.2

#: Kouveliotou et al. (1993) canonical observer-frame short/long GRB boundary [s].
KOUVELIOTOU93_T90_SPLIT_S: float = 2.0

GrbDurationClass = Literal["short_grb", "long_grb"]


@dataclass(frozen=True)
class GrbPromptSummary:
    """Self-consistent prompt energetics, duration, and collimation summary for a GRB.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}`.
    fluence_erg_cm2 : float
        Observer-frame prompt fluence :math:`S_\\gamma` in
        :math:`\\mathrm{erg\\,cm^{-2}}`.
    k_corr : float
        Bolometric :math:`k`-correction factor mapping the observed bandpass
        to the standard rest-frame band (e.g., 1--10,000 keV).
    e_iso_erg : float
        Isotropic-equivalent prompt :math:`\\gamma`-ray energy
        :math:`E_{\\gamma,\\mathrm{iso}}` in :math:`\\mathrm{erg}`.
    t90_obs_s : float
        Observer-frame duration :math:`T_{90,\\mathrm{obs}}` in seconds.
    t90_rest_s : float
        Rest-frame duration :math:`T_{90,\\mathrm{rest}} = T_{90,\\mathrm{obs}} / (1 + z)`
        in seconds.
    duration_class : GrbDurationClass
        Kouveliotou et al. (1993) observer-frame classification
        (``"short_grb"`` or ``"long_grb"``).
    ep_rest_amati_kev : float
        Amati-relation predicted rest-frame spectral peak energy
        :math:`E_{p,i}` in :math:`\\mathrm{keV}`.
    jet_half_angle_deg : float
        Jet half-opening angle :math:`\\theta_j` in degrees
        (:math:`0 < \\theta_j \\le 90`).
    beaming_factor : float
        Two-sided geometric beaming fraction
        :math:`f_b = 1 - \\cos\\theta_j \\in (0, 1]`.
    e_gamma_erg : float
        True beaming-corrected prompt :math:`\\gamma`-ray energy
        :math:`E_\\gamma = f_b E_{\\gamma,\\mathrm{iso}}` in :math:`\\mathrm{erg}`.
    """

    redshift: float
    luminosity_distance_mpc: float
    fluence_erg_cm2: float
    k_corr: float
    e_iso_erg: float
    t90_obs_s: float
    t90_rest_s: float
    duration_class: GrbDurationClass
    ep_rest_amati_kev: float
    jet_half_angle_deg: float
    beaming_factor: float
    e_gamma_erg: float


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


def _validate_unit_interval_open_zero(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if not (0.0 < out <= 1.0):
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


def _validate_jet_angle_deg(value: float, name: str = "jet_half_angle_deg") -> float:
    out = _require_finite_float(value, name)
    if not (0.0 < out <= 90.0):
        raise ValueError(f"{name} must lie in (0, 90] degrees, got {value!r}")
    return out


def grb_e_iso_erg(
    fluence_erg_cm2: float,
    luminosity_distance_mpc: float,
    redshift: float,
    *,
    k_corr: float = 1.0,
) -> float:
    """Compute isotropic-equivalent prompt :math:`\\gamma`-ray energy :math:`E_{\\gamma,\\mathrm{iso}}`.

    Evaluates the exact cosmological fluence-to-energy conversion
    (Bloom, Frail & Sari 2001; Amati et al. 2002; Kumar & Zhang 2015):

    .. math::
        E_{\\gamma,\\mathrm{iso}} = \\frac{4 \\pi D_L^2 \\, S_\\gamma \\, k_{\\mathrm{corr}}}{1 + z}

    The :math:`(1 + z)^{-1}` factor is exact because fluence
    :math:`S_\\gamma = \\int F_\\gamma(t_{\\mathrm{obs}})\\,dt_{\\mathrm{obs}}`
    is time-integrated in the observer frame, where cosmological time dilation
    stretches the burst duration by :math:`(1 + z)` relative to the rest frame.

    Parameters
    ----------
    fluence_erg_cm2 : float
        Observer-frame prompt :math:`\\gamma`-ray fluence :math:`S_\\gamma`
        in :math:`\\mathrm{erg\\,cm^{-2}}` (:math:`> 0`).
    luminosity_distance_mpc : float
        Cosmological luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}`
        (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).
    k_corr : float, optional
        Bolometric :math:`k`-correction factor (:math:`> 0`, default ``1.0``).

    Returns
    -------
    float
        Isotropic-equivalent prompt energy :math:`E_{\\gamma,\\mathrm{iso}}`
        in :math:`\\mathrm{erg}`.
    """
    fluence = _validate_positive(fluence_erg_cm2, "fluence_erg_cm2")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    k = _validate_positive(k_corr, "k_corr")

    d_l_cm = d_l_mpc * MPC_CM
    return (4.0 * math.pi * d_l_cm * d_l_cm * fluence * k) / (1.0 + z)


def grb_beaming_factor(jet_half_angle_deg: float) -> float:
    """Compute the two-sided collimated jet beaming fraction :math:`f_b`.

    For a bipolar conical jet with half-opening angle :math:`\\theta_j`, the
    solid angle subtended by both jets is
    :math:`\\Omega_j = 4\\pi (1 - \\cos\\theta_j)`, giving the geometric
    beaming fraction (Frail et al. 2001; Kumar & Zhang 2015):

    .. math::
        f_b = 1 - \\cos\\theta_j = 2 \\sin^2\\!\\left(\\frac{\\theta_j}{2}\\right) \\in (0, 1]

    The half-angle identity :math:`2\\sin^2(\\theta_j / 2)` avoids catastrophic
    floating-point cancellation for tightly collimated jets
    (:math:`\\theta_j \\ll 1\\,\\mathrm{rad}`), recovering
    :math:`f_b \\approx \\theta_j^2 / 2` to machine precision, and returns
    exact ``1.0`` at the isotropic limit :math:`\\theta_j = 90^\\circ`.

    Parameters
    ----------
    jet_half_angle_deg : float
        Jet half-opening angle :math:`\\theta_j` in degrees
        (:math:`0 < \\theta_j \\le 90`).

    Returns
    -------
    float
        Dimensionless beaming fraction :math:`f_b \\in (0, 1]`.
    """
    theta_deg = _validate_jet_angle_deg(jet_half_angle_deg, "jet_half_angle_deg")
    if theta_deg == 90.0:
        return 1.0
    sin_half = math.sin(0.5 * math.radians(theta_deg))
    return 2.0 * sin_half * sin_half


def grb_collimated_energy_erg(e_iso_erg: float, jet_half_angle_deg: float) -> float:
    """Compute true beaming-corrected prompt :math:`\\gamma`-ray energy :math:`E_\\gamma`.

    Evaluates (Frail et al. 2001; Ghirlanda, Ghisellini & Lazzati 2004;
    Kumar & Zhang 2015):

    .. math::
        E_\\gamma = f_b(\\theta_j) \\, E_{\\gamma,\\mathrm{iso}}
                  = \\left(1 - \\cos\\theta_j\\right) E_{\\gamma,\\mathrm{iso}}

    Empirically, :math:`E_\\gamma` clusters much more tightly than
    :math:`E_{\\gamma,\\mathrm{iso}}`, around :math:`\\sim 10^{51}\\,\\mathrm{erg}`
    for canonical long GRBs (Frail et al. 2001).

    Parameters
    ----------
    e_iso_erg : float
        Isotropic-equivalent prompt energy :math:`E_{\\gamma,\\mathrm{iso}}`
        in :math:`\\mathrm{erg}` (:math:`> 0`).
    jet_half_angle_deg : float
        Jet half-opening angle :math:`\\theta_j` in degrees
        (:math:`0 < \\theta_j \\le 90`).

    Returns
    -------
    float
        Beaming-corrected prompt energy :math:`E_\\gamma` in :math:`\\mathrm{erg}`.
    """
    e_iso = _validate_positive(e_iso_erg, "e_iso_erg")
    f_b = grb_beaming_factor(jet_half_angle_deg)
    return f_b * e_iso


def amati02_ep_rest_kev(
    e_iso_erg: float,
    *,
    norm_kev: float = AMATI02_NORM_KEV,
    slope_m: float = AMATI02_SLOPE,
    e_pivot_erg: float = AMATI02_E_PIVOT_ERG,
) -> float:
    """Compute the Amati rest-frame spectral peak energy :math:`E_{p,i}` from :math:`E_{\\gamma,\\mathrm{iso}}`.

    Evaluates the Amati et al. (2002, A&A, 390, 81) / Amati (2006, MNRAS, 372,
    233) empirical prompt correlation for long GRBs:

    .. math::
        E_{p,i} = K \\left(\\frac{E_{\\gamma,\\mathrm{iso}}}{E_{\\mathrm{pivot}}}\\right)^{m}

    with default parameters :math:`K = 95\\,\\mathrm{keV}`, :math:`m = 0.52`,
    and :math:`E_{\\mathrm{pivot}} = 10^{52}\\,\\mathrm{erg}`. Returns exact
    ``norm_kev`` when ``e_iso_erg == e_pivot_erg``.

    Parameters
    ----------
    e_iso_erg : float
        Isotropic-equivalent prompt energy :math:`E_{\\gamma,\\mathrm{iso}}`
        in :math:`\\mathrm{erg}` (:math:`> 0`).
    norm_kev : float, optional
        Rest-frame peak energy normalization :math:`K` at ``e_pivot_erg``
        in :math:`\\mathrm{keV}` (:math:`> 0`, default ``95.0``).
    slope_m : float, optional
        Power-law slope :math:`m` (:math:`> 0`, default ``0.52``).
    e_pivot_erg : float, optional
        Pivot isotropic energy :math:`E_{\\mathrm{pivot}}` in :math:`\\mathrm{erg}`
        (:math:`> 0`, default ``1.0e52``).

    Returns
    -------
    float
        Predicted rest-frame peak energy :math:`E_{p,i}` in :math:`\\mathrm{keV}`.
    """
    e_iso = _validate_positive(e_iso_erg, "e_iso_erg")
    norm = _validate_positive(norm_kev, "norm_kev")
    slope = _validate_positive(slope_m, "slope_m")
    pivot = _validate_positive(e_pivot_erg, "e_pivot_erg")

    return norm * math.pow(e_iso / pivot, slope)


def frail01_jet_opening_angle_deg(
    t_jet_days: float,
    e_iso_erg: float,
    redshift: float,
    *,
    n_ism_cm3: float = FRAIL01_N_ISM_REF_CM3,
    eta_gamma: float = FRAIL01_ETA_GAMMA_REF,
) -> float:
    """Infer ISM jet half-opening angle :math:`\\theta_j` from the afterglow jet-break time.

    Evaluates Frail et al. (2001, ApJ, 562, L55, Eq. 1) based on the
    uniform-density ISM blast-wave jet-break model of Sari, Piran & Halpern
    (1999, ApJ, 519, L17):

    .. math::
        \\theta_j = 0.057\\,\\mathrm{rad}
                    \\left(\\frac{t_j}{1\\,\\mathrm{day}}\\right)^{3/8}
                    \\left(\\frac{1 + z}{2}\\right)^{-3/8}
                    \\left(\\frac{E_{\\gamma,\\mathrm{iso}}}{10^{53}\\,\\mathrm{erg}}\\right)^{-1/8}
                    \\left(\\frac{\\eta_\\gamma}{0.2}\\right)^{1/8}
                    \\left(\\frac{n}{0.1\\,\\mathrm{cm}^{-3}}\\right)^{1/8}

    converted to degrees. At the reference parameters
    (:math:`t_j = 1\\,\\mathrm{day}`, :math:`z = 1`,
    :math:`E_{\\gamma,\\mathrm{iso}} = 10^{53}\\,\\mathrm{erg}`,
    :math:`n = 0.1\\,\\mathrm{cm}^{-3}`, :math:`\\eta_\\gamma = 0.2`),
    :math:`\\theta_j = 0.057\\,\\mathrm{rad} \\approx 3.27^\\circ`.

    Notes
    -----
    This analytical scaling assumes a relativistic top-hat jet expanding into a
    homogeneous ISM (:math:`\\theta_j \\ll 1\\,\\mathrm{rad}`); extreme
    combinations of very large :math:`t_j` and low :math:`E_{\\gamma,\\mathrm{iso}}`
    can yield formal values exceeding :math:`90^\\circ`, outside the collimated
    regime.

    Parameters
    ----------
    t_jet_days : float
        Observer-frame achromatic jet-break time :math:`t_j` in days (:math:`> 0`).
    e_iso_erg : float
        Isotropic-equivalent prompt energy :math:`E_{\\gamma,\\mathrm{iso}}`
        in :math:`\\mathrm{erg}` (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).
    n_ism_cm3 : float, optional
        Uniform circumburst ISM number density :math:`n` in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`, default ``0.1``).
    eta_gamma : float, optional
        Prompt :math:`\\gamma`-ray radiative efficiency :math:`\\eta_\\gamma`
        (:math:`0 < \\eta_\\gamma \\le 1`, default ``0.2``).

    Returns
    -------
    float
        Inferred jet half-opening angle :math:`\\theta_j` in degrees.
    """
    t_j = _validate_positive(t_jet_days, "t_jet_days")
    e_iso = _validate_positive(e_iso_erg, "e_iso_erg")
    z = _validate_non_negative(redshift, "redshift")
    n_ism = _validate_positive(n_ism_cm3, "n_ism_cm3")
    eta = _validate_unit_interval_open_zero(eta_gamma, "eta_gamma")

    theta_rad = (
        FRAIL01_THETA_REF_RAD
        * math.pow(t_j / ((1.0 + z) / 2.0), 0.375)
        * math.pow(
            (eta / FRAIL01_ETA_GAMMA_REF) * (n_ism / FRAIL01_N_ISM_REF_CM3) / (e_iso / FRAIL01_E_ISO_REF_ERG),
            0.125,
        )
    )
    return math.degrees(theta_rad)


def grb_rest_t90_and_class(t90_obs_s: float, redshift: float) -> tuple[float, GrbDurationClass]:
    """Compute rest-frame :math:`T_{90,\\mathrm{rest}}` and Kouveliotou et al. (1993) duration class.

    Applies cosmological time-dilation correction to the observer-frame
    duration:

    .. math::
        T_{90,\\mathrm{rest}} = \\frac{T_{90,\\mathrm{obs}}}{1 + z}

    and classifies the burst using the canonical Kouveliotou et al. (1993,
    ApJ, 413, L101) boundary on the **observer-frame** duration
    :math:`T_{90,\\mathrm{obs}}`:

    - ``"short_grb"`` if :math:`T_{90,\\mathrm{obs}} < 2.0\\,\\mathrm{s}`
    - ``"long_grb"`` if :math:`T_{90,\\mathrm{obs}} \\ge 2.0\\,\\mathrm{s}`

    Because the standard BATSE/Fermi/Swift classification cut is defined in the
    observer frame, a high-redshift long GRB can have
    :math:`T_{90,\\mathrm{rest}} < 2.0\\,\\mathrm{s}` while still being
    classified as ``"long_grb"`` when :math:`T_{90,\\mathrm{obs}} \\ge 2.0\\,\\mathrm{s}`.

    Parameters
    ----------
    t90_obs_s : float
        Observer-frame :math:`T_{90}` duration in seconds (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).

    Returns
    -------
    tuple[float, GrbDurationClass]
        ``(t90_rest_s, duration_class)`` where ``t90_rest_s`` is in seconds and
        ``duration_class`` is ``"short_grb"`` or ``"long_grb"``.
    """
    t90_obs = _validate_positive(t90_obs_s, "t90_obs_s")
    z = _validate_non_negative(redshift, "redshift")

    t90_rest = t90_obs / (1.0 + z)
    duration_class: GrbDurationClass = (
        "short_grb" if t90_obs < KOUVELIOTOU93_T90_SPLIT_S else "long_grb"
    )
    return t90_rest, duration_class


def grb_prompt_summary(
    fluence_erg_cm2: float,
    luminosity_distance_mpc: float,
    redshift: float,
    t90_obs_s: float,
    *,
    jet_half_angle_deg: float | None = None,
    t_jet_days: float | None = None,
    k_corr: float = 1.0,
    n_ism_cm3: float = FRAIL01_N_ISM_REF_CM3,
    eta_gamma: float = FRAIL01_ETA_GAMMA_REF,
    norm_kev: float = AMATI02_NORM_KEV,
    slope_m: float = AMATI02_SLOPE,
    e_pivot_erg: float = AMATI02_E_PIVOT_ERG,
) -> GrbPromptSummary:
    """Assemble a complete :class:`GrbPromptSummary` from prompt observables and jet geometry.

    Exactly one of ``jet_half_angle_deg`` or ``t_jet_days`` must be provided.
    When ``t_jet_days`` is supplied, the jet half-opening angle is inferred via
    :func:`frail01_jet_opening_angle_deg` and checked against the physical
    collimated domain :math:`(0, 90]^\\circ`.

    Parameters
    ----------
    fluence_erg_cm2 : float
        Observer-frame prompt fluence :math:`S_\\gamma` in
        :math:`\\mathrm{erg\\,cm^{-2}}` (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}` (:math:`> 0`).
    redshift : float
        Cosmological redshift :math:`z` (:math:`\\ge 0`).
    t90_obs_s : float
        Observer-frame duration :math:`T_{90,\\mathrm{obs}}` in seconds (:math:`> 0`).
    jet_half_angle_deg : float | None, optional
        Direct jet half-opening angle :math:`\\theta_j` in degrees
        (:math:`0 < \\theta_j \\le 90`). Mutually exclusive with ``t_jet_days``.
    t_jet_days : float | None, optional
        Observer-frame jet-break time :math:`t_j` in days (:math:`> 0`), used
        to infer :math:`\\theta_j` via :func:`frail01_jet_opening_angle_deg`.
        Mutually exclusive with ``jet_half_angle_deg``.
    k_corr : float, optional
        Bolometric :math:`k`-correction factor (:math:`> 0`, default ``1.0``).
    n_ism_cm3 : float, optional
        Circumburst ISM density :math:`n` in :math:`\\mathrm{cm}^{-3}`
        (used when ``t_jet_days`` is given; default ``0.1``).
    eta_gamma : float, optional
        Prompt radiative efficiency :math:`\\eta_\\gamma \\in (0, 1]`
        (used when ``t_jet_days`` is given; default ``0.2``).
    norm_kev : float, optional
        Amati normalization :math:`K` in :math:`\\mathrm{keV}` (default ``95.0``).
    slope_m : float, optional
        Amati power-law slope :math:`m` (default ``0.52``).
    e_pivot_erg : float, optional
        Amati pivot energy in :math:`\\mathrm{erg}` (default ``1.0e52``).

    Returns
    -------
    GrbPromptSummary
        Frozen dataclass containing isotropic/collimated energies, Amati peak
        energy, beaming factor, and rest-frame duration classification.
    """
    if (jet_half_angle_deg is None) == (t_jet_days is None):
        raise ValueError("Provide exactly one of jet_half_angle_deg or t_jet_days")

    fluence = _validate_positive(fluence_erg_cm2, "fluence_erg_cm2")
    d_l_mpc = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    t90_obs = _validate_positive(t90_obs_s, "t90_obs_s")
    k = _validate_positive(k_corr, "k_corr")

    e_iso = grb_e_iso_erg(fluence, d_l_mpc, z, k_corr=k)
    t90_rest, duration_class = grb_rest_t90_and_class(t90_obs, z)
    ep_rest = amati02_ep_rest_kev(
        e_iso,
        norm_kev=norm_kev,
        slope_m=slope_m,
        e_pivot_erg=e_pivot_erg,
    )

    if jet_half_angle_deg is not None:
        theta_deg = _validate_jet_angle_deg(jet_half_angle_deg, "jet_half_angle_deg")
    else:
        assert t_jet_days is not None
        theta_deg = frail01_jet_opening_angle_deg(
            t_jet_days,
            e_iso,
            z,
            n_ism_cm3=n_ism_cm3,
            eta_gamma=eta_gamma,
        )
        theta_deg = _validate_jet_angle_deg(theta_deg, "inferred jet_half_angle_deg")

    f_b = grb_beaming_factor(theta_deg)
    e_gamma = f_b * e_iso

    return GrbPromptSummary(
        redshift=z,
        luminosity_distance_mpc=d_l_mpc,
        fluence_erg_cm2=fluence,
        k_corr=k,
        e_iso_erg=e_iso,
        t90_obs_s=t90_obs,
        t90_rest_s=t90_rest,
        duration_class=duration_class,
        ep_rest_amati_kev=ep_rest,
        jet_half_angle_deg=theta_deg,
        beaming_factor=f_b,
        e_gamma_erg=e_gamma,
    )
