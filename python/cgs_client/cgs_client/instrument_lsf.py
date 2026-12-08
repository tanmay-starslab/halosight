"""Pure-Python observatory spectrograph LSF & detection-limit utilities.

Zero-dependency, offline, ``mypy --strict``-clean routines for modeling
spectrograph Line-Spread Functions (LSFs) and unresolved absorption-line
detection limits across major UV, optical, and IR spectrographs:

- :class:`SpectrographPreset` frozen dataclass and canonical observatory
  presets (:data:`HST_COS_G130M`, :data:`HST_COS_G160M`, :data:`KECK_HIRES`,
  :data:`VLT_UVES`, :data:`JWST_NIRSPEC_H`, :data:`SDSS_BOSS`), with
  case- and separator-insensitive lookup via :func:`get_preset` and
  enumeration via :func:`list_presets`.
- :func:`resolving_power_to_fwhm_kms` and :func:`fwhm_kms_to_sigma_kms`
  for converting spectral resolving power :math:`R = \\lambda / \\Delta\\lambda`
  into velocity FWHM and Gaussian dispersion :math:`\\sigma_{\\mathrm{LSF}}`.
- :func:`convolve_gaussian_lsf` for exact area-conserving discrete Gaussian
  LSF convolution on uniform or near-uniform velocity grids, preserving flat
  continuum (``1.0 -> 1.0``) to machine precision and conserving total
  equivalent width :math:`\\int (1 - F)\\,dv`.
- :func:`min_detectable_ew_ma` for unresolved :math:`n\\sigma` rest-frame
  equivalent-width detection limits following standard QSO absorption-line
  spectroscopy (e.g., Keeney et al. 2012, PASP, 124, 830; Tumlinson et al.
  2013, ApJ, 777, 59).
- :func:`min_detectable_log_n_cm2` for optically thin linear Curve-of-Growth
  column-density detection limits (Spitzer 1978; Draine 2011).
"""

from __future__ import annotations

import bisect
import math
import numbers
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Final

__all__ = [
    "ELECTRON_CHARGE_ESU",
    "ELECTRON_MASS_G",
    "FWHM_TO_SIGMA",
    "HST_COS_G130M",
    "HST_COS_G160M",
    "JWST_NIRSPEC_H",
    "KECK_HIRES",
    "LINEAR_COG_PREFACTOR_CM2_A",
    "SDSS_BOSS",
    "SPECTROGRAPH_PRESETS",
    "SPEED_OF_LIGHT_CMS",
    "SPEED_OF_LIGHT_KMS",
    "VLT_UVES",
    "SpectrographPreset",
    "convolve_gaussian_lsf",
    "fwhm_kms_to_sigma_kms",
    "get_preset",
    "list_presets",
    "min_detectable_ew_ma",
    "min_detectable_log_n_cm2",
    "resolving_power_to_fwhm_kms",
]

#: Exact speed of light in vacuum :math:`c` [km s^-1].
SPEED_OF_LIGHT_KMS: Final[float] = 299_792.458

#: Exact speed of light in vacuum :math:`c` [cm s^-1].
SPEED_OF_LIGHT_CMS: Final[float] = 2.997_924_58e10

#: Electron mass :math:`m_e` [g] (CODATA 2018).
ELECTRON_MASS_G: Final[float] = 9.109_383_701_5e-28

#: Elementary charge :math:`e` [statC / esu] (CODATA 2018).
ELECTRON_CHARGE_ESU: Final[float] = 4.803_204_712_570_263e-10

#: Gaussian FWHM-to-sigma factor :math:`1 / (2 \\sqrt{2 \\ln 2})`.
FWHM_TO_SIGMA: Final[float] = 1.0 / (2.0 * math.sqrt(2.0 * math.log(2.0)))

#: Optically thin linear Curve-of-Growth prefactor
#: :math:`(m_e c^2 / (\\pi e^2)) \\times 10^5` [cm^-2 A^2 mA^-1]
#: such that :math:`N = C_{\\mathrm{CoG}} \\times W_r[\\mathrm{m\\AA}] / (f \\lambda_0^2[\\mathrm{\\AA}^2])`.
#: Numerically :math:`\\approx 1.1295835 \\times 10^{17}` (Spitzer 1978; Draine 2011).
LINEAR_COG_PREFACTOR_CM2_A: Final[float] = (
    (ELECTRON_MASS_G * SPEED_OF_LIGHT_CMS * SPEED_OF_LIGHT_CMS)
    / (math.pi * ELECTRON_CHARGE_ESU * ELECTRON_CHARGE_ESU)
    * 1.0e5
)

#: Kernel truncation half-width in units of Gaussian sigma (:math:`\\exp(-18) \\approx 1.5 \\times 10^{-8}`).
_KERNEL_TRUNCATION_SIGMA: Final[float] = 6.0


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, numbers.Real):
        raise ValueError(f"{name} must be a finite real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_non_negative_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


def _normalize_preset_key(name: str) -> str:
    return name.strip().upper().replace("-", "_").replace(" ", "_")


def resolving_power_to_fwhm_kms(resolving_power: float) -> float:
    """Convert spectral resolving power :math:`R = \\lambda / \\Delta\\lambda` to velocity FWHM.

    Computes :math:`\\mathrm{FWHM} = c / R` in :math:`\\mathrm{km\\,s^{-1}}`.

    Args:
        resolving_power: Dimensionless spectral resolving power :math:`R > 0`.

    Returns:
        Instrumental LSF full width at half maximum in :math:`\\mathrm{km\\,s^{-1}}`.

    Raises:
        ValueError: If ``resolving_power`` is boolean, non-real, non-finite, or ``<= 0``.
    """
    r_val = _require_positive_float(resolving_power, "resolving_power")
    return SPEED_OF_LIGHT_KMS / r_val


def fwhm_kms_to_sigma_kms(fwhm_kms: float) -> float:
    """Convert Gaussian velocity FWHM to standard deviation :math:`\\sigma`.

    Computes :math:`\\sigma = \\mathrm{FWHM} / (2 \\sqrt{2 \\ln 2})` in
    :math:`\\mathrm{km\\,s^{-1}}`.

    Args:
        fwhm_kms: Gaussian full width at half maximum in :math:`\\mathrm{km\\,s^{-1}}` (``> 0``).

    Returns:
        Gaussian standard deviation :math:`\\sigma` in :math:`\\mathrm{km\\,s^{-1}}`.

    Raises:
        ValueError: If ``fwhm_kms`` is boolean, non-real, non-finite, or ``<= 0``.
    """
    fwhm_val = _require_positive_float(fwhm_kms, "fwhm_kms")
    return fwhm_val * FWHM_TO_SIGMA


@dataclass(frozen=True)
class SpectrographPreset:
    """Immutable specification for an observatory spectrograph configuration.

    Attributes:
        name: Canonical preset identifier (e.g. ``"HST_COS_G130M"``).
        resolving_power: Nominal spectral resolving power :math:`R = \\lambda / \\Delta\\lambda`.
        fwhm_kms: Nominal velocity FWHM :math:`c / R` in :math:`\\mathrm{km\\,s^{-1}}`.
        lambda_min_a: Nominal minimum wavelength coverage in Angstroms.
        lambda_max_a: Nominal maximum wavelength coverage in Angstroms.
        pixel_sampling_kms: Nominal pixel dispersion in :math:`\\mathrm{km\\,s^{-1}\\,pixel^{-1}}`.
        notes: Literature and instrument-handbook reference summary.
    """

    name: str
    resolving_power: float
    fwhm_kms: float
    lambda_min_a: float
    lambda_max_a: float
    pixel_sampling_kms: float
    notes: str

    def __post_init__(self) -> None:
        if not isinstance(self.name, str) or not self.name.strip():
            raise ValueError(f"name must be a non-empty string, got {self.name!r}")
        _require_positive_float(self.resolving_power, "resolving_power")
        _require_positive_float(self.fwhm_kms, "fwhm_kms")
        lam_min = _require_positive_float(self.lambda_min_a, "lambda_min_a")
        lam_max = _require_positive_float(self.lambda_max_a, "lambda_max_a")
        if lam_max <= lam_min:
            raise ValueError(
                f"lambda_max_a ({lam_max!r}) must be strictly greater than lambda_min_a ({lam_min!r})"
            )
        _require_positive_float(self.pixel_sampling_kms, "pixel_sampling_kms")
        if not isinstance(self.notes, str):
            raise ValueError(f"notes must be a string, got {type(self.notes).__name__}")

    @property
    def sigma_kms(self) -> float:
        """Gaussian LSF dispersion :math:`\\sigma_{\\mathrm{LSF}}` in :math:`\\mathrm{km\\,s^{-1}}`."""
        return fwhm_kms_to_sigma_kms(self.fwhm_kms)

    @property
    def pixels_per_resel(self) -> float:
        """Nominal number of pixels per resolution element (:math:`\\mathrm{FWHM} / \\Delta v_{\\mathrm{pix}}`)."""
        return self.fwhm_kms / self.pixel_sampling_kms


#: HST/COS G130M FUV medium-resolution grating (Green et al. 2012, ApJ, 744, 60).
HST_COS_G130M: Final[SpectrographPreset] = SpectrographPreset(
    name="HST_COS_G130M",
    resolving_power=18_000.0,
    fwhm_kms=SPEED_OF_LIGHT_KMS / 18_000.0,
    lambda_min_a=1_135.0,
    lambda_max_a=1_460.0,
    pixel_sampling_kms=2.3,
    notes="HST/COS G130M FUV grating, R~16,000-21,000 (Green et al. 2012, ApJ, 744, 60; COS Handbook).",
)

#: HST/COS G160M FUV medium-resolution grating (Green et al. 2012, ApJ, 744, 60).
HST_COS_G160M: Final[SpectrographPreset] = SpectrographPreset(
    name="HST_COS_G160M",
    resolving_power=19_000.0,
    fwhm_kms=SPEED_OF_LIGHT_KMS / 19_000.0,
    lambda_min_a=1_405.0,
    lambda_max_a=1_775.0,
    pixel_sampling_kms=2.3,
    notes="HST/COS G160M FUV grating, R~16,000-21,000 (Green et al. 2012, ApJ, 744, 60; COS Handbook).",
)

#: Keck I/HIRES optical echelle spectrograph (Vogt et al. 1994, SPIE, 2198, 362).
KECK_HIRES: Final[SpectrographPreset] = SpectrographPreset(
    name="KECK_HIRES",
    resolving_power=45_000.0,
    fwhm_kms=SPEED_OF_LIGHT_KMS / 45_000.0,
    lambda_min_a=3_000.0,
    lambda_max_a=10_000.0,
    pixel_sampling_kms=1.3,
    notes='Keck I/HIRES echelle spectrograph, ~0.86" C1 decker (Vogt et al. 1994, SPIE, 2198, 362).',
)

#: VLT/UVES optical echelle spectrograph (Dekker et al. 2000, SPIE, 4008, 534).
VLT_UVES: Final[SpectrographPreset] = SpectrographPreset(
    name="VLT_UVES",
    resolving_power=50_000.0,
    fwhm_kms=SPEED_OF_LIGHT_KMS / 50_000.0,
    lambda_min_a=3_000.0,
    lambda_max_a=11_000.0,
    pixel_sampling_kms=1.5,
    notes='VLT/UVES echelle spectrograph, ~0.8" slit (Dekker et al. 2000, SPIE, 4008, 534).',
)

#: JWST/NIRSpec high-resolution gratings G140H/G235H/G395H (Jakobsen et al. 2022, A&A, 661, A80).
JWST_NIRSPEC_H: Final[SpectrographPreset] = SpectrographPreset(
    name="JWST_NIRSPEC_H",
    resolving_power=2_700.0,
    fwhm_kms=SPEED_OF_LIGHT_KMS / 2_700.0,
    lambda_min_a=7_000.0,
    lambda_max_a=52_700.0,
    pixel_sampling_kms=45.0,
    notes="JWST/NIRSpec high-resolution gratings G140H/G235H/G395H (Jakobsen et al. 2022, A&A, 661, A80).",
)

#: SDSS-III/IV BOSS optical spectrograph (Smee et al. 2013, AJ, 146, 32).
SDSS_BOSS: Final[SpectrographPreset] = SpectrographPreset(
    name="SDSS_BOSS",
    resolving_power=2_000.0,
    fwhm_kms=SPEED_OF_LIGHT_KMS / 2_000.0,
    lambda_min_a=3_600.0,
    lambda_max_a=10_400.0,
    pixel_sampling_kms=69.0,
    notes="SDSS/BOSS optical spectrograph, log-lambda grid d(log10 lambda)=1e-4 (Smee et al. 2013, AJ, 146, 32).",
)

_CANONICAL_PRESETS: Final[tuple[SpectrographPreset, ...]] = (
    HST_COS_G130M,
    HST_COS_G160M,
    KECK_HIRES,
    VLT_UVES,
    JWST_NIRSPEC_H,
    SDSS_BOSS,
)

#: Read-only mapping of canonical preset names to :class:`SpectrographPreset` instances.
SPECTROGRAPH_PRESETS: Final[Mapping[str, SpectrographPreset]] = MappingProxyType(
    {preset.name: preset for preset in _CANONICAL_PRESETS}
)


def list_presets() -> tuple[SpectrographPreset, ...]:
    """Return all canonical observatory :class:`SpectrographPreset` entries."""
    return _CANONICAL_PRESETS


def get_preset(name: str) -> SpectrographPreset:
    """Look up a canonical :class:`SpectrographPreset` by name.

    Lookup is case-, hyphen-, and whitespace-insensitive (e.g.
    ``"hst-cos-g130m"``, ``"HST_COS_G130M"``, and ``"hst cos g130m"`` all
    resolve to :data:`HST_COS_G130M`).

    Args:
        name: Preset identifier string.

    Returns:
        Matching frozen :class:`SpectrographPreset`.

    Raises:
        ValueError: If ``name`` is not a non-empty string.
        KeyError: If no preset matches ``name``.
    """
    if not isinstance(name, str) or not name.strip():
        raise ValueError(f"name must be a non-empty string, got {name!r}")
    key = _normalize_preset_key(name)
    if key in SPECTROGRAPH_PRESETS:
        return SPECTROGRAPH_PRESETS[key]
    available = ", ".join(SPECTROGRAPH_PRESETS.keys())
    raise KeyError(f"Unknown spectrograph preset {name!r}; available presets: {available}")


def _validate_real_sequence(seq: Sequence[float], name: str) -> list[float]:
    if isinstance(seq, (str, bytes, bytearray, Mapping, set, frozenset)):
        raise ValueError(f"{name} must be a sequence of real numbers, got {type(seq).__name__}")
    try:
        iterator = iter(seq)
    except TypeError as exc:
        raise ValueError(f"{name} must be a sequence of real numbers, got {type(seq).__name__}") from exc
    out: list[float] = []
    for idx, item in enumerate(iterator):
        out.append(_require_finite_float(item, f"{name}[{idx}]"))
    return out


def _mirror_pad_grid(
    v_grid: list[float],
    f_grid: list[float],
    half_window: float,
) -> tuple[list[float], list[float]]:
    """Extend a 1D spectrum by mirror (Neumann) reflection across both endpoints."""
    n = len(v_grid)
    v0 = v_grid[0]
    vn = v_grid[-1]
    span = vn - v0
    period = 2 * (n - 1)

    left_v: list[float] = []
    left_f: list[float] = []
    k = 1
    while not left_v or (v0 - left_v[-1]) < half_window:
        m = k % period
        idx = m if m < n else period - m
        wraps = k // (n - 1)
        rem = k % (n - 1)
        if wraps % 2 == 0:
            dist = wraps * span + (v_grid[rem] - v0)
        else:
            dist = wraps * span + (vn - v_grid[n - 1 - rem])
        left_v.append(v0 - dist)
        left_f.append(f_grid[idx])
        k += 1
    left_v.reverse()
    left_f.reverse()

    right_v: list[float] = []
    right_f: list[float] = []
    k = 1
    while not right_v or (right_v[-1] - vn) < half_window:
        m = k % period
        idx = (n - 1 - m) if m < n else (m - (n - 1))
        wraps = k // (n - 1)
        rem = k % (n - 1)
        if wraps % 2 == 0:
            dist = wraps * span + (vn - v_grid[n - 1 - rem])
        else:
            dist = wraps * span + (v_grid[rem] - v0)
        right_v.append(vn + dist)
        right_f.append(f_grid[idx])
        k += 1

    return left_v + v_grid + right_v, left_f + f_grid + right_f


def convolve_gaussian_lsf(
    velocity_kms: Sequence[float],
    flux: Sequence[float],
    fwhm_kms: float,
) -> list[float]:
    """Convolve a 1D spectrum with an area-conserving Gaussian LSF in velocity space.

    Evaluates the quadrature-weighted discrete convolution with mirror
    (Neumann) reflection boundary conditions across the velocity-grid
    endpoints:

    .. math::

        F_{\\mathrm{conv}}(v_i) = \\frac{\\sum_j G_\\sigma(v_j - v_i)\\,\\Delta v_j\\,F_j}
        {\\sum_j G_\\sigma(v_j - v_i)\\,\\Delta v_j},

    where :math:`\\sigma = \\mathrm{FWHM} / (2\\sqrt{2\\ln 2})`,
    :math:`\\Delta v_j` are the trapezoidal integration weights on the
    mirror-extended velocity grid, and the sum is truncated at
    :math:`\\pm 6\\sigma` (:math:`\\exp(-18) \\approx 1.5 \\times 10^{-8}`).

    Mirror reflection guarantees that any flat continuum (``flux == 1.0``) is
    preserved to machine precision across the entire grid, conserves total
    trapezoidal equivalent width :math:`\\int (1 - F)\\,dv` even for
    absorption features near velocity-grid boundaries, and reproduces exact
    Gaussian broadening
    (:math:`\\sigma_{\\mathrm{out}}^2 = \\sigma_{\\mathrm{in}}^2 + \\sigma_{\\mathrm{LSF}}^2`).

    Args:
        velocity_kms: Strictly increasing velocity grid in :math:`\\mathrm{km\\,s^{-1}}`.
        flux: Spectrum flux array matching ``velocity_kms`` in length.
        fwhm_kms: Gaussian LSF full width at half maximum in :math:`\\mathrm{km\\,s^{-1}}` (``> 0``).

    Returns:
        Convolved flux values as a new ``list[float]`` with the same length as ``flux``.

    Raises:
        ValueError: If inputs are empty, mismatched in length, non-monotonic,
            contain booleans or non-finite values, or ``fwhm_kms <= 0``.
    """
    sigma = fwhm_kms_to_sigma_kms(fwhm_kms)
    v_grid = _validate_real_sequence(velocity_kms, "velocity_kms")
    f_grid = _validate_real_sequence(flux, "flux")

    n = len(v_grid)
    if n == 0:
        raise ValueError("velocity_kms and flux must not be empty")
    if len(f_grid) != n:
        raise ValueError(
            f"velocity_kms and flux must have the same length, got {n} and {len(f_grid)}"
        )
    if n == 1:
        return [f_grid[0]]

    for i in range(1, n):
        if v_grid[i] <= v_grid[i - 1]:
            raise ValueError(
                f"velocity_kms must be strictly increasing; "
                f"velocity_kms[{i}]={v_grid[i]!r} <= velocity_kms[{i - 1}]={v_grid[i - 1]!r}"
            )

    span = v_grid[-1] - v_grid[0]
    # When sigma >= 3 * span, every non-DC Fourier mode of the mirror-reflected
    # spectrum is attenuated by exp(-pi^2 * sigma^2 / (2 * span^2)) < 1e-19,
    # so the exact convolved profile equals the trapezoidal mean flux.
    if sigma >= 3.0 * span:
        integral = 0.0
        for i in range(1, n):
            integral += 0.5 * (f_grid[i - 1] + f_grid[i]) * (v_grid[i] - v_grid[i - 1])
        mean_flux = integral / span
        return [mean_flux] * n

    half_window = _KERNEL_TRUNCATION_SIGMA * sigma
    pv, pf = _mirror_pad_grid(v_grid, f_grid, half_window)
    m_len = len(pv)

    # Trapezoidal cell widths for area-conserving quadrature on uniform or near-uniform grids.
    dv: list[float] = [0.0] * m_len
    dv[0] = 0.5 * (pv[1] - pv[0])
    for i in range(1, m_len - 1):
        dv[i] = 0.5 * (pv[i + 1] - pv[i - 1])
    dv[m_len - 1] = 0.5 * (pv[m_len - 1] - pv[m_len - 2])

    inv_two_sigma2 = 0.5 / (sigma * sigma)

    result: list[float] = [0.0] * n
    for i in range(n):
        vi = v_grid[i]
        lo = bisect.bisect_left(pv, vi - half_window)
        hi = bisect.bisect_right(pv, vi + half_window)

        weighted_flux = 0.0
        weight_sum = 0.0
        for j in range(lo, hi):
            diff = pv[j] - vi
            w = math.exp(-diff * diff * inv_two_sigma2) * dv[j]
            weighted_flux += w * pf[j]
            weight_sum += w

        result[i] = weighted_flux / weight_sum if weight_sum > 0.0 else f_grid[i]

    return result


def min_detectable_ew_ma(
    snr_per_pixel: float,
    pixel_width_a: float,
    fwhm_a: float,
    *,
    redshift: float = 0.0,
    n_sigma: float = 3.0,
) -> float:
    """Compute the unresolved :math:`n\\sigma` rest-frame equivalent-width detection limit.

    Evaluates

    .. math::

        W_{\\min} = \\frac{n\\sigma\\,\\sqrt{N_{\\mathrm{pix,res}}}\\,\\Delta\\lambda_{\\mathrm{pix}}}
        {(1 + z)\\,\\mathrm{S/N}} \\times 1000\\,\\mathrm{m\\AA},

    where :math:`N_{\\mathrm{pix,res}} = \\mathrm{FWHM}_\\lambda / \\Delta\\lambda_{\\mathrm{pix}}`
    is the number of pixels per spectral resolution element.

    Args:
        snr_per_pixel: Continuum signal-to-noise ratio per pixel (``> 0``).
        pixel_width_a: Observed-frame pixel width :math:`\\Delta\\lambda_{\\mathrm{pix}}` in Angstroms (``> 0``).
        fwhm_a: Observed-frame instrumental LSF FWHM in Angstroms (``> 0``).
        redshift: Absorber redshift :math:`z \\ge 0` (default ``0.0``).
        n_sigma: Detection significance threshold :math:`n\\sigma > 0` (default ``3.0``).

    Returns:
        Minimum detectable rest-frame equivalent width :math:`W_{\\min}` in milli-Angstroms (mA).

    Raises:
        ValueError: If any parameter is boolean, non-real, non-finite, or outside its valid domain.
    """
    snr_val = _require_positive_float(snr_per_pixel, "snr_per_pixel")
    pix_val = _require_positive_float(pixel_width_a, "pixel_width_a")
    fwhm_val = _require_positive_float(fwhm_a, "fwhm_a")
    z_val = _require_non_negative_float(redshift, "redshift")
    nsig_val = _require_positive_float(n_sigma, "n_sigma")

    n_pix_res = fwhm_val / pix_val
    ew_obs_a = (nsig_val * math.sqrt(n_pix_res) * pix_val) / snr_val
    ew_rest_a = ew_obs_a / (1.0 + z_val)
    return ew_rest_a * 1_000.0


def min_detectable_log_n_cm2(
    min_ew_ma: float,
    *,
    lambda_rest_a: float,
    f_osc: float,
) -> float:
    """Convert an optically thin rest-frame EW limit to :math:`\\log_{10}(N_{\\min} / \\mathrm{cm}^{-2})`.

    Uses the linear Curve-of-Growth relation (Spitzer 1978; Draine 2011):

    .. math::

        N_{\\min} = \\frac{m_e c^2}{\\pi e^2} \\times 10^5
        \\frac{W_{\\min}\\,[\\mathrm{m\\AA}]}{f_{\\mathrm{osc}}\\,\\lambda_{\\mathrm{rest}}^2\\,[\\mathrm{\\AA}^2]}.

    Args:
        min_ew_ma: Minimum detectable rest-frame equivalent width in milli-Angstroms (``> 0``).
        lambda_rest_a: Rest-frame transition wavelength in Angstroms (``> 0``).
        f_osc: Dimensionless oscillator strength :math:`f` (``> 0``).

    Returns:
        Base-10 logarithm of the minimum detectable column density,
        :math:`\\log_{10}(N_{\\min} / \\mathrm{cm}^{-2})`.

    Raises:
        ValueError: If any parameter is boolean, non-real, non-finite, or ``<= 0``.
    """
    ew_val = _require_positive_float(min_ew_ma, "min_ew_ma")
    lam_val = _require_positive_float(lambda_rest_a, "lambda_rest_a")
    f_val = _require_positive_float(f_osc, "f_osc")

    n_min_cm2 = LINEAR_COG_PREFACTOR_CM2_A * ew_val / (f_val * lam_val * lam_val)
    return math.log10(n_min_cm2)
