"""Pure-Python galaxy-cluster diffuse radio halos and radio relics physics.

Zero-dependency, offline utilities implementing canonical scaling relations,
diffusive shock acceleration (DSA) synchrotron spectral indices, volume
emissivities, rest-frame radio powers, and morphological/spectral
classification for Mpc-scale diffuse synchrotron emission in galaxy clusters:

- Cassano et al. (2013) :math:`P_{1.4}\\text{--}M_{500}` scaling relation for
  giant radio halos (:math:`P_{1.4} \\propto M_{500}^{3.77}`).
- Exact DSA synchrotron injection spectral index :math:`\\alpha_{\\rm inj}`
  for a monatomic (:math:`\\gamma = 5/3`) merger shock of Mach number
  :math:`\\mathcal{M} > 1`, plus exact algebraic inverses from both the
  injection index :math:`\\alpha_{\\rm inj}` and the continuous-injection
  downstream-cooled integrated spectral index
  :math:`\\alpha_{\\rm int} = \\alpha_{\\rm inj} - 0.5` (Kardashev 1962;
  Hoeft & Brüggen 2007).
- Volume-averaged spherical radio halo emissivity :math:`J_\\nu` in CGS units
  (:math:`\\mathrm{erg\\,s^{-1}\\,cm^{-3}\\,Hz^{-1}}`).
- Rest-frame monochromatic radio power :math:`P_\\nu` in
  :math:`\\mathrm{W\\,Hz^{-1}}` from observed flux density (mJy), luminosity
  distance (Mpc), redshift, and spectral index :math:`\\alpha`
  (convention :math:`S_\\nu \\propto \\nu^\\alpha`, :math:`\\alpha < 0`).
- Canonical van Weeren et al. (2019) classification into ``"radio_halo"``,
  ``"ultra_steep_radio_halo"``, and ``"radio_relic"``.

References
----------
- Kardashev, N. S. (1962), Soviet Astronomy, 6, 317 (continuous-injection
  synchrotron aging steepening :math:`\\Delta\\alpha = -0.5`).
- Hoeft, M., & Brüggen, M. (2007), MNRAS, 375, 77 (diffusive shock
  acceleration efficiency and synchrotron emission of cluster radio relics).
- Cassano, R., Ettori, S., Brunetti, G., et al. (2013), ApJ, 777, 141
  (Table 3 BCES bisector :math:`P_{1.4}\\text{--}M_{500}` giant radio halo
  relation).
- Brunetti, G., & Jones, T. W. (2014), IJMPD, 23, 1430007 (comprehensive
  review of cosmic rays and turbulent re-acceleration in galaxy clusters).
- van Weeren, R. J., de Gasperin, F., Akamatsu, H., et al. (2019), SSRv,
  215, 16 (observational review and taxonomy of diffuse cluster radio
  sources).
- Cuciti, V., Cassano, R., Brunetti, G., et al. (2021), A&A, 647, A51
  (statistical radio-halo occurrence, ultra-steep halos, and emissivity
  distributions in mass-selected clusters).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

__all__ = [
    "CASSANO13_LOG10_P0_W_HZ",
    "CASSANO13_M_PIVOT_MSUN",
    "CASSANO13_SLOPE",
    "DEFAULT_RADIO_HALO_ALPHA",
    "DSA_STRONG_SHOCK_ALPHA_INJ",
    "DSA_STRONG_SHOCK_ALPHA_INT",
    "ERG_PER_JOULE",
    "KPC_CM",
    "MJY_W_M2_HZ",
    "MPC_M",
    "ULTRA_STEEP_HALO_ALPHA_THRESHOLD",
    "RadioHaloSummary",
    "RadioRelicShockSummary",
    "cassano13_radio_halo_p1p4_w_hz",
    "classify_cluster_radio_source",
    "radio_halo_summary",
    "radio_halo_volume_emissivity_cgs",
    "radio_power_from_flux_w_hz",
    "radio_relic_shock_summary",
    "relic_injection_index_from_mach",
    "relic_mach_from_injection_index",
    "relic_mach_from_integrated_index",
]

#: Kiloparsec in centimeters [cm kpc^-1] (IAU 2012 exact parsec definition).
KPC_CM: float = 3.085_677_581_491_367e21

#: Megaparsec in meters [m Mpc^-1] (IAU 2012 exact parsec definition).
MPC_M: float = 3.085_677_581_491_367e22

#: Millijansky in SI flux density units [W m^-2 Hz^-1 mJy^-1].
MJY_W_M2_HZ: float = 1.0e-29

#: Ergs per Joule (or erg s^-1 Hz^-1 per W Hz^-1).
ERG_PER_JOULE: float = 1.0e7

#: Cassano et al. (2013, Table 3 BCES bisector) pivot log10(P_1.4 / (W Hz^-1)).
CASSANO13_LOG10_P0_W_HZ: float = 24.5

#: Cassano et al. (2013, Table 3 BCES bisector) power-law mass slope beta.
CASSANO13_SLOPE: float = 3.77

#: Cassano et al. (2013, Table 3) pivot cluster mass M_500 [M_sun].
CASSANO13_M_PIVOT_MSUN: float = 10.0**14.9

#: Canonical giant radio halo synchrotron spectral index (S_nu ~ nu^alpha).
DEFAULT_RADIO_HALO_ALPHA: float = -1.3

#: Ultra-steep-spectrum radio halo threshold (van Weeren et al. 2019).
ULTRA_STEEP_HALO_ALPHA_THRESHOLD: float = -1.5

#: Strong-shock (Mach -> inf, gamma = 5/3) DSA injection spectral index limit.
DSA_STRONG_SHOCK_ALPHA_INJ: float = -0.5

#: Strong-shock continuous-injection integrated spectral index limit.
DSA_STRONG_SHOCK_ALPHA_INT: float = -1.0

_VALID_LOCATIONS: frozenset[str] = frozenset({"central", "peripheral"})


def _is_bool_like(value: Any) -> bool:
    return isinstance(value, bool) or type(value).__name__ == "bool_"


def _require_finite_float(value: Any, name: str) -> float:
    if _is_bool_like(value) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} must be a real number, got {type(value).__name__}")
    out = float(value)
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return out


def _require_positive_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0:
        raise ValueError(f"{name} must be strictly positive, got {value!r}")
    return out


def _require_nonnegative_float(value: Any, name: str) -> float:
    out = _require_finite_float(value, name)
    if out < 0.0:
        raise ValueError(f"{name} must be non-negative, got {value!r}")
    return out


@dataclass(frozen=True)
class RadioHaloSummary:
    """Summary of a galaxy-cluster diffuse radio halo."""

    m500_msun: float
    p1p4_w_hz: float
    log10_p1p4_w_hz: float
    radius_kpc: float
    volume_emissivity_cgs: float
    alpha: float
    classification: str


@dataclass(frozen=True)
class RadioRelicShockSummary:
    """Summary of DSA shock and synchrotron spectral properties for a radio relic."""

    mach: float
    compression_ratio: float
    electron_index_inj: float
    alpha_inj: float
    alpha_int: float
    classification: str


def cassano13_radio_halo_p1p4_w_hz(
    m500_msun: float,
    *,
    log10_p0: float = CASSANO13_LOG10_P0_W_HZ,
    slope: float = CASSANO13_SLOPE,
    m_pivot_msun: float = CASSANO13_M_PIVOT_MSUN,
) -> float:
    """Giant radio halo 1.4 GHz radio power from the Cassano et al. (2013) relation.

    Evaluates the BCES bisector scaling relation of Cassano et al. (2013,
    ApJ 777, 141, Table 3):

    .. math::

        \\log_{10}\\!\\left(\\frac{P_{1.4}}{\\mathrm{W\\,Hz^{-1}}}\\right)
        = \\log_{10} P_0 + \\beta \\log_{10}\\!\\left(\\frac{M_{500}}{M_{\\rm piv}}\\right)

    Parameters
    ----------
    m500_msun:
        Cluster mass enclosed within :math:`R_{500}` in solar masses
        (:math:`M_{500} > 0`).
    log10_p0:
        Normalization :math:`\\log_{10}(P_0 / (\\mathrm{W\\,Hz^{-1}}))` at the
        pivot mass (default ``24.5``).
    slope:
        Power-law mass slope :math:`\\beta` (default ``3.77``).
    m_pivot_msun:
        Pivot cluster mass :math:`M_{\\rm piv}` in solar masses
        (default :math:`10^{14.9}\\,M_\\odot`).

    Returns
    -------
    float
        Monochromatic 1.4 GHz radio power :math:`P_{1.4}` in
        :math:`\\mathrm{W\\,Hz^{-1}}`.
    """
    m500 = _require_positive_float(m500_msun, "m500_msun")
    lp0 = _require_finite_float(log10_p0, "log10_p0")
    beta = _require_finite_float(slope, "slope")
    m_piv = _require_positive_float(m_pivot_msun, "m_pivot_msun")

    log10_p = lp0 + beta * math.log10(m500 / m_piv)
    try:
        p1p4 = math.pow(10.0, log10_p)
    except OverflowError as exc:
        raise ValueError(f"computed P_1.4 overflows float64 (log10_p={log10_p!r})") from exc
    if not math.isfinite(p1p4):
        raise ValueError(f"computed P_1.4 is not finite (log10_p={log10_p!r})")
    return p1p4


def relic_injection_index_from_mach(mach: float) -> float:
    """DSA synchrotron injection spectral index from shock Mach number.

    For a monatomic ideal gas (:math:`\\gamma = 5/3`), the Rankine--Hugoniot
    compression ratio is :math:`r = 4\\mathcal{M}^2 / (\\mathcal{M}^2 + 3)` and
    the test-particle DSA electron injection index is
    :math:`\\delta_{\\rm inj} = 2(\\mathcal{M}^2 + 1) / (\\mathcal{M}^2 - 1)`,
    yielding the synchrotron injection spectral index (convention
    :math:`S_\\nu \\propto \\nu^\\alpha`, :math:`\\alpha < 0`):

    .. math::

        \\alpha_{\\rm inj} = -\\frac{\\mathcal{M}^2 + 3}{2(\\mathcal{M}^2 - 1)}
        \\in (-\\infty, -0.5)

    Parameters
    ----------
    mach:
        Shock Mach number :math:`\\mathcal{M} > 1`.

    Returns
    -------
    float
        Synchrotron injection spectral index :math:`\\alpha_{\\rm inj} < -0.5`.
    """
    m = _require_finite_float(mach, "mach")
    if m <= 1.0:
        raise ValueError(f"mach must be strictly greater than 1.0, got {mach!r}")
    m2 = m * m
    return -(m2 + 3.0) / (2.0 * (m2 - 1.0))


def relic_mach_from_injection_index(alpha_inj: float) -> float:
    """Exact shock Mach number from the DSA synchrotron injection index.

    Inverts :func:`relic_injection_index_from_mach` for a :math:`\\gamma = 5/3`
    shock:

    .. math::

        \\mathcal{M} = \\sqrt{\\frac{2\\alpha_{\\rm inj} - 3}{2\\alpha_{\\rm inj} + 1}}

    Parameters
    ----------
    alpha_inj:
        Synchrotron injection spectral index (:math:`\\alpha_{\\rm inj} < -0.5`,
        convention :math:`S_\\nu \\propto \\nu^\\alpha`).

    Returns
    -------
    float
        Shock Mach number :math:`\\mathcal{M} > 1`.
    """
    a = _require_finite_float(alpha_inj, "alpha_inj")
    if a >= DSA_STRONG_SHOCK_ALPHA_INJ:
        raise ValueError(f"alpha_inj must be strictly less than -0.5, got {alpha_inj!r}")
    return math.sqrt((2.0 * a - 3.0) / (2.0 * a + 1.0))


def relic_mach_from_integrated_index(alpha_int: float) -> float:
    """Shock Mach number from the continuous-injection integrated spectral index.

    Under stationary continuous injection with radiative (synchrotron +
    inverse-Compton) cooling in the downstream flow (Kardashev 1962; Hoeft &
    Brüggen 2007), the volume-integrated spectral index steepens by
    :math:`\\Delta\\alpha = -0.5`:
    :math:`\\alpha_{\\rm int} = \\alpha_{\\rm inj} - 0.5 < -1.0`, giving:

    .. math::

        \\mathcal{M} = \\sqrt{\\frac{\\alpha_{\\rm int} - 1}{\\alpha_{\\rm int} + 1}}

    Parameters
    ----------
    alpha_int:
        Integrated synchrotron spectral index
        (:math:`\\alpha_{\\rm int} < -1.0`, convention
        :math:`S_\\nu \\propto \\nu^\\alpha`).

    Returns
    -------
    float
        Shock Mach number :math:`\\mathcal{M} > 1`.
    """
    a = _require_finite_float(alpha_int, "alpha_int")
    if a >= DSA_STRONG_SHOCK_ALPHA_INT:
        raise ValueError(f"alpha_int must be strictly less than -1.0, got {alpha_int!r}")
    return math.sqrt((a - 1.0) / (a + 1.0))


def radio_halo_volume_emissivity_cgs(
    p_nu_w_hz: float,
    radius_kpc: float,
) -> float:
    """Volume-averaged spherical radio halo emissivity in CGS units.

    Computes

    .. math::

        J_\\nu = \\frac{P_\\nu}{\\frac{4}{3}\\pi R_H^3}

    converting :math:`P_\\nu` from :math:`\\mathrm{W\\,Hz^{-1}}` to
    :math:`\\mathrm{erg\\,s^{-1}\\,Hz^{-1}}` and :math:`R_H` from kpc to cm.

    Parameters
    ----------
    p_nu_w_hz:
        Monochromatic radio power :math:`P_\\nu` in :math:`\\mathrm{W\\,Hz^{-1}}`
        (:math:`> 0`).
    radius_kpc:
        Spherical radio halo radius :math:`R_H` in kpc (:math:`> 0`).

    Returns
    -------
    float
        Volume-averaged radio emissivity :math:`J_\\nu` in
        :math:`\\mathrm{erg\\,s^{-1}\\,cm^{-3}\\,Hz^{-1}}`.
    """
    p_w_hz = _require_positive_float(p_nu_w_hz, "p_nu_w_hz")
    r_kpc = _require_positive_float(radius_kpc, "radius_kpc")

    r_cm = r_kpc * KPC_CM
    volume_cm3 = (4.0 / 3.0) * math.pi * (r_cm**3)
    p_cgs = p_w_hz * ERG_PER_JOULE
    return p_cgs / volume_cm3


def radio_power_from_flux_w_hz(
    flux_mjy: float,
    luminosity_distance_mpc: float,
    redshift: float,
    *,
    alpha: float = DEFAULT_RADIO_HALO_ALPHA,
) -> float:
    """Rest-frame monochromatic radio power from observed flux density.

    Computes the :math:`k`-corrected rest-frame radio power (Cassano et al.
    2013; van Weeren et al. 2019) under the convention
    :math:`S_\\nu \\propto \\nu^\\alpha`:

    .. math::

        P_\\nu = 4\\pi D_L^2 S_\\nu (1 + z)^{-(1 + \\alpha)}

    Parameters
    ----------
    flux_mjy:
        Observed monochromatic flux density :math:`S_\\nu` in mJy (:math:`> 0`).
    luminosity_distance_mpc:
        Luminosity distance :math:`D_L` in Mpc (:math:`> 0`).
    redshift:
        Cluster cosmological redshift :math:`z \\ge 0`.
    alpha:
        Synchrotron spectral index :math:`\\alpha` with
        :math:`S_\\nu \\propto \\nu^\\alpha` (default ``-1.3``).

    Returns
    -------
    float
        Rest-frame monochromatic radio power :math:`P_\\nu` in
        :math:`\\mathrm{W\\,Hz^{-1}}`.
    """
    s_mjy = _require_positive_float(flux_mjy, "flux_mjy")
    d_l_mpc = _require_positive_float(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _require_nonnegative_float(redshift, "redshift")
    a = _require_finite_float(alpha, "alpha")

    s_si = s_mjy * MJY_W_M2_HZ
    d_l_m = d_l_mpc * MPC_M
    k_corr = math.pow(1.0 + z, -(1.0 + a))
    return 4.0 * math.pi * (d_l_m * d_l_m) * s_si * k_corr


def classify_cluster_radio_source(
    alpha: float,
    location: str = "central",
) -> str:
    """Classify a cluster diffuse radio source following van Weeren et al. (2019).

    Parameters
    ----------
    alpha:
        Synchrotron spectral index :math:`\\alpha` (:math:`S_\\nu \\propto \\nu^\\alpha`).
    location:
        Cluster location, either ``"central"`` (cluster core/ICM-filling) or
        ``"peripheral"`` (cluster outskirts / merger shock).

    Returns
    -------
    str
        One of ``"ultra_steep_radio_halo"`` (central with
        :math:`\\alpha < -1.5`), ``"radio_halo"`` (central with
        :math:`\\alpha \\ge -1.5`), or ``"radio_relic"`` (peripheral).
    """
    a = _require_finite_float(alpha, "alpha")
    if not isinstance(location, str):
        raise TypeError(f"location must be a str, got {type(location).__name__}")
    loc = location.strip().lower()
    if loc not in _VALID_LOCATIONS:
        raise ValueError(f"location must be one of {sorted(_VALID_LOCATIONS)}, got {location!r}")
    if loc == "peripheral":
        return "radio_relic"
    if a < ULTRA_STEEP_HALO_ALPHA_THRESHOLD:
        return "ultra_steep_radio_halo"
    return "radio_halo"


def radio_halo_summary(
    m500_msun: float,
    radius_kpc: float,
    *,
    alpha: float = DEFAULT_RADIO_HALO_ALPHA,
    log10_p0: float = CASSANO13_LOG10_P0_W_HZ,
    slope: float = CASSANO13_SLOPE,
    m_pivot_msun: float = CASSANO13_M_PIVOT_MSUN,
) -> RadioHaloSummary:
    """Build a :class:`RadioHaloSummary` from cluster mass and halo radius."""
    m500 = _require_positive_float(m500_msun, "m500_msun")
    r_kpc = _require_positive_float(radius_kpc, "radius_kpc")
    a = _require_finite_float(alpha, "alpha")
    p1p4 = cassano13_radio_halo_p1p4_w_hz(
        m500,
        log10_p0=log10_p0,
        slope=slope,
        m_pivot_msun=m_pivot_msun,
    )
    j_cgs = radio_halo_volume_emissivity_cgs(p1p4, r_kpc)
    cls = classify_cluster_radio_source(a, location="central")
    return RadioHaloSummary(
        m500_msun=m500,
        p1p4_w_hz=p1p4,
        log10_p1p4_w_hz=math.log10(p1p4),
        radius_kpc=r_kpc,
        volume_emissivity_cgs=j_cgs,
        alpha=a,
        classification=cls,
    )


def radio_relic_shock_summary(mach: float) -> RadioRelicShockSummary:
    """Build a :class:`RadioRelicShockSummary` from a merger shock Mach number."""
    m = _require_finite_float(mach, "mach")
    if m <= 1.0:
        raise ValueError(f"mach must be strictly greater than 1.0, got {mach!r}")
    m2 = m * m
    compression = (4.0 * m2) / (m2 + 3.0)
    delta_inj = 2.0 * (m2 + 1.0) / (m2 - 1.0)
    alpha_inj = relic_injection_index_from_mach(m)
    alpha_int = alpha_inj - 0.5
    cls = classify_cluster_radio_source(alpha_int, location="peripheral")
    return RadioRelicShockSummary(
        mach=m,
        compression_ratio=compression,
        electron_index_inj=delta_inj,
        alpha_inj=alpha_inj,
        alpha_int=alpha_int,
        classification=cls,
    )
