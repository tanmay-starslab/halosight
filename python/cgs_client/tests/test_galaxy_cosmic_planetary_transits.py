"""Unit tests for exoplanet transit geometry, transmission spectroscopy, and atmospheric escape."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_cosmic_planetary_transits import (
    AU_CM,
    GM_EARTH_CGS,
    REARTH_CM,
    RSUN_CM,
    TransitSystemSummary,
    atmosphere_scale_height_km,
    energy_limited_mass_loss_g_s,
    evaluate_transit_system,
    jeans_escape_parameter,
    kempton18_tsm,
    planet_equilibrium_temp_k,
    transit_depth,
    transit_durations_hours,
    transit_probability,
    transit_stellar_density_g_cm3,
    transmission_signal_ppm,
)


# ---------------------------------------------------------------------------
# Transit depth
# ---------------------------------------------------------------------------


def test_transit_depth_earth_sun_benchmark() -> None:
    """Earth transiting the Sun produces ~84 ppm transit depth."""
    depth = transit_depth(1.0, 1.0)
    assert math.isclose(depth * 1.0e6, 84.05, rel_tol=2.0e-3)


def test_transit_depth_hd209458b_benchmark() -> None:
    """HD 209458 b (Rp ~ 15.23 R_earth, R* ~ 1.155 R_sun) gives ~1.46% depth."""
    depth = transit_depth(15.23, 1.155)
    assert math.isclose(depth, 0.01461, rel_tol=1.0e-2)


def test_transit_depth_quadratic_scaling() -> None:
    """Doubling planet radius quadruples depth; doubling stellar radius quarters it."""
    d0 = transit_depth(2.0, 1.0)
    assert math.isclose(transit_depth(4.0, 1.0) / d0, 4.0, rel_tol=1.0e-12)
    assert math.isclose(transit_depth(2.0, 2.0) / d0, 0.25, rel_tol=1.0e-12)


# ---------------------------------------------------------------------------
# Transit probability
# ---------------------------------------------------------------------------


def test_transit_probability_earth_sun_benchmark() -> None:
    """Earth-Sun geometric transit probability is R_sun / AU ~ 0.00465."""
    p_tr = transit_probability(1.0, 1.0)
    assert math.isclose(p_tr, 0.00465047, rel_tol=1.0e-4)


def test_transit_probability_includes_planet_radius() -> None:
    """Including planet radius increases transit probability by (1 + Rp/R*)."""
    p0 = transit_probability(1.0, 0.05, r_p_rearth=0.0)
    p1 = transit_probability(1.0, 0.05, r_p_rearth=11.0)
    expected_ratio = 1.0 + (11.0 * REARTH_CM) / RSUN_CM
    assert math.isclose(p1 / p0, expected_ratio, rel_tol=1.0e-12)


def test_transit_probability_eccentric_periastron_and_apastron() -> None:
    """Periastron transits (omega=+pi/2) boost P_tr by 1/(1-e); apastron reduces by 1/(1+e)."""
    ecc = 0.4
    p_circ = transit_probability(1.0, 0.5)
    p_peri = transit_probability(1.0, 0.5, ecc=ecc, omega_rad=math.pi / 2.0)
    p_apa = transit_probability(1.0, 0.5, ecc=ecc, omega_rad=-math.pi / 2.0)
    assert math.isclose(p_peri / p_circ, 1.0 / (1.0 - ecc), rel_tol=1.0e-12)
    assert math.isclose(p_apa / p_circ, 1.0 / (1.0 + ecc), rel_tol=1.0e-12)


def test_transit_probability_clamped_to_unity() -> None:
    """Ultra-close orbits clamp geometric transit probability to 1.0."""
    p_tr = transit_probability(2.0, 0.005, ecc=0.5, omega_rad=math.pi / 2.0)
    assert p_tr == 1.0


# ---------------------------------------------------------------------------
# Transit durations (T14, T23)
# ---------------------------------------------------------------------------


def test_transit_durations_earth_sun_benchmark() -> None:
    """Equatorial Earth-Sun transit has T14 ~ 13.1 hr and T23 < T14."""
    t14, t23 = transit_durations_hours(365.25636, 1.0, 1.0, 1.0, 0.0)
    assert 12.9 < t14 < 13.2
    assert 0.0 < t23 < t14


def test_transit_durations_hd209458b_benchmark() -> None:
    """HD 209458 b benchmark reproduces exact Winn (2010) Eq. 14-15 T14 ~ 3.06 hr and T23 ~ 2.19 hr."""
    t14, t23 = transit_durations_hours(3.52475, 1.155, 0.04747, 15.23, 0.507)
    assert math.isclose(t14, 3.0574, rel_tol=1.0e-3)
    assert math.isclose(t23, 2.1942, rel_tol=1.0e-3)
    assert t23 < t14


def test_transit_durations_grazing_geometry() -> None:
    """For 1 - k <= b < 1 + k, transit is grazing: T14 > 0 and T23 == 0."""
    # k = (15.23 * REARTH_CM) / (1.155 * RSUN_CM) ~ 0.1209 -> 1 - k ~ 0.879, 1 + k ~ 1.121
    t14, t23 = transit_durations_hours(3.52475, 1.155, 0.04747, 15.23, 0.95)
    assert t14 > 0.0
    assert t23 == 0.0


def test_transit_durations_non_transiting_geometry() -> None:
    """For b >= 1 + k, no transit occurs and both durations are 0.0."""
    t14, t23 = transit_durations_hours(3.52475, 1.155, 0.04747, 15.23, 1.25)
    assert t14 == 0.0
    assert t23 == 0.0


def test_transit_durations_decrease_with_impact_parameter() -> None:
    """Both T14 and T23 decrease monotonically as impact parameter increases."""
    t14_0, t23_0 = transit_durations_hours(10.0, 1.0, 0.09, 5.0, 0.0)
    t14_mid, t23_mid = transit_durations_hours(10.0, 1.0, 0.09, 5.0, 0.5)
    t14_hi, t23_hi = transit_durations_hours(10.0, 1.0, 0.09, 5.0, 0.8)
    assert t14_0 > t14_mid > t14_hi > 0.0
    assert t23_0 > t23_mid > t23_hi > 0.0


# ---------------------------------------------------------------------------
# Transit stellar density
# ---------------------------------------------------------------------------


def test_transit_stellar_density_solar_benchmark() -> None:
    """Earth's orbital period and a/R_sun recover the solar mean density (~1.408 g/cm^3)."""
    a_over_rsun = AU_CM / RSUN_CM
    rho_sun = transit_stellar_density_g_cm3(365.25636, a_over_rsun)
    assert math.isclose(rho_sun, 1.408, rel_tol=2.0e-3)


def test_transit_stellar_density_scaling() -> None:
    """Mean stellar density scales as (a/R*)^3 * P^-2."""
    rho0 = transit_stellar_density_g_cm3(5.0, 10.0)
    assert math.isclose(transit_stellar_density_g_cm3(5.0, 20.0) / rho0, 8.0, rel_tol=1.0e-12)
    assert math.isclose(transit_stellar_density_g_cm3(10.0, 10.0) / rho0, 0.25, rel_tol=1.0e-12)


# ---------------------------------------------------------------------------
# Equilibrium temperature
# ---------------------------------------------------------------------------


def test_equilibrium_temp_earth_benchmark() -> None:
    """Earth with A_B = 0.306 and full redistribution (f=0.25) gives T_eq ~ 254 K."""
    t_eq = planet_equilibrium_temp_k(5772.0, 1.0, 1.0, bond_albedo=0.306, redist_factor=0.25)
    assert math.isclose(t_eq, 254.0, rel_tol=5.0e-3)


def test_equilibrium_temp_hd209458b_benchmark() -> None:
    """HD 209458 b (T*=6065 K, R*=1.155 Rsun, a=0.04747 AU, A_B=0) gives ~1450 K."""
    t_eq = planet_equilibrium_temp_k(6065.0, 1.155, 0.04747, bond_albedo=0.0, redist_factor=0.25)
    assert math.isclose(t_eq, 1449.0, rel_tol=1.0e-2)


def test_equilibrium_temp_albedo_and_redistribution_scaling() -> None:
    """T_eq = 0 at A_B=1 and scales as f^(1/4) for dayside vs full redistribution."""
    assert planet_equilibrium_temp_k(5772.0, 1.0, 1.0, bond_albedo=1.0) == 0.0
    t_full = planet_equilibrium_temp_k(5772.0, 1.0, 1.0, redist_factor=0.25)
    t_day = planet_equilibrium_temp_k(5772.0, 1.0, 1.0, redist_factor=0.5)
    assert math.isclose(t_day / t_full, math.pow(2.0, 0.25), rel_tol=1.0e-12)


# ---------------------------------------------------------------------------
# Scale height & transmission signal
# ---------------------------------------------------------------------------


def test_atmosphere_scale_height_earth_and_hot_jupiter() -> None:
    """Check Earth (N2/O2, ~7.5 km at 255 K) and Hot Jupiter (H2/He, ~558 km at 1450 K)."""
    h_earth = atmosphere_scale_height_km(255.0, 9.80665, mu_amu=28.97)
    assert math.isclose(h_earth, 7.46, rel_tol=5.0e-3)

    h_hj = atmosphere_scale_height_km(1450.0, 9.4, mu_amu=2.3)
    assert math.isclose(h_hj, 558.0, rel_tol=1.0e-2)


def test_atmosphere_scale_height_scaling() -> None:
    """Scale height is proportional to T_eq and inversely proportional to g and mu."""
    h0 = atmosphere_scale_height_km(1000.0, 10.0, mu_amu=2.3)
    assert math.isclose(atmosphere_scale_height_km(2000.0, 10.0, mu_amu=2.3) / h0, 2.0, rel_tol=1e-12)
    assert math.isclose(atmosphere_scale_height_km(1000.0, 20.0, mu_amu=2.3) / h0, 0.5, rel_tol=1e-12)
    assert math.isclose(atmosphere_scale_height_km(1000.0, 10.0, mu_amu=4.6) / h0, 0.5, rel_tol=1e-12)


def test_transmission_signal_ppm_hd209458b_and_scaling() -> None:
    """HD 209458 b 2-scale-height feature is ~335 ppm and scales linearly with N_H and H."""
    sig2 = transmission_signal_ppm(15.23, 1.155, 558.0, n_scale_heights=2.0)
    assert math.isclose(sig2, 335.0, rel_tol=1.0e-2)

    sig5 = transmission_signal_ppm(15.23, 1.155, 558.0, n_scale_heights=5.0)
    assert math.isclose(sig5 / sig2, 2.5, rel_tol=1.0e-12)


# ---------------------------------------------------------------------------
# Kempton et al. (2018) TSM
# ---------------------------------------------------------------------------


def test_kempton18_tsm_scale_factor_breakpoints() -> None:
    """Verify exact Kempton et al. (2018) Table 1 scale-factor jumps across radius bins."""
    # Evaluate just below and at each breakpoint (1.5, 2.75, 4.0 R_earth)
    # Remove the R_p^3 dependence by dividing by R_p^3.
    def norm_tsm(rp: float) -> float:
        return kempton18_tsm(rp, 5.0, 500.0, 1.0, 10.0) / (rp * rp * rp)

    s_terr = norm_tsm(1.4999)
    s_small_subnep = norm_tsm(1.5)
    s_large_subnep = norm_tsm(2.75)
    s_giant = norm_tsm(4.0)
    s_hj = norm_tsm(12.0)

    assert math.isclose(s_small_subnep / s_terr, 1.26 / 0.190, rel_tol=1.0e-12)
    assert math.isclose(s_large_subnep / s_small_subnep, 1.28 / 1.26, rel_tol=1.0e-12)
    assert math.isclose(s_giant / s_large_subnep, 1.15 / 1.28, rel_tol=1.0e-12)
    assert math.isclose(s_hj / s_giant, 1.0, rel_tol=1.0e-12)


def test_kempton18_tsm_magnitude_scaling() -> None:
    """Increasing J magnitude by 5 reduces TSM by exactly a factor of 10."""
    tsm_bright = kempton18_tsm(2.5, 6.0, 600.0, 0.5, 7.0)
    tsm_faint = kempton18_tsm(2.5, 6.0, 600.0, 0.5, 12.0)
    assert math.isclose(tsm_bright / tsm_faint, 10.0, rel_tol=1.0e-12)


def test_kempton18_tsm_gj1214b_benchmark() -> None:
    """GJ 1214 b (Rp~2.74 R_earth, Mp~8.17 M_earth, Teq~596 K, R*~0.215 Rsun, J~9.75)."""
    tsm = kempton18_tsm(2.74, 8.17, 596.0, 0.215, 9.75)
    # High-priority JWST benchmark target: TSM ~ 460
    assert 400.0 < tsm < 520.0


# ---------------------------------------------------------------------------
# Atmospheric escape (energy-limited & Jeans)
# ---------------------------------------------------------------------------


def test_energy_limited_mass_loss_exact_formula_and_zero_flux() -> None:
    """Verify exact CGS formula and zero mass loss when F_XUV == 0."""
    assert energy_limited_mass_loss_g_s(0.0, 2.0, 5.0) == 0.0

    f_xuv = 1.0e4
    rp = 2.0
    mp = 5.0
    eta = 0.15
    k_tide = 0.8
    expected = (eta * math.pi * (rp * REARTH_CM) ** 3 * f_xuv) / (mp * GM_EARTH_CGS * k_tide)
    got = energy_limited_mass_loss_g_s(f_xuv, rp, mp, efficiency=eta, k_tide=k_tide)
    assert math.isclose(got, expected, rel_tol=1.0e-12)


def test_energy_limited_mass_loss_scaling() -> None:
    """Mass-loss rate scales as F_XUV * R_p^3 * M_p^-1 * eta * K_tide^-1."""
    m0 = energy_limited_mass_loss_g_s(1.0e3, 2.0, 5.0, efficiency=0.1, k_tide=1.0)
    assert math.isclose(
        energy_limited_mass_loss_g_s(3.0e3, 2.0, 5.0, efficiency=0.1, k_tide=1.0) / m0,
        3.0,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        energy_limited_mass_loss_g_s(1.0e3, 4.0, 5.0, efficiency=0.1, k_tide=1.0) / m0,
        8.0,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        energy_limited_mass_loss_g_s(1.0e3, 2.0, 10.0, efficiency=0.1, k_tide=1.0) / m0,
        0.5,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        energy_limited_mass_loss_g_s(1.0e3, 2.0, 5.0, efficiency=0.2, k_tide=0.5) / m0,
        4.0,
        rel_tol=1.0e-12,
    )


def test_jeans_escape_parameter_earth_exobase_benchmark() -> None:
    """Atomic hydrogen at Earth's 1000 K exobase gives lambda_J ~ 7.52."""
    lam = jeans_escape_parameter(1.0, 1.0, 1000.0, mu_amu=1.0)
    assert math.isclose(lam, 7.516, rel_tol=2.0e-3)


def test_jeans_escape_parameter_scaling() -> None:
    """Jeans parameter scales as M_p * mu / (R_p * T_exo)."""
    l0 = jeans_escape_parameter(1.0, 1.0, 1000.0, mu_amu=1.0)
    assert math.isclose(jeans_escape_parameter(2.0, 1.0, 1000.0, mu_amu=1.0) / l0, 2.0, rel_tol=1e-12)
    assert math.isclose(jeans_escape_parameter(1.0, 2.0, 1000.0, mu_amu=1.0) / l0, 0.5, rel_tol=1e-12)
    assert math.isclose(jeans_escape_parameter(1.0, 1.0, 2000.0, mu_amu=1.0) / l0, 0.5, rel_tol=1e-12)
    assert math.isclose(jeans_escape_parameter(1.0, 1.0, 1000.0, mu_amu=4.0) / l0, 4.0, rel_tol=1e-12)


# ---------------------------------------------------------------------------
# Summary dataclass and evaluate_transit_system
# ---------------------------------------------------------------------------


def test_evaluate_transit_system_hd209458b() -> None:
    """End-to-end HD 209458 b summary matches all physical benchmarks."""
    summary = evaluate_transit_system(
        period_days=3.52475,
        r_star_rsun=1.155,
        t_star_k=6065.0,
        a_au=0.04747,
        r_p_rearth=15.23,
        m_p_mearth=219.3,
        impact_param=0.507,
        j_mag=6.591,
        f_xuv_cgs=1.0e3,
    )
    assert isinstance(summary, TransitSystemSummary)
    assert not summary.is_grazing
    assert math.isclose(summary.transit_depth_ppm, 14_610.0, rel_tol=1.0e-2)
    assert math.isclose(summary.t14_hours, 3.07, rel_tol=2.0e-2)
    assert summary.t23_hours < summary.t14_hours
    assert math.isclose(summary.equilibrium_temp_k, 1449.0, rel_tol=1.0e-2)
    assert summary.surface_gravity_m_s2 > 8.0
    assert summary.scale_height_km > 400.0
    assert summary.tsm > 500.0
    assert summary.mass_loss_g_s > 0.0
    assert summary.jeans_lambda > 0.0


def test_evaluate_transit_system_earth_sun() -> None:
    """End-to-end Earth-Sun summary reproduces canonical values."""
    summary = evaluate_transit_system(
        period_days=365.25636,
        r_star_rsun=1.0,
        t_star_k=5772.0,
        a_au=1.0,
        r_p_rearth=1.0,
        m_p_mearth=1.0,
        impact_param=0.0,
        bond_albedo=0.306,
        mu_amu=28.97,
        t_exo_k=1000.0,
    )
    assert math.isclose(summary.transit_depth_ppm, 84.05, rel_tol=2.0e-3)
    assert math.isclose(summary.t14_hours, 13.095, rel_tol=5.0e-3)
    assert math.isclose(summary.stellar_density_g_cm3, 1.408, rel_tol=2.0e-3)
    assert math.isclose(summary.equilibrium_temp_k, 254.0, rel_tol=5.0e-3)
    assert math.isclose(summary.surface_gravity_m_s2, 9.798, rel_tol=5.0e-3)
    assert math.isclose(summary.jeans_lambda, 7.516, rel_tol=2.0e-3)


def test_evaluate_transit_system_grazing_flag_and_frozen_to_dict() -> None:
    """Grazing systems set is_grazing=True, dataclass is frozen, and to_dict is complete."""
    summary = evaluate_transit_system(
        period_days=3.52475,
        r_star_rsun=1.155,
        t_star_k=6065.0,
        a_au=0.04747,
        r_p_rearth=15.23,
        m_p_mearth=219.3,
        impact_param=0.95,
    )
    assert summary.is_grazing is True
    assert summary.t14_hours > 0.0
    assert summary.t23_hours == 0.0

    as_dict = summary.to_dict()
    assert set(as_dict.keys()) == {f.name for f in dataclasses.fields(TransitSystemSummary)}
    assert as_dict["is_grazing"] is True

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.tsm = 0.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Input validation (finite values and physical bounds)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf])
def test_transit_depth_rejects_invalid_inputs(bad: float) -> None:
    """transit_depth rejects non-positive or non-finite radii."""
    with pytest.raises(ValueError):
        transit_depth(bad, 1.0)
    with pytest.raises(ValueError):
        transit_depth(1.0, bad)


@pytest.mark.parametrize("bad_ecc", [-0.01, 1.0, 1.2, math.nan, math.inf])
def test_transit_probability_rejects_invalid_ecc(bad_ecc: float) -> None:
    """transit_probability rejects eccentricity outside [0, 1) or non-finite."""
    with pytest.raises(ValueError):
        transit_probability(1.0, 1.0, ecc=bad_ecc)


def test_transit_probability_rejects_negative_rp_and_nonfinite_omega() -> None:
    """transit_probability rejects negative r_p_rearth and non-finite omega_rad."""
    with pytest.raises(ValueError):
        transit_probability(1.0, 1.0, r_p_rearth=-0.1)
    with pytest.raises(ValueError):
        transit_probability(1.0, 1.0, omega_rad=math.nan)


def test_transit_durations_rejects_unphysical_geometry() -> None:
    """transit_durations_hours rejects orbits inside the star or b > a/R_star."""
    # Orbit inside star: a = 0.002 AU < R_sun (~0.00465 AU)
    with pytest.raises(ValueError, match="outside the host star"):
        transit_durations_hours(0.5, 1.0, 0.002, 1.0, 0.0)
    # Impact parameter exceeding a / R_star
    with pytest.raises(ValueError, match="impact_param"):
        transit_durations_hours(3.5, 1.0, 0.05, 5.0, 20.0)
    # Negative impact parameter
    with pytest.raises(ValueError):
        transit_durations_hours(3.5, 1.0, 0.05, 5.0, -0.1)


def test_stellar_density_rejects_invalid_inputs() -> None:
    """transit_stellar_density_g_cm3 rejects non-positive or non-finite inputs."""
    with pytest.raises(ValueError):
        transit_stellar_density_g_cm3(0.0, 10.0)
    with pytest.raises(ValueError):
        transit_stellar_density_g_cm3(5.0, -1.0)
    with pytest.raises(ValueError):
        transit_stellar_density_g_cm3(math.nan, 10.0)


def test_equilibrium_temp_rejects_invalid_albedo_and_redist() -> None:
    """planet_equilibrium_temp_k enforces 0 <= A_B <= 1 and 0 < f <= 1."""
    with pytest.raises(ValueError):
        planet_equilibrium_temp_k(5772.0, 1.0, 1.0, bond_albedo=-0.1)
    with pytest.raises(ValueError):
        planet_equilibrium_temp_k(5772.0, 1.0, 1.0, bond_albedo=1.1)
    with pytest.raises(ValueError):
        planet_equilibrium_temp_k(5772.0, 1.0, 1.0, redist_factor=0.0)
    with pytest.raises(ValueError):
        planet_equilibrium_temp_k(5772.0, 1.0, 1.0, redist_factor=1.5)


def test_scale_height_and_transmission_signal_reject_invalid_inputs() -> None:
    """Scale height and transmission signal validate strictly positive finite inputs."""
    with pytest.raises(ValueError):
        atmosphere_scale_height_km(0.0, 9.8)
    with pytest.raises(ValueError):
        atmosphere_scale_height_km(300.0, 0.0)
    with pytest.raises(ValueError):
        atmosphere_scale_height_km(300.0, 9.8, mu_amu=-2.0)
    with pytest.raises(ValueError):
        transmission_signal_ppm(1.0, 1.0, 0.0)
    with pytest.raises(ValueError):
        transmission_signal_ppm(1.0, 1.0, 10.0, n_scale_heights=0.0)


def test_kempton18_tsm_rejects_invalid_inputs() -> None:
    """kempton18_tsm rejects non-positive physical params and non-finite j_mag."""
    with pytest.raises(ValueError):
        kempton18_tsm(0.0, 5.0, 500.0, 1.0, 10.0)
    with pytest.raises(ValueError):
        kempton18_tsm(2.0, -5.0, 500.0, 1.0, 10.0)
    with pytest.raises(ValueError):
        kempton18_tsm(2.0, 5.0, 500.0, 1.0, math.inf)


def test_escape_functions_reject_invalid_inputs() -> None:
    """Energy-limited and Jeans escape functions enforce physical bounds."""
    with pytest.raises(ValueError):
        energy_limited_mass_loss_g_s(-1.0, 2.0, 5.0)
    with pytest.raises(ValueError):
        energy_limited_mass_loss_g_s(1.0e3, 2.0, 5.0, efficiency=0.0)
    with pytest.raises(ValueError):
        energy_limited_mass_loss_g_s(1.0e3, 2.0, 5.0, efficiency=1.5)
    with pytest.raises(ValueError):
        energy_limited_mass_loss_g_s(1.0e3, 2.0, 5.0, k_tide=0.0)
    with pytest.raises(ValueError):
        energy_limited_mass_loss_g_s(1.0e3, 2.0, 5.0, k_tide=1.1)
    with pytest.raises(ValueError):
        jeans_escape_parameter(1.0, 1.0, 0.0)
    with pytest.raises(ValueError):
        jeans_escape_parameter(1.0, 1.0, 1000.0, mu_amu=math.nan)


def test_evaluate_transit_system_rejects_unit_albedo() -> None:
    """evaluate_transit_system raises ValueError when bond_albedo == 1.0 (T_eq == 0)."""
    with pytest.raises(ValueError, match="equilibrium_temp_k"):
        evaluate_transit_system(
            period_days=365.25,
            r_star_rsun=1.0,
            t_star_k=5772.0,
            a_au=1.0,
            r_p_rearth=1.0,
            m_p_mearth=1.0,
            bond_albedo=1.0,
        )
