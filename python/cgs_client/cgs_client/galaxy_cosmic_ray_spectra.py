"""Pure-Python diffusive shock acceleration (DSA) and cosmic-ray spectra utilities.

Zero-dependency, offline utilities implementing canonical hydrodynamical shock
jump conditions, first-order Fermi diffusive shock acceleration (DSA) spectral
indices, Hillas (1984) geometric confinement limits, power-law cosmic-ray
energy-density integrals, and relativistic magnetic rigidity:

- Exact Rankine-Hugoniot shock density compression ratio
  :math:`r = \\rho_2 / \\rho_1 = (\\gamma + 1)\\mathcal{M}^2 / [(\\gamma - 1)\\mathcal{M}^2 + 2]`
  and downstream temperature jump
  :math:`T_2 / T_1 = (P_2 / P_1) / r` for a planar hydrodynamical shock.
- Bell (1978), Blandford & Ostriker (1978), Drury (1983), and Blandford &
  Eichler (1987) steady-state first-order Fermi DSA power-law indices:
  phase-space momentum index :math:`q = 3r / (r - 1)` (:math:`f(p) \\propto p^{-q}`)
  and relativistic differential energy index :math:`p = q - 2 = (r + 2) / (r - 1)`
  (:math:`dN/dE \\propto E^{-p}`).
- Hillas (1984) geometric confinement maximum acceleration energy
  :math:`E_{\\max} = Z e \\beta_{\\rm sh} B R` in electronvolts.
- Analytical cosmic-ray energy-density integral
  :math:`\\int_{E_{\\min}}^{E_{\\max}} K E^{1 - p}\\,dE` for
  :math:`dN/dE = K E^{-p}` with an exact :math:`p = 2` logarithmic limit and a
  cancellation-free ``math.expm1`` transition near :math:`|p - 2| < 10^{-7}`.
- Cancellation-free relativistic magnetic rigidity
  :math:`R = pc / (Ze) = \\sqrt{E_k (E_k + 2 m c^2)} / Z` in gigavolts (GV).

References
----------
- Bell, A. R. (1978), MNRAS, 182, 147 (acceleration of cosmic rays in shock
  fronts; first-order Fermi DSA power-law momentum index).
- Blandford, R. D., & Ostriker, J. P. (1978), ApJ, 221, L29 (particle
  acceleration by astrophysical shocks).
- Drury, L. O'C. (1983), Rep. Prog. Phys., 46, 973 (introduction to the theory
  of diffusive shock acceleration of energetic particles in tenuous plasmas).
- Hillas, A. M. (1984), ARA&A, 22, 425 (the origin of ultra-high-energy cosmic
  rays; geometric confinement criterion :math:`E_{\\max} = Z e \\beta_{\\rm sh} B R`).
- Blandford, R., & Eichler, D. (1987), Phys. Rep., 154, 1 (particle acceleration
  at astrophysical shocks: a theory of cosmic ray origin).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "C_M_S",
    "EV_PER_GEV",
    "GAMMA_MONATOMIC",
    "GAMMA_RELATIVISTIC",
    "PC_M",
    "PROTON_REST_MASS_GEV",
    "TESLA_PER_UG",
    "DSAShockState",
    "HillasConfinementEstimate",
    "dsa_energy_index_p",
    "dsa_momentum_index_q",
    "dsa_shock_state",
    "hillas84_confinement_estimate",
    "hillas84_max_energy_ev",
    "magnetic_rigidity_gv",
    "powerlaw_cr_energy_density_integral",
    "rankine_hugoniot_compression_ratio",
    "shock_downstream_temp_ratio",
]

#: Exact speed of light in vacuum [m s^-1] (SI 2019 / CODATA 2018).
C_M_S: float = 2.997_924_58e8

#: Exact IAU 2012 parsec in meters: :math:`(648000 / \\pi) \\times 1\\,\\mathrm{au}`.
PC_M: float = (648_000.0 / math.pi) * 149_597_870_700.0

#: Magnetic field conversion from microgauss to tesla [T uG^-1].
TESLA_PER_UG: float = 1.0e-10

#: Electronvolts per gigaelectronvolt [eV GeV^-1].
EV_PER_GEV: float = 1.0e9

#: Proton rest-mass energy :math:`m_p c^2` [GeV] (CODATA 2018).
PROTON_REST_MASS_GEV: float = 0.938_272_088_16

#: Monatomic non-relativistic ideal-gas adiabatic index :math:`\\gamma = 5/3`.
GAMMA_MONATOMIC: float = 5.0 / 3.0

#: Ultra-relativistic ideal-gas adiabatic index :math:`\\gamma = 4/3`.
GAMMA_RELATIVISTIC: float = 4.0 / 3.0

#: Threshold :math:`|p - 2|` below which the power-law energy integral uses the
#: cancellation-free ``math.expm1`` branch unconditionally.
_SLOPE_TWO_TOL: float = 1.0e-7


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _validate_positive(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _validate_non_negative(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _validate_gt_one(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 1.0:
        raise ValueError(f"{name} must be strictly greater than 1.0, got {value!r}")
    return out


def _validate_beta(value: Any, name: str = "shock_beta") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 1.0:
        raise ValueError(f"{name} must lie in (0, 1], got {value!r}")
    return out


@dataclass(frozen=True)
class DSAShockState:
    """Summary of Rankine-Hugoniot jump conditions and steady-state DSA indices.

    Attributes
    ----------
    mach : float
        Upstream sonic Mach number :math:`\\mathcal{M} > 1`.
    gamma_ad : float
        Adiabatic index :math:`\\gamma > 1` (default ``5/3``).
    compression_ratio_r : float
        Density compression ratio :math:`r = \\rho_2 / \\rho_1`.
    momentum_index_q : float
        Phase-space momentum spectral index :math:`q = 3r / (r - 1)`.
    energy_index_p : float
        Relativistic energy spectral index :math:`p = q - 2 = (r + 2) / (r - 1)`.
    downstream_temp_ratio : float
        Downstream-to-upstream temperature ratio :math:`T_2 / T_1`.
    """

    mach: float
    gamma_ad: float
    compression_ratio_r: float
    momentum_index_q: float
    energy_index_p: float
    downstream_temp_ratio: float


@dataclass(frozen=True)
class HillasConfinementEstimate:
    """Hillas (1984) geometric confinement maximum energy and rigidity estimate.

    Attributes
    ----------
    b_ug : float
        Magnetic field strength :math:`B` in microgauss (:math:`\\mu\\mathrm{G}`).
    size_pc : float
        Characteristic accelerator radius/size :math:`R` in parsecs (pc).
    shock_beta : float
        Dimensionless shock speed :math:`\\beta_{\\rm sh} = u_{\\rm sh} / c \\in (0, 1]`.
    charge_z : float
        Particle charge number :math:`Z > 0` in units of elementary charge :math:`e`.
    max_energy_ev : float
        Maximum confined energy :math:`E_{\\max}` in eV.
    max_energy_gev : float
        Maximum confined energy :math:`E_{\\max}` in GeV.
    max_rigidity_gv : float
        Ultra-relativistic maximum rigidity :math:`R_{\\max} = E_{\\max} / (Ze)` in GV.
    """

    b_ug: float
    size_pc: float
    shock_beta: float
    charge_z: float
    max_energy_ev: float
    max_energy_gev: float
    max_rigidity_gv: float


def rankine_hugoniot_compression_ratio(
    mach: float,
    *,
    gamma_ad: float = GAMMA_MONATOMIC,
) -> float:
    """Exact Rankine-Hugoniot shock density compression ratio.

    Computes the hydrodynamical density jump across a planar, non-radiative,
    non-relativistic shock:

    .. math::

        r = \\frac{\\rho_2}{\\rho_1}
          = \\frac{(\\gamma + 1) \\mathcal{M}^2}{(\\gamma - 1) \\mathcal{M}^2 + 2}
          = \\frac{\\gamma + 1}{(\\gamma - 1) + 2 / \\mathcal{M}^2}

    In the weak-shock limit (:math:`\\mathcal{M} \\to 1^+`), :math:`r \\to 1`.
    In the strong-shock limit (:math:`\\mathcal{M} \\to \\infty`),
    :math:`r \\to (\\gamma + 1) / (\\gamma - 1)` (``4.0`` for a monatomic gas
    with :math:`\\gamma = 5/3`).

    Parameters
    ----------
    mach : float
        Upstream sonic Mach number :math:`\\mathcal{M} > 1`.
    gamma_ad : float, optional
        Ideal-gas adiabatic index :math:`\\gamma > 1` (default ``5/3``).

    Returns
    -------
    float
        Density compression ratio :math:`r = \\rho_2 / \\rho_1 > 1`.

    Raises
    ------
    ValueError
        If ``mach <= 1`` or ``gamma_ad <= 1`` or any input is non-finite or boolean.
    """
    m = _validate_gt_one(mach, "mach")
    g = _validate_gt_one(gamma_ad, "gamma_ad")
    inv_m = 1.0 / m
    return (g + 1.0) / ((g - 1.0) + 2.0 * inv_m * inv_m)


def dsa_momentum_index_q(compression_ratio_r: float) -> float:
    """First-order Fermi DSA steady-state phase-space momentum index :math:`q`.

    For test-particle diffusive shock acceleration at a planar shock with
    density compression ratio :math:`r > 1` (Bell 1978; Blandford & Ostriker
    1978; Drury 1983; Blandford & Eichler 1987), the isotropic phase-space
    distribution follows :math:`f(p) \\propto p^{-q}` with:

    .. math::

        q = \\frac{3 r}{r - 1}

    For a strong monatomic shock (:math:`r = 4`), :math:`q = 4.0`.

    Parameters
    ----------
    compression_ratio_r : float
        Shock density compression ratio :math:`r = \\rho_2 / \\rho_1 > 1`.

    Returns
    -------
    float
        Momentum power-law index :math:`q > 3`.

    Raises
    ------
    ValueError
        If ``compression_ratio_r <= 1`` or is non-finite or boolean.
    """
    r = _validate_gt_one(compression_ratio_r, "compression_ratio_r")
    return (3.0 * r) / (r - 1.0)


def dsa_energy_index_p(compression_ratio_r: float) -> float:
    """First-order Fermi DSA relativistic differential energy index :math:`p`.

    For ultra-relativistic particles (:math:`E \\approx pc`), the differential
    number spectrum :math:`dN/dE = 4\\pi p^2 f(p)\\,dp/dE \\propto E^{-p}` has
    spectral index (Bell 1978; Blandford & Eichler 1987):

    .. math::

        p = q - 2 = \\frac{r + 2}{r - 1}

    For a strong monatomic shock (:math:`r = 4`), :math:`p = 2.0`.

    Parameters
    ----------
    compression_ratio_r : float
        Shock density compression ratio :math:`r = \\rho_2 / \\rho_1 > 1`.

    Returns
    -------
    float
        Differential energy power-law index :math:`p > 1`.

    Raises
    ------
    ValueError
        If ``compression_ratio_r <= 1`` or is non-finite or boolean.
    """
    r = _validate_gt_one(compression_ratio_r, "compression_ratio_r")
    return (r + 2.0) / (r - 1.0)


def hillas84_max_energy_ev(
    b_ug: float,
    size_pc: float,
    *,
    shock_beta: float = 1.0,
    charge_z: float = 1.0,
) -> float:
    """Hillas (1984) geometric confinement maximum acceleration energy in eV.

    Evaluates the Hillas (1984, ARA&A, 22, 425) confinement limit requiring
    the particle gyroradius :math:`r_L = E / (Z e B c)` not to exceed the
    accelerator size :math:`R` scaled by the shock velocity
    :math:`\\beta_{\\rm sh} = u_{\\rm sh} / c`:

    .. math::

        E_{\\max} = Z e \\beta_{\\rm sh} B R

    Converted to electronvolts via SI units
    (:math:`E_{\\max}[\\mathrm{eV}] = Z \\beta_{\\rm sh} B[\\mathrm{T}] R[\\mathrm{m}] c[\\mathrm{m\\,s^{-1}}]`),
    a :math:`1\\,\\mathrm{pc}` region with :math:`B = 1\\,\\mu\\mathrm{G}`,
    :math:`\\beta_{\\rm sh} = 1`, and :math:`Z = 1` yields
    :math:`E_{\\max} \\approx 9.25 \\times 10^{14}\\,\\mathrm{eV} \\approx 0.93\\,\\mathrm{PeV}`.

    Parameters
    ----------
    b_ug : float
        Magnetic field strength :math:`B` in microgauss (:math:`\\mu\\mathrm{G} > 0`).
    size_pc : float
        Accelerator characteristic size :math:`R` in parsecs (:math:`\\mathrm{pc} > 0`).
    shock_beta : float, optional
        Dimensionless shock velocity :math:`\\beta_{\\rm sh} = u_{\\rm sh}/c \\in (0, 1]`
        (default ``1.0``).
    charge_z : float, optional
        Particle charge number :math:`Z > 0` in units of :math:`e` (default ``1.0``).

    Returns
    -------
    float
        Maximum confined energy :math:`E_{\\max}` in eV.

    Raises
    ------
    ValueError
        If ``b_ug <= 0``, ``size_pc <= 0``, ``charge_z <= 0``,
        ``shock_beta`` is outside ``(0, 1]``, or any input is non-finite or boolean.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    r_val = _validate_positive(size_pc, "size_pc")
    beta = _validate_beta(shock_beta, "shock_beta")
    z_val = _validate_positive(charge_z, "charge_z")

    b_tesla = b_val * TESLA_PER_UG
    r_meters = r_val * PC_M
    return z_val * beta * b_tesla * r_meters * C_M_S


def powerlaw_cr_energy_density_integral(
    e_min_gev: float,
    e_max_gev: float,
    norm_k: float,
    slope_p: float,
) -> float:
    """Analytical cosmic-ray energy-density integral for a power-law spectrum.

    Computes the exact integral for a differential number density spectrum
    :math:`dN/dE = K E^{-p}`:

    .. math::

        u_{\\rm CR} = \\int_{E_{\\min}}^{E_{\\max}} K E^{1 - p}\\,dE
        = \\begin{cases}
            K \\ln\\!\\left(\\dfrac{E_{\\max}}{E_{\\min}}\\right), & p = 2, \\\\[8pt]
            K \\dfrac{E_{\\max}^{2 - p} - E_{\\min}^{2 - p}}{2 - p}, & p \\ne 2.
          \\end{cases}

    Near :math:`p = 2` (specifically :math:`|p - 2| < 10^{-7}` or whenever
    :math:`|(2 - p)\\ln(E_{\\max}/E_{\\min})| < 1`), evaluates the equivalent
    cancellation-free form
    :math:`K E_{\\min}^{2 - p} \\operatorname{expm1}((2 - p)\\ln(E_{\\max}/E_{\\min})) / (2 - p)`
    to maintain full floating-point precision across the :math:`p = 2`
    transition.

    Parameters
    ----------
    e_min_gev : float
        Lower energy bound :math:`E_{\\min}` in GeV (:math:`> 0`).
    e_max_gev : float
        Upper energy bound :math:`E_{\\max}` in GeV (:math:`> E_{\\min}`).
    norm_k : float
        Spectral normalization :math:`K > 0` in :math:`dN/dE = K E^{-p}`.
    slope_p : float
        Power-law spectral index :math:`p` (any finite real number).

    Returns
    -------
    float
        Integrated cosmic-ray energy density in the same GeV/volume units as
        :math:`K E_{\\min}^{2 - p}`.

    Raises
    ------
    ValueError
        If ``e_min_gev <= 0``, ``e_max_gev <= e_min_gev``, ``norm_k <= 0``,
        or any input is non-finite or boolean.
    """
    e_min = _validate_positive(e_min_gev, "e_min_gev")
    e_max = _validate_positive(e_max_gev, "e_max_gev")
    if e_max <= e_min:
        raise ValueError(
            f"e_max_gev must be strictly greater than e_min_gev, "
            f"got e_min_gev={e_min_gev!r}, e_max_gev={e_max_gev!r}"
        )
    k = _validate_positive(norm_k, "norm_k")
    p = _require_finite_float(slope_p, "slope_p")

    ratio = e_max / e_min
    log_ratio = (
        math.log(ratio)
        if math.isfinite(ratio)
        else (math.log(e_max) - math.log(e_min))
    )

    alpha = 2.0 - p
    if alpha == 0.0:
        return k * log_ratio

    x = alpha * log_ratio
    if abs(alpha) < _SLOPE_TWO_TOL or abs(x) < 1.0:
        e_min_alpha = math.exp(alpha * math.log(e_min))
        return k * e_min_alpha * (math.expm1(x) / alpha)

    return k * (math.pow(e_max, alpha) - math.pow(e_min, alpha)) / alpha


def magnetic_rigidity_gv(
    energy_gev: float,
    *,
    charge_z: float = 1.0,
    rest_mass_gev: float = PROTON_REST_MASS_GEV,
) -> float:
    """Relativistic particle magnetic rigidity :math:`R = pc / (Ze)` in GV.

    Given particle kinetic energy :math:`E_k` in GeV (so total energy
    :math:`E_{\\rm tot} = E_k + m c^2`), computes the magnetic rigidity using
    the cancellation-free identity:

    .. math::

        R = \\frac{p c}{Z e}
          = \\frac{\\sqrt{E_{\\rm tot}^2 - (m c^2)^2}}{Z}
          = \\frac{\\sqrt{E_k}\\sqrt{E_k + 2 m c^2}}{Z}

    which preserves full precision in both the non-relativistic
    (:math:`E_k \\ll m c^2`) and ultra-relativistic (:math:`E_k \\gg m c^2`)
    regimes without intermediate squaring overflow.

    Parameters
    ----------
    energy_gev : float
        Particle kinetic energy :math:`E_k` in GeV (:math:`> 0`).
    charge_z : float, optional
        Particle charge number :math:`Z > 0` in units of :math:`e` (default ``1.0``).
    rest_mass_gev : float, optional
        Particle rest-mass energy :math:`m c^2` in GeV (:math:`\\ge 0`;
        default proton mass ``0.93827208816`` GeV).

    Returns
    -------
    float
        Magnetic rigidity :math:`R` in GV.

    Raises
    ------
    ValueError
        If ``energy_gev <= 0``, ``charge_z <= 0``, ``rest_mass_gev < 0``,
        or any input is non-finite or boolean.
    """
    e_k = _validate_positive(energy_gev, "energy_gev")
    z_val = _validate_positive(charge_z, "charge_z")
    m = _validate_non_negative(rest_mass_gev, "rest_mass_gev")
    pc_gev = math.sqrt(e_k) * math.sqrt(e_k + 2.0 * m)
    return pc_gev / z_val


def shock_downstream_temp_ratio(
    mach: float,
    *,
    gamma_ad: float = GAMMA_MONATOMIC,
) -> float:
    """Exact Rankine-Hugoniot downstream-to-upstream temperature ratio :math:`T_2/T_1`.

    Computes the hydrodynamical temperature jump across a planar shock:

    .. math::

        \\frac{T_2}{T_1}
        = \\frac{[2\\gamma \\mathcal{M}^2 - (\\gamma - 1)]
                [(\\gamma - 1)\\mathcal{M}^2 + 2]}
               {(\\gamma + 1)^2 \\mathcal{M}^2}
        = \\frac{P_2}{P_1} \\cdot \\frac{1}{r}

    In the weak-shock limit (:math:`\\mathcal{M} \\to 1^+`), :math:`T_2/T_1 \\to 1`.
    In the strong-shock limit (:math:`\\mathcal{M} \\to \\infty`) for
    :math:`\\gamma = 5/3`, :math:`T_2/T_1 \\sim (5/16)\\mathcal{M}^2`.

    Parameters
    ----------
    mach : float
        Upstream sonic Mach number :math:`\\mathcal{M} > 1`.
    gamma_ad : float, optional
        Ideal-gas adiabatic index :math:`\\gamma > 1` (default ``5/3``).

    Returns
    -------
    float
        Temperature jump ratio :math:`T_2 / T_1 > 1`.

    Raises
    ------
    ValueError
        If ``mach <= 1`` or ``gamma_ad <= 1`` or any input is non-finite or boolean.
    """
    m = _validate_gt_one(mach, "mach")
    g = _validate_gt_one(gamma_ad, "gamma_ad")
    m2 = m * m
    inv_m = 1.0 / m
    pressure_ratio = (2.0 * g * m2 - (g - 1.0)) / (g + 1.0)
    inv_compression = ((g - 1.0) + 2.0 * inv_m * inv_m) / (g + 1.0)
    return pressure_ratio * inv_compression


def dsa_shock_state(
    mach: float,
    *,
    gamma_ad: float = GAMMA_MONATOMIC,
) -> DSAShockState:
    """Compute bundled Rankine-Hugoniot jump ratios and DSA spectral indices.

    Parameters
    ----------
    mach : float
        Upstream sonic Mach number :math:`\\mathcal{M} > 1`.
    gamma_ad : float, optional
        Ideal-gas adiabatic index :math:`\\gamma > 1` (default ``5/3``).

    Returns
    -------
    DSAShockState
        Frozen summary of shock compression, temperature jump, and DSA indices.
    """
    m = _validate_gt_one(mach, "mach")
    g = _validate_gt_one(gamma_ad, "gamma_ad")
    r = rankine_hugoniot_compression_ratio(m, gamma_ad=g)
    q = dsa_momentum_index_q(r)
    p = dsa_energy_index_p(r)
    t_ratio = shock_downstream_temp_ratio(m, gamma_ad=g)
    return DSAShockState(
        mach=m,
        gamma_ad=g,
        compression_ratio_r=r,
        momentum_index_q=q,
        energy_index_p=p,
        downstream_temp_ratio=t_ratio,
    )


def hillas84_confinement_estimate(
    b_ug: float,
    size_pc: float,
    *,
    shock_beta: float = 1.0,
    charge_z: float = 1.0,
) -> HillasConfinementEstimate:
    """Compute a bundled Hillas (1984) geometric confinement estimate.

    Parameters
    ----------
    b_ug : float
        Magnetic field strength :math:`B` in microgauss (:math:`\\mu\\mathrm{G} > 0`).
    size_pc : float
        Accelerator characteristic size :math:`R` in parsecs (:math:`\\mathrm{pc} > 0`).
    shock_beta : float, optional
        Dimensionless shock speed :math:`\\beta_{\\rm sh} \\in (0, 1]` (default ``1.0``).
    charge_z : float, optional
        Particle charge number :math:`Z > 0` (default ``1.0``).

    Returns
    -------
    HillasConfinementEstimate
        Frozen summary with :math:`E_{\\max}` in eV and GeV and ultra-relativistic
        maximum rigidity in GV.
    """
    b_val = _validate_positive(b_ug, "b_ug")
    r_val = _validate_positive(size_pc, "size_pc")
    beta = _validate_beta(shock_beta, "shock_beta")
    z_val = _validate_positive(charge_z, "charge_z")
    e_max_ev = hillas84_max_energy_ev(
        b_val,
        r_val,
        shock_beta=beta,
        charge_z=z_val,
    )
    e_max_gev = e_max_ev / EV_PER_GEV
    return HillasConfinementEstimate(
        b_ug=b_val,
        size_pc=r_val,
        shock_beta=beta,
        charge_z=z_val,
        max_energy_ev=e_max_ev,
        max_energy_gev=e_max_gev,
        max_rigidity_gv=e_max_gev / z_val,
    )
