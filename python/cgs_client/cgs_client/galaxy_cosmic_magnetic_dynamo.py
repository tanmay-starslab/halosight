"""Pure-Python galactic magnetic dynamo, Biermann battery, and Faraday depolarization utilities.

Zero-dependency, offline utilities for galactic magnetogenesis, mean-field
:math:`\\alpha\\text{--}\\Omega` dynamo diagnostics, turbulent magnetic
diffusion, and Burn (1966) / Sokoloff et al. (1998) Faraday depolarization
without requiring ``astropy`` or ``scipy``:

- Burn (1966) uniform-slab internal Faraday depolarization
  :math:`p(\\lambda) = p_0 |\\sin(\\mathrm{RM}\\,\\lambda^2) / (\\mathrm{RM}\\,\\lambda^2)|`
  with a cancellation-free small-angle Taylor expansion for
  :math:`|\\mathrm{RM}|\\,\\lambda^2 < 10^{-5}`.
- Burn (1966) / Sokoloff et al. (1998) external turbulent Faraday screen
  Gaussian beam depolarization
  :math:`p(\\lambda) = p_0 \\exp(-2\\,\\sigma_{\\mathrm{RM}}^2\\,\\lambda^4)`.
- Characteristic half-power Faraday depolarization wavelength
  :math:`\\lambda_{1/2} = (\\ln 2 / (2\\,\\sigma_{\\mathrm{RM}}^2))^{1/4}`
  where external beam depolarization falls to :math:`p_0 / 2`.
- Thin-disk :math:`\\alpha\\text{--}\\Omega` mean-field dynamo number
  :math:`D_{\\mathrm{dyn}} = 9\\,q\\,(\\Omega H / v_{\\mathrm{turb}})^2`
  (Brandenburg & Subramanian 2005; Beck 2015).
- Mixing-length turbulent magnetic diffusivity
  :math:`\\eta_t = \\tfrac{1}{3} v_{\\mathrm{turb}} \\ell_0` in
  :math:`\\mathrm{cm^2\\,s^{-1}}` and associated vertical diffusion timescale
  :math:`\\tau_{\\mathrm{diff}} = H^2 / \\eta_t`.
- Biermann (1950) baroclinic battery seed magnetic-field generation rate
  :math:`|\\partial B / \\partial t| = (c k_B T / (e L_T L_n)) |\\sin\\theta|`
  in Gaussian CGS units (:math:`\\mathrm{G\\,s^{-1}}`).

References
----------
- Biermann, L. (1950), Z. Naturforsch. A, 5, 65 (baroclinic battery mechanism
  for cosmic seed magnetic-field generation from misaligned temperature and
  electron-density gradients).
- Burn, B. J. (1966), MNRAS, 133, 67 (internal Faraday dispersion in a uniform
  magneto-ionic slab and external Faraday screen beam depolarization).
- Sokoloff, D. D., Bykov, A. A., Shukurov, A., Berkhuijsen, E. M., Beck, R.,
  & Poezd, A. D. (1998), MNRAS, 299, 189 (depolarization and Faraday effects
  in galaxies).
- Brandenburg, A., & Subramanian, K. (2005), Phys. Rep., 417, 1 (astrophysical
  magnetic fields and nonlinear mean-field dynamo theory).
- Beck, R. (2015), A&ARv, 24, 4 (magnetic fields in spiral galaxies: dynamo
  number, turbulent diffusivity, and radio polarization diagnostics).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "C_LIGHT_CM_S",
    "DYNAMO_CRITICAL_NUMBER_DEFAULT",
    "E_CHARGE_ESU",
    "GYR_IN_S",
    "KM_IN_CM",
    "KPC_IN_CM",
    "K_BOLTZMANN_ERG_K",
    "PC_IN_CM",
    "FaradayDepolarizationSummary",
    "GalacticDynamoState",
    "alpha_omega_dynamo_number",
    "biermann_battery_rate_gauss_s",
    "burn66_beam_depolarization",
    "burn66_slab_depolarization",
    "faraday_depolarization_summary",
    "faraday_depolarization_wavelength_m",
    "galactic_dynamo_state",
    "turbulent_magnetic_diffusivity_cm2_s",
]

#: Speed of light in vacuum [cm s^-1] (SI exact).
C_LIGHT_CM_S: float = 2.997_924_58e10

#: Boltzmann constant [erg K^-1] (CODATA 2018 exact).
K_BOLTZMANN_ERG_K: float = 1.380_649e-16

#: Elementary charge in Gaussian CGS electrostatic units [statC / esu].
#: Derived from exact SI values: e_esu = 10 * e_SI * c_SI.
E_CHARGE_ESU: float = 4.803_204_712_570_263e-10

#: One parsec in centimeters (IAU 2012 exact AU; 1 pc = 648000 / pi AU).
PC_IN_CM: float = 3.085_677_581_491_367_3e18

#: One kiloparsec in centimeters.
KPC_IN_CM: float = 3.085_677_581_491_367_3e21

#: One kilometer in centimeters.
KM_IN_CM: float = 1.0e5

#: One Julian gigayear in seconds (10^9 * 365.25 * 86400 s).
GYR_IN_S: float = 3.155_76e16

#: Canonical critical thin-disk alpha-Omega dynamo number |D_crit| ~ 7-10
#: (Brandenburg & Subramanian 2005; Beck 2015).
DYNAMO_CRITICAL_NUMBER_DEFAULT: float = 8.0

#: Threshold on |RM * lambda^2| below which the Taylor series is used for sin(x)/x.
_SINC_TAYLOR_THRESHOLD: float = 1.0e-5


@dataclass(frozen=True)
class FaradayDepolarizationSummary:
    """Combined internal-slab and external-screen Faraday depolarization metrics.

    Encapsulates Burn (1966) and Sokoloff et al. (1998) polarization fractions
    at a single observing wavelength :math:`\\lambda`.

    Attributes
    ----------
    rm_rad_m2 : float
        Uniform-slab internal Faraday rotation measure :math:`\\mathrm{RM}` in
        :math:`\\mathrm{rad\\,m^{-2}}`.
    sigma_rm_rad_m2 : float
        Foreground turbulent Faraday screen dispersion
        :math:`\\sigma_{\\mathrm{RM}}` in :math:`\\mathrm{rad\\,m^{-2}}`.
    wavelength_m : float
        Observing wavelength :math:`\\lambda` in meters.
    p0 : float
        Intrinsic (zero-wavelength) fractional linear polarization
        :math:`p_0 \\in [0, 1]`.
    slab_polarization : float
        Internal uniform-slab depolarized fraction
        :math:`p_{\\mathrm{slab}}(\\lambda)`.
    beam_polarization : float
        External Gaussian-screen beam-depolarized fraction
        :math:`p_{\\mathrm{beam}}(\\lambda)`.
    combined_polarization : float
        Combined depolarized fraction
        :math:`p_0 |\\mathrm{sinc}(\\mathrm{RM}\\,\\lambda^2)| \\exp(-2\\sigma_{\\mathrm{RM}}^2\\lambda^4)`.
    depolarization_wavelength_m : float | None
        Characteristic half-power depolarization wavelength
        :math:`\\lambda_{1/2}` in meters, or ``None`` when
        :math:`\\sigma_{\\mathrm{RM}} = 0`.
    """

    rm_rad_m2: float
    sigma_rm_rad_m2: float
    wavelength_m: float
    p0: float
    slab_polarization: float
    beam_polarization: float
    combined_polarization: float
    depolarization_wavelength_m: float | None


@dataclass(frozen=True)
class GalacticDynamoState:
    """Thin-disk :math:`\\alpha\\text{--}\\Omega` mean-field dynamo diagnostic state.

    Summarizes the dimensionless dynamo number, supercriticality relative to
    :math:`D_{\\mathrm{crit}}`, mixing-length turbulent magnetic diffusivity,
    and vertical turbulent diffusion timescale (Brandenburg & Subramanian 2005;
    Beck 2015).

    Attributes
    ----------
    omega_kms_kpc : float
        Galactic disk angular velocity :math:`\\Omega` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}`.
    scale_height_kpc : float
        Ionized/warm gas disk scale height :math:`H` in :math:`\\mathrm{kpc}`.
    v_turb_kms : float
        Interstellar turbulent rms velocity :math:`v_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    eddy_scale_pc : float
        Turbulent correlation / outer eddy scale :math:`\\ell_0` in
        :math:`\\mathrm{pc}`.
    shear_q : float
        Dimensionless rotational shear parameter
        :math:`q = -\\mathrm{d}\\ln\\Omega / \\mathrm{d}\\ln r`.
    dynamo_number : float
        Dimensionless thin-disk :math:`\\alpha\\text{--}\\Omega` dynamo number
        :math:`D_{\\mathrm{dyn}} = 9\\,q\\,(\\Omega H / v_{\\mathrm{turb}})^2`.
    critical_dynamo_number : float
        Critical threshold :math:`D_{\\mathrm{crit}} > 0` for exponential
        large-scale magnetic-field growth.
    is_supercritical : bool
        ``True`` when :math:`|D_{\\mathrm{dyn}}| > D_{\\mathrm{crit}}`.
    turbulent_diffusivity_cm2_s : float
        Mixing-length turbulent magnetic diffusivity
        :math:`\\eta_t = \\tfrac{1}{3} v_{\\mathrm{turb}} \\ell_0` in
        :math:`\\mathrm{cm^2\\,s^{-1}}`.
    diffusion_timescale_gyr : float
        Vertical turbulent diffusion timescale
        :math:`\\tau_{\\mathrm{diff}} = H^2 / \\eta_t` in :math:`\\mathrm{Gyr}`.
    """

    omega_kms_kpc: float
    scale_height_kpc: float
    v_turb_kms: float
    eddy_scale_pc: float
    shear_q: float
    dynamo_number: float
    critical_dynamo_number: float
    is_supercritical: bool
    turbulent_diffusivity_cm2_s: float
    diffusion_timescale_gyr: float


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
        raise ValueError(f"{name} must lie in [0, 1], got {value!r}")
    return out


def _ensure_finite_result(value: float, label: str) -> float:
    if not math.isfinite(value):
        raise ValueError(f"Computed {label} overflowed to {value!r}")
    return value


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def _slab_depolarization_factor(rm_rad_m2: float, wavelength_m: float) -> float:
    """Compute dimensionless Burn (1966) slab factor |sin(RM * lambda^2) / (RM * lambda^2)|."""
    lam2 = wavelength_m * wavelength_m
    x = rm_rad_m2 * lam2
    if not math.isfinite(x):
        raise ValueError(
            f"Product rm_rad_m2 * wavelength_m**2 overflowed to {x!r}"
        )
    if x == 0.0:
        return 1.0
    if abs(x) < _SINC_TAYLOR_THRESHOLD:
        x2 = x * x
        return abs(1.0 - x2 / 6.0 + (x2 * x2) / 120.0)
    return abs(math.sin(x) / x)


def _beam_depolarization_factor(sigma_rm_rad_m2: float, wavelength_m: float) -> float:
    """Compute dimensionless Burn (1966) beam factor exp(-2 * sigma_RM^2 * lambda^4)."""
    if sigma_rm_rad_m2 == 0.0:
        return 1.0
    arg = sigma_rm_rad_m2 * (wavelength_m * wavelength_m)
    if not math.isfinite(arg):
        return 0.0
    exponent = -2.0 * arg * arg
    return math.exp(exponent)


def burn66_slab_depolarization(
    rm_rad_m2: float,
    wavelength_m: float,
    *,
    p0: float = 1.0,
) -> float:
    """Uniform-slab internal Faraday depolarization (Burn 1966).

    Computes the observed linear polarization fraction for a uniform
    synchrotron-emitting and Faraday-rotating magneto-ionic slab (Burn 1966,
    MNRAS, 133, 67; Sokoloff et al. 1998, MNRAS, 299, 189):

    .. math::

        p(\\lambda) = p_0 \\left|\\frac{\\sin(\\mathrm{RM}\\,\\lambda^2)}
        {\\mathrm{RM}\\,\\lambda^2}\\right|

    Uses a cancellation-free Taylor expansion
    :math:`1 - x^2 / 6 + x^4 / 120` when :math:`|x| = |\\mathrm{RM}|\\,\\lambda^2 < 10^{-5}`,
    and returns ``p0`` identically when :math:`\\mathrm{RM}\\,\\lambda^2 = 0`.

    Parameters
    ----------
    rm_rad_m2 : float
        Total Faraday rotation measure across the slab, :math:`\\mathrm{RM}`,
        in :math:`\\mathrm{rad\\,m^{-2}}` (may be positive, zero, or negative).
    wavelength_m : float
        Observing wavelength :math:`\\lambda` in meters (strictly positive).
    p0 : float, optional
        Intrinsic zero-wavelength linear polarization fraction in ``[0, 1]``
        (default ``1.0``).

    Returns
    -------
    float
        Depolarized linear polarization fraction :math:`p(\\lambda) \\in [0, p_0]`.

    Raises
    ------
    ValueError
        If inputs are non-finite, boolean, ``wavelength_m <= 0``, ``p0`` is
        outside ``[0, 1]``, or ``rm_rad_m2 * wavelength_m**2`` overflows.
    """
    rm = _require_finite_float(rm_rad_m2, "rm_rad_m2")
    lam = _validate_positive(wavelength_m, "wavelength_m")
    p0_val = _validate_unit_interval(p0, "p0")
    factor = _slab_depolarization_factor(rm, lam)
    return p0_val * factor


def burn66_beam_depolarization(
    sigma_rm_rad_m2: float,
    wavelength_m: float,
    *,
    p0: float = 1.0,
) -> float:
    """External turbulent Faraday screen Gaussian beam depolarization (Burn 1966).

    Computes the observed linear polarization fraction behind a foreground
    turbulent Faraday screen with Gaussian rotation-measure dispersion
    :math:`\\sigma_{\\mathrm{RM}}` across the telescope beam (Burn 1966,
    MNRAS, 133, 67; Sokoloff et al. 1998, MNRAS, 299, 189):

    .. math::

        p(\\lambda) = p_0 \\exp\\!\\left(-2\\,\\sigma_{\\mathrm{RM}}^2\\,\\lambda^4\\right)

    Parameters
    ----------
    sigma_rm_rad_m2 : float
        Rotation-measure standard deviation :math:`\\sigma_{\\mathrm{RM}}`
        across the beam in :math:`\\mathrm{rad\\,m^{-2}}` (non-negative).
    wavelength_m : float
        Observing wavelength :math:`\\lambda` in meters (strictly positive).
    p0 : float, optional
        Intrinsic zero-wavelength linear polarization fraction in ``[0, 1]``
        (default ``1.0``).

    Returns
    -------
    float
        Beam-depolarized linear polarization fraction :math:`p(\\lambda) \\in [0, p_0]`.
        Returns ``p0`` identically when ``sigma_rm_rad_m2 == 0``.

    Raises
    ------
    ValueError
        If inputs are non-finite, boolean, ``sigma_rm_rad_m2 < 0``,
        ``wavelength_m <= 0``, or ``p0`` is outside ``[0, 1]``.
    """
    sigma_rm = _validate_non_negative(sigma_rm_rad_m2, "sigma_rm_rad_m2")
    lam = _validate_positive(wavelength_m, "wavelength_m")
    p0_val = _validate_unit_interval(p0, "p0")
    factor = _beam_depolarization_factor(sigma_rm, lam)
    return p0_val * factor


def faraday_depolarization_wavelength_m(sigma_rm_rad_m2: float) -> float:
    """Characteristic half-power external Faraday depolarization wavelength.

    Returns the observing wavelength :math:`\\lambda_{1/2}` at which Burn
    (1966) / Sokoloff et al. (1998) external Gaussian beam depolarization
    drops to exactly half the intrinsic polarization (:math:`p(\\lambda_{1/2}) = p_0 / 2`):

    .. math::

        \\lambda_{1/2} = \\left(\\frac{\\ln 2}{2\\,\\sigma_{\\mathrm{RM}}^2}\\right)^{1/4}

    Parameters
    ----------
    sigma_rm_rad_m2 : float
        Rotation-measure standard deviation :math:`\\sigma_{\\mathrm{RM}}` in
        :math:`\\mathrm{rad\\,m^{-2}}` (strictly positive).

    Returns
    -------
    float
        Characteristic depolarization wavelength :math:`\\lambda_{1/2}` in meters.

    Raises
    ------
    ValueError
        If ``sigma_rm_rad_m2`` is not a finite strictly positive real number,
        or if the result overflows/underflows.
    """
    sigma_rm = _validate_positive(sigma_rm_rad_m2, "sigma_rm_rad_m2")
    prefactor = (math.log(2.0) / 2.0) ** 0.25
    lam_half = prefactor / math.sqrt(sigma_rm)
    return _ensure_finite_positive_result(lam_half, "depolarization wavelength")


def faraday_depolarization_summary(
    rm_rad_m2: float,
    sigma_rm_rad_m2: float,
    wavelength_m: float,
    *,
    p0: float = 1.0,
) -> FaradayDepolarizationSummary:
    """Evaluate slab, beam, and combined Burn (1966) Faraday depolarization metrics.

    Parameters
    ----------
    rm_rad_m2 : float
        Internal uniform-slab Faraday rotation measure in
        :math:`\\mathrm{rad\\,m^{-2}}`.
    sigma_rm_rad_m2 : float
        External screen Faraday dispersion in :math:`\\mathrm{rad\\,m^{-2}}`
        (non-negative).
    wavelength_m : float
        Observing wavelength in meters (strictly positive).
    p0 : float, optional
        Intrinsic polarization fraction in ``[0, 1]`` (default ``1.0``).

    Returns
    -------
    FaradayDepolarizationSummary
        Frozen dataclass containing slab, beam, combined polarizations, and
        :math:`\\lambda_{1/2}` (or ``None`` when ``sigma_rm_rad_m2 == 0``).
    """
    rm = _require_finite_float(rm_rad_m2, "rm_rad_m2")
    sigma_rm = _validate_non_negative(sigma_rm_rad_m2, "sigma_rm_rad_m2")
    lam = _validate_positive(wavelength_m, "wavelength_m")
    p0_val = _validate_unit_interval(p0, "p0")

    slab_factor = _slab_depolarization_factor(rm, lam)
    beam_factor = _beam_depolarization_factor(sigma_rm, lam)
    lam_half: float | None = (
        faraday_depolarization_wavelength_m(sigma_rm) if sigma_rm > 0.0 else None
    )

    return FaradayDepolarizationSummary(
        rm_rad_m2=rm,
        sigma_rm_rad_m2=sigma_rm,
        wavelength_m=lam,
        p0=p0_val,
        slab_polarization=p0_val * slab_factor,
        beam_polarization=p0_val * beam_factor,
        combined_polarization=p0_val * slab_factor * beam_factor,
        depolarization_wavelength_m=lam_half,
    )


def alpha_omega_dynamo_number(
    omega_kms_kpc: float,
    scale_height_kpc: float,
    v_turb_kms: float,
    *,
    shear_q: float = 1.0,
) -> float:
    """Thin-disk :math:`\\alpha\\text{--}\\Omega` mean-field dynamo number.

    Computes the dimensionless galactic dynamo number governing exponential
    amplification of large-scale magnetic fields in differentially rotating
    thin disks (Brandenburg & Subramanian 2005, Phys. Rep., 417, 1; Beck 2015,
    A&ARv, 24, 4):

    .. math::

        D_{\\mathrm{dyn}} = 9\\,q\\left(\\frac{\\Omega H}{v_{\\mathrm{turb}}}\\right)^2

    where :math:`q = -\\mathrm{d}\\ln\\Omega / \\mathrm{d}\\ln r` is the
    dimensionless rotational shear (:math:`q = 1` for a flat rotation curve,
    :math:`q = 3/2` for Keplerian rotation). Exponential large-scale dynamo
    growth is excited when :math:`|D_{\\mathrm{dyn}}| > D_{\\mathrm{crit}} \\approx 7\\text{--}10`.

    Parameters
    ----------
    omega_kms_kpc : float
        Disk angular velocity :math:`\\Omega` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (strictly positive).
    scale_height_kpc : float
        Gas disk scale height :math:`H` in :math:`\\mathrm{kpc}`
        (strictly positive).
    v_turb_kms : float
        Turbulent rms velocity :math:`v_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    shear_q : float, optional
        Dimensionless rotational shear parameter :math:`q` (default ``1.0``
        for a flat rotation curve).

    Returns
    -------
    float
        Dimensionless dynamo number :math:`D_{\\mathrm{dyn}}`.

    Raises
    ------
    ValueError
        If inputs are non-finite, boolean, non-positive where required, or if
        the computed dynamo number overflows.
    """
    omega = _validate_positive(omega_kms_kpc, "omega_kms_kpc")
    height = _validate_positive(scale_height_kpc, "scale_height_kpc")
    v_turb = _validate_positive(v_turb_kms, "v_turb_kms")
    q = _require_finite_float(shear_q, "shear_q")

    ratio = (omega * height) / v_turb
    dynamo_num = 9.0 * q * ratio * ratio
    return _ensure_finite_result(dynamo_num, "dynamo number")


def turbulent_magnetic_diffusivity_cm2_s(
    v_turb_kms: float,
    eddy_scale_pc: float,
) -> float:
    """Mixing-length turbulent magnetic diffusivity :math:`\\eta_t` in CGS units.

    Computes the isotropic first-order-smoothing turbulent magnetic diffusivity
    (Brandenburg & Subramanian 2005, Phys. Rep., 417, 1; Beck 2015, A&ARv, 24, 4):

    .. math::

        \\eta_t = \\frac{1}{3}\\,v_{\\mathrm{turb}}\\,\\ell_0

    For canonical Milky Way ISM parameters (:math:`v_{\\mathrm{turb}} = 10\\,\\mathrm{km\\,s^{-1}}`,
    :math:`\\ell_0 = 100\\,\\mathrm{pc}`), :math:`\\eta_t \\approx 1.03 \\times 10^{26}\\,\\mathrm{cm^2\\,s^{-1}}`.

    Parameters
    ----------
    v_turb_kms : float
        Turbulent rms velocity :math:`v_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    eddy_scale_pc : float
        Turbulent correlation / eddy scale :math:`\\ell_0` in :math:`\\mathrm{pc}`
        (strictly positive).

    Returns
    -------
    float
        Turbulent magnetic diffusivity :math:`\\eta_t` in
        :math:`\\mathrm{cm^2\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If inputs are non-finite, boolean, non-positive, or if the result
        overflows/underflows.
    """
    v_turb = _validate_positive(v_turb_kms, "v_turb_kms")
    ell0 = _validate_positive(eddy_scale_pc, "eddy_scale_pc")

    eta_t = (1.0 / 3.0) * (v_turb * KM_IN_CM) * (ell0 * PC_IN_CM)
    return _ensure_finite_positive_result(eta_t, "turbulent magnetic diffusivity")


def galactic_dynamo_state(
    omega_kms_kpc: float,
    scale_height_kpc: float,
    v_turb_kms: float,
    eddy_scale_pc: float,
    *,
    shear_q: float = 1.0,
    critical_dynamo_number: float = DYNAMO_CRITICAL_NUMBER_DEFAULT,
) -> GalacticDynamoState:
    """Compute a complete thin-disk :math:`\\alpha\\text{--}\\Omega` dynamo diagnostic state.

    Combines :func:`alpha_omega_dynamo_number`,
    :func:`turbulent_magnetic_diffusivity_cm2_s`, supercriticality check
    :math:`|D_{\\mathrm{dyn}}| > D_{\\mathrm{crit}}`, and the vertical
    turbulent diffusion timescale :math:`\\tau_{\\mathrm{diff}} = H^2 / \\eta_t`
    in :math:`\\mathrm{Gyr}` (Brandenburg & Subramanian 2005; Beck 2015).

    Parameters
    ----------
    omega_kms_kpc : float
        Disk angular velocity :math:`\\Omega` in
        :math:`\\mathrm{km\\,s^{-1}\\,kpc^{-1}}` (strictly positive).
    scale_height_kpc : float
        Gas disk scale height :math:`H` in :math:`\\mathrm{kpc}`
        (strictly positive).
    v_turb_kms : float
        Turbulent rms velocity :math:`v_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (strictly positive).
    eddy_scale_pc : float
        Turbulent correlation scale :math:`\\ell_0` in :math:`\\mathrm{pc}`
        (strictly positive).
    shear_q : float, optional
        Dimensionless rotational shear parameter :math:`q` (default ``1.0``).
    critical_dynamo_number : float, optional
        Critical dynamo number threshold :math:`D_{\\mathrm{crit}} > 0`
        (default ``8.0``).

    Returns
    -------
    GalacticDynamoState
        Frozen dataclass containing dynamo number, supercriticality flag,
        turbulent magnetic diffusivity, and vertical diffusion timescale.
    """
    omega = _validate_positive(omega_kms_kpc, "omega_kms_kpc")
    height = _validate_positive(scale_height_kpc, "scale_height_kpc")
    v_turb = _validate_positive(v_turb_kms, "v_turb_kms")
    ell0 = _validate_positive(eddy_scale_pc, "eddy_scale_pc")
    q = _require_finite_float(shear_q, "shear_q")
    d_crit = _validate_positive(critical_dynamo_number, "critical_dynamo_number")

    d_dyn = alpha_omega_dynamo_number(omega, height, v_turb, shear_q=q)
    eta_t = turbulent_magnetic_diffusivity_cm2_s(v_turb, ell0)

    h_cm = height * KPC_IN_CM
    tau_diff_s = (h_cm * h_cm) / eta_t
    tau_diff_gyr = _ensure_finite_positive_result(
        tau_diff_s / GYR_IN_S,
        "diffusion timescale",
    )

    return GalacticDynamoState(
        omega_kms_kpc=omega,
        scale_height_kpc=height,
        v_turb_kms=v_turb,
        eddy_scale_pc=ell0,
        shear_q=q,
        dynamo_number=d_dyn,
        critical_dynamo_number=d_crit,
        is_supercritical=abs(d_dyn) > d_crit,
        turbulent_diffusivity_cm2_s=eta_t,
        diffusion_timescale_gyr=tau_diff_gyr,
    )


def biermann_battery_rate_gauss_s(
    temp_k: float,
    l_temp_kpc: float,
    l_density_kpc: float,
    *,
    sin_angle: float = 1.0,
) -> float:
    """Biermann (1950) baroclinic battery magnetic seed-field generation rate.

    Computes the magnitude of the baroclinic induction term generated by
    misaligned electron temperature and density gradients (Biermann 1950,
    Z. Naturforsch. A, 5, 65; Brandenburg & Subramanian 2005, Phys. Rep., 417, 1):

    .. math::

        \\left|\\frac{\\partial \\mathbf{B}}{\\partial t}\\right|
        = \\frac{c\\,k_B\\,T}{e\\,L_T\\,L_n}\\,|\\sin\\theta|

    in Gaussian CGS units (:math:`\\mathrm{G\\,s^{-1}}`). On galactic scales
    (:math:`T \\sim 10^4\\,\\mathrm{K}`, :math:`L_T, L_n \\sim 1\\text{--}10\\,\\mathrm{kpc}`),
    this yields :math:`|\\partial B / \\partial t| \\sim 10^{-21}\\text{--}10^{-19}\\,\\mathrm{G\\,Gyr^{-1}}`,
    providing the cosmological seed field subsequently amplified by turbulent
    and mean-field dynamos.

    Parameters
    ----------
    temp_k : float
        Electron temperature :math:`T` in Kelvin (strictly positive).
    l_temp_kpc : float
        Temperature gradient scale length :math:`L_T = T / |\\nabla T|` in
        :math:`\\mathrm{kpc}` (strictly positive).
    l_density_kpc : float
        Electron-density gradient scale length :math:`L_n = n_e / |\\nabla n_e|`
        in :math:`\\mathrm{kpc}` (strictly positive).
    sin_angle : float, optional
        Magnitude :math:`|\\sin\\theta| \\in [0, 1]` of the angle between
        :math:`\\nabla n_e` and :math:`\\nabla T` (default ``1.0`` for
        orthogonal gradients).

    Returns
    -------
    float
        Magnetic-field generation rate :math:`|\\partial B / \\partial t|` in
        :math:`\\mathrm{G\\,s^{-1}}`. Returns ``0.0`` when ``sin_angle == 0.0``.

    Raises
    ------
    ValueError
        If inputs are non-finite, boolean, non-positive where required,
        ``sin_angle`` is outside ``[0, 1]``, or if the result overflows or
        underflows to zero for ``sin_angle > 0``.
    """
    temp = _validate_positive(temp_k, "temp_k")
    l_t = _validate_positive(l_temp_kpc, "l_temp_kpc")
    l_n = _validate_positive(l_density_kpc, "l_density_kpc")
    sin_th = _validate_unit_interval(sin_angle, "sin_angle")

    if sin_th == 0.0:
        return 0.0

    # Group constants to avoid intermediate overflow/underflow for extreme inputs.
    prefactor = (C_LIGHT_CM_S * K_BOLTZMANN_ERG_K) / (E_CHARGE_ESU * KPC_IN_CM * KPC_IN_CM)
    rate = prefactor * (temp / l_t) * (sin_th / l_n)
    return _ensure_finite_positive_result(rate, "Biermann battery rate")
