"""Pure-Python circumgalactic medium (CGM) radial profiles and covering-fraction statistics.

Zero-dependency, offline utilities implementing canonical empirical and
analytic circumgalactic medium (CGM) scaling relations, radial density and
projected column-density profiles, halo virial thermodynamics, and binomial
covering-fraction confidence intervals without requiring ``astropy`` or
``scipy``:

* **Luminosity-scaled Mg II** :math:`\\lambda 2796` **equivalent width profile**
  :math:`W_r(b, L_B)` (Chen et al. 2010, ApJ, 714, 1521; see also Tumlinson,
  Peeples & Werk 2017, ARA&A, 55, 389).
* **Empirical COS-Halos cool CGM hydrogen density profile** :math:`n_H(r / R_{\\mathrm{vir}})`
  (Werk et al. 2014, ApJ, 792, 8).
* **Hydrostatic** :math:`\\beta` **-model hot CGM/corona density** :math:`n(r)`
  **and exact analytic Abel-projected column density** :math:`N(b)`
  (Cavaliere & Fusco-Femiano 1976, A&A, 49, 137; Miller & Bregman 2015, ApJ,
  800, 14; Stern et al. 2019, MNRAS, 488, 2549).
* **Self-consistent halo virial temperature** :math:`T_{\\mathrm{vir}}(M_{\\mathrm{halo}}, z)`
  from the flat :math:`\\Lambda`CDM critical density :math:`\\rho_{\\mathrm{crit}}(z)`
  (Planck Collaboration VI 2020, A&A, 641, A6).
* **Wilson score binomial covering-fraction interval** (Wilson 1927, JASA, 22,
  209) with well-behaved non-zero error bounds at :math:`n_{\\mathrm{det}} = 0`
  and :math:`n_{\\mathrm{det}} = n_{\\mathrm{total}}`.

All physical constants follow CODATA 2018 / SI 2019 and IAU 2012/2015
conventions, matching ``cgs_client.cosmology_utils`` and ``cgs_client.units``.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "AU_CM",
    "BETA_COLUMN_PROJECTION_MIN",
    "CHEN10_DEFAULT_ALPHA_B",
    "CHEN10_DEFAULT_LOG10_W0",
    "CHEN10_DEFAULT_LUMINOSITY_SLOPE",
    "CHEN10_PIVOT_B_KPC",
    "DEFAULT_DELTA_VIR",
    "DEFAULT_H0_KMS_MPC",
    "DEFAULT_MU_IONIZED",
    "DEFAULT_OMEGA_LAMBDA",
    "DEFAULT_OMEGA_M",
    "G_KPC_KMS2_MSUN",
    "KPC_CM",
    "MP_OVER_2KB_K_PER_KMS2",
    "PC_CM",
    "WERK14_DEFAULT_BETA_SLOPE",
    "WERK14_DEFAULT_N0_CM3",
    "WERK14_PIVOT_R_OVER_RVIR",
    "BetaModelProfile",
    "CoveringFractionInterval",
    "VirialHaloState",
    "beta_model_column_density_cm2",
    "beta_model_gas_density_cm3",
    "cgm_virial_temperature_k",
    "chen10_mgii_ew_angstrom",
    "covering_fraction_wilson",
    "werk14_cool_cgm_nh_cm3",
]

#: Exact astronomical unit [cm] (IAU 2012 Resolution B2).
AU_CM: float = 1.495_978_707e13

#: Parsec [cm] defined as (648000 / pi) au (IAU 2015 Resolution B2).
PC_CM: float = (648_000.0 / math.pi) * AU_CM

#: Kiloparsec [cm] (10^3 pc).
KPC_CM: float = 1.0e3 * PC_CM

#: Gravitational constant G in kpc (km/s)^2 Msun^-1 (IAU 2015 / CODATA 2018).
G_KPC_KMS2_MSUN: float = 4.300_917_270_036_28e-6

#: Conversion factor m_p / (2 k_B) in K / (km/s)^2 (CODATA 2018 / SI 2019).
MP_OVER_2KB_K_PER_KMS2: float = (1.672_621_923_69e-24 * 1.0e10) / (2.0 * 1.380_649e-16)

#: Default Planck 2018 Hubble constant [km/s/Mpc] (TT,TE,EE+lowE+lensing+BAO).
DEFAULT_H0_KMS_MPC: float = 67.66

#: Default Planck 2018 matter density parameter.
DEFAULT_OMEGA_M: float = 0.3111

#: Default Planck 2018 dark-energy density parameter (1 - Omega_m).
DEFAULT_OMEGA_LAMBDA: float = 0.6889

#: Mean molecular weight for fully ionized primordial gas (X=0.76, Y=0.24).
DEFAULT_MU_IONIZED: float = 0.59

#: Standard spherical overdensity threshold relative to rho_crit(z).
DEFAULT_DELTA_VIR: float = 200.0

#: Pivot impact parameter [kpc] for the Chen et al. (2010) Mg II EW relation.
CHEN10_PIVOT_B_KPC: float = 25.0

#: Hubble parameter h = H_0 / (100 km/s/Mpc) adopted by Chen et al. (2010, ApJ, 714, 1521).
_CHEN10_H: float = 0.7

#: Default radial power-law slope alpha_b in Chen et al. (2010, ApJ, 714, 1521, Sec. 5.2) joint fit.
CHEN10_DEFAULT_ALPHA_B: float = -1.52

#: Default B-band luminosity scaling slope gamma_L = -2.5 * (-0.20) in Chen et al. (2010, Sec. 5.2).
CHEN10_DEFAULT_LUMINOSITY_SLOPE: float = 0.50

#: Default log10(W_0 / Angstrom) at b = 25 kpc (rho = 17.5 h^-1 kpc) and L_B = L_B*,
#: converted from log10(W_r) = -1.52 log10(rho / h^-1 kpc) - 0.20 (M_B - M_B*) + 1.88 (h = 0.7).
CHEN10_DEFAULT_LOG10_W0: float = 1.88 + CHEN10_DEFAULT_ALPHA_B * math.log10(
    _CHEN10_H * CHEN10_PIVOT_B_KPC
)

#: Pivot normalized radius r / R_vir for the Werk et al. (2014) cool CGM profile.
WERK14_PIVOT_R_OVER_RVIR: float = 0.25

#: Default cool CGM radial density slope beta in Werk et al. (2014, ApJ, 792, 8).
WERK14_DEFAULT_BETA_SLOPE: float = -0.8

#: Default cool CGM hydrogen number density at 0.25 R_vir [cm^-3], converted from
#: n_H(r) = 10^(-4.2) * (r / R_vir)^(-0.8) cm^-3 (Werk et al. 2014, ApJ, 792, 8, abstract).
WERK14_DEFAULT_N0_CM3: float = math.pow(10.0, -4.2) * math.pow(
    WERK14_PIVOT_R_OVER_RVIR,
    WERK14_DEFAULT_BETA_SLOPE,
)

#: Minimum beta (> 1/3) required for convergence of the Abel column-density integral.
BETA_COLUMN_PROJECTION_MIN: float = 1.0 / 3.0

#: Flatness tolerance |Omega_m + Omega_Lambda - 1| matching cgs_client.cosmology_utils.
_FLATNESS_TOL: float = 1.0e-3


# ---------------------------------------------------------------------------
# Input validation helpers
# ---------------------------------------------------------------------------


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


def _require_exact_int(value: Any, name: str) -> int:
    if _is_bool_like(value) or not isinstance(value, int):
        raise ValueError(f"{name} must be an integer (not bool), got {type(value).__name__}")
    return value


def _require_finite_result(value: float, context: str) -> float:
    if not math.isfinite(value):
        raise OverflowError(f"{context} overflowed finite float range")
    return value


def _log1p_square(u: float) -> float:
    """Compute ln(1 + u^2) accurately for small u and without overflow for large u."""
    if u <= 1.0:
        return math.log1p(u * u)
    return 2.0 * math.log(math.hypot(1.0, u))


def _validate_flat_cosmology(
    h0_kms_mpc: float,
    omega_m: float,
    omega_lambda: float,
) -> tuple[float, float, float]:
    h0 = _validate_positive(h0_kms_mpc, "h0_kms_mpc")
    om = _validate_non_negative(omega_m, "omega_m")
    ol = _validate_non_negative(omega_lambda, "omega_lambda")
    if om + ol <= 0.0:
        raise ValueError("omega_m + omega_lambda must be strictly positive")
    if abs((om + ol) - 1.0) > _FLATNESS_TOL:
        raise ValueError(
            f"flat Lambda-CDM requires |omega_m + omega_lambda - 1| <= {_FLATNESS_TOL:g}, "
            f"got omega_m={om!r}, omega_lambda={ol!r} (sum={om + ol!r})"
        )
    return h0, om, ol


def _virial_kinematics(
    m_halo_msun: float,
    redshift: float,
    delta_vir: float,
    h0_kms_mpc: float,
    omega_m: float,
    omega_lambda: float,
) -> tuple[float, float]:
    """Compute (R_vir [kpc], V_vir [km/s]) from rho_crit(z) in flat Lambda-CDM."""
    mass = _validate_positive(m_halo_msun, "m_halo_msun")
    z = _validate_non_negative(redshift, "redshift")
    delta = _validate_positive(delta_vir, "delta_vir")
    h0, om, ol = _validate_flat_cosmology(h0_kms_mpc, omega_m, omega_lambda)

    zp1 = 1.0 + z
    ez = math.sqrt(om * zp1 * zp1 * zp1 + ol)
    h_kms_kpc = h0 * ez * 1.0e-3
    rho_crit_msun_kpc3 = (3.0 * h_kms_kpc * h_kms_kpc) / (8.0 * math.pi * G_KPC_KMS2_MSUN)
    r_vir_kpc = math.pow((3.0 * mass) / (4.0 * math.pi * delta * rho_crit_msun_kpc3), 1.0 / 3.0)
    v_vir_kms = math.sqrt((G_KPC_KMS2_MSUN * mass) / r_vir_kpc)
    return r_vir_kpc, v_vir_kms


# ---------------------------------------------------------------------------
# Frozen dataclasses
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class BetaModelProfile:
    """Immutable hydrostatic :math:`\\beta`-model hot CGM/corona density profile.

    Represents a spherical gas distribution
    :math:`n(r) = n_0 [1 + (r / r_c)^2]^{-3\\beta/2}`
    (Cavaliere & Fusco-Femiano 1976, A&A, 49, 137; Miller & Bregman 2015,
    ApJ, 800, 14).

    Attributes
    ----------
    n0_cm3 : float
        Central gas number density :math:`n_0 > 0` [:math:`\\mathrm{cm}^{-3}`].
    r_core_kpc : float
        Core radius :math:`r_c > 0` [kpc].
    beta : float
        Outer power-law slope parameter :math:`\\beta > 0` (default ``0.5``;
        Abel column-density projection requires :math:`\\beta > 1/3`).
    """

    n0_cm3: float
    r_core_kpc: float
    beta: float = 0.5

    def __post_init__(self) -> None:
        object.__setattr__(self, "n0_cm3", _validate_positive(self.n0_cm3, "n0_cm3"))
        object.__setattr__(self, "r_core_kpc", _validate_positive(self.r_core_kpc, "r_core_kpc"))
        object.__setattr__(self, "beta", _validate_positive(self.beta, "beta"))

    def density_cm3(self, r_kpc: float) -> float:
        """Evaluate 3D gas number density :math:`n(r)` [:math:`\\mathrm{cm}^{-3}`]."""
        return beta_model_gas_density_cm3(
            r_kpc,
            self.n0_cm3,
            self.r_core_kpc,
            beta=self.beta,
        )

    def column_density_cm2(self, impact_param_kpc: float) -> float:
        """Evaluate Abel-projected column density :math:`N(b)` [:math:`\\mathrm{cm}^{-2}`]."""
        return beta_model_column_density_cm2(
            impact_param_kpc,
            self.n0_cm3,
            self.r_core_kpc,
            beta=self.beta,
        )


@dataclass(frozen=True)
class CoveringFractionInterval:
    """Immutable Wilson (1927) binomial score interval for absorber covering fraction.

    Attributes
    ----------
    n_detected : int
        Number of sightlines with absorber detections (:math:`0 \\le n_{\\mathrm{det}} \\le n_{\\mathrm{tot}}`).
    n_total : int
        Total number of sightlines (:math:`n_{\\mathrm{tot}} \\ge 1`).
    z_score : float
        Normal quantile :math:`z > 0` (``1.0`` for ~68.3% 1-sigma, ``1.959964`` for 95%).
    f_cov : float
        Maximum-likelihood covering fraction :math:`\\hat{f}_{\\mathrm{cov}} = n_{\\mathrm{det}} / n_{\\mathrm{tot}}`.
    lower : float
        Lower Wilson score bound in :math:`[0, 1]`.
    upper : float
        Upper Wilson score bound in :math:`[0, 1]`.
    """

    n_detected: int
    n_total: int
    z_score: float
    f_cov: float
    lower: float
    upper: float

    def __post_init__(self) -> None:
        n_det = _require_exact_int(self.n_detected, "n_detected")
        n_tot = _require_exact_int(self.n_total, "n_total")
        if n_tot < 1:
            raise ValueError(f"n_total must be >= 1, got {n_tot!r}")
        if n_det < 0 or n_det > n_tot:
            raise ValueError(f"n_detected must satisfy 0 <= n_detected <= n_total, got {n_det!r} / {n_tot!r}")
        z = _validate_positive(self.z_score, "z_score")
        f_cov = _validate_non_negative(self.f_cov, "f_cov")
        lower = _validate_non_negative(self.lower, "lower")
        upper = _validate_non_negative(self.upper, "upper")
        if not (0.0 <= lower <= f_cov <= upper <= 1.0):
            raise ValueError(
                f"expected 0 <= lower <= f_cov <= upper <= 1, got lower={lower!r}, f_cov={f_cov!r}, upper={upper!r}"
            )
        object.__setattr__(self, "n_detected", n_det)
        object.__setattr__(self, "n_total", n_tot)
        object.__setattr__(self, "z_score", z)
        object.__setattr__(self, "f_cov", f_cov)
        object.__setattr__(self, "lower", lower)
        object.__setattr__(self, "upper", upper)

    @classmethod
    def from_counts(
        cls,
        n_detected: int,
        n_total: int,
        *,
        z_score: float = 1.0,
    ) -> CoveringFractionInterval:
        """Construct a ``CoveringFractionInterval`` directly from sightline counts."""
        f_cov, lower, upper = covering_fraction_wilson(n_detected, n_total, z_score=z_score)
        return cls(
            n_detected=n_detected,
            n_total=n_total,
            z_score=z_score,
            f_cov=f_cov,
            lower=lower,
            upper=upper,
        )

    @property
    def err_low(self) -> float:
        """Lower asymmetric error bar :math:`f_{\\mathrm{cov}} - \\mathrm{lower} \\ge 0`."""
        return self.f_cov - self.lower

    @property
    def err_high(self) -> float:
        """Upper asymmetric error bar :math:`\\mathrm{upper} - f_{\\mathrm{cov}} \\ge 0`."""
        return self.upper - self.f_cov


@dataclass(frozen=True)
class VirialHaloState:
    """Immutable self-consistent dark-matter halo virial state at redshift :math:`z`.

    Attributes
    ----------
    m_halo_msun : float
        Halo mass :math:`M_{\\mathrm{halo}} > 0` [:math:`M_\\odot`].
    redshift : float
        Cosmological redshift :math:`z \\ge 0`.
    r_vir_kpc : float
        Virial radius :math:`R_{\\mathrm{vir}}` [kpc].
    v_vir_kms : float
        Circular virial velocity :math:`V_{\\mathrm{vir}} = \\sqrt{G M_{\\mathrm{halo}} / R_{\\mathrm{vir}}}` [km/s].
    t_vir_k : float
        Virial temperature :math:`T_{\\mathrm{vir}} = \\mu m_p V_{\\mathrm{vir}}^2 / (2 k_B)` [K].
    delta_vir : float
        Spherical overdensity threshold :math:`\\Delta_{\\mathrm{vir}}` relative to :math:`\\rho_{\\mathrm{crit}}(z)`.
    mu : float
        Mean molecular weight :math:`\\mu`.
    """

    m_halo_msun: float
    redshift: float
    r_vir_kpc: float
    v_vir_kms: float
    t_vir_k: float
    delta_vir: float = DEFAULT_DELTA_VIR
    mu: float = DEFAULT_MU_IONIZED

    def __post_init__(self) -> None:
        object.__setattr__(self, "m_halo_msun", _validate_positive(self.m_halo_msun, "m_halo_msun"))
        object.__setattr__(self, "redshift", _validate_non_negative(self.redshift, "redshift"))
        object.__setattr__(self, "r_vir_kpc", _validate_positive(self.r_vir_kpc, "r_vir_kpc"))
        object.__setattr__(self, "v_vir_kms", _validate_positive(self.v_vir_kms, "v_vir_kms"))
        object.__setattr__(self, "t_vir_k", _validate_positive(self.t_vir_k, "t_vir_k"))
        object.__setattr__(self, "delta_vir", _validate_positive(self.delta_vir, "delta_vir"))
        object.__setattr__(self, "mu", _validate_positive(self.mu, "mu"))

    @classmethod
    def from_halo_mass(
        cls,
        m_halo_msun: float,
        redshift: float = 0.0,
        *,
        mu: float = DEFAULT_MU_IONIZED,
        delta_vir: float = DEFAULT_DELTA_VIR,
        h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
        omega_m: float = DEFAULT_OMEGA_M,
        omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
    ) -> VirialHaloState:
        """Compute a self-consistent ``VirialHaloState`` from halo mass and redshift."""
        mu_val = _validate_positive(mu, "mu")
        r_vir_kpc, v_vir_kms = _virial_kinematics(
            m_halo_msun,
            redshift,
            delta_vir,
            h0_kms_mpc,
            omega_m,
            omega_lambda,
        )
        t_vir_k = _require_finite_result(
            mu_val * MP_OVER_2KB_K_PER_KMS2 * v_vir_kms * v_vir_kms,
            "cgm_virial_temperature_k",
        )
        return cls(
            m_halo_msun=float(m_halo_msun),
            redshift=float(redshift),
            r_vir_kpc=r_vir_kpc,
            v_vir_kms=v_vir_kms,
            t_vir_k=t_vir_k,
            delta_vir=float(delta_vir),
            mu=mu_val,
        )


# ---------------------------------------------------------------------------
# Empirical & analytic CGM radial profiles
# ---------------------------------------------------------------------------


def chen10_mgii_ew_angstrom(
    impact_param_kpc: float,
    *,
    b_lstar_ratio: float = 1.0,
    alpha_b: float = CHEN10_DEFAULT_ALPHA_B,
    log10_w0: float = CHEN10_DEFAULT_LOG10_W0,
    luminosity_slope: float = CHEN10_DEFAULT_LUMINOSITY_SLOPE,
) -> float:
    """Chen et al. (2010) luminosity-scaled Mg II :math:`\\lambda 2796` rest-frame EW.

    Evaluates the empirical power-law anti-correlation between Mg II
    :math:`\\lambda 2796` rest-frame equivalent width :math:`W_r(2796)` and
    projected galactocentric impact parameter :math:`b`, scaled by host-galaxy
    :math:`B`-band luminosity :math:`L_B / L_B^*` (Chen et al. 2010, ApJ, 714,
    1521; see also Tumlinson, Peeples & Werk 2017, ARA&A, 55, 389):

    .. math::
        \\log_{10}\\!\\left(\\frac{W_r}{\\mathrm{\\AA}}\\right)
        = \\log_{10} W_0
        + \\alpha_b \\log_{10}\\!\\left(\\frac{b}{25\\,\\mathrm{kpc}}\\right)
        + \\gamma_L \\log_{10}\\!\\left(\\frac{L_B}{L_B^*}\\right).

    Parameters
    ----------
    impact_param_kpc : float
        Projected impact parameter :math:`b > 0` [kpc].
    b_lstar_ratio : float, optional
        Host-galaxy :math:`B`-band luminosity ratio :math:`L_B / L_B^* > 0`
        (default ``1.0``).
    alpha_b : float, optional
        Radial power-law slope :math:`\\alpha_b` (default ``-1.52`` from the
        Chen et al. 2010 §5.2 joint fit).
    log10_w0 : float, optional
        Pivot :math:`\\log_{10}(W_0 / \\mathrm{\\AA})` at :math:`b = 25\\,\\mathrm{kpc}`
        and :math:`L_B = L_B^*` (default ``-0.009418``, converted from the
        published intercept ``1.88`` in :math:`h^{-1}\\,\\mathrm{kpc}` with
        :math:`h = 0.7`).
    luminosity_slope : float, optional
        Luminosity scaling exponent :math:`\\gamma_L` (default ``0.50``,
        equivalent to :math:`-0.20\\,(M_B - M_B^*)` in Chen et al. 2010 §5.2).

    Returns
    -------
    float
        Rest-frame Mg II :math:`\\lambda 2796` equivalent width :math:`W_r` [:math:`\\mathrm{\\AA}`].
    """
    b = _validate_positive(impact_param_kpc, "impact_param_kpc")
    l_ratio = _validate_positive(b_lstar_ratio, "b_lstar_ratio")
    alpha = _require_finite_float(alpha_b, "alpha_b")
    w0 = _require_finite_float(log10_w0, "log10_w0")
    gamma_l = _require_finite_float(luminosity_slope, "luminosity_slope")

    log10_ew = w0 + alpha * math.log10(b / CHEN10_PIVOT_B_KPC) + gamma_l * math.log10(l_ratio)
    return _require_finite_result(math.pow(10.0, log10_ew), "chen10_mgii_ew_angstrom")


def werk14_cool_cgm_nh_cm3(
    r_over_rvir: float,
    *,
    n0_cm3: float = WERK14_DEFAULT_N0_CM3,
    beta_slope: float = WERK14_DEFAULT_BETA_SLOPE,
) -> float:
    """Werk et al. (2014) COS-Halos cool CGM hydrogen number density profile.

    Evaluates the empirical power-law radial profile of cool
    (:math:`T \\sim 10^4\\,\\mathrm{K}`) photoionized CGM hydrogen number
    density derived from COS-Halos Cloudy modeling (Werk et al. 2014, ApJ, 792,
    8; Tumlinson, Peeples & Werk 2017, ARA&A, 55, 389):

    .. math::
        n_{\\mathrm{H}}(r) = n_0 \\left(\\frac{r}{0.25\\,R_{\\mathrm{vir}}}\\right)^{\\beta}.

    Parameters
    ----------
    r_over_rvir : float
        Normalized galactocentric radius :math:`r / R_{\\mathrm{vir}} > 0`.
    n0_cm3 : float, optional
        Hydrogen number density normalization at :math:`r = 0.25\\,R_{\\mathrm{vir}}`
        [:math:`\\mathrm{cm}^{-3}`] (default ``1.9127e-4``, matching
        :math:`10^{-4.2}\\,(r / R_{\\mathrm{vir}})^{-0.8}\\,\\mathrm{cm}^{-3}`
        from Werk et al. 2014, abstract).
    beta_slope : float, optional
        Power-law radial slope :math:`\\beta` (default ``-0.8``).

    Returns
    -------
    float
        Cool CGM hydrogen number density :math:`n_{\\mathrm{H}}` [:math:`\\mathrm{cm}^{-3}`].
    """
    r_norm = _validate_positive(r_over_rvir, "r_over_rvir")
    n0 = _validate_positive(n0_cm3, "n0_cm3")
    slope = _require_finite_float(beta_slope, "beta_slope")

    ratio = r_norm / WERK14_PIVOT_R_OVER_RVIR
    return _require_finite_result(n0 * math.pow(ratio, slope), "werk14_cool_cgm_nh_cm3")


def beta_model_gas_density_cm3(
    r_kpc: float,
    n0_cm3: float,
    r_core_kpc: float,
    beta: float = 0.5,
) -> float:
    """Isothermal :math:`\\beta`-model hot CGM/corona gas number density :math:`n(r)`.

    Evaluates the spherical hydrostatic :math:`\\beta`-model density profile
    (Cavaliere & Fusco-Femiano 1976, A&A, 49, 137; Miller & Bregman 2015, ApJ,
    800, 14; Stern et al. 2019, MNRAS, 488, 2549):

    .. math::
        n(r) = n_0 \\left[1 + \\left(\\frac{r}{r_c}\\right)^2\\right]^{-3\\beta/2}.

    Parameters
    ----------
    r_kpc : float
        Galactocentric radius :math:`r \\ge 0` [kpc].
    n0_cm3 : float
        Central gas number density :math:`n_0 > 0` [:math:`\\mathrm{cm}^{-3}`].
    r_core_kpc : float
        Core radius :math:`r_c > 0` [kpc].
    beta : float, optional
        Outer slope parameter :math:`\\beta > 0` (default ``0.5``).

    Returns
    -------
    float
        3D gas number density :math:`n(r)` [:math:`\\mathrm{cm}^{-3}`].
    """
    r = _validate_non_negative(r_kpc, "r_kpc")
    n0 = _validate_positive(n0_cm3, "n0_cm3")
    rc = _validate_positive(r_core_kpc, "r_core_kpc")
    b_slope = _validate_positive(beta, "beta")

    if r == 0.0:
        return n0
    log_factor = -1.5 * b_slope * _log1p_square(r / rc)
    return _require_finite_result(n0 * math.exp(log_factor), "beta_model_gas_density_cm3")


def beta_model_column_density_cm2(
    impact_param_kpc: float,
    n0_cm3: float,
    r_core_kpc: float,
    beta: float = 0.5,
) -> float:
    """Exact analytic Abel-projected column density :math:`N(b)` of a :math:`\\beta`-model.

    Integrates :math:`n(r) = n_0 [1 + (r / r_c)^2]^{-3\\beta/2}` along an
    infinite sightline at projected impact parameter :math:`b \\ge 0` for
    :math:`\\beta > 1/3`:

    .. math::
        N(b) = 2 \\int_b^{\\infty} \\frac{n(r)\\,r\\,\\mathrm{d}r}{\\sqrt{r^2 - b^2}}
             = \\sqrt{\\pi}\\, n_0\\, r_c\\,
               \\frac{\\Gamma(3\\beta/2 - 1/2)}{\\Gamma(3\\beta/2)}
               \\left[1 + \\left(\\frac{b}{r_c}\\right)^2\\right]^{1/2 - 3\\beta/2}.

    Uses ``math.lgamma`` for the Gamma-function ratio so the evaluation remains
    overflow-safe even at large :math:`\\beta` (Cavaliere & Fusco-Femiano 1976;
    Miller & Bregman 2015).

    Parameters
    ----------
    impact_param_kpc : float
        Projected impact parameter :math:`b \\ge 0` [kpc].
    n0_cm3 : float
        Central gas number density :math:`n_0 > 0` [:math:`\\mathrm{cm}^{-3}`].
    r_core_kpc : float
        Core radius :math:`r_c > 0` [kpc].
    beta : float, optional
        Outer slope parameter :math:`\\beta > 1/3` (default ``0.5``).

    Returns
    -------
    float
        Projected column density :math:`N(b)` [:math:`\\mathrm{cm}^{-2}`].
    """
    b_kpc = _validate_non_negative(impact_param_kpc, "impact_param_kpc")
    n0 = _validate_positive(n0_cm3, "n0_cm3")
    rc_kpc = _validate_positive(r_core_kpc, "r_core_kpc")
    b_slope = _validate_positive(beta, "beta")
    if b_slope <= BETA_COLUMN_PROJECTION_MIN:
        raise ValueError(
            f"beta must be strictly greater than 1/3 for Abel projection convergence, got {beta!r}"
        )

    p = 1.5 * b_slope
    log_gamma_ratio = math.lgamma(p - 0.5) - math.lgamma(p)
    log_radial = (0.5 - p) * _log1p_square(b_kpc / rc_kpc)
    prefactor = math.sqrt(math.pi) * n0 * (rc_kpc * KPC_CM)
    return _require_finite_result(
        prefactor * math.exp(log_gamma_ratio + log_radial),
        "beta_model_column_density_cm2",
    )


def cgm_virial_temperature_k(
    m_halo_msun: float,
    redshift: float = 0.0,
    *,
    mu: float = DEFAULT_MU_IONIZED,
    delta_vir: float = DEFAULT_DELTA_VIR,
    h0_kms_mpc: float = DEFAULT_H0_KMS_MPC,
    omega_m: float = DEFAULT_OMEGA_M,
    omega_lambda: float = DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Self-consistent halo virial temperature :math:`T_{\\mathrm{vir}}` in Kelvin.

    Computes the spherical overdensity radius :math:`R_{\\mathrm{vir}}` from
    the flat :math:`\\Lambda`CDM critical density :math:`\\rho_{\\mathrm{crit}}(z) = 3 H(z)^2 / (8\\pi G)`
    and returns (Tumlinson, Peeples & Werk 2017, ARA&A, 55, 389; Stern et al.
    2019, MNRAS, 488, 2549):

    .. math::
        R_{\\mathrm{vir}} = \\left(\\frac{3 M_{\\mathrm{halo}}}
        {4\\pi \\Delta_{\\mathrm{vir}} \\rho_{\\mathrm{crit}}(z)}\\right)^{1/3},
        \\qquad
        T_{\\mathrm{vir}} = \\frac{\\mu m_p G M_{\\mathrm{halo}}}{2 k_B R_{\\mathrm{vir}}}.

    Parameters
    ----------
    m_halo_msun : float
        Halo mass :math:`M_{\\mathrm{halo}} > 0` [:math:`M_\\odot`].
    redshift : float, optional
        Cosmological redshift :math:`z \\ge 0` (default ``0.0``).
    mu : float, optional
        Mean molecular weight :math:`\\mu > 0` (default ``0.59`` for ionized
        primordial gas).
    delta_vir : float, optional
        Spherical overdensity threshold :math:`\\Delta_{\\mathrm{vir}} > 0`
        relative to :math:`\\rho_{\\mathrm{crit}}(z)` (default ``200.0``).
    h0_kms_mpc : float, optional
        Hubble constant :math:`H_0 > 0` [:math:`\\mathrm{km\\,s^{-1}\\,Mpc^{-1}}`]
        (default ``67.66``, Planck 2018).
    omega_m : float, optional
        Matter density parameter :math:`\\Omega_m \\ge 0` (default ``0.3111``).
    omega_lambda : float, optional
        Dark-energy density parameter :math:`\\Omega_\\Lambda \\ge 0`
        (default ``0.6889``; must satisfy flat :math:`|\\Omega_m + \\Omega_\\Lambda - 1| \\le 10^{-3}`).

    Returns
    -------
    float
        Halo virial temperature :math:`T_{\\mathrm{vir}}` [K].
    """
    mu_val = _validate_positive(mu, "mu")
    _, v_vir_kms = _virial_kinematics(
        m_halo_msun,
        redshift,
        delta_vir,
        h0_kms_mpc,
        omega_m,
        omega_lambda,
    )
    return _require_finite_result(
        mu_val * MP_OVER_2KB_K_PER_KMS2 * v_vir_kms * v_vir_kms,
        "cgm_virial_temperature_k",
    )


# ---------------------------------------------------------------------------
# Covering-fraction binomial statistics (Wilson 1927)
# ---------------------------------------------------------------------------


def covering_fraction_wilson(
    n_detected: int,
    n_total: int,
    *,
    z_score: float = 1.0,
) -> tuple[float, float, float]:
    """Wilson (1927) binomial score interval for CGM absorber covering fraction.

    Computes the covering fraction :math:`\\hat{f}_{\\mathrm{cov}} = n_{\\mathrm{det}} / n_{\\mathrm{tot}}`
    and its Wilson score confidence bounds :math:`(\\mathrm{lower}, \\mathrm{upper})`
    (Wilson 1927, JASA, 22, 209). Unlike the normal Wald approximation, the
    Wilson interval remains strictly inside :math:`[0, 1]` and produces
    non-degenerate uncertainty bounds at the boundaries
    :math:`n_{\\mathrm{det}} = 0` and :math:`n_{\\mathrm{det}} = n_{\\mathrm{tot}}`:

    .. math::
        \\mathrm{center} = \\frac{\\hat{p} + z^2 / (2n)}{1 + z^2 / n},
        \\qquad
        \\mathrm{half} = \\frac{z}{1 + z^2 / n}
        \\sqrt{\\frac{\\hat{p}(1 - \\hat{p})}{n} + \\frac{z^2}{4 n^2}}.

    Parameters
    ----------
    n_detected : int
        Number of sightlines with detections (:math:`0 \\le n_{\\mathrm{det}} \\le n_{\\mathrm{tot}}`).
    n_total : int
        Total number of sightlines (:math:`n_{\\mathrm{tot}} \\ge 1`).
    z_score : float, optional
        Standard normal quantile :math:`z > 0` (default ``1.0`` for ~68.3%
        1-sigma interval; use ``1.959963984540054`` for 95%).

    Returns
    -------
    tuple[float, float, float]
        ``(f_cov, lower, upper)`` where ``0.0 <= lower <= f_cov <= upper <= 1.0``.
    """
    n_det = _require_exact_int(n_detected, "n_detected")
    n_tot = _require_exact_int(n_total, "n_total")
    if n_tot < 1:
        raise ValueError(f"n_total must be >= 1, got {n_tot!r}")
    if n_det < 0 or n_det > n_tot:
        raise ValueError(
            f"n_detected must satisfy 0 <= n_detected <= n_total, got {n_det!r} / {n_tot!r}"
        )
    z = _validate_positive(z_score, "z_score")

    n_f = float(n_tot)
    p_hat = float(n_det) / n_f
    z2 = z * z
    denom = 1.0 + z2 / n_f
    center = (p_hat + z2 / (2.0 * n_f)) / denom
    half = (z / denom) * math.sqrt((p_hat * (1.0 - p_hat)) / n_f + z2 / (4.0 * n_f * n_f))

    lower = 0.0 if n_det == 0 else max(0.0, min(p_hat, center - half))
    upper = 1.0 if n_det == n_tot else min(1.0, max(p_hat, center + half))
    return (p_hat, lower, upper)
