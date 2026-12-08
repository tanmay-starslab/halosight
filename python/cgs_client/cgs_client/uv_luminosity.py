"""Pure-Python UV luminosity function, cosmic SFRD, IRX-beta dust attenuation, and ionizing emissivity utilities.

Zero-dependency, offline utilities for high-redshift and cosmic-noon galaxy
population modeling without requiring ``astropy`` or ``scipy``:

- AB absolute magnitude <-> monochromatic UV luminosity conversions using the
  standard 3631 Jy AB zero-point at 10 pc.
- Schechter (1976) UV luminosity function :math:`\\phi(M_{\\rm UV})` with
  adaptive 16-point Gauss-Legendre quadrature for cumulative number density
  :math:`n(< M_{\\rm lim})` and integrated UV luminosity density
  :math:`\\rho_{\\rm UV}(< M_{\\rm lim})`.
- UV-to-SFR conversion following Madau & Dickinson (2014) and Kennicutt (1998)
  for Salpeter, Chabrier, and Kroupa IMFs.
- Cosmic star-formation rate density :math:`\\psi(z)` and analytic cosmic-noon
  peak redshift (Madau & Dickinson 2014).
- IRX-:math:`\\beta` dust attenuation relation (Meurer, Heckman & Calzetti 1999)
  and SMC-like dust preset.
- Reionization-era ionizing photon emissivity :math:`\\dot{n}_{\\rm ion}` from
  :math:`\\rho_{\\rm UV}`, :math:`\\xi_{\\rm ion}`, and escape fraction
  :math:`f_{\\rm esc}` (Bouwens et al. 2015).

References
----------
- Schechter, P. (1976), ApJ, 203, 297 (analytic luminosity function).
- Kennicutt, R. C., Jr. (1998), ARA&A, 36, 189 (UV star-formation rate calibration).
- Meurer, G. R., Heckman, T. M., & Calzetti, D. (1999), ApJ, 521, 64, Eq. 11
  (IRX-:math:`\\beta` relation, :math:`A_{1600} = 4.43 + 1.99\\,\\beta`).
- Madau, P., & Dickinson, M. (2014), ARA&A, 52, 415, Eq. 15 & Section 3.1
  (cosmic SFRD :math:`\\psi(z)`, :math:`\\kappa_{\\rm FUV} = 1.15 \\times 10^{-28}`,
  and IMF conversion factors).
- Bouwens, R. J., Illingworth, G. D., Oesch, P. A., et al. (2015), ApJ, 803, 34,
  Table 6 (UV luminosity functions at :math:`z \\sim 4\\text{--}10`).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Callable

__all__ = [
    "AB_ZERO_POINT_JY",
    "BOUWENS15_Z4",
    "BOUWENS15_Z6",
    "BOUWENS15_Z8",
    "IMF_CONVERSION_FACTORS",
    "IRXBetaRelation",
    "JY_TO_ERG_S_CM2_HZ",
    "KAPPA_FUV_SALPETER",
    "L_NU_M_AB_0_ERG_S_HZ",
    "MADAU14_A",
    "MADAU14_B",
    "MADAU14_C",
    "MADAU14_D",
    "MEURER99_INTERCEPT",
    "MEURER99_IRX_BETA",
    "MEURER99_SLOPE",
    "PARSEC_CM",
    "SMC_INTERCEPT",
    "SMC_IRX_BETA",
    "SMC_SLOPE",
    "SchechterUVLF",
    "ionizing_emissivity",
    "l_nu_to_m_ab",
    "m_ab_to_l_nu",
    "madau_dickinson_sfrd",
    "meurer_irx_beta",
    "sfrd_peak_redshift",
    "smc_irx_beta",
    "uv_to_sfr",
]

#: One parsec in centimeters (IAU 2012 exact definition).
PARSEC_CM: float = 3.0856775814913673e18

#: Conversion factor from Jansky to erg s^-1 cm^-2 Hz^-1.
JY_TO_ERG_S_CM2_HZ: float = 1.0e-23

#: AB magnitude zero-point flux density [Jy] (Oke & Gunn 1983; 3631 Jy convention).
AB_ZERO_POINT_JY: float = 3631.0

#: Monochromatic luminosity at M_AB = 0 [erg s^-1 Hz^-1]: 4*pi*(10 pc)^2 * 3631 Jy.
L_NU_M_AB_0_ERG_S_HZ: float = (
    4.0 * math.pi * ((10.0 * PARSEC_CM) ** 2) * (AB_ZERO_POINT_JY * JY_TO_ERG_S_CM2_HZ)
)

#: Madau & Dickinson (2014) FUV luminosity-to-SFR factor for a Salpeter (0.1-100 Msun) IMF
#: [Msun yr^-1 / (erg s^-1 Hz^-1)].
KAPPA_FUV_SALPETER: float = 1.15e-28

#: Multiplicative IMF conversion factors relative to Salpeter (Madau & Dickinson 2014).
IMF_CONVERSION_FACTORS: dict[str, float] = {
    "salpeter": 1.0,
    "chabrier": 0.63,
    "kroupa": 0.67,
}

#: Madau & Dickinson (2014, Eq. 15) SFRD normalization [Msun yr^-1 Mpc^-3].
MADAU14_A: float = 0.015

#: Madau & Dickinson (2014, Eq. 15) low-redshift power-law exponent.
MADAU14_B: float = 2.7

#: Madau & Dickinson (2014, Eq. 15) turnover scale in (1 + z).
MADAU14_C: float = 2.9

#: Madau & Dickinson (2014, Eq. 15) high-redshift denominator exponent.
MADAU14_D: float = 5.6

#: Threshold in (1 + z) above which the exact high-z asymptote is used to avoid overflow.
_MADAU14_ASYMPTOTIC_ZP1: float = 1.0e10

#: Meurer, Heckman & Calzetti (1999, Eq. 11) IRX-beta slope dA_1600 / d(beta).
MEURER99_SLOPE: float = 1.99

#: Meurer, Heckman & Calzetti (1999, Eq. 11) IRX-beta intercept [mag].
MEURER99_INTERCEPT: float = 4.43

#: SMC-like dust attenuation IRX-beta slope dA_1600 / d(beta).
SMC_SLOPE: float = 1.1

#: SMC-like dust attenuation IRX-beta intercept [mag].
SMC_INTERCEPT: float = 2.45

#: Natural logarithm of 10.
_LN10: float = math.log(10.0)

#: Constant prefactor 0.4 * ln(10) in the AB-magnitude Schechter function.
_SCHECHTER_PREFACTOR: float = 0.4 * _LN10

#: Positive half of 16-point Gauss-Legendre nodes and weights on [-1, 1]
#: (exact for polynomials up to degree 31).
_GL16_HALF_NODES_WEIGHTS: tuple[tuple[float, float], ...] = (
    (0.9894009349916499, 0.027152459411754058),
    (0.9445750230732326, 0.062253523938647776),
    (0.8656312023878318, 0.0951585116824929),
    (0.755404408355003, 0.12462897125553395),
    (0.6178762444026438, 0.14959598881657682),
    (0.45801677765722737, 0.16915651939500256),
    (0.2816035507792589, 0.1826034150449236),
    (0.09501250983763744, 0.18945061045506847),
)


def _is_bool_like(value: object) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: object, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_non_negative_float(value: object, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _gl16_panel(func: Callable[[float], float], a: float, b: float) -> float:
    """Evaluate a 16-point Gauss-Legendre rule on the closed interval [a, b]."""
    half = 0.5 * (b - a)
    mid = 0.5 * (a + b)
    total = 0.0
    for node, weight in _GL16_HALF_NODES_WEIGHTS:
        dx = half * node
        total += weight * (func(mid - dx) + func(mid + dx))
    return half * total


def _adaptive_gl16(
    func: Callable[[float], float],
    a: float,
    b: float,
    rtol: float = 1.0e-12,
    atol: float = 0.0,
    max_depth: int = 16,
) -> float:
    """Adaptive 16-point Gauss-Legendre quadrature on [a, b]."""
    if a == b:
        return 0.0

    whole = _gl16_panel(func, a, b)

    def _recurse(left: float, right: float, whole_val: float, depth: int) -> float:
        mid = 0.5 * (left + right)
        left_val = _gl16_panel(func, left, mid)
        right_val = _gl16_panel(func, mid, right)
        combined = left_val + right_val
        err = abs(combined - whole_val)
        tol = max(atol, rtol * max(abs(combined), abs(whole_val)))
        if err <= tol or depth <= 0 or mid == left or mid == right:
            return combined
        return _recurse(left, mid, left_val, depth - 1) + _recurse(
            mid, right, right_val, depth - 1
        )

    return _recurse(a, b, whole, max_depth)


def m_ab_to_l_nu(m_ab: float) -> float:
    """Convert absolute AB magnitude to monochromatic luminosity :math:`L_\\nu`.

    Uses the standard AB zero-point at 10 pc:

    .. math::
        L_\\nu(M_{\\rm AB}) = 4\\pi (10\\,{\\rm pc})^2 \\cdot (3631\\,{\\rm Jy})
        \\cdot 10^{-0.4\\,M_{\\rm AB}}

    Parameters
    ----------
    m_ab:
        Absolute AB magnitude.

    Returns
    -------
    float
        Monochromatic luminosity :math:`L_\\nu` in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.

    Raises
    ------
    ValueError
        If ``m_ab`` is not a finite real number.
    OverflowError
        If ``m_ab`` is so bright that :math:`L_\\nu` overflows IEEE-754 float64.
    """
    m = _require_finite_float(m_ab, "m_ab")
    log10_l0 = math.log10(L_NU_M_AB_0_ERG_S_HZ)
    log10_l_nu = log10_l0 - 0.4 * m
    if log10_l_nu > 308.0:
        raise OverflowError(f"m_ab={m!r} overflows float64 monochromatic luminosity")
    if log10_l_nu < -324.0:
        return 0.0
    if -700.0 < m < 700.0:
        return L_NU_M_AB_0_ERG_S_HZ * math.pow(10.0, -0.4 * m)
    return math.pow(10.0, log10_l_nu)


def l_nu_to_m_ab(l_nu_erg_s_hz: float) -> float:
    """Convert monochromatic luminosity :math:`L_\\nu` to absolute AB magnitude.

    Exact inverse of :func:`m_ab_to_l_nu`:

    .. math::
        M_{\\rm AB} = -2.5 \\log_{10}\\!\\left(\\frac{L_\\nu}{L_\\nu(M_{\\rm AB}=0)}\\right)

    Parameters
    ----------
    l_nu_erg_s_hz:
        Monochromatic luminosity :math:`L_\\nu` in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`.
        Must be strictly positive and finite.

    Returns
    -------
    float
        Absolute AB magnitude :math:`M_{\\rm AB}`.

    Raises
    ------
    ValueError
        If ``l_nu_erg_s_hz`` is not finite or not strictly positive.
    """
    l_nu = _require_positive_float(l_nu_erg_s_hz, "l_nu_erg_s_hz")
    return -2.5 * math.log10(l_nu / L_NU_M_AB_0_ERG_S_HZ)


@dataclass(frozen=True)
class SchechterUVLF:
    """Schechter (1976) UV luminosity function in absolute AB magnitudes.

    Evaluates the comoving differential number density per unit magnitude:

    .. math::
        \\phi(M) = 0.4 \\ln(10)\\, \\phi^*\\,
        10^{0.4(\\alpha + 1)(M^* - M)}
        \\exp\\!\\left(-10^{0.4(M^* - M)}\\right)

    Parameters
    ----------
    phi_star:
        Characteristic comoving number density :math:`\\phi^*`
        in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{mag}^{-1}` (strictly positive).
    m_star:
        Characteristic knee absolute AB magnitude :math:`M^*`.
    alpha:
        Faint-end power-law slope :math:`\\alpha`.

    References
    ----------
    - Schechter, P. (1976), ApJ, 203, 297.
    - Bouwens, R. J., et al. (2015), ApJ, 803, 34, Table 6.
    """

    phi_star: float
    m_star: float
    alpha: float

    def __post_init__(self) -> None:
        phi_star = _require_positive_float(self.phi_star, "phi_star")
        m_star = _require_finite_float(self.m_star, "m_star")
        alpha = _require_finite_float(self.alpha, "alpha")
        object.__setattr__(self, "phi_star", phi_star)
        object.__setattr__(self, "m_star", m_star)
        object.__setattr__(self, "alpha", alpha)

    @property
    def l_nu_star(self) -> float:
        """Characteristic monochromatic luminosity :math:`L_\\nu^*` [erg s^-1 Hz^-1]."""
        return m_ab_to_l_nu(self.m_star)

    def _eval_weighted(self, m_ab: float, power_shift: float, prefactor: float) -> float:
        """Evaluate ``prefactor * 10^(0.4*(alpha + power_shift)*(M* - M)) * exp(-10^(0.4*(M* - M)))``."""
        delta = 0.4 * (self.m_star - m_ab)
        # Bright end: x = 10^delta grows exponentially, so exp(-x) vanishes.
        if delta > 300.0:
            return 0.0
        x = 0.0 if delta < -300.0 else math.pow(10.0, delta)
        log_val = math.log(prefactor) + (self.alpha + power_shift) * delta * _LN10 - x
        if log_val < -745.0:
            return 0.0
        if log_val > 709.0:
            raise OverflowError(
                f"Schechter evaluation overflows float64 at m_ab={m_ab!r} (M*={self.m_star!r}, alpha={self.alpha!r})"
            )
        return math.exp(log_val)

    def phi(self, m_ab: float) -> float:
        """Differential UV luminosity function :math:`\\phi(M)` [Mpc^-3 mag^-1].

        Parameters
        ----------
        m_ab:
            Absolute AB magnitude :math:`M_{\\rm UV}`.

        Returns
        -------
        float
            Comoving number density per magnitude in :math:`\\mathrm{Mpc}^{-3}\\,\\mathrm{mag}^{-1}`.
        """
        m = _require_finite_float(m_ab, "m_ab")
        return self._eval_weighted(m, 1.0, _SCHECHTER_PREFACTOR * self.phi_star)

    def _bright_lower_bound(self, m_lim: float, m_bright: float | None) -> float | None:
        """Determine the bright integration bound, or ``None`` if integral is identically zero."""
        if m_bright is not None:
            mb = _require_finite_float(m_bright, "m_bright")
            if mb > m_lim:
                raise ValueError(
                    f"m_bright ({mb!r}) must be brighter than or equal to m_lim ({m_lim!r})"
                )
            if mb == m_lim:
                return None
            return mb

        # At M = M* - 8.0, x = 10^3.2 ~= 1585 so exp(-x) == 0.0 in float64.
        m_low = self.m_star - 8.0
        if m_lim <= m_low:
            if self.phi(m_lim) == 0.0:
                return None
            m_low = m_lim - 8.0
        return m_low

    def _integrate_over_m(
        self,
        integrand: Callable[[float], float],
        m_low: float,
        m_lim: float,
    ) -> float:
        """Integrate ``integrand`` on [m_low, m_lim], splitting at bright cutoff and knee M*."""
        knots = [m_low]
        for k in (self.m_star - 8.0, self.m_star):
            if m_low < k < m_lim:
                knots.append(k)
        knots.append(m_lim)
        total = 0.0
        for left, right in zip(knots, knots[1:]):
            total += _adaptive_gl16(integrand, left, right)
        return total

    def cumulative_number_density(
        self,
        m_lim: float,
        m_bright: float | None = None,
    ) -> float:
        """Cumulative comoving number density :math:`n(< M_{\\rm lim})` [Mpc^-3].

        Computes

        .. math::
            n(< M_{\\rm lim}) = \\int_{M_{\\rm bright}}^{M_{\\rm lim}} \\phi(M)\\,dM

        using adaptive 16-point Gauss-Legendre quadrature.

        Parameters
        ----------
        m_lim:
            Faint-end integration limit in absolute AB magnitudes.
        m_bright:
            Optional bright-end cutoff magnitude (must satisfy ``m_bright <= m_lim``).
            When ``None``, integrates from :math:`-\\infty` down to ``m_lim``.

        Returns
        -------
        float
            Cumulative galaxy number density in :math:`\\mathrm{Mpc}^{-3}`.
        """
        m_faint = _require_finite_float(m_lim, "m_lim")
        m_low = self._bright_lower_bound(m_faint, m_bright)
        if m_low is None:
            return 0.0
        prefactor = _SCHECHTER_PREFACTOR * self.phi_star
        return self._integrate_over_m(
            lambda m: self._eval_weighted(m, 1.0, prefactor),
            m_low,
            m_faint,
        )

    def luminosity_density(
        self,
        m_lim: float,
        m_bright: float | None = None,
    ) -> float:
        """Integrated UV luminosity density :math:`\\rho_{\\rm UV}(< M_{\\rm lim})` [erg s^-1 Hz^-1 Mpc^-3].

        Computes

        .. math::
            \\rho_{\\rm UV}(< M_{\\rm lim}) = \\int_{M_{\\rm bright}}^{M_{\\rm lim}}
            L_\\nu(M)\\,\\phi(M)\\,dM

        using adaptive 16-point Gauss-Legendre quadrature and the 3631 Jy AB zero-point.

        Parameters
        ----------
        m_lim:
            Faint-end integration limit in absolute AB magnitudes.
        m_bright:
            Optional bright-end cutoff magnitude (must satisfy ``m_bright <= m_lim``).
            When ``None``, integrates from :math:`-\\infty` down to ``m_lim``.

        Returns
        -------
        float
            Integrated monochromatic UV luminosity density in
            :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,Mpc^{-3}}`.
        """
        m_faint = _require_finite_float(m_lim, "m_lim")
        m_low = self._bright_lower_bound(m_faint, m_bright)
        if m_low is None:
            return 0.0
        prefactor = _SCHECHTER_PREFACTOR * self.phi_star * self.l_nu_star
        return self._integrate_over_m(
            lambda m: self._eval_weighted(m, 2.0, prefactor),
            m_low,
            m_faint,
        )


#: Bouwens et al. (2015, ApJ, 803, 34, Table 6) UV luminosity function at z ~ 4.
BOUWENS15_Z4: SchechterUVLF = SchechterUVLF(phi_star=1.97e-3, m_star=-20.88, alpha=-1.64)

#: Bouwens et al. (2015, ApJ, 803, 34, Table 6) UV luminosity function at z ~ 6.
BOUWENS15_Z6: SchechterUVLF = SchechterUVLF(phi_star=0.50e-3, m_star=-20.94, alpha=-1.87)

#: Bouwens et al. (2015, ApJ, 803, 34, Table 6) UV luminosity function at z ~ 8.
BOUWENS15_Z8: SchechterUVLF = SchechterUVLF(phi_star=0.21e-3, m_star=-20.63, alpha=-2.02)


def uv_to_sfr(l_nu_1500_erg_s_hz: float, imf: str = "salpeter") -> float:
    """Convert 1500 A monochromatic UV luminosity to star-formation rate [Msun yr^-1].

    Uses the Madau & Dickinson (2014, Section 3.1) FUV calibration
    :math:`\\kappa_{\\rm FUV} = 1.15 \\times 10^{-28}\\,M_\\odot\\,\\mathrm{yr}^{-1} /
    (\\mathrm{erg\\,s^{-1}\\,Hz^{-1}})` for a Salpeter (0.1--100 :math:`M_\\odot`) IMF,
    scaled by standard IMF conversion factors:

    - ``"salpeter"``: ``1.00``
    - ``"chabrier"``: ``0.63``
    - ``"kroupa"``: ``0.67``

    Also applies linearly to UV luminosity density :math:`\\rho_{\\rm UV}`
    [:math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,Mpc^{-3}}`] to obtain cosmic SFRD
    [:math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}`].

    Parameters
    ----------
    l_nu_1500_erg_s_hz:
        Monochromatic 1500 A UV luminosity in :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}`
        (strictly positive, finite).
    imf:
        Initial mass function name: ``"salpeter"``, ``"chabrier"``, or ``"kroupa"``
        (case-insensitive).

    Returns
    -------
    float
        Star-formation rate in :math:`M_\\odot\\,\\mathrm{yr}^{-1}`.

    Raises
    ------
    ValueError
        If ``l_nu_1500_erg_s_hz`` is not finite/positive or ``imf`` is unsupported.
    """
    l_nu = _require_positive_float(l_nu_1500_erg_s_hz, "l_nu_1500_erg_s_hz")
    if not isinstance(imf, str):
        raise ValueError(f"imf must be a string, got {type(imf).__name__}")
    key = imf.strip().lower()
    if key not in IMF_CONVERSION_FACTORS:
        valid = ", ".join(sorted(IMF_CONVERSION_FACTORS))
        raise ValueError(f"imf must be one of ({valid}), got {imf!r}")
    return KAPPA_FUV_SALPETER * IMF_CONVERSION_FACTORS[key] * l_nu


def madau_dickinson_sfrd(z: float) -> float:
    """Madau & Dickinson (2014, Eq. 15) cosmic star-formation rate density :math:`\\psi(z)`.

    Evaluates

    .. math::
        \\psi(z) = 0.015\\,\\frac{(1 + z)^{2.7}}{1 + [(1 + z) / 2.9]^{5.6}}
        \\quad [M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}]

    for a Salpeter IMF. Uses the exact high-redshift asymptote
    :math:`0.015 \\cdot 2.9^{5.6} (1 + z)^{-2.9}` for :math:`1 + z \\ge 10^{10}`
    to prevent IEEE-754 float64 overflow.

    Parameters
    ----------
    z:
        Cosmological redshift (:math:`z \\ge 0`, finite).

    Returns
    -------
    float
        Cosmic SFRD in :math:`M_\\odot\\,\\mathrm{yr}^{-1}\\,\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If ``z`` is not finite or is negative.
    """
    redshift = _require_non_negative_float(z, "z")
    zp1 = 1.0 + redshift
    if zp1 >= _MADAU14_ASYMPTOTIC_ZP1:
        return (
            MADAU14_A
            * math.pow(MADAU14_C, MADAU14_D)
            * math.pow(zp1, MADAU14_B - MADAU14_D)
        )
    num = MADAU14_A * math.pow(zp1, MADAU14_B)
    denom = 1.0 + math.pow(zp1 / MADAU14_C, MADAU14_D)
    return num / denom


def sfrd_peak_redshift() -> float:
    """Analytic cosmic-noon peak redshift of the Madau & Dickinson (2014) SFRD.

    Solves :math:`d\\psi/dz = 0` for :func:`madau_dickinson_sfrd`:

    .. math::
        z_{\\rm peak} = 2.9 \\left(\\frac{2.7}{5.6 - 2.7}\\right)^{1 / 5.6} - 1
        \\approx 1.8632

    Returns
    -------
    float
        Redshift :math:`z_{\\rm peak}` where :func:`madau_dickinson_sfrd` attains its maximum.
    """
    return MADAU14_C * math.pow(MADAU14_B / (MADAU14_D - MADAU14_B), 1.0 / MADAU14_D) - 1.0


@dataclass(frozen=True)
class IRXBetaRelation:
    """Linear UV-slope to FUV dust-attenuation relation (:math:`A_{1600}` and IRX).

    Models dust attenuation at 1600 A from the UV continuum slope :math:`\\beta`
    (:math:`f_\\lambda \\propto \\lambda^\\beta`):

    .. math::
        A_{1600} = \\max(0,\\; \\mathrm{slope} \\cdot \\beta + \\mathrm{intercept}), \\qquad
        \\mathrm{IRX} = 10^{0.4\\,A_{1600}} - 1

    Parameters
    ----------
    slope:
        Linear slope :math:`dA_{1600}/d\\beta` (strictly positive).
    intercept:
        Zero-point intercept at :math:`\\beta = 0` [mag].
    name:
        Optional human-readable label for the dust law preset.
    """

    slope: float
    intercept: float
    name: str = ""

    def __post_init__(self) -> None:
        slope = _require_positive_float(self.slope, "slope")
        intercept = _require_finite_float(self.intercept, "intercept")
        if not isinstance(self.name, str):
            raise ValueError(f"name must be a string, got {type(self.name).__name__}")
        object.__setattr__(self, "slope", slope)
        object.__setattr__(self, "intercept", intercept)

    def evaluate(self, beta: float, bolometric_correction: float = 1.0) -> tuple[float, float]:
        """Evaluate ``(A_1600, IRX)`` at UV continuum slope ``beta``."""
        return meurer_irx_beta(
            beta,
            slope=self.slope,
            intercept=self.intercept,
            bolometric_correction=bolometric_correction,
        )


#: Canonical Meurer, Heckman & Calzetti (1999, Eq. 11) starburst IRX-beta relation.
MEURER99_IRX_BETA: IRXBetaRelation = IRXBetaRelation(
    slope=MEURER99_SLOPE,
    intercept=MEURER99_INTERCEPT,
    name="Meurer+99",
)

#: SMC-like dust attenuation IRX-beta preset (steeper UV extinction curve, lower IRX at fixed beta).
SMC_IRX_BETA: IRXBetaRelation = IRXBetaRelation(
    slope=SMC_SLOPE,
    intercept=SMC_INTERCEPT,
    name="SMC",
)


def meurer_irx_beta(
    beta: float,
    slope: float = MEURER99_SLOPE,
    intercept: float = MEURER99_INTERCEPT,
    bolometric_correction: float = 1.0,
) -> tuple[float, float]:
    """Meurer et al. (1999) IRX-:math:`\\beta` dust attenuation relation.

    Computes the FUV dust attenuation :math:`A_{1600}` [mag] and infrared excess
    :math:`\\mathrm{IRX}`:

    .. math::
        A_{1600} = \\max(0,\\; \\mathrm{slope} \\cdot \\beta + \\mathrm{intercept}), \\qquad
        \\mathrm{IRX} = B \\left(10^{0.4\\,A_{1600}} - 1\\right)

    With the default ``bolometric_correction=1.0``, this returns the standard
    UV absorbed-to-observed ratio :math:`10^{0.4 A_{1600}} - 1`. To convert to
    total-IR-to-FUV luminosity ratio :math:`L_{\\rm IR} / L_{\\rm UV}` for a
    specific stellar SED and dust-emission band, pass an explicit bolometric
    correction :math:`B` (e.g., :math:`B \\approx 1.19` in Meurer et al. 1999;
    see also Koprowski et al. 2018, Section 4.1.3).

    Defaults to Meurer, Heckman & Calzetti (1999, ApJ, 521, 64, Eq. 11):
    ``slope=1.99``, ``intercept=4.43``. For SMC-like dust, use :func:`smc_irx_beta`
    or :data:`SMC_IRX_BETA` (``slope=1.1``, ``intercept=2.45``).

    Parameters
    ----------
    beta:
        UV continuum spectral slope :math:`\\beta` (:math:`f_\\lambda \\propto \\lambda^\\beta`).
    slope:
        Slope :math:`dA_{1600}/d\\beta` (strictly positive; default ``1.99``).
    intercept:
        Intercept at :math:`\\beta = 0` [mag] (default ``4.43``).
    bolometric_correction:
        Multiplicative bolometric correction factor :math:`B > 0` converting the
        monochromatic UV absorbed-to-observed ratio to :math:`L_{\\rm IR}/L_{\\rm UV}`
        (default ``1.0``).

    Returns
    -------
    tuple[float, float]
        ``(a_1600_mag, irx)`` where ``a_1600_mag >= 0.0`` and ``irx >= 0.0``.

    Raises
    ------
    ValueError
        If inputs are non-finite, ``slope <= 0``, or ``bolometric_correction <= 0``.
    OverflowError
        If :math:`B \\cdot 10^{0.4 A_{1600}}` overflows float64.
    """
    b = _require_finite_float(beta, "beta")
    m = _require_positive_float(slope, "slope")
    c = _require_finite_float(intercept, "intercept")
    bc = _require_positive_float(bolometric_correction, "bolometric_correction")

    raw_a = m * b + c
    if raw_a <= 0.0:
        return (0.0, 0.0)

    exponent = 0.4 * raw_a
    if exponent > 308.0 or exponent + math.log10(bc) > 308.0:
        raise OverflowError(
            f"A_1600={raw_a!r} mag with bolometric_correction={bc!r} overflows float64 IRX"
        )
    # Use expm1 for accuracy when A_1600 is very small.
    irx = bc * math.expm1(exponent * _LN10)
    return (raw_a, irx)


def smc_irx_beta(beta: float, bolometric_correction: float = 1.0) -> tuple[float, float]:
    """SMC-like IRX-:math:`\\beta` dust attenuation preset (``slope=1.1, intercept=2.45``).

    Parameters
    ----------
    beta:
        UV continuum spectral slope :math:`\\beta`.
    bolometric_correction:
        Multiplicative bolometric correction factor :math:`B > 0` (default ``1.0``).

    Returns
    -------
    tuple[float, float]
        ``(a_1600_mag, irx)`` for the SMC-like dust relation.
    """
    return meurer_irx_beta(
        beta,
        slope=SMC_SLOPE,
        intercept=SMC_INTERCEPT,
        bolometric_correction=bolometric_correction,
    )


def ionizing_emissivity(
    rho_uv_erg_s_hz_mpc3: float,
    log10_xi_ion: float = 25.2,
    f_esc: float = 0.1,
) -> float:
    """Comoving ionizing photon emissivity :math:`\\dot{n}_{\\rm ion}` [s^-1 Mpc^-3].

    Evaluates

    .. math::
        \\dot{n}_{\\rm ion} = f_{\\rm esc}\\, \\xi_{\\rm ion}\\, \\rho_{\\rm UV}

    where :math:`\\xi_{\\rm ion} = 10^{\\log_{10} \\xi_{\\rm ion}}`
    [:math:`\\mathrm{Hz\\,erg}^{-1}`] is the Lyman-continuum photon production
    efficiency (canonical value :math:`\\log_{10}(\\xi_{\\rm ion} / [\\mathrm{Hz\\,erg}^{-1}])
    \\approx 25.2`; Robertson et al. 2013; Bouwens et al. 2015).

    Parameters
    ----------
    rho_uv_erg_s_hz_mpc3:
        Integrated UV luminosity density :math:`\\rho_{\\rm UV}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}\\,Mpc^{-3}}` (strictly positive, finite).
    log10_xi_ion:
        Base-10 logarithm of ionizing photon production efficiency
        :math:`\\log_{10}(\\xi_{\\rm ion} / [\\mathrm{Hz\\,erg}^{-1}])` (default ``25.2``).
    f_esc:
        Lyman-continuum escape fraction in ``[0.0, 1.0]`` (default ``0.1``).

    Returns
    -------
    float
        Ionizing photon emissivity :math:`\\dot{n}_{\\rm ion}` in :math:`\\mathrm{s}^{-1}\\,\\mathrm{Mpc}^{-3}`.

    Raises
    ------
    ValueError
        If ``rho_uv_erg_s_hz_mpc3 <= 0``, ``f_esc`` is outside ``[0, 1]``, or any input is non-finite.
    OverflowError
        If the product overflows IEEE-754 float64.
    """
    rho_uv = _require_positive_float(rho_uv_erg_s_hz_mpc3, "rho_uv_erg_s_hz_mpc3")
    log_xi = _require_finite_float(log10_xi_ion, "log10_xi_ion")
    escape = _require_finite_float(f_esc, "f_esc")
    if escape < 0.0 or escape > 1.0:
        raise ValueError(f"f_esc must be in [0.0, 1.0], got {f_esc!r}")
    if escape == 0.0:
        return 0.0

    log10_total = math.log10(escape) + log_xi + math.log10(rho_uv)
    if log10_total > 308.0:
        raise OverflowError(
            f"ionizing_emissivity overflows float64 (log10(n_dot_ion)={log10_total:.2f})"
        )
    if log10_total < -324.0:
        return 0.0
    if -300.0 < log_xi < 300.0:
        return escape * math.pow(10.0, log_xi) * rho_uv
    return math.pow(10.0, log10_total)
