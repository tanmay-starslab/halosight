"""Pure-Python relativistic GRB blast-wave afterglow synchrotron diagnostics.

Zero-dependency, offline utilities implementing canonical analytical models for
ultra-relativistic gamma-ray burst (GRB) external-shock afterglows expanding
into either a uniform interstellar medium (ISM, :math:`k = 0`) or a
free-streaming stellar wind (:math:`k = 2`):

- **Blandford & McKee (1976)** adiabatic self-similar relativistic blast-wave
  Lorentz factor :math:`\\Gamma(t)` and shock radius :math:`R(t)` for uniform
  ISM (:math:`\\rho = n_0 m_p`) and stellar wind (:math:`\\rho = A R^{-2}`,
  with :math:`A = 5 \\times 10^{11} A_*\\,\\mathrm{g\\,cm^{-1}}`).
- **Sari, Piran & Narayan (1998)** and **Chevalier & Li (2000)** synchrotron
  characteristic frequencies (:math:`\\nu_m`, :math:`\\nu_c`) and peak flux
  density (:math:`F_{\\nu,\\max}` in mJy), derived consistently from the
  Blandford-McKee shock hydrodynamics and relativistic shock-jump microphysics,
  with optional inverse-Compton cooling parameter :math:`Y`.
- **Broken power-law synchrotron spectrum** (:math:`F_\\nu`) in both
  fast-cooling (:math:`\\nu_c < \\nu_m`) and slow-cooling
  (:math:`\\nu_m \\le \\nu_c`) regimes, guaranteed continuous across
  :math:`\\nu_m` and :math:`\\nu_c`.
- **Sari, Piran & Halpern (1999)** jet break time (:math:`\\Gamma(t_j) =
  \\theta_j^{-1}`) and **Frail et al. (2001)** beaming-corrected kinetic energy
  :math:`E_{\\rm true} = (1 - \\cos\\theta_j) E_{\\rm iso}`.
- **Afterglow closure relations** returning temporal and spectral power-law
  indices :math:`(\\alpha, \\beta)` in the convention
  :math:`F_\\nu \\propto t^{-\\alpha} \\nu^{-\\beta}` for ISM and wind media,
  slow and fast cooling, pre- and post-jet-break dynamics.

References
----------
- Blandford, R. D., & McKee, C. F. (1976), Physics of Fluids, 19, 1130
  (fluid dynamics of relativistic blast waves).
- Sari, R., Piran, T., & Narayan, R. (1998), ApJ, 497, L17
  (spectra and light curves of gamma-ray burst afterglows).
- Sari, R., Piran, T., & Halpern, J. P. (1999), ApJ, 519, L17
  (jets in gamma-ray bursts and jet break dynamics).
- Chevalier, R. A., & Li, Z.-Y. (2000), ApJ, 536, 195
  (wind interaction models for gamma-ray burst afterglows).
- Frail, D. A., et al. (2001), ApJ, 562, L55
  (beaming-corrected gamma-ray burst energetics).
- Granot, J., & Sari, R. (2002), ApJ, 568, 820
  (the shape of spectral breaks in gamma-ray burst afterglows).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Literal

__all__ = [
    "A_STAR_REF_G_CM",
    "C_CM_S",
    "D28_CM",
    "DAY_S",
    "E52_ERG",
    "E_CHARGE_ESU",
    "MJY_PER_CGS_FLUX",
    "MPC_CM",
    "M_ELECTRON_G",
    "M_PROTON_G",
    "SIGMA_T_CM2",
    "AfterglowSpectrumSnapshot",
    "BlastWaveState",
    "CircumburstMedium",
    "ClosureRelation",
    "CoolingRegime",
    "JetBreakSummary",
    "SpectralSegment",
    "afterglow_closure_indices",
    "afterglow_flux_density_mjy",
    "afterglow_spectrum_snapshot",
    "beaming_corrected_energy_erg",
    "blastwave_lorentz_factor",
    "blastwave_radius_cm",
    "blastwave_state",
    "jet_break_summary",
    "jet_break_time_days",
    "synchrotron_nu_c_hz",
    "synchrotron_nu_m_hz",
    "synchrotron_peak_flux_mjy",
]

#: Exact speed of light in vacuum [cm s^-1] (SI 2019 / CODATA 2018).
C_CM_S: float = 2.997_924_58e10

#: Proton mass [g] (CODATA 2018).
M_PROTON_G: float = 1.672_621_923_69e-24

#: Electron mass [g] (CODATA 2018).
M_ELECTRON_G: float = 9.109_383_701_5e-28

#: Thomson scattering cross-section [cm^2] (CODATA 2018).
SIGMA_T_CM2: float = 6.652_458_732_1e-25

#: Elementary electric charge [statC = esu] (CGS Gaussian, CODATA 2018).
E_CHARGE_ESU: float = 4.803_204_712_57e-10

#: Seconds per Julian day [s].
DAY_S: float = 86_400.0

#: Centimeters per megaparsec [cm Mpc^-1] (IAU 2012).
MPC_CM: float = 3.085_677_581_491_367e24

#: Canonical Wolf-Rayet stellar wind density normalization A_* = 1 [g cm^-1]
#: corresponding to Mdot = 1e-5 Msun yr^-1 and v_w = 1000 km s^-1 (Chevalier & Li 2000).
A_STAR_REF_G_CM: float = 5.0e11

#: Canonical isotropic-equivalent kinetic energy scale [erg].
E52_ERG: float = 1.0e52

#: Canonical luminosity distance scale [cm].
D28_CM: float = 1.0e28

#: Conversion factor from CGS specific flux [erg s^-1 cm^-2 Hz^-1] to millijanskys [mJy].
MJY_PER_CGS_FLUX: float = 1.0e26

CircumburstMedium = Literal["ism", "wind"]
CoolingRegime = Literal["slow", "fast"]
SpectralSegment = Literal["below_peak", "between_breaks", "above_breaks"]


@dataclass(frozen=True)
class BlastWaveState:
    """Instantaneous Blandford-McKee relativistic blast-wave state."""

    medium: CircumburstMedium
    t_obs_days: float
    t_src_s: float
    lorentz_factor: float
    radius_cm: float
    ambient_number_density_cm3: float
    magnetic_field_gauss: float


@dataclass(frozen=True)
class AfterglowSpectrumSnapshot:
    """Characteristic synchrotron frequencies and peak flux at a given epoch."""

    medium: CircumburstMedium
    cooling_regime: CoolingRegime
    t_obs_days: float
    nu_m_hz: float
    nu_c_hz: float
    f_nu_max_mjy: float
    blastwave: BlastWaveState


@dataclass(frozen=True)
class ClosureRelation:
    """Afterglow temporal and spectral power-law indices (F_nu ~ t^-alpha nu^-beta)."""

    medium: CircumburstMedium
    cooling_regime: CoolingRegime
    segment: SpectralSegment
    post_jet_break: bool
    alpha: float
    beta: float


@dataclass(frozen=True)
class JetBreakSummary:
    """Collimated jet break epoch and beaming-corrected energetics."""

    medium: CircumburstMedium
    theta_j_rad: float
    jet_break_time_days: float
    beaming_factor: float
    e_iso_erg: float
    e_true_erg: float


def _require_finite(name: str, value: float) -> float:
    if isinstance(value, bool) or not math.isfinite(value):
        raise ValueError(f"{name} must be a finite real number, got {value!r}")
    return float(value)


def _require_positive(name: str, value: float) -> float:
    val = _require_finite(name, value)
    if val <= 0.0:
        raise ValueError(f"{name} must be > 0, got {val!r}")
    return val


def _require_non_negative(name: str, value: float) -> float:
    val = _require_finite(name, value)
    if val < 0.0:
        raise ValueError(f"{name} must be >= 0, got {val!r}")
    return val


def _require_fraction(name: str, value: float) -> float:
    val = _require_positive(name, value)
    if val > 1.0:
        raise ValueError(f"{name} must be in (0, 1], got {val!r}")
    return val


def _require_p(p: float) -> float:
    val = _require_finite("p", p)
    if val <= 2.0:
        raise ValueError(f"electron power-law index p must be > 2, got {val!r}")
    return val


def _require_medium(medium: CircumburstMedium) -> CircumburstMedium:
    if medium not in ("ism", "wind"):
        raise ValueError(f"medium must be 'ism' or 'wind', got {medium!r}")
    return medium


def _require_cooling(cooling: CoolingRegime) -> CoolingRegime:
    if cooling not in ("slow", "fast"):
        raise ValueError(f"cooling must be 'slow' or 'fast', got {cooling!r}")
    return cooling


def _require_segment(segment: SpectralSegment) -> SpectralSegment:
    if segment not in ("below_peak", "between_breaks", "above_breaks"):
        raise ValueError(f"segment must be 'below_peak', 'between_breaks', or 'above_breaks', got {segment!r}")
    return segment


def _require_theta_j(theta_j_rad: float) -> float:
    val = _require_positive("theta_j_rad", theta_j_rad)
    if val > 0.5 * math.pi:
        raise ValueError(f"theta_j_rad must be in (0, pi/2], got {val!r}")
    return val


def _source_time_s(t_obs_days: float, redshift: float) -> float:
    t_d = _require_positive("t_obs_days", t_obs_days)
    z = _require_non_negative("redshift", redshift)
    return (t_d * DAY_S) / (1.0 + z)


def _blastwave_hydro(
    e_iso_erg: float,
    t_obs_days: float,
    density_param: float,
    medium: CircumburstMedium,
    redshift: float,
) -> tuple[float, float, float, float]:
    """Return ``(t_src_s, lorentz_factor, radius_cm, ambient_n_cm3)``."""
    e_iso = _require_positive("e_iso_erg", e_iso_erg)
    rho_param = _require_positive("density_param", density_param)
    med = _require_medium(medium)
    t_src = _source_time_s(t_obs_days, redshift)

    if med == "ism":
        # Blandford & McKee (1976) / Sari, Piran & Narayan (1998) k = 0:
        # E_iso = (16 pi / 17) Gamma^2 R^3 n_0 m_p c^2, with t_src = R / (4 c Gamma^2).
        r_cm = math.pow((17.0 * e_iso * t_src) / (4.0 * math.pi * rho_param * M_PROTON_G * C_CM_S), 0.25)
        gamma = math.pow(
            (17.0 * e_iso) / (1024.0 * math.pi * rho_param * M_PROTON_G * math.pow(C_CM_S, 5.0) * math.pow(t_src, 3.0)),
            0.125,
        )
        n_amb = rho_param
    else:
        # Blandford & McKee (1976) / Chevalier & Li (2000) k = 2:
        # rho(R) = A R^-2 with A = 5e11 * A_* g cm^-1;
        # E_iso = (16 pi / 9) Gamma^2 R A c^2, with t_src = R / (4 c Gamma^2).
        a_wind = rho_param * A_STAR_REF_G_CM
        r_cm = math.sqrt((9.0 * e_iso * t_src) / (4.0 * math.pi * a_wind * C_CM_S))
        gamma = math.pow(
            (9.0 * e_iso) / (64.0 * math.pi * a_wind * math.pow(C_CM_S, 3.0) * t_src),
            0.25,
        )
        n_amb = a_wind / (M_PROTON_G * r_cm * r_cm)

    return t_src, gamma, r_cm, n_amb


def blastwave_radius_cm(
    e_iso_erg: float,
    t_obs_days: float,
    density_param: float,
    *,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
) -> float:
    """Blandford-McKee self-similar relativistic shock radius ``R(t)`` [cm].

    Parameters
    ----------
    e_iso_erg:
        Isotropic-equivalent blast-wave kinetic energy [erg].
    t_obs_days:
        Observer-frame time since burst trigger [days].
    density_param:
        Circumburst density parameter: number density ``n_0`` [cm^-3] for
        ``medium="ism"`` or dimensionless wind parameter ``A_*`` for
        ``medium="wind"`` (where :math:`A = 5 \\times 10^{11} A_*` g cm^-1).
    medium:
        Circumburst density profile, ``"ism"`` (:math:`k=0`) or
        ``"wind"`` (:math:`k=2`).
    redshift:
        Cosmological redshift ``z >= 0``.

    Returns
    -------
    float
        Shock radius in centimeters.
    """
    _, _, r_cm, _ = _blastwave_hydro(e_iso_erg, t_obs_days, density_param, medium, redshift)
    return r_cm


def blastwave_lorentz_factor(
    e_iso_erg: float,
    t_obs_days: float,
    density_param: float,
    *,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
) -> float:
    """Blandford-McKee self-similar shock bulk Lorentz factor ``Gamma(t)``.

    Parameters
    ----------
    e_iso_erg:
        Isotropic-equivalent blast-wave kinetic energy [erg].
    t_obs_days:
        Observer-frame time since burst trigger [days].
    density_param:
        Circumburst density parameter: ``n_0`` [cm^-3] (ISM) or ``A_*`` (wind).
    medium:
        Circumburst density profile, ``"ism"`` or ``"wind"``.
    redshift:
        Cosmological redshift ``z >= 0``.

    Returns
    -------
    float
        Dimensionless bulk Lorentz factor of the shocked fluid.
    """
    _, gamma, _, _ = _blastwave_hydro(e_iso_erg, t_obs_days, density_param, medium, redshift)
    return gamma


def blastwave_state(
    e_iso_erg: float,
    t_obs_days: float,
    density_param: float,
    *,
    eps_b: float = 0.01,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
) -> BlastWaveState:
    """Compute the full Blandford-McKee hydrodynamic and magnetic shock state.

    The comoving post-shock magnetic field is
    :math:`B' = \\sqrt{32 \\pi m_p \\epsilon_B n(R)}\\, \\Gamma c`.
    """
    eb = _require_fraction("eps_b", eps_b)
    t_src, gamma, r_cm, n_amb = _blastwave_hydro(e_iso_erg, t_obs_days, density_param, medium, redshift)
    b_gauss = math.sqrt(32.0 * math.pi * M_PROTON_G * eb * n_amb) * gamma * C_CM_S
    return BlastWaveState(
        medium=medium,
        t_obs_days=float(t_obs_days),
        t_src_s=t_src,
        lorentz_factor=gamma,
        radius_cm=r_cm,
        ambient_number_density_cm3=n_amb,
        magnetic_field_gauss=b_gauss,
    )


def synchrotron_nu_m_hz(
    e_iso_erg: float,
    t_obs_days: float,
    eps_e: float,
    eps_b: float,
    *,
    p: float = 2.5,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
    density_param: float = 1.0,
) -> float:
    """Minimum electron injection synchrotron frequency ``nu_m`` [Hz].

    Uses the Sari, Piran & Narayan (1998) relation
    :math:`\\gamma_m = \\epsilon_e \\frac{p-2}{p-1} \\frac{m_p}{m_e} \\Gamma`
    and :math:`\\nu_m = \\frac{\\Gamma \\gamma_m^2 e B'}{2 \\pi m_e c (1+z)}`.
    Note that :math:`\\nu_m` is analytically independent of ``density_param``
    in both uniform ISM and stellar-wind media.
    """
    ee = _require_fraction("eps_e", eps_e)
    eb = _require_fraction("eps_b", eps_b)
    p_val = _require_p(p)
    z = _require_non_negative("redshift", redshift)

    state = blastwave_state(
        e_iso_erg,
        t_obs_days,
        density_param,
        eps_b=eb,
        medium=medium,
        redshift=z,
    )
    gamma_m = ee * ((p_val - 2.0) / (p_val - 1.0)) * (M_PROTON_G / M_ELECTRON_G) * state.lorentz_factor
    return (
        state.lorentz_factor
        * gamma_m
        * gamma_m
        * E_CHARGE_ESU
        * state.magnetic_field_gauss
        / (2.0 * math.pi * M_ELECTRON_G * C_CM_S * (1.0 + z))
    )


def synchrotron_nu_c_hz(
    e_iso_erg: float,
    t_obs_days: float,
    density_param: float,
    eps_b: float,
    *,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
    compton_y: float = 0.0,
) -> float:
    """Synchrotron cooling frequency ``nu_c`` [Hz].

    Uses :math:`\\gamma_c = \\frac{6 \\pi m_e c}{\\sigma_T B'^2 \\Gamma t_{\\rm src} (1 + Y)}`
    and :math:`\\nu_c = \\frac{\\Gamma \\gamma_c^2 e B'}{2 \\pi m_e c (1+z)}`.
    In a uniform ISM :math:`\\nu_c \\propto t_{\\rm obs}^{-1/2}`; in a stellar
    wind :math:`\\nu_c \\propto t_{\\rm obs}^{+1/2}`.
    """
    eb = _require_fraction("eps_b", eps_b)
    z = _require_non_negative("redshift", redshift)
    y_val = _require_non_negative("compton_y", compton_y)

    state = blastwave_state(
        e_iso_erg,
        t_obs_days,
        density_param,
        eps_b=eb,
        medium=medium,
        redshift=z,
    )
    b_sq = state.magnetic_field_gauss * state.magnetic_field_gauss
    gamma_c = (6.0 * math.pi * M_ELECTRON_G * C_CM_S) / (
        SIGMA_T_CM2 * b_sq * state.lorentz_factor * state.t_src_s * (1.0 + y_val)
    )
    return (
        state.lorentz_factor
        * gamma_c
        * gamma_c
        * E_CHARGE_ESU
        * state.magnetic_field_gauss
        / (2.0 * math.pi * M_ELECTRON_G * C_CM_S * (1.0 + z))
    )


def synchrotron_peak_flux_mjy(
    e_iso_erg: float,
    density_param: float,
    eps_b: float,
    d_l_cm: float,
    *,
    t_obs_days: float = 1.0,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
) -> float:
    """Observed synchrotron peak flux density ``F_{nu,max}`` [mJy].

    Computed as :math:`F_{\\nu,\\max} = (1+z) \\frac{N_e P_{\\nu,\\max}}{4 \\pi d_L^2}`
    with :math:`P_{\\nu,\\max} = \\frac{m_e c^2 \\sigma_T \\Gamma B'}{3 e}` and
    total swept-up electrons :math:`N_e = \\frac{4}{3} \\pi R^3 n_0` (ISM) or
    :math:`N_e = 4 \\pi A R / m_p` (stellar wind).
    In a uniform ISM :math:`F_{\\nu,\\max}` is time-independent; in a stellar
    wind :math:`F_{\\nu,\\max} \\propto t_{\\rm obs}^{-1/2}`.
    """
    eb = _require_fraction("eps_b", eps_b)
    d_l = _require_positive("d_l_cm", d_l_cm)
    z = _require_non_negative("redshift", redshift)

    state = blastwave_state(
        e_iso_erg,
        t_obs_days,
        density_param,
        eps_b=eb,
        medium=medium,
        redshift=z,
    )
    if state.medium == "ism":
        n_electrons = (4.0 / 3.0) * math.pi * math.pow(state.radius_cm, 3.0) * state.ambient_number_density_cm3
    else:
        a_wind = density_param * A_STAR_REF_G_CM
        n_electrons = (4.0 * math.pi * a_wind * state.radius_cm) / M_PROTON_G

    p_nu_max = (M_ELECTRON_G * C_CM_S * C_CM_S * SIGMA_T_CM2 * state.lorentz_factor * state.magnetic_field_gauss) / (
        3.0 * E_CHARGE_ESU
    )
    f_nu_cgs = ((1.0 + z) * n_electrons * p_nu_max) / (4.0 * math.pi * d_l * d_l)
    return f_nu_cgs * MJY_PER_CGS_FLUX


def afterglow_flux_density_mjy(
    nu_hz: float,
    nu_m_hz: float,
    nu_c_hz: float,
    f_nu_max_mjy: float,
    *,
    p: float = 2.5,
) -> float:
    """Broken power-law synchrotron flux density ``F_nu`` [mJy] (SPN98 eqs. 7–8).

    Evaluates the optically thin synchrotron spectrum in both:

    - **Fast cooling** (:math:`\\nu_c < \\nu_m`):
      :math:`\\nu^{1/3}` below :math:`\\nu_c`, :math:`\\nu^{-1/2}` between
      :math:`\\nu_c` and :math:`\\nu_m`, and :math:`\\nu^{-p/2}` above
      :math:`\\nu_m`.
    - **Slow cooling** (:math:`\\nu_m \\le \\nu_c`):
      :math:`\\nu^{1/3}` below :math:`\\nu_m`, :math:`\\nu^{-(p-1)/2}` between
      :math:`\\nu_m` and :math:`\\nu_c`, and :math:`\\nu^{-p/2}` above
      :math:`\\nu_c`.

    The spectrum is strictly continuous at :math:`\\nu_m`, :math:`\\nu_c`, and
    across the fast-to-slow cooling transition :math:`\\nu_m = \\nu_c`.
    """
    nu = _require_positive("nu_hz", nu_hz)
    nu_m = _require_positive("nu_m_hz", nu_m_hz)
    nu_c = _require_positive("nu_c_hz", nu_c_hz)
    f_max = _require_positive("f_nu_max_mjy", f_nu_max_mjy)
    p_val = _require_p(p)

    if nu_c < nu_m:
        # Fast cooling (nu_c < nu_m)
        if nu < nu_c:
            return f_max * math.pow(nu / nu_c, 1.0 / 3.0)
        if nu < nu_m:
            return f_max * math.pow(nu / nu_c, -0.5)
        return f_max * math.pow(nu_m / nu_c, -0.5) * math.pow(nu / nu_m, -0.5 * p_val)

    # Slow cooling (nu_m <= nu_c)
    if nu < nu_m:
        return f_max * math.pow(nu / nu_m, 1.0 / 3.0)
    if nu < nu_c:
        return f_max * math.pow(nu / nu_m, -0.5 * (p_val - 1.0))
    return f_max * math.pow(nu_c / nu_m, -0.5 * (p_val - 1.0)) * math.pow(nu / nu_c, -0.5 * p_val)


def afterglow_spectrum_snapshot(
    e_iso_erg: float,
    t_obs_days: float,
    density_param: float,
    eps_e: float,
    eps_b: float,
    d_l_cm: float,
    *,
    p: float = 2.5,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
    compton_y: float = 0.0,
) -> AfterglowSpectrumSnapshot:
    """Compute a complete synchrotron spectral snapshot at ``t_obs_days``."""
    ee = _require_fraction("eps_e", eps_e)
    eb = _require_fraction("eps_b", eps_b)
    p_val = _require_p(p)
    z = _require_non_negative("redshift", redshift)
    y_val = _require_non_negative("compton_y", compton_y)
    d_l = _require_positive("d_l_cm", d_l_cm)

    bw = blastwave_state(
        e_iso_erg,
        t_obs_days,
        density_param,
        eps_b=eb,
        medium=medium,
        redshift=z,
    )
    nu_m = synchrotron_nu_m_hz(
        e_iso_erg,
        t_obs_days,
        ee,
        eb,
        p=p_val,
        medium=medium,
        redshift=z,
        density_param=density_param,
    )
    nu_c = synchrotron_nu_c_hz(
        e_iso_erg,
        t_obs_days,
        density_param,
        eb,
        medium=medium,
        redshift=z,
        compton_y=y_val,
    )
    f_max = synchrotron_peak_flux_mjy(
        e_iso_erg,
        density_param,
        eb,
        d_l,
        t_obs_days=t_obs_days,
        medium=medium,
        redshift=z,
    )
    regime: CoolingRegime = "fast" if nu_c < nu_m else "slow"
    return AfterglowSpectrumSnapshot(
        medium=medium,
        cooling_regime=regime,
        t_obs_days=float(t_obs_days),
        nu_m_hz=nu_m,
        nu_c_hz=nu_c,
        f_nu_max_mjy=f_max,
        blastwave=bw,
    )


def jet_break_time_days(
    e_iso_erg: float,
    density_param: float,
    theta_j_rad: float,
    *,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
) -> float:
    """Observer-frame jet break time ``t_j`` [days] (Sari, Piran & Halpern 1999).

    Defined by :math:`\\Gamma(t_j) = 1 / \\theta_j` for a conical relativistic
    jet of half-opening angle ``theta_j_rad`` [rad]:

    - **ISM** (:math:`k=0`): :math:`t_j \\propto (1+z) (E_{\\rm iso}/n_0)^{1/3} \\theta_j^{8/3}`.
    - **Wind** (:math:`k=2`): :math:`t_j \\propto (1+z) (E_{\\rm iso}/A_*) \\theta_j^4`.
    """
    e_iso = _require_positive("e_iso_erg", e_iso_erg)
    rho_param = _require_positive("density_param", density_param)
    theta_j = _require_theta_j(theta_j_rad)
    med = _require_medium(medium)
    z = _require_non_negative("redshift", redshift)

    if med == "ism":
        t_src_j = math.pow(
            (17.0 * e_iso) / (1024.0 * math.pi * rho_param * M_PROTON_G * math.pow(C_CM_S, 5.0)),
            1.0 / 3.0,
        ) * math.pow(theta_j, 8.0 / 3.0)
    else:
        a_wind = rho_param * A_STAR_REF_G_CM
        t_src_j = (9.0 * e_iso * math.pow(theta_j, 4.0)) / (64.0 * math.pi * a_wind * math.pow(C_CM_S, 3.0))

    return ((1.0 + z) * t_src_j) / DAY_S


def beaming_corrected_energy_erg(e_iso_erg: float, theta_j_rad: float) -> float:
    """Beaming-corrected true kinetic energy ``E_true = (1 - cos theta_j) E_iso`` [erg].

    Uses the cancellation-free identity :math:`1 - \\cos\\theta_j = 2 \\sin^2(\\theta_j / 2)`
    for a bipolar conical jet (Frail et al. 2001; Sari, Piran & Halpern 1999).
    """
    e_iso = _require_positive("e_iso_erg", e_iso_erg)
    theta_j = _require_theta_j(theta_j_rad)
    half_sin = math.sin(0.5 * theta_j)
    beaming_factor = 2.0 * half_sin * half_sin
    return beaming_factor * e_iso


def jet_break_summary(
    e_iso_erg: float,
    density_param: float,
    theta_j_rad: float,
    *,
    medium: CircumburstMedium = "ism",
    redshift: float = 0.0,
) -> JetBreakSummary:
    """Compute jet break time, beaming factor, and true kinetic energy."""
    e_iso = _require_positive("e_iso_erg", e_iso_erg)
    theta_j = _require_theta_j(theta_j_rad)
    t_j_days = jet_break_time_days(
        e_iso,
        density_param,
        theta_j,
        medium=medium,
        redshift=redshift,
    )
    half_sin = math.sin(0.5 * theta_j)
    f_b = 2.0 * half_sin * half_sin
    return JetBreakSummary(
        medium=medium,
        theta_j_rad=theta_j,
        jet_break_time_days=t_j_days,
        beaming_factor=f_b,
        e_iso_erg=e_iso,
        e_true_erg=f_b * e_iso,
    )


def afterglow_closure_indices(
    p: float,
    *,
    medium: CircumburstMedium = "ism",
    cooling: CoolingRegime = "slow",
    segment: SpectralSegment = "between_breaks",
    post_jet_break: bool = False,
) -> ClosureRelation:
    """Return canonical GRB afterglow closure indices ``(alpha, beta)``.

    Convention: :math:`F_\\nu(t, \\nu) \\propto t^{-\\alpha} \\nu^{-\\beta}`.
    Implements Sari, Piran & Narayan (1998), Chevalier & Li (2000), and
    Sari, Piran & Halpern (1999) (sideways-expanding post-jet-break regime).
    """
    p_val = _require_p(p)
    med = _require_medium(medium)
    cool = _require_cooling(cooling)
    seg = _require_segment(segment)
    if not isinstance(post_jet_break, bool):
        raise ValueError(f"post_jet_break must be a bool, got {post_jet_break!r}")

    if seg == "below_peak":
        beta = -1.0 / 3.0
    elif seg == "between_breaks":
        beta = 0.5 * (p_val - 1.0) if cool == "slow" else 0.5
    else:
        beta = 0.5 * p_val

    if post_jet_break:
        # Sideways-expanding relativistic jet (Sari, Piran & Halpern 1999):
        # F_max ~ t^-1, nu_m ~ t^-2, nu_c ~ t^0 (same for ISM and wind).
        if seg == "below_peak":
            alpha = 1.0 / 3.0 if cool == "slow" else 1.0
        elif seg == "between_breaks":
            alpha = p_val if cool == "slow" else 1.0
        else:
            alpha = p_val
    elif med == "ism":
        if seg == "below_peak":
            alpha = -0.5 if cool == "slow" else -1.0 / 6.0
        elif seg == "between_breaks":
            alpha = 0.75 * (p_val - 1.0) if cool == "slow" else 0.25
        else:
            alpha = 0.25 * (3.0 * p_val - 2.0)
    else:
        # Stellar wind (k = 2)
        if seg == "below_peak":
            alpha = 0.0 if cool == "slow" else 2.0 / 3.0
        elif seg == "between_breaks":
            alpha = 0.25 * (3.0 * p_val - 1.0) if cool == "slow" else 0.25
        else:
            alpha = 0.25 * (3.0 * p_val - 2.0)

    return ClosureRelation(
        medium=med,
        cooling_regime=cool,
        segment=seg,
        post_jet_break=post_jet_break,
        alpha=alpha,
        beta=beta,
    )
