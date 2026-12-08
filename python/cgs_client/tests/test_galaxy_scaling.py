"""Unit tests for ``cgs_client.galaxy_scaling``."""

from __future__ import annotations

import math

import pytest

from cgs_client import galaxy_scaling as gs
from cgs_client.galaxy_scaling import (
    DEFAULT_COSMIC_AGE_GYR,
    LELLI19_BTFR_SLOPE,
    LELLI19_BTFR_ZERO_POINT_LOG10,
    TREMONTI04_MSTAR_MAX_MSUN,
    TREMONTI04_MSTAR_MIN_MSUN,
    VANDERWEL14_EARLY_A_KPC,
    VANDERWEL14_EARLY_ALPHA,
    VANDERWEL14_LATE_A_KPC,
    VANDERWEL14_LATE_ALPHA,
    VANDERWEL14_PIVOT_MASS_MSUN,
    baryonic_tully_fisher_mass_msun,
    mass_doubling_time_gyr,
    speagle14_sfms_sfr_msun_yr,
    specific_sfr_gyr_inv,
    tremonti04_mzr_oh,
    vanderwel14_effective_radius_kpc,
)


class _FakeNumpyBool(int):
    """Mimics ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Baryonic Tully-Fisher Relation (Lelli et al. 2019)
# ---------------------------------------------------------------------------


def test_btfr_milky_way_benchmark() -> None:
    m_b = baryonic_tully_fisher_mass_msun(200.0)
    expected = math.pow(10.0, LELLI19_BTFR_SLOPE * math.log10(200.0) + LELLI19_BTFR_ZERO_POINT_LOG10)
    assert math.isclose(m_b, expected, rel_tol=1e-12)
    # Lelli+19 SPARC calibration gives ~7.06e10 Msun at v_flat = 200 km/s
    assert 6.5e10 < m_b < 7.5e10


def test_btfr_power_law_scaling() -> None:
    m1 = baryonic_tully_fisher_mass_msun(100.0)
    m2 = baryonic_tully_fisher_mass_msun(200.0)
    assert math.isclose(m2 / m1, math.pow(2.0, LELLI19_BTFR_SLOPE), rel_tol=1e-12)

    # Custom slope = 4.0 (MOND-like) and custom zero-point
    m_c1 = baryonic_tully_fisher_mass_msun(50.0, slope=4.0, zero_point_log10=1.7)
    m_c2 = baryonic_tully_fisher_mass_msun(150.0, slope=4.0, zero_point_log10=1.7)
    assert math.isclose(m_c2 / m_c1, math.pow(3.0, 4.0), rel_tol=1e-12)


def test_btfr_zero_point_and_monotonicity() -> None:
    assert math.isclose(
        baryonic_tully_fisher_mass_msun(1.0),
        math.pow(10.0, LELLI19_BTFR_ZERO_POINT_LOG10),
        rel_tol=1e-12,
    )
    # Negative zero_point_log10 is valid mathematically
    assert math.isclose(
        baryonic_tully_fisher_mass_msun(1.0, zero_point_log10=-2.0),
        0.01,
        rel_tol=1e-12,
    )
    # Strictly increasing with v_flat
    velocities = [30, 60, 100, 150, 200, 300]
    masses = [baryonic_tully_fisher_mass_msun(v) for v in velocities]
    assert all(masses[i] < masses[i + 1] for i in range(len(masses) - 1))


@pytest.mark.parametrize(
    "bad_v",
    [0.0, -100.0, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(1), "200", None],
)
def test_btfr_invalid_velocity(bad_v: object) -> None:
    with pytest.raises(ValueError):
        baryonic_tully_fisher_mass_msun(bad_v)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_slope",
    [0.0, -3.85, float("nan"), float("inf"), True, False, "3.85"],
)
def test_btfr_invalid_slope(bad_slope: object) -> None:
    with pytest.raises(ValueError):
        baryonic_tully_fisher_mass_msun(200.0, slope=bad_slope)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_zp",
    [float("nan"), float("inf"), float("-inf"), True, False, "1.99"],
)
def test_btfr_invalid_zero_point(bad_zp: object) -> None:
    with pytest.raises(ValueError):
        baryonic_tully_fisher_mass_msun(200.0, zero_point_log10=bad_zp)  # type: ignore[arg-type]


def test_btfr_overflow_raises_value_error() -> None:
    with pytest.raises(ValueError, match="overflow"):
        baryonic_tully_fisher_mass_msun(1.0e100, slope=4.0, zero_point_log10=1.99)


# ---------------------------------------------------------------------------
# Mass-Metallicity Relation (Tremonti et al. 2004)
# ---------------------------------------------------------------------------


def test_tremonti04_mzr_benchmarks_and_bounds() -> None:
    oh_105 = tremonti04_mzr_oh(math.pow(10.0, 10.5))
    expected_105 = -1.492 + 1.847 * 10.5 - 0.08026 * (10.5 * 10.5)
    assert math.isclose(oh_105, expected_105, rel_tol=1e-12)
    assert 9.0 < oh_105 < 9.1

    # Exact lower and upper validity endpoints are accepted
    oh_min = tremonti04_mzr_oh(TREMONTI04_MSTAR_MIN_MSUN)
    oh_max = tremonti04_mzr_oh(TREMONTI04_MSTAR_MAX_MSUN)
    assert math.isclose(oh_min, -1.492 + 1.847 * 8.5 - 0.08026 * 8.5 * 8.5, rel_tol=1e-12)
    assert math.isclose(oh_max, -1.492 + 1.847 * 11.5 - 0.08026 * 11.5 * 11.5, rel_tol=1e-12)
    assert 8.3 < oh_min < 8.5
    assert 9.1 < oh_max < 9.2


def test_tremonti04_mzr_strictly_monotonic_over_domain() -> None:
    # Turnover is at log10(M*) = 1.847 / (2 * 0.08026) ~ 11.506, just above 11.5
    log_masses = [8.5 + 0.1 * i for i in range(31)]  # 8.5 .. 11.5 inclusive
    oh_vals = [tremonti04_mzr_oh(math.pow(10.0, lm)) for lm in log_masses]
    assert all(oh_vals[i] < oh_vals[i + 1] for i in range(len(oh_vals) - 1))


@pytest.mark.parametrize(
    "bad_m",
    [
        1.0e8,  # below 10^8.5
        TREMONTI04_MSTAR_MIN_MSUN * 0.999999,
        TREMONTI04_MSTAR_MAX_MSUN * 1.000001,
        1.0e12,  # above 10^11.5
        0.0,
        -1.0e10,
        float("nan"),
        float("inf"),
        float("-inf"),
        True,
        False,
        _FakeNumpyBool(1),
        "1e10",
        None,
    ],
)
def test_tremonti04_mzr_invalid_inputs(bad_m: object) -> None:
    with pytest.raises(ValueError):
        tremonti04_mzr_oh(bad_m)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Star-Forming Main Sequence (Speagle et al. 2014)
# ---------------------------------------------------------------------------


def test_speagle14_sfms_z0_and_cosmic_noon() -> None:
    sfr_z0 = speagle14_sfms_sfr_msun_yr(1.0e10, cosmic_age_gyr=DEFAULT_COSMIC_AGE_GYR)
    expected_z0 = math.pow(10.0, (0.84 - 0.026 * 13.7) * 10.0 - (6.51 - 0.11 * 13.7))
    assert math.isclose(sfr_z0, expected_z0, rel_tol=1e-12)
    assert 0.5 < sfr_z0 < 1.5

    # Default cosmic_age_gyr matches 13.7 Gyr
    assert math.isclose(speagle14_sfms_sfr_msun_yr(1.0e10), sfr_z0, rel_tol=1e-15)

    # Cosmic noon (z ~ 2, t = 3.3 Gyr) has dramatically higher SFR
    sfr_noon = speagle14_sfms_sfr_msun_yr(1.0e10, cosmic_age_gyr=3.3)
    expected_noon = math.pow(10.0, (0.84 - 0.026 * 3.3) * 10.0 - (6.51 - 0.11 * 3.3))
    assert math.isclose(sfr_noon, expected_noon, rel_tol=1e-12)
    assert sfr_noon > 30.0 * sfr_z0


def test_speagle14_sfms_evolution_and_mass_slope() -> None:
    # SFR decreases monotonically with cosmic age at M* = 10^10 Msun
    ages = [1.0, 2.0, 3.3, 6.0, 10.0, 13.7]
    sfrs = [speagle14_sfms_sfr_msun_yr(1.0e10, cosmic_age_gyr=t) for t in ages]
    assert all(sfrs[i] > sfrs[i + 1] for i in range(len(sfrs) - 1))

    # Power-law mass scaling at fixed cosmic age
    t_gyr = 5.0
    slope = 0.84 - 0.026 * t_gyr
    sfr_10 = speagle14_sfms_sfr_msun_yr(1.0e10, cosmic_age_gyr=t_gyr)
    sfr_11 = speagle14_sfms_sfr_msun_yr(1.0e11, cosmic_age_gyr=t_gyr)
    assert math.isclose(sfr_11 / sfr_10, math.pow(10.0, slope), rel_tol=1e-12)


@pytest.mark.parametrize(
    "bad_val",
    [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(1), "1e10", None],
)
def test_speagle14_sfms_invalid_inputs(bad_val: object) -> None:
    with pytest.raises(ValueError):
        speagle14_sfms_sfr_msun_yr(bad_val, cosmic_age_gyr=13.7)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        speagle14_sfms_sfr_msun_yr(1.0e10, cosmic_age_gyr=bad_val)  # type: ignore[arg-type]


def test_speagle14_sfms_overflow_raises_value_error() -> None:
    with pytest.raises(ValueError, match="overflow"):
        speagle14_sfms_sfr_msun_yr(1.0, cosmic_age_gyr=1.0e5)


# ---------------------------------------------------------------------------
# Specific SFR & Mass-Doubling Time
# ---------------------------------------------------------------------------


def test_ssfr_and_doubling_time_units_and_identity() -> None:
    # 1 Msun/yr at 10^10 Msun -> sSFR = 0.1 Gyr^-1, t_double = 10 Gyr
    assert math.isclose(specific_sfr_gyr_inv(1.0, 1.0e10), 0.1, rel_tol=1e-12)
    assert math.isclose(mass_doubling_time_gyr(1.0, 1.0e10), 10.0, rel_tol=1e-12)

    # Exact identity sSFR * t_double == 1 across scales
    for m_star, t_gyr in [(1.0e9, 3.3), (1.0e10, 13.7), (5.0e10, 6.0), (1.0e11, 13.7)]:
        sfr = speagle14_sfms_sfr_msun_yr(m_star, cosmic_age_gyr=t_gyr)
        ssfr = specific_sfr_gyr_inv(sfr, m_star)
        t_dbl = mass_doubling_time_gyr(sfr, m_star)
        assert math.isclose(ssfr * t_dbl, 1.0, rel_tol=1e-12)


def test_ssfr_allows_zero_sfr_but_doubling_time_rejects_zero() -> None:
    assert specific_sfr_gyr_inv(0.0, 1.0e10) == 0.0
    with pytest.raises(ValueError):
        mass_doubling_time_gyr(0.0, 1.0e10)


@pytest.mark.parametrize(
    "bad_sfr",
    [-0.1, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(1), "1.0", None],
)
def test_ssfr_and_doubling_time_invalid_sfr(bad_sfr: object) -> None:
    with pytest.raises(ValueError):
        specific_sfr_gyr_inv(bad_sfr, 1.0e10)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        mass_doubling_time_gyr(bad_sfr, 1.0e10)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_m",
    [0.0, -1.0e10, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(1), "1e10", None],
)
def test_ssfr_and_doubling_time_invalid_mass(bad_m: object) -> None:
    with pytest.raises(ValueError):
        specific_sfr_gyr_inv(1.0, bad_m)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        mass_doubling_time_gyr(1.0, bad_m)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Galaxy Size-Mass Relation (van der Wel et al. 2014)
# ---------------------------------------------------------------------------


def test_vanderwel14_pivot_and_slopes() -> None:
    # Exact pivot normalization at M* = 5e10 Msun
    assert math.isclose(
        vanderwel14_effective_radius_kpc(VANDERWEL14_PIVOT_MASS_MSUN, galaxy_type="late"),
        VANDERWEL14_LATE_A_KPC,
        rel_tol=1e-12,
    )
    assert math.isclose(
        vanderwel14_effective_radius_kpc(VANDERWEL14_PIVOT_MASS_MSUN, galaxy_type="early"),
        VANDERWEL14_EARLY_A_KPC,
        rel_tol=1e-12,
    )
    # Default galaxy_type is "late"
    assert math.isclose(
        vanderwel14_effective_radius_kpc(VANDERWEL14_PIVOT_MASS_MSUN),
        VANDERWEL14_LATE_A_KPC,
        rel_tol=1e-15,
    )

    # Exact power-law slopes
    r_late_1 = vanderwel14_effective_radius_kpc(2.0e10, galaxy_type="late")
    r_late_2 = vanderwel14_effective_radius_kpc(4.0e10, galaxy_type="late")
    assert math.isclose(r_late_2 / r_late_1, math.pow(2.0, VANDERWEL14_LATE_ALPHA), rel_tol=1e-12)

    r_early_1 = vanderwel14_effective_radius_kpc(2.0e10, galaxy_type="early")
    r_early_2 = vanderwel14_effective_radius_kpc(4.0e10, galaxy_type="early")
    assert math.isclose(r_early_2 / r_early_1, math.pow(2.0, VANDERWEL14_EARLY_ALPHA), rel_tol=1e-12)

    # Early-type relation is steeper than late-type
    assert (r_early_2 / r_early_1) > (r_late_2 / r_late_1)


def test_vanderwel14_late_vs_early_size_ordering_and_case_insensitivity() -> None:
    # Below and at pivot mass, late-type disks are larger than early-type spheroids
    for m_star in [1.0e10, 3.0e10, 5.0e10]:
        assert vanderwel14_effective_radius_kpc(m_star, galaxy_type="late") > vanderwel14_effective_radius_kpc(
            m_star, galaxy_type="early"
        )

    # At very high stellar mass (> 2e11 Msun), steep early-type slope overtakes late-type
    assert vanderwel14_effective_radius_kpc(3.0e11, galaxy_type="early") > vanderwel14_effective_radius_kpc(
        3.0e11, galaxy_type="late"
    )

    # Case-insensitive & stripped galaxy_type
    assert math.isclose(
        vanderwel14_effective_radius_kpc(1.0e10, galaxy_type=" LATE "),
        vanderwel14_effective_radius_kpc(1.0e10, galaxy_type="late"),
        rel_tol=1e-15,
    )
    assert math.isclose(
        vanderwel14_effective_radius_kpc(1.0e10, galaxy_type="Early"),
        vanderwel14_effective_radius_kpc(1.0e10, galaxy_type="early"),
        rel_tol=1e-15,
    )


@pytest.mark.parametrize(
    "bad_type",
    ["spiral", "elliptical", "quiescent", "", "  ", 123, None, True],
)
def test_vanderwel14_invalid_galaxy_type(bad_type: object) -> None:
    with pytest.raises(ValueError):
        vanderwel14_effective_radius_kpc(1.0e10, galaxy_type=bad_type)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_m",
    [0.0, -5.0e10, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(1), "5e10", None],
)
def test_vanderwel14_invalid_mass(bad_m: object) -> None:
    with pytest.raises(ValueError):
        vanderwel14_effective_radius_kpc(bad_m)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Module exports & hygiene
# ---------------------------------------------------------------------------


def test_module_all_exports_complete() -> None:
    assert gs.__all__ == sorted(gs.__all__)
    for name in gs.__all__:
        assert hasattr(gs, name)
