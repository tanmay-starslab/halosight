"""Pure-Python AGN X-ray Compton-thick obscuration, Compton recoil, and Fe K-alpha reflection diagnostics.

Zero-dependency, offline utilities for active galactic nucleus (AGN) X-ray
obscuration classification, Thomson electron-scattering optical depth,
exact Compton recoil kinematics (including the Fe K-alpha Compton shoulder),
exact analytical Klein-Nishina total scattering cross-sections with a
cancellation-free low-energy Thomson expansion, and Fe K-alpha 6.4 keV
equivalent-width reflection diagnostics without requiring ``astropy`` or
``scipy``.

Physical Models
---------------
- **Electron-scattering Thomson optical depth** :math:`\\tau_T`
  (Rybicki & Lightman 1979; Ricci et al. 2015, 2017):

  .. math::

      \\tau_T = \\left(\\frac{n_e}{n_H}\\right) \\sigma_T N_H

  where :math:`\\sigma_T = 6.6524587321 \\times 10^{-25}\\,\\mathrm{cm^2}` is
  the Thomson cross-section and :math:`n_e / n_H \\approx 1.2` for a fully
  ionized solar-abundance plasma (yielding :math:`\\tau_T = 1` at
  :math:`N_H \\approx 1.25 \\times 10^{24}\\,\\mathrm{cm^{-2}}`; for pure
  hydrogen :math:`n_e / n_H = 1.0`, :math:`\\tau_T = 1` at
  :math:`N_H = 1 / \\sigma_T \\approx 1.503 \\times 10^{24}\\,\\mathrm{cm^{-2}}`).

- **AGN X-ray column-density obscuration classification** (Ricci et al. 2015,
  2017):

  - ``"unobscured"``: :math:`N_H < 10^{22}\\,\\mathrm{cm^{-2}}`
  - ``"compton_thin_obscured"``:
    :math:`10^{22} \\le N_H < 1.5 \\times 10^{24}\\,\\mathrm{cm^{-2}}`
  - ``"compton_thick"``: :math:`N_H \\ge 1.5 \\times 10^{24}\\,\\mathrm{cm^{-2}}`

- **Exact Compton recoil photon energy** (Rybicki & Lightman 1979, Eq. 7.2):

  .. math::

      E' = \\frac{E}{1 + \\frac{E}{m_e c^2}(1 - \\cos\\theta)}

  evaluated using the cancellation-free identity
  :math:`1 - \\cos\\theta = 2\\sin^2(\\theta / 2)`. For neutral Fe K-alpha
  fluorescence photons (:math:`E = 6.4\\,\\mathrm{keV}`), exact
  :math:`180^\\circ` backscattering produces the low-energy edge of the
  first-order Compton shoulder at :math:`E' \\approx 6.24\\,\\mathrm{keV}`
  (George & Fabian 1991; Matt et al. 1997).

- **Compton wavelength shift** (Rybicki & Lightman 1979):

  .. math::

      \\Delta\\lambda = \\lambda_C (1 - \\cos\\theta),
      \\qquad \\lambda_C = \\frac{h}{m_e c} \\approx 0.0242631\\,\\text{\\AA}

- **Exact analytical Klein-Nishina total cross-section**
  (Rybicki & Lightman 1979, Eq. 7.5):

  .. math::

      \\sigma_{\\rm KN}(x) = \\frac{3}{4}\\sigma_T \\left[
          \\frac{1 + x}{x^3}\\left(\\frac{2x(1 + x)}{1 + 2x} - \\ln(1 + 2x)\\right)
          + \\frac{\\ln(1 + 2x)}{2x}
          - \\frac{1 + 3x}{(1 + 2x)^2}
      \\right]

  with :math:`x = E / (m_e c^2)`. For :math:`x < 10^{-3}`, the exact
  low-energy Thomson series
  :math:`\\sigma_T (1 - 2x + \\frac{26}{5}x^2 - \\frac{133}{10}x^3)` is used
  to eliminate :math:`O(x^{-3})` catastrophic cancellation at soft X-ray
  energies. For ultra-relativistic energies (:math:`x > 10^{8}`), the
  asymptotic Klein-Nishina limit
  :math:`\\frac{3}{8x}\\sigma_T(\\ln(2x) + \\frac{1}{2})` avoids floating-point
  overflow.

- **Fe K-alpha 6.4 keV equivalent-width Compton-thick diagnostic**
  (Matt et al. 1997; Fabian et al. 2008): reflection-dominated Compton-thick
  AGN typically exhibit neutral Fe K-alpha equivalent widths
  :math:`W_{{\\rm Fe\\,K}\\alpha} \\ge 1000\\,\\mathrm{eV}` (1 keV).

References
----------
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Wiley-Interscience (Chapter 7: Compton scattering kinematics
  and Klein-Nishina cross-section).
- George, I. M., & Fabian, A. C. (1991), MNRAS, 249, 352 (X-ray reflection
  from cold matter in AGN and Fe K-alpha fluorescence).
- Matt, G., Fabian, A. C., & Reynolds, C. S. (1997), MNRAS, 289, 175
  (Fe K-alpha equivalent width and Compton shoulder diagnostics in
  Compton-thick AGN).
- Fabian, A. C., Vasudevan, R. V., & Gandhi, P. (2008), MNRAS, 385, L43
  (radiation pressure, effective Eddington limit, and Compton-thick
  obscuration in AGN).
- Ricci, C., Ueda, Y., Koss, M. J., Trakhtenbrot, B., Bauer, F. E., &
  Gandhi, P. (2015), ApJ, 815, L13 (Compton-thick AGN in the local Universe
  from Swift/BAT).
- Ricci, C., Trakhtenbrot, B., Koss, M. J., Ueda, Y., Schawinski, K., Oh, K.,
  Lamperti, I., Mushotzky, R., Treister, E., Ho, L. C., Weigel, A., Bauer,
  F. E., Paltani, S., Fabian, A. C., Xie, Y., & Gehrels, N. (2017), ApJS,
  233, 17 (BASS X-ray spectroscopic catalog and column-density taxonomy).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AGN_OBSCURATION_CLASSES",
    "COMPTON_THICK_MIN_NH_CM2",
    "COMPTON_WAVELENGTH_ANGSTROM",
    "DEFAULT_FE_KALPHA_CT_EW_EV",
    "DEFAULT_NE_PER_H",
    "ELECTRON_REST_ENERGY_KEV",
    "FE_KALPHA_ENERGY_KEV",
    "KN_SERIES_THRESHOLD",
    "KN_ULTRAREL_THRESHOLD",
    "THOMSON_CROSS_SECTION_CM2",
    "UNOBSCURED_MAX_NH_CM2",
    "AGNReflectionDiagnostic",
    "ComptonScatterResult",
    "classify_agn_obscuration",
    "compton_scattered_energy_kev",
    "compton_wavelength_shift_angstrom",
    "evaluate_agn_reflection",
    "evaluate_compton_scattering",
    "is_compton_thick_fe_kalpha",
    "klein_nishina_total_cross_section_cm2",
    "thomson_optical_depth",
]

#: Thomson electron-scattering cross-section [cm^2] (CODATA 2018).
THOMSON_CROSS_SECTION_CM2: float = 6.6524587321e-25

#: Electron rest-mass energy m_e c^2 [keV] (CODATA 2018).
ELECTRON_REST_ENERGY_KEV: float = 510.99895000

#: Electron Compton wavelength h / (m_e c) [Angstrom] (CODATA 2018).
COMPTON_WAVELENGTH_ANGSTROM: float = 0.0242631023867

#: Neutral Fe K-alpha fluorescence line rest energy [keV] (George & Fabian 1991).
FE_KALPHA_ENERGY_KEV: float = 6.4

#: Fiducial electron-to-hydrogen number ratio n_e / n_H for solar-abundance plasma.
DEFAULT_NE_PER_H: float = 1.2

#: Upper column-density boundary [cm^-2] for unobscured AGN (Ricci et al. 2017).
UNOBSCURED_MAX_NH_CM2: float = 1.0e22

#: Lower column-density boundary [cm^-2] for Compton-thick AGN (1 / sigma_T ~ 1.5e24 cm^-2).
COMPTON_THICK_MIN_NH_CM2: float = 1.5e24

#: Canonical Fe K-alpha equivalent-width threshold [eV] for Compton-thick AGN (Matt et al. 1997).
DEFAULT_FE_KALPHA_CT_EW_EV: float = 1000.0

#: Dimensionless energy x = E / (m_e c^2) below which the low-energy Thomson series is used.
KN_SERIES_THRESHOLD: float = 1.0e-3

#: Dimensionless energy x = E / (m_e c^2) above which the ultra-relativistic limit is used.
KN_ULTRAREL_THRESHOLD: float = 1.0e8

#: Valid AGN X-ray column-density obscuration classes.
AGN_OBSCURATION_CLASSES: tuple[str, str, str] = (
    "unobscured",
    "compton_thin_obscured",
    "compton_thick",
)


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


def _validate_scatter_angle_deg(scatter_angle_deg: float) -> float:
    angle = _require_finite_float(scatter_angle_deg, "scatter_angle_deg")
    if angle < 0.0 or angle > 180.0:
        raise ValueError(f"scatter_angle_deg must lie in [0, 180], got {scatter_angle_deg!r}")
    return angle


def _one_minus_cos_deg(scatter_angle_deg: float) -> float:
    """Return exact, cancellation-free ``1 - cos(theta) = 2 * sin^2(theta / 2)``."""
    half_rad = 0.5 * math.radians(scatter_angle_deg)
    sin_half = math.sin(half_rad)
    return 2.0 * sin_half * sin_half


def thomson_optical_depth(
    n_h_cm2: float,
    *,
    n_e_per_h: float = DEFAULT_NE_PER_H,
) -> float:
    """Compute the electron-scattering Thomson optical depth :math:`\\tau_T`.

    Evaluates:

    .. math::

        \\tau_T = \\left(\\frac{n_e}{n_H}\\right) \\sigma_T N_H

    For pure hydrogen (``n_e_per_h=1.0``), :math:`\\tau_T = 1.0` occurs at
    :math:`N_H = 1 / \\sigma_T \\approx 1.503 \\times 10^{24}\\,\\mathrm{cm^{-2}}`.
    For a fully ionized solar-abundance plasma (``n_e_per_h=1.2``),
    :math:`\\tau_T = 1.0` occurs at
    :math:`N_H \\approx 1.253 \\times 10^{24}\\,\\mathrm{cm^{-2}}`.

    Parameters
    ----------
    n_h_cm2 : float
        Equivalent hydrogen column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`
        (:math:`\\ge 0`).
    n_e_per_h : float, optional
        Electron-to-hydrogen number density ratio :math:`n_e / n_H` (:math:`> 0`).
        Default is ``1.2`` (solar abundance).

    Returns
    -------
    float
        Dimensionless Thomson optical depth :math:`\\tau_T`.

    Raises
    ------
    ValueError
        If ``n_h_cm2 < 0``, ``n_e_per_h <= 0``, or any argument is boolean or
        non-finite.

    References
    ----------
    - Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
      Astrophysics*, Wiley-Interscience.
    - Ricci, C., et al. (2015), ApJ, 815, L13; Ricci, C., et al. (2017),
      ApJS, 233, 17.
    """
    nh = _validate_non_negative(n_h_cm2, "n_h_cm2")
    ne_per_h = _validate_positive(n_e_per_h, "n_e_per_h")
    tau = ne_per_h * THOMSON_CROSS_SECTION_CM2 * nh
    if not math.isfinite(tau):
        raise ValueError(f"thomson_optical_depth overflowed for n_h_cm2={n_h_cm2!r}")
    return tau


def classify_agn_obscuration(n_h_cm2: float) -> str:
    """Classify an AGN X-ray obscuration regime from its hydrogen column density.

    Applies the standard X-ray AGN column-density taxonomy (Ricci et al. 2015,
    2017):

    - ``"unobscured"``: :math:`N_H < 10^{22}\\,\\mathrm{cm^{-2}}`
    - ``"compton_thin_obscured"``:
      :math:`10^{22} \\le N_H < 1.5 \\times 10^{24}\\,\\mathrm{cm^{-2}}`
    - ``"compton_thick"``: :math:`N_H \\ge 1.5 \\times 10^{24}\\,\\mathrm{cm^{-2}}`

    Parameters
    ----------
    n_h_cm2 : float
        Equivalent hydrogen column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`
        (:math:`\\ge 0`).

    Returns
    -------
    str
        One of :data:`AGN_OBSCURATION_CLASSES`
        (``"unobscured"``, ``"compton_thin_obscured"``, or ``"compton_thick"``).

    Raises
    ------
    ValueError
        If ``n_h_cm2`` is negative, boolean, or non-finite.

    References
    ----------
    - Ricci, C., et al. (2015), ApJ, 815, L13.
    - Ricci, C., et al. (2017), ApJS, 233, 17.
    """
    nh = _validate_non_negative(n_h_cm2, "n_h_cm2")
    if nh < UNOBSCURED_MAX_NH_CM2:
        return "unobscured"
    if nh < COMPTON_THICK_MIN_NH_CM2:
        return "compton_thin_obscured"
    return "compton_thick"


def compton_scattered_energy_kev(
    energy_in_kev: float,
    scatter_angle_deg: float,
) -> float:
    """Compute the exact Compton-scattered photon energy :math:`E'` in keV.

    Evaluates the relativistic Compton recoil formula
    (Rybicki & Lightman 1979, Eq. 7.2):

    .. math::

        E' = \\frac{E}{1 + \\frac{E}{m_e c^2}(1 - \\cos\\theta)}

    using the cancellation-free identity
    :math:`1 - \\cos\\theta = 2\\sin^2(\\theta / 2)` so small-angle forward
    scattering preserves full floating-point precision and :math:`\\theta = 0^\\circ`
    returns ``energy_in_kev`` identically. At :math:`\\theta = 180^\\circ`,
    neutral Fe K-alpha photons (:math:`6.4\\,\\mathrm{keV}`) recoil to
    :math:`\\approx 6.244\\,\\mathrm{keV}`, forming the low-energy edge of the
    first-order Compton shoulder (George & Fabian 1991; Matt et al. 1997).

    Parameters
    ----------
    energy_in_kev : float
        Incident photon energy :math:`E` in keV (:math:`> 0`).
    scatter_angle_deg : float
        Photon scattering angle :math:`\\theta` in degrees, in ``[0, 180]``.

    Returns
    -------
    float
        Scattered photon energy :math:`E'` in keV.

    Raises
    ------
    ValueError
        If ``energy_in_kev <= 0``, ``scatter_angle_deg`` is outside ``[0, 180]``,
        or any argument is boolean or non-finite.

    References
    ----------
    - Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
      Astrophysics*, Eq. 7.2.
    - George, I. M., & Fabian, A. C. (1991), MNRAS, 249, 352.
    - Matt, G., Fabian, A. C., & Reynolds, C. S. (1997), MNRAS, 289, 175.
    """
    e_in = _validate_positive(energy_in_kev, "energy_in_kev")
    angle = _validate_scatter_angle_deg(scatter_angle_deg)
    one_minus_cos = _one_minus_cos_deg(angle)
    denom = 1.0 + (e_in / ELECTRON_REST_ENERGY_KEV) * one_minus_cos
    return e_in / denom


def compton_wavelength_shift_angstrom(scatter_angle_deg: float) -> float:
    """Compute the Compton wavelength shift :math:`\\Delta\\lambda` in Angstroms.

    Evaluates:

    .. math::

        \\Delta\\lambda = \\lambda_C (1 - \\cos\\theta)
        = 2 \\lambda_C \\sin^2(\\theta / 2)

    where :math:`\\lambda_C = h / (m_e c) \\approx 0.0242631\\,\\text{\\AA}`.
    Returns ``0.0`` identically at :math:`\\theta = 0^\\circ` and
    :math:`2\\lambda_C \\approx 0.0485262\\,\\text{\\AA}` at
    :math:`\\theta = 180^\\circ`.

    Parameters
    ----------
    scatter_angle_deg : float
        Photon scattering angle :math:`\\theta` in degrees, in ``[0, 180]``.

    Returns
    -------
    float
        Compton wavelength shift :math:`\\Delta\\lambda` in Angstroms.

    Raises
    ------
    ValueError
        If ``scatter_angle_deg`` is outside ``[0, 180]``, boolean, or non-finite.

    References
    ----------
    - Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
      Astrophysics*, Eq. 7.3.
    """
    angle = _validate_scatter_angle_deg(scatter_angle_deg)
    return COMPTON_WAVELENGTH_ANGSTROM * _one_minus_cos_deg(angle)


def klein_nishina_total_cross_section_cm2(energy_kev: float) -> float:
    """Compute the exact analytical Klein-Nishina total Compton cross-section.

    Evaluates the total photon-electron Compton scattering cross-section
    :math:`\\sigma_{\\rm KN}(x)` in :math:`\\mathrm{cm^2}` as a function of the
    dimensionless photon energy :math:`x = E / (m_e c^2)`
    (Rybicki & Lightman 1979, Eq. 7.5):

    .. math::

        \\sigma_{\\rm KN}(x) = \\frac{3}{4}\\sigma_T \\left[
            \\frac{1 + x}{x^3}\\left(\\frac{2x(1 + x)}{1 + 2x} - \\ln(1 + 2x)\\right)
            + \\frac{\\ln(1 + 2x)}{2x}
            - \\frac{1 + 3x}{(1 + 2x)^2}
        \\right]

    For :math:`x < 10^{-3}`, evaluates the exact low-energy Thomson Taylor
    expansion:

    .. math::

        \\sigma_{\\rm KN}(x) = \\sigma_T \\left(
            1 - 2x + \\frac{26}{5}x^2 - \\frac{133}{10}x^3
        \\right)

    eliminating :math:`O(x^{-3})` catastrophic cancellation at soft X-ray
    energies. For :math:`x > 10^{8}`, evaluates the ultra-relativistic
    Klein-Nishina asymptotic limit
    :math:`\\frac{3}{8x}\\sigma_T (\\ln(2x) + \\frac{1}{2})` to prevent
    floating-point overflow.

    Parameters
    ----------
    energy_kev : float
        Incident photon energy :math:`E` in keV (:math:`> 0`).

    Returns
    -------
    float
        Total Klein-Nishina scattering cross-section :math:`\\sigma_{\\rm KN}`
        in :math:`\\mathrm{cm^2}`.

    Raises
    ------
    ValueError
        If ``energy_kev <= 0``, boolean, or non-finite.

    References
    ----------
    - Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
      Astrophysics*, Eqs. 7.5--7.6.
    """
    e_kev = _validate_positive(energy_kev, "energy_kev")
    x = e_kev / ELECTRON_REST_ENERGY_KEV

    if x < KN_SERIES_THRESHOLD:
        ratio = 1.0 - 2.0 * x + (26.0 / 5.0) * (x * x) - (133.0 / 10.0) * (x * x * x)
        return THOMSON_CROSS_SECTION_CM2 * ratio

    if x > KN_ULTRAREL_THRESHOLD:
        log_2x = math.log(2.0) + math.log(x)
        ratio = (3.0 / (8.0 * x)) * (log_2x + 0.5)
        return THOMSON_CROSS_SECTION_CM2 * ratio

    one_plus_2x = 1.0 + 2.0 * x
    log_1p2x = math.log1p(2.0 * x)
    term1 = ((1.0 + x) / (x * x * x)) * (2.0 * x * (1.0 + x) / one_plus_2x - log_1p2x)
    term2 = log_1p2x / (2.0 * x)
    term3 = (1.0 + 3.0 * x) / (one_plus_2x * one_plus_2x)
    ratio = 0.75 * (term1 + term2 - term3)
    return THOMSON_CROSS_SECTION_CM2 * ratio


def is_compton_thick_fe_kalpha(
    ew_fe_kalpha_ev: float,
    *,
    threshold_ev: float = DEFAULT_FE_KALPHA_CT_EW_EV,
) -> bool:
    """Return whether an Fe K-alpha equivalent width indicates Compton-thick reflection.

    Applies the canonical Matt et al. (1997) reflection-dominated diagnostic
    for neutral Fe K-alpha (:math:`6.4\\,\\mathrm{keV}`):
    :math:`W_{{\\rm Fe\\,K}\\alpha} \\ge 1000\\,\\mathrm{eV}` (1 keV).

    Parameters
    ----------
    ew_fe_kalpha_ev : float
        Measured neutral Fe K-alpha equivalent width in eV (:math:`\\ge 0`).
    threshold_ev : float, optional
        Compton-thick equivalent-width threshold in eV (:math:`> 0`).
        Default is ``1000.0`` eV.

    Returns
    -------
    bool
        ``True`` if ``ew_fe_kalpha_ev >= threshold_ev``, else ``False``.

    Raises
    ------
    ValueError
        If ``ew_fe_kalpha_ev < 0``, ``threshold_ev <= 0``, or any argument is
        boolean or non-finite.

    References
    ----------
    - Matt, G., Fabian, A. C., & Reynolds, C. S. (1997), MNRAS, 289, 175.
    - Fabian, A. C., Vasudevan, R. V., & Gandhi, P. (2008), MNRAS, 385, L43.
    """
    ew = _validate_non_negative(ew_fe_kalpha_ev, "ew_fe_kalpha_ev")
    threshold = _validate_positive(threshold_ev, "threshold_ev")
    return ew >= threshold


@dataclass(frozen=True)
class ComptonScatterResult:
    """Immutable kinematic and cross-section summary of a Compton scattering event.

    Attributes
    ----------
    energy_in_kev : float
        Incident photon energy :math:`E` in keV.
    scatter_angle_deg : float
        Photon scattering angle :math:`\\theta` in degrees (``[0, 180]``).
    energy_out_kev : float
        Scattered photon energy :math:`E'` in keV.
    energy_loss_kev : float
        Photon recoil energy loss :math:`\\Delta E = E - E'` in keV.
    fractional_energy_loss : float
        Dimensionless recoil fraction :math:`(E - E') / E`.
    wavelength_shift_angstrom : float
        Compton wavelength shift :math:`\\Delta\\lambda` in Angstroms.
    klein_nishina_sigma_cm2 : float
        Total Klein-Nishina cross-section :math:`\\sigma_{\\rm KN}(E)` in :math:`\\mathrm{cm^2}`.
    sigma_over_thomson : float
        Dimensionless ratio :math:`\\sigma_{\\rm KN}(E) / \\sigma_T`.
    """

    energy_in_kev: float
    scatter_angle_deg: float
    energy_out_kev: float
    energy_loss_kev: float
    fractional_energy_loss: float
    wavelength_shift_angstrom: float
    klein_nishina_sigma_cm2: float
    sigma_over_thomson: float

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "energy_in_kev",
            _validate_positive(self.energy_in_kev, "energy_in_kev"),
        )
        object.__setattr__(
            self,
            "scatter_angle_deg",
            _validate_scatter_angle_deg(self.scatter_angle_deg),
        )
        object.__setattr__(
            self,
            "energy_out_kev",
            _validate_positive(self.energy_out_kev, "energy_out_kev"),
        )
        object.__setattr__(
            self,
            "energy_loss_kev",
            _validate_non_negative(self.energy_loss_kev, "energy_loss_kev"),
        )
        object.__setattr__(
            self,
            "fractional_energy_loss",
            _validate_non_negative(
                self.fractional_energy_loss,
                "fractional_energy_loss",
            ),
        )
        object.__setattr__(
            self,
            "wavelength_shift_angstrom",
            _validate_non_negative(
                self.wavelength_shift_angstrom,
                "wavelength_shift_angstrom",
            ),
        )
        object.__setattr__(
            self,
            "klein_nishina_sigma_cm2",
            _validate_positive(
                self.klein_nishina_sigma_cm2,
                "klein_nishina_sigma_cm2",
            ),
        )
        object.__setattr__(
            self,
            "sigma_over_thomson",
            _validate_positive(self.sigma_over_thomson, "sigma_over_thomson"),
        )


@dataclass(frozen=True)
class AGNReflectionDiagnostic:
    """Immutable AGN X-ray obscuration and Fe K-alpha reflection diagnostic snapshot.

    Attributes
    ----------
    n_h_cm2 : float
        Equivalent hydrogen column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`.
    n_e_per_h : float
        Electron-to-hydrogen number ratio :math:`n_e / n_H`.
    thomson_tau : float
        Electron-scattering Thomson optical depth :math:`\\tau_T`.
    obscuration_class : str
        Column-density classification (one of :data:`AGN_OBSCURATION_CLASSES`).
    ew_fe_kalpha_ev : float
        Neutral Fe K-alpha equivalent width in eV.
    fe_kalpha_compton_thick : bool
        Whether ``ew_fe_kalpha_ev`` meets the Compton-thick reflection threshold.
    consistent_compton_thick : bool
        ``True`` when both the :math:`N_H` classification is ``"compton_thick"``
        and ``fe_kalpha_compton_thick`` is ``True``.
    """

    n_h_cm2: float
    n_e_per_h: float
    thomson_tau: float
    obscuration_class: str
    ew_fe_kalpha_ev: float
    fe_kalpha_compton_thick: bool
    consistent_compton_thick: bool

    def __post_init__(self) -> None:
        object.__setattr__(self, "n_h_cm2", _validate_non_negative(self.n_h_cm2, "n_h_cm2"))
        object.__setattr__(self, "n_e_per_h", _validate_positive(self.n_e_per_h, "n_e_per_h"))
        object.__setattr__(
            self,
            "thomson_tau",
            _validate_non_negative(self.thomson_tau, "thomson_tau"),
        )
        if self.obscuration_class not in AGN_OBSCURATION_CLASSES:
            raise ValueError(
                f"obscuration_class must be one of {AGN_OBSCURATION_CLASSES}, got {self.obscuration_class!r}"
            )
        object.__setattr__(
            self,
            "ew_fe_kalpha_ev",
            _validate_non_negative(self.ew_fe_kalpha_ev, "ew_fe_kalpha_ev"),
        )
        if not isinstance(self.fe_kalpha_compton_thick, bool):
            raise ValueError(
                f"fe_kalpha_compton_thick must be a bool, got {type(self.fe_kalpha_compton_thick).__name__}"
            )
        if not isinstance(self.consistent_compton_thick, bool):
            raise ValueError(
                f"consistent_compton_thick must be a bool, got {type(self.consistent_compton_thick).__name__}"
            )


def evaluate_compton_scattering(
    energy_in_kev: float,
    scatter_angle_deg: float,
) -> ComptonScatterResult:
    """Evaluate complete Compton recoil kinematics and Klein-Nishina cross-section.

    Combines :func:`compton_scattered_energy_kev`,
    :func:`compton_wavelength_shift_angstrom`, and
    :func:`klein_nishina_total_cross_section_cm2` into a validated
    :class:`ComptonScatterResult`.

    Parameters
    ----------
    energy_in_kev : float
        Incident photon energy :math:`E` in keV (:math:`> 0`).
    scatter_angle_deg : float
        Photon scattering angle :math:`\\theta` in degrees, in ``[0, 180]``.

    Returns
    -------
    ComptonScatterResult
        Validated Compton scattering kinematics and cross-section snapshot.
    """
    e_in = _validate_positive(energy_in_kev, "energy_in_kev")
    angle = _validate_scatter_angle_deg(scatter_angle_deg)
    one_minus_cos = _one_minus_cos_deg(angle)
    alpha = (e_in / ELECTRON_REST_ENERGY_KEV) * one_minus_cos
    e_out = e_in / (1.0 + alpha)
    frac_loss = alpha / (1.0 + alpha)
    e_loss = e_in * frac_loss
    delta_lambda = compton_wavelength_shift_angstrom(angle)
    sigma_kn = klein_nishina_total_cross_section_cm2(e_in)
    return ComptonScatterResult(
        energy_in_kev=e_in,
        scatter_angle_deg=angle,
        energy_out_kev=e_out,
        energy_loss_kev=e_loss,
        fractional_energy_loss=frac_loss,
        wavelength_shift_angstrom=delta_lambda,
        klein_nishina_sigma_cm2=sigma_kn,
        sigma_over_thomson=sigma_kn / THOMSON_CROSS_SECTION_CM2,
    )


def evaluate_agn_reflection(
    n_h_cm2: float,
    ew_fe_kalpha_ev: float,
    *,
    n_e_per_h: float = DEFAULT_NE_PER_H,
    fe_kalpha_threshold_ev: float = DEFAULT_FE_KALPHA_CT_EW_EV,
) -> AGNReflectionDiagnostic:
    """Evaluate a combined AGN column-density and Fe K-alpha reflection diagnostic.

    Combines :func:`thomson_optical_depth`, :func:`classify_agn_obscuration`,
    and :func:`is_compton_thick_fe_kalpha` into a single validated
    :class:`AGNReflectionDiagnostic`.

    Parameters
    ----------
    n_h_cm2 : float
        Equivalent hydrogen column density :math:`N_H` in :math:`\\mathrm{cm^{-2}}`
        (:math:`\\ge 0`).
    ew_fe_kalpha_ev : float
        Neutral Fe K-alpha equivalent width in eV (:math:`\\ge 0`).
    n_e_per_h : float, optional
        Electron-to-hydrogen number ratio :math:`n_e / n_H` (:math:`> 0`).
        Default is ``1.2``.
    fe_kalpha_threshold_ev : float, optional
        Compton-thick Fe K-alpha equivalent-width threshold in eV (:math:`> 0`).
        Default is ``1000.0``.

    Returns
    -------
    AGNReflectionDiagnostic
        Validated AGN obscuration and reflection diagnostic snapshot.
    """
    nh = _validate_non_negative(n_h_cm2, "n_h_cm2")
    ne_per_h = _validate_positive(n_e_per_h, "n_e_per_h")
    ew = _validate_non_negative(ew_fe_kalpha_ev, "ew_fe_kalpha_ev")
    tau = thomson_optical_depth(nh, n_e_per_h=ne_per_h)
    obs_class = classify_agn_obscuration(nh)
    fe_ct = is_compton_thick_fe_kalpha(ew, threshold_ev=fe_kalpha_threshold_ev)
    return AGNReflectionDiagnostic(
        n_h_cm2=nh,
        n_e_per_h=ne_per_h,
        thomson_tau=tau,
        obscuration_class=obs_class,
        ew_fe_kalpha_ev=ew,
        fe_kalpha_compton_thick=fe_ct,
        consistent_compton_thick=(obs_class == "compton_thick" and fe_ct),
    )
