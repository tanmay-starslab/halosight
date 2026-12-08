"""Pure-Python nebular continuum emission physics (two-photon, free-free, bound-free & Balmer jump).

Zero-dependency, offline utilities for modeling ionized hydrogen nebular
continuum emission in H II regions, star-forming galaxies, and high-redshift
nebular-dominated systems without requiring ``astropy`` or ``scipy``:

- Hydrogen :math:`2^2S \\to 1^2S` two-photon decay spectral transition
  probability :math:`A(y)` (Nussbaumer & Schmutz 1984, Eq. 3) and continuous
  emission coefficient :math:`\\gamma_\\nu^{(2\\gamma)}` with collisional
  de-excitation suppression :math:`(1 + n_e / n_{\\rm crit,2s})^{-1}`.
- Thermal hydrogen free-free (bremsstrahlung) continuous emission coefficient
  :math:`\\gamma_\\nu^{\\rm ff}` (Osterbrock & Ferland 2006; Rybicki & Lightman
  1979).
- Hydrogen free-bound (recombination) continuous emission coefficient
  :math:`\\gamma_\\nu^{\\rm fb}` across principal quantum levels :math:`n`
  with exact Rydberg ionization edges :math:`\\lambda_n = n^2 / R_{\\rm H}`.
- Nebular Balmer jump flux-density ratio :math:`F_\\nu(3646^-) / F_\\nu(3646^+)`
  and AB magnitude step :math:`\\Delta m_{\\rm AB}` (negative for a nebular
  Balmer jump, positive for a stellar Balmer break).
- Rest-frame :math:`\\mathrm{H}\\beta` emission-line equivalent width
  :math:`W_0(\\mathrm{H}\\beta) = L(\\mathrm{H}\\beta) / L_\\lambda(4861\\,\\text{\\AA})`.

References
----------
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Wiley, Chapter 5 (thermal bremsstrahlung emissivity).
- Nussbaumer, H., & Schmutz, W. (1984), A&A, 138, 495, Eq. 3 (analytic
  hydrogen two-photon decay probability :math:`A(y)`).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous
  Nebulae and Active Galactic Nuclei*, 2nd ed., University Science Books,
  Chapter 4.3 & Tables 4.7, 4.10 (free-free, free-bound, and two-photon
  continuous emission coefficients).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic
  Medium*, Princeton University Press, Chapters 10 & 14 (hydrogen
  recombination continua and two-photon decay).
- Byler, N., Dalcanton, J. J., Conroy, C., & Johnson, B. D. (2017), ApJ,
  840, 44 (nebular continuum and emission-line modeling in FSPS).
- Katz, H., Cameron, A. J., Saxena, A., et al. (2024), MNRAS, 535, 1650
  (two-photon dominated nebular continua and Balmer jumps in high-redshift
  JWST galaxies).
"""

from __future__ import annotations

from dataclasses import dataclass
import math

__all__ = [
    "ALPHA_2S_EFF_10K_CM3_S",
    "A_2S_1S_S_INV",
    "C_LIGHT_CM_S",
    "FREE_FREE_PREFACTOR_CGS",
    "H_PLANCK_ERG_S",
    "K_BOLTZMANN_ERG_K",
    "LYMAN_ALPHA_ANGSTROM",
    "N_CRIT_2S_DEFAULT_CM3",
    "NS84_ALPHA",
    "NS84_BETA",
    "NS84_C_S_INV",
    "NS84_GAMMA",
    "RYDBERG_H_CM_INV",
    "RYDBERG_INF_CM_INV",
    "NebularContinuumModel",
    "NebularContinuumPoint",
    "balmer_jump_mag",
    "balmer_jump_ratio",
    "hbeta_continuum_ew_angstrom",
    "hydrogen_bound_free_gamma_nu",
    "hydrogen_free_free_gamma_nu",
    "hydrogen_series_limit_angstrom",
    "two_photon_continuum_gamma_nu",
    "two_photon_spectrum_a_y",
]

#: Speed of light in vacuum [cm s^-1] (SI exact).
C_LIGHT_CM_S: float = 2.99792458e10

#: Planck constant [erg s] (SI 2019 exact).
H_PLANCK_ERG_S: float = 6.62607015e-27

#: Boltzmann constant [erg K^-1] (SI 2019 exact).
K_BOLTZMANN_ERG_K: float = 1.380649e-16

#: Rydberg constant for infinite nuclear mass [cm^-1] (CODATA 2018).
RYDBERG_INF_CM_INV: float = 109737.31568160

#: Reduced-mass Rydberg constant for atomic hydrogen [cm^-1].
RYDBERG_H_CM_INV: float = 109677.5834

#: Hydrogen Lyman-alpha vacuum wavelength [Angstrom].
LYMAN_ALPHA_ANGSTROM: float = 1215.67

#: Hydrogen 2s -> 1s total two-photon decay rate A_{2s->1s} [s^-1]
#: (Nussbaumer & Schmutz 1984; Osterbrock & Ferland 2006).
A_2S_1S_S_INV: float = 8.2249

#: Nussbaumer & Schmutz (1984, Eq. 3) normalization constant C [s^-1].
NS84_C_S_INV: float = 202.0

#: Nussbaumer & Schmutz (1984, Eq. 3) coefficient alpha.
NS84_ALPHA: float = 0.88

#: Nussbaumer & Schmutz (1984, Eq. 3) exponent beta.
NS84_BETA: float = 1.53

#: Nussbaumer & Schmutz (1984, Eq. 3) exponent gamma.
NS84_GAMMA: float = 0.8

#: Default critical electron density for collisional de-excitation of H 2^2S [cm^-3]
#: at T ~ 10^4 K (Osterbrock & Ferland 2006, Section 4.3).
N_CRIT_2S_DEFAULT_CM3: float = 1.55e4

#: Case B effective recombination coefficient to H 2^2S at T = 10^4 K [cm^3 s^-1]
#: (Osterbrock & Ferland 2006, Section 4.3).
ALPHA_2S_EFF_10K_CM3_S: float = 8.38e-14

#: Thermal free-free emissivity prefactor [erg cm^3 s^-1 Hz^-1 K^{1/2}] for Z = 1
#: (Rybicki & Lightman 1979, Eq. 5.14b; Osterbrock & Ferland 2006).
FREE_FREE_PREFACTOR_CGS: float = 6.8e-38

#: Centimeters per Angstrom.
_CM_PER_ANGSTROM: float = 1.0e-8

#: Angstroms per centimeter.
_ANGSTROM_PER_CM: float = 1.0e8

#: Hydrogen ionization energy h * c * R_H [erg].
_HYDROGEN_CHI_ERG: float = H_PLANCK_ERG_S * C_LIGHT_CM_S * RYDBERG_H_CM_INV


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


def _require_positive_int(value: object, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be a positive integer, got {type(value).__name__}")
    if value < 1:
        raise ValueError(f"{name} must be >= 1, got {value!r}")
    return value


def two_photon_spectrum_a_y(y: float) -> float:
    r"""Hydrogen :math:`2s \to 1s` two-photon decay transition probability :math:`A(y)`.

    Evaluates the analytic fit of Nussbaumer & Schmutz (1984, A&A 138, 495,
    Eq. 3):

    .. math::

        A(y) = C \left[ y(1-y)\left(1 - (4 y (1-y))^\gamma\right)
               + \alpha (y(1-y))^\beta (4 y (1-y))^\gamma \right]

    with :math:`C = 202.0\,\mathrm{s}^{-1}`, :math:`\alpha = 0.88`,
    :math:`\beta = 1.53`, and :math:`\gamma = 0.8`.

    The distribution is symmetric about :math:`y = 0.5`, vanishes as
    :math:`y \to 0` and :math:`y \to 1`, and satisfies
    :math:`\frac{1}{2} \int_0^1 A(y)\,dy \approx A_{2s \to 1s} \approx 8.225\,\mathrm{s}^{-1}`
    (the factor of :math:`1/2` accounts for two photons emitted per decay).

    Parameters
    ----------
    y : float
        Dimensionless photon frequency fraction :math:`y = \nu / \nu_{{\rm Ly}\alpha}`
        in the open interval :math:`(0, 1)`.

    Returns
    -------
    float
        Two-photon transition probability density :math:`A(y)` in :math:`\mathrm{s}^{-1}`.

    Raises
    ------
    ValueError
        If ``y`` is not a finite real number strictly between 0 and 1.
    """
    y_val = _require_finite_float(y, "y")
    if not (0.0 < y_val < 1.0):
        raise ValueError(f"y must satisfy 0 < y < 1, got {y!r}")

    u = y_val * (1.0 - y_val)
    four_u_gamma = math.pow(4.0 * u, NS84_GAMMA)
    return NS84_C_S_INV * (
        u * (1.0 - four_u_gamma) + NS84_ALPHA * math.pow(u, NS84_BETA) * four_u_gamma
    )


def two_photon_continuum_gamma_nu(
    wavelength_angstrom: float,
    *,
    n_e_cm3: float = 100.0,
    n_crit_2s_cm3: float = N_CRIT_2S_DEFAULT_CM3,
    alpha_2s_eff_cm3_s: float = ALPHA_2S_EFF_10K_CM3_S,
) -> float:
    r"""Hydrogen two-photon continuous emission coefficient :math:`\gamma_\nu^{(2\gamma)}`.

    Computes the continuous emission coefficient (defined such that the volume
    emissivity is :math:`4\pi j_\nu^{(2\gamma)} = n_p n_e \gamma_\nu^{(2\gamma)}`)
    following Osterbrock & Ferland (2006, Chapter 4.3) and Draine (2011):

    .. math::

        \gamma_\nu^{(2\gamma)} = \alpha_{\rm eff}(2^2S) \,
        \frac{h \nu}{\nu_{{\rm Ly}\alpha}} \,
        \frac{A(y)}{A_{2s \to 1s}} \,
        \frac{1}{1 + n_e / n_{\rm crit,2s}}

    where :math:`y = \nu / \nu_{{\rm Ly}\alpha} = \lambda_{{\rm Ly}\alpha} / \lambda`.
    For :math:`\lambda \le \lambda_{{\rm Ly}\alpha} = 1215.67\,\text{\AA}`,
    two-photon emission is energetically forbidden and ``0.0`` is returned.

    Parameters
    ----------
    wavelength_angstrom : float
        Rest-frame wavelength in Angstroms (:math:`> 0`).
    n_e_cm3 : float, optional
        Electron number density in :math:`\mathrm{cm}^{-3}` (:math:`\ge 0`),
        default ``100.0``.
    n_crit_2s_cm3 : float, optional
        Critical density for collisional :math:`2^2S \to 2^2P` de-excitation
        in :math:`\mathrm{cm}^{-3}` (:math:`> 0`), default ``1.55e4``.
    alpha_2s_eff_cm3_s : float, optional
        Effective recombination coefficient into H :math:`2^2S` in
        :math:`\mathrm{cm}^3\,\mathrm{s}^{-1}` (:math:`> 0`), default
        ``8.38e-14`` (Case B at :math:`T = 10^4\,\mathrm{K}`).

    Returns
    -------
    float
        Two-photon emission coefficient :math:`\gamma_\nu^{(2\gamma)}` in
        :math:`\mathrm{erg\,cm^3\,s^{-1}\,Hz^{-1}}`.
    """
    lam = _require_positive_float(wavelength_angstrom, "wavelength_angstrom")
    n_e = _require_non_negative_float(n_e_cm3, "n_e_cm3")
    n_crit = _require_positive_float(n_crit_2s_cm3, "n_crit_2s_cm3")
    alpha_2s = _require_positive_float(alpha_2s_eff_cm3_s, "alpha_2s_eff_cm3_s")

    if lam <= LYMAN_ALPHA_ANGSTROM:
        return 0.0

    y = LYMAN_ALPHA_ANGSTROM / lam
    a_y = two_photon_spectrum_a_y(y)
    suppression = 1.0 / (1.0 + n_e / n_crit)
    return alpha_2s * (H_PLANCK_ERG_S * y) * (a_y / A_2S_1S_S_INV) * suppression


def hydrogen_free_free_gamma_nu(
    wavelength_angstrom: float,
    temp_k: float,
    *,
    gaunt_ff: float = 1.2,
) -> float:
    r"""Hydrogen thermal free-free continuous emission coefficient :math:`\gamma_\nu^{\rm ff}`.

    Evaluates the :math:`Z = 1` thermal bremsstrahlung continuous emission
    coefficient (Osterbrock & Ferland 2006; Rybicki & Lightman 1979, Eq. 5.14b):

    .. math::

        \gamma_\nu^{\rm ff} = 6.8 \times 10^{-38} \, T^{-1/2} \,
        \exp\!\left(-\frac{h\nu}{k_B T}\right) \, \bar{g}_{\rm ff}

    in units of :math:`\mathrm{erg\,cm^3\,s^{-1}\,Hz^{-1}}`, where
    :math:`4\pi j_\nu^{\rm ff} = n_e n_p \gamma_\nu^{\rm ff}`.

    Parameters
    ----------
    wavelength_angstrom : float
        Rest-frame wavelength in Angstroms (:math:`> 0`).
    temp_k : float
        Electron kinetic temperature in Kelvin (:math:`> 0`).
    gaunt_ff : float, optional
        Velocity-averaged free-free Gaunt factor :math:`\bar{g}_{\rm ff}`
        (:math:`> 0`), default ``1.2``.

    Returns
    -------
    float
        Free-free emission coefficient :math:`\gamma_\nu^{\rm ff}` in
        :math:`\mathrm{erg\,cm^3\,s^{-1}\,Hz^{-1}}`.
    """
    lam = _require_positive_float(wavelength_angstrom, "wavelength_angstrom")
    temp = _require_positive_float(temp_k, "temp_k")
    g_ff = _require_positive_float(gaunt_ff, "gaunt_ff")

    nu_hz = C_LIGHT_CM_S / (lam * _CM_PER_ANGSTROM)
    x = (H_PLANCK_ERG_S * nu_hz) / (K_BOLTZMANN_ERG_K * temp)
    return FREE_FREE_PREFACTOR_CGS * (1.0 / math.sqrt(temp)) * math.exp(-x) * g_ff


def hydrogen_series_limit_angstrom(
    n_level: int,
    *,
    rydberg_cm_inv: float = RYDBERG_H_CM_INV,
) -> float:
    r"""Hydrogen Rydberg series ionization edge wavelength :math:`\lambda_n`.

    Computes the vacuum series-limit wavelength for principal quantum number
    :math:`n \ge 1`:

    .. math::

        \lambda_n = \frac{n^2}{R_{\rm H}} \times 10^8\,\text{\AA}

    yielding the Lyman (:math:`n=1 \approx 911.8\,\text{\AA}`), Balmer
    (:math:`n=2 \approx 3647.1\,\text{\AA}` vacuum / :math:`3646\,\text{\AA}` air),
    and Paschen (:math:`n=3 \approx 8205.9\,\text{\AA}` vacuum / :math:`8204\,\text{\AA}` air)
    edges.

    Parameters
    ----------
    n_level : int
        Lower principal quantum number (:math:`n \ge 1`, non-boolean integer).
    rydberg_cm_inv : float, optional
        Rydberg constant in :math:`\mathrm{cm}^{-1}` (:math:`> 0`), defaulting
        to the hydrogen reduced-mass value ``RYDBERG_H_CM_INV``
        (``109677.5834 cm^-1``). Pass ``RYDBERG_INF_CM_INV`` for the
        infinite-nuclear-mass limit.

    Returns
    -------
    float
        Series-limit wavelength in Angstroms.
    """
    n = _require_positive_int(n_level, "n_level")
    r_val = _require_positive_float(rydberg_cm_inv, "rydberg_cm_inv")
    return ((n * n) / r_val) * _ANGSTROM_PER_CM


def hydrogen_bound_free_gamma_nu(
    wavelength_angstrom: float,
    temp_k: float,
    *,
    n_max: int = 20,
    gaunt_bf: float = 1.0,
) -> float:
    r"""Hydrogen free-bound (recombination) continuous emission coefficient :math:`\gamma_\nu^{\rm fb}`.

    Sums Kramers-approximation recombination continuum contributions from all
    principal quantum levels :math:`n = 1, \ldots, n_{\max}` whose ionization
    threshold satisfies :math:`\lambda \le \lambda_n` (Osterbrock & Ferland
    2006, Chapter 4.3; Draine 2011, Eq. 14.12):

    .. math::

        \gamma_\nu^{\rm fb} = \sum_{\substack{n=1 \\ \lambda \le \lambda_n}}^{n_{\max}}
        6.8 \times 10^{-38} \, T^{-1/2} \,
        \frac{2 \chi_{\rm H}}{k_B T} \, \frac{g_{\rm bf}}{n^3} \,
        \exp\!\left(-\frac{h(\nu - \nu_n)}{k_B T}\right)

    where :math:`\chi_{\rm H} = h c R_{\rm H}` is the hydrogen ionization
    energy and :math:`\nu_n = c R_{\rm H} / n^2`.

    Parameters
    ----------
    wavelength_angstrom : float
        Rest-frame wavelength in Angstroms (:math:`> 0`).
    temp_k : float
        Electron kinetic temperature in Kelvin (:math:`> 0`).
    n_max : int, optional
        Maximum principal quantum number included in the sum (:math:`\ge 1`),
        default ``20``.
    gaunt_bf : float, optional
        Bound-free Gaunt factor :math:`g_{\rm bf}` (:math:`> 0`), default ``1.0``.

    Returns
    -------
    float
        Bound-free emission coefficient :math:`\gamma_\nu^{\rm fb}` in
        :math:`\mathrm{erg\,cm^3\,s^{-1}\,Hz^{-1}}`.
    """
    lam = _require_positive_float(wavelength_angstrom, "wavelength_angstrom")
    temp = _require_positive_float(temp_k, "temp_k")
    max_n = _require_positive_int(n_max, "n_max")
    g_bf = _require_positive_float(gaunt_bf, "gaunt_bf")

    nu_hz = C_LIGHT_CM_S / (lam * _CM_PER_ANGSTROM)
    k_t = K_BOLTZMANN_ERG_K * temp
    h_nu_over_kt = (H_PLANCK_ERG_S * nu_hz) / k_t
    chi_over_kt = _HYDROGEN_CHI_ERG / k_t

    prefactor = FREE_FREE_PREFACTOR_CGS * (1.0 / math.sqrt(temp)) * (2.0 * chi_over_kt) * g_bf
    total = 0.0
    for n in range(1, max_n + 1):
        lam_n = hydrogen_series_limit_angstrom(n)
        if lam <= lam_n:
            delta_x = h_nu_over_kt - (chi_over_kt / (n * n))
            if delta_x < 0.0:
                delta_x = 0.0
            total += (1.0 / (n * n * n)) * math.exp(-delta_x)
    return prefactor * total


def balmer_jump_ratio(f_nu_blue_3646: float, f_nu_red_3646: float) -> float:
    r"""Nebular Balmer jump flux-density ratio :math:`F_\nu(3646^-) / F_\nu(3646^+)`.

    Parameters
    ----------
    f_nu_blue_3646 : float
        Continuum flux density immediately blueward of the Balmer edge
        (:math:`\lambda = 3646^-\,\text{\AA}`), in any positive linear
        :math:`F_\nu` units.
    f_nu_red_3646 : float
        Continuum flux density immediately redward of the Balmer edge
        (:math:`\lambda = 3646^+\,\text{\AA}`), in the same linear
        :math:`F_\nu` units.

    Returns
    -------
    float
        Dimensionless ratio :math:`F_\nu(3646^-) / F_\nu(3646^+)`. Values
        :math:`> 1` indicate a nebular Balmer jump (excess bound-free emission
        blueward of :math:`3646\,\text{\AA}`); values :math:`< 1` indicate a
        stellar Balmer break.
    """
    f_blue = _require_positive_float(f_nu_blue_3646, "f_nu_blue_3646")
    f_red = _require_positive_float(f_nu_red_3646, "f_nu_red_3646")
    return f_blue / f_red


def balmer_jump_mag(f_nu_blue_3646: float, f_nu_red_3646: float) -> float:
    r"""Balmer jump AB magnitude step :math:`m_{\rm AB}(3646^-) - m_{\rm AB}(3646^+)`.

    Defined as:

    .. math::

        \Delta m_{\rm AB} = -2.5 \log_{10}\!\left(\frac{F_\nu(3646^-)}{F_\nu(3646^+)}\right)

    Nebular bound-free continuum emission produces :math:`F_\nu^- > F_\nu^+`
    and hence a **negative** :math:`\Delta m_{\rm AB}` (brighter blueward of
    the edge; e.g., Katz et al. 2024; Byler et al. 2017), whereas an evolved
    stellar Balmer break produces :math:`F_\nu^- < F_\nu^+` and a **positive**
    :math:`\Delta m_{\rm AB}`.

    Parameters
    ----------
    f_nu_blue_3646 : float
        Continuum flux density immediately blueward of :math:`3646\,\text{\AA}`
        (:math:`> 0`).
    f_nu_red_3646 : float
        Continuum flux density immediately redward of :math:`3646\,\text{\AA}`
        (:math:`> 0`).

    Returns
    -------
    float
        AB magnitude step :math:`\Delta m_{\rm AB}` in magnitudes.
    """
    ratio = balmer_jump_ratio(f_nu_blue_3646, f_nu_red_3646)
    return -2.5 * math.log10(ratio)


def hbeta_continuum_ew_angstrom(
    l_hbeta_erg_s: float,
    l_lambda_cont_erg_s_a: float,
) -> float:
    r"""Rest-frame :math:`\mathrm{H}\beta` emission-line equivalent width :math:`W_0(\mathrm{H}\beta)`.

    Evaluates:

    .. math::

        W_0(\mathrm{H}\beta) = \frac{L(\mathrm{H}\beta)}{L_\lambda(4861\,\text{\AA})}

    in Angstroms.

    Parameters
    ----------
    l_hbeta_erg_s : float
        Integrated :math:`\mathrm{H}\beta` line luminosity in
        :math:`\mathrm{erg\,s}^{-1}` (:math:`> 0`).
    l_lambda_cont_erg_s_a : float
        Monochromatic continuum luminosity density at :math:`4861\,\text{\AA}`
        in :math:`\mathrm{erg\,s}^{-1}\,\text{\AA}^{-1}` (:math:`> 0`).

    Returns
    -------
    float
        Rest-frame equivalent width :math:`W_0(\mathrm{H}\beta)` in Angstroms.
    """
    l_hb = _require_positive_float(l_hbeta_erg_s, "l_hbeta_erg_s")
    l_cont = _require_positive_float(l_lambda_cont_erg_s_a, "l_lambda_cont_erg_s_a")
    return l_hb / l_cont


@dataclass(frozen=True)
class NebularContinuumPoint:
    """Decomposed hydrogen nebular continuum emission coefficients at one wavelength.

    All emission coefficients are in :math:`\\mathrm{erg\\,cm^3\\,s^{-1}\\,Hz^{-1}}`.
    """

    wavelength_angstrom: float
    gamma_two_photon: float
    gamma_free_free: float
    gamma_bound_free: float

    def __post_init__(self) -> None:
        _require_positive_float(self.wavelength_angstrom, "wavelength_angstrom")
        _require_non_negative_float(self.gamma_two_photon, "gamma_two_photon")
        _require_non_negative_float(self.gamma_free_free, "gamma_free_free")
        _require_non_negative_float(self.gamma_bound_free, "gamma_bound_free")

    @property
    def gamma_total(self) -> float:
        """Total hydrogen nebular continuum emission coefficient :math:`\\gamma_\\nu`."""
        return self.gamma_two_photon + self.gamma_free_free + self.gamma_bound_free


@dataclass(frozen=True)
class NebularContinuumModel:
    """Parameterized hydrogen nebular continuum model (two-photon + free-free + bound-free).

    Parameters
    ----------
    temp_k : float, optional
        Electron kinetic temperature in Kelvin (:math:`> 0`), default ``1.0e4``.
    n_e_cm3 : float, optional
        Electron number density in :math:`\\mathrm{cm}^{-3}` (:math:`\\ge 0`),
        default ``100.0``.
    n_crit_2s_cm3 : float, optional
        Critical density for H :math:`2^2S` collisional de-excitation in
        :math:`\\mathrm{cm}^{-3}` (:math:`> 0`), default ``1.55e4``.
    alpha_2s_eff_cm3_s : float, optional
        Effective recombination coefficient to H :math:`2^2S` in
        :math:`\\mathrm{cm}^3\\,\\mathrm{s}^{-1}` (:math:`> 0`), default ``8.38e-14``.
    gaunt_ff : float, optional
        Velocity-averaged free-free Gaunt factor (:math:`> 0`), default ``1.2``.
    gaunt_bf : float, optional
        Bound-free Gaunt factor (:math:`> 0`), default ``1.0``.
    n_max : int, optional
        Maximum principal quantum level included in bound-free sum (:math:`\\ge 1`),
        default ``20``.
    """

    temp_k: float = 1.0e4
    n_e_cm3: float = 100.0
    n_crit_2s_cm3: float = N_CRIT_2S_DEFAULT_CM3
    alpha_2s_eff_cm3_s: float = ALPHA_2S_EFF_10K_CM3_S
    gaunt_ff: float = 1.2
    gaunt_bf: float = 1.0
    n_max: int = 20

    def __post_init__(self) -> None:
        _require_positive_float(self.temp_k, "temp_k")
        _require_non_negative_float(self.n_e_cm3, "n_e_cm3")
        _require_positive_float(self.n_crit_2s_cm3, "n_crit_2s_cm3")
        _require_positive_float(self.alpha_2s_eff_cm3_s, "alpha_2s_eff_cm3_s")
        _require_positive_float(self.gaunt_ff, "gaunt_ff")
        _require_positive_float(self.gaunt_bf, "gaunt_bf")
        _require_positive_int(self.n_max, "n_max")

    def evaluate(self, wavelength_angstrom: float) -> NebularContinuumPoint:
        """Evaluate all continuum components at ``wavelength_angstrom``."""
        lam = _require_positive_float(wavelength_angstrom, "wavelength_angstrom")
        return NebularContinuumPoint(
            wavelength_angstrom=lam,
            gamma_two_photon=two_photon_continuum_gamma_nu(
                lam,
                n_e_cm3=self.n_e_cm3,
                n_crit_2s_cm3=self.n_crit_2s_cm3,
                alpha_2s_eff_cm3_s=self.alpha_2s_eff_cm3_s,
            ),
            gamma_free_free=hydrogen_free_free_gamma_nu(
                lam,
                self.temp_k,
                gaunt_ff=self.gaunt_ff,
            ),
            gamma_bound_free=hydrogen_bound_free_gamma_nu(
                lam,
                self.temp_k,
                n_max=self.n_max,
                gaunt_bf=self.gaunt_bf,
            ),
        )

    def balmer_jump_ratio(self, *, delta_angstrom: float = 1.0) -> float:
        """Compute the pure-nebular Balmer jump ratio across the :math:`n = 2` edge."""
        delta = _require_positive_float(delta_angstrom, "delta_angstrom")
        edge = hydrogen_series_limit_angstrom(2)
        if delta >= edge:
            raise ValueError(
                f"delta_angstrom must be smaller than the Balmer edge ({edge:.2f} A), "
                f"got {delta_angstrom!r}"
            )
        blue = self.evaluate(edge - delta).gamma_total
        red = self.evaluate(edge + delta).gamma_total
        return balmer_jump_ratio(blue, red)

    def balmer_jump_mag(self, *, delta_angstrom: float = 1.0) -> float:
        """Compute the pure-nebular Balmer jump AB magnitude step across the :math:`n = 2` edge."""
        delta = _require_positive_float(delta_angstrom, "delta_angstrom")
        edge = hydrogen_series_limit_angstrom(2)
        if delta >= edge:
            raise ValueError(
                f"delta_angstrom must be smaller than the Balmer edge ({edge:.2f} A), "
                f"got {delta_angstrom!r}"
            )
        blue = self.evaluate(edge - delta).gamma_total
        red = self.evaluate(edge + delta).gamma_total
        return balmer_jump_mag(blue, red)
