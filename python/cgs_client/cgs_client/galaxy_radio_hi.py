"""Pure-Python extragalactic H I 21-cm gas mass, size-mass, deficiency, and kinematics.

Zero-dependency, offline utilities for extragalactic neutral atomic hydrogen (H I)
21-cm radio astronomy without requiring ``astropy`` or ``scipy``:

- Optically-thin H I mass from integrated 21-cm line flux and its exact inverse
  (Roberts 1975; Meyer et al. 2017, Eq. 48).
- Optically-thin 21-cm H I column density from velocity-integrated brightness
  temperature and its exact inverse (Draine 2011, Eq. 8.11).
- Universal H I size-mass relation at the
  :math:`\\Sigma_{\\mathrm{HI}} = 1\\,M_\\odot\\,\\mathrm{pc}^{-2}` isophote and
  its exact inverse (Wang et al. 2016, Eq. 2).
- H I deficiency parameter :math:`\\mathrm{DEF}_{\\mathrm{HI}}` quantifying
  environmental gas stripping or enrichment (Haynes & Giovanelli 1984).
- Rest-frame, inclination- and turbulence-corrected rotation velocity from the
  21-cm profile width :math:`W_{50}`.
- Neutral atomic gas fraction :math:`f_{\\mathrm{HI}}` including cosmic helium
  correction.

References
----------
- Roberts, M. S. (1975), in *Galaxies and the Universe* (Stars and Stellar
  Systems, Vol. IX), ed. A. Sandage, M. Sandage, & J. Kristian (Univ. of
  Chicago Press), p. 309 (classic 21-cm optically-thin H I mass formula).
- Haynes, M. P., & Giovanelli, R. (1984), AJ, 89, 758 (definition of the H I
  deficiency parameter :math:`\\mathrm{DEF}_{\\mathrm{HI}}` for cluster and
  isolated spiral galaxies).
- Draine, B. T. (2011), *Physics of the Interstellar and Intergalactic Medium*
  (Princeton Univ. Press), Eq. 8.11 (optically-thin 21-cm brightness
  temperature to H I column density conversion).
- Wang, J., Koribalski, B. S., Serra, P., van der Hulst, T., Roychowdhury, S.,
  Kamphuis, P., & Chengalur, J. N. (2016), MNRAS, 460, 2143, Eq. 2 (universal
  H I size-mass relation :math:`\\log_{10} D_{\\mathrm{HI}} = 0.506\\,\\log_{10}
  M_{\\mathrm{HI}} - 3.293` with 0.06 dex intrinsic scatter).
- Meyer, M., Robotham, A., Obreschkow, D., Westmeier, T., Duffy, A. R., &
  Staveley-Smith, L. (2017), PASA, 34, e052, Eq. 48 (exact cosmological
  21-cm H I mass-flux relation with :math:`(1 + z)^{-1}` correction).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

__all__ = [
    "DEFAULT_HE_FACTOR",
    "HI_MASS_FLUX_COEFF",
    "HI_REST_FREQ_MHZ",
    "HI_REST_WAVELENGTH_CM",
    "HI_TB_TO_NHI_COEFF",
    "WANG16_INTERCEPT",
    "WANG16_INTRINSIC_SCATTER_DEX",
    "WANG16_SLOPE",
    "HIObservationSummary",
    "atomic_gas_fraction",
    "hi_column_density_from_tb_cm2",
    "hi_deficiency_dex",
    "hi_flux_from_mass_jy_kms",
    "hi_mass_from_flux_msun",
    "integrated_tb_from_nhi_k_kms",
    "summarize_hi_observation",
    "w50_rotation_velocity_kms",
    "wang16_hi_diameter_kpc",
    "wang16_hi_mass_from_diameter_msun",
]

#: H I 21-cm hyperfine transition rest frequency [MHz].
HI_REST_FREQ_MHZ: float = 1420.405_751_768

#: H I 21-cm hyperfine transition rest wavelength [cm].
HI_REST_WAVELENGTH_CM: float = 21.106_114_054_160

#: Optically-thin H I mass prefactor [M_sun Mpc^-2 (Jy km s^-1)^-1]
#: (Roberts 1975; Meyer et al. 2017, PASA, 34, e052, Eq. 48).
HI_MASS_FLUX_COEFF: float = 2.356e5

#: Optically-thin 21-cm column density prefactor [cm^-2 (K km s^-1)^-1]
#: (Draine 2011, Eq. 8.11).
HI_TB_TO_NHI_COEFF: float = 1.8224e18

#: Slope of the Wang et al. (2016, MNRAS, 460, 2143, Eq. 2) H I size-mass relation.
WANG16_SLOPE: float = 0.506

#: Intercept of the Wang et al. (2016, MNRAS, 460, 2143, Eq. 2) H I size-mass relation.
WANG16_INTERCEPT: float = -3.293

#: Intrinsic 1-sigma scatter of the Wang et al. (2016) H I size-mass relation [dex].
WANG16_INTRINSIC_SCATTER_DEX: float = 0.06

#: Cosmic helium correction factor converting M_HI to total neutral atomic gas mass.
DEFAULT_HE_FACTOR: float = 1.36


@dataclass(frozen=True)
class HIObservationSummary:
    """Summary of derived extragalactic H I 21-cm physical properties.

    Attributes
    ----------
    s_int_jy_kms : float
        Velocity-integrated 21-cm flux density :math:`S_{\\mathrm{int}}` in
        :math:`\\mathrm{Jy\\,km\\,s^{-1}}`.
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}`.
    redshift : float
        Galaxy redshift :math:`z \\ge 0`.
    m_hi_msun : float
        Optically-thin H I mass :math:`M_{\\mathrm{HI}}` in :math:`M_\\odot`
        (Meyer et al. 2017, Eq. 48).
    d_hi_kpc : float
        Expected H I disk diameter :math:`D_{\\mathrm{HI}}` in :math:`\\mathrm{kpc}`
        at :math:`\\Sigma_{\\mathrm{HI}} = 1\\,M_\\odot\\,\\mathrm{pc}^{-2}`
        from Wang et al. (2016, Eq. 2).
    hi_deficiency_dex : float | None
        Haynes & Giovanelli (1984) H I deficiency
        :math:`\\mathrm{DEF}_{\\mathrm{HI}}` in dex, or ``None`` if no expected
        H I mass was supplied.
    v_rot_kms : float | None
        Rest-frame inclination- and turbulence-corrected rotation velocity in
        :math:`\\mathrm{km\\,s^{-1}}`, or ``None`` if :math:`W_{50}` and
        inclination were not supplied.
    atomic_gas_fraction : float | None
        Neutral atomic gas fraction :math:`f_{\\mathrm{HI}}` including helium
        correction, or ``None`` if no stellar mass was supplied.
    """

    s_int_jy_kms: float
    luminosity_distance_mpc: float
    redshift: float
    m_hi_msun: float
    d_hi_kpc: float
    hi_deficiency_dex: float | None = None
    v_rot_kms: float | None = None
    atomic_gas_fraction: float | None = None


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


def _validate_inclination_deg(value: float, name: str = "inclination_deg") -> float:
    out = _require_finite_float(value, name)
    if out <= 0.0 or out > 90.0:
        raise ValueError(f"{name} must lie in (0, 90] degrees, got {value!r}")
    return out


def _ensure_finite_positive_result(value: float, label: str) -> float:
    if not math.isfinite(value) or value <= 0.0:
        raise ValueError(f"Computed {label} overflowed or underflowed to {value!r}")
    return value


def hi_mass_from_flux_msun(
    s_int_jy_kms: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Compute optically-thin H I mass from integrated 21-cm line flux.

    Implements the cosmological 21-cm H I mass relation of Meyer et al. (2017,
    PASA, 34, e052, Eq. 48; see also Roberts 1975 for :math:`z = 0`):

    .. math::
        M_{\\mathrm{HI}} = \\frac{2.356 \\times 10^5}{1 + z}\\,
        D_L^2\\, S_{\\mathrm{int}}\\; M_\\odot

    Parameters
    ----------
    s_int_jy_kms : float
        Velocity-integrated 21-cm flux density :math:`S_{\\mathrm{int}}` in
        :math:`\\mathrm{Jy\\,km\\,s^{-1}}` (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}` (:math:`> 0`).
    redshift : float, optional
        Source redshift :math:`z \\ge 0` (default ``0.0``).

    Returns
    -------
    float
        Optically-thin H I mass :math:`M_{\\mathrm{HI}}` in :math:`M_\\odot`.
    """
    s_int = _validate_positive(s_int_jy_kms, "s_int_jy_kms")
    d_l = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    m_hi = (HI_MASS_FLUX_COEFF / (1.0 + z)) * (d_l * d_l) * s_int
    return _ensure_finite_positive_result(m_hi, "m_hi_msun")


def hi_flux_from_mass_jy_kms(
    m_hi_msun: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
) -> float:
    """Compute velocity-integrated 21-cm flux density from optically-thin H I mass.

    Exact round-trip inverse of :func:`hi_mass_from_flux_msun`
    (Meyer et al. 2017, PASA, 34, e052, Eq. 48):

    .. math::
        S_{\\mathrm{int}} = \\frac{M_{\\mathrm{HI}}(1 + z)}{2.356 \\times 10^5\\, D_L^2}
        \\;\\mathrm{Jy\\,km\\,s^{-1}}

    Parameters
    ----------
    m_hi_msun : float
        Optically-thin H I mass :math:`M_{\\mathrm{HI}}` in :math:`M_\\odot`
        (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}` (:math:`> 0`).
    redshift : float, optional
        Source redshift :math:`z \\ge 0` (default ``0.0``).

    Returns
    -------
    float
        Velocity-integrated 21-cm flux density :math:`S_{\\mathrm{int}}` in
        :math:`\\mathrm{Jy\\,km\\,s^{-1}}`.
    """
    m_hi = _validate_positive(m_hi_msun, "m_hi_msun")
    d_l = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")
    s_int = (m_hi * (1.0 + z)) / (HI_MASS_FLUX_COEFF * d_l * d_l)
    return _ensure_finite_positive_result(s_int, "s_int_jy_kms")


def hi_column_density_from_tb_cm2(integrated_tb_k_kms: float) -> float:
    """Compute optically-thin 21-cm H I column density from integrated brightness temperature.

    Implements Draine (2011, Eq. 8.11) in the optically-thin regime
    (:math:`\\tau_{21} \\ll 1`):

    .. math::
        N_{\\mathrm{HI}} = 1.8224 \\times 10^{18} \\int T_b(v)\\,dv\\;\\mathrm{cm}^{-2}

    Parameters
    ----------
    integrated_tb_k_kms : float
        Velocity-integrated 21-cm brightness temperature
        :math:`\\int T_b(v)\\,dv` in :math:`\\mathrm{K\\,km\\,s^{-1}}`
        (:math:`> 0`).

    Returns
    -------
    float
        H I column density :math:`N_{\\mathrm{HI}}` in :math:`\\mathrm{cm}^{-2}`.
    """
    int_tb = _validate_positive(integrated_tb_k_kms, "integrated_tb_k_kms")
    n_hi = HI_TB_TO_NHI_COEFF * int_tb
    return _ensure_finite_positive_result(n_hi, "n_hi_cm2")


def integrated_tb_from_nhi_k_kms(n_hi_cm2: float) -> float:
    """Compute velocity-integrated 21-cm brightness temperature from H I column density.

    Exact round-trip inverse of :func:`hi_column_density_from_tb_cm2`
    (Draine 2011, Eq. 8.11):

    .. math::
        \\int T_b(v)\\,dv = \\frac{N_{\\mathrm{HI}}}{1.8224 \\times 10^{18}}
        \\;\\mathrm{K\\,km\\,s^{-1}}

    Parameters
    ----------
    n_hi_cm2 : float
        H I column density :math:`N_{\\mathrm{HI}}` in :math:`\\mathrm{cm}^{-2}`
        (:math:`> 0`).

    Returns
    -------
    float
        Velocity-integrated brightness temperature :math:`\\int T_b(v)\\,dv` in
        :math:`\\mathrm{K\\,km\\,s^{-1}}`.
    """
    n_hi = _validate_positive(n_hi_cm2, "n_hi_cm2")
    int_tb = n_hi / HI_TB_TO_NHI_COEFF
    return _ensure_finite_positive_result(int_tb, "integrated_tb_k_kms")


def wang16_hi_diameter_kpc(
    m_hi_msun: float,
    *,
    slope: float = WANG16_SLOPE,
    intercept: float = WANG16_INTERCEPT,
) -> float:
    """Compute H I disk diameter from H I mass using the Wang et al. (2016) relation.

    Evaluates the universal H I size-mass relation of Wang et al. (2016, MNRAS,
    460, 2143, Eq. 2), where :math:`D_{\\mathrm{HI}}` is the diameter at which
    the azimuthally averaged H I surface density reaches
    :math:`\\Sigma_{\\mathrm{HI}} = 1\\,M_\\odot\\,\\mathrm{pc}^{-2}`:

    .. math::
        \\log_{10}(D_{\\mathrm{HI}} / \\mathrm{kpc})
        = 0.506\\,\\log_{10}(M_{\\mathrm{HI}} / M_\\odot) - 3.293

    Parameters
    ----------
    m_hi_msun : float
        H I mass :math:`M_{\\mathrm{HI}}` in :math:`M_\\odot` (:math:`> 0`).
    slope : float, optional
        Log-log slope (default ``0.506``, strictly positive).
    intercept : float, optional
        Log-log intercept (default ``-3.293``).

    Returns
    -------
    float
        H I disk diameter :math:`D_{\\mathrm{HI}}` in :math:`\\mathrm{kpc}`.
    """
    m_hi = _validate_positive(m_hi_msun, "m_hi_msun")
    a = _validate_positive(slope, "slope")
    b = _require_finite_float(intercept, "intercept")
    log_d = a * math.log10(m_hi) + b
    try:
        d_hi = math.pow(10.0, log_d)
    except OverflowError as exc:
        raise ValueError(f"Computed d_hi_kpc overflowed for log10(D_HI)={log_d!r}") from exc
    return _ensure_finite_positive_result(d_hi, "d_hi_kpc")


def wang16_hi_mass_from_diameter_msun(
    d_hi_kpc: float,
    *,
    slope: float = WANG16_SLOPE,
    intercept: float = WANG16_INTERCEPT,
) -> float:
    """Compute H I mass from H I disk diameter by inverting Wang et al. (2016).

    Exact round-trip inverse of :func:`wang16_hi_diameter_kpc`
    (Wang et al. 2016, MNRAS, 460, 2143, Eq. 2):

    .. math::
        \\log_{10}(M_{\\mathrm{HI}} / M_\\odot)
        = \\frac{\\log_{10}(D_{\\mathrm{HI}} / \\mathrm{kpc}) - b}{a}

    Parameters
    ----------
    d_hi_kpc : float
        H I disk diameter :math:`D_{\\mathrm{HI}}` in :math:`\\mathrm{kpc}`
        (:math:`> 0`).
    slope : float, optional
        Log-log slope :math:`a` (default ``0.506``, strictly positive).
    intercept : float, optional
        Log-log intercept :math:`b` (default ``-3.293``).

    Returns
    -------
    float
        H I mass :math:`M_{\\mathrm{HI}}` in :math:`M_\\odot`.
    """
    d_hi = _validate_positive(d_hi_kpc, "d_hi_kpc")
    a = _validate_positive(slope, "slope")
    b = _require_finite_float(intercept, "intercept")
    log_m = (math.log10(d_hi) - b) / a
    try:
        m_hi = math.pow(10.0, log_m)
    except OverflowError as exc:
        raise ValueError(f"Computed m_hi_msun overflowed for log10(M_HI)={log_m!r}") from exc
    return _ensure_finite_positive_result(m_hi, "m_hi_msun")


def hi_deficiency_dex(m_hi_expected_msun: float, m_hi_observed_msun: float) -> float:
    """Compute the Haynes & Giovanelli (1984) H I deficiency parameter.

    .. math::
        \\mathrm{DEF}_{\\mathrm{HI}}
        = \\log_{10}\\!\\left(\\frac{M_{\\mathrm{HI,exp}}}{M_{\\mathrm{HI,obs}}}\\right)

    Positive values indicate H I-deficient galaxies (e.g., ram-pressure stripped
    cluster members), ``0.0`` indicates normal H I content, and negative values
    indicate H I-rich galaxies.

    Parameters
    ----------
    m_hi_expected_msun : float
        Expected H I mass for an isolated field galaxy of matching optical size
        and morphology in :math:`M_\\odot` (:math:`> 0`).
    m_hi_observed_msun : float
        Observed H I mass in :math:`M_\\odot` (:math:`> 0`).

    Returns
    -------
    float
        H I deficiency :math:`\\mathrm{DEF}_{\\mathrm{HI}}` in dex.
    """
    m_exp = _validate_positive(m_hi_expected_msun, "m_hi_expected_msun")
    m_obs = _validate_positive(m_hi_observed_msun, "m_hi_observed_msun")
    return math.log10(m_exp) - math.log10(m_obs)


def w50_rotation_velocity_kms(
    w50_obs_kms: float,
    inclination_deg: float,
    *,
    redshift: float = 0.0,
    turbulent_width_kms: float = 0.0,
) -> float:
    """Compute rest-frame inclination-corrected rotation velocity from :math:`W_{50}`.

    Applies cosmological line-width stretching :math:`(1 + z)^{-1}`, subtracts
    optional non-circular turbulent broadening :math:`W_{\\mathrm{turb}}`, and
    deprojects by disk inclination :math:`i`:

    .. math::
        v_{\\mathrm{rot}} = \\frac{W_{50} / (1 + z) - W_{\\mathrm{turb}}}{2 \\sin i}

    Parameters
    ----------
    w50_obs_kms : float
        Observed 21-cm profile width at 50% of peak flux in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`> 0`).
    inclination_deg : float
        Disk inclination :math:`i` in degrees (:math:`0 < i \\le 90`, where
        ``90`` is edge-on).
    redshift : float, optional
        Source redshift :math:`z \\ge 0` (default ``0.0``).
    turbulent_width_kms : float, optional
        Non-circular turbulent velocity width :math:`W_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (:math:`\\ge 0`, default ``0.0``). Must be
        strictly smaller than the rest-frame width :math:`W_{50} / (1 + z)`.

    Returns
    -------
    float
        Deprojected rotation velocity :math:`v_{\\mathrm{rot}}` in
        :math:`\\mathrm{km\\,s^{-1}}`.
    """
    w50 = _validate_positive(w50_obs_kms, "w50_obs_kms")
    inc_deg = _validate_inclination_deg(inclination_deg, "inclination_deg")
    z = _validate_non_negative(redshift, "redshift")
    w_turb = _validate_non_negative(turbulent_width_kms, "turbulent_width_kms")

    w50_rest = w50 / (1.0 + z)
    if w50_rest <= w_turb:
        raise ValueError(
            "Rest-frame W50 must exceed turbulent_width_kms: "
            f"W50/(1+z)={w50_rest!r} <= turbulent_width_kms={w_turb!r}"
        )
    sin_i = math.sin(math.radians(inc_deg))
    v_rot = (w50_rest - w_turb) / (2.0 * sin_i)
    return _ensure_finite_positive_result(v_rot, "v_rot_kms")


def atomic_gas_fraction(
    m_hi_msun: float,
    m_star_msun: float,
    *,
    he_factor: float = DEFAULT_HE_FACTOR,
) -> float:
    """Compute neutral atomic gas mass fraction relative to stars plus atomic gas.

    .. math::
        f_{\\mathrm{HI}}
        = \\frac{f_{\\mathrm{He}}\\, M_{\\mathrm{HI}}}
               {M_\\star + f_{\\mathrm{He}}\\, M_{\\mathrm{HI}}} \\in (0, 1)

    Parameters
    ----------
    m_hi_msun : float
        Neutral hydrogen mass :math:`M_{\\mathrm{HI}}` in :math:`M_\\odot`
        (:math:`> 0`).
    m_star_msun : float
        Stellar mass :math:`M_\\star` in :math:`M_\\odot` (:math:`> 0`).
    he_factor : float, optional
        Helium mass correction factor :math:`f_{\\mathrm{He}}` (default
        ``1.36`` for cosmic helium abundance; must be :math:`> 0`).

    Returns
    -------
    float
        Dimensionless neutral atomic gas fraction :math:`f_{\\mathrm{HI}} \\in (0, 1)`.
    """
    m_hi = _validate_positive(m_hi_msun, "m_hi_msun")
    m_star = _validate_positive(m_star_msun, "m_star_msun")
    he = _validate_positive(he_factor, "he_factor")
    m_atom = he * m_hi
    denom = m_star + m_atom
    if not math.isfinite(m_atom) or not math.isfinite(denom):
        # Ratio fallback prevents spurious overflow for extreme but valid positive inputs.
        ratio = (m_star / m_hi) / he
        return 1.0 / (1.0 + ratio)
    return m_atom / denom


def summarize_hi_observation(
    s_int_jy_kms: float,
    luminosity_distance_mpc: float,
    *,
    redshift: float = 0.0,
    m_star_msun: float | None = None,
    m_hi_expected_msun: float | None = None,
    w50_obs_kms: float | None = None,
    inclination_deg: float | None = None,
    turbulent_width_kms: float = 0.0,
    he_factor: float = DEFAULT_HE_FACTOR,
) -> HIObservationSummary:
    """Compute a consolidated summary of extragalactic H I 21-cm galaxy properties.

    Parameters
    ----------
    s_int_jy_kms : float
        Velocity-integrated 21-cm flux density :math:`S_{\\mathrm{int}}` in
        :math:`\\mathrm{Jy\\,km\\,s^{-1}}` (:math:`> 0`).
    luminosity_distance_mpc : float
        Luminosity distance :math:`D_L` in :math:`\\mathrm{Mpc}` (:math:`> 0`).
    redshift : float, optional
        Galaxy redshift :math:`z \\ge 0` (default ``0.0``).
    m_star_msun : float | None, optional
        Stellar mass :math:`M_\\star` in :math:`M_\\odot` (:math:`> 0`) to
        compute :math:`f_{\\mathrm{HI}}`.
    m_hi_expected_msun : float | None, optional
        Expected field H I mass in :math:`M_\\odot` (:math:`> 0`) to compute
        :math:`\\mathrm{DEF}_{\\mathrm{HI}}`.
    w50_obs_kms : float | None, optional
        Observed 21-cm profile width :math:`W_{50}` in :math:`\\mathrm{km\\,s^{-1}}`.
        Must be paired with ``inclination_deg``.
    inclination_deg : float | None, optional
        Disk inclination in degrees :math:`(0, 90]`. Must be paired with
        ``w50_obs_kms``.
    turbulent_width_kms : float, optional
        Non-circular turbulent width :math:`W_{\\mathrm{turb}}` in
        :math:`\\mathrm{km\\,s^{-1}}` (default ``0.0``).
    he_factor : float, optional
        Helium mass correction factor for :math:`f_{\\mathrm{HI}}` (default ``1.36``).

    Returns
    -------
    HIObservationSummary
        Frozen dataclass containing derived H I mass, Wang+16 disk diameter,
        and any requested optional diagnostics.
    """
    if (w50_obs_kms is None) != (inclination_deg is None):
        raise ValueError("w50_obs_kms and inclination_deg must either both be provided or both be None")

    s_int = _validate_positive(s_int_jy_kms, "s_int_jy_kms")
    d_l = _validate_positive(luminosity_distance_mpc, "luminosity_distance_mpc")
    z = _validate_non_negative(redshift, "redshift")

    m_hi = hi_mass_from_flux_msun(s_int, d_l, redshift=z)
    d_hi = wang16_hi_diameter_kpc(m_hi)

    def_hi = (
        hi_deficiency_dex(m_hi_expected_msun, m_hi)
        if m_hi_expected_msun is not None
        else None
    )
    v_rot = (
        w50_rotation_velocity_kms(
            w50_obs_kms,
            inclination_deg,
            redshift=z,
            turbulent_width_kms=turbulent_width_kms,
        )
        if w50_obs_kms is not None and inclination_deg is not None
        else None
    )
    f_hi = (
        atomic_gas_fraction(m_hi, m_star_msun, he_factor=he_factor)
        if m_star_msun is not None
        else None
    )

    return HIObservationSummary(
        s_int_jy_kms=s_int,
        luminosity_distance_mpc=d_l,
        redshift=z,
        m_hi_msun=m_hi,
        d_hi_kpc=d_hi,
        hi_deficiency_dex=def_hi,
        v_rot_kms=v_rot,
        atomic_gas_fraction=f_hi,
    )
