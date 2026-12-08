"""Pure-Python relativistic AGN jets, Doppler beaming, superluminal motion & BZ power.

Zero-dependency, offline utilities for relativistic extragalactic jet kinematics,
Doppler beaming, apparent superluminal motion, jet-to-counterjet flux ratios, and
Blandford-Znajek electromagnetic jet extraction:

- Bulk Lorentz factor :math:`\\Gamma(\\beta)` and dimensionless velocity
  :math:`\\beta(\\Gamma)` in cancellation-safe form for ultra-relativistic flows.
- Relativistic Doppler beaming factor :math:`\\delta(\\beta, \\theta)` using the
  half-angle identity :math:`1 - \\beta\\cos\\theta = (1 - \\beta) + 2\\beta\\sin^2(\\theta/2)`
  to eliminate catastrophic cancellation as :math:`\\beta \\to 1, \\theta \\to 0`.
- Apparent transverse superluminal speed :math:`\\beta_{\\mathrm{app}}(\\beta, \\theta)`
  and minimum required Lorentz factor :math:`\\Gamma_{\\min} = \\sqrt{1 + \\beta_{\\mathrm{app}}^2}`
  (Rees 1966).
- Jet-to-counterjet flux density ratio :math:`R_{\\mathrm{jc}}` and single-jet
  beamed flux amplification :math:`\\delta^{p - \\alpha}` for continuous jets
  (:math:`p = 2`) and discrete plasmon components (:math:`p = 3`) under the
  radio spectral convention :math:`S_\\nu \\propto \\nu^\\alpha`
  (Blandford & Königl 1979; Urry & Padovani 1995).
- Blandford-Znajek electromagnetic jet power :math:`P_{\\mathrm{BZ}}` extracted
  from a spinning Kerr black hole horizon threaded by magnetic flux
  (Blandford & Znajek 1977; Tchekhovskoy et al. 2010).

All physical constants follow IAU 2015 Resolution B3 and CODATA 2018 / SI 2019
CGS (Gaussian) conventions.

References
----------
- Rees, M. J. (1966), Nature, 211, 468 (appearance of relativistically expanding
  radio sources; apparent superluminal motion).
- Blandford, R. D., & Znajek, R. L. (1977), MNRAS, 179, 433 (electromagnetic
  extraction of energy from Kerr black holes).
- Blandford, R. D., & Königl, A. (1979), ApJ, 232, 34 (relativistic jets as
  compact radio sources; continuous vs. discrete Doppler beaming).
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Ch. 4 (relativistic Doppler factor and Lorentz invariant
  :math:`I_\\nu / \\nu^3`).
- Urry, C. M., & Padovani, P. (1995), PASP, 107, 803 (unified schemes for
  radio-loud active galactic nuclei; Doppler beaming and jet-to-counterjet ratios).
- Tchekhovskoy, A., Narayan, R., & McKinney, J. C. (2010), ApJ, 711, 50
  (black hole spin and the radio loud/quiet dichotomy of active galactic nuclei;
  numerical calibration of :math:`\\kappa_{\\mathrm{BZ}}`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math

__all__ = [
    "C_CM_S",
    "DEFAULT_KAPPA_BZ",
    "DEFAULT_SPECTRAL_INDEX_ALPHA",
    "GM_SUN_CGS",
    "R_G_SUN_CM",
    "BlandfordZnajekSummary",
    "RelativisticJetKinematics",
    "apparent_superluminal_beta",
    "beamed_flux_boost",
    "beta_from_lorentz_factor",
    "blandford_znajek_power_erg_s",
    "doppler_factor",
    "jet_counterjet_flux_ratio",
    "lorentz_factor_from_beta",
    "min_lorentz_for_beta_app",
    "summarize_blandford_znajek",
    "summarize_jet_kinematics",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Nominal solar mass parameter (GM)_sun [cm^3 s^-2] (IAU 2015 Resolution B3 exact).
GM_SUN_CGS: float = 1.327_124_4e26

#: Solar gravitational radius r_g = G M_sun / c^2 [cm].
R_G_SUN_CM: float = GM_SUN_CGS / (C_CM_S * C_CM_S)

#: Canonical optically thin synchrotron spectral index alpha (S_nu ~ nu^alpha).
DEFAULT_SPECTRAL_INDEX_ALPHA: float = -0.7

#: Default Blandford-Znajek geometric factor kappa_BZ (Tchekhovskoy et al. 2010).
DEFAULT_KAPPA_BZ: float = 0.05


def _require_finite_float(value: object, name: str) -> float:
    """Validate that ``value`` is a finite real number (rejecting booleans)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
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


def _validate_beta(beta: float) -> float:
    b = _require_finite_float(beta, "beta")
    if b < 0.0 or b >= 1.0:
        raise ValueError(f"beta must satisfy 0.0 <= beta < 1.0, got {beta!r}")
    return b


def _validate_gamma(gamma: float) -> float:
    g = _require_finite_float(gamma, "gamma")
    if g < 1.0:
        raise ValueError(f"gamma must be >= 1.0, got {gamma!r}")
    return g


def _validate_viewing_angle_deg(viewing_angle_deg: float) -> float:
    theta = _require_finite_float(viewing_angle_deg, "viewing_angle_deg")
    if theta < 0.0 or theta > 180.0:
        raise ValueError(
            f"viewing_angle_deg must be within [0.0, 180.0] degrees, got {viewing_angle_deg!r}"
        )
    return theta


def _validate_spin_a(spin_a: float) -> float:
    a = _require_finite_float(spin_a, "spin_a")
    if a < -1.0 or a > 1.0:
        raise ValueError(f"spin_a must satisfy -1.0 <= spin_a <= 1.0, got {spin_a!r}")
    return a


def _validate_bool(value: object, name: str) -> bool:
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a bool, got {type(value).__name__}")
    return value


def _one_minus_beta_cos(beta: float, viewing_angle_deg: float) -> float:
    """Compute ``1 - beta * cos(theta)`` without catastrophic cancellation.

    Uses the exact half-angle identity:

    .. math::

        1 - \\beta \\cos\\theta = (1 - \\beta) + 2 \\beta \\sin^2(\\theta / 2)

    Both terms are non-negative for :math:`0 \\le \\beta < 1` and
    :math:`0^\\circ \\le \\theta \\le 180^\\circ`, avoiding loss of precision as
    :math:`\\beta \\to 1` and :math:`\\theta \\to 0`. At :math:`\\theta = 90^\\circ`,
    returns ``1.0`` identically so perpendicular symmetry holds exactly.
    """
    if viewing_angle_deg == 90.0:
        return 1.0
    half_rad = math.radians(0.5 * viewing_angle_deg)
    sin_half = math.sin(half_rad)
    return (1.0 - beta) + 2.0 * beta * (sin_half * sin_half)


@dataclass(frozen=True)
class RelativisticJetKinematics:
    """Frozen summary of relativistic AGN jet kinematics and Doppler beaming.

    Attributes
    ----------
    beta:
        Intrinsic dimensionless jet velocity :math:`\\beta = v/c \\in [0, 1)`.
    gamma:
        Bulk Lorentz factor :math:`\\Gamma = (1 - \\beta^2)^{-1/2}`.
    viewing_angle_deg:
        Angle :math:`\\theta` between the jet velocity vector and the observer's
        line of sight [deg], in :math:`[0, 180]`.
    doppler_factor:
        Relativistic Doppler beaming factor :math:`\\delta = [\\Gamma(1 - \\beta\\cos\\theta)]^{-1}`.
    apparent_beta:
        Apparent transverse velocity on the sky :math:`\\beta_{\\mathrm{app}} = v_{\\mathrm{app}} / c`.
    min_gamma_for_apparent_beta:
        Minimum bulk Lorentz factor :math:`\\Gamma_{\\min} = \\sqrt{1 + \\beta_{\\mathrm{app}}^2}`
        needed to produce ``apparent_beta``.
    jet_counterjet_ratio:
        Observed flux ratio :math:`R_{\\mathrm{jc}}` between approaching jet and
        receding counterjet.
    flux_boost:
        Single-jet monochromatic flux amplification factor :math:`\\delta^{p - \\alpha}`.
    spectral_index_alpha:
        Radio/continuum spectral index :math:`\\alpha` (:math:`S_\\nu \\propto \\nu^\\alpha`).
    continuous_jet:
        ``True`` for a steady continuous jet (:math:`p = 2`), ``False`` for a
        discrete moving component (:math:`p = 3`).
    """

    beta: float
    gamma: float
    viewing_angle_deg: float
    doppler_factor: float
    apparent_beta: float
    min_gamma_for_apparent_beta: float
    jet_counterjet_ratio: float
    flux_boost: float
    spectral_index_alpha: float
    continuous_jet: bool


@dataclass(frozen=True)
class BlandfordZnajekSummary:
    """Frozen summary of Blandford-Znajek electromagnetic jet extraction.

    Attributes
    ----------
    m_bh_msun:
        Black hole mass :math:`M_{\\mathrm{BH}}` [:math:`M_\\odot`].
    spin_a:
        Dimensionless Kerr spin parameter :math:`a_* = c J / (G M_{\\mathrm{BH}}^2) \\in [-1, 1]`.
    b_horizon_gauss:
        Poloidal magnetic field strength threading the event horizon :math:`B_H` [G].
    kappa_bz:
        Dimensionless magnetic-field geometry factor :math:`\\kappa_{\\mathrm{BZ}}`.
    gravitational_radius_cm:
        Gravitational radius :math:`r_g = G M_{\\mathrm{BH}} / c^2` [cm].
    horizon_radius_cm:
        Kerr outer event horizon radius :math:`r_H = r_g (1 + \\sqrt{1 - a_*^2})` [cm].
    horizon_angular_velocity_rad_s:
        Horizon angular velocity :math:`\\Omega_H = a_* c / (2 r_H)` [rad s^-1].
    horizon_magnetic_flux_maxwell:
        Magnetic flux threading the horizon :math:`\\Phi_H = 4\\pi r_H^2 B_H` [Mx = G cm^2].
    jet_power_erg_s:
        Blandford-Znajek electromagnetic jet luminosity :math:`P_{\\mathrm{BZ}}` [erg s^-1].
    """

    m_bh_msun: float
    spin_a: float
    b_horizon_gauss: float
    kappa_bz: float
    gravitational_radius_cm: float
    horizon_radius_cm: float
    horizon_angular_velocity_rad_s: float
    horizon_magnetic_flux_maxwell: float
    jet_power_erg_s: float


def lorentz_factor_from_beta(beta: float) -> float:
    """Compute bulk Lorentz factor :math:`\\Gamma` from dimensionless speed :math:`\\beta = v/c`.

    Uses the cancellation-safe factorization:

    .. math::

        \\Gamma = \\frac{1}{\\sqrt{(1 - \\beta)(1 + \\beta)}}

    Parameters
    ----------
    beta:
        Dimensionless bulk velocity :math:`\\beta = v/c`, satisfying
        :math:`0 \\le \\beta < 1`.

    Returns
    -------
    float
        Bulk Lorentz factor :math:`\\Gamma \\ge 1`.

    Raises
    ------
    ValueError
        If ``beta`` is not a finite real number (or is a boolean) or lies
        outside :math:`[0, 1)`.

    References
    ----------
    Rybicki & Lightman (1979), Ch. 4.
    """
    b = _validate_beta(beta)
    return 1.0 / math.sqrt((1.0 - b) * (1.0 + b))


def beta_from_lorentz_factor(gamma: float) -> float:
    """Compute dimensionless speed :math:`\\beta = v/c` from bulk Lorentz factor :math:`\\Gamma`.

    Uses the cancellation-safe form:

    .. math::

        \\beta = \\frac{\\sqrt{(\\Gamma - 1)(\\Gamma + 1)}}{\\Gamma}

    which preserves full precision as :math:`\\Gamma \\to 1^+`.

    Parameters
    ----------
    gamma:
        Bulk Lorentz factor :math:`\\Gamma \\ge 1`.

    Returns
    -------
    float
        Dimensionless bulk velocity :math:`\\beta \\in [0, 1)`.

    Raises
    ------
    ValueError
        If ``gamma`` is not a finite real number (or is a boolean) or is
        strictly less than ``1.0``.

    References
    ----------
    Rybicki & Lightman (1979), Ch. 4.
    """
    g = _validate_gamma(gamma)
    if g > 1.0e150:
        return 1.0
    return math.sqrt((g - 1.0) * (g + 1.0)) / g


def doppler_factor(beta: float, viewing_angle_deg: float) -> float:
    """Compute the relativistic Doppler beaming factor :math:`\\delta(\\beta, \\theta)`.

    Evaluates:

    .. math::

        \\delta = \\frac{1}{\\Gamma (1 - \\beta \\cos\\theta)}

    using :math:`1 - \\beta\\cos\\theta = (1 - \\beta) + 2\\beta\\sin^2(\\theta/2)`
    to avoid catastrophic cancellation for ultra-relativistic jets viewed near
    the line of sight (:math:`\\beta \\to 1, \\theta \\to 0`).

    Parameters
    ----------
    beta:
        Intrinsic dimensionless jet velocity :math:`\\beta = v/c \\in [0, 1)`.
    viewing_angle_deg:
        Angle :math:`\\theta` between the jet axis and the observer's line of
        sight [deg], in :math:`[0, 180]`.

    Returns
    -------
    float
        Relativistic Doppler factor :math:`\\delta > 0`.

    Raises
    ------
    ValueError
        If ``beta`` is outside :math:`[0, 1)` or ``viewing_angle_deg`` is
        outside :math:`[0, 180]`.

    References
    ----------
    Rybicki & Lightman (1979), Ch. 4; Urry & Padovani (1995), PASP, 107, 803.
    """
    b = _validate_beta(beta)
    theta = _validate_viewing_angle_deg(viewing_angle_deg)
    gamma = lorentz_factor_from_beta(b)
    return 1.0 / (gamma * _one_minus_beta_cos(b, theta))


def apparent_superluminal_beta(beta: float, viewing_angle_deg: float) -> float:
    """Compute apparent transverse superluminal velocity :math:`\\beta_{\\mathrm{app}}`.

    Evaluates Rees (1966):

    .. math::

        \\beta_{\\mathrm{app}} = \\frac{\\beta \\sin\\theta}{1 - \\beta \\cos\\theta}

    which reaches a maximum value :math:`\\beta_{\\mathrm{app,max}} = \\beta\\Gamma =
    \\sqrt{\\Gamma^2 - 1}` at the critical viewing angle
    :math:`\\cos\\theta = \\beta` (:math:`\\sin\\theta = 1/\\Gamma`).

    Parameters
    ----------
    beta:
        Intrinsic dimensionless jet velocity :math:`\\beta = v/c \\in [0, 1)`.
    viewing_angle_deg:
        Angle :math:`\\theta` between the jet axis and the line of sight [deg],
        in :math:`[0, 180]`.

    Returns
    -------
    float
        Apparent transverse velocity :math:`\\beta_{\\mathrm{app}} \\ge 0` in
        units of :math:`c`.

    Raises
    ------
    ValueError
        If ``beta`` is outside :math:`[0, 1)` or ``viewing_angle_deg`` is
        outside :math:`[0, 180]`.

    References
    ----------
    Rees (1966), Nature, 211, 468; Urry & Padovani (1995), PASP, 107, 803.
    """
    b = _validate_beta(beta)
    theta = _validate_viewing_angle_deg(viewing_angle_deg)
    if theta == 0.0 or theta == 180.0:
        return 0.0
    return (b * math.sin(math.radians(theta))) / _one_minus_beta_cos(b, theta)


def min_lorentz_for_beta_app(beta_app: float) -> float:
    """Compute the minimum bulk Lorentz factor :math:`\\Gamma_{\\min}` for observed :math:`\\beta_{\\mathrm{app}}`.

    Since :math:`\\beta_{\\mathrm{app,max}} = \\sqrt{\\Gamma^2 - 1}`, observing a
    component with apparent speed :math:`\\beta_{\\mathrm{app}}` requires a
    bulk Lorentz factor of at least:

    .. math::

        \\Gamma_{\\min} = \\sqrt{1 + \\beta_{\\mathrm{app}}^2}

    Parameters
    ----------
    beta_app:
        Observed apparent transverse speed :math:`\\beta_{\\mathrm{app}} \\ge 0`
        in units of :math:`c`.

    Returns
    -------
    float
        Minimum bulk Lorentz factor :math:`\\Gamma_{\\min} \\ge 1`.

    Raises
    ------
    ValueError
        If ``beta_app`` is negative or not a finite real number.

    References
    ----------
    Rees (1966), Nature, 211, 468; Urry & Padovani (1995), PASP, 107, 803.
    """
    b_app = _validate_non_negative(beta_app, "beta_app")
    return math.hypot(1.0, b_app)


def jet_counterjet_flux_ratio(
    beta: float,
    viewing_angle_deg: float,
    *,
    spectral_index_alpha: float = DEFAULT_SPECTRAL_INDEX_ALPHA,
    continuous_jet: bool = True,
) -> float:
    """Compute the observed jet-to-counterjet monochromatic flux density ratio :math:`R_{\\mathrm{jc}}`.

    For an intrinsically symmetric twin relativistic jet with spectral index
    :math:`\\alpha` (:math:`S_\\nu \\propto \\nu^\\alpha`):

    .. math::

        R_{\\mathrm{jc}} = \\left(\\frac{\\delta_{\\mathrm{jet}}}{\\delta_{\\mathrm{cj}}}\\right)^{p - \\alpha}
                         = \\left(\\frac{1 + \\beta \\cos\\theta}{1 - \\beta \\cos\\theta}\\right)^{p - \\alpha}

    where :math:`p = 2` for a steady continuous jet (Blandford & Königl 1979)
    and :math:`p = 3` for a discrete moving plasmon component.

    Parameters
    ----------
    beta:
        Intrinsic dimensionless jet velocity :math:`\\beta = v/c \\in [0, 1)`.
    viewing_angle_deg:
        Viewing angle :math:`\\theta` of the approaching jet [deg], in
        :math:`[0, 180]`.
    spectral_index_alpha:
        Continuum spectral index :math:`\\alpha` under :math:`S_\\nu \\propto \\nu^\\alpha`
        (default ``-0.7`` for optically thin synchrotron emission).
    continuous_jet:
        If ``True`` (default), use :math:`p = 2` (continuous steady jet); if
        ``False``, use :math:`p = 3` (discrete emitting blob).

    Returns
    -------
    float
        Jet-to-counterjet flux ratio :math:`R_{\\mathrm{jc}} > 0`. Equals
        ``1.0`` at :math:`\\theta = 90^\\circ` and satisfies
        :math:`R_{\\mathrm{jc}}(\\theta) \\cdot R_{\\mathrm{jc}}(180^\\circ - \\theta) = 1`.

    Raises
    ------
    ValueError
        If any input fails finite/range/type validation.

    References
    ----------
    Blandford & Königl (1979), ApJ, 232, 34; Urry & Padovani (1995), PASP, 107, 803.
    """
    b = _validate_beta(beta)
    theta = _validate_viewing_angle_deg(viewing_angle_deg)
    alpha = _require_finite_float(spectral_index_alpha, "spectral_index_alpha")
    is_continuous = _validate_bool(continuous_jet, "continuous_jet")
    p = 2.0 if is_continuous else 3.0
    numerator = _one_minus_beta_cos(b, 180.0 - theta)
    denominator = _one_minus_beta_cos(b, theta)
    return math.pow(numerator / denominator, p - alpha)


def beamed_flux_boost(
    doppler_delta: float,
    *,
    spectral_index_alpha: float = DEFAULT_SPECTRAL_INDEX_ALPHA,
    continuous_jet: bool = True,
) -> float:
    """Compute relativistic monochromatic flux amplification :math:`\\delta^{p - \\alpha}`.

    Under the convention :math:`S_\\nu \\propto \\nu^\\alpha`, the observed
    monochromatic flux density is boosted relative to the co-moving frame by:

    .. math::

        \\frac{S_{\\nu,\\mathrm{obs}}}{S_{\\nu,\\mathrm{int}}} = \\delta^{p - \\alpha}

    with :math:`p = 2` for a continuous steady jet and :math:`p = 3` for a
    discrete moving sphere/component.

    Parameters
    ----------
    doppler_delta:
        Relativistic Doppler factor :math:`\\delta > 0`.
    spectral_index_alpha:
        Continuum spectral index :math:`\\alpha` (:math:`S_\\nu \\propto \\nu^\\alpha`,
        default ``-0.7``).
    continuous_jet:
        If ``True`` (default), use :math:`p = 2`; if ``False``, use :math:`p = 3`.

    Returns
    -------
    float
        Monochromatic flux boost factor :math:`\\delta^{p - \\alpha} > 0`.

    Raises
    ------
    ValueError
        If ``doppler_delta`` is not strictly positive or other inputs are invalid.

    References
    ----------
    Blandford & Königl (1979), ApJ, 232, 34; Rybicki & Lightman (1979), Ch. 4;
    Urry & Padovani (1995), PASP, 107, 803.
    """
    delta = _validate_positive(doppler_delta, "doppler_delta")
    alpha = _require_finite_float(spectral_index_alpha, "spectral_index_alpha")
    is_continuous = _validate_bool(continuous_jet, "continuous_jet")
    p = 2.0 if is_continuous else 3.0
    return math.pow(delta, p - alpha)


def blandford_znajek_power_erg_s(
    m_bh_msun: float,
    spin_a: float,
    b_horizon_gauss: float,
    *,
    kappa_bz: float = DEFAULT_KAPPA_BZ,
) -> float:
    """Compute Blandford-Znajek electromagnetic jet power :math:`P_{\\mathrm{BZ}}` [erg s^-1].

    Evaluates the Blandford & Znajek (1977) / Tchekhovskoy et al. (2010)
    electromagnetic power extracted from a spinning Kerr black hole:

    .. math::

        P_{\\mathrm{BZ}} = \\frac{\\kappa_{\\mathrm{BZ}}}{4\\pi c} \\Omega_H^2 \\Phi_H^2

    where:

    - :math:`r_g = G M_{\\mathrm{BH}} / c^2` is the gravitational radius,
    - :math:`r_H = r_g \\left(1 + \\sqrt{1 - a_*^2}\\right)` is the outer Kerr
      event horizon radius,
    - :math:`\\Omega_H = a_* c / (2 r_H)` is the horizon angular velocity, and
    - :math:`\\Phi_H = 4\\pi r_H^2 B_H` is the magnetic flux threading the horizon.

    Parameters
    ----------
    m_bh_msun:
        Black hole mass :math:`M_{\\mathrm{BH}} > 0` in solar masses [:math:`M_\\odot`].
    spin_a:
        Dimensionless Kerr spin parameter :math:`a_* \\in [-1, 1]`.
    b_horizon_gauss:
        Horizon magnetic field strength :math:`B_H > 0` [G].
    kappa_bz:
        Dimensionless geometric factor :math:`\\kappa_{\\mathrm{BZ}} > 0`
        (default ``0.05``; :math:`\\approx 0.053` for split monopole,
        :math:`\\approx 0.044` for parabolic field geometry).

    Returns
    -------
    float
        Electromagnetic jet power :math:`P_{\\mathrm{BZ}} \\ge 0` [erg s^-1].
        Vanishes identically for a Schwarzschild black hole (:math:`a_* = 0`)
        and scales as :math:`M_{\\mathrm{BH}}^2 B_H^2`.

    Raises
    ------
    ValueError
        If ``m_bh_msun``, ``b_horizon_gauss``, or ``kappa_bz`` is not strictly
        positive, or if ``spin_a`` lies outside :math:`[-1, 1]`.

    References
    ----------
    Blandford & Znajek (1977), MNRAS, 179, 433;
    Tchekhovskoy, Narayan & McKinney (2010), ApJ, 711, 50.
    """
    summary = summarize_blandford_znajek(
        m_bh_msun,
        spin_a,
        b_horizon_gauss,
        kappa_bz=kappa_bz,
    )
    return summary.jet_power_erg_s


def summarize_jet_kinematics(
    beta: float,
    viewing_angle_deg: float,
    *,
    spectral_index_alpha: float = DEFAULT_SPECTRAL_INDEX_ALPHA,
    continuous_jet: bool = True,
) -> RelativisticJetKinematics:
    """Compute a complete frozen :class:`RelativisticJetKinematics` bundle.

    Parameters
    ----------
    beta:
        Intrinsic dimensionless jet velocity :math:`\\beta = v/c \\in [0, 1)`.
    viewing_angle_deg:
        Viewing angle :math:`\\theta \\in [0, 180]` [deg].
    spectral_index_alpha:
        Continuum spectral index :math:`\\alpha` (:math:`S_\\nu \\propto \\nu^\\alpha`,
        default ``-0.7``).
    continuous_jet:
        If ``True`` (default), continuous steady jet (:math:`p = 2`); if
        ``False``, discrete component (:math:`p = 3`).

    Returns
    -------
    RelativisticJetKinematics
        Frozen dataclass containing Lorentz factor, Doppler factor, apparent
        superluminal speed, minimum Lorentz factor, jet-to-counterjet ratio,
        and single-jet flux boost.
    """
    b = _validate_beta(beta)
    theta = _validate_viewing_angle_deg(viewing_angle_deg)
    alpha = _require_finite_float(spectral_index_alpha, "spectral_index_alpha")
    is_continuous = _validate_bool(continuous_jet, "continuous_jet")

    gamma = lorentz_factor_from_beta(b)
    delta = doppler_factor(b, theta)
    b_app = apparent_superluminal_beta(b, theta)
    gamma_min = min_lorentz_for_beta_app(b_app)
    r_jc = jet_counterjet_flux_ratio(
        b,
        theta,
        spectral_index_alpha=alpha,
        continuous_jet=is_continuous,
    )
    boost = beamed_flux_boost(
        delta,
        spectral_index_alpha=alpha,
        continuous_jet=is_continuous,
    )
    return RelativisticJetKinematics(
        beta=b,
        gamma=gamma,
        viewing_angle_deg=theta,
        doppler_factor=delta,
        apparent_beta=b_app,
        min_gamma_for_apparent_beta=gamma_min,
        jet_counterjet_ratio=r_jc,
        flux_boost=boost,
        spectral_index_alpha=alpha,
        continuous_jet=is_continuous,
    )


def summarize_blandford_znajek(
    m_bh_msun: float,
    spin_a: float,
    b_horizon_gauss: float,
    *,
    kappa_bz: float = DEFAULT_KAPPA_BZ,
) -> BlandfordZnajekSummary:
    """Compute a complete frozen :class:`BlandfordZnajekSummary` bundle.

    Parameters
    ----------
    m_bh_msun:
        Black hole mass :math:`M_{\\mathrm{BH}} > 0` [:math:`M_\\odot`].
    spin_a:
        Dimensionless Kerr spin parameter :math:`a_* \\in [-1, 1]`.
    b_horizon_gauss:
        Horizon magnetic field strength :math:`B_H > 0` [G].
    kappa_bz:
        Dimensionless geometric factor :math:`\\kappa_{\\mathrm{BZ}} > 0`
        (default ``0.05``).

    Returns
    -------
    BlandfordZnajekSummary
        Frozen dataclass containing horizon radius, angular velocity, magnetic
        flux, and Blandford-Znajek electromagnetic power.
    """
    m_bh = _validate_positive(m_bh_msun, "m_bh_msun")
    a = _validate_spin_a(spin_a)
    b_h = _validate_positive(b_horizon_gauss, "b_horizon_gauss")
    kappa = _validate_positive(kappa_bz, "kappa_bz")

    r_g = m_bh * R_G_SUN_CM
    abs_a = abs(a)
    r_h = r_g * (1.0 + math.sqrt((1.0 - abs_a) * (1.0 + abs_a)))
    omega_h = (a * C_CM_S) / (2.0 * r_h)
    phi_h = 4.0 * math.pi * (r_h * r_h) * b_h
    omega_phi = omega_h * phi_h
    p_bz = (kappa / (4.0 * math.pi * C_CM_S)) * (omega_phi * omega_phi)

    return BlandfordZnajekSummary(
        m_bh_msun=m_bh,
        spin_a=a,
        b_horizon_gauss=b_h,
        kappa_bz=kappa,
        gravitational_radius_cm=r_g,
        horizon_radius_cm=r_h,
        horizon_angular_velocity_rad_s=omega_h,
        horizon_magnetic_flux_maxwell=phi_h,
        jet_power_erg_s=p_bz,
    )
