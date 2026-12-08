"""Pure-Python fundamental radiative transfer, opacity, and thermal bremsstrahlung physics.

Zero-dependency, offline utilities for constant-source formal radiative transfer,
Thomson electron-scattering and Rosseland-mean Kramers free-free opacities,
Sobolev and uniform-sphere photon escape probabilities, optically thick photon
diffusion timescales, and monochromatic/bolometric thermal bremsstrahlung
emission in CGS units without requiring ``astropy`` or ``scipy``.

All physical constants follow CODATA 2018 / SI 2019 exact CGS values.

References
----------
- Rybicki, G. B., & Lightman, A. P. (1979), *Radiative Processes in
  Astrophysics*, Wiley-Interscience (Ch. 1 formal solution and diffusion;
  Ch. 5 thermal bremsstrahlung Eqs. 5.14b & 5.15b and Kramers opacity).
- Osterbrock, D. E., & Ferland, G. J. (2006), *Astrophysics of Gaseous Nebulae
  and Active Galactic Nuclei*, 2nd ed., University Science Books, Appendix 2
  (uniform-sphere escape probability).
- Sobolev, V. V. (1960), *Moving Envelopes of Stars*, Harvard University Press
  (large-velocity-gradient escape probability).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*,
  Princeton University Press (radiative transfer, escape probabilities, and
  free-free emission).
- Kippenhahn, R., Weigert, A., & Weiss, A. (2012), *Stellar Structure and
  Evolution*, 2nd ed., Springer, Ch. 17 (Rosseland-mean Kramers free-free
  opacity).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "BREMSSTRAHLUNG_BOLOMETRIC_COEFF_CGS",
    "BREMSSTRAHLUNG_EMISSIVITY_COEFF_CGS",
    "C_CM_S",
    "DEFAULT_GAUNT_B",
    "DEFAULT_GAUNT_FF",
    "DEFAULT_HYDROGEN_MASS_FRACTION_X",
    "DEFAULT_METALLICITY_Z",
    "H_PLANCK_ERG_S",
    "KB_ERG_K",
    "KRAMERS_FF_COEFF_CGS",
    "MP_G",
    "SIGMA_T_CM2",
    "THOMSON_OPACITY_COEFF_CM2_G",
    "BremsstrahlungSummary",
    "PlasmaOpacitySummary",
    "RadiativeTransferState",
    "bremsstrahlung_cooling_cgs",
    "bremsstrahlung_emissivity_cgs",
    "evaluate_bremsstrahlung",
    "evaluate_radiative_transfer",
    "formal_solution_constant_source",
    "kramers_free_free_opacity_cm2_g",
    "photon_diffusion_time_s",
    "plasma_opacity_summary",
    "sobolev_escape_probability",
    "sphere_escape_probability",
    "thomson_opacity_cm2_g",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Exact Planck constant [erg s] (SI 2019 / CODATA 2018).
H_PLANCK_ERG_S: float = 6.626_070_15e-27

#: Exact Boltzmann constant [erg K^-1] (SI 2019 / CODATA 2018).
KB_ERG_K: float = 1.380_649e-16

#: Proton mass [g] (CODATA 2018).
MP_G: float = 1.672_621_923_69e-24

#: Thomson scattering cross section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Thomson opacity prefactor sigma_T / (2 m_p) [cm^2 g^-1] (~0.20 cm^2 g^-1).
THOMSON_OPACITY_COEFF_CM2_G: float = SIGMA_T_CM2 / (2.0 * MP_G)

#: Rosseland-mean Kramers free-free opacity prefactor [cm^5 g^-2 K^(7/2)]
#: (Kippenhahn, Weigert & Weiss 2012, Ch. 17; Rybicki & Lightman 1979).
KRAMERS_FF_COEFF_CGS: float = 3.68e22

#: Monochromatic thermal bremsstrahlung emissivity prefactor
#: [erg cm^3 s^-1 Hz^-1 K^(1/2)] (Rybicki & Lightman 1979, Eq. 5.14b).
BREMSSTRAHLUNG_EMISSIVITY_COEFF_CGS: float = 6.8e-38

#: Bolometric thermal bremsstrahlung cooling prefactor
#: [erg cm^3 s^-1 K^(-1/2)] (Rybicki & Lightman 1979, Eq. 5.15b).
BREMSSTRAHLUNG_BOLOMETRIC_COEFF_CGS: float = 1.42e-27

#: Default solar-like hydrogen mass fraction X.
DEFAULT_HYDROGEN_MASS_FRACTION_X: float = 0.70

#: Default solar-like metallicity mass fraction Z.
DEFAULT_METALLICITY_Z: float = 0.02

#: Default velocity-averaged free-free Gaunt factor for monochromatic emission.
DEFAULT_GAUNT_FF: float = 1.2

#: Default frequency-averaged free-free Gaunt factor for bolometric cooling.
DEFAULT_GAUNT_B: float = 1.2

#: Threshold below which Sobolev escape probability uses its Taylor series.
_SOBOLEV_TAYLOR_TAU: float = 1.0e-5

#: Threshold below which uniform-sphere escape probability uses its Taylor series
#: to eliminate O(tau^-3) catastrophic cancellation.
_SPHERE_TAYLOR_TAU: float = 0.2

#: Dimensionless frequency x = h nu / (k_B T) above which exp(-x) underflows to 0.0.
_EXP_UNDERFLOW_X: float = 745.0

#: Precomputed Taylor coefficients a_k = 3 * (-1)^k * (k + 2) / (k + 3)! for
#: beta_sph(tau) = sum_{k>=0} a_k * tau^k (k = 0..12).
_SPHERE_TAYLOR_COEFFS: tuple[float, ...] = tuple(
    3.0 * ((-1.0) ** k) * (k + 2) / math.factorial(k + 3) for k in range(13)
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


def _validate_unit_interval(value: float, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0 or out > 1.0:
        raise ValueError(f"{name} must be in [0, 1], got {value!r}")
    return out


@dataclass(frozen=True)
class RadiativeTransferState:
    """Immutable summary of a constant-source radiative transfer evaluation.

    Attributes
    ----------
    i0 : float
        Incident specific intensity :math:`I_0` (:math:`\\ge 0`).
    source_fn : float
        Constant source function :math:`S` (:math:`\\ge 0`).
    tau : float
        Total optical depth :math:`\\tau` (:math:`\\ge 0`).
    emergent_intensity : float
        Emergent specific intensity :math:`I(\\tau)`.
    transmission : float
        Direct attenuation factor :math:`e^{-\\tau} \\in [0, 1]`.
    absorbed_fraction : float
        Complement :math:`1 - e^{-\\tau} \\in [0, 1]`.
    sobolev_beta : float
        Sobolev escape probability :math:`\\beta_{\\mathrm{Sob}}(\\tau) \\in (0, 1]`.
    sphere_beta : float
        Uniform-sphere escape probability :math:`\\beta_{\\mathrm{sph}}(\\tau) \\in (0, 1]`.
    """

    i0: float
    source_fn: float
    tau: float
    emergent_intensity: float
    transmission: float
    absorbed_fraction: float
    sobolev_beta: float
    sphere_beta: float

    def __post_init__(self) -> None:
        _validate_non_negative(self.i0, "i0")
        _validate_non_negative(self.source_fn, "source_fn")
        _validate_non_negative(self.tau, "tau")
        _validate_non_negative(self.emergent_intensity, "emergent_intensity")
        _validate_unit_interval(self.transmission, "transmission")
        _validate_unit_interval(self.absorbed_fraction, "absorbed_fraction")
        _validate_unit_interval(self.sobolev_beta, "sobolev_beta")
        _validate_unit_interval(self.sphere_beta, "sphere_beta")


@dataclass(frozen=True)
class PlasmaOpacitySummary:
    """Immutable summary of electron-scattering and Kramers free-free opacities.

    Attributes
    ----------
    rho_g_cm3 : float
        Mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    temp_k : float
        Plasma temperature :math:`T` in K (:math:`> 0`).
    hydrogen_mass_fraction_x : float
        Hydrogen mass fraction :math:`X \\in [0, 1]`.
    metallicity_z : float
        Metal mass fraction :math:`Z \\in [0, 1]` with :math:`X + Z \\le 1`.
    gaunt_ff : float
        Rosseland-mean free-free Gaunt factor :math:`g_{\\mathrm{ff}}` (:math:`> 0`).
    kappa_es_cm2_g : float
        Thomson electron-scattering opacity :math:`\\kappa_{\\mathrm{es}}` in
        :math:`\\mathrm{cm^2\\,g^{-1}}`.
    kappa_ff_cm2_g : float
        Kramers free-free opacity :math:`\\kappa_{\\mathrm{ff}}` in
        :math:`\\mathrm{cm^2\\,g^{-1}}`.
    kappa_total_cm2_g : float
        Additive total opacity :math:`\\kappa_{\\mathrm{es}} + \\kappa_{\\mathrm{ff}}`
        in :math:`\\mathrm{cm^2\\,g^{-1}}`.
    """

    rho_g_cm3: float
    temp_k: float
    hydrogen_mass_fraction_x: float
    metallicity_z: float
    gaunt_ff: float
    kappa_es_cm2_g: float
    kappa_ff_cm2_g: float
    kappa_total_cm2_g: float

    def __post_init__(self) -> None:
        _validate_positive(self.rho_g_cm3, "rho_g_cm3")
        _validate_positive(self.temp_k, "temp_k")
        x = _validate_unit_interval(self.hydrogen_mass_fraction_x, "hydrogen_mass_fraction_x")
        z = _validate_unit_interval(self.metallicity_z, "metallicity_z")
        if x + z > 1.0:
            raise ValueError(
                "hydrogen_mass_fraction_x + metallicity_z must be <= 1.0, "
                f"got {x!r} + {z!r} = {x + z!r}"
            )
        _validate_positive(self.gaunt_ff, "gaunt_ff")
        _validate_positive(self.kappa_es_cm2_g, "kappa_es_cm2_g")
        _validate_non_negative(self.kappa_ff_cm2_g, "kappa_ff_cm2_g")
        _validate_positive(self.kappa_total_cm2_g, "kappa_total_cm2_g")


@dataclass(frozen=True)
class BremsstrahlungSummary:
    """Immutable summary of monochromatic and bolometric thermal bremsstrahlung.

    Attributes
    ----------
    freq_hz : float
        Observing frequency :math:`\\nu` in Hz (:math:`> 0`).
    temp_k : float
        Electron temperature :math:`T` in K (:math:`> 0`).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    n_i_cm3 : float
        Ion number density :math:`n_i` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    z_ion : float
        Ionic charge number :math:`Z` (:math:`> 0`).
    gaunt_ff : float
        Velocity-averaged free-free Gaunt factor :math:`\\bar{g}_{\\mathrm{ff}}` (:math:`> 0`).
    gaunt_b : float
        Frequency-averaged free-free Gaunt factor :math:`\\bar{g}_B` (:math:`> 0`).
    emissivity_nu_cgs : float
        Monochromatic volume emissivity :math:`\\epsilon_\\nu^{\\mathrm{ff}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-3}\\,Hz^{-1}}`.
    cooling_bolometric_cgs : float
        Bolometric free-free cooling rate :math:`\\epsilon^{\\mathrm{ff}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-3}}`.
    cutoff_freq_hz : float
        Thermal exponential cutoff frequency :math:`k_B T / h` in Hz.
    """

    freq_hz: float
    temp_k: float
    n_e_cm3: float
    n_i_cm3: float
    z_ion: float
    gaunt_ff: float
    gaunt_b: float
    emissivity_nu_cgs: float
    cooling_bolometric_cgs: float
    cutoff_freq_hz: float

    def __post_init__(self) -> None:
        _validate_positive(self.freq_hz, "freq_hz")
        _validate_positive(self.temp_k, "temp_k")
        _validate_positive(self.n_e_cm3, "n_e_cm3")
        _validate_positive(self.n_i_cm3, "n_i_cm3")
        _validate_positive(self.z_ion, "z_ion")
        _validate_positive(self.gaunt_ff, "gaunt_ff")
        _validate_positive(self.gaunt_b, "gaunt_b")
        _validate_non_negative(self.emissivity_nu_cgs, "emissivity_nu_cgs")
        _validate_positive(self.cooling_bolometric_cgs, "cooling_bolometric_cgs")
        _validate_positive(self.cutoff_freq_hz, "cutoff_freq_hz")


def formal_solution_constant_source(i0: float, source_fn: float, tau: float) -> float:
    """Exact formal solution of radiative transfer for a constant source function.

    Evaluates (Rybicki & Lightman 1979, Eq. 1.30):

    .. math::
        I(\\tau) = I_0\\,e^{-\\tau} + S\\,\\left(1 - e^{-\\tau}\\right),

    using ``-math.expm1(-tau)`` for :math:`1 - e^{-\\tau}` so small optical
    depths :math:`\\tau \\ll 1` remain free of catastrophic cancellation while
    large optical depths :math:`\\tau \\gg 1` converge cleanly to :math:`S`.

    Parameters
    ----------
    i0 : float
        Incident specific intensity :math:`I_0` (:math:`\\ge 0`).
    source_fn : float
        Constant source function :math:`S` in the same units as ``i0`` (:math:`\\ge 0`).
    tau : float
        Optical depth :math:`\\tau` along the ray (:math:`\\ge 0`).

    Returns
    -------
    float
        Emergent specific intensity :math:`I(\\tau)` in the same units as ``i0``.
    """
    i0_val = _validate_non_negative(i0, "i0")
    s_val = _validate_non_negative(source_fn, "source_fn")
    tau_val = _validate_non_negative(tau, "tau")
    if tau_val == 0.0:
        return i0_val
    one_minus_exp = -math.expm1(-tau_val)
    return i0_val * math.exp(-tau_val) + s_val * one_minus_exp


def thomson_opacity_cm2_g(hydrogen_mass_fraction_x: float = DEFAULT_HYDROGEN_MASS_FRACTION_X) -> float:
    """Thomson electron-scattering mass opacity :math:`\\kappa_{\\mathrm{es}}` in CGS.

    Evaluates the fully ionized non-relativistic electron-scattering opacity
    assuming :math:`\\mu_e^{-1} \\approx (1 + X) / 2` (Rybicki & Lightman 1979;
    Kippenhahn, Weigert & Weiss 2012):

    .. math::
        \\kappa_{\\mathrm{es}} = \\frac{\\sigma_T}{2 m_p}(1 + X)
        \\approx 0.20\\,(1 + X)\\;\\mathrm{cm^2\\,g^{-1}}.

    Parameters
    ----------
    hydrogen_mass_fraction_x : float, optional
        Hydrogen mass fraction :math:`X \\in [0, 1]` (default ``0.70``).

    Returns
    -------
    float
        Electron-scattering opacity :math:`\\kappa_{\\mathrm{es}}` in
        :math:`\\mathrm{cm^2\\,g^{-1}}`.
    """
    x = _validate_unit_interval(hydrogen_mass_fraction_x, "hydrogen_mass_fraction_x")
    return THOMSON_OPACITY_COEFF_CM2_G * (1.0 + x)


def kramers_free_free_opacity_cm2_g(
    rho_g_cm3: float,
    temp_k: float,
    *,
    hydrogen_mass_fraction_x: float = DEFAULT_HYDROGEN_MASS_FRACTION_X,
    metallicity_z: float = DEFAULT_METALLICITY_Z,
    gaunt_ff: float = 1.0,
) -> float:
    """Rosseland-mean Kramers free-free opacity :math:`\\kappa_{\\mathrm{ff}}` in CGS.

    Evaluates the standard stellar-interior / ionized-plasma Rosseland-mean
    free-free opacity (Kippenhahn, Weigert & Weiss 2012, Ch. 17; Rybicki &
    Lightman 1979, Ch. 5):

    .. math::
        \\kappa_{\\mathrm{ff}} = 3.68 \\times 10^{22}\\,g_{\\mathrm{ff}}\\,
        (1 - Z)(1 + X)\\,\\rho\\,T^{-7/2}\\;\\mathrm{cm^2\\,g^{-1}}.

    Parameters
    ----------
    rho_g_cm3 : float
        Gas mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    temp_k : float
        Gas temperature :math:`T` in Kelvin (:math:`> 0`).
    hydrogen_mass_fraction_x : float, optional
        Hydrogen mass fraction :math:`X \\in [0, 1]` (default ``0.70``).
    metallicity_z : float, optional
        Metal mass fraction :math:`Z \\in [0, 1]` with :math:`X + Z \\le 1`
        (default ``0.02``).
    gaunt_ff : float, optional
        Rosseland-mean free-free Gaunt factor :math:`g_{\\mathrm{ff}}` (:math:`> 0`,
        default ``1.0``).

    Returns
    -------
    float
        Kramers free-free opacity :math:`\\kappa_{\\mathrm{ff}}` in
        :math:`\\mathrm{cm^2\\,g^{-1}}`.
    """
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    temp = _validate_positive(temp_k, "temp_k")
    x = _validate_unit_interval(hydrogen_mass_fraction_x, "hydrogen_mass_fraction_x")
    z = _validate_unit_interval(metallicity_z, "metallicity_z")
    if x + z > 1.0:
        raise ValueError(
            "hydrogen_mass_fraction_x + metallicity_z must be <= 1.0, "
            f"got {x!r} + {z!r} = {x + z!r}"
        )
    g_ff = _validate_positive(gaunt_ff, "gaunt_ff")
    return KRAMERS_FF_COEFF_CGS * g_ff * (1.0 - z) * (1.0 + x) * rho * math.pow(temp, -3.5)


def sobolev_escape_probability(tau: float) -> float:
    """Sobolev large-velocity-gradient (LVG) photon escape probability.

    Evaluates (Sobolev 1960; Draine 2011, Ch. 19):

    .. math::
        \\beta_{\\mathrm{Sob}}(\\tau) = \\frac{1 - e^{-\\tau}}{\\tau}.

    For :math:`\\tau < 10^{-5}`, evaluates the exact Taylor expansion
    :math:`1 - \\tau/2 + \\tau^2/6 - \\tau^3/24` so the result is smooth,
    exact to float64 precision, and cancellation-free down to :math:`\\tau = 0`.

    Parameters
    ----------
    tau : float
        Sobolev optical depth :math:`\\tau` (:math:`\\ge 0`).

    Returns
    -------
    float
        Escape probability :math:`\\beta_{\\mathrm{Sob}}(\\tau) \\in (0, 1]`.
    """
    tau_val = _validate_non_negative(tau, "tau")
    if tau_val == 0.0:
        return 1.0
    if tau_val < _SOBOLEV_TAYLOR_TAU:
        return 1.0 + tau_val * (-0.5 + tau_val * ((1.0 / 6.0) - tau_val / 24.0))
    return -math.expm1(-tau_val) / tau_val


def sphere_escape_probability(tau: float) -> float:
    """Uniform-sphere photon escape probability :math:`\\beta_{\\mathrm{sph}}(\\tau)`.

    Evaluates the angle- and volume-averaged escape probability for a uniform
    static sphere with total diameter optical depth :math:`\\tau = 2\\tau_R`
    (Osterbrock & Ferland 2006, Appendix 2; Draine 2011):

    .. math::
        \\beta_{\\mathrm{sph}}(\\tau) =
        \\frac{3}{2\\tau}\\left[
            1 - \\frac{2}{\\tau^2} + \\left(\\frac{2}{\\tau} + \\frac{2}{\\tau^2}\\right)e^{-\\tau}
        \\right].

    For :math:`\\tau < 0.2`, evaluates the exact Maclaurin series

    .. math::
        \\beta_{\\mathrm{sph}}(\\tau)
        = \\sum_{k=0}^{12} \\frac{3(-1)^k (k + 2)}{(k + 3)!}\\,\\tau^k
        = 1 - \\frac{3}{8}\\tau + \\frac{1}{10}\\tau^2 - \\frac{1}{48}\\tau^3 + \\cdots

    (equivalently :math:`1 - \\frac{3}{4}\\tau_R + \\frac{2}{5}\\tau_R^2 - \\frac{1}{6}\\tau_R^3 + \\cdots`
    in terms of radial optical depth :math:`\\tau_R = \\tau / 2`), completely
    avoiding :math:`O(\\tau^{-3})` catastrophic cancellation near :math:`\\tau \\to 0`.

    Parameters
    ----------
    tau : float
        Total diameter optical depth :math:`\\tau = 2\\tau_R` across the sphere
        (:math:`\\ge 0`).

    Returns
    -------
    float
        Escape probability :math:`\\beta_{\\mathrm{sph}}(\\tau) \\in (0, 1]`.
    """
    tau_val = _validate_non_negative(tau, "tau")
    if tau_val == 0.0:
        return 1.0
    if tau_val < _SPHERE_TAYLOR_TAU:
        acc = 0.0
        for coeff in reversed(_SPHERE_TAYLOR_COEFFS):
            acc = acc * tau_val + coeff
        return acc
    inv_tau = 1.0 / tau_val
    two_inv_tau = 2.0 * inv_tau
    two_inv_tau2 = two_inv_tau * inv_tau
    return 1.5 * inv_tau * (1.0 - two_inv_tau2 + (two_inv_tau + two_inv_tau2) * math.exp(-tau_val))


def photon_diffusion_time_s(radius_cm: float, optical_depth: float) -> float:
    """Photon diffusion timescale :math:`t_{\\mathrm{diff}}` in seconds.

    Evaluates the random-walk photon diffusion timescale across a medium of
    characteristic radius :math:`R` and optical depth :math:`\\tau`
    (Rybicki & Lightman 1979, Ch. 1):

    .. math::
        t_{\\mathrm{diff}} = \\frac{R\\,\\tau}{c}.

    At :math:`\\tau = 1`, this equals the light-crossing time :math:`R / c`.

    Parameters
    ----------
    radius_cm : float
        Characteristic radius :math:`R` in cm (:math:`> 0`).
    optical_depth : float
        Optical depth :math:`\\tau` (:math:`\\ge 0`).

    Returns
    -------
    float
        Photon diffusion time :math:`t_{\\mathrm{diff}}` in seconds (:math:`\\ge 0`).
    """
    r_cm = _validate_positive(radius_cm, "radius_cm")
    tau_val = _validate_non_negative(optical_depth, "optical_depth")
    return (r_cm * tau_val) / C_CM_S


def bremsstrahlung_emissivity_cgs(
    freq_hz: float,
    temp_k: float,
    n_e_cm3: float,
    n_i_cm3: float,
    *,
    z_ion: float = 1.0,
    gaunt_ff: float = DEFAULT_GAUNT_FF,
) -> float:
    """Monochromatic thermal bremsstrahlung volume emissivity in CGS units.

    Evaluates Rybicki & Lightman (1979), Eq. 5.14b:

    .. math::
        \\epsilon_\\nu^{\\mathrm{ff}}
        = 6.8 \\times 10^{-38}\\,Z^2\\,n_e\\,n_i\\,T^{-1/2}\\,
          e^{-h\\nu / (k_B T)}\\,\\bar{g}_{\\mathrm{ff}}
        \\quad [\\mathrm{erg\\,s^{-1}\\,cm^{-3}\\,Hz^{-1}}].

    For :math:`h\\nu / (k_B T) > 745`, the exponential underflows cleanly to
    ``0.0`` without raising ``OverflowError``.

    Parameters
    ----------
    freq_hz : float
        Observing frequency :math:`\\nu` in Hz (:math:`> 0`).
    temp_k : float
        Electron temperature :math:`T` in Kelvin (:math:`> 0`).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    n_i_cm3 : float
        Ion number density :math:`n_i` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    z_ion : float, optional
        Ionic charge number :math:`Z` (:math:`> 0`, default ``1.0``).
    gaunt_ff : float, optional
        Velocity-averaged free-free Gaunt factor :math:`\\bar{g}_{\\mathrm{ff}}`
        (:math:`> 0`, default ``1.2``).

    Returns
    -------
    float
        Thermal bremsstrahlung volume emissivity :math:`\\epsilon_\\nu^{\\mathrm{ff}}`
        in :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-3}\\,Hz^{-1}}`.
    """
    freq = _validate_positive(freq_hz, "freq_hz")
    temp = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    n_i = _validate_positive(n_i_cm3, "n_i_cm3")
    z = _validate_positive(z_ion, "z_ion")
    g_ff = _validate_positive(gaunt_ff, "gaunt_ff")

    x = (H_PLANCK_ERG_S * freq) / (KB_ERG_K * temp)
    if x > _EXP_UNDERFLOW_X:
        return 0.0
    return (
        BREMSSTRAHLUNG_EMISSIVITY_COEFF_CGS
        * (z * z)
        * n_e
        * n_i
        * (1.0 / math.sqrt(temp))
        * math.exp(-x)
        * g_ff
    )


def bremsstrahlung_cooling_cgs(
    temp_k: float,
    n_e_cm3: float,
    n_i_cm3: float,
    z_ion: float = 1.0,
    gaunt_b: float = DEFAULT_GAUNT_B,
) -> float:
    """Bolometric thermal bremsstrahlung volume cooling rate in CGS units.

    Evaluates Rybicki & Lightman (1979), Eq. 5.15b:

    .. math::
        \\epsilon^{\\mathrm{ff}}
        = 1.42 \\times 10^{-27}\\,T^{1/2}\\,Z^2\\,n_e\\,n_i\\,\\bar{g}_B
        \\quad [\\mathrm{erg\\,s^{-1}\\,cm^{-3}}].

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T` in Kelvin (:math:`> 0`).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    n_i_cm3 : float
        Ion number density :math:`n_i` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    z_ion : float, optional
        Ionic charge number :math:`Z` (:math:`> 0`, default ``1.0``).
    gaunt_b : float, optional
        Frequency-averaged free-free Gaunt factor :math:`\\bar{g}_B`
        (:math:`> 0`, default ``1.2``).

    Returns
    -------
    float
        Bolometric free-free cooling rate :math:`\\epsilon^{\\mathrm{ff}}` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-3}}`.
    """
    temp = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    n_i = _validate_positive(n_i_cm3, "n_i_cm3")
    z = _validate_positive(z_ion, "z_ion")
    g_b = _validate_positive(gaunt_b, "gaunt_b")
    return BREMSSTRAHLUNG_BOLOMETRIC_COEFF_CGS * math.sqrt(temp) * (z * z) * n_e * n_i * g_b


def evaluate_radiative_transfer(i0: float, source_fn: float, tau: float) -> RadiativeTransferState:
    """Evaluate constant-source radiative transfer and escape probabilities.

    Parameters
    ----------
    i0 : float
        Incident specific intensity :math:`I_0` (:math:`\\ge 0`).
    source_fn : float
        Constant source function :math:`S` (:math:`\\ge 0`).
    tau : float
        Optical depth :math:`\\tau` (:math:`\\ge 0`).

    Returns
    -------
    RadiativeTransferState
        Immutable summary containing emergent intensity, transmission,
        absorbed fraction, and Sobolev/sphere escape probabilities.
    """
    i0_val = _validate_non_negative(i0, "i0")
    s_val = _validate_non_negative(source_fn, "source_fn")
    tau_val = _validate_non_negative(tau, "tau")
    emergent = formal_solution_constant_source(i0_val, s_val, tau_val)
    transmission = math.exp(-tau_val)
    absorbed_fraction = -math.expm1(-tau_val)
    return RadiativeTransferState(
        i0=i0_val,
        source_fn=s_val,
        tau=tau_val,
        emergent_intensity=emergent,
        transmission=transmission,
        absorbed_fraction=absorbed_fraction,
        sobolev_beta=sobolev_escape_probability(tau_val),
        sphere_beta=sphere_escape_probability(tau_val),
    )


def plasma_opacity_summary(
    rho_g_cm3: float,
    temp_k: float,
    *,
    hydrogen_mass_fraction_x: float = DEFAULT_HYDROGEN_MASS_FRACTION_X,
    metallicity_z: float = DEFAULT_METALLICITY_Z,
    gaunt_ff: float = 1.0,
) -> PlasmaOpacitySummary:
    """Compute Thomson and Kramers free-free opacity summary for a plasma.

    Parameters
    ----------
    rho_g_cm3 : float
        Gas mass density :math:`\\rho` in :math:`\\mathrm{g\\,cm^{-3}}` (:math:`> 0`).
    temp_k : float
        Gas temperature :math:`T` in Kelvin (:math:`> 0`).
    hydrogen_mass_fraction_x : float, optional
        Hydrogen mass fraction :math:`X \\in [0, 1]` (default ``0.70``).
    metallicity_z : float, optional
        Metal mass fraction :math:`Z \\in [0, 1]` with :math:`X + Z \\le 1`
        (default ``0.02``).
    gaunt_ff : float, optional
        Rosseland-mean free-free Gaunt factor :math:`g_{\\mathrm{ff}}` (:math:`> 0`,
        default ``1.0``).

    Returns
    -------
    PlasmaOpacitySummary
        Immutable summary of electron-scattering, free-free, and total opacity.
    """
    rho = _validate_positive(rho_g_cm3, "rho_g_cm3")
    temp = _validate_positive(temp_k, "temp_k")
    x = _validate_unit_interval(hydrogen_mass_fraction_x, "hydrogen_mass_fraction_x")
    z = _validate_unit_interval(metallicity_z, "metallicity_z")
    g_ff = _validate_positive(gaunt_ff, "gaunt_ff")
    kappa_es = thomson_opacity_cm2_g(x)
    kappa_ff = kramers_free_free_opacity_cm2_g(
        rho,
        temp,
        hydrogen_mass_fraction_x=x,
        metallicity_z=z,
        gaunt_ff=g_ff,
    )
    return PlasmaOpacitySummary(
        rho_g_cm3=rho,
        temp_k=temp,
        hydrogen_mass_fraction_x=x,
        metallicity_z=z,
        gaunt_ff=g_ff,
        kappa_es_cm2_g=kappa_es,
        kappa_ff_cm2_g=kappa_ff,
        kappa_total_cm2_g=kappa_es + kappa_ff,
    )


def evaluate_bremsstrahlung(
    freq_hz: float,
    temp_k: float,
    n_e_cm3: float,
    n_i_cm3: float,
    *,
    z_ion: float = 1.0,
    gaunt_ff: float = DEFAULT_GAUNT_FF,
    gaunt_b: float = DEFAULT_GAUNT_B,
) -> BremsstrahlungSummary:
    """Compute monochromatic and bolometric thermal bremsstrahlung summary.

    Parameters
    ----------
    freq_hz : float
        Observing frequency :math:`\\nu` in Hz (:math:`> 0`).
    temp_k : float
        Electron temperature :math:`T` in Kelvin (:math:`> 0`).
    n_e_cm3 : float
        Electron number density :math:`n_e` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    n_i_cm3 : float
        Ion number density :math:`n_i` in :math:`\\mathrm{cm^{-3}}` (:math:`> 0`).
    z_ion : float, optional
        Ionic charge number :math:`Z` (:math:`> 0`, default ``1.0``).
    gaunt_ff : float, optional
        Velocity-averaged free-free Gaunt factor :math:`\\bar{g}_{\\mathrm{ff}}`
        (:math:`> 0`, default ``1.2``).
    gaunt_b : float, optional
        Frequency-averaged free-free Gaunt factor :math:`\\bar{g}_B`
        (:math:`> 0`, default ``1.2``).

    Returns
    -------
    BremsstrahlungSummary
        Immutable summary of monochromatic emissivity, bolometric cooling, and
        thermal cutoff frequency :math:`k_B T / h`.
    """
    freq = _validate_positive(freq_hz, "freq_hz")
    temp = _validate_positive(temp_k, "temp_k")
    n_e = _validate_positive(n_e_cm3, "n_e_cm3")
    n_i = _validate_positive(n_i_cm3, "n_i_cm3")
    z = _validate_positive(z_ion, "z_ion")
    g_ff = _validate_positive(gaunt_ff, "gaunt_ff")
    g_b = _validate_positive(gaunt_b, "gaunt_b")
    emissivity = bremsstrahlung_emissivity_cgs(
        freq,
        temp,
        n_e,
        n_i,
        z_ion=z,
        gaunt_ff=g_ff,
    )
    cooling = bremsstrahlung_cooling_cgs(
        temp,
        n_e,
        n_i,
        z_ion=z,
        gaunt_b=g_b,
    )
    cutoff_freq = (KB_ERG_K * temp) / H_PLANCK_ERG_S
    return BremsstrahlungSummary(
        freq_hz=freq,
        temp_k=temp,
        n_e_cm3=n_e,
        n_i_cm3=n_i,
        z_ion=z,
        gaunt_ff=g_ff,
        gaunt_b=g_b,
        emissivity_nu_cgs=emissivity,
        cooling_bolometric_cgs=cooling,
        cutoff_freq_hz=cutoff_freq,
    )
