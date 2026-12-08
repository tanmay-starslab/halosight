"""Pure-Python primordial inflationary cosmology utilities.

Zero-dependency, offline utilities for computing primordial perturbation spectra,
first-order slow-roll observables, Starobinsky :math:`R^2` / Higgs inflation
predictions, the inflationary energy scale, and the Lyth bound on the inflaton
field excursion:

- Dimensionless primordial scalar curvature power spectrum
  :math:`\\mathcal{P}_{\\mathcal{R}}(k) = A_s (k / k_*)^{n_s - 1 + \\frac{1}{2}\\alpha_s \\ln(k / k_*)}`
  including spectral tilt :math:`n_s` and running :math:`\\alpha_s = \\mathrm{d}n_s / \\mathrm{d}\\ln k`.
- First-order potential slow-roll predictions :math:`n_s = 1 - 6\\epsilon_V + 2\\eta_V`,
  tensor-to-scalar ratio :math:`r = 16\\epsilon_V`, and the single-field consistency
  relation :math:`n_t = -2\\epsilon_V = -r / 8`.
- Starobinsky (1980) :math:`R^2` / Higgs inflation leading-order attractor predictions
  :math:`(n_s, r) = (1 - 2 / N_e,\\, 12 / N_e^2)`.
- Inflationary energy scale
  :math:`V^{1/4} = 1.06 \\times 10^{16}\\,\\mathrm{GeV}\\,(r / 0.01)^{1/4}(A_s / 2.1 \\times 10^{-9})^{1/4}`.
- Lyth (1997) lower bound on the inflaton field excursion in reduced Planck masses,
  :math:`\\Delta\\phi / M_{\\mathrm{Pl}} \\ge \\sqrt{r / 8}\\,\\Delta N`.
- Primordial tensor power spectrum amplitude :math:`A_t = r\\,A_s`.

Default cosmological parameters follow Planck 2018 (Planck Collaboration 2020,
A&A, 641, A6 & A10) at pivot scale :math:`k_* = 0.05\\,\\mathrm{Mpc}^{-1}`.

References
----------
- Starobinsky, A. A. (1980), Phys. Lett. B, 91, 99 (early :math:`R^2`
  inflationary attractor with :math:`n_s \\simeq 1 - 2/N_e` and
  :math:`r \\simeq 12/N_e^2`).
- Lyth, D. H. (1997), Phys. Rev. Lett., 78, 1861 (field excursion bound
  :math:`\\Delta\\phi / M_{\\mathrm{Pl}} \\ge \\sqrt{r/8}\\,\\Delta N`).
- Liddle, A. R., & Lyth, D. H. (2000), *Cosmological Inflation and Large-Scale
  Structure*, Cambridge University Press (slow-roll parameters, primordial
  scalar and tensor power spectra, single-field consistency relation).
- Baumann, D. (2009), *TASI Lectures on Inflation*, arXiv:0907.5424 (slow-roll
  observables, energy scale of inflation :math:`V^{1/4}`, and Lyth bound).
- Planck Collaboration (2020), A&A, 641, A6 & A10 (*Planck 2018 results VI:
  Cosmological parameters* and *X: Constraints on inflation*; baseline
  :math:`A_s \\approx 2.1 \\times 10^{-9}`, :math:`n_s = 0.9649 \\pm 0.0042` at
  :math:`k_* = 0.05\\,\\mathrm{Mpc}^{-1}`).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_LYTH_DELTA_N_EFOLDS",
    "DEFAULT_STAROBINSKY_N_EFOLDS",
    "INFLATION_SCALE_REF_GEV",
    "INFLATION_SCALE_REF_R",
    "PLANCK18_A_S",
    "PLANCK18_K_PIVOT_MPC_INV",
    "PLANCK18_N_S",
    "SlowRollInflationSummary",
    "StarobinskyInflationSummary",
    "evaluate_slow_roll_inflation",
    "evaluate_starobinsky80_inflation",
    "inflation_energy_scale_gev",
    "lyth97_field_excursion_m_pl",
    "primordial_scalar_power",
    "slow_roll_observables",
    "starobinsky80_predictions",
    "tensor_power_from_r",
]

#: Planck 2018 baseline dimensionless scalar amplitude A_s at k_* = 0.05 Mpc^-1.
PLANCK18_A_S: float = 2.1e-9

#: Planck 2018 baseline scalar spectral index n_s (TT,TE,EE+lowE+lensing).
PLANCK18_N_S: float = 0.9649

#: Planck 2018 standard pivot wavenumber k_* [Mpc^-1].
PLANCK18_K_PIVOT_MPC_INV: float = 0.05

#: Reference inflationary energy scale V^(1/4) [GeV] at r = 0.01 and A_s = 2.1e-9
#: (Baumann 2009; Planck Collaboration 2020, A&A, 641, A10).
INFLATION_SCALE_REF_GEV: float = 1.06e16

#: Reference tensor-to-scalar ratio r corresponding to INFLATION_SCALE_REF_GEV.
INFLATION_SCALE_REF_R: float = 0.01

#: Canonical number of e-folds N_e before the end of inflation for CMB scales.
DEFAULT_STAROBINSKY_N_EFOLDS: float = 55.0

#: Canonical e-fold interval Delta N spanning observable CMB multipoles (Lyth 1997).
DEFAULT_LYTH_DELTA_N_EFOLDS: float = 4.0


@dataclass(frozen=True)
class SlowRollInflationSummary:
    """Combined single-field slow-roll inflationary diagnostics.

    Attributes
    ----------
    epsilon_v : float
        First potential slow-roll parameter :math:`\\epsilon_V > 0`.
    eta_v : float
        Second potential slow-roll parameter :math:`\\eta_V`.
    n_s : float
        Scalar spectral index :math:`n_s = 1 - 6\\epsilon_V + 2\\eta_V`.
    r : float
        Tensor-to-scalar ratio :math:`r = 16\\epsilon_V`.
    n_t : float
        Tensor spectral index :math:`n_t = -2\\epsilon_V = -r / 8`.
    a_s : float
        Dimensionless primordial scalar amplitude :math:`A_s`.
    a_t : float
        Dimensionless primordial tensor amplitude :math:`A_t = r\\,A_s`.
    energy_scale_gev : float
        Inflationary energy scale :math:`V^{1/4}` in GeV.
    lyth_delta_phi_m_pl : float
        Lyth (1997) lower bound on :math:`\\Delta\\phi / M_{\\mathrm{Pl}}`
        over ``delta_n_efolds`` e-folds.
    delta_n_efolds : float
        Number of e-folds :math:`\\Delta N` used for the Lyth bound.
    """

    epsilon_v: float
    eta_v: float
    n_s: float
    r: float
    n_t: float
    a_s: float
    a_t: float
    energy_scale_gev: float
    lyth_delta_phi_m_pl: float
    delta_n_efolds: float


@dataclass(frozen=True)
class StarobinskyInflationSummary:
    """Leading-order Starobinsky (1980) :math:`R^2` / Higgs inflation diagnostics.

    Attributes
    ----------
    n_efolds : float
        Number of e-folds :math:`N_e` before the end of inflation.
    n_s : float
        Leading-order scalar spectral index :math:`n_s = 1 - 2 / N_e`.
    r : float
        Leading-order tensor-to-scalar ratio :math:`r = 12 / N_e^2`.
    n_t : float
        Single-field consistency tensor tilt :math:`n_t = -r / 8`.
    a_s : float
        Dimensionless primordial scalar amplitude :math:`A_s`.
    a_t : float
        Dimensionless primordial tensor amplitude :math:`A_t = r\\,A_s`.
    energy_scale_gev : float
        Inflationary energy scale :math:`V^{1/4}` in GeV.
    lyth_delta_phi_m_pl : float
        Lyth (1997) lower bound on :math:`\\Delta\\phi / M_{\\mathrm{Pl}}`
        over ``delta_n_efolds`` e-folds.
    delta_n_efolds : float
        Number of e-folds :math:`\\Delta N` used for the Lyth bound.
    """

    n_efolds: float
    n_s: float
    r: float
    n_t: float
    a_s: float
    a_t: float
    energy_scale_gev: float
    lyth_delta_phi_m_pl: float
    delta_n_efolds: float


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {out!r}")
    return out


def _require_non_negative_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {out!r}")
    return out


def primordial_scalar_power(
    k_mpc_inv: float,
    *,
    a_s: float = PLANCK18_A_S,
    n_s: float = PLANCK18_N_S,
    alpha_s: float = 0.0,
    k_pivot_mpc_inv: float = PLANCK18_K_PIVOT_MPC_INV,
) -> float:
    """Compute the dimensionless primordial curvature perturbation power spectrum.

    Evaluates the standard power-law parametrization with optional running of
    the spectral index (Liddle & Lyth 2000; Planck Collaboration 2020, A&A,
    641, A10):

    .. math::

        \\mathcal{P}_{\\mathcal{R}}(k) = A_s \\left(\\frac{k}{k_*}\\right)^{
            n_s - 1 + \\frac{1}{2}\\,\\alpha_s \\ln(k / k_*)
        }

    Parameters
    ----------
    k_mpc_inv : float
        Comoving wavenumber :math:`k` in :math:`\\mathrm{Mpc}^{-1}` (strictly positive).
    a_s : float, optional
        Dimensionless scalar power amplitude :math:`A_s` at the pivot scale
        (strictly positive; default ``2.1e-9``).
    n_s : float, optional
        Scalar spectral index :math:`n_s` at the pivot scale (finite real;
        default ``0.9649``).
    alpha_s : float, optional
        Running of the scalar spectral index
        :math:`\\alpha_s = \\mathrm{d}n_s / \\mathrm{d}\\ln k` (finite real;
        default ``0.0``).
    k_pivot_mpc_inv : float, optional
        Pivot wavenumber :math:`k_*` in :math:`\\mathrm{Mpc}^{-1}` (strictly
        positive; default ``0.05``).

    Returns
    -------
    float
        Dimensionless scalar power spectrum :math:`\\mathcal{P}_{\\mathcal{R}}(k)`.
        Equals ``a_s`` identically when ``k_mpc_inv == k_pivot_mpc_inv``.

    Raises
    ------
    ValueError
        If ``k_mpc_inv``, ``a_s``, or ``k_pivot_mpc_inv`` is not finite and
        strictly positive, or if ``n_s`` or ``alpha_s`` is not a finite real.
    """
    k = _require_positive_float(k_mpc_inv, "k_mpc_inv")
    amp = _require_positive_float(a_s, "a_s")
    tilt = _require_finite_float(n_s, "n_s")
    running = _require_finite_float(alpha_s, "alpha_s")
    k_pivot = _require_positive_float(k_pivot_mpc_inv, "k_pivot_mpc_inv")

    if k == k_pivot:
        return amp

    ln_ratio = math.log(k / k_pivot)
    exponent = ((tilt - 1.0) + 0.5 * running * ln_ratio) * ln_ratio
    return amp * math.exp(exponent)


def slow_roll_observables(epsilon_v: float, eta_v: float) -> tuple[float, float, float]:
    """Compute first-order single-field slow-roll inflationary observables.

    Evaluates the standard leading-order potential slow-roll relations
    (Liddle & Lyth 2000; Baumann 2009):

    .. math::

        n_s = 1 - 6\\epsilon_V + 2\\eta_V, \\qquad
        r = 16\\epsilon_V, \\qquad
        n_t = -2\\epsilon_V = -\\frac{r}{8}

    Parameters
    ----------
    epsilon_v : float
        First potential slow-roll parameter
        :math:`\\epsilon_V = \\frac{M_{\\mathrm{Pl}}^2}{2}(V'/V)^2` (strictly positive).
    eta_v : float
        Second potential slow-roll parameter
        :math:`\\eta_V = M_{\\mathrm{Pl}}^2 (V''/V)` (finite real; may be negative,
        zero, or positive).

    Returns
    -------
    tuple[float, float, float]
        ``(n_s, r, n_t)`` where ``n_s`` is the scalar spectral index, ``r`` is
        the tensor-to-scalar ratio, and ``n_t`` is the tensor spectral index
        satisfying the single-field consistency relation ``n_t == -r / 8``.

    Raises
    ------
    ValueError
        If ``epsilon_v`` is not finite and strictly positive, or ``eta_v`` is
        not a finite real number.
    """
    eps = _require_positive_float(epsilon_v, "epsilon_v")
    eta = _require_finite_float(eta_v, "eta_v")

    n_s = 1.0 - 6.0 * eps + 2.0 * eta
    r = 16.0 * eps
    n_t = -2.0 * eps
    return (n_s, r, n_t)


def starobinsky80_predictions(
    n_efolds: float = DEFAULT_STAROBINSKY_N_EFOLDS,
) -> tuple[float, float]:
    """Compute leading-order Starobinsky (1980) :math:`R^2` / Higgs inflation predictions.

    Evaluates the universal :math:`\\alpha`-attractor (:math:`\\alpha = 1`)
    leading-order predictions in :math:`1 / N_e` (Starobinsky 1980, Phys. Lett.
    B, 91, 99; Planck Collaboration 2020, A&A, 641, A10):

    .. math::

        n_s = 1 - \\frac{2}{N_e}, \\qquad
        r = \\frac{12}{N_e^2}

    For :math:`N_e = 55`, this yields :math:`n_s \\approx 0.9636` and
    :math:`r \\approx 0.00397`, well within Planck 2018 + BICEP/Keck bounds.

    Parameters
    ----------
    n_efolds : float, optional
        Number of e-folds :math:`N_e` before the end of inflation (strictly
        positive; default ``55.0``).

    Returns
    -------
    tuple[float, float]
        ``(n_s, r)`` scalar spectral index and tensor-to-scalar ratio.

    Raises
    ------
    ValueError
        If ``n_efolds`` is not finite and strictly positive.
    """
    n_e = _require_positive_float(n_efolds, "n_efolds")
    n_s = 1.0 - 2.0 / n_e
    r = 12.0 / (n_e * n_e)
    return (n_s, r)


def inflation_energy_scale_gev(
    tensor_to_scalar_r: float,
    *,
    a_s: float = PLANCK18_A_S,
) -> float:
    """Compute the energy scale of inflation :math:`V^{1/4}` in GeV.

    Evaluates the standard single-field slow-roll relation linking the
    primordial tensor-to-scalar ratio :math:`r` and scalar amplitude :math:`A_s`
    to the inflationary potential energy density (Baumann 2009; Planck
    Collaboration 2020, A&A, 641, A10):

    .. math::

        V^{1/4} = 1.06 \\times 10^{16}\\,\\mathrm{GeV}
        \\left(\\frac{r}{0.01}\\right)^{1/4}
        \\left(\\frac{A_s}{2.1 \\times 10^{-9}}\\right)^{1/4}

    Parameters
    ----------
    tensor_to_scalar_r : float
        Tensor-to-scalar ratio :math:`r \\ge 0` (finite non-negative).
    a_s : float, optional
        Dimensionless scalar power amplitude :math:`A_s` (strictly positive;
        default ``2.1e-9``).

    Returns
    -------
    float
        Inflationary energy scale :math:`V^{1/4}` in GeV. Returns ``0.0`` when
        ``tensor_to_scalar_r == 0.0``.

    Raises
    ------
    ValueError
        If ``tensor_to_scalar_r`` is negative or non-finite, or ``a_s`` is not
        finite and strictly positive.
    """
    r = _require_non_negative_float(tensor_to_scalar_r, "tensor_to_scalar_r")
    amp = _require_positive_float(a_s, "a_s")

    if r == 0.0:
        return 0.0

    r_factor = math.pow(r / INFLATION_SCALE_REF_R, 0.25)
    a_s_factor = math.pow(amp / PLANCK18_A_S, 0.25)
    return INFLATION_SCALE_REF_GEV * r_factor * a_s_factor


def lyth97_field_excursion_m_pl(
    tensor_to_scalar_r: float,
    *,
    delta_n_efolds: float = DEFAULT_LYTH_DELTA_N_EFOLDS,
) -> float:
    """Compute the Lyth (1997) lower bound on the inflaton field excursion.

    Evaluates the lower bound on the inflaton field displacement in units of the
    reduced Planck mass :math:`M_{\\mathrm{Pl}} = (8\\pi G)^{-1/2}` over an
    interval of :math:`\\Delta N` e-folds (Lyth 1997, Phys. Rev. Lett., 78,
    1861; Baumann 2009):

    .. math::

        \\frac{\\Delta\\phi}{M_{\\mathrm{Pl}}} \\ge \\sqrt{\\frac{r}{8}}\\,\\Delta N

    For observable CMB scales (:math:`\\Delta N \\approx 4`) or total inflation
    duration (:math:`\\Delta N \\approx 50`), detectable primordial tensor modes
    (:math:`r \\gtrsim 0.01`) imply a super-Planckian total field excursion
    :math:`\\Delta\\phi \\gtrsim M_{\\mathrm{Pl}}`.

    Parameters
    ----------
    tensor_to_scalar_r : float
        Tensor-to-scalar ratio :math:`r \\ge 0` (finite non-negative).
    delta_n_efolds : float, optional
        Number of e-folds :math:`\\Delta N` over which the excursion is bounded
        (strictly positive; default ``4.0`` for observable CMB multipoles).

    Returns
    -------
    float
        Lower bound on :math:`\\Delta\\phi / M_{\\mathrm{Pl}}`. Returns ``0.0``
        when ``tensor_to_scalar_r == 0.0``.

    Raises
    ------
    ValueError
        If ``tensor_to_scalar_r`` is negative or non-finite, or
        ``delta_n_efolds`` is not finite and strictly positive.
    """
    r = _require_non_negative_float(tensor_to_scalar_r, "tensor_to_scalar_r")
    delta_n = _require_positive_float(delta_n_efolds, "delta_n_efolds")

    if r == 0.0:
        return 0.0

    return math.sqrt(r / 8.0) * delta_n


def tensor_power_from_r(a_s: float, tensor_to_scalar_r: float) -> float:
    """Compute the primordial tensor power spectrum amplitude :math:`A_t`.

    Evaluates :math:`A_t = r\\,A_s` from the definition of the tensor-to-scalar
    ratio :math:`r \\equiv \\mathcal{P}_t(k_*) / \\mathcal{P}_{\\mathcal{R}}(k_*)`
    (Liddle & Lyth 2000; Planck Collaboration 2020, A&A, 641, A10).

    Parameters
    ----------
    a_s : float
        Dimensionless scalar power amplitude :math:`A_s` (strictly positive).
    tensor_to_scalar_r : float
        Tensor-to-scalar ratio :math:`r \\ge 0` (finite non-negative).

    Returns
    -------
    float
        Dimensionless primordial tensor power amplitude :math:`A_t = r\\,A_s`.

    Raises
    ------
    ValueError
        If ``a_s`` is not finite and strictly positive, or ``tensor_to_scalar_r``
        is negative or non-finite.
    """
    amp = _require_positive_float(a_s, "a_s")
    r = _require_non_negative_float(tensor_to_scalar_r, "tensor_to_scalar_r")
    return r * amp


def evaluate_slow_roll_inflation(
    epsilon_v: float,
    eta_v: float,
    *,
    a_s: float = PLANCK18_A_S,
    delta_n_efolds: float = DEFAULT_LYTH_DELTA_N_EFOLDS,
) -> SlowRollInflationSummary:
    """Evaluate a complete bundle of slow-roll inflationary diagnostics.

    Parameters
    ----------
    epsilon_v : float
        First potential slow-roll parameter :math:`\\epsilon_V > 0`.
    eta_v : float
        Second potential slow-roll parameter :math:`\\eta_V`.
    a_s : float, optional
        Dimensionless scalar power amplitude :math:`A_s` (default ``2.1e-9``).
    delta_n_efolds : float, optional
        Number of e-folds :math:`\\Delta N` for the Lyth bound (default ``4.0``).

    Returns
    -------
    SlowRollInflationSummary
        Frozen summary dataclass containing :math:`(n_s, r, n_t)`, tensor
        amplitude :math:`A_t`, energy scale :math:`V^{1/4}`, and Lyth field
        excursion bound.
    """
    eps = _require_positive_float(epsilon_v, "epsilon_v")
    eta = _require_finite_float(eta_v, "eta_v")
    amp = _require_positive_float(a_s, "a_s")
    delta_n = _require_positive_float(delta_n_efolds, "delta_n_efolds")

    n_s, r, n_t = slow_roll_observables(eps, eta)
    a_t = tensor_power_from_r(amp, r)
    v_quarter = inflation_energy_scale_gev(r, a_s=amp)
    delta_phi = lyth97_field_excursion_m_pl(r, delta_n_efolds=delta_n)

    return SlowRollInflationSummary(
        epsilon_v=eps,
        eta_v=eta,
        n_s=n_s,
        r=r,
        n_t=n_t,
        a_s=amp,
        a_t=a_t,
        energy_scale_gev=v_quarter,
        lyth_delta_phi_m_pl=delta_phi,
        delta_n_efolds=delta_n,
    )


def evaluate_starobinsky80_inflation(
    n_efolds: float = DEFAULT_STAROBINSKY_N_EFOLDS,
    *,
    a_s: float = PLANCK18_A_S,
    delta_n_efolds: float = DEFAULT_LYTH_DELTA_N_EFOLDS,
) -> StarobinskyInflationSummary:
    """Evaluate a complete bundle of Starobinsky (1980) :math:`R^2` inflation diagnostics.

    Parameters
    ----------
    n_efolds : float, optional
        Number of e-folds :math:`N_e` before the end of inflation (default ``55.0``).
    a_s : float, optional
        Dimensionless scalar power amplitude :math:`A_s` (default ``2.1e-9``).
    delta_n_efolds : float, optional
        Number of e-folds :math:`\\Delta N` for the Lyth bound (default ``4.0``).

    Returns
    -------
    StarobinskyInflationSummary
        Frozen summary dataclass containing leading-order :math:`(n_s, r)`,
        consistency-relation :math:`n_t = -r / 8`, tensor amplitude :math:`A_t`,
        energy scale :math:`V^{1/4}`, and Lyth field excursion bound.
    """
    n_e = _require_positive_float(n_efolds, "n_efolds")
    amp = _require_positive_float(a_s, "a_s")
    delta_n = _require_positive_float(delta_n_efolds, "delta_n_efolds")

    n_s, r = starobinsky80_predictions(n_e)
    n_t = -r / 8.0
    a_t = tensor_power_from_r(amp, r)
    v_quarter = inflation_energy_scale_gev(r, a_s=amp)
    delta_phi = lyth97_field_excursion_m_pl(r, delta_n_efolds=delta_n)

    return StarobinskyInflationSummary(
        n_efolds=n_e,
        n_s=n_s,
        r=r,
        n_t=n_t,
        a_s=amp,
        a_t=a_t,
        energy_scale_gev=v_quarter,
        lyth_delta_phi_m_pl=delta_phi,
        delta_n_efolds=delta_n,
    )
