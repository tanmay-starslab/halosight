"""Unit tests for cgs_client.galaxy_cosmic_white_dwarf_cooling."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import galaxy_cosmic_white_dwarf_cooling as wd


# ---------------------------------------------------------------------------
# Chandrasekhar limiting mass
# ---------------------------------------------------------------------------


def test_chandrasekhar_mass_canonical_mu2() -> None:
    assert math.isclose(wd.chandrasekhar_mass_msun(), 1.44, rel_tol=1e-12)
    assert math.isclose(wd.chandrasekhar_mass_msun(2.0), 1.44, rel_tol=1e-12)


def test_chandrasekhar_mass_scales_as_inverse_mu_e_squared() -> None:
    m1 = wd.chandrasekhar_mass_msun(2.0)
    m2 = wd.chandrasekhar_mass_msun(4.0)
    assert math.isclose(m2 / m1, 0.25, rel_tol=1e-12)


def test_chandrasekhar_mass_iron_core_lower_than_co() -> None:
    # Fe-56 has mu_e = 56/26 ~ 2.1538 -> M_Ch ~ 1.24 M_sun
    m_fe = wd.chandrasekhar_mass_msun(56.0 / 26.0)
    assert 1.20 < m_fe < 1.28
    assert m_fe < wd.chandrasekhar_mass_msun(2.0)


# ---------------------------------------------------------------------------
# Canonical 0.6 M_sun CO white dwarf structure benchmarks
# ---------------------------------------------------------------------------


def test_canonical_0p6_msun_wd_radius_benchmark() -> None:
    r = wd.white_dwarf_radius_rsun(0.6)
    assert 0.0115 < r < 0.0135
    assert math.isclose(r, 0.01245, rel_tol=0.02)


def test_canonical_0p6_msun_wd_logg_benchmark() -> None:
    r = wd.white_dwarf_radius_rsun(0.6)
    logg = wd.white_dwarf_logg_cgs(0.6, r)
    assert 7.9 < logg < 8.15
    assert math.isclose(logg, 8.0, abs_tol=0.05)


def test_canonical_0p6_msun_wd_gravitational_redshift_benchmark() -> None:
    r = wd.white_dwarf_radius_rsun(0.6)
    v_grav = wd.white_dwarf_gravitational_redshift_kms(0.6, r)
    assert 28.0 < v_grav < 33.0
    assert math.isclose(v_grav, 30.0, rel_tol=0.05)


# ---------------------------------------------------------------------------
# Nauenberg (1972) mass-radius physics & asymptotics
# ---------------------------------------------------------------------------


def test_radius_vanishes_as_mass_approaches_chandrasekhar_limit() -> None:
    m_ch = wd.chandrasekhar_mass_msun(2.0)
    r_mid = wd.white_dwarf_radius_rsun(0.6)
    r_near_1 = wd.white_dwarf_radius_rsun(m_ch * (1.0 - 1e-4))
    r_near_2 = wd.white_dwarf_radius_rsun(m_ch * (1.0 - 1e-8))
    assert r_near_2 < r_near_1 < r_mid
    assert r_near_2 < 1e-5


def test_radius_nonrelativistic_low_mass_scaling_m_minus_one_third() -> None:
    # For M << M_Ch, R ~ R0 * (M/M_Ch)^(-1/3)
    r1 = wd.white_dwarf_radius_rsun(0.01)
    r2 = wd.white_dwarf_radius_rsun(0.08)
    # (0.08 / 0.01)^(-1/3) = 0.5
    assert math.isclose(r2 / r1, 0.5, rel_tol=0.02)


def test_structure_monotonicity_with_mass() -> None:
    masses = [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.35]
    radii = [wd.white_dwarf_radius_rsun(m) for m in masses]
    loggs = [wd.white_dwarf_logg_cgs(m, r) for m, r in zip(masses, radii)]
    vgravs = [wd.white_dwarf_gravitational_redshift_kms(m, r) for m, r in zip(masses, radii)]
    assert all(radii[i] > radii[i + 1] for i in range(len(masses) - 1))
    assert all(loggs[i] < loggs[i + 1] for i in range(len(masses) - 1))
    assert all(vgravs[i] < vgravs[i + 1] for i in range(len(masses) - 1))


def test_radius_rejects_mass_at_or_above_chandrasekhar_limit() -> None:
    m_ch = wd.chandrasekhar_mass_msun(2.0)
    with pytest.raises(ValueError, match="M_Ch"):
        wd.white_dwarf_radius_rsun(m_ch)
    with pytest.raises(ValueError, match="M_Ch"):
        wd.white_dwarf_radius_rsun(m_ch + 0.1)


def test_radius_mu_e_scaling_at_fixed_mass_fraction() -> None:
    # At fixed M / M_Ch, R scales linearly with (2 / mu_e)
    m_ch_2 = wd.chandrasekhar_mass_msun(2.0)
    m_ch_3 = wd.chandrasekhar_mass_msun(3.0)
    r2 = wd.white_dwarf_radius_rsun(0.5 * m_ch_2, mu_e=2.0)
    r3 = wd.white_dwarf_radius_rsun(0.5 * m_ch_3, mu_e=3.0)
    assert math.isclose(r3 / r2, 2.0 / 3.0, rel_tol=1e-12)


def test_logg_and_gravitational_redshift_exact_scaling() -> None:
    logg_1 = wd.white_dwarf_logg_cgs(0.6, 0.012)
    logg_2 = wd.white_dwarf_logg_cgs(1.2, 0.012)
    assert math.isclose(logg_2 - logg_1, math.log10(2.0), rel_tol=1e-12)

    v1 = wd.white_dwarf_gravitational_redshift_kms(0.6, 0.012)
    v2 = wd.white_dwarf_gravitational_redshift_kms(0.6, 0.006)
    assert math.isclose(v2 / v1, 2.0, rel_tol=1e-12)


# ---------------------------------------------------------------------------
# Mestel (1952) radiative-envelope cooling theory
# ---------------------------------------------------------------------------


def test_mestel_luminosity_temperature_mass_opacity_scalings() -> None:
    l0 = wd.mestel_luminosity_lsun(0.6, 1.0e7, opacity_z=0.001)
    # L proportional to M
    l_2m = wd.mestel_luminosity_lsun(1.2, 1.0e7, opacity_z=0.001)
    assert math.isclose(l_2m / l0, 2.0, rel_tol=1e-12)
    # L proportional to T_core^(7/2)
    l_2t = wd.mestel_luminosity_lsun(0.6, 2.0e7, opacity_z=0.001)
    assert math.isclose(l_2t / l0, math.pow(2.0, 3.5), rel_tol=1e-12)
    # L inversely proportional to Z
    l_2z = wd.mestel_luminosity_lsun(0.6, 1.0e7, opacity_z=0.002)
    assert math.isclose(l_2z / l0, 0.5, rel_tol=1e-12)


def test_mestel_cooling_age_l_proportional_to_t_minus_7_over_5() -> None:
    # t_cool proportional to (M / L)^(5/7)  <=>  L proportional to t_cool^(-7/5)
    t1 = wd.mestel_cooling_age_gyr(0.6, 1.0e-3)
    t2 = wd.mestel_cooling_age_gyr(0.6, 1.0e-4)
    # Factor of 10 drop in L increases age by 10^(5/7)
    assert math.isclose(t2 / t1, math.pow(10.0, 5.0 / 7.0), rel_tol=1e-12)
    # Equivalently, (L2 / L1) == (t2 / t1)^(-7/5)
    assert math.isclose(1.0e-4 / 1.0e-3, math.pow(t2 / t1, -7.0 / 5.0), rel_tol=1e-12)


def test_mestel_cooling_age_mass_and_ion_mass_scaling() -> None:
    t_base = wd.mestel_cooling_age_gyr(0.6, 1.0e-4, mean_ion_mass_a=12.0)
    # Doubling M at fixed L increases age by 2^(5/7)
    t_2m = wd.mestel_cooling_age_gyr(1.2, 1.0e-4, mean_ion_mass_a=12.0)
    assert math.isclose(t_2m / t_base, math.pow(2.0, 5.0 / 7.0), rel_tol=1e-12)
    # Heavier ions (O-16 vs C-12) have fewer ions per unit mass -> shorter cooling time
    t_o = wd.mestel_cooling_age_gyr(0.6, 1.0e-4, mean_ion_mass_a=16.0)
    assert math.isclose(t_o / t_base, 12.0 / 16.0, rel_tol=1e-12)


def test_mestel_cooling_age_exact_energy_balance_consistency() -> None:
    # Verify t_cool == (3/5) * (k_B * M * T_core) / (A * m_u * L)
    m = 0.6
    t_c = 5.0e6
    a_ion = 14.0
    z_op = 0.002
    lum = wd.mestel_luminosity_lsun(m, t_c, mean_ion_mass_a=a_ion, opacity_z=z_op)
    age_gyr = wd.mestel_cooling_age_gyr(m, lum, mean_ion_mass_a=a_ion, opacity_z=z_op)
    expected_gyr = ((3.0 / 5.0) * wd.K_B_CGS * (m * wd.MSUN_G) * t_c / (a_ion * wd.M_U_G * (lum * wd.LSUN_ERG_S))) / (
        wd.GYR_S
    )
    assert math.isclose(age_gyr, expected_gyr, rel_tol=1e-12)


def test_mestel_cooling_age_physical_magnitude_0p6_msun() -> None:
    # Canonical 0.6 M_sun CO WD at L = 1e-4 L_sun has Mestel age ~1.5-2.5 Gyr
    age = wd.mestel_cooling_age_gyr(0.6, 1.0e-4, mean_ion_mass_a=14.0)
    assert 1.5 < age < 2.5


# ---------------------------------------------------------------------------
# Coulomb coupling, crystallization & Debye physics
# ---------------------------------------------------------------------------


def test_coulomb_gamma_at_crystallization_temp_exact_roundtrip_175() -> None:
    t_cryst = wd.crystallization_temp_k(7.0, 1.0e6, mean_ion_mass_a=14.0)
    gamma = wd.coulomb_coupling_gamma(7.0, 1.0e6, t_cryst, mean_ion_mass_a=14.0)
    assert math.isclose(gamma, 175.0, rel_tol=1e-13)


def test_coulomb_gamma_custom_threshold_roundtrip() -> None:
    t_cryst = wd.crystallization_temp_k(6.0, 5.0e6, mean_ion_mass_a=12.0, gamma_cryst=180.0)
    gamma = wd.coulomb_coupling_gamma(6.0, 5.0e6, t_cryst, mean_ion_mass_a=12.0)
    assert math.isclose(gamma, 180.0, rel_tol=1e-13)


def test_coulomb_gamma_parameter_scalings() -> None:
    g0 = wd.coulomb_coupling_gamma(6.0, 1.0e6, 1.0e7, mean_ion_mass_a=12.0)
    # Gamma ~ Z^2
    g_z = wd.coulomb_coupling_gamma(12.0, 1.0e6, 1.0e7, mean_ion_mass_a=12.0)
    assert math.isclose(g_z / g0, 4.0, rel_tol=1e-12)
    # Gamma ~ rho^(1/3)
    g_rho = wd.coulomb_coupling_gamma(6.0, 8.0e6, 1.0e7, mean_ion_mass_a=12.0)
    assert math.isclose(g_rho / g0, 2.0, rel_tol=1e-12)
    # Gamma ~ T^(-1)
    g_t = wd.coulomb_coupling_gamma(6.0, 1.0e6, 2.0e7, mean_ion_mass_a=12.0)
    assert math.isclose(g_t / g0, 0.5, rel_tol=1e-12)
    # Gamma ~ A^(-1/3)
    g_a = wd.coulomb_coupling_gamma(6.0, 1.0e6, 1.0e7, mean_ion_mass_a=96.0)
    assert math.isclose(g_a / g0, 0.5, rel_tol=1e-12)


def test_oxygen_crystallizes_hotter_than_carbon_at_equal_density() -> None:
    t_c = wd.crystallization_temp_k(6.0, 1.0e6, mean_ion_mass_a=12.0)
    t_o = wd.crystallization_temp_k(8.0, 1.0e6, mean_ion_mass_a=16.0)
    assert t_o > t_c
    # Expected ratio: (8/6)^2 * (12/16)^(1/3)
    expected_ratio = (64.0 / 36.0) * math.pow(12.0 / 16.0, 1.0 / 3.0)
    assert math.isclose(t_o / t_c, expected_ratio, rel_tol=1e-12)


def test_debye_temp_scalings_and_magnitude() -> None:
    td0 = wd.debye_temp_k(6.0, 1.0e6, mean_ion_mass_a=12.0)
    # Canonical ~ 3.9e6 K for Z/A = 0.5 at rho = 1e6 g/cm^3
    assert 3.0e6 < td0 < 5.0e6
    # Theta_D ~ Z * rho^(1/2) / A
    td_rho = wd.debye_temp_k(6.0, 4.0e6, mean_ion_mass_a=12.0)
    assert math.isclose(td_rho / td0, 2.0, rel_tol=1e-12)
    td_za = wd.debye_temp_k(8.0, 1.0e6, mean_ion_mass_a=16.0)
    assert math.isclose(td_za / td0, 1.0, rel_tol=1e-12)
    td_z = wd.debye_temp_k(12.0, 1.0e6, mean_ion_mass_a=12.0)
    assert math.isclose(td_z / td0, 2.0, rel_tol=1e-12)


def test_crystallization_latent_heat_magnitude_and_scalings() -> None:
    e0 = wd.crystallization_latent_heat_erg(0.6, 3.0e6, mean_ion_mass_a=14.0, k_b_per_ion=0.77)
    # Canonical ~ 1.6e46 erg
    assert 1.0e46 < e0 < 2.5e46
    # Scales linearly with M, T_cryst, k_b_per_ion, and inversely with A
    assert math.isclose(
        wd.crystallization_latent_heat_erg(1.2, 3.0e6, mean_ion_mass_a=14.0, k_b_per_ion=0.77) / e0,
        2.0,
        rel_tol=1e-12,
    )
    assert math.isclose(
        wd.crystallization_latent_heat_erg(0.6, 6.0e6, mean_ion_mass_a=14.0, k_b_per_ion=0.77) / e0,
        2.0,
        rel_tol=1e-12,
    )
    assert math.isclose(
        wd.crystallization_latent_heat_erg(0.6, 3.0e6, mean_ion_mass_a=28.0, k_b_per_ion=0.77) / e0,
        0.5,
        rel_tol=1e-12,
    )
    assert math.isclose(
        wd.crystallization_latent_heat_erg(0.6, 3.0e6, mean_ion_mass_a=14.0, k_b_per_ion=1.54) / e0,
        2.0,
        rel_tol=1e-12,
    )


# ---------------------------------------------------------------------------
# WhiteDwarfState and evaluate_white_dwarf
# ---------------------------------------------------------------------------


def test_evaluate_white_dwarf_hot_liquid_regime() -> None:
    state = wd.evaluate_white_dwarf(0.6, 1.5e7)
    assert isinstance(state, wd.WhiteDwarfState)
    assert math.isclose(state.chandrasekhar_mass_msun, 1.44, rel_tol=1e-12)
    assert 0.0115 < state.radius_rsun < 0.0135
    assert 7.9 < state.logg_cgs < 8.15
    assert 28.0 < state.gravitational_redshift_kms < 33.0
    assert state.mean_density_cgs > 1.0e5
    assert state.coulomb_gamma < 175.0
    assert state.is_crystallized is False
    assert state.is_debye_regime is False
    assert state.cooling_age_gyr > 0.0
    assert state.crystallization_latent_heat_erg > 0.0


def test_evaluate_white_dwarf_cool_crystallized_debye_regime() -> None:
    state = wd.evaluate_white_dwarf(0.6, 1.0e6)
    assert state.coulomb_gamma > 175.0
    assert state.is_crystallized is True
    assert state.is_debye_regime is True
    assert state.t_core_k < state.crystallization_temp_k
    assert state.t_core_k < state.debye_temp_k


def test_evaluate_white_dwarf_explicit_rho_override() -> None:
    rho_central = 3.0e6
    state = wd.evaluate_white_dwarf(0.6, 5.0e6, rho_cgs=rho_central)
    assert math.isclose(state.mean_density_cgs, rho_central, rel_tol=1e-12)
    expected_gamma = wd.coulomb_coupling_gamma(7.0, rho_central, 5.0e6, mean_ion_mass_a=14.0)
    assert math.isclose(state.coulomb_gamma, expected_gamma, rel_tol=1e-12)


def test_white_dwarf_state_is_frozen_and_serializable() -> None:
    state = wd.evaluate_white_dwarf(0.6, 8.0e6)
    with pytest.raises(FrozenInstanceError):
        state.mass_msun = 0.7  # type: ignore[misc]
    as_dict = state.to_dict()
    assert set(as_dict.keys()) == {
        "mass_msun",
        "mu_e",
        "z_ion",
        "mean_ion_mass_a",
        "opacity_z",
        "t_core_k",
        "chandrasekhar_mass_msun",
        "radius_rsun",
        "logg_cgs",
        "gravitational_redshift_kms",
        "mean_density_cgs",
        "luminosity_lsun",
        "cooling_age_gyr",
        "coulomb_gamma",
        "crystallization_temp_k",
        "debye_temp_k",
        "crystallization_latent_heat_erg",
        "is_crystallized",
        "is_debye_regime",
    }
    assert as_dict["mass_msun"] == state.mass_msun
    assert as_dict["is_crystallized"] is state.is_crystallized


# ---------------------------------------------------------------------------
# Strict input validation (zero, negative, non-finite, bool)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False])
def test_validation_chandrasekhar_mass(bad: float) -> None:
    with pytest.raises(ValueError):
        wd.chandrasekhar_mass_msun(bad)


@pytest.mark.parametrize("bad", [0.0, -0.5, float("nan"), float("inf"), float("-inf"), True])
def test_validation_white_dwarf_radius(bad: float) -> None:
    with pytest.raises(ValueError):
        wd.white_dwarf_radius_rsun(bad)
    with pytest.raises(ValueError):
        wd.white_dwarf_radius_rsun(0.6, mu_e=bad)


@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), float("-inf")])
def test_validation_logg_and_redshift(bad: float) -> None:
    with pytest.raises(ValueError):
        wd.white_dwarf_logg_cgs(bad, 0.012)
    with pytest.raises(ValueError):
        wd.white_dwarf_logg_cgs(0.6, bad)
    with pytest.raises(ValueError):
        wd.white_dwarf_gravitational_redshift_kms(bad, 0.012)
    with pytest.raises(ValueError):
        wd.white_dwarf_gravitational_redshift_kms(0.6, bad)


@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), float("-inf")])
def test_validation_mestel_functions(bad: float) -> None:
    with pytest.raises(ValueError):
        wd.mestel_luminosity_lsun(bad, 1.0e7)
    with pytest.raises(ValueError):
        wd.mestel_luminosity_lsun(0.6, bad)
    with pytest.raises(ValueError):
        wd.mestel_luminosity_lsun(0.6, 1.0e7, mean_ion_mass_a=bad)
    with pytest.raises(ValueError):
        wd.mestel_luminosity_lsun(0.6, 1.0e7, opacity_z=bad)
    with pytest.raises(ValueError):
        wd.mestel_cooling_age_gyr(bad, 1.0e-3)
    with pytest.raises(ValueError):
        wd.mestel_cooling_age_gyr(0.6, bad)
    with pytest.raises(ValueError):
        wd.mestel_cooling_age_gyr(0.6, 1.0e-3, mean_ion_mass_a=bad)
    with pytest.raises(ValueError):
        wd.mestel_cooling_age_gyr(0.6, 1.0e-3, opacity_z=bad)


@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), float("-inf")])
def test_validation_coulomb_crystallization_debye_latent(bad: float) -> None:
    with pytest.raises(ValueError):
        wd.coulomb_coupling_gamma(bad, 1.0e6, 1.0e7)
    with pytest.raises(ValueError):
        wd.coulomb_coupling_gamma(7.0, bad, 1.0e7)
    with pytest.raises(ValueError):
        wd.coulomb_coupling_gamma(7.0, 1.0e6, bad)
    with pytest.raises(ValueError):
        wd.coulomb_coupling_gamma(7.0, 1.0e6, 1.0e7, mean_ion_mass_a=bad)

    with pytest.raises(ValueError):
        wd.crystallization_temp_k(bad, 1.0e6)
    with pytest.raises(ValueError):
        wd.crystallization_temp_k(7.0, bad)
    with pytest.raises(ValueError):
        wd.crystallization_temp_k(7.0, 1.0e6, mean_ion_mass_a=bad)
    with pytest.raises(ValueError):
        wd.crystallization_temp_k(7.0, 1.0e6, gamma_cryst=bad)

    with pytest.raises(ValueError):
        wd.debye_temp_k(bad, 1.0e6)
    with pytest.raises(ValueError):
        wd.debye_temp_k(7.0, bad)
    with pytest.raises(ValueError):
        wd.debye_temp_k(7.0, 1.0e6, mean_ion_mass_a=bad)

    with pytest.raises(ValueError):
        wd.crystallization_latent_heat_erg(bad, 3.0e6)
    with pytest.raises(ValueError):
        wd.crystallization_latent_heat_erg(0.6, bad)
    with pytest.raises(ValueError):
        wd.crystallization_latent_heat_erg(0.6, 3.0e6, mean_ion_mass_a=bad)
    with pytest.raises(ValueError):
        wd.crystallization_latent_heat_erg(0.6, 3.0e6, k_b_per_ion=bad)


def test_validation_evaluate_white_dwarf() -> None:
    with pytest.raises(ValueError):
        wd.evaluate_white_dwarf(1.5, 1.0e7)
    with pytest.raises(ValueError):
        wd.evaluate_white_dwarf(0.6, -100.0)
    with pytest.raises(ValueError):
        wd.evaluate_white_dwarf(0.6, 1.0e7, rho_cgs=0.0)
    with pytest.raises(ValueError):
        wd.evaluate_white_dwarf(0.6, 1.0e7, gamma_cryst=-1.0)
    with pytest.raises(ValueError):
        wd.evaluate_white_dwarf(0.6, 1.0e7, k_b_per_ion=float("nan"))
