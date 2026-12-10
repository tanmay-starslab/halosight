"""Unit tests for cgs_client.galaxy_cosmic_ray_ionization."""

from __future__ import annotations

import dataclasses
import math

import pytest

import cgs_client.galaxy_cosmic_ray_ionization as cr_ion
from cgs_client.galaxy_cosmic_ray_ionization import (
    DEFAULT_AMBIPOLAR_COEFF_MYR,
    DEFAULT_CR_HEAT_PER_IONIZATION_EV,
    DEFAULT_DENSE_CORE_ALPHA_REC_CM3_S,
    DEFAULT_H2_TO_PRIMARY_HI_FACTOR,
    DEFAULT_H3PLUS_KE_70K_CM3_S,
    DEFAULT_PADOVANI09_N_PIVOT_CM2,
    DEFAULT_PADOVANI09_SLOPE_A,
    DEFAULT_PADOVANI09_ZETA0_S,
    EV_TO_ERG,
    CosmicRayCloudState,
    ambipolar_diffusion_time_myr,
    cr_ionization_equilibrium_xe,
    cr_volumetric_heating_rate_cgs,
    evaluate_cr_cloud_state,
    h2_zeta_from_primary_hi_s,
    indriolo12_zeta_from_h3plus_s,
    padovani09_attenuated_zeta_s,
    primary_hi_zeta_from_h2_s,
)


def test_cr_volumetric_heating_rate_cgs_canonical() -> None:
    """Canonical dense molecular cloud heating rate (Goldsmith & Langer 1978)."""
    gamma = cr_volumetric_heating_rate_cgs(1.0e-17, 1.0e4)
    expected = 1.0e-17 * 1.0e4 * 20.0 * EV_TO_ERG
    assert math.isclose(gamma, expected, rel_tol=1e-12)
    assert math.isclose(gamma, 3.204353268e-24, rel_tol=1e-9)


def test_cr_volumetric_heating_rate_cgs_scaling_and_custom_dq() -> None:
    """Heating rate scales linearly with zeta, n_H2, and Delta Q_CR."""
    base = cr_volumetric_heating_rate_cgs(1.0e-16, 1.0e3, heat_per_ionization_ev=13.0)
    assert math.isclose(
        cr_volumetric_heating_rate_cgs(2.0e-16, 1.0e3, heat_per_ionization_ev=13.0),
        2.0 * base,
        rel_tol=1e-12,
    )
    assert math.isclose(
        cr_volumetric_heating_rate_cgs(1.0e-16, 5.0e3, heat_per_ionization_ev=13.0),
        5.0 * base,
        rel_tol=1e-12,
    )
    assert math.isclose(
        cr_volumetric_heating_rate_cgs(1.0e-16, 1.0e3, heat_per_ionization_ev=26.0),
        2.0 * base,
        rel_tol=1e-12,
    )


def test_padovani09_attenuated_zeta_zero_column_exact() -> None:
    """Zero column density returns exact zeta_0_s."""
    assert padovani09_attenuated_zeta_s(0.0) == DEFAULT_PADOVANI09_ZETA0_S
    assert padovani09_attenuated_zeta_s(0.0, zeta_0_s=3.5e-16) == 3.5e-16


def test_padovani09_attenuated_zeta_pivot_and_monotonicity() -> None:
    """Attenuation equals zeta_0 * 2^-a at N = N_0 and decreases monotonically."""
    at_pivot = padovani09_attenuated_zeta_s(DEFAULT_PADOVANI09_N_PIVOT_CM2)
    expected_pivot = DEFAULT_PADOVANI09_ZETA0_S * math.pow(2.0, -DEFAULT_PADOVANI09_SLOPE_A)
    assert math.isclose(at_pivot, expected_pivot, rel_tol=1e-12)

    columns = [0.0, 1.0e19, 1.0e20, 1.0e21, 1.0e22, 1.0e23, 1.0e24]
    zetas = [padovani09_attenuated_zeta_s(col) for col in columns]
    for prev, curr in zip(zetas, zetas[1:]):
        assert curr < prev
        assert curr > 0.0


def test_padovani09_attenuated_zeta_custom_parameters() -> None:
    """Custom zeta_0_s, n_pivot_cm2, and slope_a are respected."""
    val = padovani09_attenuated_zeta_s(
        3.0e21,
        zeta_0_s=4.0e-16,
        n_pivot_cm2=1.0e21,
        slope_a=0.75,
    )
    expected = 4.0e-16 * math.pow(4.0, -0.75)
    assert math.isclose(val, expected, rel_tol=1e-12)


def test_cr_ionization_equilibrium_xe_dense_core() -> None:
    """Canonical dense core gives x_e = 1e-7 for zeta=1e-17, n_H2=1e4."""
    xe = cr_ionization_equilibrium_xe(1.0e-17, 1.0e4)
    assert math.isclose(xe, 1.0e-7, rel_tol=1e-12)


def test_cr_ionization_equilibrium_xe_scaling_and_clamping() -> None:
    """Verify square-root scaling and clamp=True vs clamp=False behavior."""
    xe_base = cr_ionization_equilibrium_xe(1.0e-17, 1.0e4)
    xe_4x_zeta = cr_ionization_equilibrium_xe(4.0e-17, 1.0e4)
    xe_4x_n = cr_ionization_equilibrium_xe(1.0e-17, 4.0e4)
    xe_4x_alpha = cr_ionization_equilibrium_xe(1.0e-17, 1.0e4, alpha_rec_cm3_s=4.0 * DEFAULT_DENSE_CORE_ALPHA_REC_CM3_S)
    assert math.isclose(xe_4x_zeta, 2.0 * xe_base, rel_tol=1e-12)
    assert math.isclose(xe_4x_n, 0.5 * xe_base, rel_tol=1e-12)
    assert math.isclose(xe_4x_alpha, 0.5 * xe_base, rel_tol=1e-12)

    # Extreme ionization / low density regime exceeds unity without clamping
    xe_clamped = cr_ionization_equilibrium_xe(1.0e-6, 1.0e-2, clamp=True)
    xe_unclamped = cr_ionization_equilibrium_xe(1.0e-6, 1.0e-2, clamp=False)
    assert xe_clamped == 1.0
    assert math.isclose(xe_unclamped, math.sqrt(1.0e-6 / (1.0e-7 * 1.0e-2)), rel_tol=1e-12)
    assert xe_unclamped > 1.0


def test_indriolo12_zeta_from_h3plus_diffuse_cloud() -> None:
    """Diffuse-cloud H3+ absorption benchmark (Indriolo & McCall 2012, Eq. 5)."""
    zeta_2 = indriolo12_zeta_from_h3plus_s(
        n_h3plus_col_cm2=1.0e14,
        n_h2_col_cm2=2.0e21,
        n_e_cm3=0.1,
    )
    expected = DEFAULT_H3PLUS_KE_70K_CM3_S * 0.1 * 1.0e14 / 2.0e21
    assert math.isclose(zeta_2, expected, rel_tol=1e-12)
    assert math.isclose(zeta_2, 3.35e-16, rel_tol=1e-12)


def test_indriolo12_zeta_from_h3plus_custom_ke() -> None:
    """Custom k_e_cm3_s scales linearly."""
    z1 = indriolo12_zeta_from_h3plus_s(1.0e14, 1.0e21, 0.05, k_e_cm3_s=5.0e-8)
    z2 = indriolo12_zeta_from_h3plus_s(1.0e14, 1.0e21, 0.05, k_e_cm3_s=1.0e-7)
    assert math.isclose(z2, 2.0 * z1, rel_tol=1e-12)


def test_ambipolar_diffusion_time_myr_canonical() -> None:
    """Canonical dense core with x_e = 1e-7 yields t_AD = 2.5 Myr."""
    t_ad = ambipolar_diffusion_time_myr(1.0e-7)
    assert math.isclose(t_ad, 2.5, rel_tol=1e-12)

    # Upper boundary x_e = 1.0 is valid
    assert math.isclose(ambipolar_diffusion_time_myr(1.0), DEFAULT_AMBIPOLAR_COEFF_MYR, rel_tol=1e-12)

    # Custom coefficient scales linearly
    assert math.isclose(ambipolar_diffusion_time_myr(1.0e-7, coeff_myr=5.0e7), 5.0, rel_tol=1e-12)


def test_primary_hi_and_h2_zeta_round_trip() -> None:
    """primary_hi_zeta_from_h2_s and h2_zeta_from_primary_hi_s are exact inverses."""
    zeta_h2 = 2.3e-16
    zeta_p = primary_hi_zeta_from_h2_s(zeta_h2)
    assert math.isclose(zeta_p, 1.0e-16, rel_tol=1e-12)
    assert math.isclose(h2_zeta_from_primary_hi_s(zeta_p), zeta_h2, rel_tol=1e-12)

    # Custom factor
    custom_p = primary_hi_zeta_from_h2_s(3.0e-16, factor=1.5)
    assert math.isclose(custom_p, 2.0e-16, rel_tol=1e-12)
    assert math.isclose(h2_zeta_from_primary_hi_s(custom_p, factor=1.5), 3.0e-16, rel_tol=1e-12)


def test_evaluate_cr_cloud_state_consistency_and_immutability() -> None:
    """evaluate_cr_cloud_state bundles consistent derived quantities in a frozen dataclass."""
    state = evaluate_cr_cloud_state(n_h2_cm3=1.0e4, n_h2_col_cm2=1.0e22)
    assert isinstance(state, CosmicRayCloudState)

    expected_zeta = padovani09_attenuated_zeta_s(1.0e22)
    expected_zp = primary_hi_zeta_from_h2_s(expected_zeta)
    expected_heat = cr_volumetric_heating_rate_cgs(expected_zeta, 1.0e4)
    expected_xe = cr_ionization_equilibrium_xe(expected_zeta, 1.0e4, clamp=True)
    expected_tad = ambipolar_diffusion_time_myr(expected_xe)

    assert state.n_h2_cm3 == 1.0e4
    assert state.n_h2_col_cm2 == 1.0e22
    assert math.isclose(state.zeta_h2_s, expected_zeta, rel_tol=1e-12)
    assert math.isclose(state.zeta_primary_hi_s, expected_zp, rel_tol=1e-12)
    assert math.isclose(state.heating_rate_cgs, expected_heat, rel_tol=1e-12)
    assert math.isclose(state.ionization_fraction_xe, expected_xe, rel_tol=1e-12)
    assert math.isclose(state.ambipolar_diffusion_time_myr, expected_tad, rel_tol=1e-12)

    # Deeper, denser core has lower zeta, lower x_e, and shorter ambipolar diffusion time
    envelope = evaluate_cr_cloud_state(n_h2_cm3=1.0e2, n_h2_col_cm2=1.0e20)
    dense_core = evaluate_cr_cloud_state(n_h2_cm3=1.0e5, n_h2_col_cm2=1.0e23)
    assert dense_core.zeta_h2_s < envelope.zeta_h2_s
    assert dense_core.ionization_fraction_xe < envelope.ionization_fraction_xe
    assert dense_core.ambipolar_diffusion_time_myr < envelope.ambipolar_diffusion_time_myr

    with pytest.raises(dataclasses.FrozenInstanceError):
        state.zeta_h2_s = 1.0e-18  # type: ignore[misc]


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False])
def test_strict_positive_validation(bad: object) -> None:
    """All strictly positive inputs reject zero, negatives, non-finite values, and bools."""
    with pytest.raises(ValueError):
        cr_volumetric_heating_rate_cgs(bad, 1.0e4)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cr_volumetric_heating_rate_cgs(1.0e-17, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cr_volumetric_heating_rate_cgs(
            1.0e-17,
            1.0e4,
            heat_per_ionization_ev=bad,  # type: ignore[arg-type]
        )

    with pytest.raises(ValueError):
        padovani09_attenuated_zeta_s(1.0e21, zeta_0_s=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        padovani09_attenuated_zeta_s(1.0e21, n_pivot_cm2=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        padovani09_attenuated_zeta_s(1.0e21, slope_a=bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        cr_ionization_equilibrium_xe(bad, 1.0e4)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cr_ionization_equilibrium_xe(1.0e-17, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cr_ionization_equilibrium_xe(
            1.0e-17,
            1.0e4,
            alpha_rec_cm3_s=bad,  # type: ignore[arg-type]
        )

    with pytest.raises(ValueError):
        indriolo12_zeta_from_h3plus_s(bad, 1.0e21, 0.1)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        indriolo12_zeta_from_h3plus_s(1.0e14, bad, 0.1)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        indriolo12_zeta_from_h3plus_s(1.0e14, 1.0e21, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        indriolo12_zeta_from_h3plus_s(
            1.0e14,
            1.0e21,
            0.1,
            k_e_cm3_s=bad,  # type: ignore[arg-type]
        )

    with pytest.raises(ValueError):
        ambipolar_diffusion_time_myr(1.0e-7, coeff_myr=bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        primary_hi_zeta_from_h2_s(bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        primary_hi_zeta_from_h2_s(1.0e-16, factor=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        h2_zeta_from_primary_hi_s(bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        h2_zeta_from_primary_hi_s(1.0e-16, factor=bad)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_col", [-1.0, -1.0e20, math.nan, math.inf, -math.inf, True, False])
def test_padovani09_column_validation(bad_col: object) -> None:
    """Column density rejects negatives, non-finite values, and booleans."""
    with pytest.raises(ValueError):
        padovani09_attenuated_zeta_s(bad_col)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        evaluate_cr_cloud_state(1.0e4, bad_col)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_xe",
    [0.0, -1.0e-7, 1.0001, 2.0, math.nan, math.inf, -math.inf, True, False],
)
def test_ambipolar_diffusion_xe_domain_validation(bad_xe: object) -> None:
    """ambipolar_diffusion_time_myr enforces 0 < ionization_fraction_xe <= 1 and rejects bools."""
    with pytest.raises(ValueError):
        ambipolar_diffusion_time_myr(bad_xe)  # type: ignore[arg-type]


def test_non_numeric_and_clamp_validation() -> None:
    """Non-numeric inputs and non-bool clamp flags raise ValueError."""
    with pytest.raises(ValueError):
        cr_volumetric_heating_rate_cgs("1e-17", 1.0e4)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        primary_hi_zeta_from_h2_s(None)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        cr_ionization_equilibrium_xe(1.0e-17, 1.0e4, clamp=1)  # type: ignore[arg-type]


def test_module_exports_and_constants() -> None:
    """All symbols in __all__ exist and constants match documented defaults."""
    for name in cr_ion.__all__:
        assert hasattr(cr_ion, name)
    assert DEFAULT_CR_HEAT_PER_IONIZATION_EV == 20.0
    assert DEFAULT_H2_TO_PRIMARY_HI_FACTOR == 2.3
