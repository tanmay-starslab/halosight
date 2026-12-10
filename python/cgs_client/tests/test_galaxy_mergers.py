"""Unit tests for cgs_client.galaxy_mergers."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client import galaxy_mergers as gm


# ---------------------------------------------------------------------------
# Constants & unit consistency
# ---------------------------------------------------------------------------


def test_gravitational_constant_unit_consistency() -> None:
    """G_KPC_KMS2_MSUN matches (GM)_sun / (kpc * (km/s)^2) to high precision."""
    g_derived = gm.GM_SUN_CGS / (gm.KPC_CM * 1.0e10)
    assert gm.G_KPC_KMS2_MSUN == pytest.approx(g_derived, rel=1e-12)


def test_all_exports_exist() -> None:
    for name in gm.__all__:
        assert hasattr(gm, name), f"Missing exported symbol: {name}"


# ---------------------------------------------------------------------------
# Boylan-Kolchin, Ma & Quataert (2008)
# ---------------------------------------------------------------------------


def test_bk08_reference_values() -> None:
    t_eq = gm.boylan_kolchin08_merger_time_gyr(1e12, 1e12, 1.0, circularity=0.5)
    expected_eq = 0.216 * (1.0 / math.log(2.0)) * math.exp(1.9 * 0.5)
    assert t_eq == pytest.approx(expected_eq, rel=1e-12)

    t_10 = gm.boylan_kolchin08_merger_time_gyr(
        1e12, 1e11, 1.5, circularity=0.6, r_circ_over_rvir=0.8
    )
    expected_10 = 0.216 * (10.0**1.3 / math.log(11.0)) * math.exp(1.9 * 0.6) * 0.8 * 1.5
    assert t_10 == pytest.approx(expected_10, rel=1e-12)


def test_bk08_physical_monotonicity_and_scaling() -> None:
    t_major = gm.boylan_kolchin08_merger_time_gyr(1e12, 5e11, 1.0)
    t_minor = gm.boylan_kolchin08_merger_time_gyr(1e12, 1e11, 1.0)
    assert t_minor > t_major

    t_radial = gm.boylan_kolchin08_merger_time_gyr(1e12, 1e11, 1.0, circularity=0.2)
    t_circular = gm.boylan_kolchin08_merger_time_gyr(1e12, 1e11, 1.0, circularity=1.0)
    assert t_circular > t_radial

    t_base = gm.boylan_kolchin08_merger_time_gyr(1e12, 1e11, 1.0, r_circ_over_rvir=1.0)
    t_half_r = gm.boylan_kolchin08_merger_time_gyr(1e12, 1e11, 1.0, r_circ_over_rvir=0.5)
    t_double_tdyn = gm.boylan_kolchin08_merger_time_gyr(1e12, 1e11, 2.0, r_circ_over_rvir=1.0)
    assert t_half_r == pytest.approx(0.5 * t_base, rel=1e-12)
    assert t_double_tdyn == pytest.approx(2.0 * t_base, rel=1e-12)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"m_host_msun": 1e11, "m_sat_msun": 2e11, "t_dyn_gyr": 1.0},
        {"m_host_msun": 0.0, "m_sat_msun": 1e10, "t_dyn_gyr": 1.0},
        {"m_host_msun": 1e12, "m_sat_msun": -1e10, "t_dyn_gyr": 1.0},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 0.0},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0, "circularity": 0.0},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0, "circularity": -0.1},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0, "circularity": 1.01},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0, "r_circ_over_rvir": 0.0},
        {"m_host_msun": math.nan, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0},
        {"m_host_msun": math.inf, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0},
        {"m_host_msun": True, "m_sat_msun": 1.0, "t_dyn_gyr": 1.0},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0, "circularity": True},
    ],
)
def test_bk08_validation_errors(kwargs: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        gm.boylan_kolchin08_merger_time_gyr(**kwargs)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Jiang et al. (2008)
# ---------------------------------------------------------------------------


def test_jiang08_reference_values() -> None:
    t_10 = gm.jiang08_merger_time_gyr(1e12, 1e11, 1.0, circularity=0.5)
    expected = ((0.94 * (0.5**0.60) + 0.60) / (2.0 * 0.43)) * (10.0 / math.log(11.0))
    assert t_10 == pytest.approx(expected, rel=1e-12)

    # Equal-mass circular orbit
    t_eq_circ = gm.jiang08_merger_time_gyr(1e12, 1e12, 2.0, circularity=1.0)
    expected_eq = ((0.94 + 0.60) / 0.86) * (1.0 / math.log(2.0)) * 2.0
    assert t_eq_circ == pytest.approx(expected_eq, rel=1e-12)


def test_jiang08_agrees_with_bk08_order_of_magnitude() -> None:
    t_bk = gm.boylan_kolchin08_merger_time_gyr(1e12, 1e11, 1.0, circularity=0.5)
    t_j = gm.jiang08_merger_time_gyr(1e12, 1e11, 1.0, circularity=0.5)
    assert 0.5 < t_bk / t_j < 2.0


def test_jiang08_monotonicity() -> None:
    t_small_q = gm.jiang08_merger_time_gyr(1e12, 5e11, 1.0, circularity=0.5)
    t_large_q = gm.jiang08_merger_time_gyr(1e12, 5e10, 1.0, circularity=0.5)
    assert t_large_q > t_small_q

    t_low_circ = gm.jiang08_merger_time_gyr(1e12, 1e11, 1.0, circularity=0.1)
    t_high_circ = gm.jiang08_merger_time_gyr(1e12, 1e11, 1.0, circularity=0.9)
    assert t_high_circ > t_low_circ


@pytest.mark.parametrize(
    "kwargs",
    [
        {"m_host_msun": 1e11, "m_sat_msun": 1.1e11, "t_dyn_gyr": 1.0},
        {"m_host_msun": -1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0},
        {"m_host_msun": 1e12, "m_sat_msun": 0.0, "t_dyn_gyr": 1.0},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": -0.5},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0, "circularity": 0.0},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": 1.0, "circularity": 1.2},
        {"m_host_msun": 1e12, "m_sat_msun": 1e11, "t_dyn_gyr": math.nan},
        {"m_host_msun": 1e12, "m_sat_msun": True, "t_dyn_gyr": 1.0},
    ],
)
def test_jiang08_validation_errors(kwargs: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        gm.jiang08_merger_time_gyr(**kwargs)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Kitzbichler & White (2008)
# ---------------------------------------------------------------------------


def test_kitzbichler_white08_pivot_and_scalings() -> None:
    h = 0.7
    m_pivot = 4.0e10 / h
    t_pivot = gm.kitzbichler_white08_pair_timescale_gyr(m_pivot, 50.0, redshift=0.0, h=h)
    assert t_pivot == pytest.approx(2.2, rel=1e-12)

    # Positive linear scaling with projected separation r_p
    t_double_rp = gm.kitzbichler_white08_pair_timescale_gyr(m_pivot, 100.0, redshift=0.0, h=h)
    assert t_double_rp == pytest.approx(4.4, rel=1e-12)

    # Positive linear scaling with redshift (1 + z/8)
    t_z2 = gm.kitzbichler_white08_pair_timescale_gyr(m_pivot, 50.0, redshift=2.0, h=h)
    assert t_z2 == pytest.approx(2.2 * 1.25, rel=1e-12)
    assert t_z2 > t_pivot

    # Inverse power-law scaling with M_star^(-0.3)
    t_2m = gm.kitzbichler_white08_pair_timescale_gyr(2.0 * m_pivot, 50.0, redshift=0.0, h=h)
    assert t_2m == pytest.approx(2.2 * (2.0**-0.3), rel=1e-12)
    assert t_2m < t_pivot

    # Scaling with h: (M_star / (4e10 / h))^(-0.3) proportional to h^(-0.3)
    t_h1 = gm.kitzbichler_white08_pair_timescale_gyr(4.0e10, 50.0, redshift=0.0, h=1.0)
    assert t_h1 == pytest.approx(2.2, rel=1e-12)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"m_star_msun": 0.0, "r_proj_kpc": 50.0},
        {"m_star_msun": 1e10, "r_proj_kpc": -10.0},
        {"m_star_msun": 1e10, "r_proj_kpc": 50.0, "redshift": -0.01},
        {"m_star_msun": 1e10, "r_proj_kpc": 50.0, "h": 0.0},
        {"m_star_msun": math.inf, "r_proj_kpc": 50.0},
        {"m_star_msun": 1e10, "r_proj_kpc": 50.0, "redshift": False},
    ],
)
def test_kitzbichler_white08_validation_errors(kwargs: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        gm.kitzbichler_white08_pair_timescale_gyr(**kwargs)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Spitzer (1958) / Binney & Tremaine (2008) impulse approximation
# ---------------------------------------------------------------------------


def test_spitzer_impulse_velocity_reference_and_scalings() -> None:
    dv = gm.spitzer_impulse_velocity_kms(1e11, 50.0, 300.0, 5.0)
    expected = (2.0 * gm.G_KPC_KMS2_MSUN * 1e11 * 5.0) / (300.0 * 50.0**2)
    assert dv == pytest.approx(expected, rel=1e-12)
    assert dv == pytest.approx(5.734556360048373, rel=1e-10)

    # Scaling: linear in M_p and r_star, 1/v_rel, 1/b^2
    assert gm.spitzer_impulse_velocity_kms(2e11, 50.0, 300.0, 5.0) == pytest.approx(
        2.0 * dv, rel=1e-12
    )
    assert gm.spitzer_impulse_velocity_kms(1e11, 50.0, 300.0, 10.0) == pytest.approx(
        2.0 * dv, rel=1e-12
    )
    assert gm.spitzer_impulse_velocity_kms(1e11, 50.0, 600.0, 5.0) == pytest.approx(
        0.5 * dv, rel=1e-12
    )
    assert gm.spitzer_impulse_velocity_kms(1e11, 100.0, 300.0, 5.0) == pytest.approx(
        0.25 * dv, rel=1e-12
    )


@pytest.mark.parametrize(
    "args",
    [
        (0.0, 50.0, 300.0, 5.0),
        (1e11, 0.0, 300.0, 5.0),
        (1e11, 50.0, -300.0, 5.0),
        (1e11, 50.0, 300.0, 0.0),
        (math.nan, 50.0, 300.0, 5.0),
        (1e11, 50.0, True, 5.0),
    ],
)
def test_spitzer_impulse_validation_errors(args: tuple[object, ...]) -> None:
    with pytest.raises(ValueError):
        gm.spitzer_impulse_velocity_kms(*args)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Orbital binding-energy dissipation
# ---------------------------------------------------------------------------


def test_merger_energy_dissipation_reference_and_additivity() -> None:
    m1 = 1e11
    m2 = 5e10
    r_i = 100.0
    r_m = 30.0
    r_f = 10.0

    de_total = gm.merger_energy_dissipation_erg(m1, m2, r_i, r_f)
    expected = (
        0.5
        * gm.G_CGS
        * (m1 * gm.MSUN_G)
        * (m2 * gm.MSUN_G)
        * (1.0 / (r_f * gm.KPC_CM) - 1.0 / (r_i * gm.KPC_CM))
    )
    assert de_total == pytest.approx(expected, rel=1e-12)

    # Symmetry in masses
    assert gm.merger_energy_dissipation_erg(m2, m1, r_i, r_f) == pytest.approx(de_total, rel=1e-14)

    # Path additivity: E(r_i -> r_m) + E(r_m -> r_f) == E(r_i -> r_f)
    de_step1 = gm.merger_energy_dissipation_erg(m1, m2, r_i, r_m)
    de_step2 = gm.merger_energy_dissipation_erg(m1, m2, r_m, r_f)
    assert (de_step1 + de_step2) == pytest.approx(de_total, rel=1e-12)


@pytest.mark.parametrize(
    "args",
    [
        (1e11, 1e11, 10.0, 10.0),
        (1e11, 1e11, 10.0, 20.0),
        (0.0, 1e11, 100.0, 10.0),
        (1e11, -1e10, 100.0, 10.0),
        (1e11, 1e11, 100.0, 0.0),
        (1e11, 1e11, math.inf, 10.0),
        (True, 1e11, 100.0, 10.0),
    ],
)
def test_merger_energy_dissipation_validation_errors(args: tuple[object, ...]) -> None:
    with pytest.raises(ValueError):
        gm.merger_energy_dissipation_erg(*args)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Merger mass-ratio classification
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("m1", "m2", "expected_mu", "expected_label"),
    [
        (1e11, 1e11, 1.0, "major"),
        (1e11, 2.5e10, 0.25, "major"),
        (2.5e10, 1e11, 0.25, "major"),
        (1e11, 2.499e10, 0.2499, "minor"),
        (1e11, 1e10, 0.1, "minor"),
        (1e10, 1e11, 0.1, "minor"),
        (1e11, 9.99e9, 0.0999, "mini"),
        (1e12, 1e9, 0.001, "mini"),
    ],
)
def test_major_merger_classification(
    m1: float,
    m2: float,
    expected_mu: float,
    expected_label: str,
) -> None:
    mu, label = gm.major_merger_classification(m1, m2)
    assert mu == pytest.approx(expected_mu, rel=1e-12)
    assert label == expected_label


@pytest.mark.parametrize(
    ("m1", "m2"),
    [
        (0.0, 1e11),
        (1e11, -1.0),
        (math.nan, 1e11),
        (1e11, math.inf),
        (True, 1e11),
        ("1e11", 1e11),
    ],
)
def test_major_merger_classification_validation_errors(m1: object, m2: object) -> None:
    with pytest.raises(ValueError):
        gm.major_merger_classification(m1, m2)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Frozen dataclasses
# ---------------------------------------------------------------------------


def test_merger_timescale_summary_dataclass() -> None:
    summary = gm.MergerTimescaleSummary.from_system(
        1e12, 2e11, 1.2, circularity=0.55, r_circ_over_rvir=0.9
    )
    assert summary.mass_ratio == pytest.approx(0.2, rel=1e-12)
    assert summary.merger_class == "minor"
    assert summary.t_merge_bk08_gyr == pytest.approx(
        gm.boylan_kolchin08_merger_time_gyr(1e12, 2e11, 1.2, circularity=0.55, r_circ_over_rvir=0.9)
    )
    assert summary.t_merge_jiang08_gyr == pytest.approx(
        gm.jiang08_merger_time_gyr(1e12, 2e11, 1.2, circularity=0.55)
    )

    with pytest.raises(FrozenInstanceError):
        summary.merger_class = "major"  # type: ignore[misc]


def test_impulse_flyby_result_dataclass() -> None:
    distant = gm.ImpulseFlybyResult.from_encounter(1e11, 50.0, 300.0, 5.0)
    assert distant.b_over_r_star == pytest.approx(10.0)
    assert distant.is_distant_regime is True
    assert distant.specific_heating_kms2 == pytest.approx(0.5 * distant.delta_v_kms**2)

    close = gm.ImpulseFlybyResult.from_encounter(1e11, 10.0, 300.0, 5.0)
    assert close.b_over_r_star == pytest.approx(2.0)
    assert close.is_distant_regime is False

    with pytest.raises(FrozenInstanceError):
        distant.delta_v_kms = 0.0  # type: ignore[misc]


def test_dataclass_direct_construction_validation() -> None:
    with pytest.raises(ValueError, match="merger_class"):
        gm.MergerTimescaleSummary(
            m_host_msun=1e12,
            m_sat_msun=1e11,
            mass_ratio=0.1,
            merger_class="invalid",
            t_dyn_gyr=1.0,
            circularity=0.5,
            r_circ_over_rvir=1.0,
            t_merge_bk08_gyr=4.6,
            t_merge_jiang08_gyr=5.9,
        )

    with pytest.raises(ValueError, match="m_sat_msun"):
        gm.MergerTimescaleSummary(
            m_host_msun=1e11,
            m_sat_msun=2e11,
            mass_ratio=0.5,
            merger_class="major",
            t_dyn_gyr=1.0,
            circularity=0.5,
            r_circ_over_rvir=1.0,
            t_merge_bk08_gyr=1.0,
            t_merge_jiang08_gyr=1.0,
        )

    with pytest.raises(ValueError, match="delta_v_kms"):
        gm.ImpulseFlybyResult(
            m_perturber_msun=1e11,
            impact_param_kpc=50.0,
            v_rel_kms=300.0,
            r_star_kpc=5.0,
            delta_v_kms=-1.0,
            specific_heating_kms2=0.5,
            b_over_r_star=10.0,
            is_distant_regime=True,
        )

