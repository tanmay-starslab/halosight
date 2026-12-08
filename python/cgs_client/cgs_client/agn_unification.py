"""Pure-Python AGN unification, bolometric corrections, alpha_ox, and fundamental plane.

Zero-dependency, offline utilities for active galactic nucleus (AGN) multi-wavelength
diagnostics and unification scaling relations without requiring ``astropy`` or ``scipy``:

- Graphite dust torus sublimation radius (Barvainis 1987, ApJ 320, 537, Eq. 5).
- Optical-to-X-ray spectral index :math:`\\alpha_{\\mathrm{ox}}` (Tananbaum et al. 1979)
  and its UV luminosity anti-correlation (Just et al. 2007, ApJ 665, 1004, Eq. 3).
- Radio-loudness parameter :math:`R` and radio-loud / radio-quiet classification
  (Kellermann et al. 1989, AJ 98, 1195).
- Hard X-ray (2--10 keV) luminosity-dependent bolometric correction
  (Marconi et al. 2004, MNRAS 351, 169, Eq. 21) and optical 5100 A bolometric
  correction (Richards et al. 2006, ApJS 166, 470).
- Fundamental plane of black hole activity relating 5 GHz radio luminosity,
  2--10 keV X-ray luminosity, and black hole mass (Merloni, Heinz & di Matteo 2003,
  MNRAS 345, 1057, Eq. 15).

All physical constants follow IAU 2015 Resolution B3 and CODATA 2018 / SI 2019
CGS conventions.

References
----------
- Tananbaum, H., Avni, Y., Branduardi, G., et al. (1979), ApJ, 234, L9
  (X-ray studies of quasars with the Einstein Observatory; definition of
  :math:`\\alpha_{\\mathrm{ox}}`).
- Barvainis, R. (1987), ApJ, 320, 537 (hot dust and the near-infrared bump
  in the continuum spectra of quasars and AGN; Eq. 5 sublimation radius).
- Kellermann, K. I., Sramek, R., Schmidt, M., Shaffer, D. B., & Green, R.
  (1989), AJ, 98, 1195 (VLA observations of objects in the Palomar Bright
  Quasar Survey; radio-loudness threshold :math:`R = 10`).
- Merloni, A., Heinz, S., & di Matteo, T. (2003), MNRAS, 345, 1057
  (a Fundamental Plane of black hole activity; Eq. 15).
- Marconi, A., Risaliti, G., Gilli, R., et al. (2004), MNRAS, 351, 169
  (local supermassive black holes, relics of active galactic nuclei and the
  X-ray background; Eq. 21 hard X-ray bolometric correction).
- Richards, G. T., Lacy, M., Storrie-Lombardi, L. J., et al. (2006), ApJS,
  166, 470 (spectral energy distributions and multiwavelength selection of
  type 1 quasars; mean optical bolometric corrections).
- Just, D. W., Brandt, W. N., Shemmer, O., et al. (2007), ApJ, 665, 1004
  (the X-ray properties of the most luminous quasars from the SDSS; Eq. 3
  :math:`\\alpha_{\\mathrm{ox}}`--:math:`L_{2500}` relation).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Literal

__all__ = [
    "AGNUnificationSummary",
    "ALPHA_OX_COEFFICIENT",
    "BARVAINIS87_L_UV_PIVOT_ERG_S",
    "BARVAINIS87_R_SUB_NORM_PC",
    "BARVAINIS87_T_SUB_EXP",
    "BARVAINIS87_T_SUB_PIVOT_K",
    "FUNDAMENTAL_PLANE_INTERCEPT",
    "FUNDAMENTAL_PLANE_MASS_SLOPE",
    "FUNDAMENTAL_PLANE_XRAY_SLOPE",
    "JUST07_ALPHA_OX_INTERCEPT",
    "JUST07_ALPHA_OX_SLOPE",
    "KELLERMANN89_RADIO_LOUD_THRESHOLD",
    "L_SUN_ERG_S",
    "MARCONI04_XRAY_BC_COEFFS",
    "RICHARDS06_BC_1350",
    "RICHARDS06_BC_3000",
    "RICHARDS06_BC_5100",
    "RadioLoudnessClass",
    "RadioLoudnessResult",
    "alpha_ox_from_luminosities",
    "classify_radio_loudness",
    "dust_sublimation_radius_pc",
    "fundamental_plane_radio_luminosity_erg_s",
    "just07_alpha_ox_from_l2500",
    "kellermann_radio_loudness",
    "marconi04_xray_bolometric_correction",
    "richards06_optical_bolometric_luminosity_erg_s",
    "summarize_agn_unification",
]

RadioLoudnessClass = Literal["radio-loud", "radio-quiet"]

#: Nominal solar luminosity [erg s^-1] (IAU 2015 Resolution B3 exact).
L_SUN_ERG_S: float = 3.828e33

#: Barvainis (1987, ApJ 320, 537, Eq. 5) graphite dust sublimation radius normalization [pc].
BARVAINIS87_R_SUB_NORM_PC: float = 1.3

#: Barvainis (1987) UV luminosity pivot [erg s^-1].
BARVAINIS87_L_UV_PIVOT_ERG_S: float = 1.0e46

#: Barvainis (1987) canonical graphite dust sublimation temperature pivot [K].
BARVAINIS87_T_SUB_PIVOT_K: float = 1500.0

#: Barvainis (1987) sublimation temperature power-law exponent.
BARVAINIS87_T_SUB_EXP: float = -2.8

#: Tananbaum et al. (1979) optical-to-X-ray spectral index conversion factor:
#: ``1 / log10(nu_2keV / nu_2500A) = 0.383788...``, standardized as ``0.3838``.
ALPHA_OX_COEFFICIENT: float = 0.3838

#: Just et al. (2007, ApJ 665, 1004, Eq. 3) slope of alpha_ox vs log10(L_nu,2500).
JUST07_ALPHA_OX_SLOPE: float = -0.140

#: Just et al. (2007, ApJ 665, 1004, Eq. 3) intercept of alpha_ox vs log10(L_nu,2500).
JUST07_ALPHA_OX_INTERCEPT: float = 2.705

#: Kellermann et al. (1989, AJ 98, 1195) radio-loudness threshold R = f_5GHz / f_4400A.
KELLERMANN89_RADIO_LOUD_THRESHOLD: float = 10.0

#: Marconi et al. (2004, MNRAS 351, 169, Eq. 21) polynomial coefficients
#: ``(c0, c1, c2, c3)`` for ``log10(L_bol / L_2-10keV) = sum_i c_i L^i``
#: where ``L = log10(L_bol / L_sun) - 12``.
MARCONI04_XRAY_BC_COEFFS: tuple[float, float, float, float] = (
    1.54,
    0.24,
    0.012,
    -0.0015,
)

#: Richards et al. (2006, ApJS 166, 470, Table 12 / Fig. 12) mean bolometric
#: correction at rest-frame 5100 A: ``L_bol = 10.3 * (lambda L_lambda)_5100``.
RICHARDS06_BC_5100: float = 10.3

#: Richards et al. (2006, ApJS 166, 470) mean bolometric correction at 3000 A.
RICHARDS06_BC_3000: float = 5.62

#: Richards et al. (2006, ApJS 166, 470) mean bolometric correction at 1350 A.
RICHARDS06_BC_1350: float = 3.81

#: Merloni, Heinz & di Matteo (2003, MNRAS 345, 1057, Eq. 15) X-ray slope.
FUNDAMENTAL_PLANE_XRAY_SLOPE: float = 0.60

#: Merloni, Heinz & di Matteo (2003, MNRAS 345, 1057, Eq. 15) black hole mass slope.
FUNDAMENTAL_PLANE_MASS_SLOPE: float = 0.78

#: Merloni, Heinz & di Matteo (2003, MNRAS 345, 1057, Eq. 15) constant intercept.
FUNDAMENTAL_PLANE_INTERCEPT: float = 7.33


@dataclass(frozen=True)
class RadioLoudnessResult:
    """Kellermann et al. (1989) radio-loudness ratio and AGN radio classification.

    Attributes
    ----------
    radio_loudness_r : float
        Dimensionless ratio :math:`R = f_{\\nu,5\\,\\mathrm{GHz}} / f_{\\nu,4400\\,\\mathrm{\\AA}}`.
    classification : {'radio-loud', 'radio-quiet'}
        ``"radio-loud"`` if :math:`R \\ge 10`, else ``"radio-quiet"``.
    f_nu_5ghz : float
        Input 5 GHz flux density in user-supplied units.
    f_nu_4400a : float
        Input 4400 A (B-band) flux density in the same units as ``f_nu_5ghz``.
    """

    radio_loudness_r: float
    classification: RadioLoudnessClass
    f_nu_5ghz: float
    f_nu_4400a: float


@dataclass(frozen=True)
class AGNUnificationSummary:
    """Multi-wavelength AGN unification diagnostic bundle.

    Attributes
    ----------
    l_bol_erg_s : float
        Bolometric luminosity [erg s^-1].
    dust_sublimation_radius_pc : float
        Barvainis (1987) graphite dust sublimation radius [pc].
    xray_bolometric_correction : float
        Marconi et al. (2004) hard X-ray (2--10 keV) bolometric correction
        :math:`k_X = L_{\\mathrm{bol}} / L_{2-10\\,\\mathrm{keV}}`.
    l_x_2_10_erg_s : float
        Implied 2--10 keV X-ray luminosity ``l_bol_erg_s / k_X`` [erg s^-1].
    alpha_ox_expected : float or None
        Just et al. (2007) expected :math:`\\alpha_{\\mathrm{ox}}` if
        ``l_nu_2500_erg_s_hz`` was supplied, otherwise ``None``.
    fundamental_plane_l_r_erg_s : float or None
        Merloni et al. (2003) 5 GHz radio luminosity :math:`\\nu L_\\nu(5\\,\\mathrm{GHz})`
        [erg s^-1] if ``m_bh_msun`` was supplied, otherwise ``None``.
    """

    l_bol_erg_s: float
    dust_sublimation_radius_pc: float
    xray_bolometric_correction: float
    l_x_2_10_erg_s: float
    alpha_ox_expected: float | None = None
    fundamental_plane_l_r_erg_s: float | None = None


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _validate_positive(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite positive real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out) or out <= 0.0:
        raise ValueError(f"{name} must be finite and > 0, got {value!r}")
    return out


def dust_sublimation_radius_pc(
    l_uv_erg_s: float,
    *,
    t_sub_k: float = BARVAINIS87_T_SUB_PIVOT_K,
) -> float:
    """Compute the Barvainis (1987) graphite dust sublimation radius in parsecs.

    Implements Barvainis (1987, ApJ 320, 537, Eq. 5) for graphite grains
    heated by an AGN UV continuum:

    .. math::

        R_{\\mathrm{sub}} = 1.3\\,\\mathrm{pc}
        \\left(\\frac{L_{\\mathrm{UV}}}{10^{46}\\,\\mathrm{erg\\,s^{-1}}}\\right)^{1/2}
        \\left(\\frac{T_{\\mathrm{sub}}}{1500\\,\\mathrm{K}}\\right)^{-2.8}

    Parameters
    ----------
    l_uv_erg_s : float
        Ionizing/UV continuum luminosity :math:`L_{\\mathrm{UV}}` [erg s^-1].
        Must be finite and strictly positive.
    t_sub_k : float, optional
        Dust sublimation temperature [K]. Defaults to ``1500.0`` K (graphite).
        Must be finite and strictly positive.

    Returns
    -------
    float
        Dust sublimation radius :math:`R_{\\mathrm{sub}}` [pc]. Evaluates to
        exactly ``1.3`` pc at ``l_uv_erg_s=1e46`` and ``t_sub_k=1500.0``.

    Raises
    ------
    ValueError
        If ``l_uv_erg_s`` or ``t_sub_k`` is boolean, non-numeric, non-finite,
        or ``<= 0``.
    """
    l_uv = _validate_positive(l_uv_erg_s, "l_uv_erg_s")
    t_sub = _validate_positive(t_sub_k, "t_sub_k")
    return (
        BARVAINIS87_R_SUB_NORM_PC
        * math.sqrt(l_uv / BARVAINIS87_L_UV_PIVOT_ERG_S)
        * math.pow(t_sub / BARVAINIS87_T_SUB_PIVOT_K, BARVAINIS87_T_SUB_EXP)
    )


def alpha_ox_from_luminosities(l_nu_2500: float, l_nu_2kev: float) -> float:
    """Compute the Tananbaum et al. (1979) optical-to-X-ray spectral index.

    Defined as the slope of a hypothetical power law connecting rest-frame
    2500 A and 2 keV:

    .. math::

        \\alpha_{\\mathrm{ox}}
        = \\frac{\\log_{10}(L_{\\nu,2\\,\\mathrm{keV}} / L_{\\nu,2500\\,\\mathrm{\\AA}})}
               {\\log_{10}(\\nu_{2\\,\\mathrm{keV}} / \\nu_{2500\\,\\mathrm{\\AA}})}
        = 0.3838\\,\\log_{10}\\left(
            \\frac{L_{\\nu,2\\,\\mathrm{keV}}}{L_{\\nu,2500\\,\\mathrm{\\AA}}}
          \\right)

    Typical radio-quiet quasars have :math:`\\alpha_{\\mathrm{ox}} \\in [-1.8, -1.1]`.

    Parameters
    ----------
    l_nu_2500 : float
        Monochromatic luminosity density (or flux density) at rest-frame 2500 A.
        Must be finite and strictly positive, in the same units as ``l_nu_2kev``.
    l_nu_2kev : float
        Monochromatic luminosity density (or flux density) at rest-frame 2 keV.
        Must be finite and strictly positive, in the same units as ``l_nu_2500``.

    Returns
    -------
    float
        Dimensionless optical-to-X-ray spectral index :math:`\\alpha_{\\mathrm{ox}}`.

    Raises
    ------
    ValueError
        If either luminosity is boolean, non-numeric, non-finite, or ``<= 0``.
    """
    l2500 = _validate_positive(l_nu_2500, "l_nu_2500")
    l2kev = _validate_positive(l_nu_2kev, "l_nu_2kev")
    return ALPHA_OX_COEFFICIENT * math.log10(l2kev / l2500)


def just07_alpha_ox_from_l2500(l_nu_2500_erg_s_hz: float) -> float:
    """Compute the Just et al. (2007) expected :math:`\\alpha_{\\mathrm{ox}}` from :math:`L_{\\nu,2500}`.

    Implements Just et al. (2007, ApJ 665, 1004, Eq. 3):

    .. math::

        \\alpha_{\\mathrm{ox}} = -0.140\\,\\log_{10}(L_{\\nu,2500}) + 2.705

    where :math:`L_{\\nu,2500}` is in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.
    At :math:`\\log_{10} L_{\\nu,2500} = 30.0`, this gives ``-1.495``.

    Parameters
    ----------
    l_nu_2500_erg_s_hz : float
        Rest-frame 2500 A monochromatic luminosity density [erg s^-1 Hz^-1].
        Must be finite and strictly positive.

    Returns
    -------
    float
        Expected optical-to-X-ray spectral index :math:`\\alpha_{\\mathrm{ox}}`.

    Raises
    ------
    ValueError
        If ``l_nu_2500_erg_s_hz`` is boolean, non-numeric, non-finite, or ``<= 0``.
    """
    l2500 = _validate_positive(l_nu_2500_erg_s_hz, "l_nu_2500_erg_s_hz")
    return JUST07_ALPHA_OX_SLOPE * math.log10(l2500) + JUST07_ALPHA_OX_INTERCEPT


def kellermann_radio_loudness(f_nu_5ghz: float, f_nu_4400a: float) -> tuple[float, str]:
    """Compute Kellermann et al. (1989) radio loudness and classification.

    Implements Kellermann et al. (1989, AJ 98, 1195):

    .. math::

        R = \\frac{f_{\\nu,5\\,\\mathrm{GHz}}}{f_{\\nu,4400\\,\\mathrm{\\AA}}}

    Objects with :math:`R \\ge 10` are classified as ``"radio-loud"`` and those
    with :math:`R < 10` as ``"radio-quiet"``.

    Parameters
    ----------
    f_nu_5ghz : float
        Rest-frame 5 GHz flux density (e.g., mJy or erg s^-1 cm^-2 Hz^-1).
        Must be finite and strictly positive.
    f_nu_4400a : float
        Rest-frame 4400 A (B-band) flux density in the same units as
        ``f_nu_5ghz``. Must be finite and strictly positive.

    Returns
    -------
    tuple[float, str]
        ``(r_value, classification)`` where ``classification`` is
        ``"radio-loud"`` for ``r_value >= 10.0`` and ``"radio-quiet"`` for
        ``r_value < 10.0``.

    Raises
    ------
    ValueError
        If either flux density is boolean, non-numeric, non-finite, or ``<= 0``.
    """
    f5 = _validate_positive(f_nu_5ghz, "f_nu_5ghz")
    f4400 = _validate_positive(f_nu_4400a, "f_nu_4400a")
    ratio = f5 / f4400
    label: RadioLoudnessClass = "radio-loud" if ratio >= KELLERMANN89_RADIO_LOUD_THRESHOLD else "radio-quiet"
    return (ratio, label)


def classify_radio_loudness(f_nu_5ghz: float, f_nu_4400a: float) -> RadioLoudnessResult:
    """Compute Kellermann et al. (1989) radio loudness as a frozen dataclass.

    Parameters
    ----------
    f_nu_5ghz : float
        Rest-frame 5 GHz flux density. Must be finite and strictly positive.
    f_nu_4400a : float
        Rest-frame 4400 A flux density in the same units as ``f_nu_5ghz``.
        Must be finite and strictly positive.

    Returns
    -------
    RadioLoudnessResult
        Frozen result containing ``radio_loudness_r``, ``classification``,
        and the validated input flux densities.
    """
    f5 = _validate_positive(f_nu_5ghz, "f_nu_5ghz")
    f4400 = _validate_positive(f_nu_4400a, "f_nu_4400a")
    ratio = f5 / f4400
    label: RadioLoudnessClass = "radio-loud" if ratio >= KELLERMANN89_RADIO_LOUD_THRESHOLD else "radio-quiet"
    return RadioLoudnessResult(
        radio_loudness_r=ratio,
        classification=label,
        f_nu_5ghz=f5,
        f_nu_4400a=f4400,
    )


def marconi04_xray_bolometric_correction(l_bol_erg_s: float) -> float:
    """Compute the Marconi et al. (2004) hard X-ray (2--10 keV) bolometric correction.

    Implements Marconi et al. (2004, MNRAS 351, 169, Eq. 21):

    .. math::

        \\log_{10}\\left(\\frac{L_{\\mathrm{bol}}}{L_{2-10\\,\\mathrm{keV}}}\\right)
        = 1.54 + 0.24\\,\\mathcal{L} + 0.012\\,\\mathcal{L}^2 - 0.0015\\,\\mathcal{L}^3

    where :math:`\\mathcal{L} = \\log_{10}(L_{\\mathrm{bol}} / L_\\odot) - 12` and
    :math:`L_\\odot = 3.828 \\times 10^{33}\\,\\mathrm{erg\\,s^{-1}}`.
    At :math:`L_{\\mathrm{bol}} = 10^{12}\\,L_\\odot`, :math:`\\mathcal{L} = 0`
    and :math:`k_X = 10^{1.54} \\approx 34.67`.

    Parameters
    ----------
    l_bol_erg_s : float
        AGN bolometric luminosity :math:`L_{\\mathrm{bol}}` [erg s^-1].
        Must be finite and strictly positive.

    Returns
    -------
    float
        Hard X-ray bolometric correction :math:`k_X = L_{\\mathrm{bol}} / L_{2-10\\,\\mathrm{keV}}`.

    Raises
    ------
    ValueError
        If ``l_bol_erg_s`` is boolean, non-numeric, non-finite, ``<= 0``, or
        produces a non-finite bolometric correction.
    """
    l_bol = _validate_positive(l_bol_erg_s, "l_bol_erg_s")
    cal_l = math.log10(l_bol / L_SUN_ERG_S) - 12.0
    c0, c1, c2, c3 = MARCONI04_XRAY_BC_COEFFS
    log10_kx = c0 + cal_l * (c1 + cal_l * (c2 + cal_l * c3))
    try:
        kx = math.pow(10.0, log10_kx)
    except OverflowError as exc:
        raise ValueError(f"l_bol_erg_s={l_bol_erg_s!r} leads to overflow in Marconi (2004) polynomial") from exc
    if not math.isfinite(kx):
        raise ValueError(f"l_bol_erg_s={l_bol_erg_s!r} leads to non-finite bolometric correction")
    return kx


def richards06_optical_bolometric_luminosity_erg_s(
    l_5100_erg_s: float,
    *,
    bc_5100: float = RICHARDS06_BC_5100,
) -> float:
    """Estimate bolometric luminosity from :math:`\\lambda L_\\lambda(5100\\,\\mathrm{\\AA})` (Richards et al. 2006).

    Uses the Richards et al. (2006, ApJS 166, 470, Table 12 / Fig. 12) mean
    quasar optical bolometric correction :math:`BC_{5100} = 10.3`:

    .. math::

        L_{\\mathrm{bol}} = BC_{5100} \\cdot \\lambda L_\\lambda(5100\\,\\mathrm{\\AA})

    Parameters
    ----------
    l_5100_erg_s : float
        Monochromatic optical continuum luminosity
        :math:`\\lambda L_\\lambda(5100\\,\\mathrm{\\AA})` [erg s^-1].
        Must be finite and strictly positive.
    bc_5100 : float, optional
        Bolometric correction factor at 5100 A. Defaults to ``10.3``
        (Richards et al. 2006 mean SED). Must be finite and strictly positive.

    Returns
    -------
    float
        Estimated bolometric luminosity :math:`L_{\\mathrm{bol}}` [erg s^-1].

    Raises
    ------
    ValueError
        If ``l_5100_erg_s`` or ``bc_5100`` is boolean, non-numeric, non-finite,
        or ``<= 0``.
    """
    l_5100 = _validate_positive(l_5100_erg_s, "l_5100_erg_s")
    bc = _validate_positive(bc_5100, "bc_5100")
    return bc * l_5100


def fundamental_plane_radio_luminosity_erg_s(
    l_x_2_10_erg_s: float,
    m_bh_msun: float,
) -> float:
    """Compute 5 GHz radio luminosity on the Merloni et al. (2003) Fundamental Plane.

    Implements Merloni, Heinz & di Matteo (2003, MNRAS 345, 1057, Eq. 15):

    .. math::

        \\log_{10} L_R = 0.60\\,\\log_{10} L_X
        + 0.78\\,\\log_{10}\\left(\\frac{M_{\\mathrm{BH}}}{M_\\odot}\\right)
        + 7.33

    where :math:`L_R = \\nu L_\\nu(5\\,\\mathrm{GHz})` and :math:`L_X` is the
    2--10 keV X-ray luminosity, both in :math:`\\mathrm{erg\\,s^{-1}}`.

    Parameters
    ----------
    l_x_2_10_erg_s : float
        2--10 keV X-ray luminosity :math:`L_X` [erg s^-1].
        Must be finite and strictly positive.
    m_bh_msun : float
        Black hole mass :math:`M_{\\mathrm{BH}}` [M_sun].
        Must be finite and strictly positive.

    Returns
    -------
    float
        5 GHz radio luminosity :math:`L_R = \\nu L_\\nu(5\\,\\mathrm{GHz})` [erg s^-1].

    Raises
    ------
    ValueError
        If ``l_x_2_10_erg_s`` or ``m_bh_msun`` is boolean, non-numeric,
        non-finite, or ``<= 0``.
    """
    l_x = _validate_positive(l_x_2_10_erg_s, "l_x_2_10_erg_s")
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    log10_lr = (
        FUNDAMENTAL_PLANE_XRAY_SLOPE * math.log10(l_x)
        + FUNDAMENTAL_PLANE_MASS_SLOPE * math.log10(m_bh)
        + FUNDAMENTAL_PLANE_INTERCEPT
    )
    try:
        l_r = math.pow(10.0, log10_lr)
    except OverflowError as exc:
        raise ValueError("Inputs produce overflow in Merloni et al. (2003) Fundamental Plane") from exc
    if not math.isfinite(l_r):
        raise ValueError("Inputs produce non-finite radio luminosity")
    return l_r


def summarize_agn_unification(
    l_bol_erg_s: float,
    *,
    m_bh_msun: float | None = None,
    l_nu_2500_erg_s_hz: float | None = None,
    t_sub_k: float = BARVAINIS87_T_SUB_PIVOT_K,
    uv_fraction: float = 1.0,
) -> AGNUnificationSummary:
    """Build a frozen :class:`AGNUnificationSummary` from an AGN bolometric luminosity.

    Parameters
    ----------
    l_bol_erg_s : float
        Bolometric luminosity [erg s^-1]. Must be finite and strictly positive.
    m_bh_msun : float or None, optional
        Black hole mass [M_sun]. When provided, also computes the Merloni et al.
        (2003) Fundamental Plane 5 GHz radio luminosity using the Marconi et al.
        (2004) implied 2--10 keV luminosity.
    l_nu_2500_erg_s_hz : float or None, optional
        Rest-frame 2500 A monochromatic luminosity [erg s^-1 Hz^-1]. When
        provided, also computes the Just et al. (2007) expected
        :math:`\\alpha_{\\mathrm{ox}}`.
    t_sub_k : float, optional
        Dust sublimation temperature [K]. Defaults to ``1500.0`` K.
    uv_fraction : float, optional
        Fraction of :math:`L_{\\mathrm{bol}}` emitted in the UV continuum
        heating the dust torus (:math:`0 < f_{\\mathrm{UV}} \\le 1`). Defaults
        to ``1.0``.

    Returns
    -------
    AGNUnificationSummary
        Frozen summary of AGN unification diagnostics.

    Raises
    ------
    ValueError
        If any numeric input is invalid or ``uv_fraction`` is outside ``(0, 1]``.
    """
    l_bol = _validate_positive(l_bol_erg_s, "l_bol_erg_s")
    f_uv = _validate_positive(uv_fraction, "uv_fraction")
    if f_uv > 1.0:
        raise ValueError(f"uv_fraction must be in (0, 1], got {uv_fraction!r}")

    r_sub = dust_sublimation_radius_pc(l_bol * f_uv, t_sub_k=t_sub_k)
    k_x = marconi04_xray_bolometric_correction(l_bol)
    l_x = l_bol / k_x

    alpha_ox_exp: float | None = None
    if l_nu_2500_erg_s_hz is not None:
        alpha_ox_exp = just07_alpha_ox_from_l2500(l_nu_2500_erg_s_hz)

    l_r_fp: float | None = None
    if m_bh_msun is not None:
        l_r_fp = fundamental_plane_radio_luminosity_erg_s(l_x, m_bh_msun)

    return AGNUnificationSummary(
        l_bol_erg_s=l_bol,
        dust_sublimation_radius_pc=r_sub,
        xray_bolometric_correction=k_x,
        l_x_2_10_erg_s=l_x,
        alpha_ox_expected=alpha_ox_exp,
        fundamental_plane_l_r_erg_s=l_r_fp,
    )
