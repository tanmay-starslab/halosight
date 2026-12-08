"""Unit tests for globular cluster systems as dark-matter halo-mass tracers."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_globular_clusters
from cgs_client.galaxy_globular_clusters import (
    DEFAULT_GC_HALF_NUMBER_RADIUS_RATIO,
    DEFAULT_GCLF_SIGMA_MAG,
    DEFAULT_GCLF_TURNOVER_MV,
    DEFAULT_MEAN_GC_MASS_MSUN,
    HARRIS17_MASS_PER_GC_MSUN,
    HUDSON14_ETA_GC,
    MAX_SN_EXPONENT,
    SN_REFERENCE_MV,
    GCLFParameters,
    GlobularClusterHaloEstimate,
    gc_specific_frequency_sn,
    gc_specific_mass_sm,
    gc_system_half_number_radius_kpc,
    gclf_completeness_fraction,
    gclf_total_gc_number,
    harris17_halo_mass_from_ngc_msun,
    hudson14_gc_mass_from_halo_msun,
    hudson14_halo_mass_from_gc_msun,
    summarize_gc_system,
)


class _FakeNumpyBool:
    """Minimal stand-in mimicking numpy.bool_ without importing numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_hudson14_gc_and_halo_mass_exact_roundtrip() -> None:
    """Verify Hudson+14 linear scaling and exact analytic round-trip inversion."""
    m_halo_mw = 1.0e12
    m_gc_mw = hudson14_gc_mass_from_halo_msun(m_halo_mw)
    assert m_gc_mw == pytest.approx(3.9e7, rel=1e-15)
    assert hudson14_halo_mass_from_gc_msun(m_gc_mw) == pytest.approx(m_halo_mw, rel=1e-15)

    # Custom eta_gc and integer inputs round-trip cleanly across 6 orders of magnitude.
    for m_halo in (1e9, 1e11, 5e12, 2e14, 1e15):
        m_gc = hudson14_gc_mass_from_halo_msun(m_halo, eta_gc=4.2e-5)
        assert m_gc == pytest.approx(4.2e-5 * m_halo, rel=1e-15)
        assert hudson14_halo_mass_from_gc_msun(m_gc, eta_gc=4.2e-5) == pytest.approx(m_halo, rel=1e-15)

    assert hudson14_gc_mass_from_halo_msun(10**12) == pytest.approx(3.9e7, rel=1e-15)
    assert hudson14_halo_mass_from_gc_msun(39_000_000) == pytest.approx(1.0e12, rel=1e-15)


def test_harris17_halo_mass_from_ngc() -> None:
    """Verify Harris+17 halo-mass estimator from globular cluster counts."""
    # Milky Way (~200 GCs -> ~1e12 Msun) and M87 (~12,000 GCs -> ~6e13 Msun).
    assert harris17_halo_mass_from_ngc_msun(200) == pytest.approx(1.0e12, rel=1e-15)
    assert harris17_halo_mass_from_ngc_msun(12_000.0) == pytest.approx(6.0e13, rel=1e-15)
    assert harris17_halo_mass_from_ngc_msun(100.0, mass_per_gc_msun=4.5e9) == pytest.approx(4.5e11, rel=1e-15)


def test_gc_specific_frequency_sn_exact_reference_and_benchmarks() -> None:
    """Verify S_N == n_gc identically at M_V == -15.0 and standard magnitude scalings."""
    assert gc_specific_frequency_sn(15.0, SN_REFERENCE_MV) == 15.0
    assert gc_specific_frequency_sn(42, -15.0) == 42.0
    assert gc_specific_frequency_sn(0.0, -21.0) == 0.0
    assert gc_specific_frequency_sn(0, -15.0) == 0.0

    # M_V = -20.0 -> 10^(0.4 * -5) = 10^-2.
    assert gc_specific_frequency_sn(100.0, -20.0) == pytest.approx(1.0, rel=1e-15)
    # M87-like giant elliptical: N_GC = 12,000, M_V = -22.5 -> 12000 * 10^-3 = 12.0.
    assert gc_specific_frequency_sn(12_000.0, -22.5) == pytest.approx(12.0, rel=1e-15)
    # Faint dwarf galaxy: M_V = -12.5 -> 10^(+1) = 10.
    assert gc_specific_frequency_sn(3.0, -12.5) == pytest.approx(30.0, rel=1e-15)


def test_gc_specific_mass_sm_benchmarks() -> None:
    """Verify Peng+08 specific mass S_M = 100 * M_GC / M_star."""
    assert gc_specific_mass_sm(0.0, 1.0e10) == 0.0
    assert gc_specific_mass_sm(4.0e7, 5.0e10) == pytest.approx(0.08, rel=1e-15)
    assert gc_specific_mass_sm(1.0e8, 1.0e10) == pytest.approx(1.0, rel=1e-15)
    assert gc_specific_mass_sm(200_000, 10**8) == pytest.approx(0.2, rel=1e-15)


def test_gclf_completeness_fraction_exact_turnover_limits_and_symmetry() -> None:
    """Verify Gaussian GCLF completeness at turnover, bright/faint limits, and symmetry."""
    # Exact 0.5 at M_{V,lim} == M_{V,TO}.
    assert gclf_completeness_fraction(DEFAULT_GCLF_TURNOVER_MV) == 0.5
    assert gclf_completeness_fraction(-7.6, m_v_turnover=-7.6, sigma_gclf=1.0) == 0.5

    # Faint limit approaches 1.0; bright limit approaches 0.0.
    assert gclf_completeness_fraction(0.0) == pytest.approx(1.0, abs=1e-9)
    assert gclf_completeness_fraction(10.0) == pytest.approx(1.0, abs=1e-15)
    assert gclf_completeness_fraction(-15.0) < 1e-9
    assert gclf_completeness_fraction(-25.0) == pytest.approx(0.0, abs=1e-15)

    # Monotonically increasing as limit becomes fainter (more positive).
    limits = [-12.0, -9.8, -8.6, -7.4, -6.2, -5.0, -2.0]
    fracs = [gclf_completeness_fraction(lim) for lim in limits]
    assert all(a < b for a, b in zip(fracs, fracs[1:]))

    # Symmetry around turnover: f(TO + delta) + f(TO - delta) == 1.0.
    for delta in (0.3, 1.2, 2.5, 4.0):
        f_faint = gclf_completeness_fraction(DEFAULT_GCLF_TURNOVER_MV + delta)
        f_bright = gclf_completeness_fraction(DEFAULT_GCLF_TURNOVER_MV - delta)
        assert f_faint + f_bright == pytest.approx(1.0, rel=1e-15)

    # Analytic 1-sigma check: f(TO + sigma) == 0.5 * erfc(-1 / sqrt(2)).
    expected_1sigma = 0.5 * math.erfc(-1.0 / math.sqrt(2.0))
    assert gclf_completeness_fraction(DEFAULT_GCLF_TURNOVER_MV + DEFAULT_GCLF_SIGMA_MAG) == pytest.approx(
        expected_1sigma, rel=1e-15
    )


def test_gclf_total_gc_number_correction() -> None:
    """Verify GCLF completeness correction doubles counts at turnover and rejects zero."""
    assert gclf_total_gc_number(75.0, DEFAULT_GCLF_TURNOVER_MV) == pytest.approx(150.0, rel=1e-15)
    assert gclf_total_gc_number(0.0, DEFAULT_GCLF_TURNOVER_MV) == 0.0

    # Deep limit yields negligible correction.
    assert gclf_total_gc_number(200.0, 2.0) == pytest.approx(200.0, rel=1e-12)

    # Extremely bright limit where completeness underflows to 0.0 raises ValueError.
    with pytest.raises(ValueError, match="underflowed to 0.0"):
        gclf_total_gc_number(10.0, -200.0)


def test_gc_system_half_number_radius_kpc() -> None:
    """Verify Forbes (2017) / Hudson & Robison (2018) R_{e,GC} = 0.037 * R_vir."""
    # Milky Way-like R_vir = 260 kpc -> R_{e,GC} = 9.62 kpc.
    assert gc_system_half_number_radius_kpc(260.0) == pytest.approx(9.62, rel=1e-15)
    assert gc_system_half_number_radius_kpc(100) == pytest.approx(
        100.0 * DEFAULT_GC_HALF_NUMBER_RADIUS_RATIO, rel=1e-15
    )
    assert gc_system_half_number_radius_kpc(300.0, ratio=0.04) == pytest.approx(12.0, rel=1e-15)


def test_gclf_parameters_and_summarize_gc_system() -> None:
    """Verify frozen dataclasses, normalization, immutability, and full summary."""
    params = GCLFParameters(m_v_turnover=-7, sigma_gclf=1)
    assert params.m_v_turnover == -7.0
    assert isinstance(params.m_v_turnover, float)
    assert params.sigma_gclf == 1.0
    assert isinstance(params.sigma_gclf, float)

    with pytest.raises(dataclasses.FrozenInstanceError):
        params.sigma_gclf = 1.5  # type: ignore[misc]

    # Full summary with completeness correction at turnover.
    summary = summarize_gc_system(
        100.0,
        m_v_limit=DEFAULT_GCLF_TURNOVER_MV,
        m_v_abs=-20.0,
        m_star_msun=5.0e10,
        r_vir_kpc=250.0,
    )
    assert isinstance(summary, GlobularClusterHaloEstimate)
    assert summary.n_gc_observed == 100.0
    assert summary.gclf_completeness == 0.5
    assert summary.n_gc_total == pytest.approx(200.0, rel=1e-15)
    assert summary.m_gc_msun == pytest.approx(200.0 * DEFAULT_MEAN_GC_MASS_MSUN, rel=1e-15)
    assert summary.m_halo_from_mass_msun == pytest.approx(
        (200.0 * DEFAULT_MEAN_GC_MASS_MSUN) / HUDSON14_ETA_GC, rel=1e-15
    )
    assert summary.m_halo_from_ngc_msun == pytest.approx(200.0 * HARRIS17_MASS_PER_GC_MSUN, rel=1e-15)
    # Hudson+14 (with 2e5 Msun/GC) and Harris+17 (5e9 Msun/GC) agree to within ~3%.
    assert summary.m_halo_from_mass_msun == pytest.approx(summary.m_halo_from_ngc_msun, rel=0.03)
    assert summary.specific_frequency_sn == pytest.approx(2.0, rel=1e-15)
    assert summary.specific_mass_sm == pytest.approx(0.08, rel=1e-15)
    assert summary.r_e_gc_kpc == pytest.approx(250.0 * 0.037, rel=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.n_gc_total = 0.0  # type: ignore[misc]

    # Minimal summary without optional host properties or magnitude limit.
    minimal = summarize_gc_system(50.0)
    assert minimal.gclf_completeness == 1.0
    assert minimal.n_gc_total == 50.0
    assert minimal.specific_frequency_sn is None
    assert minimal.specific_mass_sm is None
    assert minimal.r_e_gc_kpc is None

    # Custom GCLFParameters passed through summarize_gc_system.
    custom = summarize_gc_system(50.0, m_v_limit=-7.0, gclf=params)
    assert custom.gclf_completeness == 0.5
    assert custom.n_gc_total == pytest.approx(100.0, rel=1e-15)


@pytest.mark.parametrize(
    "bad_val",
    [
        True,
        False,
        _FakeNumpyBool(),
        "10",
        None,
        float("nan"),
        float("inf"),
        float("-inf"),
    ],
)
def test_validation_rejects_booleans_non_numeric_and_non_finite(bad_val: object) -> None:
    """Verify strict rejection of bools, bool_-like, non-numeric, and non-finite inputs."""
    with pytest.raises(ValueError):
        hudson14_gc_mass_from_halo_msun(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        hudson14_gc_mass_from_halo_msun(1e12, eta_gc=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        hudson14_halo_mass_from_gc_msun(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        harris17_halo_mass_from_ngc_msun(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gc_specific_frequency_sn(bad_val, -20.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gc_specific_frequency_sn(10.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gc_specific_mass_sm(bad_val, 1e10)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gc_specific_mass_sm(1e7, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gclf_completeness_fraction(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gclf_completeness_fraction(-7.4, m_v_turnover=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gclf_completeness_fraction(-7.4, sigma_gclf=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gc_system_half_number_radius_kpc(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gc_system_half_number_radius_kpc(200.0, ratio=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        GCLFParameters(m_v_turnover=bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        GCLFParameters(sigma_gclf=bad_val)  # type: ignore[arg-type]


def test_validation_domain_bounds_and_overflow_guards() -> None:
    """Verify sign constraints, type checks, and floating-point overflow guards."""
    for non_positive in (0.0, -1.0, -1e-12):
        with pytest.raises(ValueError):
            hudson14_gc_mass_from_halo_msun(non_positive)
        with pytest.raises(ValueError):
            hudson14_gc_mass_from_halo_msun(1e12, eta_gc=non_positive)
        with pytest.raises(ValueError):
            hudson14_halo_mass_from_gc_msun(non_positive)
        with pytest.raises(ValueError):
            harris17_halo_mass_from_ngc_msun(non_positive)
        with pytest.raises(ValueError):
            harris17_halo_mass_from_ngc_msun(10.0, mass_per_gc_msun=non_positive)
        with pytest.raises(ValueError):
            gc_specific_mass_sm(1e7, non_positive)
        with pytest.raises(ValueError):
            gclf_completeness_fraction(-7.4, sigma_gclf=non_positive)
        with pytest.raises(ValueError):
            gc_system_half_number_radius_kpc(non_positive)
        with pytest.raises(ValueError):
            gc_system_half_number_radius_kpc(200.0, ratio=non_positive)
        with pytest.raises(ValueError):
            summarize_gc_system(non_positive)

    # Non-negative inputs reject negative values.
    with pytest.raises(ValueError):
        gc_specific_frequency_sn(-0.1, -20.0)
    with pytest.raises(ValueError):
        gc_specific_mass_sm(-1.0, 1e10)
    with pytest.raises(ValueError):
        gclf_total_gc_number(-1.0, -7.4)

    # Invalid gclf type in summarize_gc_system.
    with pytest.raises(ValueError, match="GCLFParameters"):
        summarize_gc_system(10.0, gclf=("bad",))  # type: ignore[arg-type]

    # Overflow guards.
    with pytest.raises(ValueError, match="MAX_SN_EXPONENT"):
        gc_specific_frequency_sn(1.0, SN_REFERENCE_MV + (MAX_SN_EXPONENT + 1.0) / 0.4)
    with pytest.raises(ValueError, match="overflowed"):
        hudson14_halo_mass_from_gc_msun(1e308)
    with pytest.raises(ValueError, match="overflowed"):
        harris17_halo_mass_from_ngc_msun(1e305)


def test_module_all_exports_sorted_and_complete() -> None:
    """Verify __all__ is sorted and every listed symbol exists on the module."""
    exports = galaxy_globular_clusters.__all__
    assert exports == sorted(exports)
    for name in exports:
        assert hasattr(galaxy_globular_clusters, name)
