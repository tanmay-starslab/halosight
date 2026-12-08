"""Pure-Python X-ray He-like triplet diagnostics and photoionization parameter utilities.

Zero-dependency, offline utilities implementing standard X-ray photoionization
and He-like triplet plasma diagnostics for AGN warm absorbers, narrow-line
regions, starburst outflows, and circumgalactic/intergalactic plasmas:

- Tarter, Tucker & Salpeter (1969) / Kallman & Bautista (2001) X-ray ionization
  parameter :math:`\\xi = L_{\\mathrm{ion}} / (n_{\\mathrm{H}} r^2)` in
  :math:`\\mathrm{erg\\,cm\\,s^{-1}}` and its exact inverse distance in parsecs.
- Gabriel & Jordan (1969) / Porquet & Dubau (2000) He-like triplet
  temperature/mechanism diagnostic ratio :math:`G = (f + i) / r` with standard
  plasma-regime classification (photoionized, hybrid photo-collisional, and
  collisionally ionized).
- Density-sensitive He-like triplet ratio :math:`R = f / i` and the low-UV
  electron-density relation :math:`R(n_e) = R_0 / (1 + n_e / n_c)` with its
  exact analytical inverse :math:`n_e = n_c (R_0 / R - 1)` for
  :math:`0 < R \\le R_0` (Porquet & Dubau 2000; Porquet et al. 2001).
- Frozen atomic parameter table ``HE_LIKE_TRIPLET_PARAMS`` for O VII, Ne IX,
  Mg XI, and Si XIII, plus a frozen summary helper ``he_like_triplet_summary``.

All astronomical length constants follow IAU 2012/2015 exact CGS definitions.

References
----------
- Gabriel, A. H., & Jordan, C. (1969), MNRAS, 145, 241
  (interpretation of solar helium-like ion line intensities; :math:`R` and
  :math:`G` triplet diagnostics).
- Tarter, C. B., Tucker, W. H., & Salpeter, E. E. (1969), ApJ, 156, 943
  (interaction of X-ray sources with optically thin environments; definition of
  the ionization parameter :math:`\\xi = L / (n r^2)`).
- Porquet, D., & Dubau, J. (2000), A&AS, 143, 495
  (X-ray photoionized plasma diagnostics with He-like ions; Table 8 low-density
  limits :math:`R_0` and critical densities :math:`n_c`, and :math:`G > 4`
  photoionization criterion).
- Porquet, D., Mewe, R., Dubau, J., Raassen, A. J. J., & Kaastra, J. S. (2001),
  A&A, 376, 1113
  (line ratios for helium-like ions: applications to collision-dominated and
  hybrid plasmas for O VII, Ne IX, Mg XI, and Si XIII).
- Kallman, T., & Bautista, M. (2001), ApJS, 133, 221
  (photoionization and high-density gas; XSTAR ionization parameter
  conventions).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from types import MappingProxyType
from typing import Any, Final, Mapping

__all__ = [
    "AU_CM",
    "DEFAULT_OVII_N_CRIT_CM3",
    "DEFAULT_OVII_R0",
    "G_RATIO_HYBRID_MIN",
    "G_RATIO_PHOTOIONIZED_MIN",
    "HE_LIKE_TRIPLET_PARAMS",
    "PC_CM",
    "HeLikeTripletParams",
    "HeLikeTripletSummary",
    "he_like_density_from_r_ratio_cm3",
    "he_like_g_ratio",
    "he_like_r_ratio",
    "he_like_r_ratio_from_density",
    "he_like_triplet_summary",
    "radius_from_xray_xi_pc",
    "xray_ionization_parameter_xi",
]

#: Exact astronomical unit in cm (IAU 2012 Resolution B2).
AU_CM: Final[float] = 1.495_978_707e13

#: Parsec in cm defined as ``(648000 / pi) * AU_CM`` (IAU 2015 Resolution B2).
PC_CM: Final[float] = (648_000.0 / math.pi) * AU_CM

#: Default O VII low-density limit :math:`R_0` (Porquet & Dubau 2000, Table 8).
DEFAULT_OVII_R0: Final[float] = 3.95

#: Default O VII critical electron density :math:`n_c` in :math:`\\mathrm{cm}^{-3}`
#: (Porquet & Dubau 2000, Table 8).
DEFAULT_OVII_N_CRIT_CM3: Final[float] = 3.1e10

#: Threshold above which :math:`G = (f + i) / r` indicates photoionization
#: dominance (Porquet & Dubau 2000).
G_RATIO_PHOTOIONIZED_MIN: Final[float] = 4.0

#: Lower threshold for the hybrid photo-collisional :math:`G`-ratio regime
#: (Porquet & Dubau 2000; Porquet et al. 2001).
G_RATIO_HYBRID_MIN: Final[float] = 1.5


@dataclass(frozen=True)
class HeLikeTripletParams:
    """Atomic parameters for a He-like X-ray emission triplet.

    Parameters
    ----------
    ion:
        Canonical ion identifier (e.g. ``"OVII"``, ``"NeIX"``, ``"MgXI"``,
        ``"SiXIII"``).
    atomic_number:
        Nuclear charge :math:`Z`.
    r0:
        Low-density limit :math:`R_0 = \\lim_{n_e \\to 0} (f / i)` in the
        negligible-UV photoexcitation limit (Porquet & Dubau 2000;
        Porquet et al. 2001).
    n_crit_cm3:
        Critical electron density :math:`n_c` in :math:`\\mathrm{cm}^{-3}` at
        which :math:`R(n_c) = R_0 / 2`.
    lambda_r_angstrom:
        Rest-frame wavelength of the resonance (:math:`r`/`w`) transition
        :math:`1s^2\\,^1S_0 - 1s2p\\,^1P_1` in Angstroms.
    lambda_i_angstrom:
        Rest-frame wavelength of the intercombination (:math:`i`/`x+y`)
        transition :math:`1s^2\\,^1S_0 - 1s2p\\,^3P_{2,1}` in Angstroms.
    lambda_f_angstrom:
        Rest-frame wavelength of the forbidden (:math:`f`/`z`) transition
        :math:`1s^2\\,^1S_0 - 1s2s\\,^3S_1` in Angstroms.
    """

    ion: str
    atomic_number: int
    r0: float
    n_crit_cm3: float
    lambda_r_angstrom: float
    lambda_i_angstrom: float
    lambda_f_angstrom: float


@dataclass(frozen=True)
class HeLikeTripletSummary:
    """Combined He-like triplet plasma diagnostic summary.

    Parameters
    ----------
    ion:
        Canonical ion key from :data:`HE_LIKE_TRIPLET_PARAMS`.
    r_flux:
        Resonance (:math:`r`) line flux (positive, arbitrary consistent units).
    i_flux:
        Intercombination (:math:`i`) line flux (positive, consistent units).
    f_flux:
        Forbidden (:math:`f`) line flux (positive, consistent units).
    g_ratio:
        He-like :math:`G = (f + i) / r` ratio.
    mechanism:
        Plasma excitation regime classification: ``"photoionized"``
        (:math:`G > 4.0`), ``"hybrid_photo_collisional"``
        (:math:`1.5 \\le G \\le 4.0`), or ``"collisionally_ionized"``
        (:math:`G < 1.5`).
    r_ratio:
        He-like :math:`R = f / i` ratio.
    r0:
        Reference low-density limit :math:`R_0` for ``ion``.
    n_crit_cm3:
        Reference critical electron density :math:`n_c` in
        :math:`\\mathrm{cm}^{-3}` for ``ion``.
    n_e_cm3:
        Inferred electron density :math:`n_e` in :math:`\\mathrm{cm}^{-3}` for
        :math:`R < R_0`, or ``None`` when :math:`R \\ge R_0` (low-density
        limit where :math:`R` is insensitive to :math:`n_e`).
    in_low_density_limit:
        ``True`` if :math:`R \\ge R_0` (so ``n_e_cm3`` is ``None``), else
        ``False``.
    """

    ion: str
    r_flux: float
    i_flux: float
    f_flux: float
    g_ratio: float
    mechanism: str
    r_ratio: float
    r0: float
    n_crit_cm3: float
    n_e_cm3: float | None
    in_low_density_limit: bool


#: Frozen He-like triplet parameters from Porquet & Dubau (2000, Table 8) and
#: Porquet et al. (2001, A&A 376, 1113, Table 2) in the low-UV limit.
HE_LIKE_TRIPLET_PARAMS: Final[Mapping[str, HeLikeTripletParams]] = MappingProxyType(
    {
        "OVII": HeLikeTripletParams(
            ion="OVII",
            atomic_number=8,
            r0=3.95,
            n_crit_cm3=3.1e10,
            lambda_r_angstrom=21.602,
            lambda_i_angstrom=21.804,
            lambda_f_angstrom=22.101,
        ),
        "NeIX": HeLikeTripletParams(
            ion="NeIX",
            atomic_number=10,
            r0=3.17,
            n_crit_cm3=5.9e11,
            lambda_r_angstrom=13.447,
            lambda_i_angstrom=13.553,
            lambda_f_angstrom=13.699,
        ),
        "MgXI": HeLikeTripletParams(
            ion="MgXI",
            atomic_number=12,
            r0=2.66,
            n_crit_cm3=6.2e12,
            lambda_r_angstrom=9.169,
            lambda_i_angstrom=9.231,
            lambda_f_angstrom=9.314,
        ),
        "SiXIII": HeLikeTripletParams(
            ion="SiXIII",
            atomic_number=14,
            r0=2.33,
            n_crit_cm3=3.9e13,
            lambda_r_angstrom=6.648,
            lambda_i_angstrom=6.688,
            lambda_f_angstrom=6.740,
        ),
    }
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


def xray_ionization_parameter_xi(
    l_ion_erg_s: float,
    n_h_cm3: float,
    radius_cm: float,
) -> float:
    """Compute the Tarter, Tucker & Salpeter (1969) X-ray ionization parameter.

    Evaluates

    .. math::

        \\xi = \\frac{L_{\\mathrm{ion}}}{n_{\\mathrm{H}} r^2}

    in :math:`\\mathrm{erg\\,cm\\,s^{-1}}`, where :math:`L_{\\mathrm{ion}}` is
    the ionizing luminosity (conventionally 1--1000 Ryd; Kallman & Bautista
    2001), :math:`n_{\\mathrm{H}}` is the hydrogen number density in
    :math:`\\mathrm{cm}^{-3}`, and :math:`r` is the distance from the ionizing
    source in :math:`\\mathrm{cm}`.

    Parameters
    ----------
    l_ion_erg_s:
        Ionizing luminosity :math:`L_{\\mathrm{ion}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (strictly positive).
    n_h_cm3:
        Hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (strictly positive).
    radius_cm:
        Distance :math:`r` from the ionizing source in :math:`\\mathrm{cm}`
        (strictly positive).

    Returns
    -------
    float
        Ionization parameter :math:`\\xi` in :math:`\\mathrm{erg\\,cm\\,s^{-1}}`.

    Raises
    ------
    ValueError
        If any input is non-numeric, boolean, non-finite, non-positive, or if
        the evaluated ratio overflows to a non-finite value.
    """
    l_ion = _validate_positive(l_ion_erg_s, "l_ion_erg_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    r_cm = _validate_positive(radius_cm, "radius_cm")

    xi = (l_ion / n_h) / r_cm / r_cm
    if not math.isfinite(xi):
        raise ValueError(
            "xray_ionization_parameter_xi overflowed to a non-finite value "
            f"for l_ion_erg_s={l_ion!r}, n_h_cm3={n_h!r}, radius_cm={r_cm!r}"
        )
    return xi


def radius_from_xray_xi_pc(
    l_ion_erg_s: float,
    n_h_cm3: float,
    xi_erg_cm_s: float,
) -> float:
    """Invert the X-ray ionization parameter to obtain the source distance in parsecs.

    Evaluates the exact inverse of :func:`xray_ionization_parameter_xi`:

    .. math::

        r_{\\mathrm{pc}} = \\frac{1}{\\mathrm{PC\\_CM}}
        \\sqrt{\\frac{L_{\\mathrm{ion}}}{n_{\\mathrm{H}}\\,\\xi}}

    Parameters
    ----------
    l_ion_erg_s:
        Ionizing luminosity :math:`L_{\\mathrm{ion}}` in
        :math:`\\mathrm{erg\\,s^{-1}}` (strictly positive).
    n_h_cm3:
        Hydrogen number density :math:`n_{\\mathrm{H}}` in
        :math:`\\mathrm{cm}^{-3}` (strictly positive).
    xi_erg_cm_s:
        X-ray ionization parameter :math:`\\xi` in
        :math:`\\mathrm{erg\\,cm\\,s^{-1}}` (strictly positive).

    Returns
    -------
    float
        Distance from the ionizing source in parsecs (:math:`\\mathrm{pc}`).

    Raises
    ------
    ValueError
        If any input is non-numeric, boolean, non-finite, non-positive, or if
        the evaluated distance is non-finite.
    """
    l_ion = _validate_positive(l_ion_erg_s, "l_ion_erg_s")
    n_h = _validate_positive(n_h_cm3, "n_h_cm3")
    xi = _validate_positive(xi_erg_cm_s, "xi_erg_cm_s")

    r_sq_cm2 = (l_ion / n_h) / xi
    if not math.isfinite(r_sq_cm2):
        raise ValueError(
            "radius_from_xray_xi_pc overflowed to a non-finite value "
            f"for l_ion_erg_s={l_ion!r}, n_h_cm3={n_h!r}, xi_erg_cm_s={xi!r}"
        )
    r_pc = math.sqrt(r_sq_cm2) / PC_CM
    if not math.isfinite(r_pc):
        raise ValueError(
            "radius_from_xray_xi_pc produced a non-finite distance "
            f"for l_ion_erg_s={l_ion!r}, n_h_cm3={n_h!r}, xi_erg_cm_s={xi!r}"
        )
    return r_pc


def he_like_g_ratio(
    f_flux: float,
    i_flux: float,
    r_flux: float,
) -> tuple[float, str]:
    """Compute the He-like triplet :math:`G`-ratio and excitation mechanism.

    Evaluates the Gabriel & Jordan (1969) / Porquet & Dubau (2000) diagnostic
    ratio:

    .. math::

        G = \\frac{f + i}{r}

    and classifies the dominant plasma excitation mechanism:

    - ``"photoionized"`` if :math:`G > 4.0`
    - ``"hybrid_photo_collisional"`` if :math:`1.5 \\le G \\le 4.0`
    - ``"collisionally_ionized"`` if :math:`G < 1.5`

    Parameters
    ----------
    f_flux:
        Forbidden (:math:`f`/`z`) line flux (strictly positive).
    i_flux:
        Intercombination (:math:`i`/`x+y`) line flux (strictly positive).
    r_flux:
        Resonance (:math:`r`/`w`) line flux (strictly positive).

    Returns
    -------
    tuple[float, str]
        ``(g_ratio, mechanism)`` where ``mechanism`` is one of
        ``"photoionized"``, ``"hybrid_photo_collisional"``, or
        ``"collisionally_ionized"``.

    Raises
    ------
    ValueError
        If any flux is non-numeric, boolean, non-finite, or non-positive, or if
        the evaluated ratio is non-finite.
    """
    f_val = _validate_positive(f_flux, "f_flux")
    i_val = _validate_positive(i_flux, "i_flux")
    r_val = _validate_positive(r_flux, "r_flux")

    g_ratio = (f_val + i_val) / r_val
    if not math.isfinite(g_ratio):
        raise ValueError(
            "he_like_g_ratio overflowed to a non-finite value "
            f"for f_flux={f_val!r}, i_flux={i_val!r}, r_flux={r_val!r}"
        )

    if g_ratio > G_RATIO_PHOTOIONIZED_MIN:
        mechanism = "photoionized"
    elif g_ratio >= G_RATIO_HYBRID_MIN:
        mechanism = "hybrid_photo_collisional"
    else:
        mechanism = "collisionally_ionized"

    return (g_ratio, mechanism)


def he_like_r_ratio(f_flux: float, i_flux: float) -> float:
    """Compute the density-sensitive He-like triplet :math:`R`-ratio.

    Evaluates :math:`R = f / i` (Gabriel & Jordan 1969; Porquet & Dubau 2000).

    Parameters
    ----------
    f_flux:
        Forbidden (:math:`f`/`z`) line flux (strictly positive).
    i_flux:
        Intercombination (:math:`i`/`x+y`) line flux (strictly positive).

    Returns
    -------
    float
        He-like :math:`R = f / i` ratio.

    Raises
    ------
    ValueError
        If either flux is non-numeric, boolean, non-finite, or non-positive, or
        if the ratio is non-finite.
    """
    f_val = _validate_positive(f_flux, "f_flux")
    i_val = _validate_positive(i_flux, "i_flux")

    r_ratio = f_val / i_val
    if not math.isfinite(r_ratio):
        raise ValueError(
            f"he_like_r_ratio overflowed to a non-finite value for f_flux={f_val!r}, i_flux={i_val!r}"
        )
    return r_ratio


def he_like_r_ratio_from_density(
    n_e_cm3: float,
    *,
    r0: float = DEFAULT_OVII_R0,
    n_crit_cm3: float = DEFAULT_OVII_N_CRIT_CM3,
) -> float:
    """Predict the He-like :math:`R`-ratio from electron density in the low-UV limit.

    Evaluates the Porquet & Dubau (2000, Table 8) density relation:

    .. math::

        R(n_e) = \\frac{R_0}{1 + n_e / n_c}

    with default parameters for O VII (:math:`R_0 = 3.95`,
    :math:`n_c = 3.1 \\times 10^{10}\\,\\mathrm{cm}^{-3}`).

    Parameters
    ----------
    n_e_cm3:
        Electron number density :math:`n_e` in :math:`\\mathrm{cm}^{-3}`
        (non-negative).
    r0:
        Low-density limit :math:`R_0` (strictly positive; default ``3.95``).
    n_crit_cm3:
        Critical electron density :math:`n_c` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive; default ``3.1e10``).

    Returns
    -------
    float
        Predicted :math:`R`-ratio in :math:`(0, R_0]`.

    Raises
    ------
    ValueError
        If ``n_e_cm3`` is negative or invalid, or if ``r0`` or ``n_crit_cm3``
        is non-positive or invalid.
    """
    n_e = _validate_non_negative(n_e_cm3, "n_e_cm3")
    r0_val = _validate_positive(r0, "r0")
    n_c = _validate_positive(n_crit_cm3, "n_crit_cm3")

    if n_e == 0.0:
        return r0_val

    ratio = n_e / n_c
    if not math.isfinite(ratio):
        raise ValueError(
            f"n_e_cm3 / n_crit_cm3 overflowed for n_e_cm3={n_e!r}, n_crit_cm3={n_c!r}"
        )
    return r0_val / (1.0 + ratio)


def he_like_density_from_r_ratio_cm3(
    r_ratio: float,
    *,
    r0: float = DEFAULT_OVII_R0,
    n_crit_cm3: float = DEFAULT_OVII_N_CRIT_CM3,
) -> float:
    """Invert the He-like :math:`R`-ratio to obtain electron density in :math:`\\mathrm{cm}^{-3}`.

    Evaluates the exact inverse of :func:`he_like_r_ratio_from_density`:

    .. math::

        n_e = n_c \\left(\\frac{R_0}{R} - 1\\right), \\qquad 0 < R \\le R_0

    with default parameters for O VII (:math:`R_0 = 3.95`,
    :math:`n_c = 3.1 \\times 10^{10}\\,\\mathrm{cm}^{-3}`).

    Parameters
    ----------
    r_ratio:
        Observed He-like :math:`R = f / i` ratio, required to satisfy
        :math:`0 < R \\le R_0`.
    r0:
        Low-density limit :math:`R_0` (strictly positive; default ``3.95``).
    n_crit_cm3:
        Critical electron density :math:`n_c` in :math:`\\mathrm{cm}^{-3}`
        (strictly positive; default ``3.1e10``).

    Returns
    -------
    float
        Inferred electron number density :math:`n_e` in
        :math:`\\mathrm{cm}^{-3}` (non-negative; ``0.0`` when ``r_ratio == r0``).

    Raises
    ------
    ValueError
        If ``r_ratio`` is not in :math:`(0, R_0]`, if ``r0`` or ``n_crit_cm3``
        is non-positive or invalid, or if the evaluated density overflows.
    """
    r_val = _validate_positive(r_ratio, "r_ratio")
    r0_val = _validate_positive(r0, "r0")
    n_c = _validate_positive(n_crit_cm3, "n_crit_cm3")

    if r_val > r0_val:
        raise ValueError(
            f"r_ratio must satisfy 0 < r_ratio <= r0 ({r0_val!r}), got {r_val!r}"
        )
    if r_val == r0_val:
        return 0.0

    n_e = n_c * (r0_val / r_val - 1.0)
    if not math.isfinite(n_e):
        raise ValueError(
            "he_like_density_from_r_ratio_cm3 overflowed to a non-finite value "
            f"for r_ratio={r_val!r}, r0={r0_val!r}, n_crit_cm3={n_c!r}"
        )
    return n_e


def he_like_triplet_summary(
    ion: str,
    r_flux: float,
    i_flux: float,
    f_flux: float,
) -> HeLikeTripletSummary:
    """Compute a complete He-like triplet diagnostic summary for a tabulated ion.

    Combines :func:`he_like_g_ratio`, :func:`he_like_r_ratio`, and
    :func:`he_like_density_from_r_ratio_cm3` using the atomic parameters in
    :data:`HE_LIKE_TRIPLET_PARAMS`. When the observed :math:`R`-ratio satisfies
    :math:`R \\ge R_0` (the low-density limit where :math:`R` saturates),
    ``n_e_cm3`` is reported as ``None`` and ``in_low_density_limit`` is
    ``True``.

    Parameters
    ----------
    ion:
        Ion key in :data:`HE_LIKE_TRIPLET_PARAMS` (one of ``"OVII"``,
        ``"NeIX"``, ``"MgXI"``, ``"SiXIII"``).
    r_flux:
        Resonance (:math:`r`/`w`) line flux (strictly positive).
    i_flux:
        Intercombination (:math:`i`/`x+y`) line flux (strictly positive).
    f_flux:
        Forbidden (:math:`f`/`z`) line flux (strictly positive).

    Returns
    -------
    HeLikeTripletSummary
        Frozen dataclass containing the :math:`G`-ratio, excitation mechanism,
        :math:`R`-ratio, ion reference parameters, and inferred electron
        density (or ``None`` in the low-density limit).

    Raises
    ------
    ValueError
        If ``ion`` is not a recognized key in :data:`HE_LIKE_TRIPLET_PARAMS` or
        if any line flux is invalid or non-positive.
    """
    if not isinstance(ion, str) or ion not in HE_LIKE_TRIPLET_PARAMS:
        valid_ions = ", ".join(sorted(HE_LIKE_TRIPLET_PARAMS))
        raise ValueError(f"Unknown He-like ion {ion!r}; expected one of: {valid_ions}")

    params = HE_LIKE_TRIPLET_PARAMS[ion]
    r_val = _validate_positive(r_flux, "r_flux")
    i_val = _validate_positive(i_flux, "i_flux")
    f_val = _validate_positive(f_flux, "f_flux")

    g_ratio, mechanism = he_like_g_ratio(f_flux=f_val, i_flux=i_val, r_flux=r_val)
    r_ratio = he_like_r_ratio(f_flux=f_val, i_flux=i_val)

    if r_ratio >= params.r0:
        n_e_cm3: float | None = None
        in_low_density_limit = True
    else:
        n_e_cm3 = he_like_density_from_r_ratio_cm3(
            r_ratio,
            r0=params.r0,
            n_crit_cm3=params.n_crit_cm3,
        )
        in_low_density_limit = False

    return HeLikeTripletSummary(
        ion=params.ion,
        r_flux=r_val,
        i_flux=i_val,
        f_flux=f_val,
        g_ratio=g_ratio,
        mechanism=mechanism,
        r_ratio=r_ratio,
        r0=params.r0,
        n_crit_cm3=params.n_crit_cm3,
        n_e_cm3=n_e_cm3,
        in_low_density_limit=in_low_density_limit,
    )
