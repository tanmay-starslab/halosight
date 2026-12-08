"""Unit tests for cgs_client.galaxy_disk_instability."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_disk_instability import (
    DEKEL09_CLUMP_MASS_COEFF,
    DEKEL09_MIGRATION_COEFF,
    G_CGS,
    G_KPC_KMS2_MSUN,
    GM_SUN_CGS,
    GYR_S,
    JULIAN_YEAR_S,
    KM_CM,
    KPC_CM,
    MSUN_G,
    TOOMRE_STELLAR_COEFF,
    DiskInstabilitySummary,
    TwoComponentStabilitySummary,
    dekel09_clump_mass_fraction,
    dekel09_clump_migration_time_gyr,
    evaluate_disk_instability,
    evaluate_two_component_stability,
    romeo_wiegert11_two_component_q,
    romeo_wiegert11_weight,
    toomre_clump_mass_msun,
    toomre_clump_radius_kpc,
    toomre_q_gas,
    toomre_q_stars,
    toomre_wavelength_kpc,
    wang_silk94_two_component_q,
)


def test_physical_constants_consistency() -> None:
    expected_g_kpc = (G_CGS * MSUN_G) / (KPC_CM * KM_CM**2)
    assert math.isclose(G_KPC_KMS2_MSUN, expected_g_kpc, rel_tol=1e-12)
    assert math.isclose(G_KPC_KMS2_MSUN, 4.30091727e-6, rel_tol=1e-7)
    assert math.isclose(GM_SUN_CGS, G_CGS * MSUN_G, rel_tol=1e-15)
    assert math.isclose(GYR_S, 1.0e9 * JULIAN_YEAR_S, rel_tol=1e-15)


def test_single_component_toomre_q_gas_and_stars() -> None:
    # Milky Way solar neighborhood benchmark:
    # kappa ~ 37 km/s/kpc, c_s ~ 10 km/s, Sigma_gas ~ 10 Msun/pc^2 -> Q_gas ~ 2.74
    q_g = toomre_q_gas(10.0, 37.0, 10.0)
    expected_g = (37.0 * 10.0) / (math.pi * G_KPC_KMS2_MSUN * 10.0 * 1.0e6)
    assert math.isclose(q_g, expected_g, rel_tol=1e-12)
    assert 2.5 < q_g < 3.0

    # Stellar disk with same parameters differs by factor pi / 3.36
    q_s = toomre_q_stars(10.0, 37.0, 10.0)
    assert math.isclose(q_s / q_g, math.pi / TOOMRE_STELLAR_COEFF, rel_tol=1e-12)

    # Linear scaling with kappa and dispersion, inverse scaling with surface density
    assert math.isclose(toomre_q_gas(20.0, 37.0, 10.0), 2.0 * q_g, rel_tol=1e-12)
    assert math.isclose(toomre_q_gas(10.0, 74.0, 10.0), 2.0 * q_g, rel_tol=1e-12)
    assert math.isclose(toomre_q_gas(10.0, 37.0, 20.0), 0.5 * q_g, rel_tol=1e-12)


def test_wang_silk94_two_component_q_properties() -> None:
    # Equal components: Q_WS(Q, Q) = Q / 2
    assert math.isclose(wang_silk94_two_component_q(1.5, 1.5), 0.75, rel_tol=1e-12)

    # Individually stable components can be jointly unstable
    q_ws = wang_silk94_two_component_q(1.6, 1.8)
    expected = 1.0 / (1.0 / 1.6 + 1.0 / 1.8)
    assert math.isclose(q_ws, expected, rel_tol=1e-12)
    assert q_ws < 1.0
    assert q_ws < min(1.6, 1.8)

    # Symmetry
    assert math.isclose(
        wang_silk94_two_component_q(2.3, 0.9),
        wang_silk94_two_component_q(0.9, 2.3),
        rel_tol=1e-15,
    )

    # Overflow/underflow safety at extreme magnitudes
    assert math.isclose(wang_silk94_two_component_q(1.0e200, 1.0e200), 5.0e199, rel_tol=1e-12)
    assert math.isclose(wang_silk94_two_component_q(1.0e-200, 1.0e-200), 5.0e-201, rel_tol=1e-12)


def test_romeo_wiegert11_weight_properties() -> None:
    assert math.isclose(romeo_wiegert11_weight(30.0, 30.0), 1.0, rel_tol=1e-15)
    w = romeo_wiegert11_weight(40.0, 10.0)
    assert math.isclose(w, (2.0 * 40.0 * 10.0) / (40.0**2 + 10.0**2), rel_tol=1e-12)
    assert 0.0 < w < 1.0

    # Symmetry and scale invariance
    assert math.isclose(
        romeo_wiegert11_weight(40.0, 10.0),
        romeo_wiegert11_weight(10.0, 40.0),
        rel_tol=1e-15,
    )
    assert math.isclose(
        romeo_wiegert11_weight(400.0, 100.0),
        romeo_wiegert11_weight(40.0, 10.0),
        rel_tol=1e-15,
    )
    # Overflow safety
    assert math.isclose(romeo_wiegert11_weight(1.0e200, 1.0e200), 1.0, rel_tol=1e-15)


def test_romeo_wiegert11_two_component_q_exact_branches_and_bounds() -> None:
    # When sigma_stars == sigma_gas -> W = 1 -> Q_RW == Q_WS
    for q_s, q_g in [(2.0, 1.0), (1.0, 2.0), (1.4, 1.4), (3.5, 0.8)]:
        q_rw = romeo_wiegert11_two_component_q(q_s, q_g, 25.0, 25.0)
        q_ws = wang_silk94_two_component_q(q_s, q_g)
        assert math.isclose(q_rw, q_ws, rel_tol=1e-14)

    # Branch 1: Q_stars >= Q_gas -> Q_RW^-1 = W / Q_stars + 1 / Q_gas
    q_s, q_g, sig_s, sig_g = 2.5, 1.2, 45.0, 15.0
    w = (2.0 * sig_s * sig_g) / (sig_s**2 + sig_g**2)
    expected_b1 = 1.0 / (w / q_s + 1.0 / q_g)
    assert math.isclose(
        romeo_wiegert11_two_component_q(q_s, q_g, sig_s, sig_g),
        expected_b1,
        rel_tol=1e-14,
    )

    # Branch 2: Q_gas > Q_stars -> Q_RW^-1 = 1 / Q_stars + W / Q_gas
    q_s2, q_g2 = 1.1, 3.0
    expected_b2 = 1.0 / (1.0 / q_s2 + w / q_g2)
    assert math.isclose(
        romeo_wiegert11_two_component_q(q_s2, q_g2, sig_s, sig_g),
        expected_b2,
        rel_tol=1e-14,
    )

    # Simultaneous swap symmetry
    assert math.isclose(
        romeo_wiegert11_two_component_q(q_s, q_g, sig_s, sig_g),
        romeo_wiegert11_two_component_q(q_g, q_s, sig_g, sig_s),
        rel_tol=1e-14,
    )

    # Large dispersion contrast approaches min(Q_stars, Q_gas)
    q_rw_extreme = romeo_wiegert11_two_component_q(2.0, 1.3, 1.0e4, 1.0)
    assert math.isclose(q_rw_extreme, 1.3, rel_tol=1e-3)

    # Universal inequality: Q_WS <= Q_RW <= min(Q_stars, Q_gas)
    for qs in (0.5, 1.0, 1.8, 4.0):
        for qg in (0.4, 1.0, 2.2, 5.0):
            for ss in (5.0, 25.0, 80.0):
                for sg in (5.0, 25.0, 80.0):
                    q_ws = wang_silk94_two_component_q(qs, qg)
                    q_rw = romeo_wiegert11_two_component_q(qs, qg, ss, sg)
                    assert q_ws <= q_rw + 1e-15
                    assert q_rw <= min(qs, qg) + 1e-15


def test_toomre_wavelength_radius_and_clump_mass() -> None:
    # High-z gas-rich disk: Sigma = 120 Msun/pc^2, kappa = 70 km/s/kpc
    sigma = 120.0
    kappa = 70.0

    lam_t = toomre_wavelength_kpc(sigma, kappa)
    r_t = toomre_clump_radius_kpc(sigma, kappa)
    m_t = toomre_clump_mass_msun(sigma, kappa)

    # Direct CGS check
    sigma_cgs = sigma * MSUN_G / (KPC_CM * 1.0e-3) ** 2
    kappa_cgs = kappa * KM_CM / KPC_CM
    lam_t_cgs_kpc = (4.0 * math.pi**2 * G_CGS * sigma_cgs / kappa_cgs**2) / KPC_CM
    assert math.isclose(lam_t, lam_t_cgs_kpc, rel_tol=1e-12)

    # Radius and mass relations
    assert math.isclose(r_t, 0.25 * lam_t, rel_tol=1e-15)
    expected_m_t = 4.0 * math.pi**4 * G_KPC_KMS2_MSUN**2 * (sigma * 1.0e6) ** 3 / kappa**4
    assert math.isclose(m_t, expected_m_t, rel_tol=1e-12)
    assert math.isclose(m_t, (sigma * 1.0e6) * (0.5 * lam_t) ** 2, rel_tol=1e-12)

    # Astrophysical sanity check: high-z giant clumps are ~10^8 - 10^9 Msun
    assert 1.0e8 < m_t < 1.0e9
    assert 0.5 < r_t < 2.0

    # Power-law scalings: lambda_T ~ Sigma kappa^-2, M_T ~ Sigma^3 kappa^-4
    assert math.isclose(toomre_wavelength_kpc(2.0 * sigma, kappa), 2.0 * lam_t, rel_tol=1e-12)
    assert math.isclose(toomre_wavelength_kpc(sigma, 2.0 * kappa), 0.25 * lam_t, rel_tol=1e-12)
    assert math.isclose(toomre_clump_mass_msun(2.0 * sigma, kappa), 8.0 * m_t, rel_tol=1e-12)
    assert math.isclose(toomre_clump_mass_msun(sigma, 2.0 * kappa), m_t / 16.0, rel_tol=1e-12)


def test_dekel09_migration_time_and_clump_mass_fraction() -> None:
    # Eq. 19: t_mig = 2.1 * Q^2 * delta_d^-2 * t_orb
    t_orb = 0.15  # Gyr
    delta_d = 0.5
    t_mig_default = dekel09_clump_migration_time_gyr(t_orb, delta_d)
    assert math.isclose(
        t_mig_default,
        DEKEL09_MIGRATION_COEFF * (1.0 / delta_d) ** 2 * t_orb,
        rel_tol=1e-14,
    )
    # Dekel et al. (2009): for delta_d = 0.5 and Q = 1, t_mig ~ 8.4 t_orb
    assert math.isclose(t_mig_default / t_orb, 8.4, rel_tol=1e-14)

    # Scaling with Q^2, delta_d^-2, t_orb
    t_mig_q = dekel09_clump_migration_time_gyr(t_orb, delta_d, toomre_q=0.8)
    assert math.isclose(t_mig_q, 0.64 * t_mig_default, rel_tol=1e-14)

    t_mig_boundary = dekel09_clump_migration_time_gyr(0.2, 1.0, toomre_q=1.0)
    assert math.isclose(t_mig_boundary, 2.1 * 0.2, rel_tol=1e-14)

    # Eq. 7: M_clump / M_disk = (1/16) * delta_d^2
    assert math.isclose(dekel09_clump_mass_fraction(1.0), DEKEL09_CLUMP_MASS_COEFF, rel_tol=1e-15)
    assert math.isclose(dekel09_clump_mass_fraction(0.4), 0.16 / 16.0, rel_tol=1e-15)
    assert math.isclose(dekel09_clump_mass_fraction(0.2), 0.04 / 16.0, rel_tol=1e-15)


def test_evaluate_summaries_and_immutability() -> None:
    s_gas = evaluate_two_component_stability(2.0, 0.9, 50.0, 20.0)
    assert isinstance(s_gas, TwoComponentStabilitySummary)
    assert s_gas.dominant_component == "gas"
    assert s_gas.is_unstable is True
    assert math.isclose(
        s_gas.q_romeo_wiegert,
        romeo_wiegert11_two_component_q(2.0, 0.9, 50.0, 20.0),
        rel_tol=1e-15,
    )

    s_stars = evaluate_two_component_stability(1.6, 3.0, 50.0, 20.0)
    assert s_stars.dominant_component == "stars"
    assert s_stars.q_romeo_wiegert > 1.0
    assert s_stars.is_unstable is False

    s_eq = evaluate_two_component_stability(1.5, 1.5, 30.0, 30.0)
    assert s_eq.dominant_component == "equal"
    assert s_eq.is_unstable is True
    assert math.isclose(s_eq.q_romeo_wiegert, 0.75, rel_tol=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        s_gas.is_unstable = False  # type: ignore[misc]

    summary = evaluate_disk_instability(
        q_stars=1.8,
        q_gas=1.1,
        sigma_stars_kms=55.0,
        sigma_gas_kms=30.0,
        sigma_disk_msun_pc2=150.0,
        epicyclic_kappa_kms_kpc=75.0,
        t_orb_gyr=0.18,
        delta_disk_fraction=0.4,
    )
    assert isinstance(summary, DiskInstabilitySummary)
    assert summary.is_unstable is True
    assert math.isclose(
        summary.migration_time_gyr,
        dekel09_clump_migration_time_gyr(0.18, 0.4, toomre_q=summary.q_romeo_wiegert),
        rel_tol=1e-15,
    )
    assert math.isclose(summary.clump_radius_kpc, 0.25 * summary.toomre_wavelength_kpc, rel_tol=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.clump_mass_msun = 0.0  # type: ignore[misc]


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.0", None])
def test_validation_rejects_invalid_positive_inputs(bad: object) -> None:
    with pytest.raises(ValueError):
        toomre_q_gas(bad, 50.0, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        toomre_q_stars(30.0, bad, 100.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        wang_silk94_two_component_q(bad, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        wang_silk94_two_component_q(1.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        romeo_wiegert11_weight(bad, 20.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        romeo_wiegert11_two_component_q(1.0, 1.0, 20.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        toomre_wavelength_kpc(bad, 50.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        toomre_clump_radius_kpc(100.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        toomre_clump_mass_msun(bad, 50.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dekel09_clump_migration_time_gyr(bad, 0.4)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dekel09_clump_migration_time_gyr(0.2, 0.4, toomre_q=bad)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_delta",
    [0.0, -0.1, 1.0001, 2.0, math.nan, math.inf, -math.inf, True, False, "0.5", None],
)
def test_validation_rejects_invalid_delta_disk_fraction(bad_delta: object) -> None:
    with pytest.raises(ValueError):
        dekel09_clump_mass_fraction(bad_delta)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dekel09_clump_migration_time_gyr(0.2, bad_delta)  # type: ignore[arg-type]
