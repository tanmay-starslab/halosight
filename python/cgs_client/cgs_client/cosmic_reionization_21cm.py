"""Pure-Python high-redshift 21-cm cosmology & Epoch of Reionization utilities.

Zero-dependency, offline physics routines for the redshifted neutral hydrogen
(HI) 21-cm hyperfine line during the Dark Ages, Cosmic Dawn, and Epoch of
Reionization (EoR):

- Redshifted 21-cm observing frequency and exact inverse redshift mapping.
- Field (1958) / Furlanetto, Oh & Briggs (2006) 21-cm spin temperature
  :math:`T_S` coupling the CMB, collisional kinetic temperature, and
  Wouthuysen-Field Ly\\alpha color temperature.
- Furlanetto, Oh & Briggs (2006, Eq. 26) differential 21-cm brightness
  temperature :math:`\\delta T_b` relative to the CMB.
- Wouthuysen-Field Ly\\alpha coupling coefficient :math:`x_\\alpha`
  (Furlanetto et al. 2006, Eq. 40; Pritchard & Loeb 2012).
- Interferometric delay-spectrum foreground horizon wedge slope
  :math:`m_{\\rm hor} = k_\\parallel / k_\\perp` (Parsons et al. 2012;
  Liu et al. 2014).
- Post-recombination adiabatically cooling IGM kinetic gas temperature
  :math:`T_K(z)` with thermal decoupling from the CMB at :math:`z_{\\rm dec}`.

References
----------
- Field, G. B. (1958), Proc. IRE, 46, 240
  (Excitation of the hydrogen 21-cm line and spin temperature).
- Madau, P., Meiksin, A., & Rees, M. J. (1997), ApJ, 475, 429
  (21-cm tomography of the intergalactic medium at high redshift).
- Furlanetto, S. R., Oh, S. P., & Briggs, F. H. (2006), Phys. Rep., 433, 181,
  Eqs. 26 & 40 (Cosmology at low frequencies: the 21-cm transition and the
  high-redshift Universe).
- Fixsen, D. J. (2009), ApJ, 707, 916
  (CMB monopole temperature :math:`T_{\\rm CMB,0} = 2.72548\\,\\mathrm{K}`).
- Pritchard, J. R., & Loeb, A. (2012), Rep. Prog. Phys., 75, 086901
  (21-cm cosmology in the 21st century).
- Parsons, A. R., Pober, J. C., Aguirre, J. E., Carilli, C. L., Jacobs, D. C.,
  & Moore, D. F. (2012), ApJ, 756, 165
  (Per-baseline delay-spectrum technique for accessing the 21-cm EoR window).
- Liu, A., Parsons, A. R., & Trott, C. M. (2014), Phys. Rev. D, 90, 023018
  (Epoch of reionization window I: mathematical formalism).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "DEFAULT_OMEGA_B_H2",
    "DEFAULT_OMEGA_M_H2",
    "DEFAULT_T_CMB0_K",
    "DEFAULT_Z_DECOUPLE",
    "FURLANETTO06_OMEGA_B_H2_REF",
    "FURLANETTO06_OMEGA_M_H2_REF",
    "FURLANETTO06_ONE_PLUS_Z_REF",
    "FURLANETTO06_TB_PREFACTOR_MK",
    "HI_21CM_REST_FREQ_MHZ",
    "SPEED_OF_LIGHT_KMS",
    "WF_COUPLING_PREFACTOR",
    "DelayWedgeGeometry",
    "EoR21cmState",
    "adiabatic_igm_gas_temp_k",
    "build_delay_wedge_geometry",
    "delay_spectrum_horizon_slope",
    "differential_brightness_temp_mk",
    "evaluate_eor_21cm_state",
    "hi_21cm_observed_freq_mhz",
    "redshift_from_hi_21cm_freq_mhz",
    "spin_temperature_k",
    "wouthuysen_field_coupling_x_alpha",
]

#: Rest-frame HI 21-cm hyperfine transition frequency [MHz].
HI_21CM_REST_FREQ_MHZ: float = 1420.40575177

#: Speed of light in vacuum [km s^-1] (exact SI definition).
SPEED_OF_LIGHT_KMS: float = 299792.458

#: Present-day CMB monopole temperature T_CMB,0 [K] (Fixsen 2009).
DEFAULT_T_CMB0_K: float = 2.72548

#: Planck 2018 baryon physical density parameter Omega_b h^2.
DEFAULT_OMEGA_B_H2: float = 0.02242

#: Planck 2018 total matter physical density parameter Omega_m h^2.
DEFAULT_OMEGA_M_H2: float = 0.1424

#: Canonical Compton thermal decoupling redshift z_dec after recombination.
DEFAULT_Z_DECOUPLE: float = 150.0

#: Furlanetto, Oh & Briggs (2006, Eq. 26) brightness temperature prefactor [mK].
FURLANETTO06_TB_PREFACTOR_MK: float = 27.0

#: Furlanetto, Oh & Briggs (2006, Eq. 26) reference Omega_b h^2.
FURLANETTO06_OMEGA_B_H2_REF: float = 0.023

#: Furlanetto, Oh & Briggs (2006, Eq. 26) reference Omega_m h^2.
FURLANETTO06_OMEGA_M_H2_REF: float = 0.15

#: Furlanetto, Oh & Briggs (2006, Eq. 26) reference (1 + z).
FURLANETTO06_ONE_PLUS_Z_REF: float = 10.0

#: Furlanetto et al. (2006, Eq. 40) Wouthuysen-Field coupling prefactor
#: [cm^2 s Hz sr].
WF_COUPLING_PREFACTOR: float = 1.81e11


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(
            f"{name} must be a finite real number, got {type(value).__name__}"
        )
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


def _validate_overdensity(value: float, name: str = "overdensity_delta") -> float:
    out = _require_finite_float(value, name)
    if out < -1.0:
        raise ValueError(f"{name} must be >= -1, got {value!r}")
    return out


@dataclass(frozen=True)
class EoR21cmState:
    """Snapshot of the global or local 21-cm signal at a given redshift.

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    observed_freq_mhz : float
        Redshifted HI 21-cm observing frequency [MHz].
    t_cmb_k : float
        CMB temperature :math:`T_{\\rm CMB}(z) = T_{\\rm CMB,0}(1 + z)` [K].
    t_kinetic_k : float
        IGM kinetic gas temperature :math:`T_K` [K].
    t_color_k : float
        Ly\\alpha color temperature :math:`T_c` [K].
    t_spin_k : float
        21-cm spin temperature :math:`T_S` [K].
    x_hi : float
        Neutral hydrogen fraction :math:`x_{\\rm HI} \\in [0, 1]`.
    x_coll : float
        Collisional coupling coefficient :math:`x_c \\ge 0`.
    x_alpha : float
        Wouthuysen-Field Ly\\alpha coupling coefficient :math:`x_\\alpha \\ge 0`.
    overdensity_delta : float
        Baryon overdensity :math:`\\delta = \\rho_b / \\bar{\\rho}_b - 1 \\ge -1`.
    delta_tb_mk : float
        Differential 21-cm brightness temperature :math:`\\delta T_b` [mK].
    """

    redshift: float
    observed_freq_mhz: float
    t_cmb_k: float
    t_kinetic_k: float
    t_color_k: float
    t_spin_k: float
    x_hi: float
    x_coll: float
    x_alpha: float
    overdensity_delta: float
    delta_tb_mk: float

    def __post_init__(self) -> None:
        _validate_non_negative(self.redshift, "redshift")
        _validate_positive(self.observed_freq_mhz, "observed_freq_mhz")
        _validate_positive(self.t_cmb_k, "t_cmb_k")
        _validate_positive(self.t_kinetic_k, "t_kinetic_k")
        _validate_positive(self.t_color_k, "t_color_k")
        _validate_positive(self.t_spin_k, "t_spin_k")
        _validate_unit_interval(self.x_hi, "x_hi")
        _validate_non_negative(self.x_coll, "x_coll")
        _validate_non_negative(self.x_alpha, "x_alpha")
        _validate_overdensity(self.overdensity_delta, "overdensity_delta")
        _require_finite_float(self.delta_tb_mk, "delta_tb_mk")


@dataclass(frozen=True)
class DelayWedgeGeometry:
    """Interferometric 21-cm delay-spectrum foreground wedge geometry.

    Encapsulates the horizon and primary-beam foreground wedge slopes in
    cylindrical Fourier space :math:`(k_\\perp, k_\\parallel)` following
    Parsons et al. (2012) and Liu et al. (2014).

    Attributes
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    observed_freq_mhz : float
        Redshifted HI 21-cm observing frequency [MHz].
    d_comoving_mpc : float
        Transverse comoving distance :math:`D_c(z)` [Mpc].
    h_z_kms_mpc : float
        Hubble parameter :math:`H(z)` [km s^-1 Mpc^-1].
    horizon_slope : float
        Dimensionless horizon wedge slope
        :math:`m_{\\rm hor} = D_c(z) H(z) / [c (1 + z)]`.
    beam_slope : float
        Dimensionless primary-beam wedge slope
        :math:`m_{\\rm beam} = m_{\\rm hor} \\sin(\\theta_0)`.
    """

    redshift: float
    observed_freq_mhz: float
    d_comoving_mpc: float
    h_z_kms_mpc: float
    horizon_slope: float
    beam_slope: float

    def __post_init__(self) -> None:
        _validate_non_negative(self.redshift, "redshift")
        _validate_positive(self.observed_freq_mhz, "observed_freq_mhz")
        _validate_positive(self.d_comoving_mpc, "d_comoving_mpc")
        _validate_positive(self.h_z_kms_mpc, "h_z_kms_mpc")
        _validate_positive(self.horizon_slope, "horizon_slope")
        _validate_non_negative(self.beam_slope, "beam_slope")

    def k_parallel_horizon(self, k_perp: float) -> float:
        """Return the horizon wedge boundary :math:`k_\\parallel = m_{\\rm hor} k_\\perp`.

        Parameters
        ----------
        k_perp : float
            Perpendicular comoving wavenumber :math:`k_\\perp \\ge 0`
            (same units as the returned :math:`k_\\parallel`, e.g. Mpc^-1).

        Returns
        -------
        float
            Horizon foreground boundary :math:`k_{\\parallel,\\rm hor}`.
        """
        kp = _validate_non_negative(k_perp, "k_perp")
        out = self.horizon_slope * kp
        if not math.isfinite(out):
            raise ValueError(f"k_parallel_horizon overflowed for k_perp={k_perp!r}")
        return out

    def is_in_eor_window(
        self,
        k_perp: float,
        k_parallel: float,
        *,
        k_parallel_buffer: float = 0.0,
    ) -> bool:
        """Check whether a Fourier mode lies cleanly above the horizon wedge.

        Parameters
        ----------
        k_perp : float
            Perpendicular wavenumber :math:`k_\\perp \\ge 0`.
        k_parallel : float
            Line-of-sight wavenumber :math:`k_\\parallel \\ge 0`.
        k_parallel_buffer : float, optional
            Additive chromaticity buffer :math:`\\Delta k_\\parallel \\ge 0`
            above the horizon line (default ``0.0``).

        Returns
        -------
        bool
            ``True`` if :math:`k_\\parallel > m_{\\rm hor} k_\\perp + \\Delta k_\\parallel`.
        """
        kp = _validate_non_negative(k_perp, "k_perp")
        kl = _validate_non_negative(k_parallel, "k_parallel")
        buf = _validate_non_negative(k_parallel_buffer, "k_parallel_buffer")
        threshold = self.horizon_slope * kp + buf
        if not math.isfinite(threshold):
            raise ValueError("wedge threshold overflowed IEEE-754 float64")
        return kl > threshold


def hi_21cm_observed_freq_mhz(redshift: float) -> float:
    """Compute the redshifted HI 21-cm observing frequency in MHz.

    Evaluates the exact cosmological redshift scaling of the 21-cm hyperfine
    transition:

    .. math::

        \\nu_{\\rm obs}(z) = \\frac{1420.40575177}{1 + z}\\,\\mathrm{MHz}

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.

    Returns
    -------
    float
        Observed frequency :math:`\\nu_{\\rm obs}` in MHz.
    """
    z = _validate_non_negative(redshift, "redshift")
    return HI_21CM_REST_FREQ_MHZ / (1.0 + z)


def redshift_from_hi_21cm_freq_mhz(freq_mhz: float) -> float:
    """Compute cosmological redshift from an observed HI 21-cm frequency.

    Exact inverse of :func:`hi_21cm_observed_freq_mhz`:

    .. math::

        z(\\nu_{\\rm obs}) = \\frac{1420.40575177\\,\\mathrm{MHz}}{\\nu_{\\rm obs}} - 1

    Parameters
    ----------
    freq_mhz : float
        Observed HI 21-cm frequency in MHz, satisfying
        :math:`0 < \\nu_{\\rm obs} \\le 1420.40575177`.

    Returns
    -------
    float
        Cosmological redshift :math:`z \\ge 0`.
    """
    nu = _validate_positive(freq_mhz, "freq_mhz")
    if nu > HI_21CM_REST_FREQ_MHZ:
        raise ValueError(
            f"freq_mhz must be <= {HI_21CM_REST_FREQ_MHZ} MHz for z >= 0, got {freq_mhz!r}"
        )
    if nu == HI_21CM_REST_FREQ_MHZ:
        return 0.0
    z = (HI_21CM_REST_FREQ_MHZ / nu) - 1.0
    if not math.isfinite(z):
        raise ValueError(f"redshift overflowed IEEE-754 float64 for freq_mhz={freq_mhz!r}")
    return max(0.0, z)


def spin_temperature_k(
    t_cmb_k: float,
    t_kinetic_k: float,
    x_coll: float,
    x_alpha: float,
    *,
    t_color_k: float | None = None,
) -> float:
    """Compute the 21-cm hyperfine spin temperature :math:`T_S` in Kelvin.

    Evaluates the steady-state radiative, collisional, and Wouthuysen-Field
    coupling relation of Field (1958) and Furlanetto, Oh & Briggs (2006, Eq. 14):

    .. math::

        T_S = \\frac{1 + x_c + x_\\alpha}
                   {T_{\\rm CMB}^{-1} + x_c T_K^{-1} + x_\\alpha T_c^{-1}}

    Parameters
    ----------
    t_cmb_k : float
        CMB radiation temperature :math:`T_{\\rm CMB}(z) > 0` [K].
    t_kinetic_k : float
        IGM kinetic gas temperature :math:`T_K > 0` [K].
    x_coll : float
        Collisional coupling coefficient :math:`x_c \\ge 0`.
    x_alpha : float
        Wouthuysen-Field Ly\\alpha coupling coefficient :math:`x_\\alpha \\ge 0`.
    t_color_k : float or None, optional
        Effective Ly\\alpha color temperature :math:`T_c > 0` [K]. Defaults to
        ``t_kinetic_k`` (the standard thermalized Ly\\alpha limit).

    Returns
    -------
    float
        21-cm spin temperature :math:`T_S` [K], strictly bounded between
        :math:`\\min(T_{\\rm CMB}, T_K, T_c)` and
        :math:`\\max(T_{\\rm CMB}, T_K, T_c)`.
    """
    t_cmb = _validate_positive(t_cmb_k, "t_cmb_k")
    t_k = _validate_positive(t_kinetic_k, "t_kinetic_k")
    xc = _validate_non_negative(x_coll, "x_coll")
    xa = _validate_non_negative(x_alpha, "x_alpha")
    t_c = t_k if t_color_k is None else _validate_positive(t_color_k, "t_color_k")

    if xc == 0.0 and xa == 0.0:
        return t_cmb

    # Normalize weights by max(1, x_c, x_alpha) to prevent overflow at huge coupling.
    scale = max(1.0, xc, xa)
    w_cmb = 1.0 / scale
    w_c = xc / scale
    w_a = xa / scale

    numer = w_cmb + w_c + w_a
    denom = (w_cmb / t_cmb) + (w_c / t_k) + (w_a / t_c)
    if not (math.isfinite(numer) and math.isfinite(denom) and denom > 0.0):
        raise ValueError("spin_temperature_k encountered non-finite intermediate values")

    t_spin = numer / denom
    if not math.isfinite(t_spin):
        raise ValueError("spin_temperature_k overflowed IEEE-754 float64")

    t_low = min(t_cmb, t_k, t_c)
    t_high = max(t_cmb, t_k, t_c)
    return min(max(t_spin, t_low), t_high)


def differential_brightness_temp_mk(
    redshift: float,
    x_hi: float,
    t_spin_k: float,
    *,
    overdensity_delta: float = 0.0,
    omega_b_h2: float = DEFAULT_OMEGA_B_H2,
    omega_m_h2: float = DEFAULT_OMEGA_M_H2,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """Compute the differential 21-cm brightness temperature :math:`\\delta T_b` [mK].

    Evaluates Furlanetto, Oh & Briggs (2006, Phys. Rep., 433, 181, Eq. 26)
    (see also Madau, Meiksin & Rees 1997; Pritchard & Loeb 2012):

    .. math::

        \\delta T_b \\approx 27.0\\, x_{\\rm HI} (1 + \\delta)
        \\left(\\frac{\\Omega_b h^2}{0.023}\\right)
        \\left(\\frac{0.15}{\\Omega_m h^2} \\frac{1 + z}{10}\\right)^{1/2}
        \\left(1 - \\frac{T_{\\rm CMB}(z)}{T_S}\\right)\\,\\mathrm{mK}

    where :math:`T_{\\rm CMB}(z) = T_{\\rm CMB,0}(1 + z)`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    x_hi : float
        Neutral hydrogen fraction :math:`x_{\\rm HI} \\in [0, 1]`.
    t_spin_k : float
        21-cm spin temperature :math:`T_S > 0` [K].
    overdensity_delta : float, optional
        Baryon overdensity :math:`\\delta \\ge -1` (default ``0.0``).
    omega_b_h2 : float, optional
        Physical baryon density :math:`\\Omega_b h^2 > 0` (default ``0.02242``).
    omega_m_h2 : float, optional
        Physical matter density :math:`\\Omega_m h^2 > 0` (default ``0.1424``).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_{\\rm CMB,0} > 0` [K]
        (default ``2.72548``).

    Returns
    -------
    float
        Differential 21-cm brightness temperature :math:`\\delta T_b` in mK.
        Negative in absorption (:math:`T_S < T_{\\rm CMB}`), positive in
        emission (:math:`T_S > T_{\\rm CMB}`), and identically ``0.0`` when
        :math:`T_S == T_{\\rm CMB}(z)`, :math:`x_{\\rm HI} == 0`, or
        :math:`\\delta == -1`.
    """
    z = _validate_non_negative(redshift, "redshift")
    xhi = _validate_unit_interval(x_hi, "x_hi")
    t_s = _validate_positive(t_spin_k, "t_spin_k")
    delta = _validate_overdensity(overdensity_delta, "overdensity_delta")
    ob_h2 = _validate_positive(omega_b_h2, "omega_b_h2")
    om_h2 = _validate_positive(omega_m_h2, "omega_m_h2")
    t_cmb0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    t_cmb_z = t_cmb0 * (1.0 + z)
    if not math.isfinite(t_cmb_z):
        raise ValueError(f"T_CMB(z) overflowed for redshift={redshift!r}")

    if xhi == 0.0 or delta == -1.0 or t_s == t_cmb_z:
        return 0.0

    cosmo_factor = (ob_h2 / FURLANETTO06_OMEGA_B_H2_REF) * math.sqrt(
        (FURLANETTO06_OMEGA_M_H2_REF / om_h2)
        * ((1.0 + z) / FURLANETTO06_ONE_PLUS_Z_REF)
    )
    spin_contrast = 1.0 - (t_cmb_z / t_s)
    dt_b = FURLANETTO06_TB_PREFACTOR_MK * xhi * (1.0 + delta) * cosmo_factor * spin_contrast
    if not math.isfinite(dt_b):
        raise ValueError("differential_brightness_temp_mk overflowed IEEE-754 float64")
    return dt_b


def wouthuysen_field_coupling_x_alpha(
    j_alpha_cgs: float,
    redshift: float,
    *,
    s_alpha: float = 1.0,
) -> float:
    """Compute the Wouthuysen-Field Ly\\alpha coupling coefficient :math:`x_\\alpha`.

    Evaluates Furlanetto, Oh & Briggs (2006, Phys. Rep., 433, 181, Eq. 40):

    .. math::

        x_\\alpha = 1.81 \\times 10^{11} (1 + z)^{-1} S_\\alpha J_\\alpha

    Parameters
    ----------
    j_alpha_cgs : float
        Background Ly\\alpha proper specific intensity :math:`J_\\alpha \\ge 0`
        in :math:`\\mathrm{cm^{-2}\\,s^{-1}\\,Hz^{-1}\\,sr^{-1}}`.
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    s_alpha : float, optional
        Dimensionless Ly\\alpha spectral distortion correction factor
        :math:`S_\\alpha > 0` (order unity; default ``1.0``).

    Returns
    -------
    float
        Dimensionless Wouthuysen-Field coupling coefficient :math:`x_\\alpha \\ge 0`.
    """
    j_a = _validate_non_negative(j_alpha_cgs, "j_alpha_cgs")
    z = _validate_non_negative(redshift, "redshift")
    s_a = _validate_positive(s_alpha, "s_alpha")
    if j_a == 0.0:
        return 0.0
    x_a = WF_COUPLING_PREFACTOR * s_a * j_a / (1.0 + z)
    if not math.isfinite(x_a):
        raise ValueError("wouthuysen_field_coupling_x_alpha overflowed IEEE-754 float64")
    return x_a


def delay_spectrum_horizon_slope(
    redshift: float,
    d_comoving_mpc: float,
    h_z_kms_mpc: float,
) -> float:
    """Compute the 21-cm delay-spectrum foreground horizon wedge slope.

    Evaluates the dimensionless horizon limit in cylindrical Fourier space
    :math:`(k_\\perp, k_\\parallel)` from Parsons et al. (2012, ApJ, 756, 165)
    and Liu, Parsons & Trott (2014, Phys. Rev. D, 90, 023018):

    .. math::

        m_{\\rm hor} = \\frac{k_\\parallel}{k_\\perp}
                     = \\frac{D_c(z)\\, H(z)}{c\\,(1 + z)}

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    d_comoving_mpc : float
        Transverse comoving distance :math:`D_c(z) > 0` [Mpc].
    h_z_kms_mpc : float
        Hubble parameter :math:`H(z) > 0` [km s^-1 Mpc^-1].

    Returns
    -------
    float
        Dimensionless horizon wedge slope :math:`m_{\\rm hor} > 0`.
    """
    z = _validate_non_negative(redshift, "redshift")
    d_c = _validate_positive(d_comoving_mpc, "d_comoving_mpc")
    h_z = _validate_positive(h_z_kms_mpc, "h_z_kms_mpc")
    denom = SPEED_OF_LIGHT_KMS * (1.0 + z)
    slope = (d_c * h_z) / denom
    if not math.isfinite(slope) or slope <= 0.0:
        raise ValueError("delay_spectrum_horizon_slope overflowed or underflowed")
    return slope


def adiabatic_igm_gas_temp_k(
    redshift: float,
    *,
    z_decouple: float = DEFAULT_Z_DECOUPLE,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> float:
    """Compute the post-recombination adiabatically cooling IGM gas temperature.

    Before Compton thermal decoupling (:math:`z > z_{\\rm dec}`), residual free
    electrons lock the IGM kinetic temperature to the CMB,
    :math:`T_K(z) = T_{\\rm CMB,0}(1 + z)`. After decoupling
    (:math:`z \\le z_{\\rm dec}`), the gas cools adiabatically as
    :math:`(1 + z)^2` (Pritchard & Loeb 2012, Sec. 2.2):

    .. math::

        T_K(z) = \\begin{cases}
            T_{\\rm CMB,0}\\,(1 + z), & z > z_{\\rm dec}, \\\\
            T_{\\rm CMB,0}\\,\\dfrac{(1 + z)^2}{1 + z_{\\rm dec}}, & z \\le z_{\\rm dec}.
        \\end{cases}

    Continuous at :math:`z = z_{\\rm dec}`.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    z_decouple : float, optional
        Thermal decoupling redshift :math:`z_{\\rm dec} \\ge 0` (default ``150.0``).
    t_cmb0_k : float, optional
        Present-day CMB temperature :math:`T_{\\rm CMB,0} > 0` [K]
        (default ``2.72548``).

    Returns
    -------
    float
        Adiabatic IGM kinetic gas temperature :math:`T_K(z)` [K].
    """
    z = _validate_non_negative(redshift, "redshift")
    z_dec = _validate_non_negative(z_decouple, "z_decouple")
    t_cmb0 = _validate_positive(t_cmb0_k, "t_cmb0_k")

    one_plus_z = 1.0 + z
    if z > z_dec:
        t_k = t_cmb0 * one_plus_z
    else:
        t_k = t_cmb0 * (one_plus_z * one_plus_z) / (1.0 + z_dec)

    if not math.isfinite(t_k) or t_k <= 0.0:
        raise ValueError(f"adiabatic_igm_gas_temp_k overflowed for redshift={redshift!r}")
    return t_k


def evaluate_eor_21cm_state(
    redshift: float,
    x_hi: float,
    t_kinetic_k: float,
    x_coll: float,
    x_alpha: float,
    *,
    t_color_k: float | None = None,
    overdensity_delta: float = 0.0,
    omega_b_h2: float = DEFAULT_OMEGA_B_H2,
    omega_m_h2: float = DEFAULT_OMEGA_M_H2,
    t_cmb0_k: float = DEFAULT_T_CMB0_K,
) -> EoR21cmState:
    """Evaluate a self-consistent :class:`EoR21cmState` at a given redshift.

    Computes the observed 21-cm frequency, CMB temperature, spin temperature,
    and differential brightness temperature from the supplied IGM state.
    """
    z = _validate_non_negative(redshift, "redshift")
    t_cmb0 = _validate_positive(t_cmb0_k, "t_cmb0_k")
    t_cmb_z = t_cmb0 * (1.0 + z)
    if not math.isfinite(t_cmb_z):
        raise ValueError(f"T_CMB(z) overflowed for redshift={redshift!r}")

    t_k = _validate_positive(t_kinetic_k, "t_kinetic_k")
    t_c = t_k if t_color_k is None else _validate_positive(t_color_k, "t_color_k")
    xc = _validate_non_negative(x_coll, "x_coll")
    xa = _validate_non_negative(x_alpha, "x_alpha")
    xhi = _validate_unit_interval(x_hi, "x_hi")
    delta = _validate_overdensity(overdensity_delta, "overdensity_delta")

    obs_freq = hi_21cm_observed_freq_mhz(z)
    t_s = spin_temperature_k(t_cmb_z, t_k, xc, xa, t_color_k=t_c)
    dt_b = differential_brightness_temp_mk(
        z,
        xhi,
        t_s,
        overdensity_delta=delta,
        omega_b_h2=omega_b_h2,
        omega_m_h2=omega_m_h2,
        t_cmb0_k=t_cmb0,
    )
    return EoR21cmState(
        redshift=z,
        observed_freq_mhz=obs_freq,
        t_cmb_k=t_cmb_z,
        t_kinetic_k=t_k,
        t_color_k=t_c,
        t_spin_k=t_s,
        x_hi=xhi,
        x_coll=xc,
        x_alpha=xa,
        overdensity_delta=delta,
        delta_tb_mk=dt_b,
    )


def build_delay_wedge_geometry(
    redshift: float,
    d_comoving_mpc: float,
    h_z_kms_mpc: float,
    *,
    beam_angle_rad: float = math.pi / 2.0,
) -> DelayWedgeGeometry:
    """Build a :class:`DelayWedgeGeometry` for a given redshift and beam angle.

    Parameters
    ----------
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    d_comoving_mpc : float
        Transverse comoving distance :math:`D_c(z) > 0` [Mpc].
    h_z_kms_mpc : float
        Hubble parameter :math:`H(z) > 0` [km s^-1 Mpc^-1].
    beam_angle_rad : float, optional
        Primary-beam angle from zenith :math:`\\theta_0 \\in [0, \\pi/2]`
        [radians]. Defaults to :math:`\\pi/2` (horizon limit).

    Returns
    -------
    DelayWedgeGeometry
        Frozen dataclass containing the horizon and primary-beam wedge slopes.
    """
    theta = _require_finite_float(beam_angle_rad, "beam_angle_rad")
    if theta < 0.0 or theta > math.pi / 2.0:
        raise ValueError(
            f"beam_angle_rad must lie in [0, pi/2], got {beam_angle_rad!r}"
        )
    obs_freq = hi_21cm_observed_freq_mhz(redshift)
    m_hor = delay_spectrum_horizon_slope(redshift, d_comoving_mpc, h_z_kms_mpc)
    m_beam = m_hor * math.sin(theta)
    return DelayWedgeGeometry(
        redshift=float(redshift),
        observed_freq_mhz=obs_freq,
        d_comoving_mpc=float(d_comoving_mpc),
        h_z_kms_mpc=float(h_z_kms_mpc),
        horizon_slope=m_hor,
        beam_slope=m_beam,
    )
